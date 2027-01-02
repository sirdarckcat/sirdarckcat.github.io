// What a person has played, kept in their browser (recordings.js): over boxes that work, are slow, fail, never answer, are full or
// have been changed by another tab, on a clock the test turns; and over the IndexedDB of a real browser.
// Run: node --test piano/tests/recordings.test.mjs      (the browser takes about ten seconds)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';

import { createRecordings, indexedTakesBox } from '../recordings.js';
import { createTakesBox, flawsIn, keptTake, noRoom } from './fixtures/boxes.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const MINUTE = 60e3; // ms
const never = () => new Promise(() => {});

// A moment of December 2026, on the clock on the wall.
const on = (day, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const TODAY = on(26);

// A recording as the app tells of it.
const recordOf = (more = {}) => ({
  id: 'take-1', song: 'own-a', at: TODAY, name: '', seconds: 84.5, bytes: 0, input: 'mic', mode: 'follow', hands: 'both', tempo: 1,
  transpose: 0, title: 'Chorus 1', steps: 52, confirmed: 46, wrong: 3, rounds: 1, worth: true, ...more,
});
// The same as the list has it: whether it was worth keeping is nobody's business any more.
const listedOf = (more = {}) => {
  const { worth, ...record } = recordOf(more);
  return record;
};

// The part `n` of a recording as a take hands it out: some seconds of sound and what else happened in them.
const partOf = (n, bytes = 1000) => ({
  sound: [{ frame: n * 240000, step: 2, count: bytes, peak: 0.25, data: new Uint8Array(bytes).fill(n + 1) }],
  strikes: [n * 5 + 0.25, n * 5 + 1.5],
  pages: [{ at: n * 5 + 0.25, step: n, message: null, lastAdvance: { step: n - 1, status: 'hit' } }],
});

// A clock that the test turns, so that nothing here waits for a real second.
function createClock() {
  const timers = new Map();
  let count = 0;
  const clock = {
    now: 0,
    later(run, ms) {
      count += 1;
      timers.set(count, { at: clock.now + ms, run });
      return count;
    },
    cancelLater: (id) => timers.delete(id),
    waiting: () => timers.size,
    // Lets everything run that does not wait for the clock.
    async settle() {
      for (let i = 0; i < 12; i++) await new Promise(setImmediate);
    },
    // Lets time pass, and everything run that was waiting for it.
    async wait(seconds) {
      const until = clock.now + seconds * 1000;
      await clock.settle();
      for (;;) {
        const [id, next] = [...timers].filter(([, timer]) => timer.at <= until).sort(([, a], [, b]) => a.at - b.at)[0] || [];
        if (!next) break;
        timers.delete(id);
        clock.now = Math.max(clock.now, next.at);
        next.run();
        await clock.settle();
      }
      clock.now = until;
    },
    // The device sleeps: nothing runs meanwhile, and when it wakes up the timers that are over come before everything else.
    sleep(seconds) {
      clock.now += seconds * 1000;
      const over = [...timers].filter(([, timer]) => timer.at <= clock.now).sort(([, a], [, b]) => a.at - b.at);
      for (const [id, { run }] of over) if (timers.delete(id)) run();
    },
  };
  return clock;
}

// The recordings of a page.
function createWorld({ box = createTakesBox(), date = TODAY, estimate, clock = createClock() } = {}) {
  const { later, cancelLater, settle, wait, sleep, waiting } = clock;
  const recordings = createRecordings({ box, later, cancelLater, date: () => date + clock.now, ...(estimate && { estimate }) });
  const world = {
    recordings,
    box,
    settle,
    wait,
    sleep,
    waiting,
    list: () => recordings.takes.map(({ id }) => id),
    // Writes some parts of a recording, five seconds each, and says what became of every one.
    async play(record, from, to) {
      const all = [];
      for (let n = from; n < to; n++) {
        all.push(await recordings.write(record, partOf(n)));
        await wait(5);
      }
      return all;
    },
    // Keeps a whole recording.
    async keep(more = {}, parts = 2) {
      const record = recordOf(more);
      const all = await world.play(record, 0, parts);
      return [...all, await recordings.end(record)];
    },
  };
  return world;
}

// What has become of a promise by now.
const stateOf = (promise) => Promise.race([promise.then(() => 'done', () => 'rejected'), new Promise((resolve) => {
  setImmediate(() => resolve('waiting'));
})]);

// Two tabs that are open at the same time, and what the list of the second one is after a look.
function twoTabs() {
  const [box, clock] = [createTakesBox(), createClock()];
  const [here, there] = [createWorld({ box, clock }), createWorld({ box: box.another(), clock })];
  const listThere = async () => {
    await there.recordings.refresh();
    return there.list();
  };
  return { here, there, listThere };
}

// Another visit, some minutes after the last one: that one was closed, or has just stopped (`crashed`).
async function revisit(world, { minutes = 5, crashed = false } = {}) {
  if (!crashed) world.recordings.destroy();
  const next = createWorld({ box: world.box.another(), date: TODAY + minutes * MINUTE });
  await next.recordings.refresh();
  return next;
}

// What is wrong in a box: see flawsIn.
const flawsOf = ({ records, parts }) => flawsIn([...records.values()], [...parts.keys()].map((key) => key.split(' ')));
const bytesIn = (box) => [...box.records.values()].reduce((sum, { bytes }) => sum + bytes, 0);
// What the browser says of its room where recordings may take so many bytes, and something else is there as well.
const roomFor = (box, bytes) => async () => ({ usage: bytesIn(box) + 700, quota: 2 * bytes + 700 });

describe('a recording is written while it is being made', () => {
  test('part by part; it is in no list before its end, and then it is there, here, in another tab and on the next visit', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    assert.equal(recordings.keeps, null);
    await recordings.refresh();
    assert.deepEqual([recordings.takes, recordings.bytes, recordings.keeps], [[], 0, true]);
    const there = createWorld({ box: box.another() });
    const made = recordOf({ seconds: 5, steps: 0, confirmed: 0, rounds: 0, worth: false });
    for (let n = 0; n < 3; n++) {
      assert.equal(await recordings.write({ ...made, seconds: 5 + 5 * n, worth: n > 1 }, partOf(n)), 'kept');
      assert.deepEqual([...box.parts.keys()], ['take-1 0', 'take-1 1', 'take-1 2'].slice(0, n + 1), 'it is written down at once');
      await there.recordings.refresh();
      assert.deepEqual([world.list(), recordings.bytes, there.list(), there.recordings.bytes], [[], 0, [], 0]);
      await world.wait(5);
    }
    assert.equal(await recordings.end(recordOf()), 'kept');
    const [take] = recordings.takes;
    assert.ok(take.bytes > 3000 && take.bytes < 4000, `${take.bytes} bytes`);
    assert.deepEqual(recordings.takes, [listedOf({ bytes: take.bytes })], 'as it was told at the end');
    assert.equal(recordings.bytes, take.bytes);
    assert.deepEqual(await recordings.parts('take-1'), [partOf(0), partOf(1), partOf(2)]);
    await there.recordings.refresh();
    const next = await revisit(world);
    for (const { recordings: others } of [there, next]) {
      assert.deepEqual([others.takes, others.bytes], [recordings.takes, take.bytes]);
      assert.deepEqual(await others.parts('take-1'), [partOf(0), partOf(1), partOf(2)]);
    }
  });

  test('a part costs one question that is about nothing else, however many recordings there are', async () => {
    const many = Array.from({ length: 300 }, (_, i) => keptTake(listedOf({ id: `take-old-${i}`, at: on(1) + i * MINUTE, bytes: 1e6 })));
    const world = createWorld({ box: createTakesBox(many) });
    await world.recordings.refresh();
    world.box.asked.length = 0;
    await world.play(recordOf(), 0, 3);
    await world.recordings.end(recordOf());
    assert.deepEqual(world.box.asked, ['write take-1 0', 'write take-1 1', 'write take-1 2', 'change take-1']);
    assert.equal(world.recordings.takes.length, 301);
  });

  test('two at once: the last chord of one still rings when the next one has begun', async () => {
    const world = createWorld();
    const { recordings } = world;
    const [one, two] = [recordOf(), recordOf({ id: 'take-2', at: TODAY + MINUTE })];
    const all = await Promise.all([
      recordings.write(one, partOf(0)), recordings.write(two, partOf(7)), recordings.write(one, partOf(1)), recordings.end(one),
      recordings.write(two, partOf(8)), recordings.end(two),
    ]);
    assert.deepEqual(all, Array(6).fill('kept'));
    assert.deepEqual(world.list(), ['take-2', 'take-1'], 'the newest first');
    assert.deepEqual(await recordings.parts('take-1'), [partOf(0), partOf(1)]);
    assert.deepEqual(await recordings.parts('take-2'), [partOf(7), partOf(8)]);
  });

  test('one that was not worth it goes, and all of it; where nothing was written yet nothing is asked', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.play(recordOf({ worth: false }), 0, 2);
    await recordings.drop('take-1');
    assert.deepEqual([box.records.size, box.parts.size, recordings.takes, recordings.bytes], [0, 0, [], 0]);
    assert.deepEqual([await recordings.write(recordOf(), partOf(2)), await recordings.end(recordOf())], ['failed', 'failed'], 'it is over');
    const asked = box.asked.length;
    await recordings.drop('take-2');
    assert.deepEqual([box.asked.length, box.records.size], [asked, 0]);
  });

  test('it is told of as it is at that moment: the same object may serve for the next one', async () => {
    const world = createWorld();
    const { recordings } = world;
    const told = recordOf();
    const all = [recordings.write(told, partOf(0)), recordings.end(told)];
    Object.assign(told, { id: 'take-2', at: TODAY + MINUTE, title: 'Bars 7 to 8' });
    all.push(recordings.write(told, partOf(1)), recordings.end(told));
    told.title = 'Chorus 3';
    assert.deepEqual(await Promise.all(all), Array(4).fill('kept'));
    assert.deepEqual(recordings.takes.map(({ id, title }) => [id, title]), [['take-2', 'Bars 7 to 8'], ['take-1', 'Chorus 1']]);
  });

  test('what has no place to be is refused with its first part, and nothing that is there is touched', async () => {
    const world = createWorld({ box: createTakesBox([keptTake(listedOf({ id: 'take-old', at: on(1) }), [partOf(7), partOf(8)])]) });
    const { recordings, box } = world;
    await recordings.refresh();
    await world.keep();
    await createWorld({ box: box.another() }).play(recordOf({ id: 'take-theirs' }), 0, 3);
    const before = structuredClone([box.records, box.parts]);
    const fatesOf = async (record) => [
      await recordings.write(record, partOf(0)), await recordings.write(record, partOf(1)), await recordings.end(record),
    ];
    const refused = Array(3).fill('failed');
    assert.equal(await recordings.write(recordOf(), partOf(2)), 'failed', 'it is complete');
    for (const id of ['take-old', 'take-9']) assert.equal(await recordings.end(recordOf({ id })), 'failed', 'none of it was written here');
    for (const id of ['take-old', 'take-theirs']) assert.deepEqual(await fatesOf(recordOf({ id })), refused, 'the id is not free');
    for (const [i, song] of ['', undefined, 'Not An Id'].entries()) {
      assert.deepEqual(await fatesOf(recordOf({ id: `take-${i + 3}`, song })), refused, 'it has no song');
    }
    assert.deepEqual(await fatesOf(undefined), refused);
    assert.deepEqual([[box.records, box.parts], recordings.keeps], [before, true]);
    for (const id of ['take-old', 'take-theirs']) await recordings.drop(id);
    await recordings.refresh();
    assert.deepEqual([box.records, box.parts], before, 'nor when it is dropped, nor by a look');
    // Nor is it touched where the box fails before it can say that the id is not free.
    const next = createWorld({ box: box.another() });
    next.box.trouble = (line) => (line.startsWith('write') ? Promise.reject(new Error('Not now.')) : null);
    assert.equal(await next.recordings.write(recordOf(), partOf(0)), 'failed');
    next.box.trouble = null;
    await next.recordings.refresh();
    assert.deepEqual([box.records, box.parts], before);
  });

  test('a part that was written although the box said otherwise is written once more, and counts once', async () => {
    const [world, sound] = [createWorld(), createWorld()];
    const { box } = world;
    const { change } = box;
    let count = 0;
    box.change = async (...rest) => {
      const value = await change(...rest);
      count += 1;
      if (count % 2) throw new Error('The connection was lost.');
      return value;
    };
    assert.deepEqual([await world.keep(), await sound.keep()], Array(2).fill(['kept', 'kept', 'kept']));
    assert.deepEqual([count, world.recordings.bytes, flawsOf(box)], [6, sound.recordings.bytes, []]);
  });

  test('its size is that of its sound, and a fair guess at the rest', async () => {
    const world = createWorld();
    const results = Array.from({ length: 40 }, (_, step) => (
      { step, status: 'hit', offset: step % 3 ? -0.0125 * step : null, wrong: 0, unclear: 1 }));
    const talkative = {
      from: 12.5, sound: [], strikes: Array.from({ length: 200 }, (_, i) => i / 3), text: 'Bars 7 to 8, both hands', isLoop: true,
      pages: Array.from({ length: 30 }, (_, i) => (
        { at: i / 7, step: i, message: 'Play it once more.', range: { from: 0, to: 51 }, results })),
      pcm: new Int16Array(500), whole: new ArrayBuffer(300), nothing: undefined, none: null,
    };
    const buffer = new ArrayBuffer(5000);
    const views = [new Uint8Array(buffer, 0, 10), new Uint8Array(buffer, 10, 20)]; // two small windows: the whole of it is written, once
    talkative.itself = talkative; // what is there twice is written once
    const wordy = { text: 'Play it once more. '.repeat(100) };
    const named = Array.from({ length: 100 }, () => ({ isWorthPlayingAgain: true }));
    for (const [i, part] of [talkative, partOf(3, 24758), partOf(3, 0), views, wordy, named, {}, null].entries()) {
      const id = `take-${i}`;
      assert.equal(await world.recordings.write(recordOf({ id }), part), 'kept');
      const { bytes } = world.box.records.get(id);
      const real = part === views ? 5000 : v8.serialize(part).length; // as Chromium writes it
      assert.ok(bytes > 0.75 * real && bytes < 1.5 * real + 40, `${i}: ${bytes} bytes were counted, ${real} are written`);
    }
  });
});

