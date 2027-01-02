// What the app keeps between visits but for the songs (store.js), over storage that works, is missing, throws, is full, or
// holds rubbish from an older version or from somebody curious.
// Run: node --test piano/tests/store.test.mjs

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { decodeSong, encodeSong } from '../song.js';
import { DEFAULT_SETTINGS, cleanSetting, cleanSettings, createStore, isSongId } from '../store.js';

const PREFIX = 'piano-follow:v1:';
const NAMES = [
  'settings', 'recording', 'profile', 'places', 'moved', 'best', 'song', 'current', 'checked', 'device', 'noted', 'fingersNoted',
  'recordingNoted', 'stays',
];

// The song an earlier version kept here: one that was opened from a file.
const smallSong = (id = 'imported', title = 'A small song') => decodeSong({
  format: 'piano-follow-song', version: 1, id, title, artist: '', credit: 'Imported from a MIDI file', ppq: 480,
  tempo: [[0, 100]], timeSignatures: [[0, 4, 4]], key: { tonic: 'D', mode: 'major', accidentals: 2 },
  sections: [], pedal: [], chords: [],
  notes: { R: [[0, 480, 62, 80], [480, 480, 66, 80], [960, 480, 69, 80]], L: [[0, 1440, 50, 70]] }, endTick: 1920,
});

// localStorage as a browser has it: text in, text out, null for what is not there; with a ceiling when asked.
function createStorage(initial = {}, { quota = Infinity } = {}) {
  const map = new Map(Object.entries(initial));
  const used = () => [...map].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  const storage = {
    map,
    calls: { getItem: 0, setItem: 0, removeItem: 0 },
    quota,
    getItem(key) {
      storage.calls.getItem += 1;
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      storage.calls.setItem += 1;
      const text = String(value);
      const before = map.get(key);
      map.delete(key);
      if (used() + key.length + text.length > storage.quota) {
        if (before !== undefined) map.set(key, before);
        throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
      }
      map.set(key, text);
    },
    removeItem(key) {
      storage.calls.removeItem += 1;
      map.delete(key);
    },
  };
  return storage;
}
const stored = (storage, name) => (storage.map.has(PREFIX + name) ? JSON.parse(storage.map.get(PREFIX + name)) : undefined);
const holding = (values) => createStorage(Object.fromEntries(Object.entries(values).map(([name, value]) => [
  PREFIX + name,
  typeof value === 'string' ? value : JSON.stringify(value),
])));

describe('settings: always complete, always valid', () => {
  test('the settings of a first visit, which cannot be changed by accident', () => {
    assert.deepEqual(DEFAULT_SETTINGS, {
      mode: 'follow', hands: 'both', input: 'mic', tempo: 1, through: false, loop: false, octaves: false, autoAdvance: 3, accompany: false,
      headphones: false, clicks: true, keySounds: true, replay: true, transpose: 0, score: 'names', names: 'letters', chordNames: true,
      lyrics: true, fingers: true, theme: 'auto',
    });
    assert.ok(Object.isFrozen(DEFAULT_SETTINGS));
    assert.deepEqual(cleanSettings(undefined), DEFAULT_SETTINGS);
  });

  test('one setting: lists, switches and numbers', () => {
    const choices = {
      mode: ['follow', 'along', 'listen'],
      hands: ['both', 'right', 'left'],
      input: ['mic', 'midi', 'keys'],
      score: ['names', 'staff'],
      names: ['letters', 'solfege'],
      theme: ['auto', 'light', 'dark'],
    };
    for (const [key, values] of Object.entries(choices)) {
      for (const value of values) assert.equal(cleanSetting(key, value), value);
      for (const odd of ['', 'Follow', 'none', 0, true, null, undefined, ['follow'], {}]) {
        assert.equal(cleanSetting(key, odd), undefined, `${key}: ${JSON.stringify(odd)}`);
      }
    }
    const switches = [
      'through', 'loop', 'octaves', 'accompany', 'headphones', 'clicks', 'keySounds', 'replay', 'chordNames', 'lyrics', 'fingers',
    ];
    for (const key of switches) {
      assert.equal(cleanSetting(key, true), true);
      assert.equal(cleanSetting(key, false), false);
      for (const odd of ['true', 'false', 1, 0, 'on', null, undefined, {}]) {
        assert.equal(cleanSetting(key, odd), undefined, `${key}: ${JSON.stringify(odd)}`);
      }
    }
    // Tempo: a step of 0.05 between 0.4 and 1, whatever arithmetic it comes from.
    assert.equal(cleanSetting('tempo', 0.7), 0.7);
    assert.equal(cleanSetting('tempo', 0.1 + 0.2 + 0.4), 0.7);
    assert.equal(cleanSetting('tempo', 0.72), 0.7);
    assert.equal(cleanSetting('tempo', 0.73), 0.75);
    assert.equal(cleanSetting('tempo', 0.33), 0.4);
    assert.equal(cleanSetting('tempo', -5), 0.4);
    assert.equal(cleanSetting('tempo', 9), 1);
    assert.equal(cleanSetting('tempo', '0.85'), 0.85, 'a select hands over text');
    assert.equal(cleanSetting('tempo', ' 0.5 '), 0.5);
    for (let step = 8; step <= 20; step++) assert.equal(cleanSetting('tempo', step / 20), step / 20);
    assert.equal(cleanSetting('transpose', 3), 3);
    assert.equal(cleanSetting('transpose', '-2'), -2);
    assert.equal(cleanSetting('transpose', 2.6), 3);
    assert.equal(cleanSetting('transpose', 40), 12);
    assert.equal(cleanSetting('transpose', -40), -12);
    assert.ok(Object.is(cleanSetting('transpose', -0.2), 0), 'never minus zero');
    assert.equal(cleanSetting('autoAdvance', 0), 0);
    assert.equal(cleanSetting('autoAdvance', '5'), 5);
    assert.equal(cleanSetting('autoAdvance', 99), 10);
    assert.ok(Object.is(cleanSetting('autoAdvance', -4), 0));
    for (const key of ['tempo', 'transpose', 'autoAdvance']) {
      for (const odd of [NaN, Infinity, -Infinity, '', '   ', 'fast', '1e999', null, undefined, true, [], [1], {}]) {
        assert.equal(cleanSetting(key, odd), undefined, `${key}: ${String(odd)}`);
      }
    }
  });

  test('what is no setting is no setting', () => {
    for (const key of ['', 'volume', 'Mode', 'toString', 'constructor', '__proto__', 'hasOwnProperty', undefined, null, 7]) {
      assert.equal(cleanSetting(key, 'follow'), undefined, String(key));
      assert.equal(cleanSetting(key, 1), undefined);
    }
  });

  test('a whole set: every key and no other, bad values replaced one by one', () => {
    const cleaned = cleanSettings({
      mode: 'along',
      hands: 'up',
      tempo: '0.6',
      loop: 'yes',
      through: true,
      transpose: 2.2,
      theme: 'dark',
      volume: 11,
      __proto__: { input: 'keys' },
    });
    assert.deepEqual(cleaned, { ...DEFAULT_SETTINGS, mode: 'along', tempo: 0.6, through: true, transpose: 2, theme: 'dark' });
    assert.ok(Object.isFrozen(cleaned));
    assert.deepEqual(Object.keys(cleaned), Object.keys(DEFAULT_SETTINGS));
    for (const odd of [null, undefined, 'settings', 7, true, [], ['along'], () => {}]) {
      assert.deepEqual(cleanSettings(odd), DEFAULT_SETTINGS);
    }
  });
});

