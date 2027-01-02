// The page itself: index.html as it is served, with everything real behind it, used as a person at the piano uses it.
// Fingers are real touches (several at once for a chord), the mouse and the computer's keys are the browser's own,
// and what is checked is what can be seen. Whatever a test does, it fails on any script error, on anything the page
// writes to the console as an error or a warning, on any request that fails, and on any request to another host.
// Run: node --test piano/tests/page.test.mjs      (about a minute; one browser, closed at the end)
//
// The microphone is Chromium's fake one, playing clicks; for those two tests engine.js is the stub engine of
// tests/fixtures, which takes every click for the key it was told to wait for (see its header). How well the real
// engine hears a piano is not this file's business.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildChart } from '../chart.js';
import { parseMidi } from '../midifile.js';
import { songFromMidi } from '../song.js';
import { RECORDED } from '../words.js';
import { tuneBytes } from './fixtures/midi-bytes.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { chromium, withoutWorker } from './pw.mjs';
import { startServer } from './serve.mjs';

const PIANO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SONG = songFrom(fs.readFileSync(SONG_FILE));
const CHART = buildChart(SONG, { hands: 'both', transpose: 0 });
const STORE = 'piano-follow:v1:';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1440, height: 900 };
const LIMIT = { timeout: 180000 }; // for a browser that hangs; each test takes a few seconds
const WAIT = { timeout: 30000, polling: 50 };
// The page for somebody who has no song yet comes with the view of the songs, and so does the button that leads to them.
const NO_FIRST_PAGE = fs.existsSync(path.join(PIANO, 'view-songs.js')) ? false : 'view-songs.js is not here';
const BUTTON = 64; // px: the least a button of the practice screen measures either way
const NAME = 40; // px: the least height of the capitals that name a key to strike
const TEXT = 25; // px: the least size of anything read while playing

let tmp;
let site; // serve.mjs on a folder that holds nothing but a link to the app, as the site holds it
let browser;

/** Writes what the fake microphone plays, round and round: a click every 0.5 s over the faintest noise. */
function writeClicks(file) {
  const rate = 44100;
  const frames = 2 * rate;
  const starts = [0.25, 0.75, 1.25, 1.75].map((seconds) => Math.round(seconds * rate));
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + frames * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let n = 0; n < frames; n++) {
    const start = starts.find((at) => n >= at && n < at + 441);
    // A room is never quite silent: exact zeros would be taken for a dead microphone.
    const value = start === undefined ? (n * 7919) % 3 - 1 : Math.round(16384 * Math.cos((2 * Math.PI * 1000 * (n - start)) / rate));
    wav.writeInt16LE(value, 44 + n * 2);
  }
  fs.writeFileSync(file, wav);
}

// The stub engine at a piano of which no key under D4 reaches the microphone. Every other click is a strike of all that is asked
// for, and the rest is what is heard of it, which like the real engine it says a quarter of a second later.
const LOWEST_HEARD = 62;
const HALF_DEAF_ENGINE = `import { createEngine as createStub } from './tests/fixtures/stub-engine.js';
export function createEngine(options) {
  const engine = createStub(options);
  let target = null;
  let clicks = 0;
  let answer = null; // what is still to be said
  const setTarget = (next) => engine.setTarget((target = next));
  const heard = (event) => {
    if (event.type === 'hear' && answer && event.time >= answer.time + 0.25) {
      const late = { ...answer, time: event.time };
      answer = null;
      return [event, late];
    }
    if (event.type !== 'match') return [event];
    const have = target.notes.filter((midi) => midi >= ${LOWEST_HEARD});
    const missing = target.notes.filter((midi) => midi < ${LOWEST_HEARD});
    clicks += 1;
    if (clicks % 2 === 0 && !missing.length) {
      target = target.then.length ? { ...target.then[0], then: target.then.slice(1) } : null;
      return [event];
    }
    engine.setTarget(target);
    if (clicks % 2 === 0 && have.length) answer = { type: 'progress', id: event.id, time: event.time, have, missing };
    return [];
  };
  return { ...engine, setTarget, process: (samples) => engine.process(samples).flatMap(heard) };
}`;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-page-'));
  const root = path.join(tmp, 'site');
  fs.mkdirSync(root);
  fs.symlinkSync(PIANO, path.join(root, 'piano'), 'dir');
  // The same page inside a frame that may do nothing but run scripts, as a preview shows it.
  fs.writeFileSync(
    path.join(root, 'frame.html'),
    '<!doctype html><meta charset="utf-8"><style>body{margin:0}iframe{border:0;width:100vw;height:100vh;display:block}</style>'
      + '<iframe sandbox="allow-scripts" src="piano/index.html"></iframe>',
  );
  fs.writeFileSync(path.join(root, 'empty.html'), '<!doctype html><meta charset="utf-8"><title>empty</title>');
  writeClicks(path.join(tmp, 'clicks.wav'));
  site = await startServer(root);
  browser = await chromium.launch({
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${path.join(tmp, 'clicks.wav')}`,
    ],
  });
});

after(async () => {
  if (browser) await browser.close().catch(() => {});
  if (site) await site.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

/**
 * Leaves the song these tests play in the library of a browser, as if its file had been opened on another day. What the small
 * numbers are has been said there as well, unless it is `untold`: it is said once on a device, over the line that says where one is.
 */
async function keepSong(context, untold) {
  const page = await context.newPage();
  await page.goto(`${site.url}/empty.html`);
  await page.evaluate(async () => {
    const [{ indexedBox }, { SONG_FILE: file }, { openedSong }] = await Promise.all([
      import('./piano/library.js'), import('./piano/tests/fixtures/song.js'), import('./piano/tests/fixtures/opened.js'),
    ]);
    const bytes = new Uint8Array(await (await fetch(file)).arrayBuffer());
    const { record, contents } = await openedSong(bytes, 'The_Entertainer.mid');
    const box = indexedBox(indexedDB);
    await box.open();
    await box.put(record, contents, '');
    box.close();
  });
  if (!untold) await page.evaluate((key) => localStorage.setItem(`${key}fingersNoted`, 'true'), STORE);
  await page.close();
}

/**
 * Opens the page in a browser context of its own (its own storage), runs `body(hand)` on it and closes it.
 * @param {object} options
 * @param {{ width: number, height: number }} options.size
 * @param {'light' | 'dark'} [options.scheme]  the theme of the system
 * @param {string} [options.locale]  the language of the browser
 * @param {string} [options.at]  what is opened, from the root of the site
 * @param {boolean} [options.bare]  nobody has opened a song in this browser yet
 * @param {boolean} [options.untold]  nor has it been said in it what the small numbers are, though there is a song
 * @param {Function} [options.init]  run in the page before anything of its own
 * @param {boolean | string} [options.stub]  the stub engine in place of engine.js, or the text of another
 * @param {RegExp} [options.expected]  lines of the console that belong to what is tested
 * @param {(hand: object) => Promise<void>} body  `hand` is what handOn returns
 */
async function withPage(options, body) {
  const { size, scheme = 'light', locale = 'en-GB', at = 'piano/', bare = false, untold = false, init, stub = false, expected } = options;
  const context = await browser.newContext({ viewport: size, colorScheme: scheme, locale, hasTouch: true });
  const problems = [];
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`script error: ${error.stack || error.message}`));
  page.on('console', (message) => {
    const line = `${message.type()} on the console: ${message.text()}`;
    if (['error', 'warning'].includes(message.type()) && !(expected && expected.test(line))) problems.push(line);
  });
  page.on('request', (request) => {
    const own = request.url().startsWith(`${site.url}/`) || /^(data|blob):/.test(request.url());
    if (!own) problems.push(`request to another host: ${request.url()}`);
  });
  page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()} ${request.failure()?.errorText}`));
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`answered ${response.status()}: ${response.url()}`);
  });
  try {
    if (!bare) await keepSong(context, untold);
    await context.addInitScript(withoutWorker);
    if (init) await context.addInitScript(init);
    const stubFile = path.join(PIANO, 'tests/fixtures/stub-engine.js');
    const engine = typeof stub === 'string' ? { contentType: 'text/javascript', body: stub } : { path: stubFile };
    if (stub) await context.route('**/piano/engine.js', (route) => route.fulfill(engine));
    await page.goto(`${site.url}/${at}`);
    const frame = page.frames()[page.frames().length - 1];
    const hand = await handOn(page, frame, context);
    await hand.ready();
    await body(hand);
    assert.deepEqual(problems, [], 'nothing went wrong on the page');
  } catch (error) {
    error.message += `\n--- problems on the page ---\n${problems.join('\n') || '(none)'}`;
    throw error;
  } finally {
    await context.close();
  }
}

