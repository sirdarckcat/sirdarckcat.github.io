// The keyboards and the name flags (view-keys.js).
//
// What is pure is tested here in Node: the arithmetic of the flags, what a keyboard marks, and both over every
// step of the real chart, for each choice of hands, at the sizes of ui-build.md section 5 and a few more. The
// part itself is then looked at in a real browser (Chromium, through Playwright): every fixture of the practice
// screen at those sizes in both themes, every step of the chart in a keyboard of its own, the keys as an
// instrument (mouse, several fingers, a frame without an origin), what a step costs, and how a window slides.
// Run with: node --test piano/tests/view-keys.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDisplay, chartFacts, keyBox, PIANO, whiteIndex } from '../view-data.js';
import { CAP_HEIGHT, NAME_HEIGHT, nameWidth } from '../view-glyphs.js';
import {
  createKeys, edgeSide, flagLabel, isotonic, keyMarks, keyTop, lampShare, nextStep, placeInRow, planFlags, tailPoints, touchVelocity, wrongHand,
} from '../view-keys.js';
import { FLAG, flagFloorFor, flagSizeFor, layoutFor, MIN_TEXT } from '../view-layout.js';
import { fixtureTools } from './fixtures/models.js';
import { EDGE_WINDOW, fixtures as keysFixtures, KEYS_FIXTURES } from './fixtures/models-keys.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The sizes of ui-build.md section 5, at which every owner looks at the view.
const SIZES = ['360x640', '390x664', '390x844', '844x390', '640x360', '768x1024', '1024x768', '1440x900'];
// The smallest window the Layout answers for, the smallest phones it promises its names to, and a large screen.
const MORE_SIZES = ['320x320', '320x480', '360x560', '640x340', '1920x1200'];
const HANDS = ['both', 'right', 'left'];
const sizeOf = (text) => text.split('x').map(Number);

// What view-keys.css draws beside a block, restated here as the page shows it: the box kept for the count of a
// run, the room kept for the arrow of a wrong key, and the room kept for the tab at the end of a row.
const countBox = (count, size) => 6 + Math.ceil((0.56 * (String(count).length + 1) + 0.3) * size);
const arrowRoom = (size) => Math.max(0.42 * size, 22);
const TAB_ROOM = 38;
const TINY = 1e-6;

// The song is charted once. Why a broken file does not decode is not passed on: the reason may quote the file,
// and text of the song must not reach the test output.
let known = null;
function committed() {
  if (!known) {
    let tools = null;
    try {
      tools = fixtureTools(JSON.parse(readFileSync(path.join(pianoDir, 'songs', 'where-is-my-husband.json'), 'utf8')));
    } catch {
      // Reported just below, without the reason.
    }
    assert.ok(tools, 'piano/songs/where-is-my-husband.json is not a valid song file');
    known = { tools, charts: { both: tools.chart('both'), right: tools.chart('right'), left: tools.chart('left') } };
  }
  return known;
}

const practisedOf = (display) => (display.chart.hands === 'both' ? ['L', 'R'] : [display.chart.hands === 'right' ? 'R' : 'L']);
const handView = (keys, names = keys.map(() => 'C'), run = { index: 0, length: 1 }) => ({ keys, names, run });
const stepOf = ({ R = null, L = null, holds = {}, context = [] } = {}) => ({ R, L, holds: { R: holds.R || [], L: holds.L || [] }, context });
const kinds = (marks) => Object.fromEntries([...marks].sort((a, b) => a[0] - b[0]).map(([midi, mark]) => [midi, `${mark.kind} ${mark.hand}`]));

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
    assert.ok(Math.abs(fit.reduce((a, b) => a + b, 0) - values.reduce((a, b) => a + b, 0)) < 1e-9, `sum of ${values}`);
    assert.deepEqual(isotonic(fit).map((value) => Math.round(value * 1e9)), fit.map((value) => Math.round(value * 1e9)));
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
  assert.equal(wrongHand(59, stepOf({ R: handView([62]), L: handView([56]) }), ['L', 'R']), 'L', 'as near to both: the left hand');
  assert.equal(wrongHand(50, step, ['R']), 'R', 'only a hand that is practised');
  assert.equal(wrongHand(50, stepOf(), ['L', 'R']), 'L', 'nothing asked: the first practised hand');
  assert.equal(wrongHand(50, stepOf(), []), 'R');
});

