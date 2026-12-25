// Turns a Song into what a player has to do: the steps to strike one after another, with the
// bars, sections and timing the page needs to draw them and a practice session needs to judge them.

import { countUpTo, countWhile, songBars, soundEnds, struckTogether } from './song.js';
import { transposeKey, transposeSymbol } from './theory.js';

const PIANO_LOW = 21; // A0
const PIANO_HIGH = 108; // C8
const MIDDLE_C = 60;
const HAND_LETTERS = { both: ['L', 'R'], right: ['R'], left: ['L'] };
const DEFAULT_TEMPO = [{ tick: 0, bpm: 120 }];
const DEFAULT_TIME_SIGNATURES = [{ tick: 0, num: 4, den: 4 }];
const DEFAULT_SECTIONS = [{ label: 'Song', tick: 0 }];

/**
 * A note of a chart.
 * @typedef {object} ChartNote
 * @property {number} midi  the key
 * @property {'R' | 'L'} hand
 * @property {number} tick  where it is struck (in a rolled chord, later than the step's tick)
 * @property {number} dur  written length in ticks
 * @property {number} time  where it is struck, in seconds from tick 0 at the written tempo
 * @property {number} seconds  how long the key is held down at the written tempo; the pedal is
 *   not counted (see `held` and song.pedal for what rings on)
 */

/**
 * One thing to play: a note, or the notes struck together.
 * @typedef {object} Step
 * @property {number} index  position in chart.steps
 * @property {number} tick  onset of the step: that of its earliest note
 * @property {number} time  the same in seconds from tick 0 at the written tempo
 * @property {ChartNote[]} notes  the keys to strike, sorted by midi, each key once
 * @property {boolean} rolled  true when the notes are not all struck at the same tick (a rolled
 *   chord or a smear of grace notes)
 * @property {number[]} held  keys of the selected hands still sounding when the step is struck
 *   (key still down, or caught by the pedal), ascending, without the step's own keys
 * @property {number[]} also  keys the hand that is not being practised strikes around this step,
 *   from the step before it up to the step after it, and the keys of the step before it that
 *   both hands strike: ascending, each once, without the step's own keys. Always a list, and an
 *   empty one when both hands are practised (see buildChart)
 * @property {number} bar  bar number: a pickup bar is bar 0, otherwise bars count from 1
 * @property {number} beat  beat within the bar, from 1; fractional between beats
 * @property {number} section  index into chart.sections
 * @property {string | null} chord  harmony label in force at the step's tick, or null before the
 *   first label
 */

/**
 * A stretch of the song with a name, such as a verse.
 * @typedef {object} ChartSection
 * @property {string} label  as in the song: 'Chorus'
 * @property {string} name  unique in the song: the label when it occurs once, otherwise the label
 *   with its turn ('Chorus 1', 'Chorus 2'). A repeated label that already ends in a number gets
 *   '(2)', '(3)' after it instead.
 * @property {number} tick  where the section starts
 * @property {number} time  the same in seconds
 * @property {number} firstStep  index of its first step
 * @property {number} lastStep  index of its last step (inclusive)
 * @property {number} firstBar  number of the bar it starts in
 * @property {number} lastBar  number of the last bar before the next section of the song starts
 */

/**
 * @typedef {object} Chart
 * @property {import('./song.js').Song} song  the song the chart was built from; with a transposition,
 *   a copy of it with its notes, key and chord symbols moved
 * @property {'both' | 'right' | 'left'} hands  the hands being practised
 * @property {number} transpose  semitones
 * @property {Step[]} steps  in playing order
 * @property {ChartSection[]} sections  in order; sections without steps are left out
 * @property {Array<{ number: number, tick: number, time: number, num: number, den: number }>} bars
 *   every bar from tick 0 to the end of the song
 * @property {ChartNote[]} context  the notes of the hand that is not being practised (none for
 *   'both'), sorted by tick then midi, for display and playback
 * @property {{ low: number, high: number }} range  lowest and highest key among steps and context
 *   (middle C for both when there are no notes)
 * @property {number} duration  seconds at the written tempo to the end of the last note of
 *   either hand
 * @property {(tick: number) => number} tickToTime  seconds from tick 0 at the written tempo;
 *   ticks before 0 and after the end are allowed
 * @property {(seconds: number) => number} timeToTick  the inverse of tickToTime; not rounded
 * @property {(seconds: number) => number} stepAt  index of the first step whose time is at or
 *   after the given time; steps.length when there is none
 */