/** The eyes and hands of the person at the piano, on one page. */
async function handOn(page, frame, context) {
  const client = await context.newCDPSession(page);
  const offset = frame === page.mainFrame() ? null : page.locator('iframe');

  // RUNS IN THE PAGE. What can be seen of a screen, in words.
  const read = () => {
    const seen = (el) => Boolean(el) && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const text = (selector) => {
      const el = document.querySelector(selector);
      return seen(el) ? el.textContent.replace(/\s+/g, ' ').trim() : '';
    };
    const keys = (selector) => [...document.querySelectorAll(`.part-keys ${selector}`)]
      .filter(seen).map((el) => Number(el.dataset.midi)).sort((a, b) => a - b);
    const flags = [...document.querySelectorAll('.part-keys .fg:not(.off) .fb')].filter(seen).map((el) => el.getAttribute('aria-label'));
    const counts = [...document.querySelectorAll('.part-pages [data-count]')].filter(seen);
    return {
      screen: document.querySelector('#app').dataset.screen,
      menu: [...document.querySelectorAll('.part-menu')].some(seen), // or the songs, which it leads to
      heading: text('.part-pages h1'),
      section: text('.sg-name'),
      bar: text('.sg-bar'),
      word: text('.sg-word'),
      message: text('.sg-msg'),
      button: [...document.querySelectorAll('.sg-main .lbl')].filter(seen).map((el) => el.textContent.trim()).join(' '), // a line each
      answers: [...document.querySelectorAll('.sg-answer')].filter(seen).map((el) => el.getAttribute('aria-label') || el.innerText),
      count: text('.sg-count .lbl'),
      notice: document.querySelector('.view-notice.on') ? text('.view-notice') : '',
      strike: keys('.k.s-strike'),
      down: keys('.k.down'),
      lamps: document.querySelectorAll('.part-keys .lamp.on').length,
      flags,
      tally: Object.fromEntries(counts.map((el) => [el.dataset.count, Number(el.dataset.value)])),
    };
  };
  const look = () => frame.evaluate(read);

  // Where to put a finger: near the front of a white key, on the front half of a black one.
  const spots = async (midis) => {
    const points = await frame.evaluate((list) => list.map((midi) => {
      const box = document.querySelector(`.part-keys .k[data-midi="${midi}"]`).getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.bottom - Math.min(8, box.height / 4) };
    }), midis);
    const box = offset ? await offset.boundingBox() : { x: 0, y: 0 };
    return points.map((point, id) => ({ x: point.x + box.x, y: point.y + box.y, id }));
  };

  const press = async (points) => {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };

  /** Strikes keys together, one finger each, and lets them go. */
  const strike = async (...midis) => press(await spots(midis));

  // What comes up by itself takes no tap in its first moment: a finger may be on its way to what stood there before.
  const settled = () => page.waitForTimeout(600);

  // Nor does a key of a piano that comes up under the finger: whoever has tapped looks for the keys before the first strike.
  const tap = async (name) => {
    await frame.locator(`[data-id="${name}"]:visible`).tap();
    if (name === 'way-keys') await settled();
  };

  return {
    page,
    frame,
    look,
    spots,
    press,
    strike,
    settled,
    ready: () => frame.waitForFunction(() => !['', 'loading'].includes(document.querySelector('#app')?.dataset.screen || ''), null, WAIT),
    tap,
    click: (selector) => frame.locator(`${selector}:visible`).click(),
    until: (what, value) => frame.waitForFunction(what, value, WAIT),
    screen: (name) => frame.waitForFunction((want) => document.querySelector('#app').dataset.screen === want, name, WAIT),
    /** The summary, once it takes taps. */
    async summary() {
      await frame.waitForFunction(() => document.querySelector('#app').dataset.screen === 'summary', null, WAIT);
      await settled();
    },
    /** Plays the steps `from` to `to` of a chart, and checks before every strike that the keys marked are the chart's. */
    async play(chart, from, to) {
      for (let step = from; step <= to; step++) {
        const wanted = chart.steps[step].notes.map((note) => note.midi).sort((a, b) => a - b);
        assert.deepEqual((await look()).strike, wanted, `the keys marked at step ${step}, bar ${chart.steps[step].bar}`);
        await strike(...wanted);
      }
    },
    /** What is wrong with the screen as a picture: [] when nothing is cut, covered, too small or off the screen. */
    faults: () => frame.evaluate(findFaults, { BUTTON, NAME, TEXT }),
  };
}

// RUNS IN THE PAGE. The names over the keys, the words of the sign and the buttons: whole, on top, large enough.
function findFaults(least) {
  const faults = [];
  const all = document.createElement('style');
  // So that elementFromPoint sees what the eye sees: all that is drawn, and not the notice while it is faded out. The
  // words for a screen reader alone would count in the width of a line.
  all.textContent = `* { pointer-events: auto !important; } .view-notice:not(.on) { pointer-events: none !important; }
    .sg-msg .vh { display: none; }`;
  document.head.append(all);
  const seen = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  // The label face is drawn taller than its font size where no condensed face exists (view-glyphs.js).
  const stretch = document.documentElement.classList.contains('faux') ? 1.19 : 1;
  const sizeOf = (el) => parseFloat(getComputedStyle(el).fontSize) * (el.classList.contains('lbl') ? stretch : 1);
  const check = (name, el, { own = el, text = null, tall = 0, wide = 0 } = {}) => {
    const box = el.getBoundingClientRect();
    const inside = box.left >= -0.5 && box.top >= -0.5 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5;
    if (!inside) faults.push(`${name} leaves the screen`);
    if (box.height < tall || box.width < wide) faults.push(`${name} is ${Math.round(box.width)} x ${Math.round(box.height)}`);
    for (const [fx, fy] of [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5], [0.5, 0.2], [0.5, 0.8]]) {
      const top = document.elementFromPoint(box.left + box.width * fx, box.top + box.height * fy);
      if (top && !own.contains(top) && !top.contains(el)) {
        faults.push(`${name} is covered by ${top.className.baseVal ?? top.className}`);
        break;
      }
    }
    if (text && sizeOf(text) < least.TEXT - 0.1) faults.push(`${name} is set at ${sizeOf(text).toFixed(1)} px`);
  };
  const { scrollWidth, scrollHeight } = document.documentElement;
  if (scrollWidth > innerWidth || scrollHeight > innerHeight) faults.push('the page scrolls');
  const flags = [...document.querySelectorAll('.part-keys .fg:not(.off)')].filter(seen);
  if (!flags.length) faults.push('no key is named');
  for (const flag of flags) {
    const name = flag.querySelector('.fb').getAttribute('aria-label');
    const letters = flag.querySelector('.fb .nm').getBoundingClientRect().height * (0.72 / 0.7776); // the capital in its box
    check(name, flag.querySelector('.fb'), { own: flag }); // the number of the finger lies on its corner,
    check(`what ${name} says`, flag.querySelector('.fb .nm')); // and not on its letters
    const small = flag.classList.contains('strike') && letters < least.NAME - 0.5;
    if (small) faults.push(`${name} is named in capitals of ${Math.round(letters)} px`);
  }
  for (const [name, selector] of [['the section', '.sg-name'], ['the bar', '.sg-bar'], ['the state', '.sg-word']]) {
    const el = document.querySelector(selector);
    if (!seen(el) && selector === '.sg-word') continue; // while all goes well the sign shows ticks, and no word
    check(name, el, { text: el.querySelector('.lbl') });
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible') faults.push(`${name} is cut`);
  }
  const line = document.querySelector('.sg-msg > span:not(.vh)');
  if (line && seen(line)) {
    check('the message', line, { text: line });
    if (line.scrollWidth > line.clientWidth) faults.push(`the message is cut: ${line.textContent}`);
  }
  const answers = [...document.querySelectorAll('.sg-answer')].filter(seen);
  for (const el of answers) check('an answer', el, { tall: least.BUTTON, wide: least.BUTTON });
  for (const [name, selector] of [['back', '.sg-back'], ['pause', '.sg-pause'], ['the big button', '.sg-main'], ['menu', '.sg-menu']]) {
    const el = document.querySelector(selector);
    // Only Follow has a pause button beside the big one, and while the page asks something the answers stand in their place.
    if (!seen(el) && (name === 'pause' || (name !== 'menu' && answers.length))) continue;
    check(name, el, { tall: least.BUTTON, wide: least.BUTTON });
  }
  all.remove();
  return faults;
}

const keysOf = (chart, step) => chart.steps[step].notes.map((note) => note.midi).sort((a, b) => a - b);
// The first step from `at` on that asks for exactly these keys.
const stepWith = (chart, keys, at) => chart.steps.findIndex(({ index }) => index >= at && keysOf(chart, index).join() === keys.join());

