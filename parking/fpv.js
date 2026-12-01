// The driver's view: the garage in 3D from the driver's seat, drawn with
// WebGL, with a rear-view mirror and two door mirrors. A 2D canvas on top of
// it carries the mirror housings, a small plan and the parking-sensor display.
//
// The static world is one vertex buffer, built again by setWorld and when the
// theme or the grid changes; the car is another, placed by a matrix from its
// pose. A frame is drawn only when something it shows has changed.
//
// Shaders are GLSL ES 1.00, which both WebGL 1 and WebGL 2 contexts take.
import { DEG, clamp, wheelAngles, arcPoses, carCorners } from './sim.js';
import * as F from './fpv-math.js';

const MAX_PIXELS = 4e6; // per canvas
const STRIDE = 10; // floats per vertex: position, normal, colour, glow
const GUIDE_LEN = 3; // metres of guide line from the corners
const GUIDE_W = 0.045;
const DADO = 1.0; // height of the darker paint along the garage walls
const SUN = normalize([0.35, -0.45, 0.82]); // from the door side, high
const IDENTITY = F.modelMatrix(0, 0, 0, 0);

const COLOURS = [
  'ground', 'floor', 'lane', 'grid', 'grid-strong', 'wall', 'kerb', 'paint', 'car', 'car-roof', 'car-edge',
  'glass', 'tyre', 'headlight', 'taillight', 'obstacle', 'obstacle-edge', 'fwd', 'rev', 'ok', 'warn', 'contact',
  'ink', 'panel', 'fpv-sky', 'fpv-horizon', 'fpv-ceiling', 'fpv-trim', 'fpv-mirror', 'fpv-parked',
];

// The light scheme, for tokens the page does not define.
const FALLBACK = {
  ground: '#dbe0e4', floor: '#f4f6f7', lane: '#c9d0d6', grid: '#e1e6e9', 'grid-strong': '#cdd4d9',
  wall: '#1f2a33', kerb: '#596772', paint: '#e3a800', car: '#1f5fd1', 'car-roof': '#4d86ea', 'car-edge': '#0d3683',
  glass: '#0d1c30', tyre: '#14191d', headlight: '#fff0b0', taillight: '#e2382b', obstacle: '#aab4bc',
  'obstacle-edge': '#55636e', fwd: '#1958c7', rev: '#a61e9b', ok: '#1a8449', warn: '#b06400', contact: '#cf291d',
  ink: '#131c23', panel: '#f7f8f9', 'fpv-sky': '#a9c8e6', 'fpv-horizon': '#e3e9ee', 'fpv-ceiling': '#d5dadd',
  'fpv-trim': '#2a3137', 'fpv-mirror': '#161b20', 'fpv-parked': '#8b7d70',
};

const camel = (name) => name.replace(/^fpv-/, '').replace(/-(\w)/g, (_, c) => c.toUpperCase());

function normalize(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const css = (c, a = 1) => `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${a})`;

// ------------------------------------------------------------------ meshes

// Triangles as a flat list of vertices. A face's normal comes from its
// corners, which run counter-clockwise seen from outside.
function tri(m, a, b, c, col, glow = 0) {
  const n = normalize(cross(sub(b, a), sub(c, a)));
  for (const p of [a, b, c]) m.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], glow);
}

function quad(m, a, b, c, d, col, glow = 0) {
  const n = normalize(cross(sub(c, a), sub(d, b)));
  for (const p of [a, b, c, a, c, d]) m.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], glow);
}

// A flat convex polygon, turned to face `out`.
function facing(m, pts, out, col, glow = 0) {
  const n = cross(sub(pts[1], pts[0]), sub(pts[2], pts[0]));
  const list = dot(n, out) < 0 ? pts.slice().reverse() : pts;
  for (let i = 1; i + 1 < list.length; i++) tri(m, list[0], list[i], list[i + 1], col, glow);
}

const FACES = [
  [0, 3, 2, 1, 'bottom'],
  [4, 5, 6, 7, 'top'],
  [0, 1, 5, 4, 'ny'],
  [1, 2, 6, 5, 'px'],
  [2, 3, 7, 6, 'py'],
  [3, 0, 4, 7, 'nx'],
];

// Six faces from eight corners: 0-3 the bottom, counter-clockwise seen from
// above, 4-7 the top above them. `paint` is a colour, an object of colours
// by face (bottom, top, nx, px, ny, py, side) or a function (face, normal, centre).
function hexa(m, c, paint, glow = 0) {
  for (const [a, b, d, e, name] of FACES) {
    const n = normalize(cross(sub(c[d], c[a]), sub(c[e], c[b])));
    let col = paint;
    if (typeof paint === 'function') col = paint(name, n, mix(c[a], c[d], 0.5));
    else if (!Array.isArray(paint)) col = paint[name] || paint.side;
    if (!col) continue;
    quad(m, c[a], c[b], c[d], c[e], col, glow);
  }
}

function box(m, x0, y0, z0, x1, y1, z1, paint, glow = 0) {
  hexa(m, [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], paint, glow);
}

// A straight prism along the segment p0 -> p1: `thick` across the car (y),
// `wide` square to the segment within its upright plane.
function beam(m, p0, p1, thick, wide, paint) {
  const axis = sub(p1, p0);
  let u = normalize(cross(axis, [0, 1, 0]));
  const v = [0, 1, 0];
  if (dot(cross(u, v), axis) < 0) u = [-u[0], -u[1], -u[2]];
  const at = (p, i, j) => [
    p[0] + (i - 0.5) * wide * u[0] + (j - 0.5) * thick * v[0],
    p[1] + (i - 0.5) * wide * u[1] + (j - 0.5) * thick * v[1],
    p[2] + (i - 0.5) * wide * u[2] + (j - 0.5) * thick * v[2],
  ];
  hexa(m, [at(p0, 0, 0), at(p0, 1, 0), at(p0, 1, 1), at(p0, 0, 1), at(p1, 0, 0), at(p1, 1, 0), at(p1, 1, 1), at(p1, 0, 1)], paint);
}

// A wheel: an eight-sided disc across y, centred on the origin.
function wheel(m, r, w, tread, side) {
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const a = ((i + 0.5) * Math.PI) / 4;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  for (let i = 0; i < 8; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 8];
    quad(m, [b[0], -w / 2, b[1]], [a[0], -w / 2, a[1]], [a[0], w / 2, a[1]], [b[0], w / 2, b[1]], tread);
  }
  facing(m, pts.map((p) => [p[0], w / 2, p[1]]), [0, 1, 0], side);
  facing(m, pts.map((p) => [p[0], -w / 2, p[1]]), [0, -1, 0], side);
}

// ------------------------------------------------------------------ shaders

