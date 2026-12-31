// The chart strip (view-strip.js).
//
// What is pure is tested here in Node: the sizes the strip derives, what a tile shows and where it stands, the
// labels of the rail, and the whole plan of a whole song, once through and looped, for each choice of hands at the
// sizes people use and a few more, in letters and in Do Re Mi. The part itself is then looked at in a real browser
// (Chromium, through Playwright):
// every fixture of the practice screen at those sizes in both themes, a tap on a bar, a walk through the chart
// step by step and by the clock, a count-in, a loop that comes round, and what a step and a frame cost on a
// slowed-down phone.
// Run with: node --test piano/tests/view-strip.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDisplay, chartFacts } from '../view-data.js';
import { CAP_HEIGHT, nameWidth, STATUS_ICON } from '../view-glyphs.js';
import { layoutFor, MIN_TEXT, STRIP_LANE_PAD } from '../view-layout.js';
import {
  createStrip, labelWidth, pinFits, pitchHeight, pitchSpans, planLoop, planStrip, railLabels, restPosition, stepLook, stretchLines,
  stripSizes, tilePlace, tilePlan, trackOffset, wasMoved,
} from '../view-strip.js';
import { checkModel } from './fixtures/fake-view.js';
import { fixtureTools } from './fixtures/models.js';
import { chartOf } from './fixtures/models-score.js';
import { fixtures as stripFixtures, REWRITTEN, STRIP_FIXTURE_NAMES } from './fixtures/models-strip.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Phones both ways up, with and without the browser's bars, tablets, a laptop.
const SIZES = ['360x640', '390x664', '390x844', '844x390', '640x360', '768x1024', '1024x768', '1440x900'];
// The smallest window the Layout answers for, small phones both ways up, one with every bar of its browser on show, and a
// large screen.
const MORE_SIZES = ['320x320', '320x568', '568x320', '375x553', '1920x1200'];
const PHONES = ['360x640', '390x664', '390x844', '844x390', '640x360', '320x568', '568x320', '375x553'];
const HANDS = ['both', 'right', 'left'];
const NAMES = ['letters', 'solfege'];
const LANES = ['R', 'L'];
const sizeOf = (text) => text.split('x').map(Number);

// The drawing of view-strip.js, restated: what the tests hold the plan against.
const RING = 5; // the block of the step that is due: 3 px of colour and a keyline of 2
const BAR_LINE = 3;
const RAIL_AFTER = 11; // from a bar line to its label
const RAIL_BEFORE = 8; // from a label to the bar line after it
const RAIL_GAP = 19; // from a label to the next
const HOLD_AFTER = 7;
const HOLD_BEFORE = 19;
const CLEAR = 6; // from a tile to the next one of its hand: the keyline of its block, 2 px, and 4 px of air
const TINY = 1e-6;

const tools = fixtureTools(songFrom(readFileSync(SONG_FILE)));

// A chart in a window of a size, in letters or in Do Re Mi: its Layout, its Display and the strip's plan of them. Each is made once.
const plans = new Map();
function plannedOf(chart, size, names = 'letters') {
  if (!plans.has(chart)) plans.set(chart, new Map());
  const made = plans.get(chart);
  const key = `${size}|${names}`;
  if (!made.has(key)) {
    const [width, height] = sizeOf(size);
    const layout = layoutFor(width, height, { ...chartFacts(chart), names });
    const display = buildDisplay(chart, layout, { names });
    made.set(key, { chart, layout, strip: layout.strip, display, plan: planStrip(display, layout.strip) });
  }
  return made.get(key);
}

// The same of the whole song for a choice of hands.
const planned = (size, hands, names) => plannedOf(tools.chart(hands), size, names);

// What the song has not: keys that are struck three to eleven times in a row, in runs that begin just before a bar line as well, and
// chords that come again on every beat; then bars with a strike or two, in which the harmonies have little room.
const BAR = 1920; // ticks
const times = (count, text) => Array(count).fill(text).join(' ');
const REPEATS = Object.freeze({
  key: [-5, false],
  chords: [
    ...['Db', 'Gb', 'Ab7', 'Db', 'Db', 'Gb', 'Ab7', 'Db', 'Dbmaj7', 'Bbm7', 'Ebm7', 'Ab7sus4', 'Dbmaj7', 'Bbm7', 'Ebm7', 'Ab7sus4']
      .map((name, bar) => [bar * BAR, name]),
    [12.75 * BAR, 'Ab7/C'], [14.75 * BAR, 'Ab7/C'],
  ].sort(([a], [b]) => a - b),
  R: times(2, [
    [3, 'F4'], [1, 'C5'], [4, 'Eb4'], [1, 'C5'], [5, 'Db5'], [1, 'C5'], [4, 'Ab5'], [1, 'C5'], [6, 'F4'], [1, 'C5'], [3, 'Db5'], [1, 'C5'],
    [4, 'Ab5'], [1, 'C5'], [7, 'F4'], [1, 'C5'], [1, 'F5'], [1, 'Gb5'], [1, 'C5'], [4, 'Ab5'], [1, 'C5'], [11, 'F4'], [1, 'C5'],
  ].map(([count, key]) => times(count, `${key}:6`)).join(' ')) + ' F5:96 Db5:96 Gb5:96 Eb5:96 F5:72 Eb5:24 Db5:96 Gb5:72 Eb5:24 Eb5:96',
  L: times(2, ['Db3+F3+Ab3', 'Gb3+Bb3+Db4', 'Ab2+Eb3+Gb3', 'Db3+F3+Ab3'].map((chord) => times(4, `${chord}:24`)).join(' ')) +
    ' Db3+Ab3:96 Bb2+F3:96 Eb3+Bb3:96 Ab2+Eb3:96 Db3+Ab3:72 C3:24 Bb2+F3:96 Eb3+Bb3:72 C3:24 Ab2+Eb3:96',
});
const repeats = Object.fromEntries(HANDS.map((hands) => [hands, chartOf(REPEATS, hands)]));

// The px all the names of a strike ask for, one to a row or, where its lane has not the rows for that, side by side: the lowest row is
// filled first.
function wholeWidth(names, { rows }, strip) {
  const abreast = Math.ceil(names.length / rows);
  const row = (from) => names.slice(from, from + abreast);
  const wide = (some) => some.reduce((sum, name) => sum + nameWidth(name) * strip.name, (some.length - 1) * stripSizes(strip).gap);
  return Math.ceil(Math.max(...names.filter((_, i) => i % abreast === 0).map((_, k) => wide(row(k * abreast)))));
}

const lane = (y, h, rows, context = false) => ({ y, h, rows, context });
// The strip of a phone held upright (390x664, both hands), written out, so that the arithmetic can be read.
const PHONE = Object.freeze({
  x: 0, y: 80, w: 390, h: 142, rail: 33, laneR: lane(33, 76, 3), laneL: lane(109, 29, 1), name: 25, row: 22.75, mark: 21, label: 26,
  slot: 26, tag: 35,
  nowX: 68, nowGap: 10, ahead: 308, gapCap: 5.25,
});
const hand = (keys, names, more = {}) => ({ keys, names, same: false, run: { index: 0, length: 1 }, holdTo: 0, ...more });
const px = (name) => nameWidth(name) * PHONE.name;

// The rules every rail keeps, whatever the song. Returns what it had to do: how many labels say less than they
// have to say, are missing, or reach over their bar line, and how far one inside a bar stands from its step (px).
function checkRail(display, strip, plan, where) {
  const { labels, lines, barOf } = plan;
  const whole = new Map(railLabels(display).map((label) => [`${label.bar}|${label.step}`, label]));
  const did = { less: 0, missing: 0, over: 0, early: 0, late: 0 };
  const barAt = (label) => (label.bar >= 0 ? label.bar : barOf[label.step]);
  labels.forEach((label, i) => {
    const what = `${where}: label ${i} (${label.letter}|${label.number}|${label.chord} at bar ${barAt(label)})`;
    const all = whole.get(`${label.bar}|${label.step}`);
    assert.ok(all, `${what}: nothing is to be said there`);
    whole.delete(`${label.bar}|${label.step}`);
    assert.equal(label.w, labelWidth(label, strip), `${what}: the room it is given`);
    const line = lines[barAt(label)];
    const next = lines[barAt(label) + 1];
    const before = labels[i - 1];
    if (before) {
      assert.ok(label.px >= before.px + before.w + RAIL_GAP, `${what}: ${label.px - before.px - before.w} px after the one before it`);
    }
    assert.ok(label.px >= line.px + RAIL_AFTER, `${what}: ${label.px - line.px} px after its bar line`);

    // It says nothing that is not so, and a letter always.
    assert.equal(label.letter, all.letter, `${what}: its rehearsal letter`);
    assert.ok(label.number === all.number || label.number === 0, `${what}: its number is ${all.number}`);
    assert.ok(label.chord === all.chord || label.chord === '', `${what}: its harmony is ${all.chord}`);
    if (label.bar < 0) assert.equal(label.chord, all.chord, `${what}: a change inside a bar`);
    if (label.px + label.w > next.px - RAIL_BEFORE) did.over += 1;

    // It says less only where all of it (and what follows it in its bar) does not fit: the harmony goes first, and beside
    // a rehearsal letter the number after it.
    if (label.number !== all.number || label.chord !== all.chord) {
      did.less += 1;
      const from = Math.max(line.px + RAIL_AFTER, before ? before.px + before.w + RAIL_GAP : -Infinity);
      const inside = labels.filter((one) => one.bar < 0 && barOf[one.step] === label.bar);
      const room = (one) =>
        next.px - RAIL_BEFORE - from - labelWidth(one, strip) - inside.reduce((sum, after) => sum + RAIL_GAP + after.w, 0);
      assert.ok(room(all) < 0, `${what}: there is room for the whole of it`);
      if (label.number !== all.number) {
        assert.ok(label.letter && !label.chord, `${what}: its number is left out for no letter, or before its harmony`);
        assert.ok(from > next.px || room({ ...all, chord: '' }) < 0, `${what}: there is room for its number`);
      }
      assert.ok(label.letter || label.number || label.chord, `${what}: an empty label`);
    }

    // Where it stands: a label at a bar line right after it, one inside a bar at its step, unless it has to make way.
    if (label.bar >= 0) {
      if (label.px > line.px + RAIL_AFTER) assert.equal(label.px, before.px + before.w + RAIL_GAP, `${what}: it waits for nothing`);
    } else {
      const own = Math.round(all.x * strip.slot);
      const after = labels[i + 1] && barAt(labels[i + 1]) === barAt(label) ? labels[i + 1].px - RAIL_GAP : next.px - RAIL_BEFORE;
      if (label.px > own) {
        const least = Math.max(line.px + RAIL_AFTER, before ? before.px + before.w + RAIL_GAP : -Infinity);
        assert.equal(label.px, least, `${what}: later than its step without need`);
        did.late = Math.max(did.late, label.px - own);
      } else if (label.px < own) {
        assert.ok(label.px + label.w >= after, `${what}: earlier than its step without need`);
        did.early = Math.max(did.early, own - label.px);
      }
    }
  });
  // What is not told at all: only of a bar in which nothing is struck, or one that a label runs over from end to end.
  for (const label of whole.values()) {
    did.missing += 1;
    const k = barAt(label);
    const bar = display.bars[k];
    const before = labels.filter((one) => barAt(one) < k).pop();
    const overtaken = Boolean(before) && before.px + before.w + RAIL_GAP > lines[k + 1].px;
    assert.equal(label.letter, '', `${where}: the rehearsal letter at bar ${k} is missing`);
    assert.ok(overtaken || bar.firstStep > bar.lastStep, `${where}: the label of bar ${k} is missing`);
  }
  return did;
}

// A Display with nothing in it but what a rail is made from: bars of so many slots, their strikes ([slots from the
// start of the bar, harmony]), a rehearsal letter where a section starts.
function railOf(bars, strip = PHONE) {
  const steps = [];
  const sections = [];
  let x = 0;
  const made = bars.map(({ slots, strikes = [], letter = '' }, index) => {
    if (letter) sections.push({ letter, barFrom: index, barTo: index });
    const bar = { x, number: index + 1, firstStep: steps.length, lastStep: steps.length + strikes.length - 1 };
    for (const [at, chord] of strikes) {
      steps.push({ x: x + at, R: hand([60], ['C']), L: null, chord, section: Math.max(0, sections.length - 1) });
    }
    x += slots;
    return bar;
  });
  const display = { chart: { steps }, steps, sections, bars: made, beats: [], length: x, contextStrikes: [] };
  const plan = planStrip(display, strip);
  const said = plan.labels.map((label) => [label.letter, label.number || '', label.chord].filter(Boolean).join(' '));
  return { display, plan, labels: plan.labels, lines: plan.lines, said, did: checkRail(display, strip, plan, said.join(', ')) };
}

// ------------------------------------------------------------------------------------------- the arithmetic

// What the three kinds of eyes make of a colour (linear RGB; protanopia and deuteranopia as simulated by Machado,
// Oliveira and Fernandes, 2009), and how far two colours then stand apart in OKLab, in hundredths.
const EYES = {
  usual: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
};

function apart(one, other, eyes) {
  const times = (matrix, vector) => matrix.map((row) => row.reduce((sum, value, i) => sum + value * vector[i], 0));
  const place = (hex) => {
    const linear = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const seen = times(eyes, linear).map((value) => Math.min(1, Math.max(0, value)));
    const cones = times([[0.4122, 0.5363, 0.0514], [0.2119, 0.6807, 0.1074], [0.0883, 0.2817, 0.63]], seen).map(Math.cbrt);
    return times([[0.2105, 0.7936, -0.0041], [1.978, -2.4286, 0.4506], [0.0259, 0.7828, -0.8087]], cones);
  };
  const [a, b] = [place(one), place(other)];
  return 100 * Math.hypot(...a.map((value, i) => value - b[i]));
}

test('the right hand, the left hand and a wrong key are three colours to every eye, in both themes', (t) => {
  const css = readFileSync(path.join(pianoDir, 'style.css'), 'utf8');
  const themes = { light: /:root \{([^}]*)\}/.exec(css)[1], dark: /:root\[data-theme="dark"\] \{([^}]*)\}/.exec(css)[1] };
  const least = [];
  for (const [theme, block] of Object.entries(themes)) {
    const token = (name) => new RegExp(`${name}: (#[0-9A-F]{6});`).exec(block)[1];
    const [right, left, wrong] = ['--brass', '--lh', '--bad'].map(token);
    for (const [kind, eyes] of Object.entries(EYES)) {
      const distances = [apart(right, wrong, eyes), apart(right, left, eyes), apart(left, wrong, eyes)].map(
        (value) => Math.round(value * 10) / 10,
      );
      assert.ok(
        Math.min(...distances) >= 25,
        `${theme}, ${kind}: right and wrong ${distances[0]}, right and left ${distances[1]}, left and wrong ${distances[2]}`,
      );
      least.push(`${theme} ${kind} ${distances.join(' / ')}`);
    }
  }
  t.diagnostic(`right to wrong / right to left / left to wrong: ${least.join('; ')}`);
});

