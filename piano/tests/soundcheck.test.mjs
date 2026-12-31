// The sound check (soundcheck.js): which keys and which chord it asks for, the state machine fed with engine events, and what
// it tells the view. Pure: no microphone, no engine.
// Run: node --test piano/tests/soundcheck.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';

import { buildChart } from '../chart.js';
import { SOUND_CHECK_FIRST_ID, createSoundCheck, soundCheckChord, soundCheckKeys, soundCheckView } from '../soundcheck.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const SONG = songFrom(fs.readFileSync(SONG_FILE));

// A chart as far as the sound check reads one: steps with notes, and the other hand's notes as context.
const chartOf = (steps, context = []) => ({
  steps: steps.map((keys) => ({ notes: keys.map((midi) => ({ midi })) })),
  context: context.map((midi) => ({ midi })),
});
const states = (check) => check.state.keys.map((key) => key.state);

const STEP = 0.0755; // s from one `hear` to the next
const quiet = () => -72;
// Somebody talks: what that does to the level, in a second of it, and the keys a voice runs through.
const talk = (loudest) => (i) => loudest - [20, 4, 0, 3, 11, 22, 6, 1, 2, 8, 17, 5, 3][i % 13];
const glide = (i) => [43 + ((i * 5) % 31), 50 + ((i * 7) % 29)];

// The room a check listens in. `room` lets some seconds go by; `strike` is a key or a chord struck at a level, and what the
// engine makes of it: a match a tenth of a second after it, all else after 0.3 s. Both say whether that has changed anything.
function listenTo(check, { level = quiet, notes = () => [] } = {}) {
  let time = 0;
  let count = 0;
  const hear = (loud, midis) => {
    time += STEP;
    count += 1;
    return check.handle({ type: 'hear', time, level: loud, notes: midis.map((midi) => ({ midi, strength: 0.8 })) });
  };
  const room = (seconds) => {
    let changed = false;
    for (let i = 0; i < Math.round(seconds / STEP); i++) changed = hear(level(count), notes(count)) || changed;
    return changed;
  };
  return {
    room,
    strike(loud, event = {}, sounding = []) {
      const target = check.target();
      const { type = 'match' } = event;
      const onsetTime = time + STEP / 2;
      const at = (i) => Math.max(loud - 1.5 * i, level(count));
      const readings = type === 'match' ? 2 : 4;
      let changed = false;
      for (let i = 0; i < readings; i++) changed = hear(at(i), sounding) || changed;
      const when = type === 'progress' ? { time: onsetTime + 0.3 } : { time, onsetTime };
      changed = check.handle({ type, id: target && target.id, confidence: 1, ...when, ...event }) || changed;
      for (let i = readings; i < 8; i++) changed = hear(at(i), sounding) || changed;
      return changed;
    },
  };
}
// The same in a quiet room that has been listened to for a while.
function quietlyAt(check) {
  const piano = listenTo(check);
  piano.room(2);
  return piano;
}
function quietly(options) {
  const check = createSoundCheck(options);
  return { check, ...quietlyAt(check) };
}

describe('the keys a sound check asks for', () => {
  test('four single keys of the song, from its bass to its top', () => {
    // Counted in the MIDI file, which goes from key 30 to key 91: struck most often up to 45 is 44 (73 times), from 46 to 60 it
    // is 56 (181 times), from 61 to 76 it is 61 (198 times), and above that 77 (152 times).
    assert.deepEqual(soundCheckKeys(buildChart(SONG, { hands: 'both' })), [44, 56, 61, 77]);
    for (const hands of ['both', 'right', 'left']) {
      for (const transpose of [0, 1, -3, 7]) {
        const chart = buildChart(SONG, { hands, transpose });
        const keys = soundCheckKeys(chart);
        const played = new Set(chart.steps.flatMap((step) => step.notes.map((note) => note.midi)));
        const what = `${hands} ${transpose}`;
        assert.ok(keys.length >= 3 && keys.length <= 4, `${what}: three or four keys`);
        assert.ok(keys.every((midi) => played.has(midi)), `${what}: keys the player is about to need`);
        assert.deepEqual(keys, [...keys].sort((a, b) => a - b), `${what}: from low to high`);
        assert.equal(new Set(keys).size, keys.length);
        const [low, high] = [Math.min(...played), Math.max(...played)];
        const width = (high - low + 1) / 4;
        assert.ok(keys[0] < low + width, `${what}: one from the lowest quarter of the range`);
        assert.ok(keys[keys.length - 1] >= high + 1 - width, `${what}: one from the highest`);
      }
    }
    // Transposing the song transposes the keys asked for.
    assert.deepEqual(soundCheckKeys(buildChart(SONG, { hands: 'both', transpose: 2 })), [46, 58, 63, 79]);
  });

  test('each quarter of the range gives the key struck most often in it, the lower one of two', () => {
    // Range 40..79: quarters 40-49, 50-59, 60-69, 70-79.
    const chart = chartOf([[40], [41], [41], [45], [45], [50], [59], [59], [60, 64, 67], [64], [70], [79]]);
    assert.deepEqual(soundCheckKeys(chart), [41, 59, 64, 70]);
    // A quarter nobody plays in gives nothing.
    assert.deepEqual(soundCheckKeys(chartOf([[40], [41], [42], [43], [79], [79], [78]])), [40, 79]);
    // Counted over every strike, chords included.
    assert.deepEqual(soundCheckKeys(chartOf([[40, 44], [44, 47], [60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 79]])), [44, 60, 70]);
  });

  test('a song with four different keys or fewer gives them all', () => {
    assert.deepEqual(soundCheckKeys(chartOf([[72], [60], [72], [64], [60], [67]])), [60, 64, 67, 72]);
    assert.deepEqual(soundCheckKeys(chartOf([[60, 72]])), [60, 72]);
    assert.deepEqual(soundCheckKeys(chartOf([[61]])), [61]);
  });

  test('nothing to play: the other hand\'s keys, or middle C', () => {
    assert.deepEqual(soundCheckKeys(chartOf([], [48, 52, 55])), [48, 52, 55]);
    assert.deepEqual(soundCheckKeys(chartOf([[60]], [20, 100])), [60], 'the other hand only where this one has nothing');
    assert.deepEqual(soundCheckKeys(chartOf([])), [60]);
    assert.deepEqual(soundCheckKeys({}), [60]);
    assert.deepEqual(soundCheckKeys(null), [60]);
    assert.deepEqual(soundCheckKeys(undefined), [60]);
    assert.deepEqual(soundCheckKeys(chartOf([[NaN], [undefined], [64]])), [64], 'what is no key is not asked for');
  });
});

