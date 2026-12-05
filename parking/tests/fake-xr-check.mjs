// A check of fake-xr.js itself, the stand-in headset of the browser tests,
// against a tiny page of its own (fake-xr-check.html: coloured boxes at known
// places). Everything in VR is tested through the stand-in, so it has to be
// right first. Usage: node parking/tests/fake-xr-check.mjs [dir for captures]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] || '';
if (out) fs.mkdirSync(out, { recursive: true });
const FAKE = path.join(here, 'fake-xr.js');
const server = await startServer(here);
const browser = await chromium.launch();
let pass = 0;
let failed = 0;
const ok = (cond, label, detail = '') => {
  if (cond) pass++;
  else failed++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${cond || !detail ? '' : '  -> ' + detail}`);
};

// Where a point lands in an eye's picture, worked out here on its own (plain
// trigonometry, no matrices), to check the fake's poses and projections.
const RAD = Math.PI / 180;
function expectUV(eye, point, head = {}) {
  const p = head.position || [0, 0, 0];
  const yaw = head.yaw || 0;
  const pitch = head.pitch || 0;
  const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const up = [Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), Math.cos(yaw) * Math.sin(pitch)];
  const fwd = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const side = eye === 'left' ? -0.0315 : 0.0315;
  const e = [p[0] + side * right[0], p[1] + side * right[1], p[2] + side * right[2]];
  const d = [point[0] - e[0], point[1] - e[1], point[2] - e[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = dot(d, fwd);
  const tx = dot(d, right) / z;
  const ty = dot(d, up) / z;
  const l = eye === 'left' ? -Math.tan(52 * RAD) : -Math.tan(44 * RAD);
  const r = eye === 'left' ? Math.tan(44 * RAD) : Math.tan(52 * RAD);
  return [(tx - l) / (r - l), (ty + Math.tan(50 * RAD)) / (Math.tan(48 * RAD) + Math.tan(50 * RAD))];
}
const isRed = (c) => c[0] > 200 && c[1] < 60 && c[2] < 60;
const isGreen = (c) => c[1] > 200 && c[0] < 60 && c[2] < 60;
const isBlue = (c) => c[2] > 200 && c[0] < 60 && c[1] < 60;
const isWhite = (c) => c[0] > 200 && c[1] > 200 && c[2] > 200;
const RED = [0.5, 0, -2];
const GREEN = [-0.5, 0, -2];
const BLUE = [0, 0.6, -3];

async function open(gl, { config, query = '' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 500, height: 400 } });
  await ctx.addInitScript({ path: FAKE });
  if (config) await ctx.addInitScript((c) => window.__fakeXR.config(c), config);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${server.url}/fake-xr-check.html?gl=${gl}${query}`);
  await page.waitForFunction(() => window.__t && window.__t.ready, null, POLL);
  return { ctx, page, errors };
}
const T = (page) => page.evaluate(() => { const { gl, lastFrame, lastView, keptMatrix, ...rest } = window.__t; return JSON.parse(JSON.stringify(rest)); });
const X = (page, fn, arg) => page.evaluate(fn, arg);
const px = (page, eye, uv) => page.evaluate(([e, u, v]) => window.__fakeXR.readPixel(e, u, v), [eye, uv[0], uv[1]]);
// polled on a timer: the default polls on the window's animation frames, which wait during a session
const POLL = { polling: 30 };
const frames = (page, n) => page.waitForFunction((k) => window.__t.frames >= k, n, POLL);
const settle = async (page) => { const f = (await T(page)).frames; await frames(page, f + 3); };
async function save(page, name) {
  const cap = await X(page, () => window.__fakeXR.capture());
  if (out) fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(cap.both.split(',')[1], 'base64'));
  return cap;
}