describe('what a page that is gone has left unfinished', () => {
  test('worth keeping, it is in the list like any other as soon as nothing was written for a minute', async () => {
    const world = createWorld();
    await world.play(recordOf({ worth: false }), 0, 1);
    await world.play(recordOf({ seconds: 10, confirmed: 5, rounds: 0 }), 1, 3); // and then its power is gone, five seconds later
    const next = await revisit(world, { minutes: 0.5, crashed: true });
    assert.deepEqual([next.list(), next.box.records.size], [[], 1], 'it may be going on in another tab');
    await next.wait(39);
    await next.recordings.refresh();
    assert.deepEqual(next.list(), []);
    await next.wait(2);
    await next.recordings.refresh();
    const [take] = next.recordings.takes;
    assert.deepEqual(next.recordings.takes, [listedOf({ seconds: 10, confirmed: 5, rounds: 0, bytes: take.bytes })]);
    assert.deepEqual(await next.recordings.parts('take-1'), [partOf(0), partOf(1), partOf(2)]);
    const third = await revisit(world, { crashed: true });
    assert.deepEqual(third.recordings.takes, next.recordings.takes, 'and so does the first look of a later visit');
  });

  test('not worth keeping, it is gone, with its parts', async () => {
    const world = createWorld();
    await world.keep({ id: 'take-0' });
    await world.play(recordOf({ worth: false }), 0, 3);
    const next = await revisit(world, { crashed: true });
    assert.deepEqual([next.list(), next.box.records.size, next.box.parts.size], [['take-0'], 1, 2]);
  });

  test('the clock of the device was put back meanwhile: it is no reason to wait for hours', async () => {
    const world = createWorld();
    await world.play(recordOf(), 0, 2);
    assert.deepEqual((await revisit(world, { minutes: -120, crashed: true })).list(), ['take-1']);
  });

  test('one that is said to rest is in the list of every other page at once, and goes on all the same if somebody plays on', async () => {
    const world = createWorld();
    const { recordings } = world;
    await world.play(recordOf(), 0, 2);
    const there = await revisit(world, { minutes: 0.2, crashed: true });
    const listThere = async () => {
      await there.recordings.refresh();
      return there.list();
    };
    assert.deepEqual(await listThere(), [], 'it is being played');
    await recordings.rest('take-1');
    await recordings.refresh();
    assert.deepEqual([world.list(), await listThere()], [[], ['take-1']]);
    assert.deepEqual(await there.recordings.parts('take-1'), [partOf(0), partOf(1)]);
    await recordings.rest('take-1');
    assert.deepEqual([await world.play(recordOf(), 2, 3), await listThere()], [['kept'], []]);
    await recordings.rest('take-1');
    assert.equal(await recordings.end(recordOf({ seconds: 90 })), 'kept');
    assert.deepEqual([world.list(), await listThere()], [['take-1'], ['take-1']]);
    assert.deepEqual(await there.recordings.parts('take-1'), [partOf(0), partOf(1), partOf(2)]);
  });

  test('to rest says nothing of one that is not worth keeping yet, that is complete, or that is not there', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await recordings.rest('take-1');
    await world.keep({ id: 'take-0' });
    const { asked } = box;
    asked.length = 0;
    await recordings.rest('take-0');
    assert.deepEqual(asked, []);
    await world.play(recordOf({ worth: false }), 0, 1);
    await recordings.rest('take-1');
    const there = await revisit(world, { minutes: 0.2, crashed: true });
    assert.deepEqual([there.list(), box.records.size], [['take-0'], 2], 'its page may still go on with it');
    assert.deepEqual([await world.play(recordOf(), 1, 3), await recordings.end(recordOf())], [['kept', 'kept'], 'kept']);
  });

  test('one that somebody goes on with, or still waits at, is left alone, though nothing is written of it', async () => {
    const { here, there, listThere } = twoTabs();
    const { recordings, box } = here;
    await here.play(recordOf(), 0, 2);
    for (let i = 0; i < 4; i++) {
      await here.wait(30);
      await recordings.wake('take-1');
      await here.wait(30);
      assert.deepEqual(await listThere(), []);
    }
    await recordings.rest('take-1');
    assert.deepEqual(await listThere(), ['take-1']);
    assert.equal(await there.recordings.rename('take-1', 'Before lunch'), true);
    await recordings.wake('take-1');
    assert.deepEqual([await listThere(), here.list()], [[], []], 'it goes on');
    assert.equal(await recordings.end(recordOf()), 'kept');
    assert.deepEqual([recordings.takes[0].name, await listThere()], ['Before lunch', ['take-1']]);
    // Of one that is complete, or not there, there is nothing to say.
    box.asked.length = 0;
    await recordings.wake('take-1');
    await recordings.wake('take-2');
    assert.deepEqual([here.list(), box.asked], [['take-1'], []]);
    await here.play(recordOf({ id: 'take-3' }), 0, 1);
    await there.recordings.refresh();
    for (const map of [box.records, box.parts]) map.clear();
    await recordings.wake('take-3');
    assert.deepEqual([box.records.size, await here.play(recordOf({ id: 'take-3' }), 1, 2)], [0, ['failed']], 'somebody has deleted it');
  });

  test('a box that does not write down that one rests costs nothing of it', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.play(recordOf(), 0, 2);
    box.trouble = (line) => (line === 'change take-1' ? Promise.reject(new Error('Not now.')) : null);
    await recordings.rest('take-1');
    box.trouble = null;
    assert.deepEqual([await world.play(recordOf(), 2, 3), await recordings.end(recordOf())], [['kept'], 'kept']);
    assert.deepEqual([world.list(), recordings.keeps], [['take-1'], true]);
  });

  test('one that only rests is left alone by its own page, though it is not worth keeping yet', async () => {
    const world = createWorld();
    await world.play(recordOf({ worth: false }), 0, 1);
    await world.wait(300);
    await world.recordings.refresh();
    assert.deepEqual([await world.play(recordOf(), 1, 3), await world.recordings.end(recordOf())], [['kept', 'kept'], 'kept']);
    assert.deepEqual(await world.recordings.parts('take-1'), [partOf(0), partOf(1), partOf(2)]);
  });

  test('one that rested so long that another tab has ended it goes on all the same, whole, and under the name it got', async () => {
    const world = createWorld();
    const { recordings } = world;
    await world.play(recordOf(), 0, 2);
    await world.wait(300);
    const there = await revisit(world, { crashed: true });
    assert.deepEqual(there.list(), ['take-1']);
    assert.equal(await there.recordings.rename('take-1', 'Before lunch'), true);
    await recordings.refresh();
    assert.deepEqual(world.list(), [], 'here it is still being made');
    assert.deepEqual(await world.play(recordOf(), 2, 4), ['kept', 'kept']);
    await there.recordings.refresh();
    assert.deepEqual(there.list(), []);
    assert.equal(await recordings.end(recordOf({ seconds: 90 })), 'kept');
    const [{ name, seconds }] = recordings.takes;
    assert.deepEqual([name, seconds, (await recordings.parts('take-1')).length], ['Before lunch', 90, 4]);
  });

  test('one that got a name there stays, whatever becomes of the rest of it: a name is a promise', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.play(recordOf(), 0, 2);
    await world.wait(300);
    const there = await revisit(world, { crashed: true });
    await there.recordings.rename('take-1', 'Before lunch');
    assert.deepEqual(await world.play(recordOf(), 2, 3), ['kept']);
    box.trouble = (line) => (line.startsWith('write') ? Promise.reject(new Error('The disk is broken.')) : null);
    assert.deepEqual([await recordings.write(recordOf(), partOf(3)), await recordings.end(recordOf())], ['failed', 'failed']);
    await there.recordings.refresh();
    for (const { takes } of [recordings, there.recordings]) assert.deepEqual(takes.map(({ name }) => name), ['Before lunch']);
    assert.deepEqual(await recordings.parts('take-1'), [partOf(0), partOf(1), partOf(2)], 'as far as it was written');
  });

  test('one that another tab has removed while it rested cannot go on, and nothing of it stays behind', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.play(recordOf({ worth: false }), 0, 1);
    await world.wait(300);
    await revisit(world, { crashed: true });
    assert.equal(box.records.size, 0);
    assert.deepEqual(await world.play(recordOf(), 1, 3), ['failed', 'failed']);
    assert.equal(await recordings.end(recordOf()), 'failed');
    assert.deepEqual([recordings.takes, box.records.size, box.parts.size, recordings.keeps], [[], 0, 0, true]);
    assert.deepEqual(await world.keep({ id: 'take-2' }), ['kept', 'kept', 'kept'], 'the next one is a new beginning');
  });
});

describe('a part that is not kept costs no more than a crash at that moment would', () => {
  // What is told with the part `n` of a recording that grows: from its second part on it is worth keeping.
  const told = (n) => recordOf({ seconds: 5 * n + 5, confirmed: 4 * n, worth: n > 0 });
  const refuseParts = (box) => {
    box.trouble = (line) => (line.startsWith('write') ? Promise.reject(new Error('Not now.')) : null);
  };
  const refuseToTidy = (box) => {
    box.trouble = (line) => (line === 'revise' ? Promise.reject(new Error('Not now.')) : null);
  };

  test('what was written is in the list at once, as its last part told of it: the same as a crash would have left', async () => {
    const [world, other] = [createWorld(), createWorld()];
    for (const { recordings } of [world, other]) {
      for (let n = 0; n < 4; n++) assert.equal(await recordings.write(told(n), partOf(n)), 'kept');
    }
    const { recordings, box } = world;
    refuseParts(box);
    assert.equal(await recordings.write(told(4), partOf(4)), 'failed');
    box.trouble = null;
    assert.deepEqual([await recordings.write(told(5), partOf(5)), await recordings.end(told(5))], ['failed', 'failed'], 'it is over');
    const [{ bytes }] = recordings.takes;
    assert.deepEqual(recordings.takes, [listedOf({ seconds: 20, confirmed: 12, bytes })]);
    assert.deepEqual(await recordings.parts('take-1'), [0, 1, 2, 3].map((n) => partOf(n)));
    const crashed = await revisit(other, { crashed: true });
    assert.deepEqual([crashed.recordings.takes, crashed.box.records, crashed.box.parts], [recordings.takes, box.records, box.parts]);
  });

  test('what was not worth keeping when its last part was written goes, as it would after a crash', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep({ id: 'take-0' });
    assert.equal(await recordings.write(told(0), partOf(0)), 'kept');
    refuseParts(box);
    assert.equal(await recordings.write(told(1), partOf(1)), 'failed', 'with this one it would have been worth it');
    assert.deepEqual([world.list(), box.records.size, box.parts.size], [['take-0'], 1, 2]);
  });

  test('no more room in the middle of one, and nothing that may go for it: it stays as far as it was written', async () => {
    const box = createTakesBox([keptTake(listedOf({ id: 'take-named', name: 'Mine', at: on(1), bytes: 3000 }))]);
    box.trouble = (line) => {
      if (/^write|^change/.test(line) && bytesIn(box) > 6000) throw noRoom();
    };
    const world = createWorld({ box });
    await world.recordings.refresh();
    assert.deepEqual(await world.play(recordOf(), 0, 5), ['kept', 'kept', 'kept', 'full', 'full']);
    assert.deepEqual([world.list(), world.recordings.keeps, flawsOf(box)], [['take-1', 'take-named'], true, []]);
    assert.deepEqual(await world.recordings.parts('take-1'), [partOf(0), partOf(1), partOf(2)]);
  });

  test('where the box does nothing at that moment, what was written is in the list after the next look, in every tab', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    const there = createWorld({ box: box.another() });
    await world.play(recordOf(), 0, 3);
    box.trouble = () => Promise.reject(new Error('Not now.'));
    assert.equal(await recordings.write(recordOf(), partOf(3)), 'failed');
    assert.deepEqual([world.list(), recordings.keeps, box.records.get('take-1').making > 0], [[], false, true]);
    box.trouble = null;
    await there.recordings.refresh();
    assert.deepEqual(there.list(), [], 'there nobody knows yet that it is over');
    await recordings.refresh();
    assert.deepEqual([world.list(), recordings.keeps], [['take-1'], true]);
    await there.recordings.refresh();
    assert.deepEqual([there.list(), await there.recordings.parts('take-1')], [['take-1'], [partOf(0), partOf(1), partOf(2)]]);
  });

  test('what is dropped goes, though it was worth keeping: at once, or with the next look where the box does not do it now', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep({ id: 'take-0' });
    await world.play(recordOf(), 0, 2);
    await recordings.drop('take-1');
    assert.deepEqual([world.list(), box.records.size, box.parts.size], [['take-0'], 1, 2]);
    await world.play(recordOf({ id: 'take-2' }), 0, 2);
    refuseToTidy(box);
    await recordings.drop('take-2');
    assert.deepEqual([world.list(), box.records.size], [['take-0'], 2], 'it is still there, and in no list');
    box.trouble = null;
    await recordings.refresh();
    assert.deepEqual([world.list(), box.records.size, box.parts.size], [['take-0'], 1, 2]);
  });

  test('one that had to stop can still be dropped, also by somebody who has not heard yet that it had to', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep({ id: 'take-0' });
    const nothingIsLeft = () => assert.deepEqual([world.list(), box.records.size, box.parts.size], [['take-0'], 1, 2]);
    // Two parts of a recording are kept; the next one will not be.
    const begin = async (id) => {
      const record = recordOf({ id, at: on(27) });
      box.trouble = null;
      assert.deepEqual(await world.play(record, 0, 2), ['kept', 'kept']);
      refuseParts(box);
      return record;
    };
    assert.equal(await recordings.write(await begin('take-1'), partOf(2)), 'failed');
    assert.deepEqual(world.list(), ['take-1', 'take-0']);
    await recordings.drop('take-1');
    nothingIsLeft();
    // In one breath with the part that fails.
    const record = await begin('take-2');
    const [fate] = await Promise.all([recordings.write(record, partOf(2)), recordings.drop('take-2')]);
    assert.equal(fate, 'failed');
    nothingIsLeft();
    // At a moment when the box does not do it.
    assert.equal(await recordings.write(await begin('take-3'), partOf(2)), 'failed');
    refuseToTidy(box);
    await recordings.drop('take-3');
    assert.deepEqual(world.list(), ['take-3', 'take-0']);
    box.trouble = null;
    await recordings.refresh();
    nothingIsLeft();
    // What is complete is dropped by nobody.
    await recordings.drop('take-0');
    await recordings.refresh();
    nothingIsLeft();
  });

  // The first part of a recording is written, but the answer comes too late for anybody to know.
  async function beginLate({ recordings, box, wait, settle }, id) {
    let go;
    box.trouble = (line) => (line.startsWith('write') ? new Promise((resolve) => { go = resolve; }) : null);
    const part = recordings.write(recordOf({ id }), partOf(0));
    await wait(11);
    assert.equal(await part, 'failed');
    box.trouble = null;
    go();
    await settle();
    assert.equal(box.records.get(id).parts, 1);
  }

  test('a first part that was written though nobody could say so: it stays if it is worth it, and goes if it was dropped', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    for (const id of ['take-1', 'take-2']) await beginLate(world, id);
    await recordings.drop('take-2');
    await recordings.refresh();
    assert.deepEqual([world.list(), box.records.size, box.parts.size], [['take-1'], 1, 1]);
    await recordings.drop('take-1');
    assert.deepEqual([world.list(), box.records.size, box.parts.size], [[], 0, 0], 'it is in the list by now, and goes all the same');
  });

  test('one that was dropped and could not be removed goes with the next look, though another tab has ended it meanwhile', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await beginLate(world, 'take-1');
    await world.play(recordOf({ id: 'take-2' }), 0, 2);
    refuseToTidy(box);
    for (const id of ['take-1', 'take-2']) await recordings.drop(id);
    await world.wait(61);
    const there = await revisit(world, { crashed: true });
    assert.deepEqual(new Set(there.list()), new Set(['take-1', 'take-2']), 'there nobody knows that it was dropped');
    box.trouble = null;
    await recordings.refresh();
    assert.deepEqual([world.list(), box.records.size, box.parts.size], [[], 0, 0]);
  });

  test('a name is a promise here as well: one that has got one in another tab stays when it is dropped', async () => {
    const world = createWorld();
    await world.play(recordOf(), 0, 2);
    await world.wait(300);
    const there = await revisit(world, { crashed: true });
    await there.recordings.rename('take-1', 'Before lunch');
    assert.deepEqual(await world.play(recordOf(), 2, 3), ['kept']);
    await world.recordings.drop('take-1');
    assert.deepEqual(world.recordings.takes.map(({ name }) => name), ['Before lunch']);
    assert.deepEqual(await world.recordings.parts('take-1'), [partOf(0), partOf(1), partOf(2)]);
    const asked = world.box.asked.length;
    await world.recordings.refresh();
    assert.deepEqual([world.list(), world.box.asked.length - asked], [['take-1'], 1], 'and a look finds nothing to do about it');
  });
});

