// Standard MIDI File parser: the bytes of a .mid file in, plain data out.
//
// It reads what a piano lesson needs and nothing else: notes with their lengths, the sustain
// pedal, the tempo map, time and key signatures, section markers, and the words that are sung.
// How a file writes words is a matter of its own (lyrics.js): lyric and text events are handed on
// as the bytes they are. Every other kind of text in the file is skipped without being decoded.
//
// The input is treated as hostile. Every read is checked against the end of its chunk, every loop
// moves forward by at least one byte, and nothing is allocated from a length the file merely
// claims, so garbage of any size either parses or throws an Error in time linear in its length.
// No kind of event costs much more than another: a megabyte of names and markers in an encoding
// nobody uses is read about as fast as a megabyte of notes (text is told apart byte by byte, not
// by letting a decoder fail on it, which took seconds for a file full of such text).

const HEADER_TAG = 'MThd';
const TRACK_TAG = 'MTrk';
const WRAP_TAG = 'RIFF';
const WRAP_BYTES = 12; // tag, length and what is wrapped
const WRAPPED_MIDI = 'RMID';
const WRAPPED_FILE = 'data';
const HEADER_BYTES = 14; // tag, length and the three 16-bit fields
const PERCUSSION_CHANNEL = 9; // "channel 10" for people who count channels from 1
const SUSTAIN_CONTROLLER = 64;
const DEFAULT_BPM = 120; // what the MIDI standard assumes until a tempo event says otherwise
const MICROSECONDS_PER_MINUTE = 60e6;

const META_TEXT = 0x01;
const META_TRACK_NAME = 0x03;
const META_LYRIC = 0x05;
const META_MARKER = 0x06;
const META_END_OF_TRACK = 0x2f;
const META_TEMPO = 0x51;
const META_TIME_SIGNATURE = 0x58;
const META_KEY_SIGNATURE = 0x59;
const MAX_DENOMINATOR_POWER = 6; // 64th notes: anything finer is not a time signature anyone writes
// Bytes are made into text this many at a time: as many as may safely be handed to one call.
const TEXT_CHUNK = 8192;
// Texts up to this long are put together a character at a time, which is quicker for the few
// letters of a marker than cutting the bytes out of the file first.
const SHORT_TEXT = 24;

const corrupt = (detail) => new Error(`Corrupt MIDI file: ${detail}.`);
const truncated = (detail) => new Error(`Truncated MIDI file: ${detail}. It may be incomplete: try exporting or downloading it again.`);

/**
 * Parses a Standard MIDI File (format 0 or 1), also one that is wrapped in a RIFF file, as .rmi files are.
 *
 * @param {ArrayBuffer | Uint8Array} bytes  the whole file
 * @returns {{
 *   format: number, ppq: number,
 *   tracks: Array<{ index: number, name: string, channels: number[], isPercussion: boolean,
 *                   notes: Array<{ tick: number, dur: number, midi: number, vel: number, channel: number }>,
 *                   pedal: Array<{ down: number, up: number }>,
 *                   lyrics: Array<{ tick: number, bytes: string }>, texts: Array<{ tick: number, bytes: string }> }>,
 *   tempo: Array<{ tick: number, bpm: number }>,
 *   timeSignatures: Array<{ tick: number, num: number, den: number }>,
 *   keySignatures: Array<{ tick: number, accidentals: number, minor: boolean }>,
 *   markers: Array<{ tick: number, text: string }>,
 *   endTick: number }}
 *
 * - `ppq` is the number of ticks in a quarter note; every `tick` and `dur` is in those ticks.
 * - `tracks` has one entry per track chunk, `index` counting from 0. `channels` lists the channels
 *   (0 to 15) the track's notes are on, ascending; `isPercussion` is true when all of them are on
 *   the percussion channel (9).
 * - `notes` are sorted by tick, then pitch. `dur` is at least 1, `vel` is 1 to 127. A note-on with
 *   velocity 0 is a note-off. Striking a key that is already sounding ends the sounding note there,
 *   and the new note lasts until every note-off owed to that key has arrived; a second note-on at
 *   the very same tick is the same strike. A note-off with nothing to end is ignored, and a note
 *   still sounding at the end of its track ends there.
 * - `pedal` holds the spans the sustain pedal is down (controller 64 at 64 or more), sorted.
 * - `lyrics` are the lyric events (type 5) of the track and `texts` its text events (type 1), in the
 *   order of the file, less those without a byte. `bytes` is what the event holds, blanks and line
 *   breaks among it, as a string of one character for each byte: what they mean is only known when
 *   all of them have been seen (lyrics.js).
 * - `tempo` always starts with an entry at tick 0 (120 BPM when the file gives none) and
 *   `timeSignatures` likewise (4/4). Both are sorted and hold one entry per change. `bpm` is the
 *   roundest number that encodes to the file's microseconds per quarter note, so a file written
 *   at 116 BPM reads back as 116 and not 116.00008.
 * - `keySignatures` (possibly empty): `accidentals` is -7 to 7, negative for flats.
 * - `markers` are the marker meta events (type 6) with their text, in tick order, one of each
 *   where tracks repeat them. Cue points, copyright and the names of instruments are dropped.
 * - Text (a track's `name`, which is the first of its names that is not blank, and the `text` of
 *   a marker) is read as UTF-8 when its bytes are well-formed UTF-8 and as Latin-1 when they are
 *   not. A run of control characters becomes one space, blanks at either end are dropped, and
 *   a marker with nothing left is left out.
 * - `endTick` is the latest end of track, and never before the end of the last note.
 *
 * @throws {Error} with a message a person can act on when the data is not a MIDI file, is
 *   truncated or corrupt, uses SMPTE time division, or is a format 2 file.
 */
