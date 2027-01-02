// The keyboards and the name flags (view-keys.js).
//
// What is pure is tested here in Node: the arithmetic of the flags, what a keyboard marks, and both over every
// step of a whole song, for each choice of hands, at the sizes the view is looked at and a few more. The
// part itself is then looked at in a real browser (Chromium, through Playwright): every fixture of the practice
// screen at those sizes in both themes, every step of the song in a keyboard of its own, the keys as an
// instrument (mouse, several fingers, a frame without an origin), what a step costs, and how a window slides.
// Run with: node --test piano/tests/view-keys.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { scoreFacts, scoreFor } from '../score-layout.js';
import { buildDisplay, chartFacts, keyBox, PIANO, whiteIndex } from '../view-data.js';
import { CAP_HEIGHT, NAME_HEIGHT, nameWidth } from '../view-glyphs.js';
import {
  askedNear, createKeys, edgeSide, flagLabel, isotonic, keyMarks, keyTop, lampShare, nextStep, placeInRow, planFlags, tailPoints,
  touchVelocity, wrongHand,
} from '../view-keys.js';
import { FLAG, flagFloorFor, flagPadFor, flagSizeFor, layoutFor, MIN_TEXT, TIGHT_PAD } from '../view-layout.js';
import { checkModel } from './fixtures/fake-view.js';
import { fixtureTools } from './fixtures/models.js';
import { fixtures as fingersFixtures, FINGERS_FIXTURE_NAMES } from './fixtures/models-fingers.js';
import { EDGE_WINDOW, fixtures as keysFixtures, KEYS_FIXTURES } from './fixtures/models-keys.js';
import { chartOf } from './fixtures/models-score.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The sizes the view is looked at: phones, tablets and a laptop, upright and on their side.
const SIZES = ['360x640', '390x664', '390x844', '844x390', '667x375', '640x360', '768x1024', '1024x768', '1200x608', '1440x900'];
// The smallest window the Layout answers for, the smallest phones it promises its names to, and a large screen.
const MORE_SIZES = ['320x320', '320x480', '360x560', '640x340', '1920x1200'];
const HANDS = ['both', 'right', 'left'];
const sizeOf = (text) => text.split('x').map(Number);

// What view-keys.css draws beside a block, restated here as the page shows it: the box kept for the count of a
// run, the room kept for the arrow of a wrong key, and the room kept for the tab at the end of a row.
const countBox = (count, size) => 6 + Math.ceil((0.56 * (String(count).length + 1) + 0.3) * size);
const arrowRoom = (size) => Math.max(0.42 * size, 22);
const roomAt = (side, flag) =>
  (flag.way === side ? arrowRoom(flag.size) : 0) + (flag.count && flag.countAt === side ? countBox(flag.count, flag.countSize) : 0);
const TAB_ROOM = 38;
const endsOf = (panel, edge) => ({ from: edge === 'left' ? TAB_ROOM : 0, to: panel.flags.w - (edge === 'right' ? TAB_ROOM : 0) });
const heldWidth = (name, size) => nameWidth(name) * size + 4; // of a bare name
const TINY = 1e-6;
// And a size that had to give way is found by halving what is left: it can stay this far under the largest that would do, px.
const HALVED = 0.25;
// How far a key may lie beside the flag of its name, px, and the least the capitals of a chord shrink to for it.
const BESIDE = 30;
const CHORD_CAP = 44;
// How far a pointer may lean for each px it is tall, in syllables: where the row has the height, and where the names give way
// for it, down to capitals of `cap` px.
const LEAN = { good: 3, most: 5, cap: 40 };
const isStrike = (flag) => ['strike', 'ok', 'miss'].includes(flag.kind);
// How far outside its flag the key to strike that is farthest from its own lies, px. `centreOf`: of a key, in the row.
const besideOf = (flags, centreOf) => Math.max(0, ...flags.filter((flag) => isStrike(flag) && !flag.beyond).map((flag) => {
  const centre = centreOf(flag.midi);
  return Math.max(flag.left - centre, centre - flag.left - flag.width);
}));

const tools = fixtureTools(songFrom(readFileSync(SONG_FILE)));
// Counted in the MIDI file of the song: its notes, and the strikes after which a hand strikes the same keys again (in one bar).
const NOTES = { both: 2581, right: 1373, left: 1208 };
const AGAIN = { both: 43, right: 18, left: 25 };

const practisedOf = (display) => (display.chart.hands === 'both' ? ['L', 'R'] : [display.chart.hands === 'right' ? 'R' : 'L']);
const handView = (keys, names = keys.map(() => 'C'), run = { index: 0, length: 1 }) => ({ keys, names, run });
const stepOf = ({ R = null, L = null, holds: { R: right = [], L: left = [] } = {}, context = [] } = {}) =>
  ({ R, L, holds: { R: right, L: left }, context });
const kinds = (marks) =>
  Object.fromEntries([...marks].sort((a, b) => a[0] - b[0]).map(([midi, { kind, hand }]) => [midi, `${kind} ${hand}`]));

// ------------------------------------------------------------------------------------------- the arithmetic

test('isotonic: the nearest list that never falls', () => {
  assert.deepEqual(isotonic([]), []);
  assert.deepEqual(isotonic([4]), [4]);
  assert.deepEqual(isotonic([1, 2, 2, 5]), [1, 2, 2, 5], 'a list that never falls is kept');
  assert.deepEqual(isotonic([3, 1]), [2, 2], 'two that are out of order meet half way');
  assert.deepEqual(isotonic([1, 5, 3, 9]), [1, 4, 4, 9]);
  assert.deepEqual(isotonic([6, 3, 0]), [3, 3, 3], 'a falling run becomes its mean');
  assert.deepEqual(isotonic([0, 10, 2, 3, 20]), [0, 5, 5, 5, 20], 'a pool grows backwards as far as it has to');

  // On lists drawn from a seed: it never falls, it keeps the sum, it is its own fixed point, and no nearby list
  // that never falls is nearer.
  let seed = 12345;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const distance = (a, b) => a.reduce((sum, value, i) => sum + (value - b[i]) ** 2, 0);
  for (let round = 0; round < 200; round++) {
    const values = Array.from({ length: 1 + Math.floor(random() * 7) }, () => Math.round(random() * 40) / 2);
    const fit = isotonic(values);
    assert.equal(fit.length, values.length);
    for (let i = 1; i < fit.length; i++) assert.ok(fit[i] >= fit[i - 1] - TINY, `falls at ${i}: ${values} -> ${fit}`);
    const sum = (list) => list.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum(fit) - sum(values)) < 1e-9, `sum of ${values}`);
    const rounded = (list) => list.map((value) => Math.round(value * 1e9));
    assert.deepEqual(rounded(isotonic(fit)), rounded(fit));
    for (let i = 0; i < fit.length; i++) {
      for (const shift of [-0.25, 0.25]) {
        const other = [...fit];
        other[i] += shift;
        if (other.every((value, k) => k === 0 || value >= other[k - 1])) {
          assert.ok(distance(other, values) >= distance(fit, values) - 1e-9, `${other} is nearer ${values} than ${fit}`);
        }
      }
    }
  }
});

test('placeInRow: every block as near its place as the others allow', () => {
  const row = { from: 0, to: 300, gap: 5 };
  assert.deepEqual(placeInRow([], row), []);
  assert.deepEqual(placeInRow([{ at: 100, width: 40 }], row), [80], 'alone: centred on its place');
  assert.deepEqual(placeInRow([{ at: 50, width: 40 }, { at: 200, width: 60 }], row), [30, 170], 'apart: both where they want');
  // Two that want the same place stand either side of it, the gap between them.
  assert.deepEqual(placeInRow([{ at: 100, width: 40 }, { at: 100, width: 40 }], row), [57.5, 102.5]);
  // Three round one place: the middle one stays, the others move as far as each other.
  const three = placeInRow([{ at: 150, width: 50 }, { at: 150, width: 50 }, { at: 150, width: 50 }], row);
  assert.deepEqual(three, [70, 125, 180]);
  // The ends of the row hold.
  assert.deepEqual(placeInRow([{ at: 5, width: 40 }], row), [0]);
  assert.deepEqual(placeInRow([{ at: 299, width: 40 }], row), [260]);
  assert.deepEqual(placeInRow([{ at: 290, width: 40 }, { at: 295, width: 40 }], row), [215, 260], 'pushed back from the far end together');
  assert.deepEqual(
    placeInRow([{ at: 0, width: 40 }, { at: 5, width: 40 }], { from: 38, to: 300, gap: 5 }),
    [38, 83],
    'the row begins after the tab',
  );
  // Room asked for beside a block is kept free, inside the row.
  assert.deepEqual(placeInRow([{ at: 100, width: 40, after: 30 }, { at: 100, width: 40 }], row), [42.5, 117.5]);
  assert.deepEqual(placeInRow([{ at: 10, width: 40, before: 22 }], row), [22], 'the room before the first block is inside the row');
  assert.deepEqual(placeInRow([{ at: 295, width: 40, after: 30 }], row), [230], 'and the room after the last one');
  // A row that is too full starts at its beginning and runs over at the far end.
  assert.deepEqual(placeInRow([{ at: 10, width: 200 }, { at: 20, width: 200 }], row), [0, 205]);

  // The order is kept and nothing comes nearer than the gap, whatever is asked.
  let seed = 99;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let round = 0; round < 300; round++) {
    const blocks = Array.from({ length: 1 + Math.floor(random() * 6) }, () => ({
      at: random() * 300, width: 20 + random() * 40, before: random() < 0.2 ? 22 : 0, after: random() < 0.3 ? 30 : 0,
    })).sort((a, b) => a.at - b.at);
    const total = blocks.reduce((sum, block) => sum + block.before + block.width + block.after, (blocks.length - 1) * row.gap);
    const lefts = placeInRow(blocks, row);
    assert.ok(lefts[0] - blocks[0].before >= row.from - TINY, 'begins inside the row');
    for (let i = 1; i < blocks.length; i++) {
      const least = lefts[i - 1] + blocks[i - 1].width + blocks[i - 1].after + row.gap + blocks[i].before;
      assert.ok(lefts[i] >= least - TINY, `block ${i} is ${least - lefts[i]} px too near the one before`);
    }
    const last = blocks.length - 1;
    if (total <= row.to - row.from) {
      assert.ok(lefts[last] + blocks[last].width + blocks[last].after <= row.to + TINY, 'ends inside the row when it fits');
    }
  }
});

test('keyTop: the stretch of a key that reaches the edge of the keyboard', () => {
  const low = whiteIndex(60);
  const keyW = 20;
  const box = (midi) => keyBox(midi, low, keyW);
  assert.deepEqual(keyTop(61, low, keyW), [box(61).x, box(61).x + box(61).w], 'a black key: all of it');
  assert.deepEqual(keyTop(60, low, keyW), [0, box(61).x], 'C: up to the black key at its right');
  assert.deepEqual(keyTop(62, low, keyW), [box(61).x + box(61).w, box(63).x], 'D: between two black keys');
  assert.deepEqual(keyTop(64, low, keyW), [box(63).x + box(63).w, 60], 'E: after the black key at its left');
  assert.deepEqual(keyTop(65, low, keyW), [60, box(66).x], 'F begins where E ends');
  assert.deepEqual(keyTop(71, low, keyW), [box(70).x + box(70).w, 140], 'B');
  // The ends of the piano: the lowest A has a black key only at its right, the highest C none.
  assert.deepEqual(keyTop(PIANO.low, 0, keyW), [0, keyBox(PIANO.low + 1, 0, keyW).x]);
  assert.deepEqual(keyTop(PIANO.high, 0, keyW), [(PIANO.white - 1) * keyW, PIANO.white * keyW]);
  for (let midi = PIANO.low; midi <= PIANO.high; midi++) {
    const [from, to] = keyTop(midi, 0, 17.3);
    assert.ok(to - from >= 17.3 * 0.3, `key ${midi} has a top of ${to - from} px`);
    if (midi > PIANO.low) assert.ok(from >= keyTop(midi - 1, 0, 17.3)[1] - TINY, `the tops of ${midi - 1} and ${midi} overlap`);
  }
});

test('wrongHand: a wrong key is shown with the hand whose key lies nearest', () => {
  const step = stepOf({ R: handView([70, 73]), L: handView([46, 49]), holds: { L: [41] } });
  assert.equal(wrongHand(72, step, ['L', 'R']), 'R');
  assert.equal(wrongHand(50, step, ['L', 'R']), 'L');
  assert.equal(wrongHand(30, step, ['L', 'R']), 'L', 'a held key counts');
  const resting = stepOf({ R: handView([70]), holds: { L: [66] } });
  assert.equal(wrongHand(67, resting, ['L', 'R']), 'R', 'a hand that only holds has struck nothing');
  assert.equal(wrongHand(67, resting, ['L', 'R'], (hand) => hand === 'L'), 'L', 'where it can be seen');
  assert.equal(wrongHand(59, stepOf({ R: handView([62]), L: handView([56]) }), ['L', 'R']), 'L', 'as near to both: the left hand');
  assert.equal(wrongHand(50, step, ['R']), 'R', 'only a hand that is practised');
  assert.equal(wrongHand(50, stepOf(), ['L', 'R']), 'L', 'nothing asked: the first practised hand');
  assert.equal(wrongHand(50, stepOf(), []), 'R');
  // With a keyboard for each hand: of the hands whose keyboard shows the key, the nearer; and of all, when none does.
  const apart = stepOf({ R: handView([62]), L: handView([46]) });
  assert.equal(wrongHand(58, apart, ['L', 'R']), 'R');
  assert.equal(wrongHand(58, apart, ['L', 'R'], (hand) => hand === 'L'), 'L', 'where it can be seen');
  assert.equal(wrongHand(58, apart, ['L', 'R'], () => false), 'R');
});

test('keyMarks: what a keyboard marks, and what wins where a key could be two things', () => {
  const step = stepOf({ R: handView([70, 73]), L: handView([46]), holds: { R: [65], L: [41, 46] }, context: [] });
  const next = stepOf({ R: handView([73, 75]), L: handView([41, 44]) });
  const both = ['L', 'R'];

  assert.deepEqual(kinds(keyMarks({ step, next, verdict: null, hands: both, practised: both })), {
    41: 'hold L', 44: 'next L', 46: 'strike L', 65: 'hold R', 70: 'strike R', 73: 'strike R', 75: 'next R',
  }, 'to strike wins over held, held over next');
  const waiting = { kind: 'waiting', have: [], missing: [70, 73, 46], wrong: [] };
  assert.deepEqual(kinds(keyMarks({ step, next, verdict: waiting, hands: ['R'], practised: both })), {
    65: 'hold R', 70: 'strike R', 73: 'strike R', 75: 'next R',
  }, 'one keyboard of two marks only its own hand');
  assert.deepEqual(kinds(keyMarks({ step, next: null, verdict: null, hands: ['L'], practised: both })), { 41: 'hold L', 46: 'strike L' });

  // A chord half heard: the keys that are in are ticked, the others still asked for.
  const building = { kind: 'building', have: [70], missing: [73, 46], wrong: [] };
  assert.deepEqual(kinds(keyMarks({ step, next: null, verdict: building, hands: both, practised: both })), {
    41: 'hold L', 46: 'strike L', 65: 'hold R', 70: 'ok R', 73: 'strike R',
  });
  // Not sure: what is missing is dashed. The same list under any other verdict says nothing.
  const unsure = { ...building, kind: 'unsure', missing: [73] };
  assert.deepEqual(kinds(keyMarks({ step, next: null, verdict: unsure, hands: both, practised: both })), {
    41: 'hold L', 46: 'strike L', 65: 'hold R', 70: 'ok R', 73: 'miss R',
  });
  // A wrong key: with the hand whose key lies nearest, on that hand's keyboard; and only under that verdict.
  const wrong = { kind: 'wrong', have: [], missing: [70, 73, 46], wrong: [72, 44] };
  assert.deepEqual(kinds(keyMarks({ step, next, verdict: wrong, hands: both, practised: both })), {
    41: 'hold L', 44: 'wrong L', 46: 'strike L', 65: 'hold R', 70: 'strike R', 72: 'wrong R', 73: 'strike R', 75: 'next R',
  });
  assert.deepEqual(kinds(keyMarks({ step, next: null, verdict: wrong, hands: ['L'], practised: both })), {
    41: 'hold L', 44: 'wrong L', 46: 'strike L',
  }, 'the other keyboard leaves it alone');
  assert.deepEqual(kinds(keyMarks({ step, next: null, verdict: wrong, hands: ['L'], practised: both, shows: (hand) => hand === 'L' })), {
    41: 'hold L', 44: 'wrong L', 46: 'strike L', 72: 'wrong L',
  }, 'unless it is the only one that shows the key');
  assert.deepEqual(kinds(keyMarks({ step, next: null, verdict: wrong, hands: ['L'], practised: ['R'], shows: () => false })), {
    44: 'wrong R', 72: 'wrong R',
  }, 'nor may it be lost on the keyboard of a hand that is not practised');
  assert.deepEqual(
    kinds(keyMarks({ step, next: null, verdict: { ...wrong, kind: 'waiting' }, hands: ['L'], practised: both })),
    { 41: 'hold L', 46: 'strike L' },
  );
  assert.deepEqual(
    kinds(keyMarks({ step, next: null, verdict: { kind: 'wrong', wrong: [70] }, hands: both, practised: both }))[70],
    'wrong R',
    'wrong wins over everything',
  );

  // One hand practised: the other hand's keys are context, on its own keyboard and on a shared one, and
  // nothing else of it is marked.
  const one = stepOf({ R: handView([70]), holds: { R: [65] }, context: [46, 49, 65] });
  const after = stepOf({ R: handView([72]), context: [44] });
  assert.deepEqual(
    kinds(keyMarks({ step: one, next: after, verdict: null, hands: ['L'], practised: ['R'] })),
    { 46: 'context L', 49: 'context L', 65: 'context L' },
  );
  assert.deepEqual(
    kinds(keyMarks({ step: one, next: after, verdict: null, hands: ['R'], practised: ['R'] })),
    { 65: 'hold R', 70: 'strike R', 72: 'next R' },
  );
  assert.deepEqual(kinds(keyMarks({ step: one, next: after, verdict: null, hands: both, practised: ['R'] })), {
    46: 'context L', 49: 'context L', 65: 'hold R', 70: 'strike R', 72: 'next R',
  }, 'on a shared keyboard the practised hand wins a key both have');

  // Nothing is asked: nothing is marked, whatever the verdict says.
  assert.equal(keyMarks({ step: null, next, verdict: wrong, hands: both, practised: both }).size, 0);
});

test('keyMarks: which finger is meant goes with the mark that wins, and only where fingers are wanted and known', () => {
  const hand = (keys, fingers) => ({ ...handView(keys), fingers });
  const step = {
    ...stepOf({ R: hand([70, 73], [2, 4]), L: hand([46], [5]), holds: { R: [65], L: [41, 46] } }), holdFingers: { 65: 1, 41: 3, 46: 2 },
  };
  const next = stepOf({ R: hand([73, 75], [1, 3]), L: hand([41, 44], [4, 2]) });
  const both = ['L', 'R'];
  const asked = { step, next, verdict: null, hands: both, practised: both };
  const fingersOf = (marks) =>
    Object.fromEntries([...marks].sort((a, b) => a[0] - b[0]).map(([midi, { kind, finger }]) => [midi, `${kind} ${finger}`]));
  assert.deepEqual(fingersOf(keyMarks(asked)), {
    41: 'hold 3', 44: 'next 2', 46: 'strike 5', 65: 'hold 1', 70: 'strike 2', 73: 'strike 4', 75: 'next 3',
  });
  const unsure = { kind: 'unsure', have: [70], missing: [73], wrong: [] };
  const doubted = fingersOf(keyMarks({ ...asked, verdict: unsure }));
  assert.deepEqual([doubted[70], doubted[73]], ['ok 2', 'miss 4']);
  const wrong = { kind: 'wrong', have: [], missing: [], wrong: [44, 72] };
  const mistaken = fingersOf(keyMarks({ ...asked, verdict: wrong }));
  assert.deepEqual([mistaken[44], mistaken[72]], ['wrong 0', 'wrong 0'], 'no finger strikes a wrong key');
  const other = { ...step, L: null, holds: { R: [65], L: [] }, context: [46] };
  assert.equal(fingersOf(keyMarks({ ...asked, step: other, next: null, practised: ['R'] }))[46], 'context 0', 'nor does the other hand');
  // Not wanted, or a step that does not say them, as those of the keyboards on a page: the same marks without.
  const marked = keyMarks(asked);
  const bare = ({ R, L, holds, context }) => stepOf({ R: R && handView(R.keys), L: L && handView(L.keys), holds, context });
  for (const given of [{ ...asked, fingers: false }, { ...asked, step: bare(step), next: bare(next) }]) {
    const marks = keyMarks(given);
    assert.deepEqual(kinds(marks), kinds(marked));
    assert.ok([...marks.values()].every(({ finger }) => finger === 0), JSON.stringify(fingersOf(marks)));
  }
});

test('nextStep: the step after, as far as the keyboards show it', () => {
  const range = { from: 10, to: 20 };
  assert.equal(nextStep({ step: 12, range }, 100, false), 13);
  assert.equal(nextStep({ step: 20, range }, 100, false), -1, 'the end of a stretch that is not looped');
  assert.equal(nextStep({ step: 20, range }, 100, true), 10, 'looped: the first step again');
  assert.equal(nextStep({ step: 10, range: { from: 10, to: 10 } }, 100, true), -1, 'a stretch of one step has no next');
  assert.equal(nextStep({ step: 99, range: { from: 0, to: 99 } }, 100, false), -1, 'the end of the song');
  assert.equal(nextStep({ step: 99, range: { from: 0, to: 120 } }, 100, false), -1, 'a range that runs past the chart');
  assert.equal(nextStep({ step: 5 }, 100, false), 6, 'without a range: the whole chart');
  assert.equal(nextStep({ step: 100, range }, 100, true), -1, 'past the end');
  assert.equal(nextStep({ step: -1, range }, 100, true), -1);
});

test('edgeSide: the end of the keyboard the next step lies beyond', () => {
  const low = whiteIndex(60); // a window of ten white keys from middle C: C4 to E5
  assert.equal(edgeSide(null, ['L', 'R'], low, 10), null);
  assert.equal(edgeSide(stepOf({ R: handView([60, 64, 76]) }), ['R'], low, 10), null, 'all inside');
  assert.equal(edgeSide(stepOf({ R: handView([59, 64]) }), ['R'], low, 10), 'left');
  assert.equal(edgeSide(stepOf({ R: handView([64, 77]) }), ['R'], low, 10), 'right');
  assert.equal(edgeSide(stepOf({ R: handView([64, 77]) }), ['L'], low, 10), null, 'only the hands the keyboard shows');
  assert.equal(edgeSide(stepOf({ L: handView([48]), R: handView([64]) }), ['L', 'R'], low, 10), 'left');
  // A black key at the very end of the window is cut in half by it: it counts as beyond.
  assert.equal(edgeSide(stepOf({ R: handView([75]) }), ['R'], low, 9), 'right');
  assert.equal(edgeSide(stepOf({ R: handView([74]) }), ['R'], low, 9), null);
  assert.equal(edgeSide(stepOf({ R: null, L: null }), ['L', 'R'], low, 10), null, 'a step that asks nothing of these hands');
});

test('flagLabel, lampShare, touchVelocity', () => {
  const flag = (more) => ({ kind: 'strike', hand: 'L', name: 'Db', count: 0, ...more });
  assert.equal(flagLabel(flag({})), 'Left hand: D flat');
  assert.equal(flagLabel(flag({ hand: 'R', name: 'Bb', count: 5 })), 'Right hand: B flat, 5 times');
  assert.equal(flagLabel(flag({ kind: 'ok', name: 'F' })), 'Left hand: F, heard');
  assert.equal(flagLabel(flag({ kind: 'miss', name: 'Ab' })), 'Left hand: A flat, not heard');
  assert.equal(flagLabel(flag({ kind: 'hold', hand: 'R', name: 'F#' })), 'Right hand: F sharp, held');
  assert.equal(flagLabel(flag({ kind: 'wrong', name: 'A' })), 'Wrong key: A');
  assert.equal(flagLabel(flag({ kind: 'wrong', name: 'A', count: 2 })), 'Wrong key: A, and 2 more');
  assert.equal(flagLabel(flag({ kind: 'context', name: 'Db' })), 'Left hand, not practised: D flat');
  // Which finger strikes the key comes after its name, as long as the key is asked for.
  assert.equal(flagLabel(flag({ finger: 2 })), 'Left hand: D flat, finger 2');
  assert.equal(flagLabel(flag({ hand: 'R', name: 'Bb', count: 5, finger: 4 })), 'Right hand: B flat, finger 4, 5 times');
  assert.equal(flagLabel(flag({ kind: 'miss', name: 'Ab', finger: 1 })), 'Left hand: A flat, finger 1, not heard');
  assert.equal(flagLabel(flag({ finger: 0 })), 'Left hand: D flat');
  for (const kind of ['ok', 'hold', 'wrong', 'context']) assert.equal(flagLabel(flag({ kind, finger: 3 })), flagLabel(flag({ kind })), kind);

  assert.equal(lampShare(1, 10), 1);
  assert.ok(Math.abs(lampShare(0, 10) - 0.35) < 1e-9, 'the faintest sound: about a third');
  assert.equal(lampShare(0, 5), 0.6, 'never under 3 px');
  assert.equal(lampShare(0.2, 2), 1, 'a lamp lower than that is lit whole');
  assert.equal(lampShare(NaN, 10), 1, 'a strength that is not known');
  assert.equal(lampShare(7, 10), 1);
  assert.equal(lampShare(0.5, 0), 1);
  for (let s = 0; s < 1; s += 0.05) assert.ok(lampShare(s + 0.05, 12) >= lampShare(s, 12), 'stronger is never lower');

  assert.equal(touchVelocity(0, 100), 0.4, 'softly at the top of the key');
  assert.equal(touchVelocity(100, 100), 1, 'hard at its front edge');
  assert.equal(touchVelocity(50, 100), 0.7);
  assert.equal(touchVelocity(-5, 100), 0.4);
  assert.equal(touchVelocity(250, 100), 1);
  assert.equal(touchVelocity(NaN, 100), 0.8, 'where is not known');
  assert.equal(touchVelocity(10, 0), 0.8);
});

// ------------------------------------------------------------------------------------------- one row of flags

// A Layout of the song's chart, and the things planFlags is asked with, for a row made by hand.
function rowAt(size, hands = 'both', index = 0, { names = 'letters', transpose = 0 } = {}) {
  const chart = tools.chart(hands, transpose);
  const [width, height] = sizeOf(size);
  const layout = layoutFor(width, height, { ...chartFacts(chart), names });
  const display = buildDisplay(chart, layout, { names });
  const panel = layout.panels[index];
  const low = display.windows[index].list[0].low;
  // The white keys of the window, by their place in it: a row made by hand names its keys that way.
  const white = [];
  for (let midi = PIANO.low; midi <= PIANO.high; midi++) {
    const box = keyBox(midi, low, panel.keyW);
    if (!box.black && whiteIndex(midi) >= low && whiteIndex(midi) < low + panel.white) white.push(midi);
  }
  const plan = (marks, more = {}) => planFlags({ layout, panel, low, marks: new Map(marks), names: display.names, ...more });
  const beside = (flags) => besideOf(flags, (midi) => keyBox(midi, low, panel.keyW).centre);
  return { layout, display, panel, low, white, plan, beside };
}

