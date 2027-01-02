// Tests for what the app takes from a MIDI file a visitor loads: the ceilings of a song
// (SONG_LIMITS), what is said of a file beyond them, and that whatever a file of up to two
// megabytes holds, it is refused or converted in bounded time and memory.
// Run with: node --test piano/tests/import-limits.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildChart } from '../chart.js';
import { parseMidi } from '../midifile.js';
import { SONG_LIMITS, decodeSong, encodeSong, songFromMidi } from '../song.js';

const TWO_MEGABYTES = 2 << 20;
const BEAT = 480;

// ------------------------------------------------------------- helpers

const ascii = (text) => [...text].map((letter) => letter.charCodeAt(0));
const u16 = (n) => [(n >> 8) & 0xff, n & 0xff];
const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
function varLen(value) {
  const out = [value & 0x7f];
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) out.unshift((rest & 0x7f) | 0x80);
  return out;
}

// MIDI events as { tick, bytes }, for track().
const noteOn = (tick, midi, vel = 80, channel = 0) => ({ tick, bytes: [0x90 | channel, midi, vel] });
const noteOff = (tick, midi, channel = 0) => ({ tick, bytes: [0x80 | channel, midi, 0] });
const note = (tick, dur, midi, vel = 80, channel = 0) => [noteOn(tick, midi, vel, channel), noteOff(tick + dur, midi, channel)];
const pedal = (tick, down) => ({ tick, bytes: [0xb0, 64, down ? 127 : 0] });
const meta = (tick, type, body) => ({ tick, bytes: [0xff, type, ...varLen(body.length), ...body] });
const tempo = (tick, bpm) => meta(tick, 0x51, u32(Math.round(60e6 / bpm)).slice(1));
const timeSignature = (tick, num, den) => meta(tick, 0x58, [num, Math.log2(den), 24, 8]);
const keySignature = (tick, accidentals) => meta(tick, 0x59, [accidentals & 0xff, 0]);
const marker = (tick, text) => meta(tick, 0x06, ascii(text));
const trackName = (text) => meta(0, 0x03, ascii(text));
const END_OF_TRACK = [0, 0xff, 0x2f, 0];

// The bytes of one track from events in any order: at one tick the keys that come up go first,
// and the rest stay in the order given.
function track(events) {
  const rank = (event) => ((event.bytes[0] & 0xf0) === 0x80 ? 0 : 1);
  const sorted = events.map((event, i) => ({ ...event, i })).sort((a, b) => a.tick - b.tick || rank(a) - rank(b) || a.i - b.i);
  const body = [];
  let at = 0;
  for (const { tick, bytes } of sorted) {
    for (const byte of varLen(tick - at)) body.push(byte);
    for (const byte of bytes) body.push(byte);
    at = tick;
  }
  return body;
}

// A MIDI file from the bytes of its tracks (each without its end, which is added here).
function midiFile(ppq, tracks) {
  const bytes = [...ascii('MThd'), ...u32(6), 0, tracks.length === 1 ? 0 : 1, ...u16(tracks.length), ...u16(ppq)];
  for (const body of tracks) {
    for (const byte of [...ascii('MTrk'), ...u32(body.length + END_OF_TRACK.length)]) bytes.push(byte);
    for (const byte of body) bytes.push(byte);
    for (const byte of END_OF_TRACK) bytes.push(byte);
  }
  return Uint8Array.from(bytes);
}

// A file of one track and of `size` bytes or just under: `lead`, then `unit` over and over.
function flood(ppq, lead, unit, size = TWO_MEGABYTES) {
  const room = size - 14 - 8 - lead.length - END_OF_TRACK.length;
  const body = new Uint8Array(lead.length + room - (room % unit.length));
  body.set(lead);
  for (let at = lead.length; at < body.length; at += unit.length) body.set(unit, at);
  return midiFile(ppq, [body]);
}

// What parseMidi would return for tracks written as { name, notes: [[tick, dur, midi, vel, channel]], pedal }.
function parsedFile({ tracks, ppq = BEAT, tempo: tempoChanges, timeSignatures, keySignatures = [], markers = [], endTick }) {
  const built = tracks.map(({ name = '', notes, pedal: spans = [] }, index) => {
    const list = notes.map(([tick, dur, midi, vel = 80, channel = 0]) => ({ tick, dur, midi, vel, channel }));
    list.sort((a, b) => a.tick - b.tick || a.midi - b.midi);
    const channels = [...new Set(list.map((entry) => entry.channel))].sort((a, b) => a - b);
    return {
      index, name, channels, isPercussion: channels.length > 0 && channels.every((channel) => channel === 9), notes: list, pedal: spans,
    };
  });
  const lastEnd = built.reduce((end, { notes }) => notes.reduce((latest, entry) => Math.max(latest, entry.tick + entry.dur), end), 0);
  return {
    format: 1,
    ppq,
    tracks: built,
    tempo: tempoChanges ?? [{ tick: 0, bpm: 120 }],
    timeSignatures: timeSignatures ?? [{ tick: 0, num: 4, den: 4 }],
    keySignatures,
    markers,
    endTick: endTick ?? lastEnd,
  };
}

// A valid Song from notes written as [tick, dur, midi, hand].
function makeSong(notes, extra = {}) {
  const list = notes.map(([tick, dur, midi, hand, vel = 80]) => ({ tick, dur, midi, hand, vel }));
  list.sort((a, b) => a.tick - b.tick || a.midi - b.midi || (a.hand === b.hand ? 0 : a.hand === 'L' ? -1 : 1));
  return {
    id: 'test',
    title: 'Test',
    artist: '',
    credit: '',
    ppq: BEAT,
    tempo: [{ tick: 0, bpm: 120 }],
    timeSignatures: [{ tick: 0, num: 4, den: 4 }],
    key: null,
    sections: [{ label: 'Song', tick: 0 }],
    notes: list,
    pedal: [],
    chords: [],
    lyrics: [],
    endTick: list.reduce((end, entry) => Math.max(end, entry.tick + entry.dur), 0),
    ...extra,
  };
}

// The error `action` throws, which has to be one a page can show as it is: a plain Error with a
// short message that ends a sentence.
function refusal(action, label) {
  let error = null;
  try {
    action();
  } catch (thrown) {
    error = thrown;
  }
  assert.ok(error, `${label}: refused`);
  assert.equal(error.constructor, Error, `${label}: a plain Error, not ${error.constructor.name}`);
  assert.ok(error.message.length <= 160, `${label}: a short message, not one of ${error.message.length} characters`);
  assert.match(error.message, /\.$/, label);
  return error.message;
}

