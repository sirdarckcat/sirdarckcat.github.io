// Tests for the lettering (view-glyphs.js): what is drawn, what is said to assistive technology, and that
// nothing a person or a file wrote can become markup. How the drawings look is for the fixture 'glyphs' of
// tests/views.html; that the letters of a name keep apart, stay open and cannot be taken for one another is measured here.
// Run with: node --test piano/tests/view-glyphs.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  accidentalSvg, chordHtml, chordText, iconSvg, ICONS, nameSvg, nameWidth, spokenName, STATUS_ICON, textHtml,
} from '../view-glyphs.js';

const LETTERS = [...'ABCDEFG'];
const SYLLABLES = ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'];

/** What a screen reader finds in the markup: the pictures are hidden, their words are text. */
const heard = (html) => html.replace(/<svg[^]*?<\/svg>/g, '').replace(/<[^>]+>/g, '');

test('textHtml: every sign is drawn and said, and never parted from its letter', () => {
  assert.equal(textHtml('No signs here.'), 'No signs here.');
  assert.equal(textHtml(''), '');
  assert.equal(textHtml(null), '');
  assert.equal(textHtml(undefined), '');
  assert.equal(textHtml('a < b & c'), 'a &lt; b &amp; c');
  const said = textHtml('Once more: B♭, the first B♭ below middle C.');
  assert.equal(said.match(/<span class="nb">/g).length, 2, 'both names are kept on one line');
  assert.match(said, /^Once more: <span class="nb">B<svg class="fl"[^]*?<\/svg><span class="vh"> flat<\/span>,<\/span> the first /);
  assert.match(said, / the first <span class="nb">B<svg/);
  assert.ok(!/[♭♯♮]/.test(said), 'every sign is drawn');
  assert.equal(heard(said), 'Once more: B flat, the first B flat below middle C.');
  assert.match(textHtml('F♯ minor · 96 BPM'), /^<span class="nb">F<svg[^]*<\/span> minor · 96 BPM$/);
  assert.equal(heard(textHtml('C♮ again')), 'C natural again');
  assert.equal(textHtml('Bb and F#'), 'Bb and F#', 'in a sentence the letters b and # are letters');
});

test('names and chord symbols: drawn from their form, spoken in words', () => {
  assert.equal(spokenName('Bb'), 'B flat');
  assert.equal(spokenName('F♯'), 'F sharp');
  assert.equal(spokenName('C♮'), 'C natural');
  assert.equal(spokenName('Cdim'), 'Cdim', 'what is no note name is said as it is');
  assert.match(nameSvg('Bb'), /^<svg class="nm" [^>]*role="img" aria-label="B flat"/);
  assert.match(nameSvg('Bb', { label: null }), /aria-hidden="true"/);
  const held = nameSvg('E', { size: 40, label: 'E, held', cls: 'big' });
  assert.match(held, /^<svg class="nm big" [^>]*style="font-size:40px" role="img" aria-label="E, held"/);
  assert.equal(nameSvg('H'), '');
  assert.equal(nameSvg('Bbb'), '');
  assert.equal(nameWidth('H'), 0);
  assert.ok(nameWidth('Bb') > nameWidth('B') && nameWidth('F#') > nameWidth('F'));
  for (const root of [...LETTERS, ...SYLLABLES]) {
    for (const sign of ['', 'b', '♭', '#', '♯', '♮']) {
      const name = root + sign;
      assert.match(nameSvg(name), /^<svg/, name);
      const [, width] = /viewBox="0 -8 ([\d.]+) 108"/.exec(nameSvg(name));
      assert.ok(Math.abs(nameWidth(name) - Number(width) * 0.0072) < 1e-9, `${name} is as wide as it says`);
      assert.equal(nameSvg(name).match(/<path/g).length, root.length + (sign ? 1 : 0), `${name}: every letter is drawn, and its sign`);
    }
  }

  assert.equal(heard(chordHtml('Bbm7/Ab')), 'B flatm7/A flat');
  assert.match(chordHtml('Bbm'), /^B<svg class="fl"[^]*<\/span>m$/);
  assert.equal(chordHtml('N.C.'), 'N.C.');
});

