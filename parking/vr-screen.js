// The headset view: what the screens in the car show. In a headset nothing
// of the page is visible, so the status line, the instruments, the help and
// the result are painted on 2D canvases here; the renderer (fpv.js) puts each
// on a rectangle in the car as a texture. Pure drawing: every function is
// handed a 2D context, what to show and the colours; none touches the page.
//
// Sizes are in canvas pixels. From the design eye point no text here is
// under 1.2 degrees high, wherever on its screen it stands: 52 px on the
// driver display (0.28 m wide, 0.66 m away), 36 px on the card (0.72 m wide,
// 1 m away), 47 px on the sign (2.4 m wide, 4.5 m away), 42 px on the plan
// screen (0.24 m wide, up to 0.88 m away).
import { plural } from './util.js';

export const DISPLAY = { w: 1024, h: 512, status: 52, big: 126, small: 52, lines: 3 };
export const CARD = { w: 1024, h: 512, text: 42, row: 38, small: 36, alone: 52 };
export const SIGN = { w: 1024, h: 512, title: 100, figures: 54, hint: 47 };
export const PLAN = { w: 512, h: 512, text: 42, pitch: 48 };
export const SIGN_TITLE = 'Turned around';
export const SIGN_HINT = 'Hold B to drive again. X: watch the autopilot';
// after a run by hand no plan is left: X finds one first
export const SIGN_HINT_FIND = 'Hold B to drive again. X: find a way';
export const HOLD_STEPS = 24; // the ring that fills while A or B is held moves in this many steps

// The colours and faces the painters use when handed none (the page's dark
// instrument panel). ui and num are CSS font families: copy and readouts.
// left and right are the hands' colours.
export const THEME = {
  ui: 'sans-serif',
  num: 'sans-serif',
  bg: '#10171d',
  line: '#2b3842',
  ink: '#edf2f5',
  dim: '#92a1ad',
  off: '#44535f',
  fwd: '#72aaff',
  rev: '#f08cec',
  ok: '#4fd08c',
  warn: '#f6b13c',
  contact: '#ff6f61',
  left: '#f08cec',
  right: '#72aaff',
};

// ---------------------------------------------------------------- text

// Words into lines no wider than `width`, as `measure(text)` counts widths.
// At most `max` lines: what is left over ends the last one with an ellipsis.
// A figure stays on the line of the word after it: "18.5 m", "3 moves".
const FIGURE = /^[-+]?\d+(?:[.,]\d+)*$/;
export function wrapLines(measure, text, width, max = Infinity) {
  const words = [];
  for (const word of String(text == null ? '' : text).split(/\s+/)) {
    if (!word) continue;
    const n = words.length;
    if (n && FIGURE.test(words[n - 1])) words[n - 1] += ` ${word}`;
    else words.push(word);
  }
  const lines = [];
  let line = '';
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (!line || measure(next) <= width) {
      line = next;
      continue;
    }
    if (lines.length === max - 1) {
      // no room for another line: cut this one short
      let cut = `${line} ${words[i]}`;
      while (cut.length > 1 && measure(`${cut}…`) > width) cut = cut.slice(0, -1).trimEnd();
      lines.push(`${cut}…`);
      return lines;
    }
    lines.push(line);
    line = words[i];
  }
  if (line) lines.push(line);
  return lines;
}

const font = (g, weight, size, family) => {
  g.font = `${weight} ${size}px ${family}`;
};
const measurer = (g) => (s) => g.measureText(s).width;

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function backdrop(g, w, h, T, edge = T.line, thick = 4) {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.fillStyle = T.bg;
  g.fillRect(0, 0, w, h);
  g.strokeStyle = edge;
  g.lineWidth = thick;
  g.strokeRect(thick / 2, thick / 2, w - thick, h - thick);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
}

// ---------------------------------------------------------------- the driver display

// The status line as the display words it: the page's own text, and while a
// search runs how far it has come and how to stop it.
export function statusText(hud) {
  const text = String((hud && hud.status) || '');
  const p = hud ? hud.progress : null;
  if (p == null || p === false || p === '') return text;
  const count = typeof p === 'number' ? `${Math.max(0, Math.round(p)).toLocaleString('en-US')} tried.` : String(p);
  return `${text} ${count} X cancels.`.trim();
}