test('planFlags: a flag is the block the Layout counted, over its key', () => {
  const { layout, display, panel, low, white, plan } = rowAt('390x844');
  assert.equal(panel.hand, 'R');
  const midi = white[8];
  const [flag] = plan([[midi, { kind: 'strike', hand: 'R' }]]);
  const name = display.names[midi];
  assert.equal(flag.kind, 'strike');
  assert.equal(flag.slot, 'Rs1');
  assert.equal(flag.name, name);
  assert.equal(flag.size, flagSizeFor(layout, panel, [name]), 'the size the Layout gives');
  assert.ok(Math.abs(flag.width - ((nameWidth(name) + 2 * FLAG.padX) * flag.size + 2 * FLAG.border)) < TINY);
  assert.ok(Math.abs(flag.height - ((NAME_HEIGHT + 2 * FLAG.padY) * flag.size + 2 * FLAG.border)) < TINY);
  assert.ok(flag.height + layout.flag.tail + FLAG.badge <= panel.flags.h + TINY, 'the block, its pointer and a badge stand in the row');
  assert.ok(Math.abs(flag.left + flag.width / 2 - keyBox(midi, low, panel.keyW).centre) < TINY, 'centred over its key');
  assert.deepEqual(flag.foot, keyTop(midi, low, panel.keyW), 'the pointer ends on the top of the key');
  assert.deepEqual([flag.beyond, flag.count, flag.countSize, flag.way], [0, 0, 0, 0]);
  assert.deepEqual([flag.pad, flag.stand], [FLAG.padX, layout.flag.tail]);

  // Whatever the verdict on a key, its flag is the same block at the same place.
  for (const kind of ['ok', 'miss']) {
    const [same] = plan([[midi, { kind, hand: 'R' }]]);
    assert.deepEqual({ ...same, kind: 'strike' }, flag);
  }
  // The picture stands a fraction of a px beside where the window puts it: so does everything taken from it.
  const [nudged] = plan([[midi, { kind: 'strike', hand: 'R' }]], { nudge: 0.4 });
  assert.ok(Math.abs(nudged.left - flag.left - 0.4) < TINY);
  assert.ok(Math.abs(nudged.foot[0] - flag.foot[0] - 0.4) < TINY);

  // A key the next step strikes gets no flag; nor does a key of a hand this keyboard does not show.
  assert.deepEqual(plan([[midi, { kind: 'next', hand: 'R' }]]), []);
  assert.deepEqual(plan([[midi, { kind: 'strike', hand: 'L' }]]), []);
  assert.deepEqual(plan([]), []);
});

test('planFlags: a chord keeps the order of its keys, and its flags move apart by the least they can', () => {
  const { panel, white, plan } = rowAt('390x844');
  const keys = [white[7], white[8], white[9]];
  const flags = plan(keys.map((midi) => [midi, { kind: 'strike', hand: 'R' }]).reverse());
  assert.deepEqual(flags.map((flag) => flag.midi), keys, 'from left to right, whatever order the marks came in');
  assert.deepEqual(flags.map((flag) => flag.slot), ['Rs1', 'Rs2', 'Rs3']);
  for (let i = 1; i < flags.length; i++) {
    assert.ok(
      Math.abs(flags[i].left - (flags[i - 1].left + flags[i - 1].width + FLAG.gap)) < TINY,
      'neighbours on neighbouring keys stand a gap apart',
    );
  }
  // The shifts cancel out: together the flags stay over their keys.
  const shift = flags.reduce((sum, flag) => sum + flag.left + flag.width / 2 - (flag.foot[0] + flag.foot[1]) / 2, 0);
  assert.ok(Math.abs(shift) < panel.keyW, `the chord's flags stand ${shift} px to one side`);
  assert.ok(flags[0].left >= -TINY && flags[2].left + flags[2].width <= panel.flags.w + TINY);
  // At the end of the keyboard the row's end holds them.
  const first = plan([white[0], white[1]].map((midi) => [midi, { kind: 'strike', hand: 'R' }]));
  assert.ok(Math.abs(first[0].left) < TINY);
  const last = plan([white[white.length - 2], white[white.length - 1]].map((midi) => [midi, { kind: 'strike', hand: 'R' }]));
  assert.ok(Math.abs(last[1].left + last[1].width - panel.flags.w) < TINY);
});

test('planFlags: at the end of a keyboard the flags of a chord give way until each stands over its key', () => {
  const { layout, display, panel, white, plan, beside } = rowAt('390x844');
  const strike = (...at) => at.map((i) => [white.at(i), { kind: 'strike', hand: 'R' }]);
  const asked = (marks) => flagSizeFor(layout, panel, marks.map(([midi]) => display.names[midi]));
  // In the middle of the row nothing is in the way.
  const middle = strike(7, 9, 11);
  assert.deepEqual(plan(middle, { counts: { R: 3 } }).map((flag) => `${flag.count} ${flag.countAt}`), ['0 1', '0 1', '3 1']);
  assert.ok(plan(middle, { counts: { R: 3 } }).every((flag) => flag.size === asked(middle)));
  // At the right end the count would push them off their keys: it stands before the first flag instead.
  const end = strike(-5, -3, -1);
  const flags = plan(end, { counts: { R: 3 } });
  assert.deepEqual(flags.map((flag) => `${flag.count} ${flag.countAt}`), ['3 -1', '0 1', '0 1']);
  assert.ok(beside(flags) <= BESIDE + TINY, `a key lies ${beside(flags)} px beside its flag`);
  // And where that is not enough the names give up size, all of the chord the same, and no more than it takes.
  for (const chord of [strike(-3, -2, -1), strike(0, 1, 2)]) {
    const small = plan(chord, { counts: { R: 3 } });
    const [{ size }] = small;
    assert.ok(small.every((flag) => flag.size === size), 'one size for the chord');
    assert.ok(size < asked(chord) && size * CAP_HEIGHT >= CHORD_CAP - TINY, `capitals of ${size * CAP_HEIGHT} px`);
    assert.ok(beside(small) <= BESIDE + TINY || size * CAP_HEIGHT < CHORD_CAP + 0.1, `${beside(small)} px beside at ${size} px`);
    assert.ok(beside(small) > BESIDE - 1 || size === asked(chord), 'smaller than it had to be');
  }
  // One name alone has nothing in its way, and stays as it is.
  assert.equal(plan(strike(-1))[0].size, asked(strike(-1)));
});

test('planFlags: in syllables the flags stand higher when their pointers would lie flat', () => {
  const lean = (flag) => leanOf(flag) / (flag.stand + 2);
  const { layout, panel, white, plan } = rowAt('390x844', 'both', 1, { names: 'solfege' });
  const strike = (...at) => at.map((i) => [white.at(i), { kind: 'strike', hand: 'L' }]);
  // Names that stand over their keys stay just above them.
  assert.ok(plan(strike(2, 8, 14)).every((flag) => flag.stand === layout.flag.tail && lean(flag) <= LEAN.good));
  // A chord on neighbouring keys at the end of the keyboard: there its flags can move one way only.
  const chord = strike(-3, -2, -1);
  const [flags, ok] = ['strike', 'ok'].map((kind) => plan(chord.map(([midi, mark]) => [midi, { ...mark, kind }]), { counts: { L: 2 } }));
  const [{ stand, size }] = flags;
  assert.ok(stand > layout.flag.tail + 10, `they stand ${stand} px above the keys`);
  assert.ok(flags.every((flag) => flag.stand === stand && lean(flag) <= LEAN.good), `pointers that lean ${flags.map(lean)}`);
  assert.ok(flags[0].height + stand + FLAG.badge <= panel.flags.h + TINY, 'with the room for a badge over them');
  assert.ok(size * CAP_HEIGHT >= CHORD_CAP - TINY, 'and the names are as large as before');
  assert.deepEqual(ok.map((flag) => ({ ...flag, kind: 'strike' })), flags, 'nothing moves when the keys are heard');
  // The names of held keys stand on the same line, a wrong key too.
  const more = plan([...chord, [white[2], { kind: 'hold', hand: 'L' }]]);
  assert.deepEqual(more.map((flag) => flag.stand), Array(4).fill(more[0].stand));
  assert.ok(more[0].stand > layout.flag.tail);

  // Where the row has no height to spare, the names of the chord give up size for it: to capitals of 40 px and no less.
  for (const window of ['360x640', '844x390', '667x375', '640x360']) {
    const low = rowAt(window, 'both', window === '360x640' ? 1 : 0, { names: 'solfege' });
    const keys = window === '360x640' ? [-3, -2, -1] : [-5, -4, -3, -2, -1];
    const [first] = low.plan(keys.map((i) => [low.white.at(i), { kind: 'strike', hand: 'L' }]));
    const cap = first.size * CAP_HEIGHT;
    assert.ok(cap >= flagFloorFor(...sizeOf(window)) - TINY && cap < CHORD_CAP - 0.5, `${window}: capitals of ${cap} px`);
    assert.ok(first.stand > low.layout.flag.tail && first.height + first.stand + FLAG.badge <= low.panel.flags.h + TINY, window);
  }

  // In letters no flag stands so far from its key: all of them stay where they are.
  const letters = rowAt('390x844', 'both', 1);
  const plain = letters.plan([-3, -2, -1].map((i) => [letters.white.at(i), { kind: 'strike', hand: 'L' }]), { counts: { L: 2 } });
  assert.ok(plain.every((flag) => flag.stand === letters.layout.flag.tail));
  // The names of the hand that is not practised stand just over their keys, whatever they are called.
  const other = rowAt('390x844', 'right', 1, { names: 'solfege' });
  const names = other.plan([-3, -2, -1].map((i) => [other.white.at(i), { kind: 'context', hand: 'L' }]));
  assert.deepEqual(names.map((flag) => `${flag.kind} ${flag.stand}`), Array(3).fill('context 7'));
});

test('planFlags: the widest names of a chord have as little air beside them as the Layout says, and stand side by side', () => {
  // The right hand's last chord before the Bridge has the widest names there are for four keys, three of them flats. The song opens with
  // four sharps when it is moved two half tones down.
  for (const [at, transpose, named] of [[718, 0, ['Solb', 'Sib', 'Reb', 'Solb']], [0, -2, ['Fa#', 'La#', 'Do#', 'Fa#']]]) {
    const { layout, display, panel } = rowAt('360x640', 'both', 0, { names: 'solfege', transpose });
    const { keys, names } = display.steps[at].R;
    assert.deepEqual(names, named);
    const [window] = display.windows;
    const flags = planFlags({
      layout, panel, low: window.list[window.at[at]].low, names: display.names,
      marks: new Map(keys.map((midi) => [midi, { kind: 'strike', hand: 'R' }])),
    });
    const pad = flagPadFor(layout, panel, names);
    assert.ok(pad < FLAG.padX, 'less air than a flag alone');
    assert.deepEqual(flags.map((flag) => flag.pad), Array(4).fill(pad));
    for (const flag of flags) {
      // (A pointer that lies flat takes the capitals down to 40 px, and no further.)
      assert.ok(Math.abs(flag.size - flagSizeFor(layout, panel, names)) < 0.1, `${flag.size} px where the Layout gives another size`);
      assert.ok(flag.size * CAP_HEIGHT >= 40 - TINY, `capitals of ${flag.size * CAP_HEIGHT} px`);
      assert.ok(Math.abs(flag.width - ((nameWidth(flag.name) + 2 * pad) * flag.size + 2 * FLAG.border)) < TINY);
    }
    for (let i = 1; i < 4; i++) assert.ok(flags[i].left >= flags[i - 1].left + flags[i - 1].width + FLAG.gap - TINY);
    assert.ok(flags[0].left >= -TINY && flags[3].left + flags[3].width <= panel.flags.w + TINY);
  }
});

test('planFlags: the count of a run stands beside the last flag of its hand', () => {
  const { white, plan } = rowAt('844x390');
  const marks = [
    [white[10], { kind: 'strike', hand: 'L' }], [white[12], { kind: 'strike', hand: 'L' }],
    [white[20], { kind: 'strike', hand: 'R' }], [white[22], { kind: 'strike', hand: 'R' }],
  ];
  const flags = plan(marks, { counts: { L: 3, R: 11 } });
  assert.deepEqual(flags.map((flag) => `${flag.slot} ${flag.count}`), ['Ls1 0', 'Ls2 3', 'Rs1 0', 'Rs2 11']);
  for (const flag of flags.filter((one) => one.count)) {
    assert.equal(flag.countSize, Math.min(40, Math.max(25, Math.round(flag.size * 0.36))), 'a count is 25 to 40 px');
  }
  // The room of a count is kept: the flag after it starts beyond the count's box.
  const tight = plan(marks.slice(1, 3).map(([, mark], i) => [white[10 + i], mark]), { counts: { L: 5 } });
  assert.ok(tight[1].left >= tight[0].left + tight[0].width + countBox(5, tight[0].countSize) + FLAG.gap - TINY);
  assert.deepEqual(plan(marks, { counts: { L: 1, R: 0 } }).map((flag) => flag.count), [0, 0, 0, 0], 'a count is shown from 2');
  assert.deepEqual(plan(marks).map((flag) => flag.count), [0, 0, 0, 0]);
  // A held key carries no count: the count goes with the keys that are struck.
  const held = plan([[white[10], { kind: 'hold', hand: 'L' }], [white[14], { kind: 'strike', hand: 'L' }]], { counts: { L: 4 } });
  assert.deepEqual(held.map((flag) => `${flag.kind} ${flag.count}`), ['hold 0', 'strike 4']);
});

test('planFlags: held keys are small bare names, context names smaller still and only on their own keyboard', () => {
  const { layout, display, panel, low, white, plan } = rowAt('390x844');
  const [hold, strike] = plan([[white[5], { kind: 'hold', hand: 'R' }], [white[11], { kind: 'strike', hand: 'R' }]]);
  assert.deepEqual([hold.kind, hold.slot, strike.kind, strike.slot], ['hold', 'Rh1', 'strike', 'Rs1']);
  assert.equal(hold.size, layout.flag.hold);
  assert.ok(hold.size >= MIN_TEXT && hold.size < strike.size);
  assert.ok(Math.abs(hold.width - (nameWidth(display.names[white[5]]) * hold.size + 4)) < TINY, 'the bare name and 2 px at each side');
  assert.ok(hold.height < strike.height);
  assert.deepEqual(hold.foot, keyTop(white[5], low, panel.keyW));
  // Context marks get nothing on the keyboard of a practised hand, nor on a keyboard both hands share.
  assert.deepEqual(plan([[white[5], { kind: 'context', hand: 'L' }]]), []);
  const shared = rowAt('1440x900', 'right');
  assert.equal(shared.panel.hand, 'B');
  assert.deepEqual(shared.plan([[shared.white[5], { kind: 'context', hand: 'L' }]]), [], 'no names of the other hand on a shared keyboard');

  // The keyboard of the hand that is not practised: its names, bare, never large, never under 25 px.
  const other = rowAt('390x844', 'right', 1);
  assert.equal(other.panel.hand, 'L');
  assert.equal(other.panel.context, true);
  const names = other.plan([[other.white[4], { kind: 'context', hand: 'L' }], [other.white[6], { kind: 'context', hand: 'L' }]]);
  assert.deepEqual(names.map((flag) => `${flag.kind} ${flag.slot}`), ['context Lc1', 'context Lc2']);
  for (const flag of names) {
    assert.ok(flag.size >= MIN_TEXT && flag.size <= other.layout.flag.hold, `a context name of ${flag.size} px`);
    assert.ok(flag.height + other.layout.flag.tail <= other.panel.flags.h + TINY, 'it stands in the row the Layout gives');
  }
  // A wrong key shown with the practised hand is not this keyboard's to flag.
  assert.deepEqual(other.plan([[other.white[4], { kind: 'wrong', hand: 'R' }]]), []);
  // Where the row is too low for a 25 px name there are no names at all.
  const low2 = { ...other.panel, flags: { ...other.panel.flags, h: 30 } };
  assert.deepEqual(
    planFlags({
      layout: other.layout, panel: low2, low: other.low, names: other.display.names,
      marks: new Map([[other.white[4], { kind: 'context', hand: 'L' }]]),
    }),
    [],
  );
});

test('planFlags: a wrong key is flagged where it was heard, with an arrow towards the key that was wanted', () => {
  const { layout, display, panel, white, plan } = rowAt('844x390');
  const target = white[20];
  const above = plan([[target, { kind: 'strike', hand: 'R' }], [white[26], { kind: 'wrong', hand: 'R' }]]);
  assert.deepEqual(above.map((flag) => `${flag.kind} ${flag.slot} ${flag.way}`), ['strike Rs1 0', 'wrong Rw1 -1']);
  const wrong = above[1];
  assert.equal(wrong.size, layout.flag.wrong);
  assert.equal(wrong.name, display.names[white[26]]);
  const em = 0.5 + 0.1 + nameWidth(wrong.name) + 2 * 0.2;
  assert.ok(
    Math.abs(wrong.width - (em * wrong.size + 2 * FLAG.border)) < TINY,
    'the cross, a gap, the name and the padding of an eight-sided sign',
  );
  assert.ok(wrong.left - arrowRoom(wrong.size) >= above[0].left + above[0].width + FLAG.gap - TINY, 'room for the arrow between the two');
  const below = plan([[target, { kind: 'strike', hand: 'R' }], [white[14], { kind: 'wrong', hand: 'R' }]]);
  assert.deepEqual(below.map((flag) => `${flag.kind} ${flag.way}`), ['wrong 1', 'strike 0']);
  // The arrow points at the nearest key that is wanted, not at the nearest flag.
  const between = plan([
    [white[10], { kind: 'strike', hand: 'L' }], [white[13], { kind: 'wrong', hand: 'L' }], [white[30], { kind: 'strike', hand: 'R' }],
  ]);
  assert.deepEqual(between.map((flag) => flag.way), [0, -1, 0]);
  // Nothing is wanted: no arrow.
  assert.deepEqual(plan([[white[14], { kind: 'wrong', hand: 'R' }]]).map((flag) => flag.way), [0]);

  // A wrong key the keyboard does not show: its flag stands at that end of the row and points at the corner.
  const rowW = panel.flags.w;
  const far = plan([
    [target, { kind: 'strike', hand: 'R' }], [PIANO.high, { kind: 'wrong', hand: 'R' }], [PIANO.low, { kind: 'wrong', hand: 'R' }],
  ]);
  assert.deepEqual(far.map((flag) => `${flag.kind} ${flag.beyond} ${flag.way}`), ['wrong -1 1', 'strike 0 0', 'wrong 1 -1']);
  assert.deepEqual(far.map((flag) => flag.slot), ['Rw1', 'Rs1', 'Rw2']);
  assert.ok(Math.abs(far[0].left) < TINY && Math.abs(far[2].left + far[2].width - rowW) < TINY, 'at the ends of the row');
  assert.deepEqual(far[0].foot, [0, 5]);
  assert.deepEqual(far[2].foot, [rowW - 5, rowW]);
  // With the tab at that end, flag and pointer keep clear of it.
  const tabbed = plan([[target, { kind: 'strike', hand: 'R' }], [PIANO.low, { kind: 'wrong', hand: 'R' }]], { edge: 'left' });
  assert.ok(Math.abs(tabbed[0].left - TAB_ROOM) < TINY);
  assert.deepEqual(tabbed[0].foot, [TAB_ROOM, TAB_ROOM + 5]);
  const tabbedRight = plan([[white[white.length - 1], { kind: 'strike', hand: 'R' }]], { edge: 'right' });
  assert.ok(
    Math.abs(tabbedRight[0].left + tabbedRight[0].width - (rowW - TAB_ROOM)) < TINY,
    'the flag of the last key stands beside the tab',
  );
});

test('planFlags: wrong keys come in beside the chord, and do not push it off its keys', () => {
  const { layout, panel, white, plan, beside } = rowAt('390x844');
  const chord = [7, 9, 11].map((i) => [white[i], { kind: 'strike', hand: 'R' }]);
  const wrongAt = (...at) => at.map((i) => [white[i], { kind: 'wrong', hand: 'R' }]);
  const held = [white[3], { kind: 'hold', hand: 'R' }];
  const asked = plan([...chord, held]);
  assert.deepEqual(asked.map((flag) => flag.kind), ['hold', 'strike', 'strike', 'strike']);
  const names = asked[1].size;

  for (const wrong of [wrongAt(8), wrongAt(8, 12), wrongAt(6, 8, 10, 12)]) {
    const flags = plan([...chord, held, ...wrong], { counts: { R: 2 } });
    const signs = flags.filter((flag) => flag.kind === 'wrong');
    const what = `${wrong.length} wrong keys`;
    assert.equal(flags.some((flag) => flag.kind === 'hold'), false, `${what}: the names of held keys make way`);
    assert.ok(signs.length >= 1, `${what}: one of them is named whatever happens`);
    assert.ok(signs.every((flag) => flag.size === signs[0].size && flag.size >= 32), `${what}: in one size`);
    const more = signs.reduce((sum, flag) => sum + flag.count, 0);
    assert.equal(more, wrong.length - signs.length, `${what}: ${signs.length} named, and ${more} more`);
    const strikes = flags.filter((flag) => flag.kind === 'strike');
    assert.equal(strikes.length, 3);
    assert.ok(strikes.every((flag) => flag.size >= 0.75 * names - 0.1), `${what}: the names of the chord shrink to ${strikes[0].size} px`);
    assert.ok(beside(flags) <= BESIDE + layout.flag.tail + TINY, `${what}: a key lies ${beside(flags)} px beside its flag`);
  }
  // It is a quarter of what the names were before, also where a held name had moved them to a better place over their keys: it
  // goes, and without it they have to be smaller to stand as near to them.
  const piece = chartOf({ key: [-5, false], R: 'A6:24 F4+Ab4+Db5:72', L: 'E1:12 C4:84' });
  for (const [width, height] of [[1440, 900], [1280, 720], [1024, 768]]) {
    const view = layoutFor(width, height, { ...chartFacts(piece), names: 'solfege' });
    const display = buildDisplay(piece, view, { names: 'solfege' });
    const [one] = view.panels;
    const { list, at } = display.windows[0];
    const keys = [[60, { kind: 'hold', hand: 'L' }], ...[65, 68, 73].map((midi) => [midi, { kind: 'strike', hand: 'R' }])];
    const [before, now] = [keys, [...keys, [74, { kind: 'wrong', hand: 'R' }]]].map((marks) => planFlags({
      layout: view, panel: one, low: list[at[at.length - 1]].low, marks: new Map(marks), names: display.names,
    }).find((flag) => flag.kind === 'strike').size);
    assert.ok(now < before && now >= 0.75 * before - TINY, `${width}x${height}: names of ${before} px shrink to ${now} px`);
  }
  // The size that the other keyboard's wrong flags have is taken over.
  const small = plan([...chord, ...wrongAt(8)], { wrongSize: 33 }).find((flag) => flag.kind === 'wrong');
  assert.equal(small.size, 33);
  assert.ok(layout.flag.wrong > 33);

  // On every screen the wrong keys without a flag are counted, over the flag of the one nearest to a key that is wanted.
  for (const size of SIZES) {
    const row = rowAt(size);
    const last = row.white.length - 1;
    const mark = (kind, at) => at.map((i) => [row.white[i], { kind, hand: 'R' }]);
    for (const [nearest, ...others] of [[2, 0, 1], [last - 2, last - 1, last]]) {
      const from = nearest < 3 ? 3 : last - 7;
      const crowd = row.plan([...mark('strike', [from, from + 2, from + 4]), ...mark('wrong', [nearest, ...others])]);
      const many = crowd.filter((flag) => flag.kind === 'wrong');
      assert.ok(many.length >= 1, `${size}: none of three is named`);
      assert.deepEqual(
        many.filter((flag) => flag.count).map((flag) => [flag.midi, flag.count, flag.countAt]),
        many.length < 3 ? [[row.white[nearest], 3 - many.length, 0]] : [], size,
      );
      const { height, countSize } = many.find((flag) => flag.midi === row.white[nearest]);
      const room = row.panel.flags.h - row.layout.flag.tail - height;
      assert.ok(CAP_HEIGHT * countSize + 6 <= room, `${size}: figures of ${CAP_HEIGHT * countSize} px in ${room} px over the flag`);
    }
  }
});

test('planFlags: in a row that is too full, what matters least gives way first and the names last', () => {
  const { layout, panel, white, plan } = rowAt('360x640');
  const rowW = panel.flags.w;
  const fits = (flags) => {
    for (let i = 0; i < flags.length; i++) {
      const before = roomAt(-1, flags[i]);
      const after = roomAt(1, flags[i]);
      const from = i ? flags[i - 1].left + flags[i - 1].width + roomAt(1, flags[i - 1]) + FLAG.gap : 0;
      assert.ok(flags[i].left - before >= from - TINY, `flag ${i} begins ${from - flags[i].left + before} px too early`);
      if (i === flags.length - 1) assert.ok(flags[i].left + flags[i].width + after <= rowW + TINY, 'the row ends inside the panel');
    }
  };
  const chord = (count) => Array.from({ length: count }, (_, i) => [white[3 + 2 * i], { kind: 'strike', hand: 'R' }]);
  const asked = (count) => flagSizeFor(layout, panel, chord(count).map(([midi]) => plan([[midi, { kind: 'strike', hand: 'R' }]])[0].name));

  // Three names and a count: all of it fits.
  const three = plan(chord(3), { counts: { R: 4 } });
  fits(three);
  assert.deepEqual(three.map((flag) => flag.count), [0, 0, 4]);
  assert.ok(three.every((flag) => flag.size === asked(3)));

  // Four names, a count, a held key and a wrong key in a row of a phone: the names keep the size the Layout
  // gave them (or its promise at the least), and what is less than a name is what goes.
  const promise = Math.max(layout.flag.min, flagFloorFor(layout.width, layout.height) / CAP_HEIGHT);
  const both = [[white[1], { kind: 'hold', hand: 'R' }], [white[15], { kind: 'wrong', hand: 'R' }]];
  const full = plan([...chord(4), ...both], { counts: { R: 6 } });
  fits(full);
  const names = full.filter((flag) => flag.kind === 'strike');
  assert.equal(names.length, 4, 'every key to strike keeps its flag');
  for (const flag of names) {
    assert.ok(flag.size >= Math.min(asked(4), promise) - 0.1, `a name of ${flag.size} px, under the promise of ${promise}`);
  }
  const wrong = full.find((flag) => flag.kind === 'wrong');
  if (wrong) assert.ok(wrong.size >= layout.flag.min && wrong.size <= layout.flag.wrong);
  else assert.ok(names.every((flag) => flag.size === asked(4)), 'without the wrong flag the names are as they were');

  // On the narrowest phone six of the widest names are too wide beside the tab even at their least size: they give up air, no more
  // than it takes, and stay in the row.
  const narrow = rowAt('320x480', 'both', 0, { names: 'solfege' });
  const flats = [42, 54, 66, 70, 73, 78].map((midi) => [midi, { kind: 'strike', hand: midi < 60 ? 'L' : 'R' }]);
  for (const edge of ['left', 'right']) {
    const { from, to } = endsOf(narrow.panel, edge);
    const close = narrow.plan(flats, { edge });
    assert.ok(close.every(({ size, pad }) => size === MIN_TEXT && pad === close[0].pad && pad < FLAG.padX && pad >= TIGHT_PAD));
    assert.ok(Math.abs(close[0].left - from) < 0.01 && Math.abs(close[5].left + close[5].width - to) < 0.01, `${edge}: the row is full`);
  }

  // A row nothing can save (eight names): the names shrink together, never under the least the Layout allows,
  // and the row starts at its beginning.
  const eight = plan(chord(8));
  assert.equal(eight.length, 8);
  assert.ok(eight.every((flag) => flag.size >= layout.flag.min - TINY && flag.size === eight[0].size));
  assert.ok(eight[0].left >= -TINY);
});