/**
 * What an input source is asked to wait for.
 * @typedef {object} Target
 * @property {number} id  the step index
 * @property {number[]} notes  keys that must be struck, ascending
 * @property {number[]} held  keys expected to be ringing already (a hint, never a requirement)
 * @property {number[]} also  keys that may be struck with the step or around it without being
 *   part of it: those of the hand that is not being practised (never required, never wrong)
 * @property {Array<{ id: number, notes: number[], held: number[], also: number[] }>} then  the
 *   targets that follow, in order (possibly none)
 */

/**
 * Builds the chart of a song for the hands being practised.
 *
 * Steps. Notes of the selected hands whose onsets fall within a 64th note (`ppq / 16` ticks) of
 * the first onset of a group are one step, which merges rolled chords and grace-note smears;
 * the step is `rolled` when the onsets differ. A key that occurs twice in a step is one note
 * of it, from its first onset to its last release.
 *
 * Bars. A pickup is recognised when the first time-signature segment is exactly one bar long
 * and shorter than a bar of the signature that follows; that bar is number 0. Otherwise bars
 * count from 1.
 *
 * Held keys use the written note lengths and the pedal: a note sounding when the pedal goes
 * down, or struck while it is down, rings until the pedal comes up, or until its key is struck
 * again.
 *
 * The other hand. With one hand practised, the notes of the other are the chart's `context`, and
 * whoever plays them as well must not be told that they are wrong keys. A step is the one waited
 * for from the moment the step before it is struck until it is struck itself, and the other
 * hand may be a little ahead of that or behind it. So each step lists in `also` the keys the
 * other hand strikes around it: from a 64th note (`ppq / 16` ticks) before the tick of the step
 * before it, as early as a chord struck with that step may begin, up to but not including the
 * tick of the step after it. The list of the first step starts with the song, that of the last
 * step goes on to its end, and a chart of one step lists the whole of the other hand. The step's
 * own keys are never listed: a key to strike is not also a key that may be struck. With both
 * hands practised every list is empty.
 *
 * A key that both hands strike around a step is struck twice there, and whichever strike comes
 * first counts for the step. The other may then land when the step is complete and the next one
 * is waited for, where it has to be no wrong key either. So a key that is left out of a step's
 * list because the step strikes it is listed by the step after it; and when that one strikes it
 * as well, where the late strike counts and leaves another over, by the step after that, and so
 * on until a step that does not strike it.
 *
 * Sections. A step belongs to the last section that starts at or before it (steps before the
 * first section belong to the first). Names are given over all sections of the song, so they do
 * not change with the hands selected.
 *
 * Transposing moves every note, the key and the chord symbols; notes that would leave the piano
 * (A0 to C8) are left out. The symbols are written again for the new key the way theory.js
 * chordSymbol spells them: a root as that key names it ('Cb' in E flat minor), a slash bass as a
 * note of its chord ('A/C#' in D minor). A symbol has no double sharp, so where the bass would
 * be one it keeps its plain name: 'D#/G' for the dominant of G sharp minor over its third.
 *
 * @param {import('./song.js').Song} song  as songFromMidi and decodeSong return it. A song
 *   written by hand may leave out tempo (120 BPM), timeSignatures (4/4), sections (one section,
 *   'Song'), pedal, chords and endTick, and its notes need not be sorted.
 * @param {{ hands?: 'both' | 'right' | 'left', transpose?: number }} [options]  `hands`
 *   (default 'both') selects what is practised; `transpose` (default 0) is in semitones
 * @returns {Chart}
 * @throws {RangeError} when `hands` is not one of the three values or `transpose` is not a whole
 *   number
 */