const zoneOf = (z) => (z === 'contact' ? 3 : z === 'warn' ? 2 : z === 'ok' ? 1 : Math.max(0, Math.min(3, Math.round(Number(z) || 0))));
const zoneColour = (T, z) => (z >= 3 ? T.contact : z === 2 ? T.warn : z === 1 ? T.ok : T.ink);
const lampColour = (T, lamp) => (lamp === 'ok' ? T.ok : lamp === 'warn' ? T.warn : lamp === 'contact' ? T.contact : lamp === 'go' || lamp === 'auto' ? T.fwd : lamp === 'busy' ? T.ink : T.off);

// How far a held button has come, in whole steps of the ring.
export const holdStep = (hold) => Math.max(0, Math.min(HOLD_STEPS, Math.round((Number(hold) || 0) * HOLD_STEPS)));

// The driver display, 1024 x 512: the status line on top (up to three lines),
// then the gear, how far the car has turned and the nearest obstacle, then
// the run's figures. While A or B is held a ring fills over the middle.
// hud: see fpv.js (the fields of f.hud).
export function paintDisplay(g, hud, T = THEME) {
  const D = DISPLAY;
  backdrop(g, D.w, D.h, T);

  // the status line, with the lamp's colour down its left side
  g.fillStyle = lampColour(T, hud.lamp);
  g.fillRect(8, 12, 10, 160);
  font(g, 500, D.status, T.ui);
  g.fillStyle = T.ink;
  const lines = wrapLines(measurer(g), statusText(hud), D.w - 46, D.lines);
  for (let i = 0; i < lines.length; i++) g.fillText(lines[i], 30, 54 + i * 56, D.w - 46);
  g.fillStyle = T.line;
  g.fillRect(8, 182, D.w - 16, 2);
  g.fillRect(8, 446, D.w - 16, 2);

  // the gear: R N D, the one in use lit
  const gear = Math.sign(Number(hud.gear) || 0);
  font(g, 700, D.big, T.num);
  g.textAlign = 'center';
  const letters = [['R', -1, T.rev], ['N', 0, T.ink], ['D', 1, T.fwd]];
  for (let i = 0; i < 3; i++) {
    g.fillStyle = letters[i][1] === gear ? letters[i][2] : T.off;
    g.fillText(letters[i][0], 68 + i * 105, 300, 100);
  }
  font(g, hud.auto ? 700 : 500, D.small, T.ui);
  g.fillStyle = hud.auto ? T.fwd : T.dim;
  g.fillText(hud.auto ? 'Autopilot' : gear > 0 ? 'Forward' : gear < 0 ? 'Reverse' : 'Stopped', 173, 368, 310);

  // how far the car has turned, of the half turn it has to make
  const turned = Math.max(0, Number(hud.turnedDeg) || 0);
  g.textAlign = 'left';
  font(g, 700, D.big, T.num);
  // green as the page's dial is: pointing out near enough to count, which a
  // finished run always is (without word of that, half a turn made)
  const out = !!hud.result || (typeof hud.out === 'boolean' ? hud.out : turned >= 179.5);
  g.fillStyle = out ? T.ok : T.ink;
  g.fillText(`${Math.round(turned)}°`, 350, 300, 330);
  font(g, 500, D.small, T.ui);
  g.fillStyle = T.dim;
  g.fillText('of 180°', 350, 368, 330);
  g.fillStyle = T.off;
  g.fillRect(350, 396, 330, 24);
  g.fillStyle = out ? T.ok : T.ink;
  g.fillRect(350, 396, hud.result ? 330 : Math.round(330 * Math.min(1, turned / 180)), 24);

  // the nearest obstacle, in its zone's colour, and the zone as three blocks
  const zone = zoneOf(hud.clearZone);
  const clear = String(hud.clearText == null || hud.clearText === '' ? '–' : hud.clearText).trim();
  const cut = clear.lastIndexOf(' ');
  const value = cut > 0 ? clear.slice(0, cut) : clear;
  const unit = cut > 0 ? clear.slice(cut + 1) : '';
  // the number as large as the gear's letters, unless it is too long for its place
  let big = D.big;
  let small = 60;
  const width = () => {
    font(g, 700, big, T.num);
    const w = g.measureText(value).width;
    font(g, 700, small, T.num);
    return w + (unit ? 14 + g.measureText(unit).width : 0);
  };
  const w0 = width();
  if (w0 > 308) {
    big = Math.max(D.small, Math.floor((big * 308) / w0));
    small = Math.max(D.small, Math.floor((small * 308) / w0));
  }
  g.fillStyle = zoneColour(T, zone);
  font(g, 700, big, T.num);
  g.fillText(value, 700, 300, 308);
  if (unit) {
    const at = 700 + Math.min(308, g.measureText(value).width) + 14;
    font(g, 700, small, T.num);
    g.fillText(unit, at, 300, Math.max(40, 1008 - at));
  }
  font(g, 500, D.small, T.ui);
  g.fillStyle = T.dim;
  g.fillText('clearance', 700, 368, 308);
  for (let i = 0; i < 3; i++) {
    g.fillStyle = i < zone ? zoneColour(T, zone) : T.off;
    g.fillRect(700 + i * 106, 396, 96, 24);
  }

  // the run so far
  font(g, 500, D.small, T.num);
  g.fillStyle = T.dim;
  g.textAlign = 'center';
  g.fillText(`${plural(Number(hud.moves) || 0, 'move')}, ${plural(Number(hud.bumps) || 0, 'bump')}, ${hud.timeText || '0:00'}`, D.w / 2, 494, D.w - 40);
  g.textAlign = 'left';

  // a held A or B: a ring that fills, and what it will do
  const step = holdStep(hud.hold);
  if (step > 0) {
    const label = hud.holdFor === 'undo' ? 'Undo' : hud.holdFor === 'restart' ? 'Restart' : '';
    g.fillStyle = T.bg;
    g.strokeStyle = T.ink;
    g.lineWidth = 4;
    // over the turn, between the gear and the clearance
    roundRect(g, 334, 194, 356, 244, 18);
    g.fill();
    g.stroke();
    const cx = label ? 424 : 512;
    const cy = 316;
    g.lineWidth = 22;
    g.strokeStyle = T.off;
    g.beginPath();
    g.arc(cx, cy, 64, 0, 2 * Math.PI);
    g.stroke();
    g.strokeStyle = step >= HOLD_STEPS ? T.ok : T.ink;
    g.beginPath();
    g.arc(cx, cy, 64, -Math.PI / 2, -Math.PI / 2 + (2 * Math.PI * step) / HOLD_STEPS);
    g.stroke();
    if (label) {
      font(g, 700, 56, T.ui);
      g.fillStyle = T.ink;
      g.fillText(label, 514, 335, 166);
    }
  }
}