test('planFlags: the number of the finger stands over the beginning of every name to strike in a row, or of none', (t) => {
  const chart = tools.chart('both');
  // From the upper edge of a block to a px over the capitals of its name.
  const clear = (size) => FLAG.border + (FLAG.padY + NAME_HEIGHT - CAP_HEIGHT) * size - 1;
  const seen = { rows: 0, without: 0, tallest: new Set(), beside: Infinity };
  for (const names of ['letters', 'solfege']) {
    for (const size of ['320x568', '390x844', '740x360', '1280x720']) {
      const [width, height] = sizeOf(size);
      walk(chart, width, height, { names }, ({ layout, display, panel, at, step, next, window, shown, mine, practised, shows }) => {
        if (!panel.flags.h) return;
        const keys = [...(step.L ? step.L.keys : []), ...(step.R ? step.R.keys : [])];
        const verdicts = [null, { kind: 'building', have: keys.slice(0, 1) }, { kind: 'unsure', have: keys.slice(1, 2), missing: keys.slice(2) }];
        for (const verdict of verdicts.slice(0, at % 5 ? 1 : 3)) {
          const marks = keyMarks({ step, next, verdict, hands: shown, practised, shows });
          const edge = edgeSide(next, mine, window.low, window.count);
          const counts = Object.fromEntries(mine.map((hand) => [hand, step[hand] ? step[hand].run.length - step[hand].run.index : 0]));
          const input = { layout, panel, low: window.low, marks, names: display.names, counts, edge };
          const where = `${names} ${size} step ${at} ${panel.hand} ${verdict ? verdict.kind : ''}`;
          const plain = planFlags(input);
          assert.ok(plain.every(({ number }) => number === null), `${where}: none is asked for`);
          const row = plain.filter(isStrike);
          const room = Math.floor(Math.min(
            FLAG.badge + clear(layout.flag.single), ...row.map((flag) => panel.flags.h - flag.stand - flag.height + clear(flag.size)),
          ));
          const tall = Math.min(18, Math.floor(0.75 * (room - 4)));
          for (const numeral of [11, 14, 18]) {
            const flags = planFlags({ ...input, numeral });
            assert.deepEqual(flags.map((flag) => ({ ...flag, number: null })), plain, `${where}: nothing else of a flag depends on it`);
            const numbered = flags.filter(({ number }) => number);
            const strikes = flags.filter(({ kind }) => kind === 'strike');
            assert.deepEqual(numbered, tall >= numeral ? strikes : [], `${where}: ${tall} px on the flags for ${numeral} on the keys`);
            seen.rows += 1;
            if (strikes.length && !numbered.length) seen.without += 1;
            for (const { name, size: of, pad, number, stand, height: block } of numbered) {
              const { box, numeral: drawn, top } = number;
              assert.deepEqual([drawn, box], [tall, Math.ceil(tall / 0.75) + 4], where);
              assert.ok(Math.abs(top - (clear(of) - box)) <= 0.1, `${where}: ${name} begins at ${top}`);
              assert.ok(panel.flags.h - stand - block + top >= -TINY, `${where}: it leaves the row`);
              // A flat or a sharp stands higher than the capitals, and beside the number.
              const letters = name.replace(/[b#]+$/, '');
              seen.tallest.add(drawn);
              if (letters !== name) seen.beside = Math.min(seen.beside, FLAG.border + (pad + nameWidth(letters)) * of - (box - 2));
            }
          }
        }
      });
    }
  }
  assert.ok(seen.rows > 20000 && seen.without > 1000, JSON.stringify(seen));
  assert.ok(seen.beside > 0, `${seen.beside} px between a number and the flat of its name`);
  t.diagnostic(`${seen.rows} rows, ${seen.without} without numbers, ${[...seen.tallest].sort((a, b) => a - b)} px high, ` +
    `${Math.round(seen.beside * 10) / 10} px from a number to the flat of its name`);
});

test('tailPoints: the pointer runs from the block into its key', () => {
  const tail = 9;
  const numbers = (points) => points.split(' ').map((pair) => pair.split(',').map(Number));
  const flag = { kind: 'strike', size: 60, left: 100, width: 60, height: 70, foot: [124, 132], beyond: 0, stand: tail };
  const drawn = tailPoints(flag);
  assert.equal(drawn.stem, null);
  const [topLeft, topRight, right, rightOn, leftOn, left] = numbers(drawn.fill);
  assert.ok(topLeft[1] < 0 && topRight[1] < 0, 'it starts inside the block, so that block and pointer are one shape');
  assert.ok(topLeft[0] >= 7 && topRight[0] <= flag.width - 7, 'between the corners of the block');
  assert.deepEqual([left, right], [[24, tail + 2], [32, tail + 2]], 'its sides end on the stretch of its key, in the edge of the keyboard');
  assert.deepEqual([leftOn, rightOn], [[24, tail + 6], [32, tail + 6]], 'and its colour runs on into the key');
  assert.ok(topRight[0] - topLeft[0] > right[0] - left[0], 'wider at the block than at the key');
  assert.ok(Math.abs((topLeft[0] + topRight[0]) / 2 - 28) < 0.11, 'straight over its key when the block is');
  // The outline lies under the colour, along its sides: from the foot of the block down to the key and up again.
  const edge = numbers(drawn.edge);
  assert.equal(edge.length, 4);
  assert.deepEqual([edge[1], edge[2]], [left, right]);
  for (const [point, from, to] of [[edge[0], topLeft, left], [edge[3], topRight, right]]) {
    assert.equal(point[1], 0);
    const share = -from[1] / (to[1] - from[1]);
    assert.ok(Math.abs(point[0] - from[0] - share * (to[0] - from[0])) < 0.16, `the outline starts at ${point}, beside the pointer`);
  }

  // A flag pushed far from its key: the pointer leans, and still leaves the block inside its corners.
  const leaning = numbers(tailPoints({ ...flag, foot: [300, 308] }).fill);
  assert.ok(leaning[1][0] <= flag.width - 7 + TINY && leaning[0][0] >= 7);
  assert.deepEqual(leaning[2], [208, tail + 2]);
  // A key beyond the end of the keyboard: there is no key there for the colour to run into.
  assert.equal(numbers(tailPoints({ ...flag, foot: [155, 160], beyond: 1 }).fill).length, 4);
  // The cut corners of a wrong key's sign are kept clear.
  const cut = numbers(tailPoints({ ...flag, kind: 'wrong', size: 44, width: 90, foot: [0, 5] }).fill);
  assert.ok(cut[0][0] >= 0.24 * 44 + 7 - 0.11, `the pointer leaves the sign at ${cut[0][0]}, inside its cut corner`);
  // A bare name has a line from its middle to its key.
  const stem = tailPoints({ kind: 'hold', size: 33, left: 50, width: 30, height: 38, foot: [80, 90], stand: tail });
  assert.deepEqual(stem, { fill: '', edge: '', stem: [15, 0, 35, tail + 5] });
  assert.deepEqual(
    tailPoints({ kind: 'context', size: 25, left: 0, width: 20, height: 24, foot: [6, 14], stand: tail }).stem,
    [10, 0, 10, tail + 5],
  );
});

test('askedNear: a finger means the key that is asked for when it lands within half a fingertip of it', () => {
  const picture = { low: whiteIndex(60), keyW: 16, keyH: 60 };
  const box = (midi) => keyBox(midi, picture.low, picture.keyW, picture.keyH);
  const near = (x, y, ...asked) => askedNear({ x, y }, asked, picture);
  const black = box(61); // C sharp, a key less than 10 px wide
  assert.equal(near(black.centre, 10, 61), 61, 'on it');
  assert.equal(near(black.x - 11, 10, 61), 61, 'beside it');
  assert.equal(near(black.x - 13, 10, 61), null, 'too far');
  assert.equal(near(black.centre, black.h + 11, 61), 61, 'under it, on the white keys');
  assert.equal(near(black.centre, black.h + 13, 61), null);
  assert.equal(near(black.x - 9, black.h + 9, 61), null, 'the distance is measured across the corner');
  // Of two that are asked for the nearer.
  assert.equal(near(black.x + 1, 10, 60, 61), 61);
  assert.equal(near(box(60).x + 2, 40, 60, 61), 60);
  // Between the black keys a white key is as narrow as it looks: a finger on the black one beside it is not on it.
  const [from] = keyTop(62, picture.low, picture.keyW);
  assert.equal(near(from - 6, 10, 62), 62);
  assert.equal(near(from - 13, 10, 62), null, 'though the key is wider at the front');
  assert.equal(near(from - 13, 50, 62), 62);
  // Nothing is asked: the finger means the key it is on, which is for the caller to say.
  assert.equal(near(20, 20), null);
});

test('createKeys is only made in a page: the module itself touches nothing when it is imported', () => {
  assert.equal(typeof createKeys, 'function');
  assert.equal(typeof globalThis.document, 'undefined');
});

// ------------------------------------------------------------------------------------------- every step of a whole song

// Calls `visit` for every keyboard at every step of a chart laid out for a window. `names`: what the notes are called; `sheet`:
// whether the keyboards stand under a sheet of music.
function walk(chart, width, height, { screenKeys = false, names = 'letters', sheet = false }, visit) {
  const staves = sheet && { score: 'staff', staff: scoreFacts(chart), scoreFor };
  const layout = layoutFor(width, height, { ...chartFacts(chart), screenKeys, names, ...staves });
  const display = buildDisplay(chart, layout, { names });
  const practised = practisedOf(display);
  const count = display.steps.length;
  for (let at = 0; at < count; at++) {
    const step = display.steps[at];
    const next = at + 1 < count ? display.steps[at + 1] : null;
    const windows = display.windows.map((plan) => plan.list[plan.at[at]]);
    const shows = (hand, midi) => practised.includes(hand) && layout.panels.some((panel, index) => {
      const { x, w } = keyBox(midi, windows[index].low, 1);
      return [hand, 'B'].includes(panel.hand) && x >= 0 && x + w <= windows[index].count;
    });
    layout.panels.forEach((panel, index) => {
      const shown = panel.hand === 'B' ? ['L', 'R'] : [panel.hand];
      const mine = shown.filter((hand) => practised.includes(hand));
      visit({ layout, display, panel, index, at, step, next, window: windows[index], shown, mine, practised, shows });
    });
  }
  return { layout, display };
}

// What a keyboard has to mark at a step, said as the sets they are: the keys its practised hands strike, the
// keys they still hold, the keys they strike next, and the keys of the hand that is not practised.
function wanted({ step, next, shown, mine }) {
  const strike = new Map();
  const hold = new Map();
  const after = new Map();
  for (const hand of mine) {
    for (const key of step[hand] ? step[hand].keys : []) strike.set(key, hand);
    for (const key of step.holds[hand]) hold.set(key, hand);
    for (const key of next && next[hand] ? next[hand].keys : []) after.set(key, hand);
  }
  const context = new Map();
  for (const hand of shown) if (!mine.includes(hand)) for (const key of step.context) context.set(key, hand);
  return { strike, hold, after, context };
}

// Checks a row of flags against what must hold of any row; adds what is wrong to `problems`.
function checkRow({ layout, panel, window }, flags, edge, where, problems) {
  const rowW = panel.flags.w;
  const { from, to } = endsOf(panel, edge);
  const say = (text) => problems.push(`${where}: ${text}`);
  flags.forEach((flag, i) => {
    const before = roomAt(-1, flag);
    const after = roomAt(1, flag);
    const least = i ? flags[i - 1].left + flags[i - 1].width + roomAt(1, flags[i - 1]) + FLAG.gap : from;
    if (i === 0 && flag.left - before < from - TINY) say(`${flag.slot} begins ${from - flag.left + before} px outside the row`);
    if (i > 0 && flag.left - before < least - TINY) say(`${flag.slot} covers ${flags[i - 1].slot} by ${least - flag.left + before} px`);
    // Six names of Do Re Mi at their least are longer than the row of the smallest window: that chord ends outside it, and still on
    // the screen.
    const hopeless = flags[0].left === from && flags.every((one) => one.size <= layout.flag.min);
    const end = hopeless ? layout.width - panel.flags.x : to;
    if (i === flags.length - 1 && flag.left + flag.width + after > end + TINY) {
      say(`${flag.slot} ends ${flag.left + flag.width + after - to} px outside the row`);
    }
    const badge = flag.kind === 'hold' || flag.kind === 'context' || flag.kind === 'wrong' ? 0 : FLAG.badge;
    if (flag.height + flag.stand + badge > panel.flags.h + TINY) {
      say(`${flag.slot} is ${flag.height + flag.stand + badge} px tall in a row of ${panel.flags.h}`);
    }
    // All flags of a row stand on one line. In syllables it is higher where a pointer would lie flat, and no higher than it
    // takes.
    const line = panel.context ? 7 : layout.flag.tail;
    const lean = Math.max(...flags.map(leanOf)) + 0.1; // the points of a pointer are rounded to a tenth of a px
    const good = panel.context || layout.facts.names === 'letters' ? 0 : Math.ceil(lean / LEAN.good);
    if (flag.stand !== flags[0].stand || flag.stand < line || flag.stand > Math.max(line, good)) {
      say(`${flag.slot} stands ${flag.stand} px above the keys, where ${line} px is usual and a good pointer needs ${good}`);
    }
    if (flag.size < MIN_TEXT - TINY) say(`${flag.slot} is set at ${flag.size} px`);
    if (flag.count && flag.countSize < MIN_TEXT) say(`the count of ${flag.slot} is set at ${flag.countSize} px`);
    if (flag.beyond === 0) {
      const top = keyTop(flag.midi, window.low, panel.keyW);
      if (Math.abs(flag.foot[0] - top[0]) > TINY || Math.abs(flag.foot[1] - top[1]) > TINY) {
        say(`the pointer of ${flag.slot} misses its key`);
      }
      if (flag.foot[0] < -TINY || flag.foot[1] > rowW + TINY) say(`the pointer of ${flag.slot} ends outside the keyboard`);
    } else if (flag.foot[0] < from - TINY || flag.foot[1] > to + TINY) {
      say(`the pointer of ${flag.slot} ends outside the row`);
    }
  });
}

// What a row of flags takes, px: every block with what stands beside it, and the gaps.
const takenBy = (flags) => flags.reduce((sum, flag) => sum + roomAt(-1, flag) + flag.width + roomAt(1, flag) + FLAG.gap, -FLAG.gap);

// How far from the middle of its flag the farthest key to strike has to lie, px, wherever the flags stand: in the order of their
// keys, a gap apart at the least, between the ends of the row. `spare`: px of the way that do not count for a flag.
function forcedOf(flags, { from, to }, centreOf, spare = () => 0) {
  const taken = takenBy(flags);
  let before = 0;
  const own = [];
  for (const flag of flags) {
    const at = before + roomAt(-1, flag) + flag.width / 2; // of its middle, when all of them stand side by side
    before = at + flag.width / 2 + roomAt(1, flag) + FLAG.gap;
    if (isStrike(flag) && !flag.beyond) own.push({ at, key: centreOf(flag.midi), free: spare(flag) });
  }
  return Math.max(0, ...own.flatMap((one, i) => [
    from + one.at - one.key - one.free,
    one.key - (to - taken + one.at) - one.free,
    ...own.slice(i + 1).map((other) => (other.at - one.at - (other.key - one.key) - one.free - other.free) / 2),
  ]));
}

// How far a flag's pointer leans on its way from the block to the key, px. A bare name has a line for a pointer.
function leanOf(flag) {
  if (flag.kind === 'hold' || flag.kind === 'context') return 0;
  const [topLeft, topRight, right, ...more] = tailPoints(flag).fill.split(' ').map((pair) => pair.split(',').map(Number));
  return Math.abs((topLeft[0] + topRight[0] - right[0] - more.pop()[0]) / 2);
}

// How thick the colour of a flag's pointer is where it is thinnest, px: the width of its end times the sine of the angle
// its flatter side has there.
function thickness(flag) {
  const [topLeft, topRight, right, , , left] = tailPoints(flag).fill.split(' ').map((pair) => pair.split(',').map(Number));
  const sine = (a, b) => Math.abs(b[1] - a[1]) / Math.hypot(b[0] - a[0], b[1] - a[1]);
  return (right[0] - left[0]) * Math.min(sine(topLeft, left), sine(topRight, right));
}

// One choice of hands at one size: every step, as it is asked and under every verdict there is.
function checkChart(hands, size, { screenKeys = false, names: called = 'letters', transpose = 0, sheet = false } = {}) {
  const chart = tools.chart(hands, transpose);
  const [width, height] = sizeOf(size);
  const problems = [];
  const seen = {
    steps: 0, rows: 0, strikes: 0, flags: 0, holds: 0, counts: 0, tabs: 0, beyond: 0, wrongRows: 0, wrongShrunk: 0, wrongLeftOut: 0,
    leastName: Infinity, leastChord: Infinity, farthest: 0, strayed: 0, thinnest: Infinity, besideWrong: 0, countsLeftOut: 0,
    holdsLeftOut: 0, higher: 0, flattest: 0, unflagged: Infinity, uncounted: Infinity,
  };
  const syllables = called === 'solfege';
  const promised = sheet ? MIN_TEXT * CAP_HEIGHT : flagFloorFor(width, height);
  walk(chart, width, height, { screenKeys, names: called, sheet }, (ctx) => {
    const { layout, display, panel, at, step, next, window, shown, mine, practised, shows } = ctx;
    const where = `${hands} ${size}${screenKeys ? ' keys' : ''} ${called} step ${at} ${panel.hand}`;
    const say = (text) => problems.length < 12 && problems.push(`${where}: ${text}`);
    const want = wanted(ctx);
    seen.steps += 1;

    // ---- the marks: exactly the step's
    const waiting = { kind: 'waiting', have: [], missing: [...want.strike.keys()], wrong: [] };
    const marks = keyMarks({ step, next, verdict: waiting, hands: shown, practised, shows });
    const marked = (kind) => [...marks].filter(([, mark]) => mark.kind === kind).map(([midi]) => midi).sort((a, b) => a - b);
    const sorted = (keys) => [...keys].sort((a, b) => a - b);
    assert.deepEqual(marked('strike'), sorted(want.strike.keys()), `${where}: the keys to strike`);
    assert.deepEqual(marked('hold'), sorted([...want.hold.keys()].filter((key) => !want.strike.has(key))), `${where}: the keys still held`);
    assert.deepEqual(
      marked('next'),
      sorted([...want.after.keys()].filter((key) => !want.strike.has(key) && !want.hold.has(key))),
      `${where}: the keys of the next step`,
    );
    const others = [...want.context.keys()].filter((key) => !want.strike.has(key) && !want.hold.has(key) && !want.after.has(key));
    assert.deepEqual(marked('context'), sorted(others), `${where}: the keys of the other hand`);
    assert.equal(
      marks.size,
      marked('strike').length + marked('hold').length + marked('next').length + marked('context').length,
      `${where}: nothing else`,
    );
    for (const [midi, mark] of marks) {
      const hand = { strike: want.strike, hold: want.hold, next: want.after, context: want.context }[mark.kind].get(midi);
      if (mark.hand !== hand) say(`key ${midi} is marked for the ${mark.hand} hand, and is the ${hand} hand's`);
    }

    // ---- the flags of the step as it is asked. Under a low sheet a practised hand can have no row for them: the part plans
    // none then, and the keys alone say what the step is.
    if (!panel.flags.h && !panel.context) return;
    const edge = panel.context ? null : edgeSide(next, mine, window.low, window.count);
    const ends = endsOf(panel, edge);
    const counts = {};
    for (const hand of mine) counts[hand] = step[hand] ? step[hand].run.length - step[hand].run.index : 0;
    const ask = (verdictMarks) => planFlags({ layout, panel, low: window.low, marks: verdictMarks, names: display.names, counts, edge });
    const flags = ask(marks);
    seen.rows += 1;
    seen.flags += flags.length;
    if (edge) seen.tabs += 1;
    checkRow(ctx, flags, edge, where, problems);
    if (!panel.flags.h) return;

    if (panel.context) {
      // The hand that is not practised: its names small and bare, or none.
      if (flags.some((flag) => flag.kind !== 'context')) say('a context keyboard flags something else than context names');
      if (flags.some((flag) => flag.size > layout.flag.hold + TINY)) say('a context name is set larger than a held name');
      if (flags.length && flags.length !== marked('context').length) {
        say(`${flags.length} context names for ${marked('context').length} keys`);
      }
      return;
    }
    if (flags.some((flag) => flag.kind === 'context')) say('the keyboard of a practised hand names keys of the other hand');
    const names = flags.filter((flag) => flag.kind === 'strike');
    seen.strikes += names.length;
    assert.deepEqual(
      names.map((flag) => flag.midi),
      marked('strike'),
      `${where}: one flag for every key to strike, in the order of the keys`,
    );
    for (const flag of flags) {
      if (flag.name !== display.names[flag.midi] || !flag.name) say(`${flag.slot} names key ${flag.midi} "${flag.name}"`);
    }
    const centreOf = (midi) => keyBox(midi, window.low, panel.keyW).centre;
    const beside = besideOf(flags, centreOf);
    const chord = names.map((flag) => flag.name);
    const pad = flagPadFor(layout, panel, chord);
    const em = chord.reduce((sum, name) => sum + nameWidth(name) + 2 * pad, 0);
    const given = names.length ? flagSizeFor(layout, panel, chord) : 0;
    // What the names, the held names and the counts want of the row, one after the other: when it is too short for all of them, the
    // counts go first, then the held names, and only then do the names shrink.
    const forNames = names.length ? em * given + names.length * (2 * FLAG.border + FLAG.gap) - FLAG.gap : 0;
    const heldNames = marked('hold').map((midi) => heldWidth(display.names[midi], layout.flag.hold) + FLAG.gap);
    const forHolds = heldNames.reduce((sum, width) => sum + width, forNames);
    const countSize = Math.min(40, Math.max(MIN_TEXT, Math.round(given * 0.36)));
    const forCounts = mine.reduce((sum, hand) => sum + (step[hand] && counts[hand] >= 2 ? countBox(counts[hand], countSize) : 0), forHolds);
    if (names.length) {
      const [{ size }] = names;
      if (names.some((flag) => flag.size !== size)) say('the names of a chord have different sizes');
      if (size > given + TINY || (names.length === 1 && size !== given)) say(`a name is set at ${size} px where the Layout gives ${given}`);
      if (size * CAP_HEIGHT < promised - TINY) say(`capitals of ${size * CAP_HEIGHT} px, under the ${promised} px the Layout promises`);
      // A chord gives up size only for its flags to stand over their keys, and only down to capitals of CHORD_CAP px; or because
      // the row, which the tab makes shorter, is full.
      const least = Math.min(given * CAP_HEIGHT, CHORD_CAP);
      const flat = Math.max(...names.map((flag) => leanOf(flag) / (flag.stand + 2)));
      const full = forNames > ends.to - ends.from && takenBy(names) > ends.to - ends.from - HALVED * em;
      // (In syllables more, where a pointer would still lie flat: the size is the largest at which none does.)
      if (names.length > 1 && size * CAP_HEIGHT < least - TINY && !full && !(syllables && flat > LEAN.most - 0.5)) {
        say(`the capitals of a chord shrink to ${size * CAP_HEIGHT} px`);
      }
      if (syllables && names.length > 1 && flat > LEAN.most + 0.1 && size * CAP_HEIGHT > LEAN.cap + 0.1) {
        say(`a pointer leans ${flat} to one, and the names are still ${size} px`);
      }
      seen.flattest = Math.max(seen.flattest, flat);
      if (names[0].stand > layout.flag.tail) seen.higher += 1;
      if (names.length > 1 && beside > BESIDE + TINY && size * CAP_HEIGHT > least + 0.1) {
        say(`a key lies ${beside} px beside its flag, and the names are still ${size} px`);
      }
      if (size < given - TINY && beside < BESIDE - HALVED * em && !full && !(flat > LEAN.most - 0.5)) {
        say(`the names shrink to ${size} px, and stand ${beside} px beside their keys`);
      }
      seen.leastName = Math.min(seen.leastName, size);
      if (names.length > 1) seen.leastChord = Math.min(seen.leastChord, size * CAP_HEIGHT);
      // Where the row is so full that one flag at least has to be so far off, no limit holds for it, nor for its pointer.
      const forced = 1.15 * forcedOf(flags, ends, centreOf) + 1;
      for (const flag of names) {
        if (flag.beyond) continue;
        const away = Math.abs(flag.left + flag.width / 2 - centreOf(flag.midi));
        seen.farthest = Math.max(seen.farthest, away);
        if (away <= forced) continue;
        seen.strayed = Math.max(seen.strayed, away);
        seen.thinnest = Math.min(seen.thinnest, thickness(flag));
      }
    }
    const holds = flags.filter((flag) => flag.kind === 'hold');
    seen.holds += holds.length;
    if (heldNames.length && !holds.length) {
      seen.holdsLeftOut += 1;
      if (forHolds <= ends.to - ends.from) say(`there is room for the held names, ${forHolds} px in all, and none is there`);
    } else {
      assert.deepEqual(holds.map((flag) => flag.midi), marked('hold'), `${where}: every held key keeps its name`);
    }
    for (const hand of mine) {
      const own = names.filter((flag) => flag.hand === hand);
      const counted = own.filter((flag) => flag.count);
      if (counts[hand] >= 2 && own.length) {
        seen.counts += 1;
        const [flag] = counted;
        // The names of a chord can fill the row; the strip shows the run as well.
        if (!flag) {
          seen.countsLeftOut += 1;
          seen.uncounted = Math.min(seen.uncounted, names.length);
          if (forCounts <= ends.to - ends.from) say(`the ${hand} hand's count is not there, and all of it would take ${forCounts} px`);
          continue;
        }
        const outer = flag && flag.countAt < 0 ? own[0] : own[own.length - 1];
        if (counted.length !== 1 || flag !== outer || flag.count !== counts[hand]) {
          say(`the ${hand} hand's count of ${counts[hand]} is not at the outer side of its first or last flag`);
        }
      } else if (counted.length) {
        say(`the ${hand} hand shows a count of ${counted[0].count} for a run of ${counts[hand]}`);
      }
    }
    seen.beyond += flags.filter((flag) => flag.beyond).length;

    // ---- the same step under a verdict: a flag keeps its size and its place when its key is heard or doubted
    const strikes = marked('strike');
    if (strikes.length) {
      for (const verdict of [
        { kind: 'building', have: [strikes[0]], missing: strikes.slice(1), wrong: [] },
        { kind: 'unsure', have: strikes.slice(0, -1), missing: [strikes[strikes.length - 1]], wrong: [] },
      ]) {
        const judged = ask(keyMarks({ step, next, verdict, hands: shown, practised, shows }));
        const plain = (list) => list.map((flag) => ({ ...flag, kind: flag.kind === 'ok' || flag.kind === 'miss' ? 'strike' : flag.kind }));
        assert.deepEqual(plain(judged), flags, `${where}: the flags under "${verdict.kind}"`);
        const kindOf = (midi) => judged.find((flag) => flag.midi === midi).kind;
        assert.equal(
          kindOf(verdict.have.length ? verdict.have[0] : strikes[0]),
          verdict.have.length ? 'ok' : 'miss',
          `${where}: a key that is heard is ticked`,
        );
        if (verdict.kind === 'unsure') assert.equal(kindOf(verdict.missing[0]), 'miss', `${where}: a key that is doubted is dashed`);
      }
    }

    // ---- a wrong key: beside the chord, above everything, below everything, two at once and four
    const taken = new Set([...want.strike.keys(), ...want.hold.keys()]);
    const free = (from, way) => {
      let key = from;
      while (taken.has(key) && key > PIANO.low && key < PIANO.high) key += way;
      return key;
    };
    const near = strikes.length ? free(strikes[strikes.length - 1] + 1, 1) : free(60, 1);
    const second = free(near + 2, 1);
    const under = strikes.length ? free(strikes[0] - 1, -1) : free(58, -1);
    // A wrong key takes the held names out of the row, and without them the chord may have to be smaller to stand over its keys.
    // What it gives up is reckoned from the size it had before all the same.
    const bare = new Map([...marks].filter(([, mark]) => mark.kind !== 'hold'));
    const [before, alone] = names.length ? [names[0].size, ask(bare).find(isStrike).size] : [0, 0];
    const promise = Math.max(layout.flag.min, promised / CAP_HEIGHT);
    for (const wrong of [[near], [PIANO.high], [PIANO.low], [second, near], [second, near, under, free(under - 2, -1)]]) {
      if (wrong.some((key) => taken.has(key))) continue;
      const verdict = { kind: 'wrong', have: [], missing: strikes, wrong };
      const wrongMarks = keyMarks({ step, next, verdict, hands: shown, practised, shows });
      const judged = ask(wrongMarks);
      const here = `wrong ${wrong}`;
      seen.wrongRows += 1;
      checkRow(ctx, judged, edge, `${where} ${here}`, problems);
      // Only the keyboard of the hand a wrong key is shown with flags it, and marks it if it can be seen there.
      const red = wrong.filter((key) => wrongMarks.has(key) && wrongMarks.get(key).kind === 'wrong');
      const mineWrong = red.filter((key) => shown.includes(wrongMarks.get(key).hand));
      const twice = red.filter((key) => !mineWrong.includes(key) && practised.some((hand) => shows(hand, key)));
      if (twice.length) say(`${here}: ${twice} is marked here, and seen on the other keyboard`);
      const signs = judged.filter((flag) => flag.kind === 'wrong');
      const kept = judged.filter((flag) => flag.kind === 'strike');
      assert.deepEqual(kept.map((flag) => flag.midi), strikes, `${where} ${here}: the keys to strike keep their flags`);
      if (signs.some((flag) => !mineWrong.includes(flag.midi))) say(`${here}: a flag for a wrong key this keyboard does not show`);
      if (signs.some((flag) => flag.size < layout.flag.min - TINY || flag.size > layout.flag.wrong + TINY || flag.size !== signs[0].size)) {
        say(`${here}: wrong flags of ${signs.map((flag) => flag.size)} px`);
      }
      const more = signs.filter((flag) => flag.count);
      if (more.length > 1 || (more.length && more[0].count !== mineWrong.length - signs.length)) {
        say(`${here}: ${signs.length} of ${mineWrong.length} wrong keys are flagged, and the count says ${more.map((flag) => flag.count)}`);
      }
      if (signs.length) {
        if (judged.some((flag) => flag.kind === 'hold')) say(`${here}: a held key is named beside a wrong flag`);
        if (signs.some((flag) => flag.size < layout.flag.wrong - TINY)) seen.wrongShrunk += 1;
        // What is asked for gives up a quarter of its size at the most, and more only where the row is full.
        const full = takenBy(judged) > ends.to - ends.from - FLAG.gap - 3;
        const least = Math.min(before, full ? promise : Math.max(CHORD_CAP / CAP_HEIGHT, 0.75 * before));
        if (kept.some((flag) => flag.size < least - TINY)) {
          say(`${here}: a name of ${kept[0].size} px beside a wrong flag, under ${least}`);
        }
        const off = besideOf(kept, centreOf);
        const forced = 1.15 * forcedOf(judged, ends, centreOf, (flag) => flag.width / 2) + 1;
        if (off > forced) seen.besideWrong = Math.max(seen.besideWrong, off);
        for (const sign of signs) {
          if (!strikes.length || !sign.way) continue;
          const nearest = strikes.reduce((best, key) => (Math.abs(key - sign.midi) < Math.abs(best - sign.midi) ? key : best));
          const target = kept.find((flag) => flag.midi === nearest);
          if (Math.sign(target.left - sign.left) !== sign.way) {
            say(`${here}: the arrow of ${sign.slot} points away from the key that is wanted`);
          }
        }
      } else if (mineWrong.length) {
        seen.wrongLeftOut += 1;
        seen.unflagged = Math.min(seen.unflagged, kept.length);
        // Not one sign fits beside the names at their smallest: the one of the wrong key that is nearest to a wanted one.
        const smallest = em * promise + kept.length * (2 * FLAG.border + FLAG.gap);
        const off = (key) => Math.min(...strikes.map((one) => Math.abs(one - key)));
        const nearest = mineWrong.filter((key) => off(key) === Math.min(...mineWrong.map(off)));
        const sign = Math.max(...nearest.map((key) => (1 + nameWidth(display.names[key])) * layout.flag.min + 2 * FLAG.border));
        const room = ends.to - ends.from - smallest;
        if (sign < room - 3) say(`${here}: there is room for a sign of ${sign} px, and none is there`);
        if (kept.some((flag) => flag.size !== alone)) say(`${here}: the names changed size though the wrong key has no flag`);
      }
    }
  });
  return { problems, seen };
}

// Every step for every choice of hands, with the notes called one way. `limits`: how far a flag may stand from its key, how
// far a key may lie beside its flag when a wrong one is flagged too (farther only where the row is too full for less), and
// beside how many names a wrong key may have no flag and the count of a run may be left out. `sheet`: under a sheet of music.
function checkSizes(t, { names, transpose = 0, sizes, limits, sheet = false }) {
  for (const hands of HANDS) {
    for (const size of sizes) {
      const { problems, seen } = checkChart(hands, size, { names, transpose, sheet });
      const where = `${names}${transpose ? ` moved by ${transpose}` : ''}${sheet ? ' under a sheet' : ''}, ${hands} ${size}`;
      assert.deepEqual(problems, [], where);
      assert.deepEqual([seen.strikes, seen.counts], [NOTES[hands], AGAIN[hands]], `${where}: every note has its flag, every run its count`);
      assert.ok(seen.wrongRows > 1000, `${where}: ${seen.wrongRows} rows with a wrong key`);
      if (sheet || SIZES.includes(size)) {
        // At the sizes the view is looked at, every key that is asked for is in the picture. But the last chord before the Bridge
        // reaches over 37 white keys, and the one keyboard of a phone 640 px wide has 36: the lowest key lies beyond it.
        const beyond = hands === 'both' && size === '640x360' ? 1 : 0;
        assert.equal(seen.beyond, beyond, `${where}: ${seen.beyond} flags of keys the keyboard does not show`);
        // And every flag leads to its key: it stands near it, and its pointer is never pinched to a line.
        assert.ok(seen.strayed <= limits.far, `${where}: a flag stands ${seen.strayed} px from its key`);
        assert.ok(seen.thinnest >= 1.2 - 0.05, `${where}: a pointer is ${seen.thinnest} px thick`);
        assert.ok(seen.besideWrong <= limits.beside, `${where}: a wrong key pushes a flag ${seen.besideWrong} px beside its key`);
        assert.ok(seen.unflagged >= limits.unflagged, `${where}: a wrong key has no name beside ${seen.unflagged} others`);
        assert.ok(seen.uncounted >= limits.uncounted, `${where}: a run of ${seen.uncounted} names has no count`);
      }
      t.diagnostic(
        `${where}: ${seen.steps} keyboards-at-steps, ${seen.flags} flags, ${seen.holds} held names, ${seen.counts} counts, ` +
          `${seen.tabs} tabs, least name ${Math.round(seen.leastName * 10) / 10} px, least capitals of a chord ` +
          `${Math.round(seen.leastChord * 10) / 10} px, farthest flag ${Math.round(seen.farthest)} px from its key, ` +
          `flattest pointer ${Math.round(seen.flattest * 10) / 10} to one, thinnest ${Math.round(seen.thinnest * 10) / 10} px, ` +
          `${seen.higher} rows higher, ${seen.countsLeftOut} counts left out; a wrong key: ${seen.wrongRows} rows, ` +
          `flag shrunk in ${seen.wrongShrunk}, left out in ${seen.wrongLeftOut}, ` +
          `a key at most ${Math.round(seen.besideWrong)} px beside its flag`,
      );
    }
  }
}

test('every step of a whole song: the keys marked are exactly the step\'s, and no flag leaves its row or covers another', (t) => {
  const limits = { far: 100, beside: 102, unflagged: Infinity, uncounted: 4 };
  checkSizes(t, { names: 'letters', sizes: [...SIZES, ...MORE_SIZES], limits });
});

test('every step of a whole song in Do Re Mi: the same, with names half as wide again', (t) => {
  const limits = { far: 135, beside: 175, unflagged: 3, uncounted: 4 };
  checkSizes(t, { names: 'solfege', sizes: [...SIZES, ...MORE_SIZES], limits });
  // Three half tones up the names have sharps instead of flats.
  const wider = { far: 145, beside: 185, unflagged: 3, uncounted: 4 };
  checkSizes(t, { names: 'solfege', transpose: 3, sizes: ['360x640', '390x844', '667x375', '768x1024'], limits: wider });
});

test('every step of a whole song under a sheet of music, where smaller keyboards are left: the same', (t) => {
  const limits = { far: 110, beside: 140, unflagged: 4, uncounted: 4 };
  checkSizes(t, { names: 'letters', sizes: ['412x915', '768x1024', '1180x820', '1280x800'], limits, sheet: true });
  checkSizes(t, { names: 'solfege', transpose: 3, sizes: ['412x915', '768x1024'], limits, sheet: true });
  // The sheet of both hands leaves room for keys and none for flags here.
  for (const size of ['390x844', '640x360', '1024x768', '1440x900']) {
    const { problems, seen } = checkChart('both', size, { sheet: true });
    assert.deepEqual(problems, [], size);
    assert.ok(seen.steps > 500 && !seen.flags, `${size}: ${seen.steps} keyboards-at-steps, ${seen.flags} flags`);
  }
});

test('every step of a whole song with the screen keys as input (another Layout)', () => {
  for (const hands of HANDS) {
    for (const size of ['360x640', '844x390', '1024x768']) {
      const { problems, seen } = checkChart(hands, size, { screenKeys: true });
      assert.deepEqual(problems, [], `${hands} ${size} keys`);
      assert.equal(seen.beyond, 0, `${hands} ${size} keys`);
    }
  }
});

// The song's widest names of a chord are flats in Do Re Mi; two half tones down they are sharps.
test('the names come first: on every phone the Layout promises, capitals of 40 px or more, and held names of 25', () => {
  for (const size of ['360x560', '360x640', '390x664', '390x844', '412x915', '640x340', '640x360', '844x390', '915x412']) {
    const [width, height] = sizeOf(size);
    assert.ok(flagFloorFor(width, height) >= 40, `${size} is a phone the Layout promises its names to`);
    for (const [names, transpose, hands] of [['letters', 0], ['solfege', 0], ['solfege', 3], ['solfege', -2]].flatMap(
      (one) => HANDS.map((hand) => [...one, hand]),
    )) {
      let least = Infinity;
      let leastHold = Infinity;
      const chart = tools.chart(hands, transpose);
      walk(chart, width, height, { names }, ({ layout, display, panel, step, next, window, shown, mine, practised }) => {
        if (panel.context) return;
        const marks = keyMarks({ step, next, verdict: null, hands: shown, practised });
        const edge = edgeSide(next, mine, window.low, window.count);
        for (const flag of planFlags({ layout, panel, low: window.low, marks, names: display.names, counts: {}, edge })) {
          if (flag.kind === 'strike') least = Math.min(least, flag.size);
          if (flag.kind === 'hold') leastHold = Math.min(leastHold, flag.size);
        }
      });
      assert.ok(least * CAP_HEIGHT >= 40, `${names} ${hands} ${size}: capitals of ${least * CAP_HEIGHT} px`);
      assert.ok(leastHold >= MIN_TEXT, `${names} ${hands} ${size}: a held name of ${leastHold} px`);
    }
  }
});

// ------------------------------------------------------------------------------------------- the fixtures of this part

test('the fixtures of models-keys.js show the states they are named for', () => {
  const all = keysFixtures(tools);
  assert.deepEqual(Object.keys(all), [...KEYS_FIXTURES]);
  const viewsOf = (model, width = 390, height = 844) => {
    const { names } = model.settings;
    const layout = layoutFor(width, height, { ...chartFacts(model.chart), screenKeys: model.input.source === 'keys', names });
    return { layout, display: buildDisplay(model.chart, layout, { names }) };
  };
  const stepOfModel = (model, width, height) => {
    const { layout, display } = viewsOf(model, width, height);
    return { layout, display, at: model.practice.step, step: display.steps[model.practice.step] };
  };
  const again = (hand) => (hand ? hand.run.length - hand.run.index : 0);
  const size = (hand) => (hand ? hand.keys.length : 0);
  const shownSomewhere = (model, midi, width = 390, height = 844) => {
    const { layout, display } = viewsOf(model, width, height);
    return layout.panels.some((panel, index) => {
      const plan = display.windows[index];
      const window = plan.list[plan.at[model.practice.step]];
      const centre = keyBox(midi, window.low, panel.keyW).centre;
      return centre >= 0 && centre <= panel.keys.w;
    });
  };
  for (const [name, { model }] of Object.entries(all)) {
    assert.deepEqual(checkModel(model), [], `${name} is a sound Model`);
    assert.equal(model.screen, 'practice', name);
    assert.equal(model.practice.step < model.chart.steps.length, name !== 'over', name);
  }

  let { step } = stepOfModel(all['run-chord'].model);
  assert.ok(size(step.L) >= 3 && again(step.L) >= 2, 'run-chord: a chord of three that comes again');
  ({ step } = stepOfModel(all['run-both'].model));
  assert.ok(again(step.R) >= 2 && again(step.L) >= 2, 'run-both: both hands repeat');
  ({ step } = stepOfModel(all['run-long'].model));
  assert.ok(Math.max(again(step.R), again(step.L)) >= 10, 'run-long: a count of two digits');
  ({ step } = stepOfModel(all['hold-strike'].model));
  assert.ok((step.R && step.holds.R.length > 0) || (step.L && step.holds.L.length > 0), 'hold-strike: a hand strikes while it holds');
  ({ step } = stepOfModel(all['four-keys'].model));
  assert.ok(Math.max(size(step.R), size(step.L)) >= 4, 'four-keys: four keys in one hand');

  const edge = stepOfModel(all['edge-tab'].model, EDGE_WINDOW.width, EDGE_WINDOW.height);
  assert.ok(
    edge.layout.panels.some((panel, index) => {
      const plan = edge.display.windows[index];
      const window = plan.list[plan.at[edge.at]];
      return edgeSide(edge.display.steps[edge.at + 1], panel.hand === 'B' ? ['L', 'R'] : [panel.hand], window.low, window.count) !== null;
    }),
    'edge-tab: the next step lies outside the window',
  );

  for (const name of ['wrong-above', 'wrong-below', 'wrong-chord', 'wrong-two', 'context-wrong', 'keys-wrong']) {
    const { model } = all[name];
    ({ step } = stepOfModel(model));
    assert.equal(model.practice.verdict.kind, 'wrong', name);
    const targets = [...(step.R ? step.R.keys : []), ...(step.L ? step.L.keys : []), ...step.holds.R, ...step.holds.L];
    assert.ok(
      model.practice.verdict.wrong.length > 0 && model.practice.verdict.wrong.every((key) => !targets.includes(key)),
      `${name}: the wrong key is not one that is asked for`,
    );
    assert.deepEqual(
      all[name].heard.notes.map((note) => note.midi).filter((midi) => model.practice.verdict.wrong.includes(midi)).sort(),
      [...model.practice.verdict.wrong].sort(),
      `${name}: it is heard`,
    );
  }
  assert.ok(
    !shownSomewhere(all['wrong-above'].model, all['wrong-above'].model.practice.verdict.wrong[0]),
    'wrong-above: beyond every keyboard of a phone',
  );
  assert.ok(
    !shownSomewhere(all['wrong-below'].model, all['wrong-below'].model.practice.verdict.wrong[0]),
    'wrong-below: beyond every keyboard of a phone',
  );
  ({ step } = stepOfModel(all['wrong-chord'].model));
  assert.ok(
    size(step.R) + size(step.L) >= 6 && all['wrong-chord'].model.practice.verdict.have.length === 2,
    'wrong-chord: six keys, two heard',
  );
  assert.equal(all['wrong-two'].model.practice.verdict.wrong.length, 2);

  const loop = all['loop-end'].model;
  assert.equal(loop.settings.loop, true);
  assert.equal(loop.practice.step, loop.practice.range.to);
  assert.equal(
    nextStep(loop.practice, loop.chart.steps.length, true),
    loop.practice.range.from,
    'loop-end: the step after is the first again',
  );

  const lamps = all['lamps-beyond'];
  const heard = lamps.heard.notes.map((note) => note.midi);
  assert.ok(
    heard.some((midi) => !shownSomewhere(lamps.model, midi)) && heard.some((midi) => shownSomewhere(lamps.model, midi)),
    'lamps-beyond: keys no keyboard shows, and keys one does',
  );

  const context = all['context-chord'].model;
  assert.equal(context.chart, tools.chart('left'));
  ({ step } = stepOfModel(context));
  assert.ok(
    step.context.length >= 3 && size(step.L) >= 3 && step.R === null,
    'context-chord: a chord in each hand, the right hand not practised',
  );
  assert.equal(all['context-wrong'].model.chart, tools.chart('right'));

  for (const name of ['keys-down', 'keys-wrong']) assert.equal(all[name].model.input.source, 'keys', name);
  const down = all['keys-down'];
  assert.equal(down.model.practice.verdict.kind, 'building');
  assert.equal(down.model.practice.verdict.have.length, 2);
  assert.ok(
    down.heard.notes.length === 3 && down.model.practice.verdict.have.every((key) => down.heard.notes.some((note) => note.midi === key)),
    'keys-down: the keys that are in are down',
  );

  // The flags of a fixture, one list for each keyboard that has any.
  const rowsOf = ({ model }, width, height) => {
    const { layout, display, at, step: now } = stepOfModel(model, width, height);
    return layout.panels.filter((panel) => panel.flags).map((panel) => {
      const plan = display.windows[layout.panels.indexOf(panel)];
      const hands = panel.hand === 'B' ? ['L', 'R'] : [panel.hand];
      const practised = model.settings.hands === 'both' ? ['L', 'R'] : [model.settings.hands === 'left' ? 'L' : 'R'];
      const marks = keyMarks({ step: now, next: null, verdict: model.practice.verdict, hands, practised });
      const counts = { L: again(now.L), R: again(now.R) };
      return planFlags({ layout, panel, low: plan.list[plan.at[at]].low, marks, names: display.names, counts });
    });
  };
  const inSyllables = KEYS_FIXTURES.filter((name) => name.startsWith('solfege-'));
  assert.equal(inSyllables.length, 10);
  for (const name of inSyllables) assert.equal(all[name].model.settings.names, 'solfege', name);
  const run = rowsOf(all['solfege-run']).flat();
  assert.ok(run.some((flag) => flag.countAt < 0), 'solfege-run: a count at the left of its chord');
  const { tail } = viewsOf(all['solfege-run'].model).layout.flag;
  assert.ok(run.some((flag) => flag.stand > tail), 'solfege-run: flags that stand higher than others');
  const [six] = rowsOf(all['solfege-six'], 667, 375);
  assert.deepEqual(six.map((flag) => flag.name), ['Sib', 'Reb', 'Solb', 'Solb', 'Sib', 'Reb']);
  const kinds = (name) => rowsOf(all[name], 667, 375)[0].map((flag) => flag.kind).join(' ');
  assert.equal(kinds('solfege-six'), 'strike strike strike strike strike strike');
  assert.equal(kinds('solfege-heard'), 'strike ok ok ok strike strike');
  assert.equal(kinds('solfege-unsure'), 'miss ok ok ok ok ok');
  assert.equal(kinds('solfege-wrong'), 'ok ok wrong strike strike strike strike');
  assert.equal(kinds('solfege-paused'), kinds('solfege-six'));
  assert.equal(all['solfege-paused'].model.practice.state, 'paused');
  assert.ok(all['solfege-wrong-many'].model.practice.verdict.wrong.length >= 4);
  const held = rowsOf(all['solfege-held']).flat().filter((flag) => flag.kind === 'hold');
  assert.ok(held.length >= 2, 'solfege-held: names of keys that are held');
  assert.equal(all['solfege-context'].model.settings.hands, 'left');
  assert.ok(rowsOf(all['solfege-context']).flat().some((flag) => flag.kind === 'context'), 'solfege-context: names of the other hand');
  assert.equal(all['solfege-keys'].model.input.source, 'keys');
});

// ------------------------------------------------------------------------------------------- in a browser

let server = null;
let browser = null;

before(async () => {
  server = await startServer(pianoDir);
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.close();
});

// A script error is this part's when it names it: the view reports what a part threw as "[view] keys.update()
// failed", and an error nobody caught carries its file in its stack.
const isOurs = (text) => /keys\.(update|heard|destroy)\(\)|view-keys/.test(text);

// Opens the fixture page in a window of a size. `problems` gathers every script error and every request that
// went anywhere but to the page's own files.
async function openFixture(size, { fixture = 'follow-chord', touch = false, motion = 'reduce' } = {}) {
  const [width, height] = sizeOf(size);
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, reducedMotion: motion });
  const page = await context.newPage();
  const problems = { script: [], network: [] };
  page.on('pageerror', (error) => problems.script.push(`script error: ${error.message} ${error.stack || ''}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.script.push(`console error: ${message.text()}`);
  });
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith(server.url) && !url.startsWith('data:') && !url.startsWith('blob:')) {
      problems.network.push(`a request left the page: ${url}`);
    }
  });
  page.on('requestfailed', (request) => problems.network.push(`a request failed: ${request.url()}`));
  page.on('response', (response) => {
    if (response.status() >= 400) problems.network.push(`${response.status()} for ${response.url()}`);
  });
  await page.goto(`${server.url}/tests/views.html?fixture=${encodeURIComponent(fixture)}&theme=light`, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(document.documentElement.dataset.ready), null, { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.fixture.error), null, `the fixture ${fixture} could not be drawn at ${size}`);
  return { context, page, problems };
}

// RUNS IN THE PAGE. Shows every fixture of the practice screen (the foundation's and this part's) in each theme
// and looks at the keyboards: where everything is, what is marked, how large the lettering is, and how the
// colours that were computed stand against each other. `score`: 'staff' for the keyboards under a sheet of music.
async function inspectFixtures({ themes, score = 'names' }) {
  const { fixtures: given } = await import('/tests/fixtures/models.js');
  const { fixtures: own } = await import('/tests/fixtures/models-keys.js');
  const { fixtures: ofFingers } = await import('/tests/fixtures/models-fingers.js');
  const part = await import('/view-keys.js');
  const { NAME_HEIGHT, CAP_HEIGHT } = await import('/view-glyphs.js');
  const { flagFloorFor } = await import('/view-layout.js');
  const { isBlackKey } = await import('/theory.js');
  const { keyBox, letterKeys, letterStarts, whiteIndex, whiteKey } = await import('/view-data.js');
  const music = score === 'staff' ? await import('/score-load.js') : null;
  if (music) await music.loadScore();
  const fx = window.fixture;
  const all = { ...given(fx.tools) };
  for (const [name, fixture] of Object.entries(own(fx.tools))) all[`keys:${name}`] = fixture;
  for (const [name, fixture] of Object.entries(ofFingers(fx.tools))) all[`fingers:${name}`] = fixture;
  const view = document.getElementById('view');
  const problems = [];
  const errors = [];
  const seen = {
    states: 0, keys: 0, flags: 0, lamps: 0, texts: 0, colours: 0, counts: 0, tabs: 0, letters: 0, higher: 0, octaves: new Set(),
    leastText: Infinity, leastCapital: Infinity, least: {}, sheets: 0, tick: 0,
  };

  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom };
  };
  const at = ({ x, y, w, h }, origin) => ({ l: origin.l + x, t: origin.t + y, r: origin.l + x + w, b: origin.t + y + h });
  const within = (a, b, slack = 0.6) => a.l >= b.l - slack && a.r <= b.r + slack && a.t >= b.t - slack && a.b <= b.b + slack;
  const cover = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.6 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.6;
  const same = (a, b, slack = 0.8) => ['l', 't', 'r', 'b'].every((side) => Math.abs(a[side] - b[side]) <= slack);
  const short = (b) => [b.l, b.t, b.r, b.b].map((value) => Math.round(value * 10) / 10).join(' ');
  const showing = (el) => getComputedStyle(el).display !== 'none';

  // Any colour the page computed, as r g b a: painted on a canvas and read back, whatever its notation.
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  const known = new Map();
  const rgba = (text) => {
    if (!known.has(text)) {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = '#000';
      paint.fillStyle = String(text).trim();
      paint.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
      known.set(text, [r, g, b, a / 255]);
    }
    return known.get(text);
  };
  const over = (top, under) => (top[3] >= 0.999 ? top : [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1));
  const light = ([r, g, b]) => {
    const part = (value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
  };
  const ratio = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  const backdrop = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const colour = rgba(getComputedStyle(node).backgroundColor);
      if (colour[3] >= 0.999) return colour;
    }
    return [255, 255, 255, 1];
  };
  // The keys carry the letters that play them once one of these has been pressed.
  fx.show(all['keys:keys-down'].model);
  for (const type of ['keydown', 'keyup']) document.body.dispatchEvent(new KeyboardEvent(type, { code: 'KeyZ', key: 'z', bubbles: true }));

  for (const [name, fixture] of Object.entries(all)) {
    if (!fixture.model || fixture.model.screen !== 'practice' || !fixture.model.practice || !fixture.model.chart) continue;
    for (const theme of themes) {
      const where = `${name} ${theme}`;
      const say = (text) => problems.length < 60 && problems.push(`${where}: ${text}`);
      const need = (what, a, b, least) => {
        const value = ratio(a, b);
        seen.colours += 1;
        const label = `${theme}: ${what}`;
        if (!(seen.least[label] <= value)) seen.least[label] = Math.round(value * 100) / 100;
        const [one, other] = [a, b].map((colour) => colour.slice(0, 3).map(Math.round));
        if (value < least) say(`${what}: ${value.toFixed(2)} to 1 (${one} against ${other}), under ${least} to 1`);
      };
      // A filled shape is told from what lies round it by its fill, or by the line it has round it: brass is a light colour,
      // and on a light ground, or among white keys, it is the line that shows where it ends.
      const stands = (what, fill, line, around) => {
        if (ratio(fill, around) >= 3) {
          need(what, fill, around, 3);
        } else {
          need(`the line of ${what}`, line, around, 3);
          if (ratio(fill, around) > 1.05) need(`the line of ${what}, against its fill`, line, fill, 3);
        }
      };
      fx.errors.length = 0;
      // With sheet music the names of the chords are left out unless they are asked for.
      const settings = { ...fixture.model.settings, theme, score, ...(score === 'staff' && { chordNames: false }) };
      const model = { ...fixture.model, theme, settings };
      if (music) music.scoreFacts(model.chart); // with the song written down its sheet is there at once
      fx.show(model);
      if (fixture.songTime !== undefined) fx.view.frame({ songTime: fixture.songTime });
      fx.view.heard(fixture.heard || { level: -120, notes: [] });
      for (const error of fx.errors) errors.push(`${where}: ${error}`);
      seen.states += 1;

      const layout = fx.view.layout();
      if (layout.score) seen.sheets += 1;
      const display = fx.display;
      if (JSON.stringify(layout.panels) !== JSON.stringify(fx.layout.panels)) say('the page and the view disagree about the Layout');
      const root = view.querySelector('.part-keys');
      const origin = box(view.querySelector('.view-stage'));
      const rootBox = box(root);
      if (!layout.panels.length) {
        // A sheet that takes all the room leaves no keyboard, and then nothing of the part is to be seen.
        if (rootBox.r > rootBox.l || rootBox.b > rootBox.t) say(`there is no keyboard, and the part is at ${short(rootBox)}`);
        continue;
      }
      const ground = backdrop(root);
      if (!same(rootBox, at(layout.hands, origin))) {
        say(`the part is at ${short(rootBox)}, and the Layout puts the hands at ${short(at(layout.hands, origin))}`);
      }
      for (const other of view.querySelectorAll('.view-practice > .part')) {
        if (other === root || other.hidden || !showing(other)) continue;
        const otherBox = box(other);
        // The block of a count-in may reach over the lamps, which are dark then, and never over a key.
        const count = other.classList.contains('part-sign-count');
        const taken = count ? layout.panels.map((panel) => at(panel.keys, origin)) : [rootBox];
        if (otherBox.r - otherBox.l >= 1 && otherBox.b - otherBox.t >= 1 && taken.some((rect) => cover(rect, otherBox))) {
          say(`the keyboards lie over ${other.className}`);
        }
      }
      const panelEls = [...root.querySelectorAll(':scope > .kp')];
      if (panelEls.length !== layout.panels.length) {
        say(`${panelEls.length} keyboards are drawn for ${layout.panels.length} panels`);
        continue;
      }
      if (root.classList.contains('play') !== (model.input.source === 'keys' && !model.replay)) {
        say('the keys are an instrument only while the screen keys are the input, and not in a replay');
      }
      const paused = model.practice.state === 'paused';
      if (root.classList.contains('paused') !== paused) say('the flags are outlines only while play is paused');

      const practised = display.chart.hands === 'both' ? ['L', 'R'] : [display.chart.hands === 'right' ? 'R' : 'L'];
      const practice = model.practice;
      const count = display.steps.length;
      const done = practice.state === 'finished' || practice.step >= count;
      // Behind the end of a stretch the keyboards stay as its last step left them.
      const stepAt = Math.min(Math.max(practice.step, 0), done && practice.range ? practice.range.to : count - 1, count - 1);
      const step = done ? null : display.steps[stepAt];
      const nextAt = done ? -1 : part.nextStep({ step: stepAt, range: practice.range }, count, Boolean(model.settings.loop));
      const next = nextAt >= 0 ? display.steps[nextAt] : null;
      const verdict = practice.verdict || { kind: 'none' };
      const heard = fixture.heard ? fixture.heard.notes : [];
      const wrongNow = !done && verdict.kind === 'wrong' ? verdict.wrong || [] : [];
      const letters = letterKeys(0, letterStarts(model.chart, practice.section)).byMidi;
      const pieces = []; // every box of every flag of the part: none may cover a box of another flag
      const heardShown = new Set();
      let endLamps = 0;

      // What the part is to draw over each keyboard, planned as it does.
      const windows = display.windows.map((plan) => plan.list[plan.at[stepAt]] || plan.list[0]);
      const shows = (hand, midi) => practised.includes(hand) && layout.panels.some((panel, index) => {
        const { x, w } = keyBox(midi, windows[index].low, 1);
        return [hand, 'B'].includes(panel.hand) && x >= 0 && x + w <= windows[index].count;
      });
      const inputs = layout.panels.map((panel, index) => {
        const { low, count: whites } = windows[index];
        const hands = panel.hand === 'B' ? ['L', 'R'] : [panel.hand];
        const mine = hands.filter((hand) => practised.includes(hand));
        const counts = {};
        if (step) for (const hand of mine) counts[hand] = step[hand] ? step[hand].run.length - step[hand].run.index : 0;
        const exact = (low - Math.min(...display.windows[index].list.map((one) => one.low))) * panel.keyW;
        return {
          layout, panel, low, names: display.names, counts, nudge: Math.round(exact) - exact,
          marks: part.keyMarks({ step, next, verdict, hands, practised, shows, fingers: model.settings.fingers }),
          edge: panel.context ? null : part.edgeSide(next, mine, low, whites),
        };
      });
      const planAll = (more) => inputs.map((input) => (input.panel.flags.h > 0 ? part.planFlags({ ...input, ...more }) : []));
      const redSize = Math.min(...planAll({}).flat().filter((flag) => flag.kind === 'wrong').map((flag) => flag.size));
      const plans = planAll({ wrongSize: redSize });
      if (plans.flat().some((flag) => flag.kind === 'wrong' && flag.size !== redSize)) say('wrong keys are named in two sizes');

      layout.panels.forEach((panel, index) => {
        const el = panelEls[index];
        const who = `keyboard ${panel.hand}`;
        const panelBox = box(el);
        if (!same(panelBox, at(panel.rect, origin))) say(`${who} is at ${short(panelBox)}, its panel at ${short(at(panel.rect, origin))}`);
        if (!within(panelBox, rootBox)) say(`${who} leaves the part`);
        for (const [otherIndex, otherEl] of panelEls.entries()) {
          if (otherIndex > index && cover(panelBox, box(otherEl))) say(`${who} lies over the other keyboard`);
        }
        const placed = (selector, rect, what) => {
          const child = el.querySelector(`:scope > ${selector}`);
          if (!child) {
            say(`${who} has no ${what}`);
            return null;
          }
          const childBox = box(child);
          if (!same(childBox, at(rect, origin))) {
            say(`the ${what} of ${who} is at ${short(childBox)}, the Layout puts it at ${short(at(rect, origin))}`);
          }
          if (!within(childBox, panelBox)) say(`the ${what} of ${who} leaves its panel`);
          return childBox;
        };
        const boardBox = placed('.kp-board', { ...panel.keys, h: panel.keys.h + panel.lamps.h }, 'picture');
        const flagsBox = panel.flags.h > 0 ? placed('.kp-flags', panel.flags, 'row of flags') : null;
        if (panel.band) placed('.kp-band', panel.band, 'band');
        else if (el.querySelector('.kp-band')) say(`${who} has a band the Layout does not give it`);
        if (panel.locator) placed('.kp-loc', panel.locator, 'locator');
        else if (el.querySelector('.kp-loc')) say(`${who} has a locator the Layout does not give it`);
        if (!boardBox) return;
        const window = windows[index];
        const shown = panel.hand === 'B' ? ['L', 'R'] : [panel.hand];
        const mine = shown.filter((hand) => practised.includes(hand));

        // ---- the keys: marked exactly as the fixture asks
        const want = new Map();
        if (step) {
          for (const hand of shown) if (!mine.includes(hand)) for (const key of step.context) want.set(key, `s-ctx hand-${hand}`);
          for (const hand of mine) for (const key of next && next[hand] ? next[hand].keys : []) want.set(key, `s-next hand-${hand}`);
          for (const hand of mine) for (const key of step.holds[hand]) want.set(key, `s-hold hand-${hand}`);
          for (const hand of mine) {
            for (const key of step[hand] ? step[hand].keys : []) {
              const notHeard = verdict.kind === 'unsure' && (verdict.missing || []).includes(key);
              const kind = (verdict.have || []).includes(key) ? 's-ok' : notHeard ? 's-miss' : 's-strike';
              want.set(key, `${kind} hand-${hand}`);
            }
          }
          // A wrong key is red once: with the hand it is shown with, or on every keyboard when that hand's shows it not.
          for (const key of wrongNow) {
            const hand = part.wrongHand(key, step, practised, shows);
            if (shown.includes(hand) || !shows(hand, key)) want.set(key, 's-wrong');
          }
        }
        const keyEls = new Map([...el.querySelectorAll('.k')].map((key) => [Number(key.dataset.midi), key]));
        const firstKey = keyEls.get(whiteKey(window.low));
        if (!firstKey || Math.abs(box(firstKey).l - boardBox.l) > 1.05) say(`${who} does not begin with the first key of its window`);
        const drawn = new Map();
        for (const key of el.querySelectorAll('.k.on')) {
          const classes = [...key.classList];
          const kind = classes.find((cls) => cls.startsWith('s-'));
          drawn.set(Number(key.dataset.midi), kind === 's-wrong' ? kind : `${kind} ${classes.find((cls) => cls.startsWith('hand-'))}`);
        }
        for (const [midi, kind] of want) {
          if (keyEls.has(midi) && drawn.get(midi) !== kind) {
            say(`${who}: key ${midi} is drawn "${drawn.get(midi) || 'plain'}", and the fixture makes it "${kind}"`);
          }
        }
        for (const [midi, kind] of drawn) if (!want.has(midi)) say(`${who}: key ${midi} is drawn "${kind}", and nothing asks for it`);
        seen.keys += drawn.size;
        const asked = [...want].filter(([, kind]) => /s-(strike|ok|miss|hold)/.test(kind)).map(([midi]) => midi);
        // Of a step that is wider than the keyboard the top is there, for that is where the tune is.
        const top = Math.max(...asked);
        const least = whiteIndex(top) + (isBlackKey(top) ? 1 : 0) - panel.white + 1;
        for (const midi of asked) {
          const key = keyEls.get(midi);
          if (!key) {
            if (whiteIndex(midi) >= least) say(`${who}: key ${midi} is asked for, and the keyboard does not have it`);
            continue;
          }
          const keyBoxNow = box(key);
          if (keyBoxNow.l < boardBox.l - 0.6 || keyBoxNow.r > boardBox.r + 1.6) {
            say(`${who}: key ${midi} is asked for, and lies outside the picture`);
          }
          if (Math.abs(keyBoxNow.l - (boardBox.l + keyBox(midi, window.low, panel.keyW).x)) > 1.05) {
            say(`${who}: key ${midi} is not where its window puts it`);
          }
        }
        if (el.querySelectorAll('.k.mc').length > 1) say(`${who} marks middle C twice`);
        // The name of a C is 25 px high: a white key that is 30 px wide, and 37 px of it clear of the black ones, has room for it.
        const [white, black] = ['.k.w', '.k.b'].map((selector) => box(el.querySelector(selector)));
        const roomy = panel.keyW >= 30 && white.b - black.b >= 37 && !el.querySelector('.let');
        const cs = roomy ? [...keyEls.keys()].filter((midi) => midi % 12 === 0).length : 0;
        const carry = el.querySelectorAll('.oct').length;
        if (carry !== cs) say(`${who}: ${carry} keys carry the name of a C, and ${cs} have room for it`);

        // ---- the flags: as they were planned, inside their row, none over another
        if (flagsBox) {
          const { edge } = inputs[index];
          const planned = plans[index];
          const visible = [...el.querySelectorAll('.fg')].filter((node) => getComputedStyle(node).visibility !== 'hidden');
          if (visible.length !== planned.length) say(`${who}: ${visible.length} flags are drawn and ${planned.length} are planned`);
          const row = { l: flagsBox.l, r: flagsBox.r, t: flagsBox.t, b: flagsBox.b };
          for (const flag of planned) {
            const node = el.querySelector(`.fg[data-slot="${flag.slot}"]`);
            if (!node || !visible.includes(node)) {
              say(`${who}: the flag ${flag.slot} (key ${flag.midi}) is not drawn`);
              continue;
            }
            seen.flags += 1;
            const block = node.querySelector('.fb');
            const blockBox = box(block);
            const foot = row.b - flag.stand;
            const wantBox = { l: row.l + flag.left, r: row.l + flag.left + flag.width, b: foot, t: foot - flag.height };
            if (flag.stand > layout.flag.tail) seen.higher += 1;
            if (!same(blockBox, wantBox)) say(`${who}: the block of ${flag.slot} is at ${short(blockBox)}, planned at ${short(wantBox)}`);
            if (!node.classList.contains(flag.kind) || !node.classList.contains(`hand-${flag.hand}`)) {
              say(`${who}: ${flag.slot} is drawn as "${node.className}", planned ${flag.kind} of hand ${flag.hand}`);
            }
            if (block.getAttribute('aria-label') !== part.flagLabel(flag)) {
              say(`${who}: ${flag.slot} says "${block.getAttribute('aria-label')}"`);
            }
            const drawnName = block.querySelector('.fn .nm');
            if (!drawnName) {
              say(`${who}: ${flag.slot} has no name`);
            } else {
              const size = parseFloat(getComputedStyle(drawnName).fontSize);
              const nameBox = box(drawnName);
              seen.texts += 1;
              seen.leastText = Math.min(seen.leastText, size);
              if (Math.abs(size - flag.size) > 0.05) say(`${who}: the name of ${flag.slot} is set at ${size} px, planned at ${flag.size}`);
              if (size < 25 - 0.01) say(`${who}: the name of ${flag.slot} is set at ${size} px`);
              if (Math.abs(nameBox.b - nameBox.t - NAME_HEIGHT * size) > 0.8) {
                say(`${who}: the name of ${flag.slot} is drawn ${nameBox.b - nameBox.t} px tall at ${size} px`);
              }
              if (!within(nameBox, blockBox)) say(`${who}: the name of ${flag.slot} leaves its block`);
              if (/strike|ok|miss/.test(flag.kind)) {
                seen.leastCapital = Math.min(seen.leastCapital, size * CAP_HEIGHT);
                if (!layout.score && size * CAP_HEIGHT < flagFloorFor(layout.width, layout.height) - 1e-6) {
                  say(`${who}: capitals of ${size * CAP_HEIGHT} px on ${flag.slot}`);
                }
              }
            }
            const mineBoxes = [{ what: flag.slot, box: blockBox }];
            const badge = node.querySelector('.fq');
            if (showing(badge) !== /ok|miss/.test(flag.kind)) {
              say(`${who}: the badge of ${flag.slot} is ${showing(badge) ? 'shown' : 'missing'}`);
            }
            // The badge of the last flag reaches over the corner of its block into the margin of the screen.
            if (showing(badge)) {
              mineBoxes.push({ what: `the badge of ${flag.slot}`, box: box(badge), out: 5 });
              // It lies on no more than a corner of the name, however small that is.
              const [mark, name] = [box(badge), box(drawnName)];
              const deep = Math.min(mark.b - name.t, name.r - mark.l) / flag.size;
              seen.tick = Math.max(seen.tick, deep);
              if (deep > 0.12) say(`${who}: the badge of ${flag.slot} reaches ${deep} em over the name`);
            }
            const counter = node.querySelector('.fx');
            if (showing(counter) !== flag.count > 0) say(`${who}: the count of ${flag.slot} is ${showing(counter) ? 'shown' : 'missing'}`);
            if (showing(counter)) {
              seen.counts += 1;
              if (counter.textContent !== `${flag.kind === 'wrong' ? '+' : '\u00d7'}${flag.count}`) {
                say(`${who}: the count of ${flag.slot} reads "${counter.textContent}" for ${flag.count}`);
              }
              // The figures: their box is as tall as their size and empty over and under them.
              const air = (0.5 - CAP_HEIGHT / 2) * flag.countSize;
              const { l, r, t, b } = box(counter);
              const figures = { l, r, t: t + air, b: b - air };
              mineBoxes.push({ what: `the count of ${flag.slot}`, box: figures });
              const apart = [figures.l - blockBox.r, blockBox.t - figures.b, blockBox.l - figures.r][1 - flag.countAt];
              if (apart < 5.4 || !within(figures, flag.countAt ? { ...row, t: blockBox.t, b: blockBox.b } : { ...blockBox, t: row.t })) {
                say(`${who}: the count of ${flag.slot} is at ${short(figures)}, its block at ${short(blockBox)}`);
              }
            }
            const arrow = node.querySelector('.fw');
            if (showing(arrow) !== (flag.way !== 0)) say(`${who}: the arrow of ${flag.slot} is ${showing(arrow) ? 'shown' : 'missing'}`);
            if (showing(arrow)) {
              const arrowBox = box(arrow);
              mineBoxes.push({ what: `the arrow of ${flag.slot}`, box: arrowBox });
              if (flag.way < 0 ? arrowBox.r > blockBox.l + 0.6 : arrowBox.l < blockBox.r - 0.6) {
                say(`${who}: the arrow of ${flag.slot} is on the wrong side of it`);
              }
            }
            const tail = part.tailPoints(flag);
            const [line, colour, outline] = ['.tl', '.tf', '.ts'].map((selector) => node.querySelector(selector));
            if (tail.stem) {
              const drawnLine = ['x1', 'y1', 'x2', 'y2'].map((attribute) => Number(line.getAttribute(attribute)));
              if (String(drawnLine) !== String(tail.stem) || !showing(line)) say(`${who}: the line of ${flag.slot} is not as planned`);
            } else if (colour.getAttribute('points') !== tail.fill || outline.getAttribute('points') !== tail.edge) {
              say(`${who}: the pointer of ${flag.slot} is not as planned`);
            }
            // Where the pointer ends: in its key, over the edge of the keyboard; and at that edge when the key is beyond it.
            const end = box(tail.stem ? line : colour);
            const into = tail.stem ? 5 : flag.beyond ? 2 : 6;
            if (Math.abs(end.b - (row.b + into)) > 0.8) say(`${who}: the pointer of ${flag.slot} ends ${end.b - row.b} px below the row`);
            const tip = (flag.foot[0] + flag.foot[1]) / 2 + row.l;
            const key = keyEls.get(flag.midi);
            if (flag.beyond === 0 && key && (tip < box(key).l - 0.6 || tip > box(key).r + 0.6)) {
              say(`${who}: the pointer of ${flag.slot} ends beside key ${flag.midi}`);
            }
            for (const piece of mineBoxes) {
              const room = { ...row, r: Math.min(row.r + (piece.out || 0), innerWidth) };
              if (!within(piece.box, room, 0.8)) {
                say(`${who}: ${piece.what} leaves the row of the flags (${short(piece.box)} in ${short(row)})`);
              }
              pieces.push({ flag: `${index} ${flag.slot}`, what: `${who}: ${piece.what}`, box: piece.box });
            }

            // ---- its colours
            const style = getComputedStyle(block);
            const ink = rgba(style.color);
            if (flag.kind === 'hold' || flag.kind === 'context') {
              need(`a ${flag.kind} name on the ground`, ink, ground, 4.5);
              need(`the line of a ${flag.kind} name on the ground`, rgba(getComputedStyle(node.querySelector('.tl')).stroke), ground, 3);
              if (flag.kind === 'hold') {
                const bar = getComputedStyle(block, '::after');
                stands('the bar of a held name', rgba(bar.backgroundColor), rgba(bar.boxShadow.match(/^\S+?\([^)]*\)/)[0]), ground);
              }
            } else {
              // The sign of a wrong key is cut out of its line: the red lies on it.
              const cut = flag.kind === 'wrong';
              const fill = rgba(cut ? getComputedStyle(block, '::before').backgroundColor : style.backgroundColor);
              const what = `a ${paused ? 'paused' : flag.kind} flag of the ${flag.hand} hand`;
              need(`the name on ${what}`, ink, fill, 4.5);
              stands(what, fill, rgba(cut ? style.backgroundColor : style.borderTopColor), ground);
              stands(`the pointer of ${what}`, rgba(getComputedStyle(colour).fill), rgba(getComputedStyle(outline).stroke), ground);
              // What is done, or not asked for at the moment, is an outline: only what is to be struck now is filled.
              const hollow = flag.kind === 'ok' || paused;
              if (ratio(fill, ground) < 1.05 !== hollow) say(`${who}: ${flag.slot} is ${hollow ? 'filled' : 'an outline'}, and is ${what}`);
              if (showing(badge)) {
                const disc = rgba(getComputedStyle(badge).backgroundColor);
                need('the mark in a badge', rgba(getComputedStyle(badge).color), disc, 3);
                need('a badge on the ground', disc, ground, 3);
              }
              if (showing(counter)) need('the count on the ground', rgba(getComputedStyle(counter).color), ground, 4.5);
              if (showing(arrow)) need('the arrow on the ground', rgba(getComputedStyle(arrow).color), ground, 3);
            }
          }
          const tab = el.querySelector('.kp-edge');
          if (showing(tab) !== Boolean(edge)) {
            say(`${who}: the tab is ${showing(tab) ? 'shown' : 'missing'}, and the next step lies ${edge || 'inside the window'}`);
          }
          if (showing(tab)) {
            seen.tabs += 1;
            const tabBox = box(tab);
            if (!within(tabBox, row)) say(`${who}: the tab leaves the row`);
            if (Math.abs(edge === 'left' ? tabBox.l - row.l : tabBox.r - row.r) > 0.6) say(`${who}: the tab is not at the ${edge} end`);
            if (tab.getAttribute('aria-label') !== `The next keys are further ${edge}`) {
              say(`${who}: the tab says "${tab.getAttribute('aria-label')}"`);
            }
            pieces.push({ flag: `${index} tab`, what: `${who}: the tab`, box: tabBox });
            need('the tab on the ground', rgba(getComputedStyle(tab).backgroundColor), ground, 3);
            need('the mark on the tab', rgba(getComputedStyle(tab).color), rgba(getComputedStyle(tab).backgroundColor), 3);
          }
        } else if (el.querySelector('.fg')) {
          say(`${who} has flags and no row for them`);
        }

        // ---- the lamps: lit under what is heard, and under nothing else
        const felt = rgba(getComputedStyle(el.querySelector('.kp-felt')).backgroundColor);
        const lampRow = at(panel.lamps, origin);
        const lit = new Set();
        for (const lamp of el.querySelectorAll('.lamp.on')) {
          const midi = Number(lamp.dataset.lamp);
          lit.add(midi);
          seen.lamps += 1;
          if (!heard.some((note) => note.midi === midi)) say(`${who}: a lamp is lit under key ${midi}, which is not heard`);
          if (lamp.classList.contains('bad') !== wrongNow.includes(midi)) {
            say(`${who}: the lamp of key ${midi} is ${wrongNow.includes(midi) ? 'not red' : 'red'}`);
          }
          const lampBox = box(lamp);
          if (!within(lampBox, lampRow, 0.8)) say(`${who}: the lamp of key ${midi} leaves the row of the lamps`);
          if (lampBox.b - lampBox.t < Math.min(3, panel.lamps.h - 4) - 0.6) {
            say(`${who}: the lamp of key ${midi} is ${lampBox.b - lampBox.t} px tall`);
          }
          const key = keyEls.get(midi);
          if (key && (lampBox.l < box(key).l - 0.6 || lampBox.r > box(key).r + 0.6)) {
            say(`${who}: the lamp of key ${midi} is not under its key`);
          }
          if (getComputedStyle(lamp).opacity !== '1') say(`${who}: the lamp of key ${midi} is lit and cannot be seen`);
          const style = getComputedStyle(lamp);
          need('a lit lamp on the felt', rgba(lamp.classList.contains('bad') ? style.outlineColor : style.backgroundColor), felt, 3);
        }
        for (const note of heard) {
          const centre = keyBox(note.midi, window.low, panel.keyW).centre;
          if (centre < 0 || centre > panel.keys.w || !keyEls.has(note.midi)) continue;
          heardShown.add(note.midi);
          // The lamp of a wrong key is lit where the key is red.
          const dark = wrongNow.includes(note.midi) && want.get(note.midi) !== 's-wrong';
          if (lit.has(note.midi) === dark) {
            say(`${who}: key ${note.midi} is heard and its lamp is ${dark ? 'lit beside the red one' : 'dark'}`);
          }
        }
        endLamps += [...el.querySelectorAll('.lamp-edge.on')].length;
        for (const lamp of el.querySelectorAll('.lamp-edge.on')) {
          if (!within(box(lamp), lampRow, 0.8)) say(`${who}: the lamp at the end of the row leaves it`);
        }

        // ---- the keys that are down, with the screen keys
        const down = [...el.querySelectorAll('.k.down')].map((key) => Number(key.dataset.midi));
        if (model.input.source === 'keys') {
          for (const note of heard) {
            if (keyEls.has(note.midi) && !down.includes(note.midi)) say(`${who}: key ${note.midi} is down and is not drawn so`);
          }
          for (const midi of down) if (!heard.some((note) => note.midi === midi)) say(`${who}: key ${midi} is drawn down and is not`);
          for (const label of el.querySelectorAll('.kt.let')) {
            seen.letters += 1;
            const midi = Number(label.closest('.k').dataset.midi);
            if (label.textContent !== letters.get(midi)) {
              say(`${who}: key ${midi} carries "${label.textContent}", and "${letters.get(midi)}" plays it`);
            }
            // A small key cap, on its key and over the hand's shape, which nobody takes for the name of a note.
            const cap = label.querySelector('b');
            const key = label.closest('.k');
            const black = key.classList.contains('b');
            const kind = black ? 'a black' : 'a white';
            if (!within(box(cap), box(key), 0.6)) say(`${who}: the key cap "${label.textContent}" leaves key ${midi}`);
            const style = getComputedStyle(cap);
            need(`the letter on the cap of ${kind} key`, rgba(style.color), rgba(style.backgroundColor), 4.5);
            const under = over(rgba(getComputedStyle(key).backgroundColor), black ? [0, 0, 0, 1] : [255, 255, 255, 1]);
            stands(`the cap on ${kind} key`, rgba(style.backgroundColor), rgba(style.borderTopColor), under);
            if (parseFloat(style.fontSize) > 15) say(`${who}: the letter "${label.textContent}" is as large as the name of a note`);
          }
        } else {
          if (down.length) say(`${who}: keys are drawn down without the screen keys`);
          if (el.querySelector('.kt.let')) say(`${who}: keys carry letters without the screen keys`);
        }

        // ---- colours of the picture
        const band = el.querySelector('.kp-band');
        if (band) {
          const fill = over(rgba(getComputedStyle(band).backgroundColor), ground);
          need(
            `the letter on ${panel.context ? 'an outlined' : 'a'} band`,
            rgba(getComputedStyle(band.querySelector('.lbl')).color),
            fill,
            4.5,
          );
          const { borderTopColor, borderRightColor } = getComputedStyle(band);
          if (panel.context) need('the outline of a band on the ground', rgba(borderTopColor), ground, 3);
          else stands('a band', fill, rgba(borderRightColor), ground);
          const label = `${panel.hand === 'R' ? 'Right' : 'Left'} hand${panel.context ? ', not practised' : ''}`;
          if (band.getAttribute('aria-label') !== label) {
            say(`${who}: the band says "${band.getAttribute('aria-label')}"`);
          }
        }
        const plainWhite = rgba(getComputedStyle(el.querySelector('.k.w:not(.on):not(.down)')).backgroundColor);
        const plainBlack = rgba(getComputedStyle(el.querySelector('.k.b:not(.on):not(.down)')).backgroundColor);
        need('a black key beside a white key', plainBlack, plainWhite, 3);
        for (const key of el.querySelectorAll('.k.on')) {
          const style = getComputedStyle(key);
          const shape = getComputedStyle(key, '::after');
          const own = key.classList.contains('b') ? plainBlack : plainWhite;
          const kind = [...key.classList].find((cls) => cls.startsWith('s-'));
          const fill = over(rgba(style.backgroundColor), own);
          const colour = key.classList.contains('b') ? 'black' : 'white';
          if (kind === 's-strike' || kind === 's-miss' || kind === 's-wrong') {
            // Its line is there at every width of a key: one px of its own at each side at least.
            const line = [style.borderLeftColor, style.borderRightColor].map(rgba);
            const widths = [style.borderLeftWidth, style.borderRightWidth].map(parseFloat);
            if (Math.min(...widths) < 1) say(`${who}: key ${key.dataset.midi} is lit, and has no line at its sides`);
            for (const side of line) stands(`${kind}: the key beside a white key`, fill, side, plainWhite);
            for (const side of line) stands(`${kind}: the key beside a black key`, fill, side, plainBlack);
            need(`${kind}: the shape on the key`, rgba(kind === 's-miss' ? shape.borderTopColor : shape.backgroundColor), fill, 3);
          } else if (kind === 's-ok') {
            need(`s-ok: the tick on a ${colour} key`, rgba(shape.backgroundColor), fill, 3);
          } else if (kind === 's-hold') {
            need(`s-hold: the hatching on a ${colour} key`, rgba(style.getPropertyValue('--hand')), own, 3);
          } else if (kind === 's-next') {
            need(`s-next: the outline of a ${colour} key`, rgba(style.getPropertyValue('--hand')), own, 3);
            need(`s-next: the shape on a ${colour} key`, rgba(shape.borderTopColor), fill, 3);
          } else if (kind === 's-ctx') {
            need(
              `s-ctx: the shape on a ${colour} key`,
              rgba(key.classList.contains('b') ? shape.backgroundColor : shape.borderTopColor),
              fill,
              3,
            );
          }
        }
        const wedge = el.querySelector('.k.mc:not(.on)');
        if (wedge) {
          need(
            'the wedge of middle C on its key',
            rgba(getComputedStyle(wedge, '::before').backgroundColor),
            over(rgba(getComputedStyle(wedge).backgroundColor), plainWhite),
            3,
          );
        }
        const frame = el.querySelector('.loc-own');
        if (frame) need('the frame of the locator on the ground', rgba(getComputedStyle(frame).borderTopColor), ground, 3);
      });

      for (let i = 0; i < pieces.length; i++) {
        for (let j = i + 1; j < pieces.length; j++) {
          if (pieces[i].flag !== pieces[j].flag && cover(pieces[i].box, pieces[j].box)) {
            say(`${pieces[i].what} covers ${pieces[j].what} (${short(pieces[i].box)} and ${short(pieces[j].box)})`);
          }
        }
      }
      const beyond = heard.filter((note) => !heardShown.has(note.midi)).length;
      if (beyond > 0 !== endLamps > 0) {
        say(`${beyond} heard keys lie beyond the keyboards, and ${endLamps} lamps are lit at the ends of the rows`);
      }

      // ---- every label of the part: 25 px or more, inside the part, readable on what lies behind it
      for (const label of root.querySelectorAll('.lbl')) {
        const style = getComputedStyle(label);
        if (style.visibility === 'hidden' || !label.getClientRects().length) continue;
        const size = parseFloat(style.fontSize) * (style.transform === 'none' ? 1 : new DOMMatrixReadOnly(style.transform).d);
        seen.texts += 1;
        seen.leastText = Math.min(seen.leastText, size);
        if (size < 25 - 0.05) say(`"${label.textContent}" is set at ${size} px`);
        if (!within(box(label), rootBox)) say(`"${label.textContent}" leaves the part`);
        if (label.closest('.kt')) {
          const key = label.closest('.k');
          // Every C carries its name as the notes are called, with the number of its octave where that belongs to it.
          const midi = Number(key.dataset.midi);
          const called = model.settings.names === 'solfege' ? 'Do' : `C${midi / 12 - 1}`;
          if (label.textContent !== called || style.textTransform !== (called === 'Do' ? 'none' : 'uppercase')) {
            say(`key ${midi} carries "${label.textContent}" (${style.textTransform}), and is called ${called}`);
          }
          seen.octaves.add(label.textContent);
          const plate = rgba(style.backgroundColor);
          const behind = plate[3] >= 0.999 ? plate : over(rgba(getComputedStyle(key).backgroundColor), [255, 255, 255, 1]);
          need(
            `the name of an octave on a ${key.classList.contains('b') ? 'black' : 'white'} key`,
            rgba(style.color),
            behind,
            4.5,
          );
        }
      }
    }
  }
  return { problems, errors, seen: { ...seen, octaves: [...seen.octaves].sort() } };
}

for (const size of SIZES) {
  test(`in the view at ${size}: every fixture of the practice screen, light and dark`, async (t) => {
    const { context, page, problems } = await openFixture(size);
    try {
      const result = await page.evaluate(inspectFixtures, { themes: ['light', 'dark'] });
      const { seen } = result;
      const ours = [...result.errors, ...problems.script].filter(isOurs);
      const theirs = [...result.errors, ...problems.script].filter((text) => !isOurs(text));
      assert.deepEqual(ours, [], 'the keyboards threw');
      assert.deepEqual(problems.network, [], 'the page asked for something that is not its own');
      assert.deepEqual(result.problems, []);
      assert.ok(
        seen.states >= 2 * 30 && seen.flags > 200 && seen.keys > 300 && seen.lamps > 30 && seen.colours > 1500,
        `little was looked at: ${JSON.stringify({ ...seen, least: undefined })}`,
      );
      assert.ok(seen.leastText >= 25 - 0.05, `text of ${seen.leastText} px`);
      // Where the white keys are wide enough the C keys carry their name, and on every phone they are too narrow for it.
      const names = seen.octaves.map((name) => name.replace(/\d$/, '')).join();
      if (['768x1024', '1440x900'].includes(size)) assert.match(names, /^(C,)+Do$/);
      else if (Math.min(...size.split('x')) < 600) assert.equal(names, '');
      assert.ok(seen.higher > 4, `${seen.higher} flags stand higher`);
      if (theirs.length) t.diagnostic(`script errors that are not the keyboards' (${theirs.length}): ${theirs.slice(0, 3).join(' | ')}`);
      const lowest = Object.entries(seen.least).sort((a, b) => a[1] - b[1]).slice(0, 4).map(([what, value]) => `${what} ${value}`);
      t.diagnostic(
        `${seen.states} states, ${seen.keys} marked keys, ${seen.flags} flags, ${seen.counts} counts, ${seen.tabs} tabs, ` +
          `${seen.lamps} lamps, ${seen.letters} letters, ${seen.texts} texts (least ${Math.round(seen.leastText * 10) / 10} px, ` +
          `least capitals of a name to strike ${Math.round(seen.leastCapital * 10) / 10} px), ` +
          `${seen.higher} flags higher, ${seen.colours} pairs of colours (lowest: ${lowest.join('; ')})`,
      );
    } finally {
      await context.close();
    }
  });
}

