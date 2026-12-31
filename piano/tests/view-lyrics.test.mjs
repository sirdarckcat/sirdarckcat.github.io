// The words of the song under the music (view-lyrics.js).
//
// Where rows begin and which syllable is sung when is arithmetic, and tested in lyric-rows.test.mjs. Here the part is looked at in a
// real browser (Chromium, through Playwright), in the real view: every fixture of models-lyrics.js at the sizes people use, a walk
// through the song step by step and by the clock with an eye on what must not move, how a line comes to the first place, words in any
// script and with anything in them, what a step costs, and the switch in the menu.
// Run with: node --test piano/tests/view-lyrics.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { looksOf } from '../view-lyrics.js';
import { checkModel } from './fixtures/fake-view.js';
import { fixtureTools } from './fixtures/models.js';
import { fixtures, LYRICS_FIXTURE_NAMES } from './fixtures/models-lyrics.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Phones both ways up, with and without the browser's bars, tablets, laptops, and one that is none of these.
const SIZES = ['360x640', '390x664', '390x844', '740x360', '844x390', '768x1024', '1024x768', '1280x720', '1440x900', '433x777'];
const sizeOf = (text) => text.split('x').map(Number);

// ------------------------------------------------------------------------------------------- without a browser

test('the fixtures of models-lyrics.js are sound and show the states they are named for', () => {
  const tools = fixtureTools(songFrom(readFileSync(SONG_FILE)));
  const all = fixtures(tools);
  assert.deepEqual(Object.keys(all), [...LYRICS_FIXTURE_NAMES]);
  for (const [name, { model, before: way = [] }] of Object.entries(all)) {
    for (const one of [...way, model]) assert.deepEqual(checkModel(one), [], name);
  }
  const at = (name) => {
    const { chart, practice } = all[name].model;
    const now = chart.lyrics.filter((one) => one.on && one.step === practice.step);
    const sung = chart.lyrics.filter((one) => one.step < practice.step);
    return { chart, practice, now, last: sung[sung.length - 1], step: chart.steps[practice.step] };
  };
  for (const name of ['both', 'right', 'along', 'listen-paused']) assert.deepEqual(at(name).now.map(({ text }) => text), ['mi'], name);
  assert.deepEqual([at('between').now, at('between').last.joins], [[], false]);
  assert.deepEqual([at('within').now, at('within').last.joins], [[], true]);
  assert.equal(at('left').now.length, 1);
  assert.equal(at('together').now.length, 2);
  assert.ok(at('before').chart.lyrics[0].step > at('before').practice.step);
  assert.ok(at('rest').chart.lyrics.every(({ tick }) => Math.abs(tick - at('rest').step.tick) > 1920), 'nobody sings for a bar');
  for (const name of ['loop-end', 'loop-round', 'loop-short']) assert.ok(all[name].model.settings.loop, name);
  assert.ok(at('long-syllable').now[0].text.length > 50 && at('whole-lines').now[0].text.includes(' '));
  assert.deepEqual([all.none.model.chart.lyrics.length, all.off.model.settings.lyrics], [0, false]);
});

test('the module touches nothing when it is imported, measures nothing in the document, and makes markup of nothing', () => {
  const text = readFileSync(path.join(pianoDir, 'view-lyrics.js'), 'utf8');
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const measuring = ['getBoundingClientRect', 'offsetWidth', 'offsetHeight', 'clientWidth', 'scrollWidth', 'getClientRects'];
  const markup = ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'Html('];
  for (const word of [...measuring, ...markup, 'fetch(', 'localStorage', 'aria-live']) assert.ok(!code.includes(word), word);
  assert.doesNotMatch(code, /^(?:document|window|globalThis)\b/m);
});

test('looksOf: what is sung now is on the block, what was sung before is paler, and else a line stands where the words are', () => {
  // Four words, the third of two syllables.
  const row = { from: 4, to: 8, number: null, pieces: [4, 5, 6, 7, 8].map((i) => ({ from: i, to: i, text: 'la', blank: i !== 6 })) };
  assert.deepEqual(looksOf(row, { from: 4, to: 5 }), ['on', '', '', '', '']);
  assert.deepEqual(looksOf(row, { from: 6, to: 7 }), ['sung', 'sung', 'on', '', '']);
  assert.deepEqual(looksOf(row, { from: 6, to: 8 }), ['sung', 'sung', 'on', 'on', '']);
  assert.deepEqual(looksOf(row, { from: 8, to: 9 }), ['sung', 'sung', 'sung', 'sung', 'on']);
  assert.deepEqual(looksOf(row, { from: 4, to: 4 }), ['at', '', '', '', '']);
  assert.deepEqual(looksOf(row, { from: 7, to: 7 }), ['sung', 'sung', 'sung', 'at', '']);
  assert.deepEqual(looksOf(row, { from: 9, to: 9 }), ['sung', 'sung', 'sung', 'sung', 'sung end'], 'behind the last word of all');
  assert.deepEqual(looksOf(row, { from: 0, to: 0 }), ['at', '', '', '', ''], 'words that are still far off');
  // The row after the first, when what is sung now goes on in it, and when it does not.
  assert.deepEqual(looksOf(row, { from: 3, to: 5 }), ['on', '', '', '', '']);
  assert.deepEqual(looksOf(row, { from: 2, to: 4 }), ['', '', '', '', '']);
  // A word whose letters join is one piece: it is on the block from its first syllable until its last one has been sung.
  const pieces = [[0, 0], [1, 3], [4, 4]].map(([from, to]) => ({ from, to, text: 'la', blank: true }));
  const word = { from: 0, to: 4, number: null, pieces };
  const looks = [[1, 2], [2, 2], [2, 3], [3, 4], [4, 4]].map(([from, to]) => looksOf(word, { from, to }).join());
  assert.deepEqual(looks, ['sung,on,', 'sung,on,', 'sung,on,', 'sung,on,', 'sung,sung,at']);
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

/** Opens a fixture in a window of its own, and hands over the page with a reader in it. Whatever fails on the page fails the test. */
async function open(fixture, { size = '390x844', score = 'names', theme = 'light', motion = 'reduce', ...more } = {}, body) {
  const [width, height] = sizeOf(size);
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: motion, colorScheme: theme, ...more });
  try {
    const page = await context.newPage();
    await page.goto(`${server.url}/tests/views.html?fixture=lyrics:${fixture}&theme=${theme}&score=${score}`);
    await page.waitForFunction(() => Boolean(document.documentElement.dataset.ready), null, { timeout: 30000 });
    await page.evaluate(installReader);
    const result = await body(page);
    assert.deepEqual(await page.evaluate(() => [window.fixture.error, ...window.fixture.errors]), [null], `${fixture} at ${size}`);
    return result;
  } finally {
    await context.close();
  }
}

