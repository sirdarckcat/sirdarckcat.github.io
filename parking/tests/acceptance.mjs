// Browser acceptance test for the parking simulator page.
//
//   node tests/acceptance.mjs [appDir] [--shots=DIR]
//
// appDir is the directory holding index.html, relative to parking/ (default
// "."). With --shots the run also saves screenshots into DIR. Exits non-zero
// when any check fails.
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
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log('PASS  ' + name);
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

async function open(contextOptions) {
  const ctx = await browser.newContext(contextOptions);
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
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
  await p.evaluate(() => window.scrollTo(0, 0));
  const cdp = await phone.ctx.newCDPSession(p);
  const st = await centre(p, 'steer');
  const fw = await centre(p, 'btn-forward');
  const a = await state(p);
  const steerPt = (dx) => ({ x: Math.round(st.x + dx), y: Math.round(st.y), id: 0 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [steerPt(0)] });
  for (let i = 1; i <= 5; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [steerPt((-st.w * 0.3 * i) / 5)] });
    await p.waitForTimeout(30);
  }
  const end = steerPt(-st.w * 0.3);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [end, { x: Math.round(fw.x), y: Math.round(fw.y), id: 1 }] });
  await p.waitForTimeout(1200);
  const mid = await state(p);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [end] });
  await p.waitForTimeout(700);
  const b = await state(p);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await p.waitForTimeout(300);
  const c = await state(p);
  assert(mid.steer > 0.08, `steer = ${mid.steer.toFixed(3)} while a thumb held the slider left`);
  assert(mid.dist > a.dist + 0.1, 'the car did not move while a second thumb held Forward');
  assert(b.v === 0, 'the car kept moving after the Forward thumb lifted');
  assert(Math.abs(c.steer - b.steer) < 0.02, 'steering changed when the thumb lifted');
});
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
