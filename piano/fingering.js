// Which finger plays which key: fingersOf, for everything one hand plays in a song.
//
// How it is found. The hand is thought of as a frame that stands somewhere over the keys: its four long fingers rest 1¾ semitones
// apart, so that five neighbouring keys of any scale lie under five fingers, and its thumb swings, out to a key more than half an
// octave away or in under the others. For each strike there are the ways to take its keys, each with the places the frame can stand at
// meanwhile. COST says what is uncomfortable about each of them, and about going from one to the next: whether the frame leaves its
// place and how far it goes, how often the thumb passes, how much time there is. The cheapest way through the whole song is found by
// dynamic programming, and then once more: what comes again in the music gets the fingers that it had most of the times. The left hand
// is read in a mirror: every key is counted from the thumb outwards, and there is one hand to think about.
//
// What it promises, as long as there is any other way: the fingers of a chord follow its keys and are no further apart than those of a
// hand; a chord that no hand can hold is taken key by key, from the lowest up; a finger that holds a key down strikes no other, unless
// what comes meanwhile cannot be played so: then the key is let go; where single keys follow each other in an unbroken line no finger
// strikes two different ones in a row, and none crosses another but the thumb under the second, third and fourth or these over it. A
// tune over other keys of the same hand, or a bass under them, has that only as far as the hand reaches: there one finger may take two
// keys in a row. Beyond that it does as methods teach: scales, arpeggios, five-finger positions, chords (tests/fingering.test.mjs).
//
// The spans of fingers and most of the rules are those of R. Parncutt, J. A. Sloboda, E. F. Clarke, M. Raekallio and P. Desain, "An
// Ergonomic Model of Keyboard Fingering for Melodic Fragments", Music Perception 14 (1997). The costs were weighed against the
// fingerings that every method prints for scales, arpeggios and chords, and against studies whose editors printed fingers.

import { isBlackKey } from './theory.js';

const NEVER = 1000; // more than anything else in reach of a few notes adds up to: only where there is no other way
const LET_GO = 100; // what is held: before anything that shall never be, and after all that is only uncomfortable

// In units of one passing of the thumb.
const COST = {
  // Fingers away from where they rest, for each semitone.
  open: 0.7, // the thumb leaves the hand: the first semitone
  openMore: 0.18, // each one after it: once open, it reaches far
  under: 0.35, // the thumb under the other fingers
  stretch: 0.45, // another finger, or two in a line that are further apart than is comfortable
  chord: 1, // two fingers of a chord that are not relaxed, times the square of the semitones; twice for two long ones, which spread less
  // The finger itself.
  fourth: 0.13, // the weak ones: a little at any tempo, and more when it goes quickly
  fifth: 0.09,
  blackInRun: 4, // the thumb or the fifth on a black key next to white ones, in a run of more keys than fingers
  blackThumb: 1, // the thumb on one elsewhere: a short finger that pulls the hand in between the black keys
  between: 1, // a long one on a white key right between two black ones that are struck before and after
  shared: 3, // the thumb on two white keys at once
  skipped: 30, // a key of a chord that no finger is left for
  // From one strike to the next.
  leave: 0.22, // the frame leaves its place, wherever it goes: a hand that has a finger for each key stays
  move: 0.2, // and each semitone of its way
  pass: 1, // the thumb under a finger, or a finger over it
  passFar: 0.35, // each semitone further than is easily done
  passLevel: 0.1, // more, unless the finger is on a black key and the thumb on a white one, which leaves it room
  spread: 0.35, // two fingers further apart than when they are relaxed, in a broken chord that lies under the whole hand
  torn: 2, // two joined keys further apart, or closer, than the two fingers can be: the hand has to jump
  swap: 0.6, // another finger on the same key
  again: 5, // the same one there, when it goes quicker than is usual: others take it in turn, from the outer ones to the thumb
  back: 0.15, // another finger on a key that comes back after one other, or the same finger on its neighbour
  hop: 2, // the same finger on another key, or a long finger over another, where it is possible: a detached note, a chord, a tune over one
  // What comes again, with other fingers than the other times (see keepFigures).
  figure: 0.3, // the middle one of seven strikes
  shape: 0.1, // the middle one of five, the same on other keys, where black and white ones lie alike
  octave: 0.55, // a key of a run through octaves, for the way to it and for the way on
};

// In seconds, but for `least`, `repeated`, `slow` and `quick`, which are factors.
const TIME = {
  legato: 0.06, // keys that follow each other within this are joined
  unbroken: 0.1, // up to here a line is unbroken
  free: 0.4, // from here on the hand can go anywhere,
  least: 0.25, // at so much of the cost: it is easier still to stay
  repeated: 0.7, // of a move, where the same keys come again and nobody hears it
  usual: 0.2, // from strike to strike: the costs are weighed for this
  slow: 0.8, // of what moving costs when there is much more time
  quick: 1.35, // and when there is much less
};

// Where the fingers rest above the place of the frame, and how far from it each of them gets, in semitones, by finger.
const REST = [0, 0, 1.75, 3.5, 5.25, 7];
const NEAREST = [0, -8, -1, 0, 2, 4];
const FARTHEST = [0, 7, 5, 7, 8, 11];
const INMOST = Math.min(...NEAREST);
const OUTMOST = Math.max(...FARTHEST);
const PLACES = OUTMOST - INMOST + 1; // of the frame, for a single key

