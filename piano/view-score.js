/**
 * view-score.js: the part as sheet music. A grand staff that is read as printed music is read: it stands still, the place
 * moves over it, and what has been played makes room for what comes next.
 *
 * createScore(root, { onAction }) -> { update(state), frame({ songTime }), destroy() }: the same agreement as for the
 * strip (view-strip.js), and the same state. Of the Layout only `score` is read (score-layout.js ScoreLayout), of the
 * Display the sections, the numbers of the bars and the harmony; everything else comes from the chart itself.
 *
 * How it is built. score-layout.js says which bars are in sight (turnPage) and where everything of a line stands
 * (planLine); engraving.js says where the notes stand in their bars. A line, that is all bars that are turned at once, is
 * drawn once and kept for as long as it is in sight: one SVG in which the ink of every step is a group of its own. A step
 * then costs a class on two of these groups and the block of the step that is due; the line that is turned next is
 * drawn ahead, in the time nobody needs, and lies ready under the one it will replace. Nothing is measured in the document.
 *
 * What the player can rely on:
 * - Nothing that is being read or is still to be read moves or changes. A line is turned when play has finished its
 *   first step behind it, and what follows comes up in its place: the eye finds the next bars where it goes for them.
 * - What is to be struck now stands on a block in the hand's colour, one in each staff that strikes. What is over is
 *   grey; what is to come is ink, even where it reaches into a block, and so is what has been struck for as long as it is to
 *   be held; what is outside the stretch is faint.
 * - A verdict is told by its shape, a hand by its staff and by the corners of its block; colour only says it again.
 */

import { engraveBar, engraveHead, engraveLooseHead } from './engraving.js';
import { GLYPHS, UNITS, WEIGHTS } from './music-glyphs.js';
import { strayNote } from './notation.js';
import {
  endsOf, isShort, loopSheet, nextTurn, planLine, scoreFacts, sheetFor, smallClef, turnPage, usualTops,
} from './score-layout.js';
import { chordHtml, chordText, iconSvg, STATUS_ICON } from './view-glyphs.js';
import { railLabels, wasMoved, writtenEm } from './view-strip.js';

const SEEK_STATES = ['paused', 'ready', 'finished'];
const OUTLINED = ['paused', 'ready', 'countin']; // nothing is due yet: the block is a line and no fill

// The block of the step that is due, in spaces.
const PAD = 0.42; // of colour on either side of the heads and their signs
const PAD_LEAST = 0.14; // on the left, where a repeat sign is near
const OVER_STAFF = 0.85; // it stands out over and under the staff,
const OVER_HEAD = 0.95; // or over and under a note beyond it: from the middle of the head,
const OVER_DOT = 0.35; // or from the edge of the dot that says it is struck short, or of the number of its finger
const LINE = 2; // px: the line round it (view-score.css),
const KEYLINE = 2.5; // and a little more, which what is to come stays clear of
const PASSING = ['beam', 'tie', 'tuplet', 'octave']; // what goes on over a column

const FIRST_COLUMN = 1.4; // spaces from the beginning of a bar to its first note, at least
const PLACE_HALF = 7; // px: half of the head of the line that says where play is (view-score.css);
const PLACE_OVER = 4; // it begins so far over the staff's band,
const PLACE_UNDER = 5; // and its tip is so far in it
const MARK_HALF = 0.52; // of the size of a mark: from its middle to the edge of the line of the sheet's colour round it
const CROSSES_MOST = 3; // more wrong keys than this are not told apart,
const CROSS_ROOM = 10; // nor more than there is room for: px of a column for each
const CROSS_UNDER = 4; // px: so far one hangs out under the mark it stands beside (view-score.css)
const AWAY = 'translate3d(0,-9999px,0)';
const SLICE = 5; // ms of drawing ahead at a time
const AT_ONCE = 24; // ms after which a page that is laid out anew comes line by line

const CROSS = iconSvg('cross');
const CROSS_SHAPE = CROSS.replace(/<\/?svg[^>]*>/g, ''); // the same, to stand in a drawing
const ICON = Object.freeze(Object.fromEntries(Object.entries(STATUS_ICON).map(([status, icon]) => [status, iconSvg(icon)])));

// ------------------------------------------------------------------------------------- ink

/**
 * A piece of ink: an item of engraving.js as path data in UNITS, from the left edge of its bar and the top line of the first
 * staff, with the box it fills and what it belongs to.
 * @typedef {object} Ink
 * @property {string} d
 * @property {string} layer  pieces of one layer may be one path: '' for heads, stems and signs, else the role, or one of TIES
 * @property {number} l
 * @property {number} t
 * @property {number} r
 * @property {number} b
 * @property {string} role
 * @property {number} step
 * @property {number | null} at
 * @property {number | null} midi
 * @property {number | null} end  where that is over, in units from the beginning of the song (ScoreFacts.placeOf); null for a clef and a
 *   metre, which are never played
 */

const outlines = new Map(); // a glyph in a size -> its contours: where each begins, and the rest of it, which is relative
function contours(name, size) {
  const key = `${name}|${size}`;
  let found = outlines.get(key);
  if (!found) {
    found = [...GLYPHS[name].d.matchAll(/M\s*(-?[\d.]+)[\s,]*(-?[\d.]+)([^M]*)/g)].map(([, x, y, rest]) => ({
      x: x * size,
      y: y * size,
      rest: size === 1 ? rest : rest.replace(/-?[\d.]+/g, (value) => ` ${Math.round(value * size * 10) / 10}`),
    }));
    outlines.set(key, found);
  }
  return found;
}

const units = (spaces) => Math.round(spaces * UNITS);

/**
 * @param {import('./engraving.js').Item} item
 * @param {number} dx  UNITS: where its bar begins to be written
 * @param {number} dy  UNITS: the top line of its staff
 * @returns {Ink}
 */
function inkOf(item, dx, dy) {
  const { role, step, at, midi } = item;
  if (item.kind === 'glyph') {
    const x = units(item.x) + dx;
    const y = units(item.y) + dy;
    const [l, t, r, b] = GLYPHS[item.name].box;
    const d = contours(item.name, item.size).map((one) => `M${Math.round(one.x + x)} ${Math.round(one.y + y)}${one.rest}`).join('');
    return { d, layer: '', l: x + l * item.size, t: y + t * item.size, r: x + r * item.size, b: y + b * item.size, role, step, at, midi };
  }
  if (item.kind === 'line') {
    // Half its weight to either side of the line from one end to the other: upright, level, or, through a grace note, slanted.
    const [across, down] = [item.x2 - item.x1, item.y2 - item.y1];
    const half = item.w / 2 / (Math.hypot(across, down) || 1);
    const corners = [[1, -1], [2, -1], [2, 1], [1, 1]].map(([end, side]) => (
      [units(item[`x${end}`] + side * half * down) + dx, units(item[`y${end}`] - side * half * across) + dy]
    ));
    const [xs, ys] = [0, 1].map((k) => corners.map((corner) => corner[k]));
    const [l, t, r, b] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const d = across && down ? `M${corners.map(([x, y]) => `${x} ${y}`).join('L')}Z` : rect(l, t, r, b);
    return { d, layer: '', l, t, r, b, role, step, at, midi };
  }
  const box = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
  const d = item.d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_, px, py) => {
    const x = units(px) + dx;
    const y = units(py) + dy;
    box.l = Math.min(box.l, x);
    box.r = Math.max(box.r, x);
    box.t = Math.min(box.t, y);
    box.b = Math.max(box.b, y);
    return `${x} ${y}`;
  });
  return { d, layer: role, ...box, role, step, at, midi };
}

// A box as a path, drawn the way round the glyphs are: where two of them overlap the ink adds up.
const rect = (l, t, r, b) => `M${l} ${t}V${b}H${r}V${t}Z`;

// Ink as markup: one path for each layer of it.
function pathsOf(inks) {
  const layers = new Map();
  for (const { layer, d } of inks) layers.set(layer, (layers.get(layer) ?? '') + d);
  let html = '';
  for (const [layer, d] of layers) html += `<path${TIES.includes(layer) ? ` class="sc-${layer}"` : ''} d="${d}"/>`;
  return html;
}

// A tie over the edge of what is turned at once is drawn for either case. Where the bar on the other side stands beside its own its first
// half runs 'through' into the bar line and its second half is 'joined' to that over the gutter; else the first one is 'closed' before
// the line, and the second one 'begun' behind it.
const TIES = ['through', 'closed', 'joined', 'begun'];
const TIE_SHORT = 0.35; // spaces from the end of a closed one to the line

const pointsOf = (d) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => [Number(x), Number(y)]);

