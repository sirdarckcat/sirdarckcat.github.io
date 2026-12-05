// The spec sheets: garage and car fields with their sliders, presets, the
// obstacle list, options, and the tabs that fold them away on small screens.
import * as S from './sim.js';
import { fmt, fmtLength, onMedia } from './util.js';

const $ = (id) => document.getElementById(id);

// q: the step a slider snaps to. min/max: decimals shown in the field.
const FIELDS = [
  { id: 'garage-width', group: 'garage', key: 'width', q: 0.1, range: (g) => [2, Math.max(16, Math.ceil(g.width))] },
  { id: 'garage-depth', group: 'garage', key: 'depth', q: 0.1, range: (g) => [2, Math.max(16, Math.ceil(g.depth))] },
  { id: 'door-width', group: 'garage', key: 'doorWidth', q: 0.05, range: (g) => [1, g.width] },
  {
    id: 'door-offset',
    group: 'garage',
    key: 'doorOffset',
    q: 0.05,
    range: (g) => {
      const m = Math.max(0, (g.width - g.doorWidth) / 2);
      return [-m, m];
    },
  },
  { id: 'car-length', group: 'car', key: 'length', q: 0.01, range: (g, c) => [2, Math.max(8, Math.ceil(c.length))] },
  { id: 'car-width', group: 'car', key: 'width', q: 0.01, range: () => [1, 3] },
  { id: 'car-wheelbase', group: 'car', key: 'wheelbase', q: 0.01, range: (g, c) => [1, Math.max(1, c.length - 2 * S.MIN_OVERHANG)] },
  {
    id: 'car-front-overhang',
    group: 'car',
    key: 'frontOverhang',
    q: 0.01,
    range: (g, c) => [S.MIN_OVERHANG, Math.max(S.MIN_OVERHANG, Math.min(5, c.length - c.wheelbase - S.MIN_OVERHANG))],
  },
  { id: 'car-max-steer', group: 'car', key: 'maxSteerDeg', q: 0.5, min: 1, max: 2, range: () => S.LIMITS.car.maxSteerDeg },
  {
    id: 'car-turning-circle',
    group: 'car',
    key: 'turningCircle',
    q: 0.05,
    min: 2,
    max: 2,
    range: (g, c) => {
      const tightest = S.turnInfo(S.normalizeCar({ ...c, maxSteerDeg: S.LIMITS.car.maxSteerDeg[1] })).curbToCurb;
      return [tightest, Math.max(30, Math.ceil(S.turnInfo(c).curbToCurb))];
    },
  },
  { id: 'car-margin', group: 'car', key: 'margin', q: 0.01, range: () => S.LIMITS.car.margin },
];

const OBSTACLE_KINDS = {
  pillar: { name: 'Pillar', w: 0.4, h: 0.4 },
  car: { name: 'Parked car', w: 1.8, h: 4.4 },
  box: { name: 'Box', w: 1.0, h: 0.8 },
};
const OBSTACLE_FIELDS = [
  ['obs-x', 'x'],
  ['obs-y', 'y'],
  ['obs-w', 'w'],
  ['obs-h', 'h'],
  ['obs-rot', 'rot'],
];
const PANELS = ['panel-drive', 'panel-garage', 'panel-car', 'panel-options'];
const SVG_NS = 'http://www.w3.org/2000/svg';