// How far two fingers span, in semitones: in a chord at least and at most; relaxed, at least (`close`) and at most; and at most in comfort,
// going from one to the other. Between 3 and 4 the last is one more than measured: every method takes the wide step of the harmonic
// minor scale with them.
const SPAN = [];
for (const [lower, upper, least, most, close, relaxed, comfortable] of [
  [1, 2, 1, 10, 1, 5, 8], [1, 3, 1, 12, 3, 7, 10], [1, 4, 1, 14, 5, 9, 12], [1, 5, 1, 15, 7, 10, 13],
  [2, 3, 1, 5, 1, 2, 3], [2, 4, 1, 7, 3, 4, 5], [2, 5, 2, 10, 5, 6, 8],
  [3, 4, 1, 4, 1, 2, 3], [3, 5, 1, 7, 3, 4, 5], [4, 5, 1, 5, 1, 2, 3],
]) SPAN[lower * 6 + upper] = { least, most, close, relaxed, comfortable };
const HAND = 15; // semitones: no two fingers span more, and beyond it the hand jumps, whatever its fingers

const PASS = [0, 0, 3, 3, 2]; // semitones: how far the thumb passes with ease under each finger, or it over the thumb
const ELSEWHERE = 8; // semitones: to a key so far away the hand goes as a whole, and it is no matter which finger comes again
const OCTAVE = 12;
const RUN = 6; // keys: from so many in one direction on, one after the other, the thumb has to pass
const MOST_WAYS = 12; // to take a chord of more than five keys
const OUT_OF_THE_QUESTION = 4; // what a finger costs more than the best by which it is no use to know by how much
const ROUNDING = 1e-9; // costs that differ by less are the same, added up in another order

const FINGERS = [1, 2, 3, 4, 5];

// Every choice of fingers for one to five keys, in their order.
const CHOICES = [[], [], [], [], [], []];
for (let set = 1; set < 32; set++) {
  const fingers = FINGERS.filter((finger) => set & (1 << finger - 1));
  CHOICES[fingers.length].push(fingers);
}

// What it costs a finger to be so far from the place of the frame: AWAY[finger][semitones - NEAREST[finger]].
const AWAY = REST.map((rest, finger) => Array.from({ length: FARTHEST[finger] - NEAREST[finger] + 1 }, (_, n) => {
  const at = NEAREST[finger] + n;
  if (finger !== 1) return COST.stretch * Math.max(0, Math.abs(at - rest) - 0.5); // half a semitone is nothing
  return at < 0 ? COST.open + COST.openMore * (-at - 1) : COST.under * at;
}));

/**
 * Which finger plays each of the notes of one hand.
 * @param {Array<Array<{ midi: number, time: number, seconds: number }>>} chords  what the hand plays, in order: each entry the notes it
 *   strikes as one, sorted by midi. `time`: when the key is struck, in seconds at the written tempo (within a rolled chord they differ);
 *   `seconds`: how long it is held down
 * @param {'R' | 'L'} hand
 * @returns {number[][]} for each of them the fingers in the order of its notes: 1 (thumb) to 5 (little finger), 0 where no finger is
 *   left for a key
 */
export function fingersOf(chords, hand) {
  const fingers = chords.map((chord) => new Array(chord.length).fill(0));
  const strikes = strikesOf(chords, hand === 'L' ? -1 : 1);
  if (strikes.length === 0) return fingers;

  weigh(strikes);
  goForward(strikes);
  if (keepFigures(strikes)) goForward(strikes);
  const through = wayThrough(strikes);
  strikes.forEach(({ keys, isStruck, ways }, i) => {
    keys.forEach(({ chord, note }, k) => { if (isStruck[k]) fingers[chord][note] = ways[through[i]][k]; });
  });
  return fingers;
}

/**
 * What the hand does at one moment.
 * @typedef {object} Strike
 * @property {Key[]} struck  the keys it strikes, from the thumb outwards
 * @property {Key[]} keys  these and those it holds down meanwhile, from the thumb outwards
 * @property {boolean[]} isStruck  which of `keys` are struck
 * @property {number} time  when, in seconds
 * @property {boolean} isRolled  it is one key of a chord that no hand can hold, and not the first of them
 * @property {number[][]} ways  how it can be done: each the fingers for `keys`, 0 for one that has none or is let go
 * @property {number[]} [was]  by way, if the line turns back here: the finger that struck the key before (see rememberFingers)
 *
 * How it follows what was struck before:
 * @property {number} gap  seconds from when that was let go
 * @property {number} bound  how closely: 1 joined, TIME.least with all the time there is
 * @property {number} haste  how much more a move costs than at the usual pace
 * @property {number} leave  what it costs to move the frame at all
 * @property {number} move  and for each semitone
 * @property {boolean} isJoined  whether it goes on with a line, from one key to one key
 * @property {number} step  if so, how many semitones outwards from there
 * @property {{ start: number, isUp: boolean, length: number, size: number } | null} run  the keys that go on in one direction up to
 *   here: which is the first, and how many there are over how many semitones, to the last of them
 *
 * What it costs. The frame can stand at `size` places from `low` up; `own`, `sum` and `rest` have a row of them for each way.
 * @property {number} low
 * @property {number} size
 * @property {number[]} first  by way: the first of these places from which its fingers reach their keys
 * @property {number[]} last  and the last
 * @property {Float64Array} own  in itself
 * @property {Float64Array} sum  with everything up to here, at least
 * @property {Float64Array} rest  everything after it, at least (see goBack)
 * @property {Float64Array} change  from each way of the strike before, a row for each, to each of these
 *
 * @typedef {{ x: number, isBlack: boolean, time: number, end: number, chord: number, note: number }} Key  `x`: its number, counted from
 *   the thumb outwards; `time` and `end`: when it is struck and let go; `chord` and `note`: where it stands in the music
 */

