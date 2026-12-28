// Unit tests for the notation: what is written on the staves for a chart.
// Run with: node --test piano/tests/notation.test.mjs
//
// Most of it rests on a reader (read, below), which takes what is on the paper as somebody at the piano
// does and gives back which keys are struck where and for how long. It shares nothing with the module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { buildChart } from '../chart.js';
import { parseMidi } from '../midifile.js';
import { QUARTER, notate, placeOnStaff, strayNote } from '../notation.js';
import { songBars, songFromMidi } from '../song.js';
import { keyFromSignature, noteName, transposeKey } from '../theory.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const PPQ = 480;
const UNIT = PPQ / 24; // ticks
const SIXTEENTH = 6; // units
const HANDS = ['R', 'L'];

// ------------------------------------------------------------- songs

// A Song at 120 BPM in 4/4 from notes written as [tick, dur, midi, hand].
function makeSong(notes, extra = {}) {
  const list = notes.map(([tick, dur, midi, hand, vel = 80]) => ({ tick, dur, midi, hand, vel }));
  list.sort((a, b) => a.tick - b.tick || a.midi - b.midi || (a.hand === b.hand ? 0 : a.hand === 'L' ? -1 : 1));
  return {
    id: 'test',
    title: 'Test',
    artist: '',
    credit: '',
    ppq: PPQ,
    tempo: [{ tick: 0, bpm: 120 }],
    timeSignatures: [{ tick: 0, num: 4, den: 4 }],
    key: null,
    sections: [{ label: 'Song', tick: 0 }],
    notes: list,
    pedal: [],
    chords: [],
    endTick: list.reduce((end, note) => Math.max(end, note.tick + note.dur), 0),
    ...extra,
  };
}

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

// A whole song: The Entertainer, in D flat major, with one beat before its first bar.
const SONG = songFrom(readFileSync(SONG_FILE));

// ------------------------------------------------------------- the reader

const NATURALS = [0, 2, 4, 5, 7, 9, 11]; // C D E F G A B in semitones above C
const ALTERS = { doubleFlat: -2, flat: -1, natural: 0, sharp: 1, doubleSharp: 2 };
const BOTTOM_LINE = { G: 2, F: -10 }; // the lowest line of the staff: E4 and G2
const same = (a, b) => Math.abs(a - b) < 1e-6;
const letterOf = (line) => ((line % 7) + 7) % 7;

// The letters a signature alters, by letter (0 for C): flats come in the order B E A D G C F, sharps the other way round.
function signatureOf(count) {
  const altered = new Array(7).fill(0);
  const order = [6, 2, 5, 1, 4, 0, 3];
  const letters = count < 0 ? order.slice(0, -count) : order.reverse().slice(0, count);
  for (const letter of letters) altered[letter] = Math.sign(count);
  return altered;
}

// How long a written value lasts, in units.
function lengthOf({ value, dots, tuplet }) {
  const full = (4 * QUARTER) / value;
  const dotted = full * [1, 1.5, 1.75][dots];
  return tuplet ? (dotted * tuplet.den) / tuplet.num : dotted;
}

// Reads the staves as a musician does and returns what is struck on each: { R, L }, lists of { at, length, midi, step, grace,
// rolled, inTuplet } in order, with places in units from the first beat that is written. On the way it checks that the bars
// add up, that no sign, tie, beam or bracket hangs in the air, and that what is read is what `midi` claims.
function read(notation) {
  const struck = { R: [], L: [] };
  const signature = signatureOf(notation.signature);
  const tied = { R: [], L: [] }; // the ties that have not arrived yet
  let metre = null;
  let origin = -notation.measures[0].start;
  for (const measure of notation.measures) {
    const { number, num, den, length, start } = measure;
    const where = (hand, text) => `bar ${number}, ${hand === 'R' ? 'right' : 'left'} hand: ${text}`;
    if (measure.newMetre) metre = `${num}/${den}`;
    assert.equal(`${num}/${den}`, metre, `bar ${number} has another metre, and no time signature says so`);
    // A bar with an odd number of 64ths is a 64th longer on paper.
    const full = (4 * QUARTER * num) / den;
    assert.ok(length >= full && length < full + 3, `bar ${number} of ${num}/${den} has ${length} units`);
    const tuplets = new Map();
    const places = [];
    for (const hand of HANDS) {
      const { clef, octave, voices } = measure.staves[hand];
      assert.ok(['G', 'F'].includes(clef) && [0, 1, -1].includes(octave), where(hand, `clef ${clef}, octave ${octave}`));
      assert.ok(voices.length === 1 || voices.length === 2, where(hand, `${voices.length} voices`));
      assert.deepEqual(voices.map((voice) => voice.stems), voices.length === 1 ? ['free'] : ['up', 'down']);
      const chords = [];
      const silent = [];
      voices.forEach(({ events }, voice) => {
        let at = start;
        for (const event of events) {
          const told = where(hand, `at ${at}`);
          assert.ok(same(event.at, at), `${told}: an event claims to be at ${event.at}`);
          at = event.at;
          places.push(at);
          assert.ok([1, 2, 4, 8, 16, 32].includes(event.value), `${told}: value ${event.value}`);
          assert.ok([0, 1, 2].includes(event.dots), `${told}: ${event.dots} dots`);
          const isBarRest = event.kind === 'rest' && events.length === 1 && event.value === 1;
          const lasts = event.grace ? 0 : isBarRest ? length - start : lengthOf(event);
          assert.ok(same(event.length, lasts), `${told}: length ${event.length} where ${lasts} is written`);
          if (event.kind === 'rest') {
            assert.deepEqual(event.notes, [], told);
            const isStruck = event.step >= 0 || event.beam >= 0 || event.rolled || event.grace || event.short;
            assert.ok(!isStruck, `${told}: a rest that is struck`);
            assert.ok(!event.hidden || voices.length === 2, `${told}: a hidden rest in the only voice`);
            if (!event.hidden) silent.push([at, at + lasts]);
          } else {
            assert.ok(event.notes.length > 0 && !event.hidden, told);
            const isWhole = !event.grace && event.notes.every((note) => !note.tieFrom && !note.tieTo);
            assert.ok(!event.short || (isWhole && event.value >= 8 && event.dots === 0), `${told}: a dot that says nothing`);
            chords.push({ event, voice, at, end: at + lasts });
          }
          at += lasts;
        }
        assert.ok(same(at, length), where(hand, `a voice ends at ${at} of ${length}`));
        checkBeams(events, where(hand, 'beams'));
        for (const { tuplet, length: lasts, grace } of events) {
          if (!tuplet || grace) continue;
          const known = tuplets.get(tuplet.id) ?? { num: tuplet.num, den: tuplet.den, sum: 0, events };
          const isOne = known.num === tuplet.num && known.den === tuplet.den && known.events === events;
          assert.ok(isOne, where(hand, 'two tuplets with one id'));
          known.sum += lasts;
          tuplets.set(tuplet.id, known);
        }
      });
      // Where nobody plays, a rest says so.
      let quiet = start;
      const covers = [...silent, ...chords.map(({ at, end }) => [at, end])].sort((a, b) => a[0] - b[0]);
      for (const [from, to] of covers) {
        assert.ok(from <= quiet + 1e-6, where(hand, `nothing is written from ${quiet} to ${from}`));
        quiet = Math.max(quiet, to);
      }
      assert.ok(same(quiet, length), where(hand, `nothing is written after ${quiet}`));

      // The notes, in the order they are read: what stands at one place together, but for grace notes, which come before it.
      chords.sort((a, b) => a.at - b.at || b.event.grace - a.event.grace);
      const signs = new Map(); // by line: what the signs of this bar say
      for (let i = 0; i < chords.length; ) {
        const first = chords[i++];
        const together = [first];
        const joins = ({ at, event }) => same(at, first.at) && !event.grace && !first.event.grace;
        while (i < chords.length && joins(chords[i])) together.push(chords[i++]);
        const written = together.flatMap(({ event, voice, at, end }) => (
          event.notes.map((note) => ({ note, event, voice, at: origin + at, end: origin + end }))
        ));
        const readings = written.map(({ note, voice, at }) => {
          const { line, sign, tieFrom } = note;
          if (tieFrom) {
            // A tie goes on in its voice, if that is still there; of two on one line the shorter tie comes first, then the lower note.
            const ties = tied[hand].filter((other) => other.line === line && same(other.end, at));
            ties.sort((a, b) => (a.voice !== voice) - (b.voice !== voice) || b.at - a.at || a.alter - b.alter);
            const from = tied[hand].indexOf(ties[0]);
            assert.ok(from >= 0, where(hand, `a tie comes from nowhere at ${at - origin}`));
            assert.equal(sign, null, where(hand, 'a note that is held has a sign'));
            const [source] = tied[hand].splice(from, 1);
            return { alter: source.alter, sound: source.sound };
          }
          const twins = written.filter((other) => other.note.line === line && !other.note.tieFrom);
          assert.ok(sign || twins.length === 1, where(hand, 'two notes on one line, and no sign says which is which'));
          if (sign) return { alter: ALTERS[sign], sound: null };
          assert.notEqual(signs.get(line), 'both', where(hand, 'a note after two signs on its line has none'));
          return { alter: signs.get(line) ?? signature[letterOf(line)], sound: null };
        });
        written.forEach(({ note, event, voice, at, end }, k) => {
          const { line, sign, courtesy, tieFrom, tieTo, midi } = note;
          const { alter } = readings[k];
          const told = where(hand, `at ${at - origin}`);
          // Down from the staff and up again: what the place on the staff is called in this clef, and 8va or 8vb.
          const onStaff = line - 7 * octave - BOTTOM_LINE[clef];
          const heard = onStaff + BOTTOM_LINE[clef] + 7 * octave;
          const key = 12 * (Math.floor(heard / 7) + 5) + NATURALS[letterOf(heard)] + alter;
          assert.equal(key, midi, `${told}: the note on the paper is another key`);
          if (sign) {
            const others = written.filter((other) => other.note.line === line && other.note.sign && other.note.sign !== sign);
            const said = signs.get(line) ?? signature[letterOf(line)];
            const onlyReminds = said === alter && others.length === 0;
            assert.equal(courtesy, onlyReminds, `${told}: a sign that ${courtesy ? 'only reminds does more' : 'does nothing'}`);
            signs.set(line, others.length ? 'both' : alter);
          } else {
            assert.equal(courtesy, false, told);
          }
          const last = k > 0 && written[k - 1].event === event ? written[k - 1].note.midi : -1;
          assert.ok(midi > last, `${told}: the notes of a chord are not in order`);
          let { sound } = readings[k];
          if (sound) {
            assert.equal(event.step, -1, `${told}: what is held on has a step`);
            sound.length = end - sound.at;
            sound.inTuplet = event.tuplet !== null;
          } else {
            // With a staccato dot it is held for half of its value.
            const { step, grace, rolled, tuplet, short } = event;
            sound = { at, length: (end - at) / (short ? 2 : 1), midi, step, grace, rolled, inTuplet: tuplet !== null };
            struck[hand].push(sound);
          }
          if (tieTo) tied[hand].push({ line, alter, voice, at, end, sound });
          assert.ok(!tieFrom || event.notes.every((other) => other.tieFrom), `${told}: a chord is half struck and half held`);
        });
        const late = tied[hand].filter((tie) => tie.end < origin + together[0].at - 1e-6);
        assert.deepEqual(late.map((tie) => tie.line), [], where(hand, `a tie leads nowhere before ${together[0].at}`));
      }
      const lost = tied[hand].filter((tie) => tie.end < origin + length - 1e-6);
      assert.equal(lost.length, 0, where(hand, 'a tie leads nowhere'));
    }
    // Columns are made of what has one place, in both staves: that has to be the same number.
    places.sort((a, b) => a - b);
    const isClear = places.every((at, i) => i === 0 || at === places[i - 1] || at > places[i - 1] + 1e-6);
    assert.ok(isClear, `bar ${number}: one place has two numbers`);
    for (const [id, { num, den, sum }] of tuplets) {
      const unit = sum / den;
      assert.ok([3, 6, 12, 24, 48].some((value) => same(unit, value)), `bar ${number}: tuplet ${id} of ${num} in ${den} lasts ${sum}`);
    }
    origin += length;
  }
  assert.equal(tied.R.length + tied.L.length, 0, 'a tie leads out of the piece');
  return struck;
}

// A beam goes over two notes or more, all of them shorter than a quarter, with no rest and no longer note between them.
function checkBeams(events, told) {
  const notes = events.filter((event) => !event.grace);
  const beams = new Map();
  notes.forEach(({ beam }, i) => {
    if (beam >= 0) beams.set(beam, [...(beams.get(beam) ?? []), i]);
  });
  for (const [beam, members] of beams) {
    assert.ok(members.length > 1, `${told}: beam ${beam} has one note`);
    assert.equal(members[members.length - 1] - members[0], members.length - 1, `${told}: beam ${beam} is broken`);
    for (const i of members) assert.ok(notes[i].kind === 'chord' && notes[i].value >= 8, `${told}: beam ${beam} over a ${notes[i].value}`);
  }
  for (const event of events) if (event.grace) assert.equal(event.beam, -1, told);
}

// ------------------------------------------------------------- what was read against the chart

// Checks that what the reader found is the chart: every key of every step once, with its step, at its place, and held as
// long as in the chart; and the same, without a step, for the hand that is not practised. Places are units from the first
// tick. `off` is how far a place may be from where it was: not at all in a file that was written. An end may be less than a
// sixteenth away, and a long note that is let go a little early is written full. `values` has the units that a note is worth on paper,
// by its hand, tick and key: where the file holds its keys for a share of that, one is as good as the other. `early` is the share of a
// written length that may be silent, where people play. Returns how many keys had to be let go before their time.
function checkAgainst(chart, struck, { off = 0, loose = SIXTEENTH, values = new Map(), early = 0 } = {}) {
  const perTick = QUARTER / chart.song.ppq;
  const barAt = (tick) => chart.bars.reduce((found, bar) => (bar.tick <= tick ? bar.number : found), chart.bars[0].number);
  const wanted = { R: [], L: [] };
  for (const { index, notes } of chart.steps) {
    for (const hand of HANDS) {
      // A rolled chord stands where it begins.
      const own = notes.filter((note) => note.hand === hand);
      const ticks = own.map((note) => note.tick);
      for (const note of own) wanted[hand].push({ ...note, step: index, from: Math.min(...ticks), rolled: new Set(ticks).size > 1 });
    }
  }
  for (const group of chart.together(chart.context)) {
    // What is struck together is one chord, and a key is in it once.
    const chord = new Map();
    for (const note of group) {
      const twin = chord.get(note.midi);
      if (twin) twin.dur = Math.max(twin.dur, note.tick + note.dur - twin.tick);
      else chord.set(note.midi, { ...note, step: -1, from: group[0].tick });
    }
    wanted[group[0].hand].push(...chord.values());
  }
  // Two steps are never at one place, unless the first is a grace note, or each hand has one of them and people play.
  const byIndex = chart.steps.map(() => []);
  for (const hand of HANDS) for (const sound of struck[hand]) if (sound.step >= 0) byIndex[sound.step].push({ ...sound, hand });
  byIndex.forEach((sounds, i) => {
    assert.ok(new Set(sounds.map(({ at }) => barAt(at / perTick + 1e-3))).size < 2, `step ${i} is written on both sides of a bar line`);
  });
  for (let i = 1; i < byIndex.length; i++) {
    for (const a of byIndex[i - 1]) {
      const isChord = off > 0 && byIndex[i].every((b) => a.hand !== b.hand);
      const isBefore = byIndex[i].every((b) => a.at < b.at - 1e-6 || ((a.grace || isChord) && same(a.at, b.at)));
      assert.ok(isBefore, `step ${i - 1}, at ${a.at}, is not written before step ${i}`);
    }
  }
  let shortened = 0;
  const { tick: lastTick, num, den } = chart.bars[chart.bars.length - 1];
  const barLines = [...chart.bars.map(({ tick }) => tick * perTick), lastTick * perTick + (4 * QUARTER * num) / den];
  for (const hand of HANDS) {
    const list = wanted[hand].map((note) => {
      const raw = note.tick * perTick;
      const end = raw + note.dur * perTick;
      return { ...note, raw, end, full: Math.max(end, raw + (values.get(`${hand} ${note.tick} ${note.midi}`) ?? 0)) };
    });
    const later = new Map();
    for (let i = list.length - 1; i >= 0; i--) {
      // A key that is struck again has come up before.
      list[i].end = Math.min(list[i].end, later.get(list[i].midi) ?? Infinity);
      list[i].full = Math.min(list[i].full, later.get(list[i].midi) ?? Infinity);
      later.set(list[i].midi, list[i].raw);
    }
    const found = struck[hand];
    assert.equal(found.length, list.length, `${hand}: ${found.length} keys are written, ${list.length} are in the chart`);
    // A key is struck once in a step. (In a file somebody has played, the keys of a chord come in any order.)
    const byStep = (a, b) => a.step - b.step || a.midi - b.midi;
    const byTick = (a, b) => a.step - b.step || a.tick - b.tick || a.midi - b.midi;
    const practised = chart.hands === 'both' || (chart.hands === 'right') === (hand === 'R');
    const told = (note) => `${hand} key ${note.midi} in bar ${barAt(note.tick)}, at tick ${note.tick}`;
    // Strikes of the hand that is not practised that lie within a 64th of one another are one chord, or belong to the chord of a step.
    // Up to three grace notes stand where the note after them does, less than a sixteenth for each behind the place they were played at.
    const isNear = ({ at, grace }, from, more) => (
      at - from >= -off - more - 1e-6 && at - from <= off + more + (off && grace ? 12 : 0) + 1e-6
    );
    const pairs = [];
    const left = [...found].sort(practised ? byStep : (a, b) => a.at - b.at || a.midi - b.midi);
    for (const note of [...list].sort(practised ? byStep : byTick)) {
      let i = 0;
      if (!practised) i = left.findIndex((other) => other.midi === note.midi && isNear(other, note.from * perTick, 1.5));
      assert.ok(i >= 0 && left[i], `${told(note)} is not written`);
      pairs.push([note, ...left.splice(i, 1)]);
    }
    for (const [note, sound] of pairs) {
      assert.equal(sound.midi, note.midi, `${told(note)} is written as ${sound.midi}`);
      assert.equal(sound.step, practised ? note.step : -1, `${told(note)} belongs to another step`);
      const from = note.from * perTick;
      assert.ok(isNear(sound, from, practised ? 0 : 1.5), `${told(note)} is written at ${sound.at}, not ${from}`);
      if (practised && !off) assert.equal(sound.rolled, note.rolled, `${told(note)}: rolled`);
      const end = sound.at + sound.length;
      const lasts = note.end - note.raw;
      const allowed = Math.max(loose, sound.inTuplet ? 8 : 0, end > note.end ? lasts / 8 : 0) + off;
      if (Math.abs(end - note.end) < allowed + 1e-6 || Math.abs(end - note.full) < allowed + 1e-6) continue;
      if (end < note.end) {
        // Let go too soon: only for something that is struck there, and only a key that would need a third voice, since at some time
        // while it sounds two others do as well.
        // (A key of its own chord that is held longer needs a voice as well.)
        const others = pairs.filter(([other]) => other.from !== note.from || other.full > note.full + off);
        const isCrowded = (at) => {
          const sounding = others.filter(([other]) => other.from * perTick <= at + 1e-6 && other.full > at - off + 1e-6);
          return new Set(sounding.map(([other]) => other.from)).size > 1;
        };
        const isStruck = others.some(([, its]) => same(its.at, end));
        const times = others.map(([other]) => other.from * perTick).filter((at) => at > from && at < note.full);
        assert.ok(isStruck && [from, ...times].some(isCrowded), `${told(note)} is held up to ${end}, not ${note.end}`);
        shortened++;
      } else if (end - note.end <= early * sound.length + off) {
        // Let go early: it is written up to the next thing that is struck, or to the bar line.
        const isMet = pairs.some(([, its]) => same(its.at, end)) || barLines.some((place) => same(place, end));
        assert.ok(isMet, `${told(note)} is held up to ${end}, where nothing is, and not ${note.end}`);
      } else {
        // Held too long: only where the other hand takes the key over from a chord that goes on.
        const chord = pairs.filter(([, its]) => same(its.at, sound.at)).map(([other]) => other.full);
        const taken = struck[hand === 'R' ? 'L' : 'R'].some((other) => other.midi === note.midi && Math.abs(other.at - note.end) < 3 + off);
        const least = end - loose - off - early * sound.length;
        assert.ok(taken && Math.max(...chord) > least, `${told(note)} is held up to ${end}, not ${note.end}`);
      }
    }
  }
  return shortened;
}

// ------------------------------------------------------------- the rules of good notation

// How weak a place of a bar is: 0 for the bar line, then more for the middle of the bar, for the beats and for what lies between
// them. The eighths of a beat of three are two degrees weaker than the beat, since nothing that starts or ends there may hide it.
// null for metres of five and seven, whose groups are not always the same.
function weakness(num, den) {
  const bar = (96 * num) / den;
  const steps = {
    '4/4': [bar, 48, 24, 12, 6, 3],
    '2/2': [bar, 48, 24, 12, 6, 3],
    '2/4': [bar, 24, 12, 6, 3],
    '3/4': [bar, 24, 12, 6, 3],
    '3/8': [bar, bar, 12, 6, 3],
    '6/8': [bar, 36, 36, 12, 6, 3],
    '9/8': [bar, 36, 36, 12, 6, 3],
    '12/8': [bar, 72, 36, 36, 12, 6, 3],
  }[`${num}/${den}`];
  return steps ? (at) => steps.findIndex((step) => at % step === 0) : null;
}

const VALUES = new Set([1, 2, 4, 8, 16, 32].flatMap((value) => [96 / value, 144 / value]));