test('Do Re Mi: names and chord symbols in syllables, drawn and spoken like the letters', () => {
  assert.equal(spokenName('Sib'), 'Si flat');
  assert.equal(spokenName('Fa♯'), 'Fa sharp');
  assert.equal(spokenName('Sol♮'), 'Sol natural');
  assert.equal(spokenName('Do'), 'Do');
  assert.match(nameSvg('Solb', { size: 25 }), /^<svg class="nm" [^>]*style="font-size:25px" role="img" aria-label="Sol flat"/);
  assert.equal(nameSvg('Mib'), nameSvg('Mi♭'), 'the sign and the letter that stands for it are the same drawing');
  for (const none of ['do', 'DO', 'So', 'Ut', 'Sibb', 'Sib4', 'Dom', 'Laa', 'Bbm']) {
    assert.deepEqual([nameSvg(none), nameWidth(none), spokenName(none)], ['', 0, none], `${none} is no note name`);
  }

  assert.equal(heard(chordHtml('Sibm7/Lab')), 'Si flatm7/La flat');
  assert.equal(heard(chordHtml('Fa#m7b5')), 'Fa sharpm7b5', 'the b of a quality is part of its text');
  assert.equal(chordHtml('Dom'), 'Dom');
  assert.equal(chordHtml('Solsus4/Do'), 'Solsus4/Do');
  const symbols = ['Sibm7/Lab', 'Bb/F#', 'Fa#m7b5', 'N.C.', 'Dom'];
  assert.deepEqual(symbols.map(chordText), ['Si♭m7/La♭', 'B♭/F♯', 'Fa♯m7b5', 'N.C.', 'Dom']);
});

// ---- the drawings themselves

// The outline of a path as rings of points. The drawings use absolute places only, and arcs without a turn.
function rings(d) {
  const out = [];
  let [x, y] = [0, 0];
  const to = (nx, ny) => {
    [x, y] = [nx, ny];
    out[out.length - 1].push([x, y]);
  };
  for (const [, command, rest] of d.matchAll(/([MHVLCAZ])([^MHVLCAZ]*)/g)) {
    const n = (rest.match(/-?(?:\d+\.?\d*|\.\d+)/g) || []).map(Number);
    if (command === 'M') out.push([]);
    for (let i = 0; (command === 'M' || command === 'L') && i < n.length; i += 2) to(n[i], n[i + 1]);
    if (command === 'H') to(n[0], y);
    if (command === 'V') to(x, n[0]);
    for (let i = 0; command === 'C' && i < n.length; i += 6) {
      const from = [x, y];
      const at = (t, k) => {
        const bends = 3 * t * (1 - t) * ((1 - t) * n[i + k] + t * n[i + 2 + k]);
        return (1 - t) ** 3 * from[k] + bends + t ** 3 * n[i + 4 + k];
      };
      for (let t = 1; t <= 16; t++) to(at(t / 16, 0), at(t / 16, 1));
    }
    for (let i = 0; command === 'A' && i < n.length; i += 7) {
      const [rx, ry, , large, sweep, ex, ey] = n.slice(i, i + 7);
      const grow = Math.max(1, Math.hypot((x - ex) / rx, (y - ey) / ry) / 2); // radii too short for the ends reach them
      const [ax, ay, bx, by] = [x / rx / grow, y / ry / grow, ex / rx / grow, ey / ry / grow];
      const [qx, qy] = [(ax - bx) / 2, (ay - by) / 2];
      const off = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 / (qx * qx + qy * qy) - 1));
      const [cx, cy] = [(ax + bx) / 2 + off * qy, (ay + by) / 2 - off * qx];
      const from = Math.atan2(ay - cy, ax - cx);
      let turn = Math.atan2(by - cy, bx - cx) - from;
      if (sweep && turn < 0) turn += 2 * Math.PI;
      if (!sweep && turn > 0) turn -= 2 * Math.PI;
      const place = (t) => [(cx + Math.cos(from + turn * t)) * rx * grow, (cy + Math.sin(from + turn * t)) * ry * grow];
      for (let t = 1; t <= 16; t++) to(...place(t / 16));
    }
  }
  return out;
}

// The pieces of a drawn name in the units of its box: every letter and the sign, with where they stand and whether a
// point is in their ink.
function pieces(name) {
  const paths = nameSvg(name).matchAll(/<path fill-rule="(\w+)"(?: transform="translate\(([-\d.]+)\)")? d="([^"]+)"/g);
  return [...paths].map(([, rule, dx, d]) => {
    const shape = rings(d).map((ring) => ring.map(([x, y]) => [x + Number(dx || 0), y]));
    const edges = shape.flatMap((ring) => ring.map((from, i) => [from, ring[(i + 1) % ring.length]]));
    const ink = (x, y) => {
      let [crossings, winding] = [0, 0];
      for (const [[x0, y0], [x1, y1]] of edges) {
        if ((y0 <= y) === (y1 <= y) || x0 + ((y - y0) / (y1 - y0)) * (x1 - x0) <= x) continue;
        crossings++;
        winding += y1 > y0 ? 1 : -1;
      }
      return rule === 'evenodd' ? crossings % 2 === 1 : winding !== 0;
    };
    const [xs, ys] = [0, 1].map((k) => shape.flat().map((point) => point[k]));
    return { edges, ink, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  });
}

