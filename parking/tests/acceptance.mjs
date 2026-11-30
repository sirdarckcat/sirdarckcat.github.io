// Browser acceptance test for the parking simulator page.
//
//   node tests/acceptance.mjs [appDir] [--shots=DIR] [--times]
//
// appDir is the directory holding index.html, relative to parking/ (default
// "."). With --shots the run also saves screenshots into DIR; with --times
// each check prints how long it took. Exits non-zero when any check fails.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';
import * as S from '../sim.js';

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
async function check(name, fn) {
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

await check('no console errors or uncaught exceptions', async () => {
  assert(errors.length === 0, `${errors.length} error(s): ${errors.slice(0, 3).join(' | ')}`);
});

await browser.close();
await server.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed` + (shots ? `, screenshots in ${shots}` : ''));
process.exit(failed.length ? 1 : 0);
