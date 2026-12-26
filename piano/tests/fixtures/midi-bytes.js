// MIDI files for the tests, made up on the spot, byte by byte; and the least that is a file to the app.
//
// Plain ES module, so that the same file serves the Node tests and a page.

import { SYLLABLES } from './verses.js';

export const ascii = (text) => [...text].map((letter) => letter.charCodeAt(0));
export const u16 = (n) => [(n >> 8) & 0xff, n & 0xff];
export const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];

function varLen(value) {
  const out = [value & 0x7f];
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) out.unshift((rest & 0x7f) | 0x80);
  return out;
}

// ---- events for midiTrack: the bytes of each, and the tick it stands at

/** A key struck and let go: two events. */
export const midiNote = (tick, dur, midi, vel = 80) => [{ tick, bytes: [0x90, midi, vel] }, { tick: tick + dur, bytes: [0x80, midi, 0] }];
export const midiMeta = (tick, type, body) => ({ tick, bytes: [0xff, type, ...varLen(body.length), ...body] });
export const midiTempo = (tick, bpm) => midiMeta(tick, 0x51, u32(Math.round(60e6 / bpm)).slice(1));
export const midiTimeSignature = (tick, num, den) => midiMeta(tick, 0x58, [num, Math.log2(den), 24, 8]);
export const midiKeySignature = (tick, accidentals, minor = 0) => midiMeta(tick, 0x59, [accidentals & 0xff, minor]);

const END_OF_TRACK = [0, 0xff, 0x2f, 0];

/** The body of a track, of events in any order, for midiFile. */
export function midiTrack(events) {
  const rank = (event) => ((event.bytes[0] & 0xf0) === 0x80 ? 0 : 1);
  const sorted = events.map((event, i) => ({ ...event, i })).sort((a, b) => a.tick - b.tick || rank(a) - rank(b) || a.i - b.i);
  const body = [];
  let at = 0;
  for (const { tick, bytes } of sorted) {
    body.push(...varLen(tick - at), ...bytes);
    at = tick;
  }
  return body;
}

/** The bytes of a file with these tracks. */
export function midiFile(tracks, { ppq = 480, format = tracks.length === 1 ? 0 : 1, division = u16(ppq) } = {}) {
  const bytes = [...ascii('MThd'), ...u32(6), ...u16(format), ...u16(tracks.length), ...division];
  for (const body of tracks) bytes.push(...ascii('MTrk'), ...u32(body.length + END_OF_TRACK.length), ...body, ...END_OF_TRACK);
  return Uint8Array.from(bytes);
}

/** A text in a file that is no words of the song: a remark of whoever made it. The app shows none and writes none down. */
export const REMARK = 'zzremarkzz';

/**
 * A small piece in D major, 3/4, at 100 BPM: a tune over held bass notes, in two tracks, with a remark in every bar.
 * @param {{ bars?: number, sung?: boolean }} [options]  `bars`: each number makes another song. `sung`: every beat has a syllable of
 *   verses.js as well
 * @returns {Uint8Array}
 */
export function tuneBytes({ bars = 8, sung = false } = {}) {
  const conductor = [midiTempo(0, 100), midiTimeSignature(0, 3, 4), midiKeySignature(0, 2), midiMeta(0, 0x03, ascii('A small tune'))];
  const right = [midiMeta(0, 0x03, ascii('Right'))];
  const left = [midiMeta(0, 0x03, ascii('Left'))];
  const scale = [74, 76, 78, 79, 81, 83, 85, 86]; // D E F# G A B C# D
  for (let bar = 0; bar < bars; bar++) {
    const at = bar * 1440;
    for (let beat = 0; beat < 3; beat++) {
      right.push(...midiNote(at + beat * 480, 400, scale[(bar + beat * 2) % scale.length]));
      const { text, joins } = SYLLABLES[(bar * 3 + beat) % SYLLABLES.length];
      if (sung) right.push(midiMeta(at + beat * 480, 0x05, [...new TextEncoder().encode(joins ? text : `${text} `)]));
    }
    right.push(midiMeta(at, 0x01, ascii(`${REMARK} ${bar}`)));
    left.push(...midiNote(at, 1400, bar % 2 ? 45 : 50), ...midiNote(at, 1400, bar % 2 ? 57 : 62));
  }
  return midiFile([midiTrack(conductor), midiTrack(right), midiTrack(left)]);
}

/**
 * What the view hands over for a file the person chose. Its `reads` say how often it was read.
 * @param {Uint8Array} bytes
 * @param {string} [name]
 */
export function fileOf(bytes, name = 'My_Tune.mid') {
  const file = { name, size: bytes.byteLength, reads: 0 };
  file.arrayBuffer = () => {
    file.reads += 1;
    return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  };
  return file;
}