describe('storage that works', () => {
  test('everything is kept under its own key and read back by the next visit', () => {
    const storage = createStorage();
    const store = createStore(storage);
    assert.equal(store.status, 'ok');
    assert.deepEqual([store.settings, store.profile, store.song, store.current, store.checked], [DEFAULT_SETTINGS, null, null, '', false]);
    assert.equal(store.place('the-entertainer'), null);
    assert.equal(store.best('anything'), null);
    assert.equal(storage.map.size, 0, 'reading writes nothing');

    store.setSetting('hands', 'left');
    store.setSetting('replay', false);
    const settings = store.setSetting('tempo', 0.7);
    assert.equal(store.settings, settings);
    assert.ok(Object.isFrozen(settings));
    store.setProfile({ tuningCents: -18, version: 3, table: [1, 2, 3] });
    store.setPlace('the-entertainer', 2400);
    store.setPlace('imported', 0);
    store.use('the-entertainer');
    store.setSetting('transpose', -3);
    store.setBest('the-entertainer|left|follow|Part A 1', { confirmed: 11, steps: 12 });
    store.setCurrent('imported');
    store.setChecked(true);
    store.setDevice('b2f0');
    store.setNoted(true);
    store.setFingersNoted(true);
    store.setRecordingNoted(true);
    store.setStays(true);
    assert.equal(store.status, 'ok');
    const written = NAMES.filter((name) => name !== 'song'); // which is the library's business
    assert.deepEqual([...storage.map.keys()].sort(), written.map((name) => PREFIX + name).sort());
    const { names, ...chosen } = DEFAULT_SETTINGS; // nobody has chosen what the notes are called
    const inForce = { hands: 'left', tempo: 0.7, replay: false };
    assert.deepEqual(stored(storage, 'settings'), { ...chosen, ...inForce, midiSounds: false, staffChords: false });
    assert.equal(stored(storage, 'recording'), false);
    assert.deepEqual(stored(storage, 'places'), { 'the-entertainer': { tick: 2400 }, imported: { tick: 0 } });
    assert.deepEqual(stored(storage, 'moved'), { 'the-entertainer': -3 });
    assert.equal(stored(storage, 'checked'), true);

    const next = createStore(storage);
    assert.deepEqual(next.settings, { ...DEFAULT_SETTINGS, ...inForce });
    assert.deepEqual(next.use('the-entertainer'), { ...DEFAULT_SETTINGS, ...inForce, transpose: -3 });
    assert.deepEqual(next.profile, { tuningCents: -18, version: 3, table: [1, 2, 3] });
    assert.deepEqual(next.place('the-entertainer'), { tick: 2400 });
    assert.deepEqual(next.place('imported'), { tick: 0 });
    assert.deepEqual(next.best('the-entertainer|left|follow|Part A 1'), { confirmed: 11, steps: 12 });
    assert.deepEqual([next.current, next.checked, next.device, next.status], ['imported', true, 'b2f0', 'ok']);
    assert.deepEqual([next.noted, next.fingersNoted, next.recordingNoted], [true, true, true]);
  });

  test('one setting at a time, made valid; what is none changes nothing', () => {
    const storage = createStorage();
    const store = createStore(storage);
    assert.equal(store.setSetting('autoAdvance', '40').autoAdvance, 10);
    const { settings } = store;
    const none = [
      ['mode', 'shred'], ['loop', 'yes'], ['score', 'sheet'], ['volume', 11], ['midiSounds', true], ['staffChords', true],
      ['__proto__', {}], ['tempo', NaN],
    ];
    for (const [key, value] of none) assert.equal(store.setSetting(key, value), settings, key);
    assert.deepEqual(Object.keys(settings), Object.keys(DEFAULT_SETTINGS));
    assert.equal(storage.calls.setItem, 1);
  });

  test('the switch for recordings is one for all pages that are open, and nothing else that one of them writes turns it', () => {
    const storage = createStorage();
    const [one, other] = [createStore(storage), createStore(storage)];
    one.setSetting('replay', false);
    assert.deepEqual([other.settings.replay, other.look().replay, other.settings.replay], [true, false, false]);
    // One that has not looked yet writes down all of its own settings; and so does a page of a version that has no such switch.
    const third = createStore(createStorage());
    const before = third.settings;
    assert.deepEqual([third.look(), third.look() === third.settings], [before, true], 'where nobody has turned it nothing changes');
    const late = createStore(storage);
    late.setSetting('replay', true);
    one.setSetting('hands', 'left');
    assert.deepEqual([stored(storage, 'settings').replay, createStore(storage).settings.replay], [false, true]);
    assert.deepEqual([one.look().replay, one.settings.hands], [true, 'left']);
    late.setSetting('replay', false);
    storage.setItem(`${PREFIX}settings`, JSON.stringify({ hands: 'right', tempo: 0.5 }));
    const next = createStore(storage);
    assert.deepEqual([next.settings.replay, next.settings.hands], [false, 'right']);
    // Rubbish in its place, or nothing any more: it stays as it is.
    for (const odd of ['"off"', '0', 'null', '{']) {
      storage.setItem(`${PREFIX}recording`, odd);
      assert.equal(next.look().replay, false, odd);
    }
    storage.map.clear();
    assert.deepEqual([next.look().replay, createStore(storage).settings.replay], [false, true]);
  });

  test('turned where nothing can be written any more, the switch for recordings stays as it was turned', () => {
    const storage = holding({ recording: true });
    storage.quota = 0;
    const store = createStore(storage);
    assert.equal(store.setSetting('replay', false).replay, false);
    assert.deepEqual([store.status, store.look().replay], ['full', false], 'what is there is older');
    storage.quota = Infinity;
    store.setSetting('replay', false);
    assert.deepEqual([store.status, createStore(storage).settings.replay], ['ok', false]);
  });

  test('the sound of the keys: off for a MIDI keyboard until it is asked for, and kept apart from the other inputs', () => {
    const storage = createStorage();
    const store = createStore(storage);
    assert.equal(store.settings.keySounds, true);
    assert.equal(store.setSetting('input', 'midi').keySounds, false, 'a digital piano sounds by itself');
    assert.equal(store.setSetting('keySounds', true).keySounds, true);
    store.setSetting('input', 'keys');
    assert.equal(store.setSetting('keySounds', false).keySounds, false);
    assert.equal(store.setSetting('input', 'midi').keySounds, true);
    const next = createStore(storage);
    assert.equal(next.settings.keySounds, true);
    assert.equal(next.setSetting('input', 'mic').keySounds, false);
    // What was stored before there were two is what it says for the screen keys, and says nothing about MIDI.
    const older = createStore(holding({ settings: { input: 'midi', keySounds: true, midiSounds: 'yes' } }));
    assert.equal(older.settings.keySounds, false);
    assert.equal(older.setSetting('input', 'keys').keySounds, true);
  });

  test('how the part is shown is kept; the names of the chords with it, apart for the two: off on the staves until asked for', () => {
    const storage = createStorage();
    const store = createStore(storage);
    assert.deepEqual([store.settings.score, store.settings.chordNames], ['names', true]);
    const staff = store.setSetting('score', 'staff');
    assert.deepEqual([staff.score, staff.chordNames], ['staff', false], 'who reads music does not read chord names');
    assert.deepEqual(Object.keys(staff), Object.keys(DEFAULT_SETTINGS));
    assert.deepEqual(staff, { ...DEFAULT_SETTINGS, score: 'staff', chordNames: false }, 'and nothing else is another');
    assert.deepEqual(createStore(storage).settings, staff, 'on the next visit too');
    // Each keeps the value it was given while it was shown.
    assert.equal(store.setSetting('chordNames', true).chordNames, true);
    store.setSetting('score', 'names');
    assert.equal(store.setSetting('chordNames', false).chordNames, false);
    assert.equal(store.setSetting('score', 'staff').chordNames, true);
    assert.deepEqual([createStore(storage).settings.score, createStore(storage).settings.chordNames], ['staff', true]);
    assert.equal(createStore(storage).setSetting('score', 'names').chordNames, false);
    // Beside the sound of the keys, which is kept apart for the inputs: neither takes the other's place.
    store.setSetting('input', 'midi');
    assert.deepEqual([store.settings.keySounds, store.settings.chordNames], [false, true]);
    store.setSetting('keySounds', true);
    store.setSetting('chordNames', false);
    assert.deepEqual([store.settings.keySounds, store.settings.chordNames], [true, false]);
    // What an earlier version stored about the chords was said of the names, and says nothing about the staves.
    const older = createStore(holding({ settings: { tempo: 0.6, chordNames: true, staffChords: 'yes', score: 'paper' } }));
    assert.deepEqual([older.settings.score, older.settings.chordNames, older.settings.tempo], ['names', true, 0.6]);
    assert.equal(older.setSetting('score', 'staff').chordNames, false);
  });

  test('what the notes are called: as the caller says until it is chosen, and as chosen on every visit after that', () => {
    const storage = createStorage();
    assert.equal(createStore(storage).settings.names, 'letters', 'letters where the caller says nothing');
    const store = createStore(storage, { names: 'solfege' });
    assert.equal(store.settings.names, 'solfege');
    assert.deepEqual(Object.keys(store.settings), Object.keys(DEFAULT_SETTINGS));
    // Every other setting that is changed is written with all of them, and says nothing about the names.
    assert.equal(store.setSetting('tempo', 0.8).names, 'solfege');
    assert.equal(store.setSetting('chordNames', false).chordNames, false);
    assert.equal('names' in stored(storage, 'settings'), false);
    assert.equal(createStore(storage, { names: 'letters' }).settings.names, 'letters', 'the browser is in another language now');
    assert.deepEqual([createStore(storage).settings.chordNames, createStore(storage).settings.tempo], [false, 0.8]);
    // Once chosen it stays, whatever the caller says.
    assert.equal(store.setSetting('names', 'letters').names, 'letters');
    assert.equal(stored(storage, 'settings').names, 'letters');
    assert.equal(createStore(storage, { names: 'solfege' }).settings.names, 'letters');
    store.setSetting('names', 'solfege');
    for (const names of ['letters', 'solfege', undefined]) assert.equal(createStore(storage, { names }).settings.names, 'solfege');
    // To choose what is in force already is to choose.
    const other = createStorage();
    createStore(other, { names: 'solfege' }).setSetting('names', 'solfege');
    assert.equal(createStore(other, { names: 'letters' }).settings.names, 'solfege');
  });

  test('settings of an earlier version, and a name nobody knows: the caller says what the notes are called', () => {
    const { score, names, chordNames, replay, fingers, ...older } = DEFAULT_SETTINGS;
    for (const settings of [{ ...older, tempo: 0.6 }, { ...older, tempo: 0.6, names: 'doremi' }, { ...older, tempo: 0.6, names: null }]) {
      const store = createStore(holding({ settings }), { names: 'solfege' });
      assert.deepEqual(store.settings, { ...DEFAULT_SETTINGS, tempo: 0.6, names: 'solfege' });
    }
    for (const odd of ['doremi', null, 7, {}, '']) assert.equal(createStore(createStorage(), { names: odd }).settings.names, 'letters');
    assert.equal(createStore(null, { names: 'solfege' }).settings.names, 'solfege', 'and where nothing can be kept');
    assert.equal(createStore(createStorage(), {}).settings.names, 'letters');
  });

  test('listen mode is a visit: the way of playing used last is what the next visit begins with', () => {
    const storage = createStorage();
    const store = createStore(storage);
    assert.equal(store.playMode, 'follow');
    store.setSetting('mode', 'along');
    assert.equal(store.setSetting('mode', 'listen').mode, 'listen');
    store.setSetting('tempo', 0.6);
    assert.deepEqual([store.settings.mode, store.settings.tempo, store.playMode], ['listen', 0.6, 'along']);
    assert.equal(createStore(storage).settings.mode, 'along');
    assert.equal(store.setSetting('mode', store.playMode).mode, 'along');
    const older = createStore(holding({ settings: { mode: 'listen', hands: 'left' } }));
    assert.deepEqual([older.settings.mode, older.settings.hands, older.playMode], ['follow', 'left', 'follow']);
  });

  test('what a song is transposed by: every song has its own, and nothing but what is not as it is written is noted', () => {
    const storage = createStorage();
    const store = createStore(storage);
    assert.equal(store.setSetting('transpose', 2).transpose, 0, 'there is no song yet');
    assert.equal(store.use('a-song').transpose, 0);
    assert.equal(store.setSetting('transpose', -3).transpose, -3);
    assert.equal(store.use('b-song').transpose, 0, 'the next one is as it is written');
    assert.equal(store.setSetting('transpose', '5').transpose, 5);
    assert.deepEqual([store.use('').transpose, store.use('a-song').transpose, store.settings.transpose], [0, -3, -3]);
    assert.deepEqual(Object.keys(store.settings), Object.keys(DEFAULT_SETTINGS));
    const next = createStore(storage);
    assert.deepEqual([next.settings, next.returning, next.use('b-song').transpose], [DEFAULT_SETTINGS, false, 5]);
    assert.equal(next.setSetting('transpose', 0).transpose, 0);
    assert.deepEqual(stored(storage, 'moved'), { 'a-song': -3 });
    // Beyond five hundred songs the one goes that was transposed the longest time ago.
    for (let i = 1; i <= 500; i++) {
      next.use(`song-${i}`);
      next.setSetting('transpose', 1);
    }
    assert.equal(Object.keys(stored(storage, 'moved')).length, 500);
    assert.deepEqual([next.use('a-song').transpose, next.use('song-1').transpose], [0, 1]);
  });

  test('what an earlier version has transposed all songs by goes to the one that was in use last, once', () => {
    const storage = holding({ settings: { tempo: 0.6, transpose: -3 }, current: '"a-song"' });
    const store = createStore(storage);
    assert.deepEqual([store.settings.transpose, store.use('b-song').transpose, store.use('a-song').transpose], [0, 0, -3]);
    assert.deepEqual([stored(storage, 'moved'), stored(storage, 'settings').transpose], [{ 'a-song': -3 }, 0]);
    store.setCurrent('b-song');
    const next = createStore(storage);
    assert.deepEqual([next.use('b-song').transpose, next.use('a-song').transpose, next.settings.tempo], [0, -3, 0.6]);
    // Where none was noted it was nobody's in particular.
    const nobodys = holding({ settings: { transpose: -3 } });
    assert.equal(createStore(nobodys).use('a-song').transpose, 0);
    assert.deepEqual([stored(nobodys, 'moved'), stored(nobodys, 'settings').transpose], [undefined, 0]);
  });

  test('the microphone picked: the browser\'s name for it, or the choice left to the browser', () => {
    const storage = createStorage();
    const store = createStore(storage);
    assert.equal(store.device, '');
    store.setDevice('b2f0');
    const writes = storage.calls.setItem;
    for (const odd of ['b2f0', 'x'.repeat(257), null, undefined, 7, ['b2f0']]) store.setDevice(odd);
    assert.deepEqual([store.device, storage.calls.setItem], ['b2f0', writes]);
    assert.equal(createStore(storage).device, 'b2f0');
    store.setDevice('');
    assert.equal(storage.map.has(`${PREFIX}device`), false);
    assert.equal(createStore(holding({ device: { id: 'b2f0' } })).device, '');
  });

  test('a place, a best pass or a finished sound check makes a returning player; looking round does not', () => {
    const visit = (leave) => {
      const storage = createStorage();
      const store = createStore(storage);
      assert.equal(store.returning, false);
      leave(store);
      assert.equal(store.returning, false, 'what this visit does changes nothing');
      return createStore(storage).returning;
    };
    assert.equal(visit((store) => store.setPlace('a-song', 0)), true);
    assert.equal(visit((store) => store.setBest('a-song|both|follow|Verse', { confirmed: 1, steps: 9 })), true);
    assert.equal(visit((store) => store.setChecked(true)), true);
    assert.equal(visit((store) => {
      store.setSetting('hands', 'left');
      store.use('a-song');
      store.setSetting('transpose', 2);
      store.setCurrent('a-song');
      store.setDevice('b2f0');
      store.setNoted(true);
      store.setStays(true);
    }), false);
  });

  test('what is handed out is a copy, and what is handed in is copied', () => {
    const store = createStore(createStorage());
    const profile = { tuningCents: 4, deep: { list: [1] } };
    store.setProfile(profile);
    profile.deep.list.push(2);
    assert.deepEqual(store.profile, { tuningCents: 4, deep: { list: [1] } });
    store.setPlace('a-song', 10);
    store.place('a-song').tick = 99;
    assert.deepEqual(store.place('a-song'), { tick: 10 });
    const pass = { confirmed: 3, steps: 4 };
    store.setBest('k', pass);
    pass.confirmed = 4;
    store.best('k').steps = 1;
    assert.deepEqual(store.best('k'), { confirmed: 3, steps: 4 });
    store.setPlace('b-song', 20);
    store.carry('b-song', 'c-song');
    store.setPlace('b-song', 21);
    assert.deepEqual(store.place('c-song'), { tick: 20 });
  });

  test('the profile: plain data of a sane size, and never unlearned by an engine with nothing to say', () => {
    const storage = createStorage();
    const store = createStore(storage);
    store.setProfile({ tuningCents: -7.5 });
    const cyclic = { tuningCents: 1 };
    cyclic.self = cyclic;
    for (const none of [null, undefined, 'profile', 7, [1, 2], cyclic, { big: 10n }, { huge: 'x'.repeat(200001) }]) {
      store.setProfile(none);
      assert.deepEqual(store.profile, { tuningCents: -7.5 }, String(none));
    }
    assert.deepEqual(stored(storage, 'profile'), { tuningCents: -7.5 });
    // What JSON cannot carry is left behind, the rest is kept.
    store.setProfile({ tuningCents: 2, when: new Date(0), skip: undefined, fn() {}, nan: NaN });
    assert.deepEqual(store.profile, { tuningCents: 2, when: '1970-01-01T00:00:00.000Z', nan: null });
  });

  test('places: one per song, as many as the library has songs, valid ids and ticks only', () => {
    const storage = createStorage();
    const store = createStore(storage);
    store.setPlace('a-song', 480);
    const writes = storage.calls.setItem;
    store.setPlace('a-song', 480);
    assert.equal(storage.calls.setItem, writes, 'the same place is not written twice');
    const badIds = [['Not An Id', 5], ['', 5], ['__proto__', 5], ['a_b', 5], ['-a', 5], ['a'.repeat(65), 5], [7, 5]];
    const badTicks = [['a-song', -1], ['a-song', NaN], ['a-song', '480'], ['a-song', Infinity]];
    for (const [id, tick] of [...badIds, ...badTicks]) {
      store.setPlace(id, tick);
    }
    assert.equal(storage.calls.setItem, writes);
    assert.deepEqual(stored(storage, 'places'), { 'a-song': { tick: 480 } });
    assert.equal(store.place('toString'), null);
    assert.equal(store.place('__proto__'), null);
    // Beyond five hundred songs the one goes that has not been played for the longest time.
    for (let i = 1; i <= 499; i++) store.setPlace(`song-${i}`, i);
    store.setPlace('a-song', 960);
    store.setPlace('song-2', 22);
    assert.equal(Object.keys(stored(storage, 'places')).length, 500);
    for (const id of ['new-1', 'new-2']) store.setPlace(id, 1);
    assert.equal(Object.keys(stored(storage, 'places')).length, 500);
    const gone = ['song-1', 'song-2', 'song-3', 'song-4', 'a-song', 'new-2'].filter((id) => store.place(id) === null);
    assert.deepEqual(gone, ['song-1', 'song-3']);
    assert.deepEqual(createStore(storage).place('song-2'), { tick: 22 });
  });

  test('best passes: only a better pass replaces one, a stretch that changed starts afresh', () => {
    const storage = createStorage();
    const store = createStore(storage);
    store.setBest('k', { confirmed: 8, steps: 12 });
    store.setBest('k', { confirmed: 7, steps: 12 });
    store.setBest('k', { confirmed: 8, steps: 12 });
    assert.deepEqual(store.best('k'), { confirmed: 8, steps: 12 });
    store.setBest('k', { confirmed: 9, steps: 12 });
    assert.deepEqual(store.best('k'), { confirmed: 9, steps: 12 });
    store.setBest('k', { confirmed: 5, steps: 10 });
    assert.deepEqual(store.best('k'), { confirmed: 5, steps: 10 }, 'another number of steps is another stretch');
    const miscounted = [13, -1, 1.5, '3'].map((confirmed) => ({ confirmed, steps: 12 }));
    for (const odd of [...miscounted, { steps: 12 }, null, [3, 12], 'all']) {
      store.setBest('k', odd);
      store.setBest('other', odd);
    }
    assert.deepEqual(store.best('k'), { confirmed: 5, steps: 10 });
    assert.equal(store.best('other'), null);
    store.setBest(7, { confirmed: 1, steps: 1 });
    store.setBest('x'.repeat(201), { confirmed: 1, steps: 1 });
    assert.deepEqual(Object.keys(stored(storage, 'best')), ['k']);
    // Keys that are names of the language are keys like any other.
    for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      assert.equal(store.best(key), null);
      store.setBest(key, { confirmed: 2, steps: 3 });
      assert.deepEqual(store.best(key), { confirmed: 2, steps: 3 });
    }
    assert.deepEqual(createStore(storage).best('__proto__'), { confirmed: 2, steps: 3 });
    assert.equal({}.confirmed, undefined, 'and nothing leaks into every object');
    // Beyond six thousand stretches the one goes whose best pass was the longest ago.
    const all = Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`stretch-${i}`, { confirmed: 1, steps: 2 }]));
    const many = createStore(holding({ best: all }));
    many.setBest('stretch-0', { confirmed: 2, steps: 2 });
    for (const key of ['new-1', 'new-2']) many.setBest(key, { confirmed: 1, steps: 2 });
    const gone = ['stretch-0', 'stretch-1', 'stretch-2', 'stretch-3', 'new-1', 'new-2'].filter((key) => many.best(key) === null);
    assert.deepEqual(gone, ['stretch-1', 'stretch-2']);
  });

  test('the one song an earlier version has kept: it is there until it is dropped, and no other is ever written', () => {
    const storage = holding({ song: encodeSong(smallSong()), current: '"imported"' });
    const store = createStore(storage);
    assert.deepEqual([store.song, store.current], [smallSong(), 'imported']);
    assert.equal(storage.calls.setItem + storage.calls.removeItem, 0, 'reading it changes nothing');
    assert.deepEqual(createStore(storage).song, smallSong());
    store.dropSong();
    assert.deepEqual([store.song, storage.map.has(`${PREFIX}song`)], [null, false]);
    assert.equal(createStore(storage).song, null);
    store.dropSong();
    assert.equal(storage.calls.setItem, 0);
  });

  test('the song in use, the sound check, and what has been said once', () => {
    const storage = createStorage();
    const store = createStore(storage);
    store.setCurrent('imported');
    const writes = storage.calls.setItem;
    store.setCurrent('imported');
    for (const odd of ['', 'Not An Id', null, undefined, 7, 'a'.repeat(65)]) store.setCurrent(odd);
    assert.equal(storage.calls.setItem, writes);
    assert.equal(store.current, 'imported');
    store.setChecked(true);
    assert.equal(createStore(storage).checked, true);
    for (const odd of ['true', 1, {}, null, undefined, false]) {
      store.setChecked(true);
      store.setChecked(odd);
      assert.equal(store.checked, false, String(odd));
      assert.equal(storage.map.has(`${PREFIX}checked`), false);
    }
    // What was said once, each for itself.
    const said = () => {
      const { noted, fingersNoted, recordingNoted, stays } = createStore(storage);
      return [noted, fingersNoted, recordingNoted, stays];
    };
    assert.deepEqual(said(), [false, false, false, false]);
    store.setNoted(true);
    assert.deepEqual(said(), [true, false, false, false]);
    store.setFingersNoted(true);
    store.setNoted(false);
    assert.deepEqual(said(), [false, true, false, false]);
    store.setRecordingNoted(true);
    store.setStays(true);
    store.setFingersNoted(false);
    assert.deepEqual([...said(), store.recordingNoted, store.stays], [false, false, true, true, true, true]);
    store.setStays(false);
    assert.deepEqual([store.stays, storage.map.has(`${PREFIX}stays`)], [false, false]);
  });

  test('forgetting a song drops its place, its transposition and its best passes, and no other song\'s', () => {
    const storage = createStorage();
    const store = createStore(storage);
    for (const id of ['imported', 'imported-2', 'the-entertainer']) {
      store.setPlace(id, 100);
      store.use(id);
      store.setSetting('transpose', 4);
      store.setBest(`${id}|both|follow|Part A 1`, { confirmed: 1, steps: 2 });
      store.setBest(`${id}|left|along|*`, { confirmed: 1, steps: 2 });
    }
    store.forget('imported');
    assert.equal(store.place('imported'), null);
    assert.equal(store.best('imported|both|follow|Part A 1'), null);
    assert.equal(store.best('imported|left|along|*'), null);
    assert.deepEqual(Object.keys(stored(storage, 'places')), ['imported-2', 'the-entertainer']);
    assert.deepEqual([store.use('imported').transpose, stored(storage, 'moved')], [0, { 'imported-2': 4, 'the-entertainer': 4 }]);
    assert.equal(Object.keys(stored(storage, 'best')).length, 4);
    assert.deepEqual(store.best('imported-2|both|follow|Part A 1'), { confirmed: 1, steps: 2 });
    const writes = storage.calls.setItem;
    store.forget('imported');
    store.forget('never-seen');
    assert.equal(storage.calls.setItem, writes, 'nothing to forget, nothing written');
  });

  test('what is carried from one song to another with the same notes: the place where it has none, and the better pass of each', () => {
    const storage = createStorage();
    const store = createStore(storage);
    store.setPlace('imported', 100);
    store.setBest('imported|both|follow|A', { confirmed: 5, steps: 9 });
    store.setBest('imported|both|follow|B', { confirmed: 5, steps: 9 });
    store.setBest('imported|both|follow|C', { confirmed: 5, steps: 9 });
    store.setBest('imported-2|both|follow|A', { confirmed: 9, steps: 9 });
    store.setBest('own-1|both|follow|B', { confirmed: 7, steps: 9 });
    store.setBest('own-1|both|follow|C', { confirmed: 3, steps: 9 });
    store.carry('imported', 'own-1');
    assert.deepEqual(store.place('own-1'), { tick: 100 });
    const passes = ['A', 'B', 'C'].map((name) => store.best(`own-1|both|follow|${name}`).confirmed);
    assert.deepEqual(passes, [5, 7, 5]);
    assert.deepEqual([store.place('imported'), store.best('imported|both|follow|A')], [{ tick: 100 }, { confirmed: 5, steps: 9 }]);
    assert.deepEqual(createStore(storage).best('own-1|both|follow|C'), { confirmed: 5, steps: 9 });
    // What it has of its own is not touched, and what is no song gets nothing.
    store.setPlace('imported', 300);
    const writes = storage.calls.setItem;
    store.carry('imported', 'own-1');
    store.carry('imported', 'Not An Id');
    store.carry('never-seen', 'own-1');
    assert.deepEqual([store.place('own-1'), storage.calls.setItem], [{ tick: 100 }, writes]);
    // Another number of steps is another stretch: the pass of its own stays.
    store.setBest('own-2|both|follow|A', { confirmed: 2, steps: 4 });
    store.carry('imported', 'own-2');
    assert.deepEqual(store.best('own-2|both|follow|A'), { confirmed: 2, steps: 4 });
  });

  test('a transposition is carried with the place: a song that was played as it is written stays so', () => {
    const store = createStore(createStorage());
    const transposed = (id, semitones) => {
      store.use(id);
      store.setSetting('transpose', semitones);
    };
    transposed('imported', -3);
    store.setPlace('imported', 100);
    store.setPlace('as-written', 0);
    transposed('higher', 2);
    const heirs = ['new', 'as-written', 'higher'];
    for (const id of heirs) store.carry('imported', id);
    assert.deepEqual(heirs.map((id) => [store.use(id).transpose, store.place(id).tick]), [[-3, 100], [0, 0], [2, 100]]);
    // One that was transposed and not played yet hands on what there is.
    transposed('not-played', 1);
    store.carry('not-played', 'its-file');
    assert.deepEqual([store.use('its-file').transpose, store.place('its-file')], [1, null]);
  });

  test('what can be the id of a song', () => {
    const ids = ['imported', 'the-entertainer', `own-${'0a'.repeat(16)}`, 'a', '7', 'a'.repeat(64)];
    const odd = ['', 'Own-1', 'own_1', '-a', 'a-', 'a--b', 'a b', 'a'.repeat(65), null, undefined, 7, ['a'], {}];
    assert.deepEqual([ids.filter((id) => !isSongId(id)), odd.filter(isSongId)], [[], []]);
  });

  test('only this app\'s own keys are touched', () => {
    const storage = createStorage({ 'piano-follow:v0:settings': '{"mode":"along"}', settings: '{"mode":"listen"}', 'parking:spot': 'B2' });
    const store = createStore(storage);
    assert.equal(store.settings.mode, 'follow', 'an older version\'s settings are not this one\'s');
    store.setSetting('mode', 'along');
    store.dropSong();
    store.setChecked(false);
    assert.equal(storage.map.get('piano-follow:v0:settings'), '{"mode":"along"}');
    assert.equal(storage.map.get('settings'), '{"mode":"listen"}');
    assert.equal(storage.map.get('parking:spot'), 'B2');
    assert.ok([...storage.map.keys()].filter((key) => key.startsWith(PREFIX)).every((key) => NAMES.includes(key.slice(PREFIX.length))));
  });
});