// RUNS IN THE PAGE. The band as it is seen, `window.reader`, and what leads the view.
function installReader() {
  const { fixture } = window;
  const { tools } = fixture;
  const root = document.querySelector('.part-lyrics');
  const view = root.querySelector('.ly-view');
  const box = (el) => {
    const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
    return { left, right, top, bottom, width, height };
  };
  const pieceOf = (el) => ({ text: el.textContent, look: el.className.replace(/^ly-s| begins| ends/g, '').trim(), ...box(el) });
  const rowOf = (el) => {
    const pieces = [...el.querySelectorAll('.ly-s')].map(pieceOf);
    const number = el.querySelector('.ly-no');
    return {
      el, pieces, number: number && number.textContent, text: el.textContent.slice(number ? number.textContent.length : 0), ...box(el),
      on: pieces.filter((piece) => piece.look === 'on').map((piece) => piece.text),
      at: pieces.findIndex((piece) => piece.look === 'at'),
      ended: pieces.some((piece) => piece.look === 'sung end'),
    };
  };
  window.reader = {
    root, view, box,
    isShown: () => !root.hidden && root.getClientRects().length > 0,
    // The rows in sight, in the order they are read. What is on its way out or in counts from half of it on.
    rows() {
      const sight = box(view);
      const all = [...view.querySelectorAll('.ly-row')].map(rowOf);
      return all.filter((row) => (row.top + row.bottom) / 2 > sight.top && (row.top + row.bottom) / 2 < sight.bottom);
    },
    said: () => [...root.querySelectorAll('p.vh')].map((el) => el.textContent),
    // A step of the song on show, or of another chart, with other settings.
    go(step, { practice = {}, settings = {}, chart = fixture.model.chart } = {}) {
      const { model } = fixture;
      fixture.show({
        ...model, chart, settings: { ...model.settings, ...settings }, practice: tools.practice(chart, { step, ...practice }),
      });
    },
  };
}

// RUNS IN THE PAGE. What is wrong with the band of the Model on show; [] where all is well.
async function faultsOfBand() {
  const { fixture, reader } = window;
  const { model, layout } = fixture;
  const { chart, settings, practice } = model;
  const faults = [];
  const wanted = settings.lyrics && chart.lyrics.length > 0;
  if (Boolean(layout.lyrics) !== wanted) return [`the Layout has ${layout.lyrics ? 'a' : 'no'} band`];
  if (reader.isShown() !== wanted) return [`the band is ${wanted ? 'not ' : ''}shown`];
  if (!wanted) return [];
  const { x, y, w, h, rows: high, cols, size, row: tall } = layout.lyrics;
  const root = reader.box(reader.root);
  const near = (a, b, by = 0.6) => Math.abs(a - b) <= by;
  if (![[root.left, x], [root.top, y], [root.width, w], [root.height, h]].every(([a, b]) => near(a, b))) faults.push('not in its place');
  if (reader.root.scrollWidth > w || reader.root.scrollHeight > h) faults.push('something reaches out of it');
  const { lyrics, by, since } = (await import('/lyric-rows.js')).sungIn(chart, practice.range, settings.loop);
  const seen = reader.rows();
  if (!seen.length || seen.length > high * cols) faults.push(`${seen.length} rows in ${high} x ${cols} places`);
  const isRight = getComputedStyle(reader.view).direction === 'rtl';
  const place = (w - 2 * layout.margin - (cols - 1) * 24) / cols;
  seen.forEach((row, i) => {
    const name = `row ${i + 1} "${row.text}"`;
    const col = isRight ? cols - 1 - (i % cols) : i % cols;
    const left = layout.margin + col * (place + 24);
    if (!near(row.left, left, 1) || !near(row.width, place, 1)) faults.push(`${name} is not in its place`);
    if (!near(row.height, tall) || row.top < root.top - 0.1 || row.bottom > root.bottom + 0.1) faults.push(`${name} is cut`);
    const style = getComputedStyle(row.el);
    if (parseFloat(style.fontSize) !== size || size < 25 || style.fontWeight < 600) faults.push(`${name} is set in ${style.fontSize}`);
    if (style.textTransform !== 'none' || style.fontStyle !== 'normal') faults.push(`${name} is dressed up`);
    for (const piece of row.pieces) {
      if (piece.left < row.left - 0.6 || piece.right > row.right + 0.6) faults.push(`"${piece.text}" of ${name} reaches out of its row`);
      if (!piece.text) faults.push(`${name} has an empty piece`);
    }
    if (row.number) {
      const no = reader.box(row.el.querySelector('.ly-no'));
      const label = reader.box(row.el.querySelector('.ly-no .lbl'));
      const words = Math.min(...row.pieces.map((piece) => piece.left));
      if (label.left < no.left + 2 || label.right > no.right - 2) faults.push(`the number of ${name} is wider than its box`);
      if (!isRight && no.right > words - 4) faults.push(`the number of ${name} touches its words`);
      if (no.top < row.top || no.bottom > row.bottom) faults.push(`the box of ${name} is taller than the row`);
    }
    // Every row is a stretch of the words, as they are written.
    const all = chart.lyrics.map(({ text, joins }) => (joins ? text : `${text} `)).join('').replace(/\s/g, '');
    if (!all.includes(row.text.replace(/\s/g, ''))) faults.push(`${name} is not in the song`);
  });
  // The syllables of the step, and nothing else, are on the block.
  if (settings.mode === 'follow' && practice.state !== 'finished') {
    const isNow = lyrics.map((one, i) => since[i] <= practice.step && by[i] >= practice.step);
    // The letters of an Arabic word hang together: it is on the block as a whole.
    const goesOn = (i) => i >= 0 && lyrics[i].joins && /\p{Script=Arabic}/u.test(lyrics[i].text);
    for (let i = 1; i < lyrics.length; i++) if (goesOn(i - 1)) isNow[i] ||= isNow[i - 1];
    for (let i = lyrics.length - 2; i >= 0; i--) if (goesOn(i)) isNow[i] ||= isNow[i + 1];
    const now = lyrics.filter((one, i) => isNow[i]).map(({ text }) => text).join('').replace(/\s/g, '');
    const on = seen.flatMap((row) => row.on).join('').replace(/\s/g, '');
    // A syllable that is wider than all the rows in sight is there as far as they go.
    const isFull = on && now.startsWith(on) && seen[seen.length - 1].pieces.pop().look === 'on';
    if (on !== now && !isFull) faults.push(`on the block "${on}" and not "${now}"`);
    const lines = seen.filter((row) => row.at >= 0 || row.ended).length;
    if (lines !== (now ? 0 : 1)) faults.push(`${lines} lines that say where the words are`);
    if (lines && seen[0].at < 0 && !seen[0].ended) faults.push('the line is not in the first row');
  }
  return faults;
}

