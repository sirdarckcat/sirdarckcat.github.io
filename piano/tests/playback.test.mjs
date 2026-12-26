// Unit tests for playback.js: a chart laid out as timed events for the synth.
// Run with: node --test piano/tests/playback.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { buildChart } from '../chart.js';
import { createPlayback } from '../playback.js';
import { decodeSong, encodeSong } from '../song.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const HANDS = ['both', 'right', 'left'];
const SOUNDS = ['all', 'practised', 'context'];
const PRACTISED = { both: ['L', 'R'], right: ['R'], left: ['L'] };
const MIN_LENGTH = 0.06; // s: no key comes up sooner than this after its strike
const GAP = 0.001; // s: a key comes up at least this long before it is struck again
const FULL_VELOCITY = 127;
const DEFAULT_VELOCITY = 0.7; // for a note whose velocity is not known
const TURN = { pedal: 0, off: 1, on: 2 }; // who goes first at one moment

// ------------------------------------------------------------- helpers

// A Song at 125 BPM with 480 ticks to the beat, so that a tick is a millisecond, from notes
// written as [tick, dur, midi, hand, vel].
function makeSong(notes, extra = {}) {
  const list = notes.map(([tick, dur, midi, hand, vel = 80]) => ({ tick, dur, midi, hand, vel }));
  list.sort((a, b) => a.tick - b.tick || a.midi - b.midi || (a.hand === b.hand ? 0 : a.hand === 'L' ? -1 : 1));
  return {
    id: 'test',
    title: 'Test',
    artist: '',
    credit: '',
    ppq: 480,
    tempo: [{ tick: 0, bpm: 125 }],
    timeSignatures: [{ tick: 0, num: 4, den: 4 }],
    key: null,
    sections: [{ label: 'Song', tick: 0 }],
    notes: list,
    pedal: [],
    chords: [],
    endTick: Math.max(0, ...list.map((note) => note.tick + note.dur)),
    ...extra,
  };
}

// Times come out of floating-point sums; a billionth of a second is close enough.
const round = (seconds) => Math.round(seconds * 1e9) / 1e9;
const tidy = (events) => events.map((event) => ({ ...event, time: round(event.time) }));
// The events of a song written as for makeSong, with their times tidied.
const played = (notes, { hands, sound, ...extra } = {}) =>
  tidy(createPlayback(buildChart(makeSong(notes, extra), { hands }), { sound }).events);
// Events as the tests write them: times in seconds, velocities as the song has them (1 to 127).
const on = (time, midi, vel = 80) => ({ time, type: 'on', midi, velocity: vel / FULL_VELOCITY });
const off = (time, midi) => ({ time, type: 'off', midi });
const pedal = (time, down) => ({ time, type: 'pedal', down });
const ofType = (events, type) => events.filter((event) => event.type === type);

// The Entertainer charted for each choice of hands and laid out for each choice of sound: nine
// playbacks, made once. The numbers the tests below have about it were counted in its MIDI file.
// The file has one velocity for all its notes; here each is as loud as its key is high, so that no
// note can be given the velocity of another without a test noticing.
let made = null;
function committed() {
  if (!made) {
    const inFile = songFrom(readFileSync(SONG_FILE));
    const song = { ...inFile, notes: inFile.notes.map((note) => ({ ...note, vel: note.midi })) };
    const charts = Object.fromEntries(HANDS.map((hands) => [hands, buildChart(song, { hands })]));
    const cases = HANDS.flatMap((hands) => SOUNDS.map((sound) => {
      const chart = charts[hands];
      return { hands, sound, chart, playback: createPlayback(chart, { sound }), name: `${hands} hands, sound "${sound}"` };
    }));
    made = { song, charts, cases, of: (hands, sound) => cases.find((one) => one.hands === hands && one.sound === sound) };
  }
  return made;
}

// The hands whose notes a choice of sound plays, for a choice of hands to practise.
function handsSounded(hands, sound) {
  if (sound === 'all') return ['L', 'R'];
  return ['L', 'R'].filter((hand) => PRACTISED[hands].includes(hand) === (sound === 'practised'));
}

// Two lists that must be the same, entry by entry. When they are not, the message says where
// and shows that one entry (numbers and the kind of event): a whole song is not printed.
function sameList(actual, expected, what) {
  const length = Math.max(actual.length, expected.length);
  let differs = -1;
  for (let i = 0; i < length && differs < 0; i++) if (!isDeepStrictEqual(actual[i], expected[i])) differs = i;
  assert.ok(
    differs < 0,
    `${what}: ${actual.length} entries, ${expected.length} expected; entry ${differs} is ${JSON.stringify(actual[differs])}, `
      + `expected ${JSON.stringify(expected[differs])}`,
  );
}

// Two lists of the very same objects in the same order.
function sameObjects(actual, expected, what) {
  assert.equal(actual.length, expected.length, `${what}: how many`);
  const differs = actual.findIndex((item, i) => item !== expected[i]);
  assert.ok(differs < 0, `${what}: entry ${differs} is another event`);
}

// How hard a song strikes a key at a tick with the hands named: as hard as the loudest note it
// has there in those hands. A velocity that is not known counts as the default.
function loudest(song, { tick, midi }, hands) {
  const there = song.notes.filter((note) => note.tick === tick && note.midi === midi && hands.includes(note.hand));
  assert.ok(there.length > 0, `the song has no note at tick ${tick} on key ${midi} in the hands ${hands}`);
  return Math.max(...there.map((note) => (note.vel > 0 ? Math.min(1, note.vel / FULL_VELOCITY) : DEFAULT_VELOCITY)));
}

// Notes as events by the rules of playback.js, worked out the slow way, note against note:
// every note is a strike, `velocityOf` says how hard, and the song's pedal is added.
function laidOut(chart, notes, velocityOf) {
  const { song, tickToTime } = chart;
  const events = [];
  for (const note of notes) {
    const together = notes.filter((other) => other.midi === note.midi && other.tick === note.tick);
    if (together[0] !== note) continue; // one strike for all of them, told once
    const time = tickToTime(note.tick);
    const written = Math.max(...together.map((other) => tickToTime(other.tick + other.dur)));
    const later = notes.filter((other) => other.midi === note.midi && other.tick > note.tick).map((other) => tickToTime(other.tick));
    const again = Math.min(...later); // Infinity when the key is not struck again
    let release = Math.max(written, time + MIN_LENGTH);
    if (again < Infinity) release = Math.min(release, again - Math.min(GAP, (again - time) / 2));
    const velocity = Math.max(...together.map(velocityOf));
    events.push({ time, type: 'on', midi: note.midi, velocity }, { time: release, type: 'off', midi: note.midi });
  }
  for (const span of song.pedal ?? []) {
    events.push({ time: tickToTime(span.down), type: 'pedal', down: true }, { time: tickToTime(span.up), type: 'pedal', down: false });
  }
  const within = (a, b) => (a.type === 'pedal' ? Number(a.down) - Number(b.down) : a.midi - b.midi);
  return events.sort((a, b) => a.time - b.time || TURN[a.type] - TURN[b.type] || within(a, b));
}

// The events of a chart for a choice of sound, to check the module against: for the song as a
// whole, and for songs made at random. A note of a step stands for what the hands being practised
// strike at its tick on its key (with both practised, the chart makes one note of the two hands
// there), a note of the context for itself.
function slowly(chart, sound) {
  const ofSteps = sound === 'context' ? [] : chart.steps.flatMap((step) => step.notes);
  const ofContext = sound === 'practised' ? [] : chart.context;
  const velocityOf = (note) => loudest(chart.song, note, ofSteps.includes(note) ? PRACTISED[chart.hands] : [note.hand]);
  return laidOut(chart, [...ofSteps, ...ofContext], velocityOf);
}

// The whole arrangement straight from the song, as if the chart had neither steps nor context:
// what sound 'all' must give for every chart of a song that strikes no key twice within a 64th
// note (two such strikes are one note of a step where the chart puts them in one step).
function arrangement(chart) {
  return laidOut(chart, chart.song.notes, (note) => loudest(chart.song, note, ['L', 'R']));
}

