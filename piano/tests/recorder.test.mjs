// What is played on its way into the browser (recorder.js): with made-up playing, over boxes that work, are slow, fail, never answer
// or are full, on a clock the test turns. That the app says what it is to say, and when, is tested in app.test.mjs.
// Run: node --test piano/tests/recorder.test.mjs

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createRecorder } from '../recorder.js';
import { readTake, secondsOf } from '../take.js';
import { createTakesBox, flawsIn, noRoom } from './fixtures/boxes.js';
import { createPlayer } from './fixtures/player.js';
import { chunk } from './fixtures/take-sessions.js';

const TODAY = new Date(2026, 11, 27, 19, 30).getTime();
const never = () => new Promise(() => {});

// A clock that the test turns: `now` in seconds. Between two seconds everything runs that does not wait for it.
function createClock() {
  const timers = new Map();
  let count = 0;
  const clock = {
    now: 0,
    timers,
    later(run, ms) {
      count += 1;
      timers.set(count, { at: clock.now + ms / 1000, run });
      return count;
    },
    cancelLater: (id) => timers.delete(id),
    async settle() {
      for (let i = 0; i < 30; i++) await new Promise(setImmediate);
    },
    async wait(seconds) {
      const until = clock.now + seconds;
      await clock.settle();
      for (;;) {
        const [id, next] = [...timers].filter(([, { at }]) => at <= until + 1e-9).sort(([, a], [, b]) => a.at - b.at)[0] || [];
        if (!next) break;
        timers.delete(id);
        clock.now = Math.max(clock.now, next.at);
        next.run();
        await clock.settle();
      }
      clock.now = until;
    },
  };
  return clock;
}

const STEPS = 400;
const ABOUT = { song: 'own-a', mode: 'follow', hands: 'both', tempo: 1, transpose: 0, title: 'Chorus 1' };

// A page with its recorder, and somebody who plays on it: a strike every second, and by microphone the sound of that second. (What
// is written while somebody plays reaches seven seconds back: of those the take is not certain yet. And nothing is written before
// ten seconds are certain, for that much is worth keeping. So the first part is asked for in the twentieth second.)
function createDesk({ box = createTakesBox(), estimate, clock = createClock(), date = TODAY } = {}) {
  const player = createPlayer({ count: STEPS, late: 0 });
  player.steps.forEach((step, index) => Object.assign(step, { tick: index * 240 }));
  const errors = [];
  const recorder = createRecorder({
    box, estimate, date: () => date + clock.now * 1000, wall: () => 700 + clock.now, later: clock.later, cancelLater: clock.cancelLater,
    enter(work) {
      try {
        work();
      } catch (error) {
        errors.push(error);
      }
    },
    track: (promise) => promise.catch((error) => errors.push(error)),
    onChange: () => (desk.changes += 1),
  });
  const desk = {
    box, clock, recorder, player, errors, changes: 0, about: { ...ABOUT, input: 'keys' }, pass: null,
    follow: () => recorder.follow(player.takes.current, desk.about, player.steps, desk.pass),
    async begin() {
      await recorder.begin();
      await clock.settle();
      return desk;
    },
    // Another pass begins,
    start(about = {}) {
      Object.assign(desk.about, about);
      desk.pass = { over: false };
      player.about = { ...player.about, input: desk.about.input, mode: desk.about.mode, pass: desk.pass };
      return desk;
    },
    // it is played for so many seconds,
    async go(seconds, bytes = 1000) {
      player.play();
      desk.follow();
      for (let i = 0; i < seconds; i++) {
        player.strike(1);
        if (desk.about.input === 'mic') player.takes.sound(chunk(player.now - 1, 1, bytes));
        await clock.wait(1);
        desk.follow();
        recorder.ask(player.now);
      }
      return desk;
    },
    // they wait for so long before they go on,
    async idle(seconds) {
      for (let i = 0; i < seconds; i++) {
        player.wait(1).render();
        await clock.wait(1);
        desk.follow();
        recorder.ask(player.now);
      }
      return desk;
    },
    // and nobody is followed any more, for now or for good.
    async rest(isOver = true) {
      player.pause();
      desk.pass.over = isOver;
      recorder.rest(player.now, desk.pass);
      await clock.settle();
      return desk;
    },
    async play(seconds, about, bytes) {
      await desk.start(about).go(seconds, bytes);
      await desk.rest();
      await clock.wait(1);
      return desk;
    },
    // The page is left just as it is: from now on nothing is answered.
    leave(isOver = false) {
      if (player.follows) player.pause();
      desk.pass.over = isOver;
      recorder.rest(player.now, desk.pass);
      recorder.leave();
      box.leave();
      return desk;
    },
    list: (song = 'own-a') => recorder.list(song),
    ids: () => desk.list().map(({ id }) => id),
    written: () => box.asked.filter((line) => line.startsWith('write')).map((line) => line.replace(/take-\S+/, '').replace(/\s+/, ' ')),
    said: () => [recorder.keeps, recorder.why, recorder.older],
    // Whatever has happened: nothing in the box that no list knows of, and nothing went wrong.
    end() {
      assert.deepEqual(errors, []);
      if (box) assert.deepEqual(flawsIn([...box.records.values()], [...box.parts.keys()].map(keyOf)), []);
      recorder.destroy();
      assert.equal(clock.timers.size, 0, 'it leaves no timer');
    },
  };
  return desk;
}