// RUNS IN THE PAGE. Shows every fixture of the words in the window as it is, one after the other, and says what is wrong with each.
async function showAll(score) {
  const { fixture } = window;
  window.all ||= (await import('/tests/fixtures/models-lyrics.js')).fixtures(fixture.tools);
  fixture.view.layout(); // the window may have another size since the last time
  const found = [];
  let shown = 0;
  for (const [name, { model, before: way = [], songTime }] of Object.entries(window.all)) {
    const models = [...way, model].map((one) => ({ ...one, settings: { ...one.settings, score } }));
    models.forEach(fixture.show);
    if (score === 'staff' && !fixture.view.layout().score) {
      // A song that is not written down yet has its sheet a moment later.
      while (!fixture.view.layout().score) await new Promise((done) => setTimeout(done, 5));
      models.forEach(fixture.show);
    }
    if (songTime !== undefined) fixture.view.frame({ songTime });
    for (const fault of await window.faultsOfBand()) found.push(`${name}: ${fault}`);
    shown += 1;
  }
  return { shown, found };
}

for (const score of ['names', 'staff']) {
  test(`in the view, with ${score === 'names' ? 'the names of the notes' : 'sheet music'}: every fixture at every size`, async () => {
    await open('both', { size: SIZES[0], score }, async (page) => {
      await page.evaluate(`window.faultsOfBand = ${faultsOfBand}`);
      for (const size of SIZES) {
        const [width, height] = sizeOf(size);
        await page.setViewportSize({ width, height });
        const { shown, found } = await page.evaluate(showAll, score);
        assert.deepEqual([shown, found], [LYRICS_FIXTURE_NAMES.length, []], size);
      }
    });
  });
}

// RUNS IN THE PAGE. The part alone in a box, as the Layout of a window of w x h has it, and what it takes to lead it: window.band.
async function installBand({ w, h, score = 'names' }) {
  const [part, { buildChart }, { chartFacts }, { layoutFor }, { scoreFacts, scoreFor }, { singWords }] = await Promise.all([
    import('/view-lyrics.js'), import('/chart.js'), import('/view-data.js'), import('/view-layout.js'), import('/score-layout.js'),
    import('/tests/fixtures/models-lyrics.js'),
  ]);
  const { tools } = window.fixture;
  window.fixture.view.destroy();
  document.getElementById('view').remove();
  const root = document.createElement('div');
  root.className = 'part part-lyrics';
  document.body.append(root);
  const lyrics = part.createLyrics(root);
  const layouts = new Map();
  const layoutOf = (chart) => {
    if (!layouts.has(chart)) {
      const facts = { ...chartFacts(chart), screenKeys: false, names: 'letters', pause: true, lyrics: true };
      const staff = score === 'staff' ? { score, staff: scoreFacts(chart), scoreFor, chordNames: true } : {};
      layouts.set(chart, layoutFor(w, h, { ...facts, ...staff }));
    }
    return layouts.get(chart);
  };
  const box = (el) => {
    const { left, right, top, bottom, width } = el.getBoundingClientRect();
    return { left, right, top, bottom, width };
  };
  let model = null;
  let changes = [];
  const watcher = new MutationObserver((list) => changes.push(...list));
  watcher.observe(root, { subtree: true, childList: true, attributes: true, characterData: true, attributeOldValue: true });
  const ids = new WeakMap(); // of rows: the same number is the same element
  let count = 0;

  window.band = {
    tools, root, lyrics, layoutOf, box,
    charts: {
      both: tools.chart('both', 0, true),
      words: (words, bars = 0) => buildChart(singWords(tools.song, words, bars)),
    },
    // A step of a chart; the whole song is practised unless it is said otherwise.
    show(chart, step, { practice = {}, settings = {} } = {}) {
      const layout = layoutOf(chart);
      const { x, y, w: width, h: height, size, row } = layout.lyrics;
      root.style.cssText = `--x:${x}px;--y:${y}px;--w:${width}px;--h:${height}px;--lyric-size:${size}px;--lyric-row:${row}px;` +
        `--ly-width:${root.style.getPropertyValue('--ly-width')}`;
      const range = { from: 0, to: chart.steps.length - 1 };
      model = tools.model({ chart, settings, practice: tools.practice(chart, { step, range, ...practice }) });
      watcher.takeRecords();
      changes = [];
      lyrics.update({ model, layout });
    },
    // The same run goes on in another way: it is held, say.
    goOn(practice) {
      model = { ...model, practice: { ...model.practice, ...practice } };
      lyrics.update({ model, layout: layoutOf(model.chart) });
    },
    at(songTime) {
      watcher.takeRecords();
      changes = [];
      lyrics.frame({ songTime });
    },
    // What has changed in the document since the last call of show or at, in short.
    changed() {
      changes.push(...watcher.takeRecords());
      return changes.map(({ type, target, attributeName }) => (
        type === 'attributes' ? `${attributeName} of ${target.className.split(' ')[0]}` : `${type} of ${target.className}`
      ));
    },
    // The rows that are drawn, in order, each with its place in the band and its pieces; `first` is the one in the first place.
    rows() {
      const top = box(root.querySelector('.ly-view')).top;
      return [...root.querySelectorAll('.ly-row')].map((el) => {
        if (!ids.has(el)) ids.set(el, count += 1);
        const number = el.querySelector('.ly-no');
        const pieces = [...el.querySelectorAll('.ly-s')].map((piece) => {
          const { left, width } = box(piece);
          return { text: piece.textContent, look: piece.className.replace(/^ly-s| begins| ends/g, '').trim(), left, width };
        });
        const place = box(el);
        return {
          id: ids.get(el), top: Math.round((place.top - top) * 100) / 100, left: place.left, number: number && number.textContent,
          text: el.textContent.slice(number ? number.textContent.length : 0), pieces,
        };
      });
    },
    // The rows from the first place on, as short as can be: "Al-ready sung [now] to come", with a stroke for the thin line.
    said() {
      return this.rows().filter(({ top }) => top >= 0).map(({ number, pieces, text }) => {
        let rest = text;
        const words = pieces.map(({ text: piece, look }) => {
          const blank = rest.slice(0, rest.indexOf(piece));
          rest = rest.slice(blank.length + piece.length);
          const dots = piece.replace(/./gu, '.');
          return blank + ({ on: `[${piece}]`, sung: dots, at: `|${piece}`, 'sung end': `${dots}|` }[look] ?? piece);
        });
        return `${number ? `(${number}) ` : ''}${words.join('')}`;
      });
    },
    // The slide, as the browser has it under way.
    slides: () => root.querySelector('.ly-track').getAnimations(),
  };
}