describe('room', () => {
  const kept = (more, parts) => keptTake(listedOf({ bytes: 1000, ...more }), parts);
  // The size of a part that is a little less than one of those above.
  const PART = { data: new Uint8Array(900) };

  test('they go one by one: the oldest that is not the last of its song and day, then the oldest; one with a name never', async () => {
    const box = createTakesBox([
      kept({ id: 'take-b1', song: 'own-b', at: on(1, 9) }),
      kept({ id: 'take-a1', at: on(1, 10) }),
      kept({ id: 'take-a2', at: on(1, 11) }),
      kept({ id: 'take-a3', at: on(2) }),
      kept({ id: 'take-a4', at: on(3, 8), name: 'By heart' }),
      kept({ id: 'take-a5', at: on(3, 20) }),
    ]);
    const world = createWorld({ box, estimate: roomFor(box, 6000) });
    const { recordings } = world;
    await recordings.refresh();
    assert.deepEqual([recordings.limit, recordings.bytes], [6000, 6000]);
    const gone = [];
    let left = world.list();
    for (let n = 0; n < 5; n++) {
      assert.equal(await recordings.write(recordOf(), PART), 'kept');
      gone.push(...left.filter((id) => !world.list().includes(id)));
      left = world.list();
      assert.ok(bytesIn(box) <= 6000);
      assert.deepEqual(flawsOf(box), []);
    }
    assert.deepEqual(gone, ['take-a1', 'take-a5', 'take-b1', 'take-a2', 'take-a3']);
    // Now only the one with a name is there: the new one gives way to it, and stays as far as it has come.
    assert.equal(await recordings.write(recordOf(), PART), 'full');
    assert.deepEqual([await recordings.write(recordOf(), PART), await recordings.end(recordOf())], ['full', 'full']);
    assert.deepEqual([world.list(), recordings.bytes, box.records.size, box.parts.size], [['take-1', 'take-a4'], 5550, 2, 6]);
    assert.deepEqual(await world.keep({ id: 'take-2' }), ['kept', 'kept', 'kept'], 'a shorter one has room');
    assert.deepEqual(world.list(), ['take-2', 'take-a4'], 'the one that had to stop has gone for it, like any other');
  });

  test('where one is not enough several go, and after each of them it is counted anew what is left of a day', async () => {
    const times = [[1, 9], [2, 9], [2, 10], [2, 11]];
    const box = createTakesBox(times.map(([day, hour]) => kept({ id: `take-${day}-${hour}`, at: on(day, hour) })));
    const world = createWorld({ box, estimate: roomFor(box, 4000) });
    await world.recordings.refresh();
    assert.equal(await world.recordings.write(recordOf(), { data: new Uint8Array(2900) }), 'kept');
    assert.deepEqual(world.list(), ['take-2-11'], 'two of the 2nd, and then the one of the 1st, which is the older of those left');
  });

  test('a day is a day on the clock on the wall, wherever that hangs', async (t) => {
    const zone = process.env.TZ;
    t.after(() => {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    });
    const times = {
      a: '2026-12-02T06:00Z', b: '2026-12-02T10:30Z', c: '2026-12-02T23:00Z', d: '2026-12-03T03:00Z', e: '2026-12-03T12:00Z',
    };
    // In Greenwich the first of them goes; in Los Angeles that is alone on the evening of the 1st, and in Auckland a day begins at
    // eleven in the morning.
    for (const [name, first] of [['Europe/London', 'a'], ['America/Los_Angeles', 'b'], ['Pacific/Auckland', 'c']]) {
      process.env.TZ = name;
      const all = Object.entries(times).filter(([id]) => name !== 'Pacific/Auckland' || id !== 'a');
      const box = createTakesBox(all.map(([id, at]) => kept({ id: `take-${id}`, at: Date.parse(at) })));
      const world = createWorld({ box, estimate: roomFor(box, all.length * 1000) });
      await world.recordings.refresh();
      await world.recordings.write(recordOf(), PART);
      const gone = all.map(([id]) => id).filter((id) => !box.records.has(`take-${id}`));
      assert.deepEqual(gone, [first], name);
    }
  });

  test('where all that may go would not be enough, nothing goes', async () => {
    const box = createTakesBox([kept({ id: 'take-named', name: 'Mine', bytes: 5000 }), kept({ id: 'take-old', at: on(1), bytes: 500 })]);
    const world = createWorld({ box, estimate: roomFor(box, 6000) });
    await world.recordings.refresh();
    assert.equal(await world.recordings.write(recordOf(), { data: new Uint8Array(1200) }), 'full');
    assert.deepEqual([world.list(), box.records.size, box.parts.size], [['take-named', 'take-old'], 2, 2]);
    assert.equal(world.recordings.keeps, true, 'there is no room, but the box does what it should');
  });

  test('500 MB in all, and half of what is free where the browser has less; what they take themselves is as good as free', async () => {
    const box = createTakesBox([kept({ id: 'take-old', bytes: 100e6 })]);
    const limitWith = async (estimate) => {
      const world = createWorld({ box: box.another(), estimate });
      const looking = world.recordings.refresh();
      await world.wait(4);
      assert.equal(await stateOf(looking), 'done');
      return world.recordings.limit / 1e6;
    };
    assert.equal(await limitWith(async () => ({ usage: 150e6, quota: 10e9 })), 500);
    assert.equal(await limitWith(async () => ({ usage: 150e6, quota: 650e6 })), 300);
    assert.equal(await limitWith(async () => ({ usage: 650e6, quota: 640e6 })), 45);
    assert.equal(await limitWith(async () => ({ usage: 950e6, quota: 640e6 })), 0);
    const throwing = () => {
      throw new Error('no');
    };
    const odd = [undefined, never, () => Promise.reject(new Error('no')), throwing, () => null, async () => ({}), async () => 7];
    for (const estimate of odd) assert.equal(await limitWith(estimate), 500, String(estimate));
  });

  test('the limit is found out with every look', async () => {
    const box = createTakesBox([1, 2, 3].map((day) => kept({ id: `take-of-${day}`, at: on(day) })));
    let most = 6000;
    const world = createWorld({ box, estimate: () => roomFor(box, most)() });
    await world.recordings.refresh();
    assert.equal(world.recordings.limit, 6000);
    most = 3000; // something else has taken half of it
    await world.recordings.refresh();
    assert.equal(world.recordings.limit, 3000);
    assert.equal(await world.recordings.write(recordOf(), PART), 'kept');
    assert.deepEqual(world.list(), ['take-of-3', 'take-of-2']);
  });

  test('a look that does not come off says nothing about the limit: nothing goes for that', async () => {
    const box = createTakesBox(Array.from({ length: 10 }, (_, i) => kept({ id: `take-of-${i}`, at: on(i + 1) })));
    const world = createWorld({ box, estimate: roomFor(box, 12000) });
    box.trouble = (line) => (line === 'list' ? Promise.reject(new Error('Not now.')) : null);
    await world.recordings.refresh();
    box.trouble = null;
    const [, fate] = await Promise.all([world.recordings.refresh(), world.recordings.write(recordOf(), PART)]);
    assert.deepEqual([fate, box.records.size, world.recordings.limit], ['kept', 11, 12000]);
  });

  test('the limit holds for whole recordings, one after another; one longer than all there may be stays as far as it got', async () => {
    const box = createTakesBox();
    const world = createWorld({ box, estimate: roomFor(box, 10000) });
    const { recordings } = world;
    await recordings.refresh();
    for (let i = 0; i < 12; i++) {
      assert.deepEqual(await world.keep({ id: `take-${i}`, at: on(1 + i) }), ['kept', 'kept', 'kept']);
      assert.ok(bytesIn(box) <= 10000);
    }
    assert.deepEqual(world.list(), ['take-11', 'take-10', 'take-9', 'take-8']);
    const all = await world.play(recordOf({ id: 'take-long', at: on(20) }), 0, 12);
    assert.deepEqual([all[7], all[11], all.indexOf('full')], ['kept', 'full', 8]);
    assert.deepEqual([world.list(), box.records.size, box.parts.size, bytesIn(box) <= 10000], [['take-long'], 1, 8, true]);
    assert.deepEqual(await recordings.parts('take-long'), [0, 1, 2, 3, 4, 5, 6, 7].map((n) => partOf(n)));
  });

  test('what is being made goes for nobody, here or in another tab, and it counts', async () => {
    const box = createTakesBox([kept({ id: 'take-old', at: on(1) })]);
    const estimate = roomFor(box, 4000);
    const [here, there] = [createWorld({ box, estimate }), createWorld({ box: box.another(), estimate })];
    const theirs = recordOf({ id: 'take-theirs' });
    assert.equal(await there.recordings.write(theirs, PART), 'kept');
    await here.recordings.refresh();
    assert.deepEqual([here.recordings.bytes, bytesIn(box) > 1900], [1000, true]);
    assert.deepEqual([await here.recordings.write(recordOf(), PART), await here.recordings.write(recordOf(), PART)], ['kept', 'kept']);
    assert.deepEqual(here.list(), ['take-old']);
    assert.equal(await here.recordings.write(recordOf(), PART), 'kept');
    assert.deepEqual([here.list(), box.records.has('take-theirs')], [[], true]);
    assert.equal(await here.recordings.write(recordOf(), PART), 'full');
    assert.equal(await there.recordings.end(theirs), 'kept');
  });

  test('another tab has named the oldest and deleted others: the one with the name stays, and nothing goes in vain', async () => {
    const box = createTakesBox([1, 2, 3, 4].map((day) => kept({ id: `take-${day}`, at: on(day) })));
    const world = createWorld({ box, estimate: roomFor(box, 4000) });
    const there = createWorld({ box: box.another() });
    await world.recordings.refresh();
    await there.recordings.rename('take-1', 'The first one');
    assert.equal(await world.recordings.write(recordOf({ id: 'take-new' }), PART), 'kept');
    assert.deepEqual(world.list(), ['take-4', 'take-3', 'take-1']);
    await there.recordings.forget(['take-4']);
    assert.equal(await world.recordings.write(recordOf({ id: 'take-new' }), PART), 'kept');
    assert.deepEqual(world.list(), ['take-3', 'take-1'], 'there was room already');
  });

  test('there are a thousand at most without a name, for with very many the list could not be read in time', async () => {
    const all = Array.from({ length: 1010 }, (_, i) => kept({ id: `take-${i}`, at: on(1) + i * MINUTE, name: i < 5 ? 'Mine' : '' }));
    const world = createWorld({ box: createTakesBox([kept({ id: 'take-of-november', at: on(-20) }), ...all]) });
    const { recordings, box } = world;
    await recordings.refresh();
    const there = [...box.records.keys()];
    assert.deepEqual([there.length, there.slice(0, 7).join()], [1005, 'take-of-november,take-0,take-1,take-2,take-3,take-4,take-11']);
    assert.deepEqual([world.list().length, flawsOf(box)], [1005, []]);
    box.asked.length = 0;
    await recordings.refresh();
    assert.deepEqual(box.asked, ['list'], 'and then none goes');
  });

  // A browser that has less room than it says: parts are refused where there is more than `bytes` with them.
  const refuseAbove = (box, bytes) => {
    box.trouble = (line) => {
      if (/^write|^change/.test(line) && bytesIn(box) + PART.data.length > bytes) throw noRoom();
    };
  };

  test('the browser refuses before the limit is reached: then as well others go, but for those with a name', async () => {
    const box = createTakesBox([1, 2, 3, 4, 5].map((day) => kept({ id: `take-of-${day}`, at: on(day), name: day === 2 ? 'Mine' : '' })));
    refuseAbove(box, 6000);
    const world = createWorld({ box });
    const { recordings } = world;
    await recordings.refresh();
    const seen = [];
    for (let n = 0; n < 5; n++) seen.push(await recordings.write(recordOf(), PART), world.list().length);
    assert.deepEqual(seen, ['kept', 5, 'kept', 3, 'kept', 1, 'kept', 1, 'kept', 1]);
    assert.equal(await recordings.end(recordOf()), 'full', 'for the last word there is no room either');
    assert.deepEqual([world.list(), recordings.keeps, flawsOf(box)], [['take-of-2'], true, []]);
  });

  test('for a large part that is refused no more go than it takes, or nearly', async () => {
    const box = createTakesBox([1, 2, 3].map((day) => kept({ id: `take-of-${day}`, at: on(day), bytes: 400e3 })));
    refuseAbove(box, 0.7e6);
    const world = createWorld({ box });
    await world.recordings.refresh();
    assert.equal(await world.recordings.write(recordOf(), { data: new Uint8Array(500e3) }), 'kept');
    assert.deepEqual(world.list(), ['take-of-3']);
  });

  test('from then on something stays free for the songs, as long as others can go for that; what is being made goes on', async () => {
    const days = Array.from({ length: 40 }, (_, i) => i);
    // Forty recordings of a megabyte leave five free, forty of a tenth of that a quarter of what they had.
    for (const [bytes, leftFree, others] of [[1e6, 5e6, [40, 39, 32, 32]], [1e5, 0.9e6, [40, 38, 27, 26]]]) {
      const box = createTakesBox(days.map((day) => kept({ id: `take-of-${day}`, at: on(1) + day * 1440 * MINUTE, bytes })));
      const part = { data: new Uint8Array(bytes / 2) };
      const free = () => 40.7 * bytes - bytesIn(box); // the browser says something else
      box.trouble = (line) => {
        if (/^write|^change/.test(line) && free() < bytes / 2) throw noRoom();
      };
      const world = createWorld({ box, estimate: async () => ({ usage: bytesIn(box), quota: 10e9 }) });
      const { recordings } = world;
      await recordings.refresh();
      assert.equal(recordings.limit, 500e6);
      const seen = [];
      let asked = box.asked.length;
      while (seen.length < 99 && (await recordings.write(recordOf(), part)) === 'kept') {
        seen.push({ left: world.list().length, room: free(), limit: recordings.limit, asked: box.asked.length - asked });
        if (seen.length === 9) await recordings.refresh();
        asked = box.asked.length;
      }
      assert.deepEqual(seen.slice(0, 4).map(({ left }) => left), others, 'when it is known to be of use');
      for (const { room, limit } of seen.slice(2, 50)) {
        assert.ok(room > leftFree && limit < 40 * bytes - leftFree, `${room} bytes are free, the limit is ${limit}`);
      }
      assert.deepEqual([seen.length, seen.at(-1).left], [81, 0], 'it is over when the browser has really no more');
      assert.ok(seen.filter(({ left }) => !left).slice(1).every((one) => one.asked === 1), 'where none can go none is looked for');
    }
  });

  test('a song needs room: as many go as it takes, but none where that is not enough or has been of no use', async () => {
    const days = [1, 2, 3, 4, 5, 6];
    const box = createTakesBox(days.map((day) => kept({ id: `take-of-${day}`, at: on(day), name: day === 2 ? 'Mine' : '' })));
    const world = createWorld({ box });
    const { recordings } = world;
    await recordings.refresh();
    for (const bytes of [undefined, NaN]) {
      assert.deepEqual([await recordings.makeRoom(bytes), world.list().length], [false, 6], 'nobody has said how much');
    }
    assert.deepEqual([await recordings.makeRoom(1500), world.list()], [true, ['take-of-6', 'take-of-5', 'take-of-4', 'take-of-2']]);
    assert.deepEqual([await recordings.makeRoom(3500), world.list().length], [false, 4]);
    refuseAbove(box, 0);
    assert.deepEqual([await recordings.write(recordOf(), PART), world.list()], ['full', ['take-of-6', 'take-of-2']]);
    assert.deepEqual([await recordings.makeRoom(500), world.list()], [false, ['take-of-6', 'take-of-2']]);
  });

  test('it refuses whatever goes: that is tried once, and not again before something has been written', async () => {
    const box = createTakesBox([1, 2, 3, 4, 5, 6].map((day) => kept({ id: `take-of-${day}`, at: on(day) })));
    refuseAbove(box, 0);
    const triesOf = (id) => box.asked.filter((line) => line === `write ${id} 0`).length;
    const world = createWorld({ box });
    await world.recordings.refresh();
    assert.equal(await world.recordings.write(recordOf(), PART), 'full');
    assert.deepEqual(world.list(), ['take-of-6', 'take-of-5', 'take-of-4', 'take-of-3']);
    assert.equal(triesOf('take-1'), 2, 'before the others went, and after it');
    box.trouble = (line) => (line.startsWith('write') ? Promise.reject(new Error('Not now.')) : null);
    assert.equal(await world.recordings.write(recordOf({ id: 'take-w' }), PART), 'failed', 'which says nothing about the room');
    refuseAbove(box, 0);
    for (const id of ['take-x', 'take-y']) {
      await world.recordings.refresh();
      assert.equal(await world.recordings.write(recordOf({ id }), PART), 'full');
      assert.deepEqual([world.list().length, triesOf(id)], [4, 1]);
    }
    box.trouble = null;
    assert.deepEqual(await world.keep({ id: 'take-z' }), ['kept', 'kept', 'kept']);
    refuseAbove(box, 7000);
    assert.equal(await world.recordings.write(recordOf({ id: 'take-zz' }), PART), 'kept');
    assert.deepEqual(world.list(), ['take-z', 'take-of-6', 'take-of-5'], 'and now it is of use again');
  });

  test('full from the first byte, and nothing there that could go: it says so, and the next one is tried again', async () => {
    const world = createWorld();
    world.box.trouble = (line) => (line.startsWith('write') ? Promise.reject(noRoom()) : null);
    assert.deepEqual(await world.keep(), ['full', 'full', 'full']);
    assert.deepEqual([world.recordings.keeps, world.list(), world.box.records.size], [true, [], 0]);
    world.box.trouble = null;
    assert.deepEqual(await world.keep({ id: 'take-2' }), ['kept', 'kept', 'kept']);
  });

  test('where none could go none has gone in vain: as soon as one may go it is tried', async () => {
    const box = createTakesBox([kept({ id: 'take-old', at: on(1), name: 'Mine', bytes: 3000 })]);
    refuseAbove(box, 3500);
    const world = createWorld({ box });
    await world.recordings.refresh();
    assert.deepEqual([await world.recordings.write(recordOf(), PART), world.list()], ['full', ['take-old']]);
    box.records.get('take-old').name = ''; // in another tab
    assert.deepEqual([await world.recordings.write(recordOf({ id: 'take-2' }), PART), world.list()], ['kept', []]);
  });

  test('room that cannot be made is no fullness: the box does not do what it should', async () => {
    const box = createTakesBox([kept({ id: 'take-old', at: on(1) })]);
    const world = createWorld({ box, estimate: roomFor(box, 1500) });
    await world.recordings.refresh();
    box.trouble = (line) => (line === 'revise' ? Promise.reject(new Error('Not now.')) : null);
    const { recordings } = world;
    assert.deepEqual([await recordings.write(recordOf(), PART), recordings.keeps, world.list()], ['failed', false, ['take-old']]);
    box.trouble = null;
    assert.deepEqual([await recordings.write(recordOf({ id: 'take-2' }), PART), recordings.keeps, world.list()], ['kept', true, []]);
  });

  test('for the end of one that is written there is room as well', async () => {
    const box = createTakesBox([1, 2, 3].map((day) => kept({ id: `take-of-${day}`, at: on(day) })));
    const world = createWorld({ box });
    await world.play(recordOf(), 0, 2);
    refuseAbove(box, 5500);
    assert.equal(await world.recordings.end(recordOf()), 'kept');
    assert.deepEqual(world.list(), ['take-1', 'take-of-3', 'take-of-2']);
  });
});

