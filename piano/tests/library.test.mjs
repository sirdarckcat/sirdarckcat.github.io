// The songs a person keeps in their browser (library.js): over boxes that work, are slow, fail, never answer, are full or have
// been changed by another tab, on a clock the test turns; and over the IndexedDB of a real browser.
// Run: node --test piano/tests/library.test.mjs      (the browser takes about ten seconds)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildChart } from '../chart.js';
import { createLibrary, indexedBox } from '../library.js';
import { parseMidi } from '../midifile.js';
import { decodeSong, encodeSong, songFromMidi } from '../song.js';
import { isSongId } from '../store.js';
import { createBox, keptSong, noRoom } from './fixtures/boxes.js';
import { fileOf, midiFile, midiMeta, midiNote, midiTempo, midiTrack, tuneBytes } from './fixtures/midi-bytes.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const TWO_MB = 2 * 1024 * 1024;
const never = () => new Promise(() => {});

// A song as a file makes it.
const songOf = (bytes, id = 'tune', title = 'Tune') => songFromMidi(parseMidi(bytes), { id, title });

// A library and the clock of its page. Nothing in it waits for a real second.
function createWorld({ box = createBox(), read, date = 1000 } = {}) {
  const timers = new Map();
  let now = 0;
  let count = 0;
  const world = {
    box,
    // How often the page had its turn between two pieces of work.
    turns: 0,
    // Lets everything run that does not wait for the clock.
    async settle() {
      for (let i = 0; i < 12; i++) await new Promise(setImmediate);
    },
    // Lets time pass, and everything run that was waiting for it.
    async wait(seconds) {
      const until = now + seconds * 1000;
      await world.settle();
      for (;;) {
        const [id, next] = [...timers].filter(([, timer]) => timer.at <= until).sort(([, a], [, b]) => a.at - b.at)[0] || [];
        if (!next) break;
        timers.delete(id);
        now = Math.max(now, next.at);
        next.run();
        await world.settle();
      }
      now = until;
    },
    waiting: () => timers.size,
    list: () => world.library.songs.map(({ title }) => title),
    // Files opened one after another, each by itself, as somebody does over the days.
    async open(...files) {
      const all = [];
      for (const [name, bytes] of files) all.push(...(await world.library.take([fileOf(bytes, name)])).taken);
      return all;
    },
  };
  world.library = createLibrary({
    box,
    later(run, ms) {
      if (ms === 0) {
        world.turns += 1;
        return setImmediate(run);
      }
      count += 1;
      timers.set(count, { at: now + ms, run });
      return count;
    },
    cancelLater: (id) => timers.delete(id),
    date: () => date + now,
    ...(read && { read }),
  });
  return world;
}

// What has become of a promise by now.
const stateOf = (promise) => Promise.race([promise.then(() => 'done', () => 'rejected'), new Promise((resolve) => {
  setImmediate(() => resolve('waiting'));
})]);

// Another visit: a new library over what the last one has left.
async function revisit(world, id = '') {
  world.library.destroy();
  const next = createWorld({ box: world.box, date: 5000 });
  next.first = await next.library.begin(id);
  return next;
}

