// Tests for layoutFor (view-layout.js): its invariants over every window from 320 x 320 to 1920 x 1200 in
// steps of 10 px, for all three choices of hands, with the facts of the built-in song. The sizes it gives at
// the windows people really use are printed as diagnostics.
// Run with: node --test piano/tests/view-layout.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildChart } from '../chart.js';
import { decodeSong } from '../song.js';
import { chartFacts } from '../view-data.js';
import { CAP_HEIGHT, NAME_HEIGHT, nameWidth } from '../view-glyphs.js';
import {
  FLAG,
  MIN_CONTROL,
  MIN_KEY_WIDTH,
  MIN_SIDE,
  MIN_TEXT,
  ONE_KEYBOARD_KEY_WIDTH,
  STRIP_LANE_PAD,
  flagFloorFor,
  flagSizeFor,
  layoutFor,
  layoutProperties,
  rectIn,
} from '../view-layout.js';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const song = decodeSong(JSON.parse(readFileSync(path.join(pianoDir, 'songs', 'where-is-my-husband.json'), 'utf8')));
const HANDS = ['both', 'right', 'left'];
const FACTS = Object.fromEntries(HANDS.map((hands) => [hands, chartFacts(buildChart(song, { hands }))]));

// The windows people really use, or nearly: phones both ways, with and without the browser's bars, tablets, laptops.
const NAMED = [
  [360, 560],
  [360, 640],
  [390, 664],
  [390, 844],
  [640, 340],
  [640, 360],
  [844, 390],
  [600, 700],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
];

const GRID = [];
for (let width = 320; width <= 1920; width += 10) {
  for (let height = 320; height <= 1200; height += 10) GRID.push([width, height]);
}

const right = (rect) => rect.x + rect.w;
const bottom = (rect) => rect.y + rect.h;
const overlap = (a, b) => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);
const inside = (inner, outer) => inner.x >= outer.x && inner.y >= outer.y && right(inner) <= right(outer) && bottom(inner) <= bottom(outer);
const whole = (rect) => [rect.x, rect.y, rect.w, rect.h].every(Number.isInteger);
// The height a single flag needs: its block, the pointer under it and the badge over it.
const flagNeeds = ({ flag }) => Math.ceil(flag.single * (NAME_HEIGHT + 2 * FLAG.padY) + 2 * FLAG.border + flag.tail + FLAG.badge);

