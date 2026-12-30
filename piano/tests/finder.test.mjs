// The finder of the note detector by itself: who has gone on without the page is found again, and nobody who practises is thrown
// forward. node --test piano/tests/finder.test.mjs
//
// There is no sound here. What a strike says of each of the 88 keys is drawn, the page is the app's own session, and a stand-in
// does what the detector does around its finder: it takes a strike for the step waited for when all the keys of that step were
// struck, and asks the finder about every other one. So a practice takes milliseconds, and each number of the finder has a case
// that it decides. How a real piano is heard these cases cannot say; the detector's own tests and its checks with sound do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChart } from '../chart.js';
import { createFinder } from '../engine.js';
import { createSession } from '../session.js';

function randomFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------------------------------------ a piece

const LOW = 21; // the lowest key of the piano: the finder counts keys from it
const SCALE = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84];
const STEP = 0.25; // seconds from step to step, as written: eight steps a bar

/**
 * A bar made up from its name: a tune of eight steps that walks about the scale, and two keys of the left hand under the first and
 * the fifth of them. The same name is the same bar. A name that ends in a quote is the bar without its left hand, 'scale' runs up
 * the scale for the right hand alone, and 'vamp' is one chord of both hands on every other step.
 */
function barOf(name) {
  if (name === 'scale') return SCALE.slice(0, 8).map((key) => ({ right: [key], left: [] }));
  if (name === 'vamp') return Array.from({ length: 8 }, (_, i) => (i % 2 ? null : { right: [64, 67], left: [48] }));
  const alone = name.endsWith('\'');
  const random = randomFrom([...(alone ? name.slice(0, -1) : name)].reduce((sum, letter) => sum * 31 + letter.charCodeAt(0), 7));
  let at = 3 + Math.floor(random() * 8);
  const tune = Array.from({ length: 8 }, () => {
    const leap = [-3, -2, -1, 1, 2, 3][Math.floor(random() * 6)];
    at = at + leap < 0 || at + leap >= SCALE.length ? at - leap : at + leap;
    return SCALE[at];
  });
  const bass = [36, 38, 41, 43, 45][Math.floor(random() * 5)];
  return tune.map((key, i) => ({ right: [key], left: alone || i % 4 ? [] : [bass + (i ? 7 : 0), bass + (i ? 16 : 12)] }));
}

/**
 * The piece of these steps, { right, left, time }: its `chart`, for both hands or for one of them, what each hand strikes at each
 * step, and where a bar begins.
 */
function pieceFrom(steps, step = STEP, hands = 'both') {
  const note = (hand, time) => (midi) => ({ midi, hand, tick: Math.round(960 * time), dur: 200 });
  const notes = steps.flatMap(({ right, left, time }) => [...left.map(note('L', time)), ...right.map(note('R', time))]);
  const chart = buildChart({ ppq: 480, notes }, { hands });
  assert.deepEqual(chart.steps.map((step) => step.time), steps.map((step) => step.time), 'a step of the chart for each one made up');
  return { chart, steps, first: (bar) => steps.findIndex(({ time }) => time >= 8 * bar * step) };
}
const pieceOf = (names) => pieceFrom(names.flatMap((name, bar) => (
  barOf(name).flatMap((step, i) => (step ? [{ ...step, time: (8 * bar + i) * STEP }] : [])))));
// A piece in which nothing comes again: three keys at every step, and no two steps within reach of each other share more than one
// of them (29, 31 and 23 have no common multiple below 667 steps). Unless `same` says so: [bar, the bar that it is once more].
function freshPiece(bars, { step = STEP, same = [] } = {}) {
  const keys = (n) => ({ left: [21 + ((5 * n) % 29)], right: [50 + ((7 * n) % 31), 81 + ((3 * n) % 23)] });
  const from = new Map(same);
  return pieceFrom(Array.from({ length: 8 * bars }, (_, n) => {
    const bar = Math.floor(n / 8);
    return { ...keys(from.has(bar) ? 8 * from.get(bar) + (n % 8) : n), time: n * step };
  }), step);
}

// ------------------------------------------------------------------------------------------------ what is struck, and heard

/**
 * Somebody plays the steps `from` up to `to`, the first of them at `start` s: strikes as { t, keys }. `pace`: of the written tempo.
 * `hand`: 'right' or 'left' alone. `up`: so many keys higher than written.
 */
function playing(piece, from, to, { start = 0, pace = 1, hand = 'both', up = 0 } = {}) {
  const origin = piece.steps[from].time;
  return piece.steps.slice(from, to).flatMap(({ right, left, time }) => {
    const keys = [...(hand === 'right' ? [] : left), ...(hand === 'left' ? [] : right)].map((key) => key + up);
    return keys.length ? [{ t: start + (time - origin) / pace, keys }] : [];
  });
}
// One thing played after the other: each begins `rest` s after the last strike of the one before, or as far as its first gap goes.
function oneAfterTheOther(parts, rest = STEP) {
  const all = [];
  for (const part of parts) {
    const from = all.length ? all[all.length - 1].t + rest : 0;
    all.push(...part.map(({ t, keys }) => ({ t: from + t - part[0].t, keys })));
  }
  return all;
}
const endOf = (strikes) => strikes[strikes.length - 1].t;

/**
 * What the detector says of the 88 keys at a strike, in log-odds: for a key that was struck, mildly for the keys an octave and a
 * twelfth above it (its strongest partials), against all others; each a little off, as it is with sound.
 */
function heard(keys, random) {
  const odds = new Float64Array(88);
  for (let k = 0; k < 88; k++) {
    const midi = k + LOW;
    const middle = keys.includes(midi) ? 4.5 : keys.includes(midi - 12) || keys.includes(midi - 19) ? -3.5 : -7;
    odds[k] = middle + random() - 0.5;
  }
  return odds;
}

