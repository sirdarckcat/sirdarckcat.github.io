// Unit tests for the shapes of written music: that every number that goes with an outline is true of it.
// Run with: node --test piano/tests/music-glyphs.test.mjs
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as module from '../music-glyphs.js';

const { GLYPHS, UNITS, WEIGHTS } = module;
const SOURCE = fs.readFileSync(new URL('../music-glyphs.js', import.meta.url), 'utf8');
const LICENCE = fs.readFileSync(new URL('../OFL.txt', import.meta.url), 'utf8');

// What each command of the path data takes.
const TAKES = { m: 2, l: 2, h: 1, v: 1, c: 6, z: 0 };

// The closed paths of an outline as lists of cubic curves, [[x, y], [x, y], [x, y], [x, y]]; a line is a curve too.
// It throws on anything that is not path data of the plain kind.
function curvesOf(d) {
  const paths = [];
  let at = [0, 0];
  const rest = d.replace(/([MmLlHhVvCcZz])([^MmLlHhVvCcZz]*)/g, (all, command, text) => {
    const numbers = text.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? [];
    assert.equal(text.replace(/-?(?:\d+\.?\d*|\.\d+)|[\s,]/g, ''), '', `strange text in the path: ${text}`);
    const values = numbers.map(Number);
    const name = command.toLowerCase();
    const size = TAKES[name];
    assert.ok(size ? values.length >= size && values.length % size === 0 : !values.length, `${command} with ${values.length} numbers`);
    const own = command === name; // small letters count from where the pen is
    const go = (to) => {
      paths[paths.length - 1].push([at, at.map((v, k) => v + (to[k] - v) / 3), at.map((v, k) => v + ((to[k] - v) * 2) / 3), to]);
      at = to;
    };
    const from = (x, y) => (own ? [at[0] + x, at[1] + y] : [x, y]);
    if (name === 'z') {
      const [first] = paths[paths.length - 1];
      if (first && (first[0][0] !== at[0] || first[0][1] !== at[1])) go(first[0]);
    }
    for (let i = 0; i < values.length; i += size) {
      const v = values.slice(i, i + size);
      if (name === 'm') {
        at = from(...v);
        paths.push([]);
      } else if (name === 'l') go(from(...v));
      else if (name === 'h') go([own ? at[0] + v[0] : v[0], at[1]]);
      else if (name === 'v') go([at[0], own ? at[1] + v[0] : v[0]]);
      else {
        const points = [from(v[0], v[1]), from(v[2], v[3]), from(v[4], v[5])];
        paths[paths.length - 1].push([at, ...points]);
        at = points[2];
      }
    }
    return '';
  });
  assert.equal(rest.trim(), '', `strange text before the path: ${rest}`);
  return paths;
}

const on = ([a, b, c, d], t) => [0, 1].map((k) => {
  const u = 1 - t;
  return u * u * u * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t * t * t * d[k];
});

// Points close together along an outline.
const pointsOf = (paths, steps = 40) => paths.flat().flatMap((curve) => Array.from({ length: steps + 1 }, (_, i) => on(curve, i / steps)));

const extent = (points) => [
  Math.min(...points.map(([x]) => x)),
  Math.min(...points.map(([, y]) => y)),
  Math.max(...points.map(([x]) => x)),
  Math.max(...points.map(([, y]) => y)),
];

const OUTLINES = new Map(Object.entries(GLYPHS).map(([name, { d }]) => [name, curvesOf(d)]));

test('all that written music needs is there', () => {
  const digits = (stem) => Array.from({ length: 10 }, (_, i) => `${stem}${i}`);
  assert.deepEqual(Object.keys(GLYPHS).sort(), [
    'gClef', 'fClef',
    'noteheadWhole', 'noteheadHalf', 'noteheadBlack', 'augmentationDot',
    'flag8thUp', 'flag8thDown', 'flag16thUp', 'flag16thDown', 'flag32ndUp', 'flag32ndDown',
    'accidentalFlat', 'accidentalNatural', 'accidentalSharp', 'accidentalDoubleFlat', 'accidentalDoubleSharp',
    'restWhole', 'restHalf', 'restQuarter', 'rest8th', 'rest16th', 'rest32nd',
    ...digits('timeSig'), ...digits('tuplet'), ...digits('fingering').slice(0, 6),
    'ottavaAlta', 'ottavaBassaVb',
  ].sort());
  assert.equal(UNITS, 250);
  assert.ok(Object.isFrozen(GLYPHS) && Object.isFrozen(WEIGHTS));
});

