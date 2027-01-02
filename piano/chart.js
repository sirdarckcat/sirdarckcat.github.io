// Turns a Song into what a player has to do: the steps to strike one after another, with the
// bars, sections and timing the page needs to draw them and a practice session needs to judge them.

import { fingersOf } from './fingering.js';
import { countUpTo, countWhile, endOfPlaying, SONG_LIMITS, songBars, soundEnds, struckTogether } from './song.js';
import { raisedInPiece, transposeKey, transposeSymbol } from './theory.js';

const PIANO_LOW = 21; // A0
const PIANO_HIGH = 108; // C8
const MIDDLE_C = 60;
const HAND_LETTERS = { both: ['L', 'R'], right: ['R'], left: ['L'] };
const DEFAULT_TEMPO = [{ tick: 0, bpm: 120 }];
const DEFAULT_TIME_SIGNATURES = [{ tick: 0, num: 4, den: 4 }];
const DEFAULT_SECTIONS = [{ label: 'Song', tick: 0 }];
// To find the fingers takes several times as long as all the rest of a chart. A song of this many notes opens with them about as quickly as
// the largest there can be (see SONG_LIMITS) without them; that one would take three times as long.
const MOST_FINGERED = 20000; // notes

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
 * @property {number} finger  which finger strikes it: 1 the thumb to 5 the little finger, as fingering.js suggests; 0 for none, as
 *   for every note of a chart that is not `fingered`. It is the same whether the hand is practised alone or with the other; in the
 *   chart's `context` it is 0
 */

/**
 * One thing to play: a note, or the notes struck together.
 * @typedef {object} Step
 * @property {number} index  position in chart.steps
 * @property {number} tick  onset of the step: that of its earliest note. The keys of a chord that is rolled slowly may be
 *   struck up to half a second later than that, and single notes of the other hand, steps of their own, between them
 * @property {number} time  the same in seconds from tick 0 at the written tempo
 * @property {ChartNote[]} notes  the keys to strike, sorted by midi, each key once
 * @property {boolean} rolled  true when the notes are not all struck at the same tick (a rolled
 *   chord, a smear of grace notes, or a chord as somebody has played it)
 * @property {number[]} held  keys of the selected hands still sounding when the step is struck
 *   (key still down, or caught by the pedal), ascending, without the step's own keys
 * @property {number[]} also  keys the hand that is not being practised strikes around this step,
 *   from the step before it up to the step after it, and the keys of the step before it that
 *   both hands strike: ascending, each once, without the step's own keys. Always a list, and an
 *   empty one when both hands are practised (see buildChart)
 * @property {number} bar  number of the bar that the step is written in: a pickup bar is bar 0, otherwise bars count from 1. What is
 *   struck a little before the tick of its bar is the first beat of that, or small notes that lead to it (see barsOf)
 * @property {number} beat  beat within the bar, from 1; fractional between beats. 1 for what is struck before the tick of its bar
 * @property {number} section  index into chart.sections
 * @property {string | null} chord  harmony label in force at the step's tick, or on the beat that it is meant for where it is struck a
 *   little before that; null before the first label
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
 * A syllable of the words.
 * @typedef {object} ChartLyric
 * @property {number} tick  where it is sung
 * @property {number} time  the same in seconds from tick 0 at the written tempo
 * @property {string} text  as it is to be shown, without blanks at its ends
 * @property {boolean} joins  the word goes on with the next syllable
 * @property {boolean} line  a line of the words begins with it
 * @property {number} step  index of the step it is sung with; where nothing is struck with it, of the last step before it, and 0
 *   before the first
 * @property {boolean} on  it is sung with that step, and not after it (or before the first)
 */

