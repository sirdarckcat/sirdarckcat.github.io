// The sound check (soundcheck.js): which keys it asks for, the state machine fed with engine events, and what
// it tells the view. Pure: no microphone, no engine.
// Run: node --test piano/tests/soundcheck.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';

import { buildChart } from '../chart.js';
import { SOUND_CHECK_FIRST_ID, createSoundCheck, soundCheckKeys, soundCheckView } from '../soundcheck.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const SONG = songFrom(fs.readFileSync(SONG_FILE));

// A chart as far as the sound check reads one: steps with notes, and the other hand's notes as context.
const chartOf = (steps, context = []) => ({
  steps: steps.map((keys) => ({ notes: keys.map((midi) => ({ midi })) })),
  context: context.map((midi) => ({ midi })),
});
const hear = (level, time = 0) => ({ type: 'hear', time, level, notes: [] });
const states = (check) => check.state.keys.map((key) => key.state);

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
      level: 'none',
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
    for (let i = 0; i < 20; i++) {
      check.handle(hear(i % 2 ? -30 : -60, i));
      assert.equal(say(i, 'unclear', { confidence: i % 2 ? 0.05 : 0.0999 }), false);
    }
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

  test('the level: from the loudest moment before each strike was judged', () => {
    let now = 0;
    const strike = (check, levels, type = 'match') => {
      now += 1;
      for (const level of [-75, ...levels]) assert.equal(check.handle(hear(level, now)), false, 'a hear event alone changes nothing shown');
      check.handle({ type, id: check.target().id, time: now, onsetTime: now, notes: [] });
    };
    // Good: firm notes between -45 and -10 dBFS.
    const good = createSoundCheck({ keys: [34, 58, 73, 80] });
    assert.equal(good.state.level, 'none');
    strike(good, [-70, -60, -28, -33, -40]);
    assert.equal(good.state.level, 'good');
    strike(good, [-20]);
    strike(good, [-44.9]);
    strike(good, [-10]);
    assert.equal(good.state.level, 'good', 'the limits themselves are good');
    // Quiet: the middle one of the strikes is below -45.
    const quiet = createSoundCheck({ keys: [34, 58, 73] });
    strike(quiet, [-60, -52]);
    assert.equal(quiet.state.level, 'quiet');
    strike(quiet, [-30]);
    assert.equal(quiet.state.level, 'good', 'of two strikes the upper one is the middle');
    strike(quiet, [-50]);
    assert.equal(quiet.state.level, 'quiet', 'two of three are faint');
    // Loud: one strike above -10 is enough, it has clipped.
    const loud = createSoundCheck({ keys: [34, 58, 73] });
    strike(loud, [-30]);
    strike(loud, [-9.9, -25]);
    assert.equal(loud.state.level, 'loud');
    strike(loud, [-30]);
    assert.equal(loud.state.level, 'loud');
    // Tries are strikes too: the level is known before the first key is ticked.
    const tried = createSoundCheck({ keys: [34] });
    strike(tried, [-50], 'unclear');
    assert.deepEqual([tried.state.level, tried.state.keys[0].tries], ['quiet', 1]);
    strike(tried, [-20], 'wrong');
    assert.equal(tried.state.level, 'good');
  });

  test('one strike is one try, however often it is reported while it rings', () => {
    // What a simple detector made of one firm strike of the lowest key at 2.48 s, on a recorded grand: the partials of
    // the ringing string swell one after the other and pass for strikes of other keys, while the sound only fades.
    const ringing = [
      [2.39, -84.5], [2.46, -84.6], [2.53, -44.3], [2.6, -38.3], { type: 'match', time: 2.62, onsetTime: 2.48 },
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
        if (Array.isArray(event)) check.handle(hear(event[1], event[0]));
        else if (check.handle({ id: check.target().id, confidence: 0.9, ...event })) changed.push(event.time);
      }
      return changed;
    };
    const check = createSoundCheck({ keys: [34, 58, 73, 80] });
    assert.deepEqual(play(check, ringing), [2.62], 'only the strike itself changes anything');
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
    // The key asked for counts whenever it is matched, into the ringing and a moment after the last strike too.
    const quick = [{ type: 'match', time: 6.2, onsetTime: 6.1 }, { type: 'match', time: 6.35, onsetTime: 6.25 }];
    assert.deepEqual(play(check, quick), [6.2, 6.35]);
    assert.deepEqual(states(check), ['done', 'done', 'done', 'now']);
    // Begun again, nothing of it is remembered: the room is quiet, then there is a strike.
    check.restart();
    assert.deepEqual(play(check, [[7, -80], [7.1, -50], { type: 'unclear', time: 7.15, onsetTime: 7.05, notes: [] }]), [7.15]);
    // A strike that is judged before it is at its loudest goes on growing for a moment: that is no other strike.
    const early = createSoundCheck({ keys: [34] });
    const swelling = [
      [0.97, -60], [1.04, -50], { type: 'wrong', time: 1.05, onsetTime: 1, notes: [35] }, [1.11, -38], [1.18, -30], [1.25, -29],
      [1.32, -31], [1.39, -32], { type: 'unclear', time: 1.6, onsetTime: 1.5, notes: [] },
    ];
    assert.deepEqual(play(early, swelling), [1.05]);
    // A source that reports no level is judged by the time alone.
    const bare = createSoundCheck({ keys: [34] });
    const tries = [1, 1.25, 1.5, 1.75, 2].map((onsetTime) => ({ type: 'wrong', time: onsetTime, onsetTime, notes: [35] }));
    assert.deepEqual(play(bare, tries), [1, 1.5, 2]);
    assert.deepEqual(bare.state.keys, [{ midi: 34, state: 'missed', tries: 3 }]);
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

  test('the level: what was heard before the strike before does not count, nor does what is no level', () => {
    const check = createSoundCheck({ keys: [34, 58, 73] });
    check.handle(hear(-5)); // a door, long before
    for (let i = 0; i < 24; i++) check.handle(hear(-60)); // a second and a half of quiet room push it out
    check.handle(hear(-30));
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
    assert.equal(check.state.level, 'good');
    // A strike judged with nothing heard since the last one says nothing about the level.
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
    assert.equal(check.state.level, 'good');
    for (const odd of [NaN, undefined, null, '-20', Infinity]) check.handle({ type: 'hear', time: 0, level: odd, notes: [] });
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
    assert.equal(check.state.level, 'good');
    // An exact source reports silence as -120: a check on such a source would call that quiet.
    const silent = createSoundCheck({ keys: [60] });
    silent.handle(hear(-120));
    silent.handle({ type: 'match', id: silent.target().id, time: 1, onsetTime: 1, confidence: 1 });
    assert.equal(silent.state.level, 'quiet');
  });

  test('restart begins again with nothing counted and with ids that were never used', () => {
    const check = createSoundCheck({ keys: [34, 58] });
    check.handle(hear(-5));
    check.handle({ type: 'unclear', id: check.target().id, time: 1, onsetTime: 1, notes: [] });
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
    const stale = check.target().id;
    assert.deepEqual([check.state.level, states(check)], ['loud', ['done', 'now']]);
    check.restart();
    assert.deepEqual(
      check.state,
      { keys: [{ midi: 34, state: 'now', tries: 0 }, { midi: 58, state: 'todo', tries: 0 }], level: 'none', shift: 0, finished: false },
    );
    assert.equal(check.target().id, stale + 1);
    assert.equal(
      check.handle({ type: 'match', id: stale, time: 1, onsetTime: 1, confidence: 1 }),
      false,
      'a late answer to the round before',
    );
    assert.deepEqual(states(check), ['now', 'todo']);
    assert.equal(check.nextId, stale + 2);
    // Restarted when finished.
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
    assert.equal(check.state.finished, true);
    check.restart();
    assert.equal(check.state.finished, false);
    assert.deepEqual(check.target().notes, [34]);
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
      assert.deepEqual(check.state, { keys: [], level: 'none', shift: 0, finished: true });
      assert.equal(check.target(), null);
      assert.equal(check.handle({ type: 'match', id: SOUND_CHECK_FIRST_ID, time: 1, onsetTime: 1, confidence: 1 }), false);
    }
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
      level: 'none',
      findings: [],
      devices: [],
      finished: false,
    });
    // A picture of the moment: it shares nothing with the state, which lives on.
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
    assert.equal(view.keys[0].state, 'now');
    assert.notEqual(soundCheckView(check.state).keys, check.state.keys);
  });

  test('the findings, in order: level, tuning, low notes, then every warning', () => {
    const check = createSoundCheck({ keys: [34, 58] });
    check.handle(hear(-75));
    check.handle(hear(-50));
    check.handle({ type: 'unclear', id: check.target().id, time: 1, onsetTime: 1, notes: [] });
    assert.deepEqual(
      soundCheckView(check.state).findings,
      [{ label: 'Level', text: 'The piano arrives quietly. Move the device closer if keys are missed.' }],
    );
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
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
    const check = createSoundCheck({ keys: [34, 58] });
    check.handle(hear(-25));
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
    assert.deepEqual(soundCheckView(check.state).findings, [{ label: 'Low notes', text: 'Low notes come through.' }]);
    assert.deepEqual(soundCheckView(check.state, { tuningCents: 2 }).findings[0], { label: 'Tuning', text: 'In tune.' });
    check.handle(hear(-25));
    check.handle({ type: 'match', id: check.target().id, time: 1, onsetTime: 1, confidence: 1 });
    const done = soundCheckView(check.state, { tuningCents: null });
    assert.equal(done.finished, true);
    assert.deepEqual(done.findings, [{ label: 'Low notes', text: 'Low notes come through.' }]);
    // Loud, and the low key given up, in a sharp key, and as Do Re Mi.
    const hard = createSoundCheck({ keys: [34, 58] });
    for (let i = 1; i <= 3; i++) {
      hard.handle(hear(-60, i));
      hard.handle(hear(-4, i));
      hard.handle({ type: 'unclear', id: hard.target().id, time: i, onsetTime: i, notes: [] });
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
    const check = createSoundCheck({ keys: [34, 58] });
    for (const [i, notes] of [[33], [33], [33], [57], [57], [57]].entries()) {
      check.handle(hear(-60, i));
      check.handle(hear(-25, i));
      check.handle({ type: 'wrong', id: check.target().id, time: i, onsetTime: i, notes });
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
    const check = createSoundCheck({ keys: [34, 58, 73, 80] });
    const texts = [];
    for (const level of [-60, -30, -5]) {
      for (const cents of [null, 0, -18, 31.4]) {
        check.restart();
        for (let i = 0; i < 4; i++) {
          check.handle(hear(level));
          check.handle({ type: i % 2 ? 'match' : 'unclear', id: check.target().id, time: 1, onsetTime: 1, notes: [] });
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
    const bare = soundCheckView(check.state, { warnings });
    assert.deepEqual(bare.findings.slice(-1), [{ label: 'Microphone', text: 'The microphone is sending no sound.' }]);
    assert.ok(bare.findings.every((finding) => finding.label && finding.text));
  });
});
