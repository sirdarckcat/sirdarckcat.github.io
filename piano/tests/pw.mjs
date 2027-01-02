// Playwright is installed globally on the test machine, where ES module
// imports cannot see it, so load it through require.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const { chromium } = require('playwright');

/**
 * Keeps the page from being kept on the device (an init script). The worker that does it (sw.js) would fetch the files itself,
 * past whatever a test has put in the place of one of them. What it is for is tested in offline.test.mjs.
 */
export const withoutWorker = () => {
  delete Navigator.prototype.serviceWorker;
};

/**
 * Waits until a page answers a question with yes, for a question whose answer is a promise: page.waitForFunction takes the
 * promise itself for a yes, and goes on at once. A page that is being loaded again in between has simply not answered yet.
 * @param {object} page
 * @param {(about: *) => Promise<*>} ask  run in the page
 * @param {*} [about]
 */
export async function until(page, ask, about) {
  for (const end = Date.now() + 30000; Date.now() < end;) {
    if (await page.evaluate(ask, about).catch(() => false)) return;
    await page.waitForTimeout(40);
  }
  throw new Error(`asked in vain: ${ask}`);
}