describe('storage that is missing or throws', () => {
  const refuse = () => {
    throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' });
  };

  // Everything the store offers, used as the app uses it; nothing may throw, and memory must hold it all.
  function useAll(store) {
    assert.deepEqual(store.settings, DEFAULT_SETTINGS);
    store.setSetting('mode', 'along');
    assert.equal(store.setSetting('tempo', 0.5).tempo, 0.5);
    store.setProfile({ tuningCents: 3 });
    store.setPlace('a-song', 960);
    store.setBest('a-song|both|follow|A', { confirmed: 2, steps: 4 });
    store.carry('a-song', 'b-song');
    store.setCurrent('imported');
    store.setChecked(true);
    store.setDevice('b2f0');
    store.setNoted(true);
    store.setFingersNoted(true);
    store.setRecordingNoted(true);
    store.setStays(true);
    assert.deepEqual(
      [
        store.settings.mode,
        store.profile,
        store.place('b-song'),
        store.best('b-song|both|follow|A'),
        store.song,
        store.current,
        store.checked,
        store.device,
        store.noted,
        store.fingersNoted,
        store.recordingNoted,
        store.stays,
      ],
      ['along', { tuningCents: 3 }, { tick: 960 }, { confirmed: 2, steps: 4 }, null, 'imported', true, 'b2f0', true, true, true, true],
    );
    store.forget('a-song');
    assert.equal(store.place('a-song'), null);
    store.dropSong();
    store.setChecked(false);
  }

  test('no storage at all', () => {
    for (const none of [null, undefined, false, 0, '']) {
      const store = createStore(none);
      assert.equal(store.status, 'missing');
      useAll(store);
      assert.equal(store.status, 'missing');
    }
    assert.equal(createStore().status, 'missing');
  });

  test('something that is not a storage', () => {
    for (const odd of [{}, { getItem() {} }, { getItem: 'x', setItem: 'y', removeItem: 'z' }, 7, 'localStorage', [], () => {}]) {
      const store = createStore(odd);
      assert.equal(store.status, 'missing');
      useAll(store);
    }
  });

  test('a sandboxed frame: every touch throws, even looking at its methods', () => {
    const throwing = { getItem: refuse, setItem: refuse, removeItem: refuse };
    const store = createStore(throwing);
    assert.equal(store.status, 'missing');
    useAll(store);
    const hostile = new Proxy({}, { get: refuse, has: refuse });
    const other = createStore(hostile);
    assert.equal(other.status, 'missing');
    useAll(other);
  });

  test('storage that is touched once to see whether it works, and never again when it does not', () => {
    let touches = 0;
    const storage = {
      getItem() {
        touches += 1;
        return refuse();
      },
      setItem() {
        touches += 1;
      },
      removeItem() {
        touches += 1;
      },
    };
    const store = createStore(storage);
    useAll(store);
    assert.equal(touches, 1);
  });

  test('storage that reads but will not write (no room at all): what is there is used, the rest lasts for the visit', () => {
    const storage = holding({ settings: { hands: 'right' }, checked: true });
    storage.quota = 0;
    const store = createStore(storage);
    assert.deepEqual([store.status, store.settings.hands, store.checked], ['ok', 'right', true]);
    store.setSetting('hands', 'left');
    assert.equal(store.status, 'full');
    assert.equal(store.settings.hands, 'left', 'memory holds what storage would not');
    assert.equal(stored(storage, 'settings').hands, 'right');
  });

  test('storage that fails now and then never lets an exception out', () => {
    for (let every = 1; every <= 7; every++) {
      let count = 0;
      const inner = createStorage();
      const flaky = {};
      for (const name of ['getItem', 'setItem', 'removeItem']) {
        flaky[name] = (...args) => {
          count += 1;
          // The first touch has to work, or the store takes the storage for missing.
          if (count > 1 && count % every === 0) refuse();
          return inner[name](...args);
        };
      }
      const store = createStore(flaky);
      for (let round = 0; round < 5; round++) {
        store.setSetting('tempo', 0.4 + round * 0.1);
        store.setProfile({ tuningCents: round });
        store.setPlace('a-song', round);
        store.setBest('k', { confirmed: round, steps: 9 });
        store.carry('a-song', 'b-song');
        store.dropSong();
        store.setCurrent(round % 2 ? 'b-song' : 'a-song');
        store.setChecked(round % 2 === 0);
        store.forget('a-song');
      }
      assert.equal(store.settings.tempo, 0.8);
      assert.deepEqual(store.profile, { tuningCents: 4 });
      assert.ok(['ok', 'full'].includes(store.status));
      // Whatever got through is sound for the next visit.
      const next = createStore(inner);
      assert.ok(next.settings.tempo >= 0.4 && next.settings.tempo <= 1);
    }
  });
});