export function parseMidi(bytes) {
  const data = unwrapped(toBytes(bytes));
  const header = readHeader(data);
  const found = { tempo: [], timeSignatures: [], keySignatures: [], markers: [] };
  const tracks = [];
  let endTick = 0;
  let pos = header.end;
  while (tracks.length < header.trackCount) {
    if (pos + 8 > data.length) {
      throw truncated(`the header promises ${header.trackCount} track(s) but only ${tracks.length} could be read`);
    }
    const start = pos + 8;
    const end = start + readUint32(data, pos + 4);
    if (end > data.length) throw truncated(`track ${tracks.length + 1} is cut short`);
    // Chunks of any other kind are allowed by the standard and are to be skipped.
    if (readTag(data, pos) === TRACK_TAG) {
      const track = readTrack(data, start, end, tracks.length, found);
      endTick = Math.max(endTick, track.endTick);
      tracks.push(track.result);
    }
    pos = end;
  }
  return {
    format: header.format,
    ppq: header.ppq,
    tracks,
    tempo: changes(found.tempo, (a, b) => a.bpm === b.bpm, { tick: 0, bpm: DEFAULT_BPM }),
    timeSignatures: changes(found.timeSignatures, (a, b) => a.num === b.num && a.den === b.den, { tick: 0, num: 4, den: 4 }),
    keySignatures: changes(found.keySignatures, (a, b) => a.accidentals === b.accidentals && a.minor === b.minor, null),
    markers: distinctMarkers(found.markers),
    endTick,
  };
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('parseMidi needs the bytes of a MIDI file as an ArrayBuffer or a Uint8Array.');
}

// The MIDI file in a RIFF file: what stands in its first chunk with the name "data", or nothing where it has none. Other data as it is.
// The lengths in a RIFF file have their lowest byte first, and a chunk of an odd length is followed by a byte that is not counted.
function unwrapped(data) {
  if (data.length < WRAP_BYTES || readTag(data, 0) !== WRAP_TAG || readTag(data, 8) !== WRAPPED_MIDI) return data;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pos = WRAP_BYTES;
  while (pos + 8 <= data.length && readTag(data, pos) !== WRAPPED_FILE) {
    const length = view.getUint32(pos + 4, true);
    pos += 8 + length + (length % 2);
  }
  return data.subarray(pos + 8);
}

function readTag(data, pos) {
  return String.fromCharCode(data[pos], data[pos + 1], data[pos + 2], data[pos + 3]);
}

function readUint16(data, pos) {
  return data[pos] * 256 + data[pos + 1];
}

function readUint32(data, pos) {
  return readUint16(data, pos) * 65536 + readUint16(data, pos + 2);
}