describe('a file becomes a song that is kept', () => {
  test('its bytes as they came, and what the list says of it', async () => {
    const world = createWorld();
    const { library, box } = world;
    assert.equal(await library.begin(''), null);
    const bytes = tuneBytes();
    const { taken, song } = await library.take([fileOf(bytes, 'My_Tune.mid')]);
    const [{ id }] = taken;
    assert.match(id, /^own-[0-9a-f]{32}$/);
    assert.ok(isSongId(id));
    const kept = { kept: true, full: false, instead: '', error: null };
    assert.deepEqual(taken, [{ as: 'added', name: 'My_Tune.mid', id, lyrics: false, ...kept }]);
    assert.deepEqual([song.id, song.title, song.notes.length], [id, 'My Tune', 24 + 16]);
    const seconds = buildChart(song).duration;
    assert.deepEqual(library.songs, [{ id, title: 'My Tune', seconds, lyrics: false, old: false, kept: true }]);
    assert.deepEqual(new Uint8Array(box.files.get(id)), bytes);
    const { added, used, ...record } = box.records.get(id);
    assert.deepEqual(record, { id, title: 'My Tune', file: 'My_Tune.mid', seconds, lyrics: false, old: false });
    assert.ok(added >= 1000 && used >= 1000);
    assert.ok(library.holds(id) && !library.missed);
    // The next visit has it again, by its id and without one.
    for (const asked of [id, '']) {
      const { first, ...next } = await revisit(world, asked);
      assert.deepEqual(first, song);
      assert.deepEqual(next.library.songs, [{ id, title: 'My Tune', seconds, lyrics: false, old: false, kept: true }]);
    }
  });

  test('the same file again is the same song: the title it was given, one entry, now the one used last', async () => {
    const world = createWorld();
    const { library } = world;
    const [{ id }] = await world.open(['tune.mid', tuneBytes()], ['other.mid', tuneBytes({ bars: 3 })]);
    assert.equal(await library.rename(id, 'What I call it'), true);
    const { taken: [again], song } = await library.take([fileOf(tuneBytes(), 'copy of tune (1).mid')]);
    assert.deepEqual([again.as, again.id, again.kept, song.title], ['known', id, true, 'What I call it']);
    assert.deepEqual(world.list(), ['What I call it', 'other']);
    assert.deepEqual([world.box.records.size, world.box.records.get(id).file], [2, 'copy of tune (1).mid']);
  });

  test('the id tells files apart that differ in one bit, and does not depend on their names', async () => {
    const read = (bytes, about) => ({ ...songOf(tuneBytes({ bars: 1 }), about.id, about.title), tempo: [{ tick: 0, bpm: 100 }] });
    const ids = new Set();
    const parts = [new Set(), new Set(), new Set(), new Set()];
    for (const length of [1, 40]) {
      for (let bit = 0; bit < length * 8; bit++) {
        const bytes = new Uint8Array(length);
        bytes[bit >> 3] ^= 1 << (bit & 7);
        const { id } = (await createWorld({ read, box: null }).open(['a.mid', bytes]))[0];
        ids.add(id);
        parts.forEach((part, i) => part.add(id.slice(4 + i * 8, 12 + i * 8)));
      }
    }
    const zeros = [];
    for (const length of [0, 1, 2, 3, 4, 40]) {
      zeros.push((await createWorld({ read, box: null }).open(['a.mid', new Uint8Array(length)]))[0].id);
    }
    assert.deepEqual([ids.size, new Set([...ids, ...zeros]).size], [328, 334]);
    assert.deepEqual(parts.map((part) => part.size), [328, 328, 328, 328], 'every part of it depends on every bit');
    const [one, two] = await createWorld().open(['a.mid', tuneBytes()], ['b.mid', tuneBytes()]);
    assert.deepEqual([one.id, two.as], [two.id, 'known']);
  });

  test('how long a song is, whatever its tempo does, is what its chart says', async () => {
    const tempos = [midiTempo(0, 100), midiTempo(960, 50), midiTempo(1440, 200)];
    const track = midiTrack([...tempos, ...midiNote(0, 480, 60), ...midiNote(1920, 960, 64)]);
    const { library } = createWorld();
    const { song } = await library.take([fileOf(midiFile([track]))]);
    assert.ok(Math.abs(library.songs[0].seconds - buildChart(song).duration) < 1e-9);
    assert.ok(Math.abs(library.songs[0].seconds - (1.2 + 1.2 + 0.9)) < 1e-9);
  });

  test('a file that is none, cannot be read or is too big is refused with the reason, and changes nothing', async () => {
    const world = createWorld();
    const { library, box } = world;
    await library.take([fileOf(tuneBytes())]);
    const before = structuredClone([box.records, box.files, library.songs]);
    const liar = { ...fileOf(new Uint8Array(TWO_MB + 1)), size: 5 };
    const broken = { name: 'gone.mid', size: 5, arrayBuffer: () => Promise.reject(new Error('gone')) };
    const throwing = { name: 'odd.mid', size: 5, arrayBuffer() { throw new Error('odd'); } };
    const silent = midiFile([midiTrack([midiMeta(0, 3, [65])])]);
    const unread = fileOf(new Uint8Array(TWO_MB + 1));
    const files = [
      fileOf(new Uint8Array(0)), fileOf(new Uint8Array(400)), fileOf(tuneBytes().slice(0, 200)), fileOf(silent), unread, liar, broken,
      throwing, null, 'tune.mid', {},
    ];
    const { taken, song } = await library.take(files);
    const refused = { as: 'refused', id: '', lyrics: false, kept: false, full: false, instead: '' };
    for (const { name, error, ...rest } of taken) assert.deepEqual(rest, refused, name);
    assert.deepEqual([song, unread.reads], [null, 0], 'what is too big is not even read');
    assert.deepEqual(taken.map(({ name }) => name).slice(-6), ['My_Tune.mid', 'gone.mid', 'odd.mid', '', '', '']);
    const why = taken.map(({ error }) => (error instanceof Error ? error.message.split(/[:.]/)[0] : error));
    assert.deepEqual(why, [
      'Not a MIDI file', 'Not a MIDI file', 'Truncated MIDI file', 'This MIDI file has no notes a piano could play',
      'too-large', 'too-large', 'unreadable', 'unreadable', 'unreadable', 'unreadable', 'unreadable',
    ]);
    assert.deepEqual([box.records, box.files, library.songs], before);
  });

  test('a file whose bytes never come is given up after a minute, and those after it are read', async () => {
    const world = createWorld();
    const all = world.library.take([{ name: 'cloud.mid', size: 5, arrayBuffer: never }, fileOf(tuneBytes(), 'here.mid')]);
    await world.wait(59);
    assert.equal(await stateOf(all), 'waiting');
    assert.deepEqual(world.library.songs, []);
    await world.wait(2);
    const { taken, song } = await all;
    assert.deepEqual(taken.map(({ as, error }) => [as, error]), [['refused', 'unreadable'], ['added', null]]);
    assert.equal(song.title, 'here');
  });

  test('several files: each is read and kept in its turn, they stand together in their own order, and the page has its turns', async () => {
    const world = createWorld();
    const { library } = world;
    await world.open(['before.mid', tuneBytes({ bars: 9 })]);
    const files = [fileOf(new Uint8Array(9), 'diary.mid'), ...[2, 3, 4, 5].map((bars) => fileOf(tuneBytes({ bars }), `${bars}.mid`))];
    let most = 0;
    let open = 0;
    for (const file of files) {
      const { arrayBuffer } = file;
      file.arrayBuffer = async () => {
        most = Math.max(most, (open += 1));
        await world.settle();
        open -= 1;
        return arrayBuffer();
      };
    }
    const first = library.take(files.slice(0, 4));
    const second = library.take(files.slice(4));
    const { taken, song } = await first;
    assert.deepEqual([taken.map(({ as }) => as), song.title], [['refused', 'added', 'added', 'added'], '2'], 'the first that can be read');
    assert.deepEqual([most, world.turns], [1, 3], 'never two at once, and the page can do something between them');
    assert.equal((await second).song.title, '5');
    assert.deepEqual(world.list(), ['5', '2', '3', '4', 'before']);
    assert.deepEqual((await revisit(world)).list(), ['5', '2', '3', '4', 'before'], 'and so they do on the next visit');
  });

  test('at most 500 songs: one more is refused, one that is there can be opened, and after one is deleted there is room', async () => {
    const song = songOf(tuneBytes({ bars: 1 }));
    const songs = Array.from({ length: 499 }, (_, i) => keptSong({ ...song, id: `song-${i}` }, { used: i + 1 }));
    const world = createWorld({ box: createBox(songs) });
    const { library } = world;
    const [last] = await world.open(['last.mid', tuneBytes({ bars: 2 })]);
    const [more, again] = await world.open(['more.mid', tuneBytes({ bars: 3 })], ['last.mid', tuneBytes({ bars: 2 })]);
    assert.deepEqual([last.as, more.as, more.error, again.as], ['added', 'refused', 'too-many', 'known']);
    assert.deepEqual([library.songs.length, world.box.records.size], [500, 500]);
    assert.equal(await library.forget('song-0'), true);
    assert.equal((await world.open(['more.mid', tuneBytes({ bars: 3 })]))[0].as, 'added');
  });
});

