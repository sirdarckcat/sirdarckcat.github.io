// Photographs fixtures of the view (tests/views.html) at given sizes and themes.
//
//   node tests/views-shots.mjs --out DIR [--fixtures a,b] [--sizes 390x844,844x390] [--themes light,dark] [--scale 2] [--score staff]
//
//   --out DIR      where the pictures go (made if missing). Required.
//   --fixtures     names from tests/fixtures/models.js, or <owner>:<name> for a part's own
//                  (tests/fixtures/models-<owner>.js). Default: every fixture of models.js. `all` means the same.
//   --sizes        WIDTHxHEIGHT in CSS px. Default: the eight sizes every part is checked at
//                  (360x640, 390x664, 390x844, 844x390, 640x360, 768x1024, 1024x768, 1440x900).
//   --themes       light, dark. Default: both.
//   --scale        device scale factor (default 2: the pictures are twice the CSS size).
//   --score        names, staff: the part by the names of its notes or as sheet music. Default: as the fixture says.
//
// One browser for everything, one window per size, motion reduced (a picture never catches a transition half
// way). Prints every file it wrote as `<fixture>-<width>x<height>-<theme>.png`, then what went wrong, if
// anything: script errors, requests that left the page's own server, requests that failed, fixtures that could
// not be drawn. Exits 1 if anything did, 2 for a bad command line. It starts its own server and closes it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_NAMES } from './fixtures/models.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const DEFAULT_SIZES = ['360x640', '390x664', '390x844', '844x390', '640x360', '768x1024', '1024x768', '1440x900'];
const READY_TIMEOUT = 20000;

function usage(problem) {
  if (problem) console.error(problem);
  console.error('usage: node tests/views-shots.mjs --out DIR [--fixtures a,b] [--sizes 390x844,844x390] [--themes light,dark]' +
    ' [--scale 2] [--score names|staff]');
  process.exit(2);
}

function readArguments(argv) {
  const options = { out: '', fixtures: [...FIXTURE_NAMES], sizes: DEFAULT_SIZES, themes: ['light', 'dark'], scale: 2, score: '' };
  for (let i = 0; i < argv.length; i++) {
    const [flag, joined] = argv[i].split('=', 2);
    const value = joined !== undefined ? joined : argv[++i];
    if (value === undefined) usage(`${flag} needs a value`);
    const list = value.split(',').map((item) => item.trim()).filter(Boolean);
    if (flag === '--out') options.out = value;
    else if (flag === '--fixtures') options.fixtures = list.includes('all') ? [...FIXTURE_NAMES] : list;
    else if (flag === '--sizes') options.sizes = list;
    else if (flag === '--themes') options.themes = list;
    else if (flag === '--scale') options.scale = Number(value);
    else if (flag === '--score') options.score = value;
    else usage(`unknown option ${flag}`);
  }
  if (!options.out) usage('--out DIR is required');
  if (!options.fixtures.length) usage('no fixtures to photograph');
  for (const size of options.sizes) if (!/^\d{3,4}x\d{3,4}$/.test(size)) usage(`"${size}" is not a size like 390x844`);
  for (const theme of options.themes) if (!['light', 'dark'].includes(theme)) usage(`"${theme}" is not a theme (light, dark)`);
  if (!(options.scale >= 1 && options.scale <= 4)) usage('--scale must be 1 to 4');
  if (!['', 'names', 'staff'].includes(options.score)) usage(`"${options.score}" is no way to show the part (names, staff)`);
  return options;
}

const options = readArguments(process.argv.slice(2));
const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(options.out);
fs.mkdirSync(outDir, { recursive: true });

const problems = [];
let written = 0;
let server = null;
let browser = null;
try {
  server = await startServer(pianoDir);
  browser = await chromium.launch();
  for (const size of options.sizes) {
    const [width, height] = size.split('x').map(Number);
    for (const theme of options.themes) {
      const context = await browser.newContext({
        viewport: { width, height }, deviceScaleFactor: options.scale, colorScheme: theme, reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      let where = '';
      page.on('pageerror', (error) => problems.push(`${where}: script error: ${error.message}`));
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(`${where}: console error: ${message.text()}`);
      });
      page.on('request', (request) => {
        const url = request.url();
        if (!url.startsWith(server.url) && !url.startsWith('data:') && !url.startsWith('blob:')) {
          problems.push(`${where}: request left the page: ${url}`);
        }
      });
      page.on('requestfailed', (request) => problems.push(`${where}: request failed: ${request.url()}`));
      page.on('response', (response) => {
        if (response.status() >= 400) problems.push(`${where}: ${response.status()} for ${response.url()}`);
      });
      for (const fixture of options.fixtures) {
        where = `${fixture} ${size} ${theme}`;
        const file = path.join(outDir, `${fixture.replace(/[^A-Za-z0-9_-]+/g, '-')}-${size}-${theme}.png`);
        try {
          const asked = `fixture=${encodeURIComponent(fixture)}&theme=${theme}${options.score ? `&score=${options.score}` : ''}`;
          await page.goto(`${server.url}/tests/views.html?${asked}`, { waitUntil: 'load' });
          await page.waitForFunction(() => Boolean(document.documentElement.dataset.ready), null, { timeout: READY_TIMEOUT });
          const failed = await page.evaluate(() => window.fixture.error);
          if (failed) problems.push(`${where}: ${failed}`);
          // On a page sheet music, or why there is none, comes a moment after the rest.
          await page.evaluate(async () => {
            const { model } = window.fixture;
            if (!model || !model.chart || model.settings.score !== 'staff') return;
            const { loadScore, onScore, scoreReady } = await import('../score-load.js');
            await loadScore();
            while (!scoreReady(model.chart)) await new Promise((done) => onScore(done));
          });
          await page.screenshot({ path: file });
          written += 1;
          console.log(file);
        } catch (error) {
          problems.push(`${where}: ${String(error.message || error).split('\n')[0]}`);
        }
      }
      await context.close();
    }
  }
} finally {
  if (browser) await browser.close();
  if (server) await server.close();
}

console.log(`${written} picture${written === 1 ? '' : 's'} in ${outDir}`);
if (problems.length) {
  console.error(`${problems.length} problem${problems.length === 1 ? '' : 's'}:`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exitCode = 1;
}