/**
 * @typedef {object} Chart
 * @property {import('./song.js').Song} song  the song the chart was built from; with a transposition,
 *   a copy of it with its notes, key and chord symbols moved. Where its notes ask for other names than are usual in its
 *   key, it is a copy as well, whose key has a list `raised` for noteName (see raisedInPiece in theory.js)
 * @property {'both' | 'right' | 'left'} hands  the hands being practised
 * @property {number} transpose  semitones
 * @property {boolean} fingered  whether its notes say which finger strikes them. Those of a song of more than 20000 notes, both hands
 *   counted, do not: it would be opened too slowly
 * @property {Step[]} steps  in playing order
 * @property {ChartSection[]} sections  in order; sections without steps are left out
 * @property {Array<{ number: number, tick: number, time: number, num: number, den: number }>} bars
 *   every bar from tick 0 to the end of the song
 * @property {ChartLyric[]} lyrics  the words that are sung to the song, in order; empty for a song without words
 * @property {ChartNote[]} context  the notes of the hand that is not being practised (none for
 *   'both'), sorted by tick then midi, for display and playback
 * @property {{ low: number, high: number }} range  lowest and highest key among steps and context
 *   (middle C for both when there are no notes)
 * @property {number} duration  seconds at the written tempo to the end of the last note of
 *   either hand
 * @property {<T extends { tick: number, dur: number, midi: number, hand: 'R' | 'L' }>(notes: T[]) => T[][]} together  which of
 *   some notes of the song, sorted by tick, are struck together, by the rule the steps are made by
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

// Which notes are one step. In a file that was written, those within a 64th: a chord that is rolled that quickly, or a smear of grace
// notes. In one that somebody has played, where most notes are off the grid, chords are as far apart as hands make them, at any tempo. So
// groups that follow each other within 55 ms are one there, if their keys are held together: for half as long as the shorter of two is,
// at least. The notes of a trill are not, nor is a grace note with what it leads to. In both, what a hand strikes as one chord goes
// together (see chordsOf) and is struck where its first key is. One that is rolled goes with what the other hand strikes meanwhile, if
// that is a single thing: such a chord ends on the beat. (Where it begins on one, in a file that was written, the other hand is later.)
// Told beside the rule is whether the file `isLoose`: whether most notes are off the grid by more than a tick or a millisecond. That is
// asked of a few notes as well: it only says whether a note just before a beat is meant for it (see earlyTest). notation.js asks the same.
export const AS_ONE = 0.055; // seconds
const WRITTEN = 0.6; // share of the notes on the grid from which a file was written and not played
const TELLING = 32; // notes: from fewer it cannot be told that somebody has played them
const nearGrid = (ppq) => Math.max(0.6, ppq / 400); // ticks: one, or a millisecond at 120 BPM
// Whether something so many ticks from a beat is on one of these parts of a beat (32nds, triplets, fives, sevens), or as `near` to it.
const isOnGrid = (ticks, ppq, near, parts = [8, 6, 5, 7]) => parts.some((part) => {
  const step = ppq / part;
  return Math.abs(ticks - Math.round(ticks / step) * step) <= near;
});
function togetherOf(all, ppq, tickToTime) {
  const spread = ppq / 16;
  const shareOnGrid = (notes, near) => notes.filter(({ tick }) => isOnGrid(tick, ppq, near)).length / notes.length;
  const withoutLater = (notes, chords) => {
    if (chords.size === 0) return notes;
    const later = new Set([...chords.values()].flatMap((chord) => chord.notes.slice(1)));
    return notes.filter((note) => !later.has(note));
  };
  // Where the later keys of a rolled chord are says nothing: programs put them off the grid as well.
  const written = mayBeRolled(all, ppq, tickToTime) ? chordsOf(all, { ppq, tickToTime, isPlayed: false }) : new Map();
  const told = withoutLater(all, written);
  const isPlayed = all.length >= TELLING && shareOnGrid(told, 1) < WRITTEN;
  const isLoose = shareOnGrid(told, nearGrid(ppq)) < (ppq < 96 ? 0.85 : WRITTEN);
  if (!isPlayed && written.size === 0) return { together: (notes) => struckTogether(notes, spread), isLoose };

  const areHeld = (one, other) => one.hand !== other.hand && one.told.every((a) => other.told.every((b) => isHeldWith(a, b)));
  // A step has no more keys than may be struck together in a song.
  const isRoomFor = (group) => group.length < 2 || group.reduce((size, { notes }) => size + notes.length, 0) <= SONG_LIMITS.struckTogether;
  const beginsOnBeat = ({ tick }) => [ppq / 4, ppq / 3].some((step) => Math.abs(tick - Math.round(tick / step) * step) <= 1);
  // Whether a group begins before a rolled chord is over.
  const isMeanwhile = (group, { until }) => group !== undefined && (
    isPlayed ? tickToTime(group[0].tick) - tickToTime(until) <= AS_ONE : group[0].tick - until <= spread
  );
  const together = (notes) => {
    const chords = !isPlayed && notes.length === all.length ? written : chordsOf(notes, { ppq, tickToTime, isPlayed });
    const groups = []; // of chords
    for (const keys of struckTogether(withoutLater(notes, chords), spread)) {
      const group = keys.map((key) => chords.get(key) ?? { hand: key.hand, tick: key.tick, notes: [key], told: [key], until: null });
      const last = groups[groups.length - 1];
      const isOne = isPlayed && last && tickToTime(group[0].tick) - tickToTime(last[0].tick) <= AS_ONE && isRoomFor([...last, ...group])
        && last.every((one) => group.every((other) => areHeld(one, other)));
      if (isOne) last.push(...group);
      else if (isRoomFor(group)) groups.push(group);
      else groups.push(...group.map((chord) => [chord]));
    }
    const steps = [];
    for (let i = 0; i < groups.length; i++) {
      const [roll] = groups[i];
      const next = groups[i + 1];
      const goesWithNext = roll.until !== null && isMeanwhile(next, roll) && !isMeanwhile(groups[i + 2], roll)
        && (isPlayed || !beginsOnBeat(roll)) && isRoomFor([...groups[i], ...next])
        && groups[i].every(({ hand }) => hand === roll.hand) && next.every(({ hand }) => hand !== roll.hand);
      const group = goesWithNext ? [...groups[i++], ...next] : groups[i];
      const own = group.flatMap((chord) => chord.notes);
      steps.push(group.length > 1 ? own.sort((a, b) => a.tick - b.tick || a.midi - b.midi) : own);
    }
    return steps;
  };
  return { together, isLoose };
}

// Whether two keys are held together for half as long as the shorter of them is, at least.
const isHeldWith = (a, b) => a.midi !== b.midi
  && Math.min(a.tick + a.dur, b.tick + b.dur) - Math.max(a.tick, b.tick) >= 0.5 * Math.min(a.dur, b.dur);

// The chords among some notes that are struck one key after the other, by their first keys: those that are rolled (see isRoll), and in a
// file that somebody has played what a hand strikes within 55 ms and holds together, however far from that the other hand is. Each is
// { hand, tick, notes, told, until }: `hand` is null where it goes on from one hand to the other, `tick` that of its first key, `told` the
// notes that tell how long it is held, and `until` the tick of its last key where it is rolled, else null.
const ROLL = 0.1; // seconds from one key of a rolled chord to the next, on average ...
const ROLL_MOST = 0.13; // ... and at most
const QUICK = 0.07; // seconds: keys that follow each other as quickly as that, and all stay down, are a rolled chord wherever they are ...
const EVEN = 0.45; // ... and if the first or the last is longer than that, and by so much of the whole over the average, it is not
const PROGRAM = 1 / 15; // seconds from key to key where MuseScore rolls a chord
const HANDFUL = 6; // keys: more than that a hand does not roll
const RUN = 2; // so many times as far apart as the keys of a chord are what a hand strikes one after the other, at least
const AT_ONCE = 0.015; // seconds: of keys that are struck so closely either may be the first
function chordsOf(notes, timing) {
  const { tickToTime, isPlayed } = timing;
  const chords = new Map();
  const hands = { L: [], R: [] };
  for (const note of notes) hands[note.hand].push(note);
  const add = (hand, own, isRolled) => {
    const [first, last] = [own[0], own[own.length - 1]];
    chords.set(first, { hand, tick: first.tick, notes: own, told: isRolled ? [first] : own, until: isRolled ? last.tick : null });
  };

  // First what both hands roll as one chord: `taken` is all that is in such a chord.
  const taken = new Set();
  // Where a hand stops that goes on from one of its keys at the pace of a rolled chord, with all of them down.
  const runFrom = (own, from) => {
    let end = own[from].tick + own[from].dur;
    let to = from + 1;
    for (; to < own.length && to - from <= HANDFUL && own[to].tick < end && !taken.has(own[to]); to++) {
      if (own[to].tick > own[to - 1].tick && tickToTime(own[to].tick) - tickToTime(own[to - 1].tick) > ROLL_MOST) break;
      end = Math.min(end, own[to].tick + own[to].dur);
    }
    return to;
  };
  // The chord that `one` rolls from `from` to `turn` and `other` goes on with from `start`, or null.
  const goesOver = (one, from, turn, other, start) => {
    if (tickToTime(other[start].tick) - tickToTime(one[turn - 1].tick) > ROLL_MOST || taken.has(other[start])) return null;
    const to = runFrom(other, start);
    const both = [...one.slice(from, turn), ...other.slice(start, to)];
    const isOne = Math.max(turn - from, to - start) <= HANDFUL && isRoll(both, one[from - 1], other[to], timing, turn - from);
    return isOne ? both : null;
  };
  for (const [own, other] of [[hands.L, hands.R], [hands.R, hands.L]]) {
    let next = 0; // the first strike of the other hand that is not before what is looked at
    for (let from = 0, end = 0; from < own.length; from = end) {
      end = runFrom(own, from);
      if (taken.has(own[from]) || own[end - 1].tick === own[from].tick) continue;
      while (next < other.length && other[next].tick < own[from].tick) next++;
      let both = null;
      // The other hand after this one.
      if (next < other.length && other[next].tick >= own[end - 1].tick) both = goesOver(own, from, end, other, next);
      if (both === null) {
        // Or before it, as far back as all that it strikes is still down.
        let turn = next;
        while (other[turn]?.tick === own[from].tick) turn++;
        let start = turn;
        const isPart = (k) => k >= 0 && !taken.has(other[k]) && !(own[from - 1]?.tick >= other[k].tick) && runFrom(other, k) === turn;
        while (turn - start < HANDFUL && isPart(start - 1)) start--;
        if (start < turn) both = goesOver(other, start, turn, own, from);
      }
      if (both === null) continue;
      add(null, both, true);
      for (const note of both) taken.add(note);
    }
  }

  // Whether the other hand comes to these keys, or goes on from them, key by key, the same way and at the same pace: then they are part of
  // an arpeggio that goes through both hands.
  const isInSweep = (own, other) => {
    const [first, last] = [own[0], own[own.length - 1]];
    const pace = (tickToTime(last.tick) - tickToTime(first.tick)) / (own.length - 1);
    const way = Math.sign(last.midi - first.midi);
    const follows = (start, k, step) => {
      let from = start;
      for (let n = 0; n < 2; n++, k += step) {
        if (k < 0 || k >= other.length) return false;
        const gap = step * (tickToTime(other[k].tick) - tickToTime(from.tick));
        if (gap < pace / 2 || gap > 1.5 * pace || step * way * (other[k].midi - from.midi) <= 0) return false;
        from = other[k];
      }
      return true;
    };
    let after = 0;
    let to = other.length;
    while (after < to) {
      const mid = (after + to) >> 1;
      if (other[mid].tick <= last.tick) after = mid + 1;
      else to = mid;
    }
    let before = after - 1;
    while (before >= 0 && other[before].tick >= first.tick) before--;
    return before === after - 1 && (follows(last, after, 1) || follows(first, before, -1));
  };

  for (const hand of ['L', 'R']) {
    const own = hands[hand];
    const other = hands[hand === 'L' ? 'R' : 'L'];
    for (let from = 0, to = 0; from < own.length; from = to) {
      to = from + 1;
      if (taken.has(own[from])) continue;
      const end = runFrom(own, from);
      const isRolled = end - from > 1 && end - from <= HANDFUL && isRoll(own.slice(from, end), own[from - 1], own[end], timing)
        && !(isPlayed && isInSweep(own.slice(from, end), other));
      if (isRolled) to = end;
      else if (isPlayed) to = chordEnd(own, from, tickToTime, taken);
      if (to - from > 1) add(hand, own.slice(from, to), isRolled);
    }
  }
  return chords;
}

// Whether a hand anywhere strikes a key a little after another that it holds. Most of what was written has nothing of the kind, and this
// is quickly seen.
function mayBeRolled(notes, ppq, tickToTime) {
  // Of the keys that a hand has struck in a row, where the first and the last of them are and where one is let go.
  const [first, last, end] = [{ L: -1, R: -1 }, { L: -1, R: -1 }, { L: -1, R: -1 }];
  for (let i = 0; i < notes.length; i++) {
    const { tick, dur, hand } = notes[i];
    let isNew = tick >= end[hand];
    if (!isNew && tick > last[hand]) {
      const gap = tickToTime(tick) - tickToTime(last[hand]);
      isNew = gap > ROLL_MOST;
      if (!isNew && (gap > AT_ONCE || tick - first[hand] > ppq / 16)) return true;
    }
    if (isNew) first[hand] = tick;
    last[hand] = tick;
    end[hand] = isNew ? tick + dur : Math.min(end[hand], tick + dur);
  }
  return false;
}

// Where the chord ends that a hand strikes from `from` on, as somebody plays it: what is struck within 55 ms and held together. If the
// hand strikes before or after that in hardly more time, it is no chord but part of a run.
function chordEnd(own, from, tickToTime, taken) {
  const timeOf = (i) => (i >= 0 && i < own.length ? tickToTime(own[i].tick) : NaN);
  let to = from + 1;
  while (to < own.length && to - from < SONG_LIMITS.struckTogether && !taken.has(own[to]) && timeOf(to) - timeOf(from) <= AS_ONE
    && own.slice(from, to).every((key) => isHeldWith(key, own[to]))) to++;
  for (; to - from > 1; to--) {
    let pace = AT_ONCE;
    for (let i = from + 1; i < to; i++) pace = Math.max(pace, timeOf(i) - timeOf(i - 1));
    const isInRun = pace > AT_ONCE && (timeOf(from) - timeOf(from - 1) < RUN * pace || timeOf(to) - timeOf(to - 1) < RUN * pace);
    if (!isInRun) break;
  }
  return to;
}

// Whether some strikes are a rolled chord: from its one end to the other, each key while those before it are down, and all held then. If a
// key goes `before` them or comes `after` at the same pace, and is held with them, that is a run or a broken chord whose keys stay down.
// In a file that was written they are let go together, and are off the grid: else each is meant where it is. (The pace of a program may put
// them on it by chance.) Where somebody has played it takes three keys to tell, and they are held for longer than it took to strike them.
// At `turn` it goes on from one hand to the other, at the pace it had.
function isRoll(notes, before, after, { ppq, isPlayed, tickToTime }, turn = 0) {
  const last = notes.length - 1;
  const spread = ppq / 16;
  const length = notes[last].tick - notes[0].tick;
  const took = tickToTime(notes[last].tick) - tickToTime(notes[0].tick);
  if (last < (isPlayed ? 2 : 1) || (isPlayed ? took <= AS_ONE : length <= spread)) return false;
  // Two keys of each hand are as often a broken chord: they have to be quick.
  if (took > last * (turn > 0 && last < 4 && turn < 3 && last - turn < 2 ? QUICK : ROLL)) return false;
  const strikes = notes.map((note) => ({ note, time: tickToTime(note.tick), end: note.tick + note.dur }));
  const gaps = strikes.slice(1).map(({ time }, i) => time - strikes[i].time);
  const pace = Math.max(...gaps);
  if (Math.min(...gaps) < 0 || pace > ROLL_MOST) return false;
  if (Math.max(gaps[0], gaps[last - 1]) > Math.max(QUICK, took / last + EVEN * took)) return false;
  if (turn > 0 && gaps[turn - 1] > (1.5 * (took - gaps[turn - 1])) / (last - 1) + AT_ONCE) return false;

  const ends = strikes.map(({ end }) => end);
  const [first, latest] = [Math.min(...ends), Math.max(...ends)]; // where a key of it is let go
  const held = tickToTime(first) - strikes[last].time;
  if (isPlayed) {
    const isLong = ({ note, time, end }) => strikes.every((other) => (
      other.note.hand !== note.hand || tickToTime(other.end) - strikes[last].time >= 0.4 * (tickToTime(end) - time)
    ));
    if (held < took || !strikes.every(isLong)) return false;
  } else {
    if (held < pace / 2 || latest - first > (last > 1 ? length + spread : 1)) return false;
    const isOn = (part, { note: { tick } }) => {
      const step = ppq / part;
      return Math.abs(tick - Math.round(tick / step) * step) < (step % 1 ? 1 : 0.5);
    };
    if (turn > 0 && (isOn(8, strikes[turn]) || isOn(6, strikes[turn]))) return false;
    const isMeant = [8, 6, 5, 7].some((part) => strikes.every((strike) => isOn(part, strike)));
    const isByChance = gaps.every((gap) => Math.abs(gap - PROGRAM) < 0.002) && latest - first <= spread;
    if (isMeant && (turn > 0 || !isByChance)) return false;
  }

  // One way, in steps of a chord and not of a scale.
  const keys = strikes.map(({ note }) => note.midi);
  const way = Math.sign(keys[last] - keys[0]);
  const isOneWay = strikes.every((one, i) => strikes.every((other, k) => (
    k <= i || other.time - one.time <= AT_ONCE || way * (keys[k] - keys[i]) > 0
  )));
  if (!isOneWay || Math.max(...keys) - Math.min(...keys) <= 2 * last) return false;
  const isNear = (a, b) => tickToTime(b.tick) - tickToTime(a.tick) < 1.5 * pace;
  return !(before && isNear(before, notes[0]) && before.tick + before.dur > notes[last].tick)
    && !(after && isNear(notes[last], after) && first > after.tick);
}

/**
 * Where somebody strikes what is one step: where its keys are on average, not where the first of them is. A chord that is rolled is where
 * it begins, or where the other hand strikes meanwhile if that does not roll as well.
 * @param {Array<{ tick: number, hand: 'R' | 'L' }>} notes
 * @param {(tick: number) => number} placeOf  the place of a tick, on any scale
 * @param {(tick: number) => number} tickToTime  as in the chart
 * @returns {{ place: number, rolled: number }}  `rolled`: the hands that roll, 1 for the right one, 2 for the left, 3 for both
 */
