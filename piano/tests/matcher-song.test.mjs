// Tests for the note matcher on the real song: a player at an exact keyboard (MIDI, or the keys
// on the screen) gets through every step of the chart, with the targets the chart hands out.
// Nothing of the song is printed: failures speak of step numbers, keys and counts, and a song
// file that does not decode is reported without the reason, which may quote it
// (matcher-song-damaged.test.mjs runs this file on damaged song files to see that it is so).
// Run: node --test piano/tests/matcher-song.test.mjs
// PIANO_SONG=<path> plays that song file in place of the committed one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createNoteMatcher } from '../matcher.js';
import { decodeSong } from '../song.js';
import { buildChart, targetFor } from '../chart.js';

// ------------------------------------------------------------- the song

const SONG_FILE = process.env.PIANO_SONG || fileURLToPath(new URL('../songs/where-is-my-husband.json', import.meta.url));

// The song in a file, or null when the file does not hold one. Why it does not is dropped here:
// the reason may quote the file, and a syntax error that nothing catches is printed with the whole
// line it was found on. The file was made from a MIDI file that has the lyrics in it, and text of
// the song must not reach the test output (see the lyrics guard in song.test.mjs).
function songIn(file) {
  try {
    return decodeSong(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

const song = songIn(SONG_FILE);

// The chart of the song for the hands being practised. Without a song, the test that asks for it
// fails here.
function chartOf(hands) {
  assert.ok(song, `${SONG_FILE} is not a valid song file (decodeSong says why; the reason is kept out of the test output)`);
  return buildChart(song, { hands });
}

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

// Plays the presses to a matcher that gets its targets from the chart as the page gives them:
// told the first step, and after a match the step that follows (here after every
// `answerEvery`-th match, as a page that is slow to answer would). Returns the steps matched,
// in order, when each match fell, and the keys reported wrong with the step each was held against.
function follow(chart, presses, { octaveTolerant = false, answerEvery = 1 } = {}) {
  const matcher = createNoteMatcher({ octaveTolerant });
  matcher.setTarget(targetFor(chart, 0));
  const matched = [];
  const at = [];
  const wrong = [];
  for (const event of keyEvents(presses)) {
    const said = event.on ? matcher.noteOn(event.midi, event.time) : matcher.noteOff(event.midi, event.time);
    for (const e of said) {
      if (e.type === 'wrong') wrong.push({ step: e.id, key: e.notes[0] });
      if (e.type !== 'match') continue;
      matched.push(e.id);
      at.push(e.onsetTime);
      if (matched.length % answerEvery === 0) matcher.setTarget(targetFor(chart, e.id + 1));
    }
  }
  return { matched, at, wrong };
}

function assertEveryStepMatched(chart, { matched }, what) {
  const firstOutOfOrder = matched.findIndex((id, i) => id !== i);
  assert.equal(firstOutOfOrder, -1, `${what}: match number ${firstOutOfOrder} was for step ${matched[firstOutOfOrder]}`);
  assert.equal(matched.length, chart.steps.length, `${what}: the matcher stopped at step ${matched.length} of ${chart.steps.length}`);
}

// The steps that leave time for something else before them: at least `room` seconds since the step before.
const withRoomBefore = (chart, room) => chart.steps.filter((step, i) => i > 0 && step.time - chart.steps[i - 1].time >= room);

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
    const chart = chartOf(hands);
    assert.ok(chart.steps.length > 100, 'the song is there');
    const result = follow(chart, asWritten(chart));
    assert.deepEqual(result.wrong, []);
    assertEveryStepMatched(chart, result, hands);
  });
}