// What must hold for any list of events, whatever the song: the order, and that every strike
// has its own release in time.
function assertWellFormed(events, what) {
  const down = new Map(); // key -> the time of its strike, while it is down
  const lastRelease = new Map();
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const where = `${what}: event ${i} (${event.type} at ${event.time})`;
    assert.ok(Number.isFinite(event.time) && event.time >= 0, `${where} has no proper time`);
    if (i > 0) {
      const before = events[i - 1];
      assert.ok(before.time <= event.time, `${where} comes after a later one`);
      if (before.time === event.time) {
        assert.ok(TURN[before.type] <= TURN[event.type], `${where} comes after a ${before.type} of the same moment`);
        if (before.type === event.type && event.type !== 'pedal') {
          assert.ok(before.midi < event.midi, `${where}: keys from the bass up, each once`);
        }
        if (before.type === event.type && event.type === 'pedal') assert.ok(!before.down && event.down, `${where}: up before down`);
      }
    }
    if (event.type === 'pedal') {
      assert.deepEqual(Object.keys(event).sort(), ['down', 'time', 'type'], `${where}: its fields`);
      assert.equal(typeof event.down, 'boolean', `${where}: down`);
    } else if (event.type === 'on') {
      assert.deepEqual(Object.keys(event).sort(), ['midi', 'time', 'type', 'velocity'], `${where}: its fields`);
      assert.ok(event.velocity > 0 && event.velocity <= 1, `${where} has velocity ${event.velocity}`);
      assert.ok(!down.has(event.midi), `${where} strikes key ${event.midi}, which has not been let go`);
      if (lastRelease.has(event.midi)) {
        assert.ok(lastRelease.get(event.midi) < event.time, `${where}: key ${event.midi} was let go no earlier than it is struck again`);
      }
      down.set(event.midi, event.time);
    } else {
      assert.equal(event.type, 'off', `${where}: its type`);
      assert.deepEqual(Object.keys(event).sort(), ['midi', 'time', 'type'], `${where}: its fields`);
      assert.ok(down.has(event.midi), `${where} lets go of key ${event.midi}, which is not down`);
      assert.ok(down.get(event.midi) < event.time, `${where} lets go of key ${event.midi} no later than it was struck`);
      down.delete(event.midi);
      lastRelease.set(event.midi, event.time);
    }
    if (event.type !== 'pedal') assert.ok(Number.isInteger(event.midi), `${where}: its key`);
  }
  assert.equal(down.size, 0, `${what}: ${down.size} keys are never let go`);
}

// Pairs every strike with its release: [{ midi, on, off, velocity }] in the order of the strikes.
function strikesOf(events) {
  const open = new Map();
  const strikes = [];
  for (const event of events) {
    if (event.type === 'on') {
      const strike = { midi: event.midi, on: event.time, off: null, velocity: event.velocity };
      open.set(event.midi, strike);
      strikes.push(strike);
    } else if (event.type === 'off') {
      open.get(event.midi).off = event.time;
    }
  }
  return strikes;
}

// A random number generator that gives the same numbers every run.
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

// ------------------------------------------------------------- notes: strikes and releases

test('a note is a strike at its tick and a release at the end of its written length', () => {
  assert.deepEqual(played([[0, 500, 60, 'R'], [250, 1000, 48, 'L', 127], [1000, 120, 64, 'R', 1]]), [
    on(0, 60),
    on(0.25, 48, 127),
    off(0.5, 60),
    on(1, 64, 1),
    off(1.12, 64),
    off(1.25, 48),
  ]);
});

test('an event has the fields of its kind and no others', () => {
  const { events } = createPlayback(buildChart(makeSong([[0, 500, 60, 'R']], { pedal: [{ down: 100, up: 300 }] })));
  assert.deepEqual(events.map((event) => Object.keys(event)), [
    ['time', 'type', 'midi', 'velocity'],
    ['time', 'type', 'down'],
    ['time', 'type', 'down'],
    ['time', 'type', 'midi'],
  ]);
  assert.deepEqual(tidy(events), [on(0, 60), pedal(0.1, true), pedal(0.3, false), off(0.5, 60)]);
});

test('velocity is the MIDI velocity of the song note over 127: 127 is full, 1 is still a strike', () => {
  const notes = [
    [0, 100, 60, 'R', 127], [200, 100, 60, 'R', 1], [400, 100, 60, 'R', 64], [600, 100, 60, 'R', 96], [800, 100, 60, 'L', 115],
  ];
  const velocities = ofType(createPlayback(buildChart(makeSong(notes))).events, 'on').map((event) => event.velocity);
  assert.deepEqual(velocities, [1, 1 / 127, 64 / 127, 96 / 127, 115 / 127]);
  // 0 and below the synth takes for a release
  assert.ok(velocities.every((velocity) => velocity > 0 && velocity <= 1), 'all above 0 and none above 1');
});

test('each note gets the velocity of the song note at its tick, on its key, in its hand', () => {
  // the same key in the two hands a beat apart, and two keys at one tick: nothing but all three tell the notes apart
  const notes = [[0, 100, 60, 'L', 30], [0, 100, 64, 'L', 40], [0, 100, 67, 'R', 50], [480, 100, 60, 'R', 60], [480, 100, 64, 'L', 70]];
  const expected = [on(0, 60, 30), on(0, 64, 40), on(0, 67, 50), on(0.48, 60, 60), on(0.48, 64, 70)];
  for (const hands of HANDS) assert.deepEqual(ofType(played(notes, { hands }), 'on'), expected, `${hands} hands`);
  assert.deepEqual(ofType(played(notes, { hands: 'right', sound: 'practised' }), 'on'), [on(0, 67, 50), on(0.48, 60, 60)]);
  assert.deepEqual(ofType(played(notes, { hands: 'right', sound: 'context' }), 'on'), [on(0, 60, 30), on(0, 64, 40), on(0.48, 64, 70)]);
});

test('a note whose velocity is not known gets 0.7, the default of the synth, and one above 127 gets 1', () => {
  const song = makeSong([[0, 100, 60, 'R'], [200, 100, 62, 'R'], [400, 100, 64, 'R', 300]]);
  delete song.notes[0].vel;
  song.notes[1].vel = 0;
  const chart = buildChart(song, { hands: 'left' });
  // a note of the chart that the song does not have at all
  const stray = { midi: 72, hand: 'R', tick: 600, dur: 100, time: chart.tickToTime(600), seconds: 0.1 };
  const { events } = createPlayback({ ...chart, context: [...chart.context, stray] });
  assert.deepEqual(ofType(events, 'on').map((event) => [event.midi, event.velocity]), [[60, 0.7], [62, 0.7], [64, 1], [72, 0.7]]);
});

test('which notes sound: those of the steps, those of the other hand, or both', () => {
  const notes = [[0, 400, 72, 'R', 100], [0, 900, 48, 'L', 60], [500, 400, 74, 'R', 100]];
  const right = [on(0, 72, 100), off(0.4, 72), on(0.5, 74, 100), off(0.9, 74)];
  const left = [on(0, 48, 60), off(0.9, 48)];
  const everything = [on(0, 48, 60), on(0, 72, 100), off(0.4, 72), on(0.5, 74, 100), off(0.9, 48), off(0.9, 74)];
  const expected = {
    both: { all: everything, practised: everything, context: [] },
    right: { all: everything, practised: right, context: left },
    left: { all: everything, practised: left, context: right },
  };
  for (const hands of HANDS) {
    for (const sound of SOUNDS) {
      assert.deepEqual(played(notes, { hands, sound }), expected[hands][sound], `${hands} hands, sound "${sound}"`);
    }
    assert.deepEqual(played(notes, { hands }), everything, `${hands} hands: everything sounds when no sound is named`);
  }
  const chart = buildChart(makeSong(notes));
  assert.deepEqual(tidy(createPlayback(chart).events), everything, 'no options at all');
  assert.deepEqual(tidy(createPlayback(chart, {}).events), everything, 'empty options');
});

test('a sound that is none of the three is refused', () => {
  const chart = buildChart(makeSong([[0, 100, 60, 'R']]));
  for (const sound of ['both', 'right', 'left', 'All', '', null, 0, true, ['all']]) {
    assert.throws(() => createPlayback(chart, { sound }), (error) => {
      assert.ok(error instanceof RangeError, `sound ${JSON.stringify(sound)} gives a ${error.constructor.name}`);
      assert.match(error.message, /^sound must be "all", "practised" or "context", not /);
      return true;
    });
  }
});