// Checks what makes notation easy to read, said once more and in another way than in the module: no value hides a beat, no rest
// lies across one, nothing is tied that could be one note, beams go by the beat, there are two voices only where two things
// are held at once, and no key goes on in one of them where the other strikes it. Returns how many events it has looked at.
function checkStyle(notation) {
  let looked = 0;
  for (const { number, num, den, length, start, staves } of notation.measures) {
    const weak = weakness(num, den);
    if (!weak) continue;
    const isThrees = num % 3 === 0 && den === 8;
    const beat = isThrees ? 36 : 24;
    const inside = (from, to) => Array.from({ length: Math.max(0, Math.ceil((to - from) / 3) - 1) }, (_, i) => weak(from + 3 * (i + 1)));
    // A value goes over one place at most that is stronger than the weaker of its ends, and over none that is much stronger.
    const mayBeOne = (from, to) => {
      const weaker = Math.max(weak(from), weak(to));
      const stronger = inside(from, to).filter((place) => place < weaker);
      return VALUES.has(to - from) && stronger.length < 2 && stronger.every((place) => place === weaker - 1);
    };
    // Nothing as strong as either end lies inside a rest; two thirds of a beat of three are the exception, at its start.
    const mayBeRest = (from, to) => {
      const isTwoThirds = isThrees && to - from === 24 && from % 36 === 0;
      return isTwoThirds || inside(from, to).every((place) => place > Math.max(weak(from), weak(to)));
    };
    for (const hand of HANDS) {
      const { voices } = staves[hand];
      const told = (at, text) => `bar ${number} (${num}/${den}), ${hand} at ${at}: ${text}`;
      const chords = voices.map((voice) => voice.events.filter(({ kind, grace }) => kind === 'chord' && !grace));
      chords.forEach((own, v) => own.forEach(({ at, notes }) => {
        for (const { midi } of notes.filter((note) => !note.tieFrom)) {
          const isHeld = ({ at: from, length: lasts, notes: held }) => from + lasts > at + 1e-6
            && held.some((note) => note.midi === midi && (from < at - 1e-6 || (note.tieFrom && from < at + 1e-6)));
          assert.ok(!chords[1 - v]?.some(isHeld), told(at, `${midi} is struck and goes on`));
        }
      }));
      for (const voice of voices) {
        const events = voice.events.filter((event) => !event.grace);
        events.forEach(({ kind, at, length: lasts, value, dots, tuplet, short, notes }, i) => {
          looked++;
          const to = at + lasts;
          const next = events[i + 1];
          if (tuplet) return;
          if (kind === 'rest') {
            const isBar = events.length === 1 && start === 0;
            assert.ok(isBar || mayBeRest(at, to), told(at, `a rest of ${lasts}`));
            return;
          }
          assert.ok(mayBeOne(at, to), told(at, `a note of ${lasts} hides a beat`));
          // What is let go in its middle is one value with a dot, not half of it and a rest, wherever there is room for that and the hand
          // does not go on meanwhile in its other voice. Behind a rest there is room only where there would be for a rest as well.
          const isOneWithDot = (until) => {
            const isIn = (event) => event.at >= (at + until) / 2 && event.at < until && event.notes.some(({ tieFrom }) => !tieFrom);
            return !chords.flat().some(isIn) && (events[i - 1]?.kind === 'rest' ? mayBeRest : mayBeOne)(at, until);
          };
          if (short && value === 8) assert.ok(isOneWithDot(to), told(at, `${lasts} with a dot`));
          const isLoose = value >= 16 && dots === 0 && notes.every((note) => !note.tieFrom && !note.tieTo);
          if (isLoose && next?.kind === 'rest' && !next.tuplet && next.length === lasts) {
            assert.ok(!isOneWithDot(to + lasts), told(at, `${lasts} and a rest as long could be one note with a dot`));
          }
          const isSame = (note, k) => note.tieFrom && notes[k].tieTo && note.midi === notes[k].midi;
          const goesOn = next?.kind === 'chord' && !next.tuplet && next.notes.length === notes.length && next.notes.every(isSame);
          if (goesOn) assert.ok(!mayBeOne(at, to + next.length), told(at, `${lasts} and ${next.length} are tied and could be one note`));
        });
        // What belongs to one beat hangs together and nothing else does, but for eighths by themselves in one half of the bar,
        // and in the whole of it in 3/4.
        const isShort = ({ kind, value }) => kind === 'chord' && value >= 8;
        const lastsOf = (id) => events.reduce((sum, { tuplet, length: lasts }) => sum + (tuplet?.id === id ? lasts : 0), 0);
        const isLong = ({ tuplet }) => tuplet && lastsOf(tuplet.id) > QUARTER + 1e-6;
        const isWaltz = num === 3 && den === 4;
        const halfOf = ({ at }) => (isWaltz ? 0 : Math.floor(at / 48));
        const isPlain = ({ value, dots, tuplet }) => value === 8 && dots === 0 && !tuplet;
        for (let i = 1; i < events.length; i++) {
          const [a, b] = [events[i - 1], events[i]];
          if (!isShort(a) || !isShort(b) || isLong(a) || isLong(b)) continue;
          const isOneBeat = Math.floor(a.at / beat + 1e-6) === Math.floor(b.at / beat + 1e-6);
          const inHalf = events.filter((event) => isShort(event) && halfOf(event) === halfOf(a));
          const isOneHalf = !isThrees && (num !== 3 || isWaltz) && halfOf(a) === halfOf(b) && inHalf.every(isPlain);
          const isBeamed = a.beam >= 0 && a.beam === b.beam;
          assert.equal(isBeamed, isOneBeat || isOneHalf, told(b.at, isBeamed ? 'a beam goes on into another beat' : 'a beam is broken'));
        }
      }
      if (voices.length === 1) continue;
      const [upper, lower] = voices.map(({ events }) => events.filter(({ kind }) => kind === 'chord'));
      const isMet = upper.some((a) => lower.some((b) => a.at === b.at || (a.at < b.at + b.length && b.at < a.at + a.length)));
      assert.ok(isMet, told(start, `two voices where one would do, of ${length}`));
    }
  }
  return looked;
}

// ------------------------------------------------------------- the form of it

test('a pickup and a bar, field by field', () => {
  const song = songOf({ metres: [[1, 4], [4, 4]], key: [-1, false], R: 'A4:24 B4+D5:36 C5:12 r:48', L: 'r:24 F3:120' });
  const chord = { kind: 'chord', dots: 0, tuplet: null, beam: -1, rolled: false, grace: false, short: false, hidden: false };
  const rest = { ...chord, kind: 'rest', notes: [], step: -1 };
  const note = { sign: null, courtesy: false, tieFrom: false, tieTo: false };
  const alone = (events) => [{ stems: 'free', events }];
  assert.deepEqual(notate(buildChart(song)), {
    signature: -1,
    swing: 0,
    measures: [
      {
        number: 0, tick: 0, num: 4, den: 4, length: 96, start: 72, newMetre: true,
        staves: {
          R: {
            clef: 'G',
            octave: 0,
            voices: alone([{ ...chord, at: 72, length: 24, value: 4, step: 0, notes: [{ ...note, midi: 69, line: 5 }] }]),
          },
          L: { clef: 'F', octave: 0, voices: alone([{ ...rest, at: 72, length: 24, value: 4 }]) },
        },
      },
      {
        number: 1, tick: 480, num: 4, den: 4, length: 96, start: 0, newMetre: false,
        staves: {
          R: {
            clef: 'G',
            octave: 0,
            voices: alone([
              {
                ...chord, at: 0, length: 36, value: 4, dots: 1, step: 1,
                notes: [{ ...note, midi: 71, line: 6, sign: 'natural' }, { ...note, midi: 74, line: 8 }],
              },
              { ...chord, at: 36, length: 12, value: 8, step: 2, notes: [{ ...note, midi: 72, line: 7 }] },
              { ...rest, at: 48, length: 48, value: 2 },
            ]),
          },
          L: {
            clef: 'F',
            octave: 0,
            voices: alone([{ ...chord, at: 0, length: 96, value: 1, step: 1, notes: [{ ...note, midi: 53, line: -4, tieTo: true }] }]),
          },
        },
      },
      {
        number: 2, tick: 2400, num: 4, den: 4, length: 96, start: 0, newMetre: false,
        staves: {
          R: { clef: 'G', octave: 0, voices: alone([{ ...rest, at: 0, length: 96, value: 1 }]) },
          L: {
            clef: 'F',
            octave: 0,
            voices: alone([
              { ...chord, at: 0, length: 24, value: 4, step: -1, notes: [{ ...note, midi: 53, line: -4, tieFrom: true }] },
              { ...rest, at: 24, length: 24, value: 4 },
              { ...rest, at: 48, length: 48, value: 2 },
            ]),
          },
        },
      },
    ],
  });
});

// ------------------------------------------------------------- a whole song

test('a whole song reads back as it is, for every choice of hands and in every key', () => {
  for (const hands of ['both', 'right', 'left']) {
    for (let transpose = -12; transpose <= 12; transpose++) {
      const chart = buildChart(SONG, { hands, transpose });
      const notation = notate(chart);
      assert.equal(notation.measures.length, chart.bars.length);
      assert.equal(notation.signature, transposeKey(SONG.key, transpose).accidentals);
      assert.equal(checkAgainst(chart, read(notation)), 0, `${hands}, ${transpose}: a key is let go too soon`);
      assert.ok(checkStyle(notation) > 500);
    }
  }
});

// ------------------------------------------------------------- random charts

const METRES = [
  [2, 4], [3, 4], [4, 4], [5, 4], [6, 4], [7, 4], [2, 2], [3, 2],
  [3, 8], [4, 8], [5, 8], [6, 8], [7, 8], [8, 8], [9, 8], [10, 8], [11, 8], [12, 8],
];

// How a beat may be filled, as lengths of what is struck, in units; a length below zero is a rest.
const QUARTERS = [
  [24], [24], [12, 12], [12, 12], [12, 12], [6, 6, 6, 6], [6, 6, 6, 6], [12, 6, 6], [6, 6, 12], [6, 12, 6], [18, 6], [6, 18],
  [-24], [-12, 12], [12, -12],
  [-6, 6, 6, 6], [12, -6, 6], [-18, 6], [6, -18], [3, 3, 3, 3, 3, 3, 3, 3], [6, 3, 3, 12], [18, 3, 3], [12, 3, 3, 6],
];
const TRIPLETS = [[8, 8, 8], [8, 8, 8], [16, 8], [8, 16], [-8, 8, 8], [8, -8, 8], [8, 4, 4, 8], [4, 4, 4, 4, 4, 4]];
const FIVES = [new Array(5).fill(24 / 5)];
const isCoarse = (cell) => cell.every((part) => Math.abs(part) > 3);
const TWO_QUARTERS = [
  [48], [36, 12], [12, 36], [12, 24, 12], [6, 36, 6], [30, 18], [18, 30], [16, 16, 16], [32, 16], [-48], [6, 24, 18], [42, 6],
];
const THREE_EIGHTHS = [
  [36], [12, 12, 12], [12, 12, 12], [24, 12], [12, 24], [18, 6, 12], [6, 6, 6, 6, 6, 6], [12, 6, 6, 12], [18, 18], [30, 6],
  [-36], [-12, 12, 12], [24, -12],
];

// What one hand plays in a bar of `length` units, as [at, length]. `kind` says what the bar is made of: beats of a quarter, beats of
// three eighths, or groups of two and three eighths in any order. `tuplets` are the figures that may stand for a quarter, one
// time in three.
function randomRhythm(random, length, kind, tuplets) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const strikes = [];
  let at = 0;
  while (at < length) {
    const room = length - at;
    let cell = [Math.min(room, 12)];
    if (kind !== 'quarters' && room >= 36 && (kind === 'dotted' || random() < 0.5)) cell = pick(THREE_EIGHTHS);
    else if (kind === 'mixed' && room >= 24) cell = pick(QUARTERS);
    else if (kind === 'quarters' && room >= 48 && at % 48 === 0 && random() < 0.3) cell = pick(TWO_QUARTERS);
    else if (kind === 'quarters' && room >= 24) {
      cell = tuplets.length && random() < 0.33 ? pick(tuplets) : pick(tuplets.length ? QUARTERS.filter(isCoarse) : QUARTERS);
    }
    for (const part of cell) {
      if (part > 0) strikes.push([at, part]);
      at += Math.abs(part);
    }
  }
  return strikes;
}