test('tapped, at half the tempo, far too fast or with a page slow to answer, it is still every step', () => {
  const chart = chartOf('both');
  const ways = [
    { tap: 0.04 },
    { speed: 0.5 },
    { speed: 0.5, tap: 0.08 },
    { speed: 3 }, // faster than hands can play, but a machine may be playing: a key is struck again within 35 ms
    { speed: 3, tap: 0.005 },
    { answerEvery: 5 }, // the target and the four after it are all the matcher is ever told
    { speed: 2, answerEvery: 3 },
  ];
  for (const { answerEvery, ...playing } of ways) {
    const what = JSON.stringify({ answerEvery, ...playing });
    const result = follow(chart, asWritten(chart, playing), { answerEvery });
    assert.deepEqual(result.wrong, [], what);
    assertEveryStepMatched(chart, result, what);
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

test('a chord fumbled and tried again at once is matched, and none of its keys is wrong', () => {
  const chart = chartOf('both');
  const roomy = new Set(withRoomBefore(chart, 0.45));
  const held = 0.1; // s, how long every key stays down here
  let fumbled = 0;
  const presses = chart.steps.flatMap((step) => {
    const name = step.notes[0].midi % 12;
    const left = step.notes.filter((note) => note.midi % 12 === name);
    const struck = step.notes.filter((note) => note.midi % 12 !== name);
    if (!roomy.has(step) || struck.length === 0) return step.notes.map((note) => press(note.midi, note.time, note.time + held));
    fumbled++;
    const landed = Math.max(...left.map((note) => note.time));
    return [
      // the first try leaves out the lowest note of the chord, in every octave the chord has it ...
      ...struck.map((note) => press(note.midi, step.time - 0.2, step.time - 0.17)),
      // ... and at the second try that note lands first, the others one by one just after it
      ...left.map((note) => press(note.midi, note.time, note.time + held)),
      ...struck.map((note, i) => press(note.midi, landed + 0.003 * (i + 1), landed + 0.003 * (i + 1) + held)),
    ];
  });
  assert.ok(fumbled >= 10, `only ${fumbled} chords of the song leave room for a second try`);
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
  const slips = withRoomBefore(chart, 0.5);
  assert.ok(slips.length >= 10, `only ${slips.length} steps of the song leave room for a slip`);
  const presses = asWritten(chart);
  for (const step of slips) presses.push(press(stray, step.time - 0.3, step.time - 0.27));
  const result = follow(chart, presses);
  assert.deepEqual(result.wrong, slips.map((step) => ({ step: step.index, key: stray })));
  assertEveryStepMatched(chart, result, 'with slips');
});

// ------------------------------------------------------------- one hand practised, both hands played

for (const hands of ['right', 'left']) {
  test(`with the other hand played as well, every step is matched and no key is wrong (${hands} hand practised)`, () => {
    const chart = chartOf(hands);
    assert.ok(chart.context.length > 100, 'the other hand is there');
    const ways = [];
    for (const first of [true, false]) {
      ways.push({ first }, { first, answerEvery: 5 }, { first, speed: 0.5 }, { first, speed: 3 }, { first, tap: 0.04 });
      ways.push({ first, speed: 0.5, tap: 0.08, answerEvery: 3 });
    }
    for (const { answerEvery, first, ...playing } of ways) {
      const what = `${hands} hand practised, ${JSON.stringify({ otherHandFirst: first, answerEvery, ...playing })}`;
      const result = follow(chart, [...asWritten(chart, playing), ...otherHandAsWritten(chart, { ...playing, first })], { answerEvery });
      assert.deepEqual(result.wrong, [], what);
      assertEveryStepMatched(chart, result, what);
    }
  });
}

test('it is the keys the chart names for the other hand that do it: without them nearly every one is wrong', () => {
  for (const hands of ['right', 'left']) {
    const chart = chartOf(hands);
    assert.ok(chart.steps.filter((step) => step.also.length > 0).length > 200, `${hands}: the chart names keys of the other hand at few steps`);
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
  // Sixty ways of being untidy. With three of them it went unnoticed that a key both hands strike
  // could be the left hand's wrong key when the right hand had it first (the 44th way showed it).
  for (const hands of ['right', 'left']) {
    const chart = chartOf(hands);
    for (let seed = 1; seed <= 60; seed++) {
      const random = mulberry32(seed);
      const shaken = (presses) =>
        presses.map((one) => {
          const by = (random() * 2 - 1) * 0.02;
          return press(one.midi, one.on + by, one.off + by);
        });
      const what = `${hands} hand practised, seed ${seed}`;
      const result = follow(chart, shaken([...asWritten(chart), ...otherHandAsWritten(chart)]));
      assert.deepEqual(result.wrong, [], what);
      assertEveryStepMatched(chart, result, what);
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
    // For each step with room before it, a key the other hand has somewhere in the song, but not around this step.
    const slips = [];
    for (const step of withRoomBefore(chart, 0.5)) {
      const expected = new Set([...step.notes.map((note) => note.midi), ...step.held, ...step.also]);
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
  const target = targetFor(chart, 0);
  assert.deepEqual([target.also, ...target.then.map((next) => next.also)], [[], [], [], [], []]);
});

// The steps that were matched more than 30 ms before they are written, as steps are that
// something else than their own keys completed.
const matchedEarly = (chart, { matched, at }) => matched.filter((id, i) => at[i] < chart.steps[id].time - 0.03);

test('with octave tolerance and both hands played as written, no key is wrong and the other hand completes no step', () => {
  // A key of the other hand with the note name of the key waited for could be that key in another
  // octave. Counted as such whenever it comes, it had the matcher a step ahead of the player at
  // a step in eight to one in three, with 16 to 46 wrong keys; the other hand is heard to be
  // playing, and its keys are left to it.
  const early = {
    right: [],
    // The melody has one B flat three times running before the left hand's B flats: who strikes a
    // key three times is taken to mean it, so that nobody waits for good on a key that was struck.
    left: [14],
  };
  for (const hands of ['right', 'left']) {
    const chart = chartOf(hands);
    for (const first of [true, false]) {
      const what = `${hands} hand practised, other hand ${first ? 'first' : 'last'}`;
      const result = follow(chart, [...asWritten(chart), ...otherHandAsWritten(chart, { first })], { octaveTolerant: true });
      assertEveryStepMatched(chart, result, what);
      assert.deepEqual(result.wrong, [], what);
      assert.deepEqual(matchedEarly(chart, result), early[hands], `${what}: steps matched before they were played`);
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
      assert.ok(matchedEarly(chart, result).length <= 3, `${what}: ${matchedEarly(chart, result).length} steps were matched before they were played`);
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