export function whereStruck(notes, placeOf, tickToTime) {
  const [R, L] = ['R', 'L'].map((hand) => notes.filter((note) => note.hand === hand).map(({ tick }) => tick));
  const all = [...R, ...L];
  const mean = (ticks) => ticks.reduce((sum, tick) => sum + placeOf(tick), 0) / ticks.length;
  const spreadOf = (ticks) => (ticks.length > 1 ? tickToTime(Math.max(...ticks)) - tickToTime(Math.min(...ticks)) : 0);
  const [right, left] = [spreadOf(R), spreadOf(L)];
  if (Math.max(right, left) <= AS_ONE && spreadOf(all) <= 2 * AS_ONE) return { place: mean(all), rolled: 0 };
  if (L.length && right > 2 * left) return { place: mean(L), rolled: 1 };
  if (R.length && left > 2 * right) return { place: mean(R), rolled: 2 };
  return { place: placeOf(Math.min(...all)), rolled: 3 };
}

// What a hand strikes in one step: a chord, or one thing after the other where all keys of one are let go as the next comes or a little
// later, by `late` as a share of the time between the two. That tells small notes from the chord they lead to, be it a rolled one: from the
// first key on that stays down as the next one comes, all of it is one chord, however soon that is let go.
export function inTurn(notes, late) {
  if (notes.length < 2) return notes.length ? [notes] : [];
  const ticks = [...new Set(notes.map(({ tick }) => tick))].sort((a, b) => a - b);
  const isHeld = (from, next) => notes.some(({ tick, dur }) => tick === from && tick + dur > next + late * (next - tick));
  const last = ticks.findIndex((from, i) => i + 1 === ticks.length || isHeld(from, ticks[i + 1]));
  return ticks.slice(0, last + 1).map((from, i) => notes.filter(({ tick }) => (i < last ? tick === from : tick >= from)));
}

