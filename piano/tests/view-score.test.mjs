// The part as sheet music (view-score.js).
//
// Which bars are in sight and where a line stands is arithmetic, and tested in score-layout.test.mjs. Here the part itself is
// looked at in a real browser (Chromium, through Playwright): every fixture of models-score.js in the real view, at the sizes
// people use and in both themes; and in a box of its own a walk through the song step by step and by the clock, with an eye on
// everything that must not move, wrong keys at their places, taps, the names of chords, what a step costs, and the end of it.
// Run with: node --test piano/tests/view-score.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkModel } from './fixtures/fake-view.js';
import { fixtureTools } from './fixtures/models.js';
import { chartOf, fixtures, PIECES, SCORE_FIXTURE_NAMES } from './fixtures/models-score.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Phones both ways up, with and without the browser's bars, tablets, a laptop.
const SIZES = ['360x640', '390x664', '390x844', '844x390', '640x360', '768x1024', '1024x768', '1440x900'];
const sizeOf = (text) => text.split('x').map(Number);

// Rectangles of a sheet, much as the room gives them: one row of two bars, two rows of one, and two rows of three.
const BESIDE = { w: 701, h: 314, like: 10 };
const UNDER = { w: 390, h: 595, like: 10 };
const LAPTOP = { w: 1440, h: 738, like: 12.5 };
const LEFT = { w: 522, h: 172, like: 10 }; // for one hand, on a phone that lies on its side

const song = () => fixtureTools(songFrom(readFileSync(SONG_FILE)));

// ------------------------------------------------------------------------------------------- without a browser

test('the fixtures of models-score.js are sound and show the states they are named for', () => {
  const tools = song();
  const all = fixtures(tools);
  assert.deepEqual(Object.keys(all).sort(), [...SCORE_FIXTURE_NAMES].sort());
  for (const [name, { model, before: way = [] }] of Object.entries(all)) {
    for (const one of [...way, model]) {
      assert.deepEqual(checkModel(one), [], name);
      assert.equal(one.settings.score, 'staff', name);
    }
  }
  const play = (name) => all[name].model.practice;
  const at = (name) => all[name].model.chart.steps[play(name).step];
  assert.ok(['R', 'L'].every((hand) => at('due').notes.some((note) => note.hand === hand)), 'both hands strike');
  assert.equal(play('hand-done').verdict.have.length, at('due').notes.filter((note) => note.hand === 'L').length);
  for (const [name, kind] of [['wrong', 'wrong'], ['wrong-two', 'wrong'], ['unsure', 'unsure'], ['building', 'building']]) {
    assert.equal(play(name).verdict.kind, kind);
  }
  for (const [name, state] of [['paused', 'paused'], ['ready', 'ready'], ['count-in', 'countin'], ['finished', 'finished']]) {
    assert.equal(play(name).state, state);
  }
  assert.ok(at('rolled').rolled);
  assert.ok(new Set(play('marks').results.map((result) => result.status)).size > 3);
  assert.ok(all['loop-long'].model.settings.loop && all.turned.before.length > 1);
  assert.equal(play('section-done').step, all['section-done'].model.chart.steps.length, 'as the session reports the end of a stretch');
});

