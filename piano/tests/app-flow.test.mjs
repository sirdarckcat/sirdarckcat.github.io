// The controller in a real browser: startApp() with the fake view of tests/fixtures and the real modules round it
// (IndexedDB with the songs, localStorage, one AudioContext made in a click, synth.js, midi-in.js, mic.js with its
// worklet and worker). Three ways in: the screen keys through the first section, a stand-in for a MIDI keyboard,
// and the microphone, which is Chromium's fake one playing clicks to the stub engine of tests/fixtures. A browser
// in another language, which says what the notes are called. And the songs a person opens, from one visit to the next.
// Run: node --test piano/tests/app-flow.test.mjs      (about half a minute; one browser, closed at the end)
//
// Nothing here depends on how well anything hears: the stub engine takes every click for the key it was told to
// wait for (see its header), which is all that is needed to see a match move the session on.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openedSong } from './fixtures/opened.js';
import { SONG_FILE } from './fixtures/song.js';
import { chromium, withoutWorker } from './pw.mjs';
import { startServer } from './serve.mjs';

const PIANO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RATE = 44100;
const STORE = 'piano-follow:v1:';
const STUB = './piano/tests/fixtures/stub-engine.js'; // as seen from the page
const WAIT = { timeout: 30000, polling: 50 };
// The song these tests play. Its id is made of the bytes of its file, and is the same wherever that is opened.
const { record: { id: SONG_ID } } = await openedSong(fs.readFileSync(SONG_FILE), 'The_Entertainer.mid');

const PAGE_HTML = `<!doctype html>
<meta charset="utf-8">
<title>app flow test</title>
<div id="app"></div>
<button id="start-keys">keys</button>
<button id="start-midi">midi</button>
<button id="start-mic">mic</button>
<button id="retry">retry</button>
<script type="module" src="./page.js"></script>
`;