// A piece of a few bars, to the tick as a notation program writes it. Each hand holds its keys for a share of their value; what this is
// goes into `values` (see checkAgainst).
function randomSong(seed, values = new Map()) {
  const random = rng(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const ppq = pick([480, 480, 480, 960, 240, 120]);
  const perUnit = ppq / 24;
  const first = METRES[seed % METRES.length];
  const timeSignatures = [];
  const bars = [];
  let end = 0;
  const kindOf = ([num, den]) => (den < 8 || num === 4 || num === 8 ? 'quarters' : num % 3 === 0 ? 'dotted' : 'mixed');
  const addBars = ([num, den], count, kind = kindOf([num, den])) => {
    timeSignatures.push({ tick: end * perUnit, num, den });
    for (let i = 0; i < count; i++) {
      bars.push({ at: end, length: (96 * num) / den, kind });
      end += (96 * num) / den;
    }
  };
  // A pickup of eighths begins wherever it likes, so that there are no beats in it for a tuplet to fill.
  const pickup = [1 + Math.floor(random() * (first[0] - 1)), first[1]];
  if (first[0] > 1 && random() < 0.35) addBars(pickup, 1, first[1] === 8 ? 'mixed' : 'quarters');
  addBars(first, 3 + Math.floor(random() * 4));
  if (random() < 0.25) addBars(pick(METRES.filter((metre) => metre !== first)), 2 + Math.floor(random() * 3));

  const notes = [];
  const tuplets = pick([[], [], [], TRIPLETS, TRIPLETS, FIVES]);
  const holding = pick([0, 0, 0.1, 0.3, 0.6]);
  for (const hand of HANDS) {
    const [low, high] = hand === 'R' ? [58, 86] : [34, 62];
    let centre = (low + high) / 2;
    const heldUntil = new Map();
    const gate = pick([1, 1, 1, 0.95, 0.8, 0.5]);
    if (random() < 0.08) continue;
    for (const bar of bars) {
      if (random() < 0.12) continue;
      for (const [at, length] of randomRhythm(random, bar.length, bar.kind, tuplets)) {
        const from = bar.at + at;
        centre = Math.min(high, Math.max(low, centre + Math.floor(random() * 9) - 4));
        const count = random() < 0.65 ? 1 : 2 + Math.floor(random() * 3);
        const longer = random() < 0.08 ? 24 : 0; // a note that is held on into what follows
        for (let i = 0, midi = Math.round(centre) - 1; i < count; i++) {
          midi += i ? 3 + Math.floor(random() * 2) : 1;
          while ((heldUntil.get(midi) ?? 0) > from + 1e-6) midi++;
          const value = i === 0 && random() < holding ? pick([24, 36, 48, 72, 96, 120, 192]) : length + longer;
          const lasts = Math.min(Math.max(1.5, value * gate), end - from);
          heldUntil.set(midi, from + lasts);
          notes.push([Math.round(from * perUnit), Math.max(1, Math.round(lasts * perUnit)), midi, hand]);
          values.set(`${hand} ${Math.round(from * perUnit)} ${midi}`, value);
        }
      }
    }
  }
  const key = random() < 0.1 ? null : keyFromSignature(Math.floor(random() * 15) - 7, random() < 0.5);
  return makeSong(notes, { ppq, timeSignatures, key, endTick: end * perUnit });
}

test('a few hundred random pieces read back as they are', () => {
  for (let seed = 1; seed <= 360; seed++) {
    const values = new Map();
    const song = randomSong(seed, values);
    for (const hands of ['both', 'right', 'left']) {
      const chart = buildChart(song, { hands });
      try {
        const notation = notate(chart);
        assert.equal(notation.signature, song.key?.accidentals ?? 0);
        checkAgainst(chart, read(notation), { values });
        checkStyle(notation);
      } catch (error) {
        error.message = `seed ${seed}, ${hands}: ${error.message}`;
        throw error;
      }
    }
  }
});

// ------------------------------------------------------------- short cases, written down by hand

const NAMES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function midiOf(name) {
  const [, letter, sign, octave] = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  return 12 * (Number(octave) + 1) + NAMES[letter] + (sign === '#' ? 1 : sign === 'b' ? -1 : 0);
}

// A song from what each hand plays, written as 'C5:24 r:12 E5+G5:12': keys and how long they last in units, `r` where nothing is
// struck. A list of such lines are things played at once. `metres` are one after the other, the last one stays; `key` is
// [signature, minor].
function songOf({ R = [], L = [], metres = [[4, 4]], key = null }) {
  const notes = [];
  let end = 0;
  for (const [hand, lines] of [['R', R], ['L', L]]) {
    for (const line of [lines].flat()) {
      let at = 0;
      for (const token of line.split(' ')) {
        const [names, units] = token.split(':');
        const [from, to] = [at, at + Number(units)].map((place) => Math.round(place * UNIT));
        if (names !== 'r') for (const name of names.split('+')) notes.push([from, to - from, midiOf(name), hand]);
        at += Number(units);
      }
      end = Math.max(end, Math.round(at * UNIT));
    }
  }
  let tick = 0;
  const timeSignatures = metres.map(([num, den]) => {
    const metre = { tick, num, den };
    tick += (num * 4 * PPQ) / den;
    return metre;
  });
  return makeSong(notes, { timeSignatures, key: key && keyFromSignature(...key), endTick: end });
}

// What is written for a hand, as text: 'C5:8 D5:4.' are an eighth and a dotted quarter; [ ] go around a beam and 3:2{ } around a
// tuplet, + joins the notes of a chord and ~ is a tie; r is a rest and (r:4) a hidden one, * a rolled chord, :g a grace note and :8' an
// eighth with a staccato dot.
// A sign stands where it is written: Eb5 has a flat before it, E=5 a natural, E(=)5 one that only reminds, and E5 has none, whatever
// it sounds like. Bars are divided by |, voices by /.
function textOf(notation, hand) {
  const signs = { flat: 'b', natural: '=', sharp: '#', doubleFlat: 'bb', doubleSharp: '##' };
  const headText = ({ line, sign, courtesy, tieFrom, tieTo }) => {
    const written = sign ? (courtesy ? `(${signs[sign]})` : signs[sign]) : '';
    return `${tieFrom ? '~' : ''}${'CDEFGAB'[letterOf(line)]}${written}${Math.floor(line / 7) + 4}${tieTo ? '~' : ''}`;
  };
  const eventText = (event, i, events) => {
    const { kind, value, dots, tuplet, notes, beam, rolled, grace, short, hidden } = event;
    const [before, after] = [events[i - 1], events[i + 1]];
    let text = `${rolled ? '*' : ''}${kind === 'rest' ? 'r' : notes.map(headText).join('+')}:${grace ? 'g' : value + '.'.repeat(dots)}`;
    if (short) text += '\'';
    if (hidden) text = `(${text})`;
    if (beam >= 0 && beam !== before?.beam) text = `[${text}`;
    if (beam >= 0 && beam !== after?.beam) text += ']';
    if (tuplet && tuplet !== before?.tuplet) text = `${tuplet.num}:${tuplet.den}{${text}`;
    if (tuplet && tuplet !== after?.tuplet) text += '}';
    return text;
  };
  const barText = ({ staves }) => staves[hand].voices.map(({ events }) => events.map(eventText).join(' ')).join(' / ');
  return notation.measures.map(barText).join(' | ');
}

// What is played, what is written for the right hand, and for the left where that is told as well. These were written down first
// and compared with the program afterwards; where the two differed, the rules of the contract decided which was right.
const CASES = {
  syncopations: [
    ['an eighth, a quarter and an eighth', { R: 'C5:12 D5:24 E5:12 F5:48' }, 'C5:8 D5:4 E5:8 F5:2'],
    ['quarters off the beat show the middle of the bar', { R: 'C5:12 D5:24 E5:24 F5:24 G5:12' }, 'C5:8 D5:4 E5~:8 ~E5:8 F5:4 G5:8'],
    ['a half note between two quarters', { R: 'C5:24 D5:48 E5:24' }, 'C5:4 D5:2 E5:4'],
    ['an eighth from the last sixteenth of a beat', { R: 'C5:18 D5:12 E5:18 F5:48' }, '[C5:8. D5~:16] [~D5:16 E5:8.] F5:2'],
    ['a quarter from the last sixteenth of a beat', { R: 'C5:18 D5:24 E5:6 F5:48' }, '[C5:8. D5~:16] [~D5:8. E5:16] F5:2'],
    ['a sixteenth, an eighth and a sixteenth', { R: 'C5:6 D5:12 E5:6 F5:24 G5:48' }, '[C5:16 D5:8 E5:16] F5:4 G5:2'],
    ['a dotted quarter after an eighth', { R: 'C5:12 D5:36 E5:48' }, 'C5:8 D5:4. E5:2'],
    ['a dotted quarter over the middle', { R: 'C5:24 D5:36 E5:36' }, 'C5:4 D5~:4 ~D5:8 E5:4.'],
    ['a long note from the eighth before the middle', { R: 'C5:36 D5:60' }, 'C5:4. D5~:8 ~D5:2'],
    [
      'a figure of three sixteenths', { R: 'C5:18 D5:18 E5:18 F5:18 G5:18 A5:6' },
      '[C5:8. D5~:16] [~D5:8 E5~:8] [~E5:16 F5:8.] [G5:8. A5:16]',
    ],
    ['eighths off the beat', { R: 'r:12 C5:12 r:12 D5:12 r:12 E5:12 r:12 F5:12' }, 'r:8 C5:8 r:8 D5:8 r:8 E5:8 r:8 F5:8'],
  ],
  'dotted figures': [
    ['dotted eighths', { R: 'C5:18 D5:6 E5:18 F5:6 G5:6 F5:18 E5:24' }, '[C5:8. D5:16] [E5:8. F5:16] [G5:16 F5:8.] E5:4'],
    ['a dotted quarter and an eighth, a dotted half', { R: 'C5:36 D5:12 E5:48 F5:72 G5:24' }, 'C5:4. D5:8 E5:2 | F5:2. G5:4'],
    ['a quarter and a sixteenth in one', { R: 'C5:30 D5:18 E5:48' }, 'C5~:4 [~C5:16 D5:8.] E5:2'],
    ['a dotted half after a quarter', { R: 'C5:24 D5:72' }, 'C5:4 D5:2.'],
  ],
  'ties over the bar': [
    ['a half note over the bar', { R: 'C5:48 D5:96 E5:48' }, 'C5:2 D5~:2 | ~D5:2 E5:2'],
    ['a chord that comes an eighth early', { R: 'C5:72 D5:12 E5+G5:36 F5:72' }, 'C5:2. [D5:8 E5~+G5~:8] | ~E5+~G5:4 F5:2.'],
    ['a note of three bars', { R: 'C5:288' }, 'C5~:1 | ~C5~:1 | ~C5:1'],
    ['a note that ends in the last bar', { R: 'C5:48 D5:72' }, 'C5:2 D5~:2 | ~D5:4 r:4 r:2'],
    ['five beats from the second one', { R: 'C5:24 D5:120 E5:48' }, 'C5:4 D5~:2. | ~D5:2 E5:2'],
  ],
  'triplets and their like': [
    ['eighths', { R: 'C5:8 D5:8 E5:8 F5:24 G5:16 A5:8 B5:24' }, '3:2{[C5:8 D5:8 E5:8]} F5:4 3:2{G5:4 A5:8} B5:4'],
    ['quarters', { R: 'C5:16 D5:16 E5:16 F5:48' }, '3:2{C5:4 D5:4 E5:4} F5:2'],
    ['a rest among them', { R: 'C5:8 r:8 D5:8 E5:72' }, '3:2{C5:8 r:8 D5:8} E5:2.'],
    ['a tie out of a triplet', { R: 'C5:8 D5:8 E5:32 F5:48' }, '3:2{[C5:8 D5:8 E5~:8]} ~E5:4 F5:2'],
    ['sixteenths among eighths', { R: 'C5:16 D5:8 E5:8 F5:4 G5:4 A5:8 B5:48' }, '3:2{C5:4 D5:8} 3:2{[E5:8 F5:16 G5:16 A5:8]} B5:2'],
    ['sixteenths before an eighth', { R: 'C5:4 D5:4 E5:4 F5:12 G5:72' }, '3:2{[C5:16 D5:16 E5:16} F5:8] G5:2.'],
    ['quarters in three four', { metres: [[3, 4]], R: 'F5:24 C5:16 D5:16 E5:16' }, 'F5:4 3:2{C5:4 D5:4 E5:4}'],
    [
      'quarters against the quarters of the other hand', { R: 'C5:16 D5:16 E5:16 F5:48', L: 'C3:24 G3:24 C3:48' },
      '3:2{C5:4 D5:4 E5:4} F5:2', 'C3:4 G3:4 C3:2',
    ],
    [
      'quarters against quarters in one hand', { R: ['G5:16 A5:16 B5:16 C6:48', 'C5:24 D5:24 r:48'] },
      '3:2{G5:4 A5:4 B5:4} C6:2 / C5:4 D5:4 (r:2)',
    ],
    ['halves', { R: 'C5:32 D5:32 E5:32' }, '3:2{C5:2 D5:2 E5:2}'],
    [
      'halves against quarters', { R: 'C5:32 D5:32 E5:32', L: 'C3:24 G3:24 C3:24 G3:24' },
      '3:2{C5:2 D5:2 E5:2}', 'C3:4 G3:4 C3:4 G3:4',
    ],
    [
      'one of three quarters in two halves', { R: 'C5:16 D5:16 E5:8 F5:8 G5:8 A5:8 B5:16 C6:16' },
      '3:2{C5:4 D5:4 [E5:8 F5:8]} 3:2{[G5:8 A5:8] B5:4 C6:4}',
    ],
    ['one of three halves in two', { R: 'C5:32 D5:32 E5:16 F5:16' }, '3:2{C5:2 D5:2 E5:4 F5:4}'],
    [
      'two that are broken', { R: 'r:16 C5:8 r:16 D5:8 r:8 E5:8 r:16 F5:8 r:8' },
      '3:2{r:4 C5:8} 3:2{r:4 D5:8} 3:2{r:8 E5:8 r:8} 3:2{r:8 F5:8 r:8}',
    ],
    [
      'an eighth earlier, over the middle of the bar', { R: 'C5:36 D5:8 E5:8 F5:8 G5:36', L: 'C3:24 G3:24 C3:24 G3:24' },
      'C5:4. 3:2{[D5:8 E5~:16]} 3:2{[~E5:16 F5:8]} G5:4.',
    ],
    [
      'quarters over the middle of the bar', { R: 'C5:24 D5:16 E5:16 F5:16 G5:24' },
      'C5:4 3:2{D5:4 E5~:8} 3:2{~E5:8 F5:4} G5:4',
    ],
    ['six in a beat', { R: 'C5:4 D5:4 E5:4 F5:4 G5:4 A5:4 B5:72' }, '6:4{[C5:16 D5:16 E5:16 F5:16 G5:16 A5:16]} B5:2.'],
    ['five in a beat', { R: 'C5:4.8 D5:4.8 E5:4.8 F5:4.8 G5:4.8 A5:72' }, '5:4{[C5:16 D5:16 E5:16 F5:16 G5:16]} A5:2.'],
    ['three against two', { R: 'C5:8 D5:8 E5:8 F5:72', L: 'C3:12 D3:12 E3:72' }, '3:2{[C5:8 D5:8 E5:8]} F5:2.', '[C3:8 D3:8] E3:2.'],
    [
      'four against three', { R: 'C5:6 D5:6 E5:6 F5:6 G5:72', L: 'C3:8 D3:8 E3:8 F3:72' },
      '[C5:16 D5:16 E5:16 F5:16] G5:2.', '3:2{[C3:8 D3:8 E3:8]} F3:2.',
    ],
    [
      'four against five', { R: 'C5:6 D5:6 E5:6 F5:6 G5:72', L: 'C3:4.8 D3:4.8 E3:4.8 F3:4.8 G3:4.8 A3:72' },
      '[C5:16 D5:16 E5:16 F5:16] G5:2.', '5:4{[C3:16 D3:16 E3:16 F3:16 G3:16]} A3:2.',
    ],
  ],
  rests: [
    ['they fill up the beat, then the half bar', { R: 'C5:12 r:84 D5:96' }, 'C5:8 r:8 r:4 r:2 | D5:1'],
    ['none lies over the middle', { R: 'C5:24 r:48 D5:24' }, 'C5:4 r:4 r:4 D5:4'],
    ['half a bar', { R: 'r:48 C5:48' }, 'r:2 C5:2'],
    ['sixteenths', { R: 'r:6 C5:6 r:12 r:6 D5:18 E5:48' }, 'r:16 C5:16 r:8 r:16 D5:8. E5:2'],
    ['a bar of silence', { R: 'C5:96 r:96 D5:96' }, 'C5:1 | r:1 | D5:1'],
    ['a hand that has nothing to do', { L: 'C3:96' }, 'r:1', 'C3:1'],
    ['a small gap is none', { R: 'C5:20 r:4 D5:20 r:4 E5:9 r:3 F5:9 r:3 G5:22 r:2' }, 'C5:4 D5:4 [E5:8 F5:8] G5:4'],
    ['a sixteenth is one', { R: 'C5:18 r:6 D5:24 E5:48' }, 'C5:8. r:16 D5:4 E5:2'],
  ],
  'notes that are struck short': [
    [
      'a row of eighths', { R: 'C5:6 r:6 D5:6 r:6 E5:6 r:6 F5:6 r:6 G5:6 r:6 A5:6 r:6 B5:6 r:6 A5:6 r:6' },
      "[C5:8' D5:8' E5:8' F5:8'] [G5:8' A5:8' B5:8' A5:8']",
    ],
    ['the same for a third of their time', { R: 'C5:4 r:8 D5:4 r:8 E5:4 r:8 F5:4 r:8 G5:48' }, "[C5:8' D5:8' E5:8' F5:8'] G5:2"],
    ['in triplets', { R: 'C5:4 r:4 D5:4 r:4 E5:4 r:4 F5:4 r:12 G5:4 r:4 A5:48' }, "3:2{[C5:8' D5:8' E5:8']} 3:2{F5:8' r:8 G5:8'} A5:2"],
    [
      'in a sextuplet', { R: 'C5:2 r:2 D5:2 r:2 E5:2 r:2 F5:2 r:2 G5:2 r:2 A5:2 r:2 B5:72' },
      "6:4{[C5:16' D5:16' E5:16' F5:16' G5:16' A5:16']} B5:2.",
    ],
    ['sixteenths', { R: 'C5:3 r:3 D5:3 r:3 E5:3 r:3 F5:3 r:3 G5:72' }, "[C5:16' D5:16' E5:16' F5:16'] G5:2."],
    ['sixteenths up to a rest', { R: 'C5:3 r:3 D5:3 r:3 E5:3 r:3 F5:3 r:27 G5:48' }, "[C5:16' D5:16' E5:16' F5:16'] r:4 G5:2"],
    [
      'one sixteenth among others, which may be let go early for no reason', { R: 'C5:6 D5:3 r:3 E5:6 F5:6 G5:72' },
      '[C5:16 D5:16 E5:16 F5:16] G5:2.',
    ],
    ['one alone on a beat, and what is left is a rest', { R: 'C5:6 r:18 D5:24 E5:48' }, "C5:8' r:8 D5:4 E5:2"],
    ['one alone off the beat', { R: 'C5:24 r:12 D5:6 r:6 E5:48' }, "C5:4 r:8 D5:8' E5:2"],
    ['one in the middle of a beat', { R: 'C5:6 D5:6 r:6 E5:6 F5:72' }, "[C5:16 D5:8' E5:16] F5:2."],
    [
      'after every eighth, where all are written alike', { R: 'r:6 C5:6 r:6 C5:6 r:6 D5:6 r:6 D5:6 E5:48' },
      'r:16 C5:16 r:16 C5:16 r:16 D5:16 r:16 D5:16 E5:2',
    ],
    [
      'the same behind sixteenths that have a dot', { R: 'C5:3 r:3 D5:3 r:3 E5:3 r:3 F5:3 r:9 G5:6 r:6 G5:4 r:8 A5:4 r:8 A5:6 B5:24' },
      "[C5:16' D5:16' E5:16' F5:16'] r:16 G5:16 r:16 G5:16 r:16 A5:16 r:16 A5:16 B5:4",
    ],
    ['a sixteenth off the beat before a longer rest, which shows the beat', { R: 'r:6 C5:6 r:12 D5:72' }, 'r:16 C5:16 r:8 D5:2.'],
    ['nor does an eighth hide the next beat', { R: 'C5:18 D5:6 r:6 E5:18 F5:48' }, '[C5:8. D5:16] r:16 E5:8. F5:2'],
    ['nor the bar line', { R: 'C5:72 D5:18 E5:6 r:6 F5:18 G5:72' }, 'C5:2. [D5:8. E5:16] | r:16 F5:8. G5:2.'],
    [
      'sixteenths among them that are held in full', { R: 'C5:6 r:6 D5:6 E5:6 F5:6 G5:6 A5:6 r:6 B5:12 C6:6 r:6 C5:24' },
      "[C5:8' D5:16 E5:16] [F5:16 G5:16 A5:8'] [B5:8 C6:8'] C5:4",
    ],
    ['eighths and quarters keep their rests', { R: 'C5:12 r:12 D5:12 r:12 E5:24 r:24' }, 'C5:8 r:8 D5:8 r:8 E5:4 r:4'],
    [
      'so does a dotted sixteenth, which is a beat where it has a rest as long', { metres: [[9, 32]], R: 'C5:9 D5:9 r:9 E5:27' },
      'C5:16. D5:16. r:16. | E5~:8. ~E5:16.',
    ],
    ['chords', { R: 'C5+E5:6 r:6 D5+F5:6 r:6 E5+G5+C6:6 r:18 C5:48' }, "[C5+E5:8' D5+F5:8' E5+G5+C6:8'] r:8 C5:2"],
    [
      'a chord of which one key is held on', { R: ['C5+E5:6 r:18 C5+E5:6 r:66', 'G5:24'] },
      "[C5+E5+G5~:16 ~G5:8.] C5+E5:8' r:8 r:2",
    ],
    ['what is held into a bar and let go at once', { R: 'C5:72 D5:30 r:18 E5:72' }, 'C5:2. D5~:4 | ~D5:16 r:16 r:8 E5:2.'],
    [
      'chords over a bass that is held', { L: ['r:24 E3+G3:6 r:18 r:12 E3+G3:6 r:6 E3+G3:6 r:18', 'C3:96'] },
      'r:1', "r:4 E3+G3:8' r:8 r:8 [E3+G3:8' E3+G3:8'] r:8 / C3:1",
    ],
    [
      'one in a voice that comes and goes', { R: ['G5:12 A5:12 B5:12 A5:12 G5:48', 'r:12 C5:24 r:24 D5:6 r:30'] },
      "[G5:8 A5:8 B5:8 A5:8] G5:2 / (r:8) C5:4 (r:8) (r:8) D5:8' (r:4)",
    ],
    [
      'a key that the other voice strikes meanwhile', { R: ['r:12 E5+A5:6 r:6 C6:12 D6:12 E6:48', 'r:18 A5:30 r:48'] },
      'r:8 E5+A5:16 r:16 [C6:8 D6:8] E6:2 / (r:8) (r:16) A5~:16 ~A5:4 (r:2)',
    ],
    [
      'a key that it strikes before the rest is over', { R: ['E5:21 C5:3 G5:72', 'r:12 C5:6 r:78'] },
      '[E5~:8 ~E5:16. C5:32] G5:2. / (r:8) C5:16 (r:16) (r:4) (r:2)',
    ],
    [
      'one at whose end the hand goes on in its other voice', { R: ['E5:12 F5:12 G5:72', 'A4:6 B4:6 r:84'] },
      '[E5:8 F5:8] G5:2. / [A4:16 B4:16] (r:8) (r:4) (r:2)',
    ],
    ['a rolled chord', { L: ['C3:6 r:42 C3:48', 'r:0.5 G3:5.5', 'r:1 E4:5'] }, 'r:1', "*C3+G3+E4:8' r:8 r:4 C3:2"],
    [
      'three eight', { metres: [[3, 8]], R: 'C5:6 r:6 D5:6 r:6 E5:6 r:6 F5:6 r:30 G5:36' },
      "[C5:8' D5:8' E5:8'] | F5:8' r:8 r:8 | G5:4.",
    ],
    [
      'five eight', { metres: [[5, 8]], R: 'C5:6 r:6 D5:6 r:6 E5:6 r:6 F5:6 r:6 G5:6 r:6', L: 'C3:36 G2:24' },
      "[C5:8' D5:8' E5:8'] [F5:8' G5:8']", 'C3:4. G2:4',
    ],
    [
      'a pickup, and the last note of the piece', { metres: [[1, 8], [2, 4]], R: 'C5:6 r:6 D5:24 E5:12 F5:12 G5:6 r:42' },
      "C5:8' | D5:4 [E5:8 F5:8] | G5:8' r:8 r:4", 'r:8 | r:1 | r:1',
    ],
  ],
  voices: [
    ['a held note over moving ones', { R: ['C5:96', 'E4:24 F4:24 G4:24 A4:24'] }, 'C5:1 / E4:4 F4:4 G4:4 A4:4'],
    ['a held note under moving ones', { R: ['C5:96', 'E5:24 F5:24 G5:24 A5:24'] }, 'E5:4 F5:4 G5:4 A5:4 / C5:1'],
    [
      'a tune that is held over moving eighths', { R: ['G5:48 A5:48', 'C5:12 E5:12 C5:12 E5:12 C5:12 F5:12 C5:12 F5:12'] },
      'G5:2 A5:2 / [C5:8 E5:8 C5:8 E5:8] [C5:8 F5:8 C5:8 F5:8]',
    ],
    [
      'a chord that both voices come to, which is no rest for either', { R: ['C5:48 A4+E5:48', 'r:12 E4:12 A4:12 E4:12'] },
      'C5:2 A4+E5:2 / r:8 [E4:8 A4:8 E4:8] (r:2)', 'r:1',
    ],
    [
      'a line that waits while the other goes on or is held', { R: ['C5:72 D5:24', 'A4:12 G4:12 r:24 A4:12 G4:12 r:24'] },
      'C5:2. D5:4 / [A4:8 G4:8] r:4 [A4:8 G4:8] (r:4)', 'r:1',
    ],
    ['a bass that is held under chords', { L: ['r:24 E3+G3:24 r:24 E3+G3:24', 'C3:96'] }, 'r:1', 'r:4 E3+G3:4 r:4 E3+G3:4 / C3:1'],
    [
      'a bass that is held under eighths', { L: ['C2:96', 'r:12 G2:12 C3:12 G2:12 E3:12 G2:12 C3:12 G2:12'] },
      'r:1', 'r:8 [G2:8 C3:8 G2:8] [E3:8 G2:8 C3:8 G2:8] / C2:1',
    ],
    [
      'a broken chord of which every key stays down', {
        L: ['C3:96', 'r:12 G3:84', 'r:24 C4:72', 'r:36 E4:60', 'r:48 G4:48', 'r:60 E4:36', 'r:72 C4:24', 'r:84 G3:12'],
      },
      'r:1', 'r:8 [G3:8 C4:8 E4:8] [G4:8 E4:8 C4:8 G3:8] / C3:1',
    ],
    [
      'two keys held under a tune', { R: ['C4+G4:96', 'E5:18 D5:6 C5:24 D5:36 E5:12'] },
      '[E5:8. D5:16] C5:4 D5:4. E5:8 / C4+G4:1',
    ],
    ['one voice again in the next bar', { R: ['C5:96 D5:48 E5:48', 'E4:48 F4:48'] }, 'C5:1 / E4:2 F4:2 | D5:2 E5:2'],
    ['a chord of which one key is held on', { R: ['C4+E4:48', 'G4:96'] }, 'C4+E4+G4~:2 ~G4:2'],
    [
      'a key that moves on where the other hand strikes it', { L: ['C3:96', 'C4:12 B3:12 A3:12 G3:12 A3:48'], R: 'r:12 C4:36 E4:48' },
      'r:8 C4:4. E4:2', '[C4:8 B3:8 A3:8 G3:8] A3:2 / C3:1',
    ],
    [
      'a key that is let go for the other hand to strike it', { L: ['C3:48 G2:48', 'G3:24 r:72'], R: 'r:24 G3:24 E4:48' },
      'r:4 G3:4 E4:2', 'C3+G3:2 G2:2',
    ],
    ['notes that touch need no second voice', { R: ['C5:24 r:24 E5:48', 'r:24 D5:24'] }, 'C5:4 D5:4 E5:2'],
  ],
  signs: [
    ['one holds for the bar, and for its own octave', { R: 'F#5:24 F#5:24 F#4:24 F5:24' }, 'F#5:4 F5:4 F#4:4 F=5:4'],
    ['a reminder in the next bar, and not in the one after', { R: 'F#5:96 F5:96 F5:96' }, 'F#5:1 | F(=)5:1 | F5:1'],
    ['no reminder where the bar before has ended plain', { R: 'F#5:48 F5:48 F5:96' }, 'F#5:2 F=5:2 | F5:1'],
    ['one is written again in the next bar', { R: 'F#5:96 F#5:96' }, 'F#5:1 | F#5:1'],
    ['a tie takes its sign along, but only for itself', { R: 'C5:72 F#5:48 F#5:24 F5:48' }, 'C5:2. F#5~:4 | ~F5:4 F#5:4 F=5:2'],
    ['a reminder after a tie from the bar before', { R: 'C5:72 F#5:48 F5:72' }, 'C5:2. F#5~:4 | ~F5:4 F(=)5:2.'],
    ['those of a chord', { R: ['F#5+Bb5:48 F5:48', 'C#5:48 C5:48'] }, 'C#5+F#5+Bb5:2 C=5+F=5:2'],
    ['one that the signature does not have', { key: [-5, true], R: 'G5:24 G5:24 Gb5:48 Gb5:96 G5:96' }, 'G=5:4 G5:4 Gb5:2 | G5:1 | G=5:1'],
    ['the raised seventh of a minor key', { key: [-5, true], R: 'A4:48 Bb4:48' }, 'A=4:2 B4:2'],
    ['C flat stands with the C above it', { key: [-6, true], R: 'B4:24 Bb4:24 B4:48' }, 'C5:4 B4:4 C5:2'],
    ['E sharp stands on E', { key: [6, false], R: 'F4:24 E4:24 F4:48' }, 'E4:4 E=4:4 E#4:2'],
    ['B sharp stands on the B below', { key: [7, false], R: 'C5:48 C#5:48' }, 'B4:2 C5:2'],
    ['F flat and C flat', { key: [-7, false], R: 'E5:48 B4:48' }, 'F5:2 C5:2'],
  ],
  'a pickup': [
    ['a quarter', { metres: [[1, 4], [4, 4]], R: 'C5:24 D5:96' }, 'C5:4 | D5:1'],
    ['an eighth, and a silent left hand', { metres: [[1, 8], [6, 8]], R: 'C5:12 D5:72' }, 'C5:8 | D5:2.', 'r:8 | r:1'],
    ['three eighths', { metres: [[3, 8], [4, 4]], R: 'C5:12 D5:12 E5:12 F5:96' }, '[C5:8 D5:8 E5:8] | F5:1', 'r:8 r:4 | r:1'],
  ],
  metres: [
    [
      'six eight goes by the dotted quarter', { metres: [[6, 8]], R: 'C5:12 D5:12 E5:12 F5:12 G5:12 A5:12 B5:24 A5:12 G5:36' },
      '[C5:8 D5:8 E5:8] [F5:8 G5:8 A5:8] | B5:4 A5:8 G5:4.',
    ],
    ['a bar of it in one', { metres: [[6, 8]], R: 'C5:72 D5:18 E5:6 F5:12 G5:36' }, 'C5:2. | [D5:8. E5:16 F5:8] G5:4.'],
    ['a quarter over its middle', { metres: [[6, 8]], R: 'C5:24 D5:24 E5:24' }, 'C5:4 D5~:8 ~D5:8 E5:4'],
    ['two in the time of three', { metres: [[6, 8]], R: 'C5:18 D5:18 E5:36' }, '[C5:8. D5:8.] E5:4.'],
    ['its rests', { metres: [[6, 8]], R: 'C5:12 r:24 r:24 D5:12 r:36 E5:36' }, 'C5:8 r:8 r:8 r:4 D5:8 | r:4. E5:4.'],
    [
      'nine eight', { metres: [[9, 8]], R: 'C5:36 D5:24 E5:12 F5:12 G5:12 A5:12 B5:108' },
      'C5:4. D5:4 E5:8 [F5:8 G5:8 A5:8] | B5~:2. ~B5:4.',
    ],
    ['twelve eight', { metres: [[12, 8]], R: 'C5:72 D5:36 E5:24 F5:12 G5:144' }, 'C5:2. D5:4. E5:4 F5:8 | G5:1.'],
    ['three eight', { metres: [[3, 8]], R: 'C5:12 D5:12 E5:12 F5:36 G5:24 A5:12' }, '[C5:8 D5:8 E5:8] | F5:4. | G5:4 A5:8'],
    [
      'three four', { metres: [[3, 4]], R: 'C5:24 D5:48 E5:72 F5:12 G5:12 A5:12 G5:12 F5:12 E5:12' },
      'C5:4 D5:2 | E5:2. | [F5:8 G5:8 A5:8 G5:8 F5:8 E5:8]',
    ],
    [
      'three four, eighths before and after something longer', {
        metres: [[3, 4]],
        R: 'C5:24 D5:12 E5:12 F5:12 G5:12 A5:12 G5:12 F5:12 E5:12 D5:24 E5:36 F5:12 G5:12 F5:12 r:12 C5:12 D5:12 E5:12 F5:12 D5:12',
      },
      'C5:4 [D5:8 E5:8 F5:8 G5:8] | [A5:8 G5:8 F5:8 E5:8] D5:4 | E5:4. [F5:8 G5:8 F5:8] | r:8 [C5:8 D5:8 E5:8 F5:8 D5:8]',
    ],
    [
      'three four, the beats are seen as soon as there is a sixteenth', {
        metres: [[3, 4]], R: 'C5:12 D5:12 E5:12 F5:12 G5:6 A5:6 G5:12 F5:18 E5:6 D5:12 C5:12 D5:12 E5:12',
      },
      '[C5:8 D5:8] [E5:8 F5:8] [G5:16 A5:16 G5:8] | [F5:8. E5:16] [D5:8 C5:8] [D5:8 E5:8]',
    ],
    ['two two', { metres: [[2, 2]], R: 'C5:12 D5:12 E5:12 F5:12 G5:48 A5:96' }, '[C5:8 D5:8 E5:8 F5:8] G5:2 | A5:1'],
    [
      'eighths in four four go by the half bar', { R: 'C5:12 D5:12 E5:12 F5:12 G5:12 A5:12 B5:12 A5:12' },
      '[C5:8 D5:8 E5:8 F5:8] [G5:8 A5:8 B5:8 A5:8]',
    ],
    [
      'but by the beat where there are sixteenths among them', { R: 'C5:12 D5:12 E5:6 F5:6 G5:12 A5:24 B5:12 A5:12' },
      '[C5:8 D5:8] [E5:16 F5:16 G5:8] A5:4 [B5:8 A5:8]',
    ],
    [
      'a run of 32nds', { R: 'C5:3 D5:3 E5:3 F5:3 G5:12 A5:6 B5:6 A5:6 G5:6 F5:48' },
      '[C5:32 D5:32 E5:32 F5:32 G5:8] [A5:16 B5:16 A5:16 G5:16] F5:2',
    ],
    ['five four', { metres: [[5, 4]], R: 'C5:72 D5:48 E5:120', L: 'C3:72 G2:48' }, 'C5:2. D5:2 | E5~:2. ~E5:2', 'C3:2. G2:2 | r:1'],
    [
      'seven eight', { metres: [[7, 8]], R: 'C5:12 D5:12 E5:12 F5:12 G5:12 A5:12 B5:12', L: 'C3:24 D3:24 E3:36' },
      '[C5:8 D5:8] [E5:8 F5:8] [G5:8 A5:8 B5:8]', 'C3:4 D3:4 E3:4.',
    ],
    [
      'seven eight the other way round', { metres: [[7, 8]], R: 'C5:12 D5:12 E5:12 F5:12 G5:12 A5:12 B5:12', L: 'C3:36 D3:24 E3:24' },
      '[C5:8 D5:8 E5:8] [F5:8 G5:8] [A5:8 B5:8]', 'C3:4. D3:4 E3:4',
    ],
    [
      'seven four as three and four', { metres: [[7, 4]], R: 'C5:72 D5:96', L: 'C3:72 G2:96' },
      'C5:2. D5:1', 'C3:2. G2:1',
    ],
    ['one after another', { metres: [[4, 4], [3, 4]], R: 'C5:96 D5:72' }, 'C5:1 | D5:2.'],
  ],
  'grace notes and rolled chords': [
    ['before the beat', { R: 'C5:22 Eb5:2 E5:24 F5:48' }, 'C5:4 Eb5:g E=5:4 F5:2'],
    ['on the beat', { R: 'C5:24 Eb5:2.6 E5:21.4 F5:48' }, 'C5:4 Eb5:g E=5:4 F5:2'],
    ['before one that is struck short', { R: 'C5:22 Eb5:2 E5:6 r:18 F5:48' }, "C5:4 Eb5:g E=5:8' r:8 F5:2"],
    ['two of them', { R: 'C5:19 D5:2.5 Eb5:2.5 E5:24 F5:48' }, 'C5:4 D5:g Eb5:g E=5:4 F5:2'],
    ['two that the chart takes as one step', { R: 'C5:21 D5:1.5 Eb5:1.5 E5:24 F5:48' }, 'C5:4 D5:g Eb5:g E=5:4 F5:2'],
    ['three, over the bar line', { R: 'C5:91.4 C5:1.55 D5:1.5 Eb5:1.55 E5:96' }, 'C5:1 | C5:g D5:g Eb5:g E=5:1'],
    [
      'two that are farther apart, over the bar line', { R: 'C5:24 G5:24 F5:42.8 D5:2.6 Eb5:2.6 E5:48 C5:48' },
      'C5:4 G5:4 F5:2 | D5:g Eb5:g E=5:2 C5:2',
    ],
    [
      'right before the bar line, the last in one step with its note', { R: 'C5:24 G5:24 F5:43.8 D5:1.4 F5:1.4 Eb5:1.4 E5:48 C5:48' },
      'C5:4 G5:4 F5:2 | D5:g F5:g Eb5:g E=5:2 C5:2',
    ],
    [
      'over the bar line, in both hands at once', { R: 'C5:24 G5:24 F5:42.8 D5:2.6 Eb5:2.6 E5:48 C5:48', L: 'C3:48 G3:45.4 B2:2.6 C3:96' },
      'C5:4 G5:4 F5:2 | D5:g Eb5:g E=5:2 C5:2', 'C3:2 G3:2 | B2:g C3:1',
    ],
    [
      'two before a bar line that begin with something of the other hand, and lead over it for neither of the two',
      { R: 'C5:24 G5:24 F5:42.8 D5:2.6 Eb5:2.6 E5:48 C5:48', L: 'C3:48 G3:42.8 B2:53.2 C3:48' },
      'C5:4 G5:4 F5~:4 [~F5:8. D5:32 Eb5:32] | E(=)5:2 C5:2', 'C3:2 G3~:4 [~G3:8. B2~:16] | ~B2:2 C3:2',
    ],
    ['a 32nd before a bar line, which is none', { R: 'C5:48 D5:42 E5:3 F5:3 G5:96' }, 'C5:2 D5~:4 [~D5:8. E5:32 F5:32] | G5:1'],
    [
      'a turn of four', { R: 'C5:17.6 F5:1.6 E5:1.6 D#5:1.6 E5:1.6 F5:24 G5:48 C5:24 D5:24 E5:24 F5:24' },
      'C5:4 F5:g E5:g Eb5:g E=5:g F5:4 G5:2 | C5:4 D5:4 E5:4 F5:4',
    ],
    [
      'before a beat that has something short at its end', { R: 'C5:12 D5:6 E5:2.9 C5:1 D5:1.05 E5:1.05 F5:24 E5:48' },
      '[C5:8 D5:16 E5:16] C5:g D5:g E5:g F5:4 E5:2',
    ],
    [
      'before a beat that has something short at its end, which is held on', { R: ['C5:12 D5:6 E5:3 r:3 F5:24 E5:48', 'r:20 C5:2 D5:2'] },
      '[C5:8 D5:16 E5:16] C5:g D5:g F5:4 E5:2',
    ],
    [
      'taking most of the time of what is before them', { R: 'C5:12 D5:6 E5:2 C5:1.3 D5:1.35 E5:1.35 F5:24 E5:48' },
      '[C5:8 D5:16 E5:16] C5:g D5:g E5:g F5:4 E5:2',
    ],
    ['held for a part of their time', { R: 'C5:21.8 Eb5:1.6 r:0.6 E5:24 F5:48' }, 'C5:4 Eb5:g E=5:4 F5:2'],
    ['held a little into the next', { R: ['C5:19.4 D5:2.7 r:1.9 E5:24 F5:48', 'r:21.7 Eb5:2.7'] }, 'C5:4 D5:g Eb5:g E=5:4 F5:2'],
    ['the same, closer still', { R: ['C5:21 D5:2.7 r:0.3 E5:24 F5:48', 'r:22.5 Eb5:2.7'] }, 'C5:4 D5:g Eb5:g E=5:4 F5:2'],
    [
      'on the beat, with a chord of the other hand', { R: 'C5:24 Eb5:2.6 E5:21.4 F5:48', L: 'C3+G3:24 E3+G3:24 C3+G3:48' },
      'C5:4 Eb5:g E=5:4 F5:2', 'C3+G3:4 E3+G3:4 C3+G3:2',
    ],
    [
      'before the beat, where the other hand comes with the note', { R: 'C5:22 Eb5:2 E5:24 F5:48', L: 'C3+G3:24 E3+G3:24 C3+G3:48' },
      'C5:4 Eb5:g E=5:4 F5:2', 'C3+G3:4 E3+G3:4 C3+G3:2',
    ],
    [
      'before strokes that come after every eighth, which are written alike with them and without', {
        R: 'r:5 B4:1 C5:6 r:6 C5:6 r:5 B4:1 D5:6 r:6 D5:6 E5:48',
      },
      'r:16 B4:g C5:16 r:16 C5:16 r:16 B4:g D5:16 r:16 D5:16 E5:2',
    ],
    ['32nds, which are none', { R: 'C5:21 D5:3 E5:18 D5:3 E5:3 F5:48' }, '[C5~:8 ~C5:16. D5:32] [E5:8. D5:32 E5:32] F5:2'],
    [
      '32nds of which one comes late, which are none either', { R: 'C5:3 D5:3.4 E5:2.6 F5:3 G5:12 A5:24 F5:48' },
      '[C5:32 D5:32 E5:32 F5:32 G5:8] A5:4 F5:2',
    ],
    ['a rolled chord', { L: ['C3:48', 'r:0.5 G3:47.5', 'r:1 E4:47 r:48'] }, 'r:1', '*C3+G3+E4:2 r:2'],
    [
      'a rolled chord whose first keys are held up to it', { L: ['C3+G3:48 C3:48', 'r:51.2 G3:44.8', 'r:54.4 E4:41.6'] },
      'r:1', 'C3+G3:2 *C3+G3+E4:2',
    ],
    ['a rolled fifth from above', { L: ['r:1 C3:47', 'G3:48 r:48'] }, 'r:1', '*C3+G3:2 r:2'],
    [
      'a grace note before a rolled chord, in one step with it', { L: ['C3:24 D3:22.6 A3:1.4 C3:48', 'r:49.5 G3:46.5', 'r:51 E4:45'] },
      'r:1', 'C3:4 D3:4 A3:g *C3+G3+E4:2',
    ],
    [
      'the same, over the bar line', { L: ['C3:48 D3:46.6 A3:1.4 C3:96', 'r:97.5 G3:94.5', 'r:99 E4:93'] },
      'r:1 | r:1', 'C3:2 D3:2 | A3:g *C3+G3+E4:1',
    ],
    [
      'the same from the beat on, where the other hand strikes',
      { R: 'C5:24 D5:24 E5:48', L: ['C3:24 D3:24 A2:1.3 C3:46.7', 'r:50.65 G3:45.35', 'r:52 E4:44'] },
      'C5:4 D5:4 E5:2', 'C3:4 D3:4 A2:g *C3+G3+E4:2',
    ],
    [
      'the same in the right hand',
      { R: ['C5:24 D5:24 B4:1.3 C5:46.7', 'r:50.65 E5:45.35', 'r:52 G5:44'], L: 'C3:24 D3:24 E3:48' },
      'C5:4 D5:4 B4:g *C5+E5+G5:2', 'C3:4 D3:4 E3:2',
    ],
  ],
};

for (const [topic, cases] of Object.entries(CASES)) {
  test(`${topic}, as anybody would write them`, () => {
    for (const [name, played, right, left] of cases) {
      const song = songOf(played);
      const chart = buildChart(song);
      const notation = notate(chart);
      assert.equal(textOf(notation, 'R'), right, name);
      if (left) assert.equal(textOf(notation, 'L'), left, name);
      checkAgainst(chart, read(notation), { off: topic.startsWith('grace') ? 5 : 0 });
      checkStyle(notation);
      for (const hands of ['both', 'right', 'left']) assert.deepEqual(stepsApart(buildChart(song, { hands })), [], `${name}, ${hands}`);
    }
  });
}

test('grace notes that a program strikes for 65 ms each, on the beat or before it, are grace notes at any tempo', () => {
  const names = ['D5', 'E5', 'D5'];
  const isAmong = (value, values) => values.some((other) => Math.abs(value - other) < 0.15);
  const told = { on: 0, before: 0 };
  for (let bpm = 50; bpm <= 184; bpm += 2) {
    for (const [value, long] of [[2, 48], [4, 24], [8, 12]]) {
      for (const small of [1, 2, 3]) {
        // They take half of what they belong to at most.
        const each = Math.min((0.065 * bpm * QUARTER) / 60, long / 2 / small);
        const all = small * each;
        const graces = names.slice(0, small);
        const written = `C5:4 ${graces.map((name) => `${name}:g`).join(' ')} ${long < 24 ? '[F5:8 F5:8]' : `F5:${value}`} A5:4`;
        for (const where of ['on', 'before']) {
          // Where the note after them comes on a sixteenth or in a triplet, or those before the beat are as long as a 32nd or a part of a
          // triplet, of five or of seven, this may be meant as well: nobody can tell.
          if (where === 'on' ? isAmong(all, [6, 8, 12]) : isAmong(each, [3, 24 / 7, 4, 4.8])) continue;
          const [early, late] = where === 'on' ? [0, all] : [all, 0];
          const R = [
            `C5:${24 - early}`, ...graces.map((name) => `${name}:${each}`),
            `F5:${long - late}`, ...(long < 24 ? [`F5:${24 - long}`] : []), 'A5:24 C5:12 D5:12 E5:12 F5:12 G5:24 E5:24',
          ].join(' ');
          const played = { ...songOf({ R, L: 'C3:24 F3:48 C3:24 F3:96' }), tempo: [{ tick: 0, bpm }] };
          const begins = textOf(notate(buildChart(played)), 'R').slice(0, written.length);
          assert.equal(begins, written, `${small} ${where} the beat, with a value of ${long} units, at ${bpm} BPM`);
          told[where]++;
        }
      }
    }
  }
  assert.ok(told.on > 480 && told.before > 420, `${told.on} and ${told.before} of them can be told`);
});

test('32nds that are a little off, in a file that was written, are 32nds and no grace notes', () => {
  for (const bpm of [80, 96, 132, 144]) { // at none of them a 32nd takes 65 ms
    for (let seed = 1; seed <= 25; seed++) {
      const random = rng(seed);
      const played = songOf({
        R: 'C5:3 D5:3 E5:3 F5:3 G5:12 A5:6 B5:6 A5:6 G5:6 F5:48 G5:12 E5:3 F5:3 G5:6 A5:24 B5:21 C6:3 B5:21 A5:3',
        L: 'C3:24 F3:24 C3:48 F3:24 G3:24 C3:48',
      });
      const off = () => (random() < 0.3 ? Math.floor(random() * 7) - 3 : 0); // ticks
      const notes = played.notes.map((note) => ({ ...note, tick: Math.max(0, note.tick + off()) }));
      const text = textOf(notate(buildChart({ ...played, notes, tempo: [{ tick: 0, bpm }] })), 'R');
      assert.ok(!text.includes(':g'), `seed ${seed} at ${bpm} BPM: ${text}`);
    }
  }
});

test('the end of a tuplet before a bar line is written as one at a quick tempo as well, and not as grace notes', () => {
  const ends = [
    [{ R: 'C5:48 D5:33.6 E5:4.8 F5:4.8 G5:4.8 A5:96' }, 'C5:2 D5~:4 5:4{[~D5:8 E5:16 F5:16 G5:16]} | A5:1'],
    [{ metres: [[1, 16], [4, 4]], R: 'G4:6 C5:48 D5:36 F5:4 G5:4 A5:4 B5:96' }, 'G4:16 | C5:2 D5:4. 3:2{[F5:16 G5:16 A5:16]} | B5:1'],
  ];
  for (const [played, written] of ends) {
    for (const bpm of [60, 126, 150]) {
      const chart = buildChart({ ...songOf(played), tempo: [{ tick: 0, bpm }] });
      const notation = notate(chart);
      assert.equal(textOf(notation, 'R'), written, `${bpm} BPM`);
      assert.deepEqual(stepsApart(chart, notation), [], `${bpm} BPM`);
    }
  }
});

test('a broken triplet is written the same, whatever the other hand plays', () => {
  const figures = [
    ['C5:8 D5:8 E5:8', '3:2{[C5:8 D5:8 E5:8]}'],
    ['C5:16 E5:8', '3:2{C5:4 E5:8}'],
    ['C5:8 D5:16', '3:2{C5:8 D5:4}'],
    ['C5:8 r:8 E5:8', '3:2{C5:8 r:8 E5:8}'],
    ['C5:8 D5:8 r:8', '3:2{[C5:8 D5:8] r:8}'],
    ['r:8 D5:8 E5:8', '3:2{r:8 [D5:8 E5:8]}'],
    ['r:8 D5:16', '3:2{r:8 D5:4}'],
    ['r:8 D5:8 r:8', '3:2{r:8 D5:8 r:8}'],
    ['r:16 E5:8', '3:2{r:4 E5:8}'],
    ['C5:12 D5:4 E5:8', '3:2{[C5:8. D5:16 E5:8]}'],
  ];
  const others = ['r:24', 'A2:24', 'A2:12 B2:12', 'A2:6 B2:6 A2:6 B2:6', 'A2:18 B2:6', 'r:12 B2:12', 'A2:8 B2:8 A2:8'];
  const threeAnd = (figure, last) => `${figure} ${figure} ${figure} ${last}`;
  for (const [played, written] of figures) {
    for (const other of others) {
      const accompaniment = `${other} ${other} ${other} ${other}`;
      const right = notate(buildChart(songOf({ R: threeAnd(played, 'F5:24'), L: accompaniment })));
      assert.equal(textOf(right, 'R'), threeAnd(written, 'F5:4'), `over ${other}`);
      const left = notate(buildChart(songOf({ L: threeAnd(played, 'F5:24'), R: accompaniment })));
      assert.equal(textOf(left, 'L'), threeAnd(written, 'F5:4'), `under ${other}`);
    }
  }
});

test('keys that are all let go after the same share of their time are written in full', () => {
  const waltz = {
    metres: [[3, 4]],
    R: `G5:72 E5:48 D5:24 C5:72 r:24 A4+E5:48 F5:36 E5:12 D5:24 C5:24 r:24 B4:24 A4:72 G4:12 A4:12 B4:12 C5:12 D5:12 E5:12
      D5:48 r:24 C5:72`.replace(/\s+/g, ' '),
    L: `C3:24 E3+G3:24 E3+G3:24 C3:24 E3+G3:24 E3+G3:24 A2:24 E3+A3:24 E3+A3:24 A2:24 E3+A3:24 E3+A3:24 D3:24 F3+A3:24 F3+A3:24
      G2:24 F3+B3:24 r:24 F2:24 C3+F3:24 C3+F3:24 G2:24 D3+G3:24 r:24 G2:24 F3+B3:24 r:24 C3:72`.replace(/\s+/g, ' '),
  };
  const ballad = {
    R: `G4:12 A4:12 C5:24 E5:48 D5:36 C5:12 A4:48 r:48 F4:12 G4:12 A4:12 C5:12 D5:30 E5:18 C5:48 B4:96 C5:16 D5:16 E5:16 G5:48
      F5:72 E5:24 C5:96`.replace(/\s+/g, ' '),
    L: 'C3+G3:96 A2+E3:96 F2+C3:96 G2+D3:96 E2+B2:96 C2+G2:96 G2+D3:96 C2+G2:96',
  };
  const steps = {
    key: [-3, true],
    R: `C5:12 r:12 Eb5:6 r:6 G5:12 C6:18 B5:6 C6:24 r:12 G5:12 Ab5:6 G5:6 F5:12 Eb5:24 D5:12 Eb5:12 F5:6 Eb5:6 D5:12 C5:24 r:24
      Eb5:18 D5:6 C5:12 B4:12 C5:48`.replace(/\s+/g, ' '),
    L: 'C3:12 G3:12 Eb3:12 G3:12 C3:12 G3:12 Eb3:12 G3:12 F3:24 Ab3:24 G3:24 B2:24 C3:12 r:12 G2:12 r:12 C3:24 r:24 F2:24 G2:24 C3:48',
  };
  for (const piece of [waltz, ballad, steps]) {
    const song = songOf(piece);
    const written = (shares) => {
      const notes = song.notes.map((note) => ({ ...note, dur: Math.round(note.dur * shares[note.hand]) }));
      const notation = notate(buildChart({ ...song, notes }));
      return HANDS.map((hand) => textOf(notation, hand));
    };
    const full = written({ R: 1, L: 1 });
    for (const share of [0.98, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7]) {
      assert.deepEqual(written({ R: share, L: share }), full, `all held for ${100 * share} %`);
    }
    for (const [R, L] of [[1, 0.9], [0.85, 1], [0.8, 0.9]]) assert.deepEqual(written({ R, L }), full, `${100 * R} % and ${100 * L} %`);
  }
  // What is held in full among the others stays as it is, and what is short on purpose, with rests, stays short.
  const line = ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'G5', 'F5'];
  const [short, off] = [24 * 0.8, 12 * 0.8]; // a quarter and an eighth that are let go early
  const lengths = [24, short, short, 24, off, off, 12, 12, short, short, 12, short, short, 24, off, off];
  const places = [0, 24, 48, 72, 96, 108, 120, 132, 144, 168, 192, 216, 240, 264, 288, 300];
  const notes = places.map((at, i) => [at * UNIT, Math.round(lengths[i] * UNIT), midiOf(line[i % line.length]), 'R']);
  const quarters = 'C5:4 D5:4 E5:4 F5:4';
  assert.equal(
    textOf(notate(buildChart(makeSong(notes))), 'R'),
    `${quarters} | [G5:8 A5:8 G5:8 F5:8] C5:4 D5:4 | E5:8 r:8 F5:4 G5:4 A5:4 | [G5:8 F5:8] r:4 r:2`,
  );
});