export function buildChart(song, { hands = 'both', transpose = 0 } = {}) {
  if (typeof hands !== 'string' || !Object.hasOwn(HAND_LETTERS, hands)) {
    throw new RangeError(`hands must be "both", "right" or "left", not ${JSON.stringify(hands)}.`);
  }
  if (!Number.isInteger(transpose)) throw new RangeError(`transpose must be a whole number of semitones, not ${transpose}.`);
  const source = transpose === 0 ? song : transposed(song, transpose);
  const { ppq } = source;
  const notes = [...source.notes].sort((a, b) => a.tick - b.tick || a.midi - b.midi);
  const lastNoteEnd = notes.reduce((end, note) => Math.max(end, note.tick + note.dur), 0);
  const endTick = Math.max(source.endTick ?? 0, lastNoteEnd);
  const chords = source.chords ?? [];
  const songSections = source.sections?.length ? source.sections : DEFAULT_SECTIONS;
  const names = sectionNames(songSections.map((section) => section.label));

  const { tickToTime, timeToTick } = tempoMap(source.tempo?.length ? source.tempo : DEFAULT_TEMPO, ppq);
  const timeSignatures = source.timeSignatures?.length ? source.timeSignatures : DEFAULT_TIME_SIGNATURES;
  const bars = numberedBars({ ppq, timeSignatures, endTick });
  const barAt = (tick) => bars[Math.max(0, countWhile(bars, (bar) => bar.tick <= tick) - 1)];
  const chartNote = ({ midi, hand, tick, dur }) => {
    const time = tickToTime(tick);
    return { midi, hand, tick, dur, time, seconds: tickToTime(tick + dur) - time };
  };

  const selected = notes.filter((note) => HAND_LETTERS[hands].includes(note.hand));
  const others = hands === 'both' ? [] : notes.filter((note) => !HAND_LETTERS[hands].includes(note.hand));
  const ends = soundEnds(selected, source.pedal ?? []);
  const ringing = ringingKeys();
  const steps = [];
  const sections = [];
  const spread = ppq / 16;
  const groups = struckTogether(selected, spread);
  let noteIndex = 0;
  // The stretch of `others` that goes with the step in hand: both ends only ever move forward.
  let alsoFrom = 0;
  let alsoTo = 0;
  // The keys of the step before that the other hand strikes around it as well.
  let shared = [];
  // Steps come in the order of their ticks, so the section, the bar and the chord of a step are
  // found by moving on from those of the step before.
  let sectionIndex = 0;
  let barIndex = 0;
  let chordIndex = -1;
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    const { tick } = group[0];

    const own = keysOfStep(group, ends, noteIndex);
    noteIndex += group.length;
    const held = ringing.heldAt(tick, own);
    ringing.strike(own);

    // What the other hand strikes while this step is the one to play: from the step before it, as
    // early as a chord struck with that one may begin, until the step after it is due.
    const alsoStart = index > 0 ? groups[index - 1][0].tick - spread : -Infinity;
    const alsoEnd = index + 1 < groups.length ? groups[index + 1][0].tick : Infinity;
    while (alsoFrom < others.length && others[alsoFrom].tick < alsoStart) alsoFrom++;
    while (alsoTo < others.length && others[alsoTo].tick < alsoEnd) alsoTo++;
    let also = [];
    if (alsoFrom < alsoTo || shared.length > 0) {
      const keys = new Set(shared);
      shared = [];
      for (let i = alsoFrom; i < alsoTo; i++) keys.add(others[i].midi);
      // A key of this step is not listed here. Both hands strike it, and the strike that comes
      // second may find the next step waited for: that one lists it.
      for (const { midi } of own) if (keys.delete(midi)) shared.push(midi);
      also = [...keys].sort((a, b) => a - b);
    }

    while (sectionIndex + 1 < songSections.length && songSections[sectionIndex + 1].tick <= tick) sectionIndex++;
    if (sections.length === 0 || sections[sections.length - 1].source !== sectionIndex) {
      sections.push({ source: sectionIndex, firstStep: index });
    }
    sections[sections.length - 1].lastStep = index;

    while (barIndex + 1 < bars.length && bars[barIndex + 1].tick <= tick) barIndex++;
    while (chordIndex + 1 < chords.length && chords[chordIndex + 1].tick <= tick) chordIndex++;
    const bar = bars[barIndex];
    steps.push({
      index,
      tick,
      time: tickToTime(tick),
      notes: own.map(chartNote),
      rolled: group[group.length - 1].tick !== tick,
      held,
      also,
      bar: bar.number,
      beat: 1 + ((tick - bar.tick) * bar.den) / (4 * ppq),
      section: sections.length - 1,
      chord: chords[chordIndex]?.symbol ?? null,
    });
  }

  return {
    song: source,
    hands,
    transpose,
    steps,
    sections: sections.map(({ source: i, firstStep, lastStep }) => {
      const { label, tick } = songSections[i];
      // The first section also takes whatever is played before it, back to the start.
      const from = i === 0 ? 0 : tick;
      const to = i + 1 < songSections.length ? songSections[i + 1].tick : endTick;
      return {
        label,
        name: names[i],
        tick,
        time: tickToTime(tick),
        firstStep,
        lastStep,
        firstBar: barAt(from).number,
        lastBar: barAt(Math.max(from, to - 1)).number,
      };
    }),
    bars: bars.map(({ number, tick, num, den }) => ({ number, tick, time: tickToTime(tick), num, den })),
    context: others.map(chartNote),
    range: {
      low: notes.reduce((lowest, note) => Math.min(lowest, note.midi), notes.length ? PIANO_HIGH : MIDDLE_C),
      high: notes.reduce((highest, note) => Math.max(highest, note.midi), notes.length ? PIANO_LOW : MIDDLE_C),
    },
    duration: tickToTime(lastNoteEnd),
    tickToTime,
    timeToTick,
    stepAt: (seconds) => countWhile(steps, (step) => step.time < seconds),
  };
}