// The page under test. The buttons are there because a browser gives sound and a microphone only to a real click.
const PAGE_JS = `import { startApp } from './piano/app.js';
import { indexedBox } from './piano/library.js';
import { parseMidi } from './piano/midifile.js';
import { encodeSong, songFromMidi } from './piano/song.js';
import { createFakeView } from './piano/tests/fixtures/fake-view.js';
import { tuneBytes } from './piano/tests/fixtures/midi-bytes.js';
import { openedSong } from './piano/tests/fixtures/opened.js';
import { SONG_FILE } from './piano/tests/fixtures/song.js';

const T = (window.T = { view: null, app: null, contexts: [], midi: null, locks: [] });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every AudioContext the page makes is written down: there must be exactly one, made in a click.
const RealContext = window.AudioContext;
window.AudioContext = class extends RealContext {
  constructor(...args) {
    super(...args);
    T.contexts.push(this);
  }
};

// What a visit before this one has left: the song these tests play, opened from its file.
T.keep = async () => {
  const bytes = new Uint8Array(await (await fetch(SONG_FILE)).arrayBuffer());
  const { record, contents } = await openedSong(bytes, 'The_Entertainer.mid');
  const box = indexedBox(indexedDB);
  await box.open();
  await box.put(record, contents, '');
  box.close();
};
// What the version before the library has left: the one song it kept, and what was played of it.
T.keepOld = () => {
  const song = songFromMidi(parseMidi(tuneBytes()), { id: 'imported', title: 'My old tune', credit: 'Imported from a MIDI file' });
  const kept = {
    song: encodeSong({ ...song, lyrics: [] }), current: 'imported', places: { imported: { tick: 4320 } },
    best: { 'imported|both|follow|Song': { confirmed: 20, steps: 24 } },
  };
  for (const [name, value] of Object.entries(kept)) localStorage.setItem('${STORE}' + name, JSON.stringify(value));
};

// Starts the app and waits for the first page with something on it. Whatever came before that was the page that waits.
T.boot = async (env = {}) => {
  T.view = createFakeView();
  T.app = startApp({ root: document.getElementById('app'), createView: T.view.createView, env });
  await T.app.ready;
  const screens = T.view.models.map((model) => model.screen);
  if (screens.slice(0, -1).some((screen) => screen !== 'loading')) T.view.problems.push('drawn at the start: ' + screens);
  return T.view.last.screen;
};
// One action after another, each with all that comes of it.
T.act = async (...actions) => {
  for (const action of actions) {
    T.view.send(action);
    await T.app.settled();
  }
};
// Opens files together. The name of each says how many bars it has.
T.open = (...names) => T.act({ type: 'import', files: names.map((name) => new File([tuneBytes({ bars: parseInt(name) })], name)) });
for (const input of ['keys', 'midi', 'mic']) {
  document.getElementById('start-' + input).addEventListener('click', () => T.view.send({ type: 'start', input }));
}
document.getElementById('retry').addEventListener('click', () => T.view.send({ type: 'retry' }));

// The last Model, without the chart and the long lists, as something a test can be sent.
T.look = () => {
  const model = T.view.last;
  const practice = model.practice && {
    ...model.practice,
    results: undefined,
    statuses: model.practice.results.slice(0, 80).map((result) => result.status),
    keys: model.practice.step < model.chart.steps.length ? model.chart.steps[model.practice.step].notes.map((note) => note.midi) : [],
    bar: model.chart.steps[Math.min(model.practice.step, model.chart.steps.length - 1)].bar,
  };
  const summary = model.summary && { ...model.summary, bars: model.summary.bars.length };
  return JSON.parse(JSON.stringify({
    ...model,
    chart: model.chart ? { steps: model.chart.steps.length, hands: model.chart.hands } : null,
    practice,
    summary,
  }));
};
T.problems = () => T.view.problems.slice(0, 10);
T.stored = (name) => JSON.parse(localStorage.getItem('${STORE}' + name));

// A stand-in for the browser's Web MIDI: one keyboard, whose keys the test plays.
T.fakeMidi = () => {
  const listeners = new Set();
  const changes = new Set();
  const port = {
    name: 'Stand-in keyboard', manufacturer: '', state: 'connected', connection: 'closed',
    addEventListener: (type, listener) => type === 'midimessage' && listeners.add(listener),
    removeEventListener: (type, listener) => listeners.delete(listener),
    open: () => ((port.connection = 'open'), Promise.resolve(port)),
    close: () => ((port.connection = 'closed'), Promise.resolve(port)),
  };
  const access = {
    inputs: new Map([['input-1', port]]),
    addEventListener: (type, listener) => type === 'statechange' && changes.add(listener),
    removeEventListener: (type, listener) => changes.delete(listener),
  };
  T.midi = {
    asked: 0,
    options: null,
    listeners,
    send: (bytes) => [...listeners].forEach((listener) => listener({ data: Uint8Array.from(bytes), timeStamp: performance.now() })),
    unplug() {
      port.state = 'disconnected';
      access.inputs.clear();
      [...changes].forEach((listener) => listener({ port }));
    },
  };
  Object.defineProperty(navigator, 'requestMIDIAccess', {
    configurable: true,
    value: (options) => {
      T.midi.asked += 1;
      T.midi.options = options;
      return Promise.resolve(access);
    },
  });
};

T.screenKey = (midi, down) => T.view.send({ type: 'key', midi, down, velocity: down ? 0.8 : 0 });
T.midiKey = (midi, down) => T.midi.send([down ? 0x90 : 0x80, midi, down ? 100 : 0]);
// A strike: the keys down together, held a moment, let go, and a breath before the next.
T.strike = async (keys, press) => {
  for (const midi of keys) press(midi, true);
  await sleep(45);
  for (const midi of keys) press(midi, false);
  await sleep(45);
};
// Plays the next steps right, one strike each, and says how each ended.
T.play = async (count, press) => {
  const ends = [];
  for (let i = 0; i < count && T.view.last.screen === 'practice'; i++) {
    const model = T.view.last;
    const step = model.practice.step;
    await T.strike(model.chart.steps[step].notes.map((note) => note.midi), press);
    const last = T.view.last.practice.lastAdvance;
    ends.push(last && last.step === step ? last.status : 'nothing');
  }
  return ends;
};
window.pageReady = true;
`;

/** Writes a mono 16-bit PCM WAV file at 44.1 kHz; `sample(n)` gives frame n as an integer. */
function writeWav(file, frames, sample) {
  const data = Buffer.alloc(frames * 2);
  for (let n = 0; n < frames; n++) data.writeInt16LE(sample(n), n * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, data]));
}

