// Tests for the display data the parts draw from (view-data.js), on the chart of a whole song for all three choices of hands, in
// letters and in Do Re Mi. The numbers they measure are printed as diagnostics; those they expect were counted in its MIDI file.
// Run with: node --test piano/tests/view-data.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildChart } from '../chart.js';
import { scoreFacts, scoreFor } from '../score-layout.js';
import { isBlackKey } from '../theory.js';
import {
  buildDisplay, chartFacts, countLead, displayKey, keyBox, LETTER_SHIFT_MAX, letterKeys, letterStarts, NAME_CLEAR, NAME_GAP, nameRows,
  PIANO, rehearsalLetter, rowsWidth, whiteIndex, whiteKey, whiteSpan,
} from '../view-data.js';
import { nameWidth } from '../view-glyphs.js';
import { layoutFor } from '../view-layout.js';
import { FIXTURE_NAMES, fixtures, fixtureTools, MIC_ERROR_CODES } from './fixtures/models.js';
import { chartOf } from './fixtures/models-score.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const song = songFrom(readFileSync(SONG_FILE));
const HANDS = ['both', 'right', 'left'];
const charts = Object.fromEntries(HANDS.map((hands) => [hands, buildChart(song, { hands })]));
const PPQ = song.ppq;
const SIXTEENTH = PPQ / 4;
// The song never stops for longer than a beat. Here it rests for half of bar 20, and for bars 30 and 31, which are without a step then.
const tickOf = (number) => charts.both.bars.find((bar) => bar.number === number).tick;
const RESTS = [[tickOf(20) + 2 * PPQ, tickOf(21)], [tickOf(30), tickOf(32)]];
const resting = buildChart({ ...song, notes: song.notes.filter(({ tick }) => !RESTS.some(([from, to]) => tick >= from && tick < to)) });
const everyChart = { ...charts, 'both, with rests': resting };

// The sizes every part is checked at, and the two smallest phones.
const SIZES = [
  [360, 560],
  [360, 640],
  [390, 664],
  [390, 844],
  [640, 340],
  [640, 360],
  [844, 390],
  [768, 1024],
  [1024, 768],
  [1440, 900],
];

const layoutOf = (chart, [width, height], names = 'letters') => layoutFor(width, height, { ...chartFacts(chart), names });
const displayOf = (chart, size, names = 'letters') => {
  const layout = layoutOf(chart, size, names);
  return { layout, display: buildDisplay(chart, layout, { names }) };
};
// The song in other keys: down and up into E major, where it has four sharps, a tone down into B major with five, and a tone up into
// E flat major.
const moved = [-9, -2, 2, 3].map((transpose) => buildChart(song, { transpose }));
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const changesOf = (at) => Array.from(at).flatMap((window, i) => (i > 0 && window !== at[i - 1] ? [i] : []));

// The px the names of a step take in the strip: the widest row of either hand, names side by side where the lane has fewer
// rows than the chord has keys.
function namesWide(view, strip) {
  const of = (hand, { rows }) => (view[hand] && rows > 0 ? rowsWidth(nameRows(view[hand].names, rows), strip.name) : 0);
  return Math.max(of('R', strip.laneR), of('L', strip.laneL));
}

// How many steps after a step stand whole in the strip while that one is due: their names end before its right edge.
function stepsAhead(display, strip, step) {
  let count = 0;
  for (const view of display.steps.slice(step + 1)) {
    if ((view.x - display.x[step]) * strip.slot + namesWide(view, strip) > strip.ahead) break;
    count += 1;
  }
  return count;
}

// The gap before each step by the rule for names that fit into a slot: its own length up to a beat, a quarter of what is
// beyond, never more than the cap and never less than a slot, one and a half across a bar line.
function plainGaps(chart, { gapCap }) {
  return chart.steps.map((step, i, steps) => {
    if (i === 0) return 0;
    const sixteenths = (step.tick - steps[i - 1].tick) / SIXTEENTH;
    const own = sixteenths <= 4 ? sixteenths : 4 + (sixteenths - 4) / 4;
    return Math.max(step.bar !== steps[i - 1].bar ? 1.5 : 1, Math.min(gapCap, own));
  });
}

// The gap before each step in letters, in slots: the plain one, or before a bar line as much as the names want that either hand struck
// last and that stand side by side, 12 px more than they take. Those of a hand that strikes behind the line at once want it only where
// they have room before that strike as it is: else one of them goes.
function letterGaps(chart, { steps }, strip) {
  const struck = {};
  const gaps = plainGaps(chart, strip);
  return gaps.map((gap, i) => {
    let own = gap;
    if (i === 0) return own;
    for (const [hand, { rows }] of [['R', strip.laneR], ['L', strip.laneL]]) {
      if (steps[i - 1][hand] && rows > 0) struck[hand] = i - 1;
      if (struck[hand] === undefined || chart.steps[i].bar === chart.steps[i - 1].bar) continue;
      const before = (steps[i - 1].x - steps[struck[hand]].x) * strip.slot;
      const wide = Math.ceil(rowsWidth(nameRows(steps[struck[hand]][hand].names, rows), strip.name));
      const clear = !steps[i][hand] || wide + NAME_CLEAR <= before + gap * strip.slot;
      if (clear) own = Math.max(own, (wide + 2 * NAME_CLEAR - before) / strip.slot);
    }
    return own;
  });
}

test('the key geometry counts white keys from A0 and puts black keys between their neighbours', () => {
  assert.equal(whiteIndex(21), 0);
  assert.equal(whiteIndex(108), PIANO.white - 1);
  assert.equal(whiteIndex(60), 23);
  assert.equal(whiteIndex(61), 23, 'a black key gives the white key below it');
  for (let index = 0; index < PIANO.white; index++) {
    assert.equal(whiteIndex(whiteKey(index)), index);
    assert.equal(isBlackKey(whiteKey(index)), false);
  }
  assert.equal(whiteSpan(60, 72), 8, 'C to the C above is eight white keys');
  assert.equal(whiteSpan(61, 70), 7, 'D flat to B flat needs C to B');

  const keyW = 20;
  for (let midi = 22; midi < 108; midi++) {
    const box = keyBox(midi, 0, keyW, 100);
    if (!box.black) {
      assert.equal(box.x, whiteIndex(midi) * keyW);
      assert.equal(box.w, keyW);
      assert.equal(box.h, 100);
      continue;
    }
    const below = keyBox(midi - 1, 0, keyW, 100);
    const above = keyBox(midi + 1, 0, keyW, 100);
    assert.ok(box.x > below.x && box.x + box.w < above.x + above.w, `black key ${midi} lies between its neighbours`);
    assert.ok(box.x < below.x + below.w && box.x + box.w > above.x, `black key ${midi} lies over the gap`);
    assert.ok(box.h < 100 && box.w < keyW);
    assert.ok(Math.abs(box.centre - (box.x + box.w / 2)) < 1e-9);
  }
  assert.equal(keyBox(60, 23, keyW).x, 0, 'a window that starts on middle C has it at its left edge');
});

test('rehearsal letters run A to Z and on', () => {
  assert.deepEqual([0, 1, 9, 25, 26, 27, 52].map(rehearsalLetter), ['A', 'B', 'J', 'Z', 'AA', 'AB', 'BA']);
});

test('the facts of the chart are those of the song, whichever hands are practised', (t) => {
  // Counted in the MIDI file: the white keys from the lowest to the highest one between two of its markers, and the notes of a hand
  // that begin on one tick.
  for (const hands of HANDS) {
    const facts = chartFacts(charts[hands]);
    assert.deepEqual(facts, { hands, whiteRight: 17, whiteLeft: 23, whiteBoth: 37, chordRight: 4, chordLeft: 4, alone: false });
  }
  t.diagnostic(
    'white keys a section needs at most: right hand 17, left hand 23, both on one keyboard 37; largest chord: 4 keys in either hand',
  );
  const unknown = { hands: 'both', whiteRight: 18, whiteLeft: 20, whiteBoth: 36, chordRight: 4, chordLeft: 3, alone: false };
  assert.deepEqual(chartFacts(null), unknown);

  // A song for one hand: the other one has no share of the page, whether its part is asked for or not.
  const line = (hand) => ({ ppq: 480, notes: [60, 62, 64, 72].map((midi, i) => ({ tick: 480 * i, dur: 400, midi, hand, vel: 80 })) });
  for (const [hand, own, other] of [['R', 'right', 'whiteLeft'], ['L', 'left', 'whiteRight']]) {
    for (const hands of ['both', own]) {
      const facts = chartFacts(buildChart(line(hand), { hands }));
      assert.deepEqual([facts.hands, facts.alone, facts.whiteBoth, facts[other]], [own, true, 8, 1], `${hand}, ${hands}`);
      assert.deepEqual(layoutFor(390, 844, facts).panels.map((panel) => panel.hand), ['B'], 'one keyboard, and not an empty one beside it');
    }
  }
});