/** What the hand does one after the other. */
function strikesOf(chords, side) {
  const strikes = [];
  const add = (struck, time, isRolled, ways) => strikes.push({ struck, keys: struck, time, isRolled, ways });
  chords.forEach((notes, chord) => {
    if (notes.length === 0) return;
    const keys = notes.map(({ midi, time, seconds }, note) => (
      { x: side * midi, isBlack: isBlackKey(midi), time, end: time + seconds, chord, note }
    ));
    const outwards = side < 0 ? [...keys].reverse() : keys;
    const ways = choicesFor(outwards);
    if (ways.length > 0) {
      add(outwards, Math.min(...keys.map(({ time }) => time)), false, ways);
      return;
    }
    // From the lowest up, as everybody does it: a recording has them a few milliseconds apart in any order.
    keys.forEach((key, k) => add([key], key.time, k > 0, CHOICES[1]));
  });
  holdKeys(strikes);
  return strikes;
}

// A key that is still down when the time to the next strike is half over is held: its finger is taken, and the others stay in reach of
// it. (Keys that only overlap a little are joined, and that is all.) What is out of reach the hand lets go, and it may let go of all the
// others as well: the ways without a finger for them.
function holdKeys(strikes) {
  let held = [];
  strikes.forEach((strike, i) => {
    const { struck, time, ways } = strike;
    if (held.length > 0) {
      const half = (time + (strikes[i + 1]?.time ?? Math.max(...struck.map(({ end }) => end)))) / 2;
      const away = ({ x }) => Math.max(...struck.map((key) => Math.abs(key.x - x)));
      held = held.filter((key) => key.end > half && away(key) <= HAND && !struck.some(({ x }) => x === key.x));
      held = held.sort((a, b) => away(a) - away(b)).slice(0, Math.max(0, 5 - struck.length));
    }
    if (held.length > 0) {
      strike.keys = [...struck, ...held].sort((a, b) => a.x - b.x);
      const without = ways.map((fingers) => strike.keys.map((key) => fingers[struck.indexOf(key)] ?? 0));
      strike.ways = [...choicesFor(strike.keys), ...without];
    }
    strike.isStruck = strike.keys.map((key) => struck.includes(key));
    // The keys of a chord that is taken one by one are not held: it would be playable at once.
    const isOneOfMany = strike.isRolled || strikes[i + 1]?.isRolled;
    held = isOneOfMany ? [] : [...held, ...struck];
  });
}

/** Every choice of fingers with which a hand can hold these keys: none when it cannot. */
function choicesFor(keys) {
  const { length } = keys;
  if (length === 1) return CHOICES[1];
  if (keys[length - 1].x - keys[0].x > HAND) return [];
  if (length <= 5) return CHOICES[length].filter((fingers) => isInReach(keys, fingers));
  // More keys than fingers: as many as it can hold with the outer ones, and the thumb on two white ones next to each other if it helps.
  const [first, second, ...others] = keys;
  const choices = someOf(keys, 5);
  if (second.x - first.x <= 2 && !first.isBlack && !second.isBlack) {
    for (const fingers of someOf(others, 4)) choices.push([1, 1, ...fingers.map((finger) => finger && finger + 1)]);
  }
  const strain = new Map(choices.map((fingers) => [fingers, strainOf(keys, fingers)]));
  return choices.filter((fingers) => isInReach(keys, fingers)).sort((a, b) => strain.get(a) - strain.get(b)).slice(0, MOST_WAYS);
}

/** Every way to put the fingers 1 to `count` on that many of more keys, the outer ones among them: 0 for the rest. */
function someOf(keys, count) {
  if (keys.length <= count) return [keys.map((_, k) => k + 1)];
  const choices = [];
  const choose = (k, finger, fingers) => {
    if (k === keys.length - 1) {
      if (finger === count) choices.push([...fingers, finger]);
      return;
    }
    if (finger < count) choose(k + 1, finger + 1, [...fingers, finger]);
    if (k > 0 && keys.length - k > count - finger + 1) choose(k + 1, finger, [...fingers, 0]);
  };
  choose(0, 1, []);
  return choices;
}

function isInReach(keys, fingers) {
  for (let upper = 1; upper < keys.length; upper++) {
    for (let lower = 0; lower < upper; lower++) {
      const span = SPAN[fingers[lower] * 6 + fingers[upper]]; // none for a key without a finger, or two under the thumb
      const apart = keys[upper].x - keys[lower].x;
      if (span && (apart < span.least || apart > span.most)) return false;
    }
  }
  return true;
}