const keyOf = (line) => [line.split(' ')[0], Number(line.split(' ')[1])];

// What there is to hear of a pass, and whether it is what was played, to the last value.
async function assertWhole(desk, player) {
  assert.deepEqual(desk.list().map(({ seconds, kept }) => [seconds, kept]), [[secondsOf(player.takes.best), true]]);
  assert.deepEqual(await desk.recorder.read(desk.ids()[0], player.steps), player.takes.best);
}

// Another visit some minutes later, over what the last one has left in the box.
const visitAfter = (desk, seconds = 300) => (
  createDesk({ box: desk.box.another(), date: TODAY + (desk.clock.now + seconds) * 1000 }).begin()
);

describe('what is played is written down while it is played', () => {
  test('from when it is worth it a part every five seconds, and the rest when nobody is followed; then it is in the list', async () => {
    const desk = await createDesk().begin();
    assert.equal(desk.recorder.due, Infinity);
    desk.start();
    await desk.go(4);
    assert.deepEqual([desk.written(), desk.recorder.due], [[], 705]);
    await desk.go(15);
    assert.deepEqual([desk.written(), desk.recorder.due], [[], 720]);
    await desk.go(8);
    assert.deepEqual([desk.written(), desk.recorder.due], [['write 0', 'write 1'], 730]);
    assert.deepEqual(desk.ids(), [], 'one that is being made is in no list');
    await desk.rest();
    assert.deepEqual(desk.written(), ['write 0', 'write 1', 'write 2']);
    const [{ id, ...entry }] = desk.list();
    assert.match(id, /^take-[a-z0-9-]+$/);
    assert.deepEqual(entry, {
      at: TODAY, name: '', seconds: 27, input: 'keys', mode: 'follow', hands: 'both', tempo: 1, transpose: 0, title: 'Chorus 1',
      steps: STEPS, confirmed: 27, wrong: 0, rounds: 0, kept: true,
    });
    assert.equal(entry.seconds, secondsOf(desk.player.takes.best), 'as long as it is when it is heard');
    assert.deepEqual([desk.recorder.held(id), desk.recorder.idOf(desk.player.takes.best)], [null, id]);
    assert.deepEqual([desk.said(), desk.recorder.due], [[true, '', false], Infinity]);
    assert.deepEqual(desk.recorder.room, { count: 1, songs: 1, bytes: desk.recorder.room.bytes, limit: 500e6 });
    assert.ok(desk.recorder.room.bytes > 500);
    desk.end();
  });

  test('by microphone the last sound comes a moment later, and is waited for', async () => {
    const desk = await createDesk().begin();
    await desk.start({ input: 'mic' }).go(22);
    desk.player.wait(0.4).pause();
    desk.pass.over = true;
    desk.recorder.rest(desk.player.now, desk.pass);
    await desk.clock.wait(0.2);
    desk.player.takes.sound(chunk(desk.player.now - 0.4, 0.4)); // what was left over
    assert.deepEqual([desk.written().length, desk.ids()], [2, []]);
    await desk.clock.wait(0.9);
    assert.deepEqual([desk.written().length, desk.ids().length], [3, 1]);
    const take = await desk.recorder.read(desk.ids()[0], desk.player.steps);
    assert.deepEqual(take, desk.player.takes.best, 'what is kept is all there was, to the last value');
    desk.end();
  });

  test('of what was not worth it nothing is ever written, and nothing stays', async () => {
    const desk = await createDesk().begin();
    await desk.play(6);
    await desk.start().go(3);
    await desk.idle(60);
    await desk.rest();
    assert.deepEqual([desk.box.asked.filter((line) => line !== 'list'), desk.ids(), desk.said()], [['open'], [], [true, '', false]]);
    desk.end();
  });

  test('in a pause it rests, and it goes on in its own pass; another pass, or none, is its end', async () => {
    for (const other of [() => ({ over: false }), () => null, (pass) => Object.assign(pass, { over: true })]) {
      const desk = await createDesk().begin();
      await desk.start().go(12);
      await desk.rest(false);
      await desk.clock.wait(100);
      assert.deepEqual([desk.ids(), desk.recorder.due, desk.written().length], [[], Infinity, 1]);
      await desk.go(12);
      const parts = desk.written().length;
      assert.ok(parts > 1);
      await desk.rest(false);
      desk.recorder.rest(desk.player.now, desk.pass);
      await desk.clock.settle();
      assert.deepEqual([desk.ids(), desk.written().length], [[], parts + 1], 'told again, it is no news');
      desk.recorder.rest(desk.player.now, other(desk.pass));
      await desk.clock.settle();
      assert.deepEqual(desk.list().map(({ seconds, confirmed }) => [seconds, confirmed]), [[24, 24]]);
      desk.end();
    }
  });

  test('a sound that comes in a pause is written there, or with the next part if play goes on at once', async () => {
    for (const pause of [0.5, 3]) {
      const desk = await createDesk().begin();
      await desk.start({ input: 'mic' }).go(12);
      await desk.rest(false);
      const before = desk.written().length;
      desk.player.takes.sound(chunk(desk.player.now, 0.3));
      await desk.clock.wait(pause);
      assert.equal(desk.written().length - before, pause > 1 ? 1 : 0);
      desk.player.wait(pause);
      await desk.go(12);
      assert.ok(desk.written().length > before + 1);
      await desk.rest();
      await desk.clock.wait(1);
      assert.deepEqual(await desk.recorder.read(desk.ids()[0], desk.player.steps), desk.player.takes.best);
      desk.end();
    }
  });

  test('one take after the other without a moment between them: two recordings, each with its own sound', async () => {
    const desk = await createDesk().begin();
    await desk.start({ input: 'mic' }).go(12);
    const first = desk.player.takes.current;
    desk.start({ title: 'Chorus 2' });
    await desk.go(12);
    assert.deepEqual(desk.list().map(({ title }) => title), ['Chorus 1'], 'the first is in the list while the second is played');
    await desk.rest();
    await desk.clock.wait(1);
    assert.deepEqual(desk.list().map(({ title, seconds }) => [title, seconds]), [['Chorus 2', 12], ['Chorus 1', 12]]);
    assert.deepEqual(await desk.recorder.read(desk.recorder.idOf(first), desk.player.steps), first);
    desk.end();
  });

  test('what is said of it is what holds at the end, and it belongs to the moment at which it began', async () => {
    const desk = await createDesk().begin();
    await desk.start({ mode: 'along', tempo: 0.5 }).go(6);
    desk.about.tempo = 0.7;
    await desk.go(6);
    await desk.rest();
    const [{ at, mode, tempo }] = desk.list();
    assert.deepEqual([at, mode, tempo], [TODAY, 'along', 0.7]);
    desk.end();
  });

  test('it is closed where the song or the hands are others now, with all that was played', async () => {
    const desk = await createDesk().begin();
    await desk.start().go(12);
    desk.player.pause();
    desk.recorder.close(desk.player.now);
    desk.player.takes.clear();
    await desk.clock.settle();
    assert.deepEqual(desk.list().map(({ seconds }) => seconds), [12]);
    desk.recorder.close(desk.player.now); // where there is none that is nothing
    desk.end();
  });
});