let tmp; // the temporary folder: the site and the WAV file
let site; // serve.mjs on the site
let browser;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-app-flow-'));
  const root = path.join(tmp, 'site');
  fs.mkdirSync(root);
  fs.symlinkSync(PIANO, path.join(root, 'piano'), 'dir');
  fs.writeFileSync(path.join(root, 'page.html'), PAGE_HTML);
  fs.writeFileSync(path.join(root, 'page.js'), PAGE_JS);
  // What the fake microphone plays, round and round: a click of 10 ms at half of full scale every 0.4 s, over the
  // faintest noise (a room: exact zeros would be taken for a dead microphone). Two seconds are a multiple of the
  // 441 frames Chromium pads a looping file to.
  const starts = [0.2, 0.6, 1.0, 1.4, 1.8].map((seconds) => Math.round(seconds * RATE));
  let seed = 1;
  writeWav(path.join(tmp, 'clicks.wav'), 2 * RATE, (n) => {
    const start = starts.find((at) => n >= at && n < at + 441);
    if (start !== undefined) return Math.round(16384 * Math.cos((2 * Math.PI * 1000 * (n - start)) / RATE));
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 16) & 1 ? 1 : -1;
  });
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
 * Runs `body(page, visit)` on a fresh page in a context of its own (its own localStorage and its own songs; `options` are for
 * the context) and closes it. The song these tests play is kept there, unless it is to be `bare`. Whatever the test did, at the
 * end no Model may have been unsound, nothing may have thrown on the page, and the page may have asked the network for nothing
 * but its own files.
 */
async function withPage(body, { bare = false, ...options } = {}) {
  const context = await browser.newContext(options);
  await context.addInitScript(withoutWorker);
  const page = await context.newPage();
  const log = [];
  const requests = [];
  page.on('console', (message) => log.push(`${message.type()}: ${message.text()}`));
  page.on('pageerror', (error) => log.push(`PAGE ERROR ${error.message}`));
  page.on('request', (request) => requests.push(request.url()));
  const open = async () => {
    await page.goto(`${site.url}/page.html`);
    await page.waitForFunction(() => window.pageReady, null, WAIT);
  };
  try {
    await open();
    if (!bare) await page.evaluate(() => T.keep());
    await body(page, open);
    assert.deepEqual(await page.evaluate(() => T.problems()), [], 'every Model rendered in the browser is sound');
    assert.deepEqual(
      log.filter((line) => line.startsWith('PAGE ERROR') || line.startsWith('error:')),
      [],
      'nothing went wrong on the page',
    );
    const foreign = requests.filter((url) => !url.startsWith(`${site.url}/`) && !url.startsWith('blob:') && !url.startsWith('data:'));
    assert.deepEqual(foreign, [], 'the page asks the network for nothing but its own files');
    if (bare) assert.deepEqual(requests.filter((url) => url.includes('/songs/')), [], 'and for no song');
  } catch (error) {
    const seen = await page
      .evaluate(() => JSON.stringify({ look: T.view && T.look(), problems: T.view && T.problems() }))
      .catch(() => '(the page did not answer)');
    error.message += `\n--- console of the page ---\n${log.slice(-30).join('\n')}\n--- the last Model ---\n${seen.slice(0, 3000)}`;
    throw error;
  } finally {
    await page.evaluate(() => window.T && T.app && T.app.destroy()).catch(() => {});
    await context.close();
  }
}

const look = (page) => page.evaluate(() => T.look());

/**
 * Waits for the microphone that a click just asked for until it listens and the screen `wanted` shows. Where
 * mic.js gave up because no audio arrived in the five seconds it allows (on a busy machine Chromium's fake
 * microphone can take longer to start), the trouble screen says so and offers to try again: this presses that, as
 * a person would, three times at most. Any other trouble fails the test. `t` is told how often it was needed.
 */
async function untilListening(page, wanted, t) {
  for (let again = 0; ; again++) {
    await page.waitForFunction(
      (screen) => T.view.last.screen === 'trouble' || (T.view.last.screen === screen && T.view.last.input.status === 'listening'),
      wanted,
      WAIT,
    );
    const model = await look(page);
    if (model.screen === wanted) return;
    assert.deepEqual([model.trouble.code, model.trouble.canRetry], ['context-failed', true], JSON.stringify(model.trouble));
    assert.match(model.trouble.detail, /^no audio arrived/);
    assert.ok(again < 3, 'the fake microphone delivered no audio in four tries');
    t.diagnostic(`no audio from the fake microphone within mic.js's limit: pressing "try again" (${again + 1})`);
    await page.click('#retry');
  }
}
const SLOW = { timeout: 180000 }; // a limit for a browser that hangs; each test takes a few seconds