test('the notes of a rolled chord are struck one after another, as written', () => {
  const chart = buildChart(makeSong([[0, 500, 48, 'L'], [12, 488, 52, 'L'], [24, 476, 55, 'L']]));
  assert.equal(chart.steps.length, 1, 'one step');
  assert.ok(chart.steps[0].rolled);
  assert.deepEqual(tidy(createPlayback(chart).events), [on(0, 48), on(0.012, 52), on(0.024, 55), off(0.5, 48), off(0.5, 52), off(0.5, 55)]);
});

test('times follow the chart through a change of tempo', () => {
  // 120 BPM for two beats, then 60: a beat is half a second, then a whole one
  const song = makeSong([[0, 480, 60, 'R'], [960, 480, 62, 'R'], [1440, 240, 64, 'L']], {
    tempo: [{ tick: 0, bpm: 120 }, { tick: 960, bpm: 60 }],
    pedal: [{ down: 480, up: 1200 }],
  });
  const chart = buildChart(song);
  const { events } = createPlayback(chart);
  assert.deepEqual(tidy(events), [
    on(0, 60), pedal(0.5, true), off(0.5, 60), on(1, 62), pedal(1.5, false), off(2, 62), on(2, 64), off(2.5, 64),
  ]);
  const ticks = [0, 480, 480, 960, 1200, 1440, 1440, 1680];
  assert.deepEqual(
    events.map((event) => event.time), ticks.map(chart.tickToTime), 'each time is exactly what chart.tickToTime gives for its tick',
  );
});

// ------------------------------------------------------------- short notes

test('a key stays down for at least 60 ms, however short its note is written', () => {
  const release = (dur) => played([[1000, dur, 60, 'R']])[1];
  for (const dur of [1, 10, 30, 59, 60]) assert.deepEqual(release(dur), off(1.06, 60), `a note of ${dur} ms`);
  assert.deepEqual(release(61), off(1.061, 60), 'a note of 61 ms is left as written');
  assert.deepEqual(release(500), off(1.5, 60));
});

test('a 64th-note grace at the tempo of the song sounds for 60 ms, and the note it leads to starts on time', () => {
  // 116 BPM: a 64th note is 30 ticks, 32 ms
  const song = makeSong([[450, 29, 70, 'R'], [480, 239, 72, 'R']], { tempo: [{ tick: 0, bpm: 116 }] });
  const chart = buildChart(song);
  const [graceOn, mainOn, graceOff, mainOff] = createPlayback(chart).events;
  assert.deepEqual([graceOn.type, mainOn.type, graceOff.type, mainOff.type], ['on', 'on', 'off', 'off']);
  assert.equal(graceOn.time, chart.tickToTime(450));
  assert.equal(mainOn.time, chart.tickToTime(480));
  assert.equal(graceOff.time, graceOn.time + MIN_LENGTH, 'the grace is held for 60 ms, into the note it leads to (another key)');
  assert.equal(mainOff.time, chart.tickToTime(719));
});

test('the 60 ms never reach the next strike of the same key: fast repeated notes are let go 1 ms before each strike', () => {
  // the same key every 40 ms, written 10 ms long
  assert.deepEqual(played([[0, 10, 60, 'R'], [40, 10, 60, 'R'], [80, 10, 60, 'R']]), [
    on(0, 60),
    off(0.039, 60),
    on(0.04, 60),
    off(0.079, 60),
    on(0.08, 60),
    off(0.14, 60),
  ]);
  // another key struck within the 60 ms cuts nothing short
  assert.deepEqual(played([[0, 10, 60, 'R'], [40, 10, 62, 'R']]), [on(0, 60), on(0.04, 62), off(0.06, 60), off(0.1, 62)]);
});

// ------------------------------------------------------------- a key struck again

test('a key struck again while its earlier note is still held is let go first, 1 ms before the new strike', () => {
  // the left hand holds middle C for two seconds; the right hand strikes it after one
  const notes = [[0, 2000, 60, 'L', 50], [1000, 500, 60, 'R', 100]];
  const twoStrikes = [on(0, 60, 50), off(0.999, 60), on(1, 60, 100), off(1.5, 60)];
  for (const hands of HANDS) assert.deepEqual(played(notes, { hands }), twoStrikes, `${hands} hands`);
  // with only one of the hands sounding there is no second strike, and nothing is cut short
  assert.deepEqual(played(notes, { hands: 'left', sound: 'practised' }), [on(0, 60, 50), off(2, 60)]);
  assert.deepEqual(played(notes, { hands: 'right', sound: 'context' }), [on(0, 60, 50), off(2, 60)]);
  assert.deepEqual(played(notes, { hands: 'right', sound: 'practised' }), [on(1, 60, 100), off(1.5, 60)]);
});

test('a note held right up to the next strike of its key, or to less than 1 ms before it, ends 1 ms before it', () => {
  assert.deepEqual(played([[0, 1000, 60, 'R'], [1000, 500, 60, 'R']]), [on(0, 60), off(0.999, 60), on(1, 60), off(1.5, 60)]);
  // half-millisecond ticks (250 BPM): written to end one tick before the strike
  const halves = { tempo: [{ tick: 0, bpm: 250 }] };
  assert.deepEqual(played([[0, 1999, 60, 'R'], [2000, 1000, 60, 'R']], halves), [on(0, 60), off(0.999, 60), on(1, 60), off(1.5, 60)]);
});

test('a note that already ends 1 ms or more before the next strike of its key is left as written', () => {
  assert.deepEqual(played([[0, 999, 60, 'R'], [1000, 500, 60, 'R']]), [on(0, 60), off(0.999, 60), on(1, 60), off(1.5, 60)]);
  assert.deepEqual(played([[0, 990, 60, 'R'], [1000, 500, 60, 'R']]), [on(0, 60), off(0.99, 60), on(1, 60), off(1.5, 60)]);
});

test('one long note under several strikes of its key ends at the first of them, and each strike has its own length', () => {
  const notes = [[0, 4000, 60, 'L'], [1000, 200, 60, 'R'], [2000, 3000, 60, 'R']];
  assert.deepEqual(played(notes, { hands: 'right' }), [on(0, 60), off(0.999, 60), on(1, 60), off(1.2, 60), on(2, 60), off(5, 60)]);
});

test('strikes of one key less than 2 ms apart: the earlier is let go half-way between them', () => {
  // the two hands on one key a millisecond apart (the chart for both hands would make one note of them)
  const notes = [[0, 500, 60, 'L', 50], [1, 500, 60, 'R', 100]];
  for (const hands of ['right', 'left']) {
    assert.deepEqual(played(notes, { hands }), [on(0, 60, 50), off(0.0005, 60), on(0.001, 60, 100), off(0.501, 60)], `${hands} hands`);
  }
  // exactly 2 ms apart: the full millisecond
  assert.deepEqual(
    played([[0, 500, 60, 'L'], [2, 500, 60, 'R']], { hands: 'right' }),
    [on(0, 60), off(0.001, 60), on(0.002, 60), off(0.502, 60)],
  );
});

test('the two hands on one key at the same moment are one strike: the louder velocity, the later release', () => {
  // whichever hands are practised: as two notes of the chart (one hand its context) or as one note of a step (both)
  const louderRight = [[0, 300, 60, 'R', 100], [0, 800, 60, 'L', 50], [1000, 100, 62, 'R']];
  for (const hands of HANDS) {
    assert.deepEqual(played(louderRight, { hands }), [on(0, 60, 100), off(0.8, 60), on(1, 62), off(1.1, 62)], `${hands} hands`);
  }
  const longerRight = [[0, 800, 60, 'R', 50], [0, 300, 60, 'L', 100]];
  for (const hands of HANDS) assert.deepEqual(played(longerRight, { hands }), [on(0, 60, 100), off(0.8, 60)], `${hands} hands`);
  // each hand alone has its own note, the softer hand too, as steps and as context
  const right = [on(0, 60, 100), off(0.3, 60), on(1, 62), off(1.1, 62)];
  const left = [on(0, 60, 50), off(0.8, 60)];
  assert.deepEqual(played(louderRight, { hands: 'right', sound: 'practised' }), right);
  assert.deepEqual(played(louderRight, { hands: 'right', sound: 'context' }), left);
  assert.deepEqual(played(louderRight, { hands: 'left', sound: 'practised' }), left);
  assert.deepEqual(played(louderRight, { hands: 'left', sound: 'context' }), right);
  // and the merged strike still gives way to the next strike of the key
  const struckAgain = [[0, 300, 60, 'R', 100], [0, 800, 60, 'L', 50], [500, 100, 60, 'R', 70]];
  for (const hands of HANDS) {
    assert.deepEqual(played(struckAgain, { hands }), [on(0, 60, 100), off(0.499, 60), on(0.5, 60, 70), off(0.6, 60)], `${hands} hands`);
  }
});