// What the page does with a file: read it, make a song of it, chart both hands.
function convert(bytes, options = { title: 'Loaded' }) {
  const song = songFromMidi(parseMidi(bytes), options);
  return { song, chart: buildChart(song) };
}

// Processor time rather than the clock, so that a busy machine does not fail a test. It counts
// every thread, the collector's too, and so runs ahead of the clock on a machine that is free.
function cpuMs() {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}
// The files below take up to two thirds of a second each, most of them far less. Before there
// were ceilings, the first of the hostile ones took five seconds and a gigabyte.
const CPU_LIMIT_MS = 5000;

const tooManyNotes = (count) =>
  `This MIDI file has ${count} notes, and the most this app handles is 50000. Try a file with only the piano part, or a shorter piece.`;
const TOO_MANY_TOGETHER =
  'This MIDI file has more than 64 notes struck at the same moment, which is not a piano part. Try a file with only the piano part.';
const tooManyTempoChanges = (count) =>
  `This MIDI file changes tempo ${count} times, and the most this app handles is 50000. Try another file of the piece.`;
const tooManyPedalPresses = (count) =>
  `This MIDI file presses the pedal ${count} times, and the most this app handles is 50000. Try another file of the piece.`;
const tooLong = (beats) =>
  `This MIDI file is ${beats} beats long, and the longest this app handles is 50000 beats. `
  + 'Try a shorter piece, or another file of the piece.';

// ------------------------------------------------------------- the ceilings

test('the ceilings are the documented ones, and nothing can move them', () => {
  assert.deepEqual(SONG_LIMITS, {
    notes: 50000, beats: 50000, struckTogether: 64, sections: 1000, tempoChanges: 50000, pedalSpans: 50000, lyrics: 20000,
  });
  assert.ok(Object.isFrozen(SONG_LIMITS));
  assert.throws(() => {
    SONG_LIMITS.notes = 1e9;
  }, TypeError);
});

// `count` notes a 16th note apart, the right hand's on one track and the left hand's on another.
function manyNotes(count, { percussion = 0 } = {}) {
  const right = [];
  const left = [];
  for (let i = 0; i < count; i++) (i % 2 ? left : right).push([120 * i, 120, i % 2 ? 36 + (i % 24) : 72 + (i % 24)]);
  for (let i = 0; i < percussion; i++) right.push([120 * i, 60, 38, 100, 9]);
  return parsedFile({ tracks: [{ notes: right }, { notes: left }] });
}

test('a file may have as many notes as a song may, and one more is refused', { timeout: 60000 }, () => {
  const most = songFromMidi(manyNotes(SONG_LIMITS.notes));
  assert.equal(most.notes.length, 50000);
  assert.equal(refusal(() => songFromMidi(manyNotes(50001)), 'one note too many'), tooManyNotes(50001));
  // The drums are not the piano's, and a track that is left out is not counted either.
  assert.equal(songFromMidi(manyNotes(50000, { percussion: 500 })).notes.length, 50000);
  const three = manyNotes(50000);
  three.tracks.push({ ...three.tracks[0], index: 2 });
  assert.equal(refusal(() => songFromMidi(three), 'a third track'), tooManyNotes(75000));
  assert.equal(songFromMidi(three, { hands: { 0: 'R', 1: 'L', 2: null } }).notes.length, 50000);
  // Nor is a track that is left out because two others are the piano's: an orchestra around a
  // piano part of 800 notes was refused for its 50100 notes.
  const piano = manyNotes(800);
  const orchestra = (count) => {
    return { index: 2, name: 'Strings', channels: [0], isPercussion: false, notes: manyNotes(2 * count).tracks[0].notes, pedal: [] };
  };
  const withOrchestra = (count, names = ['Piano RH', 'Piano LH']) => {
    return { ...piano, tracks: [...piano.tracks.map((track, i) => ({ ...track, name: names[i] })), orchestra(count)] };
  };
  for (const count of [49300, 60000]) {
    const song = songFromMidi(withOrchestra(count));
    assert.equal(song.notes.length, 800, `two piano tracks and ${count} notes for the strings`);
    assert.ok(song.notes.every((note) => note.midi !== 72 || note.hand === 'R'));
  }
  // Without names to tell the piano by, every track is the piano's, and all their notes count.
  assert.equal(
    refusal(() => songFromMidi(withOrchestra(49300, ['', ''])), 'three tracks with nothing to tell them apart'), tooManyNotes(50100),
  );
  // And it is the piano's notes that count, when it is the piano that has too many.
  const longPiano = manyNotes(50002);
  longPiano.tracks.forEach((track, i) => { track.name = ['Piano RH', 'Piano LH'][i]; });
  longPiano.tracks.push(orchestra(10));
  assert.equal(refusal(() => songFromMidi(longPiano), 'a piano part that is too long, with strings'), tooManyNotes(50002));
  // Keys off the piano are dropped, but only after they have been counted: the file is not a piano part.
  const wide = manyNotes(50000);
  wide.tracks[0].notes.push({ tick: 0, dur: 120, midi: 120, vel: 80, channel: 0 });
  assert.equal(refusal(() => songFromMidi(wide), 'a key off the piano'), tooManyNotes(50001));
});

test('more notes at one moment than a step may have are refused, however the hands are told apart', () => {
  const together = (count, at = () => 0) => Array.from({ length: count }, (_, i) => [at(i), BEAT, 30 + i]);
  // One track, which is split between the hands.
  assert.equal(songFromMidi(parsedFile({ tracks: [{ notes: together(64) }] })).notes.length, 64);
  assert.equal(refusal(() => songFromMidi(parsedFile({ tracks: [{ notes: together(65) }] })), 'one track'), TOO_MANY_TOGETHER);
  // Two tracks, one for each hand: what the two strike together is one step of a chart.
  const higher = (notes) => notes.map(([tick, dur, midi]) => [tick, dur, midi + 40]);
  const hands = (right, left) => parsedFile({ tracks: [{ notes: higher(together(right)) }, { notes: together(left) }] });
  const full = songFromMidi(hands(32, 32));
  assert.equal(buildChart(full).steps[0].notes.length, 64);
  assert.equal(refusal(() => songFromMidi(hands(33, 32)), 'two tracks'), TOO_MANY_TOGETHER);
  assert.equal(
    refusal(() => songFromMidi(hands(33, 32), { hands: { 0: 'R', 1: 'L' } }), 'two tracks with their hands named'), TOO_MANY_TOGETHER,
  );
  // "Together" is within a 64th note, as for the steps of a chart: 30 ticks here.
  const rolled = (spread) => parsedFile({ tracks: [{ notes: together(65, (i) => Math.floor((i * spread) / 64)) }] });
  assert.equal(refusal(() => songFromMidi(rolled(30)), 'a roll of 65 notes within a 64th note'), TOO_MANY_TOGETHER);
  const slower = songFromMidi(rolled(64));
  assert.equal(slower.notes.length, 65);
  assert.ok(buildChart(slower).steps.every((step) => step.notes.length <= 64));
});

