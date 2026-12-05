// Settings persistence: everything in localStorage, the garage and the car
// also in location.hash as a link that can be shared. Both may be missing or
// blocked, so every access is guarded.

const KEY = 'parking-turnaround:v1';
const KIND_CODE = { pillar: 'p', car: 'c', box: 'b' };
const CODE_KIND = { p: 'pillar', c: 'car', b: 'box' };

export function loadStored() {
  try {
    const raw = localStorage.getItem(KEY);
    const data = raw ? JSON.parse(raw) : null;
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export function saveStored(data) {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    // storage is optional
  }
}

const num = (v) => String(Math.round(v * 1e4) / 1e4);

export function encodeHash(garage, car) {
  const g = [garage.width, garage.depth, garage.doorWidth, garage.doorOffset].map(num).join(',');
  const c = [car.length, car.width, car.wheelbase, car.frontOverhang, car.maxSteerDeg, car.margin].map(num).join(',');
  let out = `g=${g}&c=${c}`;
  if (garage.obstacles.length) {
    out += '&o=' + garage.obstacles.map((o) => [KIND_CODE[o.kind] || 'b', num(o.x), num(o.y), num(o.w), num(o.h), num(o.rot)].join(',')).join(';');
  }
  return out;
}

function numbers(text, count) {
  const parts = String(text).split(',').map(Number);
  return parts.length >= count && parts.slice(0, count).every(Number.isFinite) ? parts : null;
}

// Returns { garage, car } partials, or null when the hash holds no setup.
export function decodeHash(hash) {
  const params = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  const g = params.has('g') ? numbers(params.get('g'), 4) : null;
  const c = params.has('c') ? numbers(params.get('c'), 6) : null;
  if (!g && !c) return null;
  const out = {};
  if (g) {
    const obstacles = [];
    for (const item of (params.get('o') || '').split(';')) {
      if (!item) continue;
      const kind = CODE_KIND[item[0]] || 'box';
      const v = numbers(item.slice(2), 5);
      if (v) obstacles.push({ kind, x: v[0], y: v[1], w: v[2], h: v[3], rot: v[4] });
    }
    out.garage = { width: g[0], depth: g[1], doorWidth: g[2], doorOffset: g[3], obstacles };
  }
  if (c) out.car = { length: c[0], width: c[1], wheelbase: c[2], frontOverhang: c[3], maxSteerDeg: c[4], margin: c[5] };
  return out;
}

// The address's hash as it stands, or '' where it cannot be read.
export function currentHash() {
  try {
    return location.hash;
  } catch {
    return '';
  }
}

export function readHash() {
  try {
    return decodeHash(location.hash);
  } catch {
    return null;
  }
}

export function writeHash(garage, car) {
  try {
    const next = '#' + encodeHash(garage, car);
    if (location.hash !== next) history.replaceState(history.state, '', next);
  } catch {
    // some frames do not allow it
  }
}
