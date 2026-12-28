// Which of a microphone's answers can have been strikes (loudness.js), on made-up levels: a room, a player and somebody talking.
//
// Run: node --test piano/tests/loudness.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLoudness } from '../loudness.js';

const EVERY = 0.0755; // s between two `hear` events, at 44100 samples a second

/** A microphone in a room that is `still` dBFS loud, and what is struck there. Its clock starts at 0. */
function listenIn(still, loudness = createLoudness()) {
  let n = 0;
  const hear = (level, notes) => {
    n += 1;
    loudness.hear(n * EVERY, level, notes);
  };
  const world = {
    loudness,
    get time() {
      return n * EVERY;
    },
    sounds(seconds, level = still) {
      for (let i = Math.round(seconds / EVERY); i > 0; i -= 1) hear(level);
      return world;
    },
    // Something begins, and is at its loudest in the second reading. 0.37 s later the detector answers. Says when it began.
    // `notes`: what the readings name, all the same or one after the other.
    begins(level, ...notes) {
      const at = n * EVERY + 0.01;
      [4, 0, 1, 2, 3].forEach((down, i) => hear(Math.max(still, level - down), notes[i] ?? notes[0]));
      return at;
    },
    // What the detector answers to that, as the page hands it on.
    says(event, keys) {
      loudness.answer(event);
      return loudness.weigh(event, keys);
    },
    // A strike that it confirms.
    strikes(level) {
      const onsetTime = world.begins(level);
      world.says({ type: 'match', id: 7, time: world.time, onsetTime, confidence: 0.9 });
      return world;
    },
    // Such strikes, each of them over after a second.
    confirms(level, count = 1) {
      for (let i = 0; i < count; i += 1) world.strikes(level).sounds(0.2, Math.max(still, level - 10)).sounds(0.5);
      return world;
    },
    unclear(level, more = {}) {
      const at = world.begins(level);
      return world.says({ type: 'unclear', id: 7, time: world.time, onsetTime: at, notes: [60], confidence: 0.4, ...more });
    },
  };
  return world;
}

const marks = ({ confidence, faint = false, drowned = false }) => ({ confidence, faint, drowned });
const CLEAR = { confidence: 0.4, faint: false, drowned: false };

test('in a quiet room a strike stands far out, and what the source said of it is left as it is', () => {
  const world = listenIn(-60).sounds(4);
  const at = world.begins(-38);
  const event = Object.freeze({ type: 'unclear', id: 7, time: world.time, onsetTime: at, notes: [60], confidence: 0.4 });
  assert.equal(world.says(event), event);
  // Soft or loud, before any strike was confirmed and after.
  world.sounds(1).confirms(-28, 5);
  for (const level of [-28, -36, -44]) assert.deepEqual(marks(world.sounds(9).unclear(level)), CLEAR, `a strike of ${level} dBFS`);
  // How far is far: 15 dB above the room.
  const fan = listenIn(-46).sounds(4).confirms(-28, 5).sounds(9);
  assert.deepEqual(marks(fan.unclear(-30.9)), CLEAR);
  assert.deepEqual(marks(fan.sounds(9).unclear(-31.1)), { confidence: 0.4, faint: true, drowned: false });
});

test('in a loud room an answer as loud as the player\'s strikes may have been one: it is marked as faint', () => {
  const world = listenIn(-36).sounds(4).confirms(-30, 5).sounds(9);
  assert.deepEqual(marks(world.unclear(-31)), { confidence: 0.4, faint: true, drowned: true }, 'it hardly stands out');
  assert.deepEqual(marks(world.sounds(3).unclear(-35.9)), { confidence: 0.4, faint: true, drowned: true }, 'up to 6 dB below them');
  // After a word the talk rests for a moment: what is struck then stands out of that moment, and is no louder than the room was.
  world.sounds(3).sounds(0.4, -41.5);
  assert.deepEqual(marks(world.unclear(-31)), { confidence: 0.4, faint: true, drowned: false }, '10.5 dB above the moment before');
  world.sounds(3).sounds(0.4, -40.5);
  assert.deepEqual(marks(world.unclear(-31)), { confidence: 0.4, faint: true, drowned: true }, '9.5 dB above it');
  const event = { type: 'unclear', id: 7, time: 0, notes: [60, 64], confidence: 0.05 };
  const weighed = world.sounds(3).unclear(-31, event);
  assert.deepEqual(weighed, { ...event, onsetTime: weighed.onsetTime, faint: true, drowned: true }, 'the rest is as the source said it');
  assert.equal('faint' in event, false, 'whose event it is keeps it as it was');
});