// ------------------------------------------------------------------------------------------------ the page

// A target as the detector hands it to its finder (60-engine.js, `tidy`).
function tidy(target) {
  if (!target || typeof target !== 'object' || !Array.isArray(target.notes) || !target.notes.length) return null;
  const [keys, held, also] = [target.notes, target.held, target.also].map((list) => list.map((midi) => midi - LOW));
  return { id: target.id, keys, held, also, asks: `${keys}|${held}|${also}` };
}

/**
 * The page with the finder behind it. `from`: the step it waits at; `loop`: the stretch it is set to; `told(target)`: what of a
 * target the finder is given (all of it, unless a case is about what a list is good for); `anyOctave`: the option of that name,
 * or what says how it stands.
 * `strike` takes one strike; `jumps` are the places the finder has taken the page to: { t, from, to }.
 */
function pageOf(piece, { from = 0, loop = null, told = (target) => target, anyOctave = false, seed = 1 } = {}) {
  const session = createSession(piece.chart, { mode: 'wait', startStep: from, ...(loop && { loop }) });
  const named = typeof anyOctave === 'function' ? anyOctave : () => anyOctave;
  const finder = createFinder(named);
  const struck = (key, keys) => (named() ? keys.some((other) => (other - key) % 12 === 0) : keys.includes(key));
  const random = randomFrom(seed);
  const jumps = [];
  let target = null;
  const tell = () => {
    const next = session.target();
    if (!next) {
      target = null;
      finder.forget();
      return;
    }
    // (As the detector does: what was struck tells nothing once the page has been taken elsewhere.)
    if (target && next.id !== target.id && !target.then.some((step) => step.id === next.id)) finder.forget();
    target = next;
    const { past, far, old } = told(next);
    finder.place(past, [next, ...next.then], far, tidy, old);
  };
  const match = (id, t, skipped = []) => {
    session.handle({ type: 'match', id, time: t, onsetTime: t, confidence: 0.9, ...(skipped.length && { skipped }) }, t);
    tell();
  };
  session.start(0);
  tell();
  return {
    session,
    finder,
    jumps,
    get step() {
      return session.state.position;
    },
    get target() {
      return target;
    },
    /** The player puts the page at a step. */
    seek(step, t) {
      session.seek(step, t);
      tell();
    },
    strike({ t, keys }) {
      if (!target) return;
      if (target.notes.every((key) => struck(key, keys))) {
        finder.hear(t, target.notes.map((key) => key - LOW), null, target.id);
        match(target.id, t);
        return;
      }
      finder.hear(t, heard(keys, random), { t });
      const found = finder.find(target.id);
      if (!found) return;
      const { at } = found.way[0];
      const to = found.line[at];
      jumps.push({ t, from: target.id, to: to.id });
      finder.hear(t, to.keys, null, to.id);
      match(to.id, t, found.line.slice(0, at).map(({ id }) => id));
    },
    play(strikes) {
      for (const strike of strikes) this.strike(strike);
      return this;
    },
  };
}
const places = (page) => page.jumps.map(({ from, to }) => `${from} to ${to}`);

// ------------------------------------------------------------------------------------------------ found again

// Forty bars in which nothing comes again; the page waits early in the first, and somebody plays from the sixth on.
const FRESH = freshPiece(40);
// How the page went after `strikes`: the jumps of the finder, and the strike at which each was made.
function follow(page, strikes) {
  const at = [];
  strikes.forEach((strike, i) => {
    const before = page.jumps.length;
    page.strike(strike);
    if (page.jumps.length > before) at.push(i + 1);
  });
  return { at, places: places(page) };
}

test('a player who has gone on is found at the sixth strike that follows in time, and not before', () => {
  for (const pace of [1, 0.7, 1.35]) {
    const page = pageOf(FRESH, { from: 2 });
    const strikes = playing(FRESH, 40, 60, { pace });
    page.play(strikes.slice(0, 5));
    assert.deepEqual(places(page), [], `five strikes are too few (pace ${pace})`);
    page.strike(strikes[5]);
    assert.deepEqual(places(page), ['2 to 45'], `at the sixth, at the step it was (pace ${pace})`);
    page.play(strikes.slice(6));
    assert.deepEqual([places(page).length, page.step], [1, 60], 'and from there on the page goes along step by step');
  }
});

test('at less than half the written tempo, or at two and a half times, nothing is in time: nobody is found', () => {
  // (Half a second from step to step: between strikes that follow fast, the quarter of a second above, a strike may be as early
  // as any pace would have it.)
  const slow = freshPiece(40, { step: 0.5 });
  for (const pace of [0.4, 2.5]) {
    const page = pageOf(slow, { from: 2 });
    assert.deepEqual(follow(page, playing(slow, 40, 60, { pace })).places, [], `pace ${pace}`);
  }
  for (const pace of [0.6, 1.45]) {
    assert.deepEqual(follow(pageOf(slow, { from: 2 }), playing(slow, 40, 60, { pace })), { at: [6], places: ['2 to 45'] }, `pace ${pace}`);
  }
});

test('a player who slows down with every step, or hurries, is found: the pace may sway', () => {
  const slow = freshPiece(40, { step: 0.5 });
  // (from `pace` on each step takes `more` times as long as the one before)
  const swaying = (pace, more) => {
    let [t, gap] = [0, 0.5 / pace];
    return playing(slow, 40, 52).map(({ keys }) => {
      const strike = { t, keys };
      [t, gap] = [t + gap, gap * more];
      return strike;
    });
  };
  for (const [pace, more] of [[1.3, 1.1], [0.65, 0.9]]) {
    assert.deepEqual(follow(pageOf(slow, { from: 2 }), swaying(pace, more)), { at: [6], places: ['2 to 45'] }, `${more} times`);
  }
});