test('both hands practised: a key the two hands strike together is as loud as the louder of them, whichever the song lists first', () => {
  // The chart for both hands makes one note of the two, with the hand of the one the song lists
  // first. Found under that hand alone, the strike was as loud as the first: 40 here, where the
  // charts for one hand play 110.
  const softerFirst = [[0, 100, 60, 'L', 40], [0, 900, 60, 'R', 110]];
  const expected = [on(0, 60, 110), off(0.9, 60)];
  assert.deepEqual(played(softerFirst, { hands: 'both' }), expected, 'everything');
  assert.deepEqual(played(softerFirst, { hands: 'both', sound: 'practised' }), expected, 'the steps');
  assert.deepEqual(played(softerFirst, { hands: 'both', sound: 'context' }), [], 'there is no other hand');
  for (const hands of ['right', 'left']) assert.deepEqual(played(softerFirst, { hands }), expected, `${hands} hands`);
  // not a song that only a test can make: the song file format takes it, and lists the left hand first as every song does
  const valid = decodeSong(encodeSong(makeSong(softerFirst)));
  assert.deepEqual(valid.notes.map((note) => [note.hand, note.vel]), [['L', 40], ['R', 110]]);
  for (const hands of HANDS) {
    assert.deepEqual(tidy(createPlayback(buildChart(valid, { hands })).events), expected, `a valid song, ${hands} hands`);
  }

  // in a rolled chord, where the hands meet after the step has begun: found at the tick of the note, not of the step
  const rolled = [[0, 500, 48, 'L'], [15, 485, 60, 'L', 40], [15, 485, 60, 'R', 110]];
  assert.ok(buildChart(makeSong(rolled)).steps.length === 1 && buildChart(makeSong(rolled)).steps[0].rolled, 'one step, rolled');
  for (const hands of HANDS) {
    assert.deepEqual(played(rolled, { hands }), [on(0, 48), on(0.015, 60, 110), off(0.5, 48), off(0.5, 60)], `rolled, ${hands} hands`);
  }

  // a song written by hand, whose notes come in any order: either hand first, either hand the louder
  for (const first of ['L', 'R']) {
    for (const louder of ['L', 'R']) {
      const note = (hand) => ({ tick: 480, dur: hand === 'L' ? 100 : 900, midi: 60, hand, vel: hand === louder ? 110 : 40 });
      const song = { ...makeSong([]), notes: [note(first), note(first === 'L' ? 'R' : 'L')], endTick: 1380 };
      for (const hands of HANDS) {
        const events = tidy(createPlayback(buildChart(song, { hands })).events);
        assert.deepEqual(events, [on(0.48, 60, 110), off(1.38, 60)], `${hands} hands; the ${first} hand first, the ${louder} hand louder`);
      }
    }
  }

  // a hand whose velocity is not known strikes with 0.7, and that is what counts against the other hand
  for (const [vel, velocity] of [[30, DEFAULT_VELOCITY], [127, 1]]) {
    const song = makeSong([[0, 100, 60, 'L'], [0, 100, 60, 'R', vel]]);
    delete song.notes[0].vel;
    for (const hands of HANDS) {
      const strikes = ofType(createPlayback(buildChart(song, { hands })).events, 'on');
      assert.deepEqual(strikes.map((event) => event.velocity), [velocity], `${hands} hands, the right hand at ${vel}`);
    }
  }
});

test('a key that a step holds once for two strikes (see buildChart) is one strike, with the velocity of the first', () => {
  // the key struck at 0 and again 20 ms later, within a 64th note: as one note of a step, and as two notes
  const once = (vel) => [on(0, 60, vel), off(0.12, 60)];
  const twice = (first, second) => [on(0, 60, first), off(0.019, 60), on(0.02, 60, second), off(0.12, 60)];
  // one hand twice: one note of its step, two notes of the other hand's context
  const softerSecond = [[0, 10, 60, 'R', 90], [20, 100, 60, 'R', 40]];
  for (const hands of ['both', 'right']) assert.deepEqual(played(softerSecond, { hands }), once(90), `${hands} hands`);
  assert.deepEqual(played(softerSecond, { hands: 'left' }), twice(90, 40));
  // the first, not the louder
  const louderSecond = [[0, 10, 60, 'R', 40], [20, 100, 60, 'R', 90]];
  for (const hands of ['both', 'right']) assert.deepEqual(played(louderSecond, { hands }), once(40), `${hands} hands`);
  assert.deepEqual(played(louderSecond, { hands: 'left' }), twice(40, 90));
  // one hand after the other: one note of a step only when both are practised, as loud as the hand that is first
  const handOverHand = [[0, 10, 60, 'L', 40], [20, 100, 60, 'R', 90]];
  assert.deepEqual(played(handOverHand, { hands: 'both' }), once(40));
  for (const hands of ['right', 'left']) assert.deepEqual(played(handOverHand, { hands }), twice(40, 90), `${hands} hands`);
  // the first strike is the two hands at once: the louder of them, and the strike that follows in the step does not count
  const togetherThenAgain = [[0, 10, 60, 'L', 30], [0, 10, 60, 'R', 100], [20, 100, 60, 'R', 127]];
  for (const hands of ['both', 'right']) assert.deepEqual(played(togetherThenAgain, { hands }), once(100), `${hands} hands`);
  assert.deepEqual(played(togetherThenAgain, { hands: 'left' }), twice(100, 127));
});

test('a song written by hand that has a note twice (the same tick, key and hand) strikes it once, with the louder velocity', () => {
  const expected = [on(0, 60, 110), off(0.3, 60)];
  for (const notes of [[[0, 100, 60, 'R', 110], [0, 300, 60, 'R', 30]], [[0, 300, 60, 'R', 30], [0, 100, 60, 'R', 110]]]) {
    const which = `the ${notes[0][4] === 110 ? 'louder' : 'softer'} first`;
    for (const hands of HANDS) assert.deepEqual(played(notes, { hands }), expected, `${hands} hands, ${which}`);
    // one note of a step, and two notes of the context
    assert.deepEqual(played(notes, { hands: 'right', sound: 'practised' }), expected, `as a step, ${which}`);
    assert.deepEqual(played(notes, { hands: 'left', sound: 'context' }), expected, `as context, ${which}`);
  }
});

// ------------------------------------------------------------- pedal and order

test('the pedal goes down and comes up where the song has it, whatever sounds', () => {
  const notes = [[0, 400, 72, 'R'], [0, 900, 48, 'L']];
  const spans = { pedal: [{ down: 100, up: 500 }, { down: 500, up: 900 }, { down: 1200, up: 1300 }] };
  const moves = [pedal(0.1, true), pedal(0.5, false), pedal(0.5, true), pedal(0.9, false), pedal(1.2, true), pedal(1.3, false)];
  for (const hands of HANDS) {
    for (const sound of SOUNDS) {
      assert.deepEqual(ofType(played(notes, { hands, sound, ...spans }), 'pedal'), moves, `${hands} hands, sound "${sound}"`);
    }
  }
  assert.deepEqual(
    played(notes, { hands: 'both', sound: 'context', ...spans }), moves, 'with no notes to sound, the pedal is all there is',
  );
  assert.deepEqual(played(notes, { hands: 'right', sound: 'context', ...spans }), [
    on(0, 48),
    pedal(0.1, true),
    pedal(0.5, false),
    pedal(0.5, true),
    pedal(0.9, false), // the pedal and the key come up together: the pedal is told first
    off(0.9, 48),
    pedal(1.2, true),
    pedal(1.3, false),
  ]);
});

