// Tests for the note matcher on a real song, The Entertainer: a player at an exact keyboard (MIDI, or
// the keys on the screen) gets through every step of the chart, with the targets the practice session
// hands out, however the keys are found; and one who slips and plays on is found again.
// Run: node --test piano/tests/matcher-song.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createNoteMatcher } from '../matcher.js';
import { buildChart } from '../chart.js';
import { createSession } from '../session.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

// ------------------------------------------------------------- the songs

const song = songFrom(readFileSync(SONG_FILE));

// A song made up by hand, in 4/4 at 120 to the minute: what each hand strikes, as [tick, key, how many ticks it is held].
const madeUp = ({ left, right }) => ({
  title: 'made up',
  ppq: 480,
  notes: [['L', left], ['R', right]].flatMap(([hand, notes]) => (
    notes.map(([tick, midi, dur = 110]) => ({ tick, midi, dur, hand, vel: 80 }))
  )),
});

// What the song has not. The left hand rolls its first chord and its last, a 40th of a second from key to key; the right hand has
// two quick notes and a rest after them; and before the left hand strikes a C, alone, the right hand has struck one twice (bar 2),
// twice and once more with another key between (bar 3), and eleven times running (bar 4).
const [F2, G2, A2, C3, E3, G3, C5, D5, E5, F5] = [41, 43, 45, 48, 52, 55, 72, 74, 76, 77];
const bar = (number, beat = 1) => ((number - 1) * 4 + beat - 1) * 480;
const rolled = (tick) => [C3, E3, G3].map((key, i) => [tick + 12 * i, key, 440]);
const whatItHasNot = madeUp({
  left: [
    ...rolled(bar(1)), [bar(1, 3), A2, 440],
    [bar(2), F2, 440], [bar(2, 3), C3, 440],
    [bar(3), G2, 440], [bar(3, 3), C3, 440],
    [bar(4), F2, 440], [bar(4, 4), C3, 440],
    ...rolled(bar(5)),
  ],
  right: [
    [bar(1), E5, 440], [bar(1, 2), D5, 55], [bar(1, 2.125), E5, 55], [bar(1, 2.25), F5],
    [bar(2), D5], [bar(2, 1.5), C5], [bar(2, 2), C5],
    [bar(3), D5], [bar(3, 1.5), C5], [bar(3, 1.75), C5], [bar(3, 2), D5], [bar(3, 2.5), C5],
    ...Array.from({ length: 11 }, (_, i) => [bar(4, 1.25 + i / 4), C5]),
    [bar(5), C5, 440], [bar(5), E5, 440],
  ],
});

// The chart of the song for the hands being practised, and that of what it has not.
const chartOf = (hands, of = song) => buildChart(of, { hands });
const chartsOf = (hands) => [song, whatItHasNot].map((of) => chartOf(hands, of));

// ------------------------------------------------------------- a player

// One key held down from `on` to `off`, in seconds. Of keys that go down at the same moment, the
// one with the lower `rank` is reported first.
const press = (midi, on, off, rank = 0) => ({ midi, on, off, rank });

// The chart as written: every key goes down at its written time, at `speed` times the tempo, and
// comes up shortly before its note ends, or `tap` seconds after it went down.
function asWritten(chart, { speed = 1, tap = null, shift = 0 } = {}) {
  return chart.steps.flatMap((step) =>
    step.notes.map((note) => {
      const on = note.time / speed;
      return press(note.midi + shift, on, on + (tap ?? Math.max(0.03, note.seconds / speed - 0.02)));
    })
  );
}

// The hand that is not practised, as written: what a player strikes besides the steps who plays
// both hands all the same. `first` says whether, of keys struck at the same moment, those of this
// hand are reported before the keys of the step or after them.
function otherHandAsWritten(chart, { speed = 1, tap = null, first = false } = {}) {
  return chart.context.map((note) => {
    const on = note.time / speed;
    return press(note.midi, on, on + (tap ?? Math.max(0.03, note.seconds / speed - 0.02)), first ? -1 : 1);
  });
}