test('strikes a little early and late in turn are in time, strikes far off are not', () => {
  const swung = (by) => playing(FRESH, 40, 64).map(({ t, keys }, i) => ({ t: t + (i % 2 ? by : -by), keys }));
  assert.deepEqual(follow(pageOf(FRESH, { from: 2 }), swung(0.025)), { at: [6], places: ['2 to 45'] }, '25 ms');
  assert.deepEqual(follow(pageOf(FRESH, { from: 2 }), swung(0.06)).places, [], '60 ms of a quarter of a second');
  // (Every other strike late by as much: that is another pace each time, which has its price, and so it takes one more.)
  const late = playing(FRESH, 40, 64).map(({ t, keys }, i) => ({ t: t + (i % 2 ? 0.06 : 0), keys }));
  assert.deepEqual(follow(pageOf(FRESH, { from: 2 }), late).at, [7]);
});

test('a player who leaves steps out is found all the same, but not one who plays one step in seven', () => {
  const first = (n) => {
    const { at, places: found } = follow(pageOf(FRESH, { from: 2 }), playing(FRESH, 40, 320).filter((_, i) => i % n === 0).slice(0, 24));
    return [at[0], found[0]];
  };
  assert.deepEqual(first(2), [6, '2 to 50'], 'every other step');
  assert.deepEqual(first(3), [6, '2 to 55'], 'one in three');
  assert.deepEqual(first(7), [undefined, undefined], 'one in seven: what the strikes say is used up by what is left out');
});

test('a strike too many between the steps, even two, does not hide a player; three in a row do', () => {
  // (keys that the piece has nowhere near, struck between two steps)
  const between = (n) => playing(FRESH, 40, 64).flatMap(({ t, keys }, i) => {
    const more = Array.from({ length: i % 2 ? n : 0 }, (_, k) => ({ t: t - (STEP * (n - k)) / (n + 1), keys: [104 + k, 107] }));
    return [...more, { t, keys }];
  });
  const first = (n) => follow(pageOf(FRESH, { from: 2 }), between(n)).places[0];
  assert.deepEqual([first(1), first(2), first(3)], ['2 to 45', '2 to 46', undefined], 'two each time cost a strike more');
});

test('one chord struck again and again fits many a place: nobody is found by it, however long', () => {
  const piece = pieceOf(['A', 'B', 'vamp', 'vamp', 'vamp', 'vamp', 'vamp', 'vamp', 'C', 'D']);
  const page = pageOf(piece, { from: 2 });
  assert.deepEqual(follow(page, playing(piece, piece.first(3), piece.first(7))).places, [], 'sixteen strikes in time, all alike');
});

// A piece in which nothing comes again but these bars: `bars` of them from bar 8 on have each step of the bars from `from` on twice.
function doubled(bars, from) {
  const { steps } = freshPiece(40);
  for (let i = 0; i < 8 * bars; i++) {
    const { left, right } = steps[8 * from + (i >> 1)];
    Object.assign(steps[64 + i], { left, right });
  }
  return pieceFrom(steps);
}

test('chords that come twice each: four different ones must have been struck', () => {
  assert.deepEqual(follow(pageOf(doubled(2, 30), { from: 2 }), playing(doubled(2, 30), 64, 80)), { at: [7], places: ['2 to 70'] });
});

test('chords that come twice each are not those of a bar in which they come once: to strike one again has its price', () => {
  // The page waits in bar 6, and somebody plays bars 8 and 9: bar 2, which lies before the page, with every step of it twice.
  const piece = doubled(2, 2);
  assert.deepEqual(follow(pageOf(piece, { from: 48 }), playing(piece, 64, 80)), { at: [11], places: ['48 to 74'] });
});

test('of two places that fit alike the nearer one is meant', () => {
  const twice = freshPiece(40, { same: [[20, 8], [21, 9], [22, 10]] });
  assert.deepEqual(follow(pageOf(twice, { from: 2 }), playing(twice, 64, 80)), { at: [6], places: ['2 to 69'] });
});

test('strikes that matched the step of the page are no witnesses for another place: a player there needs their own', () => {
  const piece = freshPiece(40, { same: [[8, 0]] });
  const page = pageOf(piece, { from: 0 });
  page.play(playing(piece, 0, 8));
  assert.equal(page.step, 8, 'the page has gone along through the first bar');
  // The player was in the ninth bar, which is the first once more, and goes on from there: in the beat of what matched, so ten.
  assert.deepEqual(follow(page, playing(piece, 72, 88, { start: 8 * STEP })), { at: [10], places: ['8 to 81'] });
});

test('strikes on the way that are also what the page waits for move it a step each, and do not hide the player', () => {
  const { steps } = freshPiece(40);
  for (const i of [0, 1]) Object.assign(steps[42 + i], { left: steps[2 + i].left, right: steps[2 + i].right });
  const piece = pieceFrom(steps);
  assert.deepEqual(follow(pageOf(piece, { from: 2 }), playing(piece, 40, 60)), { at: [6], places: ['4 to 45'] });
});