test('the box of a shape is where its outline ends on every side', () => {
  for (const [name, paths] of OUTLINES) {
    assert.ok(paths.length && paths.every((path) => path.length > 1), `${name} is made of closed paths`);
    extent(pointsOf(paths)).forEach((edge, i) => {
      const side = ['left', 'top', 'right', 'bottom'][i];
      assert.ok(Math.abs(edge - GLYPHS[name].box[i]) <= 1, `${name} goes ${side} to ${edge}, not ${GLYPHS[name].box[i]}`);
    });
  }
});

test('the bands of a shape lie one under another and hold all of its ink', () => {
  let count = 0;
  for (const [name, { box, bands }] of Object.entries(GLYPHS)) {
    if (!bands) continue;
    count++;
    bands.forEach(([left, top, right, bottom], i) => {
      assert.ok(left < right && top < bottom, `${name}: band ${i} is no box`);
      if (i > 0) assert.equal(top, bands[i - 1][3], `${name}: band ${i} begins where the one before it ends`);
    });
    const whole = [Math.min(...bands.map(([l]) => l)), bands[0][1], Math.max(...bands.map(([, , r]) => r)), bands[bands.length - 1][3]];
    whole.forEach((edge, i) => assert.ok(Math.abs(edge - box[i]) <= 1.01, `${name}: the bands go to ${whole}, the box is ${box}`));
    for (const [x, y] of pointsOf(OUTLINES.get(name))) {
      const held = bands.some(([l, t, r, b]) => x >= l - 0.51 && x <= r + 0.51 && y >= t - 0.51 && y <= b + 0.51);
      assert.ok(held, `${name}: ${x.toFixed(1)} ${y.toFixed(1)} lies in no band`);
    }
    const area = bands.reduce((sum, [l, t, r, b]) => sum + (r - l) * (b - t), 0);
    assert.ok(area < 0.9 * (box[2] - box[0]) * (box[3] - box[1]), `${name}: the bands are worth having`);
  }
  assert.ok(count >= 8, 'flags and signs have bands');
});

test('stems stand at the edges of the heads, and flags hang on their tips', () => {
  for (const name of ['noteheadHalf', 'noteheadBlack']) {
    const { box, stemUp, stemDown } = GLYPHS[name];
    assert.equal(stemUp[0], box[2], `${name}: a stem goes up along the right edge`);
    assert.equal(stemDown[0], box[0], `${name}: a stem goes down along the left edge`);
    // The head leans, so the stem leaves it above the middle on the right and under it on the left.
    assert.ok(stemUp[1] < 0 && stemUp[1] > -UNITS / 4, `${name}: ${stemUp}`);
    assert.ok(stemDown[1] > 0 && stemDown[1] < UNITS / 4, `${name}: ${stemDown}`);
    // The corner of the stem touches the ink: there is a point of the outline right beside it.
    for (const [x, y] of [stemUp, stemDown]) {
      const near = Math.min(...pointsOf(OUTLINES.get(name)).map(([px, py]) => Math.hypot(px - x, py - y)));
      assert.ok(near <= 12, `${name}: the stem at ${x} ${y} is ${near.toFixed(1)} from the head`);
    }
  }
  assert.equal(GLYPHS.noteheadWhole.stemUp, undefined);
  for (const [name, { box, stemUp, stemDown }] of Object.entries(GLYPHS)) {
    if (!name.startsWith('flag')) continue;
    const up = name.endsWith('Up');
    const [x, y] = up ? stemUp : stemDown;
    assert.equal(up ? stemDown : stemUp, undefined, `${name} hangs one way`);
    assert.equal(x, 0, name);
    assert.equal(box[0], 0, `${name} begins at the left edge of its stem`);
    const end = up ? box[1] : box[3];
    assert.ok(Math.abs(y - end) <= 0.3 * UNITS, `${name}: the tip of the stem at ${y} is near the end of the flag at ${end}`);
  }
});

