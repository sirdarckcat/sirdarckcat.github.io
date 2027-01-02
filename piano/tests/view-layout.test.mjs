// Tests for layoutFor (view-layout.js): its invariants over every window from 320 x 320 to 1920 x 1200 in
// steps of 10 px, for all three choices of hands, with the facts of a whole song, in letters and in Do Re Mi,
// with and without the Pause button, on a coarser grid for the part as sheet music, and for both with the words of the
// song under them. The sizes it gives at the windows people really use are printed as diagnostics.
// Run with: node --test piano/tests/view-layout.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildChart } from '../chart.js';
import { scoreFacts, scoreFor } from '../score-layout.js';
import { noteName } from '../theory.js';
import { boardFor } from '../view-board.js';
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
  flagPadFor,
  flagSizeFor,
  layoutFor,
  layoutProperties,
  rectIn,
} from '../view-layout.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const song = songFrom(readFileSync(SONG_FILE));
const HANDS = ['both', 'right', 'left'];
const CHARTS = Object.fromEntries(HANDS.map((hands) => [hands, buildChart(song, { hands })]));
const FACTS = Object.fromEntries(HANDS.map((hands) => [hands, chartFacts(CHARTS[hands])]));
// The facts of the music by which the sizes were judged that people have learnt to play from: a white key more to a keyboard than The
// Entertainer needs, and no more than three keys at a time for the left hand.
const JUDGED_BY = { whiteRight: 18, whiteLeft: 23, whiteBoth: 38, chordRight: 4, chordLeft: 3, alone: false };

// Every chord of a chart once, as the names on its flags: `hand` those of one hand, `both` those of a whole step.
function chordsOf(chart, names) {
  const seen = { hand: new Map(), both: new Map() };
  const add = (where, notes) => {
    const chord = notes.map((note) => noteName(note.midi, { key: chart.song.key, names, octave: false }));
    if (chord.length > 1) seen[where].set(chord.join(), chord);
  };
  for (const { notes } of chart.steps) {
    add('both', notes);
    for (const hand of ['R', 'L']) add('hand', notes.filter((note) => note.hand === hand));
  }
  return { hand: [...seen.hand.values()], both: [...seen.both.values()] };
}
// The chords the flags are sized for in syllables: four keys of one hand, and six of both.
const SOLFEGE_CHORDS = { hand: ['Sib', 'Reb', 'Fa', 'Lab'], both: ['Mib', 'Solb', 'Do', 'Mib', 'Solb', 'Sib'] };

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
  if (layout.lyrics) blocks.lyrics = layout.lyrics;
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
  // Four keys of one hand, three of them flats, fit their row at the chord size, and seven of both hands; in syllables the same four
  // do, and six. (What is wider is set smaller: a test of its own says how small.)
  const chordWidth = (count, em) => em * layout.flag.chord + count * 2 * FLAG.border + (count - 1) * FLAG.gap;
  const oneHand = layout.arrangement === 'stack' || facts.alone;
  let widest;
  if (facts.names === 'solfege') {
    const chord = SOLFEGE_CHORDS[oneHand ? 'hand' : 'both'];
    widest = chordWidth(chord.length, chord.reduce((all, name) => all + nameWidth(name) + 2 * FLAG.padX, 0));
  } else {
    widest = oneHand
      ? chordWidth(4, 0.698 + 0.698 + 0.331 + 0.727 + 8 * FLAG.padX)
      : chordWidth(7, 2 * (0.698 + 0.698 + 0.331) + 0.727 + 14 * FLAG.padX);
  }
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
  const { back, main, menu, pause, whole: big } = layout.controls;
  if (Boolean(pause) !== Boolean(facts.pause)) return pause ? 'a Pause button nobody asked for' : 'no Pause button';
  const buttons = pause ? { back, pause, main, menu } : { back, main, menu };
  for (const [name, button] of Object.entries({ ...buttons, whole: big })) {
    if (!whole(button) || !inside(button, layout.controls)) return `${name} leaves the controls`;
    if (button.w < MIN_CONTROL || button.h < MIN_CONTROL) return `${name} is ${button.w} x ${button.h}`;
  }
  const drawn = Object.values(buttons);
  if (drawn.some((one, i) => drawn.slice(i + 1).some((other) => overlap(one, other)))) return 'two controls overlap';
  if (overlap(big, back) || overlap(big, menu)) return 'the big button overlaps a control';
  // Back keeps clear of the main button: a thumb that misses "I played it" must not go back a bar.
  const row = layout.controls.direction === 'row';
  const between = (one, other) => (row ? other.x - right(one) : other.y - bottom(one));
  if (between(back, main) < 16) return `Back is ${between(back, main)} px from the main button`;
  if ((row ? between(main, menu) : between(menu, main)) < 8) return 'Menu touches the main button';
  if (pause) {
    // Where the buttons carry words, there is room for the longest of the small ones: else none of them would show its own.
    if (layout.controls.captions && pause.w < 149) return `${pause.w} px for the word "Pause"`;
    // Pause lies before "I played it", as clear of it as of the button before; what is struck most is the largest.
    const before = between(row ? back : menu, pause);
    if (before < 12) return `Pause is ${before} px from the button before it`;
    if (between(pause, main) < 12) return `Pause is ${between(pause, main)} px from the main button`;
    // (By far, but for the smallest windows, where the others already have no more than they must.)
    const by = width < 360 || (!row && height < 340) ? 1.01 : 1.4;
    if (drawn.some((one) => one !== main && by * one.w * one.h > main.w * main.h)) return '"I played it" is not by far the largest';
    // Without it the big button has the room of both, so that who has paused goes on with a tap on the same place.
    const joined = row
      ? { x: pause.x, y: pause.y, w: right(main) - pause.x, h: main.h }
      : { x: pause.x, y: pause.y, w: main.w, h: bottom(main) - pause.y };
    if (['x', 'y', 'w', 'h'].some((side) => joined[side] !== big[side])) return 'the big button is not Pause and the main button';
  } else if (['x', 'y', 'w', 'h'].some((side) => main[side] !== big[side])) {
    return 'without Pause the big button is not the main button';
  }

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

test('they are kept in Do Re Mi and with the Pause button, on the same keyboards', () => {
  for (const hands of HANDS) {
    const facts = { ...FACTS[hands], names: 'solfege', pause: true };
    const faults = [];
    for (const [width, height] of GRID) {
      const layout = layoutFor(width, height, facts);
      const wrong = fault(layout, width, height, facts);
      if (wrong) faults.push(`${width}x${height}: ${wrong}`);
      // Longer names cost no key, no row of the strip and no size but that of a wide chord.
      const letters = layoutFor(width, height, { ...FACTS[hands], pause: true });
      const same = (part) => JSON.stringify(layout[part]) === JSON.stringify(letters[part]);
      if (!['panels', 'strip', 'controls', 'sign', 'type'].every(same)) faults.push(`${width}x${height}: laid out otherwise`);
      if (layout.flag.single !== letters.flag.single) faults.push(`${width}x${height}: a single flag of another size`);
    }
    assert.deepEqual(faults.slice(0, 12), [], `${hands}: ${faults.length} windows break a promise`);
  }
});

