// Tests for the driver's view geometry: the car body and the eye, the mirror
// cameras, the matrices and the overlay layout.
// Run: node --test parking/tests/fpv-math.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../sim.js';
import * as F from '../fpv-math.js';

const { DEG } = S;
const PRESETS = S.CAR_PRESETS.map((p) => S.normalizeCar(p));
const SEATS = ['left', 'right'];

function near(actual, expected, tol, label) {
  if (!(Math.abs(actual - expected) <= tol)) assert.fail(`${label}: got ${actual}, want ${expected} (tolerance ${tol})`);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A world point in the frame of a pose: forward and to the left.
function toLocal(pose, p) {
  const dx = p.x - pose.x;
  const dy = p.y - pose.y;
  const c = Math.cos(pose.th);
  const s = Math.sin(pose.th);
  return { x: dx * c + dy * s, y: dy * c - dx * s };
}

const wrap = (a) => S.angleDiff(a, 0);

// ------------------------------------------------------------- the car

test('carHeight follows the width and stays within 1.35 - 2.1 m', () => {
  for (const car of PRESETS) near(F.carHeight(car), S.clamp(0.62 + 0.45 * car.width, 1.35, 2.1), 1e-12, car.width);
  assert.equal(F.carHeight({ width: 1 }), 1.35, 'the narrowest car is held at 1.35 m');
  near(F.carHeight({ width: 3 }), 1.97, 1e-12, 'the widest allowed car');
  assert.equal(F.carHeight({ width: 4 }), 2.1, 'and the cap above that');
});

test('eyeLocal: inside the body, above the hood, behind the windscreen base, for every preset and seat', () => {
  for (const car of PRESETS) {
    const sh = F.carShape(car);
    for (const seat of SEATS) {
      const e = F.eyeLocal(car, seat);
      const label = `${car.length} m car, ${seat} seat`;
      assert.ok(e.x > -car.rearOverhang && e.x < car.wheelbase + car.frontOverhang, `${label}: x inside the body`);
      assert.ok(Math.abs(e.y) < car.width / 2, `${label}: y inside the body`);
      assert.ok(e.z > 0 && e.z < F.carHeight(car), `${label}: under the roof`);
      near(e.z, F.carHeight(car) - 0.27, 1e-12, `${label}: eye height`);
      near(e.x, car.wheelbase + car.frontOverhang - S.clamp(0.45 * car.length, 1.6, 2.6), 1e-9, `${label}: eye x`);
      assert.ok(e.z > sh.belt + 0.15, `${label}: well above the hood`);
      assert.ok(e.x < sh.cowlX, `${label}: behind the windscreen base`);
      assert.ok(e.x < sh.headerX, `${label}: behind the windscreen top`);
      // the hood's top surface faces the eye: the eye is above the hood's plane
      const hoodAtEye = sh.belt + ((sh.belt - sh.noseZ) * (sh.cowlX - e.x)) / (sh.front - sh.cowlX);
      assert.ok(e.z > hoodAtEye + 0.05, `${label}: sees the top of the hood`);
      // and the hood hides the ground some way ahead of the bumper, as a real one does
      const blind = (e.z * (sh.front - e.x)) / (e.z - sh.noseZ) - (sh.front - e.x);
      assert.ok(blind > 1 && blind < 8, `${label}: ground hidden for ${blind.toFixed(2)} m ahead of the bumper`);
    }
    const l = F.eyeLocal(car, 'left');
    const r = F.eyeLocal(car, 'right');
    assert.ok(l.y > 0, 'a left-hand-drive car seats the driver on the left (+y)');
    assert.ok(r.y < 0, 'and a right-hand-drive car on the right');
    near(l.y, -r.y, 1e-12, 'seats mirror each other');
    near(l.y, car.width / 2 - 0.5, 1e-12, 'seat offset');
    assert.equal(l.x, r.x);
    assert.equal(l.z, r.z);
  }
  // the belt stays near the 0.75 - 0.95 m the presets should have
  for (const car of PRESETS) {
    const b = F.carShape(car).belt;
    assert.ok(b > 0.75 && b < 0.97, `belt ${b}`);
  }
});

test('carShape keeps its stations in order for any car', () => {
  const rnd = mulberry32(7);
  const cars = PRESETS.slice();
  for (let i = 0; i < 400; i++) {
    cars.push(S.normalizeCar({ length: 2 + rnd() * 10, width: 1 + rnd() * 2, wheelbase: 1 + rnd() * 10.8, frontOverhang: 0.1 + rnd() * 4.9 }));
  }
  for (const car of cars) {
    const sh = F.carShape(car);
    for (const [k, v] of Object.entries(sh)) assert.ok(Number.isFinite(v), `${k} finite`);
    const order = [sh.rear, sh.deckX, sh.roofRearX, sh.bPillarX, sh.eyeX, sh.headerX, sh.cowlX, sh.front];
    for (let i = 1; i < order.length; i++) assert.ok(order[i] >= order[i - 1] - 1e-9, `station ${i} in order (${order.join(', ')})`);
    assert.ok(sh.deckX > sh.rear && sh.eyeX > sh.bPillarX - 1e-9 && sh.cowlX > sh.eyeX && sh.front > sh.cowlX, 'strictly where it matters');
    assert.ok(sh.sill < sh.noseZ && sh.noseZ < sh.belt && sh.belt < sh.roofZ, 'heights in order');
    assert.ok(sh.wheelW / 2 + car.track / 2 < car.width / 2, 'wheels inside the body');
  }
});

test('eyePose turns and moves the eye with the car', () => {
  const car = S.normalizeCar(S.CAR_PRESETS[2]);
  for (const seat of SEATS) {
    const pose = { x: 2.5, y: -1.25, th: 0.7 };
    const e = F.eyeLocal(car, seat);
    const w = F.eyePose(car, pose, seat);
    near(w.x, pose.x + e.x * Math.cos(0.7) - e.y * Math.sin(0.7), 1e-12, 'x');
    near(w.y, pose.y + e.x * Math.sin(0.7) + e.y * Math.cos(0.7), 1e-12, 'y');
    near(w.z, e.z, 1e-12, 'z');
    near(w.yaw, 0.7, 1e-12, 'yaw');
    const back = toLocal(pose, w);
    near(back.x, e.x, 1e-12, 'round trip x');
    near(back.y, e.y, 1e-12, 'round trip y');
  }
});

// ------------------------------------------------------------- mirrors

test('mirrorRig: the rear-view camera looks straight back from the centre line under the roof', () => {
  for (const car of PRESETS) {
    for (const seat of SEATS) {
      const pose = { x: -0.4, y: 3.1, th: 2.2 };
      const rig = F.mirrorRig(car, pose, seat);
      const sh = F.carShape(car);
      const eye = F.eyeLocal(car, seat);
      const r = rig.rear;
      const l = toLocal(pose, r);
      near(wrap(r.yaw - pose.th), Math.PI, 1e-9, 'looks backwards');
      near(l.y, 0, 1e-9, 'on the centre line');
      assert.ok(l.x > eye.x && l.x < sh.cowlX, 'ahead of the driver, under the windscreen top');
      assert.ok(r.z > eye.z && r.z < sh.roofZ - sh.roofThick, 'between the eye and the roof');
      assert.ok(r.pitch < 0 && r.pitch > -10 * DEG, 'a little down');
      assert.ok(r.hfov >= 40 * DEG && r.hfov <= 50 * DEG, 'about 40 - 50 degrees across');
      // the boot deck shows at the foot of the image: its lip is below the camera's axis but in view
      const vfov = 2 * Math.atan(Math.tan(r.hfov / 2) / 3);
      const lipX = sh.rear;
      const lipZ = sh.belt + 0.03;
      const down = Math.atan2(r.z - lipZ, l.x - lipX);
      assert.ok(-down > r.pitch - vfov / 2 && -down < r.pitch, `deck lip in the lower half (${(-down / DEG).toFixed(1)} deg)`);
    }
  }
});

test('mirrorRig: door mirror cameras sit outboard and aim back and outwards', () => {
  for (const car of PRESETS) {
    for (const seat of SEATS) {
      const pose = { x: 1.1, y: -2.3, th: -0.9 };
      const rig = F.mirrorRig(car, pose, seat);
      const eye = F.eyeLocal(car, seat);
      for (const [key, side] of [['left', 1], ['right', -1]]) {
        const cam = rig[key];
        const l = toLocal(pose, cam);
        assert.ok(side * l.y > car.width / 2, `${key}: outboard of the body`);
        assert.ok(side * l.y < car.width / 2 + 0.25, `${key}: just outboard`);
        near(l.x, eye.x + 0.6, 1e-9, `${key}: about 0.6 m ahead of the eye`);
        assert.ok(cam.z > 0.85 && cam.z < 1.15, `${key}: about a metre up (${cam.z})`);
        const a = wrap(cam.yaw - pose.th); // aim in the car frame
        assert.ok(Math.cos(a) < -0.95, `${key}: looks back`);
        const out = side * Math.sin(a); // > 0: turned away from the car
        assert.ok(out > Math.sin(9.5 * DEG) && out < Math.sin(15 * DEG), `${key}: turned out ${(Math.asin(out) / DEG).toFixed(1)} deg`);
        assert.ok(cam.hfov >= 25 * DEG && cam.hfov <= 35 * DEG, `${key}: hfov`);
        assert.ok(cam.pitch < 0 && cam.pitch > -8 * DEG, `${key}: a little down`);
      }
      const driver = seat === 'left' ? rig.left : rig.right;
      const passenger = seat === 'left' ? rig.right : rig.left;
      assert.ok(passenger.hfov >= driver.hfov, 'the far mirror sees wider');
    }
  }
});

test('mirrorRig: door mirrors dip only when reversing with the dip on', () => {
  const car = S.normalizeCar(S.CAR_PRESETS[1]);
  const pose = { x: 0, y: 0, th: 0.3 };
  const base = F.mirrorRig(car, pose, 'left');
  const cases = [
    [{ reversing: true, dip: true }, true],
    [{ reversing: true, dip: false }, false],
    [{ reversing: false, dip: true }, false],
    [{ reversing: false, dip: false }, false],
    [{ reversing: true }, true], // dip defaults to on
  ];
  for (const [o, dips] of cases) {
    const rig = F.mirrorRig(car, pose, 'left', o);
    for (const key of ['left', 'right']) {
      near(rig[key].pitch, base[key].pitch - (dips ? 8 * DEG : 0), 1e-12, `${key} ${JSON.stringify(o)}`);
      for (const k of ['x', 'y', 'z', 'yaw', 'hfov']) assert.equal(rig[key][k], base[key][k], `${key}.${k} unchanged`);
    }
    assert.deepEqual(rig.rear, base.rear, 'the rear-view mirror never dips');
  }
});

test('mirrorRig: the car flank fills 15 - 30 % of each door mirror at its inner edge', () => {
  for (const car of PRESETS) {
    for (const seat of SEATS) {
      const pose = { x: 0, y: 0, th: 0 };
      const rig = F.mirrorRig(car, pose, seat);
      for (const [key, side] of [['left', 1], ['right', -1]]) {
        const cam = rig[key];
        const aspect = 1.45;
        const proj = F.perspective(2 * Math.atan(Math.tan(cam.hfov / 2) / aspect), aspect, F.NEAR, F.FAR);
        const vp = F.mul(proj, F.viewMatrix(cam, cam.yaw, cam.pitch));
        // the rear end of the flank, at sill height: where the car stops in the picture
        const corner = F.project(vp, [-car.rearOverhang, side * (car.width / 2), 0.5]);
        assert.ok(corner, `${key}: the flank's end is in front of the camera`);
        // unflipped, the car is on the camera's inner side: x < 0 for the left mirror
        const share = side > 0 ? (corner[0] + 1) / 2 : (1 - corner[0]) / 2;
        assert.ok(share >= 0.15 && share <= 0.3, `${car.length} m car, ${seat} seat, ${key}: flank share ${share.toFixed(3)}`);
        // flipped as a mirror, that is the right edge of the left mirror and the left edge of the right one
        const flipped = -corner[0];
        assert.ok(side > 0 ? flipped > 0.3 : flipped < -0.3, `${key}: flank at the inner edge after the flip`);
      }
    }
  }
});

test('mirrorRig: something behind the car on its left shows on the left of the rear-view mirror', () => {
  const car = S.normalizeCar(S.CAR_PRESETS[1]);
  const pose = { x: 0, y: 0, th: 0.4 };
  const rig = F.mirrorRig(car, pose, 'left');
  const cam = rig.rear;
  const aspect = 3;
  const proj = F.perspective(2 * Math.atan(Math.tan(cam.hfov / 2) / aspect), aspect, F.NEAR, F.FAR);
  proj[0] = -proj[0]; // as the renderer flips it
  const vp = F.mul(proj, F.viewMatrix(cam, cam.yaw, cam.pitch));
  const at = (lx, ly) => [pose.x + lx * Math.cos(pose.th) - ly * Math.sin(pose.th), pose.y + lx * Math.sin(pose.th) + ly * Math.cos(pose.th), 1];
  const left = F.project(vp, at(-5, 1));
  const right = F.project(vp, at(-5, -1));
  assert.ok(left[0] < 0, `car's left on the mirror's left (${left[0]})`);
  assert.ok(right[0] > 0, `car's right on the mirror's right (${right[0]})`);
});

// ------------------------------------------------------------- matrices

test('perspective, viewMatrix and project: ahead, left, right, up, behind', () => {
  const rnd = mulberry32(3);
  for (let i = 0; i < 200; i++) {
    const eye = { x: rnd() * 20 - 10, y: rnd() * 20 - 10, z: rnd() * 3 };
    const yaw = rnd() * 12 - 6;
    const pitch = (rnd() * 70 - 35) * DEG;
    const fovy = (40 + rnd() * 40) * DEG;
    const aspect = 0.5 + rnd() * 2;
    const vp = F.mul(F.perspective(fovy, aspect, F.NEAR, F.FAR), F.viewMatrix(eye, yaw, pitch));
    const { f, r, u } = F.cameraBasis(yaw, pitch);
    // a metres ahead, b to the right, c up, in the eye's own axes
    const pt = (a, b, c) => [eye.x + a * f[0] + b * r[0] + c * u[0], eye.y + a * f[1] + b * r[1] + c * u[1], eye.z + a * f[2] + b * r[2] + c * u[2]];
    const ahead = F.project(vp, pt(5, 0, 0));
    near(ahead[0], 0, 1e-5, 'ahead: x');
    near(ahead[1], 0, 1e-5, 'ahead: y');
    assert.ok(ahead[2] > -1 && ahead[2] < 1, 'ahead: inside the depth range');
    // the eye's left, in the world: turn the view direction a quarter counter-clockwise
    const lx = Math.cos(yaw + Math.PI / 2);
    const ly = Math.sin(yaw + Math.PI / 2);
    const left = F.project(vp, [eye.x + 5 * Math.cos(pitch) * Math.cos(yaw) + lx, eye.y + 5 * Math.cos(pitch) * Math.sin(yaw) + ly, eye.z + 5 * Math.sin(pitch)]);
    assert.ok(left[0] < 0, `a point to the left lands at x < 0 (${left[0]})`);
    assert.ok(F.project(vp, pt(5, 1, 0))[0] > 0, 'a point to the right lands at x > 0');
    assert.ok(F.project(vp, pt(5, 0, 1))[1] > 0, 'a point above lands at y > 0');
    assert.equal(F.project(vp, pt(-1, 0, 0)), null, 'behind the eye: null');
    assert.equal(F.project(vp, pt(-5, 3, 1)), null, 'behind and aside: null');
    near(F.project(vp, pt(F.NEAR, 0, 0))[2], -1, 1e-3, 'near plane at -1');
    near(F.project(vp, pt(F.FAR, 0, 0))[2], 1, 1e-3, 'far plane at 1');
    // the edge of the view
    near(F.project(vp, pt(4, 4 * Math.tan(fovy / 2) * aspect, 0))[0], 1, 1e-4, 'right edge');
    near(F.project(vp, pt(4, 0, 4 * Math.tan(fovy / 2)))[1], 1, 1e-4, 'top edge');
  }
  // world z is up: level, a higher point is higher on the screen
  const vp = F.mul(F.perspective(1, 1, 0.1, 100), F.viewMatrix([0, 0, 1], 0, 0));
  assert.ok(F.project(vp, [5, 0, 2])[1] > 0);
  assert.ok(F.project(vp, [5, 1, 1])[0] < 0, '+y is left when looking along +x');
});

test('mul, modelMatrix and cameraBasis', () => {
  const I = F.modelMatrix(0, 0, 0, 0);
  const m = F.mul(F.perspective(1.1, 1.3, 0.1, 50), F.viewMatrix({ x: 1, y: 2, z: 3 }, 0.4, -0.2));
  assert.deepEqual(Array.from(F.mul(I, m)), Array.from(m));
  assert.deepEqual(Array.from(F.mul(m, I)), Array.from(m));
  const a = F.modelMatrix(1, 2, 0.5, 0.7);
  const b = F.modelMatrix(-3, 0.25, 0, -1.9);
  const c = F.viewMatrix([0.5, -1, 1.2], 2.1, 0.3);
  const ab_c = F.mul(F.mul(a, b), c);
  const a_bc = F.mul(a, F.mul(b, c));
  for (let i = 0; i < 16; i++) near(ab_c[i], a_bc[i], 1e-5, `associative [${i}]`);
  // a model matrix turns, then moves
  const p = F.project(a, [1, 0, 0]);
  near(p[0], 1 + Math.cos(0.7), 1e-6, 'x');
  near(p[1], 2 + Math.sin(0.7), 1e-6, 'y');
  near(p[2], 0.5, 1e-6, 'z');
  const { f, r, u } = F.cameraBasis(0.8, 0.3);
  const dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  near(dot(f, r), 0, 1e-12, 'f.r');
  near(dot(f, u), 0, 1e-12, 'f.u');
  near(dot(r, u), 0, 1e-12, 'r.u');
  assert.ok(u[2] > 0, 'up is up');
});

test('viewFov: about 86 degrees across a landscape view, within 48 - 75 degrees up and down', () => {
  for (const aspect of [0.3, 0.5, 0.78, 1, 1.33, 1.78, 1.94, 2.16, 3, 5]) {
    const v = F.viewFov(aspect);
    assert.ok(v >= 48 * DEG - 1e-12 && v <= 75 * DEG + 1e-12, `aspect ${aspect}`);
  }
  near(2 * Math.atan(Math.tan(F.viewFov(16 / 9) / 2) * (16 / 9)), 86 * DEG, 1e-9, '16:9');
  assert.ok(F.viewFov(0.5) >= F.viewFov(1) && F.viewFov(1) >= F.viewFov(2), 'narrower views see further up and down');
});

// ------------------------------------------------------------- sensors

test('sensorZone follows the beep rule; sensorSpot puts sensors on the bumpers', () => {
  for (const id of F.SENSOR_IDS) {
    const range = F.SENSOR_RANGE[id];
    assert.equal(F.sensorZone(Infinity, range), 0);
    assert.equal(F.sensorZone(range, range), 0, 'off at the range');
    assert.equal(F.sensorZone(0, range), 3);
    assert.equal(F.sensorZone(0.3, range), 3, 'tone at 0.3 m');
    assert.equal(F.sensorZone(0.31, range), 2);
    assert.equal(F.sensorZone(0.59, range), 2);
    if (range > 0.6) assert.equal(F.sensorZone(0.6, range), 1);
  }
  const car = S.normalizeCar(S.CAR_PRESETS[1]);
  for (const id of F.SENSOR_IDS) {
    const s = F.sensorSpot(car, id);
    const front = id[0] === 'F';
    near(s.x, front ? car.wheelbase + car.frontOverhang : -car.rearOverhang, 1e-12, `${id} x`);
    assert.ok(id.endsWith('L') ? s.y > 0 : s.y < 0, `${id} side`);
    assert.ok(Math.abs(s.y) < car.width / 2, `${id} on the bumper`);
    assert.ok(front ? Math.cos(s.dir) > 0.6 : Math.cos(s.dir) < -0.6, `${id} looks out of its bumper`);
    if (id.length === 2) assert.ok(id.endsWith('L') ? Math.sin(s.dir) > 0.5 : Math.sin(s.dir) < -0.5, `${id} corner turned out`);
  }
});

// ------------------------------------------------------------- overlay

function sizes() {
  const out = [];
  const ws = [];
  const hs = [];
  for (let i = 0; i < 25; i++) ws.push(Math.round(240 * 16 ** (i / 24)));
  for (let i = 0; i < 10; i++) hs.push(Math.round(160 * 13.5 ** (i / 9)));
  for (const w of ws) for (const h of hs) out.push([w, h], [h, w]);
  // phones and laptops
  out.push([390, 500], [390, 844], [844, 390], [360, 640], [640, 360], [1360, 700], [1920, 1080], [1024, 768], [768, 1024]);
  return out;
}

const RESERVES = [{ w: 0, h: 0 }, { w: 44, h: 44 }, { w: 120, h: 44 }, { w: 160, h: 56 }];
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('overlayLayout: inside the view, nothing overlapping, at every size and both orientations', () => {
  const all = sizes();
  assert.ok(all.length >= 400, `${all.length} sizes`);
  let maps = 0;
  let frees = 0;
  let count = 0;
  for (const [w, h] of all) {
    for (const map of [true, false]) {
      for (const reserve of RESERVES) {
        const L = F.overlayLayout(w, h, { map, reserve });
        const label = `${w}x${h} map ${map} reserve ${reserve.w}x${reserve.h}`;
        count++;
        assert.ok(L.rear && L.left && L.right && L.pdc, `${label}: mirrors and sensor display present`);
        if (!map) assert.equal(L.map, null, `${label}: no map when off`);
        if (L.map) maps++;
        if (L.free) frees++;
        const boxes = [['rear', L.rear], ['left', L.left], ['right', L.right], ['map', L.map], ['pdc', L.pdc], ['free', L.free]].filter((e) => e[1]);
        for (const [k, r] of boxes) {
          assert.ok(r.w > 0 && r.h > 0, `${label}: ${k} has a size`);
          assert.ok(r.x >= 6 && r.y >= 6 && r.x + r.w <= w - 6 && r.y + r.h <= h - 6, `${label}: ${k} ${JSON.stringify(r)} keeps 6 px from the edges`);
        }
        if (reserve.w && reserve.h) boxes.push(['reserve', { x: w - reserve.w, y: 0, w: reserve.w, h: reserve.h }]);
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            assert.ok(!overlap(boxes[i][1], boxes[j][1]), `${label}: ${boxes[i][0]} ${JSON.stringify(boxes[i][1])} overlaps ${boxes[j][0]} ${JSON.stringify(boxes[j][1])}`);
          }
        }
        assert.ok(L.left.w >= 64 && L.right.w >= 64, `${label}: door mirrors at least 64 px wide`);
        assert.equal(L.left.w, L.right.w, `${label}: door mirrors alike`);
        assert.equal(L.left.y, L.right.y, `${label}: door mirrors level`);
        assert.ok(L.left.x + L.left.w <= L.right.x, `${label}: left mirror left of the right one`);
        assert.ok(Math.abs(L.rear.x + L.rear.w / 2 - w / 2) <= 1, `${label}: rear-view mirror centred`);
        assert.ok(Math.abs(L.pdc.x + L.pdc.w / 2 - w / 2) <= 1, `${label}: sensor display centred`);
        assert.ok(L.pdc.y + L.pdc.h >= h - 6 - 1, `${label}: sensor display at the bottom`);
        if (L.map) assert.ok(L.map.x === 6 && L.map.y === 6, `${label}: map top-left`);
        // the door mirrors sit below the horizon when there is room for it
        if (w >= 480 && h >= 320) {
          const fovy = F.viewFov(w / h);
          const horizon = h / 2 - ((Math.tan(-F.EYE_PITCH) / Math.tan(fovy / 2)) * h) / 2;
          assert.ok(L.left.y > horizon, `${label}: door mirrors below the horizon (${L.left.y} vs ${horizon.toFixed(0)})`);
        }
        if (L.free) {
          const f = L.free;
          assert.ok((f.w >= 107 && f.h >= 24) || (f.w >= 76 && f.h >= 37), `${label}: free room fits the note's smallest form`);
        }
      }
    }
  }
  assert.ok(count >= 3200);
  assert.ok(maps > count / 4, `the map shows on most views (${maps})`);
  assert.ok(frees > count * 0.95, `room for the note nearly everywhere (${frees} of ${count})`);
});