test('what is quieter than the player strikes, and does not stand out, was no strike', () => {
  const world = listenIn(-42).sounds(4).confirms(-28, 5).sounds(9);
  assert.deepEqual(marks(world.unclear(-34.1)), { confidence: 0, faint: false, drowned: false }, '6.1 dB below');
  assert.deepEqual(marks(world.sounds(3).unclear(-33.9)), { confidence: 0.4, faint: true, drowned: true }, '5.9 dB below');
});

test('before a strike was confirmed nobody knows how loud the player is: what got louder at once can have been one', () => {
  const world = listenIn(-42).sounds(4);
  assert.deepEqual(marks(world.unclear(-38.1)), { confidence: 0, faint: false, drowned: true }, '3.9 dB above the moment before');
  assert.deepEqual(marks(world.sounds(9).unclear(-37.9)), { confidence: 0.4, faint: true, drowned: true }, 'the room may be the reason');
  assert.deepEqual(marks(world.sounds(9).unclear(-30)), { confidence: 0.4, faint: true, drowned: false });
  assert.deepEqual(marks(world.sounds(9).unclear(-26.9)), CLEAR);
  // What only fills a pause of the talk is no louder than the room.
  for (const [level, wanted] of [[-42.1, { confidence: 0, faint: false }], [-41.9, { confidence: 0.4, faint: true }]]) {
    const pause = listenIn(-60).sounds(4, -42).sounds(0.4, -53);
    assert.deepEqual(marks(pause.unclear(level)), { ...wanted, drowned: false }, `${level} dBFS where it was -42`);
  }
  // From the first one on it is known.
  world.sounds(1).confirms(-30).sounds(9);
  assert.deepEqual(marks(world.unclear(-37.9)), { confidence: 0, faint: false, drowned: false }, 'too soft for this player');
  assert.deepEqual(marks(world.sounds(9).unclear(-35)), { confidence: 0.4, faint: true, drowned: true });
});

test('a confirmed strike that hardly rose was likely talk, and says nothing of a player', () => {
  const world = listenIn(-42).sounds(4).confirms(-38.1, 5).sounds(9);
  assert.equal(world.unclear(-38.1).confidence, 0, 'five that rose 3.9 dB');
  assert.deepEqual(marks(world.sounds(1).confirms(-38).sounds(9).unclear(-38.1)), { confidence: 0.4, faint: true, drowned: true });
  // Nor is what follows it the ringing of a piano.
  const ringing = listenIn(-42).sounds(4).confirms(-38.1).sounds(3, -40).sounds(3);
  assert.equal(ringing.unclear(-26).faint, true);
});

test('a room under -50 dBFS is not called loud, however little a sound stands out of it', () => {
  for (const [still, drowned] of [[-50.1, false], [-49.9, true]]) {
    const world = listenIn(still).sounds(4);
    assert.equal(world.unclear(-46).drowned, drowned, `${still} dBFS, nothing confirmed yet`);
    assert.equal(world.sounds(1).confirms(-42).sounds(9).unclear(-46).drowned, drowned, `${still} dBFS, a player who plays softly`);
  }
});