test('keyMarks: what a keyboard marks, and what wins where a key could be two things', () => {
  const step = stepOf({ R: handView([70, 73]), L: handView([46]), holds: { R: [65], L: [41, 46] }, context: [] });
  const next = stepOf({ R: handView([73, 75]), L: handView([41, 44]) });
  const both = ['L', 'R'];

  assert.deepEqual(kinds(keyMarks({ step, next, verdict: null, hands: both, practised: both })), {
    41: 'hold L', 44: 'next L', 46: 'strike L', 65: 'hold R', 70: 'strike R', 73: 'strike R', 75: 'next R',
  }, 'to strike wins over held, held over next');
  assert.deepEqual(kinds(keyMarks({ step, next, verdict: { kind: 'waiting', have: [], missing: [70, 73, 46], wrong: [] }, hands: ['R'], practised: both })), {
    65: 'hold R', 70: 'strike R', 73: 'strike R', 75: 'next R',
  }, 'one keyboard of two marks only its own hand');
  assert.deepEqual(kinds(keyMarks({ step, next: null, verdict: null, hands: ['L'], practised: both })), { 41: 'hold L', 46: 'strike L' });

  // A chord half heard: the keys that are in are ticked, the others still asked for.
  const building = { kind: 'building', have: [70], missing: [73, 46], wrong: [] };
  assert.deepEqual(kinds(keyMarks({ step, next: null, verdict: building, hands: both, practised: both })), {
    41: 'hold L', 46: 'strike L', 65: 'hold R', 70: 'ok R', 73: 'strike R',
  });
  // Not sure: what is missing is dashed. The same list under any other verdict says nothing.
  assert.deepEqual(kinds(keyMarks({ step, next: null, verdict: { kind: 'unsure', have: [70], missing: [73], wrong: [] }, hands: both, practised: both })), {
    41: 'hold L', 46: 'strike L', 65: 'hold R', 70: 'ok R', 73: 'miss R',
  });
  // A wrong key: red wherever it is shown, with the hand whose key lies nearest; and only under that verdict.
  const wrong = { kind: 'wrong', have: [], missing: [70, 73, 46], wrong: [72, 44] };
  assert.deepEqual(kinds(keyMarks({ step, next, verdict: wrong, hands: both, practised: both })), {
    41: 'hold L', 44: 'wrong L', 46: 'strike L', 65: 'hold R', 70: 'strike R', 72: 'wrong R', 73: 'strike R', 75: 'next R',
  });
  assert.deepEqual(kinds(keyMarks({ step, next: null, verdict: wrong, hands: ['L'], practised: both })), {
    41: 'hold L', 44: 'wrong L', 46: 'strike L', 72: 'wrong R',
  }, 'both keyboards mark a wrong key, each with the same hand');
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
  assert.equal(flagLabel(flag({ kind: 'context', name: 'Db' })), 'Left hand, not practised: D flat');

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

// A Layout of the real chart, and the things planFlags is asked with, for a row made by hand.
function rowAt(size, hands = 'both', index = 0) {
  const { charts } = committed();
  const [width, height] = sizeOf(size);
  const layout = layoutFor(width, height, chartFacts(charts[hands]));
  const display = buildDisplay(charts[hands], layout);
  const panel = layout.panels[index];
  const low = display.windows[index].list[0].low;
  // The white keys of the window, by their place in it: a row made by hand names its keys that way.
  const white = [];
  for (let midi = PIANO.low; midi <= PIANO.high; midi++) {
    const box = keyBox(midi, low, panel.keyW);
    if (!box.black && whiteIndex(midi) >= low && whiteIndex(midi) < low + panel.white) white.push(midi);
  }
  const plan = (marks, more = {}) => planFlags({ layout, panel, low, marks: new Map(marks), names: display.names, ...more });
  return { layout, display, panel, low, white, plan };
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
  const tight = plan([[white[10], { kind: 'strike', hand: 'L' }], [white[11], { kind: 'strike', hand: 'R' }]], { counts: { L: 5 } });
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
  const between = plan([[white[10], { kind: 'strike', hand: 'L' }], [white[13], { kind: 'wrong', hand: 'L' }], [white[30], { kind: 'strike', hand: 'R' }]]);
  assert.deepEqual(between.map((flag) => flag.way), [0, -1, 0]);
  // Nothing is wanted: no arrow.
  assert.deepEqual(plan([[white[14], { kind: 'wrong', hand: 'R' }]]).map((flag) => flag.way), [0]);

  // A wrong key the keyboard does not show: its flag stands at that end of the row and points at the corner.
  const rowW = panel.flags.w;
  const far = plan([[target, { kind: 'strike', hand: 'R' }], [PIANO.high, { kind: 'wrong', hand: 'R' }], [PIANO.low, { kind: 'wrong', hand: 'R' }]]);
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

test('planFlags: in a row that is too full, what matters least gives way first and the names last', () => {
  const { layout, panel, white, plan } = rowAt('360x640');
  const rowW = panel.flags.w;
  const fits = (flags) => {
    for (let i = 0; i < flags.length; i++) {
      const before = flags[i].way < 0 ? arrowRoom(flags[i].size) : 0;
      const after = (flags[i].way > 0 ? arrowRoom(flags[i].size) : 0) + (flags[i].count ? countBox(flags[i].count, flags[i].countSize) : 0);
      const from = i ? flags[i - 1].left + flags[i - 1].width + FLAG.gap : 0;
      assert.ok(flags[i].left - before >= from - TINY, `flag ${i} begins ${from - flags[i].left + before} px too early`);
      if (i === flags.length - 1) assert.ok(flags[i].left + flags[i].width + after <= rowW + TINY, 'the row ends inside the panel');
    }
  };
  const chord = (count) => Array.from({ length: count }, (_, i) => [white[4 + 2 * i], { kind: 'strike', hand: 'R' }]);
  const asked = (count) => flagSizeFor(layout, panel, chord(count).map(([midi]) => plan([[midi, { kind: 'strike', hand: 'R' }]])[0].name));

  // Three names and a count: all of it fits.
  const three = plan(chord(3), { counts: { R: 4 } });
  fits(three);
  assert.deepEqual(three.map((flag) => flag.count), [0, 0, 4]);
  assert.ok(three.every((flag) => flag.size === asked(3)));

  // Four names, a count, a held key and a wrong key in a row of a phone: the names keep the size the Layout
  // gave them (or its promise at the least), and what is less than a name is what goes.
  const promise = Math.max(layout.flag.min, flagFloorFor(layout.width, layout.height) / CAP_HEIGHT);
  const full = plan([...chord(4), [white[1], { kind: 'hold', hand: 'R' }], [white[15], { kind: 'wrong', hand: 'R' }]], { counts: { R: 6 } });
  fits(full);
  const names = full.filter((flag) => flag.kind === 'strike');
  assert.equal(names.length, 4, 'every key to strike keeps its flag');
  for (const flag of names) {
    assert.ok(flag.size >= Math.min(asked(4), promise) - 0.1, `a name of ${flag.size} px, under the promise of ${promise}`);
  }
  const wrong = full.find((flag) => flag.kind === 'wrong');
  if (wrong) assert.ok(wrong.size >= layout.flag.min && wrong.size <= layout.flag.wrong);
  else assert.ok(names.every((flag) => flag.size === asked(4)), 'without the wrong flag the names are as they were');

  // A row nothing can save (eight names): the names shrink together, never under the least the Layout allows,
  // and the row starts at its beginning.
  const eight = plan(chord(8));
  assert.equal(eight.length, 8);
  assert.ok(eight.every((flag) => flag.size >= layout.flag.min - TINY && flag.size === eight[0].size));
  assert.ok(eight[0].left >= -TINY);
});

test('tailPoints: the pointer runs from the block to the top of its key', () => {
  const tail = 9;
  const numbers = (points) => points.split(' ').map((pair) => pair.split(',').map(Number));
  const flag = { kind: 'strike', size: 60, left: 100, width: 60, height: 70, foot: [124, 132] };
  const drawn = tailPoints(flag, tail);
  assert.equal(drawn.stem, null);
  const [a, b, c, d] = numbers(drawn.fill);
  assert.ok(a[1] < 0 && b[1] < 0, 'it starts inside the block, so that block and pointer are one shape');
  assert.ok(a[0] >= 7 && b[0] <= flag.width - 7, 'between the corners of the block');
  assert.deepEqual(
    [c, d],
    [[32, tail + 5], [24, tail + 5]],
    'it ends on the stretch of its key, a little way into the edge of the keyboard',
  );
  assert.ok(b[0] - a[0] > c[0] - d[0], 'wider at the block than at the key');
  assert.ok(Math.abs((a[0] + b[0]) / 2 - 28) < 0.11, 'straight over its key when the block is');
  const edge = numbers(drawn.edge);
  assert.equal(edge.length, 4);
  assert.deepEqual([edge[1], edge[2]], [d, c], 'the outline runs round the end of the pointer');

  // A flag pushed far from its key: the pointer leans, and still leaves the block inside its corners.
  const leaning = numbers(tailPoints({ ...flag, foot: [300, 308] }, tail).fill);
  assert.ok(leaning[1][0] <= flag.width - 7 + TINY && leaning[0][0] >= 7);
  assert.deepEqual(leaning[2], [208, tail + 5]);
  // The cut corners of a wrong key's sign are kept clear.
  const cut = numbers(tailPoints({ ...flag, kind: 'wrong', size: 44, width: 90, foot: [0, 5] }, tail).fill);
  assert.ok(cut[0][0] >= 0.24 * 44 + 7 - 0.11, `the pointer leaves the sign at ${cut[0][0]}, inside its cut corner`);
  // A bare name has a line from its middle to its key.
  const stem = tailPoints({ kind: 'hold', size: 33, left: 50, width: 30, height: 38, foot: [80, 90] }, tail);
  assert.deepEqual(stem, { fill: '', edge: '', stem: [15, 0, 35, tail + 5] });
  assert.deepEqual(
    tailPoints({ kind: 'context', size: 25, left: 0, width: 20, height: 24, foot: [6, 14] }, tail).stem,
    [10, 0, 10, tail + 5],
  );
});

test('createKeys is only made in a page: the module itself touches nothing when it is imported', () => {
  assert.equal(typeof createKeys, 'function');
  assert.equal(typeof globalThis.document, 'undefined');
});

// ------------------------------------------------------------------------------------------- every step of the real chart

// Calls `visit` for every keyboard at every step of a chart laid out for a window.
function walk(chart, width, height, screenKeys, visit) {
  const layout = layoutFor(width, height, { ...chartFacts(chart), screenKeys });
  const display = buildDisplay(chart, layout);
  const practised = practisedOf(display);
  const count = display.steps.length;
  for (let at = 0; at < count; at++) {
    const step = display.steps[at];
    const next = at + 1 < count ? display.steps[at + 1] : null;
    layout.panels.forEach((panel, index) => {
      const plan = display.windows[index];
      const shown = panel.hand === 'B' ? ['L', 'R'] : [panel.hand];
      const mine = shown.filter((hand) => practised.includes(hand));
      visit({ layout, display, panel, index, at, step, next, window: plan.list[plan.at[at]], shown, mine, practised });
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
  const from = edge === 'left' ? TAB_ROOM : 0;
  const to = rowW - (edge === 'right' ? TAB_ROOM : 0);
  const say = (text) => problems.push(`${where}: ${text}`);
  flags.forEach((flag, i) => {
    const before = flag.way < 0 ? arrowRoom(flag.size) : 0;
    const after = (flag.way > 0 ? arrowRoom(flag.size) : 0) + (flag.count ? countBox(flag.count, flag.countSize) : 0);
    const least = i ? flags[i - 1].left + flags[i - 1].width + FLAG.gap : from;
    if (i === 0 && flag.left - before < from - TINY) say(`${flag.slot} begins ${from - flag.left + before} px outside the row`);
    if (i > 0 && flag.left - before < least - TINY) say(`${flag.slot} covers ${flags[i - 1].slot} by ${least - flag.left + before} px`);
    if (i === flags.length - 1 && flag.left + flag.width + after > to + TINY) {
      say(`${flag.slot} ends ${flag.left + flag.width + after - to} px outside the row`);
    }
    const badge = flag.kind === 'hold' || flag.kind === 'context' || flag.kind === 'wrong' ? 0 : FLAG.badge;
    if (flag.height + layout.flag.tail + badge > panel.flags.h + TINY) {
      say(`${flag.slot} is ${flag.height + layout.flag.tail + badge} px tall in a row of ${panel.flags.h}`);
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

// One choice of hands at one size: every step, as it is asked and under every verdict there is.
function checkChart(hands, size, screenKeys = false) {
  const { charts } = committed();
  const [width, height] = sizeOf(size);
  const problems = [];
  const seen = { steps: 0, rows: 0, flags: 0, holds: 0, counts: 0, tabs: 0, beyond: 0, wrongRows: 0, wrongShrunk: 0, wrongLeftOut: 0, leastName: Infinity };
  const promised = flagFloorFor(width, height);
  walk(charts[hands], width, height, screenKeys, (ctx) => {
    const { layout, display, panel, at, step, next, window, shown, mine, practised } = ctx;
    const where = `${hands} ${size}${screenKeys ? ' keys' : ''} step ${at} ${panel.hand}`;
    const say = (text) => problems.length < 12 && problems.push(`${where}: ${text}`);
    const want = wanted(ctx);
    seen.steps += 1;

    // ---- the marks: exactly the step's
    const marks = keyMarks({ step, next, verdict: { kind: 'waiting', have: [], missing: [...want.strike.keys()], wrong: [] }, hands: shown, practised });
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

    // ---- the flags of the step as it is asked
    const edge = panel.context ? null : edgeSide(next, mine, window.low, window.count);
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
    assert.deepEqual(
      names.map((flag) => flag.midi),
      marked('strike'),
      `${where}: one flag for every key to strike, in the order of the keys`,
    );
    for (const flag of flags) {
      if (flag.name !== display.names[flag.midi] || !flag.name) say(`${flag.slot} names key ${flag.midi} "${flag.name}"`);
    }
    if (names.length) {
      const size = flagSizeFor(layout, panel, names.map((flag) => flag.name));
      if (names.some((flag) => flag.size !== size)) say(`a name is set at ${names[0].size} px where the Layout gives ${size}`);
      if (size * CAP_HEIGHT < promised - TINY) say(`capitals of ${size * CAP_HEIGHT} px, under the ${promised} px the Layout promises`);
      seen.leastName = Math.min(seen.leastName, size);
    }
    const holds = flags.filter((flag) => flag.kind === 'hold');
    seen.holds += holds.length;
    assert.deepEqual(holds.map((flag) => flag.midi), marked('hold'), `${where}: every held key keeps its name`);
    for (const hand of mine) {
      const own = names.filter((flag) => flag.hand === hand);
      const counted = own.filter((flag) => flag.count);
      if (counts[hand] >= 2 && own.length) {
        seen.counts += 1;
        if (counted.length !== 1 || counted[0] !== own[own.length - 1] || counted[0].count !== counts[hand]) {
          say(`the ${hand} hand's count of ${counts[hand]} is not on its last flag`);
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
        const judged = ask(keyMarks({ step, next, verdict, hands: shown, practised }));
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

    // ---- a wrong key: beside the chord, above everything, below everything, and two at once
    const taken = new Set([...want.strike.keys(), ...want.hold.keys()]);
    const free = (from, way) => {
      let key = from;
      while (taken.has(key) && key > PIANO.low && key < PIANO.high) key += way;
      return key;
    };
    const near = strikes.length ? free(strikes[strikes.length - 1] + 1, 1) : free(60, 1);
    const asked = names.length ? names[0].size : 0;
    const promise = Math.max(layout.flag.min, promised / CAP_HEIGHT);
    for (const wrong of [[near], [PIANO.high], [PIANO.low], [free(near + 2, 1), near]]) {
      if (wrong.some((key) => taken.has(key))) continue;
      const verdict = { kind: 'wrong', have: [], missing: strikes, wrong };
      const wrongMarks = keyMarks({ step, next, verdict, hands: shown, practised });
      const judged = ask(wrongMarks);
      const here = `${where} wrong ${wrong}`;
      seen.wrongRows += 1;
      checkRow(ctx, judged, edge, here, problems);
      // Only the keyboard of the hand a wrong key is shown with flags it.
      const mineWrong = wrong.filter((key) => shown.includes(wrongMarks.get(key).hand));
      const signs = judged.filter((flag) => flag.kind === 'wrong');
      const kept = judged.filter((flag) => flag.kind === 'strike');
      assert.deepEqual(kept.map((flag) => flag.midi), strikes, `${here}: the keys to strike keep their flags`);
      if (signs.some((flag) => !mineWrong.includes(flag.midi))) say(`${here}: a flag for a wrong key this keyboard does not show`);
      if (signs.some((flag) => flag.size < layout.flag.min - TINY || flag.size > layout.flag.wrong + TINY)) {
        say(`${here}: a wrong flag of ${signs[0].size} px`);
      }
      if (signs.length && signs.length < mineWrong.length) say(`${here}: ${signs.length} of ${mineWrong.length} wrong keys are flagged`);
      if (signs.length) {
        if (signs.some((flag) => flag.size < layout.flag.wrong - TINY)) seen.wrongShrunk += 1;
        if (kept.some((flag) => flag.size < Math.min(asked, promise) - 0.1 - TINY)) {
          say(`${here}: a name of ${kept[0].size} px beside a wrong flag, under ${Math.min(asked, promise)}`);
        }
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
        if (kept.some((flag) => flag.size !== asked)) say(`${here}: the names changed size though the wrong key has no flag`);
      }
    }
  });
  return { problems, seen };
}

test('every step of the real chart: the keys marked are exactly the step\'s, and no flag leaves its row or covers another', (t) => {
  for (const hands of HANDS) {
    for (const size of [...SIZES, ...MORE_SIZES]) {
      const { problems, seen } = checkChart(hands, size);
      assert.deepEqual(problems, [], `${hands} ${size}`);
      assert.ok(
        seen.flags > 500 && seen.counts > 50 && seen.wrongRows > 1000,
        `${hands} ${size}: ${seen.flags} flags, ${seen.counts} counts and ${seen.wrongRows} rows with a wrong key`,
      );
      // At the sizes the view is looked at, every key that is asked for is in the picture.
      if (SIZES.includes(size)) assert.equal(seen.beyond, 0, `${hands} ${size}: ${seen.beyond} flags of keys the keyboard does not show`);
      t.diagnostic(
        `${hands} ${size}: ${seen.steps} keyboards-at-steps, ${seen.flags} flags, ${seen.holds} held names, ${seen.counts} counts, ` +
          `${seen.tabs} tabs, least name ${Math.round(seen.leastName * 10) / 10} px; a wrong key: ${seen.wrongRows} rows, ` +
          `flag shrunk in ${seen.wrongShrunk}, left out in ${seen.wrongLeftOut}`,
      );
    }
  }
});

test('every step of the real chart with the screen keys as input (another Layout)', () => {
  for (const hands of HANDS) {
    for (const size of ['360x640', '844x390', '1024x768']) {
      const { problems, seen } = checkChart(hands, size, true);
      assert.deepEqual(problems, [], `${hands} ${size} keys`);
      assert.equal(seen.beyond, 0, `${hands} ${size} keys`);
    }
  }
});

test('the names come first: on every phone the Layout promises, capitals of 40 px or more, and held names of 25', () => {
  const { charts } = committed();
  for (const size of ['360x560', '360x640', '390x664', '390x844', '412x915', '640x340', '640x360', '844x390', '915x412']) {
    const [width, height] = sizeOf(size);
    assert.ok(flagFloorFor(width, height) >= 40, `${size} is a phone the Layout promises its names to`);
    for (const hands of HANDS) {
      let least = Infinity;
      let leastHold = Infinity;
      walk(charts[hands], width, height, false, ({ layout, display, panel, step, next, window, shown, mine, practised }) => {
        if (panel.context) return;
        const marks = keyMarks({ step, next, verdict: null, hands: shown, practised });
        const edge = edgeSide(next, mine, window.low, window.count);
        for (const flag of planFlags({ layout, panel, low: window.low, marks, names: display.names, counts: {}, edge })) {
          if (flag.kind === 'strike') least = Math.min(least, flag.size * CAP_HEIGHT);
          if (flag.kind === 'hold') leastHold = Math.min(leastHold, flag.size);
        }
      });
      assert.ok(least >= 40, `${hands} ${size}: capitals of ${least} px`);
      assert.ok(leastHold >= MIN_TEXT, `${hands} ${size}: a held name of ${leastHold} px`);
    }
  }
});

// ------------------------------------------------------------------------------------------- the fixtures of this part

test('the fixtures of models-keys.js show the states they are named for', () => {
  const { tools, charts } = committed();
  const all = keysFixtures(tools);
  assert.deepEqual(Object.keys(all), [...KEYS_FIXTURES]);
  const viewsOf = (model, width = 390, height = 844) => {
    const layout = layoutFor(width, height, { ...chartFacts(model.chart), screenKeys: model.input.source === 'keys' });
    return { layout, display: buildDisplay(model.chart, layout) };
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
  for (const [name, fixture] of Object.entries(all)) {
    assert.equal(fixture.model.screen, 'practice', name);
    assert.ok(fixture.model.practice.step >= 0 && fixture.model.practice.step < fixture.model.chart.steps.length, name);
  }

  let { step } = stepOfModel(all['run-chord'].model);
  assert.ok(size(step.R) >= 3 && again(step.R) >= 2, 'run-chord: a chord of three that comes again');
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
  assert.equal(context.chart, charts.left);
  ({ step } = stepOfModel(context));
  assert.ok(
    step.context.length >= 3 && size(step.L) >= 3 && step.R === null,
    'context-chord: a chord in each hand, the right hand not practised',
  );
  assert.equal(all['context-wrong'].model.chart, charts.right);

  for (const name of ['keys-down', 'keys-wrong']) assert.equal(all[name].model.input.source, 'keys', name);
  const down = all['keys-down'];
  assert.equal(down.model.practice.verdict.kind, 'building');
  assert.equal(down.model.practice.verdict.have.length, 2);
  assert.ok(
    down.heard.notes.length === 3 && down.model.practice.verdict.have.every((key) => down.heard.notes.some((note) => note.midi === key)),
    'keys-down: the keys that are in are down',
  );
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
// colours that were computed stand against each other.
async function inspectFixtures({ themes }) {
  const { fixtures: given } = await import('/tests/fixtures/models.js');
  const { fixtures: own } = await import('/tests/fixtures/models-keys.js');
  const part = await import('/view-keys.js');
  const { NAME_HEIGHT, CAP_HEIGHT } = await import('/view-glyphs.js');
  const { flagFloorFor } = await import('/view-layout.js');
  const { keyBox, letterKeys } = await import('/view-data.js');
  const fx = window.fixture;
  const all = { ...given(fx.tools) };
  for (const [name, fixture] of Object.entries(own(fx.tools))) all[`keys:${name}`] = fixture;
  const view = document.getElementById('view');
  const problems = [];
  const errors = [];
  const seen = {
    states: 0, keys: 0, flags: 0, lamps: 0, texts: 0, colours: 0, counts: 0, tabs: 0, letters: 0,
    leastText: Infinity, leastCapital: Infinity, least: {},
  };

  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom };
  };
  const at = (rect, origin) => ({ l: origin.l + rect.x, t: origin.t + rect.y, r: origin.l + rect.x + rect.w, b: origin.t + rect.y + rect.h });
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
  const letters = letterKeys(0).byMidi;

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
        if (value < least) {
          say(`${what}: ${value.toFixed(2)} to 1 (${a.slice(0, 3).map(Math.round)} against ${b.slice(0, 3).map(Math.round)}), under ${least} to 1`);
        }
      };
      fx.errors.length = 0;
      const model = { ...fixture.model, theme, settings: { ...fixture.model.settings, theme } };
      fx.show(model);
      if (fixture.songTime !== undefined) fx.view.frame({ songTime: fixture.songTime });
      fx.view.heard(fixture.heard || { level: -120, notes: [] });
      for (const error of fx.errors) errors.push(`${where}: ${error}`);
      seen.states += 1;

      const layout = fx.view.layout();
      const display = fx.display;
      if (JSON.stringify(layout.panels) !== JSON.stringify(fx.layout.panels)) say('the page and the view disagree about the Layout');
      const root = view.querySelector('.part-keys');
      const origin = box(view.querySelector('.view-stage'));
      const rootBox = box(root);
      const ground = backdrop(root);
      if (!same(rootBox, at(layout.hands, origin))) {
        say(`the part is at ${short(rootBox)}, and the Layout puts the hands at ${short(at(layout.hands, origin))}`);
      }
      for (const other of view.querySelectorAll('.view-practice > .part')) {
        if (other === root || other.hidden || !showing(other)) continue;
        const otherBox = box(other);
        if (otherBox.r - otherBox.l >= 1 && otherBox.b - otherBox.t >= 1 && cover(rootBox, otherBox)) {
          say(`the keyboards lie over ${other.className}`);
        }
      }
      const panelEls = [...root.querySelectorAll(':scope > .kp')];
      if (panelEls.length !== layout.panels.length) {
        say(`${panelEls.length} keyboards are drawn for ${layout.panels.length} panels`);
        continue;
      }
      if (root.classList.contains('play') !== (model.input.source === 'keys')) {
        say('the keys are an instrument only while the screen keys are the input');
      }

      const practised = display.chart.hands === 'both' ? ['L', 'R'] : [display.chart.hands === 'right' ? 'R' : 'L'];
      const practice = model.practice;
      const count = display.steps.length;
      const done = practice.state === 'finished' || practice.step >= count;
      const stepAt = Math.min(Math.max(practice.step, 0), count - 1);
      const step = done ? null : display.steps[stepAt];
      const nextAt = done ? -1 : part.nextStep({ step: stepAt, range: practice.range }, count, Boolean(model.settings.loop));
      const next = nextAt >= 0 ? display.steps[nextAt] : null;
      const verdict = practice.verdict || { kind: 'none' };
      const heard = fixture.heard ? fixture.heard.notes : [];
      const wrongNow = !done && verdict.kind === 'wrong' ? verdict.wrong || [] : [];
      const pieces = []; // every box of every flag of the part: none may cover a box of another flag
      const heardShown = new Set();
      let endLamps = 0;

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
        const boardBox = placed('.kp-board', { x: panel.keys.x, y: panel.keys.y, w: panel.keys.w, h: panel.keys.h + panel.lamps.h }, 'picture');
        const flagsBox = panel.flags.h > 0 ? placed('.kp-flags', panel.flags, 'row of flags') : null;
        if (panel.band) placed('.kp-band', panel.band, 'band');
        else if (el.querySelector('.kp-band')) say(`${who} has a band the Layout does not give it`);
        if (panel.locator) placed('.kp-loc', panel.locator, 'locator');
        else if (el.querySelector('.kp-loc')) say(`${who} has a locator the Layout does not give it`);
        if (!boardBox) return;
        const plan = display.windows[index];
        const window = plan.list[plan.at[stepAt]] || plan.list[0];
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
          for (const key of wrongNow) want.set(key, 's-wrong');
        }
        const keyEls = new Map([...el.querySelectorAll('.k')].map((key) => [Number(key.dataset.midi), key]));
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
        for (const [midi, kind] of want) {
          if (!/s-(strike|ok|miss|hold)/.test(kind)) continue;
          const key = keyEls.get(midi);
          if (!key) {
            say(`${who}: key ${midi} is asked for, and the keyboard does not have it`);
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

        // ---- the flags: as they were planned, inside their row, none over another
        if (flagsBox) {
          const marks = part.keyMarks({ step, next, verdict, hands: shown, practised });
          const edge = panel.context ? null : part.edgeSide(next, mine, window.low, window.count);
          const counts = {};
          if (step) for (const hand of mine) counts[hand] = step[hand] ? step[hand].run.length - step[hand].run.index : 0;
          const exact = (window.low - Math.min(...plan.list.map((one) => one.low))) * panel.keyW;
          const planned = part.planFlags({ layout, panel, low: window.low, marks, names: display.names, counts, edge, nudge: Math.round(exact) - exact });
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
            const wantBox = { l: row.l + flag.left, r: row.l + flag.left + flag.width, b: row.b - layout.flag.tail, t: row.b - layout.flag.tail - flag.height };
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
                if (size * CAP_HEIGHT < flagFloorFor(layout.width, layout.height) - 0.08) {
                  say(`${who}: capitals of ${size * CAP_HEIGHT} px on ${flag.slot}`);
                }
              }
            }
            const mineBoxes = [{ what: flag.slot, box: blockBox }];
            const badge = node.querySelector('.fq');
            if (showing(badge) !== /ok|miss/.test(flag.kind)) {
              say(`${who}: the badge of ${flag.slot} is ${showing(badge) ? 'shown' : 'missing'}`);
            }
            if (showing(badge)) mineBoxes.push({ what: `the badge of ${flag.slot}`, box: box(badge) });
            const counter = node.querySelector('.fx');
            if (showing(counter) !== flag.count > 0) say(`${who}: the count of ${flag.slot} is ${showing(counter) ? 'shown' : 'missing'}`);
            if (showing(counter)) {
              seen.counts += 1;
              if (counter.textContent !== `\u00d7${flag.count}`) {
                say(`${who}: the count of ${flag.slot} reads "${counter.textContent}" for ${flag.count}`);
              }
              const counterBox = box(counter.querySelector('.lbl'));
              mineBoxes.push({ what: `the count of ${flag.slot}`, box: counterBox });
              if (counterBox.l < blockBox.r + 3 || counterBox.b > blockBox.b + 0.6 || counterBox.t < blockBox.t - 0.6) {
                say(`${who}: the count of ${flag.slot} is not beside its block`);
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
            const tail = part.tailPoints(flag, layout.flag.tail);
            if (tail.stem) {
              const line = node.querySelector('.tl');
              if (['x1', 'y1', 'x2', 'y2'].some((attribute, i) => Number(line.getAttribute(attribute)) !== tail.stem[i]) || !showing(line)) {
                say(`${who}: the line of ${flag.slot} is not as planned`);
              }
            } else if (node.querySelector('.tf').getAttribute('points') !== tail.fill || node.querySelector('.ts').getAttribute('points') !== tail.edge) {
              say(`${who}: the pointer of ${flag.slot} is not as planned`);
            }
            // Where the pointer ends: on the top of its key, in the picture below the row.
            const end = box(tail.stem ? node.querySelector('.tl') : node.querySelector('.tf'));
            if (Math.abs(end.b - (row.b + 5)) > 0.8) say(`${who}: the pointer of ${flag.slot} ends ${end.b - row.b} px below the row`);
            const foot = (flag.foot[0] + flag.foot[1]) / 2 + row.l;
            const key = keyEls.get(flag.midi);
            if (flag.beyond === 0 && key && (foot < box(key).l - 0.6 || foot > box(key).r + 0.6)) {
              say(`${who}: the pointer of ${flag.slot} ends beside key ${flag.midi}`);
            }
            for (const piece of mineBoxes) {
              if (!within(piece.box, row, 0.8)) {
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
                need('the bar of a held name on the ground', rgba(getComputedStyle(block, '::after').backgroundColor), ground, 3);
              }
            } else {
              const fill = flag.kind === 'wrong' ? rgba(getComputedStyle(block, '::before').backgroundColor) : rgba(style.backgroundColor);
              need(`the name on a ${flag.kind} flag`, ink, fill, 4.5);
              need(`a ${flag.kind} flag on the ground`, fill, ground, 3);
              need(`the pointer of a ${flag.kind} flag on the ground`, rgba(getComputedStyle(node.querySelector('.tf')).fill), ground, 3);
              if (showing(badge)) {
                need('the mark in a badge', rgba(getComputedStyle(badge).color), rgba(getComputedStyle(badge).backgroundColor), 3);
                need('a badge on its flag', rgba(getComputedStyle(badge).borderTopColor), fill, 3);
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
          if (!lit.has(note.midi)) say(`${who}: key ${note.midi} is heard and its lamp is dark`);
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
            if (!within(box(label.querySelector('.lbl')), boardBox, 0.8)) say(`${who}: the letter on key ${midi} leaves the picture`);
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
          need(
            `${panel.context ? 'the outline of a' : 'a'} band on the ground`,
            panel.context ? rgba(getComputedStyle(band).borderTopColor) : fill,
            ground,
            3,
          );
          if (band.getAttribute('aria-label') !== `${panel.hand === 'R' ? 'Right' : 'Left'} hand${panel.context ? ', not practised' : ''}`) {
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
            need(`${kind}: the key beside a white key`, fill, plainWhite, 3);
            need(`${kind}: the key beside a black key`, fill, plainBlack, 3);
            need(`${kind}: the shape on the key`, rgba(kind === 's-miss' ? shape.borderTopColor : shape.backgroundColor), fill, 3);
          } else if (kind === 's-ok') {
            need(`s-ok: the tick on a ${colour} key`, rgba(shape.backgroundColor), fill, 3);
          } else if (kind === 's-hold') {
            need(`s-hold: the hatching on a ${colour} key`, rgba(style.getPropertyValue('--hand')), own, 3);
          } else if (kind === 's-next') {
            need(`s-next: the dashed shape on a ${colour} key`, rgba(shape.borderTopColor), fill, 3);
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
          const plate = rgba(style.backgroundColor);
          const behind = plate[3] >= 0.999 ? plate : over(rgba(getComputedStyle(key).backgroundColor), [255, 255, 255, 1]);
          need(
            `a ${label.closest('.let') ? 'letter' : 'name of an octave'} on a ${key.classList.contains('b') ? 'black' : 'white'} key`,
            rgba(style.color),
            behind,
            4.5,
          );
        }
      }
    }
  }
  return { problems, errors, seen };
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
      if (theirs.length) t.diagnostic(`script errors that are not the keyboards' (${theirs.length}): ${theirs.slice(0, 3).join(' | ')}`);
      const lowest = Object.entries(seen.least).sort((a, b) => a[1] - b[1]).slice(0, 4).map(([what, value]) => `${what} ${value}`);
      t.diagnostic(
        `${seen.states} states, ${seen.keys} marked keys, ${seen.flags} flags, ${seen.counts} counts, ${seen.tabs} tabs, ` +
          `${seen.lamps} lamps, ${seen.letters} letters, ${seen.texts} texts (least ${Math.round(seen.leastText * 10) / 10} px, ` +
          `least capitals of a name to strike ${Math.round(seen.leastCapital * 10) / 10} px), ` +
          `${seen.colours} pairs of colours (lowest: ${lowest.join('; ')})`,
      );
    } finally {
      await context.close();
    }
  });
}

// RUNS IN THE PAGE. A keyboard part of its own, on a stage of its own, walked through every step of the chart
// for each choice of hands: after each step the keys that are marked, and where every flag stands.
async function inspectSteps({ sizes, handsList }) {
  const part = await import('/view-keys.js');
  const { layoutFor, layoutProperties } = await import('/view-layout.js');
  const { buildDisplay, chartFacts } = await import('/view-data.js');
  const { spokenName } = await import('/view-glyphs.js');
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
      const layout = layoutFor(width, height, { ...chartFacts(chart), screenKeys: false });
      const display = buildDisplay(chart, layout);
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
      const base = fx.tools.model({ settings: { hands }, practice: fx.tools.practice(chart, { step: 0 }) });
      const waiting = { kind: 'waiting', have: [], missing: [], wrong: [] }; // a new one for every step, as the app makes them
      const stateAt = (step) => ({
        model: { ...base, practice: { ...base.practice, step, range: { from: 0, to: count - 1 }, verdict: { ...waiting } } },
        layout, display, letters: null,
      });
      const where = `${hands} ${size}`;
      const say = (text) => problems.length < 30 && problems.push(`${where}: ${text}`);
      const seen = { steps: 0, marked: 0, flags: 0, moves: 0, rebuilt: 0, leastGap: Infinity };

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
          for (const hand of mine) {
            for (const key of step[hand] ? step[hand].keys : []) strike.set(key, hand);
            for (const key of step.holds[hand]) hold.set(key, hand);
            for (const key of next && next[hand] ? next[hand].keys : []) after.set(key, hand);
          }
          const context = mine.length < shown.length ? step.context : [];
          const want = { 's-strike': sorted(strike.keys()), 's-hold': sorted([...hold.keys()].filter((key) => !strike.has(key))) };
          want['s-next'] = sorted([...after.keys()].filter((key) => !strike.has(key) && !hold.has(key)));
          want['s-ctx'] = sorted(context.filter((key) => !strike.has(key) && !hold.has(key) && !after.has(key)));
          const drawn = { 's-strike': [], 's-hold': [], 's-next': [], 's-ctx': [] };
          for (const key of el.querySelectorAll('.k.on')) {
            const kind = [...key.classList].find((cls) => cls.startsWith('s-'));
            if (!drawn[kind]) say(`step ${at} ${panel.hand}: key ${key.dataset.midi} is drawn "${kind}"`);
            else drawn[kind].push(Number(key.dataset.midi));
            seen.marked += 1;
          }
          for (const kind of Object.keys(want)) {
            const onBoard = want[kind].filter((midi) => keyEls[index].has(midi));
            if (JSON.stringify(sorted(drawn[kind])) !== JSON.stringify(onBoard)) {
              say(`step ${at} ${panel.hand}: the keys drawn "${kind}" are ${sorted(drawn[kind])}, and the step's are ${onBoard}`);
            }
          }
          // The keys to strike and to hold are in the picture.
          const boardBox = box(boards[index]);
          for (const midi of [...want['s-strike'], ...want['s-hold']]) {
            const key = keyEls[index].get(midi);
            if (!key) say(`step ${at} ${panel.hand}: key ${midi} is asked for, and the keyboard does not have it`);
            else if (box(key).l < boardBox.l - 0.6 || box(key).r > boardBox.r + 1.6) {
              say(`step ${at} ${panel.hand}: key ${midi} is asked for, and lies outside the picture`);
            }
          }
          if (!rows[index]) return;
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
          const expected = want['s-strike'].map((midi) => `${strike.get(midi) === 'L' ? 'Left' : 'Right'} hand: ${spokenName(display.names[midi])}`);
          const labels = named.map((flag) => flag.label.replace(/, \d+ times$/, ''));
          if (JSON.stringify(labels) !== JSON.stringify(expected)) {
            say(`step ${at} ${panel.hand}: the flags read ${labels.join(' / ')}, and the step asks for ${expected.join(' / ')}`);
          }
          named.forEach((flag, i) => {
            const key = keyEls[index].get(want['s-strike'][i]);
            if (!key) return;
            const points = flag.node.querySelector('.tf').getAttribute('points').split(' ').map((pair) => pair.split(',').map(Number));
            const foot = flag.blockBox.l + (points[2][0] + points[3][0]) / 2;
            const keyBoxNow = box(key);
            if (foot < keyBoxNow.l - 0.6 || foot > keyBoxNow.r + 0.6) {
              say(`step ${at} ${panel.hand}: the pointer of "${flag.label}" ends ${foot - (keyBoxNow.l + keyBoxNow.r) / 2} px from the middle of its key`);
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
      stage.remove();
      report.push(
        `${where}: ${seen.steps} steps, ${seen.marked} marked keys, ${seen.flags} flags, the picture moved ${seen.moves} times, ` +
          `least gap between two flags ${Math.round(seen.leastGap * 10) / 10} px`,
      );
    }
  }
  return { problems, report };
}

test('every step of the real chart in a keyboard of its own: phone and wide, hands both, right and left', async (t) => {
  const { context, page, problems } = await openFixture('390x844');
  try {
    const result = await page.evaluate(inspectSteps, { sizes: ['360x640', '1440x900'], handsList: HANDS });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(problems.script.filter(isOurs), []);
    assert.deepEqual(problems.network, []);
    assert.equal(result.report.length, 6);
    for (const line of result.report) t.diagnostic(line);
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
    const c = await keyOnScreen(page, 60);
    const e = await keyOnScreen(page, 64);
    const g = await keyOnScreen(page, 67);
    const front = (key, dx = 0) => [key.x + key.w / 2 + dx, key.y + key.h * 0.85];

    // A chord, one finger after the other, lifted in another order.
    await touch('touchStart', [[...front(c), 1]]);
    await touch('touchStart', [[...front(c), 1], [...front(e), 2]]);
    await touch('touchStart', [[...front(c), 1], [...front(e), 2], [...front(g), 3]]);
    assert.deepEqual(await said(), ['60 down', '64 down', '67 down']);
    assert.deepEqual(
      [(await keyOnScreen(page, 60)).down, (await keyOnScreen(page, 64)).down, (await keyOnScreen(page, 67)).down],
      [true, true, true],
    );
    await touch('touchEnd', [[...front(e), 2]]);
    assert.deepEqual((await said()).slice(3), ['64 up']);
    assert.deepEqual([(await keyOnScreen(page, 60)).down, (await keyOnScreen(page, 64)).down], [true, false]);
    await touch('touchEnd', []);
    assert.deepEqual((await said()).slice(4).sort(), ['60 up', '67 up']);

    // Two fingers on one key: it goes down once and comes up when the last finger lifts.
    await touch('touchStart', [[...front(c, -3), 1]]);
    await touch('touchStart', [[...front(c, -3), 1], [...front(c, 3), 2]]);
    assert.deepEqual((await said()).slice(6), ['60 down']);
    await touch('touchEnd', [[...front(c, 3), 2]]);
    assert.deepEqual((await said()).slice(6), ['60 down'], 'one finger is still on it');
    assert.equal((await keyOnScreen(page, 60)).down, true);
    await touch('touchEnd', []);
    assert.deepEqual((await said()).slice(6), ['60 down', '60 up']);

    // A finger that slides away lets its key go; the finger beside it keeps its own.
    await touch('touchStart', [[...front(c), 1], [...front(g), 2]]);
    await touch('touchMove', [[c.x + c.w * 3.5, c.y + c.h * 0.85, 1], [...front(g), 2]]);
    assert.deepEqual((await said()).slice(8), ['60 down', '67 down', '60 up']);
    assert.equal((await keyOnScreen(page, 67)).down, true);
    await touch('touchEnd', []);
    assert.deepEqual((await said()).slice(8), ['60 down', '67 down', '60 up', '67 up']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.part-keys .k.down').length), 0);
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
  const { buildDisplay, chartFacts, letterKeys } = await import('/view-data.js');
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
  const keys = part.createKeys(root, { onAction: (action) => actions.push(`${action.type} ${action.midi} ${action.down ? 'down' : 'up'} ${action.velocity}`) });
  const playing = fx.tools.model({ settings: { input: 'keys' }, input: fx.tools.input('keys', 'listening'), practice: fx.tools.practice(chart, { step: 10 }) });
  const listening = { ...playing, input: fx.tools.input('mic', 'listening'), settings: { ...playing.settings, input: 'mic' } };
  const state = (model, more = {}) => ({ model, layout, display, letters: letterKeys(0), ...more });
  const keyEl = (midi) => root.querySelector(`.k[data-midi="${midi}"]`);
  const pointer = (type, midi, id, dy = 0.5) => {
    const el = keyEl(midi);
    const r = el.getBoundingClientRect();
    const init = { pointerId: id, pointerType: 'touch', bubbles: true, cancelable: true, clientX: r.left + 3, clientY: r.top + r.height * dy };
    return el.dispatchEvent(new PointerEvent(type, init));
  };
  const down = () => [...root.querySelectorAll('.k.down')].map((el) => Number(el.dataset.midi)).sort((a, b) => a - b);
  const out = {};

  keys.update(state(playing));
  out.letters = [...root.querySelectorAll('.kt.let')].length;
  out.letterOfMiddleC = keyEl(60).querySelector('.kt.let') ? keyEl(60).querySelector('.kt.let').textContent : null;
  out.wanted = letterKeys(0).byMidi.get(60);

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
  const shifted = letterKeys(1);
  keys.update(state(playing, { letters: shifted }));
  out.sameKeyAfterShift = keyEl(60) === before;
  out.shiftedLetter = keyEl(60).querySelector('.kt.let') ? keyEl(60).querySelector('.kt.let').textContent : null;
  out.shiftedWanted = shifted.byMidi.get(60) || null;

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

// ------------------------------------------------------------------------------------------- cheap steps, and the slide

// RUNS IN THE PAGE. The cost of a step: update() and the style and layout it leaves to be done, step by step
// over the real chart, `rounds` times. The least of the rounds is what a step costs when nothing else has the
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
  const ordered = (list) => list.slice(1).sort((a, b) => a - b);
  const all = ordered(least);
  const own = ordered(script);
  const at = (list, share) => Math.round(list[Math.min(list.length - 1, Math.floor(list.length * share))] * 100) / 100;
  return {
    steps: all.length, median: at(all, 0.5), p95: at(all, 0.95), worst: at(all, 1),
    under4: all.filter((value) => value < 4).length / all.length, scriptMedian: at(own, 0.5), scriptP95: at(own, 0.95),
  };
}

test('a step is cheap: under 4 ms at a quarter of the speed, on the layout of a phone', async (t) => {
  const { context, page } = await openFixture('390x844');
  try {
    const client = await context.newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const rounds = 4;
    const cost = await page.evaluate(measureSteps, { width: 390, height: 844, steps: 400, rounds });
    await client.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    t.diagnostic(
      `at 4x slow-down, 390x844, ${cost.steps} steps, the least of ${rounds} rounds: update and the layout after it: median ${cost.median} ms, ` +
        `95th percentile ${cost.p95} ms, worst ${cost.worst} ms, ${Math.round(cost.under4 * 100)}% of the steps under 4 ms; ` +
        `update alone: median ${cost.scriptMedian} ms, 95th percentile ${cost.scriptP95} ms`,
    );
    assert.ok(cost.median < 4, `a step costs ${cost.median} ms (median)`);
    // The machine the tests run on is shared, and what holds a step up there is mostly not the step: the more
    // rounds the least is taken of, the fewer steps are over 4 ms (none of 499 with eight rounds, when this was
    // written). So what is tested here, in the few rounds there is time for, is the middle step and the greater
    // part of the steps; the figures above say how the rest fared this time.
    assert.ok(cost.under4 >= 0.6, `only ${Math.round(cost.under4 * 100)}% of the steps cost under 4 ms`);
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
    moves: true, step: at, before, wantBefore: want(at - 1), just, wantAfter: want(at), duration: style.transitionDuration, property: style.transitionProperty,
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
    assert.equal(slid.moves, true, 'at 360x640 a window of the real chart moves');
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
      frame.evaluate(() => window.fixture.actions.filter((action) => action.type === 'key').map((action) => `${action.midi} ${action.down}`));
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