test('a file that is too long, or changes tempo or pedal too often, is refused', { timeout: 60000 }, () => {
  const one = [{ notes: [[0, BEAT, 60]] }];
  assert.equal(refusal(() => songFromMidi(parsedFile({ tracks: one, endTick: BEAT * 50001 })), 'length'), tooLong(50001));
  assert.equal(songFromMidi(parsedFile({ tracks: one, endTick: BEAT * 50000 })).endTick, BEAT * 50000);

  const tempoChanges = (count) => Array.from({ length: count }, (_, i) => ({ tick: i, bpm: 100 + (i % 2) }));
  assert.equal(songFromMidi(parsedFile({ tracks: one, tempo: tempoChanges(50000), endTick: 50000 })).tempo.length, 50000);
  assert.equal(
    refusal(() => songFromMidi(parsedFile({ tracks: one, tempo: tempoChanges(50001), endTick: 50001 })), 'tempo'),
    tooManyTempoChanges(50001),
  );

  const presses = (count, offset = 0) => Array.from({ length: count }, (_, i) => ({ down: 4 * i + offset, up: 4 * i + offset + 2 }));
  const pedalled = (spans, more = []) => {
    return parsedFile({ tracks: [{ notes: [[0, BEAT, 60]], pedal: spans }, { notes: [[0, BEAT, 40]], pedal: more }], endTick: 240000 });
  };
  assert.equal(songFromMidi(pedalled(presses(50000))).pedal.length, 50000);
  assert.equal(refusal(() => songFromMidi(pedalled(presses(50001))), 'pedal'), tooManyPedalPresses(50001));
  // The presses of the two tracks count as what they come to together: here they overlap in pairs.
  assert.equal(songFromMidi(pedalled(presses(30000), presses(30000, 1))).pedal.length, 30000);
  assert.equal(refusal(() => songFromMidi(pedalled(presses(30000), presses(30000, 2))), 'pedal of two tracks'), tooManyPedalPresses(60000));
});

test('markers that would make more than a thousand sections are not taken for sections', () => {
  const tracks = [{ notes: [[0, 2000 * BEAT, 60]] }];
  const markers = (count, first = 0) => Array.from({ length: count }, (_, i) => ({ tick: first + BEAT * i, text: `part ${i + 1}` }));
  const most = songFromMidi(parsedFile({ tracks, markers: markers(1000) }));
  assert.equal(most.sections.length, 1000);
  assert.deepEqual(most.sections[999], { label: 'Part 1000', tick: 999 * BEAT });
  const whole = [{ label: 'Song', tick: 0 }];
  assert.deepEqual(songFromMidi(parsedFile({ tracks, markers: markers(1001) })).sections, whole);
  assert.deepEqual(songFromMidi(parsedFile({ tracks, markers: markers(100000) })).sections, whole);
  // The intro that is put before the first marker counts too.
  assert.equal(songFromMidi(parsedFile({ tracks, markers: markers(999, 4 * BEAT) })).sections.length, 1000);
  assert.deepEqual(songFromMidi(parsedFile({ tracks, markers: markers(1000, 4 * BEAT) })).sections, whole);
  // Markers after the end of the song were never sections, and markers at one tick are one section.
  assert.equal(
    songFromMidi(parsedFile({ tracks, markers: [...markers(1000), ...markers(5000, 2001 * BEAT)], endTick: 2000 * BEAT })).sections.length,
    1000,
  );
  const repeated = markers(1000).flatMap(({ tick, text }) => [{ tick, text: 'draft' }, { tick, text }]);
  assert.deepEqual(songFromMidi(parsedFile({ tracks, markers: repeated })).sections, most.sections);
});

test('a long song without sections of its own has parts, and no more than a thousand of them', () => {
  // A key in every bar, and the bars are a beat long.
  const parts = (bars, markers = []) => {
    const notes = Array.from({ length: bars }, (_, bar) => [bar * BEAT, BEAT / 2, 60]);
    return songFromMidi(parsedFile({ tracks: [{ notes }], timeSignatures: [{ tick: 0, num: 1, den: 4 }], markers })).sections;
  };
  const eight = parts(8000);
  assert.equal(eight.length, 1000);
  assert.deepEqual(eight[999], { label: 'Bars 7993\u20138000', tick: 7992 * BEAT });
  const sixteen = parts(8001);
  assert.equal(sixteen.length, 500);
  assert.deepEqual(sixteen[499], { label: 'Bars 7985\u20138001', tick: 7984 * BEAT });
  assert.equal(parts(49000).length, 766, 'parts of 64 bars');
  const crowd = Array.from({ length: 8000 }, (_, i) => ({ tick: BEAT * i, text: `bar ${i + 1}` }));
  assert.deepEqual(parts(8000, crowd), eight, 'markers by the thousand are not in the way');
});

test('of the markers at one tick the last with a label is the section, however many there are', () => {
  const tracks = [{ notes: [[0, 8 * BEAT, 60]] }];
  const sections = (markers) => songFromMidi(parsedFile({ tracks, markers })).sections;
  assert.deepEqual(sections([{ tick: 0, text: 'verse' }, { tick: 0, text: 'CHORUS' }, { tick: BEAT, text: 'Bridge' }]), [
    { label: 'Chorus', tick: 0 },
    { label: 'Bridge', tick: BEAT },
  ]);
  // A marker without a label does not take the place of the one before it.
  assert.deepEqual(sections([{ tick: 0, text: 'verse' }, { tick: 0, text: '   ' }, { tick: 0, text: '' }]), [{ label: 'Verse', tick: 0 }]);
  assert.deepEqual(sections([{ tick: 0, text: '  ' }, { tick: 0, text: ' x ' }, { tick: 0, text: '\t' }]), [{ label: 'X', tick: 0 }]);
  const crowd = Array.from({ length: 200000 }, (_, i) => ({ tick: 4 * BEAT, text: `take ${i}` }));
  const start = cpuMs();
  assert.deepEqual(sections(crowd), [{ label: 'Intro', tick: 0 }, { label: 'Take 199999', tick: 4 * BEAT }]);
  assert.ok(cpuMs() - start < CPU_LIMIT_MS, 'two hundred thousand markers on one tick are gone through quickly');
});