/** Opens the part alone. */
const openBand = (size, body, options = {}) => open('both', options, async (page) => {
  const [w, h] = sizeOf(size);
  await page.evaluate(installBand, { w, h, ...options });
  return body(page);
});

for (const [size, score] of [['390x844', 'names'], ['740x360', 'names'], ['1024x768', 'staff']]) {
  test(`through the song at ${size}: the block is on what is sung with the step, and no letter moves until a row is done`, async () => {
    await openBand(size, async (page) => {
      const { faults, steps, turns, sung, silent } = await page.evaluate(() => {
        const { band } = window;
        const chart = band.charts.both;
        const { rows: high, cols, row: tall } = band.layoutOf(chart).lyrics;
        const faults = [];
        let last = null; // the rows as they stood with the step before
        let turns = 0;
        let silent = 0;
        const same = (a, b) => Math.abs(a - b) < 0.01;
        for (let step = 0; step < chart.steps.length; step++) {
          band.show(chart, step);
          const changed = band.changed();
          const rows = band.rows();
          const fault = (text) => faults.push(`step ${step}: ${text}`);
          const now = chart.lyrics.filter((one) => one.on && one.step === step).map(({ text }) => text);
          const on = rows.flatMap(({ pieces }) => pieces.filter(({ look }) => look === 'on').map(({ text }) => text));
          if (on.join() !== now.join()) fault(`on the block ${on}, sung ${now}`);
          if (!now.length) silent += 1;

          // The first row: all that was sung is paler, then the block or the line, then what is to come. The row after it is to come.
          const first = rows.find(({ top }) => top === 0);
          const looks = first.pieces.map(({ look }) => look || '-').join(' ');
          const rule = now.length ? /^(sung )*on( on)*( -)*$/ : /^((sung )*at( -)*|(sung )*sung end)$/;
          if (!rule.test(looks)) fault(`the first row looks like ${looks}`);
          for (const row of rows) {
            if (row !== first && row.top >= 0 && row.pieces.some(({ look }) => look)) fault(`"${row.text}" is still to come`);
          }

          // Rows that were there before are where they were, letter by letter, or have moved up by one row.
          const turned = last && last[last.findIndex(({ top }) => top === 0)].id !== first.id;
          for (const row of last ? rows : []) {
            const old = last.find(({ id }) => id === row.id);
            if (!old) continue;
            if (!same(row.left, old.left) || !same(row.top, old.top - (turned ? tall : 0))) fault(`"${row.text}" has moved`);
            if (row.pieces.some((piece, i) => !same(piece.left, old.pieces[i].left) || !same(piece.width, old.pieces[i].width))) {
              fault(`letters of "${row.text}" have moved`);
            }
          }
          if (document.querySelectorAll('.ly-line').length > high + 1) fault('more is drawn than what is in sight and the line that left');
          if (turned) {
            turns += 1;
            const [before, ahead] = last.filter(({ top }) => top >= 0);
            if (before.pieces.some(({ look }) => !/^(sung|on)/.test(look))) fault(`"${before.text}" was not done`);
            if (first.text !== ahead.text) fault(`"${first.text}" comes, and "${ahead.text}" was read ahead`);
            if (rows.filter(({ top }) => top >= 0).length > high * cols) fault('too many rows');
          } else if (last) {
            const others = changed.filter((one) => one !== 'class of ly-s');
            if (others.length) fault(`changed besides classes: ${others}`);
          }
          last = rows;
        }
        return { faults, steps: chart.steps.length, turns, silent, sung: chart.lyrics.length };
      });
      assert.deepEqual(faults.slice(0, 5), [], `${faults.length} faults`);
      // The longest line of the words has nine syllables, and hardly a row holds more than a line.
      assert.ok(turns > sung / 9 && silent > 100, `${steps} steps, ${turns} turns, ${sung} syllables, ${silent} steps without one`);
    }, { score });
  });
}

test('letters of two syllables that are set closer together, or joined in one sign, stand still while the block goes by', async () => {
  // Which letters those are depends on the lettering: in most an f and what comes after it, or an A or a T.
  const words = 'of-fer dif-fi-cult waf-fles, af-flu-ent self-ish of-ten ef-fort A-way To-day Va-ry Yo-yo Wa-ter';
  await openBand('390x844', async (page) => {
    const { moved, rows, seen } = await page.evaluate((text) => {
      const { band } = window;
      const chart = band.charts.words(text);
      const stood = new Map(); // where the letters of a row were when it came
      const moved = new Set();
      let seen = 0;
      const look = (step) => {
        band.show(chart, step);
        for (const { id, pieces, text: row } of band.rows()) {
          const now = pieces.map(({ left }) => left);
          if (!stood.has(id)) stood.set(id, now);
          if (stood.get(id).some((x, i) => Math.abs(x - now[i]) > 0.01)) moved.add(row);
          seen += 1;
        }
      };
      const last = chart.lyrics[60].step;
      for (let step = 0; step <= last; step += 1) look(step);
      for (let step = last; step >= 0; step -= 1) look(step);
      return { moved: [...moved], rows: stood.size, seen };
    }, words);
    assert.deepEqual(moved, []);
    assert.ok(rows > 15 && seen > 300, `${rows} rows, looked at ${seen} times`);
  });
});