test('what the source is sure of is not weighed', () => {
  const world = listenIn(-36).sounds(4).confirms(-30, 5).sounds(9);
  const onsetTime = world.begins(-34);
  for (const type of ['match', 'wrong']) {
    const event = { type, id: 7, time: world.time, onsetTime, notes: [61] };
    assert.equal(world.says(event), event);
  }
});

// Six strikes, each into the sound of the one before, which has died away by 12 dB.
const playing = (still = -60) => {
  const world = listenIn(still).sounds(3);
  for (let i = 0; i < 6; i += 1) world.strikes(-28).sounds(0.9, -40);
  return world;
};

test('where play goes on, what is heard before a strike is the piano: that is no noise', () => {
  assert.deepEqual(marks(playing().unclear(-28)), CLEAR);
  assert.deepEqual(marks(playing().sounds(0.3, -36).unclear(-35)), CLEAR, 'softer than the others, and hardly above the moment before');
  // A voice rises by itself, and the detector does not answer to every word.
  const talk = playing();
  talk.begins(-33);
  assert.deepEqual(marks(talk.unclear(-31)), { confidence: 0.4, faint: true, drowned: true });
  // A word that is far quieter than the strikes does not make a loud room: 15 dB.
  for (const [word, wanted] of [[-35.1, CLEAR], [-34.9, { confidence: 0.4, faint: true, drowned: false }]]) {
    const world = playing().sounds(0.5, -45);
    world.begins(word);
    assert.deepEqual(marks(world.strikes(-20).sounds(0.9, -31).unclear(-20)), wanted, `a word of ${word} dBFS, a strike of -20`);
  }
  // Nor does one that was said more than 8.5 s ago.
  const later = playing();
  later.begins(-30);
  for (let i = 0; i < 7; i += 1) later.strikes(-28).sounds(0.9, -40);
  assert.deepEqual(marks(later.unclear(-28)), CLEAR);
});

test('a steady noise does not die away: it is not taken for the piano, however short ago that was struck', () => {
  const machine = () => listenIn(-36).sounds(4).confirms(-28, 5);
  assert.deepEqual(marks(machine().unclear(-28.1)), { confidence: 0.4, faint: true, drowned: true }, '7.9 dB above it');
  assert.deepEqual(marks(machine().unclear(-27.9)), CLEAR);
});

test('what the detector has answered is no voice, whatever it said', () => {
  const second = (answer) => {
    const world = playing();
    const onsetTime = world.begins(-29);
    if (answer) world.says({ id: 7, time: world.time, ...answer(onsetTime) });
    return marks(world.sounds(0.9, -40).unclear(-28));
  };
  assert.equal(second(null).faint, true, 'nothing: it may have been a word');
  assert.deepEqual(second((onsetTime) => ({ type: 'unclear', onsetTime, notes: [60], confidence: 0.4 })), CLEAR);
  assert.deepEqual(second((onsetTime) => ({ type: 'wrong', onsetTime, notes: [61] })), CLEAR);
  assert.deepEqual(second(() => ({ type: 'progress', have: [60], missing: [64] })), CLEAR, 'it does not say when');
});

test('a player whom the detector never confirms is one all the same where it is quiet', () => {
  // One hand alone from the first chord on: its first strike stands far out, and the others come into the sound of that.
  const world = listenIn(-60).sounds(3);
  for (let i = 0; i < 12; i += 1) {
    assert.deepEqual(marks(world.unclear(-28)), CLEAR, `strike ${i + 1}`);
    world.sounds(2, -38);
  }
  // Wrong keys at first are from a player as well, however many.
  const lost = listenIn(-60).sounds(3);
  for (let i = 0; i < 6; i += 1) {
    const onsetTime = lost.begins(-28);
    lost.says({ type: 'wrong', id: 7, time: lost.time, onsetTime, notes: [61] });
    lost.sounds(2, -38);
  }
  assert.deepEqual(marks(lost.unclear(-28)), CLEAR);
  // After 8 s it is not the piano that is heard, but something else that is as loud.
  assert.deepEqual(marks(world.sounds(6.5, -38).unclear(-28)), { confidence: 0.4, faint: true, drowned: false });
});