function readHeader(data) {
  if (data.length < 4 || readTag(data, 0) !== HEADER_TAG) {
    throw new Error('Not a MIDI file: a MIDI file starts with "MThd". Choose a .mid or .midi file.');
  }
  if (data.length < HEADER_BYTES) throw truncated('it ends inside the file header');
  const length = readUint32(data, 4);
  if (length < 6) throw corrupt(`the header is ${length} bytes long instead of at least 6`);
  const format = readUint16(data, 8);
  const trackCount = readUint16(data, 10);
  const division = readUint16(data, 12);
  if (format > 1) {
    throw new Error(`Unsupported MIDI file: format ${format}. Only format 0 (one track) and format 1 (simultaneous tracks) can be read.`);
  }
  if (division & 0x8000) {
    throw new Error(
      'Unsupported MIDI file: it measures time in SMPTE frames. Export it again with a time division in ticks per quarter note.',
    );
  }
  if (division === 0) throw corrupt('the header gives 0 ticks per quarter note');
  return { format, trackCount, ppq: division, end: 8 + length };
}

// Reads one track chunk, data[start..end). Tempo, signatures and markers go to `found`, which is
// shared by all tracks because format 1 files may keep them in any track.
function readTrack(data, start, end, index, found) {
  const where = `track ${index + 1}`;
  let pos = start;
  let tick = 0;
  let status = 0;
  let name = '';
  const notes = [];
  const lyrics = [];
  const texts = [];
  const sounding = new Map(); // channel * 128 + pitch -> { note, depth }
  const pedalDown = new Map(); // channel -> tick the pedal went down
  const pedal = [];

  const need = (count) => {
    if (pos + count > end) throw truncated(`${where} stops in the middle of an event`);
  };
  const readVarLen = () => {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      need(1);
      const byte = data[pos++];
      value = value * 128 + (byte & 0x7f);
      if (byte < 0x80) return value;
    }
    throw corrupt(`a variable-length number in ${where} is longer than four bytes`);
  };
  const readDataByte = () => {
    need(1);
    const byte = data[pos++];
    if (byte > 0x7f) throw corrupt(`${where} has the status byte 0x${byte.toString(16)} where a data byte belongs`);
    return byte;
  };
  const endNote = (note) => {
    note.dur = Math.max(1, tick - note.tick);
  };

  const noteOn = (channel, midi, vel) => {
    const key = channel * 128 + midi;
    const open = sounding.get(key);
    if (open && open.note.tick === tick) {
      // Two voices writing the same strike: one note, owed one more note-off.
      open.note.vel = Math.max(open.note.vel, vel);
      open.depth++;
      return;
    }
    const note = { tick, dur: 1, midi, vel, channel };
    notes.push(note);
    if (open) {
      // A key has to come up before it can be struck again, so the new strike is where the
      // sounding note ends. The key then stays down until every voice has let go of it, which
      // is also right when a sequencer writes the old note's note-off just after the new note-on.
      endNote(open.note);
      open.note = note;
      open.depth++;
    } else {
      sounding.set(key, { note, depth: 1 });
    }
  };
  const noteOff = (channel, midi) => {
    const key = channel * 128 + midi;
    const open = sounding.get(key);
    if (!open || --open.depth > 0) return;
    endNote(open.note);
    sounding.delete(key);
  };
  const sustain = (channel, down) => {
    const since = pedalDown.get(channel);
    if (down && since === undefined) {
      pedalDown.set(channel, tick);
    } else if (!down && since !== undefined) {
      if (tick > since) pedal.push({ down: since, up: tick });
      pedalDown.delete(channel);
    }
  };

  while (pos < end) {
    tick += readVarLen();
    need(1);
    const first = data[pos];
    if (first === 0xff) {
      pos++;
      need(1);
      const type = data[pos++];
      const length = readVarLen();
      need(length);
      const body = pos;
      pos += length;
      if (type === META_END_OF_TRACK) break;
      // The first name that says something is the track's name.
      if (type === META_TRACK_NAME) name = name || decodeText(data, body, pos);
      else if (type === META_LYRIC || type === META_TEXT) {
        if (length > 0) (type === META_LYRIC ? lyrics : texts).push({ tick, bytes: latin1(data, body, pos) });
      } else readMeta(type, data, body, length, tick, found);
    } else if (first === 0xf0 || first === 0xf7) {
      pos++;
      const length = readVarLen();
      need(length);
      pos += length;
    } else {
      // The standard says a meta or system-exclusive event cancels running status. Files that
      // rely on it surviving exist, and keeping it costs a conforming file nothing.
      if (first >= 0xf0) throw corrupt(`${where} has the status byte 0x${first.toString(16)}, which cannot appear in a file`);
      if (first >= 0x80) {
        status = first;
        pos++;
      } else if (status === 0) {
        throw corrupt(`${where} has a data byte before any status byte`);
      }
      const kind = status & 0xf0;
      const channel = status & 0x0f;
      const a = readDataByte();
      // Program change and channel pressure carry one data byte, the rest two.
      const b = kind === 0xc0 || kind === 0xd0 ? 0 : readDataByte();
      if (kind === 0x90 && b > 0) noteOn(channel, a, b);
      else if (kind === 0x80 || kind === 0x90) noteOff(channel, a);
      else if (kind === 0xb0 && a === SUSTAIN_CONTROLLER) sustain(channel, b >= 64);
    }
  }

  // `tick` is now the end of the track: its end-of-track event, or failing that its last event.
  for (const open of sounding.values()) endNote(open.note);
  for (const since of pedalDown.values()) {
    if (tick > since) pedal.push({ down: since, up: tick });
  }
  notes.sort((x, y) => x.tick - y.tick || x.midi - y.midi || x.channel - y.channel);
  const channels = [...new Set(notes.map((note) => note.channel))].sort((x, y) => x - y);
  const lastNoteEnd = notes.reduce((latest, note) => Math.max(latest, note.tick + note.dur), 0);
  return {
    endTick: Math.max(tick, lastNoteEnd),
    result: {
      index,
      name,
      channels,
      isPercussion: channels.length > 0 && channels.every((channel) => channel === PERCUSSION_CHANNEL),
      notes,
      pedal: mergeSpans(pedal),
      lyrics,
      texts,
    },
  };
}