test('what is let go inside a triplet can be written in any metre, however near the next note is', () => {
  // The last third of a beat, let go so long before the second 32nd of the next beat that there is a rest between them: that begins at
  // a place of the triplet.
  for (const [num, den] of [[1, 4], [2, 4], [3, 4], [4, 4], [2, 2], [6, 8]]) {
    for (let beat = 0; beat < 4; beat++) {
      const notes = [[0, 12, 60], [16, 3, 64], [27, 12, 67]].map(([at, lasts, midi]) => [(24 * beat + at) * UNIT, lasts * UNIT, midi, 'R']);
      const chart = buildChart(makeSong(notes, { timeSignatures: [{ tick: 0, num, den }] }));
      checkAgainst(chart, read(notate(chart)));
    }
  }
  const cases = [
    ['a third', 'C5:12 r:4 E5:3 r:8 G5:21 r:48', '3:2{C5:4 E5:8\'} r:32 [G5~:16. ~G5:8] r:2'],
    ['short thirds', 'C5:1.5 r:6.5 D5:1.5 r:6.5 E5:1.5 r:6.5 F5:72', '3:2{[C5:8\' D5:8\' E5:8\']} F5:2.'],
    ['a fifth', 'C5:4.8 D5:4.8 E5:4.8 F5:4.8 G5:1.5 r:6.3 A5:21 r:48', '5:4{[C5:16 D5:16 E5:16 F5:16 G5:16]} r:32 [A5~:16. ~A5:8] r:2'],
  ];
  for (const [name, played, right] of cases) assert.equal(textOf(notate(buildChart(songOf({ R: played }))), 'R'), right, name);
  // Chords that are let go anywhere at all, to the tick.
  for (let seed = 1; seed <= 200; seed++) {
    const random = rng(seed);
    const song = randomSong(seed);
    const shares = new Map();
    const notes = song.notes.map((note) => {
      const chord = `${note.hand} ${note.tick}`;
      if (!shares.has(chord)) shares.set(chord, 0.05 + random());
      return { ...note, dur: Math.max(1, Math.round(note.dur * shares.get(chord))) };
    });
    const chart = buildChart({ ...song, notes });
    try {
      checkAgainst(chart, read(notate(chart)), { loose: 10 });
    } catch (error) {
      error.message = `seed ${seed}: ${error.message}`;
      throw error;
    }
  }
});

test('no bar line goes through a step, whatever its hands go by', () => {
  // A chord just before the bar line whose hands are a little apart, under or over triplets that go on behind it.
  const threes = [0, 8, 16, 24, 32].map((at) => [at, 8, 60 + at / 4]);
  const after = [56, 64].map((at) => [at, 8, 60 + at / 4]);
  for (const [one, other] of [HANDS, [...HANDS].reverse()]) {
    for (let before = 1; before <= 5; before += 0.5) {
      for (const apart of [-1.5, -1, -0.5, 0.5, 1, 1.5]) {
        const at = 48 - before;
        const notes = [
          ...[...threes, [at, 56 - at, 71], ...after, [72, 24, 79]].map((note) => [...note, one]),
          ...[[0, at + apart, 48], [at + apart, 72 - at, 52], [72, 24, 48]].map((note) => [...note, other]),
        ];
        const song = makeSong(notes.map(([from, lasts, midi, hand]) => [from * UNIT, lasts * UNIT, midi, hand]), {
          timeSignatures: [{ tick: 0, num: 2, den: 4 }],
        });
        const chart = buildChart(song);
        assert.equal(chart.steps.filter((step) => step.notes.length > 1).length, 3);
        checkAgainst(chart, read(notate(chart)), { off: 5 });
      }
    }
  }
});