test('the module touches nothing when it is imported, and measures nothing in the document', () => {
  const text = readFileSync(path.join(pianoDir, 'view-score.js'), 'utf8');
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const measuring = ['getBoundingClientRect', 'offsetWidth', 'offsetHeight', 'getComputedStyle', 'clientWidth', 'getBBox'];
  for (const word of [...measuring, 'fetch(', 'localStorage']) assert.ok(!code.includes(word), word);
  assert.doesNotMatch(code, /^(?:document|window|globalThis)\b/m);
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

// A script error is this part's when it names it: the view reports what a part threw as "[view] score.update() failed", and an
// error nobody caught carries its file in its stack.
const isOurs = (text) => /score\.(update|frame|destroy)\(\)|view-score|score-layout|sheet of music/.test(text);

async function openPage(url, { size = [800, 700], theme = 'light', touch = false, motion = 'reduce', scale = 1 } = {}) {
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] }, hasTouch: touch, reducedMotion: motion, deviceScaleFactor: scale, colorScheme: theme,
  });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(`script error: ${error.message} ${error.stack || ''}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
  });
  await page.goto(`${server.url}/tests/views.html${url}`, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(document.documentElement.dataset.ready), null, { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.fixture.error), null, `${url} could not be drawn`);
  return { context, page, problems };
}

// RUNS IN THE PAGE. A part of a given size and nothing else, and what it takes to lead it: window.sheet.
async function installSheet({ w, h, like }) {
  const [lay, data, room, part, own, { engraveBar }, { GLYPHS, UNITS }, { fixtureTools: toolsOf }, whole] = await Promise.all([
    import('/score-layout.js'), import('/view-data.js'), import('/view-layout.js'), import('/view-score.js'),
    import('/tests/fixtures/models-score.js'), import('/engraving.js'), import('/music-glyphs.js'),
    import('/tests/fixtures/models.js'), import('/tests/fixtures/song.js'),
  ]);
  const tools = toolsOf(whole.songFrom(await (await fetch(whole.SONG_FILE)).arrayBuffer()));
  document.getElementById('view').remove();
  const root = document.createElement('div');
  root.className = 'part part-score';
  root.style.cssText = `--w:${w}px;--h:${h}px`;
  document.body.append(root);
  const actions = [];
  const score = part.createScore(root, { onAction: (action) => actions.push(action) });
  const plain = room.layoutFor(1024, 768, {}); // the Display is made for one; the sheet reads nothing that depends on it
  const kept = new Map(); // what is asked for by the same words is the same object, as the view hands it on
  const chartOf = (piece, hands) => (piece ? once(`${piece} ${hands}`, () => own.chartOf(own.PIECES[piece], hands)) : tools.chart(hands));
  const once = (key, make) => {
    if (!kept.has(key)) kept.set(key, make());
    return kept.get(key);
  };
  const ids = new WeakMap();
  const idOf = (chart) => {
    if (!ids.has(chart)) ids.set(chart, `chart ${kept.size}`);
    return ids.get(chart);
  };
  const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
  const brush = document.createElement('canvas').getContext('2d');

  window.sheet = {
    lay, tools, own, root, actions, score, frame, chartOf, page: null, rules: null, facts: null,
    // Shows a Model, or a step with what is said of it; `piece` one of PIECES in place of the song; `songTime` as the clock would tell it
    // right after; `other`: a Layout made anew, with what is different in it.
    show({ model, hands = 'both', piece, chart = chartOf(piece, hands), settings = {}, practice = {}, input, songTime, other = null }) {
      const whole = { from: 0, to: chart.steps.length - 1 };
      const shown = model || tools.model({
        chart, settings: { hands, score: 'staff', chordNames: false, fingers: false, ...settings }, ...(input ? { input } : {}),
        practice: tools.practice(chart, { range: whole, ...practice }),
      });
      const { names, chordNames, mode, loop, fingers } = shown.settings;
      const facts = lay.scoreFacts(shown.chart);
      const key = `${idOf(shown.chart)}|${chordNames}|${fingers}`;
      const sheetWith = (more) => lay.scoreFor(w, h, facts, { like, chordNames, ...more });
      const layout = once(key, () => (
        { score: { ...sheetWith(fingers ? { fingers: { sheet: sheetWith({}), said: false } } : {}), x: 0, y: 0 } }
      ));
      const display = once(`${key}|${names}`, () => data.buildDisplay(shown.chart, plain, { names, chordNames }));
      score.update({ model: shown, layout: other ? { score: { ...layout.score, ...other } } : layout, display, letters: null });
      if (songTime !== undefined) score.frame({ songTime });

      // What is to be in sight, by the arithmetic the tests of score-layout.js hold to the player's needs.
      const { range } = shown.practice;
      const fitted = once(`${key} grid`, () => lay.sheetFor(facts, layout.score, 1 / devicePixelRatio));
      const ends = lay.endsOf({ barOf: facts.barOf, range });
      const grid = loop ? once(`${key} loop ${ends.first} ${ends.last}`, () => lay.loopSheet(facts, fitted, ends)) : fitted;
      const old = window.sheet.rules;
      const fresh = !old || old.grid !== grid || old.loop !== loop || old.range.from !== range.from || old.range.to !== range.to;
      const row = grid.unit === 'row';
      window.sheet.rules = {
        bars: facts.bars, barOf: facts.barOf, cols: row ? grid.cols : 1, units: row ? grid.rows : grid.cols, pickup: grid.pickup,
        range, loop, leads: mode === 'along', grid,
      };
      window.sheet.facts = facts;
      const begun = display.sections.filter(({ barFrom, barTo }) => barTo >= barFrom && barFrom > 0);
      window.sheet.doubles = new Set(begun.map(({ barFrom }) => barFrom - 1));
      window.sheet.page = lay.turnPage(fresh ? null : window.sheet.page, shown.practice.step, window.sheet.rules);
      return shown;
    },
    cells: () => [...root.querySelectorAll('.sc-unit:not(.sc-head)')],
    // The line that is seen in a cell: the last one that is on.
    front: (cell) => [...cell.children].filter((el) => el.classList.contains('on')).pop() || null,
    // The line that lies ready.
    ahead: () => root.querySelector('.sc-line:not(.on)'),
    numbers: (line) => (line ? [...line.querySelectorAll('.sc-no')].map((el) => Number(el.dataset.bar)) : []),
    // Whether every cell shows what it is to show.
    settled() {
      const { cells, front, numbers, page, facts: { notation: { measures } } } = window.sheet;
      return cells().every((cell, i) => {
        const line = page.lines[i];
        const wanted = line ? Array.from({ length: line.to - line.from + 1 }, (_, k) => line.from + k) : [];
        return Boolean(front(cell)) && numbers(front(cell)).join() === wanted.filter((bar) => measures[bar].start === 0).join();
      });
    },
    // Waits, for frames and not for a time, until something is so.
    async until(what, most = 200) {
      for (let i = 0; i < most; i++) {
        if (what()) return i;
        await frame();
      }
      return -1;
    },
    // Until nothing is left to be drawn ahead.
    idle() {
      const { until, settled, ahead, page, rules } = window.sheet;
      return until(() => settled() && (Boolean(ahead()) || !lay.nextTurn(page, rules)));
    },
    boxOf(el) {
      const { left: l, top: t, right: r, bottom: b, width: wide, height: high } = el.getBoundingClientRect();
      return { l, t, r, b, w: wide, h: high, x: (l + r) / 2, y: (t + b) / 2 };
    },
    // A bar that is in sight as engraving.js has it, item by item, each with its box on the screen; `ink`: what is drawn at a place of a
    // staff, by the look of it ('black', 'done', 'dim', null for the sheet); `look`: the same for a glyph or a line, wherever it has ink;
    // `places`: where one has its own ink, clear of the edge of that, in spaces, as `ink` is asked, and `at` in px of the screen.
    written(bar) {
      const { page, rules: { grid, loop, range }, facts, doubles, cells, front, boxOf } = window.sheet;
      const { first, last } = lay.endsOf({ barOf: facts.barOf, range });
      const unit = page.lines.findIndex((line) => line && line.from <= bar && bar <= line.to);
      const line = page.lines[unit];
      const plan = lay.planLine(facts, grid, line, { repeat: loop ? { from: first, to: last } : null, doubles, end: last, cell: unit });
      const planned = plan.bars[bar - line.from];
      const { lead, tail, beside } = planned;
      const width = planned.w / plan.space - lead - tail;
      const { staves, columns } = engraveBar(facts.notation.measures[bar], { width, hands: facts.hands, ...beside });
      const el = front(cells()[unit]);
      const at = boxOf(el);
      const drawn = el.querySelectorAll('.sc-ink > g:not(.sc-clef)')[bar - line.from];
      const paths = [...drawn.querySelectorAll('.sc-n path')].filter((path) => getComputedStyle(path).display !== 'none');
      const down = plan.tops[facts.hands[0]];
      const point = (hand, x, y) => new DOMPoint((x + lead) * UNITS, ((plan.tops[hand] - down) / plan.space + y) * UNITS);
      const ink = (hand, x, y) => {
        const path = paths.find((one) => one.isPointInFill(point(hand, x, y)));
        return path ? path.closest('.sc-n').getAttribute('class').replace('sc-n', '').trim() || 'black' : null;
      };
      // In spaces: what lies between the points a line or an outline goes through.
      const rimOf = (item) => {
        const pairs = item.kind === 'shape' ? item.d.match(/-?[\d.]+ -?[\d.]+/g).map((pair) => pair.split(' ').map(Number))
          : [[item.x1, item.y1], [item.x2, item.y2]];
        const [xs, ys] = [0, 1].map((k) => pairs.map((pair) => pair[k]));
        return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      };
      const items = facts.hands.flatMap((hand) => staves[hand].items.map((item) => {
        const isGlyph = item.kind === 'glyph';
        const [l, t, r, b] = isGlyph ? GLYPHS[item.name].box.map((v) => (v * item.size) / UNITS) : rimOf(item);
        const [x, y] = isGlyph ? [item.x, item.y] : [0, 0];
        const px = (v) => at.l + planned.x + (lead + x + v) * plan.space;
        const py = (v) => at.t + plan.tops[hand] + (y + v) * plan.space;
        return { ...item, hand, box: { l: px(l), t: py(t), r: px(r), b: py(b) } };
      }));
      const places = (item) => {
        const isLine = item.kind === 'line'; // upright or level
        const half = isLine && (item.x1 === item.x2 ? [item.w / 2, 0] : [0, item.w / 2]);
        const [l, t, r, b] = isLine ? [item.x1 - half[0], item.y1 - half[1], item.x2 + half[0], item.y2 + half[1]] : GLYPHS[item.name].box;
        const shape = isLine ? null : new Path2D(GLYPHS[item.name].d);
        const [k, dx, dy] = isLine ? [1, 0, 0] : [item.size / UNITS, item.x, item.y];
        return Array.from({ length: 81 }, (_, i) => [((i % 9) + 0.5) / 9, (Math.floor(i / 9) + 0.5) / 9]).flatMap(([across, below]) => {
          const [x, y] = [l + across * (r - l), t + below * (b - t)];
          if (shape && ![[-2, -2], [2, -2], [-2, 2], [2, 2]].every(([i, j]) => brush.isPointInPath(shape, x + i, y + j))) return [];
          const place = { x: dx + k * x, y: dy + k * y };
          return [{ ...place, at: point(item.hand, place.x, place.y).matrixTransform(drawn.getScreenCTM()) }];
        });
      };
      const look = (item) => {
        if (item.kind === 'line') return ink(item.hand, (item.x1 + item.x2) / 2, (item.y1 + item.y2) / 2);
        for (const { x, y } of places(item)) {
          const found = ink(item.hand, x, y);
          if (found) return found;
        }
        return null;
      };
      return { unit, items, columns, ink, look, places, space: plan.space, el };
    },
  };
}

async function openSheet(room, options = {}) {
  const opened = await openPage('', { size: [Math.max(400, room.w), Math.max(400, room.h)], ...options });
  if (options.theme) await opened.page.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, options.theme);
  await opened.page.evaluate(installSheet, room);
  return opened;
}

// RUNS IN THE PAGE. Shows every fixture in the real view and holds what is seen against what the Model says.
async function inspectFixtures({ themes }) {
  const { fixtures: made } = await import('/tests/fixtures/models-score.js');
  const lay = await import('/score-layout.js');
  const fx = window.fixture;
  const root = document.querySelector('.part-score');
  const problems = [];
  const seen = { states: 0, blocks: 0, outlined: 0, heard: 0, crosses: 0, marks: 0, numbers: 0, chords: 0, cuts: 0, ends: 0, least: {} };
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  const colour = (text) => (/rgba?\(([^)]+)\)/.exec(text) || ['', '0,0,0'])[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(Number);
  const light = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

  let page = null; // what is to be in sight, by the arithmetic: kept from one Model to the next, as the part keeps it,
  let rules = null; // unless another song, another stretch or another place for the sheet has come between
  const lead = (model) => {
    fx.show(model);
    const layout = fx.view.layout().score;
    const facts = lay.scoreFacts(model.chart);
    const { settings: { mode, loop }, practice: { range, step } } = model;
    const fitted = lay.sheetFor(facts, layout, 1 / devicePixelRatio);
    const grid = loop ? lay.loopSheet(facts, fitted, lay.endsOf({ barOf: facts.barOf, range })) : fitted;
    const row = grid.unit === 'row';
    const same = rules && JSON.stringify(rules.layout) === JSON.stringify(layout) && rules.facts === facts && rules.loop === loop
      && rules.range.from === range.from && rules.range.to === range.to;
    rules = {
      bars: facts.bars, barOf: facts.barOf, cols: row ? grid.cols : 1, units: row ? grid.rows : grid.cols, pickup: grid.pickup,
      range, loop, leads: mode === 'along', grid, facts, layout,
    };
    page = lay.turnPage(same ? page : null, step, rules);
  };

  for (const [name, fixture] of Object.entries(made(fx.tools))) {
    for (const theme of themes) {
      const where = `${name} (${theme})`;
      const bad = (what) => problems.push(`${where}: ${what}`);
      const way = [...(fixture.before || []), fixture.model].map((model) => ({ ...model, theme, settings: { ...model.settings, theme } }));
      way.forEach(lead);
      if (fixture.songTime !== undefined) fx.view.frame({ songTime: fixture.songTime });
      const { model } = fixture;
      const { chart, practice, settings } = model;
      const { facts, grid } = rules;
      const { measures } = facts.notation;
      const stage = root.parentElement.getBoundingClientRect();
      const box = (el) => {
        const r = el.getBoundingClientRect();
        return { l: r.left - stage.left, t: r.top - stage.top, r: r.right - stage.left, b: r.bottom - stage.top, w: r.width, h: r.height };
      };
      const styleOf = (el) => getComputedStyle(el);
      seen.states += 1;

      // Where it is, and what it is to others: a picture.
      const { x, y, w, h } = rules.layout;
      const own = box(root);
      if ([own.l - x, own.t - y, own.w - w, own.h - h].some((off) => Math.abs(off) > 0.6)) bad('it is not at layout.score');
      if (styleOf(root).overflow !== 'hidden') bad('it does not clip what leaves it');
      const [picture] = root.children;
      if (root.childElementCount !== 1 || picture.getAttribute('aria-hidden') !== 'true') bad('it holds more than one hidden .sc');
      if (root.querySelector('a, button, input, [tabindex]')) bad('something takes the focus');
      if (!document.querySelector('.part-strip').hidden) bad('the strip is shown as well');
      const { run, state } = root.dataset;
      if (run !== (settings.mode === 'follow' ? 'step' : 'clock') || state !== practice.state) bad(`data-run ${run}, data-state ${state}`);
      if (root.hasAttribute('data-seek') !== ['paused', 'ready', 'finished'].includes(state)) bad(`data-seek while ${state}`);
      if (root.hasAttribute('data-ear') !== (model.input.source === 'mic')) bad('data-ear');

      // The bars that are in sight, each with its number; the present one filled.
      const cells = [...root.querySelectorAll('.sc-unit:not(.sc-head)')];
      const front = (cell) => [...cell.children].filter((el) => el.classList.contains('on')).pop();
      const numbersOf = (line) => (line ? [...line.querySelectorAll('.sc-no')] : []);
      const wanted = page.lines.map((line) => (
        line ? measures.slice(line.from, line.to + 1).filter((one) => one.start === 0).map((one) => String(one.number)) : []
      ));
      const told = () => cells.map((cell) => numbersOf(front(cell)).map((el) => el.textContent));
      for (let i = 0; i < 200 && JSON.stringify(told()) !== JSON.stringify(wanted); i++) await frame();
      if (JSON.stringify(told()) !== JSON.stringify(wanted)) {
        bad(`bars ${JSON.stringify(told())} are in sight and not ${JSON.stringify(wanted)}`);
        continue;
      }
      const fronts = cells.map(front);
      const over = practice.step >= chart.steps.length;
      const bar = over ? facts.barOf[practice.range.to] : facts.barOf[practice.step];
      const filled = fronts.flatMap((line) => [...line.querySelectorAll('.sc-no.on')]).map((el) => el.dataset.bar);
      if (filled.join() !== (measures[bar].start ? '' : String(bar))) bad(`the number of bar index ${filled} is filled and not of ${bar}`);

      // What is due: the keys of the step on the block of each hand that strikes, whole, and in the look of the moment.
      const held = ['paused', 'ready', 'countin'].includes(practice.state);
      const { kind, have, wrong } = practice.verdict;
      const blocks = {};
      for (const hand of facts.hands) {
        const el = root.querySelector(`.sc-due.hand-${hand}`);
        const struck = over ? [] : chart.steps[practice.step].notes.filter((note) => note.hand === hand);
        const keys = [...new Set(struck.map((note) => note.midi))];
        const shown = el.hidden ? [] : [...el.querySelectorAll('.sc-key')];
        const byKey = (a, b) => a - b;
        if (shown.map((key) => Number(key.dataset.midi)).sort(byKey).join() !== keys.sort(byKey).join()) {
          bad(`the block of ${hand} has ${shown.map((key) => key.dataset.midi)} and not ${keys}`);
          continue;
        }
        if (!keys.length) continue;
        blocks[hand] = el;
        seen.blocks += 1;
        const b = box(el);
        if (b.l < own.l || b.r > own.r + 0.5 || b.t < own.t || b.b > own.b + 0.5) bad(`the block of ${hand} is cut off`);
        for (const key of shown) {
          const k = box(key);
          // A flag may hang out of it, a head and its sign may not: the block ends at the edge of the heads at the least.
          if (k.l < b.l - 0.6 || k.t < b.t - 60 || k.t > b.b || k.b < b.t) bad(`key ${key.dataset.midi} is not on its block`);
        }
        const heard = shown.filter((key) => key.classList.contains('heard')).map((key) => Number(key.dataset.midi)).sort(byKey);
        const expected = held ? [] : keys.filter((midi) => have.includes(midi));
        if (heard.join() !== expected.join()) bad(`${heard} step back in ${hand}, heard were ${expected}`);
        const all = expected.length === keys.length;
        if (el.classList.contains('line') !== (held || all)) bad(`the block of ${hand} is ${el.className}`);
        if (el.classList.contains('unsure') !== (kind === 'unsure' && !all)) bad(`the block of ${hand} is ${el.className}`);
        if (held || all) seen.outlined += 1;
        seen.heard += heard.length;

        // What reads on it, and what tells it from the sheet: its colour, or the line round it.
        const css = styleOf(el);
        const fill = colour(css.backgroundColor);
        const sheet = colour(styleOf(root).backgroundColor);
        const least = (what, value, limit) => {
          seen.least[what] = Math.min(seen.least[what] ?? Infinity, Math.round(value * 100) / 100);
          if (value < limit) bad(`${what}: ${value.toFixed(2)} to 1`);
        };
        least(`notes on the block of ${hand}`, ratio(colour(css.fill), fill), 4.5);
        const line = colour(css.boxShadow);
        const edge = Math.max(ratio(fill, sheet), Math.min(ratio(line, sheet), ratio(line, fill)));
        if (!(held || all)) least(`the block of ${hand} on the sheet`, edge, 3);
        least('notes to come', ratio(colour(styleOf(root.querySelector('.sc-ink')).fill), sheet), 10);
        const played = root.querySelector('.sc-line.on .sc-n.done');
        if (played) least('notes that have been played (faint by design)', ratio(colour(styleOf(played).fill), sheet), 2.3);
        if (parseFloat(css.borderTopLeftRadius) > 0 !== (hand === 'R')) bad(`the corners of ${hand}`);
      }

      // The line that marks the place goes through the column of the step where play goes by steps, and there is one of them.
      const lines = [...root.querySelectorAll('.sc-now')].map(box).filter((b) => b.t > -900 && b.b > 0);
      if (!over && lines.length !== 1) bad(`${lines.length} lines mark the place`);
      if (!over && settings.mode === 'follow') {
        for (const [hand, el] of Object.entries(blocks)) {
          const [b, x] = [box(el), (lines[0].l + lines[0].r) / 2];
          if (x < b.l || x > b.r) bad(`the line at ${x} does not go through the block of ${hand}`);
        }
      }

      // Wrong keys: one cross each, before the block and clear of it.
      const crosses = [...root.querySelectorAll('.sc-no-key')];
      if (crosses.length !== (kind === 'wrong' ? wrong.length : 0)) bad(`${crosses.length} crosses for ${kind} ${wrong}`);
      seen.crosses += crosses.length;
      for (const p of [...root.querySelectorAll('.sc-strays path')].map(box)) {
        const on = Object.values(blocks).map(box).some((b) => p.r > b.l && p.b > b.t && p.t < b.b);
        if (on) bad('a wrong key lies on the block');
        if (p.l < own.l) bad('a wrong key is cut off');
      }

      // The ends of steps: one mark over each that has something to say.
      let ends = 0;
      page.lines.forEach((line, i) => {
        if (!line || page.when[i] === 'later') return;
        const from = Math.max(practice.range.from, facts.bars[line.from].firstStep);
        const to = Math.min(practice.range.to, facts.bars[line.to].lastStep, practice.step - 1);
        ends += practice.results.slice(from, to + 1).filter(({ status, wrong: n }) => n || !['hit', 'pending'].includes(status)).length;
      });
      const marks = fronts.flatMap((line) => [...line.querySelectorAll('.sc-m')]);
      if (marks.length !== ends) bad(`${marks.length} marks for ${ends} steps`);
      seen.marks += marks.length;
      for (const line of fronts) {
        const wrongs = [...line.querySelectorAll('.sc-x')].map(box).sort((a, b) => a.l - b.l);
        wrongs.forEach((b, i) => {
          if (i && b.l < wrongs[i - 1].r) bad(`the crosses of two steps run together: ${wrongs[i - 1].r} and ${b.l}`);
        });
      }

      // What is written over the bars: large enough, in the picture, and nothing on top of another.
      for (const line of fronts) {
        const labels = [...line.querySelectorAll('.sc-lab')];
        for (const label of labels) {
          const chord = label.classList.contains('sc-chord');
          const size = parseFloat(styleOf(label).fontSize);
          if (size < (chord ? 20 : 15)) bad(`"${label.textContent}" is ${size} px`);
          seen[chord ? 'chords' : 'numbers'] += 1;
        }
        // Where the marks have no band of their own they stand among them; else how a piece is played stands there.
        const beside = grid.marks ? [] : marks.filter((el) => line.contains(el));
        const above = labels.filter((el) => !grid.marks || !el.classList.contains('sc-word'));
        const boxes = [...above.map((el) => [el.textContent, box(el)]), ...beside.map((el) => ['a mark', box(el)])];
        boxes.sort((a, b) => a[1].l - b[1].l);
        boxes.forEach(([text, b], i) => {
          if (b.l < own.l - 0.5 || b.r > own.r + 1 || b.t < own.t - 0.5) bad(`"${text}" is cut off`);
          const next = boxes[i + 1];
          const labelled = next && (text !== 'a mark' || next[0] !== 'a mark'); // two marks may touch
          if (labelled && b.r > next[1].l + 0.5) bad(`"${text}" runs into "${next[0]}": ${b.r} and ${next[1].l}`);
        });
      }

      // The edge of what has been turned: before every line that does not go on from the one before it, all across the sheet, in a tone
      // that is told from it.
      const cuts = [...root.querySelectorAll('.sc-cut')];
      const shown = cuts.flatMap((el, i) => (el.hidden ? [] : [i]));
      if (shown.join() !== page.cuts.join()) bad(`the edges of what has been turned are before ${shown} and not before ${page.cuts}`);
      for (const i of shown) {
        seen.cuts += 1;
        const [c, beside] = [box(cuts[i]), box(cells[i])];
        const rows = grid.unit === 'row';
        const off = rows ? (c.t + c.b) / 2 - (beside.t - grid.gap / 2) : c.l - beside.l;
        if (Math.abs(off) > 1 || (rows ? c.w - w : c.h - h)) bad(`the edge before line ${i} is ${off} px off and ${c.w} by ${c.h} px`);
        if (Math.min(c.w, c.h) < 4) bad(`the edge before line ${i} is ${Math.min(c.w, c.h)} px wide`);
        const tone = ratio(colour(styleOf(cuts[i]).backgroundColor), colour(styleOf(root).backgroundColor));
        seen.least.edge = Math.min(seen.least.edge ?? Infinity, Math.round(tone * 100) / 100);
        if (tone < 1.9) bad(`the edge before line ${i}: ${tone.toFixed(2)} to 1`);
      }
      // The end of the song is said to the right of its last bar, clear of the line there, where that leaves room, and nowhere else.
      const words = [...root.querySelectorAll('.sc-end .lbl')].map(box);
      const closing = page.lines.findIndex((line) => line && line.to === facts.bars.length - 1);
      const behind = closing < 0 ? null : box([...fronts[closing].querySelectorAll('.sc-bar')].pop()).r;
      const free = grid.unit === 'row' ? closing >= 0 : closing >= 0 && page.lines[closing + 1] === null;
      const room = free ? box(cells[grid.unit === 'row' ? closing : closing + 1]).r - behind : 0;
      if (words.length > (room > 0 ? 1 : 0)) bad(`${words.length} times The end, with ${room} px behind the last bar`);
      if (!words.length && room > 10 * grid.space) bad(`the end is not said, although it has ${room} px`);
      if (words.some(({ l, r }) => l < behind + 0.8 * grid.space || r > own.r)) bad(`The end has no room: ${JSON.stringify(words)}`);
      seen.ends += words.length;
      if (Object.values(blocks).length === 0 && !over) bad('nothing is due');
    }
  }
  return { problems, seen, errors: fx.errors };
}

test('every fixture in the real view, at the sizes people use and in both themes', async (t) => {
  const counted = {};
  for (const size of SIZES) {
    const { context, page, problems } = await openPage('?fixture=score:first-step', { size: sizeOf(size) });
    try {
      const { problems: found, seen, errors } = await page.evaluate(inspectFixtures, { themes: ['light', 'dark'] });
      assert.deepEqual(found, [], size);
      assert.deepEqual([...errors, ...problems].filter(isOurs), [], size);
      assert.equal(seen.states, 2 * SCORE_FIXTURE_NAMES.length);
      for (const [key, value] of Object.entries(seen)) if (key !== 'least') counted[key] = (counted[key] || 0) + value;
      for (const [key, value] of Object.entries(seen.least)) counted[key] = Math.min(counted[key] ?? Infinity, value);
    } finally {
      await context.close();
    }
  }
  for (const key of ['blocks', 'outlined', 'heard', 'crosses', 'marks', 'numbers', 'chords', 'cuts', 'ends']) {
    assert.ok(counted[key] > 10, `${key}: ${counted[key]}`);
  }
  t.diagnostic(JSON.stringify(counted));
});

// ------------------------------------------------------------------------------------------- the turning

// RUNS IN THE PAGE. Goes through steps as play does. At every one the lines that are to stay must be the very same elements in
// the very same place with the very same ink, and what is new must be what was drawn ahead.
async function walk({ hands, piece, steps, settings = {}, range, wait = true }) {
  const { show, cells, front, idle, ahead, settled, boxOf, lay } = window.sheet;
  const out = { problems: [], turned: 0, ready: 0, steps: 0, soft: 0 };
  const inkOf = (line) => (line ? [...line.querySelectorAll('.sc-ink path')].map((path) => path.getAttribute('d')).join() : '');
  const placed = (line) => (line ? JSON.stringify(boxOf(line)) : '');
  let last = null;
  for (const step of steps) {
    if (out.problems.length > 3) break;
    show({ hands, piece, settings, practice: { step, ...(range ? { range } : {}) } });
    const { page, rules } = window.sheet;
    const lines = page.lines.map((line) => (line ? `${line.from}..${line.to}` : 'end')).join(' ');
    const bad = (what) => out.problems.push(`step ${step} (${lines}): ${what}`);
    if (!front(cells()[page.at])) bad('the line play is in is not there');
    // Only one line is ever drawn ahead: where several come at once the others may follow a little later.
    if (page.lines.filter((line, i) => line && (!last || line !== last.page.lines[i])).length > 1) await idle();
    const fronts = cells().map(front);
    const now = { page, fronts, inks: fronts.map(inkOf), places: fronts.map(placed), ahead: null };
    out.steps += 1;
    if (last) {
      page.lines.forEach((line, i) => {
        if (line === last.page.lines[i]) {
          if (fronts[i] !== last.fronts[i]) bad(`line ${i} was drawn anew`);
          if (now.inks[i] !== last.inks[i]) bad(`the ink of line ${i} has changed`);
          if (now.places[i] !== last.places[i]) bad(`line ${i} has moved from ${last.places[i]} to ${now.places[i]}`);
        } else if (line) {
          out.turned += 1;
          if (fronts[i] === last.ahead) out.ready += 1;
          if (fronts[i] && fronts[i].classList.contains('up')) out.soft += 1;
          if (now.places[i] !== last.places[i]) bad(`the new line ${i} does not stand where the old one stood`);
        }
      });
    }
    // Grey is what is over, ink what is still to come: nothing that comes later is touched.
    page.when.forEach((when, i) => {
      const looks = new Set(fronts[i] ? [...fronts[i].querySelectorAll('.sc-n')].map((el) => el.getAttribute('class')) : []);
      if (when === 'later' && looks.has('sc-n done')) bad(`line ${i} is still to come and has grey notes`);
      if (when === 'past' && page.lines[i] && looks.has('sc-n')) bad(`line ${i} has been played and has black notes`);
    });
    if (wait) {
      if ((await idle()) < 0) bad(`after 200 frames ${settled() ? 'the next line is not ready' : 'a line is missing'}`);
      now.ahead = ahead();
      if (now.ahead && getComputedStyle(now.ahead).opacity !== '0') bad('the line that lies ready is seen');
      if (now.ahead && getComputedStyle(now.ahead).pointerEvents !== 'none') bad('the line that lies ready can be tapped');
      const next = lay.nextTurn(page, rules);
      if (Boolean(next) !== Boolean(now.ahead)) bad(`ready: ${Boolean(now.ahead)}, to be turned: ${JSON.stringify(next)}`);
      if (cells().map(front).some((line, i) => line !== fronts[i])) bad('a line came late');
    }
    last = now;
  }
  return out;
}

const stepsOf = (tools, hands, from, to) => {
  const { steps } = tools.chart(hands);
  return steps.flatMap((step, i) => (step.bar >= from && step.bar <= to ? [i] : []));
};

test('the turn: a line comes up in the place of one that has been played, and nothing else on the sheet moves or changes', async (t) => {
  const tools = song();
  // The song from one bar to another, or a piece from one step to another.
  for (const [name, room, { hands = 'both', piece }, from, to] of [
    ['one row of two bars', BESIDE, {}, 8, 14], ['two rows of one bar', UNDER, {}, 8, 14], ['two rows of three', LAPTOP, {}, 6, 16],
    // Its bars ask for so little that a narrower sheet has two of them side by side.
    ['the left hand alone, bars with one chord or none', { ...LEFT, w: 400 }, { hands: 'left', piece: 'holding' }, 0, 30],
    ['on a sheet of one bar', { w: 340, h: 260, like: 10 }, {}, 8, 12],
    // From the third bar on: a metre, which the first one has, is not over with its bar.
    ['notes that are held', UNDER, { piece: 'held' }, 8, 47], ['the line of an 8va over the staff', BESIDE, { piece: 'high' }, 8, 60],
  ]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const steps = piece ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : stepsOf(tools, hands, from, to);
      const seen = await page.evaluate(walk, { hands, piece, steps });
      assert.deepEqual(seen.problems, [], name);
      assert.deepEqual(problems, [], name);
      assert.ok(seen.turned > 2, `${name}: ${seen.turned} turns`);
      assert.equal(seen.ready, seen.turned, `${name}: ${seen.turned} lines were turned, and so many had been drawn before`);
      t.diagnostic(`${name}: ${seen.steps} steps, ${seen.turned} lines turned, ${seen.ready} of them ready`);
    } finally {
      await context.close();
    }
  }
});

test('a turned line comes up in 150 ms by its opacity alone, and at once where less motion is asked for', async () => {
  for (const motion of ['no-preference', 'reduce']) {
    const { context, page } = await openSheet(UNDER, { motion });
    try {
      const seen = await page.evaluate(async () => {
        const { show, tools, cells, front, idle, until, boxOf } = window.sheet;
        const { steps } = tools.chart('both');
        const first = steps.findIndex((step) => step.bar === 11);
        show({ practice: { step: first - 1 } });
        show({ practice: { step: first } });
        await idle();
        const old = front(cells()[0]);
        show({ practice: { step: first + 1 } });
        const line = front(cells()[0]);
        const style = getComputedStyle(line);
        const at = JSON.stringify(boxOf(line));
        const { transitionProperty: property, transitionDuration: lasts, opacity } = style;
        const started = { property, seconds: parseFloat(lasts), opacity: Number(opacity) };
        const under = old.isConnected && old !== line && JSON.stringify(boxOf(old)) === at;
        const other = getComputedStyle(front(cells()[1])).transitionDuration;
        const done = await until(() => getComputedStyle(line).opacity === '1');
        const gone = await until(() => !old.isConnected);
        const still = JSON.stringify(boxOf(line)) === at;
        // And a line that had not been drawn yet when its turn came.
        const later = steps.findIndex((step) => step.bar === 14);
        show({ practice: { step: later - 1 } });
        show({ practice: { step: later + 1 } });
        await idle();
        const single = await until(() => cells().every((cell) => cell.querySelectorAll('.sc-line.on').length === 1));
        return { ...started, under, other, done, gone, still, single };
      });
      const soft = motion !== 'reduce';
      assert.deepEqual([seen.under, seen.still, parseFloat(seen.other)], [soft, true, 0], 'the old one lies under it, and nothing moves');
      assert.ok(seen.done >= 0 && seen.gone >= 0, 'and once the new one is there it is gone, with all that hung over its edge');
      assert.ok(seen.single >= 0, 'none is left under one that came late either');
      if (!soft) assert.deepEqual([seen.seconds, seen.opacity], [0, 1]);
      else assert.deepEqual([seen.property, seen.seconds, seen.opacity], ['opacity', 0.15, 0]);
    } finally {
      await context.close();
    }
  }
});

test('Back within what is in sight moves the mark and nothing else; a seek and another stretch lay the page out anew', async () => {
  const tools = song();
  const bar = (number) => stepsOf(tools, 'both', number, number)[0];
  const { context, page, problems } = await openSheet(UNDER);
  try {
    // Up to the third step of bar 12, back to its first one, to the last one of bar 11, which is in sight no more, and on.
    const there = [bar(11), bar(11) + 1, bar(12), bar(12) + 1, bar(12) + 2];
    const seen = await page.evaluate(walk, { hands: 'both', steps: [...there, bar(12) + 1, bar(12), bar(12) + 1, bar(12) + 2] });
    assert.deepEqual(seen.problems, []);
    const numbers = (step, more = {}) => page.evaluate(async ({ to, how: { from, ...settings } }) => {
      const { show, idle, cells, front, tools: known, numbers: numbersOf } = window.sheet;
      const range = { from: from ?? 0, to: known.chart('both').steps.length - 1 };
      show({ settings, practice: { step: to, range } });
      await idle();
      return cells().map((cell) => numbersOf(front(cell)).join());
    }, { to: step, how: more });
    assert.deepEqual(await numbers(bar(12) - 1), ['11', '12'], 'back over the edge of the page');
    assert.deepEqual(await numbers(bar(40)), ['40', '41']);
    assert.deepEqual(await numbers(bar(41)), ['40', '41'], 'the bar is in sight');
    assert.deepEqual(await numbers(bar(41), { from: bar(41) }), ['41', '42'], 'a stretch that is begun with it has the page to itself');
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }

  // Near the end of the song, where some places have nothing before and after: what stood in the others does not stay there.
  const wide = await openSheet({ w: 1300, h: 240, like: 12.5 });
  try {
    const [before, after] = await wide.page.evaluate(async ([from, to]) => {
      const { show, idle, cells, front, numbers } = window.sheet;
      const inSight = () => cells().map((cell) => numbers(front(cell)).join());
      show({ practice: { step: from } });
      await idle();
      const old = inSight();
      show({ practice: { step: to } });
      return [old, inSight()];
    }, [bar(73), bar(72)]);
    assert.deepEqual([before.slice(0, 3), after[0]], [['73', '74', ''], '72'], `${before} | ${after}`);
    after.forEach((numbers, i) => assert.ok(['', String(72 + i)].includes(numbers), `${before} | ${after}`));
    assert.deepEqual(wide.problems, []);
  } finally {
    await wide.context.close();
  }
});

test('a pickup with a line to itself: the metre stands beside the key, the notes at the right end', async () => {
  const three = {
    key: [-3, false], metres: [[1, 4], [3, 2]],
    R: `G4:24 ${'C5:12 D5:12 Eb5:12 D5:12 C5:12 Bb4:12 '.repeat(12)}`, L: `r:24 ${'C3:72 G3:72 '.repeat(6)}`,
  };
  for (const [name, room, notes] of [['the song', { w: 360, h: 455, like: 10 }, null], ['three halves, bar by bar', LEFT, three]]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const seen = await page.evaluate(async (written) => {
        const { show, idle, own, boxOf, cells, front, root } = window.sheet;
        show({ ...(written ? { chart: own.chartOf(written) } : {}), practice: { step: 0 } });
        await idle();
        const line = front(cells()[0]);
        const of = (role) => window.sheet.written(0).items.filter((item) => item.role === role).map(({ box }) => box);
        return {
          bars: line.querySelectorAll('.sc-bar').length, space: window.sheet.rules.grid.space, end: boxOf(line).r,
          key: boxOf(root.querySelector('.sc-clef')).r, metre: Math.min(...of('metre').map(({ l }) => l)),
          first: Math.min(...of('head').map(({ l }) => l)), last: Math.max(...of('head').map(({ r }) => r)),
        };
      }, notes);
      const { bars, space, end, key, metre, first, last } = seen;
      const where = `${name}: ${JSON.stringify(seen)}`;
      assert.equal(bars, 1, where);
      assert.ok(metre - key > 0.3 * space && metre - key < 2 * space, where);
      assert.ok(first > metre + 6 * space && end - last < 7 * space, where);
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
    }
  }
});

test('the end of the song: what has been played stays, and the words stand to the right of the last bar where they have room', async () => {
  const tools = song();
  const bar = (number) => stepsOf(tools, 'both', number, number);
  for (const [room, first] of [[{ w: 1300, h: 240, like: 12.5 }, 69], [BESIDE, 72], [UNDER, 72]]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const steps = [...bar(first - 1), ...bar(first), ...stepsOf(tools, 'both', first + 1, 74)];
      const seen = await page.evaluate(walk, { hands: 'both', steps });
      assert.deepEqual([seen.problems, problems], [[], []], `${room.w}x${room.h}`);
      const sight = () => page.evaluate(() => {
        const { cells, front, numbers, root, boxOf } = window.sheet;
        const words = [...root.querySelectorAll('.sc-end .lbl')].map(boxOf);
        const bars = [...root.querySelectorAll('.sc-line.on .sc-bar')].map(boxOf);
        const grey = cells().map((cell) => [...cell.querySelectorAll('.sc-line.on .sc-n')].every((el) => el.classList.contains('done')));
        return { numbers: cells().map((cell) => numbers(front(cell)).join()), grey, words, right: Math.max(...bars.map(({ r }) => r)) };
      });
      const played = await sight();
      const at = `${room.w}x${room.h}: ${JSON.stringify(played)}`;
      const { length } = played.numbers;
      assert.deepEqual([...played.numbers].sort(), Array.from({ length }, (_, i) => String(75 - length + i)), at);
      assert.deepEqual([played.words, played.grey.filter(Boolean).length], [[], length - 1], at);
      // Laid out so near the end the page has room behind the last bar, if bars stand side by side.
      await page.evaluate((step) => {
        window.sheet.show({ practice: { step } });
        return window.sheet.idle();
      }, bar(74)[0] - bar(73).length - bar(72).length - bar(71).length - 20);
      await page.evaluate((step) => {
        window.sheet.show({ practice: { step } });
        return window.sheet.idle();
      }, bar(74)[0]);
      const begun = await sight();
      assert.deepEqual(begun.numbers, ['74', ...Array(length - 1).fill('')]);
      if (room === UNDER) assert.deepEqual(begun.words, [], 'never under the last bar');
      else {
        const [{ l, r }] = begun.words;
        assert.ok(begun.words.length === 1 && l > begun.right + 8 && r < room.w, `${JSON.stringify(begun.words)} behind ${begun.right}`);
      }
    } finally {
      await context.close();
    }
  }

  // Rows that the song does not fill, with all there can be of room behind its last bar.
  const { context, page, problems } = await openSheet({ w: 1000, h: 480, like: 12.5 });
  try {
    const seen = await page.evaluate(async () => {
      const { show, own, lay, root, boxOf, until } = window.sheet;
      const chart = own.chartOf({
        key: [0, false],
        R: 'C5:24 D5:24 E5:24 F5:24 G5:24 F5:24 E5:24 D5:24 E5:24 G5:24 F5:24 D5:24 C5:96',
        L: 'C3+G3:96 G2+G3:96 C3+G3:48 G2+G3:48 C3+G3:96',
      });
      const out = [];
      for (let w = 480; w <= 1000; w += 20) {
        const other = lay.scoreFor(w, 480, lay.scoreFacts(chart), { like: 12.5 });
        show({ chart, other, practice: { step: 0 } });
        const lastRow = () => [...root.querySelectorAll('.sc-line.on')].find((el) => el.querySelector('.sc-no[data-bar="3"]'));
        await until(lastRow); // on a machine with much to do it comes later
        const line = lastRow();
        const words = [...root.querySelectorAll('.sc-end')];
        const right = boxOf([...line.querySelectorAll('.sc-bar')].pop()).r;
        const [text] = words.map((el) => el.firstElementChild);
        const [left, end] = text ? [boxOf(text).l - right, w - boxOf(text).r] : [0, 0];
        const size = text ? parseFloat(getComputedStyle(text).fontSize) : 0;
        out.push({ w, room: w - other.pad - right, count: words.length, left, end, size, least: other.number, space: other.space });
      }
      return out;
    });
    assert.deepEqual(problems, []);
    for (const { w, room, count, left, end, size, least, space } of seen) {
      const at = `${w} px wide, ${room} px behind the last bar`;
      assert.ok(count < 2, at);
      const stands = `${at}: ${left} px before the words, ${end} behind, ${size} px`;
      if (count) assert.ok(left >= 0.8 * space && end >= 0.8 * space && size >= least, stands);
      else assert.ok(room < 10 * space, `${at}: the end is not said`);
    }
    const sizes = new Set(seen.map(({ size }) => size));
    assert.ok(sizes.has(0) && sizes.size > 2, `without the words, with small ones and with large ones: ${[...sizes]}`);
  } finally {
    await context.close();
  }
});

test('a loop stands still between its repeat signs as long as it has room, and the block stays off their dots', async () => {
  for (const room of [BESIDE, UNDER]) {
    for (const scale of [1, 2, 3]) {
      const { context, page, problems } = await openSheet(room, { scale });
      try {
        const tools = song();
        const [from, to] = [stepsOf(tools, 'both', 12, 12)[0], stepsOf(tools, 'both', 13, 13).pop()];
        const steps = Array.from({ length: to - from + 1 }, (_, i) => from + i);
        const twice = { hands: 'both', steps: [...steps, ...steps], settings: { loop: true }, range: { from, to } };
        const seen = await page.evaluate(walk, twice);
        assert.deepEqual([seen.problems, seen.turned], [[], 0], `${room.w}x${room.h} at ${scale}`);
        const signs = (range) => page.evaluate(async (stretch) => {
          const { show, cells, front, root, boxOf, idle } = window.sheet;
          const spots = [];
          let into = 0;
          for (const step of [stretch.to, stretch.from]) {
            show({ settings: { loop: true }, practice: { step, range: stretch } });
            await idle(); // on a machine with much to do the other lines come later
            const line = front(cells()[window.sheet.page.at]);
            const left = boxOf(line.querySelector('.sc-ink')).l;
            // The dots are the round things among the bar lines.
            const dots = [...line.querySelector('.sc-lines').getAttribute('d').matchAll(/M(-?[\d.]+) -?[\d.]+a([\d.]+)/g)]
              .map(([, x, r]) => ({ l: left + Number(x), r: left + Number(x) + 2 * Number(r) }));
            for (const el of root.querySelectorAll('.sc-due:not([hidden])')) {
              const b = boxOf(el);
              spots.push(...dots.map((dot) => (dot.r <= b.l ? b.l - dot.r : dot.l - b.r)));
            }
            const bar = boxOf(line.querySelector(`.sc-bar[data-step="${stretch.from}"]`) ?? line);
            into = (Math.min(...dots.map((dot) => dot.l)) - bar.l) / window.sheet.rules.grid.space;
          }
          return { count: spots.length, least: Math.min(...spots), into }; // `into`: how far in its bar the first sign has its dots
        }, range);
        const [free, start] = [await signs({ from, to }), await signs({ from: 0, to: stepsOf(tools, 'both', 1, 1).pop() })];
        for (const { count, least } of [free, start]) {
          assert.ok(count >= 8 && least >= 1.9, `${room.w}x${room.h} at ${scale}: ${count} dots, the nearest at ${least} px`);
        }
        assert.ok(free.into > 1 && free.into < 2, `${free.into}`);
        assert.ok(start.into > 3.5, `before the first bar the metre comes first, and then the sign: ${start.into}`);
        assert.deepEqual(problems, []);
      } finally {
        await context.close();
      }
    }
  }
});

test('a loop that has no room goes on page after page, and begins again behind its end', async () => {
  const tools = song();
  const [from, to] = [stepsOf(tools, 'both', 10, 10)[0], stepsOf(tools, 'both', 12, 12).pop()];
  const steps = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const { context, page, problems } = await openSheet(UNDER);
  try {
    const twice = { hands: 'both', steps: [...steps, ...steps], settings: { loop: true }, range: { from, to } };
    const seen = await page.evaluate(walk, twice);
    assert.deepEqual([seen.problems, problems], [[], []]);
    assert.ok(seen.turned >= 5, `${seen.turned} turns in two rounds of three bars`);
  } finally {
    await context.close();
  }
});

// ------------------------------------------------------------------------------------------- the line that runs

// RUNS IN THE PAGE. Plays a stretch by the clock, sixty frames to the second: a step is struck a little after its time, and then
// the next one is due. Every frame may change one thing: where the line stands.
async function runByClock({ hands, piece, mode, from, to, range, loop = false, rounds = 1, late = 0.02 }) {
  const { show, score, root, chartOf, boxOf, lay } = window.sheet;
  const chart = chartOf(piece, hands);
  const { steps } = chart;
  const settings = { mode, loop };
  const stretch = range || { from: 0, to: steps.length - 1 };
  const facts = lay.scoreFacts(chart);
  // Where the line stands at every step when play goes by steps, on the page as it is then: the column of the step.
  const mark = () => {
    const el = [...root.querySelectorAll('.sc-now')].find((one) => boxOf(one).t > -900);
    return el ? { x: boxOf(el).x, unit: [...root.querySelectorAll('.sc-unit')].indexOf(el.closest('.sc-unit')) } : null;
  };
  const changes = [];
  const observer = new MutationObserver((list) => changes.push(...list));
  const out = { frames: 0, jumps: [], back: [], others: [], sides: [] }; // `sides`: px from the end of a bar and into the next one
  const lap = loop ? (() => {
    const { measures } = facts.notation;
    const bars = [stretch.from, stretch.to].map((step) => measures.find((one) => one.number === steps[step].bar));
    const ticks = (measure, at) => chart.tickToTime(measure.tick + (at * chart.song.ppq) / 24);
    return ticks(bars[1], bars[1].length) - ticks(bars[0], 0);
  })() : 0;
  let step = from;
  let time = steps[from].time - 0.15;
  let round = 0;
  let last = null;
  // What is turned next is drawn meanwhile.
  const model = () => {
    show({ hands, piece, settings, practice: { step, range: stretch }, songTime: time });
    return window.sheet.idle();
  };
  await model();
  while (round < rounds) {
    time += 1 / 60;
    // Listen: the step is the one that sounds. Play-along: the next one is due as soon as one has been struck.
    const next = step + 1;
    const moves = mode === 'listen' ? next <= stretch.to && time >= steps[next].time : time >= steps[step].time + late;
    if (moves) {
      if (step >= to || next > stretch.to) {
        round += 1;
        if (round >= rounds && !loop) break;
        step = stretch.from;
        time -= lap;
      } else step = next;
      await model();
    }
    observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    score.frame({ songTime: time });
    changes.push(...observer.takeRecords());
    observer.disconnect();
    for (const { type, attributeName, target } of changes.splice(0)) {
      const line = type === 'attributes' && attributeName === 'style' && target.classList.contains('sc-now');
      if (!line) out.others.push(`${type} ${attributeName} of ${target.className}`);
    }
    out.frames += 1;
    const now = mark();
    if (!now) {
      out.jumps.push(`${time.toFixed(2)}: no line`);
      continue;
    }
    const turnsBack = loop && last && last.unit === now.unit && now.x < last.x - 200; // from one repeat sign of a row to the other
    if (last && last.unit === now.unit && !turnsBack) {
      if (now.x < last.x - 0.1) out.back.push(`${time.toFixed(2)}, step ${step}: ${last.x} to ${now.x}`);
      if (now.x > last.x + 12) out.jumps.push(`${time.toFixed(2)}, step ${step}: ${last.x} to ${now.x}`);
    } else if (last) {
      const cellOf = (unit) => boxOf(root.querySelectorAll('.sc-unit')[unit]);
      out.sides.push([Math.round(cellOf(last.unit).r - last.x), Math.round(now.x - cellOf(now.unit).l)]);
    }
    last = now;
  }
  return out;
}

test('by the clock the line runs evenly through every bar and over the bar line into the next, and nothing else changes', async (t) => {
  const tools = song();
  const inBars = (first, end) => {
    const steps = stepsOf(tools, 'both', first, end);
    return { hands: 'both', from: steps[0], to: steps.at(-1) };
  };
  for (const [name, room, mode, stretch] of [
    ['play along, one row of two bars', BESIDE, 'along', inBars(7, 13)], ['play along, two rows of one', UNDER, 'along', inBars(7, 12)],
    ['listen, one row of two bars', BESIDE, 'listen', inBars(7, 13)],
    ['play along, the left hand over held bars', LEFT, 'along', { hands: 'left', piece: 'holding', from: 0, to: 9 }], // bars 0 to 6
  ]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const seen = await page.evaluate(runByClock, { mode, ...stretch });
      assert.deepEqual([seen.others.slice(0, 3), seen.back, problems], [[], [], []], name);
      // Where nothing is struck between two bars, as in bar 4 of the piece, the first of them makes way before the clock has left it.
      const silent = stretch.piece ? 1 : 0;
      assert.ok(seen.jumps.length <= silent, `${name}: ${seen.jumps}`);
      const sides = JSON.stringify(seen.sides);
      assert.ok(seen.frames > 500 && seen.sides.length >= 5, `${name}: ${seen.frames} frames, ${sides}`);
      const early = seen.sides.filter(([left, into]) => left > 25 || into > 120);
      assert.ok(early.length <= silent, `${name}: it leaves a bar at its end and comes to the next one at its beginning: ${sides}`);
      t.diagnostic(`${name}: ${seen.frames} frames, from bar to bar at ${sides} px from their ends`);
    } finally {
      await context.close();
    }
  }
});

test('by the clock the line stands on the column of a step at its time, and runs to the end of the last bar', async () => {
  const tools = song();
  for (const room of [BESIDE, UNDER]) {
    const { context, page } = await openSheet(room);
    try {
      const steps = stepsOf(tools, 'both', 10, 11);
      const off = await page.evaluate((list) => {
        const { show, tools: known, root, boxOf } = window.sheet;
        const { steps: all } = known.chart('both');
        const at = () => boxOf([...root.querySelectorAll('.sc-now')].find((one) => boxOf(one).t > -900)).x;
        return list.map((step) => {
          show({ practice: { step } });
          const column = at();
          show({ settings: { mode: 'along' }, practice: { step }, songTime: all[step].time });
          return Math.abs(at() - column);
        });
      }, steps);
      assert.ok(Math.max(...off) <= 1, `${Math.max(...off)} px`);

      const { places, edge, space } = await page.evaluate(() => {
        const { show, tools: known, root, boxOf, lay } = window.sheet;
        const chart = known.chart('both');
        const step = chart.steps.length - 1;
        const { time } = chart.steps[step];
        const { measures } = lay.scoreFacts(chart).notation;
        const { tick, length } = measures[measures.length - 1];
        const over = chart.tickToTime(tick + (length * chart.song.ppq) / 24);
        const at = [0, 0.25, 0.5, 0.75, 1].map((share) => {
          show({ settings: { mode: 'listen' }, practice: { step }, songTime: time + share * (over - time) });
          return boxOf([...root.querySelectorAll('.sc-now')].find((one) => boxOf(one).t > -900)).x;
        });
        return { places: at, edge: boxOf([...root.querySelectorAll('.sc-line.on .sc-bar')].pop()).r, space: window.sheet.rules.grid.space };
      });
      assert.ok(places.every((x, i) => !i || x > places[i - 1] + 3), `${places}`);
      assert.ok(Math.abs(edge - space - places[4]) < space, `it stops at ${places[4]}, and the song ends at ${edge}`);
    } finally {
      await context.close();
    }
  }
});

test('by the clock the line stays in sight when the music it stands in is turned, and what follows had not been drawn yet', async () => {
  const { context, page, problems } = await openSheet(UNDER);
  try {
    const seen = await page.evaluate(async () => {
      const { show, tools, root, boxOf, until, settled, cells, front, numbers } = window.sheet;
      const { steps } = tools.chart('both');
      const first = steps.findIndex((one) => one.bar === 12);
      const settings = { mode: 'along' };
      show({ settings, practice: { step: first - 1 } });
      // The first step of the bar is struck early: the clock is still in the bar before it.
      show({ settings, practice: { step: first + 1 }, songTime: steps[first - 1].time + 0.02 });
      const row = () => cells().findIndex((cell) => [...cell.querySelectorAll('.sc-now')].some((one) => boxOf(one).t > -900));
      const rows = [[row(), numbers(front(cells()[0])).join()]];
      await until(() => rows.push([row(), numbers(front(cells()[0])).join()]) && settled());
      return rows;
    });
    assert.deepEqual([seen[0], seen.pop()], [[0, '11'], [1, '13']], 'it waits where it will go on');
    assert.ok(seen.every(([row]) => row >= 0), JSON.stringify(seen));
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test('a loop played round in time: the line runs to the repeat sign and goes on at the other', async () => {
  const tools = song();
  // In one row both bars stand side by side, and only there and back is a way; in two rows each has its own.
  for (const [room, ways] of [[BESIDE, 2], [UNDER, 4]]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const [from, to] = [stepsOf(tools, 'both', 12, 12)[0], stepsOf(tools, 'both', 13, 13).pop()];
      const seen = await page.evaluate(runByClock, { hands: 'both', mode: 'along', from, to, range: { from, to }, loop: true, rounds: 3 });
      assert.deepEqual([seen.others.slice(0, 3), seen.jumps, seen.back, problems], [[], [], [], []], `${room.w}x${room.h}`);
      const sides = JSON.stringify(seen.sides);
      assert.ok(seen.sides.length >= ways, `${seen.sides.length} times from one line to the other`);
      assert.ok(seen.sides.every(([left, into]) => left < 35 && into < 135), `it leaves at a sign and comes in at the other: ${sides}`);
    } finally {
      await context.close();
    }
  }
});

test('while play is counted in the line waits before the first step and runs in; held, play-along stands at the step', async () => {
  const { context, page } = await openSheet(BESIDE);
  try {
    const seen = await page.evaluate(() => {
      const { show, tools, score, root, boxOf } = window.sheet;
      const chart = tools.chart('both');
      const step = chart.steps.findIndex((one) => one.bar === 10);
      const at = () => boxOf([...root.querySelectorAll('.sc-now')].find((one) => boxOf(one).t > -900)).x;
      const settings = { mode: 'along' };
      const countIn = { beat: 1, of: 4, barBeat: 1 };
      show({ practice: { step } });
      const column = at();
      show({ settings, practice: { step, state: 'countin', countIn } });
      const { time } = chart.steps[step];
      const waits = [-9, -3, -2, -1.2].map((before) => {
        score.frame({ songTime: time + before });
        return at();
      });
      const runs = [-0.4, -0.2, -0.1, 0].map((before) => {
        score.frame({ songTime: time + before });
        return at();
      });
      show({ settings, practice: { step, state: 'playing' }, songTime: time + 0.3 });
      const gone = at();
      show({ settings, practice: { step, state: 'paused' } });
      return { column, waits, runs, gone, held: at() };
    });
    assert.equal(new Set(seen.waits).size, 1, `it waits at ${seen.waits}`);
    assert.ok(seen.waits[0] < seen.column - 5, `${seen.waits[0]} before ${seen.column}`);
    assert.deepEqual([...seen.runs].sort((a, b) => a - b), seen.runs);
    assert.ok(Math.abs(seen.runs[3] - seen.column) <= 1 && seen.gone > seen.column + 3);
    assert.ok(Math.abs(seen.held - seen.column) <= 1, 'the step it goes on with');
  } finally {
    await context.close();
  }
});

// ------------------------------------------------------------------------------------------- the ink

test('the stroke through a grace note is a thin line from one corner to the other, and no box', async () => {
  for (const room of [UNDER, BESIDE]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const strokes = await page.evaluate(async () => {
        const { show, written, idle } = window.sheet;
        show({ piece: 'graces', practice: { step: 1 } });
        await idle(); // on a machine with much to do the second bar comes later
        return [0, 1].flatMap((bar) => {
          const { items, ink } = written(bar);
          const slanted = items.filter((item) => item.kind === 'line' && item.x1 !== item.x2 && item.y1 !== item.y2);
          return slanted.map(({ hand, x1, y1, x2, y2 }) => {
            const at = (across, down) => ink(hand, x1 + across * (x2 - x1), y1 + down * (y2 - y1));
            return { along: [at(0.1, 0.1), at(0.9, 0.9)], corners: [at(0.08, 0.92), at(0.92, 0.08)] };
          });
        });
      });
      assert.equal(strokes.length, 2, 'both grace notes have one');
      for (const { along, corners } of strokes) {
        assert.ok(along.every(Boolean), `it goes from end to end: ${along}`);
        assert.deepEqual(corners, [null, null], 'and beside it is the sheet');
      }
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
    }
  }
});

test('a step in two columns, a grace note and its note: the block holds both, and its end is told once, over the middle', async () => {
  const { context, page } = await openSheet(UNDER);
  try {
    const seen = await page.evaluate(() => {
      const { show, written, root, boxOf } = window.sheet;
      const step = 7;
      show({ piece: 'graces', practice: { step } });
      const { items } = written(1);
      const heads = items.filter((item) => item.step === step && item.role === 'head' && item.hand === 'R').map(({ box }) => box);
      const block = boxOf(root.querySelector('.sc-due.hand-R'));
      const keys = [...root.querySelectorAll('.sc-due.hand-R .sc-key')].map((el) => Number(el.dataset.midi));
      const line = boxOf([...root.querySelectorAll('.sc-now')].find((one) => boxOf(one).t > -900)).x;
      show({ piece: 'graces', practice: { step: step + 1, marks: { [step]: 'skipped' } } });
      const marks = [...root.querySelectorAll('.sc-line.on .sc-m')].map((el) => boxOf(el).x);
      return { heads, block, keys, line, marks };
    });
    assert.equal(seen.heads.length, 2);
    assert.deepEqual([...seen.keys].sort(), [78, 79]);
    const [one, other] = seen.heads.sort((a, b) => a.l - b.l);
    assert.ok(seen.block.l < one.l && seen.block.r > other.r - 1, `${seen.block.l} to ${seen.block.r} for ${one.l} to ${other.r}`);
    assert.ok(seen.line > other.l && seen.line < other.r, 'the place is that of the note');
    assert.equal(seen.marks.length, 1, 'one mark for one step');
    assert.ok(seen.marks[0] > one.l && seen.marks[0] < other.r, `${seen.marks[0]}`);
  } finally {
    await context.close();
  }
});

// RUNS IN THE PAGE. Every head in sight at every step: grey if the note is over where play has come, else black, and its stem as well.
// `sounds`: how many steps the one that sounds is behind the one that is due.
async function lookAtInk({ hands = 'both', piece, steps, settings = {}, sounds = 0 }) {
  const { show, written, idle } = window.sheet;
  const wrong = [];
  const seen = { done: 0, black: 0, held: 0, parted: 0 };
  for (const step of steps) {
    show({ hands, piece, settings, practice: { step } });
    await idle();
    const { page, facts: { bars, placeOf, notation: { measures } } } = window.sheet;
    const place = placeOf[Math.max(0, step - sounds)];
    page.lines.forEach((line, i) => {
      if (!line) return;
      for (let bar = line.from; bar <= line.to; bar++) {
        const { items, look } = written(bar);
        const { staves } = measures[bar];
        for (const item of items) {
          const { hand, step: own, at, midi } = item;
          if (item.role !== 'head') continue;
          const [event] = staves[hand].voices.flatMap((voice) => voice.events)
            .filter((one) => one.at === at && one.step === own && one.notes?.some((note) => note.midi === midi))
            .sort((one, other) => other.length - one.length);
          const over = page.when[i] !== 'later' && bars[bar].origin + at + event.length <= place + 0.01 && own < step;
          const is = look(item);
          if (is !== (over ? 'done' : 'black')) wrong.push(`step ${step}: ${midi} at ${at} of bar ${bar} is ${is}`);
          seen[over ? 'done' : 'black'] += 1;
          if (!over && page.when[i] !== 'later' && own < step) seen.held += 1;
          // Its stem ends at it, beside its middle. Two voices that strike together may each have one.
          const stems = items.filter((one) => one.role === 'stem' && one.hand === hand && one.step === own && one.at === at);
          const { box } = item;
          const mine = stems.filter(({ box: stem }) => (
            stem.r > box.l - 1 && stem.l < box.r + 1 && [stem.t, stem.b].some((y) => y > box.t && y < box.b)
          ));
          if (mine.some((stem) => look(stem) !== is)) wrong.push(`step ${step}: the stem of ${midi} at ${at} of bar ${bar} is not ${is}`);
          if (stems.length > mine.length && stems.some((stem) => look(stem) !== is)) seen.parted += 1;
        }
      }
    });
  }
  return { wrong: wrong.slice(0, 5), seen };
}

test('a note goes grey when its value is over, and not before: what is still to be held stays black', async (t) => {
  const tools = song();
  for (const [name, room, options] of [
    ['a chord under four notes', UNDER, { piece: 'held', steps: Array.from({ length: 22 }, (_, i) => i) }],
    ['the same with bars side by side', BESIDE, { piece: 'held', steps: Array.from({ length: 22 }, (_, i) => i) }],
    ['the song', UNDER, { steps: [...stepsOf(tools, 'both', 6, 6), ...stepsOf(tools, 'both', 11, 12), ...stepsOf(tools, 'both', 41, 42)] }],
    // By the clock the next step is due as soon as one is struck, and that one sounds.
    ['play along', UNDER, { piece: 'held', steps: Array.from({ length: 14 }, (_, i) => i + 1), settings: { mode: 'along' }, sounds: 1 }],
    ['listen', UNDER, { piece: 'held', steps: Array.from({ length: 14 }, (_, i) => i), settings: { mode: 'listen' } }],
  ]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const { wrong, seen } = await page.evaluate(lookAtInk, options);
      assert.deepEqual([wrong, problems], [[], []], name);
      assert.ok(seen.held > 10 && seen.done > 10 && (!options.piece || seen.parted > 0), `${name}: ${JSON.stringify(seen)}`);
      t.diagnostic(`${name}: ${JSON.stringify(seen)}`);
    } finally {
      await context.close();
    }
  }
});

test('the edge of what has been turned: the bar before it is closed, and its ties end there; else they run through', async () => {
  // The chord at the end of bar 5 of this piece is tied over to bar 6, by the only ties that leave a bar in it.
  const chart = chartOf(PIECES.tied);
  const stepIn = (bar, nth) => chart.steps.findIndex((step) => step.bar === bar) + nth;
  for (const scale of [1, 2]) {
    const { context, page, problems } = await openSheet(BESIDE, { scale });
    try {
      const look = async (...bars) => page.evaluate(async (steps) => {
        const { show, idle, cells, front, boxOf, root } = window.sheet;
        for (const step of steps) {
          show({ piece: 'tied', practice: { step } });
          await idle();
        }
        const [left, right] = cells().map((cell) => {
          const line = front(cell);
          const isShown = (el) => getComputedStyle(el).display !== 'none';
          const shown = (cls) => [...line.querySelectorAll(`.sc-${cls}`)].filter(isShown).map(boxOf);
          const bars = [...line.querySelector('.sc-lines').getAttribute('d').matchAll(/M(-?[\d.]+) [\d.]+V[\d.]+H([\d.]+)/g)];
          const from = boxOf(line.querySelector('.sc-ink')).l;
          return {
            closed: shown('closed'), through: shown('through'), begun: shown('begun'), joined: shown('joined'),
            line: { l: from + Number(bars.at(-1)[1]), r: from + Number(bars.at(-1)[2]) },
          };
        });
        const cuts = [...root.querySelectorAll('.sc-cut:not([hidden])')].map(boxOf);
        return { bars: window.sheet.page.lines.map((line) => line.from), left, right, cuts, space: window.sheet.rules.grid.space };
      }, bars.map(([bar, nth]) => stepIn(bar, nth)));

      const beside = await look([5, 0]);
      assert.deepEqual([beside.bars, beside.cuts.length], [[5, 6], 0]);
      const count = ({ left, right }) => [left.through, left.closed, right.joined, right.begun, right.closed].map((ties) => ties.length);
      assert.deepEqual(count(beside), [1, 0, 1, 0, 0]);
      const halves = [beside.left.through[0].r, beside.right.joined[0].l];
      assert.ok(Math.abs(halves[0] - halves[1]) < 0.8, `no gap between the halves of the ties: ${halves}`);

      const turned = await look([4, 0], [4, 1], [5, 0], [5, 1]);
      assert.deepEqual([turned.bars, turned.cuts.length], [[6, 5], 1]);
      const [cut] = turned.cuts;
      const { line } = turned.left;
      assert.ok(line.r <= cut.l + 0.1 && line.r > cut.l - 1, `the bar line stands before the edge: ${line.r} and ${cut.l}`);
      const ends = ({ closed: [tie], line: { l } }) => {
        const spaces = (l - tie.r) / turned.space;
        assert.ok(spaces > 0.1 && spaces < 1, `a tie ends ${spaces} spaces before the line`);
      };
      assert.deepEqual([turned.right.closed.length, turned.right.through.length], [1, 0], 'at the end of the sheet the ties are closed');
      ends(turned.right);

      // A bar earlier the one that ties over stands before the edge itself.
      const edge = await look([3, 0], [3, 1], [4, 0], [4, 1]);
      assert.deepEqual([edge.bars, edge.cuts.length], [[5, 4], 1]);
      assert.deepEqual([edge.left.closed.length, edge.left.through.length], [1, 0]);
      ends(edge.left);

      // And behind the edge a tie that comes from a bar that is not in sight any more begins in its own.
      const after = await look([5, 0], [5, 1], [6, 0], [6, 1]);
      assert.deepEqual([after.bars, after.cuts.length], [[7, 6], 1]);
      assert.deepEqual([after.right.begun.length, after.right.joined.length], [1, 0]);
      assert.ok(after.right.begun[0].l > after.cuts[0].r - 0.1, 'it does not reach over the edge');
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
    }
  }
});

test('outside the stretch everything is faint, what is tied and what is silent as well', async () => {
  const tools = song();
  // From the middle of the first bar to the middle of the last, so that every line in sight has something of both.
  const [from, to] = [stepsOf(tools, 'both', 10, 10)[5], stepsOf(tools, 'both', 13, 13)[4]];
  const { context, page } = await openSheet(LAPTOP);
  try {
    const seen = await page.evaluate(async ({ from: first, to: last }) => {
      const { show, idle, written } = window.sheet;
      show({ practice: { step: first + 3, range: { from: first, to: last } } });
      await idle();
      const { page: shown, facts: { barOf } } = window.sheet;
      const wrong = [];
      let [outside, silent] = [0, 0];
      const bars = shown.lines.flatMap((line) => Array.from({ length: line.to - line.from + 1 }, (_, i) => line.from + i));
      for (const bar of bars) {
        const { items, look } = written(bar);
        for (const item of items) {
          const { role, step } = item;
          if (!['head', 'stem', 'rest'].includes(role)) continue;
          const out = step >= 0 ? step < first || step > last : bar < barOf[first] || bar > barOf[last];
          const is = look(item);
          if (out) outside += 1;
          if (out && step < 0) silent += 1;
          if (is === null || (is === 'dim') !== out) wrong.push(`${role} of step ${step} in bar ${bar} is ${is}`);
        }
      }
      return { wrong: wrong.slice(0, 5), outside, silent, bars };
    }, { from, to });
    assert.deepEqual(seen.wrong, []);
    assert.ok(seen.outside > 40 && seen.silent > 4, `${seen.outside} and ${seen.silent} in the bars ${seen.bars}`);
  } finally {
    await context.close();
  }
});

test('the block ends before the ink of the next step, and stays in the sheet with its line', async () => {
  const tools = song();
  const low = { w: 465, h: 200, like: 10 }; // as low as the music that is played on it allows
  for (const [room, hands, bars, piece] of [
    [UNDER, 'both', [7, 17, 19, 42, 48, 65]], [BESIDE, 'both', [7, 19, 42, 65]], [LEFT, 'left', [23, 47]], [low, 'both', null, 'graces'],
  ]) {
    const { context, page } = await openSheet(room);
    try {
      const all = piece ? Array.from({ length: 12 }, (_, i) => i) : bars.flatMap((bar) => stepsOf(tools, hands, bar, bar));
      const { wrong, count, own } = await page.evaluate(({ hands: played, steps, piece: name }) => {
        const { show, written, root, boxOf } = window.sheet;
        const bad = [];
        let near = 0;
        for (const step of steps) {
          show({ hands: played, piece: name, practice: { step } });
          const { items } = written(window.sheet.facts.barOf[step]);
          const sheet = boxOf(root);
          for (const el of root.querySelectorAll('.sc-due:not([hidden])')) {
            const block = boxOf(el);
            const hand = el.classList.contains('hand-R') ? 'R' : 'L';
            const is = (what) => bad.push(`step ${step}, ${hand}: the block ends at ${what}`);
            if (block.b + 2 > sheet.b + 0.6 || block.l - 2 < sheet.l) is(`${block.b} of ${sheet.b}`); // with its line, 2 px
            const inks = items.filter((item) => item.hand === hand);
            const wide = inks.filter((item) => item.step === step && ['head', 'sign', 'dot'].includes(item.role));
            const edge = Math.max(...wide.map(({ box }) => box.r));
            for (const { box, role, step: other } of inks) {
              if (other <= step || !['head', 'sign'].includes(role) || box.t > block.b || box.b < block.t || box.l < edge) continue;
              near += 1;
              if (block.r + 2 > box.l + 0.3 && block.r > edge + 0.5) is(`${block.r}, and a ${role} of step ${other} begins at ${box.l}`);
            }
          }
        }
        return { wrong: bad.slice(0, 5), count: near, own: window.sheet.rules.grid.space };
      }, { hands, steps: all, piece });
      assert.deepEqual(wrong, [], `${room.w}x${room.h} at ${own} px`);
      assert.ok(count > 20 || room === LEFT || piece, `${count} neighbours`);
    } finally {
      await context.close();
    }
  }
});

// RUNS IN THE PAGE. The dots of what is struck short, step by step: with its head on the block, in the ink of that and with some of its
// colour round it, or at the end of a stem out on the sheet, and everywhere in the look of the head it belongs to.
async function lookAtShort({ steps, range }) {
  const { show, idle, written, root, boxOf } = window.sheet;
  const wrong = [];
  const seen = { on: 0, out: 0, black: 0, done: 0, dim: 0 };
  for (const step of steps) {
    show({ piece: 'short', practice: { step, range } });
    await idle();
    const { page, facts, rules: { grid: { space } } } = window.sheet;
    const bars = page.lines.flatMap((line) => (line ? Array.from({ length: line.to - line.from + 1 }, (_, i) => line.from + i) : []));
    for (const bar of bars) {
      const { items, look } = written(bar);
      for (const dot of items.filter(({ role }) => role === 'staccato')) {
        const head = items.find((one) => one.role === 'head' && one.hand === dot.hand && one.step === dot.step && one.at === dot.at);
        const what = `step ${step}: the dot of step ${dot.step}, ${dot.hand}`;
        const { l, t, r, b } = dot.box;
        if (dot.step !== step) {
          const is = look(dot);
          if (is !== look(head)) wrong.push(`${what} is ${is}, its head ${look(head)}`);
          seen[is] += 1;
          continue;
        }
        const el = root.querySelector(`.sc-due.hand-${dot.hand}`);
        const block = boxOf(el);
        if (t > block.b || b < block.t) {
          const far = Math.min(...items.filter((one) => one.role === 'head' && one.hand === dot.hand && one.step === step)
            .map(({ box }) => Math.abs((box.t + box.b - t - b) / 2)));
          if (far < 2 * space || look(dot) !== 'black') wrong.push(`${what} is ${far / space} spaces from its head, and off the block`);
          seen.out += 1;
          continue;
        }
        const white = Math.min(l - block.l, t - block.t, block.r - r, block.b - b);
        if (white < 0.25 * space) wrong.push(`${what} is ${white} px from the edge of the block`);
        const drawn = [...el.querySelectorAll('path:not(.sc-staff)')].find((path) => (
          path.isPointInFill(new DOMPoint((l + r) / 2, (t + b) / 2).matrixTransform(path.getScreenCTM().inverse()))
        ));
        if (!drawn || getComputedStyle(drawn).fill !== getComputedStyle(el.querySelector('.sc-key')).fill) wrong.push(`${what} is lost`);
        seen.on += 1;
      }
    }
    if (!bars.includes(facts.barOf[step])) wrong.push(`step ${step} is not in sight`);
  }
  return { wrong: wrong.slice(0, 5), seen };
}

test('the dot of what is struck short is on the block with its note, and as grey or as faint as that before and behind it', async (t) => {
  const steps = Array.from({ length: 36 }, (_, i) => i); // four bars
  for (const [room, theme] of [[UNDER, 'light'], [LAPTOP, 'dark']]) {
    const { context, page, problems } = await openSheet(room, { theme });
    try {
      const { wrong, seen } = await page.evaluate(lookAtShort, { steps, range: { from: 0, to: 35 } });
      assert.deepEqual([wrong, problems], [[], []], `${room.w}x${room.h}`);
      assert.ok(seen.on > 40 && seen.out === 4 && Math.min(seen.black, seen.done, seen.dim) > 50, JSON.stringify(seen));
      t.diagnostic(`${room.w}x${room.h}: ${JSON.stringify(seen)}`);
    } finally {
      await context.close();
    }
  }
});

test('the mark of a step gives way to the dot of a note that reaches up to it, and to what is written there as well', async (t) => {
  for (const [w, h] of [[701, 300], [390, 310]]) { // the marks in a band of their own, and beside the number of the one bar in sight
    const { context, page } = await openSheet({ w, h, like: 10 });
    try {
      const seen = await page.evaluate(async () => {
        const { show, idle, written, root, boxOf } = window.sheet;
        const met = (a, b, white) => a.l < b.r + white && b.l < a.r + white && a.t < b.b + white && b.t < a.b + white;
        const wrong = [];
        const moved = [];
        for (const [bar, step] of [7, 15, 23, 35].entries()) { // the last one of each bar
          const marks = Object.fromEntries(Array.from({ length: step }, (_, i) => [i, i % 2 ? 'skipped' : 'unconfirmed']));
          show({ piece: 'short', practice: { step, marks } });
          await idle();
          const dots = written(bar).items.filter(({ role }) => role === 'staccato').map(({ box }) => box);
          const said = [...root.querySelectorAll('.sc-line.on .sc-lab')].map(boxOf);
          for (const el of root.querySelectorAll('.sc-line.on .sc-m')) {
            const mark = boxOf(el.querySelector('path'));
            if (dots.some((dot) => met(mark, dot, 1))) wrong.push(`a mark at ${mark.x} covers a dot in bar ${bar}`);
            if (!el.style.marginTop) continue;
            if (mark.t < 0 || said.some((label) => met(mark, label, 0))) wrong.push(`a mark at ${mark.x} covers what is written`);
            moved.push(Math.round(boxOf(el).w));
          }
        }
        return { wrong, moved };
      });
      assert.deepEqual(seen.wrong, [], `${w}x${h}`);
      assert.ok(seen.moved.length, `${w}x${h}: none had to`);
      t.diagnostic(`${w}x${h}: ${seen.moved.length} marks gave way, ${Math.min(...seen.moved)} px and larger`);
    } finally {
      await context.close();
    }
  }
});

// RUNS IN THE PAGE. The numbers of the fingers in the bars that are in sight, at every step: each in the look of its head, on the block with
// it when it is due, and clear of whatever stands over the bars.
async function lookAtNumbers({ hands = 'both', piece, steps, settings = {}, range }) {
  const { show, idle, written, root, boxOf } = window.sheet;
  const wrong = [];
  const seen = { all: 0, due: 0, black: 0, done: 0, dim: 0, high: Infinity, marks: 0 };
  const met = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
  for (const step of steps) {
    const marks = Object.fromEntries(Array.from({ length: step }, (_, i) => [i, i % 2 ? 'skipped' : { status: 'unconfirmed', wrong: 1 }]));
    show({ hands, piece, settings: { fingers: true, ...settings }, practice: { step, marks, ...(range ? { range } : {}) } });
    await idle();
    const { page } = window.sheet;
    const over = [...root.querySelectorAll('.sc-line.on .sc-lab, .sc-line.on .sc-m path')].map(boxOf);
    for (const line of page.lines.filter(Boolean)) {
      for (let bar = line.from; bar <= line.to; bar++) {
        const { items, look, places } = written(bar);
        for (const item of items.filter(({ role }) => role === 'finger')) {
          const bad = (what) => wrong.push(`step ${step}, bar ${bar}: the number of key ${item.midi} at ${item.at} ${what}`);
          const isOwn = (one) => one.role === 'head' && one.step === item.step && one.midi === item.midi && one.at === item.at;
          const [is, as] = [look(item), look(items.find(isOwn))];
          if (is !== as) bad(`is ${is}, its head ${as}`);
          seen.all += 1;
          seen[is] += 1;
          seen.high = Math.min(seen.high, item.box.b - item.box.t);
          if (over.some((box) => met(box, item.box))) bad('meets what stands over the bars');
          if (item.step !== step) continue;
          seen.due += 1;
          const block = root.querySelector(`.sc-due.hand-${item.hand}`);
          const { l, t, r, b } = boxOf(block);
          if (item.box.l < l || item.box.r > r || item.box.t < t + 1 || item.box.b > b - 1) bad('leaves its block');
          const paths = [...block.querySelectorAll(`.sc-key[data-midi="${item.midi}"] path`)];
          // The block lies on whole px and the sheet does not: what is on it is up to half a px from where it is in the bar.
          const isAt = (x, y) => paths.some((path) => path.isPointInFill(new DOMPoint(x, y).matrixTransform(path.getScreenCTM().inverse())));
          const isDrawn = ({ at: { x, y } }) => [0, -0.5, 0.5].some((i) => [0, -0.5, 0.5].some((j) => isAt(x + i, y + j)));
          const its = places(item);
          if (!its.length || its.filter(isDrawn).length < 0.95 * its.length) bad('is not whole on its block');
        }
      }
    }
    seen.marks += over.length;
    const edge = boxOf(root);
    for (const el of root.querySelectorAll('.sc-due:not([hidden])')) {
      const { t, b } = boxOf(el);
      if (t < edge.t || b > edge.b) wrong.push(`step ${step}: the block leaves the sheet`);
    }
  }
  return { wrong: [...new Set(wrong)].slice(0, 6), seen };
}

test('the number of a finger goes with its head: on the block when it is due, grey when it is over, and nothing stands on it', async (t) => {
  const from = (first, count) => Array.from({ length: count }, (_, i) => first + i);
  const walks = [
    { steps: from(84, 26) }, { steps: from(60, 8), range: { from: 40, to: 70 }, settings: { loop: true } },
    { hands: 'right', steps: from(70, 14) }, { hands: 'left', steps: from(50, 12), settings: { chordNames: true } },
    { piece: 'dotted', steps: from(0, 26) }, { piece: 'tied', steps: from(60, 24) }, { piece: 'short', steps: from(0, 30) },
    { piece: 'high', steps: from(14, 14) }, { piece: 'graces', steps: from(0, 16) },
  ];
  for (const [room, theme] of [[UNDER, 'light'], [BESIDE, 'light'], [LAPTOP, 'dark']]) {
    const { context, page, problems } = await openSheet(room, { theme, scale: 2 });
    const all = {};
    try {
      for (const walk of walks) {
        const { wrong, seen } = await page.evaluate(lookAtNumbers, walk);
        assert.deepEqual([wrong, problems], [[], []], `${room.w}x${room.h}, ${walk.piece ?? 'the song'} ${walk.hands ?? ''}`);
        if (!seen.all) continue;
        assert.ok(seen.high >= 9 - 0.01, `${room.w}x${room.h}: ${seen.high} px high`);
        for (const key of ['all', 'due', 'black', 'done', 'dim']) all[key] = (all[key] ?? 0) + seen[key];
      }
      assert.ok(all.due > 50 && Math.min(all.black, all.done, all.dim) > 50, JSON.stringify(all));
      t.diagnostic(`${room.w}x${room.h}: ${JSON.stringify(all)}`);
    } finally {
      await context.close();
    }
  }
});

// RUNS IN THE PAGE. What of the steps to come reaches under the blocks of a step or their lines: every place of it that has ink there must
// be drawn on top of them, as it is on the sheet; and of what is due nothing may be lost for that.
async function lookAhead({ hands = 'both', piece, steps, settings = {}, practice = {} }) {
  const { show, written, root, boxOf } = window.sheet;
  const wrong = [];
  const seen = { idle: 0 };
  const css = (el, key) => getComputedStyle(el)[key];
  for (const step of steps) {
    show({ hands, piece, settings, practice: { ...practice, step } });
    const { items, ink, places } = written(window.sheet.facts.barOf[step]);
    const top = [...root.querySelectorAll('.sc-next path')].map((path) => ({ path, clip: boxOf(path.ownerSVGElement) }));
    // What is on top there: 'rim', or ink by its look.
    const onTop = ({ x, y }) => {
      const found = top.filter(({ path, clip: { l, t, r, b } }) => {
        const point = new DOMPoint(x, y).matrixTransform(path.getScreenCTM().inverse());
        const rim = path.closest('.sc-rim');
        return x > l && x < r && y > t && y < b && (path.isPointInFill(point) || (rim && path.isPointInStroke(point)));
      }).pop();
      return found ? (found.path.closest('.sc-rim') && 'rim') || (found.path.closest('.dim') ? 'dim' : 'black') : null;
    };
    const last = Math.max(...items.filter((item) => item.step === step && item.at !== null).map(({ at }) => at));
    let over = 0;
    for (const el of root.querySelectorAll('.sc-due:not([hidden])')) {
      const { l, t, r, b } = boxOf(el);
      const near = 1.5; // px of its line, which is 2 px wide: less than half a px of ink under that is no loss
      for (const item of items) {
        const { role, hand, at } = item;
        const later = item.step > step || (item.step < 0 && at !== null && at > last);
        if (!el.classList.contains(`hand-${hand}`) || !['head', 'sign', 'dot', 'rest', 'ledger'].includes(role)) continue;
        if (!later && item.step !== step) continue;
        const under = places(item).filter(({ x, y, at: place }) => (
          place.x > l - near && place.x < r + near && place.y > t - near && place.y < b + near && ink(hand, x, y)
        ));
        const off = under.filter(({ x, y, at: place }) => onTop(place) !== (later ? ink(hand, x, y) : null)).length;
        const what = `${off} of ${under.length} places of the ${role} of step ${item.step}`;
        if (off > (later ? 0 : under.length / 10)) wrong.push(`step ${step}, ${hand}: ${what}`);
        if (!later || !under.length) continue;
        over += 1;
        const kind = `${role}${ink(hand, under[0].x, under[0].y) === 'dim' ? ' dim' : ''}`;
        seen[kind] = (seen[kind] || 0) + 1;
      }
    }
    if (!over) seen.idle += 1;
    if (!over && top.length > 3) wrong.push(`step ${step}: something lies on the block, and nothing had to`);
    for (const { path } of top) {
      const [is, as] = path.closest('.sc-rim') ? [css(path, 'stroke'), css(root, 'backgroundColor')]
        : [css(path, 'fill'), css(root.querySelector(path.closest('.dim') ? '.sc-line .dim' : '.sc-ink'), 'fill')];
      if (is !== as) wrong.push(`step ${step}: ${is} on the block for ${as}`);
    }
  }
  return { wrong: wrong.slice(0, 5), seen };
}

test('what comes next can be read where it reaches into the block that is due: it lies on top of that as it is on the sheet', async (t) => {
  const tools = song();
  const barOf = (hands, bar) => stepsOf(tools, hands, bar, bar);
  const loop = (bar) => ({ settings: { loop: true }, practice: { range: { from: barOf('both', bar)[0], to: barOf('both', bar).at(-1) } } });
  // In bar 65 a flat stands over the head before it, in bar 42 a natural and the first head of a second voice reach back to a chord.
  const signs = [...barOf('both', 65), ...barOf('both', 42)];
  const counted = {};
  for (const [name, room, options] of [
    ['a flat over the head before it', LAPTOP, { steps: signs }],
    ['the same in one row', BESIDE, { steps: signs }],
    ['the right hand alone', UNDER, { hands: 'right', steps: barOf('right', 65) }],
    ['a bar that goes round', BESIDE, { steps: barOf('both', 42), ...loop(42) }],
    ['heads beside a dot', BESIDE, { piece: 'dotted', steps: Array.from({ length: 24 }, (_, i) => i) }],
    ['held', BESIDE, { piece: 'dotted', steps: [0, 1], practice: { state: 'paused' } }],
    ['in doubt', BESIDE, { piece: 'dotted', steps: [0, 1], practice: { verdict: { kind: 'unsure', have: [], missing: [75], tries: 1 } } }],
    ['behind the end of the stretch', BESIDE, { piece: 'dotted', steps: [0], practice: { range: { from: 0, to: 0 } } }],
  ]) {
    for (const theme of ['light', 'dark']) {
      const { context, page, problems } = await openSheet(room, { theme });
      try {
        const { wrong, seen } = await page.evaluate(lookAhead, options);
        assert.deepEqual([wrong, problems], [[], []], `${name}, ${theme}`);
        for (const [kind, count] of Object.entries(seen)) counted[kind] = (counted[kind] || 0) + count;
      } finally {
        await context.close();
      }
    }
  }
  t.diagnostic(JSON.stringify(counted));
  for (const kind of ['sign', 'head', 'head dim', 'ledger', 'idle']) assert.ok(counted[kind] > 1, `${kind}: ${counted[kind]}`);
});

// In the page: the head of the line that says where play is, a triangle 14 px wide and 9 px high (view-score.css), at each of these steps:
// how often it stands at its 'usual' height, 'raised' or not at all ('bare'), and what is wrong with that. By the clock (`parts` of the way
// to the next step) the line has left the block, or is about to.
async function walkHead({ steps, parts, ...shown }) {
  const { show, idle, written, root, boxOf } = window.sheet;
  const seen = { usual: 0, raised: 0, bare: 0 };
  const wrong = [];
  const chart = window.sheet.chartOf(shown.piece, shown.hands ?? 'both');
  const meets = (x, top) => ({ l, t, r, b }) => {
    const under = Math.max(0, t - top);
    const half = 7 * (1 - under / 9) - 0.3;
    return under < 9 && b > top + 0.3 && half > 0 && x + half > l && x - half < r;
  };
  for (const step of steps) {
    for (const part of parts ?? [null]) {
      const [from, to] = [step, step + 1].map((i) => chart.steps[i].time);
      const byClock = { settings: { mode: 'listen' }, practice: { step, state: 'playing' }, songTime: from + part * (to - from) };
      show({ practice: { step }, ...shown, ...(part === null ? {} : byClock) });
      await idle();
      const line = [...root.querySelectorAll('.sc-now')].find((one) => boxOf(one).t > -900);
      const { x, t } = boxOf(line);
      const edge = boxOf(line.parentNode).t;
      const usual = edge + parseFloat(getComputedStyle(line).getPropertyValue('--sc-top'));
      const blocks = [...root.querySelectorAll('.sc-due:not([hidden])')].map(boxOf)
        .map(({ l, t: top, r, b }) => ({ l: l - 2, t: top - 2, r: r + 2, b: b + 2 })); // with their lines
      const said = [...root.querySelectorAll('.sc-line.on :is(.lbl, .sc-no.on, .sc-let)')].map(boxOf);
      const octaves = written(window.sheet.facts.barOf[step]).items.filter(({ role }) => role === 'octave').map(({ box }) => box);
      const over = octaves.filter(({ l, r }) => l < x + 7 && r > x - 7);
      const high = Math.min(...[...blocks, ...over].map((one) => one.t)); // the block it stands on, or the sign of an octave
      const kind = getComputedStyle(line, '::before').display === 'none' ? 'bare' : t < usual ? 'raised' : 'usual';
      seen[kind] += 1;
      const fail = (what) => wrong.push(`step ${step}, ${part ?? 'due'}, ${kind}, ${usual - t} px up: ${what}`);
      if (kind === 'bare') {
        if (high - 9 >= edge && !said.some(meets(x, high - 9))) fail('it has room on the block');
      } else {
        if (blocks.some(meets(x, t - 4))) fail('the block covers a part of it');
        if (octaves.some(meets(x, t - 4))) fail('it covers a part of an 8va');
        if (kind === 'raised' && (said.some(meets(x, t - 4)) || t - 4 < edge)) fail('something is written there');
        if (kind === 'raised' && Math.abs(high - t - 5) > 1) fail('it does not stand on the block');
      }
    }
  }
  return { wrong, seen };
}

test('the line that says where play is keeps its whole head over a block that reaches up to it, or none for want of room', async (t) => {
  const tools = song();
  // A block reaches up to that head where the highest thing of the sheet is the head of a note. Over those of the song there is a flag, but
  // for the grid of one bar in a row; the piece `tops` has its highest notes at the beginning of a bar and in the middle of the next.
  const bars = (hands, ...list) => ({
    piece: 'tops', hands, steps: chartOf(PIECES.tops, hands).steps.flatMap(({ bar }, i) => (list.includes(bar) ? [i] : [])),
  });
  const all = {};
  for (const [name, room, options, kinds] of [
    ['bars side by side', BESIDE, bars('both', 2, 3, 4), ['usual', 'raised']],
    ['two rows, a number over the block', { ...BESIDE, h: 310 }, bars('right', 12, 13), ['usual', 'raised', 'bare']],
    ['one bar in a row, and no band for the marks', UNDER, bars('both', 2, 3), ['usual', 'raised']],
    ['the song, one bar in a row', UNDER, { steps: stepsOf(tools, 'both', 24, 24) }, ['usual', 'raised']],
    ['under the names of the chords', LAPTOP, { settings: { chordNames: true }, ...bars('both', 2, 3) }, ['usual', 'raised']],
    ['by the clock', LAPTOP, { parts: [0, 0.2, 0.5, 0.9], ...bars('both', 3) }, ['usual', 'raised']],
    ['under an 8va', { ...BESIDE, h: 290 }, { piece: 'high', steps: Array.from({ length: 24 }, (_, i) => i) }, ['usual', 'raised']],
  ]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const { wrong, seen } = await page.evaluate(walkHead, options);
      assert.deepEqual([wrong, problems], [[], []], name);
      for (const [kind, count] of Object.entries(seen)) all[kind] = (all[kind] || 0) + count;
      assert.deepEqual(Object.keys(seen).filter((kind) => seen[kind]), kinds, `${name}: ${JSON.stringify(seen)}`);
    } finally {
      await context.close();
    }
  }
  t.diagnostic(JSON.stringify(all));
});

test('the end of a step is told when it comes, although the list of them stays the same one, and in lines drawn late', async () => {
  const tools = song();
  const { context, page, problems } = await openSheet(UNDER);
  try {
    const [first, next] = [12, 13].map((bar) => stepsOf(tools, 'both', bar, bar));
    const seen = await page.evaluate(async ({ from, to, second }) => {
      const { show, root, idle, cells, front } = window.sheet;
      const marks = () => root.querySelectorAll('.sc-line.on .sc-m').length;
      // The app writes the end of a step into the list it has and counts the revision up.
      const shown = show({ practice: { step: from + 3 } });
      const before = marks();
      const { practice } = shown;
      practice.results[from + 2] = { ...practice.results[from + 2], status: 'skipped' };
      show({ model: { ...shown, practice: { ...practice, revision: practice.revision + 1 } } });
      const after = marks();
      // A machine on which every line takes longer than there is time for: only the one play is in is there at first.
      const { now } = performance;
      let extra = 0;
      performance.now = () => now.call(performance) + 1000 * extra++;
      const ends = { [from]: 'skipped', [from + 1]: 'unconfirmed', [second]: 'skipped' };
      show({ settings: { loop: true }, practice: { step: second + 1, range: { from, to }, marks: ends } });
      performance.now = now;
      const late = { there: cells().map((cell) => Boolean(front(cell))), marks: marks() };
      await idle();
      return { before, after, late, then: marks() };
    }, { from: first[0], to: next[next.length - 1], second: next[0] });
    assert.deepEqual([seen.before, seen.after], [0, 1]);
    assert.deepEqual(seen.late, { there: [false, true], marks: 1 });
    assert.equal(seen.then, 3, 'the row above came later, and has its two');
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test('what is in sight stays in its place when the sheet only grows or shrinks, or is laid out anew for something else', async () => {
  const tools = song();
  const { context, page, problems } = await openSheet(UNDER);
  try {
    const seen = await page.evaluate(async (steps) => {
      const { show, idle, cells, front, numbers, boxOf, root } = window.sheet;
      const play = async () => {
        for (const step of steps) {
          show({ practice: { step } });
          await idle();
        }
      };
      await play();
      const step = steps[steps.length - 1];
      const now = async (more) => {
        show({ practice: { step }, ...more });
        for (let i = 0; i < 40 && cells().some((cell) => !front(cell)); i++) await window.sheet.frame();
        return cells().map((cell) => numbers(front(cell)).join()).join(' ');
      };
      const lines = cells().map(front);
      const turned = await now({});
      const same = await now({ other: {} });
      const kept = cells().map(front).every((line, i) => line === lines[i]);
      const names = await now({ other: {}, settings: { names: 'solfege' } });
      const still = cells().map(front).every((line, i) => line === lines[i]);
      const [, before] = cells().map((cell) => boxOf(cell).t);
      const { h, rowH, gap } = window.sheet.rules.grid;
      const smaller = await now({ other: { h: h - 16, gap: gap - 5, rowH: rowH - 1 } });
      const moved = boxOf(cells()[1]).t - before;
      // Hidden, as it is while the names of the notes show, and called up again at once or a while before it is told where play is.
      const again = [];
      for (const pause of [() => {}, window.sheet.frame]) {
        await play();
        again.push(await now({}));
        root.hidden = true;
        await pause();
        root.hidden = false;
        await pause();
        again.push(await now({ other: {} }));
      }
      return { turned, same, kept, names, still, smaller, moved, again };
    }, [...stepsOf(tools, 'both', 11, 11).slice(0, 2), ...stepsOf(tools, 'both', 12, 12).slice(0, 2)]);
    assert.equal(seen.turned, '13 12', 'the upper row has been turned');
    assert.deepEqual([seen.same, seen.kept], ['13 12', true], 'a Layout with the same numbers changes nothing, not even an element');
    assert.deepEqual([seen.names, seen.still], ['13 12', true], 'nor do other names for the notes');
    assert.equal(seen.smaller, '13 12', 'in a smaller sheet the same bars stand in the same rows');
    assert.ok(seen.moved < -4, `it is a smaller one: ${seen.moved} px`);
    assert.deepEqual(seen.again, ['13 12', '12 13', '13 12', '12 13'], 'but one that comes up again begins where play is');
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test('a window that comes to a screen with other px has its lines drawn anew for them', async () => {
  const { context, page } = await openSheet(UNDER, { scale: 2 });
  try {
    const rows = (scale) => page.evaluate((by) => {
      window.sheet.show({ practice: { step: 60 } });
      const d = window.sheet.root.querySelector('.sc-ink .sc-staff').getAttribute('d');
      return [...d.matchAll(/M[-\d.]+ ([\d.]+)V([\d.]+)/g)].flatMap(([, a, b]) => [Number(a) * by, Number(b) * by]);
    }, scale);
    await rows(2);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 600, deviceScaleFactor: 3, mobile: false });
    await page.waitForFunction(() => devicePixelRatio === 3);
    const off = (await rows(3)).map((v) => Math.abs(v - Math.round(v)));
    assert.ok(Math.max(...off) < 0.01, `${Math.max(...off)} px of the screen`);
  } finally {
    await context.close();
  }
});

test('what comes after silent bars is in sight long before it sounds, and by the clock the line runs on to it', async () => {
  // Bars 2 and 3 of the piece are silent in both hands. On sheets of two bars they are passed over, where there is more room they are read.
  const [two, over] = [{ w: 380, h: 260, like: 10 }, { w: 240, h: 340, like: 12.5 }];
  for (const [room, mode, passed] of [[two, 'listen', true], [two, 'along', true], [over, 'listen', true], [UNDER, 'listen', false]]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const seen = await page.evaluate(async (way) => {
        const { show, idle, cells, front, root, boxOf, own } = window.sheet;
        const chart = own.chartOf(own.PIECES.silence);
        const { steps } = chart;
        const next = steps.findIndex((step) => step.bar === 4);
        const step = way === 'along' ? next : next - 1; // play along: the next one is due as soon as one has been struck
        for (let i = 0; i <= step; i++) {
          show({ chart, settings: { mode: way }, practice: { step: i } });
          await idle();
        }
        const places = [];
        const [from, to] = [steps[next - 1].time, steps[next].time];
        for (let k = 0; k <= 12; k++) {
          show({ chart, settings: { mode: way }, practice: { step }, songTime: from + ((to - from) * k) / 12.01 });
          const lines = [...root.querySelectorAll('.sc-now')];
          const line = lines.find((one) => boxOf(one).t > -900);
          places.push(line ? [lines.indexOf(line), Math.round(boxOf(line).x)] : null);
        }
        const { page: shown, facts: { barOf } } = window.sheet;
        return { there: cells().map((cell) => Boolean(front(cell))), lines: shown.lines, wanted: barOf[next], places };
      }, mode);
      const where = `${mode} ${room.w}x${room.h}: ${JSON.stringify(seen)}`;
      assert.equal(seen.lines.length === 2 && !seen.lines.some((line) => line && line.from <= 1 && line.to >= 1), passed, where);
      assert.ok(seen.lines.some((line, i) => seen.there[i] && line && line.from <= seen.wanted && seen.wanted <= line.to), where);
      assert.ok(seen.places.every(Boolean), where);
      assert.ok(new Set(seen.places.map(String)).size > 6, `the line does not stand still: ${where}`);
      seen.places.forEach(([unit, x], i) => {
        if (i && unit === seen.places[i - 1][0]) assert.ok(x >= seen.places[i - 1][1], where);
      });
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
    }
  }
});

test('a piece that swings says so once at its head, small, and in the way of nothing', async () => {
  const [small, one] = [{ w: 340, h: 260, like: 10 }, { w: 280, h: 180, like: 10 }];
  let hidden = 0;
  for (const [room, chordNames] of [
    [UNDER, false], [UNDER, true], [BESIDE, false], [LAPTOP, false], [LEFT, false], [small, false], [one, false],
  ]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const { none, all } = await page.evaluate(async (names) => {
        const { show, idle, root, boxOf } = window.sheet;
        document.head.insertAdjacentHTML('beforeend', '<style>* { pointer-events: auto !important }</style>');
        const words = () => [...root.querySelectorAll('.sc-word')].filter((el) => el.closest('.sc-line.on, .sc-head'));
        // Whether nothing that is filled lies over the word at a place.
        const isBare = (word, x, y) => {
          const pile = document.elementsFromPoint(x, y);
          const at = pile.findIndex((el) => word.contains(el));
          return at >= 0 && pile.slice(0, at).every((el) => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)');
        };
        const settings = { chordNames: names };
        show({ settings, practice: { step: 60 } });
        await idle();
        const before = words().length;
        const piece = 'swing';
        const looks = [];
        // At its beginning, and further on, where no metre stands before the first note: when that one is due, when it has been struck,
        // and when something is said of it.
        for (const from of [0, 7]) {
          for (const mark of ['due', 'hit', 'skipped']) {
            const range = { from, to: 41 };
            const marks = { [from]: mark, [from + 1]: { status: 'hit', wrong: 2 } };
            show({ piece, settings, practice: mark === 'due' ? { step: from, range } : { step: from + 3, range, marks } });
            await idle();
            const [word] = words();
            const b = boxOf(word);
            const near = (one) => one.l < b.r && one.r > b.l && one.t < b.b && one.b > b.t;
            const others = [...root.querySelectorAll('.sc-line.on :is(.sc-no, .sc-let, .sc-chord, .sc-m)')].map(boxOf);
            // The line that says where play is has a head of its own (view-score.css). The capitals of the word come down so far.
            const size = parseFloat(getComputedStyle(word).fontSize);
            const low = b.y + 0.36 * size;
            const isMet = [...root.querySelectorAll('.sc-line.on .sc-now')].map(boxOf)
              .some(({ x, t }) => x - 7 < b.r && x + 7 > b.l && t - 4 < low && t + 5 > b.t);
            const { items } = window.sheet.written(window.sheet.page.lines[0].from);
            const own = boxOf(root);
            looks.push({
              count: words().length, text: word.textContent, translate: word.getAttribute('translate'), meet: others.filter(near).length,
              under: items.filter(({ box }) => near({ ...box, b: Infinity })).length, // over the staff, and over every note there
              out: b.l < own.l || b.t < own.t - 0.5, size, hidden: word.hidden,
              clear: !isMet || b.l < own.l + 1.5, // or, in a face as wide as this one may be, as far out as it can stand
              whole: word.hidden || [b.l + 2, b.x, b.r - 2].every((x) => isBare(word, x, b.y)),
            });
          }
        }
        return { none: before, all: looks };
      }, chordNames);
      const where = `${room.w}x${room.h}${chordNames ? ', chords' : ''}: ${JSON.stringify(all)}`;
      assert.equal(none, 0, where);
      const wanted = { count: 1, text: 'Swing', translate: 'no', meet: 0, under: 0, out: false, clear: true, whole: true };
      for (const { size, hidden: gone, ...rest } of all) {
        assert.deepEqual(rest, wanted, where);
        assert.ok(size >= 15 && size <= 20, where);
        if (gone) hidden += 1;
      }
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
    }
  }
  assert.ok(hidden > 0 && hidden < 14, `it gives way to what is said of a step in its place, and only then: ${hidden} times of 42`);
});

// ------------------------------------------------------------------------------------------- the rest of what is seen

test('a wrong key stands at its place on the nearest staff, with a cross before it', async () => {
  // So low that over the first staff there is room for the F three octaves over it, and none for the highest key of the piano.
  const { context, page, problems } = await openSheet({ ...UNDER, h: 560 });
  try {
    const look = (hands, wrong) => page.evaluate(({ hands: played, wrong: keys }) => {
      const { show, tools, root, boxOf } = window.sheet;
      const { steps } = tools.chart(played);
      const step = steps.findIndex((one) => one.bar === 6) + 1;
      show({ hands: played, practice: { step, verdict: { kind: 'wrong', wrong: keys } } });
      const line = [...root.querySelectorAll('.sc-line.on')].find((el) => el.contains(root.querySelector('.sc-no.on')));
      const { space } = window.sheet.rules.grid;
      // Where the highest line of the first staff is drawn.
      const [, a, b] = /M[\d.]+ ([\d.]+)V([\d.]+)/.exec(line.querySelector('.sc-staff').getAttribute('d'));
      const top = boxOf(line).t + (Number(a) + Number(b)) / 2;
      return [...root.querySelectorAll('.sc-no-key')].map((cross) => (boxOf(cross).y - top) / space);
    }, { hands, wrong });
    const staff = async (hands, wrong) => (await look(hands, wrong)).map((value) => Math.round(value * 2) / 2);
    // In spaces from the top line of the right hand's staff, the F above middle C's octave: A is two spaces and a half under it.
    assert.deepEqual(await staff('both', [69]), [2.5]);
    assert.deepEqual(await staff('both', [77]), [0]);
    assert.deepEqual(await staff('both', [84]), [-2]);
    const [low] = await staff('both', [43]); // G on the lowest line of the bass staff
    const [middle] = await staff('both', [57]); // A on its highest line
    assert.equal(low - middle, 4);
    assert.ok(low > 9, `the bass staff: ${low}`);
    assert.deepEqual(await staff('right', [43]), [10], 'where only one staff is shown it is that one, twenty steps under its top line');
    assert.equal((await look('both', [69, 43])).length, 2);
    // The highest key of the piano would be over the edge: it is written an octave lower, with an 8 over it.
    assert.deepEqual(await staff('both', [101]), [-7]);
    assert.deepEqual(await staff('both', [108]), [-5.5]);

    // Whatever was struck is in sight as a whole, clear of the block and of the others.
    const boxes = () => page.evaluate(() => {
      const { root, boxOf } = window.sheet;
      const own = boxOf(root);
      const blocks = [...root.querySelectorAll('.sc-due:not([hidden])')].map(boxOf);
      const all = [...root.querySelectorAll('.sc-stray')].map((el) => ({ midi: Number(el.dataset.midi), ...boxOf(el) }));
      const apart = (a, b) => a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;
      return {
        midis: all.map(({ midi }) => midi).sort((a, b) => a - b),
        out: all.filter((one) => one.l < own.l - 0.5 || one.t < own.t || one.b > own.b).map(({ midi }) => midi),
        close: all.filter((one, i) => blocks.some((block) => !apart(one, block)) || all.slice(0, i).some((other) => !apart(one, other)))
          .map(({ midi }) => midi),
      };
    });
    for (const [hands, wrong] of [
      ['both', [69, 70]], ['both', [68, 69]], ['both', [69, 70, 72]], ['both', [43, 45]], ['both', [57, 59, 60, 62]], ['both', [21, 108]],
      ['right', [21, 45]], ['left', [88, 100]], ['left', [101, 108]], ['left', [21, 22]], ['right', [22, 106]],
    ]) {
      await look(hands, wrong);
      assert.deepEqual(await boxes(), { midis: wrong, out: [], close: [] }, `${hands}: ${wrong}`);
    }
    assert.deepEqual(problems, []);
    // As long as the verdict stands, and no longer.
    const gone = await page.evaluate(() => {
      window.sheet.show({ practice: { step: 60 } });
      return window.sheet.root.querySelectorAll('.sc-strays path').length;
    });
    assert.equal(gone, 0);
  } finally {
    await context.close();
  }
});

test('a wrong key far over or under the staff is written octaves nearer, and a figure says how many', async () => {
  // The song goes so high that beside two of its bars every key of the piano has its place over the staff; the piece does not.
  for (const [room, hands, piece] of [[LEFT, 'left'], [{ w: 701, h: 220, like: 10 }, 'both', 'tied']]) {
    const { context, page } = await openSheet(room);
    try {
      // The top line of the bass staff is A3. A0 belongs twenty-one steps under it, half a space each, and C8 thirty over it, which
      // is nearer to the other staff where that is there: its top line is F5.
      for (const [midi, line, belongs, side] of [
        [36, 'last', 6, 1], [21, 'last', 10.5, 1], [108, 'first', hands === 'both' ? -9 : -15, -1],
      ]) {
        const { y, digits, out } = await page.evaluate(({ hands: played, piece: name, midi: key, line: staff, side: way }) => {
          const { show, root, boxOf, chartOf } = window.sheet;
          const step = chartOf(name, played).steps.findIndex(({ bar }) => bar === 6);
          show({ hands: played, piece: name, practice: { step, verdict: { kind: 'wrong', wrong: [key] } } });
          const { space } = window.sheet.rules.grid;
          const own = boxOf(root);
          const front = [...root.querySelectorAll('.sc-line.on')].find((el) => el.contains(root.querySelector('.sc-no.on')));
          const lines = [...front.querySelector('.sc-staff').getAttribute('d').matchAll(/M[-\d.]+ ([\d.]+)V([\d.]+)/g)];
          const [, a, b] = lines[staff === 'last' ? lines.length - 5 : 0];
          const top = boxOf(front).t + (Number(a) + Number(b)) / 2;
          const cross = boxOf(root.querySelector('.sc-no-key'));
          const path = root.querySelector('.sc-stray > g path'); // its head in the middle, a figure a space and a half over or under it
          const place = path.getScreenCTM();
          const found = [];
          for (let i = 0; i < 160; i++) {
            const [across, down] = [(i % 40) / 20 - 0.95, 1.5 + Math.floor(i / 40) / 10];
            const point = new DOMPoint(place.e + across * space, cross.y + way * down * space).matrixTransform(place.inverse());
            if (path.isPointInFill(point)) found.push(across);
          }
          const wide = found.length ? Math.max(...found) - Math.min(...found) : 0;
          const ink = boxOf(root.querySelector('.sc-stray'));
          return { y: (cross.y - top) / space, digits: wide ? 1 + (wide > 1) : 0, out: ink.t < own.t || ink.b > own.b || ink.l < own.l };
        }, { hands, piece, midi, line, side });
        const octaves = (side * (belongs - y)) / 3.5;
        const where = `${midi} in ${room.w}x${room.h}: ${y.toFixed(1)} spaces under the top line in place of ${belongs}`;
        assert.equal(out, false, where);
        assert.ok(Math.abs(octaves - Math.round(octaves)) < 0.02 && (midi === 36 ? octaves < 0.1 : octaves > 0.9), where);
        assert.equal(digits, [0, 1, 2, 2, 2, 2][Math.round(octaves)], `8, or 15 and more, on the side it comes from: ${where}`);
      }
    } finally {
      await context.close();
    }
  }
});

test('the names of the chords: over the note they come with, on one line, none cut off, none in the way of another', async () => {
  const small = { w: 360, h: 415, like: 10 };
  // No name of the song is too long for the end of its row. This piece has a harmony with a long name on the last eighth of every other
  // bar: where a bar has the row to itself there is no room for it, and it stands over the next one.
  const late = {
    key: [-5, false], R: 'Db5:24 F5:24 Ab5:24 F5:12 Gb5:12 '.repeat(8), L: 'Db3:48 Ab3:48 '.repeat(8),
    chords: [0, 2, 4, 6].flatMap((bar) => [[bar * 1920, 'Db'], [bar * 1920 + 1680, 'Gbmaj7']]),
  };
  for (const [room, names, piece] of [
    [UNDER, 'letters'], [UNDER, 'solfege'], [BESIDE, 'solfege'], [small, 'solfege'], [LAPTOP, 'letters'], [small, 'solfege', late],
  ]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const { bad, seen, sizes } = await page.evaluate(({ names: naming, piece: written }) => {
        const { show, tools, own, cells, front, boxOf, root } = window.sheet;
        const chart = written ? own.chartOf(written) : tools.chart('both');
        const wrongs = [];
        let count = 0;
        const all = new Set();
        const edge = boxOf(root).r;
        for (const { number: bar } of chart.bars) {
          const step = chart.steps.findIndex((one) => one.bar === bar);
          if (step < 0) continue;
          show({ chart, settings: { chordNames: true, names: naming }, practice: { step } });
          const { chord } = window.sheet.rules.grid;
          all.add(chord);
          const labels = [...front(cells()[0]).querySelectorAll('.sc-lab')].map((el) => ({ el, text: el.textContent, b: boxOf(el) }));
          labels.sort((a, b) => a.b.l - b.b.l);
          labels.forEach(({ el, text, b }, i) => {
            if (el.classList.contains('sc-chord')) {
              count += 1;
              const high = boxOf(el.firstElementChild).h;
              if (high > 1.3 * chord || b.r > edge + 1) wrongs.push(`bar ${bar}: "${text}" is ${high} px high, ${b.r} of ${edge}`);
              if (parseFloat(getComputedStyle(el).fontSize) !== chord) wrongs.push(`bar ${bar}: "${text}" is not ${chord} px`);
            }
            if (i && labels[i - 1].b.r > b.l) wrongs.push(`bar ${bar}: "${labels[i - 1].text}" runs into "${text}"`);
          });
        }
        return { bad: wrongs, seen: count, sizes: [...all] };
      }, { names, piece });
      assert.deepEqual([bad, problems], [[], []], `${room.w}x${room.h}, ${names}`);
      assert.ok(piece ? seen === 8 : seen > 80, `${room.w}x${room.h}: ${seen} names`);
      assert.ok(sizes.length === 1 && [20, 25].includes(sizes[0]), `${sizes} px`);
    } finally {
      await context.close();
    }
  }
});

test('the letter and the number of a bar that has the sheet to itself stand on its bar line, and in the sheet', async () => {
  // The song has five signs at its head, the other piece none, and notes so small that its clefs are narrower than half a label.
  const [small, smaller] = [{ w: 340, h: 260, like: 10 }, { w: 300, h: 140, like: 10 }];
  for (const [room, piece, text] of [[small, undefined, /^[B-Z]\d+$/], [smaller, 'high', /^A1$/]]) {
    const { context, page, problems } = await openSheet(room);
    try {
      const seen = await page.evaluate((name) => {
        const { show, root, cells, boxOf, tools: { chart } } = window.sheet;
        show({ piece: name, practice: { step: name ? 0 : chart('both').sections[2].firstStep } });
        const label = root.querySelector('.sc-lab.over');
        return { text: label.textContent, label: boxOf(label), sheet: boxOf(root), line: boxOf(cells()[0]).l };
      }, piece);
      const where = JSON.stringify(seen);
      assert.match(seen.text, text, where);
      assert.ok(seen.label.l >= seen.sheet.l + 0.5, where);
      const off = seen.label.x - seen.line;
      assert.ok(piece ? off > 0 && off < 8 : Math.abs(off) <= 1, where);
      assert.deepEqual(problems, []);
    } finally {
      await context.close();
    }
  }
});

test('the lines of the staves are whole px of the screen thick and equally far apart, whatever the screen', async () => {
  for (const scale of [1, 1.25, 1.5, 2, 2.625, 3]) {
    for (const room of [BESIDE, UNDER]) {
      const { context, page } = await openSheet(room, { scale });
      try {
        const paths = await page.evaluate(() => {
          window.sheet.show({ practice: { step: 60 } });
          return [...window.sheet.root.querySelectorAll('.sc-ink .sc-staff')].map((el) => el.getAttribute('d'));
        });
        for (const d of paths) {
          const rows = [...d.matchAll(/M[-\d.]+ ([\d.]+)V([\d.]+)/g)].map(([, a, b]) => [Number(a) * scale, Number(b) * scale]);
          assert.equal(rows.length, 10);
          for (const v of rows.flat()) assert.ok(Math.abs(v - Math.round(v)) < 0.01, `${scale}: a line begins or ends at ${v}`);
          for (const staff of [rows.slice(0, 5), rows.slice(5)]) {
            const gaps = staff.slice(1).map(([a], i) => Math.round(a - staff[i][0]));
            assert.equal(new Set(gaps).size, 1, `${scale}: ${gaps}`);
          }
        }
        const starts = await page.evaluate(() => {
          const { root, boxOf } = window.sheet;
          return [...root.querySelectorAll('.sc-line.on, .sc-head, .sc-due:not([hidden])')].map(boxOf).flatMap(({ l, t }) => [l, t]);
        });
        assert.ok(starts.every((v) => Math.abs(v - Math.round(v)) < 0.01), `${scale}: drawings begin at ${starts}`);
      } finally {
        await context.close();
      }
    }
  }
});

test('the clefs before a bar that is drawn smaller than the others are as small, and its staff goes on from theirs', async () => {
  const { context, page, problems } = await openSheet({ w: 844, h: 220, like: 10 });
  try {
    const seen = await page.evaluate(() => {
      const { show, own, root, cells, front } = window.sheet;
      const among = (bar, others) => `${`${others} `.repeat(20)}${bar}${` ${others}`.repeat(20)}`;
      const chart = own.chartOf({
        key: [2, false], R: among('C4+C5+C6+C7:96', 'C5:24 D5:24 E5:24 F5:24'), L: among('C1+C2+C3+C4:96', 'C3+G3:96'),
      });
      const lines = (el) => [...el.querySelector('.sc-staff').getAttribute('d').matchAll(/M[-\d.]+ ([\d.]+)V/g)].map(([, y]) => Number(y));
      return [0, 80].map((step) => { // the first step of all, and the only one in that bar
        show({ chart, practice: { step } });
        return { head: lines(root.querySelector('.sc-head')), bar: lines(front(cells()[0])) };
      });
    });
    for (const { head, bar } of seen) assert.deepEqual(head, bar, JSON.stringify(seen));
    const [usual, small] = seen.map(({ bar }) => bar[1] - bar[0]);
    assert.ok(small < usual, `${small} and ${usual} px between two lines`);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test('a tap on a bar asks for its first step, and only while play is held', async () => {
  const { context, page } = await openSheet(BESIDE, { touch: true });
  try {
    const bars = await page.evaluate(async () => {
      const { show, tools, root, boxOf, idle } = window.sheet;
      const { steps } = tools.chart('both');
      window.first = steps.findIndex((one) => one.bar === 20);
      window.second = steps.findIndex((one) => one.bar === 21);
      show({ practice: { step: window.first + 2, state: 'playing' } });
      await idle();
      return [...root.querySelectorAll('.sc-line.on .sc-bar')].map(boxOf);
    });
    assert.equal(bars.length, 2);
    const tapAt = async (box, share = 0.5) => {
      await page.touchscreen.tap(box.l + share * box.w, box.y);
      return page.evaluate(() => window.sheet.actions.splice(0));
    };
    const state = (name) => page.evaluate((to) => window.sheet.show({ practice: { step: window.first + 2, state: to } }), name);
    assert.deepEqual(await tapAt(bars[1]), [], 'while playing a tap is a hand that came near');
    await state('countin');
    assert.deepEqual(await tapAt(bars[1]), []);
    const { first, second } = await page.evaluate(() => ({ first: window.first, second: window.second }));
    for (const name of ['paused', 'ready', 'finished']) {
      await state(name);
      assert.deepEqual(await tapAt(bars[1]), [{ type: 'seek', step: second }], name);
      assert.deepEqual(await tapAt(bars[0]), [{ type: 'seek', step: first }], `${name}, on the block`);
      assert.deepEqual(await tapAt(bars[0], 0.02), [{ type: 'seek', step: first }], `${name}, at its edge`);
      assert.deepEqual(await tapAt({ ...bars[0], l: 0, w: 30 }), [], `${name}, on the clef`);
    }
  } finally {
    await context.close();
  }
});

test('in forced colours the sheet keeps the inks it is read by', async () => {
  const { context, page } = await openSheet(UNDER);
  try {
    const read = () => page.evaluate(() => {
      const { root } = window.sheet;
      const colourOf = (el, key = 'backgroundColor') => getComputedStyle(el)[key];
      const [right, left, line, ink] = ['.hand-R', '.hand-L', '.sc-now', '.sc-ink'].map((selector) => root.querySelector(selector));
      return [...[root, right, left, line].map((el) => colourOf(el)), colourOf(ink, 'fill')];
    });
    await page.evaluate(() => {
      const { show, tools } = window.sheet;
      show({ practice: { step: tools.chart('both').steps.findIndex((one) => one.bar === 6) } });
    });
    const usual = await read();
    await page.emulateMedia({ forcedColors: 'active' });
    assert.deepEqual(await read(), usual);
    assert.equal(new Set(usual).size, 5);
  } finally {
    await context.close();
  }
});

test('the first page is there at once, even where drawing takes long, and what cannot be shown yet is no error', async () => {
  const { context, page, problems } = await openSheet(LAPTOP);
  try {
    const seen = await page.evaluate(async () => {
      const { show, score, cells, front, numbers, root, idle } = window.sheet;
      score.update(null);
      score.update({ model: null, layout: null, display: null });
      score.frame({ songTime: 3 });
      const empty = root.querySelectorAll('.sc-line').length;
      // A machine on which every line takes longer than there is time for: the clock runs on by a second with every look at it.
      const { now } = performance;
      let extra = 0;
      const bars = () => cells().map((cell) => numbers(front(cell)).length);
      const slowly = (step) => {
        performance.now = () => now.call(performance) + 1000 * extra++;
        show({ practice: { step } });
        performance.now = now;
        return bars();
      };
      const first = slowly(60);
      const ready = [await idle(), bars()];
      // Somewhere else is chosen, and once more, while the rows of the place before are still being drawn.
      show({ practice: { step: 60 } });
      const second = [slowly(200), slowly(400)];
      return { empty, first, ready, second, then: [await idle(), bars()] };
    });
    assert.equal(seen.empty, 0);
    assert.deepEqual(seen.first, [3, 0], 'the row play is in is drawn, whatever it takes');
    assert.deepEqual(seen.second, [[3, 0], [3, 0]]);
    for (const [frames, bars] of [seen.ready, seen.then]) {
      assert.ok(frames >= 0, 'the others follow, and the one that is turned next');
      assert.deepEqual(bars, [3, 3]);
    }
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

test('destroy: nothing is left, and nothing happens any more', async () => {
  const { context, page, problems } = await openSheet(UNDER, { touch: true });
  try {
    const seen = await page.evaluate(async () => {
      const { show, score, root, actions, frame } = window.sheet;
      show({ practice: { step: 60, state: 'paused' } }); // the next line is being drawn
      score.destroy();
      const left = [root.childElementCount, [...root.attributes].map((one) => one.name).filter((name) => name.startsWith('data-'))];
      for (let i = 0; i < 30; i++) await frame();
      score.update({});
      score.frame({ songTime: 1 });
      score.destroy();
      root.click();
      return { left, after: root.childElementCount, actions: actions.length };
    });
    assert.deepEqual(seen, { left: [0, []], after: 0, actions: 0 });
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
});

// ------------------------------------------------------------------------------------------- what it costs

// RUNS IN THE PAGE. The script of every step, the best of a few rounds: whatever else the machine is doing can only add to a time.
async function timeSteps({ from, count, rounds }) {
  const { show, tools, frame, score } = window.sheet;
  const chart = tools.chart('both');
  const best = { plain: new Map(), turn: new Map(), slice: new Map(), frame: new Map() };
  const less = (kind, id, took) => best[kind].set(id, Math.min(best[kind].get(id) ?? Infinity, took));
  const idle = window.requestIdleCallback.bind(window);
  let at = '';
  let nth = 0;
  window.requestIdleCallback = (work, options) => idle((deadline) => {
    const begun = performance.now();
    work(deadline);
    less('slice', `${at} ${nth++}`, performance.now() - begun);
  }, options);
  for (let round = 0; round < rounds; round++) {
    show({ practice: { step: from - 40 } });
    let { page } = window.sheet;
    for (let i = 0; i < count; i++) {
      const model = { practice: { step: from + i } };
      const begun = performance.now();
      show(model);
      const took = performance.now() - begun;
      at = `step ${i}`;
      nth = 0;
      less(page.lines.every((line, k) => line === window.sheet.page.lines[k]) ? 'plain' : 'turn', i, took);
      ({ page } = window.sheet);
      for (let k = 0; k < 4; k++) await frame();
    }
    show({ settings: { mode: 'along' }, practice: { step: from } });
    for (let i = 0; i < 60; i++) {
      const begun = performance.now();
      score.frame({ songTime: chart.steps[from].time - 0.3 + i / 200 });
      less('frame', i, performance.now() - begun);
    }
  }
  window.requestIdleCallback = idle;
  const of = (map) => {
    const sorted = [...map.values()].sort((a, b) => a - b).map((value) => Math.round(value * 100) / 100);
    const n = sorted.length;
    return { n, median: sorted[n >> 1], p90: sorted[Math.floor(0.9 * n)], most: sorted[n - 1] };
  };
  return Object.fromEntries(Object.entries(best).map(([kind, map]) => [kind, of(map)]));
}

test('what a step, a turn and a frame cost on a phone with the processor slowed down four times', async (t) => {
  const { context, page, problems } = await openSheet(UNDER, { scale: 3 });
  try {
    await page.evaluate(timeSteps, { from: 80, count: 40, rounds: 1 }); // so that what is measured is the work and not its compiling
    const fast = await page.evaluate(timeSteps, { from: 80, count: 40, rounds: 3 });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    let slow;
    try {
      slow = await page.evaluate(timeSteps, { from: 80, count: 40, rounds: 3 });
    } finally {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    }
    // The slow-down is made by a second thread that has to be run as often as this one. On a machine with more to do than it has
    // processors it is not: then four times the time at full speed counts.
    const load = os.loadavg()[0];
    const crowded = load > os.availableParallelism();
    const told = [];
    const limits = {
      plain: ['a step', 3], turn: ['a step that turns a line', 12], slice: ['a slice of drawing ahead', 12], frame: ['a frame', 1],
    };
    for (const [kind, [what, limit]] of Object.entries(limits)) {
      const times = [4 * fast[kind].median, slow[kind].median];
      const { p90, most, n } = slow[kind];
      told.push(`${what} ${times.map((ms) => ms.toFixed(1)).join(' or ')} ms (p90 ${p90}, most ${most}, n ${n})`);
      assert.ok(fast[kind].n > 2, `${what}: ${fast[kind].n} measured`);
      assert.ok(times[0] < limit, `${what} takes ${times[0]} ms, four times its median at full speed`);
      assert.ok(times[1] < limit || crowded, `${what} takes ${times[1]} ms at four times slower, at a load of ${load.toFixed(1)}`);
    }
    assert.deepEqual(problems, []);
    t.diagnostic(`390x595, four times the median at full speed or that when slowed down, load ${load.toFixed(1)}: ${told.join('; ')}`);
  } finally {
    await context.close();
  }
});