describe('how long ever nobody plays, and whenever the page is left', () => {
  // What comes between the first notes and the last: how long it takes, and whether another page may take what there is for left.
  const BREAKS = {
    'a pause': async (desk) => {
      await desk.rest(false);
      await desk.clock.wait(200);
    },
    'a wait': (desk) => desk.idle(200),
  };

  test('all there was by then is there on the next visit, and at once, be it over or not', async () => {
    for (const input of ['keys', 'mic']) {
      for (const [seconds, isOver] of [[12, false], [12, true], [23, false], [27, true]]) {
        const desk = await createDesk().begin();
        await desk.start({ input }).go(seconds);
        desk.leave(isOver);
        const next = await visitAfter(desk, 1);
        assert.equal(next.list()[0].seconds, seconds);
        await assertWhole(next, desk.player);
        next.end();
        desk.recorder.destroy();
      }
    }
  });

  test('by microphone it has the last sound as well, where that has come by then', async () => {
    for (const since of [0, 0.5]) {
      const desk = await createDesk().begin();
      await desk.start({ input: 'mic' }).go(23);
      desk.player.pause();
      desk.recorder.rest(desk.player.now, desk.pass);
      await desk.clock.wait(since); // it may have been written down by then that it rests
      desk.player.takes.sound(chunk(desk.player.now, 0.3));
      desk.leave();
      const next = await visitAfter(desk, 1);
      await assertWhole(next, desk.player);
      next.end();
      desk.recorder.destroy();
    }
  });

  test('a pause or a wait of any length costs nothing of it, whatever another page makes of it meanwhile', async () => {
    for (const [kind, pass] of Object.entries(BREAKS)) {
      for (const before of [3, 6, 12, 23]) {
        for (const isLeft of [false, true]) {
          const desk = await createDesk().begin();
          await desk.start({ input: 'mic' }).go(before);
          const other = await createDesk({ box: desk.box.another(), clock: desk.clock }).begin();
          await pass(desk);
          await other.recorder.refresh();
          assert.equal(other.ids().length, kind === 'a pause' && before >= 12 ? 1 : 0, `${kind} after ${before} s`);
          await desk.go(isLeft && before >= 12 ? 3 : 20);
          if (isLeft) desk.leave();
          else await desk.rest();
          await desk.clock.wait(1);
          await other.recorder.refresh();
          await assertWhole(other, desk.player);
          other.recorder.destroy();
          desk.recorder.destroy();
        }
      }
    }
  });

  test('while somebody waits the store hears of it twice a minute and no more, and in a pause not at all', async () => {
    const desk = await createDesk().begin();
    await desk.start().go(27);
    await desk.idle(20); // what was not certain is written
    const asked = () => desk.box.asked.splice(0).filter((line) => line !== 'list').map((line) => line.split(' ')[0]);
    asked();
    await desk.idle(300);
    assert.deepEqual(asked(), Array(10).fill('change'));
    await desk.rest(false);
    asked();
    await desk.clock.wait(300);
    assert.deepEqual(asked(), []);
    await desk.rest();
    desk.end();
  });

  test('the page comes back out of the memory of the browser: play goes on, and it is one recording and whole', async () => {
    for (const before of [12, 23]) {
      const desk = await createDesk().begin();
      await desk.start({ input: 'mic' }).go(before);
      desk.leave();
      await desk.clock.wait(3);
      const other = await createDesk({ box: desk.box.another(), clock: desk.clock }).begin();
      assert.equal(await other.recorder.rename(other.ids()[0], 'Meanwhile'), true);
      desk.box.comeBack();
      await desk.clock.settle();
      await desk.go(12);
      await desk.rest();
      await desk.clock.wait(1);
      await assertWhole(desk, desk.player);
      assert.equal(desk.list()[0].name, 'Meanwhile');
      other.recorder.destroy();
      desk.end();
    }
  });

  test('left behind is nothing that was not worth it yet, that was not wanted, or that could not be kept', async () => {
    const ways = {
      'not worth it yet': (desk) => desk.go(6),
      'not wanted': async (desk) => {
        await desk.go(23);
        desk.recorder.stop();
        await desk.clock.settle();
      },
      refused: async (desk) => {
        desk.box.trouble = () => {
          throw noRoom();
        };
        await desk.go(23);
        desk.box.trouble = null;
      },
      'gone since': async (desk) => {
        await desk.go(23);
        await desk.rest(false);
        await desk.clock.wait(20);
        for (const map of [desk.box.records, desk.box.parts]) map.clear();
        desk.player.takes.sound(chunk(desk.player.now, 0.3));
      },
    };
    for (const [kind, play] of Object.entries(ways)) {
      const desk = await createDesk().begin();
      await play(desk.start({ input: 'mic' }));
      desk.leave();
      assert.deepEqual([desk.box.records.size, desk.box.parts.size, desk.errors], [0, 0, []], kind);
      desk.recorder.destroy();
    }
  });

  test('something was wrong with it just before: what was written by then is there', async () => {
    const desk = await createDesk().begin();
    await desk.start().go(27);
    desk.recorder.fail();
    desk.leave();
    const next = await visitAfter(desk, 1);
    assert.equal(next.list()[0].seconds, 18);
    next.end();
    desk.recorder.destroy();
  });
});