/** What the spans between the fingers of a chord cost, or between those that strike and those that hold a key meanwhile. */
function strainOf(keys, fingers, isStruck = keys.map(() => true)) {
  let cost = 0;
  for (let upper = 0; upper < keys.length; upper++) {
    if (upper > 0 && fingers[upper] === 1) cost += COST.shared;
    for (let lower = 0; lower < upper; lower++) {
      const span = SPAN[fingers[lower] * 6 + fingers[upper]];
      if (!span) continue;
      const apart = keys[upper].x - keys[lower].x;
      // Around a finger that rests on its key the others open further than for a chord.
      const [close, wide] = isStruck[lower] && isStruck[upper] ? [span.close, span.relaxed] : [span.least, span.comfortable];
      cost += COST.chord * (fingers[lower] === 1 ? 1 : 2) * Math.max(0, apart - wide, close - apart) ** 2;
    }
  }
  return cost;
}

/** Works out what each way costs, and each change from one to the next. */
function weigh(strikes) {
  strikes.forEach((strike, i) => Object.assign(strike, afterwards(strike, strikes[i - 1])));
  findRuns(strikes);
  rememberFingers(strikes);
  for (const strike of strikes) {
    const { struck, run } = strike;
    const low = struck[struck.length - 1].x - OUTMOST;
    const leave = run?.size >= OCTAVE ? 0 : COST.leave; // where the line goes on through octaves the hand has to go along
    Object.assign(strike, { leave, low, size: struck[0].x - INMOST - low + 1, first: [], last: [] });
  }
  addTables(strikes, ['own', 'sum'], ({ ways, size }) => ways.length * size);
  addTables(strikes, ['change'], ({ ways }, before) => (before ? before.ways.length * ways.length : 0));
  strikes.forEach((strike, i) => {
    weighWays(strikes, i);
    if (i > 0) weighChanges(strikes[i - 1], strike);
  });
}

/** Gives each strike its part of one long table by each of these names: thousands of small ones are much slower to come by. */
function addTables(strikes, names, lengthOf) {
  const lengths = strikes.map((strike, i) => lengthOf(strike, strikes[i - 1]));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  for (const name of names) {
    const table = new Float64Array(total);
    let start = 0;
    strikes.forEach((strike, i) => {
      strike[name] = table.subarray(start, start + lengths[i]);
      start += lengths[i];
    });
  }
}

/** How a strike follows the one before it, if there is one. */
function afterwards(strike, before) {
  if (!before) return { gap: Infinity, bound: 0, haste: TIME.slow, move: 0, isJoined: false };
  const { struck, keys, time, isRolled } = strike;
  let letGo = -Infinity;
  for (const key of before.struck) if (!keys.includes(key)) letGo = Math.max(letGo, key.end);
  const gap = isRolled || letGo === -Infinity ? 0 : time - letGo;
  const bound = boundAfter(gap);
  const pause = isRolled ? TIME.unbroken : Math.max(time - before.time, 0.01);
  const haste = within(Math.sqrt(TIME.usual / pause), TIME.slow, TIME.quick);
  const isRepeated = struck.length === before.struck.length && struck.every(({ x }, k) => x === before.struck[k].x);
  const move = COST.move * haste * bound * (isRepeated ? TIME.repeated : 1);
  // A line is one however slowly it is played: only a long way after a rest ends it.
  const isNear = Math.abs(struck[0].x - before.struck[0].x) <= ELSEWHERE;
  const isJoined = struck.length === 1 && before.struck.length === 1 && (gap < TIME.free || isNear);
  return { gap, bound, haste, move, isJoined };
}

/** How closely a key follows one that was let go so many seconds before. */
const boundAfter = (gap) => 1 - (1 - TIME.least) * within((gap - TIME.legato) / (TIME.free - TIME.legato), 0, 1);

const within = (value, low, high) => Math.min(high, Math.max(low, value));

/** Finds the lines of single keys that go on in one direction. */
function findRuns(strikes) {
  let run = null;
  strikes.forEach((strike, i) => {
    const step = strike.isJoined ? strike.struck[0].x - strikes[i - 1].struck[0].x : 0;
    if (step === 0) run = null;
    else if (run?.isUp === step > 0) run.length++;
    else run = { start: i, isUp: step > 0, length: 2, size: 0 };
    if (run) run.size += Math.abs(step);
    Object.assign(strike, { step, run });
  });
}

/**
 * A hand in its position has a finger for each key. So where a line turns back to the last key but one, that one should have the finger
 * it had, and where it turns to the neighbour of that key, another. The strike between them remembers the finger: it has each of its ways
 * once for every one that can have struck the key before.
 */
function rememberFingers(strikes) {
  strikes.forEach((strike, i) => {
    const [before, after] = [strikes[i - 1], strikes[i + 1]];
    const isTurn = strike.isJoined && after?.isJoined && strike.step * after.step < 0;
    if (!isTurn || Math.abs(strike.step + after.step) > 2) return;
    const costs = costsInLine(before, strike);
    const to = strike.isStruck.indexOf(true);
    const stillHeld = strike.keys.indexOf(before.struck[0]);
    const [ways, was] = [[], []];
    for (const fingers of strike.ways) {
      for (const finger of fingersBefore(fingers, to, stillHeld)) {
        if (costs[finger * 6 + fingers[to]] >= NEVER) continue; // there is another way: what the hand holds it can let go
        ways.push(fingers);
        was.push(finger);
      }
    }
    Object.assign(strike, { ways, was });
  });
}

/** Which of them can have struck the key before, if these are the fingers now: the one that still holds it, or any that holds no other. */
function fingersBefore(fingers, struck, stillHeld) {
  if (fingers[stillHeld] > 0) return [fingers[stillHeld]];
  return FINGERS.filter((finger) => fingers.every((other, k) => k === struck || other !== finger));
}