test('the module touches nothing when it is imported, and its code reaches for nothing but its root', () => {
  assert.equal(typeof createStrip, 'function');
  const source = readFileSync(path.join(pianoDir, 'view-strip.js'), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
  for (const word of [
    'window', 'localStorage', 'sessionStorage', 'navigator', 'matchMedia', 'setTimeout', 'setInterval', 'requestAnimationFrame',
  ]) {
    assert.ok(!new RegExp(`\\b${word}\\b`).test(code), `view-strip.js uses ${word}`);
  }
  for (const word of [
    'getBoundingClientRect', 'offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight', 'getComputedStyle', 'focus(',
  ]) {
    assert.ok(!code.includes(word), `view-strip.js measures or focuses: ${word}`);
  }
  assert.deepEqual(code.match(/\bdocument\b/g) || [], [], 'the document is reached only through root.ownerDocument');
  const imports = [...code.matchAll(/from '([^']+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(imports, ['./view-data.js', './view-glyphs.js', './view-layout.js'], 'a part imports only the shared modules');
  const css = readFileSync(path.join(pianoDir, 'view-strip.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const rule of css.matchAll(/(^|\})\s*([^{}@]+)\{/g)) {
    for (const selector of rule[2].split(',')) {
      assert.match(selector.trim(), /^\.part-strip\b/, `a rule of view-strip.css outside the part: ${selector.trim()}`);
    }
  }
  assert.deepEqual(
    css.match(/@media[^{]*/g).map((query) => query.trim()), ['@media (prefers-reduced-motion: no-preference)'], 'no layout by media query',
  );
  assert.ok(!/url\(|@import|@font-face/.test(css), 'view-strip.css asks for no file');
});

test('stripSizes: what the strip derives from the Layout', () => {
  assert.deepEqual(stripSizes(PHONE), { gap: 7, hold: 7, dot: 8, cross: 9, count: 25, box: 25, mark: { R: 21, L: 21 }, past: 30, pin: 4 });
  // A lane that is only a band: its marks are as high as it allows.
  assert.deepEqual(stripSizes({ ...PHONE, laneL: lane(126, 12, 0) }).mark, { R: 21, L: 10 });
  assert.equal(stripSizes({ ...PHONE, laneL: lane(130, 4, 0) }).mark.L, 6, 'never under 6 px');
  // A wide past zone: full crosses, and the pinned mark far enough in for three of them (35 px wide under 21 px of
  // mark: 7 px more on each side) with 2 px of air.
  const wide = stripSizes({ ...PHONE, nowX: 167, tag: 40 });
  assert.deepEqual([wide.past, wide.cross, wide.pin], [124, 11, 9]);
  assert.equal(stripSizes({ ...PHONE, name: 34 }).count, 34, 'the count of a run is set as large as the names');

  for (const size of [...SIZES, ...MORE_SIZES]) {
    for (const hands of HANDS) {
      const { strip } = planned(size, hands);
      const sizes = stripSizes(strip);
      const where = `${size} ${hands}`;
      assert.ok(sizes.count >= MIN_TEXT, `${where}: a count of ${sizes.count} px`);
      assert.ok(3 * sizes.cross + 2 <= sizes.past, `${where}: three crosses do not fit behind the now-line`);
      assert.ok(sizes.pin >= 0 && sizes.pin + strip.mark <= sizes.past, `${where}: the pinned mark does not fit behind the now-line`);
      // Three crosses centred under the pinned mark: 2 px from the tag column, or in the middle of a zone too narrow for that.
      const row = 3 * sizes.cross + 2;
      const left = sizes.pin + (strip.mark - row) / 2;
      assert.ok(
        left >= Math.min(2, (sizes.past - row) / 2 - 1), `${where}: three crosses under the pinned mark, ${left} px from the tag column`,
      );
      assert.ok(
        left + row <= sizes.past + 1, `${where}: three crosses under the pinned mark, ${left + row - sizes.past} px over the now-line`,
      );
      for (const side of LANES) {
        const one = side === 'R' ? strip.laneR : strip.laneL;
        assert.ok(sizes.mark[side] <= Math.max(6, one.h - 2), `${where}: a mark higher than its lane`);
      }
      assert.ok(sizes.hold >= 5 && sizes.dot >= 6, `${where}: ${JSON.stringify(sizes)}`);
      // A letter of the rail has a frame of 2 px: a px of air at least between that and its capital, and 2 px of the
      // rail at least over and under it (the rail ends in a rule of 2 px).
      assert.ok(
        sizes.box >= 2 * 2 + 2 + strip.label * CAP_HEIGHT && sizes.box <= strip.rail - 6,
        `${where}: a block of ${sizes.box} px in a rail of ${strip.rail}`,
      );
    }
  }
});

test('pitchSpans and pitchHeight: a strike stands in its lane where its keys lie in the section', () => {
  const display = {
    sections: [{}, {}],
    steps: [
      { section: 0, R: { keys: [60, 64] }, L: null },
      { section: 0, R: { keys: [72] }, L: { keys: [36, 43] } },
      { section: 1, R: null, L: { keys: [40] } },
      { section: 7, R: { keys: [50] }, L: null },
    ],
  };
  assert.deepEqual(pitchSpans(display), [{ R: { low: 60, high: 72 }, L: { low: 36, high: 43 } }, { R: null, L: { low: 40, high: 40 } }]);
  const span = { low: 60, high: 72 };
  assert.equal(pitchHeight([72], span), 0, 'the highest key at the top');
  assert.equal(pitchHeight([60], span), 1, 'the lowest at the bottom');
  assert.ok(Math.abs(pitchHeight([60, 64], span) - 10 / 12) < TINY, 'a chord by the mean of its keys');
  assert.equal(pitchHeight([80], span), 0);
  assert.equal(pitchHeight([40], span), 1);
  assert.equal(pitchHeight([66], null), 0.5);
  assert.equal(pitchHeight([40], { low: 40, high: 40 }), 0.5, 'a stretch of one key: half way');
  assert.equal(pitchHeight([], span), 0.5);
});

test('tilePlan: names from the top key down, side by side where the rows do not do, pips for the keys that are not named', () => {
  const three = PHONE.laneR;
  const one = PHONE.laneL;
  const plain = { more: 0, pips: 0, pip: 0, tight: false, run: 0, big: false };
  const box = (width, rows) => ({ w: Math.ceil(width), h: rows * PHONE.row, block: Math.ceil(width) });
  const GAP = 7; // between two names side by side
  const row = (...names) => names.reduce((sum, name) => sum + px(name), (names.length - 1) * GAP);

  assert.deepEqual(tilePlan(hand([70], ['Bb']), three, PHONE), { kind: 'names', rows: [['Bb']], ...plain, ...box(px('Bb'), 1) });
  assert.deepEqual(tilePlan(hand([61, 65, 70], ['Db', 'F', 'Bb']), three, PHONE), {
    kind: 'names', rows: [['Bb'], ['F'], ['Db']], ...plain, ...box(Math.max(px('Bb'), px('Db')), 3),
  });

  // Four keys in three rows: two to a row, low to high, as the flags over the keys stand. All of them are named.
  const four = hand([58, 61, 65, 68], ['Bb', 'Db', 'F', 'Ab']);
  const abreast = { kind: 'names', rows: [['F', 'Ab'], ['Bb', 'Db']], ...plain, ...box(Math.max(row('F', 'Ab'), row('Bb', 'Db')), 2) };
  assert.deepEqual(tilePlan(four, three, PHONE), abreast);
  assert.deepEqual(
    tilePlan(four, three, PHONE, abreast.w + CLEAR), abreast, 'the keyline of its block and 4 px of air before the next tile are enough',
  );
  // The next strike is nearer: a name to a row, the highest and the lowest among them, and a pip for the key between
  // that has none.
  const near = tilePlan(four, three, PHONE, abreast.w + CLEAR - 1);
  assert.deepEqual(near, { kind: 'names', rows: [['Ab'], ['F'], ['Bb']], ...plain, more: 1, pips: 1, pip: 7, ...box(px('Bb') + 3 + 7, 3) });
  // Nearer still: the pips stand closer to the next tile than they should, and are no part of the block.
  const close = tilePlan(four, three, PHONE, 28);
  assert.deepEqual(
    [close.rows, close.pips, close.tight, close.block, close.w], [near.rows, 1, true, Math.ceil(px('Ab')), Math.ceil(px('Bb') + 3 + 3)],
  );
  // Five keys: the lowest row is filled first.
  const five = tilePlan(hand([48, 52, 55, 58, 61], ['C', 'E', 'G', 'Bb', 'Db']), three, PHONE);
  assert.deepEqual([five.rows, five.more], [[['Db'], ['G', 'Bb'], ['C', 'E']], 0]);

  // A lane of one row: the whole chord in it; the highest and the lowest name and pips; the lowest alone.
  const chord = hand([58, 61, 65], ['Bb', 'Db', 'F']);
  assert.deepEqual(tilePlan(chord, one, PHONE), { kind: 'names', rows: [['Bb', 'Db', 'F']], ...plain, ...box(row('Bb', 'Db', 'F'), 1) });
  const ends = tilePlan(chord, one, PHONE, 60);
  assert.deepEqual([ends.rows, ends.more, ends.pips, ends.pip, ends.tight], [[['Bb', 'F']], 1, 1, 7, false]);
  // The pips beside the two end before the next tile, or the higher name gives way as well.
  const both = Math.ceil(row('Bb', 'F'));
  const barely = tilePlan(chord, one, PHONE, both + CLEAR + 1);
  assert.deepEqual([barely.rows, barely.pips, barely.block, barely.w], [[['Bb', 'F']], 1, both, both + CLEAR]);
  assert.deepEqual(tilePlan(chord, one, PHONE, both + CLEAR).rows, [['Bb']]);
  const alone = tilePlan(chord, one, PHONE, 38);
  assert.deepEqual([alone.rows, alone.more, alone.pips, alone.pip], [[['Bb']], 2, 2, 7]);
  const six = tilePlan(hand([48, 52, 55, 58, 60, 64], ['C', 'E', 'G', 'Bb', 'C', 'E']), one, PHONE, 60);
  assert.deepEqual([six.rows, six.more, six.pips, six.pip], [[['C', 'E']], 4, 4, 3], 'four keys without a name');
  assert.equal(
    tilePlan(hand([48, 52, 55, 58, 60, 64], ['C', 'E', 'G', 'Bb', 'C', 'E']), one, PHONE, 30).pips, 4, 'more than four are not told apart',
  );

  // Whatever the chord, the lane and the room: no key goes unsaid, and with two rows or more the highest and the lowest
  // are named. A block keeps clear of the next tile wherever a single name does.
  const names = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  for (let size = 1; size <= 6; size++) {
    for (let rows = 1; rows <= 4; rows++) {
      for (let room = 24; room <= 200; room += 4) {
        const keys = Array.from({ length: size }, (_, i) => 60 + 2 * i);
        const said = keys.map((key) => names[key % 12]);
        const plan = tilePlan(hand(keys, said), lane(33, rows * PHONE.row + 8, rows), PHONE, room);
        const where = `${size} keys in ${rows} rows and ${room} px: ${JSON.stringify(plan)}`;
        const shown = plan.rows.flat();
        assert.ok(plan.rows.length <= rows && shown.length + plan.more === size && plan.pips === Math.min(4, plan.more), where);
        assert.equal(plan.rows[plan.rows.length - 1][0], said[0], `the lowest name goes: ${where}`);
        if (rows > 1) assert.equal(plan.rows[0][plan.rows[0].length - 1], said[size - 1], `the highest name goes: ${where}`);
        const single = Math.ceil(Math.max(...shown.map(px)));
        assert.ok(plan.block + CLEAR <= room || plan.block <= single, `it lies in the next tile: ${where}`);
        assert.ok(plan.w >= plan.block && (plan.tight || plan.w === plan.block), where);
        assert.deepEqual(plan.rows.toReversed().flat(), said.filter((name) => shown.includes(name)), `from the lowest up: ${where}`);
      }
    }
  }

  // The same again: a slash in the box of the names, which it has too, for when it is the hand's next strike.
  assert.deepEqual(tilePlan(hand([70], ['Bb'], { same: true }), three, PHONE), {
    ...tilePlan(hand([70], ['Bb']), three, PHONE), kind: 'slash',
  });
  const big = tilePlan(hand([61, 65, 70], ['Db', 'F', 'Bb'], { same: true }), three, PHONE);
  assert.deepEqual(big, { ...tilePlan(hand([61, 65, 70], ['Db', 'F', 'Bb']), three, PHONE), kind: 'slash', big: true });
  assert.equal(
    tilePlan(hand([61, 65, 70], ['Db', 'F', 'Bb'], { same: true }), one, PHONE).big, false, 'in one row every slash is the small one',
  );

  // No room for names at all.
  assert.deepEqual(tilePlan(chord, lane(126, 12, 0), PHONE), { kind: 'dot', rows: [], ...plain, w: 8, h: 8, block: 8 });
  assert.deepEqual(tilePlan(hand([70], ['Bb'], { same: true }), lane(126, 9, 0), PHONE), {
    kind: 'dot', rows: [], ...plain, w: 5, h: 5, block: 5,
  });

  // The count of a run: this strike and the ones that repeat it, from three on, and only where the names are.
  const run = (index, length, more = {}) => tilePlan(hand([70], ['Bb'], { run: { index, length }, ...more }), three, PHONE).run;
  assert.deepEqual([run(0, 1), run(0, 2), run(0, 3), run(0, 11), run(2, 6), run(4, 6)], [0, 0, 3, 11, 4, 0]);
  assert.equal(run(0, 6, { same: true }), 0);
});

test('tilePlace: by pitch between the top and the bottom of the lane, the count where its capitals have room', () => {
  const three = PHONE.laneR;
  const names = (rows, run = 0) => ({ kind: 'names', run, h: rows * PHONE.row });
  const none = { runAt: '', runY: 0, runNear: false };
  assert.equal(STRIP_LANE_PAD, 6);
  assert.deepEqual(tilePlace(names(3), three, PHONE, 0), { top: 36, ...none });
  assert.deepEqual(tilePlace(names(3), three, PHONE, 1), { top: 38, ...none });
  assert.deepEqual(tilePlace(names(1), three, PHONE, 0), { top: 36, ...none });
  assert.deepEqual(tilePlace(names(1), three, PHONE, 0.5), { top: 60, ...none });
  assert.deepEqual(tilePlace(names(1), three, PHONE, 1), { top: 83, ...none });
  assert.deepEqual(
    tilePlace({ kind: 'dot', run: 0, h: 8 }, lane(126, 12, 0), PHONE, 0.3), { top: 128, ...none }, 'a dot in the middle of its band',
  );

  // The capitals of the count are 18 px high (0.72 of 25). Six px from the names where the lane has them.
  assert.equal(CAP_HEIGHT * 25, 18);
  assert.deepEqual(tilePlace(names(1, 6), three, PHONE, 0), { top: 36, runAt: 'below', runY: 22.75 + 6 + 9, runNear: false });
  assert.deepEqual(tilePlace(names(1, 6), three, PHONE, 0.5), { top: 60, runAt: 'below', runY: 22.75 + 6 + 9, runNear: false });
  assert.deepEqual(tilePlace(names(1, 6), three, PHONE, 1), { top: 83, runAt: 'above', runY: -6 - 9, runNear: false });
  assert.deepEqual(tilePlace(names(2, 3), three, PHONE, 0), { top: 36, runAt: 'below', runY: 45.5 + 6 + 9, runNear: false });
  assert.deepEqual(
    tilePlace(names(2, 3), three, PHONE, 0.5), { top: 48, ...none }, 'two names in the middle of three rows: no room either way',
  );
  assert.deepEqual(tilePlace(names(3, 3), three, PHONE, 0), { top: 36, ...none }, 'a stack that fills the lane');
  // Not six px, but two: the count is written, and hides while its step is due.
  const low = { ...PHONE, row: 20.25 };
  assert.deepEqual(tilePlace({ kind: 'names', run: 4, h: 20.25 }, lane(0, 68, 3), low, 0.5), {
    top: 24, runAt: 'below', runY: 20.25 + 2 + 9, runNear: true,
  });
  assert.deepEqual(tilePlace({ kind: 'names', run: 4, h: 20.25 }, lane(0, 64, 3), low, 0.55), {
    top: 24, runAt: 'above', runY: -2 - 9, runNear: true,
  });
  assert.deepEqual(tilePlace({ kind: 'names', run: 4, h: 20.25 }, lane(0, 58, 3), low, 0.5), { top: 19, ...none });
});

test('labelWidth: the room a rail label is given', () => {
  const box = stripSizes(PHONE).box;
  assert.equal(labelWidth({ letter: '', number: 0, chord: '' }, PHONE), 0);
  const number = labelWidth({ letter: '', number: 5, chord: '' }, PHONE);
  const chord = labelWidth({ letter: '', number: 0, chord: 'Bbm' }, PHONE);
  assert.equal(number, box, 'one figure in its box');
  assert.ok(labelWidth({ letter: '', number: 92, chord: '' }, PHONE) > number, 'two figures make the box wider');
  assert.ok(Math.abs(labelWidth({ letter: '', number: 5, chord: 'Bbm' }, PHONE) - (number + 5 + chord)) <= 1);
  const letter = labelWidth({ letter: 'B', number: 0, chord: '' }, PHONE);
  assert.ok(letter >= box, 'a rehearsal letter in a box of its own');
  assert.ok(Math.abs(labelWidth({ letter: 'B', number: 5, chord: 'Bbm' }, PHONE) - (letter + 5 + number + 5 + chord)) <= 1);
  const widths = ['F', 'Db', 'Bbm', 'Cdim', 'Bbm/F'].map((symbol) => labelWidth({ letter: '', number: 0, chord: symbol }, PHONE));
  assert.deepEqual([...widths].sort((a, b) => a - b), widths, `longer symbols are wider: ${widths}`);
  assert.ok(labelWidth({ letter: '', number: 0, chord: 'Bbm' }, { ...PHONE, label: 31 }) > chord, 'and larger labels');
  // Syllables: longer than a letter, their signs as wide as the signs of the letters.
  const symbols = ['Si', 'Sib', 'Solsus4', 'Solbsus4', 'B', 'Bb'];
  const [si, sib, sol, solb, plain, flat] = symbols.map((symbol) => labelWidth({ letter: '', number: 0, chord: symbol }, PHONE));
  const sign = flat - plain;
  assert.ok(si < sib && sol < solb && Math.abs(sib - si - sign) <= 1 && Math.abs(solb - sol - sign) <= 1, `${[si, sib, sol, solb, sign]}`);
});

test('the rail: where labels stand, what they leave out where a bar is short, and what waits for what', () => {
  const wide = (letter, number, chord) => labelWidth({ letter, number, chord }, PHONE);
  const none = { less: 0, missing: 0, over: 0, early: 0, late: 0 };

  // Room for all: the label of the bar after its line, the change of harmony at its step.
  const plain = railOf([{ slots: 10, strikes: [[0, 'F'], [4, 'Bbm']], letter: 'A' }, { slots: 10, strikes: [[0, 'Bbm']] }]);
  assert.deepEqual(plain.said, ['A 1 F', 'Bbm', '2 Bbm'], 'a harmony that holds on is written again where there is room');
  assert.deepEqual(plain.labels.map((label) => label.px), [plain.lines[0].px + 11, 4 * 26, plain.lines[1].px + 11]);
  assert.deepEqual(plain.did, none);

  // A change of harmony stands after a long label before it, and before a bar line that would run through it.
  const late = railOf([{ slots: 10, strikes: [[0, 'Ebm7b5'], [2, 'F']] }]);
  assert.deepEqual([late.said, late.labels[1].px], [['1 Ebm7b5', 'F'], late.lines[0].px + 11 + wide('', 1, 'Ebm7b5') + 19]);
  const early = railOf([{ slots: 10, strikes: [[0, 'F'], [9, 'Bbm/F']] }, { slots: 10, strikes: [[0, 'F']] }]);
  assert.equal(early.labels[1].px + early.labels[1].w, early.lines[1].px - 8);
  assert.ok(early.labels[1].px < 9 * 26 && early.labels[1].px + early.labels[1].w > 9 * 26, 'and still over its step');

  // Two changes late in a bar that just holds all three: both make way, and nothing is left out.
  const need = wide('', 1, 'Eb') + 19 + wide('', 0, 'N.C.') + 19 + wide('', 0, 'Bbm/F');
  const slots = Math.ceil((need + 19) / 26);
  const tight = railOf([
    { slots, strikes: [[0, 'Eb'], [slots - 4, 'N.C.'], [slots - 2, 'Bbm/F']] }, { slots: 10, strikes: [[0, 'Bbm/F']] },
  ]);
  assert.deepEqual(tight.said, ['1 Eb', 'N.C.', 'Bbm/F', '2 Bbm/F']);
  assert.ok(tight.did.early > 26 && tight.did.over === 0 && tight.did.less === 0, JSON.stringify(tight.did));

  // Too short for all of it: the harmony goes first, beside a letter the number after it. Never a letter.
  const short = railOf([
    { slots: 10, strikes: [[0, 'Bbm']] }, { slots: 3, strikes: [[0, 'Bbm']] }, { slots: 3, strikes: [[0, 'F/A']] },
    { slots: 3, strikes: [[0, 'Bbm']] }, { slots: 3, strikes: [[0, 'Bbm']], letter: 'B' }, { slots: 5, strikes: [[0, 'Db']], letter: 'C' },
    { slots: 10, strikes: [[0, 'Db']] },
  ]);
  assert.deepEqual(short.said, ['1 Bbm', '2', '3', '4', 'B 5', 'C 6 Db', '7 Db'], 'what a bar of three slots has room for');
  assert.equal(short.did.over, 0);

  // Long rests are squeezed together: the bars in which nothing is struck keep a number only where it fits.
  const rest = railOf([
    { slots: 10, strikes: [[0, 'F']] }, { slots: 2.5 }, { slots: 1 }, { slots: 1 }, { slots: 6 }, { slots: 1, letter: 'B' }, { slots: 1 },
    { slots: 10, strikes: [[0, 'F']] },
  ]);
  assert.deepEqual(rest.said, ['1 F', '2', '5 F', 'B', '8 F']);

  // A change of harmony has no shorter form: in a bar too narrow for it, it runs on over the next line, and the label
  // after it waits.
  const over = railOf([
    { slots: 3, strikes: [[0, 'F'], [1.5, 'Ebm7b5']] },
    { slots: 1 }, { slots: 10, strikes: [[0, 'F']] }, { slots: 10, strikes: [[0, 'F']] },
  ]);
  assert.deepEqual(over.said, ['1', 'Ebm7b5', '3 F', '4 F']);
  assert.equal(over.labels[2].px, over.labels[1].px + over.labels[1].w + 19);
  assert.equal(over.labels[3].px, over.lines[3].px + 11, 'and the one after that stands where it belongs');
  // Run over from end to end: that bar says only its letter, and its harmony is told where the next label is.
  const lost = railOf([
    { slots: 3, strikes: [[0, 'F'], [1.5, 'Gb7sus4/Db']] },
    { slots: 1.5, strikes: [[0, 'F']] }, { slots: 1.5, strikes: [[0, 'Ab']], letter: 'B' }, { slots: 10, strikes: [[0, 'Ab']] },
  ]);
  assert.deepEqual(lost.said, ['1', 'Gb7sus4/Db', 'B', '4 Ab']);
  // A harmony longer than every bar of the song: each bar has its number. And with a second one inside every bar, no
  // number stands over a bar that is not its own.
  const names = ['Ebm7b5/Db', 'Gb7sus4/Db', 'Bbm7b5/Ab', 'Dbmaj9/F', 'Ab7sus4/Eb'];
  const numbered = railOf(Array.from({ length: 60 }, (_, i) => ({ slots: 4.75, strikes: [[0, names[i % 5]]] })));
  assert.deepEqual([numbered.said, numbered.did.over], [Array.from({ length: 60 }, (_, i) => String(i + 1)), 0]);
  const long = railOf(Array.from({ length: 60 }, (_, i) => ({ slots: 4.75, strikes: [[0, names[i % 5]], [2, names[(i + 1) % 5]]] })));
  for (const { bar, px: at } of long.labels) assert.ok(bar < 0 || at <= long.lines[bar + 1].px, `the number of bar ${bar} stands after it`);
  assert.ok(
    long.labels.length >= 60 && long.did.over > 20, `${long.labels.length} labels for 60 bars, ${long.did.over} of them over a line`,
  );

  // Any song: the rules hold for rails made at random (always the same ones).
  let seed = 7;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const symbols = [...names, 'C', 'F', 'Bbm', 'Db', 'N.C.', 'F/A', 'Eb', 'Fm', 'Ebm7', 'Abdim'];
  const seen = { less: 0, missing: 0, over: 0, early: 0, late: 0 };
  for (let round = 0; round < 300; round++) {
    const bars = Array.from({ length: 24 }, () => {
      const strikes = [];
      for (let at = 0; random() < 0.7 && at < 8; at += 1 + Math.floor(random() * 4)) {
        strikes.push([at, symbols[Math.floor(random() * symbols.length)]]);
      }
      const width = strikes.length ? strikes[strikes.length - 1][0] + 1.5 + random() * 4 : random() * 4;
      return { slots: width, strikes, letter: random() < 0.15 ? 'ABCDEFGH'[Math.floor(random() * 8)] : '' };
    });
    const { did } = railOf(bars, round % 2 ? PHONE : { ...PHONE, label: 31, rail: 36 });
    for (const key of Object.keys(seen)) seen[key] += did[key] ? 1 : 0;
  }
  for (const [key, count] of Object.entries(seen)) assert.ok(count > 100, `the made-up rails hardly ever tried "${key}" (${count} of 300)`);
});

test('stepLook: how a step is drawn for a state of play', () => {
  const result = (status, wrong = 0) => ({ status, wrong });
  const results = [
    result('hit'), result('early', 1), result('late'), result('miss', 2), result('skipped'), result('unconfirmed', 9), result('pending'),
    result('pending'),
  ];
  const practice = { step: 6, range: { from: 1, to: 7 }, results };
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7, 8].map((index) => stepLook(practice, index)),
    ['dim gone', 'v s-early w1', 'v s-late', 'v s-miss w2', 'v s-skipped', 'v s-unconfirmed w4', 'due', '', 'dim'],
  );
  assert.equal(stepLook({ step: 3, range: { from: 0, to: 7 }, results }, 0), 'v s-hit');
  // Only listened to, or judged by nobody yet: gone by without a verdict.
  const heard = { step: 4, range: { from: 0, to: 7 }, results: results.map(() => result('pending')) };
  assert.deepEqual([0, 3, 4, 5].map((index) => stepLook(heard, index)), ['dim gone', 'dim gone', 'due', '']);
  // Played through: play stands after the last step.
  assert.deepEqual(
    [5, 7].map((index) => stepLook({ step: 8, range: { from: 0, to: 7 }, results }, index)), ['v s-unconfirmed w4', 'dim gone'],
  );
  assert.equal(stepLook({ step: 2, range: null, results }, 5), '', 'without a stretch nothing is outside it');
  assert.equal(stepLook({ step: 2, range: null, results: [] }, 0), 'dim gone', 'a step without a result');
  for (const status of Object.keys(STATUS_ICON)) {
    assert.equal(stepLook({ step: 1, range: null, results: [result(status)] }, 0), `v s-${status}`);
  }
});

// ------------------------------------------------------------------------------------------- a whole song

test('railLabels: every bar is numbered, every section lettered, every change of harmony told', () => {
  for (const hands of HANDS) {
    const { display } = planned('390x664', hands);
    const labels = railLabels(display);
    const atBars = labels.filter((label) => label.bar >= 0);
    const inside = labels.filter((label) => label.bar < 0);
    assert.equal(atBars.length, display.bars.length, `${hands}: a label for every bar`);
    atBars.forEach((label, index) => {
      const bar = display.bars[label.bar];
      assert.equal(label.bar, index);
      assert.equal(label.x, bar.x);
      assert.equal(label.number, Math.max(0, bar.number), `${hands}: the number of bar ${index}`);
      assert.equal(label.step, bar.firstStep);
      if (bar.firstStep <= bar.lastStep) {
        assert.equal(label.chord, display.steps[bar.firstStep].chord, `${hands}: the harmony at bar ${index}`);
      }
    });
    assert.equal(atBars[0].number, 0, 'the pickup bar has no number');
    const lettered = labels.filter((label) => label.letter);
    assert.deepEqual(
      lettered.map((label) => label.letter), display.sections.map((section) => section.letter), `${hands}: the rehearsal letters`,
    );
    lettered.forEach((label, index) =>
      assert.equal(label.bar, display.sections[index].barFrom, `${hands}: letter ${label.letter} stands where its section starts`),
    );
    for (const label of inside) {
      assert.deepEqual([label.letter, label.number], ['', 0]);
      assert.equal(label.x, display.steps[label.step].x);
      assert.notEqual(display.steps[label.step].chord, display.steps[label.step - 1].chord);
      assert.equal(display.steps[label.step].bar, display.steps[label.step - 1].bar, 'a change inside a bar');
    }
    for (let i = 1; i < labels.length; i++) assert.ok(labels[i].x >= labels[i - 1].x, `${hands}: the labels in the order they pass`);
    // Read from the rail alone, the harmony of every step is the one the chart gives it.
    let at = -1;
    display.steps.forEach((step, index) => {
      while (at + 1 < labels.length && labels[at + 1].step <= index) at += 1;
      let told = at;
      while (told >= 0 && !labels[told].chord) told -= 1;
      if (step.chord) assert.equal(told >= 0 ? labels[told].chord : '', step.chord, `${hands}: the harmony over step ${index}`);
    });
    // Counted in the MIDI file: 75 bars, 90 changes of harmony that are not at a bar line, ten parts.
    if (hands === 'both') assert.deepEqual([labels.length, inside.length, lettered.length], [165, 90, 10]);
  }
});

// Holds the plans of the song and of the piece with what that has not against all they promise, at every size and for each choice of
// hands. Returns what was seen on the way, how close things came, and how many chords of the song have not a name for every key.
function holdPlans(names) {
  const least = { room: Infinity, countGap: Infinity, line: Infinity, smallLine: Infinity };
  const seen = {
    tiles: 0, names: 0, slashes: 0, dots: 0, abreast: 0, pipped: 0, tight: 0, counts: 0, near: 0, back: 0, holds: 0, lines: 0, labels: 0,
    shortened: 0,
    silent: 0, context: 0,
  };
  const cut = new Map(); // size and hands -> how many chords have not a name for every key
  for (const size of [...SIZES, ...MORE_SIZES]) {
    for (const [hands, chart] of [...HANDS.map((one) => [one, tools.chart(one)]), ...HANDS.map((one) => [one, repeats[one]])]) {
      const { strip, display, plan } = plannedOf(chart, size, names);
      const where = `${size} ${hands}${chart === repeats[hands] ? ', repeats' : ''}`;
      const { slot } = strip;
      const at = (x) => Math.round(x * slot);
      const steps = display.steps;
      const capitals = CAP_HEIGHT * Math.max(MIN_TEXT, strip.name);
      assert.equal(plan.tiles.length, steps.length, where);

      const nextOf = { R: Infinity, L: Infinity };
      const later = { R: null, L: null };
      for (let i = steps.length - 1; i >= 0; i--) {
        const tile = plan.tiles[i];
        assert.equal(tile.px, at(steps[i].x), `${where}: step ${i} stands at its place on the axis`);
        assert.equal(tile.rolled, Boolean(display.chart.steps[i].rolled), `${where}: step ${i}: whether it is rolled`);
        if (i + 1 < steps.length) assert.ok(plan.tiles[i + 1].px > tile.px, `${where}: steps ${i} and ${i + 1} at one place`);
        let widest = 0;
        for (const side of LANES) {
          const view = steps[i][side];
          const one = side === 'R' ? strip.laneR : strip.laneL;
          const drawn = tile[side];
          assert.equal(Boolean(drawn), Boolean(view) && !one.context, `${where}: step ${i} ${side}`);
          if (!drawn) continue;
          const what = `${where}: step ${i} ${side}`;
          seen.tiles += 1;
          widest = Math.max(widest, drawn.w);
          const room = nextOf[side] - tile.px;
          nextOf[side] = tile.px;
          // What it shows is what the Display says is struck there.
          if (one.rows < 1) {
            assert.deepEqual([drawn.kind, drawn.rows, drawn.more, drawn.pips], ['dot', [], 0, 0], what);
            seen.dots += 1;
          } else {
            // A slash has its names too, for when it is the next strike of its hand.
            assert.deepEqual([drawn.kind, drawn.big], [view.same ? 'slash' : 'names', Boolean(view.same) && drawn.rows.length > 1], what);
            const said = drawn.rows.toReversed().flat();
            let from = 0;
            for (const name of said) {
              from = view.names.indexOf(name, from) + 1;
              assert.ok(from > 0, `${what}: ${name} is none of its keys, or not in its place among them`);
            }
            assert.equal(said[0], view.names[0], `${what}: its lowest key is not named`);
            if (one.rows > 1) {
              assert.equal(said[said.length - 1], view.names[view.names.length - 1], `${what}: its highest key is not named`);
            }
            assert.equal(said.length + drawn.more, view.keys.length, `${what}: every key is named or counted`);
            assert.ok(drawn.rows.length <= one.rows && drawn.pips === Math.min(4, drawn.more) && (!drawn.pips || drawn.pip >= 3), what);
            if (view.same) seen.slashes += 1;
            else seen.names += said.length;
            if (drawn.rows.some((row) => row.length > 1)) seen.abreast += 1;
            if (drawn.more) {
              seen.pipped += 1;
              cut.set(where, (cut.get(where) || 0) + 1);
              assert.ok(wholeWidth(view.names, one, strip) + CLEAR > room, `${what}: there is room for all its names in ${room} px`);
            }
            if (drawn.tight) seen.tight += 1;
            const left = view.run.length - view.run.index;
            assert.equal(drawn.run, left >= 3 && !view.same ? left : 0, `${what}: the count of its run`);
          }
          // Where it stands: inside its lane, and short of the next tile of its hand by a keyline and a px.
          assert.ok(
            drawn.top >= one.y && drawn.top + drawn.h <= one.y + one.h + 0.5, `${what}: outside its lane (${drawn.top}, ${drawn.h})`,
          );
          if (drawn.kind !== 'dot') {
            assert.ok(drawn.top >= one.y + 2.5 && drawn.top + drawn.h <= one.y + one.h - 2.5 + 0.5, `${what}: in the padding of its lane`);
          }
          assert.equal(drawn.cy, drawn.top + drawn.h / 2);
          assert.ok(
            drawn.block + CLEAR <= room && drawn.w < room,
            `${what}: ${drawn.block} px of names, ${drawn.w} with its pips, the next tile ${room} px on`,
          );
          const over = Math.max(names === 'solfege' ? 2 : 0, Math.min(3, room - drawn.block - CLEAR));
          assert.equal(drawn.over, over, `${what}: how far its block may reach`);
          assert.ok(tile.wide >= (drawn.runAt ? Math.max(tile.w, 25 - drawn.runBack) : tile.w), `${what}: how far it reaches in all`);
          least.room = Math.min(least.room, room - drawn.block);
          if (drawn.runAt) {
            const middle = drawn.top + drawn.runY;
            const gap = drawn.runAt === 'below' ? middle - capitals / 2 - (drawn.top + drawn.h) : drawn.top - (middle + capitals / 2);
            assert.ok(Math.abs(gap - (drawn.runNear ? 2 : 6)) < TINY, `${what}: the count ${gap} px from its names`);
            assert.ok(
              middle - capitals / 2 >= one.y + 1 - TINY && middle + capitals / 2 <= one.y + one.h - 1 + TINY,
              `${what}: the count leaves its lane`,
            );
            least.countGap = Math.min(least.countGap, gap);
            seen.counts += 1;
            if (drawn.runNear) seen.near += 1;
            if (drawn.runBack) seen.back += 1;
          } else {
            assert.deepEqual([drawn.runY, drawn.runNear, drawn.runBack], [0, false, 0], what);
          }
          // The count of the next strike keeps out of the block of this one, which is drawn while it is due.
          const after = later[side];
          if (after && after.runAt) {
            const middle = after.top + after.runY;
            const level = middle + capitals / 2 > drawn.top - RING && middle - capitals / 2 < drawn.top + drawn.h + RING;
            const between = tile.px + room - after.runBack - (tile.px + drawn.block + drawn.over + 2);
            assert.ok(!level || between >= 0, `${what}: the count after it lies ${-between} px in its block`);
          }
          later[side] = drawn;
        }
        assert.equal(tile.w, widest, `${where}: step ${i}: the width of its widest tile`);
      }

      // Bar lines: one for each bar and one that closes the sheet; before their downbeat, after the last name.
      assert.equal(plan.lines.length, display.bars.length + 1, where);
      const starts = new Set(display.sections.map((section) => section.barFrom));
      let passed = 0; // steps before the line
      const ends = { R: -Infinity, L: -Infinity }; // of the names each hand has last before it
      const reach = { R: -Infinity, L: -Infinity }; // with their pips, where those stand on the corner of the block
      plan.lines.forEach((line, k) => {
        const bar = display.bars[k];
        const next = plan.lines[k + 1];
        seen.lines += 1;
        for (; passed < steps.length && plan.tiles[passed].px < line.px; passed++) {
          for (const side of LANES) {
            if (!plan.tiles[passed][side]) continue;
            ends[side] = plan.tiles[passed].px + plan.tiles[passed][side].block;
            reach[side] = plan.tiles[passed].px + plan.tiles[passed][side].w;
          }
        }
        const which = SIZES.includes(size) ? 'line' : 'smallLine';
        least[which] = Math.min(least[which], line.px - Math.max(ends.R, ends.L));
        if (!bar) {
          assert.deepEqual(
            [line.final, line.x, line.w, line.section], [true, display.length, 0, false], `${where}: the line that closes the sheet`,
          );
          assert.ok(line.px > Math.max(reach.R, reach.L) + RING && line.px >= at(display.length) - strip.nowGap - 2, where);
          return;
        }
        assert.deepEqual([line.final, line.x, line.section], [false, bar.x, k > 0 && starts.has(k)], `${where}: line ${k}`);
        assert.equal(line.w, next.px - line.px, `${where}: line ${k} reaches to the next`);
        assert.ok(line.w >= 0, `${where}: line ${k} lies after line ${k + 1}`);
        assert.equal(
          line.step, Math.max(0, Math.min(bar.firstStep, steps.length - 1)), `${where}: a tap on bar ${k} seeks to its first step`,
        );
        const filled = bar.firstStep <= bar.lastStep;
        const behind = Math.max(at(bar.x) - strip.nowGap - 2, Math.max(reach.R, reach.L) + 4); // it makes way for the names of both hands
        if (filled) {
          const first = plan.tiles[bar.firstStep];
          assert.ok(line.px + BAR_LINE + RING <= first.px, `${where}: line ${k} lies in the block of its first step`);
          for (let i = bar.firstStep; i <= bar.lastStep; i++) assert.equal(plan.barOf[i], k, `${where}: the bar of step ${i}`);
          assert.equal(line.px, Math.min(behind, first.px - RING - BAR_LINE), `${where}: line ${k}`);
        } else {
          assert.equal(line.px, Math.min(behind, next.px), `${where}: line ${k} of an empty bar`);
        }
      });

      // Beat lines: only inside the sheet.
      assert.equal(plan.beats.length, display.beats.filter((beat) => beat.x < display.length).length, where);
      for (const beat of plan.beats) assert.ok(beat.px <= at(display.length) - 5, `${where}: a beat line after the end`);

      // Rail labels: every one is there, in the room of its own bar, near its step. (Only in a window narrower than the
      // phones of SIZES is a bar with nothing in it too short for its number, and one with a change inside for its harmony.)
      const rail = checkRail(display, strip, plan, where);
      seen.labels += plan.labels.length;
      seen.shortened += rail.less;
      if (sizeOf(size)[0] >= 360) {
        assert.deepEqual([rail.missing, rail.over], [0, 0], `${where}: labels that are missing, and that run over their bar line`);
      }
      assert.ok(rail.over <= (names === 'solfege' ? 2 : 1), `${where}: ${rail.over} labels run over their bar line`);
      // In bar 57 the harmony changes a beat after a letter, a number and a harmony: in syllables it stands half a beat late there.
      assert.ok(rail.early < 1.75 * slot && rail.late < (names === 'solfege' ? 2.5 : 1.25) * slot, `${where}: ${JSON.stringify(rail)}`);
      // The label in force over a step says the harmony the chart gives it, or, in a bar too short for it, none.
      let read = -1;
      steps.forEach((step, i) => {
        while (read + 1 < plan.labels.length && plan.labels[read + 1].step <= i) read += 1;
        if (!step.chord) return;
        if (!plan.labels[read].chord) seen.silent += 1;
        else assert.equal(plan.labels[read].chord, step.chord, `${where}: the harmony over step ${i}`);
      });

      // Hold bars: from after their names to short of where the keys are left, level with the names.
      for (const side of LANES) {
        const one = side === 'R' ? strip.laneR : strip.laneL;
        let longest = 0;
        let count = 0;
        steps.forEach((step, i) => {
          const drawn = plan.tiles[i][side];
          if (!drawn) return;
          const from = plan.tiles[i].px + drawn.w + HOLD_AFTER;
          const to = at(step[side].holdTo) - HOLD_BEFORE;
          if (to - from < slot) return;
          const hold = plan.holds[side][count];
          count += 1;
          assert.ok(hold, `${where}: the hold bar of step ${i} ${side} is missing`);
          assert.deepEqual([hold.step, hold.px, hold.w], [i, from, to - from], `${where}: the hold bar of step ${i} ${side}`);
          assert.ok(
            hold.h >= 3 && hold.y >= one.y && hold.y + hold.h <= one.y + one.h, `${where}: the hold bar of step ${i} leaves its lane`,
          );
          assert.ok(Math.abs(hold.y + hold.h / 2 - drawn.cy) <= 0.5, `${where}: the hold bar of step ${i} is not level with its names`);
          for (let j = i + 1; j < steps.length && plan.tiles[j].px < hold.px + hold.w + 4; j++) {
            assert.ok(!plan.tiles[j][side], `${where}: the hold bar of step ${i} runs into the names of step ${j}`);
          }
          longest = Math.max(longest, hold.w);
        });
        assert.equal(plan.holds[side].length, count, `${where}: hold bars of ${side}`);
        assert.equal(plan.reach[side], longest, `${where}: the longest hold bar of ${side}`);
        seen.holds += count;
      }

      // The hand that is not practised: a mark for each strike, in its own lane.
      assert.equal(plan.context.length, display.contextStrikes.length, where);
      plan.context.forEach((mark, i) => {
        const strike = display.contextStrikes[i];
        const one = strike.hand === 'R' ? strip.laneR : strip.laneL;
        assert.ok(one.context, `${where}: a context mark in a lane that is practised`);
        assert.deepEqual([mark.hand, mark.px], [strike.hand, at(strike.x)]);
        assert.ok(mark.top >= one.y && mark.top + mark.h <= one.y + one.h && mark.w >= 4 && mark.hold >= 0, `${where}: context mark ${i}`);
        assert.ok(mark.hold <= plan.reach.context);
        seen.context += 1;
      });
      if (hands === 'both') assert.equal(plan.context.length, 0);
      else assert.ok(plan.context.length > steps.length / 5, `${where}: the other hand is not shown`);
    }
  }
  return { seen, least, cut };
}

test('planStrip on a whole song: every key is accounted for, nothing reaches into anything else', (t) => {
  const { seen, least, cut } = holdPlans('letters');
  assert.ok(
    seen.tiles > 20000 && seen.names > 15000 && seen.slashes > 2000 && seen.dots > 200 && seen.counts > 500 && seen.holds > 2000,
    JSON.stringify(seen),
  );
  assert.ok(
    seen.abreast > 1000 && seen.pipped > 50 && seen.tight > 20 && seen.near > 10 && seen.back > 10 && seen.context > 5000,
    JSON.stringify(seen),
  );
  assert.ok(seen.labels > 3000 && seen.shortened > 50 && seen.silent < 0.05 * seen.tiles, JSON.stringify(seen));
  // No name stands on a bar line. (In windows 320 px wide or high the pips of a chord that has not all its names may touch one.)
  assert.ok(least.room >= CLEAR && least.countGap >= 2 - TINY && least.line >= 0 && least.smallLine >= -2, JSON.stringify(least));
  // A chord that is still to come is spelled out, all of them where the right hand has three rows and the left two. The right hand has
  // two only on a phone on its side when that hand is practised alone, and upright with every bar of its browser on show: there is no
  // room then for three keys a sixteenth before that hand's next strike, 111 chords of the song (counted in its MIDI file). The left
  // hand has one on the smaller phones held upright: none for three keys an eighth before the next or two a sixteenth, 209 of its chords.
  const few = { R: 0, L: 0 };
  for (const size of [...SIZES, '375x553']) {
    for (const hands of HANDS) {
      const { laneR, laneL } = planned(size, hands).strip;
      const less = cut.get(`${size} ${hands}`) || 0;
      const [two, one] = [hands !== 'left' && laneR.rows === 2, hands !== 'right' && laneL.rows === 1];
      few.R += two;
      few.L += one;
      assert.ok(less <= (two ? 111 : 0) + (one ? 209 : 0), `${size} ${hands}: ${less} chords have not a name for every key`);
    }
  }
  assert.deepEqual(few, { R: 3, L: 3 });
  t.diagnostic(
    `looked at: ${JSON.stringify(seen)}; chords without a name for every key: ${[...cut].map(([where, n]) => `${where} ${n}`).join(', ')}`,
  );
});

test('planStrip in Do Re Mi: the same, with names half as wide again', (t) => {
  const { seen, least, cut } = holdPlans('solfege');
  assert.ok(least.room >= CLEAR && least.countGap >= 2 - TINY && least.line >= 0 && least.smallLine >= -2, JSON.stringify(least));
  // The chords to come are spelled out as they are in letters: the next strike of the hand makes way for them. By a third of its own way
  // at the most, unless it stands behind a bar line, which must not run through a name; and as long as two steps after any other stay in
  // sight whole, and one while that step is counted in to. What is whole in letters lacks a name for one of these reasons alone.
  const overLine = 12; // px from a name to the first one behind a bar line
  const why = { whole: 0, third: 0, sight: 0 };
  for (const size of [...SIZES, '375x553']) {
    for (const hands of HANDS) {
      const letters = planned(size, hands);
      const { strip, display, plan } = planned(size, hands, 'solfege');
      const { tiles } = plan;
      const lanes = { R: strip.laneR, L: strip.laneL };
      const wide = (i, side) => {
        const [view, one] = [display.steps[i][side], lanes[side]];
        return view && one.rows && !one.context ? wholeWidth(view.names, one, strip) : 0;
      };
      const end = (i) => (i < tiles.length ? tiles[i].px + Math.max(wide(i, 'R'), wide(i, 'L')) : -Infinity);
      const lead = Math.min(4 * strip.slot, strip.ahead / 3);
      const nextOf = { R: -1, L: -1 };
      for (let i = tiles.length - 1; i >= 0; i--) {
        for (const side of LANES) {
          const next = nextOf[side];
          if (!tiles[i][side]) continue;
          nextOf[side] = i;
          if (next < 0 || letters.plan.tiles[i][side].more) continue;
          const isOver = display.steps[next].bar !== display.steps[i].bar;
          const need = wide(i, side) + (isOver ? overLine : CLEAR);
          const way = (letters.display.steps[next].x - letters.display.steps[i].x) * strip.slot;
          if (!tiles[i][side].more) {
            if (need > way) why.whole += 1;
          } else if (!isOver && need > (way * 4) / 3 - 1) {
            why.third += 1;
          } else {
            const lack = need - (tiles[next].px - tiles[i].px);
            const [one, two] = [tiles[next - 1].px, tiles[next - 2]?.px ?? 0];
            const far = Math.max(end(next) - two, end(next) - one + lead, end(next + 1) - one);
            const what = `${size} ${hands}, step ${i} ${side}: ${need} px of names, ${way} in letters`;
            assert.ok(far + lack > strip.ahead, `${what}: what is to be in sight takes ${far + lack} px of ${strip.ahead}`);
            why.sight += 1;
          }
        }
      }
    }
  }
  assert.ok(why.whole > 1000, JSON.stringify(why));
  t.diagnostic(
    `looked at: ${JSON.stringify(seen)}; chords without a name for every key: ${[...cut].map(([where, n]) => `${where} ${n}`).join(', ')};`
      + ` whole in letters: ${JSON.stringify(why)}`,
  );
});

test('wasMoved: while play is held, a seek is told from a change of the stretch and from a mere render', () => {
  const range = { from: 0, to: 9 };
  const results = [];
  const held = { step: 4, revision: 7, range, results, state: 'playing' };
  const then = (change) => wasMoved(held, { ...held, state: 'paused', ...change });
  assert.equal(wasMoved(null, held), true, 'the first render');
  assert.equal(then({}), false, 'the pause itself');
  assert.equal(then({ message: 'Paused.' }), false, 'a render for the sake of another part');
  assert.equal(then({ revision: 8, step: 5 }), true, 'a seek');
  assert.equal(then({ revision: 8 }), true, 'a seek to the step play is at');
  assert.equal(then({ revision: 8, range: { from: 2, to: 6 } }), false, 'the loop switched on');
  assert.equal(then({ revision: 8, range: { ...range } }), false, 'the loop switched on round the same steps');
  assert.equal(then({ revision: 8, range: { from: 5, to: 6 }, step: 5 }), true, 'a stretch the step is not in');
  assert.equal(then({ revision: 8, range: { ...range }, results: [] }), true, 'set up again, at the same step');
});

test('pinFits: only a step that is late by the clock takes the room of the pinned mark', () => {
  for (const size of [...SIZES, ...MORE_SIZES]) {
    for (const hands of HANDS) {
      const { strip } = planned(size, hands);
      const sizes = stripSizes(strip);
      const where = `${size} ${hands}`;
      assert.equal(pinFits(strip, sizes, strip.nowX + strip.nowGap), true, `${where}: a step on time, and the strip at rest`);
      const end = strip.tag + sizes.pin + strip.mark;
      assert.equal(pinFits(strip, sizes, end + RING), true, `${where}: the block of the step stands beside the mark`);
      assert.equal(pinFits(strip, sizes, end + RING - 0.5), false, `${where}: the block of the step lies over the mark`);
      assert.equal(pinFits(strip, sizes, strip.tag - 40), false, `${where}: the step has gone under the tag column`);
    }
  }
});

test('planLoop: behind the closing line of a loop stands its beginning again, as far as it is asked for', () => {
  const seen = { loops: 0, moved: 0, shorter: 0 };
  for (const size of ['360x640', '390x664', '375x553', '844x390', '1440x900']) {
    for (const hands of HANDS) {
      const { strip, display, plan } = planned(size, hands);
      const { slot } = strip;
      const { sections, steps } = display;
      const bar = (k) => ({ from: display.bars[k].firstStep, to: display.bars[k].lastStep });
      const ranges = [
        { from: 0, to: steps.length - 1 }, ...sections.map((section) => ({ from: section.firstStep, to: section.lastStep })),
        ...display.bars.map((_, k) => bar(k)).filter((range) => range.from <= range.to),
      ];
      for (const range of ranges) {
        const reach = strip.w;
        const looped = planLoop(plan, range, strip, reach);
        const where = `${size} ${hands}, steps ${range.from} to ${range.to}`;
        const ends = stretchLines(plan, range);
        const [open, close, seam] = [plan.lines[ends.from], plan.lines[ends.to], looped.lines[ends.to]];
        const round = Math.round((close.x - open.x) * slot);
        const count = range.to - range.from + 1;
        seen.loops += 1;

        // Up to the seam it is the song, and behind it nothing but the stretch, over and over.
        assert.deepEqual(looped.tiles.slice(0, range.to + 1), plan.tiles.slice(0, range.to + 1), where);
        const rounds = (looped.tiles.length - range.to - 1) / count;
        assert.ok(
          Number.isInteger(rounds) && rounds >= 1 && rounds * round >= reach && (rounds - 1) * round < reach,
          `${where}: ${rounds} rounds of ${round} px`,
        );
        assert.deepEqual([seam.x, seam.step], [close.x, open.step], `${where}: a tap behind the repeat sign goes to the start of the loop`);
        assert.ok(
          seam.px <= close.px && seam.px + BAR_LINE + RING <= looped.tiles[range.to + 1].px,
          `${where}: the closing line and the first names behind it`,
        );
        for (let i = range.to + 1; i < looped.tiles.length; i++) {
          const n = (i - range.to - 1) % count;
          const own = plan.tiles[range.from + n];
          assert.deepEqual(
            looped.tiles[i], { ...own, px: own.px + Math.ceil((i - range.to) / count) * round }, `${where}: step ${n} of the loop again`,
          );
        }
        for (const [k, line] of looped.lines.entries()) {
          if (k <= ends.to) continue;
          assert.equal(Boolean(line.again), (k - ends.to) % (ends.to - ends.from) === 0, `${where}: where a further round begins`);
          assert.ok(line.px > looped.lines[k - 1].px && !line.final, where);
        }

        // The rail: the labels of the stretch again, clear of the lines and of each other like the first ones.
        const again = looped.labels.filter((label) => label.step === Infinity);
        const kept = looped.labels.filter((label) => label.step !== Infinity);
        const given = plan.labels.filter((label) => label.px < close.px);
        assert.deepEqual(kept.slice(0, -1), given.slice(0, -1), where);
        const [end, ended] = [kept.at(-1), given.at(-1)];
        assert.deepEqual(
          [end.bar, end.letter, end.number], [ended.bar, ended.letter, ended.number], `${where}: the last label before the seam`,
        );
        assert.ok(
          end.px <= ended.px && end.px >= ended.px - 8 && end.px + end.w + RAIL_BEFORE <= seam.px,
          `${where}: a label runs into the repeat sign`,
        );
        if (end.px < ended.px) seen.moved += 1;
        assert.ok(again.length >= rounds, `${where}: ${again.length} labels behind the seam`);
        looped.labels.forEach((label, n) => {
          const before = looped.labels[n - 1];
          if (before) {
            assert.ok(label.px >= before.px + before.w + RAIL_GAP, `${where}: ${label.px - before.px - before.w} px between two labels`);
          }
          assert.equal(label.w, labelWidth(label, strip), `${where}: the room of label ${n}`);
        });
        for (const label of again) {
          const before = looped.lines.findLast((line) => line.px <= label.px);
          assert.ok(label.px >= before.px + RAIL_AFTER, `${where}: a label ${label.px - before.px} px after its line`);
        }
        const first = again[0];
        const same = plan.labels.find((label) => label.px >= open.px);
        if (first.px !== same.px + round) seen.moved += 1;
        if (first.chord !== same.chord) seen.shorter += 1;
        assert.deepEqual([first.letter, first.number], [same.letter, same.number], where);

        // What is held at the end of the loop is let go for its beginning.
        for (const side of LANES) {
          for (const hold of looped.holds[side]) {
            const next = looped.lines.find((line) => (line === seam || line.again) && line.px > hold.px);
            if (next && hold.px >= open.px) assert.ok(hold.px + hold.w < next.px, `${where}: a hold bar runs over the repeat sign`);
          }
        }
      }
    }
  }
  assert.ok(seen.loops > 1000 && seen.moved > 20 && seen.shorter > 0, JSON.stringify(seen));
});

test('restPosition, trackOffset and stretchLines: where the strip stands and which lines mark the stretch', () => {
  const { strip, display, plan } = planned('390x664', 'both');
  const count = display.steps.length;
  assert.equal(restPosition(display, plan, { step: 5, range: null }), display.x[5]);
  assert.equal(restPosition(display, plan, { step: -1, range: null }), display.x[0]);
  assert.equal(
    restPosition(display, plan, { step: count, range: null }), display.length, 'played through: at the line that closes the sheet',
  );
  const first = display.sections[0];
  assert.equal(
    restPosition(display, plan, { step: count, range: { from: first.firstStep, to: first.lastStep } }),
    display.bars[display.sections[1].barFrom].x,
  );
  assert.equal(restPosition({ steps: [], x: new Float64Array(0) }, { lines: [], barOf: new Int32Array(0) }, { step: 0, range: null }), 0);

  // The contract: a step's left edge is drawn at nowX + nowGap + (step.x - here) * slot.
  for (const here of [0, 7, display.x[40], display.x[500], display.length]) {
    const offset = trackOffset(strip, here);
    assert.ok(Number.isInteger(offset), 'whole px at rest');
    assert.equal(offset, strip.nowX + strip.nowGap - Math.round(here * strip.slot));
    for (const i of [0, 40, 41, 500, count - 1]) {
      assert.ok(
        Math.abs(offset + plan.tiles[i].px - (strip.nowX + strip.nowGap + (display.x[i] - here) * strip.slot)) <= 1,
        `step ${i} from ${here}`,
      );
    }
  }
  const running = trackOffset(strip, 10.3337, false);
  assert.ok(
    Number.isInteger(running * 16) && Math.abs(running - (strip.nowX + strip.nowGap - 10.3337 * strip.slot)) <= 1 / 32,
    'sixteenths of a px by the clock',
  );

  assert.deepEqual(stretchLines(plan, null), { from: -1, to: -1 });
  assert.deepEqual(stretchLines({ barOf: new Int32Array(0), lines: [] }, { from: 0, to: 3 }), { from: -1, to: -1 });
  assert.deepEqual(
    stretchLines(plan, { from: 0, to: count - 1 }), { from: 0, to: plan.lines.length - 1 },
    'the whole song: from the first line to the last',
  );
  const second = display.sections[1];
  assert.deepEqual(stretchLines(plan, { from: second.firstStep, to: second.lastStep }), { from: second.barFrom, to: second.barTo + 1 });
  assert.deepEqual(
    stretchLines(plan, { from: -5, to: count + 5 }), { from: 0, to: plan.lines.length - 1 },
    'a stretch that leaves the chart is held to it',
  );
});

test('look-ahead: on every phone, at every step, two more steps are in sight whole, and one while that step is counted in to', (t) => {
  const report = [];
  for (const [size, names] of PHONES.flatMap((one) => NAMES.map((naming) => [one, naming]))) {
    for (const hands of HANDS) {
      const { strip, display, plan } = planned(size, hands, names);
      const count = display.steps.length;
      // While play is counted in, the first step waits this far after the now-line.
      const lead = Math.round(Math.min(4 * strip.slot, strip.ahead / 3));
      let least = Infinity;
      let leastCounting = Infinity;
      for (let i = 0; i + 3 < count; i++) {
        let whole = 0;
        let counting = 0;
        for (let j = i + 1; j < count && plan.tiles[j].px - plan.tiles[i].px <= strip.ahead; j++) {
          const right = plan.tiles[j].px + plan.tiles[j].w - plan.tiles[i].px;
          if (right <= strip.ahead) whole += 1;
          if (right <= strip.ahead - lead) counting += 1;
        }
        least = Math.min(least, whole);
        leastCounting = Math.min(leastCounting, counting);
      }
      assert.ok(least >= 2, `${size} ${hands} ${names}: only ${least} steps ahead of some step`);
      assert.ok(leastCounting >= 1, `${size} ${hands} ${names}: during a count-in no step after the first is in sight`);
      report.push(`${size} ${hands} ${names} ${least} (${leastCounting})`);
    }
  }
  assert.equal(report.length, PHONES.length * HANDS.length * NAMES.length);
  t.diagnostic(`least number of whole steps ahead of any step (and while it is counted in to): ${report.join('; ')}`);
});

test('a bar line makes way for the names of the last chord of either hand, whatever was struck after it', () => {
  // Three names of the left hand in one row an eighth before the line, and a sixteenth before it a strike of the right hand.
  const flats = chartOf({ key: [-5, false], R: 'r:90 F5:6 F5:96', L: 'r:84 Ab3+Db4+F4:12 Db3:96' });
  const four = chartOf({ key: [0, false], R: 'r:90 F5:6 F5:96', L: 'r:84 G3+B3+C4+E4:12 C3:96' });
  // The hand rests behind the line. Then all its names are shown, a sixteenth before the line as well.
  const resting = chartOf({ key: [-5, false], R: 'r:96 F5:96', L: 'r:90 Ab3+Db4+F4:6 r:48 Db3:48' });
  // And the line that closes the sheet.
  const closing = chartOf({ key: [-5, false], R: 'F5:90 F5:6', L: 'Db3:84 Ab3+Db4+F4:12' });
  for (const size of [...SIZES, ...MORE_SIZES]) {
    for (const [what, chart, step] of [['flats', flats, 0], ['four', four, 0], ['resting', resting, 0], ['closing', closing, 1]]) {
      const { plan } = plannedOf(chart, size);
      const { px, L } = plan.tiles[step];
      if (L.more) continue; // a phone on its side has no room for the four of them
      const over = px + L.w - plan.lines[1].px;
      assert.ok(over <= 0, `${what} ${size}: the names end ${over} px behind the start of the line`);
    }
  }
});

test('what makes way for the names of the one hand does for those of the other too: a third of the way, once', () => {
  // An eighth from the one chord to the next, and both hands want more than a third of that on top.
  const chart = chartOf({ key: [5, false], R: 'E5:12 E5+G#5+B5:12 E5+G#5+B5:72', L: 'E3:12 G#3+B3+E4:12 G#3+B3+E4:72' });
  for (const size of ['320x568', '360x560', '360x640']) {
    const { strip, plan } = plannedOf(chart, size, 'solfege');
    const [, one, two] = plan.tiles;
    const plain = 2 * strip.slot;
    assert.ok(two.px - one.px > plain && two.px - one.px <= (plain * 4) / 3, `${size}: ${two.px - one.px} px where ${plain} are due`);
  }
});

test('the names of the first strike have the same room as those of any other', () => {
  const chart = chartOf({ key: [0, false], R: 'G4+B4+D5+G5:12 A4+C5+E5+A5:12 G4+B4+D5+G5:12 A4+C5+E5+A5:12', L: 'r:48' });
  for (const size of [...SIZES, ...MORE_SIZES]) {
    const [first, , third] = plannedOf(chart, size, 'solfege').plan.tiles;
    assert.deepEqual([first.R.rows, first.R.more], [third.R.rows, third.R.more], size);
  }
});

test('the count of a run before a bar line goes back from it, but never into the names before it: then there is none', () => {
  const run = (count) => chartOf({
    key: [-5, false], R: `Db5:84 Eb5:6 ${times(count, 'F4:6')} Db5:${96 - 6 * (count - 1)}`, L: 'Db3:96 Db3:96',
  });
  for (const names of NAMES) {
    for (const size of SIZES) {
      const seen = [3, 9, 10].map((count) => {
        const { plan } = plannedOf(run(count), size, names);
        const [before, one] = [plan.tiles[1], plan.tiles[2]];
        assert.equal(one.R.run, count);
        if (!one.R.runAt) return 'none';
        const free = one.px - one.R.runBack - (before.px + before.R.block + before.R.over);
        assert.ok(free >= 0, `${size} ${names}: the count of ${count} begins ${-free} px in the block before it`);
        assert.ok(one.px + one.wide <= plan.lines[1].px, `${size} ${names}: the count of ${count} runs into the line`);
        return 'there';
      });
      assert.deepEqual(seen, ['there', 'there', 'none'], `${size} ${names}`);
    }
  }
});

test('the fixtures of models-strip.js show the states they are named for', () => {
  const own = stripFixtures(tools);
  assert.deepEqual(Object.keys(own), [...STRIP_FIXTURE_NAMES]);
  const { display, plan, strip } = planned('390x664', 'both');
  const both = tools.chart('both');
  for (const [name, fixture] of Object.entries(own)) {
    assert.deepEqual(checkModel(fixture.model), [], `strip:${name} is not a Model the controller could send`);
    assert.equal(fixture.model.screen, 'practice');
    const { settings: { hands }, chart } = fixture.model;
    assert.equal(hands, name === 'short-bars' ? 'left' : 'both', `strip:${name}: the hands it is drawn for`);
    assert.equal(chart === tools.chart(hands), !REWRITTEN.includes(name), `strip:${name} is drawn on the chart of its hands`);
  }
  const play = (name) => own[name].model.practice;
  const shownIn = (name) => plannedOf(own[name].model.chart, '390x664'); // for those that have a chart of their own
  const looks = (name, from, to) => Array.from({ length: to - from + 1 }, (_, i) => stepLook(play(name), from + i));

  assert.equal(play('first-step').step, 0);
  assert.equal(plan.labels[0].letter, 'A');
  assert.deepEqual(looks('all-marks', 13, 20), [
    'v s-early', 'v s-late', 'v s-miss', 'v s-skipped', 'v s-unconfirmed', 'v s-hit w2', 'v s-hit', 'due',
  ]);
  const wrongs = play('wrong-behind').step;
  assert.deepEqual(looks('wrong-behind', wrongs - 3, wrongs), ['v s-hit w1', 'v s-unconfirmed w2', 'v s-hit w4', 'due']);
  const low = play('wrong-left').step - 1;
  assert.deepEqual(
    [Boolean(plan.tiles[low].R), Boolean(plan.tiles[low].L), stepLook(play('wrong-left'), low)], [false, true, 'v s-hit w2'],
  );

  for (const name of ['loop-start', 'loop-end']) assert.equal(own[name].model.settings.loop, true);
  const spot = play('loop-start').range;
  assert.deepEqual([play('loop-start').step, play('loop-end').step], [spot.from, spot.to - 1]);
  assert.deepEqual(play('loop-end').range, spot);
  const ends = stretchLines(plan, spot);
  assert.equal(ends.to - ends.from, 2, 'a spot of two bars');
  assert.ok(spot.from > 0 && spot.to < both.steps.length - 1, 'with steps outside it on both sides');

  const first = display.sections[0];
  assert.deepEqual(
    [play('stretch-end').step, play('stretch-end').range], [first.lastStep - 2, { from: first.firstStep, to: first.lastStep }],
  );
  const bridge = both.sections.find(({ name }) => name === 'Bridge').firstStep;
  assert.deepEqual(
    [own['section-start'].model.settings.mode, play('section-start').state, play('section-start').step], ['along', 'ready', bridge],
  );
  const { rows, pips } = plan.tiles[bridge].L;
  assert.deepEqual([rows.length, rows.flat().length, pips], [1, 2, 2], 'on a phone the left hand has names there for two of its four keys');

  for (const [end, status, source] of [
    ['early', 'early', 'mic'], ['late', 'late', 'mic'], ['miss', 'miss', 'mic'], ['miss-midi', 'miss', 'midi'],
  ]) {
    const fixture = own[`along-${end}`];
    assert.equal(fixture.model.input.source, source);
    const step = fixture.model.practice.step;
    assert.deepEqual([fixture.model.settings.mode, fixture.model.practice.results[step - 1].status], ['along', status]);
    assert.equal(fixture.songTime, both.steps[step].time, 'on the instant of its step');
    // On a phone that mark is the pinned one: its own place is under the tag column.
    assert.ok(plan.tiles[step - 1].px - strip.mark / 2 + trackOffset(strip, display.x[step]) < strip.tag + stripSizes(strip).pin);
  }
  // The step that is due has come into the past zone, where the mark of the one before gives way to it; held, the strip
  // stands at that step.
  const [overdue, held] = [own['along-overdue'], own['along-held']];
  const late = play('along-overdue').step;
  assert.deepEqual([overdue.model.settings.mode, play('along-overdue').state], ['along', 'playing']);
  assert.deepEqual(
    [held.model.settings.mode, play('along-held').state, play('along-held').step, held.songTime],
    ['along', 'paused', late, overdue.songTime],
  );
  assert.deepEqual(looks('along-overdue', late - 1, late), ['v s-late', 'due']);
  const lateAt = plan.tiles[late].px + trackOffset(strip, display.xAt(overdue.songTime), false);
  assert.ok(lateAt < strip.nowX && lateAt > strip.tag && !pinFits(strip, stripSizes(strip), lateAt), `${lateAt}`);

  // Counted in to a section inside the song: half way, and in the last beat.
  for (const [name, beat] of [['count-inside', 2], ['count-last', 4]]) {
    const { state, step, countIn, range } = play(name);
    assert.deepEqual([state, countIn.beat, step], ['countin', beat, range.from], name);
    assert.ok(step > 0 && own[name].songTime < both.steps[step].time, name);
  }
  const repeat = play('repeat-due').step;
  assert.equal(plan.tiles[repeat].L.kind, 'slash', 'the left hand strikes the same chord again');
  const paused = own['listen-paused'];
  assert.deepEqual([paused.model.settings.mode, paused.model.practice.state], ['listen', 'paused']);
  assert.ok(
    paused.songTime > both.steps[paused.model.practice.step].time && paused.songTime < both.steps[paused.model.practice.step + 1].time,
  );
  assert.ok(paused.model.practice.results.every((result) => result.status === 'pending'));

  const change = plan.labels.find((label) => label.bar < 0);
  assert.equal(
    display.steps[change.step].bar, display.steps[play('harmony-change').step].bar, 'the harmony changes inside the bar on show',
  );
  assert.ok(change.step > play('harmony-change').step);
  const spread = shownIn('rolled').plan.tiles[play('rolled').step + 1];
  assert.ok(spread.rolled && spread.L.rows.flat().length > 1, 'the next step is a rolled chord of the left hand');
  const long = shownIn('long-run');
  const { run } = long.display.steps[play('long-run').step + 1].R;
  assert.deepEqual([run.index, run.length], [0, 11]);
  assert.equal(long.plan.tiles[play('long-run').step + 1].R.run, 11);

  // A run that starts on the last sixteenth of its bar, three steps on: the count is wider than the name, and begins
  // a little further left to end before the bar line.
  const starts = play('count-at-line').step + 3;
  const crossing = shownIn('count-at-line');
  const { run: count, runAt, runBack } = crossing.plan.tiles[starts].R;
  assert.deepEqual([count, runAt, runBack > 0], [3, 'below', true]);
  const barLine = crossing.plan.lines[crossing.plan.barOf[starts] + 1];
  assert.equal(crossing.display.steps[starts + 1].bar, crossing.display.steps[starts].bar + 1, 'the last step of its bar');
  assert.ok(barLine.px - crossing.plan.tiles[starts].px < 25, 'with the bar line right after the name');
  // Bars too short for their labels, and a beat line in the names of the next step.
  const alone = shownIn('short-bars');
  const narrow = play('short-bars').step + 1;
  const told = (step) =>
    alone.plan.labels.filter((label) => label.bar === alone.plan.barOf[step]).map((label) => [label.number, label.chord]);
  assert.deepEqual([told(narrow), told(narrow + 1)], [[[62, '']], [[63, '']]], 'the harmony gives way to the number');
  assert.ok(
    alone.plan.beats.some(
      (beat) => beat.px > alone.plan.tiles[narrow].px && beat.px < alone.plan.tiles[narrow].px + alone.plan.tiles[narrow].w,
    ),
  );

  const done = play('section-done');
  assert.deepEqual([done.state, done.step, done.range], ['finished', both.steps.length, { from: first.firstStep, to: first.lastStep }]);
  assert.ok(done.results.slice(first.firstStep, first.lastStep + 1).every((result) => result.status === 'hit'));
  assert.equal(restPosition(display, plan, done), display.bars[display.sections[1].barFrom].x);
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

// A script error is this part's when it names it: the view reports what a part threw as "[view] strip.update()
// failed", and an error nobody caught carries its file in its stack.
const isOurs = (text) => /strip\.(update|frame|destroy)\(\)|view-strip/.test(text);

// Opens the fixture page in a window of a size. `problems` gathers every script error and every request that
// went anywhere but to the page's own files.
async function openFixture(size, { fixture = 'follow-chord', theme = 'light', touch = false, motion = 'reduce', scale = 1 } = {}) {
  const [width, height] = sizeOf(size);
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: touch, reducedMotion: motion, deviceScaleFactor: scale,
  });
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
  await page.goto(`${server.url}/tests/views.html?fixture=${encodeURIComponent(fixture)}&theme=${theme}`, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(document.documentElement.dataset.ready), null, { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.fixture.error), null, `the fixture ${fixture} could not be drawn at ${size}`);
  return { context, page, problems };
}

// RUNS IN THE PAGE. Shows every fixture of the practice screen (the ones all parts share and the strip's own) in each
// theme and looks at the strip: that what is marked is exactly what the fixture says, where everything stands, how
// large the lettering is, and how the colours that were computed stand against each other. `repeats`: the piece of that name; it is
// looked at on its way through, and at each of its last steps, which stand a bar apart.
async function inspectFixtures({ themes, repeats }) {
  const { fixtures: given } = await import('/tests/fixtures/models.js');
  const { fixtures: own } = await import('/tests/fixtures/models-strip.js');
  const { chartOf } = await import('/tests/fixtures/models-score.js');
  const part = await import('/view-strip.js');
  const glyphs = await import('/view-glyphs.js');
  const fx = window.fixture;
  const problems = [];
  const seen = {
    states: 0, columns: 0, mostColumns: 0, mostNodes: 0, names: 0, slashes: 0, told: 0, dots: 0, pips: 0, corner: 0,
    counts: 0, back: 0, marks: 0, unheard: 0, under: 0, after: 0,
    crosses: 0, pins: 0, noRoom: 0, due: 0, outlines: 0, again: 0, before: 0, ended: 0, bars: 0, signs: 0, beats: 0, labels: 0,
    cutLabels: 0,
    pushedLabels: 0, holds: 0, spent: 0, context: 0, trimmed: 0, overLines: 0, texts: 0, leastText: Infinity, colours: 0, least: {},
    leastAhead: Infinity, leastClear: Infinity, labelShare: 0, running: 0,
  };
  const all = { ...given(fx.tools) };
  for (const [name, fixture] of Object.entries(own(fx.tools))) all[`strip:${name}`] = fixture;
  const piece = chartOf(repeats);
  const sparse = piece.steps.length - 9;
  for (let step = 13; step < piece.steps.length; step += step < sparse ? 13 : 1) {
    all[`repeats, step ${step}`] = { model: fx.tools.model({ chart: piece, practice: fx.tools.practice(piece, { step }) }) };
  }

  // Markup as the browser writes it back, so that what is in the page can be held against what the glyphs draw.
  const bench = document.createElement('div');
  const written = new Map();
  const markup = (html) => {
    if (!written.has(html)) {
      bench.innerHTML = html;
      written.set(html, bench.innerHTML);
    }
    return written.get(html);
  };
  const styleOf = (el, pseudo) => getComputedStyle(el, pseudo);
  const colour = (text) => {
    const parts = (/rgba?\(([^)]+)\)/.exec(text) || ['', '0,0,0,0'])[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const blend = (top, under) => ({
    r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1,
  });
  const light = ({ r, g, b }) => {
    const part = (value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
  };
  const ratio = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  // What a block is told from the ground by: its colour, or the line round it where that stands off from both. (Brass
  // on the light sheet is told by its line, on the dark one by itself.)
  const edge = (fill, line, ground) => Math.max(ratio(fill, ground), Math.min(ratio(line, ground), ratio(line, fill)));
  const plans = new Map(); // of each chart: a choice of hands or keys, and what a fixture has rewritten, is one of its own

  for (const [name, fixture] of Object.entries(all)) {
    const model = fixture.model;
    if (!model || model.screen !== 'practice' || !model.practice || !model.chart) continue;
    for (const theme of themes) {
      fx.show({ ...model, theme, settings: { ...model.settings, theme } });
      if (fixture.songTime !== undefined) fx.view.frame({ songTime: fixture.songTime });
      const where = `${name} (${theme})`;
      const bad = (what) => problems.push(`${where}: ${what}`);
      const root = document.querySelector('.part-strip');
      const frame = root.getBoundingClientRect();
      const S = fx.layout.strip;
      const D = fx.display;
      const P = model.practice;
      const { names: naming, chordNames } = model.settings;
      const key = [naming, chordNames, JSON.stringify(S)].join('|');
      if (!plans.has(model.chart)) plans.set(model.chart, new Map());
      const made = plans.get(model.chart);
      if (!made.has(key)) made.set(key, part.planStrip(D, S));
      const song = made.get(key);
      const sizes = part.stripSizes(S);
      const steps = D.steps;
      const range = P.range || { from: 0, to: steps.length - 1 };
      const loop = Boolean(model.settings.loop);
      // With the loop on, its beginning stands again behind the line that closes it, as far as the strip shows it.
      const plan = loop ? part.planLoop(song, range, S, S.w - S.nowX - S.nowGap + (S.gapCap + 4) * S.slot) : song;
      const stepAt = (i) => (loop && i > range.to ? range.from + ((i - range.to - 1) % (range.to - range.from + 1)) : i);
      const clock = model.settings.mode !== 'follow';
      const counting = P.state === 'countin';
      const running = P.state === 'playing' || counting;
      const rest = !(clock && running);
      // Held, play-along stands at the step that is due and not at a time. While play is counted in, the first step waits
      // a little after the now-line until the clock has come that near; a loop waits at its end to come round.
      const timed = clock && fixture.songTime !== undefined && !(rest && model.settings.mode === 'along');
      let here = timed ? D.xAt(fixture.songTime) : counting ? -Infinity : part.restPosition(D, plan, P);
      const lead = Math.round(Math.min(4 * S.slot, S.ahead / 3));
      if (counting) here = Math.max(here, (plan.tiles[P.step].px - lead) / S.slot);
      if (loop) here = Math.min(here, plan.lines[part.stretchLines(plan, range).to].x);
      const offset = part.trackOffset(S, here, timed ? rest : true);
      // The next strike of each hand, which is written out even where it repeats what was before it.
      const nextOf = Object.fromEntries(['R', 'L'].map((side) => [side, plan.tiles.findIndex((tile, i) => i >= P.step && tile[side])]));
      const laneOf = (side) => (side === 'R' ? S.laneR : S.laneL);
      const box = (el) => {
        const r = el.getBoundingClientRect();
        return { l: r.left - frame.left, t: r.top - frame.top, r: r.right - frame.left, b: r.bottom - frame.top, w: r.width, h: r.height };
      };
      const near = (a, b, by = 0.6) => Math.abs(a - b) <= by;
      seen.states += 1;
      if (!rest) seen.running += 1;

      // The part stands where the Layout puts it, clips what leaves it, and says nothing to assistive technology.
      const stage = root.parentElement.getBoundingClientRect();
      if (!near(frame.left - stage.left, S.x) || !near(frame.top - stage.top, S.y) || !near(frame.width, S.w) || !near(frame.height, S.h)) {
        bad('the strip is not at layout.strip');
      }
      if (styleOf(root).overflow !== 'hidden') bad('the strip does not clip what leaves it');
      const st = root.firstElementChild;
      if (!st || root.childElementCount !== 1 || st.getAttribute('aria-hidden') !== 'true') {
        bad('root holds something else than one hidden .st');
      }
      if (root.querySelector('a, button, input, [tabindex]')) bad('something in the strip takes the focus');
      if (root.dataset.run !== (clock ? 'clock' : 'step')) bad(`data-run is ${root.dataset.run}`);
      if (root.hasAttribute('data-seek') !== ['paused', 'ready', 'finished'].includes(P.state)) bad(`data-seek with play ${P.state}`);
      if (root.hasAttribute('data-ear') !== (model.input.source === 'mic')) bad(`data-ear with the input ${model.input.source}`);
      const sheet = colour(styleOf(root).backgroundColor);
      const tokenOf = (name2) => {
        const hex = /^#(..)(..)(..)$/.exec(styleOf(document.documentElement).getPropertyValue(name2).trim());
        const [r, g, b] = hex.slice(1).map((part2) => parseInt(part2, 16));
        return { r, g, b, a: 1 };
      };
      // The stripes of the past zone: the colour the hatching is drawn in, over the sheet.
      const drawnIn = (styleOf(st.querySelector('.st-veil')).backgroundImage.match(/rgba?\([^)]+\)/g) || []).map(colour);
      const stripes = drawnIn.find((one) => one.a > 0.05);
      if (!stripes) bad('the past zone is not hatched');
      const hatch = blend(stripes || { r: 0, g: 0, b: 0, a: 0 }, sheet);
      const pair = (what, fore, back, least) => measured(what, ratio(fore, back), least);
      const measured = (what, value, least) => {
        seen.colours += 1;
        if (!(value >= seen.least[what])) seen.least[what] = Math.round(value * 100) / 100;
        if (value < least) bad(`${what}: ${value.toFixed(2)} to 1`);
      };
      pair('hatching (faint by design)', hatch, sheet, 1.1);
      const lettering = (el, what) => {
        const style = styleOf(el);
        const size =
          parseFloat(style.fontSize) * (style.transform && style.transform !== 'none' ? new DOMMatrixReadOnly(style.transform).d : 1);
        seen.texts += 1;
        seen.leastText = Math.min(seen.leastText, size);
        if (size < 25 - 0.05) bad(`${what} is set at ${size.toFixed(1)} px`);
      };

      // The ink of a verdict mark: a miss is red only where it is known that no key went down; by the microphone it says
      // that nothing was heard. A line of the sheet's colour round it keeps the hatching and a hold bar off.
      const checkInk = (mark, result) => {
        const ink = colour(styleOf(mark).color);
        pair(`mark ${result.status}`, ink, sheet, 3);
        pair(`mark ${result.status} on the hatching`, ink, hatch, 3);
        const round = styleOf(mark.querySelector('.ic path'));
        if (round.paintOrder !== 'stroke' || ratio(colour(round.stroke), sheet) > 1.001) {
          bad(`mark ${result.status}: no line of the sheet round it`);
        }
        if (result.status !== 'miss') return;
        const heard = model.input.source === 'mic';
        if (heard) seen.unheard += 1;
        if (ratio(ink, tokenOf(heard ? '--ink' : '--bad')) > 1.001) {
          bad(`a step that ${heard ? 'the microphone did not hear' : 'was missed'} is marked in the wrong ink`);
        }
      };

      // What stands still.
      const track = st.querySelector('.st-track');
      const moved = new DOMMatrixReadOnly(styleOf(track).transform);
      if (!near(moved.e, offset, 0.05) || moved.f !== 0) bad(`the track is moved by ${moved.e}, not ${offset}`);
      const now = box(st.querySelector('.st-now'));
      if (!near((now.l + now.r) / 2, S.nowX) || !near(now.t, S.rail) || now.b > S.h + 0.6) bad('the now-line is not at nowX');
      const head = box(st.querySelector('.st-head'));
      if (!near((head.l + head.r) / 2, S.nowX) || head.t < S.rail - 0.6) bad('the head of the now-line is not at nowX');
      pair('now-line', colour(styleOf(st.querySelector('.st-now')).backgroundColor), sheet, 3);
      const rule = st.querySelector('.st-rule');
      if (!near(box(rule).b, S.rail) || !near(box(rule).w, S.w)) bad('the rule under the rail is not under the rail');
      if (!(track.compareDocumentPosition(rule) & Node.DOCUMENT_POSITION_FOLLOWING)) {
        bad('what moves would be drawn over the rule under the rail');
      }
      const tags = box(st.querySelector('.st-tags'));
      if (!near(tags.l, 0) || !near(tags.r, S.tag) || !near(tags.t, S.rail) || !near(tags.b, S.h)) {
        bad('the tag column is not the tag column of the Layout');
      }
      const veil = box(st.querySelector('.st-veil'));
      if (!near(veil.l, S.tag) || !near(veil.r, S.nowX - 3) || veil.t < S.rail - 0.6 || veil.b > S.h + 0.6) {
        bad('the past zone does not lie between the tags and the now-line');
      }
      for (const side of ['R', 'L']) {
        const el = st.querySelector(`.st-tag.hand-${side}`);
        const one = laneOf(side);
        const at = box(el);
        if (!near(at.t, one.y) || !near(at.h, one.h) || at.l < -0.6 || at.r > S.tag + 0.6) bad(`the tag of ${side} is not beside its lane`);
        if (el.classList.contains('ctx') !== Boolean(one.context)) bad(`the tag of ${side} and whether its hand is practised`);
        const letter = el.querySelector('.lbl');
        const shape = el.querySelector('i');
        const ground = colour(styleOf(el).backgroundColor);
        if (styleOf(letter).display !== 'none') {
          if (letter.textContent !== side) bad(`the tag of ${side} reads ${letter.textContent}`);
          lettering(letter, `the letter ${side} of the tag`);
          const inside = box(letter);
          if (inside.l < at.l - 0.6 || inside.r > at.r + 0.6) bad(`the letter ${side} leaves its tag`);
          pair(one.context ? 'tag letter (context)' : 'tag letter', colour(styleOf(letter).color), ground, 4.5);
        } else if (one.h >= S.label) {
          bad(`the tag of ${side} has room for its letter and does not show it`);
        }
        // A hand is never told by colour alone: its shape is there in every form of the tag.
        const mark = box(shape);
        if (mark.w < 5 || mark.h < 5 || mark.t < at.t - 0.6 || mark.b > at.b + 0.6) bad(`the shape of the tag of ${side}`);
        if ((styleOf(shape).borderRadius !== '0px') !== (side === 'R')) {
          bad(`the shape of ${side} is not its own (round for the right hand, square for the left)`);
        }
        pair(one.context ? 'tag shape (context)' : 'tag shape', colour(styleOf(shape).backgroundColor), ground, 3);
        // The tag stands between lines of ink: the rail's rule, the foot, and the line down its right side.
        const line = colour(styleOf(st.querySelector('.st-tags')).borderRightColor);
        measured(
          one.context ? 'tag (context)' : 'tag', one.context ? ratio(ground, sheet) : edge(ground, line, sheet), one.context ? 1 : 3,
        );
        if (!one.context && ratio(ground, tokenOf(side === 'R' ? '--brass' : '--lh')) > 1.001) {
          bad(`the tag of ${side} is not in the colour of its hand`);
        }
      }

      // The columns: only those near the window, each showing what the Display says is struck there.
      const indexAt = new Map(plan.tiles.map((tile, index) => [tile.px, index]));
      const columns = [...st.querySelectorAll('.st-col')];
      const lineSpots = [...st.querySelectorAll('.st-bar')].map((el) => box(el).l);
      const beatSpots = [...st.querySelectorAll('.st-beat')].map((el) => box(el).l);
      const shown = new Set();
      const lanes = { R: [], L: [] };
      let ahead = 0;
      for (const el of columns) {
        const i = indexAt.get(parseFloat(el.style.left));
        if (i === undefined || shown.has(i)) {
          bad(`a column at ${el.style.left} that is no step, or one step twice`);
          continue;
        }
        shown.add(i);
        const tile = plan.tiles[i];
        const again = stepAt(i) !== i;
        if (again) seen.again += 1;
        const look = again ? '' : part.stepLook(P, i); // behind the repeat sign all of it is still to come
        const out = el.classList.contains('out');
        const under = el.classList.contains('under');
        if ([...el.classList].filter((cls) => cls !== 'out' && cls !== 'under').join(' ') !== (look ? `st-col ${look}` : 'st-col')) {
          bad(`step ${i} is drawn as "${el.className}", not "${look}"`);
        }
        // At rest what has gone by without a verdict ends at the now-line, where its names or the count of its run reach it.
        // (What lies after a stretch that is played through looks the same, and is ahead of the line.)
        const [from, to] = [tile.px, tile.px + tile.wide].map((px) => offset + px - (S.nowX - 3));
        if (under !== (rest && look === 'dim gone' && from < 0 && to > 0)) {
          bad(`step ${i} (${look}), from ${from} to ${to} px after the now-line, is ${under ? '' : 'not '}cut off there`);
        }
        if (rest && look === 'dim gone' && from > 0) seen.after += 1;
        const judged = look.startsWith('v');
        const result = P.results[i];
        const sides = ['R', 'L'].filter((side) => tile[side]);
        if (el.childElementCount !== sides.length) bad(`step ${i} has ${el.childElementCount} tiles for ${sides.length} hands`);
        let whole = sides.length > 0;
        sides.forEach((side, n) => {
          const el2 = el.children[n];
          if (!el2) return;
          const want = tile[side];
          const view = steps[stepAt(i)][side];
          const one = laneOf(side);
          const told = i === nextOf[side];
          const what = `step ${i} ${side}`;
          if (!el2.classList.contains('st-t') || !el2.classList.contains(`hand-${side}`)) bad(`${what}: not the tile of its hand`);
          // The names of the plan, from the top row down and from left to right in a row; a pip for a key not named.
          const lettered = [...el2.querySelectorAll(':scope > .nm, :scope > .st-r > .nm')];
          const drawn = want.rows.flat();
          if (
            lettered.map((svg) => svg.outerHTML).join('|') !== drawn.map((one2) => markup(glyphs.nameSvg(one2, { label: null }))).join('|')
          ) {
            bad(`${what}: the names drawn are not ${drawn.join(' ')}`);
          }
          const pips = [...el2.querySelectorAll('.st-p > i')];
          if (pips.length !== want.pips || (one.rows >= 1 && drawn.length + pips.length !== Math.min(view.keys.length, drawn.length + 4))) {
            bad(`${what}: ${pips.length} pips and ${drawn.length} names for ${view.keys.length} keys`);
          }
          // So it stays while its step is due: in the block, or on its corner, clear of the names and of the next tile.
          if (el.classList.contains('due') && pips.length) {
            const { l, r, b } = box(el2);
            const after = plan.tiles.find((later, j) => j > i && later[side]);
            for (const dot of pips.map(box)) {
              if (dot.w < 3) bad(`${what}: due, and a key that is not named has no pip`);
              if ((after && dot.r > l + after.px - tile.px - 1) || dot.b > b + 4) bad(`${what}: a pip in the next tile, or under the lane`);
              if (want.tight && (dot.w < 6 || dot.l < r - 3)) bad(`${what}: a pip on the names of its block`);
            }
            if (want.tight) seen.corner += 1;
          }
          // The same keys again are a slash, but not where they are what the hand strikes next.
          const slash = want.kind === 'slash';
          if (one.rows >= 1 && slash !== Boolean(view.same)) bad(`${what}: the slash and whether the keys are the same again`);
          if (el2.classList.contains('sl') !== slash || Boolean(el2.querySelector('.st-s.big')) !== (slash && want.big)) {
            bad(`${what}: the slash`);
          }
          if (el2.classList.contains('told') !== (slash && told)) {
            bad(`${what}: ${told ? 'the next strike of its hand is not written out' : 'written out, and not the next strike of its hand'}`);
          }
          const shows = (el3) => styleOf(el3).display !== 'none';
          if (slash && !out && shows(el2.querySelector('.st-s')) === told) bad(`${what}: its slash`);
          if (
            !out && lettered.length
            && lettered.some((svg) => !shows(svg.parentElement === el2 ? svg : svg.parentElement)) !== (slash && !told)
          ) {
            bad(`${what}: its names`);
          }
          if (el2.classList.contains('dot') !== one.rows < 1) bad(`${what}: the dot`);
          const count = el2.querySelector(':scope > .st-x > .lbl');
          const left = view.run.length - view.run.index;
          if (Boolean(count) !== Boolean(want.runAt)) bad(`${what}: the count of its run`);
          if (count && (count.textContent !== `\u00d7${left}` || left < 3 || slash)) {
            bad(`${what}: the count reads ${count.textContent} for a run of ${left} to go`);
          }
          if (count && !out && box(count).r > offset + tile.px + tile.wide + 0.6) bad(`${what}: its count is wider than the plan says`);
          if (
            Boolean(el2.querySelector('.st-w'))
            !== (Boolean(D.chart.steps[stepAt(i)].rolled) && view.keys.length > 1 && one.rows >= 1 && !slash)
          ) {
            bad(`${what}: the sign of a rolled chord`);
          }
          seen.names += slash && !told ? 0 : lettered.length;
          seen.pips += want.pips;
          if (slash && told) seen.told += 1;
          else if (slash) seen.slashes += 1;
          if (one.rows < 1) seen.dots += 1;

          // Its verdict, when it has one: the shape of the status, and a cross for each wrong key on the upper tile.
          // (A column that is out of sight need not have been given its mark.)
          const marks = [...el2.querySelectorAll(':scope > .st-v')];
          if (marks.length > (judged ? 1 : 0) || (judged && !out && !marks.length)) bad(`${what}: ${marks.length} verdict marks`);
          if (judged && marks[0]) {
            const mark = marks[0];
            if (mark.firstElementChild.outerHTML !== markup(glyphs.iconSvg(glyphs.STATUS_ICON[result.status]))) {
              bad(`${what}: the mark is not the one of "${result.status}"`);
            }
            const crosses = mark.querySelectorAll('.st-bad > .ic').length;
            const wrong = n === 0 ? Math.min(3, result.wrong) : 0;
            if (crosses !== wrong) bad(`${what}: ${crosses} crosses for ${result.wrong} wrong keys`);
            if (Boolean(mark.querySelector('.st-bad.many')) !== (n === 0 && result.wrong > 3)) {
              bad(`${what}: the bar for more than three wrong keys`);
            }
          }

          // Out of sight is not drawn at all, and only at rest, where the tag column would cut it in two or touch it.
          if ((styleOf(el).display === 'none') !== out) {
            bad(`${what}: ${out ? 'taken out of sight and still drawn' : 'in sight and not drawn'}`);
          }
          const crossed = judged && result.wrong > 1 ? (Math.min(3, result.wrong) * (sizes.cross + 1) - 1) / 2 : 0;
          if (rest && out !== tile.px - (judged ? Math.max(S.mark / 2, crossed) : 0) + offset < S.tag + 2) {
            bad(`${what}: out of sight wrongly`);
          }
          if (!rest && out) bad(`${what}: taken out of sight while the strip runs`);
          if (out) {
            seen.trimmed += 1;
            return;
          }

          // What lies before the first step is not played, and does not show while that is counted in.
          const gone = look.includes('gone');
          if (counting && (judged || gone)) {
            seen.before += 1;
            if ([el2, ...marks].some((one2) => styleOf(one2).visibility !== 'hidden')) {
              bad(`${what}: in sight while a later step is counted in to`);
            }
            return;
          }

          // Where it stands. The names give way to the verdict; while they show, the sheet lies behind them, so
          // that a beat line at the same place does not run through them.
          const at = box(el2);
          if ((styleOf(el2).visibility === 'hidden') !== judged) bad(`${what}: its names and its verdict`);
          const paper = colour(styleOf(el2).backgroundColor);
          if (!judged && !gone && one.rows >= 1 && ratio(paper, sheet) > 1.001) bad(`${what}: not on the sheet`);
          if (gone && paper.a > 0) bad(`${what}: gone by, and it covers the now-line`);
          if (under) {
            const [, end] = /calc\(100% - ([\d.]+)px\)/.exec(styleOf(el2).clipPath) || [];
            if (!near(at.l + Number(end), S.nowX - 3)) bad(`${what}: gone by, and it ends at ${at.l + Number(end)}, not at the now-line`);
            seen.under += 1;
          } else if (styleOf(el2).clipPath !== 'none') bad(`${what}: cut off where it need not be`);
          if (!near(at.l, offset + tile.px, 0.6) || !near(at.t, want.top)) {
            bad(`${what}: at ${at.l.toFixed(1)}, ${at.t.toFixed(1)}; planned at ${offset + tile.px}, ${want.top}`);
          }
          if (!judged && at.w > want.w + 0.6) bad(`${what}: ${at.w.toFixed(1)} px wide, planned ${want.w}`);
          if (!judged && !near(at.h, want.h, 1)) bad(`${what}: ${at.h.toFixed(1)} px high, planned ${want.h}`);
          if (at.t < one.y - 0.6 || at.b > one.y + one.h + 0.6) bad(`${what}: outside its lane`);
          if (rest && !judged && at.l < S.tag + 1.4 && at.r > S.tag + 0.6) {
            bad(`${what}: cut in two by the tag column, or flush against it`);
          }
          if (!judged) {
            if (at.r > S.w + 0.6 || at.l < S.nowX) whole = false;
            const due = look === 'due';
            // The block of the step that is due: its colour reaches 3 px beyond the names, less where the next tile is near,
            // and a keyline of 2 px goes round it.
            const block = due ? styleOf(el2, '::before') : null;
            const reach = due ? { l: at.l - 3 - 2, r: at.r + want.over + 2, t: at.t - 5, b: at.b + 5 } : at;
            if (due) {
              seen.due += 1;
              if (at.w > want.block + 0.6) bad(`${what}: its block goes round ${at.w.toFixed(1)} px, planned ${want.block}`);
              if (block.content === 'none' || !near(-parseFloat(block.right), want.over, 0.05) || !near(-parseFloat(block.left), 3, 0.05)) {
                bad(`${what}: the block of the due step`);
              }
              if (reach.b > S.h + 0.6 || reach.t < S.rail - 2.6) bad(`${what}: the block of the due step leaves the lanes`);
              const fill = colour(block.backgroundColor);
              const lines = block.boxShadow.match(/rgba?\([^)]+\)[^,]*/g) || [];
              const keyline = colour(lines[0]);
              const hue = tokenOf(side === 'R' ? '--brass' : '--lh');
              if (!/\) 0px 0px 0px 2px$/.test(lines[0])) bad(`${what}: the keyline of its block: ${block.boxShadow}`);
              if (P.state === 'paused') {
                // Held, nothing is due yet: the block is an outline of its hand's colour.
                seen.outlines += 1;
                if (ratio(fill, sheet) > 1.001 || lines.length !== 2 || ratio(colour(lines[1]), hue) > 1.001) {
                  bad(`${what}: held, and its block is not an outline: ${block.boxShadow}`);
                }
                measured(`outline of the held step ${side}`, edge(hue, keyline, sheet), 3);
              } else {
                if (ratio(fill, hue) > 1.001 || lines.length !== 1) bad(`${what}: its block is not in the colour of its hand`);
                measured(`due block ${side}`, edge(fill, keyline, sheet), 3);
              }
              pair(`name on the due block ${side}`, colour(styleOf(el2).color), fill, 4.5);
            } else {
              pair(look ? 'name outside the stretch or gone by' : 'name', colour(styleOf(el2).color), sheet, 4.5);
            }
            for (const svg of slash && !told ? [] : lettered) {
              seen.texts += 1;
              const size = parseFloat(styleOf(svg).fontSize);
              seen.leastText = Math.min(seen.leastText, size);
              if (size < 25 - 0.05 || svg.getBoundingClientRect().height < 0.7776 * 25 - 0.6) bad(`${what}: a name of ${size} px`);
            }
            if (count && styleOf(count).visibility !== 'hidden') {
              lettering(count, `${what}: the count`);
              const style = styleOf(count);
              const ink = box(count);
              // The lettering is moved so that its capitals stand in the middle of its line (style.css .lbl).
              const set = new DOMMatrixReadOnly(style.transform);
              const middle = (ink.t + ink.b) / 2 - set.f;
              const half = (0.72 * parseFloat(style.fontSize) * set.d) / 2;
              if (!near(middle, want.top + want.runY, 1.5)) {
                bad(`${what}: the count stands at ${middle.toFixed(1)}, planned ${want.top + want.runY}`);
              }
              if (middle - half < one.y + 0.4 || middle + half > one.y + one.h - 0.4) bad(`${what}: the count leaves its lane`);
              if (due && want.runNear) bad(`${what}: a count close to its names shows while its step is due`);
              // It begins with its names, or a little further left when it would run into the bar line after it.
              if (!near(ink.l, at.l - want.runBack, 1)) {
                bad(`${what}: the count begins at ${ink.l.toFixed(1)}, planned ${(at.l - want.runBack).toFixed(1)}`);
              }
              if (want.runBack) seen.back += 1;
              pair('count of a run', colour(style.color), sheet, 4.5);
              seen.counts += 1;
              // It may be wider than its name and reach a line: then the line stops for it.
              const patch = styleOf(count.parentElement, '::before');
              const over = [...lineSpots, ...beatSpots].filter((x) => x + 3 > ink.l && x < ink.r);
              seen.overLines += over.length;
              if (want.runBack && over.some((x) => lineSpots.includes(x))) bad(`${what}: the count runs into the bar line after it`);
              const under = colour(patch.backgroundColor);
              if (gone ? under.a > 0 : patch.content === 'none' || ratio(under, sheet) > 1.001) {
                bad(`${what}: the count and the sheet behind it`);
              }
              if (parseFloat(patch.width) < ink.w || !near(parseFloat(patch.height), 2 * half, 0.6)) {
                bad(`${what}: the count is larger than the sheet behind it`);
              }
            }
            for (const x of [...lineSpots, ...beatSpots]) {
              if (x + 2 > at.l && x < at.r) seen.overLines += 1;
              // A bar line stands in no name. The block of the step that is due may reach it, and in a very small window the pips.
              const may = 0.5 + (due ? want.over + 2 : 0) + (Math.min(window.innerWidth, window.innerHeight) < 340 ? 2 : 0);
              if (lineSpots.includes(x) && x + 3 > reach.l && x < reach.r - may) {
                bad(`${what}: a bar line stands ${(reach.r - x).toFixed(1)} px into it`);
              }
            }
            lanes[side].push({ i, due, ...reach });
          }
          for (const mark of marks) {
            const spot = box(mark);
            if (spot.b < -100) continue; // moved away for the pinned one
            seen.marks += 1;
            if (!near((spot.l + spot.r) / 2, offset + tile.px, 0.8) || !near(spot.w, sizes.mark[side]) || !near(spot.h, sizes.mark[side])) {
              bad(`${what}: its mark is not on the instant of the step`);
            }
            if (spot.t < one.y - 0.6 || spot.b > one.y + one.h + 0.6) bad(`${what}: its mark leaves the lane`);
            if (rest && spot.l < S.tag + 1.4) bad(`${what}: its mark is cut by the tag column, or flush against it`);
            checkInk(mark, result);
            for (const cross of mark.querySelectorAll('.st-bad > .ic')) {
              const one2 = box(cross);
              seen.crosses += 1;
              if (one2.w < 7.4 || one2.t < S.rail - 0.6 || one2.b > S.h - 3 + 0.6) {
                bad(`${what}: a cross of ${one2.w} px, or outside the lanes`);
              }
              if (rest && one2.l < S.tag - 0.1) bad(`${what}: a cross is cut by the tag column`);
              if (rest && spot.r <= now.l && one2.r > now.l + 0.1) {
                bad(`${what}: a cross lies on the now-line (${one2.r.toFixed(1)} over ${now.l})`);
              }
              pair('cross of a wrong key', colour(styleOf(cross).color), hatch, 3);
            }
          }
        });
        if (whole && i > P.step) ahead += 1;
      }
      for (const side of ['R', 'L']) {
        if (
          nextOf[side] >= 0 && plan.tiles[nextOf[side]][side].kind === 'slash' && shown.has(nextOf[side])
          && !st.querySelector(`.st-t.told.hand-${side}`)
        ) {
          bad(`the next strike of ${side} is a slash`);
        }
      }
      seen.columns += columns.length;
      seen.mostColumns = Math.max(seen.mostColumns, columns.length);
      seen.mostNodes = Math.max(seen.mostNodes, root.querySelectorAll('*').length);
      // Only the columns near the window: what is in sight and the longest gap and four slots on each side of it.
      const most = Math.ceil((S.w + 2 * (S.gapCap + 4) * S.slot) / S.slot) + 3;
      if (columns.length > most || columns.length >= steps.length / 2) {
        bad(`${columns.length} columns in the document, where ${most} are near the window`);
      }
      // Every step in sight is in the document, and the step that is due is drawn as such.
      for (let i = 0; i < plan.tiles.length; i++) {
        const at = offset + plan.tiles[i].px;
        if (at + plan.tiles[i].w > 0 && at < S.w && !shown.has(i)) bad(`step ${i} is in sight and not in the document`);
      }
      const inRange = P.step >= range.from && P.step <= range.to;
      if (st.querySelectorAll('.st-col.due').length !== (inRange && shown.has(P.step) ? 1 : 0)) {
        bad('the step that is due is not the one drawn as due');
      }
      if (rest && inRange && !shown.has(P.step)) bad('the step that is due is not in the document');
      // Names never run into one another, and the block of the due step keeps out of the next names: by 4 px, of which a
      // syllable that fills its place gives 2 to the colour of its block.
      for (const side of ['R', 'L']) {
        const row = lanes[side].sort((a, b) => a.l - b.l);
        for (let n = 1; n < row.length; n++) {
          const clear = row[n].l - row[n - 1].r;
          if (clear < -0.5) bad(`${side}: step ${row[n - 1].i} reaches ${(-clear).toFixed(1)} px into step ${row[n].i}`);
          if (!row[n - 1].due) continue;
          seen.leastClear = Math.min(seen.leastClear, clear);
          const least = naming === 'letters' ? 4 : 2;
          if (clear < least - 0.5) bad(`${side}: ${clear.toFixed(1)} px from the block of the due step to the next name`);
        }
      }
      // Look-ahead: with play in the stretch and steps left to play, two more of them are in sight whole.
      if (rest && inRange && P.step + 3 <= range.to && S.w <= 900) {
        seen.leastAhead = Math.min(seen.leastAhead, ahead);
        if (ahead < 2) bad(`only ${ahead} steps ahead are in sight`);
      }
      // Counted in to, the first step stands clear of the now-line until the last beat, and the next one is in sight too.
      if (counting) {
        const first = plan.tiles[P.step].px + offset;
        if (first < S.nowX + S.nowGap - 0.6 || first > S.nowX + S.nowGap + lead + 1) {
          bad(`the first step stands at ${first} while it is counted in to`);
        }
        if (P.step + 3 <= range.to && ahead < 1) bad('no step after the first is in sight while that is counted in to');
      }

      // The mark of the step that was finished last is in sight: at its own place, or pinned behind the now-line.
      const before = Math.min(P.step, range.to + 1) - 1;
      const pins = [...st.querySelectorAll('.st-pin')];
      if (pins.length !== 2) bad('not two pins');
      const pinned = pins.filter((el) => el.childElementCount && box(el).b > -100);
      const last = before >= range.from && P.results[before] && glyphs.STATUS_ICON[P.results[before].status] ? P.results[before] : null;
      const gonePast = Boolean(last) && shown.has(before) && plan.tiles[before].px - S.mark / 2 + offset < S.tag + sizes.pin;
      // What is still to be played is not covered by the verdict on what was.
      const wantPin = gonePast && (P.step > range.to || part.pinFits(S, sizes, plan.tiles[P.step].px + offset));
      if (gonePast && !wantPin) {
        seen.noRoom += 1;
        if (rest) bad('at rest the pinned mark has no room');
      }
      const sidesBefore = last ? ['R', 'L'].filter((side) => plan.tiles[before][side]) : [];
      if (pinned.length !== (wantPin ? sidesBefore.length : 0)) {
        bad(`${pinned.length} pinned marks, expected ${wantPin ? sidesBefore.length : 0}`);
      }
      if (last && !shown.has(before) && rest) bad('the step that was finished last is not in the document');
      const blocks = [...st.querySelectorAll('.st-col.due .st-t')].map((el) => box(el).l - 5); // with its keyline
      pinned.forEach((el, n) => {
        const side = sidesBefore[n];
        if (!side) return;
        const want = plan.tiles[before][side];
        const at = box(el);
        seen.pins += 1;
        if (!el.classList.contains(`hand-${side}`) || !el.classList.contains(`s-${last.status}`)) {
          bad(`the pinned mark is "${el.className}"`);
        }
        if (el.firstElementChild.outerHTML !== markup(glyphs.iconSvg(glyphs.STATUS_ICON[last.status]))) {
          bad('the pinned mark is not the one of its status');
        }
        if (!near(at.l, S.tag + sizes.pin) || !near((at.t + at.b) / 2, want.cy, 0.8) || !near(at.w, sizes.mark[side])) {
          bad(`the pinned mark of ${side} is not in its place`);
        }
        if (at.l < S.tag - 0.6 || at.r > S.nowX - 3 + 0.6) bad('the pinned mark leaves the past zone');
        if (at.r > Math.min(...blocks) + 0.6) bad('the pinned mark lies over the step that is due');
        checkInk(el, last);
        const crosses = [...el.querySelectorAll('.st-bad > .ic')];
        if (crosses.length !== (n === 0 ? Math.min(3, last.wrong) : 0)) {
          bad(`the pinned mark has ${crosses.length} crosses for ${last.wrong} wrong keys`);
        }
        for (const cross of crosses) {
          const one = box(cross);
          seen.crosses += 1;
          if (one.l < S.tag - 0.6 || one.r > S.nowX - 3 + 0.6 || one.t < S.rail - 0.6 || one.b > S.h - 3 + 0.6) {
            bad('a cross of the pinned mark leaves the past zone');
          }
          pair('cross of a wrong key', colour(styleOf(cross).color), hatch, 3);
        }
      });

      // Bar lines: each a target for a tap that knows its step; the signs for sections, the stretch, the loop and the end.
      const ends = part.stretchLines(plan, range);
      const lineAt = new Map(plan.lines.map((line, k) => [line.px, k]));
      const inkOfLines = new Set();
      const strokes = [];
      for (const el of st.querySelectorAll('.st-bar')) {
        const k = lineAt.get(parseFloat(el.style.left));
        if (k === undefined) {
          bad(`a bar line at ${el.style.left} that is none`);
          continue;
        }
        const line = plan.lines[k];
        const want = ['st-bar'];
        if (line.final) want.push('fin');
        if (line.section) want.push('sec');
        if (loop && k === ends.from) want.push('rep-a');
        if (k === ends.to) want.push(loop ? 'rep-b' : 'end');
        else if (line.again) want.push('rep-b');
        if (el.className !== want.join(' ')) bad(`bar line ${k} is "${el.className}", not "${want.join(' ')}"`);
        if (el.dataset.step !== (line.final ? undefined : String(line.step))) bad(`bar line ${k} seeks to ${el.dataset.step}`);
        const at = box(el);
        if (!near(at.l, offset + line.px) || !near(at.t, 0) || !near(at.h, S.h) || !near(at.w, Math.max(el.clientLeft, line.w), 0.6)) {
          bad(`bar line ${k} is not in its place`);
        }
        if (el.clientLeft !== (want.includes('fin') || want.includes('rep-b') ? 2 : 3)) bad(`bar line ${k} is ${el.clientLeft} px wide`);
        seen.bars += 1;
        if (want.length > 1) seen.signs += 1;
        inkOfLines.add(styleOf(el).borderLeftColor);
        // Behind the last bar the sheet is empty, and says so.
        if (Boolean(el.querySelector('.st-fine')) !== line.final) bad(`bar line ${k}: what stands behind the end of the song`);
        if (line.final && at.l < S.w - 40) {
          const word = el.querySelector('.st-fine');
          const spot = box(word);
          seen.ended += 1;
          if (word.textContent !== 'The end' || spot.l < at.l + 6 + 8 || spot.t < S.rail || spot.b > S.h) {
            bad(`"${word.textContent}" behind the end of the song, at ${JSON.stringify(spot)}`);
          }
          // The rule between the lanes would strike the words out if they were not on a patch of the sheet.
          if (ratio(colour(styleOf(word).backgroundColor), sheet) > 1.001) {
            bad('the words behind the end of the song let the rule between the lanes through');
          }
          lettering(word, 'the word behind the end of the song');
          pair('the word behind the end of the song', colour(styleOf(word).color), sheet, 4.5);
        }
        const dots = styleOf(el, '::after');
        if ((dots.content !== 'none') !== (want.includes('rep-a') || want.includes('rep-b'))) {
          bad(`bar line ${k}: the dots of the repeat sign`);
        }
        if (dots.content !== 'none' && parseFloat(dots.top) + parseFloat(dots.height) > S.rail - 2 + 0.05) {
          bad(`bar line ${k}: the dots of the repeat sign leave the rail`);
        }
        // What a sign has beside its bar line keeps clear of the lettering in the rail: 1 px for the dots, 2 for a stroke.
        for (const [sign, least] of [[styleOf(el, '::before'), 2], [dots, 1]]) {
          if (sign.content === 'none') continue;
          const l = at.l + el.clientLeft + parseFloat(sign.left);
          strokes.push({ k, l: l - least, r: l + parseFloat(sign.width) + least });
        }
      }
      for (const ink of inkOfLines) pair('bar line', colour(ink), sheet, 3);
      const beatAt = new Set(plan.beats.map((beat) => beat.px));
      for (const el of st.querySelectorAll('.st-beat')) {
        seen.beats += 1;
        if (!beatAt.has(parseFloat(el.style.left))) bad(`a beat line at ${el.style.left} that is none`);
      }
      const beat = st.querySelector('.st-beat');
      if (beat) pair('beat line (faint by design)', colour(styleOf(beat).borderLeftColor), sheet, 1.5);

      // The rail: the labels of the plan, each in the room it was given, none over another.
      const labelAt = new Map(plan.labels.map((label, k) => [label.px, k]));
      const rail = [];
      for (const el of st.querySelectorAll('.st-lab')) {
        const k = labelAt.get(parseFloat(el.style.left));
        if (k === undefined) {
          bad(`a rail label at ${el.style.left} that is none`);
          continue;
        }
        const label = plan.labels[k];
        const letter = el.querySelector('.st-let > .lbl');
        const number = el.querySelector('.st-no > .lbl');
        const symbol = el.querySelector(':scope > .lbl.sym');
        if ((letter ? letter.textContent : '') !== label.letter) bad(`label ${k}: the rehearsal letter`);
        if ((number ? number.textContent : '') !== (label.number ? String(label.number) : '')) bad(`label ${k}: the bar number`);
        if ((symbol ? symbol.innerHTML : '') !== (label.chord ? markup(glyphs.chordHtml(label.chord)) : '')) bad(`label ${k}: the harmony`);
        const at = box(el);
        seen.labels += 1;
        seen.labelShare = Math.max(seen.labelShare, at.w / label.w);
        if (at.w > label.w + 0.6) bad(`label ${k} ("${el.textContent}") is ${at.w.toFixed(1)} px wide and was given ${label.w}`);
        // Pushed out by the label after it: hidden at rest once that one has taken over, never while the strip runs.
        const pusher = plan.labels[k + 1];
        if (el.classList.contains('cut')) {
          seen.cutLabels += 1;
          if (!rest) bad(`label ${k} is hidden while the strip runs`);
          if (!pusher || pusher.step > P.step) bad(`label ${k} is hidden while its harmony holds`);
          continue;
        }
        if (at.r <= 0 || at.l >= S.w) continue;
        if (at.t < -0.6 || at.b > S.rail - 2 + 0.6) bad(`label ${k} leaves the rail`);
        if (rest && at.l < -0.6) {
          seen.pushedLabels += 1;
          if (!pusher || pusher.step <= P.step) bad(`label ${k} stands cut by the edge of the strip after the next one took over`);
          if (at.r < 40) bad(`label ${k} is pushed out all but ${at.r.toFixed(1)} px while its harmony holds`);
        }
        for (const one of [letter, number, symbol]) if (one) lettering(one, `label ${k}`);
        if (number) {
          // The block of ink is an image of one colour (view-strip.css says why).
          const inks = (styleOf(number.parentElement).backgroundImage.match(/rgba?\([^)]+\)/g) || []).map(colour);
          if (!inks.length || inks.some((ink) => ratio(ink, inks[0]) > 1.001)) bad(`label ${k}: the number stands on no block of ink`);
          else pair('bar number', colour(styleOf(number).color), inks[0], 4.5);
        }
        if (symbol) pair('harmony', colour(styleOf(symbol).color), sheet, 4.5);
        if (letter) pair('rehearsal letter', colour(styleOf(letter).color), sheet, 4.5);
        rail.push({ k, ...at });
      }
      rail.sort((a, b) => a.l - b.l);
      for (let n = 1; n < rail.length; n++) {
        if (rail[n - 1].r + 8 > rail[n].l + 0.6) {
          bad(`rail labels ${rail[n - 1].k} and ${rail[n].k} stand ${(rail[n].l - rail[n - 1].r).toFixed(1)} px apart`);
        }
      }
      // No bar line through a label, nor in the 8 px beside it where the dots of a repeat sign go. (In a window under
      // 360 px a bar can be too narrow for that; there the line must at least stop under the label.)
      const clear = S.w >= 360 ? 8 : 0;
      for (const label of rail) {
        for (const x of lineSpots) {
          if (x < label.r + clear - 0.6 && x + 3 > label.l - clear + 0.6) {
            bad(`a bar line at ${x.toFixed(1)} beside or in rail label ${label.k} (${label.l.toFixed(1)} to ${label.r.toFixed(1)})`);
          }
        }
        for (const { k, l, r } of clear ? strokes : []) {
          if (l < label.r - 0.1 && r > label.l + 0.1) {
            bad(`the sign at bar line ${k} is too near to rail label ${label.k}`);
          }
        }
      }
      for (const el of st.querySelectorAll('.st-lab')) {
        if (ratio(colour(styleOf(el).backgroundColor), sheet) > 1.001) {
          bad('a rail label that is not on the sheet');
        }
      }
      if (rest && !rail.length && plan.labels.length) bad('no label in the rail');

      // Hold bars: in the hand's colour, level with their names, never through names of their own hand.
      for (const side of ['R', 'L']) {
        const holdAt = new Map(plan.holds[side].map((hold, k) => [hold.px, k]));
        for (const el of st.querySelectorAll(`.st-h.hand-${side}`)) {
          const k = holdAt.get(parseFloat(el.style.left));
          if (k === undefined) {
            bad(`a hold bar of ${side} at ${el.style.left} that is none`);
            continue;
          }
          const hold = plan.holds[side][k];
          const one = laneOf(side);
          const at = box(el);
          const outside = hold.step < range.from || hold.step > range.to;
          if (el.classList.contains('dim') !== outside) bad(`the hold bar of step ${hold.step} and whether it lies in the stretch`);
          // At rest it runs under the tag column until less than 12 px of it would be left; then it is not drawn.
          // What was held before the first step is not shown while that is counted in.
          const out = el.classList.contains('out');
          if (out !== ((counting && hold.step < P.step) || (rest && hold.px + hold.w + offset < S.tag + 12))) {
            bad(`the hold bar of step ${hold.step} ${side}: ${out ? 'out of sight' : 'in sight'} wrongly`);
          }
          if ((styleOf(el).display === 'none') !== out) {
            bad(`the hold bar of step ${hold.step} ${side}: ${out ? 'taken out of sight and still drawn' : 'in sight and not drawn'}`);
          }
          if (out) {
            seen.spent += 1;
            continue;
          }
          seen.holds += 1;
          if (
            !near(at.l, offset + hold.px) || !near(at.w, hold.w) || !near(at.t, hold.y) || at.t < one.y - 0.6 || at.b > one.y + one.h + 0.6
          ) {
            bad(`the hold bar of step ${hold.step} ${side} is not in its place`);
          }
          for (const tile of lanes[side]) {
            if (tile.i !== hold.step && tile.l < at.r + 4 && tile.r > at.l && tile.t < at.b + 4 && tile.b > at.t - 4) {
              bad(`the hold bar of step ${hold.step} ${side} runs through step ${tile.i}`);
            }
          }
          const outline = colour(styleOf(el).boxShadow);
          if (outside) pair('hold bar outside the stretch (its outline)', outline, sheet, 3);
          else measured(`hold bar ${side}`, edge(colour(styleOf(el).backgroundColor), outline, sheet), 3);
        }
      }

      // The hand that is not practised: faint marks, in its own lane, only when a hand is left out.
      const marks = [...st.querySelectorAll('.st-c')];
      if ((marks.length > 0) !== (S.laneR.context || S.laneL.context)) bad(`${marks.length} marks of a hand that is not practised`);
      for (const el of marks) {
        const side = el.classList.contains('hand-R') ? 'R' : 'L';
        const one = laneOf(side);
        const at = box(el);
        seen.context += 1;
        if (!one.context || at.t < one.y - 0.6 || at.b > one.y + one.h + 0.6 || at.w < 3.4) {
          bad(`a context mark of ${side} outside its lane`);
        }
        if ((styleOf(el).borderRadius !== '0px') !== (side === 'R')) bad('a context mark without the shape of its hand');
      }
      if (marks.length) pair('context mark (faint by design)', colour(styleOf(marks[0]).backgroundColor), sheet, 1.5);
    }
  }
  return { problems, errors: [...fx.errors], seen };
}

// Besides the usual sizes, a phone with every bar of its browser on show, where the right hand has two rows, a small one
// on its side, and a window where the lower lane is only a band for marks.
for (const size of [...SIZES, '375x553', '568x320', '320x320']) {
  test(`in the view at ${size}: every fixture of the practice screen, light and dark`, async (t) => {
    const { context, page, problems } = await openFixture(size);
    try {
      const result = await page.evaluate(inspectFixtures, { themes: ['light', 'dark'], repeats: REPEATS });
      const { seen } = result;
      const { strip } = planned(size, 'both');
      const ours = [...result.errors, ...problems.script].filter(isOurs);
      const theirs = [...result.errors, ...problems.script].filter((text) => !isOurs(text));
      assert.deepEqual(ours, [], 'the strip threw');
      assert.deepEqual(problems.network, [], 'the page asked for something that is not its own');
      assert.deepEqual(result.problems, []);
      const told = `little was looked at: ${JSON.stringify(seen)}`;
      assert.ok(
        seen.states >= 80 && seen.running >= 20 && seen.names >= 500 && seen.slashes >= 150 && seen.marks >= 60 && seen.crosses >= 10
          && seen.due >= 100,
        told,
      );
      assert.ok(
        seen.pins >= (strip.w < 1000 ? 18 : 2) && seen.bars >= 150 && seen.signs >= 15 && seen.labels >= 150 && seen.context >= 50
          && seen.colours >= 2000,
        told,
      );
      assert.ok(seen.outlines >= 6 && seen.told >= 6 && seen.again >= 10 && seen.before >= 4 && seen.unheard >= 4 && seen.ended >= 4, told);
      assert.ok(seen.after >= 10, told);
      if (strip.w < 400) assert.ok(seen.noRoom >= 1, told);
      if (['360x640', '390x664', '375x553', '844x390'].includes(size)) assert.ok(seen.corner >= 2, told);
      if (SIZES.includes(size)) {
        assert.ok(seen.names >= 1000 && seen.counts >= 40 && seen.holds >= 250 && seen.spent >= 50 && seen.dots === 0, told);
      }
      if (SIZES.includes(size) && strip.w < 1000) assert.ok(seen.overLines >= 2, told); // in a wide one every name clears the beat lines
      if (size === '320x320') assert.ok(seen.dots >= 100, told);
      assert.ok(seen.leastText >= 25 - 0.05, `text of ${seen.leastText} px`);
      assert.ok(seen.labelShare <= 1 + TINY && seen.labelShare > 0.6, `the widest label takes ${seen.labelShare} of the room it was given`);
      if (theirs.length) t.diagnostic(`script errors that are not the strip's (${theirs.length}): ${theirs.slice(0, 3).join(' | ')}`);
      const lowest = Object.entries(seen.least).sort((a, b) => a[1] - b[1]).slice(0, 6).map(([what, value]) => `${what} ${value}`);
      t.diagnostic(
        `${seen.states} states (${seen.running} running by the clock), at most ${seen.mostColumns} columns and ${seen.mostNodes} elements `
          + `in the document; ${seen.names} names, ${seen.slashes} slashes, ${seen.pips} pips, ${seen.counts} counts, ${seen.marks} marks, `
          + `${seen.pins} pinned (${seen.noRoom} times without room), ${seen.crosses} crosses, ${seen.bars} bar lines (${seen.signs} with `
          + `a sign), ${seen.labels} labels (${seen.cutLabels} hidden after the next took over, ${seen.pushedLabels} shown partly pushed `
          + `out; the widest takes ${Math.round(seen.labelShare * 100)}% of its room), ${seen.holds} hold bars, ${seen.context} context `
          + `marks, ${seen.trimmed} tiles and ${seen.spent} hold bars out of sight at the tag column; ${seen.texts} texts (least `
          + `${Math.round(seen.leastText * 10) / 10} px); least look-ahead ${seen.leastAhead} steps; at least `
          + `${Math.round(seen.leastClear * 10) / 10} px from the due step to the next name; ${seen.colours} pairs of colours (lowest: `
          + `${lowest.join('; ')})`,
      );
    } finally {
      await context.close();
    }
  });
}

// RUNS IN THE PAGE. Where a finger can land on each bar that is in sight (a point in the rail and one in the
// upper lane, both on the bar and on nothing that is not the strip's), with the step the bar starts at; and a
// point on the tag column.
async function tapTargets() {
  const part = await import('/view-strip.js');
  const fx = window.fixture;
  const root = document.querySelector('.part-strip');
  const frame = root.getBoundingClientRect();
  const S = fx.layout.strip;
  const plan = part.planStrip(fx.display, S);
  const lineAt = new Map(plan.lines.map((line, k) => [line.px, k]));
  const bars = [];
  for (const el of root.querySelectorAll('.st-bar')) {
    const k = lineAt.get(parseFloat(el.style.left));
    const rect = el.getBoundingClientRect();
    const left = Math.max(rect.left, frame.left + S.tag + 4);
    const right = Math.min(rect.right, frame.right - 2);
    if (k === undefined || plan.lines[k].final || right - left < 14) continue;
    const x = Math.round((left + right) / 2);
    const points = [frame.top + S.rail / 2, frame.top + S.laneR.y + S.laneR.h / 2].map((y) => ({ x, y: Math.round(y) }));
    const free = points.filter((point) => document.elementFromPoint(point.x, point.y) === el);
    if (free.length) {
      bars.push({ k, step: fx.display.bars[k].firstStep, seeks: Number(el.dataset.step), ahead: left > frame.left + S.nowX, points: free });
    }
  }
  const tag = { x: Math.round(frame.left + S.tag / 2), y: Math.round(frame.top + S.laneR.y + S.laneR.h / 2) };
  return {
    bars, tag, state: fx.model.practice.state, seek: root.hasAttribute('data-seek'),
    cursor: bars.length ? getComputedStyle(root.querySelector('.st-bar')).cursor : '',
  };
}

// RUNS IN THE PAGE. Looks at a picture of it (PNG, base64) along the px of the rail over all lettering: at the edges
// of a label, and for 4 px beside it, there is the sheet and nothing else.
async function railEdges({ picture, scale }) {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(picture), (c) => c.charCodeAt(0))], { type: 'image/png' }));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const pen = canvas.getContext('2d');
  pen.drawImage(bitmap, 0, 0);
  const root = document.querySelector('.part-strip');
  const sheet = getComputedStyle(root).backgroundColor.match(/\d+/g).map(Number);
  const labels = [];
  for (const el of root.querySelectorAll('.st-lab:not(.cut)')) {
    const r = el.getBoundingClientRect();
    if (r.right <= 0 || r.right + 4 > bitmap.width / scale) continue;
    const from = Math.max(0, Math.floor((r.left - 4) * scale));
    const row = Math.ceil((r.top + 1) * scale);
    const { data } = pen.getImageData(from, row, Math.ceil((r.right + 4) * scale) - from, Math.floor((r.top + 3) * scale) - row);
    let most = 0;
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) most = Math.max(most, Math.abs(data[i + c] - sheet[c]));
    labels.push({ text: el.textContent.trim(), off: most, between: r.right * scale % 1 !== 0 });
  }
  return labels;
}