// A song that says where its lines are, so that the rows are these in any lettering. Two rounds of it are twenty syllables.
const LINES = '|Red and green |blue and yel-low |black and white ';
const BESIDE = '740x360'; // here two lines stand beside each other

test('the next line comes to the first place from where it was read ahead, within a fifth of a second', async () => {
  for (const size of ['390x844', BESIDE]) {
    const { row, before: old, begin, end, slides, duration } = await openBand(size, (page) => page.evaluate((words) => {
      const { band } = window;
      const chart = band.charts.words(words);
      const step = chart.lyrics[2].step; // green
      const places = () => band.rows().map(({ text, top }) => `${text} ${top}`);
      band.show(chart, step);
      const before = places();
      band.show(chart, step + 1);
      const slides = band.slides();
      const { duration } = slides[0].effect.getComputedTiming();
      slides[0].pause();
      slides[0].currentTime = 0;
      const begin = places();
      slides[0].currentTime = duration - 0.001;
      const end = places();
      return { row: Math.round(band.layoutOf(chart).lyrics.row), before, begin, end, slides: slides.length, duration };
    }, LINES), { motion: 'no-preference' });
    assert.equal(slides, 1, size);
    assert.ok(duration > 0 && duration <= 200, `${size}: ${duration} ms`);
    const [red, blue, black] = ['Red and green', 'blue and yellow', 'black and white'];
    const at = (...rows) => rows.map(([text, top]) => `${text} ${top * row}`);
    if (size !== BESIDE) {
      assert.deepEqual(old, at([red, 0], [blue, 1]));
      assert.deepEqual(begin, at([red, 0], [blue, 1], [black, 2]), 'it begins where it was, and nothing jumps');
      assert.deepEqual(end, at([red, -1], [blue, 0], [black, 1]));
    } else {
      assert.deepEqual(old, at([red, 0], [blue, 0]));
      assert.deepEqual(begin, at([red, 0], [blue, 0], [blue, 1], [black, 1]));
      assert.deepEqual(end, at([red, -1], [blue, -1], [blue, 0], [black, 0]));
    }
  }
});

test('there is no slide where less motion is asked for, nor back, further on, or into another stretch or song', async () => {
  const walk = (page) => page.evaluate((words) => {
    const { band } = window;
    const chart = band.charts.words(words);
    const stepOf = (i) => chart.lyrics[i].step;
    const whole = { from: 0, to: chart.steps.length - 1 };
    const says = [];
    const go = (what, one, step, more) => {
      band.show(one, step, more);
      const moves = band.slides().length;
      for (const slide of band.slides()) slide.finish();
      says.push(`${what}: ${moves ? 'slides to' : 'is at'} ${band.said()[0]}`);
    };
    go('at first', chart, stepOf(2));
    go('next line', chart, stepOf(3));
    go('back', chart, stepOf(1));
    go('further on', chart, stepOf(8));
    go('within the line', chart, stepOf(9));
    go('next line', chart, stepOf(10));
    const loop = { practice: { range: { from: stepOf(3), to: stepOf(9) } }, settings: { loop: true } };
    go('last line of a loop', chart, stepOf(9), loop);
    go('round again', chart, stepOf(3), loop);
    go('another stretch', chart, stepOf(3), { practice: { range: { from: stepOf(3), to: whole.to } } });
    go('another song', band.charts.words('|One two three |four five six '), stepOf(3));
    return says;
  }, LINES);
  const still = [
    'at first: is at ... ... [green]', 'next line: is at [blue] and yellow', 'back: is at ... [and] green',
    'further on: is at ..... [and] white', 'within the line: is at ..... ... [white]', 'next line: is at [Red] and green',
    'last line of a loop: is at ..... ... [white]', 'round again: is at [blue] and yellow',
    'another stretch: is at [blue] and yellow', 'another song: is at [four] five six',
  ];
  assert.deepEqual(await openBand('390x844', walk), still);
  const moved = still.map((one) => one.replace(/^(next line|round again): is at/, '$1: slides to'));
  assert.deepEqual(await openBand('390x844', walk, { motion: 'no-preference' }), moved);
});

test('a line in one event that takes more rows than are in sight goes on through them while it is sung, a row at a time', async () => {
  // Fourteen words with one strike, nine strikes more until the next words, and those are in sight at once.
  const line = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen';
  const words = `|${line.replaceAll(' ', '_')} ~ ~ ~ ~ ~ ~ ~ ~ ~ |and_so_on ~ ~ `;
  for (const size of ['320x568', '640x360']) { // one row in sight, and two beside each other
    const { behind, walks } = await openBand(size, (page) => page.evaluate((text) => {
      const { band } = window;
      const chart = band.charts.words(text);
      const [now, next] = chart.lyrics;
      const walk = (moments, go) => {
        const seen = []; // the rows of the line, as they come into sight
        let jumps = 0;
        let first = null;
        for (const moment of moments) {
          go(moment);
          const moves = band.slides();
          for (const slide of moves) slide.finish();
          const said = band.said();
          if (first !== null && said[0] !== first && !moves.length) jumps += 1;
          [first] = said;
          for (const row of said) if (row.startsWith('[') && !seen.includes(row)) seen.push(row);
        }
        return { seen: seen.map((row) => row.slice(1, -1)).join(' '), jumps, first };
      };
      const steps = Array.from({ length: next.step - now.step }, (_, i) => now.step + i);
      const times = Array.from({ length: 200 }, (_, i) => now.time + ((next.time - now.time) * i) / 200);
      const bySteps = walk(steps, (step) => band.show(chart, step));
      band.show(chart, now.step, { settings: { mode: 'listen' } });
      const byClock = walk(times, (time) => band.at(time));
      band.show(chart, next.step);
      for (const slide of band.slides()) slide.finish();
      return { behind: band.said()[0], walks: { bySteps, byClock } };
    }, words), { motion: 'no-preference' });
    assert.equal(behind, '[and so on]', size);
    for (const [how, { seen, jumps, first }] of Object.entries(walks)) {
      assert.deepEqual([seen, jumps], [line, 0], `${how} at ${size}`);
      assert.notEqual(first, behind, `${how} at ${size}: nothing of the line is in sight at its end`);
    }
  }
});

