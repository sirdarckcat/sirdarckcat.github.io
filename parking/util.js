// Small helpers shared by the instruments, the fields and the plan.

// Fixed-point with at least `min` and at most `max` decimals.
export function fmt(v, min = 2, max = 4) {
  let s = Number(v).toFixed(max);
  const dot = s.indexOf('.');
  if (dot < 0) return s;
  let end = s.length;
  while (end > dot + 1 + min && s[end - 1] === '0') end--;
  if (min === 0 && end === dot + 1) end = dot;
  return s.slice(0, end);
}

// A length the way a tape measure reads: centimetres below a metre.
export function lengthParts(m) {
  if (!Number.isFinite(m)) return { value: '–', unit: '' };
  if (m < 0.995) return { value: String(Math.round(m * 100)), unit: 'cm' };
  return { value: m < 9.95 ? m.toFixed(2) : m.toFixed(1), unit: 'm' };
}

export function fmtLength(m) {
  const p = lengthParts(m);
  return p.unit ? `${p.value} ${p.unit}` : p.value;
}

export function fmtTime(t) {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// Calls fn when a media query starts or stops matching. Returns the query.
export function onMedia(query, fn) {
  const mq = window.matchMedia(query);
  if (mq.addEventListener) mq.addEventListener('change', fn);
  else if (mq.addListener) mq.addListener(fn);
  return mq;
}