// A tie that runs into the line at the end of its bar, ended before that, as print does it at the end of a row: the whole bow, as high as
// the half one.
function closedTie(d) {
  const points = pointsOf(d);
  const [from, to] = [points[0][0], points[3][0] - TIE_SHORT];
  const lean = 0.3 * (to - from);
  // Its outer edge and its inner one: each begins at one end of the path and comes to its height in the middle of that.
  const [outer, inner] = [[0, 3], [7, 4]].map(([end, top]) => {
    const [low, high] = [points[end][1], points[top][1]];
    const far = low + (high - low) / 0.75;
    return [[from, low], [from + lean, far], [to - lean, far], [to, low]].map(([x, y]) => `${x.toFixed(3)} ${y.toFixed(3)}`);
  });
  return `M${outer[0]}C${outer.slice(1).join(' ')}L${inner[3]}C${inner[2]} ${inner[1]} ${inner[0]}Z`;
}

// The second half of a tie, beginning so far before its bar.
function joinedTie(d, wide) {
  const points = pointsOf(d);
  const [from, to] = [points[0][0], points[3][0]];
  const longer = (to - from + wide) / (to - from);
  return d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_, x, y) => `${(to - (to - x) * longer).toFixed(3)} ${y}`);
}

// ------------------------------------------------------------------------------------- a wrong key

const TOP_LINES = { G: 10, F: -2 }; // what stands on the top line of a staff, in steps from middle C
const downTo = (line, { clef, octave }) => (TOP_LINES[clef] + 7 * octave - line) / 2; // spaces from there to another place

// How many lines beyond the staff a note needs.
function beyond(line, staff) {
  const y = downTo(line, staff);
  return Math.max(0, -y, y - 4);
}

const FIGURE = 0.9; // the size of an 8 at a head
const OCTAVES = 7; // from one end of a keyboard to the other

// The ink of a wrong key, its head at x = 0. One that would be out of sight is written in the nearest octave that is not, with the
// figure a clef has for that. `inSight` says of a height, from one place to another in spaces under the top line, whether it is.
function strayInks(note, staff, inSight) {
  const side = downTo(note.line, staff) < 2 ? 1 : -1; // over the staff or under it
  for (let octaves = 0; ; octaves++) {
    const line = note.line - 7 * octaves * side;
    const y = downTo(line, staff);
    const { items } = engraveLooseHead({ ...note, line }, staff);
    if (octaves) {
      const names = [...String(7 * octaves + 1)].map((figure) => `tuplet${figure}`);
      const wide = names.map((name) => (GLYPHS[name].box[2] / UNITS) * FIGURE);
      let x = -0.5 * wide.reduce((sum, one) => sum + one, 0);
      names.forEach((name, i) => {
        const at = side > 0 ? y - 0.8 : y + 0.8 + 1.5 * FIGURE;
        items.push({ kind: 'glyph', role: 'octave', name, x, y: at, size: FIGURE, step: -1, at: null, midi: null });
        x += wide[i];
      });
    }
    const inks = items.map((item) => inkOf(item, 0, 0));
    const [top, bottom] = [Math.min(...inks.map(({ t }) => t)) / UNITS, Math.max(...inks.map(({ b }) => b)) / UNITS];
    if (octaves === OCTAVES || inSight(top, bottom)) return { y, inks };
  }
}

// ------------------------------------------------------------------------------------- the part

// Whether two rectangles are filled alike. The Layout is made anew for much that is no concern of the sheet.
const isSame = (one, other) => other !== null && Object.keys(one).every((key) => one[key] === other[key]);

/**
 * Makes the part. The agreement is at the head of this file.
 *
 * @param {HTMLElement} root
 * @param {{ onAction: (action: object) => void }} hooks
 * @returns {{ update: (state: { model: object, layout: object, display: object }) => void,
 *   frame: (time: { songTime: number }) => void, destroy: () => void }}
 */