test('whoever comes in the beat of something else needs ten strikes ahead, of which one may be out of time, and the last six not', () => {
  const other = [{ t: 0, keys: [22, 58, 100] }, { t: STEP, keys: [31, 73, 90] }];
  const inTime = oneAfterTheOther([other, playing(FRESH, 40, 60)]);
  assert.deepEqual(follow(pageOf(FRESH, { from: 2 }), inTime), { at: [12], places: ['2 to 49'] }, 'two strikes of something else, and ten');
  // One step is held a step longer than written: what comes then is in the beat, but not in time.
  const held = (step) => oneAfterTheOther([oneAfterTheOther([other, playing(FRESH, 40, step)]), playing(FRESH, step, 60)], 2 * STEP);
  assert.deepEqual(follow(pageOf(FRESH, { from: 2 }), held(43)), { at: [12], places: ['2 to 49'] });
  assert.deepEqual(follow(pageOf(FRESH, { from: 2 }), held(45)), { at: [13], places: ['2 to 50'] });
  // One hand plays up to the page's step and past it, which the page does not follow, and leaps. What it struck up to there, five
  // strikes, is none of the ten.
  const leap = oneAfterTheOther([playing(FRESH, 44, 51, { hand: 'right' }), playing(FRESH, 54, 64, { hand: 'right' })]);
  assert.deepEqual(follow(pageOf(FRESH, { from: 48 }), leap), { at: [15], places: ['48 to 61'] });
  // What was struck at another place before shows nothing for this one.
  const elsewhere = oneAfterTheOther([other, playing(FRESH, 40, 45), playing(FRESH, 100, 120)]);
  assert.deepEqual(follow(pageOf(FRESH, { from: 2 }), elsewhere), { at: [17], places: ['2 to 109'] });
});

test('what was struck is forgotten when the page is taken elsewhere', () => {
  const page = pageOf(FRESH, { from: 2 });
  const strikes = playing(FRESH, 40, 60);
  page.play(strikes.slice(0, 5));
  page.seek(20, strikes[4].t + 0.1);
  assert.deepEqual(follow(page, strikes.slice(5)), { at: [6], places: ['20 to 50'] }, 'six strikes after that, not one');
});

test('what was struck more than twelve seconds ago counts no more when the page has moved', () => {
  // A step every two and a half seconds. The sixth strike happens to have the page's keys as well, so the page goes a step on, and
  // the strikes are laid anew against the steps around it, but not the first ones: with them it would take two strikes less.
  const slow = freshPiece(40, { step: 2.5 });
  const strikes = playing(slow, 6, 18);
  strikes[5] = { t: strikes[5].t, keys: [...strikes[5].keys, ...playing(slow, 2, 3)[0].keys] };
  assert.deepEqual(follow(pageOf(slow, { from: 2 }), strikes), { at: [10], places: ['3 to 15'] });
});

test('when a loop has come round, only what was struck since then counts', () => {
  const page = pageOf(FRESH, { from: 16, loop: { from: 16, to: 79 } });
  page.play(playing(FRESH, 16, 80));
  assert.equal(page.step, 16, 'at the first step again');
  // The last bar of the loop once more, in the beat: six strikes of their own, as anywhere.
  assert.deepEqual(follow(page, playing(FRESH, 72, 80, { start: 64 * STEP })), { at: [6], places: ['16 to 77'] });
});

test('nobody is looked for as long as fewer than four of the last eight strikes have matched nothing', () => {
  const random = randomFrom(9);
  const session = createSession(FRESH.chart, { mode: 'wait', startStep: 2 });
  session.start(0);
  const target = session.target();
  const finder = createFinder();
  let looks = 0;
  const looked = (step) => {
    looks++;
    return tidy(step);
  };
  finder.place(target.past, [target, ...target.then], target.far, looked, target.old);
  // Which strikes matched nothing, and with which of them the steps are looked at for the first time.
  const first = [...'xxx......xxxx'].findIndex((matched, i) => {
    if (matched === 'x') finder.hear(i * STEP, heard([104, 107], random), { t: i * STEP });
    else finder.hear(i * STEP, target.notes.map((key) => key - LOW), null, target.id);
    finder.find(2);
    return looks > 0;
  });
  assert.equal(first, 12, 'the fourth of the last eight, though the seventh of all');
});

test('a strike that is told twice counts once', () => {
  // (What matched nothing may turn out to have been a match after all, and is told again then: the later telling stands.)
  const random = randomFrom(3);
  const session = createSession(FRESH.chart, { mode: 'wait', startStep: 2 });
  session.start(0);
  const target = session.target();
  const finder = createFinder();
  finder.place(target.past, [target, ...target.then], target.far, tidy, target.old);
  const found = [];
  playing(FRESH, 40, 48).forEach(({ t, keys }, i) => {
    const odds = heard(keys, random);
    finder.hear(t, odds, { t });
    finder.hear(t, odds, { t });
    if (finder.find(2)) found.push(i + 1);
  });
  assert.equal(found[0], 6);
});

// ------------------------------------------------------------------------------------------------ the lists

// A step as the session hands it over.
const handed = (piece) => (index) => {
  const { left, right, time } = piece.steps[index];
  return { id: index, notes: [...left, ...right], held: [], also: [], time };
};

test('nobody is looked for farther than 128 steps behind the queue, whatever is handed over', () => {
  const random = randomFrom(7);
  // Where is somebody found first who plays from `from` on, when all the steps of the piece are handed over? (Counted from the page.)
  const foundAt = (from) => {
    const session = createSession(FRESH.chart, { mode: 'wait', startStep: 2 });
    session.start(0);
    const target = session.target();
    assert.equal(target.far.at(-1).id, 122, 'the session hands over thirty seconds of them');
    const finder = createFinder();
    finder.place(target.past, [target, ...target.then], Array.from({ length: 309 }, (_, i) => handed(FRESH)(11 + i)), tidy, target.old);
    let first = null;
    for (const { t, keys } of playing(FRESH, from, from + 12)) {
      finder.hear(t, heard(keys, random), { t });
      first ??= finder.find(2);
    }
    return first && first.way[0].at;
  };
  assert.deepEqual([foundAt(123), foundAt(140)], [126, null], 'steps 11 to 138 are looked at');
});