// Checks one layout against everything layoutFor promises. Returns a description of the first thing that
// is wrong, or '' when nothing is: an assertion per window would make the run take minutes.
function fault(layout, width, height, facts) {
  const view = { x: 0, y: 0, w: width, h: height };
  if (layout.width !== width || layout.height !== height) return 'was made for another size';
  const blocks = { place: layout.place, strip: layout.strip, sign: layout.sign, controls: layout.controls };
  layout.panels.forEach((panel, i) => {
    blocks[`panel ${i}`] = panel.rect;
  });
  const names = Object.keys(blocks);

  // Nothing overlaps, nothing is outside the view, and the blocks cover it: no gap, no sideways scroll.
  let area = 0;
  for (const name of names) {
    const rect = blocks[name];
    if (!whole(rect)) return `${name} is not on whole pixels`;
    if (rect.w <= 0 || rect.h <= 0) return `${name} is empty`;
    if (!inside(rect, view)) return `${name} leaves the view`;
    area += rect.w * rect.h;
  }
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      if (overlap(blocks[names[i]], blocks[names[j]])) return `${names[i]} overlaps ${names[j]}`;
    }
  }
  if (area !== width * height) return `the blocks cover ${area} px of ${width * height}`;
  if (!inside(layout.hands, view)) return 'the hands area leaves the view';
  for (const panel of layout.panels) {
    if (!inside(panel.rect, layout.hands)) return 'a panel leaves the hands area';
  }
  if (!inside(layout.menu, view) || !inside(layout.notice, view)) return 'the menu or the notice leaves the view';
  const lanesTop = layout.strip.y + layout.strip.rail;
  if (!inside(layout.place, layout.notice) || layout.notice.y + layout.notice.h > lanesTop) {
    return 'the notice covers more than the place and the rail';
  }

  // One margin for whatever begins and ends in line: the keys, a row of controls, the count-in.
  const { margin, count, controls } = layout;
  if (margin < 8 || margin > 16) return `a margin of ${margin} px`;
  for (const panel of layout.panels) {
    if (right(panel.keys) !== right(panel.rect) - margin) return 'the keys do not end on the margin';
    if (!panel.band && panel.keys.x !== panel.rect.x + margin) return 'the keys do not begin on the margin';
  }
  if (controls.direction === 'row') {
    if (right(controls.menu) !== right(controls) - margin) return 'the controls do not end on the margin';
    if (layout.signAt === 'row' && controls.back.x !== controls.x + margin) return 'the controls do not begin on the margin';
  }

  // The count-in stands where the sign does and covers nothing that is drawn above it. It is about as high as the name on a
  // flag, or higher.
  if (!whole(count) || count.x !== layout.sign.x + margin || right(count) !== right(layout.sign) - margin) {
    return 'the count-in is not between the margins';
  }
  if (bottom(count) > bottom(layout.sign) || bottom(count) < bottom(layout.sign) - 8) {
    return 'the count-in is not in the place of the sign';
  }
  if (overlap(count, layout.strip) || overlap(count, controls)) return 'the count-in covers the strip or a control';
  for (const { flags, keys, lamps, locator, band } of layout.panels) {
    if ([flags, keys, lamps, locator, band].some((part) => part && overlap(count, part))) return 'the count-in covers a part of a keyboard';
  }
  if (count.h < 0.75 * layout.flag.single * CAP_HEIGHT) return `a count-in ${count.h} px high`;

  // The place line is there at every height, and can hold its lettering.
  if (layout.place.h < layout.place.label + 2 || layout.place.row < layout.place.label + 2) return 'the place line cannot hold its label';
  if (layout.place.rows !== 1 && layout.place.rows !== 2) return 'place rows';
  if (layout.place.rows * layout.place.row > layout.place.h) return 'the rows of the place line are taller than it';

  // Nothing read while playing is under 25 px.
  const read = {
    'type.label': layout.type.label,
    'type.text': layout.type.text,
    'strip.name': layout.strip.name,
    'strip.label': layout.strip.label,
    'flag.single': layout.flag.single,
    'flag.chord': layout.flag.chord,
    'flag.hold': layout.flag.hold,
    'flag.wrong': layout.flag.wrong,
    'flag.min': layout.flag.min,
    'sign.label': layout.sign.label,
    'sign.text': layout.sign.text,
    'controls.label': layout.controls.label,
    'place.label': layout.place.label,
  };
  for (const [name, size] of Object.entries(read)) {
    if (!(size >= MIN_TEXT)) return `${name} is ${size} px`;
  }

  // Flags: at or above their floor, and their row holds them.
  const floor = flagFloorFor(width, height);
  if (layout.flag.chord * CAP_HEIGHT < floor - 1e-9) {
    return `chord flags have capitals of ${(layout.flag.chord * CAP_HEIGHT).toFixed(1)} px, floor ${floor}`;
  }
  if (floor >= 40 && layout.flag.single * CAP_HEIGHT < 44) {
    return `single flags have capitals of ${(layout.flag.single * CAP_HEIGHT).toFixed(1)} px`;
  }
  if (layout.flag.single < layout.flag.chord) return 'a single flag is smaller than a chord flag';
  if (layout.flag.wrong > layout.flag.single || layout.flag.hold > layout.flag.single) return 'a wrong or hold name is larger than a flag';
  const practised = layout.panels.filter((panel) => !panel.context);
  if (practised.length === 0) return 'no panel is practised';
  for (const panel of practised) {
    if (flagNeeds(layout) > panel.flags.h) return 'the flags row cannot hold a single flag';
    if (panel.flags.h !== layout.flag.row) return 'flag.row is not the height of the flags row';
  }
  // The widest chord of one hand (four keys, three of them flats) fits its row at the chord size.
  const chordWidth = (count, em) => em * layout.flag.chord + count * 2 * FLAG.border + (count - 1) * FLAG.gap;
  const widest =
    layout.arrangement === 'stack' || facts.alone
      ? chordWidth(4, 0.698 + 0.698 + 0.331 + 0.727 + 8 * FLAG.padX)
      : chordWidth(7, 2 * (0.698 + 0.698 + 0.331) + 0.727 + 14 * FLAG.padX);
  if (layout.flag.chord > MIN_TEXT && widest > practised[0].flags.w + 1e-6) {
    return `the widest chord is ${widest.toFixed(0)} px in a row of ${practised[0].flags.w}`;
  }

  // Panels: the hands share the height evenly; inside a panel nothing overlaps.
  if (layout.arrangement === 'stack') {
    if (layout.panels.length !== 2 || layout.panels[0].hand !== 'R' || layout.panels[1].hand !== 'L') {
      return 'a stack is the right hand above the left';
    }
    if (facts.hands === 'both' && Math.abs(layout.panels[0].rect.h - layout.panels[1].rect.h) > 2) {
      return 'the two hands do not share the height evenly';
    }
    if (layout.panels.filter((panel) => panel.context).length !== (facts.hands === 'both' ? 0 : 1)) return 'the wrong panels are context';
    const context = layout.panels.find((panel) => panel.context);
    if (context && context.hand !== (facts.hands === 'right' ? 'L' : 'R')) return 'the practised hand is shown as context';
  } else if (layout.panels.length !== 1 || layout.panels[0].hand !== 'B' || layout.panels[0].context) {
    return 'one keyboard is one panel for both hands';
  }
  for (const panel of layout.panels) {
    const parts = [panel.flags, panel.keys, panel.lamps];
    if (panel.locator) parts.push(panel.locator);
    if (panel.band) parts.push(panel.band);
    for (const part of parts) {
      if (!whole(part) || !inside(part, panel.rect)) return 'part of a panel leaves it';
    }
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        if (parts[i].w > 0 && parts[i].h > 0 && parts[j].w > 0 && parts[j].h > 0 && overlap(parts[i], parts[j])) {
          return 'parts of a panel overlap';
        }
      }
    }
    if (bottom(panel.flags) !== panel.keys.y || bottom(panel.keys) !== panel.lamps.y) {
      return 'flags, keys and lamps do not follow one another';
    }
    if (panel.locator && panel.locator.h < 12) return 'a locator too thin to draw';
    // White keys 14 px or wider; and the keys fill the picture.
    if (panel.keyW < MIN_KEY_WIDTH - 1e-9) return `white keys of ${panel.keyW.toFixed(2)} px`;
    if (Math.abs(panel.keyW * panel.white - panel.keys.w) > 1e-6) return 'the keys do not fill the picture';
    if (panel.white < 1 || panel.white > 52 || !Number.isInteger(panel.white)) return 'white keys';
    if (panel.keys.h < 30 || panel.lamps.h < 6) return 'keys or lamps too low';
  }
  // Controls: 64 px or more each way, inside their block, apart from one another.
  const { back, main, menu } = layout.controls;
  for (const [name, button] of Object.entries({ back, main, menu })) {
    if (!whole(button) || !inside(button, layout.controls)) return `${name} leaves the controls`;
    if (button.w < MIN_CONTROL || button.h < MIN_CONTROL) return `${name} is ${button.w} x ${button.h}`;
  }
  if (overlap(back, main) || overlap(back, menu) || overlap(main, menu)) return 'two controls overlap';
  // Back keeps clear of the main button: a thumb that misses "I played it" must not go back a bar.
  const row = layout.controls.direction === 'row';
  const apart = row ? main.x - right(back) : main.y - bottom(back);
  if (apart < 16) return `Back is ${apart} px from the main button`;
  if ((row ? menu.x - right(main) : main.y - bottom(menu)) < 8) return 'Menu touches the main button';

  // The strip: rail and lanes fill it; names fit their rows; the second step ahead always fits whole.
  const strip = layout.strip;
  if (strip.rail + strip.laneR.h + strip.laneL.h + 4 !== strip.h) return 'rail and lanes do not fill the strip';
  if (strip.laneR.y !== strip.rail || strip.laneL.y !== strip.rail + strip.laneR.h) return 'the lanes are not where they say';
  if (strip.rail < strip.label + 4) return 'the rail cannot hold its label';
  for (const lane of [strip.laneR, strip.laneL]) {
    if (lane.h < 12) return 'a lane too thin for its marks';
    if (Math.ceil(lane.rows * strip.row) + STRIP_LANE_PAD > lane.h) return 'a lane cannot hold its rows';
  }
  if (strip.row < 0.8 * strip.name - 1e-6 || strip.row > 1.25 * strip.name + 0.01) return 'names are stacked too close or too far apart';
  const first = facts.hands === 'left' ? strip.laneL : strip.laneR;
  if (first.rows < 1) return 'the practised hand has no names in the strip';
  if (floor >= 40 && first.rows < 2) return 'the first lane stacks fewer than two names on a phone';
  // The right hand has its third row before the left has its second, and never more than two rows more.
  const [upper, lower] = [strip.laneR.rows, strip.laneL.rows];
  if (facts.hands === 'both' && lower < facts.chordLeft && lower < 6 && upper > Math.max(1, lower) + 2) return `${upper}+${lower} rows`;
  if (strip.laneR.context !== (facts.hands === 'left') || strip.laneL.context !== (facts.hands === 'right')) {
    return 'the wrong lane is context';
  }
  if (strip.gapCap < 2 || strip.gapCap > 8) return 'gapCap';
  if (2 * strip.gapCap * strip.slot + Math.ceil(1.734 * strip.name) > strip.ahead) {
    return 'two steps a full gap apart do not fit ahead of the now-line';
  }
  if (floor >= 40 && strip.gapCap < 4) return `a beat is shortened on a phone (gapCap ${strip.gapCap})`;
  if (strip.nowX > 0.25 * strip.w) return 'the now-line is not near the left';
  if (strip.nowX - strip.tag < strip.slot) return 'no room for one mark of the past';
  if (strip.slot < 0.9 * strip.name) return 'a sixteenth is narrower than a name';

  // The sign can hold its lines.
  if (layout.sign.lines === 2 ? layout.sign.h < layout.sign.label + layout.sign.text + 6 : layout.sign.h < layout.sign.label + 4) {
    return 'the sign cannot hold its lines';
  }

  // No dead band taller than a tenth of the height: by the layout's own count, and by what can be seen
  // from outside (a flags row far taller than its flag, a lane far taller than its names).
  const tenth = height / 10;
  if (layout.slack.dead > tenth) return `a dead band of ${layout.slack.dead} px`;
  for (const panel of practised) {
    if (panel.flags.h - flagNeeds(layout) > tenth) return 'a flags row far taller than its flag';
  }
  for (const panel of layout.panels) {
    if (panel.keys.h - 7 * panel.keyW > tenth) return `keys of ${panel.keyW.toFixed(1)} x ${panel.keys.h} px: far longer than a piano's`;
  }
  const laneRoom = (lane) => lane.h - (lane.rows * strip.row + STRIP_LANE_PAD);
  if ((laneRoom(strip.laneR) + laneRoom(strip.laneL)) / 2 > tenth) return 'lanes far taller than their names';
  if (layout.sign.h > 2 * (layout.sign.label + layout.sign.text) + 40) return 'a sign far taller than its lines';

  // Pages: one line of footer, buttons of 64 px or more.
  if (layout.page.button < MIN_CONTROL || layout.page.footer < layout.page.button + 12 || layout.page.footer > layout.page.button + 26) {
    return 'page footer';
  }
  if (layout.page.low !== height < 520) return 'page.low';
  return '';
}