test('at one moment the pedal moves first (up before down), then keys come up, then keys go down, from the bass up', () => {
  const notes = [
    [0, 500, 64, 'R'], [0, 500, 60, 'R'], [0, 500, 43, 'L'], // a chord let go at 0.5 s
    [500, 500, 67, 'R'], [500, 500, 62, 'R'], [500, 500, 36, 'L'], // and the next one struck at that moment
  ];
  const events = played(notes, { pedal: [{ down: 200, up: 500 }, { down: 500, up: 800 }] });
  assert.deepEqual(events, [
    on(0, 43), on(0, 60), on(0, 64),
    pedal(0.2, true),
    pedal(0.5, false), pedal(0.5, true),
    off(0.5, 43), off(0.5, 60), off(0.5, 64),
    on(0.5, 36), on(0.5, 62), on(0.5, 67),
    pedal(0.8, false),
    off(1, 36), off(1, 62), off(1, 67),
  ]);
});

test('a release and a strike written at the same tick have exactly the same time, the release first', () => {
  const chart = buildChart(makeSong([[0, 333, 60, 'R'], [333, 333, 62, 'R'], [666, 334, 64, 'L']]));
  const { events } = createPlayback(chart);
  assert.deepEqual(events.map((event) => `${event.type} ${event.midi}`), ['on 60', 'off 60', 'on 62', 'off 62', 'on 64', 'off 64']);
  assert.equal(events[1].time, events[2].time);
  assert.equal(events[3].time, events[4].time);
  assert.equal(events[3].time, chart.tickToTime(666));
});

test('the last release comes exactly at chart.duration; only the pedal, or a last note shorter than 60 ms, ends after that', () => {
  const ending = (dur, extra) => {
    const chart = buildChart(makeSong([[0, 700, 48, 'L'], [333, 367, 60, 'R'], [700, dur, 62, 'R']], extra));
    const { events, between } = createPlayback(chart);
    return { events, duration: chart.duration, left: tidy(between(chart.duration, Infinity)) };
  };
  for (const extra of [{}, { pedal: [{ down: 100, up: 900 }] }]) {
    const { events, duration, left } = ending(333, extra);
    assert.equal(events[events.length - 1].time, duration);
    assert.deepEqual(left, [off(1.033, 62)]);
  }
  assert.deepEqual(ending(333, { pedal: [{ down: 100, up: 1200 }] }).left, [off(1.033, 62), pedal(1.2, false)]);
  assert.deepEqual(ending(10).left, [off(0.76, 62)]);
});

// ------------------------------------------------------------- nothing to play

test('an empty chart gives no events', () => {
  for (const hands of HANDS) {
    for (const sound of SOUNDS) {
      const playback = createPlayback(buildChart(makeSong([]), { hands }), { sound });
      assert.deepEqual(playback.events, [], `${hands} hands, sound "${sound}"`);
      assert.deepEqual(playback.between(-Infinity, Infinity), []);
      assert.deepEqual(playback.between(0, 10), []);
    }
  }
  // a song written by hand may leave nearly everything out
  const bare = createPlayback(buildChart({ ppq: 480, notes: [] }));
  assert.deepEqual(bare.events, []);
  assert.deepEqual(bare.between(0, 1), []);
  assert.deepEqual(played([[0, 100, 60, 'R']], { hands: 'left', sound: 'practised' }), [], 'a hand with no notes');
});

test('a song written by hand without a pedal plays', () => {
  const song = { ppq: 480, notes: [{ tick: 0, dur: 480, midi: 60, hand: 'R' }] };
  assert.deepEqual(tidy(createPlayback(buildChart(song)).events), [
    { time: 0, type: 'on', midi: 60, velocity: DEFAULT_VELOCITY }, off(0.5, 60),
  ]);
});

// ------------------------------------------------------------- the list and its windows

test('the list and its events are frozen, and the chart is left as it was', () => {
  const chart = buildChart(makeSong([[0, 500, 60, 'R'], [0, 900, 48, 'L']], { pedal: [{ down: 100, up: 300 }] }), { hands: 'right' });
  const before = JSON.stringify(chart);
  const { events } = createPlayback(chart);
  assert.equal(JSON.stringify(chart), before, 'the chart is not changed');
  assert.ok(Object.isFrozen(events), 'the list');
  assert.ok(events.length === 6 && events.every(Object.isFrozen), 'every event');
  assert.throws(() => events.push(off(9, 60)), TypeError);
  assert.throws(() => events.sort(), TypeError);
  assert.throws(() => {
    events[0].time = 9;
  }, TypeError);
  // what the chart becomes later does not reach the events
  chart.context.length = 0;
  chart.steps.length = 0;
  assert.equal(events.length, 6);
});

