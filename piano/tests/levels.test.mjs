// The levels of a microphone (levels.js): how loud a strike was, how far it stood out of the room, and how loud the room was.
//
// The numbers of the strikes here are those of a piano a metre from a laptop, as the detector reported them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLevels } from '../levels.js';

const EVERY = 0.0755; // s between two `hear` events, at 44100 samples a second

const near = (actual, wanted, within, what) => assert.ok(
  actual !== null && Math.abs(actual - wanted) <= within, `${what}: ${actual} is not ${wanted} within ${within}`);

/** Levels that were fed one reading after the other, from `from` on: a number each, or [number, how many]. */
function fed(readings, { from = 0, seconds } = {}) {
  const levels = createLevels(seconds === undefined ? undefined : { seconds });
  let n = 0;
  for (const reading of readings) {
    const [level, times] = Array.isArray(reading) ? reading : [reading, 1];
    for (let i = 0; i < times; i += 1) {
      n += 1;
      levels.add(from + n * EVERY, level);
    }
  }
  return { levels, at: (count) => from + count * EVERY, end: from + n * EVERY };
}

test('a strike in a quiet room stands far out of it', () => {
  const { levels, at } = fed([[-60, 20], -33, -29, -31, -34, -36]);
  near(levels.rise(at(20) + 0.01), 31, 1e-9, 'the rise');
  near(levels.rise(at(20) + 0.07), 31, 1e-9, 'the same from the end of the reading the strike lies in');
  near(levels.level(at(20) + 0.01), -29, 1e-9, 'how loud it was');
});

test('the rise is counted from what was heard so far, and grows with the strike', () => {
  const levels = createLevels();
  for (let n = 1; n <= 10; n += 1) levels.add(n * EVERY, -60);
  const onset = 10 * EVERY + 0.06; // late in its first reading, which holds little of it
  assert.deepEqual([levels.rise(onset), levels.level(onset)], [null, null], 'nothing was heard of it yet');
  levels.add(11 * EVERY, -50);
  near(levels.rise(onset), 10, 1e-9, 'with its first reading');
  near(levels.level(onset), -50, 1e-9, 'and so loud');
  levels.add(12 * EVERY, -30);
  near(levels.rise(onset), 30, 1e-9, 'with its second');
  near(levels.level(onset), -30, 1e-9, 'as it is louder');
});

test('only what lies within 0.15 s of the strike is its own', () => {
  const quiet = fed([[-60, 10], -40, -40, -40, -20]);
  // 0.01 s after a reading began: the third after it begins 0.066 s and 0.141 s after the strike, the fourth 0.217 s after it.
  near(quiet.levels.rise(quiet.at(10) + 0.01), 20, 1e-9, 'a louder sound that comes later is another one');
  near(quiet.levels.level(quiet.at(10) + 0.01), -40, 1e-9, 'and it does not make this one louder');
  const early = fed([-10, -10, -10, -10, [-60, 4], -40]);
  near(early.levels.rise(early.at(8) + 0.01), 20, 1e-9, 'and what sounded more than a quarter of a second before it does not count');
});

test('in a room that is as loud as the piano a strike hardly stands out, and may lie below it', () => {
  const loud = fed([[-32, 12], -30, -31]);
  near(loud.levels.rise(loud.at(12) + 0.02), 2, 1e-9, 'steady noise');
  const word = fed([[-50, 8], -26, -24, -25, -25, -31, -33]);
  near(word.levels.rise(word.at(12) + 0.02), -6, 1e-9, 'a strike right after a loud syllable');
});

test('nothing is said about a strike with too few readings around it', () => {
  const levels = createLevels();
  assert.equal(levels.rise(0.1), null, 'no reading at all');
  levels.add(EVERY, -60);
  levels.add(2 * EVERY, -30);
  assert.equal(levels.rise(EVERY + 0.01), null, 'one before it');
  const { levels: some, at, end } = fed([[-60, 6], -30, -30]);
  near(some.rise(at(2) + 0.01), 0, 1e-9, 'two before it are enough');
  assert.equal(some.rise(end + 0.01), null, 'and none that holds it');
  assert.equal(some.rise(undefined), null, 'nor is anything known of a strike without a time');
  assert.equal(some.level(undefined), null);
  // How loud it was takes nothing but the reading that holds it.
  assert.equal(createLevels().level(0.1), null);
  near(levels.level(EVERY + 0.01), -30, 1e-9, 'with one reading before it');
  near(levels.level(0.01), -30, 1e-9, 'and with none: the first two, which begin less than 0.15 s after it');
  assert.equal(some.level(end + 0.01), null);
});