// The small notes of a song, each with the note that it leads to: up to four short ones of a hand, one after the other, before one that is
// longer. They take less than 90 ms each, are let go as the next one comes, and nothing else is struck between them and their note. A tune
// may lead on with values that are as short. In a file that was written a sixteenth or a 32nd has both its ends on the grid, or nearly, and
// three or more on fifths or on sevenths of a beat are the end of a tuplet, whose first notes are tied or silent; but not where they are as
// long as MuseScore makes small notes. And what is as long as a 32nd among others like it is one. Where somebody has played, small notes
// are three at most, no longer than a 32nd, or hardly, and stand apart from what is before and after them. What does so before more than
// every fourth value is a rhythm there.
export const ORNAMENT = 0.09; // seconds from one to the next
export const SMALL = 0.065; // seconds: as long as that MuseScore plays each of them, from the beat on
export const LATE = { written: 1, played: 0.6 }; // so much later one may be let go, as a share of the time between it and the next
function smallNotes(all, bars, { ppq, tickToTime, timeToTick, isLoose, together }) {
  const unit = ppq / 24;
  const [longest, late, most] = isLoose ? [3.3 * unit, LATE.played, 3] : [5.5 * unit, LATE.written, 4];
  const runs = []; // { notes: the small ones, main: the note after them }
  for (const hand of ['R', 'L']) {
    const own = all.filter((note) => note.hand === hand);
    const strikes = together(own).flatMap((notes) => inTurn(notes, late));
    const ticks = strikes.map(([{ tick }]) => tick);
    const gap = (i) => (i >= 0 && i + 1 < ticks.length ? tickToTime(ticks[i + 1]) - tickToTime(ticks[i]) : Infinity);
    // Whether it takes from one strike to another as long as the small notes of MuseScore do.
    const isAtPace = (first, last) => Math.abs(tickToTime(ticks[last]) - tickToTime(ticks[first]) - (last - first) * SMALL) < 0.0015;
    // Whether some ticks are on the grid. It is counted back from the next bar line: after a pickup of a sixteenth no line is on a beat of
    // the song.
    const areOn = (some, near, parts) => {
      const line = bars[countWhile(bars, ({ tick }) => tick <= some[0])]?.tick ?? 0;
      return some.every((tick) => isOnGrid(line - tick, ppq, near, parts));
    };
    const isShort = (i) => {
      const [from, to] = [ticks[i], ticks[i + 1]];
      if (gap(i) > ORNAMENT || to - from > longest) return false;
      if (strikes[i].some(({ tick, dur }) => tick + dur > to + late * (to - from))) return false;
      if (isLoose || to - from < 2.5 * unit) return true;
      // A value ends where the next begins, or where a chord is meant that its hand rolls up to there: at the last key of that.
      const last = strikes[i + 1][strikes[i + 1].length - 1].tick;
      if ([to, last].some((end) => areOn([from, end], nearGrid(ppq), [8, 6]))) return false;
      return !areOn([from, to], unit / 4, [8, 6]) || isAtPace(i, i + 1);
    };
    // One or two small notes are as long as that by chance more often than a tuplet ends so.
    const isTuplet = (first, main) => main - first > 2 && !isAtPace(first, main)
      && areOn(ticks.slice(first, main + 1), nearGrid(ppq), [5, 7]);
    const found = [];
    for (let first = 0, main = 0; first < strikes.length; first = main + 1) {
      for (main = first; isShort(main); ) main++;
      // A value before them that is clearly longer is none of them.
      while (!isLoose && main - first > 1 && gap(first) > 1.3 * gap(first + 1)) first++;
      const apart = Math.min(gap(first - 1), gap(main));
      const isOther = isLoose ? apart < Math.max(1.8 * gap(first), 1.4 * ORNAMENT)
        : (apart < 1.5 * gap(first) && ticks[first + 1] - ticks[first] >= 2.5 * unit) || isTuplet(first, main);
      if (main === first || main - first > most || isOther) continue;
      found.push({ notes: strikes.slice(first, main).flat(), main: strikes[main][0] });
    }
    if (!isLoose || found.length <= 0.2 * strikes.length) runs.push(...found);
  }
  // The other hand may have small notes at the same time, and be a little ahead with what it strikes together with their note.
  const small = new Set(runs.flatMap(({ notes }) => notes));
  const upTo = (tick) => countWhile(all, (note) => note.tick <= tick);
  const isAlone = ({ notes, main }) => all.slice(upTo(notes[0].tick - ppq / 16), upTo(timeToTick(tickToTime(main.tick) - AS_ONE)))
    .every((note) => note.hand === main.hand || small.has(note));
  return new Map(runs.filter(isAlone).flatMap(({ notes, main }) => notes.map((note) => [note, main])));
}

