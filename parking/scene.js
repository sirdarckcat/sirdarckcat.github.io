// The plan view. Two layers are cached off-screen: the static plan (floor,
// walls, markings, obstacles, dimensions) and the path driven so far. The
// live layer (solver plan, guide lines, car) goes on top of them.
//
// Everything is laid out in plan coordinates with the door at the bottom.
// With the door on the left the same drawing is turned a quarter clockwise;
// only the lettering and the scale bar are set upright again.
import { DEG, clamp, collides, stepPose, wheelAngles } from './sim.js';
import { beepPattern, sensorLayout } from './sensors.js';
import { fmt, fmtLength } from './util.js';

const WALL = 0.2; // drawn thickness of the garage walls, metres
const KERB = 0.08; // and of the lane edges
const GUIDE_MAX = 8; // longest guide line, metres
const GUIDE_STEP = 0.02; // farthest a body point moves between two checks along a guide
const RUN_POSES = 128;
const TRAIL_STEP = 0.04; // metres between two samples of the driven path
const TRAIL_MAX = 2e6; // samples kept; the trail ends there
const MAX_PIXELS = 8e6; // per layer
const KEEP_CLEAR = 6; // px between the plan and the page's buttons in its corner

const COLOURS = [
  'ground', 'floor', 'lane', 'grid', 'grid-strong', 'wall', 'kerb', 'dim', 'paint',
  'car', 'car-roof', 'car-edge', 'glass', 'tyre', 'headlight', 'taillight', 'glint',
  'obstacle', 'obstacle-edge', 'fwd', 'rev', 'ok', 'warn', 'contact', 'ink', 'panel', 'shadow',
];

const camel = (name) => name.replace(/-(\w)/g, (_, c) => c.toUpperCase());