describe('a box that does not do what it should', () => {
  const refuse = () => {
    throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' });
  };

  test('none, or one that refuses at once: nothing is kept, and that is said at once', async () => {
    const refusing = createTakesBox();
    refusing.trouble = refuse;
    for (const box of [null, refusing]) {
      const world = createWorld({ box });
      const { recordings } = world;
      assert.equal(recordings.keeps, box ? null : false);
      await recordings.refresh();
      assert.equal(recordings.keeps, false);
      assert.deepEqual(await world.keep(), ['failed', 'failed', 'failed']);
      assert.equal(await recordings.parts('take-1'), null);
      const changes = [
        recordings.rename('take-1', 'x'), recordings.forget(['take-1']), recordings.forgetSong('own-a'),
        recordings.moveSong('own-a', 'own-b'),
      ];
      assert.deepEqual(await Promise.all(changes), [false, false, false, false]);
      await recordings.drop('take-1');
      await recordings.refresh();
      assert.deepEqual([recordings.takes, recordings.bytes, recordings.keeps], [[], 0, false]);
      recordings.destroy();
    }
  });

  test('one whose list cannot be read: that is said, and what is made now is kept if it can be', async () => {
    const box = createTakesBox([keptTake(listedOf({ id: 'take-old' }))]);
    box.trouble = (line) => (line === 'list' ? Promise.reject(new Error('The data is damaged.')) : null);
    const world = createWorld({ box });
    await world.recordings.refresh();
    assert.deepEqual([world.recordings.keeps, world.list()], [false, []]);
    assert.deepEqual([await world.keep(), world.recordings.keeps, world.list()], [['kept', 'kept', 'kept'], true, ['take-1']]);
  });

  test('one that never answers: six seconds and no more, and then it is asked only if somebody looks again, or plays', async () => {
    const box = createTakesBox([keptTake(listedOf({ id: 'take-old' }))]);
    box.trouble = never;
    const world = createWorld({ box });
    const { recordings } = world;
    const looking = recordings.refresh();
    await world.wait(2.9);
    assert.deepEqual([await stateOf(looking), recordings.keeps], ['waiting', null]);
    await world.wait(3);
    assert.equal(await stateOf(looking), 'waiting');
    await world.wait(0.2);
    assert.equal(await stateOf(looking), 'done');
    assert.deepEqual([recordings.keeps, recordings.takes, box.asked, world.waiting()], [false, [], ['open', 'open'], 0]);
    // What is asked now is answered at once, and it is not even asked.
    const answers = [await recordings.parts('take-old'), await recordings.rename('take-old', 'x'), await recordings.forget(['take-old'])];
    assert.deepEqual([answers, box.asked.length, world.waiting()], [[null, false, false], 2, 0]);
    // A look tries it aside: whatever else is asked for meanwhile has not to wait for that.
    const again = recordings.refresh();
    assert.equal(await recordings.forget(['take-old']), false);
    assert.equal(await stateOf(again), 'waiting');
    await world.wait(3.1);
    assert.deepEqual([await stateOf(again), recordings.keeps, box.asked.length], ['done', false, 3]);
    // Another recording tries it with its first part, and then no more.
    const all = Promise.all([0, 1, 2].map((n) => recordings.write(recordOf({ id: 'take-2' }), partOf(n))));
    await world.wait(6.1);
    assert.deepEqual([await stateOf(all), recordings.keeps, box.asked.length], ['done', false, 5]);
    assert.deepEqual([...await all, await recordings.end(recordOf({ id: 'take-2' }))], Array(4).fill('failed'));
    assert.deepEqual([box.asked.length, world.waiting()], [5, 0]);
    // It was only slow.
    box.trouble = null;
    await recordings.refresh();
    assert.deepEqual([recordings.keeps, world.list()], [true, ['take-old']]);
    assert.deepEqual(await world.keep({ id: 'take-3' }), ['kept', 'kept', 'kept']);
  });

  test('something else that was late costs nothing of what is being made', async () => {
    const lates = [
      (recordings) => recordings.refresh(), (recordings) => recordings.parts('take-0'), (recordings) => recordings.rename('take-0', 'x'),
      (recordings) => recordings.moveSong('own-b', 'own-c'),
    ];
    for (const late of lates) {
      for (const more of [0, 2]) {
        const world = createWorld();
        const { recordings, box } = world;
        await world.keep({ id: 'take-0', at: on(1) });
        await world.play(recordOf(), 0, 3);
        box.trouble = never;
        const asked = late(recordings);
        await world.wait(10.1);
        assert.deepEqual([await stateOf(asked), recordings.keeps, world.list()], ['done', false, ['take-0']], String(late));
        let go;
        box.trouble = () => new Promise((resolve) => (go = resolve));
        const next = more ? recordings.write(recordOf(), partOf(3)) : recordings.end(recordOf());
        await world.wait(2.9);
        assert.equal(recordings.keeps, false, 'as far as the last try has shown');
        box.trouble = null;
        go();
        assert.deepEqual([await next, recordings.keeps], ['kept', true], String(late));
        if (more) assert.deepEqual([await world.play(recordOf(), 4, 5), await recordings.end(recordOf())], [['kept'], 'kept']);
        assert.deepEqual([world.list(), (await recordings.parts('take-1')).length], [['take-1', 'take-0'], 3 + more]);
      }
    }
  });

  test('nor does it stop anything else that nobody stands still for', async () => {
    const works = [
      [(recordings) => recordings.forgetSong('own-b'), []], [(recordings) => recordings.moveSong('own-b', 'own-c'), ['own-c']],
      [(recordings) => recordings.makeRoom(100), []], [(recordings) => recordings.drop('take-1').then(() => true), ['own-b']],
    ];
    for (const [work, songs] of works) {
      const world = createWorld();
      const { recordings, box } = world;
      await world.keep({ id: 'take-0', song: 'own-b' });
      await world.play(recordOf(), 0, 1);
      box.trouble = never;
      const late = recordings.refresh();
      await world.wait(3.1);
      await late;
      box.trouble = null;
      assert.equal(await recordings.rename('take-0', 'x'), false, 'what somebody waits for is answered at once');
      assert.deepEqual([await work(recordings), recordings.takes.map(({ song }) => song)], [true, songs], String(work));
      assert.equal(box.records.has('take-1'), songs.join() !== 'own-b');
    }
  });

  test('a look and a new recording in one breath, after an answer that was late: both get what they want', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep({ id: 'take-0', at: on(1) });
    box.trouble = never;
    const late = recordings.refresh();
    await world.wait(3.1);
    await late;
    box.trouble = null;
    const [, ...fates] = await Promise.all([recordings.refresh(), recordings.write(recordOf(), partOf(0)), recordings.end(recordOf())]);
    assert.deepEqual([fates, recordings.keeps, world.list()], [['kept', 'kept'], true, ['take-1', 'take-0']]);
  });

  test('a look that was asked for while something hung looks all the same when its turn has come', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep({ id: 'take-0' });
    await world.play(recordOf(), 0, 1);
    box.trouble = (line) => {
      box.trouble = null;
      return never(line);
    };
    const part = recordings.write(recordOf(), partOf(1));
    const looking = recordings.refresh();
    await world.wait(10.1);
    assert.deepEqual([await stateOf(looking), await part, recordings.keeps], ['done', 'failed', true]);
    const { making } = box.records.get('take-1');
    assert.deepEqual([world.list(), making, flawsOf(box)], [['take-0', 'take-1'], 0, []], 'what hung is ended as far as it was written');
  });

  test('the device sleeps while a part is on its way: when it wakes up the answer is still heard', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.play(recordOf(), 0, 2);
    let go;
    box.trouble = () => new Promise((resolve) => (go = resolve));
    const third = recordings.write(recordOf(), partOf(2));
    await world.settle();
    world.sleep(8 * 3600);
    box.trouble = null;
    go();
    assert.deepEqual([await third, await recordings.end(recordOf())], ['kept', 'kept']);
    assert.deepEqual([world.list(), box.records.get('take-1').parts, world.waiting()], [['take-1'], 3, 0]);
  });

  test('a look that fails leaves the list as it was', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep();
    const { takes, bytes } = recordings;
    box.trouble = (line) => (line === 'list' ? Promise.reject(new Error('Not now.')) : null);
    await recordings.refresh();
    assert.deepEqual([recordings.keeps, recordings.takes, recordings.bytes], [false, takes, bytes]);
    assert.ok(bytes > 0);
  });

  test('a busy disk has ten seconds to remove something, or to write a name, and no more', async () => {
    const works = [
      (recordings) => recordings.forget(['take-0']), (recordings) => recordings.rename('take-1', 'Slow'),
      (recordings) => recordings.moveSong('own-a', 'own-b'), (recordings) => recordings.forgetSong('own-b'),
    ];
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep({ id: 'take-0', at: on(1) });
    await world.keep();
    for (const work of works) {
      for (const seconds of [9.9, 10.1]) {
        let go;
        box.trouble = () => new Promise((resolve) => (go = resolve));
        const asked = work(recordings);
        await world.wait(seconds);
        box.trouble = null;
        go();
        assert.equal(await asked, seconds < 10, `${work}, after ${seconds} s`);
        await recordings.refresh();
      }
    }
    assert.deepEqual([recordings.takes, box.parts.size], [[], 0]);
  });

  test('a slow one: everything is kept, in its order, and it is asked one thing at a time', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    let busy = 0;
    let most = 0;
    box.trouble = async () => {
      most = Math.max(most, (busy += 1));
      await new Promise((resolve) => world.recordings && setImmediate(resolve));
      busy -= 1;
    };
    const record = recordOf();
    const all = [
      recordings.refresh(), recordings.write(record, partOf(0)), recordings.write(record, partOf(1)), recordings.refresh(),
      recordings.write(record, partOf(2)), recordings.end(record), recordings.rename('take-1', 'Slow'),
      recordings.write(recordOf({ id: 'take-2' }), partOf(0)), recordings.drop('take-2'), recordings.forget(['take-3']),
      recordings.parts('take-1'),
    ];
    const parts = await all.pop();
    assert.deepEqual([most, parts, recordings.takes[0].name], [1, [partOf(0), partOf(1), partOf(2)], 'Slow']);
    assert.deepEqual([world.list(), box.records.size], [['take-1'], 1]);
    const order = box.asked.map((line) => line.split(' ')[0]).join(' ');
    assert.equal(order, 'open list write write list write change change write revise revise read', 'in the order it was asked for');
  });

  test('one that answers a part too late: no more of the recording is written, and what still arrives of it stays with it', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep({ id: 'take-0' });
    await world.play(recordOf(), 0, 2);
    let go;
    box.trouble = () => new Promise((resolve) => (go = resolve));
    const third = recordings.write(recordOf(), partOf(2));
    const fourth = recordings.write(recordOf(), partOf(3));
    await world.wait(9.9);
    assert.equal(await stateOf(third), 'waiting', 'a busy disk may take its time');
    await world.wait(0.2);
    assert.deepEqual([await third, await fourth, recordings.keeps], ['failed', 'failed', false]);
    box.trouble = null;
    go();
    await world.settle();
    assert.deepEqual([box.records.get('take-1').parts, flawsOf(box), world.list()], [3, [], ['take-0']], 'it was written after all');
    await recordings.refresh();
    assert.deepEqual([world.list(), box.records.size, box.parts.size, recordings.keeps], [['take-0', 'take-1'], 2, 5, true]);
    assert.deepEqual(await recordings.parts('take-1'), [partOf(0), partOf(1), partOf(2)]);
  });

  test('one that fails in the middle: no more of the recording is written, what there is of it stays, and the list is true', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep({ id: 'take-0' });
    box.trouble = (line) => (line === 'write take-1 2' ? Promise.reject(new Error('The disk is broken.')) : null);
    assert.deepEqual(await world.play(recordOf(), 0, 5), ['kept', 'kept', 'failed', 'failed', 'failed']);
    assert.equal(await recordings.end(recordOf()), 'failed');
    assert.deepEqual([world.list(), box.records.size, box.parts.size, recordings.keeps], [['take-0', 'take-1'], 2, 4, false]);
    assert.deepEqual(await recordings.parts('take-1'), [partOf(0), partOf(1)]);
    assert.equal(box.asked.filter((line) => line === 'write take-1 2').length, 2, 'it was tried twice, and then no more');
    assert.deepEqual(await world.keep({ id: 'take-2' }), ['kept', 'kept', 'kept']);
    assert.equal(recordings.keeps, true);
  });

  test('a part that cannot be written down is as good as one that is refused: none of it is there, and what was there stays', async () => {
    const world = createWorld();
    await world.play(recordOf(), 0, 1);
    assert.equal(await world.recordings.write(recordOf(), { run() {} }), 'failed');
    assert.deepEqual([world.box.records.size, world.box.parts.size, world.list()], [1, 1, ['take-1']]);
    assert.deepEqual(await world.recordings.parts('take-1'), [partOf(0)]);
  });

  test('one that has every part but does not take the end: it is there after the next look, or on the next visit', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.play(recordOf(), 0, 3);
    box.trouble = (line) => (line.startsWith('change') ? Promise.reject(new Error('Not now.')) : null);
    assert.equal(await recordings.end(recordOf({ seconds: 90 })), 'failed');
    await recordings.refresh();
    assert.deepEqual([world.list(), box.records.size, recordings.keeps], [[], 1, false]);
    box.trouble = null;
    const next = await revisit(world, { crashed: true });
    assert.deepEqual([next.list(), next.recordings.takes[0].seconds], [['take-1'], 84.5], 'as it was told with the last part');
    await recordings.refresh();
    assert.deepEqual([world.list(), recordings.takes[0].seconds, recordings.keeps], [['take-1'], 90, true], 'as it was told at the end');
    assert.deepEqual(await recordings.parts('take-1'), [partOf(0), partOf(1), partOf(2)]);
    assert.equal(await recordings.end(recordOf()), 'kept');
  });

  test('a connection that was closed behind its back is opened again, and nobody hears of it', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep({ id: 'take-0' });
    const works = [
      () => recordings.write(recordOf(), partOf(0)), () => recordings.write(recordOf(), partOf(1)),
      () => recordings.end(recordOf()),
      () => recordings.parts('take-1'), () => recordings.rename('take-1', 'New name'), () => recordings.moveSong('own-a', 'own-b'),
      () => recordings.forget(['take-0']), () => recordings.refresh(),
    ];
    for (const work of works) {
      box.close();
      assert.ok(![false, null, 'failed', 'full'].includes(await work()), String(work));
      assert.deepEqual([recordings.keeps, box.isOpen, flawsOf(box)], [true, true, []]);
    }
    assert.deepEqual(recordings.takes.map(({ id, name, song }) => [id, name, song]), [['take-1', 'New name', 'own-b']]);
  });

  test('everything cleared while something is being played: that one is lost, the next one is kept', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep({ id: 'take-0' });
    await world.play(recordOf(), 0, 2);
    box.records.clear();
    box.parts.clear();
    box.close();
    assert.deepEqual(await world.play(recordOf(), 2, 4), ['failed', 'failed']);
    assert.deepEqual([box.records.size, box.parts.size, recordings.keeps], [0, 0, true]);
    assert.deepEqual([await recordings.parts('take-0'), recordings.takes, recordings.bytes], [null, [], 0]);
    assert.deepEqual(await world.keep({ id: 'take-2' }), ['kept', 'kept', 'kept']);
    assert.deepEqual(world.list(), ['take-2']);
  });
});