// ---------------------------------------------------------------- the card

// The card that opens the session and comes back with Y, 1024 x 512: what to
// do now, what each control does, and what the buttons do while it is up.
// card: { text, foot, legend } (vr-input.js's cardText); rows: the legend,
// [{ hand: 'left' | 'right' | 'both', control, action }]. Rows for both hands
// run across the card, the others stand under their hand, in its colour.
export function paintCard(g, card, rows, T = THEME) {
  const K = CARD;
  backdrop(g, K.w, K.h, T, T.ink, 6);
  const text = String((card && card.text) || '');
  const foot = String((card && card.foot) || '');
  const list = card && card.legend && Array.isArray(rows) ? rows.filter(Boolean) : [];
  if (!list.length) {
    // words only: larger, in the middle
    font(g, 600, K.alone, T.ui);
    g.fillStyle = T.ink;
    g.textAlign = 'center';
    const lines = wrapLines(measurer(g), text, K.w - 120, 6);
    const pitch = 66;
    const top = (K.h - (foot ? 60 : 0)) / 2 - ((lines.length - 1) * pitch) / 2 + 18;
    for (let i = 0; i < lines.length; i++) g.fillText(lines[i], K.w / 2, top + i * pitch, K.w - 80);
    if (foot) {
      font(g, 500, K.small, T.ui);
      g.fillStyle = T.dim;
      g.fillText(foot, K.w / 2, K.h - 26, K.w - 60);
    }
    g.textAlign = 'left';
    return;
  }

  font(g, 600, K.text, T.ui);
  g.fillStyle = T.ink;
  const lines = wrapLines(measurer(g), text, K.w - 48, 3);
  let y = 12;
  for (let i = 0; i < lines.length; i++) {
    y += 48;
    g.fillText(lines[i], 24, y - 8, K.w - 48);
  }
  y += 6;
  g.fillStyle = T.line;
  g.fillRect(24, y, K.w - 48, 2);

  const both = list.filter((r) => r.hand !== 'left' && r.hand !== 'right');
  const left = list.filter((r) => r.hand === 'left');
  const right = list.filter((r) => r.hand === 'right');
  const sided = Math.max(left.length, right.length);
  const count = both.length + (sided ? sided + 1 : 0);
  const end = K.h - (foot ? 54 : 14);
  const pitch = Math.min(46, (end - y - 6) / Math.max(1, count));
  // one row: the control, then what it does
  const row = (r, x, base, room, colour) => {
    font(g, 700, K.row, T.ui);
    g.fillStyle = colour;
    const head = `${r.control}:`;
    const w = Math.min(g.measureText(head).width, room * 0.62);
    g.fillText(head, x, base, w);
    font(g, 500, K.row, T.ui);
    g.fillStyle = T.ink;
    g.fillText(String(r.action), x + w + 12, base, Math.max(40, room - w - 12));
  };
  const disc = (x, base, colour) => {
    g.fillStyle = colour;
    g.beginPath();
    g.arc(x, base - 12, 11, 0, 2 * Math.PI);
    g.fill();
  };
  let base = y + 4;
  for (const r of both) {
    base += pitch;
    disc(36, base, T.left);
    disc(60, base, T.right);
    row(r, 84, base, K.w - 84 - 24, T.ink);
  }
  if (sided) {
    base += pitch;
    const half = K.w / 2;
    for (const [name, x, colour] of [['Left hand', 24, T.left], ['Right hand', half + 12, T.right]]) {
      disc(x + 12, base, colour);
      font(g, 700, K.small, T.ui);
      g.fillStyle = colour;
      g.fillText(name, x + 34, base, half - 70);
    }
    for (let i = 0; i < sided; i++) {
      base += pitch;
      if (left[i]) row(left[i], 24, base, half - 48, T.left);
      if (right[i]) row(right[i], half + 12, base, half - 48, T.right);
    }
  }
  if (foot) {
    font(g, 500, K.small, T.ui);
    g.fillStyle = T.dim;
    g.fillText(foot, 24, K.h - 20, K.w - 48);
  }
}