export function createScore(root, { onAction }) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const make = (parent, cls) => {
    const el = doc.createElement('div');
    el.className = cls;
    parent.append(el);
    return el;
  };

  const all = make(root, 'sc');
  all.setAttribute('aria-hidden', 'true');
  const under = make(all, 'sc-units');
  const cuts = make(all, 'sc-cuts');
  const over = make(all, 'sc-over');
  const blocks = { R: make(over, 'sc-due hand-R'), L: make(over, 'sc-due hand-L') };
  const coming = make(over, 'sc-next'); // what of the next steps would lie under them
  const strays = make(over, 'sc-strays');
  for (const block of Object.values(blocks)) block.hidden = true;

  let dead = false;
  let away = false; // it has been hidden since the last update: play may have gone on without it
  const watch = new win.MutationObserver(() => {
    away = true;
  });
  watch.observe(root, { attributes: true, attributeFilter: ['hidden'] });
  let layout = null; // the ScoreLayout,
  let fitted = null; // the same, fitted to the px of this screen,
  let sheet = null; // and as it is drawn: a loop may ask for another one
  let grain = 1; // one device px, in CSS px
  let display = null;
  let chart = null;
  let facts = null;
  let practice = null;
  let labelled = ''; // what the display last had to say over the bars,
  let labels = []; // by the index of the bar
  let doubles = new Set(); // the bars that end with a double line: a section begins behind them
  let rules = null;
  let ends = { first: 0, last: -1 }; // the bars of the stretch
  let page = null;
  let cells = []; // for each unit of the page: { el, x, y, w, cut, front, back }
  let head = null; // where bars are turned one by one, the clefs before the first cell: { el, tops }

  let shownStep = -1;
  let shownRevision = -1;
  let shownResults = null;
  let shownRun = '';
  let shownState = '';
  let shownEar = null;
  let canSeek = false;
  let dueKey = '';
  let strayKey = '';
  let numbered = null; // the bar number that is filled

  let byClock = false; // the line runs by the time of the song, and not to the step that is due
  let clockTime = null;
  let course = null; // the times and places it runs along, null until they are asked for
  const now = { made: null, at: '' }; // where it stands: the line of music, and its transform there
  let raised = null; // the one whose head stands on the block

  let job = null; // the line that is being drawn ahead: { unit, line, work, made }
  let waiting = 0; // the handle of the next slice of it

  // ---------------------------------------------------------------- drawing a line

  const snap = (px) => Math.round(px / grain) * grain;
  const px = (value) => Math.round(value * 1000) / 1000;
  // The thickness of a line in whole device px, so that all of them are equally dark.
  const weight = (spaces, space) => Math.max(1, Math.round((spaces * space) / grain)) * grain;

  // The five lines of a staff over a width, as a path in px.
  function staffPath(x1, x2, top, space) {
    const thick = weight(WEIGHTS.staffLine, space);
    let d = '';
    for (let i = 0; i < 5; i++) {
      const y = snap(top + i * space - thick / 2);
      d += rect(px(x1), px(y), px(x2), px(y + thick));
    }
    return d;
  }

  // The line at one side of a bar: `x` is its outer edge, `side` 1 where the bar lies to the right of it.
  function barPath(kind, x, side, tops, space) {
    const top = snap(Math.min(...Object.values(tops)) - weight(WEIGHTS.staffLine, space) / 2);
    const bottom = Math.max(...Object.values(tops)) + 4 * space + weight(WEIGHTS.staffLine, space) / 2;
    const thin = weight(WEIGHTS.bar, space);
    const thick = weight(WEIGHTS.thickBar, space);
    const gap = weight(WEIGHTS.barGap, space) * (kind === 'double' ? 0.8 : 1);
    let d = '';
    let at = snap(x);
    const add = (wide) => {
      const [l, r] = side > 0 ? [at, at + wide] : [at - wide, at];
      d += rect(px(l), px(top), px(r), px(bottom));
      at += side * (wide + gap);
    };
    if (kind === 'single') add(thin);
    else if (kind === 'double') {
      add(thin);
      add(thin);
    } else {
      add(thick);
      add(thin);
    }
    if (kind === 'repeat') {
      const r = 0.24 * space;
      const cx = px(at + side * r);
      for (const staff of Object.values(tops)) {
        for (const y of [1.5, 2.5]) d += discPath(cx, staff + y * space, r);
      }
    }
    return d;
  }

  const discPath = (cx, cy, r) => {
    const arc = `a${px(r)} ${px(r)} 0 1 0`;
    return `M${px(cx - r)} ${px(cy)}${arc} ${px(2 * r)} 0${arc} ${px(-2 * r)} 0Z`;
  };

  const group = (cls, x, y, space, inner) => (
    `<g${cls ? ` class="${cls}"` : ''} transform="translate(${px(x)} ${px(y)})scale(${px((space / UNITS) * 1000) / 1000})">${inner}</g>`
  );

  function headMarkup(clef, tops, space) {
    const { hands } = facts;
    const first = tops[hands[0]];
    const { staves } = engraveHead({ clef, signature: facts.notation.signature }, hands);
    const inks = hands.flatMap((hand) => staves[hand].map((item) => inkOf(item, 0, units((tops[hand] - first) / space))));
    return group('sc-clef', 0, first, space, pathsOf(inks));
  }

  // Engraves a bar in its place: its ink, staff by staff, and in groups that change their look together: what is struck at
  // a step, or not struck at all, and is over at the same time.
  function engraved(planned, plan) {
    const measure = facts.notation.measures[planned.index];
    const { hands } = facts;
    const { space, tops } = plan;
    const first = tops[hands[0]];
    const { lead, sign, tail } = planned;
    const bar = engraveBar(measure, { width: planned.w / space - lead - tail, hands, ...planned.beside });
    const { firstStep, lastStep, origin } = facts.bars[planned.index];
    const inks = {};
    const alone = sheet.unit === 'bar';
    const isLast = planned === plan.bars[plan.bars.length - 1];
    const gutter = alone && planned.x / space; // spaces that lie before it
    let signAt = lead - sign; // a repeat sign stands behind a clef and a metre, as in print
    for (const hand of hands) {
      const dy = units((tops[hand] - first) / space);
      inks[hand] = bar.staves[hand].items.flatMap((item) => {
        // The metre of the row below stands behind the line at the end.
        const notice = item.role === 'metre' && item.x > bar.right;
        const ink = inkOf(item, units(notice ? lead + tail : item.role === 'metre' ? lead - sign : lead), dy);
        if (item.role === 'metre' && !notice) signAt = Math.max(signAt, ink.r / UNITS + 0.4);
        const over = item.role === 'octave' ? measure.length : item.end; // the line of an 8va goes with its bar
        ink.end = over === null ? null : origin + over;
        if (item.role !== 'tie') return [ink];
        const other = (layer, d) => ({ ...inkOf({ ...item, d }, units(lead), dy), end: ink.end, layer });
        if (isLast && ink.r > units(lead + bar.right) - 2) {
          return [other('closed', closedTie(item.d)), ...(alone ? [{ ...ink, layer: 'through' }] : [])];
        }
        const comesOn = gutter && ink.l < units(lead + bar.left) + 2;
        return comesOn ? [{ ...ink, layer: 'begun' }, other('joined', joinedTie(item.d, gutter + lead))] : [ink];
      });
      if (planned.clefs.includes(hand)) {
        const { item } = smallClef(measure.staves[hand].clef);
        const ink = inkOf(item, 0, dy);
        signAt = Math.max(signAt, ink.r / UNITS + 0.4);
        inks[hand].push({ ...ink, end: null });
      }
    }

    // The columns, and what is struck in them. One step may have two, side by side, `x` and `to`: four notes against five are written so,
    // or a grace note before its note.
    const columns = bar.columns.map(({ at, x, step }) => ({ at, step, x: planned.x + (x + lead) * space }));
    const struck = [];
    for (const { at, step, x } of columns) {
      if (step < 0) continue;
      const known = struck.find((one) => one.step === step);
      if (known) {
        known.to = x;
        known.ats.push(at);
      } else struck.push({ step, x, to: x, ats: [at], room: Infinity });
    }
    // `room`: px to the nearest one over which something may stand.
    const middle = ({ x, to }) => (x + to) / 2;
    for (let i = 1; i < struck.length; i++) {
      struck[i].room = middle(struck[i]) - middle(struck[i - 1]);
      struck[i - 1].room = Math.min(struck[i - 1].room, struck[i].room);
    }

    const groups = new Map();
    for (const hand of hands) {
      for (const ink of inks[hand]) {
        const key = `${ink.step}|${ink.end}`;
        if (!groups.has(key)) groups.set(key, { step: ink.step, end: ink.end, bar: planned.index, inks: [], el: null, look: '' });
        groups.get(key).inks.push(ink);
      }
    }
    const clear = sign ? signAt + sign : lead; // spaces: what stands at its beginning ends there
    const edge = planned.x + (lead + bar.right) * space;
    return {
      index: planned.index, x: planned.x, w: planned.w, firstStep, lastStep, inks, columns, struck, clear,
      sign: sign ? planned.x + signAt * space : null, // px: where the repeat sign begins
      enter: clear ? planned.x + clear * space : planned.index === plan.bars[0].index ? plan.head : planned.x, // px: where play comes in,
      edge, // and where it leaves the bar,
      close: edge + tail * space, // at the line that closes it: the other side of that
      groups: [...groups.values()],
    };
  }

  // Draws a line in steps, so that it can be done piece by piece.
  function* drawn(line, unit) {
    const repeat = rules.loop ? { from: ends.first, to: ends.last } : null;
    const plan = planLine(facts, sheet, line, { repeat, doubles, end: ends.last, cell: unit });
    const { hands } = facts;
    const { space } = plan;
    const tops = Object.fromEntries(hands.map((hand) => [hand, snapTop(plan.tops[hand], space)]));
    plan.tops = tops;
    const bars = [];
    for (const planned of plan.bars) {
      bars.push(engraved(planned, plan));
      yield;
    }

    plan.said = []; // px, from and to: where something is written over the bars
    const alone = sheet.unit === 'bar';
    const last = plan.bars[plan.bars.length - 1];
    const right = snap(last.x + last.w);
    let html = `<div class="sc-now" style="transform:${AWAY}"></div>` +
      `<svg class="sc-ink" width="${px(plan.w)}" height="${plan.h}" focusable="false">` +
      `<path class="sc-staff" d="${hands.map((hand) => staffPath(0, right, tops[hand], space)).join('')}"/>`;
    if (!alone) {
      const { staves } = facts.notation.measures[line.from];
      html += headMarkup({ R: staves.R.clef, L: staves.L.clef }, tops, space);
    }
    let d = alone || hands.length === 1 ? '' : barPath('single', 0, 1, tops, space);
    for (const { sign } of bars) if (sign !== null) d += barPath('repeat', sign, 1, tops, space);
    bars.forEach(({ close }, i) => {
      d += barPath(plan.bars[i].close, close, -1, tops, space);
    });
    html += `<path class="sc-lines" d="${d}"/>`;
    const swings = facts.notation.swing > 0 && !unit && !(alone && sheet.marks);
    for (const bar of bars) {
      html += group('', bar.x, tops[hands[0]], space, bar.groups.map((one) => `<g class="sc-n">${pathsOf(one.inks)}</g>`).join(''));
    }
    html += '</svg>';
    for (const bar of bars) {
      html += `<div class="sc-bar" style="left:${px(bar.x)}px;width:${px(bar.w)}px"${barTarget(bar)}></div>`;
      html += labelMarkup(bar, line, plan, cells[unit].x, swings && bar === bars[0]);
    }
    html += '<div class="sc-marks"></div>';
    if (isShort(line, rules)) {
      const middle = (tops[hands[0]] + tops[hands[hands.length - 1]] + 4 * space) / 2;
      html += endMarkup(right, plan.w - right, middle);
    }
    yield;

    const el = doc.createElement('div');
    el.className = 'sc-line';
    el.style.cssText = `width:${px(plan.w)}px;height:${plan.h}px`;
    el.innerHTML = html;
    const groups = bars.flatMap((bar) => bar.groups);
    const elements = el.querySelectorAll('.sc-n');
    groups.forEach((one, i) => {
      one.el = elements[i];
    });
    const numbers = new Map([...el.querySelectorAll('.sc-no')].map((number) => [Number(number.dataset.bar), number]));
    return {
      el, line, unit, plan, bars, groups, numbers, now: el.firstElementChild, marks: el.querySelector('.sc-marks'), marked: new Map(),
      when: '', ties: [],
    };
  }

  // The top line of a staff where all five fall on whole device px.
  function snapTop(top, space) {
    const thick = weight(WEIGHTS.staffLine, space);
    return snap(top - thick / 2) + thick / 2;
  }

  function barTarget({ firstStep }) {
    return firstStep < facts.barOf.length ? ` data-step="${firstStep}"` : '';
  }

  // What stands over a bar: the letter of a section, the number, the harmony. The first ones of a row stand over the clef. `margin`: px
  // from the edge of the sheet to the line of music; `swings`: it is said as well that the piece does. (A letter and the name of a chord
  // are no words, for a browser that translates the page.)
  function labelMarkup(bar, line, plan, margin, swings) {
    const { number: size, chord: chordSize, rail } = sheet;
    const list = labels[bar.index] ?? [];
    const above = bar.index === line.from && plan.head > 0;
    const placeAt = (label) => columnX(bar, label.step) - 0.6 * plan.space;
    let html = '';
    let from = -Infinity;
    list.forEach((label, i) => {
      if (label.number > 0 || label.letter) {
        const x = above ? 0 : bar.x + 5;
        const letter = label.letter ? `<span class="sc-let" translate="no"><span class="lbl">${label.letter}</span></span>` : '';
        const number = label.number ? `<span class="sc-no" data-bar="${bar.index}"><span class="lbl">${label.number}</span></span>` : '';
        // Where the marks have no band of their own a number in the middle of a row stands on the bar line, between them, as far as
        // the edge of the sheet allows.
        const over = !above && !sheet.marks;
        const place = `left:${px(snap(over ? bar.x : x))}px${over ? `;--sc-edge:${px(1 - margin - bar.x)}px` : ''}`;
        html += `<div class="sc-lab${over ? ' over' : ''}" style="${place}">${letter}${number}</div>`;
        const wide = (label.letter ? 1.5 * size : 0) + (label.number ? (0.5 * String(label.number).length + 0.6) * size : 0);
        const left = over ? Math.max(1 - margin, bar.x - wide / 2) : x;
        plan.said.push([left, left + wide]);
        from = x + wide + 6;
      }
      if (!label.chord || !chordSize) return;
      const own = placeAt(label);
      const at = Math.max(own, from);
      const end = at + (writtenEm(chordText(label.chord)) + 0.3) * chordSize;
      // One that changes inside a bar stands over the note it comes with, or it would be taken for the harmony of another. The
      // one at the beginning makes room for it.
      const lean = 1.6 * plan.space;
      const next = list[i + 1];
      if (label.bar < 0 ? at - own > lean : next && next.chord && end - placeAt(next) > lean) return;
      if (end > plan.w + 0.3 * chordSize) return; // it would be cut off
      const name = `<span class="lbl sym" translate="no">${chordHtml(label.chord)}</span>`;
      html += `<div class="sc-lab sc-chord" style="left:${px(at)}px">${name}</div>`;
      plan.said.push([at, end]);
      from = end;
    });
    if (swings) {
      const x = Math.max(0, from);
      html += swingMarkup(x);
      if (!sheet.marks) plan.said.push([x, x + 3.5 * size]);
    }
    return html ? `<div class="sc-rail" style="height:${rail}px">${html}</div>` : '';
  }

  const columnX = (bar, step) => (bar.struck.find((one) => one.step === step) ?? bar.columns[0] ?? { x: bar.x }).x;

  // The eighths of a piece that swings are written even, and it is said once how they are played: at the head of the sheet, in the
  // margin over the clef, or behind the number (`x`) where the ends of the steps have no band of their own.
  function swingMarkup(x) {
    const { rail, marks, number, pad, head: clefs, space } = sheet;
    const size = Math.max(15, 0.85 * number);
    const long = writtenEm('SWING') * size;
    // With few signs behind the clef it begins further out, as near to the edge as need be, to be clear of the first column.
    const left = marks ? Math.max(1 - pad, Math.min(0, clefs + FIRST_COLUMN * space - PLACE_HALF - long)) : x;
    const place = `--fs:${px(size)}px;left:${px(left)}px;${marks ? `top:${rail}px;height:${marks}px` : ''}`;
    return `<div class="sc-lab sc-word" translate="no" data-end="${px(left + long)}" style="${place}"><span class="lbl">Swing</span></div>`;
  }

  // It gives way to the end of a step that is told in the same place: `from` is where the first one in its line of music begins.
  function clearWord(made, from) {
    const inHead = head ? head.el.querySelector('.sc-word') : null;
    const word = inHead ?? made.el.querySelector('.sc-word');
    if (word) word.hidden = from < Number(word.dataset.end) - (inHead ? sheet.head : 0);
  }

  // The words behind the last bar of the song, in the middle of the room that is left there: from `left` on, `wide`. They stand a space
  // clear of its line and are no smaller than the numbers of the bars; where that cannot be the line says it alone.
  function endMarkup(left, wide, middle) {
    const { number, space } = sheet;
    const size = Math.min(1.5 * number, (wide - 2 * space) / writtenEm('THE END'));
    if (size < number) return '';
    const place = `--fs:${px(size)}px;left:${px(left)}px;width:${px(wide)}px;top:${px(middle)}px`;
    return `<div class="sc-end" style="${place}"><span class="lbl">The end</span></div>`;
  }

  // ---------------------------------------------------------------- the page

  const finish = (work) => {
    let step = work.next();
    while (!step.done) step = work.next();
    return step.value;
  };

  // Puts a line into its place. Where it comes up softly what stood there stays under it until then (see view-score.css), and no
  // longer: what of that hung over the edge of the line would still be seen.
  function show(cell, made, softly) {
    const fades = softly && !win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    bare(cell);
    if (cell.front && fades) cell.back = cell.front;
    else if (cell.front) cell.front.el.remove();
    cell.front = made;
    course = null;
    if (cell === cells[0]) drawHead(made ? made.plan : null);
    if (!made) return;
    if (made.el.parentNode !== cell.el) cell.el.append(made.el);
    made.el.classList.toggle('up', fades);
    made.el.classList.add('on');
  }

  function bare(cell) {
    if (cell.back) cell.back.el.remove();
    cell.back = null;
  }

  under.addEventListener('transitionend', ({ target }) => {
    const cell = cells.find(({ front }) => front !== null && front.el === target);
    if (cell) bare(cell);
  });

  function dropJob() {
    if (job && job.made) job.made.el.remove();
    job = null;
  }

  // Brings what is in the document to what the page asks for. The line play is in is drawn at once if it is not there, and so
  // are the others when the page is laid out anew, as far as that is quick; else they come when they are ready.
  function settle(anew) {
    const from = win.performance.now();
    for (let k = 0; k < cells.length; k++) {
      const i = (page.at + k) % cells.length;
      const cell = cells[i];
      const line = page.lines[i];
      if (!anew && holds(cell, line)) continue;
      const ready = job && line && job.unit === i && sameBars(job.line, line) ? job : null;
      if (!line) {
        show(cell, null, false);
        endCell(cell, i);
      } else if (!k || (anew && win.performance.now() - from < AT_ONCE)) {
        const made = ready ? ready.made ?? finish(ready.work) : finish(drawn(line, i));
        if (ready) job = null;
        show(cell, made, false);
      } else if (ready && ready.made) {
        job = null;
        show(cell, ready.made, true);
      } else if (anew) show(cell, null, false);
    }
    prepare();
  }

  const sameBars = (one, other) => one.from === other.from && one.to === other.to;
  const holds = (cell, line) => (line ? cell.front !== null && sameBars(cell.front.line, line) : cell.front === null);

  // Nothing comes after the last bar. Where bars are turned one by one the place to the right of it says so; a row says it behind its
  // own last bar (drawn), and those under it are left empty.
  function endCell(cell, i) {
    const el = doc.createElement('div');
    el.className = 'sc-line on';
    el.style.cssText = `width:${px(cell.w)}px;height:${sheet.rowH}px`;
    if (sheet.unit === 'bar' && page.lines[i - 1]) el.innerHTML = endMarkup(0, cell.w, (sheet.rail + sheet.marks + sheet.rowH) / 2);
    cell.el.append(el);
    cell.back = { el };
  }

  // What is drawn when nothing else is to be done: the lines that should be in sight already, in the order they are read, and
  // then the one that is turned next.
  function wanted() {
    for (let k = 0; k < cells.length; k++) {
      const unit = (page.at + k) % cells.length;
      const line = page.lines[unit];
      if (line && !holds(cells[unit], line)) return { unit, line };
    }
    return nextTurn(page, rules);
  }

  // The page may have been laid out anew since a slice was asked for: that one then works at what is wanted by now.
  function prepare() {
    const next = wanted();
    if (!next || !job || job.unit !== next.unit || !sameBars(job.line, next.line)) {
      dropJob();
      if (next) job = { unit: next.unit, line: next.line, work: drawn(next.line, next.unit), made: null };
    }
    if (job && !job.made && !waiting) waiting = soon(slice);
  }

  const soon = (fn) => (win.requestIdleCallback ? win.requestIdleCallback(fn, { timeout: 200 }) : win.setTimeout(fn, 40));
  const forget = (handle) => (win.cancelIdleCallback ? win.cancelIdleCallback(handle) : win.clearTimeout(handle));

  function slice() {
    waiting = 0;
    if (dead || !job || job.made) return;
    const from = win.performance.now();
    let step;
    do step = job.work.next();
    while (!step.done && win.performance.now() - from < SLICE);
    if (!step.done) {
      waiting = soon(slice);
      return;
    }
    const { unit, line } = job;
    const made = step.value;
    if (page.lines[unit] && sameBars(page.lines[unit], line)) {
      dress(made, page.when[unit]);
      job = null;
      show(cells[unit], made, false); // made this moment, it has nothing to come up from
      mark(made);
      placeLine(placeOf(practice.step)); // it may have stood in the line that has gone
      prepare();
    } else {
      dress(made, 'later');
      job.made = made;
      cells[unit].el.append(made.el); // over the line it will replace, and not to be seen yet
    }
  }

  // ---------------------------------------------------------------- what a step changes

  // How far play has come in what is written, for a line that has been played or is being played: what ends there or before is over,
  // and the rest is still to be held, if it has been struck at all.
  function reached({ line }, when) {
    const { placeOf: places, barOf } = facts;
    const { step, state, lastAdvance } = practice;
    if (step >= places.length) return Infinity;
    // In play-along the next step is due as soon as one is struck, which then still sounds.
    const sounds = rules.leads && state === 'playing' && lastAdvance ? lastAdvance.step : step;
    if (when === 'now') return places[Math.min(sounds, step)];
    // Where a loop has begun again, the lines at its end have been played though their steps are still to come.
    const again = line.from > page.lines[page.at].from && barOf[sounds] < line.from;
    return again ? Infinity : places[sounds];
  }

  // The look of everything in a line: grey what is over, faint what is outside the stretch. And its ties, by the bars beside it.
  function dress(made, when) {
    const { from, to } = rules.range;
    const { step } = practice;
    const place = when === 'later' ? -1 : reached(made, when) + 0.01;
    const [before, behind] = [-1, 1].map((side) => (sheet.unit === 'bar' ? page.lines[made.unit + side] : null));
    const beside = [Boolean(behind) && behind.from === made.line.to + 1, Boolean(before) && before.to === made.line.from - 1];
    made.when = when;
    made.ties = beside.map((is, i) => TIES[2 * i + (is ? 0 : 1)]);
    beside.forEach((is, i) => made.el.classList.toggle(TIES[2 * i], is));
    for (const one of made.groups) {
      const outside = one.step >= 0 ? one.step < from || one.step > to : one.bar < ends.first || one.bar > ends.last;
      const over = one.end !== null && one.end <= place && (one.step < step || when === 'past');
      const look = outside ? 'dim' : over ? 'done' : '';
      if (look === one.look) continue;
      one.look = look;
      one.el.setAttribute('class', look ? `sc-n ${look}` : 'sc-n');
    }
  }

  // The ends of the steps of a line, each over its column.
  function mark(made) {
    const { from, to } = rules.range;
    for (const bar of made.bars) {
      for (const { step, x, to: right, room } of bar.struck) {
        const result = made.when !== 'later' && step < practice.step && step >= from && step <= to ? practice.results[step] : null;
        const status = result && ICON[result.status] && result.status !== 'hit' ? result.status : '';
        const wrong = result ? Math.min(result.wrong | 0, CROSSES_MOST, Math.max(1, Math.floor(room / CROSS_ROOM))) : 0;
        const key = status || wrong ? `${status}|${wrong}` : '';
        const shown = made.marked.get(step);
        if ((shown ? shown.key : '') === key) continue;
        if (shown) shown.el.remove();
        made.marked.delete(step);
        if (!key) continue;
        const el = make(made.marks, `sc-m${status ? ` s-${status}` : ''}`);
        const middle = (x + right) / 2;
        el.style.left = `${px(middle)}px`;
        // A cross beside a mark hangs out under it: that is no harm to a dot, but it would strike a number through.
        const under = status && wrong ? (CROSS_UNDER / made.plan.space) * UNITS : 0;
        const tops = bar.inks[facts.hands[0]].filter((ink) => ink.step === step && (ink.role === 'staccato' || ink.role === 'finger'))
          .map(({ role, t }) => (role === 'finger' ? t - under : t));
        if (tops.length) giveWay(el, made.plan, middle, Math.min(...tops));
        el.innerHTML = `${status ? ICON[status] : ''}${wrong ? `<span class="sc-x n${wrong}">${CROSS.repeat(wrong)}</span>` : ''}`;
        made.marked.set(step, { key, el, from: middle - 0.75 * markSize() });
      }
    }
    if (!made.unit) clearWord(made, Math.min(...[...made.marked.values()].map(({ from: left }) => left)));
  }

  const markSize = () => Math.floor(Math.min(sheet.marks || sheet.rail, 1.7 * sheet.space));

  // The highest notes lean into the band of the marks a little: a head can still be read there, but the dot over it or the number of its
  // finger (`top`, in UNITS) would be lost under the mark of its step. So that stands higher, and is smaller where there is no room for all of it.
  function giveWay({ style }, plan, x, top) {
    const usual = markSize();
    const dot = plan.tops[facts.hands[0]] + (top / UNITS) * plan.space;
    const room = dot - writtenTo(plan, x, usual / 2);
    const size = Math.max(usual / 2, Math.min(usual, room / (2 * MARK_HALF)));
    const up = (sheet.marks ? sheet.rail + sheet.marks / 2 : sheet.rail / 2) - (dot - MARK_HALF * size);
    if (up <= 0) return;
    style.setProperty('--sc-mark', `${px(size)}px`);
    style.marginTop = `${px(-up)}px`;
  }

  // px: where that ends which is written over this place of a line, a number in its box or the name of a chord; 0 where nothing is.
  function writtenTo({ said }, x, half) {
    const { rail, number, chord } = sheet;
    return said.some(([from, to]) => from < x + half && to > x - half) ? (rail + Math.max(1.25 * number, 0.8 * chord)) / 2 : 0;
  }

  // Where the step that is due stands: the line, the bar, its px there and its places in time; null when there is none.
  function placeOf(step) {
    const cell = cells[page.at];
    const made = cell && cell.front;
    if (!made || step >= facts.barOf.length) return null;
    const bar = made.bars.find((one) => one.index === facts.barOf[step]);
    const found = bar && bar.struck.find((one) => one.step === step);
    return found ? { cell, made, bar, x: found.to, ats: found.ats } : null;
  }

  // Whether ink is still to come: of a later step than the one that is due, or a rest behind that.
  const isLater = (ink, { ats }) => (ink.step < 0 ? ink.at !== null && ink.at > Math.max(...ats) : ink.step > practice.step);

  // The box of the block behind the notes of a step in one staff, in UNITS as its ink; null where the hand does not strike.
  function blockBox(place, hand, step) {
    const inks = place.bar.inks[hand];
    const own = inks.filter((ink) => ink.step === step);
    const heads = own.filter((ink) => ink.role === 'head');
    if (!heads.length) return null;
    const { space, tops } = place.made.plan;
    const top = units((tops[hand] - tops[facts.hands[0]]) / space);
    const wide = own.filter(({ role }) => role === 'head' || role === 'sign' || role === 'dot' || role === 'roll');
    const start = Math.min(...wide.map((ink) => ink.l));
    const edge = Math.max(...wide.map((ink) => ink.r));
    const clear = (KEYLINE / space) * UNITS;
    // It stays behind the line at the beginning of the bar, and off the dots of a repeat sign.
    const l = Math.min(start - PAD_LEAST * UNITS, Math.max(start - PAD * UNITS, place.bar.clear * UNITS + clear));
    let t = Math.min(top - OVER_STAFF * UNITS, ...heads.map((ink) => (ink.t + ink.b) / 2 - OVER_HEAD * UNITS));
    let b = Math.max(top + (4 + OVER_STAFF) * UNITS, ...heads.map((ink) => (ink.t + ink.b) / 2 + OVER_HEAD * UNITS));
    // The numbers of its fingers belong on it, however far out they stand. The dot over or under a head belongs on it too; one at the end
    // of a stem is as far out as that, and stands on the sheet with it where no number is beyond it.
    for (const ink of own) {
      if (ink.role !== 'finger') continue;
      t = Math.min(t, ink.t - OVER_DOT * UNITS);
      b = Math.max(b, ink.b + OVER_DOT * UNITS);
    }
    for (const ink of own) {
      if (ink.role !== 'staccato' || ink.b + OVER_DOT * UNITS < t || ink.t - OVER_DOT * UNITS > b) continue;
      t = Math.min(t, ink.t - OVER_DOT * UNITS);
      b = Math.max(b, ink.b + OVER_DOT * UNITS);
    }
    // Nor does it go over the edge of the sheet, where its own line would be cut off.
    b = Math.min(b, ((sheet.h - KEYLINE - place.cell.y - tops[facts.hands[0]]) / space) * UNITS);
    // It ends before what stands beside its notes. What begins over them already lies on it (ahead), and then it ends right behind them:
    // with a little of its colour before a sign, and with none before a note, whose stem stands in the place of its line.
    let r = edge + PAD * UNITS;
    for (const ink of inks) {
      if (ink.step === step || PASSING.includes(ink.role) || ink.r <= edge || ink.t >= b || ink.b <= t) continue;
      if (ink.l >= edge - 1) r = Math.min(r, Math.max(edge, ink.l - clear));
      else if (isLater(ink, place)) r = Math.min(r, ink.role === 'sign' ? edge + PAD_LEAST * UNITS : edge);
    }
    return { l, t, r, b, top };
  }

  // A look through the block at what is written there, in the ink that reads on it: its own notes, one by one, what is held or
  // silent in its column, and what passes. The neighbours it covers a part of are left out: those still to come lie on it (ahead).
  function lens(place, hand, step, box) {
    const { space, tops } = place.made.plan;
    const k = space / UNITS;
    const x = place.bar.x + box.l * k;
    const y = tops[facts.hands[0]] + box.t * k;
    const [left, top] = [Math.round(x), Math.round(y)]; // a drawing of its own: see sizeUp
    const [w, h] = [Math.round(x + (box.r - box.l) * k) - left, Math.round(y + (box.b - box.t) * k) - top];
    const notes = new Map();
    const rest = [];
    for (const ink of place.bar.inks[hand]) {
      if (ink.l > box.r || ink.r < box.l || ink.t > box.b || ink.b < box.t) continue;
      if (TIES.includes(ink.layer) && !place.made.ties.includes(ink.layer)) continue;
      const here = ink.step === step || (ink.step < 0 && (ink.at === null || place.ats.includes(ink.at)));
      if (!here && !PASSING.includes(ink.role)) continue;
      if (ink.step === step && ink.midi !== null && ink.role !== 'tie') {
        if (!notes.has(ink.midi)) notes.set(ink.midi, []);
        notes.get(ink.midi).push(ink);
      } else rest.push(ink);
    }
    const first = tops[facts.hands[0]];
    let inner = pathsOf(rest);
    for (const [midi, inks] of notes) inner += `<g class="sc-key" data-midi="${midi}">${pathsOf(inks)}</g>`;
    const html = `<svg width="${px(w)}" height="${px(h)}" focusable="false">` +
      `<path class="sc-staff" d="${staffPath(0, w, tops[hand] - top, space)}"/>` +
      `${group('', place.bar.x - left, first - top, space, inner)}</svg>`;
    return { left: place.cell.x + left, top: place.cell.y + top, w, h, html };
  }

  // What is still to be struck can be read at any time. A sign may begin over the head that is due, and a head beside the dot of that:
  // what of them would lie under the block or its line is written once more on top of it, just as it stands on the sheet, and with a rim
  // of the sheet round it, so that it is not taken for a part of what is due. (A stem has none: it would cut through the beam it carries.)
  function ahead(place, hand, box, { left, top, w, h }) {
    const { space, tops } = place.made.plan;
    const line = (LINE / space) * UNITS;
    const inks = place.bar.inks[hand].filter((ink) => (
      isLater(ink, place) && !PASSING.includes(ink.role)
      && ink.l < box.r + line && ink.r > box.l - line && ink.t < box.b + line && ink.b > box.t - line
    ));
    if (!inks.length) return '';
    const out = LINE + 1; // so that nothing is left of the line at the edge of the rim
    const [x, y] = [place.cell.x + place.bar.x - left + out, place.cell.y + tops[facts.hands[0]] - top + out];
    const written = (cls, some) => group(cls, x, y, space, pathsOf(some));
    const rimmed = inks.filter(({ role }) => role !== 'stem' && role !== 'flag');
    const isOutside = ({ step }) => step > rules.range.to;
    return `<svg style="left:${px(left - out)}px;top:${px(top - out)}px" width="${px(w + 2 * out)}" height="${px(h + 2 * out)}" ` +
      `focusable="false">${written('sc-rim', rimmed)}${written('', inks.filter((ink) => !isOutside(ink)))}` +
      `${written('sc-n dim', inks.filter(isOutside))}</svg>`;
  }

  // The blocks of the step that is due.
  function showDue(place) {
    const step = practice.step;
    const key = place ? `${step}|${place.made.unit}|${place.made.line.from}` : '';
    if (key !== dueKey) {
      dueKey = key;
      let above = '';
      let high = Infinity; // px from the edge of the line of music to the upper one of them, with its line
      for (const hand of ['R', 'L']) {
        const block = blocks[hand];
        const box = place && facts.hands.includes(hand) ? blockBox(place, hand, step) : null;
        block.hidden = !box;
        if (!box) continue;
        const seen = lens(place, hand, step, box);
        const { left, top, w, h, html } = seen;
        block.style.cssText = `left:${px(left)}px;top:${px(top)}px;width:${px(w)}px;height:${px(h)}px`;
        block.innerHTML = html;
        block.sound = [...block.querySelectorAll('.sc-key')];
        above += ahead(place, hand, box, seen);
        high = Math.min(high, top - LINE - place.cell.y);
      }
      coming.innerHTML = above;
      raiseHead(place, high);
    }
    if (!place) return;
    const { kind, have } = practice.verdict;
    const held = OUTLINED.includes(practice.state);
    for (const hand of facts.hands) {
      const block = blocks[hand];
      if (block.hidden) continue;
      let all = block.sound.length > 0;
      for (const el of block.sound) {
        const heard = !held && have.includes(Number(el.dataset.midi));
        el.classList.toggle('heard', heard);
        all = all && heard;
      }
      const look = `${held || all ? ' line' : ''}${all ? ' heard' : ''}${kind === 'unsure' && !all ? ' unsure' : ''}`;
      block.className = `sc-due hand-${hand}${look}`;
    }
  }

  // The line that says where play is begins higher where the block would cover its head, so that this stands on the block, or on an 8va:
  // in the band of the marks, or over that where nothing is written. Where there is no room for it the block says it alone.
  function raiseHead(place, blockTop) {
    if (raised) {
      raised.style.top = '';
      raised.classList.remove('bare');
    }
    raised = null;
    if (!place) return;
    const { rail, marks } = sheet;
    const up = rail + marks + PLACE_UNDER - Math.min(blockTop, octaveOver(place));
    if (up <= 0) return;
    raised = place.made.now;
    if (up + PLACE_OVER > rail + marks - writtenTo(place.made.plan, place.x, PLACE_HALF)) raised.classList.add('bare');
    else raised.style.top = `${px(rail + marks - up)}px`;
  }

  // px from the edge of the line of music: where that begins which is written over the place of a step for the octave it is played in.
  function octaveOver({ bar, made: { plan }, x }) {
    const [hand] = facts.hands;
    const k = plan.space / UNITS;
    const signs = bar.inks[hand].filter(({ role, l, r }) => (
      role === 'octave' && bar.x + l * k < x + PLACE_HALF && bar.x + r * k > x - PLACE_HALF
    ));
    return plan.tops[hand] + Math.min(...signs.map((ink) => ink.t)) * k;
  }

  // Wrong keys, each at its own place on the nearest staff, just before the block, and with a cross before it. Those that are
  // close to each other stand side by side, as far as there is room.
  function showStrays(place) {
    const wrong = place && practice.verdict.kind === 'wrong' ? practice.verdict.wrong : [];
    const key = wrong.length ? `${dueKey}|${wrong.join(',')}` : '';
    if (key === strayKey) return;
    strayKey = key;
    if (!key) {
      strays.replaceChildren();
      return;
    }
    const { hands, notation } = facts;
    const { space, tops } = place.made.plan;
    const measure = notation.measures[place.bar.index];
    const written = (midi, hand) => strayNote(midi, { key: chart.song.key, measure, hand, at: place.ats[0] });
    const edge = {};
    for (const hand of hands) {
      const box = blockBox(place, hand, practice.step);
      edge[hand] = box ? place.bar.x + (box.l / UNITS) * space - 2 : place.x - 0.8 * space;
    }
    const { x: cellX, y: cellY, w } = place.cell;
    const size = 1.5 * space; // of a cross
    const taken = [];
    let html = '';
    for (const midi of [...wrong].sort((one, other) => other - one)) {
      const cost = ({ hand, note }) => beyond(note.line, measure.staves[hand]);
      const places = hands.map((one) => ({ hand: one, note: written(midi, one) }));
      const { hand, note } = places.reduce((best, one) => (cost(one) < cost(best) ? one : best));
      const top = tops[hand];
      const inSight = (from, to) => cellY + top + from * space >= 1 && cellY + top + to * space <= sheet.h - 1;
      const { y, inks } = strayInks(note, measure.staves[hand], inSight);
      const ends = (key) => inks.map((ink) => (ink[key] / UNITS) * space);
      const left = Math.min(...ends('l')) - 0.25 * space - size;
      const right = Math.max(...ends('r')) + 0.3 * space;
      const t = top + Math.min(y * space - size / 2, ...ends('t'));
      const b = top + Math.max(y * space + size / 2, ...ends('b'));
      const clear = taken.reduce((r, one) => (one.t < b && one.b > t ? Math.min(r, one.l) : r), edge[hand]);
      const x = Math.max(clear - right, -cellX - left);
      taken.push({ l: x + left, t, b });
      html += `<g class="sc-stray" data-midi="${midi}">${group('', x, top, space, pathsOf(inks))}` +
        `<svg class="sc-no-key" x="${px(x + left)}" y="${px(top + y * space - size / 2)}" width="${px(size)}" height="${px(size)}" ` +
        `viewBox="0 0 24 24">${CROSS_SHAPE}</svg></g>`;
    }
    strays.innerHTML =
      `<svg style="left:${px(cellX)}px;top:${px(cellY)}px" width="${px(w)}" height="${sheet.rowH}" focusable="false">${html}</svg>`;
  }

  function fillNumber() {
    const bar = practice.step < facts.barOf.length ? facts.barOf[practice.step] : ends.last;
    const made = cells[page.at] && cells[page.at].front;
    const el = made ? made.numbers.get(bar) ?? null : null;
    if (el === numbered) return;
    if (numbered) numbered.classList.remove('on');
    if (el) el.classList.add('on');
    numbered = el;
  }

  // ---------------------------------------------------------------- the line that runs

  // The bar that is played after another one (`side` 1) or before it (-1), and where it stands: in the same line of music, or in
  // the one that is read next to it. Silent bars that the page has passed over are passed over here. `round` counts the times a loop
  // turns back on the way.
  function besideBar({ bar, unit, round }, side) {
    const [from, to] = side > 0 ? [ends.last, ends.first] : [ends.first, ends.last];
    const { length } = cells;
    let { index } = bar;
    let turned = round;
    for (;;) {
      const turns = rules.loop && index === from;
      index = turns ? to : index + side;
      if (turns) turned += side;
      for (let k = 0; k < (page.still ? length : Math.min(length, 2)); k++) {
        const i = (unit + side * k + length) % length;
        const made = cells[i].front;
        if (!made || (k && !page.still && made.when !== (side > 0 ? 'later' : 'past'))) continue;
        const found = made.bars.find((one) => one.index === index);
        if (found) return { made, unit: i, bar: found, round: turned };
      }
      const passed = facts.bars[index];
      if (!passed || passed.firstStep <= passed.lastStep) return null;
    }
  }

  // The time of a place in a bar, in units from where the full bar begins.
  const timeIn = ({ tick, start }, at) => chart.tickToTime(tick + ((at - start) * chart.song.ppq) / 24);

  // How long a loop is that is played round in time: whole bars, as the session counts them (session.js, Loops).
  function lapOf({ from, to }) {
    const { measures } = facts.notation;
    const [first, last] = [from, to].map((step) => measures.find((one) => one.number === chart.steps[step].bar));
    return timeIn(last, last.length) - timeIn(first, 0);
  }

  /**
   * Times and places all along what is in sight, in the order it is played: every column, and both sides of every bar line. In
   * between the line runs evenly. In play-along the next step is due as soon as one is struck, and the clock comes after it: so
   * the course begins with what has been played, and in a loop that comes round with its last bars, a round earlier.
   * @returns {{ points: Array<{ t: number, x: number, made: object }>, entry: number }} `entry`: where the bar of the step begins
   */
  function readCourse() {
    const { measures } = facts.notation;
    const { front } = cells[page.at];
    const index = practice.step < facts.barOf.length ? facts.barOf[practice.step] : ends.last;
    const present = { made: front, unit: page.at, bar: front.bars.find((one) => one.index === index) ?? front.bars[0], round: 0 };
    const run = [present];
    for (const side of [-1, 1]) {
      let next = besideBar(present, side);
      while (next && Math.abs(next.round) < 2) {
        run[side < 0 ? 'unshift' : 'push'](next);
        next = besideBar(next, side);
      }
    }

    const lap = rules.loop ? lapOf(rules.range) : 0;
    const points = [];
    let entry = 0;
    let edge = null; // the right side of the bar before,
    let last = null; // and its last column
    for (const one of run) {
      const { made, bar, round } = one;
      const measure = measures[bar.index];
      const left = { t: 0, x: bar.enter, made };
      const columns = bar.columns.filter(({ step, x }) => step < 0 || bar.struck.some((known) => known.step === step && known.to === x))
        .map(({ step, at, x }) => (
          { t: round * lap + (step >= 0 ? chart.steps[step].time : timeIn(measure, at)), x: Math.max(x, left.x), made }
        ));
      const [first] = columns;
      if (!first) continue;
      if (last) {
        const before = edge.x - last.x;
        left.t = last.t + (Math.max(0, first.t - last.t) * before) / Math.max(1e-6, before + first.x - left.x);
        points.push({ ...edge, t: left.t });
      } else {
        // As fast as it goes on behind it.
        const second = columns.find((point) => point.t > first.t + 1e-6);
        const speed = second ? (second.x - first.x) / (second.t - first.t) : 100;
        left.t = first.t - Math.min(0.25, (first.x - left.x) / Math.max(40, speed));
      }
      if (one === present) entry = points.length;
      points.push(left);
      last = left;
      for (const point of columns) {
        last = { ...point, t: Math.max(point.t, last.t) };
        points.push(last);
      }
      edge = { t: 0, x: bar.edge, made };
    }
    if (last) {
      // To the end of the last bar in sight, as if the next one began with a note at the usual distance.
      const { made, bar, round } = run[run.length - 1];
      const measure = measures[bar.index];
      const left = Math.max(0, round * lap + timeIn(measure, measure.length) - last.t);
      const before = edge.x - last.x;
      points.push({ ...edge, t: last.t + (left * before) / Math.max(1e-6, before + 1.6 * made.plan.space) });
    }
    return { points, entry };
  }

  // Where the line stands at a time of the song.
  function atTime(songTime) {
    course ??= readCourse();
    const { points, entry } = course;
    if (!points.length) return null;
    let time = songTime;
    if (practice.state === 'countin' || time === null) {
      // It waits before the bar of the first step, or a little before the step, and runs in from there.
      time = Math.max(time ?? -Infinity, points[entry].t, practice.step < chart.steps.length ? chart.steps[practice.step].time - 0.5 : 0);
    }
    if (time < points[0].t) return points[0]; // what sounds is not in sight any more: it waits where it will go on
    let low = 0;
    let high = points.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (points[middle].t <= time) low = middle;
      else high = middle;
    }
    const [a, b] = [points[low], points[high]];
    if (!b || b.made !== a.made) return a;
    return { made: a.made, x: a.x + ((time - a.t) / Math.max(1e-6, b.t - a.t)) * (b.x - a.x) };
  }

  // Where the stretch ends in a line, if it does.
  function closing(made) {
    const bar = made.bars.find((one) => one.index === ends.last);
    return bar ? bar.edge : Infinity;
  }

  // Under the ink of its line of music: nothing that is written is covered by it.
  function moveLine(to) {
    const made = to ? to.made : null;
    const at = to ? `translate3d(${Math.round(to.x * 16) / 16}px,0,0)` : AWAY;
    if (now.made !== made && now.made) now.made.now.style.transform = AWAY;
    if (made && (now.made !== made || now.at !== at)) made.now.style.transform = at;
    now.made = made;
    now.at = at;
  }

  function placeLine(place) {
    if (byClock && (clockTime !== null || practice.state === 'countin')) return moveLine(atTime(clockTime));
    if (place) return moveLine({ made: place.made, x: snap(place.x) });
    // Played to the end of the stretch.
    const made = cells[page.at] ? cells[page.at].front : null;
    const x = made ? closing(made) : Infinity;
    return moveLine(practice.step >= facts.barOf.length && x < Infinity ? { made, x } : null);
  }

  // ---------------------------------------------------------------- the whole

  function sizeUp() {
    const { rail, marks, rowH, gap, number, chord, pad, unit, rows, cols, cellW, gutter } = sheet;
    all.style.cssText =
      `--sc-rail:${rail}px;--sc-marks:${marks ? rail : 0}px;--sc-band:${marks || rail}px;--sc-mark:${markSize()}px;--sc-no:${number}px;` +
      `--sc-chord:${chord}px;--sc-space:${px(sheet.space)}px;--sc-top:${rail + marks}px`;
    under.replaceChildren();
    cuts.replaceChildren();
    cells = [];
    head = null;
    // Every line of music begins on a whole CSS px: browsers round the place of a drawing to one, and what stands beside it or
    // over it would be off by the rest.
    const { x = 0, y = 0 } = layout;
    const left = Math.round(x + pad) - x;
    const top = (i) => Math.round(y + gap + i * (rowH + gap)) - y;
    if (unit === 'bar') {
      const el = make(under, 'sc-unit sc-head');
      el.style.cssText = `left:${px(left)}px;top:${px(top(0))}px;width:${px(sheet.head)}px;height:${rowH}px`;
      head = { el, staff: '' };
      for (let i = 0; i < cols; i++) {
        const before = i ? gutter : 0; // it belongs to the cell on its right
        addCell(left + sheet.head + i * (cellW + gutter) - before, top(0), before + cellW);
      }
    } else for (let i = 0; i < rows; i++) addCell(left, top(i), sheet.w - 2 * pad);
  }

  // The clefs that stand by themselves, on the staff of the bar behind them (`plan`): that is nearly always the same. Their lines reach
  // a px under that bar, so that no seam is seen where a px of the screen is shared.
  function drawHead(plan) {
    if (!head) return;
    const { hands } = facts;
    const { rowH } = sheet;
    const { space } = plan ?? sheet;
    const usual = plan ? null : usualTops(facts, sheet);
    const tops = plan ? plan.tops : Object.fromEntries(hands.map((hand) => [hand, snapTop(usual[hand], space)]));
    const staff = JSON.stringify([space, tops]);
    if (head.staff === staff) return;
    head.staff = staff;
    head.el.innerHTML = `<svg class="sc-ink" width="${px(sheet.head)}" height="${rowH}" focusable="false">` +
      `<path class="sc-staff" d="${hands.map((hand) => staffPath(0, sheet.head + 1, tops[hand], space)).join('')}"/>` +
      `${headMarkup({ R: 'G', L: 'F' }, tops, space)}` +
      `${hands.length > 1 ? `<path class="sc-lines" d="${barPath('single', 0, 1, tops, space)}"/>` : ''}</svg>` +
      `${facts.notation.swing && sheet.marks ? swingMarkup(0) : ''}`;
  }

  // A place for a line, and the mark at its beginning that says that it does not go on from the one before it: a gap in the sheet,
  // through the gutter, or between two rows.
  function addCell(x, y, w) {
    const el = make(under, 'sc-unit');
    el.style.cssText = `left:${px(x)}px;top:${px(y)}px;width:${px(w)}px;height:${sheet.rowH}px`;
    const cut = make(cuts, 'sc-cut');
    cut.hidden = true;
    if (sheet.unit === 'bar') cut.style.cssText = `left:${px(x)}px;top:0;width:${sheet.gutter}px;height:${sheet.h}px`;
    else {
      const high = Math.max(4, Math.min(8, sheet.gap));
      cut.style.cssText = `left:0;top:${px(y - (sheet.gap + high) / 2)}px;width:${sheet.w}px;height:${high}px`;
    }
    cells.push({ el, x, y, w, cut, front: null, back: null });
  }

  function showCuts() {
    cells.forEach(({ cut }, i) => {
      cut.hidden = !page.cuts.includes(i);
    });
  }

  // What is to be said over the bars and between them. Returns whether that is something else than before: a Display is made anew for
  // other names of the notes as well, with other places in the strip (`x`), and none of that is seen here.
  function readLabels() {
    const list = railLabels(display);
    const lines = display.sections.flatMap(({ barFrom, barTo }) => (barTo >= barFrom && barFrom > 0 ? [barFrom - 1] : []));
    const said = JSON.stringify([list.map(({ x, ...rest }) => rest), lines]);
    if (said === labelled) return false;
    labelled = said;
    labels = facts.bars.map(() => []);
    doubles = new Set(lines);
    let bar = 0;
    for (const label of list) {
      if (label.bar >= 0) bar = label.bar;
      (labels[bar] ?? []).push(label);
    }
    return true;
  }

  function clearAll() {
    dropJob();
    for (const cell of cells) {
      for (const made of [cell.front, cell.back]) if (made) made.el.remove();
      cell.front = null;
      cell.back = null;
    }
    numbered = null;
    now.made = null;
    dueKey = '';
    strayKey = '';
    strays.replaceChildren();
    for (const block of Object.values(blocks)) block.hidden = true;
    coming.replaceChildren();
    shownStep = -1;
    shownRevision = -1;
    shownResults = null;
  }

  function onClick(event) {
    if (dead || !canSeek) return;
    const target = event.target;
    const bar = target && typeof target.closest === 'function' ? target.closest('.sc-bar') : null;
    if (!bar || !root.contains(bar) || bar.dataset.step === undefined) return;
    onAction({ type: 'seek', step: Number(bar.dataset.step) });
  }
  root.addEventListener('click', onClick);

  return {
    update(state) {
      if (dead || !state || !state.model || !state.model.practice || !state.display || !state.layout || !state.layout.score) return;
      const settings = state.model.settings || {};
      const last = practice;
      practice = state.model.practice;
      let anew = false; // everything is drawn again,
      let sized = false; // in another size,
      let laid = watch.takeRecords().length > 0 || away; // on a page of its own: what comes up again begins where play is
      away = false;
      if (state.display.chart !== chart) {
        chart = state.display.chart;
        facts = scoreFacts(chart);
        labelled = '';
        laid = true;
      }
      const density = 1 / (win.devicePixelRatio || 1);
      if (laid || density !== grain || !isSame(state.layout.score, layout)) {
        layout = state.layout.score;
        grain = density;
        fitted = sheetFor(facts, layout, grain);
        sized = true;
      }
      if (laid || state.display !== display) {
        display = state.display;
        anew = readLabels();
      }
      const range = practice.range || { from: 0, to: facts.barOf.length - 1 };
      const loop = Boolean(settings.loop);
      if (!rules || loop !== rules.loop || range.from !== rules.range.from || range.to !== rules.range.to) laid = true;
      if (laid || sized) {
        ends = endsOf({ barOf: facts.barOf, range });
        sheet = loop ? loopSheet(facts, fitted, ends) : fitted;
        const row = sheet.unit === 'row';
        const known = rules;
        rules = {
          bars: facts.bars, barOf: facts.barOf, cols: row ? sheet.cols : 1, units: row ? sheet.rows : sheet.cols, pickup: sheet.pickup,
          range: { from: range.from, to: range.to }, loop, leads: false,
        };
        // As long as there are as many rows and bars as before, only larger or smaller, the same ones stay in sight.
        laid ||= ['cols', 'units', 'pickup'].some((key) => rules[key] !== known[key]);
        clearAll();
        sizeUp();
        anew = true;
      } else if (anew) clearAll();
      rules.leads = settings.mode === 'along';

      const clock = settings.mode !== 'follow';
      const running = practice.state === 'playing' || practice.state === 'countin';
      const run = clock ? 'clock' : 'step';
      if (run !== shownRun) {
        shownRun = run;
        clockTime = null;
        root.dataset.run = run;
      }
      if (practice.state !== shownState) {
        shownState = practice.state;
        root.dataset.state = shownState;
        canSeek = SEEK_STATES.includes(shownState);
        root.toggleAttribute('data-seek', canSeek);
      }
      const ear = state.model.input.source === 'mic';
      if (ear !== shownEar) {
        shownEar = ear;
        root.toggleAttribute('data-ear', ear);
      }
      // Held, play-along goes back to the step it goes on with, and listening stays where the clock left it.
      byClock = clock && (running || settings.mode !== 'along');
      if (!byClock || (!running && wasMoved(last, practice))) clockTime = null;

      const before = page;
      page = turnPage(laid ? null : page, practice.step, rules);
      if (anew || page !== before) {
        showCuts();
        settle(anew || !page.lines.some((line) => line && before && before.lines.includes(line)));
      }

      const judged = practice.revision !== shownRevision || practice.results !== shownResults;
      cells.forEach((cell, i) => {
        const { front } = cell;
        if (!front) return;
        const when = holds(cell, page.lines[i]) ? page.when[i] : 'past'; // else it is still there from before
        if (!judged && practice.step === shownStep && front.when === when) return;
        dress(front, when);
        mark(front);
      });
      shownStep = practice.step;
      shownRevision = practice.revision;
      shownResults = practice.results;

      course = null;
      const place = placeOf(practice.step);
      showDue(place);
      showStrays(place);
      fillNumber();
      placeLine(place);
    },

    frame(time) {
      if (dead || !page || !byClock || !time) return;
      const { songTime } = time;
      if (typeof songTime !== 'number' || Number.isNaN(songTime)) return;
      clockTime = songTime;
      moveLine(atTime(songTime));
    },

    destroy() {
      if (dead) return;
      dead = true;
      if (waiting) forget(waiting);
      job = null;
      watch.disconnect();
      root.removeEventListener('click', onClick);
      root.replaceChildren();
      for (const name of ['data-run', 'data-state', 'data-seek', 'data-ear']) root.removeAttribute(name);
      cells = [];
      layout = null;
      fitted = null;
      sheet = null;
      display = null;
      chart = null;
      facts = null;
      practice = null;
      shownResults = null;
    },
  };
}