describe('the chord a sound check asks for', () => {
  const step = (notes, also) => ({ notes: notes.map(([midi, hand]) => ({ midi, hand })), ...(also && { also }) });
  const one = (midi, hand = 'R') => step([[midi, hand]]);

  test('the first step of the song that needs both hands, as practice asks for it', () => {
    const keys = (chart) => soundCheckChord(chart).keys.map(({ midi, hand }) => `${hand}${midi}`).join(' ');
    // The Entertainer begins with one: the left hand's octave under the right hand's chord.
    assert.equal(keys(buildChart(SONG, { hands: 'both' })), 'L32 L44 R68 R72 R75 R80');
    assert.equal(keys(buildChart(SONG, { hands: 'both', transpose: -3 })), 'L29 L41 R65 R69 R72 R77');
    // One hand alone: its first chord.
    assert.equal(keys(buildChart(SONG, { hands: 'right' })), 'R68 R72 R75 R80');
    assert.equal(keys(buildChart(SONG, { hands: 'left' })), 'L32 L44');
    // What the other hand may strike with it, the engine is told as in practice.
    for (const hands of ['both', 'right', 'left']) {
      const chart = buildChart(SONG, { hands });
      const { keys: chosen, also } = soundCheckChord(chart);
      const [from] = chart.steps.filter(({ notes }) => notes.length > 1);
      assert.deepEqual(chosen, from.notes.map(({ midi, hand }) => ({ midi, hand })));
      assert.deepEqual(also, [...from.also]);
    }
  });

  test('a chord of one hand where both hands never meet near the beginning, and none in a song without', () => {
    const both = step([[48, 'L'], [64, 'R']], [52]);
    const chord = step([[60, 'R'], [64, 'R'], [67, 'R']]);
    const lead = (n) => Array.from({ length: n }, (_, i) => one(60 + (i % 5)));
    const keysOf = (steps) => soundCheckChord({ steps }).keys.map((key) => key.midi);
    assert.deepEqual(keysOf([one(60), chord, one(62), both]), [48, 64], 'both hands come before an earlier chord of one');
    assert.deepEqual(keysOf([chord, ...lead(30), both]), [48, 64], 'the thirty-second step is near enough');
    assert.deepEqual(keysOf([chord, ...lead(31), both]), [60, 64, 67], 'the thirty-third is not');
    assert.deepEqual(keysOf([...lead(40), both]), [48, 64], 'unless it is the first chord there is');
    for (const none of [{ steps: lead(5) }, { steps: [] }, {}, null, undefined]) assert.equal(soundCheckChord(none), null);
    const found = soundCheckChord({ steps: [both] });
    assert.deepEqual(found, { keys: [{ midi: 48, hand: 'L' }, { midi: 64, hand: 'R' }], also: [52] });
    assert.notEqual(found.also, both.also, 'nothing of the chart is handed out');
    assert.deepEqual(soundCheckChord({ steps: [chord] }).also, []);
  });
});

