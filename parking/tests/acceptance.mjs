// Browser acceptance test for the parking simulator page.
//
//   node tests/acceptance.mjs [appDir] [--shots=DIR] [--times] [--only=PATTERN]
//
// appDir is the directory holding index.html, relative to parking/ (default
// "."). With --shots the run also saves screenshots into DIR; with --times
// each check prints how long it took; with --only only the checks whose name
// matches PATTERN (a regular expression, any case) run. Exits non-zero when
// any check fails.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';
import * as S from '../sim.js';
import { mirrorGlass, eyeLocal } from '../fpv-math.js';
import { wheelFrame, wheelRim } from '../vr-math.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const appDir = (args.find((a) => !a.startsWith('--')) || '.').replace(/^\.?\/+|\/+$/g, '');
const shotsArg = args.find((a) => a.startsWith('--shots='));
const shots = shotsArg ? path.resolve(shotsArg.slice('--shots='.length)) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

const REQUIRED_IDS = [
  'view', 'steer', 'btn-forward', 'btn-reverse', 'btn-center', 'btn-reset', 'btn-undo', 'btn-solve', 'btn-play', 'status',
  'garage-preset', 'garage-width', 'garage-depth', 'door-width', 'door-offset',
  'car-preset', 'car-length', 'car-width', 'car-wheelbase', 'car-front-overhang', 'car-max-steer', 'car-turning-circle', 'car-margin',
  'max-speed',
];

const results = [];
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
const times = args.includes('--times'); // also print how long each check took
const onlyArg = args.find((a) => a.startsWith('--only='));
const only = onlyArg ? new RegExp(onlyArg.slice('--only='.length), 'i') : null;
async function check(name, fn) {
  if (only && !only.test(name)) return;
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log('PASS  ' + name + (times ? `  (${((Date.now() - t0) / 1000).toFixed(1)} s)` : ''));
  } catch (e) {
    const msg = String((e && e.message) || e).split('\n')[0];
    results.push({ name, ok: false, error: msg });
    console.log('FAIL  ' + name + '\n        ' + msg);
  }
}

const server = await startServer(root);
const url = `${server.url}/${appDir ? appDir + '/' : ''}`;
const browser = await chromium.launch();
const errors = [];

function listen(page) {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
}

async function open(contextOptions) {
  const ctx = await browser.newContext(contextOptions);
  const page = await ctx.newPage();
  listen(page);
  await page.goto(url);
  await page.waitForFunction(() => window.__parking && window.__parking.state && window.__parking.world, null, { timeout: 15000 });
  await page.waitForTimeout(300);
  return { ctx, page };
}

const state = (page) => page.evaluate(() => ({ ...window.__parking.state }));
const car = (page) => page.evaluate(() => ({ ...window.__parking.car }));
const garage = (page) => page.evaluate(() => ({ ...window.__parking.world.garage }));
const blurActive = (page) => page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
async function fresh(page, scale = 1) {
  await page.evaluate(
    ([g, c, k]) => {
      window.__parking.setTimeScale(k);
      window.__parking.setConfig({ garage: g, car: c });
      window.__parking.reset();
    },
    [S.DEFAULT_GARAGE, { ...S.DEFAULT_CAR, margin: 0 }, scale]
  );
  await blurActive(page);
  await page.waitForTimeout(100);
}
async function hold(page, key, ms) {
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
}
async function waitStopped(page, ms = 3000) {
  const t0 = Date.now();
  for (;;) {
    const s = await state(page);
    if (s.v === 0) return s;
    if (Date.now() - t0 > ms) throw new Error(`car still moving after ${ms} ms (v = ${s.v})`);
    await page.waitForTimeout(50);
  }
}
async function setField(page, id, value) {
  const el = page.locator('#' + id);
  await el.scrollIntoViewIfNeeded();
  await el.fill(String(value));
  await el.press('Enter');
  await el.evaluate((n) => n.blur());
  await page.waitForTimeout(150);
}
async function centre(page, id) {
  const el = page.locator('#' + id);
  await el.scrollIntoViewIfNeeded();
  const b = await el.boundingBox();
  assert(b && b.width > 0 && b.height > 0, `#${id} has no visible box`);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height, box: b };
}
async function bodyLuminance(page) {
  return page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d');
    g.fillStyle = '#808080';
    g.fillRect(0, 0, 1, 1);
    g.fillStyle = getComputedStyle(document.body).backgroundColor;
    g.fillRect(0, 0, 1, 1);
    const [r, gg, b, a] = g.getImageData(0, 0, 1, 1).data;
    return { lum: (0.2126 * r + 0.7152 * gg + 0.0722 * b) / 255, alpha: a };
  });
}
async function shot(page, name, fullPage = false) {
  if (shots) await page.screenshot({ path: path.join(shots, name + '.png'), fullPage });
}
const statusText = (page) => page.evaluate(() => document.getElementById('status').textContent);
const activeId = (page) => page.evaluate(() => (document.activeElement ? document.activeElement.id || document.activeElement.tagName : ''));
// Types into a field the way a person does: click, replace what is there, no Enter.
async function typeInto(page, id, text) {
  await page.locator('#' + id).click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(String(text));
}
// A key press as another keyboard layout reports it: the letter it types and the place of the key.
const layoutKey = (page, type, key, code) =>
  page.evaluate(([t, k, c]) => window.dispatchEvent(new KeyboardEvent(t, { key: k, code: c, bubbles: true, cancelable: true })), [type, key, code]);
// The middles of the left-most and right-most obstacle in the plan, found by
// the cursor the plan shows over something that can be dragged.
async function obstaclePoints(page) {
  const box = await page.locator('#view').boundingBox();
  const pts = [];
  const n = 14;
  for (let i = 1; i < n; i++) {
    for (let j = 1; j < n; j++) {
      const x = box.x + (box.width * i) / n;
      const y = box.y + (box.height * j) / n;
      await page.mouse.move(x, y);
      if (await page.evaluate(() => document.getElementById('view').style.cursor === 'grab')) pts.push({ x, y });
    }
  }
  assert(pts.length >= 2, 'no obstacle found in the plan');
  const mid = pts.reduce((a, q) => a + q.x, 0) / pts.length;
  const middle = (list) => ({ x: list.reduce((a, q) => a + q.x, 0) / list.length, y: list.reduce((a, q) => a + q.y, 0) / list.length });
  return { left: middle(pts.filter((q) => q.x < mid)), right: middle(pts.filter((q) => q.x >= mid)) };
}
let boxesAt = null; // where the two boxes below lie on the screen, once found
const TWO_BOXES = [
  { kind: 'box', x: -1.5, y: 4, w: 2, h: 2, rot: 0 },
  { kind: 'box', x: 1.5, y: 4, w: 2, h: 2, rot: 0 },
];

// ------------------------------------------------------------- desktop

const desk = await open({ viewport: { width: 1360, height: 860 }, colorScheme: 'light' });
const page = desk.page;

await check('page loads with every required element id', async () => {
  const missing = await page.evaluate((ids) => ids.filter((id) => !document.getElementById(id)), REQUIRED_IDS);
  assert(missing.length === 0, 'missing ids: ' + missing.join(', '));
  const role = await page.locator('#steer').getAttribute('role');
  assert(role === 'slider' || (await page.locator('#steer').evaluate((n) => n.tagName === 'INPUT' && n.type === 'range')), '#steer is not a slider');
});

await check('canvas is drawn (not blank) and fills a useful area', async () => {
  const r = await page.evaluate(() => {
    const c = document.getElementById('view');
    const box = c.getBoundingClientRect();
    const g = c.getContext('2d');
    const seen = new Set();
    for (let i = 1; i < 24; i++)
      for (let j = 1; j < 24; j++) {
        const d = g.getImageData(Math.floor((c.width * i) / 24), Math.floor((c.height * j) / 24), 1, 1).data;
        seen.add((d[0] << 16) | (d[1] << 8) | d[2]);
      }
    return { colours: seen.size, w: box.width, h: box.height, bw: c.width };
  });
  assert(r.colours >= 4, `canvas shows only ${r.colours} colour(s)`);
  assert(r.w >= 400 && r.h >= 300, `canvas is only ${Math.round(r.w)}x${Math.round(r.h)} CSS px at 1360x860`);
});
await shot(page, 'desktop-light-start');

await check('initial state is the start pose from sim.js', async () => {
  await fresh(page);
  const s = await state(page);
  const c = S.normalizeCar({ ...S.DEFAULT_CAR, margin: 0 });
  const w = S.buildWorld(S.DEFAULT_GARAGE, c);
  assert(Math.abs(s.x - w.start.x) < 1e-9 && Math.abs(s.y - w.start.y) < 1e-9 && Math.abs(s.th - w.start.th) < 1e-9, 'pose differs from world.start');
  assert(s.dist === 0 && s.moves === 0 && s.v === 0 && s.steer === 0, 'state is not fresh');
});

await check('ArrowUp held drives straight forward; releasing stops the car', async () => {
  await fresh(page);
  const a = await state(page);
  await hold(page, 'ArrowUp', 1000);
  const b = await waitStopped(page);
  assert(b.y - a.y > 0.3, `moved only ${(b.y - a.y).toFixed(3)} m forward in 1 s`);
  assert(b.y - a.y < 3.5, `moved ${(b.y - a.y).toFixed(3)} m in 1 s, too fast for a manoeuvring pace`);
  assert(Math.abs(b.x - a.x) < 1e-6 && Math.abs(b.th - a.th) < 1e-9, 'drifted sideways with the wheel straight');
  assert(b.moves === 1, `moves = ${b.moves}, expected 1`);
});

await check('ArrowDown held reverses and counts a second move', async () => {
  const a = await state(page);
  await hold(page, 'ArrowDown', 700);
  const b = await waitStopped(page);
  assert(b.y < a.y - 0.15, 'did not reverse');
  assert(b.moves === 2, `moves = ${b.moves}, expected 2`);
});

await check('W and S drive like the arrow keys', async () => {
  await fresh(page);
  const a = await state(page);
  await hold(page, 'w', 600);
  const b = await waitStopped(page);
  assert(b.y > a.y + 0.1, 'W did not drive forward');
  await hold(page, 's', 600);
  const c = await waitStopped(page);
  assert(c.y < b.y - 0.1, 'S did not reverse');
});

await check('ArrowLeft turns the wheel left, it stays put when released, C centres it', async () => {
  await fresh(page);
  await hold(page, 'ArrowLeft', 500);
  const a = await state(page);
  assert(a.steer > 0.08, `steer = ${a.steer.toFixed(3)} rad after holding left 0.5 s`);
  await page.waitForTimeout(600);
  const b = await state(page);
  assert(Math.abs(b.steer - a.steer) < 1e-6, 'steering drifted after the key was released (must hold by default)');
  const aria = Number(await page.locator('#steer').getAttribute('aria-valuenow') ?? (await page.locator('#steer').inputValue()));
  assert(Number.isFinite(aria) && Math.abs(aria) > 1, `#steer does not report the angle (aria-valuenow = ${aria})`);
  await page.keyboard.press('c');
  await page.waitForTimeout(1800);
  const c = await state(page);
  assert(Math.abs(c.steer) < 1e-6, `steer = ${c.steer} after pressing C`);
  await hold(page, 'ArrowRight', 500);
  const d = await state(page);
  assert(d.steer < -0.08, 'ArrowRight did not turn the wheel right (negative)');
  assert(d.dist === 0, 'steering alone moved the car');
});

await check('steering never exceeds the car lock', async () => {
  await fresh(page);
  await hold(page, 'ArrowLeft', 2500);
  const s = await state(page);
  const c = await car(page);
  assert(s.steer <= c.maxSteer + 1e-9, 'steer beyond maxSteer');
  assert(s.steer > c.maxSteer - 0.02, `full lock not reached after 2.5 s (${(s.steer / S.DEG).toFixed(1)} of ${c.maxSteerDeg} deg)`);
});

await check('driving with the wheel turned follows the bicycle-model arc', async () => {
  await fresh(page);
  await hold(page, 'ArrowLeft', 2500);
  const a = await state(page);
  await hold(page, 'ArrowUp', 900);
  const b = await waitStopped(page);
  const c = await car(page);
  const d = b.dist - a.dist;
  assert(d > 0.2, 'did not move');
  const want = S.stepPose(a, a.steer, d, c.wheelbase);
  const err = Math.hypot(want.x - b.x, want.y - b.y);
  assert(err < 2e-3 && Math.abs(want.th - b.th) < 2e-3, `pose is ${err.toFixed(4)} m off the exact arc`);
  assert(b.th > a.th, 'steering left while driving forward must turn the car counter-clockwise');
});

await check('walls stop the car without penetration and one touch is one bump', async () => {
  await fresh(page, 4);
  await page.keyboard.down('ArrowUp');
  let s;
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(150);
    s = await state(page);
    if (s.bumps >= 1) break;
  }
  await page.waitForTimeout(800);
  s = await state(page);
  await page.keyboard.up('ArrowUp');
  const c = await car(page);
  const g = await garage(page);
  assert(s.bumps === 1, `bumps = ${s.bumps} while pressed against the back wall, expected 1`);
  const front = s.y + c.wheelbase + c.frontOverhang;
  assert(front <= g.depth + 1e-9, `front bumper is ${(front - g.depth).toFixed(4)} m inside the wall`);
  assert(front > g.depth - 0.02, 'stopped more than 2 cm short of the wall');
  assert(s.v === 0, 'still moving against the wall');
});

await check('Reset button restores the start', async () => {
  await page.locator('#btn-reset').click();
  await page.waitForTimeout(150);
  const s = await state(page);
  assert(s.dist === 0 && s.moves === 0 && s.bumps === 0 && !s.done, 'state not reset');
  await page.evaluate(() => window.__parking.setTimeScale(1));
});

await check('Undo steps back one move at a time', async () => {
  await fresh(page);
  const s0 = await state(page);
  await hold(page, 'ArrowUp', 700);
  const a = await waitStopped(page);
  await hold(page, 'ArrowDown', 500);
  const b = await waitStopped(page);
  assert(b.moves === 2, 'expected two moves before undo');
  await page.locator('#btn-undo').click();
  await page.waitForTimeout(150);
  const u1 = await state(page);
  assert(Math.abs(u1.y - a.y) < 1e-6 && u1.moves === 1, `first undo should return to the end of move 1 (y ${u1.y.toFixed(3)} vs ${a.y.toFixed(3)}, moves ${u1.moves})`);
  await page.locator('#btn-undo').click();
  await page.waitForTimeout(150);
  const u2 = await state(page);
  assert(Math.abs(u2.y - s0.y) < 1e-6 && u2.moves === 0 && u2.dist === 0, 'second undo should return to the start');
});

await check('on-screen Forward and Reverse buttons drive while held', async () => {
  await fresh(page);
  const a = await state(page);
  const f = await centre(page, 'btn-forward');
  await page.mouse.move(f.x, f.y);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  const b = await waitStopped(page);
  assert(b.y > a.y + 0.15, 'Forward button did not drive');
  const r = await centre(page, 'btn-reverse');
  await page.mouse.move(r.x, r.y);
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();
  const c = await waitStopped(page);
  assert(c.y < b.y - 0.1, 'Reverse button did not drive');
  await blurActive(page);
});

await check('dragging the steering slider left steers left and the angle holds', async () => {
  await fresh(page);
  const p = await centre(page, 'steer');
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x - p.w * 0.3, p.y, { steps: 6 });
  await page.waitForTimeout(1200);
  const a = await state(page);
  await page.mouse.up();
  await page.waitForTimeout(500);
  const b = await state(page);
  assert(a.steer > 0.1, `steer = ${a.steer.toFixed(3)} after dragging the slider left`);
  assert(Math.abs(b.steer - a.steer) < 0.02, 'steering moved after the slider was released');
  await page.locator('#btn-center').click();
  await page.waitForTimeout(1800);
  const c = await state(page);
  assert(Math.abs(c.steer) < 1e-6, 'Centre button did not straighten the wheel');
  await blurActive(page);
});

await check('typing in a field does not drive the car', async () => {
  await fresh(page);
  await page.locator('#garage-width').focus();
  await hold(page, 'ArrowUp', 400);
  await hold(page, 'w', 300).catch(() => {});
  const s = await state(page);
  assert(s.dist === 0, 'the car moved while a field had focus');
  await blurActive(page);
});

await check('losing window focus releases held keys', async () => {
  await fresh(page);
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(300);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(900);
  const s = await state(page);
  await page.keyboard.up('ArrowUp');
  assert(s.v === 0, 'car kept driving after the window lost focus');
});

await check('garage and car fields apply, normalise and restart the run', async () => {
  await fresh(page);
  await hold(page, 'ArrowUp', 300);
  await waitStopped(page);
  await setField(page, 'garage-width', 8);
  let g = await garage(page);
  assert(g.width === 8, `garage width = ${g.width}`);
  assert((await state(page)).dist === 0, 'run did not restart after a dimension change');
  await setField(page, 'garage-depth', 7.5);
  await setField(page, 'door-width', 3);
  await setField(page, 'door-offset', -1);
  g = await garage(page);
  assert(g.depth === 7.5 && g.doorWidth === 3 && g.doorOffset === -1, 'garage fields not applied: ' + JSON.stringify(g));
  const s = await state(page);
  assert(Math.abs(s.x - -1) < 1e-9, 'start pose does not follow the door');
  await setField(page, 'car-length', 5);
  await setField(page, 'car-width', 1.9);
  await setField(page, 'car-wheelbase', 99);
  let c = await car(page);
  assert(c.length === 5 && c.width === 1.9, 'car length/width not applied');
  assert(c.wheelbase <= 4.8 + 1e-9, 'impossible wheelbase was not normalised');
  const shown = Number(await page.locator('#car-wheelbase').inputValue());
  assert(Math.abs(shown - c.wheelbase) < 0.011, `wheelbase field shows ${shown}, car has ${c.wheelbase}`);
  await setField(page, 'car-wheelbase', 2.9);
  await setField(page, 'car-front-overhang', 1.0);
  await setField(page, 'car-max-steer', 30);
  await setField(page, 'car-margin', 0.1);
  c = await car(page);
  assert(c.wheelbase === 2.9 && c.frontOverhang === 1 && c.maxSteerDeg === 30 && c.margin === 0.1, 'car fields not applied: ' + JSON.stringify(c));
  const circle = Number(await page.locator('#car-turning-circle').inputValue());
  assert(Math.abs(circle - S.turnInfo(c).curbToCurb) < 0.06, `turning circle field shows ${circle}, expected ${S.turnInfo(c).curbToCurb.toFixed(2)}`);
  await setField(page, 'car-turning-circle', 11);
  c = await car(page);
  assert(Math.abs(S.turnInfo(c).curbToCurb - 11) < 0.06, 'turning circle field did not set the steering lock');
  await page.locator('#car-preset').selectOption('suv');
  await page.waitForTimeout(150);
  c = await car(page);
  assert(c.length === 5 && c.width === 2 && c.wheelbase === 2.95, 'car preset not applied');
  await page.locator('#garage-preset').selectOption('hall');
  await page.waitForTimeout(150);
  const obstacles = await page.evaluate(() => window.__parking.world.obstacles.length);
  assert(obstacles === 3, 'garage preset with obstacles not applied');
  await blurActive(page);
});
await shot(page, 'desktop-light-hall');

await check('the solver finds a turn-around and the autopilot drives it without a bump', async () => {
  await fresh(page);
  const r = await page.evaluate(() => window.__parking.solve());
  assert(r && r.status === 'found', 'solve() did not find a solution for the default garage: ' + JSON.stringify(r));
  assert(r.moves >= 2 && r.length > 5, 'implausible solution: ' + JSON.stringify(r));
  await page.waitForTimeout(200);
  await shot(page, 'desktop-light-solved');
  await page.evaluate(() => window.__parking.setTimeScale(8));
  await page.evaluate(() => window.__parking.play());
  const s = await state(page);
  await page.evaluate(() => window.__parking.setTimeScale(1));
  assert(s.done && s.result === 'success', 'playback did not end in success: ' + JSON.stringify(s));
  assert(s.bumps === 0, `playback bumped ${s.bumps} time(s)`);
  assert(s.moves === r.moves, `playback took ${s.moves} moves, solver promised ${r.moves}`);
  const st = (await page.locator('#status').innerText()).trim();
  assert(st.length > 0, '#status is empty after success');
});
await shot(page, 'desktop-light-success');