test('names follow the key: flats in this song, sharps in a sharp key', () => {
  const { display } = displayOf(charts.both, [390, 844]);
  assert.deepEqual([70, 61, 63, 66, 68, 60].map((midi) => display.names[midi]), ['Bb', 'Db', 'Eb', 'Gb', 'Ab', 'C']);
  const sharp = buildChart({
    ppq: 480,
    key: { tonic: 'E', mode: 'major', accidentals: 4 },
    notes: [
      { tick: 0, dur: 480, midi: 68, hand: 'R', vel: 80 },
      { tick: 480, dur: 480, midi: 66, hand: 'R', vel: 80 },
    ],
  });
  const sharpDisplay = buildDisplay(sharp, layoutFor(390, 844, chartFacts(sharp)));
  assert.deepEqual(sharpDisplay.steps.map((step) => step.R.names), [['G#'], ['F#']]);
  const syllables = buildDisplay(sharp, layoutFor(390, 844, chartFacts(sharp)), { names: 'solfege' });
  assert.deepEqual(syllables.steps.map((step) => step.R.names), [['Sol#'], ['Fa#']]);
});

test('the names the reader chose: every name and every chord in Do Re Mi, and nothing else is another', () => {
  const syllable = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
  const inSyllables = (name) => (syllable[name[0]] ?? name[0]) + name.slice(1);
  for (const chart of [...Object.values(charts), ...moved]) {
    const layout = layoutOf(chart, [390, 844]);
    const letters = buildDisplay(chart, layout);
    const solfege = buildDisplay(chart, layout, { names: 'solfege' });
    const odd = buildDisplay(chart, layout, { names: 'german' });
    assert.deepEqual([odd.naming, odd.names], ['letters', letters.names], 'names nobody has heard of are letters');
    assert.deepEqual([letters.naming, solfege.naming], ['letters', 'solfege'], 'the Display says which names are in it');
    assert.deepEqual(solfege.names, letters.names.map(inSyllables));
    solfege.steps.forEach((step, i) => {
      const other = letters.steps[i];
      for (const hand of ['R', 'L']) {
        assert.deepEqual(step[hand]?.names, other[hand]?.names.map(inSyllables), `step ${i}`);
        assert.deepEqual([step[hand]?.keys, step[hand]?.same, step[hand]?.run], [other[hand]?.keys, other[hand]?.same, other[hand]?.run]);
      }
      const chord = other.chord.split('/').map((part) => part && inSyllables(part)).join('/');
      assert.equal(step.chord, chord, `step ${i}: the root and the bass, and 'N.C.' stays`);
      assert.deepEqual([step.holds, step.context, step.bar, step.section], [other.holds, other.context, other.bar, other.section]);
    });
    assert.deepEqual(solfege.windows, letters.windows, 'the keyboards show the same keys');
  }
  // In plain words, and as the harmony of its first bar has them: D flat with a seventh.
  const { display } = displayOf(charts.both, [390, 844], 'solfege');
  assert.deepEqual([60, 61, 63, 64, 65, 66, 67, 68, 69, 70, 71].map((midi) => display.names[midi]),
    ['Do', 'Reb', 'Mib', 'Mi', 'Fa', 'Solb', 'Sol', 'Lab', 'La', 'Sib', 'Si']);
  assert.equal(display.steps.find((step) => step.bar === 1).chord, 'Reb7', 'a chord symbol in syllables');
});

test('without the names of the chords the harmony is said nowhere; with them it is, unless asked otherwise', () => {
  const layout = layoutOf(charts.both, [390, 844]);
  for (const names of ['letters', 'solfege']) {
    const without = buildDisplay(charts.both, layout, { names, chordNames: false });
    assert.ok(without.steps.every((step) => step.chord === ''), names);
    const shown = buildDisplay(charts.both, layout, { names, chordNames: true });
    assert.deepEqual(buildDisplay(charts.both, layout, { names }).steps, shown.steps);
    assert.ok(shown.steps.filter((step) => step.chord !== '').length > 0.9 * shown.steps.length, names);
    // It is only the names that go: the notes, the axis and the windows stay.
    assert.deepEqual(without.steps.map(({ chord, ...step }) => step), shown.steps.map(({ chord, ...step }) => step));
  }
});

