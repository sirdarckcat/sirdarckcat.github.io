// The page as an app of the device: what keeps it there (sw.js), what installs it (manifest.webmanifest), what a link to it is
// shown with (the head of index.html, share.png), and offline.js, from which the page hears of all this.
//
// The last part is a real browser and a server that goes away, and that comes back with another release. A release is the page as
// it lies in the folder, under another version, with a list of its own in sw.js.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { APP_VERSION } from '../app.js';
import { createOffline } from '../offline.js';
import { createFakeDevice } from './fixtures/fake-device.js';
import { SONG_FILE } from './fixtures/song.js';
import { pageFiles, workerFor, writeWorker } from './offline-files.mjs';
import { chromium, until } from './pw.mjs';
import { startServer } from './serve.mjs';

const PIANO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = 'https://sirdarckcat.github.io/piano/';
const read = (name) => fs.readFileSync(path.join(PIANO, name), 'utf8');
const LIMIT = { timeout: 120000 }; // for a browser that hangs; each test takes a second or three

/** The width and the height of a PNG, and whether anything in it can be seen through. */
function pngOf(name) {
  const bytes = fs.readFileSync(path.join(PIANO, name));
  assert.equal(bytes.toString('latin1', 1, 4), 'PNG', name);
  return { size: `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, clear: bytes[25] > 3, bytes: bytes.length };
}

// ============================================================================================ the files

describe('the files', () => {
  test('sw.js names every file of the page, with the hash of what it holds now', () => {
    assert.equal(read('sw.js'), workerFor(PIANO), 'a file of the page has changed: run node tests/offline-files.mjs');
    // What lies there and is not on the list is known by name: a file of a new kind would be missing without a connection.
    const names = fs.readdirSync(PIANO, { withFileTypes: true }).filter((one) => one.isFile()).map((one) => one.name);
    assert.deepEqual(names.filter((name) => !pageFiles(PIANO).includes(name)).sort(), ['OFL.txt', 'share.png', 'sw.js']);
  });

  test('manifest.webmanifest: what a browser wants before it installs a page, and icons as large as they say', () => {
    const manifest = JSON.parse(read('manifest.webmanifest'));
    const html = read('index.html');
    const { name, short_name: short, start_url: start, scope, display } = manifest;
    assert.deepEqual([name, short, start, scope, display], ['Piano', 'Piano', './', './', 'standalone']);
    assert.equal(manifest.description, html.match(/<meta name="description"\s+content="([^"]+)">/)[1]);
    assert.equal(manifest.theme_color, html.match(/<meta name="theme-color" content="([^"]+)"/)[1]);
    for (const { src, sizes, type } of manifest.icons) assert.deepEqual([pngOf(src).size, type], [sizes, 'image/png'], src);
    const any = manifest.icons.filter((icon) => !icon.purpose).map((icon) => icon.sizes);
    assert.deepEqual([any, manifest.icons.filter((icon) => icon.purpose === 'maskable').length], [['192x192', '512x512'], 1]);
    // An iPhone fills what is clear in its icon with black.
    const apple = pngOf(html.match(/<link rel="apple-touch-icon" href="([^"]+)">/)[1]);
    assert.deepEqual([apple.size, apple.clear], ['180x180', false]);
  });

  test('index.html: whoever shares a link finds its words and its picture, by whole addresses', () => {
    const html = read('index.html');
    const said = (key) => html.match(new RegExp(`<meta (?:property|name)="${key}"\\s+content="([^"]+)">`))?.[1];
    assert.equal(html.match(/<link rel="canonical" href="([^"]+)">/)[1], HOME);
    assert.deepEqual(['og:url', 'og:type', 'og:site_name'].map(said), [HOME, 'website', 'Piano']);
    assert.equal(said('twitter:card'), 'summary_large_image');
    // As much as Twitter shows of them, and of the description of a picture.
    assert.ok(said('og:title').length <= 70 && said('og:description').length <= 200);
    assert.ok(said('og:image:alt').length <= 420);
    assert.equal(said('twitter:image:alt'), said('og:image:alt'));
    const picture = said('og:image');
    assert.ok(picture.startsWith(HOME));
    const { size, bytes } = pngOf(picture.slice(HOME.length));
    assert.equal(size, `${said('og:image:width')}x${said('og:image:height')}`);
    assert.ok(size === '1200x630' && bytes < 300000, `${size}, ${bytes} bytes`);
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([^]+?)<\/script>/)[1]);
    assert.deepEqual([data['@type'], data.name, data.url, data.image], ['WebApplication', 'Piano', HOME, picture]);
    assert.equal(data.description, said('description'));
  });
});