test('every window from 320 x 320 to 1920 x 1200 keeps every promise, for each choice of hands', (t) => {
  let checked = 0;
  for (const hands of HANDS) {
    const facts = FACTS[hands];
    const faults = [];
    const seen = { stack: 0, one: 0, side: 0, beside: 0, tworows: 0 };
    for (const [width, height] of GRID) {
      const layout = layoutFor(width, height, facts);
      const wrong = fault(layout, width, height, facts);
      if (wrong) faults.push(`${width}x${height}: ${wrong}`);
      seen[layout.arrangement] += 1;
      if (layout.controlsAt === 'side') seen.side += 1;
      if (layout.signAt === 'beside') seen.beside += 1;
      if (layout.place.rows === 2) seen.tworows += 1;
      checked += 1;
    }
    assert.deepEqual(faults.slice(0, 12), [], `${hands}: ${faults.length} windows break a promise`);
    t.diagnostic(
      `${hands}: ${GRID.length} windows; two keyboards in ${seen.stack}, one in ${seen.one}; controls at the side in ${seen.side}; ` +
        `sign beside the controls in ${seen.beside}; place line on two rows in ${seen.tworows}`,
    );
  }
  t.diagnostic(`${checked} layouts checked`);
});

test('the promises hold with screen keys and with the facts of other music', () => {
  const others = [
    { hands: 'both', screenKeys: true, ...FACTS.both },
    {},
    { hands: 'both', whiteRight: 8, whiteLeft: 8, whiteBoth: 15, chordRight: 1, chordLeft: 1 },
    { hands: 'both', whiteRight: 30, whiteLeft: 30, whiteBoth: 52, chordRight: 6, chordLeft: 6 },
    { hands: 'left', whiteRight: 30, whiteLeft: 12, whiteBoth: 45, chordRight: 5, chordLeft: 2, screenKeys: true },
    { hands: 'right', alone: true, whiteRight: 10, whiteLeft: 1, whiteBoth: 10, chordRight: 1, chordLeft: 1 },
    { hands: 'left', alone: true, whiteRight: 1, whiteLeft: 30, whiteBoth: 30, chordRight: 1, chordLeft: 5, screenKeys: true },
  ];
  for (const given of others) {
    const faults = [];
    for (const [width, height] of GRID) {
      if (width % 30 !== 20 || height % 30 !== 20 || (given.alone && height > 1000)) continue;
      const layout = layoutFor(width, height, given);
      const wrong = fault(layout, width, height, layout.facts);
      if (wrong) faults.push(`${width}x${height}: ${wrong}`);
    }
    assert.deepEqual(faults.slice(0, 12), [], `${JSON.stringify(given)}: ${faults.length} windows break a promise`);
  }
  const plain = layoutFor(390, 844, FACTS.both);
  const played = layoutFor(390, 844, { ...FACTS.both, screenKeys: true });
  assert.ok(played.panels[0].keys.h > plain.panels[0].keys.h, 'keys that are played on are taller');
});