describe('the app in Chromium, with the fake view and the real modules', () => {
  test('screen keys: nothing before the click, then the whole first section, a summary, and the place kept', SLOW, async () => {
    await withPage(async (page, open) => {
      assert.equal(await page.evaluate(() => T.boot()), 'start');
      let model = await look(page);
      assert.deepEqual(
        [model.song.id, model.song.keyName, model.chart.steps, model.input.source],
        [SONG_ID, 'D\u266d major', 952, 'none'],
      );
      assert.equal(await page.evaluate(() => T.contexts.length), 0, 'no audio context before a click');

      await page.click('#start-keys');
      await page.waitForFunction(() => T.view.last.screen === 'practice' && T.view.last.input.status === 'listening', null, WAIT);
      assert.deepEqual(
        await page.evaluate(() => [T.contexts.length, T.contexts[0].state]),
        [1, 'running'],
        'one context, made in the click, and running',
      );
      model = await look(page);
      assert.deepEqual(
        [model.input.source, model.practice.state, model.practice.step, model.practice.message],
        ['keys', 'playing', 0, 'Play all six keys.'],
      );
      assert.deepEqual(model.practice.range, { from: 0, to: 105 });

      // A wrong key first: named, and nothing moves.
      await page.evaluate(() => T.strike([54], T.screenKey));
      model = await look(page);
      assert.deepEqual([model.practice.step, model.practice.verdict.kind, model.practice.verdict.wrong], [0, 'wrong', [54]]);
      assert.equal(model.practice.message, 'That was G\u266d. It is not in this chord.');

      // The section, step by step, on the audio context's own clock.
      const ends = await page.evaluate(() => T.play(106, T.screenKey));
      assert.deepEqual(ends, new Array(106).fill('hit'), 'every step ends as a hit');
      model = await look(page);
      assert.equal(model.screen, 'summary');
      assert.deepEqual(
        [model.summary.title, model.summary.steps, model.summary.confirmed, model.summary.wrong, model.summary.timed, model.summary.next],
        ['Part A 1', 106, 106, 1, false, { section: 1, name: 'Part A 2' }],
      );
      assert.equal(model.summary.spots.length, 1);
      assert.deepEqual([model.practice.state, model.practice.step], ['finished', 952]);
      assert.equal(await page.evaluate(() => T.contexts.length), 1, 'still the one context');

      // What the browser's own storage now holds.
      const stored = await page.evaluate(() => [T.stored('settings').input, T.stored('best'), Object.keys(T.stored('places'))]);
      assert.deepEqual(
        stored,
        ['keys', { [`${SONG_ID}|both|follow|Part A 1`]: { confirmed: 106, steps: 106 } }, [SONG_ID]],
      );

      // On to the next section, into its second bar; then the page is loaded again, as on the next visit.
      await page.evaluate(() => T.view.send({ type: 'next' }));
      assert.deepEqual(await page.evaluate(() => T.play(16, T.screenKey)), new Array(16).fill('hit'));
      const left = await look(page);
      assert.deepEqual([left.screen, left.practice.step, left.practice.section, left.practice.bar], ['practice', 122, 1, 10]);
      await page.evaluate(() => T.app.destroy());
      await open();
      assert.equal(await page.evaluate(() => T.boot()), 'start');
      model = await look(page);
      assert.equal(model.settings.input, 'keys', 'the settings are back');
      await page.click('#start-keys');
      await page.waitForFunction(() => T.view.last.screen === 'practice', null, WAIT);
      model = await look(page);
      assert.deepEqual([model.practice.section, model.practice.bar], [1, 10], 'taken up in the bar it was left in');
      assert.equal(model.practice.step, 119, 'at its first step');
      await page.evaluate(() => T.view.send({ type: 'menu', open: true }));
      model = await look(page);
      assert.deepEqual(
        model.menu.sections.slice(0, 3).map((section) => [section.letter, section.done, section.current]),
        [['A', 1, false], ['B', 0, true], ['C', 0, false]],
      );
      assert.equal(model.menu.storage, '', 'storage works here, so nothing is said about it');
    });
  });

  test('a browser in Spanish: Do Re Mi, until the person says otherwise in the middle of play; there sheet music too', SLOW, async () => {
    await withPage(async (page, open) => {
      const called = async () => {
        const { settings, song, practice } = await look(page);
        return [settings.names, song.keyName, practice && practice.message];
      };
      await page.evaluate(() => T.boot());
      assert.deepEqual(await called(), ['solfege', 'Re\u266d major', null]);
      await page.click('#start-keys');
      await page.waitForFunction(() => T.view.last.screen === 'practice' && T.view.last.input.status === 'listening', null, WAIT);
      assert.deepEqual(await page.evaluate(() => T.play(4, T.screenKey)), ['hit', 'hit', 'hit', 'hit']);
      await page.evaluate(() => T.strike([74], T.screenKey));
      const line = (struck, asked) => `That was ${struck}. Play ${asked}. It is the black key just to the left.`;
      assert.deepEqual(await called(), ['solfege', 'Re\u266d major', line('Re', 'Re\u266d')]);
      await page.evaluate(() => T.view.send({ type: 'set', key: 'names', value: 'letters' }));
      assert.deepEqual(await called(), ['letters', 'D\u266d major', line('D', 'D\u266d')]);
      const shown = async () => {
        const { settings } = await look(page);
        return [settings.score, settings.chordNames];
      };
      assert.deepEqual(await shown(), ['names', true]);
      await page.evaluate(() => T.view.send({ type: 'set', key: 'score', value: 'staff' }));
      assert.deepEqual(await shown(), ['staff', false]);
      assert.deepEqual(await called(), ['letters', 'D\u266d major', line('D', 'D\u266d')], 'what is said stays in names');
      assert.deepEqual(await page.evaluate(() => T.play(2, T.screenKey)), ['hit', 'hit'], 'play goes on where it was');
      await page.evaluate(() => T.app.destroy());
      await open();
      await page.evaluate(() => T.boot());
      assert.deepEqual(await called(), ['letters', 'D\u266d major', null]);
      assert.deepEqual(await shown(), ['staff', false]);
    }, { locale: 'es-ES' });
  });

  test('a MIDI keyboard (a stand-in for Web MIDI): asked for in the click, and its keys move the session', SLOW, async () => {
    await withPage(async (page) => {
      await page.evaluate(() => T.fakeMidi());
      await page.evaluate(() => T.boot());
      let model = await look(page);
      assert.equal(model.input.midiAvailable, true);
      assert.equal(await page.evaluate(() => T.midi.asked), 0, 'MIDI is not asked for before the click');

      await page.click('#start-midi');
      await page.waitForFunction(() => T.view.last.screen === 'practice' && T.view.last.input.status === 'listening', null, WAIT);
      model = await look(page);
      assert.deepEqual([model.input.source, model.input.device, model.input.warnings], ['midi', 'Stand-in keyboard', []]);
      assert.deepEqual(
        await page.evaluate(() => [T.midi.asked, T.midi.options, T.contexts.length, T.contexts[0].state]),
        [1, { sysex: false }, 1, 'running'],
      );

      const ends = await page.evaluate(() => T.play(12, T.midiKey));
      assert.deepEqual(ends, new Array(12).fill('hit'));
      model = await look(page);
      assert.deepEqual([model.practice.step, model.practice.statuses.filter((status) => status === 'hit').length], [12, 12]);
      // A slip: the key next to the one wanted.
      const wanted = model.practice.keys;
      await page.evaluate((midi) => T.strike([midi], T.midiKey), wanted[0] + 1);
      model = await look(page);
      assert.deepEqual([model.practice.step, model.practice.verdict.kind, model.practice.verdict.wrong], [12, 'wrong', [wanted[0] + 1]]);
      // A pedal message, a clock tick and a note-on with velocity 0 are no strikes.
      await page.evaluate((midi) => [[0xb0, 64, 127], [0xf8], [0x90, midi, 0]].forEach((bytes) => T.midi.send(bytes)), wanted[0]);
      assert.equal((await look(page)).practice.step, 12);
      assert.deepEqual(await page.evaluate(() => T.play(2, T.midiKey)), ['hit', 'hit']);

      // Unplugged: a warning, no error; the practice stays where it is.
      await page.evaluate(() => T.midi.unplug());
      model = await look(page);
      assert.deepEqual(
        [model.screen, model.input.status, model.input.device, model.input.warnings.map((warning) => warning.code)],
        ['practice', 'listening', '', ['no-midi-keyboard']],
      );
      assert.equal(model.practice.step, 14);
      // The app lets go of the keyboard when it is told to stop.
      await page.evaluate(() => T.app.destroy());
      assert.equal(await page.evaluate(() => T.midi.listeners.size), 0);
    });
  });

  test('the microphone: Chromium\'s fake one and the stub engine; a match from the stub moves the session on', SLOW, async (t) => {
    await withPage(async (page, open) => {
      const env = { mic: { urls: { engine: STUB } } };
      await page.evaluate((given) => T.boot(given), env);
      await page.click('#start-mic');
      // First use: the sound check. The stub takes every click for the key asked for.
      await untilListening(page, 'soundcheck', t);
      let model = await look(page);
      assert.deepEqual([model.input.source, model.input.status], ['mic', 'listening']);
      assert.deepEqual(model.soundcheck.keys.map((key) => key.midi), [44, 56, 61, 77]);
      assert.deepEqual(
        await page.evaluate(() => [T.contexts.length, T.contexts[0].state]),
        [1, 'running'],
        'the microphone and the synth share the one context',
      );
      await page.waitForFunction(() => T.view.last.soundcheck && T.view.last.soundcheck.finished, null, WAIT);
      model = await look(page);
      assert.deepEqual(model.soundcheck.keys.map((key) => key.state), ['done', 'done', 'done', 'done']);
      assert.deepEqual([model.soundcheck.chord.keys.length, model.soundcheck.chord.state], [6, 'done'], 'and the chord it begins with');
      assert.equal(model.soundcheck.level, 'good', 'clicks at half of full scale arrive at a good level');
      assert.ok(
        await page.evaluate(() => T.view.heard.length > 10 && T.view.heard.every((heard) => heard.level <= 0)),
        'what is heard reaches the view',
      );

      // Start playing: from here every click is a match for the step the app waits at. (Looked at before one can come.)
      model = await page.evaluate(() => {
        T.view.send({ type: 'soundcheck-done' });
        return T.look();
      });
      assert.deepEqual([model.screen, model.practice.state, model.practice.step], ['practice', 'playing', 0]);
      await page.waitForFunction(() => T.view.last.practice.step >= 4, null, WAIT);
      model = await look(page);
      assert.deepEqual(model.practice.statuses.slice(0, 4), ['hit', 'hit', 'hit', 'hit'], 'a match from the stub moves the session on');
      assert.equal(model.practice.lastAdvance.status, 'hit');
      assert.equal(await page.evaluate(() => T.stored('checked')), true);
      await page.waitForFunction(() => localStorage.getItem('piano-follow:v1:profile') !== null, null, WAIT);
      const profile = await page.evaluate(() => T.stored('profile'));
      assert.equal(profile.stub.sampleRate, RATE, 'the engine\'s profile is stored as the engine gave it');

      // Paused: the microphone keeps running, and nothing is counted.
      await page.evaluate(() => T.view.send({ type: 'pause' }));
      const paused = await look(page);
      assert.deepEqual(
        [paused.practice.state, paused.practice.message, paused.input.status],
        ['paused', 'Paused. Nothing is counted.', 'listening'],
      );
      const heardBefore = await page.evaluate(() => T.view.heard.length);
      await page.waitForFunction((count) => T.view.heard.length > count + 15, heardBefore, WAIT); // more than a second of clicks
      assert.equal((await look(page)).practice.step, paused.practice.step, 'no step is taken while paused');
      await page.evaluate(() => T.view.send({ type: 'pause' }));
      await page.waitForFunction((step) => T.view.last.practice.step > step, paused.practice.step, WAIT);

      // The next visit: no sound check a second time, and the engine is given back what it learned.
      await page.evaluate(() => T.app.destroy());
      await open();
      await page.evaluate((given) => T.boot(given), env);
      await page.click('#start-mic');
      await untilListening(page, 'practice', t);
      const from = (await look(page)).practice.step;
      await page.waitForFunction((step) => T.view.last.practice.step > step, from, WAIT);
      await page.evaluate(() => T.view.send({ type: 'pause' })); // which saves the profile of this visit's engine
      await page.waitForFunction(() => {
        const stored = T.stored('profile');
        return stored && stored.stub && stored.stub.profile !== null;
      }, null, WAIT);
      const second = await page.evaluate(() => T.stored('profile'));
      assert.equal(second.stub.profile.stub.sampleRate, RATE, 'this visit\'s engine was created with the profile of the visit before');
    });
  });

  test('the microphone refused: the trouble screen with mic.js\'s own words, and each way on works', SLOW, async (t) => {
    await withPage(async (page) => {
      await page.evaluate(() => {
        T.refusals = 0;
        T.answerMs = 600; // nobody who reads the question can be faster
        T.realGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async () => {
          T.refusals += 1;
          if (T.answerMs) await new Promise((resolve) => setTimeout(resolve, T.answerMs));
          throw new DOMException('Permission denied', 'NotAllowedError');
        };
      });
      await page.evaluate((stub) => T.boot({ mic: { urls: { engine: stub } } }), STUB);
      await page.click('#start-mic');
      await page.waitForFunction(() => T.view.last.screen === 'trouble', null, WAIT);
      let model = await look(page);
      assert.deepEqual(
        [model.trouble.code, model.trouble.canRetry, model.trouble.ways],
        ['permission-denied', true, ['midi', 'keys', 'listen']],
      );
      assert.equal(model.trouble.message, 'The microphone was not allowed.');
      assert.match(model.trouble.hint, /^Try again and choose Allow\./, 'it names the button of the page');
      assert.match(model.trouble.detail, /NotAllowedError/);
      assert.deepEqual([model.input.source, model.input.status], ['none', 'off']);
      assert.equal(await page.evaluate(() => T.refusals), 1);

      // Try again: now the browser refuses at once, and nobody has been asked.
      await page.evaluate(() => (T.answerMs = 0));
      await page.click('#retry');
      await page.waitForFunction(() => T.refusals === 2 && T.view.last.screen === 'trouble', null, WAIT);
      model = await look(page);
      assert.deepEqual([model.trouble.code, model.trouble.canRetry], ['permission-denied', true]);
      assert.equal(model.trouble.message, 'The browser refused the microphone without asking you.');
      assert.match(model.trouble.hint, /^Allow the microphone for this site .* open it in Safari or Chrome instead\.$/);

      // And again, now allowed: the tap asks again, and the sound check comes up.
      await page.evaluate(() => (navigator.mediaDevices.getUserMedia = T.realGetUserMedia));
      await page.click('#retry');
      await untilListening(page, 'soundcheck', t);
      // Away from the microphone to the screen keys, in the middle of the check.
      await page.click('#start-keys');
      await page.waitForFunction(() => T.view.last.screen === 'practice' && T.view.last.input.source === 'keys', null, WAIT);
      assert.deepEqual(await page.evaluate(() => T.play(3, T.screenKey)), ['hit', 'hit', 'hit']);
      // And just listening: the app plays, the part runs by the clock, the frames carry the song time.
      await page.evaluate(() => T.view.send({ type: 'listen' }));
      await page.waitForFunction(() => T.view.frames.length > 20, null, WAIT);
      model = await look(page);
      assert.deepEqual([model.settings.mode, model.practice.state, model.input.source], ['listen', 'playing', 'none']);
      const frames = await page.evaluate(() => T.view.frames.slice(-20));
      assert.ok(frames.every((time, i) => i === 0 || time >= frames[i - 1]), 'the song time only goes forward');
      assert.equal(await page.evaluate(() => T.contexts.length), 1);
    });
  });
});