test('at the end of a loop its first line is the next one, and at the end of what is played once there is none', async () => {
  for (const size of ['390x844', BESIDE]) {
    const said = await openBand(size, (page) => page.evaluate((words) => {
      const { band } = window;
      const chart = band.charts.words(words);
      const range = { from: chart.lyrics[3].step, to: chart.lyrics[9].step }; // the second line and the third
      const says = {};
      const go = (what, step, loop, practice = {}) => {
        band.show(chart, step, { practice: { range, ...practice }, settings: { loop } });
        says[what] = band.said();
      };
      go('last line of the loop', range.to, true);
      go('round again', range.from, true);
      go('last line, once', range.to, false);
      go('the end', range.to, false, { finished: true });
      // A loop of one line has that line before it all the time.
      band.show(chart, range.to, { practice: { range: { from: chart.lyrics[7].step, to: range.to } }, settings: { loop: true } });
      says['one line'] = band.said();
      return says;
    }, LINES));
    assert.deepEqual(said, {
      'last line of the loop': ['..... ... [white]', 'blue and yellow'],
      'round again': ['[blue] and yellow', 'black and white'],
      'last line, once': ['..... ... [white]'],
      'the end': ['..... ... .....|'],
      'one line': ['..... ... [white]', 'black and white'],
    }, size);
  }
});

test('where nothing is sung with the step a thin line stands where the words are, and the row is over with its last syllable', async () => {
  const said = await openBand('390x844', (page) => page.evaluate(() => {
    const { band } = window;
    // Ten strikes of the right hand, five of them sung.
    const chart = band.charts.words('|Red ~ yel-~-low ~ |blue ~ green ~ ');
    const strikes = chart.steps.filter((step) => step.notes.some((note) => note.hand === 'R')).slice(0, 9).map((step) => step.index);
    return strikes.map((step) => {
      band.show(chart, step, { practice: { range: { from: strikes[0], to: strikes[8] } } });
      return band.said().join(' / ');
    });
  }));
  assert.deepEqual(said, [
    '[Red] yellow / blue green', '... |yellow / blue green', '... [yel]low / blue green', '... ...|low / blue green',
    '... ...[low] / blue green', '|blue green', '[blue] green', '.... |green', '.... [green]',
  ]);
});

test('by the clock the block is on a syllable until the next one, and in a rest for as long as it is sung', async () => {
  const { said, times, clear } = await openBand('390x844', (page) => page.evaluate((words) => {
    const { band } = window;
    const chart = band.charts.words(`${words}~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ `);
    const settings = { mode: 'along' };
    band.show(chart, 0, { settings });
    const says = [];
    const go = (time) => {
      band.at(time);
      return band.said()[0];
    };
    const { lyrics } = chart;
    const times = lyrics.slice(0, 11).map(({ time }) => time);
    for (let i = 0; i < 9; i++) says.push(go(times[i] + 0.001), go(times[i + 1] - 0.01));
    says.push(go(times[9] + 0.001), go(times[9] + 0.7), go(times[9] + 1), go(times[10] - 0.01), go(times[10] + 0.001));
    // A frame that brings nothing new touches nothing.
    band.at(times[10] + 0.002);
    return { said: says, times, clear: band.changed().length };
  }, LINES));
  assert.ok(times.slice(1, 10).every((time, i) => time - times[i] < 1.2) && times[10] - times[9] > 1.2, 'a rest after the last line only');
  const each = [
    '[Red] and green', '... [and] green', '... ... [green]', '[blue] and yellow', '.... [and] yellow', '.... ... [yel]low',
    '.... ... ...[low]', '[black] and white', '..... [and] white',
  ];
  assert.deepEqual(said, [
    ...each.flatMap((one) => [one, one]), '..... ... [white]', '..... ... [white]', '|Red and green', '|Red and green', '[Red] and green',
  ]);
  assert.equal(clear, 0);
});

test('a count begins before the first syllable; held, play-along goes back to its step, and listening stays where it is', async () => {
  const said = await openBand('390x844', (page) => page.evaluate((words) => {
    const { band } = window;
    const chart = band.charts.words(words);
    const { lyrics, steps } = chart;
    const says = [];
    const say = (what) => says.push(`${what}: ${band.said()[0]}`);
    const show = (what, i, state, mode, more = {}) => {
      band.show(chart, lyrics[i].step, { practice: { state, ...more }, settings: { mode } });
      say(what);
    };
    const goOn = (what, practice) => {
      band.goOn(practice);
      say(what);
    };
    const at = (what, time) => {
      band.at(time);
      say(what);
    };
    show('ready', 3, 'ready', 'along');
    goOn('counted in', { state: 'countin', countIn: { beat: 0, of: 4, barBeat: 0 } });
    at('a beat before, where another line ends', lyrics[2].time + 0.01);
    at('its time', lyrics[3].time);
    goOn('playing', { state: 'playing', countIn: null });
    at('the clock is ahead of the step', lyrics[4].time + 0.01);
    goOn('held', { state: 'paused' });
    at('a clock that runs on is not heard', lyrics[6].time);
    show('listening', 3, 'playing', 'listen');
    at('by the clock', lyrics[5].time + 0.01);
    goOn('held there', { state: 'paused' });
    goOn('held and moved', { step: lyrics[8].step });
    show('following', 0, 'playing', 'follow');
    at('nobody asks the clock', lyrics[2].time);
    says.push(steps[lyrics[3].step].time === lyrics[3].time ? 'sung with the strike' : 'not sung with the strike');
    return says;
  }, LINES));
  assert.deepEqual(said, [
    'ready: [blue] and yellow', 'counted in: |blue and yellow', 'a beat before, where another line ends: |blue and yellow',
    'its time: [blue] and yellow', 'playing: [blue] and yellow', 'the clock is ahead of the step: .... [and] yellow',
    'held: [blue] and yellow', 'a clock that runs on is not heard: [blue] and yellow', 'listening: [blue] and yellow',
    'by the clock: .... ... [yel]low', 'held there: .... ... [yel]low', 'held and moved: ..... [and] white',
    'following: [Red] and green', 'nobody asks the clock: [Red] and green', 'sung with the strike',
  ]);
});