test('a chord that both hands roll up to a bar line is written in one bar, at any tempo', () => {
  // A song that was written: the hands roll three keys each, one hand after the other, and the last key is on the first beat of a bar.
  const [beat, bar] = [24 * UNIT, 96 * UNIT];
  let tried = 0;
  for (let bpm = 50; bpm <= 160; bpm++) {
    for (const pace of [40, 50, 67]) { // ms from key to key
      const line = 4 * bar;
      const [from, to] = [line - beat, line + 2 * beat];
      const notes = [];
      for (let at = 0; at < 8 * bar; at += beat / 2) {
        if (at >= from && at < to) continue;
        notes.push([at, beat / 2, 74, 'R']);
        if (at % beat === 0) notes.push([at, beat, 41, 'L']);
      }
      for (let i = 0; i < 6; i++) {
        const at = Math.round(line - ((5 - i) * pace * bpm * beat) / 60000);
        notes.push([at, to - at, 36 + 7 * i, i < 3 ? 'L' : 'R']);
      }
      const chart = buildChart(makeSong(notes, { tempo: [{ tick: 0, bpm }] }));
      const chord = chart.steps.find((step) => step.notes.length === 6);
      if (!chord) continue; // the last keys of a slow roll are nearer to the beat than to one another
      tried += 1;
      const isStruck = (event) => event.step === chord.index && event.notes.some((note) => !note.tieFrom);
      const bars = notate(chart).measures.flatMap(({ staves }, i) => HANDS.filter((hand) => (
        staves[hand].voices.some(({ events }) => events.some(isStruck))
      )).map((hand) => `${hand} in bar ${i}`));
      assert.equal(bars.length, 2);
      assert.equal(new Set(bars.map((text) => text.slice(2))).size, 1, `${pace} ms from key to key at ${bpm} BPM: ${bars}`);
    }
  }
  assert.ok(tried > 200, `${tried} chords`);
});

test('where one hand is practised, what it strikes while the other one rolls a chord up to a bar line is written before the line', () => {
  // The last value of the tune comes after the first key of the chord, and its hand has nothing on the line.
  const written = (hands, played, bpm = 120) => {
    const chart = buildChart({ ...songOf(played), tempo: [{ tick: 0, bpm }] }, { hands });
    const notation = notate(chart);
    assert.deepEqual(stepsApart(chart, notation), [], hands);
    return HANDS.map((hand) => textOf(notation, hand));
  };
  assert.deepEqual(written('right', {
    R: 'C5:24 D5:24 E5:24 F5:18 G5:6 r:24 A5:24 G5:48', L: ['C3:48 G2:41.6 C2:102.4', 'r:92.8 G2:99.2', 'r:96 E3:96'],
  }), ['C5:4 D5:4 E5:4 [F5:8. G5:16] | r:4 A5:4 G5:2', 'C3:2 G2~:4 ~G2:8. r:16 | *C2+G2+E3:1']);
  assert.deepEqual(written('left', {
    R: ['C5:48 G5:41.6 C4:102.4', 'r:92.8 G4:99.2', 'r:96 E5:96'], L: 'C3:24 D3:24 E3:24 F3:18 G3:6 r:24 A3:24 G3:48',
  }), ['C5:2 G5~:4 ~G5:8. r:16 | *C4+G4+E5:1', 'C3:4 D3:4 E3:4 [F3:8. G3:16] | r:4 A3:4 G3:2']);
  // The chord is on the line also where the tune has a note there, and its last value begins with the first key of the chord.
  assert.deepEqual(written('right', {
    R: 'C5:24 D5:24 E5:24 F5:18 G5:6 A5:24 r:24 G5:48', L: ['C3:48 G2:42 C2:102', 'r:92 G2:100', 'r:94 C3:98', 'r:96 E3:96'],
  }), ['C5:4 D5:4 E5:4 [F5:8. G5:16] | A5:4 r:4 G5:2', 'C3:2 G2~:4 ~G2:8. r:16 | *C2+G2+C3+E3:1']);
  // But the small notes of both hands go over the line together.
  assert.deepEqual(written('right', {
    R: 'C5:24 D5:24 E5:24 F5:23.3 C#5:0.7 B4:96', L: 'C3:24 D3:24 E3:24 F3:21.95 E2:0.65 Eb2:0.7 F#2:0.7 D2:96',
  }, 43), ['C5:4 D5:4 E5:4 F5:4 | C#5:g B4:1', 'C3:4 D3:4 E3:4 F3:4 | E2:g Eb2:g F#2:g D2:1']);
  // A chord of its own that ends before the line is written before it as well, also where a small note follows that leads over the line.
  assert.deepEqual(written('left', {
    R: ['C5:48 E5:45.2 C5:98.8', 'r:94.6 E5:97.4', 'r:96 G5:96'], L: ['C3:48 G2:45.2 E3:98.8', 'r:94.6 G3:97.4', 'r:95.1 B2:0.9 C4:96'],
  }, 60), ['C5:2 E5:2 | *C5+E5+G5:1', 'C3:2 G2~:4. [~G2:16. *E3~+G3~:32] | ~E3+~G3:1 / B2:g C4:1']);
  // The first at any tempo, with a chord that takes more or less of the beat.
  const [beat, line] = [24 * UNIT, 2 * 96 * UNIT];
  for (let bpm = 50; bpm <= 200; bpm += 5) {
    for (const pace of [50, 67]) { // ms from key to key
      const between = Math.round((pace * bpm * beat) / 60000);
      for (const value of [beat / 4, beat / 3, beat / 2]) {
        const notes = Array.from({ length: 7 }, (_, i) => [[i * beat, beat, 72 + (i % 3), 'R'], [i * beat, beat, 48, 'L']]).flat();
        notes.push([line - beat, beat - value, 72, 'R'], [line - value, value, 74, 'R'], [line + beat, beat, 72, 'R']);
        for (const i of [0, 1, 2]) notes.push([line - (2 - i) * between, 3 * beat + (2 - i) * between, 36 + 7 * i, 'L']);
        const chart = buildChart(makeSong(notes, { tempo: [{ tick: 0, bpm }] }), { hands: 'right' });
        assert.deepEqual(stepsApart(chart), [], `${pace} ms from key to key at ${bpm} BPM, ${value} ticks before the line`);
      }
    }
  }
  // And the chord of its own with the small note after it: the hand rolls two or three keys with the first ones of the other.
  for (let bpm = 30; bpm <= 200; bpm += 10) {
    for (const pace of [40, 50, 67]) {
      const between = Math.round((pace * bpm * beat) / 60000);
      for (const keys of [2, 3]) {
        const rolled = (hand, count, low) => (
          Array.from({ length: count }, (_, i) => [line - (keys - i) * between, 4 * beat + (keys - i) * between, low + 4 * i, hand])
        );
        const notes = Array.from({ length: 7 }, (_, i) => [[i * beat, beat, 72, 'R'], [i * beat, beat, 48 + (i % 3), 'L']]).flat();
        const small = line - Math.round(between / 2);
        notes.push(...rolled('R', keys + 1, 60), ...rolled('L', keys, 36), [small, line - small, 35, 'L'], [line, 4 * beat, 47, 'L']);
        const chart = buildChart(makeSong(notes, { tempo: [{ tick: 0, bpm }] }), { hands: 'left' });
        assert.deepEqual(stepsApart(chart), [], `${keys} keys of its own, ${pace} ms from key to key at ${bpm} BPM`);
      }
    }
  }
});

test('a chord that is rolled up to a bar line while the other hand goes on is written in the bar it is counted to', () => {
  // The left hand rolls every chord up to its beat. So most keys are off the grid, and the chart goes by where they are struck: the
  // last chord begins before the line, with the first note of a turn, and the last note of the turn is a small one that leads over it.
  const [beat, line, between] = [24 * UNIT, 2 * 96 * UNIT, 73]; // 60 ms from key to key
  const rolled = (to, lasts, keys) => keys.map((midi, i) => [to - (2 - i) * between, lasts + (2 - i) * between, midi, 'L']);
  const notes = [];
  for (let at = 0; at < line - beat; at += beat) {
    notes.push([at, beat, 72, 'R']);
    if (at > 0) notes.push(...rolled(at, beat - 10, [48, 52, 55]));
  }
  notes.push([line - beat, beat - 120, 72, 'R'], ...[74, 76, 77, 76].map((midi, i) => [line - 120 + 30 * i, 29, midi, 'R']));
  notes.push([line, 2 * beat, 74, 'R'], ...rolled(line, 2 * beat, [36, 43, 52]));
  const chart = buildChart(makeSong(notes, { tempo: [{ tick: 0, bpm: 152 }] }));
  const [chord, , last] = chart.steps.slice(-3);
  assert.deepEqual([chord.notes.length, chord.bar, last.bar], [4, 2, 3]);
  const notation = notate(chart);
  assert.deepEqual(stepsApart(chart, notation), []);
  const written = textOf(notation, 'L').split(' | ').slice(1);
  assert.deepEqual(written, [`${'*C3+E3+G3:4 '.repeat(3)}r:8 r:16 *C2~+G2~+E3~:16`, '~C2+~G2+~E3:2 r:2']);
});

test('a chord that is rolled up to a beat is on it, also where the other hand begins a step of its own meanwhile', () => {
  // The other hand has a small note before what it strikes on the third beat. The bars count from one, or from zero where a single beat
  // comes before the first whole one.
  const [quarter, beat] = [24 * UNIT, 48 * UNIT];
  for (const from of [0, quarter]) {
    const timeSignatures = [...(from ? [{ tick: 0, num: 1, den: 4 }] : []), { tick: from, num: 4, den: 4 }];
    for (const [rolling, other] of ['LR', 'RL']) {
      for (const [bpm, pace, small] of [[120, 60, 40], [90, 60, 60], [150, 55, 30], [72, 67, 80]]) { // ms: to the next key, the small note
        const [between, short] = [pace, small].map((ms) => Math.round((ms * bpm * quarter) / 60000));
        const notes = from ? [[0, from, 67, 'R'], [0, from, 43, 'L']] : [];
        const add = (at, to, midi, hand) => notes.push([from + at, to - at, midi, hand]);
        const low = { L: 48, R: 72 };
        add(0, beat - 2 * between, low[rolling], rolling);
        [0, 4, 7].forEach((up, i) => add(beat - (2 - i) * between, 2 * beat, low[rolling] + up, rolling));
        add(0, beat - short, low[other], other);
        add(beat - short, beat, low[other] + 2, other);
        add(beat, 2 * beat, low[other] + 4, other);
        const chart = buildChart(makeSong(notes, { timeSignatures, tempo: [{ tick: 0, bpm }] }));
        const notation = notate(chart);
        const lastBar = (hand) => textOf(notation, hand).split(' | ').slice(-1)[0];
        const label = `${rolling} rolls, ${pace} ms from key to key, a small note of ${small} ms, ${bpm} BPM, first bar from ${from}`;
        assert.equal(lastBar(rolling).split(' ').slice(-1)[0], { L: '*C3+E3+G3:2', R: '*C5+E5+G5:2' }[rolling], label);
        assert.equal(lastBar(other), { L: 'C3:2 D3:g E3:2', R: 'C5:2 D5:g E5:2' }[other], label);
        assert.deepEqual(stepsApart(chart, notation), [], label);
      }
    }
  }
});

test('a bar of five or seven has the grouping of the piece, or the one that both hands give it', () => {
  const usual = { R: 'C5:12 D5:12 E5:24 F5:36', L: 'C3:24 E3:24 G3:36' };
  const notations = (bars, metre = [7, 8]) => {
    const [R, L] = HANDS.map((hand) => bars.map((bar) => bar[hand]).join(' '));
    const notation = notate(buildChart(songOf({ metres: [metre], R, L })));
    read(notation);
    checkStyle(notation);
    assert.deepEqual(notation.measures.map(({ newMetre }) => newMetre), bars.map((_, i) => i === 0), 'the metre is written once');
    return HANDS.map((hand) => textOf(notation, hand).split(' | '));
  };
  const [right, left] = notations([usual, usual, { R: 'C5:12 D5:12 E5:12 F5:24 G5:24', L: 'C3:36 G3:24 E3:24' }, usual]);
  assert.deepEqual([right[2], left[2]], ['[C5:8 D5:8 E5:8] F5:4 G5:4', 'C3:4. G3:4 E3:4']);
  for (const i of [0, 1, 3]) assert.deepEqual([right[i], left[i]], ['[C5:8 D5:8] E5:4 F5:4.', 'C3:4 E3:4 G3:4.'], `bar ${i + 1}`);
  // One hand by itself goes against the grouping, and is written against it.
  const [alone, below] = notations([usual, usual, { ...usual, R: 'C5:36 F5:24 G5:24' }, usual]);
  assert.deepEqual([alone[2], below[2]], ['C5~:4 [~C5:8 F5~:8] ~F5:8 G5:4', 'C3:4 E3:4 G3:4.']);
  const [five, bass] = notations([
    { R: 'C5:24 D5:24 E5:24 F5:48', L: 'C3:72 G2:48' }, { R: 'C5:72 D5:48', L: 'C3:72 G2:48' }, { R: 'C5:48 D5:72', L: 'C3:48 G2:72' },
  ], [5, 4]);
  assert.deepEqual([five[2], bass[2]], ['C5:2 D5:2.', 'C3:2 G2:2.']);
});

test('another key by transposition: signature, names and signs go with it', () => {
  const song = songOf({ key: [-5, true], R: 'Bb4:24 A4:24 Bb4:24 Gb5:24 E5:48 F5:48' });
  const written = (transpose) => {
    const notation = notate(buildChart(song, { transpose }));
    return `${notation.signature}: ${textOf(notation, 'R')}`;
  };
  assert.equal(written(0), '-5: B4:4 A=4:4 B4:4 G5:4 | E=5:2 F5:2');
  assert.equal(written(1), '2: B4:4 A#4:4 B4:4 G5:4 | E#5:2 F5:2');
  assert.equal(written(2), '-3: C5:4 B=4:4 C5:4 A5:4 | F#5:2 G5:2');
  assert.equal(written(5), '-6: E5:4 D=5:4 E5:4 C6:4 | A=5:2 B5:2');
  assert.equal(written(-1), '0: A4:4 G#4:4 A4:4 F5:4 | D#5:2 E5:2');
  // The leading note stands below its tonic in keys with sharps too, and not beside it with a natural.
  assert.equal(written(-4), '3: F4:4 E#4:4 F4:4 D5:4 | B#4:2 C5:2');
  // Nothing takes two signs: what would be F double sharp is a G.
  assert.equal(written(3), '4: C5:4 B#4:4 C5:4 A5:4 | G=5:2 G#5:2');
});

test('what is plain in one octave after it was altered in another gets a sign to remind, once', () => {
  const written = (R) => textOf(notate(buildChart(songOf({ key: [-5, true], R }))), 'R');
  // In the same bar, and back again, where the sign is needed; and over the bar line, in the next bar only.
  assert.equal(written('A4:24 Ab5:24 Ab5:24 Ab4:24 Ab5:96'), 'A=4:4 A(b)5:4 A5:4 Ab4:4 | A5:1');
  assert.equal(written('G4:48 F4:48 Gb5:48 Gb5:48 Gb4:96'), 'G=4:2 F4:2 | G(b)5:2 G5:2 | G4:1');
  assert.equal(written('G4:48 F4:48 F4:96 Gb5:96'), 'G=4:2 F4:2 | F4:1 | G5:1');
  assert.equal(written('A4+Ab5:48 Ab5:48'), 'A=4+A(b)5:2 A5:2');
  // What is altered in both octaves takes its sign in both.
  assert.equal(written('A4:48 A5:48'), 'A=4:2 A=5:2');
});

test('a key is spelled alike in every key of the music: a tune takes as many signs in F sharp minor as in B flat minor', () => {
  const signsAt = (song, transpose) => {
    const { signature, measures } = notate(buildChart(song, { transpose }));
    const all = measures.flatMap(({ staves }) => HANDS.flatMap((hand) => staves[hand].voices.flatMap(({ events }) => events)));
    return { signature, signs: all.flatMap(({ notes }) => notes).filter(({ sign }) => sign).length };
  };
  // The raised notes take a sign: A, E, G and A, D. In the bar after that G and A, the A flat and the G flat take one to remind.
  const tune = songOf({
    key: [-5, true],
    R: `Bb4:24 A4:24 Bb4:24 C5:24 Db5:24 E5:24 F5:24 Gb5:24 F5:24 G5:24 A5:24 Bb5:24
      Bb5:24 Ab5:24 Gb5:24 F5:24 D5:24 Eb5:24 D5:48`.replace(/\s+/g, ' '),
  });
  for (const [transpose, signature] of [[0, -5], [-4, 3], [1, 2], [-3, -2], [5, -6]]) {
    assert.deepEqual(signsAt(tune, transpose), { signature, signs: 7 }, `moved by ${transpose}`);
  }
  // In C sharp minor the E would be an F double sharp. It is a G, and the G sharp after it takes a sign as well.
  assert.deepEqual(signsAt(tune, 3), { signature: 4, signs: 8 });
  // The song is in major, and leads to the third of its key from the second, raised: with an E sharp in D major and a B sharp in A
  // major it has as many signs there as in C and in B flat.
  // (In its own key, D flat, a lowered seventh is called B and not C flat, and stands on the line of the sixth.)
  const { signs } = signsAt(SONG, -1);
  for (const [transpose, signature] of [[1, 2], [-4, 3], [-3, -2]]) {
    assert.deepEqual(signsAt(SONG, transpose), { signature, signs }, `the song moved by ${transpose}`);
  }
  // In E major and in B major the raised second would take two sharps: it is the third with a natural, and that takes its sharp back.
  const [inE, inB] = [signsAt(SONG, 3), signsAt(SONG, -2)];
  assert.deepEqual([inE.signature, inB.signature, inB.signs], [4, 5, inE.signs]);
  assert.ok(inE.signs > signs);
});

test('a chord outside the key stands on the staff as a chord, and is named so', () => {
  // In G major the chords of G major, F sharp major and D sharp minor: each a line, the next but one and the one after that.
  const chords = [[67, 71, 74], [66, 70, 73], [63, 66, 70]];
  const key = keyFromSignature(1, false);
  const chart = buildChart(makeSong(chords.flatMap((chord, bar) => chord.map((midi) => [bar * 1920, 1920, midi, 'R'])), { key }));
  const heads = notate(chart).measures.flatMap(({ staves }) => staves.R.voices[0].events.map(({ notes }) => notes));
  assert.deepEqual(heads.map((notes) => notes.map(({ line, sign }) => [line, sign])), [
    [[4, null], [6, null], [8, null]],
    [[3, null], [5, 'sharp'], [7, 'sharp']],
    [[1, 'sharp'], [3, null], [5, 'sharp']],
  ]);
  const names = chart.steps.map(({ notes }) => notes.map(({ midi }) => noteName(midi, { key: chart.song.key, octave: false })).join(' '));
  assert.deepEqual(names, ['G B D', 'F# A# C#', 'D# F# A#']);
  // Where a white key is a raised degree the staff has its line, and the names have the plain one: G sharp major in E major.
  const inE = { tonic: 'E', mode: 'major', accidentals: 4 };
  const { key: raising } = buildChart(makeSong([68, 72, 75].map((midi) => [0, 960, midi, 'R']), { key: inE })).song;
  assert.deepEqual([placeOnStaff(72, raising), noteName(72, { key: raising })], [{ line: 6, alter: 1 }, 'C5']);
  assert.deepEqual(placeOnStaff(72, inE), { line: 7, alter: 0 });
});

// Print writes the raised degrees of keys with sharps as such, where noteName of theory.js has the plain name of a white key: which of F
// and C are E sharp and B sharp, by the number of sharps. (With six or seven the signature writes the others so.)
const RAISED = {
  major: { 4: 'F', 5: 'FC', 6: 'C' },
  minor: { 2: 'F', 3: 'FC', 4: 'FC', 5: 'FC', 6: 'C' },
};

test('every key of the piano is named on the staff as everywhere else, in every key, but for E sharp and B sharp', () => {
  // By fourths, which say nothing of how the notes between the degrees are to be written.
  const notes = Array.from({ length: 128 }, (_, i) => [i * 480, 480, (i * 5) % 128, 'R']);
  const keys = [null, ...[false, true].flatMap((minor) => Array.from({ length: 15 }, (_, i) => keyFromSignature(i - 7, minor)))];
  for (const key of keys) {
    const notation = notate(buildChart(makeSong(notes, { key })));
    assert.equal(notation.signature, key ? key.accidentals : 0);
    const struck = read(notation).R;
    const signature = signatureOf(notation.signature);
    const heads = notation.measures.flatMap(({ staves }) => staves.R.voices[0].events.flatMap((event) => event.notes));
    assert.equal(struck.length, 128);
    for (const { midi, line, sign } of heads) {
      // Only C sharp minor and its like have two of one line in a bar here, so what has no sign is what the signature says.
      const alter = midi - 12 * (Math.floor(line / 7) + 5) - NATURALS[letterOf(line)];
      const name = `${'CDEFGAB'[letterOf(line)]}${alter < 0 ? 'b' : alter > 0 ? '#' : ''}${Math.floor(line / 7) + 4}`;
      const plain = 'C.D.EF.G.A.B'[midi % 12];
      const isRaised = plain !== '.' && RAISED[key?.mode ?? 'major'][notation.signature]?.includes(plain);
      const meant = isRaised ? noteName(midi - 1, {}).replace(/^[EB]/, '$&#') : noteName(midi, { key });
      assert.equal(name, meant, `key ${midi} with ${notation.signature}, ${key?.mode}`);
      assert.deepEqual(placeOnStaff(midi, key), { line, alter }, `${name} is found there by others as well`);
      if (!sign && alter !== signature[letterOf(line)]) assert.ok(heads.some((other) => other.line === line && other.sign), name);
    }
  }
});

test('a key that is not in the music gets the line and the sign that it needs in its bar', () => {
  const ALTERS = { doubleFlat: -2, flat: -1, natural: 0, sharp: 1, doubleSharp: 2 };
  let naturals = 0;
  // Five flats, three sharps, four, and one flat: in major, as the song is, and as if it were in the minor key with that signature.
  for (const [transpose, minor] of [0, -4, 3, 4].flatMap((by) => [[by, false], [by, true]])) {
    const chart = buildChart({ ...SONG, key: keyFromSignature(-5, minor) }, { transpose });
    const { signature, measures } = notate(chart);
    const { key } = chart.song;
    for (const measure of measures.slice(0, 40)) {
      for (const hand of HANDS) {
        const signed = measure.staves[hand].voices.flatMap(({ events }) => (
          events.flatMap(({ at, grace, notes }) => notes.filter(({ sign }) => sign).map((note) => ({ at: grace ? at - 0.1 : at, ...note })))
        )).sort((a, b) => a.at - b.at);
        for (const at of [0, 36, Infinity]) {
          for (let midi = 40; midi < 90; midi++) {
            const { line, sign, ...others } = strayNote(midi, { key, measure, hand, at });
            assert.deepEqual(others, { midi });
            // What a head without a sign says there.
            const before = signed.filter((note) => note.line === line && note.at < at).pop();
            const plain = before ? ALTERS[before.sign] : signatureOf(signature)[letterOf(line)];
            const natural = 12 * (Math.floor(line / 7) + 5) + NATURALS[letterOf(line)];
            assert.equal(natural + (sign ? ALTERS[sign] : plain), midi, `${midi} in bar ${measure.number}, ${hand}, ${at}`);
            if (sign === 'natural') {
              assert.notEqual(plain, 0, 'a natural takes something back');
              naturals++;
            }
            if (!sign) assert.equal(plain, 0, 'what is flat or sharp says so by itself');
          }
        }
      }
    }
  }
  assert.ok(naturals > 1000);
  // Without a bar, and without a key.
  assert.deepEqual(strayNote(77, { key: keyFromSignature(3, true), hand: 'R' }), { midi: 77, line: 9, sign: 'sharp' }, 'E sharp');
  assert.deepEqual(strayNote(77, { key: keyFromSignature(3, false), hand: 'R' }), { midi: 77, line: 10, sign: 'natural' }, 'F in A major');
  assert.deepEqual(strayNote(77, { key: null, hand: 'R' }), { midi: 77, line: 10, sign: null });
});

