// Unit tests for the MIDI file parser, fed hand-built bytes. Run with: node --test piano/tests/midifile.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMidi } from '../midifile.js';

// ------------------------------------------------------------- helpers

// Seeded random numbers in [0, 1), so every run sees the same cases.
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

// Building blocks of a MIDI file, as arrays of byte values.
const u16 = (value) => [(value >> 8) & 0xff, value & 0xff];
const u32 = (value) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const ascii = (text) => [...text].map((char) => char.charCodeAt(0));
const utf8 = (text) => [...new TextEncoder().encode(text)];
function varLen(value) {
  const bytes = [value & 0x7f];
  for (let rest = value >>> 7; rest > 0; rest >>>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
}
const chunk = (tag, body) => [...ascii(tag), ...u32(body.length), ...body];
const header = (format, trackCount, division) => chunk('MThd', [...u16(format), ...u16(trackCount), ...u16(division)]);
// A track from events written as [delta ticks, ...event bytes].
const track = (...events) => chunk('MTrk', events.flatMap(([delta, ...bytes]) => [...varLen(delta), ...bytes]));
const file = (format, division, ...tracks) => Uint8Array.from([...header(format, tracks.length, division), ...tracks.flat()]);

const on = (channel, key, velocity = 100) => [0x90 | channel, key, velocity];
const off = (channel, key, velocity = 64) => [0x80 | channel, key, velocity];
const control = (channel, controller, value) => [0xb0 | channel, controller, value];
const meta = (type, body = []) => [0xff, type, ...varLen(body.length), ...body];
const END = meta(0x2f);
const tempo = (microseconds) => meta(0x51, [(microseconds >> 16) & 0xff, (microseconds >> 8) & 0xff, microseconds & 0xff]);
const timeSignature = (num, power) => meta(0x58, [num, power, 24, 8]);
const keySignature = (accidentals, minor) => meta(0x59, [accidentals & 0xff, minor ? 1 : 0]);
const text = (type, string) => meta(type, utf8(string));

// One track at 480 ticks per quarter note, parsed; returns that track.
const oneTrack = (...events) => parseMidi(file(1, 480, track(...events))).tracks[0];
const brief = (notes) => notes.map(({ tick, dur, midi }) => [tick, dur, midi]);

function throwsError(bytes, pattern, label) {
  assert.throws(
    () => parseMidi(bytes),
    (error) => {
      assert.equal(error.constructor, Error, `${label}: a plain Error, not ${error.constructor.name}: ${error.message}`);
      assert.match(error.message, pattern, label);
      return true;
    },
    label,
  );
}

// Everything the parser promises about a result, whatever the file.
function checkParsed(parsed, label) {
  assert.ok(parsed.format === 0 || parsed.format === 1, `${label}: format`);
  assert.ok(Number.isInteger(parsed.ppq) && parsed.ppq >= 1 && parsed.ppq <= 0x7fff, `${label}: ppq`);
  assert.ok(Number.isInteger(parsed.endTick) && parsed.endTick >= 0, `${label}: endTick`);
  parsed.tracks.forEach((trackResult, index) => {
    assert.equal(trackResult.index, index, `${label}: track index`);
    assert.equal(typeof trackResult.name, 'string', `${label}: track name`);
    assert.equal(typeof trackResult.isPercussion, 'boolean', `${label}: isPercussion`);
    let previous = null;
    for (const note of trackResult.notes) {
      assert.ok(Number.isInteger(note.tick) && note.tick >= 0, `${label}: note tick`);
      assert.ok(Number.isInteger(note.dur) && note.dur >= 1, `${label}: note length`);
      assert.ok(Number.isInteger(note.midi) && note.midi >= 0 && note.midi <= 127, `${label}: note pitch`);
      assert.ok(Number.isInteger(note.vel) && note.vel >= 1 && note.vel <= 127, `${label}: note velocity`);
      assert.ok(Number.isInteger(note.channel) && note.channel >= 0 && note.channel <= 15, `${label}: note channel`);
      assert.ok(trackResult.channels.includes(note.channel), `${label}: channel listed`);
      assert.ok(note.tick + note.dur <= parsed.endTick, `${label}: note ends by the end`);
      if (previous) {
        assert.ok(previous.tick < note.tick || (previous.tick === note.tick && previous.midi <= note.midi), `${label}: notes sorted`);
      }
      previous = note;
    }
    let lastUp = -1;
    for (const span of trackResult.pedal) {
      assert.ok(Number.isInteger(span.down) && Number.isInteger(span.up) && span.down < span.up, `${label}: pedal span`);
      assert.ok(span.down >= lastUp, `${label}: pedal spans sorted and apart`);
      lastUp = span.up;
    }
    for (const [name, list] of [['lyrics', trackResult.lyrics], ['texts', trackResult.texts]]) {
      list.forEach(({ tick, bytes }, i) => {
        assert.ok(Number.isInteger(tick) && tick >= 0 && (i === 0 || tick >= list[i - 1].tick), `${label}: ${name} in order`);
        assert.ok(typeof bytes === 'string' && /^[\0-\xff]+$/.test(bytes), `${label}: ${name} are bytes, and at least one`);
      });
    }
  });
  for (const [name, list] of [['tempo', parsed.tempo], ['timeSignatures', parsed.timeSignatures]]) {
    assert.ok(list.length >= 1 && list[0].tick === 0, `${label}: ${name} starts at tick 0`);
    list.forEach((entry, i) => assert.ok(i === 0 || entry.tick > list[i - 1].tick, `${label}: ${name} rises`));
  }
  for (const { bpm } of parsed.tempo) assert.ok(Number.isFinite(bpm) && bpm > 0, `${label}: bpm`);
  for (const { num, den } of parsed.timeSignatures) {
    assert.ok(Number.isInteger(num) && num >= 1 && [1, 2, 4, 8, 16, 32, 64].includes(den), `${label}: time signature`);
  }
  for (const { accidentals, minor } of parsed.keySignatures) {
    assert.ok(
      Number.isInteger(accidentals) && accidentals >= -7 && accidentals <= 7 && typeof minor === 'boolean', `${label}: key signature`,
    );
  }
  for (const marker of parsed.markers) {
    assert.ok(Number.isInteger(marker.tick) && typeof marker.text === 'string' && marker.text, `${label}: marker`);
  }
}

// ---------------------------------------------------------- the basics

test('reads a small two-track file in full', () => {
  const bytes = file(
    1, 480,
    track(
      [0, ...text(0x03, 'Conductor')], [0, ...tempo(517241)], [0, ...timeSignature(4, 2)], [0, ...keySignature(-5, false)], [1920, ...END],
    ),
    track(
      [0, ...text(0x03, 'Piano')], [0, ...on(0, 60, 96)], [0, ...on(0, 64, 80)], [480, ...off(0, 60)], [0, ...off(0, 64)], [1440, ...END],
    ),
  );
  assert.deepEqual(parseMidi(bytes), {
    format: 1,
    ppq: 480,
    tracks: [
      { index: 0, name: 'Conductor', channels: [], isPercussion: false, notes: [], pedal: [], lyrics: [], texts: [] },
      {
        index: 1,
        name: 'Piano',
        channels: [0],
        isPercussion: false,
        notes: [
          { tick: 0, dur: 480, midi: 60, vel: 96, channel: 0 },
          { tick: 0, dur: 480, midi: 64, vel: 80, channel: 0 },
        ],
        pedal: [],
        lyrics: [],
        texts: [],
      },
    ],
    tempo: [{ tick: 0, bpm: 116 }],
    timeSignatures: [{ tick: 0, num: 4, den: 4 }],
    keySignatures: [{ tick: 0, accidentals: -5, minor: false }],
    markers: [],
    endTick: 1920,
  });
});

test('takes the bytes as an ArrayBuffer, a Uint8Array, a Buffer or a view into a larger buffer', () => {
  const bytes = file(1, 96, track([0, ...on(0, 60)], [96, ...off(0, 60)], [0, ...END]));
  const expected = parseMidi(bytes);
  assert.equal(expected.tracks[0].notes.length, 1);
  assert.deepEqual(parseMidi(bytes.buffer.slice(0)), expected);
  assert.deepEqual(parseMidi(Buffer.from(bytes)), expected);
  const padded = new Uint8Array(bytes.length + 20).fill(0xff);
  padded.set(bytes, 7);
  assert.deepEqual(parseMidi(padded.subarray(7, 7 + bytes.length)), expected);
  assert.deepEqual(parseMidi(new DataView(padded.buffer, 7, bytes.length)), expected);
});

test('a MIDI file in a RIFF file (.rmi) is read like the file itself', () => {
  const inside = [...file(1, 96, track([0, ...on(0, 60)], [96, ...off(0, 60)], [0, ...END]))];
  const plain = parseMidi(Uint8Array.from(inside));
  // Such a file writes its lengths with the lowest byte first, and a chunk of an odd length has a byte more behind it.
  const part = (tag, body) => [...ascii(tag), ...u32(body.length).reverse(), ...body, ...(body.length % 2 ? [0] : [])];
  const wrapped = (...parts) => Uint8Array.from(part('RIFF', [...ascii('RMID'), ...parts.flat()]));
  const about = part('LIST', [...ascii('INFO'), ...part('INAM', ascii('A name'))]);
  assert.deepEqual(parseMidi(wrapped(part('data', inside))), plain);
  assert.deepEqual(parseMidi(wrapped(about, part('odd ', [1, 2, 3]), part('data', inside), about)), plain, 'with others round it');
  const cut = wrapped(part('data', inside)).subarray(0, 12 + 8 + inside.length - 3);
  throwsError(cut, /^Truncated MIDI file: track 1 is cut short/, 'cut in its track');
  throwsError(wrapped(about), /^Not a MIDI file/, 'without a MIDI file in it');
  throwsError(wrapped(part('data', ascii('something else'))), /^Not a MIDI file/, 'with something else in it');
  throwsError(Uint8Array.from([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAVE'), ...part('data', inside)]), /^Not a MIDI file/, 'a sound');
});

test('running status carries the status byte from event to event', () => {
  const piano = oneTrack(
    [0, 0x90, 60, 100],
    [240, 64, 90], // note-on, status carried over
    [240, 60, 0], // note-on with velocity 0, still carried over: ends middle C
    [0, 64, 0],
    [0, 0xb0, 64, 127], // a controller sets a new status
    [10, 64, 0], // and carries it too: pedal up
    [0, ...END],
  );
  assert.deepEqual(piano.notes, [
    { tick: 0, dur: 480, midi: 60, vel: 100, channel: 0 },
    { tick: 240, dur: 240, midi: 64, vel: 90, channel: 0 },
  ]);
  assert.deepEqual(piano.pedal, [{ down: 480, up: 490 }]);
});

test('running status survives meta and system-exclusive events', () => {
  const piano = oneTrack(
    [0, 0x90, 60, 100],
    [100, ...text(0x06, 'Verse')],
    [0, 0xf0, 3, 0x7e, 0x7f, 0xf7],
    [20, 60, 0], // carried over the marker and the sysex
    [0, 62, 100],
    [120, 0x80, 62, 0],
    [0, ...END],
  );
  assert.deepEqual(brief(piano.notes), [[0, 120, 60], [120, 120, 62]]);
});

test('a note-on with velocity 0 is a note-off', () => {
  const piano = oneTrack([0, ...on(0, 72, 100)], [480, ...on(0, 72, 0)], [480, ...on(0, 72, 1)], [240, ...on(0, 72, 0)], [0, ...END]);
  assert.deepEqual(piano.notes, [
    { tick: 0, dur: 480, midi: 72, vel: 100, channel: 0 },
    { tick: 960, dur: 240, midi: 72, vel: 1, channel: 0 },
  ]);
});

test('one-data-byte events and events the app has no use for are stepped over', () => {
  const piano = oneTrack(
    [0, 0xc0, 5], // program change: one data byte
    [0, 0xd0, 40], // channel pressure: one data byte
    [0, 0xe0, 0, 64], // pitch bend
    [0, 0xa0, 60, 30], // key pressure
    [0, ...control(0, 7, 100)],
    [0, ...on(0, 60)],
    [0, 0xf7, 2, 1, 2], // escaped system-exclusive data
    [480, ...off(0, 60)],
    [0, ...END],
  );
  assert.deepEqual(brief(piano.notes), [[0, 480, 60]]);
  assert.deepEqual(piano.pedal, []);
});

// --------------------------------------------------- notes and pairing

test('striking a sounding key ends the sounding note there', () => {
  const piano = oneTrack([0, ...on(0, 60)], [240, ...on(0, 60)], [240, ...off(0, 60)], [240, ...off(0, 60)], [0, ...END]);
  // The second note lasts until both note-offs owed to the key have arrived.
  assert.deepEqual(brief(piano.notes), [[0, 240, 60], [240, 480, 60]]);
});

test('a note-off written just after the next note-on does not cut the new note short', () => {
  const piano = oneTrack([0, ...on(0, 60)], [480, ...on(0, 60)], [1, ...off(0, 60)], [479, ...off(0, 60)], [0, ...END]);
  assert.deepEqual(brief(piano.notes), [[0, 480, 60], [480, 480, 60]]);
});

test('two note-ons for one key at the same tick are one strike', () => {
  const piano = oneTrack([0, ...on(0, 60, 80)], [0, ...on(0, 60, 110)], [240, ...off(0, 60)], [240, ...off(0, 60)], [0, ...END]);
  assert.deepEqual(piano.notes, [{ tick: 0, dur: 480, midi: 60, vel: 110, channel: 0 }]);
});

test('the same pitch on two channels is two notes', () => {
  const piano = oneTrack([0, ...on(0, 60)], [100, ...on(1, 60)], [100, ...off(0, 60)], [100, ...off(1, 60)], [0, ...END]);
  assert.deepEqual(piano.notes, [
    { tick: 0, dur: 200, midi: 60, vel: 100, channel: 0 },
    { tick: 100, dur: 200, midi: 60, vel: 100, channel: 1 },
  ]);
  assert.deepEqual(piano.channels, [0, 1]);
});

test('a note-off with nothing to end is ignored', () => {
  const piano = oneTrack(
    [0, ...off(0, 60)], // never struck
    [0, ...on(0, 61, 0)], // the same, written as a note-on with velocity 0
    [10, ...on(0, 62)],
    [100, ...off(0, 62)],
    [5, ...off(0, 62)], // already ended
    [5, ...off(1, 62)], // struck on another channel
    [0, ...END],
  );
  assert.deepEqual(brief(piano.notes), [[10, 100, 62]]);
});

test('a note still sounding at the end of its track ends there', () => {
  const withEnd = oneTrack([0, ...on(0, 60)], [240, ...on(0, 64)], [720, ...END]);
  assert.deepEqual(brief(withEnd.notes), [[0, 960, 60], [240, 720, 64]]);

  // Without an end-of-track event the track ends at its last event, and no note is shorter than a tick.
  const parsed = parseMidi(file(1, 480, track([0, ...on(0, 60)], [240, ...on(0, 64)])));
  assert.deepEqual(brief(parsed.tracks[0].notes), [[0, 240, 60], [240, 1, 64]]);
  assert.equal(parsed.endTick, 241);
});

test('notes come out sorted by tick, then pitch, whatever the order in the file', () => {
  const piano = oneTrack(
    [0, ...on(0, 67)], [0, ...on(0, 60)], [0, ...on(0, 64)], [10, ...on(0, 48)], [90, ...off(0, 64)], [0, ...off(0, 67)],
    [0, ...off(0, 60)], [0, ...off(0, 48)], [0, ...END],
  );
  assert.deepEqual(brief(piano.notes), [[0, 100, 60], [0, 100, 64], [0, 100, 67], [10, 90, 48]]);
});

test('percussion is told apart by its channel', () => {
  const parsed = parseMidi(file(
    1,
    480,
    track([0, ...on(9, 36)], [10, ...off(9, 36)], [0, ...END]),
    track([0, ...on(9, 36)], [0, ...on(2, 60)], [10, ...off(9, 36)], [0, ...off(2, 60)], [0, ...END]),
    track([0, ...END]),
  ));
  assert.deepEqual(parsed.tracks.map((t) => [t.channels, t.isPercussion]), [[[9], true], [[2, 9], false], [[], false]]);
});

// -------------------------------------------------------------- pedal

test('the sustain pedal is down from a value of 64 up', () => {
  const piano = oneTrack(
    [100, ...control(0, 64, 127)],
    [50, ...control(0, 64, 100)], // still down: no new span
    [350, ...control(0, 64, 0)],
    [100, ...control(0, 64, 63)], // up while up: nothing
    [100, ...control(0, 64, 64)],
    [100, ...control(0, 64, 63)],
    [100, ...control(0, 1, 127)], // the modulation wheel is not the pedal
    [0, ...control(0, 64, 127)],
    [0, ...control(0, 64, 0)], // down and up in the same tick: nothing
    [100, ...END],
  );
  assert.deepEqual(piano.pedal, [{ down: 100, up: 500 }, { down: 700, up: 800 }]);
});

test('a pedal still down at the end of the track comes up there', () => {
  assert.deepEqual(oneTrack([10, ...control(0, 64, 127)], [990, ...END]).pedal, [{ down: 10, up: 1000 }]);
});

test('pedal spans of several channels are merged when they overlap and kept apart when they touch', () => {
  const piano = oneTrack(
    [0, ...control(0, 64, 127)],
    [100, ...control(1, 64, 127)],
    [100, ...control(0, 64, 0)],
    [100, ...control(1, 64, 0)], // 0..200 and 100..300 overlap
    [0, ...control(0, 64, 127)],
    [100, ...control(0, 64, 0)], // 300..400 only touches
    [0, ...END],
  );
  assert.deepEqual(piano.pedal, [{ down: 0, up: 300 }, { down: 300, up: 400 }]);
});

// ------------------------------------------- tempo, time and key

test('tempo and time-signature changes are listed in order, one entry per change', () => {
  const parsed = parseMidi(file(
    1,
    480,
    track(
      [0, ...timeSignature(1, 2)],
      [0, ...tempo(500000)],
      [480, ...timeSignature(4, 2)],
      [1920, ...tempo(500000)], // no change: dropped
      [0, ...timeSignature(4, 2)], // no change: dropped
      [1920, ...tempo(600000)],
      [0, ...timeSignature(6, 3)],
      [0, ...END],
    ),
    // Format 1 allows them in any track; this one comes earlier in time than the last of the track above.
    track([960, ...tempo(517241)], [0, ...END]),
  ));
  assert.deepEqual(parsed.tempo, [{ tick: 0, bpm: 120 }, { tick: 960, bpm: 116 }, { tick: 2400, bpm: 120 }, { tick: 4320, bpm: 100 }]);
  assert.deepEqual(parsed.timeSignatures, [{ tick: 0, num: 1, den: 4 }, { tick: 480, num: 4, den: 4 }, { tick: 4320, num: 6, den: 8 }]);
});

test('without tempo or time signature the MIDI defaults apply from tick 0', () => {
  const none = parseMidi(file(1, 480, track([0, ...on(0, 60)], [480, ...off(0, 60)], [0, ...END])));
  assert.deepEqual(none.tempo, [{ tick: 0, bpm: 120 }]);
  assert.deepEqual(none.timeSignatures, [{ tick: 0, num: 4, den: 4 }]);
  assert.deepEqual(none.keySignatures, []);

  const late = parseMidi(file(1, 480, track([960, ...tempo(1000000)], [0, ...timeSignature(3, 2)], [0, ...END])));
  assert.deepEqual(late.tempo, [{ tick: 0, bpm: 120 }, { tick: 960, bpm: 60 }]);
  assert.deepEqual(late.timeSignatures, [{ tick: 0, num: 4, den: 4 }, { tick: 960, num: 3, den: 4 }]);
});

test('of two tempo events at one tick the later one counts', () => {
  const parsed = parseMidi(
    file(1, 480, track([0, ...tempo(600000)], [0, ...tempo(400000)], [480, ...tempo(300000)], [0, ...tempo(400000)], [0, ...END])),
  );
  assert.deepEqual(parsed.tempo, [{ tick: 0, bpm: 150 }]);
});

test('the tempo reads back as the number its author typed', () => {
  const bpmOf = (microseconds) => parseMidi(file(1, 480, track([0, ...tempo(microseconds)], [0, ...END]))).tempo[0].bpm;
  assert.equal(bpmOf(517241), 116);
  assert.equal(bpmOf(500000), 120);
  assert.equal(bpmOf(434783), 138);
  assert.equal(bpmOf(857143), 70);
  assert.equal(bpmOf(479042), 125.25);
  assert.equal(bpmOf(666667), 90);
  assert.equal(bpmOf(1), 60000000);
  // Whatever the file holds, the number given stands for exactly those microseconds.
  const random = rng(5);
  for (const microseconds of [0xffffff, 2, 3, 7, 999999, ...Array.from({ length: 300 }, () => 1 + Math.floor(random() * 0xffffff))]) {
    const bpm = bpmOf(microseconds);
    assert.equal(Math.round(60e6 / bpm), microseconds, `${microseconds} microseconds read as ${bpm} BPM`);
  }
});

test('key signatures are read with their sign and mode', () => {
  const parsed = parseMidi(
    file(
      1, 480,
      track(
        [0, ...keySignature(-5, false)], [960, ...keySignature(3, true)], [960, ...keySignature(3, true)], [960, ...keySignature(0, false)],
        [0, ...END],
      ),
    ),
  );
  assert.deepEqual(parsed.keySignatures, [
    { tick: 0, accidentals: -5, minor: false },
    { tick: 960, accidentals: 3, minor: true },
    { tick: 2880, accidentals: 0, minor: false },
  ]);
});

test('meta events with impossible values are skipped, not fatal', () => {
  const parsed = parseMidi(file(
    1,
    480,
    track(
      [0, ...meta(0x51, [0, 0, 0])], // a tempo of zero microseconds
      [0, ...meta(0x51, [7])], // too short
      [0, ...timeSignature(0, 2)], // no beats in a bar
      [0, ...timeSignature(4, 7)], // 128th notes
      [0, ...keySignature(8, false)],
      [0, ...keySignature(-8, true)],
      [0, ...meta(0x58, [3])], // too short
      [0, ...meta(0x7f, [1, 2, 3])], // sequencer-specific
      [0, ...on(0, 60)],
      [480, ...off(0, 60)],
      [0, ...END],
    ),
  ));
  assert.deepEqual(parsed.tempo, [{ tick: 0, bpm: 120 }]);
  assert.deepEqual(parsed.timeSignatures, [{ tick: 0, num: 4, den: 4 }]);
  assert.deepEqual(parsed.keySignatures, []);
  assert.equal(parsed.tracks[0].notes.length, 1);
});

// ------------------------------------------------------ text events

test('markers are kept, lyric and text events handed on, and all other text is dropped', () => {
  const secret = 'never-print-these-words';
  const parsed = parseMidi(file(
    1,
    480,
    track(
      [0, ...text(0x03, 'Piano')],
      [0, ...text(0x06, 'CHORUS')],
      [0, ...text(0x05, 'Lit')], // lyric
      [0, ...text(0x01, 'solo')], // text
      [0, ...text(0x02, `${secret} copyright`)],
      [0, ...text(0x04, `${secret} instrument`)],
      [0, ...text(0x07, `${secret} cue point`)],
      [0, ...text(0x08, `${secret} program name`)],
      [0, ...text(0x09, `${secret} device name`)],
      [240, ...text(0x05, 'tle ')],
      [240, ...text(0x06, 'VERSE 1')],
      [0, ...on(0, 60)],
      [480, ...off(0, 60)],
      [0, ...END],
    ),
  ));
  assert.deepEqual(parsed.markers, [{ tick: 0, text: 'CHORUS' }, { tick: 480, text: 'VERSE 1' }]);
  assert.equal(parsed.tracks[0].name, 'Piano');
  assert.deepEqual(parsed.tracks[0].lyrics, [{ tick: 0, bytes: 'Lit' }, { tick: 240, bytes: 'tle ' }]);
  assert.deepEqual(parsed.tracks[0].texts, [{ tick: 0, bytes: 'solo' }]);
  assert.ok(!JSON.stringify(parsed).includes('never-print'), 'no other text of the file is anywhere in the result');
});

test('lyric and text events are handed on byte by byte, each in its track, in the order of the file', () => {
  const { tracks } = parseMidi(file(
    1,
    480,
    track(
      [0, ...meta(0x05, [0xff, 0xfe, 0x00, 0xc3])], // what would break a decoder of text
      [0, ...on(0, 60)],
      [120, ...text(0x05, ' é\r\n')], // two bytes for the one character
      [0, ...text(0x05, '')], // nothing in it: it is not there
      [0, ...text(0x05, '\\two ')],
      [360, ...off(0, 60)],
      [0, ...END],
    ),
    track([240, ...text(0x05, 'x'.repeat(5000))], [0, ...text(0x01, '@KMIDI KARAOKE FILE')], [0, ...text(0x01, '/la')], [0, ...END]),
  ));
  assert.deepEqual(brief(tracks[0].notes), [[0, 480, 60]]);
  assert.deepEqual(tracks[0].lyrics, [
    { tick: 0, bytes: '\xff\xfe\0\xc3' }, { tick: 120, bytes: ' \xc3\xa9\r\n' }, { tick: 120, bytes: '\\two ' },
  ]);
  assert.deepEqual(tracks[0].texts, []);
  assert.deepEqual(tracks[1].lyrics, [{ tick: 240, bytes: 'x'.repeat(5000) }]);
  assert.deepEqual(tracks[1].texts, [{ tick: 240, bytes: '@KMIDI KARAOKE FILE' }, { tick: 240, bytes: '/la' }]);
});

test('markers repeated in every track are listed once, different markers at one tick are both kept', () => {
  const marked = () => track([0, ...text(0x06, 'Intro')], [0, ...text(0x06, 'A')], [960, ...text(0x06, 'Verse')], [0, ...END]);
  const parsed = parseMidi(file(1, 480, marked(), marked(), track([480, ...text(0x06, 'Fill')], [0, ...END])));
  assert.deepEqual(parsed.markers, [
    { tick: 0, text: 'Intro' },
    { tick: 0, text: 'A' },
    { tick: 480, text: 'Fill' },
    { tick: 960, text: 'Verse' },
  ]);
});

test('marker and track names are decoded as UTF-8 or Latin-1 and cleaned of control characters', () => {
  const parsed = parseMidi(file(
    1,
    480,
    track(
      [0, ...meta(0x03, [0x50, 0x69, 0x61, 0x6e, 0x6f, 0x00])], // 'Piano' with a trailing NUL
      [0, ...text(0x03, 'A second name')], // the first name is the track's name
      [0, ...text(0x06, 'Refrão')],
      [10, ...meta(0x06, [0x43, 0x6f, 0x64, 0x61, 0x20, 0xe9])], // 'Coda é' in Latin-1
      [10, ...meta(0x06, [0x41, 0x0a, 0x09, 0x42])], // 'A\n\tB'
      [10, ...meta(0x06, [0x20, 0x00, 0x20])], // nothing but blanks: dropped
      [10, ...meta(0x06)], // empty: dropped
      [0, ...END],
    ),
  ));
  assert.equal(parsed.tracks[0].name, 'Piano');
  assert.deepEqual(parsed.markers.map((marker) => marker.text), ['Refrão', 'Coda é', 'A B']);
});

test('text that is not well-formed UTF-8 is Latin-1, whatever it resembles', () => {
  // One text as a marker: what it reads as, or undefined when the marker is dropped.
  const marker = (body) => parseMidi(file(1, 480, track([0, ...meta(0x06, body)], [0, ...END]))).markers[0]?.text;
  const latin1 = (body) => body.map((byte) => String.fromCharCode(byte)).join('');
  // Well-formed: two, three and four bytes to a character.
  for (const string of ['é', 'Refrão', '€ 5', '😀 chorus', 'A😀é€B']) assert.equal(marker(utf8(string)), string);
  // Not well-formed, each in its own way: read byte for byte.
  const refused = {
    'a byte that only continues': [0x41, 0x80],
    'a character cut short': [0x41, 0xe2, 0x82],
    'a longer form than needed, in two bytes': [0xc0, 0xaf],
    'a longer form than needed, in three': [0xe0, 0x9f, 0xbf],
    'a longer form than needed, in four': [0xf0, 0x8f, 0xbf, 0xbf],
    'half of a surrogate pair': [0xed, 0xa0, 0x80],
    'beyond the last character': [0xf4, 0x90, 0x80, 0x80],
    'a byte no character has': [0xf5, 0x80, 0x80, 0x80],
    'Latin-1 after good UTF-8': [0xc3, 0xa9, 0x20, 0xe9],
  };
  for (const [what, body] of Object.entries(refused)) assert.equal(marker(body), latin1(body), what);
  // The edges of what is well-formed, on the good side.
  const edges = [
    [0xc2, 0x80], [0xe0, 0xa0, 0x80], [0xed, 0x9f, 0xbf], [0xee, 0x80, 0x80], [0xf0, 0x90, 0x80, 0x80], [0xf4, 0x8f, 0xbf, 0xbf],
  ];
  for (const body of edges) {
    const character = new TextDecoder().decode(Uint8Array.from(body));
    assert.equal(marker([0x41, ...body]), `A${character}`, body.map((byte) => byte.toString(16)).join(' '));
  }
  // Blanks go from both ends in either encoding (a no-break space is A0 in Latin-1), and so does
  // the mark some programs put at the start of UTF-8.
  assert.equal(marker([0xa0, 0x41, 0xe9, 0xa0]), 'Aé');
  assert.equal(marker([0xc2, 0xa0, 0x41, 0xc3, 0xa9, 0xc2, 0xa0]), 'Aé');
  assert.equal(marker([0xef, 0xbb, 0xbf, 0x41]), 'A');
  assert.equal(marker([0xa0, 0x09, 0x7f]), undefined, 'nothing but blanks');
  // A name of blanks is no name: the next one is the track's.
  const names = [[0xa0], [0x00, 0x1f], [0xe9, 0x74, 0xe9], utf8('Later')];
  const named = parseMidi(file(1, 480, track(...names.map((name) => [0, ...meta(0x03, name)]), [0, ...END])));
  assert.equal(named.tracks[0].name, 'été');
});

test('names and markers read as a slow reading of the rule reads them, at any length', () => {
  // The rule, the slow way: UTF-8 if a decoder that refuses anything else takes it, else Latin-1.
  const slowly = (body) => {
    let read;
    try {
      read = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(body));
    } catch {
      read = body.map((byte) => String.fromCharCode(byte)).join('');
    }
    return read.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  };
  const random = rng(31);
  const pick = (list) => list[Math.floor(random() * list.length)];
  // Bytes that make good and bad UTF-8 when they meet, among bytes of every kind.
  const telling = [0x41, 0x20, 0x00, 0x0a, 0x7f, 0xa0, 0xc2, 0xc3, 0xa9, 0xe2, 0x82, 0xac];
  telling.push(0xf0, 0x9f, 0x98, 0x80, 0xed, 0xc0, 0xaf, 0xf4, 0x90, 0xef, 0xbb, 0xbf);
  const bodies = [];
  for (let i = 0; i < 4000; i++) {
    bodies.push(Array.from({ length: Math.floor(random() * 13) }, () => (random() < 0.4 ? Math.floor(random() * 256) : pick(telling))));
  }
  // Long ones, around the lengths at which the bytes are taken a piece at a time.
  for (const length of [23, 24, 25, 26, 8191, 8192, 8193, 20000]) {
    bodies.push(Array.from({ length }, (_, i) => 0x41 + (i % 26)));
    bodies.push(Array.from({ length }, (_, i) => 0xc0 + (i % 60)));
    bodies.push(Array.from({ length: length - (length % 2) }, (_, i) => (i % 2 ? 0xa9 : 0xc3)));
    bodies.push(Array.from({ length }, () => Math.floor(random() * 256)));
  }
  bodies.forEach((body, i) => {
    const parsed = parseMidi(file(1, 480, track([0, ...meta(0x03, body)], [5, ...meta(0x06, body)], [0, ...END])));
    const expected = slowly(body);
    // Compared by length first: a difference in twenty thousand characters is not worth printing.
    assert.equal(parsed.tracks[0].name.length, expected.length, `text ${i}: the length of the name`);
    assert.ok(parsed.tracks[0].name === expected, `text ${i}: the name`);
    assert.equal(parsed.markers.length, expected ? 1 : 0, `text ${i}: markers`);
    if (expected) assert.ok(parsed.markers[0].text === expected, `text ${i}: the marker`);
  });
});

// A file of nothing but short texts, one a tick or all at tick 0, as names or as markers; two
// megabytes of it are 300 000 texts.
function textFlood(type, body, count, delta) {
  const event = [delta, 0xff, type, body.length, ...body];
  const bytes = new Uint8Array(22 + count * event.length + 4);
  bytes.set([...header(1, 1, 480), ...ascii('MTrk'), ...u32(count * event.length + 4)]);
  for (let i = 0; i < count; i++) bytes.set(event, 22 + i * event.length);
  bytes.set([0, ...END], 22 + count * event.length);
  return bytes;
}

test('a file full of text that is not UTF-8 is read without a decoder being made to refuse it', () => {
  // What made such a file take seconds: a decoder made for every text, and an exception caught
  // for every text it refused. Decoders are counted here, and what they refuse.
  const Decoder = globalThis.TextDecoder;
  let made = 0;
  let refused = 0;
  globalThis.TextDecoder = class extends Decoder {
    constructor(...options) {
      super(...options);
      made++;
    }

    decode(...input) {
      try {
        return super.decode(...input);
      } catch (error) {
        refused++;
        throw error;
      }
    }
  };
  try {
    const notUtf8 = [0xe9, 0x74, 0xe9]; // 'été' in Latin-1
    const blankThenNot = [0xa0, 0xff]; // a name that is not blank only as Latin-1
    const markers = parseMidi(textFlood(0x06, notUtf8, 20000, 1));
    assert.equal(markers.markers.length, 20000);
    assert.deepEqual(markers.markers[19999], { tick: 20000, text: 'été' });
    assert.equal(parseMidi(textFlood(0x06, notUtf8, 20000, 0)).markers.length, 1, 'the same marker at one tick is one marker');
    assert.equal(parseMidi(textFlood(0x03, blankThenNot, 20000, 1)).tracks[0].name, 'ÿ');
    assert.equal(parseMidi(textFlood(0x03, [0xa0], 20000, 1)).tracks[0].name, '', 'twenty thousand names, every one blank');
    // Good UTF-8 beyond ASCII needs a decoder, and one will do for all of it.
    assert.equal(parseMidi(textFlood(0x06, utf8('é€'), 20000, 1)).markers[7].text, 'é€');
  } finally {
    globalThis.TextDecoder = Decoder;
  }
  assert.ok(made <= 1, `${made} decoders were made`);
  assert.equal(refused, 0, 'texts refused by a decoder');
});

test('a decoder that refuses what was taken for UTF-8 does not make the file unreadable', async () => {
  // The module tells UTF-8 from Latin-1 by itself and hands a decoder only what it should take.
  // Should one refuse all the same, the text is Latin-1. A module of its own, which has made no
  // decoder yet, so that the one it makes and keeps is the one that refuses.
  const { parseMidi: parse } = await import('../midifile.js?with-a-decoder-that-refuses');
  const bytes = file(1, 480, track([0, ...meta(0x03, utf8('Früh'))], [0, ...meta(0x06, utf8('é'))], [0, ...END]));
  const Decoder = globalThis.TextDecoder;
  globalThis.TextDecoder = class extends Decoder {
    decode() {
      throw new TypeError('The encoded data was not valid for encoding utf-8');
    }
  };
  let parsed;
  try {
    parsed = parse(bytes);
  } finally {
    globalThis.TextDecoder = Decoder;
  }
  assert.equal(parsed.tracks[0].name, 'FrÃ¼h');
  assert.deepEqual(parsed.markers, [{ tick: 0, text: 'Ã©' }]);
  // And the module every other test uses still reads UTF-8.
  assert.deepEqual(parseMidi(bytes).markers, [{ tick: 0, text: 'é' }]);
});

test('two megabytes of text that is not UTF-8 take no longer to read than two megabytes of plain text', () => {
  // Processor time of this process, the least of three goes: the machine may be busy.
  const cost = (bytes) => {
    let least = Infinity;
    for (let go = 0; go < 3; go++) {
      const before = process.cpuUsage();
      parseMidi(bytes);
      const spent = process.cpuUsage(before);
      least = Math.min(least, (spent.user + spent.system) / 1000);
    }
    return least;
  };
  for (const [what, type, delta] of [['markers, one a tick', 0x06, 1], ['markers at one tick', 0x06, 0], ['names', 0x03, 1]]) {
    // Three letters either way; the name is blank as far as it is read, so that every one is read.
    const plain = cost(textFlood(type, type === 0x03 ? [0x20, 0x20, 0x20] : ascii('abc'), 300000, delta));
    const notUtf8 = cost(textFlood(type, type === 0x03 ? [0xa0, 0xa0, 0xa0] : [0xe9, 0x74, 0xe9], 300000, delta));
    // It was five to eleven times as long, 2 to 3.9 seconds; four times and a tenth of a second
    // leave room for a machine that is doing other things.
    assert.ok(
      notUtf8 <= 4 * plain + 100, `${what}: ${notUtf8.toFixed(0)} ms for text that is not UTF-8, ${plain.toFixed(0)} ms for plain text`,
    );
  }
});

// ------------------------------------------------------------ formats

test('format 0 keeps everything in one track', () => {
  const bytes = file(
    0,
    96,
    track(
      [0, ...text(0x03, 'Song')],
      [0, ...tempo(600000)],
      [0, ...timeSignature(3, 2)],
      [0, ...text(0x06, 'Intro')],
      [0, ...on(0, 72)],
      [0, ...on(1, 48)],
      [0, ...on(9, 36)],
      [96, ...off(0, 72)],
      [0, ...off(1, 48)],
      [0, ...off(9, 36)],
      [0, ...END],
    ),
  );
  const parsed = parseMidi(bytes);
  assert.equal(parsed.format, 0);
  assert.equal(parsed.ppq, 96);
  assert.equal(parsed.tracks.length, 1);
  assert.deepEqual(parsed.tracks[0].channels, [0, 1, 9]);
  assert.equal(parsed.tracks[0].isPercussion, false);
  assert.deepEqual(parsed.tracks[0].notes.map((note) => [note.midi, note.channel, note.dur]), [[36, 9, 96], [48, 1, 96], [72, 0, 96]]);
  assert.deepEqual(parsed.tempo, [{ tick: 0, bpm: 100 }]);
  assert.deepEqual(parsed.timeSignatures, [{ tick: 0, num: 3, den: 4 }]);
  assert.deepEqual(parsed.markers, [{ tick: 0, text: 'Intro' }]);
  assert.equal(parsed.endTick, 96);
});

test('chunks of other kinds, a longer header and bytes after the last track are stepped over', () => {
  const notes = track([0, ...on(0, 60)], [96, ...off(0, 60)], [0, ...END]);
  const longHeader = chunk('MThd', [...u16(1), ...u16(1), ...u16(96), 0xaa, 0xbb]);
  const bytes = Uint8Array.from([...longHeader, ...chunk('XFIH', [1, 2, 3, 4, 5]), ...notes, ...chunk('junk', [9, 9]), 1, 2, 3]);
  const parsed = parseMidi(bytes);
  assert.equal(parsed.tracks.length, 1);
  assert.deepEqual(brief(parsed.tracks[0].notes), [[0, 96, 60]]);
});

test('the end of the file is the latest end of track, and never before the end of a note', () => {
  const parsed = parseMidi(
    file(1, 480, track([100, ...END]), track([0, ...on(0, 60)], [5000, ...off(0, 60)], [0, ...END]), track([7000, ...END])),
  );
  assert.equal(parsed.endTick, 7000);
  // Events after the end-of-track event are not read.
  const cut = parseMidi(file(1, 480, track([0, ...on(0, 60)], [480, ...END], [0, ...on(0, 64)], [480, ...off(0, 64)])));
  assert.deepEqual(brief(cut.tracks[0].notes), [[0, 480, 60]]);
  assert.equal(cut.endTick, 480);
});

test('delta times of up to four bytes are read', () => {
  const piano = oneTrack([0x0fffffff, ...on(0, 60)], [0x200000, ...off(0, 60)], [0x81, ...END]);
  assert.deepEqual(brief(piano.notes), [[0x0fffffff, 0x200000, 60]]);
});

// ------------------------------------------------------------- errors

test('what is not a MIDI file is refused with a message that says so', () => {
  throwsError(new Uint8Array(0), /^Not a MIDI file/, 'empty');
  throwsError(Uint8Array.from(ascii('RIFF')), /^Not a MIDI file/, 'another format');
  throwsError(Uint8Array.from(ascii('MTh')), /^Not a MIDI file/, 'three bytes');
  throwsError(Uint8Array.from([...ascii('<html>'), ...new Array(40).fill(32)]), /^Not a MIDI file.*\.mid/, 'a web page');
  for (const notBytes of ['MThd', 12, null, undefined, {}, [77, 84, 104, 100]]) {
    throwsError(notBytes, /needs the bytes of a MIDI file/, `given ${JSON.stringify(notBytes)}`);
  }
});

test('a damaged header is refused', () => {
  throwsError(Uint8Array.from(ascii('MThd')), /^Truncated MIDI file: it ends inside the file header/, 'header cut');
  const shortHeader = Uint8Array.from([...ascii('MThd'), ...u32(4), ...u16(1), ...u16(1), ...u16(480)]);
  throwsError(shortHeader, /^Corrupt MIDI file: the header is 4 bytes long/, 'short header');
  throwsError(Uint8Array.from(header(1, 1, 0)), /^Corrupt MIDI file: the header gives 0 ticks/, 'no division');
  throwsError(Uint8Array.from(header(2, 1, 480)), /^Unsupported MIDI file: format 2/, 'format 2');
  throwsError(Uint8Array.from(header(77, 1, 480)), /^Unsupported MIDI file: format 77/, 'format 77');
  throwsError(Uint8Array.from(header(1, 1, 0xe728)), /^Unsupported MIDI file: it measures time in SMPTE frames/, 'SMPTE');
});

test('a file that stops early is refused as truncated', () => {
  const first = track([0, ...on(0, 60)], [480, ...off(0, 60)], [0, ...END]);
  const whole = file(1, 480, first, track([0, ...on(0, 64)], [480, ...off(0, 64)], [0, ...END]));
  throwsError(whole.subarray(0, whole.length - 3), /^Truncated MIDI file: track 2 is cut short/, 'cut inside the second track');
  const oneOfTwo = /^Truncated MIDI file: the header promises 2 track\(s\) but only 1 could be read/;
  throwsError(whole.subarray(0, 14 + first.length), oneOfTwo, 'second track missing');
  throwsError(
    whole.subarray(0, 14 + first.length + 5), /promises 2 track\(s\) but only 1 could be read/, 'second track cut in its chunk header',
  );
  const noneOfThree = /promises 3 track\(s\) but only 0 could be read.*try exporting or downloading it again/;
  throwsError(Uint8Array.from(header(1, 3, 480)), noneOfThree, 'no tracks at all');
  throwsError(
    Uint8Array.from([...header(1, 1, 480), ...ascii('MTrk'), ...u32(0xffffffff), 0, 0x90]), /track 1 is cut short/,
    'a length beyond the file',
  );
  // The chunk is whole but its last event is not.
  throwsError(file(1, 480, track([0, 0x90, 60])), /^Truncated MIDI file: track 1 stops in the middle of an event/, 'event cut');
  throwsError(file(1, 480, track([0, 0xff, 0x06, 10, 65, 66])), /track 1 stops in the middle of an event/, 'meta event cut');
  throwsError(file(1, 480, [...ascii('MTrk'), ...u32(1), 0x81]), /track 1 stops in the middle of an event/, 'delta time cut');
});

test('impossible bytes inside a track are refused as corrupt', () => {
  throwsError(file(1, 480, track([0, 60, 100])), /^Corrupt MIDI file: track 1 has a data byte before any status byte/, 'no status');
  throwsError(
    file(1, 480, track([0, 0x90, 60, 0x90])), /^Corrupt MIDI file: track 1 has the status byte 0x90 where a data byte belongs/,
    'status as data',
  );
  throwsError(
    file(1, 480, track([0, 0xf1, 0])), /^Corrupt MIDI file: track 1 has the status byte 0xf1, which cannot appear in a file/,
    'system common',
  );
  const longNumber = file(1, 480, [...ascii('MTrk'), ...u32(6), 0x80, 0x80, 0x80, 0x80, 0x00, 0x90]);
  throwsError(longNumber, /a variable-length number in track 1 is longer than four bytes/, 'long number');
  throwsError(file(1, 480, track([0, ...END]), track([0, 0xfe, 0, 0])), /track 2 has the status byte 0xfe/, 'the track is named');
});

// --------------------------------------------------------------- fuzz

// A file with a bit of everything, for damaging.
function sampleFile() {
  const chords = [];
  for (let i = 0; i < 12; i++) {
    chords.push([i === 0 ? 0 : 120, 0x90, 48 + i, 90], [0, 55 + i, 70], [120, 48 + i, 0], [0, 55 + i, 0]);
  }
  return file(
    1,
    480,
    track(
      [0, ...text(0x03, 'Piano')],
      [0, ...tempo(517241)],
      [0, ...timeSignature(1, 2)],
      [0, ...keySignature(-5, false)],
      [0, ...text(0x06, 'CHORUS')],
      [0, ...text(0x05, 'la')],
      [480, ...timeSignature(4, 2)],
      [0, ...on(0, 70, 96)],
      [0, ...on(0, 77, 96)],
      [0, 0xf0, 4, 0x7e, 0x7f, 0x09, 0xf7],
      [240, ...text(0x05, 'la la')],
      [0, ...off(0, 70)],
      [0, ...off(0, 77)],
      [1200, ...tempo(600000)],
      [0, ...text(0x06, 'VERSE 1')],
      [0, 0xc0, 0],
      [0, ...on(0, 72, 110)],
      [960, ...on(0, 72, 0)],
      [0, ...END],
    ),
    track(
      [0, ...text(0x03, 'Piano')],
      [0, ...text(0x01, 'Played by hand')],
      [0, ...control(1, 64, 127)],
      ...chords,
      [0, ...control(1, 64, 0)],
      [0, ...on(1, 34, 115)],
      [0x4000, ...off(1, 34)],
      [0, 0xe1, 0, 64],
      [0, ...END],
    ),
    track([0, ...on(9, 36, 100)], [100, ...off(9, 36)], [0, ...END]),
  );
}

// The processor time this process has used so far, in milliseconds. Unlike the clock it stands
// still while other programs have the processor, so a busy machine does not make the parser look slow.
function processorMs() {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}

// Parses bytes that may be anything. The parser must answer quickly, with a result that keeps
// its promises or with one of its own plain Errors. Returns whether it parsed.
function survives(bytes, label, limitMs = 50) {
  let parsed;
  let failure;
  let elapsed;
  // The time measured takes in whatever else the process was doing, such as collecting garbage,
  // so only a case that is slow twice running counts as slow.
  for (let attempt = 0; attempt < 2 && !(elapsed < limitMs); attempt++) {
    parsed = null;
    failure = null;
    const start = processorMs();
    try {
      parsed = parseMidi(bytes);
    } catch (error) {
      failure = error;
    }
    elapsed = processorMs() - start;
  }
  assert.ok(elapsed < limitMs, `${label}: took ${elapsed.toFixed(1)} ms of processor time`);
  if (failure) {
    assert.equal(failure.constructor, Error, `${label}: threw ${failure.constructor.name}: ${failure.message}`);
    assert.match(failure.message, /^(Not a MIDI file|Truncated MIDI file|Corrupt MIDI file|Unsupported MIDI file): /, label);
    return false;
  }
  checkParsed(parsed, label);
  return true;
}

test('the sample file used for fuzzing parses as intended', () => {
  const parsed = parseMidi(sampleFile());
  checkParsed(parsed, 'sample');
  assert.deepEqual(parsed.tracks.map((t) => t.notes.length), [3, 25, 1]);
  assert.deepEqual(parsed.tracks.map((t) => [t.lyrics.length, t.texts.length]), [[2, 0], [0, 1], [0, 0]]);
  assert.deepEqual(parsed.markers.map((marker) => marker.text), ['CHORUS', 'VERSE 1']);
  assert.deepEqual(parsed.tempo, [{ tick: 0, bpm: 116 }, { tick: 1920, bpm: 100 }]);
  assert.deepEqual(parsed.tracks[1].pedal, [{ down: 0, up: 2760 }]);
});

test('fuzz: random bytes parse or throw an Error, quickly', { timeout: 60000 }, () => {
  const random = rng(20240611);
  let parsed = 0;
  for (let i = 0; i < 3000; i++) {
    const length = Math.floor(random() * 400);
    const body = Uint8Array.from({ length }, () => Math.floor(random() * 256));
    // Half the cases get a sound header and a track chunk around them, to reach the event reader.
    const bytes = i % 2 ? Uint8Array.from([...header(i % 4 === 1 ? 0 : 1, 1, 480), ...chunk('MTrk', [...body])]) : body;
    if (survives(bytes, `random case ${i}`)) parsed++;
  }
  assert.ok(parsed > 0, 'some random tracks happen to parse');
});

test('fuzz: every truncation of a valid file parses or throws an Error, quickly', { timeout: 60000 }, () => {
  const whole = sampleFile();
  let parsed = 0;
  for (let length = 0; length < whole.length; length++) {
    if (survives(whole.subarray(0, length), `truncated to ${length} bytes`)) parsed++;
  }
  assert.equal(parsed, 0, 'no shorter file is whole');
  assert.ok(survives(whole, 'whole'));
});

test('fuzz: random byte flips in a valid file parse or throw an Error, quickly', { timeout: 60000 }, () => {
  const whole = sampleFile();
  const random = rng(7);
  let parsed = 0;
  for (let i = 0; i < 6000; i++) {
    const bytes = whole.slice();
    const flips = 1 + Math.floor(random() * 4);
    for (let f = 0; f < flips; f++) {
      const at = Math.floor(random() * bytes.length);
      // Half the time one bit, half the time a whole new byte.
      bytes[at] = random() < 0.5 ? bytes[at] ^ (1 << Math.floor(random() * 8)) : Math.floor(random() * 256);
    }
    if (survives(bytes, `flip case ${i}`)) parsed++;
  }
  assert.ok(parsed > 1000, `most single flips leave a file that still parses (${parsed} of 6000)`);
});

test('fuzz: insertions and deletions in a valid file parse or throw an Error, quickly', { timeout: 60000 }, () => {
  const whole = [...sampleFile()];
  const random = rng(99);
  for (let i = 0; i < 2000; i++) {
    const bytes = whole.slice();
    const at = Math.floor(random() * bytes.length);
    if (i % 2) bytes.splice(at, 1 + Math.floor(random() * 3));
    else bytes.splice(at, 0, ...Array.from({ length: 1 + Math.floor(random() * 3) }, () => Math.floor(random() * 256)));
    survives(Uint8Array.from(bytes), `splice case ${i}`);
  }
});

test('a megabyte of garbage fails fast, with or without a header', { timeout: 60000 }, () => {
  const random = rng(31337);
  const size = 1 << 20;
  const garbage = Uint8Array.from({ length: size }, () => Math.floor(random() * 256));
  assert.equal(survives(garbage, 'pure garbage', 500), false);

  const wrapped = new Uint8Array(size + 22);
  wrapped.set([...header(1, 1, 480), ...ascii('MTrk'), ...u32(size)]);
  wrapped.set(garbage, 22);
  survives(wrapped, 'garbage in a track chunk', 500);

  const promising = Uint8Array.from([...header(1, 0xffff, 480), ...ascii('MTrk'), ...u32(0xfffffff0)]);
  assert.equal(survives(promising, 'a header that promises 65535 tracks and a chunk of four gigabytes', 500), false);

  const continuation = new Uint8Array(size).fill(0x80);
  continuation.set([...header(1, 1, 480), ...ascii('MTrk'), ...u32(size - 22)]);
  assert.equal(survives(continuation, 'a megabyte of continuation bytes', 500), false);
});

test('a megabyte of well-formed events is read in linear time', { timeout: 60000 }, () => {
  const size = 1 << 20;
  const fill = (event) => {
    const bytes = new Uint8Array(22 + size - (size % event.length));
    bytes.set([...header(1, 1, 480), ...ascii('MTrk'), ...u32(bytes.length - 22)]);
    for (let pos = 22; pos < bytes.length; pos += event.length) bytes.set(event, pos);
    return bytes;
  };
  // The same key struck over and over without ever being released, a tick apart.
  const strikes = parseMidi(fill([1, ...on(0, 60)]));
  assert.equal(strikes.tracks[0].notes.length, Math.floor(size / 4));
  assert.ok(survives(fill([1, ...on(0, 60)]), 'a quarter of a million strikes of one key', 2000));
  // All at the same tick: one strike.
  assert.equal(parseMidi(fill([0, ...on(0, 60)])).tracks[0].notes.length, 1);
  assert.ok(survives(fill([1, ...tempo(500000 + 1)]), 'tempo events', 2000));
  assert.ok(survives(fill([1, ...text(0x06, 'A')]), 'markers', 2000));
  assert.ok(survives(fill([0, ...text(0x05, 'la')]), 'lyrics', 2000));
  assert.ok(survives(fill([0, ...text(0x01, '')]), 'text events of no length', 2000));
  assert.ok(survives(fill([1, ...control(0, 64, 127), 1, ...control(0, 64, 0)]), 'pedal', 2000));
});
