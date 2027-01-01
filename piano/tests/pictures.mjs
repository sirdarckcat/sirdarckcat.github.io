// Draws the pictures that lie beside the page: its icons, and the one a link to it is shown with where it is shared. Run it again
// when the drawing of one has changed, look at what has come out, and write the list of sw.js anew (tests/offline-files.mjs).
//
//   node tests/pictures.mjs [folder]      (default: the folder of the page)
//
// Every icon is the one in the head of index.html. Where a phone cuts icons to a shape of its own the frame around the keys goes:
// then any shape leaves a piece of keyboard.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const piano = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || piano);

const html = fs.readFileSync(path.join(piano, 'index.html'), 'utf8');
const framed = html.match(/<link rel="icon" href="([^"]+)">/)[1];
const KEYS = '3 3 26 26'; // where the keys lie in it
const cut = framed.replace("viewBox='0 0 32 32'", `viewBox='${KEYS}'`);
if (cut === framed) throw new Error('the icon in index.html is not drawn in a square of 32');

const server = await startServer(piano);
const browser = await chromium.launch();
try {
  for (const [name, size, src] of [
    ['icon-192.png', 192, framed], ['icon-512.png', 512, framed],
    ['icon-cut-512.png', 512, cut], ['icon-apple-180.png', 180, cut],
  ]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<style>body { margin: 0 } img { display: block; width: ${size}px }</style><img src="${src}">`);
    await page.screenshot({ path: path.join(out, name) });
    await page.close();
  }
  const page = await browser.newPage({ viewport: { width: 600, height: 315 }, deviceScaleFactor: 2 });
  await page.goto(`${server.url}/tests/share.html`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await page.screenshot({ path: path.join(out, 'share.png') });
} finally {
  await browser.close();
  await server.close();
}