test('a marker of any length gives a label of sixty characters at most, in title case when it is all in one case', () => {
  const tracks = [{ notes: [[0, 8 * BEAT, 60]] }];
  const label = (text) => songFromMidi(parsedFile({ tracks, markers: [{ tick: 0, text }] })).sections[0].label;
  const words = 'the quick brown fox jumps over the lazy dog and then sleeps for a long while ';
  assert.equal(label(words.repeat(3)), 'The Quick Brown Fox Jumps Over The Lazy Dog And Then Sleeps');
  assert.equal(label(words.toUpperCase().repeat(3)), 'The Quick Brown Fox Jumps Over The Lazy Dog And Then Sleeps');
  assert.equal(label(`${words}Mixed case stays `.repeat(3)), 'the quick brown fox jumps over the lazy dog and then sleeps');
  // Mixed case anywhere in the text is somebody's choice, even far beyond what is kept of it.
  assert.equal(label(`${words.repeat(40)}X`), 'the quick brown fox jumps over the lazy dog and then sleeps');
  assert.equal(label(`${'ab '.repeat(30)}Z`), 'ab '.repeat(20).trim());
  const start = cpuMs();
  const huge = label('la '.repeat(600000));
  assert.equal(huge, 'La '.repeat(20).trim());
  assert.ok(cpuMs() - start < CPU_LIMIT_MS, 'a marker of two megabytes is not gone through word by word');
});

test('decodeSong and encodeSong refuse a song beyond a ceiling, and say which', { timeout: 60000 }, () => {
  const invalid = (song, message, label) => {
    assert.equal(refusal(() => encodeSong(song), `${label}, encoding`), message);
  };
  const row = (count, at = (i) => i) => Array.from({ length: count }, (_, i) => at(i));
  const long = [[0, 60000, 60, 'R']];

  const notes = (count) => makeSong(row(count, (i) => [i, 1, 60 + (i % 2), 'R']));
  const mostNotes = notes(50000);
  assert.equal(decodeSong(encodeSong(mostNotes)).notes.length, 50000);
  invalid(notes(50001), 'Invalid song: it has 50001 notes, and the most this app handles is 50000.', 'notes');
  // A song file is refused for its notes before a single one of them is read.
  const file = encodeSong(mostNotes);
  file.notes.L = new Array(1e6).fill('not a note');
  assert.equal(
    refusal(() => decodeSong(file), 'a million rows'), 'Invalid song: it has 1050000 notes, and the most this app handles is 50000.',
  );

  const together = (count) => makeSong(row(count, (i) => [0, BEAT, 30 + (i % 70), i < 70 ? 'L' : 'R']));
  assert.equal(encodeSong(together(64)).notes.L.length, 64);
  invalid(
    together(65), 'Invalid song: more than 64 of its notes are struck together (at tick 0), and 64 is the most this app handles.',
    'together',
  );
  // Not at one tick, but within a 64th note of the first of them, from tick 960 on.
  const smear = makeSong([[0, BEAT, 60, 'R'], ...row(65, (i) => [960 + (i % 30), BEAT, 30 + i, 'L'])]);
  invalid(
    smear, 'Invalid song: more than 64 of its notes are struck together (at tick 960), and 64 is the most this app handles.', 'smear',
  );

  const sections = (count) => makeSong(long, { sections: row(count, (i) => ({ label: `Part ${i}`, tick: i })) });
  assert.equal(encodeSong(sections(1000)).sections.length, 1000);
  invalid(sections(1001), 'Invalid song: it has 1001 sections, and the most this app handles is 1000.', 'sections');

  const tempoChanges = (count) => makeSong(long, { tempo: row(count, (i) => ({ tick: i, bpm: 100 + (i % 2) })) });
  assert.equal(encodeSong(tempoChanges(50000)).tempo.length, 50000);
  invalid(tempoChanges(50001), 'Invalid song: it has 50001 changes of tempo, and the most this app handles is 50000.', 'tempo');

  const presses = (count) => makeSong([[0, 120000, 60, 'R']], { pedal: row(count, (i) => ({ down: 2 * i, up: 2 * i + 1 })) });
  assert.equal(encodeSong(presses(50000)).pedal.length, 50000);
  invalid(presses(50001), 'Invalid song: it has 50001 pedal spans, and the most this app handles is 50000.', 'pedal');

  const syllables = (count) => makeSong(long, { lyrics: row(count, (i) => ({ tick: i, text: 'la', joins: false, line: false })) });
  assert.equal(encodeSong(syllables(20000)).lyrics.length, 20000);
  invalid(syllables(20001), 'Invalid song: it has 20001 syllables, and the most this app handles is 20000.', 'lyrics');

  const beats = (count) => makeSong([[0, BEAT * count, 60, 'R']]);
  assert.equal(encodeSong(beats(50000)).endTick, BEAT * 50000);
  invalid(beats(50001), 'Invalid song: it is 50001 beats long, and the longest song this app handles is 50000 beats.', 'beats');
  // Every time signature starts a bar, so there are no more of them than beats.
  const signatures = makeSong([[0, 60000, 60, 'R']], { timeSignatures: row(60000, (i) => ({ tick: i, num: 4, den: 4 })) });
  invalid(signatures, 'Invalid song: it is 60000 beats long, and the longest song this app handles is 50000 beats.', 'time signatures');

  // What a file says is refused the same way when it is read back.
  const tooMany = encodeSong(mostNotes);
  tooMany.notes.R.push([50000, 1, 60, 80]);
  tooMany.endTick = 50001;
  assert.equal(refusal(() => decodeSong(tooMany), 'decoding'), 'Invalid song: it has 50001 notes, and the most this app handles is 50000.');
  const crowded = encodeSong(together(64));
  crowded.notes.R.push([1, BEAT - 1, 107, 80]);
  assert.match(refusal(() => decodeSong(crowded), 'decoding a crowd'), /more than 64 of its notes are struck together \(at tick 0\)/);
});

// ------------------------------------------------------------- hostile files