// ------------------------------------------------------------- played by hand

// A song played by somebody at `bpm`: every chord is off by about `spread` seconds, its notes a little among themselves, and most
// keys are let go somewhat early. Every note keeps where it was meant to be as `meant`, in ticks.
function playedByHand(song, seed, spread, bpm) {
  const random = rng(seed * 7919 + 13);
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const perSecond = (bpm / 60) * song.ppq;
  const chords = new Map();
  const notes = song.notes.map((note) => {
    const chord = `${note.hand}${note.tick}`;
    if (!chords.has(chord)) chords.set(chord, 0.95 * spread * normal());
    const tick = Math.max(0, Math.round(note.tick + (chords.get(chord) + 0.3 * spread * normal()) * perSecond));
    const early = Math.min(0.04, (0.12 * note.dur) / perSecond) * random() - 0.3 * spread * normal();
    return { ...note, tick, dur: Math.max(song.ppq / 24, Math.round(note.dur - early * perSecond)), meant: note.tick };
  });
  notes.sort((a, b) => a.tick - b.tick || a.midi - b.midi || (a.hand < b.hand ? -1 : 1));
  // A key comes up before it is struck again.
  const latest = new Map();
  for (const note of notes) {
    const id = `${note.hand}${note.midi}`;
    const before = latest.get(id);
    if (before) before.dur = Math.max(1, Math.min(before.dur, note.tick - before.tick));
    latest.set(id, note);
  }
  const endTick = notes.reduce((end, note) => Math.max(end, note.tick + note.dur), song.endTick);
  return { ...song, notes, tempo: [{ tick: 0, bpm }], endTick };
}

// The share of the keys that are written where they were meant to be.
function shareMeant(song, struck) {
  let right = 0;
  for (const hand of HANDS) {
    for (const note of song.notes.filter((other) => other.hand === hand)) {
      const places = struck[hand].filter(({ midi }) => midi === note.midi).map(({ at }) => at * (song.ppq / QUARTER));
      const nearest = places.reduce((best, at) => (Math.abs(at - note.tick) < Math.abs(best - note.tick) ? at : best), Infinity);
      if (same(nearest, note.meant)) right++;
    }
  }
  return right / song.notes.length;
}

test('random pieces played by hand: every step once, in order, near where it was struck', () => {
  let shares = 0;
  let count = 0;
  for (let seed = 1; seed <= 240; seed++) {
    const [spread, bpm] = [[0.03, 100], [0.03, 120], [0.015, 90], [0.045, 140]][seed % 4];
    const song = playedByHand(randomSong(seed), seed, spread, bpm);
    for (const hands of ['both', seed % 2 ? 'right' : 'left']) {
      const chart = buildChart(song, { hands });
      try {
        const notation = notate(chart);
        const struck = read(notation);
        // Nothing goes farther than a sixth of a beat to its place; a chord goes as one, which adds what it is spread by.
        checkAgainst(chart, struck, { off: 5.5, loose: 9, early: 0.5 });
        checkStyle(notation);
        if (spread === 0.015 && hands === 'both' && song.notes.length) {
          shares += shareMeant(song, struck);
          count++;
        }
      } catch (error) {
        error.message = `seed ${seed}, ${hands}: ${error.message}`;
        throw error;
      }
    }
  }
  assert.ok(shares / count > 0.9, `${((100 * shares) / count).toFixed(1)} % are written where they were meant to be`);
});

const eventsOf = ({ measures }) => measures.flatMap(({ number, staves }) => (
  HANDS.flatMap((hand) => staves[hand].voices.flatMap(({ events }) => events.map((event) => ({ ...event, bar: number }))))
));

// The steps that are struck in another bar on the sheet than the one the chart counts them to, which is what the header, the sections and
// the loops go by.
function stepsApart(chart, notation = notate(chart)) {
  const bars = chart.steps.map(() => new Set());
  for (const { step, bar, notes } of eventsOf(notation)) if (step >= 0 && notes.some((note) => !note.tieFrom)) bars[step].add(bar);
  return chart.steps.filter(({ index, bar }) => bars[index].size !== 1 || !bars[index].has(bar)).map(({ index }) => index);
}

test('random pieces played by hand: every step is written in the bar it is counted to', () => {
  let steps = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const [spread, bpm] = [[0.01, 100], [0.015, 90], [0.015, 120], [0.02, 60], [0.02, 120], [0.03, 100]][seed % 6];
    const song = playedByHand(randomSong(seed), seed, spread, bpm);
    for (const hands of ['both', 'right', 'left']) {
      const chart = buildChart(song, { hands });
      assert.deepEqual(stepsApart(chart), [], `seed ${seed}, ${hands}`);
      steps += chart.steps.length;
    }
  }
  assert.ok(steps > 30000, `${steps} steps`);
});

test('and so is every step of a song of which somebody has played no more than a part', () => {
  // One hand, or some of the chords of both; the rest is on the grid.
  let steps = 0;
  for (let seed = 1; seed <= 240; seed++) {
    const random = rng(seed);
    const [spread, bpm] = [[0.012, 90], [0.012, 120], [0.02, 100], [0.02, 144]][seed % 4];
    const share = [0.1, 0.3, 0.45, 0.6, 0.75][seed % 5];
    const played = new Map();
    const isPlayed = seed % 3 ? ({ hand, meant }) => {
      const chord = `${hand} ${meant}`;
      if (!played.has(chord)) played.set(chord, random() < share);
      return played.get(chord);
    } : ({ hand }) => hand === HANDS[seed % 2];
    const { notes, ...rest } = playedByHand(randomSong(seed), seed, spread, bpm);
    const mixed = notes.map((note) => (isPlayed(note) ? note : { ...note, tick: note.meant }));
    mixed.sort((a, b) => a.tick - b.tick || a.midi - b.midi);
    for (const hands of ['both', 'right', 'left']) {
      const chart = buildChart({ ...rest, notes: mixed }, { hands });
      assert.deepEqual(stepsApart(chart), [], `seed ${seed}, ${hands}`);
      steps += chart.steps.length;
    }
  }
  assert.ok(steps > 24000, `${steps} steps`);
  // A tune that is played to chords as a program writes them. One of its notes is on a 32nd before a bar line, to the tick, and stays
  // there, however soon the chord on the line comes after it.
  const chords = Array.from({ length: 16 }, (_, i) => [48, 52, 55].map((midi) => [i * PPQ, PPQ, midi, 'L'])).flat();
  const off = [9, -14, 17, -11, 13, -19, 10, -16];
  const tune = Array.from({ length: 31 }, (_, i) => [(i * PPQ) / 2 + (i === 16 ? -PPQ / 8 : off[i % 8]), 200, 72 + (i % 5), 'R']);
  for (const bpm of [100, 160, 200, 240]) {
    const chart = buildChart(makeSong([...chords, ...tune], { tempo: [{ tick: 0, bpm }] }));
    assert.deepEqual(stepsApart(chart), [], `${bpm} BPM`);
    assert.equal(chart.steps.find(({ tick }) => tick === 8 * PPQ - PPQ / 8).bar, 2);
  }
});

test('and so is the last note, however little before the end of a bar it is struck, and the first note keeps its place', () => {
  for (const ppq of [96, 120, 400, 480, 800, 960]) {
    for (const ticks of [0, 1, 2, 3, 5, ppq / 24]) {
      const beats = [0, 1, 2].map((beat) => [beat * ppq, ppq, 60 + beat, 'R']);
      const chart = buildChart(makeSong([...beats, [4 * ppq - ticks, ppq / 8, 72, 'R']], { ppq }));
      assert.deepEqual(stepsApart(chart), [], `${ticks} ticks of ${ppq} before the line`);
    }
  }
});

test('and so is every small note that leads to a first beat, as programs write them and as somebody plays them', () => {
  let [all, behind] = [0, 0];
  for (let seed = 1; seed <= 160; seed++) {
    const random = rng(seed);
    const bpm = [66, 84, 100, 126][seed % 4];
    const each = [0.04, 0.05, 0.065][seed % 3];
    const written = randomSong(seed);
    const song = seed % 2 ? playedByHand(written, seed, 0.012, bpm) : { ...written, tempo: [{ tick: 0, bpm }] };
    const lines = new Set(songBars(written).map(({ tick }) => tick));
    const notes = song.notes.map((note) => ({ ...note }));
    const lineOf = new Map(); // the small notes, each with the bar line that it leads over
    const nameOf = ({ hand, tick, midi }) => `${hand} ${tick} ${midi}`;
    for (const hand of HANDS) {
      const own = notes.filter((note) => note.hand === hand);
      for (const main of own.filter(({ tick, meant = tick }) => lines.has(meant))) {
        // One to three of them, where there is room, and what the hand holds until then it lets go in time.
        const count = 1 + Math.floor(random() * 3);
        const at = Array.from({ length: count + 1 }, (_, i) => Math.round(main.tick - ((count - i) * each * bpm * song.ppq) / 60));
        const before = own.filter((note) => note.tick < main.tick);
        if (!before.length || before[before.length - 1].tick > main.tick - 3 * (main.tick - at[0]) || random() < 0.4) continue;
        for (const note of before) note.dur = Math.min(note.dur, at[0] - note.tick);
        for (let i = 0; i < count; i++) {
          const small = { tick: at[i], dur: at[i + 1] - at[i], midi: main.midi + 13 + i, hand, vel: 80 };
          lineOf.set(nameOf(small), main.meant ?? main.tick);
          notes.push(small);
        }
      }
    }
    notes.sort((a, b) => a.tick - b.tick || a.midi - b.midi);
    for (const hands of ['both', 'right', 'left']) {
      const chart = buildChart({ ...song, notes }, { hands });
      const notation = notate(chart);
      assert.deepEqual(stepsApart(chart, notation), [], `seed ${seed}, ${hands}`);
      checkStyle(notation);
      if (seed % 2) checkAgainst(chart, read(notation), { off: 5.5, loose: 9, early: 0.5 });
      const values = new Set(eventsOf(notation).filter(({ grace }) => !grace).map(({ step }) => step));
      for (const { index, bar, notes: struck } of chart.steps) {
        const { tick } = chart.bars.find(({ number }) => number === bar);
        const mine = struck.map((note) => lineOf.get(nameOf(note))).filter((line) => line !== undefined);
        const ofBar = mine.filter((line) => line === tick).length;
        assert.ok(ofBar < struck.length || !values.has(index), `seed ${seed}, ${hands}, step ${index}: a small note is written as a value`);
        all += mine.length;
        behind += ofBar;
      }
    }
  }
  assert.ok(all > 1500 && behind > 0.85 * all, `${behind} of ${all} small notes are behind the line`);
});

const PROOF = process.env.PIANO_PROOF;
test('the same holds for every MIDI file there is to try', { skip: !PROOF && 'needs MIDI files: set PIANO_PROOF to their folder' }, () => {
  for (const name of readdirSync(PROOF).filter((file) => file.endsWith('.mid'))) {
    const song = songFromMidi(parseMidi(readFileSync(`${PROOF}/${name}`)), { id: 'imported', title: name });
    for (const hands of ['both', 'right', 'left']) assert.deepEqual(stepsApart(buildChart(song, { hands })), [], `${name}, ${hands}`);
  }
});

// The same song with some chords of three keys or more rolled: `isRolled` tells which, by the hand and the tick where they are written.
// There are `pace` seconds from key to key, or what it says for each, and all are let go where they were. `before`: a chord ends where it
// is written, in place of beginning there. Also returned is how many there are in each hand.
function withRolls(song, bpm, pace, isRolled = () => true, { isDown = false, before = false } = {}) {
  const placeOf = (note) => note.meant ?? note.tick; // playedByHand has moved it from there
  const chords = new Map();
  for (const note of song.notes) {
    const id = `${note.hand} ${placeOf(note)}`;
    chords.set(id, [...(chords.get(id) ?? []), note]);
  }
  const waves = { R: 0, L: 0 };
  const moved = new Map();
  for (const chord of chords.values()) {
    const [{ hand }] = chord;
    if (chord.length < 3 || !isRolled(hand, placeOf(chord[0]))) continue;
    waves[hand] += 1;
    chord.sort((a, b) => (isDown ? b.midi - a.midi : a.midi - b.midi));
    let late = 0;
    const after = chord.map((note, i) => (late += i === 0 ? 0 : typeof pace === 'function' ? pace() : pace));
    chord.forEach((note, i) => moved.set(note, Math.round(((after[i] - (before ? late : 0)) * bpm * song.ppq) / 60)));
  }
  const notes = song.notes.map((note) => {
    const off = moved.get(note) ?? 0;
    return { ...note, tick: note.tick + off, dur: Math.max(1, note.dur - off) };
  });
  notes.sort((a, b) => a.tick - b.tick || a.midi - b.midi);
  return [{ ...song, notes, tempo: [{ tick: 0, bpm }] }, waves];
}

// Chords in both hands, one after the other and at once, long ones and quarters, between single notes and chords of two keys; and what is
// written for each hand where none of them is rolled.
const TO_ROLL = songOf({
  R: `E5:24 D5:24 C5:12 D5:12 E5:24 C5+E5+G5:48 B4+D5+G5:48 A4+C5+F5:24 G5:12 F5:12 E5:48 D5+F5+B5:96
    G5:24 E5:24 F5:12 E5:12 D5:24 C5+E5+A5:24 B4+E5+G#5:24 A5:48 D5+F5+A5:48 B4+D5+G5:48 C5+E5+G5+C6:96`.replace(/\s+/g, ' '),
  L: `C3+G3+E4:48 G2+D3+B3:48 C3:24 G3:24 B2:24 G3:24 F2+C3+A3:24 F3:24 C3+G3+C4:48 G2+F3+B3:96
    C3+G3+E4:96 A2+E3+C4:48 F2+C3+F3+A3:48 D3:24 A3:24 G2+D3:48 C2+G2+E3:96`.replace(/\s+/g, ' '),
});
const NOT_ROLLED = {
  R: `E5:4 D5:4 [C5:8 D5:8] E5:4 | C5+E5+G5:2 B4+D5+G5:2 | A4+C5+F5:4 [G5:8 F5:8] E5:2 | D5+F5+B5:1 | G5:4 E5:4 [F5:8 E5:8] D5:4
    | C5+E5+A5:4 B4+E5+Ab5:4 A=5:2 | D5+F5+A5:2 B4+D5+G5:2 | C5+E5+G5+C6:1`.replace(/\s+/g, ' '),
  L: `C3+G3+E4:2 G2+D3+B3:2 | C3:4 G3:4 B2:4 G3:4 | F2+C3+A3:4 F3:4 C3+G3+C4:2 | G2+F3+B3:1 | C3+G3+E4:1 | A2+E3+C4:2 F2+C3+F3+A3:2
    | D3:4 A3:4 G2+D3:2 | C2+G2+E3:1`.replace(/\s+/g, ' '),
};

// Whichever hand is practised: each chord stands where it is meant, whole, and those that are rolled have a wavy line.
function checkRolls([song, waves], label) {
  for (const hands of ['both', 'right', 'left']) {
    const chart = buildChart(song, { hands });
    const notation = notate(chart);
    assert.deepEqual(stepsApart(chart, notation), [], `${label}, practising ${hands}: steps in another bar than the chart says`);
    for (const hand of HANDS) {
      const text = textOf(notation, hand);
      assert.equal(text.replace(/\*/g, ''), NOT_ROLLED[hand], `${label}, practising ${hands}: ${hand}`);
      assert.equal(text.split('*').length - 1, waves[hand], `${label}, practising ${hands}: wavy lines of ${hand} in ${text}`);
    }
  }
}

test('a chord that is rolled is one chord with a wavy line, where it is written, in a file as programs write it', () => {
  checkRolls([TO_ROLL, { R: 0, L: 0 }], 'as it is');
  for (const bpm of [50, 66, 96, 120, 144]) {
    checkRolls(withRolls(TO_ROLL, bpm, 1 / 15), `all, ${bpm} BPM`);
    checkRolls(withRolls(TO_ROLL, bpm, 1 / 15, undefined, { isDown: true }), `all from above, ${bpm} BPM`);
    checkRolls(withRolls(TO_ROLL, bpm, 1 / 15, (hand) => hand === 'L'), `the left hand, ${bpm} BPM`);
    checkRolls(withRolls(TO_ROLL, bpm, 1 / 15, (hand, tick) => tick === 4 * QUARTER * UNIT), `one, ${bpm} BPM`);
    checkRolls(withRolls(TO_ROLL, bpm, 1 / 15, (hand, tick) => tick > 0, { before: true }), `before their time, ${bpm} BPM`);
  }
  // So is one that is so short that its last key comes as the others are let go.
  const short = songOf({ R: 'C5+E5+G5:12 D5:12 E5:12 F5:12 C5+E5+G5:12 D5:12 E5:24', L: 'C3:48 G2:48' });
  for (const bpm of [100, 120, 140, 150, 160]) {
    const text = textOf(notate(buildChart(withRolls(short, bpm, 1 / 15)[0])), 'R');
    assert.equal(text, '[*C5+E5+G5:8 D5:8 E5:8 F5:8] [*C5+E5+G5:8 D5:8] E5:4', `${bpm} BPM`);
  }
  // What the other hand strikes before the last key has come has its own place.
  const [long] = withRolls(songOf({ R: 'C5:12 D5:12 E5:24 F5:48', L: 'C2+G2+C3+E3+G3+C4:96' }), 144, 1 / 15);
  const notation = notate(buildChart(long));
  assert.deepEqual(HANDS.map((hand) => textOf(notation, hand)), ['[C5:8 D5:8] E5:4 F5:2', '*C2+G2+C3+E3+G3+C4:1']);
});

test('a chord that somebody rolls is one chord with a wavy line, where it is meant, also where most chords are rolled', () => {
  for (const bpm of [60, 90, 126]) {
    for (const pace of [0.045, 0.065, 0.085]) {
      for (const seed of [1, 2]) {
        const random = rng(seed);
        const uneven = () => pace * (0.88 + 0.24 * random());
        const played = playedByHand(TO_ROLL, seed, 0.01, bpm);
        const label = `${1000 * pace} ms, ${bpm} BPM, seed ${seed}`;
        checkRolls(withRolls(played, bpm, uneven, undefined, { isDown: seed === 2 }), `all, ${label}`);
        checkRolls(withRolls(played, bpm, uneven, (hand) => hand === 'L'), `the left hand, ${label}`);
        checkRolls(withRolls(played, bpm, uneven, (hand, tick) => hand === 'L' && tick === 0), `one, ${label}`);
      }
    }
  }
});

test('a whole song played by hand comes back', () => {
  for (const [spread, bpm, least] of [[0.01, 116, 0.99], [0.02, 116, 0.97], [0.03, 116, 0.9], [0.03, 80, 0.97]]) {
    for (const seed of [1, 2]) {
      const played = playedByHand(SONG, seed, spread, bpm);
      const share = shareMeant(played, read(notate(buildChart(played))));
      assert.ok(share > least, `${1000 * spread} ms at ${bpm} BPM: ${(100 * share).toFixed(1)} % are written where they were meant to be`);
    }
  }
});