describe('storage that is full', () => {
  test('each kind has its own key: a profile that does not fit does not take the settings down', () => {
    const storage = createStorage({}, { quota: 700 });
    const store = createStore(storage);
    store.setSetting('hands', 'left');
    assert.equal(store.status, 'ok');
    store.setProfile({ tuningCents: 3, table: 'x'.repeat(5000) });
    assert.deepEqual([store.status, store.profile.tuningCents], ['full', 3], 'it is in use all the same');
    assert.equal(storage.map.has(`${PREFIX}profile`), false);
    store.setSetting('hands', 'right');
    assert.equal(stored(storage, 'settings').hands, 'right', 'the settings still go in');
    assert.equal(store.status, 'full', 'and the profile is still not stored');
    // The next visit has the settings, and no profile.
    const next = createStore(storage);
    assert.deepEqual([next.settings.hands, next.profile, next.status], ['right', null, 'ok']);
  });

  test('"full" passes when the thing that did not fit is written again or given up', () => {
    const storage = createStorage({}, { quota: 150 });
    const store = createStore(storage);
    const device = 'x'.repeat(200);
    store.setDevice(device);
    assert.equal(store.status, 'full');
    store.setDevice('');
    assert.equal(store.status, 'ok');
    store.setDevice(device);
    assert.equal(store.status, 'full');
    storage.quota = Infinity; // room was made
    store.setDevice(`${device}y`);
    assert.equal(store.status, 'ok');
    assert.equal(createStore(storage).device, `${device}y`);
  });

  test('a write that fails leaves what was stored before as it was', () => {
    const storage = createStorage({}, { quota: 400 });
    const store = createStore(storage);
    store.setSetting('tempo', 0.5);
    assert.equal(stored(storage, 'settings').tempo, 0.5);
    for (let i = 0; i < 40; i++) store.setBest(`a-rather-long-key-for-a-stretch-${i}`, { confirmed: 1, steps: 2 });
    assert.equal(store.status, 'full');
    assert.deepEqual(store.best('a-rather-long-key-for-a-stretch-39'), { confirmed: 1, steps: 2 }, 'memory has them all');
    const next = createStore(storage);
    assert.equal(next.settings.tempo, 0.5);
    assert.equal(next.status, 'ok');
  });
});