test('the sizes at the windows people use', (t) => {
  for (const [width, height] of NAMED) {
    const layout = layoutFor(width, height, FACTS.both);
    const keys = layout.panels.map((panel) => `${panel.hand} ${panel.white} keys of ${panel.keyW.toFixed(1)} px`).join(', ');
    const lanes = `${layout.strip.laneR.rows}+${layout.strip.laneL.rows} names`;
    t.diagnostic(
      `${width}x${height}: flag capitals ${(layout.flag.single * CAP_HEIGHT).toFixed(1)} px single, `
        + `${(layout.flag.chord * CAP_HEIGHT).toFixed(1)} px chord; ${layout.arrangement === 'stack' ? 'two keyboards' : 'one keyboard'}: `
        + `${keys}; controls ${layout.controlsAt === 'side' ? 'at the side' : 'below'}; place ${layout.place.h} px (${layout.place.rows} `
        + `row${layout.place.rows > 1 ? 's' : ''}), strip ${layout.strip.h} px (${lanes} of ${layout.strip.name} px), flags row `
        + `${layout.flag.row} px, keys ${layout.panels.map((panel) => panel.keys.h).join('/')} px, sign ${layout.sign.h} px, main button `
        + `${layout.controls.main.w}x${layout.controls.main.h}`,
    );
    assert.ok(layout.flag.chord * CAP_HEIGHT >= 40);
    assert.ok(layout.flag.single * CAP_HEIGHT >= 44);
    for (const panel of layout.panels) assert.ok(panel.keyW >= 14);
  }
  const small = layoutFor(360, 560, FACTS.both);
  assert.equal(small.arrangement, 'stack');
  assert.equal(small.controlsAt, 'row');
  const side = layoutFor(640, 340, FACTS.both);
  assert.equal(side.arrangement, 'one', 'a phone on its side has no room for two keyboards with their flags');
  assert.equal(side.controlsAt, 'side');
  assert.equal(layoutFor(568, 320, FACTS.both).panels[0].white, 31, 'the controls beside them cost the smallest phone no key');
  assert.equal(layoutFor(600, 700, FACTS.both).arrangement, 'stack', 'two keyboards until one gives 20 px keys');
  assert.equal(layoutFor(768, 1024, FACTS.both).arrangement, 'stack');
  // Tablets held upright, in a browser: a keyboard for each hand, and not one with keys drawn out to fill the height.
  const upright = [[820, 1106], [834, 1040], [834, 1112], [834, 1194], [900, 1100], [1024, 1259], [1024, 1292], [1032, 1302], [1024, 1366]];
  for (const [width, height] of upright) {
    const layout = layoutFor(width, height, FACTS.both);
    assert.equal(layout.arrangement, 'stack', `${width}x${height}: ${layout.panels[0].keyW.toFixed(1)} x ${layout.panels[0].keys.h} px`);
    assert.equal(fault(layout, width, height, FACTS.both), '', `${width}x${height}`);
  }
  assert.equal(layoutFor(1024, 768, FACTS.both).arrangement, 'one');
  assert.ok(layoutFor(1024, 768, FACTS.both).panels[0].keyW >= 20);
});