test('what is clean and what is played well are written the same', () => {
  // Without the grace notes, which are played as 32nds, and without what has a silent bar at its end when it is let go late. Sixteenths
  // have a dot only where a program has cut them short.
  const topics = Object.entries(CASES).filter(([topic]) => !topic.startsWith('grace')).flatMap(([, cases]) => cases);
  const other = [];
  for (const [name, played, right] of topics) {
    const notation = notate(buildChart(playedByHand(songOf(played), 7, 0.006, 100)));
    if (!textOf(notation, 'R').startsWith(right.replace(/16'/g, '16'))) other.push(name);
  }
  assert.ok(other.length <= 0.05 * topics.length, `${other.length} of ${topics.length} are not: ${other.join('; ')}`);
});

test('swung eighths are written as even ones, and how much they swing is told', () => {
  const tune = {
    R: `C5:12 D5:12 E5:12 G5:24 E5:12 D5:12 C5:12 A4:36 C5:12 E5:24 r:24 r:12 D5:12 F5:12 A5:12 F5:12 D5:24 B4:12 C5:48 r:24
      G4:8 A4:8 B4:8 C5:12 D5:12 E5:12 G5:24 A5:12 G5:12 E5:12 F5:36 D5:12 B4:24 r:24 E5:12 D5:12 C5:12 A4:12 G4:12 B4:24 D5:12
      C5:72 r:24`.replace(/\s+/g, ' '),
    L: `C3:24 G3:24 E3:24 G3:24 A2:24 E3:24 C3:24 E3:24 D3:24 A3:24 G2:24 D3:24 C3:24 E3:24 G3:24 G2:24
      C3:24 G3:24 E3:24 G3:24 F2:24 C3:24 G2:24 D3:24 A2:24 E3:24 G2:24 D3:24 C3:12 G3:12 E3:12 G3:12 C3:48`.replace(/\s+/g, ' '),
  };
  const even = songOf(tune);
  // The second eighth of every beat after `share` of it, and what ends there as well.
  const swung = (share, song = even) => {
    const moved = (tick) => (tick % PPQ === PPQ / 2 ? tick + Math.round((share - 0.5) * PPQ) : tick);
    const notes = song.notes.map((note) => ({ ...note, tick: moved(note.tick), dur: moved(note.tick + note.dur) - moved(note.tick) }));
    return { ...song, notes };
  };
  const bothOf = (song) => {
    const notation = notate(buildChart(song));
    return { swing: notation.swing, bars: HANDS.flatMap((hand) => textOf(notation, hand).split(' | ')) };
  };
  const { bars } = bothOf(even);
  assert.equal(bars[3], 'C5:2 r:4 3:2{[G4:8 A4:8 B4:8]}');
  // As a program swings them, to the tick.
  assert.deepEqual(bothOf(swung(0.5)), { swing: 0, bars });
  for (const share of [0.55, 0.58, 0.62, 0.7]) assert.deepEqual(bothOf(swung(share)), { swing: share, bars }, `${share}`);
  // Two thirds to the tick are triplets that somebody has written.
  const triplets = bothOf(swung(2 / 3));
  assert.equal(triplets.swing, 0);
  assert.equal(triplets.bars[0], '3:2{C5:4 D5:8} 3:2{E5:4 G5~:8} 3:2{~G5:4 E5:8} 3:2{D5:4 C5:8}');
  // As somebody plays them.
  for (const share of [0.5, 0.58, 0.62, 2 / 3]) {
    let right = 0;
    for (const seed of [1, 2, 3, 4]) {
      const played = bothOf(playedByHand(swung(share), seed, 0.01, 130));
      if (share === 0.5) assert.equal(played.swing, 0);
      else assert.ok(Math.abs(played.swing - share) < 0.03, `${played.swing}, not ${share}`);
      right += played.bars.filter((bar, i) => bar === bars[i]).length;
    }
    assert.ok(right >= 0.95 * 4 * bars.length, `swung at ${share}: ${right} of ${4 * bars.length} bars are as they are meant`);
  }
  // At a late eighth one hand comes in time and the other 40 ms later: the chord is a little late as a whole, and not a 32nd off.
  const both = {
    R: new Array(4).fill('C5:12 D5:12 E5:12 G5:12 E5:24 D5:12 C5:12 G5:24 A5:12 G5:12 F5:12 E5:12 D5:24').join(' '),
    L: new Array(4).fill('C3+G3:36 C3+G3:36 G2:24 F2+C3:36 F2+C3:36 G2:24').join(' '),
  };
  const ms = (152 * PPQ) / 60000; // ticks
  for (const share of [0.6, 0.64]) {
    for (const seed of [1, 2, 3, 4]) {
      const { notes, ...rest } = playedByHand(swung(share, songOf(both)), seed, 0.008, 152);
      const place = 5 * PPQ + Math.round(share * PPQ); // in the second beat of the second bar
      const late = ({ hand }) => Math.round((hand === 'L' ? 40 : -3) * ms);
      const apart = notes.map((note) => (note.meant === place ? { ...note, tick: place + late(note) } : note));
      const { bars: played } = bothOf({ ...rest, notes: apart.sort((a, b) => a.tick - b.tick || a.midi - b.midi) });
      assert.deepEqual([played[1], played[9]], ['G5:4 [A5:8 G5:8] [F5:8 E5:8] D5:4', 'F2+C3:4. F2~+C3~:8 ~F2+~C3:4 G2:4']);
    }
  }
  // A quick note 50 ms before a beat is a grace note there too; the late eighth before it, which is not much longer, is none.
  let graces = 0;
  for (const seed of [1, 2, 3, 4]) {
    const { notes, ...rest } = playedByHand(swung(0.64, songOf(both)), seed, 0.012, 152);
    const mains = notes.filter(({ hand, meant }) => hand === 'R' && meant > 0 && meant % (4 * PPQ) === 0);
    const quick = mains.map((main) => ({ ...main, midi: main.midi + 2, tick: Math.round(main.tick - 50 * ms), dur: Math.round(45 * ms) }));
    const cut = (note) => {
      const next = note.hand === 'R' && quick.find(({ tick }) => note.tick < tick && tick < note.tick + note.dur);
      return next ? { ...note, dur: next.tick - note.tick } : note;
    };
    const { bars: played } = bothOf({ ...rest, notes: [...notes.map(cut), ...quick].sort((a, b) => a.tick - b.tick || a.midi - b.midi) });
    // Every other bar begins after a late eighth, the rest after a quarter.
    for (const bar of [2, 4, 6]) if (played[bar].startsWith('D5:g [C5:8 D5:8 E5:8 G5:8] E5:4 ')) graces++;
    for (const bar of [1, 3, 5, 7]) assert.doesNotMatch(played[bar], /^\S+:g \S+:g /);
  }
  assert.ok(graces >= 11, `${graces} of 12`);
  // What is dotted does not swing.
  const dotted = songOf({ R: new Array(8).fill('C5:18 D5:6 E5:18 C5:6 G5:24 r:18 E5:6').join(' ') });
  for (const seed of [1, 2, 3]) assert.equal(notate(buildChart(playedByHand(dotted, seed, 0.02, 120))).swing, 0);
});

test('a left hand played legato is one line, and a broken chord whose keys stay down is a line over its bass note', () => {
  // Eight bars of broken chords under a tune, in steps of `step`; every key is held for `held` (a number or a function), or until it
  // is struck again.
  const chords = [[48, 52, 55, 60], [45, 52, 57, 60], [41, 48, 53, 57], [43, 50, 55, 59]];
  const accompaniment = (step, held) => {
    const notes = [];
    for (let bar = 0; bar < 8; bar++) {
      for (const [at, lasts, midi] of [[0, 36, 76], [36, 12, 74], [48, 48, 72]]) {
        notes.push([(96 * bar + at) * UNIT, lasts * UNIT, midi, 'R']);
      }
      for (let at = 0; at < 96; at += step) {
        const lasts = Math.min(typeof held === 'function' ? held() : held, 4 * step, 96 - at);
        notes.push([(96 * bar + at) * UNIT, Math.round(lasts * UNIT), chords[bar % 4][(at / step) % 4], 'L']);
      }
    }
    return makeSong(notes);
  };
  const line = (bar, value) => {
    const names = [['C3', 'E3', 'G3', 'C4'], ['A2', 'E3', 'A3', 'C4'], ['F2', 'C3', 'F3', 'A3'], ['G2', 'D3', 'G3', 'B3']][bar % 4];
    return names.map((name) => `${name}:${value}`);
  };
  const four = (bar, value) => `[${line(bar, value).join(' ')}]`;
  const over = (bar, value, long) => `r:${value} [${line(bar, value).slice(1).join(' ')}] / ${line(bar, long)[0]}`;
  const twice = (text) => text.split(' / ').map((voice) => `${voice} ${voice}`).join(' / ');
  const cases = [
    // Let go in time, held for half of the next one, and for all of it.
    [12, 12, (bar) => twice(four(bar, 8))],
    [12, 18, (bar) => twice(four(bar, 8))],
    [6, 6, (bar) => twice(twice(four(bar, 16)))],
    [6, 9, (bar) => twice(twice(four(bar, 16)))],
    [6, 12, (bar) => twice(twice(four(bar, 16)))],
    // Every key down until it is struck again.
    [12, 96, (bar) => twice(over(bar, 8, 2))],
    [6, 96, (bar) => twice(twice(over(bar, 16, 4)))],
  ];
  for (const [step, held, expected] of cases) {
    let right = 0;
    for (const seed of [1, 2, 3]) {
      const song = playedByHand(accompaniment(step, held), seed, 0.01, 90);
      const written = textOf(notate(buildChart(song)), 'L').split(' | ');
      for (let bar = 0; bar < 8; bar++) if (written[bar] === expected(bar)) right++;
    }
    assert.ok(right >= 20, `steps of ${step} held for ${held}: ${right} of 24 bars are written like this: ${expected(0)}`);
  }
  // The same where a program has put the starts on the grid and left the ends as they were played.
  const random = rng(5);
  for (const step of [6, 12]) {
    const written = textOf(notate(buildChart(accompaniment(step, () => step * (1.1 + 0.5 * random())))), 'L').split(' | ');
    const plain = textOf(notate(buildChart(accompaniment(step, step))), 'L').split(' | ');
    for (let bar = 0; bar < 7; bar++) assert.equal(written[bar], plain[bar]);
  }
  // In a file that was written, two voices are meant where there are two, though many programs let go of every note a little early.
  for (const part of [1, 0.95]) {
    const eighths = textOf(notate(buildChart(accompaniment(12, 24 * part))), 'L').split(' | ');
    assert.equal(eighths[0], 'r:8 E3:4 C4~:8 ~C4:8 E3:4 C4:8 / C3:4 G3:4 C3:4 G3:4');
    const sixteenths = textOf(notate(buildChart(accompaniment(6, 12 * part))), 'L').split(' | ');
    assert.equal(sixteenths[0].split(' / ')[1], '[C3:8 G3:8 C3:8 G3:8] [C3:8 G3:8 C3:8 G3:8]');
  }
});

test('played by hand, a note that is held while others are struck stays held', () => {
  const cases = [
    ['a quarter under eighths', 'C4:12 D4:12 E4:12 D4:12 C4:12 D4:12 B3:12 D4:12', 'C3:24 D3:24 C3:24 G2:24',
      '[C4:8 D4:8 E4:8 D4:8] [C4:8 D4:8 B3:8 D4:8] / C3:4 D3:4 C3:4 G2:4'],
    ['a quarter, and an eighth after it', 'r:12 E3:12 r:12 E3:12 r:12 E3:12 r:12 E3:12', 'C3:24 C3:24 C3:24 C3:24',
      'r:8 E3:8 r:8 E3:8 r:8 E3:8 r:8 E3:8 / C3:4 C3:4 C3:4 C3:4'],
    ['an eighth under sixteenths', new Array(8).fill('C4:6 D4:6').join(' '), new Array(4).fill('C3:12 G2:12').join(' '),
      `${new Array(4).fill('[C4:16 D4:16 C4:16 D4:16]').join(' ')} / [C3:8 G2:8 C3:8 G2:8] [C3:8 G2:8 C3:8 G2:8]`],
    ['a half under a tune', 'E4:36 D4:12 C4:24 B3:24', 'C3:48 G2:48', 'E4:4. D4:8 C4:4 B3:4 / C3:2 G2:2'],
    ['a quarter that is held a little into the next', 'C4:12 D4:12 E4:12 D4:12 C4:12 D4:12 B3:12 D4:12', 'C3:24 D3:24 C3:24 G2:24',
      '[C4:8 D4:8 E4:8 D4:8] [C4:8 D4:8 B3:8 D4:8] / C3:4 D3:4 C3:4 G2:4', 4],
  ];
  for (const [name, high, low, expected, over = 0] of cases) {
    const song = songOf({ L: [high, low].map((line) => new Array(8).fill(line).join(' ')) });
    for (const note of song.notes) if (note.dur >= 24 * UNIT) note.dur += over * UNIT;
    let right = 0;
    for (const seed of [1, 2, 3]) {
      const written = textOf(notate(buildChart(playedByHand(song, seed, 0.012, 90))), 'L').split(' | ');
      for (let bar = 0; bar < 8; bar++) if (written[bar] === expected) right++;
    }
    assert.ok(right >= 20, `${name}: ${right} of 24 bars are written like this: ${expected}`);
  }
});

// How many bars of a hand are written as in the song itself, when somebody plays it who does `change` with it: [how many, of how many].
function barsAsMeant(song, hand, change, { seeds = 4, spread = 0.012, bpm = 90 } = {}) {
  const barsOf = (one) => textOf(notate(buildChart(one)), hand).split(' | ');
  const meant = barsOf(song);
  let right = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const played = playedByHand(song, seed, spread, bpm);
    const notes = change(played.notes, rng(seed), bpm).sort((a, b) => a.tick - b.tick || a.midi - b.midi);
    barsOf({ ...played, notes }).forEach((bar, i) => {
      if (bar === meant[i]) right++;
    });
  }
  return [right, seeds * meant.length];
}

test('played by hand, the keys of a chord end together, and a tune over a broken chord lasts until it goes on', () => {
  const eight = (line) => new Array(8).fill(line).join(' ');
  // The keys come up about a third of a beat before the next chord, never quite together.
  const chords = songOf({ L: eight('C3+G3:36 D3+A3:36 E3+B3:24'), R: eight('E5:24 F5:24 G5:24 F5:24') });
  const early = (notes, random) => notes.map((note) => (
    note.hand === 'L' ? { ...note, dur: Math.round((28 + 2.5 * (random() - 0.5)) * UNIT) } : note
  ));
  assert.deepEqual(barsAsMeant(chords, 'L', early), [32, 32]);
  // The tune is let go in the middle of the last eighth of its accompaniment.
  const tune = songOf({ metres: [[3, 4]], R: [eight('E5:72'), eight('r:12 C5:12 A4:12 C5:12 A4:12 C5:12')] });
  const short = (notes) => notes.map((note) => (note.midi === midiOf('E5') ? { ...note, dur: Math.round(65.5 * UNIT) } : note));
  const [right, of] = barsAsMeant(tune, 'R', short, { spread: 0.01, bpm: 130 });
  assert.ok(right >= 0.95 * of, `${right} of ${of} bars`);
});

test('played by hand, one uneven triplet among others is a triplet, and a syncopation among them is none', () => {
  const triplets = songOf({
    L: new Array(8).fill('C3:8 G3:8 E4:8 G4:8 E4:8 G3:8 C3:8 G3:8 E4:8 G4:8 E4:8 G3:8').join(' '),
    R: new Array(8).fill('E5:48 D5:48').join(' '),
  });
  const [meant] = textOf(notate(buildChart(triplets)), 'L').split(' | ');
  for (let bar = 1; bar < 7; bar++) {
    for (const seed of [1, 2, 3, 4]) {
      // Of the second beat of a bar, the second strike comes early and the third late.
      const written = (by, spread) => {
        const { notes, ...rest } = playedByHand(triplets, seed, spread, 100);
        const off = (at) => (at === 32 ? -by : at === 40 ? by : 0);
        const uneven = notes.map((note) => {
          const more = note.hand === 'L' ? off(note.meant / UNIT - 96 * bar) : 0;
          return more ? { ...note, tick: note.meant + Math.round(more * UNIT) } : note;
        });
        return textOf(notate(buildChart({ ...rest, notes: uneven })), 'L').split(' | ')[bar];
      };
      assert.equal(written(1.2, 0.016), meant, `bar ${bar + 1}, seed ${seed}`);
      assert.match(written(2, 0.012), /^3:2\{[^}]+\} \[G4:16 E4:8 G3:16\] 3:2\{/, `bar ${bar + 1}, seed ${seed}`);
    }
  }
});

test('played by hand, a chord whose hands are not quite together is one chord, and no small one before itself', () => {
  const song = songOf({
    R: 'C5+E5:24 D5+F5:24 E5+G5:48 F5+A5:36 E5+G5:12 D5+F5:48 G4+B4+D5:24 C5+E5:24 D5+F5:24 B4+D5:24 C5+E5:96',
    L: 'C3+G3:48 C3+G3:48 F3+A3:48 D3+A3:48 G2+D3:48 G2+F3:48 C3+G3:96',
  });
  const bpm = 126;
  const ms = (bpm * PPQ) / 60000; // ticks
  const written = HANDS.map((hand) => textOf(notate(buildChart(song)), hand));
  // Every strike of the right hand is so many milliseconds later than it was written, and of the left hand.
  const played = (lateOf) => {
    const notes = song.notes.map((note) => ({
      ...note,
      tick: Math.max(0, note.tick + Math.round(lateOf(note) * ms)),
      dur: Math.round(0.95 * note.dur),
    }));
    notes.sort((a, b) => a.tick - b.tick || a.midi - b.midi);
    return buildChart({ ...song, notes, tempo: [{ tick: 0, bpm }] });
  };
  const places = new Set(song.notes.map(({ tick }) => tick)).size;
  const strikes = new Set(song.notes.map(({ tick, hand }) => `${tick} ${hand}`)).size;
  for (const [seed, apart] of [[1, 20], [2, 36], [3, 50], [4, 58], [5, 66]]) {
    // One hand or the other is ahead: by so little that the chart has one step of it, or so far that it has two.
    const random = rng(seed);
    const sides = new Map(song.notes.map(({ tick }) => [tick, random() < 0.5 ? 'R' : 'L']));
    const chart = played(({ tick, hand }) => (sides.get(tick) === hand ? 0.5 : -0.5) * (apart + 2 * random()));
    // (The very first chord stands closer together, since nothing can be struck before the song begins.)
    if (apart < 55) assert.equal(chart.steps.length, places, `${apart} ms apart`);
    else assert.ok(chart.steps.length >= strikes - 1, `${chart.steps.length} steps of ${strikes}`);
    const notation = notate(chart);
    assert.deepEqual(HANDS.map((hand) => textOf(notation, hand)), written, `${apart} ms apart`);
    // Every step is there all the same, each with the keys of its hand.
    const struck = read(notation);
    const steps = HANDS.flatMap((hand) => struck[hand].map(({ step }) => step));
    assert.deepEqual([...new Set(steps)].sort((a, b) => a - b), chart.steps.map((_, i) => i));
  }
  // They are together but for one time, when one is nearly a 32nd late.
  for (const hand of HANDS) {
    for (const { tick } of song.notes.filter((note) => note.hand === 'L')) {
      const random = rng(tick);
      const chart = played((note) => 3 * random() + (note.tick === tick && note.hand === hand ? 44 : 0));
      const notation = notate(chart);
      assert.deepEqual(HANDS.map((one) => textOf(notation, one)), written, `${hand} is late at ${tick}`);
    }
  }
});

test('played by hand, a few quick notes before a longer one are grace notes, and a trill is none', () => {
  const song = songOf({
    R: `C5:24 E5:21.7 F#5:2.3 G5:24 E5:19.4 D5:2.3 E5:2.3 F5:48 E5:48 D5:3 E5:3 D5:3 E5:3 D5:3 E5:3 D5:3 E5:3 C5:24 D5:12 E5:6 F5:6
      E5:17.1 C5:2.3 E5:2.3 G5:2.3 C6:24 B5:24 G5:21.7 G#5:2.3 A5:24 G5:48 E5:24 C5:96`.replace(/\s+/g, ' '),
    L: 'C3+G3:48 C3+G3:48 D3+A3:48 G2+D3:48 C3:24 E3:24 G3:24 E3:24 C3+E3+G3:96 F2+C3:48 G2+D3:48 C3+G3:96',
  });
  const right = `C5:4 E5:4 F#5:g G5:4 E5:4 | D5:g E5:g F(=)5:2 E5:2 | [D5:32 E5:32 D5:32 E5:32 D5:32 E5:32 D5:32 E5:32] C5:4
    [D5:8 E5:16 F5:16] E5:4 | C5:g E5:g G5:g C6:4 B5:4 G5:4 Ab5:g A=5:4 | G5:2 E5:4 C5~:4 | ~C5:2. r:4`.replace(/\s+/g, ' ');
  const others = [];
  for (let seed = 1; seed <= 12; seed++) {
    const chart = buildChart(playedByHand(song, seed, 0.008, 96));
    const notation = notate(chart);
    if (textOf(notation, 'R') !== right) others.push(textOf(notation, 'R'));
    checkAgainst(chart, read(notation), { off: 5.5, loose: 9, early: 0.5 });
    checkStyle(notation);
  }
  // Chance may put two of them as far apart as a 32nd.
  assert.ok(others.length <= 3, others.join('\n'));
});

test('played by hand, a chord is one however short it is, also where its first key is let go as the others come', () => {
  const song = songOf({
    R: 'C5+E5+G5:24 D5:24 E5+G5+B5:24 F5:24 D5+F5+A5:24 G5:24 C5+E5+G5:48 B4+D5+G5:24 E5:24 C5+F5+A5:24 D5:24 E5+G5+C6:96',
    L: 'C3:48 G3:48 B2:48 G2:48 C3:48 F3:48 C3:96',
  });
  // The keys that are written for the right hand, without their lengths and the rests.
  const keysOf = (notation) => textOf(notation, 'R').replace(/ r:\S+/g, '').replace(/:(?!g)\S+/g, '');
  const written = keysOf(notate(buildChart(song)));
  // Where a chord `isMoved`, each of its keys is struck so many ms after the lowest one and is down for so many: [ms, ms].
  const played = (keys, isMoved, bpm, seed) => {
    const ticks = (ms) => Math.round((ms * bpm * PPQ) / 60000);
    const { notes, ...rest } = playedByHand(song, seed, 0.005, bpm);
    for (const meant of new Set(notes.map((note) => note.meant))) {
      const chord = notes.filter((note) => note.hand === 'R' && note.meant === meant).sort((a, b) => a.midi - b.midi);
      if (chord.length < 3 || !isMoved(meant)) continue;
      const from = chord[0].tick;
      chord.forEach((note, i) => Object.assign(note, { tick: from + ticks(keys[i][0]), dur: ticks(keys[i][1]) }));
    }
    notes.sort((a, b) => a.tick - b.tick || a.midi - b.midi);
    return keysOf(notate(buildChart({ ...rest, notes })));
  };
  for (const bpm of [60, 76, 92]) {
    for (let seed = 1; seed <= 4; seed++) {
      for (const keys of [[[0, 36], [24, 34], [28, 44]], [[0, 26], [20, 44], [30, 30]], [[0, 25], [20, 38], [20, 38]]]) {
        assert.equal(played(keys, () => true, bpm, seed), written, `${keys.join(' ')} ms, ${bpm} BPM, seed ${seed}`);
      }
      // One that is as close to keys that are held is a grace note.
      const graced = played([[0, 26], [24, 300], [28, 300]], (meant) => meant === 96 * UNIT, bpm, seed);
      assert.equal(graced, written.replace('| D5+F5+A5', '| D5:g F5+A5'), `${bpm} BPM, seed ${seed}`);
    }
  }
  // So it is where the keys after it are no longer but come later than those of a chord. And two single keys, one after the other, are two.
  for (let seed = 1; seed <= 4; seed++) {
    const second = (keys, bpm) => played(keys, (meant) => meant === 96 * UNIT, bpm, seed);
    assert.equal(second([[0, 50], [66, 90], [70, 90]], 40), written.replace('| D5+F5+A5', '| D5:g F5+A5'), `seed ${seed}`);
    assert.equal(second([[-66, 28], [-34, 28], [0, 300]], 60), written.replace('| D5+F5+A5', '| D5:g F5:g A5'), `seed ${seed}`);
  }
});

test('played by hand, a grace note before a chord that is rolled is one, and the chord is on the beat, whichever hand is practised', () => {
  // The bass is struck a little before the first key of the chord or after it, now and then before the grace note.
  const song = songOf({
    R: 'C5:24 D5:24 E5:24 F5:24 E5:24 D5:24 C5:24 B4:24 E4+A4+C5+E5:96 C5:24 D5:24 E5:24 F5:24',
    L: new Array(8).fill('C3:24 G2:24').join(' '),
  });
  const written = {
    R: 'C5:4 D5:4 E5:4 F5:4 | E5:4 D5:4 C5:4 B4:4 | B5:g *E4+A4+C5+E5:1 | C5:4 D5:4 E5:4 F5:4',
    L: new Array(4).fill('C3:4 G2:4 C3:4 G2:4').join(' | '),
  };
  for (const bpm of [80, 100, 120]) {
    const ticks = (seconds) => Math.round((seconds * bpm * PPQ) / 60);
    for (const [before, pace] of [[0.02, 0.065], [0.03, 0.045], [0.03, 0.09]]) {
      for (let seed = 1; seed <= 4; seed++) {
        const [{ notes, ...rest }] = withRolls(playedByHand(song, seed, 0.008, bpm), bpm, pace);
        const main = notes.find(({ midi, meant }) => midi === midiOf('E4') && meant === 192 * UNIT);
        const grace = { ...main, midi: midiOf('B5'), tick: main.tick - ticks(before), dur: ticks(before - 0.005) };
        const upTo = ({ tick, dur, hand }) => (hand === 'R' && tick < grace.tick ? Math.min(dur, grace.tick - tick) : dur);
        const all = [...notes.map((note) => ({ ...note, dur: upTo(note) })), grace].sort((a, b) => a.tick - b.tick || a.midi - b.midi);
        for (const hands of ['both', 'right', 'left']) {
          const chart = buildChart({ ...rest, notes: all }, { hands });
          const notation = notate(chart);
          const label = `${1000 * before} ms before keys that are ${1000 * pace} ms apart, practising ${hands}, ${bpm} BPM, seed ${seed}`;
          assert.deepEqual({ R: textOf(notation, 'R'), L: textOf(notation, 'L') }, written, label);
          assert.deepEqual(stepsApart(chart, notation), [], label);
        }
      }
    }
  }
});

test('played by hand, a quick note before a beat is a grace note at a quick tempo too, and a lone sixteenth is none', () => {
  // A grace note 50 ms before every G5 that is on the third beat of the first of four bars, or on the first of the second.
  const pieceOf = (beat) => songOf({
    R: new Array(4).fill(`C5:24 E5:24 G5:24 E5:12 F5:12 G5:48 E5:24 ${beat} C5:24 D5:24 E5:24 D5:24 C5:48 G4:48`).join(' '),
    L: new Array(4).fill('C3+G3:48 C3+G3:48 E3+C4:48 F3+A3:48 G3+B3:48 G2+F3:48 C3+G3:96').join(' '),
  });
  const isMain = ({ hand, meant }) => hand === 'R' && [48, 96].includes((meant / UNIT) % 384);
  const graced = (notes, bpm) => {
    const ms = (bpm * PPQ) / 60000; // ticks
    const graces = notes.filter(isMain).map((main) => (
      { ...main, midi: main.midi + 2, tick: Math.round(main.tick - 50 * ms), dur: Math.round(45 * ms) }
    ));
    const cut = (note) => {
      const grace = note.hand === 'R' && graces.find(({ tick }) => note.tick < tick && tick < note.tick + note.dur);
      return grace ? { ...note, dur: grace.tick - note.tick } : note;
    };
    return [...notes.map(cut), ...graces];
  };
  for (const beat of ['A4:12 B4:12', 'A4:18 B4:6']) {
    const song = pieceOf(beat);
    const written = textOf(notate(buildChart(song)), 'R').split(' | ');
    for (const bpm of [100, 120, 132, 144]) {
      for (let seed = 1; seed <= 6; seed++) {
        const { notes, ...rest } = playedByHand(song, seed, 0.012, bpm);
        const all = graced(notes, bpm).sort((a, b) => a.tick - b.tick || a.midi - b.midi);
        const bars = textOf(notate(buildChart({ ...rest, notes: all })), 'R').split(' | ');
        assert.equal(bars.join(' ').match(/:g /g)?.length, 8, `${bpm} bpm, seed ${seed}: ${bars[0]} | ${bars[1]}`);
        assert.deepEqual(bars.map((bar) => bar.replace(/\S+:g /, '')), written, `${bpm} bpm, seed ${seed}`);
      }
    }
  }
});

test('played by hand, keys that are let go early are written in full, and rests stay rests', () => {
  const pieces = [
    // A bass note under chords that would have to be held for the whole bar, but for the pedal.
    {
      short: 0.4,
      pedal: [0, 1, 2, 3, 4, 5, 6, 7].map((bar) => ({ down: 96 * bar * UNIT + 40, up: 96 * (bar + 1) * UNIT - 10 })),
      R: `E4:36 F4:12 G4:48 A4:24 G4:24 r:48 F4:24 A4:24 C5:48 B4:48 r:48 C5:36 B4:12 A4:48 G4:24 E4:24 r:48 F4:24 E4:24 D4:48 C4:96`,
      L: [
        'C3:96 A2:96 F2:96 G2:96 A2:96 E2:96 F2:96 C2:96',
        `r:24 E3+G3:24 E3+G3:24 E3+G3:24 r:24 C3+E3:24 C3+E3:24 C3+E3:24 r:24 C3+A3:24 C3+A3:24 C3+A3:24 r:24 D3+B3:24 D3+B3:24 D3+B3:24
          r:24 C3+E3:24 C3+E3:24 C3+E3:24 r:24 B2+G3:24 B2+G3:24 B2+G3:24 r:24 C3+A3:24 C3+A3:24 D3+B3:24 r:24 E3+G3:24 E3+G3:24 E3+G3:24`,
      ],
    },
    // A bass that walks, and chords that are struck off the beat.
    {
      short: 0.3,
      R: `r:12 E4+Bb4:12 r:72 E4+Bb4:36 D4+A4:12 r:48 r:12 C4+G4:12 r:72 B3+F4:36 C4+E4:12 r:48
        r:12 E4+Bb4:12 r:72 E4+Bb4:36 D4+A4:12 r:48 r:12 C4+G4:12 r:72 C4+E4:96`,
      L: `C3:24 E3:24 G3:24 A3:24 Bb3:24 A3:24 G3:24 E3:24 F3:24 A3:24 C4:24 A3:24 G3:24 F3:24 D3:24 B2:24
        C3:24 E3:24 G3:24 A3:24 Bb3:24 G3:24 E3:24 C3:24 F3:24 D3:24 G3:24 G2:24 C3:96`,
    },
    // Three quarters: a half and a quarter, eighths, and a rest at the end of a line.
    {
      short: 0.3,
      metres: [[3, 4]],
      R: 'C5:48 D5:24 E5:72 D5:12 C5:12 B4:24 A4:24 G4:24 r:48 C5:48 E5:24 G5:72 F5:12 E5:12 D5:24 B4:24 C5:24 r:48',
      L: 'C3:48 G2:24 C3:72 F2:48 F2:24 G2:24 r:48 C3:48 G2:24 E2:72 F2:48 G2:24 C3:24 r:48',
    },
  ];
  for (const { short, pedal = [], metres, R, L } of pieces) {
    const plain = (text) => text.replace(/\s+/g, ' ');
    const song = { ...songOf({ metres, R: plain(R), L: [L].flat().map(plain) }), pedal };
    const count = notate(buildChart(song)).measures.length;
    const barsOf = (one) => {
      const notation = notate(buildChart(one));
      return HANDS.flatMap((hand) => textOf(notation, hand).split(' | ').slice(0, count));
    };
    const meant = barsOf(song);
    let right = 0;
    for (const seed of [1, 2, 3, 4]) {
      const random = rng(seed);
      const held = new Map(); // what is struck together is let go together
      const notes = song.notes.map((note) => {
        const id = `${note.hand} ${note.tick} ${note.dur}`;
        if (!held.has(id)) held.set(id, 1 - short * random());
        return { ...note, dur: Math.round(note.dur * held.get(id)) };
      });
      const written = barsOf(playedByHand({ ...song, notes }, seed, 0.006, 90));
      right += meant.filter((bar, i) => bar === written[i]).length;
    }
    const share = (100 * right) / (4 * meant.length);
    assert.ok(share > 90, `let go up to ${100 * short} % early: ${share.toFixed(0)} % of the bars are written as they are meant`);
  }
});

// ------------------------------------------------------------- clefs

// The clef of every bar of a hand, as 'G', 'F', 'G8' (8va) or 'F-8' (8vb).
function clefsOf(notation, hand) {
  return notation.measures.map(({ staves }) => `${staves[hand].clef}${staves[hand].octave ? 8 * staves[hand].octave : ''}`).join(' ');
}

// How many ledger lines the farthest note of a bar needs.
function ledgersOf({ clef, octave, voices }) {
  const lines = voices.flatMap(({ events }) => events.flatMap(({ notes }) => notes.map(({ line }) => line)));
  const onStaff = lines.map((line) => line - 7 * octave - BOTTOM_LINE[clef]);
  return Math.max(0, ...onStaff.map((line) => Math.floor((line > 8 ? line - 8 : -line) / 2)));
}

test('played by hand, a passage that is struck short has a dot on every note, and one that is held in full has none', () => {
  // Two bars of each by turns. No two keys are held for the same share of their time.
  const tune = ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'G5', 'F5'];
  const count = { short: 0, dotted: 0, full: 0, odd: 0 };
  for (let seed = 1; seed <= 40; seed++) {
    const random = rng(seed);
    const isShort = (i) => Math.floor(i / 16) % 2 === 0;
    const notes = Array.from({ length: 96 }, (_, i) => {
      const share = isShort(i) ? 0.25 + 0.45 * random() : 0.75 + 0.3 * random();
      return [12 * i * UNIT, Math.round(12 * share * UNIT), midiOf(tune[i % 8]), 'R'];
    });
    const chart = buildChart(playedByHand(makeSong(notes), seed, 0.01, 120));
    for (const event of eventsOf(notate(chart)).filter(({ step }) => step >= 0)) {
      assert.equal(event.value, 8, `seed ${seed}: step ${event.step} is an eighth, however short`);
      count[isShort(event.step) ? 'short' : 'full']++;
      if (event.short) count[isShort(event.step) ? 'dotted' : 'odd']++;
    }
  }
  assert.equal(count.short + count.full, 40 * 96);
  assert.ok(count.dotted > 0.95 * count.short, `${count.dotted} of ${count.short} that are struck short have a dot`);
  assert.ok(count.odd < 0.01 * count.full, `${count.odd} of ${count.full} that are held in full have one`);
});

test('played by hand, eighths that are let go early have a dot, but none where the pedal holds them', () => {
  const tune = ['C5', 'E5', 'G5', 'E5', 'F5', 'A5', 'G5', 'E5'];
  const pedal = Array.from({ length: 8 }, (_, bar) => ({ down: 96 * bar * UNIT + 40, up: 96 * (bar + 1) * UNIT - 10 }));
  for (let seed = 1; seed <= 10; seed++) {
    const random = rng(seed);
    const notes = Array.from({ length: 64 }, (_, i) => {
      const from = Math.max(0, 12 * i + random() - 0.5);
      return [Math.round(from * UNIT), Math.round(12 * (0.25 + 0.34 * random()) * UNIT), midiOf(tune[i % 8]), 'R'];
    });
    const eighths = (spans, dotted) => eventsOf(notate(buildChart({ ...makeSong(notes), pedal: spans })))
      .filter(({ kind, value, short }) => kind === 'chord' && value === 8 && short === dotted).length;
    assert.equal(eighths([], true), 64, `seed ${seed}, without the pedal`);
    assert.equal(eighths(pedal, false), 64, `seed ${seed}, with it`);
  }
});

test('sixteenths that are let go early have a dot where a program has written them so, and none where a hand has played them', () => {
  const tune = ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'G5', 'F5'];
  const row = Array.from({ length: 64 }, (_, i) => 6 * i);
  const afterEighths = row.filter((_, i) => i % 2);
  // How many have a dot of those that are struck so many units beside their places at most and are held for a share of a sixteenth.
  const dotted = (places, off, shareOf, pedal = []) => {
    const random = rng(places.length);
    const notes = places.map((at, i) => {
      const from = Math.max(0, at + off * (2 * random() - 1));
      return [Math.round(from * UNIT), Math.round(6 * shareOf(random) * UNIT), midiOf(tune[i % 8]), 'R'];
    });
    return eventsOf(notate(buildChart({ ...makeSong(notes), pedal }))).filter(({ short }) => short).length;
  };
  const byHand = (random) => 0.25 + 0.5 * random();
  for (const places of [row, afterEighths]) {
    for (const share of [0.33, 0.46, 0.5]) assert.equal(dotted(places, 0, () => share), places.length, `cut to ${100 * share} %`);
    assert.equal(dotted(places, 0, () => 0.5, [{ down: 40, up: 384 * UNIT }]), places.length, 'whatever the pedal does');
    assert.equal(dotted(places, 0, byHand), 0, 'played, and put on the grid without their ends');
    assert.equal(dotted(places, 0.5, byHand), 0, 'played');
    assert.equal(dotted(places, 0.5, () => 0.5), 0, 'cut by a program, but off the grid as if played');
  }
});