await check('an impossible garage is reported as failed and the page stays responsive', async () => {
  await fresh(page);
  await page.evaluate(() => window.__parking.setConfig({ garage: { width: 3, depth: 5.2, doorWidth: 2.5, doorOffset: 0, obstacles: [] } }));
  const r = await page.evaluate(async () => {
    let frames = 0;
    let run = true;
    const tick = () => {
      frames++;
      if (run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const t0 = performance.now();
    const res = await window.__parking.solve();
    run = false;
    return { status: res && res.status, ms: performance.now() - t0, frames };
  });
  assert(r.status === 'failed', 'expected failed, got ' + JSON.stringify(r));
  assert(r.ms < 30000, `search took ${Math.round(r.ms)} ms`);
  if (r.ms > 600) assert(r.frames / (r.ms / 1000) >= 8, `only ${(r.frames / (r.ms / 1000)).toFixed(1)} frames/s during the search`);
});

await check('a manual drive after a solve still works (solution is dropped or kept, no errors)', async () => {
  await fresh(page);
  await page.evaluate(() => window.__parking.solve());
  await hold(page, 'ArrowUp', 400);
  const s = await waitStopped(page);
  assert(s.dist > 0.05, 'could not drive after solving');
});

await check('Enter in a number field applies it and gives the keys back to driving', async () => {
  await fresh(page);
  await typeInto(page, 'garage-width', '8');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  assert((await activeId(page)) !== 'garage-width', 'the field kept the caret after Enter');
  await hold(page, 'ArrowUp', 500);
  const s = await waitStopped(page);
  assert((await garage(page)).width === 8, `width is ${(await garage(page)).width} after typing 8, Enter and an arrow key`);
  assert(s.dist > 0.1, 'ArrowUp did not drive after Enter in a field');
  await typeInto(page, 'steer-angle', '-20');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  const a = await state(page);
  await hold(page, 'ArrowUp', 300);
  const b = await waitStopped(page);
  assert(Math.abs(a.steer - 20 * S.DEG) < 1e-6, `typed -20 degrees, the wheel went to ${(a.steer / S.DEG).toFixed(1)} left`);
  assert(Math.abs(b.steer - a.steer) < 1e-6 && b.dist > a.dist, 'ArrowUp changed the typed steering angle instead of driving');
});

await check('Escape in a field puts the old value back and keeps the run', async () => {
  const before = await state(page);
  const depth = (await garage(page)).depth;
  assert(before.dist > 0, 'expected a run in progress');
  await typeInto(page, 'garage-depth', '11');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  assert((await garage(page)).depth === depth, 'Escape applied the half-typed depth');
  assert((await state(page)).dist === before.dist, 'Escape in a field restarted the run');
  assert(Number(await page.locator('#garage-depth').inputValue()) === depth, 'the field does not show the old depth again');
  assert((await activeId(page)) !== 'garage-depth', 'Escape did not leave the field');
});

await check('a decimal comma is a decimal point, and the wheel over a focused field scrolls instead of counting', async () => {
  await fresh(page);
  await typeInto(page, 'garage-width', '7,5');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  assert((await garage(page)).width === 7.5, `typed 7,5 and got a width of ${(await garage(page)).width}`);
  await page.locator('#garage-width').click();
  const f = await centre(page, 'garage-width');
  await page.mouse.move(f.x, f.y);
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(250);
  const r = await page.evaluate(() => ({ field: Number(document.getElementById('garage-width').value), top: document.getElementById('setup').scrollTop }));
  assert(r.field === 7.5 && (await garage(page)).width === 7.5, `the wheel changed the width to ${r.field}`);
  assert(r.top > 0, 'the wheel did not scroll the settings');
  await page.evaluate(() => (document.getElementById('setup').scrollTop = 0));
  await blurActive(page);
});

await check('a decimal comma typed over a selection that holds the old point is a decimal point too', async () => {
  await fresh(page);
  await setField(page, 'garage-width', 7);
  // the decimals of 7.00 selected by hand
  await page.locator('#garage-width').click();
  await page.keyboard.press('End');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.type(',5');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  assert((await garage(page)).width === 7.5, `",5" typed over the ".00" of 7.00 gave a width of ${(await garage(page)).width}`);
  // the whole of 0.00 replaced by a number that starts with the comma
  await typeInto(page, 'door-offset', ',5');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  assert((await garage(page)).doorOffset === 0.5, `",5" typed over 0.00 put the door at ${(await garage(page)).doorOffset}`);
});

await check('a dimension put back gives back what had to make way for it', async () => {
  await fresh(page);
  await setField(page, 'car-length', 3);
  let c = await car(page);
  assert(c.frontOverhang < 0.5, 'a 3 m car did not shorten the front overhang');
  await setField(page, 'car-length', 4.28);
  c = await car(page);
  assert(c.wheelbase === 2.62 && c.frontOverhang === 0.88, `length back to 4.28 left wheelbase ${c.wheelbase}, front overhang ${c.frontOverhang}`);
  assert((await page.locator('#car-preset').inputValue()) === 'compact', 'the car is not the preset again');
  await page.locator('#garage-preset').selectOption('hall');
  await page.waitForTimeout(150);
  await setField(page, 'garage-width', 8);
  let g = await garage(page);
  assert(g.doorOffset === -2.5 && g.obstacles[2].x === 4, 'an 8 m hall did not pull the door and the parked car in');
  await setField(page, 'garage-width', 12);
  g = await garage(page);
  assert(g.doorOffset === -3.5 && g.obstacles[2].x === 4.9, `width back to 12 left the door at ${g.doorOffset} and the parked car at ${g.obstacles[2].x}`);
  // an entry out of range is kept as it was fitted, and does not pull at later edits
  await setField(page, 'door-offset', -30);
  await setField(page, 'garage-width', 14);
  g = await garage(page);
  assert(g.doorOffset === -4.5, `a door position typed out of range moved on to ${g.doorOffset} when the garage grew`);
});

await check('a preset picked over an own set-up is taken back with Custom', async () => {
  await fresh(page);
  await page.evaluate((o) => window.__parking.setConfig({ garage: { width: 7.3, depth: 6.4, obstacles: o } }), TWO_BOXES);
  assert((await page.locator('#garage-preset').inputValue()) === 'custom', 'an own garage is not shown as Custom');
  await page.locator('#garage-preset').selectOption('narrow');
  await page.waitForTimeout(150);
  assert((await garage(page)).width === 4.2, 'preset not applied');
  await page.locator('#garage-preset').selectOption('custom');
  await page.waitForTimeout(150);
  const g = await garage(page);
  assert(g.width === 7.3 && g.depth === 6.4 && g.obstacles.length === 2, 'Custom did not bring the own garage back: ' + JSON.stringify(g));
  await blurActive(page);
});

await check('every added obstacle gets a place of its own', async () => {
  await fresh(page);
  for (let i = 0; i < 14; i++) await page.locator('#add-pillar').click();
  for (let i = 0; i < 4; i++) await page.locator('#add-car').click();
  await page.waitForTimeout(150);
  const o = (await garage(page)).obstacles;
  const places = new Set(o.map((q) => `${q.x},${q.y}`));
  assert(o.length === 18, `${o.length} obstacles after 18 additions`);
  assert(places.size === 18, `${o.length} obstacles share ${places.size} places`);
  await blurActive(page);
});

await check('obstacles added to a full floor stay within the walls and leave the start free', async () => {
  await fresh(page);
  await page.evaluate((g) => window.__parking.setConfig({ garage: g }), S.START_GARAGE);
  for (let i = 0; i < S.MAX_OBSTACLES; i++) await page.locator('#add-car').click();
  await page.waitForTimeout(150);
  const g = await garage(page);
  const out = g.obstacles.filter((q) => Math.abs(q.x) + q.w / 2 > g.width / 2 + 1e-9 || q.y - q.h / 2 < -1e-9 || q.y + q.h / 2 > g.depth + 1e-9);
  assert(g.obstacles.length === S.MAX_OBSTACLES, `${g.obstacles.length} parked cars after ${S.MAX_OBSTACLES} additions`);
  assert(out.length === 0, `${out.length} parked cars reach through a wall, the first at ${out.length ? `${out[0].x}, ${out[0].y}` : ''}`);
  assert(new Set(g.obstacles.map((q) => `${q.x},${q.y}`)).size === g.obstacles.length, 'parked cars share a place');
  assert(!(await page.evaluate(() => window.__parking.world.startBlocked)), 'an added obstacle blocks the car where it starts');
  await blurActive(page);
});

await check('a value typed for one obstacle stays with it when another is clicked in the plan', async () => {
  await fresh(page);
  await page.evaluate((o) => window.__parking.setConfig({ garage: { obstacles: o } }), TWO_BOXES);
  await page.waitForTimeout(150);
  const at = (boxesAt = await obstaclePoints(page));
  await page.locator('#obstacle-0').click();
  await typeInto(page, 'obs-w', '1.5');
  await page.mouse.click(at.right.x, at.right.y);
  await page.waitForTimeout(150);
  const o = (await garage(page)).obstacles;
  assert(o[0].w === 1.5 && o[1].w === 2, `widths are ${o[0].w} and ${o[1].w}; 1.5 was typed for the first`);
  assert((await page.locator('#obstacle-1').getAttribute('aria-pressed')) === 'true', 'the obstacle clicked in the plan is not the one picked');
});

await check('removing an obstacle in the middle of a drag leaves the others where they are', async () => {
  await fresh(page);
  await page.evaluate((o) => window.__parking.setConfig({ garage: { obstacles: o } }), TWO_BOXES);
  await page.waitForTimeout(150);
  const at = boxesAt || (await obstaclePoints(page));
  await page.mouse.move(at.left.x, at.left.y);
  await page.mouse.down();
  await page.mouse.move(at.left.x + 12, at.left.y - 12, { steps: 3 });
  await page.keyboard.press('Delete');
  await page.mouse.move(at.left.x + 60, at.left.y - 40, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const o = (await garage(page)).obstacles;
  assert(o.length === 1, `${o.length} obstacles left after Delete`);
  assert(o[0].x === 1.5 && o[0].y === 4, `the other obstacle moved to ${o[0].x}, ${o[0].y}`);
  await page.mouse.move(5, 5);
});

await check('a failed search says what is known, not that everything was tried', async () => {
  await fresh(page);
  const tell = async (garage, carConfig) => {
    await page.evaluate(([g, c]) => window.__parking.setConfig({ garage: g, car: c }), [garage, carConfig || {}]);
    const r = await page.evaluate(() => window.__parking.solve());
    await page.waitForTimeout(80);
    return { r, text: await statusText(page) };
  };
  // longer corner to corner than the garage is wide: that is a proof, and the pillar is not to blame
  const a = await tell({ width: 4.2, depth: 9, doorWidth: 2.5, doorOffset: 0, obstacles: [{ kind: 'pillar', x: 1.6, y: 8.5, w: 0.4, h: 0.4, rot: 0 }] });
  assert(a.r.status === 'failed' && /cannot turn around/.test(a.text) && /4\.64 m/.test(a.text) && !/obstacle/.test(a.text), 'too narrow to turn: ' + a.text);
  // a door the car passes with 2 cm to spare each side, which the solver will not thread
  const b = await tell({ width: 20, depth: 14, doorWidth: 1.84, doorOffset: 0, obstacles: [] });
  assert(b.r.status === 'failed' && /keeps 3 cm clear/.test(b.text) && /by hand/.test(b.text), 'tight door: ' + b.text);
  assert(!(await page.evaluate(() => window.__parking.world.startBlocked)), 'the 1.84 m door should let the car in');
  // a grid search that ran dry
  const c = await tell({ width: 5, depth: 5.5, doorWidth: 2.6, doorOffset: 0, obstacles: [] });
  assert(c.r.status === 'failed' && c.r.expanded > 0 && /can be missed/.test(c.text), 'searched out: ' + c.text);
  for (const t of [a.text, b.text, c.text]) assert(!/[Ee]very position/.test(t), 'claims an exhaustive search: ' + t);
});

await check('the door being too narrow is named as such, and the margin as a way out', async () => {
  await fresh(page);
  // car plus margins equals the door to the last digit
  await page.evaluate(() => window.__parking.setConfig({ garage: { doorWidth: 1.36 }, car: { width: 1, margin: 0.18 } }));
  await page.waitForTimeout(150);
  const r = await page.evaluate(() => ({ blocked: window.__parking.world.startBlocked, fact: document.getElementById('fact-door').textContent, status: document.getElementById('status').textContent }));
  assert(r.blocked, 'expected the start to be blocked');
  assert(/does not fit/.test(r.status) && /safety margin/.test(r.status), 'status: ' + r.status);
  assert(!/\d/.test(r.fact), `door clearance reads "${r.fact}" for a car that cannot pass`);
});

await check('the solver searches on past its default budget where a preset pair needs it', async () => {
  await fresh(page);
  await page.evaluate(
    ([g, c]) => window.__parking.setConfig({ garage: g, car: c }),
    [S.GARAGE_PRESETS.find((g) => g.id === 'triple'), S.CAR_PRESETS.find((c) => c.id === 'pickup')]
  );
  const r = await page.evaluate(() => window.__parking.solve());
  assert(r.status === 'found', 'triple garage and pickup: ' + JSON.stringify(r));
});

await check('Stop pauses the autopilot, Resume carries on, and the metres announced are the metres driven', async () => {
  await fresh(page);
  const r = await page.evaluate(() => window.__parking.solve());
  assert(r.status === 'found', 'no plan');
  await page.waitForTimeout(100);
  const found = await statusText(page);
  const said = /, ([\d.]+) m\. .*about \d+ (s|min)/.exec(found);
  assert(said, 'the found message gives no metres or no duration: ' + found);
  await page.evaluate(() => window.__parking.setTimeScale(16));
  await page.evaluate(() => {
    window.__run = window.__parking.play();
  });
  await page.waitForTimeout(350);
  await page.locator('#btn-play').click();
  await page.evaluate(() => window.__run);
  const p = await state(page);
  await page.waitForTimeout(100);
  const label = (await page.locator('#btn-play-label').innerText()).trim();
  assert(!p.done && p.v === 0 && p.dist > 1, 'the autopilot was not paused part-way: ' + JSON.stringify(p));
  assert(label === 'Resume', `the button reads "${label}" while paused`);
  assert(/paused/.test(await statusText(page)), 'the status line does not say the autopilot is paused');
  await page.locator('#btn-play').click();
  await page.waitForFunction(() => window.__parking.state.done, null, { timeout: 20000 });
  const s = await state(page);
  await page.evaluate(() => window.__parking.setTimeScale(1));
  assert(s.result === 'success' && s.bumps === 0 && s.moves === r.moves, 'the resumed playback did not finish cleanly: ' + JSON.stringify(s));
  assert(s.dist > p.dist + 1, 'the playback started over instead of carrying on');
  assert(Math.abs(s.dist - Number(said[1])) < 0.06, `announced ${said[1]} m, drove ${s.dist.toFixed(2)} m`);
});

await check('after the run is over the steering knob stays with the wheel', async () => {
  const s0 = await state(page);
  assert(s0.done, 'expected the finished run of the check before');
  const p = await centre(page, 'steer');
  await page.mouse.click(p.x - p.w * 0.25, p.y);
  await page.waitForTimeout(300);
  const aria = Number(await page.locator('#steer').getAttribute('aria-valuenow'));
  const real = -(await state(page)).steer / S.DEG;
  assert(Math.abs(aria - real) < 0.11, `the slider reports ${aria} degrees, the wheel is at ${real.toFixed(1)}`);
  await blurActive(page);
});

await check('with nothing to undo, U leaves a paused autopilot paused', async () => {
  await fresh(page);
  // in the garage the page opens with, the plan begins by turning the wheel at rest
  await page.evaluate((g) => window.__parking.setConfig({ garage: g }), S.START_GARAGE);
  const r = await page.evaluate(() => window.__parking.solve());
  assert(r.status === 'found', 'no plan');
  // paused during that turn of the wheel, before the first move; slowed down so the car cannot get away first
  await page.evaluate(() => {
    window.__parking.setTimeScale(0.1);
    window.__run = window.__parking.play();
  });
  await page.locator('#btn-play').click();
  await page.evaluate(() => window.__run);
  await page.evaluate(() => window.__parking.setTimeScale(1));
  await page.waitForTimeout(100);
  const label = async () => (await page.locator('#btn-play-label').innerText()).trim();
  assert((await state(page)).dist === 0 && (await label()) === 'Resume', `expected a pause before the first move, the button reads "${await label()}"`);
  assert(!(await page.locator('#btn-undo').isEnabled()), 'expected nothing to undo');
  await page.keyboard.press('u');
  await page.waitForTimeout(150);
  const text = await statusText(page);
  assert((await label()) === 'Resume' && /paused/.test(text), `after U the button reads "${await label()}" and the status line "${text}"`);
});

await check('Restart can be undone until the car moves again', async () => {
  await fresh(page);
  await hold(page, 'ArrowUp', 600);
  const a = await waitStopped(page);
  await page.locator('#btn-reset').click();
  await page.waitForTimeout(150);
  assert((await state(page)).dist === 0, 'not restarted');
  assert(await page.locator('#btn-undo').isEnabled(), 'Undo is off right after Restart');
  await page.locator('#btn-undo').click();
  await page.waitForTimeout(150);
  const b = await state(page);
  assert(Math.abs(b.y - a.y) < 1e-9 && b.moves === 1 && b.dist === a.dist, 'Undo did not bring the run back');
  await page.locator('#btn-undo').click();
  await page.waitForTimeout(150);
  assert((await state(page)).dist === 0 && !(await page.locator('#btn-undo').isEnabled()), 'the restored run cannot be undone move by move');
});

await check('Restart pressed again at the untouched start keeps the run that Undo brings back', async () => {
  await fresh(page);
  await hold(page, 'ArrowUp', 500);
  const a = await waitStopped(page);
  await page.locator('#btn-reset').dblclick();
  await page.waitForTimeout(150);
  assert((await state(page)).dist === 0, 'not restarted');
  assert(await page.locator('#btn-undo').isEnabled(), 'Undo is off after a double click on Restart');
  assert(/Undo brings/.test(await statusText(page)), 'the status line no longer offers the run: ' + (await statusText(page)));
  await page.keyboard.press('r');
  await page.keyboard.press('u');
  await page.waitForTimeout(150);
  const b = await state(page);
  assert(b.moves === 1 && b.dist === a.dist, 'Undo did not bring the run back after Restart was pressed again');
});

await check('a pedal held while Solve is pressed does not throw the plan away', async () => {
  await fresh(page);
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(300);
  const r = await page.evaluate(() => window.__parking.solve());
  await page.waitForTimeout(500);
  const s = await state(page);
  const watch = await page.locator('#btn-play').isEnabled();
  await page.keyboard.up('ArrowUp');
  assert(r.status === 'found', 'no plan');
  assert(s.v === 0 && watch, 'the held key drove on and the plan was dropped');
  await hold(page, 'ArrowUp', 300);
  assert((await waitStopped(page)).dist > s.dist, 'a fresh press does not drive after the search');
});

await check('a wall touched right after taking over from the autopilot shows in the status line', async () => {
  await fresh(page, 4);
  await page.evaluate(() => window.__parking.solve());
  await page.evaluate(() => {
    window.__run = window.__parking.play();
  });
  await page.waitForTimeout(250);
  await page.keyboard.down('ArrowUp');
  let s;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(100);
    s = await state(page);
    if (s.bumps >= 1) break;
  }
  await page.waitForTimeout(150);
  const text = await statusText(page);
  await page.keyboard.up('ArrowUp');
  await page.evaluate(() => window.__parking.setTimeScale(1));
  assert(s.bumps >= 1, 'the car did not reach a wall');
  assert(/[Tt]ouch/.test(text), 'status while pressed against the wall: ' + text);
});

await check('rolling from one steering key to the other leaves the wheel where it is let go', async () => {
  await fresh(page);
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(300);
  await page.keyboard.down('ArrowRight');
  await page.waitForTimeout(60);
  await page.keyboard.up('ArrowLeft');
  await page.waitForTimeout(1300);
  const a = await state(page);
  await page.keyboard.up('ArrowRight');
  await page.waitForTimeout(700);
  const b = await state(page);
  assert(a.steer < -0.5, `the wheel did not go right (${(a.steer / S.DEG).toFixed(1)} degrees)`);
  assert(Math.abs(b.steer - a.steer) < 1e-6, `the wheel swung back from ${(a.steer / S.DEG).toFixed(1)} to ${(b.steer / S.DEG).toFixed(1)} degrees`);
});

await check('letter keys go by the letter on the key, on any keyboard layout', async () => {
  await fresh(page);
  // AZERTY: W is where QWERTY has Z
  await layoutKey(page, 'keydown', 'w', 'KeyZ');
  await page.waitForTimeout(500);
  await layoutKey(page, 'keyup', 'w', 'KeyZ');
  const a = await waitStopped(page);
  assert(a.dist > 0.1, 'the key that types W did not drive on AZERTY');
  // Dvorak: the key in the place of R types P, and R sits where QWERTY has O
  await layoutKey(page, 'keydown', 'p', 'KeyR');
  await layoutKey(page, 'keyup', 'p', 'KeyR');
  await page.waitForTimeout(100);
  assert((await state(page)).dist === a.dist, 'the key that types P restarted the run');
  await layoutKey(page, 'keydown', 'r', 'KeyO');
  await layoutKey(page, 'keyup', 'r', 'KeyO');
  await page.waitForTimeout(100);
  assert((await state(page)).dist === 0, 'the key that types R did not restart');
  // Colemak: R is where QWERTY has S, and must not reverse
  await layoutKey(page, 'keydown', 'r', 'KeyS');
  await page.waitForTimeout(300);
  await layoutKey(page, 'keyup', 'r', 'KeyS');
  assert((await waitStopped(page)).dist === 0, 'the key that types R drove backwards');
  // no Latin letters on the keys: by place
  await layoutKey(page, 'keydown', 'ц', 'KeyW');
  await page.waitForTimeout(400);
  await layoutKey(page, 'keyup', 'ц', 'KeyW');
  assert((await waitStopped(page)).dist > 0.05, 'the key in the place of W did not drive on a keyboard without Latin letters');
  // AZERTY: the key in the place of A types Q, and steers left like A (Q's
  // glance gives way to W A S D by place); the comma in the place of M is no M
  const sound = await page.evaluate(() => window.__parking.opts.sound);
  const free = await layoutKey(page, 'keydown', ',', 'KeyM');
  await layoutKey(page, 'keyup', ',', 'KeyM');
  assert(free && (await page.evaluate(() => window.__parking.opts.sound)) === sound, 'the comma in the place of M toggled the sound');
  await layoutKey(page, 'keydown', 'q', 'KeyA');
  await page.waitForTimeout(500);
  const q = await state(page);
  await layoutKey(page, 'keyup', 'q', 'KeyA');
  assert(q.steer > 5 * S.DEG, `the key that types Q in the place of A did not steer left (${(q.steer / S.DEG).toFixed(1)} degrees)`);
});

await check('a key with a Latin letter outside a to z counts as a letter key too', async () => {
  await fresh(page);
  await hold(page, 'ArrowUp', 400);
  const a = await waitStopped(page);
  // Turkish F: the key in the place of R types a dotless i, and must not restart
  await layoutKey(page, 'keydown', 'ı', 'KeyR');
  await layoutKey(page, 'keyup', 'ı', 'KeyR');
  await page.waitForTimeout(100);
  assert((await state(page)).dist === a.dist, 'the key that types ı restarted the run');
  // Bépo: the key in the place of W types é, and W A S D also go by place
  await layoutKey(page, 'keydown', 'é', 'KeyW');
  await page.waitForTimeout(400);
  await layoutKey(page, 'keyup', 'é', 'KeyW');
  assert((await waitStopped(page)).dist > a.dist + 0.05, 'the key in the place of W did not drive where it types é');
});

await check('"drive out" is said only when the car is lined up with the door', async () => {
  await fresh(page);
  const put = async (x) => {
    await page.evaluate((px) => Object.assign(window.__parking.state, { x: px, y: 3.6, th: -Math.PI / 2, steer: 0, v: 0, dist: 1, moves: 1, lastDir: 1, entered: true }), x);
    await page.waitForTimeout(100);
    return statusText(page);
  };
  const beside = await put(2);
  const facing = await put(0.2);
  assert(/[Ll]ine the car up/.test(beside) && !/Drive out/.test(beside), 'pointing out beside the door: ' + beside);
  assert(/Drive out/.test(facing), 'pointing out in front of the door: ' + facing);
});

await check('number fields are valid with every value the page sets itself', async () => {
  await fresh(page);
  const invalid = () => page.evaluate(() => [...document.querySelectorAll('input[type="number"]')].filter((i) => !i.checkValidity()).map((i) => `${i.id}=${i.value}`));
  const bad = [];
  for (const c of S.CAR_PRESETS) {
    await page.locator('#car-preset').selectOption(c.id);
    await page.waitForTimeout(60);
    bad.push(...(await invalid()));
  }
  await page.evaluate(() => window.__parking.setConfig({ garage: { doorWidth: 2.65, doorOffset: 0.35 }, car: { maxSteerDeg: 34.5 } }));
  await setField(page, 'car-turning-circle', 11.3);
  await hold(page, 'ArrowLeft', 400);
  await page.waitForTimeout(100);
  bad.push(...(await invalid()));
  assert(bad.length === 0, 'invalid: ' + bad.join(', '));
});

await check('a visit that brings its saved set-up puts it in the address', async () => {
  await fresh(page);
  await setField(page, 'garage-width', 7);
  await page.waitForTimeout(500);
  const again = await desk.ctx.newPage();
  listen(again);
  await again.goto(url);
  await again.waitForFunction(() => window.__parking && window.__parking.world, null, { timeout: 15000 });
  await again.waitForTimeout(200);
  const r = await again.evaluate(() => ({ hash: location.hash, width: window.__parking.world.garage.width }));
  await again.close();
  assert(r.width === 7, 'the saved garage was not restored');
  assert(/^#g=7,/.test(r.hash), `the address of the second visit carries "${r.hash}"`);
});

// mid-manoeuvre screenshot for visual review
await fresh(page);
await hold(page, 'ArrowUp', 2600);
await hold(page, 'ArrowLeft', 2500);
await hold(page, 'ArrowUp', 1500);
await waitStopped(page).catch(() => {});
await hold(page, 'ArrowRight', 1200);
await page.waitForTimeout(200);
await shot(page, 'desktop-light-driving');
await desk.ctx.close();

// ---------------------------------------------------------------- theme

const dark = await open({ viewport: { width: 1360, height: 860 }, colorScheme: 'dark' });
await check('follows the dark colour scheme and lets data-theme override it', async () => {
  const p = dark.page;
  const d = await bodyLuminance(p);
  assert(d.alpha === 255, 'body background is transparent');
  assert(d.lum < 0.35, `body background luminance ${d.lum.toFixed(2)} under a dark colour scheme`);
  await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await p.waitForTimeout(200);
  const l = await bodyLuminance(p);
  assert(l.lum > 0.6, `data-theme="light" did not override a dark system theme (luminance ${l.lum.toFixed(2)})`);
  await p.evaluate(() => document.documentElement.removeAttribute('data-theme'));
  await p.waitForTimeout(200);
});
await fresh(dark.page);
await hold(dark.page, 'ArrowUp', 2600);
await hold(dark.page, 'ArrowLeft', 2500);
await hold(dark.page, 'ArrowUp', 1500);
await dark.page.waitForTimeout(400);
await shot(dark.page, 'desktop-dark-driving');
await dark.ctx.close();

const light = await open({ viewport: { width: 1360, height: 860 }, colorScheme: 'light' });
await check('data-theme="dark" overrides a light system theme', async () => {
  const p = light.page;
  const l = await bodyLuminance(p);
  assert(l.lum > 0.6, `body background luminance ${l.lum.toFixed(2)} under a light colour scheme`);
  await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await p.waitForTimeout(200);
  const d = await bodyLuminance(p);
  assert(d.lum < 0.35, `data-theme="dark" did not apply (luminance ${d.lum.toFixed(2)})`);
});
await light.ctx.close();

// ------------------------------------------------- settings behind tabs

const laptop = await open({ viewport: { width: 1366, height: 650 }, colorScheme: 'light' });
await check('with a settings tab open the steering angle still shows, and the tabs work as tabs', async () => {
  const p = laptop.page;
  await fresh(p);
  await p.locator('#tab-garage').click();
  await p.waitForTimeout(100);
  assert(!(await p.locator('#steer-angle').isVisible()), 'expected the driving controls to be folded away at 1366x650');
  await hold(p, 'ArrowLeft', 500);
  await p.waitForTimeout(100);
  const peek = p.locator('#tab-drive-peek');
  assert(await peek.isVisible(), 'no steering readout while the Garage tab is open');
  const want = (((await state(p)).steer / S.DEG).toFixed(1)) + '° left';
  assert((await peek.innerText()).trim() === want, `the tab reads "${await peek.innerText()}", the wheel is at ${want}`);
  const panel = await p.evaluate(() => {
    const n = document.getElementById('panel-garage');
    return { role: n.getAttribute('role'), by: n.getAttribute('aria-labelledby'), gear: getComputedStyle(document.getElementById('hud-gear-text')).display };
  });
  assert(panel.role === 'tabpanel' && panel.by === 'tab-garage', 'the open panel is not exposed as the tab panel of its tab: ' + JSON.stringify(panel));
  assert(panel.gear !== 'none', 'the gear has no text for a screen reader in this layout');
  await p.locator('#tab-garage').focus();
  await p.keyboard.press('End');
  assert((await p.locator('#tab-options').getAttribute('aria-selected')) === 'true' && (await activeId(p)) === 'tab-options', 'End did not go to the last tab');
  await p.keyboard.press('Home');
  assert((await p.locator('#tab-drive').getAttribute('aria-selected')) === 'true' && (await activeId(p)) === 'tab-drive', 'Home did not go to the first tab');
  assert((await state(p)).dist === 0, 'a key on the tabs drove the car');
  await blurActive(p);
});

await check('removing an obstacle by keyboard moves the focus to its neighbour', async () => {
  const p = laptop.page;
  await fresh(p);
  await p.evaluate((o) => window.__parking.setConfig({ garage: { obstacles: o } }), TWO_BOXES);
  await p.locator('#tab-garage').click();
  await p.locator('#obstacle-0-remove').focus();
  await p.keyboard.press('Enter');
  await p.waitForTimeout(150);
  assert((await garage(p)).obstacles.length === 1, 'not removed');
  assert((await activeId(p)) === 'obstacle-0-remove', `focus went to ${await activeId(p)}`);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(150);
  assert((await activeId(p)) === 'add-pillar', `after the last one, focus went to ${await activeId(p)}`);
  await blurActive(p);
});

await check('Delete on a picked obstacle moves the focus to a row of the list, not onto a remove button', async () => {
  const p = laptop.page;
  await fresh(p);
  await p.evaluate((o) => window.__parking.setConfig({ garage: { obstacles: o } }), TWO_BOXES);
  await p.locator('#tab-garage').click();
  await p.locator('#obstacle-0').focus();
  await p.keyboard.press('Enter');
  await p.keyboard.press('Delete');
  await p.waitForTimeout(150);
  assert((await garage(p)).obstacles.length === 1, 'not removed');
  assert((await activeId(p)) === 'obstacle-0', `focus went to ${await activeId(p)}`);
  await p.keyboard.press('Space');
  await p.waitForTimeout(150);
  assert((await garage(p)).obstacles.length === 1, 'Space after Delete removed a second obstacle');
  await blurActive(p);
});

await check('a field being typed in stays on screen when the window gets too short for all the sheets', async () => {
  const p = laptop.page;
  await p.setViewportSize({ width: 1360, height: 860 });
  await fresh(p);
  await p.locator('#car-width').click();
  await p.setViewportSize({ width: 1360, height: 600 });
  await p.waitForTimeout(250);
  const r = await p.evaluate(() => {
    const b = document.getElementById('car-width').getBoundingClientRect();
    const s = document.getElementById('setup').getBoundingClientRect();
    return { active: document.activeElement.id, shown: b.height > 0 && b.top >= s.top - 1 && b.bottom <= s.bottom + 1, tab: document.querySelector('[role="tab"][aria-selected="true"]').id };
  });
  assert(r.active === 'car-width' && r.shown && r.tab === 'tab-car', 'the field was lost: ' + JSON.stringify(r));
  await p.keyboard.type('2');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(150);
  assert((await car(p)).width !== S.DEFAULT_CAR.width, 'typing went nowhere after the layout changed');
});
await laptop.ctx.close();

// ------------------------------------------------- inside another page

await check('shown in a frame, a press on a pedal gives the page the keyboard', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const host = await ctx.newPage();
  listen(host);
  await host.setContent(`<body style="margin:0"><input id="host"><iframe id="f" src="${url}" style="display:block;border:0;width:100%;height:820px"></iframe>`);
  const frame = host.frames().find((f) => f !== host.mainFrame());
  assert(frame, 'the frame did not load');
  await frame.waitForFunction(() => window.__parking && window.__parking.world, null, { timeout: 15000 });
  await host.waitForTimeout(300);
  await host.locator('#host').click();
  const dist = () => frame.evaluate(() => window.__parking.state.dist);
  const hint = await frame.evaluate(() => document.getElementById('status').textContent);
  assert(/Click/.test(hint), 'without the keyboard the hint still promises the keys: ' + hint);
  const b = await frame.locator('#btn-forward').boundingBox();
  await host.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await host.mouse.down();
  await host.waitForTimeout(350);
  await host.mouse.up();
  await host.waitForTimeout(500);
  const d1 = await dist();
  assert(d1 > 0.1, 'the pedal did not drive');
  await host.keyboard.down('ArrowUp');
  await host.waitForTimeout(600);
  await host.keyboard.up('ArrowUp');
  await host.waitForTimeout(400);
  const d2 = await dist();
  await ctx.close();
  assert(d2 > d1 + 0.3, `ArrowUp drove ${(d2 - d1).toFixed(2)} m after a press on the pedal`);
});

// ---------------------------------------------------------------- phone

const phoneOpts = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const phone = await open({ ...phoneOpts, colorScheme: 'light' });
await check('phone: no sideways scroll, scene and driving controls share the first screen', async () => {
  const p = phone.page;
  const r = await p.evaluate(() => {
    const box = (id) => {
      const b = document.getElementById(id).getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height };
    };
    return {
      sw: document.documentElement.scrollWidth,
      iw: window.innerWidth,
      ih: window.innerHeight,
      view: box('view'),
      fwd: box('btn-forward'),
      rev: box('btn-reverse'),
      steer: box('steer'),
    };
  });
  assert(r.sw <= r.iw + 1, `page is ${r.sw}px wide in a ${r.iw}px viewport`);
  for (const k of ['view', 'fwd', 'rev', 'steer']) {
    const b = r[k];
    assert(b.w > 0 && b.h > 0, `${k} is not visible`);
    assert(b.top >= -1 && b.bottom <= r.ih + 1, `${k} is outside the first screen (top ${Math.round(b.top)}, bottom ${Math.round(b.bottom)} of ${r.ih})`);
    assert(b.left >= -1 && b.right <= r.iw + 1, `${k} sticks out sideways`);
  }
  assert(r.view.w >= 300 && r.view.h >= 260, `scene is only ${Math.round(r.view.w)}x${Math.round(r.view.h)} px on a phone`);
  assert(r.fwd.w >= 44 && r.fwd.h >= 44 && r.rev.w >= 44 && r.rev.h >= 44, 'drive buttons are smaller than 44px touch targets');
});
await shot(phone.page, 'phone-light-start');
await shot(phone.page, 'phone-light-full', true);

await check('phone: two thumbs can steer and drive at the same time', async () => {
  const p = phone.page;
  await fresh(p);
  // a door as wide as the garage: the turning car is still rolling freely when the Forward thumb lifts
  await p.evaluate((w) => window.__parking.setConfig({ garage: { doorWidth: w } }), S.DEFAULT_GARAGE.width);
  await p.evaluate(() => window.scrollTo(0, 0));
  const cdp = await phone.ctx.newCDPSession(p);
  const st = await centre(p, 'steer');
  const fw = await centre(p, 'btn-forward');
  const a = await state(p);
  const steerPt = (dx) => ({ x: Math.round(st.x + dx), y: Math.round(st.y), id: 0 });
  const fwdPt = { x: Math.round(fw.x), y: Math.round(fw.y), id: 1 };
  const heldNow = () =>
    p.evaluate(() => ({ fwd: document.getElementById('btn-forward').classList.contains('is-held'), steer: document.getElementById('steer').classList.contains('is-held') }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [steerPt(0)] });
  for (let i = 1; i <= 5; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [steerPt((-st.w * 0.3 * i) / 5)] });
    await p.waitForTimeout(30);
  }
  const end = steerPt(-st.w * 0.3);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [end, fwdPt] });
  await p.waitForTimeout(1200);
  const mid = await state(p);
  const both = await heldNow();
  // touchEnd lifts the points it lists: first the Forward thumb alone
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [fwdPt] });
  await p.waitForTimeout(900);
  const b = await state(p);
  const one = await heldNow();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await p.waitForTimeout(300);
  const c = await state(p);
  const none = await heldNow();
  assert(mid.steer > 0.08, `steer = ${mid.steer.toFixed(3)} while a thumb held the slider left`);
  assert(mid.dist > a.dist + 0.1, 'the car did not move while a second thumb held Forward');
  assert(both.fwd && both.steer, 'Forward and the slider were not both held with two thumbs down');
  assert(mid.v > 0.5 && !mid.contact && mid.bumps === 0, `the car was not rolling freely with both thumbs down (v ${mid.v.toFixed(2)}, bumps ${mid.bumps})`);
  assert(!one.fwd && one.steer, 'lifting the Forward thumb did not release Forward alone');
  assert(b.v === 0, 'the car kept moving after the Forward thumb lifted');
  assert(b.dist > mid.dist && b.bumps === 0, 'the car did not roll to a stop by itself after the Forward thumb lifted');
  assert(Math.abs(b.steer - mid.steer) < 0.02, 'steering changed when the Forward thumb lifted');
  assert(!none.steer, 'the slider is still held after the last thumb lifted');
  assert(Math.abs(c.steer - b.steer) < 0.02, 'steering changed when the thumb lifted');
});
await check('phone: a swipe that scrolls the sheet does not move the slider it started on', async () => {
  const p = phone.page;
  await fresh(p);
  await hold(p, 'ArrowUp', 400);
  const run = await waitStopped(p);
  await p.locator('#tab-car').tap();
  await p.waitForTimeout(150);
  const cdp = await phone.ctx.newCDPSession(p);
  const where = () =>
    p.evaluate(() => {
      const s = document.getElementById('car-length-range');
      s.scrollIntoView({ block: 'center' });
      const b = s.getBoundingClientRect();
      return { x: b.left, y: b.top + b.height / 2, w: b.width, top: document.getElementById('setup').scrollTop };
    });
  const swipe = async (from, dx, dy) => {
    const b = await where();
    const x0 = b.x + b.w * from;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: Math.round(x0), y: Math.round(b.y), id: 0 }] });
    await p.waitForTimeout(40);
    for (let i = 1; i <= 10; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(x0 + (dx * i) / 10), y: Math.round(b.y + (dy * i) / 10), id: 0 }] });
      await p.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.waitForTimeout(400);
    return b.top;
  };
  const top0 = await swipe(0.85, 0, -80);
  const after = await p.evaluate(() => ({ top: document.getElementById('setup').scrollTop, slider: Number(document.getElementById('car-length-range').value) }));
  assert(after.top > top0 + 20, 'the swipe did not scroll the sheet');
  assert((await car(p)).length === S.DEFAULT_CAR.length && after.slider === S.DEFAULT_CAR.length, `the scroll changed the car's length to ${(await car(p)).length} (slider at ${after.slider})`);
  assert((await state(p)).dist === run.dist, 'the scroll restarted the run');
  await swipe(0.3, 45, 0);
  assert((await car(p)).length > S.DEFAULT_CAR.length + 0.3, 'dragging the slider sideways no longer sets the length');
  await p.locator('#tab-drive').tap();
});