test('without steps before the page or behind its queue there is nobody to look for, and a list that is odd is no list', () => {
  const none = pageOf(FRESH, { from: 2, told: (target) => ({ ...target, past: [], far: [] }) });
  assert.equal(none.finder.ready(), false);
  assert.deepEqual(follow(none, playing(FRESH, 40, 56)).places, []);
  // A step without a time, or one that is no target: the steps are no line, nobody is looked for, and nothing is thrown.
  for (const odd of [{ id: 11, notes: [60], held: [], also: [] }, { id: 11, notes: [], held: [], also: [], time: 3 }, null, 'x']) {
    const page = pageOf(FRESH, { from: 2, told: (target) => ({ ...target, far: [odd, ...target.far.slice(1)] }) });
    assert.deepEqual(follow(page, playing(FRESH, 40, 56)).places, [], JSON.stringify(odd));
  }
  // The steps long gone by are one list of numbers. One that cannot be read counts for nothing: the finder works as without it.
  const far = pieceOf(['A', 'B', 'C']);
  assert.equal(pageOf(far, { from: 2 }).target.old, undefined, 'none to hand over near the top');
  const lists = [[1, 2, 3], [Number.NaN], 'abc', [0, 5, 60], [0, -1, 0, 0], [0, 1, 300, 0, 0], [0.5, 1.5, 60, 0, 0], { length: 4 },
    [0, 0, 0, 0]];
  for (const old of lists) {
    const page = pageOf(FRESH, { from: 2, told: (target) => ({ ...target, old }) });
    assert.deepEqual(follow(page, playing(FRESH, 40, 56)), { at: [6], places: ['2 to 45'] }, JSON.stringify(old));
  }
});

// ------------------------------------------------------------------------------------------------ gone back, within the queue

// The finder alone, placed where the session waits at `step`.
function finderAt(piece, step, anyOctave = () => false) {
  const session = createSession(piece.chart, { mode: 'wait', startStep: step });
  session.start(0);
  const target = session.target();
  const finder = createFinder(anyOctave);
  finder.place(target.past, [target, ...target.then], target.far, tidy, target.old);
  return finder;
}

test('whoever plays again what lies before the page is told from one who plays on, ten strikes of the trail at a call', () => {
  const random = randomFrom(5);
  const hear = (finder, strikes) => strikes.forEach(({ t, keys }) => finder.hear(t, heard(keys, random), { t }));
  const back = finderAt(FRESH, 60);
  hear(back, playing(FRESH, 30, 55));
  assert.deepEqual([back.goesOver(60), back.goesOver(60), back.goesOver(60)], [null, null, true], '25 strikes: three calls');
  hear(back, playing(FRESH, 55, 56, { start: 25 * STEP }));
  assert.equal(back.goesOver(60), true, 'one strike more: at once');
  const on = finderAt(FRESH, 60);
  hear(on, playing(FRESH, 61, 69));
  assert.equal(on.goesOver(60), false, 'the steps of the queue');
  // Who was a few steps on and goes back is believed after two strikes there; after three when they came back in the beat, for
  // people stop before that.
  const after = (rest) => [1, 2, 3, 4].findIndex((strikes) => {
    const finder = finderAt(FRESH, 60);
    hear(finder, oneAfterTheOther([playing(FRESH, 61, 66), playing(FRESH, 40, 40 + strikes)], rest));
    return finder.goesOver(60);
  }) + 1;
  assert.deepEqual([after(1), after(STEP)], [2, 3]);
  // The same for a player who has gone on: no call weighs more than ten strikes, the answer comes with a later one.
  const gone = finderAt(FRESH, 2);
  hear(gone, playing(FRESH, 90, 115));
  assert.deepEqual([gone.find(2), gone.find(2)], [null, null]);
  assert.deepEqual(gone.find(2).way.map(({ at }) => at).slice(0, 3), [112, 111, 110], 'steps counted from the page, newest first');
  assert.equal(gone.find(2), null, 'and nothing is said twice of the same strikes');
});

test('whoever is at the page goes over nothing again: neither the step it waits for lies before it, nor the one matched last', () => {
  const random = randomFrom(5);
  // Six steps in a row, and the last of them is ...
  const over = (last) => {
    const finder = finderAt(FRESH, 60);
    playing(FRESH, last - 5, last + 1).forEach(({ t, keys }) => finder.hear(t, heard(keys, random), { t }));
    return finder.goesOver(60);
  };
  assert.deepEqual([58, 59, 60, 61].map(over), [true, false, false, false]);
});

test('the longest piece is gone through a few strikes at a call as well, and the player is found when it has been', () => {
  // The page waits 5600 steps from the top, and somebody has gone on five bars: up to ten strikes, which one call weighs. All the
  // steps up to the page are gone through for no more than three of them at a call.
  const piece = freshPiece(740);
  const random = randomFrom(5);
  const calls = (strikes) => {
    const finder = finderAt(piece, 5600);
    playing(piece, 5640, 5640 + strikes).forEach(({ t, keys }) => finder.hear(t, heard(keys, random), { t }));
    for (let call = 1; call <= 10; call++) {
      const found = finder.find(5600);
      if (found) return [call, found.way[0].at];
    }
    return null;
  };
  assert.deepEqual([calls(6), calls(7), calls(10)], [[2, 45], [3, 46], [4, 49]]);
});