test('on a display at 125, 150 or 175 %: no hairline round a label of the rail', async () => {
  let between = 0;
  for (const [size, scale, theme] of [
    ['768x1024', 1.25, 'light'], ['768x1024', 1.5, 'dark'], ['390x664', 1.5, 'light'], ['1440x900', 1.5, 'light'],
    ['390x664', 1.75, 'dark'],
  ]) {
    const { context, page, problems } = await openFixture(size, { fixture: 'strip:short-bars', theme, scale });
    try {
      const picture = (await page.screenshot()).toString('base64');
      const labels = await page.evaluate(railEdges, { picture, scale });
      assert.ok(labels.length >= 3, `${size} at ${scale}: ${labels.length} labels`);
      assert.deepEqual(
        labels.filter((label) => label.off > 3), [], `${size} at ${scale}, ${theme}`,
      );
      between += labels.filter((label) => label.between).length;
      assert.deepEqual([...problems.script, ...problems.network].filter(isOurs), []);
    } finally {
      await context.close();
    }
  }
  assert.ok(between >= 10, `only ${between} labels end between two device px`);
});

// RUNS IN THE PAGE. In a picture of it (PNG, base64): the air over and under the lettering in the blocks of the rail,
// in CSS px. A row of px belongs to the lettering if one of its px is nearer to its colour than to the block's.
async function railAir({ picture, scale }) {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(picture), (c) => c.charCodeAt(0))], { type: 'image/png' }));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const pen = canvas.getContext('2d');
  pen.drawImage(bitmap, 0, 0);
  const FRAME = 2; // of a letter
  const rgb = (css) => css.match(/\d+/g).slice(0, 3).map(Number);
  const root = document.querySelector('.part-strip');
  const frame = root.getBoundingClientRect();
  const sheet = rgb(getComputedStyle(root).backgroundColor);
  const sheetInk = rgb(getComputedStyle(root.querySelector('.st-let')).color);
  const found = [];
  for (const el of root.querySelectorAll('.st-lab:not(.cut) :is(.st-no, .st-let)')) {
    const box = el.getBoundingClientRect();
    const text = el.firstElementChild.getBoundingClientRect();
    if (box.left < frame.left || box.right > frame.right) continue;
    const framed = el.classList.contains('st-let');
    const ink = rgb(getComputedStyle(el).color);
    const ground = framed ? sheet : sheetInk;
    const inset = framed ? FRAME : 0;
    const top = Math.round((box.top + inset) * scale);
    const rows = Math.round((box.bottom - inset) * scale) - top;
    const left = Math.round(text.left * scale);
    const wide = Math.round(text.right * scale) - left;
    const { data } = pen.getImageData(left, top, wide, rows);
    const far = (i, to) => Math.abs(data[i] - to[0]) + Math.abs(data[i + 1] - to[1]) + Math.abs(data[i + 2] - to[2]);
    const set = [];
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < wide; x++) {
        const i = 4 * (y * wide + x);
        if (far(i, ink) < far(i, ground)) {
          set.push(y);
          break;
        }
      }
    }
    found.push({ text: el.textContent, framed, over: set[0] / scale, under: (rows - 1 - set[set.length - 1]) / scale });
  }
  return found;
}