/** What each way of a strike costs in itself, at each place of the frame from which its fingers reach their keys. */
function weighWays(strikes, i) {
  const { keys, isStruck, ways, low, size, own, first, last } = strikes[i];
  // What a weak finger costs grows with the speed itself, what a move costs only with its root.
  const pace = Math.max(TIME.slow, strikes[i].haste ** 2, (strikes[i + 1]?.haste ?? 0) ** 2);
  const single = keyCosts(strikes, i);
  own.fill(Infinity);
  ways.forEach((fingers, w) => {
    let cost = keys.length > 1 ? strainOf(keys, fingers, isStruck) : 0;
    let [start, end] = [0, size - 1];
    fingers.forEach((finger, k) => {
      if (finger > 0) {
        start = Math.max(start, keys[k].x - low - FARTHEST[finger]);
        end = Math.min(end, keys[k].x - low - NEAREST[finger]);
      }
      if (!isStruck[k]) return;
      cost += finger === 0 ? COST.skipped : single[finger];
      if (finger === 4) cost += COST.fourth * pace;
      if (finger === 5) cost += COST.fifth * pace;
    });
    first.push(start);
    last.push(end);
    for (let p = start; p <= end; p++) {
      let sum = cost;
      for (let k = 0; k < fingers.length; k++) if (fingers[k] > 0) sum += AWAY[fingers[k]][keys[k].x - low - p - NEAREST[fingers[k]]];
      own[w * size + p] = sum;
    }
  });
}

const NOTHING = [0, 0, 0, 0, 0, 0];

/** What each finger costs on a key that is struck alone, for the black keys: on one, or on a white one between two. */
function keyCosts(strikes, i) {
  const { struck: [key, another], run, step, isJoined } = strikes[i];
  if (another) return NOTHING;
  const after = strikes[i + 1]?.isJoined ? strikes[i + 1] : null;
  if (!key.isBlack) {
    const isChromatic = isJoined && Math.abs(step) === 1 && step === after?.step;
    const isBetween = isChromatic && strikes[i - 1].struck[0].isBlack && after.struck[0].isBlack;
    return isBetween ? [0, 0, COST.between, COST.between, COST.between, COST.between] : NOTHING;
  }
  const near = []; // how far away the white ones are among the two before and the two after
  for (let before = i; before > i - 2 && strikes[before].isJoined; before--) near.push(strikes[before - 1].struck[0]);
  for (let next = i + 1; next <= i + 2 && strikes[next]?.isJoined; next++) near.push(strikes[next].struck[0]);
  const white = near.filter(({ isBlack }) => !isBlack);
  if (white.length === 0) return NOTHING;
  if (Math.max(run?.length ?? 0, after?.run?.length ?? 0) >= RUN) return [0, COST.blackInRun, 0, 0, 0, COST.blackInRun];
  return white.some(({ x }) => Math.abs(x - key.x) <= 2) ? [0, COST.blackThumb, 0, 0, 0, 0] : NOTHING;
}

/** What it costs to go from each way of one strike to each of the next: a row for each of the first. Infinity: it does not follow. */
function weighChanges(before, strike) {
  const { ways, was, change } = strike;
  const isLine = before.struck.length === 1 && strike.struck.length === 1;
  const costOf = isLine ? changeInLine(before, strike) : changeOfChord(before, strike);
  const from = before.isStruck.indexOf(true);
  let n = 0;
  for (const fingers of before.ways) {
    for (let w = 0; w < ways.length; w++) change[n++] = was && was[w] !== fingers[from] ? Infinity : costOf(fingers, ways[w]);
  }
  if (strike.keys.length > strike.struck.length) addForHeld(before, strike);
  if (before.keys.length > before.struck.length) addForVoices(before, strike);
  if (before.was) addForReturn(before, strike);
}

/** A key that is held keeps its finger, or it is let go: a hand that goes away from one may as well leave all of them. */
function addForHeld(before, { ways, keys, isStruck, change }) {
  const held = keys.flatMap((key, k) => (isStruck[k] ? [] : [{ b: before.keys.indexOf(key), k }]));
  const costOf = (fingers, next) => {
    let cost = 0;
    for (const { b, k } of held) {
      if (fingers[b] === next[k]) continue;
      if (next[k] > 0) return NEVER;
      cost = LET_GO;
    }
    return cost;
  };
  let n = 0;
  for (const fingers of before.ways) for (const next of ways) change[n++] += costOf(fingers, next);
}

/**
 * A tune over other keys, or a bass under them: a key was held up to now while they were struck, and goes on to one that is struck as it
 * is let go. What lies between holds the hand where it is, so the finger that comes from there has a hop to do, near or far.
 */
function addForVoices(before, { ways, keys, isStruck, time, change }) {
  before.keys.forEach((key, b) => {
    if (before.isStruck[b] || keys.includes(key)) return;
    const hopCost = COST.hop * boundAfter(time - key.end);
    const steps = keys.map(({ x }, k) => (isStruck[k] ? x - key.x : 0));
    const hasHop = (one, next) => next.some((two, k) => two > 0 && steps[k] !== 0 && isHop(one, two, steps[k], true));
    let n = 0;
    for (const fingers of before.ways) {
      for (const next of ways) {
        if (fingers[b] > 0 && hasHop(fingers[b], next)) change[n] += hopCost;
        n++;
      }
    }
  });
}