describe('the start of a visit', () => {
  const three = () => [2, 3, 4].map((bars, i) => {
    const song = songOf(tuneBytes({ bars }), `song-${bars}`, `Song ${bars}`);
    return keptSong(song, { used: 10 + i });
  });

  test('the song that was on the stand, else the one used last; only that one is read', async () => {
    const world = createWorld({ box: createBox(three()) });
    assert.equal((await world.library.begin('song-3')).title, 'Song 3');
    assert.deepEqual(world.box.asked, ['open', 'list', 'contents song-3']);
    assert.deepEqual(world.list(), ['Song 4', 'Song 3', 'Song 2']);
    for (const gone of ['song-9', '']) {
      const next = createWorld({ box: createBox(three()) });
      assert.equal((await next.library.begin(gone)).title, 'Song 4');
      assert.deepEqual(next.box.asked, ['open', 'list', 'contents song-4']);
    }
    const none = createWorld();
    assert.deepEqual([await none.library.begin('song-3'), none.library.songs, none.library.missed], [null, [], false]);
  });

  test('a song that is damaged is passed over, and stays in the list so that it can be deleted', async () => {
    const silent = encodeSong({ ...songOf(tuneBytes()), notes: [] });
    const cutShort = { format: 'piano-follow-song' };
    for (const damage of [undefined, null, 7, 'text', {}, new ArrayBuffer(0), new ArrayBuffer(50), cutShort, silent]) {
      const world = createWorld({ box: createBox(three()) });
      const { library, box } = world;
      box.files.set('song-4', damage);
      assert.equal((await library.begin('song-4')).title, 'Song 3');
      assert.equal(await library.open('song-4'), null);
      assert.deepEqual([world.list(), library.missed], [['Song 4', 'Song 3', 'Song 2'], false]);
      box.files.set('song-3', damage);
      box.files.set('song-2', damage);
      assert.equal(await library.openLast(), null);
      assert.equal(await library.forget('song-4'), true);
      assert.deepEqual([world.list(), box.records.size], [['Song 3', 'Song 2'], 2]);
    }
    // The same of a file, as all but the oldest songs are.
    const world = createWorld();
    const [{ id }] = await world.open(['tune.mid', tuneBytes()]);
    world.box.files.set(id, tuneBytes().slice(0, 100).buffer);
    assert.equal(await world.library.open(id), null);
    assert.equal((await world.open(['tune.mid', tuneBytes()]))[0].as, 'known');
    assert.equal((await world.library.open(id)).title, 'tune', 'opened again it is whole again');
  });

  test('a list that somebody else has written into is read entry by entry, value by value', async () => {
    const box = createBox(three());
    const [good] = three();
    const odd = {
      'Not An Id': { ...good.record, id: 'Not An Id' }, a: null, b: 7, c: 'text', d: [], e: {}, f: { ...good.record, id: 7 },
      g: { id: 'song-g', title: '  \u0000 ', file: 'From_here.mid', added: 'x', used: NaN, seconds: -4, lyrics: 'yes', old: 1, extra: {} },
      h: { id: 'song-h', title: { toString: 'no' }, file: 5, used: Infinity, seconds: null },
      i: { id: 'song-i', title: `x${'y'.repeat(500)}`, used: 99, lyrics: true, old: true },
    };
    for (const [key, record] of Object.entries(odd)) box.records.set(key, record);
    const { library } = createWorld({ box });
    await library.begin('');
    const plain = { seconds: 0, lyrics: false, old: false, kept: true };
    assert.deepEqual(library.songs.filter(({ id }) => /^song-[a-z]$/.test(id)), [
      { ...plain, id: 'song-i', title: `x${'y'.repeat(79)}`, lyrics: true, old: true },
      { ...plain, id: 'song-g', title: 'From here' },
      { ...plain, id: 'song-h', title: 'Your song' },
    ]);
    assert.equal(library.songs.length, 6);
    box.records.clear();
    box.records.set('x', 7);
    await library.refresh();
    assert.deepEqual([library.songs, library.missed], [[], false]);
  });
});