describe('what cannot be kept can still be heard', () => {
  test('a browser that keeps nothing: every pass stays until the page is closed', async () => {
    const desk = await createDesk({ box: null }).begin();
    assert.deepEqual(desk.said(), [false, 'none', false], 'it is known before anything is played');
    for (const title of ['one', 'two', 'three']) await desk.play(12, { title, song: title === 'two' ? 'own-b' : 'own-a' });
    await desk.play(3);
    assert.deepEqual(desk.list().map(({ title, kept, seconds }) => [title, kept, seconds]), [['three', false, 12], ['one', false, 12]]);
    assert.deepEqual([...desk.recorder.counts()], [['own-a', 2], ['own-b', 1]]);
    assert.deepEqual(desk.recorder.room, { count: 0, songs: 0, bytes: 0, limit: 500e6 });
    const [three, one] = desk.ids();
    assert.equal(readTake(desk.recorder.held(one), desk.player.steps).strikes.length, 12);
    assert.equal(await desk.recorder.rename(one, 'My best'), false, 'a name would be gone with it');
    assert.equal(await desk.recorder.forget([one]), true);
    assert.deepEqual([desk.ids(), desk.recorder.held(one)], [[three], null]);
    assert.deepEqual(desk.said(), [false, 'none', false]);
    desk.end();
  });

  test('together they have 60 MB: the oldest goes, and that is said', async () => {
    const desk = await createDesk({ box: null }).begin();
    for (let i = 0; i < 3; i++) await desk.play(12, { input: 'mic', title: `${i}` }, 1.6e6);
    assert.deepEqual([desk.list().map(({ title }) => title), desk.recorder.older], [['2', '1', '0'], false]);
    await desk.play(12, { input: 'mic', title: '3' }, 1.6e6);
    assert.deepEqual([desk.list().map(({ title }) => title), desk.recorder.older], [['3', '2', '1'], true]);
    desk.recorder.stop();
    assert.deepEqual([desk.ids(), desk.recorder.older], [[], false]);
    desk.end();
  });

  test('full from the first byte: heard all the same, and nothing is kept until something has gone', async () => {
    const desk = await createDesk().begin();
    await desk.play(12, { title: 'before' });
    desk.box.trouble = (line) => {
      if (line.startsWith('write')) throw noRoom();
    };
    await desk.start({ title: 'full' }).go(11);
    assert.deepEqual(desk.said(), [true, '', false], 'who knows whether it will be worth it');
    await desk.go(11);
    assert.deepEqual(desk.said(), [false, 'full', false]);
    await desk.rest();
    const list = () => desk.list().map(({ title, kept, seconds }) => [title, kept, seconds]);
    assert.deepEqual(list(), [['full', false, 22], ['before', true, 12]]);
    assert.deepEqual(desk.said(), [false, 'full', false]);
    desk.box.trouble = null;
    await desk.play(12, { title: 'after' });
    assert.deepEqual(desk.said(), [true, '', false], 'it is tried again every time');
    assert.deepEqual(list(), [['after', true, 12], ['full', false, 22], ['before', true, 12]]);
    desk.end();
  });

  test('all are deleted where the list has only what is in memory: what a page has left that stopped goes with them', async () => {
    const other = await createDesk().begin();
    await other.start().go(24);
    other.recorder.destroy();
    const desk = await createDesk({ box: other.box.another(), clock: other.clock }).begin();
    desk.box.trouble = (line) => {
      if (line.startsWith('write')) throw noRoom();
    };
    await desk.play(12);
    assert.deepEqual([desk.list().map(({ kept }) => kept), desk.box.records.size], [[false], 1]);
    assert.equal(await desk.recorder.forget(desk.ids(), ''), true);
    await desk.clock.wait(70);
    await desk.recorder.refresh();
    assert.deepEqual([desk.ids(), desk.box.records.size], [[], 0]);
    desk.end();
  });

  test('all of a song are deleted while a pass of it rests: that one goes with them, and the next visit has none', async () => {
    for (const song of ['own-a', '']) {
      const desk = await createDesk().begin();
      await desk.play(12);
      await desk.start().go(12);
      await desk.rest(false);
      assert.deepEqual([desk.ids().length, desk.box.records.size], [1, 2]);
      assert.equal(await desk.recorder.forget(desk.ids(), song), true);
      await desk.clock.settle();
      const next = await visitAfter(desk.leave());
      assert.deepEqual([desk.ids(), next.ids(), next.box.records.size], [[], [], 0]);
      desk.end();
      next.end();
    }
  });

  test('only those with a name are left, and they fill the room', async () => {
    const desk = await createDesk({ estimate: async () => ({ usage: 0, quota: 40000 }) }).begin();
    await desk.play(12, { title: 'named' });
    const [id] = desk.ids();
    assert.equal(await desk.recorder.rename(id, 'My best'), true);
    await desk.play(40, { title: 'new', input: 'mic' }, 400);
    assert.deepEqual(desk.said(), [false, 'named', false]);
    assert.deepEqual(desk.list().map(({ name, title, kept }) => [name, title, kept]), [['', 'new', false], ['My best', 'named', true]]);
    // Once that is deleted there is room again, whatever has become of the last one.
    assert.equal(await desk.recorder.forget([id]), true);
    assert.deepEqual(desk.said(), [true, 'full', false]);
    assert.equal(await desk.recorder.forget(desk.ids()), true);
    assert.deepEqual(desk.said(), [true, '', false], 'and when that one is deleted, of it nothing is said');
    desk.end();
  });

  test('another tab has made room: the next look finds it', async () => {
    const desk = await createDesk({ estimate: async () => ({ usage: 0, quota: 40000 }) }).begin();
    await desk.play(12, { title: 'named' });
    const [id] = desk.ids();
    await desk.recorder.rename(id, 'My best');
    await desk.play(40, { input: 'mic' }, 400);
    assert.equal(desk.recorder.keeps, false);
    const other = await createDesk({ box: desk.box.another(), clock: desk.clock }).begin();
    await other.recorder.forget([id]);
    assert.equal(desk.recorder.keeps, false);
    const { changes } = desk;
    await desk.recorder.refresh();
    await desk.clock.settle();
    assert.deepEqual([desk.recorder.keeps, desk.changes], [true, changes + 1]);
    other.recorder.destroy();
    desk.end();
  });

  test('only its beginning could be kept: one recording, heard whole now and as far as it goes on a later visit', async () => {
    const desk = await createDesk().begin();
    await desk.start({ input: 'mic' }).go(26);
    desk.box.trouble = (line) => {
      if (line.startsWith('write')) throw noRoom();
    };
    await desk.go(8);
    await desk.rest();
    await desk.clock.wait(1);
    desk.box.trouble = null;
    assert.deepEqual(desk.list().map(({ kept, seconds, confirmed }) => [kept, seconds, confirmed]), [[true, 34, 34]]);
    assert.deepEqual(desk.said(), [false, 'half', false]);
    const [id] = desk.ids();
    assert.equal(secondsOf(desk.recorder.held(id)), 34);
    assert.equal(await desk.recorder.rename(id, 'My best'), true);
    assert.deepEqual(desk.list().map(({ name, seconds }) => [name, seconds]), [['My best', 34]]);

    const later = await visitAfter(desk);
    const [{ name, seconds, kept }] = later.list();
    assert.deepEqual([name, kept], ['My best', true]);
    assert.equal(seconds, 18, 'all but the last seven seconds before the fifth part was asked for');
    assert.equal(later.recorder.held(id), null);
    assert.equal(secondsOf(await later.recorder.read(id, desk.player.steps)), seconds);
    later.end();

    assert.equal(await desk.recorder.forget([id]), true);
    assert.deepEqual([desk.ids(), desk.recorder.held(id), desk.box.records.size, desk.box.parts.size], [[], null, 0, 0]);
    assert.deepEqual(desk.said(), [true, '', false]);
    desk.end();
  });

  test('only its end was refused: after the next look it is kept like any other', async () => {
    const desk = await createDesk().begin();
    await desk.start().go(12);
    desk.box.trouble = (line) => {
      if (line.startsWith('change')) throw new Error('The disk has failed.');
    };
    await desk.rest();
    const [id] = desk.ids();
    assert.deepEqual([desk.list()[0].kept, ...desk.said()], [false, false, 'none', false]);
    assert.ok(desk.recorder.held(id));
    desk.box.trouble = null;
    await desk.recorder.refresh();
    assert.deepEqual([desk.list()[0].kept, desk.recorder.why, desk.recorder.held(id)], [true, '', null]);
    assert.deepEqual(await desk.recorder.read(id, desk.player.steps), desk.player.takes.best);
    desk.end();
  });

  test('it alone could not be written, because another tab has removed it: that is another reason than no room', async () => {
    const desk = await createDesk().begin();
    await desk.start().go(16);
    await desk.rest(false);
    desk.box.records.clear();
    desk.box.parts.clear();
    await desk.go(16);
    await desk.rest();
    assert.deepEqual(desk.list().map(({ kept, seconds }) => [kept, seconds]), [[false, 32]]);
    assert.deepEqual(desk.said(), [true, 'failed', false]);
    await desk.play(12);
    assert.deepEqual(desk.said(), [true, '', false]);
    desk.end();
  });

  test('a box that never answers: nobody waits for it, and all can be heard, deleted and counted', async () => {
    const desk = createDesk();
    desk.box.trouble = never;
    desk.recorder.begin();
    await desk.play(12, { title: 'one' });
    await desk.play(12, { title: 'two' });
    await desk.clock.wait(60);
    assert.deepEqual(desk.list().map(({ title, kept }) => [title, kept]), [['two', false], ['one', false]]);
    assert.deepEqual(desk.said(), [false, 'none', false]);
    desk.recorder.forget(desk.ids(), '');
    await desk.clock.settle();
    assert.deepEqual(desk.ids(), []);
    // It answers after all.
    desk.box.trouble = null;
    desk.recorder.refresh();
    await desk.clock.wait(5);
    await desk.play(12, { title: 'three' });
    assert.deepEqual([desk.list().map(({ title, kept }) => [title, kept]), desk.said()], [[['three', true]], [true, '', false]]);
    desk.end();
  });

  test('a slow box, that takes two seconds for everything, loses nothing', async () => {
    const desk = createDesk();
    desk.box.trouble = () => new Promise((resolve) => desk.clock.later(resolve, 2000));
    desk.recorder.begin();
    await desk.play(12, { title: 'one' });
    await desk.play(12, { title: 'two' });
    await desk.clock.wait(60);
    assert.deepEqual(desk.list().map(({ title, kept }) => [title, kept]), [['two', true], ['one', true]]);
    assert.deepEqual(desk.said(), [true, '', false]);
    desk.box.trouble = null;
    desk.end();
  });
});