test('after a long rest a row has the number of its bar in front, and who has the page read out finds both lines as text', async () => {
  const { said, spoken, number, role, live, hidden } = await openBand('390x844', (page) => page.evaluate((words) => {
    const { band } = window;
    const chart = band.charts.words(words, 6);
    const spoken = [];
    const said = [];
    for (const step of [0, chart.lyrics[0].step, chart.lyrics[3].step]) {
      band.show(chart, step);
      said.push(band.said());
      spoken.push([...band.root.querySelectorAll('p.vh')].map((el) => el.textContent));
    }
    const { root } = band;
    const { number } = chart.bars.filter((bar) => bar.tick <= chart.lyrics[0].tick).pop();
    return {
      said, spoken, number, role: ['role', 'aria-label', 'translate'].map((name) => root.getAttribute(name)),
      live: document.querySelectorAll('[aria-live], [role=status], [role=alert], [role=log]').length,
      hidden: [...root.children].filter((el) => !el.matches('.vh')).every((el) => el.getAttribute('aria-hidden') === 'true'),
    };
  }, LINES));
  assert.ok(number > 5);
  assert.deepEqual(said, [
    [`(${number}) |Red and green`, 'blue and yellow'], [`(${number}) [Red] and green`, 'blue and yellow'],
    ['[blue] and yellow', 'black and white'],
  ]);
  const first = [`Bar ${number}: Red and green`, 'blue and yellow'];
  assert.deepEqual(spoken, [first, first, ['blue and yellow', 'black and white']]);
  assert.deepEqual([role, live, hidden], [['group', 'Lyrics', 'no'], 0, true], 'nothing is announced: it would talk over the piano');
});

test('whatever a file has for words is text: no markup of it, every script from its own side, letters that join in one piece', async () => {
  const look = (page) => page.evaluate(() => {
    const [row] = window.reader.rows();
    const at = row.pieces.map(({ left, right }) => (left + right) / 2);
    const goes = (sign) => at.every((x, i) => i === 0 || sign * (x - at[i - 1]) > 0);
    return {
      text: row.text, pieces: row.pieces.map(({ text }) => text), dir: row.el.dir, direction: getComputedStyle(row.el).direction,
      order: goes(1) ? 'to the right' : goes(-1) ? 'to the left' : 'mixed',
      side: Math.min(...row.pieces.map(({ left }) => left)) - row.left < 1 ? 'left' : 'right',
      tags: [...new Set([...row.el.querySelectorAll('*')].map((el) => el.tagName))].join(),
    };
  });
  const signs = await open('signs', {}, look);
  assert.deepEqual([signs.text.split(' ')[0], signs.tags, signs.dir], ['<b>la</b>', 'SPAN', 'auto']);
  assert.ok(signs.text.includes('&amp;'), signs.text);
  const hebrew = await open('hebrew', {}, look);
  assert.deepEqual([hebrew.direction, hebrew.order, hebrew.side], ['rtl', 'to the left', 'right']);
  const arabic = await open('arabic', {}, look);
  assert.deepEqual([arabic.direction, arabic.order, arabic.side], ['rtl', 'to the left', 'right']);
  assert.ok(arabic.pieces.every((piece) => arabic.text.split(' ').includes(piece)), 'an Arabic word is written as a whole');
  const chinese = await open('chinese', {}, look);
  assert.deepEqual([chinese.direction, chinese.order, chinese.side, /\s/.test(chinese.text)], ['ltr', 'to the right', 'left', false]);
  // Beside each other the first of two lines is the one on the side where one begins to read.
  const isNow = (page) => page.evaluate(() => (
    window.reader.rows().sort((a, b) => a.left - b.left).map((row) => row.on.length > 0) // from left to right
  ));
  assert.deepEqual(await open('hebrew', { size: BESIDE }, isNow), [false, true]);
  assert.deepEqual(await open('both', { size: BESIDE }, isNow), [true, false]);
});

test('the block is ink with letters of the paper, light and dark, also where the system forces its colours; it takes no room', async () => {
  for (const theme of ['light', 'dark']) {
    for (const forcedColors of ['none', 'active']) {
      const seen = await open('both', { theme, forcedColors }, (page) => page.evaluate(() => {
        const { root } = window.reader;
        const token = (name) => {
          const el = document.createElement('i');
          el.style.cssText = `forced-color-adjust:none;color:var(${name})`;
          root.append(el);
          const { color } = getComputedStyle(el);
          el.remove();
          return color;
        };
        const colour = (selector, what = 'color', part = null) => getComputedStyle(root.querySelector(selector), part)[what];
        const [ink, sheet, hair] = ['--ink', '--sheet', '--hair'].map(token);
        const names = new Map([[ink, 'ink'], [sheet, 'paper'], [hair, 'pale']]);
        const under = getComputedStyle(root.querySelector('.on'), '::before');
        return {
          paper: names.get(getComputedStyle(root).backgroundColor), block: names.get(colour('.on', 'backgroundColor', '::before')),
          on: names.get(colour('.on')), sung: names.get(colour('.sung')), coming: names.get(colour('.ly-s:not(.on, .sung)')),
          under: [under.position, under.zIndex], hands: [ink, sheet, hair].some((one) => [token('--rh'), token('--lh')].includes(one)),
        };
      }));
      const wanted = { paper: 'paper', block: 'ink', on: 'paper', sung: 'pale', coming: 'ink', under: ['absolute', '-1'], hands: false };
      assert.deepEqual(seen, wanted, `${theme}, colours forced: ${forcedColors}`);
    }
  }
});

test('where the rows begin is worked out once for a stretch and a width: on a step nothing is measured', async () => {
  const counts = await openBand('390x844', (page) => page.evaluate(() => {
    const { band } = window;
    const { both } = band.charts;
    let count = 0;
    const { measureText } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.measureText = function (text) {
      count += 1;
      return measureText.call(this, text);
    };
    const counts = [];
    const go = (...args) => {
      count = 0;
      band.show(...args);
      counts.push(count > 0);
    };
    const { firstStep: from, lastStep: to } = both.sections[1];
    go(both, 0);
    go(both, 1);
    go(both, 200, { practice: { state: 'paused' } });
    go(both, from, { practice: { range: { from, to } } });
    go(both, from + 1, { practice: { range: { from, to } } });
    go(both, from + 1, { practice: { range: { from, to } }, settings: { loop: true } });
    return counts;
  }));
  assert.deepEqual(counts, [true, false, false, true, false, true]);
});