// Two megabytes of each thing a MIDI file can hold a great deal of. `outcome` is the song's size
// for a file that converts and the start of the message for one that is refused.
const KEYS = Array.from({ length: 88 }, (_, i) => 21 + i);
const PEDAL_DOWN = [0, 0xb0, 64, 127];
const STRIKE = [0, 0x90, 60, 80];
const HOSTILE = {
  // The kind of file that took many seconds and more than a gigabyte: every key of the piano
  // struck over and over with the pedal down from the first note on, each strike just far enough
  // from the one before (two ticks, where a 64th note is one and a half) to be a step of its own
  // with 87 keys still ringing.
  'every key in turn with the pedal down': {
    bytes: () => flood(24, PEDAL_DOWN, KEYS.flatMap((midi) => [2, 0x90, midi, 80])),
    refused: /^This MIDI file has 5\d{5} notes, and the most this app handles is 50000\./,
  },
  'every key on every channel at one moment': {
    bytes: () =>
      flood(
        480, [], [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15].flatMap((ch) => KEYS.flatMap((midi) => [0, 0x90 | ch, midi, 80])),
      ),
    refused: /^This MIDI file has more than 64 notes struck at the same moment/,
  },
  // Not two megabytes, but as many notes as a song may have, all within one 64th note at the finest
  // resolution a file can have: they may not be divided between the hands by trying every way.
  'a song\'s worth of notes within one 64th note': {
    bytes: () =>
      midiFile(32767, [
        Array.from({ length: 1900 }, () => KEYS.slice(0, 26).flatMap((midi, i) => [i === 0 ? 1 : 0, 0x90, midi, 80])).flat(),
      ]),
    refused: /^This MIDI file has more than 64 notes struck at the same moment/,
    small: true,
  },
  'one key struck over and over': {
    bytes: () => flood(480, [], [1, 0x90, 60, 80]),
    refused: /^This MIDI file has 5\d{5} notes/,
  },
  'a marker on every tick': {
    bytes: () => flood(480, STRIKE, [1, 0xff, 0x06, 1, 0x41]),
    converted: { notes: 1, sections: ['Song'] },
  },
  'markers by the hundred thousand on one tick': {
    bytes: () =>
      flood(480, STRIKE, Array.from({ length: 676 }, (_, i) => [0, 0xff, 0x06, 2, 0x61 + Math.floor(i / 26), 0x61 + (i % 26)]).flat()),
    converted: { notes: 1, sections: ['Zz'] },
  },
  'one marker as long as the file': {
    bytes: () => {
      const text = new Uint8Array(TWO_MEGABYTES - 64).fill(0x61);
      return midiFile(480, [[...STRIKE, 0, 0xff, 0x06, ...varLen(text.length), ...text, 0x83, 0x60, 0x80, 60, 0]]);
    },
    converted: { notes: 1, sections: ['A'.padEnd(60, 'a')] },
  },
  // Words are never a reason to refuse a file: one with more than a song may have is a song without any.
  'a syllable on every tick': {
    bytes: () => flood(480, STRIKE, [1, 0xff, 0x05, 1, 0x61]),
    converted: { notes: 1, sections: ['Song'] },
  },
  'lyric events of no length by the hundred thousand': {
    bytes: () => flood(480, STRIKE, [0, 0xff, 0x05, 0]),
    converted: { notes: 1, sections: ['Song'] },
  },
  'one syllable as long as the file': {
    bytes: () => {
      const text = new Uint8Array(TWO_MEGABYTES - 64).fill(0x61);
      return midiFile(480, [[...STRIKE, 0, 0xff, 0x05, ...varLen(text.length), ...text, 0x83, 0x60, 0x80, 60, 0]]);
    },
    converted: { notes: 1, sections: ['Song'] },
  },
  'a change of tempo on every tick': {
    bytes: () => flood(480, STRIKE, [1, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 1, 0xff, 0x51, 3, 0x07, 0xa1, 0x21]),
    refused: /^This MIDI file changes tempo \d{6} times, and the most this app handles is 50000\./,
  },
  'the pedal down and up on every tick': {
    bytes: () => flood(480, STRIKE, [1, 0xb0, 64, 127, 1, 0xb0, 64, 0]),
    refused: /^This MIDI file presses the pedal \d{6} times, and the most this app handles is 50000\./,
  },
  'a time signature on every tick': {
    bytes: () => flood(480, STRIKE, [1, 0xff, 0x58, 4, 4, 2, 24, 8, 1, 0xff, 0x58, 4, 3, 2, 24, 8]),
    refused: /^This MIDI file is \d{6} beats long, and the longest this app handles is 50000 beats\./,
  },
  'a note that goes on for ever': {
    bytes: () => flood(480, STRIKE, [0xff, 0xff, 0xff, 0x7f, 0xb0, 1, 0]),
    refused: /^This MIDI file is \d+ beats long, and the longest this app handles is 50000 beats\./,
  },
  'a tempo no metronome has': {
    bytes: () => flood(480, [...STRIKE, 0, 0xff, 0x51, 3, 0, 0xc3, 0x50], [1, 0xb0, 1, 0]),
    refused: /^This MIDI file has a tempo of 1200 BPM, and this app handles 1 to 1000 BPM\./,
  },
  'as many tracks as a file can have, a note in each': {
    bytes: () => midiFile(480, Array.from({ length: 65535 }, (_, i) => [i % 128, 0x90, 21 + (i % 88), 80, 60, 0x80, 21 + (i % 88), 0])),
    refused: /^This MIDI file has 65535 notes/,
  },
};

test('two megabytes of whatever a file can hold are refused or converted, and quickly', { timeout: 240000 }, () => {
  for (const [name, { bytes: make, refused, converted, small = false }] of Object.entries(HOSTILE)) {
    const bytes = make();
    assert.ok(bytes.length <= TWO_MEGABYTES && (small || bytes.length > 1 << 20), `${name}: ${bytes.length} bytes`);
    const start = cpuMs();
    if (refused) {
      const message = refusal(() => convert(bytes), name);
      assert.match(message, refused, name);
      // Said of the file, so that the page passes it on: of a song it would keep the words to itself.
      assert.match(message, /^This MIDI file .+\. Try .+\.$/, name);
    } else {
      const { song, chart } = convert(bytes);
      assert.equal(song.notes.length, converted.notes, name);
      assert.deepEqual(song.sections.map((section) => section.label), converted.sections, name);
      assert.deepEqual([song.lyrics, chart.lyrics], [[], []], name);
      assert.equal(chart.steps.length, converted.notes, name);
    }
    const took = cpuMs() - start;
    assert.ok(took < CPU_LIMIT_MS, `${name}: took ${took.toFixed(0)} ms of processor time`);
  }
});