await check('phone: a touch that leaves a slider where it was changes nothing, and neither does a slanted scroll', async () => {
  const p = phone.page;
  await fresh(p);
  // a width off the slider's grid: its thumb stands at 9, the middle of the track
  await p.evaluate(() => window.__parking.setConfig({ garage: { width: 9.03 } }));
  await hold(p, 'ArrowUp', 400);
  const run = await waitStopped(p);
  await p.locator('#tab-garage').tap();
  await p.waitForTimeout(150);
  const cdp = await phone.ctx.newCDPSession(p);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 0 }] });
  const where = () =>
    p.evaluate(() => {
      const s = document.getElementById('garage-width-range');
      s.scrollIntoView({ block: 'center' });
      const b = s.getBoundingClientRect();
      return { x: b.left, y: b.top + b.height / 2, w: b.width };
    });
  const kept = async (what) => {
    assert((await garage(p)).width === 9.03, `${what} changed the width to ${(await garage(p)).width}`);
    assert((await state(p)).dist === run.dist, `${what} restarted the run`);
  };
  // a finger put on the middle of the thumb and lifted again
  let b = await where();
  await touch('touchStart', b.x + b.w / 2, b.y);
  await p.waitForTimeout(100);
  await touch('touchEnd');
  await p.waitForTimeout(300);
  await kept('a finger put on the thumb and lifted');
  // a swipe that scrolls the sheet, some 35 degrees off the vertical
  b = await where();
  const x0 = b.x + b.w * 0.3;
  await touch('touchStart', Math.round(x0), Math.round(b.y));
  await p.waitForTimeout(40);
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', Math.round(x0 + 6 * i), Math.round(b.y - 8.5 * i));
    await p.waitForTimeout(16);
  }
  await touch('touchEnd');
  await p.waitForTimeout(400);
  await kept('a slanted scroll');
  await p.locator('#tab-drive').tap();
});

await check('small screens: nothing overlaps in any shape, and held sideways each thumb has its control', async () => {
  const p = phone.page;
  const measure = () =>
    p.evaluate(() => {
      const q = (sel) => document.querySelector(sel).getBoundingClientRect();
      const meet = (a, b) => a.width > 0 && b.width > 0 && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      const parts = { tabs: q('#tabs'), steering: q('.steering'), pedals: q('.pedals'), view: q('#view'), cluster: q('#cluster') };
      const names = Object.keys(parts);
      const clashes = [];
      for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) if (meet(parts[names[i]], parts[names[j]])) clashes.push(`${names[i]} over ${names[j]}`);
      const brand = q('.brand');
      const actions = q('.actions');
      let covered = 0;
      for (const t of document.querySelectorAll('[role="tab"]')) {
        const b = t.getBoundingClientRect();
        const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height * 0.8);
        if (!(e === t || t.contains(e))) covered++;
      }
      return {
        clashes,
        covered,
        view: [Math.round(parts.view.width), Math.round(parts.view.height)],
        bottom: Math.round(Math.max(parts.steering.bottom, parts.pedals.bottom)),
        pedalsAt: Math.round(parts.pedals.left + parts.pedals.width / 2),
        steerAt: Math.round(parts.steering.left + parts.steering.width / 2),
        sideways: document.documentElement.scrollWidth - window.innerWidth,
        oneRow: brand.height === 0 || Math.abs(brand.top + brand.height / 2 - (actions.top + actions.height / 2)) < 10,
        height: window.innerHeight,
      };
    });
  const bad = [];
  // held sideways: the plan beside the controls, the tabs clear of them, steering left and pedals right as when held upright
  for (const [w, h] of [[640, 360], [667, 375], [720, 360], [800, 360], [812, 375], [844, 390]]) {
    await p.setViewportSize({ width: w, height: h });
    await p.waitForTimeout(120);
    const r = await measure();
    const hands = r.pedalsAt > (2 * w) / 3 && r.steerAt < w / 2;
    if (r.clashes.length || r.covered || r.sideways > 1 || r.view[0] < 220 || r.view[1] < 250 || r.bottom > r.height + 1 || !hands) bad.push(`${w}x${h} ${JSON.stringify(r)}`);
  }
  // upright: the mark and the actions share the header's first row at every width
  for (const w of [320, 340, 351, 360, 375, 412, 441, 455, 470, 500, 560, 580]) {
    await p.setViewportSize({ width: w, height: 800 });
    await p.waitForTimeout(60);
    const r = await measure();
    if (!r.oneRow || r.sideways > 1 || r.clashes.length) bad.push(`${w}x800 ${JSON.stringify(r)}`);
  }
  // a short phone keeps a plan worth the name
  await p.setViewportSize({ width: 360, height: 640 });
  await p.waitForTimeout(120);
  const short = await measure();
  if (short.view[1] < 250 || short.clashes.length) bad.push(`360x640 ${JSON.stringify(short)}`);
  // a tablet upright: the car drawing keeps its size
  await p.setViewportSize({ width: 768, height: 1024 });
  await p.locator('#tab-car').tap();
  await p.waitForTimeout(120);
  const drawing = await p.evaluate(() => document.getElementById('car-diagram').getBoundingClientRect().width);
  if (drawing > 345) bad.push(`768x1024 car drawing ${Math.round(drawing)} px wide`);
  await p.locator('#tab-drive').tap();
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(150);
  assert(bad.length === 0, bad.join(' | '));
});

await check('phone: the longest messages fit the status line without moving the plan', async () => {
  const p = phone.page;
  await fresh(p);
  const plan = () =>
    p.evaluate(() => {
      const b = document.getElementById('view').getBoundingClientRect();
      return `${Math.round(b.width)}x${Math.round(b.height)} at ${Math.round(b.top)}`;
    });
  const at = await plan();
  const moved = [];
  const tell = async (config, solve) => {
    await p.evaluate((c) => window.__parking.setConfig(c), config);
    if (solve) await p.evaluate(() => window.__parking.solve());
    await p.waitForTimeout(200);
    const now = await plan();
    if (now !== at) moved.push(`the plan, ${at}, is ${now} under "${await statusText(p)}"`);
  };
  // the car with its margin wider than the door
  await tell({ car: { width: 2.5, margin: 0.2 } }, false);
  assert(/does not fit/.test(await statusText(p)), 'expected the door to be too narrow: ' + (await statusText(p)));
  // too long, with its margin, to swing round between the side walls
  await tell({ garage: { width: 4.4, depth: 5 }, car: { width: S.DEFAULT_CAR.width, margin: 0.1 } }, true);
  assert(/cannot turn around/.test(await statusText(p)), 'expected a garage too narrow to turn in: ' + (await statusText(p)));
  assert(moved.length === 0, moved.join(' | '));
});

await check('held sideways: the success sign stays off the garage floor, or is left out', async () => {
  const p = phone.page;
  await fresh(p);
  // one box over the whole floor: a tap that picks it has landed on the garage
  await p.evaluate((g) => window.__parking.setConfig({ garage: { ...g, obstacles: [{ kind: 'box', x: 0, y: g.depth / 2, w: g.width, h: g.depth, rot: 0 }] } }), S.START_GARAGE);
  await p.evaluate(() => Object.assign(window.__parking.state, { done: true, result: 'success', moves: 5, dist: 18.5, t: 24 }));
  const bad = [];
  let shown = 0;
  for (const [w, h] of [[667, 375], [720, 360], [844, 390]]) {
    await p.setViewportSize({ width: w, height: h });
    await p.waitForTimeout(150);
    const sign = await p.evaluate(() => {
      const n = document.getElementById('result');
      const b = n.getBoundingClientRect();
      return { shown: !n.hidden && getComputedStyle(n).visibility !== 'hidden', x: b.left, y: b.top, w: b.width, h: b.height };
    });
    if (!sign.shown) continue;
    shown++;
    for (const [u, v] of [[0.5, 0.5], [0.05, 0.1], [0.95, 0.1], [0.05, 0.9], [0.95, 0.9]]) {
      await p.touchscreen.tap(sign.x + sign.w * u, sign.y + sign.h * v);
      if ((await p.locator('#obstacle-0').getAttribute('aria-pressed')) === 'true') {
        bad.push(`${w}x${h}: the sign lies on the garage floor`);
        break;
      }
    }
  }
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(150);
  assert(bad.length === 0, bad.join(' | '));
  assert(shown > 0, 'the sign was shown at none of the sizes');
});

await check('held sideways: no page scroll at 340 px high, whole preset names, the AUTO tag clear of the gear', async () => {
  const p = phone.page;
  await fresh(p);
  const bad = [];
  await p.setViewportSize({ width: 844, height: 340 });
  await p.waitForTimeout(120);
  const scroll = await p.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  if (scroll > 0) bad.push(`844x340: the page scrolls by ${scroll} px`);
  // the narrow console of a small phone
  await p.setViewportSize({ width: 667, height: 375 });
  for (const [tab, list] of [['tab-garage', 'garage-preset'], ['tab-car', 'car-preset']]) {
    await p.locator('#' + tab).tap();
    await p.waitForTimeout(100);
    const cut = await p.evaluate((id) => {
      const n = document.getElementById(id);
      const cs = getComputedStyle(n);
      const g = document.createElement('canvas').getContext('2d');
      g.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = n.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      return [...n.options].map((o) => o.textContent).filter((t) => g.measureText(t).width > room);
    }, list);
    if (cut.length) bad.push(`667x375: #${list} has no room for "${cut.join('", "')}"`);
  }
  await p.locator('#tab-drive').tap();
  // the tag shows while the autopilot drives
  const r = await p.evaluate(() => window.__parking.solve());
  assert(r.status === 'found', 'no plan');
  await p.evaluate(() => {
    window.__parking.setTimeScale(0.25);
    window.__run = window.__parking.play();
  });
  await p.waitForFunction(() => !document.getElementById('hud-auto').hidden, null, { timeout: 5000 });
  const over = await p.evaluate(() => {
    const cell = document.getElementById('hud-gear');
    const tag = document.getElementById('hud-auto').getBoundingClientRect();
    const text = (n) => {
      const r = document.createRange();
      r.selectNodeContents(n);
      return r.getBoundingClientRect();
    };
    const meet = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const hit = [];
    if (meet(tag, text(cell.querySelector('.gauge-label')))) hit.push('the label');
    if ([...cell.querySelectorAll('.gear-letters b')].some((b) => meet(tag, text(b)))) hit.push('the letters');
    return hit;
  });
  await p.locator('#btn-play').tap();
  await p.evaluate(() => window.__run);
  await p.evaluate(() => window.__parking.setTimeScale(1));
  if (over.length) bad.push(`667x375: the AUTO tag covers ${over.join(' and ')} of the gear instrument`);
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(150);
  assert(bad.length === 0, bad.join(' | '));
});

// a mid-manoeuvre view in the default garage for visual review
await fresh(phone.page);
await hold(phone.page, 'ArrowUp', 2600);
await hold(phone.page, 'ArrowLeft', 1500);
await hold(phone.page, 'ArrowUp', 900);
await waitStopped(phone.page).catch(() => {});
await shot(phone.page, 'phone-light-driving');
await phone.ctx.close();

const phoneDark = await open({ ...phoneOpts, colorScheme: 'dark' });
await shot(phoneDark.page, 'phone-dark-start');
await shot(phoneDark.page, 'phone-dark-full', true);
await phoneDark.ctx.close();

// ----------------------------------------- driver's view and parking sensors

// The driver's view, as the page shows it.
const viewState = (p) =>
  p.evaluate(() => ({
    view: window.__parking.opts.view,
    active: window.__parking.fpv.active,
    fpvShown: !document.getElementById('fpv').hidden,
    planShown: !document.getElementById('view').hidden,
    pressed: document.getElementById('btn-view').getAttribute('aria-pressed'),
    name: document.getElementById('btn-view').getAttribute('aria-label'),
    label: document.getElementById('btn-view-label').textContent,
    title: document.getElementById('btn-view').title,
  }));