test('Pause takes its room from the controls and the sign beside them, and from nothing else', () => {
  for (const hands of HANDS) {
    for (const names of ['letters', 'solfege']) {
      const faults = [];
      for (const [width, height] of GRID) {
        if (width % 30 !== 20 || height % 30 !== 20) continue;
        const facts = { ...FACTS[hands], names };
        const { controls, sign, count, facts: known, ...rest } = layoutFor(width, height, facts);
        const withPause = layoutFor(width, height, { ...facts, pause: true });
        const wrong = fault(withPause, width, height, withPause.facts);
        if (wrong) faults.push(`${width}x${height}: ${wrong}`);
        for (const [part, value] of Object.entries(rest)) {
          if (JSON.stringify(value) !== JSON.stringify(withPause[part])) faults.push(`${width}x${height}: ${part} is another`);
        }
        const [y, h] = [controls.y, controls.h];
        if (withPause.controls.y !== y || withPause.controls.h !== h || withPause.controls.back.y !== controls.back.y) {
          faults.push(`${width}x${height}: the controls lie elsewhere`);
        }
        // Beside the controls the sign gives up some of its width; elsewhere it stays as it is.
        const least = rest.signAt === 'beside' ? Math.min(sign.w, 340) : sign.w;
        if (withPause.sign.w < least || withPause.sign.y !== sign.y || withPause.sign.h !== sign.h) {
          faults.push(`${width}x${height}: a sign ${withPause.sign.w} px wide, ${sign.w} without Pause`);
        }
      }
      assert.deepEqual(faults.slice(0, 12), [], `${hands}, ${names}: ${faults.length}`);
    }
  }
  // "I played it" on a phone held upright: 102 px hold "I played" at 25 px in the widest lettering there is.
  for (const [width, height] of [[360, 560], [360, 640], [375, 667], [390, 664], [390, 844], [412, 915]]) {
    const { controls } = layoutFor(width, height, { ...FACTS.both, pause: true });
    assert.ok(controls.main.w >= 114, `${width}x${height}: ${controls.main.w} px`);
    assert.ok(controls.whole.w >= 192, `${width}x${height}: ${controls.whole.w} px for "Continue"`);
  }
  // On a tablet or a laptop the sign stands beside the buttons. It keeps the width in which it can say which keys of a chord it
  // heard ('Not sure', then D♭ F B♭); the buttons give way for it, down to what their marks and words take: a frame of 12 px, a
  // mark of 28 and 10 px after it, then "I played it", 4.89 times the size of the label (in a tall window a mark of 22 and 8 px,
  // and a label of 38 px), or "Pause", 87 px at the least.
  for (const [width, height, room] of [
    [1024, 768, 512], [1024, 1366, 490], [1112, 834, 575], [1180, 820, 585], [1200, 608, 455], [1280, 585, 505], [1280, 720, 525],
    [1366, 600, 530], [1366, 1024, 585], [1440, 625, 590], [1440, 900, 595], [1920, 1080, 1000],
  ]) {
    for (const names of ['letters', 'solfege']) {
      const { sign, controls } = layoutFor(width, height, { ...FACTS.both, names, pause: true });
      const { back, pause, main, menu, captions, label } = controls;
      const said = `${width}x${height}: a sign of ${sign.w} px, buttons of ${back.w} and ${main.w}`;
      assert.ok(sign.w >= room, said);
      assert.ok(main.w >= Math.min(24 + 28 + 10 + 4.89 * label, 24 + 22 + 8 + 4.89 * 38), `${said} for "I played it" at ${label} px`);
      for (const { w } of [back, pause, menu]) assert.ok(w === back.w && w >= (captions ? 24 + 28 + 10 + 87 : 68), said);
    }
  }
});

test('in letters and without the Pause button every number is what the players know', () => {
  // The layout people have learnt to play from. A digest of every Layout on the grid, as it was before the names could be
  // others, before there was a Pause button and before there were sheet music and words: whoever changes a size on purpose
  // looks at the screens, and writes it anew.
  const sorted = (value) => {
    if (Array.isArray(value)) return value.map(sorted);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  };
  const known = ({ facts: { names, pause, score, ...facts }, controls: { pause: none, whole: big, ...controls }, ...layout }) => {
    const { score: sheet, lyrics, ...rest } = layout;
    assert.deepEqual([names, pause, none, big, score, sheet, lyrics], ['letters', false, null, controls.main, 'names', null, null]);
    return JSON.stringify(sorted({ ...rest, facts, controls }));
  };
  const digests = { both: '52050c591f59ad8f', right: '3651aef1a8a61253', left: '2fd2c2b46c52c39d' };
  for (const hands of HANDS) {
    const hash = createHash('sha256');
    for (const [width, height] of GRID) {
      if (height % 20 === 0) hash.update(known(layoutFor(width, height, { ...JUDGED_BY, hands })));
    }
    assert.equal(hash.digest('hex').slice(0, 16), digests[hands], hands);
  }
  // The same in plain numbers for a few windows: single and chord flags, names of the strip and its sixteenth, white keys
  // of the first keyboard, the big button.
  const sizes = {
    '360x640': [64.4, 64.4, 25, 26, 20, '188x64'],
    '390x844': [93, 90.2, 25, 26, 20, '196x74'],
    '844x390': [61.3, 61.3, 30, 31, 40, '127x200'],
    '768x1024': [120.7, 120.7, 34, 35, 20, '526x81'],
    '1440x900': [150.3, 150.3, 44, 44, 40, '340x84'],
  };
  for (const [window, wanted] of Object.entries(sizes)) {
    const { flag, strip, panels, controls: { main } } = layoutFor(...window.split('x').map(Number), { ...JUDGED_BY, hands: 'both' });
    assert.deepEqual([flag.single, flag.chord, strip.name, strip.slot, panels[0].white, `${main.w}x${main.h}`], wanted, window);
  }
});