describe('a box that does not do what it should', () => {
  const refuse = () => {
    throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' });
  };

  test('none, or one that refuses at once: the songs live in memory until the page is closed, and nobody has lost any', async () => {
    const refusing = createBox();
    refusing.trouble = refuse;
    for (const box of [null, refusing]) {
      const world = createWorld({ box });
      const { library } = world;
      assert.deepEqual([await library.begin(''), library.missed], [null, false]);
      const [one, two, again] = await world.open(['one.mid', tuneBytes()], ['two.mid', tuneBytes({ bars: 2 })], ['one.mid', tuneBytes()]);
      assert.deepEqual([one.as, one.kept, one.full, again.as, again.kept], ['added', false, false, 'known', false]);
      assert.deepEqual(library.songs.map(({ title, kept }) => [title, kept]), [['one', false], ['two', false]]);
      assert.equal(library.holds(one.id), false);
      assert.equal((await library.open(two.id)).title, 'two');
      assert.equal(await library.rename(two.id, 'Number two'), true);
      assert.equal((await library.open(two.id)).title, 'Number two');
      assert.equal(await library.forget(two.id), true);
      assert.deepEqual([world.list(), await library.open(two.id), library.missed], [['one'], null, false]);
    }
  });

  test('one that refuses where a song was on the stand the last time: they are missed', async () => {
    const box = createBox();
    box.trouble = refuse;
    const { library } = createWorld({ box });
    assert.deepEqual([await library.begin('own-1'), library.missed], [null, true]);
    box.trouble = null;
    await library.refresh();
    assert.equal(library.missed, false, 'it only was so for a while, and there are none');
  });

  test('one that gave its songs and then refuses, wholly or only the list: they are missed until it is well again', async () => {
    for (const trouble of [refuse, (line) => line === 'list' && refuse()]) {
      const box = createBox([keptSong(songOf(tuneBytes()))]);
      const { library } = createWorld({ box });
      await library.begin('');
      box.trouble = trouble;
      await library.refresh();
      assert.deepEqual([library.missed, library.songs.length], [true, 1]);
      box.trouble = null;
      await library.refresh();
      assert.equal(library.missed, false);
      // Somebody who has never had one is not told that one is missing.
      const none = createBox();
      none.trouble = trouble;
      const newcomer = createWorld({ box: none });
      await newcomer.library.begin('');
      assert.equal(newcomer.library.missed, false);
    }
  });

  test('one that has taken a song and then refuses: that song is missed, and is there again when the box is', async () => {
    const world = createWorld();
    const { library, box } = world;
    await library.begin('');
    const [{ id }] = await world.open(['tune.mid', tuneBytes()]);
    box.trouble = refuse;
    const [{ kept }] = await world.open(['two.mid', tuneBytes({ bars: 2 })]);
    assert.deepEqual([kept, library.missed, world.list(), await library.open(id)], [false, true, ['two', 'tune'], null]);
    box.trouble = null;
    await library.refresh();
    assert.deepEqual([library.missed, library.songs.every((song) => song.kept)], [false, true]);
    assert.equal((await library.open(id)).title, 'tune');
  });

  test('one that never answers: six seconds and no more, and then nobody waits for it until somebody looks again', async () => {
    const box = createBox([keptSong(songOf(tuneBytes()))]);
    box.trouble = never;
    const world = createWorld({ box });
    const { library } = world;
    const first = library.begin('');
    await world.wait(5.9);
    assert.equal(await stateOf(first), 'waiting');
    await world.wait(0.2);
    assert.deepEqual([await first, library.missed, library.songs], [null, true, []]);
    assert.deepEqual([box.asked, world.waiting()], [['open', 'open'], 0]);
    // What is asked now is answered at once.
    assert.equal(await library.open('tune'), null);
    assert.deepEqual([await library.rename('tune', 'x'), await library.forget('tune')], [false, true]);
    await library.use('tune');
    assert.deepEqual([box.asked.length, world.waiting()], [2, 0]);
    // A look at the songs is another try, and so is a file.
    const look = library.refresh();
    await world.wait(3.1);
    assert.deepEqual([await stateOf(look), library.missed, box.asked.length], ['done', true, 3]);
    const all = library.take([fileOf(tuneBytes({ bars: 2 }), 'two.mid')]);
    await world.wait(3.1);
    const { taken: [{ as, kept, full }], song } = await all;
    assert.deepEqual([as, kept, full, song.title], ['added', false, false, 'two']);
    // It was only slow: now all of them are there, the one that was in memory is written down.
    box.trouble = null;
    await library.refresh();
    assert.deepEqual([library.missed, library.songs.map(({ kept: safe }) => safe), box.records.size], [false, [true, true], 2]);
  });

  test('one that answers late: what comes after the limit does no harm, and nothing was done twice', async () => {
    const box = createBox([keptSong(songOf(tuneBytes()))]);
    const world = createWorld({ box });
    const { library } = world;
    await library.begin('');
    let go;
    box.trouble = () => new Promise((resolve) => (go = resolve));
    const all = library.take([fileOf(tuneBytes({ bars: 2 }), 'two.mid')]);
    await world.wait(3.1); // the list is given up
    const [{ as, kept }] = (await all).taken;
    assert.deepEqual([as, kept, library.missed, world.list()], ['added', false, true, ['two', 'Tune']]);
    box.trouble = null;
    go();
    await world.settle();
    assert.deepEqual([library.missed, box.records.size], [true, 1]);
    await library.refresh();
    assert.deepEqual([library.missed, box.records.size, world.list()], [false, 2, ['two', 'Tune']]);
  });

  test('one song that cannot be got at does not take the others with it', async () => {
    for (const trouble of [refuse, () => Promise.reject(new Error('The data is damaged.'))]) {
      const songs = [2, 3].map((bars) => keptSong(songOf(tuneBytes({ bars }), `song-${bars}`, `Song ${bars}`), { used: bars }));
      const box = createBox(songs);
      box.trouble = (line) => (line === 'contents song-3' ? trouble() : null);
      const world = createWorld({ box });
      assert.equal((await world.library.begin('song-3')).title, 'Song 2');
      assert.deepEqual([world.library.missed, world.list()], [false, ['Song 3', 'Song 2']]);
      assert.equal(box.asked.filter((line) => line === 'contents song-3').length % 2, 0, 'each time it was tried twice');
      assert.equal((await world.open(['tune.mid', tuneBytes()]))[0].kept, true);
    }
  });

  test('no room: the song stays in memory and says so; when there is some it is written down', async () => {
    const box = createBox();
    const world = createWorld({ box });
    const { library } = world;
    await world.open(['small.mid', tuneBytes({ bars: 2 })]);
    box.trouble = (line) => (line.startsWith('put') ? Promise.reject(noRoom()) : null);
    const [taken] = await world.open(['big.mid', tuneBytes()]);
    assert.deepEqual([taken.as, taken.kept, taken.full], ['added', false, true]);
    const puts = box.asked.filter((line) => line.startsWith('put'));
    assert.equal(puts.length, 2, 'the one before, and this one once: there is no use in another try');
    assert.deepEqual(library.songs.map(({ title, kept }) => [title, kept]), [['big', false], ['small', true]]);
    assert.equal(library.missed, false);
    const [again] = await world.open(['big.mid', tuneBytes()]);
    assert.deepEqual([again.as, again.kept, again.full], ['known', false, true]);
    // What is in memory can be played whatever the box is busy with.
    const { trouble } = box;
    box.trouble = never;
    const busy = library.refresh();
    assert.equal((await library.open(taken.id)).title, 'big');
    box.trouble = trouble;
    await world.wait(7);
    await busy;
    // One that is there already stays as it was where its new title fits no more.
    const [known] = await world.open(['copy.mid', tuneBytes({ bars: 2 })]);
    assert.deepEqual([known.as, known.kept, box.files.has(known.id)], ['known', true, true]);
    box.trouble = null;
    await library.refresh();
    assert.deepEqual([library.songs.every(({ kept }) => kept), box.records.size, box.files.size], [true, 2, 2]);
    assert.deepEqual(new Uint8Array(box.files.get(taken.id)), tuneBytes());
  });

  test('a connection that was closed behind its back is opened again, and nobody hears of it', async () => {
    const world = createWorld();
    const { library, box } = world;
    const [{ id }] = await world.open(['tune.mid', tuneBytes()], ['two.mid', tuneBytes({ bars: 2 })]);
    const works = [
      () => library.refresh(), () => library.rename(id, 'New title'), () => library.use(id), () => library.open(id),
      () => world.open(['three.mid', tuneBytes({ bars: 3 })]), () => library.forget(id),
    ];
    for (const work of works) {
      box.close();
      await work();
      assert.deepEqual([library.missed, box.isOpen], [false, true]);
    }
    assert.deepEqual([...box.records.values()].map(({ title }) => title), ['two', 'three']);
  });

  test('everything cleared while the page is open: the songs are gone, and what is opened now is kept', async () => {
    const world = createWorld();
    const { library, box } = world;
    const [{ id }] = await world.open(['tune.mid', tuneBytes()]);
    box.records.clear();
    box.files.clear();
    box.close();
    assert.equal(await library.open(id), null);
    assert.deepEqual([library.songs, library.missed], [[], false]);
    assert.equal((await world.open(['tune.mid', tuneBytes()]))[0].as, 'added');
    assert.equal(box.records.size, 1);
  });
});