describe('what is not wanted', () => {
  test('told to stop: nothing of what is being made stays, nor of what is only in memory; what was kept does', async () => {
    const desk = await createDesk().begin();
    await desk.play(12, { title: 'kept' });
    await desk.start({ title: 'making', input: 'mic' }).go(60);
    desk.recorder.stop();
    desk.player.pause();
    await desk.clock.wait(5);
    assert.deepEqual([desk.list().map(({ title }) => title), desk.box.records.size], [['kept'], 1]);
    // In the second in which the last sound is waited for, as well.
    await desk.start({ title: 'closing' }).go(12);
    await desk.rest();
    desk.recorder.stop();
    await desk.clock.wait(5);
    assert.deepEqual([desk.list().map(({ title }) => title), desk.box.records.size], [['kept'], 1]);
    // The next one is recorded again.
    await desk.play(12, { title: 'after' });
    assert.deepEqual(desk.list().map(({ title }) => title), ['after', 'kept']);
    const later = await visitAfter(desk);
    assert.deepEqual(later.list().map(({ title }) => title), ['after', 'kept']);
    later.end();
    desk.end();
  });

  test('something is wrong with it: what is written stays if it is worth it, and the next one is recorded', async () => {
    for (const [seconds, left] of [[26, 1], [11, 0]]) {
      const desk = await createDesk().begin();
      await desk.start({ title: 'broken' }).go(seconds);
      desk.recorder.fail();
      desk.recorder.fail(); // there is none any more
      desk.player.pause();
      desk.player.takes.clear();
      await desk.clock.settle();
      assert.deepEqual([desk.ids().length, desk.box.records.size], [left, left]);
      await desk.play(12, { title: 'next' });
      assert.deepEqual([desk.list()[0].title, desk.ids().length], ['next', left + 1]);
      desk.end();
    }
    // Where nothing could be written of it, it is not kept in memory either.
    const desk = await createDesk({ box: null }).begin();
    await desk.start().go(16);
    desk.recorder.fail();
    desk.player.pause();
    await desk.clock.settle();
    assert.deepEqual(desk.ids(), []);
    desk.end();
  });

  test('a song that is deleted takes all of it along: what is kept, what is in memory and what is being made', async () => {
    const desk = await createDesk().begin();
    await desk.play(12, { title: 'kept' });
    await desk.play(12, { title: 'other', song: 'own-b' });
    desk.box.trouble = (line) => {
      if (line.startsWith('write')) throw new Error('The disk has failed.');
    };
    await desk.play(12, { title: 'held', song: 'own-a' });
    desk.box.trouble = null;
    await desk.start({ title: 'making' }).go(12);
    assert.deepEqual([...desk.recorder.counts()], [['own-a', 2], ['own-b', 1]]);
    await desk.recorder.forgetSong('own-a');
    desk.player.pause();
    await desk.clock.settle();
    assert.deepEqual([...desk.recorder.counts()], [['own-b', 1]]);
    assert.deepEqual([...desk.box.records.values()].map(({ title }) => title), ['other']);
    desk.end();
  });

  test('a song with another id takes all of it along, and what fails once is tried again', async () => {
    const desk = await createDesk().begin();
    await desk.play(12, { title: 'kept' });
    desk.box.trouble = (line) => {
      if (line.startsWith('write')) throw new Error('The disk has failed.');
    };
    await desk.play(12, { title: 'held' });
    desk.box.trouble = null;
    await desk.start({ title: 'making' }).go(12);
    let failures = 1;
    desk.box.trouble = (line) => {
      if (line === 'revise' && failures-- > 0) throw new Error('The disk has failed.');
    };
    await desk.recorder.moveSong('own-a', 'own-c');
    desk.about.song = 'own-c';
    await desk.rest();
    assert.deepEqual([desk.list('own-a'), desk.list('own-c').map(({ title }) => title)], [[], ['making', 'held', 'kept']]);
    desk.end();
  });

  test('what cannot be deleted stays in the list, and is said to', async () => {
    const desk = await createDesk().begin();
    await desk.play(12);
    desk.box.trouble = (line) => {
      if (line === 'revise') throw new Error('The disk has failed.');
    };
    assert.equal(await desk.recorder.forget(desk.ids()), false);
    assert.equal(desk.ids().length, 1);
    desk.box.trouble = null;
    await desk.clock.settle();
    assert.equal(await desk.recorder.forget(desk.ids()), true);
    assert.deepEqual([desk.ids(), desk.box.records.size], [[], 0]);
    desk.end();
  });

  test('room for a song: recordings go for it, and there is room for the next one again', async () => {
    const desk = await createDesk().begin();
    await desk.play(12, { title: 'one' });
    await desk.play(12, { title: 'two' });
    assert.equal(await desk.recorder.makeRoom(100), true);
    assert.deepEqual(desk.list().map(({ title }) => title), ['two']);
    assert.equal(await desk.recorder.makeRoom(1e6), false, 'where that would not be enough none goes');
    assert.deepEqual(desk.list().map(({ title }) => title), ['two']);
    desk.end();
  });
});