// Events with a wrong length or an impossible value are skipped rather than fatal: the notes
// around them are still good. The event's `length` bytes start at data[at].
function readMeta(type, data, at, length, tick, found) {
  if (type === META_TEMPO && length >= 3) {
    const microseconds = data[at] * 65536 + data[at + 1] * 256 + data[at + 2];
    if (microseconds > 0) found.tempo.push({ tick, bpm: roundestBpm(microseconds) });
  } else if (type === META_TIME_SIGNATURE && length >= 2) {
    if (data[at] > 0 && data[at + 1] <= MAX_DENOMINATOR_POWER) found.timeSignatures.push({ tick, num: data[at], den: 2 ** data[at + 1] });
  } else if (type === META_KEY_SIGNATURE && length >= 2) {
    const accidentals = data[at] > 127 ? data[at] - 256 : data[at];
    if (accidentals >= -7 && accidentals <= 7) found.keySignatures.push({ tick, accidentals, minor: data[at + 1] === 1 });
  } else if (type === META_MARKER) {
    const text = decodeText(data, at, at + length);
    if (text) found.markers.push({ tick, text });
  }
}

// A file stores the tempo as whole microseconds per quarter note, so the 116 BPM its author
// typed comes back as 116.00008. The author's number is the one with the fewest decimals that
// still encodes to the same microseconds.
function roundestBpm(microseconds) {
  const exact = MICROSECONDS_PER_MINUTE / microseconds;
  for (let scale = 1; scale <= 1e6; scale *= 10) {
    const rounded = Math.round(exact * scale) / scale;
    if (rounded > 0 && Math.round(MICROSECONDS_PER_MINUTE / rounded) === microseconds) return rounded;
  }
  return exact;
}

// The text in data[start..end), cleaned up: control characters are spaces, and the space at
// either end is dropped. Names and markers are UTF-8 in files written this century and Latin-1
// in most older ones, so bytes that are not well-formed UTF-8 are read as Latin-1.
function decodeText(data, start, end) {
  let ascii = true;
  let controls = false;
  for (let i = start; i < end; i++) {
    const byte = data[i];
    if (byte >= 0x80) ascii = false;
    else if (byte < 0x20 || byte === 0x7f) controls = true;
  }
  // ASCII reads the same either way, and is not worth a decoder.
  let text;
  if (ascii || !isUtf8(data, start, end)) text = latin1(data, start, end);
  else {
    try {
      text = utf8Decoder().decode(data.subarray(start, end));
    } catch {
      // isUtf8 goes by the decoder's own rule. Should a decoder ever refuse what it lets through,
      // the text is Latin-1 like any other that is not UTF-8: no text makes a file unreadable.
      text = latin1(data, start, end);
    }
  }
  // A control character is one byte in either encoding, so the bytes have said whether there is any.
  return (controls ? text.replace(/[\u0000-\u001f\u007f]+/g, ' ') : text).trim();
}