// A function that says whether a step which begins before a beat is meant for it, by the index of the step and the tick of the beat: a bar
// line, or where the harmony changes. Who plays strikes what is on a beat as often before it as after it. `reach` says of a tick how far on
// the beat may be that is meant by it: a step that is so near to one is on it, unless all of it comes before the beat, and its hand strikes
// once more and nearer to that. Then that is on the beat, and this what leads to it. In a file that was written this is asked of what is
// off the grid, as where somebody has played a part of it. What is on it, to the tick, is meant where it is, and a chord is where one of
// its keys is: on the beat, if one of them is there. So is one that is rolled up to it.
function earlyTest(groups, { ppq, tickToTime, isLoose, reach }) {
  const near = nearGrid(ppq);
  const placeOf = (group) => whereStruck(group, (tick) => tick, tickToTime).place;
  const isIn = (group, hand) => group.some((note) => note.hand === hand);
  return (index, beat) => {
    const group = groups[index];
    if (reach(group[group.length - 1].tick) <= beat) return false;
    const meant = isLoose ? [] : group.filter(({ tick }) => isOnGrid(tick - beat, ppq, near));
    if (meant.length > 0) return meant[0].tick > beat || meant.some(({ tick }) => Math.abs(tick - beat) <= near);
    const place = placeOf(group);
    return reach(place) > beat && (group[group.length - 1].tick >= beat || ['R', 'L'].some((hand) => {
      if (!isIn(group, hand)) return false;
      let next = index + 1;
      while (next < groups.length && !isIn(groups[next], hand)) next++;
      return next === groups.length || placeOf(groups[next]) - beat >= beat - place;
    }));
  };
}