const SCENE_VS = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec4 aColour;
uniform mat4 uViewProj;
uniform mat4 uModel;
varying vec3 vColour;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vGlow;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vNormal = (uModel * vec4(aNormal, 0.0)).xyz;
  vColour = aColour.rgb;
  vGlow = aColour.a;
  vWorld = world.xyz;
  gl_Position = uViewProj * world;
}`;

const SCENE_FS = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec3 uSun;
uniform vec4 uRoom;
uniform float uDay;
uniform vec3 uEye;
uniform vec3 uFog;
uniform vec3 uHeadPos;
uniform vec3 uHeadDir;
uniform float uHead;
uniform vec4 uTint;
uniform float uAlpha;
uniform vec2 uFade;
varying vec3 vColour;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vGlow;
void main() {
  vec3 n = normalize(vNormal);
  // the garage has its own lamps: lit inside its walls whatever the hour
  float inX = smoothstep(uRoom.x - 0.08, uRoom.x + 0.08, vWorld.x) * (1.0 - smoothstep(uRoom.y - 0.08, uRoom.y + 0.08, vWorld.x));
  float inY = smoothstep(uRoom.z - 0.08, uRoom.z + 0.08, vWorld.y) * (1.0 - smoothstep(uRoom.w - 0.08, uRoom.w + 0.08, vWorld.y));
  float inside = inX * inY * (1.0 - step(2.45, vWorld.z));
  // outdoors: light from the whole sky, more on faces turned up, and the sun
  float sky = 0.5 + 0.1 * n.z + 0.48 * max(dot(n, uSun), 0.0);
  // indoors: lamps on the ceiling and what the walls throw back; each wall
  // a little different, so that corners show
  float lamp = 0.6 + 0.3 * max(n.z, 0.0) + 0.16 * max(-n.z, 0.0) + 0.08 * dot(n.xy, vec2(0.6, -0.8));
  // a dark scheme's colours are night colours already: night dims them less than it would daylight ones
  float light = mix((0.45 + 0.55 * uDay) * sky, (0.92 - 0.1 * uDay) * lamp, inside);
  vec3 toP = vWorld - uHeadPos;
  float d = length(toP);
  float beam = uHead * smoothstep(0.8, 0.94, dot(toP, uHeadDir) / max(d, 0.001)) * clamp(1.0 - d / 14.0, 0.0, 1.0);
  vec3 c = vColour * (light + beam);
  c = mix(c, vColour, vGlow);
  float far = distance(vWorld, uEye);
  float fog = clamp((far - 30.0) / 90.0, 0.0, 0.85);
  gl_FragColor = vec4(mix(mix(c, uFog, fog), uTint.rgb, uTint.a), uAlpha * smoothstep(uFade.x, uFade.y, far));
}`;

const SKY_VS = `
attribute vec2 aPos;
uniform vec3 uF;
uniform vec3 uR;
uniform vec3 uU;
uniform vec2 uTan;
varying vec3 vDir;
void main() {
  vDir = uF + aPos.x * uTan.x * uR + aPos.y * uTan.y * uU;
  gl_Position = vec4(aPos, 1.0, 1.0);
}`;

const SKY_FS = `
precision mediump float;
uniform vec3 uSky;
uniform vec3 uHorizon;
varying vec3 vDir;
void main() {
  float e = normalize(vDir).z;
  gl_FragColor = vec4(mix(uHorizon, uSky, smoothstep(0.0, 0.45, e)), 1.0);
}`;

// ------------------------------------------------------------------ view

const NOOP = () => {};