// A chord of which some keys never arrive, struck so often and so many seconds apart. It dies away by 12 dB a second. Says which of the
// strikes are as good as certain.
function struckOn(world, times, apart) {
  return Array.from({ length: times }, () => {
    const { confidence, faint } = marks(world.unclear(-24));
    for (let i = 1; i < Math.round(apart / EVERY) - 5; i += 1) world.sounds(EVERY, Math.max(-62, -27 - 12 * i * EVERY));
    return confidence > 0 && !faint;
  });
}

test('play that begins before the room was heard: the sound of the strikes does not pass for the room', () => {
  for (const before of [0.3, 0.5, 0.8]) {
    for (const apart of [1.6, 2, 3]) {
      const told = struckOn(listenIn(-62).sounds(before), 12, apart);
      assert.deepEqual(told, told.map(() => true), `${before} s after listening began, ${apart} s apart`);
    }
  }
  // A machine that was there before the first strike is no piano, though that one was answered.
  const machine = listenIn(-36).sounds(0.4);
  assert.equal(struckOn(machine, 1, 1.6)[0], true, 'nothing is known of the room yet');
  assert.equal(marks(machine.sounds(1.5).unclear(-24)).faint, true);
});

test('nor after a word between two strikes, or one that got no answer', () => {
  for (const apart of [1.6, 2, 3]) {
    const world = listenIn(-62).sounds(3);
    assert.deepEqual(struckOn(world, 1, apart), [true]);
    world.begins(-24);
    world.sounds(apart - 0.38, -40);
    const told = struckOn(world, 8, apart);
    assert.deepEqual(told.slice(-3), [true, true, true], `one without an answer, ${apart} s apart: ${told}`);
    const talked = listenIn(-62).sounds(3);
    struckOn(talked, 1, apart);
    talked.begins(-33);
    talked.sounds(0.4, -35).sounds(0.6);
    assert.deepEqual(struckOn(talked, 8, apart).slice(-3), [true, true, true], `a word, ${apart} s apart`);
  }
});

test('at once after a strike of something else nobody has found the step: that is other music', () => {
  const OTHER = { confidence: 0.4, faint: true, drowned: false };
  // Nothing has been confirmed yet. Something is struck in a quiet room, and so many seconds later what is weighed.
  const next = (seconds, answer) => {
    const world = listenIn(-60).sounds(3);
    const onsetTime = world.begins(-28);
    world.says({ type: 'unclear', id: 7, time: world.time, onsetTime, notes: [60], ...answer });
    return marks(world.sounds(seconds - 0.38, -40).unclear(-28));
  };
  assert.deepEqual(next(0.98, { type: 'wrong', notes: [61] }), OTHER);
  assert.deepEqual(next(1.06, { type: 'wrong', notes: [61] }), CLEAR, 'somebody who looks for the keys');
  assert.deepEqual(next(0.98, { confidence: 0.09 }), OTHER, 'hardly the step, says the detector');
  assert.deepEqual(next(0.98, { confidence: 0.1 }), CLEAR, 'perhaps the step');
  assert.deepEqual(next(0.98, { type: 'progress', onsetTime: undefined, have: [60], missing: [64] }), CLEAR, 'some of its keys');
  // A player whose loudness is known may be the one who puts a slip right.
  const known = playing();
  const slip = known.begins(-28);
  known.says({ type: 'wrong', id: 7, time: known.time, onsetTime: slip, notes: [61] });
  assert.deepEqual(marks(known.sounds(0.6, -40).unclear(-28)), { confidence: 0.4, faint: true, drowned: false });
  // Where nothing else was struck, that is so from the first second on.
  assert.deepEqual(marks(listenIn(-60).sounds(0.3).strikes(-28).sounds(0.3, -40).unclear(-28)), CLEAR);
});

