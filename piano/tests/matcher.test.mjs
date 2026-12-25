// Tests for the exact note-event matcher: the target and event protocol, and the awkward
// sequences a real player produces.
// Run: node --test piano/tests/matcher.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNoteMatcher } from '../matcher.js';

const C4 = 60;
const D4 = 62;
const E4 = 64;
const F4 = 65;
const G4 = 67;
const C_MAJOR = [C4, E4, G4];

// ------------------------------------------------------------- helpers

// A target as the protocol has it; what is given of `also` and `timed`, which may be left out.
const target = (id, notes, { held = [], then = [], ...more } = {}) => ({ id, notes, held, then, ...more });
const match = (id, time) => ({ type: 'match', id, time, onsetTime: time, confidence: 1 });
// A match for a step of the queue the player has moved on to, with the ids of the targets passed over.
const movedOnTo = (id, time, skipped) => ({ ...match(id, time), skipped });
const wrong = (id, time, key) => ({ type: 'wrong', id, time, onsetTime: time, notes: [key] });
// A key that is not what the target waits for, and may be the player going on with the song.
const goesOn = (id, time, key) => ({ ...wrong(id, time, key), counted: false });
const progress = (id, have, missing) => ({ type: 'progress', id, have, missing });
const types = (events) => events.map((e) => e.type);

// A matcher already waiting for a target.
function waitingFor(t, options) {
  const matcher = createNoteMatcher(options);
  matcher.setTarget(t);
  return matcher;
}

// Strikes the keys in order, `gap` seconds apart from `time`, and returns all the events.
function strike(matcher, keys, time, gap = 0.01) {
  return keys.flatMap((key, i) => matcher.noteOn(key, time + i * gap));
}

function release(matcher, keys, time) {
  return keys.flatMap((key) => matcher.noteOff(key, time));
}