describe('the list', () => {
  test('it is read entry by entry, value by value; what is odd in it hurts nothing', async () => {
    const box = createTakesBox([keptTake(listedOf({ id: 'take-good', at: on(3) }))]);
    const other = { id: 'take-h', at: on(5), mode: 'along', hands: 'left', tempo: 0.7, transpose: -3, input: 'keys' };
    // Whatever is in such a box is an object with an id, or the browser would not have taken it.
    const odd = [
      { ...listedOf(), id: 7 }, { ...listedOf(), id: ['take-1'] }, { id: 'take-e' },
      { id: 'take-g', song: 'Not An Id', at: 'x', name: 5, seconds: -4, bytes: NaN, input: 'drum', mode: 'listen', hands: 'three', tempo: 9,
        transpose: 1.4, title: '  \u0000 ', steps: null, confirmed: '7', rounds: Infinity, extra: {} },
      listedOf({ ...other, name: `\n${'y'.repeat(500)}` }),
    ];
    for (const record of odd) box.records.set(record.id, record);
    const { recordings } = createWorld({ box });
    await recordings.refresh();
    const { takes } = recordings;
    const nothing = {
      song: '', at: 0, name: '', seconds: 0, bytes: 0, input: 'mic', mode: 'follow', hands: 'both', tempo: 1, title: '', steps: 0,
      confirmed: 0, wrong: 0, rounds: 0,
    };
    assert.deepEqual(takes, [
      listedOf({ ...other, name: 'y'.repeat(80) }),
      listedOf({ id: 'take-good', at: on(3) }),
      { ...nothing, id: 'take-e', transpose: 0 },
      { ...nothing, id: 'take-g', transpose: 1 },
    ]);
    await recordings.write(recordOf(), partOf(0));
    assert.equal(recordings.takes, takes, 'one that is being made changes nothing');
    assert.equal(await recordings.parts('take-g'), null);
    assert.equal(await recordings.forget(['take-e', 'take-g', 'take-h']), true);
    assert.deepEqual(recordings.takes.map(({ id }) => id), ['take-good']);
    assert.ok(box.records.has(7), 'what is none of ours is left alone');
  });

  test('what it is made of comes in pieces, whole and in order; where something is missing there is nothing to hear', async () => {
    const parts = Array.from({ length: 47 }, (_, n) => ({ n }));
    const box = createTakesBox([keptTake(listedOf(), parts), keptTake(listedOf({ id: 'take-2', at: on(1) }), parts.slice(0, 20))]);
    const world = createWorld({ box });
    const { recordings } = world;
    await recordings.refresh();
    assert.deepEqual([await recordings.parts('take-1'), (await recordings.parts('take-2')).length], [parts, 20]);
    assert.deepEqual(box.asked.slice(2), ['read take-1 0', 'read take-1 20', 'read take-1 40', 'read take-2 0']);
    assert.equal(await recordings.parts('take-9'), null);
    box.parts.delete('take-1 3');
    assert.deepEqual([await recordings.parts('take-1'), world.list()], [null, ['take-1', 'take-2']], 'it stays, so that it can be deleted');
    box.trouble = (line) => (line === 'read take-2 0' ? Promise.reject(new Error('The data is damaged.')) : null);
    assert.deepEqual([await recordings.parts('take-2'), recordings.keeps], [null, true]);
    assert.equal(await recordings.forget(['take-1', 'take-2']), true);
    assert.deepEqual([box.records.size, box.parts.size], [0, 0]);
  });

  test('one that has been gone on with in another tab since the last look here is heard whole', async () => {
    const world = createWorld();
    await world.play(recordOf(), 0, 3);
    await world.wait(300);
    const there = await revisit(world, { crashed: true });
    assert.deepEqual([there.list(), there.recordings.takes[0].seconds], [['take-1'], 84.5], 'it had only rested');
    assert.deepEqual(await world.play(recordOf(), 3, 6), ['kept', 'kept', 'kept']);
    assert.equal(await world.recordings.end(recordOf({ seconds: 90 })), 'kept');
    assert.deepEqual(await there.recordings.parts('take-1'), [0, 1, 2, 3, 4, 5].map((n) => partOf(n)));
    assert.equal(there.recordings.takes[0].seconds, 90);
  });

  test('a record that says it has a thousand billion parts holds nothing up', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep();
    await world.keep({ id: 'take-2' });
    box.records.get('take-1').parts = 1e12;
    await recordings.refresh();
    box.asked.length = 0;
    box.trouble = () => (box.asked.length > 20 ? Promise.reject(new Error('Enough.')) : null);
    assert.equal(await recordings.parts('take-1'), null);
    assert.ok(box.asked.length < 5, box.asked.join());
    assert.equal((await recordings.parts('take-2')).length, 2);
  });

  test('what is deleted is what was named at that moment, and nothing else', async () => {
    const world = createWorld();
    const { recordings } = world;
    for (const id of ['take-1', 'take-12', 'take-123']) await world.keep({ id });
    assert.equal(await recordings.forget('take-12'), true, 'one id is as good as a list of one');
    assert.deepEqual(world.list().sort(), ['take-1', 'take-123']);
    const ids = ['take-1'];
    const gone = recordings.forget(ids);
    ids[0] = 'take-123';
    assert.deepEqual([await gone, world.list()], [true, ['take-123']]);
  });

  test('all are deleted: what a page that is gone has left goes too, though no list has it yet; what is played on does not', async () => {
    for (const [song, going] of [[undefined, []], ['', ['take-2', 'take-3']], ['own-b', ['take-3']]]) {
      const { here, there, listThere } = twoTabs();
      const { box } = here;
      await here.keep();
      const gone = createWorld({ box: box.another() });
      await gone.play(recordOf({ id: 'take-2' }), 0, 2);
      await gone.play(recordOf({ id: 'take-3', song: 'own-b' }), 0, 2);
      await there.play(recordOf({ id: 'take-4', song: 'own-b' }), 0, 1);
      await there.play(recordOf({ id: 'take-5' }), 0, 1);
      await here.play(recordOf({ id: 'take-6' }), 0, 1);
      await here.recordings.refresh();
      assert.equal(await here.recordings.forget(here.list(), song), true);
      assert.deepEqual([here.list(), box.records.size], [[], 5], 'nobody can know yet who goes on');
      assert.deepEqual(await there.play(recordOf({ id: 'take-4', song: 'own-b' }), 1, 2), ['kept']);
      await there.recordings.wake('take-5');
      await here.wait(61);
      await here.recordings.wake('take-6');
      await here.recordings.refresh();
      assert.deepEqual(here.list().sort(), ['take-2', 'take-3', 'take-4', 'take-5'].filter((id) => !going.includes(id)));
      assert.deepEqual((await listThere()).sort(), ['take-2', 'take-3'].filter((id) => !going.includes(id)), 'the others it still makes');
      for (const { takes } of [here.recordings, there.recordings]) assert.ok(takes.every((one) => !('unwanted' in one)));
      assert.equal(await here.recordings.end(recordOf({ id: 'take-6' })), 'kept', 'nor does what is being made here');
      assert.deepEqual(flawsOf(box), []);
    }
  });

  test('all are deleted while one rests: that goes, unless its page has gone on with it before anybody has looked', async () => {
    for (const goesOn of [false, true]) {
      const { here, there, listThere } = twoTabs();
      await here.keep();
      await there.play(recordOf({ id: 'take-2' }), 0, 2);
      await here.recordings.refresh();
      await there.recordings.rest('take-2');
      await here.recordings.forget(['take-1'], '');
      if (goesOn) await there.recordings.wake('take-2');
      await here.recordings.refresh();
      assert.deepEqual([here.box.records.size, here.list()], [goesOn ? 1 : 0, []]);
      await there.play(recordOf({ id: 'take-2' }), 2, 3);
      assert.equal(await there.recordings.end(recordOf({ id: 'take-2' })), goesOn ? 'kept' : 'failed');
      assert.deepEqual(await listThere(), goesOn ? ['take-2'] : []);
    }
  });

  test('deleted while its page goes on with it, which nobody knows here yet: it leaves the list, and goes with that page', async () => {
    for (const goesOn of [false, true]) {
      const { here, there, listThere } = twoTabs();
      const { recordings, box } = there;
      await there.play(recordOf(), 0, 2);
      await recordings.rest('take-1');
      await here.recordings.refresh();
      assert.deepEqual([here.list(), await there.play(recordOf(), 2, 3)], [['take-1'], ['kept']]);
      assert.deepEqual([await here.recordings.forget('take-1'), here.list(), box.parts.size], [true, [], 3]);
      if (goesOn) assert.deepEqual(await there.play(recordOf(), 3, 4), ['kept'], 'it is not taken from whoever plays it');
      await here.wait(61);
      await here.recordings.refresh();
      assert.deepEqual([here.list(), box.records.size, box.parts.size], goesOn ? [['take-1'], 1, 4] : [[], 0, 0]);
      assert.deepEqual(await listThere(), []);
    }
  });

  test('another tab: what it keeps, names and deletes is so here from the next look on; one it has deleted is no error', async () => {
    const box = createTakesBox();
    const [here, there] = [createWorld({ box }), createWorld({ box: box.another() })];
    await here.keep();
    await there.keep({ id: 'take-2', at: TODAY + MINUTE });
    await there.recordings.rename('take-1', 'Named there');
    assert.deepEqual(here.recordings.takes.map(({ name }) => name), ['']);
    await here.recordings.refresh();
    assert.deepEqual(here.recordings.takes.map(({ id, name }) => [id, name]), [['take-2', ''], ['take-1', 'Named there']]);
    await there.recordings.forget(['take-2']);
    assert.deepEqual([await here.recordings.rename('take-2', 'x'), here.list()], [false, ['take-1']], 'nor does it stay in the list');
    await there.recordings.forget(['take-1']);
    assert.deepEqual([await here.recordings.parts('take-1'), here.list()], [null, []]);
    assert.deepEqual([await here.recordings.rename('take-1', 'x'), await here.recordings.forget(['take-1'])], [false, true]);
    assert.equal(box.records.size, 0, 'and nothing brings it back');
  });

  test('a name is there once it is written, and stays as it was where it cannot be', async () => {
    const world = createWorld();
    const { recordings, box } = world;
    await world.keep();
    box.records.get('take-1').later = 'what a newer version of the page has added';
    assert.equal(await recordings.rename('take-1', 'By heart'), true);
    const { name, later } = box.records.get('take-1');
    assert.deepEqual([recordings.takes[0].name, name, typeof later], ['By heart', 'By heart', 'string']);
    box.trouble = (line) => (line.startsWith('change') ? Promise.reject(noRoom()) : null);
    assert.equal(await recordings.rename('take-1', 'Another'), false);
    assert.equal(recordings.takes[0].name, 'By heart');
    box.trouble = null;
    assert.equal(await recordings.rename('take-1', ''), true);
    assert.equal((await revisit(world)).recordings.takes[0].name, '');
    box.records.clear();
    assert.deepEqual([await (await revisit(world)).recordings.rename('take-1', 'x'), box.records.size], [false, 0]);
  });

  test('what cannot be deleted stays', async () => {
    const world = createWorld();
    await world.keep();
    await world.keep({ id: 'take-2' });
    world.box.trouble = (line) => (line === 'revise' ? Promise.reject(new Error('no')) : null);
    assert.equal(await world.recordings.forget(['take-1']), false);
    assert.equal(world.list().length, 2);
    world.box.trouble = null;
    assert.equal(await world.recordings.forget(['take-1']), true);
    assert.deepEqual([world.list(), world.box.records.size, world.box.parts.size], [['take-2'], 1, 2]);
  });
});