test('the numbers and letters of the rail stand in the middle of their blocks, whatever the px of the display', async () => {
  const seen = { numbers: 0, letters: 0 };
  for (const [size, scale] of [
    ['640x360', 1], ['640x360', 1.5], ['640x360', 3], ['390x664', 1], ['390x664', 3], ['768x1024', 1], ['1440x900', 1],
  ]) {
    const { context, page, problems } = await openFixture(size, { fixture: 'strip:section-start', scale });
    try {
      const picture = (await page.screenshot()).toString('base64');
      for (const { text, framed, over, under } of await page.evaluate(railAir, { picture, scale })) {
        const where = `${size} at ${scale}: ${framed ? 'letter' : 'number'} ${text}: ${over} px over, ${under} px under`;
        assert.ok(Math.min(over, under) >= (framed ? 0.6 : 1), where);
        assert.ok(Math.abs(over - under) <= 2, where);
        seen[framed ? 'letters' : 'numbers'] += 1;
      }
      assert.deepEqual([...problems.script, ...problems.network].filter(isOurs), []);
    } finally {
      await context.close();
    }
  }
  assert.ok(seen.numbers >= 10 && seen.letters >= 7, JSON.stringify(seen));
});

// RUNS IN THE PAGE. After a jump nothing behind the now-line has a verdict, and its names stay. The steps to jump to with the
// widest names just before them, by the plan: how far those would reach over the line.
async function widestBehind({ names, count }) {
  const { planStrip } = await import('/view-strip.js');
  const fx = window.fixture;
  fx.show({ ...fx.model, settings: { ...fx.model.settings, names } });
  const { x, y, h, rail, tag, nowX, nowGap } = fx.layout.strip;
  const { tiles } = planStrip(fx.display, fx.layout.strip);
  const found = tiles.map((tile, step) => {
    const here = nowX + nowGap - tile.px;
    const inSight = tiles.slice(Math.max(0, step - 8), step).filter((one) => one.px + here >= tag + 2);
    return { step, over: Math.max(-Infinity, ...inSight.map((one) => one.px + one.wide + here - (nowX - 3))) };
  });
  return { strip: { x, y, h, rail, tag, nowX }, steps: found.sort((a, b) => b.over - a.over || a.step - b.step).slice(0, count) };
}