// One decoder for every text: making one costs more than decoding a marker with it. It is made
// when the first text needs it, so that loading this module asks nothing of where it is loaded.
let decoder = null;
function utf8Decoder() {
  decoder = decoder || new TextDecoder('utf-8', { fatal: true });
  return decoder;
}

// Whether data[start..end) is well-formed UTF-8: what a decoder that refuses everything else
// accepts, found out without making it refuse (a refusal is an exception, and a file can hold
// hundreds of thousands of texts that earn one). Well-formed means the shortest form of each
// character, no surrogates and nothing above U+10FFFF, which leaves a range for the second byte
// that depends on the first.
function isUtf8(data, start, end) {
  let i = start;
  while (i < end) {
    const lead = data[i];
    if (lead < 0x80) {
      i++;
      continue;
    }
    let more;
    let low = 0x80;
    let high = 0xbf;
    if (lead >= 0xc2 && lead <= 0xdf) more = 1;
    else if (lead >= 0xe0 && lead <= 0xef) {
      more = 2;
      if (lead === 0xe0) low = 0xa0;
      else if (lead === 0xed) high = 0x9f;
    } else if (lead >= 0xf0 && lead <= 0xf4) {
      more = 3;
      if (lead === 0xf0) low = 0x90;
      else if (lead === 0xf4) high = 0x8f;
    } else return false;
    if (i + more >= end || data[i + 1] < low || data[i + 1] > high) return false;
    for (let k = 2; k <= more; k++) if ((data[i + k] & 0xc0) !== 0x80) return false;
    i += more + 1;
  }
  return true;
}

// data[start..end) with every byte the character of that number.
function latin1(data, start, end) {
  let text = '';
  if (end - start <= SHORT_TEXT) {
    for (let i = start; i < end; i++) text += String.fromCharCode(data[i]);
    return text;
  }
  for (let from = start; from < end; from += TEXT_CHUNK) {
    text += String.fromCharCode.apply(null, data.subarray(from, Math.min(end, from + TEXT_CHUNK)));
  }
  return text;
}

// Sorted, non-overlapping pedal spans. Spans that merely touch stay apart: lifting the pedal and
// pressing it again in the same tick is how a pianist clears the harmony, and it matters later.
function mergeSpans(spans) {
  const merged = [];
  for (const span of spans.sort((a, b) => a.down - b.down || a.up - b.up)) {
    const last = merged[merged.length - 1];
    if (last && span.down < last.up) last.up = Math.max(last.up, span.up);
    else merged.push(span);
  }
  return merged;
}

// Markers in tick order. Notation programs repeat them in every track; one copy of each is enough.
function distinctMarkers(markers) {
  // The sort is stable, so markers at one tick keep their order in the file.
  markers.sort((a, b) => a.tick - b.tick);
  const distinct = [];
  // The texts met at the tick in hand, once there is more than one marker at it: mostly there is
  // one, and a file with a marker on every tick must not pay for a set at each.
  let texts = null;
  for (let i = 0; i < markers.length; i++) {
    const marker = markers[i];
    if (i === 0 || markers[i - 1].tick !== marker.tick) {
      texts = null;
      distinct.push(marker);
      continue;
    }
    if (texts === null) texts = new Set([markers[i - 1].text]);
    if (texts.has(marker.text)) continue;
    texts.add(marker.text);
    distinct.push(marker);
  }
  return distinct;
}

// Turns the events of one kind into a list of changes: sorted, the later of two events at one
// tick wins, and an event that repeats the value already in force is dropped. `initial`, when
// given, is the value in force at tick 0 until the file says otherwise.
function changes(events, same, initial) {
  const out = initial ? [initial] : [];
  // The sort is stable, so events at one tick keep their order in the file.
  for (const event of events.sort((a, b) => a.tick - b.tick)) {
    if (out.length && out[out.length - 1].tick === event.tick) out.pop();
    if (!out.length || !same(out[out.length - 1], event)) out.push(event);
  }
  return out;
}