// The runs of ink and of no ink along a line across a letter, from the first ink to the last: [[ink, length], ...].
function across(piece, y) {
  const runs = [];
  for (let x = piece.left + 0.05; x < piece.right; x += 0.1) {
    const ink = piece.ink(x, y);
    if (runs.length && runs[runs.length - 1][0] === ink) runs[runs.length - 1][1] += 0.1;
    else if (runs.length || ink) runs.push([ink, 0.1]);
  }
  return runs[runs.length - 1][0] ? runs : runs.slice(0, -1);
}

test('the syllables are of the same hand as the letters: as tall, as heavy, on one line, open at the smallest size', () => {
  const near = (value, wanted, slack, what) => {
    assert.ok(Math.abs(value - wanted) <= slack, `${what}: ${value.toFixed(2)} is not ${wanted}`);
  };
  for (const name of SYLLABLES) {
    const [capital, ...small] = pieces(name);
    assert.deepEqual([capital.left, capital.top, capital.bottom], [0, 0, 100], `${name}: the capital stands as A to G do`);
    small.forEach((letter, i) => {
      near(letter.bottom, 100, 0.05, `where ${name[i + 1]} stands`);
      if (name[i + 1] === 'l') assert.ok(letter.top <= 0 && letter.top >= -8, 'an l is as tall as a capital, or a little taller');
      else if (name[i + 1] !== 'i') near(letter.bottom - letter.top, 74, 0.5, `height of ${name[i + 1]}`);
    });
  }
  // Stems: where a line across the letter meets its first upright.
  for (const [name, y] of [['B', 28], ['D', 50], ['E', 30], ['F', 30], ['Do', 50], ['Re', 80], ['Fa', 30], ['La', 50]]) {
    near(across(pieces(name)[0], y)[0][1], 18, 0.2, `stem of ${name[0]} in ${name}`);
  }
  for (const [name, at, y] of [['Re', 1, 72], ['Do', 1, 63], ['Mi', 1, 63], ['Sol', 2, 50]]) {
    near(across(pieces(name)[at], y)[0][1], 17, 0.2, `stem of ${name[at]} in ${name}`);
  }
  // Counters: 2 px and more where names are 25 px. The a has two, one under its arm and one in its bowl.
  for (const [name, at, y] of [['Do', 0, 50], ['Re', 0, 28], ['Do', 1, 63], ['Re', 1, 50], ['Fa', 1, 46], ['Fa', 1, 77], ['Sol', 1, 63]]) {
    const runs = across(pieces(name)[at], y);
    assert.deepEqual(runs.map(([ink]) => ink), [true, false, true], `${name[at]} in ${name} is open`);
    assert.ok(runs[1][1] * 0.0072 * 25 >= 2, `${name[at]} in ${name} is open: ${runs[1][1].toFixed(1)} units`);
  }
});

test('the letters of a name keep apart, and never fall apart', () => {
  // Every edge as points a unit apart.
  const points = ({ edges }) => edges.flatMap(([[x0, y0], [x1, y1]]) => {
    const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0)) || 1;
    return Array.from({ length: steps }, (_, k) => [x0 + ((x1 - x0) * k) / steps, y0 + ((y1 - y0) * k) / steps]);
  });
  for (const name of SYLLABLES.flatMap((root) => [root, `${root}b`, `${root}#`, `${root}♮`])) {
    const drawn = pieces(name);
    for (let i = 1; i < drawn.length; i++) {
      let apart = Infinity;
      const others = points(drawn[i]);
      for (const [x0, y0] of points(drawn[i - 1])) {
        for (const [x1, y1] of others) apart = Math.min(apart, Math.hypot(x1 - x0, y1 - y0));
      }
      assert.ok(apart >= 4 && apart <= 10, `${name}: ${apart.toFixed(1)} units between its parts ${i} and ${i + 1}`);
    }
    const right = Math.max(...drawn.map((piece) => piece.right)) * 0.0072;
    assert.ok(Math.abs(right - nameWidth(name)) < 1e-6, `${name} ends where its box does`);
  }
});