test('names in the strip are read at arm\'s length from a tablet up, and the flags do not pay for it', () => {
  // The least height of a flag's capitals, for both hands, at the windows that matter most.
  const flags = [
    [360, 640, 46], [390, 664, 48], [390, 844, 64], [844, 390, 44], [768, 1024, 86], [820, 1180, 100], [1024, 768, 94], [1440, 900, 105],
  ];
  for (const [width, height, least] of flags) {
    const layout = layoutFor(width, height, FACTS.both);
    const capitals = layout.flag.chord * CAP_HEIGHT;
    assert.ok(capitals >= least, `${width}x${height}: flags with capitals of ${capitals.toFixed(1)} px, ${least} wanted`);
  }
  for (const [width, height] of [[768, 1024], [820, 1180], [1024, 768], [1180, 820], [1280, 800], [1440, 900], [1920, 1080]]) {
    const { strip } = layoutFor(width, height, FACTS.both);
    assert.ok(strip.name * CAP_HEIGHT >= 24, `${width}x${height}: names with capitals of ${(strip.name * CAP_HEIGHT).toFixed(1)} px`);
    assert.ok(strip.ahead >= 16 * strip.slot, `${width}x${height}: a bar of sixteenths does not fit ahead of the now-line`);
  }
});

test('flagSizeFor gives one size for a row of flags, smaller only when a chord is wider than the layout allowed for', () => {
  const layout = layoutFor(360, 640, FACTS.both);
  const panel = layout.panels[0];
  assert.equal(flagSizeFor(layout, panel, ['Bb']), layout.flag.single);
  assert.equal(flagSizeFor(layout, panel, ['Bb', 'Db', 'F']), layout.flag.chord);
  assert.equal(flagSizeFor(layout, panel, ['Bb', 'Db', 'F', 'Ab']), layout.flag.chord);
  const six = flagSizeFor(layout, panel, ['Bb', 'Db', 'Eb', 'Gb', 'Ab', 'Bb']);
  assert.ok(six < layout.flag.chord && six >= layout.flag.min);
  // At that size the six flags fit the row side by side.
  const names = ['Bb', 'Db', 'Eb', 'Gb', 'Ab', 'Bb'];
  const width = names.reduce((all, name) => all + nameWidth(name) + 2 * FLAG.padX, 0) * six + 6 * 2 * FLAG.border + 5 * FLAG.gap;
  assert.ok(width <= panel.flags.w + 0.5 && width > panel.flags.w - 12, `${width} in ${panel.flags.w}`);
  assert.equal(flagSizeFor(layout, panel, Array(12).fill('Ab')), layout.flag.min);
});