// The keys of the step 54 57 76 80 as the source names them after a strike, the strongest first; the high ones are only partials.
const CHORD = [54, 57, 76, 80];
const named = (midis) => midis.map((midi, i) => ({ midi, strength: 1 - 0.3 * i }));
// Strikes at that step after some that were confirmed at others: each [its level, the keys it is heard of]. Says which were tries.
function strikesAt(world, strikes, { apart = 1.6, id = 8, rest = -46 } = {}) {
  return strikes.map(([level, midis], i) => {
    const onsetTime = world.begins(level, named(midis));
    const told = world.says({ type: 'unclear', id, time: world.time, onsetTime, notes: [], confidence: 0.4 }, CHORD);
    if (i < strikes.length - 1) world.sounds(apart - 0.38, rest);
    return told.confidence !== 0;
  });
}
const player = () => listenIn(-60).sounds(3).confirms(-28, 5).sounds(2);

test('whoever looks for the keys of a chord one by one does not try it again and again', () => {
  // After the chord each strike is of another key, and each of two in a row hardly sounds at the other.
  const search = [[-28, [57, 54, 76]], [-31, [54, 66]], [-32, [57, 85]], [-33, [76, 88]]];
  assert.deepEqual(strikesAt(player(), search), [true, true, false, false]);
  // One hand, or a chord of which one key is never heard: the same keys each time, though not the same is the strongest,
  assert.deepEqual(strikesAt(player(), [[-28, [57, 54]], [-30, [54, 57, 76]], [-31, [76, 57]], [-29, [57, 76]]]), [true, true, true, true]);
  // and now and then only one of them is named.
  assert.deepEqual(strikesAt(player(), [[-28, [57]], [-29, [54, 57]], [-29, [54]], [-29, [57, 54]]]), [true, true, true, true]);
  // What the source names beside the keys of the step says nothing, and nothing is said where it names none of them.
  const others = [[-28, [66, 57]], [-29, [68, 57]], [-29, [66]], [-29, []], [-29, [57]]];
  assert.deepEqual(strikesAt(player(), others), [true, true, true, true, true]);
  // The strongest is what sounds strongest all in all, be another key louder for a moment.
  const mostly = (...readings) => {
    const world = player();
    strikesAt(world, [[-28, [57, 54]]]);
    const onsetTime = world.sounds(1.2, -46).begins(-29, ...readings.map(named));
    return world.says({ type: 'unclear', id: 8, time: world.time, onsetTime, notes: [], confidence: 0.4 }, CHORD).confidence !== 0;
  };
  assert.deepEqual([mostly([54], [76], [76], [76], [76]), mostly([76], [76], [76], [76], [54])], [false, false]);
  assert.deepEqual([mostly([76], [54], [54], [54], [54]), mostly([54], [54], [54], [54], [76])], [true, true]);
  // The whole chord is no key of a search: the one before it sounds in it.
  assert.deepEqual(strikesAt(player(), [[-30, [54]], [-30, [57]], [-29, [54, 76, 57]], [-24, [76, 57]]]), [true, false, true, true]);
});

test('a key hardly sounds with less than three tenths of the strength of the strongest', () => {
  const second = (first, then) => {
    const world = player();
    const strengths = (list) => Object.entries(list).map(([midi, strength]) => ({ midi: Number(midi), strength }));
    const strike = (keys) => {
      const onsetTime = world.begins(-28, strengths(keys));
      return world.says({ type: 'unclear', id: 8, time: world.time, onsetTime, notes: [], confidence: 0.4 }, CHORD).confidence !== 0;
    };
    strike(first);
    world.sounds(1.2, -46);
    return strike(then);
  };
  assert.equal(second({ 57: 0.8, 54: 0.23 }, { 54: 0.6, 57: 0.17 }), false);
  assert.equal(second({ 57: 0.8, 54: 0.25 }, { 54: 0.6, 57: 0.17 }), true);
  assert.equal(second({ 57: 0.8, 54: 0.23 }, { 54: 0.6, 57: 0.19 }), true);
});