describe('the songs a person opens, in the storage of a real browser', () => {
  const songsOf = (page) => page.evaluate(async () => {
    await T.act({ type: 'menu', open: true, at: 'songs' });
    return T.view.last.menu.songs.map(({ title, current, kept }) => [title, current, kept]);
  });
  const startKeys = async (page) => {
    await page.click('#start-keys');
    await page.waitForFunction(() => T.view.last.screen === 'practice' && T.view.last.input.status === 'listening', null, WAIT);
  };
  const said = async (page) => {
    const { screen, song, notice } = await look(page);
    return [screen, song.title, notice && notice.text];
  };

  test('two files are there on the next visit, each with its title, its place and its best pass; one deleted is gone', SLOW, async () => {
    await withPage(async (page, open) => {
      assert.equal(await page.evaluate(() => T.boot()), 'empty');
      await page.evaluate(() => T.open('8 bars.mid', '4 bars.mid'));
      assert.deepEqual(await said(page), ['start', '8 bars', '2 songs added.']);
      const [first, second] = await page.evaluate(async () => {
        await T.act({ type: 'menu', open: true, at: 'songs' });
        const ids = T.view.last.menu.songs.map(({ id }) => id);
        await T.act({ type: 'menu', open: false });
        return ids;
      });
      // The whole of the first, and the second up to its sixth step.
      await startKeys(page);
      assert.deepEqual(await page.evaluate(() => T.play(24, T.screenKey)), new Array(24).fill('hit'));
      assert.equal((await look(page)).screen, 'summary');
      await page.evaluate((id) => T.act({ type: 'song', id }, { type: 'rename-song', id, title: ' The other  one ' }), second);
      assert.deepEqual(await page.evaluate(() => T.play(5, T.screenKey)), new Array(5).fill('hit'));

      const again = async () => {
        await page.evaluate(() => T.app.destroy());
        await open();
        return page.evaluate(() => T.boot());
      };
      assert.equal(await again(), 'start');
      assert.deepEqual(await said(page), ['start', 'The other one', null], 'the song that was on the stand');
      await startKeys(page);
      let { practice } = await look(page);
      assert.deepEqual([practice.bar, practice.step], [2, 3], 'from the start of the bar it was left in');
      assert.deepEqual(await songsOf(page), [['The other one', true, true], ['8 bars', false, true]]);
      await page.evaluate((id) => T.act({ type: 'song', id }, { type: 'menu', open: true }), first);
      const { song, menu } = await look(page);
      assert.deepEqual([song.title, menu.sections.map(({ done }) => done)], ['8 bars', [1]], 'its best pass was all of it');

      await page.evaluate((id) => T.act({ type: 'forget-song', id }), second);
      assert.equal(await again(), 'start');
      assert.deepEqual(await songsOf(page), [['8 bars', true, true]]);
      const [places, best] = await page.evaluate(() => [T.stored('places'), T.stored('best')]);
      assert.deepEqual([Object.keys(places), Object.keys(best)], [[first], [`${first}|both|follow|Song`]]);
      await page.evaluate((id) => T.act({ type: 'forget-song', id }), first);
      assert.equal((await look(page)).screen, 'empty', 'and without the last one the page is what it was');
      assert.equal(await again(), 'empty');
      ({ practice } = await look(page));
      assert.equal(practice, null);
    }, { bare: true });
  });

  test('the song of the version before moves in, with what was played of it, and its file takes its place', SLOW, async () => {
    await withPage(async (page, open) => {
      await page.evaluate(() => T.keepOld());
      for (let visit = 1; visit <= 2; visit++) {
        assert.equal(await page.evaluate(() => T.boot()), 'start');
        await page.evaluate(() => T.app.settled());
        assert.deepEqual(await said(page), ['start', 'My old tune', null]);
        assert.deepEqual(await songsOf(page), [['My old tune', true, true]]);
        assert.equal(await page.evaluate(() => T.stored('song')), null, 'it is in the library now, and there only');
        await page.evaluate(() => T.app.destroy());
        await open();
      }
      await page.evaluate(() => T.boot());
      await page.evaluate(() => T.open('8 bars.mid'));
      assert.deepEqual(await said(page), ['start', 'My old tune', 'Kept in Songs.']);
      assert.deepEqual(await songsOf(page), [['My old tune', true, true]]);
      await startKeys(page);
      assert.equal((await look(page)).practice.bar, 4);
      const { id } = (await look(page)).song;
      const [places, best] = await page.evaluate(() => [T.stored('places'), T.stored('best')]);
      assert.deepEqual([places[id].tick, best[`${id}|both|follow|Song`]], [4320, { confirmed: 20, steps: 24 }]);
      assert.deepEqual([Object.keys(places), Object.keys(best).length], [[id], 1]);
    }, { bare: true });
  });

  test('a browser that keeps no songs: it says so, and they can be played until the page is closed', SLOW, async () => {
    const without = {
      'none at all': () => Object.defineProperty(window, 'indexedDB', { value: undefined }),
      'it throws when it is looked at': () => Object.defineProperty(window, 'indexedDB', {
        get() {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      }),
      'it throws when it is opened': () => {
        IDBFactory.prototype.open = () => {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        };
      },
      'it fails': () => {
        IDBFactory.prototype.open = () => {
          const request = { error: new DOMException('A mutation operation was attempted.', 'InvalidStateError') };
          setTimeout(() => request.onerror(new Event('error', { cancelable: true })));
          return request;
        };
      },
    };
    for (const [what, prepare] of Object.entries(without)) {
      await withPage(async (page, open) => {
        const begins = async () => {
          await page.evaluate(prepare);
          await page.evaluate(() => T.boot());
          const { screen, opening } = await look(page);
          assert.deepEqual([screen, opening], ['empty', { busy: false, error: '', said: '' }], `${what}: nobody has lost anything`);
        };
        await begins();
        await page.evaluate(() => T.open('8 bars.mid'));
        const notice = 'It could not be kept. The song stays until the page is closed.';
        assert.deepEqual(await said(page), ['start', '8 bars', notice]);
        await startKeys(page);
        assert.deepEqual(await page.evaluate(() => T.play(2, T.screenKey)), ['hit', 'hit']);
        await page.evaluate(() => T.open('4 bars.mid'));
        assert.deepEqual(await songsOf(page), [['4 bars', true, false], ['8 bars', false, false]]);
        await page.evaluate(() => T.app.destroy());
        await open();
        await begins();
      }, { bare: true });
    }
  });
});