describe('the song of a recording', () => {
  test('it is deleted: its recordings go, also those another tab has made since, with a name or without', async () => {
    const world = createWorld();
    const there = createWorld({ box: world.box.another() });
    await world.keep();
    await world.keep({ id: 'take-b', song: 'own-b' });
    await world.recordings.rename('take-1', 'Mine');
    await there.keep({ id: 'take-2' });
    assert.equal(await world.recordings.forgetSong('own-a'), true);
    assert.deepEqual([world.list(), [...world.box.records.keys()], flawsOf(world.box)], [['take-b'], ['take-b'], []]);
  });

  test('it has got another id: its recordings follow', async () => {
    const world = createWorld();
    await world.keep();
    await world.keep({ id: 'take-b', song: 'own-b' });
    assert.equal(await world.recordings.moveSong('own-a', 'own-new'), true);
    const next = await revisit(world);
    for (const { recordings } of [world, next]) {
      assert.deepEqual(recordings.takes.map(({ id, song }) => `${id} ${song}`).sort(), ['take-1 own-new', 'take-b own-b']);
    }
  });

  test('one that is being made goes on, here and in another tab, and belongs where it should in the end', async () => {
    const world = createWorld();
    const there = createWorld({ box: world.box.another() });
    const theirs = recordOf({ id: 'take-2' });
    await world.play(recordOf(), 0, 1);
    await there.play(theirs, 0, 1);
    await world.recordings.moveSong('own-a', 'own-new');
    assert.deepEqual([await world.play(recordOf(), 1, 2), await there.play(theirs, 1, 2)], [['kept'], ['kept']]);
    assert.deepEqual([await world.recordings.end(recordOf()), await there.recordings.end(theirs)], ['kept', 'kept']);
    for (const { recordings } of [world, there]) assert.deepEqual(recordings.takes.map(({ song }) => song), ['own-new']);
    // Where its song is gone it has no place to be, and goes when it is over.
    const third = recordOf({ id: 'take-3', song: 'own-new' });
    await world.play(third, 0, 1);
    await world.recordings.forgetSong('own-new');
    assert.deepEqual(await world.play(third, 1, 2), ['kept']);
    assert.equal(await world.recordings.end(third), 'failed');
    assert.deepEqual([world.list(), world.box.records.size, world.box.parts.size], [[], 0, 0]);
    // And so does one that nobody ends any more.
    const last = await revisit(world);
    await last.play(third, 0, 2);
    await last.recordings.forgetSong('own-new');
    await revisit(last, { minutes: 9, crashed: true });
    assert.deepEqual([last.box.records.size, last.box.parts.size], [0, 0]);
  });

  test('it is deleted after the end of one was written, but before anybody could know that: it goes with the next look', async () => {
    for (const isLast of [false, true]) {
      const world = createWorld();
      const { recordings, box } = world;
      await world.play(recordOf(), 0, 2);
      let go;
      box.trouble = (line) => (line.startsWith('change') ? new Promise((resolve) => { go = resolve; }) : null);
      const end = recordings.end(recordOf());
      await world.wait(11);
      assert.equal(await end, 'failed');
      box.trouble = null;
      go();
      await world.settle();
      assert.equal(box.records.get('take-1').making, 0, 'it is complete');
      await recordings.forgetSong('own-a');
      const { takes } = isLast ? (await revisit(world)).recordings : recordings; // the page is closed before it looks again
      if (!isLast) await recordings.refresh();
      assert.deepEqual([takes, box.records.size, box.parts.size], [[], 0, 0]);
    }
  });
});

describe('the page is closed', () => {
  // The page is left in the middle of one: nothing that it has asked for and has no answer to is done any more.
  const leave = (world, record, parts) => {
    world.recordings.hurry(record, parts);
    world.box.leave();
  };

  test('in the middle of one: what it has had no answer to is written as it goes, and the next visit has it at once', async () => {
    for (const written of [0, 1, 3]) {
      const world = createWorld();
      const { recordings, box } = world;
      await recordings.refresh();
      await world.play(recordOf({ confirmed: 9 }), 0, written);
      const parts = [partOf(written), partOf(written + 1)];
      for (const part of parts) recordings.write(recordOf(), part);
      recordings.rest('take-1');
      leave(world, recordOf({ confirmed: 50 }), parts);
      const next = await revisit(world, { minutes: 0.5, crashed: true });
      assert.deepEqual(next.recordings.takes, [listedOf({ confirmed: 50, bytes: bytesIn(box) })]);
      assert.deepEqual(await next.recordings.parts('take-1'), Array.from({ length: written + 2 }, (_, n) => partOf(n)));
      const whole = createWorld();
      await whole.keep({ confirmed: 50 }, written + 2);
      assert.equal(bytesIn(box), bytesIn(whole.box), 'and it takes as much room as any other');
      assert.deepEqual(flawsOf(box), []);
    }
  });

  test('all of it was written, but not that it rests: then that is', async () => {
    const world = createWorld();
    await world.play(recordOf(), 0, 2);
    assert.deepEqual((await revisit(world, { minutes: 0.3, crashed: true })).list(), []);
    world.recordings.rest('take-1');
    leave(world, recordOf(), []);
    assert.deepEqual((await revisit(world, { minutes: 0.3, crashed: true })).list(), ['take-1']);
  });

  test('it has the song and the name that the page knew of last', async () => {
    const { here, there } = twoTabs();
    await here.play(recordOf(), 0, 2);
    await here.recordings.rest('take-1');
    await there.recordings.refresh();
    await there.recordings.rename('take-1', 'Before lunch');
    await there.recordings.moveSong('own-a', 'own-b');
    await here.recordings.wake('take-1');
    leave(here, recordOf(), [partOf(2)]);
    await there.recordings.refresh();
    assert.deepEqual(there.recordings.takes.map(({ name, song }) => [name, song]), [['Before lunch', 'own-b']]);
    assert.equal((await there.recordings.parts('take-1')).length, 3);
  });

  test('nothing is written that was not worth keeping, that had to stop or was dropped, or that others may have changed', async () => {
    const refused = (line) => (line.startsWith('write') ? Promise.reject(new Error('Not now.')) : null);
    const ways = {
      'not worth keeping': (world) => world.play(recordOf(), 0, 0).then(() => ({ worth: false })),
      'without a song': async () => ({ song: '' }),
      'nothing to write': async () => ({}),
      'it had to stop': async ({ recordings, box }) => {
        box.trouble = refused;
        await recordings.write(recordOf(), partOf(0));
      },
      'it is complete': (world) => world.keep(),
      'it was dropped': async (world) => {
        await world.play(recordOf(), 0, 2);
        await world.recordings.drop('take-1');
      },
      'nobody has heard of it for nearly a minute': async (world) => {
        await world.play(recordOf(), 0, 2);
        await world.wait(50);
      },
      'it rests': async (world) => {
        await world.play(recordOf(), 0, 2);
        await world.recordings.rest('take-1');
      },
    };
    for (const [way, lead] of Object.entries(ways)) {
      const world = createWorld();
      await world.recordings.refresh();
      const record = recordOf(await lead(world));
      const before = structuredClone([world.box.records, world.box.parts]);
      world.box.asked.length = 0;
      leave(world, record, way === 'nothing to write' ? [] : [partOf(2)]);
      assert.deepEqual([world.box.asked, world.box.records, world.box.parts], [[], ...before], way);
    }
    // Where there is no box, or it cannot be written into, that is no error.
    createWorld({ box: null }).recordings.hurry(recordOf(), [partOf(0)]);
    createWorld().recordings.hurry(recordOf(), [partOf(0)]);
  });

  test('and runs on for a moment: what it had asked for is done once more, and the next visit has it at once', async () => {
    for (const written of [0, 2]) {
      const world = createWorld();
      const { recordings, box } = world;
      await recordings.refresh();
      await world.play(recordOf(), 0, written);
      const parts = [partOf(written), partOf(written + 1)];
      const asked = parts.map((part) => recordings.write(recordOf(), part));
      recordings.rest('take-1');
      leave(world, recordOf(), parts);
      box.trouble = (line) => (line.startsWith('change') ? never() : null); // it is gone before the rest has its turn
      box.comeBack();
      assert.deepEqual(await Promise.all(asked), ['kept', 'kept']);
      const next = await revisit(world, { minutes: 0.1, crashed: true });
      assert.deepEqual(next.list(), ['take-1']);
      assert.equal((await next.recordings.parts('take-1')).length, written + 2);
    }
  });

  test('and it comes back, out of the memory of the browser: what it had asked for is done, and counts once', async () => {
    for (const written of [0, 1, 3]) {
      const world = createWorld();
      const { recordings, box } = world;
      await recordings.refresh();
      await world.play(recordOf(), 0, written);
      const parts = [partOf(written), partOf(written + 1)];
      const asked = parts.map((part) => recordings.write(recordOf(), part));
      const rested = recordings.rest('take-1');
      leave(world, recordOf(), parts);
      const { recordings: other } = await revisit(world, { crashed: true });
      assert.equal(await other.rename('take-1', 'Meanwhile'), true);
      world.sleep(300); // nothing runs in a page that is kept like that
      box.comeBack();
      assert.deepEqual([await Promise.all(asked), await rested], [['kept', 'kept'], undefined]);
      assert.deepEqual(await world.play(recordOf(), written + 2, written + 3), ['kept']);
      assert.equal(await recordings.end(recordOf()), 'kept');
      const [{ name, bytes }] = recordings.takes;
      assert.deepEqual([name, bytes], ['Meanwhile', bytesIn(box)]);
      assert.deepEqual(await recordings.parts('take-1'), Array.from({ length: written + 3 }, (_, n) => partOf(n)));
      assert.deepEqual(flawsOf(box), []);
    }
  });

  test('every wait ends, nothing is asked any more, and the box is closed', async () => {
    const world = createWorld({ box: createTakesBox([keptTake(listedOf({ id: 'take-old' }))]), estimate: never });
    const { recordings, box } = world;
    const looking = recordings.refresh();
    await world.settle();
    box.trouble = never;
    const waiting = [
      looking, recordings.write(recordOf(), partOf(0)), recordings.end(recordOf()), recordings.drop('take-1'), recordings.parts('take-old'),
      recordings.rename('take-old', 'x'), recordings.forget(['take-old']), recordings.forgetSong('own-a'), recordings.refresh(),
    ];
    await world.settle();
    recordings.destroy();
    await Promise.all(waiting);
    assert.deepEqual([world.waiting(), box.isOpen], [0, false]);
    const asked = box.asked.length;
    box.trouble = null;
    assert.deepEqual([await recordings.write(recordOf({ id: 'take-2' }), partOf(0)), await recordings.parts('take-old')], ['failed', null]);
    assert.deepEqual([box.asked.length, box.records.size], [asked, 1]);
    createWorld({ box: { close() { throw new Error('gone'); } } }).recordings.destroy();
  });
});