test('one key is far softer than the chord was: that is no try either', () => {
  const chord = [57, 54, 76];
  assert.deepEqual(strikesAt(player(), [[-24, chord], [-32.9, [57]], [-33.1, [57]], [-24, chord]]), [true, true, false, true], '9 dB');
  // It is held against each of the strikes before it.
  assert.deepEqual(strikesAt(player(), [[-24, chord], [-30, [57]], [-34, [57]]]), [true, true, false]);
  // A wrong key with the others is a chord as well.
  const slip = player();
  const onsetTime = slip.begins(-24, named([57, 54, 75]));
  slip.says({ type: 'wrong', id: 8, time: slip.time, onsetTime, notes: [75] }, CHORD);
  assert.deepEqual(strikesAt(slip.sounds(1.2, -46), [[-34, [57]]]), [false]);
  // And one key that is wrong is wrong, however soft.
  const wrong = { type: 'wrong', id: 8, onsetTime: slip.sounds(1.2, -46).begins(-34, named([75])), time: slip.time, notes: [75] };
  assert.equal(slip.says(wrong, CHORD), wrong);
});

test('a search is over after six strikes, after a pause, or when the step is asked for once more: nobody is kept at one', () => {
  const [a, b] = [[-30, [54]], [-30, [76]]];
  assert.deepEqual(strikesAt(player(), [a, b, a, b, a, b, a, b, a]), [true, false, false, false, false, false, true, true, true]);
  assert.deepEqual(strikesAt(player(), [[-24, [57]], [-34, [57]], [-34, [57]]], { apart: 8.6 }), [true, true, true]);
  assert.deepEqual(strikesAt(player(), [[-24, [57]], [-34, [57]], [-34, [57]]], { apart: 8.3 }), [true, false, false]);
  const world = player();
  assert.deepEqual(strikesAt(world, [[-24, [57]]]), [true]);
  world.sounds(1.2, -46).loudness.afresh();
  assert.deepEqual(strikesAt(world, [[-34, [76]], [-34, [76]]]), [true, true]);
  // At another step nothing is held against what was struck at this one.
  assert.deepEqual(strikesAt(world.sounds(1.2, -46), [[-34, [54]]], { id: 9 }), [true]);
});

test('where the room is loud the strongest key may be of the room: only what stands out of it is looked at', () => {
  const strongest = (first, second) => {
    const world = listenIn(-36).sounds(4).confirms(-28, 5).sounds(9);
    return strikesAt(world, [[-28, [54]], [first, [76]], [second, [54]]], { rest: -36 });
  };
  assert.deepEqual(strongest(-29, -29), [true, true, true]);
  assert.deepEqual(strongest(-25.9, -29), [true, false, true], '10.1 dB above the moment before');
});

test('a rise of 15 dB into the sound of a strike is one too, and vouches for no other', () => {
  // With the pedal down the room is as loud as the piano for a while, and quieter before the next strike. Somebody talks as well.
  const words = (world, seconds) => {
    for (let left = seconds; left > 0; left -= 2) {
      world.begins(-36);
      world.sounds(1.2, -36).sounds(0.43, -52);
    }
    return world;
  };
  const world = words(listenIn(-60).sounds(3).strikes(-28), 6);
  assert.deepEqual(marks(world.unclear(-37)), CLEAR, '15 dB above the moment before, and as loud as the words');
  assert.deepEqual(marks(words(world, 4).unclear(-37)), { confidence: 0, faint: false, drowned: false }, '11 s after the strike');
});