// The bar of each step, by its index in `bars`: the one that it is written in, as the sheet has it (notation.js writes every step in
// this bar). That is the last one that begins at or before it, or the one after that, where it is meant for the first beat of it
// (`isEarlyFor`, see earlyTest). And small notes that lead to the first thing in a bar (`leads`, see smallNotes) go with it.
function barsOf(groups, bars, leads, isEarlyFor) {
  let bar = 0; // moves only forward
  const found = groups.map(([{ tick }], index) => {
    while (bar + 1 < bars.length && bars[bar + 1].tick <= tick) bar++;
    if (bar + 1 < bars.length && isEarlyFor(index, bars[bar + 1].tick)) bar++;
    return bar;
  });
  if (leads.size === 0) return found;
  const told = new Map(groups.flatMap((group, i) => group.map((note) => [note, found[i]])));
  for (let i = groups.length - 2; i >= 0; i--) {
    if (groups[i].every((note) => told.get(leads.get(note)) === found[i + 1])) found[i] = found[i + 1];
  }
  return found;
}

// The words of the song, each syllable with the step it is sung with: the one whose nearest key is struck within `near` ticks of it.
function sungWith(lyrics, steps, tickToTime, near) {
  if (lyrics.length === 0) return [];
  const struck = steps.flatMap(({ index, notes }) => notes.map(({ tick }) => ({ tick, index })));
  struck.sort((a, b) => a.tick - b.tick || a.index - b.index);
  return lyrics.map(({ tick, text, joins, line }) => {
    const after = countWhile(struck, (note) => note.tick < tick);
    const [before, next] = [struck[after - 1], struck[after]];
    const closest = [next, before].filter((note) => note && Math.abs(note.tick - tick) < near)
      .sort((a, b) => Math.abs(a.tick - tick) - Math.abs(b.tick - tick))[0];
    const step = closest ? closest.index : Math.max(0, countWhile(steps, (one) => one.tick <= tick) - 1);
    return { tick, time: tickToTime(tick), text, joins, line, step, on: Boolean(closest) };
  });
}

