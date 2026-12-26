// Browser tests of the microphone as a source of notes (sources.js, with mic.js behind it): which of several
// microphones is used, what becomes of the player's choice when that one has gone, and which holes in the sound the
// player is told of. Everything else about the sources is tested with the app, in app.test.mjs.
// Run: node --test piano/tests/sources.test.mjs
//
// Headless Chromium brings three microphones of its own: a default one and two more. As in the full browser, a device
// named as a wish ({ deviceId: id } or { deviceId: { ideal: id } }) is not taken notice of, and the default is given.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const PIANO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT = { timeout: 120000 };
const MICROPHONES = ['Fake Default Audio Input', 'Fake Audio Input 1', 'Fake Audio Input 2'];

let server;
let browser;
let page;
before(async () => {
  server = await startServer(PIANO);
  browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  });
  page = await browser.newPage();
  await page.route('**/blank.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>blank</title>' }));
  await page.goto(`${server.url}/blank.html`);
  await page.evaluate(async () => {
    const { createMicSource } = await import('/sources.js');
    const { createMicInput } = await import('/mic.js');
    const streams = [];
    const states = [];
    const warned = []; // the codes of the warnings that were up at any time
    const media = navigator.mediaDevices;
    const real = media.getUserMedia.bind(media);
    media.getUserMedia = async (constraints) => {
      const stream = await real(constraints);
      streams.push(stream);
      return stream;
    };
    const audioContext = new AudioContext();
    let source = null;
    let mic = null; // mic.js itself, which counts what is lost
    const lastTrack = () => streams[streams.length - 1].getAudioTracks()[0];
    window.T = {
      states,
      warned,
      // Starts the microphone, with the device picked, as the app does it.
      async open(device) {
        if (source) source.stop();
        states.length = warned.length = 0;
        source = createMicSource({
          audioContext,
          onEvent: () => {},
          onState(state) {
            states.push(state.status);
            for (const { code } of state.warnings) if (!warned.includes(code)) warned.push(code);
          },
          createMicInput: (config) => (mic = createMicInput(config)),
          urls: { engine: '/tests/fixtures/stub-engine.js' },
        });
        if (device) source.choose(device);
        return (await source.start()).status;
      },
      // The microphone that runs, by its name; the names offered; and the one of them that is marked as in use.
      async look() {
        const offered = await source.devices();
        const live = streams.filter((stream) => stream.getAudioTracks()[0].readyState === 'live').length;
        const marked = offered.filter((device) => device.selected).map((device) => device.label);
        return { live, runs: lastTrack().label, offered: offered.map((device) => device.label), marked };
      },
      idOf: async (label) => (await source.devices()).find((device) => device.label === label).id,
      lost: () => mic.state.lostBlocks,
      play: (on) => source.setTarget(on ? { id: 1, notes: [60], held: [], also: [], then: [] } : null),
      // The system stops the sound, as it does for a call; mic.js asks for it back at once.
      hold: () => audioContext.suspend(),
      // How long the engine takes for each block of sound: 23 ms of it.
      busy: (ms) => mic.setOptions({ stub: { busyMs: ms } }),
      // The device goes away: the browser ends its track and says so.
      unplug() {
        lastTrack().stop();
        lastTrack().dispatchEvent(new Event('ended'));
      },
    };
  });
});
after(async () => {
  if (browser) await browser.close();
  if (server) await server.close();
});

const open = (device) => page.evaluate((id) => window.T.open(id), device);
const look = () => page.evaluate(() => window.T.look());

test('the microphone picked is the one that runs, and it is asked for again after a break', LIMIT, async () => {
  assert.equal(await open(), 'listening');
  assert.deepEqual(await look(), { live: 1, runs: MICROPHONES[0], offered: MICROPHONES, marked: [MICROPHONES[0]] });
  for (const name of [MICROPHONES[2], MICROPHONES[1]]) {
    assert.equal(await open(await page.evaluate((label) => window.T.idOf(label), name)), 'listening');
    assert.deepEqual(await look(), { live: 1, runs: name, offered: MICROPHONES, marked: [name] });
    await page.evaluate(() => window.T.unplug());
    await page.waitForFunction(() => window.T.states.join(' ').endsWith('recovering listening'));
    assert.deepEqual(await look(), { live: 1, runs: name, offered: MICROPHONES, marked: [name] }, 'after the break');
  }
});

test('a microphone picked that has gone is no error: the browser chooses, and that one is marked', LIMIT, async () => {
  assert.equal(await open('the one that was there last week'), 'listening');
  assert.deepEqual(await look(), { live: 1, runs: MICROPHONES[0], offered: MICROPHONES, marked: [MICROPHONES[0]] });
});

test('of the holes in the sound the player is told the ones that cost something: not a call, not in a pause', LIMIT, async () => {
  assert.equal(await open(), 'listening');
  const lost = () => page.evaluate(() => window.T.lost());
  for (const playing of [true, false]) {
    await page.evaluate((on) => window.T.play(on), playing);
    const before = await lost();
    await page.evaluate(() => window.T.hold());
    await page.waitForFunction((n) => window.T.lost() > n, before);
    assert.equal(await lost(), before + 1, 'mic.js counts one hole');
    assert.deepEqual(await page.evaluate(() => window.T.warned.splice(0)), ['interrupted'], `play ${playing ? 'on' : 'paused'}`);
  }
  // An engine that cannot keep up drops what it does not get to.
  let before = await lost();
  await page.evaluate(() => window.T.busy(90));
  await page.waitForFunction((n) => window.T.lost() > n, before);
  assert.deepEqual(await page.evaluate(() => window.T.warned), ['cannot-keep-up'], 'play paused');
  await page.evaluate(() => window.T.play(true));
  before = await lost();
  await page.waitForFunction((n) => window.T.lost() > n, before);
  assert.deepEqual((await page.evaluate(() => window.T.warned)).sort(), ['blocks-lost', 'cannot-keep-up'], 'play on');
});