test('in Do Re Mi no chord of the song falls under the floor, in whatever key it is played', () => {
  // The widest of every transposition, of one hand and of both: 24 half tones, with sharps and with flats.
  const wide = { hand: new Map(), both: new Map() };
  for (let transpose = -12; transpose <= 12; transpose++) {
    const all = chordsOf(buildChart(song, { transpose }), 'solfege');
    for (const where of ['hand', 'both']) for (const chord of all[where]) wide[where].set(chord.join(), chord);
  }
  const em = (chord) => chord.reduce((all, name) => all + nameWidth(name), 0);
  const px = (chord) => chord.length * 2 * FLAG.border + (chord.length - 1) * FLAG.gap;
  let tight = 0;
  let narrow = false;
  for (const where of ['hand', 'both']) {
    const chords = [...wide[where].values()].sort((a, b) => em(b) + px(b) / 60 - em(a) - px(a) / 60).slice(0, 40);
    assert.ok(em(chords[0]) > (where === 'hand' ? 4 : 5), `${where}: ${chords[0]}`);
    for (const [width, height] of GRID) {
      if (width % 30 !== 0 || height % 40 !== 0 || flagFloorFor(width, height) < 40) continue;
      const layout = layoutFor(width, height, { ...FACTS.both, names: 'solfege' });
      if ((layout.arrangement === 'one') !== (where === 'both')) continue;
      const [panel] = layout.panels;
      for (const chord of chords) {
        const size = flagSizeFor(layout, panel, chord);
        const pad = flagPadFor(layout, panel, chord);
        const wrong = `${width}x${height}, ${chord}: size ${size}, ${pad.toFixed(3)} em of air`;
        assert.ok(size * CAP_HEIGHT >= 40 && size <= layout.flag.chord, wrong);
        assert.ok(pad * size >= 2.6 && pad <= FLAG.padX, wrong);
        assert.ok((em(chord) + 2 * pad * chord.length) * size + px(chord) <= panel.flags.w + 1e-6, `${wrong}: wider than its row`);
        if (pad < FLAG.padX) [tight, narrow] = [tight + 1, narrow || width === 360];
      }
    }
  }
  assert.ok(tight > 0 && narrow, 'the widest chords give up air on the narrowest phones');
  // Chords of other music can be wider still. With no more air to give they are set smaller, by three px of their capitals at the most.
  for (let width = 360; width <= 400; width += 5) {
    const layout = layoutFor(width, 640, { ...FACTS.both, names: 'solfege' });
    for (const chord of [['Sol#', 'Do#', 'Re#', 'Sol#'], ['Sol#', 'Do#', 'Mi#', 'Sol#'], ['Solb', 'Dob', 'Reb', 'Solb']]) {
      const cap = flagSizeFor(layout, layout.panels[0], chord) * CAP_HEIGHT;
      assert.ok(cap >= (width < 385 ? 37 : 40), `${width}x640, ${chord}: capitals of ${cap} px`);
    }
  }
  // In letters the air is always the same, and so it is for a single name and for a chord with room to spare.
  const small = layoutFor(360, 640, { ...FACTS.both, names: 'solfege' });
  assert.equal(flagPadFor(small, small.panels[0], ['Sol#']), FLAG.padX);
  assert.equal(flagPadFor(small, small.panels[0], ['Reb', 'Fa', 'Lab']), FLAG.padX);
  const letters = layoutFor(360, 640, FACTS.both);
  assert.equal(flagPadFor(letters, letters.panels[0], ['Bb', 'Db', 'Eb', 'Gb', 'Ab', 'Bb']), FLAG.padX);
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
    { hands: 'both', screenKeys: true, ...FACTS.both, names: 'solfege', pause: true },
    { hands: 'right', alone: true, whiteRight: 10, whiteBoth: 10, chordRight: 1, names: 'solfege', pause: true },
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
    const layout = layoutFor(width, height, { ...JUDGED_BY, hands: 'both' });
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

test('the keyboard on a page is laid out for the names of the view it stands in', () => {
  for (const naming of ['letters', 'solfege']) {
    const names = Array.from({ length: 128 }, (_, midi) => noteName(midi, { key: song.key, names: naming, octave: false }));
    for (const [width, height] of [[360, 640], [844, 390], [1024, 768]]) {
      const view = layoutFor(width, height, { ...FACTS.both, names: naming });
      const { layout, display } = boardFor({ height: 260, hands: 'right', asks: [{ L: [], R: [58, 61, 65, 68] }], names, view });
      const [panel] = layout.panels;
      const chord = display.steps[0].R.names;
      assert.equal(layout.facts.names, naming, 'view-keys.js draws a chord in syllables by a rule of its own');
      assert.equal(flagSizeFor(layout, panel, chord), layout.flag.chord, `${width}x${height}: ${chord} has room at the size it was given`);
    }
  }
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
  const { names, pause, score } = layoutFor(390, 844, { names: 'german', score: 'tablature' }).facts;
  assert.deepEqual([names, pause, score], ['letters', false, 'names'], 'names nobody has heard of are letters, in the strip');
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
  assert.equal(properties['--strip-rail'], `${layout.strip.rail}px`);
  assert.equal(properties['--page-button'], `${layout.page.button}px`);
  const heights = [553, 559, 560, 689, 690, 899, 900, 979, 980, 1079, 1080];
  const air = heights.map((height) => parseFloat(layoutProperties(layoutFor(390, height, FACTS.both))['--menu-air']));
  assert.deepEqual(air, [1, 1, 2, 2, 4, 4, 2, 2, 4, 4, 8], 'the menu stands closer where something would be out of sight');
  // With a sheet of music there is no strip whose sizes could be read; all others are there.
  const sheet = layoutProperties(layoutFor(390, 844, sheetMusic('both')));
  assert.deepEqual(Object.keys(sheet), Object.keys(properties).filter((name) => !name.startsWith('--strip-')));
});

test('the words have custom properties of their own where they have a band, and only there', () => {
  const css = readFileSync(path.join(pianoDir, 'view-lyrics.css'), 'utf8');
  for (const facts of [FACTS.both, sheetMusic('both')]) {
    const layout = layoutFor(390, 844, { ...facts, lyrics: true });
    const { '--lyric-size': size, '--lyric-row': row, ...others } = layoutProperties(layout);
    assert.deepEqual([size, row], [`${layout.lyrics.size}px`, `${layout.lyrics.row}px`]);
    assert.deepEqual(Object.keys(others), Object.keys(layoutProperties(layoutFor(390, 844, facts))));
  }
  for (const name of ['--lyric-size', '--lyric-row']) {
    assert.ok(css.includes(`var(${name})`), `${name} is read by the style sheet of the words`);
    assert.doesNotMatch(css, new RegExp(`[\\s{;]${name}\\s*:`), `${name} is set by the view alone`);
  }
});

test('rectIn measures a rectangle from the corner of the part it lies in', () => {
  const layout = layoutFor(390, 844, FACTS.both);
  const [panel] = layout.panels;
  const inside = rectIn(panel.keys, layout.hands);
  assert.deepEqual(inside, { x: panel.keys.x - layout.hands.x, y: panel.keys.y - layout.hands.y, w: panel.keys.w, h: panel.keys.h });
  assert.ok(inside.x >= 0 && inside.y >= 0 && inside.x + inside.w <= layout.hands.w && inside.y + inside.h <= layout.hands.h);
  const { controls } = layoutFor(390, 844, { ...FACTS.both, pause: true });
  for (const name of ['back', 'pause', 'main', 'whole', 'menu']) {
    const button = rectIn(controls[name], controls);
    assert.ok(button.x >= 0 && button.y >= 0 && button.x + button.w <= controls.w && button.y + button.h <= controls.h, name);
  }
  assert.deepEqual(rectIn(layout.strip, layout.strip), { x: 0, y: 0, w: layout.strip.w, h: layout.strip.h });
});

// ------------------------------------------------------------------------------------------ the part as sheet music

const STAVES = Object.fromEntries(HANDS.map((hands) => [hands, scoreFacts(CHARTS[hands])]));
const sheetMusic = (hands, more) => ({ ...FACTS[hands], pause: true, score: 'staff', staff: STAVES[hands], scoreFor, ...more });
const COARSE = [];
for (let width = 320; width <= 1920; width += 40) {
  for (let height = 320; height <= 1200; height += 40) COARSE.push([width, height]);
}
const barsIn = ({ rows, cols }) => rows * cols;
const as = (value, wanted) => JSON.stringify(value) === JSON.stringify(wanted);

// For the words the controls of a phone on its side may stand in the other place than without them.
const isMoved = ({ lyrics, controlsAt, width, height }, plain) => (
  Boolean(lyrics) && controlsAt !== plain.controlsAt && width > height && height <= 480
);

// What a Layout with a sheet promises, as `fault` says it of one with the strip: what is round the music stays where it is, the
// sheet comes first, and under it are keyboards that can be read, or none.
function sheetFault(layout, width, height, facts) {
  const strip = layoutFor(width, height, { ...facts, score: 'names', lyrics: false });
  const names = isMoved(layout, strip) ? layout : strip;
  const { score, lyrics, panels, place, sign, controls, hands, count, margin } = layout;
  if (!score) return 'no sheet';
  if (layout.strip) return 'the strip as well';
  for (const part of ['sign', 'signAt', 'controls', 'controlsAt', 'page', 'menu', 'type', 'margin']) {
    if (!as(layout[part], names[part])) return `${part} is not what it is with the strip`;
  }
  const oneRow = { ...names.place, rows: 1, h: names.place.row };
  if (!as(place, names.place) && !as(place, oneRow)) return 'the place line is neither what it is with the strip nor one row of it';

  // Nothing overlaps, nothing is outside the view, and there is no gap.
  const view = { x: 0, y: 0, w: width, h: height };
  const blocks = [place, score, ...(lyrics ? [lyrics] : []), ...panels.map((panel) => panel.rect), sign, controls];
  if (blocks.some((rect) => !whole(rect) || rect.w <= 0 || rect.h <= 0 || !inside(rect, view))) return 'a block is none or leaves the view';
  if (blocks.some((rect, i) => blocks.slice(i + 1).some((other) => overlap(rect, other)))) return 'two blocks overlap';
  const area = blocks.reduce((all, rect) => all + rect.w * rect.h, 0);
  if (area !== width * height) return `the blocks cover ${area} px of ${width * height}`;
  if (panels.some((panel) => !inside(panel.rect, hands)) || (!panels.length && hands.h)) return 'the hands area is another';
  if (!inside(place, layout.notice) || bottom(layout.notice) > score.y + score.rail) return 'the notice covers more than place and rail';

  // The sheet is the one for its rectangle; over words it may like its notes a little smaller, for the sake of its bars. No keyboard
  // takes a bar from it where two could be seen, nor makes its notes smaller than they can be read from the stool, unless it is the
  // one that is played on.
  const { x, y, ...sheet } = score;
  const like = width >= 1200 && height > 480 ? 12 : 10;
  const sheetIn = (h, size) => scoreFor(score.w, h, facts.staff, { like: size * like, chordNames: Boolean(facts.chordNames) });
  const sizes = lyrics ? [1, 0.96, 0.92, 0.88, 0.83] : [1];
  if (!sizes.some((size) => as(sheet, sheetIn(score.h, size)))) return 'not the sheet for its rectangle';
  const largest = sizes.map((size) => sheetIn(sign.y - names.place.row - (lyrics ? lyrics.h : 0), size));
  if (!facts.screenKeys) {
    if (largest.every((one) => barsIn(score) < Math.min(2, barsIn(one)))) return 'one bar in sight, though there is room for two';
    if (largest.every((one) => score.space < Math.min(9, one.space))) return `a space of ${score.space} px, though there is room for more`;
  }

  // The keyboards: of the hands that are practised, or one that has them both; with keys as wide as they are with the strip;
  // and as high as it takes to tell which are lit, and to read the names on their flags where they have any.
  const drawn = panels.map((panel) => panel.hand).join('');
  const wanted = { both: ['RL', 'B'], right: ['R'], left: ['L'] }[facts.hands].concat(names.arrangement === 'one' ? 'B' : []);
  if (drawn ? !wanted.includes(drawn) : facts.screenKeys) return `the keyboards are "${drawn}"`;
  for (const { hand, context, rect, flags, keys, lamps, locator, band, keyW, white } of panels) {
    const parts = [flags, keys, lamps, locator, band].filter((part) => part && part.h > 0);
    if (context) return 'a keyboard nobody is asked to play on';
    if (parts.some((part) => !whole(part) || !inside(part, rect))) return 'part of a keyboard leaves it';
    if (parts.some((part, i) => parts.slice(i + 1).some((other) => overlap(part, other)))) return 'parts of a keyboard overlap';
    if (parts.some((part) => overlap(count, part))) return 'the count-in covers a part of a keyboard';
    if (bottom(flags) !== keys.y || bottom(keys) !== lamps.y) return 'flags, keys and lamps do not follow one another';
    if (right(keys) !== right(rect) - margin || (!band && keys.x !== rect.x + margin)) return 'the keys do not keep to the margin';
    const { keyW: least } = names.panels.find((panel) => panel.hand === hand) || { keyW: MIN_KEY_WIDTH };
    if (keyW < 0.98 * least || Math.abs(keyW * white - keys.w) > 1e-6) return `${white} white keys of ${keyW.toFixed(1)} px`;
    if (keys.h < (facts.screenKeys ? 48 : flags.h ? 32 : 40) || lamps.h < 6) return `keys of ${keys.h} px over lamps of ${lamps.h}`;
    if (keys.h - 7 * keyW > height / 10) return `keys of ${keyW.toFixed(1)} x ${keys.h} px: far longer than a piano's`;
    if (flags.h !== layout.flag.row) return 'one hand has another row of flags than the other';
    if (flags.h && (layout.flag.single < 30 || layout.flag.chord < MIN_TEXT)) return `names of ${layout.flag.chord} px on the flags`;
    const air = flags.h - flagNeeds(layout);
    if (flags.h && (air < 0 || air > height / 10)) return `a row of flags ${flags.h} px high, ${air} px more than they need`;
  }
  if (panels.length === 2 && Math.abs(panels[0].rect.h - panels[1].rect.h) > 2) return 'the hands do not share the height evenly';

  // The count-in is as it is with the strip: in the place of the sign, clear of what is above it, with a numeral of the same size.
  if (count.x !== names.count.x || count.w !== names.count.w || bottom(count) !== bottom(names.count)) return 'the count-in is elsewhere';
  if (overlap(count, score) || overlap(count, controls)) return 'the count-in covers the sheet or a control';
  if (count.h < 0.75 * names.flag.single * CAP_HEIGHT) return `a count-in ${count.h} px high`;

  // No empty band: neither over the rows of the sheet, nor between them or under them.
  if (layout.slack.dead > height / 10) return `a dead band of ${layout.slack.dead} px`;
  if ((score.h - score.rows * score.rowH) / (score.rows + 1) > height / 10) return `${score.rows} rows of ${score.rowH} px in ${score.h}`;
  return '';
}

test('with sheet music all round it stays as it is, the sheet comes first, and what is left are keyboards that can be read', (t) => {
  const ways = [
    ...HANDS.map((hands) => [hands, {}]), ['both', { chordNames: true }], ['both', { names: 'solfege', pause: false }],
    ['right', { chordNames: true, names: 'solfege' }],
    // Other music: a melody for one hand, and two hands that need all the keys there are.
    ['right', { alone: true, whiteRight: 10, whiteLeft: 1, whiteBoth: 10, chordRight: 1, chordLeft: 1 }],
    ['both', { whiteRight: 30, whiteLeft: 30, whiteBoth: 52, chordRight: 6, chordLeft: 6 }],
  ];
  for (const [hands, more] of ways) {
    const facts = sheetMusic(hands, more);
    const faults = [];
    const seen = { 'two keyboards with flags': 0, 'one keyboard with flags': 0, 'two keyboards': 0, 'one keyboard': 0, 'no keyboard': 0 };
    for (const [width, height] of COARSE) {
      const layout = layoutFor(width, height, facts);
      const wrong = sheetFault(layout, width, height, facts);
      if (wrong) faults.push(`${width}x${height}: ${wrong}`);
      const { panels, flag } = layout;
      seen[`${['no keyboard', 'one keyboard', 'two keyboards'][panels.length]}${flag.row ? ' with flags' : ''}`] += 1;
    }
    const what = `${hands} ${JSON.stringify(more)}`;
    assert.deepEqual(faults.slice(0, 12), [], `${what}: ${faults.length} windows break a promise`);
    t.diagnostic(`${what}: ${COARSE.length} windows; ${Object.entries(seen).map(([kind, count]) => `${kind} ${count}`).join(', ')}`);
  }
});

test('two bars are in sight at arm\'s length in the windows people use, and four where there is room', (t) => {
  // The bars, the space between two staff lines and the keyboards there are at the least: with their flags where 'names' stands,
  // else with the keys of the step lit in them. Few songs need higher rows than The Entertainer: for both hands 23 staff spaces and
  // more, from the G four of them over the upper staff to the G♭ three and a half under the lower one. In the smallest window two
  // rows have 456 px, and 23 px of each are the bar's number and the edges: that is 8.8 px to a space. In four windows the notes take
  // the room that flags on the keys would need, and show six bars there, or as large as they are read from the stool.
  const least = {
    both: [
      [360, 640, 2, 8.5, 0], [390, 664, 2, 9, 0], [390, 844, 2, 9.5, 2], [430, 932, 2, 9.5, 2, 'names'],
      [667, 375, 2, 7.5, 1], [844, 390, 2, 9.5, 0], [932, 430, 2, 10, 0],
      [768, 1024, 4, 9.5, 2, 'names'], [820, 1180, 4, 10, 2, 'names'], [834, 1112, 4, 9.5, 2, 'names'],
      [1024, 768, 6, 9.5, 1], [1180, 820, 6, 9.5, 1, 'names'],
      [1200, 608, 3, 11, 1, 'names'], [1280, 720, 3, 12, 1, 'names'], [1440, 900, 6, 12, 1], [1920, 1080, 6, 12, 1, 'names'],
    ],
    right: [
      [360, 640, 2, 9, 1, 'names'], [390, 664, 2, 9, 1, 'names'], [390, 844, 3, 9, 1, 'names'], [430, 932, 3, 9.5, 1, 'names'],
      [667, 375, 2, 10, 0], [844, 390, 4, 9.5, 0], [932, 430, 3, 9, 1, 'names'],
      [768, 1024, 6, 10, 1, 'names'], [820, 1180, 6, 10, 1, 'names'], [1024, 768, 6, 10, 1, 'names'],
      [1200, 608, 6, 12, 1], [1280, 720, 4, 12, 1, 'names'], [1440, 900, 6, 12, 1, 'names'], [1920, 1080, 8, 12, 1, 'names'],
    ],
  };
  const low = {
    '667x375': [667, 375, 4, 9, 0], '844x390': [844, 390, 3, 9.5, 1, 'names'], '932x430': [932, 430, 4, 9.5, 1, 'names'],
    '1200x608': [1200, 608, 4, 11, 1, 'names'],
  };
  least.left = least.right.map((row) => low[`${row[0]}x${row[1]}`] || row);
  for (const hands of HANDS) {
    for (const [width, height, bars, space, keyboards, flags] of least[hands]) {
      const { score, panels, flag } = layoutFor(width, height, sheetMusic(hands));
      const under = panels.map((panel) => panel.keys.h).join(' and ');
      const said = `${width}x${height}, ${hands}: ${score.rows} x ${score.cols} bars at ${score.space} px, `
        + `${panels.length ? `keys of ${under} px${flag.row ? ` with names of ${flag.single} px` : ''}` : 'no keyboard'}`;
      t.diagnostic(said);
      assert.ok(barsIn(score) >= bars && score.space >= space, said);
      assert.ok(panels.length >= keyboards && (!flags || flag.row > 0), said);
    }
  }
});

test('one hand alone on a phone on its side: a whole second line of its notes wins over the flags and over the keyboard', (t) => {
  let [two, one] = [0, 0];
  for (const hands of ['right', 'left']) {
    for (const chordNames of [false, true]) {
      const facts = sheetMusic(hands, { chordNames });
      for (let width = 560; width <= 960; width += 10) {
        for (let height = 320; height <= 440; height += 10) {
          const { score, panels, flag, place, sign } = layoutFor(width, height, facts);
          // The sheet that has all there is between the place line and the sign.
          const most = scoreFor(score.w, sign.y - place.row, facts.staff, { like: 10, chordNames });
          const under = panels.length ? `keys${flag.row ? ' and flags' : ''}` : 'no keys';
          const said = `${width}x${height}, ${hands}: ${score.rows} x ${score.cols} bars at ${score.space} px, ${under}; `
            + `${most.rows} x ${most.cols} at ${most.space} would fit`;
          const whole = most.rows > 1 && most.cols >= score.cols && most.space >= 9;
          if (score.rows > 1) two += 1;
          else assert.ok(!whole, said);
          // For less than a line, or for larger notes, nothing is given up.
          if (score.rows === 1 && panels.length) one += 1;
          if (score.rows === 1 && score.space > 10) assert.ok(panels.length, said);
        }
      }
      // The keys that are played on stay.
      for (const [width, height] of [[667, 375], [844, 390], [932, 430]]) {
        assert.equal(layoutFor(width, height, { ...facts, screenKeys: true }).panels.length, 1, `${width}x${height}, ${hands}`);
      }
    }
  }
  t.diagnostic(`${two} windows with two lines, ${one} with one line over a keyboard`);
  assert.ok(two > 300 && one > 300);
});

test('the names on small flags stand side by side in their row, in letters and in Do Re Mi', () => {
  // Five half tones up, in G♭ major, where nearly all names have a flat and are widest.
  const wide = buildChart(song, { transpose: 5 });
  const chords = Object.fromEntries(['letters', 'solfege'].map((names) => [names, chordsOf(wide, names)]));
  let [small, tight] = [0, 0];
  for (const [width, height] of COARSE) {
    if (Math.min(width, height) < 340) continue;
    for (const names of ['letters', 'solfege']) {
      const layout = layoutFor(width, height, sheetMusic('both', { names }));
      if (!layout.flag.row) continue;
      if (layout.flag.single < 45) small += 1;
      const [panel] = layout.panels;
      for (const chord of chords[names][panel.hand === 'B' ? 'both' : 'hand']) {
        const size = flagSizeFor(layout, panel, chord);
        const pad = flagPadFor(layout, panel, chord);
        const room = panel.flags.w - chord.reduce((all, name) => all + nameWidth(name) + 2 * pad, 0) * size
          - chord.length * 2 * FLAG.border - (chord.length - 1) * FLAG.gap;
        const said = `${width}x${height}, ${chord}: ${room.toFixed(1)} px to spare, names of ${size} px, air of ${pad.toFixed(3)} em`;
        assert.ok(size >= MIN_TEXT && size <= layout.flag.chord && pad > 0 && pad <= FLAG.padX && room > -1e-6, said);
        // They give up air only where their row is full.
        if (pad < FLAG.padX) tight += 1;
        assert.ok(pad === FLAG.padX || room < 12, said);
      }
    }
  }
  assert.ok(small > 0 && tight > 0, `${small} windows with flags smaller than any beside the strip, ${tight} chords without all their air`);
});

test('keys that are played on come before the sheet, and are there wherever it is', () => {
  for (const hands of HANDS) {
    const facts = sheetMusic(hands, { screenKeys: true });
    const faults = [];
    for (const [width, height] of COARSE) {
      if (Math.min(width, height) < 360) continue;
      const wrong = sheetFault(layoutFor(width, height, facts), width, height, facts);
      if (wrong) faults.push(`${width}x${height}: ${wrong}`);
    }
    assert.deepEqual(faults.slice(0, 12), [], `${hands}: ${faults.length} windows break a promise`);
  }
  // (On the smallest phone two rows of The Entertainer would have 6 px to a space over keys for fingers: one bar at a time is better.)
  for (const [width, height, bars, space] of [
    [360, 640, 1, 9], [390, 844, 2, 9], [844, 390, 2, 8], [768, 1024, 4, 9], [810, 1080, 4, 9], [1024, 768, 3, 9.5],
    [1366, 657, 3, 11], [1440, 900, 3, 11],
  ]) {
    const listened = layoutFor(width, height, sheetMusic('both'));
    const played = layoutFor(width, height, sheetMusic('both', { screenKeys: true }));
    const keys = (layout) => Math.min(...layout.panels.map((panel) => panel.keys.h));
    const said = `${width}x${height}: keys of ${keys(played)} px, ${keys(listened)} px where they are not played on`;
    assert.ok(keys(played) >= (listened.panels.length ? keys(listened) : 0) && keys(played) >= 48, said);
    assert.ok(barsIn(played.score) >= bars && played.score.space >= space, `${said}: ${barsIn(played.score)} at ${played.score.space} px`);
  }
});

test('what the sheet has no use for goes to the keyboards', () => {
  let small = 0;
  for (const hands of HANDS) {
    const facts = sheetMusic(hands);
    for (const [width, height] of COARSE) {
      const { score, panels, flag } = layoutFor(width, height, facts);
      if (!panels.length || flag.single >= 45) continue;
      small += 1;
      const less = scoreFor(score.w, score.h - 4, facts.staff, { like: width >= 1200 && height > 480 ? 12 : 10 });
      const same = less && ['rows', 'cols', 'space'].every((what) => less[what] === score[what]);
      assert.ok(!same, `${width}x${height}, ${hands}: the sheet is as large in ${score.h - 4} px as in ${score.h}, over small keyboards`);
    }
  }
  assert.ok(small > 0);
});

test('without what a sheet takes, or without room to read one, it is the Layout with the strip', () => {
  const facts = sheetMusic('both');
  const { score, staff, scoreFor: how, ...plain } = facts;
  const none = () => assert.fail('a sheet of nothing');
  for (const [width, height] of NAMED) {
    const strip = layoutFor(width, height, plain);
    assert.deepEqual([strip.score, strip.facts.score], [null, 'names']);
    for (const lacking of [{ staff: null, scoreFor: none }, { scoreFor: null }, { scoreFor: () => null }, { score: 'names' }]) {
      assert.deepEqual(layoutFor(width, height, { ...facts, ...lacking }), strip, `${width}x${height} ${Object.keys(lacking)}`);
    }
    const layout = layoutFor(width, height, facts);
    assert.deepEqual([layout.strip, layout.facts.score], [null, 'staff'], `${width}x${height}`);
  }
  // The windows nobody has are laid out all the same.
  for (const [width, height] of [[0, 0], [NaN, undefined], [-5, 100], [319.6, 320.4], [100000, 50], ['390', '844']]) {
    const layout = layoutFor(width, height, facts);
    assert.equal(sheetFault(layout, layout.width, layout.height, facts), '', `${width} x ${height}`);
  }
});

test('the numbers of the fingers take nothing but size from the notes, and only where these stay large enough', (t) => {
  const unwritten = sheetMusic('both', { staff: { ...STAVES.both, fingered: null } });
  let [written, without] = [0, 0];
  for (const more of [{}, { screenKeys: true }, { lyrics: true, chordNames: true }]) {
    for (const hands of HANDS) {
      const facts = sheetMusic(hands, more);
      for (const [width, height] of [...NAMED, ...COARSE.filter((_, i) => i % 7 === 0)]) {
        const plain = layoutFor(width, height, facts);
        const numbered = layoutFor(width, height, { ...facts, fingers: true });
        const where = `${width}x${height}, ${hands} ${Object.keys(more)}`;
        const { score } = numbered;
        if (!score || !score.finger) {
          assert.deepEqual(numbered, plain, where);
          without += 1;
          continue;
        }
        written += 1;
        const kept = ({ score: { x, y, w, h, rows: lines, cols, unit, number }, slack, ...rest }) => ({ ...rest, x, y, w, h, lines, cols, unit, number });
        assert.deepEqual(kept(numbered), kept(plain), where);
        assert.ok(score.space <= plain.score.space && score.space >= (plain.panels.length ? 7.5 : 6), `${where}: ${score.space} px`);
        assert.ok(score.finger >= 9 && score.finger / score.space <= 1.5 + 1e-6, `${where}: numbers of ${score.finger} px`);
      }
    }
  }
  assert.ok(written > 100 && without > 100, `${written} with numbers, ${without} without`);
  t.diagnostic(`${written} windows with numbers on the sheet, ${without} without`);
  assert.deepEqual(layoutFor(1280, 720, { ...unwritten, fingers: true }), layoutFor(1280, 720, unwritten), 'a song without fingers');
  const names = sheetMusic('both', { score: 'names' });
  assert.deepEqual(layoutFor(1280, 720, { ...names, fingers: true }), layoutFor(1280, 720, names), 'nor the strip');
});

// ------------------------------------------------------------------------------------------ the words of the song

const IN_LETTERS = { pause: true };
const MUSICS = {
  strip: (hands, more) => ({ ...FACTS[hands], ...IN_LETTERS, ...more }),
  sheet: sheetMusic,
};
const isPhoneOrMore = (width, height) => (width >= 360 && height >= 640) || (width >= 640 && height >= 320);
const namesIn = ({ strip }) => strip.laneR.rows + strip.laneL.rows;
// How much of the music is in sight: rows of names, or bars.
const inSight = (layout) => (layout.strip ? namesIn(layout) : barsIn(layout.score));

// What a band for the words promises beside what `fault` and `sheetFault` say: `plain` is the Layout without it.
function bandFault(layout, plain) {
  const { width, height, lyrics, strip, score, panels, margin, slack } = layout;
  const music = strip || score;
  if (!music || Boolean(strip) !== Boolean(plain.strip)) return 'the music is shown another way';
  if (lyrics.x !== music.x || lyrics.w !== music.w || lyrics.y !== bottom(music)) return 'the band is not right under the music';
  const { rows, cols, size, row, w, h } = lyrics;
  const lines = `${rows} x ${cols} lines of ${row} px, words of ${size} px, in ${h}`;
  if (!['1 1', '1 2', '2 1'].includes(`${rows} ${cols}`)) return lines;
  if (size < MIN_TEXT || size > 40 || row < 1.16 * size || rows * row + 2 > h || rows * row + 10 < h) return lines;
  const wide = (w - 2 * margin) / 2 >= 240;
  if (cols === 2 && !wide) return `${lines}: two beside each other in ${w} px`;
  if (rows === 1 && wide && cols === 1) return `${lines}: a second one had room beside it`;
  // A second line under the first costs neither a row of names nor a bar.
  if (rows === 2 && inSight(layout) < inSight(plain)) return `${lines}: for ${inSight(plain) - inSight(layout)} less of the music in sight`;

  // Everything has its place where it has it without the words, and the keys are as wide. (In the lowest windows a row of controls
  // that has just room enough without the words goes to the side for them. The notes of a sheet are hardly smaller then.)
  if (isMoved(layout, plain) && (score || height <= 400)) {
    return strip || score.space >= 0.85 * Math.min(plain.score.space, 10) ? '' : `notes of ${score.space} px, before ${plain.score.space}`;
  }
  for (const part of ['controlsAt', 'signAt', 'type', 'margin', 'page', 'menu']) {
    if (!as(layout[part], plain[part])) return `${part} is another`;
  }
  const keys = (one) => one.panels.map(({ hand, context, white, keyW }) => [hand, context, white, keyW]);
  if (strip && !as(keys(layout), keys(plain))) return 'the keyboards are others';
  if (!isPhoneOrMore(width, height)) return '';
  // Notes get no more than a sixth smaller than they were, or than they are liked, and keys that are played on no lower than fingers
  // find well. (In the lowest windows a line of words comes before both.)
  if (score && height >= 480) {
    const wanted = 0.83 * Math.min(plain.score.space, width >= 1200 ? 12 : 10);
    if (score.space < wanted - 0.05) return `notes of ${score.space} px to a space, ${plain.score.space} without the words`;
    const lowest = (one) => Math.min(...one.panels.map(({ keys: { h: high } }) => high));
    if (layout.facts.screenKeys && lowest(layout) < Math.min(72, lowest(plain)) - 1) {
      return `keys of ${lowest(layout)} px to play on, ${lowest(plain)} without the words`;
    }
  }
  // (A sheet with a line less than without the words may leave room for a keyboard that was not there.)
  if (score && panels.length > plain.panels.length && score.rows >= plain.score.rows) return 'more keyboards than without the words';
  // Whatever is empty is no larger than what was, but for a few px; and round a sheet that has the room of the keyboards as well a few
  // more, where its notes are as large as the width of the window lets them be and the words have their two lines.
  const few = height / (panels.length < plain.panels.length ? 20 : 30);
  if (slack.dead > Math.max(plain.slack.dead, few)) return `a dead band of ${slack.dead} px, ${plain.slack.dead} without the words`;
  return '';
}

test('the words of the song stand under the music in every window from a phone up, and every promise is kept', (t) => {
  const ways = [
    ...Object.keys(MUSICS).flatMap((music) => HANDS.flatMap((hands) => [[music, hands, {}], [music, hands, { screenKeys: true }]])),
    ['strip', 'both', { names: 'solfege' }], ['strip', 'right', { names: 'solfege', screenKeys: true }],
    ['sheet', 'both', { names: 'solfege', chordNames: true }], ['sheet', 'left', { chordNames: true }],
    // Other music: a melody for one hand, and two hands that need all the keys there are.
    ...Object.keys(MUSICS).flatMap((music) => [
      [music, 'right', { alone: true, whiteRight: 10, whiteLeft: 1, whiteBoth: 10, chordRight: 1, chordLeft: 1 }],
      [music, 'both', { whiteRight: 30, whiteLeft: 30, whiteBoth: 52, chordRight: 6, chordLeft: 6 }],
    ]),
  ];
  for (const [music, hands, more] of ways) {
    const facts = MUSICS[music](hands, more);
    const what = `${music}, ${hands} ${JSON.stringify(more)}`;
    const faults = [];
    const seen = { 'two lines': 0, 'two beside each other': 0, 'one line': 0, 'no words': 0 };
    for (const [width, height] of music === 'strip' ? GRID : COARSE) {
      // (The strip is looked at closely where phones are, and else as closely as the sheet.)
      if (music === 'strip' && (width > 480 || height > 960) && (width % 40 || height % 40)) continue;
      if (more.alone && height > 1000) continue;
      const plain = layoutFor(width, height, facts);
      const layout = layoutFor(width, height, { ...facts, lyrics: true });
      const { lyrics } = layout;
      if (!lyrics) {
        seen['no words'] += 1;
        // (Under 340 px of height the bars of a sheet may come first: the next test but one.)
        const isSpared = music === 'sheet' && height < 340 && inSight(plain) > 1;
        if (isPhoneOrMore(width, height) && !isSpared) faults.push(`${width}x${height}: no words`);
        if (!as(layout, plain)) faults.push(`${width}x${height}: no words, and another Layout`);
        continue;
      }
      seen[lyrics.rows === 2 ? 'two lines' : lyrics.cols === 2 ? 'two beside each other' : 'one line'] += 1;
      if (!layout.facts.lyrics || plain.facts.lyrics !== undefined) faults.push(`${width}x${height}: the facts say otherwise`);
      const check = music === 'strip' ? fault : sheetFault;
      const wrong = check(layout, width, height, { ...facts, lyrics: true }) || bandFault(layout, plain);
      if (wrong) faults.push(`${width}x${height}: ${wrong}`);
    }
    assert.deepEqual(faults.slice(0, 12), [], `${what}: ${faults.length} windows break a promise`);
    t.diagnostic(`${what}: ${Object.entries(seen).map(([kind, count]) => `${kind} ${count}`).join(', ')}`);
  }
});

test('a phone on its side has a line of words under its sheet at every height, and over it notes that can be read', () => {
  // Every px is needed there, the more so with keys to play on. Where a row of controls would leave the words no room, or have them
  // take it from the notes, the controls stand at the side: on an iPhone of 736 x 414, for one.
  for (const more of [{ screenKeys: true, chordNames: true }, { screenKeys: true }, {}]) {
    const facts = sheetMusic('both', more);
    let [windows, moved] = [0, 0];
    for (const [width, from, to] of [[736, 400, 430], [844, 400, 430], [932, 356, 386]]) {
      for (let height = from; height <= to; height++) {
        const where = `${width}x${height} ${JSON.stringify(more)}`;
        const plain = layoutFor(width, height, facts);
        const layout = layoutFor(width, height, { ...facts, lyrics: true });
        const { lyrics, score } = layout;
        assert.ok(lyrics?.rows * lyrics?.cols === 2, `${where}: ${JSON.stringify(lyrics)}`);
        assert.equal(sheetFault(layout, width, height, { ...facts, lyrics: true }) || bandFault(layout, plain), '', where);
        assert.ok(barsIn(score) >= 2 && score.space >= (height < 400 ? 5.5 : 6), `${where}: ${barsIn(score)} bars of ${score.space} px`);
        windows += 1;
        if (layout.controlsAt !== plain.controlsAt) moved += 1;
      }
    }
    assert.ok(moved > 0 && moved < windows, `${JSON.stringify(more)}: the controls are elsewhere in ${moved} windows of ${windows}`);
  }
});

test('in a window smaller than a phone\'s the words do not leave one bar, in smaller notes, of the several there were', () => {
  // A phone on its side whose browser keeps a bar for itself, or the page clear of the notch: with keys for both hands to play on there
  // is no room for the words beside two bars, and without them there is.
  for (const [width, height] of [[667, 331], [734, 322], [750, 320], [851, 337], [854, 328]]) {
    const [played, heard] = [sheetMusic('both', { screenKeys: true }), sheetMusic('both')];
    const plain = layoutFor(width, height, played);
    assert.ok(barsIn(plain.score) >= 2, `${width}x${height}: ${barsIn(plain.score)} bars without the words`);
    assert.deepEqual(layoutFor(width, height, { ...played, lyrics: true }), plain, `${width}x${height}`);
    const sung = layoutFor(width, height, { ...heard, lyrics: true });
    assert.ok(sung.lyrics && barsIn(sung.score) >= 2, `${width}x${height}: ${barsIn(sung.score)} bars, words: ${Boolean(sung.lyrics)}`);
  }
  let [windows, silent] = [0, 0];
  for (const facts of [sheetMusic('both', { screenKeys: true }), sheetMusic('both'), sheetMusic('right', { screenKeys: true })]) {
    for (let width = 320; width <= 1280; width += 40) {
      for (let height = 320; height < (width < 640 ? 640 : 340); height += 10) {
        const plain = layoutFor(width, height, facts);
        if (plain.strip) continue; // not one bar could be read there
        const layout = layoutFor(width, height, { ...facts, lyrics: true });
        const [before, after] = [plain, layout].map(({ score }) => `${barsIn(score)} bars of ${score.space} px`);
        const isPoor = barsIn(layout.score) === 1 && barsIn(plain.score) > 1 && layout.score.space < plain.score.space;
        assert.ok(!isPoor, `${width}x${height}: ${after} with the words, ${before} without`);
        windows += 1;
        if (!layout.lyrics) silent += 1;
      }
    }
  }
  assert.ok(silent > 0 && silent < windows / 10, `no words in ${silent} windows of ${windows}`);
});

test('what the words cost in the windows people use: air and height of keys, no name in sight and no bar but on the lowest', (t) => {
  // For both hands, at the least: how the lines of words stand, the names stacked in the strip and their size, that of a single name
  // on a flag, the height of the keys.
  const strip = [
    [360, 640, '2x1', 4, 25, 61, 40], [390, 664, '2x1', 4, 25, 65, 42], [390, 844, '2x1', 7, 25, 77, 43], [430, 932, '2x1', 7, 25, 97, 48],
    [640, 340, '1x2', 3, 25, 61, 38], [740, 360, '1x2', 4, 25, 61, 38], [844, 390, '1x2', 5, 25, 61, 42], [932, 430, '1x2', 5, 25, 61, 44],
    [768, 1024, '2x1', 5, 34, 120, 63], [820, 1180, '2x1', 6, 34, 141, 93], [1024, 768, '2x1', 7, 35, 130, 92],
    [1280, 720, '2x1', 7, 37, 108, 83], [1440, 900, '2x1', 7, 44, 150, 138], [1920, 1080, '2x1', 7, 44, 150, 240],
  ];
  // The bars in sight, the space between two staff lines, the keyboards: with flags where 'names' stands, else with lit keys only.
  const sheet = [
    [360, 640, '2x1', 2, 7.5, 0], [390, 664, '2x1', 2, 7.7, 0], [390, 844, '2x1', 2, 9, 2], [430, 932, '2x1', 2, 9, 2, 'names'],
    [640, 340, '1x2', 2, 7.2, 0], [740, 360, '1x2', 2, 8, 0], [844, 390, '1x2', 2, 8.7, 0], [932, 430, '1x2', 3, 8.8, 0],
    [768, 1024, '2x1', 4, 9, 2, 'names'], [820, 1180, '2x1', 4, 10, 2, 'names'], [1024, 768, '1x2', 6, 9, 1],
    [1280, 720, '2x1', 3, 12, 1, 'names'], [1440, 900, '2x1', 6, 10.5, 1], [1920, 1080, '2x1', 10, 12, 1, 'names'],
  ];
  const linesOf = ({ lyrics }) => `${lyrics.rows}x${lyrics.cols}`;
  const wordsOf = ({ lyrics }) => `${linesOf({ lyrics })} lines of words of ${lyrics.size} px in ${lyrics.h} px`;
  for (const [width, height, lines, names, size, flag, keys] of strip) {
    const facts = MUSICS.strip('both', JUDGED_BY);
    const plain = layoutFor(width, height, facts);
    const layout = layoutFor(width, height, { ...facts, lyrics: true });
    const has = (one) => `${namesIn(one)} names of ${one.strip.name} px, one of ${one.flag.single} px on a flag, `
      + `keys of ${one.panels[0].keys.h} px`;
    const said = `${width}x${height}: ${wordsOf(layout)}; ${has(layout)} (without: ${has(plain)})`;
    t.diagnostic(said);
    assert.equal(linesOf(layout), lines, said);
    assert.ok(namesIn(layout) >= names && layout.strip.name >= size, said);
    assert.ok(layout.flag.single >= flag && layout.panels[0].keys.h >= keys, said);
  }
  for (const [width, height, lines, bars, space, keyboards, flags] of sheet) {
    const facts = MUSICS.sheet('both');
    const plain = layoutFor(width, height, facts);
    const layout = layoutFor(width, height, { ...facts, lyrics: true });
    const has = ({ score, panels, flag }) => `${score.rows}x${score.cols} bars at ${score.space} px, ${panels.length} keyboards`
      + `${flag.row ? ` with names of ${flag.single} px` : ''}`;
    const said = `${width}x${height}: ${wordsOf(layout)}; ${has(layout)} (without: ${has(plain)})`;
    t.diagnostic(said);
    assert.equal(linesOf(layout), lines, said);
    assert.ok(barsIn(layout.score) >= bars && layout.score.space >= space, said);
    assert.ok(layout.panels.length === keyboards && Boolean(layout.flag.row) === Boolean(flags), said);
  }
});

test('the words are as large as the window allows, and any numbers give a Layout with them', () => {
  const at = (width, height) => layoutFor(width, height, { ...MUSICS.strip('both'), lyrics: true }).lyrics.size;
  const sizes = [[390, 844], [1024, 768], [1920, 1080], [3840, 2160]].map(([width, height]) => at(width, height));
  assert.deepEqual(sizes, [27, 28, 33, 40], 'as on paper in a small window, and no larger than is read at a glance in a large one');
  for (const music of Object.values(MUSICS)) {
    for (const [width, height] of [[0, 0], [NaN, undefined], [-5, 100], [319.6, 320.4], [100000, 50], ['390', '844']]) {
      const facts = { ...music('both'), lyrics: true };
      const layout = layoutFor(width, height, facts);
      const [check, known] = layout.score ? [sheetFault, facts] : [fault, layout.facts];
      const wrong = check(layout, layout.width, layout.height, known);
      assert.equal(wrong, '', `${width} x ${height}`);
    }
    for (const lyrics of [undefined, false, null, 0]) {
      assert.deepEqual(layoutFor(390, 844, { ...music('both'), lyrics }), layoutFor(390, 844, music('both')), `lyrics: ${lyrics}`);
    }
  }
});