/**
 * The target for one step of a chart, with the targets that follow it, as every input source
 * takes them (setTarget). The target and every entry of `then` carry the `held` and the `also`
 * keys of their own step, as copies: changing a target does not change the chart.
 * @param {Chart} chart  as buildChart returns it. A chart put together by hand may leave `also`
 *   out of its steps: its targets then have an empty one.
 * @param {number} stepIndex
 * @param {number} [lookahead=4]  how many following steps to list in `then`; fewer are listed
 *   near the end of the chart
 * @returns {Target | null} null when the chart has no step with that index
 */
export function targetFor(chart, stepIndex, lookahead = 4) {
  const step = Number.isInteger(stepIndex) ? chart.steps[stepIndex] : undefined;
  if (!step) return null;
  const target = ({ index, notes, held, also = [] }) => {
    return { id: index, notes: notes.map((note) => note.midi), held: [...held], also: [...also] };
  };
  const following = chart.steps.slice(stepIndex + 1, stepIndex + 1 + Math.max(0, lookahead));
  return { ...target(step), then: following.map(target) };
}

// The keys struck so far that still sound, for telling the held keys of each step in turn. They
// are kept in ascending order, each with the tick it sounds until, in plain lists of numbers that
// are gone through from end to end at every step: with the pedal down that is most of the
// keyboard at every step of a piece, and nothing may be looked up, sorted or made anew for it.
function ringingKeys() {
  const keys = []; // ascending; only the first `count` are in use
  let until = new Float64Array(128);
  let count = 0;
  const held = []; // where the held keys of a step are gathered before they are copied out
  return {
    // The keys that still sound at `tick` and are not among `own` (the keys of the step struck
    // there, ascending), as a new ascending list. What has stopped sounding is forgotten.
    heldAt(tick, own) {
      let kept = 0;
      let heldCount = 0;
      let next = 0;
      for (let i = 0; i < count; i++) {
        if (until[i] <= tick) continue;
        const key = keys[i];
        keys[kept] = key;
        until[kept++] = until[i];
        while (next < own.length && own[next].midi < key) next++;
        if (next === own.length || own[next].midi !== key) held[heldCount++] = key;
      }
      count = kept;
      // A copy of just the size it needs: over the steps of a long piece, room to grow adds up.
      return held.slice(0, heldCount);
    },
    // Takes note of the keys of a step: each sounds until its `rings`, whatever it did before.
    strike(own) {
      for (const { midi, rings } of own) {
        let at = count;
        if (midi >= midi) {
          while (at > 0 && keys[at - 1] >= midi) at--;
        } else {
          // Not a number that has a place among numbers (a song written by hand can hold anything):
          // kept once all the same, at the end, as any key is.
          at = 0;
          while (at < count && !Object.is(keys[at], midi)) at++;
        }
        if (at === count || !Object.is(keys[at], midi)) {
          if (count === until.length) {
            const longer = new Float64Array(2 * count);
            longer.set(until);
            until = longer;
          }
          for (let i = count; i > at; i--) {
            keys[i] = keys[i - 1];
            until[i] = until[i - 1];
          }
          keys[at] = midi;
          count++;
        }
        until[at] = rings;
      }
    },
  };
}