/**
 * Whether it takes a hop to go with one finger after another to a key so many semitones outwards: with the same one, or with one across
 * the other, but where the thumb is free to pass.
 */
function isHop(one, two, step, isThumbFree) {
  if (one === two) return true;
  return (two - one) * step < 0 && !(isThumbFree && Math.min(one, two) === 1);
}

/** Where a line turns back: the finger of the last key but one, on that key or its neighbour (see rememberFingers). */
function addForReturn(before, { ways, isStruck, step, bound, change }) {
  const to = isStruck.indexOf(true);
  const back = COST.back * Math.min(bound, before.bound);
  const isSameKey = step === -before.step;
  let n = 0;
  for (const finger of before.was) {
    for (const fingers of ways) {
      if ((fingers[to] === finger) !== isSameKey) change[n] += back;
      n++;
    }
  }
}

/** From one key to the next: a function of the ways before and after. */
function changeInLine(before, strike) {
  const costs = costsInLine(before, strike);
  const from = before.isStruck.indexOf(true);
  const to = strike.isStruck.indexOf(true);
  return (fingers, next) => costs[fingers[from] * 6 + next[to]];
}

/** What it costs by the fingers on the two keys: at `one * 6 + two`. */
function costsInLine({ struck: [from] }, { struck: [to], gap, bound, haste, run }) {
  const step = to.x - from.x;
  const apart = Math.abs(step);
  const isLeap = apart > HAND;
  // Time makes a jump free, but to a key close by there is none: there the next finger is at hand, however long the rest.
  const same = gap <= TIME.unbroken ? NEVER : isLeap ? 0 : COST.hop * Math.max(bound, 1 - apart / ELSEWHERE);
  const crossed = gap <= TIME.unbroken ? NEVER : COST.hop * bound;
  const isInHand = run?.size < OCTAVE;
  const again = COST.again * Math.max(0, haste - 1);
  const costOf = (one, two) => {
    if (step === 0) {
      const isInTurn = two < one || (one === 1 && two > 1); // the next one inwards, and from the thumb out again
      return (one === two ? 0 : COST.swap) + (isInTurn ? 0 : again);
    }
    if (one === two) return same;
    if (isLeap) return 0;
    const [inner, outer] = step > 0 ? [one, two] : [two, one]; // on the key nearer to the thumb's side, and on the other
    if (inner < outer) {
      const { least, most, relaxed, comfortable } = SPAN[inner * 6 + outer];
      const stretch = COST.stretch * Math.max(0, apart - comfortable);
      if (apart < least || apart > most) return bound * (COST.torn + stretch);
      return bound * Math.max(stretch, isInHand && apart > relaxed ? COST.spread : 0);
    }
    if (outer !== 1 || inner === 5) return crossed;
    const [onFinger, onThumb] = one === 1 ? [to, from] : [from, to];
    const isRoomy = onFinger.isBlack && !onThumb.isBlack;
    return bound * haste * (COST.pass + COST.passFar * Math.max(0, apart - PASS[inner]) + (isRoomy ? 0 : COST.passLevel));
  };
  const costs = new Array(36).fill(0);
  for (const one of FINGERS) for (const two of FINGERS) costs[one * 6 + two] = costOf(one, two);
  return costs;
}

/** The same where one of the two is a chord. */
function changeOfChord(before, strike) {
  const isWithKey = before.struck.length === 1 || strike.struck.length === 1;
  // Whether there are fingers with which none has to hop. From an octave the arm carries the hand, whatever its fingers do.
  const isSmooth = isWithKey ? widthOf(before) < OCTAVE : isThird(before) && isThird(strike);
  const isOuterFree = areTwoVoices(before, strike);
  const both = [...before.struck, ...strike.struck].map(({ x }) => x);
  const isLeap = Math.max(...both) - Math.min(...both) > HAND;
  // For each key of the first and each of the second: how far it is from one to the other, and what it costs to hop there.
  const pairs = [];
  before.keys.forEach((from, b) => {
    strike.keys.forEach((to, s) => {
      if (!before.isStruck[b] || !strike.isStruck[s]) return;
      const step = to.x - from.x;
      const isOuter = b === before.keys.length - 1 && s === strike.keys.length - 1;
      const isVoice = !isLeap && (isSmooth || (isOuterFree && isOuter));
      const hopCost = isVoice ? COST.hop * strike.bound * Math.max(0, 1 - Math.abs(step) / ELSEWHERE) : 0;
      if (hopCost > 0 || step === 0) pairs.push({ b, s, step, hopCost });
    });
  });
  const isChordFirst = before.struck.length > 1;
  return (fingers, next) => {
    let cost = 0;
    for (let n = 0; n < pairs.length; n++) {
      const { b, s, step, hopCost } = pairs[n];
      const one = fingers[b];
      const two = next[s];
      if (one === 0 || two === 0) continue;
      // The thumb of a chord lies at its edge: what goes past it to a single key is a hand that moves.
      const isThumbFree = !isWithKey || (isChordFirst ? one : two) !== 1;
      if (step === 0) cost += one === two ? 0 : COST.swap / 2;
      else if (isHop(one, two, step, isThumbFree)) cost += hopCost;
    }
    return cost;
  };
}

const widthOf = ({ struck }) => struck[struck.length - 1].x - struck[0].x;