describe('the page', () => {
  test('nothing of the page stands on window, and no file it is served with holds the handle of a test driver', LIMIT, async () => {
    // A driver that needs a look inside starts the page through a file of its own. One of those once took the place of
    // main.js and was served: it kept a log of every step for as long as somebody practised.
    const served = fs.readdirSync(PIANO).filter((name) => /\.(js|html)$/.test(name));
    assert.ok(served.includes('main.js') && served.includes('index.html'));
    assert.deepEqual(served.filter((name) => /window\.__|globalThis\.__/.test(fs.readFileSync(path.join(PIANO, name), 'utf8'))), []);

    await withPage({ size: PHONE }, async ({ page, tap, play }) => {
      await tap('score-staff');
      await tap('way-keys');
      await play(CHART, 0, 2);
      const names = () => Object.getOwnPropertyNames(window).filter((name) => !/^\d+$/.test(name)); // (numbers: its frames)
      const used = await page.evaluate(names);
      await page.goto(`${site.url}/empty.html`);
      const empty = new Set(await page.evaluate(names));
      assert.deepEqual(used.filter((name) => !empty.has(name)), []);
    });
  });

  test('the first visit, on a phone: a tap, the first part key by key, a slip, the summary, the next part', LIMIT, async () => {
    await withPage({ size: PHONE, untold: true }, async ({ page, look, tap, strike, play, until, summary, faults }) => {
      const first = await page.evaluate(() => ({
        title: document.title,
        words: document.querySelector('.part-pages').innerText.replace(/\s+/g, ' '),
        buttons: [...document.querySelectorAll('.part-pages button')].map((button) => button.dataset.id),
      }));
      assert.equal(first.title, 'Piano', 'the page is called what it is, not after a song');
      assert.match(first.words, /The Entertainer/i);
      // (In one of its two wordings: in a list, or in the run of a text.)
      const kept = [RECORDED.device.long, RECORDED.device.short];
      assert.ok(kept.some((said) => first.words.includes(said)), `what becomes of the sound is said before it is asked for: ${first.words}`);
      const choices = ['score-names', 'score-staff', 'names-letters', 'names-solfege'];
      const band = NO_FIRST_PAGE ? ['menu'] : ['songs', 'menu'];
      assert.deepEqual(first.buttons, [...band, ...choices, 'way-midi', 'way-keys', 'way-listen', 'main']);

      await tap('way-keys');
      let now = await look();
      assert.deepEqual(
        [now.screen, now.section, now.bar, now.word, now.message, now.button],
        ['practice', 'Part A 1', 'Pickup', 'Screen keys', 'Play all six keys.', 'I played it'],
      );
      assert.deepEqual(now.strike, keysOf(CHART, 0));
      assert.deepEqual(now.flags, [
        'Right hand: A flat, finger 1', 'Right hand: C, finger 2', 'Right hand: E flat, finger 3', 'Right hand: A flat, finger 5',
        'Left hand: A flat, finger 5', 'Left hand: A flat, finger 1',
      ]);
      // What the small numbers are is said once, over the line that says where one is. That can be read again when it has passed.
      assert.match(await page.locator('.view-notice.on').innerText(), /1 is the thumb/);
      await until(() => getComputedStyle(document.querySelector('.view-notice .txt')).visibility === 'hidden');
      assert.deepEqual(await faults(), []);

      // Five of the six keys are not the chord yet: the page waits, and says which one it waits for once it is clear
      // that the sixth is not just on its way.
      await strike(32, 44, 68, 72, 75);
      assert.equal((await look()).message, 'Play all six keys.');
      await until(() => document.querySelector('.sg-msg').textContent.trim() !== 'Play all six keys.');
      now = await look();
      assert.deepEqual([now.bar, now.message, now.strike], ['Pickup', 'One more: high A flat.', [80]]);
      await strike(...keysOf(CHART, 0));
      now = await look();
      assert.deepEqual([now.bar, now.strike], ['Pickup', keysOf(CHART, 1)]);

      // A wrong key is named, points at the right one, and holds nothing up.
      await play(CHART, 1, 3);
      const [wanted] = keysOf(CHART, 4);
      assert.equal(wanted, 73);
      await strike(74);
      now = await look();
      assert.deepEqual(
        [now.bar, now.word, now.message],
        ['Bar 1', 'Wrong key', 'That was D. Play D flat. It is the black key just to the left.'],
      );
      assert.ok(now.flags.includes('Wrong key: D') && now.flags.includes('Right hand: D flat, finger 5'), now.flags.join(', '));
      assert.deepEqual(now.strike, [73]);
      assert.deepEqual(await faults(), []);

      // "I played it" moves on where the ear failed, and Back takes a step back.
      await page.locator('.sg-main').tap();
      now = await look();
      assert.deepEqual([now.message, now.strike], ['Marked as played.', keysOf(CHART, 5)]);
      const back = CHART.steps.findIndex((step) => step.bar === 2);
      await play(CHART, 5, back + 2);
      await page.locator('.sg-back').tap();
      now = await look();
      assert.deepEqual([now.bar, now.message, now.strike], ['Bar 2', 'Back to bar 2.', keysOf(CHART, back)]);

      // The rest of the part, every step as the chart has it, down to the summary. A tap that comes with it was meant
      // for a key: it is not taken for "Next".
      await page.evaluate(() => {
        const app = document.querySelector('#app');
        new MutationObserver((changes, observer) => {
          if (app.dataset.screen !== 'summary') return;
          observer.disconnect();
          const next = document.querySelector('.part-pages [data-id="main"]');
          next.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          next.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
          window.hasty = true;
        }).observe(app, { attributes: true, attributeFilter: ['data-screen'] });
      });
      await play(CHART, back, 105);
      await summary();
      assert.equal(await page.evaluate(() => window.hasty), true);
      now = await look();
      assert.equal(now.heading, 'Part A 1');
      assert.deepEqual(now.tally, { confirmed: 105, moved: 1 });
      const words = (await page.locator('.part-pages').innerText()).replace(/\s+/g, ' ');
      assert.match(words, /Out of 106 steps\. 1 wrong key heard on the way\. It does not count against you\./i);
      assert.doesNotMatch(words, /by ear/i, 'the screen keys need no ear');
      assert.match(words, /Next: Part A 2/i);

      // On to the next part, where the last strike of this one has left nothing pressed or lit.
      await tap('main');
      now = await look();
      assert.deepEqual([now.screen, now.section, now.bar, now.strike], ['practice', 'Part A 2', 'Bar 9', keysOf(CHART, 106)]);
      assert.deepEqual([now.down, now.lamps], [[], 0]);
      await play(CHART, 106, 109);
      assert.deepEqual(await faults(), []);
    });
  });

  test('the menu: practice waits behind it, what is set there holds, and all of it is there on the next visit', LIMIT, async () => {
    await withPage({ size: { width: 844, height: 390 } }, async (hand) => {
      const { page, look, tap, play } = hand;
      const kept = (name) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), `${STORE}${name}`);
      const choose = async (...names) => {
        await page.locator('.sg-menu').tap();
        for (const name of names) await tap(name);
        if ((await look()).menu) await tap('close'); // a section picked in it closes the menu by itself
      };
      await tap('way-keys');
      await play(CHART, 0, 16);

      // Open: the practice behind it is out of reach and does not go on.
      await page.locator('.sg-menu').tap();
      let now = await look();
      assert.equal(now.menu, true);
      assert.equal(await page.evaluate(() => document.querySelector('.view-practice').inert), true);
      assert.equal(await page.evaluate(() => document.querySelector('.part-menu').contains(document.activeElement)), true);
      await page.keyboard.press('Escape');
      now = await look();
      assert.deepEqual([now.menu, now.word, now.strike], [false, 'Screen keys', keysOf(CHART, 17)]);

      // One hand: the other is context, and its keys are not asked for. The bar is kept.
      const right = buildChart(SONG, { hands: 'right', transpose: 0 });
      await choose('hands-right');
      now = await look();
      const at = right.steps.findIndex((step) => step.bar === 2);
      assert.equal(now.bar, 'Bar 2');
      assert.ok(now.flags.every((name) => name.startsWith('Right hand')), now.flags.join(', '));
      const here = stepWith(right, now.strike, at);
      assert.ok(here >= at && here < at + 12, 'the keys marked are the right hand\'s');
      await play(right, here, here + 3);

      // A tone up: other keys, by their own names.
      const higher = buildChart(SONG, { hands: 'right', transpose: 2 });
      await choose('transpose-more', 'transpose-more');
      now = await look();
      const up = stepWith(higher, now.strike, at);
      assert.ok(up >= at, 'the same place, two keys higher');
      const names = now.flags.map((name) => name.replace(/^Right hand: |, .*$/g, ''));
      assert.deepEqual(names, ['G', 'B flat', 'G'], 'what was F, A flat and F');
      await play(higher, up, up + 3);

      // Dark, whatever the system says, up to the browser's own bar.
      const colors = () => page.evaluate(() => [
        getComputedStyle(document.documentElement).getPropertyValue('--ground').trim(),
        ...[...document.querySelectorAll('meta[name="theme-color"]')].map((meta) => meta.content),
      ]);
      const [light, ...barsBefore] = await colors();
      await choose('theme-dark');
      const [dark, ...bars] = await colors();
      assert.notEqual(dark, light);
      assert.deepEqual([bars, new Set(barsBefore).size], [[dark, dark], 2]);

      // Another part, from the song map; then the page is closed, and opened again another day.
      await page.locator('.sg-menu').tap();
      await tap('section-2');
      now = await look();
      assert.deepEqual([now.menu, now.section, now.bar], [false, 'Part B 1', 'Bar 17']);
      const start = higher.sections[2].firstStep;
      await play(higher, start, start + 1);
      const { hands, theme, input } = await kept('settings');
      assert.deepEqual([hands, theme, input, Object.values(await kept('moved'))], ['right', 'dark', 'keys', [2]]);
      await page.reload();
      await hand.ready();
      assert.equal((await colors())[0], dark);
      const welcome = (await page.locator('.part-pages').innerText()).replace(/\s+/g, ' ');
      assert.match(welcome, /Part B 1 \u00b7 bar 17/i, 'the place is named before it is gone to');
      assert.match(welcome, /right hand/i);
      await tap('main');
      now = await look();
      assert.deepEqual([now.screen, now.section, now.bar], ['practice', 'Part B 1', 'Bar 17']);
      assert.ok(now.flags.every((name) => name.startsWith('Right hand')));

      // Loop: at the end of the part it goes round, and says how the round went.
      await choose('sw-loop', 'section-7');
      now = await look();
      const loop = higher.sections[7];
      assert.equal(now.section, 'Bridge');
      await play(higher, loop.firstStep, loop.lastStep);
      now = await look();
      const steps = loop.lastStep - loop.firstStep + 1;
      assert.deepEqual(
        [now.screen, now.notice, now.strike],
        ['practice', `Round 1: ${steps} of ${steps} confirmed.`, keysOf(higher, loop.firstStep)],
      );
    });
  });

  test('the names of the notes: chosen before the first key, everywhere the same, at once, and kept; chords can go', LIMIT, async () => {
    // What names a note on the screen: the key of the song, the flags, the Cs on the keys, the chords over the part.
    const read = () => {
      const seen = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const all = (selector) => [...document.querySelectorAll(selector)].filter(seen);
      const texts = (selector) => all(selector).map((el) => el.textContent.replace(/\s+/g, ' ').trim());
      return {
        facts: texts('.st-facts').join(),
        chosen: all('[data-set="names"][aria-pressed="true"]').map((el) => el.dataset.value),
        flags: all('.part-keys .fg:not(.off) .fb').map((el) => el.getAttribute('aria-label').replace(/^.*?: |, .*$/g, '')),
        cs: texts('.part-keys .k .oct'),
        chords: texts('.part-strip .lbl.sym'),
        bars: texts('.part-strip .st-no'),
      };
    };
    const LETTERS = /^[A-G]( flat| sharp)?$/;
    const SUNG = /^(Do|Re|Mi|Fa|Sol|La|Si)( flat| sharp)?$/;
    await withPage({ size: DESK }, async (hand) => {
      const { page, look, tap, strike, play } = hand;
      let named = await page.evaluate(read);
      assert.match(named.facts, /D flat major/);
      assert.deepEqual([named.chosen, new Set(named.flags)], [['letters'], new Set(['A flat', 'C', 'E flat'])]);
      assert.ok(named.cs.length > 3 && named.cs.every((name) => /^C\d$/.test(name)), named.cs.join(' '));
      await tap('names-solfege');
      named = await page.evaluate(read);
      assert.match(named.facts, /Re flat major/);
      assert.deepEqual([named.chosen, new Set(named.flags)], [['solfege'], new Set(['La flat', 'Do', 'Mi flat'])]);
      assert.deepEqual(new Set(named.cs), new Set(['Do']));

      await tap('way-keys');
      await play(CHART, 0, 3);
      await strike(74);
      let now = await look();
      assert.deepEqual([now.word, now.message], ['Wrong key', 'That was Re. Play Re flat. It is the black key just to the left.']);
      named = await page.evaluate(read);
      assert.ok(named.flags.length > 0 && named.flags.every((name) => SUNG.test(name)), named.flags.join(', '));
      const roots = (chords) => chords.map((name) => name.replace(/ ?(maj|m|7|dim|sus|aug|\/).*$/, ''));
      assert.ok(named.chords.length > 1 && roots(named.chords).every((name) => SUNG.test(name)), named.chords.join(', '));

      // Another choice in the middle of a bar, in the menu: other names, and the same place.
      const { strike: wanted } = now;
      await page.locator('.sg-menu').tap();
      await tap('names-letters');
      assert.equal((await look()).menu, true, 'the menu stays');
      named = await page.evaluate(read);
      assert.deepEqual(named.chosen, ['letters']);
      assert.ok(named.flags.every((name) => LETTERS.test(name)), `behind the menu already: ${named.flags}`);
      assert.ok(roots(named.chords).every((name) => LETTERS.test(name)), named.chords.join(', '));
      await tap('close');
      now = await look();
      assert.deepEqual([now.menu, now.bar, now.strike], [false, 'Bar 1', wanted]);
      await strike(74);
      assert.equal((await look()).message, 'That was D. Play D flat. It is the black key just to the left.');
      await play(CHART, 4, 6);

      // Without the names of the chords the part keeps the numbers of its bars.
      await page.locator('.sg-menu').tap();
      await tap('names-solfege');
      await tap('sw-chordNames');
      await tap('close');
      named = await page.evaluate(read);
      assert.deepEqual([named.chords, named.bars.includes('2')], [[], true], named.bars.join(' '));
      await play(CHART, 7, 8);

      // Another day it is all as it was left.
      await page.reload();
      await hand.ready();
      named = await page.evaluate(read);
      assert.deepEqual([named.chosen, /Re flat major/.test(named.facts)], [['solfege'], true]);
      await tap('main');
      named = await page.evaluate(read);
      assert.ok(named.flags.every((name) => SUNG.test(name)), named.flags.join(', '));
      assert.deepEqual(named.chords, []);
    });

    // Where the notes are learned as Do Re Mi it begins with that; a choice stays, whatever the browser says.
    await withPage({ size: PHONE, locale: 'it-IT' }, async (hand) => {
      const { page, tap } = hand;
      assert.deepEqual((await page.evaluate(read)).chosen, ['solfege']);
      await tap('names-letters');
      const named = await page.evaluate(read);
      assert.deepEqual([named.chosen, /\bD flat major/.test(named.facts)], [['letters'], true]);
      await page.reload();
      await hand.ready();
      assert.deepEqual((await page.evaluate(read)).chosen, ['letters']);
    });
  });

  test('sheet music: chosen before the first key or in the middle of a bar, the same place, and kept', LIMIT, async () => {
    // Where the music stands, and which of its notes are to be played.
    const read = () => {
      const seen = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const all = (selector) => [...document.querySelectorAll(selector)].filter(seen);
      const midis = (selector) => all(selector).map((el) => Number(el.dataset.midi)).sort((a, b) => a - b);
      return {
        picture: midis('.part-pages .part-score .sc-due .sc-key'),
        sheet: midis('.view-practice .part-score .sc-due .sc-key'),
        strip: all('.part-strip').length,
        chosen: all('[data-set="score"][aria-pressed="true"]').map((el) => el.dataset.value).join(),
        chords: all('[data-id="sw-chordNames"]').map((el) => el.getAttribute('aria-checked')).join(),
      };
    };
    const NOTHING = { picture: [], sheet: [], strip: 0, chosen: '', chords: '' };
    // When the start page stood.
    const init = () => {
      new MutationObserver((changes, observer) => {
        if (document.querySelector('#app')?.dataset.screen !== 'start') return;
        observer.disconnect();
        window.stood = performance.now();
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-screen'] });
    };
    await withPage({ size: DESK, init }, async (hand) => {
      const { page, look, tap, play, until } = hand;
      const drawn = (where) => until((selector) => document.querySelector(selector), `${where} .part-score .sc-due .sc-key`);
      const menu = () => page.locator('.sg-menu').tap();
      const place = async () => {
        const { section, bar, strike, flags } = await look();
        return { section, bar, strike, flags };
      };
      assert.deepEqual(await page.evaluate(read), { ...NOTHING, chosen: 'names' });
      await tap('score-staff');
      await drawn('.part-pages');
      assert.deepEqual(await page.evaluate(read), { ...NOTHING, picture: keysOf(CHART, 0), chosen: 'staff' });
      const late = await page.evaluate(() => {
        const alone = ['notation.js', 'engraving.js', 'music-glyphs.js', 'score-layout.js', 'view-score.js'];
        const all = performance.getEntriesByType('resource');
        return alone.map((file) => all.filter(({ name }) => name.endsWith(`/${file}`)).map(({ startTime }) => startTime > window.stood));
      });
      assert.deepEqual(late, Array(5).fill([true]), 'nobody waited for what it needs: it is asked for when the page stands, once');

      // In the middle of a bar by the names of the notes, with those of the chords, and back.
      await tap('way-keys');
      await drawn('.view-practice');
      await play(CHART, 0, 3);
      assert.deepEqual(await page.evaluate(read), { ...NOTHING, sheet: keysOf(CHART, 4) });
      let there = await place();
      await menu();
      assert.equal((await page.evaluate(read)).chords, 'false');
      await tap('score-names');
      assert.deepEqual(await page.evaluate(read), { ...NOTHING, strip: 1, chosen: 'names', chords: 'true' });
      await tap('close');
      assert.deepEqual(await place(), there);
      await play(CHART, 4, 6);
      there = await place();
      await menu();
      await tap('sw-chordNames');
      await tap('score-staff');
      await tap('sw-chordNames');
      assert.deepEqual(await page.evaluate(read), { ...NOTHING, sheet: keysOf(CHART, 7), chosen: 'staff', chords: 'true' });
      await tap('score-names');
      assert.equal((await page.evaluate(read)).chords, 'false', 'each of the two keeps its own');
      await tap('score-staff');
      await tap('close');
      assert.deepEqual(await place(), there);
      await play(CHART, 7, 10);
      assert.deepEqual(await page.evaluate(read), { ...NOTHING, sheet: keysOf(CHART, 11) });

      // Another day it is as it was left.
      await page.reload();
      await hand.ready();
      await drawn('.part-pages');
      assert.equal((await page.evaluate(read)).chosen, 'staff');
      await tap('main');
      await drawn('.view-practice');
      await menu();
      assert.equal((await page.evaluate(read)).chords, 'true');
    });
  });

  test('Follow has a Pause button: nothing is counted while it holds, and a tap on the same place goes on', LIMIT, async () => {
    for (const size of [{ width: 360, height: 640 }, { width: 844, height: 390 }, DESK]) {
      await withPage({ size }, async ({ page, look, tap, strike, play, settled, faults }) => {
        await tap('way-keys');
        await play(CHART, 0, 2);
        const box = await page.locator('.sg-pause').boundingBox();
        const middle = [box.x + box.width / 2, box.y + box.height / 2];
        assert.deepEqual(await faults(), []);
        await page.touchscreen.tap(...middle);
        let now = await look();
        assert.deepEqual([now.word, now.message, now.button], ['Paused', 'Paused. Nothing is counted.', 'Continue']);
        assert.equal(await page.locator('.sg-pause').isVisible(), false, 'the big button has its place too');
        await strike(...keysOf(CHART, 3));
        assert.deepEqual((await look()).strike, keysOf(CHART, 3));
        await settled();
        await page.touchscreen.tap(...middle);
        now = await look();
        assert.deepEqual([now.word, now.strike, now.button], ['Screen keys', keysOf(CHART, 3), 'I played it']);
        await play(CHART, 3, 4);
      });
    }
  });

  test('a hand that is not heard: the page moves on from its chords, and offers the other one alone', LIMIT, async (t) => {
    const init = () => {
      if (localStorage.getItem('piano-follow:v1:checked') === null) localStorage.setItem('piano-follow:v1:checked', 'true');
      window.said = []; // the lines of the sign, each once
      const read = () => {
        const line = document.querySelector('.sg-msg')?.textContent.replace(/\s+/g, ' ').trim();
        if (line && line !== window.said.at(-1)) window.said.push(line);
      };
      new MutationObserver(read).observe(document, { subtree: true, childList: true, characterData: true });
    };
    await withPage({ size: PHONE, stub: HALF_DEAF_ENGINE, init }, async ({ page, look, tap, until, settled, faults }) => {
      await tap('main');
      for (let again = 0; ; again++) { // as in the test of the microphone
        await until(() => ['practice', 'trouble'].includes(document.querySelector('#app').dataset.screen));
        if ((await look()).screen === 'practice') break;
        assert.ok(again < 3, `no sound from the fake microphone: ${await page.locator('.part-pages').innerText()}`);
        t.diagnostic(`no audio from the fake microphone yet: "Try again" (${again + 1})`);
        await tap('main');
      }
      // Six keys, of which the two of the left hand are not heard, and then three with two more of them.
      await until(() => document.querySelector('.sg-answer')?.getClientRects().length > 0);
      let now = await look();
      const said = await page.evaluate(() => window.said);
      assert.equal(said.filter((line) => line === 'Moved on. I could not be sure of that one.').length, 2, said.join(' | '));
      assert.ok(said.includes('Two keys not heard. Again?'), said.join(' | '));
      assert.deepEqual([now.bar, now.flags], ['Bar 1', ['Right hand: F, heard', 'Left hand: D flat, finger 5, not heard']], 'the third chord');
      assert.match(now.message, /^Practise one hand\?/);
      assert.deepEqual([now.answers, now.button], [['Right hand', 'Both hands'], '']);
      assert.deepEqual(await faults(), []);
      await settled();
      await page.locator('.sg-answer').first().tap();
      await until(() => document.querySelector('.sg-main').getClientRects().length > 0);
      // From there on only the keys of that hand are asked for, and each is heard.
      now = await look();
      assert.deepEqual([now.answers, now.button], [[], 'I played it']);
      assert.ok(now.strike.every((midi) => midi >= LOWEST_HEARD) && ['Bar 1', 'Bar 2'].includes(now.bar), JSON.stringify(now));
      assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(`${key}settings`)).hands, STORE), 'right');
      await until(() => document.querySelector('.sg-bar').textContent.trim() === 'Bar 2');
    });
  });

  test('at a desk: the letter rows play, Space pauses, the arrows turn, Tab stays in the menu', LIMIT, async () => {
    await withPage({ size: DESK, scheme: 'dark' }, async ({ page, look, click, faults }) => {
      await click('[data-id="way-keys"]');
      const left = buildChart(SONG, { hands: 'left', transpose: 0 });
      await click('.sg-menu');
      await click('[data-id="hands-left"]');
      await click('[data-id="close"]');
      assert.deepEqual(await faults(), []);

      // What a reader does: look for the letter on the key that is marked, and press it. The letters are on the keys once
      // a key of the rows has been pressed: here the two that move the rows, there and back, which strike nothing. The lowest
      // key of the first chord lies below the rows: they are moved an octave down for it, and back.
      const letterOf = (midi) => page.evaluate(
        (key) => document.querySelector(`.part-keys .k[data-midi="${key}"] .let`)?.textContent.trim() || '', midi,
      );
      const strike = async (keys) => {
        const letters = [];
        for (const midi of keys) letters.push(await letterOf(midi));
        for (const letter of letters) await page.keyboard.down(letter);
        for (const letter of letters) await page.keyboard.up(letter);
      };
      const [low, high] = keysOf(left, 0);
      assert.equal(await letterOf(high), '');
      await page.keyboard.press('Equal');
      await page.keyboard.press('Minus');
      assert.notEqual(await letterOf(high), '');
      assert.equal(await letterOf(low), '');
      await page.keyboard.press('Minus');
      await strike([low, high]);
      assert.deepEqual((await look()).strike, keysOf(left, 1));
      await page.keyboard.press('Equal');
      await strike(keysOf(left, 1));
      assert.deepEqual((await look()).strike, keysOf(left, 2));

      // Space means pause, whatever was clicked last: here the big button itself.
      await click('.sg-main');
      assert.deepEqual((await look()).strike, keysOf(left, 3));
      await page.keyboard.press('Space');
      let now = await look();
      assert.deepEqual([now.word, now.message, now.button], ['Paused', 'Paused. Nothing is counted.', 'Continue']);
      await strike(keysOf(left, 3));
      assert.deepEqual((await look()).strike, keysOf(left, 3), 'nothing is counted while paused');
      await page.keyboard.press('Space');
      assert.equal((await look()).word, 'Screen keys');

      // The pedal of a page turner sends the page keys, the arrows do the same: on past a step, back by a bar.
      await page.keyboard.press('PageDown');
      assert.deepEqual((await look()).strike, keysOf(left, 4));
      await page.keyboard.press('ArrowRight');
      now = await look();
      assert.deepEqual([now.bar, now.strike], [`Bar ${left.steps[5].bar}`, keysOf(left, 5)]);
      await page.keyboard.press('PageUp');
      now = await look();
      const start = left.steps.findIndex((step) => `Bar ${step.bar}` === now.bar);
      assert.ok(start < 5, now.bar);
      assert.deepEqual([now.message, now.strike], [`Back to bar ${left.steps[start].bar}.`, keysOf(left, start)]);

      // The menu by keyboard: in with Enter, round and round inside, out with Escape, back to where it was opened.
      const focused = () => page.evaluate(() => document.activeElement.dataset.id || document.activeElement.className);
      for (let i = 0; i < 40 && !/sg-menu/.test(await focused()); i++) await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      assert.equal((await look()).menu, true);
      const inside = () => page.evaluate(() => document.querySelector('.part-menu').contains(document.activeElement));
      const visited = new Set();
      for (let i = 0; i < 60; i++) {
        assert.equal(await inside(), true, `after ${i} Tabs`);
        visited.add(await focused());
        await page.keyboard.press('Tab');
      }
      assert.ok(visited.has('close') && visited.has('mode-follow') && visited.has('theme-dark'), [...visited].join(' '));
      await page.keyboard.press('Escape');
      now = await look();
      assert.deepEqual([now.menu, /sg-menu/.test(await focused())], [false, true]);
    });
  });

  test('play along: counted in at sixty percent, the song keeps time, what is missed is told; then just listening', LIMIT, async () => {
    const ears = () => {
      // The page's audio context, every source it starts, and when that is to sound.
      window.AudioContext = class extends AudioContext {
        constructor(...options) {
          super(...options);
          window.sound = this;
        }
      };
      window.sounds = [];
      for (const kind of [OscillatorNode, AudioBufferSourceNode]) {
        const { start } = AudioScheduledSourceNode.prototype;
        kind.prototype.start = function (when = 0, ...rest) {
          window.sounds.push({ when, now: this.context.currentTime });
          return start.call(this, when, ...rest);
        };
      }
    };
    await withPage({ size: { width: 1024, height: 768 }, init: ears }, async (hand) => {
      const { page, look, tap, spots, press, until, summary, settled, faults } = hand;
      await page.locator('[data-id="menu"]:visible').tap();
      await tap('mode-along');
      for (let i = 0; i < 8; i++) await tap('tempo-less');
      await tap('close');
      await tap('way-keys');
      await page.locator('.sg-menu').tap();
      await tap('section-7'); // two bars, so that the test is short
      let now = await look();
      const { firstStep, lastStep } = CHART.sections[7];
      assert.deepEqual([now.section, now.word, now.button], ['Bridge', 'Ready', 'Start']);
      assert.deepEqual(await faults(), []);
      assert.equal(await page.evaluate(() => window.sounds.length), 0);

      // The count is seen and heard: four beats at 70 to the minute.
      await page.evaluate(() => {
        window.counted = [];
        const watch = () => {
          const box = document.querySelector('.sg-count');
          const value = box && !box.closest('[hidden]') ? box.querySelector('.lbl')?.textContent.trim() || '' : '';
          if (value !== (window.counted.at(-1) || [''])[0]) window.counted.push([value, window.sounds.length]);
          requestAnimationFrame(watch);
        };
        watch();
      });
      // The first chord is struck as soon as the count is over. The song does not wait for it, and on a busy machine every question to the
      // page takes its time: where the keys are is asked before, and how the count went after.
      const chord = await spots(keysOf(CHART, firstStep));
      await page.locator('.sg-main').tap();
      await until(() => window.counted.filter(([value]) => value).length === 4 && window.counted.at(-1)[0] === '');
      await press(chord);
      const counted = await page.evaluate(() => window.counted);
      const sounds = await page.evaluate(() => window.sounds.map((sound) => sound.when));
      assert.deepEqual(counted.map(([value]) => value), ['1', '2', '3', '4', '']);
      const clicks = sounds.slice(0, counted.at(-1)[1]);
      assert.equal(clicks.length, 4, 'a click for every beat');
      const beat = 60 / (SONG.tempo[0].bpm * 0.6);
      for (let i = 1; i < 4; i++) {
        const heard = clicks[i] - clicks[i - 1];
        assert.ok(Math.abs(heard - beat) < 0.002, `a beat of ${heard} s, not ${beat}`);
      }

      // Then the hands rest and the song goes on without them.
      assert.ok(sounds.length > 4, 'the screen keys sound when they are struck');
      const strip = () => page.evaluate(() => document.querySelector('.part-strip .st-bar').getBoundingClientRect().left);
      const before = await strip();
      await until((from) => Math.abs(document.querySelector('.part-strip .st-bar').getBoundingClientRect().left - from) > 20, before);
      assert.equal((await look()).button, 'Pause');
      await summary();
      now = await look();
      const { intime, early, late, missed } = now.tally;
      assert.deepEqual([intime + early + late, missed], [1, lastStep - firstStep]);
      const sounded = await page.evaluate(() => window.sounds.length);
      assert.equal(sounded, sounds.length, 'but for the count and the keys struck the page makes no sound');

      // Listening: the page plays, and the marks go along; paused, both stop.
      await page.locator('[data-id="menu"]:visible').tap();
      await tap('mode-listen');
      await tap('close');
      assert.equal((await look()).button, 'Play');
      await page.locator('.sg-main').tap();
      const started = await look();
      await until(
        (was) => [...document.querySelectorAll('.part-keys .k.s-strike')].some((key) => !was.includes(Number(key.dataset.midi))),
        started.strike,
      );
      assert.equal((await look()).word, 'Playing');
      assert.ok(await page.evaluate(() => window.sounds.length) > 10, 'the song is put on the clock');
      await page.keyboard.press('Space');
      const paused = await look();
      assert.equal(paused.word, 'Paused');
      await page.waitForTimeout(400);
      assert.deepEqual((await look()).strike, paused.strike);

      // A call takes the sound: the page stops with it, says so, and goes on at a tap.
      await page.keyboard.press('Space');
      await until(() => document.querySelector('.sg-word').textContent.trim() === 'Playing');
      await page.evaluate(() => window.sound.suspend());
      await until(() => document.querySelector('.sg-word').textContent.trim() === 'Paused');
      now = await look();
      assert.deepEqual([now.message, now.button], ['The sound was interrupted. Press Continue.', 'Continue']);
      assert.deepEqual(await faults(), []);
      await settled();
      await page.locator('.sg-main').tap();
      await until(
        (was) => [...document.querySelectorAll('.part-keys .k.s-strike')].some((key) => !was.includes(Number(key.dataset.midi))),
        now.strike,
      );
      assert.equal(await page.evaluate(() => window.sound.state), 'running');
    });
  });

  test('what was played: told once that it is recorded, heard again, found among the recordings, named, and deleted', LIMIT, async () => {
    // Somebody who has practised here with a version that recorded nothing.
    const init = () => {
      if (localStorage.getItem('piano-follow:v1:checked') === null) localStorage.setItem('piano-follow:v1:checked', 'true');
    };
    await withPage({ size: PHONE, init }, async (hand) => {
      const { page, look, tap, strike, screen, summary, settled, until, faults } = hand;
      const { firstStep, lastStep } = CHART.sections[7]; // two bars, so that the test is short
      const openMenu = async () => {
        await page.locator('.part-pages [data-id="menu"]:visible, .sg-menu:visible').tap();
        await settled();
      };
      // The rows of the menu that lead to what was played.
      const rows = () => page.evaluate(() => ['replay', 'takes'].map((id) => (
        document.querySelector(`.part-menu[aria-label="Menu"] [data-id="${id}"]`)?.innerText.replace(/\s+/g, ' ').trim() ?? ''
      )));
      const entries = async () => (await page.locator('.part-takes [data-act="take"]:visible').allInnerTexts())
        .map((text) => text.replace(/\s+/g, ' ').trim());
      const wordIs = (word) => until((want) => (
        document.querySelector('.sg-word').textContent.replace(/\s+/g, ' ').trim().startsWith(want)
      ), word);
      const focused = () => page.evaluate(() => document.activeElement.dataset.id || '');
      const isListed = () => until(() => document.querySelector('.part-takes [data-act="take"]')?.getClientRects().length > 0);

      // Two bars in some eleven seconds (what is shorter than ten is not kept), with a wrong key on the way.
      await tap('way-keys');
      await openMenu();
      await tap('section-7');
      await settled();
      const count = lastStep - firstStep + 1;
      for (let step = firstStep; step <= lastStep; step++) {
        const keys = keysOf(CHART, step);
        if (step === firstStep + 2) {
          await strike(keys.at(-1) + 4);
          assert.equal((await look()).word, 'Wrong key');
          await page.waitForTimeout(1000); // it is there as long when it is heard again
        }
        if (step === lastStep) {
          await page.keyboard.press('Space');
          await until(() => document.querySelector('.view-notice.on'));
          assert.match((await look()).notice, /^(What you play is now|Now) recorded on this device/);
          assert.equal(await page.evaluate((key) => localStorage.getItem(`${key}recordingNoted`), STORE), 'true', 'it is said once');
          await page.keyboard.press('Space');
        }
        await strike(...keys);
        await page.waitForTimeout(10000 / count);
      }
      await summary();

      // Heard again: the keys, the wrong key and what was said of it, with a clock that runs.
      const again = page.locator('.part-pages [data-id="replay"]');
      assert.match((await again.innerText()).replace(/\s+/g, ' '), /^Hear it again 1\d s$/);
      assert.equal(await page.locator('.part-pages [data-id="takes"]').count(), 0, 'the only recording is this one');
      await until(() => getComputedStyle(document.querySelector('.view-notice .txt')).visibility === 'hidden');
      await again.tap();
      await wordIs('Replay');
      let now = await look();
      assert.deepEqual([now.screen, now.word, now.section, now.strike], ['practice', 'Replay', 'Bridge', keysOf(CHART, firstStep)]);
      assert.equal(await page.title(), 'Replay \u00b7 Piano');
      const clock = () => page.locator('.sg-tempo').textContent();
      assert.match(await clock(), /^0:0\d of 0:1\d$/);
      assert.deepEqual(await faults(), []);
      await until(() => /^That was /.test(document.querySelector('.sg-msg').textContent.trim()));
      now = await look();
      assert.ok(now.flags.some((name) => name.startsWith('Wrong key: ')), now.flags.join(', '));
      assert.deepEqual(now.strike, keysOf(CHART, firstStep + 2));
      assert.ok(Number((await clock()).slice(2, 4)) > 0, await clock());
      assert.deepEqual(await faults(), []);
      await page.keyboard.press('Escape');
      await screen('summary');
      await settled();
      await again.tap();
      await wordIs('Replay');
      await page.goBack();
      await screen('summary');

      // Among the recordings, by keyboard: heard from there it leads back there, to the one that was heard.
      await settled();
      await openMenu();
      const [hear, list] = await rows();
      assert.match(hear, /^Hear what you played 1\d s$/);
      assert.match(list, /^Recordings 1 of this song, made today at \d\d:\d\d$/);
      await tap('takes');
      await isListed();
      const [entry, ...others] = await entries();
      assert.deepEqual(others, []);
      const went = `${count} of ${count} confirmed \u00b7 1 wrong key`;
      assert.match(entry, new RegExp(`^\\d\\d:\\d\\d \u00b7 Bridge 1\\d s \u00b7 ${went}$`));
      for (let i = 0; i < 8 && !/^take-/.test(await focused()); i++) await page.keyboard.press('Tab');
      const chosen = await focused();
      await page.keyboard.press('Enter');
      await wordIs('Replay \u00b7 ');
      assert.deepEqual(await faults(), []);
      await page.keyboard.press('Escape');
      await isListed();
      assert.deepEqual([(await look()).screen, await focused()], ['summary', chosen]);

      // What was played last is heard over it, and that leads back to the page.
      await page.keyboard.press('Enter');
      await screen('practice'); // the word of the one before is still in the hidden sign
      await wordIs('Replay \u00b7 ');
      await openMenu();
      await tap('replay');
      await until(() => document.querySelector('.sg-word').textContent.trim() === 'Replay');
      await settled();
      await page.locator('.sg-done').tap();
      await screen('summary');
      assert.equal((await look()).menu, false);

      // A name, which is there the next day; and then it is deleted, and nothing leads to what there is not.
      await settled();
      await openMenu();
      await tap('takes');
      await isListed();
      await settled();
      await page.locator('.part-takes .sn-edit').tap();
      await page.locator('.part-takes input').fill('First try');
      await tap('save');
      await until(() => /First try/.test(document.querySelector('.part-takes [data-act="take"]')?.textContent));
      await page.reload();
      await hand.ready();
      await openMenu();
      assert.deepEqual([(await rows())[0], /^Recordings 1 of this song/.test((await rows())[1])], ['', true]);
      await tap('takes');
      await isListed();
      assert.match((await entries()).join(), /^First try \d\d:\d\d \u00b7 Bridge \u00b7 1\d s \u00b7 /);
      await settled();
      await page.locator('.part-takes .sn-edit').tap();
      await settled();
      await tap('ask');
      await settled();
      await tap('forget');
      await until(() => document.querySelector('.part-takes [data-slot="none"]').textContent.startsWith('Nothing of this song yet.'));
      await settled();
      await page.locator('.part-takes [data-id="menu"]').tap();
      await settled();
      assert.deepEqual(await rows(), ['', '']);

      // Switched off: no word of the page says that anything is recorded, now or on the next visit.
      const told = async () => (await page.evaluate(() => document.querySelector('#app').innerText)).replace(/\s+/g, ' ');
      const claims = (words) => words.replaceAll(/Nothing is recorded/g, '').match(/[^.]*\brecorded\b[^.]*/gi) ?? [];
      assert.ok(claims(await told()).length > 0);
      await tap('sw-replay');
      assert.deepEqual(claims(await told()), []);
      await page.reload();
      await hand.ready();
      const start = await told();
      assert.match(start, /Nothing is recorded/);
      assert.deepEqual(claims(start), []);
    });
  });

  test('a MIDI file from the device: opened, practised, there after a reload, and forgotten when told so', LIMIT, async () => {
    // Four bars of 4/4 at 120: a line for the right hand, whole notes for the left.
    const track = [0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20];
    for (const [i, midi] of [72, 74, 76, 77].entries()) {
      track.push(0x00, 0x90, midi, 90, 0x00, 0x90, 48 + i, 80);
      for (let beat = 1; beat < 4; beat++) track.push(0x60, 0x80, midi, 0, 0x00, 0x90, midi, 90); // 96 ticks: a beat
      track.push(0x60, 0x80, midi, 0, 0x00, 0x80, 48 + i, 0);
    }
    track.push(0x00, 0xff, 0x2f, 0x00);
    const file = Buffer.from([
      0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, // the header: one track, 96 ticks to the beat
      0x4d, 0x54, 0x72, 0x6b, 0, 0, track.length >> 8, track.length & 255, ...track,
    ]);
    await withPage({ size: PHONE }, async (hand) => {
      const { page, look, tap, strike, summary } = hand;
      const open = async (name, buffer) => {
        await page.locator('.part-songs [data-id="file"]').setInputFiles({ name, mimeType: 'audio/midi', buffer });
      };
      const songs = () => page.locator('.part-songs [data-id^="song-"]').allInnerTexts();
      await tap('songs');
      await open('notes.mid', Buffer.from('These are no notes at all.'));
      await page.locator('.part-songs .mn-err').waitFor();
      assert.match(await page.locator('.part-songs .mn-err').innerText(), /not a MIDI file/i);
      const were = (await songs()).length;

      await open('Morning tune.mid', file);
      await hand.until(() => /Morning tune/.test(document.querySelector('.part-pages .st-song').textContent));
      await hand.settled();
      if ((await look()).menu) await tap('close');
      assert.match(await page.locator('.part-pages').innerText(), /Morning tune/i);
      await tap('way-keys');
      let now = await look();
      assert.deepEqual([now.screen, now.bar, now.strike], ['practice', 'Bar 1', [48, 72]]);
      await strike(48, 72);
      for (let i = 0; i < 4; i++) await strike(i < 3 ? 72 : 74, ...(i < 3 ? [] : [49]));
      now = await look();
      assert.deepEqual([now.bar, now.strike], ['Bar 2', [74]]);

      await page.reload();
      await hand.ready();
      assert.match(await page.locator('.part-pages').innerText(), /Morning tune/i, 'the file is kept on the device');
      await tap('main');
      now = await look();
      assert.deepEqual([now.screen, now.bar], ['practice', 'Bar 2']);
      // To the end of the file. Its last key is struck by one finger, which is still on the glass when the summary comes
      // up under it: the browser makes a tap of that on a bar of the summary, and the page must not.
      for (let i = 0; i < 40 && now.screen === 'practice'; i++) {
        await strike(...now.strike);
        now = await look();
      }
      await summary();
      now = await look();
      assert.deepEqual([now.screen, now.heading, now.tally], ['summary', 'Song', { confirmed: 11, moved: 0, unplayed: 5 }]);

      // The other way to the songs leads through the menu.
      await tap('menu');
      await page.locator('.part-menu [data-id="songs"]').tap();
      assert.equal((await songs()).length, were + 1);
      await page.locator('.part-songs li', { hasText: 'Morning tune' }).locator('.sn-edit').tap();
      await tap('ask');
      await tap('forget');
      await hand.until((count) => document.querySelectorAll('.part-songs [data-id^="song-"]').length === count, were);
      assert.ok((await songs()).every((song) => !/Morning tune/i.test(song)), 'it is off the list');
      assert.equal(await page.evaluate((key) => localStorage.getItem(`${key}song`), STORE), null, 'nothing of it is left on the device');
    });
  });

  test('every window, both themes: turned and resized in the middle of a bar, nothing is cut, covered or small', LIMIT, async () => {
    const sizes = [[360, 640], [390, 664], [390, 844], [640, 360], [844, 390], [768, 1024], [1024, 768], [1200, 608], [1440, 900]];
    // And in Do Re Mi, whose names are half as wide again.
    for (const [scheme, locale] of [['light', 'en-GB'], ['dark', 'en-GB'], ['light', 'it-IT']]) {
      await withPage({ size: { width: 360, height: 640 }, scheme, locale }, async ({ page, look, tap, strike, play, faults }) => {
        await tap('way-keys');
        await play(CHART, 0, 11);
        const found = [];
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height });
          await page.waitForFunction(([w, h]) => {
            const stage = document.querySelector('.view-stage');
            return stage.clientWidth === w && stage.clientHeight === h;
          }, [width, height], WAIT);
          assert.deepEqual((await look()).strike, keysOf(CHART, 12), `${width}x${height}: the place is kept`);
          for (const fault of await faults()) found.push(`${width}x${height} ${scheme} ${locale}: ${fault}`);
          await strike(keysOf(CHART, 12).at(-1) + 4); // no neighbour: a finger that near a wanted key means that one
          assert.equal((await look()).word, 'Wrong key');
          for (const fault of await faults()) found.push(`${width}x${height} ${scheme} ${locale}, a wrong key: ${fault}`);
        }
        assert.deepEqual(found, []);
        // Where the system forces its own few colours, the key to strike must still differ from its neighbours.
        await page.emulateMedia({ forcedColors: 'active' });
        const fills = await page.evaluate(() => ['.k.w:not(.s-strike)', '.k.b:not(.s-strike)', '.k.s-strike'].map((key) => {
          const { backgroundColor, backgroundImage } = getComputedStyle(document.querySelector(`.part-keys ${key}`));
          return `${backgroundColor} ${backgroundImage}`;
        }));
        assert.equal(new Set(fills).size, 3, fills.join('; '));
      });
    }
  });

  test('the microphone: asked for by a tap, the sound check, and every match moves the page on', LIMIT, async (t) => {
    await withPage({ size: PHONE, stub: true }, async ({ page, look, tap, screen, until }) => {
      await tap('main');
      // On a busy machine the fake microphone can take longer to start than mic.js waits: the page then offers another try.
      for (let again = 0; ; again++) {
        await until(() => ['soundcheck', 'trouble'].includes(document.querySelector('#app').dataset.screen));
        if ((await look()).screen === 'soundcheck') break;
        assert.ok(again < 3, `no sound from the fake microphone: ${await page.locator('.part-pages').innerText()}`);
        t.diagnostic(`no audio from the fake microphone yet: "Try again" (${again + 1})`);
        await tap('main');
      }
      assert.equal((await look()).heading, 'Sound check');
      await until(() => /4 of 4 keys and the chord heard/i.test(document.querySelector('.part-pages').innerText));
      // What it found comes into view by itself: whoever plays has no hand free to scroll.
      await until(() => {
        const box = (part) => document.querySelector(`.part-pages ${part}`).getBoundingClientRect();
        return box('.sc-report').bottom <= box('.pg-foot').top;
      });
      await tap('main');
      await screen('practice');
      // (The first click may have been a match already: then the sign shows ticks for a moment, and no word.)
      assert.match((await look()).word, /^(Listening|Hears.*|)$/);
      await until(() => document.querySelector('.sg-bar').textContent.trim() === 'Bar 1');
      await until(() => document.querySelectorAll('.part-strip .st-mark, .sg-last[aria-label]').length > 0);

      // Paused, it still listens, and counts nothing.
      await page.keyboard.press('Space');
      const paused = await look();
      assert.equal(paused.word, 'Paused');
      await page.waitForTimeout(1200);
      assert.deepEqual((await look()).strike, paused.strike);
      assert.equal(await page.evaluate((key) => localStorage.getItem(`${key}checked`), STORE), 'true', 'the check is not asked for again');
    });
  });

  // What somebody opens where nothing is kept.
  const TUNE = Buffer.from(tuneBytes({ bars: 4 }));
  const TUNE_CHART = buildChart(songFromMidi(parseMidi(TUNE), { id: 'tune', title: 'Tune' }), { hands: 'both', transpose: 0 });
  async function openTune({ frame, screen, look, settled }) {
    assert.equal((await look()).screen, 'empty');
    await frame.locator('.part-pages [type="file"]').setInputFiles({ name: 'Evening tune.mid', mimeType: 'audio/midi', buffer: TUNE });
    await screen('start');
    assert.match(await frame.locator('.part-pages').innerText(), /Evening tune/i);
    // In full where the band of the page has room for it.
    assert.match((await look()).notice, /^(It could not be kept\. The song stays until the page is closed|Not kept in this browser)\.$/);
    await settled();
  }

  const WITH_FIRST_PAGE = { ...LIMIT, skip: NO_FIRST_PAGE };
  test('what may be refused: the microphone, the storage, and all of it in a sandboxed frame', WITH_FIRST_PAGE, async () => {
    const refuse = () => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
      for (const name of ['localStorage', 'indexedDB']) {
        Object.defineProperty(window, name, {
          get() {
            throw new DOMException('The operation is insecure.', 'SecurityError');
          },
        });
      }
    };
    await withPage({ size: PHONE, bare: true, init: refuse }, async (hand) => {
      const { page, look, tap, play, screen } = hand;
      await openTune(hand);
      await tap('main');
      await screen('trouble');
      const words = (await page.locator('.part-pages').innerText()).replace(/\s+/g, ' ');
      assert.match(words, /microphone/i);
      assert.match(words, /screen keys/i, 'there is another way to go on');
      // Taken by a tool that clicks for the person: such a click has no press before it, or one of long ago.
      await page.waitForTimeout(2100);
      await page.locator('[data-id="way-keys"]').dispatchEvent('click', { detail: 1 });
      await screen('practice');
      await play(TUNE_CHART, 0, 3);
      assert.equal((await look()).screen, 'practice');
      await page.locator('.sg-menu').tap();
      const menu = page.locator('.part-menu:not(.part-songs)');
      assert.match(await menu.innerText(), /keeps nothing for this page/i, 'what is not kept is said');
    });

    // What the frame was not given is not asked for, or the browser would note it on the console: it does for the
    // microphone alone, which the person has asked for.
    const expected = /Permissions policy violation: microphone/i;
    await withPage({ size: DESK, at: 'frame.html', bare: true, expected }, async (hand) => {
      const { look, tap, strike, play, frame, screen } = hand;
      assert.equal(await frame.evaluate(() => window.origin), 'null');
      await openTune(hand);
      assert.equal(await frame.locator('[data-id="way-midi"]').count(), 0, 'nor is it offered');
      await tap('main');
      await screen('trouble');
      await tap('way-keys');
      await play(TUNE_CHART, 0, 6);
      await strike(keysOf(TUNE_CHART, 7)[0] + 3); // (a finger right beside the key that is asked for is taken for it)
      const now = await look();
      assert.deepEqual([now.screen, now.word], ['practice', 'Wrong key']);
    });
  });

  test('a browser that gives no answer about its songs: the first words, a page that waits, and on without', WITH_FIRST_PAGE, async () => {
    const init = () => {
      IDBFactory.prototype.open = () => ({});
      localStorage.setItem('piano-follow:v1:current', '"own-1"'); // there was one
      window.shown = [];
      const note = () => {
        const app = document.querySelector('#app');
        const boot = document.querySelector('#boot');
        if (!app || !boot) return;
        const now = [app.dataset.screen || '', boot.getClientRects().length > 0 && boot.textContent].join();
        if (now !== window.shown.at(-1)) window.shown.push(now);
      };
      new MutationObserver(note).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-screen'] });
    };
    await withPage({ size: PHONE, bare: true, init }, async ({ page }) => {
      assert.deepEqual(await page.evaluate(() => window.shown), [',Loading the page.', 'loading,false', 'empty,false']);
      const words = (await page.locator('.part-pages').innerText()).replace(/\s+/g, ' ');
      assert.match(words, /The songs in this browser could not be read\. Reload the page to try again\./);
    });
  });
});