// The keys of a step, ascending, from the notes struck together: a key that occurs twice among
// them is one key, from its first onset to its last release. `ends[first]` is the tick the first
// of the notes rings until, and so on. Each key is { midi, hand, tick, dur, rings }.
function keysOfStep(group, ends, first) {
  if (group.length === 1) {
    const [{ midi, hand, tick, dur }] = group;
    return [{ midi, hand, tick, dur, rings: ends[first] }];
  }
  const keys = new Map();
  group.forEach((note, i) => {
    const key = keys.get(note.midi);
    if (key) {
      key.dur = Math.max(key.dur, note.tick + note.dur - key.tick);
      key.rings = Math.max(key.rings, ends[first + i]);
    } else {
      keys.set(note.midi, { midi: note.midi, hand: note.hand, tick: note.tick, dur: note.dur, rings: ends[first + i] });
    }
  });
  return [...keys.values()].sort((a, b) => a.midi - b.midi);
}

// A copy of the song moved by a number of semitones. Chord symbols are respelled for the new key.
function transposed(song, semitones) {
  const key = transposeKey(song.key ?? null, semitones);
  return {
    ...song,
    key,
    notes: song.notes
      .map((note) => ({ ...note, midi: note.midi + semitones }))
      .filter((note) => note.midi >= PIANO_LOW && note.midi <= PIANO_HIGH),
    chords: (song.chords ?? []).map(({ tick, symbol }) => ({ tick, symbol: transposeSymbol(symbol, semitones, { key }) })),
  };
}

// Conversion between ticks and seconds for a list of tempo changes. The first tempo also holds
// before tick 0 and the last one after the end, so both directions work for any number. Where
// each tempo starts is kept as plain numbers, in ticks and in seconds: every note of a chart is
// converted, and a song may change tempo thousands of times.
function tempoMap(tempo, ppq) {
  const ticks = new Float64Array(tempo.length);
  const times = new Float64Array(tempo.length);
  const secondsPerTick = new Float64Array(tempo.length);
  tempo.forEach(({ tick, bpm }, i) => {
    if (i > 0) {
      ticks[i] = tick;
      times[i] = times[i - 1] + (tick - ticks[i - 1]) * secondsPerTick[i - 1];
    }
    secondsPerTick[i] = 60 / (bpm * ppq);
  });
  // The tempo in force at a tick or at a time: the last that starts at or before it.
  const markAt = (starts, value) => Math.max(0, countUpTo(starts, value) - 1);
  return {
    tickToTime: (tick) => {
      const mark = markAt(ticks, tick);
      return times[mark] + (tick - ticks[mark]) * secondsPerTick[mark];
    },
    timeToTick: (seconds) => {
      const mark = markAt(times, seconds);
      return ticks[mark] + (seconds - times[mark]) * (1 / secondsPerTick[mark]);
    },
  };
}

// The bars of a song with their numbers: from 0 when the song starts with a pickup, else from 1.
function numberedBars(song) {
  const [first, second] = song.timeSignatures;
  const barLength = ({ num, den }) => (num * 4 * song.ppq) / den;
  const pickup = second !== undefined && second.tick - first.tick === barLength(first) && barLength(first) < barLength(second);
  return songBars(song).map((bar, i) => ({ ...bar, number: pickup ? i : i + 1 }));
}

// A unique name for each section label, in order (see ChartSection).
function sectionNames(labels) {
  const total = new Map();
  for (const label of labels) total.set(label, (total.get(label) ?? 0) + 1);
  const turn = new Map();
  const taken = new Set();
  // Per label, the first '(n)' that may still be free: every one below it is taken, and a name
  // once taken stays taken. Starting from 2 each time, labels chosen to collide would make this
  // take as many tries as the square of their number.
  const firstCopy = new Map();
  return labels.map((label) => {
    const n = (turn.get(label) ?? 0) + 1;
    turn.set(label, n);
    let name = label;
    if (total.get(label) > 1) {
      if (!/\d$/.test(label)) name = `${label} ${n}`;
      else if (n > 1) name = `${label} (${n})`;
    }
    // 'Chorus' twice next to a section already called 'Chorus 2' would otherwise give two of those.
    if (taken.has(name)) {
      let copy = firstCopy.get(label) ?? 2;
      while (taken.has(`${label} (${copy})`)) copy++;
      name = `${label} (${copy})`;
      firstCopy.set(label, copy + 1);
    }
    taken.add(name);
    return name;
  });
}