const audio = (p) => p.evaluate(() => window.__parking.audio);
const carAudio = (p) => p.evaluate(() => window.__parking.carAudio);
// The car sounds and the car, sampled in the page every frame while fn runs:
// a brake hiss or a squeal lasts a few frames only. busy: the solver searching.
async function recordCar(p, fn) {
  await p.evaluate(() => {
    const rec = (window.__carRec = []);
    const tick = (t) => {
      if (window.__carRec !== rec) return;
      const s = window.__parking.state;
      const busy = document.getElementById('btn-solve').classList.contains('is-busy');
      rec.push({ ...window.__parking.carAudio, v: s.v, steer: s.steer, done: s.done, busy, t });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // from a frame before fn begins
  await p.waitForFunction(() => window.__carRec && window.__carRec.length >= 2);
  await fn();
  return p.evaluate(() => {
    const rec = window.__carRec;
    window.__carRec = null;
    return rec;
  });
}
const most = (rec, key) => rec.reduce((m, r) => Math.max(m, r[key]), -Infinity);
const brief = (r) => JSON.stringify(r, (k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v));
// The WebGL canvas of the driver's view, read back at its own resolution
// (it keeps its picture between frames): what a test function picks out of
// the given CSS-px boxes, and of everything outside them.
const readView = (p, boxes, test) =>
  p.evaluate(
    ([b, t]) => {
      const gl = document.querySelector('#fpv canvas');
      const info = window.__parking.fpv;
      const k = gl.width / info.size.w;
      const c = document.createElement('canvas');
      c.width = gl.width;
      c.height = gl.height;
      const g = c.getContext('2d');
      g.drawImage(gl, 0, 0);
      const data = g.getImageData(0, 0, c.width, c.height).data;
      const pick = new Function('r', 'g', 'b', 'return ' + t);
      const out = {};
      for (const name of Object.keys(b)) out[name] = { n: 0, sx: 0, w: b[name].w };
      out.rest = { n: 0, sx: 0, w: info.size.w };
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          const i = (y * c.width + x) * 4;
          if (!pick(data[i], data[i + 1], data[i + 2])) continue;
          const cx = x / k;
          const cy = y / k;
          let home = 'rest';
          for (const name of Object.keys(b)) {
            const r = b[name];
            if (cx >= r.x && cx < r.x + r.w && cy >= r.y && cy < r.y + r.h) home = name;
          }
          out[home].n++;
          out[home].sx += home === 'rest' ? cx : cx - b[home].x;
        }
      }
      // where across its box the picked pixels lie on average, 0 left to 1 right
      for (const name of Object.keys(out)) out[name].x = out[name].n ? out[name].sx / out[name].n / out[name].w : null;
      return out;
    },
    [boxes, test]
  );
// pixels of the box painted pure green below; the scene's shading only darkens it
const GREEN = 'g > 90 && g > 2 * r + 30 && g > 2 * b + 30';

const fp = await open({ viewport: { width: 1360, height: 860 }, colorScheme: 'light' });
const pg = fp.page;

await check('the view button and V switch between the plan and the driver’s view', async () => {
  await fresh(pg);
  const a = await viewState(pg);
  assert(a.view === 'plan' && !a.active && !a.fpvShown && a.planShown && a.pressed === null && a.name === 'Driver’s view' && a.label === 'Driver' && /Driver’s view \(V\)/.test(a.title), 'at the start: ' + JSON.stringify(a));
  await pg.locator('#btn-view').click();
  await pg.waitForTimeout(250);
  const b = await viewState(pg);
  assert(b.view === 'driver' && b.active && b.fpvShown && !b.planShown && b.pressed === null && b.name === 'Plan view' && b.label === 'Plan' && /Plan view \(V\)/.test(b.title), 'after the button: ' + JSON.stringify(b));
  assert((await activeId(pg)) !== 'btn-view', 'the button kept the keyboard after a click');
  // the keys still drive with the driver's view on screen
  await hold(pg, 'ArrowUp', 400);
  assert((await waitStopped(pg)).dist > 0.1, 'the arrow key did not drive in the driver’s view');
  await pg.keyboard.press('v');
  await pg.waitForTimeout(200);
  const c = await viewState(pg);
  assert(c.view === 'plan' && !c.active && c.planShown && !c.fpvShown && c.name === 'Driver’s view', 'V did not bring the plan back: ' + JSON.stringify(c));
  await pg.keyboard.press('v');
  await pg.waitForTimeout(200);
  assert((await viewState(pg)).view === 'driver', 'V did not show the driver’s view');
  await pg.keyboard.press('v');
  await pg.waitForTimeout(100);
});

await check('the driver’s view is drawn in 3D and drawn again as the car moves, not while it stands', async () => {
  await fresh(pg);
  await pg.evaluate(() => window.__parking.setView('driver'));
  await pg.waitForTimeout(300);
  const sample = () =>
    pg.evaluate(() => {
      const gl = document.querySelector('#fpv canvas');
      const c = document.createElement('canvas');
      c.width = 120;
      c.height = 80;
      const g = c.getContext('2d');
      g.drawImage(gl, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const seen = new Set();
      const sum = [];
      for (let i = 0; i < d.length; i += 4) {
        seen.add(((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3));
        sum.push(d[i] + d[i + 1] + d[i + 2]);
      }
      return { colours: seen.size, sum, frames: window.__parking.fpv.frames, webgl: window.__parking.fpv.webgl };
    });
  const a = await sample();
  assert(a.webgl >= 1 && a.frames > 0, `nothing drawn (WebGL ${a.webgl}, ${a.frames} frames)`);
  assert(a.colours >= 16, `the driver’s view shows only ${a.colours} colours`);
  await pg.waitForTimeout(300);
  const idle = await sample();
  assert(idle.frames === a.frames, `${idle.frames - a.frames} frame(s) drawn while nothing changed`);
  await hold(pg, 'ArrowUp', 700);
  await waitStopped(pg);
  await pg.waitForTimeout(100);
  const b = await sample();
  let moved = 0;
  for (let i = 0; i < a.sum.length; i++) if (Math.abs(a.sum[i] - b.sum[i]) > 30) moved++;
  assert(b.frames > a.frames, 'no new frame after the car moved');
  assert(moved / a.sum.length > 0.05, `only ${((100 * moved) / a.sum.length).toFixed(1)} % of the view changed as the car drove 1 m`);
  await shot(pg, 'desktop-light-driver-start');
});

await check('the mirrors show what is behind the car, the right way round, and the view ahead does not', async () => {
  await fresh(pg);
  await pg.evaluate(() => window.__parking.setView('driver'));
  // a box painted pure green, for its pixels to stand out
  await pg.evaluate(() => {
    const s = document.documentElement.style;
    s.setProperty('--obstacle', '#00ff00');
    s.setProperty('--obstacle-edge', '#00ff00');
    document.documentElement.setAttribute('data-theme', 'light'); // the page reads its colours again
  });
  const bad = [];
  try {
    // the car in the triple garage, nose to +x: its left is +y
    for (const [side, dy] of [['left', 1.2], ['right', -1.2]]) {
      await pg.evaluate((o) => window.__parking.setConfig({ garage: { ...o.g, obstacles: [o.box] } }), { g: S.START_GARAGE, box: { kind: 'box', x: -3.6, y: 3 + dy, w: 0.8, h: 0.8, rot: 0 } });
      await pg.evaluate(() => Object.assign(window.__parking.state, { x: -0.2, y: 3, th: 0, v: 0, steer: 0 }));
      await pg.waitForTimeout(250);
      const rects = await pg.evaluate(() => window.__parking.fpv.rects);
      const boxes = { rear: mirrorGlass(rects.rear), left: mirrorGlass(rects.left), right: mirrorGlass(rects.right) };
      const o = await readView(pg, boxes, GREEN);
      const other = side === 'left' ? 'right' : 'left';
      if (!(o.rear.n > 20)) bad.push(`behind ${side}: ${o.rear.n} px in the rear-view mirror`);
      else if (side === 'left' ? !(o.rear.x < 0.45) : !(o.rear.x > 0.55)) bad.push(`behind ${side}: in the rear-view mirror at ${o.rear.x.toFixed(2)} across`);
      if (!(o[side].n > 20)) bad.push(`behind ${side}: ${o[side].n} px in the ${side} door mirror`);
      if (o[other].n) bad.push(`behind ${side}: ${o[other].n} px in the ${other} door mirror`);
      if (o.rest.n) bad.push(`behind ${side}: ${o.rest.n} px in the view ahead`);
    }
    // ahead and to the left: on the left of the view ahead, which is not mirrored
    await pg.evaluate((o) => window.__parking.setConfig({ garage: { ...o.g, obstacles: [o.box] } }), { g: S.START_GARAGE, box: { kind: 'box', x: 3.2, y: 4.6, w: 0.8, h: 0.8, rot: 0 } });
    await pg.evaluate(() => Object.assign(window.__parking.state, { x: -0.2, y: 3, th: 0, v: 0, steer: 0 }));
    await pg.waitForTimeout(250);
    const ahead = await readView(pg, {}, GREEN);
    if (!(ahead.rest.n > 100 && ahead.rest.x < 0.5)) bad.push(`ahead left: ${ahead.rest.n} px at ${ahead.rest.x} across the view`);
    await shot(pg, 'desktop-light-driver-mirrors');
  } finally {
    await pg.evaluate(() => {
      const s = document.documentElement.style;
      s.removeProperty('--obstacle');
      s.removeProperty('--obstacle-edge');
      document.documentElement.removeAttribute('data-theme');
    });
  }
  assert(bad.length === 0, bad.join(' | '));
});

await check('the rear sensors read less and less while reversing to the lane end, the beeps quicken, and a tone holds there', async () => {
  await fresh(pg, 0.5);
  await pg.evaluate(() => window.__parking.setView('plan'));
  const start = await pg.evaluate(() => window.__parking.sensors.rear.dist);
  assert(!(start < 1.45), `the rear sensors find something ${start} m away at the start`);
  await pg.keyboard.down('ArrowDown');
  const seen = [];
  const t0 = Date.now();
  for (;;) {
    await pg.waitForTimeout(60);
    const r = await pg.evaluate(() => ({ dist: window.__parking.sensors.rear.dist, v: window.__parking.state.v, a: window.__parking.audio }));
    seen.push(r);
    if ((r.v === 0 && Date.now() - t0 > 800) || Date.now() - t0 > 9000) break;
  }
  await pg.waitForTimeout(300);
  const held = await audio(pg);
  await shot(pg, 'desktop-light-plan-sensors');
  await pg.keyboard.up('ArrowDown');
  await pg.waitForTimeout(250);
  const after = await audio(pg);
  await pg.evaluate(() => window.__parking.setTimeScale(1));
  const dists = seen.map((r) => r.dist).filter((d) => d < Infinity);
  assert(dists.length >= 8, `only ${dists.length} readings in range on the way back`);
  for (let i = 1; i < dists.length; i++) assert(dists[i] <= dists[i - 1] + 1e-9, `the reading rose from ${dists[i - 1].toFixed(3)} to ${dists[i].toFixed(3)} m`);
  assert(dists[0] > 1.2 && dists[dists.length - 1] < 0.05, `readings ran from ${dists[0].toFixed(2)} to ${dists[dists.length - 1].toFixed(2)} m`);
  const beeps = seen.filter((r) => r.a.mode === 'beep').map((r) => r.a.interval);
  assert(beeps.length >= 5, `only ${beeps.length} samples of beeping`);
  for (let i = 1; i < beeps.length; i++) assert(beeps[i] <= beeps[i - 1] + 1e-9, `the beeps slowed from every ${beeps[i - 1].toFixed(3)} to ${beeps[i].toFixed(3)} s`);
  assert(beeps[0] - beeps[beeps.length - 1] > 0.3, `the beeps only went from every ${beeps[0].toFixed(2)} to ${beeps[beeps.length - 1].toFixed(2)} s`);
  assert(seen.every((r) => r.a.group === 'rear' || r.v === 0), 'other sensors than the rear ones sounded while reversing');
  assert(held.mode === 'tone' && held.toneOn, 'no steady tone at the lane end with reverse held: ' + JSON.stringify(held));
  assert(held.unlocked && held.running && held.beeps > 0, 'the sound never started: ' + JSON.stringify(held));
  assert(after.mode === 'off' && !after.toneOn && after.group === null, 'not quiet once the pedal is up: ' + JSON.stringify(after));
});

await check('the sensors are quiet in neutral, and M and the sound button mute them', async () => {
  // at the lane end, touching it
  await fresh(pg, 4);
  await hold(pg, 'ArrowDown', 1200);
  await waitStopped(pg);
  await pg.evaluate(() => window.__parking.setTimeScale(1));
  await pg.waitForTimeout(150);
  const neutral = await pg.evaluate(() => ({ a: window.__parking.audio, dist: window.__parking.sensors.rear.dist }));
  assert(neutral.dist < 0.05, `the car stopped ${neutral.dist} m from the lane end`);
  assert(neutral.a.mode === 'off' && !neutral.a.toneOn, 'standing in neutral it sounds: ' + JSON.stringify(neutral.a));
  const sound = () => pg.evaluate(() => ({ a: window.__parking.audio, car: window.__parking.carAudio, pressed: document.getElementById('btn-sound').getAttribute('aria-pressed'), box: document.getElementById('sound-on').checked, on: window.__parking.opts.sound }));
  await pg.keyboard.down('ArrowDown');
  try {
    await pg.waitForTimeout(250);
    const on = await sound();
    assert(on.a.mode === 'tone' && on.a.toneOn && on.pressed === 'true' && on.box && on.on, 'no tone with reverse held at the lane end: ' + JSON.stringify(on));
    await pg.keyboard.press('m');
    await pg.waitForTimeout(150);
    const muted = await sound();
    assert(!muted.a.enabled && muted.a.mode === 'off' && !muted.a.toneOn && muted.pressed === 'false' && !muted.box && !muted.on, 'M did not mute: ' + JSON.stringify(muted));
    // M is all sound: the car's too
    assert(!muted.car.enabled && muted.car.master === 0, 'M left the car sounds on: ' + JSON.stringify(muted.car));
    await pg.keyboard.press('m');
    await pg.waitForTimeout(150);
    const back = await sound();
    assert(back.a.enabled && back.a.mode === 'tone' && back.pressed === 'true' && back.box, 'M again did not bring the sound back: ' + JSON.stringify(back));
    assert(back.car.enabled && back.car.master > 0, 'M again did not bring the car sounds back: ' + JSON.stringify(back.car));
    await pg.locator('#btn-sound').click();
    await pg.waitForTimeout(150);
    const button = await sound();
    assert(!button.a.enabled && button.a.mode === 'off' && !button.a.toneOn && button.pressed === 'false' && !button.box, 'the button did not mute: ' + JSON.stringify(button));
    assert(!button.car.enabled && button.car.master === 0, 'the button left the car sounds on: ' + JSON.stringify(button.car));
    await pg.locator('#btn-sound').click();
    await pg.waitForTimeout(150);
    assert((await sound()).a.mode === 'tone', 'the button did not bring the sound back');
  } finally {
    await pg.keyboard.up('ArrowDown');
  }
});

await check('holding forward revs the engine up, and letting go brakes with a hiss and settles with a thump at rest', async () => {
  await fresh(pg);
  await pg.evaluate(() => window.__parking.setView('plan'));
  // a key press, as the sound starts only from one
  await pg.keyboard.press('c');
  await pg.waitForTimeout(300);
  const rec = await recordCar(pg, async () => {
    await hold(pg, 'ArrowUp', 1300);
    await waitStopped(pg);
    await pg.waitForTimeout(300);
  });
  const first = rec[0];
  const last = rec[rec.length - 1];
  assert(first.supported && first.running && first.enabled && first.master > 0 && first.nodes > 0, 'the car sounds are not playing: ' + brief(first));
  assert(first.v === 0 && first.rpm < 900 && first.load < 0.1, 'standing, the engine does not idle: ' + brief(first));
  // up to top speed: the load first, then the rpm with the speed
  const top = rec.findIndex((r) => r.v >= 1.5 - 1e-9);
  assert(top > 0, 'the car never reached top speed');
  const pulling = rec.slice(0, top);
  assert(most(pulling, 'load') > 0.8, `the load only reached ${most(pulling, 'load').toFixed(2)} pulling away`);
  for (let i = 1; i < pulling.length; i++) assert(pulling[i].rpm >= pulling[i - 1].rpm - 1, `the rpm fell from ${pulling[i - 1].rpm.toFixed(0)} to ${pulling[i].rpm.toFixed(0)} while speeding up`);
  assert(most(rec, 'rpm') > 1600, `the rpm only reached ${most(rec, 'rpm').toFixed(0)}`);
  // let go: braking from the first frame that is slower than the one before
  const slow = rec.findIndex((r, i) => i > top && r.v < rec[i - 1].v);
  assert(slow > top, 'the car never slowed down');
  const braking = rec.slice(slow, rec.findIndex((r, i) => i > slow && r.v === 0));
  assert(braking.length > 0, 'no frames while braking');
  assert(most(braking, 'hiss') > 0.3, `the brake hiss only reached ${most(braking, 'hiss').toFixed(2)}`);
  assert(braking.slice(3).every((r) => r.load < 0.1), 'the engine kept its load while braking: ' + brief(braking.map((r) => r.load)));
  assert(most(rec.slice(slow), 'squeal') > 0.1, 'no brake squeal at the end of the stop');
  // the thump: once, as the car comes to rest
  const thumped = rec.findIndex((r) => r.thumps > first.thumps);
  assert(last.thumps === first.thumps + 1, `${last.thumps - first.thumps} thumps for one stop`);
  assert(rec[thumped].v === 0, `the thump came at ${rec[thumped].v} m/s, not at rest`);
  assert(last.hiss < 0.05 && last.squeal < 0.05 && last.load < 0.05 && last.rpm < 900, 'still braking once at rest: ' + brief(last));
  assert(last.nodes === first.nodes, `the graph grew from ${first.nodes} to ${last.nodes} nodes`);
});

await check('turning the wheel while standing whines the power steering and scrubs the tyres, and the pump rises against the lock', async () => {
  await fresh(pg);
  const rec = await recordCar(pg, async () => {
    await hold(pg, 'ArrowLeft', 1300);
    await pg.waitForTimeout(800);
  });
  const c = await car(pg);
  const turning = rec.filter((r, i) => i > 0 && r.steer > rec[i - 1].steer && r.steer < c.maxSteer - 1e-6);
  const atLock = rec.filter((r) => r.steer >= c.maxSteer - 1e-6);
  const last = rec[rec.length - 1];
  assert(rec.every((r) => r.v === 0), 'the car moved');
  assert(turning.length >= 10 && atLock.length > 0, `${turning.length} frames turning, ${atLock.length} at the lock`);
  assert(rec[0].pump < 0.05 && rec[0].scrub < 0.05, 'steering sounds before the wheel turned: ' + brief(rec[0]));
  assert(most(turning, 'pump') > 0.6 && most(turning, 'scrub') > 0.6, `turning: pump ${most(turning, 'pump').toFixed(2)}, scrub ${most(turning, 'scrub').toFixed(2)}`);
  const turnPitch = most(turning, 'pumpPitch');
  assert(most(atLock, 'pumpPitch') > turnPitch * 1.2, `against the lock the pump went from ${turnPitch.toFixed(0)} to ${most(atLock, 'pumpPitch').toFixed(0)} Hz only`);
  assert(last.pump < 0.1 && last.scrub < 0.05, 'the steering sounds go on with the wheel still: ' + brief(last));
  await pg.keyboard.press('c');
  await pg.waitForTimeout(900);
});

await check('Solve pressed while driving: the brakes are heard to rest, and a wheel turned while it searches is heard', async () => {
  await fresh(pg);
  await pg.keyboard.press('c');
  // the search waits for the car to stop, and the car brakes all the while
  await pg.keyboard.down('ArrowUp');
  let rec;
  try {
    await pg.waitForFunction(() => window.__parking.state.v >= 1.5 - 1e-9, null, { timeout: 5000 });
    rec = await recordCar(pg, async () => {
      await pg.evaluate(() => window.__parking.solve());
      await pg.waitForTimeout(300);
    });
  } finally {
    await pg.keyboard.up('ArrowUp');
  }
  const braking = rec.filter((r) => r.busy && r.v > 0);
  const rest = rec.findIndex((r, i) => i > 0 && r.v === 0 && rec[i - 1].v > 0);
  assert(braking.length >= 8 && rest > 0 && rec[rest].busy, `${braking.length} frames braking while the solver searched`);
  assert(most(braking.slice(5), 'hiss') > 0.3, `the brake hiss only reached ${most(braking.slice(5), 'hiss').toFixed(2)} while the solver searched`);
  assert(most(rec.filter((r) => r.busy), 'squeal') > 0.1, 'no brake squeal at the end of the stop');
  assert(rec[rest].thumps === rec[rest - 1].thumps + 1 && rec[rec.length - 1].thumps === rec[0].thumps + 1, 'the stop did not settle with one thump at rest');
  assert(braking.every((r) => r.rpm > 770 + (1000 * r.v) / 1.5), 'the rpm fell ahead of the speed: ' + brief(braking.map((r) => [r.v, r.rpm])));
  // a garage where the search takes a while: the wheel turned meanwhile
  await pg.evaluate(() => {
    window.__parking.setConfig({ garage: { width: 5.6, depth: 5.4, doorWidth: 2.4, doorOffset: 0, obstacles: [] } });
    window.__parking.reset();
  });
  await pg.waitForTimeout(200);
  const steer = await recordCar(pg, async () => {
    const found = pg.evaluate(() => window.__parking.solve());
    await pg.waitForFunction(() => document.getElementById('btn-solve').classList.contains('is-busy'));
    await pg.keyboard.down('ArrowLeft');
    try {
      await found;
    } finally {
      await pg.keyboard.up('ArrowLeft');
    }
  });
  const turning = steer.filter((r, i) => i > 0 && r.busy && r.steer > steer[i - 1].steer);
  assert(turning.length >= 5, `only ${turning.length} frames turning the wheel while the solver searched`);
  assert(most(turning, 'pump') > 0.6 && most(turning, 'scrub') > 0.6, `turning while it searched: pump ${most(turning, 'pump').toFixed(2)}, scrub ${most(turning, 'scrub').toFixed(2)}`);
  await pg.keyboard.press('c');
  await pg.waitForTimeout(300);
});

await check('a touch on a wall thuds once, however long the pedal holds the car against it', async () => {
  await fresh(pg, 4);
  const before = await carAudio(pg);
  await pg.keyboard.down('ArrowUp');
  try {
    await pg.waitForFunction(() => window.__parking.state.bumps >= 1, null, { timeout: 9000 });
    await pg.waitForTimeout(800);
  } finally {
    await pg.keyboard.up('ArrowUp');
  }
  await pg.evaluate(() => window.__parking.setTimeScale(1));
  await pg.waitForTimeout(200);
  const after = await pg.evaluate(() => ({ bumps: window.__parking.state.bumps, car: window.__parking.carAudio }));
  assert(after.bumps === 1 && after.car.bumps === before.bumps + 1, `${after.bumps} touch(es), ${after.car.bumps - before.bumps} thud(s)`);
  assert(after.car.voices === 0 && after.car.nodes === before.nodes, 'the thud did not clear up: ' + brief(after.car));
});

await check('M mutes the beeps and the car, and each switch under Sound mutes only its own part', async () => {
  // at the lane end with reverse held: the steady tone
  await fresh(pg, 4);
  await hold(pg, 'ArrowDown', 1200);
  await waitStopped(pg);
  await pg.evaluate(() => window.__parking.setTimeScale(1));
  await pg.waitForTimeout(150);
  const read = () =>
    pg.evaluate(() => ({
      beeps: window.__parking.audio,
      car: window.__parking.carAudio,
      opts: window.__parking.opts,
      boxes: ['sound-on', 'sound-beeps', 'sound-car'].map((id) => document.getElementById(id).checked),
      greyed: ['sound-beeps', 'sound-car'].map((id) => document.getElementById(id).closest('.switch').classList.contains('is-overridden')),
      pressed: document.getElementById('btn-sound').getAttribute('aria-pressed'),
    }));
  const flip = async (id) => {
    await pg.locator(`label[for="${id}"]`).click();
    await pg.waitForTimeout(150);
  };
  const press = async () => {
    await pg.keyboard.press('m');
    await pg.waitForTimeout(150);
  };
  const beeping = (r) => r.beeps.enabled && r.beeps.mode === 'tone' && r.beeps.toneOn;
  const quietBeeps = (r) => !r.beeps.enabled && r.beeps.mode === 'off' && !r.beeps.toneOn;
  const carOn = (r) => r.car.enabled && r.car.master > 0;
  const carOff = (r) => !r.car.enabled && r.car.master === 0;
  await pg.keyboard.down('ArrowDown');
  try {
    await pg.waitForTimeout(250);
    const on = await read();
    assert(beeping(on) && carOn(on) && on.boxes.every(Boolean) && on.pressed === 'true' && !on.greyed.some(Boolean), 'at the start: ' + brief(on));
    // the tone holds: the car steps back under it
    assert(on.car.duck === 1, 'the car sounds do not duck under the sensor tone: ' + brief(on.car));
    await flip('sound-beeps');
    const noBeeps = await read();
    assert(quietBeeps(noBeeps) && carOn(noBeeps) && noBeeps.car.duck === 0, 'the beeps switch: ' + brief(noBeeps));
    assert(noBeeps.opts.sound && !noBeeps.opts.beeps && noBeeps.opts.carSounds && noBeeps.pressed === 'true', 'the beeps switch set: ' + brief(noBeeps.opts));
    await flip('sound-beeps');
    await flip('sound-car');
    const noCar = await read();
    assert(beeping(noCar) && carOff(noCar), 'the car switch: ' + brief(noCar));
    assert(noCar.opts.sound && noCar.opts.beeps && !noCar.opts.carSounds && noCar.pressed === 'true', 'the car switch set: ' + brief(noCar.opts));
    // M is all sound, and keeps each part's own switch as it was
    await press();
    const muted = await read();
    assert(quietBeeps(muted) && carOff(muted) && muted.pressed === 'false' && !muted.opts.sound, 'M: ' + brief(muted));
    assert(!muted.boxes[0] && muted.boxes[1] && !muted.boxes[2] && muted.greyed.every(Boolean), 'the switches under M: ' + brief(muted));
    await press();
    const half = await read();
    assert(beeping(half) && carOff(half) && half.pressed === 'true' && !half.greyed.some(Boolean), 'M again brought back what was off by its own switch: ' + brief(half));
    await flip('sound-car');
    await press();
    const all = await read();
    assert(quietBeeps(all) && carOff(all), 'M with every part on: ' + brief(all));
    await press();
    const back = await read();
    assert(beeping(back) && carOn(back) && back.boxes.every(Boolean), 'M did not bring every part back: ' + brief(back));
  } finally {
    await pg.keyboard.up('ArrowDown');
  }
});

await check('Watch plays the engine: it pulls and brakes with the autopilot, idles down and fades out once out, and a restart brings it back', async () => {
  await fresh(pg);
  await pg.keyboard.press('c');
  const r = await pg.evaluate(() => window.__parking.solve());
  assert(r && r.status === 'found', 'no plan: ' + JSON.stringify(r));
  await pg.evaluate(() => window.__parking.setTimeScale(4));
  const rec = await recordCar(pg, async () => {
    await pg.evaluate(() => window.__parking.play());
    await pg.waitForTimeout(2600);
  });
  await pg.evaluate(() => window.__parking.setTimeScale(1));
  const s = await state(pg);
  assert(s.done && s.result === 'success', 'the autopilot did not get out: ' + JSON.stringify(s));
  const driving = rec.filter((x) => !x.done);
  const end = rec.findIndex((x) => x.done);
  const backing = driving.filter((x) => x.v < -0.3);
  assert(driving.length > 20 && end > 0, `${driving.length} frames of driving`);
  assert(driving.every((x) => x.running && x.enabled), 'the sound stopped during Watch');
  assert(most(driving, 'rpm') > 1500 && most(driving, 'load') > 0.6, `while Watch drove: rpm up to ${most(driving, 'rpm').toFixed(0)}, load up to ${most(driving, 'load').toFixed(2)}`);
  assert(most(driving, 'hiss') > 0.1, `no brakes heard as the autopilot stopped (hiss up to ${most(driving, 'hiss').toFixed(2)})`);
  assert(rec[end].thumps > rec[0].thumps, 'no stop of the autopilot settled with a thump');
  assert(backing.length === 0 || most(backing, 'reverse') > 0.3, 'the reverse gear does not whine while the autopilot reverses');
  assert(most(driving, 'pump') > 0.3, 'the autopilot turned the wheel in silence');
  const last = rec[rec.length - 1];
  assert(last.engine < 0.02 && last.load === 0 && last.hiss < 0.01 && last.pump < 0.01, 'still sounding 2.6 s after the run: ' + brief(last));
  assert(rec.slice(end).every((x) => x.thumps === last.thumps), 'a thump after the run was over');
  await pg.keyboard.press('r');
  await pg.waitForTimeout(1000);
  const again = await carAudio(pg);
  assert(again.engine > 0.5 && again.rpm < 900, 'a new run did not bring the engine back: ' + brief(again));
});

await check('Watch at its own pace settles every stop of the autopilot with a thump, after a whole squeal', async () => {
  await fresh(pg);
  await pg.keyboard.press('c');
  const r = await pg.evaluate(() => window.__parking.solve());
  assert(r && r.status === 'found', 'no plan: ' + JSON.stringify(r));
  // the first stops are enough: the plan is not waited for
  const rec = await recordCar(pg, async () => {
    await pg.evaluate(() => {
      window.__parking.play();
    });
    await pg.waitForFunction(
      () => {
        const rec = window.__carRec;
        let n = 0;
        for (let i = 1; i < rec.length; i++) if (rec[i].v === 0 && rec[i - 1].v !== 0) n++;
        return n >= 2;
      },
      null,
      { timeout: 20000, polling: 100 }
    );
    await pg.waitForTimeout(400);
  });
  await pg.keyboard.press('Escape');
  await waitStopped(pg);
  const stops = [];
  let peak = 0;
  let from = 0;
  for (let i = 1; i < rec.length; i++) {
    peak = Math.max(peak, Math.abs(rec[i - 1].v));
    // at rest, or through rest into the other way within the frame
    if (!(rec[i].v === 0 && rec[i - 1].v !== 0) && !(rec[i].v * rec[i - 1].v < 0)) continue;
    if (peak >= 0.3) stops.push({ i, from });
    peak = Math.abs(rec[i].v);
    from = i;
  }
  assert(stops.length >= 2, `${stops.length} stops seen`);
  for (const { i, from } of stops) {
    assert(rec[i].thumps === rec[i - 1].thumps + 1, `the stop at frame ${i} did not settle with a thump: ` + brief(rec.slice(i - 2, i + 1).map((x) => [x.v, x.thumps])));
    if (i + 20 >= rec.length) continue; // its squeal not all recorded
    const loud = rec.slice(from, Math.min(rec.length, i + 40)).filter((x) => x.squeal > 0.1);
    const held = loud.length ? loud[loud.length - 1].t - loud[0].t : 0;
    assert(held >= 0.15 * 1000, `the squeal at the stop at frame ${i} lasted ${held.toFixed(0)} ms`);
  }
  assert(rec[rec.length - 1].thumps - rec[0].thumps === stops.length, `${rec[rec.length - 1].thumps - rec[0].thumps} thumps for ${stops.length} stops`);
});

await check('the car goes quiet while the page gets no frames (embedded in another and scrolled away), and comes back with them', async () => {
  await fresh(pg);
  await pg.keyboard.press('c');
  await pg.waitForTimeout(300);
  const playing = await carAudio(pg);
  assert(playing.running && playing.master > 0, 'not playing to begin with: ' + brief(playing));
  // the frames stop, as for a page in a frame scrolled out of view: the page stays shown
  await pg.evaluate(() => {
    window.__realFrame = window.requestAnimationFrame;
    window.__heldFrames = [];
    window.requestAnimationFrame = (cb) => window.__heldFrames.push(cb);
  });
  try {
    await pg.waitForTimeout(600);
    const stalled = await carAudio(pg);
    assert(stalled.running && stalled.master === 0, 'still sounding with no frames: ' + brief(stalled));
  } finally {
    await pg.evaluate(() => {
      window.requestAnimationFrame = window.__realFrame;
      for (const cb of window.__heldFrames.splice(0)) window.requestAnimationFrame(cb);
    });
  }
  await pg.waitForTimeout(300);
  const back = await carAudio(pg);
  assert(back.running && back.master > 0 && back.engine > 0.5, 'not back with the frames: ' + brief(back));
});

await check('the sound switches are kept on reload and stay out of the link', async () => {
  const sp = await open({ viewport: { width: 1360, height: 860 }, colorScheme: 'light' });
  const p = sp.page;
  try {
    for (const id of ['sound-beeps', 'sound-car']) await p.locator(`label[for="${id}"]`).click();
    await p.waitForTimeout(600);
    const o = await p.evaluate(() => window.__parking.opts);
    assert(o.sound && !o.beeps && !o.carSounds, 'the switches did not set the options: ' + JSON.stringify(o));
    await p.reload();
    await p.waitForFunction(() => window.__parking && window.__parking.world, null, { timeout: 15000 });
    await p.waitForTimeout(400);
    const r = await p.evaluate(() => ({
      opts: window.__parking.opts,
      beeps: window.__parking.audio.enabled,
      car: window.__parking.carAudio.enabled,
      boxes: ['sound-on', 'sound-beeps', 'sound-car'].map((id) => document.getElementById(id).checked),
      stored: localStorage.getItem('parking-turnaround:v1'),
      hash: location.hash,
    }));
    assert(r.opts.sound && !r.opts.beeps && !r.opts.carSounds && !r.beeps && !r.car, 'after the reload: ' + JSON.stringify({ ...r, stored: undefined }));
    assert(r.boxes[0] && !r.boxes[1] && !r.boxes[2], 'the switches show other values: ' + JSON.stringify(r.boxes));
    const saved = JSON.parse(r.stored).opts;
    assert(saved.beeps === false && saved.carSounds === false, 'not in the stored settings: ' + JSON.stringify(saved));
    assert(/^#g=/.test(r.hash) && !/beep|car|sound|engine/i.test(decodeURIComponent(r.hash)), 'the link carries more than the set-up: ' + r.hash);
  } finally {
    await sp.ctx.close();
  }
});

await check('Q and E glance over a shoulder in the driver’s view, and only while held', async () => {
  await fresh(pg);
  await pg.evaluate(() => window.__parking.setView('driver'));
  await pg.waitForTimeout(150);
  const glance = () => pg.evaluate(() => window.__parking.fpv.glance);
  await pg.keyboard.down('q');
  await pg.waitForTimeout(500);
  const left = await glance();
  await pg.keyboard.up('q');
  await pg.waitForTimeout(500);
  const ahead = await glance();
  await pg.keyboard.down('e');
  await pg.waitForTimeout(500);
  const right = await glance();
  await pg.keyboard.up('e');
  await pg.waitForTimeout(500);
  assert(left > 1.1 && right < -1.1 && Math.abs(ahead) < 0.01 && Math.abs(await glance()) < 0.01, `glances: Q ${left}, released ${ahead}, E ${right}`);
  assert((await state(pg)).dist === 0, 'a glance moved the car');
});

await check('the plan keeps the corner of the scene buttons clear, in every layout', async () => {
  const bad = [];
  const measure = (p) =>
    p.evaluate(() => {
      const c = document.getElementById('view');
      const cb = c.getBoundingClientRect();
      const tb = document.getElementById('scene-tools').getBoundingClientRect();
      const k = c.width / cb.width;
      const probe = document.createElement('canvas').getContext('2d');
      probe.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--ground').trim();
      probe.fillRect(0, 0, 1, 1);
      const ground = probe.getImageData(0, 0, 1, 1).data;
      // the buttons and a few pixels round them
      const x0 = Math.max(0, Math.floor((tb.left - cb.left - 4) * k));
      const y0 = Math.max(0, Math.floor((tb.top - cb.top - 4) * k));
      const x1 = Math.min(c.width, Math.ceil((tb.right - cb.left + 4) * k));
      const y1 = Math.min(c.height, Math.ceil((tb.bottom - cb.top + 4) * k));
      const d = c.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0).data;
      let drawn = 0;
      for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - ground[0]) + Math.abs(d[i + 1] - ground[1]) + Math.abs(d[i + 2] - ground[2]) > 6) drawn++;
      return { drawn, w: Math.round(cb.width), h: Math.round(cb.height) };
    });
  await fresh(pg);
  await pg.evaluate(() => window.__parking.setView('plan'));
  for (const orient of ['bottom', 'left']) {
    await pg.locator('#plan-view').selectOption(orient);
    await pg.waitForTimeout(200);
    const r = await measure(pg);
    if (r.drawn) bad.push(`1360x860, door ${orient}: ${r.drawn} px of the plan under the buttons`);
  }
  await pg.locator('#plan-view').selectOption('bottom');
  const ph = await open({ ...phoneOpts, colorScheme: 'light' });
  await fresh(ph.page);
  for (const [w, h] of [[390, 844], [360, 640], [844, 390], [640, 360], [1024, 768]]) {
    await ph.page.setViewportSize({ width: w, height: h });
    await ph.page.waitForTimeout(200);
    const r = await measure(ph.page);
    if (r.drawn) bad.push(`${w}x${h}: ${r.drawn} px of the plan under the buttons`);
  }
  await ph.ctx.close();
  assert(bad.length === 0, bad.join(' | '));
});

await check('the driver’s view settings, the sound and the view are kept on reload, and stay out of the link', async () => {
  await fresh(pg);
  await pg.evaluate(() => window.__parking.setView('plan'));
  await pg.locator('#fpv-seat').selectOption('right');
  for (const id of ['fpv-mirrors', 'fpv-map']) await pg.locator(`label[for="${id}"]`).click();
  await setField(pg, 'sound-volume', 35);
  await pg.locator('#btn-sound').click();
  await pg.keyboard.press('v');
  await pg.waitForTimeout(600);
  const before = await pg.evaluate(() => window.__parking.opts);
  assert(before.seat === 'right' && !before.mirrors && before.dip && !before.map && !before.sound && before.volume === 0.35 && before.view === 'driver', 'the controls did not set the options: ' + JSON.stringify(before));
  await pg.reload();
  await pg.waitForFunction(() => window.__parking && window.__parking.world, null, { timeout: 15000 });
  await pg.waitForTimeout(400);
  const r = await pg.evaluate(() => ({
    opts: window.__parking.opts,
    fpv: window.__parking.fpv.options,
    active: window.__parking.fpv.active,
    audio: window.__parking.audio,
    carAudio: window.__parking.carAudio,
    seat: document.getElementById('fpv-seat').value,
    mirrors: document.getElementById('fpv-mirrors').checked,
    dip: document.getElementById('fpv-dip').checked,
    map: document.getElementById('fpv-map').checked,
    sound: document.getElementById('sound-on').checked,
    pressed: document.getElementById('btn-sound').getAttribute('aria-pressed'),
    volume: document.getElementById('sound-volume').value,
    range: document.getElementById('sound-volume-range').value,
    hash: location.hash,
  }));
  const o = r.opts;
  assert(o.seat === 'right' && !o.mirrors && o.dip && !o.map && !o.sound && o.volume === 0.35 && o.view === 'driver', 'options after the reload: ' + JSON.stringify(o));
  assert(r.active && r.fpv.seat === 'right' && !r.fpv.mirrors && !r.fpv.map, 'the driver’s view did not take them: ' + JSON.stringify(r.fpv));
  assert(!r.audio.enabled && r.audio.volume === 0.35, 'the sound did not take them: ' + JSON.stringify(r.audio));
  assert(!r.carAudio.enabled && r.carAudio.volume === 0.35, 'the car sounds did not take them: ' + JSON.stringify(r.carAudio));
  assert(r.seat === 'right' && !r.mirrors && r.dip && !r.map && !r.sound && r.pressed === 'false' && r.volume === '35' && r.range === '35', 'the controls show other values: ' + JSON.stringify(r));
  assert(/^#g=/.test(r.hash) && !/right|driver|seat|sound|volume|mirror/i.test(decodeURIComponent(r.hash)), 'the link carries more than the set-up: ' + r.hash);
});
await fp.ctx.close();

await check('without WebGL the plan stays, and the view button and V say and do nothing more', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, colorScheme: 'light' });
  await ctx.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
      return /webgl/i.test(String(kind)) ? null : real.call(this, kind, ...rest);
    };
  });
  const p = await ctx.newPage();
  listen(p);
  try {
    await p.goto(url);
    await p.waitForFunction(() => window.__parking && window.__parking.world, null, { timeout: 15000 });
    await p.waitForTimeout(300);
    const r = await p.evaluate(() => ({ fpv: window.__parking.fpv, disabled: document.getElementById('btn-view').getAttribute('aria-disabled'), title: document.getElementById('btn-view').title, canvases: document.querySelectorAll('#fpv canvas').length }));
    assert(!r.fpv.supported && r.disabled === 'true' && /WebGL/.test(r.title) && r.canvases === 0, 'no sign of the missing WebGL: ' + JSON.stringify(r));
    // a press on it all the same (it is only marked disabled, so that it keeps its title for a pointer)
    await p.locator('#btn-view').click({ force: true });
    await p.keyboard.press('v');
    await p.waitForTimeout(200);
    const v = await viewState(p);
    assert(v.view === 'plan' && v.planShown && !v.fpvShown && v.name === 'Driver’s view', 'the view changed: ' + JSON.stringify(v));
    await hold(p, 'ArrowDown', 500);
    await waitStopped(p);
    const s = await p.evaluate(() => ({ dist: window.__parking.state.dist, rear: window.__parking.sensors.rear.dist, audio: window.__parking.audio }));
    assert(s.dist > 0.1 && s.rear < 1.5 && s.audio.supported, 'driving and the sensors stopped working: ' + JSON.stringify(s));
    await shot(p, 'desktop-light-no-webgl');
  } finally {
    await ctx.close();
  }
});