test('clefs: treble and bass, another one where more than four ledger lines would be needed, and no to and fro', () => {
  const bars = { low: 'C2:48 E2:48', mid: 'C5:48 E5:48', high: 'C7:48 E7:48', edge: 'A6:48 E6:48', deep: 'C1:48 A0:48', none: 'r:96' };
  const clefs = (hand, ...names) => clefsOf(notate(buildChart(songOf({ [hand]: names.map((name) => bars[name]).join(' ') }))), hand);
  assert.equal(clefs('R', 'mid', 'mid', 'mid'), 'G G G');
  assert.equal(clefs('L', 'low', 'low', 'low'), 'F F F');
  // Four ledger lines are still read, five are not.
  assert.equal(clefs('R', 'mid', 'edge', 'mid'), 'G G G');
  assert.equal(clefs('R', 'mid', 'mid', 'mid', 'high', 'high', 'mid', 'mid', 'mid'), 'G G G G8 G8 G G G');
  assert.equal(clefs('R', 'mid', 'mid', 'mid', 'low', 'low', 'mid', 'mid', 'mid'), 'G G G F F G G G');
  assert.equal(clefs('L', 'low', 'low', 'low', 'high', 'high', 'low', 'low', 'low'), 'F F F G8 G8 F F F');
  assert.equal(clefs('L', 'low', 'low', 'low', 'deep', 'deep', 'low', 'low', 'low'), 'F F F F-8 F-8 F F F');
  // A bar or two between are left as they are; for longer it is worth going back.
  assert.equal(clefs('R', 'high', 'edge', 'high', 'edge', 'none', 'high'), 'G8 G8 G8 G8 G8 G8');
  assert.equal(clefs('R', 'high', 'high', 'mid', 'mid', 'mid', 'mid', 'high', 'high'), 'G8 G8 G G G G G8 G8');
  // A hand that is never where it belongs keeps to one clef.
  assert.equal(clefs('R', 'low', 'low', 'none', 'low', 'low', 'low'), 'F F F F F F');
});

test('clefs: a left hand that is above its staff altogether is in the treble clef, one with a foot on it is not', () => {
  const twice = (bar) => `${bar} ${bar}`;
  const bars = {
    low: twice('C3:12 G3:12 E3:12 G3:12'),
    broken: twice('C4:12 G4:12 E4:12 G4:12'), // three ledger lines at most, but no note on the staff
    chords: twice('E4+A4+C5:24 E4+A4+C5:24'),
    wide: twice('A3+E4+C5:24 A3+E4+C5:24'), // as high, but read from its lowest note
    high: twice('C6:12 E6:12 D6:12 E6:12'),
  };
  const clefs = (hand, ...names) => clefsOf(notate(buildChart(songOf({ [hand]: names.map((name) => bars[name]).join(' ') }))), hand);
  assert.equal(clefs('L', 'broken', 'broken', 'broken', 'broken', 'low', 'low', 'low', 'low'), 'G G G G F F F F');
  assert.equal(clefs('L', 'low', 'low', 'chords', 'chords', 'chords', 'low', 'low', 'low'), 'F F G G G F F F');
  assert.equal(clefs('L', 'low', 'low', 'wide', 'wide', 'wide', 'low', 'low', 'low'), 'F F F F F F F F');
  // One bar of it is not worth two changes, and no 8va comes of it.
  assert.equal(clefs('L', 'low', 'low', 'low', 'chords', 'low', 'low', 'low'), 'F F F F F F F');
  assert.equal(clefs('R', 'high', 'high', 'high', 'high'), 'G G G G');
});

test('clefs: no tie over a bar line is torn by another clef or an 8va, in any key', () => {
  // The song in 2/4, as it was printed: there fourteen notes and chords of the right hand last over a bar line. Its left hand never
  // holds one so long: for that there is a broken chord that climbs out of the bass and comes back, with a note held into every other bar.
  const climb = `C2:24 E2:24 G2:24 C3:48 E3:24 G3:24 C4:24 E4:24 C4:24 E4:24 G4:48 E4:24 C4:24 G3:24
    E3:24 G3:24 E3:24 C3:48 G2:24 E2:24 G2:24`.replace(/\s+/g, ' ');
  const pieces = [
    ['R', 14, { ...SONG, timeSignatures: [{ tick: 0, num: 1, den: 4 }, { tick: PPQ, num: 2, den: 4 }] }],
    ['L', 6, songOf({ L: `${climb} ${climb}` })],
  ];
  for (const [hand, held, song] of pieces) {
    let changes = 0;
    for (let transpose = -12; transpose <= 12; transpose++) {
      const { measures } = notate(buildChart(song, { transpose }));
      let ties = 0;
      measures.slice(1).forEach(({ number, staves }, i) => {
        const [before, after] = [measures[i].staves[hand], staves[hand]].map(({ clef, octave }) => `${clef}${octave}`);
        if (after !== before) changes++;
        if (!staves[hand].voices.some(({ events }) => events[0].notes.some(({ tieFrom }) => tieFrom))) return;
        ties++;
        assert.equal(after, before, `moved by ${transpose}, ${hand}, into bar ${number}`);
      });
      assert.equal(ties, held, `ties over a bar line, ${hand}`);
    }
    assert.ok(changes > 20, `${hand} has another clef ${changes} times`);
  }
});

test('clefs: a wandering hand is always readable', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const random = rng(seed);
    let midi = 30 + Math.floor(random() * 70);
    const notes = Array.from({ length: 160 }, (_, i) => {
      midi = Math.min(108, Math.max(21, midi + Math.floor(random() * 15) - 7));
      return [i * 480, 480, midi, i % 2 ? 'R' : 'L'];
    });
    const { measures } = notate(buildChart(makeSong(notes)));
    for (const hand of HANDS) {
      const clefs = measures.map(({ staves }) => `${staves[hand].clef}${staves[hand].octave}`);
      measures.forEach(({ staves }, i) => {
        const ledgers = ledgersOf(staves[hand]);
        // Where a bar goes so far up and down that no clef does it, the one with the fewest has to do.
        const others = [['G', 0], ['F', 0], ['G', 1], ['F', -1]].map(([clef, octave]) => ({ ...staves[hand], clef, octave }));
        const least = Math.min(...others.map(ledgersOf));
        assert.ok(ledgers <= Math.max(4, least + 1), `seed ${seed}, ${hand}, bar ${i + 1}: ${ledgers} ledger lines, ${least} would do`);
      });
      const changes = clefs.filter((clef, i) => i > 0 && clef !== clefs[i - 1]).length;
      assert.ok(changes <= clefs.length / 3, `seed ${seed}, ${hand}: ${changes} changes in ${clefs.length} bars`);
    }
  }
});

// ------------------------------------------------------------- whatever a file may bring

test('nothing that the chart can make is too odd', () => {
  const quarter = [[0, 480, 60, 'R']];
  const odd = {
    'no note at all': makeSong([], { endTick: 0 }),
    'no note, but bars': makeSong([], { endTick: 5000 }),
    'one note': makeSong(quarter),
    'one very short note': makeSong([[7, 1, 60, 'L']]),
    'one very long note': makeSong([[0, 480 * 4 * 300, 60, 'R']]),
    'a bar of one eighth': makeSong([[0, 240, 60, 'R'], [240, 240, 62, 'R']], { timeSignatures: [{ tick: 0, num: 1, den: 8 }] }),
    'a bar of one 32nd': makeSong([[0, 60, 60, 'R'], [60, 60, 62, 'R']], { timeSignatures: [{ tick: 0, num: 1, den: 32 }] }),
    'seven sixteenths': makeSong([[0, 840, 60, 'R'], [840, 120, 62, 'R'], [960, 720, 64, 'L']], {
      timeSignatures: [{ tick: 0, num: 7, den: 16 }],
    }),
    'fifteen sixteenths': makeSong(quarter, { timeSignatures: [{ tick: 0, num: 15, den: 16 }] }),
    'three halves': makeSong(quarter, { timeSignatures: [{ tick: 0, num: 3, den: 2 }] }),
    'four whole notes': makeSong(quarter, { timeSignatures: [{ tick: 0, num: 4, den: 1 }] }),
    '255 beats': makeSong(quarter, { timeSignatures: [{ tick: 0, num: 255, den: 4 }] }),
    '255 sixteenths': makeSong([[0, 480 * 60, 60, 'R']], { timeSignatures: [{ tick: 0, num: 255, den: 16 }] }),
    'seven 64ths': makeSong([[0, 210, 60, 'R'], [210, 210, 62, 'R']], { timeSignatures: [{ tick: 0, num: 7, den: 64 }] }),
    'a time signature in the middle of a bar': makeSong([[0, 960, 60, 'R'], [1200, 960, 62, 'R']], {
      timeSignatures: [{ tick: 0, num: 4, den: 4 }, { tick: 1210, num: 3, den: 4 }, { tick: 1215, num: 6, den: 8 }],
    }),
    'all keys at once': makeSong(Array.from({ length: 128 }, (_, midi) => [0, 480, midi, midi % 2 ? 'R' : 'L'])),
    'one key again and again': makeSong(Array.from({ length: 300 }, (_, i) => [i * 31, 31, 60, 'R'])),
    'a thousand strikes in a bar': makeSong(Array.from({ length: 1000 }, (_, i) => [i * 38, 38, 40 + (i % 40), i % 3 ? 'R' : 'L']), {
      ppq: 9600,
    }),
    'coarse ticks': { ...makeSong([[0, 1, 60, 'R'], [1, 1, 62, 'R'], [2, 2, 64, 'R']]), ppq: 1 },
    'a tempo that changes all the time': makeSong(Array.from({ length: 64 }, (_, i) => [i * 247, 200, 60 + (i % 12), 'R']), {
      tempo: Array.from({ length: 64 }, (_, i) => ({ tick: i * 240, bpm: i % 2 ? 300 : 30 })),
    }),
    'a key nobody knows': makeSong(quarter, { key: { tonic: 'H', mode: 'dorian', accidentals: 3 } }),
    'no word of a pedal': makeSong(quarter, { pedal: undefined }),
  };
  for (const [name, song] of Object.entries(odd)) {
    for (const hands of ['both', 'right', 'left']) {
      const chart = buildChart(song, { hands });
      let notation;
      assert.doesNotThrow(() => {
        notation = notate(chart);
      }, name);
      assert.equal(notation.measures.length, chart.bars.length, name);
      const struck = read(notation);
      const steps = new Set([...struck.R, ...struck.L].map((sound) => sound.step).filter((step) => step >= 0));
      assert.equal(steps.size, chart.steps.length, `${name}, ${hands}: ${steps.size} of ${chart.steps.length} steps are written`);
    }
  }
});

test('noise is written down as well, whatever it looks like', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const random = rng(seed);
    const length = 480 * (4 + Math.floor(random() * 40));
    const notes = Array.from({ length: 5 + Math.floor(random() * 200) }, () => (
      [Math.floor(random() * length), 1 + Math.floor(random() ** 3 * 2000), 21 + Math.floor(random() * 88), random() < 0.5 ? 'R' : 'L']
    ));
    const [num, den] = [1 + Math.floor(random() * 13), 2 ** (1 + Math.floor(random() * 4))];
    const chart = buildChart(makeSong(notes, { timeSignatures: [{ tick: 0, num, den }] }), { hands: ['both', 'right', 'left'][seed % 3] });
    const struck = read(notate(chart));
    const written = chart.steps.map(() => 0);
    for (const hand of HANDS) for (const { step } of struck[hand]) if (step >= 0) written[step]++;
    assert.deepEqual(written, chart.steps.map((step) => step.notes.length), `seed ${seed}`);
  }
});

test('it is quick: a song on a phone, and the largest files', () => {
  const chart = buildChart(SONG);
  // The time of the processor: the machine may have other things to do as well.
  const timeOf = (work) => {
    const before = process.cpuUsage();
    work();
    const { user, system } = process.cpuUsage(before);
    return (user + system) / 1000;
  };
  // A slow phone takes about four times as long as this machine: the best of a few counts.
  const best = Math.min(...Array.from({ length: 40 }, () => timeOf(() => notate(chart))));
  assert.ok(4 * best < 50, `the song takes ${best.toFixed(1)} ms`);

  // Twenty thousand notes, on the grid, by hand, and without any sense at all.
  const random = rng(1);
  const scale = (off, longest) => makeSong(Array.from({ length: 20000 }, (_, i) => {
    const tick = Math.max(0, Math.round((i >> 1) * 240 + (random() - 0.5) * off));
    return [tick, 240 + Math.floor(random() * longest), (i % 2 ? 60 : 36) + Math.floor(random() * 12), i % 2 ? 'R' : 'L'];
  }));
  const songs = { 'on the grid': scale(0, 1), 'by hand': scale(50, 600), noise: scale(4000, 3000) };
  for (const [name, song] of Object.entries(songs)) {
    const big = buildChart(song);
    const time = timeOf(() => assert.equal(notate(big).measures.length, big.bars.length));
    assert.ok(time < 4000, `${name}: ${time.toFixed(0)} ms`);
  }
});