test('without words, or with the switch off, there is no band; switched on in the middle of play it shows what is sung now', async () => {
  const seen = await open('along', {}, (page) => page.evaluate(() => {
    const { fixture, reader } = window;
    const { model, tools, view } = fixture;
    const { chart } = model;
    const seen = [];
    const look = (what) => {
      const on = reader.isShown() ? reader.rows()[0].on.join() : 'no band';
      seen.push(`${what}: ${on}, ${view.layout().lyrics ? 'with' : 'without'} a place in the Layout`);
    };
    const at = chart.lyrics.findIndex(({ step }) => step === model.practice.step);
    const show = (more, one = chart) => fixture.show({
      ...model, settings: { ...model.settings, ...more }, chart: one, practice: { ...model.practice, step: model.practice.step },
    });
    const run = (syllables) => view.frame({ songTime: chart.lyrics[at + syllables].time + 0.01 });
    look('as it opens');
    run(1);
    look('the clock goes on');
    show({ lyrics: false });
    run(2);
    look('off, and it goes on');
    show({ lyrics: true });
    look('on again');
    show({}, tools.chart('both'));
    look('another song');
    return seen;
  }));
  assert.deepEqual(seen, [
    'as it opens: mi, with a place in the Layout', 'the clock goes on: ous, with a place in the Layout',
    'off, and it goes on: no band, without a place in the Layout', 'on again: Ban, with a place in the Layout',
    'another song: no band, without a place in the Layout',
  ]);
});

test('a section or bars in which nobody sings have no band: its place belongs to the keys, and the menu says why', async () => {
  // Nobody sings in the first bars of this song, up to the upbeat of the fifth.
  const { stands, says } = await open('before', { size: '1280x720' }, (page) => page.evaluate(() => {
    const { model, tools, view, show } = window.fixture;
    const { chart } = model;
    const sings = chart.lyrics[0].step;
    const stands = {};
    const says = {};
    const look = (what, range, step, song = chart) => {
      const practice = { ...model.practice, range, step };
      show({ ...model, chart: song, practice, menu: tools.menu(song, practice) });
      const { lyrics, panels } = view.layout();
      stands[what] = [window.reader.isShown(), Boolean(lyrics), panels[0].rect.h];
      says[what] = document.querySelector('.part-menu [data-id="sw-lyrics"]').innerText.split('\n')[1];
      show({ ...model, chart: song, practice, menu: { ...tools.menu(song, practice), open: false } });
    };
    look('the whole song', { from: 0, to: chart.steps.length - 1 }, 3);
    look('the bars before', { from: 0, to: sings - 1 }, 3);
    look('the first of those bars', { from: 0, to: tools.stepIn(chart, 2) - 1 }, 0);
    look('bars that are sung', { from: sings, to: tools.stepIn(chart, 7) - 1 }, sings);
    look('a song without words', { from: 0, to: sings - 1 }, 3, tools.chart('both'));
    return { stands, says };
  }));
  const [, , keys] = stands['a song without words'];
  const [, , less] = stands['the whole song'];
  assert.ok(less < keys, `the keys are ${less} px high over the words, and ${keys} px without`);
  assert.deepEqual(stands, {
    'the whole song': [true, true, less], 'the bars before': [false, false, keys], 'the first of those bars': [false, false, keys],
    'bars that are sung': [true, true, less], 'a song without words': [false, false, keys],
  });
  assert.deepEqual(says, {
    'the whole song': 'The words, under the music.', 'bars that are sung': 'The words, under the music.',
    'the bars before': 'Nobody sings here.', 'the first of those bars': 'Nobody sings here.',
    'a song without words': 'This song has no lyrics.',
  });
});

test('destroy leaves an empty element that is as it was, and nothing that comes after it does anything', async () => {
  const left = await openBand('390x844', (page) => page.evaluate((words) => {
    const { band } = window;
    const { root, lyrics } = band;
    const chart = band.charts.words(words);
    band.show(chart, 3);
    lyrics.destroy();
    band.show(chart, 4);
    band.at(3);
    lyrics.destroy();
    return [root.children.length, root.getAttributeNames().join()];
  }, LINES));
  assert.deepEqual(left, [0, 'class,style']);
});

test('the switch in the menu: with the words of the song, for a song without any, and where the window has no room for them', async () => {
  const read = (page) => page.evaluate(() => {
    const el = document.querySelector('.part-menu [data-id="sw-lyrics"]');
    const texts = (selector) => [...el.querySelectorAll(selector)].map((one) => one.textContent);
    return {
      under: el.previousElementSibling.dataset.id, says: el.innerText.split('\n').filter(Boolean), state: texts('.mn-state').join(),
      on: el.getAttribute('aria-checked'), cannot: el.getAttribute('aria-disabled') === 'true',
    };
  });
  const press = async (page) => {
    await page.locator('.part-menu [data-id="sw-lyrics"]').click({ force: true });
    return page.evaluate(() => [window.fixture.actions.splice(0), window.reader.isShown()]);
  };
  await open('menu', {}, async (page) => {
    const there = { under: 'sw-chordNames', says: ['Lyrics', 'The words, under the music.', 'ON'], state: 'On', on: 'true', cannot: false };
    assert.deepEqual(await read(page), there);
    assert.deepEqual(await press(page), [[{ type: 'set', key: 'lyrics', value: false }], false], 'the band goes');
    assert.deepEqual(await read(page), { ...there, says: [...there.says.slice(0, 2), 'OFF'], state: 'Off', on: 'false' });
    assert.deepEqual(await press(page), [[{ type: 'set', key: 'lyrics', value: true }], true], 'and is there again');
  });
  await open('menu-none', {}, async (page) => {
    const { noLyrics } = await page.evaluate(() => window.fixture.model.menu);
    const none = { under: 'sw-chordNames', says: ['Lyrics', noLyrics, 'OFF'], state: 'Off', on: 'false', cannot: true };
    assert.deepEqual(await read(page), none);
    assert.deepEqual(await press(page), [[], false], 'there is nothing to switch on');
  });
  await open('menu', { size: '320x360' }, async (page) => {
    assert.deepEqual((await read(page)).says, ['Lyrics', 'There is no room for them here.', 'ON']);
  });
});