// Everything a song may have as much of as it may, in one file of two megabytes: 50000 notes
// that are never let go, over 47900 beats, the pedal pressed 50000 times, 50000 changes of
// tempo, a time signature in every bar, a thousand sections whose names collide, 20000 syllables,
// and markers by the hundred thousand on one tick for what is left of the file.
function everythingAtItsCeiling() {
  const right = [];
  const left = [];
  for (let i = 0; i < 25000; i++) {
    // Ticks 46 i to 46 i + 45: a note in each hand, and the pedal down and up twice.
    right.push(0, 0x90, 60 + ((i * 9) % 49), 80, 1, 0xb0, 64, 127, 22, 0xb0, 64, 0, 1, 0xb0, 64, 127, 22, 0xb0, 64, 0);
    left.push(i === 0 ? 23 : 46, 0x90, 21 + ((i * 5) % 39), 70);
  }
  const length = 25000 * 46;
  const conductor = [];
  for (let i = 0; i < 50000; i++) conductor.push(i === 0 ? 0 : 23, 0xff, 0x51, 3, 0x07, 0xa1, 0x20 + (i % 2));
  const bars = [];
  for (let tick = 0, i = 0; tick < length; i++) {
    const beats = i % 2 ? 3 : 4;
    bars.push(i === 0 ? 0 : (i % 2 ? 4 : 3) * 24, 0xff, 0x58, 4, beats, 2, 24, 8);
    tick += beats * 24;
  }
  const labels = ['A', 'A 2', 'A', 'A (2)', 'B 1', 'B', 'B', 'Chorus'];
  const markers = [];
  for (let i = 0; i < 1000; i++) {
    const text = ascii(labels[i % labels.length]);
    markers.push(...varLen(i === 0 ? 0 : 1150), 0xff, 0x06, text.length, ...text);
  }
  const words = [];
  for (let i = 0; i < 20000; i++) words.push(i === 0 ? 0 : 57, 0xff, 0x05, 3, 0x6c, 0x61, i % 3 ? 0x73 : 0x20);
  const used = 14 + [right, left, conductor, bars, words, markers].reduce((sum, body) => sum + 8 + body.length + END_OF_TRACK.length, 0);
  for (let i = 0; used + 7 * (i + 1) <= TWO_MEGABYTES; i++) {
    markers.push(0, 0xff, 0x06, 3, 0x61 + (i % 26), 0x61 + (Math.floor(i / 26) % 26), 0x61 + (Math.floor(i / 676) % 26));
  }
  return midiFile(24, [right, left, conductor, bars, words, markers]);
}

test('a file with everything at its ceiling converts, and quickly', { timeout: 120000 }, () => {
  const bytes = everythingAtItsCeiling();
  assert.ok(bytes.length <= TWO_MEGABYTES && bytes.length > TWO_MEGABYTES - 16, `${bytes.length} bytes`);
  const start = cpuMs();
  const { song, chart } = convert(bytes);
  const took = cpuMs() - start;
  assert.equal(song.notes.length, 50000);
  assert.equal(song.tempo.length, 50000);
  assert.equal(song.pedal.length, 50000);
  assert.equal(song.sections.length, 1000);
  assert.deepEqual([song.lyrics.length, chart.lyrics.length], [20000, 20000]);
  assert.ok(song.timeSignatures.length > 13000, `${song.timeSignatures.length} time signatures`);
  assert.ok(song.endTick > 47000 * 24 && song.endTick <= 50000 * 24, `${song.endTick} ticks`);
  assert.equal(chart.steps.length, 50000);
  assert.equal(new Set(chart.sections.map((section) => section.name)).size, chart.sections.length);
  assert.equal(chart.sections.length, 1000);
  // Keys that are never let go ring until they are struck again: most of what each hand plays is held at every step.
  const held = chart.steps.reduce((sum, step) => sum + step.held.length, 0);
  assert.ok(held > 50000 * 80, `${held} held keys`);
  assert.ok(took < CPU_LIMIT_MS, `took ${took.toFixed(0)} ms of processor time`);
  // One hand at a time, the other hand's keys are named around every step, and never by the hundred.
  for (const hands of ['right', 'left']) {
    const one = buildChart(song, { hands });
    assert.equal(one.steps.length, 25000, hands);
    assert.ok(one.steps.every((step) => step.also.length >= 1 && step.also.length <= 4), hands);
  }
  const again = decodeSong(JSON.parse(JSON.stringify(encodeSong(song))));
  assert.deepEqual(again, song);
});