// RUNS IN THE PAGE. In how many px two pictures of one place differ by more than 40 of 255 levels: the lettering of what is gone
// stands off from the now-line and from the sheet by more than that. (The edge of a name that is drawn a second time may do so
// as well, in a few px.)
async function differing(pictures) {
  const [one, other] = await Promise.all(pictures.map(async (base64) => {
    const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d');
    context.drawImage(picture, 0, 0);
    return context.getImageData(0, 0, picture.width, picture.height).data;
  }));
  let count = 0;
  for (let i = 0; i < one.length; i += 4) if ([0, 1, 2].some((k) => Math.abs(one[i + k] - other[i + k]) > 40)) count += 1;
  return count;
}

test('what has gone by without a verdict ends at the now-line, however wide its names are', async (t) => {
  const told = [];
  for (const size of ['360x640', '844x390', '768x1024', '1440x900']) {
    const { context, page, problems } = await openFixture(size);
    try {
      await page.addStyleTag({ content: '[data-without-gone] .st-col.gone { display: none; }' });
      for (const names of NAMES) {
        const { strip, steps } = await page.evaluate(widestBehind, { names, count: 3 });
        if (names === 'solfege') assert.ok(steps[0].over > 5, `${size}: no names reach over the now-line: the check shows nothing`);
        const part = { y: strip.y + strip.rail + 1, height: strip.h - strip.rail - 5 };
        const places = [
          { ...part, x: strip.x + strip.nowX - 3, width: 100 }, // the line and what is due
          { ...part, x: strip.x + strip.tag + 1, width: strip.nowX - 3 - strip.tag - 1 }, // the past zone
        ];
        for (const { step, over } of steps) {
          // Straight after the jump, and a step further on.
          for (const [due, marks] of [[step, {}], [step + 1, { [step]: 'hit' }]]) {
            await page.evaluate(({ at, results }) => {
              const fx = window.fixture;
              const { chart } = fx.model;
              fx.show({ ...fx.model, practice: fx.tools.practice(chart, { step: at, played: 'pending', marks: results }) });
            }, { at: due, results: marks });
            const seen = [[], []];
            for (const without of [false, true]) {
              await page.evaluate((on) => document.documentElement.toggleAttribute('data-without-gone', on), without);
              for (const [i, clip] of places.entries()) seen[i].push((await page.screenshot({ clip })).toString('base64'));
            }
            const where = `${size} in ${names}, ${due === step ? 'after a jump to' : 'one step after a jump to'} step ${step}`;
            const [across, left] = [await page.evaluate(differing, seen[0]), await page.evaluate(differing, seen[1])];
            assert.ok(across < 10, `${where}: ${across} px of what is gone lie on the now-line or after it (it would reach ${over} px)`);
            if (due === step) assert.ok(left > 50, `${where}: nothing is left of what is gone`);
          }
        }
        told.push(`${size} ${names} ${steps.map(({ over }) => Math.round(over)).join(', ')}`);
      }
      assert.deepEqual([...(await page.evaluate(() => window.fixture.errors)), ...problems.script].filter(isOurs), []);
    } finally {
      await context.close();
    }
  }
  t.diagnostic(`px that the widest names behind the now-line would reach over it: ${told.join('; ')}`);
});