test('over the bars a chord calls its root and its bass what the flags call these keys, however the song is transposed', () => {
  let seen = 0;
  for (let transpose = -12; transpose <= 12; transpose++) {
    const chart = buildChart(song, { transpose });
    for (const names of ['letters', 'solfege']) {
      const { display } = displayOf(chart, [390, 844], names);
      const known = new Set(Object.values(display.names));
      for (const { chord } of display.steps) {
        if (!chord || chord === 'N.C.') continue;
        const [root, bass] = chord.split('/');
        const lead = [...known].find((name) => root.startsWith(name) && !/^[#b]/.test(root.slice(name.length)));
        assert.ok(lead, `${transpose}, ${names}: the root of ${chord} is no name a flag has`);
        assert.ok(!bass || known.has(bass), `${transpose}, ${names}: the bass of ${chord} is no name a flag has`);
        seen += 1;
      }
    }
  }
  assert.ok(seen > 20000, `${seen} chords`);
});

test('sections carry letters A to J and the bars they span, with nothing left out', () => {
  for (const hands of HANDS) {
    const chart = charts[hands];
    const { display } = displayOf(chart, [390, 844]);
    assert.deepEqual(display.sections.map((section) => section.letter).join(''), 'ABCDEFGHIJ');
    assert.deepEqual(display.sections.map((section) => section.name), chart.sections.map((section) => section.name));
    assert.equal(display.bars.length, chart.bars.length);
    let next = 0;
    for (const section of display.sections) {
      assert.equal(section.barFrom, next, `${section.name} starts at the bar after the section before`);
      assert.ok(section.barTo >= section.barFrom);
      assert.equal(display.bars[section.barFrom].number, section.firstBar);
      assert.equal(display.bars[section.barTo].number, section.lastBar);
      next = section.barTo + 1;
    }
    assert.equal(next, display.bars.length);
    // Every step is in exactly one bar's range, and the ranges follow one another.
    let step = 0;
    for (const bar of display.bars) {
      assert.equal(bar.firstStep, step, `bar ${bar.number} starts where the bar before ended`);
      for (let i = bar.firstStep; i <= bar.lastStep; i++) assert.equal(chart.steps[i].bar, bar.number);
      step = bar.lastStep + 1;
    }
    assert.equal(step, chart.steps.length);
  }
});

test('the axis: steps keep their distance up to a beat, longer gaps are shortened, none is closer than a slot', (t) => {
  for (const [hands, chart] of Object.entries(everyChart)) {
    const told = [];
    let longest = 0;
    for (const size of SIZES) {
      const { layout, display } = displayOf(chart, size);
      const cap = layout.strip.gapCap;
      let shortened = 0;
      let bent = 0; // gaps that are not what they should be for the sake of the names of a chord: the next test says which
      assert.equal(display.x.length, chart.steps.length);
      assert.equal(display.x[0], 0);
      for (let i = 1; i < chart.steps.length; i++) {
        const gap = (chart.steps[i].tick - chart.steps[i - 1].tick) / SIXTEENTH;
        const slots = display.x[i] - display.x[i - 1];
        const least = chart.steps[i].bar !== chart.steps[i - 1].bar ? 1.5 : 1;
        assert.ok(slots >= least - 1e-9, `${hands} ${size}: step ${i} is ${slots} slots after the one before`);
        assert.ok(slots <= cap + 1e-9, `${hands} ${size}: step ${i} is ${slots} slots after the one before, cap ${cap}`);
        if (gap <= 4 && gap >= least && gap <= cap && Math.abs(slots - gap) > 1e-9) bent += 1;
        if (gap > 4) assert.ok(slots < gap, `${hands} ${size}: a gap of ${gap} sixteenths is shortened`);
        assert.equal(display.steps[i].x, display.x[i]);
        longest = Math.max(longest, gap);
        if (slots < gap - 1e-9) shortened += 1;
      }
      assert.ok(bent < 0.03 * chart.steps.length, `${hands} ${size}: ${bent} gaps of up to a beat have not their own length`);
      told.push(`${shortened} at ${size.join('x')} (cap ${cap} slots)`);
    }
    t.diagnostic(`${hands}: ${chart.steps.length} steps, longest gap ${longest} sixteenths; shortened gaps: ${told.join(', ')}`);
    if (chart === resting) assert.ok(longest > 32, 'two bars and more in which nothing is struck');
  }
});

test('letters fit into a slot, so that the axis in letters is the plain one, but for a chord at a bar line and one at the edge', (t) => {
  const seen = { gaps: 0, longer: 0, shorter: 0 };
  for (const chart of [...Object.values(everyChart), ...moved]) {
    for (const size of SIZES) {
      const { layout: { strip }, display } = displayOf(chart, size);
      const { x, steps } = display;
      const plain = plainGaps(chart, strip);
      // Whether step i ends at the edge, seen from two steps before it, or from the one before it while that is counted in to.
      const isLast = (i) => {
        if (!steps[i]) return false;
        const left = (from) => (from < 0 ? Infinity : strip.ahead - (x[i] - x[from]) * strip.slot - namesWide(steps[i], strip));
        return Math.min(left(i - 2), left(i - 1) - countLead(strip)) < 1;
      };
      letterGaps(chart, display, strip).forEach((gap, i) => {
        if (i === 0) return;
        const px = (x[i] - x[i - 1] - gap) * strip.slot;
        const what = `${chart.hands} ${size}: step ${i} is ${px} px further from the one before than it should be`;
        assert.ok(Math.abs(px) < 1e-3 || (px < 0 && (isLast(i) || isLast(i + 1))), what);
        seen.gaps += 1;
        if (px < -1e-3) seen.shorter += 1;
        else if (gap > plain[i]) seen.longer += 1;
      });
    }
  }
  assert.ok(seen.longer > 100 && seen.shorter > 0 && seen.longer + seen.shorter < seen.gaps / 50, JSON.stringify(seen));
  t.diagnostic(`not the plain gap, for the names of a chord before a bar line or at the edge of what is in sight: ${JSON.stringify(seen)}`);
});

test('in letters too the two gaps before a chord of four names in one row give way for it, the longer first', () => {
  // A beat and a beat and a half on a phone held upright, where the left hand has one row: the fourth name would be cut by the edge.
  const chart = chartOf({ key: [-5, false], R: 'Db5:24 Db5:24 Db5:24 r:24 Db5:96', L: 'r:48 Gb3+Bb3+Db4+Gb4:48 Db3:96' });
  for (const [size, cut] of Object.entries({ '360x560': true, '360x640': true, '375x553': true, '390x664': false, '844x390': false })) {
    const { layout: { strip }, display } = displayOf(chart, size.split('x').map(Number));
    const plain = plainGaps(chart, strip);
    const right = (gaps) => (gaps[1] + gaps[2]) * strip.slot + namesWide(display.steps[2], strip);
    assert.equal(right(plain) > strip.ahead, cut, `${size}: the case is not here any more`);
    const gaps = Array.from(display.x, (x, i) => (i ? x - display.x[i - 1] : 0));
    assert.ok(right(gaps) <= strip.ahead, `${size}: the second step ahead ends ${right(gaps) - strip.ahead} px behind the edge`);
    if (!cut) assert.deepEqual([gaps[1], gaps[2]], [plain[1], plain[2]], `${size}: nothing gives way where all is in sight`);
  }
});

test('in Do Re Mi wide names push what follows, by as much as they need and no more', (t) => {
  const near = 1e-3; // px: the axis leaves a hair more than is needed, so that rounding to whole px takes nothing away
  const longer = []; // how much longer the whole song is than with names that fit
  const did = { sixteenths: 0, pushed: 0, chords: 0, lines: 0 };
  for (const chart of [...Object.values(everyChart), ...moved]) {
    for (const size of SIZES) {
      const { layout, display } = displayOf(chart, size, 'solfege');
      const { strip } = layout;
      const { steps } = display;
      const plain = plainGaps(chart, strip);
      const air = Math.max(NAME_CLEAR, Math.round(strip.name / 4));
      const rows = { R: strip.laneR.rows, L: strip.laneL.rows };
      // The px a strike takes with a name to a row (and a px for the pips of the keys that have no row then), and with all
      // its names, several to a row.
      const one = (hand, i) => {
        const view = steps[i][hand];
        if (!view || rows[hand] < 1) return 0;
        return Math.ceil(Math.max(...view.names.map(nameWidth)) * strip.name) + (view.names.length > rows[hand] ? 1 : 0);
      };
      const all = (hand, i) => Math.ceil(rowsWidth(nameRows(steps[i][hand].names, rows[hand]), strip.name));
      const struck = {};
      for (let i = 1; i < steps.length; i++) {
        const where = `${chart.hands} ${size} step ${i}, after ${steps[i - 1].R?.names} over ${steps[i - 1].L?.names}`;
        const px = (display.x[i] - display.x[i - 1]) * strip.slot;
        const drawn = Math.round(display.x[i] * strip.slot) - Math.round(display.x[i - 1] * strip.slot); // the strip stands on whole px
        const barLine = chart.steps[i].bar !== chart.steps[i - 1].bar;
        for (const hand of ['R', 'L']) if (steps[i - 1][hand] && rows[hand] > 0) struck[hand] = i - 1;
        // What cannot be done without: air between a name and the next strike of its hand, more where a bar line passes there.
        const need = Math.max(
          ...['R', 'L'].map((hand) => (steps[i][hand] ? one(hand, i - 1) + air : 0)),
          barLine ? Math.max(one('R', i - 1), one('L', i - 1)) + 2 * NAME_CLEAR : 0,
        );
        assert.ok(px >= need - near && drawn >= need, `${where}: ${px} px, drawn as ${drawn}, ${need} are needed`);
        // What it may be more: room for all the names of a chord, before a bar line and before the next strike of its hand,
        // there by a third of the way at the most. Where both hands ask for it, the one that wants more has it, not one after the other.
        const own = Math.max(plain[i] * strip.slot, need);
        let most = own;
        for (const hand of ['R', 'L']) {
          const from = struck[hand];
          if (from === undefined || !(barLine || steps[i][hand])) continue;
          const before = (display.x[i - 1] - display.x[from]) * strip.slot;
          const clear = chart.steps[i].bar !== chart.steps[from].bar ? 2 * NAME_CLEAR : air;
          most = Math.max(most, Math.min(all(hand, from) + clear - before, barLine ? Infinity : own + (before + own) / 3));
        }
        assert.ok(px <= most + near, `${where}: ${px} px, ${most} would do`);
        if (px > own + near) did[barLine ? 'lines' : 'chords'] += 1;
        if (plain[i] !== 1) continue;
        did.sixteenths += 1;
        if (px > strip.slot + near) did.pushed += 1;
      }
      longer.push(display.x[steps.length - 1] / plain.reduce((sum, gap) => sum + gap, 0) - 1);
    }
  }
  // The line at the end of the song keeps clear of the last name, however short its note is.
  const short = buildChart({ ppq: 480, key: { tonic: 'Db', mode: 'major' }, notes: [{ tick: 0, dur: 60, midi: 66, hand: 'R', vel: 80 }] });
  const { layout: { strip }, display: { length, steps: [only] } } = displayOf(short, [390, 844], 'solfege');
  assert.deepEqual(only.R.names, ['Solb']);
  assert.ok((length - only.x) * strip.slot >= only.width * strip.name + NAME_CLEAR, `the song ends ${length} slots after its last strike`);
  assert.ok(did.pushed > 0 && did.pushed < did.sixteenths && did.chords > 100 && did.lines > 100, JSON.stringify(did));
  assert.ok(Math.max(...longer) < 0.2, `the song is up to ${(100 * Math.max(...longer)).toFixed(0)}% longer than in letters`);
  t.diagnostic(
    `sixteenths longer than a slot, for a name before them: ${((100 * did.pushed) / did.sixteenths).toFixed(0)}%; gaps longer for all the `
      + `names of a chord: ${did.chords}, at a bar line ${did.lines}; the whole song is longer by ${(100 * median(longer)).toFixed(0)}% `
      + `(median), at most ${(100 * Math.max(...longer)).toFixed(0)}%`,
  );
});

test('the names of a run stand apart by the same share of their size on every screen, in Do Re Mi as in letters', (t) => {
  for (const size of [...SIZES, [1200, 608], [1920, 1080]]) {
    const told = [];
    for (const names of ['letters', 'solfege']) {
      let least = Infinity; // px, of what is free after a name, as a share of its size
      for (const chart of [...Object.values(everyChart), ...moved]) {
        const { layout: { strip }, display: { steps, x } } = displayOf(chart, size, names);
        // In letters what the slot leaves free by itself: a fifth, after A sharp, the widest. In syllables a quarter.
        const need = Math.max(NAME_CLEAR, Math.round(strip.name / (names === 'letters' ? 5 : 4)));
        for (let i = 1; i < steps.length; i++) {
          for (const [hand, { rows }] of [['R', strip.laneR], ['L', strip.laneL]]) {
            const [before, view] = [steps[i - 1][hand], steps[i][hand]];
            if (!before || !view || before.names.length > rows) continue;
            const free = Math.round(x[i] * strip.slot) - Math.round(x[i - 1] * strip.slot)
              - Math.ceil(Math.max(...before.names.map(nameWidth)) * strip.name);
            assert.ok(free >= need, `${size} ${chart.hands}: ${free} px between ${before.names} and ${view.names}, ${strip.name} px large`);
            least = Math.min(least, free / strip.name);
          }
        }
      }
      told.push(`${least.toFixed(2)} in ${names}`);
    }
    t.diagnostic(`${size.join('x')}: the least gap between two names as a share of their size: ${told.join(', ')}`);
  }
});

test('room for the names of a chord comes before the air after them', () => {
  // The left hand alone on a phone on its side: two rows for three names, two of them long, and a third more of the way to the next
  // strike is enough for them, but not for a quarter of their size after them as well.
  const { layout: { strip }, display: { steps, x } } = displayOf(charts.left, [844, 390], 'solfege');
  const free = steps.flatMap(({ L: view }, i) => {
    if (view.names.join(' ') !== 'Solb Lab Do' || i + 1 === steps.length || steps[i + 1].bar !== steps[i].bar) return [];
    return [(x[i + 1] - x[i]) * strip.slot - Math.ceil(rowsWidth(nameRows(view.names, strip.laneL.rows), strip.name))];
  });
  assert.equal(strip.laneL.rows, 2);
  assert.ok(free.length > 5 && Math.min(...free) >= NAME_CLEAR, `px after the names of the chord: ${free}`);
  assert.ok(Math.min(...free) < Math.round(strip.name / 4), 'the case is not here any more: find another');
});

test('the rows of a strike: a name to a row while the lane has them, then several, the lowest row filled first', () => {
  assert.deepEqual(nameRows(['Bb'], 3), [['Bb']]);
  assert.deepEqual(nameRows(['Bb', 'Db', 'F'], 3), [['F'], ['Db'], ['Bb']]);
  assert.deepEqual(nameRows(['Bb', 'Db', 'F'], 2), [['F'], ['Bb', 'Db']]);
  assert.deepEqual(nameRows(['Sib', 'Reb', 'Fa', 'Lab'], 1), [['Sib', 'Reb', 'Fa', 'Lab']]);
  const size = 25;
  assert.equal(rowsWidth([['Fa']], size), nameWidth('Fa') * size);
  assert.equal(rowsWidth(nameRows(['Bb', 'Db', 'F'], 2), size), (nameWidth('Bb') + nameWidth('Db')) * size + Math.round(NAME_GAP * size));
});

test('xAt puts every step at its place and runs evenly between steps', () => {
  for (const chart of Object.values(everyChart)) {
    const { display } = displayOf(chart, [390, 844]);
    const xAtTick = (tick) => display.xAt(chart.tickToTime(tick));
    for (const step of chart.steps) {
      assert.ok(Math.abs(display.xAt(step.time) - display.x[step.index]) < 1e-6, `step ${step.index}`);
    }
    let before = -Infinity;
    for (let time = -2; time < chart.duration + 2; time += 0.05) {
      const x = display.xAt(time);
      assert.ok(x >= before - 1e-9, `xAt goes back at ${time}`);
      before = x;
    }
    for (let i = 1; i < chart.steps.length; i += 37) {
      const a = chart.steps[i - 1];
      const b = chart.steps[i];
      const middle = xAtTick((a.tick + b.tick) / 2);
      assert.ok(Math.abs(middle - (display.x[i - 1] + display.x[i]) / 2) < 1e-6, 'half way in time is half way on the axis');
    }
    // Before the first step and after the last the axis goes on, a slot to a sixteenth, as far as the cap.
    assert.ok(Math.abs(xAtTick(chart.steps[0].tick - SIXTEENTH) - (display.x[0] - 1)) < 1e-6);
    assert.ok(display.length >= display.x[display.x.length - 1]);
  }
});

test('bar lines stand at their downbeats and beat lines between them', () => {
  assert.equal(resting.bars.filter(({ number }) => !resting.steps.some((step) => step.bar === number)).length, 2, 'bars without a step');
  for (const chart of Object.values(everyChart)) {
    const { display } = displayOf(chart, [390, 844]);
    let before = -Infinity;
    for (const bar of display.bars) {
      assert.ok(bar.x >= before, `bar ${bar.number}`);
      before = bar.x;
      if (bar.firstStep <= bar.lastStep && chart.steps[bar.firstStep].tick === bar.tick) {
        assert.ok(Math.abs(bar.x - display.x[bar.firstStep]) < 1e-9);
      }
    }
    // Between two bar lines the beats of that bar but the first, in order.
    let next = 0;
    chart.bars.forEach((bar, i) => {
      const inside = display.beats.slice(next, next + bar.num - 1).map((beat) => beat.x);
      const until = i + 1 < display.bars.length ? display.bars[i + 1].x : Infinity;
      const marks = [display.bars[i].x, ...inside, until];
      for (let k = 1; k < marks.length; k++) assert.ok(marks[k] >= marks[k - 1] - 1e-9, `bar ${bar.number}: ${marks.join(', ')}`);
      next += bar.num - 1;
    });
    assert.equal(display.beats.length, next);
  }
});

test('a bar whose first beat was struck a little before its line begins with that beat', () => {
  // Six bars of 4/4 at 120 BPM as somebody plays them: nothing quite on the grid, and all first beats but one 30 ms early.
  const late = [-29, 11, -7, 17];
  const notes = Array.from({ length: 24 }, (_, i) => (
    { tick: 480 * i + (i ? late[i % 4] : 5), dur: 400, midi: 60 + (i % 5), hand: 'R', vel: 80 }
  ));
  const chart = buildChart({ ppq: 480, notes });
  const { display } = displayOf(chart, [390, 844]);
  assert.deepEqual(display.bars.map(({ firstStep, lastStep }) => [firstStep, lastStep]), [0, 1, 2, 3, 4, 5].map((k) => [4 * k, 4 * k + 3]));
  display.bars.forEach((bar, i) => {
    const first = display.x[bar.firstStep];
    if (i) assert.deepEqual([chart.steps[bar.firstStep].tick < bar.tick, bar.x], [true, first], `bar ${bar.number}`);
    else assert.ok(bar.x < first, 'one that was struck late stands behind the line');
  });
});

test('in Do Re Mi too two whole steps are in sight, chords with several names side by side among them', (t) => {
  for (const chart of [...Object.values(everyChart), ...moved]) {
    for (const size of SIZES) {
      const { layout, display } = displayOf(chart, size, 'solfege');
      const { strip } = layout;
      for (let i = 0; i < chart.steps.length; i++) {
        const ahead = stepsAhead(display, strip, i);
        assert.ok(ahead >= Math.min(2, chart.steps.length - 1 - i), `${chart.hands} ${size}: only ${ahead} whole steps ahead of step ${i}`);
        // While play is counted in the strip stands a beat further back: the step after the one it starts at is in sight then too.
        const next = display.steps[i + 1];
        const ends = next ? countLead(strip) + (next.x - display.x[i]) * strip.slot + namesWide(next, strip) : 0;
        assert.ok(ends <= strip.ahead, `${chart.hands} ${size}: step ${i + 1} is cut off by ${ends - strip.ahead} px, counted in to ${i}`);
      }
    }
  }
  // What the longer names cost: beats in sight, the median over the steps of both hands. It counts in sixteenths, and in this song
  // every other strike of a hand is a chord of three names and more: on the smallest phone two sixteenths of nine are lost.
  const beats = (size, names) => {
    const { layout, display } = displayOf(charts.both, size, names);
    const { steps } = charts.both;
    return median(steps.slice(0, -2).map((step, i) => (steps[i + stepsAhead(display, layout.strip, i)].tick - step.tick) / PPQ));
  };
  for (const size of [...SIZES, [1200, 608], [1920, 1080]]) {
    const [letters, solfege] = [beats(size, 'letters'), beats(size, 'solfege')];
    t.diagnostic(`${size.join('x')}: ${letters.toFixed(2)} beats ahead in letters, ${solfege.toFixed(2)} in Do Re Mi`);
    assert.ok(solfege >= 0.75 * letters, `${size}: ${letters} beats ahead in letters, ${solfege} in Do Re Mi`);
  }
});

test('a phone always has two whole steps in sight ahead of the one that is due', (t) => {
  // One chord of the left hand is an exception on the narrowest phones: it has four names in the one row there is for them, and comes
  // after two gaps of a beat, which leave room for two names.
  const beyond = (chart, strip, step) => (
    strip.w === 360 && strip.laneL.rows === 1 && chart.steps[step].bar === 56 && chart.steps[step + 2].notes.length === 5
  );
  for (const [hands, chart] of Object.entries(everyChart)) {
    for (const size of SIZES) {
      const { layout, display } = displayOf(chart, size);
      const counts = [];
      const beats = [];
      for (let i = 0; i < chart.steps.length; i++) {
        const ahead = stepsAhead(display, layout.strip, i);
        const left = chart.steps.length - 1 - i;
        const least = left > 1 && beyond(chart, layout.strip, i) ? 1 : 2;
        assert.ok(ahead >= Math.min(least, left), `${hands} ${size}: only ${ahead} whole steps ahead of step ${i}`);
        if (left >= 2) {
          counts.push(ahead);
          beats.push((chart.steps[i + ahead].tick - chart.steps[i].tick) / PPQ);
        }
      }
      const wholeBar = beats.filter((value) => value >= 4).length / beats.length;
      if (
        (size[0] === 360 && size[1] === 640)
        || (size[0] === 390 && size[1] === 844)
        || (size[0] === 844 && size[1] === 390)
        || size[0] === 1440
      ) {
        t.diagnostic(
          `${hands} at ${size.join('x')}: now-line at ${layout.strip.nowX} px of ${layout.strip.w}, ${layout.strip.slot} px a sixteenth; `
            + `whole steps ahead: least ${Math.min(...counts)}, median ${median(counts)}; beats ahead: least `
            + `${Math.min(...beats).toFixed(2)}, median ${median(beats).toFixed(2)}; a whole bar or more in sight at `
            + `${(wholeBar * 100).toFixed(0)}% of the steps`,
        );
      }
      // The now-line stays near the left: at most a quarter of the way along.
      assert.ok(layout.strip.nowX <= 0.25 * layout.strip.w, `${size}: now-line at ${layout.strip.nowX} of ${layout.strip.w}`);
    }
  }
});

test('a key is held only while a finger should be on it', (t) => {
  for (const [hands, chart] of Object.entries(everyChart)) {
    const { display } = displayOf(chart, [390, 844]);
    let heldSteps = 0;
    let heldKeys = 0;
    let pedalOnly = 0;
    chart.steps.forEach((step, i) => {
      // By the book: of every key, the last strike before this step; held if written to last more than a
      // 32nd note past this step and not struck again here.
      const lastStrike = new Map();
      for (let j = 0; j < i; j++) {
        for (const note of chart.steps[j].notes) lastStrike.set(note.midi, note);
      }
      const struck = new Set(step.notes.map((note) => note.midi));
      const expected = { R: [], L: [] };
      for (const [midi, note] of lastStrike) {
        if (!struck.has(midi) && note.tick + note.dur > step.tick + PPQ / 8) expected[note.hand].push(midi);
      }
      expected.R.sort((a, b) => a - b);
      expected.L.sort((a, b) => a - b);
      const view = display.steps[i];
      assert.deepEqual(view.holds, expected, `${hands}: holds at step ${i}`);
      const all = [...view.holds.R, ...view.holds.L];
      for (const midi of all) {
        assert.ok(step.held.includes(midi), `${hands}: step ${i} holds ${midi}, which the chart does not say is sounding`);
      }
      if (all.length) heldSteps += 1;
      heldKeys += all.length;
      pedalOnly += step.held.filter((midi) => !all.includes(midi)).length;
    });
    t.diagnostic(
      `${hands}: ${heldSteps} of ${chart.steps.length} steps have a key held by a finger (${heldKeys} held keys in all); ${pedalOnly} keys `
        + 'that only ring in the pedal are not drawn',
    );
  }
});

test('every strike names its fingers in the order of its keys, and every held key the finger that is on it', (t) => {
  // A song that is too long for fingers has a chart like this one: every finger is 0.
  const bare = {
    ...charts.both, fingered: false,
    steps: charts.both.steps.map((step) => ({ ...step, notes: step.notes.map((note) => ({ ...note, finger: 0 })) })),
  };
  for (const [hands, chart] of Object.entries({ ...everyChart, 'both, without fingers': bare })) {
    const { display } = displayOf(chart, [390, 844]);
    const onKey = new Map(); // key -> the finger that struck it last
    const seen = { struck: 0, held: 0 };
    chart.steps.forEach(({ notes }, i) => {
      const view = display.steps[i];
      const where = `${hands}: step ${i}`;
      for (const hand of ['R', 'L']) {
        const own = notes.filter((note) => note.hand === hand);
        assert.deepEqual(view[hand] ? view[hand].fingers : [], own.map(({ finger }) => finger), where);
      }
      const held = [...view.holds.R, ...view.holds.L];
      assert.deepEqual(view.holdFingers, Object.fromEntries(held.map((midi) => [midi, onKey.get(midi)])), where);
      for (const { midi, finger } of notes) onKey.set(midi, finger);
      seen.struck += notes.filter(({ finger }) => finger > 0).length;
      seen.held += Object.values(view.holdFingers).filter((finger) => finger > 0).length;
    });
    assert.ok(chart.fingered ? seen.struck > 1000 && seen.held > 0 : !seen.struck && !seen.held, `${hands}: ${JSON.stringify(seen)}`);
    t.diagnostic(`${hands}: ${seen.struck} keys struck and ${seen.held} held with a finger`);
  }
});

test('"the same again" and the repeat count are said of one hand striking the very same keys', (t) => {
  // No key of the song comes more than four times in a row, and none goes on over a bar line. Here one does, struck at these beats:
  // over the first line, once more after a rest of two beats, begun anew after a longer one, and begun anew with the second part.
  const beats = [0, 1, 2, 3, 4, 5, 7, 9.5, 10, 11, 12, 13];
  const repeats = buildChart({
    ppq: PPQ,
    sections: [{ label: 'One', tick: 0 }, { label: 'Two', tick: 12 * PPQ }],
    notes: beats.map((beat) => ({ tick: beat * PPQ, dur: PPQ / 2, midi: 60, hand: 'R', vel: 80 })),
  });
  const again = displayOf(repeats, [390, 844]).display.steps.map(({ R }) => `${R.run.index + 1} of ${R.run.length}${R.same ? ' /' : ''}`);
  assert.deepEqual(again, [
    '1 of 7', '2 of 7 /', '3 of 7 /', '4 of 7 /', '5 of 7', '6 of 7 /', '7 of 7 /', '1 of 3', '2 of 3 /', '3 of 3 /', '1 of 2', '2 of 2 /',
  ]);

  for (const [hands, chart] of Object.entries(everyChart)) {
    const { display } = displayOf(chart, [390, 844]);
    const stats = { slashes: 0, runs: 0, longest: 0 };
    for (const hand of ['R', 'L']) {
      let before = null;
      for (const view of display.steps) {
        const now = view[hand];
        if (!now) continue;
        const step = chart.steps[view.index];
        assert.deepEqual(now.keys, step.notes.filter((note) => note.hand === hand).map((note) => note.midi));
        assert.equal(now.names.length, now.keys.length);
        const again =
          before !== null &&
          before.step.section === step.section &&
          step.tick - before.step.tick <= 2 * PPQ &&
          before.view.keys.join() === now.keys.join();
        assert.equal(now.same, again && before.step.bar === step.bar, `${hands} ${hand}: slash at step ${view.index}`);
        if (again) {
          assert.equal(now.run.index, before.view.run.index + 1);
          assert.equal(now.run.length, before.view.run.length);
        } else {
          assert.equal(now.run.index, 0);
          if (before) assert.equal(before.view.run.index, before.view.run.length - 1, 'the run before ended with its last strike');
        }
        assert.ok(now.run.index < now.run.length);
        if (now.same) stats.slashes += 1;
        if (now.run.index === 0 && now.run.length > 1) stats.runs += 1;
        stats.longest = Math.max(stats.longest, now.run.length);
        assert.ok(now.holdTo >= view.x, 'a hold bar never ends before its step');
        before = { step, view: now };
      }
    }
    t.diagnostic(
      `${hands}: ${stats.slashes} strikes written as a slash, ${stats.runs} runs of the same keys, the longest ${stats.longest} strikes`,
    );
  }
});

test('the other hand is context: what it has down at each step, and its strikes for the strip', (t) => {
  const both = displayOf(charts.both, [390, 844]).display;
  assert.ok(both.steps.every((step) => step.context.length === 0));
  assert.equal(both.contextStrikes.length, 0);
  for (const hands of ['right', 'left']) {
    const chart = charts[hands];
    const { display } = displayOf(chart, [390, 844]);
    const other = hands === 'right' ? 'L' : 'R';
    let withContext = 0;
    chart.steps.forEach((step, i) => {
      const expected = new Set();
      for (const note of chart.context) {
        if (note.tick <= step.tick + PPQ / 16 && note.tick + note.dur > step.tick + PPQ / 8) expected.add(note.midi);
      }
      assert.deepEqual(display.steps[i].context, [...expected].sort((a, b) => a - b), `${hands}: context at step ${i}`);
      assert.equal(display.steps[i][other], null, 'the other hand never has a strike of its own in a step');
      if (expected.size) withContext += 1;
    });
    for (const strike of display.contextStrikes) {
      assert.equal(strike.hand, other);
      assert.ok(strike.holdTo >= strike.x);
    }
    assert.equal(
      display.contextStrikes.reduce((all, strike) => all + strike.keys.length, 0), chart.context.length,
      'every note of the other hand is in one strike',
    );
    t.diagnostic(
      `${hands}: the other hand has a key down at ${withContext} of ${chart.steps.length} steps; ${display.contextStrikes.length} strikes `
        + 'of it for the strip',
    );
  }
});

test('key windows hold for a whole section wherever it fits, and move only while the hand rests', (t) => {
  const outside = new Set(); // the keys that had no room
  for (const hands of HANDS) {
    const chart = charts[hands];
    const lines = [];
    for (const size of SIZES) {
      const { layout, display } = displayOf(chart, size);
      assert.equal(display.windows.length, layout.panels.length);
      const told = [];
      display.windows.forEach((plan, p) => {
        const panel = layout.panels[p];
        assert.equal(plan.at.length, chart.steps.length);
        assert.ok(plan.list.length >= 1);
        for (const window of plan.list) {
          assert.equal(window.count, panel.white);
          assert.ok(window.low >= 0 && window.low + window.count <= PIANO.white, 'a window stays on the piano');
        }
        const shows = (hand) => panel.hand === 'B' || panel.hand === hand;
        const moves = changesOf(plan.at);
        for (const i of moves) {
          for (const hand of ['R', 'L']) {
            if (shows(hand)) {
              assert.deepEqual(display.steps[i].holds[hand], [], `${hands} ${size}: the window moves under a finger at step ${i}`);
            }
          }
        }

        // Every key the panel has to show at a step lies wholly inside the window of that step. Of a step that is wider than the
        // window the highest does, which is where the tune is, and every one that has room beside it.
        const otherHand = hands === 'right' ? 'L' : 'R';
        const neededAt = (i) => {
          const view = display.steps[i];
          const keys = [];
          for (const hand of ['R', 'L']) {
            if (!shows(hand)) continue;
            if (view[hand]) keys.push(...view[hand].keys);
            keys.push(...view.holds[hand]);
          }
          if (hands !== 'both' && shows(otherHand)) keys.push(...view.context);
          return keys;
        };
        const width = panel.white * panel.keyW;
        for (let i = 0; i < chart.steps.length; i++) {
          const window = plan.list[plan.at[i]];
          const needed = neededAt(i);
          for (const midi of needed) {
            const box = keyBox(midi, window.low, panel.keyW);
            if (box.x >= -1e-6 && box.x + box.w <= width + 1e-6) continue;
            assert.ok(
              whiteSpan(midi, Math.max(...needed)) > panel.white,
              `${hands} ${size} panel ${panel.hand}: key ${midi} of step ${i} is outside its window`,
            );
            outside.add(midi);
          }
        }

        // A section that fits is shown in one window from its first key to its last.
        let fitting = 0;
        for (const section of chart.sections) {
          let low = Infinity;
          let high = -Infinity;
          const used = new Set();
          for (let i = section.firstStep; i <= section.lastStep; i++) {
            const keys = neededAt(i);
            if (!keys.length) continue;
            low = Math.min(low, ...keys);
            high = Math.max(high, ...keys);
            used.add(plan.at[i]);
          }
          if (low > high || whiteSpan(low, high) > panel.white) continue;
          fitting += 1;
          assert.equal(used.size, 1, `${hands} ${size} panel ${panel.hand}: ${section.name} fits the window and yet it moves`);
        }
        const name = `${panel.hand}${panel.context ? ' (context)' : ''} ${panel.white} keys of ${panel.keyW.toFixed(1)} px`;
        told.push(`${name}: ${moves.length} moves, ${fitting}/10 sections in one window`);
      });
      lines.push(`${size.join('x')} ${layout.arrangement}: ${told.join('; ')}`);
    }
    for (const line of lines) t.diagnostic(`${hands} ${line}`);
  }
  // The chord that ends the trio goes from the lowest key of the song up over five octaves: 37 white keys, and a phone on its side has 36.
  assert.deepEqual([...outside], [30]);
});

test('a window that must move inside a section does so where the hand has rested longest', () => {
  // One hand and one section, from places three octaves apart: eight strikes low down, eight in the middle, which one
  // window shows with either, and eight high up. The window moves once, in the one rest of any length. (The left hand has
  // a single note, so that each hand has a keyboard.)
  const strike = (tick, midi) => ({ tick, dur: 200, midi, hand: 'R', vel: 80 });
  for (const rest of [8, 11, 13, 16]) {
    const notes = [48, 66, 84].flatMap((low, place) => Array.from({ length: 8 }, (_, i) => {
      const index = 8 * place + i;
      return strike(240 * index + (index >= rest ? 1920 : 0), low + (i % 5));
    }));
    const chart = buildChart({ ppq: 480, notes: [{ ...strike(0, 40), hand: 'L' }, ...notes] }, { hands: 'right' });
    const layout = layoutFor(360, 640, chartFacts(chart));
    const plan = buildDisplay(chart, layout).windows[0];
    const { white } = layout.panels[0];
    assert.equal(layout.panels[0].hand, 'R');
    assert.ok(
      whiteSpan(48, 88) > white && whiteSpan(48, 70) <= white && whiteSpan(66, 88) <= white, 'the section is wider than the window',
    );
    assert.deepEqual(changesOf(plan.at), [rest]);
  }
});

test('a long section is planned in a time that grows with its length, not with the square of it', (t) => {
  // Everything within one window but the last strike, five octaves up: a stretch may start at every step before it.
  const long = (steps) => {
    const notes = Array.from({ length: steps }, (_, i) => ({ tick: 240 * i, dur: 200, midi: 36 + (i % 12), hand: 'L', vel: 80 }));
    notes.push({ tick: 240 * steps, dur: 200, midi: 96, hand: 'L', vel: 80 });
    const chart = buildChart({ ppq: 480, notes, sections: [{ label: 'All of it', tick: 0 }] });
    const layout = layoutFor(390, 844, chartFacts(chart));
    const times = Array.from({ length: 5 }, () => {
      const before = process.cpuUsage();
      const display = buildDisplay(chart, layout);
      const used = process.cpuUsage(before);
      assert.deepEqual(changesOf(display.windows.find((plan) => plan.list.length > 1).at), [steps]);
      return (used.user + used.system) / 1000;
    });
    return Math.min(...times);
  };
  const short = long(2500);
  const four = long(10000);
  t.diagnostic(
    `buildDisplay for one section of 2501 steps: ${short.toFixed(1)} ms of the processor, of 10001 steps: ${four.toFixed(1)} ms`,
  );
  assert.ok(four < 8 * Math.max(short, 2), `four times the steps took ${(four / short).toFixed(1)} times as long`);
});

test('a chart without steps still gives every panel a window', () => {
  const empty = buildChart({ ppq: 480, notes: [{ tick: 0, dur: 480, midi: 60, hand: 'R', vel: 80 }] }, { hands: 'left' });
  assert.equal(empty.steps.length, 0);
  const layout = layoutFor(390, 844, chartFacts(empty));
  const display = buildDisplay(empty, layout);
  assert.equal(display.steps.length, 0);
  assert.equal(display.windows.length, layout.panels.length);
  for (const plan of display.windows) assert.ok(plan.list.length >= 1);
  assert.equal(display.xAt(1) > display.xAt(0), true);
});

test('the display is made from the chart alone, the same every time, and leaves the chart as it was', (t) => {
  const chart = charts.both;
  const before = JSON.stringify(chart.steps);
  const layout = layoutOf(chart, [390, 844]);
  const started = performance.now();
  const first = buildDisplay(chart, layout);
  const elapsed = performance.now() - started;
  const second = buildDisplay(chart, layout);
  assert.equal(JSON.stringify(chart.steps), before);
  assert.deepEqual(first.steps, second.steps);
  assert.deepEqual(first.windows, second.windows);
  assert.equal(displayKey(layout), displayKey(layoutOf(chart, [390, 844])));
  assert.notEqual(displayKey(layout), displayKey(layoutOf(chart, [1440, 900])));
  // The names and the runs are worked out once for a chart and a naming, whatever the layout and however often it is asked.
  const wide = layoutOf(chart, [1440, 900]);
  const solfege = buildDisplay(chart, layout, { names: 'solfege' });
  assert.equal(buildDisplay(chart, wide).names, first.names);
  assert.equal(buildDisplay(chart, wide, { names: 'solfege', chordNames: false }).names, solfege.names);
  assert.notEqual(solfege.names, first.names);
  t.diagnostic(`buildDisplay for ${chart.steps.length} steps: ${elapsed.toFixed(1)} ms`);
});

test('a Display may be kept for every layout with the same key: what the axis and the windows depend on is in it', () => {
  // Phones a px wider and a few px higher than one another, where the left hand alone has its chords side by side.
  let shared = 0;
  const different = new Set();
  for (const chart of [charts.both, charts.left]) {
    const kept = new Map();
    for (let height = 560; height <= 760; height += 20) {
      for (const width of [360, 361, 362, 390, 391]) {
        const layout = layoutOf(chart, [width, height], 'solfege');
        const { x, length, windows } = buildDisplay(chart, layout, { names: 'solfege' });
        const key = displayKey(layout);
        if (kept.has(key)) shared += 1;
        else kept.set(key, { x, length, windows });
        assert.deepEqual({ x, length, windows }, kept.get(key), `${chart.hands} ${width}x${height}: ${key}`);
        different.add(x.join());
      }
    }
  }
  assert.ok(shared > 10 && different.size > 10, `${different.size} axes, and ${shared} layouts that share one`);
});

test('with a sheet of music for the strip the display says the same of every step, on an axis that no name widens', () => {
  const chart = charts.both;
  const staves = { score: 'staff', staff: scoreFacts(chart), scoreFor };
  for (const names of ['letters', 'solfege']) {
    const facts = { ...chartFacts(chart), names };
    const layouts = { strip: layoutFor(390, 844, facts), score: layoutFor(390, 844, { ...facts, ...staves }) };
    assert.ok(layouts.strip.strip && !layouts.strip.score && layouts.score.score && !layouts.score.strip);
    const { strip, score } = Object.fromEntries(
      Object.entries(layouts).map(([part, layout]) => [part, buildDisplay(chart, layout, { names, chordNames: false })]),
    );
    // Everything but where it stands in the strip: x, and how far a held key reaches there.
    const said = ({ x, R, L, ...step }) => ({ ...step, hands: [R, L].map((view) => view && { ...view, holdTo: null }) });
    assert.deepEqual(score.steps.map(said), strip.steps.map(said), names);
    assert.deepEqual(score.windows.map((plan) => plan.at.length), layouts.score.panels.map(() => chart.steps.length));
    let x = 0;
    plainGaps(chart, { gapCap: 8 }).forEach((gap, i) => {
      x += gap;
      assert.equal(score.x[i], x, `${names}: step ${i}`);
    });
  }
  // It is kept from one sheet to another as long as the keyboards have the same keys, and never taken for that of a strip.
  const keyOf = (width, height, more = staves) => displayKey(layoutFor(width, height, { ...chartFacts(chart), ...more }));
  assert.equal(keyOf(390, 844), keyOf(390, 848));
  assert.equal(keyOf(360, 640), keyOf(390, 664), 'without keyboards every sheet has the same');
  assert.notEqual(keyOf(390, 844), keyOf(360, 640));
  assert.notEqual(keyOf(390, 844), keyOf(390, 844, {}));
});

test('the letter rows of a computer keyboard: white keys on two rows, the black ones above them, moved by octaves', () => {
  const bottom = ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'];
  const top = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight'];
  const C3 = whiteIndex(48);
  const keys = letterKeys(0, [C3, C3 + 7]);
  const played = (codes) => codes.map((code) => keys.byCode.get(code));
  assert.equal(keys.shift, 0);
  // White keys only, in order: C3 to E4 on the bottom row, C4 to G5 on the top one.
  assert.deepEqual(played(bottom), [48, 50, 52, 53, 55, 57, 59, 60, 62, 64]);
  assert.deepEqual(played(top), [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79]);
  // The row above each has the black keys, each over the gap it lies in on a piano; where there is no black key, nothing.
  assert.deepEqual(played(['KeyS', 'KeyD', 'KeyG', 'KeyH', 'KeyJ', 'KeyL', 'Semicolon']), [49, 51, 54, 56, 58, 61, 63]);
  assert.deepEqual(played(['Digit2', 'Digit3', 'Digit5', 'Digit6', 'Digit7', 'Digit9', 'Digit0']), [61, 63, 66, 68, 70, 73, 75]);
  assert.deepEqual(played(['KeyA', 'KeyF', 'KeyK', 'Quote', 'Digit1', 'Digit4', 'Digit8']), new Array(7).fill(undefined));
  // The two keys that move the rows play nothing.
  assert.deepEqual(played(['Minus', 'Equal']), [undefined, undefined]);
  // Each key carries the character of a key that plays it; where both rows reach it, the top row's.
  assert.deepEqual([keys.low, keys.high], [48, 79]);
  const written = [48, 49, 59, 60, 61, 77].map((midi) => keys.byMidi.get(midi));
  assert.deepEqual(written, ['Z', 'S', 'M', 'Q', '2', '[']);
  // What is printed on another keyboard, as far as it is known: the places stay, the characters are its own.
  const german = letterKeys(0, [C3, C3 + 7], new Map([['KeyZ', 'Y'], ['KeyY', 'Z'], ['BracketLeft', '\u00dc']]));
  assert.deepEqual([...german.byCode], [...keys.byCode]);
  assert.deepEqual([48, 50, 69, 77].map((midi) => german.byMidi.get(midi)), ['Y', 'X', 'Z', '\u00dc']);

  // Wherever the rows start: white keys side by side, and every black key they enclose under the key between its neighbours.
  for (const start of [0, 5, 13, 24, 33, 40]) {
    const { byCode, byMidi, low, high } = letterKeys(0, [start, start + 10]);
    const whites = [...bottom, ...top].map((code) => byCode.get(code)).filter((midi) => midi !== undefined);
    assert.deepEqual(whites, whites.map((_, i) => whiteKey(start + i)));
    for (let midi = whites[0]; midi < whites[whites.length - 3]; midi++) assert.ok(byMidi.has(midi), `key ${midi} of rows from ${start}`);
    assert.ok(low >= PIANO.low && high <= PIANO.high, 'no key the piano does not have');
  }
  // Moved by octaves, and no further than two either way.
  assert.equal(letterKeys(1, [C3, C3 + 7]).byCode.get('KeyZ'), 60);
  assert.equal(letterKeys(-2, [C3, C3 + 7]).low, 24);
  assert.equal(letterKeys(7, [C3, C3 + 7]).shift, LETTER_SHIFT_MAX);
  assert.equal(letterKeys(-7, [C3, C3 + 7]).shift, -LETTER_SHIFT_MAX);
});

test('the letter rows start where the hands of a section play, so that the song can be played on them', (t) => {
  // How many steps can be played as the rows lie, how many once they have been moved, and how many when they are moved
  // between two keys of a chord as well (where Follow waits, a chord may be found key by key). From no other place where each row
  // begins among the keys of its hand, or the top row right behind the bottom one, could more be played.
  const reach = (chart) => {
    let still = 0;
    let moved = 0;
    let found = 0;
    chart.sections.forEach(({ firstStep, lastStep }, section) => {
      const starts = letterStarts(chart, section);
      const steps = chart.steps.slice(firstStep, lastStep + 1).map(({ notes }) => notes.map(({ midi }) => midi));
      const hands = { L: [], R: [] };
      for (const { notes } of chart.steps.slice(firstStep, lastStep + 1)) for (const { hand, midi } of notes) hands[hand].push(midi);
      const among = (index, keys) => index >= whiteIndex(Math.min(...keys)) && index <= whiteIndex(Math.max(...keys));
      assert.ok(starts[1] >= starts[0] + 10, `section ${section}: the top row begins where the bottom row ends, or beyond`);
      if (hands.L.length && hands.R.length) {
        assert.ok(among(starts[0], hands.L), `section ${section}: the bottom row begins at ${starts[0]}, among the left hand's keys`);
        assert.ok(starts[1] === starts[0] + 10 || among(starts[1], hands.R), `section ${section}: the top row begins at ${starts[1]}`);
      } else {
        assert.equal(starts[1], starts[0] + 10, 'one hand has both rows, one after the other');
      }
      const rows = [0, 1, -1, 2, -2].map((shift) => letterKeys(shift, starts).byMidi);
      const plays = (row, keys) => keys.every((midi) => row.has(midi));
      const played = (row) => steps.filter((keys) => plays(row, keys)).length;
      const here = played(rows[0]);
      const top = hands.L.length && hands.R.length ? hands.R : [0]; // where one hand has both rows, the second goes on behind the first
      for (let low = 0; low < PIANO.white; low++) {
        if (!among(low, hands.L.length ? hands.L : hands.R)) continue;
        for (let high = low + 10; high < PIANO.white; high++) {
          if (!among(high, top) && !(high === low + 10 && high > whiteIndex(Math.max(...top)))) continue;
          const there = played(letterKeys(0, [low, high]).byMidi);
          assert.ok(there <= here, `section ${section}: ${there} steps from ${low} and ${high}, and ${here} from ${starts}`);
        }
      }
      still += here;
      moved += steps.filter((keys) => rows.some((row) => plays(row, keys))).length;
      found += steps.filter((keys) => keys.every((midi) => rows.some((row) => row.has(midi)))).length;
    });
    return { steps: chart.steps.length, still, moved, found };
  };
  const ways = Object.fromEntries(HANDS.map((hands) => [hands, reach(charts[hands])]));
  for (const semitones of [-3, 4]) {
    ways[`both, transposed by ${semitones}`] = reach(buildChart(song, { hands: 'both', transpose: semitones }));
  }
  for (const [what, { steps, still, moved, found }] of Object.entries(ways)) {
    t.diagnostic(`${what}: ${still} of ${steps} steps without moving the rows, ${moved} when they are moved, ${found} key by key`);
    assert.equal(found, steps, `${what}: every step can be played`);
    // Both hands of this song go up and down two octaves and more, and the rows are three wide between them: a quarter has no room.
    assert.ok(still >= 0.75 * steps, `${what}: ${still} of ${steps} steps without moving the rows`);
  }
  assert.equal(ways.right.still, ways.right.steps);

  // Of several places that are as good, the one where each hand has a row of its own. Here none has both steps on the rows: from C2 on
  // the ten keys of the bottom one hold both hands of the first, and those from A4 on the left hand of the second.
  const [C2, E3, A4, C6] = [36, 52, 69, 84];
  const note = (beat, hand, midi) => ({ tick: beat * PPQ, dur: PPQ / 2, midi, hand, vel: 80 });
  const apart = buildChart({ ppq: PPQ, notes: [note(0, 'L', C2), note(0, 'R', E3), note(1, 'L', C6)] });
  assert.deepEqual(letterStarts(apart, 0), [whiteIndex(A4), whiteIndex(A4) + 10]);
});

test('the fixtures: every named Model is there, built on the chart of the song, at a step the display knows', (t) => {
  const tools = fixtureTools(song);
  const all = fixtures(tools);
  assert.deepEqual(Object.keys(all).sort(), [...FIXTURE_NAMES].sort());
  // The ones the plan of the page names, whatever else there is.
  const named = [
    'follow-chord', 'follow-melody', 'building', 'wrong', 'unsure', 'moved-on', 'paused', 'count-in', 'along', 'listen', 'right-hand-only',
    'left-hand-only', 'bridge', 'last-step', 'finished', 'start', 'start-returning', 'soundcheck', 'soundcheck-finished', 'summary',
    'summary-along', 'summary-end-of-song', 'menu', 'menu-import-error', 'loading', 'empty', 'glyphs', 'solfege-chord', 'solfege-wrong',
    'solfege-paused', 'solfege-along', 'no-chord-names',
    ...MIC_ERROR_CODES.map((code) => `trouble-${code}`),
  ];
  for (const name of named) assert.ok(all[name], name);
  assert.equal(tools.chart('both'), tools.chart('both'), 'the same chart object every time, as the controller hands it');
  const labels = (names) => [70, 61, 65].map((midi) => tools.keyLabel(tools.chart('both'), midi, names));
  assert.deepEqual([labels(), labels('solfege')], [['B♭', 'D♭', 'F'], ['Si♭', 'Re♭', 'Fa']], 'spelled by the key of the song');
  const screens = new Map();
  for (const [name, fixture] of Object.entries(all)) {
    if (name === 'glyphs') {
      assert.equal(typeof fixture.draw, 'function');
      continue;
    }
    const { model } = fixture;
    screens.set(model.screen, (screens.get(model.screen) || 0) + 1);
    assert.equal(model.theme, model.settings.theme, name);
    const { names, chordNames, mode, score } = model.settings;
    assert.ok(['letters', 'solfege'].includes(names) && typeof chordNames === 'boolean' && score === 'names', name);
    assert.equal(model.chart === null, ['loading', 'empty'].includes(model.screen), name);
    assert.equal(model.practice !== null, ['practice', 'summary'].includes(model.screen), name);
    for (const part of ['soundcheck', 'summary', 'trouble']) {
      assert.equal(model[part] !== null, model.screen === part, `${name}: ${part}`);
    }
    if (model.chart) assert.equal(model.chart.hands, model.settings.hands, name);
    if (model.screen !== 'practice') continue;
    // What the view does with it: a layout for a phone, the display, and the step in both.
    const facts = { ...chartFacts(model.chart), screenKeys: model.input.source === 'keys', names, pause: mode === 'follow' };
    const layout = layoutFor(390, 844, facts);
    const display = buildDisplay(model.chart, layout, { names, chordNames });
    // Its key and its sentences are written in the names the notes have on the sheet.
    const other = names === 'solfege' ? /\b[A-G](?![a-z])[♭♯]?/ : /\b(?:Do|Re|Mi|Fa|Sol|La|Si)(?![a-z])/;
    assert.doesNotMatch(`${model.song.keyName}. ${model.practice.message}`, other, name);
    const step = Math.min(model.practice.step, model.chart.steps.length - 1);
    assert.ok(display.steps[step], name);
    assert.equal(display.steps[step].section, model.practice.section, name);
    assert.ok(
      model.practice.verdict.have
        .concat(model.practice.verdict.missing)
        .every((midi) => model.chart.steps[step].notes.some((note) => note.midi === midi)),
      name,
    );
  }
  // No text of any Model shouts, and none comes from anywhere but the app's own words and the song's names.
  const texts = Object.values(all)
    .filter((fixture) => fixture.model)
    .flatMap(({ model }) => [
      model.practice ? model.practice.message : '', model.notice ? model.notice.text : '',
      model.trouble ? model.trouble.message + model.trouble.hint : '', model.opening.error + model.opening.said,
      model.menu ? model.menu.importError + model.menu.tuning + model.menu.storage : '',
      ...(model.soundcheck ? model.soundcheck.findings.map((finding) => finding.text) : []),
      ...(model.summary ? model.summary.spots.map((spot) => spot.text) : []),
    ]);
  assert.ok(texts.every((text) => !text.includes('!')));
  // The summary of the whole song marks every step once.
  const whole = all['summary-end-of-song'].model.summary;
  assert.equal(whole.steps, charts.both.steps.length);
  assert.equal(whole.bars.reduce((sum, bar) => sum + bar.steps.length, 0), charts.both.steps.length);
  assert.equal(whole.confirmed + whole.unconfirmed + whole.moved + whole.missed, whole.steps);
  t.diagnostic(
    `${Object.keys(all).length} fixtures: ${[...screens].map(([screen, count]) => `${count} on ${screen}`).join(', ')}, and the glyph `
      + 'specimen',
  );
});