for (const gl of [2, 1]) {
  const tag = `webgl${gl}`;
  console.log(`\n--- ${tag}`);
  {
    const { ctx, page, errors } = await open(gl);
    ok((await X(page, () => navigator.xr.isSessionSupported('immersive-vr'))) === true, `${tag}: immersive-vr is supported`);
    ok((await X(page, () => navigator.xr.isSessionSupported('immersive-ar'))) === false, `${tag}: immersive-ar is not`);
    // no press yet: the request must be refused
    ok((await X(page, () => window.__t.noGesture())) === 'SecurityError', `${tag}: no session without a user's press`);
    const ticks0 = (await T(page)).winTicks;
    await page.waitForTimeout(200);
    ok((await T(page)).winTicks > ticks0, `${tag}: the window loop runs before a session`);

    await page.click('#enter');
    await frames(page, 3);
    let t = await T(page);
    let s = await X(page, () => ({ ...window.__fakeXR.stats, pulses: window.__fakeXR.stats.pulses.length }));
    ok(t.error === null, `${tag}: session started`, t.error);
    ok(t.sourcesAtStart === 0 && t.changes >= 1 && t.inputs.length === 2, `${tag}: controllers turn up after the start, with an event`, JSON.stringify([t.sourcesAtStart, t.changes, t.inputs.length]));
    ok(t.nearAfterCall === 0.1 && Math.abs(t.nearInFrame - 0.05) < 1e-9, `${tag}: updateRenderState takes effect at the next frame`, `${t.nearAfterCall} then ${t.nearInFrame}`);
    ok(t.views === 2, `${tag}: two views`);
    ok(t.stencilBits === 8, `${tag}: the layer has stencil when asked`, String(t.stencilBits));
    ok(s.drawsLayer > 0 && s.drawsCanvas === 0 && s.drawsOther === 0, `${tag}: draws go to the layer's framebuffer only`, JSON.stringify([s.drawsLayer, s.drawsCanvas, s.drawsOther]));
    ok(s.drawsLeft > 0 && s.drawsLeft === s.drawsRight && s.drawsOddViewport === 0, `${tag}: each eye's viewport gets the same draws`, JSON.stringify([s.drawsLeft, s.drawsRight, s.drawsOddViewport]));
    ok(s.clearsLayer >= 1 && s.drawsOutsideFrame === 0, `${tag}: clears counted, nothing outside a frame`);
    ok(s.last && s.last.left === 5 && s.last.right === 5, `${tag}: five boxes per eye in the latest frame`, JSON.stringify(s.last));

    // where the boxes are, from plain trigonometry
    for (const eye of ['left', 'right']) {
      ok(isRed(await px(page, eye, expectUV(eye, RED))), `${tag}: red box where expected in the ${eye} eye`);
      ok(isGreen(await px(page, eye, expectUV(eye, GREEN))), `${tag}: green box where expected in the ${eye} eye`);
      ok(isBlue(await px(page, eye, expectUV(eye, BLUE))), `${tag}: blue box where expected in the ${eye} eye`);
    }
    const uL = expectUV('left', RED);
    const uR = expectUV('right', RED);
    ok(uL[0] - uR[0] > 0.1 && !isRed(await px(page, 'right', uL)) && !isRed(await px(page, 'left', uR)), `${tag}: the eyes differ by the parallax`, `${uL[0].toFixed(3)} vs ${uR[0].toFixed(3)}`);
    ok(isRed(await px(page, 'left', expectUV('left', RED))) && expectUV('left', RED)[0] > 0.6 && expectUV('left', GREEN)[0] < 0.5, `${tag}: red is on the right, green on the left`);
    await save(page, `${tag}-ahead`);

    // the head moves right: the picture moves left
    let head = { position: [0.3, 0, 0] };
    await X(page, (h) => window.__fakeXR.setHead(h), head);
    await settle(page);
    const moved = expectUV('left', RED, head);
    ok(moved[0] < uL[0] - 0.05 && isRed(await px(page, 'left', moved)) && !isRed(await px(page, 'left', uL)), `${tag}: head to the right moves the picture left`);
    // the head turns left: the picture moves right
    head = { position: [0, 0, 0], yaw: 20 * RAD };
    await X(page, (h) => window.__fakeXR.setHead(h), head);
    await settle(page);
    const turned = expectUV('left', RED, head);
    ok(turned[0] > uL[0] + 0.1 && isRed(await px(page, 'left', turned)), `${tag}: head turned left moves the picture right`, turned.map((v) => v.toFixed(3)).join());
    await save(page, `${tag}-yaw-left`);
    // the head looks up: the picture moves down
    head = { position: [0, 0, 0], pitch: 10 * RAD };
    await X(page, (h) => window.__fakeXR.setHead(h), head);
    await settle(page);
    const tilted = expectUV('left', RED, head);
    ok(tilted[1] < uL[1] - 0.05 && isRed(await px(page, 'left', tilted)), `${tag}: looking up moves the picture down`);
    // all three at once
    head = { position: [0.1, -0.05, 0.2], yaw: -15 * RAD, pitch: -8 * RAD };
    await X(page, (h) => window.__fakeXR.setHead(h), head);
    await settle(page);
    ok(isGreen(await px(page, 'right', expectUV('right', GREEN, head))) && isBlue(await px(page, 'left', expectUV('left', BLUE, head))), `${tag}: a moved, turned and tilted head matches the trigonometry`);
    await X(page, () => window.__fakeXR.setHead({ position: [0, 0, 0], yaw: 0, pitch: 0 }));

    // controllers
    await X(page, () => window.__fakeXR.setController('right', { position: [0.3, 0, -1], buttons: { trigger: 0.8, a: true }, stick: [-0.5, 0.25] }));
    await X(page, () => window.__fakeXR.setController('left', { position: [-0.3, 0.2, -1], buttons: { squeeze: 1, y: true } }));
    await settle(page);
    t = await T(page);
    const R = t.inputs.find((i) => i.hand === 'right');
    const L = t.inputs.find((i) => i.hand === 'left');
    ok(R && R.mapping === 'xr-standard' && Math.abs(R.values[0] - 0.8) < 1e-6 && R.pressed[0] && R.pressed[4] && !R.pressed[5] && R.axes[2] === -0.5 && R.axes[3] === 0.25, `${tag}: right controller's trigger, A and stick reach the page`, JSON.stringify(R));
    ok(L && L.pressed[1] && L.pressed[5] && !L.pressed[0] && Math.abs(L.at[0] + 0.3) < 1e-6 && Math.abs(L.at[1] - 0.2) < 1e-6, `${tag}: left controller's squeeze, Y and pose reach the page`, JSON.stringify(L));
    ok(isWhite(await px(page, 'left', expectUV('left', [0.3, 0, -1]))) && isWhite(await px(page, 'right', expectUV('right', [-0.3, 0.2, -1]))), `${tag}: the controllers are drawn where they are`);
    await save(page, `${tag}-controllers`);
    await X(page, () => window.__fakeXR.setController('right', { buttons: { trigger: 0 } }));
    await X(page, () => window.__fakeXR.setController('left', { buttons: { squeeze: 0 } }));
    await settle(page);
    t = await T(page);
    ok(['selectstart:right', 'select:right', 'selectend:right', 'squeezestart:left', 'squeeze:left', 'squeezeend:left'].every((e) => t.selects.includes(e)), `${tag}: select and squeeze events at press and release`, t.selects.join());
    await X(page, () => window.__t.pulse());
    ok((await X(page, () => window.__fakeXR.stats.pulses.length)) === 2, `${tag}: haptic pulses are recorded`);
    await X(page, () => window.__fakeXR.disconnect('left'));
    await settle(page);
    t = await T(page);
    ok(t.inputs.length === 1 && t.inputs[0].hand === 'right' && t.changes >= 2, `${tag}: a controller that goes away leaves the list, with an event`);
    await X(page, () => window.__fakeXR.connect('left'));

    // the window's own loop waits
    const held0 = (await T(page)).winTicks;
    await page.waitForTimeout(250);
    t = await T(page);
    ok(t.winTicks === held0 && (await X(page, () => window.__fakeXR.stats.windowRafHeld)) >= 1, `${tag}: the window loop is held during the session`, `${held0} -> ${t.winTicks}`);

    // tracking lost, visibility
    await X(page, () => window.__fakeXR.loseTracking(true));
    await settle(page);
    ok((await T(page)).nullPoses > 0, `${tag}: no viewer pose while tracking is lost`);
    await X(page, () => window.__fakeXR.loseTracking(false));
    await X(page, () => window.__fakeXR.setVisibility('visible-blurred'));
    await settle(page);
    t = await T(page);
    ok(t.gripNull > 0 && t.visChanges === 1, `${tag}: no controller poses while blurred, frames go on`);
    await X(page, () => window.__fakeXR.setVisibility('hidden'));
    await page.waitForTimeout(60);
    const f0 = (await T(page)).frames;
    await page.waitForTimeout(200);
    ok((await T(page)).frames === f0, `${tag}: no frames while hidden`);
    await X(page, () => window.__fakeXR.setVisibility('visible'));
    await settle(page);
    await X(page, () => window.__fakeXR.emitReset());
    ok((await T(page)).resets === 1, `${tag}: the reference space's reset reaches the page`);

    // stale objects
    ok((await X(page, () => window.__t.staleFrame())) === 'InvalidStateError', `${tag}: a frame used after its callback throws`);
    ok((await X(page, () => window.__t.staleView())) === 'InvalidStateError', `${tag}: a view used after its frame throws`);
    ok(await X(page, () => window.__t.checkBindings()), `${tag}: capture and readPixel leave the bindings alone`);

    // ending, both ways
    await X(page, () => window.__t.end());
    await page.waitForFunction(() => window.__t.ends === 1, null, POLL);
    const after = (await T(page)).winTicks;
    await page.waitForTimeout(200);
    t = await T(page);
    ok(t.winTicks > after, `${tag}: the window loop resumes after the session`);
    const fEnd = t.frames;
    await page.waitForTimeout(150);
    ok((await T(page)).frames === fEnd && t.ends === 1, `${tag}: end() fires end once, and frames stop`);
    await page.click('#enter');
    await frames(page, fEnd + 3);
    await X(page, () => window.__fakeXR.endSession());
    await page.waitForFunction(() => window.__t.ends === 2, null, POLL);
    s = await X(page, () => window.__fakeXR.stats);
    ok(s.sessionsStarted === 2 && s.sessionsEnded === 2, `${tag}: a second session, ended from the headset's side`);
    ok(s.stateWarnings.length === 0, `${tag}: a tidy page gets no state warnings`, s.stateWarnings.join());
    ok(errors.length === 0 && s.errors.length === 0, `${tag}: no errors`, errors.concat(s.errors).join(' | '));
    await ctx.close();
  }
  {
    // the page leaves an awkward GL state after each frame: the clear between
    // frames must not change it, and the fake notes it
    const { ctx, page } = await open(gl, { query: '&dirty=1' });
    await page.click('#enter');
    await frames(page, 6);
    const t = await T(page);
    const s = await X(page, () => window.__fakeXR.stats);
    ok(t.stateOK === true, `${tag}: the clear before a frame leaves the page's GL state alone`);
    ok(s.stateWarnings.length === 4, `${tag}: state left set is noted`, s.stateWarnings.join(', '));
    ok(isRed(await px(page, 'left', expectUV('left', RED))), `${tag}: and the picture is still drawn`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open(gl, { config: { stencil: false } });
    await page.click('#enter');
    await frames(page, 2);
    ok((await T(page)).stencilBits === 0, `${tag}: no stencil bits when the headset gives none`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open(gl, { config: { manual: true } });
    await page.click('#enter');
    await page.waitForFunction(() => window.__fakeXR.state().queued === 1, null, POLL);
    await page.waitForTimeout(150);
    ok((await T(page)).frames === 0, `${tag}: stepping by hand: no frames on their own`);
    const ran = await X(page, () => window.__fakeXR.step(5, 10));
    const t = await T(page);
    const gaps = t.times.slice(1).map((v, i) => v - t.times[i]);
    ok(ran === 5 && t.frames === 5 && gaps.every((g) => Math.abs(g - 10) < 1e-6), `${tag}: step(5, 10) gives five frames 10 ms apart`, JSON.stringify(gaps));
    await ctx.close();
  }
  {
    const { ctx, page } = await open(gl);
    await page.click('#enter-nolayer');
    await page.waitForFunction(() => window.__fakeXR.state().queued === 1, null, POLL);
    await page.waitForTimeout(200);
    const s = await X(page, () => window.__fakeXR.stats);
    ok((await T(page)).frames === 0 && s.framesWithoutLayer > 0, `${tag}: no frames until a layer is set`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open(gl);
    await page.click('#enter-nocompat');
    await page.waitForFunction(() => window.__t.layerError !== null, null, POLL);
    ok((await T(page)).layerError === 'InvalidStateError', `${tag}: a layer needs an XR compatible context`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open(gl, { config: { views: 1 } });
    await page.click('#enter');
    await frames(page, 2);
    const cap = await X(page, () => window.__fakeXR.capture());
    ok((await T(page)).views === 1 && cap.right === null && cap.width === 672, `${tag}: a single view when the headset has one`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open(gl, { config: { rejectSession: true } });
    await page.click('#enter');
    await page.waitForFunction(() => window.__t.error !== null, null, POLL);
    ok((await T(page)).error.startsWith('NotSupportedError'), `${tag}: a refused session rejects`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open(gl, { config: { supported: false } });
    ok((await X(page, () => navigator.xr.isSessionSupported('immersive-vr'))) === false, `${tag}: unsupported says so`);
    await ctx.close();
    const b = await open(gl, { config: { supportError: true } });
    ok((await X(b.page, () => navigator.xr.isSessionSupported('immersive-vr').then(() => 'resolved', (e) => e.name))) === 'SecurityError', `${tag}: a blocked check rejects`);
    await b.ctx.close();
  }
  {
    // the document counts as hidden while the session shows
    const { ctx, page } = await open(gl, { config: { hideDocument: true } });
    await page.click('#enter');
    await frames(page, 3);
    const during = await X(page, () => [document.hidden, document.visibilityState]);
    await X(page, () => { window.__t.meddle = true; });
    await settle(page);
    const s = await X(page, () => window.__fakeXR.stats);
    ok(s.layerMeddled === 2 && (await T(page)).meddled === null && isRed(await px(page, 'left', expectUV('left', RED))), `${tag}: the layer's attachments cannot be read or deleted, and that is counted`, String(s.layerMeddled));
    await X(page, () => window.__fakeXR.endSession());
    await page.waitForFunction(() => window.__t.ends === 1, null, POLL);
    const t = await T(page);
    ok(during[0] === true && during[1] === 'hidden' && t.docEvents.join() === 'hidden:true,blur,visible:false,focus' && (await X(page, () => document.hidden)) === false, `${tag}: the document can count as hidden during the session`, t.docEvents.join());
    await ctx.close();
  }
  {
    // matrices kept past their frame are spoiled; a GL error in a frame is found
    const { ctx, page } = await open(gl);
    await page.click('#enter');
    await frames(page, 3);
    ok((await X(page, () => window.__t.keptNaN())).every(Boolean), `${tag}: matrices kept from an earlier frame are spoiled`);
    ok(isRed(await px(page, 'left', expectUV('left', RED))), `${tag}: ... while fresh ones draw the picture`);
    let s = await X(page, () => window.__fakeXR.stats);
    ok(s.glErrors.length === 0 && s.clearsWipe === 0, `${tag}: no GL errors or wiping clears from a tidy page`, s.glErrors.join());
    await X(page, () => { window.__t.glError = true; });
    await settle(page);
    s = await X(page, () => window.__fakeXR.stats);
    ok(s.glErrors.length === 1 && s.glErrors[0].startsWith('0x500'), `${tag}: a GL error in a frame is recorded`, s.glErrors.join());
    await ctx.close();
  }
  {
    // a clear for each eye without scissor wipes the eye drawn first
    const { ctx, page } = await open(gl, { query: '&wipe=1' });
    await page.click('#enter');
    await frames(page, 3);
    const s = await X(page, () => window.__fakeXR.stats);
    ok(s.clearsWipe > 0 && !isRed(await px(page, 'left', expectUV('left', RED))) && isRed(await px(page, 'right', expectUV('right', RED))), `${tag}: a whole-layer clear per eye wipes the first eye, and is counted`, String(s.clearsWipe));
    await ctx.close();
  }
  {
    const a = await open(gl, { config: { compatible: 'reject' } });
    ok((await X(a.page, () => window.__t.tryCompat())).result === 'InvalidStateError', `${tag}: makeXRCompatible can refuse`);
    await a.ctx.close();
    const b = await open(gl, { config: { compatible: 'slow' } });
    const slow = await X(b.page, () => window.__t.tryCompat());
    ok(slow.result === 'resolved' && slow.ms >= 280, `${tag}: makeXRCompatible can be slow`, JSON.stringify(slow));
    await b.ctx.close();
    const c = await open(gl, { config: { compatible: 'lose' } });
    const lost = await X(c.page, () => window.__t.tryCompat());
    ok(lost.result === 'AbortError' && lost.seen.join() === 'lost' && lost.lostLater, `${tag}: a context lost for the headset and not asked back fails the call`, JSON.stringify(lost));
    await c.ctx.close();
    const d = await open(gl, { config: { compatible: 'lose' }, query: '&keep=1' });
    const kept = await X(d.page, () => window.__t.tryCompat());
    ok(kept.result === 'resolved' && kept.lostAtSettle && !kept.lostLater && kept.seen.join() === 'lost,restored', `${tag}: ... asked back, it is restored, the call settling before the page hears of it`, JSON.stringify(kept));
    await d.ctx.close();
  }
  {
    // PC VR: the window loop keeps running
    const { ctx, page } = await open(gl, { config: { holdWindowLoop: false } });
    await page.click('#enter');
    await frames(page, 3);
    const a = (await T(page)).winTicks;
    await page.waitForTimeout(200);
    ok((await T(page)).winTicks > a, `${tag}: the window loop runs on when told to (PC VR)`);
    await ctx.close();
  }
}

await browser.close();
await server.close();
console.log(`\n${pass} passed, ${failed} failed${out ? '; captures in ' + out : ''}`);
process.exit(failed ? 1 : 0);