/**
 * Builds the chart of a song for the hands being practised.
 *
 * Steps. Notes of the selected hands whose onsets fall within a 64th note (`ppq / 16` ticks) of
 * the first onset of a group are one step, which merges chords that are rolled quickly and smears of
 * grace notes; in a file that somebody has played, so are keys within 55 ms that are held together (see
 * `togetherOf`). A chord that is rolled more slowly is one step as well, up to a tenth of a second from
 * key to key (see `isRoll`), but a run or a broken chord written as such is not. The step is `rolled`
 * when the onsets differ. A key that occurs twice in a step is one note of it, from its first onset to
 * its last release.
 *
 * Bars are those of song.js songBars, and so are their numbers: from 1, with a pickup as bar 0. A step belongs to the bar that the sheet
 * writes it in, so that header, sheet, sections and loops never name two bars for it. That is the bar it is struck in, or the next one:
 * for the first beat of that, struck a little early or rolled up to the line (see `earlyTest`), and for small notes that lead to that beat
 * (see `smallNotes`). The harmony of a step is told by the same rule: one that begins inside a bar begins with what is struck on its beat,
 * also where that comes a little early.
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
 * first section belong to the first), and what is struck before the line of its bar to the one that starts there. Names are
 * given over all sections of the song, so they do not change with the hands selected.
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

  const tempo = source.tempo?.length ? source.tempo : DEFAULT_TEMPO;
  const { tickToTime, timeToTick } = tempoMap(tempo, ppq);
  const timeSignatures = source.timeSignatures?.length ? source.timeSignatures : DEFAULT_TIME_SIGNATURES;
  const { together, isLoose } = togetherOf(notes, ppq, tickToTime);
  // Who plays may be ahead of a bar line by a tenth of a beat and 20 ms: 70 ms at 120 BPM.
  const reach = (tick) => timeToTick(tickToTime(tick) + 0.02) + ppq / 10;
  // A first beat that is struck early makes a bar even where it is let go at once.
  const lastBarEnd = notes.length
    ? Math.max(endOfPlaying({ notes, ppq, tempo }), isLoose ? reach(notes[notes.length - 1].tick) : 0)
    : endTick;
  const bars = songBars({ ppq, timeSignatures, endTick: lastBarEnd });
  const barAt = (tick) => bars[Math.max(0, countWhile(bars, (bar) => bar.tick <= tick) - 1)];
  const timed = (note) => {
    const time = tickToTime(note.tick);
    return { ...note, time, seconds: tickToTime(note.tick + note.dur) - time };
  };

  const selected = notes.filter((note) => HAND_LETTERS[hands].includes(note.hand));
  const others = hands === 'both' ? [] : notes.filter((note) => !HAND_LETTERS[hands].includes(note.hand));
  const fingered = song.notes.length <= MOST_FINGERED;
  const fingerOf = fingered ? fingersFor(selected, together, timed) : () => 0;
  const chartNote = ({ midi, hand, tick, dur }) => ({ ...timed({ midi, hand, tick, dur }), finger: fingerOf(hand, tick, midi) });
  const ends = soundEnds(selected, source.pedal ?? []);
  const ringing = ringingKeys();
  const steps = [];
  const sections = [];
  const spread = ppq / 16;
  const groups = together(selected);
  const timing = { ppq, tickToTime, timeToTick, isLoose, together, reach };
  const isEarlyFor = earlyTest(groups, timing);
  const barOf = barsOf(groups, bars, smallNotes(notes, bars, timing), isEarlyFor);
  let firstNote = 0; // of those selected, the first that is not struck before the step in hand
  // The stretch of `others` that goes with the step in hand: both ends only ever move forward.
  let alsoFrom = 0;
  let alsoTo = 0;
  // The keys of the step before that the other hand strikes around it as well.
  let shared = [];
  // Steps come in the order of their ticks, so the section and the chord of a step are found by
  // moving on from those of the step before.
  let sectionIndex = 0;
  let chordIndex = -1;
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    const { tick } = group[0];

    while (selected[firstNote].tick < tick) firstNote++;
    const own = keysOfStep(group, (note) => ends[selected.indexOf(note, firstNote)]);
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

    const bar = bars[barOf[index]];
    const at = Math.max(tick, bar.tick); // what begins with a bar begins with its first beat, also where that is struck early
    while (sectionIndex + 1 < songSections.length && songSections[sectionIndex + 1].tick <= at) sectionIndex++;
    if (sections.length === 0 || sections[sections.length - 1].source !== sectionIndex) {
      sections.push({ source: sectionIndex, firstStep: index });
    }
    sections[sections.length - 1].lastStep = index;

    // And a harmony that begins inside a bar begins with what is struck on its beat.
    const hasBegun = (beat) => beat <= at || isEarlyFor(index, beat);
    while (chordIndex + 1 < chords.length && hasBegun(chords[chordIndex + 1].tick)) chordIndex++;
    steps.push({
      index,
      tick,
      time: tickToTime(tick),
      notes: own.map(chartNote),
      rolled: group[group.length - 1].tick !== tick,
      held,
      also,
      bar: bar.number,
      beat: 1 + ((at - bar.tick) * bar.den) / (4 * ppq),
      section: sections.length - 1,
      chord: chords[chordIndex]?.symbol ?? null,
    });
  }

  return {
    song: named(source, notes, together),
    hands,
    transpose,
    fingered,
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
    lyrics: sungWith(source.lyrics ?? [], steps, tickToTime, ppq / 8),
    context: others.map(chartNote),
    range: {
      low: notes.reduce((lowest, note) => Math.min(lowest, note.midi), notes.length ? PIANO_HIGH : MIDDLE_C),
      high: notes.reduce((highest, note) => Math.max(highest, note.midi), notes.length ? PIANO_LOW : MIDDLE_C),
    },
    duration: tickToTime(lastNoteEnd),
    together,
    tickToTime,
    timeToTick,
    stepAt: (seconds) => countWhile(steps, (step) => step.time < seconds),
  };
}

/**
 * The target for one step of a chart, with the targets that follow it, as every input source
 * takes them (setTarget). The page has them from its session (session.js); this is for playing a
 * chart to an input without one, as the benchmark of the microphone engine does. The target and
 * every entry of `then` carry the `held` and the `also` keys of their own step, as copies:
 * changing a target does not change the chart.
 * @param {Chart} chart  as buildChart returns it. A chart put together by hand may leave `also`
 *   out of its steps: its targets then have an empty one.
 * @param {number} stepIndex
 * @param {number} lookahead  how many following steps to list in `then`; fewer are listed near
 *   the end of the chart
 * @returns {Target | null} null when the chart has no step with that index
 */