describe('another tab', () => {
  test('what it adds, renames and deletes is so here from the next look on; a song it has deleted is no error', async () => {
    const box = createBox();
    const here = createWorld({ box });
    const there = createWorld({ box: box.another(), date: 9000 });
    const [{ id }] = await here.open(['here.mid', tuneBytes()]);
    await there.library.begin(id);
    const [theirs] = await there.open(['there.mid', tuneBytes({ bars: 2 })]);
    await there.library.rename(id, 'Renamed there');
    assert.deepEqual(here.list(), ['here']);
    await here.library.refresh();
    assert.deepEqual(here.list(), ['there', 'Renamed there']);
    // Both change one song: neither takes back what the other has done.
    await there.library.rename(id, 'Again');
    await here.library.use(id);
    assert.deepEqual([box.records.get(id).title, here.list()], ['Again', ['Renamed there', 'there']]);
    await there.library.forget(id);
    await there.library.forget(theirs.id);
    assert.equal(await here.library.open(id), null);
    assert.deepEqual(here.library.songs, []);
    assert.equal(await here.library.rename(id, 'x'), false);
    assert.equal(await here.library.forget(id), true);
    await here.library.use(id);
    assert.equal(box.records.size, 0, 'and nothing brings it back');
  });

  test('a song that it deletes just before it is renamed here is gone here too', async () => {
    const box = createBox();
    const world = createWorld({ box });
    const [{ id }] = await world.open(['tune.mid', tuneBytes()]);
    box.records.delete(id);
    box.files.delete(id);
    assert.equal(await world.library.rename(id, 'x'), false);
    assert.deepEqual([world.library.songs, box.records.size], [[], 0]);
  });
});