describe('the sound check as a state machine', () => {
  test('one key at a time, each an ordinary target with an id no step has', () => {
    assert.equal(SOUND_CHECK_FIRST_ID, 1000000);
    const check = createSoundCheck({ keys: [34, 58, 73, 80] });
    assert.deepEqual(check.state, {
      keys: [
        { midi: 34, state: 'now', tries: 0 },
        { midi: 58, state: 'todo', tries: 0 },
        { midi: 73, state: 'todo', tries: 0 },
        { midi: 80, state: 'todo', tries: 0 },
      ],
      chord: null,
      level: 'none',
      noisy: false,
      shift: 0,
      finished: false,
    });
    assert.deepEqual(check.target(), { id: 1000000, notes: [34], held: [], also: [], then: [] });
    assert.deepEqual(check.target(), check.target());
    assert.notEqual(check.target(), check.target(), 'a new object each time: the engine may keep it');
    assert.equal(check.nextId, 1000001);
    const steps = buildChart(SONG, { hands: 'both' }).steps.length;
    assert.ok(SOUND_CHECK_FIRST_ID > steps * 100, 'far beyond the ids of any chart');
  });

  test('a match ticks the key and asks for the next', () => {
    const check = createSoundCheck({ keys: [34, 58, 73, 80] });
    for (let i = 0; i < 4; i++) {
      const target = check.target();
      assert.equal(target.id, 1000000 + i);
      assert.deepEqual(target.notes, [[34, 58, 73, 80][i]]);
      assert.equal(check.handle({ type: 'match', id: target.id, time: 1, onsetTime: 1, confidence: 1 }), true);
      assert.deepEqual(
        states(check),
        ['done', 'done', 'done', 'done'].map((state, at) => (at <= i ? state : at === i + 1 ? 'now' : 'todo')),
      );
    }
    assert.equal(check.state.finished, true);
    assert.equal(check.target(), null);
    assert.ok(check.state.keys.every((key) => key.tries === 0));
    // Finished: nothing more changes anything.
    assert.equal(check.handle({ type: 'match', id: 1000004, time: 1, onsetTime: 1, confidence: 1 }), false);
    assert.equal(check.handle({ type: 'unclear', id: 1000003, time: 1, onsetTime: 1, notes: [] }), false);
    assert.deepEqual(states(check), ['done', 'done', 'done', 'done']);
  });

  test('three unsure or wrong tries mark a key missed and move on', () => {
    const check = createSoundCheck({ keys: [34, 58] });
    const id = check.target().id;
    assert.equal(check.handle({ type: 'unclear', id, time: 1, onsetTime: 1, notes: [] }), true);
    assert.deepEqual(check.state.keys[0], { midi: 34, state: 'now', tries: 1 });
    assert.equal(check.target().id, id, 'the same target while the key is still asked for');
    assert.equal(check.handle({ type: 'wrong', id, time: 2, onsetTime: 2, notes: [35] }), true);
    assert.deepEqual(check.state.keys[0], { midi: 34, state: 'now', tries: 2 });
    assert.equal(check.handle({ type: 'unclear', id, time: 3, onsetTime: 3, notes: [] }), true);
    assert.deepEqual(check.state.keys[0], { midi: 34, state: 'missed', tries: 3 });
    assert.deepEqual(check.target(), { id: id + 1, notes: [58], held: [], also: [], then: [] });
    // Two tries and then heard: done, and the tries it cost are kept.
    check.handle({ type: 'wrong', id: id + 1, time: 4, onsetTime: 4, notes: [] });
    check.handle({ type: 'unclear', id: id + 1, time: 5, onsetTime: 5, notes: [] });
    check.handle({ type: 'match', id: id + 1, time: 6, onsetTime: 6, confidence: 0.6 });
    assert.deepEqual(check.state.keys, [{ midi: 34, state: 'missed', tries: 3 }, { midi: 58, state: 'done', tries: 2 }]);
    assert.equal(check.state.finished, true);
  });

  test('talk in the room, and one strike reported twice, use up no try', () => {
    // What a voice makes of a detector that waits for a piano key: strikes it gives next to no chance of being the key.
    const check = createSoundCheck({ keys: [34, 58] });
    const id = check.target().id;
    const say = (onsetTime, type, more) => check.handle({ type, id, time: onsetTime + 0.2, onsetTime, notes: [], ...more });
    for (let i = 0; i < 20; i++) assert.equal(say(i, 'unclear', { confidence: i % 2 ? 0.05 : 0.0999 }), false);
    assert.deepEqual(check.state.keys[0], { midi: 34, state: 'now', tries: 0 });
    assert.equal(check.state.level, 'none', 'nor is it taken for the level of the piano');
    // From one chance in ten on it is a try, and so is one a source gives no chance at all for want of saying so.
    const tries = [];
    const bare = createSoundCheck({ keys: [34, 58] });
    for (const [onsetTime, type, more] of [
      [1, 'unclear', { confidence: 0.1 }], [1.39, 'unclear', { confidence: 1 }], [1.39, 'wrong', { notes: [35] }],
      [1.4, 'unclear', {}], [1.79, 'wrong', { notes: [35], confidence: 1 }], [1.8, 'unclear', { confidence: 0 }],
      [1.81, 'wrong', { notes: [35], confidence: 0 }],
    ]) {
      if (bare.handle({ type, id: bare.target().id, time: onsetTime + 0.2, onsetTime, notes: [], ...more })) tries.push(onsetTime);
    }
    assert.deepEqual(tries, [1, 1.4, 1.81], '0.4 s apart, by when they were struck');
    assert.deepEqual(bare.state.keys, [{ midi: 34, state: 'missed', tries: 3 }, { midi: 58, state: 'now', tries: 0 }]);
  });

  test('old news, news about steps and what is no event are ignored', () => {
    const check = createSoundCheck({ keys: [34, 58] });
    const id = check.target().id;
    check.handle({ type: 'match', id, time: 1, onsetTime: 1, confidence: 1 });
    const before = structuredClone(check.state);
    const ignored = [
      { type: 'match', id, time: 1, onsetTime: 1, confidence: 1 }, // the key before
      { type: 'unclear', id, time: 1, onsetTime: 1, notes: [] },
      { type: 'match', id: 0, time: 1, onsetTime: 1, confidence: 1 }, // a step of the chart
      { type: 'match', id: id + 2, time: 1, onsetTime: 1, confidence: 1 }, // a key not asked for yet
      { type: 'match', time: 1 },
      { type: 'progress', id: id + 1, have: [58], missing: [] },
      { type: 'something new', id: id + 1 },
      { id: id + 1 },
      null, undefined, 'match', 7, [],
    ];
    for (const event of ignored) assert.equal(check.handle(event), false, JSON.stringify(event));
    assert.deepEqual(check.state, before);
    assert.equal(check.target().id, id + 1);
  });

  test('the level: how loud each strike was', () => {
    const play = (keys, ...strikes) => {
      const { check, strike, room } = quietly({ keys });
      return strikes.map(([level, type = 'match']) => {
        strike(level, { type });
        room(1);
        return check.state.level;
      });
    };
    assert.equal(quietly({ keys: [34] }).check.state.level, 'none');
    // Good: firm notes between -45 and -10 dBFS, the limits themselves included.
    assert.deepEqual(play([34, 58, 73, 80], [-28], [-20], [-45], [-10]), ['good', 'good', 'good', 'good']);
    // Quiet: the middle one of the strikes is below -45; of two strikes the upper one is the middle.
    assert.deepEqual(play([34, 58, 73], [-52], [-41], [-50]), ['quiet', 'good', 'quiet']);
    // Loud: one strike above -10 is enough, it has clipped.
    assert.deepEqual(play([34, 58, 73], [-30], [-9.9], [-20]), ['good', 'loud', 'loud']);
    // Tries are strikes too: the level is known before the first key is ticked.
    assert.deepEqual(play([34], [-50, 'unclear'], [-41, 'wrong']), ['quiet', 'good']);
  });

  test('one strike is one try, however often it is reported while it rings', () => {
    // What a simple detector made of one firm strike of the lowest key at 2.48 s, on a recorded grand: the partials of
    // the ringing string swell one after the other and pass for strikes of other keys, while the sound only fades.
    const before = Array.from({ length: 45 }, (_, i) => [-0.7 + 0.07 * i, -84.5]);
    const ringing = [
      [2.46, -84.6], [2.53, -44.3], [2.6, -38.3], { type: 'match', time: 2.62, onsetTime: 2.48 },
      [2.67, -39], [2.74, -40], [2.81, -40.8], [2.88, -41.4], { type: 'wrong', time: 2.95, onsetTime: 2.74, notes: [62] },
      [2.95, -42.3], [3.02, -43.2], [3.09, -44.1], { type: 'wrong', time: 3.16, onsetTime: 2.9, notes: [69] },
      [3.16, -45.2], { type: 'wrong', time: 3.18, onsetTime: 3, notes: [60] }, [3.23, -46.1], [3.3, -47],
      { type: 'unclear', time: 3.37, onsetTime: 3.11, notes: [34] }, [3.37, -47.6], [3.44, -47.9], [3.51, -48.2],
      { type: 'wrong', time: 3.69, onsetTime: 3.46, notes: [51] }, [3.72, -48.9], [3.78, -49.2], [3.85, -49.3],
      { type: 'unclear', time: 3.95, onsetTime: 3.69, notes: [81] }, [3.99, -49.2], [4.06, -49],
      { type: 'wrong', time: 4.06, onsetTime: 3.81, notes: [62] },
    ];
    const play = (check, events) => {
      const changed = [];
      for (const event of events) {
        if (Array.isArray(event)) check.handle({ type: 'hear', time: event[0], level: event[1], notes: [] });
        else if (check.handle({ id: check.target().id, confidence: 0.9, ...event })) changed.push(event.time);
      }
      return changed;
    };
    const check = createSoundCheck({ keys: [34, 58, 73, 80] });
    assert.deepEqual(play(check, [...before, ...ringing]), [2.62], 'only the strike itself changes anything');
    assert.deepEqual(check.state.keys.slice(0, 2), [{ midi: 34, state: 'done', tries: 0 }, { midi: 58, state: 'now', tries: 0 }]);
    // A wrong key struck into the ringing makes it louder again, and that is a try; the same strike twice is still one.
    const struck = [[4.6, -51], [4.67, -51.2], [4.74, -36], [4.81, -35]];
    const reports = [
      { type: 'wrong', time: 4.85, onsetTime: 4.7, notes: [57] },
      { type: 'unclear', time: 5, onsetTime: 4.72, notes: [] },
    ];
    assert.deepEqual(play(check, [...struck, ...reports]), [4.85]);
    assert.deepEqual(check.state.keys[1], { midi: 58, state: 'now', tries: 1 });
    assert.equal(check.state.level, 'good');
    // Two strings of one key beat: the sound sinks and swells again, but slowly, and far below the strike it began with.
    const beating = [
      [5.03, -42.3], [5.1, -46.7], [5.17, -53.5], [5.24, -59.2], [5.31, -53.6], [5.38, -50.8], [5.45, -49.8],
      { type: 'unclear', time: 5.5, onsetTime: 5.24, notes: [73] }, [5.52, -49.7], [5.59, -50.1], [5.66, -50.5], [5.73, -50.5],
      [5.8, -50], [5.87, -48.9], [5.94, -47.9], [6.01, -47], [6.08, -46.3], { type: 'wrong', time: 6.1, onsetTime: 5.9, notes: [73] },
    ];
    assert.deepEqual(play(check, beating), []);
    // The key asked for counts, into the ringing and a moment after the last strike too.
    const quick = [
      [6.15, -38], { type: 'match', time: 6.2, onsetTime: 6.12 }, [6.22, -39], [6.29, -41], [6.36, -42], [6.43, -43], [6.5, -44],
      [6.57, -31], { type: 'match', time: 6.62, onsetTime: 6.52 },
    ];
    assert.deepEqual(play(check, quick), [6.2, 6.62]);
    assert.deepEqual(states(check), ['done', 'done', 'done', 'now']);
    // A strike that is judged before it is at its loudest goes on growing for a moment: that is no other strike.
    const early = createSoundCheck({ keys: [34] });
    const swelling = [
      ...Array.from({ length: 13 }, (_, i) => [0.06 + 0.07 * i, -60]), [0.97, -60], [1.04, -50],
      { type: 'wrong', time: 1.05, onsetTime: 1, notes: [35] }, [1.11, -38], [1.18, -30], [1.25, -29], [1.32, -31], [1.39, -32],
      [1.46, -33], [1.53, -34], [1.6, -35], { type: 'unclear', time: 1.65, onsetTime: 1.5, notes: [] },
    ];
    assert.deepEqual(play(early, swelling), [1.05]);
    // A source that reports no level is judged by the time alone.
    const bare = createSoundCheck({ keys: [34] });
    const tries = [1, 1.25, 1.5, 1.75, 2].map((onsetTime) => ({ type: 'wrong', time: onsetTime, onsetTime, notes: [35] }));
    assert.deepEqual(play(bare, tries), [1, 1.5, 2]);
    assert.deepEqual(bare.state.keys, [{ midi: 34, state: 'missed', tries: 3 }]);
  });

  test('a strike that the engine says nothing of does not stand in the way of the next one', () => {
    const { check, room, strike } = quietly({ keys: [44, 58] });
    for (let i = 0; i < 3; i++) {
      strike(-30, { type: 'nothing' }, [44]);
      room(0.5);
    }
    assert.deepEqual([states(check), check.state.noisy], [['now', 'todo'], false]);
    assert.equal(strike(-30, {}, [44]), true);
    assert.deepEqual([states(check), check.state.level], [['done', 'now'], 'good']);
  });

  test('a transposed piano: two keys missed at the same distance, unless as many were heard where they are', () => {
    let now = 0;
    // Each key gets three strikes: the notes the engine reports for each, or 'match' for a key that is heard.
    const play = (...keys) => {
      const check = createSoundCheck({ keys: [34, 58, 73, 80] });
      const shifts = keys.map((strikes) => {
        for (const notes of strikes) {
          now += 1;
          const event = { id: check.target().id, time: now, onsetTime: now };
          check.handle(notes === 'match' ? { ...event, type: 'match' } : { ...event, type: notes.length ? 'wrong' : 'unclear', notes });
        }
        return check.state.shift;
      });
      return { check, shifts };
    };
    const off = (midi, by) => [[midi + by], [midi + by], [midi + by]];
    const up = play(off(34, 1), off(58, 1), off(73, 1), off(80, 1));
    assert.deepEqual(up.shifts, [0, 1, 1, 1], 'one key may be a slip of the hand');
    up.check.restart();
    assert.equal(up.check.state.shift, 0);
    assert.deepEqual(play(off(34, -2), off(58, -2)).shifts, [0, -2]);
    // A strike the engine could not name, or took for several keys, says nothing about the distance.
    assert.deepEqual(play([[], [35], []], [[59, 66], [59], [59]]).shifts, [0, 1]);
    assert.deepEqual(play([[], [], []], [[59, 66], [], []], off(73, 1)).shifts, [0, 0, 0]);
    // A key heard at two distances was missed at none, and two distances as common as each other are none.
    assert.deepEqual(play([[35], [35], [36]], off(58, 1), off(73, 1)).shifts, [0, 0, 1]);
    assert.deepEqual(play(off(34, 1), off(58, 3), off(73, 3), off(80, 1)).shifts, [0, 0, 3, 0]);
    // Keys heard where they are speak against it: one of four may be a mistake of the engine, not one of three.
    assert.deepEqual(play(['match'], off(58, 1), off(73, 1), off(80, 1)).shifts, [0, 0, 0, 1]);
    assert.deepEqual(play(off(34, 1), off(58, 1), ['match'], ['match']).shifts, [0, 1, 0, 0]);
    // The key next to a key that is struck by mistake each time: the engine heard the right key in the end.
    assert.deepEqual(play([[35], [35], 'match'], [[59], [59], 'match']).shifts, [0, 0]);
    // An octave is how a detector errs, and the key itself is where it is.
    assert.deepEqual(play(off(34, 12), off(58, 12), off(73, 12), off(80, 12)).shifts, [0, 0, 0, 0]);
    assert.deepEqual(play(off(34, 0), off(58, 0), off(73, 0), off(80, 0)).shifts, [0, 0, 0, 0]);
  });

  test('the level is that of the piano, not of a voice', () => {
    const check = createSoundCheck({ keys: [34, 58] });
    const { strike, room } = listenTo(check, { level: talk(-8), notes: glide });
    room(9);
    strike(-8, { type: 'unclear', notes: [34], confidence: 0.6 }, [51]);
    assert.equal(check.state.level, 'none', 'nothing was struck yet');
    // A key that is heard under talk louder than it: that it was very loud cannot be told from that.
    room(3);
    assert.equal(strike(-9, {}, [34]), true);
    assert.deepEqual([check.state.level, states(check)], ['good', ['done', 'now']]);
    // One that is louder than the talk can be.
    room(2);
    assert.equal(strike(-5, {}, [58]), true);
    assert.deepEqual([check.state.level, states(check)], ['loud', ['done', 'done']]);
  });

  test('talk alone ticks no key and crosses none', () => {
    const check = createSoundCheck({ keys: [44, 58] });
    const voice = listenTo(check, { level: talk(-30), notes: glide });
    const fresh = structuredClone(check.state);
    voice.room(3);
    const first = check.target().id;
    const answers = [
      { type: 'match', confidence: 0.98 }, { type: 'unclear', notes: [44], confidence: 0.6 },
      { type: 'wrong', notes: [57], confidence: 0.9 }, { type: 'match', confidence: 0.4 }, { type: 'wrong', notes: [51], confidence: 0.7 },
    ];
    for (let i = 0; i < 20; i++) {
      voice.strike(-30, answers[i % answers.length], glide(i));
      voice.room(0.4);
    }
    assert.deepEqual({ ...check.state, noisy: false }, fresh);
    assert.equal(check.state.noisy, true, 'and it is said why nothing happens');
    // The engine waits for nothing after a match: the key is asked for again, under an id of its own.
    assert.deepEqual([check.target().id, check.target().notes], [first + 8, [44]]);
  });

  test('a match is settled at once in a quiet room, in talk as soon as the key has gone on sounding', () => {
    const at = (i) => i * STEP;
    // Struck in the middle of the 61st reading, matched after the 62nd: which of the readings from there on change anything?
    const play = (level, notes, sounding) => {
      const check = createSoundCheck({ keys: [44, 58] });
      const { id } = check.target();
      const hear = (i, loud, midis) =>
        check.handle({ type: 'hear', time: at(i), level: loud, notes: midis.map((midi) => ({ midi, strength: 1 })) });
      for (let i = 1; i <= 60; i++) hear(i, level(i), notes(i));
      for (const i of [61, 62]) hear(i, -33, [sounding]);
      const changes = [check.handle({ type: 'match', id, time: at(62.1), onsetTime: at(60.5), confidence: 1 }) && [62, check.state.level]];
      for (let i = 63; i <= 72; i++) if (hear(i, -33 - i, [sounding])) changes.push([i, check.state.level]);
      assert.equal(check.target().id, id + 1);
      return [changes.filter(Boolean), states(check), check.target().notes];
    };
    assert.deepEqual(play(quiet, () => [], 44), [[[62, 'none'], [63, 'good']], ['done', 'now'], [58]], 'how loud it was a moment later');
    assert.deepEqual(play(talk(-30), glide, 44), [[[66, 'good']], ['done', 'now'], [58]], 'the first reading 0.4 s after the strike');
    assert.deepEqual(play(talk(-30), glide, 47), [[[66, 'none']], ['now', 'todo'], [44]], 'and then the same key is asked for again');
  });

  test('how loud a key was is said once its sound has come, and not of a match that is quicker', () => {
    const { check, room } = quietly({ keys: [44, 58] });
    room(1);
    const { id } = check.target();
    const hear = (time, level) => check.handle({ type: 'hear', time, level, notes: [] });
    assert.equal(hear(100, -72), false);
    for (let i = 1; i <= 20; i++) hear(100 + i * STEP, -72);
    const onsetTime = 100 + 20.5 * STEP;
    hear(100 + 21 * STEP, -55);
    assert.equal(check.handle({ type: 'match', id, time: onsetTime + 0.1, onsetTime, confidence: 1 }), true);
    const said = [22, 23, 24].map((i) => [hear(100 + i * STEP, i === 23 ? -40 : -44), check.state.level]);
    assert.deepEqual([states(check), said], [['done', 'now'], [[false, 'none'], [true, 'good'], [false, 'good']]]);
  });

  test('keys struck in talk as loud as they are, and in a room that hums, are taken', () => {
    for (const level of [talk(-30), (i) => -34 + Math.sin(i)]) {
      const check = createSoundCheck({ keys: [44, 58, 73, 80] });
      const { room, strike } = listenTo(check, { level, notes: level(2) === -30 ? glide : () => [] });
      room(4);
      for (const midi of [44, 58, 73, 80]) {
        assert.equal(strike(-30, {}, [midi]), true);
        room(1);
      }
      assert.deepEqual(states(check), ['done', 'done', 'done', 'done']);
      assert.ok(check.state.keys.every((key) => key.tries === 0));
      assert.equal(check.state.noisy, true);
    }
  });

  test('a high key struck in talk is taken when the detector is sure of it, though hardly anything names it', () => {
    for (const [confidence, state] of [[0.97, 'done'], [0.7, 'now']]) {
      const check = createSoundCheck({ keys: [80] });
      const { room, strike } = listenTo(check, { level: talk(-30), notes: glide });
      room(4);
      assert.equal(strike(-30, { confidence }), true);
      assert.deepEqual(states(check), [state], `${confidence}`);
    }
  });

  test('the room is loud when the middle one of the keys stands less than 12 dB above it', () => {
    const play = (level, ...strikes) => {
      const check = createSoundCheck({ keys: [44, 58, 73, 80] });
      const { room, strike } = listenTo(check, { level: () => level });
      room(4);
      return strikes.map((loud) => {
        strike(loud);
        room(1.5);
        return check.state.noisy;
      });
    };
    assert.deepEqual(play(-70, -30, -30, -30, -30), [false, false, false, false]);
    assert.deepEqual(play(-42.5, -30, -30), [false, false], '12.5 dB');
    assert.deepEqual(play(-41.5, -30, -30), [false, true], '11.5 dB, and not on the word of one key');
    assert.deepEqual(play(-41.5, -30, -25, -25, -35), [false, false, false, false], 'of two keys the upper one is the middle');
    // A key that is struck before anything is known of the room says nothing about it.
    const check = createSoundCheck({ keys: [44, 58, 73] });
    const { room, strike } = listenTo(check, { level: () => -38 });
    room(0.5);
    const said = [44, 58, 73].map((midi) => {
      strike(-30, {}, [midi]);
      room(4);
      return check.state.noisy;
    });
    assert.deepEqual([states(check), said], [['done', 'done', 'done'], [false, false, true]]);
  });

  test('three answers in a row that were no strikes: the room is loud until something is struck', () => {
    const check = createSoundCheck({ keys: [44, 58] });
    const { room, strike } = listenTo(check, { level: talk(-50), notes: glide });
    const voice = { type: 'wrong', notes: [57] };
    room(5);
    const said = [1, 2, 3, 4].map(() => {
      const changed = strike(-50, voice);
      return [changed, check.state.noisy];
    });
    assert.deepEqual(said, [[false, false], [false, false], [true, true], [false, true]]);
    assert.equal(strike(-30), true);
    assert.deepEqual([check.state.noisy, states(check)], [false, ['done', 'now']], 'talk 20 dB below the keys');
    // What the engine matched in the talk is such an answer as well.
    room(3);
    for (const heard of [false, false, true]) {
      strike(-50, { type: 'match' }, [47]);
      room(1);
      assert.deepEqual([check.state.noisy, states(check)], [heard, ['done', 'now']]);
    }
    // What is left of a string says nothing about the room, whatever it is taken for.
    for (const taken of [voice, { type: 'match' }]) {
      const ringing = createSoundCheck({ keys: [44, 58] });
      const piano = listenTo(ringing, { level: talk(-72), notes: glide });
      piano.room(5);
      piano.strike(-20);
      for (const loud of [-34, -46, -58]) piano.strike(loud, taken);
      assert.deepEqual([ringing.state.noisy, ringing.state.keys[1].state, ringing.state.keys[1].tries], [false, 'now', 0]);
    }
  });

  test('what was struck is passed on as the engine gave it, once that is known, and what was the room is not', () => {
    const passed = [];
    const chord = { keys: [{ midi: 44, hand: 'L' }, { midi: 73, hand: 'R' }], also: [] };
    const check = createSoundCheck({ keys: [44, 58], chord, onStrike: (answer) => passed.push(answer) });
    const { room, strike } = listenTo(check, { level: talk(-30), notes: glide });
    // What is passed on of a strike, or of what the engine takes for one: its type and its confidence.
    const told = (loud, event, sounding) => {
      room(3);
      passed.length = 0;
      strike(loud, event, sounding);
      return passed.map(({ type, confidence }) => [type, confidence]);
    };
    // Talk that is taken for the key, for something else, and for the key twice in one syllable.
    assert.deepEqual(told(-30, { confidence: 0.98 }, [51]), []);
    assert.deepEqual(told(-30, { type: 'wrong', notes: [57], confidence: 0.9 }, [57]), []);
    assert.deepEqual(told(-30, { type: 'unclear', notes: [], confidence: 0.5 }, [51]), []);
    // The key itself: known only after some readings more, and then it is the match that is passed on.
    assert.deepEqual(told(-30, { confidence: 0.9 }, [44]), [['match', 0.9]]);
    // Tries, a strike that is none (it was hardly the key), and the other key.
    assert.deepEqual(told(-20, { type: 'unclear', notes: [], confidence: 0.5 }), [['unclear', 0.5]]);
    assert.deepEqual(told(-20, { type: 'unclear', notes: [], confidence: 0.05 }), []);
    assert.deepEqual(told(-20, { type: 'wrong', notes: [57], confidence: 0.8 }), [['wrong', 0.8]]);
    assert.deepEqual(told(-20, { confidence: 0.8 }), [['match', 0.8]]);
    // The chord: some of it, some of it in talk, and all of it.
    assert.deepEqual(told(-20, { type: 'progress', have: [73], missing: [44], confidence: 0.7 }), [['progress', 0.7]]);
    assert.deepEqual(told(-30, { type: 'progress', have: [73], missing: [44] }), []);
    assert.deepEqual(told(-20, { confidence: 0.6 }), [['match', 0.6]]);
    assert.equal(check.state.finished, true);
  });

  test('times that start anew: what is asked for stays, and the first strike after it counts', () => {
    const { check, room, strike } = quietly({ keys: [44, 58, 73] });
    room(30);
    strike(-30);
    // The source begins again, and so do the readings.
    const again = listenTo(check);
    again.room(2);
    assert.equal(again.strike(-30, { type: 'unclear', notes: [] }), true);
    assert.deepEqual(check.state.keys[1], { midi: 58, state: 'now', tries: 1 });
    // A match that was not settled yet is not held against what is heard now: the key is asked for once more.
    const later = createSoundCheck({ keys: [44, 58] });
    const voice = listenTo(later, { level: talk(-30), notes: glide });
    voice.room(5);
    const { id } = later.target();
    later.handle({ type: 'match', id, time: 5, onsetTime: 4.95, confidence: 1 });
    assert.equal(later.target().id, id);
    assert.equal(later.handle({ type: 'hear', time: 0.08, level: -30, notes: [] }), true);
    assert.deepEqual([later.target().id, later.target().notes, states(later)], [id + 1, [44], ['now', 'todo']]);
  });

  test('restart begins again with nothing counted and with ids that were never used', () => {
    const chord = { keys: [{ midi: 48, hand: 'L' }, { midi: 64, hand: 'R' }], also: [] };
    const { check, strike, room } = quietly({ keys: [34, 58], chord });
    const fresh = structuredClone(check.state);
    const over = () => {
      strike(-5, { type: 'unclear' });
      room(1);
      strike(-20);
      room(1);
      strike(-20);
      room(1);
    };
    over();
    const stale = check.target().id;
    assert.deepEqual([check.state.level, states(check), check.state.chord.state], ['loud', ['done', 'done'], 'now']);
    strike(-20, { type: 'progress', have: [48], missing: [64] });
    room(1);
    assert.deepEqual([check.state.chord.tries, check.learning], [1, false]);
    check.restart();
    assert.deepEqual(check.state, fresh);
    assert.equal(check.learning, true);
    assert.equal(check.target().id, stale + 1);
    assert.equal(
      check.handle({ type: 'match', id: stale, time: 1, onsetTime: 1, confidence: 1 }),
      false,
      'a late answer to the round before',
    );
    assert.deepEqual(states(check), ['now', 'todo']);
    assert.equal(check.nextId, stale + 2);
    // Restarted when finished.
    over();
    strike(-20);
    assert.equal(check.state.finished, true);
    check.restart();
    assert.equal(check.state.finished, false);
    assert.deepEqual(check.target().notes, [34]);
  });

  test('nor is anything of the round before held against the next: what was no strike, how loud the room was, a match in doubt', () => {
    const voice = { type: 'wrong', notes: [57] };
    const begun = (more, ...round) => {
      const check = createSoundCheck({ keys: [44, 58, 73] });
      const { room, strike } = listenTo(check, more);
      room(5);
      const heard = () => round.map(([loud, event, sounding]) => {
        strike(loud, event, sounding);
        room(1.5);
        return check.state.noisy;
      });
      const before = heard();
      check.restart();
      return [before, heard()];
    };
    // Three answers in a row that were no strikes make a room loud, or two keys that hardly stand out of it.
    const spoken = [-50, voice];
    assert.deepEqual(begun({ level: talk(-50), notes: glide }, spoken, spoken), [[false, false], [false, false]]);
    assert.deepEqual(begun({ level: () => -41.5 }, [-30, {}]), [[false], [false]]);
    // It cannot be told yet whether this was a strike, and by then it is not asked for any more.
    const check = createSoundCheck({ keys: [44, 58] });
    const { room } = listenTo(check, { level: talk(-30), notes: glide });
    room(5);
    check.handle({ type: 'match', id: check.target().id, time: 5, onsetTime: 4.95, confidence: 1 });
    check.restart();
    const { id } = check.target();
    room(2);
    assert.deepEqual([check.target().id, states(check)], [id, ['now', 'todo']]);
  });

  test('restart right after a strike: how loud that one was is no word for the round that begins', () => {
    const { check, strike, room } = quietly({ keys: [34, 58] });
    const { handle } = check;
    check.handle = (event) => {
      const changed = handle(event);
      if (event.type === 'match') check.restart();
      return changed;
    };
    strike(-20);
    room(1);
    assert.deepEqual([check.state.level, states(check)], ['none', ['now', 'todo']]);
  });

  test('a check that follows another takes its ids up where that one stopped', () => {
    const first = createSoundCheck({ keys: [34, 58] });
    first.handle({ type: 'match', id: first.target().id, time: 1, onsetTime: 1, confidence: 1 });
    const second = createSoundCheck({ keys: [35, 47], firstId: first.nextId });
    assert.equal(second.target().id, 1000002);
    assert.equal(
      second.handle({ type: 'match', id: first.target().id, time: 1, onsetTime: 1, confidence: 1 }),
      false,
      'the first check\'s key is not the second\'s',
    );
    for (const odd of [0, 12, -1, 1.5, NaN, '1000005', null, undefined, 999999]) {
      assert.equal(
        createSoundCheck({ keys: [60], firstId: odd }).target().id,
        SOUND_CHECK_FIRST_ID,
        `firstId ${odd}: never an id a step could have`,
      );
    }
  });

  test('no keys to ask for: finished before it began', () => {
    for (const keys of [[], undefined, null, 'CEG', [NaN, undefined]]) {
      const check = createSoundCheck({ keys });
      assert.deepEqual(check.state, { keys: [], chord: null, level: 'none', noisy: false, shift: 0, finished: true });
      assert.equal(check.target(), null);
      assert.equal(check.handle({ type: 'match', id: SOUND_CHECK_FIRST_ID, time: 1, onsetTime: 1, confidence: 1 }), false);
    }
  });
});