test('between gives exactly the events with from <= time < to', () => {
  const notes = [[0, 500, 60, 'R'], [0, 500, 64, 'R'], [500, 500, 62, 'R'], [1000, 250, 65, 'R']];
  const { events, between } = createPlayback(buildChart(makeSong(notes)));
  assert.deepEqual(tidy(events), [on(0, 60), on(0, 64), off(0.5, 60), off(0.5, 64), on(0.5, 62), off(1, 62), on(1, 65), off(1.25, 65)]);
  const window = (from, to) => between(from, to).map((event) => events.indexOf(event));
  assert.deepEqual(window(0, 0.5), [0, 1], 'the start is in, the end is out');
  assert.deepEqual(window(0.5, 1), [2, 3, 4]);
  assert.deepEqual(window(0.5, 0.5), [], 'an empty window');
  assert.deepEqual(window(0, Number.MIN_VALUE), [0, 1], 'the smallest window there is');
  assert.deepEqual(window(-1, 0), []);
  assert.deepEqual(window(-Number.MIN_VALUE, 0), []);
  assert.deepEqual(window(0.25, 0.75), [2, 3, 4]);
  assert.deepEqual(window(0.2, 0.4), [], 'between two events');
  assert.deepEqual(window(1.25, 2), [7], 'the last event');
  assert.deepEqual(window(1.2500001, 2), []);
  assert.deepEqual(window(1, 1.25), [5, 6]);
  assert.deepEqual(window(-Infinity, Infinity), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(window(-Infinity, 0.5), [0, 1]);
  assert.deepEqual(window(1, Infinity), [5, 6, 7]);
  assert.deepEqual(window(5, Infinity), []);
  assert.deepEqual(window(1, 0), [], 'a window that runs backwards');
  assert.deepEqual(window(Infinity, -Infinity), []);
  for (const [from, to] of [[NaN, 1], [0, NaN], [NaN, NaN], [undefined, 1], [0, undefined], [undefined, undefined]]) {
    assert.deepEqual(between(from, to), [], `a bound that is not a number: ${from}, ${to}`);
  }
  assert.deepEqual(between(), []);
});

test('between hands out a new list of the same events each time', () => {
  const { events, between } = createPlayback(buildChart(makeSong([[0, 500, 60, 'R'], [500, 500, 62, 'R']])));
  const first = between(0, 1);
  const second = between(0, 1);
  assert.notEqual(first, second);
  sameObjects(first, events.slice(0, 3), 'the events of the window');
  sameObjects(second, first, 'the same events again');
  first.length = 0;
  first.push('mine');
  assert.equal(between(0, 1).length, 3, 'what the caller does to its list changes nothing');
  assert.notEqual(between(5, 6), between(5, 6), 'an empty window gives a list of its own too');
  assert.ok(!Object.isFrozen(between(5, 6)) && !Object.isFrozen(between(0, 1)));
});

// ------------------------------------------------------------- the song

test('the song: every note of the kind asked for is struck exactly once, at its time and with its velocity', () => {
  const { song, cases } = committed();
  const counts = {
    both: { all: 2581, practised: 2581, context: 0 },
    right: { all: 2581, practised: 1373, context: 1208 },
    left: { all: 2581, practised: 1208, context: 1373 },
  };
  for (const { hands, sound, chart, playback, name } of cases) {
    const sounded = handsSounded(hands, sound);
    // straight from the song: where, which key, how hard
    const expected = song.notes
      .filter((note) => sounded.includes(note.hand))
      .map((note) => [chart.tickToTime(note.tick), note.midi, note.vel / 127])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const strikes = ofType(playback.events, 'on').map((event) => [event.time, event.midi, event.velocity]);
    assert.equal(strikes.length, counts[hands][sound], `${name}: how many strikes`);
    sameList(strikes, expected, `${name}: the strikes [time, key, velocity]`);
    assert.equal(
      new Set(strikes.map(([time, midi]) => `${time} ${midi}`)).size, strikes.length, `${name}: no key is struck twice at one moment`,
    );
  }
});

test('the song: the velocity its file has for every note, 90, comes out as 90/127', () => {
  const { events } = createPlayback(buildChart(songFrom(readFileSync(SONG_FILE))));
  const tally = new Map();
  for (const event of ofType(events, 'on')) tally.set(event.velocity, (tally.get(event.velocity) ?? 0) + 1);
  assert.deepEqual([...tally], [[90 / 127, 2581]]);
});

test('the song: every strike has its release, after it and before the key is struck again; the list is in order', () => {
  for (const { playback, name } of committed().cases) assertWellFormed(playback.events, name);
});

test('the song: a key is let go where its note ends, 60 ms after its strike at the earliest, 1 ms before the next at the latest', () => {
  for (const { hands, sound, chart, playback, name } of committed().cases) {
    const sounded = handsSounded(hands, sound);
    const notes = chart.song.notes.filter((note) => sounded.includes(note.hand));
    // the next strike of each note's key, found by going through the song backwards
    const nextStrike = new Map();
    const expected = [];
    for (let i = notes.length - 1; i >= 0; i--) {
      const note = notes[i];
      const struck = chart.tickToTime(note.tick);
      const again = nextStrike.get(note.midi) ?? Infinity;
      const release = Math.min(
        Math.max(chart.tickToTime(note.tick + note.dur), struck + MIN_LENGTH), again - Math.min(GAP, (again - struck) / 2),
      );
      expected.push([struck, note.midi, release]);
      nextStrike.set(note.midi, struck);
    }
    expected.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    sameList(strikesOf(playback.events).map((strike) => [strike.on, strike.midi, strike.off]), expected, `${name}: [strike, key, release]`);
  }
});

test('the song is played as written: of its 2581 releases 370 are moved, where a key is struck again at the very end of its note', () => {
  const { song, of, cases } = committed();
  // for the hands that sound; of the 370, six are an F of the right hand that the left hand strikes next
  const struckAtTheEnd = { LR: 370, R: 184, L: 180, '': 0 };
  for (const { hands, sound, chart, playback, name } of cases) {
    const sounded = handsSounded(hands, sound);
    const written = new Map(); // [strike, key] -> where the note ends as written
    for (const note of song.notes) {
      if (sounded.includes(note.hand)) written.set(`${chart.tickToTime(note.tick)} ${note.midi}`, chart.tickToTime(note.tick + note.dur));
    }
    const strikes = strikesOf(playback.events);
    const moved = strikes.filter((strike) => strike.off !== written.get(`${strike.on} ${strike.midi}`));
    assert.equal(moved.length, struckAtTheEnd[sounded.join('')], `${name}: releases that are not exactly at the written end`);
    for (const strike of moved) {
      const end = written.get(`${strike.on} ${strike.midi}`);
      const again = strikes.find((other) => other.midi === strike.midi && other.on > strike.on).on;
      assert.equal(end, again, `${name}: the note is written to last exactly until the key is struck again`);
      assert.equal(strike.off, again - GAP, `${name}: it is let go a millisecond before`);
    }
    assert.ok(strikes.every((strike) => strike.off - strike.on >= MIN_LENGTH), `${name}: no note of the song is shorter than 60 ms`);
  }
  // the shortest notes of the song, its 882 sixteenths, are 120 ticks: 129.3 ms, and 128.3 where the key is struck again at once
  const sixteenth = (120 * 60) / (116 * 480);
  const lengths = strikesOf(of('both', 'all').playback.events).map((strike) => strike.off - strike.on);
  const shortest = [sixteenth - GAP, sixteenth].map((length) => lengths.filter((one) => Math.abs(one - length) < 1e-9).length);
  assert.deepEqual(shortest, [79, 803], 'the sixteenths let go early, and the others');
  assert.equal(lengths.filter((length) => length < sixteenth + 0.01).length, 882, 'nothing is shorter');
});

test('the song: the pedal moves where song.pedal has it, through chart.tickToTime, whatever sounds', () => {
  const { song, cases } = committed();
  assert.equal(song.pedal.length, 18, 'the pedal spans of the song');
  for (const { chart, playback, name } of cases) {
    const expected = song.pedal.flatMap((span) => [[chart.tickToTime(span.down), true], [chart.tickToTime(span.up), false]]);
    sameList(ofType(playback.events, 'pedal').map((event) => [event.time, event.down]), expected, `${name}: the pedal [time, down]`);
  }
});

test('the song: the events are exactly what the rules give when worked out note against note', () => {
  for (const { chart, sound, playback, name } of committed().cases) sameList(playback.events, slowly(chart, sound), name);
});

test('the song: the whole arrangement sounds the same whichever hands are practised, and each hand the same as steps or as context', () => {
  const { of } = committed();
  const events = (hands, sound) => of(hands, sound).playback.events;
  sameList(events('both', 'all'), arrangement(of('both', 'all').chart), 'everything, against the song without its chart');
  sameList(events('right', 'all'), events('both', 'all'), 'everything, right hand practised');
  sameList(events('left', 'all'), events('both', 'all'), 'everything, left hand practised');
  sameList(events('both', 'practised'), events('both', 'all'), 'both hands practised: the steps are everything');
  sameList(events('left', 'context'), events('right', 'practised'), 'the right hand');
  sameList(events('right', 'context'), events('left', 'practised'), 'the left hand');
  assert.ok(events('both', 'context').every((event) => event.type === 'pedal'), 'both hands practised: no other hand, only the pedal');
  assert.equal(events('both', 'context').length, 36);
  assert.equal(events('both', 'all').length, 2 * 2581 + 36);
});

test('the song: it starts at 0, its last chord is let go exactly at chart.duration, and the pedal lifts after that', () => {
  for (const { hands, sound, chart, playback, name } of committed().cases.filter((one) => one.playback.events.length > 36)) {
    const { events, between } = playback;
    assert.equal(events[0].time, 0, `${name}: the pickup starts at 0`);
    // so a loop over windows that stops at chart.duration still has the last releases to send, and the pedal
    const left = between(chart.duration, Infinity);
    const lastChord = { L: 2, R: 4 }; // keys in each hand
    const keys = handsSounded(hands, sound).reduce((sum, hand) => sum + lastChord[hand], 0);
    assert.equal(left.length, keys + 1, `${name}: how many are left`);
    const releases = left.slice(0, keys);
    assert.ok(releases.every((event) => event.type === 'off' && event.time === chart.duration), `${name}: the releases of the chord`);
    assert.deepEqual(left[keys], { time: chart.tickToTime(142500), type: 'pedal', down: false }, `${name}: the last event`);
    sameObjects([...between(-Infinity, chart.duration), ...left], events, `${name}: the window up to chart.duration, and the rest`);
  }
});

test('the song: the pedal\'s place at a starting point is that of the last pedal event before it', () => {
  const { song, of } = committed();
  const { chart, playback } = of('both', 'all');
  const random = seeded(7);
  for (let i = 0; i < 300; i++) {
    const time = random() * chart.duration;
    const tick = chart.timeToTick(time);
    const expected = song.pedal.some((span) => span.down < tick && tick <= span.up);
    const last = playback.between(-Infinity, time).findLast((event) => event.type === 'pedal');
    assert.equal(last ? last.down : false, expected, `at ${time} s`);
  }
});

test('the song: a transposed chart plays transposed', () => {
  const { song, of } = committed();
  const moved = (events, semitones) => events.map((event) => (event.type === 'pedal' ? event : { ...event, midi: event.midi + semitones }));
  // the song runs from key 30 to key 91: up to 17 semitones up and 9 down everything stays on the piano
  for (const semitones of [3, -5, 12]) {
    const chart = buildChart(song, { transpose: semitones });
    assert.equal(chart.song.notes.length, 2581, 'no note leaves the piano');
    sameList(createPlayback(chart).events, moved(of('both', 'all').playback.events, semitones), `${semitones} semitones`);
    for (const hands of ['right', 'left']) {
      const hand = createPlayback(buildChart(song, { hands, transpose: semitones }), { sound: 'practised' }).events;
      sameList(hand, moved(of(hands, 'practised').playback.events, semitones), `${hands} hand, ${semitones} semitones`);
    }
  }
  // further than that, the notes that leave the piano (A0 to C8) are left out, as the chart leaves them out
  for (const [semitones, left] of [[-12, 2579], [24, 2411], [30, 2203]]) {
    const chart = buildChart(song, { transpose: semitones });
    const { events } = createPlayback(chart);
    const expected = song.notes
      .filter((note) => note.midi + semitones >= 21 && note.midi + semitones <= 108)
      .map((note) => [chart.tickToTime(note.tick), note.midi + semitones, note.vel / 127])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    assert.equal(expected.length, left, `${semitones} semitones: the notes left`);
    sameList(
      ofType(events, 'on').map((event) => [event.time, event.midi, event.velocity]), expected, `${semitones} semitones: the strikes`,
    );
    assertWellFormed(events, `${semitones} semitones`);
    sameList(events, slowly(chart, 'all'), `${semitones} semitones: all events`);
  }
});

test('the song: between gives exactly the half-open window, for bounds on events, between them and far outside', () => {
  const { cases, of } = committed();
  // what the contract says, event by event
  const window = (events, from, to) => events.filter((event) => from <= event.time && event.time < to);
  // every pair of bounds from a list: all three kinds of list (everything, one hand, the pedal alone)
  for (const { chart, playback, name } of [of('both', 'all'), of('right', 'context'), of('both', 'context')]) {
    const { events, between } = playback;
    const bounds = [-Infinity, -1, 0, Number.MIN_VALUE, 20, chart.duration / 2, chart.duration, chart.duration + 1, Infinity, NaN];
    for (const i of [0, 2, 35, 1234, events.length - 1].filter((index) => index < events.length)) {
      const { time } = events[i];
      // the time of an event, a hair below it and above it, and a little later
      bounds.push(time, time - time * Number.EPSILON, time + time * Number.EPSILON, time + 1e-9, time + 1 / 60);
    }
    for (const from of bounds) {
      for (const to of bounds) sameObjects(between(from, to), window(events, from, to), `${name}: from ${from} to ${to}`);
    }
  }
  // windows anywhere, from the length of a frame to half a minute
  for (const { chart, playback, name } of cases) {
    const { events, between } = playback;
    const random = seeded(2024);
    for (let i = 0; i < 300; i++) {
      const from = -5 + random() * (chart.duration + 10);
      const to = from + [1 / 60, 0.1, 1, 30][i % 4] * random();
      sameObjects(between(from, to), window(events, from, to), `${name}: from ${from} to ${to}`);
    }
  }
});

test('the song: windows that follow on from each other give every event exactly once', () => {
  for (const { chart, playback, name } of committed().cases) {
    const { events, between } = playback;
    const through = (bounds) => {
      const got = [];
      for (let i = 1; i < bounds.length; i++) got.push(...between(bounds[i - 1], bounds[i]));
      return got;
    };
    const end = chart.duration + 1;
    // animation frames, each starting where the one before ended, the way a running clock adds up
    const frames = [-0.25];
    while (frames[frames.length - 1] < end) frames.push(frames[frames.length - 1] + 1 / 60);
    sameObjects(through(frames), events, `${name}: frames of a 60th of a second`);
    // frames counted out instead of added up
    sameObjects(through(Array.from({ length: Math.ceil(end * 50) + 1 }, (_, i) => i / 50)), events, `${name}: frames of a 50th`);
    // windows of any length
    const random = seeded(99);
    const uneven = [-1];
    while (uneven[uneven.length - 1] < end) uneven.push(uneven[uneven.length - 1] + random() * random() * 3);
    sameObjects(through(uneven), events, `${name}: uneven windows`);
    // windows cut exactly at the events' own times: each holds the events of one moment
    const moments = [...new Set(events.map((event) => event.time))];
    sameObjects(through([...moments, Infinity]), events, `${name}: windows cut at every event`);
    for (let i = 0; i < moments.length; i += 97) {
      const got = between(moments[i], moments[i + 1] ?? Infinity);
      assert.ok(got.length > 0 && got.every((event) => event.time === moments[i]), `${name}: the window from one moment to the next`);
    }
    sameObjects(through([-Infinity, Infinity]), events, `${name}: one window for everything`);
    sameObjects(through([-Infinity, 0, chart.duration, Infinity]), events, `${name}: three windows`);
  }
});

// ------------------------------------------------------------- any song

test('songs made at random: the events are in order, every strike has its release in time, and they are what the rules give', () => {
  const random = seeded(31337);
  const pick = (list) => list[Math.floor(random() * list.length)];
  let restrikes = 0;
  let together = 0;
  let short = 0;
  for (let round = 0; round < 150; round++) {
    // few keys on a coarse grid of ticks, so that keys are struck again, held over each other and struck by both hands at once
    const keys = Array.from({ length: 2 + Math.floor(random() * 5) }, () => 40 + Math.floor(random() * 40));
    const grid = pick([1, 7, 30, 120]);
    const lengths = [1, 5, 29, 59, 60, 61, 119, 480, 2400];
    const notes = new Map(); // one note at most for a tick, a key and a hand
    for (let i = 5 + Math.floor(random() * 50); i > 0; i--) {
      const [tick, midi, hand] = [Math.floor(random() * 60) * grid, pick(keys), pick(['L', 'R'])];
      notes.set(`${tick} ${midi} ${hand}`, [tick, pick(lengths), midi, hand, 1 + Math.floor(random() * 127)]);
    }
    const pedalSpans = [];
    for (let tick = Math.floor(random() * 500); pedalSpans.length < 4; ) {
      const up = tick + 1 + Math.floor(random() * 900);
      pedalSpans.push({ down: tick, up });
      tick = up + Math.floor(random() * 3) * 200;
    }
    const changing = [{ tick: 0, bpm: 90 }, { tick: 960, bpm: 200 }, { tick: 2400, bpm: 47.5 }];
    const tempo = pick([[{ tick: 0, bpm: 125 }], [{ tick: 0, bpm: 116 }], changing]);
    const song = makeSong([...notes.values()], { pedal: pedalSpans, tempo });
    for (const hands of HANDS) {
      const chart = buildChart(song, { hands, transpose: pick([0, 0, 0, 5, -3]) });
      for (const sound of SOUNDS) {
        const name = `song ${round}, ${hands} hands, sound "${sound}"`;
        const { events, between } = createPlayback(chart, { sound });
        assertWellFormed(events, name);
        sameList(events, slowly(chart, sound), name);
        const strikes = strikesOf(events);
        for (const strike of strikes) {
          const where = `${name}: key ${strike.midi}, struck at ${strike.on},`;
          const again = strikes.find((other) => other.midi === strike.midi && other.on > strike.on);
          const room = again ? again.on - strike.on : Infinity;
          if (again) restrikes++;
          if (again && room >= 2 * GAP) assert.ok(strike.off <= again.on - GAP, `${where} is let go less than 1 ms before its next strike`);
          // (a sum and a difference of times may each be a rounding error out)
          if (room > MIN_LENGTH + GAP + 1e-9) assert.ok(strike.off - strike.on > MIN_LENGTH - 1e-9, `${where} is down for less than 60 ms`);
          else short++;
        }
        const sounded = [
          ...(sound === 'context' ? [] : chart.steps.flatMap((step) => step.notes)),
          ...(sound === 'practised' ? [] : chart.context),
        ];
        const moments = new Set(sounded.map((note) => `${note.tick} ${note.midi}`));
        together += sounded.length - moments.size;
        assert.equal(strikes.length, moments.size, `${name}: one strike for each key at each moment`);
        // and its windows
        const cuts = [-Infinity];
        for (let cut = -0.5; cut < chart.duration + 1; cut += random() * 0.3) cuts.push(cut);
        cuts.push(...events.slice(0, 20).map((event) => event.time), Infinity);
        cuts.sort((a, b) => a - b);
        const got = [];
        for (let i = 1; i < cuts.length; i++) got.push(...between(cuts[i - 1], cuts[i]));
        sameObjects(got, events, `${name}: windows that follow on from each other`);
      }
    }
  }
  // the songs did put the rules to the test (measured: 15081, 239 and 5459)
  const counted = `keys struck again: ${restrikes}, two hands on a key at once: ${together}, no room for 60 ms: ${short}`;
  assert.ok(restrikes > 5000 && together > 100 && short > 1000, counted);
});

test('songs made at random with no key struck twice within a 64th note: everything is the same list whichever hands are practised', () => {
  const random = seeded(4242);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const velocityOf = (note) => (note.vel > 0 ? Math.min(1, note.vel / FULL_VELOCITY) : DEFAULT_VELOCITY);
  let unisons = 0; // notes of the steps for both hands that stand for the two hands on a key
  let softerOwn = 0; // those of them where the hand the note carries is the softer of the two
  let unknown = 0; // those where one of the two has no velocity
  let rolled = 0; // and those that are struck after their step has begun
  for (let round = 0; round < 200; round++) {
    // Few keys, on grids fine and coarse. A key is struck again only more than a 64th note (30
    // ticks) later, so a step holds a key twice only where the two hands meet on it.
    const keys = Array.from({ length: 2 + Math.floor(random() * 6) }, () => 40 + Math.floor(random() * 40));
    const grid = pick([1, 7, 31, 120]);
    const lengths = [1, 5, 29, 59, 60, 61, 119, 480, 2400];
    const notes = new Map(); // one note at most for a tick, a key and a hand
    const struck = new Map(); // key -> the ticks it is struck at
    for (let i = 5 + Math.floor(random() * 50); i > 0; i--) {
      let [tick, midi] = [Math.floor(random() * 60) * grid, pick(keys)];
      // every third note or so goes where a hand already is: half of those are for the other hand
      if (notes.size > 0 && random() < 0.3) [tick, , midi] = pick([...notes.values()]);
      const ticks = struck.get(midi) ?? [];
      if (ticks.some((other) => other !== tick && Math.abs(other - tick) <= 30)) continue;
      struck.set(midi, [...ticks, tick]);
      const hand = pick(['L', 'R']);
      notes.set(`${tick} ${midi} ${hand}`, [tick, pick(lengths), midi, hand, 1 + Math.floor(random() * 127)]);
    }
    const pedalSpans = [];
    for (let tick = Math.floor(random() * 500); pedalSpans.length < 3; ) {
      const up = tick + 1 + Math.floor(random() * 900);
      pedalSpans.push({ down: tick, up });
      tick = up + Math.floor(random() * 3) * 200;
    }
    const tempo = pick([[{ tick: 0, bpm: 125 }], [{ tick: 0, bpm: 116 }], [{ tick: 0, bpm: 90 }, { tick: 960, bpm: 200 }]]);
    const song = makeSong([...notes.values()], { pedal: pedalSpans, tempo });
    for (const note of song.notes) if (random() < 0.1) delete note.vel; // not known: 0.7

    const transpose = pick([0, 0, 5, -3]);
    const events = {};
    let whole = null; // the arrangement straight from the song: the same for every chart of it
    for (const hands of HANDS) {
      const chart = buildChart(song, { hands, transpose });
      whole ??= arrangement(chart);
      events[hands] = Object.fromEntries(SOUNDS.map((sound) => [sound, createPlayback(chart, { sound }).events]));
      sameList(events[hands].all, whole, `song ${round}: everything, ${hands} hands practised`);
      sameList(events[hands].all, slowly(chart, 'all'), `song ${round}, ${hands} hands: what the rules give for the notes of the chart`);
      if (hands !== 'both') continue;
      // the notes of its steps that stand for the two hands
      for (const step of chart.steps) {
        for (const note of step.notes) {
          const there = chart.song.notes.filter((other) => other.tick === note.tick && other.midi === note.midi);
          if (there.length < 2) continue;
          const [own, other] = [there.find((one) => one.hand === note.hand), there.find((one) => one.hand !== note.hand)];
          unisons++;
          if (velocityOf(own) < velocityOf(other)) softerOwn++;
          if (!(own.vel > 0 && other.vel > 0)) unknown++;
          if (note.tick > step.tick) rolled++;
        }
      }
    }
    sameList(events.both.practised, whole, `song ${round}: both hands practised, the steps are everything`);
    sameList(events.left.context, events.right.practised, `song ${round}: the right hand, as context and as steps`);
    sameList(events.right.context, events.left.practised, `song ${round}: the left hand, as context and as steps`);
  }
  // the songs did put this to the test (measured: 682, 327, 122 and 169)
  const counted = `two hands on a key at once: ${unisons}, the note has the softer hand: ${softerOwn}, a velocity not known: ${unknown}, `
    + `in a roll: ${rolled}`;
  assert.ok(unisons > 200 && softerOwn > 80 && unknown > 20 && rolled > 20, counted);
});

// ------------------------------------------------------------- speed

// A long piece: sixteenth notes in the right hand over four octaves, a bass note on every beat.
function longSong(sixteenths) {
  const notes = [];
  for (let i = 0; i < sixteenths; i++) {
    notes.push([i * 120, 119, 48 + ((i * 7) % 49), 'R', 1 + (i % 127)]);
    if (i % 4 === 0) notes.push([i * 120, 470, 24 + ((i / 4) % 20), 'L', 80]);
  }
  const pedalSpans = Array.from({ length: Math.floor(sixteenths / 64) }, (_, i) => ({ down: i * 7680 + 10, up: i * 7680 + 7000 }));
  return makeSong(notes, { pedal: pedalSpans });
}

// How long the quickest of up to three runs takes, in milliseconds. A run that is quick enough
// settles it; the others are only there because the machine may be busy with something else.
function quickest(run, enough) {
  let best = Infinity;
  for (let i = 0; i < 3 && best >= enough; i++) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

test('the song: asking for every animation frame of it takes a few milliseconds in all', () => {
  const { playback } = committed().of('both', 'all');
  let events = 0;
  const frames = Math.ceil(playback.events[playback.events.length - 1].time * 60);
  const took = quickest(() => {
    events = 0;
    for (let frame = 0; frame <= frames; frame++) events += playback.between(frame / 60, (frame + 1) / 60).length;
  }, 200);
  assert.equal(events, playback.events.length);
  // measured: 2 to 9 ms for the 9215 frames together; each frame has 16 ms to itself
  assert.ok(took < 200, `${frames} frames took ${took} ms`);
});

test('between searches, it does not scan: among 200 000 events a window is found as quickly at the end as at the start', () => {
  const chart = buildChart(longSong(80000), { hands: 'right' });
  let playback;
  const built = quickest(() => {
    playback = createPlayback(chart);
  }, Infinity);
  const { events, between } = playback;
  assert.equal(events.length, 2 * 100000 + 2 * 1250);
  // measured: 230 to 290 ms for these 100 000 notes, more than any piano piece has
  assert.ok(built < 5000, `laying out 100 000 notes took ${built} ms`);

  // Measured: 1 ms for 2000 windows, wherever they lie. A scan from one end reads 100 000
  // times for a window in the middle: some hundred times longer.
  const last = events[events.length - 1].time;
  const windows = 2000;
  const enough = 100; // ms
  const random = seeded(5);
  const places = Float64Array.from({ length: windows }, () => random());
  let found = 0;
  const timeWindows = (startOf) => quickest(() => {
    found = 0;
    for (let i = 0; i < windows; i++) found += between(startOf(places[i]), startOf(places[i]) + 1 / 60).length;
  }, enough);
  const anywhere = timeWindows((place) => place * last);
  assert.ok(found > windows / 4, 'the windows do hold events');
  assert.ok(anywhere < enough, `${windows} windows anywhere in the piece took ${anywhere} ms`);
  const atStart = timeWindows((place) => place);
  assert.ok(atStart < enough, `${windows} windows in the first second took ${atStart} ms`);
  const atEnd = timeWindows((place) => last - place);
  assert.ok(atEnd < enough, `${windows} windows in the last second took ${atEnd} ms`);
});