// Under a sheet of music the keyboards are lower and the flags smaller, or there are none, and one keyboard is there for both
// hands where otherwise there would be two.
for (const size of ['390x844', '412x915', '640x360', '768x1024', '1024x768', '1440x900']) {
  test(`under a sheet of music at ${size}: every fixture of the practice screen`, async (t) => {
    const { context, page, problems } = await openFixture(size);
    try {
      const { seen, errors, problems: found } = await page.evaluate(inspectFixtures, { themes: ['light'], score: 'staff' });
      assert.deepEqual([...errors, ...problems.script].filter(isOurs), [], 'the keyboards threw');
      assert.deepEqual(found, []);
      assert.ok(seen.states >= 30 && seen.sheets === seen.states && seen.keys > 150, JSON.stringify({ ...seen, least: undefined }));
      t.diagnostic(
        `${seen.states} states, ${seen.keys} marked keys, ${seen.flags} flags, ${seen.lamps} lamps, least text ` +
          `${Math.round(seen.leastText * 10) / 10} px, a tick reaches ${Math.round(seen.tick * 100) / 100} em over its name`,
      );
    } finally {
      await context.close();
    }
  });
}

// How far two colours are apart, as eyes see them (CIE Lab, delta E 1976): normal eyes, and the two kinds that do not tell
// red from green (Machado, Oliveira and Fernandes 2009, severity 1).
const EYES = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
};
function labOf(rgb, eyes) {
  const linear = rgb.map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
  const [r, g, b] = EYES[eyes].map((row) => Math.min(1, Math.max(0, row.reduce((sum, share, i) => sum + share * linear[i], 0))));
  // X, Y and Z, each as a share of what white has of it.
  const xyz = [[0.4339, 0.3762, 0.1899], [0.2126, 0.7152, 0.0722], [0.0177, 0.1095, 0.8728]].map(([x, y, z]) => x * r + y * g + z * b);
  const [fx, fy, fz] = xyz.map((share) => (share > 0.008856 ? Math.cbrt(share) : 7.787 * share + 16 / 116));
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

test('neither hand is taken for the other, nor a key to strike for a wrong one, by eyes that do not tell red from green', async (t) => {
  const { context, page } = await openFixture('390x844', { fixture: 'keys:wrong-chord' });
  try {
    for (const theme of ['light', 'dark']) {
      const drawn = await page.evaluate((name) => {
        const { fixture } = window;
        fixture.show({ ...fixture.model, theme: name, settings: { ...fixture.model.settings, theme: name } });
        const fill = (selector, pseudo) =>
          getComputedStyle(document.querySelector(`.part-keys ${selector}`), pseudo).backgroundColor.match(/\d+/g).slice(0, 3).map(Number);
        return {
          flags: { right: fill('.fg.strike.hand-R .fb'), left: fill('.fg.strike.hand-L .fb'), wrong: fill('.fg.wrong .fb', '::before') },
          keys: { right: fill('.k.s-strike.hand-R'), left: fill('.k.s-strike.hand-L'), wrong: fill('.k.s-wrong') },
        };
      }, theme);
      for (const [what, { right, left, wrong }] of Object.entries(drawn)) {
        for (const eyes of Object.keys(EYES)) {
          const apart = (a, b) => Math.hypot(...labOf(a, eyes).map((value, i) => value - labOf(b, eyes)[i]));
          const found = [apart(right, wrong), apart(right, left), apart(left, wrong)];
          assert.ok(Math.min(...found) >= 30, `${theme}, ${eyes}, ${what}: right/wrong, right/left, left/wrong are ${found} apart`);
          if (what === 'flags') t.diagnostic(`${theme}, ${eyes}: right/wrong, right/left, left/wrong ${found.map(Math.round).join(', ')}`);
        }
      }
    }
  } finally {
    await context.close();
  }
});

// RUNS IN THE PAGE. A keyboard part of its own, on a stage of its own, walked through every step of the chart
// for each choice of hands: after each step the keys that are marked, and where every flag stands. `sheet`: under a sheet of
// music.
async function inspectSteps({ sizes, handsList, names, sheet = false }) {
  const part = await import('/view-keys.js');
  const { layoutFor, layoutProperties } = await import('/view-layout.js');
  const { buildDisplay, chartFacts, whiteIndex } = await import('/view-data.js');
  const { isBlackKey } = await import('/theory.js');
  const { spokenName } = await import('/view-glyphs.js');
  const { scoreFacts, scoreFor } = await import('/score-layout.js');
  const fx = window.fixture;
  const problems = [];
  const report = [];
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom };
  };
  const cover = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.6 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.6;
  const sorted = (keys) => [...keys].sort((a, b) => a - b);

  for (const hands of handsList) {
    const chart = fx.tools.chart(hands);
    for (const size of sizes) {
      const [width, height] = size.split('x').map(Number);
      const staves = sheet && { score: 'staff', staff: scoreFacts(chart), scoreFor };
      const layout = layoutFor(width, height, { ...chartFacts(chart), screenKeys: false, names, ...staves });
      const display = buildDisplay(chart, layout, { names });
      const count = display.steps.length;
      const practised = hands === 'both' ? ['L', 'R'] : [hands === 'right' ? 'R' : 'L'];
      const stage = document.createElement('div');
      stage.className = 'view';
      stage.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;z-index:99`;
      for (const [name, value] of Object.entries(layoutProperties(layout))) stage.style.setProperty(name, value);
      const root = document.createElement('div');
      root.className = 'part part-keys';
      for (const [name, value] of [['--x', layout.hands.x], ['--y', layout.hands.y], ['--w', layout.hands.w], ['--h', layout.hands.h]]) {
        root.style.setProperty(name, `${value}px`);
      }
      stage.append(root);
      document.body.append(stage);
      const actions = [];
      const keys = part.createKeys(root, { onAction: (action) => actions.push(action) });
      const base = fx.tools.model({ settings: { hands, names }, practice: fx.tools.practice(chart, { step: 0 }) });
      const waiting = { kind: 'waiting', have: [], missing: [], wrong: [] }; // a new one for every step, as the app makes them
      const stateAt = (step) => ({
        model: { ...base, practice: { ...base.practice, step, range: { from: 0, to: count - 1 }, verdict: { ...waiting } } },
        layout, display, letters: null,
      });
      const where = `${names} ${hands} ${size}`;
      const say = (text) => problems.length < 30 && problems.push(`${where}: ${text}`);
      const seen = { steps: 0, marked: 0, flags: 0, moves: 0, rebuilt: 0, lower: 0, leastGap: Infinity };

      keys.update(stateAt(0));
      const built = [...root.querySelectorAll('.k')];
      const panelEls = [...root.querySelectorAll(':scope > .kp')];
      const boards = panelEls.map((el) => el.querySelector('.kp-board'));
      const slides = panelEls.map((el) => el.querySelector('.kp-slide'));
      const rows = panelEls.map((el) => el.querySelector('.kp-flags'));
      const keyEls = panelEls.map((el) => new Map([...el.querySelectorAll('.k')].map((key) => [Number(key.dataset.midi), key])));
      // Anything added to or taken from the part during the steps, but for the name on a flag and the figure of
      // its count, means that something was built on a step.
      const changed = (records) => {
        for (const record of records) {
          const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
          if (!target || !(target.closest('.fn') || target.closest('.fx'))) seen.rebuilt += 1;
        }
      };
      const watcher = new MutationObserver(changed);
      watcher.observe(root, { childList: true, subtree: true });
      let slideWas = slides.map((slide) => slide.style.transform);

      for (let at = 0; at < count; at++) {
        keys.update(stateAt(at));
        seen.steps += 1;
        const step = display.steps[at];
        const next = at + 1 < count ? display.steps[at + 1] : null;
        const pieces = [];
        layout.panels.forEach((panel, index) => {
          const el = panelEls[index];
          const shown = panel.hand === 'B' ? ['L', 'R'] : [panel.hand];
          const mine = shown.filter((hand) => practised.includes(hand));
          const strike = new Map();
          const hold = new Map();
          const after = new Map();
          const fingers = { 's-strike': new Map(), 's-next': new Map() };
          for (const hand of mine) {
            for (const key of step[hand] ? step[hand].keys : []) strike.set(key, hand);
            for (const key of step.holds[hand]) hold.set(key, hand);
            for (const key of next && next[hand] ? next[hand].keys : []) after.set(key, hand);
            if (step[hand]) step[hand].keys.forEach((key, i) => fingers['s-strike'].set(key, step[hand].fingers[i]));
            if (next && next[hand]) next[hand].keys.forEach((key, i) => fingers['s-next'].set(key, next[hand].fingers[i]));
          }
          fingers['s-hold'] = new Map(Object.entries(step.holdFingers).map(([key, finger]) => [Number(key), finger]));
          const context = mine.length < shown.length ? step.context : [];
          const want = { 's-strike': sorted(strike.keys()), 's-hold': sorted([...hold.keys()].filter((key) => !strike.has(key))) };
          want['s-next'] = sorted([...after.keys()].filter((key) => !strike.has(key) && !hold.has(key)));
          want['s-ctx'] = sorted(context.filter((key) => !strike.has(key) && !hold.has(key) && !after.has(key)));
          const drawn = { 's-strike': [], 's-hold': [], 's-next': [], 's-ctx': [] };
          for (const key of el.querySelectorAll('.k.on')) {
            const kind = [...key.classList].find((cls) => cls.startsWith('s-'));
            const midi = Number(key.dataset.midi);
            if (!drawn[kind]) say(`step ${at} ${panel.hand}: key ${midi} is drawn "${kind}"`);
            else drawn[kind].push(midi);
            seen.marked += 1;
            const number = key.classList.contains('num') ? getComputedStyle(key, '::after').content : '';
            const finger = fingers[kind] ? `"${fingers[kind].get(midi)}"` : '';
            if (number !== finger) say(`step ${at} ${panel.hand}: key ${midi} (${kind}) has the number ${number}, its finger is ${finger}`);
          }
          for (const kind of Object.keys(want)) {
            const onBoard = want[kind].filter((midi) => keyEls[index].has(midi));
            if (JSON.stringify(sorted(drawn[kind])) !== JSON.stringify(onBoard)) {
              say(`step ${at} ${panel.hand}: the keys drawn "${kind}" are ${sorted(drawn[kind])}, and the step's are ${onBoard}`);
            }
          }
          // The keys to strike and to hold are in the picture; of a step that is wider than the keyboard, the top of it.
          const boardBox = box(boards[index]);
          const asked = [...want['s-strike'], ...want['s-hold']];
          const top = Math.max(...asked);
          const least = whiteIndex(top) + (isBlackKey(top) ? 1 : 0) - panel.white + 1;
          for (const midi of asked) {
            const key = keyEls[index].get(midi);
            if (!key && whiteIndex(midi) < least) seen.lower += 1;
            else if (!key) say(`step ${at} ${panel.hand}: key ${midi} is asked for, and the keyboard does not have it`);
            else if (box(key).l < boardBox.l - 0.6 || box(key).r > boardBox.r + 1.6) {
              say(`step ${at} ${panel.hand}: key ${midi} is asked for, and lies outside the picture`);
            }
          }
          if (!rows[index]) {
            if (panel.flags.h || el.querySelector('.fg')) say(`step ${at} ${panel.hand}: flags without a row, or a row without flags`);
            return;
          }
          // The flags: every box of each inside the row, the names in the order of the keys, each pointer on its key.
          const rowBox = box(rows[index]);
          const visible = [...el.querySelectorAll('.fg')].filter((node) => !node.classList.contains('off'));
          const named = [];
          for (const node of visible) {
            seen.flags += 1;
            const block = node.querySelector('.fb');
            const blockBox = box(block);
            const boxes = [blockBox];
            for (const selector of ['.fq', '.fx', '.fw']) {
              const extra = node.querySelector(selector);
              if (getComputedStyle(extra).display !== 'none') boxes.push(box(extra));
            }
            for (const one of boxes) {
              if (one.l < rowBox.l - 0.8 || one.r > rowBox.r + 0.8 || one.t < rowBox.t - 0.8 || one.b > rowBox.b + 0.8) {
                say(`step ${at} ${panel.hand}: the flag ${node.dataset.slot} leaves its row`);
              }
              pieces.push({ flag: `${index} ${node.dataset.slot}`, box: one });
            }
            if (node.classList.contains('strike')) {
              named.push({ left: blockBox.l, label: block.getAttribute('aria-label'), node, blockBox });
            }
          }
          named.sort((a, b) => a.left - b.left);
          const handOf = (midi) => (strike.get(midi) === 'L' ? 'Left' : 'Right');
          const expected = want['s-strike'].map((midi) =>
            `${handOf(midi)} hand: ${spokenName(display.names[midi])}, finger ${fingers['s-strike'].get(midi)}`);
          const labels = named.map((flag) => flag.label.replace(/, \d+ times$/, ''));
          if (JSON.stringify(labels) !== JSON.stringify(expected)) {
            say(`step ${at} ${panel.hand}: the flags read ${labels.join(' / ')}, and the step asks for ${expected.join(' / ')}`);
          }
          named.forEach((flag, i) => {
            const key = keyEls[index].get(want['s-strike'][i]);
            if (!key) return;
            const points = flag.node.querySelector('.tf').getAttribute('points').split(' ').map((pair) => pair.split(',').map(Number));
            const [right, left] = points.slice(3, 5); // where the pointer ends, in its key
            const foot = flag.blockBox.l + (left[0] + right[0]) / 2;
            const { l, r } = box(key);
            if (foot < l - 0.6 || foot > r + 0.6) {
              say(`step ${at} ${panel.hand}: the pointer of "${flag.label}" ends at ${foot}, its key is at ${l} to ${r}`);
            }
          });
        });
        for (let i = 0; i < pieces.length; i++) {
          for (let j = i + 1; j < pieces.length; j++) {
            if (pieces[i].flag === pieces[j].flag) continue;
            if (cover(pieces[i].box, pieces[j].box)) say(`step ${at}: the flag ${pieces[i].flag} covers ${pieces[j].flag}`);
            if (pieces[i].flag.split(' ')[0] === pieces[j].flag.split(' ')[0]) {
              const gap = Math.max(pieces[j].box.l - pieces[i].box.r, pieces[i].box.l - pieces[j].box.r);
              if (gap > -50) seen.leastGap = Math.min(seen.leastGap, gap);
            }
          }
        }
        const slideNow = slides.map((slide) => slide.style.transform);
        if (slideNow.some((transform, index) => transform !== slideWas[index])) seen.moves += 1;
        slideWas = slideNow;
      }
      changed(watcher.takeRecords());
      watcher.disconnect();
      const still = [...root.querySelectorAll('.k')];
      if (still.length !== built.length || still.some((key, index) => key !== built[index])) {
        say('the keys were built again during the steps');
      }
      if (seen.rebuilt) say(`${seen.rebuilt} elements were added or removed during the steps`);
      if (actions.length) say(`the part sent ${actions.length} actions without being touched`);
      keys.destroy();
      if (root.children.length) say('destroy() left something in the part');
      // The widest chord of the song takes 37 white keys, from the low G flat to the high one, and a phone on its side shows 36.
      if (seen.lower !== (size === '640x360' && hands === 'both' ? 1 : 0)) say(`${seen.lower} keys lie lower than the keyboard reaches`);
      stage.remove();
      report.push(
        `${where}: ${seen.steps} steps, ${seen.marked} marked keys, ${seen.flags} flags, the picture moved ${seen.moves} times, ` +
          `least gap between two flags ${Math.round(seen.leastGap * 10) / 10} px`,
      );
    }
  }
  return { problems, report };
}