test('overlayLayout: usual views keep the map and room for the full note', () => {
  for (const [w, h] of [[1360, 700], [1920, 1080], [844, 390], [390, 500], [390, 844], [1024, 768]]) {
    const L = F.overlayLayout(w, h, { reserve: { w: 120, h: 44 } });
    assert.ok(L.map, `${w}x${h}: map`);
    assert.ok(L.map.w >= 72, `${w}x${h}: map readable`);
    assert.ok(L.free && L.free.w >= 170 && L.free.h >= 70, `${w}x${h}: room for the full note ${JSON.stringify(L.free)}`);
    assert.ok(L.rear.w >= 76 && L.rear.w <= 460, `${w}x${h}: rear-view mirror size`);
  }
  // the views the page leaves the scene on phones (390 x 844, 360 x 640,
  // 844 x 390 and 667 x 375), with the corner its buttons take there: the
  // map keeps its least size rather than going first
  for (const [w, h, rw, rh] of [[356, 416, 56, 104], [326, 264, 136, 48], [350, 320, 56, 104], [261, 305, 56, 104]]) {
    const L = F.overlayLayout(w, h, { reserve: { w: rw, h: rh } });
    assert.ok(L.map && L.map.w >= 72, `${w}x${h}: map ${JSON.stringify(L.map)}`);
    assert.ok(L.rear && L.left && L.right && L.pdc && L.free, `${w}x${h}: the rest`);
  }
  // a small view sheds the map before the mirrors shrink to their least
  const tiny = F.overlayLayout(240, 160, { reserve: { w: 160, h: 56 } });
  assert.equal(tiny.map, null);
  assert.equal(tiny.left.w, 64);
  // under the page's buttons when they are in the way
  assert.ok(tiny.rear.y >= 56 + 6);
});