// app: { garage, car, opts, selected, applyConfig(partial, origin), setOption(key, value),
//        select(index), handBack(el) }
export function createPanels(app) {
  let activeTab = 'panel-drive';

  // ------------------------------------------------------------ fields

  function fieldValue(f) {
    if (f.key === 'turningCircle') return S.turnInfo(app.car).curbToCurb;
    return app[f.group][f.key];
  }

  const fieldText = (f) => fmt(fieldValue(f), f.min ?? 2, f.max ?? 4);

  function commit(f, value, origin) {
    if (!Number.isFinite(value)) {
      // nothing usable was typed: put the current value back
      sync(origin);
      return;
    }
    if (f.key === 'turningCircle') app.applyConfig({ car: { maxSteerDeg: S.steerFromTurningCircle(value, app.car) } }, origin);
    else app.applyConfig({ [f.group]: { [f.key]: value } }, origin);
  }

  // Calls apply() when a slider is moved. A finger that lands on a slider may
  // only be starting to scroll the sheet, and the browser moves the thumb under
  // it at once: the value counts once the finger has gone sideways or has
  // lifted in place, and the thumb goes back if the touch turns into a scroll.
  // Sideways means further across than up or down, which is where the browser
  // draws the line between a drag and a scroll. A touch that leaves the thumb
  // where it was applies nothing.
  function bindSlider(slider, apply) {
    let touch = null; // a finger down that has not yet shown what it is after
    const settle = () => {
      const moved = slider.value !== touch.before;
      touch = null;
      if (moved) apply();
    };
    slider.addEventListener('pointerdown', (e) => {
      touch = e.pointerType === 'touch' ? { id: e.pointerId, x: e.clientX, y: e.clientY, before: slider.value } : null;
    });
    slider.addEventListener('pointermove', (e) => {
      if (!touch || e.pointerId !== touch.id) return;
      const across = Math.abs(e.clientX - touch.x);
      if (across > 8 && across > Math.abs(e.clientY - touch.y)) settle();
    });
    slider.addEventListener('pointerup', (e) => {
      if (touch && e.pointerId === touch.id) settle();
    });
    slider.addEventListener('pointercancel', (e) => {
      if (!touch || e.pointerId !== touch.id) return;
      slider.value = touch.before;
      touch = null;
    });
    slider.addEventListener('input', () => {
      if (!touch) apply();
    });
    // also after a click that moved nothing, which fires no change
    slider.addEventListener('change', () => app.handBack(slider));
    slider.addEventListener('click', () => app.handBack(slider));
  }

  for (const f of FIELDS) {
    f.el = $(f.id);
    f.slider = $(f.id + '-range');
    f.el.addEventListener('change', () => commit(f, parseFloat(f.el.value), f.el));
    // a field that sat out a change while it had the caret catches up when left
    f.el.addEventListener('blur', () => (f.el.value = fieldText(f)));
    bindSlider(f.slider, () => {
      const raw = parseFloat(f.slider.value);
      const lo = parseFloat(f.slider.min);
      const hi = parseFloat(f.slider.max);
      // the ends are exact, in between the slider snaps to round numbers
      let v = Math.round(raw / f.q) * f.q;
      if (raw <= lo + 1e-9 || v < lo) v = lo;
      else if (raw >= hi - 1e-9 || v > hi) v = hi;
      commit(f, v, f.slider);
    });
  }

  for (const el of document.querySelectorAll('input[type="number"]')) {
    // a wheel turned over the field with the caret scrolls the sheet; it does not count the number up or down
    el.addEventListener('wheel', () => document.activeElement === el && el.blur(), { passive: true });
    // a decimal comma, as number pads in many countries type it, is taken as the point
    el.addEventListener('beforeinput', (e) => {
      if (e.data !== ',' || e.inputType !== 'insertText' || typeof document.execCommand !== 'function') return;
      // a point that stays in the field already does that job; one inside the selection goes with what is typed over
      if (el.value.includes('.') && !String(window.getSelection() || '').includes('.')) return;
      e.preventDefault();
      document.execCommand('insertText', false, '.');
    });
  }

  // Writes the model into the fields. A field the user is typing in is left
  // alone, unless it is the one that was just committed (origin).
  function sync(origin) {
    const g = app.garage;
    const c = app.car;
    const active = document.activeElement;
    for (const f of FIELDS) {
      if (f.el !== active || f.el === origin) f.el.value = fieldText(f);
      const [lo, hi] = f.range(g, c);
      f.slider.min = String(lo);
      f.slider.max = String(hi);
      f.slider.step = String(f.q);
      f.slider.disabled = !(hi > lo);
      if (f.slider !== origin) f.slider.value = String(fieldValue(f));
    }
    garagePreset.value = matchGarage(g);
    carPreset.value = matchCar(c);
    syncFacts();
    syncObstacles(origin);
  }

  // ----------------------------------------------------------- presets

  const garagePreset = $('garage-preset');
  const carPreset = $('car-preset');
  for (const [select, list] of [[garagePreset, S.GARAGE_PRESETS], [carPreset, S.CAR_PRESETS]]) {
    for (const p of list) select.add(new Option(p.name, p.id));
    select.add(new Option('Custom', 'custom'));
  }

  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const garageShapes = S.GARAGE_PRESETS.map((p) => {
    const n = S.normalizeGarage(p);
    return { id: p.id, n, obstacles: JSON.stringify(n.obstacles) };
  });

  function matchGarage(g) {
    const obstacles = JSON.stringify(g.obstacles);
    for (const { id, n, obstacles: o } of garageShapes) {
      if (near(n.width, g.width) && near(n.depth, g.depth) && near(n.doorWidth, g.doorWidth) && near(n.doorOffset, g.doorOffset) && o === obstacles) return id;
    }
    return 'custom';
  }

  function matchCar(c) {
    for (const p of S.CAR_PRESETS) {
      if (near(p.length, c.length) && near(p.width, c.width) && near(p.wheelbase, c.wheelbase) && near(p.frontOverhang, c.frontOverhang) && near(p.maxSteerDeg, c.maxSteerDeg)) return p.id;
    }
    return 'custom';
  }

  // A set-up of the person's own is kept when a preset takes its place, and
  // "Custom" in the list brings it back: a preset picked by a slip of the hand
  // (a key pressed while the list has focus steps through it) loses nothing.
  const own = { garage: null, car: null };
  const garageShape = (g) => ({ width: g.width, depth: g.depth, doorWidth: g.doorWidth, doorOffset: g.doorOffset, obstacles: g.obstacles.map((o) => ({ ...o })) });
  const carShape = (c) => ({ length: c.length, width: c.width, wheelbase: c.wheelbase, frontOverhang: c.frontOverhang, maxSteerDeg: c.maxSteerDeg });

  garagePreset.addEventListener('change', () => {
    const p = S.GARAGE_PRESETS.find((x) => x.id === garagePreset.value);
    if (matchGarage(app.garage) === 'custom') own.garage = garageShape(app.garage);
    if (p || own.garage) {
      app.select(-1);
      app.applyConfig({ garage: garageShape(p || own.garage) }, garagePreset);
    } else sync(null);
    app.handBack(garagePreset);
  });
  carPreset.addEventListener('change', () => {
    const p = S.CAR_PRESETS.find((x) => x.id === carPreset.value);
    if (matchCar(app.car) === 'custom') own.car = carShape(app.car);
    if (p || own.car) app.applyConfig({ car: carShape(p || own.car) }, carPreset);
    else sync(null);
    app.handBack(carPreset);
  });

  // --------------------------------------------------- facts and diagram

  const diagram = $('car-diagram');
  const factDoor = $('fact-door');
  let factsFor = null;

  function syncFacts() {
    const c = app.car;
    // room between the body and each door post, rounded down so it never reads wider than it is
    // whether the car passes at all is the kernel's call, the same one the status line reports
    const spare = (app.garage.doorWidth - c.width) / 2;
    const stuck = app.doorBlocked;
    factDoor.textContent = spare <= 0 || (stuck && !c.margin) ? 'car too wide' : stuck ? 'inside the margin' : fmtLength(Math.floor(spare * 100 + 1e-6) / 100);
    factDoor.dataset.tone = stuck ? 'contact' : spare < c.margin + 0.1 ? 'warn' : 'plain';
    if (c === factsFor) return;
    factsFor = c;
    const t = S.turnInfo(c);
    $('fact-rear').textContent = `${fmt(c.rearOverhang, 2, 3)} m`;
    $('fact-wall').textContent = `${t.wallToWall.toFixed(2)} m`;
    $('fact-swept').textContent = `${t.sweptWidth.toFixed(2)} m`;
    drawDiagram(c);
  }

  // Plan of the car, nose to the right and front wheels at full left lock,
  // with the lengths the fields ask for.
  function drawDiagram(c) {
    const W = 320;
    const CH = 7.4; // width of a character of the lettering, a little on the safe side
    const s = Math.min((W - 80) / c.length, 62 / c.width);
    const bw = c.length * s;
    const bh = c.width * s;
    const bx = (W - bw) / 2;
    const by = 28 + (62 - bh) / 2;
    const cy = by + bh / 2;
    const xa = bx + c.rearOverhang * s;
    const xb = xa + c.wheelbase * s;
    const tl = Math.min(0.66, Math.max(0.3, c.wheelbase * 0.25)) * s;
    const tw = Math.max(3, Math.min(0.23, Math.max(0.12, c.width * 0.125)) * s);
    const ty = (c.track / 2) * s;
    const lock = S.wheelAngles(c.maxSteer, c);
    const n = (v) => v.toFixed(1);
    const wheel = (x, y, angle) =>
      `<rect class="d-wheel" x="${n(x - tl / 2)}" y="${n(y - tw / 2)}" width="${n(tl)}" height="${n(tw)}" rx="1.5" transform="rotate(${n(-angle / S.DEG)} ${n(x)} ${n(y)})"/>`;
    const tick = (x, y) => `M${n(x)} ${n(y - 3)}V${n(y + 3)}`;
    const yl = 18;
    const yd = 100;
    const xw = bx - 10;
    const lampW = Math.min(0.42, c.width * 0.25) * s;
    const body = `x="${n(bx)}" y="${n(by)}" width="${n(bw)}" height="${n(bh)}" rx="${n(Math.min(6, bh * 0.2))}"`;

    // the chain under the car: the wheelbase is named where the car is long
    // enough; an overhang too short for its number gets it beside the car
    const m2 = (v) => fmt(v, 2, 2);
    const named = `wheelbase ${m2(c.wheelbase)}`;
    const wbText = named.length * CH <= bw - 8 ? named : m2(c.wheelbase);
    const wbMid = (xa + xb) / 2;
    const wbHalf = (wbText.length * CH) / 2;
    const chain = [`<text x="${n(wbMid)}" y="${yd + 15}">${wbText}</text>`];
    const overhang = (a, b, text, outward) => {
      const half = (text.length * CH) / 2;
      const mid = (a + b) / 2;
      const inside = b - a >= 2 * half + 6 && (outward < 0 ? mid + half <= wbMid - wbHalf - 5 : mid - half >= wbMid + wbHalf + 5);
      if (inside) return `<text x="${n(mid)}" y="${yd + 15}">${text}</text>`;
      const x = outward < 0 ? Math.min(bx - 4, wbMid - wbHalf - 6) : Math.max(bx + bw + 4, wbMid + wbHalf + 6);
      return `<text x="${n(x)}" y="${yd + 15}" style="text-anchor:${outward < 0 ? 'end' : 'start'}">${text}</text>`;
    };
    chain.push(overhang(bx, xa, m2(c.rearOverhang), -1), overhang(xb, bx + bw, m2(c.frontOverhang), 1));

    diagram.innerHTML =
      `<clipPath id="car-diagram-body"><rect ${body}/></clipPath>` +
      `<rect class="d-body" ${body}/>` +
      `<g clip-path="url(#car-diagram-body)">${wheel(xa, cy - ty, 0)}${wheel(xa, cy + ty, 0)}${wheel(xb, cy - ty, lock.left)}${wheel(xb, cy + ty, lock.right)}</g>` +
      `<rect class="d-glass" x="${n(bx + bw * 0.17)}" y="${n(by + bh * 0.17)}" width="${n(bw * 0.54)}" height="${n(bh * 0.66)}" rx="4"/>` +
      `<rect class="d-roof" x="${n(bx + bw * 0.27)}" y="${n(by + bh * 0.22)}" width="${n(bw * 0.29)}" height="${n(bh * 0.56)}" rx="3"/>` +
      `<path class="d-nose" d="M${n(bx + bw * 0.39)} ${n(cy - bh * 0.13)}L${n(bx + bw * 0.45)} ${n(cy)}L${n(bx + bw * 0.39)} ${n(cy + bh * 0.13)}"/>` +
      `<rect class="d-lamp" x="${n(bx + bw - 5)}" y="${n(by + 3)}" width="3" height="${n(lampW)}" rx="1"/>` +
      `<rect class="d-lamp" x="${n(bx + bw - 5)}" y="${n(by + bh - 3 - lampW)}" width="3" height="${n(lampW)}" rx="1"/>` +
      `<rect class="d-tail" x="${n(bx + 2)}" y="${n(by + 3)}" width="2.5" height="${n(lampW)}" rx="1"/>` +
      `<rect class="d-tail" x="${n(bx + 2)}" y="${n(by + bh - 3 - lampW)}" width="2.5" height="${n(lampW)}" rx="1"/>` +
      `<rect class="d-edge" ${body}/>` +
      `<path class="d-dim" d="M${n(bx)} ${yl}H${n(bx + bw)}${tick(bx, yl)}${tick(bx + bw, yl)}"/>` +
      `<path class="d-dim" d="M${n(xw)} ${n(by)}V${n(by + bh)}M${n(xw - 3)} ${n(by)}H${n(xw + 3)}M${n(xw - 3)} ${n(by + bh)}H${n(xw + 3)}"/>` +
      `<path class="d-dim" d="M${n(bx)} ${yd}H${n(bx + bw)}${tick(bx, yd)}${tick(xa, yd)}${tick(xb, yd)}${tick(bx + bw, yd)}"/>` +
      `<text x="${W / 2}" y="${yl - 6}">length ${m2(c.length)}</text>` +
      `<text x="${n(xw - 6)}" y="${n(cy)}" transform="rotate(-90 ${n(xw - 6)} ${n(cy)})">width ${m2(c.width)}</text>` +
      chain.join('');
  }

  // --------------------------------------------------------- obstacles

  const list = $('obstacle-list');
  const editor = $('obstacle-editor');
  const adders = Object.keys(OBSTACLE_KINDS).map((kind) => [kind, $('add-' + kind)]);
  let listKey = null;

  const kindOf = (o) => OBSTACLE_KINDS[o.kind] || OBSTACLE_KINDS.box;

  function buildRows(obstacles) {
    list.textContent = '';
    const counts = {};
    obstacles.forEach((o, i) => {
      const kind = kindOf(o);
      counts[kind.name] = (counts[kind.name] || 0) + 1;
      const name = `${kind.name} ${counts[kind.name]}`;
      const row = document.createElement('li');
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'ob-pick';
      pick.id = `obstacle-${i}`;
      pick.dataset.index = String(i);
      const label = document.createElement('span');
      label.className = 'ob-name';
      label.textContent = name;
      const size = document.createElement('span');
      size.className = 'ob-size';
      pick.append(label, size);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ob-remove';
      remove.id = `obstacle-${i}-remove`;
      remove.dataset.remove = String(i);
      remove.title = `Remove ${name}`;
      remove.setAttribute('aria-label', `Remove ${name}`);
      const icon = document.createElementNS(SVG_NS, 'svg');
      icon.setAttribute('viewBox', '0 0 20 20');
      icon.setAttribute('aria-hidden', 'true');
      const cross = document.createElementNS(SVG_NS, 'path');
      cross.setAttribute('d', 'm5.5 5.5 9 9m0-9-9 9');
      icon.append(cross);
      remove.append(icon);
      row.append(pick, remove);
      list.append(row);
    });
  }

  function syncObstacles(origin) {
    const obstacles = app.garage.obstacles;
    const key = obstacles.map((o) => o.kind).join(',');
    if (key !== listKey) {
      listKey = key;
      buildRows(obstacles);
    }
    const sel = app.selected;
    obstacles.forEach((o, i) => {
      const pick = list.children[i].firstChild;
      const size = `${fmt(o.w, 2, 2)} × ${fmt(o.h, 2, 2)} m`;
      if (pick.lastChild.textContent !== size) pick.lastChild.textContent = size;
      pick.setAttribute('aria-pressed', String(i === sel));
    });
    list.hidden = !obstacles.length;
    $('obstacle-count').textContent = obstacles.length ? String(obstacles.length) : 'none';
    const full = obstacles.length >= S.MAX_OBSTACLES;
    for (const [, b] of adders) b.disabled = full;
    const o = obstacles[sel];
    editor.hidden = !o;
    $('obstacle-hint').textContent = !obstacles.length
      ? 'Add one, then drag it into place in the plan.'
      : o
        ? 'Across is measured from the middle of the garage, like the door position. Delete, or the × in the list, removes the one picked.'
        : 'Drag an obstacle in the plan, or pick it here to set its place, size and angle.';
    if (o) {
      const active = document.activeElement;
      for (const [id, k] of OBSTACLE_FIELDS) {
        const el = $(id);
        if (el !== active || el === origin) el.value = fmt(o[k], k === 'rot' ? 0 : 2, k === 'rot' ? 1 : 3);
      }
    }
  }

  function setObstacles(next, origin) {
    app.applyConfig({ garage: { obstacles: next } }, origin);
  }

  function addObstacle(kind) {
    const g = app.garage;
    if (g.obstacles.length >= S.MAX_OBSTACLES) return;
    const k = OBSTACLE_KINDS[kind];
    const free = (x, y) => g.obstacles.every((o) => Math.abs(o.x - x) >= (o.w + k.w) / 2 + 0.1 || Math.abs(o.y - y) >= (o.h + k.h) / 2 + 0.1);
    const r2 = (v) => Math.round(v * 100) / 100;
    // the first free spot: back corners, then the sides, the door last
    const edge = Math.max(0, g.width / 2 - k.w / 2 - 0.3);
    const ys = [Math.max(k.h / 2, g.depth - k.h / 2 - 0.3), g.depth / 2, Math.min(g.depth, k.h / 2 + 0.3)];
    let spot = null;
    for (const y of ys) {
      for (const x of [edge, -edge, 0]) if (!spot && free(x, y)) spot = { x, y };
    }
    // those are taken: the first free place in half-metre steps, from the back wall forward, the walls before the middle
    for (let y = ys[0]; !spot && y >= ys[2] - 1e-9; y -= 0.5) {
      for (let x = edge; !spot && x >= 0; x -= 0.5) spot = free(x, y) ? { x: r2(x), y: r2(y) } : free(-x, y) ? { x: r2(-x), y: r2(y) } : null;
    }
    if (!spot) {
      // no room left on the floor: near the middle, a step on from any obstacle that sits right there.
      // The steps stay within the walls and off the door, so nothing is put in the way of the car at its start.
      const xMax = r2(Math.max(0, g.width / 2 - k.w / 2));
      const yHi = r2(Math.min(g.depth, Math.max(k.h / 2, g.depth - k.h / 2)));
      const yLo = r2(Math.min(yHi, k.h / 2 + 0.3));
      spot = { x: 0, y: r2(S.clamp(g.depth / 2, yLo, yHi)) };
      const taken = () => g.obstacles.some((o) => Math.abs(o.x - spot.x) < 0.05 && Math.abs(o.y - spot.y) < 0.05);
      for (let i = 0; i < S.MAX_OBSTACLES && taken(); i++) {
        // along the row to the side wall, then the next row towards the back wall, starting at the other side
        if (spot.x + 0.3 <= xMax + 1e-9) spot = { x: r2(spot.x + 0.3), y: spot.y };
        else spot = { x: 0 - xMax, y: spot.y + 0.3 <= yHi + 1e-9 ? r2(spot.y + 0.3) : yLo };
      }
    }
    app.select(g.obstacles.length);
    setObstacles([...g.obstacles, { kind, x: spot.x, y: spot.y, w: k.w, h: k.h, rot: 0 }], null);
  }

  function removeObstacle(i) {
    const obstacles = app.garage.obstacles;
    if (!obstacles[i]) return;
    // the list is built anew; removed by keyboard from within it, the focus moves to a neighbour:
    // from a remove button to the next one, from a row (the Delete key) to a row, never onto a remove button
    const refocus = list.contains(document.activeElement) && !app.byPointer;
    const onRemove = refocus && document.activeElement.dataset.remove !== undefined;
    app.select(-1);
    setObstacles(obstacles.filter((_, j) => j !== i), null);
    if (refocus) {
      const left = app.garage.obstacles.length;
      (left ? $(`obstacle-${Math.min(i, left - 1)}${onRemove ? '-remove' : ''}`) : adders[0][1]).focus();
    }
  }

  for (const [kind, b] of adders) {
    b.addEventListener('click', () => {
      addObstacle(kind);
      app.handBack(b);
    });
  }
  list.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('button') : null;
    if (!b) return;
    if (b.dataset.remove !== undefined) removeObstacle(Number(b.dataset.remove));
    else {
      const i = Number(b.dataset.index);
      app.select(app.selected === i ? -1 : i);
      app.handBack(b);
    }
  });
  for (const [id, k] of OBSTACLE_FIELDS) {
    const el = $(id);
    el.addEventListener('change', () => {
      const v = parseFloat(el.value);
      const obstacles = app.garage.obstacles;
      if (!Number.isFinite(v) || !obstacles[app.selected]) {
        syncObstacles(el);
        return;
      }
      setObstacles(obstacles.map((o, i) => (i === app.selected ? { ...o, [k]: v } : o)), el);
    });
    el.addEventListener('blur', () => {
      const o = app.garage.obstacles[app.selected];
      if (o) el.value = fmt(o[k], k === 'rot' ? 0 : 2, k === 'rot' ? 1 : 3);
    });
  }

  // ----------------------------------------------------------- options

  const speed = $('max-speed');
  const speedRange = $('max-speed-range');
  const watch = $('watch-speed');
  const orient = $('plan-view');
  const seat = $('fpv-seat');
  const volume = $('sound-volume');
  const volumeRange = $('sound-volume-range');
  const toggles = [
    ['auto-centre', 'autoCentre'],
    ['show-guides', 'guides'],
    ['show-trail', 'trail'],
    ['show-grid', 'grid'],
    ['fpv-mirrors', 'mirrors'],
    ['fpv-dip', 'dip'],
    ['fpv-map', 'map'],
    ['vr-grab', 'vrGrab'],
    ['sound-on', 'sound'],
    ['sound-beeps', 'beeps'],
    ['sound-car', 'carSounds'],
  ];
  // the parts of the sound, which the Sound switch overrides while it is off
  const soundParts = ['sound-beeps', 'sound-car'].map((id) => $(id).closest('.switch'));

  speed.addEventListener('change', () => {
    app.setOption('maxSpeed', parseFloat(speed.value));
    syncOptions(speed);
  });
  speed.addEventListener('blur', () => syncOptions(null));
  bindSlider(speedRange, () => {
    app.setOption('maxSpeed', Math.round(parseFloat(speedRange.value) * 10) / 10);
    syncOptions(speedRange);
  });
  watch.addEventListener('change', () => {
    app.setOption('watchSpeed', parseFloat(watch.value));
    app.handBack(watch);
  });
  orient.addEventListener('change', () => {
    app.setOption('orient', orient.value);
    app.handBack(orient);
  });
  seat.addEventListener('change', () => {
    app.setOption('seat', seat.value);
    app.handBack(seat);
  });
  // the volume is kept as a share; the fields count in per cent
  volume.addEventListener('change', () => {
    const v = parseFloat(volume.value);
    if (Number.isFinite(v)) app.setOption('volume', v / 100);
    syncOptions(volume);
  });
  volume.addEventListener('blur', () => syncOptions(null));
  bindSlider(volumeRange, () => {
    app.setOption('volume', Math.round(parseFloat(volumeRange.value)) / 100);
    syncOptions(volumeRange);
  });
  for (const [id, key] of toggles) {
    const el = $(id);
    el.addEventListener('change', () => {
      app.setOption(key, el.checked);
      syncOptions(el);
      app.handBack(el);
    });
  }

  function syncOptions(origin) {
    const o = app.opts;
    if (speed !== document.activeElement || speed === origin) speed.value = fmt(o.maxSpeed, 1, 2);
    if (speedRange !== origin) speedRange.value = String(o.maxSpeed);
    watch.value = String(o.watchSpeed);
    orient.value = o.orient;
    seat.value = o.seat;
    const pct = Math.round(o.volume * 100);
    if (volume !== document.activeElement || volume === origin) volume.value = String(pct);
    if (volumeRange !== origin) volumeRange.value = String(pct);
    for (const [id, key] of toggles) $(id).checked = !!o[key];
    for (const part of soundParts) part.classList.toggle('is-overridden', !o.sound);
  }

  // -------------------------------------------------------------- tabs

  const setup = $('setup');
  const tabs = [...$('tabs').querySelectorAll('[role="tab"]')];

  // what names each panel while all of them are open: its own heading
  const ownLabel = Object.fromEntries(PANELS.map((id) => [id, $(id).getAttribute('aria-labelledby')]));

  function layout() {
    const all = wide.matches;
    for (const id of PANELS) $(id).hidden = !all && id !== activeTab;
    setup.hidden = !all && activeTab === 'panel-drive';
    for (const t of tabs) {
      const on = t.dataset.panel === activeTab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      // behind tabs a panel is the tab's panel; with every sheet open it is a plain section again
      const panel = $(t.dataset.panel);
      const label = all ? ownLabel[panel.id] : t.id;
      if (all) panel.removeAttribute('role');
      else panel.setAttribute('role', 'tabpanel');
      if (label) panel.setAttribute('aria-labelledby', label);
      else panel.removeAttribute('aria-labelledby');
    }
  }

  // layouts with room for every sheet at once; elsewhere they sit behind tabs
  const wide = onMedia('(min-width: 1160px) and (min-height: 700px), (min-width: 700px) and (min-aspect-ratio: 5/4) and (min-height: 700px)', () => {
    // a field being typed in stays on screen: its sheet becomes the open tab
    const field = document.activeElement;
    const panel = field instanceof Element ? field.closest('.sheet, .drive') : null;
    if (!wide.matches && panel && PANELS.includes(panel.id)) activeTab = panel.id;
    layout();
    if (panel && field.scrollIntoView) field.scrollIntoView({ block: 'nearest' });
  });

  function showTab(id) {
    if (!PANELS.includes(id) || id === activeTab) return;
    activeTab = id;
    setup.scrollTop = 0;
    layout();
  }

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => {
      showTab(t.dataset.panel);
      app.handBack(t);
    });
    t.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      const end = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
      if (!step && end < 0) return;
      // the arrows, Home and End move between tabs here, they do not steer
      e.preventDefault();
      e.stopPropagation();
      const next = tabs[end >= 0 ? end : (i + step + tabs.length) % tabs.length];
      showTab(next.dataset.panel);
      next.focus();
    });
  });

  layout();
  syncOptions(null);

  return { sync, syncOptions, syncObstacles, removeSelected: () => removeObstacle(app.selected), showTab };
}