describe('renaming, deleting and the order of the list', () => {
  test('a title is new once it is written, and stays where it cannot be', async () => {
    const world = createWorld();
    const { library, box } = world;
    const [{ id }] = await world.open(['tune.mid', tuneBytes()]);
    assert.equal(await library.rename(id, 'A new title'), true);
    assert.deepEqual([world.list(), box.records.get(id).title], [['A new title'], 'A new title']);
    assert.equal((await library.open(id)).title, 'A new title');
    box.trouble = (line) => (line.startsWith('change') ? Promise.reject(noRoom()) : null);
    assert.equal(await library.rename(id, 'Another'), false);
    assert.deepEqual([world.list(), library.missed], [['A new title'], false]);
    box.trouble = null;
    assert.equal(await library.rename('own-never-seen', 'x'), false);
    assert.equal((await revisit(world, id)).first.title, 'A new title');
  });

  test('a song that cannot be deleted stays', async () => {
    const world = createWorld();
    const [{ id }] = await world.open(['tune.mid', tuneBytes()]);
    world.box.trouble = (line) => (line.startsWith('remove') ? Promise.reject(new Error('no')) : null);
    assert.equal(await world.library.forget(id), false);
    assert.deepEqual([world.list(), world.library.holds(id)], [['tune'], true]);
    world.box.trouble = null;
    assert.equal(await world.library.forget(id), true);
    assert.deepEqual([world.library.songs, world.box.records.size, world.box.files.size], [[], 0, 0]);
  });

  test('the one put on the stand last comes first, also where the clock of the device goes back', async () => {
    const world = createWorld({ date: 1e12 });
    const [a, b, c] = await world.open(['a', tuneBytes({ bars: 1 })], ['b', tuneBytes({ bars: 2 })], ['c', tuneBytes({ bars: 3 })]);
    assert.deepEqual(world.list(), ['c', 'b', 'a']);
    await world.library.use(a.id);
    assert.deepEqual(world.list(), ['a', 'c', 'b']);
    const asked = world.box.asked.length;
    await world.library.use(a.id);
    assert.equal(world.box.asked.length, asked, 'which is not written twice');
    const next = createWorld({ box: world.box, date: 5 });
    await next.library.begin(c.id);
    await next.library.use(b.id);
    assert.deepEqual(next.list(), ['b', 'a', 'c']);
    await next.open(['d', tuneBytes({ bars: 4 })]);
    assert.deepEqual((await revisit(next)).list(), ['d', 'b', 'a', 'c']);
  });

  test('one thing after the other, in the order it was asked for, however slow the box is', async () => {
    const world = createWorld();
    const { library, box } = world;
    const [{ id }] = await world.open(['tune.mid', tuneBytes()]);
    const gates = [];
    box.asked.length = 0;
    box.trouble = () => new Promise((resolve) => gates.push(resolve));
    const done = [library.rename(id, 'one'), library.rename(id, 'two'), library.use(id), library.open(id), library.forget(id)];
    for (let i = 0; i < 6; i++) {
      await world.settle();
      assert.ok(gates.length <= 1, 'one question at a time');
      if (gates.length) gates.pop()();
    }
    const [, , , song] = await Promise.all(done);
    assert.equal(song.title, 'two');
    assert.deepEqual(box.asked, [`change ${id}`, `change ${id}`, `contents ${id}`, `remove ${id}`]);
  });
});

describe('the song an earlier version has kept', () => {
  const old = () => decodeSong(keptSong(songOf(tuneBytes(), 'imported', 'My old tune')).contents);

  test('it can be played at once, under an id made of its notes; it is in the box when the box is there', async () => {
    const world = createWorld();
    const { library, box } = world;
    const id = library.adopt(old());
    assert.match(id, /^own-[0-9a-f]{32}$/);
    assert.deepEqual([library.holds(id), library.songs[0].kept, library.songs[0].old], [false, true, true]);
    const song = await library.begin(id);
    assert.deepEqual([box.asked, song.id, song.title, song.notes.length], [[], id, 'My old tune', 40]);
    await library.refresh();
    assert.deepEqual([library.holds(id), box.records.get(id).old, box.records.size], [true, true, 1]);
    assert.deepEqual((await revisit(world, id)).first, song);
    assert.equal(createWorld().library.adopt(old()), id, 'the same notes, the same id');
  });

  test('its file takes its place, title and all, once it is written; until then both are there', async () => {
    const world = createWorld();
    const { library, box } = world;
    const id = library.adopt(old());
    await library.refresh();
    await world.open(['other.mid', tuneBytes({ bars: 2 })]);
    box.trouble = (line) => (line.startsWith('put') ? Promise.reject(noRoom()) : null);
    const [first] = await world.open(['tune.mid', tuneBytes()]);
    assert.deepEqual([first.as, first.kept, first.full, first.instead], ['added', false, true, id]);
    assert.deepEqual([world.list(), box.records.has(id)], [['My old tune', 'other', 'My old tune'], true]);
    box.trouble = null;
    const [again] = await world.open(['tune.mid', tuneBytes()]);
    assert.deepEqual([again.as, again.kept, again.instead], ['known', true, id]);
    assert.deepEqual([world.list(), box.records.has(id), box.files.has(id)], [['My old tune', 'other'], false, false]);
    assert.deepEqual([library.songs[0].old, library.holds(id)], [false, false]);
    assert.equal((await library.open(again.id)).title, 'My old tune');
  });

  test('another file does not: other notes, or the same at another speed', async () => {
    const { library, open } = createWorld();
    const id = library.adopt(old());
    const slower = tuneBytes();
    const at = slower.findIndex((byte, i) => byte === 0xff && slower[i + 1] === 0x51) + 3;
    slower[at] += 1;
    const [one, two] = await open(['a.mid', tuneBytes({ bars: 7 })], ['b.mid', slower]);
    assert.deepEqual([one.instead, two.instead, library.songs.length], ['', '', 3]);
    assert.ok(library.songs.some((song) => song.id === id));
  });

  test('without a box it counts as kept, for it still is where it was; another title cannot be kept there', async () => {
    const { library, list } = createWorld({ box: null });
    const id = library.adopt(old());
    await library.begin(id);
    await library.refresh();
    assert.deepEqual([library.songs[0].kept, library.holds(id), library.missed], [true, false, false]);
    assert.deepEqual([await library.rename(id, 'New'), list()], [false, ['My old tune']]);
  });
});