export function createFpv(container, { forceWebGL1 = false } = {}) {
  const canvas = document.createElement('canvas');
  const overlay = document.createElement('canvas');
  for (const c of [canvas, overlay]) {
    c.style.position = 'absolute';
    c.style.left = '0';
    c.style.top = '0';
    c.style.width = '100%';
    c.style.height = '100%';
    c.style.display = 'block';
  }
  canvas.setAttribute('aria-hidden', 'true');
  overlay.setAttribute('aria-hidden', 'true');
  // the overlay takes the pointer: a drag turns the driver's head
  overlay.style.touchAction = 'none';
  overlay.style.userSelect = 'none';
  overlay.style.webkitUserSelect = 'none';
  overlay.style.cursor = 'grab';
  container.append(canvas, overlay);

  // preserveDrawingBuffer: frames are drawn only on change, and a test or a
  // screenshot may read the canvas long after. The stencil marks the guide
  // lines the car's own body hides (see pass).
  const attrs = { alpha: false, antialias: true, depth: true, stencil: true, preserveDrawingBuffer: true };
  let gl = null;
  let webgl = 0;
  const tryGet = (kind) => {
    try {
      return canvas.getContext(kind, attrs);
    } catch {
      return null;
    }
  };
  if (!forceWebGL1) {
    gl = tryGet('webgl2');
    if (gl) webgl = 2;
  }
  if (!gl) {
    gl = tryGet('webgl') || tryGet('experimental-webgl');
    if (gl) webgl = 1;
  }
  const octx = gl ? overlay.getContext('2d') : null;
  const unsupported = () => {
    canvas.remove();
    overlay.remove();
    return {
      supported: false,
      setWorld: NOOP,
      setOptions: NOOP,
      setActive: NOOP,
      readTheme: NOOP,
      draw: NOOP,
      resetLook: NOOP,
      look: NOOP,
      setGlance: NOOP,
      freeSpot: () => null,
      info: () => ({ supported: false, active: false, webgl: 0, frames: 0 }),
    };
  };
  if (!gl || !octx) return unsupported();

  const C = {};
  let light = 1; // daylight
  let font = 'monospace';
  const opts = { seat: 'left', mirrors: true, dip: true, map: true, grid: true, guides: true, reserve: { w: 0, h: 0 } };
  const view = { w: 0, h: 0, dpr: 1 };
  let rects = F.overlayLayout(0, 0, opts);
  let world = null;
  let car = null;
  let active = true;
  let lost = false;
  let frames = 0;
  let model = null;
  const look = { yaw: 0, pitch: 0 };
  let glanceDir = 0;
  let glance = 0; // the head's turn for a glance, easing towards glanceDir
  let themeVer = 0;
  let optVer = 0;
  let worldVer = 0;
  let worldDirty = true;
  let carDirty = true;
  const shown = new Float64Array(32).fill(NaN);
  const want = new Float64Array(32);
  const zones = new Array(8).fill(0);
  const dists = new Array(8).fill(Infinity);
  const guideAt = new Float64Array(8).fill(NaN);

  // GL objects, made again after a lost context comes back
  let stencil = false;
  let P = null; // scene program and its locations
  let Q = null; // sky program
  const mesh = { world: null, car: null, wheel: null, guides: null, sky: null };

  // -------------------------------------------------------------- theme

  const probe = document.createElement('canvas').getContext('2d');

  function parseColour(value, fallback) {
    let v = value;
    if (v && probe) {
      probe.fillStyle = '#010203';
      probe.fillStyle = v;
      const got = probe.fillStyle;
      v = got === '#010203' && !/^#010203$/i.test(value) ? fallback : got;
    } else v = fallback;
    let m = /^#([0-9a-f]{6})$/i.exec(v);
    if (m) {
      const n = parseInt(m[1], 16);
      return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
    m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(v);
    if (m) return [+m[1] / 255, +m[2] / 255, +m[3] / 255];
    return v === fallback ? [0.5, 0.5, 0.5] : parseColour(fallback, fallback);
  }

  function readTheme() {
    const cs = getComputedStyle(document.documentElement);
    for (const name of COLOURS) C[camel(name)] = parseColour(cs.getPropertyValue('--' + name).trim(), FALLBACK[name]);
    const day = parseFloat(cs.getPropertyValue('--fpv-light'));
    light = Number.isFinite(day) ? clamp(day, 0, 1) : 1;
    // walls in the plan are cut, drawn dark; standing, they are plain concrete
    const own = cs.getPropertyValue('--fpv-wall').trim();
    C.concrete = own ? parseColour(own, '#b4b9bc') : mix(C.floor, C.wall, 0.32);
    C.roof = mix(C.concrete, C.wall, 0.4);
    C.dado = mix(C.concrete, C.wall, 0.22);
    C.liner = mix(C.trim, C.ceiling, 0.35);
    C.glint = [1, 1, 1];
    font = cs.getPropertyValue('--font-num').trim() || 'monospace';
    worldDirty = true;
    carDirty = true;
    themeVer++;
    kick();
  }

  // -------------------------------------------------------------- GL set-up

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error('shader: ' + gl.getShaderInfoLog(s));
    return s;
  }

  function program(vs, fs, attribs, uniforms) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    attribs.forEach((a, i) => gl.bindAttribLocation(p, i, a));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('program: ' + gl.getProgramInfoLog(p));
    const out = { p };
    for (const u of uniforms) out[u] = gl.getUniformLocation(p, u);
    return out;
  }

  function initGL() {
    P = program(SCENE_VS, SCENE_FS, ['aPos', 'aNormal', 'aColour'], ['uViewProj', 'uModel', 'uSun', 'uRoom', 'uDay', 'uEye', 'uFog', 'uHeadPos', 'uHeadDir', 'uHead', 'uTint', 'uAlpha', 'uFade']);
    Q = program(SKY_VS, SKY_FS, ['aPos'], ['uF', 'uR', 'uU', 'uTan', 'uSky', 'uHorizon']);
    for (const k of Object.keys(mesh)) mesh[k] = { buf: gl.createBuffer(), count: 0 };
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.sky.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    mesh.sky.count = 3;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.cullFace(gl.BACK);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const ca = gl.getContextAttributes();
    stencil = !!(ca && ca.stencil);
    worldDirty = true;
    carDirty = true;
    guideAt.fill(NaN);
  }

  function upload(target, data, usage) {
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), usage || gl.STATIC_DRAW);
    target.count = data.length / STRIDE;
  }

  // -------------------------------------------------------------- the world

  function buildWorld() {
    const m = [];
    const G = world.garage;
    const hw = G.width / 2;
    const D = G.depth;
    const { x0, x1 } = world.door;
    const L = world.laneLen;
    const T = F.WALL_THICK;
    const H = F.WALL_HEIGHT;
    const K = F.LANE_WALL_THICK;
    const up = [0, 0, 1];
    const flat = (ax, ay, bx, by, z, col, glow = 0) => quad(m, [ax, ay, z], [bx, ay, z], [bx, by, z], [ax, by, z], col, glow);

    // ground, lane and floor, each a few millimetres over the one below
    const my = (D - L) / 2;
    flat(-100, my - 100, 100, my + 100, 0, C.ground);
    flat(x0, -L - 0.6, x1, 0, 0.004, C.lane);
    flat(-hw, 0, hw, D, 0.004, C.floor);

    if (opts.grid) {
      // a line a metre, every fifth stronger, as in the plan
      const line = (ax, ay, bx, by, strong) => {
        const t = strong ? 0.022 : 0.014;
        if (ax === bx) flat(ax - t, ay, ax + t, by, 0.008, strong ? C.gridStrong : C.grid);
        else flat(ax, ay - t, bx, ay + t, 0.008, strong ? C.gridStrong : C.grid);
      };
      for (let i = 1; i < G.width; i++) {
        const x = -hw + i;
        line(x, 0, x, D, i % 5 === 0);
        if (x > x0 + 0.03 && x < x1 - 0.03) line(x, -L, x, 0, i % 5 === 0);
      }
      for (let j = -Math.floor(L); j < D; j++) {
        if (j === 0) continue;
        if (j > 0) line(-hw, j, hw, j, j % 5 === 0);
        else line(x0, j, x1, j, j % 5 === 0);
      }
    }

    // floor paint: the hazard line on the door line, the two-way arrow behind the start
    flat(x0, -0.05, x1, 0.05, 0.011, C.wall);
    for (let x = x0; x < x1 - 1e-6; x += 0.4) flat(x, -0.05, Math.min(x + 0.2, x1), 0.05, 0.012, C.paint);
    {
      const cx = world.door.cx;
      const head = Math.min(0.5, world.door.width * 0.28);
      const shaft = head * 0.22;
      const a = -L + 0.28;
      const b = -L + 1.3;
      const hl = head * 0.62;
      const z = 0.011;
      facing(m, [[cx, b, z], [cx - head / 2, b - hl, z], [cx + head / 2, b - hl, z]], up, C.paint);
      facing(m, [[cx, a, z], [cx + head / 2, a + hl, z], [cx - head / 2, a + hl, z]], up, C.paint);
      flat(cx - shaft / 2, a + hl, cx + shaft / 2, b - hl, z, C.paint);
    }

    // garage walls, outward of the interior lines, and the beam over the door
    // painted darker to a metre, as garages often are: the line along the
    // walls shows how far away they are when the hood hides the floor
    const wall = (ax, ay, bx, by) => {
      box(m, ax, ay, 0, bx, by, DADO, { side: C.dado });
      box(m, ax, ay, DADO, bx, by, H, { side: C.concrete, top: C.roof });
    };
    wall(-hw - T, -T, -hw, D + T);
    wall(hw, -T, hw + T, D + T);
    wall(-hw, D, hw, D + T);
    if (x0 > -hw + 1e-6) wall(-hw, -T, x0, 0);
    if (x1 < hw - 1e-6) wall(x1, -T, hw, 0);
    box(m, x0, -T, F.LINTEL_HEIGHT, x1, 0, H, { side: C.concrete, top: C.roof });
    // a flat roof; its underside is the ceiling
    box(m, -hw - T, -T, H, hw + T, D + T, H + 0.12, { side: C.roof, top: C.roof, bottom: C.ceiling });
    // a strip light or two along the ceiling
    const lamps = Math.max(1, Math.min(3, Math.round(D / 4)));
    for (let i = 0; i < lamps; i++) {
      const y = (D * (i + 0.5)) / lamps;
      const len = Math.min(1.4, G.width * 0.3);
      facing(m, [[-len / 2, y - 0.08, H - 0.01], [len / 2, y - 0.08, H - 0.01], [len / 2, y + 0.08, H - 0.01], [-len / 2, y + 0.08, H - 0.01]], [0, 0, -1], C.headlight, 1);
    }

    // door jambs in hazard stripes, on the jamb and round the corner on the front
    const bands = Math.ceil(F.LINTEL_HEIGHT / 0.15);
    for (let i = 0; i < bands; i++) {
      const z0 = i * 0.15;
      const z1 = Math.min(F.LINTEL_HEIGHT, z0 + 0.15);
      const col = i % 2 ? C.wall : C.paint;
      facing(m, [[x0 + 0.003, -T, z0], [x0 + 0.003, 0, z0], [x0 + 0.003, 0, z1], [x0 + 0.003, -T, z1]], [1, 0, 0], col);
      facing(m, [[x1 - 0.003, -T, z0], [x1 - 0.003, 0, z0], [x1 - 0.003, 0, z1], [x1 - 0.003, -T, z1]], [-1, 0, 0], col);
      facing(m, [[x0 - 0.12, -T - 0.003, z0], [x0, -T - 0.003, z0], [x0, -T - 0.003, z1], [x0 - 0.12, -T - 0.003, z1]], [0, -1, 0], col);
      facing(m, [[x1, -T - 0.003, z0], [x1 + 0.12, -T - 0.003, z0], [x1 + 0.12, -T - 0.003, z1], [x1, -T - 0.003, z1]], [0, -1, 0], col);
    }

    // the lane's low walls, and the striped barrier across its end
    const kerb = { side: C.kerb, top: mix(C.kerb, C.floor, 0.25) };
    const endY = -L - 0.15;
    box(m, x0 - K, endY, 0, x0, -T, F.LANE_WALL_HEIGHT, kerb);
    box(m, x1, endY, 0, x1 + K, -T, F.LANE_WALL_HEIGHT, kerb);
    const n = Math.max(2, Math.round((x1 - x0) / 0.3));
    for (let i = 0; i < n; i++) {
      const a = x0 + ((x1 - x0) * i) / n;
      const b = x0 + ((x1 - x0) * (i + 1)) / n;
      box(m, a, endY, 0, b, -L, F.END_BARRIER_HEIGHT, i % 2 ? C.wall : C.paint);
    }

    for (const o of world.obstacles) obstacle(m, o);
    return m;
  }

  function obstacle(m, o) {
    const p = o.poly;
    const ring = (z) => [[p[0], p[1], z], [p[2], p[3], z], [p[4], p[5], z], [p[6], p[7], z]];
    const block = (z0, z1, paint) => hexa(m, ring(z0).concat(ring(z1)), paint);
    if (o.kind === 'pillar') {
      // concrete to the ceiling, hazard paint round its foot
      for (let i = 0; i < 4; i++) block(i * 0.15, (i + 1) * 0.15, { side: i % 2 ? C.wall : C.paint, top: C.concrete });
      block(0.6, F.WALL_HEIGHT, { side: C.concrete, top: C.concrete });
      return;
    }
    const c = Math.cos(o.rot * DEG);
    const s = Math.sin(o.rot * DEG);
    // local: x across (w), y along (h), z up
    const at = (lx, ly, z) => [o.x + lx * c - ly * s, o.y + lx * s + ly * c, z];
    const hw = o.w / 2;
    const hh = o.h / 2;
    if (o.kind === 'car') {
      // a parked car, nose towards +y as in the plan
      const k = Math.min(1, o.w / 1.8);
      const lift = 0.25;
      const belt = 0.85;
      const top = 1.45;
      const wy = Math.min(0.32, hh * 0.3);
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const cx = sx * Math.max(0, hw - 0.14 * k);
        const cy = sy * hh * 0.64;
        const tw = 0.11 * k;
        hexa(m, [at(cx - tw, cy - wy, 0), at(cx + tw, cy - wy, 0), at(cx + tw, cy + wy, 0), at(cx - tw, cy + wy, 0), at(cx - tw, cy - wy, 0.55), at(cx + tw, cy - wy, 0.55), at(cx + tw, cy + wy, 0.55), at(cx - tw, cy + wy, 0.55)], C.tyre);
      }
      const bi = 0.05 * k;
      hexa(m, [at(-hw, -hh, lift), at(hw, -hh, lift), at(hw, hh, lift), at(-hw, hh, lift), at(-hw + bi, -hh + bi, belt), at(hw - bi, -hh + bi, belt), at(hw - bi, hh - bi, belt), at(-hw + bi, hh - bi, belt)], { side: C.parked, top: C.parked, bottom: C.tyre });
      const i0 = 0.08 * k;
      const i1 = 0.2 * k;
      hexa(m, [at(-hw + i0, -0.34 * o.h, belt), at(hw - i0, -0.34 * o.h, belt), at(hw - i0, 0.27 * o.h, belt), at(-hw + i0, 0.27 * o.h, belt), at(-hw + i1, -0.25 * o.h, top), at(hw - i1, -0.25 * o.h, top), at(hw - i1, 0.1 * o.h, top), at(-hw + i1, 0.1 * o.h, top)], { side: C.glass, top: mix(C.parked, C.glint, 0.1) });
      // lamps: white at the nose, red at the tail
      const lw = Math.min(0.42, hw * 0.45);
      const ahead = [-s, c, 0];
      const behind = [s, -c, 0];
      for (const sx of [-1, 1]) {
        const a = sx * (hw - 0.08 * k - lw);
        const b = sx * (hw - 0.08 * k);
        facing(m, [at(a, hh + 0.004, 0.62), at(b, hh + 0.004, 0.62), at(b, hh + 0.004, 0.74), at(a, hh + 0.004, 0.74)], ahead, C.headlight);
        facing(m, [at(a, -hh - 0.004, 0.64), at(b, -hh - 0.004, 0.64), at(b, -hh - 0.004, 0.76), at(a, -hh - 0.004, 0.76)], behind, C.taillight);
      }
      return;
    }
    // a box, taped across the top as the plan marks it
    block(0, 1, { side: C.obstacle, top: mix(C.obstacle, C.glint, 0.12) });
    const t = 0.03;
    for (const [a, b] of [[0, 2], [1, 3]]) {
      const ax = p[a * 2];
      const ay = p[a * 2 + 1];
      const bx = p[b * 2];
      const by = p[b * 2 + 1];
      const l = Math.hypot(bx - ax, by - ay) || 1;
      const nx = (-(by - ay) / l) * t;
      const ny = ((bx - ax) / l) * t;
      facing(m, [[ax + nx, ay + ny, 1.003], [bx + nx, by + ny, 1.003], [bx - nx, by - ny, 1.003], [ax - nx, ay - ny, 1.003]], [0, 0, 1], C.obstacleEdge);
    }
  }

  // -------------------------------------------------------------- the car

  function buildCar() {
    const m = [];
    const sh = F.carShape(car);
    const { front: xf, rear: xr, halfW: hw, sill, belt, noseZ, cowlX, headerX, dashX, bPillarX, roofRearX, deckX, roofZ, roofThick } = sh;
    const body = C.car;
    const trim = C.trim;
    const under = C.tyre;

    // hood, from the windscreen down to the nose; its sides lean in a little
    hexa(m, [[cowlX, -hw, sill], [xf, -hw, sill], [xf, hw, sill], [cowlX, hw, sill], [cowlX, -hw + 0.03, belt], [xf, -hw + 0.07, noseZ], [xf, hw - 0.07, noseZ], [cowlX, hw - 0.03, belt]], { bottom: under, nx: trim, side: body, top: body });
    // creases along the hood, which show its slope
    const hoodZ = (x) => belt + ((noseZ - belt) * (x - cowlX)) / (xf - cowlX) + 0.005;
    const crease = mix(C.car, C.carEdge, 0.45);
    for (const s of [1, -1]) {
      const a = cowlX + 0.06;
      const b = xf - 0.18;
      const ya = s * Math.max(0.1, hw - 0.3);
      const yb = s * Math.max(0.1, hw - 0.4);
      facing(m, [[a, ya - 0.012, hoodZ(a)], [b, yb - 0.012, hoodZ(b)], [b, yb + 0.012, hoodZ(b)], [a, ya + 0.012, hoodZ(a)]], [0, 0, 1], crease);
    }
    // boot deck, rising a little to a lip at the tail: seen edge-on it would
    // not show at the foot of the rear-view mirror, as a real one does
    hexa(m, [[xr, -hw, sill], [deckX, -hw, sill], [deckX, hw, sill], [xr, hw, sill], [xr, -hw + 0.06, belt + 0.03], [deckX, -hw + 0.03, belt - 0.02], [deckX, hw - 0.03, belt - 0.02], [xr, hw - 0.06, belt + 0.03]], { bottom: under, px: trim, side: body, top: body });
    // doors, dark inside
    const door = (s) => (name, n) => (n[1] * s < -0.5 || name === 'top' ? trim : name === 'bottom' ? under : body);
    box(m, deckX, hw - 0.06, sill, cowlX, hw, belt, door(1));
    box(m, deckX, -hw, sill, cowlX, -hw + 0.06, belt, door(-1));
    facing(m, [[deckX, -hw + 0.06, sh.floorZ], [cowlX, -hw + 0.06, sh.floorZ], [cowlX, hw - 0.06, sh.floorZ], [deckX, hw - 0.06, sh.floorZ]], [0, 0, 1], mix(trim, [0, 0, 0], 0.2));
    // dashboard
    hexa(m, [[dashX, -hw + 0.06, 0.45], [cowlX, -hw + 0.06, 0.45], [cowlX, hw - 0.06, 0.45], [dashX, hw - 0.06, 0.45], [dashX, -hw + 0.06, belt - 0.04], [cowlX, -hw + 0.06, belt - 0.01], [cowlX, hw - 0.06, belt - 0.01], [dashX, hw - 0.06, belt - 0.04]], { top: mix(trim, C.liner, 0.35), side: trim });

    // roof and pillars: the car's colour outside, trim inside
    const cabin = [(deckX + cowlX) / 2, 0, belt + 0.25];
    const shell = (name, n, at) => (dot(n, sub(cabin, at)) > 0 ? trim : body);
    box(m, roofRearX, -hw + 0.1, roofZ - roofThick, headerX, hw - 0.1, roofZ, { top: C.carRoof, bottom: C.liner, side: body });
    for (const s of [1, -1]) {
      beam(m, [cowlX - 0.03, s * (hw - 0.07), belt], [headerX + 0.03, s * (hw - 0.13), roofZ - 0.035], 0.06, 0.08, shell);
      beam(m, [bPillarX, s * (hw - 0.06), belt], [bPillarX, s * (hw - 0.12), roofZ - 0.035], 0.06, 0.1, shell);
      beam(m, [deckX + 0.08, s * (hw - 0.07), belt], [roofRearX + 0.1, s * (hw - 0.13), roofZ - 0.035], 0.06, 0.2, shell);
      // side glass, seen from outside only (the door mirrors see it; the driver looks through)
      facing(m, [[cowlX - 0.06, s * (hw - 0.035), belt + 0.005], [deckX + 0.12, s * (hw - 0.035), belt + 0.005], [roofRearX + 0.12, s * (hw - 0.105), roofZ - roofThick], [headerX + 0.02, s * (hw - 0.105), roofZ - roofThick]], [0, s, 0], mix(C.glass, C.car, 0.12));
    }

    // the rear wheels; the front pair turns, so it is drawn on its own
    const tw = sh.wheelW;
    const ty = car.track / 2;
    const tread = C.tyre;
    const hub = mix(C.tyre, C.concrete, 0.3);
    for (const s of [1, -1]) {
      const w = [];
      wheel(w, sh.wheelR, tw, tread, hub);
      for (let i = 0; i < w.length; i += STRIDE) {
        w[i + 1] += s * ty;
        w[i + 2] += sh.wheelR;
      }
      for (const v of w) m.push(v);
    }
    const wm = [];
    wheel(wm, sh.wheelR, tw, tread, hub);
    upload(mesh.wheel, wm);
    return m;
  }

  // The paths of the leading corners along the steering arc, as ribbons just
  // over the floor: forward from the nose, backward (dashed) from the tail.
  function buildGuides(state, gear) {
    const m = [];
    if (!opts.guides || !state || state.done || (model && model.done)) return m;
    const hw = car.width / 2;
    const steps = 36;
    for (const dir of [1, -1]) {
      if ((dir > 0 && gear < 0) || (dir < 0 && gear > 0)) continue;
      const poses = arcPoses(state, state.steer, car.wheelbase, dir * GUIDE_LEN, steps);
      const lead = dir > 0 ? car.wheelbase + car.frontOverhang : -car.rearOverhang;
      const col = dir > 0 ? C.fwd : C.rev;
      for (const side of [1, -1]) {
        const pts = poses.map((p) => [p.x + lead * Math.cos(p.th) - side * hw * Math.sin(p.th), p.y + lead * Math.sin(p.th) + side * hw * Math.cos(p.th)]);
        const nrm = pts.map((p, i) => {
          const a = pts[Math.max(0, i - 1)];
          const b = pts[Math.min(steps, i + 1)];
          const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          return [(-(b[1] - a[1]) / l) * (GUIDE_W / 2), ((b[0] - a[0]) / l) * (GUIDE_W / 2)];
        });
        const z = 0.016;
        for (let i = 0; i < steps; i++) {
          // backwards in dashes of 30 cm, as the plan draws it
          const s = (GUIDE_LEN * (i + 0.5)) / steps;
          if (dir < 0 && s % 0.45 > 0.3) continue;
          const a = pts[i];
          const b = pts[i + 1];
          const na = nrm[i];
          const nb = nrm[i + 1];
          facing(m, [[a[0] - na[0], a[1] - na[1], z], [b[0] - nb[0], b[1] - nb[1], z], [b[0] + nb[0], b[1] + nb[1], z], [a[0] + na[0], a[1] + na[1], z]], [0, 0, 1], col, 0.55);
        }
      }
    }
    return m;
  }

  // -------------------------------------------------------------- drawing

  function bindMesh(target) {
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buf);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE * 4, 0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, STRIDE * 4, 12);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, STRIDE * 4, 24);
  }

  function drawMesh(target, matrix) {
    if (!target.count) return;
    bindMesh(target);
    gl.uniformMatrix4fv(P.uModel, false, matrix);
    gl.drawArrays(gl.TRIANGLES, 0, target.count);
  }

  // One camera's picture into the current viewport. A mirror's is flipped
  // left to right, which turns every triangle's winding round.
  function pass(cam, fovy, aspect, flip, pose, wheelR) {
    const fog = C.horizon;
    gl.clearColor(fog[0], fog[1], fog[2], 1);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | (stencil ? gl.STENCIL_BUFFER_BIT : 0));
    const proj = F.perspective(fovy, aspect, F.NEAR, F.FAR);
    if (flip) proj[0] = -proj[0];
    const vp = F.mul(proj, F.viewMatrix(cam, cam.yaw, cam.pitch));
    const basis = F.cameraBasis(cam.yaw, cam.pitch);
    const tanY = Math.tan(fovy / 2);

    // sky
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    gl.useProgram(Q.p);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    gl.enableVertexAttribArray(0);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.sky.buf);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.uniform3fv(Q.uF, basis.f);
    gl.uniform3fv(Q.uR, basis.r);
    gl.uniform3fv(Q.uU, basis.u);
    gl.uniform2f(Q.uTan, (flip ? -1 : 1) * tanY * aspect, tanY);
    gl.uniform3fv(Q.uSky, C.sky);
    gl.uniform3fv(Q.uHorizon, C.horizon);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // everything else
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.frontFace(flip ? gl.CW : gl.CCW);
    gl.depthMask(true);
    gl.useProgram(P.p);
    gl.enableVertexAttribArray(1);
    gl.enableVertexAttribArray(2);
    gl.uniformMatrix4fv(P.uViewProj, false, vp);
    gl.uniform3fv(P.uSun, SUN);
    const G = world.garage;
    gl.uniform4f(P.uRoom, -G.width / 2 - 0.1, G.width / 2 + 0.1, -0.1, G.depth + 0.1);
    gl.uniform1f(P.uDay, light);
    gl.uniform3f(P.uEye, cam.x, cam.y, cam.z);
    gl.uniform3fv(P.uFog, fog);
    const nose = car.wheelbase + car.frontOverhang;
    const c = Math.cos(pose.th);
    const s = Math.sin(pose.th);
    gl.uniform3f(P.uHeadPos, pose.x + nose * c, pose.y + nose * s, 0.65);
    gl.uniform3f(P.uHeadDir, c, s, -0.08);
    gl.uniform1f(P.uHead, clamp((0.8 - light) * 1.4, 0, 0.8));
    gl.uniform4f(P.uTint, 0, 0, 0, 0);
    gl.uniform1f(P.uAlpha, 1);
    gl.uniform2f(P.uFade, -2, -1);

    drawMesh(mesh.world, IDENTITY);
    // The guides go down before the car, marking in the stencil where the
    // world lets them show. The hood hides the ground for metres ahead of the
    // bumper, as in a real car, so once the car is drawn those marked pixels
    // get the guides again, faint, as a see-through bonnet shows them; walls
    // still hide what lies behind them.
    const ghost = stencil && mesh.guides.count > 0;
    if (ghost) {
      gl.enable(gl.STENCIL_TEST);
      gl.stencilFunc(gl.ALWAYS, 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    }
    drawMesh(mesh.guides, IDENTITY);
    if (ghost) gl.disable(gl.STENCIL_TEST);
    const body = F.modelMatrix(pose.x, pose.y, 0, pose.th);
    drawMesh(mesh.car, body);
    const wa = wheelAngles(model.state.steer || 0, car);
    drawMesh(mesh.wheel, F.mul(body, F.modelMatrix(car.wheelbase, car.track / 2, wheelR, wa.left)));
    drawMesh(mesh.wheel, F.mul(body, F.modelMatrix(car.wheelbase, -car.track / 2, wheelR, wa.right)));
    if (ghost) {
      gl.enable(gl.STENCIL_TEST);
      gl.stencilFunc(gl.EQUAL, 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      // only where something nearer than the guide was drawn over it, the
      // car: a guide nothing covers keeps its own colour (as in the mirrors)
      gl.depthFunc(gl.GREATER);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      // lighter, so a blue line still shows on a blue hood; faint near the
      // eye, where the line starts under the dashboard
      gl.uniform4f(P.uTint, 1, 1, 1, 0.45);
      gl.uniform1f(P.uAlpha, 0.75);
      gl.uniform2f(P.uFade, 1.6, 4.2);
      drawMesh(mesh.guides, IDENTITY);
      gl.uniform4f(P.uTint, 0, 0, 0, 0);
      gl.uniform1f(P.uAlpha, 1);
      gl.uniform2f(P.uFade, -2, -1);
      gl.disable(gl.BLEND);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.STENCIL_TEST);
    }
    gl.frontFace(gl.CCW);
  }

  // The main camera as it stands: the eye, the head's turn and its tilt.
  function mainCam(pose) {
    const e = F.eyePose(car, pose, opts.seat);
    return { x: e.x, y: e.y, z: e.z, yaw: pose.th + look.yaw + glance, pitch: F.EYE_PITCH + look.pitch };
  }

  const gearOf = (m) => Math.sign(m.gear || 0);

  function render() {
    const st = model.state;
    const pose = { x: st.x, y: st.y, th: st.th };
    const gear = gearOf(model);
    if (worldDirty) {
      upload(mesh.world, buildWorld());
      worldDirty = false;
    }
    if (carDirty) {
      upload(mesh.car, buildCar());
      carDirty = false;
      guideAt.fill(NaN);
    }
    const done = !!(st.done || model.done);
    if (guideAt[0] !== st.x || guideAt[1] !== st.y || guideAt[2] !== st.th || guideAt[3] !== st.steer || guideAt[4] !== gear || guideAt[5] !== +done || guideAt[6] !== +opts.guides) {
      upload(mesh.guides, buildGuides(st, gear), gl.DYNAMIC_DRAW);
      guideAt.set([st.x, st.y, st.th, st.steer, gear, +done, +opts.guides]);
    }

    const W = gl.drawingBufferWidth;
    const H = gl.drawingBufferHeight;
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, W, H);
    const aspect = view.w / view.h;
    const wheelR = F.carShape(car).wheelR;
    pass(mainCam(pose), F.viewFov(aspect), aspect, false, pose, wheelR);

    if (opts.mirrors) {
      const rig = F.mirrorRig(car, pose, opts.seat, { reversing: gear < 0, dip: opts.dip });
      const sx = W / view.w;
      const sy = H / view.h;
      gl.enable(gl.SCISSOR_TEST);
      for (const key of ['rear', 'left', 'right']) {
        const r = rects[key];
        if (!r) continue;
        const g = F.mirrorGlass(r);
        const px0 = Math.floor(g.x * sx);
        const px1 = Math.ceil((g.x + g.w) * sx);
        const py0 = Math.floor((view.h - g.y - g.h) * sy);
        const py1 = Math.ceil((view.h - g.y) * sy);
        if (px1 - px0 < 2 || py1 - py0 < 2) continue;
        gl.scissor(px0, py0, px1 - px0, py1 - py0);
        gl.viewport(px0, py0, px1 - px0, py1 - py0);
        const cam = rig[key];
        const a = (px1 - px0) / (py1 - py0);
        pass(cam, 2 * Math.atan(Math.tan(cam.hfov / 2) / a), a, true, pose, wheelR);
      }
      gl.disable(gl.SCISSOR_TEST);
    }
    drawOverlay(pose, gear);
    frames++;
  }

  // -------------------------------------------------------------- overlay

  function roundPath(g, x, y, w, h, r) {
    // r: [top-left, top-right, bottom-right, bottom-left]
    const q = r.map((v) => Math.max(0, Math.min(v, w / 2, h / 2)));
    g.moveTo(x + q[0], y);
    g.arcTo(x + w, y, x + w, y + h, q[1]);
    g.arcTo(x + w, y + h, x, y + h, q[2]);
    g.arcTo(x, y + h, x, y, q[3]);
    g.arcTo(x, y, x + w, y, q[0]);
    g.closePath();
  }

  function housing(g, r, key) {
    const radii = F.mirrorRadii(r, key);
    const glass = F.mirrorGlass(r);
    const b = glass.x - r.x;
    const inner = radii.map((v) => Math.max(2, v - b));
    g.beginPath();
    roundPath(g, r.x, r.y, r.w, r.h, radii);
    roundPath(g, glass.x, glass.y, glass.w, glass.h, inner);
    g.fillStyle = css(C.mirror);
    g.fill('evenodd');
    // a lighter rim, and a little sheen across the top of the glass
    g.beginPath();
    roundPath(g, r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, radii);
    g.strokeStyle = css(mix(C.mirror, C.glint, 0.28), 0.9);
    g.lineWidth = 1;
    g.stroke();
    g.save();
    g.beginPath();
    roundPath(g, glass.x, glass.y, glass.w, glass.h, inner);
    g.clip();
    const sheen = g.createLinearGradient(0, glass.y, 0, glass.y + glass.h * 0.45);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
    g.fillStyle = sheen;
    g.fillRect(glass.x, glass.y, glass.w, glass.h * 0.45);
    g.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    g.lineWidth = 1.5;
    g.stroke();
    g.restore();
  }

  function panel(g, r) {
    g.beginPath();
    roundPath(g, r.x, r.y, r.w, r.h, [6, 6, 6, 6]);
    g.fillStyle = css(C.panel, 0.9);
    g.fill();
    g.strokeStyle = css(C.ink, 0.22);
    g.lineWidth = 1;
    g.stroke();
  }

  function readZones() {
    const list = model && model.reading && Array.isArray(model.reading.sensors) ? model.reading.sensors : [];
    for (let i = 0; i < 8; i++) {
      zones[i] = 0;
      dists[i] = Infinity;
    }
    for (const r of list) {
      const i = r ? F.SENSOR_IDS.indexOf(r.id) : -1;
      if (i < 0) continue;
      const dist = typeof r.dist === 'number' ? r.dist : Infinity;
      const range = typeof r.range === 'number' ? r.range : F.SENSOR_RANGE[r.id];
      zones[i] = typeof r.zone === 'number' ? clamp(r.zone | 0, 0, 3) : F.sensorZone(dist, range);
      dists[i] = zones[i] ? dist : Infinity;
    }
  }

  const zoneColour = (z) => (z >= 3 ? C.contact : z === 2 ? C.warn : C.ok);

  function drawMap(g, r, pose) {
    const G = world.garage;
    const hw = G.width / 2;
    const D = G.depth;
    const L = world.laneLen;
    const T = F.WALL_THICK;
    const { x0, x1 } = world.door;
    panel(g, r);
    const pad = 7;
    const minX = -hw - T;
    const maxX = hw + T;
    const minY = -L - 0.3;
    const maxY = D + T;
    const s = Math.min((r.w - 2 * pad) / (maxX - minX), (r.h - 2 * pad) / (maxY - minY));
    const ox = r.x + r.w / 2 - ((minX + maxX) / 2) * s;
    const oy = r.y + r.h / 2 + ((minY + maxY) / 2) * s;
    const X = (x) => ox + x * s;
    const Y = (y) => oy - y * s;
    g.save();
    g.beginPath();
    roundPath(g, r.x + 1, r.y + 1, r.w - 2, r.h - 2, [5, 5, 5, 5]);
    g.clip();
    g.fillStyle = css(C.lane);
    g.fillRect(X(x0), Y(0), (x1 - x0) * s, L * s);
    g.fillStyle = css(C.floor);
    g.fillRect(X(-hw), Y(D), 2 * hw * s, D * s);
    const t = Math.max(1.5, T * s);
    g.fillStyle = css(C.wall);
    g.fillRect(X(-hw) - t, Y(D) - t, t, D * s + 2 * t);
    g.fillRect(X(hw), Y(D) - t, t, D * s + 2 * t);
    g.fillRect(X(-hw) - t, Y(D) - t, 2 * hw * s + 2 * t, t);
    g.fillRect(X(-hw) - t, Y(0), X(x0) - X(-hw) + t, t);
    g.fillRect(X(x1), Y(0), X(hw) - X(x1) + t, t);
    const k = Math.max(1, F.LANE_WALL_THICK * s);
    g.fillStyle = css(C.kerb);
    g.fillRect(X(x0) - k, Y(0), k, L * s);
    g.fillRect(X(x1), Y(0), k, L * s);
    g.fillStyle = css(C.paint);
    g.fillRect(X(x0), Y(0) - Math.max(1, 0.05 * s), (x1 - x0) * s, Math.max(1.5, 0.1 * s));
    g.fillRect(X(x0), Y(-L) - 1, (x1 - x0) * s, 2);

    for (const o of world.obstacles) {
      g.beginPath();
      for (let i = 0; i < 8; i += 2) g.lineTo(X(o.poly[i]), Y(o.poly[i + 1]));
      g.closePath();
      g.fillStyle = css(o.kind === 'pillar' ? C.wall : o.kind === 'car' ? C.parked : C.obstacle);
      g.fill();
      g.strokeStyle = css(C.obstacleEdge, 0.8);
      g.lineWidth = 1;
      g.stroke();
    }

    // where the driver is looking
    const cam = mainCam(pose);
    const aspect = view.w / view.h;
    const half = Math.atan(Math.tan(F.viewFov(aspect) / 2) * aspect);
    const reach = 3.2;
    g.beginPath();
    g.moveTo(X(cam.x), Y(cam.y));
    g.lineTo(X(cam.x + reach * Math.cos(cam.yaw + half)), Y(cam.y + reach * Math.sin(cam.yaw + half)));
    g.lineTo(X(cam.x + reach * Math.cos(cam.yaw - half)), Y(cam.y + reach * Math.sin(cam.yaw - half)));
    g.closePath();
    g.fillStyle = css(C.fwd, 0.18);
    g.fill();

    // the car, with a mark at its nose
    const cc = carCorners(pose, car);
    g.beginPath();
    for (const p of cc) g.lineTo(X(p.x), Y(p.y));
    g.closePath();
    g.fillStyle = css(C.car);
    g.fill();
    g.strokeStyle = css(C.carEdge);
    g.lineWidth = 1;
    g.stroke();
    const c = Math.cos(pose.th);
    const sn = Math.sin(pose.th);
    const nose = car.wheelbase + car.frontOverhang - 0.25;
    const hwc = car.width / 2;
    g.beginPath();
    g.moveTo(X(pose.x + (nose + 0.15) * c), Y(pose.y + (nose + 0.15) * sn));
    g.lineTo(X(pose.x + (nose - 0.35) * c - hwc * 0.55 * sn), Y(pose.y + (nose - 0.35) * sn + hwc * 0.55 * c));
    g.lineTo(X(pose.x + (nose - 0.35) * c + hwc * 0.55 * sn), Y(pose.y + (nose - 0.35) * sn - hwc * 0.55 * c));
    g.closePath();
    g.fillStyle = 'rgba(255, 255, 255, 0.85)';
    g.fill();

    // what the sensors find, as short arcs just off the bumpers
    g.lineWidth = Math.max(2, 0.08 * s);
    g.lineCap = 'round';
    for (let i = 0; i < 8; i++) {
      if (!zones[i]) continue;
      const spot = F.sensorSpot(car, F.SENSOR_IDS[i]);
      const px = pose.x + spot.x * c - spot.y * sn;
      const py = pose.y + spot.x * sn + spot.y * c;
      const a = -(pose.th + spot.dir);
      g.beginPath();
      g.arc(X(px), Y(py), Math.max(3, 0.22 * s), a - 0.5, a + 0.5);
      g.strokeStyle = css(zoneColour(zones[i]));
      g.stroke();
    }
    g.lineCap = 'butt';
    g.restore();
  }

  // A car seen from above with three bands of arcs ahead of each sensor: the
  // nearer the obstacle, the more bands light up, in the zone's colour.
  function drawPdc(g, r, gear) {
    panel(g, r);
    const label = r.h >= 96 && r.w >= 64;
    const top = r.y + 4;
    const bottom = r.y + r.h - (label ? 18 : 4);
    const cx = r.x + r.w / 2;
    const cy = (top + bottom) / 2;
    const room = bottom - top;
    const ch = room * 0.4;
    const cw = Math.min(r.w * 0.34, ch * 0.5);
    // the car
    g.beginPath();
    roundPath(g, cx - cw / 2, cy - ch / 2, cw, ch, [cw * 0.3, cw * 0.3, cw * 0.2, cw * 0.2]);
    g.fillStyle = css(C.car);
    g.fill();
    g.fillStyle = css(C.glass);
    g.beginPath();
    roundPath(g, cx - cw * 0.36, cy - ch * 0.2, cw * 0.72, ch * 0.16, [2, 2, 1, 1]);
    roundPath(g, cx - cw * 0.33, cy + ch * 0.24, cw * 0.66, ch * 0.08, [1, 1, 2, 2]);
    g.fill();

    const bw = Math.max(2, room * 0.045);
    const step = bw + Math.max(1.5, room * 0.02);
    const offset = ch * 0.18; // arcs centred a little behind the bumper they wrap: flatter
    const spread = 21 * DEG;
    const gap = 2.5 * DEG;
    for (let i = 0; i < 8; i++) {
      const front = i < 4;
      const slot = front ? i : i - 4; // left to right on the screen
      const centreY = front ? cy + offset : cy - offset;
      const base = ch / 2 + offset + 3;
      const mid = front ? -Math.PI / 2 : Math.PI / 2;
      // screen left first for both groups
      const a0 = front ? mid - 2 * spread + slot * spread : mid + 2 * spread - (slot + 1) * spread;
      const z = zones[i];
      const dim = (front && gear < 0) || (!front && gear > 0) ? 0.55 : 1;
      for (let band = 0; band < 3; band++) {
        const lit = z > 0 && band >= 3 - z;
        g.beginPath();
        g.arc(cx, centreY, base + band * step + bw / 2, a0 + gap / 2, a0 + spread - gap / 2);
        g.lineWidth = bw;
        g.strokeStyle = lit ? css(zoneColour(z), dim) : css(C.ink, 0.12);
        g.stroke();
      }
    }
    if (label) {
      // the nearest reading of the group that sounds, or of either when stopped
      let best = Infinity;
      for (let i = 0; i < 8; i++) if ((gear >= 0 || i >= 4) && (gear <= 0 || i < 4)) best = Math.min(best, dists[i]);
      g.font = `700 11px ${font}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = css(C.ink, best < Infinity ? 1 : 0.45);
      g.fillText(best < Infinity ? (best < 0.995 ? `${Math.round(best * 100)} cm` : `${best.toFixed(2)} m`) : '–', cx, r.y + r.h - 10);
    }
  }

  function drawOverlay(pose, gear) {
    const g = octx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, overlay.width, overlay.height);
    g.setTransform(overlay.width / view.w, 0, 0, overlay.height / view.h, 0, 0);
    if (opts.mirrors) for (const key of ['rear', 'left', 'right']) if (rects[key]) housing(g, rects[key], key);
    if (rects.map) drawMap(g, rects.map, pose);
    if (rects.pdc) drawPdc(g, rects.pdc, gear);
  }

  // -------------------------------------------------------------- when to draw

  // Everything a frame shows, as numbers; a frame is drawn when one changes.
  function snapshot() {
    const st = model.state;
    readZones();
    want[0] = st.x;
    want[1] = st.y;
    want[2] = st.th;
    want[3] = st.steer || 0;
    want[4] = gearOf(model);
    want[5] = st.done || model.done ? 1 : 0;
    want[6] = look.yaw;
    want[7] = look.pitch;
    want[8] = glance;
    want[9] = view.w;
    want[10] = view.h;
    want[11] = view.dpr;
    want[12] = themeVer;
    want[13] = optVer;
    want[14] = worldVer;
    for (let i = 0; i < 8; i++) {
      want[15 + i] = zones[i];
      // the display letters the nearest distance to the centimetre
      want[23 + i] = zones[i] ? Math.round(dists[i] * 100) : -1;
    }
  }

  function ready() {
    const st = model && model.state;
    if (!st || !Number.isFinite(st.x) || !Number.isFinite(st.y) || !Number.isFinite(st.th)) return false;
    return active && !lost && world && car && view.w > 0 && view.h > 0 && !gl.isContextLost();
  }

  function update() {
    if (!ready()) return;
    snapshot();
    let same = true;
    for (let i = 0; i < 31 && same; i++) if (want[i] !== shown[i]) same = false;
    if (same) return;
    render();
    shown.set(want);
  }

  let raf = 0;
  let lastTick = 0;

  // Draws on the next animation frame: after a drag, a glance, a resize or a
  // new setting, which the page's own draw calls may not follow at once.
  function kick() {
    if (!raf && active && !lost && typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(tick);
  }

  function tick(t) {
    raf = 0;
    const dt = lastTick ? Math.min(0.1, Math.max(0, (t - lastTick) / 1000)) : 1 / 60;
    lastTick = t;
    const target = -glanceDir * F.GLANCE;
    if (glance !== target) {
      glance += (target - glance) * (1 - Math.exp(-dt / 0.06));
      if (Math.abs(target - glance) < 0.2 * DEG) glance = target;
    }
    update();
    if (glance !== target) kick();
    else lastTick = 0;
  }

  // -------------------------------------------------------------- size

  function resize(cssW, cssH) {
    const w = Math.max(0, Math.floor(cssW));
    const h = Math.max(0, Math.floor(cssH));
    if (!w || !h) return; // hidden: keep the last size until it shows again
    // the screen's pixel ratio, cut down so that a canvas stays within MAX_PIXELS
    const dpr = Math.min(window.devicePixelRatio || 1, 3, Math.sqrt(MAX_PIXELS / (w * h)));
    if (w === view.w && h === view.h && dpr === view.dpr) return;
    view.w = w;
    view.h = h;
    view.dpr = dpr;
    for (const c of [canvas, overlay]) {
      c.width = Math.max(1, Math.round(w * dpr));
      c.height = Math.max(1, Math.round(h * dpr));
    }
    layout();
    // Setting a canvas's size clears it. Draw again at once, before the
    // browser paints: a frame later it would show the cleared (black) canvas,
    // every frame while a window's edge is dragged.
    update();
    kick();
  }

  function layout() {
    rects = F.overlayLayout(view.w, view.h, { map: opts.map, mirrors: opts.mirrors, reserve: opts.reserve });
  }

  // rounded the same way as the observer's sizes: clientWidth rounds to the
  // nearest pixel, and a view a fraction of a pixel wide would be sized twice
  // in turn, once by each
  const measure = () => {
    const r = container.getBoundingClientRect();
    resize(r.width, r.height);
  };
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver((entries) => {
      const r = entries[entries.length - 1].contentRect;
      resize(r.width, r.height);
    }).observe(container);
  }
  // a change of zoom or screen changes the pixel ratio without a new size
  window.addEventListener('resize', measure);

  // -------------------------------------------------------------- pointer

  let drag = null;
  let lastTap = null;

  overlay.addEventListener('pointerdown', (e) => {
    if (!active || lost || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, yaw: look.yaw, pitch: look.pitch, moved: 0, t: performance.now() };
    try {
      overlay.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is gone already
    }
    overlay.style.cursor = 'grabbing';
  });

  overlay.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id || !active) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
    // the scene follows the pointer, as if held: a drag to the right turns the head left
    const k = F.viewFov(view.w / Math.max(1, view.h)) / Math.max(1, view.h);
    look.yaw = clamp(drag.yaw + dx * k, -F.LOOK_YAW, F.LOOK_YAW);
    look.pitch = clamp(drag.pitch + dy * k, -F.LOOK_PITCH, F.LOOK_PITCH);
    kick();
  });

  function endDrag(e, tap) {
    if (!drag || e.pointerId !== drag.id) return;
    const now = performance.now();
    if (tap && drag.moved < 8 && now - drag.t < 350) {
      // two taps close together look ahead again
      if (lastTap && now - lastTap.t < 400 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        resetLook();
        lastTap = null;
      } else lastTap = { t: now, x: e.clientX, y: e.clientY };
    }
    drag = null;
    overlay.style.cursor = 'grab';
  }

  overlay.addEventListener('pointerup', (e) => endDrag(e, true));
  overlay.addEventListener('pointercancel', (e) => endDrag(e, false));
  overlay.addEventListener('dblclick', (e) => {
    if (!active) return;
    e.preventDefault();
    resetLook();
  });

  // -------------------------------------------------------------- context

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault(); // so that it can come back
    lost = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    lost = false;
    try {
      initGL();
    } catch {
      lost = true; // nothing more to draw with
      return;
    }
    shown.fill(NaN);
    kick();
  });

  // -------------------------------------------------------------- API

  function setWorld(nextWorld, nextCar) {
    world = nextWorld;
    car = nextCar;
    worldDirty = true;
    carDirty = true;
    worldVer++;
    kick();
  }

  function setOptions(o = {}) {
    let relayout = false;
    if (o.seat !== undefined) {
      const seat = o.seat === 'right' ? 'right' : 'left';
      if (seat !== opts.seat) carDirty = true;
      opts.seat = seat;
    }
    for (const key of ['mirrors', 'dip', 'map', 'grid', 'guides']) {
      if (o[key] === undefined) continue;
      const v = !!o[key];
      if (v === opts[key]) continue;
      opts[key] = v;
      if (key === 'grid') worldDirty = true;
      if (key === 'map' || key === 'mirrors') relayout = true;
    }
    if (o.reserve && typeof o.reserve === 'object') {
      const w = Math.max(0, +o.reserve.w || 0);
      const h = Math.max(0, +o.reserve.h || 0);
      if (w !== opts.reserve.w || h !== opts.reserve.h) relayout = true;
      opts.reserve = { w, h };
    }
    if (relayout) layout();
    optVer++;
    kick();
  }

  function setActive(on) {
    const next = !!on;
    if (next === active) return;
    active = next;
    if (!active) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      drag = null;
      lastTap = null;
      overlay.style.cursor = 'grab';
      return;
    }
    shown.fill(NaN);
    measure();
    kick();
  }

  function draw(m) {
    if (m && m.state) model = m;
    update();
  }

  function resetLook() {
    look.yaw = 0;
    look.pitch = 0;
    kick();
  }

  // Turns the head by a step, as keys or a wheel might.
  function lookBy(dyaw, dpitch = 0) {
    look.yaw = clamp(look.yaw + (+dyaw || 0), -F.LOOK_YAW, F.LOOK_YAW);
    look.pitch = clamp(look.pitch + (+dpitch || 0), -F.LOOK_PITCH, F.LOOK_PITCH);
    kick();
  }

  function setGlance(dir) {
    glanceDir = dir < 0 ? -1 : dir > 0 ? 1 : 0;
    kick();
  }

  function freeSpot() {
    if (!view.w || !rects.free) return null;
    return { ...rects.free };
  }

  function info() {
    let eye = null;
    let yaw = null;
    let pitch = null;
    if (car && model && model.state) {
      const cam = mainCam(model.state);
      eye = { x: cam.x, y: cam.y, z: cam.z };
      yaw = cam.yaw;
      pitch = cam.pitch;
    }
    return {
      supported: true,
      active,
      webgl,
      frames,
      lost,
      eye,
      yaw,
      pitch,
      look: { yaw: look.yaw, pitch: look.pitch },
      glance,
      rects: JSON.parse(JSON.stringify(rects)),
      size: { w: view.w, h: view.h, dpr: view.dpr },
      options: { ...opts, reserve: { ...opts.reserve } },
    };
  }

  try {
    initGL();
  } catch {
    // a driver that cannot build these shaders is no better than none
    return unsupported();
  }
  readTheme();
  measure();

  return {
    supported: true,
    setWorld,
    setOptions,
    setActive,
    readTheme,
    draw,
    resetLook,
    look: lookBy,
    setGlance,
    freeSpot,
    info,
  };
}
