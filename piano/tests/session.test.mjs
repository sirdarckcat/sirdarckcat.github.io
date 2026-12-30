// Unit tests for the practice session. Run with: node --test piano/tests/session.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { createNoteMatcher } from '../matcher.js';
import { countsAsTry, createSession } from '../session.js';

// ------------------------------------------------------------- helpers

// Seeded random numbers in [0, 1), so every run sees the same cases.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A chart shaped as chart.js builds them, made by hand from [seconds, [midi, ...], held, also]
// entries (held and also are optional; a step given no `also` list has none, as the steps of a
// chart had before chart.js listed the keys of the other hand). `sections` are [label, first
// step] pairs; `den` is the note value of a beat. With `pickup`, the chart begins with a pickup
// bar of that many beats, as chart.js makes one of a song whose first time signature lasts one
// short bar: it is bar 0, and bar 1 starts after it.
function makeChart(entries, { bpm = 120, beatsPerBar = 4, den = 4, pickup = 0, sections = [['Song', 0]], duration } = {}) {
  const ppq = 480;
  const beat = (60 / bpm) * (4 / den);
  const tickToTime = (tick) => (tick / ppq) * (60 / bpm);
  const timeToTick = (seconds) => Math.round((seconds * bpm * ppq) / 60);
  const sectionOf = (index) => sections.reduce((found, [, firstStep], i) => (firstStep <= index ? i : found), 0);
  // Where a number of beats from the start falls: in the pickup bar, or in the bars after it.
  const place = (beats) => {
    if (beats < pickup) return { bar: 0, beat: 1 + beats };
    return { bar: 1 + Math.floor((beats - pickup) / beatsPerBar), beat: 1 + ((beats - pickup) % beatsPerBar) };
  };
  const steps = entries.map(([time, keys, held = [], also], index) => {
    const tick = timeToTick(time);
    return {
      index,
      tick,
      time,
      notes: [...keys]
        .sort((a, b) => a - b)
        .map((midi) => ({ midi, hand: midi < 60 ? 'L' : 'R', tick, dur: ppq / 2, time, seconds: tickToTime(ppq / 2) })),
      rolled: false,
      held,
      ...(also ? { also } : {}),
      ...place(time / beat),
      section: sectionOf(index),
      chord: null,
    };
  });
  const end = steps.length ? steps[steps.length - 1].time + tickToTime(ppq / 2) : 0;
  const keys = steps.flatMap((step) => step.notes.map((note) => note.midi));
  const fullBars = Array.from({ length: Math.ceil(Math.max(0, end / beat - pickup) / beatsPerBar) + 1 }, (_, i) => {
    const time = (pickup + i * beatsPerBar) * beat;
    return { number: i + 1, tick: timeToTick(time), time, num: beatsPerBar, den };
  });
  return {
    song: {
      id: 'test',
      title: 'Test',
      artist: '',
      credit: '',
      ppq,
      tempo: [{ tick: 0, bpm }],
      timeSignatures: pickup
        ? [{ tick: 0, num: pickup, den }, { tick: timeToTick(pickup * beat), num: beatsPerBar, den }]
        : [{ tick: 0, num: beatsPerBar, den }],
      key: null,
      sections: sections.map(([label, firstStep]) => ({ label, tick: steps[firstStep] ? steps[firstStep].tick : 0 })),
      notes: [],
      pedal: [],
      chords: [],
      endTick: timeToTick(end),
    },
    hands: 'both',
    transpose: 0,
    steps,
    sections: sections.map(([label, firstStep], i) => {
      const lastStep = (i + 1 < sections.length ? sections[i + 1][1] : steps.length) - 1;
      const { tick, time, bar } = steps[firstStep];
      return { label, tick, time, firstStep, lastStep, firstBar: bar, lastBar: steps[lastStep].bar };
    }),
    bars: pickup ? [{ number: 0, tick: 0, time: 0, num: pickup, den }, ...fullBars] : fullBars,
    context: [],
    range: { low: Math.min(...keys), high: Math.max(...keys) },
    duration: duration ?? end,
    tickToTime,
    timeToTick,
  };
}

// `count` single-note steps `gap` seconds apart, on keys that differ from step to step.
function evenChart(count, gap = 1, options) {
  return makeChart(Array.from({ length: count }, (_, i) => [i * gap, [60 + (i % 12)]]), options);
}

// The chart with a first beat struck `early` seconds before the line of its bar, as chart.js has it where somebody has
// played: the step is where it was struck, and in the bar it is meant for, on beat 1.
function struckEarly(chart, index, early = 0.03) {
  const step = chart.steps[index];
  assert.equal(step.beat, 1);
  step.time -= early;
  step.tick = chart.timeToTick(step.time);
  return chart;
}

// The chart with the keys of a step struck one after the other by one hand, `apart` seconds from key to key.
function rollChord(chart, index, apart) {
  chart.steps[index].notes.forEach((note, i) => {
    note.time += i * apart;
    note.tick = chart.timeToTick(note.time);
    note.hand = 'L';
  });
  return chart;
}

const match = (id, extra = {}) => ({ type: 'match', id, time: 0, onsetTime: 0, confidence: 1, ...extra });
const wrong = (id, notes = [30]) => ({ type: 'wrong', id, time: 0, onsetTime: 0, notes });
const unclear = (id, notes = [], extra = {}) => ({ type: 'unclear', id, time: 0, onsetTime: 0, notes, ...extra });

// A list of keys as a target carries it: ascending, each once, and none where there is no list.
const keysOf = (list) => [...new Set(Array.isArray(list) ? list : [])].sort((a, b) => a - b);

// The keys the target of step `id` may be struck with while `loop` is set ({ from, to }, or null
// for none), as the contract has them, read off the chart the plain way. A step has the list the
// chart gives it. The first step of a loop has more, for round the loop the step before it is the
// loop's last: that step's list as well, and the keys of the notes of the other hand (the chart's
// `context`) struck from a 64th note before the loop's last step until the loop is over, or from
// the bar line at or before its first step until that step. The loop is over at the step that
// follows its last step in the chart or at the first bar line after its last step, whichever
// comes later, and with the song where the chart has no such step, or bar lines but none there. A
// chart with no bar lines at all has none to go by.
// And a key is handed on round the loop: one that a step strikes and that is struck around it as
// well, by the other hand or because it was handed to that step, goes to the step played next,
// which has it in its list. Around a step is from a 64th note before the step before it until the
// step after it; around the first step of the loop, the two stretches above and from that step
// until the next. A step is not handed a key it strikes itself, and the list of the first step of
// a loop has none of its own keys at all.
function alsoOf(chart, loop, id, lists = loop ? roundOf(chart, loop) : null) {
  const { steps } = chart;
  if (!lists || id < loop.from || id > loop.to) return keysOf(steps[id].also);
  const own = steps[id].notes.map((note) => note.midi);
  const handed = (lists.handed.get(id) ?? []).filter((key) => !own.includes(key));
  if (id !== loop.from) return keysOf([...keysOf(steps[id].also), ...handed]);
  return keysOf([...keysOf(steps[id].also), ...lists.round, ...handed]).filter((key) => !own.includes(key));
}

// What alsoOf goes by for a loop: `round`, the keys the first step has for the loop coming round,
// and `handed`, the keys each step is handed, by step.
function roundOf(chart, loop) {
  const { steps } = chart;
  const first = steps[loop.from];
  const last = steps[loop.to];
  const lines = (chart.bars ?? []).map((bar) => bar.tick);
  const before = lines.filter((tick) => tick <= first.tick);
  const begins = before.length ? Math.max(...before) : first.tick;
  const follows = loop.to + 1 < steps.length ? steps[loop.to + 1].tick : Infinity;
  const over = lines.length ? Math.max(follows, Math.min(...lines.filter((tick) => tick > last.tick))) : follows;
  const spread = (chart.song?.ppq ?? 0) / 16;
  const struck = (from, to) => (chart.context ?? []).filter((note) => note.tick >= from && note.tick < to).map((note) => note.midi);
  const seam = [...struck(last.tick - spread, over), ...struck(begins, first.tick)];
  // What is struck around each step of the loop, and the keys of the step.
  const around = new Map();
  const own = new Map();
  for (let index = loop.from; index <= loop.to; index++) {
    own.set(index, steps[index].notes.map((note) => note.midi));
    const until = index + 1 < steps.length ? steps[index + 1].tick : Infinity;
    if (index > loop.from) around.set(index, struck(steps[index - 1].tick - spread, until));
    else around.set(index, [...seam, ...(index < loop.to ? struck(first.tick, until) : [])]);
  }
  // What each step is handed, going round the loop from nothing until it no longer changes.
  const handed = new Map();
  for (let round = 0, settled = false; !settled && round < steps.length + 2; round++) {
    settled = true;
    for (let index = loop.from; index <= loop.to; index++) {
      const next = index < loop.to ? index + 1 : loop.from;
      const on = keysOf([...(handed.get(index) ?? []), ...around.get(index)]).filter((key) => own.get(index).includes(key));
      if (on.join() !== (handed.get(next) ?? []).join()) settled = false;
      handed.set(next, on);
    }
  }
  return { round: [...keysOf(last.also), ...seam], handed };
}

// The events a session returns when a step is finished: by a match in wait mode, and left unconfirmed.
const hitEvent = (step) => ({ type: 'advance', step, status: 'hit', offset: null });
const unconfirmedEvent = (step) => ({ type: 'advance', step, status: 'unconfirmed', offset: null });

const types = (events) => events.map((event) => event.type);
const statuses = (session) => session.state.results.map((result) => result.status);
const near = (actual, expected, label, tolerance = 1e-9) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not ${expected}`);
};

// How long before it falls a beat of the count-in is announced, and how long after play is
// started the count-in begins.
const NOTICE = 0.15;

// The beats of a count-in among the events of a call, and what there is but for the count-in: its
// beats, and the word that target() is another one because of it.
const beatsOf = (events) => events.filter((event) => event.type === 'countin');
const others = (events) => events.filter((event) => !['countin', 'target'].includes(event.type));
const targetEvent = (step) => ({ type: 'target', step });

// Asserts that `events` are the count-in beats `expected`, given as [beat, time] pairs.
function expectBeats(events, expected, label = 'count-in') {
  assert.deepEqual(events.map((event) => [event.type, event.beat]), expected.map(([beat]) => ['countin', beat]), label);
  expected.forEach(([beat, time], i) => near(events[i].time, time, `${label}: when beat ${beat} falls`));
}

// A session in play-along mode, started at `now` with no count-in unless one is asked for: step i
// of a chart that begins at 0 then falls due at now + time / tempoScale. The delay is given as
// 80 ms unless a test says otherwise, so every strike is judged by it from the first.
function playAlong(chart, { now = 100, ...options } = {}) {
  const session = createSession(chart, { mode: 'tempo', countInBeats: 0, latency: 0.08, ...options });
  session.start(now);
  return session;
}

// When a step falls due on the clock of `now`, going by where the song stands: right after
// `start`, a `seek` or any other call, as long as the tempo is not changed in between.
function dueTime(session, chart, step, now) {
  return now + (chart.steps[step].time - session.state.songTime) / session.state.tempoScale;
}

// Lets time run until the current step falls due, its count-in included, and returns the time then.
function untilDue(session, chart, now) {
  const due = dueTime(session, chart, session.state.position, now);
  session.tick(due);
  return due;
}

// What the contract promises of the state at any moment: the counts are the tally of the
// results, the accuracy follows from them (unclear strikes and all that are not in it), nothing
// from the current step on has a result, only a session that is running is paused, and the
// target is the step play is on with the steps that follow queued behind it, each with the keys
// the chart gives it and those it may be struck with (see alsoOf), or nothing while play is not
// under way. In play-along mode the target says that it is timed, and there is none either while
// the song is still further before the step than any window and notice reach. `calledBack`: the
// session was just told of a strike made that early, so that the source is to be told of the step
// anew: at the next tick, however late it was with the strike.
function checkState(session, chart, label = 'state', calledBack = false) {
  const { mode, results, stats, position, running, paused, done, loop, autoAdvance } = session.state;
  const tally = { hits: 0, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0 };
  const counter = { hit: 'hits', early: 'early', late: 'late', miss: 'misses', skipped: 'skipped', unconfirmed: 'unconfirmed' };
  let finished = 0;
  for (const result of results) {
    assert.ok(result.status === 'pending' || result.status in counter, `${label}: status ${result.status}`);
    assert.ok(Number.isInteger(result.wrong) && result.wrong >= 0, `${label}: wrong count ${result.wrong}`);
    assert.ok(Number.isInteger(result.unclear) && result.unclear >= 0, `${label}: unclear count ${result.unclear}`);
    assert.ok(result.offset === null || Number.isFinite(result.offset), `${label}: offset ${result.offset}`);
    assert.equal(Object.keys(result).length, 4, `${label}: a result holds its status, offset and two counts, and nothing else`);
    tally.wrong += result.wrong;
    if (result.status === 'pending') continue;
    tally[counter[result.status]] += 1;
    finished += 1;
  }
  for (const key of Object.keys(tally)) assert.equal(stats[key], tally[key], `${label}: stats.${key} is the tally of the results`);
  const counted = [...Object.keys(tally), 'streak', 'bestStreak', 'accuracy'].sort();
  assert.deepEqual(Object.keys(stats).sort(), counted, `${label}: what the stats hold`);
  const tried = finished + tally.wrong;
  near(stats.accuracy, tried ? tally.hits / tried : 1, `${label}: accuracy`);
  assert.ok(stats.streak >= 0 && stats.streak <= stats.bestStreak, `${label}: streak ${stats.streak} within best ${stats.bestStreak}`);
  assert.equal(results.length, chart.steps.length, `${label}: one result per step`);
  const { latency, latencyKnown } = session.state;
  assert.ok(latency >= 0 && latency <= 0.35 && typeof latencyKnown === 'boolean', `${label}: delay ${latency}, known ${latencyKnown}`);
  assert.ok(Number.isInteger(autoAdvance) && autoAdvance >= 0, `${label}: autoAdvance ${autoAdvance}`);
  assert.ok(!(running && done), `${label}: running and done`);
  assert.ok(typeof paused === 'boolean' && (running || !paused), `${label}: paused ${paused} while running is ${running}`);
  assert.ok(Number.isInteger(position) && position >= 0 && position <= results.length, `${label}: position ${position}`);
  for (let i = position; i < results.length; i++) {
    const { status, offset, wrong: wrongs, unclear: tries } = results[i];
    const untouched = status === 'pending' && offset === null && ((wrongs === 0 && tries === 0) || i === position);
    if (!untouched) assert.fail(`${label}: step ${i} is still to be played, yet holds ${JSON.stringify(results[i])}`);
  }
  const target = session.target();
  if (!running || paused) {
    assert.equal(target, null, `${label}: no target unless play is under way`);
    return;
  }
  assert.equal(results[position].status, 'pending', `${label}: the current step is pending`);
  if (!target) {
    const early = session.state.songTime < chart.steps[position].time;
    assert.ok(mode === 'tempo' && (early || calledBack), `${label}: a target, but for a count-in`);
    return;
  }
  assert.equal(target.id, position, `${label}: the target is the current step`);
  // The queue: the steps that follow in playing order, round the loop, eight at most.
  const last = loop ? loop.to : results.length - 1;
  const following = (index) => (index < last ? index + 1 : loop ? loop.from : -1);
  const queue = [];
  for (let index = following(position); index >= 0 && queue.length < 8; index = following(index)) queue.push(index);
  assert.deepEqual(target.then.map((next) => next.id), queue, `${label}: the queue is the steps that follow`);
  const lists = loop ? roundOf(chart, loop) : null;
  const { then, past, far, old } = target;
  const waits = mode === 'wait';
  [target, ...then, ...(waits ? [...past, ...far] : [])].forEach(({ id, notes, held, also, ...rest }, place) => {
    const step = chart.steps[id];
    assert.deepEqual(notes, step.notes.map((note) => note.midi), `${label}: the keys of target ${id}`);
    assert.deepEqual(held, keysOf(step.held), `${label}: the held keys of target ${id}`);
    assert.deepEqual(also, alsoOf(chart, loop, id, lists), `${label}: the keys target ${id} may be struck with`);
    const around = place ? {} : { then, past, far, ...(old && { old }) };
    const more = waits ? { time: rest.time, ...around } : place ? {} : { then, timed: true };
    assert.deepEqual(rest, more, `${label}: what else target ${id} holds (place ${place})`);
  });
  if (!waits) return;
  // Around the queue: the steps of the last 30 s of song before the current one, also those before a loop, and those behind the
  // queue of the next 30 s, unless that has come round. Each says when it comes, and round the loop the queue counts on.
  const { time: here } = chart.steps[position];
  const steps = (from, to) => chart.steps.slice(from, to).map((step) => ({ id: step.index, time: step.time }));
  const placed = (list) => list.map(({ id, time }) => ({ id, time }));
  const before = steps(Math.max(0, position - 128), position).filter(({ time }) => here - time <= 30);
  assert.deepEqual(placed(past), before, `${label}: the steps before the current one`);
  // ... and all the steps before those, in one list of numbers: of each its time, and then its keys, the keys held with it and the
  // keys it may be struck with, each of the three with their number before them.
  const longGone = chart.steps.slice(0, position - past.length).flatMap((step) => {
    const keys = [step.notes.map((note) => note.midi), keysOf(step.held), alsoOf(chart, loop, step.index, lists)];
    return [step.time, ...keys.flatMap((list) => [list.length, ...list])];
  });
  assert.ok(old === undefined ? !longGone.length : old instanceof Float64Array, `${label}: the steps long gone by are numbers, or none`);
  assert.deepEqual([...(old ?? [])], longGone, `${label}: the steps long gone by`);
  const behind = queue.at(-1) === position + 8 ? steps(position + 9, Math.min(last, position + 136) + 1) : [];
  assert.deepEqual(placed(far), behind.filter(({ time }) => time - here <= 30), `${label}: the steps behind the queue`);
  assert.equal(target.time, here, `${label}: when the current step comes`);
  let laps = 0;
  let lap = null;
  then.forEach((next, i) => {
    if (next.id <= (i ? then[i - 1].id : position)) laps++;
    lap ??= laps ? next.time - chart.steps[next.id].time : null;
    near(next.time, chart.steps[next.id].time + laps * lap, `${label}: when target ${next.id} comes, ${laps} times round`);
    assert.ok(next.time > (i ? then[i - 1].time : here), `${label}: target ${next.id} comes after the one before it`);
  });
}

// ------------------------------------------------------- creation, state

test('a new session waits at the first step with nothing counted', () => {
  const chart = evenChart(5);
  const session = createSession(chart);
  assert.deepEqual(session.state, {
    mode: 'wait',
    running: false,
    paused: false,
    done: false,
    position: 0,
    songTime: 0,
    tempoScale: 1,
    loop: null,
    autoAdvance: 0,
    results: chart.steps.map(() => ({ status: 'pending', offset: null, wrong: 0, unclear: 0 })),
    stats: { hits: 0, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0, streak: 0, bestStreak: 0, accuracy: 1 },
    latency: 0.08,
    latencyKnown: false,
  });
  assert.equal(session.target(), null, 'nothing is listened for before start');
  checkState(session, chart);
});

test('the state is one live object', () => {
  const session = createSession(evenChart(3));
  const { state } = session;
  const { results, stats } = state;
  session.start(0);
  session.handle(match(0), 1);
  assert.equal(session.state, state);
  assert.equal(state.results, results);
  assert.equal(state.stats, stats);
  assert.equal(state.position, 1);
  assert.equal(results[0].status, 'hit');
});

test('the mode is wait unless play-along is asked for', () => {
  const chart = evenChart(2);
  assert.equal(createSession(chart, { mode: 'tempo' }).state.mode, 'tempo');
  for (const mode of ['wait', 'listen', '', null, 7, undefined]) {
    assert.equal(createSession(chart, { mode }).state.mode, 'wait', String(mode));
  }
});

test('startStep is clamped into the chart, or into the loop', () => {
  const chart = evenChart(10);
  const at = (options) => createSession(chart, options).state.position;
  assert.equal(at({ startStep: 4 }), 4);
  assert.equal(at({ startStep: 4.9 }), 4);
  assert.equal(at({ startStep: -3 }), 0);
  assert.equal(at({ startStep: 99 }), 9);
  assert.equal(at({ startStep: Infinity }), 9);
  assert.equal(at({ startStep: NaN }), 0);
  assert.equal(at({ startStep: 'x' }), 0);
  assert.equal(at({ startStep: 0, loop: { from: 3, to: 6 } }), 3);
  assert.equal(at({ startStep: 9, loop: { from: 3, to: 6 } }), 6);
  assert.equal(at({ startStep: 5, loop: { from: 3, to: 6 } }), 5);
  assert.equal(createSession(chart, { startStep: 4 }).state.songTime, 4, 'the song stands at the start step');
});

test('odd options are tolerated', () => {
  const chart = evenChart(4);
  const oddValues = [null, 0, 'x', [], { tempoScale: NaN }, { tempoScale: -1 }, { countInBeats: 'x' }];
  for (const options of [...oddValues, { loop: 5 }, { loop: { from: 'a', to: 2 } }]) {
    const session = createSession(chart, options);
    assert.equal(session.state.tempoScale, 1, JSON.stringify(options));
    assert.equal(session.state.loop, null, JSON.stringify(options));
    session.start(0);
    assert.equal(session.target().id, 0);
  }
  assert.equal(createSession(chart, { tempoScale: 0.5 }).state.tempoScale, 0.5);
  assert.equal(createSession(chart, { tempoScale: 100 }).state.tempoScale, 4, 'clamped');
  assert.equal(createSession(chart, { tempoScale: 0.001 }).state.tempoScale, 0.1, 'clamped');
});

// --------------------------------------------------------------- targets

test('the target is the current step with the next eight queued behind it', () => {
  const chart = makeChart([
    [0, [64, 48, 60], [36]],
    [1, [62]],
    [2, [65, 53], [41, 29]],
    ...[67, 69, 71, 72, 74, 76, 77, 79].map((midi, i) => [3 + i, [midi]]),
  ]);
  const session = createSession(chart);
  session.start(0);
  const then = [
    { id: 1, notes: [62], held: [], also: [] },
    { id: 2, notes: [53, 65], held: [29, 41], also: [] },
    ...[67, 69, 71, 72, 74, 76].map((midi, i) => ({ id: 3 + i, notes: [midi], held: [], also: [] })),
  ];
  const first = { id: 0, notes: [48, 60, 64], held: [36], also: [] };
  assert.deepEqual(session.target(), {
    ...first,
    then: then.map((next) => ({ ...next, time: next.id })),
    time: 0,
    past: [],
    far: [77, 79].map((midi, i) => ({ id: 9 + i, notes: [midi], held: [], also: [], time: 9 + i })),
  });
  session.handle(match(0), 1);
  assert.deepEqual(session.target().then.map((next) => next.id), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(session.target().past, [{ ...first, time: 0 }]);
  const timed = playAlong(chart);
  assert.deepEqual(timed.target(), { ...first, then, timed: true }, 'in play-along it says that the clock runs, and no more');
});

test('wait mode: a target says what lies behind the queue and before the current step, and when each step comes', () => {
  const chart = evenChart(400, 0.125);
  const session = createSession(chart, { startStep: 200 });
  session.start(0);
  const { time, then, past, far, old } = session.target();
  assert.deepEqual([time, ...then.map((next) => next.time)], [25, 25.125, 25.25, 25.375, 25.5, 25.625, 25.75, 25.875, 26]);
  assert.deepEqual([far.length, far[0].id, far.at(-1).id], [128, 209, 336], 'no more than 128 steps behind the queue');
  assert.deepEqual([past.length, past[0].id, past.at(-1).id], [128, 72, 199], 'no more than 128 steps, the nearest last');
  assert.deepEqual(far[0], { id: 209, notes: evenChart(400).steps[209].notes.map((note) => note.midi), held: [], also: [], time: 26.125 });
  // The 72 steps before those are numbers in one list, five for each of these: its time, one key, none held, none to be struck with it.
  assert.ok(old instanceof Float64Array);
  assert.equal(old.length, 72 * 5);
  assert.deepEqual([...old.slice(0, 10)], [0, 1, 60, 0, 0, 0.125, 1, 61, 0, 0]);
  assert.deepEqual([...old.slice(-5)], [71 * 0.125, 1, 60 + (71 % 12), 0, 0]);
  old.fill(0);
  assert.equal(session.target().old[2], 60, 'a list of its own with every call');
  checkState(session, chart);

  const around = (options, seconds = 0.125) => {
    const other = createSession(evenChart(400, seconds), options);
    other.start(0);
    if (!('lookahead' in options)) checkState(other, evenChart(400, seconds));
    return ['past', 'far'].map((which) => other.target()[which]?.map((next) => next.id));
  };
  const longGone = (options) => {
    const other = createSession(chart, options);
    other.start(0);
    return other.target().old;
  };
  const ends = ([one, other]) => [one[0], one.at(-1), other[0], other.at(-1)];
  assert.deepEqual(ends(around({ startStep: 200 }, 1)), [170, 199, 209, 230], 'no farther than 30 s of song to either side');
  assert.deepEqual(around({ startStep: 390 })[1], [399], 'to the end of the chart');
  assert.deepEqual(around({ startStep: 0 })[0], []);
  const none = [longGone({ startStep: 0 }), longGone({ startStep: 128 })];
  assert.deepEqual([...none, longGone({ startStep: 129 }).length], [undefined, undefined, 5], 'none while `past` holds them all');
  assert.equal(longGone({ startStep: 200, lookahead: 0 }), undefined);
  assert.deepEqual(ends(around({ startStep: 200, lookahead: 3 })), [72, 199, 204, 331], 'behind as long a queue as was asked for');
  assert.deepEqual(around({ startStep: 200, lookahead: 0 }), [undefined, undefined], 'a source that follows nobody has no use for it');
  // In a loop: nothing beyond its last step, and nothing at all behind the queue once that comes round. What lies before its first
  // step is told as ever: whoever runs up to a section from the bar before plays it, and must not pass for somebody farther on.
  assert.deepEqual(ends(around({ loop: { from: 190, to: 220 }, startStep: 200 })), [72, 199, 209, 220]);
  assert.deepEqual(ends(around({ loop: { from: 190, to: 220 }, startStep: 190 })), [62, 189, 199, 220]);
  assert.deepEqual(around({ loop: { from: 190, to: 208 }, startStep: 200 })[1], []);
  assert.deepEqual(around({ loop: { from: 190, to: 205 }, startStep: 200 })[1], []);
  assert.equal(longGone({ loop: { from: 190, to: 220 }, startStep: 190 }).length, 62 * 5);
});

test('wait mode: the steps long gone by are told as the loop of the moment has them', () => {
  // Round a loop its first step may be struck with what the other hand has around its last. 140 steps a second apart, each with a
  // key of the other hand, and play near the end of them: the first steps are long gone by.
  const chart = makeChart(Array.from({ length: 140 }, (_, i) => [i, [60 + (i % 12)], [], [36 + (i % 12)]]));
  const session = createSession(chart, { loop: { from: 0, to: 139 }, startStep: 135 });
  session.start(0);
  checkState(session, chart);
  const round = [...session.target().old];
  assert.equal(round.length, 105 * 6 + 1, 'the first step with two keys of the other hand, in the loop');
  session.setLoop(null, 1);
  checkState(session, chart);
  assert.deepEqual([...session.target().old].slice(0, 6), [0, 1, 60, 0, 1, 36], 'and with its own alone when the loop is gone');
});

test('as many steps are queued as are asked for, and a match is believed as far down', () => {
  const chart = evenChart(30);
  const from = (lookahead, options) => {
    const session = createSession(chart, { lookahead, ...options });
    session.start(0);
    return session;
  };
  const ids = (session) => session.target().then.map((next) => next.id);
  assert.deepEqual(ids(from(16)), Array.from({ length: 16 }, (_, i) => i + 1));
  assert.deepEqual([ids(from(1)), ids(from(0))], [[1], []]);
  for (const none of [undefined, null, -1, 2.5, NaN, Infinity, '16']) assert.equal(ids(from(none)).length, 8, String(none));
  assert.deepEqual(ids(from(5, { loop: { from: 2, to: 4 }, startStep: 3 })), [4, 2, 3, 4, 2]);
  const far = from(16);
  assert.deepEqual(far.handle(match(17), 1), [], 'further than the queue reaches');
  assert.equal(far.handle(match(16), 1).length, 17);
  const near = from(2, { startStep: 3 });
  assert.deepEqual(near.handle(match(6), 1), []);
  assert.deepEqual(near.handle(match(5, { skipped: [3, 4] }), 1), [unconfirmedEvent(3), unconfirmedEvent(4), hitEvent(5)]);
});

test('the queue runs out with the chart', () => {
  const session = createSession(evenChart(6), { startStep: 3 });
  session.start(0);
  assert.deepEqual(session.target().then.map((next) => next.id), [4, 5]);
  session.handle(match(3), 1);
  session.handle(match(4), 2);
  const { past, ...rest } = session.target();
  assert.deepEqual(rest, { id: 5, notes: [65], held: [], also: [], then: [], time: 5, far: [] });
  assert.equal(past.length, 5);
});

test('in a loop the queue carries on at its first step', () => {
  const chart = evenChart(10);
  const session = createSession(chart, { loop: { from: 2, to: 4 } });
  session.start(0);
  assert.deepEqual([session.target().id, ...session.target().then.map((next) => next.id)], [2, 3, 4, 2, 3, 4, 2, 3, 4]);
  session.handle(match(2), 1);
  session.handle(match(3), 2);
  assert.deepEqual([session.target().id, ...session.target().then.map((next) => next.id)], [4, 2, 3, 4, 2, 3, 4, 2, 3]);
  // The loop spans two bars, from 2 s to 6 s: each of its steps comes again 4 s after the last time.
  assert.deepEqual(session.target().then[0], { id: 2, notes: [62], held: [], also: [], time: 6 });
  assert.deepEqual(session.target().then.map((next) => next.time), [6, 7, 8, 10, 11, 12, 14, 15]);

  const one = createSession(chart, { loop: { from: 7, to: 7 } });
  one.start(0);
  assert.deepEqual([one.target().id, ...one.target().then.map((next) => next.id)], Array(9).fill(7), 'a loop of one step');

  const tempo = createSession(chart, { mode: 'tempo', loop: { from: 2, to: 4 }, startStep: 4 });
  tempo.start(0);
  untilDue(tempo, chart, 0);
  const inOrder = [4, 2, 3, 4, 2, 3, 4, 2, 3];
  assert.deepEqual([tempo.target().id, ...tempo.target().then.map((next) => next.id)], inOrder, 'in play-along mode too');
});

test('a target is built afresh: keys once each and in order, and the chart is left alone', () => {
  const chart = makeChart([
    [0, [60, 72]],
    [1, [62]],
  ]);
  chart.steps[0].notes = [{ midi: 72 }, { midi: 60 }, { midi: 72 }, { midi: 48 }];
  chart.steps[0].held = [50, 40, 50];
  const before = JSON.stringify(chart.steps);
  const session = createSession(chart);
  session.start(0);
  const target = session.target();
  assert.deepEqual(target.notes, [48, 60, 72]);
  assert.deepEqual(target.held, [40, 50]);
  target.notes.push(1);
  target.then.length = 0;
  assert.deepEqual(session.target().notes, [48, 60, 72], 'a caller that changes its target changes nothing here');
  assert.equal(session.target().then.length, 1);
  assert.equal(JSON.stringify(chart.steps), before);
});

test('there is no target before start or once done', () => {
  const session = createSession(evenChart(1));
  assert.equal(session.target(), null);
  session.start(0);
  assert.equal(session.target().id, 0);
  session.handle(match(0), 1);
  assert.equal(session.target(), null);
});

test('a target carries the keys its step may be struck with, and so does every target queued behind it', () => {
  // As chart.js makes the steps when one hand is practised: `also` lists the keys of the other hand around the step.
  const chart = makeChart([
    [0, [72], [], [48, 52, 55]],
    [1, [74], [72], []],
    [2, [76], [], [41]],
    [3, [77]],
    [4, [79], [], [43, 36]],
    [5, [81], [], [36]],
  ]);
  for (const mode of ['wait', 'tempo']) {
    const more = mode === 'tempo' ? { timed: true } : {};
    const session = createSession(chart, { mode, countInBeats: 0 });
    session.start(0);
    const keys = ({ time, past, far, then, ...target }) => ({ ...target, ...(then && { then: then.map(keys) }) });
    assert.deepEqual(keys(session.target()), {
      id: 0,
      notes: [72],
      held: [],
      also: [48, 52, 55],
      then: [
        { id: 1, notes: [74], held: [72], also: [] },
        { id: 2, notes: [76], held: [], also: [41] },
        { id: 3, notes: [77], held: [], also: [] },
        { id: 4, notes: [79], held: [], also: [36, 43] },
        { id: 5, notes: [81], held: [], also: [36] },
      ],
      ...more,
    }, `${mode}: a step the chart gives no list has none`);
    session.handle(match(0), 0.08);
    assert.deepEqual(session.target().also, []);
    assert.deepEqual(session.target().then.map((next) => next.also), [[41], [], [36, 43], [36]], `${mode}: down the queue as well`);
    checkState(session, chart);

    // In a loop too, but for its first step: round the loop the step before that one is the loop's
    // last, and what may be struck around the last may be struck while the first is waited for.
    const looped = createSession(chart, { mode, countInBeats: 0, loop: { from: 1, to: 4 } });
    looped.start(0);
    const once = [
      { id: 1, notes: [74], held: [72], also: [36, 43] },
      { id: 2, notes: [76], held: [], also: [41] },
      { id: 3, notes: [77], held: [], also: [] },
      { id: 4, notes: [79], held: [], also: [36, 43] },
    ];
    assert.deepEqual(keys(looped.target()), { ...once[0], then: [...once.slice(1), ...once, once[0]], ...more }, `${mode}: in a loop`);
    checkState(looped, chart);
  }

  // Whatever the chart holds there, a target has a list of keys: in order, each once.
  const odd = makeChart([
    [0, [60], [], [50, 40, 50, 'x', null, NaN, 45, Infinity]],
    [1, [62], [], 'x'],
    [2, [64], [], 7],
    [3, [65], [], { 0: 30, length: 1 }],
    [4, [67], [], [39]],
  ]);
  odd.steps[4].also = null;
  const before = JSON.stringify(odd.steps);
  const session = createSession(odd);
  session.start(0);
  const target = session.target();
  assert.deepEqual([target.also, ...target.then.map((next) => next.also)], [[40, 45, 50], [], [], [], []]);
  target.also.push(1);
  target.then[0].also.push(2);
  assert.deepEqual(session.target().also, [40, 45, 50], 'a caller that changes its target changes nothing here');
  assert.deepEqual(session.target().then[0].also, []);
  assert.equal(JSON.stringify(odd.steps), before, 'and the chart is left alone');
});

// The chart of one hand of a piece for two, as chart.js makes them: three bars of 4/4 at 120 to
// the minute, 480 ticks to the beat. The steps are those of the practised hand, each with the
// list chart.js gives it (what the other hand strikes from a 64th note before the step before it
// until the step after it, less the step's own keys), and `context` is the other hand:
//
//   bar 1                      | bar 2                                | bar 3
//   tick   0  240 480 960 1440 1680 | 1920 2400 2880 3340 3360   3600   | 3840 4320
//   step   72     74  76  77        | 79   81             83+86         | 84
//   other  48 50      52       53   | 55        57   86          59+83  | 48   45
//
// The other hand strikes two keys of step 6 itself: 86 just before that step, and 83 after it.
function twoHandChart() {
  const chart = makeChart([
    [0, [72], [], [48, 50]],
    [0.5, [74], [], [48, 50]],
    [1, [76], [], [52]],
    [1.5, [77], [], [52, 53]],
    [2, [79], [], [53, 55]],
    [2.5, [81], [], [55, 57, 86]],
    [3.5, [83, 86], [], [57, 59]],
    [4, [84], [], [45, 48, 59, 83, 86]],
  ]);
  const other = [
    [0, 48], [240, 50], [960, 52], [1680, 53], [1920, 55], [2880, 57], [3340, 86], [3600, 59], [3600, 83], [3840, 48], [4320, 45],
  ];
  chart.context = other.map(([tick, midi]) => ({ midi, hand: 'L', tick, dur: 240, time: tick / 960, seconds: 0.25 }));
  return chart;
}

// The target of a session and the first four queued behind it (checkState goes through all of them).
const upcoming = (session) => [session.target(), ...session.target().then.slice(0, 4)];
// What those may be struck with.
const alsoLists = (session) => upcoming(session).map((target) => target.also);

test('the first step of a loop may be struck with what the other hand plays where the loop comes round', () => {
  const chart = twoHandChart();
  const lists = chart.steps.map((step) => step.also);
  // The loop, and what its first step may be struck with.
  const cases = [
    // Bar 2. The last step's list, and what the other hand strikes with two keys of that step itself, which no list of the chart has.
    [{ from: 4, to: 6 }, [53, 55, 57, 59, 83, 86]],
    // Bar 1. The other hand's last note of the bar comes after the last step.
    [{ from: 0, to: 3 }, [48, 50, 52, 53]],
    // A loop that ends in the middle of bar 2 is played to the bar line: 59 and 83 come after the step that follows it.
    [{ from: 4, to: 5 }, [53, 55, 57, 59, 83, 86]],
    // A loop that begins in the middle of bar 2 is played from the bar line: 55 is in neither list. It goes on to the end of
    // the song with the last step of the chart. And 83 and 86, which the last step's list has, are keys of the first step.
    [{ from: 6, to: 7 }, [45, 48, 55, 57, 59]],
    // A loop of one step: the whole of its bar.
    [{ from: 2, to: 2 }, [48, 50, 52, 53]],
    [{ from: 5, to: 5 }, [55, 57, 59, 83, 86]],
    // The whole chart, round and round.
    [{ from: 0, to: 7 }, [45, 48, 50, 59, 83, 86]],
    // Given the other way round, a loop is the same loop.
    [{ from: 6, to: 4 }, [53, 55, 57, 59, 83, 86]],
  ];
  for (const [loop, expected] of cases) {
    const first = Math.min(loop.from, loop.to);
    const last = Math.max(loop.from, loop.to);
    for (const options of [{ mode: 'wait' }, { mode: 'tempo' }, { mode: 'tempo', countInBeats: 0 }]) {
      const label = `steps ${first} to ${last}, ${JSON.stringify(options)}`;
      const session = createSession(chart, { ...options, loop });
      session.start(0);
      let now = untilDue(session, chart, 0);
      // From the first time round, and as the current target as well as down the queue.
      assert.deepEqual(session.target().also, expected, `${label}: the first step, as play starts at it`);
      // alsoOf, which the other tests go by through checkState, says the same.
      assert.deepEqual(alsoOf(chart, session.state.loop, first), expected, `${label}: alsoOf`);
      checkState(session, chart, label);
      for (let round = 0; round < 2 * (last - first + 1); round++) {
        const target = session.target();
        for (const { id, also } of [target, ...target.then]) {
          assert.deepEqual(also, id === first ? expected : lists[id], `${label}: step ${id}, with step ${target.id} the current one`);
        }
        session.handle(match(target.id), now);
        now = untilDue(session, chart, now);
      }
      assert.equal(session.state.position, first, `${label}: twice round`);
      checkState(session, chart, label);
    }
  }

  // The list goes with the loop: it changes when the loop does, even where nothing else moves, and with no loop it is the chart's.
  const session = createSession(chart, { startStep: 4 });
  session.start(0);
  assert.deepEqual(alsoLists(session), [4, 5, 6, 7].map((step) => lists[step]), 'no loop: the lists of the chart');
  session.setLoop({ from: 4, to: 6 });
  assert.deepEqual(alsoLists(session), [[53, 55, 57, 59, 83, 86], lists[5], lists[6], [53, 55, 57, 59, 83, 86], lists[5]]);
  session.setLoop({ from: 4, to: 7 });
  assert.equal(session.state.position, 4);
  assert.deepEqual(alsoLists(session), [[45, 48, 53, 55, 59, 83, 86], lists[5], lists[6], lists[7], [45, 48, 53, 55, 59, 83, 86]]);
  session.setLoop({ from: 2, to: 7 });
  assert.deepEqual(alsoLists(session), [lists[4], lists[5], lists[6], lists[7], [45, 48, 50, 52, 59, 83, 86]], 'a step inside the loop');
  session.setLoop(null);
  assert.deepEqual(alsoLists(session), [4, 5, 6, 7].map((step) => lists[step]));
  session.setLoop({ from: 6, to: 7 }, 1);
  const round = [45, 48, 55, 57, 59];
  assert.deepEqual(alsoLists(session), [round, lists[7], round, lists[7], round], 'play moved to the loop');
  session.seek(7, 2);
  assert.deepEqual(alsoLists(session), [lists[7], round, lists[7], round, lists[7]]);
  // A list handed out is the caller's own.
  session.target().then[0].also.push(1);
  session.seek(6, 3);
  session.target().also.length = 0;
  assert.deepEqual(session.target().also, [45, 48, 55, 57, 59], 'a caller that changes its target changes nothing here');
  checkState(session, chart);
  assert.deepEqual(chart.steps.map((step) => step.also), lists, 'and the chart is left alone');
});

test('the first step of a loop: which notes of the other hand count, to the tick', () => {
  // The steps of twoHandChart with no lists at all, so that every key comes from the notes of the other hand.
  const chart = twoHandChart();
  for (const step of chart.steps) delete step.also;
  const other = (notes) => notes.map(([tick, midi]) => ({ midi, tick }));
  // Notes round the start of bar 2 (the bar line at 1920), its second step (2400), its last step (3360) and its end
  // (the bar line and the next step at 3840). A 64th note is 30 ticks. Key 81 is the key of the step at 2400.
  chart.context = other([
    [1919, 35], [1920, 36], [2399, 37], [2400, 38], [2500, 81], [3329, 30], [3330, 31], [3360, 32], [3839, 33], [3840, 34],
  ]);
  const firstOf = (loop, given = chart) => {
    const session = createSession(given, { loop });
    session.start(0);
    return session.target().also;
  };
  const cases = [
    [{ from: 4, to: 6 }, [31, 32, 33], 'bar 2: from a 64th note before its last step to the bar line, and nothing before its first step'],
    [{ from: 5, to: 6 }, [31, 32, 33, 36, 37], 'begun in the middle of the bar: from the bar line until the first step as well'],
    [{ from: 4, to: 5 }, [30, 31, 32, 33, 37, 38, 81], 'ended in the middle of the bar: until the bar line, past the step that follows'],
    [{ from: 5, to: 5 }, [30, 31, 32, 33, 36, 37, 38], 'one step: the whole bar, less the key of the step'],
    [{ from: 0, to: 3 }, [35], 'bar 1: its last tick'],
    [{ from: 6, to: 7 }, [30, 31, 33, 34, 36, 37, 38, 81], 'ended with the last step of the chart: until the end of the song'],
  ];
  for (const [loop, expected, label] of cases) {
    assert.deepEqual(firstOf(loop), expected, label);
    assert.deepEqual(alsoOf(chart, loop, loop.from), expected, `alsoOf, which the other tests go by, says the same: ${label}`);
  }

  // Where the step that follows the loop comes later than the bar line, the loop is over at that step.
  const sparse = twoHandChart();
  sparse.steps.splice(6, 1);
  sparse.steps[6].tick = 5280;
  for (const step of sparse.steps) delete step.also;
  sparse.context = other([[2500, 40], [3900, 41], [5000, 42], [5279, 43], [5280, 44]]);
  assert.deepEqual(firstOf({ from: 4, to: 5 }, sparse), [40, 41, 42, 43]);
  assert.deepEqual(alsoOf(sparse, { from: 4, to: 5 }, 4), [40, 41, 42, 43]);

  // A chart with no bars has no bar lines: the loop begins with its first step and is over at the step that follows its last.
  for (const bars of [[], undefined, 'bars', [null, 'x', {}, { tick: 'x' }, { tick: NaN }]]) {
    const barless = { ...chart, bars };
    const label = `bars ${JSON.stringify(bars)}`;
    assert.deepEqual(firstOf({ from: 4, to: 6 }, barless), [31, 32, 33], label);
    assert.deepEqual(firstOf({ from: 5, to: 5 }, barless), [30, 31, 37, 38], `${label}: until step 6, and nothing before step 5`);
    assert.deepEqual(firstOf({ from: 6, to: 7 }, barless), [33, 34], `${label}: after the last step of the chart, to the end of the song`);
  }
  // One that does not say how many ticks a quarter note has: nothing before the last step.
  for (const song of [undefined, { ...chart.song, ppq: undefined }, { ...chart.song, ppq: 'x' }, { ...chart.song, ppq: -480 }]) {
    assert.deepEqual(firstOf({ from: 4, to: 6 }, { ...chart, song }), [32, 33], `ppq ${song && song.ppq}`);
  }

  // A chart whose steps have no ticks, or that has no notes of the other hand, has nothing but the lists of the two steps.
  const listed = twoHandChart();
  const untimed = { ...listed, steps: listed.steps.map((step) => ({ ...step, tick: undefined })) };
  assert.deepEqual(firstOf({ from: 4, to: 6 }, untimed), [53, 55, 57, 59]);
  assert.deepEqual(firstOf({ from: 6, to: 7 }, untimed), [45, 48, 57, 59], 'less the keys of the first step, as ever');
  for (const context of [undefined, null, [], 'notes', 7, { length: 3 }]) {
    assert.deepEqual(firstOf({ from: 4, to: 6 }, { ...listed, context }), [53, 55, 57, 59], `context ${JSON.stringify(context)}`);
  }
  // And whatever else is found among the notes is passed over: only one with a tick and a key counts.
  const junk = [null, 7, 'x', {}, [], { tick: 3400 }, { midi: 20 }, { tick: 'x', midi: 21 }, { tick: 3400, midi: 'a' }];
  const lost = [{ tick: NaN, midi: 22 }, { tick: Infinity, midi: 23 }];
  const odd = { ...listed, context: [...junk, ...lost, { tick: 3400, midi: 24 }, { tick: 3400, midi: 24 }] };
  assert.deepEqual(firstOf({ from: 4, to: 6 }, odd), [24, 53, 55, 57, 59]);
  // Nor does a step that is not there, or has nothing in it, stand in the way.
  const holes = { ...listed, steps: [null, {}, { notes: 'x', also: 'y', tick: 'z' }, ...listed.steps.slice(3)] };
  assert.deepEqual(firstOf({ from: 0, to: 2 }, holes), []);
  assert.deepEqual(firstOf({ from: 1, to: 6 }, holes), [57, 59, 83, 86], 'the end of the loop is known, its start is not');
});

test('a loop begins and ends with its bars where their first beats are struck early', () => {
  // A step on the first beat of every bar and one on the third of the first two, and the other hand on every second beat.
  const chart = makeChart([[0, [60]], [1, [62]], [2, [64]], [3, [65]], [4, [67]], [6, [69]], [8, [71]]]);
  const other = (tick, midi) => ({ midi, hand: 'L', tick, dur: 240, time: tick / 960, seconds: 0.25 });
  chart.context = Array.from({ length: 10 }, (_, i) => other(480 + 960 * i, 30 + i));
  for (const index of [2, 4, 5]) struckEarly(chart, index);
  const firstOf = (loop) => {
    const session = createSession(chart, { loop });
    session.start(0);
    return session.target().also;
  };
  assert.deepEqual(firstOf({ from: 2, to: 3 }), [33], 'bar 2: what is struck after its last step, and nothing of the bar before');
  assert.deepEqual(firstOf({ from: 2, to: 4 }), [34, 35], 'bars 2 and 3: to the end of the bar in which only the first beat is struck');
  // The step that follows is struck early too, and with the line after it the loop is over.
  chart.context.push(other(5755, 50));
  assert.deepEqual(firstOf({ from: 4, to: 4 }), [34, 35, 50], 'bar 3');
});

// Two bars of 4/4 at 120 to the minute for the hand that is practised, a note on every beat. The
// chart lists nothing for the other hand: all there is of it are its notes (`context`).
//
//   bar 1                                    | bar 2
//   tick   0   240  480  960  1200 1440 1680 | 1920 2400 2880 3360 3600
//   step   60       62   64        65        | 67   67   69   71
//   other      40             65        60   |                     67
//
// The other hand strikes the key of step 3 before that step, the key of step 0 at the end of bar
// 1, and the key of steps 4 and 5 at the end of bar 2.
function sharedKeysChart() {
  const chart = makeChart([[0, [60]], [0.5, [62]], [1, [64]], [1.5, [65]], [2, [67]], [2.5, [67]], [3, [69]], [3.5, [71]]]);
  const other = [[240, 40], [1200, 65], [1680, 60], [3600, 67]];
  chart.context = other.map(([tick, midi]) => ({ midi, hand: 'L', tick, dur: 240, time: tick / 960, seconds: 0.25 }));
  return chart;
}

test('a key both hands strike is handed on round a loop, to the step played next that does not strike it', () => {
  const chart = sharedKeysChart();
  // The lists of the target and of those queued behind it, by step.
  const listsOf = (session, given = chart) => {
    checkState(session, given);
    return Object.fromEntries(upcoming(session).map((target) => [target.id, target.also]));
  };
  const looped = (loop, given = chart) => {
    const session = createSession(given, { loop });
    session.start(0);
    return listsOf(session, given);
  };
  // Played through, the targets are the chart's: it lists nothing.
  const through = createSession(chart);
  through.start(0);
  assert.deepEqual(listsOf(through), { 0: [], 1: [], 2: [], 3: [], 4: [] });

  // Bar 1. The other hand strikes the key of the last step before that step is struck: it counts for the step,
  // and the practised hand's own strike finds the first step waited for. And it strikes the key of the first step
  // at the end of the bar, where that step is waited for: the practised hand's strike finds the second.
  assert.deepEqual(looped({ from: 0, to: 3 }), { 0: [65], 1: [60], 2: [], 3: [] });
  // Bar 2. Its first two steps both strike the key the other hand strikes at the end of the bar: of three strikes
  // two count for them, and the third finds the third step.
  assert.deepEqual(looped({ from: 4, to: 7 }), { 4: [], 5: [], 6: [67], 7: [] });
  assert.deepEqual(looped({ from: 5, to: 6 }), { 5: [], 6: [67] }, 'handed by the first step of two to the last');
  // A key every step of the loop strikes is a key to strike all the way round, and in no list.
  assert.deepEqual(looped({ from: 4, to: 4 }), { 4: [] });
  assert.deepEqual(looped({ from: 4, to: 5 }), { 4: [], 5: [] });
  // Both bars. Within the loop a step hands on as the chart would have it listed, here where the chart lists
  // nothing: the key of step 3 to step 4. What is struck at the end of bar 1 is not at the seam of this loop.
  assert.deepEqual(looped({ from: 0, to: 7 }), { 0: [67], 1: [], 2: [], 3: [], 4: [65] });
  // Begun in the middle of a bar: the head of the bar is played before the first step, the key of that step in it.
  assert.deepEqual(looped({ from: 3, to: 4 }), { 3: [40, 67], 4: [65] });

  // The lists change with the loop, and go when it goes.
  const session = createSession(chart, { loop: { from: 0, to: 3 } });
  session.start(0);
  assert.deepEqual(session.handle(match(0), 1), [hitEvent(0)]);
  assert.deepEqual(listsOf(session), { 1: [60], 2: [], 3: [], 0: [65] });
  session.setLoop({ from: 1, to: 3 }, 2);
  assert.deepEqual(listsOf(session), { 1: [40, 60, 65], 2: [], 3: [] }, 'step 1 is the first step now: the head of the bar is its seam');
  session.setLoop(null, 3);
  assert.deepEqual(listsOf(session), { 1: [], 2: [], 3: [], 4: [], 5: [] });
  // A list handed out is the caller's own.
  session.setLoop({ from: 0, to: 3 }, 4);
  session.target().then[3].also.push(99);
  session.target().also.length = 0;
  assert.deepEqual(listsOf(session), { 1: [60], 2: [], 3: [], 0: [65] });

  // What is handed on goes by the notes of the other hand. A chart that has none hands nothing on, whatever it lists.
  const ownAnd50 = (step) => ({ ...step, also: [...step.notes.map((note) => note.midi), 50] });
  const listed = { ...chart, context: undefined, steps: chart.steps.map(ownAnd50) };
  // (Its lists stay as they are, own keys and all, but for that of the first step.)
  assert.deepEqual(looped({ from: 0, to: 3 }, listed), { 0: [50, 65], 1: [50, 62], 2: [50, 64], 3: [50, 65] });
  // And a chart whose lists are chart.js's own is handed what is handed on round the loop on top of them.
  const both = { ...chart, steps: chart.steps.map((step, index) => ({ ...step, also: index === 1 ? [40] : index === 4 ? [60, 65] : [] })) };
  assert.deepEqual(looped({ from: 0, to: 3 }, both), { 0: [65], 1: [40, 60], 2: [], 3: [] });
  assert.equal(JSON.stringify(chart.steps.map((step) => step.also)), JSON.stringify(Array(8).fill(undefined)), 'the chart is left alone');
});

// -------------------------------------------------------------- wait mode

test('wait mode: a match for the current step moves on, however long it took', () => {
  const chart = evenChart(4, 0.5);
  const session = createSession(chart);
  const { stats } = session.state;
  session.start(10);
  assert.equal(session.state.running, true);
  assert.deepEqual(session.tick(500), [], 'time passing does nothing');
  assert.deepEqual(session.handle(match(0), 501), [{ type: 'advance', step: 0, status: 'hit', offset: null }]);
  assert.equal(session.state.position, 1);
  assert.equal(session.state.songTime, 0.5, 'the song stands at the current step');
  assert.deepEqual(session.state.results[0], { status: 'hit', offset: null, wrong: 0, unclear: 0 });
  assert.deepEqual(stats, {
    hits: 1, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0, streak: 1, bestStreak: 1, accuracy: 1,
  });
  checkState(session, chart);
});

test('wait mode: a match for a step further down the queue finishes every step up to it', () => {
  const chart = evenChart(16);
  const session = createSession(chart);
  session.start(0);
  assert.deepEqual(session.handle(match(3), 1), [0, 1, 2, 3].map((step) => ({ type: 'advance', step, status: 'hit', offset: null })));
  assert.equal(session.state.position, 4);
  assert.equal(session.state.stats.hits, 4);
  assert.equal(session.state.stats.streak, 4);
  assert.deepEqual(session.handle(match(13), 2), [], 'nine ahead is further than the queue reaches');
  assert.deepEqual(session.handle(match(12), 2).map((event) => event.step), [4, 5, 6, 7, 8, 9, 10, 11, 12], 'eight ahead is its last');
  assert.equal(session.state.position, 13);
  checkState(session, chart);
});

test('wait mode: the queue is followed round the loop', () => {
  const chart = evenChart(8);
  const session = createSession(chart, { loop: { from: 2, to: 4 }, startStep: 4 });
  session.start(0);
  const events = session.handle(match(3), 1);
  assert.deepEqual(events.map((event) => [event.type, event.step]), [['advance', 4], ['loop', 2], ['advance', 2], ['advance', 3]]);
  assert.equal(session.state.position, 4);
  checkState(session, chart);
});

test('wait mode: stale and malformed matches are ignored', () => {
  const chart = evenChart(16);
  const session = createSession(chart);
  session.start(0);
  for (const id of [0, 1, 2]) session.handle(match(id), 1);
  for (const id of [0, 2, 12, 15, 99, -1, 3.5, '3', null, undefined, NaN, {}, [3]]) {
    assert.deepEqual(session.handle(match(id), 2), [], `match for ${JSON.stringify(id)}`);
  }
  assert.deepEqual(session.handle({ type: 'match' }, 2), [], 'a match that names no step');
  assert.equal(session.state.position, 3);
  assert.equal(session.state.stats.hits, 3);
  checkState(session, chart);
});

test('wait mode: after a seek only a match for the very step sought is believed', () => {
  const chart = evenChart(20);
  const session = createSession(chart);
  session.start(0);
  for (let id = 0; id < 12; id++) session.handle(match(id), 1);
  session.seek(10, 2);
  assert.deepEqual(session.handle(match(12), 2), [], 'reported from where play was, though step 12 is in the queue of step 10');
  assert.deepEqual(session.handle(match(11), 2), []);
  assert.equal(session.state.position, 10);
  assert.deepEqual(types(session.handle(match(10), 3)), ['advance']);
  assert.deepEqual(session.handle(match(12), 4).map((event) => event.step), [11, 12], 'once in step again, the queue is trusted again');

  session.setLoop({ from: 14, to: 16 });
  assert.equal(session.state.position, 14);
  assert.deepEqual(session.handle(match(15), 5), [], 'a jump made by setLoop is a jump too');
  assert.deepEqual(types(session.handle(match(14), 5)), ['advance']);
  checkState(session, chart);
});

test('wrong strikes count against the current step and end the streak', () => {
  const chart = evenChart(5);
  const session = createSession(chart);
  const { stats } = session.state;
  session.start(0);
  session.handle(match(0), 1);
  assert.deepEqual(session.handle(wrong(1, [61, 30, 30]), 2), [{ type: 'wrong', step: 1, notes: [30, 61] }]);
  assert.deepEqual(session.state.results[1], { status: 'pending', offset: null, wrong: 1, unclear: 0 });
  assert.deepEqual(stats, {
    hits: 1, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 1, streak: 0, bestStreak: 1, accuracy: 0.5,
  });
  session.handle(wrong(1), 3);
  const unnamed = session.handle({ type: 'wrong' }, 4);
  assert.deepEqual(unnamed, [{ type: 'wrong', step: 1, notes: [] }], 'a wrong strike that names no step is taken for the current one');
  assert.equal(session.state.results[1].wrong, 3);
  assert.deepEqual(session.handle(wrong(0), 5), [], 'judged against a step play has left');
  assert.deepEqual(session.handle(wrong(2), 5), [], 'judged against a step play is not on yet');
  assert.equal(session.state.stats.wrong, 3);
  assert.equal(session.state.position, 1, 'a wrong strike does not move on');
  session.handle(match(1), 6);
  assert.deepEqual(session.state.results[1], { status: 'hit', offset: null, wrong: 3, unclear: 0 });
  assert.equal(session.state.stats.streak, 1);
  near(session.state.stats.accuracy, 2 / 5, 'two hits out of two steps and three wrong strikes');
  checkState(session, chart);
});

test('skip gives the current step up', () => {
  const chart = evenChart(3);
  const session = createSession(chart);
  const { stats } = session.state;
  session.start(0);
  session.handle(match(0), 1);
  assert.deepEqual(session.skip(2), [{ type: 'advance', step: 1, status: 'skipped', offset: null }]);
  assert.deepEqual(session.state.results[1], { status: 'skipped', offset: null, wrong: 0, unclear: 0 });
  assert.equal(session.state.position, 2);
  assert.deepEqual(stats, {
    hits: 1, early: 0, late: 0, misses: 0, skipped: 1, unconfirmed: 0, wrong: 0, streak: 0, bestStreak: 1, accuracy: 0.5,
  });
  assert.deepEqual(session.handle(match(1), 3), [], 'a match for the skipped step is stale');
  assert.deepEqual(types(session.skip(4)), ['advance', 'done'], 'the last step can be skipped as well');
  checkState(session, chart);
});

test('wait mode: the session is done after the last step', () => {
  const chart = evenChart(3, 1, { duration: 7 });
  const session = createSession(chart);
  session.start(0);
  session.handle(match(0), 1);
  session.handle(match(1), 2);
  const events = session.handle(match(2), 3);
  assert.deepEqual(types(events), ['advance', 'done']);
  assert.equal(events[1].step, 2);
  assert.equal(events[1].summary.hits, 3);
  assert.equal(session.state.running, false);
  assert.equal(session.state.done, true);
  assert.equal(session.state.position, 3);
  assert.equal(session.state.songTime, 7, 'the song stands at its end');
  assert.equal(session.target(), null);
  assert.deepEqual(session.handle(match(2), 4), []);
  assert.deepEqual(session.handle(wrong(2), 4), []);
  assert.deepEqual(session.tick(5), []);
  assert.deepEqual(session.skip(6), []);
  session.start(7);
  assert.equal(session.state.running, false, 'start does not run a finished session again');
  assert.equal(session.state.stats.hits, 3);
  checkState(session, chart);
});

test('wait mode: a loop comes round, pass after pass', () => {
  const chart = evenChart(6);
  const session = createSession(chart, { loop: { from: 1, to: 3 } });
  const { stats } = session.state;
  session.start(0);
  assert.equal(session.state.position, 1);
  assert.equal(session.state.songTime, 1);
  session.handle(wrong(1), 1);
  session.handle(match(1), 2);
  session.handle(match(2), 3);
  const events = session.handle(match(3), 4);
  assert.deepEqual(types(events), ['advance', 'loop']);
  assert.deepEqual(events[1], {
    type: 'loop',
    step: 1,
    pass: 1,
    summary: {
      steps: 3,
      played: 3,
      hits: 3,
      early: 0,
      late: 0,
      misses: 0,
      skipped: 0,
      unconfirmed: 0,
      wrong: 1,
      accuracy: 0.75,
      bestStreak: 3,
      sections: [{ section: 0, label: 'Song', name: 'Song', played: 3, hits: 3, unconfirmed: 0, wrong: 1, accuracy: 0.75 }],
      trouble: [{ step: 1, wrong: 1, misses: 0 }],
    },
  });
  assert.equal(session.state.position, 1);
  assert.equal(session.state.songTime, 1);
  assert.equal(session.state.running, true);
  assert.equal(session.state.done, false);
  assert.deepEqual(statuses(session), Array(6).fill('pending'), 'the steps of the loop are to be played again');
  assert.deepEqual(stats, {
    hits: 0, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0, streak: 3, bestStreak: 3, accuracy: 1,
  });
  checkState(session, chart);

  session.skip(5);
  session.handle(match(2), 6);
  const again = session.handle(match(3), 7);
  assert.equal(again[1].pass, 2);
  assert.equal(again[1].summary.skipped, 1);
  assert.equal(again[1].summary.hits, 2);
  assert.deepEqual([session.state.stats.streak, again[1].summary.bestStreak], [2, 3], 'the best streak is that of the session');
  assert.deepEqual(again[1].summary.trouble, [{ step: 1, wrong: 1, misses: 1 }], 'trouble is counted over every pass');
  checkState(session, chart);
});

test('nothing happens before start', () => {
  for (const mode of ['wait', 'tempo']) {
    const chart = evenChart(3);
    const session = createSession(chart, { mode, countInBeats: 0 });
    const before = JSON.stringify(session.state);
    assert.deepEqual(session.handle(match(0), 1), []);
    assert.deepEqual(session.handle(wrong(0), 2), []);
    assert.deepEqual(session.tick(1000), []);
    assert.deepEqual(session.skip(1001), []);
    assert.equal(JSON.stringify(session.state), before, mode);
    session.start(2000);
    assert.equal(session.state.running, true);
    assert.equal(session.target().id, 0);
  }
});

test('events of other types are ignored', () => {
  for (const mode of ['wait', 'tempo']) {
    const chart = evenChart(3);
    const session = createSession(chart, { mode, countInBeats: 0 });
    session.start(0);
    const before = JSON.stringify(session.state.results);
    const others = [
      { type: 'hear', time: 1, level: -20, notes: [] },
      { type: 'bogus', id: 0 },
    ];
    for (const event of [...others, { id: 0 }, {}, null, undefined, 'match', 42, [], true]) {
      assert.deepEqual(session.handle(event, 0.01), [], `${mode}: ${JSON.stringify(event)}`);
    }
    assert.equal(JSON.stringify(session.state.results), before);
    assert.equal(session.state.position, 0);
  }
});

// ------------------------------------------------- play along: the clock

// The count-in a session gives before the step play starts at: its beats, when that step falls
// due (play is started at 100), and how many beats before the step each of them falls.
function countInOf(chart, options) {
  const session = createSession(chart, { mode: 'tempo', ...options });
  session.start(100);
  const step = session.state.position;
  const due = dueTime(session, chart, step, 100);
  // One late tick announces every beat, with the time each fell at, and has the source listen.
  const all = session.tick(due - 0.001);
  const events = beatsOf(all);
  assert.deepEqual(all, [...events, targetEvent(step)], 'nothing but the count-in happens before the step is due');
  const spacing = events.length > 1 ? events[1].time - events[0].time : null;
  const before = events.map((event) => (due - event.time) / (spacing ?? 1));
  return { session, events, due, spacing, before };
}

test('play along: every beat of the count-in is announced once, 0.15 s before it falls', () => {
  const chart = evenChart(4, 0.5);
  const session = createSession(chart, { mode: 'tempo' });
  near(session.state.songTime, -2 - NOTICE, 'the song stands four beats and the notice before the first step');
  session.start(10);
  near(session.state.songTime, -2 - NOTICE, 'song time');
  const [first, ...rest] = session.tick(10);
  assert.deepEqual(rest, []);
  assert.deepEqual({ ...first, time: null }, { type: 'countin', step: 0, beat: 1, of: 4, barBeat: 1, downbeat: true, time: null });
  near(first.time, 10 + NOTICE, 'the first beat falls 0.15 s after the start: it has its notice like the others');
  assert.deepEqual(session.tick(10), []);
  assert.deepEqual(session.tick(10.49), [], 'the second beat falls at 10.65, and that is more than 0.15 s away');
  expectBeats(session.tick(10.51), [[2, 10.65]]);
  expectBeats(session.tick(11.6), [[3, 11.15], [4, 11.65]], 'a late tick announces every beat it missed, with the time each fell at');
  near(session.state.songTime, -0.55, 'song time');
  assert.deepEqual(beatsOf(session.tick(12.15)), []);
  near(session.state.songTime, 0, 'the first step falls due one beat after the last beat of the count-in');
  assert.equal(session.state.position, 0);
  assert.equal(session.target().id, 0);
  checkState(session, chart);
});

test('play along: a page that ticks every frame hears of each beat, and of the step to listen for, in time', () => {
  // 116 to the minute, as the song is: a beat every 517 ms. The page draws 60 or 30 frames a
  // second, starts anywhere against its frames, and may now and then be held up for six frames.
  const beat = 60 / 116;
  const pages = [
    ['60 a second', 1 / 60, 0, 0.13],
    ['30 a second', 1 / 30, 0, 0.11],
    ['held up', 1 / 60, 9, 0.04],
  ];
  for (const [label, frame, heldUpEvery, leastNotice] of pages) {
    for (const tempoScale of [1, 0.6]) {
      for (let run = 0; run < 40; run++) {
        const chart = evenChart(4, beat, { bpm: 116 });
        const session = createSession(chart, { mode: 'tempo', tempoScale });
        const start = 5 + run * 0.00137;
        session.start(start);
        const due = dueTime(session, chart, 0, start);
        const heard = [];
        const told = [];
        let now = start + (run % 7) * 0.002;
        for (let frames = 1; now < due; frames++) {
          for (const event of session.tick(now)) (event.type === 'countin' ? heard : told).push({ event, now });
          now += heldUpEvery && frames % heldUpEvery === 0 ? 6 * frame : frame;
        }
        const where = `${label}, tempo ${tempoScale}, run ${run}`;
        assert.deepEqual(heard.map(({ event }) => [event.type, event.beat]), [1, 2, 3, 4].map((n) => ['countin', n]), where);
        heard.forEach(({ event, now: announced }, i) => {
          const notice = event.time - announced;
          assert.ok(notice >= leastNotice && notice <= NOTICE + 1e-9, `${where}: beat ${event.beat} was announced ${notice} s ahead`);
          near(event.time, due - ((4 - i) * beat) / tempoScale, `${where}: beat ${event.beat} falls on the beat`);
        });
        // The step can be struck from 0.18 s before it falls due.
        assert.deepEqual(told.map(({ event }) => event), [targetEvent(0)], where);
        const notice = due - 0.18 - told[0].now;
        assert.ok(notice >= leastNotice && notice <= NOTICE + 1e-9, `${where}: the source hears of the step ${notice} s ahead`);
      }
    }
  }
});

test('play along: the count-in begins on a bar line and has a beat on every beat up to the step', () => {
  // 4/4 at 120: a beat is half a second. Steps on and off the beat of the first bar.
  const chart = makeChart([
    [0, [60]],
    [0.25, [62]],
    [0.5, [64]],
    [0.75, [65]],
    [1.5, [67]],
    [1.875, [69]],
    [2, [71]],
  ]);
  assert.deepEqual(chart.steps.map((step) => step.beat), [1, 1.5, 2, 2.5, 4, 4.75, 1]);
  // For each start: the beats of the bar the count-in falls on, and how many beats before the step the last one comes.
  const expected = [
    [0, [1, 2, 3, 4], 1, 'on a bar line: the bar before'],
    [1, [1, 2, 3, 4, 1], 0.5, 'half a beat after a bar line: the bar before and the bar line itself'],
    [2, [1, 2, 3, 4, 1], 1, 'on the second beat'],
    [3, [1, 2, 3, 4, 1, 2], 0.5, 'after the second beat: that beat is not left silent'],
    [4, [1, 2, 3, 4, 1, 2, 3], 1, 'on the fourth beat: a bar and three'],
    [5, [1, 2, 3, 4], 0.75, 'after the fourth beat: its own bar is count enough'],
    [6, [1, 2, 3, 4], 1, 'on the next bar line'],
  ];
  for (const [startStep, barBeats, lastBefore, label] of expected) {
    const { events, spacing, before } = countInOf(chart, { startStep });
    assert.deepEqual(events.map((event) => event.barBeat), barBeats, label);
    assert.deepEqual(events.map((event) => event.beat), barBeats.map((_, i) => i + 1), `${label}: the beats are numbered through`);
    assert.deepEqual(events.map((event) => event.of), barBeats.map(() => barBeats.length), `${label}: and say how many there are`);
    assert.deepEqual(events.map((event) => event.downbeat), barBeats.map((barBeat) => barBeat === 1), `${label}: the first of a bar`);
    assert.deepEqual(events.map((event) => event.step), barBeats.map(() => startStep), label);
    near(spacing, 0.5, `${label}: a beat apart`);
    before.forEach((beats, i) => near(beats, lastBefore + barBeats.length - 1 - i, `${label}: beat ${i + 1} before the step`));
  }
});

test('play along: a pickup bar is counted in as the end of a whole bar', () => {
  // A pickup of one beat before the first bar line, as in the song: the pickup is the fourth beat.
  const chart = makeChart([
    [0, [60]],
    [0.5, [62]],
    [1, [64]],
  ], { pickup: 1 });
  assert.deepEqual(chart.steps.map((step) => [step.bar, step.beat]), [[0, 1], [1, 1], [1, 2]]);
  const fromTheTop = countInOf(chart);
  assert.deepEqual(fromTheTop.events.map((event) => event.barBeat), [1, 2, 3, 4, 1, 2, 3], 'a bar and three, then the pickup on four');
  assert.deepEqual(fromTheTop.events.map((event) => event.downbeat), [true, false, false, false, true, false, false]);
  near(fromTheTop.before[6], 1, 'the pickup falls a beat after the last of them');
  const stands = createSession(chart, { mode: 'tempo' }).state.songTime;
  near(stands, -3.5 - NOTICE, 'the song stands seven beats and the notice before the pickup');
  const afterIt = countInOf(chart, { startStep: 1 });
  assert.deepEqual(afterIt.events.map((event) => event.barBeat), [1, 2, 3, 4], 'the first bar line is counted in over the pickup');
  near(afterIt.before[3], 1, 'beats before the bar line');

  const twoOfThree = makeChart([
    [0, [60]],
    [0.5, [62]],
    [1, [64]],
  ], { pickup: 2, beatsPerBar: 3 });
  const barBeatsTo = (startStep) => countInOf(twoOfThree, { startStep }).events.map((event) => event.barBeat);
  assert.deepEqual(barBeatsTo(0), [1, 2, 3, 1], 'two beats of pickup in 3/4 start on the second beat');
  assert.deepEqual(barBeatsTo(1), [1, 2, 3, 1, 2], 'and its second beat is the third');

  // A pickup of one eighth before bars of 4/4: its own signature counts in eighths, the bar it ends in quarters.
  const eighth = makeChart([
    [0, [60]],
    [0.25, [62]],
  ]);
  eighth.song.timeSignatures = [{ tick: 0, num: 1, den: 8 }, { tick: 240, num: 4, den: 4 }];
  Object.assign(eighth.steps[0], { bar: 0, beat: 1 });
  Object.assign(eighth.steps[1], { bar: 1, beat: 1 });
  const halfBeat = countInOf(eighth);
  assert.deepEqual(halfBeat.events.map((event) => event.barBeat), [1, 2, 3, 4]);
  near(halfBeat.spacing, 0.5, 'counted in quarters');
  near(halfBeat.before[3], 0.5, 'the pickup comes half a beat after the fourth');

  // A bar 0 with no time signature after it is a bar like any other.
  const noBarAfter = evenChart(2, 1);
  noBarAfter.steps[0].bar = 0;
  assert.deepEqual(countInOf(noBarAfter).events.map((event) => event.barBeat), [1, 2, 3, 4]);
});

test('play along: countInBeats is the least number of beats, counted in whole bars', () => {
  const barBeats = (chart, options) => countInOf(chart, options).events.map((event) => event.barBeat);
  const fourFour = evenChart(4, 1);
  for (const countInBeats of [1, 2, 2.9, 4, NaN, undefined, 'x']) {
    assert.deepEqual(barBeats(fourFour, { countInBeats }), [1, 2, 3, 4], `countInBeats ${countInBeats}: one bar`);
  }
  for (const countInBeats of [5, 8]) assert.equal(barBeats(fourFour, { countInBeats }).length, 8, `countInBeats ${countInBeats}: two bars`);
  assert.equal(barBeats(fourFour, { countInBeats: 32 }).length, 32);
  assert.equal(barBeats(fourFour, { countInBeats: 1000 }).length, 32, 'no more than 32 beats can be asked for');
  for (const countInBeats of [0, -3]) {
    const session = createSession(fourFour, { mode: 'tempo', countInBeats });
    assert.equal(session.state.songTime, 0, `countInBeats ${countInBeats}: the song stands at the step`);
    session.start(100);
    assert.deepEqual(session.tick(100.3), [], `countInBeats ${countInBeats}: no count-in, and the step is due at once`);
    assert.equal(session.handle(match(0, { time: 5, onsetTime: 5 }), 100.3)[0].offset, 0);
  }
  // An entry on the fourth beat has three beats of its own bar before it: enough for a count of three, not of four.
  const onFour = makeChart([[1.5, [60]]]);
  assert.deepEqual(barBeats(onFour, { countInBeats: 3 }), [1, 2, 3]);
  assert.deepEqual(barBeats(onFour, { countInBeats: 4 }), [1, 2, 3, 4, 1, 2, 3]);

  assert.deepEqual(barBeats(evenChart(4, 1, { beatsPerBar: 3 })), [1, 2, 3, 1, 2, 3], '3/4: two bars make four beats or more');
  assert.deepEqual(barBeats(evenChart(4, 1, { beatsPerBar: 2 })), [1, 2, 1, 2], '2/4');
  assert.deepEqual(barBeats(evenChart(4, 1, { beatsPerBar: 6, den: 8 })), [1, 2, 3, 4, 5, 6], '6/8: a bar of six eighths');
  assert.equal(barBeats(evenChart(4, 1, { beatsPerBar: 3 }), { countInBeats: 32 }).length, 33, 'whole bars, though that is a beat more');
});

test('play along: the count-in is in the tempo and the time signature where play starts', () => {
  const sixty = countInOf(evenChart(4, 1, { bpm: 60 }));
  near(sixty.spacing, 1, '60 to the minute');
  near(sixty.due, 100 + NOTICE + 4, 'the step falls due when the notice and four beats have gone by');
  near(countInOf(evenChart(4, 1, { den: 8 })).spacing, 0.25, 'a bar counted in eighths');
  near(countInOf(evenChart(4, 0.5), { tempoScale: 0.5 }).spacing, 1, 'at half the tempo a beat takes twice as long');
  near(countInOf(evenChart(4, 0.5), { tempoScale: 0.5 }).events[0].time, 100 + NOTICE, 'and the notice is as long as ever');

  const changing = evenChart(4, 1);
  changing.song.tempo = [{ tick: 0, bpm: 120 }, { tick: 1920, bpm: 60 }];
  const beforeTheChange = countInOf(changing, { startStep: 1 });
  near(beforeTheChange.spacing, 0.5, 'before the change of tempo');
  assert.equal(beforeTheChange.events.length, 6, 'the third beat of the bar: a bar and two');
  const fromTheChange = countInOf(changing, { startStep: 2 });
  near(fromTheChange.spacing, 1, 'from the change of tempo on');
  assert.equal(fromTheChange.events.length, 4);

  const bare = evenChart(4, 1);
  delete bare.song;
  for (const step of bare.steps) delete step.beat;
  const assumed = countInOf(bare, { startStep: 1 });
  near(assumed.spacing, 0.5, 'a chart that does not say is taken to be at 120');
  assert.deepEqual(assumed.events.map((event) => event.barBeat), [1, 2, 3, 4], 'in 4/4, the step on a bar line');

  const waiting = createSession(evenChart(4, 1), { countInBeats: 4 });
  assert.equal(waiting.state.songTime, 0, 'wait mode has no count-in');
  waiting.start(100);
  assert.deepEqual(waiting.tick(101), []);
});

test('play along: a first beat that is struck before its line is counted in to that line', () => {
  // A step on every beat at 120, the first of bar 3 struck 30 ms early.
  const chart = struckEarly(evenChart(12, 0.5), 8);
  const { events, spacing, before } = countInOf(chart, { startStep: 8 });
  assert.deepEqual(events.map((event) => event.barBeat), [1, 2, 3, 4], 'the bar before');
  near(spacing, 0.5, 'a beat apart');
  near(before[3], 1 - 0.06, 'the beats fall where those of the song do, and the step comes a little before the next one');
  // With that line another tempo and another time signature begin: they are those of its bar, and so of the step.
  chart.song.tempo = [{ tick: 0, bpm: 120 }, { tick: 3840, bpm: 60 }];
  chart.song.timeSignatures = [{ tick: 0, num: 4, den: 4 }, { tick: 3840, num: 3, den: 4 }];
  const changed = countInOf(chart, { startStep: 8 });
  assert.deepEqual(changed.events.map((event) => event.barBeat), [1, 2, 3, 1, 2, 3]);
  near(changed.spacing, 1, 'a beat at 60');
  near(changed.before[5], 1 - 0.03, 'beats before the step');
  // The bar after a pickup is counted in as ever.
  const song = struckEarly(makeChart([[0, [60]], [0.5, [62]], [1, [64]]], { pickup: 1 }), 1);
  assert.deepEqual(countInOf(song, { startStep: 1 }).events.map((event) => event.barBeat), [1, 2, 3, 4]);
  // Small notes come farther ahead of the first beat that they lead to: these two after the fourth beat, the first by 0.37 s.
  const small = makeChart([[0, [60]], [1.87, [62]], [1.935, [63]], [2, [64]], [2.5, [65]]]);
  for (const index of [1, 2]) Object.assign(small.steps[index], { bar: 2, beat: 1 });
  const toThem = countInOf(small, { startStep: 1 });
  assert.deepEqual(toThem.events.map((event) => event.barBeat), [1, 2, 3, 4]);
  near(toThem.before[3], 1 - 0.26, 'the line would be the next beat', 1e-3);
});

test('play along: a step that is struck a little after a beat is counted in like one on it', () => {
  // By no more than somebody may be late: a tenth of a beat, or 40 ms where that is more. A 32nd later is meant.
  const counted = (seconds, options) => {
    const { events, before } = countInOf(makeChart([[seconds, [60]]], options));
    return { beats: events.map((event) => event.barBeat).join(' '), last: before[before.length - 1] };
  };
  for (const [late, bpm] of [[0.004, 120], [0.012, 120], [0.045, 120], [0.09, 60], [0.036, 200]]) {
    const beat = 60 / bpm;
    for (const [on, beats] of [[0, '1 2 3 4'], [1, '1 2 3 4 1'], [2, '1 2 3 4 1 2'], [3, '1 2 3 4 1 2 3'], [4, '1 2 3 4']]) {
      const what = `${1000 * late} ms after beat ${on + 1} at ${bpm} BPM`;
      const played = counted(on * beat + late, { bpm });
      assert.equal(played.beats, beats, what);
      // The clicks fall on the beats of the song, and the step comes as late as it does there.
      near(played.last, 1 + late / beat, what, 2e-3);
      assert.equal(counted(on * beat, { bpm }).beats, beats, `on beat ${on + 1}`);
    }
  }
  assert.equal(counted(0.02, { beatsPerBar: 5 }).beats, '1 2 3 4 5', 'a bar of five');
  assert.equal(counted(0.02, { beatsPerBar: 3 }).beats, '1 2 3 1 2 3', 'two of three');
  assert.equal(counted(0.035, { beatsPerBar: 6, den: 8, bpm: 180 }).beats, '1 2 3 4 5 6', 'eighths of a sixth of a second');
  for (const [on, beats] of [[0, '1 2 3 4 1'], [1, '1 2 3 4 1 2'], [2, '1 2 3 4 1 2 3'], [3, '1 2 3 4']]) {
    assert.equal(counted((on + 1 / 8) * 0.5).beats, beats, `a 32nd after beat ${on + 1}`);
  }
});

test('play along: the count-in follows a change of tempo', () => {
  const chart = evenChart(4, 0.5);
  const session = createSession(chart, { mode: 'tempo' });
  session.setTempoScale(0.5, 3);
  // Before the start the song stands where play will start from, and the notice is half as much of it now.
  near(session.state.songTime, -2 - NOTICE / 2, 'song time');
  session.start(10);
  near(session.state.songTime, -2 - NOTICE / 2, 'song time');
  expectBeats(session.tick(10), [[1, 10.15]]);
  // The second beat would fall at 11.15. At 10.65, half a second of it gone, the tempo doubles.
  session.setTempoScale(1, 10.65);
  assert.deepEqual(session.tick(10.74), []);
  expectBeats(session.tick(10.76), [[2, 10.9]], 'the half beat left takes a quarter of a second now');
  expectBeats(session.tick(11.26), [[3, 11.4]]);
  expectBeats(session.tick(11.76), [[4, 11.9]]);
  const [event] = others(session.handle(match(0, { time: 5, onsetTime: 5 }), 12.4));
  near(event.offset, 0, 'and the first step falls due a beat after the last');

  // A beat that fell with no call to announce it, before the tempo was changed, fell at the old tempo.
  const held = createSession(chart, { mode: 'tempo' });
  held.start(10);
  expectBeats(held.tick(10), [[1, 10.15]]);
  held.setTempoScale(0.5, 10.7);
  expectBeats(held.tick(10.7), [[2, 10.65]], 'the beat that fell 50 ms before the change');
  expectBeats(held.tick(11.5), [[3, 11.6]], 'the next one comes at the new tempo: the 450 ms left of the beat take 900');
  // And one that play was moved away from before it could be announced never is.
  held.setTempoScale(1, 12.7);
  held.seek(1, 12.8);
  expectBeats(held.tick(12.8), [[1, 12.95]], 'the count-in to the step sought, and nothing of the one before');
});

test('play along: the song runs with the clock, at the tempo scale', () => {
  const chart = evenChart(6, 1);
  const session = playAlong(chart, { tempoScale: 0.5 });
  assert.equal(session.state.songTime, 0);
  session.tick(101);
  assert.equal(session.state.songTime, 0.5);
  session.handle(wrong(0), 101.5);
  assert.equal(session.state.songTime, 0.75);
  session.handle({ type: 'hear', time: 3, level: -30, notes: [] }, 102);
  assert.equal(session.state.songTime, 1);
});

test('play along: a change of tempo takes over where the song is, without a jump', () => {
  const chart = evenChart(8, 1);
  const session = playAlong(chart, { tempoScale: 0.5 });
  session.handle(match(0), 100.08);
  session.tick(102);
  assert.equal(session.state.songTime, 1);
  session.setTempoScale(1, 102);
  assert.equal(session.state.tempoScale, 1);
  assert.equal(session.state.songTime, 1);
  session.tick(102.5);
  assert.equal(session.state.songTime, 1.5);
  session.setTempoScale(0.25, 103);
  assert.equal(session.state.songTime, 2, 'the change itself brings the song up to date');
  session.tick(105);
  assert.equal(session.state.songTime, 2.5);
  // Step 3 is half a second of song away: two seconds at a quarter of the tempo.
  session.skip(105);
  session.skip(105);
  session.handle(match(3), 107.08);
  near(session.state.results[3].offset, 0, 'the steps fall due by the new tempo');

  const waiting = createSession(chart, { mode: 'tempo', countInBeats: 0 });
  waiting.setTempoScale(0.5, 50);
  assert.equal(waiting.state.tempoScale, 0.5);
  assert.equal(waiting.state.songTime, 0, 'before start the song stands still');
  waiting.start(60);
  waiting.tick(62);
  assert.equal(waiting.state.songTime, 1);
});

test('setTempoScale keeps to 0.1 to 4 and ignores what is not a tempo', () => {
  const session = playAlong(evenChart(4, 1));
  session.setTempoScale(0.75, 100);
  assert.equal(session.state.tempoScale, 0.75);
  for (const value of [0, -1, NaN, Infinity, '0.5', null, undefined, {}]) {
    session.setTempoScale(value, 100);
    assert.equal(session.state.tempoScale, 0.75, String(value));
  }
  session.setTempoScale(9, 100);
  assert.equal(session.state.tempoScale, 4);
  session.setTempoScale(0.01, 100);
  assert.equal(session.state.tempoScale, 0.1);
  const waitMode = createSession(evenChart(4, 1));
  waitMode.start(0);
  waitMode.setTempoScale(0.5, 1);
  assert.equal(waitMode.state.tempoScale, 0.5);
  assert.equal(waitMode.state.songTime, 0, 'wait mode has no clock to rescale');
});

// ---------------------------------------------- play along: the judging

// The status a strike gets that lands `offset` seconds from the moment its step is due, judged
// with a delay given as 80 ms, or 'not judged'. Play starts at the step, after the count-in.
function judge(chart, step, offset, options) {
  const session = createSession(chart, { mode: 'tempo', startStep: step, latency: 0.08, ...options });
  session.start(100);
  const [event] = others(session.handle(match(step), dueTime(session, chart, step, 100) + 0.08 + offset));
  if (!event) return 'not judged';
  near(event.offset, offset, 'the offset reported');
  assert.equal(session.state.results[step].status, event.status);
  return event.status;
}

test('play along: a strike is a hit inside the window, early before it, late after it', () => {
  const chart = evenChart(9, 1);
  const session = playAlong(chart);
  const { stats } = session.state;
  // The strikes right on time in between keep the delay measured at the 80 ms it was given as.
  const offsets = [0, 0.17, 0, -0.17, 0, 0.19, 0, -0.19];
  const events = offsets.map((offset, step) => session.handle(match(step), 100 + step + 0.08 + offset)[0]);
  assert.deepEqual(events.map((event) => [event.type, event.step, event.status]), [
    ['advance', 0, 'hit'],
    ['advance', 1, 'hit'],
    ['advance', 2, 'hit'],
    ['advance', 3, 'hit'],
    ['advance', 4, 'hit'],
    ['advance', 5, 'late'],
    ['advance', 6, 'hit'],
    ['advance', 7, 'early'],
  ]);
  events.forEach((event, step) => {
    near(event.offset, offsets[step], `offset of step ${step}`);
    assert.equal(session.state.results[step].offset, event.offset);
  });
  assert.deepEqual(stats, {
    hits: 6, early: 1, late: 1, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0, streak: 0, bestStreak: 5, accuracy: 0.75,
  });
  assert.equal(session.state.position, 8);
  checkState(session, chart);
});

test('play along: the window is 45 percent of the gap to the nearer neighbour, from 60 to 180 ms', () => {
  const edges = (chart, step, inside, outside, options) => {
    const label = `gap chart ${chart.steps.map((s) => s.time).join(',')} step ${step} ${JSON.stringify(options || {})}`;
    assert.equal(judge(chart, step, inside, options), 'hit', `${label}: +${inside}`);
    assert.equal(judge(chart, step, -inside, options), 'hit', `${label}: -${inside}`);
    assert.equal(judge(chart, step, outside, options), 'late', `${label}: +${outside}`);
    // Sooner than the widest window it is not judged after a count-in.
    assert.equal(judge(chart, step, -outside, options), outside < 0.18 ? 'early' : 'not judged', `${label}: -${outside}`);
  };
  edges(evenChart(3, 1), 1, 0.175, 0.185); // 450 ms, capped at 180
  edges(evenChart(3, 0.2), 1, 0.085, 0.095); // 90 ms
  edges(evenChart(3, 0.1), 1, 0.055, 0.065); // 45 ms, raised to 60
  edges(evenChart(3, 0.01), 1, 0.055, 0.065);
  edges(evenChart(1), 0, 0.175, 0.185); // no neighbour at all
  const uneven = makeChart([
    [0, [60]],
    [1, [62]],
    [1.2, [64]],
  ]);
  edges(uneven, 0, 0.175, 0.185); // its only neighbour is a second away
  edges(uneven, 1, 0.085, 0.095); // the nearer neighbour is 200 ms on
  edges(uneven, 2, 0.085, 0.095);
});

test('play along: the window is measured at the tempo being played', () => {
  const chart = evenChart(3, 0.2);
  assert.equal(judge(chart, 1, 0.175, { tempoScale: 0.5 }), 'hit', 'at half tempo the gap is 400 ms');
  assert.equal(judge(chart, 1, 0.185, { tempoScale: 0.5 }), 'late');
  assert.equal(judge(chart, 1, 0.055, { tempoScale: 2 }), 'hit', 'at double tempo the gap is 100 ms');
  assert.equal(judge(chart, 1, 0.065, { tempoScale: 2 }), 'late');
  const session = playAlong(chart, { startStep: 1 });
  session.setTempoScale(0.5, 100);
  assert.equal(session.handle(match(1), 100.08 + 0.15)[0].status, 'hit', 'a tempo set while playing counts at once');
});

test('play along: a chord that is rolled is in time from its first key to its last', () => {
  // Four keys, single ones a second before and after them, and a chord is struck when its last key is: `away` after it was due.
  const chordAt = (apart, next = 2) => rollChord(makeChart([[0, [60]], [1, [40, 44, 47, 52]], [next, [62]]]), 1, apart);
  const judged = (apart, away, tempoScale = 1) => {
    const session = playAlong(chordAt(apart), { latency: 0, tempoScale });
    session.handle(match(0), 100);
    const [{ status, offset }] = session.handle(match(1), 100 + 1 / tempoScale + away);
    return [status, Math.round(offset * 1000)];
  };
  const inTime = [0, 0.15, 0.3].map((away) => [away, 'hit', 0]);
  for (const [away, ...verdict] of [...inTime, [0.47, 'hit', 170], [0.49, 'late', 190], [-0.17, 'hit', -170], [-0.19, 'early', -190]]) {
    assert.deepEqual(judged(0.1, away), verdict, `rolled over 300 ms, struck ${away} s after it was due`);
  }
  assert.deepEqual([judged(0.1, 0.6, 0.5), judged(0.1, 0.8, 0.5)], [['hit', 0], ['late', 200]], 'at half the tempo it takes twice as long');
  // Keys that nobody strikes more closely together are one strike, which is late from its first key on.
  for (const [away, ...verdict] of [[0.054, 'hit', 54], [0.17, 'hit', 170], [0.19, 'late', 190]]) {
    assert.deepEqual(judged(0.018, away), verdict, `struck together, ${away} s after it was due`);
  }

  // It is waited for from its last key on, as long as the step after it leaves room, and what comes of it later is no wrong key.
  for (const [next, last] of [[2, 101.66], [1.5, 101.452]]) {
    const session = playAlong(chordAt(0.1, next), { latency: 0 });
    session.handle(match(0), 100);
    assert.deepEqual(session.tick(last - 0.005), [], `the next step at ${next} s`);
    assert.deepEqual(session.tick(last + 0.005), [{ type: 'miss', step: 1 }], `the next step at ${next} s`);
    for (const key of [47, 52]) assert.deepEqual(session.handle(wrong(2, [key]), 101.8), []);
    assert.equal(session.state.stats.wrong, 0);
  }

  // Where the delay is not known it stays so: how long the player took is no delay.
  const rolls = makeChart([0, 1, 2, 3].map((time) => [time, [40, 44, 47, 52]]));
  for (const step of [0, 1, 2, 3]) rollChord(rolls, step, 0.1);
  const open = playAlong(rolls, { latency: undefined });
  for (const step of [0, 1, 2, 3]) assert.deepEqual(open.handle(match(step), 100.4 + step)[0].offset, 0);
  assert.deepEqual([open.state.latencyKnown, open.state.latency], [false, 0.08]);

  // In a run of equal chords, one that had the late strike of the chord before has its own, too, when its last key is struck.
  const run = playAlong(rollChord(makeChart([0, 0.6, 1.2].map((time) => [time, [40, 44, 47, 52]])), 1, 0.1), { latency: 0 });
  run.tick(100.4);
  run.handle(match(1), 100.45);
  assert.deepEqual([statuses(run), run.handle(match(2), 100.9)], [['miss', 'hit', 'pending'], [{ type: 'again', step: 2 }]]);
});

test('play along: a strike is timed by its onset, not by when it was reported', () => {
  const chart = evenChart(4, 1);
  const status = (extra, reportedAfter) => {
    const session = playAlong(chart);
    return session.handle(match(0, extra), 100.08 + reportedAfter)[0];
  };
  const onTime = status({ time: 50.3, onsetTime: 50 }, 0.3);
  assert.equal(onTime.status, 'hit');
  near(onTime.offset, 0, 'the 300 ms of analysis are taken off', 1e-9);
  assert.equal(status({ time: 7, onsetTime: 7 }, 0.3).status, 'late', 'reported at once, so struck late');
  assert.equal(status({ time: 7, onsetTime: 9 }, 0.1).status, 'hit', 'an onset after its report is taken as no delay');
  near(status({ time: 7, onsetTime: 9 }, 0.1).offset, 0.1, 'offset');
  near(status({ time: 20, onsetTime: 0 }, 1.1).offset, 0.1, 'a delay of more than a second is taken as one second');
  for (const extra of [{ time: undefined }, { onsetTime: NaN }, { time: 'x', onsetTime: 'y' }, { time: Infinity }]) {
    near(status(extra, 0.1).offset, 0.1, `no usable times: ${JSON.stringify(extra)}`);
  }
});

test('play along: what is struck while the beats are counted is not judged, and moves nothing on', () => {
  const chart = evenChart(4, 0.5);
  const session = createSession(chart, { mode: 'tempo' });
  const { results, stats } = session.state;
  const untouched = JSON.stringify([results, stats]);
  session.start(10);
  session.tick(10);
  assert.equal(session.target(), null, 'there is nothing for the source to listen for yet');
  // The first step is due at 12.15, a beat after the fourth beat of the count-in, and can be struck from 11.97 on.
  expectBeats(session.handle(match(0), 10.58), [[2, 10.65]], 'any call that returns events announces the beats that are about to fall');
  assert.deepEqual([wrong(0), unclear(0), match(2)].flatMap((event) => session.handle(event, 10.6)), []);
  expectBeats(session.tick(11.6), [[3, 11.15], [4, 11.65]], 'the count-in carries on');
  assert.deepEqual(session.tick(11.81), []);
  assert.equal(session.target(), null);
  assert.deepEqual(session.tick(11.83), [targetEvent(0)], 'the source is told of the step 0.15 s before that');
  assert.equal(session.target().id, 0);
  assert.deepEqual(session.tick(11.84), [], 'once');
  assert.deepEqual([wrong(0), unclear(0)].flatMap((event) => session.handle(event, 11.96)), [], 'still too soon');
  checkState(session, chart);

  // A match has taken the source on to the next step. It is called back, and told of the first one again.
  assert.deepEqual(session.handle(match(0), 11.965), [targetEvent(0)]);
  assert.equal(session.target(), null);
  assert.deepEqual(session.tick(11.966), [targetEvent(0)]);
  assert.equal(session.target().id, 0);
  assert.deepEqual(session.handle(match(1), 11.967), [targetEvent(0)], 'and once more when it had not heard of that yet');
  assert.deepEqual(session.tick(11.968), [targetEvent(0)]);
  assert.equal(session.target().id, 0);
  assert.deepEqual([session.state.position, JSON.stringify([results, stats])], [0, untouched], 'nothing was counted');
  assert.deepEqual(session.handle(wrong(0), 11.971).map((event) => event.type), ['wrong'], 'from 0.18 s before the step on, strikes count');
  assert.equal(session.handle(match(0), 11.975)[0].status, 'hit');
  // What was struck before then and comes to be reported later was struck then all the same.
  const heardLate = createSession(chart, { mode: 'tempo' });
  heardLate.start(10);
  const [told, ...nothing] = others(heardLate.handle(match(0, { time: 5.4, onsetTime: 5 }), 12.36));
  assert.deepEqual([told, nothing], [undefined, []]);
  assert.equal(others(heardLate.handle(match(0, { time: 5.4, onsetTime: 5 }), 12.38))[0].status, 'hit');
});

test('play along: strikes count from 0.18 s before the step counted in to, and by so much later as the delay is known to be', () => {
  // A run of steps 129 ms apart: the window of a step is 60 ms, but before the first there is none that would make it narrow.
  const chart = evenChart(10, 60 / 116 / 4, { bpm: 116, sections: [['A', 0]] });
  const struck = (session, step, from, offset) => {
    const events = others(session.handle(match(step), dueTime(session, chart, step, from) + offset));
    return events.length ? events[0].status : 'not judged';
  };
  const ways = {
    start: (options) => {
      const session = createSession(chart, { mode: 'tempo', ...options });
      session.start(100);
      return [session, 0, 100];
    },
    seek: (options) => {
      const session = createSession(chart, { mode: 'tempo', ...options });
      session.start(100);
      session.seek(4, 101);
      return [session, 4, 101];
    },
    resume: (options) => {
      const session = createSession(chart, { mode: 'tempo', startStep: 2, ...options });
      session.start(100);
      session.pause(101);
      session.resume(200);
      return [session, 2, 200];
    },
    loop: (options) => {
      const session = createSession(chart, { mode: 'tempo', loop: { from: 1, to: 2 }, ...options });
      session.start(100);
      session.skip(103);
      session.skip(103);
      return [session, 1, 103];
    },
  };
  for (const [way, play] of Object.entries(ways)) {
    const edges = (options, offsets) => offsets.map((offset) => struck(...play(options), offset));
    const expected = ['not judged', 'early', 'early', 'hit'];
    assert.deepEqual(edges({ latency: 0 }, [-0.181, -0.179, -0.061, -0.059]), expected, `${way}: a source that reports at once`);
    assert.deepEqual(edges({ latency: 0.15 }, [-0.031, -0.029, 0.089, 0.091]), expected, `${way}: a delay of 150 ms`);
    // Not known: as if there were none, for with any delay the strike was made sooner still. It is then timed as well as can be.
    assert.deepEqual(edges({}, [-0.181, -0.179, -0.061, -0.059]), expected, `${way}: a delay nobody knows`);
    assert.deepEqual(edges({ latency: 0, tempoScale: 0.3 }, [-0.181, -0.179]), ['not judged', 'hit'], `${way}: at any tempo`);
  }
  // With no count-in play is on from the start, and so it is before a step that is not the first.
  const unled = createSession(chart, { mode: 'tempo', countInBeats: 0, startStep: 9, latency: 0.3 });
  unled.start(100);
  assert.deepEqual(unled.handle(wrong(9), 100).map((event) => event.type), ['wrong']);
  assert.equal(unled.handle(match(9), 100)[0].status, 'early');
});

test('play along: a match further down the queue finishes the steps before it without a timing', () => {
  const chart = evenChart(8, 1);
  const session = playAlong(chart);
  const events = session.handle(match(2), 102.08);
  assert.deepEqual(events.map((event) => [event.step, event.status]), [[0, 'hit'], [1, 'hit'], [2, 'hit']]);
  assert.deepEqual(events.map((event) => event.offset === null), [true, true, false], 'only the step named was timed');
  near(events[2].offset, 0, 'offset');
  assert.equal(session.state.position, 3);
  checkState(session, chart);
});

test('play along: wrong strikes count against the current step', () => {
  const chart = evenChart(4, 1);
  const session = playAlong(chart);
  assert.deepEqual(session.handle(wrong(0, [41]), 99.5), [{ type: 'wrong', step: 0, notes: [41] }]);
  assert.equal(session.handle(match(0), 100.08)[0].status, 'hit');
  assert.deepEqual(session.state.results[0], { status: 'hit', offset: session.state.results[0].offset, wrong: 1, unclear: 0 });
  assert.deepEqual(session.handle(wrong(0), 100.2), [], 'a wrong strike against the step just finished is stale');
  assert.equal(session.state.stats.wrong, 1);
  checkState(session, chart);
});

test('play along: skip gives the current step up and leaves the clock alone', () => {
  const chart = evenChart(4, 1);
  const session = playAlong(chart);
  assert.deepEqual(session.skip(100.5), [{ type: 'advance', step: 0, status: 'skipped', offset: null }]);
  assert.equal(session.state.songTime, 0.5);
  assert.equal(session.target().id, 1);
  assert.equal(session.handle(match(1), 101.08)[0].status, 'hit');
  checkState(session, chart);
});

// ------------------------------------------------- play along: giving up

test('play along: a step whose time goes by unmatched is a miss, and play moves on by itself', () => {
  const chart = evenChart(3, 1);
  const session = playAlong(chart);
  const { stats } = session.state;
  assert.deepEqual(session.tick(100.43), []);
  assert.equal(session.target().id, 0);
  assert.deepEqual(session.tick(100.45), [{ type: 'miss', step: 0 }]);
  assert.deepEqual(session.state.results[0], { status: 'miss', offset: null, wrong: 0, unclear: 0 });
  assert.equal(session.state.position, 1);
  assert.equal(session.target().id, 1, 'the source is to be told to listen for the next step');
  assert.deepEqual(stats, {
    hits: 0, early: 0, late: 0, misses: 1, skipped: 0, unconfirmed: 0, wrong: 0, streak: 0, bestStreak: 0, accuracy: 0,
  });

  assert.deepEqual(session.handle(match(0), 100.46), [], 'a match for a step already given up is ignored');
  assert.equal(session.state.results[0].status, 'miss');
  assert.equal(session.state.position, 1);

  assert.deepEqual(session.tick(101.43), []);
  assert.deepEqual(session.tick(101.45), [{ type: 'miss', step: 1 }]);
  assert.deepEqual(session.tick(102.43), []);
  assert.deepEqual(types(session.tick(102.45)), ['miss', 'done']);
  assert.equal(session.state.done, true);
  checkState(session, chart);
});

test('play along: a match is taken for as long as its step has not been given up', () => {
  const chart = evenChart(3, 1);
  const session = playAlong(chart);
  // Only tick gives a step up, so a match that comes first counts, however late.
  const [event] = session.handle(match(0), 100.08 + 0.7);
  assert.equal(event.status, 'late');
  near(event.offset, 0.7, 'offset');
  checkState(session, chart);
});

// Asserts that tick gives the current step up `after` seconds from the moment `due`, and not before.
function expectGivenUp(session, due, after, label) {
  const step = session.state.position;
  assert.deepEqual(session.tick(due + after - 0.002), [], `${label}: still waited for`);
  assert.deepEqual(session.tick(due + after + 0.002)[0], { type: 'miss', step }, `${label}: given up`);
}

test('play along: how long a step is waited for depends on what follows it', () => {
  // With a delay given as 80 ms, and the 80 ms of reporting time a new session assumes:
  expectGivenUp(playAlong(evenChart(4, 1)), 100, 0.08 + 0.08 + 0.18 + 0.1, 'far apart: the report, the window and room to be late');
  expectGivenUp(playAlong(evenChart(4, 0.5)), 100, 0.08 + 0.5 - 0.18, 'closer: until the next window opens');
  const narrowNext = makeChart([
    [0, [60]],
    [0.5, [62]],
    [0.6, [64]],
  ]);
  expectGivenUp(playAlong(narrowNext), 100, 0.08 + 0.08 + 0.18 + 0.1, 'the next window is narrow and opens later: room to be late again');
  expectGivenUp(playAlong(evenChart(4, 0.2)), 100, 0.08 + 0.08 + 0.6 * (0.2 - 0.08), 'fast: late strikes get three fifths of the slack');
  const atHalfTempo = playAlong(evenChart(4, 0.2), { tempoScale: 0.5 });
  expectGivenUp(atHalfTempo, 100, 0.08 + 0.08 + 0.18, 'at half the tempo: but no more than the window');
  const atTwiceTempo = playAlong(evenChart(4, 0.2), { tempoScale: 2 });
  expectGivenUp(atTwiceTempo, 100, 0.08 + 0.08 + 0.6 * (0.1 - 0.08), 'at twice the tempo: of what slack that leaves');
  expectGivenUp(playAlong(evenChart(4, 0.05)), 100, 0.08 + 0.08, 'faster than the source reports: time for a strike made on time');
  expectGivenUp(playAlong(evenChart(4, 0.2), { startStep: 3 }), 100, 0.08 + 0.08 + 0.09 + 0.1, 'the last step has nothing close behind it');
  // A bar of ten steps, round and round. Counted in, its last step is followed by the count-in.
  const bar = evenChart(10, 0.2);
  const countedIn = playAlong(bar, { loop: { from: 0, to: 9 }, startStep: 9, countInBeats: 4 });
  const due = dueTime(countedIn, bar, 9, 100);
  assert.equal(beatsOf(countedIn.tick(due)).length, 4, 'the count-in');
  expectGivenUp(countedIn, due, 0.08 + 0.08 + 0.09 + 0.1, 'the last step of a loop that is counted in has nothing close behind it');
  // With no count-in the loop is played round in time: its first step comes 200 ms after its last.
  const inTime = playAlong(bar, { loop: { from: 0, to: 9 }, startStep: 9 });
  expectGivenUp(inTime, 100, 0.08 + 0.08 + 0.6 * (0.2 - 0.08), 'the last step of a loop played round in time is followed by its first');
});

test('play along: the waiting follows how fast the source reports', () => {
  // Three matched steps show the reporting time; the fourth is left unmatched.
  const givenUpAfter = (reportTime, extra) => {
    const session = playAlong(evenChart(6, 0.2));
    for (const step of [0, 1, 2]) {
      const times = reportTime === null ? { time: undefined, onsetTime: undefined } : { time: 500 + reportTime, onsetTime: 500 };
      const [event] = session.handle(match(step, { ...times, ...extra }), 100 + step * 0.2 + 0.08 + (reportTime || 0));
      assert.equal(event.status, 'hit');
    }
    return (after, label) => expectGivenUp(session, 100.6, after, label);
  };
  givenUpAfter(0)(0.08 + 0.2 - 0.09, 'a source that reports at once: until the next window opens');
  givenUpAfter(0.15)(0.08 + 0.15 + 0.6 * (0.2 - 0.15), 'a slow source: three fifths of the little slack it leaves');
  givenUpAfter(0.4)(0.08 + 0.4, 'a very slow source: time for a strike made on time');
  givenUpAfter(null)(0.08 + 0.08 + 0.6 * (0.2 - 0.08), 'events that carry no times teach nothing');

  const mixed = playAlong(evenChart(6, 0.2));
  [0, 0.3, 0].forEach((reportTime, step) => {
    mixed.handle(match(step, { time: 9 + reportTime, onsetTime: 9 }), 100 + step * 0.2 + 0.08 + reportTime);
  });
  expectGivenUp(mixed, 100.6, 0.08 + 0.2 - 0.09, 'the median: one slow report among quick ones changes nothing');

  // One step a second, each matched on time by a source that took the given time to report it;
  // the step after them is left unmatched.
  const afterReports = (reportTimes) => {
    const session = playAlong(evenChart(40, 1));
    reportTimes.forEach((reportTime, step) => {
      session.handle(match(step, { time: 9 + reportTime, onsetTime: 9 }), 100 + step + 0.08 + reportTime);
    });
    return (after, label) => expectGivenUp(session, 100 + reportTimes.length, after, label);
  };
  const quick = 0.08 + 0.18 + 0 + 0.1;
  const slow = 0.08 + 0.18 + 0.3 + 0.1;
  afterReports([0, 0])(0.08 + 0.18 + 0.08 + 0.1, 'two reports are too few to go by');
  afterReports([0, 0, 0])(quick, 'three are enough');
  afterReports([...Array(8).fill(0.3), 0, 0, 0])(slow, 'the median is over more than the last few');
  afterReports([...Array(8).fill(0.3), ...Array(7).fill(0)])(slow, 'eight slow reports among the last 15');
  afterReports([...Array(8).fill(0.3), ...Array(8).fill(0)])(quick, 'seven slow reports among the last 15');

  const stale = playAlong(evenChart(6, 0.2), { startStep: 3 });
  for (let i = 0; i < 3; i++) assert.deepEqual(stale.handle(match(1, { time: 9, onsetTime: 9 }), 100), [], 'stale');
  expectGivenUp(stale, 100, 0.08 + 0.2 - 0.09, 'even a stale match shows how fast the source is');
});

test('play along: a late tick gives up every step whose time has gone by, each once', () => {
  const chart = evenChart(50, 0.25);
  const session = playAlong(chart);
  const events = session.tick(100000);
  assert.deepEqual(events.slice(0, 50), chart.steps.map((step) => ({ type: 'miss', step: step.index })));
  assert.equal(events.length, 51);
  assert.equal(events[50].type, 'done');
  assert.equal(events[50].summary.misses, 50);
  assert.deepEqual(session.tick(100001), []);
  checkState(session, chart);

  // A loop from the second beat of a bar: the bar before and the first beat of its own are counted in.
  const looped = playAlong(chart, { loop: { from: 10, to: 19 }, countInBeats: 4 });
  const pass = looped.tick(100000);
  expectBeats(pass.slice(0, 5), [1, 2, 3, 4, 5].map((beat) => [beat, 100 + NOTICE + (beat - 1) / 2]), 'the count-in that went by');
  assert.deepEqual(pass.slice(5, 16), [targetEvent(10), ...Array.from({ length: 10 }, (_, i) => ({ type: 'miss', step: 10 + i }))]);
  const comeRound = pass.slice(16).map((event) => [event.type, event.step]);
  assert.deepEqual(comeRound, [['loop', 10], ['countin', 10]], 'the loop comes round once, to a count-in');
  near(pass[17].time, 100000 + NOTICE, 'that begins now');
  assert.equal(looped.state.position, 10);
  near(looped.state.songTime, 2.5 - 5 * 0.5 - NOTICE, 'song time');
  assert.deepEqual(looped.tick(100000.3), []);
  checkState(looped, chart);
});

// ------------------------------------------------ play along: the delay

// A play-along session over one step a second, with `due(k)` for when step k falls due and a way
// to match its steps in turn, each `raw` seconds after it was due. The delay is given as 80 ms;
// with `latency: undefined` it is left for the session to find out.
function delayRig(count = 12, options = {}) {
  const chart = evenChart(count, 1);
  const session = createSession(chart, { mode: 'tempo', latency: 0.08, ...options });
  session.start(90);
  const first = dueTime(session, chart, 0, 90);
  const due = (step) => first + step;
  const feed = (raws, extra) => raws.map((raw) => {
    const step = session.state.position;
    return session.handle(match(step, extra), due(step) + raw).find((event) => event.type === 'advance');
  });
  return { chart, session, feed, due };
}

test('play along: a delay that was given is the delay until three steps have been matched, then the median of their offsets', () => {
  const { chart, session, feed } = delayRig();
  assert.deepEqual([session.state.latency, session.state.latencyKnown], [0.08, true]);
  const first = feed([0.2, 0.2]);
  assert.equal(session.state.latency, 0.08);
  first.forEach((event) => {
    assert.equal(event.status, 'hit');
    near(event.offset, 0.12, 'judged with the delay given');
  });
  const [third] = feed([0.2]);
  near(third.offset, 0.12, 'a strike is judged by the delay measured before it');
  near(session.state.latency, 0.2, 'latency');
  near(feed([0.2])[0].offset, 0, 'and the next by the delay measured with it');
  assert.equal(session.state.latencyKnown, true);
  checkState(session, chart);
});

test('play along: until the delay is known, a strike is timed with the delay that puts it nearest its step', () => {
  // One step a second: a window of 180 ms. The first strike of a session that was told no delay, at
  // its second step: at the first, a strike that came much too soon would not be judged at all.
  const firstStrike = (raw) => {
    const { session, feed, due } = delayRig(12, { latency: undefined });
    session.skip(due(0));
    return feed([raw])[0];
  };
  for (const raw of [0, 0.003, 0.08, 0.25, 0.35]) {
    const event = firstStrike(raw);
    assert.equal(event.status, 'hit', `reported ${raw} s after the step was due: a delay of that much makes it on time`);
    near(event.offset, 0, `offset of a strike reported ${raw} s after the step`);
  }
  // What no delay from none to 350 ms explains is called what it is.
  for (const [raw, offset, status] of [[-0.17, -0.17, 'hit'], [-0.19, -0.19, 'early'], [0.52, 0.17, 'hit'], [0.54, 0.19, 'late']]) {
    const event = firstStrike(raw);
    assert.equal(event.status, status, `reported ${raw} s after the step was due`);
    near(event.offset, offset, `offset of a strike reported ${raw} s after the step`);
  }

  const { chart, session, feed } = delayRig(12, { latency: undefined });
  assert.deepEqual([session.state.latency, session.state.latencyKnown], [0.08, false], 'a guess, and known for one');
  const first = feed([0.2, 0.2]);
  assert.deepEqual([session.state.latency, session.state.latencyKnown], [0.08, false], 'two strikes are too few to go by');
  const [third] = feed([0.2]);
  [...first, third].forEach((event) => {
    assert.equal(event.status, 'hit');
    near(event.offset, 0, 'the benefit of the doubt');
  });
  near(session.state.latency, 0.2, 'three strikes measure the delay');
  assert.equal(session.state.latencyKnown, true);
  const [fourth] = feed([0.45]);
  assert.equal(fourth.status, 'late', 'from then on a strike is judged by the delay measured');
  near(fourth.offset, 0.25, 'offset');
  checkState(session, chart);

  // A delay the session was told is no guess: the first strike is judged by it like any other.
  const [told] = delayRig(12, { latency: 0 }).feed([0.25]);
  assert.equal(told.status, 'late');
  near(told.offset, 0.25, 'offset by the delay given');
});

test('play along: a keyboard that reports at once is on time from the first strike, in the fastest passage', () => {
  // Sixteenths at 116 to the minute are 129 ms apart: a window of 60 ms. A guess of 80 ms at the
  // delay would call a strike made on the dot, and reported that moment, 80 ms early.
  const chart = evenChart(10, 60 / 116 / 4, { bpm: 116 });
  const session = createSession(chart, { mode: 'tempo' });
  session.start(50);
  const first = dueTime(session, chart, 0, 50);
  const events = chart.steps.map((step) => others(session.handle(match(step.index, { time: 7, onsetTime: 7 }), first + step.time))[0]);
  assert.deepEqual(events.map((event) => event.status), Array(10).fill('hit'));
  events.forEach((event) => near(event.offset, 0, `offset of step ${event.step}`));
  near(session.state.latency, 0, 'and the delay is found to be none');
  assert.equal(session.state.latencyKnown, true);
  checkState(session, chart);
});

test('play along: the delay is kept between 0 and 350 ms', () => {
  const slow = delayRig();
  assert.deepEqual(slow.feed([0.5, 0.5, 0.5]).map((event) => event.status), Array(3).fill('late'));
  assert.equal(slow.session.state.latency, 0.35);
  const [next] = slow.feed([0.5]);
  near(next.offset, 0.15, 'offset');
  assert.equal(next.status, 'hit');

  const rushed = delayRig();
  rushed.feed([0.08]);
  assert.deepEqual(rushed.feed([-0.2, -0.2, -0.2]).map((event) => event.status), Array(3).fill('early'));
  assert.equal(rushed.session.state.latency, 0);
  const [after] = rushed.feed([-0.1]);
  near(after.offset, -0.1, 'offset');
  assert.equal(after.status, 'hit');
});

test('play along: the delay is a median, over the last 25 matched steps', () => {
  const wild = delayRig();
  wild.feed([0.1, 0.9, 0.1, -0.9, 0.1]);
  near(wild.session.state.latency, 0.1, 'two wild strikes out of five change nothing');

  const even = delayRig();
  even.feed([0.1, 0.1, 0.1, 0.2, 0.2, 0.2]);
  near(even.session.state.latency, 0.15, 'between the middle two of an even number');

  const moving = delayRig(60);
  moving.feed(Array(25).fill(0.1));
  near(moving.session.state.latency, 0.1, 'latency');
  moving.feed(Array(12).fill(0.3));
  near(moving.session.state.latency, 0.1, 'twelve of the last 25 are not yet the median');
  moving.feed([0.3]);
  near(moving.session.state.latency, 0.3, 'thirteen are');
  checkState(moving.session, moving.chart);
});

test('play along: the delay is measured from the onsets, and only from matched steps', () => {
  const analysed = delayRig();
  analysed.feed([0.5, 0.5, 0.5, 0.5, 0.5], { time: 30.3, onsetTime: 30 });
  near(analysed.session.state.latency, 0.2, 'the 300 ms the source took to report are not part of it');

  const { chart, session, feed, due } = delayRig();
  session.tick(due(0) + 0.5);
  session.tick(due(1) + 0.5);
  assert.deepEqual(session.state.results.slice(0, 2).map((result) => result.status), ['miss', 'miss']);
  session.skip(due(1) + 0.6);
  session.skip(due(1) + 0.6);
  session.handle(wrong(4), due(1) + 0.7);
  feed([0.3, 0.3]);
  assert.equal(session.state.latency, 0.08, 'two matched steps, whatever else happened');
  feed([0.3]);
  near(session.state.latency, 0.3, 'latency');
  checkState(session, chart);

  const waiting = createSession(evenChart(10));
  waiting.start(0);
  for (let step = 0; step < 10; step++) waiting.handle(match(step), step * 3);
  assert.deepEqual([waiting.state.latency, waiting.state.latencyKnown], [0.08, false], 'wait mode measures nothing');
});

test('play along: the keys of a step just given up, struck soon after, are that step coming late', () => {
  const chart = evenChart(8, 0.2);
  const session = playAlong(chart);
  assert.deepEqual(session.tick(100.24), [{ type: 'miss', step: 0 }]);
  assert.deepEqual(session.handle(wrong(1, [60]), 100.3), [], 'no wrong strike');
  assert.deepEqual(session.state.results.slice(0, 2), [
    { status: 'miss', offset: null, wrong: 0, unclear: 0 },
    { status: 'pending', offset: null, wrong: 0, unclear: 0 },
  ], 'the step stays a miss, and nothing is held against the next');
  assert.equal(session.state.stats.wrong, 0);
  assert.equal(session.state.position, 1);
  assert.deepEqual(session.handle(wrong(1, [60]), 100.31), [{ type: 'wrong', step: 1, notes: [60] }], 'a key comes late only once');
  checkState(session, chart);
});

test('play along: what else is struck after a step was given up is a wrong strike', () => {
  const chart = makeChart([
    [0, [60, 64]],
    [0.2, [62]],
    [0.4, [65]],
    [0.6, [67]],
  ]);
  const after = (prepare, event, now, options) => {
    const session = playAlong(chart, options);
    prepare(session);
    return types(others(session.handle(event, now)));
  };
  const giveUp = (session) => assert.deepEqual(types(session.tick(100.24)), ['miss']);
  const oneKeyLate = (session) => {
    giveUp(session);
    assert.deepEqual(session.handle(wrong(1, [60]), 100.3), []);
  };
  assert.deepEqual(after(giveUp, wrong(1, [60, 64]), 100.3), [], 'the chord of the step given up');
  assert.deepEqual(after(giveUp, wrong(1, [64, 60, 60]), 100.3), [], 'however its keys are listed');
  assert.deepEqual(after(giveUp, { ...wrong(1, [60, 64]), time: 3.1, onsetTime: 3 }, 100.3 + 0.2), [], 'timed by its onset');
  assert.deepEqual(after(giveUp, wrong(1, [64]), 100.3), [], 'part of its chord');
  assert.deepEqual(after(oneKeyLate, wrong(1, [64]), 100.31), [], 'its keys reported one by one');
  assert.deepEqual(after(oneKeyLate, wrong(1, [60]), 100.31), ['wrong'], 'a key of it for the second time');
  assert.deepEqual(after(oneKeyLate, wrong(1, [60, 64]), 100.31), ['wrong'], 'the chord again after one of its keys');
  assert.deepEqual(after(giveUp, wrong(1, [60, 64, 67]), 100.3), ['wrong'], 'more than its chord');
  assert.deepEqual(after(giveUp, wrong(1, [61, 65]), 100.3), ['wrong'], 'other keys');
  assert.deepEqual(after(giveUp, wrong(1, []), 100.3), ['wrong'], 'keys unknown');
  assert.deepEqual(after(giveUp, wrong(1, [60, 64]), 100.3 + 0.2), ['wrong'], 'half a second after it was due: that is no delay');
  assert.deepEqual(after((session) => session.skip(100.1), wrong(1, [60, 64]), 100.3), ['wrong'], 'the step before was skipped');
  const strike = (session) => session.handle(match(0), 100.08);
  assert.deepEqual(after(strike, wrong(1, [60, 64]), 100.3), ['wrong'], 'the step before was struck');
  // Round a loop of steps 1 and 2, both given up. A loop that is counted in starts afresh, and
  // nothing of the pass before reaches into it: it is struck in the count-in, where nothing is
  // judged. (The one beat counted is the bar line at 100.15, and step 1 falls due two fifths of a
  // beat after it, at 100.35.)
  const countedIn = { loop: { from: 1, to: 2 }, countInBeats: 1 };
  const restarted = (session) => {
    assert.deepEqual(types(others([...session.tick(100.59), ...session.tick(100.91)])), ['miss', 'miss', 'loop']);
  };
  assert.deepEqual(after(restarted, wrong(1, [65]), 100.95, countedIn), [], 'the last step of the pass before');
  assert.deepEqual(after(restarted, wrong(1, [65]), 101.2, countedIn), ['wrong'], 'that key when the count-in is as good as over');
  // A loop with no count-in keeps time, and its last step may come late like any other.
  const inTime = { loop: { from: 1, to: 2 } };
  const wrapped = (session) => assert.deepEqual(types([...session.tick(100.24), ...session.tick(100.56)]), ['miss', 'miss', 'loop']);
  assert.deepEqual(after(wrapped, wrong(1, [65]), 100.6, inTime), [], 'the last step of the pass before, round a loop that keeps time');
  assert.deepEqual(after(wrapped, wrong(1, [65]), 100.7, inTime), ['wrong'], 'the same half a second after it was due');
  assert.deepEqual(after(wrapped, wrong(1, [60, 64]), 100.6, inTime), ['wrong'], 'the step before the loop');
});

test('play along: steps given up in a row can all still come late, until play goes on any other way', () => {
  // Ten steps a second: each is given up 172 ms after it falls due.
  const chart = evenChart(8, 0.1);
  const row = playAlong(chart);
  assert.deepEqual(types(row.tick(100.28)), ['miss', 'miss']);
  assert.deepEqual(row.handle(wrong(2, [60]), 100.3), [], 'the first of two steps given up');
  assert.deepEqual(row.handle(wrong(2, [61]), 100.31), [], 'and the second');
  assert.equal(row.state.stats.wrong, 0);
  checkState(row, chart);

  // Three steps given up, the last of them 640 ms after the first was due. A source that takes
  // 300 ms to report then tells of a strike made 350 ms after the first: that step, late.
  const slowly = playAlong(evenChart(8, 0.2));
  assert.deepEqual(types(slowly.tick(100.64)), ['miss', 'miss', 'miss']);
  assert.deepEqual(slowly.handle({ ...wrong(3, [60]), time: 7.3, onsetTime: 7 }, 100.65), [], 'a strike reported long after it was made');

  const moved = playAlong(chart);
  assert.deepEqual(types(moved.tick(100.18)), ['miss']);
  moved.seek(1, 100.19);
  assert.deepEqual(types(moved.handle(wrong(1, [60]), 100.2)), ['wrong'], 'play was moved in between');

  const onward = playAlong(chart);
  onward.tick(100.18);
  assert.deepEqual(types(onward.handle(match(1), 100.19)), ['advance']);
  assert.deepEqual(types(onward.handle(wrong(2, [60]), 100.2)), ['wrong'], 'the step after it was struck in between');

  const skipped = playAlong(chart);
  skipped.tick(100.18);
  skipped.skip(100.19);
  assert.deepEqual(types(skipped.handle(wrong(2, [60]), 100.2)), ['wrong'], 'the step after it was skipped in between');

  // Round a loop of steps 0 and 1 that is counted in (a bar: step 0 falls due at 102.15): a step
  // can come late in every pass, but not from one pass into the next.
  const looped = playAlong(chart, { loop: { from: 0, to: 1 }, countInBeats: 4 });
  assert.deepEqual(types(others(looped.tick(102.33))), ['miss']);
  assert.deepEqual(looped.handle(wrong(1, [60]), 102.35), []);
  assert.deepEqual(types(others(looped.tick(102.58))), ['miss', 'loop']);
  assert.deepEqual(types(others(looped.handle(wrong(0, [61]), 102.59))), [], 'the last step of the pass before, in the count-in');
  checkState(looped, chart);

  // Round the same loop with no count-in, which keeps time (step 0 falls due again a bar after
  // the first time): from one pass into the next as well.
  const inTime = playAlong(chart, { loop: { from: 0, to: 1 } });
  assert.deepEqual(types(inTime.tick(100.18)), ['miss']);
  assert.deepEqual(inTime.handle(wrong(1, [60]), 100.2), []);
  assert.deepEqual(types(inTime.tick(100.43)), ['miss', 'loop']);
  assert.deepEqual(inTime.handle(wrong(0, [61]), 100.44), [], 'the last step of the pass before');
  assert.deepEqual(types(inTime.handle(wrong(0, [61]), 100.45)), ['wrong'], 'a key comes late only once');
  assert.deepEqual(types(inTime.tick(102.18)), ['miss']);
  assert.deepEqual(inTime.handle(wrong(1, [60]), 102.2), [], 'in the next pass as well');
  checkState(inTime, chart);

  const waiting = createSession(chart);
  waiting.start(0);
  waiting.skip(1);
  assert.deepEqual(types(waiting.handle(wrong(1, [60]), 1.1)), ['wrong'], 'wait mode gives no step up, so none can come late');
});

test('play along: a step that comes late is timed where it was due, whatever the tempo has done since', () => {
  const session = playAlong(evenChart(8, 0.2));
  const comeLate = (step, raw, between = () => {}) => {
    assert.deepEqual(session.tick(100 + step * 0.2 + 0.24), [{ type: 'miss', step }]);
    between();
    assert.deepEqual(session.handle(wrong(step + 1, [60 + step]), 100 + step * 0.2 + raw), [], `step ${step}`);
  };
  comeLate(0, 0.25);
  comeLate(1, 0.3);
  // At a quarter of the tempo, step 2 would have been due a second earlier than it was.
  comeLate(2, 0.27, () => session.setTempoScale(0.25, 100.65));
  near(session.state.latency, 0.27, 'the median of 250, 300 and 270 ms');
});

test('play along: strikes that come just too late measure the delay', () => {
  const chart = evenChart(12, 0.2);
  const session = playAlong(chart);
  for (let step = 0; step < 3; step++) {
    assert.equal(session.state.latency, 0.08);
    assert.deepEqual(session.tick(100 + step * 0.2 + 0.24), [{ type: 'miss', step }]);
    assert.deepEqual(session.handle(wrong(step + 1, [60 + step]), 100 + step * 0.2 + 0.26), []);
  }
  near(session.state.latency, 0.26, 'the delay is the median of three strikes 260 ms after their steps');
  const [event] = session.handle(match(3), 100.6 + 0.26);
  assert.equal(event.status, 'hit', 'and the next step struck as late is on time');
  near(event.offset, 0, 'offset');
  assert.equal(session.state.stats.wrong, 0);
  checkState(session, chart);
});

test('play along: a step that comes late measures the delay once, however many of its keys are reported', () => {
  const chart = makeChart(Array.from({ length: 8 }, (_, step) => [step * 0.2, [60 + step, 72 + step]]));
  const session = playAlong(chart);
  const comeLate = (step) => {
    assert.deepEqual(session.tick(100 + step * 0.2 + 0.24), [{ type: 'miss', step }]);
    assert.deepEqual(session.handle(wrong(step + 1, [60 + step]), 100 + step * 0.2 + 0.26), []);
    assert.deepEqual(session.handle(wrong(step + 1, [72 + step]), 100 + step * 0.2 + 0.27), []);
  };
  [0, 1].forEach(comeLate);
  assert.equal(session.state.latency, 0.08, 'two steps are two strikes timed, though four keys were reported');
  comeLate(2);
  near(session.state.latency, 0.26, 'each step is timed by the first of its keys');
  checkState(session, chart);
});

test('play along: late strikes are taken for the steps given up in their order, also when the keys repeat', () => {
  // One key ten times a second, every strike 300 ms after its step: by then two steps have been
  // given up for want of it, and the strike is that of the older one.
  const chart = makeChart(Array.from({ length: 12 }, (_, step) => [step * 0.1, [60]]));
  const session = playAlong(chart);
  for (let step = 0; step < 3; step++) {
    assert.equal(session.state.latency, 0.08);
    session.tick(100 + step * 0.1 + 0.29);
    assert.equal(session.state.position, step + 2);
    assert.deepEqual(session.handle(wrong(step + 2, [60]), 100 + step * 0.1 + 0.3), []);
  }
  near(session.state.latency, 0.3, 'every strike was timed against its own step');
  assert.deepEqual(session.handle(wrong(4, [60]), 100.6), [], 'the strike of the last step given up before the delay was known');
  const [event] = session.handle(match(4), 100.7);
  assert.equal(event.status, 'hit', 'and from there on the steps are struck in time');
  near(event.offset, 0, 'offset');
  assert.equal(session.state.stats.wrong, 0);
  checkState(session, chart);
});

test('play along: in a run of equal chords a late strike costs its own step, and none after it', () => {
  // One key five times a second. The strike of step 2 comes so late that the step is given up, and nearer to step 3, for
  // which it counts. The one of step 3 is then not step 4 struck early, nor is any after it the step that follows.
  const chart = makeChart(Array.from({ length: 10 }, (_, step) => [step * 0.2, [60]]));
  const session = playAlong(chart, { latency: 0 });
  const strike = (at) => {
    session.tick(at);
    return session.handle(match(session.state.position), at);
  };
  [0, 1].forEach((step) => strike(100 + step * 0.2));
  strike(100.56);
  assert.deepEqual(statuses(session).slice(0, 5), ['hit', 'hit', 'miss', 'hit', 'pending']);
  const { stats } = structuredClone(session.state);
  assert.deepEqual(strike(100.6), [{ type: 'again', step: 4 }], 'the strike of step 3');
  assert.deepEqual([session.state.position, session.state.stats], [4, stats], 'play stays, and nothing is counted');
  assert.equal(session.target().id, 4, 'the source is to be given the step once more');
  for (let step = 4; step < 10; step++) strike(100 + step * 0.2);
  assert.deepEqual(statuses(session), ['hit', 'hit', 'miss', ...new Array(7).fill('hit')]);
  checkState(session, chart);
});

test('play along: a strike is the step before only when that one was given up, or was struck further from its time', () => {
  const chart = makeChart([[0, [60]], [0.2, [60]], [0.4, [60, 64]], [0.6, [60]], [0.8, [62]]]);
  // Struck in time, the step before has its strike: the next one is early, however near to it.
  const early = playAlong(chart, { latency: 0 });
  early.handle(match(0), 100);
  const [event] = early.handle(match(1), 100.07);
  assert.equal(event.status, 'early');
  near(event.offset, -0.13, 'offset');
  // Struck in time as well, and reported when the step had been given up, twice over: what is struck next is not that step.
  const slow = playAlong(chart, { latency: undefined });
  assert.deepEqual(slow.tick(100.3), [{ type: 'miss', step: 0 }]);
  for (const time of [0.3, 0.31]) {
    assert.deepEqual(slow.handle(match(1, { time, onsetTime: 0 }), 100 + time), [{ type: 'again', step: 1 }]);
  }
  assert.deepEqual(statuses(slow).slice(0, 2), ['miss', 'pending']);
  assert.deepEqual(types(slow.handle(wrong(1, [60]), 100.315)), ['wrong'], 'the step given up has had its strike');
  assert.equal(slow.state.latencyKnown, false);
  assert.equal(slow.handle(match(1, { time: 0.12, onsetTime: 0 }), 100.32)[0].status, 'hit', 'the strike of the step itself');
  assert.equal(slow.state.latencyKnown, true, 'every strike measures the delay');
  // A chord the step before has only some keys of was no strike of that one.
  const other = playAlong(chart, { latency: 0 });
  other.handle(match(0), 100);
  assert.deepEqual(other.tick(100.39), [{ type: 'miss', step: 1 }]);
  assert.equal(other.handle(match(2, { time: 0.19, onsetTime: 0 }), 100.39)[0].status, 'early');
  // Nor is anything after a jump or a pause: play did not come from the step before.
  const jump = (session, now) => session.seek(1, now);
  const pause = (session, now) => [session.pause(now), session.resume(now)];
  for (const stop of [jump, pause]) {
    const session = playAlong(chart, { latency: 0, countInBeats: 2 });
    const now = dueTime(session, chart, 0, 100) + 0.3;
    assert.deepEqual(others(session.tick(now)), [{ type: 'miss', step: 0 }]);
    stop(session, now);
    assert.equal(others(session.handle(match(1), dueTime(session, chart, 1, now) - 0.15))[0].status, 'early');
    checkState(session, chart);
  }
  [early, slow, other].forEach((session) => checkState(session, chart));
});

// ------------------------------------------- play along: the end, the loop

test('play along: the session is done when the last step is finished, and the song stops', () => {
  const chart = evenChart(2, 1);
  const session = playAlong(chart);
  session.handle(match(0), 100.08);
  const events = session.handle(match(1), 101.08);
  assert.deepEqual(types(events), ['advance', 'done']);
  assert.equal(events[1].step, 1);
  assert.equal(session.state.done, true);
  assert.equal(session.state.running, false);
  assert.equal(session.state.position, 2);
  near(session.state.songTime, 1.08, 'song time');
  assert.equal(session.target(), null);
  assert.deepEqual(session.tick(200), []);
  near(session.state.songTime, 1.08, 'song time');
  checkState(session, chart);
});

test('play along: a loop that is counted in comes round to a fresh count-in', () => {
  const chart = evenChart(6, 0.5);
  const session = createSession(chart, { mode: 'tempo', loop: { from: 1, to: 2 }, countInBeats: 2, latency: 0.08 });
  session.start(10);
  assert.equal(session.state.position, 1);
  // Step 1 is on the second beat of its bar: the bar before and the first beat of its own are
  // counted in, and it falls due at 12.65.
  near(session.state.songTime, 0.5 - 2.5 - NOTICE, 'song time');
  expectBeats(session.tick(12.3), [1, 2, 3, 4, 5].map((beat) => [beat, 10.15 + (beat - 1) / 2]));
  assert.deepEqual(session.tick(12.6), [targetEvent(1)]);
  assert.equal(session.handle(match(1), 12.65 + 0.08)[0].status, 'hit');
  const events = session.handle(match(2), 13.15 + 0.08);
  assert.deepEqual(types(events), ['advance', 'loop', 'countin']);
  assert.equal(events[0].status, 'hit');
  assert.deepEqual([events[1].step, events[1].pass, events[1].summary.hits, events[1].summary.steps], [1, 1, 2, 2]);
  expectBeats([events[2]], [[1, 13.23 + NOTICE]], 'the first beat of the new count-in is announced at once');
  assert.deepEqual([events[2].step, events[2].of, events[2].downbeat], [1, 5, true]);
  near(session.state.songTime, 0.5 - 2.5 - NOTICE, 'the song is back before the loop');
  assert.equal(session.state.position, 1);
  assert.equal(session.target(), null, 'and there is nothing to listen for until that has run');
  assert.deepEqual(statuses(session), Array(6).fill('pending'));
  expectBeats(session.tick(13.75), [[2, 13.88]]);
  const [again] = others(session.handle(match(1), 13.23 + NOTICE + 2.5 + 0.08));
  assert.equal(again.status, 'hit');
  near(again.offset, 0, 'the first step falls due when the count-in has run');
  checkState(session, chart);
});

test('play along: a loop that is counted in comes round after a miss as well', () => {
  const chart = evenChart(4, 1);
  const session = playAlong(chart, { loop: { from: 0, to: 1 }, countInBeats: 4 });
  // After the bar counted in, step 0 falls due at 102.15 and step 1 at 103.15.
  assert.deepEqual(types(others(session.tick(102.6))), ['miss']);
  const events = session.tick(103.6);
  assert.deepEqual(types(events), ['miss', 'loop', 'countin']);
  assert.deepEqual([events[1].pass, events[1].summary.misses, events[1].summary.accuracy], [1, 2, 0]);
  expectBeats([events[2]], [[1, 103.6 + NOTICE]]);
  assert.equal(session.state.position, 0);
  near(session.state.songTime, -2 - NOTICE, 'song time');
  assert.equal(session.state.running, true);
  const [event] = others(session.handle(match(0), 103.6 + NOTICE + 2 + 0.08));
  assert.equal(event.status, 'hit');
  near(event.offset, 0, 'offset');
  checkState(session, chart);
});

test('play along: a loop with no count-in is played round in time, as the whole bars it spans', () => {
  // Four beats to the bar at 120, a step on every beat: two bars are 4 s.
  const chart = evenChart(12, 0.5);
  const session = playAlong(chart, { loop: { from: 0, to: 7 } });
  for (let step = 0; step < 7; step++) session.handle(match(step), 100 + step / 2 + 0.08);
  const events = session.handle(match(7), 103.5 + 0.08);
  assert.deepEqual(types(events), ['advance', 'loop'], 'there is no count-in');
  assert.deepEqual([events[1].step, events[1].pass, events[1].summary.hits], [0, 1, 8]);
  near(session.state.songTime, 3.58 - 4, 'the song went back by the two bars: it is that far before the first step again');
  assert.equal(session.state.position, 0);
  assert.equal(session.target().id, 0);
  assert.deepEqual(statuses(session), Array(12).fill('pending'));
  assert.deepEqual(session.tick(103.99), [], 'the first step is not due at once: it is waited for where the beat puts it');
  for (let pass = 1; pass <= 3; pass++) {
    for (let step = 0; step < 8; step++) {
      const [event] = session.handle(match(step), 100 + pass * 4 + step / 2 + 0.08);
      assert.equal(event.status, 'hit', `pass ${pass + 1}, step ${step}`);
      near(event.offset, 0, `pass ${pass + 1}, step ${step}: every step falls due 4 s after the last time`);
    }
    assert.equal(session.state.position, 0);
  }
  near(session.state.latency, 0.08, 'and the delay measured is the delay there is');
  checkState(session, chart);

  // The second and third beats of a bar, round and round, are that bar: each comes every 2 s.
  const inner = playAlong(chart, { loop: { from: 1, to: 2 } });
  for (const [step, due] of [[1, 100], [2, 100.5], [1, 102], [2, 102.5], [1, 104], [2, 104.5]]) {
    near(inner.handle(match(step), due + 0.08)[0].offset, 0, `step ${step}, due at ${due}`);
  }

  // A pickup on the fourth beat, and out half a beat before a bar line, as the sections of a
  // song are: the bar the pickup ends, and the bar after it.
  const song = makeChart([
    [0, [60]],
    [0.5, [62]],
    [1.5, [64]],
    [2.25, [65]],
    [2.5, [67]],
  ], { pickup: 1 });
  assert.deepEqual(song.steps.map((step) => [step.bar, step.beat]), [[0, 1], [1, 1], [1, 3], [1, 4.5], [2, 1]]);
  const withPickup = playAlong(song, { loop: { from: 0, to: 3 } });
  for (const [step, due] of [[0, 100], [1, 100.5], [2, 101.5], [3, 102.25], [0, 104], [1, 104.5], [2, 105.5], [3, 106.25], [0, 108]]) {
    near(withPickup.handle(match(step), due + 0.08)[0].offset, 0, `with a pickup: step ${step}, due at ${due}`);
  }
  const fromTheBarLine = playAlong(song, { loop: { from: 1, to: 3 } });
  for (const [step, due] of [[1, 100], [2, 101], [3, 101.75], [1, 102], [2, 103], [3, 103.75], [1, 104]]) {
    near(fromTheBarLine.handle(match(step), due + 0.08)[0].offset, 0, `from the bar line: step ${step}, due at ${due}`);
  }

  // Three beats to the bar, and a loop of one step: once a bar.
  const waltz = evenChart(6, 0.5, { beatsPerBar: 3 });
  const oneStep = playAlong(waltz, { loop: { from: 4, to: 4 } });
  for (const due of [100, 101.5, 103, 104.5]) near(oneStep.handle(match(4), due + 0.08)[0].offset, 0, `one step, due at ${due}`);

  // At half the tempo a bar takes twice as long.
  const slow = playAlong(chart, { loop: { from: 0, to: 3 }, tempoScale: 0.5 });
  for (const [step, due] of [[0, 100], [1, 101], [2, 102], [3, 103], [0, 104], [1, 105]]) {
    near(slow.handle(match(step), due + 0.08)[0].offset, 0, `at half tempo: step ${step}, due at ${due}`);
  }
});

test('play along: a loop played round in time is as long as its bars, also where their first beats are struck early', () => {
  const offsets = (session, strikes) => strikes.map(([step, due]) => session.handle(match(step), due + 0.08)[0].offset);
  // A step on every beat at 120, and the first of bar 2 struck 30 ms early: play begins with it, and it comes again after 2 s.
  const chart = struckEarly(struckEarly(evenChart(9, 0.5), 4), 8);
  const bar = [[4, 100], [5, 100.53], [6, 101.03], [7, 101.53], [4, 102], [5, 102.53], [6, 103.03], [7, 103.53], [4, 104]];
  for (const offset of offsets(playAlong(chart, { loop: { from: 4, to: 7 } }), bar)) near(offset, 0, 'one bar');
  // The loop ends with a bar in which only the first beat is struck, early as well: that bar is played out.
  const two = [...bar.slice(0, 4), [8, 102], [4, 104], [5, 104.53], [6, 105.03], [7, 105.53], [8, 106], [4, 108]];
  for (const offset of offsets(playAlong(chart, { loop: { from: 4, to: 8 } }), two)) near(offset, 0, 'two bars');
});

test('play along: a loop set or taken away on the way keeps the beat', () => {
  // Four beats to the bar, a step on every beat, no count-in: the first bar is played from 100 to 102.
  const chart = evenChart(12, 0.5);
  const session = playAlong(chart);
  const offsetOf = (step, due) => session.handle(match(step), due + 0.08)[0].offset;
  near(offsetOf(0, 100), 0, 'before the loop');
  session.setLoop({ from: 0, to: 3 }, 100.2);
  for (const [step, due] of [[1, 100.5], [2, 101], [3, 101.5], [0, 102], [1, 102.5]]) {
    near(offsetOf(step, due), 0, `in the loop: step ${step}, due at ${due}`);
  }
  // Taken away in the second pass, the loop leaves the song where that pass has it: the second bar follows at 104.
  session.setLoop(null, 102.7);
  for (const [step, due] of [[2, 103], [3, 103.5], [4, 104], [5, 104.5]]) {
    near(offsetOf(step, due), 0, `after the loop: step ${step}, due at ${due}`);
  }
  checkState(session, chart);
});

test('play along: a loop played round in time comes round on the beat, however its last step went', () => {
  // One bar of four steps, 2 s long: the first step falls due again at 102.
  const chart = evenChart(12, 0.5);
  // For each way the last step can end: the steps matched on time before it, the call that ends
  // it, and the count of the pass's summary that shows how it ended.
  const endings = [
    ['struck early', [0, 1, 2], (session) => session.handle(match(3), 101.5 + 0.08 - 0.3), 'early'],
    ['struck late', [0, 1, 2], (session) => session.handle(match(3), 101.5 + 0.08 + 0.3), 'late'],
    ['left out', [0, 1, 2], (session) => session.tick(101.91), 'misses'],
    ['skipped', [0, 1, 2], (session) => session.skip(101.2), 'skipped'],
    ['struck with the two steps before it', [0], (session) => session.handle(match(3), 100.9), 'early'],
  ];
  for (const [label, matched, end, counted] of endings) {
    const session = playAlong(chart, { loop: { from: 0, to: 3 } });
    for (const step of matched) session.handle(match(step), 100 + step / 2 + 0.08);
    const events = end(session);
    assert.equal(events.at(-1).type, 'loop', label);
    assert.equal(events.at(-1).summary[counted], 1, label);
    assert.deepEqual(session.tick(102.07), [], `${label}: the first step is waited for`);
    const [event] = session.handle(match(0), 102 + 0.08 + 0.01);
    assert.equal(event.status, 'hit', label);
    near(event.offset, 0.01, `${label}: the first step fell due 2 s after the first time`);
    checkState(session, chart);
  }
});

test('play along: round a loop played in time, its last step and its first are neighbours', () => {
  // A bar of 4/4 at 120 with steps on its first and third beats and 200 ms before the next bar line.
  const chart = makeChart([
    [0, [60]],
    [1, [62]],
    [1.8, [64]],
  ]);
  const loop = { from: 0, to: 2 };
  // How a strike is judged that lands `offset` from the moment a step is due: the last step in
  // the first pass, or the first step in the second.
  const judged = (step, offset) => {
    const session = playAlong(chart, { loop });
    for (const before of step === 2 ? [0, 1] : [0, 1, 2]) session.handle(match(before), 100 + chart.steps[before].time + 0.08);
    const [event] = session.handle(match(step), (step === 2 ? 101.8 : 102) + 0.08 + offset);
    near(event.offset, offset, `the offset of step ${step}`);
    return event.status;
  };
  const edges = [-0.095, -0.085, 0.085, 0.095];
  const judgements = ['early', 'hit', 'hit', 'late'];
  assert.deepEqual(edges.map((offset) => judged(2, offset)), judgements, 'the last step: the first comes 200 ms after it');
  assert.deepEqual(edges.map((offset) => judged(0, offset)), judgements, 'the first step: the last came 200 ms before it');
  // Counted in, the loop starts afresh every time, and neither has a neighbour within 800 ms.
  const countedIn = (step, offset) => {
    const session = createSession(chart, { mode: 'tempo', loop, startStep: step, latency: 0.08 });
    session.start(100);
    const [event] = others(session.handle(match(step), dueTime(session, chart, step, 100) + 0.08 + offset));
    near(event.offset, offset, `counted in: the offset of step ${step}`);
    return event.status;
  };
  for (const step of [0, 2]) {
    assert.deepEqual([-0.175, 0.175, 0.185].map((offset) => countedIn(step, offset)), ['hit', 'hit', 'late']);
  }

  // The last step is given up in time for the first to be listened for, like any step before another.
  const session = playAlong(chart, { loop });
  for (const step of [0, 1]) session.handle(match(step), 100 + step + 0.08);
  expectGivenUp(session, 101.8, 0.08 + 0.08 + 0.6 * (0.2 - 0.08), 'three fifths of the slack before the first step');
  assert.equal(session.state.position, 0, 'the loop came round');
  // And struck just after that, it is the last step coming late, not a wrong strike against the first.
  assert.deepEqual(session.handle(wrong(0, [64]), 102.05), []);
  assert.equal(session.state.stats.wrong, 0);
  assert.equal(session.handle(match(0), 102.08)[0].status, 'hit');
  checkState(session, chart);
});

test('play along: a loop played round in time does not replay the passes nobody saw', () => {
  // One bar of four steps, 2 s long, and no call for 7.3 s: the first pass went by, two more
  // after it, and the fourth is 1.3 s old.
  const chart = evenChart(12, 0.5);
  const session = playAlong(chart, { loop: { from: 0, to: 3 } });
  const events = session.tick(107.3);
  assert.deepEqual(events.map((event) => [event.type, event.step]), [
    ['miss', 0],
    ['miss', 1],
    ['miss', 2],
    ['miss', 3],
    ['loop', 0],
    ['miss', 0],
    ['miss', 1],
  ], 'the pass that was being played is given up, and then what has gone by of the pass that is on now');
  assert.equal(events[4].pass, 1);
  near(session.state.songTime, 1.3, 'the song is 1.3 s into the bar');
  assert.equal(session.state.position, 2);
  const [third] = session.handle(match(2), 107 + 0.08 + 0.35);
  near(third.offset, 0.35, 'the third step fell due at 107, on the beat that was kept all the while');
  const round = session.handle(match(3), 107.5 + 0.08);
  assert.deepEqual([round[1].type, round[1].pass], ['loop', 2], 'the passes are numbered as they were played');
  near(session.handle(match(0), 108.08)[0].offset, 0, 'offset');
  checkState(session, chart);
});

test('play along: a player who keeps the beat round a loop with no count-in hits every step of every pass', () => {
  // As a section of the song is: 116 to the minute, sixteenths among the eighths, in on a bar
  // line and out half a beat before the next one. The keyboard reports at once, and nobody has
  // told the session so.
  const beat = 60 / 116;
  const inBeats = [0, 0.5, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.25, 5.5, 5.75, 6, 6.5, 7, 7.5];
  const chart = makeChart([...inBeats, 8, 9, 10].map((beats) => [beats * beat, [60 + ((beats * 4) % 12)]]), { bpm: 116 });
  const last = inBeats.length - 1;
  const session = createSession(chart, { mode: 'tempo', countInBeats: 0, loop: { from: 0, to: last } });
  session.start(30);
  for (let pass = 0; pass < 3; pass++) {
    inBeats.forEach((beats, step) => {
      const now = 30 + (pass * 8 + beats) * beat;
      const events = [...session.tick(now), ...session.handle(match(step, { time: 3, onsetTime: 3 }), now)];
      assert.deepEqual(types(events), step === last ? ['advance', 'loop'] : ['advance'], `pass ${pass + 1}, step ${step}`);
      assert.equal(events[0].status, 'hit', `pass ${pass + 1}, step ${step}`);
      near(events[0].offset, 0, `pass ${pass + 1}, step ${step}: offset`);
    });
    near(session.state.latency, 0, `pass ${pass + 1}: no delay is made up for the bar to come round`);
    assert.equal(session.state.latencyKnown, true);
  }
  checkState(session, chart);
});

// ------------------------------------------------------- seek and setLoop

test('seek clamps into the chart, or into the loop, and ignores what is not a step', () => {
  const chart = evenChart(10);
  const session = createSession(chart);
  session.start(0);
  const seekTo = (index) => {
    session.seek(index, 1);
    return session.state.position;
  };
  assert.equal(seekTo(7), 7);
  assert.equal(session.state.songTime, 7);
  assert.equal(session.target().id, 7);
  assert.equal(seekTo(-5), 0);
  assert.equal(seekTo(99), 9);
  assert.equal(seekTo(-Infinity), 0);
  assert.equal(seekTo(Infinity), 9);
  assert.equal(seekTo(3.7), 3);
  for (const bad of [NaN, '4', null, undefined, {}, [5]]) assert.equal(seekTo(bad), 3, `seek to ${JSON.stringify(bad)}`);
  session.setLoop({ from: 4, to: 6 });
  assert.equal(seekTo(0), 4);
  assert.equal(seekTo(9), 6);
  assert.equal(seekTo(5), 5);
  checkState(session, chart);
});

test('seek clears the results from there on for another go, and ends the streak', () => {
  const chart = evenChart(8);
  const session = createSession(chart);
  const { stats } = session.state;
  session.start(0);
  session.handle(match(0), 1);
  session.handle(wrong(1), 2);
  session.handle(match(1), 3);
  session.skip(4);
  session.handle(match(3), 5);
  session.handle(match(4), 6);
  assert.deepEqual(stats, {
    hits: 4, early: 0, late: 0, misses: 0, skipped: 1, unconfirmed: 0, wrong: 1, streak: 2, bestStreak: 2, accuracy: 4 / 6,
  });

  session.seek(2, 10);
  assert.deepEqual(session.state.results.map((result) => [result.status, result.wrong]), [
    ['hit', 0],
    ['hit', 1],
    ...Array(6).fill(['pending', 0]),
  ]);
  assert.deepEqual(stats, {
    hits: 2, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 1, streak: 0, bestStreak: 2, accuracy: 2 / 3,
  });
  checkState(session, chart);

  session.handle(wrong(2), 11);
  session.seek(2, 12);
  assert.equal(session.state.results[2].wrong, 0, 'seeking to the current step starts it afresh');
  session.handle(match(2), 13);
  session.seek(6, 14);
  assert.deepEqual(statuses(session), ['hit', 'hit', 'hit', ...Array(5).fill('pending')]);
  assert.equal(session.state.stats.hits, 3, 'steps passed over stay pending, steps played before stay played');
  checkState(session, chart);
});

test('seek before start chooses where play starts', () => {
  const chart = evenChart(8);
  const session = createSession(chart, { mode: 'tempo', latency: 0.08 });
  session.seek(4, 0);
  assert.equal(session.state.position, 4);
  assert.equal(session.state.running, false);
  near(session.state.songTime, 4 - 2 - NOTICE, 'the song stands before the count-in to that step');
  assert.equal(session.target(), null);
  session.start(50);
  const beats = session.tick(50);
  expectBeats(beats, [[1, 50.15]]);
  assert.equal(beats[0].step, 4);
  const [event] = others(session.handle(match(4), 52.15 + 0.08));
  near(event.offset, 0, 'offset');
});

test('a finished session runs again after a seek', () => {
  for (const mode of ['wait', 'tempo']) {
    const chart = evenChart(3);
    const session = createSession(chart, { mode, countInBeats: 0 });
    session.start(0);
    const first = [0, 1, 2].flatMap((step) => session.handle(match(step), step + 0.08));
    assert.equal(types(first).filter((type) => type === 'done').length, 1);
    assert.equal(session.state.done, true);
    session.seek(1, 20);
    assert.equal(session.state.done, false, mode);
    assert.equal(session.state.running, true, mode);
    assert.equal(session.state.position, 1);
    assert.equal(session.target().id, 1);
    assert.deepEqual(session.state.results.map((result) => result.status), ['hit', 'pending', 'pending']);
    const second = [1, 2].flatMap((step) => session.handle(match(step), 20 + step - 1 + 0.08));
    assert.deepEqual(types(second), ['advance', 'advance', 'done'], `${mode}: it is done again when the end is reached again`);
    assert.equal(second[2].summary.hits, 3);
    checkState(session, chart);
  }
});

test('play along: seek counts in again', () => {
  const chart = evenChart(8, 0.5);
  const session = createSession(chart, { mode: 'tempo', latency: 0.08 });
  session.start(10);
  session.tick(10.5);
  session.handle(match(0), 12.15 + 0.08);
  session.seek(4, 20);
  assert.equal(session.state.position, 4);
  near(session.state.songTime, 2 - 2 - NOTICE, 'song time');
  const beats = session.tick(20);
  expectBeats(beats, [[1, 20.15]]);
  assert.deepEqual([beats[0].step, beats[0].of, beats[0].downbeat], [4, 4, true]);
  expectBeats(session.tick(20.6), [[2, 20.65]]);
  const [event] = others(session.handle(match(4), 22.15 + 0.08));
  assert.equal(event.status, 'hit');
  near(event.offset, 0, 'offset');
  checkState(session, chart);

  // A seek in the middle of a count-in starts a new one. The beats of the old one that were
  // announced stay announced; the rest of them never are.
  const restless = createSession(chart, { mode: 'tempo' });
  restless.start(10);
  expectBeats(restless.tick(10.6), [[1, 10.15], [2, 10.65]]);
  restless.seek(2, 10.7);
  const counted = restless.tick(12);
  expectBeats(counted, [[1, 10.85], [2, 11.35], [3, 11.85]], 'to the third beat of the bar: a bar and two');
  assert.deepEqual(counted.map((beat) => [beat.step, beat.of]), Array(3).fill([2, 6]));
});

test('setLoop takes the steps in either order, clamps them, and takes anything else as no loop', () => {
  const session = createSession(evenChart(10));
  const loopOf = (loop) => {
    session.setLoop(loop);
    return session.state.loop;
  };
  assert.deepEqual(loopOf({ from: 2, to: 6 }), { from: 2, to: 6 });
  assert.deepEqual(loopOf({ from: 6, to: 2 }), { from: 2, to: 6 });
  assert.deepEqual(loopOf({ from: -4, to: 99 }), { from: 0, to: 9 });
  assert.deepEqual(loopOf({ from: 2.9, to: 4.2 }), { from: 2, to: 4 });
  assert.deepEqual(loopOf({ from: 3, to: Infinity }), { from: 3, to: 9 });
  assert.deepEqual(loopOf({ from: 5, to: 5 }), { from: 5, to: 5 });
  for (const none of [null, undefined, {}, { from: 1 }, { from: 'a', to: 2 }, { from: NaN, to: 3 }, 5, 'x', [1, 2]]) {
    assert.equal(loopOf(none), null, JSON.stringify(none));
  }
  const mine = { from: 1, to: 3 };
  const kept = loopOf(mine);
  mine.to = 8;
  assert.deepEqual(session.state.loop, { from: 1, to: 3 }, 'the loop is copied');
  assert.notEqual(kept, mine);
  const backwards = createSession(evenChart(10), { loop: { from: 8, to: 3 } });
  assert.deepEqual(backwards.state.loop, { from: 3, to: 8 }, 'the option is read the same way');
});

test('setLoop moves play to the start of a loop it is outside of, and leaves it alone inside', () => {
  const chart = evenChart(10);
  const session = createSession(chart);
  session.start(0);
  for (const step of [0, 1, 2, 3]) session.handle(match(step), 1);
  session.setLoop({ from: 2, to: 6 });
  assert.equal(session.state.position, 4, 'inside');
  assert.equal(session.state.stats.hits, 4, 'nothing is cleared when play does not move');
  assert.equal(session.state.stats.streak, 4);
  session.setLoop({ from: 6, to: 8 });
  assert.equal(session.state.position, 6, 'before it');
  assert.equal(session.state.songTime, 6);
  assert.equal(session.state.stats.streak, 0);
  session.setLoop({ from: 1, to: 2 });
  assert.equal(session.state.position, 1, 'after it');
  assert.deepEqual(session.state.results.map((result) => result.status), ['hit', ...Array(9).fill('pending')]);
  assert.deepEqual([session.target().id, ...session.target().then.map((next) => next.id)], [1, 2, 1, 2, 1, 2, 1, 2, 1]);
  checkState(session, chart);
});

test('a loop set while playing comes round, and a loop taken away lets play run to the end', () => {
  const chart = evenChart(5);
  const session = createSession(chart);
  session.start(0);
  session.handle(match(0), 1);
  session.setLoop({ from: 1, to: 2 });
  assert.deepEqual(types([1, 2].flatMap((step) => session.handle(match(step), 2))), ['advance', 'advance', 'loop']);
  assert.equal(session.state.position, 1);
  session.handle(match(1), 3);
  session.setLoop(null);
  assert.equal(session.state.position, 2);
  assert.deepEqual(session.target().then.map((next) => next.id), [3, 4]);
  assert.deepEqual(types([2, 3, 4].flatMap((step) => session.handle(match(step), 4))), ['advance', 'advance', 'advance', 'done']);
  checkState(session, chart);
});

test('play along: a loop that moves play counts in from the latest time the session was given', () => {
  const chart = evenChart(8, 0.5);
  const session = createSession(chart, { mode: 'tempo', latency: 0.08 });
  session.start(100);
  session.tick(103);
  session.setLoop({ from: 5, to: 6 });
  assert.equal(session.state.position, 5);
  // Step 5 is on the second beat of its bar: five beats are counted in.
  near(session.state.songTime, 2.5 - 2.5 - NOTICE, 'song time');
  const beats = session.tick(103);
  expectBeats(beats, [[1, 103.15]]);
  assert.deepEqual([beats[0].step, beats[0].of], [5, 5]);
  const [event] = others(session.handle(match(5), 103.15 + 2.5 + 0.08));
  near(event.offset, 0, 'offset');
  checkState(session, chart);
});

test('setLoop leaves a finished session finished; a seek then lands inside the loop', () => {
  const chart = evenChart(4);
  const session = createSession(chart);
  session.start(0);
  for (const step of [0, 1, 2, 3]) session.handle(match(step), 1);
  session.setLoop({ from: 1, to: 2 });
  assert.equal(session.state.done, true);
  assert.equal(session.state.position, 4);
  assert.equal(session.target(), null);
  session.seek(0, 2);
  assert.equal(session.state.done, false);
  assert.equal(session.state.position, 1);
  checkState(session, chart);
});

// -------------------------------------------------------- unclear strikes

test('an unclear strike is a try at the step, and costs nothing', () => {
  const chart = evenChart(5);
  const session = createSession(chart);
  const { stats } = session.state;
  session.start(0);
  session.handle(match(0), 1);
  session.handle(match(1), 2);
  assert.deepEqual(session.handle(unclear(2, [64, 30, 30]), 3), [{ type: 'unclear', step: 2, notes: [30, 64], tries: 1 }]);
  assert.deepEqual(session.state.results[2], { status: 'pending', offset: null, wrong: 0, unclear: 1 });
  const untouched = { hits: 2, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0, streak: 2, bestStreak: 2, accuracy: 1 };
  assert.deepEqual(stats, untouched, 'the streak goes on and the accuracy stands');
  assert.deepEqual(session.handle(unclear(2), 4), [{ type: 'unclear', step: 2, notes: [], tries: 2 }], 'the keys may be unknown');
  const unnamed = session.handle({ type: 'unclear' }, 5);
  assert.deepEqual(unnamed, [{ type: 'unclear', step: 2, notes: [], tries: 3 }], 'one that names no step is taken for the current one');
  // Nobody asked for play to move on by itself: it stays, however many there are.
  for (let tries = 4; tries <= 40; tries++) assert.equal(session.handle(unclear(2), 2 + tries)[0].tries, tries);
  assert.equal(session.state.position, 2);
  assert.equal(session.target().id, 2);
  assert.deepEqual(stats, untouched);
  assert.deepEqual(session.handle(match(2), 43), [hitEvent(2)]);
  assert.deepEqual(session.state.results[2], { status: 'hit', offset: null, wrong: 0, unclear: 40 }, 'the count stays with the step');
  assert.deepEqual([stats.hits, stats.streak, stats.accuracy], [3, 3, 1]);
  assert.equal(session.state.results[3].unclear, 0, 'and the next step starts with none');
  checkState(session, chart);
});

// An unclear strike that was no try, as a session passes it on.
const noTry = (step, tries, notes = []) => ({ type: 'unclear', step, notes, tries, counted: false });

test('an unclear strike that was hardly the step is passed on, but it is no try and moves nothing on', () => {
  const chart = evenChart(8);
  const session = createSession(chart, { autoAdvance: 2 });
  session.start(0);
  const heard = (step, now, confidence, notes) => session.handle(unclear(step, notes, { confidence }), now);
  assert.deepEqual(heard(0, 1, 0.05, [64]), [noTry(0, 0, [64])], 'one chance in twenty');
  assert.deepEqual(session.state.results[0], { status: 'pending', offset: null, wrong: 0, unclear: 0 });
  assert.deepEqual(heard(0, 2, 0.0999), [noTry(0, 0)]);
  assert.deepEqual(heard(0, 3, 0), [noTry(0, 0)]);
  assert.deepEqual(heard(0, 4, 0.1), [{ type: 'unclear', step: 0, notes: [], tries: 1 }], 'one in ten is enough');
  // However many there are, play stays, and what was counted stands.
  for (let i = 0; i < 20; i++) assert.deepEqual(heard(0, 5 + i, 0.07), [noTry(0, 1)]);
  assert.equal(session.state.position, 0);
  assert.deepEqual(heard(0, 30, 0.3), [{ type: 'unclear', step: 0, notes: [], tries: 2 }, unconfirmedEvent(0)]);
  // A source that names no chance, or none that is a number, is taken at its word.
  for (const none of [undefined, null, NaN, 'x', '0.01']) {
    assert.deepEqual(heard(session.state.position, 31, none)[0].tries, 1, `confidence ${String(none)}`);
    session.skip(31);
  }
  assert.deepEqual(statuses(session), ['unconfirmed', ...Array(5).fill('skipped'), 'pending', 'pending']);
  checkState(session, chart);

  // In play-along, where nothing waits for tries, they are counted by the same rule.
  const timed = playAlong(evenChart(3, 1));
  assert.deepEqual(timed.handle(unclear(0, [60], { confidence: 0.02 }), 100.05), [noTry(0, 0, [60])]);
  assert.deepEqual(timed.handle(unclear(0, [60], { confidence: 0.5 }), 100.06), [{ type: 'unclear', step: 0, notes: [60], tries: 1 }]);
});

test('unclear strikes less than 0.4 s apart are one try at the step', () => {
  const chart = evenChart(8);
  const session = createSession(chart, { autoAdvance: 3 });
  session.start(0);
  // What a source makes of one strike and the noises after it: events every 0.2 s are not three tries.
  assert.deepEqual(session.handle(unclear(0), 1), [{ type: 'unclear', step: 0, notes: [], tries: 1 }]);
  assert.deepEqual(session.handle(unclear(0), 1.2), [noTry(0, 1)]);
  assert.deepEqual(session.handle(unclear(0), 1.399), [noTry(0, 1)], 'counted from the last try, not from the last one heard');
  assert.deepEqual(session.handle(unclear(0), 1.4), [{ type: 'unclear', step: 0, notes: [], tries: 2 }], '0.4 s is long enough');
  assert.deepEqual(session.handle(unclear(0), 1.7), [noTry(0, 2)]);
  assert.equal(session.state.position, 0);
  assert.deepEqual(session.handle(unclear(0), 1.8), [{ type: 'unclear', step: 0, notes: [], tries: 3 }, unconfirmedEvent(0)]);
  // A step has its own tries from the moment it is waited for.
  assert.deepEqual(session.handle(unclear(1), 1.81), [{ type: 'unclear', step: 1, notes: [], tries: 1 }]);
  // One that is hardly a try does not keep the next from being one.
  assert.deepEqual(session.handle(unclear(1, [], { confidence: 0.01 }), 2.2), [noTry(1, 1)]);
  assert.deepEqual(session.handle(unclear(1), 2.3)[0].tries, 2);
  checkState(session, chart);

  // It is when they were made that counts, not when they were reported.
  const slow = createSession(chart);
  slow.start(0);
  const made = (onset, reported) => slow.handle(unclear(0, [], { time: reported, onsetTime: onset }), reported)[0];
  assert.equal(made(1, 1.6).tries, 1);
  assert.deepEqual(made(1.3, 1.7), noTry(0, 1), 'made 0.3 s after the first, though the second report follows at once');
  assert.deepEqual(made(1.38, 2.1), noTry(0, 1), 'reported half a second after the first, but made too soon after it');
  assert.equal(made(1.41, 2.2).tries, 2);
  assert.deepEqual(made(1.2, 2.2), noTry(0, 2), 'one made before the last try is none');

  // A step played again has its tries before it once more: after a seek to it, and when its loop comes round.
  const again = createSession(chart, { loop: { from: 2, to: 2 }, autoAdvance: 2 });
  again.start(0);
  assert.equal(again.handle(unclear(2), 1)[0].tries, 1);
  again.seek(2, 1.1);
  assert.deepEqual(again.handle(unclear(2), 1.2), [{ type: 'unclear', step: 2, notes: [], tries: 1 }]);
  assert.deepEqual(types(again.handle(unclear(2), 1.6)), ['unclear', 'advance', 'loop']);
  assert.deepEqual(again.handle(unclear(2), 1.7), [{ type: 'unclear', step: 2, notes: [], tries: 1 }]);
  // A pause leaves them as they are.
  again.pause(1.75);
  again.resume(1.8);
  assert.deepEqual(again.handle(unclear(2), 1.9), [noTry(2, 1)]);
});

test('countsAsTry: the rule the sound check goes by as well', () => {
  assert.equal(countsAsTry({ type: 'unclear' }, 0.4), true);
  assert.equal(countsAsTry({ type: 'unclear' }, 0.399), false);
  assert.equal(countsAsTry({ type: 'unclear' }, Infinity), true, 'the first of all');
  assert.equal(countsAsTry({ type: 'unclear', confidence: 0.1 }, 1), true);
  assert.equal(countsAsTry({ type: 'unclear', confidence: 0.09 }, 1), false);
  assert.equal(countsAsTry({ type: 'wrong', confidence: 0.01 }, 1), true, 'a wrong strike is one whatever goes with it');
  assert.equal(countsAsTry({ type: 'progress' }, 1), true);
  assert.equal(countsAsTry({ type: 'progress', confidence: 0 }, 1), false, 'the page has heard that it was none');
  assert.equal(countsAsTry({ type: 'wrong' }, 0.3), false);
  assert.equal(countsAsTry({ type: 'unclear' }, -2), false);
  assert.equal(countsAsTry({ type: 'unclear' }, NaN), false);
});

test('a strike that may have been the player going on costs nothing, unless the step is struck after all', () => {
  const chart = evenChart(14);
  const session = createSession(chart);
  const { results, stats } = session.state;
  const perhaps = (step, key) => ({ ...wrong(step, [key]), counted: false });
  const wrongEvent = (step, key) => ({ type: 'wrong', step, notes: [key] });
  session.start(0);
  session.handle(match(0), 1);
  const before = JSON.stringify(session.state);
  assert.deepEqual(session.handle(perhaps(1, 62), 2), [{ ...wrongEvent(1, 62), counted: false }]);
  assert.deepEqual(session.handle(perhaps(2, 62), 2), [], 'judged against another step');
  assert.deepEqual(session.handle(perhaps(1, 63), 2), [{ ...wrongEvent(1, 63), counted: false }]);
  assert.equal(JSON.stringify(session.state), before, 'nothing is counted, and the streak goes on');
  // The step is struck: the player had not gone on. However many keys there were, they are one slip.
  assert.deepEqual(session.handle(match(1), 3), [wrongEvent(1, 63), hitEvent(1)]);
  assert.deepEqual([results[1].wrong, stats.wrong, stats.streak, stats.bestStreak, stats.accuracy], [1, 1, 1, 1, 2 / 3]);
  // A key beyond doubt is counted at once, and the other beside it.
  session.handle(perhaps(2, 63), 4);
  assert.deepEqual(session.handle({ ...wrong(2, [40]), counted: true }, 4), [wrongEvent(2, 40)]);
  assert.deepEqual(session.handle(match(2), 4), [wrongEvent(2, 63), hitEvent(2)]);
  assert.equal(results[2].wrong, 2);
  assert.deepEqual(session.handle(match(3), 4), [hitEvent(3)], 'it is over with the step');
  // The player had gone on, or says that the step was played, or play is moved: nothing comes of it.
  session.handle(perhaps(4, 65), 5);
  assert.deepEqual(session.handle(match(6, { skipped: [4, 5] }), 5), [unconfirmedEvent(4), unconfirmedEvent(5), hitEvent(6)]);
  session.handle(perhaps(7, 68), 6);
  assert.deepEqual(session.pass(6), [unconfirmedEvent(7)]);
  session.handle(perhaps(8, 69), 7);
  session.seek(8, 7);
  assert.deepEqual(session.handle(match(8), 7), [hitEvent(8)]);
  // A pause leaves it as it stands.
  session.handle(perhaps(9, 70), 8);
  session.pause(8);
  session.resume(9);
  assert.deepEqual(session.handle(match(9), 9), [wrongEvent(9, 70), hitEvent(9)]);
  // Struck on the way to the step matched is struck as well.
  session.handle(perhaps(10, 71), 10);
  assert.deepEqual(session.handle(match(12), 10), [wrongEvent(10, 71), hitEvent(10), hitEvent(11), hitEvent(12)]);
  assert.deepEqual(results.map((result) => result.wrong), [0, 1, 2, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0]);
  checkState(session, chart);
});

test('an unclear strike judged against another step is ignored, like a wrong one', () => {
  const chart = evenChart(6);
  const session = createSession(chart, { autoAdvance: 2 });
  session.start(0);
  session.handle(match(0), 1);
  for (const id of [0, 2, 5, 99, -1, 1.5, '1', NaN, {}, [1]]) {
    assert.deepEqual(session.handle(unclear(id), 2), [], `unclear for ${JSON.stringify(id)}`);
  }
  assert.equal(session.state.results[1].unclear, 0);
  assert.equal(session.state.position, 1);
  assert.deepEqual(types(session.handle(unclear(1), 3)), ['unclear']);
  assert.deepEqual(types(session.handle(unclear(null), 4)), ['unclear', 'advance'], 'null names no step: the current one is meant');
  checkState(session, chart);
});

test('play along: an unclear strike is counted, and the clock still gives the step up', () => {
  const chart = evenChart(5, 1);
  const session = playAlong(chart, { autoAdvance: 1 });
  assert.deepEqual(session.handle(unclear(0, [60]), 100), [{ type: 'unclear', step: 0, notes: [60], tries: 1 }]);
  assert.deepEqual(session.handle(unclear(0), 100.4), [{ type: 'unclear', step: 0, notes: [], tries: 2 }]);
  assert.equal(session.state.position, 0, 'play-along never moves on for unclear strikes: the clock does that');
  near(session.state.songTime, 0.4, 'song time');
  assert.deepEqual(session.tick(100.45), [{ type: 'miss', step: 0 }]);
  assert.deepEqual(session.state.results[0], { status: 'miss', offset: null, wrong: 0, unclear: 2 }, 'what was heard stays on the books');
  assert.deepEqual(session.handle(unclear(0), 100.5), [], 'one that comes for the step given up is stale');

  // A step struck after an unclear strike is timed as ever.
  session.handle(unclear(1), 100.9);
  const [event] = session.handle(match(1), 101.08);
  assert.equal(event.status, 'hit');
  near(event.offset, 0, 'offset');
  assert.deepEqual(session.state.results[1], { status: 'hit', offset: event.offset, wrong: 0, unclear: 1 });
  assert.equal(session.state.stats.streak, 1, 'and it did not end the streak');

  // An unclear strike is not taken for a step coming late, whatever keys the source guesses at:
  // a guess measures no delay, and the step can still come late by a strike the source is sure of.
  assert.deepEqual(session.tick(102.45), [{ type: 'miss', step: 2 }]);
  assert.deepEqual(session.handle(unclear(3, [62]), 102.5), [{ type: 'unclear', step: 3, notes: [62], tries: 1 }]);
  assert.deepEqual(session.handle(wrong(3, [62]), 102.5), [], 'the step given up, coming late');
  assert.equal(session.state.stats.wrong, 0);
  assert.equal(session.state.latency, 0.08);
  checkState(session, chart);

  // Before start there is no step an unclear strike could count for.
  const idle = createSession(chart, { mode: 'tempo' });
  assert.deepEqual(idle.handle(unclear(0), 1), []);
  assert.equal(idle.state.results[0].unclear, 0);
});

// ---------------------------------------- moving on without confirmation

test('wait mode: the unclear strike that makes as many as asked for leaves the step unconfirmed and moves on', () => {
  const chart = evenChart(5);
  const session = createSession(chart, { autoAdvance: 3 });
  const { stats } = session.state;
  assert.equal(session.state.autoAdvance, 3);
  session.start(0);
  session.handle(match(0), 1);
  assert.deepEqual(session.handle(unclear(1), 2), [{ type: 'unclear', step: 1, notes: [], tries: 1 }]);
  assert.deepEqual(session.handle(unclear(1, [61]), 3), [{ type: 'unclear', step: 1, notes: [61], tries: 2 }]);
  assert.equal(session.state.position, 1, 'two are not three');
  assert.equal(session.target().id, 1);
  assert.deepEqual(session.handle(unclear(1), 4), [{ type: 'unclear', step: 1, notes: [], tries: 3 }, unconfirmedEvent(1)]);
  assert.deepEqual(session.state.results[1], { status: 'unconfirmed', offset: null, wrong: 0, unclear: 3 });
  assert.equal(session.state.position, 2);
  assert.equal(session.state.songTime, 2, 'the song stands at the step play moved on to');
  assert.equal(session.target().id, 2, 'which the source is to be told to listen for');
  assert.deepEqual(stats, {
    hits: 1, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 1, wrong: 0, streak: 0, bestStreak: 1, accuracy: 0.5,
  });

  // Every step has a count of its own, and a step that is struck in the end is a hit like any other.
  assert.deepEqual(session.handle(unclear(2), 5), [{ type: 'unclear', step: 2, notes: [], tries: 1 }]);
  session.handle(unclear(2), 6);
  assert.deepEqual(session.handle(match(2), 7), [hitEvent(2)]);
  assert.deepEqual(session.state.results[2], { status: 'hit', offset: null, wrong: 0, unclear: 2 });
  assert.deepEqual(session.handle(unclear(3), 8), [{ type: 'unclear', step: 3, notes: [], tries: 1 }], 'a new step, a new count');
  checkState(session, chart);
});

// Some keys of a chord heard: those that count now, and the rest.
const progress = (id, have, missing, more) => ({ type: 'progress', id, have, missing, ...more });
// A try, as a session passes it on.
const aTry = (step, tries, notes = []) => ({ type: 'unclear', step, notes, tries });
const chords = (count) => makeChart(Array.from({ length: count }, (_, i) => [i, [60 + i, 64 + i, 67 + i]]));

test('wait mode: a strike that brings nothing new of its chord is a try, and as many as asked for move play on', () => {
  const chart = chords(4);
  const session = createSession(chart, { autoAdvance: 3 });
  session.start(0);
  assert.deepEqual(session.handle(progress(0, [60, 64], [67]), 1), [], 'the first keys of it: the chord is being found');
  assert.deepEqual(session.state.results[0], { status: 'pending', offset: null, wrong: 0, unclear: 0 });
  assert.deepEqual(session.handle(progress(0, [64, 60], [67]), 2), [aTry(0, 1, [60, 64])], 'the same keys once more');
  assert.deepEqual(session.handle(progress(0, [64], [60, 67]), 3), [aTry(0, 2, [64])], 'fewer of them');
  assert.equal(session.state.position, 0, 'two are not three');
  assert.deepEqual(session.handle(progress(0, [60, 64], [67]), 4), [aTry(0, 3, [60, 64]), unconfirmedEvent(0)]);
  assert.deepEqual(session.state.results[0], { status: 'unconfirmed', offset: null, wrong: 0, unclear: 3 });
  assert.deepEqual([session.state.stats.wrong, session.state.stats.unconfirmed], [0, 1], 'and nobody has struck anything wrong');
  // The next step begins with nothing heard, also where it asks for the same keys.
  assert.deepEqual(session.handle(progress(1, [61], [65, 68]), 5), []);
  assert.deepEqual(session.handle(progress(1, [], [61, 65, 68]), 6), [aTry(1, 1)], 'no key of it at all, all the same');
  checkState(session, chart);

  // Where play is never to move on by itself the tries are counted, and it stays.
  const never = createSession(chart);
  never.start(0);
  never.handle(progress(0, [60], [64, 67]), 1);
  for (let tries = 1; tries <= 20; tries++) assert.deepEqual(never.handle(progress(0, [60], [64, 67]), 1 + tries), [aTry(0, tries, [60])]);
  assert.equal(never.state.position, 0);
  checkState(never, chart);
});

test('wait mode: a chord found key by key takes no try, whatever fades meanwhile', () => {
  const chart = chords(3);
  const session = createSession(chart, { autoAdvance: 1 });
  session.start(0);
  assert.deepEqual(session.handle(progress(0, [67], [60, 64]), 1), []);
  assert.deepEqual(session.handle(progress(0, [64], [60, 67]), 9), [], 'the first key has faded, and this one is new');
  assert.deepEqual(session.handle(match(0), 12), [hitEvent(0)]);
  session.handle(progress(1, [61], [65, 68]), 13);
  session.handle(progress(1, [65], [61, 68]), 15);
  assert.deepEqual(session.handle(progress(1, [61], [65, 68]), 17), [aTry(1, 1, [61]), unconfirmedEvent(1)], 'one it has had is not new');
  checkState(session, chart);
});

test('wait mode: a chord heard whole that the source does not call the step is a try at once', () => {
  const chart = chords(3);
  const session = createSession(chart, { autoAdvance: 2 });
  session.start(0);
  assert.deepEqual(session.handle(progress(0, [60, 64, 67], []), 1), [aTry(0, 1, [60, 64, 67])]);
  assert.deepEqual(session.handle(progress(0, [60, 64, 67], []), 2), [aTry(0, 2, [60, 64, 67]), unconfirmedEvent(0)]);
  checkState(session, chart);
});

test('wait mode: tries of a chord are counted by one rule, whichever way the source tells of them', () => {
  const chart = chords(4);
  const session = createSession(chart, { autoAdvance: 4 });
  session.start(0);
  assert.deepEqual(session.handle(unclear(0, [60, 64, 40], { confidence: 0.3 }), 1), [aTry(0, 1, [40, 60, 64])]);
  const once = session.handle(progress(0, [60, 64], [67]), 2);
  assert.deepEqual(once, [aTry(0, 2, [60, 64])], 'keys an unclear strike has brought are not new');
  assert.deepEqual(session.handle(progress(0, [60, 64], [67]), 2.3), [noTry(0, 2, [60, 64])], 'nobody tries again so soon');
  assert.deepEqual(session.handle(unclear(0, [60]), 2.39), [noTry(0, 2, [60])]);
  // By when the strikes were made, where the source says it.
  assert.deepEqual(session.handle(progress(0, [60], [64, 67], { time: 2.7, onsetTime: 2.35 }), 2.7), [noTry(0, 2, [60])]);
  assert.deepEqual(session.handle(progress(0, [60], [64, 67], { time: 2.7, onsetTime: 2.4 }), 2.7), [aTry(0, 3, [60])]);
  assert.deepEqual(types(session.handle(unclear(0, [60]), 3.2)), ['unclear', 'advance']);
  checkState(session, chart);
});

test('wait mode: tries that may have been the noise of the room count together only when they come close together', () => {
  const chart = evenChart(4);
  const faint = (step, at) => unclear(step, [], { time: at, onsetTime: at, faint: true });
  const clear = (step, at) => unclear(step, [], { time: at, onsetTime: at });
  const tries = (session, events) => events.map(([make, at]) => session.handle(make(session.state.position, at), at)[0].tries);

  // Somebody who plays strikes again within seconds: three within 15 s are as good as any three.
  const player = createSession(chart, { autoAdvance: 3 });
  player.start(0);
  assert.deepEqual(tries(player, [[faint, 1], [faint, 8]]), [1, 2]);
  assert.deepEqual(player.handle(faint(0, 16), 16), [aTry(0, 3), unconfirmedEvent(0)]);
  assert.deepEqual(tries(player, [[faint, 17]]), [1], 'the next step has a count of its own');
  checkState(player, chart);

  // Talk makes one now and then. However long it goes on, no three of them come together.
  const nobody = createSession(chart, { autoAdvance: 3 });
  nobody.start(0);
  const talk = Array.from({ length: 40 }, (_, i) => [faint, 1 + 7.6 * i]);
  assert.deepEqual(tries(nobody, talk), [1, ...Array(39).fill(2)]);
  assert.equal(nobody.state.position, 0);
  // The one that comes at last soon enough makes them three, whichever kind it is.
  const last = talk[39][1];
  assert.deepEqual(types(nobody.handle(clear(0, last + 7), last + 7)), ['unclear', 'advance']);
  checkState(nobody, chart);
});

test('wait mode: tries that were strikes stand for good, and those of the room are no more than those around them', () => {
  const chart = evenChart(4);
  const faint = (at) => unclear(0, [], { time: at, onsetTime: at, faint: true });
  const clear = (at) => unclear(0, [], { time: at, onsetTime: at });
  const tries = (session, events) => events.map((event) => session.handle(event, event.time)[0].tries);
  const session = createSession(chart, { autoAdvance: 3 });
  session.start(0);
  assert.deepEqual(tries(session, [clear(1), faint(30), faint(40)]), [1, 1, 2], 'a strike of long ago does not make two into three');
  assert.deepEqual(tries(session, [clear(100), faint(104), faint(130)]), [2, 2, 2], 'nor do two of them make one into three');
  assert.deepEqual(session.handle(clear(300), 300), [aTry(0, 3), unconfirmedEvent(0)], 'three strikes are three, whenever they come');
  assert.equal(session.state.results[0].unclear, 3);
  checkState(session, chart);

  // The time grows with the number of tries: 5 s for each.
  const five = createSession(chart, { autoAdvance: 5 });
  five.start(0);
  assert.deepEqual(tries(five, [1, 7, 13, 19].map(faint)), [1, 2, 3, 4]);
  assert.deepEqual(tries(five, [faint(27)]), [4], 'the first was made 26 s ago');
  assert.deepEqual(types(five.handle(faint(30), 30)), ['unclear', 'advance']);
  const one = createSession(chart, { autoAdvance: 1 });
  one.start(0);
  assert.deepEqual(types(one.handle(faint(1), 1)), ['unclear', 'advance'], 'one try is one try');
  // Where play is never to move on by itself they are only counted.
  const never = createSession(chart);
  never.start(0);
  assert.deepEqual(tries(never, [1, 50, 100, 150].map(faint)), [1, 2, 3, 4]);

  // A chord struck again without its missing key is one of them like any other, and a step tried afresh starts afresh.
  const chord = createSession(chords(2), { autoAdvance: 3 });
  const again = (at) => progress(0, [60], [64, 67], { time: at, onsetTime: at, faint: true });
  chord.start(0);
  chord.handle(again(1), 1);
  assert.deepEqual(tries(chord, [again(2), again(10), again(18)]), [1, 2, 2]);
  chord.seek(0, 19);
  chord.handle(again(20), 20);
  assert.deepEqual(tries(chord, [again(21), again(22)]), [1, 2]);
  checkState(chord, chords(2));
});

test('wait mode: a chord is found from its beginning after a seek and after a pause, and its tries stand after the pause', () => {
  const chart = chords(4);
  const session = createSession(chart, { autoAdvance: 3 });
  session.start(0);
  session.handle(progress(0, [60, 64], [67]), 1);
  assert.deepEqual(session.handle(progress(0, [60, 64], [67]), 2), [aTry(0, 1, [60, 64])]);
  session.pause(3);
  assert.deepEqual(session.handle(progress(0, [60, 64], [67]), 4), [], 'paused: nothing counts');
  session.resume(5);
  assert.deepEqual(session.handle(progress(0, [60, 64], [67]), 6), [], 'the source has begun the chord again, and so has the player');
  assert.deepEqual(session.handle(progress(0, [60, 64], [67]), 7), [aTry(0, 2, [60, 64])]);
  session.seek(0, 8);
  assert.deepEqual(session.handle(progress(0, [60, 64], [67]), 9), []);
  assert.deepEqual(session.handle(progress(0, [60, 64], [67]), 10), [aTry(0, 1, [60, 64])]);
  // One about a step play has left, or is not on yet, says nothing about this one.
  assert.deepEqual(session.handle(progress(1, [61], [65, 68]), 11), []);
  assert.deepEqual(session.handle(progress(1, [61], [65, 68]), 12), []);
  assert.equal(session.state.results[0].unclear, 1);
  checkState(session, chart);
});

test('play along: what is heard of a chord is no try, for the clock moves play on', () => {
  const chart = chords(3);
  const session = playAlong(chart, { autoAdvance: 1 });
  for (const at of [100, 100.05, 100.1]) assert.deepEqual(session.handle(progress(0, [60], [64, 67]), at), []);
  assert.deepEqual(session.handle(progress(0, [60, 64, 67], []), 100.12), []);
  assert.equal(session.state.results[0].unclear, 0);
  checkState(session, chart);
});

test('wait mode: with exact keys a chord is found by as many strikes as it takes, and none of them is a try', () => {
  const chart = chords(2);
  const session = createSession(chart, { autoAdvance: 1 });
  const matcher = createNoteMatcher();
  session.start(0);
  matcher.setTarget(session.target());
  const heard = [];
  const strike = (midi, at) => {
    const said = [...matcher.noteOn(midi, at), ...matcher.noteOff(midi, at + 0.1)];
    for (const event of said) heard.push(event.type, ...session.handle(event, at));
  };
  // One finger that strikes every key of the chord twice before it goes on to the next.
  [60, 60, 64, 60, 64, 64].forEach((midi, i) => strike(midi, 1 + i));
  assert.deepEqual(heard, ['progress', 'progress'], 'the matcher speaks of a key when it is new, and the session has nothing to say to it');
  strike(67, 9);
  assert.deepEqual(heard.slice(2), ['match', hitEvent(0)]);
  assert.equal(session.state.results[0].unclear, 0);
});

// The step before, struck once more.
const repeatOf = (step, notes, status = 'hit') => ({ type: 'repeat', step, status, notes });
// Three chords and a key, of which the first two and the last two have keys in common.
const neighbours = () => makeChart([[0, [60, 64, 67]], [1, [60, 65, 69]], [2, [62]], [3, [62, 64]], [4, [67]]]);
// A session at step 1, step 0 having been found key by key, the last one at 3.
function foundFirst(options) {
  const chart = neighbours();
  const session = createSession(chart, options);
  session.start(0);
  session.handle(progress(0, [60], [64, 67]), 1);
  session.handle(progress(0, [60, 64], [67]), 2);
  assert.deepEqual(session.handle(match(0), 3), [hitEvent(0)], 'taken with the last key found');
  return { chart, session };
}

test('wait mode: a chord found key by key and then struck whole is no try at the step after it, and no mistake', () => {
  const { chart, session } = foundFirst({ autoAdvance: 1 });
  // Whatever the source makes of it, it names keys of the chord that is done: all of them or some.
  assert.deepEqual(session.handle(unclear(1, [67, 60, 64], { confidence: 0.6 }), 4), [repeatOf(0, [60, 64, 67])]);
  assert.deepEqual(session.handle(unclear(1, [64], { confidence: 0.02 }), 5), [repeatOf(0, [64])]);
  assert.deepEqual(session.handle(wrong(1, [67]), 6.5), [repeatOf(0, [67])], '3.5 s after it was taken');
  assert.deepEqual(session.handle({ ...wrong(1, [64]), counted: false }, 6.5), [repeatOf(0, [64])]);
  assert.deepEqual(session.state.results[1], { status: 'pending', offset: null, wrong: 0, unclear: 0 });
  assert.deepEqual([session.state.position, session.state.stats.wrong, session.state.stats.streak], [1, 0, 1]);
  // After that it is what it is.
  assert.deepEqual(session.handle(wrong(1, [67]), 6.6), [{ type: 'wrong', step: 1, notes: [67] }]);
  assert.deepEqual(session.handle(unclear(1, [67]), 7), [aTry(1, 1, [67]), unconfirmedEvent(1)]);
  checkState(session, chart);
  // It goes by when the strike was made, not by when the source told of it; and by the step before, however that one ended.
  const made = (onsetTime, now) => session.handle(unclear(2, [65], { time: now, onsetTime }), now);
  assert.deepEqual(made(10.45, 10.8), [repeatOf(1, [65], 'unconfirmed')]);
  assert.deepEqual(made(10.55, 10.9), [aTry(2, 1, [65]), unconfirmedEvent(2)]);
  checkState(session, chart);
});

test('wait mode: what may be the step that is asked for is never taken for the one before it', () => {
  const fresh = () => foundFirst({ autoAdvance: 0 }).session;
  const tries = (session, notes, now = 4) => session.handle(unclear(1, notes), now);
  assert.deepEqual(tries(fresh(), [60]), [aTry(1, 1, [60])], 'both have that key');
  assert.deepEqual(tries(fresh(), [60, 64, 69]), [aTry(1, 1, [60, 64, 69])], 'one of the keys is of this step alone');
  assert.deepEqual(tries(fresh(), [64, 66]), [aTry(1, 1, [64, 66])], 'one is of neither');
  assert.deepEqual(tries(fresh(), []), [aTry(1, 1)], 'no key is named');
  assert.deepEqual(fresh().handle(wrong(1, [66]), 4), [{ type: 'wrong', step: 1, notes: [66] }]);
  // A key that only this step has says that the player is there: what follows is a slip at it, or a try.
  const there = fresh();
  assert.deepEqual(there.handle(progress(1, [60, 65], [69]), 4), []);
  assert.deepEqual(there.handle(wrong(1, [67]), 5), [{ type: 'wrong', step: 1, notes: [67] }]);
  assert.deepEqual(there.handle(unclear(1, [60, 64]), 6), [aTry(1, 1, [60, 64])]);
  // And a key they share says nothing of the kind.
  const shared = fresh();
  assert.deepEqual(shared.handle(progress(1, [60], [65, 69]), 4), []);
  assert.deepEqual(shared.handle(unclear(1, [60, 64, 67]), 5), [repeatOf(0, [60, 64, 67])]);
});

test('wait mode: a wrong key of a step that one strike completed is a slip at the next one', () => {
  const chart = neighbours();
  const session = createSession(chart);
  session.start(0);
  // The keys of a chord never land at one instant, and the source may tell of them one by one.
  session.handle(progress(0, [60], [64, 67]), 1);
  session.handle(progress(0, [60, 64], [67]), 1.05);
  session.handle(match(0), 1.1);
  assert.deepEqual(session.handle(wrong(1, [64]), 2), [{ type: 'wrong', step: 1, notes: [64] }], 'it lies beside a key of this step');
  const whole = session.handle(unclear(1, [60, 64, 67]), 3);
  assert.deepEqual(whole, [repeatOf(0, [60, 64, 67])], 'a whole chord that is unclear is the one before');
  session.handle(match(1), 4);
  session.handle(match(2), 5);
  // It goes by when the chord was struck, not by when the source told that it was the one.
  const late = createSession(neighbours());
  late.start(0);
  late.handle(progress(0, [60], [64, 67]), 1);
  late.handle(match(0, { time: 1.6, onsetTime: 1.1 }), 1.6);
  assert.deepEqual(late.handle(wrong(1, [64]), 2), [{ type: 'wrong', step: 1, notes: [64] }]);
  // After a single key: somebody who strikes that once more is told what is asked for now. It is no try, all the same.
  assert.deepEqual(session.handle(wrong(3, [62 + 12]), 5.5), [{ type: 'wrong', step: 3, notes: [74] }]);
  session.skip(6);
  assert.deepEqual(session.handle(unclear(4, [62, 64]), 7), [repeatOf(3, [62, 64], 'skipped')]);
  checkState(session, chart);

  const single = createSession(makeChart([[0, [62]], [1, [65]]]));
  single.start(0);
  single.handle(unclear(0, [62]), 1);
  single.handle(match(0), 2);
  assert.deepEqual(single.handle(unclear(1, [62]), 3), [repeatOf(0, [62])]);
  assert.deepEqual(single.handle(wrong(1, [62]), 4), [{ type: 'wrong', step: 1, notes: [62] }], 'one key is found by one strike');
});

test('wait mode: after play was moved or paused there is no step before; when a loop comes round there is', () => {
  const again = (session, step, now, notes = [60, 64, 67]) => types(session.handle(unclear(step, notes), now));
  const sought = foundFirst().session;
  sought.seek(1, 3.5);
  assert.deepEqual(again(sought, 1, 4), ['unclear']);
  const paused = foundFirst().session;
  paused.pause(3.5);
  paused.resume(3.6);
  assert.deepEqual(again(paused, 1, 4), ['unclear']);
  const moved = foundFirst().session;
  moved.setLoop({ from: 2, to: 3 }, 3.5);
  assert.deepEqual(again(moved, 2, 4), ['unclear']);

  const looped = createSession(neighbours(), { loop: { from: 0, to: 1 } });
  looped.start(0);
  looped.handle(match(0), 1);
  assert.deepEqual(types(looped.handle(match(1), 2)), ['advance', 'loop']);
  assert.deepEqual(looped.handle(unclear(0, [65, 69]), 3), [repeatOf(1, [65, 69])]);

  // Play-along knows of steps that come late, and of nothing else.
  const timed = playAlong(neighbours());
  timed.handle(progress(0, [60], [64, 67]), 99.5);
  timed.handle(match(0), 100);
  assert.deepEqual(types(timed.handle(unclear(1, [60, 64, 67]), 100.7)), ['unclear']);
  assert.deepEqual(types(timed.handle(wrong(1, [64]), 100.8)), ['wrong']);
});

test('wait mode: with exact keys a chord that was found key by key may be struck whole, and a slip is a slip', () => {
  const chart = neighbours();
  const session = createSession(chart);
  const matcher = createNoteMatcher();
  session.start(0);
  matcher.setTarget(session.target());
  const strike = (keys, at) => keys.flatMap((midi) => {
    const events = matcher.noteOn(midi, at).flatMap((event) => session.handle(event, at));
    matcher.noteOff(midi, at + 0.1);
    return events;
  });
  strike([60], 1);
  strike([64], 2);
  assert.deepEqual(strike([67], 3), [hitEvent(0)]);
  assert.deepEqual(strike([60, 64, 67], 5), [repeatOf(0, [64]), repeatOf(0, [67])], 'the key that both have counts for the one asked for');
  assert.deepEqual(strike([65, 69], 6), [hitEvent(1)]);
  assert.deepEqual(strike([62], 7), [hitEvent(2)]);
  assert.deepEqual(strike([62, 64], 8), [hitEvent(3)]);
  const slip = [{ type: 'wrong', step: 4, notes: [64] }];
  assert.deepEqual(strike([64], 9.5), slip, 'struck as one, and one of its keys struck instead of the next');
  assert.equal(session.state.stats.wrong, 1);
  checkState(session, chart);
});

test('wait mode: wrong strikes never move play on, and do not count towards it', () => {
  const chart = evenChart(4);
  const session = createSession(chart, { autoAdvance: 2 });
  session.start(0);
  for (let i = 0; i < 10; i++) assert.deepEqual(types(session.handle(wrong(0), i)), ['wrong']);
  assert.equal(session.state.position, 0);
  assert.deepEqual(types(session.handle(unclear(0), 11)), ['unclear'], 'ten wrong strikes and an unclear one are not two unclear ones');
  assert.deepEqual(types(session.handle(wrong(0), 12)), ['wrong']);
  assert.deepEqual(types(session.handle(unclear(0), 13)), ['unclear', 'advance']);
  assert.deepEqual(session.state.results[0], { status: 'unconfirmed', offset: null, wrong: 11, unclear: 2 });
  checkState(session, chart);
});

test('autoAdvance is a whole number of tries: anything else means never as an option, and is ignored by setAutoAdvance', () => {
  const chart = evenChart(4);
  const read = (autoAdvance) => createSession(chart, { autoAdvance }).state.autoAdvance;
  assert.equal(createSession(chart).state.autoAdvance, 0, 'never, unless asked for');
  assert.equal(read(3), 3);
  assert.equal(read(1), 1);
  assert.equal(read(2.9), 2, 'fractions are dropped');
  assert.equal(read(1000), 1000);
  for (const never of [0, -0, 0.5, -1, -3.5, NaN, Infinity, -Infinity, '3', null, undefined, true, {}, [3]]) {
    assert.ok(Object.is(read(never), 0), `autoAdvance ${String(never)}`);
  }

  const session = createSession(chart, { autoAdvance: 2 });
  const set = (tries) => {
    session.setAutoAdvance(tries);
    return session.state.autoAdvance;
  };
  assert.equal(set(5), 5);
  assert.equal(set(4.2), 4);
  for (const ignored of [-1, -0.001, NaN, Infinity, -Infinity, '3', null, undefined, true, {}, [3]]) {
    assert.equal(set(ignored), 4, `setAutoAdvance(${String(ignored)})`);
  }
  assert.ok(Object.is(set(0.9), 0), 'less than one try is none');
  assert.equal(set(1), 1);
  assert.ok(Object.is(set(-0), 0));
  assert.equal(set(7), 7);
  assert.equal(set(0), 0);

  // One try: the first unclear strike at a step moves on. Set before start, the number holds from the start.
  session.setAutoAdvance(1);
  session.start(0);
  assert.deepEqual(session.handle(unclear(0), 1), [{ type: 'unclear', step: 0, notes: [], tries: 1 }, unconfirmedEvent(0)]);
  assert.deepEqual(types(session.handle(unclear(1), 2)), ['unclear', 'advance']);
  checkState(session, chart);
});

test('setAutoAdvance: a number set while a step is being tried holds from the next unclear strike at it', () => {
  const chart = evenChart(8);
  const session = createSession(chart);
  session.start(0);
  for (let i = 0; i < 4; i++) session.handle(unclear(0), i);
  session.setAutoAdvance(3);
  assert.equal(session.state.position, 0, 'setting the number moves nothing, though the step has had four already');
  assert.equal(session.state.results[0].unclear, 4);
  assert.deepEqual(session.tick(4), [], 'nor does time');
  assert.deepEqual(session.handle(wrong(0), 4).map((event) => event.type), ['wrong'], 'nor a wrong strike');
  const fifth = session.handle(unclear(0), 5);
  assert.deepEqual(fifth, [{ type: 'unclear', step: 0, notes: [], tries: 5 }, unconfirmedEvent(0)], 'the next unclear strike does');

  // Raised while a step is being tried: the step needs as many as are asked for now.
  session.handle(unclear(1), 6);
  session.handle(unclear(1), 7);
  session.setAutoAdvance(5);
  assert.deepEqual(types(session.handle(unclear(1), 8)), ['unclear'], 'the third, which would have been enough');
  assert.deepEqual(types(session.handle(unclear(1), 9)), ['unclear']);
  assert.deepEqual(types(session.handle(unclear(1), 10)), ['unclear', 'advance'], 'the fifth');

  // Lowered to just what the step has had: the number is reached, and the next one moves on.
  session.handle(unclear(2), 11);
  session.setAutoAdvance(1);
  assert.equal(session.state.position, 2);
  assert.deepEqual(types(session.handle(unclear(2), 12)), ['unclear', 'advance']);
  assert.deepEqual(types(session.handle(unclear(3), 13)), ['unclear', 'advance'], 'and with one asked for, so does every one after it');

  // Turned off: play stays.
  session.setAutoAdvance(0);
  for (let i = 0; i < 6; i++) assert.deepEqual(types(session.handle(unclear(4), 14 + i)), ['unclear']);
  assert.equal(session.state.position, 4);
  assert.deepEqual(statuses(session), [...Array(4).fill('unconfirmed'), ...Array(4).fill('pending')]);
  // And turned on again, at what the step has had and more.
  session.setAutoAdvance(6);
  assert.deepEqual(session.handle(unclear(4), 20), [{ type: 'unclear', step: 4, notes: [], tries: 7 }, unconfirmedEvent(4)]);
  checkState(session, chart);
});

test('wait mode: a step tried afresh starts its count of unclear strikes afresh', () => {
  const chart = evenChart(6);
  const session = createSession(chart, { autoAdvance: 3, loop: { from: 1, to: 2 } });
  session.start(0);
  session.handle(unclear(1), 1);
  session.handle(unclear(1), 2);
  session.seek(1, 3);
  assert.equal(session.state.results[1].unclear, 0, 'seeking to the current step starts it afresh');
  assert.deepEqual(session.handle(unclear(1), 4), [{ type: 'unclear', step: 1, notes: [], tries: 1 }]);
  assert.deepEqual(types(session.handle(unclear(1), 5)), ['unclear'], 'so this is the second, not the fourth');
  assert.deepEqual(types(session.handle(unclear(1), 6)), ['unclear', 'advance']);

  // The last step of the loop left unconfirmed: the loop comes round, and its steps are tried afresh.
  session.handle(unclear(2), 7);
  session.handle(unclear(2), 8);
  const events = session.handle(unclear(2), 9);
  assert.deepEqual(types(events), ['unclear', 'advance', 'loop']);
  assert.deepEqual(events[1], unconfirmedEvent(2));
  const { played, hits, unconfirmed, accuracy } = events[2].summary;
  assert.deepEqual({ played, hits, unconfirmed, accuracy }, { played: 2, hits: 0, unconfirmed: 2, accuracy: 0 });
  assert.equal(session.state.position, 1);
  assert.deepEqual(session.state.results.slice(1, 3), Array(2).fill({ status: 'pending', offset: null, wrong: 0, unclear: 0 }));
  assert.equal(session.state.stats.unconfirmed, 0, 'the stats hold the pass being played');
  assert.deepEqual(session.handle(unclear(1), 10), [{ type: 'unclear', step: 1, notes: [], tries: 1 }], 'the new pass counts from one');
  checkState(session, chart);

  // The last step of the chart left unconfirmed: the session is done.
  const ending = createSession(chart, { autoAdvance: 1, startStep: 5 });
  ending.start(0);
  const last = ending.handle(unclear(5, [65]), 1);
  assert.deepEqual(types(last), ['unclear', 'advance', 'done']);
  assert.deepEqual([last[2].step, last[2].summary.unconfirmed, last[2].summary.played], [5, 1, 1]);
  assert.equal(ending.state.done, true);
  assert.deepEqual(ending.handle(unclear(5), 2), [], 'and nothing counts any more');
  checkState(ending, chart);
});

test('wait mode: unclear strikes that come for a step play has left do not count for the step it is on', () => {
  // A source hears of the new target a little after play has moved on: what it says meanwhile is about the old one.
  const chart = evenChart(6);
  const session = createSession(chart, { autoAdvance: 2 });
  session.start(0);
  session.handle(unclear(0), 1);
  assert.deepEqual(types(session.handle(unclear(0), 2)), ['unclear', 'advance']);
  for (let i = 0; i < 5; i++) assert.deepEqual(session.handle(unclear(0), 3), [], 'about the step that was left');
  assert.equal(session.state.position, 1, 'so a run of them moves play on by one step, not step after step');
  assert.deepEqual(session.handle(match(0), 3), [], 'and a match for that step comes too late: it stays unconfirmed');
  assert.deepEqual(session.state.results.slice(0, 2), [
    { status: 'unconfirmed', offset: null, wrong: 0, unclear: 2 },
    { status: 'pending', offset: null, wrong: 0, unclear: 0 },
  ]);
  assert.deepEqual(session.handle(unclear(2), 4), [], 'nor does one for a step play is not on yet');

  session.handle(match(1), 5);
  session.handle(match(2), 6);
  session.seek(1, 7);
  assert.deepEqual(session.handle(unclear(3), 8), [], 'after a seek: from where play was');
  assert.deepEqual(types(session.handle(unclear(1), 9)), ['unclear']);
  assert.equal(session.state.results[1].unclear, 1);
  // An unclear strike for the step sought counts for that step, but it is no match: the queue is not trusted yet.
  assert.deepEqual(session.handle(match(2), 10), []);
  assert.deepEqual(session.handle(match(1), 11), [hitEvent(1)]);
  assert.deepEqual(session.handle(match(3), 12), [hitEvent(2), hitEvent(3)]);
  checkState(session, chart);
});

// ------------------------------------------------------------------- pass

test('pass finishes the current step as unconfirmed: the player says it was played', () => {
  const chart = evenChart(4);
  const session = createSession(chart);
  const { stats } = session.state;
  session.start(0);
  session.handle(match(0), 1);
  assert.deepEqual(session.pass(2), [unconfirmedEvent(1)]);
  assert.deepEqual(session.state.results[1], { status: 'unconfirmed', offset: null, wrong: 0, unclear: 0 });
  assert.equal(session.state.position, 2);
  assert.equal(session.state.songTime, 2);
  assert.equal(session.target().id, 2);
  assert.deepEqual(stats, {
    hits: 1, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 1, wrong: 0, streak: 0, bestStreak: 1, accuracy: 0.5,
  });
  assert.deepEqual(session.handle(match(1), 3), [], 'a match for the step passed is stale');
  const skipped = session.skip(4);
  assert.deepEqual(skipped, [{ type: 'advance', step: 2, status: 'skipped', offset: null }], 'skip is what it was: not unconfirmed');
  assert.deepEqual(types(session.pass(5)), ['advance', 'done'], 'the last step can be passed as well');
  assert.deepEqual(statuses(session), ['hit', 'unconfirmed', 'skipped', 'unconfirmed']);
  assert.deepEqual([stats.skipped, stats.unconfirmed, stats.accuracy], [1, 2, 0.25]);
  assert.deepEqual(session.pass(6), [], 'there is nothing to pass once done');
  checkState(session, chart);

  const idle = createSession(chart);
  assert.deepEqual(idle.pass(1), [], 'nor before start');
  assert.equal(idle.state.position, 0);
  assert.equal(idle.state.stats.unconfirmed, 0);
});

test('play along: pass finishes the current step and leaves the clock alone', () => {
  const chart = evenChart(4, 1);
  const session = playAlong(chart);
  assert.deepEqual(session.pass(100.5), [unconfirmedEvent(0)]);
  assert.equal(session.state.songTime, 0.5);
  assert.equal(session.target().id, 1);
  const [event] = session.handle(match(1), 101.08);
  assert.equal(event.status, 'hit');
  near(event.offset, 0, 'the next step falls due when it would have');
  assert.deepEqual(session.state.results[0], { status: 'unconfirmed', offset: null, wrong: 0, unclear: 0 });
  checkState(session, chart);

  // A step given up cannot come late once the step after it was passed: play went on another way.
  const row = playAlong(evenChart(8, 0.1));
  assert.deepEqual(types(row.tick(100.18)), ['miss']);
  row.pass(100.19);
  assert.deepEqual(types(row.handle(wrong(2, [60]), 100.2)), ['wrong']);

  // Round a loop played in time (a bar of 2 s) the song keeps the beat, pass or no pass.
  const looped = playAlong(chart, { loop: { from: 0, to: 1 } });
  looped.pass(100.2);
  const round = looped.pass(100.3);
  assert.deepEqual(types(round), ['advance', 'loop']);
  assert.deepEqual([round[1].summary.unconfirmed, round[1].summary.accuracy], [2, 0]);
  near(looped.handle(match(0), 102.08)[0].offset, 0, 'the first step falls due again a bar after the first time');

  // During a count-in the step counted in to can be passed; the count-in carries on to the next.
  const counted = createSession(chart, { mode: 'tempo', latency: 0.08 });
  counted.start(10);
  expectBeats(counted.tick(10), [[1, 10.15]]);
  assert.deepEqual(others(counted.pass(10.2)), [unconfirmedEvent(0)]);
  expectBeats(counted.tick(11.6), [[2, 10.65], [3, 11.15], [4, 11.65]]);
  assert.deepEqual(counted.tick(12), [targetEvent(1)], 'the source is told of the step that is the current one by then');
  assert.equal(counted.target().id, 1);
  near(others(counted.handle(match(1), 13.15 + 0.08))[0].offset, 0, 'step 1 falls due a second after step 0 would have');
  checkState(counted, chart);
});

// ---------------------------------------------- a match that says it jumped

test('wait mode: a match that lists the steps it jumped over leaves those unconfirmed', () => {
  const chart = evenChart(12);
  const session = createSession(chart);
  const { stats } = session.state;
  session.start(0);
  session.handle(match(0), 1);
  // The source followed a player who had moved on: it never confirmed step 1, and then matched step 2.
  assert.deepEqual(session.handle(match(2, { skipped: [1] }), 2), [unconfirmedEvent(1), hitEvent(2)]);
  assert.deepEqual(session.state.results[1], { status: 'unconfirmed', offset: null, wrong: 0, unclear: 0 });
  assert.equal(session.state.position, 3);
  assert.equal(session.target().id, 3);
  assert.deepEqual(stats, {
    hits: 2, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 1, wrong: 0, streak: 1, bestStreak: 1, accuracy: 2 / 3,
  });
  // Two steps jumped over and the third matched. What was heard at a step that is then jumped over stays with it.
  session.handle(unclear(3, [63]), 3);
  session.handle(wrong(3), 3);
  assert.deepEqual(session.handle(match(5, { skipped: [3, 4] }), 4), [unconfirmedEvent(3), unconfirmedEvent(4), hitEvent(5)]);
  assert.deepEqual(session.state.results[3], { status: 'unconfirmed', offset: null, wrong: 1, unclear: 1 });
  // A step on the way that the match does not list was matched on the way, as all of them are when there is no list.
  assert.deepEqual(session.handle(match(8, { skipped: [6] }), 5), [unconfirmedEvent(6), hitEvent(7), hitEvent(8)]);
  const events = session.handle(match(11, { skipped: [10] }), 6);
  assert.deepEqual(events.slice(0, 3), [hitEvent(9), unconfirmedEvent(10), hitEvent(11)]);
  assert.deepEqual(types(events), ['advance', 'advance', 'advance', 'done']);
  assert.deepEqual([events[3].summary.hits, events[3].summary.unconfirmed, events[3].summary.wrong], [7, 5, 1]);
  assert.deepEqual(statuses(session).flatMap((status, step) => (status === 'unconfirmed' ? [step] : [])), [1, 3, 4, 6, 10]);
  assert.equal(statuses(session).filter((status) => status === 'hit').length, 7);
  checkState(session, chart);
});

test('wait mode: only the steps on the way to the step matched can be skipped, whatever a match lists', () => {
  const chart = evenChart(12);
  // What follows from a match for step `id` that lists `skipped`, with play on step 1.
  const play = (skipped, id = 3) => {
    const session = createSession(chart, { startStep: 1 });
    session.start(0);
    const events = session.handle(match(id, { skipped }), 1);
    checkState(session, chart);
    return events.map((event) => [event.step, event.status]);
  };
  const through = [[1, 'hit'], [2, 'hit'], [3, 'hit']];
  assert.deepEqual(play([1, 2]), [[1, 'unconfirmed'], [2, 'unconfirmed'], [3, 'hit']], 'the steps on the way');
  assert.deepEqual(play([2, 1, 2, 2]), [[1, 'unconfirmed'], [2, 'unconfirmed'], [3, 'hit']], 'in any order, and named more than once');
  assert.deepEqual(play([0, 4, 5, 11, 99, -1]), through, 'steps before the current one and after the one matched are not on the way');
  assert.deepEqual(play([3]), through, 'nor is the step matched itself: it was matched');
  assert.deepEqual(play([0, 2, 3, 7]), [[1, 'hit'], [2, 'unconfirmed'], [3, 'hit']], 'of a list that names both kinds, those on the way');
  assert.deepEqual(play(['1', 1.5, null, NaN, {}, [2]]), through, 'what is not the number of a step names none');
  for (const noList of [undefined, null, 2, '1,2', { 0: 1, length: 1 }, true]) {
    assert.deepEqual(play(noList), through, `skipped: ${JSON.stringify(noList)} is no list`);
  }
  assert.deepEqual(play([]), through, 'an empty list is the match of old: every step on the way was matched');
  assert.deepEqual(play([1, 2, 3], 1), [[1, 'hit']], 'a match for the current step skips nothing');
  const eight = [1, 2, 3, 4, 5, 6, 7, 8];
  assert.deepEqual(play(eight, 9), [...eight.map((step) => [step, 'unconfirmed']), [9, 'hit']], 'eight steps on the way');
  assert.deepEqual(play([1, 2], 10), [], 'nine ahead is further than the queue reaches: the match is stale, and skips nothing');
  assert.deepEqual(play([1], 0), [], 'so is one for a step play has left');
});

test('wait mode: a match for a step behind the queue is a player found again: believed when it names every step on the way', () => {
  const chart = evenChart(200, 0.25);
  const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);
  const at = (step, options) => {
    const session = createSession(chart, { startStep: step, ...options });
    session.start(0);
    return session;
  };
  const session = at(2);
  session.handle(match(2), 1);
  session.handle(wrong(3), 2);
  session.handle({ ...wrong(3), counted: false }, 2);
  const found = session.handle(match(30, { skipped: range(3, 30) }), 3);
  assert.deepEqual(found, [...range(3, 30).map(unconfirmedEvent), hitEvent(30)], 'what is passed over is left unconfirmed, in order');
  const { position, stats } = session.state;
  assert.deepEqual([position, stats.hits, stats.unconfirmed, stats.wrong, stats.streak], [31, 2, 27, 1, 1]);
  assert.deepEqual(session.state.results[3], { status: 'unconfirmed', offset: null, wrong: 1, unclear: 0 });
  assert.deepEqual(session.handle(match(31), 4), [hitEvent(31)], 'and play goes on from there');
  checkState(session, chart);

  // What comes of a match for step `id` while play is on step 3: how far it takes play, or null when it is ignored.
  const goes = (id, skipped, other = at(3)) => {
    const was = JSON.stringify(other.state);
    const events = other.handle(match(id, { skipped }), 1);
    if (!events.length) assert.equal(JSON.stringify(other.state), was, 'a match that is ignored changes nothing');
    checkState(other, chart);
    return events.length ? other.state.position : null;
  };
  // No source gets behind its queue step by step, so a list that leaves a step out was not made by one that has found the player.
  for (const list of [undefined, null, 'all', [], [3], range(4, 30), range(3, 29), range(3, 30).filter((step) => step !== 17)]) {
    assert.equal(goes(30, list), null, `skipped: ${JSON.stringify(list)}`);
  }
  assert.equal(goes(30, range(0, 60)), 31, 'what is not on the way is passed over in a list, as ever');
  assert.deepEqual([goes(12, range(3, 12)), goes(123, range(3, 123)), goes(124, range(3, 124))], [13, 124, null], 'as far as 30 s of song');
  const dense = createSession(evenChart(200, 0.1), { startStep: 3 });
  dense.start(0);
  assert.deepEqual(dense.handle(match(140, { skipped: range(3, 140) }), 1), [], 'and as 128 steps behind the queue');
  assert.equal(dense.handle(match(139, { skipped: range(3, 139) }), 1).length, 137);
  assert.equal(goes(1, range(0, 60)), null, 'never back');
  const alone = at(3, { lookahead: 0 });
  assert.deepEqual(alone.handle(match(30, { skipped: range(3, 30) }), 1), [], 'nor for a source that is to follow nobody');

  // To the end of the chart, and in a loop to its last step; where the queue comes round, nothing lies behind it.
  assert.deepEqual(types(at(180).handle(match(199, { skipped: range(180, 199) }), 1)).slice(-2), ['advance', 'done']);
  const loop = { from: 2, to: 25 };
  assert.deepEqual([goes(24, range(3, 24), at(3, { loop })), goes(26, range(3, 26), at(3, { loop }))], [25, null]);
  const round = at(3, { loop }).handle(match(25, { skipped: range(3, 25) }), 1);
  assert.deepEqual(types(round).slice(-2), ['advance', 'loop']);
  assert.equal(goes(4, [...range(5, 13), 2, 3], at(5, { loop: { from: 2, to: 12 } })), null);

  // After a seek such a match has to show that the source was listening for the step sought, like any other.
  const sought = at(3);
  sought.seek(20, 1);
  assert.deepEqual([goes(40, range(3, 40), sought), goes(40, range(20, 41), sought), goes(40, range(20, 40), sought)], [null, null, 41]);

  // In play-along the clock moves play on: nobody is lost there, and nobody found.
  const timed = playAlong(chart);
  assert.deepEqual(timed.handle(match(30, { skipped: range(0, 30) }), 101), []);
});

test('wait mode: after a seek, a match down the queue is believed when it lists the step sought as skipped', () => {
  const chart = evenChart(12);
  const session = createSession(chart);
  session.start(0);
  for (const id of [0, 1, 2, 3, 4, 5, 6]) session.handle(match(id), 1);
  // Play was on step 7, where the source may still be listening when it reports next.
  session.seek(2, 2);
  for (const skipped of [undefined, [], [3], [7, 8], [6, 7], [4], 'all', 2]) {
    assert.deepEqual(session.handle(match(4, { skipped }), 3), [], `skipped: ${JSON.stringify(skipped)} does not show a source at step 2`);
  }
  assert.deepEqual(statuses(session).slice(2, 5), ['pending', 'pending', 'pending'], 'and what such a match lists is not skipped either');
  // A source that lists step 2 was listening for it when it jumped: it has taken the new target up, and is followed.
  assert.deepEqual(session.handle(match(4, { skipped: [2] }), 4), [unconfirmedEvent(2), hitEvent(3), hitEvent(4)]);
  assert.deepEqual(session.handle(match(6), 5), [hitEvent(5), hitEvent(6)], 'once in step, the queue is trusted');

  // A match for the very step sought does it as ever, whatever it lists.
  session.seek(2, 6);
  assert.deepEqual(session.handle(match(3, { skipped: [7] }), 7), []);
  assert.deepEqual(session.handle(match(2, { skipped: [2] }), 7), [hitEvent(2)]);
  assert.deepEqual(session.handle(match(4, { skipped: [3] }), 8), [unconfirmedEvent(3), hitEvent(4)]);

  // Moved by setLoop: the same.
  session.setLoop({ from: 8, to: 10 }, 9);
  assert.equal(session.state.position, 8);
  assert.deepEqual(session.handle(match(9, { skipped: [5] }), 10), [], 'from where play was');
  const round = session.handle(match(10, { skipped: [8, 9] }), 10);
  assert.deepEqual(round.map((event) => event.status ?? event.type), ['unconfirmed', 'unconfirmed', 'hit', 'loop']);
  checkState(session, chart);

  // Play-along: the same, and the step matched is timed.
  const timed = playAlong(evenChart(12, 1));
  timed.handle(match(0), 100.08);
  timed.seek(4, 101);
  assert.deepEqual(timed.handle(match(5), 102.08), []);
  const events = timed.handle(match(5, { skipped: [4] }), 102.08);
  assert.deepEqual(events.map((event) => [event.step, event.status]), [[4, 'unconfirmed'], [5, 'hit']]);
  near(events[1].offset, 0, 'step 5 falls due a second after step 4, at 102');

  // Nothing but such a match shows the source in step: not the start of play, a wrong strike, a
  // match that is not believed, or the step being passed or skipped by the player.
  const other = createSession(chart);
  other.seek(3, 0);
  other.start(1);
  assert.deepEqual(other.handle(match(4), 2), [], 'play was moved before it started');
  assert.deepEqual(types(other.handle(wrong(3), 3)), ['wrong']);
  assert.deepEqual([...other.handle(match(1), 3), ...other.handle(match(9), 3), ...other.handle(match(5, { skipped: [4] }), 3)], []);
  assert.deepEqual(other.handle(match(4), 4), [], 'after a wrong strike and matches not believed');
  assert.deepEqual(other.pass(5), [unconfirmedEvent(3)]);
  assert.deepEqual(other.handle(match(5), 6), [], 'after a pass');
  assert.deepEqual(types(other.skip(7)), ['advance']);
  assert.deepEqual(other.handle(match(6), 8), [], 'after a skip');
  assert.deepEqual(other.handle(match(5), 9), [hitEvent(5)]);
  assert.deepEqual(other.handle(match(7), 10), [hitEvent(6), hitEvent(7)]);
  checkState(other, chart);
});

test('after a seek, a jump the source made from where play was is not believed, though its list names the step sought', () => {
  const chart = evenChart(20);
  const session = createSession(chart);
  session.start(0);
  for (let id = 0; id < 10; id++) session.handle(match(id), id);
  // Play is on step 10, and the source listens for it with steps 11 to 14 queued. The page seeks to step 12, which is
  // one of those. Before the new target reaches it, the source follows the player from step 10 to step 13, and says so.
  session.seek(12, 20);
  const stale = { type: 'match', id: 13, time: 21, onsetTime: 21, confidence: 1, skipped: [10, 11, 12] };
  assert.deepEqual(session.handle(stale, 21), [], 'the source was listening for step 10, not for the step sought');
  // With play on step 12, a match for step 14 passes over steps 12 and 13: a list that names anything else was not
  // made by a source that jumped from step 12, whatever else it names.
  const off = [
    [11, 12], [12, 11], [10, 11, 12, 13], [12, 13, 14], [12, 14], [12, 15], [12, 0], [12, 19], [12, 99], [12, -1],
    [12, 12.5], [12, '13'], [12, null], [12, undefined], [12, NaN], [12, [13]], [12, {}], [13], [], [14],
  ];
  for (const skipped of off) {
    assert.deepEqual(session.handle(match(14, { skipped }), 22), [], `skipped: ${JSON.stringify(skipped)} for a match of step 14`);
  }
  assert.equal(session.state.position, 12);
  assert.deepEqual(statuses(session).slice(10), Array(10).fill('pending'), 'and nothing such a match lists is finished');
  assert.equal(session.state.stats.unconfirmed, 0);
  checkState(session, chart);
  // A source that jumped from step 12 lists that step, and may list the other step on the way, in any order and more than once.
  for (const skipped of [[12], [12, 13], [13, 12], [12, 12, 13, 13]]) {
    const fresh = createSession(chart);
    fresh.start(0);
    fresh.seek(12, 1);
    assert.deepEqual(fresh.handle(match(14, { skipped: [10, 11, 12] }), 2), []);
    const on13 = skipped.includes(13) ? unconfirmedEvent(13) : hitEvent(13);
    const believed = [unconfirmedEvent(12), on13, hitEvent(14)];
    assert.deepEqual(fresh.handle(match(14, { skipped }), 3), believed, `skipped: ${JSON.stringify(skipped)}`);
    // Once the source is in step, a list is only asked about the steps on the way, as ever: what else it names is passed over.
    assert.deepEqual(fresh.handle(match(16, { skipped: [15, 10, 99, 'x', 16] }), 4), [unconfirmedEvent(15), hitEvent(16)]);
    checkState(fresh, chart);
  }
  // Sought to the very step play was on, there is no telling: a source that jumps from that step lists it first either way.
  session.seek(12, 23);
  assert.deepEqual(session.handle(match(13, { skipped: [12] }), 24), [unconfirmedEvent(12), hitEvent(13)]);

  // Moved by setLoop: the same. The way is the way round the loop.
  const looped = createSession(chart, { loop: { from: 8, to: 11 }, startStep: 10 });
  looped.start(0);
  looped.seek(11, 1);
  const brief = (events) => events.map((event) => [event.type, event.step, event.status ?? event.pass]);
  assert.deepEqual(looped.handle(match(8, { skipped: [10, 11] }), 2), [], 'from step 10, where play was, over step 11 to step 8');
  assert.deepEqual(looped.handle(match(9, { skipped: [10, 11, 8] }), 2), []);
  assert.deepEqual(looped.handle(match(9, { skipped: [11, 10] }), 2), [], 'step 10 is in the loop, but not on the way from step 11 to 9');
  assert.deepEqual(looped.handle(match(9, { skipped: [11, 9] }), 2), [], 'nor is the step matched');
  assert.deepEqual(looped.handle(match(9, { skipped: [11, 12] }), 2), []);
  assert.deepEqual(brief(looped.handle(match(9, { skipped: [8, 11] }), 3)), [
    ['advance', 11, 'unconfirmed'], ['loop', 8, 1], ['advance', 8, 'unconfirmed'], ['advance', 9, 'hit'],
  ]);
  looped.setLoop({ from: 14, to: 16 }, 4);
  assert.equal(looped.state.position, 14);
  assert.deepEqual(looped.handle(match(15, { skipped: [10, 11, 14] }), 5), [], 'a jump made by setLoop is a jump too');
  assert.deepEqual(brief(looped.handle(match(15, { skipped: [14] }), 5)), [['advance', 14, 'unconfirmed'], ['advance', 15, 'hit']]);
  checkState(looped, chart);

  // Play-along: the same.
  const timed = playAlong(evenChart(12, 1));
  timed.handle(match(0), 100.08);
  timed.handle(match(1), 101.08);
  timed.seek(4, 102);
  assert.deepEqual(timed.handle(match(5, { skipped: [2, 3, 4] }), 103.08), [], 'play was on step 2');
  assert.deepEqual(timed.handle(match(6, { skipped: [4, 5, 6] }), 103.08), []);
  const events = timed.handle(match(6, { skipped: [4, 5] }), 104.08);
  assert.deepEqual(events.map((event) => [event.step, event.status]), [[4, 'unconfirmed'], [5, 'unconfirmed'], [6, 'hit']]);
  near(events[2].offset, 0, 'step 6 falls due two seconds after step 4, at 104');
});

test('wait mode: steps skipped are followed round the loop', () => {
  const chart = evenChart(8);
  const brief = (events) => events.map((event) => [event.type, event.step, event.status ?? event.pass]);
  const session = createSession(chart, { loop: { from: 2, to: 4 }, startStep: 4 });
  session.start(0);
  // The source jumped over the last step of the loop and its first, and matched its second.
  const events = session.handle(match(3, { skipped: [4, 2] }), 1);
  assert.deepEqual(brief(events), [['advance', 4, 'unconfirmed'], ['loop', 2, 1], ['advance', 2, 'unconfirmed'], ['advance', 3, 'hit']]);
  const first = events[1].summary;
  assert.deepEqual([first.played, first.unconfirmed, first.hits], [1, 1, 0], 'the pass that ended with the step skipped');
  assert.equal(session.state.position, 4);
  assert.deepEqual(statuses(session).slice(2, 5), ['unconfirmed', 'hit', 'pending'], 'the new pass begins with a step unconfirmed');
  checkState(session, chart);

  // Round again, with the first step alone listed: the last step, on the way to it, was matched.
  const again = session.handle(match(3, { skipped: [2] }), 2);
  assert.deepEqual(brief(again), [['advance', 4, 'hit'], ['loop', 2, 2], ['advance', 2, 'unconfirmed'], ['advance', 3, 'hit']]);
  assert.deepEqual([again[1].summary.played, again[1].summary.unconfirmed, again[1].summary.hits], [3, 1, 2]);
  assert.deepEqual(again[1].summary.trouble, [{ step: 2, wrong: 0, misses: 1 }, { step: 4, wrong: 0, misses: 1 }]);
  checkState(session, chart);

  // In a loop of two steps each is the other's neighbour both ways; in a loop of one there is no step to skip.
  const two = createSession(chart, { loop: { from: 5, to: 6 }, startStep: 6 });
  two.start(0);
  const round = (pass) => [['advance', 6, 'unconfirmed'], ['loop', 5, pass], ['advance', 5, 'hit']];
  assert.deepEqual(brief(two.handle(match(5, { skipped: [6, 5] }), 1)), round(1));
  assert.deepEqual(brief(two.handle(match(5, { skipped: [6] }), 2)), round(2));
  const one = createSession(chart, { loop: { from: 7, to: 7 } });
  one.start(0);
  assert.deepEqual(brief(one.handle(match(7, { skipped: [7] }), 1)), [['advance', 7, 'hit'], ['loop', 7, 1]]);
  checkState(two, chart);
  checkState(one, chart);
});

test('play along: a match that jumped is timed for its own step, and the steps it skipped are left unconfirmed', () => {
  const chart = evenChart(9, 1);
  const session = playAlong(chart);
  const { stats } = session.state;
  session.handle(match(0), 100.08);
  const events = session.handle(match(2, { skipped: [1] }), 102.08);
  assert.deepEqual(events.map((event) => [event.step, event.status]), [[1, 'unconfirmed'], [2, 'hit']]);
  assert.equal(events[0].offset, null, 'a step nobody heard has no timing');
  near(events[1].offset, 0, 'the step matched has its own');
  // A step on the way that is not listed was matched on the way; the step matched is judged late like any other.
  const late = session.handle(match(5, { skipped: [3] }), 105.08 + 0.3);
  assert.deepEqual(late.map((event) => [event.step, event.status]), [[3, 'unconfirmed'], [4, 'hit'], [5, 'late']]);
  assert.deepEqual(late.map((event) => event.offset === null), [true, true, false]);
  near(late[2].offset, 0.3, 'offset');
  assert.deepEqual(stats, {
    hits: 3, early: 0, late: 1, misses: 0, skipped: 0, unconfirmed: 2, wrong: 0, streak: 0, bestStreak: 1, accuracy: 0.5,
  });
  near(session.state.latency, 0.08, 'the delay is measured from the steps matched, as ever');
  // A step given up is not on the way any more: listing it changes nothing.
  assert.deepEqual(types(session.tick(106.5)), ['miss']);
  assert.deepEqual(session.handle(match(7, { skipped: [6] }), 107.08).map((event) => [event.step, event.status]), [[7, 'hit']]);
  assert.equal(session.state.results[6].status, 'miss');
  checkState(session, chart);
});

// ------------------------------------------------------- pause and resume

test('wait mode: while paused nothing counts, and resume carries on at the same step with what was counted at it', () => {
  const chart = evenChart(6);
  const session = createSession(chart, { autoAdvance: 3 });
  const { stats } = session.state;
  session.start(0);
  session.handle(match(0), 1);
  session.handle(match(1), 2);
  session.handle(unclear(2), 3);
  session.handle(unclear(2), 4);
  assert.equal(session.state.paused, false);
  const playing = JSON.stringify(session.state);
  session.pause(5);
  assert.equal(session.state.paused, true);
  assert.equal(JSON.stringify(session.state), playing.replace('"paused":false', '"paused":true'), 'a pause changes nothing else');
  assert.equal(session.state.running, true, 'paused is not stopped: the session is still running');
  assert.equal(session.state.done, false);
  assert.equal(session.target(), null, 'the source is to listen for nothing while paused');
  const paused = JSON.stringify(session.state);
  const calls = [
    () => session.handle(match(2), 6),
    () => session.handle(match(4), 6),
    () => session.handle(match(4, { skipped: [2, 3] }), 6),
    () => session.handle(wrong(2), 6),
    () => session.handle(unclear(2), 6),
    () => session.handle({ type: 'unclear' }, 6),
    () => session.tick(7),
    () => session.skip(8),
    () => session.pass(9),
  ];
  for (const call of calls) assert.deepEqual(call(), []);
  session.start(10);
  session.pause(11);
  assert.equal(JSON.stringify(session.state), paused, 'nothing changes while paused');
  checkState(session, chart);

  session.resume(12);
  assert.equal(JSON.stringify(session.state), paused.replace('"paused":true', '"paused":false'), 'and resume changes nothing but that');
  assert.equal(session.target().id, 2, 'the same step');
  assert.deepEqual(session.state.results[2], { status: 'pending', offset: null, wrong: 0, unclear: 2 });
  assert.equal(stats.streak, 2, 'a pause is no break in the streak');
  const third = session.handle(unclear(2), 13);
  assert.deepEqual(third, [{ type: 'unclear', step: 2, notes: [], tries: 3 }, unconfirmedEvent(2)], 'the third at the step, pause or not');

  // The wrong strikes counted at the step stand as well.
  session.handle(wrong(3), 14);
  session.pause(15);
  session.resume(16);
  assert.deepEqual(session.handle(match(3), 17), [hitEvent(3)]);
  assert.deepEqual(session.state.results[3], { status: 'hit', offset: null, wrong: 1, unclear: 0 });
  checkState(session, chart);
});

test('pause and resume do nothing when there is nothing to pause or to resume', () => {
  for (const mode of ['wait', 'tempo']) {
    const chart = evenChart(4);
    const session = createSession(chart, { mode, countInBeats: 0, latency: 0.08 });
    const unchanged = (act, label) => {
      const before = JSON.stringify(session.state);
      act();
      assert.equal(JSON.stringify(session.state), before, `${mode}: ${label}`);
      assert.equal(session.state.paused, false, `${mode}: ${label}`);
    };
    unchanged(() => session.pause(1), 'pause before start');
    unchanged(() => session.resume(2), 'resume before start');
    session.start(10);
    assert.equal(session.state.running, true);
    session.tick(10.2);
    // A resume nobody paused for: play goes on as it was, with no new count-in, and the time it names is not taken in.
    unchanged(() => session.resume(50), 'resume without pause');
    session.tick(10.3);
    near(session.state.songTime, mode === 'tempo' ? 0.3 : 0, `${mode}: the clock was left alone`);
    assert.equal(session.target().id, 0);

    // A pause while paused: the first one stands, and the time the second names is not taken in.
    session.pause(10.4);
    near(session.state.songTime, mode === 'tempo' ? 0.4 : 0, `${mode}: where the song stands`);
    const paused = JSON.stringify(session.state);
    session.pause(60);
    assert.equal(JSON.stringify(session.state), paused, `${mode}: pause while paused`);
    session.resume(10.6);
    assert.equal(session.state.paused, false);
    unchanged(() => session.resume(70), 'resume twice');
    // With no count-in the step falls due the moment play is resumed: at 10.6, not at 60 or 70.
    const [event] = session.handle(match(0), 10.68);
    if (mode === 'tempo') near(event.offset, 0, 'the first resume was the one that counted');
    else assert.equal(event.offset, null);

    for (const id of [1, 2, 3]) session.handle(match(id), 11);
    assert.equal(session.state.done, true);
    unchanged(() => session.pause(13), 'pause once done');
    unchanged(() => session.resume(14), 'resume once done');
    checkState(session, chart);
  }

  const empty = createSession({ steps: [] });
  empty.pause(0);
  empty.start(1);
  empty.pause(2);
  empty.resume(3);
  assert.equal(empty.state.paused, false);
  assert.deepEqual(types(empty.tick(4)), ['done'], 'an empty chart is done, and never paused');
  // The end of an empty chart is told by the first call that returns events, and pass is one.
  const nothing = createSession({ steps: [] }, { autoAdvance: 1 });
  nothing.start(0);
  assert.deepEqual([nothing.pause(1), nothing.resume(2), nothing.setAutoAdvance(2)], [undefined, undefined, undefined]);
  const [told, ...more] = nothing.pass(3);
  assert.deepEqual([told.type, told.step, told.summary.unconfirmed, more.length], ['done', null, 0, 0]);
  assert.deepEqual(nothing.pass(4), []);
});

test('play along: the song stands still while paused, and resume counts in to the step play was on', () => {
  const chart = evenChart(8, 0.5);
  const session = createSession(chart, { mode: 'tempo', latency: 0.08 });
  session.start(10);
  session.tick(12.1);
  // After the bar counted in, the first step falls due at 12.15.
  session.handle(match(0), 12.15 + 0.08);
  session.handle(match(1), 12.65 + 0.08);
  session.tick(12.9);
  near(session.state.songTime, 0.75, 'song time');
  const playing = { ...session.state, results: session.state.results.map((result) => ({ ...result })), stats: { ...session.state.stats } };
  session.pause(13);
  near(session.state.songTime, 0.85, 'the pause brings the song up to its moment');
  assert.deepEqual({ ...session.state, songTime: playing.songTime, paused: false }, playing, 'and changes nothing else');
  assert.equal(session.target(), null);
  for (const now of [13.5, 14, 20, 1000]) {
    assert.deepEqual(session.tick(now), [], 'no step is given up while paused');
    near(session.state.songTime, 0.85, `the song stands still (at ${now})`);
  }
  assert.deepEqual(session.handle(match(2), 1000), [], 'and no strike counts');
  assert.equal(session.state.position, 2);
  checkState(session, chart);

  session.resume(2000);
  assert.equal(session.state.paused, false);
  // Step 2 is on the third beat of its bar: the bar before it and two beats of its own are counted in.
  near(session.state.songTime, 1 - 3 - NOTICE, 'the song stands before the count-in to the step');
  const beats = session.tick(2000);
  expectBeats(beats, [[1, 2000.15]], 'the first beat falls 0.15 s after resume');
  assert.deepEqual([beats[0].step, beats[0].of, beats[0].downbeat], [2, 6, true]);
  expectBeats(session.tick(2002.6), [2, 3, 4, 5, 6].map((beat) => [beat, 2000.15 + (beat - 1) / 2]));
  const [event] = others(session.handle(match(2), 2003.15 + 0.08));
  assert.equal(event.status, 'hit');
  near(event.offset, 0, 'the step falls due when its count-in has run');
  near(session.handle(match(3), 2003.65 + 0.08)[0].offset, 0, 'and the song runs on from there');
  assert.deepEqual(statuses(session).slice(0, 5), ['hit', 'hit', 'hit', 'hit', 'pending']);
  assert.equal(session.state.stats.streak, 4, 'a pause is no break in the streak');
  checkState(session, chart);
});

test('play along: a pause during the count-in starts the count-in afresh on resume', () => {
  const chart = evenChart(4, 0.5);
  const session = createSession(chart, { mode: 'tempo', latency: 0.08 });
  session.start(10);
  expectBeats(session.tick(10.6), [[1, 10.15], [2, 10.65]]);
  session.pause(10.7);
  near(session.state.songTime, -2 - NOTICE + 0.7, 'the song stands where the count-in had got to');
  assert.deepEqual(session.tick(11.1), [], 'the third beat, due at 11.15, is never announced');
  assert.deepEqual(session.tick(900), [], 'and the step is not given up, however long the pause');
  assert.deepEqual([...session.handle(match(0), 900), ...session.skip(900), ...session.pass(900)], []);
  near(session.state.songTime, -2 - NOTICE + 0.7, 'song time');
  assert.equal(session.state.position, 0);
  // The times of the calls that did nothing were not taken in: 20 is not before any time seen.
  session.resume(20);
  near(session.state.songTime, -2 - NOTICE, 'back before the count-in');
  expectBeats(session.tick(20), [[1, 20.15]], 'a count-in of its own, from its first beat');
  expectBeats(session.tick(21.6), [[2, 20.65], [3, 21.15], [4, 21.65]]);
  const [event] = others(session.handle(match(0), 22.15 + 0.08));
  assert.equal(event.status, 'hit');
  near(event.offset, 0, 'offset');
  checkState(session, chart);

  // Paused before the first beat was announced and resumed that moment: the count-in is whole all the same.
  const quick = createSession(chart, { mode: 'tempo' });
  quick.start(10);
  quick.pause(10);
  quick.resume(10);
  expectBeats(quick.tick(11.7), [1, 2, 3, 4].map((beat) => [beat, 10.15 + (beat - 1) / 2]));

  // A beat that fell with no call to announce it belongs to the count-in that was paused, and goes with it.
  const held = createSession(chart, { mode: 'tempo' });
  held.start(10);
  expectBeats(held.tick(10), [[1, 10.15]]);
  held.setTempoScale(0.5, 10.7);
  held.pause(10.8);
  assert.deepEqual(held.tick(10.9), []);
  held.resume(30);
  expectBeats(held.tick(30), [[1, 30.15]], 'nothing of the count-in before the pause');
  expectBeats(held.tick(31.1), [[2, 31.15]], 'and the new one is at the tempo there is now: a beat a second');
});

test('play along: with no count-in, the step play was paused at falls due the moment play is resumed', () => {
  const chart = evenChart(8, 1);
  const session = playAlong(chart);
  session.handle(match(0), 100.08);
  // Step 1 fell due at 101, and a tick from 101.36 on would give it up. None comes before the pause,
  // and the pause finishes nothing: the step is still the one to play.
  assert.deepEqual(session.tick(101.3), []);
  session.pause(101.5);
  near(session.state.songTime, 1.5, 'song time');
  assert.deepEqual(session.tick(150), [], 'the step is not given up while paused');
  assert.equal(session.state.position, 1);
  assert.equal(session.state.results[1].status, 'pending');
  session.resume(200);
  assert.equal(session.state.songTime, 1, 'the song is back at the step');
  assert.deepEqual(session.tick(200), [], 'there is no count-in');
  const [event] = session.handle(match(1), 200.08);
  assert.equal(event.status, 'hit');
  near(event.offset, 0, 'offset');
  near(session.handle(match(2), 201.08)[0].offset, 0, 'the song runs on from the moment of resume');

  // A step nobody strikes after resume is waited for as long as ever: the delay, the window and room to be late.
  session.pause(201.5);
  session.resume(300);
  expectGivenUp(session, 300, 0.08 + 0.18 + 0.1, 'the step has its whole time again');
  checkState(session, chart);

  // A loop played round in time keeps to its bars after a pause: one bar of four steps, 2 s long.
  const looped = playAlong(evenChart(12, 0.5), { loop: { from: 0, to: 3 } });
  looped.handle(match(0), 100.08);
  looped.handle(match(1), 100.58);
  looped.pause(100.7);
  looped.resume(300);
  // Step 2, on the third beat of the bar, falls due at once, and the bar comes round a second after it.
  for (const [step, due] of [[2, 300], [3, 300.5], [0, 301], [1, 301.5], [2, 302], [3, 302.5], [0, 303]]) {
    near(looped.handle(match(step), due + 0.08)[0].offset, 0, `in the loop: step ${step}, due at ${due}`);
  }
});

test('play along: a step given up before a pause cannot come late after it', () => {
  const chart = evenChart(8, 0.2);
  const session = playAlong(chart);
  assert.deepEqual(session.tick(100.24), [{ type: 'miss', step: 0 }]);
  session.pause(100.25);
  session.resume(100.26);
  assert.deepEqual(types(session.handle(wrong(1, [60]), 100.3)), ['wrong'], 'play was paused in between');
  assert.equal(session.state.latency, 0.08);
  checkState(session, chart);
});

test('play is moved and set while paused, and stays paused until resume', () => {
  const chart = evenChart(10);
  const session = createSession(chart);
  session.start(0);
  for (const id of [0, 1, 2]) session.handle(match(id), 1);
  session.pause(2);
  session.seek(6, 3);
  assert.deepEqual([session.state.position, session.state.songTime, session.state.paused, session.state.running], [6, 6, true, true]);
  assert.equal(session.target(), null, 'still paused');
  assert.equal(session.state.stats.streak, 0, 'a seek ends the streak, paused or not');
  assert.deepEqual(session.handle(match(6), 4), []);
  session.setLoop({ from: 1, to: 2 }, 5);
  assert.deepEqual([session.state.position, session.state.paused], [1, true], 'a loop set while paused moves play into it');
  assert.deepEqual(statuses(session), ['hit', ...Array(9).fill('pending')]);
  session.setAutoAdvance(2);
  assert.equal(session.state.autoAdvance, 2);
  session.setTempoScale(0.5, 6);
  assert.equal(session.state.tempoScale, 0.5);
  assert.equal(session.state.paused, true);
  checkState(session, chart);
  session.resume(7);
  assert.deepEqual(upcoming(session).map((next) => next.id), [1, 2, 1, 2, 1], 'where play was put');
  assert.deepEqual(session.handle(match(2), 8), [], 'and the jump is not forgotten: a match from down the queue is not believed yet');
  assert.deepEqual(types(session.handle(unclear(1), 9)), ['unclear']);
  assert.deepEqual(types(session.handle(unclear(1), 10)), ['unclear', 'advance'], 'the number of tries set while paused holds');
  checkState(session, chart);

  // Play-along: where a seek put play while paused is where resume counts in to.
  const beats = evenChart(8, 0.5);
  const timed = createSession(beats, { mode: 'tempo', latency: 0.08 });
  timed.start(10);
  timed.tick(11);
  timed.pause(11);
  timed.seek(4, 12);
  assert.equal(timed.state.paused, true);
  near(timed.state.songTime, 2 - 2 - NOTICE, 'the song stands before the count-in to the step sought');
  assert.deepEqual(timed.tick(13), [], 'which does not run while paused');
  timed.setTempoScale(0.5, 14);
  near(timed.state.songTime, 2 - 2 - NOTICE, 'the song stands still whatever the tempo is set to');
  checkState(timed, beats);
  timed.resume(20);
  near(timed.state.songTime, 2 - 2 - NOTICE / 2, 'resume sets the clock by the tempo there is then');
  const counted = timed.tick(20);
  expectBeats(counted, [[1, 20.15]]);
  assert.deepEqual([counted[0].step, counted[0].of], [4, 4]);
  const [event] = others(timed.handle(match(4), 20.15 + 4 + 0.08));
  assert.equal(event.status, 'hit');
  near(event.offset, 0, 'four beats of a second each, at half the tempo');
  checkState(timed, beats);

  // A session that was done and runs again after a seek is not paused, whatever went before.
  const done = createSession(evenChart(2));
  done.start(0);
  done.pause(1);
  done.resume(2);
  done.handle(match(0), 3);
  done.handle(match(1), 4);
  done.seek(0, 5);
  assert.deepEqual([done.state.running, done.state.paused, done.state.done], [true, false, false]);
  assert.equal(done.target().id, 0);
});

// ----------------------------------------------------------- the summary

test('the summary gives the accuracy of each section and the steps that cost the most', () => {
  const chart = evenChart(9, 1, { sections: [['Intro', 0], ['Verse 1', 3], ['Chorus', 6]] });
  const session = createSession(chart);
  session.start(0);
  // For each step: wrong strikes made on it, then how it ended.
  const played = [[0, 'hit'], [2, 'hit'], [0, 'hit'], [0, 'skip'], [1, 'hit'], [0, 'hit'], [3, 'skip'], [0, 'hit'], [0, 'hit']];
  let events = [];
  played.forEach(([wrongs, ending], step) => {
    for (let i = 0; i < wrongs; i++) session.handle(wrong(step), step);
    events = ending === 'skip' ? session.skip(step) : session.handle(match(step), step);
  });
  assert.deepEqual(events[1], {
    type: 'done',
    step: 8,
    summary: {
      steps: 9,
      played: 9,
      hits: 7,
      early: 0,
      late: 0,
      misses: 0,
      skipped: 2,
      unconfirmed: 0,
      wrong: 6,
      accuracy: 7 / 15,
      bestStreak: 2,
      sections: [
        { section: 0, label: 'Intro', name: 'Intro', played: 3, hits: 3, unconfirmed: 0, wrong: 2, accuracy: 3 / 5 },
        { section: 1, label: 'Verse 1', name: 'Verse 1', played: 3, hits: 2, unconfirmed: 0, wrong: 1, accuracy: 2 / 4 },
        { section: 2, label: 'Chorus', name: 'Chorus', played: 3, hits: 2, unconfirmed: 0, wrong: 3, accuracy: 2 / 6 },
      ],
      trouble: [
        { step: 6, wrong: 3, misses: 1 },
        { step: 1, wrong: 2, misses: 0 },
        { step: 3, wrong: 0, misses: 1 },
        { step: 4, wrong: 1, misses: 0 },
      ],
    },
  });
  assert.equal(events[1].summary.accuracy, session.state.stats.accuracy);
});

test('the summary keeps unconfirmed steps apart, section by section, and lists them as trouble', () => {
  const chart = evenChart(9, 1, { sections: [['Intro', 0], ['Verse 1', 3], ['Chorus', 6]] });
  const session = createSession(chart, { autoAdvance: 2 });
  session.start(0);
  session.handle(match(0), 0);
  session.pass(1);
  session.handle(wrong(2), 2);
  session.handle(match(2), 2);
  // Step 3 is left after two unclear strikes, step 4 skipped, step 5 jumped over by the match for step 6.
  session.handle(unclear(3), 3);
  session.handle(unclear(3), 3.5);
  session.skip(4);
  session.handle(match(6, { skipped: [5] }), 5);
  session.handle(wrong(7), 6);
  session.handle(wrong(7), 6);
  session.handle(unclear(7), 6);
  session.pass(7);
  const events = session.handle(match(8), 8);
  assert.deepEqual(statuses(session), ['hit', 'unconfirmed', 'hit', 'unconfirmed', 'skipped', 'unconfirmed', 'hit', 'unconfirmed', 'hit']);
  assert.deepEqual(events[1], {
    type: 'done',
    step: 8,
    summary: {
      steps: 9,
      played: 9,
      hits: 4,
      early: 0,
      late: 0,
      misses: 0,
      skipped: 1,
      unconfirmed: 4,
      wrong: 3,
      accuracy: 4 / 12,
      bestStreak: 1,
      sections: [
        { section: 0, label: 'Intro', name: 'Intro', played: 3, hits: 2, unconfirmed: 1, wrong: 1, accuracy: 2 / 4 },
        { section: 1, label: 'Verse 1', name: 'Verse 1', played: 3, hits: 0, unconfirmed: 2, wrong: 0, accuracy: 0 },
        { section: 2, label: 'Chorus', name: 'Chorus', played: 3, hits: 2, unconfirmed: 1, wrong: 2, accuracy: 2 / 5 },
      ],
      // A step left unconfirmed counts as a step missed does; the unclear strikes at it are nobody's trouble.
      trouble: [
        { step: 7, wrong: 2, misses: 1 },
        { step: 1, wrong: 0, misses: 1 },
        { step: 2, wrong: 1, misses: 0 },
        { step: 3, wrong: 0, misses: 1 },
        { step: 4, wrong: 0, misses: 1 },
      ],
    },
  });
  assert.equal(events[1].summary.accuracy, session.state.stats.accuracy);
  assert.equal(session.state.stats.unconfirmed, 4);

  // Round a loop, the times a step was left unconfirmed add up like the times it was missed or skipped.
  const looped = createSession(chart, { autoAdvance: 1, loop: { from: 1, to: 2 } });
  looped.start(0);
  looped.pass(1);
  const first = looped.handle(match(2), 2)[1].summary;
  assert.deepEqual([first.unconfirmed, first.hits, first.trouble], [1, 1, [{ step: 1, wrong: 0, misses: 1 }]]);
  // The second pass: step 1 left after its one unclear strike, step 2 skipped. The third: step 1 jumped over.
  looped.handle(unclear(1), 3);
  assert.equal(looped.skip(4)[1].pass, 2);
  const third = looped.handle(match(2, { skipped: [1] }), 5)[2].summary;
  assert.deepEqual([third.unconfirmed, third.hits], [1, 1], 'the summary is of the pass just finished');
  assert.deepEqual(third.trouble, [{ step: 1, wrong: 0, misses: 3 }, { step: 2, wrong: 0, misses: 1 }], 'the trouble of every pass');
  const intro = { section: 0, label: 'Intro', name: 'Intro', played: 2, hits: 1, unconfirmed: 1, wrong: 0, accuracy: 0.5 };
  assert.deepEqual(third.sections, [intro]);
});

test('the streak: every way a step is left unconfirmed ends it, and an unclear strike does not', () => {
  const chart = evenChart(12);
  const session = createSession(chart, { autoAdvance: 2 });
  const { stats } = session.state;
  const streaks = () => [stats.streak, stats.bestStreak];
  session.start(0);
  for (const id of [0, 1, 2]) session.handle(match(id), 1);
  assert.deepEqual(streaks(), [3, 3]);
  session.handle(unclear(3), 2);
  assert.deepEqual(streaks(), [3, 3], 'an unclear strike is no mistake of the player');
  session.handle(match(3), 3);
  assert.deepEqual(streaks(), [4, 4], 'and the step struck after it carries the streak on');
  session.pass(4);
  assert.deepEqual(streaks(), [0, 4], 'a step passed');
  for (const id of [5, 6]) session.handle(match(id), 5);
  assert.deepEqual(streaks(), [2, 4]);
  session.handle(unclear(7), 6);
  assert.deepEqual(streaks(), [2, 4]);
  session.handle(unclear(7), 6.5);
  assert.deepEqual(streaks(), [0, 4], 'a step left after its unclear strikes');
  session.handle(match(8), 7);
  assert.deepEqual(streaks(), [1, 4]);
  session.handle(match(10, { skipped: [9] }), 8);
  assert.deepEqual(streaks(), [1, 4], 'a step jumped over: the streak starts again at the step matched');
  const [, done] = session.handle(match(11), 9);
  assert.deepEqual([...streaks(), done.summary.bestStreak], [2, 4, 4]);
  checkState(session, chart);

  // In play-along mode as well: mistimed steps aside, a hit after a step left unconfirmed starts at one.
  const timed = playAlong(evenChart(6, 1));
  timed.handle(match(0), 100.08);
  timed.handle(match(1), 101.08);
  timed.handle(unclear(2), 101.9);
  assert.equal(timed.state.stats.streak, 2);
  timed.pass(102);
  assert.equal(timed.state.stats.streak, 0);
  timed.handle(match(4, { skipped: [3] }), 104.08);
  assert.deepEqual([timed.state.stats.streak, timed.state.stats.bestStreak], [1, 2]);
});

test('the summary names each section as the chart does, so that sections sharing a label can be told apart', () => {
  // As chart.js names the sections of a song whose chorus comes back: the label is shared, the name is not.
  const chart = evenChart(8, 1, { sections: [['Chorus', 0], ['Verse 1', 2], ['Chorus', 4], ['Chorus', 6]] });
  ['Chorus 1', 'Verse 1', 'Chorus 2', 'Chorus 3'].forEach((name, i) => {
    chart.sections[i].name = name;
  });
  const session = createSession(chart);
  session.start(0);
  let events = [];
  for (let step = 0; step < 8; step++) events = session.handle(match(step), step);
  const rows = events[1].summary.sections;
  assert.deepEqual(rows.map((row) => [row.section, row.label, row.name]), [
    [0, 'Chorus', 'Chorus 1'],
    [1, 'Verse 1', 'Verse 1'],
    [2, 'Chorus', 'Chorus 2'],
    [3, 'Chorus', 'Chorus 3'],
  ]);
  assert.equal(new Set(rows.map((row) => row.name)).size, rows.length, 'no two rows read alike');

  // The summary of a pass of a loop names its sections the same way.
  const looped = createSession(chart, { loop: { from: 4, to: 7 } });
  looped.start(0);
  for (const step of [4, 5, 6, 7]) events = looped.handle(match(step), step);
  assert.deepEqual(events[1].summary.sections.map((row) => row.name), ['Chorus 2', 'Chorus 3']);

  // A name is text whatever the chart holds, and the label where the chart gives no name.
  chart.sections[0].name = 5;
  chart.sections[1].name = null;
  delete chart.sections[2].name;
  chart.sections[3].name = '';
  const odd = createSession(chart);
  odd.start(0);
  for (let step = 0; step < 8; step++) events = odd.handle(match(step), step);
  assert.deepEqual(events[1].summary.sections.map((row) => row.name), ['5', 'Verse 1', 'Chorus', '']);
});

test('the summary lists at most five steps, the worst first and the earlier of equals first', () => {
  const chart = evenChart(8);
  const session = createSession(chart);
  session.start(0);
  let events = [];
  [1, 5, 2, 0, 4, 3, 2, 6].forEach((wrongs, step) => {
    for (let i = 0; i < wrongs; i++) session.handle(wrong(step), step);
    events = session.handle(match(step), step);
  });
  assert.deepEqual(events[1].summary.trouble.map((entry) => [entry.step, entry.wrong]), [[7, 6], [1, 5], [4, 4], [5, 3], [2, 2]]);
});

test('the summary counts mistimed and missed steps in play-along mode', () => {
  const chart = evenChart(5, 1, { sections: [['A', 0], ['B', 3]] });
  const session = playAlong(chart);
  session.handle(match(0), 100.08);
  session.handle(match(1), 101.08 + 0.3);
  session.tick(102.5);
  session.handle(match(3), 103.08 - 0.3);
  session.handle(wrong(4), 103.5);
  const events = session.tick(104.6);
  assert.deepEqual(types(events), ['miss', 'done']);
  const { summary } = events[1];
  assert.deepEqual(
    [summary.played, summary.hits, summary.early, summary.late, summary.misses, summary.skipped, summary.wrong],
    [5, 1, 1, 1, 2, 0, 1],
  );
  near(summary.accuracy, 1 / 6, 'accuracy');
  assert.deepEqual(summary.sections, [
    { section: 0, label: 'A', name: 'A', played: 3, hits: 1, unconfirmed: 0, wrong: 0, accuracy: 1 / 3 },
    { section: 1, label: 'B', name: 'B', played: 2, hits: 0, unconfirmed: 0, wrong: 1, accuracy: 0 },
  ]);
  assert.deepEqual(summary.trouble, [{ step: 4, wrong: 1, misses: 1 }, { step: 2, wrong: 0, misses: 1 }]);
});

test('the summary leaves out sections in which nothing was tried, and steps of no section', () => {
  const chart = evenChart(8, 1, { sections: [['A', 0], ['B', 2], ['C', 4], ['D', 6]] });
  chart.steps[6].section = 17;
  chart.steps[7].section = 'length';
  const session = createSession(chart);
  session.start(0);
  session.handle(match(0), 1);
  session.handle(match(1), 1);
  session.seek(4, 2);
  session.handle(wrong(4), 3);
  let events = [];
  for (const step of [4, 5, 6, 7]) events = session.handle(match(step), 4);
  const { summary } = events[1];
  assert.deepEqual(summary.sections.map((section) => section.label), ['A', 'C']);
  assert.deepEqual([summary.steps, summary.played, summary.hits], [8, 6, 6]);

  const tried = createSession(evenChart(6, 1, { sections: [['A', 0], ['B', 2], ['C', 4]] }));
  tried.start(0);
  tried.handle(match(0), 1);
  tried.handle(match(1), 1);
  tried.handle(wrong(2), 2);
  tried.seek(4, 3);
  tried.handle(match(4), 4);
  assert.deepEqual(tried.handle(match(5), 4)[1].summary.sections, [
    { section: 0, label: 'A', name: 'A', played: 2, hits: 2, unconfirmed: 0, wrong: 0, accuracy: 1 },
    { section: 1, label: 'B', name: 'B', played: 0, hits: 0, unconfirmed: 0, wrong: 1, accuracy: 0 },
    { section: 2, label: 'C', name: 'C', played: 2, hits: 2, unconfirmed: 0, wrong: 0, accuracy: 1 },
  ], 'a section with nothing but wrong strikes in it was tried');

  const unlabelled = evenChart(4, 1, { sections: [['A', 0], ['B', 2]] });
  unlabelled.sections = [{}, { label: 7 }];
  const odd = createSession(unlabelled);
  odd.start(0);
  for (let step = 0; step < 4; step++) events = odd.handle(match(step), 1);
  assert.deepEqual(events[1].summary.sections.map((section) => [section.label, section.name]), [['', ''], ['7', '7']], 'always text');

  delete chart.sections;
  const plain = createSession(chart);
  plain.start(0);
  for (let step = 0; step < 8; step++) events = plain.handle(match(step), 1);
  assert.deepEqual(events[1].summary.sections, []);
});

// ------------------------------------------------------------ robustness

test('an empty chart is done as soon as it is started', () => {
  for (const mode of ['wait', 'tempo']) {
    for (const deliver of ['tick', 'handle', 'skip']) {
      const session = createSession({ steps: [], sections: [], duration: 0 }, { mode });
      assert.equal(session.state.done, false);
      assert.deepEqual(session.tick(0), [], 'nothing before start');
      session.start(5);
      assert.equal(session.state.done, true);
      assert.equal(session.state.running, false);
      assert.equal(session.target(), null);
      const events = deliver === 'tick' ? session.tick(6) : deliver === 'handle' ? session.handle(match(0), 6) : session.skip(6);
      const counts = { steps: 0, played: 0, hits: 0, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0 };
      const summary = { ...counts, accuracy: 1, bestStreak: 0, sections: [], trouble: [] };
      assert.deepEqual(events, [{ type: 'done', step: null, summary }], `${mode}: delivered once, by ${deliver}`);
      assert.deepEqual([...session.tick(7), ...session.handle(match(0), 7), ...session.skip(7)], []);
      session.seek(3, 8);
      session.setLoop({ from: 0, to: 2 });
      session.setTempoScale(0.5, 9);
      session.start(10);
      assert.equal(session.state.done, true);
      assert.equal(session.state.position, 0);
      assert.equal(session.state.loop, null);
      assert.deepEqual(session.tick(11), []);
    }
  }
});

// Drives a session through every call, with whatever the chart holds; returns when it is done.
function exercise(chart, options) {
  const session = createSession(chart, options);
  session.seek(1, 0);
  session.setLoop({ from: 0, to: 1 });
  session.setLoop(null);
  session.start(0);
  for (let i = 0; i < 400 && !session.state.done; i++) {
    const now = i * 0.05;
    const target = session.target();
    session.tick(now);
    if (i % 7 === 3 && target) session.handle({ type: 'match', id: target.id, time: now, onsetTime: now }, now);
    if (i % 11 === 5) session.handle({ type: 'wrong', id: session.state.position, notes: [1, 'x', null] }, now);
    if (i % 13 === 6) session.setTempoScale(0.5 + (i % 3) / 2, now);
    if (i % 17 === 9) session.handle({ type: 'unclear', id: session.state.position, notes: [2, 'x', null] }, now);
    const next = target && target.then[0];
    if (i % 19 === 4 && next) session.handle({ type: 'match', id: next.id, skipped: [target.id, 'x', null] }, now);
    if (i % 23 === 11) session.setAutoAdvance(i % 3);
    if (i === 30) session.pause(now);
    if (i === 33) session.resume(now);
    if (i % 89 === 88) session.pass(now);
    if (i % 97 === 96) session.skip(now);
  }
  return session;
}

test('a chart that is missing things does not throw or hang', () => {
  const oddCharts = [
    null,
    undefined,
    {},
    'chart',
    { steps: 'x' },
    { steps: [null, undefined, {}, { time: 'x', notes: 'y', held: 'z' }, { notes: [null, { midi: 'a' }, { midi: 61 }, 7] }] },
    { steps: [{ time: 3 }, { time: NaN }, { time: 1 }, { time: 2 }, {}, { time: 0.5 }, { time: Infinity }, { time: -4 }] },
    {
      steps: [{ time: 0 }, { time: 0 }, { time: 0 }, { time: 0 }],
      song: { tempo: [{ tick: 0, bpm: 0 }], timeSignatures: [{ tick: 0, den: -4 }] },
    },
    {
      steps: [{ time: 1, beat: NaN, tick: 'x', section: -1 }],
      sections: 'none',
      song: { tempo: 'fast', timeSignatures: [null] },
      duration: NaN,
    },
    { steps: [{ time: 0, notes: [{ midi: 60 }], also: 'w' }, { time: 1, also: [null, 'a', 5, 5] }, { time: 2, also: { length: 2 } }] },
  ];
  for (const chart of oddCharts) {
    for (const mode of ['wait', 'tempo']) {
      const session = exercise(chart, { mode });
      const label = `${mode}: ${JSON.stringify(chart)}`;
      assert.ok(Number.isFinite(session.state.songTime), `${label}: song time ${session.state.songTime}`);
      assert.ok(Number.isFinite(session.state.stats.accuracy), `${label}: accuracy`);
      if (mode === 'tempo') assert.equal(session.state.done, true, `${label}: play-along gets to the end by itself`);
    }
  }
  // Play started at step 1 of the chart whose times are out of order: every step from there was finished.
  const unsorted = exercise(oddCharts[6], { mode: 'tempo' });
  assert.deepEqual(unsorted.state.results.map((result) => result.status === 'pending'), [true, ...Array(7).fill(false)]);

  // Round a loop played in time, the bars are read off whatever the chart says of them: the loop goes on coming round.
  for (const chart of oddCharts) {
    const session = createSession(chart, { mode: 'tempo', countInBeats: 0, loop: { from: 0, to: 2 } });
    session.start(0);
    let rounds = 0;
    for (let i = 0; i < 400; i++) {
      const target = session.target();
      const events = [...session.tick(i * 0.05), ...(i % 7 === 3 && target ? session.handle(match(target.id), i * 0.05) : [])];
      rounds += events.filter((event) => event.type === 'loop').length;
    }
    const label = `in a loop: ${JSON.stringify(chart)}`;
    assert.ok(Number.isFinite(session.state.songTime), `${label}: song time ${session.state.songTime}`);
    if (session.state.done) assert.equal(session.state.results.length, 0, `${label}: only a chart with no steps is ever done`);
    else assert.ok(rounds >= 5 && rounds <= 60, `${label}: the loop came round ${rounds} times in 20 s`);
  }
});

test('a pass of the loop is rated on its own steps, whatever was played before the loop', () => {
  const session = createSession(evenChart(6, 1));
  session.start(0);
  session.handle(wrong(0), 1);
  session.handle(match(0), 2);
  session.handle(match(1), 3);
  session.setLoop({ from: 2, to: 3 }, 4);
  session.handle(match(2), 5);
  const [, round] = session.handle(match(3), 6);
  assert.equal(round.type, 'loop');
  const { steps, played, hits, wrong: wrongStrikes, accuracy } = round.summary;
  assert.deepEqual({ steps, played, hits, wrongStrikes, accuracy }, { steps: 2, played: 2, hits: 2, wrongStrikes: 0, accuracy: 1 });
  assert.equal(session.state.stats.accuracy, 2 / 3, 'the stats still hold the two steps and the wrong strike before the loop');
});

test('a step with no time, or a time before that of the step before it, is taken to fall with that step', () => {
  const chart = evenChart(5, 1);
  chart.steps[2].time = NaN;
  chart.steps[3].time = 0.5;
  const waiting = createSession(chart);
  waiting.start(0);
  const stoodAt = [0, 1, 2, 3, 4].map((step) => {
    const { songTime } = waiting.state;
    waiting.handle(match(step), step);
    return songTime;
  });
  assert.deepEqual(stoodAt, [0, 1, 1, 1, 4]);

  const session = playAlong(chart);
  const offsets = [100, 101, 101, 101, 104].map((due, step) => session.handle(match(step), due + 0.08)[0].offset);
  offsets.forEach((offset, step) => near(offset, 0, `step ${step}`));
});

test('a time that is missing, not a number or earlier than the last is read as the latest one seen', () => {
  const chart = evenChart(6, 1);
  const session = playAlong(chart);
  session.tick(102);
  assert.equal(session.state.songTime, 2);
  for (const now of [101, NaN, undefined, null, '103', -Infinity, Infinity, {}]) {
    session.tick(now);
    assert.equal(session.state.songTime, 2, `tick(${String(now)})`);
    session.handle(wrong(session.state.position), now);
    session.setTempoScale(1, now);
    assert.equal(session.state.songTime, 2, `after ${String(now)}`);
  }
  session.tick(102.5);
  assert.equal(session.state.songTime, 2.5);
  checkState(session, chart);

  const unclocked = createSession(chart, { mode: 'tempo', countInBeats: 0 });
  unclocked.start();
  assert.equal(unclocked.state.running, true);
  unclocked.tick();
  assert.equal(unclocked.state.songTime, 0, 'a session never given a time stands at its start');
  unclocked.tick(-50);
  assert.equal(unclocked.state.songTime, 0, 'and the first time it is given cannot be before that');
  unclocked.tick(0.5);
  assert.equal(unclocked.state.songTime, 0.5, 'for it started at time 0');
});

// The numbers in `value`, however deep, that are NaN or infinite: where each is found.
function strayNumbers(value, path = 'it') {
  if (typeof value === 'number') return Number.isFinite(value) ? [] : [`${path} is ${value}`];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => strayNumbers(inner, `${path}.${key}`));
}

test('a time further from 0 than any clock gets is read as 1e300 on that side: nothing worked out from it is past all numbers', () => {
  const chart = evenChart(6, 1);
  // Started at one end of all numbers and struck at the other: the difference of the two times is past them.
  const session = createSession(chart, { mode: 'tempo', countInBeats: 0 });
  session.start(-1e308);
  const events = session.handle(match(0, { time: 1, onsetTime: 1 }), 1e308);
  assert.deepEqual(events, [{ type: 'advance', step: 0, status: 'late', offset: 2e300 }], 'from -1e300 to 1e300');
  assert.equal(session.state.songTime, 2e300);
  assert.deepEqual(session.state.results[0], { status: 'late', offset: 2e300, wrong: 0, unclear: 0 });
  checkState(session, chart);

  // At twice the tempo, the song time of a time as large as numbers get is twice that.
  const fast = createSession(chart, { mode: 'tempo', countInBeats: 0 });
  fast.start(0);
  fast.setTempoScale(2, 0);
  assert.deepEqual(types(fast.tick(1e308)), [...Array(6).fill('miss'), 'done']);
  assert.equal(fast.state.songTime, 2e300);
  checkState(fast, chart);

  // What a session makes of such a time is what it makes of 1e300, to the last number.
  const twins = (options, far, read) => {
    const [one, two] = [far, read].map((time) => {
      const twin = createSession(chart, options);
      twin.start(-time);
      const first = twin.handle(match(twin.state.position, { time: 7.05, onsetTime: 7 }), -time);
      twin.setTempoScale(0.1, -time);
      return { first, then: twin.tick(time), last: twin.handle(match(twin.state.position), time), state: twin.state };
    });
    assert.deepEqual(one, two, `${JSON.stringify(options)}: ${far} is read as ${read}`);
    assert.deepEqual(strayNumbers(one), [], `${JSON.stringify(options)}, ${far}`);
  };
  for (const far of [1e300, 1.5e300, 1e301, 1e308, Number.MAX_VALUE]) {
    for (const mode of ['wait', 'tempo']) {
      for (const countInBeats of [0, 4]) {
        twins({ mode, countInBeats }, far, 1e300);
        twins({ mode, countInBeats, loop: { from: 1, to: 3 }, tempoScale: 4 }, far, 1e300);
      }
    }
  }
  twins({ mode: 'tempo' }, 1e299, 1e299);

  // Calls of every kind at times from one end of all numbers to the other, in any order: every number that comes
  // back, and every number in the state, is finite.
  const times = [-Number.MAX_VALUE, -1e308, -1e301, -1e300, -1e299, -1e150, -1, 0, 1, 1e150, 1e299, 1e300, 1e301, 1e308, Number.MAX_VALUE];
  for (let seed = 1; seed <= 60; seed++) {
    const random = rng(seed * 4099);
    const any = (list) => list[Math.floor(random() * list.length)];
    const options = {
      mode: any(['wait', 'tempo', 'tempo']),
      countInBeats: any([0, 4, 1]),
      tempoScale: any([0.1, 1, 4]),
      loop: any([null, null, { from: 1, to: 3 }, { from: 2, to: 2 }]),
      latency: any([undefined, 0, 0.35]),
    };
    const wild = createSession(chart, options);
    const label = `seed ${seed}, ${JSON.stringify(options)}`;
    const said = [];
    wild.start(any(times));
    for (let i = 0; i < 80; i++) {
      const now = any(times);
      const { position } = wild.state;
      const roll = random();
      const heard = { time: any(times), onsetTime: any(times) };
      if (roll < 0.25) said.push(...wild.tick(now));
      else if (roll < 0.5) said.push(...wild.handle(match(any([position, position, position + 1]), heard), now));
      else if (roll < 0.6) said.push(...wild.handle(wrong(position, [60 + ((position + 5) % 6)]), now));
      else if (roll < 0.66) wild.setTempoScale(any([0.1, 0.5, 4]), now);
      else if (roll < 0.72) wild.seek(Math.floor(random() * 6), now);
      else if (roll < 0.78) wild.setLoop(any([null, { from: 0, to: 5 }, { from: 4, to: 1 }]), now);
      else if (roll < 0.84) wild.pause(now);
      else if (roll < 0.9) wild.resume(now);
      else if (roll < 0.95) said.push(...wild.skip(now));
      else wild.start(now);
      assert.deepEqual(strayNumbers({ said, state: wild.state }), [], `${label}: after call ${i}`);
    }
    checkState(wild, chart, label);
  }
});

test('play along: a time far beyond any session does not hang a loop, and play goes on from there', () => {
  const cases = [];
  for (const now of [1e9, 1e17, 1e300, 1e308]) {
    for (const countInBeats of [0, 4]) {
      for (const tempoScale of [1, 4]) cases.push({ now, countInBeats, tempoScale });
    }
  }
  // The calls are made in a process of its own with a time limit, so that a session that hangs
  // fails this test instead of stalling the run.
  const script = `
    import { createSession } from ${JSON.stringify(new URL('../session.js', import.meta.url).href)};
    const steps = [0, 0.5, 1, 1.5, 2, 2.5].map((time, index) => {
      const place = { index, time, tick: index * 480, bar: 1 + Math.floor(index / 4), beat: 1 + (index % 4) };
      return { ...place, notes: [{ midi: 60 + index }], held: [], section: 0 };
    });
    const chart = { steps, sections: [], duration: 3 };
    const outcomes = ${JSON.stringify(cases)}.map(({ now, countInBeats, tempoScale }) => {
      const session = createSession(chart, { mode: 'tempo', loop: { from: 1, to: 4 }, countInBeats, tempoScale });
      session.start(100);
      const events = session.tick(now).map((event) => event.type);
      const { running, position, songTime } = session.state;
      // A minute on, the count-in is over, where there is one.
      const next = session.handle({ type: 'match', id: position }, now + 60).map((event) => event.type);
      return { events, running, position, songTime, next };
    });
    console.log(JSON.stringify(outcomes));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { encoding: 'utf8', timeout: 30000 });
  assert.equal(run.error, undefined, 'every call came back');
  assert.equal(run.status, 0, run.stderr);
  JSON.parse(run.stdout).forEach(({ events, running, position, songTime, next }, i) => {
    const label = JSON.stringify(cases[i]);
    const rounds = events.filter((type) => type === 'loop').length;
    assert.ok(events.filter((type) => type === 'miss').length >= 4, `${label}: the pass being played was given up`);
    assert.ok(rounds >= 1 && rounds <= 2, `${label}: the loop came round ${rounds} times`);
    assert.ok(events.length <= 20, `${label}: ${events.length} events`);
    assert.equal(running, true, label);
    assert.ok(position >= 1 && position <= 4, `${label}: position ${position}`);
    // A song time that is not a number comes over as null.
    assert.ok(Number.isFinite(songTime) && songTime < 3, `${label}: the song is in the loop, at ${songTime}`);
    assert.ok(next.includes('advance'), `${label}: play goes on`);
  });
});

test('no call throws without its arguments', () => {
  for (const mode of ['wait', 'tempo']) {
    const session = createSession(evenChart(3), { mode });
    for (let round = 0; round < 2; round++) {
      session.handle();
      session.tick();
      session.skip();
      session.seek();
      session.setLoop();
      session.setTempoScale();
      session.target();
      session.pause();
      session.resume();
      session.setAutoAdvance();
      session.start();
    }
    assert.equal(session.state.running, true);
    assert.equal(session.state.position, 1, `${mode}: the one skip after start`);
    assert.equal(session.state.paused, false, `${mode}: paused and taken up again`);
    assert.deepEqual(others(session.pass()), [unconfirmedEvent(1)], `${mode}: and a pass`);
  }
  assert.equal(createSession().state.done, false);
});

test('steps played before a jump back are played again, not counted twice', () => {
  const chart = evenChart(6);
  const session = createSession(chart);
  session.start(0);
  for (const step of [0, 1, 2, 3]) session.handle(match(step), 1);
  session.setLoop({ from: 1, to: 2 });
  assert.equal(session.state.position, 1);
  assert.equal(session.state.stats.hits, 1, 'everything from the new position on is to be played again');
  session.handle(match(1), 2);
  session.setLoop(null);
  for (const step of [2, 3]) session.handle(match(step), 3);
  assert.equal(session.state.stats.hits, 4);
  checkState(session, chart);
});

test('play along: the delay can be handed on from an earlier session', () => {
  const chart = evenChart(8, 1);
  const session = playAlong(chart, { latency: 0.25 });
  assert.equal(session.state.latency, 0.25);
  const [event] = session.handle(match(0), 100.25);
  near(event.offset, 0, 'judged with the delay handed on');
  session.handle(match(1), 101.1);
  assert.equal(session.state.latency, 0.25, 'until this session has measured its own');
  session.handle(match(2), 102.1);
  near(session.state.latency, 0.1, 'the median of 250, 100 and 100 ms');
  assert.equal(createSession(chart, { latency: 2 }).state.latency, 0.35);
  assert.equal(createSession(chart, { latency: -1 }).state.latency, 0);
  for (const given of [0, 0.25, 2, -1]) {
    assert.equal(createSession(chart, { latency: given }).state.latencyKnown, true, `${given} is taken as known`);
  }
  for (const odd of [NaN, 'x', null, undefined, Infinity]) {
    const { latency, latencyKnown } = createSession(chart, { latency: odd }).state;
    assert.deepEqual([latency, latencyKnown], [0.08, false], `${String(odd)} is no delay: the session has to find it out`);
  }

  // What is worth handing on is a delay that was measured or given, not the guess of a session that found out nothing.
  const short = createSession(chart, { mode: 'tempo', countInBeats: 0 });
  short.start(100);
  short.handle(match(0), 100.3);
  short.handle(match(1), 101.3);
  assert.deepEqual([short.state.latency, short.state.latencyKnown], [0.08, false], 'two strikes: still the guess');
  short.handle(match(2), 102.3);
  near(short.state.latency, 0.3, 'three strikes: the delay');
  assert.equal(short.state.latencyKnown, true);
});

// --------------------------------------------------------- whole sessions

// The length in seconds of the whole bars a loop spans, read off the chart's list of bars: from
// the last bar line at or before its first step to the first one after its last. A pickup bar is
// the end of a whole bar, so the bar line before it lies a whole bar before the one after it.
function barsSpanned(chart, { from, to }) {
  const lines = chart.bars.map((bar) => bar.time);
  if (chart.bars[0].number === 0) {
    const { num, den } = chart.bars[1];
    lines[0] = lines[1] - num * (60 / chart.song.tempo[0].bpm) * (4 / den);
  }
  const start = Math.max(...lines.filter((time) => time <= chart.steps[from].time + 1e-6));
  const end = Math.min(...lines.filter((time) => time > chart.steps[to].time + 1e-6));
  return end - start;
}

const EVENT_TYPES = ['advance', 'miss', 'wrong', 'unclear', 'repeat', 'loop', 'done', 'countin', 'target', 'again'];
// The calls that return events. Every other call returns nothing.
const RETURNS_EVENTS = ['handle', 'tick', 'skip', 'pass'];
// The calls that do nothing at all while play is paused: those, and the two that only start play and stop it.
const IDLE_WHEN_PAUSED = [...RETURNS_EVENTS, 'start', 'pause'];

// What a call returned, as a list of events: the list itself, or none for the calls that return nothing.
function eventsOf(kind, result, label) {
  if (RETURNS_EVENTS.includes(kind)) assert.ok(Array.isArray(result), `${label}: ${kind} returns its events`);
  else assert.equal(result, undefined, `${label}: ${kind} returns nothing`);
  return result ?? [];
}

// Follows a session call by call and asserts what must hold whatever the player does: play only
// moves forward except when the loop comes round or play is moved, the song keeps to the clock
// (and to the bar, round a loop played in time), every step is finished exactly once in each pass
// and in order, the beats of a count-in come in order and in the bar, each once and none too
// soon, no 'done' comes twice, and the state adds up. Every call returns what a call of its kind
// can give rise to and nothing else: a step ends the way the call or the event of the source says
// it does, a match is believed exactly when it is for the current step or for one down the queue
// of a source that is in step with play, wrong and unclear strikes are counted for the go at the
// step they were made at (an unclear one only if it was a try, and a wrong one that may have been
// the player going on only once the step has been struck), so is in wait mode one that brought some
// keys of a chord and none that was new, but nothing is that can only have been the step before
// once more, play moves on for tries exactly when it was asked to, the streak is what the events
// make it, nothing that was struck
// before the step counted in to could be has any effect, there is a target exactly from shortly
// before then, and while play is paused nothing changes but by the calls that move or set it.
// `counted` says whether play-along is counted in. check(kind, time, events, input) is told of
// every call: the time it was given, the events it returned and its first argument. `seen` counts
// what came by.
function createChecker(session, chart, label, counted = true) {
  const { state } = session;
  const waiting = state.mode === 'wait';
  const snapshot = () => {
    const { position, songTime, tempoScale: scale, running, paused, done, autoAdvance } = state;
    const delay = state.latencyKnown ? state.latency : 0;
    return { position, songTime, scale, running, paused, done, autoAdvance, delay, playing: running && !paused, stats: { ...state.stats } };
  };
  const seen = {
    // Events by type, and the steps finished by status.
    ...{ advance: 0, miss: 0, wrong: 0, unclear: 0, repeat: 0, loop: 0, done: 0, countin: 0, target: 0 },
    ...{ hit: 0, early: 0, late: 0, skipped: 0, unconfirmed: 0 },
    tooSoon: 0, // strikes made in a count-in, before they could count
    calledBack: 0, // the matches among them, for which the source had to be called back
    again: 0, // matches that were the strike of the step before
    noTry: 0, // unclear strikes that were no try
    found: 0, // strikes that brought a new key of a chord
    repeated: 0, // and those that brought none, and were a try
    lapsed: 0, // tries that added nothing, for one before them did not count any more
    letPass: 0, // wrong strikes that may have been the player going on
    charged: 0, // the times one was counted after all, the step having been struck
    inTime: 0, // the times a loop came round with no count-in
    auto: 0, // steps play moved on from by itself, for their unclear strikes
    passed: 0, // steps the player passed
    jumped: 0, // steps a match listed as skipped
    foundAgain: 0, // matches for a step behind the queue that were believed
    idle: 0, // calls that did nothing because play was paused
    resumed: 0, // the times play was taken up again
  };
  let before = snapshot();
  let still = null; // while paused: the whole state as the last call left it
  let now = null; // the latest time the session has taken in
  let cursor = state.position; // the step due to be finished next
  let strikes = { wrong: 0, unclear: 0 }; // counted at that step on this go at it
  let perhaps = null; // the keys of the last strike at it that may have been the player going on
  let tried = -Infinity; // when the last strike at it was made that was a try
  let counting = []; // and all that were, on this go: { at, faint }
  let heard = []; // the keys of it such strikes have brought on this go
  let begun = null; // and when the first of them was made
  let behind = null; // in wait mode the step play has gone on from: { step, status, keys, at, found }
  let ledTo = null; // the step counted in to, null when play was not counted in
  let told = true; // whether the source has a target, but for a pause
  // Whether the source is known to listen for the step play is on: not from when play is moved
  // until a match shows that it does, by being for that very step, or by a list of what it jumped
  // over that begins there (it names that step, and nothing that is not on the way to the step matched).
  let inStep = true;
  let streak = 0;
  let best = 0;
  let passes = 0;
  let lead = null; // the beat announced last of the count-in under way
  let finished = false;
  let quiet = 0; // ticks in a row that returned nothing
  // How long the count-in before the current step is in song time, the notice it starts with left out.
  const countInLength = ({ songTime, scale }) => chart.steps[state.position].time - songTime - (counted ? NOTICE * scale : 0);
  // When a strike the source reports was made, going by the time of the call.
  const madeAt = ({ time, onsetTime }) => now - (Number.isFinite(time - onsetTime) ? Math.min(1, Math.max(0, time - onsetTime)) : 0);
  // Play is counted in from here, where it is.
  const countedInTo = (step) => {
    ledTo = counted && !waiting ? step : null;
    told = ledTo === null;
  };
  const keysAt = (index) => chart.steps[index].notes.map((note) => note.midi);
  // Whether a strike of these keys can only have been the step before once more.
  const isBefore = (keys, input) => {
    if (!behind || !keys.length || madeAt(input) - behind.at > 3.5 + 1e-9) return false;
    const asked = keysAt(before.position);
    const there = heard.some((key) => !behind.keys.includes(key)); // a key only this step has was heard
    return keys.every((key) => behind.keys.includes(key)) && keys.some((key) => !asked.includes(key)) && !there;
  };
  const repeatOfBefore = (keys) => ({ type: 'repeat', step: behind.step, status: behind.status, notes: keys });
  // The step play was on and the steps queued behind it, in playing order: nine at most.
  const queueThen = () => {
    const { loop } = state;
    const queue = [];
    for (let step = before.position; step >= 0 && queue.length <= 8;) {
      queue.push(step);
      step = step < (loop ? loop.to : chart.steps.length - 1) ? step + 1 : loop ? loop.from : -1;
    }
    return queue;
  };

  // The steps behind those at which a player may be found again, in wait mode: as far as 30 s of song from the step play was on,
  // and no farther than the loop. (That it is no more than 128 of them makes no difference in the charts used here.)
  const farThen = () => {
    const end = state.loop ? state.loop.to : chart.steps.length - 1;
    const far = (step) => step.index > before.position + 8 && step.index <= end && step.time - chart.steps[before.position].time <= 30;
    return waiting ? chart.steps.filter(far).map((step) => step.index) : [];
  };

  // What the events of a call may be, going by its kind and its first argument: the count-in, the
  // loop coming round and the end aside, which follow from the rest. `tooSoon`: it tells of a
  // strike made before the step counted in to could be struck.
  function checkKind(kind, input, events, where, tooSoon) {
    const own = events.filter((event) => !['countin', 'target', 'loop', 'done'].includes(event.type));
    const advances = own.filter((event) => event.type === 'advance');
    const made = types(own);
    if (!before.playing) {
      assert.deepEqual(events, [], `${where}: nothing comes of a call while play is not under way`);
    } else if (kind === 'tick') {
      assert.ok(made.every((type) => type === 'miss') && !(waiting && made.length), `${where}: time only gives steps up, in play-along`);
    } else if (kind === 'skip' || kind === 'pass') {
      const status = kind === 'skip' ? 'skipped' : 'unconfirmed';
      assert.deepEqual(own, [{ type: 'advance', step: before.position, status, offset: null }], `${where}: the current step is ${status}`);
      if (kind === 'pass') seen.passed += 1;
    } else if (kind !== 'handle') {
      assert.deepEqual(events, [], `${where}: no events`);
    } else if (tooSoon) {
      assert.deepEqual(own, [], `${where}: struck while the beats were counted`);
      seen.tooSoon += 1;
    } else if (input && input.type === 'match' && !waiting && made.length === 1 && made[0] === 'again') {
      // The strike of the step before, which has all the keys of this one: play stays and nothing is counted.
      const at = before.position;
      const keys = (index) => chart.steps[index].notes.map((note) => note.midi);
      assert.ok(input.id === at && at > 0 && keys(at).every((key) => keys(at - 1).includes(key)), `${where}: no strike of the step before`);
      assert.deepEqual([state.position, state.stats], [before.position, before.stats], `${where}: play stays and nothing is counted`);
      inStep = true;
      seen.again += 1;
    } else if (input && input.type === 'match') {
      // A match for the current step is believed, and so is one for a step in its queue, which finishes
      // the steps on the way as well: but after play was moved, only once the source is in step with it.
      // How far down the queue the step matched is: 0 for the step play was on, -1 when it is not in the queue.
      const queue = queueThen();
      const far = queue.includes(input.id) ? [] : farThen();
      if (far.includes(input.id)) queue.push(...far);
      const ahead = queue.indexOf(input.id);
      const way = queue.slice(0, Math.max(ahead, 0));
      const lists = (step) => Array.isArray(input.skipped) && input.skipped.includes(step);
      // A list that shows the source in step: it jumped from the step play is on, and names nothing but steps on the way.
      const fromHere = lists(before.position) && input.skipped.every((entry) => way.includes(entry));
      // Behind the queue the player was found again: the list names every step that was passed over.
      const found = ahead > 8 && way.every(lists);
      const believed = ahead === 0 || (ahead > 0 && (inStep || fromHere) && (ahead <= 8 || found));
      seen.foundAgain += believed && found ? 1 : 0;
      const due = Array(believed ? ahead + 1 : 0).fill('advance');
      // The step play was on is struck, by this match or on the way: what may have been the player going on was a slip.
      if (perhaps && believed && !(ahead > 0 && lists(before.position))) {
        due.unshift('wrong');
        assert.deepEqual(own[0], { type: 'wrong', step: before.position, notes: perhaps }, `${where}: counted after all`);
        seen.charged += 1;
      }
      assert.deepEqual(made, due, `${where}: a match ${ahead} down the queue of a source ${inStep ? 'in' : 'not known to be in'} step`);
      inStep = inStep || believed;
      // The steps on the way are hits but for those the match lists; the step matched is timed in play-along.
      advances.forEach(({ step, status, offset }, i) => {
        if (i < advances.length - 1) {
          const listed = lists(step);
          assert.deepEqual([status, offset], [listed ? 'unconfirmed' : 'hit', null], `${where}: step ${step}, on the way`);
          seen.jumped += listed ? 1 : 0;
        } else {
          assert.equal(step, input.id, `${where}: the step matched comes last`);
          const timed = ['hit', 'early', 'late'].includes(status) && Number.isFinite(offset);
          assert.ok(waiting ? status === 'hit' && offset === null : timed, `${where}: the step matched is ${status}, ${offset} s off`);
        }
      });
    } else if (input && input.type === 'wrong') {
      // In play-along, a wrong strike may be let off as a step coming late.
      const meant = input.id == null || input.id === before.position;
      const keys = keysOf(input.notes);
      if (meant && isBefore(keys, input) && behind.found && behind.keys.length > 1) {
        assert.deepEqual(own, [repeatOfBefore(keys)], `${where}: a key of a chord found key by key, which its finder strikes whole`);
        return;
      }
      assert.ok(made.length <= 1 && (meant || !made.length) && (!waiting || !meant || made.length), `${where}: a wrong strike`);
      const mark = input.counted === false ? { counted: false } : {};
      if (made.length) assert.deepEqual(own[0], { type: 'wrong', step: before.position, notes: keysOf(input.notes), ...mark }, where);
    } else if (input && (input.type === 'unclear' || (input.type === 'progress' && waiting))) {
      const ofChord = input.type === 'progress';
      const keys = keysOf(ofChord ? input.have : input.notes);
      const finds = ofChord && keysOf(input.missing).length > 0 && keys.some((key) => !heard.includes(key));
      const meant = input.id == null || input.id === before.position;
      if (meant && !ofChord && isBefore(keys, input)) {
        assert.deepEqual(own, [repeatOfBefore(keys)], `${where}: the step before, struck once more`);
        return;
      }
      const told = own.length ? own[0].type : null;
      assert.equal(told, meant && !finds ? 'unclear' : null, `${where}: a strike counts for the step it names, unless it finds a key`);
      if (!meant) return;
      heard.push(...keys.filter((key) => keysAt(before.position).includes(key)));
      if (heard.length && begun === null) begun = madeAt(input);
      seen.found += finds ? 1 : 0;
      if (finds) return;
      const { tries } = own[0];
      const isTry = !(input.confidence < 0.1) && madeAt(input) - tried >= 0.4 - 1e-6;
      const mark = isTry ? {} : { counted: false };
      assert.deepEqual(own[0], { type: 'unclear', step: before.position, notes: keys, tries, ...mark }, where);
      if (isTry) tried = madeAt(input);
      seen.repeated += ofChord && isTry ? 1 : 0;
      // Play moves on by itself in wait mode only, when it was asked to, and at the very try that makes the number.
      const moves = isTry && waiting && before.autoAdvance > 0 && tries >= before.autoAdvance;
      const then = moves ? [{ type: 'advance', step: before.position, status: 'unconfirmed', offset: null }] : [];
      assert.deepEqual(own.slice(1), then, `${where}: try ${tries}, to move on after ${before.autoAdvance}`);
      seen.auto += moves ? 1 : 0;
    } else {
      assert.deepEqual(own, [], `${where}: an event of no known type`);
    }
  }

  function check(kind, time, events = [], input) {
    const where = `${label}: ${kind} at ${time}`;
    // A call the session ignores does not take its time in either, and setAutoAdvance is given none.
    const ignored =
      kind === 'seek' ? false
      : kind === 'start' ? before.running || before.done
      : kind === 'setLoop' ? state.position === before.position
      : kind === 'setTempoScale' ? !(before.playing && !waiting)
      : kind === 'resume' ? !before.paused
      : kind === 'setAutoAdvance' || !before.playing;
    if (before.paused && IDLE_WHEN_PAUSED.includes(kind)) {
      assert.deepEqual(events, [], `${where}: nothing comes of a call made while paused`);
      assert.equal(JSON.stringify(state), still, `${where}: nothing changes while paused`);
      seen.idle += 1;
      return;
    }
    let passed = 0;
    if (!ignored && Number.isFinite(time) && (now === null || time > now)) {
      passed = now === null ? 0 : time - now;
      now = time;
    }
    const moved = kind === 'seek' || (kind === 'setLoop' && state.position !== before.position);
    let jumped = moved || (kind === 'start' && !ignored);
    if (jumped) {
      cursor = state.position;
      strikes = { wrong: 0, unclear: 0 };
      tried = -Infinity;
      counting = [];
      heard = [];
      begun = null;
      behind = null;
      perhaps = null;
      lead = null;
      countedInTo(state.position);
    }
    if (moved) {
      streak = 0;
      inStep = false;
    }
    if (kind === 'seek') finished = false;
    // A beat announced ahead of a change of tempo keeps the time it was given, while the beats after
    // it fall as the new tempo has them: all that is sure of those is that they fall after the change.
    if (kind === 'setTempoScale' && !ignored && lead && lead.time > now) lead = { ...lead, time: now };
    // Play taken up again starts as it starts anywhere, with a count-in of its own, and with the books as they stood.
    const resumed = kind === 'resume' && !ignored;
    if (resumed) {
      const stood = JSON.parse(still);
      const stands = JSON.parse(JSON.stringify(state));
      assert.deepEqual({ ...stands, paused: true, songTime: stood.songTime }, stood, `${where}: resume changes nothing but the song clock`);
      lead = null;
      heard = [];
      begun = null;
      behind = null;
      countedInTo(state.position);
      seen.resumed += 1;
    }
    if (kind === 'pause') assert.deepEqual(state.stats, before.stats, `${where}: a pause finishes nothing`);
    // Strikes count from 0.18 s before the step counted in to falls due, and the delay later. The source is told of the
    // step 0.15 s before that by whichever call comes first, and called back after a match that came too soon.
    const reports = before.playing && RETURNS_EVENTS.includes(kind);
    const dueAt = (step) => now - passed + (chart.steps[step].time - before.songTime) / before.scale;
    const opens = ledTo === null ? -Infinity : dueAt(ledTo) - 0.18 + before.delay;
    const strike = reports && kind === 'handle' && input && ['match', 'wrong', 'unclear'].includes(input.type);
    const tooSoon = strike && madeAt(input) < opens - 1e-9;
    const changes = [];
    if (reports && !told && now >= opens - NOTICE) {
      told = true;
      changes.push(targetEvent(before.position));
    }
    if (tooSoon && input.type === 'match' && told) {
      told = false;
      changes.push(targetEvent(before.position));
      seen.calledBack += 1;
    }
    assert.deepEqual(events.filter((event) => event.type === 'target'), changes, `${where}: what the source is told of the count-in`);
    checkKind(kind, input, events, where, tooSoon);
    let rounds = 0; // times the loop came round in this call
    const closed = []; // the steps finished in this call and not made pending again since, with the strikes counted at them
    for (const event of events) {
      assert.ok(EVENT_TYPES.includes(event.type), `${where}: unknown event ${JSON.stringify(event)}`);
      seen[event.type] += 1;
      if (event.type === 'advance' || event.type === 'miss') {
        assert.equal(event.step, cursor, `${where}: steps are finished in order, each once`);
        assert.ok(event.type === 'advance' || (kind === 'tick' && !waiting), `${where}: only time gives a step up, in play-along`);
        if (event.type === 'advance') seen[event.status] += 1;
        streak = event.status === 'hit' ? streak + 1 : 0;
        best = Math.max(best, streak);
        closed.push({ step: cursor, ...strikes });
        // The last of the steps a match finishes was completed by that strike, and any other by the time of the call.
        const struck = input && input.type === 'match' && event.step === input.id ? madeAt(input) : now;
        const found = begun !== null && struck - begun >= 0.4;
        behind = waiting ? { step: cursor, status: event.status, keys: keysAt(cursor), at: now, found } : null;
        strikes = { wrong: 0, unclear: 0 };
        tried = -Infinity;
        counting = [];
        heard = [];
        begun = null;
        perhaps = null;
        cursor += 1;
      } else if (event.type === 'wrong') {
        assert.equal(event.step, cursor, `${where}: a wrong strike counts against the current step`);
        if (event.counted === false) {
          seen.letPass += 1;
          perhaps = event.notes;
        } else {
          strikes.wrong += 1;
          streak = 0;
        }
      } else if (event.type === 'unclear') {
        assert.equal(event.step, cursor, `${where}: an unclear strike is counted for the current step`);
        if (event.counted === false) seen.noTry += 1;
        else {
          counting.push({ at: madeAt(input), faint: input.faint === true });
          const soon = counting.filter(({ at }) => before.autoAdvance === 0 || madeAt(input) - at <= 5 * before.autoAdvance);
          const count = Math.max(counting.filter(({ faint }) => !faint).length, soon.length);
          seen.lapsed += count <= strikes.unclear ? 1 : 0;
          strikes.unclear = count;
        }
        assert.equal(event.tries, strikes.unclear, `${where}: the tries of a go at a step are counted from one`);
      } else if (event.type === 'loop') {
        assert.ok(state.loop, `${where}: the loop came round without a loop`);
        assert.equal(cursor, state.loop.to + 1, `${where}: the loop comes round after its last step`);
        assert.equal(event.step, state.loop.from, `${where}: to its first step`);
        passes += 1;
        assert.equal(event.pass, passes, `${where}: the passes are counted`);
        assert.equal(event.summary.steps, state.loop.to - state.loop.from + 1, `${where}: the summary is of the loop`);
        cursor = event.step;
        closed.length = 0;
        lead = null;
        countedInTo(event.step);
        jumped = true;
        rounds += 1;
      } else if (event.type === 'done') {
        assert.equal(cursor, chart.steps.length, `${where}: done comes after the last step`);
        assert.equal(finished, false, `${where}: done comes once`);
        finished = true;
      } else if (event.type === 'countin') {
        const { beat, of, barBeat, downbeat, time: falls } = event;
        assert.ok(counted, `${where}: a count-in nobody asked for`);
        assert.equal(beat, lead ? lead.beat + 1 : 1, `${where}: the beats of a count-in come in order, each once`);
        assert.ok(beat <= of && of === (lead ? lead.of : of), `${where}: beat ${beat} of ${of}`);
        assert.ok(falls <= now + NOTICE + 1e-9, `${where}: a beat is announced 0.15 s before it falls, not sooner`);
        assert.ok(!lead || falls > lead.time, `${where}: the beats fall one after the other`);
        assert.equal(downbeat, barBeat === 1, `${where}: the first beat of a bar is the downbeat`);
        // A count-in begins on a bar line, and its beats are those of the bar.
        assert.ok(lead ? barBeat === 1 || barBeat === lead.barBeat + 1 : barBeat === 1, `${where}: beat ${barBeat} of the bar`);
        lead = event;
      }
    }
    assert.equal(state.position, cursor, `${where}: the position is the step due next`);
    assert.equal(state.done, finished, `${where}: done`);
    assert.equal(state.paused, kind === 'pause' ? before.running : kind !== 'resume' && before.paused, `${where}: paused`);
    const tries = kind === 'setAutoAdvance' && Number.isFinite(input) && input >= 0 ? Math.floor(input) || 0 : before.autoAdvance;
    assert.equal(state.autoAdvance, tries, `${where}: the unclear strikes to move on after`);
    assert.deepEqual([state.stats.streak, state.stats.bestStreak], [streak, best], `${where}: the streak, and the best`);
    // The strikes are on the books of the go they were made in: at the step play is on, and at the steps it has just left.
    for (const { step, ...counts } of [...closed, ...(finished ? [] : [{ step: cursor, ...strikes }])]) {
      const { wrong: wrongs, unclear: unclears } = state.results[step];
      assert.deepEqual({ wrong: wrongs, unclear: unclears }, counts, `${where}: the strikes counted at step ${step}`);
    }
    if (!jumped) assert.ok(state.position >= before.position, `${where}: play only moves forward`);
    if (waiting) {
      const stands = state.done ? chart.duration : chart.steps[state.position].time;
      assert.equal(state.songTime, stands, `${where}: the song stands at the current step`);
    } else if (rounds && !counted) {
      // A loop with no count-in keeps time: the song went back by the bars of the loop, a whole
      // number of times, and at least once for every time the loop came round.
      const back = (before.songTime + passed * before.scale - state.songTime) / barsSpanned(chart, state.loop);
      const whole = Math.abs(back - Math.round(back)) < 1e-6 && Math.round(back) >= rounds;
      assert.ok(whole, `${where}: the song went back ${back} times the bars of the loop, which came round ${rounds} times`);
      seen.inTime += rounds;
    } else if (jumped || resumed) {
      const due = chart.steps[state.position].time;
      assert.ok(counted ? state.songTime < due : state.songTime === due, `${where}: play restarts at its step, or at the count-in to it`);
    } else if (kind === 'setTempoScale' && !before.running && !before.done) {
      near(countInLength(snapshot()), countInLength(before), `${where}: before the start the song stands where play will start from`);
    } else if (before.playing) {
      near(state.songTime, before.songTime + passed * before.scale, `${where}: the song keeps to the clock`, 1e-6);
    } else {
      assert.equal(state.songTime, before.songTime, `${where}: the song stands still while play does`);
    }
    assert.equal(session.target() !== null, state.running && !state.paused && told, `${where}: whether there is a target`);
    // A tick that returns nothing changes only the song time: the books are gone through now and then.
    quiet = kind === 'tick' && events.length === 0 ? quiet + 1 : 0;
    if (quiet % 40 === 0) checkState(session, chart, where, tooSoon);
    before = snapshot();
    still = state.paused ? JSON.stringify(state) : null;
  }

  return { check, seen };
}

// A stand-in for an input source that keeps to the target protocol. It listens for one target
// and decides each strike `delay` seconds after it was made: a strike of exactly the target's
// keys is a match, after which it moves down its queue by itself, and any other strike is wrong.
// A strike made before the target became current never counts for it, so one still being decided
// when the page names another target is lost to both; it is then reported as wrong like any other
// strike of other keys, unless the source is `silent` about strikes that old. When a match leaves
// it at the end of its queue, the strikes made since that match count for the target it is told
// of next. Its clock is not the page's: it runs `skew` seconds off.
//
// Like a microphone, it may not be sure of what it hears, and it may follow a player who has moved on:
// - `unsure` is the share of the strikes it can make nothing of, as `random` has it. Such a strike
//   is reported as unclear, with a guess at its keys and mostly with the chance that it was the
//   target, and counts for nothing.
// - With `follows`, a strike of the keys of a target in its queue is a sign that the player has
//   left the current target out. One sign is enough when it is a chord of three keys or more, and
//   otherwise two in a row are, for two targets in a row: it then reports a match for the queued
//   target struck last, lists the targets nothing confirmed as `skipped`, and carries on from
//   there. A first sign that is not enough is reported as unclear.
function createSource({ delay = 0, skew = 1000, silent = false, unsure = 0, follows = false, random = () => 1 } = {}) {
  let current = null; // { id, notes, since }
  let queue = [];
  let trail = null; // the place in the queue of the target the strike before this one was a sign of
  let ranOut = null; // when the strike was made whose match left the source at the end of its queue
  const strikes = []; // made and not yet decided, oldest first
  const asks = (target, keys) => keys.join() === target.notes.join();
  // Moves on to the first of the targets that follow a match made by a strike at `time`, if there is one.
  const carryOn = ([next, ...rest], time) => {
    current = next ? { id: next.id, notes: next.notes, since: time } : null;
    queue = rest;
    ranOut = next ? null : time;
  };
  return {
    setTarget(target, now) {
      if (!target) {
        current = null;
        queue = [];
        trail = null;
        ranOut = null;
        return;
      }
      queue = target.then;
      if (current && current.id === target.id) return;
      current = { id: target.id, notes: target.notes, since: ranOut ?? now };
      trail = null;
      ranOut = null;
    },
    strike(keys, time) {
      strikes.push({ keys: [...keys].sort((a, b) => a - b), time });
    },
    // When the oldest strike is decided: Infinity when there is none.
    nextDecision: () => (strikes.length ? strikes[0].time + delay : Infinity),
    decide() {
      const { keys, time } = strikes.shift();
      if (!current) return [];
      const stamp = { time: time + delay + skew, onsetTime: time + skew };
      // A strike made before the target became current cannot count for it.
      const tooSoon = time < current.since;
      const sign = trail;
      trail = null;
      if (unsure && random() < unsure) {
        const chance = random() < 0.7 ? { confidence: 0.4 * random() ** 2 } : {};
        const some = keys.filter(() => random() < 0.5);
        const ofChord = current.notes.length > 1 && random() < 0.5; // which keys of the chord are there is all it has to say
        const [have, missing] = [true, false].map((is) => current.notes.filter((key) => some.includes(key) === is));
        const mark = random() < 0.3 ? { faint: true } : {}; // the page's own word: it may have been the noise of the room
        const event = ofChord
          ? { type: 'progress', id: current.id, ...stamp, have, missing, ...mark }
          : { type: 'unclear', id: current.id, ...stamp, ...chance, notes: some, ...mark };
        return tooSoon && silent ? [] : [event];
      }
      if (asks(current, keys)) {
        if (tooSoon) return [];
        const event = { type: 'match', id: current.id, ...stamp, confidence: 1 };
        carryOn(queue, time);
        return [event];
      }
      const place = follows && !tooSoon ? queue.findIndex((next) => asks(next, keys)) : -1;
      if (place < 0) return tooSoon && silent ? [] : [{ type: 'wrong', id: current.id, ...stamp, notes: keys }];
      const second = sign !== null && place === sign + 1;
      if (!second && keys.length < 3) {
        trail = place;
        return [{ type: 'unclear', id: current.id, ...stamp, notes: keys }];
      }
      // Nothing confirmed the current target, nor those queued before the first one the player was heard at.
      const skipped = [current, ...queue.slice(0, second ? sign : place)].map((target) => target.id);
      const event = { type: 'match', id: queue[place].id, ...stamp, confidence: 0.5, skipped };
      carryOn(queue.slice(place + 1), time);
      return [event];
    },
  };
}

// Plays a session the way the page does: it ticks at the frame rate, hands on the events of the
// source as they are decided, names the session's target to the source after every call, and
// has every call checked. The player's strikes are planned ahead with plan(). The source is one
// that is sure of every strike unless `unsure`, `follows` and `random` say otherwise (see createSource).
function createRig(chart, options, { delay = 0, silent = false, frame = 1 / 60, label = 'rig', ...hearing } = {}) {
  const session = createSession(chart, options);
  const source = createSource({ delay, silent, ...hearing });
  const { check, seen } = createChecker(session, chart, label, options.countInBeats !== 0);
  const strikes = []; // planned and not yet made: { keys, time }, in time order
  let now = 0;
  let nextFrame = 0;
  const rig = {
    session,
    seen,
    onEvents: null, // called with the events of every call that returned some
    get now() {
      return now;
    },
    // Makes a call on the session, as the page would. The time is that of the rig, whether the call is given it or not.
    call(kind, ...args) {
      const events = eventsOf(kind, session[kind](...args), label);
      source.setTarget(session.target(), now);
      check(kind, now, events, args[0]);
      if (events.length && rig.onEvents) rig.onEvents(events);
      return events;
    },
    plan(keys, time) {
      let i = strikes.length;
      while (i > 0 && strikes[i - 1].time > time) i--;
      strikes.splice(i, 0, { keys, time });
    },
    clearPlan() {
      strikes.length = 0;
    },
    start(time) {
      now = time;
      nextFrame = time;
      rig.call('start', now);
    },
    // Lets time run to `until`: strikes are made, decided and handled, and frames tick, each in its turn.
    run(until) {
      for (;;) {
        const strikeAt = strikes.length ? strikes[0].time : Infinity;
        const decideAt = source.nextDecision();
        const time = Math.min(strikeAt, decideAt, nextFrame);
        if (time > until) break;
        now = Math.max(now, time);
        if (time === strikeAt) {
          source.strike(strikes.shift().keys, now);
        } else if (time === decideAt) {
          for (const event of source.decide()) rig.call('handle', event, now);
        } else {
          nextFrame += frame;
          rig.call('tick', now);
        }
      }
      now = Math.max(now, until);
    },
  };
  return rig;
}

// A chart with the rhythm of real music at 116 to the minute: runs of sixteenths, eighths and
// longer notes, single notes and chords of up to four keys, none below C2. With `pickup`, it
// starts with a pickup bar of that many beats. With `otherHand`, it is the chart of one hand of
// a piece for two: most steps list keys of the other hand, below C2, that may be struck with them
// (as they come, not in order, and some twice: a session puts its targets in order itself), and
// the chart has notes of the other hand as its `context`, which a session reads where a loop
// comes round: one to a step or so, on any 64th note of the piece, a few of them on keys the
// practised hand strikes as well. (They are not the notes the lists were made from: a session
// takes both as it finds them.) The notes come from numbers of their own, so that the steps of a
// chart are the same with them and without.
function randomChart(random, count, sections, pickup = 0, otherHand = false) {
  const sixteenth = 60 / 116 / 4;
  const entries = [];
  let time = 0;
  for (let i = 0; i < count; i++) {
    const size = random() < 0.7 ? 1 : 2 + Math.floor(random() * 3);
    const keys = new Set();
    while (keys.size < size) keys.add(36 + Math.floor(random() * 48));
    const also = otherHand ? Array.from({ length: Math.floor(random() * 4) }, () => 21 + Math.floor(random() * 15)) : undefined;
    entries.push([time, [...keys], [], also]);
    const roll = random();
    time += sixteenth * (roll < 0.5 ? 1 : roll < 0.8 ? 2 : roll < 0.95 ? 4 : 8);
  }
  const chart = makeChart(entries, { bpm: 116, sections, pickup });
  if (otherHand) {
    const other = rng(count * 7919 + chart.steps[count - 1].tick);
    const sixtyFourths = Math.floor(chart.song.endTick / 30) + 1;
    chart.context = Array.from({ length: count + 3 }, () => {
      const tick = 30 * Math.floor(other() * sixtyFourths);
      const midi = other() < 0.8 ? 21 + Math.floor(other() * 15) : 36 + Math.floor(other() * 48);
      return { midi, hand: 'L', tick, dur: 120, time: chart.tickToTime(tick), seconds: chart.tickToTime(120) };
    }).sort((a, b) => a.tick - b.tick || a.midi - b.midi);
  }
  return chart;
}

// Plans what a player does with every step from the current one to the end of the chart or the
// loop, as `choose(step)` says: 'right' (on time), 'early', 'late', 'wrong' (other keys) or
// 'none'. A strike on time lands `lag` seconds after its step falls due, give or take `jitter`.
function planPlayer(rig, chart, { choose, lag = 0.05, jitter = 0.01, random }) {
  const { state } = rig.session;
  const last = state.loop ? state.loop.to : chart.steps.length - 1;
  rig.clearPlan();
  for (let index = state.position; index <= last; index++) {
    const step = chart.steps[index];
    const due = rig.now + (step.time - state.songTime) / state.tempoScale;
    const gapBefore = (index > 0 ? step.time - chart.steps[index - 1].time : 1) / state.tempoScale;
    const gapAfter = (index < chart.steps.length - 1 ? chart.steps[index + 1].time - step.time : 1) / state.tempoScale;
    const keys = step.notes.map((note) => note.midi);
    const onTime = due + lag + (random() * 2 - 1) * jitter;
    const action = choose(index);
    if (action === 'right') rig.plan(keys, onTime);
    else if (action === 'early') rig.plan(keys, onTime - (0.2 + 0.3 * random()) * gapBefore);
    else if (action === 'late') rig.plan(keys, onTime + (0.2 + 0.4 * random()) * gapAfter);
    else if (action === 'wrong') rig.plan([21 + (index % 9)], onTime);
  }
}

test('whole session: a player on time hits every step, with a source that reports at once or late, at any tempo', () => {
  for (const [delay, tempoScale, lag] of [[0, 1, 0.05], [0.06, 1, 0.05], [0, 0.6, 0.12], [0.06, 0.6, 0.12], [0.03, 0.4, 0.02]]) {
    const label = `delay ${delay}, tempo ${tempoScale}, lag ${lag}`;
    const random = rng(7);
    const chart = randomChart(random, 150);
    const rig = createRig(chart, { mode: 'tempo', tempoScale }, { delay, label });
    rig.start(30);
    planPlayer(rig, chart, { choose: () => 'right', lag, random });
    rig.run(30 + (chart.duration + 4) / tempoScale);
    const { state } = rig.session;
    assert.equal(state.done, true, label);
    assert.deepEqual(statuses(rig.session), Array(150).fill('hit'), label);
    assert.equal(state.stats.wrong, 0, label);
    assert.equal(state.stats.bestStreak, 150, label);
    assert.equal(state.stats.accuracy, 1, label);
    near(state.latency, lag, `${label}: the delay measured`, 0.01);
    assert.deepEqual([rig.seen.countin, rig.seen.advance, rig.seen.done], [4, 150, 1], label);
  }
});

test('whole session: a step left out or fumbled in a fast run costs that step only', () => {
  // Sixteenths at 116 to the minute. The slower the source, the less slack there is between two
  // steps: a source 60 ms slow leaves enough at four fifths of the tempo, and too little at full
  // tempo for this to hold every single time (see the next test).
  for (const [delay, tempoScale] of [[0, 1], [0.03, 1], [0.06, 0.8]]) {
    const label = `delay ${delay}, tempo ${tempoScale}`;
    const random = rng(11);
    const chart = evenChart(60, 60 / 116 / 4);
    const rig = createRig(chart, { mode: 'tempo', tempoScale }, { delay, label });
    rig.start(30);
    planPlayer(rig, chart, { choose: (step) => (step === 20 || step === 40 ? 'none' : step === 30 ? 'wrong' : 'right'), random });
    rig.run(30 + (chart.duration + 4) / tempoScale);
    const expected = Array(60).fill('hit');
    expected[20] = 'miss';
    expected[30] = 'miss';
    expected[40] = 'miss';
    assert.deepEqual(statuses(rig.session), expected, label);
    assert.deepEqual(rig.session.state.results.map((result) => result.wrong).filter(Boolean), [1], label);
    assert.equal(rig.session.state.results[30].wrong, 1, `${label}: the wrong strike counted against the step it was meant for`);
  }
});

test('whole session: where a slow source leaves little slack, a step left out seldom costs the one after it', () => {
  // Sixteenths at 116 to the minute and a source 60 ms slow: a step nobody struck is waited for
  // until 28 ms before the next one is due, and that one is lost when it is struck before.
  let lost = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const random = rng(seed);
    const chart = evenChart(60, 60 / 116 / 4);
    const rig = createRig(chart, { mode: 'tempo' }, { delay: 0.06, label: `seed ${seed}` });
    rig.start(30);
    planPlayer(rig, chart, { choose: (step) => (step === 20 || step === 40 ? 'none' : 'right'), random });
    rig.run(30 + chart.duration + 4);
    const outcome = statuses(rig.session);
    assert.deepEqual([outcome[20], outcome[40]], ['miss', 'miss'], `seed ${seed}`);
    lost += outcome.filter((status) => status !== 'hit').length - 2;
  }
  assert.ok(lost <= 3, `${lost} steps were lost besides the 80 left out`);
});

test('whole session: in a fast run a strike may come 38 ms late and still count, though the source takes 60 ms to report it', () => {
  const random = rng(17);
  const chart = evenChart(150, 60 / 116 / 4);
  const rig = createRig(chart, { mode: 'tempo' }, { delay: 0.06 });
  rig.start(30);
  // Every third strike is late; the others keep the delay measured where it is.
  for (const step of chart.steps) {
    const due = rig.now + step.time - rig.session.state.songTime;
    rig.plan(step.notes.map((note) => note.midi), due + 0.05 + (step.index % 3 === 2 ? 0.038 : 0) + (random() * 2 - 1) * 0.001);
  }
  rig.run(30 + chart.duration + 4);
  assert.deepEqual(statuses(rig.session), Array(150).fill('hit'));
});

test('whole session: the delay is found on the way, from the steps that are far enough apart to be caught late', () => {
  const random = rng(5);
  const chart = evenChart(40, 0.5);
  const rig = createRig(chart, { mode: 'tempo' }, { delay: 0.05 });
  rig.start(30);
  planPlayer(rig, chart, { choose: () => 'right', lag: 0.25, random });
  rig.run(30 + chart.duration + 4);
  const { state } = rig.session;
  near(state.latency, 0.25, 'the delay measured', 0.01);
  assert.equal(state.latencyKnown, true);
  // On time once the delay is measured, and before: a delay explains the first strikes.
  assert.deepEqual(statuses(rig.session), Array(40).fill('hit'));
  assert.deepEqual(state.results.slice(0, 3).map((result) => result.offset), [0, 0, 0], 'which are given the benefit of the doubt');
  assert.ok(state.results.slice(3).every((result) => Math.abs(result.offset) < 0.03), 'the rest are timed by the delay measured');
});

test('whole session: a delay far from the one guessed at is found even where every strike comes too late at first', () => {
  // Sixteenths at 116 to the minute, every one struck on time and heard up to a third of a second
  // late: by then its step has been given up, and with the longer delays the step after it too.
  // A source that says nothing of strikes made before it was listening for the step it is on
  // leaves less to go by: with one, a delay as long as 300 ms is never found in a run like this.
  for (const [delay, lag, silent] of [[0, 0.2], [0.06, 0.2], [0, 0.3], [0.06, 0.3], [0.1, 0.33], [0.06, 0.2, true], [0.06, 0.26, true]]) {
    const label = `delay ${delay}, lag ${lag}${silent ? ', silent' : ''}`;
    const random = rng(13);
    const chart = evenChart(80, 60 / 116 / 4);
    const rig = createRig(chart, { mode: 'tempo' }, { delay, silent, label });
    rig.start(30);
    planPlayer(rig, chart, { choose: () => 'right', lag, random });
    rig.run(30 + chart.duration + 4);
    const { state } = rig.session;
    near(state.latency, lag, `${label}: the delay measured`, 0.01);
    assert.deepEqual(statuses(rig.session).slice(12), Array(68).fill('hit'), `${label}: on time after the first few steps`);
    assert.equal(state.stats.wrong, 0, `${label}: a step struck too late is no wrong strike`);
  }
});

test('whole session: wait mode follows a player through the source, however fast', () => {
  for (const [delay, gap] of [[0, 0.3], [0.08, 0.3], [0.08, 0.02]]) {
    const label = `delay ${delay}, a strike every ${gap} s`;
    const random = rng(3);
    const chart = randomChart(random, 80);
    const rig = createRig(chart, { mode: 'wait' }, { delay, label });
    rig.start(5);
    // The player knows the piece and does not wait for the page: now and then a wrong key first.
    let time = 5.5;
    let fumbles = 0;
    for (const step of chart.steps) {
      if (random() < 0.2) {
        rig.plan([22], time);
        time += gap;
        fumbles += 1;
      }
      rig.plan(step.notes.map((note) => note.midi), time);
      time += gap;
    }
    rig.run(time + 1);
    const { state } = rig.session;
    assert.equal(state.done, true, label);
    assert.deepEqual(statuses(rig.session), Array(80).fill('hit'), label);
    assert.equal(state.stats.wrong, fumbles, label);
    assert.equal(rig.seen.wrong, fumbles, label);
    assert.equal(rig.seen.advance, 80, label);
  }
});

// Asserts that the runs of a test, between them, met everything a session can do.
function expectAllSeen(totals) {
  for (const [what, times] of Object.entries(totals)) assert.ok(times >= 20, `the runs met '${what}' only ${times} times`);
}

// Pauses the play of a rig for a while and takes it up again. Meanwhile the page goes on ticking and
// the player may go on playing, and the person at the page does one of the things that can be
// done to a paused session, or one of those that do nothing until play is resumed.
function pauseAwhile(rig, random, pick) {
  const { position } = rig.session.state;
  rig.call('pause', rig.now);
  rig.run(rig.now + 1.5 * random());
  const roll = random();
  if (roll < 0.15) rig.call('seek', pick(), rig.now);
  else if (roll < 0.25) rig.call('setLoop', random() < 0.4 ? null : { from: pick(), to: pick() }, rig.now);
  else if (roll < 0.35) rig.call('setTempoScale', 0.4 + 0.6 * random(), rig.now);
  else if (roll < 0.45) rig.call('setAutoAdvance', Math.floor(4 * random()));
  else if (roll < 0.55) rig.call('skip', rig.now);
  else if (roll < 0.65) rig.call('pass', rig.now);
  else if (roll < 0.8) rig.call('handle', random() < 0.5 ? match(position) : unclear(position), rig.now);
  else if (roll < 0.85) rig.call('pause', rig.now);
  else if (roll < 0.9) rig.call('start', rig.now);
  rig.run(rig.now + random());
  rig.call('resume', rig.now);
}

test('whole session: random players in play-along mode never break the books', () => {
  const totals = {
    ...{ advance: 0, miss: 0, wrong: 0, unclear: 0, loop: 0, done: 0, countin: 0, hit: 0, early: 0, late: 0, skipped: 0, unconfirmed: 0 },
    ...{ inTime: 0, passed: 0, idle: 0, resumed: 0, target: 0, tooSoon: 0, noTry: 0 },
  };
  for (let seed = 1; seed <= 40; seed++) {
    const random = rng(seed * 7919);
    const count = 30 + Math.floor(random() * 90);
    const pick = () => Math.floor(random() * count);
    const sections = [['A', 0], ['B', Math.floor(count / 3)], ['C', Math.floor((2 * count) / 3)]];
    const chart = randomChart(random, count, sections, seed % 3 === 0 ? 1 : 0, seed % 4 === 1);
    // One run in five has no count-in, and starts in a loop, which is then played round in time.
    // Most ask for play to move on after unclear strikes, which play-along never does.
    const options = {
      mode: 'tempo',
      tempoScale: 0.4 + 0.6 * random(),
      loop: seed % 4 === 0 || seed % 5 === 0 ? { from: pick(), to: pick() } : null,
      countInBeats: seed % 5,
      startStep: seed % 7 === 0 ? pick() : 0,
      autoAdvance: seed % 4,
    };
    const label = `seed ${seed}`;
    // What the source is like: how slow, how sure of what it hears, and whether it follows a player who leaves steps out.
    const hearing = { unsure: [0, 0.05, 0.2, 0][seed % 4], follows: seed % 7 < 4, random };
    const setup = { delay: [0, 0.03, 0.08][seed % 3], silent: seed % 5 === 0, ...hearing, frame: seed % 2 ? 1 / 60 : 1 / 23, label };
    const rig = createRig(chart, options, setup);
    // How good the player is, and what they do when they are not.
    const skill = random();
    const choose = () => (random() < skill ? 'right' : ['early', 'late', 'wrong', 'none'][Math.floor(random() * 4)]);
    const replan = () => {
      planPlayer(rig, chart, { choose, lag: 0.02 + 0.1 * random(), jitter: 0.03 * random(), random });
      // Every other time they try out what comes first just before it is due.
      const { position } = rig.session.state;
      if (position === count || random() < 0.5) return;
      const keys = chart.steps[position].notes.map((note) => note.midi);
      rig.plan(keys, dueTime(rig.session, chart, position, rig.now) - 0.15 - 0.3 * random());
    };
    rig.onEvents = (events) => {
      if (events.some((event) => event.type === 'loop')) replan();
    };
    rig.start(10 + random());
    replan();
    // What the person at the page does on the way.
    const until = rig.now + 30 + 40 * random();
    while (rig.now < until && !rig.session.state.done) {
      rig.run(rig.now + 0.5 + 3 * random());
      if (rig.session.state.done) break;
      const roll = random();
      if (roll < 0.15) rig.call('setTempoScale', 0.4 + 0.6 * random(), rig.now);
      else if (roll < 0.22) rig.call('seek', pick(), rig.now);
      else if (roll < 0.3) rig.call('skip', rig.now);
      else if (roll < 0.35) rig.call('setLoop', random() < 0.4 ? null : { from: pick(), to: pick() }, rig.now);
      else if (roll < 0.43) rig.call('pass', rig.now);
      else if (roll < 0.55) pauseAwhile(rig, random, pick);
      else if (roll < 0.58) rig.call('resume', rig.now);
      else continue;
      replan();
    }
    // Then once through from the top, to the end.
    rig.call('setLoop', null, rig.now);
    rig.call('seek', 0, rig.now);
    replan();
    rig.run(rig.now + (chart.duration + 12) / rig.session.state.tempoScale);
    const { state } = rig.session;
    assert.equal(state.done, true, label);
    assert.ok(statuses(rig.session).every((status) => status !== 'pending'), `${label}: every step ended with a status`);
    const { hits, early, late, misses, skipped, unconfirmed } = state.stats;
    assert.equal(hits + early + late + misses + skipped + unconfirmed, count, `${label}: the counts add up to the steps`);
    assert.equal(rig.seen.auto, 0, `${label}: play-along never moves on for unclear strikes`);
    for (const key of Object.keys(totals)) totals[key] += rig.seen[key];
  }
  expectAllSeen(totals);
});

test('whole session: wait mode goes with a source that follows a player who leaves steps out', () => {
  // Single keys that do not come again within six steps, and now and then a chord of three.
  const keysAt = (i) => (i % 10 === 4 ? [50 + (i % 7), 57 + (i % 7), 62 + (i % 7)] : [36 + ((i * 5) % 24)]);
  const chart = makeChart(Array.from({ length: 60 }, (_, i) => [i / 4, keysAt(i)]), { sections: [['A', 0], ['B', 30]] });
  // Left out: one step, two in a row, the step before a chord, a chord, and three in a row.
  const left = [6, 10, 11, 23, 34, 45, 46, 47];
  for (const [delay, gap] of [[0, 0.3], [0.08, 0.3], [0.08, 0.02]]) {
    const label = `delay ${delay}, a strike every ${gap} s`;
    const rig = createRig(chart, { mode: 'wait' }, { delay, follows: true, label });
    rig.start(5);
    const struck = chart.steps.filter((step) => !left.includes(step.index));
    struck.forEach((step, i) => rig.plan(step.notes.map((note) => note.midi), 5.5 + i * gap));
    rig.run(6 + 60 * gap);
    const { state } = rig.session;
    assert.equal(state.done, true, label);
    const notHit = statuses(rig.session).flatMap((status, step) => (status === 'hit' ? [] : [[step, status]]));
    assert.deepEqual(notHit, left.map((step) => [step, 'unconfirmed']), label);
    assert.deepEqual([state.stats.hits, state.stats.unconfirmed, state.stats.wrong], [52, 8, 0], label);
    // What the source made of the first strike after a step left out, until the next one bore it out: unclear, at
    // the step it was waiting for. The step before a chord of three has none: the chord alone was sign enough.
    const tries = state.results.flatMap((result, step) => (result.unclear ? [[step, result.unclear]] : []));
    assert.deepEqual(tries, [[6, 1], [10, 1], [34, 1], [45, 1]], label);
    assert.deepEqual([rig.seen.jumped, rig.seen.unclear, rig.seen.wrong, rig.seen.advance], [8, 4, 0, 60], label);
  }

  // The same when the step left out is one that play was moved to. No match ever comes for that step, the only
  // match a session believes without question after a jump: it goes with the source because the source says
  // that this is the step it jumped over. Otherwise play would stay behind for good, the source gone on ahead.
  const rig = createRig(chart, { mode: 'wait' }, { delay: 0.05, follows: true, label: 'after a seek' });
  const play = (from, to) => {
    for (let step = from; step <= to; step++) rig.plan(keysAt(step), rig.now + 0.5 + (step - from) * 0.3);
    rig.run(rig.now + 1 + (to - from) * 0.3);
  };
  rig.start(5);
  play(0, 2);
  rig.call('seek', 20, rig.now);
  play(21, 30);
  // And when the step after it is a chord of three, which the source follows at once.
  rig.call('seek', 33, rig.now);
  play(34, 59);
  assert.equal(rig.session.state.done, true);
  const ends = (status, from, to) => Array(to - from + 1).fill(status);
  const expected = [
    ...ends('hit', 0, 2), ...ends('pending', 3, 19), 'unconfirmed', ...ends('hit', 21, 30),
    ...ends('pending', 31, 32), 'unconfirmed', ...ends('hit', 34, 59),
  ];
  assert.deepEqual(statuses(rig.session), expected);
  assert.deepEqual([rig.seen.jumped, rig.seen.unclear, rig.seen.wrong], [2, 1, 0]);
});

test('whole session: random learners in wait mode, heard by a source that is not always sure, never break the books', () => {
  const totals = {
    ...{ advance: 0, wrong: 0, unclear: 0, repeat: 0, loop: 0, done: 0, hit: 0, skipped: 0, unconfirmed: 0 },
    ...{ auto: 0, passed: 0, jumped: 0, idle: 0, resumed: 0, noTry: 0, found: 0, repeated: 0 },
  };
  for (let seed = 1; seed <= 40; seed++) {
    const random = rng(seed * 6007);
    const count = 20 + Math.floor(random() * 60);
    const pick = () => Math.floor(random() * count);
    const any = (list) => list[Math.floor(random() * list.length)];
    const chart = randomChart(random, count, [['A', 0], ['B', Math.floor(count / 2)]], 0, seed % 2 === 0);
    const options = {
      mode: 'wait',
      loop: seed % 4 === 0 ? { from: pick(), to: pick() } : null,
      startStep: seed % 7 === 0 ? pick() : 0,
      autoAdvance: seed % 4,
    };
    const label = `seed ${seed}`;
    const hearing = { delay: [0, 0.03, 0.08][seed % 3], unsure: [0, 0.1, 0.25, 0.5, 0.25][seed % 5], follows: seed % 7 < 4, random };
    const rig = createRig(chart, options, { ...hearing, frame: [1 / 60, 1 / 23, 1 / 10][seed % 3], label });
    const { state } = rig.session;
    rig.start(5 + random());
    // The learner goes by what the page shows: mostly they strike the step it is on, now and then a
    // wrong key, or the two steps after it, having left that one out; and they use what the page offers.
    for (let i = 0; i < 300 && !state.done; i++) {
      rig.run(rig.now + 0.05 + 0.5 * random());
      if (state.done) break;
      const target = rig.session.target();
      const roll = random();
      if (roll < 0.5) {
        rig.plan(target.notes, rig.now);
      } else if (roll < 0.62 && target.then.length > 1) {
        rig.plan(target.then[0].notes, rig.now);
        rig.plan(target.then[1].notes, rig.now + 0.1 + 0.2 * random());
      } else if (roll < 0.72) rig.plan([21 + Math.floor(random() * 9)], rig.now);
      else if (roll < 0.76) rig.call('pass', rig.now);
      else if (roll < 0.79) rig.call('skip', rig.now);
      else if (roll < 0.85) pauseAwhile(rig, random, pick);
      else if (roll < 0.89) rig.call('setAutoAdvance', any([0, 1, 2, 3, 2.5, NaN, -1, undefined]));
      else if (roll < 0.92) rig.call('seek', pick(), rig.now);
      else if (roll < 0.95) rig.call('setLoop', random() < 0.4 ? null : { from: pick(), to: pick() }, rig.now);
      else if (roll < 0.97) rig.call('resume', rig.now);
    }
    // Then once through from the top to the end: every step struck as the page shows it, again and again until the page moves on.
    rig.clearPlan();
    rig.call('setLoop', null, rig.now);
    rig.call('seek', 0, rig.now);
    rig.call('setAutoAdvance', seed % 4);
    for (let i = 0; i < 20000 && !state.done; i++) {
      rig.plan(rig.session.target().notes, rig.now);
      rig.run(rig.now + 0.2);
    }
    assert.equal(state.done, true, label);
    const { hits, early, late, misses, skipped, unconfirmed } = state.stats;
    const mistimed = [early, late, misses, skipped];
    assert.deepEqual([hits + unconfirmed, ...mistimed], [count, 0, 0, 0, 0], `${label}: every step was struck, or left unconfirmed`);
    if (seed % 4 === 0) assert.equal(unconfirmed, 0, `${label}: asked never to move on, the session waits until the source is sure`);
    for (const key of Object.keys(totals)) totals[key] += rig.seen[key];
  }
  expectAllSeen(totals);
});

test('random calls in any order never break the books', () => {
  const totals = {
    ...{ advance: 0, miss: 0, wrong: 0, unclear: 0, loop: 0, done: 0, countin: 0, hit: 0, early: 0, late: 0, skipped: 0, unconfirmed: 0 },
    ...{ inTime: 0, auto: 0, passed: 0, jumped: 0, idle: 0, resumed: 0, target: 0, tooSoon: 0, calledBack: 0, noTry: 0, letPass: 0 },
    ...{ charged: 0, found: 0, foundAgain: 0, repeated: 0, repeat: 0, lapsed: 0 },
  };
  for (let seed = 1; seed <= 80; seed++) {
    const random = rng(seed * 104729);
    const count = 1 + Math.floor(random() * 40);
    const pick = () => Math.floor(random() * count);
    const any = (list) => list[Math.floor(random() * list.length)];
    const chart = randomChart(random, count, count > 6 ? [['A', 0], ['B', 3]] : undefined, seed % 3 === 1 ? 1 : 0, seed % 4 < 2);
    const mode = seed % 2 ? 'wait' : 'tempo';
    const label = `seed ${seed} (${mode}, ${count} steps)`;
    const loop = seed % 3 ? null : { from: pick(), to: pick() };
    const options = { mode, loop, tempoScale: 0.3 + random(), countInBeats: seed % 4, startStep: pick(), autoAdvance: seed % 5 };
    const session = createSession(chart, options);
    const { check, seen } = createChecker(session, chart, label, options.countInBeats !== 0);
    // Every call that takes the time is handed it as its last argument.
    const call = (kind, ...args) => {
      const events = eventsOf(kind, session[kind](...args), label);
      check(kind, kind === 'setAutoAdvance' ? undefined : args[args.length - 1], events, args[0]);
    };
    let now = 100 * random();
    if (seed % 5 === 0) call('seek', pick(), now);
    if (seed % 7 === 0) call('setTempoScale', 0.2 + 2 * random(), now);
    if (seed % 11 === 0) call('pause', now);
    call('start', now);
    for (let i = 0; i < 500; i++) {
      now += random() < 0.1 ? 0 : 0.3 * random() * random();
      // Now and then the time handed over is no use.
      const time = random() < 0.05 ? any([NaN, undefined, now - 3, -Infinity]) : now;
      const { position, paused } = session.state;
      const target = session.target();
      // Keys nobody asked for, or those of the step before: a strike that may be that step coming late.
      const stepBefore = chart.steps[position - 1];
      const struck = stepBefore && random() < 0.5 ? stepBefore.notes.map((note) => note.midi) : [21, 22];
      const noEvent = [
        null, {}, { type: 'hear' }, { type: 'progress', id: 'x' }, { type: 'match' }, { type: 'unclear', id: 'x' }, 'match',
      ];
      const roll = random();
      // Play that is paused is mostly taken up again before long; until then every call is made as at any other time.
      if (paused && roll < 0.12) call('resume', time);
      else if (roll < 0.24) call('tick', time);
      else if (roll < 0.42) call('handle', match(position, { time: 7 + random() * 0.1, onsetTime: 7 }), time);
      else if (roll < 0.46 && target && target.then.length) call('handle', match(any(target.then).id), time);
      else if (roll < 0.52 && target && target.then.length) {
        // A match for a step down the queue that says what it jumped over: the steps on the way or
        // some of them, as a source would, and whatever else a list can hold, or what is no list at all.
        const place = Math.floor(random() * target.then.length);
        const way = [target, ...target.then.slice(0, place)].map((next) => next.id);
        const some = way.filter(() => random() < 0.6);
        const nonsense = [pick(), pick() + count, -1, target.then[place].id, 1.5, String(position), null];
        const noList = ['all', null, position, { 0: position, length: 1 }];
        const skipped = any([way, some, some, [...nonsense, ...some], nonsense, [], ...noList]);
        call('handle', match(target.then[place].id, { skipped }), time);
      } else if (roll < 0.55 && target && target.far && target.far.length) {
        // One for a step behind the queue: it names every step on the way, as a source would, or leaves some out, or names others.
        const place = Math.floor(random() * target.far.length);
        const way = [target, ...target.then, ...target.far.slice(0, place)].map((next) => next.id);
        const skipped = any([way, way, [...way].reverse(), [...way, pick()], way.slice(1), way.filter(() => random() < 0.9), undefined]);
        call('handle', match(target.far[place].id, { skipped }), time);
      } else if (roll < 0.57) call('handle', match(pick(), random() < 0.5 ? { skipped: [pick(), pick(), position] } : {}), time);
      else if (roll < 0.64) {
        const mark = random() < 0.2 ? { counted: false } : {};
        call('handle', { ...wrong(random() < 0.8 ? position : pick(), struck), ...mark }, time);
      } else if (roll < 0.73) {
        // An unclear strike: mostly for the current step, sometimes for another or for none it names. Or one that brought some
        // keys of a chord, all of them or none.
        const id = any([position, position, position, position, pick(), pick(), undefined, null]);
        const noise = any([{}, { faint: true }]);
        const heard = { time: 7 + random() * 0.3, onsetTime: 7, confidence: any([undefined, 0.02, 0.09, 0.2, 0.9]), ...noise };
        const asked = chart.steps[position] ? chart.steps[position].notes.map((note) => note.midi) : [];
        const brought = Math.floor(random() * (asked.length + 1));
        const when = { ...any([{}, { time: heard.time, onsetTime: heard.onsetTime }]), ...noise };
        const make = random() < 0.5
          ? () => unclear(id, any([struck, []]), heard)
          : () => progress(id, asked.slice(0, brought), asked.slice(brought), when);
        call('handle', make(), time);
        // Where play waits it comes several times over now and then, and the player thinks for a while between them.
        for (let more = mode === 'wait' ? any([0, 0, 6]) : 0; more > 0; more -= 1) {
          now += 30 * random();
          call('handle', make(), now);
        }
      }
      else if (roll < 0.76) call('skip', time);
      else if (roll < 0.79) call('pass', time);
      else if (roll < 0.82) call('seek', pick(), now);
      else if (roll < 0.85) call('setLoop', random() < 0.4 ? null : { from: pick(), to: pick() }, random() < 0.5 ? now : undefined);
      else if (roll < 0.88) call('setTempoScale', 0.2 + 2 * random(), now);
      else if (roll < 0.9) call('setAutoAdvance', any([0, 1, 1, 2, 3, 2.5, 0.5, NaN, -1, undefined, '2', Infinity]));
      else if (roll < 0.93) call('pause', time);
      else if (roll < 0.95) call('resume', time);
      else if (roll < 0.98) call('handle', any(noEvent), time);
      else call('start', time);
    }
    // Then once through from the top to the end: struck or passed or, in play-along mode, sometimes left to go by.
    call('resume', now);
    call('setLoop', null, now);
    call('seek', 0, now);
    for (let i = 0; i < 100000 && !session.state.done; i++) {
      now += 0.05;
      if (random() < 0.05) call('pass', now);
      else if (mode === 'wait' || random() < 0.3) call('handle', match(session.state.position), now);
      else call('tick', now);
    }
    assert.equal(session.state.done, true, label);
    assert.ok(statuses(session).every((status) => status !== 'pending'), `${label}: every step ended with a status`);
    const { hits, early, late, misses, skipped, unconfirmed } = session.state.stats;
    assert.equal(hits + early + late + misses + skipped + unconfirmed, count, `${label}: the counts add up to the steps`);
    for (const key of Object.keys(totals)) totals[key] += seen[key];
  }
  expectAllSeen(totals);
});

// --------------------------------------------------------- the whole song

// The session with the real things: The Entertainer or another whole song, the chart made of it, and
// the note matcher as the input source. They are loaded when one of these tests asks for them, so
// that the tests above need nothing but the session.
async function wholeSong(hands, song = null) {
  const [{ SONG_FILE, songFrom }, { buildChart }, { createNoteMatcher }] = await Promise.all([
    import('./fixtures/song.js'),
    import('../chart.js'),
    import('../matcher.js'),
  ]);
  return { chart: buildChart(song ?? songFrom(readFileSync(SONG_FILE)), { hands }), createNoteMatcher };
}

// The steps that did not end as `expected(step)` says, told by number: '' when there are none.
function strays(session, expected) {
  const off = session.state.results.flatMap(({ status }, step) => (status === expected(step) ? [] : [`${step} is ${status}`]));
  return off.length ? `${off.length} steps: ${off.slice(0, 8).join(', ')}` : '';
}

test('the whole song, wait mode: a player at an exact keyboard hits every step, and the targets are the chart\'s own', async () => {
  const asListed = ({ index, notes, held, also, time }) => ({ id: index, notes: notes.map((note) => note.midi), held, also, time });
  for (const hands of ['both', 'right', 'left']) {
    const { chart, createNoteMatcher } = await wholeSong(hands);
    const targets = chart.steps.map(asListed);
    // The step, the eight after it, those of the 30 s of song from it on behind them, and those of the 30 s before it.
    // ... and all before those as numbers: the time of each, and its three lists of keys, each with its length before it.
    const numbers = ({ notes, held, also, time }) => [time, ...[notes, held, also].flatMap((keys) => [keys.length, ...keys])];
    const listed = (index) => {
      const past = targets.slice(Math.max(0, index - 128), index).filter(({ time }) => targets[index].time - time <= 30);
      const old = Float64Array.from(targets.slice(0, index - past.length).flatMap(numbers));
      return {
        ...targets[index],
        then: targets.slice(index + 1, index + 9),
        far: targets.slice(index + 9, index + 137).filter(({ time }) => time - targets[index].time <= 30),
        past,
        ...(old.length ? { old } : {}),
      };
    };
    const count = chart.steps.length;
    assert.ok(count > 100, `${hands}: ${count} steps`);
    const session = createSession(chart);
    const matcher = createNoteMatcher();
    session.start(0);
    matcher.setTarget(session.target());
    let differing = 0; // targets that are not the step and those around it, as the chart lists them
    let withOtherHand = 0; // targets that list keys of the hand that is not practised
    let returned = 0;
    for (const step of chart.steps) {
      const target = session.target();
      differing += isDeepStrictEqual(target, listed(step.index)) ? 0 : 1;
      withOtherHand += target.also.length ? 1 : 0;
      const now = 1 + step.index / 5;
      for (const event of step.notes.flatMap((note) => matcher.noteOn(note.midi, now))) returned += session.handle(event, now).length;
      matcher.setTarget(session.target());
      for (const note of step.notes) matcher.noteOff(note.midi, now + 0.02);
    }
    assert.equal(differing, 0, `${hands}: targets that differ from the chart's`);
    // With one hand practised the chart lists the keys of the other, and the session hands them on.
    assert.equal(withOtherHand > 0, hands !== 'both', `${hands}: ${withOtherHand} targets list keys of the other hand`);
    const { state } = session;
    assert.equal(strays(session, () => 'hit'), '', `${hands}: steps that are no hit`);
    const { hits, wrong: wrongs, unconfirmed, bestStreak, accuracy } = state.stats;
    assert.deepEqual({ done: state.done, hits, wrongs, unconfirmed, bestStreak, accuracy, returned },
      { done: true, hits: count, wrongs: 0, unconfirmed: 0, bestStreak: count, accuracy: 1, returned: count + 1 }, hands);
  }
});

test('the whole song, play along: a player who strikes every key as written hits every step', async () => {
  for (const hands of ['both', 'right', 'left']) {
    const { chart, createNoteMatcher } = await wholeSong(hands);
    const count = chart.steps.length;
    // The tempo played, how long a strike takes to reach the page, and how often the page ticks.
    for (const [tempoScale, delay, frame] of [[1, 0, 1 / 60], [0.7, 0.02, 1 / 60], [1, 0.02, 1 / 30]]) {
      const label = `${hands}, tempo ${tempoScale}, delay ${delay}, ${Math.round(1 / frame)} frames a second`;
      const session = createSession(chart, { mode: 'tempo', tempoScale });
      const matcher = createNoteMatcher();
      session.start(10);
      matcher.setTarget(session.target());
      // Where the song's time 0 falls on the clock: after the count-in the session has made.
      const origin = 10 - session.state.songTime / tempoScale;
      const keys = chart.steps.flatMap((step) => step.notes).flatMap(({ midi, time, seconds }) => {
        const at = origin + time / tempoScale + delay;
        return [{ at, down: true, midi }, { at: at + Math.min(0.08, seconds / tempoScale / 2), down: false, midi }];
      });
      keys.sort((a, b) => a.at - b.at || a.down - b.down);
      const seen = { advance: 0, miss: 0, wrong: 0, countin: 0, target: 0, done: 0 };
      const end = origin + (chart.duration + 2) / tempoScale;
      let next = 0;
      for (let now = 10; now <= end && !session.state.done; now += frame) {
        const heard = [];
        for (; next < keys.length && keys[next].at <= now; next++) {
          const { at, down, midi } = keys[next];
          heard.push(...(down ? matcher.noteOn(midi, at) : matcher.noteOff(midi, at)));
        }
        for (const event of [...heard.flatMap((event) => session.handle(event, now)), ...session.tick(now)]) seen[event.type] += 1;
        matcher.setTarget(session.target());
      }
      assert.equal(strays(session, () => 'hit'), '', `${label}: steps that are no hit`);
      assert.deepEqual({ ...seen, wrongs: session.state.stats.wrong, finished: session.state.done },
        { advance: count, miss: 0, wrong: 0, countin: seen.countin, target: 1, done: 1, wrongs: 0, finished: true }, label);
      assert.ok(seen.countin >= 4, `${label}: ${seen.countin} beats counted in`);
    }
  }
});

test('the whole song, wait mode: steps a microphone is unsure of are left unconfirmed after three tries, or waited at', async () => {
  for (const hands of ['both', 'right', 'left']) {
    const { chart } = await wholeSong(hands);
    const count = chart.steps.length;
    // The steps the scripted microphone cannot make out: the first two and the last two, the start
    // of every section, and every thirteenth step.
    const unsure = new Set([0, 1, count - 2, count - 1, ...chart.sections.map((section) => section.firstStep)]);
    for (let step = 7; step < count; step += 13) unsure.add(step);
    const inOrder = [...unsure].sort((a, b) => a - b);
    const heard = (id, now) => ({ type: 'unclear', id, time: now, onsetTime: now - 0.05, notes: [] });
    const struck = (id, now) => ({ type: 'match', id, time: now, onsetTime: now - 0.05, confidence: 1 });

    // Asked to move on after three, the session leaves exactly those steps unconfirmed.
    {
      const session = createSession(chart, { autoAdvance: 3 });
      const { state } = session;
      session.start(0);
      let last = [];
      for (let now = 1; !state.done && now < 10 * count; now++) {
        const step = state.position;
        if (!unsure.has(step)) {
          last = session.handle(struck(step, now), now);
          continue;
        }
        const answers = [1, 2, 3].map((tries) => {
          assert.equal(state.position, step, `${hands}: step ${step} is waited at until its unclear strike ${tries}`);
          return session.handle(heard(step, now + tries * 0.45), now + tries * 0.45);
        });
        const moved = { type: 'advance', step, status: 'unconfirmed', offset: null };
        assert.deepEqual(answers.map((events) => events.slice(0, 2)), [
          [{ type: 'unclear', step, notes: [], tries: 1 }],
          [{ type: 'unclear', step, notes: [], tries: 2 }],
          [{ type: 'unclear', step, notes: [], tries: 3 }, moved],
        ], `${hands}: step ${step}`);
        last = answers[2];
      }
      assert.equal(state.done, true, hands);
      assert.equal(strays(session, (step) => (unsure.has(step) ? 'unconfirmed' : 'hit')), '', `${hands}: steps that ended otherwise`);
      const miscounted = state.results.filter((result, step) => result.unclear !== (unsure.has(step) ? 3 : 0) || result.wrong !== 0);
      assert.equal(miscounted.length, 0, `${hands}: steps with other counts than three unclear strikes where the microphone was unsure`);
      const { hits, unconfirmed, wrong: wrongs, accuracy } = state.stats;
      assert.deepEqual([hits, unconfirmed, wrongs, accuracy], [count - unsure.size, unsure.size, 0, (count - unsure.size) / count], hands);
      // The summary keeps them apart, section by section, and lists the first of them as the steps that cost the most.
      const { summary } = last[last.length - 1];
      assert.deepEqual([summary.steps, summary.played, summary.hits, summary.unconfirmed], [count, count, hits, unsure.size], hands);
      const sum = (key) => summary.sections.reduce((total, section) => total + section[key], 0);
      assert.deepEqual([sum('played'), sum('hits'), sum('unconfirmed')], [count, hits, unsure.size], `${hands}: all sections together`);
      for (const { section, played, hits: confirmed, unconfirmed: left } of summary.sections) {
        const own = chart.steps.filter((step) => step.section === section);
        const unsureOnes = own.filter((step) => unsure.has(step.index)).length;
        assert.deepEqual([played, confirmed, left], [own.length, own.length - unsureOnes, unsureOnes], `${hands}: section ${section}`);
      }
      assert.deepEqual(summary.trouble, inOrder.slice(0, 5).map((step) => ({ step, wrong: 0, misses: 1 })), hands);
    }

    // Asked never to move on, it stays on each of them, whatever the count, until the step is struck.
    {
      const session = createSession(chart);
      const { state } = session;
      session.start(0);
      for (let now = 1; !state.done && now < 10 * count; now++) {
        const step = state.position;
        if (unsure.has(step)) {
          for (let tries = 1; tries <= 3; tries++) {
            const at = now + (tries - 1) * 0.45;
            const events = session.handle(heard(step, at), at);
            assert.deepEqual(events, [{ type: 'unclear', step, notes: [], tries }], `${hands}: step ${step}`);
          }
          assert.equal(state.position, step, `${hands}: after three unclear strikes play is still on step ${step}`);
          assert.equal(session.target().id, step, `${hands}: and the target is step ${step}`);
        }
        session.handle(struck(step, now), now);
      }
      assert.equal(state.done, true, hands);
      assert.equal(strays(session, () => 'hit'), '', `${hands}: steps that are no hit`);
      const miscounted = state.results.filter((result, step) => result.unclear !== (unsure.has(step) ? 3 : 0));
      assert.equal(miscounted.length, 0, `${hands}: steps whose unclear strikes were not kept on the books`);
      const { hits, unconfirmed, bestStreak, accuracy } = state.stats;
      assert.deepEqual({ hits, unconfirmed, bestStreak, accuracy }, { hits: count, unconfirmed: 0, bestStreak: count, accuracy: 1 }, hands);
    }
  }
});

// Plays a loop round with both hands at an exact keyboard, heard by the note matcher: the hand
// that is practised and the other one, which the chart has as its `context`. Every note of both
// hands written in `span` ([from, to) in ticks) is struck each time round, as far from the loop's
// first step as it is written; a key both hands have at the same moment is struck once, and of
// two keys struck at the same moment the practised hand's lands first unless `otherFirst`. In
// wait mode and behind a count-in, a time round is begun when the one before has been played
// out, its first step struck when the session has it due. A loop that keeps time (play-along
// with no count-in) is played in time, round after round: `span` is then to be the bars the loop
// spans. Returns the steps wrong strikes were counted at, how many steps were hit and how many
// ended otherwise, and how many times the loop came round.
function playRound({ chart, createNoteMatcher }, { span: [from, to], passes = 3, otherFirst = false, ...options }) {
  const session = createSession(chart, { latency: 0, ...options });
  const matcher = createNoteMatcher();
  const { state } = session;
  const scale = state.tempoScale;
  const timed = state.mode === 'tempo';
  const first = chart.steps[state.loop.from].time;
  const within = (note) => note.tick >= from && note.tick < to;
  const own = chart.steps.flatMap((step) => step.notes).filter(within);
  const both = new Set(own.map((note) => `${note.tick}:${note.midi}`));
  const other = chart.context.filter((note) => within(note) && !both.has(`${note.tick}:${note.midi}`));
  const written = [...own.map((note) => ({ ...note, mine: true })), ...other.map((note) => ({ ...note, mine: false }))];
  // The keys of one time round in which the first step is struck at `due`, down and up again: none from before `since`.
  const keysFrom = (due, since) => written.flatMap(({ midi, time, seconds, mine }) => {
    const at = due + (time - first) / scale;
    return at < since ? [] : [{ at, down: true, midi, mine }, { at: at + Math.min(0.08, seconds / scale / 2), down: false, midi, mine }];
  });
  const inOrder = (a, b) => a.at - b.at || a.down - b.down || (a.mine === b.mine ? a.midi - b.midi : a.mine === otherFirst ? 1 : -1);
  const seen = { wrongAt: [], hits: 0, notHit: 0, rounds: 0 };
  const take = (events) => {
    for (const event of events) {
      if (event.type === 'wrong') seen.wrongAt.push(event.step);
      else if (event.type === 'loop') seen.rounds += 1;
      else if (event.type === 'advance' || event.type === 'miss') seen[event.status === 'hit' ? 'hits' : 'notHit'] += 1;
    }
  };
  // What a call returned is taken down, and the matcher told of the session's target, as the page tells its source.
  const follow = (events) => {
    take(events);
    if (events.length) matcher.setTarget(session.target());
  };
  let now = 10;
  session.start(now);
  matcher.setTarget(session.target());
  // Strikes the keys as their times come, the page ticking sixty times a second meanwhile where the song runs.
  const play = (keys) => {
    keys.sort(inOrder);
    assert.ok(keys.every((key) => Number.isFinite(key.at)), 'every key has its time');
    for (let next = 0; next < keys.length; now += 1 / 60) {
      if (!timed) now = keys[next].at;
      for (; next < keys.length && keys[next].at <= now; next++) {
        const { at, down, midi } = keys[next];
        for (const event of down ? matcher.noteOn(midi, at) : matcher.noteOff(midi, at)) follow(session.handle(event, at));
      }
      follow(session.tick(now));
    }
  };
  // When the loop's first step is struck next: when the session has it due, or in wait mode once the span has been played up to it.
  const due = () => (timed ? now + (first - state.songTime) / scale : now + 0.05 + (first - chart.tickToTime(from)) / scale);
  if (timed && options.countInBeats === 0) {
    const length = barsSpanned(chart, state.loop) / scale;
    const once = due();
    play(Array.from({ length: passes }, (_, pass) => keysFrom(once + pass * length, now)).flat());
  } else {
    for (let pass = 0; pass < passes; pass++) play(keysFrom(due(), now));
  }
  return seen;
}

test('a loop played with both hands: what the other hand strikes where the loop comes round is no wrong strike', async () => {
  const [{ buildChart }, { createNoteMatcher }] = await Promise.all([import('../chart.js'), import('../matcher.js')]);
  // Three bars of 4/4 at 120 to the minute. The practised left hand has a note on every beat, and so has the right
  // hand, which goes on after the last beat of the first two bars: in bar 1 with one more key, in bar 2 with the
  // very key the left hand has just struck.
  const note = (hand, tick, midi) => ({ tick, dur: hand === 'L' ? 400 : 200, midi, hand, vel: 80 });
  const song = {
    id: 'round', title: 'Round', artist: '', credit: '', ppq: 480,
    tempo: [{ tick: 0, bpm: 120 }], timeSignatures: [{ tick: 0, num: 4, den: 4 }], key: null,
    sections: [{ tick: 0, label: 'One' }, { tick: 1920, label: 'Two' }, { tick: 3840, label: 'Three' }],
    pedal: [], chords: [], endTick: 5760,
    notes: [
      ...[48, 50, 52, 53, 55, 57, 59, 60, 62].map((midi, beat) => note('L', beat * 480, midi)),
      ...[72, 74, 76, 77, 81, 83, 84, 86, 88].map((midi, beat) => note('R', beat * 480, midi)),
      note('R', 1680, 79),
      note('R', 3600, 60),
    ],
  };
  const chart = buildChart(song, { hands: 'left' });
  assert.deepEqual(chart.steps.map((step) => step.tick), [0, 480, 960, 1440, 1920, 2400, 2880, 3360, 3840]);
  // What chart.js lists for the steps, played through: the keys struck after the last beat of a bar go with the last
  // step of that bar and with the first step of the next, and key 60, which is step 7 itself, only with step 8.
  const lists = [[72], [72, 74], [74, 76], [76, 77, 79], [77, 79, 81], [81, 83], [83, 84], [84, 86], [60, 86, 88]];
  assert.deepEqual(chart.steps.map((step) => step.also), lists);
  const bars = [
    { loop: { from: 0, to: 3 }, span: [0, 1920], firstAlso: [72, 76, 77, 79] },
    { loop: { from: 4, to: 7 }, span: [1920, 3840], firstAlso: [60, 77, 79, 81, 84, 86] },
  ];
  for (const { loop, span, firstAlso } of bars) {
    const session = createSession(chart, { loop });
    session.start(0);
    assert.deepEqual(alsoLists(session), [firstAlso, ...[1, 2, 3].map((ahead) => lists[loop.from + ahead]), firstAlso]);
    checkState(session, chart);
    const inTime = { mode: 'tempo', countInBeats: 0 };
    for (const options of [{ mode: 'wait' }, inTime, { mode: 'tempo', countInBeats: 4 }, { ...inTime, tempoScale: 0.5 }]) {
      for (const otherFirst of [false, true]) {
        const label = `steps ${loop.from} to ${loop.to}, ${JSON.stringify(options)}, the ${otherFirst ? 'other' : 'practised'} hand first`;
        const played = playRound({ chart, createNoteMatcher }, { loop, span, otherFirst, ...options });
        assert.deepEqual(played, { wrongAt: [], hits: 12, notHit: 0, rounds: 3 }, label);
      }
    }
  }
  // A key both hands strike where the loop comes round. The other hand has the key of the last step of bar 1 just
  // before that step (whichever strike comes first counts for it, and the other finds the first step waited for),
  // or the key of the first step at the end of the bar (it counts for that step, and the practised hand's own
  // strike finds the second). chart.js lists such a key with the step after; round the loop that is the session's.
  const twice = [
    { extra: note('R', 1200, 53), queue: [[53, 72, 76, 77, 79], [72, 74], [53, 74, 76], [76, 77, 79]] },
    { extra: note('R', 1800, 48), queue: [[72, 76, 77, 79], [48, 72, 74], [74, 76], [48, 76, 77, 79]] },
  ];
  for (const { extra, queue } of twice) {
    const shared = buildChart({ ...song, notes: [...song.notes, extra] }, { hands: 'left' });
    const loop = { from: 0, to: 3 };
    const session = createSession(shared, { loop });
    session.start(0);
    assert.deepEqual(alsoLists(session), [...queue, queue[0]], `key ${extra.midi} at tick ${extra.tick}`);
    checkState(session, shared);
    for (const options of [{ mode: 'wait' }, { mode: 'tempo', countInBeats: 0 }, { mode: 'tempo', countInBeats: 4 }]) {
      for (const otherFirst of [false, true]) {
        const label = `key ${extra.midi} at tick ${extra.tick}, ${JSON.stringify(options)}, the other hand first: ${otherFirst}`;
        const things = { chart: shared, createNoteMatcher };
        const { wrongAt, hits, notHit, rounds } = playRound(things, { loop, span: [0, 1920], otherFirst, ...options });
        assert.deepEqual({ wrongAt, rounds }, { wrongAt: [], rounds: 3 }, label);
        // A step the other hand's strike counted for may have come too soon to be a hit, and one more may be done.
        assert.ok(hits + notHit >= 12 && hits >= 9, `${label}: ${hits} steps hit, ${notHit} not`);
      }
    }
  }

  // Played through, with no loop, nothing was wrong before either: the lists of the chart are made for that.
  const through = createSession(chart);
  const matcher = createNoteMatcher();
  through.start(0);
  matcher.setTarget(through.target());
  const answers = [...song.notes].sort((a, b) => a.tick - b.tick || a.midi - b.midi).flatMap(({ tick, midi }) => {
    const events = matcher.noteOn(midi, tick / 960).flatMap((event) => through.handle(event, tick / 960));
    matcher.setTarget(through.target());
    matcher.noteOff(midi, tick / 960 + 0.05);
    return events;
  });
  assert.deepEqual(types(answers), [...Array(9).fill('advance'), 'done']);
  assert.equal(through.state.stats.wrong, 0);
});

test('the whole song, one hand practised and both played: a section or a bar looped has no wrong strike where it comes round', async () => {
  // Both hands of the song begin every bar together. In these seven bars a hand rests at the beginning of one, or for all of the
  // first or the last bar of a part, and the other plays on: a key for every beat, and a dot for a rest.
  const keys = {
    L: '.  .  .  .  | .  .  48 50 | 52 53 55 57 | 48 50 52 53 | 55 53 .  .  | .  .  .  .  | 48',
    R: '72 74 76 77 | 79 77 76 .  | .  .  .  .  | .  .  .  .  | .  .  72 74 | 76 77 79 81 | 72',
  };
  const notes = Object.keys(keys).flatMap((hand) => keys[hand].split(/[ |]+/).flatMap((key, beat) => (
    key === '.' ? [] : [{ tick: beat * 480, dur: 400, midi: Number(key), hand, vel: 80 }]
  )));
  const rests = {
    ppq: 480,
    notes: notes.sort((a, b) => a.tick - b.tick),
    sections: [1, 4, 7].map((bar) => ({ tick: (bar - 1) * 1920, label: `From bar ${bar}` })),
  };
  // How many loops there are, and how many are played: in the song ten parts, 74 bars and 73 pairs of bars, for the last bar has no
  // line after it. All of them are waited at, the bars also played in time, and so are the parts but for the last, those twice.
  const cases = [['left', null, 157, 249], ['right', null, 157, 249], ['left', rests, 12, 20], ['right', rests, 11, 19]];
  for (const [hands, song, offered, times] of cases) {
    const things = await wholeSong(hands, song);
    const { chart } = things;
    const lines = chart.bars.map((bar) => bar.tick);
    // The loops the page offers: every section, and every bar and every two bars in a row that have steps.
    const loops = chart.sections.map((section, i) => ({
      kind: 'section',
      loop: { from: section.firstStep, to: section.lastStep },
      span: [i === 0 ? 0 : section.tick, i + 1 < chart.sections.length ? chart.sections[i + 1].tick : Infinity],
    }));
    for (const size of [1, 2]) {
      for (let bar = 0; bar + size < chart.bars.length; bar++) {
        const span = [lines[bar], lines[bar + size]];
        const inside = chart.steps.filter((step) => step.tick >= span[0] && step.tick < span[1]);
        if (inside.length) loops.push({ kind: `${size} bars`, loop: { from: inside[0].index, to: inside[inside.length - 1].index }, span });
      }
    }
    assert.equal(loops.length, offered, `${hands}: loops`);
    // What went otherwise than every step hit each time round and no strike wrong: told by step numbers and counts.
    const failures = [];
    let played = 0;
    const run = ({ kind, loop, span }, otherFirst, options) => {
      const { wrongAt, hits, notHit, rounds } = playRound(things, { loop, span, otherFirst, ...options });
      played += 1;
      if (wrongAt.length === 0 && notHit === 0 && rounds === 3 && hits === 3 * (loop.to - loop.from + 1)) return;
      const firstStep = wrongAt.filter((step) => step === loop.from).length;
      failures.push(`${kind}, steps ${loop.from} to ${loop.to}, ${JSON.stringify(options)}: ${wrongAt.length} wrong strikes ` +
        `(${firstStep} at the first step), ${hits} steps hit, ${notHit} not, round ${rounds} times`);
    };
    loops.forEach((entry, i) => {
      // As the player waits for the page: the whole of the section, or of the bars.
      run(entry, i % 2 === 1, { mode: 'wait' });
      // And in time, where the loop is the bars its steps span: those bars.
      const { loop } = entry;
      const after = lines.filter((tick) => tick > chart.steps[loop.to].tick);
      if (!after.length || entry.kind === '2 bars') return;
      const spanned = { ...entry, span: [Math.max(...lines.filter((tick) => tick <= chart.steps[loop.from].tick)), Math.min(...after)] };
      run(spanned, i % 2 === 0, { mode: 'tempo', countInBeats: 0 });
      if (entry.kind === 'section') run(spanned, i % 2 === 1, { mode: 'tempo', countInBeats: 4 });
    });
    assert.equal(played, times, `${hands}: loops played`);
    assert.deepEqual(failures.slice(0, 6), [], `${hands}: ${failures.length} of ${played} loops`);
  }
});