test('every step of a whole song in a keyboard of its own: phone and wide, all choices of hands, letters and syllables', async (t) => {
  const { context, page, problems } = await openFixture('390x844');
  try {
    for (const names of ['letters', 'solfege']) {
      const result = await page.evaluate(inspectSteps, { sizes: ['360x640', '1440x900'], handsList: HANDS, names });
      assert.deepEqual(result.problems, []);
      assert.equal(result.report.length, 6);
      for (const line of result.report) t.diagnostic(line);
    }
    // Under a sheet of music: two keyboards with small flags, and one that only lights the keys.
    const under = await page.evaluate(inspectSteps, { sizes: ['412x915', '640x360'], handsList: ['both'], names: 'letters', sheet: true });
    assert.deepEqual(under.problems, []);
    for (const line of under.report) t.diagnostic(`under a sheet, ${line}`);
    assert.ok(/ 0 flags/.test(under.report[1]) && !/ 0 (flags|marked)/.test(under.report[0]), under.report.join());
    assert.deepEqual(problems.script.filter(isOurs), []);
    assert.deepEqual(problems.network, []);
  } finally {
    await context.close();
  }
});

// ------------------------------------------------------------------------------------------- the numbers of the fingers

// RUNS IN THE PAGE. The view led over the song, every `stride` steps, with the numbers of the fingers and every verdict there is,
// for the microphone and for the screen keys once their keys carry letters: how high the numerals are, and whether anything lies
// on anything. `score`: 'staff' for the keyboards under a sheet of music.
async function inspectNumbers({ names, stride, score = 'names' }) {
  const fx = window.fixture;
  const chart = fx.tools.chart('both');
  const root = document.querySelector('.part-keys');
  // The keyboards under a sheet are so low that a black key reaches over the corner of the shape on a white one, as it does without
  // numbers. There it is the figure that has to be free (0.78 of its height is the width of the widest), but for a corner of 2.5 px.
  const isLow = score === 'staff';
  const problems = [];
  const seen = {
    steps: 0, onKeys: 0, onFlags: 0, onBlack: 0, caps: 0, octaves: 0, verdicts: 0, numerals: [Infinity, 0], flags: [Infinity, 0],
  };
  const pen = document.createElement('canvas').getContext('2d');
  const heights = new Map();
  // What a canvas measures of a figure as it is drawn here, from its highest to its lowest ink (ten times as large: it rounds).
  const inkOf = (style, figure) => {
    const font = `${style.fontWeight} ${10 * parseFloat(style.fontSize)}px ${style.fontFamily}`;
    const key = `${figure} ${font}`;
    if (!heights.has(key)) {
      pen.font = font;
      const ink = pen.measureText(figure);
      heights.set(key, (ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent) / 10);
    }
    return heights.get(key);
  };
  const widen = (range, value) => range.splice(0, 2, Math.min(range[0], value), Math.max(range[1], value));
  const box = (el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    return { l: left, t: top, r: right, b: bottom };
  };
  const cover = (a, b, slack = 0.6) =>
    Math.min(a.r, b.r) - Math.max(a.l, b.l) > slack && Math.min(a.b, b.b) - Math.max(a.t, b.t) > slack;
  // A verdict and a number have a ring in the colour of the ground: two rings may touch, no ring reaches the ink of the other.
  const inkBox = ({ box: { l, t, r, b }, ring = 0 }) => ({ l: l + ring, t: t + ring, r: r - ring, b: b - ring });
  const hides = (a, b) => cover(inkBox(a), b.box) || cover(a.box, inkBox(b));
  // Where the shape of a marked key is: the whole of it, or what is cut out of it for a tick or a cross.
  const shapeBox = (key, style) => {
    const own = getComputedStyle(key);
    const around = box(key);
    const size = parseFloat(style.width);
    const middle = around.l + parseFloat(own.borderLeftWidth) + parseFloat(style.left) + parseFloat(style.marginLeft) + size / 2;
    const foot = around.b - parseFloat(own.borderBottomWidth) - parseFloat(style.bottom);
    const scale = style.transform === 'none' ? 1 : new DOMMatrixReadOnly(style.transform).a;
    const corners = style.clipPath.match(/[\d.]+% [\d.]+%/g) || ['0% 0%', '100% 100%'];
    const points = corners.map((point) => point.split(' ').map(parseFloat));
    const side = (axis, least) => (Math[least ? 'min' : 'max'](...points.map((point) => point[axis])) / 100 - 0.5) * size * scale;
    const centre = foot - size / 2;
    return { l: middle + side(0, true), r: middle + side(0, false), t: centre + side(1, true), b: centre + side(1, false) };
  };

  for (const source of ['mic', 'keys']) {
    const settings = { fingers: true, names, input: source, score };
    const input = fx.tools.input(source, 'listening');
    const base = fx.tools.model({ settings, input, practice: fx.tools.practice(chart, { step: 0 }) });
    fx.show(base);
    for (const type of source === 'keys' ? ['keydown', 'keyup'] : []) {
      document.body.dispatchEvent(new KeyboardEvent(type, { code: 'KeyZ', key: 'z', bubbles: true }));
    }
    const { width, height } = fx.layout;
    const least = Math.min(width, height) >= 600 ? 14 : 11;
    const always = new Map(); // what a number looks like on a white and on a black key of each keyboard
    for (let at = 0; at < chart.steps.length; at += stride) {
      const keys = chart.steps[at].notes.map((note) => note.midi);
      const verdicts = [
        { kind: 'waiting' },
        { kind: 'building', have: keys.slice(0, 1), missing: keys.slice(1) },
        { kind: 'unsure', have: keys.slice(1, 2), missing: [...keys.slice(0, 1), ...keys.slice(2)], tries: 1 },
        { kind: 'wrong', have: keys.slice(0, 1), missing: keys.slice(1), wrong: [keys[0] + 1, keys[keys.length - 1] - 2] },
      ];
      const verdict = verdicts[(at / stride) % verdicts.length];
      if (verdict.kind !== 'waiting') seen.verdicts += 1;
      const range = { from: 0, to: chart.steps.length - 1 };
      fx.view.render({ ...base, practice: fx.tools.practice(chart, { step: at, range, verdict }) });
      seen.steps += 1;
      const say = (text) => problems.length < 30 && problems.push(`${names} ${source} step ${at} ${verdict.kind}: ${text}`);
      [...root.querySelectorAll(':scope > .kp')].forEach((panel, index) => {
        const board = box(panel.querySelector('.kp-board'));
        const isIn = ({ l, r }) => r > board.l + 1 && l < board.r - 1;
        const pieces = [];
        let onKeys = 0;
        for (const key of panel.querySelectorAll('.k.on')) {
          const style = getComputedStyle(key, '::after');
          const shape = shapeBox(key, style);
          if (!isIn(shape)) continue;
          const isBlack = key.classList.contains('b');
          const what = `the mark of key ${key.dataset.midi} (${key.className})`;
          const numeral = key.classList.contains('num') ? inkOf(style, style.content.replace(/"/g, '')) : 0;
          if (!isLow) pieces.push({ what, box: shape });
          const figure = { l: (shape.l + shape.r - numeral * 0.78) / 2, r: (shape.l + shape.r + numeral * 0.78) / 2 };
          const middle = (shape.t + shape.b) / 2;
          const free = isLow ? { ...figure, t: middle - numeral / 2, b: middle + numeral / 2 } : shape;
          for (const black of isBlack ? [] : panel.querySelectorAll('.k.b')) {
            const mark = black.matches('.num') ? shapeBox(black, getComputedStyle(black, '::after')) : box(black);
            const isHidden = [box(black), mark].some((over) => cover(over, free, isLow ? 2.5 : 0.6));
            if (isHidden) say(`key ${black.dataset.midi} lies on ${what}`);
          }
          if (!numeral) continue;
          const drawn = `${style.fontSize} in ${style.width}, ${style.bottom} up`;
          const place = `${index} ${isBlack}`;
          if (!always.has(place)) always.set(place, drawn);
          if (always.get(place) !== drawn) say(`the number on key ${key.dataset.midi} is ${drawn}, and was ${always.get(place)}`);
          if (numeral < (isLow ? Math.min(least, 13) : least) - 0.2) say(`the number on key ${key.dataset.midi} is ${numeral} px high`);
          onKeys = Math.max(onKeys, parseFloat(style.fontSize));
          widen(seen.numerals, numeral);
          seen.onKeys += 1;
          if (isBlack) seen.onBlack += 1;
        }
        for (const text of panel.querySelectorAll('.kt.let, .oct')) {
          const where = box(text);
          if (!isIn(where) || getComputedStyle(text).visibility === 'hidden' || where.r === where.l) continue;
          pieces.push({ what: `"${text.textContent}" on key ${text.closest('.k').dataset.midi}`, box: where });
          seen[text.closest('.let') ? 'caps' : 'octaves'] += 1;
        }
        const flags = [...panel.querySelectorAll('.fg:not(.off)')];
        for (const flag of flags) {
          const label = flag.querySelector('.fb').getAttribute('aria-label');
          for (const selector of ['.fb', '.fq', '.fx', '.fw', '.ffn']) {
            const part = flag.querySelector(selector);
            const style = getComputedStyle(part);
            if (style.display === 'none') continue;
            const ring = ['.fq', '.ffn'].includes(selector) ? parseFloat(style.borderTopWidth) : 0;
            pieces.push({ what: `${selector} of "${label}"`, box: box(part), ring, flag, selector });
          }
          if (!flag.classList.contains('num')) continue;
          const number = flag.querySelector('.ffn');
          const style = getComputedStyle(number, '::before');
          const figure = style.content.replace(/"/g, '');
          const numeral = inkOf(style, figure);
          if (!label.includes(`, finger ${figure}`)) say(`"${label}" has the number ${figure}`);
          if (parseFloat(style.fontSize) < onKeys - 0.05) say(`the number of "${label}" is smaller than those on the keys`);
          if (numeral < least - 0.2) say(`the number of "${label}" is ${numeral} px high`);
          widen(seen.flags, numeral);
          seen.onFlags += 1;
        }
        const edge = panel.querySelector('.kp-edge.l, .kp-edge.r');
        if (edge) pieces.push({ what: 'the sign at the end of the row', box: box(edge) });
        const strikes = flags.filter((flag) => flag.classList.contains('strike'));
        const numbered = strikes.filter((flag) => flag.classList.contains('num')).length;
        if (numbered && numbered !== strikes.length) say(`${numbered} of ${strikes.length} flags have a number`);
        for (let i = 0; i < pieces.length; i++) {
          for (let j = i + 1; j < pieces.length; j++) {
            const [a, b] = [pieces[i], pieces[j]];
            // (On its own flag the number stands over the corner of the block: the ink under it is looked at in pictures.)
            const isOwn = a.flag && a.flag === b.flag && [a.selector, b.selector].includes('.fb');
            if (!isOwn && hides(a, b)) say(`${a.what} and ${b.what} lie on each other`);
          }
        }
      });
    }
  }
  return { problems, seen };
}

for (const size of ['390x844', '1280x720', '360x640', '740x360', '1024x768', '320x568', '844x390', '768x1024']) {
  test(`the numbers of the fingers at ${size}: large enough, of one size at every step, and nothing lies on them`, async (t) => {
    const { context, page, problems } = await openFixture(size, { fixture: 'fingers:chords' });
    try {
      for (const names of ['letters', 'solfege']) {
        const stride = (['390x844', '1280x720'].includes(size) ? 1 : 10) * (names === 'letters' ? 1 : 5);
        const { problems: found, seen } = await page.evaluate(inspectNumbers, { names, stride });
        assert.deepEqual(found, []);
        assert.ok(seen.onKeys > seen.steps && seen.onBlack > 5 && seen.onFlags > 5 && seen.verdicts > 5, JSON.stringify(seen));
        const range = (pair) => pair.map((value) => Math.round(value * 10) / 10).join(' to ');
        t.diagnostic(
          `${names}: ${seen.steps} steps, ${seen.onKeys} numbers on keys (${range(seen.numerals)} px high), ` +
            `${seen.onFlags} on flags (${range(seen.flags)}), ${seen.caps} caps, ${seen.octaves} names of a C`,
        );
      }
      assert.deepEqual(problems.script.filter(isOurs), []);
    } finally {
      await context.close();
    }
  });
}

test('the numbers of the fingers under a sheet: none is hidden on the low keys, and the flags have as large ones or none', async (t) => {
  const onFlags = [];
  for (const size of ['390x844', '768x1024', '820x1180', '1280x720', '1440x900']) {
    const { context, page } = await openFixture(size, { fixture: 'fingers:sheet' });
    try {
      const { problems: found, seen } = await page.evaluate(inspectNumbers, { names: 'letters', stride: 10, score: 'staff' });
      assert.deepEqual(found, []);
      assert.ok(seen.onKeys > seen.steps, JSON.stringify(seen));
      onFlags.push(seen.onFlags);
      t.diagnostic(`${size}: ${seen.steps} steps, ${seen.onKeys} numbers on keys, ${seen.onFlags} on flags`);
    } finally {
      await context.close();
    }
  }
  assert.ok(onFlags[0] === 0 && Math.max(...onFlags) > 0, `numbers on flags: ${onFlags}`);
});

test('the number on a flag lies on no ink of its name: letters and syllables, with flats and with sharps', async (t) => {
  // RUNS IN THE PAGE. The names over which a number stands at a step.
  const showStep = ({ names, transpose, step }) => {
    const { show, tools } = window.fixture;
    const chart = tools.chart('both', transpose);
    show(tools.model({ settings: { fingers: true, names, transpose }, practice: tools.practice(chart, { step }) }));
    return [...document.querySelectorAll('.part-keys .fg.num:not(.off) .ffn')].map((number) => {
      const { left, top, width } = number.getBoundingClientRect();
      const name = number.parentElement.querySelector('.fb').getAttribute('aria-label');
      return { name, left, top, width, isRound: getComputedStyle(number).borderTopLeftRadius !== '0px' };
    });
  };
  // RUNS IN THE PAGE. How many pixels two pictures have different inside of each shape, and in all.
  const compare = async ({ pictures, shapes }) => {
    const [a, b] = await Promise.all(pictures.map(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, image.width, image.height);
    }));
    // (The same picture drawn twice can be a few levels apart at a slanted edge: that is no ink.)
    const differs = (x, y) => {
      const at = (y * a.width + x) * 4;
      return [at, at + 1, at + 2].some((i) => Math.abs(a.data[i] - b.data[i]) > 24);
    };
    const covered = shapes.map(({ left, top, width, isRound }) => {
      let count = 0;
      for (let y = Math.max(0, Math.floor(top)); y < top + width; y++) {
        for (let x = Math.max(0, Math.floor(left)); x < left + width; x++) {
          const away = Math.hypot(x + 0.5 - left - width / 2, y + 0.5 - top - width / 2);
          if ((!isRound || away <= width / 2) && differs(x, y)) count += 1;
        }
      }
      return count;
    });
    let all = 0;
    for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) if (differs(x, y)) all += 1;
    return { covered, all };
  };
  let numbers = 0;
  for (const size of ['390x844', '740x360', '1280x720']) {
    const { context, page } = await openFixture(size, { fixture: 'fingers:chords' });
    try {
      await page.addStyleTag({ content: '.ffn { visibility: hidden; } .nameless .fn { visibility: hidden; }' });
      for (const names of ['letters', 'solfege']) {
        for (const transpose of [0, 1]) {
          for (const step of [33, 100, 104]) {
            const shapes = await page.evaluate(showStep, { names, transpose, step });
            const pictures = [];
            for (const isNameless of [false, true]) {
              await page.evaluate((on) => document.querySelector('.part-keys').classList.toggle('nameless', on), isNameless);
              pictures.push((await page.screenshot()).toString('base64'));
            }
            const { covered, all } = await page.evaluate(compare, { pictures, shapes });
            const where = `${size} ${names} ${transpose} step ${step}`;
            assert.ok(all > 200, `${where}: ${all} pixels of names`);
            shapes.forEach(({ name }, i) => assert.equal(covered[i], 0, `${where}: pixels of "${name}" under its number`));
            numbers += shapes.length;
          }
        }
      }
    } finally {
      await context.close();
    }
  }
  assert.ok(numbers > 60, `${numbers} numbers`);
  t.diagnostic(`${numbers} numbers, no pixel of a name under any`);
});