// ------------------------------------------------------------------------------------------------ a key of any octave

test('when a key of any octave counts, the finder goes by the names of the keys', () => {
  // (an octave higher, or lower where the piano ends)
  const moved = playing(FRESH, 40, 64).map(({ t, keys }) => ({ t, keys: keys.map((key) => (key > 96 ? key - 12 : key + 12)) }));
  assert.deepEqual(follow(pageOf(FRESH, { from: 2 }), moved).places, [], 'as written: other keys, nobody is found');
  assert.deepEqual(follow(pageOf(FRESH, { from: 2, anyOctave: true }), moved), { at: [6], places: ['2 to 45'] });
  const asWritten = follow(pageOf(FRESH, { from: 2, anyOctave: true }), playing(FRESH, 40, 64));
  assert.deepEqual(asWritten, { at: [6], places: ['2 to 45'] }, 'and as written');
  // Of two places that differ by an octave the one that was struck is meant, though the other is nearer: bars 5 and 6 are bars 10
  // and 11 an octave higher, or lower where the piano ends.
  const { steps } = freshPiece(40);
  for (let i = 40; i < 56; i++) {
    const { left, right } = steps[i + 40];
    Object.assign(steps[i], { left: left.map((key) => key + 12), right: right.map((key) => (key > 84 ? key - 12 : key + 12)) });
  }
  const twin = pieceFrom(steps);
  assert.deepEqual(follow(pageOf(twin, { from: 2, anyOctave: true }), playing(twin, 80, 96)).places, ['2 to 85']);
  assert.deepEqual(follow(pageOf(twin, { from: 2, anyOctave: true }), playing(twin, 40, 56)).places, ['2 to 45']);
  // The option is looked at with every strike: what was heard before it was set counts by it too.
  let on = false;
  const page = pageOf(FRESH, { from: 2, anyOctave: () => on });
  page.play(moved.slice(0, 9));
  on = true;
  const { at, places: found } = follow(page, moved.slice(9, 12));
  assert.deepEqual([at.length, found[0]], [1, `2 to ${48 + at[0]}`], 'found with one of the next three strikes, where that one is');
});

// ------------------------------------------------------------------------------------------------ nobody who practises is thrown forward

test('whoever runs up to a section from the bar before it is not taken for somebody far ahead where that bar comes again', () => {
  // Bars 7 to 14 are the section; bar 9 is bar 6 once more.
  const piece = freshPiece(20, { same: [[9, 6]] });
  const section = { from: 56, to: 119 };
  const runUp = playing(piece, 48, 64);
  const page = pageOf(piece, { from: 56, loop: section });
  assert.deepEqual(page.target.past.map(({ id }) => id).slice(-8), [48, 49, 50, 51, 52, 53, 54, 55], 'the finder knows what lies before');
  assert.deepEqual([follow(page, runUp).places, page.step], [[], 64], 'the page waits through the bar before, then goes along');
  // (It is that knowledge which does it: without it the bar before is the ninth, for all the finder can tell.)
  const blind = pageOf(piece, { from: 56, loop: section, told: (target) => ({ ...target, past: [], old: undefined }) });
  assert.deepEqual(follow(blind, runUp).places, ['56 to 77']);
});

test('whoever starts again from the top is not taken along to where the opening comes again ahead', () => {
  // Bars 30 and 31 are the first two once more; the page waits in bar 28, more than 128 steps from the top.
  const piece = freshPiece(40, { same: [[30, 0], [31, 1]] });
  const page = pageOf(piece, { from: 224 });
  assert.deepEqual([page.target.past[0].id, page.target.old.length], [104, 104 * 7], 'the steps long gone by are handed over, in numbers');
  assert.deepEqual(follow(page, playing(piece, 0, 16)).places, []);
  // (Slower than written, or faster, it is no less the top.)
  for (const pace of [0.7, 1.35]) {
    assert.deepEqual(follow(pageOf(piece, { from: 224 }), playing(piece, 0, 16, { pace })).places, [], `at ${pace} of the tempo`);
  }
  // (Without them the top is the place ahead, for all the finder can tell.)
  const blind = pageOf(piece, { from: 224, told: (target) => ({ ...target, old: undefined }) });
  assert.deepEqual(follow(blind, playing(piece, 0, 16)).places[0], '224 to 245');
  // (And a list of them that is odd is no list: cut short, a count that is no whole number, a key that is none, a time that is none.)
  const odd = {
    'cut short': (old) => old.slice(0, -1),
    'half a key': (old) => old.map((x, i) => (i === 1 ? x + 0.5 : x)),
    'no key': (old) => old.map((x, i) => (i === 2 ? 300 : x)),
    'no time': (old) => old.map((x, i) => (i ? x : NaN)),
  };
  for (const [name, spoil] of Object.entries(odd)) {
    const spoilt = pageOf(piece, { from: 224, told: (target) => ({ ...target, old: spoil(target.old) }) });
    assert.deepEqual(follow(spoilt, playing(piece, 0, 16)).places[0], '224 to 245', name);
  }
  // When a key of any octave counts, whoever plays an octave higher (or lower, where the piano ends) starts again from the top as well.
  const higher = playing(piece, 0, 16).map(({ t, keys }) => ({ t, keys: keys.map((key) => (key > 96 ? key - 12 : key + 12)) }));
  assert.deepEqual(follow(pageOf(piece, { from: 224, anyOctave: true }), higher).places, []);
  // The price: who really is there is not found as long as the top would do as well, and is found with the first bar that is new.
  const there = pageOf(piece, { from: 224 });
  assert.deepEqual(follow(there, playing(piece, 240, 272)), { at: [17], places: ['224 to 256'] });
});