// The key events of the presses, in the order a keyboard sends them. A key cannot go down twice:
// one still held when its next press begins is let go 10 ms before that.
function keyEvents(presses) {
  const byKey = new Map();
  for (const one of presses) byKey.set(one.midi, [...(byKey.get(one.midi) || []), one]);
  const events = [];
  for (const [midi, list] of byKey) {
    list.sort((a, b) => a.on - b.on);
    list.forEach((one, i) => {
      const off = i + 1 < list.length ? Math.min(one.off, list[i + 1].on - 0.01) : one.off;
      events.push({ time: one.on, on: true, midi, rank: one.rank }, { time: off, on: false, midi, rank: one.rank });
    });
  }
  return events.sort((a, b) => a.time - b.time || Number(a.on) - Number(b.on) || a.rank - b.rank);
}

const AHEAD = 16; // steps the page queues for a matcher

// A matcher as the page has it, waiting for step `start`: what it says goes to a practice session, and
// after a match it is told what the session waits for next (here after every `answerEvery`-th match, as a
// page that is slow to answer would). `strike` and `release` return what the matcher said.
function atThePage(chart, { octaveTolerant = false, answerEvery = 1, start = 0 } = {}) {
  const matcher = createNoteMatcher({ octaveTolerant });
  const session = createSession(chart, { mode: 'wait', lookahead: AHEAD });
  session.seek(start, 0);
  session.start(0);
  matcher.setTarget(session.target());
  let matches = 0;
  const pass = (said, time) => {
    for (const event of said) {
      session.handle(event, time);
      if (event.type === 'match' && ++matches % answerEvery === 0) matcher.setTarget(session.target());
    }
    return said;
  };
  return {
    session,
    strike: (key, time) => pass(matcher.noteOn(key, time), time),
    release: (key, time) => pass(matcher.noteOff(key, time), time),
  };
}

// Plays the presses to the page. Returns the steps matched, in order, when each match fell, and the keys
// reported wrong with the step each was held against.
function follow(chart, presses, options) {
  const page = atThePage(chart, options);
  const matched = [];
  const at = [];
  const wrong = [];
  for (const event of keyEvents(presses)) {
    const said = event.on ? page.strike(event.midi, event.time) : page.release(event.midi, event.time);
    for (const e of said) {
      if (e.type === 'wrong') wrong.push({ step: e.id, key: e.notes[0] });
      if (e.type !== 'match') continue;
      matched.push(e.id);
      at.push(e.onsetTime);
    }
  }
  return { matched, at, wrong };
}

function assertEveryStepMatched(chart, { matched }, what) {
  const firstOutOfOrder = matched.findIndex((id, i) => id !== i);
  assert.equal(firstOutOfOrder, -1, `${what}: match number ${firstOutOfOrder} was for step ${matched[firstOutOfOrder]}`);
  assert.equal(matched.length, chart.steps.length, `${what}: the matcher stopped at step ${matched.length} of ${chart.steps.length}`);
}

// The steps that leave time for something else before them: at least `room` seconds since the step before, at `speed` times the tempo.
const withRoomBefore = (chart, room, speed = 1) => (
  chart.steps.filter((step, i) => i > 0 && (step.time - chart.steps[i - 1].time) / speed >= room)
);
// With both hands the song goes on without a rest. At half its tempo there is time before every eighth note.
const SLOWLY = 0.5;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------- played right

for (const hands of ['both', 'right', 'left']) {
  test(`played as written, every step is matched and no key is wrong (${hands})`, () => {
    assert.ok(chartOf(hands).steps.length > 100, 'the song is there');
    for (const chart of chartsOf(hands)) {
      const result = follow(chart, asWritten(chart));
      assert.deepEqual(result.wrong, [], chart.song.title);
      assertEveryStepMatched(chart, result, chart.song.title);
    }
  });
}

test('tapped, at half the tempo, far too fast or with a page slow to answer, it is still every step', () => {
  const ways = [
    { tap: 0.04 },
    { speed: 0.5 },
    { speed: 0.5, tap: 0.08 },
    { speed: 3 }, // faster than hands can play, but a machine may be playing: a key is struck again within 45 ms
    { speed: 3, tap: 0.005 },
    { answerEvery: AHEAD + 1 }, // the target and its queue are all the matcher is ever told
    { speed: 2, answerEvery: 3 },
  ];
  for (const chart of chartsOf('both')) {
    for (const { answerEvery, ...playing } of ways) {
      const what = `${chart.song.title}, ${JSON.stringify({ answerEvery, ...playing })}`;
      const result = follow(chart, asWritten(chart, playing), { answerEvery });
      assert.deepEqual(result.wrong, [], what);
      assertEveryStepMatched(chart, result, what);
    }
  }
});