describe('whatever happens, and in whatever order', () => {
  const LIMIT = 2000; // seven or eight parts
  const SONGS = ['own-a', 'own-b', 'own-c', 'own-d', 'own-e', 'own-f'];

  // Numbers that look like chance and are the same every time (xorshift).
  function chanceOf(seed) {
    let state = seed * 2654435761 >>> 0 || 1;
    const next = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 2 ** 32;
    };
    return { next, oneOf: (list) => list[Math.floor(next() * list.length)], under: (share) => next() < share };
  }

  // Two tabs on one device, for some two hundred turns. (While a tab is left the clock goes on in it, which is worse than what a
  // browser does: whatever it waits for comes too late.)
  async function live(seed) {
    const { next, oneOf, under } = chanceOf(seed);
    const clock = createClock();
    const shared = createTakesBox();
    const asked = []; // every promise there was
    const written = new Map(); // id -> how many of its parts are 'kept'
    const cut = new Set(); // ids of which a part was not kept after others that were, and that were not seen complete since
    const robbed = []; // ids that went although nobody wanted that: with a name, or unfinished and worth keeping as they were
    const unwanted = new Set(); // ids somebody wanted to be gone
    const dropped = new Set(); // ids the page that made them did not want: they go, but for those that have a name
    const lost = new Set(); // songs somebody has deleted, and all their recordings with them, now or later
    const left = new Map(); // id -> how many parts of it there were when its page was left, with what had not been answered by then
    const seen = { named: 0, gone: 0, read: 0, stayed: 0, left: 0, marked: 0, fates: { kept: 0, full: 0, failed: 0 } };
    let count = 0;

    function openTab() {
      const box = shared.another();
      const { revise } = box;
      // Whatever is made of the list, as it is at that very moment: nothing goes by it that has a name, and nothing that is not
      // finished and worth keeping as it is, whether a part of it has failed, has found no room, or its page is gone. Only who
      // deletes it, or its song, makes it go. (It is noted and not thrown: what a box throws is the fault of the box.)
      box.revise = (decide) => revise((all) => {
        const after = decide(all);
        const stays = new Set(after.map(({ id }) => id));
        const marked = after.filter((one) => one.unwanted);
        for (const { id } of marked) unwanted.add(id);
        seen.marked += marked.length;
        const gone = all.filter(({ id, song }) => !stays.has(id) && !unwanted.has(id) && song && !lost.has(song));
        robbed.push(...gone.filter(({ id, name, making, worth }) => name || (making && worth && !dropped.has(id))).map(({ id }) => id));
        return after;
      });
      const tab = { ...createWorld({ box, clock, estimate: roomFor(shared, LIMIT) }), making: [], unanswered: new Map(), dropped: [] };
      asked.push(tab.recordings.refresh());
      return tab;
    }
    const tabs = [openTab(), openTab()];

    const troubles = {
      fails: () => Promise.reject(new Error('Not now.')),
      hangs: never,
      isLate: () => new Promise((resolve) => clock.later(resolve, 1000 + 14000 * next())),
      isFull: (line) => (/^write|^change/.test(line) ? Promise.reject(noRoom()) : null),
    };

    const note = (id, unanswered) => (fate) => {
      unanswered.shift();
      assert.ok(fate in seen.fates, fate);
      seen.fates[fate] += 1;
      if (fate === 'kept') written.set(id, (written.get(id) || 0) + 1);
      else if (written.has(id)) cut.add(id);
    };

    // The page is left while whatever it was making goes on. It hears nothing any more: for good, or until it is there again.
    function leave({ recordings, making, unanswered, box }) {
      for (const { next: number, ...record } of making) {
        asked.push(recordings.rest(record.id));
        const before = box.asked.length;
        recordings.hurry(record, unanswered.get(record.id) || []);
        if (box.asked.length === before || box.trouble) continue;
        left.set(record.id, shared.records.get(record.id).parts);
        seen.left += 1;
      }
      box.leave();
    }

    // One of the things that may happen in a tab.
    function act(tab) {
      const { recordings, making, unanswered, box } = tab;
      if (box.isLeft) {
        if (under(0.3)) box.comeBack();
        return;
      }
      const one = oneOf(making);
      const listed = oneOf(recordings.takes);
      const is = next();
      if (is < 0.15 && making.length < 2) {
        count += 1;
        making.push({ ...recordOf({ id: `take-${1000 + count}`, song: oneOf(SONGS), at: TODAY + clock.now, worth: false }), next: 0 });
      } else if (is < 0.5 && one) {
        const { next: number, ...record } = one;
        one.next += 1;
        one.worth = one.worth || under(0.7);
        const part = { of: one.id, number, data: new Uint8Array(200) };
        if (!unanswered.has(one.id)) unanswered.set(one.id, []);
        unanswered.get(one.id).push(part);
        asked.push(recordings.write({ ...record, worth: one.worth }, part).then(note(one.id, unanswered.get(one.id))));
      } else if (is < 0.65 && one) {
        making.splice(making.indexOf(one), 1);
        if (one.worth && under(0.85)) {
          asked.push(recordings.end(one));
        } else {
          dropped.add(one.id);
          tab.dropped.push(one.id);
          asked.push(recordings.drop(one.id));
        }
      } else if (is < 0.7 && listed) {
        asked.push(recordings.rename(listed.id, under(0.7) ? `Name ${count}` : ''));
      } else if (is < 0.71 && listed) {
        unwanted.add(listed.id);
        asked.push(recordings.forget([listed.id]));
      } else if (is < 0.73 && listed) {
        const song = under(0.5) ? '' : listed.song;
        const ids = recordings.takes.filter((other) => !song || other.song === song).map(({ id }) => id);
        for (const id of ids) unwanted.add(id);
        asked.push(recordings.forget(ids, song));
      } else if (is < 0.732) {
        const song = oneOf(SONGS);
        lost.add(song);
        asked.push(recordings.forgetSong(song));
      } else if (is < 0.74) {
        const [from, to] = [oneOf(SONGS), oneOf(SONGS)];
        if (lost.has(from)) lost.add(to);
        asked.push(recordings.moveSong(from, to));
      } else if (is < 0.78 && one) {
        asked.push(under(0.5) ? recordings.rest(one.id) : recordings.wake(one.id));
      } else if (is < 0.85) {
        asked.push(recordings.refresh());
      } else if (is < 0.9 && listed) {
        asked.push(recordings.parts(listed.id).then((parts) => {
          seen.read += parts ? 1 : 0;
          for (const [i, { of, number }] of (parts || []).entries()) assert.deepEqual([of, number], [listed.id, i]);
        }));
      } else if (is < 0.96) {
        box.trouble = under(0.8) ? null : troubles[oneOf(Object.keys(troubles))];
      } else if (is < 0.97) {
        // The page is gone: nothing that it has asked for and nobody has begun to do is ever done.
        box.trouble = never;
        tabs[tabs.indexOf(tab)] = openTab();
      } else {
        leave(tab);
        if (under(0.5)) tabs[tabs.indexOf(tab)] = openTab();
      }
    }

    // What must be so at every moment. `before` is what was there a moment ago.
    function check(before) {
      const { records, parts } = shared;
      const message = `seed ${seed}, ${clock.now / 1000} s`;
      assert.deepEqual(flawsOf(shared), [], message);
      for (const [key, { of, number }] of parts) assert.equal(key, `${of} ${number}`, message);
      const sizes = new Set([...records.values()].map(({ bytes, parts: all }) => bytes / all));
      assert.ok(sizes.size <= 1, `${message}: what is counted is what is there`);
      const isRefused = tabs.some(({ box }) => box.trouble === troubles.isFull);
      const hadRoom = !isRefused && bytesIn({ records: before }) < LIMIT - 3 * [...sizes, 250][0];
      assert.deepEqual(robbed, [], `${message}: they had a name, or were worth keeping as they were`);
      for (const [id, { song, making }] of before) {
        if (records.has(id) || unwanted.has(id) || dropped.has(id) || lost.has(song) || song === '') continue;
        assert.ok(making || !hadRoom, `${message}: there was room for ${id}`);
        seen.gone += 1;
      }
      for (const id of [...cut].filter((one) => records.has(one) && !records.get(one).making)) {
        cut.delete(id);
        seen.stayed += 1;
      }
    }

    for (let turn = 0; turn < 220; turn++) {
      const before = structuredClone(shared.records);
      act(oneOf(tabs));
      await clock.wait(under(0.15) ? 150 * next() : 2 * next());
      check(before);
    }

    // In the end all is well with the box: every answer comes, and another visit finds everything in order.
    for (const { box } of tabs) {
      box.trouble = null;
      box.comeBack();
    }
    await clock.wait(60);
    assert.equal(await stateOf(Promise.all(asked)), 'done', `seed ${seed}: nobody waits for ever`);
    await Promise.all(asked);
    for (const { recordings, making, dropped: own } of tabs) {
      await recordings.refresh();
      for (const id of own) assert.ok(!shared.records.has(id) || shared.records.get(id).name, `seed ${seed}: ${id} was dropped`);
      const begun = new Set(making.map(({ id }) => id));
      const complete = [...shared.records.values()].filter(({ id, making: since }) => !since && !begun.has(id));
      assert.deepEqual(new Set(recordings.takes.map(({ id }) => id).filter((id) => !begun.has(id))), new Set(complete.map(({ id }) => id)));
      recordings.destroy();
    }
    await clock.wait(61);
    const last = openTab();
    await last.recordings.refresh();
    assert.equal(clock.waiting(), 0);
    assert.deepEqual(new Set(last.list()), new Set(shared.records.keys()), `seed ${seed}: nothing is left unfinished`);
    assert.deepEqual(flawsOf(shared), []);
    for (const { id, name, song } of last.recordings.takes) {
      assert.ok(SONGS.includes(song));
      seen.named += name ? 1 : 0;
      const parts = await last.recordings.parts(id);
      // (One that was late was written although nobody could say so.)
      const least = Math.max(written.get(id) || 0, left.get(id) || 0);
      assert.ok(parts.length >= least, `seed ${seed}: ${id} has ${parts.length} parts of ${least}`);
    }
    return seen;
  }

  test('two tabs, a box that fails, hangs or is full, pages that vanish or are left: the list is true, nothing is left over', async () => {
    const all = [];
    for (let seed = 1; seed <= 40; seed++) all.push(await live(seed));
    const sum = (of) => all.reduce((total, seen) => total + of(seen), 0);
    const seen = [
      ({ fates }) => fates.kept, ({ fates }) => fates.full, ({ fates }) => fates.failed, ({ gone }) => gone, ({ named }) => named,
      ({ read }) => read, ({ stayed }) => stayed, ({ left }) => left, ({ marked }) => marked,
    ];
    for (const of of seen) assert.ok(sum(of) > 20, `${of}: ${sum(of)}`); // or the test would show nothing
  });
});

// ------------------------------------------------------------------ in a browser

const PIANO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>recordings test</title>
<script type="module">
import { createRecordings, indexedTakesBox } from './piano/recordings.js';