describe('the page is closed', () => {
  test('every wait ends, nothing is asked any more, and the box is closed', async () => {
    const box = createBox([keptSong(songOf(tuneBytes()))]);
    const world = createWorld({ box });
    const { library } = world;
    await library.begin('');
    box.trouble = never;
    const waiting = [
      library.open('tune'), library.rename('tune', 'x'), library.forget('tune'), library.refresh(), library.use('tune'), library.openLast(),
      library.take([fileOf(tuneBytes({ bars: 2 })), { name: 'x', size: 1, arrayBuffer: never }]),
    ];
    await world.settle();
    library.destroy();
    await Promise.all(waiting);
    assert.deepEqual([world.waiting(), box.isOpen], [0, false]);
    const asked = box.asked.length;
    box.trouble = null;
    assert.deepEqual([await library.open('tune'), await library.begin('')], [null, null]);
    assert.equal(box.asked.length, asked);
    assert.equal(box.records.get('tune').title, 'Tune');
    const odd = createWorld({ box: { close() { throw new Error('gone'); } } });
    odd.library.destroy();
    createWorld({ box: null }).library.destroy();
  });
});

// ------------------------------------------------------------------ in a browser

const PIANO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>library test</title>
<script type="module">
import { createLibrary, indexedBox } from './piano/library.js';
import { ascii, fileOf, tuneBytes, u32 } from './piano/tests/fixtures/midi-bytes.js';