test('overlayLayout: without mirrors, and on degenerate sizes', () => {
  const L = F.overlayLayout(1360, 700, { mirrors: false });
  assert.equal(L.rear, null);
  assert.equal(L.left, null);
  assert.equal(L.right, null);
  assert.ok(L.pdc && L.map && L.free);
  for (const [w, h] of [[0, 0], [10, 10], [100, 80], [NaN, 300], [-5, 200]]) {
    const out = F.overlayLayout(w, h, { reserve: { w: 500, h: 500 } });
    assert.ok(out && typeof out === 'object', `${w}x${h}: an answer`);
    for (const k of ['rear', 'left', 'right', 'map', 'pdc', 'free']) assert.ok(k in out, `${w}x${h}: ${k}`);
  }
});

test('mirror glass sits inside its housing, square corners inside the rounded outline', () => {
  for (const [w, h] of sizes()) {
    const L = F.overlayLayout(w, h, {});
    for (const key of ['rear', 'left', 'right']) {
      const r = L[key];
      const g = F.mirrorGlass(r);
      const b = g.x - r.x;
      assert.ok(b >= 3 && g.w > 0 && g.h > 0, `${w}x${h} ${key}: glass`);
      assert.equal(g.y - r.y, b);
      assert.equal(r.x + r.w - (g.x + g.w), b);
      for (const rad of F.mirrorRadii(r, key)) {
        // the glass corner lies (rad - b) along each axis from the arc's centre:
        // within the arc, with half a pixel to spare
        if (rad > b) assert.ok((rad - b) * Math.SQRT2 <= rad - 0.5, `${w}x${h} ${key}: corner radius ${rad} with rim ${b}`);
      }
    }
  }
});