test('a pause in the readings is no room to stand out of', () => {
  const levels = createLevels();
  for (let n = 1; n <= 10; n += 1) levels.add(n * EVERY, -60);
  const from = 10 * EVERY + 4;
  levels.add(from, -30);
  levels.add(from + EVERY, -30);
  assert.equal(levels.rise(from - 0.01), null, 'what was heard four seconds before is not what it was struck into');
});

test('the room is as loud as the upper quarter of its readings', () => {
  // Talk: loud on the syllables and quiet between them.
  const talk = fed([-30, -31, -45, -50, -29, -48, -52, -30, -46, -49, -33, -47, -51, -44, -50, -48]);
  near(talk.levels.room(talk.end), -31, 1e-9, 'talk');
  const steady = fed([[-50, 40]]);
  near(steady.levels.room(steady.end), -50, 1e-9, 'a fan');
  const knock = fed([[-60, 36], -20, -30, [-60, 2]]);
  near(knock.levels.room(knock.end), -60, 1e-9, 'one knock is not the room');
});

test('the room is that of the seconds before the time asked for', () => {
  const { levels, at, end } = fed([[-30, 40], [-60, 40], [-25, 8]]);
  near(levels.room(at(80)), -60, 1e-9, 'three seconds, and not what came before them or after the time');
  near(levels.room(at(80), 6), -30, 1e-9, 'more of them when more are asked for');
  near(levels.room(end), -60, 1e-9, 'less than a quarter of the readings is loud');
});

test('nothing is said about the room before it was heard for about a second', () => {
  const { levels, at } = fed([[-50, 14]]);
  assert.equal(levels.room(at(11)), null);
  near(levels.room(at(12)), -50, 1e-9, 'twelve readings');
  assert.equal(createLevels().room(3), null, 'and never without readings');
});

test('what is older than the seconds asked for is forgotten', () => {
  const eight = fed([[-30, 60], [-60, 110]]);
  near(eight.levels.room(eight.end, 60), -60, 1e-9, 'eight seconds when nothing is said');
  const twenty = fed([[-30, 60], [-60, 110]], { seconds: 20 });
  near(twenty.levels.room(twenty.end, 60), -30, 1e-9, 'twenty when they are asked for');
});

test('a clock that begins anew takes its own readings alone', () => {
  const { levels } = fed([[-20, 40]], { from: 100 });
  for (let n = 1; n <= 12; n += 1) levels.add(n * EVERY, -60);
  levels.add(13 * EVERY, -30);
  near(levels.rise(12 * EVERY + 0.01), 30, 1e-9, 'a strike');
  near(levels.room(12 * EVERY), -60, 1e-9, 'the room');
});

test('reset forgets all', () => {
  const { levels, end } = fed([[-20, 40]]);
  levels.reset();
  assert.equal(levels.room(end), null);
  assert.equal(levels.rise(end - 0.1), null);
  assert.equal(levels.level(end - 0.1), null);
});

test('silence is a reading, and what is no number is none', () => {
  const { levels, at } = fed([[-120, 8], -40]);
  near(levels.rise(at(8) + 0.01), 80, 1e-9, 'out of silence');
  const odd = createLevels();
  for (const [time, level] of [[NaN, -50], [1, undefined], [undefined, -50], [1, -Infinity]]) odd.add(time, level);
  assert.equal(odd.room(2), null);
  for (let n = 1; n <= 12; n += 1) odd.add(n * EVERY, -50);
  near(odd.room(12 * EVERY), -50, 1e-9, 'and they left nothing behind');
});
