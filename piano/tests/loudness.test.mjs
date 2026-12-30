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
  const hear = (level) => {
    n += 1;
    loudness.hear(n * EVERY, level);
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
    begins(level) {
      const at = n * EVERY + 0.01;
      for (const down of [4, 0, 1, 2, 3]) hear(Math.max(still, level - down));
      return at;
    },
    // What the detector answers to that, as the page hands it on.
    says(event) {
      loudness.answer(event);
      return loudness.weigh(event);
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
  for (const level of [-28, -36, -44]) assert.deepEqual(marks(world.sounds(3).unclear(level)), CLEAR, `a strike of ${level} dBFS`);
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

test('before a strike was confirmed nobody knows whether there is a player: only what stands far out was a strike', () => {
  const world = listenIn(-42).sounds(4);
  assert.deepEqual(marks(world.unclear(-37)), { confidence: 0, faint: false, drowned: true }, 'and the room may be the reason');
  assert.deepEqual(marks(world.sounds(3).unclear(-30)), { confidence: 0, faint: false, drowned: false });
  assert.deepEqual(marks(world.sounds(9).unclear(-26.9)), CLEAR);
  // From the first one on it is known.
  world.sounds(1).confirms(-30).sounds(9);
  assert.deepEqual(marks(world.unclear(-35)), { confidence: 0.4, faint: true, drowned: true });
});

test('a confirmed strike that hardly rose was likely talk, and says nothing of a player', () => {
  const NOT_KNOWN = { confidence: 0, faint: false, drowned: true };
  const world = listenIn(-42).sounds(4).confirms(-38.1, 5).sounds(9);
  assert.deepEqual(marks(world.unclear(-37)), NOT_KNOWN, 'five that rose 3.9 dB');
  assert.deepEqual(marks(world.sounds(1).confirms(-38).sounds(9).unclear(-37)), { confidence: 0.4, faint: true, drowned: true });
  // Nor is what follows it the ringing of a piano.
  const ringing = listenIn(-42).sounds(4).confirms(-38.1).sounds(3, -40).sounds(3);
  assert.deepEqual(marks(ringing.unclear(-26)), { confidence: 0, faint: false, drowned: false });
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
  // After 8 s it is not the piano that is heard, but something else that is as loud.
  assert.deepEqual(marks(world.sounds(6.5, -38).unclear(-28)), { confidence: 0, faint: false, drowned: false });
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
  assert.deepEqual(marks(world.sounds(4).unclear(-29)), { confidence: 0, faint: false, drowned: false }, 'nor of the player');
  // The same input, whose clock begins again: the player is as loud as he was, but none of these strikes was a moment ago.
  const { loudness } = listenIn(-42).sounds(4).confirms(-28, 5);
  assert.deepEqual(marks(listenIn(-42, loudness).sounds(4.5).unclear(-37)), { confidence: 0, faint: false, drowned: false });
  // Nor does an answer of then explain what is said at the same time now.
  for (const again of [() => {}, (one) => one.reset()]) {
    const before = listenIn(-60).sounds(5).strikes(-28);
    again(before.loudness);
    const now = listenIn(-60, before.loudness).sounds(3).strikes(-28).sounds(1.6, -40);
    now.begins(-30);
    assert.equal(now.sounds(0.9, -40).unclear(-28).faint, true);
  }
});