// Strikes one key and lets it go again `length` seconds later.
function tap(matcher, key, time, length = 0.05) {
  return [...matcher.noteOn(key, time), ...matcher.noteOff(key, time + length)];
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------- single keys and the events

test('a single key matches at its strike, with the event the protocol describes', () => {
  const matcher = waitingFor(target(7, [C4]));
  assert.deepEqual(matcher.noteOn(C4, 12.5), [{ type: 'match', id: 7, time: 12.5, onsetTime: 12.5, confidence: 1 }]);
  assert.deepEqual(matcher.noteOff(C4, 12.9), [], 'letting go of a matched key says nothing');
});

test('with no target nothing is reported', () => {
  const matcher = createNoteMatcher();
  assert.deepEqual(tap(matcher, C4, 1), []);
  assert.deepEqual(strike(matcher, C_MAJOR, 2), []);
  assert.deepEqual(release(matcher, C_MAJOR, 2.5), []);
});

test('a struck key that is not in the target is wrong, and names the key', () => {
  const matcher = waitingFor(target(3, [C4]));
  assert.deepEqual(matcher.noteOn(D4, 1), [wrong(3, 1, D4)]);
  assert.deepEqual(matcher.noteOff(D4, 1.2), []);
  assert.deepEqual(matcher.noteOn(C4 + 12, 2), [wrong(3, 2, C4 + 12)], 'an octave away is another key unless octaves are tolerated');
  assert.deepEqual(matcher.noteOn(C4, 3), [match(3, 3)], 'and the target is still there to be struck');
});

test('striking a key that is expected to be ringing is neither wrong nor progress', () => {
  const matcher = waitingFor(target(1, [E4, G4], { held: [C4 - 12, C4] }));
  assert.deepEqual(matcher.noteOn(C4, 1), []);
  assert.deepEqual(matcher.noteOn(C4 - 12, 1.01), []);
  assert.deepEqual(matcher.noteOn(E4, 1.02), [progress(1, [E4], [G4])]);
  assert.deepEqual(matcher.noteOn(G4, 1.03), [match(1, 1.03)], 'the held keys are never required');
});

// ------------------------------------------------------------- chords

test('a chord struck together matches at its last key, with progress on the way', () => {
  const matcher = waitingFor(target(0, C_MAJOR));
  assert.deepEqual(matcher.noteOn(E4, 5.0), [progress(0, [E4], [C4, G4])]);
  assert.deepEqual(matcher.noteOn(C4, 5.004), [progress(0, [C4, E4], [G4])]);
  assert.deepEqual(matcher.noteOn(G4, 5.012), [match(0, 5.012)]);
});

test('a chord built one key at a time while holding matches, however slowly', () => {
  const matcher = waitingFor(target(0, C_MAJOR));
  assert.deepEqual(matcher.noteOn(C4, 0), [progress(0, [C4], [E4, G4])]);
  assert.deepEqual(matcher.noteOn(E4, 3), [progress(0, [C4, E4], [G4])]);
  assert.deepEqual(matcher.noteOn(G4, 9), [match(0, 9)]);
});

test('a chord is found key by key, with one finger and in any time: a key once struck counts until the step is done', () => {
  const matcher = waitingFor(target(0, C_MAJOR, { then: [target(1, C_MAJOR)] }));
  assert.deepEqual(tap(matcher, G4, 1), [progress(0, [G4], [C4, E4])], 'let go again, it says nothing more');
  assert.deepEqual(tap(matcher, D4, 9), [wrong(0, 9, D4)], 'a slip on the way undoes nothing');
  assert.deepEqual(tap(matcher, C4, 20, 3), [progress(0, [C4, G4], [E4])]);
  assert.deepEqual(tap(matcher, C4, 40), [], 'nor does striking a key of it once more');
  assert.deepEqual(matcher.noteOn(E4, 300), [match(0, 300)]);
  matcher.noteOff(E4, 300.1);
  // and the next step wants strikes of its own, whatever it asks for
  assert.deepEqual(tap(matcher, E4, 302), [progress(1, [E4], [C4, G4])]);
  assert.deepEqual([...tap(matcher, C4, 304), ...matcher.noteOn(G4, 306)], [progress(1, [C4, E4], [G4]), match(1, 306)]);
});

test('timed: a chord tapped staccato matches when the taps fall within the window', () => {
  const matcher = waitingFor(target(0, C_MAJOR, { timed: true }));
  assert.deepEqual(tap(matcher, C4, 1.0), [progress(0, [C4], [E4, G4])]);
  assert.deepEqual(tap(matcher, E4, 1.15), [progress(0, [C4, E4], [G4])]);
  // nothing is down any more, yet all three were struck within 0.4 s
  assert.deepEqual(matcher.noteOn(G4, 1.4), [match(0, 1.4)]);
});

test('timed: staccato taps spread wider than the window do not add up', () => {
  const matcher = waitingFor(target(0, C_MAJOR, { timed: true }));
  assert.deepEqual(tap(matcher, C4, 1.0), [progress(0, [C4], [E4, G4])]);
  assert.deepEqual(tap(matcher, E4, 1.3), [progress(0, [C4, E4], [G4])]);
  // 0.6 s after the C: it no longer counts, and the progress says which key has gone
  assert.deepEqual(tap(matcher, G4, 1.6), [progress(0, [E4, G4], [C4])]);
  assert.deepEqual(tap(matcher, C4, 2.5), [progress(0, [C4], [E4, G4])], 'by now the E and the G have gone too');
  // a proper strike of all three still matches
  assert.deepEqual(types(strike(matcher, [E4, G4, C4], 4)), ['progress', 'progress', 'match']);
});

test('timed: the window is measured from strike to strike, not from release', () => {
  const late = waitingFor(target(0, [C4, E4], { timed: true }));
  late.noteOn(C4, 1.0);
  late.noteOff(C4, 1.39);
  assert.deepEqual(late.noteOn(E4, 1.41), [progress(0, [E4], [C4])], '0.41 s after the strike of the C, 0.02 s after its release');
  const inTime = waitingFor(target(0, [C4, E4], { timed: true }));
  inTime.noteOn(C4, 1.0);
  inTime.noteOff(C4, 1.01);
  assert.deepEqual(inTime.noteOn(E4, 1.39), [match(0, 1.39)], '0.39 s after the strike, long after the release');
});

test('timed: a strike that has stopped counting does not come back', () => {
  const matcher = waitingFor(target(0, C_MAJOR, { timed: true }));
  tap(matcher, C4, 1.0);
  // 0.402 s later the C has gone; the next key-down is stamped 4 ms earlier than that
  assert.deepEqual(matcher.noteOn(E4, 1.402), [progress(0, [E4], [C4, G4])]);
  assert.deepEqual(matcher.noteOn(G4, 1.398), [progress(0, [E4, G4], [C4])], 'not a match: the C stays gone');
});

test('timed: a key let go after the window stops counting at once; one let go sooner, when the window has passed', () => {
  const matcher = waitingFor(target(0, C_MAJOR, { timed: true }));
  matcher.noteOn(C4, 0);
  matcher.noteOn(E4, 0.1);
  assert.deepEqual(matcher.noteOff(C4, 1.0), [progress(0, [E4], [C4, G4])], 'held for a second, then gone');
  assert.deepEqual(matcher.noteOn(C4, 2.0), [progress(0, [C4, E4], [G4])]);
  assert.deepEqual(matcher.noteOff(C4, 2.1), [], 'a short tap goes on counting for the rest of the window');
  assert.deepEqual(matcher.noteOn(G4, 2.6), [progress(0, [E4, G4], [C4])], 'which has passed by the time the G lands');
});

test('a queue is timed as the target it stands behind is, and setTarget says which it is from then on', () => {
  const matcher = waitingFor(target(0, [D4], { timed: true, then: [target(1, [C4, E4]), target(2, [C4, E4], { timed: false })] }));
  matcher.noteOn(D4, 0);
  tap(matcher, C4, 1);
  assert.deepEqual(tap(matcher, E4, 1.5), [progress(1, [E4], [C4])], 'the first target of the queue');
  assert.deepEqual(tap(matcher, C4, 1.6), [match(1, 1.6)]);
  tap(matcher, C4, 2);
  assert.deepEqual(tap(matcher, E4, 2.5), [progress(2, [E4], [C4])], 'and the second, whatever it says of itself');
  matcher.setTarget(target(2, [C4, E4]));
  assert.deepEqual(matcher.noteOn(C4, 9), [match(2, 9)], 'from there on nothing hurries');
  // 1 or 'yes' are not true: a target is timed only when it says so.
  for (const timed of [1, 'yes', {}, null, undefined, false]) {
    matcher.setTarget(null);
    matcher.setTarget({ ...target(3, [C4, E4]), timed });
    tap(matcher, C4, 20);
    assert.deepEqual(matcher.noteOn(E4, 30), [match(3, 30)], `timed: ${String(timed)}`);
    matcher.noteOff(E4, 30.5);
  }
});

test('keys still held and keys just tapped add up to the chord', () => {
  const matcher = waitingFor(target(0, C_MAJOR));
  matcher.noteOn(C4, 0); // held throughout
  tap(matcher, E4, 5.0);
  assert.deepEqual(matcher.noteOn(G4, 5.2), [match(0, 5.2)]);
});

test('a wrong key before the chord is reported, and the chord still matches', () => {
  const matcher = waitingFor(target(4, C_MAJOR));
  assert.deepEqual(tap(matcher, F4, 1), [wrong(4, 1, F4)]);
  assert.deepEqual(types(strike(matcher, C_MAJOR, 2)), ['progress', 'progress', 'match']);
});

test('a wrong key in the middle of a chord does not undo the rest of it', () => {
  const matcher = waitingFor(target(4, C_MAJOR));
  assert.deepEqual(matcher.noteOn(C4, 1.0), [progress(4, [C4], [E4, G4])]);
  assert.deepEqual(matcher.noteOn(D4, 1.01), [wrong(4, 1.01, D4)]);
  assert.deepEqual(matcher.noteOn(E4, 1.02), [progress(4, [C4, E4], [G4])]);
  assert.deepEqual(matcher.noteOn(G4, 1.03), [match(4, 1.03)], 'with the wrong key still down');
});

test('striking a key of the chord again does not repeat the progress', () => {
  const matcher = waitingFor(target(0, C_MAJOR));
  assert.deepEqual(tap(matcher, C4, 1.0), [progress(0, [C4], [E4, G4])]);
  assert.deepEqual(tap(matcher, C4, 1.1), []);
  assert.deepEqual(matcher.noteOn(C4, 1.2), []);
});

// ------------------------------------------------------------- one strike, one target

test('the same chord twice in a row needs two strikes', () => {
  const matcher = waitingFor(target(10, C_MAJOR, { then: [target(11, C_MAJOR)] }));
  assert.deepEqual(types(strike(matcher, C_MAJOR, 1)), ['progress', 'progress', 'match']);
  // all three keys are still down and the next target asks for exactly them: not enough
  assert.deepEqual(release(matcher, C_MAJOR, 1.5), []);
  const second = strike(matcher, C_MAJOR, 2);
  assert.deepEqual(second, [progress(11, [C4], [E4, G4]), progress(11, [C4, E4], [G4]), match(11, 2.02)]);
});

test('keys held over from the target before do not count until struck again', () => {
  const matcher = waitingFor(target(10, C_MAJOR, { then: [target(11, C_MAJOR)] }));
  strike(matcher, C_MAJOR, 1);
  // only two fingers come up and go down again: the C never left its key
  release(matcher, [E4, G4], 1.5);
  assert.deepEqual(strike(matcher, [E4, G4], 2), [progress(11, [E4], [C4, G4]), progress(11, [E4, G4], [C4])]);
  assert.deepEqual(matcher.noteOff(C4, 2.1), [], 'letting the held-over key go changes nothing');
  assert.deepEqual(matcher.noteOn(C4, 2.2), [match(11, 2.2)]);
});

test('one strike satisfies one target, even when the next asks for the same key', () => {
  const matcher = waitingFor(target(0, [C4], { then: [target(1, [C4]), target(2, [C4])] }));
  assert.deepEqual(matcher.noteOn(C4, 1), [match(0, 1)]);
  assert.deepEqual(matcher.noteOff(C4, 1.1), []);
  assert.deepEqual(matcher.noteOn(C4, 1.2), [match(1, 1.2)]);
  assert.deepEqual(matcher.noteOff(C4, 1.3), []);
  assert.deepEqual(matcher.noteOn(C4, 1.4), [match(2, 1.4)]);
});

test('a key reported twice is one strike', () => {
  // a keyboard that shows up as two ports sends every key-down and key-up twice
  const matcher = waitingFor(target(0, [C4], { then: [target(1, [C4]), target(2, [C4])] }));
  assert.deepEqual(matcher.noteOn(C4, 1.0), [match(0, 1.0)]);
  assert.deepEqual(matcher.noteOn(C4, 1.002), [], 'the echo of the same key-down');
  assert.deepEqual(matcher.noteOff(C4, 1.2), []);
  assert.deepEqual(matcher.noteOff(C4, 1.202), []);
  assert.deepEqual(matcher.noteOn(C4, 1.3), [match(1, 1.3)]);
  assert.deepEqual(matcher.noteOn(C4, 1.298), [], 'even when the echo carries the earlier time');
});

test('a key struck again without a release in between is a new strike once it cannot be an echo', () => {
  // the release was lost (a cable pulled, a pointer that left the page)
  const matcher = waitingFor(target(0, [C4], { then: [target(1, [C4])] }));
  assert.deepEqual(matcher.noteOn(C4, 1.0), [match(0, 1.0)]);
  assert.deepEqual(matcher.noteOn(C4, 1.5), [match(1, 1.5)]);
});

test('keys of a chord that land after it is complete are the rest of that strike', () => {
  // four of the five keys at a first try; a moment later all five, the one that was missing landing first
  const chord = [53, 65, 69, 72, 77];
  const matcher = waitingFor(target(0, chord, { then: [target(1, [65, 70]), target(2, [72])] }));
  const firstTry = chord.slice(1).flatMap((key) => tap(matcher, key, 1, 0.03));
  assert.deepEqual(types(firstTry), ['progress', 'progress', 'progress', 'progress']);
  assert.deepEqual(matcher.noteOn(53, 1.2), [match(0, 1.2)], 'what was heard at the first try still counts');
  assert.deepEqual(strike(matcher, [77, 65, 72, 69], 1.203, 0.004), [], 'not wrong, and the F is not counted for the next target');
  release(matcher, chord, 1.4);
  assert.deepEqual(strike(matcher, [65, 70], 1.6), [progress(1, [65], [70]), match(1, 1.61)]);
  assert.deepEqual(matcher.noteOn(72, 1.9), [match(2, 1.9)]);
});

test('the rest of a strike is only what lands within 50 ms of the match, with a key of the match still down', () => {
  const chord = [C4, E4, G4];
  const queue = [target(1, [D4, G4])];
  // later than that, a key of the chord is a strike like any other, and counts for the next target
  const late = waitingFor(target(0, chord, { then: queue }));
  tap(late, E4, 1, 0.03);
  tap(late, G4, 1, 0.03);
  assert.deepEqual(late.noteOn(C4, 1.2), [match(0, 1.2)]);
  assert.deepEqual(late.noteOn(G4, 1.26), [progress(1, [G4], [D4])]);
  // with the matching key up again there is no strike left to belong to
  const lifted = waitingFor(target(0, chord, { then: queue }));
  tap(lifted, E4, 1, 0.03);
  tap(lifted, G4, 1, 0.03);
  assert.deepEqual(tap(lifted, C4, 1.2, 0.01), [match(0, 1.2)]);
  assert.deepEqual(lifted.noteOn(G4, 1.22), [progress(1, [G4], [D4])]);
  // and a key that was not asked for is wrong however close it lands
  const stray = waitingFor(target(0, chord, { then: queue }));
  strike(stray, chord, 1, 0.003);
  assert.deepEqual(stray.noteOn(F4, 1.008), [wrong(1, 1.008, F4)]);
  assert.deepEqual(stray.noteOn(D4, 1.01), [progress(1, [D4], [G4])], 'while the next target can be struck at once');
});

test('the rest of a strike may follow key by key, as long as one key of the chord is down', () => {
  const chord = [53, 65, 69, 72, 77];
  const matcher = waitingFor(target(0, chord, { then: [target(1, [70, 72])] }));
  for (const key of chord.slice(1)) tap(matcher, key, 1, 0.03);
  assert.deepEqual(matcher.noteOn(53, 1.2), [match(0, 1.2)]);
  assert.deepEqual(matcher.noteOn(77, 1.203), []);
  assert.deepEqual(matcher.noteOff(53, 1.206), [], 'the key that completed the chord is up again');
  assert.deepEqual(matcher.noteOn(65, 1.21), [], 'but the top key, which followed it, is down');
  assert.deepEqual(matcher.noteOff(77, 1.215), []);
  assert.deepEqual(matcher.noteOff(65, 1.22), []);
  assert.deepEqual(matcher.noteOn(72, 1.225), [progress(1, [72], [70])], 'with every key of the chord up, a strike stands for itself');
});

test('a key that was down when the match fell is a strike of its own once it is struck again, however soon', () => {
  // only a machine plays this fast, but it has let the key go in between: nothing is left over from the chord
  const matcher = waitingFor(target(0, [C4, E4], { then: [target(1, [E4]), target(2, [C4])] }));
  assert.deepEqual(strike(matcher, [C4, E4], 1, 0.004), [progress(0, [C4], [E4]), match(0, 1.004)]);
  assert.deepEqual(matcher.noteOff(E4, 1.02), []);
  assert.deepEqual(matcher.noteOn(E4, 1.04), [match(1, 1.04)], 'with the C still down, 36 ms after the match');
  assert.deepEqual(matcher.noteOff(C4, 1.05), []);
  assert.deepEqual(matcher.noteOn(C4, 1.07), [match(2, 1.07)], 'and the C in its turn, 30 ms after that one');
});

test('the 50 ms run from the time the match carries, whatever order the keys were reported in', () => {
  const matcher = waitingFor(target(0, C_MAJOR, { then: [target(1, [D4, E4])] }));
  tap(matcher, E4, 1, 0.03);
  tap(matcher, G4, 1, 0.03);
  // the second try: the G is reported first, the C that completes the chord is stamped 3 ms before it
  matcher.noteOn(G4, 1.203);
  assert.deepEqual(matcher.noteOn(C4, 1.2), [match(0, 1.203)]);
  assert.deepEqual(matcher.noteOn(E4, 1.252), [], '49 ms after the match');
  assert.deepEqual(matcher.noteOff(E4, 1.3), []);
  assert.deepEqual(matcher.noteOn(E4, 1.254), [progress(1, [E4], [D4])], '51 ms after it');
});

test('a key reported after the match but stamped more than 50 ms before it is no part of that strike', () => {
  const matcher = waitingFor(target(0, C_MAJOR, { then: [target(1, [D4, G4])] }));
  tap(matcher, E4, 1, 0.03);
  tap(matcher, G4, 1, 0.03);
  assert.deepEqual(matcher.noteOn(C4, 1.2), [match(0, 1.2)]);
  assert.deepEqual(matcher.noteOn(E4, 1.152), [], 'stamped 48 ms before the match: the rest of it');
  assert.deepEqual(matcher.noteOn(G4, 1.148), [progress(1, [G4], [D4])], 'stamped 52 ms before it');
});

test('the keys of a step struck once more within a second of it are no mistake', () => {
  for (const timed of [false, true]) {
    const matcher = waitingFor(target(0, [C4, E4], { timed, then: [target(1, [F4]), target(2, [E4])] }));
    strike(matcher, [C4, E4], 1);
    release(matcher, [C4, E4], 1.2);
    // the match fell at 1.01; the next step does not ask for these keys, and nothing is said of them
    assert.deepEqual(strike(matcher, [C4, E4], 1.5), []);
    release(matcher, [C4, E4], 1.7);
    assert.deepEqual(tap(matcher, D4, 1.8), [wrong(1, 1.8, D4)], 'another key is as wrong as ever');
    assert.deepEqual(tap(matcher, C4, 2.005), []);
    assert.deepEqual(tap(matcher, C4, 2.02), [wrong(1, 2.02, C4)], 'and so are they, a second after the step');
    // struck once more, a key the next step does ask for counts for it
    assert.deepEqual(matcher.noteOn(F4, 3), [match(1, 3)]);
    assert.deepEqual(matcher.noteOn(E4, 3.2), [match(2, 3.2)]);
  }
  // with octave tolerance they go by note name, as everything does
  const tolerant = waitingFor(target(0, [C4], { then: [target(1, [F4])] }), { octaveTolerant: true });
  tap(tolerant, C4, 1);
  assert.deepEqual(tap(tolerant, C4 + 12, 1.5), []);
  assert.deepEqual(tap(tolerant, C4 - 12, 2.5), [wrong(1, 2.5, C4 - 12)]);
  // nothing has been matched on a target the app has gone to by itself, nor since a reset
  const fresh = waitingFor(target(0, [C4]));
  assert.deepEqual(tap(fresh, D4, 0.1), [wrong(0, 0.1, D4)]);
  fresh.noteOn(C4, 1);
  fresh.reset();
  fresh.setTarget(target(1, [F4]));
  assert.deepEqual(fresh.noteOn(C4, 1.1), [wrong(1, 1.1, C4)]);
});

// ------------------------------------------------------------- the queue

test('a run of fast single notes goes through the queue with no setTarget in between', () => {
  const run = [60, 62, 64, 65, 67, 65, 64, 62, 60, 60, 60, 72, 71, 69, 67, 65];
  const [first, ...rest] = run.map((key, i) => target(100 + i, [key]));
  const matcher = waitingFor({ ...first, then: rest });
  const seen = [];
  let previous = null;
  run.forEach((key, i) => {
    const time = 3 + i * 0.03;
    // legato: each key comes up just after the next has gone down; a repeated key comes up first
    if (previous === key) seen.push(...matcher.noteOff(key, time - 0.005));
    seen.push(...matcher.noteOn(key, time));
    if (previous !== null && previous !== key) seen.push(...matcher.noteOff(previous, time + 0.005));
    previous = key;
  });
  assert.deepEqual(
    seen,
    run.map((key, i) => match(100 + i, 3 + i * 0.03))
  );
  // the queue has run out: nothing is current until the app says what comes next
  assert.deepEqual(matcher.noteOn(F4, 5), []);
  assert.deepEqual(matcher.noteOn(C4, 5.1), []);
});

test('each queued target brings its own keys and held keys', () => {
  const queue = [target(1, [E4, G4], { held: [C4] }), target(2, [D4])];
  const matcher = waitingFor(target(0, [C4], { then: queue }));
  assert.deepEqual(matcher.noteOn(C4, 1), [match(0, 1)]);
  assert.deepEqual(matcher.noteOff(C4, 1.1), []);
  assert.deepEqual(matcher.noteOn(C4, 1.2), [], 'now a held key: neither wrong nor progress');
  assert.deepEqual(matcher.noteOn(D4, 1.3), [goesOn(1, 1.3, D4)], 'the key of the target after next is not what is waited for');
  assert.deepEqual(matcher.noteOff(D4, 1.35), []);
  assert.deepEqual(strike(matcher, [E4, G4], 1.4), [progress(1, [E4], [G4]), match(1, 1.41)]);
  assert.deepEqual(matcher.noteOn(C4 + 1, 1.5), [wrong(2, 1.5, C4 + 1)], 'the held key list of the earlier target is gone');
  assert.deepEqual(matcher.noteOn(D4, 1.6), [match(2, 1.6)]);
});

test('a looped single step is matched once per strike', () => {
  // the app loops one step: the target and its whole queue carry the same id
  const step = (then) => target(5, [C4, E4], { then });
  const matcher = waitingFor(step([step([]), step([])]));
  assert.deepEqual(types(strike(matcher, [C4, E4], 1)), ['progress', 'match']);
  // the app answers the match by naming the step again: that is the target already current
  matcher.setTarget(step([step([])]));
  assert.deepEqual(release(matcher, [C4, E4], 1.2), []);
  assert.deepEqual(strike(matcher, [C4, E4], 1.5), [progress(5, [C4], [E4]), match(5, 1.51)]);
});

// ------------------------------------------------------------- moving on

// Eight steps that have no key in common, waited for one after the other from id 0.
const SCALE = [60, 62, 64, 65, 67, 69, 71, 72];
const inARow = (steps, options) => {
  const [first, ...then] = steps.map((notes, id) => target(id, [].concat(notes)));
  return { ...first, then, ...options };
};

test('a player who slips and plays on is followed after two steps in a row', () => {
  const matcher = waitingFor(inARow(SCALE));
  assert.deepEqual(tap(matcher, 61, 1), [wrong(0, 1, 61)], 'the slip');
  assert.deepEqual(tap(matcher, 62, 1.5), [goesOn(0, 1.5, 62)], 'the step after it: nothing is held against the player');
  assert.deepEqual(tap(matcher, 64, 2), [movedOnTo(2, 2, [0])], 'and the one after that: step 1 was struck, step 0 never was');
  assert.deepEqual(tap(matcher, 65, 2.5), [match(3, 2.5)], 'from there on all is as it was');
  // The strikes that led there count for nothing any more.
  assert.deepEqual(tap(matcher, 64, 9), [wrong(4, 9, 64)]);
  assert.deepEqual(tap(matcher, 67, 10), [match(4, 10)]);
});

test('the step after the current one may be tried, or struck again and again, and play stays', () => {
  const matcher = waitingFor(inARow([60, 62, 62, 64, 65]));
  for (const time of [1, 2, 3, 4]) assert.deepEqual(tap(matcher, 62, time), [goesOn(0, time, 62)], 'two steps ask for it: one key');
  assert.deepEqual(tap(matcher, 60, 5), [match(0, 5)], 'the step itself is what was waited for');
  // The strikes made before that step belong to it: the next two steps need strikes of their own.
  assert.deepEqual(tap(matcher, 62, 6), [match(1, 6)]);
  assert.deepEqual(tap(matcher, 64, 7), [goesOn(2, 7, 64)]);
  assert.deepEqual(tap(matcher, 65, 8), [movedOnTo(4, 8, [2])]);
});

test('two tries at the next step are not two steps, though the step after it asks for a part of its keys', () => {
  const matcher = waitingFor(inARow([60, [62, 65], 65, [62, 65], 64]));
  for (const time of [1, 2, 3]) {
    assert.deepEqual(strike(matcher, [62, 65], time), [goesOn(0, time, 62), goesOn(0, time + 0.01, 65)]);
    release(matcher, [62, 65], time + 0.2);
  }
  assert.deepEqual(matcher.noteOn(64, 4), [movedOnTo(4, 4, [0])], 'and one key more tells');
  // With octave tolerance two steps may ask for one note name.
  const tolerant = waitingFor(inARow([60, 62, 74, [50, 62], 65]), { octaveTolerant: true });
  for (const time of [1, 2, 3, 4]) assert.deepEqual(tap(tolerant, 62, time), [goesOn(0, time, 62)]);
  assert.deepEqual(tolerant.noteOn(65, 5), [movedOnTo(4, 5, [0])]);
});

test('further on in the queue it takes three steps in a row', () => {
  const matcher = waitingFor(inARow(SCALE));
  assert.deepEqual(tap(matcher, 64, 1), [wrong(0, 1, 64)], 'out of the blue, a step further on is a wrong key');
  assert.deepEqual(tap(matcher, 65, 1.5), [goesOn(0, 1.5, 65)]);
  assert.deepEqual(tap(matcher, 67, 2), [movedOnTo(4, 2, [0, 1])], 'the steps left out are the current one and those before the run');
  // The farthest there is: the last three of the queue.
  const far = waitingFor(inARow(SCALE));
  assert.deepEqual(strike(far, [69, 71], 1, 0.5), [wrong(0, 1, 69), goesOn(0, 1.5, 71)]);
  assert.deepEqual(far.noteOn(72, 2), [movedOnTo(7, 2, [0, 1, 2, 3, 4])]);
  assert.deepEqual(far.noteOn(60, 3), [], 'and nothing is left to wait for');
});

test('a run is broken by a key that belongs to none of its steps, and by one struck twice', () => {
  const slip = waitingFor(inARow(SCALE));
  strike(slip, [62, 61], 1, 0.5);
  assert.deepEqual(slip.noteOn(64, 2), [wrong(0, 2, 64)], 'the run would have to begin again');
  assert.deepEqual(slip.noteOn(65, 2.5), [goesOn(0, 2.5, 65)]);
  assert.deepEqual(slip.noteOn(67, 3), [movedOnTo(4, 3, [0, 1])]);
  const twice = waitingFor(inARow([60, [62, 64], 65, 67]));
  for (const [i, key] of [62, 64, 64].entries()) assert.deepEqual(tap(twice, key, 1 + i / 5), [goesOn(0, 1 + i / 5, key)]);
  assert.deepEqual(twice.noteOn(65, 1.6), [wrong(0, 1.6, 65)], 'the chord with a key too many is not the step');
});

test('the keys of a step of a run may come in any order, with those the step may be struck with in between', () => {
  const steps = [target(1, [62, 65], { held: [40], also: [45, 47] }), target(2, [64, 67, 71], { also: [48] }), target(3, [72])];
  const matcher = waitingFor(target(0, [60], { then: steps }));
  assert.deepEqual(strike(matcher, [65, 45, 62, 47], 1), [65, 45, 62, 47].map((key, i) => goesOn(0, 1 + i * 0.01, key)));
  assert.deepEqual(strike(matcher, [71, 48, 64], 2), [71, 48, 64].map((key, i) => goesOn(0, 2 + i * 0.01, key)));
  assert.deepEqual(matcher.noteOn(67, 2.03), [movedOnTo(2, 2.03, [0])]);
  assert.deepEqual(matcher.noteOn(72, 2.5), [match(3, 2.5)]);
  // Of the last step all keys are needed as well: two steps are two whole steps.
  const half = waitingFor(target(0, [60], { then: steps }));
  strike(half, [62, 65, 64, 67], 1);
  assert.deepEqual(half.noteOn(72, 2), [wrong(0, 2, 72)]);
});

test('steps whose keys all belong to the current one say nothing of a player who has moved on', () => {
  // A chord built slowly, whose keys are the next steps: whoever builds it from the top is not carried off.
  const matcher = waitingFor(inARow([[60, 64, 67], 67, 64, 62]));
  assert.deepEqual(tap(matcher, 67, 1), [progress(0, [67], [60, 64])]);
  assert.deepEqual(tap(matcher, 64, 2), [progress(0, [64, 67], [60])]);
  assert.deepEqual(tap(matcher, 60, 3), [match(0, 3)]);
  // They are part of the run all the same: with two others behind them it is long enough.
  const run = waitingFor(inARow([[60, 64, 67], 67, 64, 62, 65]));
  strike(run, [67, 64], 1, 0.5);
  assert.deepEqual(run.noteOn(62, 2), [goesOn(0, 2, 62)]);
  assert.deepEqual(run.noteOn(65, 2.5), [movedOnTo(4, 2.5, [0])]);
  // So it is with the keys of the other hand and those that are ringing.
  const both = waitingFor(target(0, [60], { held: [50], also: [52], then: [target(1, [50]), target(2, [52]), target(3, [54])] }));
  assert.deepEqual(strike(both, [50, 52], 1, 0.5), []);
  assert.deepEqual(both.noteOn(54, 2), [goesOn(0, 2, 54)]);
});

test('a strike that completes the current target matches that, whatever else it would fit', () => {
  const matcher = waitingFor(inARow([[60, 64], 62, 64]));
  assert.deepEqual(tap(matcher, 60, 1), [progress(0, [60], [64])]);
  assert.deepEqual(tap(matcher, 62, 1.5), [goesOn(0, 1.5, 62)]);
  assert.deepEqual(tap(matcher, 64, 2), [match(0, 2)]);
  assert.deepEqual(tap(matcher, 62, 2.5), [match(1, 2.5)]);
});

// Four steps, one more, and the four again, as so often in a song; the first four have been played.
const AGAIN = [60, 62, 64, 65, 67, 60, 62, 64, 65];
const atTheFifth = () => {
  const matcher = waitingFor(inARow(AGAIN));
  assert.deepEqual(types(strike(matcher, AGAIN.slice(0, 4), 1, 0.5)), Array(4).fill('match'));
  return matcher;
};

test('a passage played again carries nobody ahead, and its keys are no mistakes', () => {
  const matcher = atTheFifth();
  assert.deepEqual(tap(matcher, 60, 5), [goesOn(4, 5, 60)], 'one key says nothing yet');
  for (const [i, key] of [62, 64, 65].entries()) assert.deepEqual(tap(matcher, key, 5.5 + i / 2), [], 'the next ones do');
  assert.deepEqual(tap(matcher, 67, 7), [match(4, 7)], 'and lead to the step waited for');
  // Keys that do not go on from there are what they always were.
  const astray = atTheFifth();
  assert.deepEqual([60, 64, 62].flatMap((key, i) => tap(astray, key, 5 + i)), [goesOn(4, 5, 60), wrong(4, 6, 64), wrong(4, 7, 62)]);
  // Chords, key by key and in any order.
  const chords = waitingFor(inARow([[60, 64], [62, 65, 69], 71]));
  strike(chords, [60, 64], 1);
  strike(chords, [62, 65, 69], 2);
  assert.deepEqual(strike(chords, [64, 60], 5), [wrong(2, 5, 64), wrong(2, 5 + 0.01, 60)]);
  assert.deepEqual(strike(chords, [69, 62, 65], 6), []);
});

test('a passage played again is one that led to the step waited for', () => {
  const steps = inARow(AGAIN);
  const fifth = { ...steps.then[3], then: steps.then.slice(4) };
  const change = {
    'told once more what it is waiting for': (matcher) => matcher.setTarget(fifth),
    'another place': (matcher) => {
      matcher.setTarget(target(20, [59]));
      matcher.setTarget(fifth);
    },
    'a pause': (matcher) => {
      matcher.setTarget(null);
      matcher.setTarget(fifth);
    },
    'a reset': (matcher) => matcher.reset(),
  };
  const carriedOff = Object.entries(change).filter(([, act]) => {
    const matcher = atTheFifth();
    act(matcher);
    return types(strike(matcher, [60, 62], 5, 0.5)).includes('match');
  });
  assert.deepEqual(carriedOff.map(([what]) => what), ['another place', 'a pause', 'a reset']);
  // A step that the player says was played is one of them, though nothing confirmed it.
  const passed = waitingFor(steps);
  strike(passed, AGAIN.slice(0, 3), 1, 0.5);
  passed.setTarget(fifth);
  assert.deepEqual(types(strike(passed, [60, 62, 64, 65], 5, 0.5)), ['wrong']);
  // Round a loop the steps gone by are coming again: who begins it anew is followed to its start.
  const round = AGAIN.slice(0, 5).map((key, id) => target(id, [key]));
  const loop = waitingFor({ ...round[0], then: [...round.slice(1), ...round, ...round] });
  strike(loop, AGAIN.slice(0, 4), 1, 0.5);
  assert.deepEqual(tap(loop, 60, 5), [goesOn(4, 5, 60)]);
  assert.deepEqual(tap(loop, 62, 5.5), [movedOnTo(1, 5.5, [4])]);
});

test('a passage further back than sixteen steps is not remembered', () => {
  // The last two of the steps gone by are remembered in any case, the first two only while they are among the last sixteen.
  const between = (count) => Array.from({ length: count }, (_, i) => 80 + i);
  for (const [count, said] of [[14, ['wrong']], [15, ['wrong', 'wrong']]]) {
    const played = [60, 62, ...between(count)];
    const matcher = waitingFor(inARow([...played, 71]));
    strike(matcher, played, 1, 0.5);
    assert.deepEqual(types(strike(matcher, [60, 62], 30, 0.5)), said, `${count + 2} steps on`);
  }
});

test('timed: the clock moves play on, and nobody who has moved on is followed', () => {
  const matcher = waitingFor(inARow(SCALE, { timed: true }));
  for (const [i, key] of SCALE.slice(1).entries()) assert.deepEqual(tap(matcher, key, 1 + i / 2), [wrong(0, 1 + i / 2, key)]);
  assert.deepEqual(tap(matcher, 60, 9), [match(0, 9)]);
});

test('with octave tolerance a run goes by note name', () => {
  const matcher = waitingFor(inARow([[48, 60], [50, 62], [52, 64], 64, 65]), { octaveTolerant: true });
  assert.deepEqual(tap(matcher, 74, 1), [goesOn(0, 1, 74)], 'one D stands for both');
  assert.deepEqual(matcher.noteOn(76, 1.5), [movedOnTo(2, 1.5, [0])]);
  assert.deepEqual(matcher.noteOn(64, 1.52), [], 'the octave of the note just matched is the same strike, and none of the next step');
  assert.deepEqual(matcher.noteOn(76, 2), [match(3, 2)]);
  assert.deepEqual(matcher.noteOn(77, 2.5), [match(4, 2.5)]);
});

test('what was struck before the target was set, changed or forgotten says nothing of a player who has moved on', () => {
  const steps = inARow(SCALE);
  const [next, ...rest] = steps.then;
  const between = {
    'another target': (matcher) => matcher.setTarget({ ...next, id: 9, notes: [59], then: rest }),
    'a pause': (matcher) => {
      matcher.setTarget(null);
      matcher.setTarget(steps);
    },
    'a reset': (matcher) => matcher.reset(),
    'a change of options': (matcher) => matcher.setOptions({ octaveTolerant: true }),
  };
  for (const [what, change] of Object.entries(between)) {
    const matcher = waitingFor(steps);
    tap(matcher, 62, 1);
    change(matcher);
    assert.equal(types(tap(matcher, 64, 1.5)).join(), 'wrong', what);
  }
  // The same step told again, with the queue it has now, is no change.
  const matcher = waitingFor({ ...steps, then: [] });
  assert.deepEqual(tap(matcher, 62, 1), [wrong(0, 1, 62)]);
  matcher.setTarget(steps);
  assert.deepEqual(tap(matcher, 64, 1.5), [movedOnTo(2, 1.5, [0])]);
});

// ------------------------------------------------------------- setTarget

test('setTarget with the id of the current target keeps what was struck and refreshes the queue', () => {
  const matcher = waitingFor(target(0, C_MAJOR));
  strike(matcher, [C4, E4], 1);
  matcher.setTarget(target(0, C_MAJOR, { then: [target(1, [D4])] }));
  assert.deepEqual(matcher.noteOn(G4, 1.05), [match(0, 1.05)], 'the C and the E still count');
  assert.deepEqual(matcher.noteOn(D4, 1.2), [match(1, 1.2)], 'and the new queue is in force');
});

test('answering a match with the target the matcher is already on loses nothing', () => {
  const matcher = waitingFor(target(0, [C4], { then: [target(1, [D4, F4])] }));
  assert.deepEqual(matcher.noteOn(C4, 1), [match(0, 1)]);
  // the player is already into the next chord when the app answers
  assert.deepEqual(matcher.noteOn(D4, 1.1), [progress(1, [D4], [F4])]);
  matcher.setTarget(target(1, [D4, F4], { then: [target(2, [G4])] }));
  assert.deepEqual(matcher.noteOn(F4, 1.12), [match(1, 1.12)]);
  assert.deepEqual(matcher.noteOn(G4, 1.3), [match(2, 1.3)]);
});

test('the same id asking for other keys is another target', () => {
  // the step is the same but its keys are not (another transposition, another choice of hands)
  const matcher = waitingFor(target(0, [C4, E4]));
  assert.deepEqual(matcher.noteOn(C4, 1), [progress(0, [C4], [E4])]);
  matcher.setTarget(target(0, [C4, G4]));
  assert.deepEqual(matcher.noteOn(G4, 1.01), [progress(0, [G4], [C4])], 'the C is down, but was struck for the other pair of keys');
  assert.deepEqual(matcher.noteOn(E4, 1.02), [wrong(0, 1.02, E4)], 'and the E is not asked for any more');
  assert.deepEqual(matcher.noteOff(C4, 1.1), []);
  assert.deepEqual(matcher.noteOn(C4, 1.2), [match(0, 1.2)]);
});

test('another id asking for the same keys is another target', () => {
  // the app skips to the next step, which repeats the chord, while part of the chord is down
  const matcher = waitingFor(target(4, C_MAJOR));
  strike(matcher, [C4, E4], 1);
  matcher.setTarget(target(5, C_MAJOR));
  assert.deepEqual(matcher.noteOn(G4, 1.05), [progress(5, [G4], [C4, E4])], 'the C and the E were struck for step 4');
  assert.deepEqual(release(matcher, [C4, E4], 1.2), []);
  assert.deepEqual(matcher.noteOn(C4, 1.3), [progress(5, [C4, G4], [E4])]);
  assert.deepEqual(matcher.noteOn(E4, 1.31), [match(5, 1.31)]);
});

test('held keys may change under a target without disturbing it', () => {
  const matcher = waitingFor(target(0, [C4, E4]));
  matcher.noteOn(C4, 1);
  assert.deepEqual(matcher.noteOn(G4, 1.01), [wrong(0, 1.01, G4)]);
  matcher.noteOff(G4, 1.05);
  matcher.setTarget(target(0, [E4, C4], { held: [G4] }));
  assert.deepEqual(matcher.noteOn(G4, 1.1), [], 'now expected to be ringing');
  assert.deepEqual(matcher.noteOn(E4, 1.12), [match(0, 1.12)], 'and the C struck before still counts');
});

test('a target changed by the app in the middle of a chord starts from nothing', () => {
  const matcher = waitingFor(target(0, C_MAJOR));
  strike(matcher, [C4, E4], 1);
  // the app moves on (a skip, a seek) while two of the three keys are down
  matcher.setTarget(target(8, [E4, G4]));
  assert.deepEqual(matcher.noteOn(G4, 1.05), [progress(8, [G4], [E4])], 'the E is down but was struck for the other target');
  assert.deepEqual(matcher.noteOff(E4, 1.2), []);
  assert.deepEqual(matcher.noteOn(E4, 1.3), [match(8, 1.3)]);
});

test('setTarget(null) stops matching and forgets the strikes', () => {
  const matcher = waitingFor(target(0, C_MAJOR));
  strike(matcher, [C4, E4], 1);
  matcher.setTarget(null);
  assert.deepEqual(matcher.noteOn(G4, 1.05), []);
  assert.deepEqual(matcher.noteOn(F4, 1.1), [], 'not even wrong: there is nothing to be wrong about');
  matcher.setTarget(target(0, C_MAJOR));
  assert.deepEqual(release(matcher, [G4], 1.2), []);
  assert.deepEqual(matcher.noteOn(G4, 1.3), [progress(0, [G4], [C4, E4])], 'the same id after null is a fresh target');
});

test('targets are read forgivingly', () => {
  const matcher = createNoteMatcher();
  // unsorted, repeated and nonsense entries
  matcher.setTarget({ id: 'a', notes: [G4, C4, G4, NaN, 60.5, -1, 128, '64', null], held: 'nonsense', then: 'nonsense' });
  assert.deepEqual(matcher.noteOn(G4, 1), [progress('a', [G4], [C4])]);
  assert.deepEqual(matcher.noteOn(E4, 1.01), [wrong('a', 1.01, E4)], 'the string "64" is not a key');
  assert.deepEqual(matcher.noteOn(C4, 1.02), [match('a', 1.02)]);
  assert.deepEqual(matcher.noteOn(D4, 1.5), [], 'a queue that is not a list is an empty one');
  for (const then of [undefined, null, 5, {}]) {
    matcher.setTarget({ id: 'b', notes: [F4], then });
    assert.deepEqual(matcher.noteOn(F4, 2), [match('b', 2)], `a target with a queue of ${JSON.stringify(then)} is matched`);
    assert.deepEqual(tap(matcher, D4, 2.2), [], 'and nothing follows it');
    matcher.noteOff(F4, 2.3);
  }
  matcher.setTarget({ id: 'c', notes: [F4] });
  assert.deepEqual(matcher.noteOn(F4, 2.5), [match('c', 2.5)], 'held keys and queue may be left out altogether');
  matcher.noteOff(F4, 2.6);

  for (const useless of [undefined, 0, 'x', {}, { id: 1 }, { id: 1, notes: [] }, { id: 1, notes: [NaN] }, { id: 1, notes: 60 }]) {
    matcher.setTarget(target(2, [C4]));
    matcher.setTarget(useless);
    assert.deepEqual(matcher.noteOn(C4, 3), [], `a target of ${JSON.stringify(useless)} matches nothing`);
    matcher.noteOff(C4, 3.1);
  }

  // a broken entry in the queue ends the queue there
  matcher.setTarget(target(3, [C4], { then: [{ id: 4 }, target(5, [D4])] }));
  assert.deepEqual(matcher.noteOn(C4, 4), [match(3, 4)]);
  assert.deepEqual(matcher.noteOn(D4, 4.1), []);
});

test('the caller may reuse the objects it passed in', () => {
  const queue = [target(1, [D4])];
  const first = target(0, [C4], { then: queue });
  const matcher = waitingFor(first);
  queue.length = 0;
  first.notes.push(E4);
  assert.deepEqual(matcher.noteOn(C4, 1), [match(0, 1)]);
  const events = matcher.noteOn(E4, 1.1);
  assert.deepEqual(events, [wrong(1, 1.1, E4)]);
  events.length = 0;
  assert.deepEqual(matcher.noteOn(D4, 1.2), [match(1, 1.2)]);
});

// ------------------------------------------------------------- the keys of the other hand

test('a key the other hand may strike is neither wrong nor progress', () => {
  const matcher = waitingFor(target(1, [E4, G4], { also: [C4 - 24, C4 - 12] }));
  assert.deepEqual(matcher.noteOn(C4 - 12, 1), []);
  assert.deepEqual(matcher.noteOn(E4, 1.01), [progress(1, [E4], [G4])]);
  assert.deepEqual(matcher.noteOn(C4 - 24, 1.02), [], 'nor does it repeat the progress');
  assert.deepEqual(release(matcher, [C4 - 12, C4 - 24], 1.03), []);
  assert.deepEqual(matcher.noteOn(C4 - 12, 1.04), [], 'as often as it is struck');
  assert.deepEqual(matcher.noteOn(D4, 1.05), [wrong(1, 1.05, D4)], 'a key that is in no list is still wrong');
  assert.deepEqual(matcher.noteOn(C4, 1.06), [wrong(1, 1.06, C4)], 'and so is another octave of a listed key');
  assert.deepEqual(matcher.noteOn(G4, 1.07), [match(1, 1.07)], 'the keys of the other hand are never required');
});

test('the keys of the other hand never add up to the target', () => {
  const matcher = waitingFor(target(1, [E4, G4], { also: [C4 - 12, C4 - 5], held: [C4] }));
  assert.deepEqual(strike(matcher, [C4 - 12, C4 - 5, C4], 1), [], 'all the other hand has and a ringing key: nothing');
  assert.deepEqual(release(matcher, [C4 - 12, C4 - 5, C4], 1.2), []);
  assert.deepEqual(matcher.noteOn(E4, 2), [progress(1, [E4], [G4])]);
  assert.deepEqual(matcher.noteOn(C4 - 12, 2.01), [], 'in the middle of the chord it undoes nothing');
  assert.deepEqual(matcher.noteOn(G4, 2.02), [match(1, 2.02)]);
});

test('a key to strike is a key to strike, whatever else lists it', () => {
  // chart.js never lists a step's own key, but a list from elsewhere might.
  const matcher = waitingFor(target(1, [C4, E4], { also: [C4, G4] }));
  assert.deepEqual(matcher.noteOn(C4, 1), [progress(1, [C4], [E4])]);
  assert.deepEqual(matcher.noteOn(G4, 1.01), []);
  assert.deepEqual(matcher.noteOn(E4, 1.02), [match(1, 1.02)]);
});

test('a target that names no keys of the other hand is judged as before', () => {
  for (const also of [undefined, [], null, 'nonsense', 48, { 0: 48 }, [NaN, '48', 48.5, -1, 128]]) {
    const matcher = waitingFor({ id: 4, notes: [C4], held: [], then: [], also });
    assert.deepEqual(matcher.noteOn(48, 1), [wrong(4, 1, 48)], `also: ${JSON.stringify(also)}`);
    assert.deepEqual(matcher.noteOn(C4, 1.1), [match(4, 1.1)]);
  }
  const bare = waitingFor({ id: 5, notes: [C4] });
  assert.deepEqual(bare.noteOn(48, 1), [wrong(5, 1, 48)], 'no list at all');
  // What is a key in a list full of nonsense still counts, each key once.
  const untidy = waitingFor({ id: 6, notes: [C4], also: [50, 48, 48, 'x', 300] });
  assert.deepEqual(strike(untidy, [48, 50], 1), []);
  assert.deepEqual(untidy.noteOn(52, 1.1), [wrong(6, 1.1, 52)]);
});

test('each queued target brings its own keys of the other hand', () => {
  const queue = [target(1, [D4], { also: [48] }), target(2, [E4], { also: [50] }), target(3, [F4])];
  const matcher = waitingFor(target(0, [C4], { also: [45], then: queue }));
  assert.deepEqual(matcher.noteOn(48, 0.9), [goesOn(0, 0.9, 48)], 'the list of a target further on does not count yet');
  assert.deepEqual(matcher.noteOn(45, 0.95), []);
  assert.deepEqual(matcher.noteOn(C4, 1), [match(0, 1)]);
  assert.deepEqual(release(matcher, [45, 48], 1.1), []);
  assert.deepEqual(matcher.noteOn(48, 1.2), []);
  assert.deepEqual(matcher.noteOn(45, 1.25), [wrong(1, 1.25, 45)], 'the list of the target before is gone');
  assert.deepEqual(matcher.noteOn(D4, 1.3), [match(1, 1.3)]);
  assert.deepEqual(matcher.noteOn(50, 1.4), []);
  assert.deepEqual(matcher.noteOff(48, 1.45), []);
  assert.deepEqual(matcher.noteOn(48, 1.5), [wrong(2, 1.5, 48)]);
  assert.deepEqual(matcher.noteOn(E4, 1.6), [match(2, 1.6)]);
  assert.deepEqual(matcher.noteOff(50, 1.65), []);
  assert.deepEqual(matcher.noteOn(50, 1.7), [wrong(3, 1.7, 50)], 'a queued target without a list has none');
});

test('the keys of the other hand may change under a target without disturbing it', () => {
  const matcher = waitingFor(target(0, [C4, E4]));
  matcher.noteOn(C4, 1);
  assert.deepEqual(tap(matcher, 48, 1.01, 0.02), [wrong(0, 1.01, 48)]);
  matcher.setTarget(target(0, [E4, C4], { also: [48] }));
  assert.deepEqual(tap(matcher, 48, 1.1, 0.02), [], 'now a key of the other hand');
  matcher.setTarget(target(0, [C4, E4], { also: [50] }));
  assert.deepEqual(tap(matcher, 48, 1.2, 0.02), [wrong(0, 1.2, 48)], 'and now no longer');
  assert.deepEqual(matcher.noteOn(50, 1.25), []);
  assert.deepEqual(matcher.noteOn(E4, 1.3), [match(0, 1.3)], 'and the C struck at the start still counts');
});

test('a key of the other hand that is down or struck at a match is no part of it', () => {
  const queue = [target(1, [D4], { also: [48, 52] })];
  const matcher = waitingFor(target(0, [C4], { also: [48, 52], then: queue }));
  assert.deepEqual(matcher.noteOn(48, 1), []);
  assert.deepEqual(matcher.noteOn(C4, 1.001), [match(0, 1.001)]);
  assert.deepEqual(matcher.noteOn(52, 1.002), [], 'struck with the step, heard after its match');
  assert.deepEqual(matcher.noteOff(48, 1.2), []);
  assert.deepEqual(matcher.noteOn(48, 1.3), [], 'and struck again while the next step is waited for');
  assert.deepEqual(matcher.noteOn(D4, 1.5), [match(1, 1.5)]);
  assert.deepEqual(matcher.noteOn(F4, 1.6), [], 'after the last target nothing is wrong, as before');
});

test('with octave tolerance the keys of the other hand go by note name', () => {
  const matcher = waitingFor(target(1, [E4], { also: [C4 - 24] }), { octaveTolerant: true });
  assert.deepEqual(matcher.noteOn(C4 + 12, 1), [], 'a C in any octave may be the other hand');
  assert.deepEqual(matcher.noteOn(C4 - 24, 1.1), []);
  assert.deepEqual(matcher.noteOn(D4, 1.2), [wrong(1, 1.2, D4)], 'a note name that is in no list is wrong');
  assert.deepEqual(matcher.noteOn(E4 - 12, 1.3), [match(1, 1.3)]);

  // Exact keys again: the other octaves of a listed key are wrong.
  matcher.setOptions({ octaveTolerant: false });
  matcher.setTarget(target(2, [E4], { also: [C4 - 24] }));
  assert.deepEqual(release(matcher, [C4 + 12, C4 - 24], 2), []);
  assert.deepEqual(matcher.noteOn(C4 + 12, 2.1), [wrong(2, 2.1, C4 + 12)]);
  assert.deepEqual(matcher.noteOn(C4 - 24, 2.2), []);
  assert.deepEqual(matcher.noteOn(E4, 2.3), [match(2, 2.3)]);
});

// With octave tolerance a key the other hand has around the step can have the note name of a key
// to strike, and is then the other hand as written or the step in another octave. In these tests
// the right hand is due on its E; around it the left hand has an F, which only the left hand
// accounts for, and the E two octaves down, which could be either.
const LOW_F = F4 - 24;
const LOW_E = E4 - 24;
const eWithLeftHand = (id, then = []) => target(id, [E4], { also: [LOW_F, LOW_E], then });

test('with octave tolerance and nothing heard of the other hand, its key with the note name of a key to strike counts', () => {
  const tolerant = waitingFor(target(1, [E4], { also: [LOW_E] }), { octaveTolerant: true });
  assert.deepEqual(tolerant.noteOn(LOW_E, 1), [match(1, 1)], 'for all the matcher knows it is one hand, an octave or two away');
  const exact = waitingFor(target(1, [E4], { also: [LOW_E] }));
  assert.deepEqual(exact.noteOn(LOW_E, 1), [], 'without tolerance it is the other hand and nothing more');
  assert.deepEqual(exact.noteOn(E4, 1.1), [match(1, 1.1)]);
  // The smallest case the rule was questioned with: nothing was heard before the C of the other hand.
  const chord = waitingFor(target(0, [C4, E4], { also: [C4 - 12] }), { octaveTolerant: true });
  assert.deepEqual(chord.noteOn(C4 - 12, 0), [progress(0, [C4], [E4])]);
});

test('with octave tolerance, once the other hand has been heard its keys are its own', () => {
  const matcher = waitingFor(eWithLeftHand(1, [eWithLeftHand(2), target(3, [G4], { also: [G4 - 24] })]), { octaveTolerant: true });
  assert.deepEqual(tap(matcher, LOW_F, 1), [], 'only the other hand accounts for the F');
  assert.deepEqual(tap(matcher, LOW_E, 1.2), [], 'so its E is its own: neither progress nor wrong');
  assert.deepEqual(tap(matcher, E4, 1.4), [match(1, 1.4)], 'and the E of the step is the step');
  // It holds for the targets that follow, whatever they ask for, and is not undone by the step as written.
  assert.deepEqual(tap(matcher, LOW_E, 2), []);
  assert.deepEqual(tap(matcher, E4, 2.2), [match(2, 2.2)]);
  assert.deepEqual(tap(matcher, G4 - 24, 3), []);
  assert.deepEqual(tap(matcher, D4, 3.1), [wrong(3, 3.1, D4)], 'a key that belongs to nobody is wrong as ever');
  assert.deepEqual(tap(matcher, G4 - 24, 3.2), [], 'and says nothing about who is playing');
  assert.deepEqual(tap(matcher, G4, 3.4), [match(3, 3.4)]);
});

test('with octave tolerance, a key that only the step in another octave accounts for gives the doubt back to the step', () => {
  const matcher = waitingFor(target(1, [E4, G4], { also: [LOW_F, LOW_E], then: [eWithLeftHand(2)] }), { octaveTolerant: true });
  assert.deepEqual(tap(matcher, LOW_F, 1), []);
  assert.deepEqual(tap(matcher, LOW_E, 1.1), [], 'the other hand, as it has just been heard');
  assert.deepEqual(matcher.noteOn(G4 + 12, 2), [progress(1, [G4], [E4])], 'the other hand has no G: this is the step, an octave up');
  assert.deepEqual(matcher.noteOn(LOW_E, 2.01), [match(1, 2.01)], 'so the E that could be either is the step as well');
  assert.deepEqual(release(matcher, [G4 + 12, LOW_E], 2.5), []);
  assert.deepEqual(tap(matcher, LOW_E, 3), [match(2, 3)], 'and so it stays, until the other hand is heard again');
});

test('with octave tolerance nobody is left waiting: a key taken for the other hand counts at its third strike', () => {
  const matcher = waitingFor(eWithLeftHand(1, [eWithLeftHand(2)]), { octaveTolerant: true });
  assert.deepEqual(tap(matcher, LOW_F, 1), []);
  assert.deepEqual(tap(matcher, LOW_E, 2), []);
  assert.deepEqual(tap(matcher, LOW_E, 3), []);
  assert.deepEqual(matcher.noteOn(LOW_E, 4), [match(1, 4)], 'the other hand does not have a note three times where it is written once');
  assert.deepEqual(matcher.noteOff(LOW_E, 4.1), []);
  assert.deepEqual(tap(matcher, LOW_E, 5), [match(2, 5)], 'and who insisted is believed from then on');
});

test('with octave tolerance the strikes that insist are counted for one target, and from the last key of the other hand', () => {
  const matcher = waitingFor(eWithLeftHand(1, [eWithLeftHand(2), eWithLeftHand(3)]), { octaveTolerant: true });
  assert.deepEqual(tap(matcher, LOW_F, 1), []);
  assert.deepEqual([...tap(matcher, LOW_E, 1.2), ...tap(matcher, LOW_E, 1.4)], []);
  assert.deepEqual(tap(matcher, E4, 2), [match(1, 2)], 'the step as written');
  // Two strikes before that match do not make the first one after it the third.
  assert.deepEqual([...tap(matcher, LOW_E, 3), ...tap(matcher, LOW_E, 3.2)], []);
  // A key only the other hand accounts for: whoever plays that hand is not insisting on the step.
  assert.deepEqual(tap(matcher, LOW_F, 3.4), []);
  assert.deepEqual([...tap(matcher, LOW_E, 3.6), ...tap(matcher, LOW_E, 3.8)], []);
  assert.deepEqual(tap(matcher, LOW_E, 4), [match(2, 4)]);
  // One key reported twice is one strike.
  assert.deepEqual(tap(matcher, LOW_F, 5), []);
  assert.deepEqual([...matcher.noteOn(LOW_E, 6), ...matcher.noteOn(LOW_E, 6.001), ...matcher.noteOn(LOW_E, 6.002)], []);
  assert.deepEqual([...matcher.noteOff(LOW_E, 6.1), ...tap(matcher, LOW_E, 6.2)], []);
  assert.deepEqual(tap(matcher, LOW_E, 6.4), [match(3, 6.4)]);
});

test('with octave tolerance, reset and a change of options forget what was heard of the other hand', () => {
  const heard = () => {
    const matcher = waitingFor(eWithLeftHand(1), { octaveTolerant: true });
    assert.deepEqual([...tap(matcher, LOW_F, 1), ...tap(matcher, LOW_E, 1.2)], []);
    return matcher;
  };
  const afterReset = heard();
  afterReset.reset();
  assert.deepEqual(afterReset.noteOn(LOW_E, 2), [match(1, 2)]);
  const afterSwitch = heard();
  afterSwitch.setOptions({ octaveTolerant: false });
  assert.deepEqual(tap(afterSwitch, LOW_E, 2), [], 'exact keys: the other hand, whatever was heard');
  afterSwitch.setOptions({ octaveTolerant: true });
  assert.deepEqual(afterSwitch.noteOn(LOW_E, 3), [match(1, 3)]);
  const sameSetting = heard();
  sameSetting.setOptions({ octaveTolerant: true });
  assert.deepEqual(tap(sameSetting, LOW_E, 2), [], 'naming the setting in force changes nothing');
});

test('with octave tolerance, a key struck again with its release lost, and taken for the other hand by then, stops counting', () => {
  const lost = (timed = true) => {
    const matcher = waitingFor(target(1, [E4, G4], { also: [LOW_F, LOW_E], timed }), { octaveTolerant: true });
    assert.deepEqual(matcher.noteOn(LOW_E, 1), [progress(1, [E4], [G4])], 'nothing is known of the other hand yet');
    assert.deepEqual(tap(matcher, LOW_F, 1.1), [], 'now it is');
    return matcher;
  };
  // The key must have come up to go down again: the strike it counted for is over, and this one is the other hand's.
  const late = lost();
  assert.deepEqual(late.noteOn(LOW_E, 2), [progress(1, [], [E4, G4])]);
  assert.deepEqual(late.noteOn(G4, 2.2), [progress(1, [G4], [E4])], 'not a match with an E that nobody holds');
  assert.deepEqual(late.noteOn(E4, 2.3), [match(1, 2.3)]);
  // A released key counts until the window has passed, and so does one whose release was lost.
  const soon = lost();
  assert.deepEqual(soon.noteOn(LOW_E, 1.2), []);
  assert.deepEqual(soon.noteOn(G4, 1.3), [match(1, 1.3)]);
  // Where nothing is timed there is no window, for this key as for any other.
  const untimed = lost(false);
  assert.deepEqual(untimed.noteOn(LOW_E, 2), []);
  assert.deepEqual(untimed.noteOn(G4, 9), [match(1, 9)]);
});

test('with octave tolerance, whatever was struck before, the note of the step struck three times is the step', () => {
  const random = mulberry32(11);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const pool = [36, 40, 41, 43, 48, 52, 53, 55, 60, 62, 64, 65, 67, 72, 76];
  for (let round = 0; round < 300; round++) {
    const also = [...new Set(Array.from({ length: pick([0, 1, 2, 4]) }, () => pick(pool)))];
    const note = pick(pool);
    const matcher = waitingFor(target(0, [note], { also, held: [pick(pool)] }), { octaveTolerant: true });
    let time = 0;
    for (let i = pick([0, 3, 10, 30]); i > 0; i--) {
      time += pick([0.01, 0.1, 0.5]);
      if (random() < 0.6) matcher.noteOn(pick(pool), time);
      else matcher.noteOff(pick(pool), time);
    }
    // The same step again under a new number, as after a mistake, and the player on one key for it.
    time += 1;
    matcher.setTarget(target(1, [note], { also, held: [] }));
    const key = pick(pool.filter((candidate) => candidate % 12 === note % 12));
    const said = [];
    for (let strikes = 0; strikes < 3 && !said.some((e) => e.type === 'match'); strikes++) {
      said.push(...matcher.noteOff(key, time), ...matcher.noteOn(key, time + 0.1));
      time += 0.6;
    }
    assert.deepEqual(said.filter((e) => e.type !== 'progress'), [match(1, said.find((e) => e.type === 'match')?.time)], `round ${round}`);
  }
});

test('reset and a change of options keep the keys of the other hand', () => {
  const matcher = waitingFor(target(1, [E4], { also: [48] }));
  matcher.reset();
  assert.deepEqual(matcher.noteOn(48, 0.1), []);
  matcher.setOptions({ octaveTolerant: true });
  assert.deepEqual(matcher.noteOn(72, 0.2), [], 'the list is the same, read by note name now');
  matcher.setOptions({ octaveTolerant: false });
  assert.deepEqual(matcher.noteOn(84, 0.3), [wrong(1, 0.3, 84)]);
  matcher.setTarget(null);
  assert.deepEqual(matcher.noteOn(50, 0.4), [], 'no target, nothing to judge');
  matcher.setTarget(target(2, [E4]));
  assert.deepEqual(tap(matcher, 48, 0.5, 0.01), [wrong(2, 0.5, 48)], 'and the list went with its target');
});

// ------------------------------------------------------------- untidy input

test('note-offs for keys that were never on are ignored', () => {
  const matcher = createNoteMatcher();
  assert.deepEqual(matcher.noteOff(C4, 0.5), []);
  matcher.setTarget(target(0, C_MAJOR));
  assert.deepEqual(matcher.noteOff(C4, 1), []);
  assert.deepEqual(matcher.noteOff(F4, 1), []);
  assert.deepEqual(matcher.noteOn(C4, 2), [progress(0, [C4], [E4, G4])]);
  // a panic button: note-off for every key there is, long after the C went down
  const panic = [];
  for (let key = 0; key < 128; key++) if (key !== C4) panic.push(...matcher.noteOff(key, 4));
  assert.deepEqual(panic, [], 'none of them was down, so nothing changes, not even the count of what has gone stale');
  assert.deepEqual(strike(matcher, [E4, G4], 5), [progress(0, [C4, E4], [G4]), match(0, 5.01)], 'the C held all along still counts');
});

test('things that are not keys are ignored', () => {
  const matcher = waitingFor(target(0, [C4]));
  for (const junk of [NaN, Infinity, -1, 128, 60.5, '60', null, undefined, {}]) {
    assert.deepEqual(matcher.noteOn(junk, 1), [], `noteOn(${String(junk)})`);
    assert.deepEqual(matcher.noteOff(junk, 1), [], `noteOff(${String(junk)})`);
  }
  assert.deepEqual(matcher.noteOn(C4, 2), [match(0, 2)]);
});

test('times that arrive slightly out of order still add up', () => {
  const matcher = waitingFor(target(0, C_MAJOR, { then: [target(1, [D4, F4]), target(2, [C4])] }));
  // three keys of one chord, time-stamped a few milliseconds against the order they arrive in
  assert.deepEqual(matcher.noteOn(G4, 1.003), [progress(0, [G4], [C4, E4])]);
  assert.deepEqual(matcher.noteOn(C4, 1.0), [progress(0, [C4, G4], [E4])]);
  const done = matcher.noteOn(E4, 1.001);
  assert.deepEqual(done, [match(0, 1.003)], 'the chord was complete when its latest key fell');
  release(matcher, C_MAJOR, 1.2);

  // staccato, the second tap stamped before the release of the first
  matcher.noteOn(D4, 2.0);
  matcher.noteOff(D4, 2.06);
  assert.deepEqual(matcher.noteOn(F4, 2.05), [match(1, 2.05)]);
  matcher.noteOff(F4, 2.1);

  // a release stamped before its own strike: the order of the calls says the key is up
  assert.deepEqual(matcher.noteOn(F4, 4.0), [wrong(2, 4.0, F4)]);
  assert.deepEqual(matcher.noteOff(F4, 3.999), []);
  assert.deepEqual(matcher.noteOn(F4, 4.04), [wrong(2, 4.04, F4)], 'so this is a new strike, not an echo');
  assert.deepEqual(matcher.noteOn(C4, 4.3), [match(2, 4.3)]);
});

test('a time that is not a number is taken to be the latest time seen', () => {
  const matcher = waitingFor(target(0, [C4, E4], { then: [target(1, [D4])] }));
  matcher.noteOn(C4, 7);
  assert.deepEqual(matcher.noteOn(E4, undefined), [match(0, 7)]);
  assert.deepEqual(matcher.noteOn(F4, NaN), [wrong(1, 7, F4)]);
  // and with no time ever given, everything happens at 0
  const timeless = waitingFor(target(0, [C4]));
  assert.deepEqual(timeless.noteOn(C4), [match(0, 0)]);
  // as it does after a reset, when the times seen before are forgotten
  matcher.reset();
  assert.deepEqual(matcher.noteOn(G4, NaN), [wrong(1, 0, G4)]);
});

// ------------------------------------------------------------- options

test('timed: the chord window can be set, and nonsense falls back to 0.4 s', () => {
  const pair = (id) => target(id, [C4, E4], { timed: true });
  const tight = waitingFor(pair(0), { chordWindow: 0.1 });
  tap(tight, C4, 1.0, 0.02);
  assert.deepEqual(tight.noteOn(E4, 1.15), [progress(0, [E4], [C4])]);
  tight.noteOff(E4, 1.17);
  tap(tight, C4, 2.0, 0.02);
  assert.deepEqual(tight.noteOn(E4, 2.08), [match(0, 2.08)]);

  // exactly the window apart still counts (times chosen to subtract without rounding)
  const half = waitingFor(pair(0), { chordWindow: 0.5 });
  tap(half, C4, 1.0);
  assert.deepEqual(half.noteOn(E4, 1.5), [match(0, 1.5)]);

  // no window at all: only keys down together make a chord
  const none = waitingFor(pair(0), { chordWindow: 0 });
  tap(none, C4, 1.0, 0.02);
  assert.deepEqual(none.noteOn(E4, 1.03), [progress(0, [E4], [C4])]);
  assert.deepEqual(none.noteOn(C4, 1.5), [match(0, 1.5)], 'the E is still down');

  for (const bad of [NaN, -1, Infinity, '0.1', null]) {
    const matcher = waitingFor(pair(0), { chordWindow: bad });
    tap(matcher, C4, 1.0);
    assert.deepEqual(matcher.noteOn(E4, 1.39), [match(0, 1.39)], `chordWindow ${String(bad)}: 0.39 s apart matches`);
    matcher.noteOff(E4, 1.4);
    matcher.setTarget(pair(1));
    tap(matcher, C4, 2.0);
    assert.deepEqual(types(matcher.noteOn(E4, 2.41)), ['progress'], `chordWindow ${String(bad)}: 0.41 s apart does not`);
  }
});

test('with octave tolerance any octave of a key will do', () => {
  const matcher = waitingFor(target(0, [C4]), { octaveTolerant: true });
  assert.deepEqual(matcher.noteOn(C4 + 24, 1), [match(0, 1)]);
  matcher.setTarget(target(1, C_MAJOR));
  assert.deepEqual(matcher.noteOn(E4 - 12, 2), [progress(1, [E4], [C4, G4])], 'progress names the keys of the target, not the keys struck');
  assert.deepEqual(matcher.noteOn(D4 + 12, 2.01), [wrong(1, 2.01, D4 + 12)], 'a note name that is not in the target is still wrong');
  assert.deepEqual(matcher.noteOn(G4 + 12, 2.02), [progress(1, [E4, G4], [C4])]);
  assert.deepEqual(matcher.noteOn(C4 - 24, 2.03), [match(1, 2.03)]);
});

test('with octave tolerance one key stands for every target key of its note name', () => {
  // a two-hand chord with three B flats and two Fs, played on a keyboard two octaves wide
  const wide = [34, 46, 53, 58, 61, 65];
  const matcher = waitingFor(target(0, wide, { held: [39] }), { octaveTolerant: true });
  assert.deepEqual(matcher.noteOn(70, 1.0), [progress(0, [34, 46, 58], [53, 61, 65])]);
  assert.deepEqual(matcher.noteOn(63, 1.005), [], 'the held E flat, in another octave: neither wrong nor progress');
  assert.deepEqual(matcher.noteOn(65, 1.01), [progress(0, [34, 46, 53, 58, 65], [61])]);
  assert.deepEqual(matcher.noteOn(73, 1.02), [match(0, 1.02)]);
});

test('with octave tolerance a note doubled in octaves is one strike, not two', () => {
  // left-hand octaves on B flat, twice in a row; each is played as an octave somewhere else
  const octave = [34, 46];
  const matcher = waitingFor(target(0, octave, { then: [target(1, octave), target(2, [C4])] }), { octaveTolerant: true });
  assert.deepEqual(matcher.noteOn(46, 1.0), [match(0, 1.0)], 'the first key of the octave is enough');
  assert.deepEqual(matcher.noteOn(58, 1.008), [], 'the other half of the same strike is not the next target');
  release(matcher, [46, 58], 1.2);
  assert.deepEqual(matcher.noteOn(58, 1.5), [match(1, 1.5)]);
  assert.deepEqual(matcher.noteOn(46, 1.497), [], 'whichever of the two is stamped first');
  release(matcher, [46, 58], 1.7);
  // the doubling is not wrong for a target with other note names either
  matcher.setTarget(target(3, octave, { then: [target(4, [C4])] }));
  assert.deepEqual(matcher.noteOn(34, 2.0), [match(3, 2.0)]);
  assert.deepEqual(matcher.noteOn(46, 2.01), []);
  assert.deepEqual(matcher.noteOn(C4, 2.3), [match(4, 2.3)]);
});

test('with octave tolerance separate strikes of one note name still count separately', () => {
  const again = (id) => target(id, [C4]);
  const matcher = waitingFor(target(0, [C4], { then: [again(1), again(2), again(3)] }), { octaveTolerant: true });
  assert.deepEqual(matcher.noteOn(C4, 1.0), [match(0, 1.0)]);
  // legato in another octave, a sixteenth later, the first key still down
  assert.deepEqual(matcher.noteOn(C4 + 12, 1.13), [match(1, 1.13)]);
  release(matcher, [C4, C4 + 12], 1.2);
  // released and struck again at once, as a test driving the keys by program does
  assert.deepEqual(matcher.noteOn(C4, 1.3), [match(2, 1.3)]);
  assert.deepEqual(matcher.noteOff(C4, 1.3), []);
  assert.deepEqual(matcher.noteOn(C4, 1.3), [match(3, 1.3)]);
});

test('with octave tolerance only the note names just matched can be the rest of that strike', () => {
  // a quick slide from C to D, 30 ms apart with the C still down: the D is the next note, not an octave doubling
  const matcher = waitingFor(target(0, [C4], { then: [target(1, [D4])] }), { octaveTolerant: true });
  assert.deepEqual(matcher.noteOn(C4 + 12, 1.0), [match(0, 1.0)]);
  assert.deepEqual(matcher.noteOn(D4, 1.03), [match(1, 1.03)]);
});

test('setOptions switches octave tolerance, and a switch starts the target again', () => {
  const matcher = waitingFor(target(0, [C4 - 12, C4, E4]));
  assert.deepEqual(matcher.noteOn(C4 + 12, 1), [wrong(0, 1, C4 + 12)]);
  matcher.noteOff(C4 + 12, 1.1);
  assert.deepEqual(matcher.noteOn(C4, 1.2), [progress(0, [C4], [C4 - 12, E4])]);
  matcher.setOptions({ octaveTolerant: true });
  // the C already down would now stand for both Cs of the target, but it was struck under the other rule
  assert.deepEqual(matcher.noteOn(E4, 2), [progress(0, [E4], [C4 - 12, C4])]);
  assert.deepEqual(matcher.noteOn(C4 + 12, 2.01), [match(0, 2.01)], 'any C will do now');

  matcher.setTarget(target(1, [C4, E4]));
  assert.deepEqual(matcher.noteOn(C4 + 24, 3), [progress(1, [C4], [E4])]);
  matcher.setOptions({ octaveTolerant: true });
  matcher.setOptions({});
  matcher.setOptions();
  assert.deepEqual(matcher.noteOn(E4 - 12, 3.01), [match(1, 3.01)], 'naming the setting in force, or none, changes nothing');

  matcher.setTarget(target(2, [C4, E4]));
  matcher.setOptions({ octaveTolerant: false });
  assert.deepEqual(matcher.noteOn(C4 + 12, 4), [wrong(2, 4, C4 + 12)], 'exact again');
});

test('reset forgets the keys and strikes, and keeps the target and options', () => {
  const matcher = waitingFor(target(0, C_MAJOR, { then: [target(1, [D4])] }), { octaveTolerant: true });
  strike(matcher, [C4, E4], 1);
  matcher.reset();
  assert.deepEqual(matcher.noteOff(C4, 1.5), [], 'the key that was down is forgotten, so its release is too');
  // the next event of any kind says that what had been heard is gone
  assert.deepEqual(matcher.noteOn(F4, 1.8), [wrong(0, 1.8, F4), progress(0, [], C_MAJOR)]);
  assert.deepEqual(matcher.noteOn(G4, 2), [progress(0, [G4], [C4, E4])]);
  assert.deepEqual(matcher.noteOn(C4 + 12, 2.01), [progress(0, [C4, G4], [E4])], 'octave tolerance is still on');
  assert.deepEqual(matcher.noteOn(E4, 2.02), [match(0, 2.02)]);
  assert.deepEqual(matcher.noteOn(D4, 2.5), [match(1, 2.5)], 'and so is the queue');
});

test('reset forgets the match before it as well: the clock may start again after one', () => {
  const matcher = waitingFor(target(0, [C4, E4], { then: [target(1, [C4, E4])] }), { octaveTolerant: true });
  assert.deepEqual(strike(matcher, [C4, E4], 5), [progress(0, [C4], [E4]), match(0, 5 + 0.01)]);
  matcher.reset();
  // by chance the new clock reads what the old one read at the match: the E above is a strike
  // all the same, not the octave of the E before
  assert.deepEqual(strike(matcher, [C4, E4 + 12], 4.99), [progress(1, [C4], [E4]), match(1, 4.99 + 0.01)]);
});

test('an octave tolerance that is not true or false counts by its truth', () => {
  const matcher = waitingFor(target(0, [C4, E4]), { octaveTolerant: 1 });
  assert.deepEqual(matcher.noteOn(C4 + 12, 1), [progress(0, [C4], [E4])], 'on');
  matcher.setOptions({ octaveTolerant: true });
  matcher.setOptions({ octaveTolerant: 'yes' });
  assert.deepEqual(matcher.noteOn(E4 - 12, 1.01), [match(0, 1.01)], 'and naming it again in other words changes nothing');

  matcher.setTarget(target(1, [C4, E4]));
  matcher.setOptions({ octaveTolerant: 0 });
  assert.deepEqual(matcher.noteOn(C4 + 24, 2), [wrong(1, 2, C4 + 24)], 'off');
  assert.deepEqual(matcher.noteOn(C4, 2.01), [progress(1, [C4], [E4])]);
  matcher.setOptions({ octaveTolerant: null });
  assert.deepEqual(matcher.noteOn(E4, 2.02), [match(1, 2.02)], 'still off, and nothing started again');
});

// ------------------------------------------------------------- against a slow reading of the rules

// What the keys struck since the last match, `played`, say of a player who may have moved on from the
// target `now` to its `queue`, or gone back to the steps `behind`, worked out by trying every way to share
// them out among the steps.
function slowRun(played, now, queue, behind) {
  const allowed = (step) => [...step.notes, ...step.held, ...(step.also ?? [])];
  // Whether strikes are (part of) a step: keys it allows, each of its own once at most.
  const isPart = (strikes, step) => strikes.every((key) => allowed(step).includes(key))
    && step.notes.every((note) => strikes.filter((key) => key === note).length < 2);
  // Whether they are all of it, beginning with one of its own.
  const isStep = (strikes, step) => isPart(strikes, step) && step.notes.includes(strikes[0])
    && step.notes.every((note) => strikes.includes(note));
  const isRun = (strikes, steps) => (steps.length === 0 ? strikes.length === 0
    : strikes.some((_, i) => isStep(strikes.slice(0, i + 1), steps[0]) && isRun(strikes.slice(i + 1), steps.slice(1))));
  const endsWith = (strikes, steps) => strikes.some((_, start) => isRun(strikes.slice(start), steps));
  let place = null; // { from, to } in the queue: where the player is
  for (let to = 0; to < queue.length && !place; to++) {
    // The longest run that ends here decides.
    const from = queue.findIndex((_, i) => i <= to && endsWith(played, queue.slice(i, to + 1)));
    if (from < 0) continue;
    const telling = queue.slice(from, to + 1).filter((step) => step.notes.some((note) => !allowed(now).includes(note)));
    const asked = telling.flatMap((step) => step.notes);
    if (telling.some((step) => asked.every((note) => step.notes.includes(note)))) continue;
    if (telling.length >= (from === 0 ? 2 : 3)) place = { from, to };
  }
  // The key struck last may be the player going on: one of the next step, or one that follows on a whole step.
  // Where it follows on a whole step of those behind, the player has gone back.
  const follows = (steps) => steps.some((step, at) => at > 0
    && played.some((_, cut) => isPart(played.slice(cut), step) && endsWith(played.slice(0, cut), [steps[at - 1]])));
  const goingOn = (queue.length > 0 && allowed(queue[0]).includes(played[played.length - 1])) || follows(queue);
  return { place, goingOn, goingBack: follows(behind) };
}

// The rules read off a full history of the events, with no state carried along: slow and
// plain. Exact keys only, and for streams in which a key goes down only when it is up and
// comes up only when it is down. A target may name keys of the other hand in `also`: striking
// one of those is nothing at all. With a `window` the targets are timed; with none (Infinity)
// a player who has moved on is followed.
function slowReading(targets, events, window) {
  const out = [];
  let current = 0;
  let since = 0; // the first event that can count for the current target
  let reported = '';
  let last = null; // the latest match: its time, the keys of its target, the keys struck for it and the event that completed it
  const rest = new Set(); // the strikes taken for the rest of a matched strike
  const seen = { restOfStrikes: 0, ownStrikes: 0, again: 0, movedOn: 0, goingOn: 0, goingBack: 0, keptBack: 0 };
  const moveOnTo = (step, i) => {
    current = step;
    since = i + 1;
    reported = '';
  };
  events.forEach((event, i) => {
    const emitted = [];
    out.push(emitted);
    const now = targets[current];
    if (!now) return;
    // whether a key is down once the events before `end` have happened
    const isDown = (note, end = i) => events.slice(0, end).reduce((down, e) => (e.midi === note ? e.on : down), false);
    const justMatched = last && Math.abs(event.time - last.time) < 0.05 && last.notes.includes(event.midi);
    if (event.on && justMatched && last.notes.some((other) => other !== event.midi && isDown(other))) {
      if (!isDown(event.midi, last.index + 1)) {
        rest.add(i);
        seen.restOfStrikes++;
        return;
      }
      seen.ownStrikes++; // the strikes that would have been, had their key not been down at the match
    }
    const strikeOf = (note) => {
      let found = -1;
      for (let j = since; j <= i; j++) if (events[j].on && events[j].midi === note && !rest.has(j)) found = j;
      return found;
    };
    const counts = (note) => {
      const found = strikeOf(note);
      if (found < 0) return false;
      const released = events.slice(found + 1, i + 1).some((e) => !e.on && e.midi === note);
      return !released || event.time - events[found].time <= window;
    };
    const inTarget = now.notes.includes(event.midi);
    const have = now.notes.filter(counts);
    if (event.on && inTarget && have.length === now.notes.length) {
      last = { time: Math.max(...now.notes.map((note) => events[strikeOf(note)].time)), notes: now.notes, index: i };
      emitted.push(match(now.id, last.time));
      moveOnTo(current + 1, i);
      return;
    }
    if (event.on) {
      const played = events.slice(since, i + 1).filter((e, j) => e.on && !rest.has(since + j)).map((e) => e.midi);
      const queue = targets.slice(current + 1);
      const behind = targets.slice(Math.max(0, current - 16), current);
      const { place, goingOn, goingBack } = window === Infinity ? slowRun(played, now, queue, behind) : {};
      if (place && goingBack) seen.keptBack++;
      if (place && !goingBack) {
        const { id, notes } = queue[place.to];
        last = { time: event.time, notes, index: i };
        emitted.push(movedOnTo(id, event.time, [now, ...queue.slice(0, place.from)].map((step) => step.id)));
        moveOnTo(current + 1 + place.to + 1, i);
        seen.movedOn++;
        return;
      }
      const again = last && last.notes.includes(event.midi) && Math.abs(event.time - last.time) < 1;
      if (!inTarget && !(now.also ?? []).includes(event.midi)) {
        if (again) seen.again++;
        else if (goingBack) seen.goingBack++;
        else emitted.push((goingOn ? goesOn : wrong)(now.id, event.time, event.midi));
        if (goingOn && !goingBack && !again) seen.goingOn++;
      }
    }
    if (have.join(',') !== reported) {
      reported = have.join(',');
      emitted.push(progress(now.id, have, now.notes.filter((note) => !have.includes(note))));
    }
  });
  return { events: out, seen };
}

// A stream of key events such as untidy playing gives: keys going down and up at random, taps,
// chords of the song fumbled and tried again at once, and a few of its steps played as they are.
function untidyPlaying(random, targets, pool, length) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const shuffled = (list) => list.map((item) => [random(), item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
  const gaps = [0, 0.001, 0.004, 0.02, 0.05, 0.1, 0.2, 0.3, 0.399, 0.401, 0.7];
  const together = [0, 0.001, 0.004, 0.02];
  const events = [];
  const down = new Set();
  let time = 1;
  const move = (midi, on, after) => {
    time += after;
    events.push({ on, midi, time });
    if (on) down.add(midi);
    else down.delete(midi);
  };
  while (events.length < length) {
    if (random() < 0.2) {
      // a chord of the song with one key missed, then struck again whole
      const notes = shuffled(pick(targets).notes.filter((note) => !down.has(note)));
      for (const note of notes.slice(1)) {
        move(note, true, pick(together));
        move(note, false, 0.02);
      }
      time += pick([0.1, 0.2, 0.5]);
      for (const note of shuffled(notes)) move(note, true, pick(together));
    } else if (random() < 0.2) {
      const from = Math.floor(random() * targets.length);
      for (const { notes } of targets.slice(from, from + 5)) {
        const free = shuffled(notes.filter((note) => !down.has(note)));
        for (const note of free) move(note, true, pick(together));
        for (const note of free) move(note, false, pick([0.02, 0.2]));
      }
    } else {
      // often one of the keys touched last
      const n = events.length;
      const midi = n > 3 && random() < 0.4 ? events[n - 1 - Math.floor(random() * 3)].midi : pick(pool);
      move(midi, !down.has(midi), pick(gaps));
      // and often a tap: the key comes up again at once
      if (down.has(midi) && random() < 0.3) move(midi, false, pick([0.004, 0.02, 0.05]));
    }
  }
  return events;
}

test('random playing gives exactly what a slow reading of the rules gives', () => {
  const random = mulberry32(20261224);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const pool = [60, 61, 62, 63, 64, 65];
  let matches = 0;
  let wrongs = 0;
  const seen = { restOfStrikes: 0, ownStrikes: 0, again: 0, movedOn: 0, goingOn: 0, goingBack: 0, keptBack: 0 };
  for (let round = 0; round < 500; round++) {
    const window = pick([0.4, 0.1, 0, Infinity, Infinity]);
    const targets = Array.from({ length: 12 }, (_, id) => {
      const size = pick([1, 1, 2, 3]);
      const notes = new Set();
      while (notes.size < size) notes.add(pick(pool));
      return target(id, [...notes].sort((a, b) => a - b));
    });
    const events = untidyPlaying(random, targets, pool, 120);
    const [first, ...rest] = targets;
    const matcher = waitingFor({ ...first, then: rest, timed: window < Infinity }, { chordWindow: window });
    const got = events.map((e) => (e.on ? matcher.noteOn(e.midi, e.time) : matcher.noteOff(e.midi, e.time)));
    const want = slowReading(targets, events, window);
    assert.deepEqual(got, want.events, `round ${round}`);
    for (const what of Object.keys(seen)) seen[what] += want.seen[what];
    for (const e of got.flat()) {
      if (e.type === 'match') matches++;
      if (e.type === 'wrong') wrongs++;
    }
  }
  // the comparison is only worth something if the streams exercised the rules
  assert.ok(matches > 500, `only ${matches} matches`);
  assert.ok(wrongs > 500, `only ${wrongs} wrong keys`);
  assert.ok(seen.restOfStrikes > 20, `only ${seen.restOfStrikes} keys that were the rest of a strike`);
  assert.ok(seen.ownStrikes > 15, `only ${seen.ownStrikes} keys struck again right after a match they were down for`);
  assert.ok(seen.again > 500 && seen.movedOn > 30 && seen.goingOn > 1000, JSON.stringify(seen));
  assert.ok(seen.goingBack > 300 && seen.keptBack > 5, JSON.stringify(seen));
});

test('random playing with keys of the other hand named gives what a slow reading gives', () => {
  const random = mulberry32(1224);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const pool = [60, 61, 62, 63, 64, 65, 66, 67];
  let matches = 0;
  let wrongs = 0;
  let excused = 0;
  let movedOn = 0;
  for (let round = 0; round < 500; round++) {
    const window = pick([0.4, 0.1, 0, Infinity, Infinity]);
    const targets = Array.from({ length: 12 }, (_, id) => {
      const size = pick([1, 1, 2, 3]);
      const notes = new Set();
      while (notes.size < size) notes.add(pick(pool));
      // Up to three keys of the other hand, none of them a key of the target, as chart.js has it.
      const also = new Set(Array.from({ length: pick([0, 1, 2, 3]) }, () => pick(pool)).filter((key) => !notes.has(key)));
      return target(id, [...notes].sort((a, b) => a - b), { also: [...also].sort((a, b) => a - b) });
    });
    const events = untidyPlaying(random, targets, pool, 120);
    const [first, ...rest] = targets;
    const matcher = waitingFor({ ...first, then: rest, timed: window < Infinity }, { chordWindow: window });
    let current = 0;
    const got = events.map((e) => {
      const at = targets[current];
      const said = e.on ? matcher.noteOn(e.midi, e.time) : matcher.noteOff(e.midi, e.time);
      const [matched] = said.filter((one) => one.type === 'match');
      if (e.on && at && at.also.includes(e.midi) && !(matched && matched.skipped)) {
        excused++;
        // All it can bring is word that strikes made earlier have stopped counting meanwhile.
        const nothing = said.every((one) => one.type === 'progress' && !one.have.includes(e.midi));
        assert.ok(nothing, `round ${round}: a key of the other hand was judged`);
      }
      if (matched) current = matched.id + 1;
      return said;
    });
    const want = slowReading(targets, events, window);
    assert.deepEqual(got, want.events, `round ${round}`);
    movedOn += want.seen.movedOn;
    for (const e of got.flat()) {
      if (e.type === 'match') matches++;
      if (e.type === 'wrong') wrongs++;
    }
  }
  assert.ok(matches > 500, `only ${matches} matches`);
  assert.ok(wrongs > 500, `only ${wrongs} wrong keys`);
  assert.ok(excused > 500, `only ${excused} strikes of keys of the other hand`);
  assert.ok(movedOn > 30, `only ${movedOn} players who had moved on`);
});

// A second slow reading, for what the first leaves out: octave tolerance with the keys of the other hand, releases that were
// lost, and targets, options and resets that come in the middle. It keeps every strike there has been and what each said
// of who is playing, and works everything else out from that again at every event. It follows nobody who has moved on, and
// knows no passage played again: with a `window` of Infinity, for targets that are not timed, the queue is to be one step at most.
function slowMatcher(tolerant, window) {
  let strikes = []; // { key, time, up, counts, step }, oldest first
  let said = []; // what told the hands apart, oldest first: 'other hand', 'the step', 'new step', or a key that was passed over
  let step = 0; // which target it is, counted from the first
  let now = null;
  let queue = [];
  let last = null; // the latest match
  let reported = '';
  const seen = { passedOver: 0, insisted: 0, lostReleases: 0 };
  const named = (key, keys) => keys.some((other) => (tolerant ? other % 12 === key % 12 : other === key));
  const allowed = (key, wanted) => named(key, [...wanted.held, ...wanted.also]);
  const isDown = (key) => strikes.some((s) => s.key === key && !s.up);
  const comeUp = (key) => strikes.filter((s) => s.key === key).forEach((s) => { s.up = true; });
  const begin = (next, then = []) => {
    [now, queue, reported] = [next ?? null, then, ''];
    step++;
    said.push('new step');
  };
  // Whether the other hand is playing is what the latest key said that could only be one of the two.
  const otherHandPlays = () => said.findLast((word) => word === 'other hand' || word === 'the step') === 'other hand';
  const timesPassedOver = (key) => {
    const from = said.findLastIndex((word) => word === 'other hand' || word === 'new step');
    return said.slice(from + 1).filter((word) => word === key).length;
  };
  function counts(key) {
    if (now.notes.includes(key)) return true;
    if (!tolerant) return false;
    const [couldBeStep, couldBeOther] = [named(key, now.notes), now.also.includes(key)];
    if (couldBeStep !== couldBeOther) said.push(couldBeStep ? 'the step' : 'other hand');
    if (!couldBeStep || !couldBeOther) return couldBeStep;
    if (!otherHandPlays()) return true;
    if (timesPassedOver(key) < 2) {
      said.push(key);
      seen.passedOver++;
      return false;
    }
    said.push('the step');
    seen.insisted++;
    return true;
  }
  const counting = (time) => {
    for (const s of strikes) if (s.up && time - s.time > window) s.counts = false;
    return strikes.filter((s) => s.counts && s.step === step);
  };
  const report = (time) => {
    const have = now.notes.filter((note) => named(note, counting(time).map((s) => s.key)));
    if (have.join() === reported) return [];
    reported = have.join();
    return [progress(now.id, have, now.notes.filter((note) => !have.includes(note)))];
  };
  return {
    seen,
    setTarget(next) {
      if (next && now && next.id === now.id) [now, queue] = [next, next.then];
      else begin(next, next?.then);
    },
    setOptions({ octaveTolerant }) {
      if (octaveTolerant === tolerant) return;
      tolerant = octaveTolerant;
      for (const s of strikes) s.counts = false;
      said = [];
    },
    reset: () => { [strikes, said, last] = [[], [], null]; },
    noteOn(key, time) {
      if (strikes.some((s) => s.key === key && !s.up && time - s.time < 0.05)) return [];
      if (isDown(key)) seen.lostReleases++;
      comeUp(key); // a key that goes down has come up before, whether or not that was reported
      const restOfMatch = last && time - last.time < 0.05 && !last.wasDown.includes(key) && named(key, last.notes)
        && last.keys.some((other) => other !== key && isDown(other));
      const strike = { key, time, up: false, counts: false, step };
      strikes.push(strike);
      if (!now || restOfMatch) return [];
      if (!counts(key)) {
        const again = last && Math.abs(time - last.time) < 1 && named(key, last.notes);
        const next = window === Infinity && queue[0] && (named(key, queue[0].notes) || allowed(key, queue[0]));
        return [...(allowed(key, now) || again ? [] : [(next ? goesOn : wrong)(now.id, time, key)]), ...report(time)];
      }
      for (const s of strikes) if (s.key === key) s.counts = s === strike; // a key counts for its latest strike
      const mine = counting(time);
      if (!now.notes.every((note) => named(note, mine.map((s) => s.key)))) return report(time);
      const wasDown = strikes.filter((s) => !s.up).map((s) => s.key);
      last = { time: Math.max(...mine.map((s) => s.time)), notes: now.notes, keys: mine.map((s) => s.key), wasDown };
      const event = match(now.id, last.time);
      begin(queue[0], queue.slice(1));
      return [event];
    },
    noteOff(key, time) {
      if (!isDown(key)) return [];
      comeUp(key);
      return now ? report(time) : [];
    },
  };
}

test('random playing with octave tolerance, lost releases and changes in the middle gives what a slow reading gives', () => {
  const random = mulberry32(1225);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const keys = [40, 41, 43, 48, 52, 53, 55, 60, 64, 65, 67, 72, 76, 77];
  const seen = { matches: 0, passedOver: 0, insisted: 0, lostReleases: 0 };
  for (let round = 0; round < 400; round++) {
    const pool = Array.from({ length: pick([4, 6, 9]) }, () => pick(keys));
    const some = (most) => [...new Set(Array.from({ length: Math.floor(random() * (most + 1)) }, () => pick(pool)))].sort((a, b) => a - b);
    let ids = 0;
    const invent = () => target(ids++, [...new Set([pick(pool), ...some(2)])].sort((a, b) => a - b), { held: some(1), also: some(4) });
    const [tolerant, window] = [random() < 0.8, pick([0.4, 0.1, 0, Infinity, Infinity])];
    const timed = window < Infinity;
    const queue = () => Array.from({ length: timed ? pick([0, 1, 4]) : pick([0, 1]) }, invent);
    const fast = createNoteMatcher({ octaveTolerant: tolerant, chordWindow: window });
    const slow = slowMatcher(tolerant, window);
    let current = null;
    let time = 0;
    for (let i = 0; i < 200; i++) {
      time += pick([0, 0.001, 0.01, 0.03, 0.06, 0.2, 0.45, 1]);
      const roll = random();
      let call = null;
      if (i === 0 || roll < 0.05) call = ['setTarget', (current = { ...invent(), then: queue(), timed })];
      else if (roll < 0.09) call = ['setTarget', { ...current, held: some(1), also: some(4) }]; // the same step told again, or gone back to
      else if (roll < 0.11) call = ['setOptions', { octaveTolerant: random() < 0.7 }];
      else if (roll < 0.12) call = ['reset'];
      else if (roll < 0.13) call = ['setTarget', null];
      else call = [roll < 0.7 ? 'noteOn' : 'noteOff', pick(pool), time];
      const [said, expected] = [fast, slow].map((matcher) => matcher[call[0]](...call.slice(1)) ?? []);
      assert.deepEqual(said, expected, `round ${round}, call ${i}: ${JSON.stringify(call)}`);
      seen.matches += said.filter((event) => event.type === 'match').length;
    }
    for (const what of Object.keys(slow.seen)) seen[what] += slow.seen[what];
  }
  // As above: the comparison is only worth something if the streams exercised the rules.
  assert.ok(seen.matches > 1000 && seen.passedOver > 100 && seen.insisted > 10 && seen.lostReleases > 1000, JSON.stringify(seen));
});

test('whatever arrives, the events stay well formed and no strike is counted twice', () => {
  const random = mulberry32(7);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const pool = [48, 55, 60, 62, 64, 65, 67, 72, 76];
  for (let round = 0; round < 200; round++) {
    const matcher = createNoteMatcher({ octaveTolerant: round % 2 === 1 });
    const ids = new Map(); // id -> notes, for every target the matcher has been told about
    let nextId = 0;
    const invent = () => {
      const notes = [...new Set(Array.from({ length: pick([1, 2, 3]) }, () => pick(pool)))].sort((a, b) => a - b);
      ids.set(nextId, notes);
      return target(nextId++, notes, { held: [pick(pool)] });
    };
    let time = 0;
    let strikes = 0;
    let matched = 0;
    const matchedIds = new Set();
    for (let i = 0; i < 300; i++) {
      time += pick([0, 0.002, 0.03, 0.2, 0.6]);
      const roll = random();
      let events = [];
      if (roll < 0.06) matcher.setTarget({ ...invent(), then: [invent(), invent()] });
      else if (roll < 0.08) matcher.setTarget(null);
      else if (roll < 0.1) matcher.setOptions({ octaveTolerant: random() < 0.5 });
      else if (roll < 0.11) matcher.reset();
      else if (roll < 0.6) {
        strikes++;
        // sometimes stamped a little in the past
        events = matcher.noteOn(pick(pool), time - pick([0, 0, 0.003]));
      } else events = matcher.noteOff(pick(pool), time);
      for (const e of events) {
        assert.ok(ids.has(e.id), `event for an id that was never a target: ${JSON.stringify(e)}`);
        const notes = ids.get(e.id);
        if (e.type === 'match') {
          matched++;
          assert.ok(!matchedIds.has(e.id), `target ${e.id} matched twice`);
          matchedIds.add(e.id);
          assert.equal(e.confidence, 1);
          assert.equal(e.time, e.onsetTime);
          assert.ok(Number.isFinite(e.time));
        } else if (e.type === 'wrong') {
          assert.equal(e.notes.length, 1);
          assert.ok(!notes.includes(e.notes[0]), 'a wrong key is never one of the target');
          assert.equal(e.time, e.onsetTime);
        } else {
          assert.equal(e.type, 'progress');
          assert.deepEqual([...e.have, ...e.missing].sort((a, b) => a - b), notes, 'have and missing split the target');
          assert.ok(e.missing.length > 0, 'a complete target is a match, not progress');
        }
      }
      assert.ok(events.filter((e) => e.type === 'match').length <= 1, 'one call never matches two targets');
    }
    assert.ok(matched <= strikes);
  }
});