await check('phone: the driver’s view keeps the buttons, mirrors, inset, sensor display and sign apart, with no page scroll', async () => {
  const ph = await open({ ...phoneOpts, colorScheme: 'light' });
  const p = ph.page;
  const bad = [];
  let signs = 0;
  try {
    await fresh(p);
    await p.evaluate(() => window.__parking.setView('driver'));
    await p.evaluate(() => Object.assign(window.__parking.state, { done: true, result: 'success', moves: 5, dist: 18.5, t: 24 }));
    for (const [w, h] of [[390, 844], [360, 640], [412, 915], [844, 390], [667, 375], [640, 360], [812, 375], [720, 360]]) {
      await p.setViewportSize({ width: w, height: h });
      await p.waitForTimeout(300);
      const r = await p.evaluate(() => {
        const scene = document.getElementById('fpv').getBoundingClientRect();
        const info = window.__parking.fpv;
        const boxes = {};
        for (const k of ['rear', 'left', 'right', 'map', 'pdc']) {
          const b = info.rects[k];
          if (b) boxes[k] = { left: scene.left + b.x, top: scene.top + b.y, right: scene.left + b.x + b.w, bottom: scene.top + b.y + b.h };
        }
        for (const id of ['btn-view', 'btn-sound']) boxes[id] = document.getElementById(id).getBoundingClientRect();
        const sign = document.getElementById('result');
        const shown = !sign.hidden && getComputedStyle(sign).visibility !== 'hidden';
        if (shown) boxes.sign = sign.getBoundingClientRect();
        const names = Object.keys(boxes);
        const meet = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
        const clashes = [];
        for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) if (meet(boxes[names[i]], boxes[names[j]])) clashes.push(`${names[i]} over ${names[j]}`);
        const outside = names.filter((n) => boxes[n].left < scene.left - 0.5 || boxes[n].top < scene.top - 0.5 || boxes[n].right > scene.right + 0.5 || boxes[n].bottom > scene.bottom + 0.5);
        return {
          clashes,
          outside,
          shown,
          mirrors: !!(boxes.rear && boxes.left && boxes.right),
          frames: info.frames,
          size: [info.size.w, info.size.h],
          down: document.documentElement.scrollHeight - window.innerHeight,
          across: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      if (r.shown) signs++;
      if (r.clashes.length || r.outside.length || !r.mirrors || r.down > 0 || r.across > 0 || !r.frames) bad.push(`${w}x${h} ${JSON.stringify(r)}`);
      if ([390, 844, 640].includes(w)) await shot(p, `phone-light-driver-done-${w}x${h}`);
    }
  } finally {
    await ph.ctx.close();
  }
  assert(bad.length === 0, bad.join(' | '));
  assert(signs > 0, 'the success sign was shown at none of the sizes');
});

// ------------------------------------------------------------------ VR

// No headset is attached where these checks run: tests/fake-xr.js stands in
// for one (its header says how far that goes). Each check has a browser
// context of its own, with the stand-in added before the page's scripts and
// set up by a second init script, and ends by asking the stand-in what it
// saw the page do wrong: a draw onto the page's canvas or outside a frame, a
// clear that wipes an eye, a GL error. The window's own animation frames are
// held back during a session in some checks, as on a standalone headset, and
// left running in others, as with a headset on a computer.
const FAKE_XR = path.join(here, 'fake-xr.js');
// the stand-in may hold the window's animation frames, which waitForFunction polls on unless told otherwise
const POLL = { polling: 30, timeout: 20000 };
// an eye of the stand-in sees 52 degrees outwards and 44 inwards: how wide that is, and where straight ahead lies across the left and the right eye's picture
const XR_ACROSS = Math.tan(52 * S.DEG) + Math.tan(44 * S.DEG);
const XR_AHEAD = [Math.tan(52 * S.DEG) / XR_ACROSS, Math.tan(44 * S.DEG) / XR_ACROSS];
// small eyes, where a check does not look at the picture: the frames come as fast as a headset's
const SMALL = { eyeWidth: 224, eyeHeight: 232 };
const LEFT_VR = 'Left VR. The run is as you left it.';
const MAGENTA = 'r > 90 && b > 90 && r > 2 * g + 30 && b > 2 * g + 30';
// a browser with WebGL 1 only
const noWebGL2 = () => {
  const real = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
    return kind === 'webgl2' ? null : real.call(this, kind, ...rest);
  };
};

// setup: { config: for the stand-in, query: for the address, options: for the
// browser context, early: a script to run before the stand-in, init: one to run after it }
async function openVr(setup = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, colorScheme: 'light', ...setup.options });
  if (setup.early) await ctx.addInitScript(setup.early);
  await ctx.addInitScript({ path: FAKE_XR });
  await ctx.addInitScript((c) => window.__fakeXR.config(c), setup.config || {});
  if (setup.init) await ctx.addInitScript(setup.init);
  const p = await ctx.newPage();
  listen(p);
  await p.goto(url + (setup.query || ''));
  await p.waitForFunction(() => window.__parking && window.__parking.state && window.__parking.world, null, { timeout: 15000 });
  await p.waitForTimeout(300);
  return { ctx, page: p };
}
// What the stand-in headset saw the page do wrong, in words; '' for nothing.
const xrFaults = (p) =>
  p.evaluate(() => {
    const s = window.__fakeXR.stats;
    const counted = ['drawsCanvas', 'drawsOther', 'drawsOddViewport', 'drawsOutsideFrame', 'layerMeddled', 'clearsWipe'].filter((k) => s[k] !== 0).map((k) => `${k} ${s[k]}`);
    return [...counted, ...s.glErrors.map((e) => 'GL error ' + e), ...s.errors.map((e) => 'error in a frame: ' + e), ...s.stateWarnings].join(', ');
  });
// A check on a page of its own with the stand-in headset, which has the last word.
async function vrCheck(name, setup, fn) {
  await check(name, async () => {
    const { ctx, page: p } = await openVr(setup);
    try {
      await fn(p);
      const seen = await xrFaults(p);
      assert(seen === '', 'the stand-in headset saw: ' + seen);
    } finally {
      await ctx.close();
    }
  });
}
const vrInfo = (p) => p.evaluate(() => window.__parking.vr);
const vrButton = (p) =>
  p.evaluate(() => {
    const b = document.getElementById('btn-vr');
    return {
      shown: !b.hidden && b.getBoundingClientRect().width > 0,
      label: b.textContent.trim(),
      disabled: b.getAttribute('aria-disabled'),
      note: document.getElementById('vr-note').hidden ? '' : document.getElementById('vr-note').textContent.trim(),
      status: document.getElementById('status').textContent,
      state: window.__parking.vr.state,
    };
  });
// a press on the button: a click made by the page's own script counts as the user's
const pressVr = (p) => p.evaluate(() => document.getElementById('btn-vr').click());
async function enterVr(p) {
  await pressVr(p);
  await p.waitForFunction(() => window.__parking.vr.state === 'on', null, POLL);
}
async function leaveVr(p) {
  await pressVr(p);
  await p.waitForFunction(() => window.__parking.vr.state === 'off', null, POLL);
  await p.waitForTimeout(200);
}
// waits until the session has shown n more frames
const xrFrames = (p, n = 3) =>
  p.evaluate(async (count) => {
    const from = window.__parking.loop.xr;
    const t0 = performance.now();
    while (window.__parking.loop.xr < from + count && performance.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 10));
  }, n);
// Waits until the simulation has run s seconds more. On a busy machine a
// frame can come a second late, and the simulation counts a tenth of a
// second of it at most: a wait by the clock may see the car go no way at all.
const simWait = (p, s) =>
  p.evaluate(async (d) => {
    const from = window.__parking.loop.sim;
    const t0 = performance.now();
    while (window.__parking.loop.sim < from + d && performance.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 10));
  }, s);
const head = (p, o = {}) => p.evaluate((q) => window.__fakeXR.setHead({ position: [0, 0, 0], yaw: 0, pitch: 0, roll: 0, ...q }), o);
const hand = (p, side, o) => p.evaluate(([s, q]) => window.__fakeXR.setController(s, q), [side, o]);
// a button pressed and let go, each for long enough to be seen in a frame
async function press(p, side, name) {
  await hand(p, side, { buttons: { [name]: 1 } });
  await xrFrames(p, 2);
  await hand(p, side, { buttons: { [name]: 0 } });
  await xrFrames(p, 2);
}
// Until a held A or B has acted: each one that does is felt in the right hand.
// Called while it is held, well before the 0.6 s it takes.
async function held(p) {
  const felt = () => window.__fakeXR.stats.pulses.filter((q) => q.hand === 'right' && q.value === 0.5 && q.ms === 40).length;
  const n = await p.evaluate(felt);
  await p.waitForFunction(new Function('n', `return (${felt})() > n;`), n, POLL);
}
// Takes the seat with the head where it is: a trigger let go, pulled, and let go again.
async function takeSeat(p) {
  await p.waitForFunction(() => window.__parking.vr.controllers === 2 && window.__parking.vr.anchor.state !== 'none', null, POLL);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await xrFrames(p, 2);
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await p.waitForFunction(() => window.__parking.vr.card === '', null, POLL);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await xrFrames(p, 2);
}
// The seat taken with the head at the origin of the headset's space, looking
// along -z: from then on a point of the car is at carToXr(point, eye) there.
async function sitDown(p) {
  await enterVr(p);
  await head(p);
  await takeSeat(p);
}
const carToXr = (q, e) => [-(q[1] - e.y), q[2] - e.z, -(q[0] - e.x)];
// What `test` picks out of each eye of the headset's last picture: within
// the given boxes (one set per eye; shares of the eye, x from its left and y
// from its bottom, as __parking.vr.mirrors gives each glass; a later box
// wins over an earlier one) and in the rest of the eye. n: how many pixels;
// x: where across its box (or the eye) they lie on average, 0 left to 1 right.
const readEyes = (p, boxes, test) =>
  p.evaluate(
    async ([sets, t]) => {
      const cap = window.__fakeXR.capture();
      const pick = new Function('r', 'g', 'b', 'return ' + t);
      const out = [];
      for (const [i, eye] of ['left', 'right'].entries()) {
        if (!cap[eye]) break;
        const img = new Image();
        await new Promise((ok, no) => {
          img.onload = ok;
          img.onerror = no;
          img.src = cap[eye];
        });
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        const b = (sets && sets[i]) || {};
        const names = Object.keys(b).filter((k) => b[k]);
        const o = { rest: { n: 0, sx: 0 } };
        for (const k of names) o[k] = { n: 0, sx: 0 };
        for (let y = 0; y < c.height; y++) {
          const v = 1 - (y + 0.5) / c.height;
          for (let x = 0; x < c.width; x++) {
            const at = (y * c.width + x) * 4;
            if (!pick(d[at], d[at + 1], d[at + 2])) continue;
            const u = (x + 0.5) / c.width;
            let home = 'rest';
            for (const k of names) if (u >= b[k].x && u < b[k].x + b[k].w && v >= b[k].y && v < b[k].y + b[k].h) home = k;
            o[home].n++;
            o[home].sx += home === 'rest' ? u : (u - b[home].x) / b[home].w;
          }
        }
        for (const k of Object.keys(o)) {
          o[k].x = o[k].n ? o[k].sx / o[k].n : null;
          delete o[k].sx;
        }
        out.push(o);
      }
      return out;
    },
    [boxes, test]
  );
// The car in a garage wide enough to see far along it, nose to +x (its left
// is +y), with one box painted pure green; the headset's plan screen off, as
// it would show the box too, and the hands down by the seat. A box ahead is
// far enough off not to stand beside a door mirror's glass from the seat.
async function boxScene(p, box) {
  await p.evaluate(() => {
    const s = document.documentElement.style;
    s.setProperty('--obstacle', '#00ff00');
    s.setProperty('--obstacle-edge', '#00ff00');
    document.documentElement.setAttribute('data-theme', 'light'); // the page reads its colours again
  });
  if (await p.evaluate(() => window.__parking.opts.map)) await p.locator('label[for="fpv-map"]').click();
  await putBox(p, box);
  for (const [side, x] of [['left', -0.3], ['right', 0.3]]) await hand(p, side, { position: [x, -0.6, 0.05] });
}
const WIDE = { width: 20, depth: 8, doorWidth: 2.6, doorOffset: 0 };
async function putBox(p, box) {
  await p.evaluate((o) => window.__parking.setConfig({ garage: { ...o.g, obstacles: [o.box] } }), { g: WIDE, box });
  await p.evaluate(() => Object.assign(window.__parking.state, { x: -1, y: 4, th: 0, v: 0, steer: 0 }));
}
// 6.5 m ahead of the rear axle and 1.7 m to the left; 5 m behind it and 1.6 m to a side
const BOX_AHEAD = { kind: 'box', x: 5.5, y: 5.7, w: 0.8, h: 0.8, rot: 0 };
const boxBehind = (side) => ({ kind: 'box', x: -6, y: 4 + (side === 'left' ? 1.6 : -1.6), w: 0.8, h: 0.8, rot: 0 });
// the dip to the fog colour is over and each screen has been painted
const settled = (p) => p.waitForTimeout(700);
// where the head turns to look into each mirror from the left seat
const LOOKS = { rear: { yaw: -0.45, pitch: 0.2 }, left: { yaw: 0.85, pitch: -0.15 }, right: { yaw: -0.95, pitch: -0.12 } };