// ============================================================================================ offline.js, with stand-ins

/** A page on such a device (fixtures/fake-device.js). `guest`: inside Claude. */
function open({ guest = false, ...options } = {}) {
  const device = createFakeDevice(options);
  const page = Object.assign(device, { said: 0, time: 1000000 });
  page.start = () => createOffline({
    win: device.window, doc: device.document, date: () => page.time, isGuest: guest, onChange: () => { page.said += 1; },
  });
  page.offline = page.start();
  return page;
}

const NOTHING = { kept: false, install: '', update: false };

describe('offline.js', () => {
  test('the worker is started once the page is whole, and only for a page that has the window to itself', async () => {
    const page = open();
    await page.rest();
    assert.deepEqual([page.workers.asked, page.offline.state], [[], NOTHING], 'nothing is fetched beside a page that is loading');
    await page.load();
    assert.deepEqual(page.workers.asked, [[new URL('../sw.js', import.meta.url).href, { updateViaCache: 'none' }]]);
    // A page that is whole already has no `load` to wait for.
    page.document.readyState = 'complete';
    page.start();
    assert.equal(page.workers.asked.length, 2);

    for (const other of [{ framed: true }, { guest: true }]) {
      const inside = open(other);
      await inside.load();
      inside.offer();
      assert.deepEqual([inside.workers.asked, inside.offline.state, inside.said], [[], NOTHING, 0], JSON.stringify(other));
    }
  });

  test('a browser that has no workers, or keeps nothing for the page, leaves it as it is', async () => {
    const lacking = open({ nav: { serviceWorker: undefined, standalone: false, maxTouchPoints: 5 } });
    await lacking.load();
    assert.deepEqual(lacking.offline.state, NOTHING, 'nor can it be installed from the browser inside another app');
    const failing = open({ failing: true });
    await failing.load();
    assert.deepEqual([failing.offline.state, failing.said], [NOTHING, 0]);
    failing.offline.take(true);
    assert.equal(failing.loads, 0);
    // A sandboxed frame throws on things other pages simply have; a test has hardly a window at all.
    const walled = { get navigator() { throw new DOMException('no', 'SecurityError'); } };
    for (const win of [undefined, null, {}, walled]) {
      const offline = createOffline({ win, doc: undefined, date: () => assert.fail('no clock is read') });
      offline.take(true);
      await offline.install();
      assert.deepEqual(offline.state, NOTHING);
      offline.destroy();
    }
  });

  test('on the first visit the files are kept, and that is no new release', async () => {
    const page = open();
    await page.load();
    await page.release();
    assert.deepEqual([page.offline.state, page.said, page.loads], [{ ...NOTHING, kept: true }, 1, 0]);
    page.offline.take(true);
    assert.equal(page.loads, 0, 'there is nothing to take');
  });

  test('a new release waits until it is taken: by itself once for a window, and whenever the person asks', async () => {
    const page = open();
    await page.load();
    await page.release();
    const second = await page.release();
    assert.deepEqual([page.offline.state, page.said, second.told], [{ ...NOTHING, kept: true, update: true }, 2, []]);
    page.offline.take();
    assert.deepEqual([second.told, page.loads], [['take over'], 0], 'the page is loaded when the other worker is in charge');
    page.takeOver();
    assert.equal(page.loads, 1);

    // The same window after that load: the server gives out the release before, and the two take turns.
    const again = page.start();
    await page.load();
    const third = await page.release();
    assert.equal(again.state.update, true);
    again.take();
    assert.deepEqual(third.told, [], 'not by itself another time');
    again.take(true);
    assert.deepEqual(third.told, ['take over']);

    // Where that cannot be written down, it would not be known.
    const forgetful = open({ noStorage: true });
    await forgetful.load();
    await forgetful.release();
    const next = await forgetful.release();
    forgetful.offline.take();
    assert.deepEqual(next.told, []);
    forgetful.offline.take(true);
    assert.deepEqual(next.told, ['take over']);
  });

  test('a release that is there already when the page is loaded is found as well', async () => {
    const page = open();
    page.registration.active = page.workers.controller = Object.assign(new EventTarget(), { state: 'activated' });
    page.registration.waiting = Object.assign(new EventTarget(), { state: 'installed' });
    await page.load();
    assert.deepEqual(page.offline.state, { ...NOTHING, kept: true, update: true });
  });

  test('taken by another window, a release leaves this one as it is, which then says that there is a newer page', async () => {
    const page = open();
    await page.load();
    await page.release();
    await page.release();
    page.takeOver();
    assert.deepEqual([page.offline.state.update, page.loads], [true, 0]);
    page.offline.take(true);
    assert.equal(page.loads, 1, 'a load is all it takes');
  });

  test('a release is also looked for when somebody comes back to the page, but not at every glance', async () => {
    const page = open();
    await page.load();
    await page.release();
    const look = (minutes, visibilityState = 'visible') => {
      page.time += minutes * 60000;
      page.document.visibilityState = visibilityState;
      page.document.dispatchEvent(new Event('visibilitychange'));
      return page.registration.looks;
    };
    assert.deepEqual([look(4), look(2, 'hidden'), look(0), look(4.9), look(0.2)], [0, 0, 1, 1, 2]);
    await page.rest(); // without a connection that fails, and nobody has to hear of it
  });

  test('the browser\'s question whether to install is held back until somebody asks for it, and can be asked once', async () => {
    const page = open();
    await page.load();
    const first = page.offer('dismissed');
    assert.deepEqual([first.defaultPrevented, first.prompts, page.offline.state.install], [true, 0, 'ask']);
    const asked = page.offline.install();
    assert.equal(first.prompts, 1, 'in the tap itself, or the browser does not let it');
    await asked;
    assert.equal(page.offline.state.install, '');
    // The answer was no: the browser offers it again.
    const second = page.offer();
    assert.equal(page.offline.state.install, 'ask');
    page.window.dispatchEvent(new Event('appinstalled')); // from its own menu
    assert.deepEqual([page.offline.state.install, second.prompts], ['', 0]);
    await page.offline.install();
    assert.equal(second.prompts, 0);
  });

  test('on an iPhone or iPad the person is told where to find it; once installed, what is kept is to stay', async () => {
    const phone = open({ nav: { standalone: false, maxTouchPoints: 5 } });
    assert.equal(phone.offline.state.install, 'by-hand');
    await phone.load();
    assert.deepEqual([phone.offline.state.install, phone.persisted], ['by-hand', 0], 'some browsers would ask about that');
    const installed = open({ nav: { standalone: true, maxTouchPoints: 5 } });
    await installed.load();
    assert.deepEqual([installed.offline.state.install, installed.persisted], ['', 1]);
    const android = open({ installed: true });
    await android.load();
    assert.deepEqual([android.offline.state.install, android.persisted], ['', 1]);
    for (const nav of [{ standalone: false, maxTouchPoints: 0 }, { maxTouchPoints: 10 }]) {
      assert.equal(open({ nav }).offline.state.install, '', 'no menu of that kind');
    }
  });

  test('after its end it hears nothing more', async () => {
    const page = open();
    await page.load();
    await page.release();
    page.offline.destroy();
    const { said } = page;
    await page.release();
    page.offer();
    page.takeOver();
    assert.deepEqual([page.said, page.loads], [said, 0]);
  });
});