/** Whether two keys are struck, close enough together for other fingers to take the next two. */
const isThird = (strike) => strike.struck.length === 2 && widthOf(strike) <= 5;

/** Whether two keys follow two others so that the outer ones are a voice of their own: the inner ones stay, or go the other way. */
function areTwoVoices(before, strike) {
  if (before.struck.length !== 2 || strike.struck.length !== 2) return false;
  const [inner, outer] = strike.struck.map(({ x }, k) => Math.sign(x - before.struck[k].x));
  return inner !== outer;
}

/** Works out the least that everything costs up to each way of each strike, at each place of the frame. */
function goForward(strikes) {
  const moved = new Float64Array(PLACES);
  strikes[0].sum.set(strikes[0].own);
  for (let i = 1; i < strikes.length; i++) {
    const [before, strike] = [strikes[i - 1], strikes[i]];
    const { ways, own, sum, change } = strike;
    sum.fill(Infinity);
    for (let from = 0; from < before.ways.length; from++) {
      moveFrame(before.sum, before, from, strike, strike, moved);
      for (let to = 0; to < ways.length; to++) takeLess(sum, strike, to, moved, change[from * ways.length + to]);
    }
    for (let n = 0; n < sum.length; n++) sum[n] += own[n];
  }
}

/** Works out the least that everything costs after each way of each strike, at each place of the frame. */
function goBack(strikes) {
  addTables(strikes, ['rest'], ({ own }) => own.length);
  const costs = new Float64Array(strikes.reduce((most, { own }) => Math.max(most, own.length), 0));
  const moved = new Float64Array(PLACES);
  for (let i = strikes.length - 2; i >= 0; i--) {
    const [strike, after] = [strikes[i], strikes[i + 1]];
    const { ways, own, rest, change } = after;
    for (let n = 0; n < own.length; n++) costs[n] = own[n] + rest[n];
    strike.rest.fill(Infinity);
    for (let to = 0; to < ways.length; to++) {
      moveFrame(costs, after, to, strike, after, moved);
      for (let from = 0; from < strike.ways.length; from++) takeLess(strike.rest, strike, from, moved, change[from * ways.length + to]);
    }
  }
}

/** Takes what is in `moved`, each with so much more, where that is less than what stands in the row of one way in `costs`. */
function takeLess(costs, { size, first, last }, way, moved, more) {
  if (more === Infinity) return;
  const row = way * size;
  const end = last[way];
  for (let p = first[way]; p <= end; p++) {
    const cost = moved[p] + more;
    if (cost < costs[row + p]) costs[row + p] = cost;
  }
}

/**
 * What it costs at each place of a strike, coming with the frame from wherever it is cheapest in one way of the strike `from`: written
 * into `moved`. It goes over the places twice, once for each direction the frame can come from.
 */
function moveFrame(costs, from, way, { low, size }, { leave, move }, moved) {
  const row = way * from.size + low - from.low; // so that costs[row + p] is what it costs at the place p of the other strike
  const first = from.low + from.first[way] - low;
  const last = from.low + from.last[way] - low;
  let least = Infinity;
  for (let p = Math.min(first, 0); p < size; p++) {
    least += move;
    if (p >= first && p <= last && costs[row + p] < least) least = costs[row + p];
    if (p >= 0) moved[p] = least;
  }
  least = Infinity;
  for (let p = Math.max(last, size - 1); p >= 0; p--) {
    least += move;
    if (p >= first && p <= last && costs[row + p] < least) least = costs[row + p];
    if (p < size && least < moved[p]) moved[p] = least;
  }
  for (let p = 0; p < size; p++) moved[p] += leave;
  const end = Math.min(last, size - 1);
  for (let p = Math.max(first, 0); p <= end; p++) if (costs[row + p] < moved[p]) moved[p] = costs[row + p]; // where it stays
}

/** The cheapest way through: which of its ways each strike takes. Of two that cost the same, always the first. */
function wayThrough(strikes) {
  const through = new Array(strikes.length);
  let after = null;
  let to = 0;
  let place = 0;
  for (let i = strikes.length - 1; i >= 0; i--) {
    const { ways, low, size, first, last, sum } = strikes[i];
    let least = Infinity;
    let best = 0;
    for (let way = 0; way < ways.length; way++) {
      const change = after ? after.change[way * after.ways.length + to] : 0;
      for (let p = first[way]; p <= last[way]; p++) {
        const away = Math.abs(low + p - place);
        const cost = sum[way * size + p] + change + (after && away > 0 ? after.leave + after.move * away : 0);
        if (cost < least - ROUNDING) {
          least = cost;
          best = way * size + p;
        }
      }
    }
    to = Math.floor(best / size);
    place = low + best % size;
    through[i] = to;
    after = strikes[i];
  }
  return through;
}

/**
 * What comes again has the same fingers: a figure in the music, the same figure on other keys, and a run through octaves in each of them.
 * Where the cheapest way has now these and now those, one of them is chosen, and any other costs more from here on; not so much that the
 * hand would be torn from its position for it.
 * @returns {boolean} whether anything costs more now
 */