test('the crosses of a step with many wrong keys end before the now-line when the next step is a sixteenth later', async () => {
  let above = 0; // rows wider than their mark, which is all that could reach the line
  for (const size of ['360x640', '390x664', '640x360', '844x390', '1024x768']) {
    const { context, page, problems } = await openFixture(size);
    try {
      const rows = await page.evaluate(async () => {
        const { chartOf: make } = await import('/tests/fixtures/models-score.js');
        const { tools, show, view } = window.fixture;
        const chart = make({ key: [-5, false], R: 'Db5:6 Eb5:6 F5:12 Ab5:72', L: 'Db3:96' });
        const said = [];
        for (const names of ['letters', 'solfege']) {
          for (const wrong of [1, 2, 3, 5]) {
            const practice = tools.practice(chart, { step: 1, marks: { 0: { status: 'hit', wrong } } });
            show(tools.model({ chart, settings: { names }, practice }));
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            const { strip } = view.layout();
            const { left } = document.querySelector('.part-strip').getBoundingClientRect();
            const boxes = [...document.querySelectorAll('.part-strip .st-bad > .ic')].map((el) => el.getBoundingClientRect())
              .filter((one) => one.bottom > 0);
            said.push({
              what: `${names}, ${wrong} wrong`, crosses: boxes.length, from: Math.min(...boxes.map((one) => one.left)) - left - strip.tag,
              to: strip.nowX - 3 - Math.max(...boxes.map((one) => one.right)) + left, wide: boxes.length * boxes[0]?.width > strip.mark,
            });
          }
        }
        return said;
      });
      for (const { what, crosses, from, to, wide } of rows) {
        assert.equal(crosses, Math.min(3, Number(/\d/.exec(what)[0])), `${size} ${what}`);
        assert.ok(from >= 0 && to >= 0, `${size} ${what}: ${from} px from the tag column, ${to} px to the now-line`);
        above += wide;
      }
      assert.deepEqual([...(await page.evaluate(() => window.fixture.errors)), ...problems.script].filter(isOurs), []);
    } finally {
      await context.close();
    }
  }
  assert.ok(above > 10, `${above} rows are wider than their mark`);
});

test('a tap on a bar asks to seek to its first step, and only while play is paused, ready or finished', async () => {
  const tapped = { ahead: 0, behind: 0 };
  // On an upright phone a bar is about as wide as the strip: the bar after the one play is in is in sight on its side.
  for (const size of ['390x664', '844x390']) {
    const { context, page, problems } = await openFixture(size, { fixture: 'paused', touch: true });
    try {
      const sent = () => page.evaluate(() => window.fixture.actions.splice(0));
      const show = (name) => page.evaluate(async (fixture) => {
        const { fixtures: given } = await import('/tests/fixtures/models.js');
        const { fixtures: own } = await import('/tests/fixtures/models-strip.js');
        const fx = window.fixture;
        const one = fixture.startsWith('strip:') ? own(fx.tools)[fixture.slice(6)] : given(fx.tools)[fixture];
        fx.show(one.model);
        if (one.songTime !== undefined) fx.view.frame({ songTime: one.songTime });
      }, name);

      for (const name of ['paused', 'finished', 'strip:section-start', 'strip:listen-paused']) {
        await show(name);
        const targets = await page.evaluate(tapTargets);
        const where = `${size} ${name}`;
        assert.ok(targets.seek && targets.cursor === 'pointer', `${where}: the bars do not say that they can be tapped`);
        assert.ok(targets.bars.length >= 1, `${where}: no bar in sight to tap`);
        for (const bar of targets.bars) {
          tapped[bar.ahead ? 'ahead' : 'behind'] += 1;
          assert.equal(bar.seeks, bar.step, `${where}: bar ${bar.k} knows the wrong step`);
          for (const point of bar.points) {
            await page.touchscreen.tap(point.x, point.y);
            assert.deepEqual(await sent(), [{ type: 'seek', step: bar.step }], `${where}: a tap on bar ${bar.k} at ${point.x}, ${point.y}`);
          }
          await page.mouse.click(bar.points[0].x, bar.points[0].y);
          assert.deepEqual(await sent(), [{ type: 'seek', step: bar.step }], `${where}: a click on bar ${bar.k}`);
        }
        await page.touchscreen.tap(targets.tag.x, targets.tag.y);
        assert.deepEqual(await sent(), [], `${where}: a tap on the tag column`);
      }

      for (const name of ['follow-chord', 'along', 'listen', 'count-in', 'wrong']) {
        await show(name);
        const targets = await page.evaluate(tapTargets);
        const where = `${size} ${name}`;
        assert.ok(!targets.seek && targets.cursor !== 'pointer', `${where}: the bars offer a tap while play is ${targets.state}`);
        assert.ok(targets.bars.length >= 1, `${where}: no bar in sight to tap`);
        for (const bar of targets.bars) await page.touchscreen.tap(bar.points[0].x, bar.points[0].y);
        assert.deepEqual(await sent(), [], `${where}: a tap while play is ${targets.state}`);
      }
      assert.equal(
        await page.evaluate(() => document.activeElement === document.body || document.activeElement === null), true,
        'a tap moved the focus',
      );
      assert.deepEqual([...(await page.evaluate(() => window.fixture.errors)), ...problems.script].filter(isOurs), []);
      assert.deepEqual(problems.network, []);
    } finally {
      await context.close();
    }
  }
  // The bar play is in can be gone back to the start of, the bar after it can be gone on to.
  assert.ok(tapped.ahead >= 2 && tapped.behind >= 4, `bars tapped: ${JSON.stringify(tapped)}`);
});

// RUNS IN THE PAGE. Puts a strip of its own in the place of the view's: the same Layout, the same Display, and
// a Model that is stepped the way the controller steps it (one live array of results, a new Model for every
// render). While the strip runs, every way of measuring the document, of starting a timer and of listening
// outside the part is counted.
async function installBench() {
  const part = await import('/view-strip.js');
  const fx = window.fixture;
  const real = document.querySelector('.part-strip');
  const root = document.createElement('div');
  root.className = 'part part-strip';
  root.style.cssText = real.style.cssText;
  real.style.display = 'none';
  real.after(root);

  const counts = { measure: 0, timers: 0, listeners: 0, focus: 0 };
  let watching = false;
  const method = (owner, name, kind) => {
    const native = owner[name];
    if (typeof native !== 'function') return;
    owner[name] = function counted(...args) {
      if (watching) counts[kind] += 1;
      return native.apply(this, args);
    };
  };
  const getter = (owner, name, kind) => {
    const had = Object.getOwnPropertyDescriptor(owner, name);
    if (!had || !had.get) return;
    Object.defineProperty(owner, name, {
      ...had,
      get() {
        if (watching) counts[kind] += 1;
        return had.get.call(this);
      },
    });
  };
  for (const name of ['getBoundingClientRect', 'getClientRects']) method(Element.prototype, name, 'measure');
  method(window, 'getComputedStyle', 'measure');
  for (const name of ['offsetWidth', 'offsetHeight', 'offsetLeft', 'offsetTop', 'offsetParent', 'innerText']) {
    getter(HTMLElement.prototype, name, 'measure');
  }
  for (const name of ['clientWidth', 'clientHeight', 'clientLeft', 'clientTop', 'scrollWidth', 'scrollHeight', 'scrollLeft', 'scrollTop']) {
    getter(Element.prototype, name, 'measure');
  }
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback', 'queueMicrotask']) {
    method(window, name, 'timers');
  }
  method(HTMLElement.prototype, 'focus', 'focus');
  method(SVGElement.prototype, 'focus', 'focus');
  const listen = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function counted(...args) {
    if (watching && !(this instanceof Node && root.contains(this))) counts.listeners += 1;
    return listen.apply(this, args);
  };

  const actions = [];
  const chart = fx.model.chart;
  const results = chart.steps.map(() => ({ status: 'pending', wrong: 0 }));
  const watched = (run) => {
    watching = true;
    try {
      return run();
    } finally {
      watching = false;
    }
  };
  const strip = watched(() => part.createStrip(root, { onAction: (action) => actions.push(action) }));
  const bench = {
    part, root, strip, actions, counts, chart, results, layout: fx.layout, display: fx.display, watched,
    model: {
      ...fx.model,
      settings: { ...fx.model.settings, mode: 'follow', loop: false },
      practice: {
        ...fx.model.practice, step: 0, state: 'playing', revision: 0, results, range: { from: 0, to: chart.steps.length - 1 },
        lastAdvance: null,
      },
    },
    // A render: a new Model with what changed, as the controller sends it.
    update(practice, settings) {
      bench.model = {
        ...bench.model, settings: settings ? { ...bench.model.settings, ...settings } : bench.model.settings,
        practice: { ...bench.model.practice, ...practice },
      };
      watched(() => strip.update({ model: bench.model, layout: bench.layout, display: bench.display, letters: null }));
    },
    frame(songTime) {
      watched(() => strip.frame({ songTime }));
    },
    forget() {
      for (let i = 0; i < results.length; i++) results[i] = { status: 'pending', wrong: 0 };
    },
    // How far the track is moved, as the browser places it (an inline style reads back with six digits only).
    offset() {
      return root.querySelector('.st-track').getBoundingClientRect().left - root.getBoundingClientRect().left;
    },
  };
  window.bench = bench;
  return { steps: chart.steps.length, strip: fx.layout.strip };
}