test('... nor when they play both hands and one is asked for', () => {
  // (The keys of the other hand may be struck with a step: they say nothing against it, however long gone by it is.)
  const { steps } = freshPiece(40, { same: [[30, 0], [31, 1]] });
  for (const step of steps) step.left = step.left.flatMap((key) => [key, key < 35 ? key + 14 : key - 14]);
  const piece = pieceFrom(steps, STEP, 'right');
  const page = pageOf(piece, { from: 224 });
  assert.deepEqual([page.target.notes.length, page.target.also.length > 1], [2, true]);
  assert.deepEqual(follow(page, playing(piece, 0, 16)).places, []);
});

test('... nor when a wrong key at the top is the right one there', () => {
  // The fourth step of bar 30 has other keys for the right hand than that of the first bar, which it is once more in all else, and
  // just those are struck by mistake at the top.
  const { steps } = freshPiece(40, { same: [[30, 0], [31, 1]] });
  Object.assign(steps[243], { right: steps[243].right.map((key) => key + 2) });
  const piece = pieceFrom(steps);
  const top = playing(piece, 0, 16);
  top[3] = { t: top[3].t, keys: playing(piece, 243, 244)[0].keys };
  assert.deepEqual(follow(pageOf(piece, { from: 224 }), top).places, []);
});

test('whoever starts again from the top and plays on into what lies just before the page is still not somewhere ahead', () => {
  // The page waits at step 136, so only the first two bars are long gone by, and the steps after them are looked at one by one. Bars
  // 18 to 21 are the first four once more: played from the top they leave the one list for the other.
  const piece = freshPiece(40, { same: [[18, 0], [19, 1], [20, 2], [21, 3]] });
  const page = pageOf(piece, { from: 136 });
  assert.deepEqual([page.target.past[0].id, page.target.old.length], [16, 16 * 7]);
  assert.deepEqual(follow(page, playing(piece, 0, 32)).places, []);
});

test('whoever plays on from the page is not held against the steps long gone by', () => {
  // Bars 30 and 31 are the first two once more. The page waits at the first step of bar 30 for both hands, and somebody plays on
  // from there with the right hand alone: what fits the top as well is no restart, for it began at the page's place.
  const piece = freshPiece(40, { same: [[30, 0], [31, 1]] });
  const page = pageOf(piece, { from: 240 });
  assert.deepEqual(follow(page, playing(piece, 240, 256, { hand: 'right' })), { at: [7, 14], places: ['240 to 246', '247 to 253'] });
});

test('whoever plays a bar again without a pause, one hand alone, is not taken on to where the same bar comes again', () => {
  // Bar 5 is bar 4 once more. The page waits at the first step of bar 4 for both hands, and somebody plays that bar with the right
  // hand alone, four times round.
  const piece = freshPiece(40, { same: [[5, 4]] });
  const bar = playing(piece, 32, 40, { hand: 'right' });
  const page = pageOf(piece, { from: 32 });
  // The first time they are found where they are, six strikes on from the page. After that every round is, for all the finder can
  // tell by the strikes, bar 5 as well: but it fits bar 4 again just as well, and the page waits.
  assert.deepEqual([follow(page, oneAfterTheOther([bar, bar, bar, bar])), page.step], [{ at: [7], places: ['32 to 38'] }, 39]);
  // The price: who really plays on through bar 5 is found again only with the third strike of the bar that is new.
  const on = follow(pageOf(piece, { from: 32 }), playing(piece, 32, 64, { hand: 'right' }));
  assert.deepEqual(on, { at: [7, 19, 26], places: ['32 to 38', '39 to 50', '51 to 57'] });
});

test('one hand that plays on from the page is found as two are: on the way a hand may be left out as anywhere else', () => {
  // A tune of single keys, with two keys of the left hand under every fourth of them; the page waits at such a step for both
  // hands. Many a step of a tune has the key of another, so the strikes fit a little wherever they are laid again, the left hand
  // forgiven: were it not forgiven on the way as well, the right hand alone would seem to fit better anywhere than where it is.
  const piece = pieceOf('I,J,A,B,A,C,D,E,F,G,H,K'.split(','));
  const page = pageOf(piece, { from: 16 });
  assert.deepEqual(follow(page, playing(piece, 16, 32, { hand: 'right' })), { at: [8, 15], places: ['16 to 23', '24 to 30'] });
});

test('... nor to the bar after it that is its right hand alone, while they play it once', () => {
  // (A key of a step that was not heard tells little against it where the strikes are laid again: one hand may be played alone.)
  const { steps } = freshPiece(40);
  for (let i = 32; i < 40; i++) Object.assign(steps[i + 8], { left: [], right: steps[i].right });
  const piece = pieceFrom(steps);
  const page = pageOf(piece, { from: 32 });
  const bar = playing(piece, 32, 40, { hand: 'right' });
  assert.deepEqual([follow(page, bar).places, page.step], [[], 32], 'it is bar 5 to the last key, and bar 4 with one hand: who can tell');
  // What is left: the first strike of a second round is the first of bar 5 as well, after seven that were bar 4 for sure. One
  // strike does not show a going back (see the next case), and the page goes to bar 5.
  assert.deepEqual(follow(page, bar.slice(0, 1).map(({ keys }) => ({ t: 8 * STEP, keys }))).places, ['32 to 40']);
});