// RUNS IN THE PAGE. Everything the keyboards show but for the numbers of the fingers and the shapes they stand in, for every
// fixture of both sets, with the switch on and off.
async function inspectSwitch() {
  const { fixtures: own } = await import('/tests/fixtures/models-keys.js');
  const { fixtures: ofFingers } = await import('/tests/fixtures/models-fingers.js');
  const fx = window.fixture;
  const root = document.querySelector('.part-keys');
  const problems = [];
  const seen = { fixtures: 0, paused: 0, numbers: 0 };
  const place = (el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return [left, top, width, height].map((value) => Math.round(value * 100) / 100).join(' ');
  };
  const plain = (cls) => cls.replace(/ num\b| f[1-5]\b/g, '');
  const snapshot = () => {
    const lines = [];
    for (const key of root.querySelectorAll('.k')) lines.push(`${key.dataset.midi}: ${plain(key.className)} at ${place(key)}`);
    for (const text of root.querySelectorAll('.oct')) lines.push(`${text.textContent} at ${place(text)}`);
    for (const flag of root.querySelectorAll('.fg:not(.off)')) {
      const label = flag.querySelector('.fb').getAttribute('aria-label').replace(/, finger \d/, '');
      const parts = ['.fb', '.fn', '.fq', '.fx', '.fw', '.ft'].map((selector) => place(flag.querySelector(selector)));
      const name = `"${flag.querySelector('.fn').textContent}" ${getComputedStyle(flag).fontSize}`;
      lines.push(`flag ${plain(flag.className)} "${label}" ${name} at ${parts.join(', ')}`);
    }
    for (const el of root.querySelectorAll('.kp, .kp-board, .kp-flags, .kp-band, .kp-loc, .kp-edge, .lamp.on')) {
      lines.push(`${el.className} at ${place(el)}`);
    }
    return lines.sort();
  };
  const all = [...Object.entries(own(fx.tools)).map(([name, one]) => [`keys:${name}`, one]),
    ...Object.entries(ofFingers(fx.tools)).map(([name, one]) => [`fingers:${name}`, one])];
  for (const [name, { model, heard }] of all) {
    const show = (fingers) => {
      fx.show({ ...model, settings: { ...model.settings, fingers } });
      const numbers = root.querySelectorAll('.num').length;
      return { numbers, lines: snapshot() };
    };
    fx.view.heard(heard || { level: -120, notes: [] });
    const off = show(false);
    const on = show(true);
    const again = show(false);
    seen.fixtures += 1;
    seen.numbers += on.numbers;
    if (model.practice.state === 'paused' && on.numbers) seen.paused += 1;
    if (off.numbers || again.numbers) problems.push(`${name}: ${off.numbers} and ${again.numbers} numbers with the switch off`);
    const isAsked = model.chart.fingered && root.querySelector('.k.on:not(.s-ok, .s-wrong, .s-ctx)');
    if (Boolean(isAsked) !== on.numbers > 0) problems.push(`${name}: ${on.numbers} numbers with the switch on`);
    for (const [what, other] of [['on', on], ['off again', again]]) {
      const different = off.lines.filter((line, i) => line !== other.lines[i]);
      if (different.length) problems.push(`${name}, ${what}: ${different.length} things differ, as ${different[0]}`);
    }
  }
  return { problems, seen };
}

