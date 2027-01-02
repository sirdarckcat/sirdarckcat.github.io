// The whole page inside a page that has a say in the microphone, the way claude.ai shows it: what a person meets there who wants to
// play into the microphone, whatever they answer and however things stood before. In a real browser, whose microphone is Chromium's
// fake one; the page around is the stand-in of fixtures/viewer.js, on another origin than this one.
// Run: node --test piano/tests/host-page.test.mjs      (a quarter of a minute; one browser, closed at the end)
//
// Every way is gone twice: in a browser that says what a frame may do, and in one that does not (Safari and Firefox).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SONG_FILE } from './fixtures/song.js';
import { VIEWER_HTML, viewerRuntime } from './fixtures/viewer.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const PIANO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LINK = 'https://claude.ai/artifact/A1b2C3d4E5f6G7h8J9k0Lm';
const WAIT = { timeout: 10000 };
const READ_MS = 450; // what the page takes for the second half of a double tap comes sooner after new buttons (view.js SETTLE)

let site;
let browser;
let folder;

before(async () => {
  // The page as it stands on claude.ai: with the address it has there.
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-host-'));
  fs.mkdirSync(path.join(folder, 'piano'));
  for (const name of fs.readdirSync(PIANO)) if (name !== 'index.html') fs.symlinkSync(path.join(PIANO, name), path.join(folder, 'piano', name));
  const html = fs.readFileSync(path.join(PIANO, 'index.html'), 'utf8');
  const own = /(<link rel="canonical" href=")[^"]+/;
  assert.match(html, own);
  fs.writeFileSync(path.join(folder, 'piano', 'index.html'), html.replace(own, `$1${LINK}`));
  fs.writeFileSync(path.join(folder, 'viewer.html'), VIEWER_HTML);
  site = await startServer(folder);
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
});

after(async () => {
  await browser?.close();
  await site?.close();
  if (folder) fs.rmSync(folder, { recursive: true });
});