// A process of its own that may not use more than `megabytes` for what it keeps (Node stops with
// an error when its heap would grow beyond that), converting one file the way the page does.
function convertedInAProcessOfItsOwn(bytes, megabytes) {
  const folder = mkdtempSync(join(tmpdir(), 'piano-import-'));
  try {
    const file = join(folder, 'crafted.mid');
    writeFileSync(file, bytes);
    const script = `
      import { readFileSync } from 'node:fs';
      const { parseMidi } = await import(${JSON.stringify(new URL('../midifile.js', import.meta.url).href)});
      const { songFromMidi } = await import(${JSON.stringify(new URL('../song.js', import.meta.url).href)});
      const { buildChart } = await import(${JSON.stringify(new URL('../chart.js', import.meta.url).href)});
      const bytes = new Uint8Array(readFileSync(${JSON.stringify(file)}));
      const out = {};
      try {
        const song = songFromMidi(parseMidi(bytes), { title: 'Loaded' });
        const chart = buildChart(song);
        out.steps = chart.steps.length;
      } catch (error) {
        out.refused = error.constructor === Error ? error.message : 'not a plain Error';
      }
      const { user, system } = process.cpuUsage();
      out.cpuMs = (user + system) / 1000;
      out.maxRssMegabytes = process.resourceUsage().maxRSS / 1024;
      console.log(JSON.stringify(out));
    `;
    const run = spawnSync(process.execPath, [`--max-old-space-size=${megabytes}`, '--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 120000,
      killSignal: 'SIGKILL',
    });
    assert.equal(
      run.status, 0, `the process ended with status ${run.status} and signal ${run.signal}: ${String(run.stderr).slice(0, 300)}`,
    );
    return JSON.parse(run.stdout);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test('the worst files stay within the memory a page can spare', { timeout: 240000 }, () => {
  // Measured: 160 to 210 megabytes for the process as a whole, of which Node itself has 45 before
  // it is given anything to do. The heap alone is held to 200 megabytes here, and the process to a
  // figure that leaves room for another machine's ways with memory.
  const flooded = convertedInAProcessOfItsOwn(HOSTILE['every key in turn with the pedal down'].bytes(), 200);
  assert.match(String(flooded.refused), /^This MIDI file has 5\d{5} notes/);
  assert.ok(flooded.maxRssMegabytes < 400, `${Math.round(flooded.maxRssMegabytes)} megabytes for a file that is refused`);
  assert.ok(flooded.cpuMs < CPU_LIMIT_MS, `${Math.round(flooded.cpuMs)} ms of processor time for a file that is refused`);

  const sung = convertedInAProcessOfItsOwn(HOSTILE['a syllable on every tick'].bytes(), 200);
  assert.equal(sung.steps, 1);
  assert.ok(sung.maxRssMegabytes < 400, `${Math.round(sung.maxRssMegabytes)} megabytes for a file full of words`);
  assert.ok(sung.cpuMs < CPU_LIMIT_MS, `${Math.round(sung.cpuMs)} ms of processor time for a file full of words`);

  const full = convertedInAProcessOfItsOwn(everythingAtItsCeiling(), 200);
  assert.equal(full.steps, 50000);
  assert.ok(full.maxRssMegabytes < 400, `${Math.round(full.maxRssMegabytes)} megabytes for a file at every ceiling`);
  assert.ok(full.cpuMs < CPU_LIMIT_MS, `${Math.round(full.cpuMs)} ms of processor time for a file at every ceiling`);
});

// A small seeded generator, so that a failing random case can be run again.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('files of events thrown together at random are refused or converted, and nothing else', { timeout: 240000 }, () => {
  const random = rng(4711);
  const whole = (below) => Math.floor(random() * below);
  const pick = (list) => list[whole(list.length)];
  const start = cpuMs();
  let convertedFiles = 0;
  let sungFiles = 0;
  for (let round = 0; round < 40; round++) {
    const ppq = pick([24, 96, 480, 960]);
    // Mostly small steps in time, now and then none at all, a long one or an enormous one.
    const step = () => pick([0, 0, 1, 1, 2, ppq / 8, ppq / 4, ppq, 4 * ppq, round % 7 === 0 ? 1e6 : ppq]);
    // In every third file each note is sung to.
    const syllableTo = (key) => (round % 3 === 0 ? [0, 0xff, 0x05, 2, 0x61 + (key % 26), key % 4 ? 0x20 : 0x2d] : []);
    const tracks = Array.from({ length: pick([1, 1, 2, 2, 3, 12]) }, () => {
      const body = [];
      const count = pick([10, 200, 3000, 12000]);
      for (let i = 0; i < count; i++) {
        const kind = random();
        const channel = pick([0, 0, 0, 1, 9]);
        const key = pick([whole(128), 21 + whole(88), 60 + whole(12)]);
        const delta = varLen(step());
        if (kind < 0.5) body.push(...delta, 0x90 | channel, key, 1 + whole(127), ...syllableTo(key));
        else if (kind < 0.75) body.push(...delta, 0x80 | channel, key, 0);
        else if (kind < 0.85) body.push(...delta, 0xb0 | channel, 64, pick([0, 127, 63, 64]));
        else if (kind < 0.9) {
          body.push(...delta, 0xff, 0x51, 3, ...u32(round % 9 === 0 ? whole(1 << 24) : pick([250000, 500000, 600000, 1500000])).slice(1));
        } else if (kind < 0.94) body.push(...delta, 0xff, 0x58, 4, pick([0, 1, 3, 4, 7, 255]), pick([0, 1, 2, 3, 6, 7]), 24, 8);
        else if (kind < 0.96) body.push(...delta, 0xff, 0x59, 2, pick([0, 1, 5, 0xfb, 9]), pick([0, 1]));
        else body.push(...delta, 0xff, 0x06, 2, 0x41 + whole(3), pick([0x20, 0x31, 0x61]));
      }
      return body;
    });
    const bytes = midiFile(ppq, tracks);
    let result = null;
    try {
      result = convert(bytes);
    } catch (error) {
      assert.equal(
        error.constructor, Error, `round ${round}: a plain Error, not ${error.constructor.name}: ${String(error.message).slice(0, 200)}`,
      );
      assert.ok(error.message.length <= 200, `round ${round}: a message of ${error.message.length} characters`);
      // Whatever is wrong is wrong with the file, and is said of the file: the page keeps what is
      // said of a song ('Invalid song') to itself, and its visitor would not learn what to do.
      assert.ok(!error.message.startsWith('Invalid song'), `round ${round}: refused in the words for a song: ${error.message}`);
      continue;
    }
    convertedFiles++;
    const { song, chart } = result;
    assert.ok(song.notes.length >= 1 && song.notes.length <= SONG_LIMITS.notes, `round ${round}: ${song.notes.length} notes`);
    assert.ok(
      chart.steps.every((entry) => entry.notes.length >= 1 && entry.notes.length <= SONG_LIMITS.struckTogether), `round ${round}: steps`,
    );
    assert.equal(chart.steps.reduce((sum, entry) => sum + entry.notes.length, 0) <= song.notes.length, true, `round ${round}: keys`);
    assert.equal(chart.lyrics.length, song.lyrics.length, `round ${round}: syllables`);
    if (song.lyrics.length > 0) sungFiles++;
    // What was made is a song by the app's own rules: it can be stored and read back.
    assert.deepEqual(decodeSong(JSON.parse(JSON.stringify(encodeSong(song)))), song, `round ${round}: round trip`);
    for (const hands of ['right', 'left']) {
      const one = buildChart(song, { hands });
      assert.equal(one.steps.length + one.context.length > 0, true, `round ${round}: ${hands}`);
    }
  }
  assert.ok(convertedFiles >= 15, `${convertedFiles} of 40 files made a song`);
  assert.ok(sungFiles >= 5, `${sungFiles} of ${convertedFiles} songs had words`);
  const took = cpuMs() - start;
  assert.ok(took < 12 * CPU_LIMIT_MS, `took ${took.toFixed(0)} ms of processor time`);
});

// ------------------------------------------------------------- a real piece