// RUNS IN THE PAGE. Follow mode through the whole chart, a step at a time, and what every step did to the
// document.
function walkFollow() {
  const bench = window.bench;
  const { part, root, results, display } = bench;
  const S = bench.layout.strip;
  const plan = part.planStrip(display, S);
  const sizes = part.stripSizes(S);
  const total = display.steps.length;
  const problems = [];
  const bad = (i, what) => {
    if (problems.length < 40) problems.push(`step ${i}: ${what}`);
  };
  const seen = {
    steps: 0, mostColumns: 0, mostNodes: 0, added: 0, removed: 0, mostAdded: 0, attributes: 0, mostAttributes: 0, kept: 0, jumps: 0,
    pinned: 0, both: 0, unpinned: 0, cut: 0,
    pushed: 0, leastLeft: Infinity, labels: 0, labelShare: 0, out: 0, nearTag: 0, holdEnds: 0, told: 0,
  };
  const observer = new MutationObserver(() => {});
  observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  const measured = new Set();
  const frame = root.getBoundingClientRect();
  const stepAt = new Map(plan.tiles.map((tile, n) => [tile.px, n]));
  const most = Math.ceil((S.w + 2 * (S.gapCap + 4) * S.slot) / S.slot) + 3;
  // How far the crosses of a step reach to the left of its instant. On the corner of its mark, where the lane has no room under or
  // over it, they end 2 px to its right. Else they stand in its middle, or as much further left as it takes to end a px before the
  // now-line when the next step is due.
  const crossesFrom = (n) => {
    const crosses = Math.min(3, results[n].wrong);
    if (crosses < 2) return 0;
    const side = plan.tiles[n].R ? 'R' : 'L';
    const { cy } = plan.tiles[n][side];
    const { y, h } = S[`lane${side}`];
    const half = sizes.mark[side] / 2;
    if (Math.max(y + h - cy, cy - y) - half < sizes.cross + 2) return crosses * 9 - 3 - half;
    const row = (crosses * (sizes.cross + 1) - 1) / 2;
    const end = n + 1 < total ? plan.tiles[n + 1].px - S.nowGap - 4 : Infinity;
    return row + Math.max(0, Math.ceil(plan.tiles[n].px + row - end));
  };

  for (let i = 0; i <= total; i++) {
    if (i > 0) {
      results[i - 1] = { status: i % 9 === 4 ? 'unconfirmed' : i % 13 === 7 ? 'skipped' : 'hit', wrong: i % 11 === 5 ? (i % 4) + 1 : 0 };
    }
    const before = new Set(root.querySelectorAll('.st-col'));
    bench.update({ step: i, revision: i + 1, state: i === total ? 'finished' : 'playing' });
    const records = observer.takeRecords();
    let added = 0;
    let attributes = 0;
    for (const record of records) {
      if (record.type === 'childList') {
        added += record.addedNodes.length;
        seen.removed += record.removedNodes.length;
      } else attributes += 1;
    }
    seen.steps += 1;
    if (i > 0) {
      seen.added += added;
      seen.attributes += attributes;
      seen.mostAdded = Math.max(seen.mostAdded, added);
      seen.mostAttributes = Math.max(seen.mostAttributes, attributes);
    }

    const practice = bench.model.practice;
    const offset = part.trackOffset(S, part.restPosition(display, plan, practice));
    if (bench.offset() !== offset) bad(i, `the track is moved by ${bench.offset()}, not ${offset}`);
    if (root.hasAttribute('data-jump')) {
      seen.jumps += 1;
      if (i > 0) bad(i, 'an ordinary step is taken as a jump');
    }
    const columns = root.querySelectorAll('.st-col');
    seen.mostColumns = Math.max(seen.mostColumns, columns.length);
    seen.mostNodes = Math.max(seen.mostNodes, root.getElementsByTagName('*').length);
    if (columns.length > most) bad(i, `${columns.length} columns in the document`);
    const due = root.querySelectorAll('.st-col.due');
    if (i < total) {
      if (due.length !== 1 || parseFloat(due[0].style.left) !== plan.tiles[i].px) {
        bad(i, 'the step that is due is not the one drawn as due');
      } else if (before.has(due[0])) seen.kept += 1;
      else if (i > 0) bad(i, 'the column of the step that is due was made anew');
      if (due.length === 1 && due[0].classList.contains('out')) bad(i, 'the step that is due is out of sight');
    } else if (due.length) bad(i, 'a step is due after the last one');
    // Of each hand the next strike is written out, and of what repeats a strike only that one.
    const told = [];
    for (const side of ['R', 'L']) {
      const n = plan.tiles.findIndex((tile, at) => at >= i && tile[side]);
      if (n >= 0 && plan.tiles[n][side].kind === 'slash') told.push(`${plan.tiles[n].px} ${side}`);
    }
    const written = [...root.querySelectorAll('.st-t.told')].map(
      (el) => `${parseFloat(el.parentElement.style.left)} ${el.classList.contains('hand-R') ? 'R' : 'L'}`,
    );
    const lefts = new Set([...columns].map((el) => parseFloat(el.style.left)));
    const drawn = told.filter((one) => stepAt.has(parseFloat(one)) && lefts.has(parseFloat(one)));
    if (written.sort().join() !== drawn.sort().join()) bad(i, `written out: ${written.join()}, not ${told.join()}`);
    seen.told += told.length;

    // The step that was finished: its mark at its own place, or pinned behind the now-line when that place is gone.
    if (i > 0) {
      const tile = plan.tiles[i - 1];
      const column = [...columns].find((el) => parseFloat(el.style.left) === tile.px);
      const crosses = Math.min(3, results[i - 1].wrong);
      const wantPin = tile.px - S.mark / 2 + offset < S.tag + sizes.pin || tile.px - crossesFrom(i - 1) + offset < S.tag + 2;
      const pins = [...root.querySelectorAll('.st-pin')].filter((el) => el.childElementCount && !el.style.transform.includes('-9999'));
      const marks = column ? [...column.querySelectorAll('.st-v')] : [];
      const hands = ['R', 'L'].filter((side) => tile[side]).length;
      // A column that is out of sight need not have been given its marks: the pinned one stands for them.
      const hidden = Boolean(column) && column.classList.contains('out');
      if (!column || marks.length > hands || (!hidden && marks.length !== hands)) bad(i, 'the step that was finished has no mark');
      else if (wantPin) {
        seen.pinned += 1;
        if (!hidden) seen.both += 1;
        if (pins.length !== hands || marks.some((el) => !el.style.transform.includes('-9999'))) {
          bad(i, 'the mark of the step that was finished is not pinned');
        }
        if (pins.some((el) => !el.classList.contains(`s-${results[i - 1].status}`))) bad(i, 'the pinned mark is not the one of its status');
        const shown = pins.reduce((sum, el) => sum + el.querySelectorAll('.st-bad > .ic').length, 0);
        if (shown !== crosses) bad(i, `${shown} crosses on the pinned mark for ${results[i - 1].wrong} wrong keys`);
      } else {
        seen.unpinned += 1;
        if (pins.length || marks.some((el) => el.style.transform) || hidden) {
          bad(i, 'the mark of the step that was finished is not at its place');
        }
      }
    }
    // Of a hold bar that has all but gone under the tag column no end is left standing there.
    for (const el of root.querySelectorAll('.st-h')) {
      const left = parseFloat(el.style.left) + parseFloat(el.style.width) + offset - S.tag;
      if (el.classList.contains('out') !== left < 12) {
        bad(i, `a hold bar with ${left} px left beside the tag column is ${left < 12 ? 'in' : 'out of'} sight`);
      }
      if (left < 12 && left > -4) seen.holdEnds += 1;
    }
    // Behind the now-line nothing is cut in two by the tag column or stands closer to it than 2 px, crosses and
    // all, and nothing is out of sight that has that room.
    for (const el of columns) {
      const px = parseFloat(el.style.left);
      const clear = px + offset - S.tag;
      const judged = el.classList.contains('v');
      if (el.classList.contains('out')) {
        seen.out += 1;
        const widest = judged ? Math.max(S.mark / 2, crossesFrom(stepAt.get(px))) : 0;
        if (clear - widest >= 2) bad(i, `a column ${clear} px from the tag column is out of sight`);
      } else if (clear < 40) {
        for (const one of el.querySelectorAll(judged ? '.st-v > .ic, .st-bad > .ic' : '.st-t')) {
          if (one.closest('.st-v[style*="-9999"]')) continue; // the pinned one stands for it
          const left = one.getBoundingClientRect().left - frame.left - S.tag;
          seen.nearTag += 1;
          if (left < 1.9) bad(i, `${one.getAttribute('class')} stands ${left.toFixed(1)} px from the tag column`);
        }
      }
    }

    // The rail: the label in force stands at the left end until the next one pushes it out.
    const list = plan.labels;
    const pin = 4 - offset;
    let k = -1;
    while (k + 1 < list.length && list[k + 1].px <= pin) k += 1;
    const pushed = k >= 0 && k + 1 < list.length ? Math.min(pin, list[k + 1].px - list[k].w - 19) : pin;
    const wantCut = k >= 0 && pushed < pin - 0.5 && list[k + 1].step <= i;
    let found = false;
    const inSight = [];
    for (const el of root.querySelectorAll('.st-lab')) {
      const px = parseFloat(el.style.left);
      const index = list.findIndex((label) => label.px === px);
      const label = list[index];
      if (!label) {
        bad(i, `a rail label at ${el.style.left} that is none`);
        continue;
      }
      const moved = /translate3d\((-?[\d.]+)px/.exec(el.style.transform);
      const dx = moved ? Number(moved[1]) : 0;
      if (!measured.has(index)) {
        measured.add(index);
        const width = el.getBoundingClientRect().width;
        seen.labels += 1;
        seen.labelShare = Math.max(seen.labelShare, width / label.w);
        if (width > label.w + 0.6) bad(i, `label ${index} is ${width.toFixed(1)} px wide and was given ${label.w}`);
      }
      if (index === k) {
        found = true;
        if (Math.abs(dx - Math.max(0, pushed - label.px)) > 0.01) bad(i, `the label in force is moved by ${dx}`);
        if (el.classList.contains('cut') !== wantCut) {
          bad(i, `the label in force is ${wantCut ? 'not hidden after the next one took over' : 'hidden while its harmony holds'}`);
        }
        if (wantCut) seen.cut += 1;
        else if (pushed < pin - 0.5) {
          seen.pushed += 1;
          const left = el.getBoundingClientRect().right - frame.left;
          seen.leastLeft = Math.min(seen.leastLeft, left);
          if (left < 40) bad(i, `only ${left.toFixed(1)} px are left of the label in force`);
        }
      } else if (dx || el.classList.contains('cut')) bad(i, `label ${index} is moved or hidden and is not the one in force`);
      if (!el.classList.contains('cut')) inSight.push({ index, left: px + dx + offset, right: px + dx + offset + label.w });
    }
    if (k >= 0 && !found) bad(i, 'the label in force is not in the document');
    inSight.sort((a, b) => a.left - b.left);
    for (let n = 1; n < inSight.length; n++) {
      if (inSight[n - 1].right + 19 > inSight[n].left + 0.01) {
        bad(i, `labels ${inSight[n - 1].index} and ${inSight[n].index} stand too close`);
      }
    }
    for (const { px } of plan.lines) {
      const at = px + offset;
      const met = inSight.find((label) => at < label.right + 8 && at + 3 > label.left - 8);
      if (met) bad(i, `a bar line at ${at} beside or in label ${met.index} (${met.left} to ${met.right})`);
    }
    if (!inSight.some((label) => label.right > 0 && label.left < S.w)) bad(i, 'no label in the rail');
  }

  // Back to the top: a move further than what was in sight is not slid through.
  bench.update({ step: 0, revision: total + 9, state: 'paused' });
  if (!root.hasAttribute('data-jump') || !root.hasAttribute('data-seek')) {
    bad(0, 'going back to the top is not a jump, or the bars cannot be tapped while paused');
  }
  if (bench.offset() !== S.nowX + S.nowGap - plan.tiles[0].px) bad(0, 'back at the top the first step is not at the now-line');
  observer.disconnect();
  return { problems, seen, counts: { ...bench.counts }, most };
}

// RUNS IN THE PAGE. Play-along by the clock: a frame every sixtieth of a second, and a render whenever the
// step that is due changes, which for some steps is late. Then pauses, a seek, and a frame far from what is in the
// document; and the same for listening, which goes on from where it was held.
function walkClock({ from, frames }) {
  const bench = window.bench;
  const { part, root, results, display, chart } = bench;
  const S = bench.layout.strip;
  const plan = part.planStrip(display, S);
  const sizes = part.stripSizes(S);
  const problems = [];
  const bad = (what) => {
    if (problems.length < 40) problems.push(what);
  };
  const seen = {
    frames: 0, renders: 0, styles: 0, mostStyles: 0, mostColumns: 0, leastMove: Infinity, mostMove: 0, sliding: 0, onTime: 0, pinned: 0,
    noRoom: 0,
  };
  const observer = new MutationObserver(() => {});
  observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  const most = Math.ceil((S.w + 2 * (S.gapCap + 4) * S.slot) / S.slot) + 3;

  bench.forget();
  let due = from;
  let revision = 5000;
  let time = chart.steps[from].time - 0.75;
  bench.update({ step: due, revision, state: 'playing', range: { from: 0, to: chart.steps.length - 1 } }, { mode: 'along' });
  bench.frame(time);
  observer.takeRecords();
  if (root.dataset.run !== 'clock' || root.hasAttribute('data-seek')) bad('playing by the clock: data-run or data-seek');
  let last = bench.offset();
  for (let n = 0; n < frames; n++) {
    time += 1 / 60;
    if (time > chart.steps[due].time + (due % 6 === 5 ? 0.3 : 0.06)) {
      results[due] = { status: ['hit', 'early', 'late', 'miss'][due % 4], wrong: due % 5 === 0 ? 1 : 0 };
      due += 1;
      revision += 1;
      bench.update({ step: due, revision });
      seen.renders += 1;
      observer.takeRecords();
    }
    bench.frame(time);
    // A frame is transforms and nothing else.
    let styles = 0;
    for (const record of observer.takeRecords()) {
      if (record.type === 'attributes' && record.attributeName === 'style') styles += 1;
      else bad(`frame ${n}: a frame changed ${record.type === 'attributes' ? `the attribute ${record.attributeName}` : record.type}`);
    }
    seen.frames += 1;
    seen.styles += styles;
    seen.mostStyles = Math.max(seen.mostStyles, styles);
    const here = display.xAt(time);
    const offset = bench.offset();
    if (offset !== part.trackOffset(S, here, false)) bad(`frame ${n}: the track is moved by ${offset}`);
    // The contract: a step's left edge is at nowX + nowGap + (step.x - here) * slot.
    const at = plan.tiles[due].px + offset;
    if (Math.abs(at - (S.nowX + S.nowGap + (display.x[due] - here) * S.slot)) > 0.6) bad(`frame ${n}: step ${due} stands at ${at}`);
    if (Math.abs(time - chart.steps[due].time) < 1 / 120 && Math.abs(at - (S.nowX + S.nowGap)) < S.slot / 2) seen.onTime += 1;
    // A step that is late comes into the past zone, and the mark that is pinned there gives way to its block.
    if (due > from) {
      const gone = plan.tiles[due - 1].px - S.mark / 2 + offset < S.tag + sizes.pin;
      const room = part.pinFits(S, sizes, at);
      const hands = ['R', 'L'].filter((side) => plan.tiles[due - 1][side]).length;
      const pins = [...root.querySelectorAll('.st-pin')].filter(
        (el) => el.childElementCount && !el.style.transform.includes('-9999'),
      ).length;
      if (pins !== (gone && room ? hands : 0)) {
        bad(
          `frame ${n}: ${pins} pinned marks, with ${gone ? 'the place of the mark gone' : 'the mark at its place'} and `
            + `${room ? '' : 'no '}room for it`,
        );
      }
      if (gone && room) seen.pinned += 1;
      if (gone && !room) seen.noRoom += 1;
    }
    const move = last - offset;
    last = offset;
    seen.leastMove = Math.min(seen.leastMove, move);
    seen.mostMove = Math.max(seen.mostMove, move);
    if (move < 0 || move > S.slot) bad(`frame ${n}: the strip moved by ${move} px in one frame`);
    if (!Number.isInteger(offset * 16)) bad(`frame ${n}: not on a sixteenth of a px`);
    const columns = root.querySelectorAll('.st-col');
    seen.mostColumns = Math.max(seen.mostColumns, columns.length);
    if (columns.length > most) bad(`frame ${n}: ${columns.length} columns in the document`);
    if (root.querySelector('.st-lab.cut, .st-col.out, .st-h.out')) bad(`frame ${n}: something is taken out of sight while the strip runs`);
    for (const el of root.querySelectorAll('.st-lab')) if (el.style.transform) seen.sliding += 1;
    if (root.querySelectorAll('.st-col.due').length !== 1) bad(`frame ${n}: the step that is due`);
  }

  // Held, play-along stands at the step that is due, on a whole px, wherever the clock was: before the time of that
  // step, after it with nothing played, or in the count-in. Play goes on with that step, counted in anew: it waits a
  // beat after the now-line and comes to it by the clock. While it is held the bars can be tapped.
  const place = (step) => S.nowX + S.nowGap - plan.tiles[step].px;
  const lead = Math.round(Math.min(4 * S.slot, S.ahead / 3));
  const { time: struck } = chart.steps[due];
  for (const [what, at] of [
    ['before the step that is due', struck - 0.07], ['after its time', struck + 0.2], ['in the count-in', struck - 1.5],
  ]) {
    bench.update({ state: 'playing' });
    bench.frame(at);
    if (bench.offset() !== part.trackOffset(S, display.xAt(at), false) || Math.abs(bench.offset() - place(due)) < 2) {
      bad(`${what}: the next checks show nothing`);
    }
    bench.update({ state: 'paused' });
    if (bench.offset() !== place(due) || !root.hasAttribute('data-seek')) bad(`held ${what}, the strip does not stand at that step`);
    bench.frame(at);
    if (bench.offset() !== place(due)) bad(`held ${what}, a frame moves the strip`);
    bench.update({ state: 'countin' });
    if (bench.offset() !== place(due) + lead || root.hasAttribute('data-seek')) {
      bad(`held ${what}, going on, the step does not wait after the now-line`);
    }
    bench.frame(struck - 2);
    if (Math.abs(bench.offset() - place(due) - lead) > 0.1) bad('the first beats of the count-in move the strip');
    bench.frame(struck - 0.05);
    if (bench.offset() !== part.trackOffset(S, display.xAt(struck - 0.05), false)) {
      bad('the last beat of the count-in does not run by the clock');
    }
  }
  // A seek while it is held.
  bench.update({ state: 'paused' });
  bench.update({ step: due + 40, revision: (revision += 1) });
  if (bench.offset() !== place(due + 40)) bad('a seek while held does not bring its step to the now-line');
  if (root.querySelectorAll('.st-col.due').length !== 1) bad('after a seek no step is due');
  // Playing again, the clock comes round to a place far from what is in the document: it is built there.
  bench.update({ state: 'playing' });
  const far = chart.steps[from + 150].time;
  observer.takeRecords();
  bench.frame(far);
  const built = [...root.querySelectorAll('.st-col')].some((el) => parseFloat(el.style.left) === plan.tiles[from + 150].px);
  if (!built || bench.offset() !== part.trackOffset(S, display.xAt(far), false)) {
    bad('a frame far from what is in the document shows an empty sheet');
  }
  observer.takeRecords();
  bench.frame(far + 1 / 60);
  if (observer.takeRecords().some((record) => record.type !== 'attributes' || record.attributeName !== 'style')) {
    bad('the frame after that one built again');
  }

  // Only listening: nothing is judged, what has gone by is set back.
  bench.forget();
  const heard = from + 150;
  bench.update({ step: heard, revision: (revision += 1), state: 'playing' }, { mode: 'listen' });
  time = chart.steps[heard].time + 0.1; // past the step that sounds, as always, and at no step's own place
  bench.frame(time);
  if (root.querySelector('.st-col.v, .st-v')) bad('listening: a verdict is drawn');
  const gone = [...root.querySelectorAll('.st-col')].filter((el) => parseFloat(el.style.left) < plan.tiles[heard].px);
  if (!gone.length || gone.some((el) => !el.classList.contains('dim'))) bad('listening: what has gone by is not set back');
  // Held, it goes on from where it was: the strip stays there, on a whole px, through every render that does not
  // move play, the loop switched on and off among them.
  const held = part.trackOffset(S, display.xAt(time), true);
  if (held === place(heard)) bad('held at the very place of the step: the next checks show nothing');
  const whole = bench.model.practice.range;
  for (const [what, practice, loop] of [
    ['held', { state: 'paused' }, false],
    ['held, and drawn again', {}, false],
    ['the loop switched on while held', { revision: (revision += 1), range: { from: heard - 5, to: heard + 60 } }, true],
    ['the loop switched off while held', { revision: (revision += 1), range: { ...whole } }, false],
  ]) {
    bench.update(practice, { loop });
    if (bench.offset() !== held || !root.hasAttribute('data-seek')) {
      bad(`listening, ${what}: the strip did not stay where the clock left it`);
    }
  }
  // A seek to the step play is at already (the bar that was tapped begins with it): only the revision tells, and the
  // strip goes back to where that step begins.
  bench.update({ revision: (revision += 1) });
  if (bench.offset() !== place(heard)) bad('listening: a seek to the step play is at does not bring it to the now-line');
  // Set up again at the same step (the other hands were chosen and these again): another run, which starts there.
  bench.frame(time);
  if (bench.offset() !== held) bad('listening: a position set once while held is not shown');
  bench.update({ revision: (revision += 1), results: [...results], range: { ...whole }, state: 'ready' });
  if (bench.offset() !== place(heard)) bad('listening: set up again at the same step, the strip does not stand at it');
  bench.update({ step: heard + 40, revision: (revision += 1) });
  if (bench.offset() !== place(heard + 40)) bad('listening: a seek while held does not bring its step to the now-line');
  bench.update({ results });
  observer.disconnect();
  return { problems, seen, counts: { ...bench.counts }, most };
}

// RUNS IN THE PAGE. A loop by the clock: to its end, through the pause there, and from its beginning. What is in sight
// after the now-line must be the same just before the song goes back and just after.
function walkLoop({ range, mode }) {
  const bench = window.bench;
  const { root, chart, display } = bench;
  const S = bench.layout.strip;
  const problems = [];
  const inSight = () => {
    const offset = bench.offset();
    const at = (el) => Math.round((parseFloat(el.style.left) + offset) * 10) / 10;
    const right = (list) => list.map((el) => [at(el), el]).filter(([x]) => x >= S.nowX && x < S.w).sort((a, b) => a[0] - b[0]);
    const shape = (el) => el.className.replace(/st-col|due|told/g, '').trim();
    const names = (tile) => [...tile.querySelectorAll('.nm')].map((svg) => svg.innerHTML.length).join('+');
    return {
      tiles: right([...root.querySelectorAll('.st-col')]).map(([x, el]) => `${x} ${shape(el)} ${[...el.children].map(names).join('/')}`),
      lines: right([...root.querySelectorAll('.st-bar')]).map(([x]) => x),
      numbers: right([...root.querySelectorAll('.st-lab')]).map(
        ([x, el]) => `${x} ${[...el.querySelectorAll('.st-let, .st-no')].map((one) => one.textContent).join(' ')}`,
      ),
    };
  };
  bench.forget();
  const end = display.length && chart.steps[range.to + 1] ? chart.steps[range.to + 1].time : chart.steps[range.to].time + 2;
  let revision = 300000;
  bench.update({ step: range.to, revision, state: 'playing', range }, { mode, loop: true });
  let last = Infinity;
  for (let time = chart.steps[range.to].time; time < end + 0.4; time += 1 / 60) {
    bench.frame(time);
    const offset = bench.offset();
    if (offset > last) problems.push(`the strip runs back by ${offset - last} px before the end`);
    last = offset;
  }
  const before = inSight();
  bench.update({ step: range.from, revision: (revision += 1), state: 'playing' });
  bench.frame(chart.steps[range.from].time);
  const after = inSight();
  return { problems, before, after, first: bench.offset() + Math.round(display.x[range.from] * S.slot) - S.nowX - S.nowGap };
}

test('a loop runs over its seam: what comes after the repeat sign is what is in sight when the song has gone back', async (t) => {
  const seen = [];
  for (const size of ['390x664', '1024x768']) {
    const { context, page, problems } = await openFixture(size);
    try {
      await page.evaluate(installBench);
      const { sections, bars } = planned(size, 'both').display;
      const spot = stripFixtures(tools)['loop-start'].model.practice.range;
      const stretchOf = ({ firstStep, lastStep }) => ({ from: firstStep, to: lastStep });
      for (const [mode, range] of [
        ['listen', spot], ['along', spot], ['listen', stretchOf(sections[2])], ['listen', stretchOf(bars[7])],
      ]) {
        const walk = await page.evaluate(walkLoop, { range, mode });
        const where = `${size}, ${mode}, steps ${range.from} to ${range.to}`;
        assert.deepEqual(walk.problems, [], where);
        assert.ok(walk.before.tiles.length >= 4 && Math.abs(walk.first) <= 1, `${where}: ${JSON.stringify(walk)}`);
        assert.equal(walk.before.tiles.length, walk.after.tiles.length, where);
        walk.before.tiles.forEach((tile, i) => {
          const [x, ...what] = tile.split(' ');
          const [y, ...then] = walk.after.tiles[i].split(' ');
          assert.ok(Math.abs(x - y) <= 1 && what.join() === then.join(), `${where}: "${tile}" becomes "${walk.after.tiles[i]}"`);
        });
        seen.push(walk.before.tiles.length);
      }
      assert.deepEqual([...(await page.evaluate(() => window.fixture.errors)), ...problems.script].filter(isOurs), []);
    } finally {
      await context.close();
    }
  }
  t.diagnostic(`steps in sight over the seam: ${seen.join(', ')}`);
});

// RUNS IN THE PAGE. A count-in by the clock, frame by frame: where the first step stands, and what else is drawn.
function walkCountIn({ step, seconds }) {
  const bench = window.bench;
  const { root, chart, results } = bench;
  const S = bench.layout.strip;
  const lead = Math.round(Math.min(4 * S.slot, S.ahead / 3));
  const problems = [];
  const bad = (what) => {
    if (problems.length < 20) problems.push(what);
  };
  bench.forget();
  for (let i = Math.max(0, step - 12); i < step; i++) results[i] = { status: 'hit', wrong: 0 };
  const range = { from: step, to: chart.steps.length - 1 };
  bench.update({ step, revision: 400000 + step, state: 'countin', range }, { mode: 'along', loop: false });
  const { time: struck } = chart.steps[step];
  const px = Math.round(bench.display.x[step] * S.slot);
  const home = S.nowX + S.nowGap;
  let starts = null;
  let last = px + bench.offset();
  if (Math.abs(last - home - lead) > 0.1) bad(`before the first frame the step stands ${last - home} px after its place`);
  for (let time = struck - seconds; time < struck; time += 1 / 60) {
    bench.frame(time);
    const at = px + bench.offset();
    if (at > last + 0.01 || last - at > S.slot) bad(`${(struck - time).toFixed(2)} s before the step it moves by ${last - at} px`);
    if (starts === null && at < home + lead - 0.1) starts = struck - time;
    last = at;
  }
  // What was before that step does not show: neither names, marks nor hold bars.
  const hidden = (el) => getComputedStyle(el).visibility === 'hidden' || getComputedStyle(el).display === 'none';
  const before = [...root.querySelectorAll('.st-col')].filter((el) => parseFloat(el.style.left) < px);
  if ((step > 0 && !before.length) || before.some((el) => [el, ...el.querySelectorAll('.st-t, .st-v')].some((one) => !hidden(one)))) {
    bad('what was before the first step shows');
  }
  if ([...root.querySelectorAll('.st-pin')].some((el) => el.childElementCount && !hidden(el))) bad('the mark of the step before shows');
  const held = [...root.querySelectorAll('.st-h')].filter((el) => parseFloat(el.style.left) < px);
  if (held.some((el) => !hidden(el))) bad('a hold bar from before the first step shows');
  bench.frame(struck);
  return { problems, starts, at: px + bench.offset() - home, held: held.length };
}

test('while play is counted in, the first step waits in sight and comes to the now-line in the last beat', async (t) => {
  const seen = [];
  let held = 0;
  for (const size of ['390x664', '844x390', '1024x768']) {
    const { context, page, problems } = await openFixture(size);
    try {
      await page.evaluate(installBench);
      const { sections } = planned(size, 'both').display;
      const beat = 60 / 116; // seconds, at the song's tempo
      for (const section of [0, 1, 2, 7]) {
        const step = sections[section].firstStep;
        const walk = await page.evaluate(walkCountIn, { step, seconds: 4 * beat });
        const where = `${size}, section ${section}`;
        assert.deepEqual(walk.problems, [], where);
        assert.ok(Math.abs(walk.at) <= 1, `${where}: on its instant the step stands ${walk.at} px beside its place`);
        assert.ok(walk.starts > 0.7 * beat && walk.starts < 1.3 * beat, `${where}: the strip starts ${walk.starts} s before the step`);
        held += walk.held;
        seen.push(Math.round(100 * walk.starts) / 100);
      }
      assert.deepEqual([...(await page.evaluate(() => window.fixture.errors)), ...problems.script].filter(isOurs), []);
    } finally {
      await context.close();
    }
  }
  assert.ok(held > 0, 'no hold bar lay before a first step: the check shows nothing');
  t.diagnostic(`seconds before the first step at which the strip starts: ${seen.join(', ')}`);
});

// `told`: how many times the next strike of a hand is one that repeats what is before it, and is written out. Counted in the MIDI file:
// 18 times the right hand and 25 times the left strikes the keys of its last strike again within a bar; where both are practised
// such a strike is the next one of its hand over the steps of the other hand as well.
for (const [size, fixture, hands, told] of [
  ['390x664', 'follow-chord', 'both', 61], ['844x390', 'right-hand-only', 'right', 18], ['360x640', 'left-hand-only', 'left', 25],
]) {
  test(`a walk through the whole chart at ${size} (${fixture}): only what is near is in the document, a frame only moves`, async (t) => {
    const { context, page, problems } = await openFixture(size, { fixture });
    try {
      const facts = await page.evaluate(installBench);
      assert.equal(facts.steps, tools.chart(hands).steps.length);
      const walk = await page.evaluate(walkFollow);
      assert.deepEqual(walk.problems, []);
      const { seen } = walk;
      assert.equal(seen.steps, facts.steps + 1);
      assert.equal(seen.jumps, 1, 'only the first render is a jump');
      assert.equal(seen.kept, facts.steps - 1, 'the column of every step that came due was in the document before');
      assert.ok(seen.mostColumns <= walk.most && seen.mostColumns < facts.steps / 8, `${seen.mostColumns} columns`);
      assert.ok(
        seen.labels >= 100 && seen.labelShare <= 1 + TINY, `labels: ${seen.labels}, the widest takes ${seen.labelShare} of its room`,
      );
      assert.ok(seen.pinned + seen.unpinned === facts.steps && seen.cut > 20, JSON.stringify(seen));
      assert.equal(seen.told, told, 'how often a repeat was written out');
      // (With the left hand alone on the narrowest phone no hold bar comes to end there.)
      if (hands !== 'left') assert.ok(seen.holdEnds >= 5, `the end of a hold bar came to the tag column ${seen.holdEnds} times only`);
      const clock = await page.evaluate(walkClock, { from: 40, frames: 900 });
      assert.deepEqual(clock.problems, []);
      assert.ok(clock.seen.renders >= 20 && clock.seen.onTime >= 10 && clock.seen.sliding > 100, JSON.stringify(clock.seen));
      assert.ok(clock.seen.mostMove > 0.5 && clock.seen.leastMove >= 0, JSON.stringify(clock.seen));
      if (size !== '844x390') assert.ok(clock.seen.noRoom > 20, `the pinned mark gave way in ${clock.seen.noRoom} frames only`);
      assert.deepEqual(
        clock.counts, { measure: 0, timers: 0, listeners: 0, focus: 0 },
        'the strip measured the document, started a timer, listened outside itself or set the focus',
      );
      assert.deepEqual([...(await page.evaluate(() => window.fixture.errors)), ...problems.script].filter(isOurs), []);
      assert.deepEqual(problems.network, []);

      // The end of the part: nothing is left behind.
      const left = await page.evaluate(() => {
        const { strip, root, actions, model, layout, display } = window.bench;
        actions.length = 0;
        strip.destroy();
        const empty =
          root.childElementCount === 0
          && !['data-run', 'data-state', 'data-seek', 'data-ear', 'data-jump'].some((name) => root.hasAttribute(name));
        root.click();
        strip.update({ model, layout, display, letters: null });
        strip.frame({ songTime: 3 });
        strip.destroy();
        return { empty, still: root.childElementCount === 0, actions: actions.length, style: root.getAttribute('style') };
      });
      assert.deepEqual([left.empty, left.still, left.actions], [true, true, 0], 'destroy() leaves something behind');
      t.diagnostic(
        `follow, ${seen.steps} steps: at most ${seen.mostColumns} columns (bound ${walk.most}) and ${seen.mostNodes} elements in the `
          + `document; a step adds ${(seen.added / facts.steps).toFixed(1)} elements on average (at most ${seen.mostAdded}) and changes `
          + `${(seen.attributes / facts.steps).toFixed(1)} attributes (at most ${seen.mostAttributes}); the mark of the finished step `
          + `pinned ${seen.pinned} times, at its place ${seen.unpinned}; the label in force hidden ${seen.cut} times, shown partly pushed `
          + `out ${seen.pushed}${seen.pushed ? ` (at least ${Math.round(seen.leastLeft)} px of it left)` : ''}; ${seen.labels} labels `
          + `measured, the widest takes ${Math.round(seen.labelShare * 100)}% of its room. By the clock, ${clock.seen.frames} frames and `
          + `${clock.seen.renders} renders: a frame changes ${(clock.seen.styles / clock.seen.frames).toFixed(2)} inline styles on average `
          + `(at most ${clock.seen.mostStyles}) and nothing else (a pinned mark in sight in ${clock.seen.pinned}, without room in `
          + `${clock.seen.noRoom}); it moves the strip ${clock.seen.leastMove} to ${clock.seen.mostMove} px; at most `
          + `${clock.seen.mostColumns} columns`,
      );
    } finally {
      await context.close();
    }
  });
}

// RUNS IN THE PAGE. What a step and a frame cost, each of them, ms: the strip's own script, and the style and layout work it
// leaves the browser (forced right after it, the way the next frame would have to do it). Then the same work
// paced by the browser's own frames, where painting counts too: how far apart the frames come.
async function timeIt({ from, steps, frames, paced }) {
  const bench = window.bench;
  const { root, strip, results, chart, display, layout } = bench;
  const track = root.querySelector('.st-track');
  const flush = () => track.getBoundingClientRect().left;
  const cost = () => ({ script: [], layout: [], total: [] });
  const timed = (into, run) => {
    const t0 = performance.now();
    run();
    const t1 = performance.now();
    flush();
    const t2 = performance.now();
    into.script.push(t1 - t0);
    into.layout.push(t2 - t1);
    into.total.push(t2 - t0);
  };
  const whole = { from: 0, to: chart.steps.length - 1 };
  let revision = 100000 + from * 1000;
  // A render as the controller makes it: one result changed in the live array, a new Model round it.
  const render = (into, step) => {
    if (step > 0) results[step - 1] = { status: step % 9 === 4 ? 'unconfirmed' : 'hit', wrong: step % 11 === 5 ? 1 : 0 };
    revision += 1;
    const model = { ...bench.model, practice: { ...bench.model.practice, step, revision } };
    const state = { model, layout, display, letters: null };
    bench.model = model;
    if (into) timed(into, () => strip.update(state));
    else strip.update(state);
  };

  // Following: a step is a render.
  bench.forget();
  bench.update({ step: from, revision, state: 'playing', range: whole }, { mode: 'follow' });
  flush();
  const follow = cost();
  for (let i = from + 1; i <= from + steps; i++) render(follow, i);

  // By the clock: a frame every sixtieth of a second, a render when the step that is due changes. A microphone
  // reports a strike a good tenth of a second after it, so the step that is due is always a little late.
  const byClock = (mode, frameCost, renderCost) => {
    bench.forget();
    let due = from;
    let time = chart.steps[from].time - 0.5;
    bench.update({ step: due, revision: (revision += 1), state: 'playing', range: whole }, { mode });
    strip.frame({ songTime: time });
    flush();
    return () => {
      time += 1 / 60;
      if (time > chart.steps[due].time + 0.15) {
        due += 1;
        render(renderCost, due);
      }
      const at = { songTime: time };
      if (frameCost) timed(frameCost, () => strip.frame(at));
      else strip.frame(at);
    };
  };
  const frame = cost();
  const renderByClock = cost();
  const tick = byClock('along', frame, renderByClock);
  for (let n = 0; n < frames; n++) tick();

  // The same, one to a frame of the browser.
  const run = (count, work) => new Promise((resolve) => {
    const gaps = [];
    let last = 0;
    let n = 0;
    const next = (now) => {
      if (last) gaps.push(now - last);
      last = now;
      if (n >= count) {
        resolve(gaps);
        return;
      }
      work(n);
      n += 1;
      requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
  });
  const out = { follow, frame, renderByClock, columns: root.querySelectorAll('.st-col').length };
  if (paced) {
    out.idle = await run(paced, () => {});
    bench.update({ step: from, revision: (revision += 1), state: 'playing', range: whole }, { mode: 'follow' });
    out.pacedFollow = await run(paced, (n) => render(null, from + 1 + n));
    const pacedTick = byClock('along', null, null);
    out.pacedClock = await run(paced * 2, pacedTick);
  }
  return out;
}

// What a list of times comes to, ms.
function stat(list) {
  const sorted = [...list].sort((a, b) => a - b);
  const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
  const round = (value) => Math.round(value * 100) / 100;
  return {
    n: sorted.length, mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length), median: round(at(0.5)),
    p95: round(at(0.95)), max: round(sorted[sorted.length - 1]),
  };
}

// The same of what timeIt measured, in one round or in a few of the same work: then the least time of every step and frame counts.
// (Whatever else the machine is doing can only add to a time.)
function statsOf(...rounds) {
  const least = (what, part) => rounds[0][what][part].map((_, i) => Math.min(...rounds.map((round) => round[what][part][i])));
  return Object.fromEntries(['follow', 'frame', 'renderByClock'].map(
    (what) => [what, Object.fromEntries(['script', 'layout', 'total'].map((part) => [part, stat(least(what, part))]))],
  ));
}

// RUNS IN THE PAGE. Follow steps, each followed by what the next frame would make of it.
function walkOn({ from, steps }) {
  const { bench } = window;
  const track = bench.root.querySelector('.st-track');
  for (let i = from + 1; i <= from + steps; i++) {
    bench.results[i - 1] = { status: i % 9 === 4 ? 'unconfirmed' : 'hit', wrong: i % 11 === 5 ? 1 : 0 };
    bench.update({ step: i, revision: 900000 + i });
    track.getBoundingClientRect();
  }
}

// What follow steps leave the browser to do, counted from its own trace and not timed: how many elements it styled
// anew for a step. How busy the machine is makes no difference to it; null where the browser does not write it down.
async function countWork(page, { from, steps }) {
  await page.evaluate((at) => {
    window.bench.forget();
    window.bench.update(
      { step: at, revision: 890000, state: 'playing', range: { from: 0, to: window.bench.results.length - 1 } }, { mode: 'follow' },
    );
    window.bench.root.getBoundingClientRect();
  }, from);
  await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
  let trace;
  try {
    await page.evaluate(walkOn, { from, steps });
  } finally {
    trace = await browser.stopTracing();
  }
  const counts = JSON.parse(trace.toString()).traceEvents
    .filter((event) => event.name === 'UpdateLayoutTree' && event.args && event.args.elementCount > 0)
    .map((event) => event.args.elementCount)
    .sort((a, b) => a - b);
  if (counts.length < steps * 0.9) return null;
  return { mean: Math.round((10 * counts.reduce((sum, count) => sum + count, 0)) / steps) / 10, most: counts[counts.length - 1] };
}

test('what a step and a frame cost on the phone layout with the processor slowed down four times', async (t) => {
  const { context, page, problems } = await openFixture('390x664');
  try {
    await page.evaluate(installBench);
    // Once at full speed, so that what is measured afterwards is the work and not the compiling of it.
    const atFullSpeed = () => page.evaluate(timeIt, { from: 60, steps: 300, frames: 600, paced: 0 });
    await atFullSpeed();
    const fast = statsOf(await atFullSpeed(), await atFullSpeed(), await atFullSpeed(), await atFullSpeed(), await atFullSpeed());

    // A step may take 4 ms, and a frame a small part of the 16.7 ms it has.
    // Whatever else the machine is doing can only add to a time, so of a few rounds the quickest is the nearest to
    // what the work takes; one within the limits is enough.
    const within = ({ follow, renderByClock, frame }) =>
      follow.total.median < 4 && renderByClock.total.median < 4 && frame.total.median < 2;
    const cdp = await context.newCDPSession(page);
    let slow = null;
    let columns = 0;
    let rounds = 0;
    let paced;
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    try {
      while (rounds < 5 && !(slow && within(slow))) {
        const times = await page.evaluate(timeIt, { from: 420, steps: 400, frames: 1200, paced: 0 });
        const round = statsOf(times);
        if (!slow || round.follow.total.median < slow.follow.total.median) slow = round;
        columns = times.columns;
        rounds += 1;
      }
      paced = await page.evaluate(timeIt, { from: 100, steps: 1, frames: 1, paced: 150 });
    } finally {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    }
    const work = await countWork(page, { from: 60, steps: 200 });
    assert.deepEqual([...(await page.evaluate(() => window.fixture.errors)), ...problems.script].filter(isOurs), []);
    assert.deepEqual([slow.follow.total.n, slow.frame.total.n, fast.follow.total.n], [400, 1200, 300]);
    assert.ok(slow.renderByClock.total.n >= 30, `${slow.renderByClock.total.n} renders by the clock`);
    // The slow-down is made by a second thread that has to be run as often as this one. On a machine with more to
    // do than it has processors it is not, and the times say more about the machine than about the strip: then four
    // times the median at full speed counts, which stays what it is (a step is over before anything can cut in, and each of them is
    // timed five times).
    const load = os.loadavg()[0];
    const crowded = load > os.availableParallelism();
    const judge = (what, name, limit) => {
      const throttled = slow[name].total.median;
      const reckoned = Math.round(400 * fast[name].total.median) / 100;
      assert.ok(reckoned < limit, `${what} takes ${reckoned} ms, four times its median at full speed`);
      assert.ok(
        throttled < limit || crowded,
        `${what} takes ${throttled} ms (median) at four times slow-down, the best of ${rounds} rounds, at a load of ${load.toFixed(1)}`,
      );
    };
    judge('a step', 'follow', 4);
    judge('a render by the clock', 'renderByClock', 4);
    judge('a frame', 'frame', 2);
    // What makes a step cheap: only the columns that change are styled anew, and what is out of sight is not at all. It
    // comes to 36 elements, where a step asks for 2.7 keys; there are more than 400 in the document.
    if (work) assert.ok(work.mean < 41, `a step has the browser style ${work.mean} elements anew (mean)`);
    assert.deepEqual(await page.evaluate(() => ({ ...window.bench.counts })), { measure: 0, timers: 0, listeners: 0, focus: 0 });
    const line = (what, one) =>
      `${what}: script ${one.script.median} ms median (mean ${one.script.mean}, p95 ${one.script.p95}, max ${one.script.max}), style and `
      + `layout ${one.layout.median} (mean ${one.layout.mean}, p95 ${one.layout.p95}, max ${one.layout.max}), together ${one.total.median} `
      + `(mean ${one.total.mean}, p95 ${one.total.p95}, max ${one.total.max}), n ${one.total.n}`;
    const gaps = (what, times) => {
      const one = stat(times);
      return `${what}: ${one.median} ms median between frames (mean ${one.mean}, p95 ${one.p95}, max ${one.max}), `
        + `${times.filter((gap) => gap > 25).length} of ${one.n} over 25 ms`;
    };
    t.diagnostic(
      `390x664, ${columns} columns in the document, CPU slowed down 4 times, round ${rounds}, load ${load.toFixed(1)} on `
        + `${os.availableParallelism()} processors${crowded ? ' (crowded: the times at full speed count)' : ''}. `
        + `${line('A step in follow mode', slow.follow)}`,
    );
    t.diagnostic(line('A frame by the clock', slow.frame));
    t.diagnostic(line('A render by the clock (the step that is due changed)', slow.renderByClock));
    t.diagnostic(
      `Paced by the browser's frames, painting included. ${gaps('nothing done', paced.idle)}; `
        + `${gaps('a step in every frame', paced.pacedFollow)}; ${gaps('a frame by the clock in every frame', paced.pacedClock)}`,
    );
    t.diagnostic(`At full speed. ${line('A step', fast.follow)}`);
    t.diagnostic(line('A frame', fast.frame));
    t.diagnostic(
      work
        ? `For a step the browser styles ${work.mean} elements anew (mean; at most ${work.most}).`
        : 'The browser does not say how many elements it styles.',
    );
  } finally {
    await context.close();
  }
});

// RUNS IN THE PAGE. Steps the fixture's Model through the view itself and reads how the track is set to move.
async function watchMotion() {
  const fx = window.fixture;
  const root = document.querySelector('.part-strip');
  const track = root.querySelector('.st-track');
  const frame = () => root.getBoundingClientRect();
  const place = () => track.getBoundingClientRect().left - frame().left;
  const read = () => {
    const style = getComputedStyle(track);
    const label = root.querySelector('.st-lab');
    const labelStyle = label ? getComputedStyle(label) : null;
    return {
      jump: root.hasAttribute('data-jump'),
      run: root.dataset.run,
      track: parseFloat(style.transitionDuration) > 0 ? `${style.transitionProperty} ${style.transitionDuration}` : 'none',
      label:
        labelStyle && parseFloat(labelStyle.transitionDuration) > 0
          ? `${labelStyle.transitionProperty} ${labelStyle.transitionDuration}`
          : 'none',
    };
  };
  const base = fx.model;
  let revision = base.practice.revision;
  const at = (step, settings) => {
    const results = base.practice.results.slice();
    for (let i = base.practice.step; i < step; i++) results[i] = { status: 'hit', wrong: 0 };
    revision += 1;
    return { ...base, settings: { ...base.settings, ...settings }, practice: { ...base.practice, step, revision, results } };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 320));
  const first = base.practice.step;
  const out = { reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, first: read() };

  // An ordinary step: where the track is right after the render, and where it comes to rest. The label in force
  // is watched too: it must stand still while the track slides under it.
  const pinned = () => [...root.querySelectorAll('.st-lab')].find((el) => el.style.transform && !el.classList.contains('cut'));
  let step = first;
  out.steps = [];
  for (let n = 0; n < 6; n++) {
    await settle();
    const from = place();
    const label = pinned();
    const labelFrom = label ? label.getBoundingClientRect().left - frame().left : null;
    step += 1;
    fx.show(at(step));
    const state = read();
    const started = place();
    const labelStarted = label && label === pinned() ? label.getBoundingClientRect().left - frame().left : null;
    await settle();
    const to = place();
    const labelTo = label && label === pinned() ? label.getBoundingClientRect().left - frame().left : null;
    out.steps.push({ ...state, from, started, to, labelFrom, labelStarted, labelTo });
  }
  // A move further than what was in sight.
  fx.show(at(first + 60));
  out.far = { ...read(), started: place() };
  await settle();
  out.far.to = place();
  fx.show(at(first + 61));
  out.afterFar = read();
  // By the clock.
  fx.show(at(first + 62, { mode: 'along' }));
  out.turned = read();
  fx.show(at(first + 63, { mode: 'along' }));
  out.clock = read();
  // Held after the time of the step that is due: the strip slides back to that step. Going on, it does not slide.
  const chart = base.chart;
  const held = (state) => {
    const model = at(first + 63, { mode: 'along' });
    return { ...model, practice: { ...model.practice, state } };
  };
  fx.view.frame({ songTime: chart.steps[first + 63].time + 0.2 });
  const from = place();
  fx.show(held('paused'));
  out.held = { ...read(), from, started: place() };
  await settle();
  out.held.to = place();
  fx.show(held('countin'));
  out.countin = read();
  return out;
}