/** One person's browser. `visit()` opens the page there, inside the other one. */
async function person({ stands, tells = 'yes', panel = 'yes', says = '' }) {
  const context = await browser.newContext({ viewport: { width: 390, height: 712 } });
  await context.addInitScript(viewerRuntime);
  // Every page of the app that comes up, in the order they do; and who asks for the microphone, with whom.
  await context.addInitScript(() => {
    window.shown = [];
    new MutationObserver(() => {
      const app = document.querySelector('#app');
      const now = app && app.dataset.screen;
      if (now && window.shown.at(-1) !== now) window.shown.push(now);
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-screen'] });
  });
  const errors = [];

  const visit = async () => {
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    const inner = encodeURIComponent(`${site.url}/piano/index.html`);
    await page.goto(`http://localhost:${site.port}/viewer.html?page=${inner}&stands=${stands}&tells=${tells}&panel=${panel}&says=${says}`);
    const frame = page.frameLocator('#frame');
    const app = frame.locator('#app');
    const button = frame.locator('.pg-foot .btn, .st-go .btn').first();
    // As it is written, not in the capitals some of it is drawn in.
    const said = async (selector) => (await frame.locator(selector).textContent(WAIT)).replace(/\s+/g, ' ').trim();
    return {
      page,
      frame,
      said,
      button,
      press: async () => {
        await page.waitForTimeout(READ_MS);
        await button.click(WAIT);
      },
      label: async () => (await button.textContent()).trim(),
      on: (screen) => frame.locator(`#app[data-screen="${screen}"]`).waitFor(WAIT),
      /** The box that says who is asked, or that there is an answer; '' where nothing is said. */
      box: async () => ((await frame.locator('.st-wait').count()) ? said('.st-wait') : ''),
      shown: () => app.evaluate(() => window.shown),
      seen: () => page.evaluate(() => window.seen),
      openSong: () => frame.locator('input[type=file]').first().setInputFiles(fileURLToPath(SONG_FILE)),
      /** Answers the question, or uses a panel, of the page around. */
      answer: (id) => page.locator(`#${id}`).click(WAIT),
      loadedAgain: async (times = 2) => {
        await page.waitForFunction((count) => window.seen.loads === count, times, WAIT);
        await page.waitForFunction(() => document.querySelector('#frame').src.includes('viewer=given'), null, WAIT);
        await frame.locator('#app[data-screen="start"]').waitFor(WAIT);
      },
    };
  };
  return {
    visit,
    context,
    close: async () => {
      await context.close();
      assert.deepEqual(errors, [], 'nothing went wrong in the page');
    },
  };
}

/** The page of the song, opened there. */
async function atTheStart(options) {
  const one = await person(options);
  const here = await one.visit();
  await here.on('empty');
  await here.openSong();
  await here.on('start');
  assert.equal(await here.box(), '', 'nothing is said before the microphone is asked for');
  return { one, here };
}

for (const [tells, browserKind] of [['yes', 'a browser that says what a frame may do'], ['no', 'one that does not']]) {
  describe(`the microphone inside claude.ai, in ${browserKind}`, { concurrency: 3 }, () => {
    test('a yes: the page comes back with a box that says so, and one more press begins', async () => {
      const { one, here } = await atTheStart({ stands: 'prompt', tells });
      await here.press();
      await here.page.locator('#ask').waitFor(WAIT);
      assert.equal(await here.box(), 'Claude is asking. Choose Allow, then press the button once more.');
      await here.answer('yes');
      await here.loadedAgain();
      assert.equal(await here.box(), 'Claude allows it now. Press the button once more.');
      await here.press();
      await here.on('soundcheck');
      assert.deepEqual(await here.seen(), { loads: 2, asked: 1, managed: 0 });
      await one.close();
    });

    test('a no: the way on is the permissions, and what is switched on there brings the page back ready', async () => {
      const { one, here } = await atTheStart({ stands: 'prompt', tells });
      await here.press();
      await here.answer('no');
      await here.on('trouble');
      assert.equal(await here.said('.pg-title'), 'Microphone blocked');
      assert.equal(await here.label(), 'Open the permissions');
      // Closed as they are, the page stays as it is, and the way on is still there.
      await here.press();
      await here.answer('done');
      await here.page.locator('#panel').waitFor({ ...WAIT, state: 'hidden' });
      await here.press();
      await here.page.locator('#switch').click(WAIT);
      await here.answer('done');
      await here.loadedAgain();
      assert.equal(await here.box(), 'Claude allows it now. Press the button once more.');
      await here.press();
      await here.on('soundcheck');
      assert.deepEqual(await here.seen(), { loads: 2, asked: 1, managed: 2 });
      await one.close();
    });

    test('a no from another day: nobody is asked, and the page does not leave it at that', async () => {
      const { one, here } = await atTheStart({ stands: 'denied', tells });
      await here.press();
      await here.on('trouble');
      assert.match(await here.said('.pg-body'), /It was told no once, and it does not ask again\. Open the permissions/);
      assert.equal(await here.label(), 'Open the permissions');
      assert.deepEqual(await here.seen(), { loads: 1, asked: 0, managed: 0 });
      await one.close();
    });

    test('the permissions do not open from here: the way there by hand is told', async () => {
      const { one, here } = await atTheStart({ stands: 'denied', tells, panel: 'no' });
      await here.press();
      await here.on('trouble');
      await here.press();
      await here.frame.locator('.tr-hint', { hasText: 'then More, then Permissions' }).waitFor(WAIT);
      assert.equal(await here.label(), 'Try again');
      await one.close();
    });

    test('the question is closed without an answer: it can be asked again, and then a yes does', async () => {
      const { one, here } = await atTheStart({ stands: 'prompt', tells });
      await here.press();
      await here.page.locator('#ask').waitFor(WAIT);
      await here.page.waitForTimeout(600); // nobody who has read it can be faster
      await here.answer('later');
      await here.on('trouble');
      assert.match(await here.said('.tr-hint'), /^Try again and choose Allow, or sign in if Claude asks for that\. The page then starts again\.$/);
      await here.press();
      await here.answer('yes');
      await here.loadedAgain();
      assert.equal(await here.box(), 'Claude allows it now. Press the button once more.');
      await one.close();
    });

    test('no microphone for any page: said before anything else, with the link to take away; who stays is not told again', async () => {
      const one = await person({ stands: 'unavailable', tells });
      const here = await one.visit();
      await here.on('trouble');
      assert.deepEqual((await here.shown()).filter((screen) => screen !== 'loading'), ['trouble'], 'no other page flashes up before it');
      assert.equal(await here.said('.pg-title'), 'No microphone here');
      assert.equal(await here.label(), 'Copy the link');
      await one.context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await here.press();
      await here.frame.getByText('Copied. Now paste').first().waitFor(WAIT);
      assert.equal(await here.page.evaluate(() => navigator.clipboard.readText()), LINK);
      await here.frame.locator('[data-act="stay"]').click();
      await here.on('empty');
      await here.openSong();
      await here.on('start');
      // The big button is one that works, and the way to the microphone still says why there is none.
      assert.equal(await here.label(), 'Use the screen keys');
      await here.frame.locator('[data-id="way-mic"]').click();
      await here.on('trouble');
      assert.equal(await here.label(), 'Copy the link');
      await here.page.waitForTimeout(READ_MS);
      await here.frame.locator('[data-id="way-keys"]').click();
      await here.on('practice');
      await here.page.close();
      const later = await one.visit();
      await later.on('start');
      assert.deepEqual((await later.shown()).filter((screen) => screen !== 'loading'), ['start']);
      await one.close();
    });

    test('no microphone, and not a word about it: the page comes as anywhere, and a press says where there is one', async () => {
      const { one, here } = await atTheStart({ stands: 'unavailable', tells, says: 'nothing' });
      assert.equal(await here.label(), 'Turn on the microphone');
      await here.press();
      await here.on('trouble');
      assert.deepEqual([await here.said('.pg-title'), await here.label()], ['No microphone here', 'Copy the link']);
      await one.close();
    });

    test('allowed long ago: the page is like any other', async () => {
      const { one, here } = await atTheStart({ stands: 'granted', tells });
      await here.press();
      await here.on('soundcheck');
      assert.deepEqual(await here.seen(), { loads: 1, asked: 0, managed: 0 });
      await one.close();
    });
  });
}