describe('storage that holds rubbish', () => {
  const rubbish = [
    '', ' ', 'undefined', 'null', 'true', '0', '12', '"text"', '[]', '[1,2,3]', '{}', '{"a":', '<html>', 'NaN',
    '{"__proto__":{"mode":"along"}}', '{"constructor":{"prototype":{"x":1}}}', '[[[[[[[[[[[[[[[[[[[[]]]]]]]]]]]]]]]]]]]]', '\u0000',
    'x'.repeat(100000),
  ];

  test('every key holding every kind of nonsense: the store opens with the defaults and works', () => {
    for (const text of rubbish) {
      const storage = createStorage(Object.fromEntries(NAMES.map((name) => [PREFIX + name, text])));
      const store = createStore(storage);
      assert.equal(store.status, 'ok');
      assert.deepEqual(store.settings, DEFAULT_SETTINGS, JSON.stringify(text.slice(0, 20)));
      assert.equal(store.song, null);
      assert.equal(store.current, text === '"text"' ? 'text' : '', 'the name of a song is a name whatever song it was');
      const told = [store.checked, store.noted, store.fingersNoted, store.recordingNoted, store.stays];
      assert.deepEqual(told, Array(5).fill(text === 'true'));
      assert.equal(store.device, text === '"text"' ? 'text' : '');
      assert.equal(store.place('the-entertainer'), null);
      assert.equal(store.best('k'), null);
      if (store.profile !== null) assert.equal(typeof store.profile, 'object');
      store.setSetting('mode', 'along');
      assert.equal(stored(storage, 'settings').mode, 'along', 'and the rubbish is written over');
    }
    assert.equal({}.mode, undefined, 'nothing stored reaches the prototype of every object');
    assert.equal({}.x, undefined);
  });

  test('settings are read value by value', () => {
    const store = createStore(holding({
      settings: {
        mode: 'shred',
        hands: 'left',
        input: 'theremin',
        tempo: 9,
        through: 'yes',
        loop: true,
        octaves: null,
        autoAdvance: -4,
        accompany: 1,
        transpose: '5',
        theme: 'dark',
        extra: { deep: true },
      },
      current: '"a-song"',
    }));
    assert.deepEqual(
      store.use('a-song'),
      { ...DEFAULT_SETTINGS, hands: 'left', tempo: 1, loop: true, autoAdvance: 0, transpose: 5, theme: 'dark' },
    );
    assert.deepEqual(Object.keys(store.settings), Object.keys(DEFAULT_SETTINGS));
  });

  test('places, transpositions and best passes are read entry by entry', () => {
    const places = {
      'the-entertainer': { tick: 2400 },
      'Not An Id': { tick: 5 },
      later: { tick: 'later' },
      negative: { tick: -5 },
      list: [1, 2],
      nothing: null,
      imported: { tick: 480.5, extra: true },
    };
    const best = {
      'a|both|follow|A': { confirmed: 11, steps: 12 },
      'more-than-all': { confirmed: 99, steps: 12 },
      negative: { confirmed: -1, steps: 12 },
      half: { confirmed: 1.5, steps: 3 },
      text: 'z',
      nothing: null,
      list: [1, 2],
      [`long-${'x'.repeat(200)}`]: { confirmed: 1, steps: 2 },
      extra: { confirmed: 1, steps: 2, more: 'ignored' },
    };
    const moved = { 'the-entertainer': '-3', 'Not An Id': 2, 'as-written': 0, far: 40, list: [1], text: 'two', nothing: null };
    const storage = holding({ places, moved, best });
    const store = createStore(storage);
    assert.deepEqual(store.place('the-entertainer'), { tick: 2400 });
    assert.deepEqual(store.place('imported'), { tick: 480.5 });
    for (const id of ['Not An Id', 'later', 'negative', 'list', 'nothing']) assert.equal(store.place(id), null, id);
    assert.deepEqual(Object.keys(moved).map((id) => store.use(id).transpose), [-3, 0, 0, 12, 0, 0, 0]);
    assert.deepEqual(store.best('a|both|follow|A'), { confirmed: 11, steps: 12 });
    assert.deepEqual(store.best('extra'), { confirmed: 1, steps: 2 });
    for (const key of ['more-than-all', 'negative', 'half', 'text', 'nothing', 'list', `long-${'x'.repeat(200)}`]) {
      assert.equal(store.best(key), null, key.slice(0, 20));
    }
    // The next write stores only what was sound.
    store.setPlace('the-entertainer', 0);
    store.use('new');
    store.setSetting('transpose', 1);
    store.setBest('new', { confirmed: 1, steps: 1 });
    assert.deepEqual(Object.keys(stored(storage, 'places')).sort(), ['imported', 'the-entertainer']);
    assert.deepEqual(stored(storage, 'moved'), { 'the-entertainer': -3, far: 12, new: 1 });
    assert.deepEqual(Object.keys(stored(storage, 'best')).sort(), ['a|both|follow|A', 'extra', 'new']);
  });

  test('more places, transpositions or passes than the store keeps are cut on the way in', () => {
    const places = Object.fromEntries(Array.from({ length: 520 }, (_, i) => [`song-${i}`, { tick: i }]));
    const moved = Object.fromEntries(Array.from({ length: 520 }, (_, i) => [`song-${i}`, 1]));
    const best = Object.fromEntries(Array.from({ length: 6100 }, (_, i) => [`k-${i}`, { confirmed: 1, steps: 2 }]));
    const store = createStore(holding({ places, moved, best }));
    const left = (count, read) => Array.from({ length: count }, (_, i) => i).filter((i) => read(i) !== null);
    const songs = left(520, (i) => store.place(`song-${i}`));
    const transposed = left(520, (i) => store.use(`song-${i}`).transpose || null);
    const passes = left(6100, (i) => store.best(`k-${i}`));
    assert.deepEqual([songs.length, songs[0], passes.length, passes[0]], [500, 20, 6000, 100], 'the latest are those that stay');
    assert.deepEqual(transposed, songs);
  });

  test('a stored song from another version, cut short or tampered with is no song', () => {
    const good = encodeSong(smallSong());
    const cases = [
      { ...good, version: 999 },
      { ...good, format: 'something-else' },
      { ...good, extra: 'field' },
      { ...good, notes: 'many' },
      { ...good, notes: { R: [[0, 480, 300, 80]], L: [] } },
      { ...good, ppq: 0 },
      { ...good, endTick: -1 },
      { ...good, id: '../../etc' },
      JSON.stringify(good).slice(0, 200),
    ];
    for (const value of cases) {
      const store = createStore(holding({ song: value }));
      assert.equal(store.song, null);
      assert.equal(store.status, 'ok');
    }
    assert.deepEqual(createStore(holding({ song: good })).song, smallSong());
  });

  test('a storage that answers with something other than text', () => {
    for (const answer of [undefined, 7, true, {}, [], () => 'x', Symbol('s')]) {
      const storage = { getItem: () => answer, setItem() {}, removeItem() {} };
      const store = createStore(storage);
      assert.deepEqual(store.settings, DEFAULT_SETTINGS);
      assert.equal(store.status, 'ok');
    }
  });

  test('the current song and the flag of the sound check', () => {
    assert.equal(createStore(holding({ current: '"imported"' })).current, 'imported');
    for (const odd of [7, null, '', 'Not An Id', ['imported'], { id: 'imported' }, 'a'.repeat(65)]) {
      assert.equal(createStore(holding({ current: JSON.stringify(odd) })).current, '');
    }
    assert.equal(createStore(holding({ checked: 'true' })).checked, true);
    for (const odd of ['1', '"true"', '"yes"', '{}', 'false', 'null']) assert.equal(createStore(holding({ checked: odd })).checked, false);
  });
});