test('the strip slides to the next step and, held, to the due one; not by the clock, after a jump or in reduced motion', async () => {
  for (const motion of ['no-preference', 'reduce']) {
    const { context, page, problems } = await openFixture('390x664', { fixture: 'follow-chord', motion });
    try {
      const seen = await page.evaluate(watchMotion);
      const slides = motion === 'no-preference';
      assert.equal(seen.reduced, !slides);
      assert.deepEqual(seen.first, { jump: true, run: 'step', track: 'none', label: 'none' }, `${motion}: the first render`);
      let stillLabels = 0;
      for (const step of seen.steps) {
        assert.equal(step.jump, false, `${motion}: an ordinary step is taken as a jump`);
        assert.equal(step.track, slides ? 'transform 0.16s' : 'none', `${motion}: the track`);
        assert.equal(step.label, slides ? 'transform 0.16s' : 'none', `${motion}: the labels of the rail`);
        assert.ok(step.to < step.from, `${motion}: the strip did not move on (${step.from} to ${step.to})`);
        assert.ok(Number.isInteger(step.to), `${motion}: at rest the track is not on a whole px (${step.to})`);
        // With motion the track is still where it was when the render returns; without, it is there at once.
        if (slides) {
          assert.ok(
            Math.abs(step.started - step.from) < Math.abs(step.to - step.from) / 2,
            `${motion}: the track jumped (${step.from}, ${step.started}, ${step.to})`,
          );
        } else {
          assert.equal(step.started, step.to, `${motion}: the track did not go at once`);
        }
        if (step.labelFrom !== null && step.labelStarted !== null && step.labelTo !== null) {
          stillLabels += 1;
          assert.ok(
            Math.abs(step.labelStarted - step.labelFrom) <= 0.75 && Math.abs(step.labelTo - step.labelFrom) <= 0.75,
            `${motion}: the label in force moved (${JSON.stringify(step)})`,
          );
        }
      }
      assert.ok(stillLabels >= 2, `${motion}: the label in force was watched through ${stillLabels} steps only`);
      assert.deepEqual([seen.far.jump, seen.far.track, seen.far.label], [true, 'none', 'none'], `${motion}: a far move`);
      assert.equal(seen.far.started, seen.far.to, `${motion}: a far move is slid through`);
      assert.deepEqual(
        [seen.afterFar.jump, seen.afterFar.track], [false, slides ? 'transform 0.16s' : 'none'], `${motion}: the step after a far move`,
      );
      assert.deepEqual(seen.turned, { jump: true, run: 'clock', track: 'none', label: 'none' }, `${motion}: turning to the clock`);
      assert.deepEqual(seen.clock, { jump: false, run: 'clock', track: 'none', label: 'none' }, `${motion}: by the clock`);
      const { held } = seen;
      const slide = slides ? 'transform 0.16s' : 'none';
      assert.deepEqual([held.jump, held.run, held.track, held.label], [false, 'clock', slide, slide], `${motion}: held`);
      assert.ok(
        held.to > held.from + 5 && Number.isInteger(held.to),
        `${motion}: held, the strip did not go back to its step (${held.from} to ${held.to})`,
      );
      if (slides) {
        assert.ok(
          held.started - held.from < (held.to - held.from) / 2,
          `${motion}: held, the track jumped (${held.from}, ${held.started}, ${held.to})`,
        );
      } else {
        assert.equal(held.started, held.to, `${motion}: held, the track did not go at once`);
      }
      assert.deepEqual(seen.countin, { jump: false, run: 'clock', track: 'none', label: 'none' }, `${motion}: going on`);
      assert.deepEqual([...(await page.evaluate(() => window.fixture.errors)), ...problems.script].filter(isOurs), []);
    } finally {
      await context.close();
    }
  }
});