test('flags grow with the screen', (t) => {
  const cap = (width, height) => layoutFor(width, height, FACTS.both).flag.single * CAP_HEIGHT;
  assert.ok(cap(390, 844) > cap(360, 560));
  assert.ok(cap(768, 1024) > cap(390, 844));
  assert.ok(cap(1440, 900) > cap(844, 390));
  // A taller window never has smaller flags by more than a couple of px (a row may be added on the way).
  // Nor does it get one keyboard with narrow keys where a lower one has a keyboard for each hand.
  let worst = 0;
  let where = '';
  for (let width = 320; width <= 1920; width += 10) {
    for (let height = 320; height < 1200; height += 10) {
      const a = layoutFor(width, height, FACTS.both);
      const b = layoutFor(width, height + 10, FACTS.both);
      const parted = a.arrangement === 'stack' && b.arrangement === 'one' && b.panels[0].keyW < ONE_KEYBOARD_KEY_WIDTH;
      assert.ok(!parted, `${width}x${height + 10} has one keyboard, and ${height} px were enough for two`);
      if (a.arrangement !== b.arrangement || a.controlsAt !== b.controlsAt) continue;
      const drop = (a.flag.single - b.flag.single) * CAP_HEIGHT;
      if (drop > worst) {
        worst = drop;
        where = `${width}x${height}`;
      }
    }
  }
  t.diagnostic(`the most a flag's capitals shrink when a window gets 10 px taller: ${worst.toFixed(1)} px (at ${where})`);
  assert.ok(worst <= 6, `flags shrink by ${worst.toFixed(1)} px at ${where}`);
});