test('the switch of the finger numbers changes the numbers and their shapes and nothing else, in a pause too', async (t) => {
  for (const size of ['390x844', '740x360', '1280x720']) {
    const { context, page, problems } = await openFixture(size, { fixture: 'fingers:off' });
    try {
      const { problems: found, seen } = await page.evaluate(inspectSwitch);
      assert.deepEqual(found, []);
      assert.ok(seen.fixtures >= 30 && seen.paused >= 1 && seen.numbers > 100, JSON.stringify(seen));
      assert.deepEqual(problems.script.filter(isOurs), []);
      t.diagnostic(`${size}: ${seen.fixtures} fixtures, ${seen.numbers} numbers`);
    } finally {
      await context.close();
    }
  }
});

// RUNS IN THE PAGE. The contrast of every number with its shape and of the shape with its key or its flag, for the Model on show
// in a theme: the least of each kind, and the corners of the shapes of each hand.
function inspectNumberColours(theme) {
  const fx = window.fixture;
  fx.show({ ...fx.model, theme, settings: { ...fx.model.settings, theme } });
  const light = (colour) => {
    const [r, g, b] = colour.match(/[\d.]+/g).slice(0, 3).map((value) => {
      const part = value / 255;
      return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  const least = {};
  const corners = { L: new Set(), R: new Set() };
  const note = (what, value) => {
    least[what] = Math.min(least[what] ?? Infinity, Math.round(value * 100) / 100);
  };
  for (const key of document.querySelectorAll('.part-keys .k.num')) {
    const kind = [...key.classList].find((cls) => cls.startsWith('s-'));
    const colour = key.classList.contains('b') ? 'black' : 'white';
    const shape = getComputedStyle(key, '::after');
    const { backgroundColor: fill } = getComputedStyle(key);
    note(`number ${kind} ${colour}`, ratio(shape.color, shape.backgroundColor));
    // A key to strike has the hand's ink and its shape is solid; a held one is hatched, and its shape has a line round it.
    if (kind === 's-strike') note(`shape ${kind} ${colour}`, ratio(shape.backgroundColor, fill));
    else note(`shape ${kind} ${colour}`, ratio(shape.borderTopColor, kind === 's-hold' ? shape.backgroundColor : fill));
    corners[key.classList.contains('hand-L') ? 'L' : 'R'].add(shape.borderTopLeftRadius);
  }
  for (const number of document.querySelectorAll('.part-keys .fg.num:not(.off) .ffn')) {
    const style = getComputedStyle(number);
    note('number on a flag', ratio(style.color, style.backgroundColor));
    note('shape on a flag', ratio(style.backgroundColor, style.borderTopColor));
    corners[number.closest('.hand-L') ? 'L' : 'R'].add(style.borderTopLeftRadius);
  }
  return { least, corners: { L: [...corners.L], R: [...corners.R] } };
}

test('a number stands out from its shape and the shape from its key, in both themes and in forced colours', async (t) => {
  const { context, page } = await openFixture('390x844', { fixture: 'fingers:chords' });
  try {
    const kindsSeen = new Set();
    for (const forcedColors of ['none', 'active']) {
      await page.emulateMedia({ forcedColors });
      for (const name of ['chords', 'unsure', 'held']) {
        await page.evaluate(async (own) => {
          const { fixtures } = await import('/tests/fixtures/models-fingers.js');
          window.fixture.show(fixtures(window.fixture.tools)[own].model);
        }, name);
        for (const theme of ['light', 'dark']) {
          const { least, corners } = await page.evaluate(inspectNumberColours, theme);
          const where = `${name} ${theme}, forced colours ${forcedColors}`;
          for (const [what, value] of Object.entries(least)) {
            assert.ok(value >= (what.startsWith('number') ? 4.5 : 3), `${where}: ${what} ${value} to 1`);
            kindsSeen.add(what.replace(/ (black|white)$/, ''));
          }
          if (corners.L.length) assert.deepEqual(corners.L, ['0px'], `${where}: the left hand has squares`);
          if (corners.R.length) assert.deepEqual(corners.R, ['50%'], `${where}: the right hand has discs`);
          const lowest = Object.entries(least).sort((a, b) => a[1] - b[1]).slice(0, 2);
          t.diagnostic(`${where}: ${lowest.map((pair) => pair.join(' ')).join('; ')}`);
        }
      }
    }
    assert.equal(kindsSeen.size, 10, [...kindsSeen].join());
  } finally {
    await context.close();
  }
});

// ------------------------------------------------------------------------------------------- the keys as an instrument

const keyActions = (page) => page.evaluate(() => window.fixture.actions.filter((action) => action.type === 'key'));
// Where a key of the keyboards is in the window, and whether it is drawn down.
const keyOnScreen = (page, midi) =>
  page.evaluate((number) => {
    const el = document.querySelector(`.part-keys .k[data-midi="${number}"]`);
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, down: el.classList.contains('down') };
  }, midi);

test('the screen keys: a mouse plays a key, harder towards its front edge, and the key comes up when the pointer leaves it', async () => {
  const { context, page, problems } = await openFixture('1024x768', { fixture: 'screen-keys' });
  try {
    assert.equal(await page.evaluate(() => document.querySelector('.part-keys').classList.contains('play')), true);
    // Middle C, near its front edge and at its left, where no black key lies over it.
    let key = await keyOnScreen(page, 60);
    await page.mouse.move(key.x + 5, key.y + key.h * 0.9);
    await page.mouse.down();
    let actions = await keyActions(page);
    assert.equal(actions.length, 1);
    assert.deepEqual({ ...actions[0], velocity: 0 }, { type: 'key', midi: 60, down: true, velocity: 0 });
    assert.ok(actions[0].velocity > 0.88 && actions[0].velocity <= 1, `struck at its front edge: ${actions[0].velocity}`);
    assert.equal((await keyOnScreen(page, 60)).down, true, 'the key is drawn down');
    await page.mouse.up();
    actions = await keyActions(page);
    assert.deepEqual(actions[1], { type: 'key', midi: 60, down: false, velocity: 0 });
    assert.equal((await keyOnScreen(page, 60)).down, false);

    // A black key, near its top: softly.
    key = await keyOnScreen(page, 61);
    await page.mouse.move(key.x + key.w / 2, key.y + key.h * 0.1);
    await page.mouse.down();
    await page.mouse.up();
    actions = await keyActions(page);
    assert.deepEqual(actions.slice(2).map((action) => `${action.midi} ${action.down}`), ['61 true', '61 false']);
    assert.ok(actions[2].velocity >= 0.4 && actions[2].velocity < 0.55, `struck near its top: ${actions[2].velocity}`);

    // The pointer slides off the key while it is down: the key comes up there and then, once.
    key = await keyOnScreen(page, 62);
    await page.mouse.move(key.x + key.w / 2, key.y + key.h * 0.8);
    await page.mouse.down();
    await page.mouse.move(key.x + key.w / 2 + 4, key.y + key.h * 0.8);
    assert.equal((await keyActions(page)).length, 5, 'a small movement on the key changes nothing');
    await page.mouse.move(key.x + key.w * 4, key.y + key.h * 0.8, { steps: 4 });
    actions = await keyActions(page);
    assert.deepEqual(actions.slice(4).map((action) => `${action.midi} ${action.down}`), ['62 true', '62 false']);
    assert.equal((await keyOnScreen(page, 62)).down, false);
    await page.mouse.up();
    assert.equal((await keyActions(page)).length, 6, 'letting go afterwards says nothing more');

    // Another button of the mouse plays nothing.
    await page.mouse.move(key.x + key.w / 2, key.y + key.h * 0.8);
    await page.mouse.down({ button: 'right' });
    await page.mouse.up({ button: 'right' });
    assert.equal((await keyActions(page)).length, 6);
    assert.deepEqual(problems.script.filter(isOurs), []);
    assert.deepEqual(problems.network, []);
  } finally {
    await context.close();
  }
});

test('the screen keys: several fingers at once, each with its own key', async () => {
  const { context, page, problems } = await openFixture('1024x768', { fixture: 'screen-keys', touch: true });
  try {
    const client = await context.newCDPSession(page);
    // A touch start or move lists every finger that is on the glass; a touch end lists the fingers that lift
    // (none: all of them).
    const touch = (type, points) => {
      const touchPoints = points.map(([x, y, id]) => ({ x: Math.round(x), y: Math.round(y), id }));
      return client.send('Input.dispatchTouchEvent', { type, touchPoints });
    };
    const said = async () => (await keyActions(page)).map((action) => `${action.midi} ${action.down ? 'down' : 'up'}`);
    // Over the keys that are asked for: one of those takes a finger that lands beside it.
    const c = await keyOnScreen(page, 72);
    const e = await keyOnScreen(page, 76);
    const g = await keyOnScreen(page, 79);
    const front = (key, dx = 0) => [key.x + key.w / 2 + dx, key.y + key.h * 0.85];

    // A chord, one finger after the other, lifted in another order.
    await touch('touchStart', [[...front(c), 1]]);
    await touch('touchStart', [[...front(c), 1], [...front(e), 2]]);
    await touch('touchStart', [[...front(c), 1], [...front(e), 2], [...front(g), 3]]);
    assert.deepEqual(await said(), ['72 down', '76 down', '79 down']);
    assert.deepEqual(
      [(await keyOnScreen(page, 72)).down, (await keyOnScreen(page, 76)).down, (await keyOnScreen(page, 79)).down],
      [true, true, true],
    );
    await touch('touchEnd', [[...front(e), 2]]);
    assert.deepEqual((await said()).slice(3), ['76 up']);
    assert.deepEqual([(await keyOnScreen(page, 72)).down, (await keyOnScreen(page, 76)).down], [true, false]);
    await touch('touchEnd', []);
    assert.deepEqual((await said()).slice(4).sort(), ['72 up', '79 up']);

    // Two fingers on one key: it goes down once and comes up when the last finger lifts.
    await touch('touchStart', [[...front(c, -3), 1]]);
    await touch('touchStart', [[...front(c, -3), 1], [...front(c, 3), 2]]);
    assert.deepEqual((await said()).slice(6), ['72 down']);
    await touch('touchEnd', [[...front(c, 3), 2]]);
    assert.deepEqual((await said()).slice(6), ['72 down'], 'one finger is still on it');
    assert.equal((await keyOnScreen(page, 72)).down, true);
    await touch('touchEnd', []);
    assert.deepEqual((await said()).slice(6), ['72 down', '72 up']);

    // A finger that slides away lets its key go; the finger beside it keeps its own.
    await touch('touchStart', [[...front(c), 1], [...front(g), 2]]);
    await touch('touchMove', [[c.x + c.w * 3.5, c.y + c.h * 0.85, 1], [...front(g), 2]]);
    assert.deepEqual((await said()).slice(8), ['72 down', '79 down', '72 up']);
    assert.equal((await keyOnScreen(page, 79)).down, true);
    await touch('touchEnd', []);
    assert.deepEqual((await said()).slice(8), ['72 down', '79 down', '72 up', '79 up']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.part-keys .k.down').length), 0);
    assert.deepEqual(problems.script.filter(isOurs), []);
  } finally {
    await context.close();
  }
});

test('the screen keys on a phone: a finger strikes the key that is asked for when it lands beside it', async () => {
  const { context, page, problems } = await openFixture('390x844', { fixture: 'screen-keys', touch: true });
  try {
    const client = await context.newCDPSession(page);
    const touch = (type, ...points) =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const said = () => page.evaluate(() =>
      window.fixture.actions.splice(0).filter(({ type }) => type === 'key').map(({ midi, down }) => `${midi} ${down ? 'down' : 'up'}`));
    // The keys are drawn 18 px wide here, and one black key is asked for: the D flat over middle C's octave.
    const show = (more = {}, practice = {}) => page.evaluate(([settings, given]) => {
      const { tools, show: showModel } = window.fixture;
      const model = tools.model({
        settings: { input: 'keys', ...settings }, input: tools.input('keys', 'listening'),
        practice: tools.practice(tools.chart('both'), { step: 4, ...given }),
      });
      showModel(model);
      return model.chart.steps[4].notes.map((note) => note.midi);
    }, [more, practice]);
    const [asked] = await show();
    assert.equal(asked, 73);
    const key = await keyOnScreen(page, asked);
    const under = (x, y) => page.evaluate((point) => Number(document.elementFromPoint(...point).closest('.k').dataset.midi), [x, y]);
    const middle = key.y + key.h / 2;
    const beside = [key.x - 9, middle];
    const other = await under(...beside);
    const second = [beside[0] - 1, middle];
    const nearby = await under(...second);
    assert.ok(key.w < 12 && other !== asked, `key ${asked} is ${key.w} px wide, and key ${other} lies beside it`);
    await page.evaluate(() => {
      // What reading a place costs is that the browser lays the page out for it.
      window.reads = 0;
      const { getBoundingClientRect } = Element.prototype;
      Element.prototype.getBoundingClientRect = function rect() {
        window.reads += 1;
        return getBoundingClientRect.call(this);
      };
      for (const name of ['offsetX', 'offsetY']) {
        const { get } = Object.getOwnPropertyDescriptor(MouseEvent.prototype, name);
        Object.defineProperty(MouseEvent.prototype, name, { get() {
          window.reads += 1;
          return get.call(this);
        } });
      }
    });

    // Beside the key: the key that is asked for sounds, and is drawn down. A second finger beside it cannot mean it too.
    await touch('touchStart', beside);
    assert.deepEqual(await said(), [`${asked} down`]);
    await touch('touchStart', beside, second);
    assert.deepEqual(await said(), [`${nearby} down`]);
    const down = await page.evaluate(() => [...document.querySelectorAll('.part-keys .k.down')].map((el) => Number(el.dataset.midi)));
    assert.ok(down.includes(asked) && down.includes(nearby) && down.length <= 4, `drawn down, on the keyboards of both hands: ${down}`);
    await touch('touchStart', beside, second, [40, middle]);
    const reads = await page.evaluate(() => window.reads);
    assert.ok(reads <= 1, `the place of the keyboards was read ${reads} times for a chord of three fingers`);
    await touch('touchEnd');
    await said();
    // In front of it, on the white keys.
    await touch('touchStart', [key.x + key.w / 2, key.y + key.h + 8]);
    await touch('touchEnd');
    assert.deepEqual(await said(), [`${asked} down`, `${asked} up`]);
    // Farther off a finger means the key it is on.
    const away = [key.x - 16, middle];
    await touch('touchStart', away);
    await touch('touchEnd');
    assert.deepEqual(await said(), [`${await under(...away)} down`, `${await under(...away)} up`]);
    // A mouse points exactly.
    await page.mouse.move(...beside);
    await page.mouse.down();
    await page.mouse.up();
    assert.deepEqual(await said(), [`${other} down`, `${other} up`]);

    // In Play along the same, from the count-in on. Not once the key is in, nor while play is paused, nor in Listen.
    const building = { kind: 'building', have: [asked], missing: [] };
    const elsewhere = [
      [{ mode: 'along' }, {}, asked], [{ mode: 'along' }, { state: 'countin' }, asked],
      [{}, { verdict: building }, other], [{ mode: 'along' }, { verdict: building }, other],
      [{}, { state: 'paused' }, other], [{ mode: 'along' }, { state: 'paused' }, other], [{ mode: 'listen' }, {}, other],
    ];
    for (const [settings, practice, struck] of elsewhere) {
      await show(settings, practice);
      await touch('touchStart', beside);
      await touch('touchEnd');
      assert.deepEqual(await said(), [`${struck} down`, `${struck} up`], JSON.stringify([settings, practice]));
    }

    // The view has moved in the window since the last finger: where it lies is read again.
    await page.evaluate(() => {
      document.getElementById('view').style.transform = 'translate(0, -40px)';
    });
    const middleC = await keyOnScreen(page, 60);
    await page.mouse.move(middleC.x + 3, middleC.y + middleC.h * 0.95);
    await page.mouse.down();
    const [{ velocity }] = await page.evaluate(() => window.fixture.actions.filter(({ type }) => type === 'key'));
    await page.mouse.up();
    assert.ok(velocity > 0.9, `struck at its front edge: ${velocity}`);
    assert.deepEqual(problems.script.filter(isOurs), []);
  } finally {
    await context.close();
  }
});

test('with the microphone as input the keyboards are a picture: touching a key sends nothing', async () => {
  const { context, page } = await openFixture('1024x768', { fixture: 'follow-chord' });
  try {
    assert.equal(await page.evaluate(() => document.querySelector('.part-keys').classList.contains('play')), false);
    const key = await page.evaluate(() => {
      const r = document.querySelector('.part-keys .k[data-midi="60"]').getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    await page.mouse.move(key.x + 5, key.y + key.h * 0.9);
    await page.mouse.down();
    await page.mouse.up();
    assert.deepEqual(await page.evaluate(() => window.fixture.actions), []);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.part-keys .k.down').length), 0);
  } finally {
    await context.close();
  }
});

// RUNS IN THE PAGE. A keyboard part of its own with the screen keys as input, played with pointers the page
// makes up (which cannot be captured: the part then goes by the pointer leaving the key), through everything
// that can happen to a key that is down.
async function inspectInstrument({ width, height }) {
  const part = await import('/view-keys.js');
  const { layoutFor, layoutProperties } = await import('/view-layout.js');
  const { buildDisplay, chartFacts, letterKeys, letterStarts } = await import('/view-data.js');
  const fx = window.fixture;
  const chart = fx.tools.chart('both');
  const facts = { ...chartFacts(chart), screenKeys: true };
  const layout = layoutFor(width, height, facts);
  const display = buildDisplay(chart, layout);
  const stage = document.createElement('div');
  stage.className = 'view';
  stage.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;z-index:99`;
  for (const [name, value] of Object.entries(layoutProperties(layout))) stage.style.setProperty(name, value);
  const root = document.createElement('div');
  root.className = 'part part-keys';
  for (const [name, value] of [['--x', layout.hands.x], ['--y', layout.hands.y], ['--w', layout.hands.w], ['--h', layout.hands.h]]) {
    root.style.setProperty(name, `${value}px`);
  }
  stage.append(root);
  document.body.append(stage);
  const actions = [];
  const onAction = ({ type, midi, down: isDown, velocity }) => actions.push(`${type} ${midi} ${isDown ? 'down' : 'up'} ${velocity}`);
  const keys = part.createKeys(root, { onAction });
  const playing = fx.tools.model({
    settings: { input: 'keys' }, input: fx.tools.input('keys', 'listening'), practice: fx.tools.practice(chart, { step: 10 }),
  });
  const listening = { ...playing, input: fx.tools.input('mic', 'listening'), settings: { ...playing.settings, input: 'mic' } };
  const starts = letterStarts(chart, playing.practice.section);
  const letters = letterKeys(0, starts);
  const state = (model, more = {}) => ({ model, layout, display, letters, ...more });
  const keyEl = (midi) => root.querySelector(`.k[data-midi="${midi}"]`);
  const pointer = (type, midi, id, dy = 0.5) => {
    const el = keyEl(midi);
    const r = el.getBoundingClientRect();
    const place = { clientX: r.left + 3, clientY: r.top + r.height * dy };
    return el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', bubbles: true, cancelable: true, ...place }));
  };
  const down = () => [...root.querySelectorAll('.k.down')].map((el) => Number(el.dataset.midi)).sort((a, b) => a - b);
  const out = {};

  keys.update(state(playing));
  out.letters = [...root.querySelectorAll('.kt.let')].length;
  out.letterOfMiddleC = keyEl(60).querySelector('.kt.let') ? keyEl(60).querySelector('.kt.let').textContent : null;
  out.wanted = letters.byMidi.get(60);

  // Two keys down, one cancelled by the system, one left by its pointer.
  out.prevented = !pointer('pointerdown', 60, 11, 0.5);
  pointer('pointerdown', 64, 12, 1);
  out.twoDown = down();
  pointer('pointercancel', 60, 11);
  pointer('pointerout', 64, 12);
  out.afterBoth = [...actions];
  out.noneDown = down();
  // A pointer that is not on a key, and one that lifts without having gone down: nothing.
  root.querySelector('.kp-flags').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 20, bubbles: true }));
  pointer('pointerup', 67, 21);
  out.stillTwoPairs = actions.length;

  // The input changes while a key is down: the keys fall silent, and the finger that lifts says nothing.
  actions.length = 0;
  pointer('pointerdown', 67, 13);
  keys.update(state(listening, { letters: null }));
  pointer('pointerup', 67, 13);
  pointer('pointerdown', 67, 14);
  out.afterMic = [...actions];
  out.downAfterMic = down();
  out.playClass = root.classList.contains('play');
  out.lettersAfterMic = root.querySelectorAll('.kt.let').length;

  // What is heard shows as keys that are down, with the screen keys only; and as lamps always.
  keys.update(state(playing));
  keys.heard({ level: -20, notes: [{ midi: 60, strength: 1 }, { midi: 64, strength: 0.1 }] });
  out.heardDown = down();
  const lampHeights = [60, 64].map((midi) => root.querySelector(`.lamp[data-lamp="${midi}"]`).getBoundingClientRect().height);
  out.strongerIsTaller = lampHeights[0] > lampHeights[1] && lampHeights[1] >= 3 - 0.01;
  keys.heard({ level: -90, notes: [] });
  out.heardGone = down().length + root.querySelectorAll('.lamp.on').length;
  keys.heard(null);
  keys.heard({ level: -20, notes: [{ midi: NaN, strength: 1 }, null] });
  out.nonsenseHeard = root.querySelectorAll('.lamp.on, .lamp-edge.on').length;

  // The rows of letters are moved by an octave: the letters change, the keys stay the keys they were.
  const before = keyEl(60);
  const shifted = letterKeys(1, starts);
  keys.update(state(playing, { letters: shifted }));
  out.sameKeyAfterShift = keyEl(60) === before;
  out.shiftedLetter = keyEl(60).querySelector('.kt.let') ? keyEl(60).querySelector('.kt.let').textContent : null;
  out.shiftedWanted = shifted.byMidi.get(60) || null;
  keys.update(state(playing, { letters: null }));
  out.withoutLetters = root.querySelectorAll('.kt.let').length;
  keys.update(state(playing, { letters: shifted }));

  // The keyboards are built again (another Layout) while a finger is on a key: the key comes up, after the update.
  actions.length = 0;
  pointer('pointerdown', 60, 15);
  const again = layoutFor(width, height, facts);
  keys.update({ model: playing, layout: again, display: buildDisplay(chart, again), letters: shifted });
  out.duringRebuild = [...actions];
  await Promise.resolve();
  out.afterRebuild = [...actions];
  out.rebuilt = keyEl(60) !== before;

  // The part is taken away while a key is down: the key comes up, and nothing is listened to any more.
  actions.length = 0;
  pointer('pointerdown', 62, 16);
  const orphan = keyEl(62);
  keys.destroy();
  out.afterDestroy = [...actions];
  out.emptied = root.children.length === 0;
  root.append(orphan);
  orphan.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 17, bubbles: true }));
  out.afterAll = actions.length;
  stage.remove();
  return out;
}

test('the screen keys: a key that is down comes up whatever happens to it, and only once', async () => {
  const { context, page, problems } = await openFixture('1024x768');
  try {
    const out = await page.evaluate(inspectInstrument, { width: 1024, height: 768 });
    assert.ok(out.letters > 20, `${out.letters} keys carry the letter that plays them`);
    assert.equal(out.letterOfMiddleC, out.wanted);
    assert.equal(out.prevented, true, 'a touch on a key selects and scrolls nothing');
    assert.deepEqual(out.twoDown, [60, 64]);
    assert.deepEqual(out.afterBoth, ['key 60 down 0.7', 'key 64 down 1', 'key 60 up 0', 'key 64 up 0']);
    assert.deepEqual(out.noneDown, []);
    assert.equal(out.stillTwoPairs, 4);
    assert.deepEqual(out.afterMic, ['key 67 down 0.7'], 'with another input the keys say nothing, not even that a finger lifted');
    assert.deepEqual(out.downAfterMic, []);
    assert.equal(out.playClass, false);
    assert.equal(out.lettersAfterMic, 0);
    assert.deepEqual(out.heardDown, [60, 64]);
    assert.equal(out.strongerIsTaller, true, 'a lamp is as tall as the key is strong, and never under 3 px');
    assert.equal(out.heardGone, 0);
    assert.equal(out.nonsenseHeard, 0);
    assert.equal(out.sameKeyAfterShift, true);
    assert.equal(out.shiftedLetter, out.shiftedWanted);
    assert.notEqual(out.shiftedLetter, out.letterOfMiddleC);
    assert.equal(out.withoutLetters, 0, 'nothing is written on the keys until somebody plays on the letter rows');
    assert.deepEqual(out.duringRebuild, ['key 60 down 0.7'], 'no action is sent from inside an update');
    assert.deepEqual(out.afterRebuild, ['key 60 down 0.7', 'key 60 up 0']);
    assert.equal(out.rebuilt, true);
    assert.deepEqual(out.afterDestroy, ['key 62 down 0.7', 'key 62 up 0']);
    assert.equal(out.emptied, true);
    assert.equal(out.afterAll, 2);
    assert.deepEqual(problems.script.filter(isOurs), []);
  } finally {
    await context.close();
  }
});

test('in a replay the keyboards show what was played: keys light, screen keys go down, and a touch does nothing', async () => {
  const shownNow = (page) =>
    page.evaluate(() => {
      const root = document.querySelector('.part-keys');
      const keysOf = (selector, name) =>
        [...root.querySelectorAll(selector)].map((el) => Number(el.dataset[name])).sort((a, b) => a - b);
      const actions = window.fixture.actions.length;
      return { play: root.classList.contains('play'), down: keysOf('.k.down', 'midi'), lit: keysOf('.lamp.on', 'lamp'), actions };
    });
  const heard = [56, 60, 75];
  for (const [fixture, down] of [['fingers:replay', []], ['fingers:replay-keys', heard]]) {
    const { context, page, problems } = await openFixture('1024x768', { fixture });
    try {
      const asPlayed = { play: false, down, lit: heard, actions: 0 };
      assert.deepEqual(await shownNow(page), asPlayed, fixture);
      // On a key that was not struck then, and on one that is asked for.
      for (const midi of [64, 78]) {
        const key = await keyOnScreen(page, midi);
        await page.mouse.move(key.x + 5, key.y + key.h * 0.9);
        await page.mouse.down();
        assert.deepEqual(await shownNow(page), asPlayed, `${fixture}: key ${midi} is touched`);
        await page.mouse.up();
      }
      assert.deepEqual(await shownNow(page), asPlayed, fixture);
      await page.evaluate(() => window.fixture.view.heard({ level: -90, notes: [] }));
      assert.deepEqual(await shownNow(page), { ...asPlayed, down: [], lit: [] }, `${fixture}: the keys come up as they did`);
      assert.deepEqual(problems.script.filter(isOurs), []);
    } finally {
      await context.close();
    }
  }
});

test('the screen keys: beside a black key whose mark is wider than it is, the white key is struck', async () => {
  const { context, page } = await openFixture('390x844', { fixture: 'fingers:keys' });
  try {
    const { wide, wrong } = await page.evaluate(() => {
      const found = { wide: 0, wrong: [] };
      for (const key of document.querySelectorAll('.part-keys .k.b.num')) {
        const { left, right, bottom } = key.getBoundingClientRect();
        const mark = getComputedStyle(key, '::after');
        const over = (parseFloat(mark.width) - (right - left)) / 2;
        if (over < 1.5) continue;
        found.wide += 1;
        for (const x of [left - 1, right + 1]) {
          const struck = document.elementFromPoint(x, bottom - parseFloat(mark.height) / 2 - 2).closest('.k');
          if (!struck || struck === key) found.wrong.push(`beside key ${key.dataset.midi}: ${struck && struck.dataset.midi}`);
        }
      }
      return found;
    });
    assert.ok(wide >= 4, `${wide} marks are wider than their keys`);
    assert.deepEqual(wrong, []);
  } finally {
    await context.close();
  }
});

test('the screen keys: when a replay opens, the keys that are down come up once, and not from inside the update', async () => {
  const { context, page, problems } = await openFixture('1024x768', { fixture: 'screen-keys', touch: true });
  try {
    const client = await context.newCDPSession(page);
    const touchPoints = [];
    for (const midi of [72, 76]) {
      const key = await keyOnScreen(page, midi);
      touchPoints.push({ x: Math.round(key.x + key.w / 2), y: Math.round(key.y + key.h * 0.85), id: midi });
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [...touchPoints] });
    }
    const down = [72, 76].map((midi) => ({ type: 'key', midi, down: true }));
    const up = [72, 76].map((midi) => ({ type: 'key', midi, down: false, velocity: 0 }));
    const plain = (actions) => actions.map(({ velocity, ...action }) => (action.down ? action : { ...action, velocity }));
    assert.deepEqual(plain(await keyActions(page)), down);
    const during = await page.evaluate(async () => {
      const { fixtures } = await import('/tests/fixtures/models-fingers.js');
      const { model } = fixtures(window.fixture.tools)['replay-keys'];
      window.fixture.show(model);
      return window.fixture.actions.length;
    });
    assert.equal(during, 2, 'no action is sent from inside an update');
    assert.deepEqual(plain(await keyActions(page)), [...down, ...up]);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.part-keys .k.down').length), 0);
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.equal((await keyActions(page)).length, 4, 'the fingers that lift say nothing more');
    assert.deepEqual(problems.script.filter(isOurs), []);
  } finally {
    await context.close();
  }
});

// ------------------------------------------------------------------------------------------- cheap steps, and the slide

// RUNS IN THE PAGE. The cost of a step: update() and the style and layout it leaves to be done, step by step
// over the song, `rounds` times. The least of the rounds is what a step costs when nothing else has the
// processor.
async function measureSteps({ width, height, steps, rounds }) {
  const part = await import('/view-keys.js');
  const { layoutFor, layoutProperties } = await import('/view-layout.js');
  const { buildDisplay, chartFacts } = await import('/view-data.js');
  const fx = window.fixture;
  const chart = fx.tools.chart('both');
  const layout = layoutFor(width, height, { ...chartFacts(chart), screenKeys: false });
  const display = buildDisplay(chart, layout);
  const stage = document.createElement('div');
  stage.className = 'view';
  stage.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;z-index:99`;
  for (const [name, value] of Object.entries(layoutProperties(layout))) stage.style.setProperty(name, value);
  const root = document.createElement('div');
  root.className = 'part part-keys';
  for (const [name, value] of [['--x', layout.hands.x], ['--y', layout.hands.y], ['--w', layout.hands.w], ['--h', layout.hands.h]]) {
    root.style.setProperty(name, `${value}px`);
  }
  stage.append(root);
  document.body.append(stage);
  const keys = part.createKeys(root, { onAction() {} });
  const base = fx.tools.model({ practice: fx.tools.practice(chart, { step: 0 }) });
  const count = Math.min(steps, display.steps.length);
  const waiting = { kind: 'waiting', have: [], missing: [], wrong: [] }; // a new one for every step, as the app makes them
  const states = Array.from({ length: count }, (_, step) => ({
    model: { ...base, practice: { ...base.practice, step, range: { from: 0, to: display.steps.length - 1 }, verdict: { ...waiting } } },
    layout, display, letters: null,
  }));
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const least = new Array(count).fill(Infinity);
  const script = new Array(count).fill(Infinity);
  for (let round = 0; round < rounds; round++) {
    keys.update(states[0]);
    void root.offsetHeight;
    for (let step = 1; step < count; step++) {
      const t0 = performance.now();
      keys.update(states[step]);
      const t1 = performance.now();
      void root.offsetHeight; // the style and the layout of what the step changed
      const t2 = performance.now();
      least[step] = Math.min(least[step], t2 - t0);
      script[step] = Math.min(script[step], t1 - t0);
      if (step % 40 === 0) await frame();
    }
  }
  keys.destroy();
  stage.remove();
  return { all: least.slice(1), script: script.slice(1) };
}

// What a step leaves the browser to do, counted from its own trace and not timed: how many elements it styles anew. How busy the
// machine is makes no difference to it; null where the browser does not write it down.
async function countStyled(page, steps) {
  await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
  let trace;
  try {
    await page.evaluate(measureSteps, { width: 390, height: 844, steps, rounds: 1 });
  } finally {
    trace = await browser.stopTracing();
  }
  const counts = JSON.parse(trace.toString()).traceEvents
    .filter((event) => event.name === 'UpdateLayoutTree' && event.args && event.args.elementCount > 0)
    .map((event) => event.args.elementCount)
    .sort((x, y) => x - y);
  if (counts.length < steps * 0.9) return null;
  return { median: counts[counts.length >> 1], p95: counts[Math.floor(0.95 * counts.length)], most: counts[counts.length - 1] };
}

const MOST_ROUNDS = 20; // over the song for the cost of a step, four at a time

// (With the numbers of the fingers, which are on at first, a step costs about a quarter more than without: 4.6 ms for 3.6.)
const CHEAP = 6; // ms at a quarter of the speed, of the 16 a frame has

test(`a step is cheap: under ${CHEAP} ms at a quarter of the speed, on the layout of a phone`, async (t) => {
  const { context, page } = await openFixture('390x844');
  try {
    const client = await context.newCDPSession(page);
    const statsOf = (list) => {
      const sorted = [...list].sort((x, y) => x - y);
      const at = (share) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] * 100) / 100;
      return { median: at(0.5), p95: at(0.95), worst: at(1), cheap: sorted.filter((ms) => ms < CHEAP).length / sorted.length };
    };
    const isCheap = ({ median, cheap }) => median < CHEAP && cheap >= 0.6;
    const measure = () => page.evaluate(measureSteps, { width: 390, height: 844, steps: 400, rounds: 4 });
    const leastOf = (one, other) => one.map((ms, step) => Math.min(ms, other[step]));
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    let times = await measure();
    let rounds = 4;
    const load = os.loadavg()[0];
    // What holds a step up on a machine that others share is not the step, and it only ever adds to its time. So where the first
    // rounds do not show a cheap step more are measured, and of every step the least of them all is taken: a step that is dear
    // stays dear however often it is measured. (Twelve rounds showed a middle step of 1.1 and 2.5 ms where four showed 3.3 to 5.4.)
    while (load <= os.availableParallelism() && rounds < MOST_ROUNDS && !isCheap(statsOf(times.all))) {
      const more = await measure();
      times = { all: leastOf(times.all, more.all), script: leastOf(times.script, more.script) };
      rounds += 4;
    }
    await client.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    const cost = statsOf(times.all);
    const own = statsOf(times.script);
    t.diagnostic(
      `at 4x slow-down, 390x844, ${times.all.length} steps, the least of ${rounds} rounds, load ${load.toFixed(1)}: `
        + `update and the layout after it: median ${cost.median} ms, 95th percentile ${cost.p95} ms, worst ${cost.worst} ms, `
        + `${Math.round(cost.cheap * 100)}% of the steps under ${CHEAP} ms; update alone: median ${own.median} ms, 95th percentile ${own.p95} ms`,
    );
    const styled = await countStyled(page, 200);
    t.diagnostic(`elements styled anew for a step: ${styled ? JSON.stringify(styled) : 'the browser does not say how many'}`);
    // Only what changes is styled anew: a fifth of the part, a third where a window moves.
    if (styled) assert.ok(styled.median < 105 && styled.p95 < 165, `a step has the browser style ${JSON.stringify(styled)} elements anew`);
    // The slow-down is made by a second thread that has to be run as often as this one, and on a machine with more to do than it has
    // processors nothing takes the time it needs: there the times are only told.
    if (load > os.availableParallelism()) return;
    assert.ok(cost.median < CHEAP, `a step costs ${cost.median} ms (median)`);
    // The more rounds the least is taken of, the fewer steps are over that (none of 499 with eight rounds, when this was written).
    // So what is tested here, in the rounds there is time for, is the middle step and the greater part of the steps; the figures
    // above say how the rest fared this time.
    assert.ok(cost.cheap >= 0.6, `only ${Math.round(cost.cheap * 100)}% of the steps cost under ${CHEAP} ms`);
  } finally {
    await context.close();
  }
});

// RUNS IN THE PAGE. A keyboard part of its own at a size where a window moves, taken across that move.
async function inspectSlide({ width, height }) {
  const part = await import('/view-keys.js');
  const { layoutFor, layoutProperties } = await import('/view-layout.js');
  const { buildDisplay, chartFacts } = await import('/view-data.js');
  const fx = window.fixture;
  const chart = fx.tools.chart('both');
  const layout = layoutFor(width, height, { ...chartFacts(chart), screenKeys: false });
  const display = buildDisplay(chart, layout);
  const index = display.windows.findIndex((plan) => plan.list.length > 1);
  if (index < 0) return { moves: false };
  const plan = display.windows[index];
  const at = Array.from(plan.at).findIndex((value, step) => step > 0 && value !== plan.at[step - 1]);
  const stage = document.createElement('div');
  stage.className = 'view';
  stage.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;z-index:99`;
  for (const [name, value] of Object.entries(layoutProperties(layout))) stage.style.setProperty(name, value);
  const root = document.createElement('div');
  root.className = 'part part-keys';
  for (const [name, value] of [['--x', layout.hands.x], ['--y', layout.hands.y], ['--w', layout.hands.w], ['--h', layout.hands.h]]) {
    root.style.setProperty(name, `${value}px`);
  }
  stage.append(root);
  document.body.append(stage);
  const keys = part.createKeys(root, { onAction() {} });
  const base = fx.tools.model({ practice: fx.tools.practice(chart, { step: 0 }) });
  const waiting = { kind: 'waiting', have: [], missing: [], wrong: [] }; // a new one for every step, as the app makes them
  const stateAt = (step) => ({
    model: { ...base, practice: { ...base.practice, step, range: { from: 0, to: display.steps.length - 1 }, verdict: { ...waiting } } },
    layout, display, letters: null,
  });
  const x = (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).e;
  keys.update(stateAt(at - 1));
  const slide = root.querySelectorAll(':scope > .kp')[index].querySelector('.kp-slide');
  const built = [...root.querySelectorAll('.k')];
  const from = Math.min(...plan.list.map((window) => window.low));
  const want = (step) => 0 - Math.round((plan.list[plan.at[step]].low - from) * layout.panels[index].keyW);
  void root.offsetHeight;
  const before = x(slide);
  keys.update(stateAt(at));
  const just = x(slide);
  const style = getComputedStyle(slide);
  const out = {
    moves: true, step: at, before, wantBefore: want(at - 1), just, wantAfter: want(at),
    duration: style.transitionDuration, property: style.transitionProperty,
    sameKeys: [...root.querySelectorAll('.k')].every((key, i) => key === built[i]),
  };
  await new Promise((resolve) => setTimeout(resolve, 650));
  out.settled = x(slide);
  keys.destroy();
  stage.remove();
  return out;
}

test('a window moves as a slide of the same keys, and at once when motion is not wanted', async () => {
  const { context, page } = await openFixture('360x640', { motion: 'no-preference' });
  try {
    const slid = await page.evaluate(inspectSlide, { width: 360, height: 640 });
    assert.equal(slid.moves, true, 'at 360x640 a window moves in the course of the song');
    assert.equal(slid.before, slid.wantBefore);
    assert.notEqual(slid.wantAfter, slid.wantBefore);
    assert.equal(slid.duration, '0.32s');
    assert.equal(slid.property, 'transform');
    assert.ok(
      Math.abs(slid.just - slid.wantAfter) > 1,
      `right after the step the picture is on its way (${slid.just}, going to ${slid.wantAfter})`,
    );
    assert.equal(slid.settled, slid.wantAfter);
    assert.equal(slid.sameKeys, true, 'the keys are moved, not built again');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const still = await page.evaluate(inspectSlide, { width: 360, height: 640 });
    assert.equal(still.duration, '0s');
    assert.equal(still.just, still.wantAfter, 'with reduced motion the picture is there at once');
    assert.equal(still.settled, still.wantAfter);
  } finally {
    await context.close();
  }
});

test('in a sandboxed frame without an origin, where storage throws, the keyboards draw and play', async () => {
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(`script error: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console error: ${message.text()}`);
    });
    const src = `${server.url}/tests/views.html?fixture=screen-keys&theme=light`;
    const frameStyle = 'border:0;width:1024px;height:768px';
    await page.setContent(`<body style="margin:0"><iframe sandbox="allow-scripts" src="${src}" style="${frameStyle}"></iframe></body>`);
    const frame = page.frames().find((one) => one !== page.mainFrame());
    await frame.waitForFunction(() => Boolean(document.documentElement.dataset.ready), null, { timeout: 30000 });
    const facts = await frame.evaluate(() => {
      let storage = 'works';
      try {
        window.localStorage.getItem('x');
      } catch (error) {
        storage = error.name;
      }
      const key = document.querySelector('.part-keys .k[data-midi="60"]').getBoundingClientRect();
      return {
        storage, origin: window.origin, error: window.fixture.error, x: key.left + 5, y: key.top + key.height * 0.9,
        keys: document.querySelectorAll('.part-keys .k').length, flags: document.querySelectorAll('.part-keys .fg:not(.off)').length,
        play: document.querySelector('.part-keys').classList.contains('play'),
      };
    });
    assert.deepEqual([facts.storage, facts.origin, facts.error], ['SecurityError', 'null', null], 'the frame is the kind that is meant');
    assert.ok(facts.keys > 30 && facts.flags > 0 && facts.play, `${facts.keys} keys and ${facts.flags} flags are drawn`);
    const said = () =>
      frame.evaluate(() => window.fixture.actions.filter(({ type }) => type === 'key').map(({ midi, down }) => `${midi} ${down}`));
    await page.mouse.move(facts.x, facts.y);
    await page.mouse.down();
    assert.deepEqual(await said(), ['60 true']);
    assert.equal(await frame.evaluate(() => document.querySelectorAll('.part-keys .k.down').length), 1);
    await page.mouse.up();
    assert.deepEqual(await said(), ['60 true', '60 false']);
    assert.deepEqual(errors.filter(isOurs), []);
  } finally {
    await context.close();
  }
});