const promised = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const T = (window.T = {
  box: () => indexedTakesBox(window.indexedDB),
  haste: 1, // how many times as fast a limit is over
  // Recordings as the app has them. \`shift\`: how far the clock of the device is ahead, in ms. \`free\`: how many bytes the browser
  // says it has.
  start({ shift = 0, free = 1e12 } = {}) {
    T.recordings = createRecordings({
      box: T.box(), later: (run, ms) => setTimeout(run, ms / T.haste), cancelLater: (id) => clearTimeout(id),
      date: () => Date.now() + shift, estimate: async () => ({ usage: 0, quota: free }),
    });
    return T.recordings;
  },
  recordOf: (more) => ({
    id: 'take-1', song: 'own-a', at: Date.now(), name: '', seconds: 5, bytes: 0, input: 'mic', mode: 'follow', hands: 'both', tempo: 1,
    transpose: 0, title: 'Chorus 1', steps: 52, confirmed: 46, wrong: 3, rounds: 1, worth: true, ...more,
  }),
  // The part \`n\` of a recording, the same every time.
  partOf(n, bytes = 5000) {
    const data = new Uint8Array(bytes);
    let last = n + 1;
    for (let i = 0; i < bytes; i++) data[i] = last = (last * 48271) % 2147483647;
    return {
      from: n * 5,
      strikes: [n * 5 + 0.1, n * 5 + 1 / 3],
      sound: [{ frame: n * 240000, step: 2, count: 2 * bytes, peak: 0.1 + n / 100, data }],
      pages: [{ at: n * 5 + 0.1, step: n, message: null, lastAdvance: undefined, results: [{ step: n, offset: -0, status: 'hit' }] }],
    };
  },
  // Keeps a whole recording, and says what became of it.
  async record(more, parts, bytes) {
    const all = [];
    for (let n = 0; n < parts; n++) all.push(await T.recordings.write(T.recordOf(more), T.partOf(n, bytes)));
    all.push(await T.recordings.end(T.recordOf({ ...more, seconds: 5 * parts })));
    return all.every((fate) => fate === 'kept') ? 'kept' : all;
  },
  // Whether two things are the same in every value.
  same: (a, b) => Object.is(a, b) || (Object(a) === a && Object(b) === b && Object.getPrototypeOf(a) === Object.getPrototypeOf(b) &&
    Object.keys(a).join() === Object.keys(b).join() && Object.keys(a).every((key) => T.same(a[key], b[key]))),
  isWhole: async (id, parts, bytes) => T.same(await T.recordings.parts(id), Array.from({ length: parts }, (_, n) => T.partOf(n, bytes))),
  look: () => ({ keeps: T.recordings.keeps, takes: T.recordings.takes.map(({ id, name }) => (name ? id + ' ' + name : id)) }),
  // What is really in the database, looked at past the module.
  async raw() {
    const database = await promised(indexedDB.open('piano-follow-takes'));
    const both = database.transaction(['takes', 'parts']);
    const isOver = new Promise((resolve) => (both.oncomplete = resolve));
    const list = promised(both.objectStore('takes').getAll());
    const keys = await promised(both.objectStore('parts').getAllKeys());
    const records = await list;
    await isOver; // closed before that, it would still be in the way of whoever comes next
    database.close();
    return { version: database.version, records, keys };
  },
  // The names of the stores out of which values are read from now on.
  watch() {
    const names = [];
    for (const method of ['get', 'getAll', 'openCursor']) {
      const real = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (...rest) {
        names.push(this.name);
        return real.apply(this, rest);
      };
    }
    return names;
  },
  // Any request to IndexedDB, and what came of it: 'done', 'blocked' (somebody does not let go), or the name of an error.
  settled: (request) => new Promise((resolve) => {
    request.onblocked = () => resolve('blocked');
    request.onerror = () => resolve(request.error.name);
    request.onsuccess = () => resolve('done');
  }),
});
window.pageReady = true;
</script>
`;
const SLOW = { timeout: 120000 }; // a limit for a browser that hangs

describe('the IndexedDB of a browser', () => {
  let tmp;
  let site;
  let browser;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-recordings-'));
    fs.symlinkSync(PIANO, path.join(tmp, 'piano'), 'dir');
    fs.writeFileSync(path.join(tmp, 'page.html'), PAGE);
    site = await startServer(tmp);
    browser = await chromium.launch();
  });
  after(async () => {
    if (browser) await browser.close().catch(() => {});
    if (site) await site.close();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  // Runs a test in a browser that has kept nothing yet; `tab()` opens another tab of it. No page may report an error. `isOnDisk`: it
  // keeps things in files, as the browser of a person does, which takes longer than in memory.
  const inBrowser = (body, { isOnDisk = false } = {}) => async () => {
    const context = await (isOnDisk ? chromium.launchPersistentContext(path.join(tmp, 'profile')) : browser.newContext());
    const errors = [];
    const tab = async () => {
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(String(error)));
      page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
      await page.goto(`${site.url}/page.html`);
      await page.waitForFunction(() => window.pageReady);
      return page;
    };
    try {
      await body(tab, context);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  };

  const look = (page) => page.evaluate(() => T.look());
  // What is in the database; it must be all in one piece.
  async function rawOf(page) {
    const raw = await page.evaluate(() => T.raw());
    assert.deepEqual(flawsIn(raw.records, raw.keys), []);
    return raw;
  }

  test('what one visit keeps is there on the next, value by value; the list is read without the parts', SLOW, inBrowser(async (tab) => {
    const page = await tab();
    assert.deepEqual(await page.evaluate(async () => {
      await T.start().refresh();
      const kept = [await T.record({}, 45), await T.record({ id: 'take-2', at: 5, song: 'own-b' }, 1)];
      return [...kept, await T.recordings.rename('take-2', 'Mine')];
    }), ['kept', 'kept', true]);
    await page.close();
    const next = await tab();
    const seen = await next.evaluate(async () => {
      const names = T.watch();
      await T.start().refresh();
      await T.record({ id: 'take-3', at: 7 }, 3);
      await T.recordings.moveSong('own-b', 'own-c');
      await T.recordings.forget(['take-3']);
      const again = await T.recordings.write(T.recordOf(), T.partOf(9));
      const { takes, bytes, keeps } = T.recordings;
      const read = [...new Set(names)];
      return { again, takes, bytes, keeps, read, whole: [await T.isWhole('take-1', 45), await T.isWhole('take-2', 1)] };
    });
    assert.deepEqual([seen.read, seen.whole, seen.keeps], [['takes'], [true, true], true]);
    assert.equal(seen.again, 'failed', 'there is one with this id');
    const [first, second] = seen.takes;
    assert.deepEqual([first.id, first.seconds, second.id, second.at], ['take-1', 225, 'take-2', 5]);
    assert.deepEqual([second.name, second.song, seen.takes.length, seen.bytes], ['Mine', 'own-c', 2, first.bytes + second.bytes]);
    const { version, keys, records } = await rawOf(next);
    assert.deepEqual([version, keys.length, records.map(({ parts }) => parts)], [1, 46, [45, 1]]);
  }));

  test('the page is killed while it writes: what it was told is kept is there on the next visit', SLOW, inBrowser(async (tab, context) => {
    const page = await tab();
    let told = 0;
    let enough;
    const isEnough = new Promise((resolve) => (enough = resolve));
    await page.exposeFunction('tell', (parts) => {
      told = parts;
      if (parts === 12) enough();
    });
    await page.evaluate(() => {
      T.start();
      const goOn = async (n) => {
        if ((await T.recordings.write(T.recordOf({ seconds: 5 * n + 5 }), T.partOf(n, 120000))) !== 'kept') return;
        window.tell(n + 1);
        goOn(n + 1);
      };
      goOn(0);
    });
    await isEnough;
    const control = await context.newCDPSession(page);
    const crash = page.waitForEvent('crash');
    control.send('Page.crash').catch(() => {}); // nobody is there any more to answer that
    await crash;
    const next = await tab();
    const { keys } = await rawOf(next);
    assert.ok(keys.length >= told && told >= 12, `${keys.length} parts, ${told} were told`);
    await next.evaluate(() => T.start().refresh());
    assert.deepEqual(await look(next), { keeps: true, takes: [] });
    await next.evaluate(() => T.start({ shift: 61000 }).refresh());
    assert.deepEqual(await look(next), { keeps: true, takes: ['take-1'] });
    assert.equal(await next.evaluate(() => T.recordings.takes[0].seconds), 5 * keys.length);
    assert.ok(await next.evaluate((parts) => T.isWhole('take-1', parts, 120000), keys.length));
  }));

  test('the page is closed, loaded again or left while it writes: the next one has all of it, and at once', SLOW, inBrowser(async (tab) => {
    for (const goes of ['is closed', 'is loaded again', 'is left']) {
      for (const written of [0, 2]) {
        const page = await tab();
        await page.evaluate(async (count) => {
          await T.start().refresh();
          const record = T.recordOf({ seconds: 5 * count + 10 });
          for (let n = 0; n < count; n++) await T.recordings.write(record, T.partOf(n, 300000));
          const parts = [T.partOf(count, 300000), T.partOf(count + 1, 300000)];
          // When the second of these is called what the first has begun waits for an answer.
          addEventListener('pagehide', () => {
            for (const part of parts) T.recordings.write(record, part);
          });
          addEventListener('pagehide', () => {
            T.recordings.rest('take-1');
            T.recordings.hurry(record, parts);
          });
        }, written);
        if (goes === 'is closed') await page.close();
        else if (goes === 'is loaded again') await page.reload();
        else await page.goto(`${site.url}/page.html?another`);
        const next = goes === 'is closed' ? await tab() : page;
        await next.waitForFunction(() => window.pageReady);
        await next.evaluate(() => T.start().refresh());
        assert.deepEqual(await look(next), { keeps: true, takes: ['take-1'] }, `the page ${goes}, ${written} parts were there`);
        assert.ok(await next.evaluate((parts) => T.isWhole('take-1', parts, 300000), written + 2));
        assert.equal(await next.evaluate(() => T.recordings.takes[0].seconds), 5 * written + 10);
        await rawOf(next);
        await next.evaluate(() => T.recordings.forget('take-1'));
        await next.close();
      }
    }
  }, { isOnDisk: true }));

  test('two tabs record at once in little room: both are kept, others go, the one with a name stays', SLOW, inBrowser(async (tab) => {
    const [here, there] = [await tab(), await tab()];
    await here.evaluate(async () => {
      await T.start({ free: 120000 }).refresh(); // for them half of that: twelve parts
      for (const day of [1, 2, 3, 4]) await T.record({ id: `take-${day}`, at: day * 864e5, name: day === 1 ? 'Mine' : '' }, 2);
    });
    const { records } = await rawOf(here);
    const taken = bytesIn({ records: new Map(records.map((one) => [one.id, one])) });
    await there.evaluate((free) => T.start({ free }).refresh(), 120000 - taken);
    const both = await Promise.all([here, there].map((page, i) => page.evaluate((id) => T.record({ id }, 4), `take-new-${i}`)));
    assert.deepEqual(both, ['kept', 'kept']);
    await rawOf(here);
    for (const [i, page] of [here, there].entries()) {
      await page.evaluate(() => T.recordings.refresh());
      const { takes } = await look(page);
      assert.ok(takes.length < 6 && ['take-1 Mine', 'take-new-0', 'take-new-1'].every((one) => takes.includes(one)), takes.join());
      assert.ok(await page.evaluate((id) => T.isWhole(id, 4), `take-new-${1 - i}`), 'each can hear what the other has recorded');
    }
  }));

  test('the browser has less room than it says: others go, but for the named; the new one stays', SLOW, inBrowser(async (tab, context) => {
    const page = await tab();
    // (Before anything is written: Chromium remembers for a while what room it has found.)
    await (await context.newCDPSession(page)).send('Storage.overrideQuotaForOrigin', { origin: site.url, quotaSize: 1200000 });
    await page.evaluate(async () => {
      await T.start().refresh();
      for (const day of [1, 2, 3]) await T.record({ id: `take-${day}`, at: day * 864e5, name: day === 1 ? 'Mine' : '' }, 5, 60000);
    });
    const seen = await page.evaluate(async () => {
      const all = [];
      for (let n = 0; n === 0 || (all.at(-1).fate === 'kept' && n < 50); n++) {
        const fate = await T.recordings.write(T.recordOf({ id: 'take-new' }), T.partOf(n, 60000));
        all.push({ fate, ...T.look() });
      }
      return all;
    });
    const most = seen.length - 1;
    assert.deepEqual([seen[most].fate, seen[most].keeps, seen[most].takes], ['full', true, ['take-new', 'take-1 Mine']]);
    assert.ok(most > 8, `${most} parts were kept before`);
    assert.deepEqual([...new Set(seen.slice(0, most).map(({ takes }) => takes.length))], [3, 2, 1], 'one by one');
    const { records } = await rawOf(page);
    assert.deepEqual(records.map(({ id, parts, making }) => [id, parts, making]), [['take-1', 5, 0], ['take-new', most, 0]]);
    assert.ok(await page.evaluate((parts) => T.isWhole('take-new', parts, 60000), most), 'what was written of the new one is there');
    assert.equal(await page.evaluate(() => T.record({ id: 'take-short' }, 4, 60000)), 'kept', 'a shorter one has room');
    assert.deepEqual((await look(page)).takes, ['take-short', 'take-1 Mine'], 'the one that had to stop has gone for it');
    assert.ok(await page.evaluate(() => T.isWhole('take-1', 5, 60000)));
  }));

  test('another tab holds on to the store: a part that is written too late is a part of it all the same', SLOW, inBrowser(async (tab) => {
    const [here, there] = [await tab(), await tab()];
    await here.evaluate(() => T.start().refresh().then(() => T.record({ id: 'take-0' }, 2)));
    await here.evaluate(() => T.recordings.write(T.recordOf(), T.partOf(0)));
    await there.evaluate(() => {
      T.busy = true;
      indexedDB.open('piano-follow-takes').onsuccess = ({ target: { result } }) => {
        const parts = result.transaction(['takes', 'parts'], 'readwrite').objectStore('parts');
        const goOn = () => T.busy && (parts.count().onsuccess = goOn);
        goOn();
        T.isHolding = true;
      };
    });
    await there.waitForFunction(() => T.isHolding);
    assert.equal(await here.evaluate(() => {
      T.haste = 20;
      return T.recordings.write(T.recordOf(), T.partOf(1));
    }), 'failed');
    assert.deepEqual(await look(here), { keeps: false, takes: ['take-0'] });
    await there.evaluate(() => (T.busy = false));
    assert.equal((await rawOf(there)).keys.length, 4, 'it was written after all');
    await here.evaluate(() => {
      T.haste = 1;
      return T.recordings.refresh();
    });
    const { keeps, takes } = await look(here);
    assert.deepEqual([keeps, takes.sort()], [true, ['take-0', 'take-1']]);
    assert.ok(await here.evaluate(() => T.isWhole('take-1', 2)), 'as far as it was written');
    assert.equal((await rawOf(here)).keys.length, 4);
  }));

  test('all deleted while something is recorded: nobody has to wait for that, and the next one is kept', SLOW, inBrowser(async (tab) => {
    const [here, there] = [await tab(), await tab()];
    await here.evaluate(() => T.start().refresh().then(() => T.record({ id: 'take-0' }, 2)));
    await here.evaluate(() => T.recordings.write(T.recordOf(), T.partOf(0)));
    assert.equal(await there.evaluate(() => T.settled(indexedDB.deleteDatabase('piano-follow-takes'))), 'done');
    assert.equal(await here.evaluate(() => T.recordings.write(T.recordOf(), T.partOf(1))), 'failed');
    assert.equal(await here.evaluate(() => T.record({ id: 'take-2' }, 2)), 'kept');
    assert.deepEqual(await look(here), { keeps: true, takes: ['take-2'] });
    assert.equal((await rawOf(here)).keys.length, 2);
    // Recordings that are done let go for good, and a newer version of the page need not wait for an older one.
    assert.equal(await there.evaluate(() => T.settled(indexedDB.open('piano-follow-takes', 2))), 'done');
    assert.equal(await here.evaluate(() => T.record({ id: 'take-3' }, 1)).then((fates) => fates[0]), 'failed');
    assert.deepEqual(await look(here), { keeps: false, takes: ['take-2'] });
  }));

  test('the box by itself: what cannot be written down, or is not wanted, leaves everything as it was', SLOW, inBrowser(async (tab) => {
    const page = await tab();
    const seen = await page.evaluate(async () => {
      const box = T.box();
      const isRefused = (work) => work.then(() => false, () => true);
      const all = [];
      const kinds = new Set();
      const real = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...rest) {
        const transaction = real.apply(this, rest);
        kinds.add(`${transaction.mode} ${transaction.durability}`);
        return transaction;
      };
      await box.open();
      all.push(await box.change('take-1', () => null, 0, { n: 0 }));
      all.push(await box.change('take-1', () => undefined));
      all.push(await isRefused(box.change('take-1', () => ({ id: 'take-1', parts: 1 }), 0, { run() {} })));
      all.push(await box.list(), await box.read('take-1', 0, 9));
      await box.change('take-1', () => ({ id: 'take-1', parts: 1 }), 0, { n: 0 });
      await box.change('take-10', () => ({ id: 'take-10', parts: 1 }), 0, { n: 10 });
      all.push(await box.change('take-1', () => null, 0, { n: 5 }), await box.read('take-1', 0, 9));
      all.push(await box.revise((list) => list.filter(({ id }) => id !== 'take-1')));
      all.push(await box.read('take-1', 0, 9), await box.read('take-10', 0, 9), await box.read('take-10', 1, 9));
      // Without an answer it is the same: all of it, or nothing.
      const throws = (work) => {
        try {
          work();
        } catch {
          return true;
        }
        return false;
      };
      all.push(throws(() => box.hurry({ id: 'take-10', parts: 3 }, 1, [{ n: 11 }, { run() {} }])), await box.list());
      const underWay = isRefused(box.change('take-10', () => null)); // it waits for an answer, and must not be waited for
      all.push(throws(() => box.hurry({ id: 'take-10', parts: 3 }, 1, [{ n: 11 }, { n: 12 }])), await underWay, await box.list());
      all.push(await box.read('take-10', 0, 9));
      box.close();
      all.push(await isRefused(box.list()), throws(() => box.hurry({ id: 'take-10', parts: 1 }, 0, [{ n: 0 }])));
      return { all, kinds: [...kinds].sort() };
    });
    const ten = { id: 'take-10', parts: 1 };
    assert.deepEqual(seen.all, [
      null, null, true, [], [], null, [{ n: 0 }], [ten], [], [{ n: 10 }], [], true, [ten], false, true, [{ ...ten, parts: 3 }],
      [{ n: 10 }, { n: 11 }, { n: 12 }], true, true,
    ]);
    // What is said to be written is on the disk. (Of what a page writes as it goes nothing is said, and it has no time for that.)
    assert.deepEqual(seen.kinds, ['readonly strict', 'readwrite relaxed', 'readwrite strict']);
  }));

  test('a database that is none of ours, and a browser without any: nothing is kept, and it says so', SLOW, inBrowser(async (tab) => {
    const page = await tab();
    await page.evaluate(() => T.settled(indexedDB.open('piano-follow-takes', 1)));
    const fates = [await page.evaluate(() => T.start().refresh().then(() => T.record({}, 1))), await look(page)];
    await page.evaluate(() => Object.defineProperty(window, 'indexedDB', { value: undefined }));
    fates.push(await page.evaluate(() => T.start().refresh().then(() => T.record({}, 1))), await look(page));
    assert.deepEqual(fates, [['failed', 'failed'], { keeps: false, takes: [] }, ['failed', 'failed'], { keeps: false, takes: [] }]);
    assert.equal(indexedTakesBox(undefined), null);
  }));
});