describe('the chord of a sound check', () => {
  const FOUR = [{ midi: 32, hand: 'L' }, { midi: 44, hand: 'L' }, { midi: 68, hand: 'R' }, { midi: 75, hand: 'R' }];
  const part = (check) => {
    const { state, tries, have, missing, building, lost } = check.state.chord;
    return { state, tries, have, missing, building, lost };
  };
  const some = (have, type = 'progress') => ({ type, have, missing: [32, 44, 68, 75].filter((midi) => !have.includes(midi)) });
  // A check whose two keys are heard, so that the chord is what is asked for.
  function atTheChord(room) {
    const check = createSoundCheck({ keys: [44, 61], chord: { keys: FOUR, also: [51] } });
    const piano = listenTo(check, room);
    piano.room(3);
    for (const midi of [44, 61]) {
      piano.strike(-30, {}, [midi]);
      piano.room(1.5);
    }
    assert.deepEqual(states(check), ['done', 'done']);
    return { check, ...piano };
  }

  test('it is asked for after the keys, all of it at once, as a step of practice is', () => {
    const check = createSoundCheck({ keys: [44, 61], chord: { keys: FOUR, also: [51] } });
    assert.deepEqual(check.state.chord, { keys: FOUR, state: 'todo', tries: 0, have: [], missing: [], building: false, lost: [] });
    const piano = quietlyAt(check);
    piano.strike(-30);
    piano.room(1);
    assert.equal(check.state.chord.state, 'todo');
    piano.strike(-30);
    piano.room(1);
    assert.deepEqual([check.state.chord.state, check.state.finished], ['now', false]);
    assert.deepEqual(check.target(), { id: 1000002, notes: [32, 44, 68, 75], held: [], also: [51], then: [] });
    assert.notEqual(check.target().also, check.target().also);
    assert.equal(piano.strike(-27), true);
    assert.deepEqual(part(check), { state: 'done', tries: 0, have: [32, 44, 68, 75], missing: [], building: false, lost: [] });
    assert.deepEqual([check.state.finished, check.target()], [true, null]);
  });

  test('some of its keys are a try: which came through is said, and after the third what never did', () => {
    const { check, room, strike } = atTheChord();
    assert.equal(strike(-28, some([44, 68, 75])), true);
    assert.deepEqual(part(check), { state: 'now', tries: 1, have: [44, 68, 75], missing: [32], building: false, lost: [] });
    room(1);
    assert.equal(strike(-28, { type: 'unclear', notes: [68, 75, 80] }), true);
    assert.deepEqual(part(check), { state: 'now', tries: 2, have: [68, 75], missing: [32, 44], building: false, lost: [] });
    room(1);
    // A strike that only one wrong key is known of: nothing can be said about the chord's own.
    assert.equal(strike(-28, { type: 'wrong', notes: [70] }), true);
    assert.deepEqual(part(check), { state: 'missed', tries: 3, have: [], missing: [], building: false, lost: [32] });
    assert.deepEqual([check.state.finished, check.target()], [true, null]);
  });

  test('struck again and heard: done, and the tries it cost are kept', () => {
    const { check, room, strike } = atTheChord();
    strike(-28, some([68, 75]));
    room(1);
    strike(-28);
    assert.deepEqual(part(check), { state: 'done', tries: 1, have: [32, 44, 68, 75], missing: [], building: false, lost: [] });
  });

  test('found key by key it is one try, however many keys it takes', () => {
    const { check, room, strike } = atTheChord();
    const said = [[75], [68, 75], [44, 68, 75]].map((have) => {
      assert.equal(strike(-30, some(have)), true);
      room(1);
      return [check.state.chord.tries, check.state.chord.building, check.state.chord.have.length];
    });
    assert.deepEqual(said, [[1, true, 1], [1, true, 2], [1, true, 3]]);
    // As many keys as before are a strike at it, and so are two more at once.
    strike(-30, some([44, 68, 75]));
    room(1);
    assert.deepEqual([check.state.chord.tries, check.state.chord.building], [2, false]);
    const hands = atTheChord();
    hands.strike(-30, some([32, 44]));
    hands.room(1);
    assert.deepEqual([hands.check.state.chord.tries, hands.check.state.chord.building], [1, false], 'one hand alone');
    // A key that is let go is no longer there, and one more than then is a strike again.
    hands.strike(-30, some([75]));
    hands.room(1);
    hands.strike(-30, some([68, 75]));
    assert.deepEqual(part(hands.check), { state: 'now', tries: 2, have: [68, 75], missing: [32, 44], building: true, lost: [] });
  });

  test('one strike is one try, and neither the ringing of it nor talk is another', () => {
    const { check, room, strike } = atTheChord();
    strike(-28, some([68, 75]));
    for (const loud of [-41, -53, -65]) assert.equal(strike(loud, some([68])), false);
    assert.equal(check.state.chord.tries, 1);
    room(3);
    const loudly = atTheChord({ level: talk(-30), notes: glide });
    for (let i = 0; i < 9; i++) loudly.strike(-30, [some([68]), { type: 'match' }, { type: 'unclear', notes: [68, 75] }][i % 3], glide(i));
    assert.deepEqual([loudly.check.state.chord.state, loudly.check.state.chord.tries, loudly.check.state.noisy], ['now', 0, true]);
    // Struck, it goes on sounding under the talk: a key of it is named all the time.
    loudly.room(5);
    assert.equal(loudly.strike(-30, {}, [75]), true);
    assert.equal(loudly.check.state.chord.state, 'done');
  });

  test('where hardly a key was heard no chord is asked for', () => {
    const play = (...heard) => {
      const { check, room, strike } = quietly({ keys: [34, 44, 61, 77].slice(0, heard.length), chord: { keys: FOUR, also: [] } });
      for (const yes of heard) {
        for (let i = 0; i < (yes ? 1 : 3); i++) {
          strike(-30, yes ? {} : { type: 'unclear', notes: [] });
          room(1);
        }
      }
      return [check.state.chord && check.state.chord.state, check.state.finished];
    };
    assert.deepEqual(play(true, false, true, false), ['now', false], 'half of them are enough');
    assert.deepEqual(play(false, false, true, false), [null, true]);
    assert.deepEqual(play(false, true), ['now', false]);
    assert.deepEqual(play(false), [null, true]);
  });

  test('a song without a chord: the check is over with its keys', () => {
    for (const chord of [null, undefined]) {
      const { check, strike } = quietly({ keys: [44], chord });
      assert.equal(check.state.chord, null);
      strike(-30);
      assert.deepEqual([check.state.finished, check.target(), check.learning], [true, null, true]);
    }
  });

  test('begun again, it knows nothing of the keys that came through before', () => {
    const { check, room, strike } = atTheChord();
    strike(-28, some([68, 75]));
    check.restart();
    room(2);
    for (const midi of [44, 61]) {
      strike(-30, {}, [midi]);
      room(1);
    }
    assert.deepEqual(part(check), { state: 'now', tries: 0, have: [], missing: [], building: false, lost: [] });
    strike(-28, some([44, 68, 75]));
    assert.equal(check.state.chord.building, false, 'three keys at once');
    for (let i = 0; i < 2; i++) {
      room(1);
      strike(-28, some([44]));
    }
    assert.deepEqual([check.state.chord.state, check.state.chord.lost], ['missed', [32]]);
    check.restart();
    room(2);
    for (const midi of [44, 61]) {
      strike(-30, {}, [midi]);
      room(1);
    }
    for (let i = 0; i < 3; i++) {
      strike(-28, some([44]));
      room(1);
    }
    assert.deepEqual([check.state.chord.state, check.state.chord.lost], ['missed', [32, 68, 75]]);
  });

  test('neither the word for the level nor that for the room is about the chord, and nothing is kept of what it taught', () => {
    const { check, room, strike } = atTheChord();
    assert.equal(check.learning, true, 'asked for, and not struck yet');
    const before = [check.state.level, check.state.noisy];
    strike(-6, some([68]));
    assert.equal(check.learning, false);
    room(1);
    assert.deepEqual([check.state.level, check.state.noisy], before);
    strike(-6);
    assert.deepEqual([check.state.level, check.state.noisy, check.learning], [...before, false]);
    const whole = atTheChord();
    whole.strike(-28);
    assert.equal(whole.check.learning, false);
  });
});