// An hour of piano music at 120 BPM in 4/4: 1800 bars and 40000 notes, the hands on a track each.
// The left hand plays a broken chord in eighth notes (with the bass doubled an octave lower in
// the first 400 bars), the right hand the chord on the first and third beat under a line of
// eighth notes; the pedal is changed in every bar, and there is a section every hundred bars.
const HARMONY = [
  { symbol: 'C', root: 48, third: 4 },
  { symbol: 'Am', root: 45, third: 3 },
  { symbol: 'F', root: 41, third: 4 },
  { symbol: 'G', root: 43, third: 4 },
];
function anHourOfPiano() {
  const BAR = 4 * BEAT;
  const EIGHTH = BEAT / 2;
  const right = [trackName('Right')];
  const left = [trackName('Left')];
  const conductor = [tempo(0, 120), timeSignature(0, 4, 4), keySignature(0, 0)];
  for (let bar = 0; bar < 1800; bar++) {
    const start = bar * BAR;
    const { root, third } = HARMONY[bar % HARMONY.length];
    if (bar % 100 === 0) conductor.push(marker(start, (bar / 100) % 2 === 0 ? 'VERSE' : 'CHORUS'));
    [0, 7, third, 7, 0, 7, third, 7].forEach((interval, i) =>
      left.push(...note(start + i * EIGHTH, EIGHTH, root + interval, i % 4 ? 62 : 68)),
    );
    if (bar < 400) left.push(...note(start, 2 * BEAT, root - 12, 70));
    left.push(pedal(start + 20, true), pedal(start + BAR - 20, false));
    for (const beat of [0, 2]) {
      for (const interval of [0, third, 7]) right.push(...note(start + beat * BEAT, 2 * BEAT, root + 24 + interval, 66));
    }
    [third, 7, 12, 7, third, 7, 12, 7].forEach((interval, i) =>
      right.push(...note(start + i * EIGHTH, EIGHTH, root + 36 + interval, 76 + 4 * (i % 2))),
    );
  }
  return midiFile(BEAT, [track(conductor), track(right), track(left)]);
}

test('the longest song that has fingers opens about as quickly as the largest file, which has none', { timeout: 120000 }, () => {
  // The least of three: what else the machine does only ever adds to it.
  const least = (open) => Math.min(...[1, 2, 3].map(() => {
    const start = cpuMs();
    open();
    return cpuMs() - start;
  }));
  const largest = everythingAtItsCeiling();
  const { song } = convert(anHourOfPiano());
  const half = { ...song, notes: song.notes.slice(0, 20000) };
  assert.deepEqual([convert(largest).chart.fingered, buildChart(half).fingered], [false, true]);
  // Measured: 0.6 to 0.8 of it. With fingers the largest would take three times as long as it does.
  const [most, took] = [least(() => convert(largest)), least(() => buildChart(half))];
  assert.ok(took < 1.5 * most, `${took.toFixed(0)} ms of processor time, and ${most.toFixed(0)} ms for the largest`);
});

test('an hour of piano music loads and charts as it is written, and quickly', { timeout: 120000 }, () => {
  const BAR = 4 * BEAT;
  const bytes = anHourOfPiano();
  const start = cpuMs();
  const { song, chart } = convert(bytes, { title: 'An Hour at the Piano' });
  const took = cpuMs() - start;
  // Measured: a third of a second.
  assert.ok(took < CPU_LIMIT_MS, `took ${took.toFixed(0)} ms of processor time`);

  assert.equal(song.notes.length, 40000);
  assert.equal(song.notes.filter((entry) => entry.hand === 'R').length, 1800 * 14);
  assert.equal(song.notes.filter((entry) => entry.hand === 'L').length, 1800 * 8 + 400);
  assert.ok(song.notes.every((entry) => (entry.hand === 'R') === entry.midi >= 65));
  assert.equal(song.endTick, 1800 * BAR);
  assert.deepEqual(song.key, { tonic: 'C', mode: 'major', accidentals: 0 });
  assert.equal(song.pedal.length, 1800);
  assert.deepEqual(song.pedal[1799], { down: 1799 * BAR + 20, up: 1800 * BAR - 20 });
  assert.deepEqual(song.sections.map((section) => section.label), Array.from({ length: 18 }, (_, i) => (i % 2 ? 'Chorus' : 'Verse')));
  // The harmony changes with every bar, and every bar is named for what is played in it.
  assert.equal(song.chords.length, 1800);
  assert.ok(song.chords.every(({ tick, symbol }, bar) => tick === bar * BAR && symbol === HARMONY[bar % 4].symbol));

  // Both hands strike on every eighth note, so there are eight steps to the bar.
  assert.equal(chart.steps.length, 8 * 1800);
  assert.ok(
    chart.steps.every((step, i) => step.tick === i * (BEAT / 2) && step.bar === 1 + Math.floor(i / 8) && step.beat === 1 + (i % 8) / 2),
  );
  assert.equal(chart.steps.reduce((sum, step) => sum + step.notes.length, 0), 40000);
  assert.equal(chart.bars.length, 1800);
  assert.ok(Math.abs(chart.duration - 3600) < 1e-6, `${chart.duration} seconds`);
  assert.ok(Math.abs(chart.steps[14399].time - (3600 - 0.25)) < 1e-6);
  assert.deepEqual(chart.sections.map((section) => section.name).slice(0, 4), ['Verse 1', 'Chorus 1', 'Verse 2', 'Chorus 2']);
  assert.deepEqual(
    chart.sections.map((section) => [section.firstStep, section.lastStep, section.firstBar, section.lastBar])[17],
    [13600, 14399, 1701, 1800],
  );
  assert.ok(chart.steps.every((step) => step.chord === HARMONY[(step.bar - 1) % 4].symbol));
  // The first step of a bar is struck as the pedal has just come up: nothing rings on. By the last
  // eighth note the pedal holds everything the bar has had: in bar 1, the chord of C in both hands.
  assert.deepEqual(chart.steps[8].held, []);
  assert.deepEqual(chart.steps[7].held, [36, 48, 52, 72, 76, 79, 88, 96]);
  assert.deepEqual(chart.steps[7].notes.map((entry) => entry.midi), [55, 91]);
  assert.equal(chart.stepAt(1800), 7200);

  // One hand at a time: the same eight steps to the bar, with the other hand's keys around each.
  const rightHand = buildChart(song, { hands: 'right' });
  const leftHand = buildChart(song, { hands: 'left' });
  assert.equal(rightHand.steps.length, 8 * 1800);
  assert.equal(leftHand.steps.length, 8 * 1800);
  assert.equal(rightHand.context.length, 1800 * 8 + 400);
  assert.equal(leftHand.context.length, 1800 * 14);
  assert.deepEqual(rightHand.steps[9].also, [33, 45, 52]);
  assert.deepEqual(leftHand.steps[9].also, [69, 72, 76, 84, 88]);
  assert.ok(rightHand.steps.every((step) => step.also.length >= 2 && step.also.length <= 5));
  // And a tone lower, as a singer might ask for it.
  const lower = buildChart(song, { transpose: -2 });
  assert.equal(lower.steps.length, 8 * 1800);
  assert.equal(lower.steps[0].chord, 'Bb');

  const stored = JSON.stringify(encodeSong(song));
  assert.ok(stored.length < 1 << 20, `${stored.length} characters as a song file`);
  assert.deepEqual(decodeSong(JSON.parse(stored)), song);
});