test('with octave tolerance the song may be played in another octave', () => {
  for (const hands of ['both', 'right']) {
    const chart = chartOf(hands);
    for (const shift of [0, 12, -12]) {
      const what = `${hands}, ${shift} semitones`;
      const result = follow(chart, asWritten(chart, { shift }), { octaveTolerant: true });
      assert.deepEqual(result.wrong, [], what);
      assertEveryStepMatched(chart, result, what);
    }
  }
});

test('without octave tolerance another octave is the wrong keys', () => {
  const chart = chartOf('right');
  const result = follow(chart, asWritten(chart, { shift: 12 }));
  assert.deepEqual(result.matched, []);
  assert.ok(result.wrong.length > 100);
  assert.ok(result.wrong.every(({ step }) => step === 0), 'all held against the first step, which is still waited for');
});

// ------------------------------------------------------------- played as people play

// Every step in turn, at the player's own pace: its keys go down one after the other, `apart` seconds
// between them, the lower hand `late` seconds after the upper. They come up `held` seconds after the last
// of them, or each by itself `tap` seconds after it went down. The next step follows `pause` later.
function atOwnPace(chart, { apart = 0, late = 0, tap = null, held = 0.2, pause = 0.4 }) {
  let now = 1;
  return chart.steps.flatMap((step) => {
    const down = step.notes.map((note, i) => now + i * apart + (note.hand === 'L' ? late : 0));
    const last = Math.max(...down);
    now = last + pause;
    return step.notes.map((note, i) => press(note.midi, down[i], tap === null ? last + held : down[i] + tap));
  });
}

test('a step is played as the player can: key by key, with one finger, rolled, one hand after the other, or legato', () => {
  const ways = {
    'with one finger or a mouse': { apart: 0.7, tap: 0.15, pause: 0.9 },
    'with one finger, slowly': { apart: 3, tap: 0.3, pause: 4 },
    'key by key, each held down till the last': { apart: 0.8 },
    rolled: { apart: 0.06 },
    'the left hand 220 ms late': { late: 0.22 },
    'legato, into the next step': { held: 0.45 },
  };
  for (const hands of ['both', 'right', 'left']) {
    const chart = chartOf(hands);
    for (const [way, playing] of Object.entries(ways)) {
      const result = follow(chart, atOwnPace(chart, playing));
      assert.deepEqual(result.wrong, [], `${hands}, ${way}`);
      assertEveryStepMatched(chart, result, `${hands}, ${way}`);
    }
  }
});

test('a chord fumbled and tried again at once is matched, and none of its keys is wrong', () => {
  const chart = chartOf('both');
  const roomy = new Set(withRoomBefore(chart, 0.45, SLOWLY));
  const held = 0.1; // s, how long every key stays down here
  let fumbled = 0;
  const presses = chart.steps.flatMap((step) => {
    const due = step.time / SLOWLY;
    const name = step.notes[0].midi % 12;
    const left = step.notes.filter((note) => note.midi % 12 === name);
    const struck = step.notes.filter((note) => note.midi % 12 !== name);
    if (!roomy.has(step) || struck.length === 0) return step.notes.map((note) => press(note.midi, due, due + held));
    fumbled++;
    return [
      // the first try leaves out the lowest note of the chord, in every octave the chord has it ...
      ...struck.map((note) => press(note.midi, due - 0.2, due - 0.17)),
      // ... and at the second try that note lands first, the others one by one just after it
      ...left.map((note) => press(note.midi, due, due + held)),
      ...struck.map((note, i) => press(note.midi, due + 0.003 * (i + 1), due + 0.003 * (i + 1) + held)),
    ];
  });
  assert.ok(fumbled > 100, `only ${fumbled} chords of the song leave room for a second try`);
  for (const octaveTolerant of [false, true]) {
    const what = octaveTolerant ? 'with octave tolerance' : 'exact keys';
    const result = follow(chart, presses, { octaveTolerant });
    assert.deepEqual(result.wrong, [], what);
    assertEveryStepMatched(chart, result, what);
  }
});