test('whoever was ahead of the page for a few strikes and goes back a bar is not taken on, when three strikes show the going back', () => {
  // Bar 4 is bar 2 once more, and the page waits at the first step of bar 3. Somebody plays the end of bar 3, and then bars 2 and
  // 3: the end of bar 3 was ahead of the page for sure, and what follows it is bar 4 as well as bar 2.
  const piece = freshPiece(12, { same: [[4, 2]] });
  const after = (last) => {
    const page = pageOf(piece, { from: 24 });
    return [follow(page, oneAfterTheOther([playing(piece, 32 - last, 32), playing(piece, 16, 32)])).places, page.step];
  };
  assert.deepEqual(after(3), [[], 32], 'the last three steps of bar 3: the page waits, and goes along when bar 3 comes');
  // With the last four, the sixth strike in time is the second of the bar: two strikes fit many a place, so they show no going
  // back, and the page goes on into bar 4 as with somebody who plays on. (Back undoes it.)
  assert.deepEqual(after(4), [['24 to 33'], 40]);
});

test('... nor when they go back without a pause as far as sixteen steps before the page; farther back a pause must tell', () => {
  // The page waits at the first step of bar 5. Somebody plays the last three steps of it, goes back in the beat, and plays two bars
  // that come again as bars 6 and 7, where they would be if they played on.
  const after = (bar, rest = STEP) => {
    const piece = freshPiece(12, { same: [[6, bar], [7, bar + 1]] });
    const strikes = oneAfterTheOther([playing(piece, 45, 48), playing(piece, 8 * bar, 8 * bar + 16)], rest);
    return follow(pageOf(piece, { from: 40 }), strikes).places;
  };
  assert.deepEqual(after(3), [], 'back to bar 3, sixteen steps before the page');
  // Three bars before the page and without a pause: that is what somebody plays who goes on, too, and there are more of those.
  assert.deepEqual(after(2), ['40 to 50'], 'back to bar 2');
  assert.deepEqual([after(2, 2 * STEP), after(2, 3)], [[], []], 'back to bar 2 after one beat more, or after three seconds');
});

test('whoever goes back to what lies before the page and plays it again is not taken to where it comes again ahead', () => {
  // Bars 12 and 13 are bars 4 and 5 once more. The page has gone along through bars 4 to 7, and the player goes back to bar 4.
  const piece = freshPiece(40, { same: [[12, 4], [13, 5]] });
  const first = playing(piece, 32, 62);
  for (const rest of [STEP, 3]) {
    const page = pageOf(piece, { from: 32 });
    const strikes = oneAfterTheOther([first, playing(piece, 32, 48), playing(piece, 32, 48)], rest);
    assert.deepEqual([follow(page, strikes).places, page.step], [[], 62], `after ${rest} s`);
  }
  // The price: who is in bar 12 for a reason nobody heard is found with the second strike of bar 14, the first bar that is new.
  const there = pageOf(piece, { from: 32 });
  assert.deepEqual(follow(there, oneAfterTheOther([first, playing(piece, 96, 120)])), { at: [30 + 18], places: ['62 to 113'] });
});

test('whoever is far ahead of the page has gone on, though what they play there may be a bar played again', () => {
  // Bar 16 is bar 14 once more. Somebody plays the last three steps of bar 15 and on: three strikes show a going back, so bar 16
  // may as well be bar 14 played again. But where that lies more than 64 steps ahead of the page as well, nobody is working
  // there with the page where it is: the player has gone on, to the one place or the other.
  const piece = freshPiece(40, { same: [[16, 14]] });
  const on = playing(piece, 125, 144);
  assert.deepEqual(follow(pageOf(piece, { from: 62 }), on), { at: [6], places: ['62 to 130'] }, 'bar 15 ends 65 steps ahead');
  // A step nearer the page waits, as it does for whoever plays a bar again where it stands, until the first strike that is new.
  assert.deepEqual(follow(pageOf(piece, { from: 63 }), on), { at: [12], places: ['63 to 136'] });
  // The price: whoever is that far ahead of the page and does go back a bar there is taken on to where it comes again.
  const back = oneAfterTheOther([playing(piece, 125, 128), playing(piece, 112, 128)]);
  assert.deepEqual(follow(pageOf(piece, { from: 62 }), back).places, ['62 to 130']);
  assert.deepEqual(follow(pageOf(piece, { from: 63 }), back), { at: [13], places: ['63 to 121'] }, 'found where they are, in bar 15');
  // Nor does it matter there that a bar is nearly the one before the last: here one key of bar 16 is another than in bar 14.
  const { steps } = freshPiece(40, { same: [[16, 14]] });
  Object.assign(steps[130], { left: steps[130].left.map((key) => key + 2) });
  const nearly = pieceFrom(steps);
  assert.deepEqual(follow(pageOf(nearly, { from: 20 }), playing(nearly, 128, 144)), { at: [6], places: ['20 to 133'] });
});

test('scales in the key of a piece that has a scale: a run that only passes through it is no playing of it', () => {
  // The fourth bar is a scale of eight steps for one hand, and nothing else in the piece is like it.
  const { steps } = freshPiece(6);
  SCALE.slice(0, 8).forEach((key, i) => Object.assign(steps[24 + i], { left: [], right: [key] }));
  const piece = pieceFrom(steps);
  const run = (keys) => keys.map((key, i) => ({ t: i * STEP, keys: [key] }));
  const twoOctaves = [48, 50, 52, 53, 55, 57, 59, ...SCALE.slice(0, 8), 74, 76];
  assert.deepEqual(follow(pageOf(piece, { from: 2 }), run(twoOctaves)).places, [], 'from an octave below, through it and on');
  // Whoever begins where the bar begins plays the bar, for all anybody can tell, and is found at the sixth strike.
  assert.deepEqual(follow(pageOf(piece, { from: 2 }), run(SCALE.slice(0, 8))), { at: [6], places: ['2 to 29'] });
});