test('at the smallest size and out of focus no two syllables are as alike as the two letters most alike', () => {
  const CELL = 1 / 0.0072 / 25; // units to a pixel where names are 25 px
  const [COLUMNS, ROWS] = [30, 22];
  const weights = [-2, -1, 0, 1, 2].map((i) => Math.exp((-i * i) / 2) / 2.4837);
  const blur = (grid, dx, dy) => grid.map((row, r) => row.map((_, c) => (
    weights.reduce((sum, weight, i) => sum + weight * (grid[r + (i - 2) * dy]?.[c + (i - 2) * dx] ?? 0), 0))));
  const seen = (name) => {
    const drawn = pieces(name);
    assert.ok(drawn.length, `${name} is drawn`);
    const cover = (c, r) => {
      let hit = 0;
      for (let k = 0; k < 9; k++) {
        const [x, y] = [(c - 1 + ((k % 3) + 0.5) / 3) * CELL, (r - 3 + (Math.floor(k / 3) + 0.5) / 3) * CELL];
        if (drawn.some((piece) => piece.ink(x, y))) hit++;
      }
      return hit / 9;
    };
    const sharp = Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLUMNS }, (_, c) => cover(c, r)));
    return blur(blur(sharp, 1, 0), 0, 1).flat();
  };
  // What is ink in one and not in the other, as a share of the ink: 0 for the same picture.
  const closest = (names) => {
    const pictures = names.map(seen);
    let best = { apart: Infinity };
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const differs = pictures[i].reduce((sum, value, k) => sum + Math.abs(value - pictures[j][k]), 0);
        const apart = (2 * differs) / pictures[i].reduce((sum, value, k) => sum + value + pictures[j][k], 0);
        if (apart < best.apart) best = { apart, pair: `${names[i]} and ${names[j]}` };
      }
    }
    return best;
  };
  const [letters, syllables] = [closest(LETTERS), closest(SYLLABLES)];
  assert.ok(syllables.apart > 1.5 * letters.apart,
    `${syllables.pair} ${syllables.apart.toFixed(2)} apart, ${letters.pair} ${letters.apart.toFixed(2)}`);
});

test('names as wide as the layout counts on', () => {
  // view-layout.js sizes the keyboards and the strip by these: in letters what they always were, in syllables wider.
  const widths = { A: 0.4032, Ab: 0.7272, 'A#': 0.7776, Bb: 0.6984, Db: 0.6984, F: 0.3312, Gb: 0.6984, 'G#': 0.7488 };
  for (const [name, width] of Object.entries(widths)) {
    assert.ok(Math.abs(nameWidth(name) - width) < 1e-9, `${name}: ${nameWidth(name)}`);
  }
  const between = (names, least, most) => {
    for (const name of names) assert.ok(nameWidth(name) >= least && nameWidth(name) <= most, `${name}: ${nameWidth(name)}`);
  };
  between(SYLLABLES, 0.53, 0.92);
  between(SYLLABLES.flatMap((root) => [`${root}b`, `${root}#`]), 0.88, 1.31);
});

test('marks: one for every way a step can end, and nothing for a mark there is not', () => {
  for (const [status, name] of Object.entries(STATUS_ICON)) assert.ok(ICONS[name], `${status} is shown as ${name}`);
  assert.deepEqual(Object.keys(STATUS_ICON).sort(), ['early', 'hit', 'late', 'miss', 'skipped', 'unconfirmed']);
  assert.match(iconSvg('tick', 'big'), /^<svg class="ic big" viewBox="0 0 24 24" aria-hidden="true"/);
  for (const none of ['', 'nothing', 'constructor', '__proto__']) {
    assert.equal(iconSvg(none), '');
    assert.equal(accidentalSvg(none), '');
  }
  const drawn = /^<svg class="ic"[^>]*>(<path fill-rule="evenodd" d="M[^"]+"\/>)+<\/svg>$/;
  for (const name of Object.keys(ICONS)) assert.match(iconSvg(name), drawn, name);
});

test('on by a bar is back by a bar, turned round', () => {
  // The corners of a mark that has only straight sides, from left to right.
  const corners = (path) => {
    let at = [0, 0];
    const all = [];
    for (const [, command, numbers] of path.matchAll(/([MLlHhVvz])([\d. -]*)/g)) {
      const [x, y] = numbers.match(/-?[\d.]+/g)?.map(Number) ?? [];
      if (command === 'z') continue;
      if (command === 'M' || command === 'L') at = [x, y];
      if (command === 'l') at = [at[0] + x, at[1] + y];
      if (command === 'H') at = [x, at[1]];
      if (command === 'h') at = [at[0] + x, at[1]];
      if (command === 'V') at = [at[0], x];
      if (command === 'v') at = [at[0], at[1] + x];
      all.push(at.map((value) => value.toFixed(2)).join(' '));
    }
    return all.sort();
  };
  const turned = corners(ICONS.back).map((corner) => corner.split(' ').map(Number)).map(([x, y]) => `${(24 - x).toFixed(2)} ${y.toFixed(2)}`);
  assert.deepEqual(corners(ICONS.forward), turned.sort());
  assert.equal(turned.length, 7);
});

test('text from a song or a file cannot become markup', () => {
  const nasty = '<img src=x onerror="boom()">♭';
  for (const html of [textHtml(nasty), chordHtml(nasty), nameSvg('C', { label: nasty, cls: nasty }), iconSvg('tick', nasty)]) {
    assert.doesNotMatch(html, /<img/);
    assert.doesNotMatch(html.replace(/<svg[^>]*>/g, (tag) => tag.replace(/"[^"]*"/g, '""')), /onerror="/, 'nor a new attribute');
  }
});