// ---------------------------------------------------------------- the sign

// The figures of a finished run as the sign words them. result: { moves,
// bumps, timeText }, or the line itself.
export function resultText(result) {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  return `${plural(Number(result.moves) || 0, 'move')}, ${plural(Number(result.bumps) || 0, 'bump')}, ${result.timeText || '0:00'}`;
}

// The sign ahead of the car when the run is done, 1024 x 512.
export function paintSign(g, result, T = THEME) {
  const N = SIGN;
  backdrop(g, N.w, N.h, T, T.ok, 12);
  g.textAlign = 'center';
  font(g, 700, N.title, T.ui);
  g.fillStyle = T.ok;
  g.fillText(SIGN_TITLE, N.w / 2, 196, N.w - 80);
  font(g, 500, N.figures, T.num);
  g.fillStyle = T.ink;
  g.fillText(resultText(result), N.w / 2, 304, N.w - 80);
  font(g, 500, N.hint, T.ui);
  g.fillStyle = T.dim;
  g.fillText(result && result.plan === false ? SIGN_HINT_FIND : SIGN_HINT, N.w / 2, 426, N.w - 60);
  g.textAlign = 'left';
}

// ---------------------------------------------------------------- the plan screen

// The debug lines as a list: handed as a list, or as one text with a line
// to a row. Nothing gives an empty list.
export function debugLines(debug) {
  if (debug == null || debug === false) return [];
  const list = Array.isArray(debug) ? debug : String(debug).split('\n');
  return list.map((s) => String(s)).filter((s) => s !== '');
}

// How the plan screen (512 x 512) is shared: the plan on top, the debug
// lines under it. Returns { map: { x, y, w, h } or null, text: { x, y, w, h }
// or null, rows: how many lines of text there is room for }.
export function planSplit(showMap, lineCount) {
  const P = PLAN;
  if (!lineCount) return { map: showMap ? { x: 0, y: 0, w: P.w, h: P.h } : null, text: null, rows: 0 };
  if (!showMap) return { map: null, text: { x: 0, y: 0, w: P.w, h: P.h }, rows: Math.floor((P.h - 16) / P.pitch) };
  const rows = Math.min(lineCount, 5);
  const th = rows * P.pitch + 16;
  return { map: { x: 0, y: 0, w: P.w, h: P.h - th }, text: { x: 0, y: P.h - th, w: P.w, h: th }, rows };
}

// The debug lines (with ?vrdebug in the address), in a box of the plan screen.
export function paintDebug(g, lines, box, rows, T = THEME) {
  const P = PLAN;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.fillStyle = T.bg;
  g.fillRect(box.x, box.y, box.w, box.h);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  font(g, 500, P.text, T.num);
  g.fillStyle = T.ink;
  const measure = measurer(g);
  const out = [];
  for (const line of lines) {
    const left = rows - out.length;
    if (left <= 0) break;
    for (const part of wrapLines(measure, line, box.w - 24, left)) out.push(part);
  }
  for (let i = 0; i < out.length && i < rows; i++) g.fillText(out[i], box.x + 12, box.y + 8 + (i + 1) * P.pitch - 12, box.w - 24);
}