test('a key that belongs to nothing is reported wrong once, against the step being waited for, and the song goes on', () => {
  const chart = chartOf('both');
  const stray = chart.range.high + 1;
  assert.ok(stray <= 127);
  const slips = withRoomBefore(chart, 0.5, SLOWLY);
  assert.ok(slips.length > 100, `only ${slips.length} steps of the song leave room for a slip`);
  const presses = asWritten(chart, { speed: SLOWLY });
  for (const step of slips) presses.push(press(stray, step.time / SLOWLY - 0.3, step.time / SLOWLY - 0.27));
  const result = follow(chart, presses);
  assert.deepEqual(result.wrong, slips.map((step) => ({ step: step.index, key: stray })));
  assertEveryStepMatched(chart, result, 'with slips');
});

// ------------------------------------------------------------- slips, and looking for a key

const keysOf = (step) => step.notes.map((note) => note.midi);
const shuffled = (random, list) => list.map((x) => [random(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

// Somebody who comes to step `start` and strikes keys one at a time. `tap` returns how the step waited for
// was matched by it, if it was: 'match', or 'moved on' when the player was found further on.
function playerAt(chart, start) {
  const page = atThePage(chart, { start });
  let now = 3;
  return {
    position: () => page.session.state.position,
    counted: () => page.session.state.stats.wrong,
    tap(key) {
      now += 0.3;
      const [matched] = page.strike(key, now).filter((e) => e.type === 'match');
      page.release(key, now + 0.05);
      return matched && (matched.skipped ? 'moved on' : 'match');
    },
  };
}

test('a player who slips and plays on is mostly found again, and is charged with the slip and hardly more', () => {
  for (const hands of ['both', 'right', 'left']) {
    const chart = chartOf(hands);
    const random = mulberry32(5);
    const behind = []; // how many steps it took
    let charged = 0;
    for (let slip = 0; slip < chart.steps.length - 14; slip += hands === 'left' ? 1 : 3) {
      const player = playerAt(chart, slip);
      const [first, ...rest] = keysOf(chart.steps[slip]);
      for (const key of [first + 1, ...rest]) player.tap(key);
      const before = player.counted();
      let steps = 0;
      do {
        steps++;
        for (const key of shuffled(random, keysOf(chart.steps[slip + steps]))) player.tap(key);
      } while (steps < 13 && player.position() !== slip + steps + 1);
      behind.push(player.position() === slip + steps + 1 ? steps : Infinity);
      charged += player.counted() - before;
    }
    const share = (most) => behind.filter((steps) => steps <= most).length / behind.length;
    assert.ok(share(4) > 0.55, `${hands}: only ${share(4)} within four steps`);
    assert.ok(share(13) > 0.9, `${hands}: only ${share(13)} within thirteen steps`);
    assert.ok(charged < behind.length, `${hands}: ${charged} keys after ${behind.length} slips were counted wrong`);
  }
});

test('nobody is carried off by looking for a key, or by trying the next step', () => {
  for (const hands of ['both', 'right', 'left']) {
    const chart = chartOf(hands);
    const random = mulberry32(7);
    const steps = chart.steps.slice(0, -9);
    // Wrong keys near a key of the step, one to six of them, and then the step.
    let players = 0;
    let carriedOff = 0;
    for (const reach of [2, 4, 7]) {
      for (const step of steps) {
        const player = playerAt(chart, step.index);
        const keys = keysOf(step);
        const key = keys[Math.floor(random() * keys.length)];
        const tries = Array.from({ length: 1 + Math.floor(random() * 6) }, () => key + Math.round((random() * 2 - 1) * reach));
        players++;
        if ([...tries.filter((one) => !keys.includes(one)), ...keys].some((one) => player.tap(one) === 'moved on')) carriedOff++;
      }
    }
    assert.ok(carriedOff <= players * 0.005, `${hands}: ${carriedOff} of ${players} were carried off`);
    // The next step once or twice, and then this one.
    for (const times of [1, 2]) {
      const lost = steps.filter((step) => {
        const player = playerAt(chart, step.index);
        const next = Array.from({ length: times }, () => shuffled(random, keysOf(chart.steps[step.index + 1]))).flat();
        return [...next, ...keysOf(step)].some((key) => player.tap(key) === 'moved on');
      });
      assert.ok(lost.length <= (times - 1) * 3, `${hands}: ${lost.length} players who tried the next step ${times} times were carried off`);
    }
  }
});

test('whoever plays the last steps again before going on is not carried off, and is charged with next to nothing', () => {
  for (const hands of ['both', 'right', 'left']) {
    const chart = chartOf(hands);
    // Until it is clear that the player has gone back, a key of the passage is a wrong one like any other: that is
    // about the first step of it, however many keys a step has.
    const keysOfAStep = chart.steps.flatMap(keysOf).length / chart.steps.length;
    const random = mulberry32(9);
    for (const back of [4, 8, 12]) {
      let players = 0;
      let carriedOff = 0;
      let charged = 0;
      for (let from = 0; from + back < chart.steps.length; from += hands === 'left' ? 1 : 3) {
        const player = playerAt(chart, from);
        const passage = chart.steps.slice(from, from + back);
        const play = () => passage.flatMap((step) => shuffled(random, keysOf(step)).map(player.tap));
        play();
        assert.equal(player.position(), from + back);
        players++;
        if (play().includes('moved on')) carriedOff++;
        else for (const key of keysOf(chart.steps[from + back])) player.tap(key);
        charged += player.counted();
      }
      const who = `${hands}, the last ${back} steps`;
      assert.ok(carriedOff <= players * 0.01, `${who}: ${carriedOff} of ${players} were carried off`);
      assert.ok(charged <= players * 1.5 * keysOfAStep, `${who}: ${charged} keys of ${players} players were counted wrong`);
    }
  }
});

// ------------------------------------------------------------- one hand practised, both hands played

for (const hands of ['right', 'left']) {
  test(`with the other hand played as well, every step is matched and no key is wrong (${hands} hand practised)`, () => {
    assert.ok(chartOf(hands).context.length > 100, 'the other hand is there');
    const ways = [];
    for (const first of [true, false]) {
      ways.push({ first }, { first, answerEvery: AHEAD + 1 }, { first, speed: 0.5 }, { first, speed: 3 }, { first, tap: 0.04 });
      ways.push({ first, speed: 0.5, tap: 0.08, answerEvery: 3 });
    }
    for (const chart of chartsOf(hands)) {
      for (const { answerEvery, first, ...playing } of ways) {
        const what = `${chart.song.title}, ${JSON.stringify({ otherHandFirst: first, answerEvery, ...playing })}`;
        const presses = [...asWritten(chart, playing), ...otherHandAsWritten(chart, { ...playing, first })];
        const result = follow(chart, presses, { answerEvery });
        assert.deepEqual(result.wrong, [], what);
        assertEveryStepMatched(chart, result, what);
      }
    }
  });
}

test('it is the keys the chart names for the other hand that do it: without them nearly every one is wrong', () => {
  for (const hands of ['right', 'left']) {
    const chart = chartOf(hands);
    const naming = chart.steps.filter((step) => step.also.length > 0).length;
    assert.ok(naming > 200, `${hands}: the chart names keys of the other hand at only ${naming} steps`);
    // The chart as it was before its steps named the keys of the other hand.
    const bare = { ...chart, steps: chart.steps.map((step) => ({ ...step, also: [] })) };
    for (const first of [true, false]) {
      const result = follow(bare, [...asWritten(chart), ...otherHandAsWritten(chart, { first })]);
      assertEveryStepMatched(chart, result, hands);
      const share = `${result.wrong.length} of the ${chart.context.length} keys of the other hand were wrong`;
      assert.ok(result.wrong.length > 0.9 * chart.context.length, `${hands}: ${share}`);
    }
  }
});

test('the hands need not land together: with every key up to 20 ms early or late there is still no wrong key', () => {
  // Sixty ways of being untidy: which of two keys lands first is another one in each, and what goes wrong only when one
  // certain key of the other hand comes before one certain key of this one may show in a single way of many.
  for (const hands of ['right', 'left']) {
    for (const chart of chartsOf(hands)) {
      for (let seed = 1; seed <= 60; seed++) {
        const random = mulberry32(seed);
        const shaken = (presses) =>
          presses.map((one) => {
            const by = (random() * 2 - 1) * 0.02;
            return press(one.midi, one.on + by, one.off + by);
          });
        const what = `${chart.song.title}, ${hands} hand practised, seed ${seed}`;
        const result = follow(chart, shaken([...asWritten(chart), ...otherHandAsWritten(chart)]));
        assert.deepEqual(result.wrong, [], what);
        assertEveryStepMatched(chart, result, what);
      }
    }
  }
});

test('with the other hand played as well, a key that belongs to neither hand is still wrong', () => {
  for (const hands of ['right', 'left']) {
    const chart = chartOf(hands);
    const stray = chart.range.high + 1;
    assert.ok(stray <= 127);
    const slips = withRoomBefore(chart, 0.5);
    assert.ok(slips.length >= 10, `${hands}: only ${slips.length} steps leave room for a slip`);
    const presses = [...asWritten(chart), ...otherHandAsWritten(chart)];
    for (const step of slips) presses.push(press(stray, step.time - 0.3, step.time - 0.27));
    const result = follow(chart, presses);
    assert.deepEqual(result.wrong, slips.map((step) => ({ step: step.index, key: stray })), hands);
    assertEveryStepMatched(chart, result, `${hands} hand practised, with slips`);
  }
});

test('a key of the other hand is excused around the steps it is played at, and wrong anywhere else', () => {
  for (const hands of ['right', 'left']) {
    const chart = chartOf(hands);
    const otherKeys = [...new Set(chart.context.map((note) => note.midi))];
    // For each step with room before it, a key the other hand has somewhere in the song, but not around this step,
    // and that is not of the step before either, whose keys nobody minds just after it.
    const slips = [];
    for (const step of withRoomBefore(chart, 0.5)) {
      const expected = new Set([...keysOf(step), ...step.held, ...step.also, ...keysOf(chart.steps[step.index - 1])]);
      const key = otherKeys.find((candidate) => !expected.has(candidate));
      if (key !== undefined) slips.push({ step: step.index, key, time: step.time - 0.3 });
    }
    assert.ok(slips.length >= 10, `${hands}: only ${slips.length} steps leave room for a slip`);
    const presses = [...asWritten(chart), ...otherHandAsWritten(chart)];
    for (const { key, time } of slips) presses.push(press(key, time, time + 0.03));
    const result = follow(chart, presses);
    assert.deepEqual(result.wrong, slips.map(({ step, key }) => ({ step, key })), hands);
    assertEveryStepMatched(chart, result, `${hands} hand practised, with keys of the other hand out of place`);
  }
});

test('with both hands practised no step names keys of another hand, and none is excused', () => {
  const chart = chartOf('both');
  assert.ok(chart.steps.every((step) => Array.isArray(step.also) && step.also.length === 0), 'a step names keys of another hand');
  const target = atThePage(chart).session.target();
  assert.deepEqual([target, ...target.then].map((step) => step.also), Array(AHEAD + 1).fill([]));
});

// The steps that were matched more than 30 ms before they are written, as steps are that
// something else than their own keys completed.
const matchedEarly = (chart, { matched, at }) => matched.filter((id, i) => at[i] < chart.steps[id].time - 0.03);

test('with octave tolerance and both hands played as written, no key is wrong and the other hand completes no step', () => {
  // A key of the other hand with the note name of the key waited for could be that key in another
  // octave. Counted as such whenever it comes, it has the matcher a step ahead of the player at one
  // step in seven to one in four of the song, with 33 to 78 wrong keys; the other hand is heard to
  // be playing, and its keys are left to it.
  const early = new Map([
    [song, { right: [], left: [] }],
    // Who strikes a key three times running is taken to mean it, so that nobody waits for good on a
    // key that was struck: of the three Cs of the left hand that is the one in bar 4, its eighth step.
    [whatItHasNot, { right: [], left: [7] }],
  ]);
  for (const [of, steps] of early) {
    for (const hands of ['right', 'left']) {
      const chart = chartOf(hands, of);
      for (const first of [true, false]) {
        const what = `${of.title}, ${hands} hand practised, other hand ${first ? 'first' : 'last'}`;
        const result = follow(chart, [...asWritten(chart), ...otherHandAsWritten(chart, { first })], { octaveTolerant: true });
        assertEveryStepMatched(chart, result, what);
        assert.deepEqual(result.wrong, [], what);
        assert.deepEqual(matchedEarly(chart, result), steps[hands], `${what}: steps matched before they were played`);
      }
    }
  }
});

test('with octave tolerance one hand played alone may be an octave or two away, also on keys the other hand has', () => {
  for (const [hands, shifts] of [['right', [-24, -12, 12, 24]], ['left', [-24, -12, 12, 24]]]) {
    const chart = chartOf(hands);
    for (const shift of shifts) {
      const what = `${hands} hand alone, ${shift} semitones`;
      const result = follow(chart, asWritten(chart, { shift }), { octaveTolerant: true });
      assert.deepEqual(result.wrong, [], what);
      assertEveryStepMatched(chart, result, what);
      assert.deepEqual(matchedEarly(chart, result), [], what);
    }
    // Towards the other hand that is many steps: were its keys left to it there, the player
    // would wait at every one of them for a key that had been struck.
    const towards = hands === 'right' ? -12 : 12;
    const onItsKeys = chart.steps.filter((step) => step.notes.some((note) => step.also.includes(note.midi + towards)));
    assert.ok(onItsKeys.length > chart.steps.length / 10, `${hands}: only ${onItsKeys.length} steps land on a key of the other hand`);
  }
});

test('with octave tolerance and both hands played, each key up to 20 ms early or late, hardly a key is wrong', () => {
  for (const hands of ['right', 'left']) {
    const chart = chartOf(hands);
    for (let seed = 1; seed <= 20; seed++) {
      const random = mulberry32(seed);
      const shaken = (presses) =>
        presses.map((one) => {
          const by = (random() * 2 - 1) * 0.02;
          return press(one.midi, one.on + by, one.off + by);
        });
      const what = `${hands} hand practised, seed ${seed}`;
      const result = follow(chart, shaken([...asWritten(chart), ...otherHandAsWritten(chart)]), { octaveTolerant: true });
      assertEveryStepMatched(chart, result, what);
      assert.ok(result.wrong.length <= 2, `${what}: ${result.wrong.length} keys were wrong`);
      const early = matchedEarly(chart, result).length;
      assert.ok(early <= 3, `${what}: ${early} steps were matched before they were played`);
    }
  }
});

test('a key that both hands strike is no wrong key when the practised hand comes to it last', () => {
  // A made-up song, so that this does not hang on what the song happens to hold. The left hand
  // has a C major chord a bar in, and the right hand touches the G of it an eighth of a second
  // before: with the C and the E down the chord is complete, and the left hand's own G lands when
  // the next step is the one waited for.
  const left = (tick, midi) => ({ tick, dur: 400, midi, hand: 'L', vel: 80 });
  const right = (tick, midi, dur = 200) => ({ tick, dur, midi, hand: 'R', vel: 80 });
  const made = {
    id: 'shared',
    title: 'Shared',
    artist: '',
    credit: '',
    ppq: 480,
    tempo: [{ tick: 0, bpm: 120 }],
    timeSignatures: [{ tick: 0, num: 4, den: 4 }],
    key: null,
    sections: [{ tick: 0, label: 'Song' }],
    pedal: [],
    chords: [],
    endTick: 5760,
    notes: [
      ...[left(0, 36), left(1920, 48), left(1920, 52), left(1920, 55), left(3840, 41)],
      ...[right(0, 60), right(960, 57), right(1800, 55, 100), right(1920, 64), right(2880, 62), right(3840, 65)],
    ],
  };
  const chart = buildChart(made, { hands: 'left' });
  assert.deepEqual(chart.steps.map((step) => step.notes.map((note) => note.midi)), [[36], [48, 52, 55], [41]]);
  // The seconds after the beat at which the left hand lands each key of its chord.
  const ways = {
    'struck together': { 48: 0, 52: 0, 55: 0 },
    'spread over 30 ms, the G last': { 48: 0, 52: 0.015, 55: 0.03 },
    'spread over 120 ms, the G last': { 48: 0, 52: 0.06, 55: 0.12 },
    'spread over 120 ms, the G first': { 48: 0.12, 52: 0.06, 55: 0 },
    'spread over 300 ms, the G last': { 48: 0, 52: 0.15, 55: 0.3 },
  };
  for (const [way, late] of Object.entries(ways)) {
    const presses = chart.steps.flatMap((step) =>
      step.notes.map((note) => {
        const on = note.time + (step.index === 1 ? late[note.midi] : 0);
        return press(note.midi, on, on + note.seconds);
      })
    );
    const result = follow(chart, [...presses, ...otherHandAsWritten(chart)]);
    assert.deepEqual(result.wrong, [], `the chord ${way}`);
    assertEveryStepMatched(chart, result, `the chord ${way}`);
  }
});