function keepFigures(strikes) {
  const through = wayThrough(strikes);
  const taken = strikes.map(({ ways, isStruck }, i) => asNumber(ways[through[i]], isStruck));
  // Where one key is struck again and again, its fingers change if they have to.
  const isAgain = (i) => [strikes[i], strikes[i + 1]].every(({ isJoined, step }) => isJoined && step === 0);
  const isUneven = (places) => !isAgain(places[0]) && places.some((i) => taken[i] !== taken[places[0]]);
  const figures = placesAlike(figuresOf(strikes)).filter(isUneven);
  const shapes = placesAlike(shapesOf(strikes)).filter(isUneven);
  const octaves = [...placesAlike(strikes.map(wayFrom)), ...placesAlike(strikes.map(wayOn))];
  if (octaves.length > 0) {
    // Here a bare majority would not do: each octave has a hand's worth of keys, and at either end of the run some of them are missing.
    // What the whole song costs is asked before anything is made dearer.
    goBack(strikes);
    for (const places of octaves) {
      makeOthersDearer(strikes, places, cheapestOf(places.map((i) => taken[i]), places.map((i) => strikes[i])), COST.octave);
    }
  }
  for (const places of figures) makeOthersDearer(strikes, places, mostOf(places.map((i) => taken[i])), COST.figure);
  for (const places of shapes) makeOthersDearer(strikes, places, mostOf(places.map((i) => taken[i])), COST.shape);
  return figures.length + shapes.length + octaves.length > 0;
}

/** The places that have the same name, in lists of two or more. A place without one (null) is like no other. */
function placesAlike(names) {
  const alike = new Map();
  names.forEach((name, i) => {
    if (name === null) return;
    if (!alike.has(name)) alike.set(name, []);
    alike.get(name).push(i);
  });
  return [...alike.values()].filter((places) => places.length > 1);
}

/** Names for the figures of the music: for each strike what is struck there and in the three before and after it. */
function figuresOf(strikes) {
  const keys = strikes.map(({ struck }) => struck.map(({ x }) => x).join('+'));
  return keys.map((_, i) => (i < 3 || i + 3 >= keys.length ? null : keys.slice(i - 3, i + 4).join(' ')));
}

/** Names for their shapes: for each strike the two before and after it, by the steps of a scale from one to the next, white and black. */
function shapesOf(strikes) {
  const stepsFrom = (one, two) => Math.sign(two.x - one.x) * Math.round(Math.abs(two.x - one.x) * 7 / 12);
  const looks = strikes.map(({ struck }) => struck.map((key) => `${stepsFrom(struck[0], key)}${key.isBlack ? 'b' : 'w'}`).join('+'));
  const steps = looks.map((look, i) => (i === 0 ? look : `${stepsFrom(strikes[i - 1].struck[0], strikes[i].struck[0])}/${look}`));
  return looks.map((_, i) => (i < 2 || i + 2 >= looks.length ? null : `${looks[i - 2]} ${steps.slice(i - 1, i + 3).join(' ')}`));
}

/** In a run through octaves: which key it is in its octave, and the two steps to it. */
function wayFrom({ run, step, struck }, i, strikes) {
  if (!(run?.size >= OCTAVE) || run !== strikes[i - 1].run) return null;
  return [run.start, struck[0].x % OCTAVE, step, strikes[i - 1].step].join(' ');
}

/** The same with the two steps from there. */
function wayOn({ struck }, i, strikes) {
  const [next, further] = [strikes[i + 1], strikes[i + 2]];
  if (!(next?.run?.size >= OCTAVE) || next.run !== further?.run) return null;
  return [next.run.start, struck[0].x % OCTAVE, next.step, further.step].join(' ');
}

/** The fingers for the keys that are struck, as one number: 135. */
const asNumber = (fingers, isStruck) => fingers.reduce((number, finger, k) => (isStruck[k] ? number * 10 + finger : number), 0);

/** Of several choices of fingers the one that is there most often, the first of them if there are several. */
function mostOf(taken) {
  const counts = new Map();
  for (const fingers of taken) counts.set(fingers, (counts.get(fingers) ?? 0) + 1);
  const most = Math.max(...counts.values());
  return taken.find((fingers) => counts.get(fingers) === most);
}

/** Of several choices of fingers the one with which the whole song costs least, at all of these strikes together. */
function cheapestOf(taken, strikes) {
  const choices = [...new Set(taken)];
  const sums = choices.map((fingers) => strikes.reduce((sum, strike) => sum + extraCost(strike, fingers), 0));
  const least = Math.min(...sums);
  return choices.find((_, n) => sums[n] < least + ROUNDING);
}

/** How much more than need be the whole song costs with these fingers for a strike, up to a limit. */
function extraCost({ ways, isStruck, size, sum, rest }, fingers) {
  let [least, cost] = [Infinity, Infinity];
  ways.forEach((way, w) => {
    let own = Infinity;
    for (let n = w * size; n < (w + 1) * size; n++) own = Math.min(own, sum[n] + rest[n]);
    least = Math.min(least, own);
    if (asNumber(way, isStruck) === fingers) cost = Math.min(cost, own);
  });
  return Math.min(cost - least, OUT_OF_THE_QUESTION);
}

/** Has every other way than with these fingers cost so much more at these places. */
function makeOthersDearer(strikes, places, chosen, cost) {
  for (const i of places) {
    const { ways, isStruck, size, own } = strikes[i];
    ways.forEach((fingers, w) => {
      if (asNumber(fingers, isStruck) === chosen) return;
      for (let n = w * size; n < (w + 1) * size; n++) own[n] += cost;
    });
  }
}