function withAlpha(colour, a) {
  const m = /^#([0-9a-f]{6})$/i.exec(colour);
  if (!m) return colour;
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function roundRect(g, x, y, w, h, r) {
  const q = Math.max(0, Math.min(r, w / 2, h / 2));
  g.moveTo(x + q, y);
  g.arcTo(x + w, y, x + w, y + h, q);
  g.arcTo(x + w, y + h, x, y + h, q);
  g.arcTo(x, y + h, x, y, q);
  g.arcTo(x, y, x + w, y, q);
  g.closePath();
}

function newRun() {
  return { len: 0, hit: false, soft: false, n: 0, steer: 0, x: new Float64Array(RUN_POSES + 1), y: new Float64Array(RUN_POSES + 1), th: new Float64Array(RUN_POSES + 1) };
}

// redraw() is called when the scene has to be painted again right away
// (after a resize the canvas is blank until then).
export function createScene(canvas, redraw) {
  const ctx = canvas.getContext('2d');
  const layer = document.createElement('canvas');
  const lctx = layer.getContext('2d');
  const tlayer = document.createElement('canvas');
  const tctx = tlayer.getContext('2d');
  const C = {};
  const F = { ui: 'sans-serif', num: 'monospace' };
  // cw, ch: the canvas in CSS px. w, h: the same seen from the plan, so
  // swapped while the plan lies on its side.
  const view = { cw: 0, ch: 0, w: 0, h: 0, dpr: 1, s: 40, ox: 0, oy: 0, rot: false };
  const runs = { fwd: newRun(), rev: newRun() };
  const runAt = { x: NaN, y: NaN, th: NaN, steer: NaN };
  const trail = { n: 0, x: new Float32Array(2048), y: new Float32Array(2048), runs: [], lx: 0, ly: 0, dirty: false };
  let world = null;
  let car = null;
  let sensors = null; // the parking sensors of this car
  // Ways the page's buttons can take the screen's top-right corner, [{ w, h }]
  // in CSS px; the plan keeps clear the one that leaves it largest.
  let reserves = [];
  let reserveIndex = -1;
  let showGrid = true;
  let showDims = true; // dimension lines; dropped on a very small canvas, where only the scale bar stays
  let staticDirty = true;
  let plan = null;
  let barPatch = -1; // which patch beside the lane holds the scale bar
  let laneLabelPatch = -1; // and which the lane's lettering
  let doorLabelOver = 0; // px the door's dimension reaches past the lane on either side
  const tags = []; // labels of this frame, drawn last so nothing covers them
  let tagCount = 0;

  const X = (x) => view.ox + x * view.s;
  const Y = (y) => view.oy - y * view.s;

  // ------------------------------------------------------------ set-up

  function readTheme() {
    const cs = getComputedStyle(document.documentElement);
    for (const name of COLOURS) C[camel(name)] = cs.getPropertyValue('--' + name).trim() || '#888888';
    C.beam = parseFloat(cs.getPropertyValue('--beam')) || 0;
    C.sweep = parseFloat(cs.getPropertyValue('--sweep')) || 0.13;
    F.ui = cs.getPropertyValue('--font-ui').trim() || 'sans-serif';
    F.num = cs.getPropertyValue('--font-num').trim() || 'monospace';
    staticDirty = true;
    trail.dirty = true;
  }

  // Plan coordinates on a context: upright, or turned a quarter clockwise.
  function planFrame(g) {
    const d = view.dpr;
    if (view.rot) g.setTransform(0, d, -d, 0, view.cw * d, 0);
    else g.setTransform(d, 0, 0, d, 0, 0);
  }

  function screenFrame(g) {
    g.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  }

  // A rectangle of the plan as it lies on the screen.
  function toScreen(r) {
    return view.rot ? { x: view.cw - r.y1, y: r.x0, w: r.y1 - r.y0, h: r.x1 - r.x0 } : { x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 };
  }

  // Text centred on a plan point. `turn` is how it reads on the screen:
  // 0 level, -PI / 2 upwards.
  function label(g, text, x, y, turn = 0) {
    const a = turn - (view.rot ? Math.PI / 2 : 0);
    if (!a) {
      g.fillText(text, x, y);
      return;
    }
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.fillText(text, 0, 0);
    g.restore();
  }

  // Lettering along a dimension line; `upward` lines run up the plan.
  const dimText = (g, text, x, y, upward) => label(g, text, x, y, upward !== view.rot ? -Math.PI / 2 : 0);

  // A corner kept for the page's buttons, in plan coordinates: the top right
  // of the screen, which is the plan's top left while it lies on its side.
  function reservedPlan(r) {
    if (!(r.w > 0 && r.h > 0)) return null;
    if (view.rot) return { x0: 0, x1: r.h, y0: 0, y1: r.w };
    return { x0: view.w - r.w, x1: view.w, y0: 0, y1: r.h };
  }

  // A rectangle on the screen cut clear of the page's buttons (the corner the
  // plan keeps for them): below them or beside them, whichever leaves more.
  // fit() keeps the plan itself clear; the bare ground beside the lane, where
  // the scale bar and the success note go, may still run under them.
  function clearOfTools(r) {
    const k = reserves[reserveIndex];
    if (!k || !(k.w > 0 && k.h > 0)) return r;
    const x0 = view.cw - k.w - KEEP_CLEAR;
    const y1 = k.h + KEEP_CLEAR;
    if (r.x >= view.cw || r.x + r.w <= x0 || r.y >= y1 || r.y + r.h <= 0) return r;
    const below = { ...r, y: y1, h: r.y + r.h - y1 };
    const beside = { ...r, w: x0 - r.x };
    const area = (q) => Math.max(0, q.w) * Math.max(0, q.h);
    return area(below) >= area(beside) ? below : beside;
  }

  function fit() {
    if (!world || !view.w) return;
    const g = world.garage;
    showDims = showGrid && Math.min(view.w, view.h) >= 200;
    const base = showDims ? { l: 34, r: 14, t: 34, b: 34 } : { l: 14, r: 14, t: 14, b: 18 };
    const wM = g.width + 2 * WALL;
    const hM = g.depth + world.laneLen + WALL;
    const place = (pad) => {
      const availW = Math.max(40, view.w - pad.l - pad.r);
      const availH = Math.max(40, view.h - pad.t - pad.b);
      const s = Math.min(availW / wM, availH / hM, 150);
      return { s, ox: Math.round(pad.l + (availW - wM * s) / 2 + (g.width / 2 + WALL) * s), oy: Math.round(pad.t + (availH - hM * s) / 2 + (g.depth + WALL) * s) };
    };
    // what is drawn of the plan: the garage with its walls, the lane, and the
    // dimension lines along the top, the left and under the lane
    const dims = showDims ? 28 : 4;
    const content = (p) => {
      const t = Math.max(3, WALL * p.s);
      return { x0: p.ox - (g.width / 2) * p.s - t - dims, x1: p.ox + (g.width / 2) * p.s + t + 4, y0: p.oy - g.depth * p.s - t - dims, y1: p.oy + world.laneLen * p.s + dims };
    };
    // how far a side of the plan has to give way to clear the corner; 0 when clear
    const over = (p, R, side) => {
      const c = content(p);
      if (c.x1 <= R.x0 - KEEP_CLEAR || c.x0 >= R.x1 + KEEP_CLEAR || c.y0 >= R.y1 + KEEP_CLEAR || c.y1 <= R.y0 - KEEP_CLEAR) return 0;
      if (side === 't') return R.y1 + KEEP_CLEAR - c.y0;
      if (side === 'r') return c.x1 - (R.x0 - KEEP_CLEAR);
      return R.x1 + KEEP_CLEAR - c.x0;
    };
    const free = place(base);
    // the plan moves down from a corner, or away from it sideways, whichever
    // leaves it larger; null when neither clears it
    const around = (R) => {
      if (!R || over(free, R, 't') <= 0) return free;
      let found = null;
      for (const side of ['t', R.x0 > 0 ? 'r' : 'l']) {
        const pad = { ...base };
        let p = free;
        for (let i = 0; i < 12; i++) {
          const d = over(p, R, side);
          if (d <= 0) break;
          pad[side] += Math.ceil(d);
          p = place(pad);
        }
        if (over(p, R, side) <= 0 && (!found || p.s > found.s + 1e-9)) found = p;
      }
      return found;
    };
    // the first way is preferred, unless a later one leaves the plan larger by a step worth seeing
    let best = null;
    reserveIndex = reserves.length ? 0 : -1;
    reserves.forEach((r, i) => {
      const p = around(reservedPlan(r));
      if (p && (!best || p.s > best.s * 1.02)) {
        best = p;
        reserveIndex = i;
      }
    });
    // too small a canvas to keep any corner clear: the plan as it is
    if (!best) best = free;
    view.s = best.s;
    view.ox = best.ox;
    view.oy = best.oy;
    staticDirty = true;
    trail.dirty = true;
    runAt.x = NaN;
  }

  // The canvas takes whole CSS pixels of its frame, so its bitmap is never
  // stretched; a sliver of the frame's ground colour may show at the edge.
  const frame = canvas.parentElement;
  const room = { w: 0, h: 0 };

  function resize() {
    if (!room.w || !room.h) return; // not laid out yet
    const w = Math.max(1, Math.floor(room.w));
    const h = Math.max(1, Math.floor(room.h));
    let dpr = Math.min(window.devicePixelRatio || 1, 3);
    while (dpr > 1 && w * h * dpr * dpr > MAX_PIXELS) dpr -= 0.25;
    if (w === view.cw && h === view.ch && dpr === view.dpr) return;
    view.cw = w;
    view.ch = h;
    view.dpr = dpr;
    view.w = view.rot ? h : w;
    view.h = view.rot ? w : h;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    for (const c of [canvas, layer, tlayer]) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    fit();
    redraw();
  }

  function setWorld(nextWorld, nextCar) {
    world = nextWorld;
    car = nextCar;
    sensors = sensorLayout(car);
    fit();
  }

  // The ways the page's buttons can take the top-right corner of the canvas,
  // [{ w, h }] in CSS px, the preferred first. The plan keeps clear the one
  // that leaves it largest; reserveChoice() says which (-1 with none).
  function setReserve(list) {
    const next = (Array.isArray(list) ? list : [list]).filter(Boolean).map((r) => ({ w: Math.max(0, Math.ceil(r.w || 0)), h: Math.max(0, Math.ceil(r.h || 0)) }));
    if (next.length === reserves.length && next.every((r, i) => r.w === reserves[i].w && r.h === reserves[i].h)) return false;
    reserves = next;
    fit();
    return true;
  }

  const reserveChoice = () => reserveIndex;

  function setGrid(on) {
    showGrid = !!on;
    fit();
  }

  // 'left' lays the plan on its side, door to the left; anything else stands it up.
  function setOrient(orient) {
    const rot = orient === 'left';
    if (rot === view.rot) return;
    view.rot = rot;
    view.w = rot ? view.ch : view.cw;
    view.h = rot ? view.cw : view.ch;
    fit();
  }

  // ------------------------------------------------------- static layer

  // The two patches of bare ground beside the lane, in plan coordinates.
  function patches() {
    const t = Math.max(3, WALL * view.s);
    const k = Math.max(2, KERB * view.s);
    const top = Y(0) + t;
    return [
      { x0: 0, x1: X(world.door.x0) - k, y0: top, y1: view.h },
      { x0: X(world.door.x1) + k, x1: view.w, y0: top, y1: view.h },
    ];
  }

  function drawStatic() {
    staticDirty = false;
    const g = lctx;
    const s = view.s;
    const G = world.garage;
    const hw = G.width / 2;
    const d = world.door;
    planFrame(g);
    g.fillStyle = C.ground;
    g.fillRect(0, 0, view.w, view.h);

    const xL = X(-hw);
    const xR = X(hw);
    const yTop = Y(G.depth);
    const y0 = Y(0);
    const dL = X(d.x0);
    const dR = X(d.x1);
    const yEnd = Y(-world.laneLen);
    const t = Math.max(3, WALL * s);
    const k = Math.max(2, KERB * s);

    // lane: an asphalt strip that runs on a little past its end line
    const fade = g.createLinearGradient(0, yEnd, 0, yEnd + 10);
    fade.addColorStop(0, C.lane);
    fade.addColorStop(1, C.ground);
    g.fillStyle = fade;
    g.fillRect(dL, yEnd, dR - dL, 10);
    g.fillStyle = C.lane;
    g.fillRect(dL, y0, dR - dL, yEnd - y0);
    g.fillStyle = C.floor;
    g.fillRect(xL, yTop, xR - xL, y0 - yTop);

    if (showGrid) {
      const step = s >= 14 ? 1 : 5;
      g.save();
      g.beginPath();
      g.rect(xL, yTop, xR - xL, y0 - yTop);
      g.rect(dL, y0, dR - dL, yEnd - y0);
      g.clip();
      g.lineWidth = 1;
      for (let pass = 0; pass < 2; pass++) {
        g.strokeStyle = pass ? C.gridStrong : C.grid;
        g.beginPath();
        for (let i = step; i < G.width; i += step) {
          if ((i % 5 === 0) !== !!pass) continue;
          const x = Math.round(xL + i * s) + 0.5;
          g.moveTo(x, yTop);
          g.lineTo(x, yEnd);
        }
        for (let j = -Math.floor(world.laneLen / step) * step; j < G.depth; j += step) {
          if (j === 0 || (j % 5 === 0) !== !!pass) continue;
          const y = Math.round(y0 - j * s) + 0.5;
          g.moveTo(xL, y);
          g.lineTo(xR, y);
        }
        g.stroke();
      }
      g.restore();
    }

    // floor paint: a two-way arrow behind the start, a hazard line on the door line
    {
      const cx = X(d.cx);
      const head = Math.min(0.5, d.width * 0.28) * s;
      const shaft = Math.max(2, head * 0.22);
      const a = Y(-world.laneLen + 0.28);
      const b = Y(-world.laneLen + 1.3);
      const hl = head * 0.62;
      g.fillStyle = C.paint;
      g.globalAlpha = 0.9;
      g.beginPath();
      g.moveTo(cx, b);
      g.lineTo(cx + head / 2, b + hl);
      g.lineTo(cx + shaft / 2, b + hl);
      g.lineTo(cx + shaft / 2, a - hl);
      g.lineTo(cx + head / 2, a - hl);
      g.lineTo(cx, a);
      g.lineTo(cx - head / 2, a - hl);
      g.lineTo(cx - shaft / 2, a - hl);
      g.lineTo(cx - shaft / 2, b + hl);
      g.lineTo(cx - head / 2, b + hl);
      g.closePath();
      g.fill();
      g.globalAlpha = 1;

      const lw = Math.max(3, 0.1 * s);
      const dash = Math.max(5, 0.2 * s);
      g.lineWidth = lw;
      g.strokeStyle = C.wall;
      g.beginPath();
      g.moveTo(dL, y0);
      g.lineTo(dR, y0);
      g.stroke();
      g.strokeStyle = C.paint;
      g.setLineDash([dash, dash]);
      g.beginPath();
      g.moveTo(dL, y0);
      g.lineTo(dR, y0);
      g.stroke();
      g.setLineDash([]);
    }

    // lane edges and its end line
    g.fillStyle = C.kerb;
    g.fillRect(dL - k, y0, k, yEnd - y0);
    g.fillRect(dR, y0, k, yEnd - y0);
    g.strokeStyle = C.kerb;
    g.lineWidth = 1.5;
    g.setLineDash([5, 4]);
    g.beginPath();
    g.moveTo(dL, Math.round(yEnd) + 0.5);
    g.lineTo(dR, Math.round(yEnd) + 0.5);
    g.stroke();
    g.setLineDash([]);

    // walls, filled like the cut walls of an architect's plan
    g.fillStyle = C.wall;
    g.fillRect(xL - t, yTop - t, t, y0 - yTop + 2 * t);
    g.fillRect(xR, yTop - t, t, y0 - yTop + 2 * t);
    g.fillRect(xL - t, yTop - t, xR - xL + 2 * t, t);
    g.fillRect(xL - t, y0, dL - xL + t, t);
    g.fillRect(dR, y0, xR - dR + t, t);

    for (const o of world.obstacles) drawObstacle(g, o);

    g.textAlign = 'center';
    g.textBaseline = 'middle';

    const m = (v) => fmt(v, 2, 3);
    const fits = (texts, room) => texts.find((x) => g.measureText(x).width <= room) || texts[texts.length - 1];
    const dimFont = `400 11px ${F.num}`;

    // the wall either side of the door, which is what the door position moves
    const stubs = [];
    if (showDims) {
      g.font = dimFont;
      for (const [a, b, gap] of [[xL, dL, d.x0 + hw], [dR, xR, hw - d.x1]]) {
        const text = fmt(gap, 2, 2);
        stubs.push(b - a >= g.measureText(text).width + 14 ? { a, b, text } : null);
      }
    }

    // lane lettering, along the lane on the side with room for it and clear
    // of the wall's dimension there
    laneLabelPatch = -1;
    {
      const left = dL - k - 9 >= 9;
      const from = y0 + t + (stubs[left ? 0 : 1] ? 24 : 6);
      const to = yEnd - 4;
      g.font = `600 10px ${F.ui}`;
      if ('letterSpacing' in g) g.letterSpacing = '1px';
      const text = ['WAY IN AND OUT', 'IN / OUT'].find((x) => g.measureText(x).width <= to - from);
      if (text) {
        laneLabelPatch = left ? 0 : 1;
        g.fillStyle = C.dim;
        dimText(g, text, left ? dL - k - 9 : dR + k + 9, (from + to) / 2, true);
      }
      if ('letterSpacing' in g) g.letterSpacing = '0px';
    }

    barPatch = -1;
    doorLabelOver = 0;
    if (showDims) {
      g.strokeStyle = C.dim;
      g.fillStyle = C.dim;
      g.lineWidth = 1;
      g.font = dimFont;

      const yw = Math.round(yTop - t - 13) + 0.5;
      dimLine(g, xL, yw, xR, yw);
      dimText(g, fits([`width ${m(G.width)} m`, `${m(G.width)} m`], xR - xL - 14), (xL + xR) / 2, yw - 9, false);
      const xd = Math.round(xL - t - 13) + 0.5;
      dimLine(g, xd, yTop, xd, y0);
      dimText(g, fits([`depth ${m(G.depth)} m`, `${m(G.depth)} m`], y0 - yTop - 14), xd - 9, (yTop + y0) / 2, true);
      const yd = Math.round(yEnd + 12) + 0.5;
      dimLine(g, dL, yd, dR, yd);
      const doorText = `door ${m(d.width)} m`;
      dimText(g, doorText, (dL + dR) / 2, yd + 12, false);
      doorLabelOver = Math.max(0, g.measureText(doorText).width / 2 + 6 - (dR - dL) / 2 - k);

      const ys = Math.round(y0 + t + 12) + 0.5;
      for (const stub of stubs) {
        if (!stub) continue;
        dimLine(g, stub.a, ys, stub.b, ys);
        dimText(g, stub.text, (stub.a + stub.b) / 2, ys + 10, false);
      }
    }
    // the scale bar stays when a small canvas has no room for the dimension lines
    if (showGrid) drawScaleBar(g);
  }

  // A scale bar in the corner of the roomier patch beside the lane, with the
  // grid's spacing lettered after it. Always level, whichever way the plan lies.
  function drawScaleBar(g) {
    const s = view.s;
    const unit = [1, 2, 5, 10, 20].find((u) => u * s >= 54) || 20;
    const len = unit * s;
    const note = `grid ${s >= 14 ? 1 : 5} m`;
    g.font = `400 11px ${F.num}`;
    const endW = g.measureText(`${unit} m`).width;
    const noteW = g.measureText(note).width;
    const bare = 16 + len + endW / 2 + 12;
    // the lane's lettering keeps its strip along the kerb, the door's dimension its width
    const rects = patches().map((p, i) => {
      const keep = Math.max(doorLabelOver, i === laneLabelPatch ? 22 : 0);
      if (i === 0) p.x1 -= keep;
      else p.x0 += keep;
      return clearOfTools(toScreen(p));
    });
    const room = (r) => (r.w >= bare && r.h >= 32 ? r.w * Math.min(r.h, 80) : 0);
    const i = room(rects[1]) >= room(rects[0]) ? 1 : 0;
    const r = rects[i];
    if (!room(r)) return;
    barPatch = i;
    const withNote = r.w >= bare + noteW + 12;
    const total = len + endW / 2 + (withNote ? 12 + noteW : 0);
    // upright: the outer bottom corner. On its side: the far corner on the left.
    const x0 = Math.round(view.rot || i === 0 ? r.x + 16 : r.x + r.w - 16 - total);
    const y = Math.round(view.rot && i === 0 ? r.y + 22 : r.y + r.h - 15);
    const parts = unit === 1 ? 2 : unit === 10 ? 2 : unit === 20 ? 4 : unit;
    screenFrame(g);
    g.fillStyle = C.dim;
    g.strokeStyle = C.dim;
    g.lineWidth = 1;
    for (let p = 0; p < parts; p += 2) g.fillRect(x0 + (len * p) / parts, y, len / parts, 4);
    g.strokeRect(x0 + 0.5, y + 0.5, Math.round(len), 3);
    g.textBaseline = 'alphabetic';
    g.textAlign = 'center';
    g.fillText('0', x0, y - 5);
    g.fillText(`${unit} m`, x0 + len, y - 5);
    if (withNote) {
      g.textAlign = 'left';
      g.fillText(note, x0 + len + endW / 2 + 12, y - 5);
    }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    planFrame(g);
  }

  function dimLine(g, x1, y1, x2, y2) {
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    for (const [x, y] of [[x1, y1], [x2, y2]]) {
      g.moveTo(x - 4, y + 4);
      g.lineTo(x + 4, y - 4);
    }
    g.stroke();
  }

  function drawObstacle(g, o) {
    const w = o.w * view.s;
    const h = o.h * view.s;
    g.save();
    g.translate(X(o.x), Y(o.y));
    g.rotate(-o.rot * DEG);
    if (o.kind === 'pillar') {
      g.fillStyle = C.wall;
      g.fillRect(-w / 2, -h / 2, w, h);
    } else if (o.kind === 'car') {
      const r = Math.min(w, h) * 0.14;
      g.beginPath();
      roundRect(g, -w / 2, -h / 2, w, h, r);
      g.fillStyle = C.obstacle;
      g.fill();
      g.lineWidth = 1.25;
      g.strokeStyle = C.obstacleEdge;
      g.stroke();
      // glass, nose towards the back wall
      g.fillStyle = C.obstacleEdge;
      g.globalAlpha = 0.6;
      g.beginPath();
      roundRect(g, -w * 0.36, -h * 0.27, w * 0.72, h * 0.13, r * 0.5);
      roundRect(g, -w * 0.33, h * 0.25, w * 0.66, h * 0.085, r * 0.5);
      g.fill();
      g.globalAlpha = 1;
    } else {
      g.fillStyle = C.obstacle;
      g.globalAlpha = 0.5;
      g.fillRect(-w / 2, -h / 2, w, h);
      g.globalAlpha = 1;
      g.lineWidth = 1.25;
      g.strokeStyle = C.obstacleEdge;
      g.beginPath();
      g.rect(-w / 2, -h / 2, w, h);
      g.moveTo(-w / 2, -h / 2);
      g.lineTo(w / 2, h / 2);
      g.moveTo(w / 2, -h / 2);
      g.lineTo(-w / 2, h / 2);
      g.stroke();
    }
    g.restore();
  }

  // -------------------------------------------------------- guide lines

  // How far the car can run from pose with this steering angle before it
  // touches something, and the poses along the way.
  function computeRun(out, pose, steer, dir) {
    const wb = car.wheelbase;
    const k = Math.tan(steer) / wb;
    const far = Math.max(wb + car.frontOverhang, car.rearOverhang) + car.margin;
    const swing = Math.hypot(1 + Math.abs(k) * (car.width / 2 + car.margin), k * far);
    const step = GUIDE_STEP / swing;
    // at most half a turn: beyond that the guide would cross itself
    const cap = Math.abs(k) > 1e-6 ? Math.min(GUIDE_MAX, Math.PI / Math.abs(k)) : GUIDE_MAX;
    out.n = 0;
    out.len = 0;
    out.hit = true;
    out.soft = false;
    out.steer = steer;
    if (collides(world, car, pose)) return;
    let lo = 0;
    let hi = 0;
    let hit = false;
    for (let d = step; ; d += step) {
      const dd = Math.min(d, cap);
      if (collides(world, car, stepPose(pose, steer, dir * dd, wb))) {
        hit = true;
        hi = dd;
        break;
      }
      lo = dd;
      if (dd >= cap) break;
    }
    if (hit) {
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) / 2;
        if (collides(world, car, stepPose(pose, steer, dir * mid, wb))) hi = mid;
        else lo = mid;
      }
      // soft: only the end of the lane is in the way, nothing solid
      out.soft = !collides(world, car, stepPose(pose, steer, dir * hi, wb), 0, true);
    }
    out.len = lo;
    out.hit = hit;
    if (lo < 0.02) return;
    const n = Math.max(1, Math.min(RUN_POSES, Math.ceil(lo / 0.07)));
    for (let i = 0; i <= n; i++) {
      const p = stepPose(pose, steer, (dir * lo * i) / n, wb);
      out.x[i] = p.x;
      out.y[i] = p.y;
      out.th[i] = p.th;
    }
    out.n = n;
  }

  function updateRuns(state) {
    if (state.x === runAt.x && state.y === runAt.y && state.th === runAt.th && state.steer === runAt.steer) return;
    runAt.x = state.x;
    runAt.y = state.y;
    runAt.th = state.th;
    runAt.steer = state.steer;
    computeRun(runs.fwd, state, state.steer, 1);
    computeRun(runs.rev, state, state.steer, -1);
  }

  // Appends the body outline at a pose to the current path.
  function bodyPath(g, x, y, th) {
    const c = Math.cos(th);
    const sn = Math.sin(th);
    const xf = car.wheelbase + car.frontOverhang;
    const xr = -car.rearOverhang;
    const hw = car.width / 2;
    g.moveTo(X(x + xf * c - hw * sn), Y(y + xf * sn + hw * c));
    g.lineTo(X(x + xf * c + hw * sn), Y(y + xf * sn - hw * c));
    g.lineTo(X(x + xr * c + hw * sn), Y(y + xr * sn - hw * c));
    g.lineTo(X(x + xr * c - hw * sn), Y(y + xr * sn + hw * c));
    g.closePath();
  }

  function drawRun(run, dir, colour) {
    const n = run.n;
    if (n < 1) return;
    const g = ctx;
    const hw = car.width / 2;
    const lead = dir > 0 ? car.wheelbase + car.frontOverhang : -car.rearOverhang;

    // the ground the body will cover: one fill for the union of outlines a
    // few pixels apart along the arc, close enough for a smooth edge
    g.beginPath();
    const stamps = Math.max(1, Math.min(400, Math.ceil((run.len * view.s) / 3)));
    const k = Math.tan(run.steer) / car.wheelbase;
    const th0 = run.th[0];
    for (let i = 0; i <= stamps; i++) {
      const d = (dir * run.len * i) / stamps;
      const half = (d * k) / 2;
      const chord = Math.abs(half) < 1e-9 ? d : (d * Math.sin(half)) / half;
      bodyPath(g, run.x[0] + chord * Math.cos(th0 + half), run.y[0] + chord * Math.sin(th0 + half), th0 + 2 * half);
    }
    g.globalAlpha = C.sweep;
    g.fillStyle = colour;
    g.fill('nonzero');

    // the paths of the two leading corners
    g.globalAlpha = 0.95;
    g.strokeStyle = colour;
    g.lineWidth = 1.75;
    g.lineJoin = 'round';
    if (dir < 0) g.setLineDash([7, 4]);
    g.beginPath();
    cornerPath(g, run, lead, hw);
    cornerPath(g, run, lead, -hw);
    g.stroke();
    g.setLineDash([]);

    // a rung per metre of travel
    g.lineWidth = 1;
    g.globalAlpha = 0.7;
    g.beginPath();
    for (let m = 1; m < run.len - 0.25; m++) rung(g, run, Math.round((m / run.len) * n), lead, hw);
    g.stroke();
    if (run.hit) {
      // where the body ends up, and the bumper line it stops on
      if (run.len > 0.3) {
        g.globalAlpha = 0.6;
        g.setLineDash([4, 4]);
        g.beginPath();
        bodyPath(g, run.x[n], run.y[n], run.th[n]);
        g.stroke();
        g.setLineDash([]);
      }
      g.globalAlpha = 1;
      g.lineWidth = run.soft ? 1.25 : 2.5;
      g.beginPath();
      rung(g, run, n, lead, hw);
      g.stroke();
      if (run.len > 0.05 && !run.soft && view.s >= 24) {
        // the room left, written just inside the stop line, or past it when the run is short
        const c = Math.cos(run.th[n]);
        const sn = Math.sin(run.th[n]);
        const ux = dir * c;
        const uy = -dir * sn;
        const text = fmtLength(run.len);
        const ext = tagReach(text, ux, uy) + 3;
        const off = run.len * view.s >= 2 * ext + 6 ? -ext : ext;
        tag(text, X(run.x[n] + lead * c) + ux * off, Y(run.y[n] + lead * sn) + uy * off, colour);
      }
    }
    g.globalAlpha = 1;
  }

  // The path of one body corner along a run.
  function cornerPath(g, run, lead, side) {
    for (let i = 0; i <= run.n; i++) {
      const c = Math.cos(run.th[i]);
      const sn = Math.sin(run.th[i]);
      const px = X(run.x[i] + lead * c - side * sn);
      const py = Y(run.y[i] + lead * sn + side * c);
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
  }

  function rung(g, run, i, lead, hw) {
    const c = Math.cos(run.th[i]);
    const sn = Math.sin(run.th[i]);
    g.moveTo(X(run.x[i] + lead * c - hw * sn), Y(run.y[i] + lead * sn + hw * c));
    g.lineTo(X(run.x[i] + lead * c + hw * sn), Y(run.y[i] + lead * sn - hw * c));
  }

  // ---------------------------------------------------------------- tags

  const TAG_H = 18;

  function tagWidth(text) {
    ctx.font = `700 11px ${F.num}`;
    return Math.ceil(ctx.measureText(text).width) + 10;
  }

  // How far a tag reaches from its centre in a plan direction.
  function tagReach(text, ux, uy) {
    const w = tagWidth(text) / 2;
    const h = TAG_H / 2;
    return view.rot ? Math.abs(ux) * h + Math.abs(uy) * w : Math.abs(ux) * w + Math.abs(uy) * h;
  }

  function tag(text, x, y, colour) {
    const t = tags[tagCount] || (tags[tagCount] = {});
    tagCount++;
    t.text = text;
    t.x = x;
    t.y = y;
    t.colour = colour;
  }

  // A small label on a plate, level and kept inside the canvas.
  function drawTag(text, x, y, colour) {
    const g = ctx;
    const w = tagWidth(text);
    const h = TAG_H;
    const fw = view.rot ? h : w;
    const fh = view.rot ? w : h;
    const cx = Math.round(clamp(x, 3 + fw / 2, Math.max(3 + fw / 2, view.w - 3 - fw / 2)));
    const cy = Math.round(clamp(y, 3 + fh / 2, Math.max(3 + fh / 2, view.h - 3 - fh / 2)));
    g.save();
    g.translate(cx, cy);
    if (view.rot) g.rotate(-Math.PI / 2);
    g.globalAlpha = 0.94;
    g.fillStyle = C.panel;
    g.beginPath();
    roundRect(g, -w / 2, -h / 2, w, h, 4);
    g.fill();
    g.globalAlpha = 1;
    g.strokeStyle = colour;
    g.lineWidth = 1.25;
    g.stroke();
    g.fillStyle = C.ink;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 0, 0.5);
    g.restore();
  }

  // ------------------------------------------------------- solver plan

  function setPlan(result, start) {
    if (!result) {
      plan = null;
      return;
    }
    const x = [start.x];
    const y = [start.y];
    const moves = [];
    let pose = { x: start.x, y: start.y, th: start.th };
    let cur = null;
    for (const seg of result.segments) {
      if (!cur || cur.dir !== seg.dir) {
        if (cur) {
          cur.i1 = x.length;
          cur.end = pose;
        }
        cur = { dir: seg.dir, i0: x.length - 1, i1: 0, end: null };
        moves.push(cur);
      }
      const n = Math.max(1, Math.ceil(seg.dist / 0.08));
      let q = pose;
      for (let i = 1; i <= n; i++) {
        q = stepPose(pose, seg.steer, (seg.dir * seg.dist * i) / n, car.wheelbase);
        x.push(q.x);
        y.push(q.y);
      }
      pose = q;
    }
    if (cur) {
      cur.i1 = x.length;
      cur.end = pose;
    }
    plan = { x, y, moves };
  }

  function movePath(g, mv) {
    g.beginPath();
    g.moveTo(X(plan.x[mv.i0]), Y(plan.y[mv.i0]));
    for (let i = mv.i0 + 1; i < mv.i1; i++) g.lineTo(X(plan.x[i]), Y(plan.y[i]));
  }

  function stop(g, mv, number, r) {
    const px = X(mv.end.x);
    const py = Y(mv.end.y);
    g.beginPath();
    g.arc(px, py, r, 0, 2 * Math.PI);
    g.fillStyle = C.panel;
    g.fill();
    g.lineWidth = 1.5;
    g.strokeStyle = mv.dir > 0 ? C.fwd : C.rev;
    g.stroke();
    g.fillStyle = C.ink;
    label(g, String(number), px, py + 0.5);
  }

  // Every move of the plan as a dotted line. The move that comes next (the
  // first one before playback, then the one being driven) is drawn strong,
  // with the outline of where it ends and its number.
  function drawPlan(m) {
    const g = ctx;
    const few = plan.moves.length <= 7;
    const cur = m.playing || m.atPlanStart ? Math.max(0, m.planMove) : -1;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.lineWidth = 2;
    g.setLineDash([2, 5]);
    for (let i = 0; i < plan.moves.length; i++) {
      if (i === cur) continue;
      const mv = plan.moves[i];
      g.globalAlpha = cur < 0 ? 1 : i < cur ? 0.3 : 0.6;
      g.strokeStyle = mv.dir > 0 ? C.fwd : C.rev;
      movePath(g, mv);
      g.stroke();
    }
    g.setLineDash([]);
    g.globalAlpha = 1;
    g.lineCap = 'butt';
    const next = plan.moves[cur];
    if (next) {
      g.strokeStyle = next.dir > 0 ? C.fwd : C.rev;
      g.lineWidth = 3.5;
      if (next.dir < 0) g.setLineDash([9, 5]);
      movePath(g, next);
      g.stroke();
      g.lineWidth = m.playing ? 2 : 1.25;
      g.setLineDash(m.playing ? [] : [5, 4]);
      g.beginPath();
      bodyPath(g, next.end.x, next.end.y, next.end.th);
      g.stroke();
      g.setLineDash([]);
    }
    // numbered stops, as long as there are few enough to tell apart
    g.font = `700 9.5px ${F.num}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let i = 0; few && i < plan.moves.length - 1; i++) if (i !== cur) stop(g, plan.moves[i], i + 1, 7.5);
    if (next) {
      g.font = `700 11px ${F.num}`;
      stop(g, next, cur + 1, cur + 1 > 9 ? 10.5 : 9);
    }
  }

  // ------------------------------------------------------------- trail

  function trailColour(dir) {
    return dir > 0 ? C.fwd : C.rev;
  }

  function trailStyle(g) {
    planFrame(g);
    g.lineWidth = 2.5;
    g.lineJoin = 'round';
    g.lineCap = 'round';
  }

  function trailPoint(x, y) {
    if (trail.n >= trail.x.length) {
      for (const key of ['x', 'y']) {
        const next = new Float32Array(trail.n * 2);
        next.set(trail[key]);
        trail[key] = next;
      }
    }
    trail.x[trail.n] = x;
    trail.y[trail.n] = y;
    trail.n++;
    trail.lx = x;
    trail.ly = y;
  }

  // Adds a sample to the run in progress and paints the piece up to it.
  function trailSegment(x, y) {
    if (!trail.dirty && view.w) {
      const g = tctx;
      trailStyle(g);
      g.strokeStyle = trailColour(trail.runs[trail.runs.length - 1].dir);
      g.beginPath();
      g.moveTo(X(trail.lx), Y(trail.ly));
      g.lineTo(X(x), Y(y));
      g.stroke();
    }
    trailPoint(x, y);
  }

  // A new move begins at (x, y); the one before it ends there.
  function trailBegin(x, y, dir) {
    if (trail.n >= TRAIL_MAX) return;
    if (trail.runs.length) trailSegment(x, y);
    trail.runs.push({ dir, i0: trail.n });
    trailPoint(x, y);
  }

  function trailTo(x, y) {
    if (!trail.runs.length || trail.n >= TRAIL_MAX) return;
    const dx = x - trail.lx;
    const dy = y - trail.ly;
    if (dx * dx + dy * dy >= TRAIL_STEP * TRAIL_STEP) trailSegment(x, y);
  }

  function trailReset() {
    trail.n = 0;
    trail.runs.length = 0;
    trail.dirty = true;
  }

  const trailMark = () => ({ n: trail.n, runs: trail.runs.length });

  // Back to an earlier mark, as undo needs it.
  function trailCut(mark) {
    if (mark.n >= trail.n && mark.runs >= trail.runs.length) return;
    trail.n = Math.min(trail.n, mark.n);
    trail.runs.length = Math.min(trail.runs.length, mark.runs);
    if (trail.n) {
      trail.lx = trail.x[trail.n - 1];
      trail.ly = trail.y[trail.n - 1];
    }
    trail.dirty = true;
  }

  // The path as it stands, to be put back after a reset.
  function trailSave() {
    return { n: trail.n, x: trail.x.slice(0, trail.n), y: trail.y.slice(0, trail.n), runs: trail.runs.map((r) => ({ ...r })), lx: trail.lx, ly: trail.ly };
  }

  function trailRestore(saved) {
    if (saved.n > trail.x.length) {
      trail.x = new Float32Array(saved.n * 2);
      trail.y = new Float32Array(saved.n * 2);
    }
    trail.x.set(saved.x);
    trail.y.set(saved.y);
    trail.n = saved.n;
    trail.runs = saved.runs.map((r) => ({ ...r }));
    trail.lx = saved.lx;
    trail.ly = saved.ly;
    trail.dirty = true;
  }

  function rebuildTrail() {
    trail.dirty = false;
    const g = tctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, tlayer.width, tlayer.height);
    trailStyle(g);
    for (let r = 0; r < trail.runs.length; r++) {
      const run = trail.runs[r];
      const end = r + 1 < trail.runs.length ? trail.runs[r + 1].i0 : trail.n;
      if (end - run.i0 < 2) continue;
      g.strokeStyle = trailColour(run.dir);
      g.beginPath();
      g.moveTo(X(trail.x[run.i0]), Y(trail.y[run.i0]));
      for (let i = run.i0 + 1; i < end; i++) g.lineTo(X(trail.x[i]), Y(trail.y[i]));
      g.stroke();
    }
  }

  // The cached path, the short piece from its last sample to the car, and a
  // dot wherever the direction changed.
  function drawTrail(state) {
    if (!trail.runs.length) return;
    if (trail.dirty) rebuildTrail();
    const g = ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 0.85;
    g.drawImage(tlayer, 0, 0);
    trailStyle(g);
    if (trail.n < TRAIL_MAX) {
      g.strokeStyle = trailColour(trail.runs[trail.runs.length - 1].dir);
      g.beginPath();
      g.moveTo(X(trail.lx), Y(trail.ly));
      g.lineTo(X(state.x), Y(state.y));
      g.stroke();
    }
    g.globalAlpha = 1;
    g.lineCap = 'butt';
    g.fillStyle = C.panel;
    g.strokeStyle = C.ink;
    g.lineWidth = 1.25;
    for (let r = 1; r < trail.runs.length; r++) {
      const i = trail.runs[r].i0;
      g.beginPath();
      g.arc(X(trail.x[i]), Y(trail.y[i]), 3, 0, 2 * Math.PI);
      g.fill();
      g.stroke();
    }
  }

  // --------------------------------------------------------------- car

  // Headlights on the floor, by night. Clipped so the light stays inside.
  function drawBeam(state) {
    const g = ctx;
    const G = world.garage;
    const xf = car.wheelbase + car.frontOverhang;
    const hw = car.width / 2;
    const reach = 4.5;
    g.save();
    g.beginPath();
    g.rect(X(-G.width / 2), Y(G.depth), G.width * view.s, G.depth * view.s);
    g.rect(X(world.door.x0), Y(0), world.door.width * view.s, world.laneLen * view.s + 10);
    g.clip();
    g.translate(X(state.x), Y(state.y));
    g.rotate(-state.th);
    g.scale(view.s, view.s);
    const beam = g.createLinearGradient(xf, 0, xf + reach, 0);
    beam.addColorStop(0, withAlpha(C.headlight, C.beam));
    beam.addColorStop(1, withAlpha(C.headlight, 0));
    g.fillStyle = beam;
    g.beginPath();
    g.moveTo(xf, -hw + 0.08);
    g.lineTo(xf + reach, -hw - 1.3);
    g.lineTo(xf + reach, hw + 1.3);
    g.lineTo(xf, hw - 0.08);
    g.closePath();
    g.fill();
    g.restore();
  }

  function drawCar(state, m) {
    const g = ctx;
    const s = view.s;
    const px = 1 / s;
    const wb = car.wheelbase;
    const xf = wb + car.frontOverhang;
    const xr = -car.rearOverhang;
    const hw = car.width / 2;
    const L = car.length;

    g.save();
    g.translate(X(state.x), Y(state.y));
    g.rotate(-state.th);
    g.scale(s, s);

    // safety margin: the outline that must stay clear
    if (car.margin > 0) {
      const mg = car.margin;
      g.strokeStyle = C.dim;
      g.lineWidth = px;
      g.setLineDash([4 * px, 3 * px]);
      g.strokeRect(xr - mg, -hw - mg, L + 2 * mg, car.width + 2 * mg);
      g.setLineDash([]);
    }

    // body
    const rf = Math.min(0.16, hw * 0.3);
    const rr = Math.min(0.1, hw * 0.2);
    const outline = () => {
      g.beginPath();
      g.moveTo(xr + rr, -hw);
      g.arcTo(xf, -hw, xf, hw, rf);
      g.arcTo(xf, hw, xr, hw, rf);
      g.arcTo(xr, hw, xr, -hw, rr);
      g.arcTo(xr, -hw, xf, -hw, rr);
      g.closePath();
    };
    outline();
    g.save();
    g.shadowColor = C.shadow;
    g.shadowBlur = Math.min(18, 0.22 * s) * view.dpr;
    g.shadowOffsetY = 1.5 * view.dpr;
    g.fillStyle = C.car;
    g.fill();
    g.restore();

    // tyres, the front pair at their Ackermann angles. They stay inside the
    // outline, which is the shape that collides.
    const tl = Math.min(0.66, Math.max(0.3, wb * 0.25));
    const tw = Math.min(0.23, Math.max(0.12, car.width * 0.125));
    const ty = car.track / 2;
    const wa = wheelAngles(state.steer, car);
    g.save();
    g.clip();
    g.fillStyle = C.tyre;
    tyre(g, 0, -ty, 0, tl, tw);
    tyre(g, 0, ty, 0, tl, tw);
    tyre(g, wb, -ty, wa.left, tl, tw);
    tyre(g, wb, ty, wa.right, tl, tw);
    g.restore();

    // glasshouse: a deep windscreen at the front, a shallow rear window
    const inset = Math.min(hw * 0.42, Math.max(0.2, tw + 0.07));
    const ga = xr + 0.17 * L;
    const gb = xr + 0.71 * L;
    g.fillStyle = C.glass;
    g.beginPath();
    roundRect(g, ga, -hw + inset, gb - ga, 2 * (hw - inset), 0.16);
    g.fill();
    const ra = ga + 0.1 * L;
    const rb = gb - 0.15 * L;
    const rin = inset + Math.min(0.07, hw * 0.08);
    g.fillStyle = C.carRoof;
    g.beginPath();
    roundRect(g, ra, -hw + rin, rb - ra, 2 * (hw - rin), 0.1);
    g.fill();
    // bonnet creases, from the windscreen corners to the nose
    g.strokeStyle = withAlpha(C.carEdge, 0.4);
    g.lineWidth = px;
    g.beginPath();
    g.moveTo(gb + 0.03, -hw + inset + 0.04);
    g.lineTo(xf - 0.2, -hw + Math.min(0.34, hw * 0.4));
    g.moveTo(gb + 0.03, hw - inset - 0.04);
    g.lineTo(xf - 0.2, hw - Math.min(0.34, hw * 0.4));
    g.stroke();
    // arrow on the roof
    const mid = (ra + rb) / 2;
    const ah = Math.min(0.2, (hw - rin) * 0.5);
    g.strokeStyle = withAlpha(C.glint, 0.85);
    g.lineWidth = Math.max(1.5 * px, 0.05);
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(mid - ah * 0.55, -ah);
    g.lineTo(mid + ah * 0.55, 0);
    g.lineTo(mid - ah * 0.55, ah);
    g.stroke();
    g.lineCap = 'butt';

    // lamps
    const lampW = Math.min(0.42, hw * 0.5);
    g.fillStyle = C.headlight;
    g.beginPath();
    roundRect(g, xf - 0.15, -hw + 0.07, 0.11, lampW, 0.04);
    roundRect(g, xf - 0.15, hw - 0.07 - lampW, 0.11, lampW, 0.04);
    g.fill();
    g.fillStyle = C.taillight;
    g.beginPath();
    roundRect(g, xr + 0.035, -hw + 0.07, 0.09, lampW, 0.03);
    roundRect(g, xr + 0.035, hw - 0.07 - lampW, 0.09, lampW, 0.03);
    g.fill();
    if (m.gear < 0) {
      g.fillStyle = C.glint;
      g.beginPath();
      roundRect(g, xr + 0.035, -hw + 0.1 + lampW, 0.09, 0.14, 0.03);
      roundRect(g, xr + 0.035, hw - 0.24 - lampW, 0.09, 0.14, 0.03);
      g.fill();
    }

    // outline, red while it rests against something
    outline();
    g.strokeStyle = m.touching ? C.contact : C.carEdge;
    g.lineWidth = (m.touching ? 2.5 : 1.5) * px;
    g.stroke();
    g.restore();
  }

  // The parking sensors that find something: short arcs just off the bumper,
  // one for a far reading, two near, three at the steady tone, in the colour
  // of the zone. Drawn in the car's frame, where y runs the other way.
  function drawSensors(state, reading) {
    if (!reading || !Array.isArray(reading.sensors) || !sensors) return;
    const g = ctx;
    const s = view.s;
    const r0 = Math.max(7, 0.15 * s) / s;
    const step = Math.max(4, 0.06 * s) / s;
    g.save();
    g.translate(X(state.x), Y(state.y));
    g.rotate(-state.th);
    g.scale(s, s);
    g.lineWidth = Math.max(2.5, 0.04 * s) / s;
    g.lineCap = 'round';
    for (let i = 0; i < sensors.length; i++) {
      const sen = sensors[i];
      const rd = reading.sensors[i];
      if (!rd || rd.id !== sen.id) continue;
      const zone = beepPattern(rd.dist, sen.range).zone;
      if (!zone) continue;
      const half = Math.min(sen.half, 0.42);
      g.strokeStyle = zone >= 3 ? C.contact : zone === 2 ? C.warn : C.ok;
      g.beginPath();
      for (let k = 0; k < zone; k++) {
        const r = r0 + k * step;
        g.moveTo(sen.x + r * Math.cos(-sen.dir - half), -sen.y + r * Math.sin(-sen.dir - half));
        g.arc(sen.x, -sen.y, r, -sen.dir - half, -sen.dir + half);
      }
      g.stroke();
    }
    g.lineCap = 'butt';
    g.restore();
  }

  function tyre(g, x, y, angle, length, width) {
    g.save();
    g.translate(x, y);
    g.rotate(-angle);
    g.beginPath();
    roundRect(g, -length / 2, -width / 2, length, width, width * 0.3);
    g.fill();
    g.restore();
  }

  function drawClearance(cl) {
    // only when it gets tight; the instrument shows the distance all the time
    if (!cl || cl.kind === null || !(cl.dist < 0.3)) return;
    const g = ctx;
    const colour = cl.dist < 0.05 ? C.contact : C.warn;
    const ax = X(cl.cx);
    const ay = Y(cl.cy);
    const bx = X(cl.ox);
    const by = Y(cl.oy);
    g.strokeStyle = colour;
    g.fillStyle = colour;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(ax, ay);
    g.lineTo(bx, by);
    g.stroke();
    g.beginPath();
    g.arc(ax, ay, 2.5, 0, 2 * Math.PI);
    g.arc(bx, by, 2.5, 0, 2 * Math.PI);
    g.fill();
    // label beside the gap, on the side that faces the middle of the plan
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    let ux = view.w / 2 - mx;
    let uy = (Y(world.garage.depth) + Y(0)) / 2 - my;
    const ul = Math.hypot(ux, uy) || 1;
    ux /= ul;
    uy /= ul;
    // slide the label along the wall rather than over the car
    const dx = bx - ax;
    const dy = by - ay;
    const dl = Math.hypot(dx, dy);
    if (dl > 0.5) {
      const nx = -dy / dl;
      const ny = dx / dl;
      const sgn = nx * ux + ny * uy >= 0 ? 1 : -1;
      ux = nx * sgn;
      uy = ny * sgn;
    }
    const text = fmtLength(cl.dist);
    const reach = tagReach(text, ux, uy) + 7;
    tag(text, mx + ux * reach, my + uy * reach, colour);
  }

  // The obstacle picked for editing: a painted outline and its size.
  function drawSelection(o) {
    const g = ctx;
    const poly = o.poly;
    let up = Infinity;
    let across = 0;
    g.beginPath();
    for (let i = 0; i < poly.length; i += 2) {
      const x = X(poly[i]);
      const y = Y(poly[i + 1]);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
      // "above" is towards the top of the screen
      up = Math.min(up, view.rot ? x : y);
      across += (view.rot ? y : x) / 4;
    }
    g.closePath();
    g.lineWidth = 5;
    g.globalAlpha = 0.35;
    g.strokeStyle = C.ink;
    g.stroke();
    g.globalAlpha = 1;
    g.lineWidth = 2.5;
    g.strokeStyle = C.paint;
    g.stroke();
    const text = `${fmt(o.w, 2, 2)} × ${fmt(o.h, 2, 2)} m`;
    if (view.rot) tag(text, up - 16, across, C.paint);
    else tag(text, across, up - 16, C.paint);
  }

  // -------------------------------------------------------------- draw

  // m: { state, guides, trail, marks, flashes, clear, selected, playing,
  //      atPlanStart, planMove, gear, touching, reading, now }
  function draw(m) {
    if (!world || !view.w) return;
    if (staticDirty) drawStatic();
    tagCount = 0;
    const g = ctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(layer, 0, 0);
    planFrame(g);
    const state = m.state;

    if (m.selected >= 0 && world.obstacles[m.selected]) drawSelection(world.obstacles[m.selected]);

    if (plan) drawPlan(m);

    if (m.guides && !state.done) {
      updateRuns(state);
      drawRun(runs.fwd, 1, C.fwd);
      drawRun(runs.rev, -1, C.rev);
    }

    if (m.trail) drawTrail(state);

    // where it bumped
    if (m.marks.length) {
      g.strokeStyle = C.contact;
      g.lineWidth = 2;
      g.beginPath();
      for (const k of m.marks) {
        const x = X(k.x);
        const y = Y(k.y);
        g.moveTo(x - 4, y - 4);
        g.lineTo(x + 4, y + 4);
        g.moveTo(x + 4, y - 4);
        g.lineTo(x - 4, y + 4);
      }
      g.stroke();
    }

    if (C.beam > 0) drawBeam(state);
    drawCar(state, m);
    drawSensors(state, m.reading);
    // not at the untouched start: the tag would sit on the lane's lettering, and the instrument has the figure
    if (!state.done && state.dist > 0) drawClearance(m.clear);
    for (let i = 0; i < tagCount; i++) drawTag(tags[i].text, tags[i].x, tags[i].y, tags[i].colour);

    for (const f of m.flashes) {
      const p = (m.now - f.t0) / 600;
      if (p < 0 || p >= 1) continue;
      g.globalAlpha = 1 - p;
      g.strokeStyle = C.contact;
      g.lineWidth = 3;
      g.beginPath();
      g.arc(X(f.x), Y(f.y), 6 + 30 * p, 0, 2 * Math.PI);
      g.stroke();
      g.globalAlpha = 1;
    }
  }

  function toWorld(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const px = clientX - r.left;
    const py = clientY - r.top;
    const u = view.rot ? py : px;
    const v = view.rot ? view.cw - px : py;
    return { x: (u - view.ox) / view.s, y: (view.oy - v) / view.s };
  }

  // Index of the obstacle under a pointer, or -1. A little slack makes thin
  // pillars easy to grab.
  function pick(clientX, clientY) {
    const p = toWorld(clientX, clientY);
    const pad = 9 / view.s;
    for (let i = world.obstacles.length - 1; i >= 0; i--) {
      const o = world.obstacles[i];
      const c = Math.cos(o.rot * DEG);
      const sn = Math.sin(o.rot * DEG);
      const dx = p.x - o.x;
      const dy = p.y - o.y;
      if (Math.abs(dx * c + dy * sn) <= o.w / 2 + pad && Math.abs(dy * c - dx * sn) <= o.h / 2 + pad) return i;
    }
    return -1;
  }

  // The roomier stretch of bare ground beside the lane, clear of the page's
  // buttons, in CSS px of the canvas: room for a note that must not cover the plan. Null before the
  // first layout, and when neither side has room for the note at its smallest.
  function freeSpot() {
    if (!world || !view.w) return null;
    if (staticDirty) drawStatic();
    const worth = (r) => Math.max(0, Math.min(r.w, 220)) * Math.max(0, Math.min(r.h, 80));
    let best = null;
    const laneEnd = Y(-world.laneLen);
    patches().forEach((p, i) => {
      // clear of the wall's dimension line, the canvas edge, the lane's lettering and the scale bar
      p.y0 += showDims ? 34 : 10;
      p.y1 -= 8;
      if (i === 0) p.x0 += 8;
      else p.x1 -= 8;
      if (i === 0) p.x1 -= laneLabelPatch === 0 ? 24 : 8;
      else p.x0 += laneLabelPatch === 1 ? 24 : 8;
      if (barPatch === i) {
        if (!view.rot) p.y1 -= 30;
        else if (i === 0) p.x0 += 30;
        else p.x1 -= 30;
      }
      // the door's dimension sticks out under the lane's end: stay beside it, or above it
      const beside = { ...p };
      if (i === 0) beside.x1 = Math.min(p.x1, X(world.door.x0) - doorLabelOver - 8);
      else beside.x0 = Math.max(p.x0, X(world.door.x1) + doorLabelOver + 8);
      const above = { ...p, y1: Math.min(p.y1, laneEnd + 4) };
      for (const q of doorLabelOver ? [beside, above] : [p]) {
        const r = clearOfTools(toScreen(q));
        // the note at its smallest: one line of 107 by 24 px, or two lines of 76 by 37 px
        if (r.w >= 76 && r.h >= (r.w < 107 ? 38 : 26) && (!best || worth(r) > worth(best))) best = r;
      }
    });
    if (best) return best;
    // a door as wide as the garage leaves no ground beside the lane: use the
    // floor along the back wall, which the car has left by then. Any other
    // garage keeps its floor, and the path driven on it, free.
    const hw = world.garage.width / 2;
    if (world.door.x1 - world.door.x0 < world.garage.width - 2 * WALL) return null;
    const back = Y(world.garage.depth);
    return toScreen({ x0: X(-hw) + 8, x1: X(hw) - 8, y0: back + 8, y1: back + 8 + Math.min(72, world.garage.depth * view.s - 16) });
  }

  readTheme();
  new ResizeObserver((entries) => {
    room.w = entries[0].contentRect.width;
    room.h = entries[0].contentRect.height;
    resize();
  }).observe(frame);
  // a change of zoom or screen changes the pixel ratio without a new size
  window.addEventListener('resize', resize);

  return {
    setWorld,
    setReserve,
    reserveChoice,
    setGrid,
    setOrient,
    setPlan,
    draw,
    toWorld,
    pick,
    freeSpot,
    readTheme,
    resize,
    trailBegin,
    trailTo,
    trailReset,
    trailMark,
    trailCut,
    trailSave,
    trailRestore,
  };
}