test('layoutFor is total: any numbers give a layout', () => {
  for (const [width, height] of [
    [0, 0],
    [NaN, undefined],
    [-5, 100],
    [319.6, 320.4],
    [100000, 50],
    ['390', '844'],
  ]) {
    const layout = layoutFor(width, height);
    assert.ok(layout.width >= MIN_SIDE && layout.height >= MIN_SIDE);
    assert.equal(fault(layout, layout.width, layout.height, layout.facts), '', `${width} x ${height}`);
  }
  assert.deepEqual(layoutFor(390, 844), layoutFor(390.2, 843.8), 'sizes are rounded to whole px');
  assert.deepEqual(layoutFor(390, 844, { hands: 'nonsense', whiteBoth: -3 }).facts, layoutFor(390, 844).facts);
});

test('the custom properties are the sizes the style sheets read, in px, and no more', () => {
  const layout = layoutFor(390, 844, FACTS.both);
  const properties = layoutProperties(layout);
  const sheets = readdirSync(pianoDir).filter((name) => name.endsWith('.css'));
  const css = sheets.map((name) => readFileSync(path.join(pianoDir, name), 'utf8')).join('\n');
  for (const [name, value] of Object.entries(properties)) {
    assert.match(name, /^--[a-z-]+$/);
    assert.match(value, /^\d+(\.\d+)?px$/);
    assert.ok(css.includes(`var(${name})`) || css.includes(`var(${name},`), `${name} is read by a style sheet`);
    // A name that a style sheet gives a value too would mean two things, one of them inside the view.
    assert.doesNotMatch(css, new RegExp(`[\\s{;]${name}\\s*:`), `${name} is set by the view alone`);
  }
  assert.equal(properties['--strip-name'], `${layout.strip.name}px`);
  assert.equal(properties['--flag-tail'], `${layout.flag.tail}px`);
  assert.equal(properties['--page-button'], `${layout.page.button}px`);
});

test('rectIn measures a rectangle from the corner of the part it lies in', () => {
  const layout = layoutFor(390, 844, FACTS.both);
  const [panel] = layout.panels;
  const inside = rectIn(panel.keys, layout.hands);
  assert.deepEqual(inside, { x: panel.keys.x - layout.hands.x, y: panel.keys.y - layout.hands.y, w: panel.keys.w, h: panel.keys.h });
  assert.ok(inside.x >= 0 && inside.y >= 0 && inside.x + inside.w <= layout.hands.w && inside.y + inside.h <= layout.hands.h);
  for (const name of ['back', 'main', 'menu']) {
    const button = rectIn(layout.controls[name], layout.controls);
    assert.ok(button.x >= 0 && button.y >= 0 && button.x + button.w <= layout.controls.w && button.y + button.h <= layout.controls.h, name);
  }
  assert.deepEqual(rectIn(layout.strip, layout.strip), { x: 0, y: 0, w: layout.strip.w, h: layout.strip.h });
});