export function targetFor(chart, stepIndex, lookahead) {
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

// Says which finger strikes a key, by the hand, the tick and the key: 0 for a note that is not among these. Each hand is fingered by
// itself, from what is struck together in it alone, so that the other changes nothing.
function fingersFor(notes, together, timed) {
  const fingers = new Map();
  const nameOf = (hand, tick, midi) => `${hand} ${tick} ${midi}`;
  for (const hand of HAND_LETTERS.both) {
    const own = notes.filter((note) => note.hand === hand);
    if (own.length === 0) continue;
    const chords = together(own).map((group) => keysOfStep(group, () => 0).map(timed));
    fingersOf(chords, hand).forEach((chord, c) => {
      chord.forEach((finger, k) => fingers.set(nameOf(hand, chords[c][k].tick, chords[c][k].midi), finger));
    });
  }
  return (hand, tick, midi) => fingers.get(nameOf(hand, tick, midi)) ?? 0;
}

// The keys of a step, ascending, from the notes struck together: a key that occurs twice among
// them is one key, from its first onset to its last release. `endOf` gives the tick that a note
// rings until. Each key is { midi, hand, tick, dur, rings }.
function keysOfStep(group, endOf) {
  if (group.length === 1) {
    const [{ midi, hand, tick, dur }] = group;
    return [{ midi, hand, tick, dur, rings: endOf(group[0]) }];
  }
  const keys = new Map();
  group.forEach((note) => {
    const key = keys.get(note.midi);
    if (key) {
      key.dur = Math.max(key.dur, note.tick + note.dur - key.tick);
      key.rings = Math.max(key.rings, endOf(note));
    } else {
      keys.set(note.midi, { midi: note.midi, hand: note.hand, tick: note.tick, dur: note.dur, rings: endOf(note) });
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

// The song with a list of the degrees that it raises, where they are not those that are usual in its key.
function named(song, notes, together) {
  if (!song.key) return song;
  const strikesOf = (hand) => together(notes.filter((note) => note.hand === hand)).map((strike) => strike.map(({ midi }) => midi));
  const raised = raisedInPiece(song.key, HAND_LETTERS.both.map(strikesOf));
  return raised ? { ...song, key: { ...song.key, raised } } : song;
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