describe('what there is to hear', () => {
  test('a recording is read as it was played; what cannot be is told apart', async () => {
    const desk = await createDesk().begin();
    await desk.play(12);
    const [id] = desk.ids();
    const { steps } = desk.player;
    assert.deepEqual(await desk.recorder.read(id, steps), desk.player.takes.best);
    const [key, part] = [`${id} 0`, desk.box.parts.get(`${id} 0`)];
    desk.box.parts.set(key, { ...part, version: 99 });
    assert.equal(await desk.recorder.read(id, steps), 'newer');
    desk.box.parts.set(key, { ...part, part: 7 });
    assert.equal(await desk.recorder.read(id, steps), 'unreadable');
    desk.box.parts.delete(key);
    assert.equal(await desk.recorder.read(id, steps), 'unreadable');
    assert.equal(desk.ids().length, 1, 'it stays in the list, so that it can be deleted');
    desk.box.parts.set(key, part);
    assert.equal(await desk.recorder.read('take-nobody', steps), 'gone');
    // The browser gives nothing any more, and then it does.
    desk.box.trouble = () => {
      throw new Error('The connection is lost.');
    };
    assert.equal(await desk.recorder.read(id, steps), 'missed');
    await desk.clock.settle();
    desk.box.trouble = null;
    await desk.recorder.refresh();
    assert.equal(secondsOf(await desk.recorder.read(id, steps)), 12);
    // Another tab has deleted it.
    desk.box.records.clear();
    desk.box.parts.clear();
    assert.equal(await desk.recorder.read(id, steps), 'gone');
    assert.deepEqual(desk.ids(), []);
    desk.end();
  });

  test('how many there are of a song beside the one of this very pass', async () => {
    const desk = await createDesk().begin();
    const count = () => desk.recorder.countWith('own-a', desk.pass);
    await desk.play(12);
    assert.equal(count(), 0, 'there is no other');
    await desk.play(12, { song: 'own-b' });
    await desk.start({ song: 'own-a', input: 'mic' }).go(6);
    assert.equal(count(), 1, 'the one before; this is not one yet');
    await desk.go(6);
    await desk.rest();
    assert.equal(count(), 2, 'while its last sound is waited for it counts already');
    await desk.clock.wait(1);
    assert.equal(count(), 2);
    await desk.recorder.forget([desk.ids()[0]]);
    assert.equal(count(), 1, 'it has been deleted, the other one is still there');
    desk.end();
  });

  test('what a page left behind that was gone in the middle is found a minute later, without anybody asking', async () => {
    const box = createTakesBox();
    const killed = await createDesk({ box }).begin();
    await killed.start({ title: 'killed' }).go(26);
    await killed.clock.settle();
    const desk = await visitAfter(killed, 2); // it is opened again at once
    assert.deepEqual(desk.ids(), []);
    await desk.clock.wait(64);
    assert.deepEqual([desk.ids(), desk.changes], [[], 0]);
    await desk.clock.wait(1.5);
    const [{ title, seconds }] = desk.list();
    assert.deepEqual([title, desk.changes], ['killed', 1]);
    assert.equal(seconds, 18, 'of the 26');
    desk.end();
  });

  test('what a page left behind that was gone in a pause is there at once, by microphone when its last sound is', async () => {
    for (const input of ['keys', 'mic']) {
      const box = createTakesBox();
      const gone = await createDesk({ box }).begin();
      await gone.start({ input }).go(26);
      await gone.rest(false);
      if (input === 'mic') gone.player.takes.sound(chunk(gone.player.now, 0.3));
      const atOnce = await visitAfter(gone, 0.1);
      assert.equal(atOnce.ids().length, input === 'mic' ? 0 : 1);
      atOnce.end();
      await gone.clock.wait(1);
      const desk = await visitAfter(gone, 0.1);
      assert.equal(desk.list()[0].seconds, 26);
      await assertWhole(desk, gone.player);
      assert.deepEqual(gone.ids(), [], 'there it may still go on');
      desk.end();
      gone.end();
    }
  });

  test('closed while it still looks into the browser it leaves nothing running', async () => {
    const desk = createDesk();
    let answer;
    desk.box.trouble = () => new Promise((resolve) => (answer = resolve));
    desk.recorder.begin();
    await desk.clock.settle();
    desk.recorder.destroy();
    desk.box.trouble = null;
    answer();
    await desk.clock.settle();
    assert.equal(desk.clock.timers.size, 0);
  });
});