describe('the sound check as the Model shows it', () => {
  const FLAT = '\u266d';

  test('at the start: the keys, no level, nothing found yet', () => {
    const check = createSoundCheck({ keys: [34, 58, 73, 80] });
    const view = soundCheckView(check.state);
    assert.deepEqual(view, {
      keys: [
        { midi: 34, state: 'now', tries: 0 },
        { midi: 58, state: 'todo', tries: 0 },
        { midi: 73, state: 'todo', tries: 0 },
        { midi: 80, state: 'todo', tries: 0 },
      ],
      chord: null,
      level: 'none',
      noisy: false,
      findings: [],
      devices: [],
      finished: false,
    });
    // A picture of the moment: it shares nothing with the state, which lives on.
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
    assert.equal(view.keys[0].state, 'now');
    assert.notEqual(soundCheckView(check.state).keys, check.state.keys);
  });

  test('the chord, and what is said of it, once it is over', () => {
    const pair = { keys: [{ midi: 44, hand: 'L' }, { midi: 68, hand: 'R' }], also: [51] };
    const { check, strike, room } = quietly({ keys: [44, 68], chord: pair });
    const shown = { keys: pair.keys, state: 'todo', tries: 0, have: [], missing: [], building: false, lost: [] };
    assert.deepEqual(soundCheckView(check.state).chord, shown);
    assert.notEqual(soundCheckView(check.state).chord.keys[0], check.state.chord.keys[0]);
    for (const loud of [-25, -25]) {
      strike(loud);
      room(1);
    }
    const labels = () => soundCheckView(check.state, { tuningCents: 1 }).findings.map((finding) => finding.label);
    for (const tries of [0, 1, 2]) {
      assert.deepEqual([soundCheckView(check.state).chord.tries, labels()], [tries, ['Tuning', 'Low notes']], 'nothing yet');
      strike(-25, { type: 'progress', have: [68], missing: [44] });
      room(1);
    }
    const { chord, findings, finished } = soundCheckView(check.state, { tuningCents: 1 });
    assert.deepEqual([chord.state, chord.lost, finished], ['missed', [44], true]);
    assert.deepEqual(findings.map((finding) => finding.label), ['Chord', 'Tuning', 'Low notes']);
    assert.equal(
      findings[0].text,
      'The left hand did not come through. Play it as firmly as the right, or move the device nearer the low keys. '
        + 'To play with one hand alone, choose it in the menu.',
    );
    const whole = quietly({ keys: [44, 68], chord: pair });
    for (const loud of [-25, -25, -22]) {
      whole.strike(loud);
      whole.room(1);
    }
    assert.deepEqual(soundCheckView(whole.check.state).findings.map(({ label, text }) => `${label}: ${text}`), [
      'Chord: The chord came through.', 'Low notes: Low notes come through.',
    ]);
  });

  test('a loud room is said after the level and before all else', () => {
    const check = createSoundCheck({ keys: [44, 58] });
    const { room, strike } = listenTo(check, { level: () => -55 });
    room(4);
    for (const loud of [-50, -50]) {
      strike(loud);
      room(1);
    }
    const { noisy, findings } = soundCheckView(check.state, { tuningCents: 1 });
    assert.equal(noisy, true);
    assert.deepEqual(findings.map((finding) => finding.label), ['Level', 'Room', 'Tuning', 'Low notes']);
    assert.match(findings[1].text, /^There is talking or other noise in the room\. Keys and chords may need a second strike\./);
  });

  test('the findings, in order: level, tuning, low notes, then every warning', () => {
    const { check, strike, room } = quietly({ keys: [34, 58] });
    strike(-50, { type: 'unclear' });
    assert.deepEqual(
      soundCheckView(check.state).findings,
      [{ label: 'Level', text: 'The piano arrives quietly. Move the device closer if keys are missed.' }],
    );
    room(1);
    strike(-50);
    const warnings = [
      { code: 'processing-on', message: 'Your browser is filtering the microphone for speech.' },
      { code: 'lossy-path', message: 'This browser needs an older way of listening.' },
      { code: 'blocks-lost', message: 'Some sound from the microphone was lost on the way.' },
      { code: 'cannot-keep-up', message: 'This device cannot keep up with the microphone.' },
      { code: 'a-warning-of-next-year', message: 'Something new.' },
    ];
    assert.deepEqual(soundCheckView(check.state, { tuningCents: -18, warnings }).findings, [
      { label: 'Level', text: 'The piano arrives quietly. Move the device closer if keys are missed.' },
      { label: 'Tuning', text: '18 cents flat. I have tuned my ear to it.' },
      { label: 'Low notes', text: `Low B${FLAT} was faint.` },
      { label: 'Microphone', text: 'Your browser is filtering the microphone for speech.' },
      { label: 'Browser', text: 'This browser needs an older way of listening.' },
      { label: 'Sound', text: 'Some sound from the microphone was lost on the way.' },
      { label: 'Device', text: 'This device cannot keep up with the microphone.' },
      { label: 'Note', text: 'Something new.' },
    ]);
  });

  test('a good level is not a finding, and neither is a tuning that has not been measured, at the end either', () => {
    const { check, strike, room } = quietly({ keys: [34, 58] });
    strike(-25);
    assert.deepEqual(soundCheckView(check.state).findings, [{ label: 'Low notes', text: 'Low notes come through.' }]);
    assert.deepEqual(soundCheckView(check.state, { tuningCents: 2 }).findings[0], { label: 'Tuning', text: 'In tune.' });
    room(1);
    strike(-25);
    const done = soundCheckView(check.state, { tuningCents: null });
    assert.equal(done.finished, true);
    assert.deepEqual(done.findings, [{ label: 'Low notes', text: 'Low notes come through.' }]);
    // Loud, and the low key given up, in a sharp key, and as Do Re Mi.
    const { check: hard, ...piano } = quietly({ keys: [34, 58] });
    for (let i = 0; i < 3; i++) {
      piano.strike(-4, { type: 'unclear' });
      piano.room(1);
    }
    const called = (naming, name) => assert.deepEqual(soundCheckView(hard.state, { naming }).findings, [
      { label: 'Level', text: 'The piano arrives very loud. Move the device a little away.' },
      { label: 'Low notes', text: `Low ${name} was not heard. Move the device nearer the low keys.` },
    ]);
    called({ key: { tonic: 'E', mode: 'minor' } }, 'A\u266f');
    called({ key: { tonic: 'E', mode: 'minor' }, names: 'solfege' }, 'La\u266f');
    called({ key: { tonic: 'Bb', mode: 'minor' }, names: 'solfege' }, 'Si\u266d');
    called({ key: null }, 'B\u266d');
  });

  test('a transposed piano is said in place of its tuning and of the low key, which was not heard for that reason', () => {
    const { check, strike, room } = quietly({ keys: [34, 58] });
    for (const [i, notes] of [[33], [33], [33], [57], [57], [57]].entries()) {
      strike(-25, { type: 'wrong', notes });
      room(1);
      const low = { label: 'Low notes', text: `Low B${FLAT} was not heard. Move the device nearer the low keys.` };
      if (i === 2) assert.deepEqual(soundCheckView(check.state).findings, [low], 'after one key nothing is known of the others');
    }
    const warnings = [{ code: 'processing-on', message: 'Your browser is filtering the microphone for speech.' }];
    for (const tuningCents of [null, -3, 20]) {
      assert.deepEqual(soundCheckView(check.state, { tuningCents, warnings }).findings, [
        { label: 'Tuning', text: 'I hear the keys a semitone too low. If your piano can transpose, set that to 0.' },
        { label: 'Microphone', text: 'Your browser is filtering the microphone for speech.' },
      ]);
    }
  });

  test('the microphones to choose from are passed on as plain data', () => {
    const check = createSoundCheck({ keys: [60] });
    const devices = [{ id: 'default', label: 'Built-in', selected: 1, extra: 'dropped' }, { id: 'b2', label: 'USB microphone' }];
    const view = soundCheckView(check.state, { devices });
    assert.deepEqual(
      view.devices,
      [{ id: 'default', label: 'Built-in', selected: true }, { id: 'b2', label: 'USB microphone', selected: false }],
    );
    assert.notEqual(view.devices[0], devices[0]);
  });

  test('nothing in any finding shouts, and a warning without words is no finding with words missing', () => {
    const pair = { keys: [{ midi: 48, hand: 'L' }, { midi: 64, hand: 'R' }], also: [] };
    const texts = [];
    let last = null;
    for (const level of [-60, -30, -5]) {
      for (const cents of [null, 0, -18, 31.4]) {
        const { check, strike, room } = quietly({ keys: [34, 58, 73, 80], chord: pair });
        last = check;
        for (let i = 0; i < 7; i++) {
          strike(level, i > 5 ? { type: 'progress', have: [64], missing: [48] } : { type: i % 2 ? 'match' : 'unclear' });
          room(1);
          for (const names of ['letters', 'solfege']) {
            const shown = soundCheckView(check.state, { tuningCents: cents, naming: { key: { tonic: 'Bb', mode: 'minor' }, names } });
            texts.push(...shown.findings.map((finding) => finding.text));
          }
        }
      }
    }
    assert.ok(texts.length > 100);
    for (const text of texts) assert.match(text, /^[A-Z0-9][^!]*\.$/, text);
    const said = { code: 'no-sound', message: 'The microphone is sending no sound.' };
    const warnings = [{ code: 'x' }, { code: 'y', message: '' }, null, { code: 'z', message: 7 }, said];
    const bare = soundCheckView(last.state, { warnings });
    assert.deepEqual(bare.findings.slice(-1), [{ label: 'Microphone', text: 'The microphone is sending no sound.' }]);
    assert.ok(bare.findings.every((finding) => finding.label && finding.text));
  });
});