// ============================================================================================ in the browser

describe('in the browser', { concurrency: false }, () => {
  let browser;
  let tmp;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-offline-'));
    browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  });

  after(async () => {
    if (browser) await browser.close();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** Puts a release of the page into a folder. `changed`: what it has added to the files named, beside its version. */
  function release(folder, version, changed = {}) {
    fs.mkdirSync(folder, { recursive: true });
    for (const name of [...pageFiles(PIANO), 'sw.js']) fs.copyFileSync(path.join(PIANO, name), path.join(folder, name));
    const app = path.join(folder, 'app.js');
    fs.writeFileSync(app, fs.readFileSync(app, 'utf8').replace(/(APP_VERSION = ')[^']+/, `$1${version}`));
    for (const [name, text] of Object.entries(changed)) fs.appendFileSync(path.join(folder, name), text);
    writeWorker(folder);
  }

  /**
   * A site with the page on it, and a browser that has never been there.
   * @param {(site: object) => Promise<void>} body
   */
  async function withSite(body) {
    const root = fs.mkdtempSync(path.join(tmp, 'site-'));
    const folder = path.join(root, 'piano');
    release(folder, APP_VERSION);
    let server = await startServer(root);
    const { url, port } = server;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    context.setDefaultTimeout(20000);
    const problems = [];
    const site = {
      url,
      folder,
      context,
      problems,
      release: (version, changed) => release(folder, version, changed),
      async goAway() {
        await server.close();
        server = null;
      },
      async comeBack() {
        server = await startServer(root, port);
      },
      /** Opens the page, or something else of the site, in a window of its own. */
      async open(address = 'piano/') {
        const page = await context.newPage();
        page.on('pageerror', (error) => problems.push(`script error: ${error.message}`));
        page.on('console', (message) => {
          if (['error', 'warning'].includes(message.type())) problems.push(`${message.type()}: ${message.text()}`);
        });
        page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()}`));
        await page.goto(`${url}/${address}`);
        return page;
      },
    };
    try {
      await body(site);
      assert.deepEqual(problems, []);
    } catch (error) {
      error.message += `\n--- problems ---\n${problems.join('\n') || '(none)'}`;
      throw error;
    } finally {
      await context.close();
      if (server) await server.close();
    }
  }

  /**
   * A server before the one of the site, which everything is passed on to.
   * @param {(request: http.IncomingMessage, response: http.ServerResponse) => unknown} first  sees it first; true: has answered
   * @param {(address: string) => Promise<void>} body
   */
  async function withFront(url, first, body) {
    const server = http.createServer(async (request, response) => {
      if (await first(request, response)) return;
      const answer = await fetch(url + request.url);
      response.writeHead(answer.status, { 'Content-Type': answer.headers.get('Content-Type') });
      response.end(Buffer.from(await answer.arrayBuffer()));
    });
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    try {
      await body(`http://127.0.0.1:${server.address().port}/piano/`);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }

  const screen = (page, name) => page.waitForFunction((one) => document.querySelector('#app')?.dataset.screen === one, name);
  /** Everything is on the device. */
  const kept = (page) => page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  /** The version of the page that runs there. */
  const version = (page) => page.evaluate(async () => (await import(new URL('app.js', location).href)).APP_VERSION);
  const becomes = (page, want) => until(page, async (wanted) => (
    document.querySelector('#app[data-screen]') && (await import(new URL('app.js', location).href)).APP_VERSION === wanted
  ), want);
  /** What comes up takes no tap in its first moment. */
  const tap = async (page, id) => {
    await page.waitForTimeout(600);
    await page.locator(`[data-id="${id}"]:visible`).tap();
  };
  const about = (page) => page.evaluate(() => [...document.querySelectorAll('.part-menu [data-slot="about"] :is(p, button)')]
    .map((el) => el.innerText.replace(/\s+/g, ' ').trim()));
  /** Has the browser look for a new release, as it does by itself whenever the page is loaded. */
  const lookFor = (page) => page.evaluate(() => {
    navigator.serviceWorker.getRegistration().then((one) => one.update()).catch(() => {});
  });
  const waiting = (page) => until(page, async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting));
  /** The names of what is on the device, or of some of it; a file of two releases is there twice. */
  const names = (page, ...some) => page.evaluate(async (only) => (await (await caches.open('piano-follow:files')).keys())
    .map(({ url }) => new URL(url).pathname.split('/').pop()).filter((name) => !only.length || only.includes(name)).sort(), some);
  const marked = (page) => page.evaluate(() => Boolean(document.querySelector('#app').marked));
  const mark = (page) => page.evaluate(() => { document.querySelector('#app').marked = true; }); // gone with the next load

  test('the browser finds nothing that keeps it from installing the page', LIMIT, async () => {
    await withSite(async ({ open, context }) => {
      const page = await open();
      await screen(page, 'empty');
      const client = await context.newCDPSession(page);
      assert.deepEqual((await client.send('Page.getAppManifest')).errors, []);
      assert.deepEqual((await client.send('Page.getInstallabilityErrors')).installabilityErrors, []);
    });
  });

  test('visited once, the page opens without a connection, and so does all that it fetches later', LIMIT, async () => {
    await withSite(async ({ open, goAway, url, problems }) => {
      const first = await open();
      await screen(first, 'empty');
      await first.locator('input[type=file]').first().setInputFiles(fileURLToPath(SONG_FILE));
      await screen(first, 'start');
      await kept(first);
      // Not a name of the page: left to the browser, which finds nothing there.
      assert.equal(await first.evaluate(() => fetch('tests/app.js').then(({ status }) => status)), 404);
      assert.equal(problems.splice(0).length, 1, 'which it says');
      await first.close();
      await goAway();

      const page = await open('piano/?fbclid=x#top'); // whatever was hung on to the address where it was shared
      await screen(page, 'start');
      assert.match(await page.locator('.part-pages').innerText(), /Entertainer/i, 'the song is there as well');
      await tap(page, 'score-staff'); // the files of sheet music
      await tap(page, 'way-keys');
      await screen(page, 'practice');
      await page.waitForFunction(() => document.querySelectorAll('.part-score svg path').length > 50);
      await page.locator('.sg-menu').tap();
      assert.match((await about(page)).join('\n'), /^The page is kept on this device, and opens without a connection too\.$/m);
      await tap(page, 'input-mic'); // the files of the microphone: a worker, and a worklet
      await screen(page, 'soundcheck'); // which comes as soon as it listens
      assert.equal(new URL(page.url()).href, `${url}/piano/?fbclid=x#top`);
    });
  });

  test('a server that passes on whoever asks for index.html is no trouble', LIMIT, async () => {
    const passOn = ({ url }, response) => url.endsWith('/index.html') && response.writeHead(308, { Location: './' }).end();
    await withSite(({ context, url }) => withFront(url, passOn, async (address) => {
      const page = await context.newPage();
      for (const name of ['', '', 'index.html']) {
        await page.goto(address + name);
        await screen(page, 'empty');
        await kept(page);
      }
    }));
  });

  test('a new release takes the place of a page on which nothing has been pressed, once', LIMIT, async () => {
    await withSite(async (site) => {
      const page = await site.open();
      await screen(page, 'empty');
      await kept(page);
      site.release('20');
      await lookFor(page);
      await becomes(page, '20');
      await kept(page);
      // By turns with another one, as a server may give them out for a while: the window stays with what it has.
      await mark(page);
      site.release('21');
      await lookFor(page);
      await waiting(page);
      await page.waitForTimeout(500);
      assert.deepEqual([await version(page), await marked(page)], ['20', true]);
      await page.reload();
      await becomes(page, '21');
      await kept(page);
      assert.equal((await names(page)).length, pageFiles(PIANO).length, 'the files of the one before have gone with it');
      await page.close();

      // And as it is for whoever comes back after a while: nobody tells the browser to look.
      site.release('22');
      const later = await site.open();
      await becomes(later, '22');
      await kept(later);
      await site.goAway();
      await later.reload();
      await becomes(later, '22');
    });
  });

  test('under somebody\'s hands the page stays, and the menu has the new one', LIMIT, async () => {
    await withSite(async (site) => {
      const page = await site.open();
      await screen(page, 'empty');
      await kept(page);
      await tap(page, 'menu');
      assert.deepEqual((await about(page)).slice(-1), [`Version ${APP_VERSION}`]);
      await mark(page);
      site.release('20');
      await lookFor(page);
      await page.locator('[data-id="update"]').waitFor();
      const row = 'Load the new version It is ready. The page starts again.';
      assert.deepEqual((await about(page)).slice(-2), [row, `Version ${APP_VERSION}`]);
      assert.equal(await marked(page), true, 'nothing was loaded again');
      await tap(page, 'update');
      await becomes(page, '20');
      assert.equal(await marked(page), false);
    });
  });

  test('one load is enough for a release that waits, also where the page before it did not start', LIMIT, async () => {
    await withSite(async (site) => {
      const page = await site.open();
      await screen(page, 'empty');
      await kept(page);
      await tap(page, 'menu');
      site.release('20', { 'main.js': '\nthrow new Error("as if");\n', 'words.js': '\nexport const broken = ;\n' });
      await lookFor(page);
      await waiting(page);
      await page.reload();
      await page.getByRole('button', { name: 'Reload' }).waitFor(); // the words of index.html: nothing else of the page has run
      assert.ok(site.problems.splice(0).length > 0);
      site.release('21');
      await lookFor(page);
      await waiting(page);
      await page.getByRole('button', { name: 'Reload' }).click();
      await becomes(page, '21');
    });
  });

  test('of a release that is half on the server nothing is shown, and what has come of it is kept', LIMIT, async () => {
    await withSite(async (site) => {
      const page = await site.open();
      await screen(page, 'empty');
      await kept(page);
      const sheet = fs.readFileSync(path.join(site.folder, 'style.css'));
      site.release('20', { 'style.css': '\n/* new */\n' });
      const whole = fs.readFileSync(path.join(site.folder, 'style.css'));
      fs.writeFileSync(path.join(site.folder, 'style.css'), sheet); // still the old one
      await lookFor(page);
      const count = pageFiles(PIANO).length;
      await until(page, async (one) => (await (await caches.open('piano-follow:files')).keys()).length > one, count);
      await until(page, async () => !(await navigator.serviceWorker.getRegistration()).installing);
      assert.deepEqual(await names(page, 'app.js', 'style.css'), ['app.js', 'app.js', 'style.css']);
      await page.reload();
      await screen(page, 'empty');
      assert.equal(await version(page), APP_VERSION, 'the one before goes on');

      fs.writeFileSync(path.join(site.folder, 'style.css'), whole);
      await page.reload();
      await becomes(page, '20');
      await kept(page);
      assert.deepEqual(await names(page, 'app.js', 'style.css'), ['app.js', 'style.css']);
      site.problems.splice(0); // the browser tells of the hash that was wrong
    });
  });

  test('a release loses nothing when the one before it takes over while it is still fetching', LIMIT, async () => {
    let letGo;
    let held = null; // as long as there is one, the server does not get to words.js
    const hold = ({ url }) => (held && url.endsWith('/words.js') ? held.then(() => false) : false);
    await withSite((site) => withFront(site.url, hold, async (address) => {
      const page = await site.context.newPage();
      await page.goto(address);
      await screen(page, 'empty');
      await kept(page);
      await tap(page, 'menu');
      site.release('20');
      await lookFor(page);
      await waiting(page);

      held = new Promise((done) => { letGo = done; });
      site.release('21', { 'style.css': '\n/* 21 */\n', 'words.js': '\n// 21\n' });
      await lookFor(page);
      const some = ['app.js', 'style.css', 'words.js'];
      await until(page, async () => (await (await caches.open('piano-follow:files')).keys())
        .filter(({ url }) => url.includes('/style.css')).length === 2);
      assert.deepEqual(await names(page, ...some), ['app.js', 'app.js', 'app.js', 'style.css', 'style.css', 'words.js']);
      await tap(page, 'update');
      await becomes(page, '20');
      assert.deepEqual(await names(page, ...some), some, 'what the third had is gone');
      await tap(page, 'menu');
      letGo();
      await waiting(page);
      await page.reload();
      await becomes(page, '21');
      await kept(page);
      assert.equal((await names(page)).length, pageFiles(PIANO).length);
    }));
  });

  test('of two windows the one in use stays as it is when the other takes a new release', LIMIT, async () => {
    await withSite(async (site) => {
      const used = await site.open();
      await screen(used, 'empty');
      await kept(used);
      await tap(used, 'menu');
      await mark(used);
      site.release('20');
      const other = await site.open();
      await becomes(other, '20');
      await used.locator('[data-id="update"]').waitFor();
      assert.deepEqual([await version(used), await marked(used)], [APP_VERSION, true]);
      await tap(used, 'update');
      await becomes(used, '20');
    });
  });

  test('a page in a frame is kept by nobody', LIMIT, async () => {
    await withSite(async ({ open, folder }) => {
      const size = 'width="390" height="800"';
      fs.writeFileSync(path.join(folder, '..', 'frame.html'), '<!doctype html><meta charset="utf-8"><title>frame</title>' +
        `<iframe src="piano/" ${size}></iframe><iframe sandbox="allow-scripts" src="piano/" ${size}></iframe>`);
      const page = await open('frame.html');
      for (const frame of page.frames().slice(1)) await screen(frame, 'empty');
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0);
    });
  });

  test('the menu installs the page where the browser offers it', LIMIT, async () => {
    await withSite(async ({ open }) => {
      const page = await open();
      await screen(page, 'empty');
      await tap(page, 'menu');
      assert.equal(await page.locator('[data-id="install"]').count(), 0);
      // What Chrome sends once it has looked at the page; a browser without a window does not.
      await page.evaluate(() => {
        const event = new Event('beforeinstallprompt', { cancelable: true });
        event.userChoice = Promise.resolve({ outcome: 'accepted' });
        event.prompt = async () => { document.querySelector('#app').asked = navigator.userActivation.isActive; };
        dispatchEvent(event);
      });
      await tap(page, 'install');
      await page.locator('[data-id="install"]').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => document.querySelector('#app').asked), true, 'the browser wants a tap for it');
    });
  });
});