// A library as the app has one. \`haste\`: how many times as fast its limits are over.
const T = (window.T = {
  box: () => indexedBox(window.indexedDB),
  start(haste = 1) {
    T.library = createLibrary({
      box: T.box(), later: (run, ms) => setTimeout(run, ms / haste), cancelLater: (id) => clearTimeout(id),
    });
    return T.library;
  },
  // Opens files each by itself. The name of one is the number of its bars; \`more\` is a number of bytes that are of no use to it.
  async take(names, more = 0) {
    const all = [];
    for (const name of names) {
      const tune = tuneBytes({ bars: Number(name) });
      const bytes = new Uint8Array(tune.length + 8 + more);
      bytes.set(tune);
      bytes.set([...ascii('junk'), ...u32(more)], tune.length);
      all.push(...(await T.library.take([fileOf(more ? bytes : tune, name + '.mid')])).taken);
    }
    return all;
  },
  look: () => ({ missed: T.library.missed, songs: T.library.songs.map(({ title, kept }) => [title, kept]) }),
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
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-library-'));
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

  // Runs a test in a browser that has kept nothing yet; `tab()` opens another tab of it. No page may report an error.
  const inBrowser = (body) => async () => {
    const context = await browser.newContext();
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

  test('what one visit keeps is there on the next: the songs, their files byte by byte, titles and order', SLOW, inBrowser(async (tab) => {
    const page = await tab();
    const [first, second, third] = await page.evaluate(async () => {
      await T.start().begin('');
      const taken = await T.take(['2', '3', '4']);
      await T.library.rename(taken[0].id, 'Two');
      await T.library.use(taken[0].id);
      await T.library.forget(taken[2].id);
      return taken;
    });
    assert.deepEqual([first.kept, second.kept, third.kept], [true, true, true]);
    await page.close();
    const next = await tab();
    const seen = await next.evaluate(async (id) => {
      const song = await T.start().begin(id);
      const raw = await new Promise((resolve) => {
        indexedDB.open('piano-follow').onsuccess = ({ target: { result } }) => {
          const { version, objectStoreNames } = result;
          const all = result.transaction([...objectStoreNames]);
          const read = [all.objectStore('songs').getAll(), all.objectStore('files').getAllKeys(), all.objectStore('files').get(id)];
          all.oncomplete = () => resolve([version, read[0].result, read[1].result, Object.prototype.toString.call(read[2].result),
            [...new Uint8Array(read[2].result)]]);
        };
      });
      return { ...T.look(), first: [song.id, song.title, song.notes.length], raw };
    }, second.id);
    assert.deepEqual([seen.missed, seen.songs, seen.first], [false, [['Two', true], ['3', true]], [second.id, '3', 9 + 6]]);
    const [version, records, keys, kind, bytes] = seen.raw;
    assert.deepEqual([version, records.map(({ title }) => title).sort(), keys.sort()], [1, ['3', 'Two'], [first.id, second.id].sort()]);
    assert.deepEqual([kind, Uint8Array.from(bytes)], ['[object ArrayBuffer]', tuneBytes({ bars: 3 })]);
  }));

  test('kept is kept: closed at the very moment it says so, the page has the song on the next visit', SLOW, inBrowser(async (tab) => {
    for (const name of ['5', '6', '7']) {
      const page = await tab();
      const closed = page.waitForEvent('close');
      await page.exposeFunction('leave', () => page.close());
      await page.evaluate((file) => {
        T.start().take([]).then(() => T.take([file])).then(([{ kept }]) => kept && window.leave());
      }, name);
      await closed;
    }
    const page = await tab();
    await page.evaluate(() => T.start().begin(''));
    assert.deepEqual((await page.evaluate(() => T.look())).songs, [['7', true], ['6', true], ['5', true]]);
  }));

  test('two tabs at once: each has what the other keeps from its next look on', SLOW, inBrowser(async (tab) => {
    const here = await tab();
    const there = await tab();
    await here.evaluate(() => T.start().begin(''));
    await there.evaluate(() => T.start().begin(''));
    await Promise.all([here.evaluate(() => T.take(['2', '3'])), there.evaluate(() => T.take(['4', '2']))]);
    for (const page of [here, there]) {
      await page.evaluate(() => T.library.refresh());
      const { songs } = await page.evaluate(() => T.look());
      assert.deepEqual(songs.sort(), [['2', true], ['3', true], ['4', true]]);
    }
  }));

  test('a newer version of the page in another tab need not wait for this one, which goes on without', SLOW, inBrowser(async (tab) => {
    const here = await tab();
    await here.evaluate(() => T.start().take([]).then(() => T.take(['2'])));
    const there = await tab();
    assert.equal(await there.evaluate(() => T.settled(indexedDB.open('piano-follow', 2))), 'done');
    const [taken] = await here.evaluate(() => T.take(['3']));
    assert.deepEqual([taken.as, taken.kept, taken.full], ['added', false, false]);
    assert.deepEqual(await here.evaluate(() => T.look()), { missed: true, songs: [['3', false], ['2', true]] });
  }));

  test('one that another tab changes for a long time is not waited for, and is there when that is over', SLOW, inBrowser(async (tab) => {
    const there = await tab();
    await there.evaluate(() => {
      const request = indexedDB.open('piano-follow', 1);
      T.busy = true;
      return new Promise((resolve) => {
        request.onupgradeneeded = () => {
          request.result.createObjectStore('songs', { keyPath: 'id' });
          const files = request.result.createObjectStore('files');
          const goOn = () => T.busy && (files.get('x').onsuccess = goOn);
          goOn();
          resolve();
        };
        request.onsuccess = () => request.result.close();
      });
    });
    const here = await tab();
    const { first, look } = await here.evaluate(async () => ({ first: await T.start(20).begin('own-1'), look: T.look() }));
    assert.deepEqual([first, look], [null, { missed: true, songs: [] }]);
    await there.evaluate(() => (T.busy = false));
    await here.waitForFunction(() => T.library.refresh().then(() => !T.library.missed));
    await here.evaluate(() => T.take(['2']));
    assert.deepEqual(await here.evaluate(() => T.look()), { missed: false, songs: [['2', true]] });
  }));

  test('all deleted while the page is open: nobody has to wait for it, and what comes after is kept', SLOW, inBrowser(async (tab) => {
    const here = await tab();
    await here.evaluate(() => T.start().take([]).then(() => T.take(['2'])));
    const there = await tab();
    assert.equal(await there.evaluate(() => T.settled(indexedDB.deleteDatabase('piano-follow'))), 'done');
    await here.evaluate(() => T.library.refresh());
    assert.deepEqual(await here.evaluate(() => T.look()), { missed: false, songs: [] });
    const [again] = await here.evaluate(() => T.take(['2']));
    assert.deepEqual([again.as, again.kept], ['added', true]);
    // A library that is done lets go for good.
    await here.evaluate(() => T.library.destroy());
    assert.equal(await there.evaluate(() => T.settled(indexedDB.open('piano-follow', 9))), 'done');
  }));

  test('no room in the browser: it says so, and the song stays for this visit', SLOW, inBrowser(async (tab, context) => {
    const page = await tab();
    const control = await context.newCDPSession(page);
    await control.send('Storage.overrideQuotaForOrigin', { origin: site.url, quotaSize: 200000 });
    await page.evaluate(() => T.start().take([]).then(() => T.take(['2'])));
    const [taken] = await page.evaluate(() => T.take(['3'], 400000));
    assert.deepEqual([taken.as, taken.kept, taken.full, taken.error], ['added', false, true, null]);
    assert.deepEqual(await page.evaluate(() => T.look()), { missed: false, songs: [['3', false], ['2', true]] });
    await control.send('Storage.overrideQuotaForOrigin', { origin: site.url });
    await page.evaluate(() => T.library.refresh());
    assert.deepEqual(await page.evaluate(() => T.look()), { missed: false, songs: [['3', true], ['2', true]] });
  }));

  test('the box by itself: closed it fails, it can be opened again, and an error is dealt with in it', SLOW, inBrowser(async (tab) => {
    const page = await tab();
    const seen = await page.evaluate(async () => {
      const box = T.box();
      const failing = () => box.list().then(() => 'no error', (error) => error.name);
      await box.open();
      const all = [await box.list()];
      box.close();
      all.push(await failing());
      await box.open();
      all.push(await box.list(), await box.contents('own-1'), await box.change('own-1', { title: 'x' }));
      return all;
    });
    assert.deepEqual(seen, [[], 'InvalidStateError', [], undefined, false]);
    let told = true;
    const broken = indexedBox({
      open() {
        const request = { error: new Error('broken') };
        setImmediate(() => request.onerror({ preventDefault: () => (told = false) }));
        return request;
      },
    });
    await assert.rejects(broken.open(), /broken/);
    assert.equal(told, false, 'Firefox tells the page of every such event that nobody has dealt with');
  }));

  test('a database of this name that is none of ours, and a browser without any: the songs are there for this visit', SLOW,
    inBrowser(async (tab) => {
      const page = await tab();
      await page.evaluate(() => T.settled(indexedDB.open('piano-follow', 1)));
      const taken = [await page.evaluate(() => T.start().begin('').then(() => T.take(['2'])))];
      await page.evaluate(() => Object.defineProperty(window, 'indexedDB', { value: undefined }));
      taken.push(await page.evaluate(() => T.start().begin('').then(() => T.take(['2']))));
      for (const [{ as, kept, full }] of taken) assert.deepEqual([as, kept, full], ['added', false, false]);
      assert.deepEqual(await page.evaluate(() => T.look()), { missed: false, songs: [['2', false]] });
      assert.equal(indexedBox(null), null);
    }));
});