test('the shapes are the right way up and as large as the staff wants them', () => {
  const spaces = (name) => GLYPHS[name].box.map((v) => v / UNITS);
  const near = (actual, wanted, tolerance, label) => {
    assert.ok(Math.abs(actual - wanted) <= tolerance, `${label}: ${actual}, not ${wanted}`);
  };
  for (const name of ['noteheadWhole', 'noteheadHalf', 'noteheadBlack']) {
    const [, top, , bottom] = spaces(name);
    near(top, -0.5, 0.01, name);
    near(bottom, 0.5, 0.01, name);
  }
  // A treble clef on the G line goes far over the staff and a little under it.
  const [, top, , bottom] = spaces('gClef');
  assert.ok(top < -4 && top > -4.6 && bottom > 2.4 && bottom < 2.8, `${top} ${bottom}`);
  // The dots of a bass clef stand over and under the line of its F.
  const dots = OUTLINES.get('fClef').map((path) => extent(pointsOf([path]))).filter(([l, , r]) => r - l < UNITS / 2);
  assert.equal(dots.length, 2);
  assert.deepEqual(dots.map(([, t, , b]) => Math.round((t + b) / 2 / UNITS * 10) / 10).sort((a, b) => a - b), [-0.5, 0.5]);
  // Naturals and sharps are as high over their line as under it; a flat stands on it with its bowl and goes up.
  for (const name of ['accidentalNatural', 'accidentalSharp']) near(spaces(name)[1], -spaces(name)[3], 0.05, name);
  assert.ok(spaces('accidentalFlat')[1] < -1.6 && spaces('accidentalFlat')[3] < 0.8);
  // The bar rest hangs from its line, the half rest lies on it.
  assert.ok(Math.abs(spaces('restWhole')[1]) < 0.05 && spaces('restWhole')[3] > 0.4);
  assert.ok(Math.abs(spaces('restHalf')[3]) < 0.05 && spaces('restHalf')[1] < -0.4);
  // Two figures of a metre fill the staff.
  for (let i = 0; i < 10; i++) {
    const [, t, , b] = spaces(`timeSig${i}`);
    assert.ok(t >= -1.05 && t < -0.95 && b <= 1.05 && b > 0.95, `timeSig${i}: ${t} ${b}`);
    const [l, , r, foot] = spaces(`tuplet${i}`);
    assert.ok(Math.abs(foot) < 0.05 && r - l > 0.4 && r - l < 1.6, `tuplet${i}`);
  }
  // Those of the fingers stand upright and are all of one height, so that they can be set in the same size and one over the other.
  const heights = Array.from({ length: 6 }, (_, i) => {
    const [l, t, r, b] = spaces(`fingering${i}`);
    assert.ok(Math.abs(b) < 0.05 && r - l > 0.4 && r - l < b - t, `fingering${i}`);
    return b - t;
  });
  assert.ok(Math.min(...heights) === 1.4 && Math.max(...heights) < 1.46, `${heights}`);
});

test('lines are at the upper end of what is usual', () => {
  const thick = {
    staffLine: [0.08, 0.14],
    stem: [0.09, 0.15],
    beam: [0.5, 0.5],
    ledger: [0.13, 0.2],
    bar: [0.13, 0.2],
    thickBar: [0.5, 0.5],
    tieMiddle: [0.18, 0.25],
    tieEnd: [0.08, 0.11],
    bracket: [0.12, 0.16],
  };
  const apart = { beamGap: [0.25, 0.3], ledgerOut: [0.3, 0.4], barGap: [0.35, 0.45] };
  assert.deepEqual(Object.keys(WEIGHTS).sort(), [...Object.keys(thick), ...Object.keys(apart)].sort());
  for (const [name, [least, most]] of Object.entries(thick)) {
    assert.ok(WEIGHTS[name] >= (least + most) / 2 && WEIGHTS[name] <= most, `${name}: ${WEIGHTS[name]}`);
  }
  for (const [name, [least, most]] of Object.entries(apart)) {
    assert.ok(WEIGHTS[name] >= least && WEIGHTS[name] <= most, `${name}: ${WEIGHTS[name]}`);
  }
  assert.ok(WEIGHTS.ledger > WEIGHTS.staffLine && WEIGHTS.bar > WEIGHTS.staffLine && WEIGHTS.tieMiddle > WEIGHTS.tieEnd);
});

test('the licence goes with the shapes, and nothing of ours bears the name of the font', () => {
  assert.match(LICENCE, /^Copyright © \d{4}, Steinberg Media Technologies GmbH \(http:\/\/www\.steinberg\.net\/\),/);
  assert.match(LICENCE, /with Reserved Font Name "Bravura"\./);
  assert.match(LICENCE, /SIL OPEN FONT LICENSE Version 1\.1 - 26 February 2007/);
  const parts = ['PREAMBLE', 'DEFINITIONS', 'PERMISSION AND CONDITIONS', 'TERMINATION', 'DISCLAIMER'];
  for (const part of parts) assert.ok(LICENCE.includes(`\n${part}\n`), part);
  const head = SOURCE.slice(0, SOURCE.indexOf('/**'));
  assert.ok(head.includes('SIL OPEN FONT LICENSE, VERSION 1.1') && head.includes('OFL.txt'));
  assert.match(head, /Copyright © \d{4}, Steinberg Media Technologies GmbH/);
  for (const name of [...Object.keys(module), ...Object.keys(GLYPHS), ...Object.keys(WEIGHTS)]) assert.doesNotMatch(name, /bravura/i);
  assert.doesNotMatch(SOURCE.slice(head.length), /bravura/i, 'only the head of the file says where the shapes come from');
});