await vrCheck('Enter VR shows where a headset can be used: first of the scene’s buttons, 48 px high, in the primary colours, and the status line says what it is for', { init: () => {
  // count how often the page asks for navigator.xr
  window.__xrReads = 0;
  const d = Object.getOwnPropertyDescriptor(Navigator.prototype, 'xr');
  Object.defineProperty(Navigator.prototype, 'xr', { configurable: true, get() { window.__xrReads++; return d.get.call(this); } });
} }, async (p) => {
  const r = await p.evaluate(() => {
    const b = document.getElementById('btn-vr');
    const box = b.getBoundingClientRect();
    const cs = getComputedStyle(b);
    const solve = getComputedStyle(document.getElementById('btn-solve'));
    return {
      h: box.height,
      first: document.getElementById('scene-tools').firstElementChild === b,
      colours: [cs.backgroundColor, cs.color],
      primary: [solve.backgroundColor, solve.color],
      grab: !document.getElementById('vr-grab-switch').hidden,
      hook: window.__parking.vr.shown,
      reads: window.__xrReads,
    };
  });
  const b = await vrButton(p);
  assert(b.shown && b.label === 'Enter VR' && b.disabled === null && b.state === 'off' && b.note === '' && r.hook, 'the button: ' + JSON.stringify(b));
  assert(r.first && r.h >= 48, `first of the buttons: ${r.first}, ${r.h} px high`);
  assert(r.colours.join() === r.primary.join(), `its colours ${r.colours} are not the primary button’s ${r.primary}`);
  assert(/ Enter VR puts you in the driver’s seat\.$/.test(b.status), 'the status line: ' + b.status);
  assert(r.grab, 'the option to grab the wheel is not shown');
  assert(r.reads >= 1, 'the count of reads of navigator.xr does not work');
  // and in every layout of the page the buttons stay inside the scene, clear of each other
  for (const [w, h] of [[1360, 860], [1366, 650], [390, 844], [844, 390]]) {
    await p.setViewportSize({ width: w, height: h });
    await p.waitForTimeout(300);
    const l = await p.evaluate(() => {
      const scene = document.getElementById('scene').getBoundingClientRect();
      const boxes = ['btn-vr', 'btn-view', 'btn-sound'].map((id) => document.getElementById(id).getBoundingClientRect());
      const meet = (a, c) => a.left < c.right - 0.5 && c.left < a.right - 0.5 && a.top < c.bottom - 0.5 && c.top < a.bottom - 0.5;
      const label = document.getElementById('btn-vr-label').getBoundingClientRect();
      return {
        inside: boxes.every((q) => q.left >= scene.left && q.right <= scene.right && q.top >= scene.top && q.bottom <= scene.bottom),
        apart: !meet(boxes[0], boxes[1]) && !meet(boxes[0], boxes[2]) && !meet(boxes[1], boxes[2]),
        h: boxes[0].height,
        fits: label.left >= boxes[0].left - 0.5 && label.right <= boxes[0].right + 0.5,
        across: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert(l.inside && l.apart && l.h >= 48 && l.fits && l.across <= 0, `at ${w}x${h}: ` + JSON.stringify(l));
  }
});

await vrCheck('Enter VR stays away without a headset and without WebGL; a policy answer at the top of a tab does not hide it', { config: { supported: false } }, async (p) => {
  const shownIn = async (setup) => {
    const o = await openVr(setup);
    try {
      const b = await vrButton(o.page);
      const more = await o.page.evaluate(() => ({ reads: window.__xrReads, grab: !document.getElementById('vr-grab-switch').hidden, hook: window.__parking.vr.shown }));
      return { ...b, ...more };
    } finally {
      await o.ctx.close();
    }
  };
  const before = errors.length;
  const none = await vrButton(p);
  assert(!none.shown && !/VR/.test(none.status), 'with no headset: ' + JSON.stringify(none));
  const refused = await shownIn({ config: { supportError: true } });
  assert(!refused.shown && !refused.hook && !refused.grab, 'when the question about support is refused: ' + JSON.stringify(refused));
  const flat = await shownIn({
    early: () => {
      const real = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
        return /webgl/i.test(String(kind)) ? null : real.call(this, kind, ...rest);
      };
    },
  });
  assert(!flat.shown && !/VR/.test(flat.status), 'without WebGL: ' + JSON.stringify(flat));
  const barred = await shownIn({
    init: () => {
      window.__xrReads = 0;
      const d = Object.getOwnPropertyDescriptor(Navigator.prototype, 'xr');
      Object.defineProperty(Navigator.prototype, 'xr', { configurable: true, get() { window.__xrReads++; return d.get.call(this); } });
      Object.defineProperty(Document.prototype, 'featurePolicy', { configurable: true, get: () => ({ allowsFeature: (f) => f !== 'xr-spatial-tracking' }) });
    },
  });
  // at the top of a tab a page may always use a headset: a browser whose policy
  // answer says otherwise (as some headsets' browsers may) does not hide the button
  assert(barred.shown && barred.reads > 0 && barred.hook, 'at the top of a tab, with the policy saying no: ' + JSON.stringify(barred));
  assert(errors.length === before, 'console errors: ' + errors.slice(before).join(' | '));
});

await check('in a frame of another site that was not given xr-spatial-tracking (as claude.ai shows the page), Enter VR stays away, navigator.xr is not touched and nothing is logged; given it, the button comes', async () => {
  const before = errors.length;
  const cleanups = [];
  for (const allow of ['', 'xr-spatial-tracking']) {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    try {
      await ctx.addInitScript({ path: FAKE_XR });
      await ctx.addInitScript(() => {
        window.__xrReads = 0;
        const d = Object.getOwnPropertyDescriptor(Navigator.prototype, 'xr');
        Object.defineProperty(Navigator.prototype, 'xr', { configurable: true, get() { window.__xrReads++; return d.get.call(this); } });
      });
      // the parent page comes from another origin than the simulator: a second
      // server on this machine, reached as localhost against 127.0.0.1 (a page
      // the browser counts as public may not frame a local one at all)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-parent-'));
      fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><iframe src="${url}?vrdebug" ${allow ? `allow="${allow}"` : ''} style="width:1300px;height:820px;border:0"></iframe>`);
      const other = await startServer(dir);
      cleanups.push(async () => {
        await other.close();
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const parent = other.url.replace('127.0.0.1', 'localhost') + '/';
      assert(new URL(parent).origin !== new URL(url).origin, 'the parent is not of another origin: ' + parent);
      const p = await ctx.newPage();
      listen(p);
      await p.goto(parent);
      let frame = null;
      for (let i = 0; i < 100 && !frame; i++) {
        frame = p.frames().find((f) => f.url().startsWith(new URL(url).href));
        if (!frame) await p.waitForTimeout(50);
      }
      assert(frame, 'the simulator did not load in the frame');
      await frame.waitForFunction(() => window.__parking && window.__parking.world, null, { timeout: 15000 });
      await frame.waitForFunction(() => window.__parking.vr.support.step !== 'asking', null, { timeout: 5000 }).catch(() => {});
      await p.waitForTimeout(300);
      const seen = await frame.evaluate(() => ({
        shown: !document.getElementById('btn-vr').hidden,
        reads: window.__xrReads,
        step: window.__parking.vr.support.step,
        line: document.getElementById('vr-check').hidden ? '' : document.getElementById('vr-check').textContent,
      }));
      if (allow) assert(seen.shown && seen.step === 'ok', 'given xr-spatial-tracking: ' + JSON.stringify(seen));
      else assert(!seen.shown && seen.reads === 0 && seen.step === 'frame' && /in a frame/.test(seen.line), 'not given xr-spatial-tracking: ' + JSON.stringify(seen));
    } finally {
      await ctx.close();
      while (cleanups.length) await cleanups.pop()();
    }
  }
  assert(errors.length === before, 'console errors: ' + errors.slice(before).join(' | '));
});

await vrCheck('with ?vrdebug a line on the page says why Enter VR is there or not; without it, no line', { config: { supported: false }, query: '?vrdebug' }, async (p) => {
  const line = (page = p) => page.evaluate(() => { const n = document.getElementById('vr-check'); return n.hidden ? null : { text: n.textContent, step: n.dataset.step }; });
  await p.waitForFunction(() => !document.getElementById('vr-check').hidden, null, { timeout: 5000 }).catch(() => {});
  const no = await line();
  assert(no && no.step === 'headset' && /^VR check: no Enter VR button, because the browser says it cannot show an immersive VR session/.test(no.text), 'with no headset: ' + JSON.stringify(no));
  const o = await openVr({ query: '?vrdebug', config: SMALL });
  try {
    await o.page.waitForFunction(() => !document.getElementById('btn-vr').hidden, null, { timeout: 5000 });
    const yes = await line(o.page);
    assert(yes && yes.step === 'ok' && /^VR check: ready, .*\. Answers: load yes at [\d.]+ s\.$/.test(yes.text), 'with a headset: ' + JSON.stringify(yes));
    // in the session the line goes, and comes back after
    await enterVr(o.page);
    assert(await o.page.evaluate(() => document.getElementById('vr-check').hidden), 'the line shows during the session');
    await leaveVr(o.page);
    assert(!(await o.page.evaluate(() => document.getElementById('vr-check').hidden)), 'the line did not come back after the session');
  } finally {
    await o.ctx.close();
  }
  const plain = await openVr({ config: SMALL });
  try {
    await plain.page.waitForFunction(() => !document.getElementById('btn-vr').hidden, null, { timeout: 5000 });
    assert(await plain.page.evaluate(() => document.getElementById('vr-check').hidden), 'the line shows without ?vrdebug');
  } finally {
    await plain.ctx.close();
  }
});

await vrCheck('a headset that said no while the page loaded is asked once more at the first press on the page, and the button comes', { config: { supported: false } }, async (p) => {
  await p.waitForTimeout(200);
  assert(!(await vrButton(p)).shown, 'Enter VR shows before the headset is ready');
  // the headset is ready now, and says nothing of it (no devicechange)
  await p.evaluate(() => window.__fakeXR.config({ supported: true }));
  const box = await p.evaluate(() => { const r = document.getElementById('view').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await p.mouse.click(box.x, box.y);
  await p.waitForFunction(() => !document.getElementById('btn-vr').hidden, null, { timeout: 3000 }).catch(() => {});
  assert((await vrButton(p)).shown, 'no Enter VR after the first press: ' + JSON.stringify(await vrButton(p)));
  assert((await vrInfo(p)).support.step === 'ok', 'support: ' + JSON.stringify((await vrInfo(p)).support));
});

// the check page's report, its summary, and whether its buttons may be pressed
const checkPage = (p) =>
  p.evaluate(() => ({
    ok: document.getElementById('summary').dataset.ok,
    text: document.getElementById('summary').textContent,
    report: document.getElementById('report').value,
    can: !document.getElementById('try').disabled,
    again: !document.getElementById('again').disabled,
  }));
const reportHas = (p, re) => p.waitForFunction((src) => new RegExp(src).test(document.getElementById('report').value), re.source, POLL);

await vrCheck('the check page (vr-check.html) goes through each step, asks the headset twice, starts the simulator in a frame, says the button should show, and opens and ends a bare session cleanly', { config: SMALL }, async (p) => {
  await p.goto(url + 'vr-check.html');
  await p.waitForFunction(() => document.getElementById('summary').dataset.ok, null, POLL);
  const first = await checkPage(p);
  assert(first.ok === 'true' && /should show Enter VR/.test(first.text) && first.can && first.again, 'with a headset: ' + JSON.stringify(first));
  assert(!/\[FAIL\]/.test(first.report) && /all 16 modules load/.test(first.report) && /answered true in \d+ ms \(asked at [\d.]+ s, as the page loaded\)/.test(first.report), 'the report: ' + first.report);
  assert(await p.evaluate(() => document.querySelector('a.link').getAttribute('href') === './?vrdebug'), 'the link to the simulator does not turn its VR check line on');
  await p.click('#try');
  await reportHas(p, /\] +VR session: /);
  const after = (await checkPage(p)).report;
  assert(/\[ok\] +VR session: opened and drew \d+ frames .* in 2 view\(s\), framebuffer \d+ × \d+, stencil bits 8; ended because 5 seconds passed; controllers: left controller/.test(after), 'the session: ' + after.split('\n').filter((l) => /\] +VR session: /.test(l)).join(' | '));
  assert(!(await p.evaluate(() => document.getElementById('try').disabled)), 'the button stays disabled after the session');
  // asked again by itself, and by the button; the simulator in the frame shows its button
  await reportHas(p, /Immersive VR, asked again: .*after the first answer/);
  await reportHas(p, /Simulator in a frame/);
  await p.click('#again');
  await reportHas(p, /asked again: .*the button was pressed/);
  const end = await checkPage(p);
  assert(/\[ok\] +Immersive VR, asked again: isSessionSupported\('immersive-vr'\) answered true .*3\.0 s after the first answer/.test(end.report), 'asked again: ' + end.report);
  assert(/\[ok\] +Simulator in a frame: started, and shows Enter VR \(ok, .*\); its answers: load yes at [\d.]+ s/.test(end.report), 'the simulator in the frame: ' + end.report);
  assert(end.ok === 'true' && /should show Enter VR/.test(end.text) && !/\[FAIL\]/.test(end.report), 'at the end: ' + JSON.stringify(end));
  // no headset: the page says why, the simulator in the frame agrees, and nothing is logged
  const o = await openVr({ config: { supported: false } });
  try {
    await o.page.goto(url + 'vr-check.html');
    await o.page.waitForFunction(() => document.getElementById('summary').dataset.ok, null, POLL);
    const none = await checkPage(o.page);
    assert(none.ok === 'false' && /cannot show an immersive VR session/.test(none.text) && none.can, 'with no headset: ' + JSON.stringify(none));
    await reportHas(o.page, /Simulator in a frame/);
    const sim = await checkPage(o.page);
    assert(/\[FAIL\] Simulator in a frame: started, with no Enter VR \(headset, the browser says it cannot show an immersive VR session/.test(sim.report) && /cannot show an immersive VR session/.test(sim.text), 'the simulator in the frame, with no headset: ' + sim.report);
  } finally {
    await o.ctx.close();
  }
});

await vrCheck('the check page says when the headset said no at first and yes when asked again', { config: { ...SMALL, supported: false } }, async (p) => {
  await p.goto(url + 'vr-check.html');
  await p.waitForFunction(() => document.getElementById('summary').dataset.ok, null, POLL);
  assert((await checkPage(p)).ok === 'false', 'with no headset yet: ' + JSON.stringify(await checkPage(p)));
  await p.evaluate(() => window.__fakeXR.config({ supported: true }));
  await reportHas(p, /Immersive VR, asked again/);
  const later = await checkPage(p);
  assert(later.ok === 'true' && /did not say yes at first \(no\), and said yes when asked again/.test(later.text), 'yes when asked again: ' + JSON.stringify(later));
});

await check('a headset that never answers whether it can show VR: the simulator says so after 5 s, and so does the check page, whose session tries still end and report when no frame comes', async () => {
  const before = errors.length;
  const silent = () => {
    navigator.xr.isSessionSupported = () => new Promise(() => {});
  };
  const o = await openVr({ query: '?vrdebug', config: { ...SMALL, manual: true }, init: silent });
  try {
    const p = o.page;
    assert((await vrInfo(p)).support.step === 'asking', 'support at first: ' + JSON.stringify((await vrInfo(p)).support));
    await p.waitForFunction(() => window.__parking.vr.support.step === 'silent', null, { polling: 100, timeout: 9000 });
    const line = await p.evaluate(() => document.getElementById('vr-check').textContent);
    assert(/^VR check: no Enter VR button, because the headset has not answered after 5 s/.test(line) && !(await vrButton(p)).shown, 'the simulator: ' + line);
    // the check page: the same, and a session can still be tried; the stand-in draws no frame here
    await p.goto(url + 'vr-check.html');
    await p.waitForFunction(() => document.getElementById('summary').dataset.ok, null, POLL);
    const page = await checkPage(p);
    assert(page.ok === 'false' && /has not answered whether it can show VR/.test(page.text) && /\[FAIL\] Immersive VR: isSessionSupported\('immersive-vr'\) has not answered after 5\.0 s/.test(page.report) && page.can, 'the check page: ' + JSON.stringify(page));
    await p.click('#try');
    await reportHas(p, /\] +VR session: /);
    const tried = await checkPage(p);
    assert(/\[FAIL\] VR session: opened, but no frame came before it ended \(no frame came in 5 seconds\)/.test(tried.report) && tried.can, 'a session with no frames: ' + tried.report.split('\n').filter((l) => /\] +VR session: /.test(l)).join(' | '));
  } finally {
    await o.ctx.close();
  }
  assert(errors.length === before, 'console errors: ' + errors.slice(before).join(' | '));
});

await check('without ?vrdebug, a headset’s browser showing the page in a frame it may not use is told to open it in a tab of its own, with a link; a desktop browser sees no line', async () => {
  const cleanups = [];
  try {
    for (const ua of ['Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/41.0.0 Chrome/138.0.0.0 VR Safari/537.36', '']) {
      const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, ...(ua ? { userAgent: ua } : {}) });
      cleanups.push(() => ctx.close());
      await ctx.addInitScript({ path: FAKE_XR });
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-parent-'));
      fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><iframe src="${url}" style="width:1300px;height:820px;border:0"></iframe>`);
      const other = await startServer(dir);
      cleanups.push(async () => {
        await other.close();
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const p = await ctx.newPage();
      listen(p);
      await p.goto(other.url.replace('127.0.0.1', 'localhost') + '/');
      let frame = null;
      for (let i = 0; i < 100 && !frame; i++) {
        frame = p.frames().find((f) => f.url().startsWith(new URL(url).href));
        if (!frame) await p.waitForTimeout(50);
      }
      assert(frame, 'the simulator did not load in the frame');
      await frame.waitForFunction(() => window.__parking && window.__parking.world && window.__parking.vr.support.step === 'frame', null, { timeout: 15000 });
      const seen = await frame.evaluate(() => {
        const n = document.getElementById('vr-check');
        const a = n.querySelector('a');
        return { hidden: n.hidden, text: n.textContent, href: a ? a.href : '', target: a ? a.target : '', box: n.getBoundingClientRect().height };
      });
      if (ua) assert(!seen.hidden && seen.box > 0 && /^To drive in VR, open the simulator in a tab of its own: sirdarckcat\.github\.io\/parking\/$/.test(seen.text) && seen.href === 'https://sirdarckcat.github.io/parking/' && seen.target === '_blank', 'a headset’s browser: ' + JSON.stringify(seen));
      else assert(seen.hidden, 'a desktop browser: ' + JSON.stringify(seen));
    }
  } finally {
    while (cleanups.length) await cleanups.pop()();
  }
});

await vrCheck('Enter VR comes when a headset is switched on after the page loaded, and goes when it is taken away, though not while a session runs', { config: { ...SMALL, supported: false } }, async (p) => {
  // the stand-in never says by itself that its headsets changed: the test does, as a browser would
  const change = (ok) =>
    p.evaluate((q) => {
      window.__fakeXR.config({ supported: q });
      navigator.xr.dispatchEvent(new Event('devicechange'));
    }, ok);
  const grabSwitch = () => p.evaluate(() => !document.getElementById('vr-grab-switch').hidden);
  const shown = async () => (await vrButton(p)).shown && (await grabSwitch());
  await p.waitForTimeout(200);
  assert(!(await vrButton(p)).shown, 'Enter VR shows with no headset');
  await change(true);
  await p.waitForFunction(() => !document.getElementById('btn-vr').hidden, null, { timeout: 3000 }).catch(() => {});
  assert(await shown(), 'a headset switched on: no Enter VR, or no switch for the wheel: ' + JSON.stringify(await vrButton(p)));
  await p.waitForFunction(() => / Enter VR puts you in the driver’s seat\.$/.test(document.getElementById('status').textContent), null, { ...POLL, timeout: 3000 }).catch(() => {});
  assert(/ Enter VR puts you in the driver’s seat\.$/.test(await statusText(p)), 'the status line does not say what the button is for: ' + (await statusText(p)));
  await enterVr(p);
  // taken away while the session runs: the button stays (it is the way out) until the session has ended
  await change(false);
  await xrFrames(p, 3);
  assert((await vrButton(p)).shown && (await vrInfo(p)).state === 'on', 'the button went while the session ran');
  await leaveVr(p);
  assert(!(await vrButton(p)).shown && !(await grabSwitch()), 'the headset gone and the session over: Enter VR, or the switch for the wheel, still shows');
  await change(true);
  await p.waitForFunction(() => !document.getElementById('btn-vr').hidden, null, { timeout: 3000 }).catch(() => {});
  assert((await vrButton(p)).shown, 'switched on again: no Enter VR');
});

await vrCheck('a press on Enter VR starts a session once, the headset’s frames take over from the window’s, and Exit VR gives the page back; then again', { config: { ...SMALL, holdWindowLoop: false } }, async (p) => {
  await fresh(p);
  const loop = () => p.evaluate(() => window.__parking.loop);
  // two presses in a row: the second finds it starting
  await p.evaluate(() => {
    const b = document.getElementById('btn-vr');
    b.click();
    b.click();
  });
  const mid = await vrButton(p);
  assert(mid.state === 'entering' && mid.label === 'Starting VR…' && mid.disabled === 'true', 'right after the press: ' + JSON.stringify(mid));
  await p.waitForFunction(() => window.__parking.vr.state === 'on', null, POLL);
  await xrFrames(p, 5);
  const on = await vrButton(p);
  assert(on.label === 'Exit VR' && on.disabled === null && /^In VR\. To leave: bring up the card with Y and press B, or use the headset’s menu button\.$/.test(on.note), 'while on: ' + JSON.stringify(on));
  const made = await p.evaluate(() => ({ ...window.__fakeXR.state(), started: window.__fakeXR.stats.sessionsStarted, compatible: window.__fakeXR.stats.makeXRCompatible }));
  assert(made.started === 1 && made.compatible === 1 && made.hasLayer && made.stencil && made.depthNear === 0.05 && made.depthFar === 400 && made.features.join() === 'viewer,local', 'the session and its layer: ' + JSON.stringify(made));
  const v = await vrInfo(p);
  assert(v.stencil === 8 && v.drawn >= 4 && v.card === 'seat' && v.xr.on && v.mirrors.length === 2, 'the first frames: ' + JSON.stringify({ stencil: v.stencil, drawn: v.drawn, card: v.card, views: v.mirrors.length }));
  // one loop at a time: the window's stands still although its frames keep coming
  const a = await loop();
  await p.waitForTimeout(400);
  const b = await loop();
  assert(b.window === a.window && b.xr > a.xr + 3, `while on, the window’s loop ran ${b.window - a.window} time(s) and the session’s ${b.xr - a.xr}`);
  await leaveVr(p);
  const off = await vrButton(p);
  assert(off.state === 'off' && off.label === 'Enter VR' && off.disabled === null && off.note === '' && off.status === LEFT_VR, 'after leaving: ' + JSON.stringify(off));
  const c = await loop();
  await p.waitForTimeout(400);
  const d = await loop();
  assert(d.window > c.window + 3 && d.xr === c.xr, `after leaving, the window’s loop ran ${d.window - c.window} time(s) and the session’s ${d.xr - c.xr}`);
  assert(typeof d.slowest === 'number' && d.slowest > 0 && d.slowest < 1000, `the slowest frame of the last second: ${d.slowest}`);
  await hold(p, 'ArrowUp', 400);
  assert((await waitStopped(p)).dist > 0.05, 'the keys do not drive after leaving');
  // and once more in the same page
  await enterVr(p);
  await xrFrames(p, 5);
  const again = await vrInfo(p);
  assert(again.drawn >= 4 && again.card === 'seat' && again.anchor.state === 'provisional', 'the second session: ' + JSON.stringify({ drawn: again.drawn, card: again.card, anchor: again.anchor.state }));
  // the car's display shows the status line: the note about the first session is not left standing there
  const second = (await vrButton(p)).status;
  assert(!/^(Left VR|VR )/.test(second), 'in the second session the status line says: ' + second);
  await leaveVr(p);
  const ends = await p.evaluate(() => ({ started: window.__fakeXR.stats.sessionsStarted, ended: window.__fakeXR.stats.sessionsEnded, state: window.__parking.vr.state }));
  assert(ends.started === 2 && ends.ended === 2 && ends.state === 'off', 'after the second: ' + JSON.stringify(ends));
  // a restart on the page that can be undone, then a session: its note names the page's Undo there, and A in the headset
  await p.evaluate(() => window.__parking.reset());
  await p.waitForFunction(() => document.getElementById('status').textContent === 'Back at the start. Undo brings the last run back.', null, { ...POLL, timeout: 3000 }).catch(() => {});
  assert((await statusText(p)) === 'Back at the start. Undo brings the last run back.', 'after a restart on the page: ' + (await statusText(p)));
  await enterVr(p);
  await p.waitForFunction(() => / Hold A to bring the last run back\.$/.test(document.getElementById('status').textContent), null, { ...POLL, timeout: 3000 }).catch(() => {});
  assert((await statusText(p)) === 'Back at the start. Hold A to bring the last run back.', 'in the session after a restart on the page: ' + (await statusText(p)));
  await leaveVr(p);
});

for (const gl of [2, 1]) {
  // the window's frames held in one, running in the other
  const setup = { config: { holdWindowLoop: gl === 2 }, early: gl === 1 ? noWebGL2 : null };

  await vrCheck(`VR, WebGL ${gl}: each eye has its own picture of what is ahead, and it moves with the head as it should`, setup, async (p) => {
    await boxScene(p, BOX_AHEAD);
    assert((await p.evaluate(() => window.__parking.fpv.webgl)) === gl, 'not the WebGL version this check is for');
    await sitDown(p);
    await settled(p);
    const v = await vrInfo(p);
    assert(v.stencil === 8 && v.portals && !v.screens.find((s) => s.key === 'map').on, 'the session: ' + JSON.stringify({ stencil: v.stencil, portals: v.portals }));
    const a = await readEyes(p, null, GREEN);
    assert(a.length === 2 && a[0].rest.n > 100 && a[1].rest.n > 100, 'the box ahead is not in both eyes: ' + JSON.stringify(a));
    assert(a[0].rest.x < XR_AHEAD[0] - 0.05 && a[1].rest.x < XR_AHEAD[1] - 0.05, `a box ahead on the left is not left of straight ahead: ${a[0].rest.x.toFixed(3)} and ${a[1].rest.x.toFixed(3)} across`);
    assert(a[0].rest.x > a[1].rest.x + 0.05, `it is not further right in the left eye’s picture: ${a[0].rest.x.toFixed(3)} against ${a[1].rest.x.toFixed(3)}`);
    // the head 10 cm to the right: the box moves left, a little
    await head(p, { position: [0.1, 0, 0] });
    await xrFrames(p, 3);
    const b = await readEyes(p, null, GREEN);
    for (const i of [0, 1]) {
      const d = b[i].rest.x - a[i].rest.x;
      assert(d < -0.002 && d > -0.04, `eye ${i}: the head 10 cm to the right moved the box by ${d.toFixed(4)} of the width`);
    }
    // the head 20 degrees to the left: the box moves right by what 20 degrees are in that picture
    await head(p, { yaw: 20 * S.DEG });
    await xrFrames(p, 3);
    const c = await readEyes(p, null, GREEN);
    for (const i of [0, 1]) {
      const was = Math.atan((XR_AHEAD[i] - a[i].rest.x) * XR_ACROSS);
      const want = XR_AHEAD[i] - Math.tan(was - 20 * S.DEG) / XR_ACROSS - a[i].rest.x;
      const d = c[i].rest.x - a[i].rest.x;
      assert(Math.abs(d - want) < 0.2 * want, `eye ${i}: the head 20 degrees to the left moved the box by ${d.toFixed(4)} of the width, not ${want.toFixed(4)}`);
    }
  });

  await vrCheck(`VR, WebGL ${gl}: the three mirrors show what is behind the car, the right way round, and nothing of what is ahead`, setup, async (p) => {
    await boxScene(p, boxBehind('left'));
    await sitDown(p);
    // every look into a mirror: the green in each glass, in the eye that has most of it, and outside the glasses
    const lookAll = async () => {
      const seen = { rear: { n: 0, x: null, looked: false }, left: { n: 0, x: null, looked: false }, right: { n: 0, x: null, looked: false }, rest: 0 };
      await settled(p);
      for (const key of Object.keys(LOOKS)) {
        await head(p, LOOKS[key]);
        await xrFrames(p, 3);
        const rects = (await vrInfo(p)).mirrors;
        const eyes = await readEyes(p, rects, GREEN);
        eyes.forEach((o, i) => {
          seen.rest += o.rest.n;
          for (const k of ['rear', 'left', 'right']) {
            if (!rects[i][k]) continue;
            if (k === key && rects[i][k].w > 0.03) seen[k].looked = true;
            if (o[k].n > seen[k].n) Object.assign(seen[k], { n: o[k].n, x: o[k].x });
          }
        });
      }
      return seen;
    };
    const bad = [];
    for (const side of ['left', 'right']) {
      await putBox(p, boxBehind(side));
      const o = await lookAll();
      const other = side === 'left' ? 'right' : 'left';
      for (const k of ['rear', 'left', 'right']) if (!o[k].looked) bad.push(`the ${k} glass was not in view when looked at`);
      if (!(o.rear.n > 20)) bad.push(`behind ${side}: ${o.rear.n} px in the interior mirror`);
      else if (side === 'left' ? !(o.rear.x < 0.45) : !(o.rear.x > 0.55)) bad.push(`behind ${side}: in the interior mirror at ${o.rear.x.toFixed(2)} across`);
      if (!(o[side].n > 20)) bad.push(`behind ${side}: ${o[side].n} px in the ${side} door mirror`);
      if (o[other].n) bad.push(`behind ${side}: ${o[other].n} px in the ${other} door mirror`);
      if (o.rest) bad.push(`behind ${side}: ${o.rest} px outside the glasses`);
    }
    await putBox(p, BOX_AHEAD);
    const ahead = await lookAll();
    if (ahead.rear.n || ahead.left.n || ahead.right.n) bad.push(`ahead: ${ahead.rear.n}, ${ahead.left.n} and ${ahead.right.n} px in the glasses`);
    if (!(ahead.rest > 100)) bad.push(`ahead: only ${ahead.rest} px of the box seen past the mirrors`);
    if (shots && gl === 2) fs.writeFileSync(path.join(shots, 'vr-eyes-mirror.png'), Buffer.from((await p.evaluate(() => window.__fakeXR.capture().both)).split(',')[1], 'base64'));
    assert(bad.length === 0, bad.join(' | '));
  });
}

for (const gl of [2, 1]) {
await vrCheck(`VR, WebGL ${gl}: the card is whole with the head leant over to the middle of the car, where the interior mirror comes before it`, { config: { eyeWidth: 448, eyeHeight: 464 }, early: gl === 1 ? noWebGL2 : null }, async (p) => {
  assert((await p.evaluate(() => window.__parking.fpv.webgl)) === gl, 'not the WebGL version this check is for');
  // From there the interior mirror shows the inside of the far door: the
  // car's trim is painted green. Whatever of the cabin stands before the
  // card, mirrors and all, the card is drawn over it.
  await boxScene(p, BOX_AHEAD);
  await p.evaluate(() => {
    document.documentElement.style.setProperty('--fpv-trim', '#00ff00');
    document.documentElement.setAttribute('data-theme', 'light');
  });
  await sitDown(p);
  await press(p, 'left', 'y');
  await head(p, { position: [0.38, 0.16, 0.15], pitch: 0.15 });
  await settled(p);
  const v = await vrInfo(p);
  assert(v.card === 'seat', 'the card is not up: ' + v.card);
  const quads = v.screens.find((q) => q.key === 'card').views;
  assert(quads.every(Boolean), 'the card is not before both eyes');
  // the card's quad is seen at a slant: the box inside its four corners
  const inner = quads.map((q) => {
    const x0 = Math.max(q[0][0], q[3][0]);
    const x1 = Math.min(q[1][0], q[2][0]);
    const y0 = Math.max(q[0][1], q[1][1]);
    const y1 = Math.min(q[2][1], q[3][1]);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  });
  assert(v.mirrors.some((m, i) => m.rear && m.rear.x + m.rear.w > inner[i].x && m.rear.x < inner[i].x + inner[i].w), 'from this head the interior mirror is not before the card: the check sees nothing');
  const eyes = await readEyes(p, v.mirrors.map((m, i) => ({ rear: m.rear, card: inner[i] })), GREEN);
  if (shots) fs.writeFileSync(path.join(shots, `vr-eyes-card-leant-gl${gl}.png`), Buffer.from((await p.evaluate(() => window.__fakeXR.capture().both)).split(',')[1], 'base64'));
  assert(eyes.some((o) => o.rear.n > 20), 'the trim is not in the interior mirror: ' + JSON.stringify(eyes));
  assert(eyes.every((o) => o.card.n === 0), 'the interior mirror shows over the card: ' + JSON.stringify(eyes.map((o) => o.card.n)));
  // a hand between the eye and the card is still drawn over it
  const centre = carToXr(v.screens.find((q) => q.key === 'card').centre, eyeLocal(await car(p), 'left'));
  const leant = [0.38, 0.16, 0.15];
  const coloured = 'Math.abs(r - g) > 40 || Math.abs(g - b) > 40 || Math.abs(r - b) > 40';
  const before = await readEyes(p, inner.map((q) => ({ card: q })), coloured);
  await hand(p, 'right', { position: leant.map((h, i) => h + 0.4 * (centre[i] - h)) });
  await xrFrames(p, 3);
  const after = await readEyes(p, inner.map((q) => ({ card: q })), coloured);
  assert(after.every((o, i) => o.card.n > before[i].card.n + 30), 'a hand before the card is not drawn over it: ' + JSON.stringify([before.map((o) => o.card.n), after.map((o) => o.card.n)]));
});
}

await vrCheck('VR on a headset whose picture has no stencil: the mirrors’ glass is dark, in housings that are there, and the rest is drawn', { config: { stencil: false } }, async (p) => {
  await boxScene(p, boxBehind('left'));
  // the housings' rims painted magenta, to tell them from the glass
  await p.evaluate(() => {
    document.documentElement.style.setProperty('--fpv-mirror', '#ff00ff');
    document.documentElement.setAttribute('data-theme', 'light');
  });
  await sitDown(p);
  await settled(p);
  const v = await vrInfo(p);
  assert(v.stencil === 0 && v.portals === false && v.drawn > 3, 'the session: ' + JSON.stringify({ stencil: v.stencil, portals: v.portals, drawn: v.drawn }));
  const bad = [];
  for (const key of Object.keys(LOOKS)) {
    await head(p, LOOKS[key]);
    await xrFrames(p, 3);
    const info = await vrInfo(p);
    const i = info.mirrors.findIndex((m) => m[key] && m[key].w > 0.03);
    if (i < 0) {
      bad.push(`the ${key} glass is not in view`);
      continue;
    }
    const r = info.mirrors[i][key];
    // around the glass, as far out again as half its size
    const round = { x: r.x - r.w / 2, y: r.y - r.h / 2, w: 2 * r.w, h: 2 * r.h };
    const sets = [null, null];
    sets[i] = { round, glass: r };
    const rim = (await readEyes(p, sets, MAGENTA))[i];
    const green = (await readEyes(p, sets, GREEN))[i];
    const middle = await p.evaluate(([eye, u, w]) => window.__fakeXR.readPixel(eye, u, w), [i ? 'right' : 'left', r.x + r.w / 2, r.y + r.h / 2]);
    if (middle.slice(0, 3).join() !== info.xr.glass.join()) bad.push(`the middle of the ${key} glass is ${middle.slice(0, 3)}, not the dark ${info.xr.glass}`);
    if (green.glass.n || green.round.n) bad.push(`${green.glass.n + green.round.n} px of the box in or around the ${key} glass`);
    if (!(rim.round.n > 15)) bad.push(`only ${rim.round.n} px of a housing around the ${key} glass`);
    if (rim.glass.n > rim.round.n) bad.push(`the ${key} glass is not dark: ${rim.glass.n} px of the rim’s colour in it`);
  }
  assert(bad.length === 0, bad.join(' | '));
});

await vrCheck('VR opens with the card: the car waits, a trigger takes the seat wherever the head was, Y brings the card back, A is the sound and B the way out', {}, async (p) => {
  await boxScene(p, BOX_AHEAD);
  // standing, turned away, and with a finger on the trigger from before the start
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await p.evaluate(() => window.__fakeXR.setHead({ position: [0.4, 0.35, 0.2], yaw: 2.2 }));
  await enterVr(p);
  await p.waitForFunction(() => window.__parking.vr.controllers === 2, null, POLL);
  await settled(p);
  let v = await vrInfo(p);
  const near = (a, b) => a.every((q, i) => Math.abs(q - b[i]) < 1e-5);
  assert(v.card === 'seat' && v.input.paused && v.anchor.state === 'provisional' && near(v.anchor.h0, [0.4, 0.35, 0.2]) && Math.abs(v.anchor.psi0 - 2.2) < 1e-5, 'at the start: ' + JSON.stringify({ card: v.card, anchor: v.anchor }));
  // the card is in front of both eyes, wherever the head was
  const card = v.screens.find((s) => s.key === 'card');
  assert(card.on && card.uploads >= 1 && card.views.length === 2 && card.views.every((q) => q), 'the card is not shown: ' + JSON.stringify(card));
  card.views.forEach((q, i) => {
    const u = q.reduce((sum, c) => sum + c[0], 0) / 4;
    const w = q.reduce((sum, c) => sum + c[1], 0) / 4;
    assert(Math.abs(u - XR_AHEAD[i]) < 0.03 && q.every((c) => c[0] > 0 && c[0] < 1 && c[1] > 0 && c[1] < 1), `eye ${i}: the card is at ${u.toFixed(2)}, ${w.toFixed(2)}, corners ${JSON.stringify(q)}`);
  });
  // nothing drives while it is up: not the trigger held from the start, not a key
  await p.keyboard.down('ArrowUp');
  await p.waitForTimeout(500);
  await p.keyboard.up('ArrowUp');
  let s = await state(p);
  v = await vrInfo(p);
  assert(s.dist === 0 && s.v === 0 && v.card === 'seat' && v.anchor.state === 'provisional', `under the card the car moved ${s.dist} m, or the held trigger took the seat (${v.anchor.state})`);
  // sitting down somewhere else, looking another way: let go and pull
  await p.evaluate(() => window.__fakeXR.setHead({ position: [0.1, -0.25, 0.3], yaw: -0.7 }));
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await xrFrames(p, 2);
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await p.waitForFunction(() => window.__parking.vr.card === '', null, POLL);
  v = await vrInfo(p);
  assert(v.anchor.state === 'taken' && near(v.anchor.h0, [0.1, -0.25, 0.3]) && Math.abs(v.anchor.psi0 + 0.7) < 1e-5 && !v.input.paused, 'the seat: ' + JSON.stringify(v.anchor));
  // the pull that took the seat does not drive
  await p.waitForTimeout(400);
  s = await state(p);
  assert(s.dist === 0 && s.v === 0, `the trigger that took the seat drove ${s.dist} m`);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await settled(p);
  // the view is the driver's: the box ahead on the left is where it is from the seat
  const a = await readEyes(p, null, GREEN);
  assert(a[0].rest.n > 100 && a[1].rest.n > 100 && a[0].rest.x < XR_AHEAD[0] - 0.05 && a[1].rest.x < XR_AHEAD[1] - 0.05 && a[0].rest.x > a[1].rest.x + 0.05, 'from the seat taken: ' + JSON.stringify(a));
  if (shots) fs.writeFileSync(path.join(shots, 'vr-eyes-seat.png'), Buffer.from((await p.evaluate(() => window.__fakeXR.capture().both)).split(',')[1], 'base64'));
  // Y brings the card back, and the car waits again
  await press(p, 'left', 'y');
  v = await vrInfo(p);
  assert(v.card === 'seat' && v.input.paused, 'Y did not bring the card back: ' + JSON.stringify(v.input));
  // A turns the sound off and on
  await press(p, 'right', 'a');
  const quiet = await p.evaluate(() => ({ sound: window.__parking.opts.sound, pressed: document.getElementById('btn-sound').getAttribute('aria-pressed') }));
  await press(p, 'right', 'a');
  const loud = await p.evaluate(() => window.__parking.opts.sound);
  assert(quiet.sound === false && quiet.pressed === 'false' && loud === true, `A under the card: sound ${quiet.sound}, then ${loud}`);
  // the seat taken again with the head somewhere else: the same view
  await head(p);
  await takeSeat(p);
  await settled(p);
  const b = await readEyes(p, null, GREEN);
  for (const i of [0, 1]) assert(Math.abs(b[i].rest.n - a[i].rest.n) <= 0.02 * a[i].rest.n && Math.abs(b[i].rest.x - a[i].rest.x) < 0.004, `eye ${i}: another seat, another view: ${JSON.stringify(a[i].rest)} against ${JSON.stringify(b[i].rest)}`);
  // the headset recentres its space: the card is back
  await p.evaluate(() => window.__fakeXR.emitReset());
  await xrFrames(p, 3);
  v = await vrInfo(p);
  assert(v.card === 'seat' && v.anchor.state === 'provisional', 'after the space was recentred: ' + JSON.stringify({ card: v.card, anchor: v.anchor.state }));
  // B leaves
  await hand(p, 'right', { buttons: { b: 1 } });
  await p.waitForFunction(() => window.__parking.vr.state === 'off', null, POLL);
  await p.waitForTimeout(200);
  const off = await vrButton(p);
  assert(off.label === 'Enter VR' && off.note === '' && off.status === LEFT_VR, 'after B: ' + JSON.stringify(off));
});

await vrCheck('VR: the driver display shows the turn in green once the car points out near enough to count, as the page’s dial does', { config: { eyeWidth: 448, eyeHeight: 464 } }, async (p) => {
  await fresh(p);
  // the display's green made pure, to be told from everything else
  await p.evaluate(() => {
    document.documentElement.style.setProperty('--dash-ok', '#00ff00');
    document.documentElement.setAttribute('data-theme', 'light');
  });
  await p.evaluate((g) => window.__parking.setConfig({ garage: { ...g, obstacles: [] } }), WIDE);
  await sitDown(p);
  // The car in the middle of the garage, turned by hand to `deg` from the
  // way it started, pointing out of the door where it can, and not out yet;
  // then the display's turn (its middle column) in each eye: the green
  // there, and the page's dial.
  const turned = async (deg) => {
    await p.evaluate((d) => {
      const P = window.__parking;
      const a = P.world.start.th + (d * Math.PI) / 180;
      const b = P.world.start.th - (d * Math.PI) / 180;
      Object.assign(P.state, { x: 0, y: 4, v: 0, th: -Math.sin(a) >= -Math.sin(b) ? a : b });
    }, deg);
    await settled(p);
    const v = await vrInfo(p);
    const quads = v.screens.find((q) => q.key === 'display').views;
    // canvas x 360-670 of 1024 and y 200-430 of 512 (from its top), through the quad's corners
    const at = (q, u, w) => [0, 1].map((k) => (1 - u) * (1 - w) * q[0][k] + u * (1 - w) * q[1][k] + u * w * q[2][k] + (1 - u) * w * q[3][k]);
    const boxes = quads.map((q) => {
      const [tl, tr, br, bl] = [[360, 200], [670, 200], [670, 430], [360, 430]].map(([x, y]) => at(q, x / 1024, 1 - y / 512));
      const x0 = Math.max(tl[0], bl[0]);
      const y0 = Math.max(bl[1], br[1]);
      return { turn: { x: x0, y: y0, w: Math.min(tr[0], br[0]) - x0, h: Math.min(tl[1], tr[1]) - y0 } };
    });
    const eyes = await readEyes(p, boxes, GREEN);
    const dial = await p.evaluate(() => document.getElementById('hud-turn-cell').classList.contains('is-out'));
    return { green: eyes.map((o) => o.turn.n), dial, done: (await state(p)).done };
  };
  const half = await turned(120);
  const out = await turned(171);
  if (shots) fs.writeFileSync(path.join(shots, 'vr-eyes-display-171.png'), Buffer.from((await p.evaluate(() => window.__fakeXR.capture().both)).split(',')[1], 'base64'));
  assert(!half.dial && out.dial && !half.done && !out.done, 'the page’s dial, and the run: ' + JSON.stringify({ half, out }));
  assert(half.green.every((n) => n === 0), 'at 120 degrees the turn shows green: ' + JSON.stringify(half));
  assert(out.green.every((n) => n > 40), 'at 171 degrees, pointing out, the turn is not green: ' + JSON.stringify(out));
});

await vrCheck('under the VR card the autopilot waits and drives on after, in real time whatever its pace on the page, and a search goes on', { config: SMALL }, async (p) => {
  await fresh(p);
  await p.locator('#watch-speed').selectOption('4');
  const found = await p.evaluate(() => window.__parking.solve());
  assert(found.status === 'found', 'no plan to watch: ' + JSON.stringify(found));
  await p.evaluate(() => {
    window.__parking.play();
  });
  await p.waitForFunction(() => window.__parking.state.dist > 0.3);
  await enterVr(p);
  await p.waitForTimeout(900);
  const a = await state(p);
  await p.waitForTimeout(400);
  const b = await state(p);
  const auto = () => p.evaluate(() => !document.getElementById('hud-auto').hidden);
  assert(a.v === 0 && b.v === 0 && b.dist === a.dist && (await auto()), `under the card the autopilot drove ${(b.dist - a.dist).toFixed(3)} m at ${a.v} m/s, or let go`);
  await takeSeat(p);
  const t0 = Date.now();
  // a distance, not a time: a frame late on a busy machine loses time (simWait)
  await p.waitForFunction((d) => window.__parking.state.dist > d + 0.1, b.dist, POLL).catch(() => {});
  await p.waitForTimeout(Math.max(0, 800 - (Date.now() - t0)));
  const c = await state(p);
  const dt = (Date.now() - t0) / 1000 + 0.15;
  assert(c.dist > b.dist + 0.1 && (await auto()), `with the seat taken the autopilot drove ${(c.dist - b.dist).toFixed(3)} m`);
  assert(c.dist - b.dist < 1.5 * dt * 1.3, `the autopilot drove ${(c.dist - b.dist).toFixed(2)} m in ${dt.toFixed(2)} s: faster than real time`);
  // the card again: it waits again, X does nothing, and a search runs to its end
  await press(p, 'left', 'y');
  await p.waitForTimeout(900);
  const d = await state(p);
  await press(p, 'left', 'x');
  await p.waitForTimeout(300);
  const e = await state(p);
  assert(d.v === 0 && e.dist === d.dist && (await auto()), 'with the card up again the autopilot drove on, or X stopped it');
  const again = await p.evaluate(() => window.__parking.solve());
  assert(again.status === 'found' && (await vrInfo(p)).card === 'seat', 'the search under the card: ' + JSON.stringify(again));
});

await vrCheck('VR: a search takes 3 ms of a headset’s frame, not the page’s 8, and the page’s instruments are brought up to date four times a second', { config: SMALL }, async (p) => {
  await fresh(p);
  // A search from the start, and how long its slices take: the test hook's
  // figure for the latest one, read once a frame while it runs.
  const search = () =>
    p.evaluate(async () => {
      const P = window.__parking;
      const out = [];
      let over = false;
      // a slice made before this search is not counted
      let at = P.loop.window + P.loop.xr;
      P.solve().then(() => (over = true));
      while (!over) {
        const l = P.loop;
        const n = l.window + l.xr;
        if (n !== at && l.slice > 0) out.push(l.slice);
        at = n;
        await new Promise((r) => setTimeout(r, 5));
      }
      out.sort((x, y) => x - y);
      return { n: out.length, median: out[out.length >> 1] };
    });
  // on the page: the page's 8 ms
  const flat = await search();
  await sitDown(p);
  await p.evaluate(() => window.__parking.reset());
  await xrFrames(p, 3);
  // in the headset: the same search, in slices of 3 ms
  const inVr = await search();
  assert(flat.n >= 3 && inVr.n >= 3, 'too few slices to tell: ' + JSON.stringify({ flat, inVr }));
  assert(flat.median >= 6, 'on the page a slice of the search takes ' + flat.median.toFixed(1) + ' ms: the measure does not tell');
  assert(inVr.median < 5, `in the headset a slice of the search takes ${inVr.median.toFixed(1)} ms (on the page ${flat.median.toFixed(1)} ms)`);
  // at rest with nothing going on, the instruments: about four times a second, though the frames come 72 times
  await p.evaluate(() => window.__parking.reset());
  await xrFrames(p, 10);
  const a = await p.evaluate(() => ({ ...window.__parking.loop, t: performance.now() }));
  await p.waitForTimeout(1500);
  const b = await p.evaluate(() => ({ ...window.__parking.loop, t: performance.now() }));
  const seconds = (b.t - a.t) / 1000;
  const perSecond = (b.hud - a.hud) / seconds;
  assert((b.xr - a.xr) / seconds > 20, 'too few frames to tell: ' + (b.xr - a.xr));
  assert(perSecond > 2 && perSecond < 7, `in the headset the instruments were brought up to date ${perSecond.toFixed(1)} times a second, at ${((b.xr - a.xr) / seconds).toFixed(0)} frames a second`);
});

await vrCheck('VR: the right trigger drives and the left one reverses, by how far each is pulled, and both together brake', { config: SMALL }, async (p) => {
  await fresh(p);
  await sitDown(p);
  const s0 = await state(p);
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await p.waitForFunction(() => window.__parking.state.v === 1.5, null, POLL);
  let s = await state(p);
  assert(s.y > s0.y + 0.3 && s.moves === 1, `the right trigger: ${(s.y - s0.y).toFixed(2)} m forward, ${s.v.toFixed(2)} m/s`);
  assert((await p.evaluate(() => document.getElementById('hud-gear').dataset.gear)) === 'd', 'the gear does not show D');
  // half a pull is a crawl
  await hand(p, 'right', { buttons: { trigger: 0.5 } });
  const crawl = ((0.5 - 0.12) / 0.88) ** 2 * 1.5;
  await p.waitForFunction((c) => Math.abs(window.__parking.state.v - c) < 0.02, crawl, POLL).catch(() => {});
  await p.waitForTimeout(200);
  s = await state(p);
  assert(Math.abs(s.v - crawl) < 0.02, `half a pull drives at ${s.v.toFixed(3)} m/s, not ${crawl.toFixed(3)}`);
  // both pulled: the brakes
  await hand(p, 'left', { buttons: { trigger: 1 } });
  await p.waitForFunction(() => window.__parking.state.v === 0, null, POLL).catch(() => {});
  await p.waitForTimeout(200);
  s = await state(p);
  assert(s.v === 0, `with both triggers pulled the car does ${s.v} m/s`);
  // the right one let go: the left one reverses
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await p.waitForFunction(() => window.__parking.state.v < -1, null, POLL).catch(() => {});
  const r = await state(p);
  assert(r.v < -1 && r.y < s.y - 0.2 && r.moves === 2, `the left trigger: ${(r.y - s.y).toFixed(2)} m, ${r.v.toFixed(2)} m/s, ${r.moves} moves`);
  await hand(p, 'left', { buttons: { trigger: 0 } });
  const rest = await waitStopped(p);
  // a finger resting on a trigger does nothing
  await hand(p, 'right', { buttons: { trigger: 0.1 } });
  await p.waitForTimeout(400);
  s = await state(p);
  assert(s.dist === rest.dist && s.v === 0, 'a trigger inside its dead zone moved the car');
});

await vrCheck('VR: a thumbstick turns the wheel and a click centres it; a hand squeezed at the rim turns it by going round the hub, and lets go when the squeeze does', { config: SMALL }, async (p) => {
  await fresh(p);
  await sitDown(p);
  const c = await car(p);
  // A stick held for a while, measured in the simulation's own time, which
  // a busy machine can make run slower than the clock: the stick is set,
  // and let go, in one call with the reading of that time.
  const stickFor = async (side, x, ms) => {
    const t0 = await p.evaluate(([s, q]) => (window.__fakeXR.setController(s, { stick: [q, 0] }), window.__parking.loop.sim), [side, x]);
    await p.waitForTimeout(ms);
    const t1 = await p.evaluate((s) => (window.__fakeXR.setController(s, { stick: [0, 0] }), window.__parking.loop.sim), side);
    await xrFrames(p, 3);
    return t1 - t0;
  };
  // the stick: to the left, at the full steering rate
  const t = await stickFor('left', -1, 500);
  const a = await state(p);
  assert(t > 0.1 && Math.abs(a.steer - S.DEFAULTS.steerRate * t) < 0.02 && a.dist === 0, `${t.toFixed(2)} s of stick to the left: ${(a.steer / S.DEG).toFixed(1)} degrees, not ${((S.DEFAULTS.steerRate * t) / S.DEG).toFixed(1)}`);
  await p.waitForTimeout(400);
  const b = await state(p);
  assert(b.steer === a.steer, 'the wheel moved after the stick was let go');
  // the other hand's stick, part way to the right: (0.6 - 0.2) / 0.8, half the rate
  const t2 = await stickFor('right', 0.6, 500);
  const h = await state(p);
  const turned = b.steer - h.steer;
  assert(t2 > 0.1 && Math.abs(turned - 0.5 * S.DEFAULTS.steerRate * t2) < 0.02, `${t2.toFixed(2)} s of half a stick to the right: ${(turned / S.DEG).toFixed(1)} degrees, not ${((0.5 * S.DEFAULTS.steerRate * t2) / S.DEG).toFixed(1)}`);
  // a click with the stick in the middle: straight ahead
  await press(p, 'left', 'thumbstick');
  await p.waitForFunction(() => window.__parking.state.steer === 0, null, POLL);
  // the right hand at 12 o'clock on the rim: the rim lights up
  const e = eyeLocal(c, 'left');
  const w = wheelFrame(c, 'left');
  const rim = (deg, k = 1) => {
    const q = wheelRim(w, deg * S.DEG);
    return carToXr(q.map((x, i) => w.hub[i] + k * (x - w.hub[i])), e);
  };
  await hand(p, 'right', { position: rim(0) });
  await xrFrames(p, 3);
  let v = await vrInfo(p);
  assert(v.xr.wheel.lit && !v.input.grab, 'the rim does not light up under a hand: ' + JSON.stringify(v.xr.wheel));
  await hand(p, 'right', { buttons: { squeeze: 1 } });
  await xrFrames(p, 3);
  v = await vrInfo(p);
  const pulses = await p.evaluate(() => window.__fakeXR.stats.pulses);
  assert(v.input.grab && pulses.some((q) => q.hand === 'right' && q.value === 0.3 && q.ms === 20), 'the squeeze did not take the wheel, or was not felt: ' + JSON.stringify({ grab: v.input.grab, pulses }));
  // round the hub towards 9 o'clock, 60 degrees: the wheel follows, and the car's wheels by 60 of its 270
  for (let d = 5; d <= 60; d += 5) {
    await hand(p, 'right', { position: rim(d) });
    await xrFrames(p, 2);
  }
  v = await vrInfo(p);
  const want = (60 / 270) * c.maxSteer;
  assert(Math.abs(v.wheel - 60) < 0.5 && Math.abs(v.input.steerTarget - want) < 1e-3, `60 degrees round the hub turned the wheel ${v.wheel.toFixed(1)} degrees (target ${v.input.steerTarget})`);
  await p.waitForFunction((t) => Math.abs(window.__parking.state.steer - t) < 1e-6, want, POLL);
  // the hand far out along the same spoke: still held, and nothing turns
  await hand(p, 'right', { position: rim(60, 3) });
  await xrFrames(p, 3);
  v = await vrInfo(p);
  assert(v.input.grab && Math.abs(v.wheel - 60) < 0.5, 'a hand moved away let go of the wheel, or turned it: ' + JSON.stringify(v.input));
  await hand(p, 'right', { buttons: { squeeze: 0 } });
  await xrFrames(p, 3);
  v = await vrInfo(p);
  const s = await state(p);
  assert(!v.input.grab && Math.abs(s.steer - want) < 1e-6 && s.dist === 0, 'after letting go: ' + JSON.stringify({ grab: v.input.grab, steer: s.steer }));
});

await vrCheck('VR: A and B act when held, not on a tap; X solves, watches and stops; a trigger held across a restart does not drive', { config: SMALL }, async (p) => {
  await fresh(p);
  await sitDown(p);
  // held for ms, and on until the car has gone 0.1 m: frames late on a busy machine lose time (simWait)
  const pull = async (side, ms) => {
    const from = (await state(p)).dist;
    await hand(p, side, { buttons: { trigger: 1 } });
    await p.waitForTimeout(ms);
    await p.waitForFunction((d) => window.__parking.state.dist > d + 0.1, from, { ...POLL, timeout: 5000 }).catch(() => {});
    await hand(p, side, { buttons: { trigger: 0 } });
    return waitStopped(p);
  };
  const one = await pull('right', 600);
  const two = await pull('left', 400);
  assert(one.moves === 1 && two.moves === 2, 'two moves to undo were not made');
  // a tap on A undoes nothing
  await press(p, 'right', 'a');
  await p.waitForTimeout(300);
  assert((await state(p)).moves === 2, 'a tap on A undid a move');
  // held, it undoes one move, once
  await hand(p, 'right', { buttons: { a: 1 } });
  await p.waitForTimeout(300);
  const ring = (await vrInfo(p)).input;
  await held(p);
  await p.waitForTimeout(700);
  let s = await state(p);
  await hand(p, 'right', { buttons: { a: 0 } });
  assert(ring.hold > 0.1 && ring.hold < 1 && ring.holdFor === 'undo', 'the ring does not fill while A is held: ' + JSON.stringify(ring));
  assert(s.moves === 1 && Math.abs(s.y - one.y) < 1e-6, `A held: ${s.moves} move(s) left, the car at ${s.y}`);
  // B held restarts
  await hand(p, 'right', { buttons: { b: 1 } });
  await held(p);
  await hand(p, 'right', { buttons: { b: 0 } });
  // a restart wants each trigger seen let go before it drives: a frame or two for that
  await xrFrames(p, 2);
  s = await state(p);
  assert(s.dist === 0 && s.moves === 0, 'B held did not restart');
  // in a headset the way back to the run is A, held: there is no Undo button there
  assert((await statusText(p)) === 'Back at the start. Hold A to bring the last run back.', 'the status after B held: ' + (await statusText(p)));
  let pulses = await p.evaluate(() => window.__fakeXR.stats.pulses);
  assert(pulses.filter((q) => q.hand === 'right' && q.value === 0.5 && q.ms === 40).length === 2, 'the two holds were not felt in the right hand: ' + JSON.stringify(pulses));
  // driving, then B held with the trigger still pulled: back at the start, and it stays there
  await hand(p, 'right', { buttons: { trigger: 1 } });
  // a distance, not a time (simWait)
  const drove = await p.waitForFunction(() => window.__parking.state.dist > 0.1, null, { ...POLL, timeout: 5000 }).then(() => true, () => false);
  assert(drove, 'the trigger does not drive');
  await hand(p, 'right', { buttons: { b: 1 } });
  await held(p);
  await hand(p, 'right', { buttons: { b: 0 } });
  await simWait(p, 0.5);
  s = await state(p);
  assert(s.dist === 0 && s.v === 0, `a trigger held across the restart drove ${s.dist.toFixed(3)} m`);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await xrFrames(p, 2);
  assert((await pull('right', 400)).dist > 0.05, 'let go and pulled again, the trigger does not drive');
  // X at rest: a search; then the autopilot; then stop
  const felt = (await p.evaluate(() => window.__fakeXR.stats.pulses.length));
  await press(p, 'left', 'x');
  await p.waitForFunction(() => /^Found a way/.test(document.getElementById('status').textContent), null, POLL);
  const foundText = await statusText(p);
  assert(/ X drives it in about \d+ s\.$/.test(foundText), 'the status with a plan: ' + foundText);
  pulses = (await p.evaluate(() => window.__fakeXR.stats.pulses)).slice(felt);
  const found = pulses.filter((q) => q.value === 0.5 && q.ms === 40).map((q) => q.hand).sort();
  assert(found.join() === 'left,right', 'the plan found was not felt once in each hand: ' + JSON.stringify(pulses));
  await p.waitForTimeout(500);
  const before = await state(p);
  await press(p, 'left', 'x');
  await p.waitForFunction((d) => window.__parking.state.dist > d + 0.2, before.dist, POLL);
  assert(/^Autopilot driving/.test(await statusText(p)), 'X did not start the autopilot: ' + (await statusText(p)));
  await p.waitForTimeout(500);
  await press(p, 'left', 'x');
  await p.waitForFunction(() => /^Autopilot paused/.test(document.getElementById('status').textContent) && window.__parking.state.v === 0, null, POLL);
  assert(/ X carries on from here\.$/.test(await statusText(p)), 'the status with the autopilot stopped: ' + (await statusText(p)));
});

await vrCheck('VR: an undo with the trigger still pulled leaves the car where it was put, and the view dips; the stick or a hand on the wheel takes the car from the autopilot', { config: SMALL }, async (p) => {
  await fresh(p);
  await sitDown(p);
  // a move under way, then A held with the trigger still pulled: back to where the move began, and it stays there
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await p.waitForFunction(() => window.__parking.state.dist > 0.3, null, POLL);
  await hand(p, 'right', { buttons: { a: 1 } });
  await held(p);
  const fade = (await vrInfo(p)).fade;
  await hand(p, 'right', { buttons: { a: 0 } });
  await simWait(p, 0.5);
  let s = await state(p);
  assert(s.dist === 0 && s.v === 0 && s.moves === 0, `a trigger held across the undo drove ${s.dist.toFixed(3)} m`);
  assert(fade > 0.2, 'the view did not dip when the undo put the car back: ' + fade);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await xrFrames(p, 2);
  // the autopilot, and a push on the stick: the driver has the car
  const found = await p.evaluate(() => window.__parking.solve());
  assert(found.status === 'found', 'no plan: ' + JSON.stringify(found));
  const watch = async () => {
    await press(p, 'left', 'x');
    await p.waitForFunction(() => /^Autopilot driving/.test(document.getElementById('status').textContent) && window.__parking.state.v !== 0, null, POLL);
  };
  await watch();
  const mine = () => p.waitForFunction(() => /^You have the car/.test(document.getElementById('status').textContent), null, { ...POLL, timeout: 5000 }).then(() => true, () => false);
  await hand(p, 'left', { stick: [-1, 0] });
  assert(await mine(), 'a push on the stick did not take the car from the autopilot: ' + (await statusText(p)));
  await hand(p, 'left', { stick: [0, 0] });
  await waitStopped(p);
  // and again (X waits a moment after it acted), with a hand that takes the wheel
  await p.waitForTimeout(500);
  await watch();
  const c = await car(p);
  const e = eyeLocal(c, 'left');
  const w = wheelFrame(c, 'left');
  await hand(p, 'right', { position: carToXr(wheelRim(w, 0), e) });
  await xrFrames(p, 2);
  await hand(p, 'right', { buttons: { squeeze: 1 } });
  assert(await mine(), 'a hand on the wheel did not take the car from the autopilot: ' + (await statusText(p)));
  assert((await vrInfo(p)).input.grab, 'the squeeze at the rim did not take the wheel');
  await hand(p, 'right', { buttons: { squeeze: 0 } });
});

await vrCheck('VR: X and the page’s centre button take a hand off the wheel: a search, the autopilot and a centred wheel do not leave it held', { config: SMALL }, async (p) => {
  await fresh(p);
  await sitDown(p);
  const c = await car(p);
  const e = eyeLocal(c, 'left');
  const w = wheelFrame(c, 'left');
  const grab = async () => {
    await hand(p, 'right', { position: carToXr(wheelRim(w, 0), e), buttons: { squeeze: 0 } });
    await xrFrames(p, 2);
    await hand(p, 'right', { buttons: { squeeze: 1 } });
    await p.waitForFunction(() => window.__parking.vr.input.grab, null, { ...POLL, timeout: 5000 });
  };
  const grip = () => p.evaluate(() => window.__parking.vr.input.grab);
  // X with the right hand on the wheel: a search, and the hand lets go (it would steer under the plan)
  await grab();
  await press(p, 'left', 'x');
  await p.waitForFunction(() => /^Found a way/.test(document.getElementById('status').textContent), null, POLL);
  assert(!(await grip()), 'the hand still holds the wheel after X began a search');
  // X again with it on the wheel: the autopilot, and the hand lets go
  await grab();
  await p.waitForTimeout(500);
  await press(p, 'left', 'x');
  await p.waitForFunction(() => /^Autopilot driving/.test(document.getElementById('status').textContent), null, POLL);
  assert(!(await grip()), 'the hand still holds the wheel under the autopilot');
  await p.waitForTimeout(500);
  await press(p, 'left', 'x');
  await p.waitForFunction(() => /^Autopilot paused/.test(document.getElementById('status').textContent) && window.__parking.state.v === 0, null, POLL);
  // the page's centre button (on a computer, the mouse is at hand): the wheel goes straight, and the hand lets go
  await grab();
  await p.evaluate(() => document.getElementById('btn-center').click());
  await xrFrames(p, 2);
  assert(!(await grip()), 'the hand still holds the wheel after it was centred');
  await hand(p, 'right', { buttons: { squeeze: 0 } });
});

await vrCheck('VR: a bump is felt in both hands, the steady tone in the hand on its side, and a lock of the wheel in the hand that holds it', { config: SMALL }, async (p) => {
  await p.evaluate(([g, c]) => {
    window.__parking.setTimeScale(1);
    window.__parking.setConfig({ garage: g, car: c });
    window.__parking.reset();
  }, [{ ...WIDE, obstacles: [{ kind: 'box', x: 2.5, y: 4.6, w: 0.6, h: 0.6, rot: 0 }] }, { ...S.DEFAULT_CAR, margin: 0 }]);
  await p.waitForTimeout(100);
  await p.evaluate(() => Object.assign(window.__parking.state, { x: -4, y: 4, th: 0, v: 0, steer: 0 }));
  await sitDown(p);
  const pulses = () => p.evaluate(() => window.__fakeXR.stats.pulses.slice());
  const n0 = (await pulses()).length;
  // creep towards the box ahead and to the left until it is touched
  await hand(p, 'right', { buttons: { trigger: 0.55 } });
  await p.waitForFunction(() => window.__parking.state.bumps > 0, null, POLL);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await xrFrames(p, 3);
  const got = (await pulses()).slice(n0);
  const tone = got.filter((q) => q.value === 0.4 && q.ms === 60);
  assert(tone.length === 1 && tone[0].hand === 'left', 'the steady tone on the left was not felt once in the left hand: ' + JSON.stringify(got));
  const bump = got.filter((q) => q.ms === 100);
  assert(bump.length === 2 && bump.map((q) => q.hand).sort().join() === 'left,right' && bump.every((q) => q.value >= 0.4 && q.value <= 1), 'the bump was not felt in both hands: ' + JSON.stringify(got));
  // the wheel turned to a lock by hand: felt once, in that hand
  const c = await car(p);
  const e = eyeLocal(c, 'left');
  const w = wheelFrame(c, 'left');
  const rim = (deg) => carToXr(wheelRim(w, deg * S.DEG), e);
  await hand(p, 'right', { position: rim(-60) });
  await xrFrames(p, 2);
  await hand(p, 'right', { buttons: { squeeze: 1 } });
  await xrFrames(p, 2);
  const n1 = (await pulses()).length;
  for (let a = -50; a <= 300; a += 10) {
    await hand(p, 'right', { position: rim(a) });
    await xrFrames(p, 1);
  }
  const v = await vrInfo(p);
  const lock = (await pulses()).slice(n1).filter((q) => q.value === 0.5 && q.ms === 30);
  assert(Math.abs(v.wheel - 270) < 1e-6 && lock.length === 1 && lock[0].hand === 'right', 'the lock: ' + JSON.stringify({ wheel: v.wheel, lock }));
  await hand(p, 'right', { buttons: { squeeze: 0 } });
});

await vrCheck('VR: at 72 frames a second the car is drawn moving evenly although its steps come one and two to a frame, exactly where it is at rest, and the view dips when the car is put back', { config: { manual: true, eyeWidth: 96, eyeHeight: 96 } }, async (p) => {
  await fresh(p);
  await enterVr(p);
  await p.evaluate(async () => {
    const X = window.__fakeXR;
    X.setHead({ position: [0, 0, 0], yaw: 0 });
    await X.step(3);
    X.setController('right', { buttons: { trigger: 1 } });
    await X.step(2);
    X.setController('right', { buttons: { trigger: 0 } });
    await X.step(2);
  });
  assert((await vrInfo(p)).anchor.state === 'taken', 'the seat was not taken');
  // frames at a headset's rate, by the page's own clock: a timer is too coarse for that
  const run = (n) =>
    p.evaluate(async (count) => {
      const out = [];
      const dt = 1000 / 72;
      let next = performance.now();
      for (let i = 0; i < count; i++) {
        next += dt;
        while (performance.now() < next);
        await window.__fakeXR.step(1, dt);
        const v = window.__parking.vr;
        const s = window.__parking.state;
        out.push({ x: v.pose.x, y: v.pose.y, th: v.pose.th, steer: v.steer, at: v.at, sx: s.x, sy: s.y, sth: s.th, ssteer: s.steer, v: s.v });
      }
      return out;
    }, n);
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await run(60);
  const rows = (await run(90)).filter((r) => r.v === 1.5);
  assert(rows.length > 60, `the car was at its top speed in only ${rows.length} of 90 frames`);
  const speeds = [];
  const steps = new Set();
  for (let i = 1; i < rows.length; i++) {
    speeds.push((Math.hypot(rows[i].x - rows[i - 1].x, rows[i].y - rows[i - 1].y) * 1000) / (rows[i].at - rows[i - 1].at));
    steps.add(Math.round(Math.hypot(rows[i].sx - rows[i - 1].sx, rows[i].sy - rows[i - 1].sy) / (1.5 / 120)));
  }
  assert(steps.size >= 2, `every frame held ${[...steps]} step(s): this run cannot tell a stutter`);
  const worst = speeds.reduce((m, q) => Math.max(m, Math.abs(q - 1.5) / 1.5), 0);
  assert(worst < 0.05, `drawn from frame to frame the car’s speed is off by up to ${(worst * 100).toFixed(1)} % (frames of ${[...steps].sort()} steps)`);
  // at rest it is drawn where it is, to the last bit
  await hand(p, 'right', { buttons: { trigger: 0 } });
  const last = (await run(50)).pop();
  assert(last.v === 0 && last.x === last.sx && last.y === last.sy && last.th === last.sth && last.steer === last.ssteer, 'at rest the car is not drawn where it is: ' + JSON.stringify(last));
  // the steering too: turned by the stick and by a key, each at its rate, it is drawn turning evenly
  const lock = (await car(p)).maxSteer;
  const even = (rows, rate, what) => {
    const turns = [];
    const stepped = new Set();
    for (let i = 3; i < rows.length; i++) {
      const q = rows[i];
      const o = rows[i - 1];
      if (Math.abs(q.ssteer) >= lock - 1e-9 || Math.abs(o.steer) >= lock - 1e-9) continue;
      turns.push(((q.steer - o.steer) * 1000) / (q.at - o.at) / rate);
      stepped.add(Math.round((q.ssteer - o.ssteer) / (rate / 120)));
    }
    assert(turns.length > 10 && stepped.size >= 2, `${what}: the wheel turned in ${turns.length} frames of ${[...stepped]} step(s): this run cannot tell a stutter`);
    const uneven = turns.reduce((m, q) => Math.max(m, Math.abs(q - 1)), 0);
    assert(uneven < 0.05, `${what}: drawn from frame to frame the steering turns at up to ${(uneven * 100).toFixed(1)} % off its rate`);
  };
  await hand(p, 'left', { stick: [-1, 0] });
  even(await run(30), S.DEFAULTS.steerRate, 'the stick to the left');
  await hand(p, 'left', { stick: [0, 0] });
  await p.keyboard.down('ArrowRight');
  even(await run(40), -S.DEFAULTS.steerRate, 'the key to the right');
  await p.keyboard.up('ArrowRight');
  await run(3);
  // put back at the start: the view is at the fog colour at once, and back within a third of a second
  const fades = await p.evaluate(async () => {
    const out = [window.__parking.vr.fade];
    window.__parking.reset();
    await window.__fakeXR.step(1);
    out.push(window.__parking.vr.fade);
    await new Promise((r) => setTimeout(r, 150));
    await window.__fakeXR.step(1);
    out.push(window.__parking.vr.fade);
    await new Promise((r) => setTimeout(r, 200));
    await window.__fakeXR.step(1);
    out.push(window.__parking.vr.fade);
    return out;
  });
  assert(fades[0] === 0 && fades[1] > 0.85 && fades[2] > 0.2 && fades[2] < 0.6 && fades[3] === 0, 'the dip of the view after a restart: ' + fades.map((q) => q.toFixed(2)).join(', '));
});

await vrCheck('VR sound follows the session: heard while driving though the document counts as hidden, silent with the headset off, and back with it', { config: { ...SMALL, hideDocument: true } }, async (p) => {
  await fresh(p);
  await sitDown(p);
  assert(await p.evaluate(() => document.hidden), 'the stand-in did not hide the document');
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await p.waitForTimeout(600);
  const driving = await carAudio(p);
  assert(driving.running && driving.master > 0 && driving.engine > 0.5, 'no engine while driving in VR with the document hidden: ' + brief(driving));
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await p.evaluate(() => window.__fakeXR.setVisibility('hidden'));
  await p.waitForTimeout(600);
  const off = await carAudio(p);
  assert(!(off.running && off.master > 0), 'still sounding with the headset off: ' + brief(off));
  await p.evaluate(() => window.__fakeXR.setVisibility('visible'));
  await p.waitForTimeout(600);
  const back = await carAudio(p);
  assert(back.running && back.master > 0, 'no sound once the headset is back on: ' + brief(back));
  assert((await vrInfo(p)).card === 'seat', 'the card is not up after the headset was off');
});

await vrCheck('VR: a headset taken off and put back on by way of a blurred picture brings the card back, takes the seat anew, and the autopilot waits; the system menu alone does not', { config: SMALL }, async (p) => {
  await fresh(p);
  const found = await p.evaluate(() => window.__parking.solve());
  assert(found.status === 'found', 'no plan: ' + JSON.stringify(found));
  await sitDown(p);
  await p.evaluate(() => {
    window.__parking.play();
  });
  await p.waitForFunction(() => window.__parking.state.v > 0.5, null, POLL);
  // off, and put on again standing elsewhere, turned away; the headset shows the picture before it hands the input back
  await p.evaluate(() => window.__fakeXR.setVisibility('hidden'));
  await p.waitForTimeout(300);
  await head(p, { position: [0.5, 0.3, 0.4], yaw: 1.2 });
  await p.evaluate(() => window.__fakeXR.setVisibility('visible-blurred'));
  await xrFrames(p, 4);
  await p.evaluate(() => window.__fakeXR.setVisibility('visible'));
  await xrFrames(p, 4);
  const v = await vrInfo(p);
  const a = await state(p);
  await simWait(p, 0.5);
  const b = await state(p);
  assert(v.card === 'seat' && v.anchor.state === 'provisional' && Math.abs(v.anchor.h0[0] - 0.5) < 1e-6 && Math.abs(v.anchor.h0[2] - 0.4) < 1e-6, 'back on: ' + JSON.stringify({ card: v.card, anchor: v.anchor }));
  assert(b.dist - a.dist < 0.02 && (await p.evaluate(() => !document.getElementById('hud-auto').hidden)), `back on, under the card, the autopilot drove ${(b.dist - a.dist).toFixed(3)} m, or let go`);
  // the seat taken there: the autopilot drives on
  await takeSeat(p);
  await p.waitForFunction((d) => window.__parking.state.dist > d + 0.1, b.dist, POLL);
  // the system menu, and back: no card, and it drives on
  await p.evaluate(() => window.__fakeXR.setVisibility('visible-blurred'));
  await xrFrames(p, 4);
  await p.evaluate(() => window.__fakeXR.setVisibility('visible'));
  await xrFrames(p, 4);
  const m = await vrInfo(p);
  assert(m.card === '' && m.anchor.state === 'taken', 'after the system menu: ' + JSON.stringify({ card: m.card, anchor: m.anchor.state }));
  const c = await state(p);
  await p.waitForFunction((d) => window.__parking.state.dist > d + 0.1 || window.__parking.state.done, c.dist, POLL);
});

await vrCheck('VR: a beep stays on the car’s side when the driver looks back', { config: SMALL }, async (p) => {
  // something close behind on the left, and the car creeping back towards it
  await p.evaluate((o) => window.__parking.setConfig({ garage: { ...o.g, obstacles: [o.box] } }), { g: S.START_GARAGE, box: { kind: 'box', x: -3.6, y: 4.2, w: 0.8, h: 0.8, rot: 0 } });
  await p.evaluate(() => Object.assign(window.__parking.state, { x: -1.6, y: 3, th: 0, v: 0, steer: 0 }));
  await sitDown(p);
  await hand(p, 'left', { buttons: { trigger: 0.25 } });
  await p.waitForTimeout(500);
  const ahead = await audio(p);
  assert(ahead.mode !== 'off' && ahead.group === 'rear' && ahead.pan < -0.1, 'looking ahead, the beep of something behind on the left: ' + brief(ahead));
  await head(p, { yaw: 0.9 * Math.PI });
  await p.waitForTimeout(300);
  const back = await audio(p);
  assert(back.mode !== 'off' && back.pan > 0.1 && Math.abs(back.pan - ahead.pan * Math.cos(0.9 * Math.PI)) < 0.08, `looking back, the pan is ${back.pan.toFixed(3)}; ahead it was ${ahead.pan.toFixed(3)}`);
  await head(p, { yaw: Math.PI / 2 });
  await p.waitForTimeout(300);
  const side = await audio(p);
  assert(Math.abs(side.pan) < 0.05, `looking out of the side window, the pan is ${side.pan.toFixed(3)}`);
});

// The driver's view as the page's canvas holds it, for a comparison to the byte.
const flatPicture = (p) =>
  p.evaluate(async () => {
    const gl = document.querySelector('#fpv canvas');
    const c = document.createElement('canvas');
    c.width = gl.width;
    c.height = gl.height;
    const g = c.getContext('2d');
    g.drawImage(gl, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4 * 61) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', d));
    return { hash: [...h].map((q) => q.toString(16).padStart(2, '0')).join(''), colours: seen.size, size: `${c.width} x ${c.height}`, frames: window.__parking.fpv.frames };
  });

await vrCheck('leaving VR, the driver’s view is drawn again and is to the byte what it was', { config: { holdWindowLoop: false } }, async (p) => {
  await fresh(p);
  await p.evaluate(() => window.__parking.setView('driver'));
  await p.waitForTimeout(500);
  const before = await flatPicture(p);
  assert(before.colours >= 16 && before.frames > 0, 'no driver’s view to compare: ' + JSON.stringify(before));
  await sitDown(p);
  for (const key of Object.keys(LOOKS)) {
    await head(p, LOOKS[key]);
    await xrFrames(p, 3);
  }
  const during = await flatPicture(p);
  assert(during.frames === before.frames && during.hash === before.hash, 'the page’s own view was drawn during the session');
  await leaveVr(p);
  await p.waitForTimeout(400);
  const after = await flatPicture(p);
  assert(after.frames > before.frames, 'the driver’s view was not drawn again after leaving');
  assert(after.hash === before.hash && after.size === before.size, `the driver’s view differs after VR (${before.size}, then ${after.size})`);
});

await vrCheck('VR entered from the plan, twice: the driver’s view shown afterwards is to the byte what it was before', {}, async (p) => {
  await fresh(p);
  await p.evaluate(() => window.__parking.setView('driver'));
  await p.waitForTimeout(500);
  const before = await flatPicture(p);
  await p.evaluate(() => window.__parking.setView('plan'));
  await p.waitForTimeout(200);
  for (let i = 0; i < 2; i++) {
    await sitDown(p);
    await head(p, LOOKS.rear);
    await xrFrames(p, 4);
    const v = await vrInfo(p);
    assert(v.drawn >= 4 && v.stencil === 8 && v.mirrors.some((m) => m.rear), `session ${i + 1} from the plan drew ${v.drawn} frame(s)`);
    await leaveVr(p);
  }
  // the plan is drawn again too
  const plan = await p.evaluate(() => !document.getElementById('view').hidden && document.getElementById('fpv').hidden);
  assert(plan, 'the plan is not shown after leaving');
  await p.evaluate(() => window.__parking.setView('driver'));
  await p.waitForTimeout(500);
  const after = await flatPicture(p);
  assert(before.colours >= 16 && after.hash === before.hash && after.size === before.size, 'the driver’s view differs after VR was entered from the plan');
});

await vrCheck('VR refused with the run finished, and with the autopilot driving: the status line says why all the same, for a few seconds; a session after that, and one left with the run finished, word it the headset’s way', { config: { ...SMALL, rejectSession: true } }, async (p) => {
  await fresh(p);
  const found = await p.evaluate(() => window.__parking.solve());
  assert(found.status === 'found', 'no plan: ' + JSON.stringify(found));
  const want = 'VR did not start: the headset did not open a session.';
  const refused = async (what) => {
    const before = await statusText(p);
    await pressVr(p);
    await p.waitForFunction(() => window.__parking.vr.state === 'off' && window.__parking.vr.notice !== '', null, POLL);
    await p.waitForTimeout(100);
    const now = await statusText(p);
    assert(now === want, `${what}: the status line said "${now}" (before: "${before}")`);
  };
  await p.evaluate(() => window.__parking.setTimeScale(16));
  await p.evaluate(() => {
    window.__parking.play();
  });
  await p.waitForFunction(() => window.__parking.state.done, null, POLL);
  await p.evaluate(() => window.__parking.setTimeScale(1));
  await refused('the run finished');
  await p.evaluate(() => {
    window.__parking.play();
  });
  await p.waitForFunction(() => /^Autopilot driving/.test(document.getElementById('status').textContent), null, POLL);
  await refused('the autopilot driving');
  // and then the line is the autopilot's again
  await p.waitForFunction(() => /^Autopilot driving/.test(document.getElementById('status').textContent), null, { polling: 100, timeout: 8000 });
  // to the end, and then a session that starts: the note is not on the car's display, and the finish is worded for the controllers
  await p.evaluate(() => window.__parking.setTimeScale(16));
  await p.waitForFunction(() => window.__parking.state.done, null, POLL);
  await p.evaluate(() => {
    window.__parking.setTimeScale(1);
    window.__fakeXR.config({ rejectSession: false });
  });
  await enterVr(p);
  // in a headset the page's instruments, the status line among them, are brought up to date four times a second
  await p.waitForFunction(() => / Hold B to try it yourself\.$/.test(document.getElementById('status').textContent), null, { ...POLL, timeout: 3000 }).catch(() => {});
  const seated = await statusText(p);
  assert(/^Turned around by the autopilot: .*\. Hold B to try it yourself\.$/.test(seated), 'in the session after a refused one, the status line says: ' + seated);
  // left with the run finished: the note says so, over the finish, for a few seconds
  await leaveVr(p);
  assert((await statusText(p)) === LEFT_VR, 'left with the run finished, the status line says: ' + (await statusText(p)));
  await p.waitForFunction(() => /^Turned around by the autopilot: .*\. Restart to try it yourself\.$/.test(document.getElementById('status').textContent), null, { polling: 100, timeout: 8000 });
});

await vrCheck('VR: a run finished by hand is worded for the controllers, and X then finds a way from the start, as the display says', { config: SMALL }, async (p) => {
  await fresh(p);
  await p.evaluate((g) => window.__parking.setConfig({ garage: { ...g, obstacles: [] } }), WIDE);
  await sitDown(p);
  // inside by the door, pointing out: out under the trigger
  await p.evaluate(() => Object.assign(window.__parking.state, { x: 0, y: 2.5, th: -Math.PI / 2, v: 0, steer: 0 }));
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await p.waitForFunction(() => window.__parking.state.done, null, POLL);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await p.waitForFunction(() => / or X to find a way\.$/.test(document.getElementById('status').textContent), null, { ...POLL, timeout: 3000 }).catch(() => {});
  const done = await statusText(p);
  assert(/^Out nose-first\. .*\. Hold B to go again, or X to find a way\.$/.test(done), 'a run finished by hand, in the headset: ' + done);
  // no plan is left: X goes back to the start and finds one
  await xrFrames(p, 3);
  await press(p, 'left', 'x');
  await p.waitForFunction(() => /^Found a way/.test(document.getElementById('status').textContent), null, POLL);
  const s = await state(p);
  assert(s.dist === 0 && !s.done, 'X did not find a way from the start: ' + JSON.stringify({ dist: s.dist, done: s.done }));
});

for (const c of [
  { name: 'the graphics take their time to be made ready for the headset', config: { compatible: 'slow' }, starts: true },
  { name: 'the graphics cannot be made ready for the headset', config: { compatible: 'reject' }, note: 'VR did not start: the graphics could not be made ready for the headset.' },
  { name: 'making the graphics ready loses the WebGL context and brings it back', config: { compatible: 'lose' }, starts: true },
  { name: 'the headset refuses the session', config: { rejectSession: true }, note: 'VR did not start: the headset did not open a session.' },
  { name: 'the headset ends the session by itself', config: {}, starts: true, end: 'headset' },
  { name: 'three frames in a row fail', config: {}, starts: true, end: 'frames', note: /^VR stopped after an error: .*made to fail/ },
]) {
  await vrCheck(`VR, ${c.name}: the page ends up as it was, with its view drawn, the button back and the keys driving`, { config: { ...SMALL, ...c.config } }, async (p) => {
    const before = errors.length;
    await fresh(p);
    await p.evaluate(() => window.__parking.setView('driver'));
    await p.waitForTimeout(300);
    await pressVr(p);
    if (c.starts) {
      if (c.config.compatible === 'slow') {
        // still starting a quarter of a second on, and deaf to the button meanwhile
        await p.waitForTimeout(250);
        await pressVr(p);
        const mid = await vrButton(p);
        assert(mid.state === 'entering' && mid.label === 'Starting VR…', 'while the graphics are made ready: ' + JSON.stringify(mid));
      }
      await p.waitForFunction(() => window.__parking.vr.state === 'on', null, POLL);
      await xrFrames(p, 5);
      const v = await vrInfo(p);
      assert(v.drawn >= 4 && v.stencil === 8 && v.card === 'seat', 'the session: ' + JSON.stringify({ drawn: v.drawn, stencil: v.stencil, card: v.card, lastError: v.lastError }));
      if (c.end === 'headset') await p.evaluate(() => void window.__fakeXR.endSession());
      else if (c.end === 'frames') {
        await p.evaluate(() => {
          window.__fakeXR.layer.getViewport = () => {
            throw new Error('made to fail');
          };
        });
      } else await pressVr(p);
    }
    await p.waitForFunction(() => window.__parking.vr.state === 'off', null, POLL);
    await p.waitForTimeout(300);
    const b = await vrButton(p);
    const want = c.note || LEFT_VR;
    assert(b.shown && b.label === 'Enter VR' && b.disabled === null && b.note === '', 'the button afterwards: ' + JSON.stringify(b));
    assert(want instanceof RegExp ? want.test(b.status) : b.status === want, 'the status line afterwards: ' + b.status);
    const r = await p.evaluate(() => ({ started: window.__fakeXR.stats.sessionsStarted, ended: window.__fakeXR.stats.sessionsEnded, lastError: window.__parking.vr.lastError, frames: window.__parking.fpv.frames, lost: window.__parking.fpv.lost }));
    assert(r.started === r.ended && r.started === (c.config.rejectSession ? 0 : 1), 'sessions started and ended: ' + JSON.stringify(r));
    if (c.end === 'frames') assert(/made to fail/.test(r.lastError), 'the error is not kept: ' + r.lastError);
    await hold(p, 'ArrowUp', 400);
    const s = await waitStopped(p);
    await p.waitForTimeout(200);
    const drawn = await p.evaluate(() => window.__parking.fpv.frames);
    assert(s.dist > 0.05 && drawn > r.frames && !r.lost, `afterwards the keys drove ${s.dist.toFixed(2)} m and the driver’s view drew ${drawn - r.frames} frame(s)`);
    assert(errors.length === before, 'console errors: ' + errors.slice(before).join(' | '));
  });
}

await vrCheck('VR: the window losing focus leaves the triggers alone; the headset’s own menu releases them, and one still pulled when it closes does not drive', { config: SMALL }, async (p) => {
  await fresh(p);
  await sitDown(p);
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await p.waitForFunction(() => window.__parking.state.v === 1.5, null, POLL);
  await p.evaluate(() => window.dispatchEvent(new Event('blur')));
  await simWait(p, 0.4);
  let s = await state(p);
  assert(s.v > 1.2, `after the window lost focus the car does ${s.v.toFixed(2)} m/s under a pulled trigger`);
  await p.evaluate(() => window.__fakeXR.setVisibility('visible-blurred'));
  await simWait(p, 0.7);
  s = await state(p);
  let v = await vrInfo(p);
  assert(s.v === 0 && v.input.throttle === 0 && v.input.paused && v.visibility === 'visible-blurred', 'with the headset’s menu up: ' + JSON.stringify({ v: s.v, input: v.input }));
  const at = s.dist;
  await p.evaluate(() => window.__fakeXR.setVisibility('visible'));
  await simWait(p, 0.5);
  s = await state(p);
  v = await vrInfo(p);
  assert(s.dist === at && s.v === 0 && !v.input.paused && v.card === '', `with the menu closed, the trigger still pulled drove ${(s.dist - at).toFixed(3)} m`);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await xrFrames(p, 2);
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await simWait(p, 0.4);
  s = await state(p);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  assert(s.v > 0.5, 'let go and pulled again, the trigger does not drive');
});

await vrCheck('VR with the headset’s tracking lost: the car drives on and nothing is drawn until it is back', { config: SMALL }, async (p) => {
  await fresh(p);
  await sitDown(p);
  await hand(p, 'right', { buttons: { trigger: 0.5 } });
  await p.waitForTimeout(300);
  const read = () => p.evaluate(() => ({ drawn: window.__parking.vr.drawn, frames: window.__parking.loop.xr, dist: window.__parking.state.dist }));
  await p.evaluate(() => window.__fakeXR.loseTracking(true));
  await xrFrames(p, 2);
  const a = await read();
  await simWait(p, 0.5);
  const b = await read();
  assert(b.frames > a.frames + 3 && b.drawn === a.drawn && b.dist > a.dist + 0.05, 'without a pose: ' + JSON.stringify([a, b]));
  await p.evaluate(() => window.__fakeXR.loseTracking(false));
  await p.waitForTimeout(300);
  const c = await read();
  assert(c.drawn > b.drawn + 3, 'with the pose back, nothing is drawn: ' + JSON.stringify([b, c]));
});

await vrCheck('VR on a headset with one view and no controllers: the card asks for them, Space takes the seat and the keys drive', { config: { ...SMALL, views: 1 } }, async (p) => {
  await fresh(p);
  await p.evaluate(() => {
    window.__fakeXR.disconnect('left');
    window.__fakeXR.disconnect('right');
  });
  await enterVr(p);
  await p.waitForFunction(() => window.__parking.vr.card === 'controllers', null, POLL);
  let v = await vrInfo(p);
  assert(v.controllers === 0 && v.mirrors.length === 1 && v.drawn > 0, 'the session: ' + JSON.stringify({ controllers: v.controllers, views: v.mirrors.length, drawn: v.drawn }));
  await p.keyboard.down('ArrowUp');
  await p.waitForTimeout(300);
  await p.keyboard.up('ArrowUp');
  assert((await state(p)).dist === 0, 'a key drove the car under the card');
  await p.keyboard.press('Space');
  await p.waitForFunction(() => window.__parking.vr.card === '', null, POLL);
  v = await vrInfo(p);
  assert(v.anchor.state === 'taken' && v.state === 'on', 'Space did not take the seat: ' + JSON.stringify(v.anchor));
  await hold(p, 'ArrowUp', 500);
  assert((await waitStopped(p)).dist > 0.1, 'the keys do not drive in VR');
  // the controllers picked up later work at once
  await p.evaluate(() => {
    window.__fakeXR.connect('left');
    window.__fakeXR.connect('right');
  });
  await p.waitForFunction(() => window.__parking.vr.controllers === 2, null, POLL);
  // a controller's trigger counts once it has been seen let go
  await xrFrames(p, 2);
  const at = (await state(p)).dist;
  await hand(p, 'right', { buttons: { trigger: 1 } });
  await simWait(p, 0.4);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  assert((await waitStopped(p)).dist > at + 0.05, 'a controller picked up later does not drive');
});

await vrCheck('the switch “VR: grab the wheel” is kept on reload, stays out of the link, and off means a squeeze at the rim takes nothing', { config: SMALL }, async (p) => {
  await fresh(p);
  await p.locator('label[for="vr-grab"]').click();
  await p.waitForTimeout(600);
  assert((await p.evaluate(() => window.__parking.opts.vrGrab)) === false, 'the switch did not set the option');
  await p.reload();
  await p.waitForFunction(() => window.__parking && window.__parking.world, null, { timeout: 15000 });
  await p.waitForTimeout(400);
  const r = await p.evaluate(() => ({ opt: window.__parking.opts.vrGrab, box: document.getElementById('vr-grab').checked, stored: JSON.parse(localStorage.getItem('parking-turnaround:v1')).opts.vrGrab, hash: location.hash }));
  assert(r.opt === false && r.box === false && r.stored === false && !/grab|vr/i.test(decodeURIComponent(r.hash)), 'after the reload: ' + JSON.stringify(r));
  await sitDown(p);
  const c = await car(p);
  const top = carToXr(wheelRim(wheelFrame(c, 'left'), 0), eyeLocal(c, 'left'));
  const squeeze = async () => {
    await hand(p, 'right', { position: top, buttons: { squeeze: 0 } });
    await xrFrames(p, 3);
    const lit = (await vrInfo(p)).xr.wheel.lit;
    await hand(p, 'right', { buttons: { squeeze: 1 } });
    await xrFrames(p, 3);
    return { lit, grab: (await vrInfo(p)).input.grab };
  };
  const off = await squeeze();
  assert(!off.lit && !off.grab, 'with the switch off: ' + JSON.stringify(off));
  // and on again, from the page while the session runs
  await p.evaluate(() => document.getElementById('vr-grab').click());
  const on = await squeeze();
  assert(on.lit && on.grab, 'with the switch on again: ' + JSON.stringify(on));
});

await vrCheck('with ?vrdebug in the address the headset’s plan screen is up for the frame figures, also with the plan itself turned off', { config: SMALL, query: '?vrdebug' }, async (p) => {
  await fresh(p);
  await p.locator('label[for="fpv-map"]').click();
  await sitDown(p);
  await settled(p);
  const v = await vrInfo(p);
  const map = v.screens.find((s) => s.key === 'map');
  assert(v.debug && !(await p.evaluate(() => window.__parking.opts.map)) && map.on && map.uploads >= 1, 'the plan screen: ' + JSON.stringify(map));
  assert(v.fps > 0 || v.frames < 80, 'no frame rate after a second of frames: ' + v.fps);
});

await vrCheck('VR: the guide lines lie ahead of the car while it is driven by hand, and go while the autopilot drives', { config: { eyeWidth: 448, eyeHeight: 464 } }, async (p) => {
  await fresh(p);
  // the guides painted magenta (from the seat they are mostly seen through the bonnet,
  // blended with it), the headset's plan screen off, which would show them too, and
  // the hands down by the seat
  await p.evaluate(() => {
    document.documentElement.style.setProperty('--fwd', '#ff00ff');
    document.documentElement.style.setProperty('--rev', '#ff00ff');
    document.documentElement.setAttribute('data-theme', 'light');
  });
  if (await p.evaluate(() => window.__parking.opts.map)) await p.locator('label[for="fpv-map"]').click();
  await sitDown(p);
  for (const [side, x] of [['left', -0.3], ['right', 0.3]]) await hand(p, side, { position: [x, -0.6, 0.05] });
  const TINGED = 'r > g + 40 && b > g + 40';
  // the trigger pulled just past its dead zone: forward, at a crawl
  await hand(p, 'right', { buttons: { trigger: 0.14 } });
  await settled(p);
  const by = (await readEyes(p, null, TINGED)).map((o) => o.rest.n);
  assert(by[0] > 20 && by[1] > 20, `driven by hand, ${by.join(' and ')} px of guide line in the eyes`);
  await hand(p, 'right', { buttons: { trigger: 0 } });
  await waitStopped(p);
  const found = await p.evaluate(() => window.__parking.solve());
  assert(found.status === 'found', 'no plan: ' + JSON.stringify(found));
  await press(p, 'left', 'x');
  await p.waitForFunction(() => window.__parking.state.dist > 0.2, null, POLL);
  await xrFrames(p, 3);
  const auto = (await readEyes(p, null, TINGED)).map((o) => o.rest.n);
  assert(auto[0] === 0 && auto[1] === 0, `under the autopilot, ${auto.join(' and ')} px of guide line in the eyes`);
});

// the driver's view in both colour schemes, for visual review
for (const scheme of ['light', 'dark']) {
  const d = await open({ viewport: { width: 1360, height: 860 }, colorScheme: scheme });
  await fresh(d.page);
  await d.page.evaluate(() => window.__parking.setView('driver'));
  await hold(d.page, 'ArrowUp', 2600);
  await hold(d.page, 'ArrowLeft', 2500);
  await hold(d.page, 'ArrowUp', 1500);
  await waitStopped(d.page).catch(() => {});
  await d.page.keyboard.down('ArrowDown');
  await d.page.waitForTimeout(500);
  await shot(d.page, `desktop-${scheme}-driver-reversing`);
  await d.page.keyboard.up('ArrowDown');
  await d.ctx.close();
  const m = await open({ ...phoneOpts, colorScheme: scheme });
  await fresh(m.page);
  await m.page.evaluate(() => window.__parking.setView('driver'));
  await hold(m.page, 'ArrowUp', 2600);
  await hold(m.page, 'ArrowLeft', 1500);
  await hold(m.page, 'ArrowUp', 900);
  await waitStopped(m.page).catch(() => {});
  await shot(m.page, `phone-${scheme}-driver`);
  await m.page.setViewportSize({ width: 844, height: 390 });
  await m.page.waitForTimeout(300);
  await shot(m.page, `phone-${scheme}-driver-844x390`);
  await m.ctx.close();
}

await check('no console errors or uncaught exceptions', async () => {
  assert(errors.length === 0, `${errors.length} error(s): ${errors.slice(0, 3).join(' | ')}`);
});

await browser.close();
await server.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed` + (shots ? `, screenshots in ${shots}` : ''));
process.exit(failed.length ? 1 : 0);