test('a source that does not say when the strike was made is taken to be 0.2 to 0.3 s late', () => {
  const quiet = listenIn(-60).sounds(4);
  quiet.begins(-38);
  const some = { type: 'progress', id: 7, time: quiet.time, have: [60], missing: [64] };
  assert.equal(quiet.says(some), some);
  const loud = listenIn(-36).sounds(4).confirms(-30, 5).sounds(9);
  loud.begins(-31);
  const weighed = loud.says({ ...some, time: loud.time });
  assert.deepEqual(weighed, { ...some, time: loud.time, faint: true, drowned: true });
  // 0.2 s before it is told this one has been there for a while: it was 0.3 s before that it rose 11 dB.
  const time = loud.sounds(9).begins(-25) + 0.3;
  assert.deepEqual(loud.says({ ...some, time }), { ...some, time, faint: true, drowned: false });
  // Talk at the other end of the room: no strike, and the source's silence about its chance is filled in.
  const far = listenIn(-42).sounds(4).confirms(-28, 5).sounds(9);
  far.begins(-37);
  assert.deepEqual(far.says({ ...some, time: far.time }), { ...some, time: far.time, confidence: 0 });
});

test('how loud the player strikes is what the last twelve confirmed strikes say', () => {
  const world = listenIn(-46).sounds(4).confirms(-28, 12).sounds(9);
  assert.equal(world.unclear(-37).confidence, 0);
  // The player goes on more softly. Three in four of the last twelve are soft then, and the bar has come down with them.
  world.sounds(1).confirms(-36, 9).sounds(9);
  assert.equal(world.unclear(-37).confidence, 0, 'a quarter of them was loud');
  world.sounds(1).confirms(-36, 1).sounds(9);
  assert.deepEqual(marks(world.unclear(-37)), { confidence: 0.4, faint: true, drowned: true });
});

test('nothing is said of an answer nothing is known of', () => {
  const event = { type: 'unclear', id: 7, time: 3.3, onsetTime: 3, notes: [60] };
  const loudness = createLoudness();
  assert.equal(loudness.weigh(event), event, 'a source without levels');
  loudness.answer({ type: 'match', id: 6, time: 2.2, onsetTime: 2 });
  loudness.answer({ type: 'progress', id: 7, have: [60], missing: [64] }); // of a MIDI keyboard: it gives no time at all
  assert.equal(loudness.weigh(event), event);
  const early = listenIn(-36).sounds(0.5);
  assert.deepEqual(marks(early.unclear(-34)), CLEAR, 'half a second is no room');
  const without = { type: 'progress', id: 7, have: [60], missing: [64] };
  assert.equal(early.sounds(4).says(without), without, 'a source that says no time');
  for (const [time, level] of [[NaN, -20], [30, null], [undefined, undefined]]) early.loudness.hear(time, level);
  assert.equal(early.unclear(-34).drowned, true, 'what is no reading changes nothing');
});

test('another input, or a clock that starts anew: what was heard before is forgotten', () => {
  const world = listenIn(-42).sounds(4).confirms(-28, 5);
  world.loudness.reset();
  assert.deepEqual(marks(world.unclear(-37)), CLEAR, 'nothing is known of the room');
  assert.equal(world.sounds(4).unclear(-38.5).confidence, 0, 'nor of the player');
  // The same input, whose clock begins again: the player is as loud as he was, but none of these strikes was a moment ago.
  const { loudness } = listenIn(-42).sounds(4).confirms(-28, 5);
  assert.deepEqual(marks(listenIn(-42, loudness).sounds(4.5).unclear(-37)), { confidence: 0, faint: false, drowned: false });
  const pause = listenIn(-38, loudness).sounds(3).sounds(0.5, -50); // of a machine, and not a piano that dies away
  assert.deepEqual(marks(pause.unclear(-28)), { confidence: 0.4, faint: true, drowned: false });
  // Nor does an answer of then explain what is said at the same time now.
  for (const again of [() => {}, (one) => one.reset()]) {
    const before = listenIn(-60).sounds(5).strikes(-28);
    again(before.loudness);
    const now = listenIn(-60, before.loudness).sounds(3).strikes(-28).sounds(1.6, -40);
    now.begins(-30);
    assert.equal(now.sounds(0.9, -40).unclear(-28).faint, true);
  }
});
