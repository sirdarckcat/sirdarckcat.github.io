// Unit tests for the sheet of music: how a rectangle becomes rows and bars, where a line stands, and which bars are turned
// when.
// Run with: node --test piano/tests/score-layout.test.mjs
//
// The turning is held against a reader (follow, below), who goes through the piece as the player does and knows nothing of how
// the page is made: what comes next must be in sight, in reading order, and nothing that is read or still to be read may
// change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildChart } from '../chart.js';
import { barNeeds, barReach, engraveBar, engraveHead } from '../engraving.js';
import { GLYPHS, UNITS } from '../music-glyphs.js';
import {
  isShort, loopSheet, nextTurn, planLine, prepareFacts, scoreFacts, scoreFor, sheetFor, smallClef, spanOf, turnPage, usualTops,
} from '../score-layout.js';
import { fixtureTools } from './fixtures/models.js';
import { chartOf, PIECES } from './fixtures/models-score.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const HANDS = ['both', 'right', 'left'];
const TINY = 1e-6;

// A whole song: 75 bars, the first of them a pickup of one beat, with five flats, and in every bar something for both hands. And a left
// hand that holds what it strikes, behind such a pickup and in the same key: bars with one strike and bars with none, alone and up to
// three in a row.
const song = fixtureTools(songFrom(readFileSync(SONG_FILE)));
const holding = chartOf(PIECES.holding, 'left');
const CHARTS = [...HANDS.map((hands) => [hands, song.chart(hands)]), ['a hand that holds', holding]];

// The rectangles a sheet gets: [name, width, height, the size that is liked], and what has to come of it for both hands: bars in
// sight and px of a staff space at the least. (A row of The Entertainer is 23 staff spaces high and more, from the G four of them over
// the upper staff to the G flat three and a half under the lower one, and a bar of its sixteenths is 30 wide: of 415 px two rows have
// 185 each for their music, which is 8 to a space, and of 390 px a bar and the clefs before it have not quite 10.)
const ROOMS = [
  ['a small phone', 360, 415, 10, 2, 7.5],
  ['a phone, the browser on show', 390, 436, 10, 2, 8],
  ['a phone', 390, 595, 10, 2, 9.5],
  ['a phone on its side', 701, 314, 10, 2, 9.5],
  ['a small phone on its side', 522, 285, 10, 2, 7],
  ['a tablet', 768, 796, 11, 4, 10],
  ['a tablet on its side', 1024, 609, 11, 4, 10],
  ['a small laptop', 1200, 474, 12.5, 2, 11],
  ['a laptop', 1440, 738, 12.5, 6, 12.5],
  ['a large screen', 1920, 916, 12.5, 8, 12.5],
];
const barsIn = ({ rows, cols }) => rows * cols;

// ------------------------------------------------------------------------------------------- what a song asks for

test('scoreFacts: every step is in a bar, every bar has its steps, and a chart is read once', () => {
  assert.equal(scoreFacts(null), null);
  for (const [hands, chart] of CHARTS) {
    const facts = scoreFacts(chart);
    assert.equal(scoreFacts(chart), facts, 'the same object');
    assert.deepEqual(facts.hands, { both: ['R', 'L'], right: ['R'] }[hands] || ['L']);
    assert.equal(facts.pickup, true);
    assert.equal(facts.bars.length, facts.notation.measures.length);
    let next = 0;
    facts.bars.forEach(({ firstStep, lastStep }, bar) => {
      assert.equal(firstStep, next, `${hands}: bar ${bar} goes on where the one before it ends`);
      for (let step = firstStep; step <= lastStep; step++) {
        assert.equal(facts.barOf[step], bar);
        const { number } = facts.notation.measures[bar];
        // A note struck a little before the bar line belongs to the bar it is written in.
        assert.ok(chart.steps[step].bar === number || chart.steps[step].bar === number - 1, `${hands}: step ${step} is in bar ${number}`);
      }
      next = lastStep + 1;
    });
    assert.equal(next, chart.steps.length, 'and none is left out');
    assert.equal(facts.head, engraveHead({ clef: { R: 'G', L: 'F' }, signature: -5 }, facts.hands).width);
  }
});

test('scoreFacts: a song for one hand has one staff, whichever hand was asked for, and the sheet of that hand', () => {
  const line = 'C5:12 D5:12 E5:12 F5:12 G5:24 E5:24 '.repeat(12);
  for (const [hand, other, piece] of [
    ['right', 'left', { R: line, L: 'r:24' }],
    ['left', 'right', { R: 'r:24', L: line.replaceAll('5', '3') }],
  ]) {
    const [both, own, none] = ['both', hand, other].map((asked) => scoreFacts(chartOf({ key: [0, false], ...piece }, asked)));
    const staff = [hand === 'right' ? 'R' : 'L'];
    assert.deepEqual(both.hands, staff);
    assert.deepEqual(own.hands, staff);
    for (const [name, w, h, like] of ROOMS) {
      assert.deepEqual(scoreFor(w, h, both, { like }), scoreFor(w, h, own, { like }), `${hand}: ${name}`);
    }
    // Asked for the hand that has nothing to strike, the sheet is empty and says so in the staff of that hand.
    assert.deepEqual(none.hands, [hand === 'right' ? 'L' : 'R']);
  }
});

test('scoreFacts: what the rows need grows with their bars, and is less than what the widest of them needs', () => {
  for (const hands of HANDS) {
    const { rows, usual, cell, notation, hands: staves } = scoreFacts(song.chart(hands));
    const all = notation.measures.map((measure) => barNeeds(measure, staves).least);
    assert.equal(rows[0], null);
    for (let cols = 1; cols < rows.length; cols++) {
      const widest = Math.max(...all.slice(cols - 1).map((_, i) => all.slice(i, i + cols).reduce((sum, wide) => sum + wide, 0)));
      assert.ok(rows[cols].wide <= widest + TINY, `${cols} in a row`);
      assert.ok(rows[cols].wide > widest / 1.6, `${cols} in a row take ${rows[cols].wide} of ${widest}`);
      if (cols > 1) assert.ok(rows[cols].wide > rows[cols - 1].wide && rows[cols].high >= rows[cols - 1].high);
    }
    for (const key of ['above', 'pitch', 'below']) assert.ok(usual[key] <= cell[key] && cell[key] <= cell.most[key], `${hands} ${key}`);
    assert.equal(usual.pitch === 0, hands !== 'both', 'one staff has nothing under it');
    assert.ok(cell.wide >= rows[1].wide);
  }
});

test('scoreFacts: a very long song is measured in part and asks for the same', () => {
  const { R, L, key } = PIECES.clefs;
  const times = (count) => chartOf({ R: Array(count).fill(R).join(' '), L: Array(count).fill(L).join(' '), key, metres: [[6, 8]] });
  const [short, long] = [scoreFacts(times(4)), scoreFacts(times(40))];
  assert.ok(long.bars.length > 400);
  for (let cols = 1; cols < 7; cols++) {
    assert.ok(Math.abs(long.rows[cols].wide / short.rows[cols].wide - 1) < 0.03, `${cols} in a row: ${long.rows[cols].wide}`);
    assert.ok(Math.abs(long.rows[cols].high / short.rows[cols].high - 1) < 0.03);
  }
});

test('prepareFacts: the same facts in pieces, whoever asks first', async () => {
  const fresh = () => buildChart(song.chart('both').song, { hands: 'both' }); // a chart nobody has asked about
  const chart = fresh();
  let pauses = 0;
  const facts = await prepareFacts(chart, async () => {
    pauses += 1;
  });
  assert.ok(pauses > 1, `it made way ${pauses} times`);
  assert.equal(scoreFacts(chart), facts);
  assert.deepEqual(facts.rows, scoreFacts(song.chart('both')).rows);

  // Asked for in between it is finished at once; and two who prepare it share the work.
  const other = fresh();
  let early = null;
  const [one, two] = await Promise.all([
    prepareFacts(other, async () => {
      early ??= scoreFacts(other);
    }),
    prepareFacts(other),
  ]);
  assert.ok(early && early === one && early === two && early !== facts);
  assert.equal(await prepareFacts(null), null);
});

test('scoreFacts: where every step is written, counted from the beginning of the song', () => {
  for (const [hands, chart] of CHARTS) {
    const { bars, barOf, placeOf, notation: { measures }, hands: staves } = scoreFacts(chart);
    let from = 0;
    bars.forEach(({ origin, firstStep, lastStep }, bar) => {
      assert.equal(origin, from, `${hands}: bar ${bar} begins where the ones before it end`);
      from += measures[bar].length;
      const events = staves.flatMap((hand) => measures[bar].staves[hand].voices.flatMap((voice) => voice.events));
      for (let step = firstStep; step <= lastStep; step++) {
        const places = events.filter((event) => event.step === step).map((event) => origin + event.at);
        assert.ok(places.some((place) => Math.abs(place - placeOf[step]) < TINY), `${hands}: step ${step} at ${placeOf[step]}`);
        assert.ok(!step || placeOf[step] >= placeOf[step - 1], `${hands}: step ${step} is not before the one before it`);
        assert.equal(barOf[step], bar);
      }
    });
  }
});

test('scoreFacts: a chart that cannot be written down says why once, and is none from then on', async () => {
  const broken = () => ({ ...song.chart('both'), steps: null });
  const one = broken();
  assert.throws(() => scoreFacts(one));
  assert.equal(scoreFacts(one), null);
  assert.equal(scoreFor(390, 595, scoreFacts(one)), null);
  const other = broken();
  await assert.rejects(prepareFacts(other, async () => {}));
  assert.equal(await prepareFacts(other, async () => {}), null);
});

// ------------------------------------------------------------------------------------------- the grid

const GUTTER = 0.6; // spaces between two bars that are turned one by one
const LEAN = 0.5; // and those the notes of such a bar may reach over what is kept free over them and between the hands

// What the bars of a song need that are turned one by one: room for all of them on one staff, if the notes are less than 15 % smaller
// for that, or else what nearly all of them need.
function oneStaff({ cell }) {
  const all = Math.max(0, cell.most.above - LEAN) + Math.max(0, cell.most.pitch - LEAN) + cell.most.below;
  const nearly = cell.above + cell.pitch + cell.below;
  return all > 1.15 * nearly ? nearly : Math.max(nearly, all);
}

// How large the notes of a grid can be in a rectangle, reckoned anew.
function spaceIn(facts, { w, h, rail, marks, foot, pad }, rows, cols) {
  const { wide, high } = rows > 1 ? facts.rows[cols] : { wide: cols * facts.cell.wide + (cols - 1) * GUTTER, high: oneStaff(facts) };
  return Math.min((w - 2 * pad) / (facts.head + wide), (h / rows - rail - marks - foot) / high);
}

test('scoreFor: at least two bars that can be read at arm\'s length, wherever there is room for them', () => {
  for (const [name, w, h, like, bars, space] of ROOMS) {
    const sheet = scoreFor(w, h, scoreFacts(song.chart('both')), { like });
    assert.ok(barsIn(sheet) >= bars && sheet.space >= space, `${name}: ${sheet.rows}x${sheet.cols}, ${sheet.space} px`);
    for (const hands of ['right', 'left']) {
      const one = scoreFor(w, h, scoreFacts(song.chart(hands)), { like });
      assert.ok(barsIn(one) >= barsIn(sheet), `${name}, ${hands} hand: no fewer bars than with both, ${one.rows}x${one.cols}`);
      // As large as with both, or as is liked, or not quite where it shows more bars for that.
      const least = Math.min(sheet.space, barsIn(one) > barsIn(sheet) ? 0.95 * like : like);
      assert.ok(one.space >= least - TINY, `${name}, ${hands} hand: ${one.space} px, with both ${sheet.space}`);
    }
  }
});

test('scoreFor: everything has its place in the rectangle, and no other grid would be better on both counts', () => {
  for (const hands of HANDS) {
    const facts = scoreFacts(song.chart(hands));
    for (const chordNames of [false, true]) {
      for (const [name, w, h, like] of ROOMS) {
        const sheet = scoreFor(w, h, facts, { like, chordNames });
        const { rows, cols, rowH, gap, pad, head, cellW, gutter, space, number, chord, rail, marks } = sheet;
        const where = `${name}, ${hands}${chordNames ? ', chord names' : ''}: ${rows}x${cols} at ${space}`;
        assert.deepEqual([sheet.w, sheet.h, sheet.unit], [w, h, rows > 1 ? 'row' : 'bar'], where);
        assert.ok(rows * rowH + (rows + 1) * gap <= h && gap >= 0, `${where}: ${rows} rows of ${rowH} with ${gap} between`);
        assert.ok(h - rows * rowH - (rows + 1) * gap <= rows, `${where}: and nothing is left over`);
        assert.ok(Math.abs(gutter - (rows > 1 ? 0 : GUTTER * space)) < TINY, `${where}: ${gutter} px between two bars`);
        assert.ok(Math.abs(2 * pad + head + cols * cellW + (cols - 1) * gutter - w) < TINY, where);
        assert.ok(space <= 1.25 * like, `${where}: notes do not grow without end`);
        assert.ok(number >= 15 && rail >= number * 1.3, `${where}: a bar number of ${number} px`);
        assert.equal(Boolean(chord), chordNames, where);
        if (chord) assert.ok([25, 20].includes(chord) && rail >= chord, `${where}: chord names of ${chord} px`);
        assert.equal(marks > 0, cols > 1 || chordNames, `${where}: a band for the marks where there is something else in the rail`);
        for (let r = 1; r <= 4; r++) {
          for (let c = 1; c <= 6; c++) {
            const other = Math.min(spaceIn(facts, sheet, r, c), 1.25 * like);
            if (r * c > rows * cols) assert.ok(other < Math.max(space, like) + 0.4, `${where}: ${r}x${c} would be ${other} px`);
            if (r * c === rows * cols) assert.ok(other < space + 0.4, `${where}: ${r}x${c} would be ${other} px`);
            // More than eight bars are worth no more than eight, but where they cost nothing they are taken.
            if (rows * cols >= 8 && r * c > rows * cols) assert.ok(other < space, `${where}: ${r}x${c} would be as large and show more`);
          }
        }
      }
    }
  }
});

test('scoreFor: more room never makes a sheet worse, and where nothing can be read there is none', () => {
  const facts = scoreFacts(song.chart('both'));
  for (const chordNames of [false, true]) {
    const give = chordNames ? 0.05 : TINY; // larger chord names may take a little from the notes
    for (const w of [360, 522, 768, 1440]) {
      let before = 0;
      for (let h = 60; h < 1100; h += 7) {
        const worth = scoreFor(w, h, facts, { like: 10, chordNames })?.worth ?? 0;
        assert.ok(worth >= before - give, `${w}x${h}: ${worth} after ${before}`);
        before = worth;
      }
      // (In 360 px a bar of sixteenths and the clefs before it come to 9 px a space, where 10 are liked.)
      assert.ok(before > 0.7, `${w} px wide it comes to ${before}`);
    }
    for (const h of [200, 314, 595, 916]) {
      let before = 0;
      for (let w = 60; w < 2000; w += 13) {
        const worth = scoreFor(w, h, facts, { like: 10, chordNames })?.worth ?? 0;
        assert.ok(worth >= before - give, `${w}x${h}: ${worth} after ${before}`);
        before = worth;
      }
    }
  }
  assert.equal(scoreFor(390, 90, facts), null);
  assert.equal(scoreFor(90, 600, facts), null);
  assert.equal(scoreFor(390, 600, null), null);
});

test('scoreFor: chord names of 20 px only where 25 would make the notes smaller', () => {
  const facts = scoreFacts(song.chart('both'));
  let small = 0;
  for (const [name, w, h, like] of ROOMS) {
    const sheet = scoreFor(w, h, facts, { like, chordNames: true });
    if (sheet.chord === 25) continue;
    small += 1;
    const large = { ...sheet, rail: Math.round(25 * 1.1) };
    assert.ok(sheet.space > 1.02 * spaceIn(facts, large, sheet.rows, sheet.cols), `${name}: ${sheet.space} px`);
  }
  assert.ok(small > 0 && small < ROOMS.length, `${small} of ${ROOMS.length}`);
});

test('scoreFor: songs with bars that are full, short, or in another metre', () => {
  for (const [name, piece] of Object.entries(PIECES)) {
    const facts = scoreFacts(chartOf(piece));
    for (const [room, w, h, like] of ROOMS) {
      const sheet = scoreFor(w, h, facts, { like });
      assert.ok(sheet, `${name} on ${room}: there is a part`);
      const good = sheet.space > 6.5 && barsIn(sheet) >= 2;
      assert.ok(name === 'dense' || good, `${name} on ${room}: ${sheet.rows}x${sheet.cols} at ${sheet.space}`);
    }
  }
  const nothing = buildChart({ ...song.chart('both').song, notes: [], endTick: 0 }, { hands: 'both' });
  assert.doesNotThrow(() => scoreFor(390, 595, scoreFacts(nothing), { like: 10 }));
});

// ------------------------------------------------------------------------------------------- where a line stands

const GRAINS = [1, 1 / 1.25, 1 / 1.5, 1 / 2, 1 / 2.625, 1 / 3];
const whole = (value) => Math.abs(value - Math.round(value)) < 1e-4;

test('sheetFor: the staff lines are a whole number of the px of the screen apart, and cells meet on whole CSS px', () => {
  for (const hands of HANDS) {
    const facts = scoreFacts(song.chart(hands));
    for (const [name, w, h, like] of ROOMS) {
      const layout = scoreFor(w, h, facts, { like });
      for (const grain of GRAINS) {
        const sheet = sheetFor(facts, layout, grain);
        const where = `${name}, ${hands}, ${1 / grain} px to one`;
        assert.ok(whole(sheet.space / grain), `${where}: ${sheet.space} px`);
        // Where bars are turned one by one it is the lower number if with the nearer one some would leave the staff of the others.
        assert.ok(Math.abs(sheet.space - layout.space) <= grain / 2 + TINY || (sheet.unit === 'bar' && layout.space > sheet.space
          && layout.space - sheet.space < grain), where);
        assert.ok(2 * sheet.pad + sheet.head + sheet.cols * sheet.cellW + (sheet.cols - 1) * sheet.gutter <= w + TINY, where);
        if (sheet.unit === 'bar') {
          assert.ok([sheet.head, sheet.cellW, sheet.gutter].every(whole), `${where}: ${sheet.head}, ${sheet.cellW} and ${sheet.gutter}`);
          assert.ok(sheet.gutter >= 4, `${where}: the edge of what has been turned lies in ${sheet.gutter} px`);
        } else assert.equal(sheet.gutter, 0, where);
        assert.ok(sheet.head >= facts.head * sheet.space - TINY, `${where}: the clefs have their room`);
      }
    }
  }
});

test('planLine: the bars of a row stand side by side and fill it; no ink leaves the row or meets the other staff', (t) => {
  const told = [];
  const all = { own: 0, lines: 0 };
  for (const hands of HANDS) {
    const facts = scoreFacts(song.chart(hands));
    const { measures } = facts.notation;
    for (const [name, w, h, like] of ROOMS) {
      const sheet = sheetFor(facts, scoreFor(w, h, facts, { like }), 1 / 2);
      const alone = sheet.unit === 'bar';
      const cols = alone ? 1 : sheet.cols;
      const [first, last] = [facts.hands[0], facts.hands[facts.hands.length - 1]];
      const usual = usualTops(facts, sheet);
      let own = 0;
      let common = 0;
      let lines = 0;
      let least = Infinity;
      for (let from = 0; from < measures.length; from++) {
        const to = Math.min(measures.length, from + cols + (from === 0 && sheet.pickup ? 1 : 0)) - 1;
        const plan = planLine(facts, sheet, { from, to });
        const where = `${name}, ${hands}, bars ${from} to ${to}`;
        lines += 1;
        if (plan.space === sheet.space) own += 1;
        if (facts.hands.every((hand) => Math.abs(plan.tops[hand] - usual[hand]) < TINY)) common += 1;
        least = Math.min(least, plan.space);
        assert.deepEqual(plan.bars.map(({ index }) => index), measures.slice(from, to + 1).map((_, i) => from + i), where);
        assert.ok(whole(plan.space * 2), `${where}: ${plan.space} px`);
        let x = plan.head;
        for (const bar of plan.bars) {
          assert.ok(Math.abs(bar.x - x) < TINY, `${where}: no gap before bar ${bar.index}`);
          x += bar.w;
          const needs = barNeeds(measures[bar.index], facts.hands, bar.beside).least + bar.lead + bar.tail;
          assert.ok(bar.w / plan.space >= needs / 1.2, `${where}: bar ${bar.index} has ${bar.w / plan.space} of ${needs}`);
          const reach = barReach(measures[bar.index], bar.beside);
          const lean = alone ? 0.6 * plan.space + TINY : TINY;
          const [high, low] = [plan.tops[first] + reach[first].top * plan.space, plan.tops[last] + reach[last].bottom * plan.space];
          assert.ok(high >= sheet.rail + sheet.marks - lean, `${where}: ${high} px from the top`);
          assert.ok(low <= sheet.rowH - sheet.foot + lean, `${where}: ${low} of ${sheet.rowH} px`);
          if (first !== last) {
            const between = plan.tops.L + reach.L.top * plan.space - plan.tops.R - reach.R.bottom * plan.space;
            assert.ok(between >= -TINY, `${where}: ${between} px between the hands`);
          }
        }
        if (to - from + 1 >= cols) assert.ok(Math.abs(x - plan.w) < 0.01, `${where}: the row is ${x} of ${plan.w} px`);
        else assert.ok(x < plan.w - 20, `${where}: what is missing at the end leaves its place empty`);
      }
      // Where the notes come out a little larger, at whole px of the screen, a few more lines have no room for that.
      assert.ok(own / lines > 5 / 6, `${name}, ${hands}: ${own} of ${lines} lines in the size of the sheet`);
      assert.ok(least >= 0.74 * sheet.space, `${name}, ${hands}: the smallest ${least} px of ${sheet.space}`);
      if (alone) assert.equal(common, lines, `${name}, ${hands}: all bars on one staff`);
      told.push(`${name} ${hands} ${sheet.rows}x${sheet.cols} ${sheet.space} (${own}/${lines} so, least ${least})`);
      all.own += own;
      all.lines += lines;
    }
  }
  assert.ok(all.own / all.lines > 0.95, `${all.own} of ${all.lines} lines in the size of their sheet`);
  t.diagnostic(told.join('; '));
});

test('planLine: bars that are turned one by one stand on one staff, all of them, whatever the screen', (t) => {
  // The bars whose staff lines would not go on in those of the bar beside them.
  const aside = (facts, sheet) => {
    const usual = usualTops(facts, sheet);
    return facts.bars.map((_, bar) => bar).filter((bar) => {
      const { tops, space } = planLine(facts, sheet, { from: bar, to: bar }, { cell: 1 });
      return space !== sheet.space || facts.hands.some((hand) => Math.abs(tops[hand] - usual[hand]) > TINY);
    });
  };
  // One bar among many: here it is full of signs, so that little of its width is white and can give way.
  const among = (bar, others) => `${`${others} `.repeat(20)}${bar}${` ${others}`.repeat(20)}`;
  const runs = 'C5:12 D5:12 E5:6 F5:6 G5:6 A5:6 G5:12 E5:12 D5:6 E5:6 F5:6 G5:6';
  const signs = { key: [0, false], R: among("C#5+D#5+F#5:12' C5+D5+F5:12' ".repeat(4).trim(), runs), L: 'C3:96 '.repeat(41).trim() };
  let [sheets, lowered] = [0, 0];
  for (const [piece, chart] of [...HANDS.map((hands) => [hands, song.chart(hands)]), ['signs', chartOf(signs)]]) {
    const facts = scoreFacts(chart);
    for (let h = 180; h <= 480; h += 23) {
      for (let w = 480 + ((h * 7) % 90); w < 1500; w += 170) {
        for (const chordNames of [false, true]) {
          const layout = scoreFor(w, h, facts, { like: w < 1200 ? 10 : 12, chordNames });
          if (!layout || layout.unit !== 'bar') continue;
          for (const grain of [1, 1 / 2, 1 / 3]) {
            const sheet = sheetFor(facts, layout, grain);
            const where = `${piece}, ${w}x${h}, ${1 / grain} px to one`;
            assert.deepEqual(aside(facts, sheet), [], `${where}: ${sheet.cols} bars at ${sheet.space} px`);
            sheets += 1;
            if (sheet.space < layout.space - grain / 2 - TINY) lowered += 1;
          }
        }
      }
    }
  }
  assert.ok(sheets > 200 && lowered > 0, `${sheets} sheets, ${lowered} of them with the lower number of px`);

  // Only for a bar that would make all the others a good deal smaller there is no room on it, and then that one alone stands aside.
  const deep = scoreFacts(chartOf({ key: [0, false], R: among('C5:96', 'C5:96'), L: among('C1+G1:96', 'C3+G3:96') }));
  const [low, high] = [200, 330].map((h) => sheetFor(deep, scoreFor(900, h, deep, { like: 10 }), 1 / 2));
  const made = [low.unit, aside(deep, low), high.unit, aside(deep, high)];
  assert.deepEqual(made, ['bar', [20], 'bar', []], 'unless the sheet has room to spare');
  t.diagnostic(`${sheets} sheets, ${lowered} of them with the lower number of px`);
});

test('planLine: what is written at the ends of bars, and where it takes its room from', () => {
  const facts = scoreFacts(song.chart('both'));
  const row = sheetFor(facts, scoreFor(1440, 738, facts, { like: 12.5 }), 1);
  assert.deepEqual([row.unit, row.cols], ['row', 3]);
  const last = facts.bars.length - 1;
  const ends = (line, signs) => planLine(facts, row, line, signs).bars.map(({ open, close }) => `${open} ${close}`);
  assert.deepEqual(ends({ from: 12, to: 14 }), Array(3).fill('none single'));
  assert.deepEqual(ends({ from: 12, to: 14 }, { doubles: new Set([12]), end: 13 }), ['none double', 'none double', 'none single']);
  assert.deepEqual(ends({ from: 12, to: 14 }, { repeat: { from: 13, to: 14 } }), ['none single', 'repeat single', 'none repeat']);
  assert.deepEqual(ends({ from: last, to: last }, { end: last }), ['none final']);
  const [plain, signed] = [{}, { repeat: { from: 12, to: 12 } }].map((signs) => planLine(facts, row, { from: 12, to: 14 }, signs).bars[0]);
  assert.deepEqual([plain.lead, plain.tail], [0, 0]);
  assert.ok(signed.lead > 2 && signed.tail > 1 && signed.w > plain.w, 'the signs of a repeat push the notes aside');

  // Where bars are turned one by one a clef that is not the usual one stands in the bar itself, and every one that is new.
  const clefs = scoreFacts(chartOf(PIECES.clefs));
  const single = sheetFor(clefs, scoreFor(701, 314, clefs, { like: 10 }), 1);
  assert.equal(single.unit, 'bar');
  const { measures } = clefs.notation;
  const written = measures.map((_, bar) => planLine(clefs, single, { from: bar, to: bar }).bars[0].clefs.join(''));
  const wanted = measures.map(({ staves }, bar) => ['R', 'L'].filter((hand) => (
    staves[hand].clef !== { R: 'G', L: 'F' }[hand] || (bar > 0 && staves[hand].clef !== measures[bar - 1].staves[hand].clef)
  )).join(''));
  assert.deepEqual(written, wanted);
  assert.ok(new Set(wanted).size > 1, 'the piece has such bars');
});

test('planLine: the pickup shares a line with as many full bars as the others have where it can, and takes no more than it needs', () => {
  // The pickup of the song, with three strikes in its beat, and that of the hand that holds, with one.
  for (const [hands, chart] of [CHARTS[0], CHARTS[3]]) {
    const facts = scoreFacts(chart);
    const { measures } = facts.notation;
    let shared = 0;
    for (const [name, w, h, like] of ROOMS) {
      const sheet = sheetFor(facts, scoreFor(w, h, facts, { like }), 1 / 3);
      const cols = sheet.unit === 'bar' ? 1 : sheet.cols;
      const { bars, space } = planLine(facts, sheet, { from: 0, to: cols });
      const needs = bars.map(({ index, beside }) => barNeeds(measures[index], facts.hands, beside));
      const least = bars.reduce((sum, { lead, tail }, i) => sum + lead + Math.max(needs[i].tight, needs[i].least / 1.15) + tail, 0);
      const room = (cols * sheet.cellW) / sheet.space;
      assert.equal(sheet.pickup, least <= room, `${name}, ${hands}: they need ${least} of ${room} spaces`);
      if (!sheet.pickup) continue;
      shared += 1;
      assert.equal(bars.length, cols + 1);
      const { w: wide, lead, tail } = bars[0];
      assert.ok(wide / space <= lead + needs[0].liked + tail + TINY, `${name}, ${hands}: ${wide / space} of ${needs[0].liked} spaces`);
    }
    assert.ok(shared >= ROOMS.length / 2, `${hands}: ${shared} times`);
    const phone = sheetFor(facts, scoreFor(360, 415, facts, { like: 10 }), 1 / 3);
    assert.equal(phone.pickup, true, `${hands}: on a phone as well`);
  }
});

test('spanOf: what stands at the head of a row keeps its room, staves stand off from what hangs between them', () => {
  const reach = (top, bottom) => ({ top, bottom });
  const near = (one, other) => {
    for (const key of ['above', 'pitch', 'below']) {
      assert.ok(Math.abs(one[key] - other[key]) < TINY, `${key}: ${one[key]}, not ${other[key]}`);
    }
  };
  const quiet = { R: reach(0, 4), L: reach(0, 4) };
  const head = { R: reach(-1.4, 5.6), L: reach(0, 4) };
  near(spanOf([quiet], ['R', 'L'], head), { above: 1.4, pitch: 6.8, below: 4 });
  near(spanOf([quiet], ['R'], head), { above: 1.4, pitch: 0, below: 5.6 });
  near(spanOf([quiet], ['L'], head), { above: 0, pitch: 0, below: 4 });
  near(spanOf([quiet], ['R', 'L'], { R: reach(-1.4, 5.6), L: reach(-1.4, 5.6) }), { above: 1.4, pitch: 7.6, below: 5.6 });
  const loud = { R: reach(-5, 8), L: reach(-3, 9) };
  near(spanOf([quiet, loud], ['R', 'L'], head), { above: 5, pitch: 11.6, below: 9 });
});

// Every line of a song as it is turned once from the beginning to the end.
function* linesOf(facts, sheet) {
  const { length } = facts.bars;
  const cols = sheet.unit === 'bar' ? 1 : sheet.cols;
  for (let from = 0, to; from < length; from = to + 1) {
    to = Math.min(length, from + cols + (from === 0 && sheet.pickup ? 1 : 0)) - 1;
    yield { from, to };
  }
}

test('planLine: no bar is pressed together while the row it stands in has room left', () => {
  // A song that begins with three beats full of sixteenths, one that ends with a full bar alone in its row, and songs of one bar and two.
  const full = 'C5:6 D5:6 E5:6 F5:6';
  const bars = (count) => `${Array(4 * count).fill(full).join(' ')}`;
  const low = (count) => Array(count).fill('C3:48 G2:48').join(' ');
  const pieces = {
    pickup: { key: [0, false], metres: [[3, 4], [4, 4]], R: `${Array(3).fill(full).join(' ')} ${bars(8)}`, L: `C3:72 ${low(8)}` },
    ...Object.fromEntries([1, 2, 5, 7].map((count) => [`${count} bars`, { key: [0, false], R: bars(count), L: low(count) }])),
  };
  let alone = 0;
  for (const [name, piece] of Object.entries(pieces)) {
    const facts = scoreFacts(chartOf(piece));
    for (const [room, w, h, like] of [...ROOMS, ['a large phone', 430, 640, 10]]) {
      const sheet = sheetFor(facts, scoreFor(w, h, facts, { like }), 1 / 2);
      for (const line of linesOf(facts, sheet)) {
        const plan = planLine(facts, sheet, line);
        const left = plan.w - plan.head - plan.bars.reduce((sum, bar) => sum + bar.w, 0);
        if (left < 1) continue;
        alone += 1;
        for (const bar of plan.bars) {
          const needs = barNeeds(facts.notation.measures[bar.index], facts.hands, bar.beside).least + bar.lead + bar.tail;
          const has = bar.w / plan.space;
          assert.ok(has >= needs - 0.01, `${name} on ${room}: bar ${bar.index} has ${has} of ${needs}, and ${left} px stay empty`);
        }
      }
    }
  }
  assert.ok(alone > 10, `${alone} rows had room left`);
});

// ------------------------------------------------------------------------------------------- the numbers of the fingers

// The numbers a hand is given on the sheet for quarters with these keys and fingers, 'C4:1 E4:3 G4:5' each: '1 5' for every quarter.
function numbersFor(hand, quarters) {
  const keys = quarters.map((text) => `${text.split(' ').map((key) => key.split(':')[0]).join('+')}:24`).join(' ');
  const chart = chartOf({ key: [0, false], R: 'r:96', L: 'r:96', [hand]: keys });
  chart.steps.forEach(({ notes }, i) => quarters[i].split(' ').forEach((key, k) => Object.assign(notes[k], { finger: Number(key.at(-1)) })));
  const { of } = scoreFacts(chart).fingered.numbersIn(10);
  return chart.steps.map(({ notes }, i) => notes.map(({ midi }) => of(i, midi) || '-').join(' '));
}

test('the numbers of the fingers: what goes without saying has none, and everything else has its own', () => {
  const cases = [
    ['each key its finger, also when one comes back', ['C4:1', 'D4:2', 'C4:1', 'C4:2'], ['1', '2', '1', '2']],
    ['the inner keys of a chord have none', ['C4:1 E4:2 G4:5', 'C4:1 D4:2 F4:3 A4:5', 'C4:1 E4:3', 'B3:1'], ['1 - 5', '1 - - 5', '1 3', '1']],
    ['the same key again', ['C4:1', 'C4:1', 'C4:3', 'C4:3'], ['1', '-', '3', '-']],
    ['and in the next bar once more', ['C4:1', 'D4:2', 'E4:3', 'F4:4', 'F4:4', 'F4:4', 'E4:3', 'D4:2'], ['1', '2', '3', '4', '4', '-', '3', '2']],
    ['the same chord, and one of the same shape', ['C4:1 E4:3', 'C4:1 E4:3', 'D4:1 F#4:3', 'D4:1 F4:3'], ['1 3', '- -', '- -', '1 3']],
    ['but not with other fingers, or other keys inside', ['C4:1 E4:2 G4:5', 'C4:1 F4:2 G4:5', 'C4:1 E4:3', 'C4:2 E4:4'],
      ['1 - 5', '1 - 5', '1 3', '2 4']],
    ['a single key that only goes on has its own', ['C4:1', 'D4:1', 'E4:1', 'F4:1'], ['1', '1', '1', '1']],
    ['an octave with 1 and 5, and what is wider', ['C4:1 C5:5', 'C4:1 E4:2 C5:5', 'C4:1 D5:5', 'C4:1 B4:5'], ['- -', '- - -', '- -', '1 5']],
    ['but not with other fingers', ['C4:1 C5:4', 'C4:1 C5:5', 'C4:1 C5:4', 'C4:2 C5:5'], ['1 4', '- -', '1 4', '2 5']],
  ];
  for (const [what, quarters, wanted] of cases) assert.deepEqual(numbersFor('R', quarters), wanted, what);
  assert.deepEqual(numbersFor('L', ['C3:5 C4:1', 'C3:5 G3:1', 'D3:5 A3:1', 'E3:5 G3:3 C4:1']), ['- -', '5 1', '- -', '5 - 1']);

  // The same by another way through the whole song: 1,310 of its 2,581 notes have one.
  let [all, written] = [0, 0];
  for (const hands of HANDS) {
    const chart = song.chart(hands);
    const facts = scoreFacts(chart);
    const { of } = facts.fingered.numbersIn(10);
    for (const hand of facts.hands) {
      const struck = chart.steps.map(({ notes }, step) => ({ step, bar: facts.barOf[step], notes: notes.filter((note) => note.hand === hand) }))
        .filter(({ notes }) => notes.length);
      struck.forEach(({ step, bar, notes }, i) => {
        const before = struck[i - 1];
        const by = before && before.notes.length === notes.length ? notes[0].midi - before.notes[0].midi : null;
        const isAgain = by !== null && before.bar === bar && (by === 0 || notes.length > 1)
          && notes.every(({ midi, finger }, k) => midi - before.notes[k].midi === by && finger === before.notes[k].finger);
        const ends = [notes[0], notes[notes.length - 1]];
        const isOctave = ends[1].midi - ends[0].midi >= 12 && ends.map(({ finger }) => finger).sort().join() === '1,5';
        for (const note of notes) {
          const wanted = isAgain || isOctave || !ends.includes(note) ? 0 : note.finger;
          assert.equal(of(step, note.midi), wanted, `${hands}, step ${step}, key ${note.midi}`);
          if (hands === 'both') all += 1;
          if (hands === 'both' && wanted) written += 1;
        }
      });
    }
  }
  assert.deepEqual([written, all], [1310, 2581]);
});

test('scoreFor: with the numbers of the fingers a sheet keeps its rows and bars, and the notes stay large enough or it is as it was', (t) => {
  const told = [];
  for (const hands of HANDS) {
    const facts = scoreFacts(song.chart(hands));
    for (const [name, w, h, like] of ROOMS) {
      for (const chordNames of [false, true]) {
        const sheet = scoreFor(w, h, facts, { like, chordNames });
        assert.equal(sheet.finger, 0);
        const [alone, beside] = [false, true].map((said) => scoreFor(w, h, facts, { like, chordNames, fingers: { sheet, said } }));
        for (const [one, least] of [[alone, 6], [beside, 7.5]]) {
          const where = `${name}, ${hands}: ${sheet.space} px, ${one.space} with numbers`;
          if (one === sheet) continue;
          for (const key of ['w', 'h', 'rows', 'cols', 'unit', 'pad', 'foot', 'number']) assert.equal(one[key], sheet[key], where);
          assert.ok(one.space >= least && one.space <= sheet.space, where);
          assert.ok(one.finger >= 9 && one.finger >= 1.4 * one.space - TINY && one.finger <= 1.5 * one.space + TINY, `${where}: ${one.finger}`);
          assert.ok(one.rows * one.rowH + (one.rows + 1) * one.gap <= h, where);
        }
        // A keyboard that says them as well asks more of the notes, and of nothing else.
        assert.deepEqual(beside, alone.space < 7.5 ? sheet : alone, `${name}, ${hands}`);
        if (!chordNames) told.push(`${name} ${hands} ${sheet.space} ${alone.finger ? alone.space : 'none'} ${beside.finger ? beside.space : 'none'}`);
      }
    }
  }
  t.diagnostic(told.join('; '));
  // In a song that is too long to have fingers there are no numbers.
  const facts = { ...scoreFacts(song.chart('both')), fingered: null };
  const sheet = scoreFor(1440, 738, facts, { like: 12.5 });
  assert.equal(scoreFor(1440, 738, facts, { like: 12.5, fingers: { sheet, said: false } }), sheet);
});

test('planLine: with the numbers of the fingers no ink leaves the row or meets the other staff, and no number is too small', (t) => {
  let [lines, own, smaller] = [0, 0, 0];
  for (const hands of HANDS) {
    const facts = scoreFacts(song.chart(hands));
    const { measures } = facts.notation;
    const [first, last] = [facts.hands[0], facts.hands[facts.hands.length - 1]];
    for (const [name, w, h, like] of ROOMS) {
      for (const grain of [1, 1 / 2, 1 / 3]) {
        const plain = scoreFor(w, h, facts, { like });
        const layout = scoreFor(w, h, facts, { like, fingers: { sheet: plain, said: false } });
        if (layout === plain) continue;
        const sheet = sheetFor(facts, layout, grain);
        for (const line of linesOf(facts, sheet)) {
          const plan = planLine(facts, sheet, line);
          const where = `${name}, ${hands}, ${1 / grain} px to one, bars ${line.from} to ${line.to}`;
          lines += 1;
          if (plan.space === sheet.space) own += 1;
          else smaller = Math.max(smaller, 1 - plan.space / sheet.space);
          const lean = sheet.unit === 'bar' ? 0.6 * plan.space + TINY : TINY;
          for (const { index, beside } of plan.bars) {
            assert.ok(beside.fingers.high * plan.space >= 9 - TINY, `${where}: ${beside.fingers.high * plan.space} px high`);
            const reach = barReach(measures[index], beside);
            const [high, low] = [plan.tops[first] + reach[first].top * plan.space, plan.tops[last] + reach[last].bottom * plan.space];
            assert.ok(high >= sheet.rail + sheet.marks - lean, `${where}: ${high} px from the top`);
            assert.ok(low <= sheet.rowH - sheet.foot + TINY, `${where}: ${low} of ${sheet.rowH} px`);
            const between = plan.tops[last] + reach[last].top * plan.space - plan.tops[first] - reach[first].bottom * plan.space;
            assert.ok(first === last || between >= -TINY, `${where}: ${between} px between the hands`);
          }
        }
      }
    }
  }
  assert.ok(lines > 1000 && own / lines > 0.9, `${own} of ${lines} lines in the size of their sheet`);
  t.diagnostic(`${own} of ${lines} lines in the size of their sheet, the smallest ${(100 * smaller).toFixed(0)} % smaller`);
});

const boxOf = ({ name, x, y, size }) => {
  const [l, t, r, b] = GLYPHS[name].box.map((value) => (value * size) / UNITS);
  return { l: x + l, t: y + t, r: x + r, b: y + b };
};

test('planLine: no sign comes near the head before it or the dot of that, on whatever sheet and however full of them a bar is', (t) => {
  // Eighths with signs before each of them, in a few bars of a song that has hardly any: the size of the notes goes by the others.
  // The first of them shares its place with the pickup.
  const plain = ['C5+E5:12 r:12 D5+F5:24 E5+G5:24 F5+A5:24', 'C3:12 G3:12 C3:12 G3:12 C3:12 G3:12 C3:12 G3:12'];
  const three = "C#5+D#5+F#5:12' C5+D5+F5:12' ".repeat(4).trim();
  const full = [
    [three, 'C3:48 G2:48'],
    [
      'r:12 Bb4+Db5:12 B4+D5:12 Bb4+C#5:12 A4+C5:12 Ab4+B4:12 G4+Bb4:12 F#4+A4:12',
      'r:12 Eb3+Gb3:12 r:12 E3+G3:12 r:12 Eb3+Gb3:12 r:12 D3+F3:12',
    ],
    ['C#5+E5:12 D5+F#5:12 Eb5+G5:12 E5+G#5:12 F#5+Bb5:12 F5+A5:12 E5+C#5:12 Eb5+C5:12', "C3+E3:12' C#3+F3:12' D3+F#3:12' Eb3+G3:12' E3:48"],
  ];
  const [R, L] = [0, 1].map((hand) => `G4:24 ${Array.from({ length: 48 }, (_, i) => (i % 16 ? plain : full[i / 16])[hand]).join(' ')}`);
  const rooms = [...ROOMS, ['a laptop with its keys', 1366, 404, 12.5], ['a tablet on its side with its keys', 1024, 308, 10]];
  const told = [];
  for (const hands of HANDS) {
    const facts = scoreFacts(chartOf({ key: [0, false], metres: [[1, 4], [4, 4]], R, L }, hands));
    for (const [name, w, h, like] of rooms) {
      for (const grain of [1, 1 / 2, 1 / 3]) {
        const sheet = sheetFor(facts, scoreFor(w, h, facts, { like }), grain);
        const least = Math.min(...linesOf(facts, sheet).map((line) => nearestSign(facts, planLine(facts, sheet, line))));
        assert.ok(least > 0.1, `${name}, ${hands}, ${1 / grain} px to one, ${sheet.rows} x ${sheet.cols}: ${least} of a space`);
        told.push(least);
      }
    }
  }
  t.diagnostic(`${told.length} sheets, ${Math.min(...told).toFixed(2)} of a space at the least`);
});

// How near a sign comes to a head before it, or to the dot over that, in spaces.
function nearestSign({ hands, notation: { measures } }, { bars, space }) {
  let least = Infinity;
  for (const { index, w, lead, tail, beside } of bars) {
    const { staves } = engraveBar(measures[index], { width: w / space - lead - tail, hands, ...beside });
    for (const hand of hands) {
      const boxes = (wanted) => staves[hand].items.filter(({ role }) => role === wanted).map((item) => ({ at: item.at, ...boxOf(item) }));
      const before = [...boxes('head'), ...boxes('staccato')];
      for (const sign of boxes('sign')) {
        for (const ink of before) if (ink.at < sign.at && ink.b > sign.t && ink.t < sign.b) least = Math.min(least, sign.l - ink.r);
      }
    }
  }
  return least;
}

test('loopSheet: every bar of the song looped by itself has the room it needs, signs and all, and nothing in it touches', () => {
  // The rooms in which bars are turned one by one, for one hand as well.
  const rooms = [[667, 275], [701, 314], [740, 260], [932, 330], [1280, 474], [1366, 520], [1536, 610], [522, 172]];
  const meet = (one, other) => Math.min(one.r, other.r) - Math.max(one.l, other.l) > 0.1
    && Math.min(one.b, other.b) - Math.max(one.t, other.t) > 0.1;
  let looped = 0;
  for (const hands of HANDS) {
    const facts = scoreFacts(song.chart(hands));
    const { notation: { measures }, bars } = facts;
    for (const [w, h] of rooms) {
      const sheet = sheetFor(facts, scoreFor(w, h, facts, { like: 10 }), 1 / 2);
      if (sheet.unit !== 'bar') continue;
      for (let bar = 0; bar < bars.length; bar++) {
        if (bars[bar].firstStep > bars[bar].lastStep) continue;
        const ends = { first: bar, last: bar };
        const row = loopSheet(facts, sheet, ends);
        const where = `${hands} at ${w}x${h}, bar ${bar}`;
        assert.deepEqual([row.unit, row.rows, row.gutter, row.space], ['row', 1, 0, sheet.space], where);
        assert.ok(row.cols >= 1 && row.cols <= sheet.cols, `${where}: ${row.cols} of ${sheet.cols} bars`);
        const line = { from: bar, to: Math.min(bars.length, bar + row.cols) - 1 };
        const plan = planLine(facts, row, line, { repeat: { from: bar, to: bar }, end: bar });
        const [planned] = plan.bars;
        assert.deepEqual([planned.open, planned.close], ['repeat', 'repeat'], where);
        const width = planned.w / plan.space - planned.lead - planned.tail;
        const { least } = barNeeds(measures[bar], facts.hands, planned.beside);
        assert.ok(width >= least / 1.15 - TINY, `${where}: ${width} of ${least}`);
        const { staves } = engraveBar(measures[bar], { width, hands: facts.hands, ...planned.beside });
        for (const hand of facts.hands) {
          const { items } = staves[hand];
          const heads = items.filter(({ role }) => role === 'head');
          for (const sign of items.filter(({ role }) => role === 'sign')) {
            const on = heads.find((head) => head.at !== sign.at && meet(boxOf(head), boxOf(sign)));
            assert.equal(on, undefined, `${where}, ${hand}: the sign at ${sign.at} stands on the head at ${on?.at}`);
          }
        }
        looped += 1;
      }
    }
  }
  assert.ok(looped > 800, `${looped} bars`);
});

test('loopSheet: the bars behind a loop fill what it leaves, and a sheet that needs no other one stays as it is', () => {
  const facts = scoreFacts(song.chart('both'));
  const wide = sheetFor(facts, scoreFor(1366, 474, facts, { like: 12.5 }), 1);
  assert.deepEqual([wide.unit, wide.cols], ['bar', 3]);
  assert.equal(loopSheet(facts, wide, { first: 20, last: 23 }), wide, 'a loop that has no room is turned bar by bar');
  assert.equal(loopSheet(facts, wide, { first: 20, last: 22 }).cols, 3);
  const loops = facts.bars.length - 4; // of one bar each: neither the pickup, nor the last bars, which have too few behind them
  let faint = 0;
  for (let bar = 1; bar <= loops; bar++) {
    const row = loopSheet(facts, wide, { first: bar, last: bar });
    const line = { from: bar, to: bar + row.cols - 1 };
    const { bars, space, w, head } = planLine(facts, row, line, { repeat: { from: bar, to: bar }, end: bar });
    if (row.cols > 1) faint += 1;
    assert.equal(space, wide.space, `bar ${bar}: nothing is drawn smaller for the bars nobody plays`);
    assert.ok(Math.abs(head + bars.reduce((sum, one) => sum + one.w, 0) - w) < 0.01, `bar ${bar}: the row is full`);
    // There are only as many as leave the loop the room it likes, with the signs at its ends.
    const asks = bars.reduce((sum, { index, lead, tail, beside }) => {
      const { liked, least } = barNeeds(facts.notation.measures[index], facts.hands, beside);
      return sum + lead + tail + (index > bar ? least : liked);
    }, 0);
    assert.ok(row.cols === 1 || asks * space <= w - head, `bar ${bar}: ${row.cols} bars ask for ${asks * space} of ${w - head} px`);
  }
  assert.ok(faint > 0.9 * loops, `${faint} times of ${loops} there is room for a bar behind it`);
  const rows = sheetFor(facts, scoreFor(390, 595, facts, { like: 10 }), 1);
  assert.equal(rows.unit, 'row');
  assert.equal(loopSheet(facts, rows, { first: 20, last: 20 }), rows);
});

test('loopSheet: in a loop that goes round the bars with the signs have room enough, as large as the others and on their staff', (t) => {
  // Rooms in which that was tight at some place of the song, and at the end one in which it nowhere is.
  const rooms = [
    [674, 299, 10], [701, 314, 10], [1024, 308, 10], [1366, 404, 12.5], [1440, 336, 12.5], [1512, 352, 12.5], [614, 184, 10],
    [1200, 474, 12.5],
  ];
  const seen = { loops: 0, smaller: 0, fewer: 0 };
  for (const facts of [...HANDS.map((hands) => song.chart(hands)), chartOf(PIECES.metres)].map(scoreFacts)) {
    const { notation: { measures }, bars: { length }, hands } = facts;
    for (const [w, h, like] of rooms) {
      for (const grain of [1, 1 / 2]) {
        const sheet = sheetFor(facts, scoreFor(w, h, facts, { like }), grain);
        for (let first = 0; sheet.unit === 'bar' && first < length; first++) {
          const last = first + sheet.cols + (first === 0 && sheet.pickup ? 1 : 0);
          if (last >= length) break;
          // The cells of the loop, and how much the tighter of its ends has of the least it can do with, in notes as large as the others'.
          const cellsOn = (one) => {
            const plans = [];
            for (let bar = first; bar <= last; bar = plans.at(-1).bars.at(-1).index + 1) {
              const line = { from: bar, to: bar === 0 && one.pickup ? 1 : bar };
              plans.push(planLine(facts, one, line, { repeat: { from: first, to: last }, end: last, cell: 1 }));
            }
            const shareOf = ({ index, w: wide, lead, tail, beside }) => {
              const { tight, least } = barNeeds(measures[index], hands, beside);
              return (wide / one.space - lead - tail) / Math.max(tight, least / 1.15);
            };
            return { plans, share: Math.min(...[plans[0], plans.at(-1)].flatMap((plan) => plan.bars.map(shareOf))) };
          };
          const round = loopSheet(facts, sheet, { first, last });
          const loop = `${hands.join('')} at ${w}x${h}, ${1 / grain} px to one, bars ${first} to ${last}`;
          const where = `${loop}: ${round.cols} of ${round.space} px`;
          const { plans, share } = cellsOn(round);
          const usual = usualTops(facts, round);
          assert.ok(share >= 1 - TINY, `${where}, and an end has ${share} of what it needs`);
          for (const { space, tops, bars } of plans) {
            const isLevel = hands.every((hand) => Math.abs(tops[hand] - usual[hand]) < TINY);
            assert.ok(space === round.space && isLevel, `${where}, but bar ${bars[0].index} of ${space} px at ${JSON.stringify(tops)}`);
          }
          seen.loops += 1;
          if (round === sheet) continue;
          assert.ok(cellsOn(sheet).share < 1, `${where}, and nothing asked for that`);
          assert.ok(Math.abs(round.space / grain - Math.round(round.space / grain)) < TINY && Number.isInteger(round.cellW), where);
          const isFewer = round.cols < sheet.cols;
          const least = isFewer || sheet.cols < 3 ? 1 / 1.15 : 0.9; // two bars stay two
          const isNear = round.space >= least * sheet.space && round.cols >= Math.max(2, sheet.cols - 1);
          assert.ok(isNear, `${where}, not ${sheet.cols} of ${sheet.space}`);
          seen[isFewer ? 'fewer' : 'smaller'] += 1;
        }
      }
    }
  }
  assert.ok(seen.smaller > 40 && seen.fewer > 0 && seen.loops > 3 * seen.smaller, JSON.stringify(seen));
  t.diagnostic(JSON.stringify(seen));
});

test('planLine: no ink leaves the sheet, whatever clefs stand at the head of a row and however many signs', () => {
  const treble = { key: [0, false], R: 'C5:24 E5:24 G5:24 C6:24 '.repeat(6), L: 'F4:24 A4:24 C5:24 E5:24 '.repeat(6) };
  const deep = { key: [0, false], R: 'C5:96 '.repeat(40), L: `${'C3+G3:96 '.repeat(20)}C1+G1:96${' C3+G3:96'.repeat(19)}` };
  const pieces = { treble, deep, signs: PIECES.signs, high: PIECES.high, clefs: PIECES.clefs };
  const sheets = [];
  for (const [name, piece] of Object.entries(pieces)) {
    for (const hands of HANDS) sheets.push([`${name}, ${hands}`, scoreFacts(chartOf(piece, hands))]);
  }
  for (const hands of HANDS) sheets.push([`the song, ${hands}`, scoreFacts(song.chart(hands))]);
  for (const [name, facts] of sheets) {
    const { measures, signature } = facts.notation;
    const [last] = facts.hands.slice(-1);
    for (let [w, h] = [340, 150]; w < 1500; w += 97, h = 150 + ((h * 7) % 610)) {
      const layout = scoreFor(w, h, facts, { like: 10 });
      if (!layout) continue;
      const sheet = sheetFor(facts, layout, 1 / 2);
      const alone = sheet.unit === 'bar';
      for (const line of linesOf(facts, sheet)) {
        const plan = planLine(facts, sheet, line);
        const { clef: clefR } = measures[line.from].staves.R;
        const { clef: clefL } = measures[line.from].staves.L;
        const head = engraveHead({ clef: alone ? { R: 'G', L: 'F' } : { R: clefR, L: clefL }, signature }, facts.hands).reach;
        const small = plan.bars.filter(({ clefs }) => clefs.includes(last))
          .map((bar) => smallClef(measures[bar.index].staves[last].clef).reach);
        const reaches = plan.bars.map((bar) => barReach(measures[bar.index], bar.beside)[last]);
        const all = [...reaches, ...small, ...(alone ? [] : [head[last]])];
        const low = plan.tops[last] + Math.max(...all.map(({ bottom }) => bottom)) * plan.space;
        // The line round the block behind the lowest note has its room as well.
        const edge = sheet.rowH - sheet.foot;
        assert.ok(sheet.foot >= 3 && low <= edge + 0.01, `${name} at ${w}x${h}, bars from ${line.from}: ${low} of ${edge} px`);
      }
    }
  }
});

test('planLine: where bars are turned one by one the rare one that has no room in its cell is drawn smaller, as a whole', () => {
  const among = (bar, others) => `${`${others} `.repeat(20)}${bar}${` ${others}`.repeat(20)}`;
  for (const [name, R, L] of [
    ['a run of thirty-seconds', 'C5:3 C#5:3 D5:3 D#5:3 '.repeat(8).trim(), 'C3+G3:96'],
    ['chords as wide as the piano', 'C4+C5+C6+C7:96', 'C1+C2+C3+C4:96'], ['a low bass', 'C5:96', 'A0+E1:96'],
  ]) {
    const facts = scoreFacts(chartOf({ key: [0, false], R: among(R, 'C5:24 D5:24 E5:24 F5:24'), L: among(L, 'C3+G3:96') }));
    const { measures } = facts.notation;
    let small = 0;
    for (const w of [667, 844, 1200]) {
      for (let h = 122; h < 270; h += 7) {
        const sheet = sheetFor(facts, scoreFor(w, h, facts, { like: 10 }), 1 / 2);
        assert.equal(sheet.unit, 'bar', `${w}x${h}`);
        for (let bar = 18; bar <= 22; bar++) {
          const { space, tops, bars: [one] } = planLine(facts, sheet, { from: bar, to: bar }, { cell: 1 });
          const where = `${name}, ${w}x${h}, bar ${bar}: ${space} px`;
          if (bar !== 20) assert.equal(space, sheet.space, where);
          else if (space < sheet.space) small += 1;
          const reach = barReach(measures[bar], one.beside);
          assert.ok(sheet.gap + tops.R + reach.R.top * space >= 0 && sheet.gap + tops.L + reach.L.bottom * space <= h, where);
          const { least } = barNeeds(measures[bar], facts.hands, one.beside);
          assert.ok(one.w / space - one.lead - one.tail > 0.69 * least, `${where}, ${one.w / space} of ${least} spaces`);
        }
      }
    }
    assert.ok(small > 1, `${name}: smaller ${small} times`);
  }
});

test('planLine: a row tells at its end what is new in the one below, but not where a loop turns back', () => {
  const facts = scoreFacts(chartOf({
    key: [0, false], metres: [[4, 4, 2], [3, 4, 2], [4, 4]], R: 'C5:24 '.repeat(24), L: 'C3:24 '.repeat(24),
  }));
  const { measures } = facts.notation;
  assert.deepEqual(measures.map(({ newMetre }) => newMetre), [true, false, true, false, true, false, false].slice(0, measures.length));
  const sheet = { ...sheetFor(facts, scoreFor(390, 595, facts, { like: 10 }), 1), rows: 2, cols: 2, unit: 'row' };
  const ending = (signs) => planLine(facts, sheet, { from: 0, to: 1 }, signs);
  const [plain, turning] = [ending({}), ending({ repeat: { from: 0, to: 1 } })];
  const metre = ({ bars: [, bar], space }) => {
    const made = engraveBar(measures[1], { width: bar.w / space - bar.lead - bar.tail, hands: facts.hands, ...bar.beside });
    return made.staves.R.items.filter(({ role, x }) => role === 'metre' && x > made.right).length;
  };
  assert.deepEqual([plain.bars[1].beside.last, plain.bars[1].beside.next], [true, measures[2]]);
  assert.ok(metre(plain) > 0, 'three quarters are announced');
  assert.equal(metre(turning), 0);
  const row = measures.slice(0, 2);
  assert.deepEqual(plain.bars.map((bar) => bar.beside.row), [row, row], 'so that an 8va is level all along the row');
});

// ------------------------------------------------------------------------------------------- the turning

const GRIDS = [[1, 2], [1, 3], [1, 4], [1, 6], [2, 1], [3, 1], [4, 1], [2, 2], [2, 3], [3, 3], [4, 6]]; // rows and cols
const rulesFor = (facts, [rows, cols], more = {}) => ({
  bars: facts.bars, barOf: facts.barOf, cols: rows > 1 ? cols : 1, units: rows > 1 ? rows : cols, pickup: facts.pickup,
  range: { from: 0, to: facts.barOf.length - 1 }, loop: false, ...more,
});
const show = ({ lines, when, at }) => lines.map((line, i) => {
  if (!line) return 'end';
  return `${line.from}${line.to > line.from ? `..${line.to}` : ''}${i === at ? '!' : when[i] === 'past' ? '-' : ''}`;
}).join(' ');
const same = (one, other) => (one && other ? one.from === other.from && one.to === other.to : one === other);

/**
 * The reader: goes through steps one after the other, as they are played, and looks at the page at each of them.
 * @returns {{ page: object, turned: number, waits: number }}  the last page, how often a line was turned, and the most lines that
 *   showed what had been played after the first step of a line was done, although something follows that they could show
 */
function follow(rules, steps, where, before = null) {
  const { bars, barOf, units, range, loop, leads = false } = rules;
  const [first, last] = [barOf[range.from], barOf[range.to]];
  let page = before;
  let turned = 0;
  let waits = 0;
  for (const step of steps) {
    const next = turnPage(page, step, rules);
    const at = `${where}, step ${step} (bar ${barOf[step]}): ${show(next)}${page ? ` after ${show(page)}` : ''}`;
    const line = next.lines[next.at];
    assert.ok(line && line.from <= barOf[step] && barOf[step] <= line.to, `${at}: play is in the line it says`);
    assert.equal(next.when[next.at], 'now', at);

    // What is read after the present line: line after line without a gap, from its last bar on, or, where a loop closes in it,
    // from the beginning of that. A loop that stands still is printed as it is in the song. Only lines in which nothing is struck may
    // be left out, and only so many that what is struck after them would else not be in sight.
    let from = line;
    let ahead = 0;
    for (let k = 1; k < units; k++) {
      const i = (next.at + k) % units;
      if (next.when[i] !== 'later' || (next.still && i === 0)) break;
      const behind = ({ from: a, to: b }) => {
        const bar = !next.still && loop && a <= last && b >= last ? first : b + 1;
        const end = Math.min(bars.length, bar + rules.cols + (rules.pickup && bar === 0 ? 1 : 0));
        return bar < bars.length ? { from: bar, to: end - 1 } : null;
      };
      const isSilent = (line) => bars[line.from].firstStep > bars[line.to].lastStep;
      let follows = behind(from);
      from = next.lines[i];
      let passed = 0;
      for (; follows && !same(follows, from) && isSilent(follows); passed++) follows = behind(follows);
      assert.ok(same(follows, from), `${at}: line ${i} goes on where the eye comes from`);
      assert.ok(!passed || passed >= units - 1, `${at}: ${passed} silent lines are passed over`);
      assert.equal(next.cuts.includes(i), i > 0 && passed > 0, `${at}: and that is told`);
      if (!from) break;
      ahead += 1;
    }

    // Nothing that is read or still to be read has changed, and what has been turned was turned after the first step of a line,
    // or at the only one it has. The bar of a step may only come with the step where nothing is struck in the line before it, or,
    // in play-along, where a single step is: the bar that still sounds is what has to be in sight there.
    if (page) {
      const begun = step > Math.max(range.from, bars[line.from].firstStep)
        || (!leads && step === Math.min(range.to, bars[line.to].lastStep));
      const beside = page.when[(page.at + 1) % units] === 'later' ? page.lines[(page.at + 1) % units] : null;
      const silent = beside !== null && bars[beside.from].firstStep > bars[beside.to].lastStep && !next.still;
      const { from: start, to: end } = page.lines[page.at];
      const single = leads && Math.max(range.from, bars[start].firstStep) === Math.min(range.to, bars[end].lastStep);
      const late = !page.lines.some((one) => one && one.from <= barOf[step] && barOf[step] <= one.to);
      if (late) assert.ok(single, `${at}: the bar was not in sight before`);
      if (silent && next.at !== page.at) assert.ok(next.lines.includes(beside) || begun, `${at}: the silent line is gone`);
      const sounds = barOf[step === range.from ? range.to : step - 1];
      const there = next.lines.some((one) => one && one.from <= sounds && sounds <= one.to);
      if (leads && !silent) assert.ok(there, `${at}: the line still runs through bar ${sounds}`);
      next.lines.forEach((one, i) => {
        if (one === page.lines[i]) return;
        turned += 1;
        assert.ok(!same(one, page.lines[i]), `${at}: line ${i} is another one with the same bars`);
        assert.ok(page.when[i] === 'past' || i === page.at || (silent && begun), `${at}: line ${i} was still to be read`);
        assert.ok(i !== next.at || late, `${at}: the line play is in was changed under the eye`);
        assert.ok(one, `${at}: line ${i} was cleared for nothing`);
        assert.ok(begun || late || single, `${at}: line ${i} was turned while the first step of this one was still to be struck`);
      });
      // Where the song ends behind what is ahead nothing asks for the place of what has been played.
      if (begun && !next.still && from && (loop || from.to < bars.length - 1)) {
        const left = next.lines.filter((one, i) => i !== next.at && next.when[i] === 'past').length;
        waits = Math.max(waits, left);
        assert.equal(ahead, units - 1, `${at}: so many lines are ahead`);
      }
    }
    page = next;
  }
  return { page, turned, waits };
}

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test('turnPage: once through the song, what comes next is always there and nothing that is read ever moves', () => {
  for (const [hands, chart] of CHARTS) {
    const facts = scoreFacts(chart);
    for (const grid of GRIDS) {
      for (const leads of [false, true]) {
        const rules = rulesFor(facts, grid, { leads });
        const where = `${hands} ${grid.join('x')}${leads ? ' by the clock' : ''}`;
        const { page, turned, waits } = follow(rules, range(0, facts.barOf.length - 1), where);
        assert.equal(waits, 0, 'what has been played has made room as soon as the first step of a line is done');
        const lines = 1 + Math.ceil((facts.bars.length - 1 - rules.cols) / rules.cols);
        const silent = facts.bars.filter((bar) => bar.firstStep > bar.lastStep).length; // they may be passed over
        assert.ok(turned >= lines - rules.units - silent, `${where}: turned ${turned} times`);
        assert.ok(page.lines.some((line) => line && line.to === facts.bars.length - 1));
      }
    }
  }
});

test('turnPage: the page of two rows, bar by bar', () => {
  const facts = scoreFacts(song.chart('both'));
  const rules = rulesFor(facts, [2, 1], { pickup: false });
  const at = (bar, nth = 0) => facts.bars[bar].firstStep + nth;
  let page = turnPage(null, at(10), rules);
  const steps = [[10, 1], [10, 3], [11, 0], [11, 1], [11, 2], [12, 0], [12, 1]].map(([bar, nth]) => {
    page = turnPage(page, at(bar, nth), rules);
    return show(page);
  });
  assert.deepEqual(steps, ['10! 11', '10! 11', '10- 11!', '12 11!', '12 11!', '12! 11-', '12! 13']);
  assert.deepEqual(page.cuts, [], 'the page is read as it stands');
  assert.deepEqual(turnPage(page, at(13, 1), rules).cuts, [1], 'the lower row comes before the upper one');

  // Three bars in one row: the edge of what has been turned goes through it from the left to the right.
  const three = rulesFor(facts, [1, 3], { pickup: false });
  let cuts = turnPage(null, at(20), three);
  const seen = [[21, 1], [22, 1], [23, 1]].map(([bar, nth]) => {
    cuts = turnPage(cuts, at(bar, nth), three);
    return `${show(cuts)} | ${cuts.cuts}`;
  });
  assert.deepEqual(seen, ['23 21! 22 | 1', '23 24 22! | 2', '23! 24 25 | ']);
});

test('turnPage: a line with one step is turned to as that is due, and those with none make way for the next that has some', () => {
  // The bars of a hand that strikes 3, 1, 1, 0, 0, 2 and 2 times.
  const bars = [];
  const barOf = [];
  [3, 1, 1, 0, 0, 2, 2].forEach((count, bar) => {
    bars.push({ firstStep: barOf.length, lastStep: barOf.length + count - 1 });
    for (let i = 0; i < count; i++) barOf.push(bar);
  });
  const walk = (units, more = {}) => {
    const rules = { bars, barOf, cols: 1, units, range: { from: 0, to: barOf.length - 1 }, loop: false, ...more };
    let page = null;
    return barOf.map((_, step) => {
      page = turnPage(page, step, rules);
      return show(page);
    });
  };
  //                        bar 0, three steps         bar 1     bar 2    bar 5, two steps      bar 6, two
  assert.deepEqual(walk(1), ['0!', '0!', '0!', '1!', '2!', '5!', '5!', '6!', '6!']);
  assert.deepEqual(walk(2), ['0! 1', '0! 1', '0! 1', '2 1!', '2! 5', '2- 5!', '6 5!', '6! 5-', '6! 5-']);
  assert.deepEqual(walk(3), ['0! 1 2', '0! 1 2', '0! 1 2', '5 1! 2', '5 6 2!', '5! 6 2-', '5! 6 2-', '5- 6! 2-', '5- 6! 2-']);
  // In play-along the clock is still in the bar of the step before: that one stays until the next step is struck.
  const leads = { leads: true };
  assert.deepEqual(walk(2, leads), ['0! 1', '0! 1', '0! 1', '0- 1!', '2! 1-', '2- 5!', '6 5!', '6! 5-', '6! 5-']);
  assert.deepEqual(walk(3, leads), ['0! 1 2', '0! 1 2', '0! 1 2', '0- 1! 2', '5 1- 2!', '5! 6 2-', '5! 6 2-', '5- 6! 2-', '5- 6! 2-']);
  // Where there is room for a silent bar and for what comes after the next one as well nothing is left out.
  assert.deepEqual(walk(4).slice(0, 6), ['0! 1 2 3', '0! 1 2 3', '0! 1 2 3', '4 1! 2 3', '4 5 2! 3', '4- 5! 2- 3-']);
});

test('turnPage: where the song ends nothing is cleared, and there is only room behind its last bar on a page that began near it', () => {
  const facts = scoreFacts(song.chart('both'));
  const last = facts.bars.length - 1;
  const walk = (grid, from, more = {}) => {
    const rules = rulesFor(facts, grid, { pickup: false, ...more });
    let page = null;
    const seen = [];
    for (let step = facts.bars[from].firstStep; step < facts.barOf.length; step++) {
      page = turnPage(page, step, rules);
      const text = `${show(page)}${page.cuts.length ? ` | ${page.cuts}` : ''}`;
      if (text !== seen[seen.length - 1]) seen.push(text);
    }
    return seen;
  };
  assert.equal(last, 74);
  // Four bars in one row, as in a wide window: the last one comes to stand at the left, the edge of what has been turned behind it, and
  // the bars that were played before it stay where they are.
  assert.deepEqual(walk([1, 4], 70), [
    '70! 71 72 73', '70- 71! 72 73', '74 71! 72 73 | 1', '74 71- 72! 73 | 1', '74 71- 72- 73! | 1', '74! 71- 72- 73- | 1',
  ]);
  assert.deepEqual(walk([1, 3], 71), ['71! 72 73', '71- 72! 73', '74 72! 73 | 1', '74 72- 73! | 1', '74! 72- 73- | 1']);
  assert.deepEqual(walk([2, 1], 73), ['73! 74', '73- 74!']);
  // A page that is laid out so near the end has room behind it, and nothing is ever to be read to the right of that.
  assert.deepEqual(walk([1, 4], 73), ['73! 74 end end', '73- 74! end end']);
  assert.deepEqual(walk([1, 4], 73, { leads: true }), ['73! 74 end end', '73- 74! end end']);
  // Back over the last bars goes through what stands there still.
  const rules = rulesFor(facts, [1, 4], { pickup: false });
  let page = null;
  for (let step = facts.bars[70].firstStep; step < facts.barOf.length; step++) page = turnPage(page, step, rules);
  const back = [73, 72, 71, 70].map((bar) => {
    page = turnPage(page, facts.bars[bar].lastStep, rules);
    return show(page);
  });
  assert.deepEqual(back, ['74 71- 72- 73!', '74 71- 72! 73', '74 71! 72 73', '70! 71 72 73']);
  assert.equal(nextTurn(turnPage(null, facts.bars[last].firstStep, rules), rules), null);
});

test('turnPage: the very same page as long as nothing changes, so that a step costs nothing', () => {
  const facts = scoreFacts(song.chart('both'));
  const rules = rulesFor(facts, [2, 1]);
  const pages = new Set();
  let page = null;
  for (const step of range(0, facts.barOf.length - 1)) {
    page = turnPage(page, step, rules);
    assert.equal(turnPage(page, step, rules), page);
    pages.add(page);
  }
  assert.ok(pages.size < 2.1 * facts.bars.length, `${pages.size} pages for ${facts.bars.length} bars`);
});

test('turnPage: every loop that has room stands still; a longer one goes round behind its end', () => {
  let still = 0;
  let round = 0;
  // The last loops of the song end with its last bar, and those of the hand that holds are all there are.
  for (const [[hands, chart], begins] of [[CHARTS[0], [0, 1, 4, 10, 17, 40, 70]], [CHARTS[3], range(0, holding.bars.length - 1)]]) {
    const facts = scoreFacts(chart);
    const { bars } = facts;
    const struck = (bar) => bar < bars.length && bars[bar].firstStep <= bars[bar].lastStep;
    for (const grid of GRIDS) {
      for (const pickup of [true, false]) {
        for (const first of begins) {
          for (let length = 1; length <= 9; length++) {
            const last = first + length - 1;
            if (!struck(first) || !struck(last)) continue; // a stretch begins and ends with a step
            const stretch = { from: bars[first].firstStep, to: bars[last].lastStep };
            const leads = (first + length) % 2 === 0; // either way of going on, by turns
            const rules = rulesFor(facts, grid, { pickup, range: stretch, loop: true, leads });
            const where = `${hands}, ${grid.join('x')}, bars ${first} to ${last}${leads ? ' by the clock' : ''}`;
            const steps = [1, 2, 3].flatMap(() => range(stretch.from, stretch.to));
            const { page, turned } = follow(rules, steps, where);
            const fits = length <= rules.cols * rules.units + (pickup && first === 0 ? 1 : 0);
            assert.equal(page.still, fits, `${where}: whether it has room`);
            if (fits) {
              still += 1;
              assert.equal(turned, 0, `${where}: turned ${turned} times`);
              assert.equal(page.lines[0].from, first, `${where}: it begins at the top left`);
            } else {
              round += 1;
              // Without the lines in which nothing is struck a loop may have room all the same.
              const sounding = page.lines.length > 1 && page.lines.every((line) => line && line.from >= first && line.from <= last);
              const isIn = (bar) => page.lines.some((line) => line && line.from <= bar && line.to >= bar);
              const all = steps.every((step) => isIn(rules.barOf[step]));
              assert.ok(turned > 0 || (sounding && all), `${where}: ${show(page)}`);
            }
          }
        }
      }
    }
  }
  assert.ok(still > 100 && round > 100, `${still} and ${round}`);
});

test('turnPage: Back within what is in sight moves nothing; beyond it, and wherever play is put, the page begins with that bar', () => {
  const facts = scoreFacts(song.chart('both'));
  const last = facts.barOf.length - 1;
  for (const grid of GRIDS) {
    const rules = rulesFor(facts, grid);
    let page = null;
    let inside = 0;
    for (let step = 0; step <= last; step++) {
      page = turnPage(page, step, rules);
      if (!step) continue;
      const back = turnPage(page, step - 1, rules);
      const seen = page.lines.some((line) => line && line.from <= facts.barOf[step - 1] && line.to >= facts.barOf[step - 1]);
      if (seen) {
        inside += 1;
        assert.ok(page.lines.every((line, i) => line === back.lines[i]), `${grid.join('x')}: back to step ${step - 1}: ${show(back)}`);
        // On again: what stands there is what stood there.
        const again = turnPage(back, step, rules);
        assert.ok(page.lines.every((line, i) => line === again.lines[i]), `${grid.join('x')}: on to step ${step}: ${show(again)}`);
      } else assert.equal(back.lines[0].from, facts.barOf[step - 1], `${grid.join('x')}: back to step ${step - 1}: ${show(back)}`);
    }
    assert.ok(inside > 0.9 * last, `${inside} of ${last} steps back are in sight`);

    for (const [from, to] of [[0, 700], [700, 30], [last, 0], [40, last]]) {
      const there = turnPage(turnPage(null, from, rules), to, rules);
      assert.deepEqual([there.at, there.lines[0].from, there.cuts], [0, facts.barOf[to], []], show(there));
      assert.ok(there.when.every((one, i) => one === (i ? 'later' : 'now')));
    }
  }
});

test('turnPage: played to its end the stretch stays where it is, with its last bar in sight', () => {
  const facts = scoreFacts(song.chart('both'));
  const over = facts.barOf.length; // what the session reports then
  for (const grid of GRIDS) {
    const rules = rulesFor(facts, grid, { range: { from: facts.bars[10].firstStep, to: facts.bars[17].lastStep } });
    const { page } = follow(rules, range(rules.range.from, rules.range.to), grid.join('x'));
    const done = turnPage(page, over, rules);
    const { from, to } = done.lines[done.at];
    assert.ok(from <= 17 && to >= 17, show(done));
    assert.ok(page.lines.every((line, i) => i !== page.at || line === done.lines[i]));
    // And from the beginning.
    const again = turnPage(done, rules.range.from, rules);
    assert.ok(again.lines[again.at].from <= 10 && again.lines[again.at].to >= 10, show(again));
  }
});

test('isShort: there is room behind the last bar of the song where that does not fill its line, and nowhere else', () => {
  const facts = scoreFacts(song.chart('both'));
  assert.ok(facts.pickup);
  const last = facts.bars.length - 1; // 0 is the pickup, so the song has as many full bars
  for (const cols of [1, 2, 3, 4]) {
    const rules = rulesFor(facts, [2, cols]);
    let page = null;
    const shorts = [];
    for (let step = 0; step < facts.barOf.length; step++) {
      page = turnPage(page, step, rules);
      for (const line of page.lines) if (line && isShort(line, rules)) shorts.push(line);
    }
    // Read on from the beginning the last line holds what is left over.
    const left = last % cols;
    assert.equal(shorts.length > 0, left > 0, `${cols} bars to a line`);
    assert.ok(shorts.every(({ from, to }) => to === last && to - from + 1 === left), JSON.stringify(shorts[0]));
  }
});

test('nextTurn: on a sheet of one bar the next one is drawn ahead as well', () => {
  const facts = scoreFacts(song.chart('both'));
  const rules = rulesFor(facts, [1, 1], { pickup: false });
  let page = null;
  let said = null;
  for (let step = 0; step < facts.barOf.length; step++) {
    const next = turnPage(page, step, rules);
    if (page && next.lines[0] !== page.lines[0]) assert.deepEqual(said, { unit: 0, line: next.lines[0] }, `step ${step}`);
    page = next;
    said = nextTurn(page, rules);
  }
  assert.equal(said, null, 'nothing comes after the last one');
});

test('nextTurn: a loop that is in sight as a whole, but for its silent bars, has nothing that is turned', () => {
  // Bars of one step, two silent ones in the middle.
  const bars = [[0, 0], [1, 1], [2, 1], [2, 1], [2, 2], [3, 3]].map(([firstStep, lastStep]) => ({ firstStep, lastStep }));
  const rules = { bars, barOf: [0, 1, 4, 5], cols: 1, units: 3, range: { from: 0, to: 2 }, loop: true };
  let page = null;
  for (const step of [0, 1, 2, 0, 1, 2, 0]) {
    page = turnPage(page, step, rules);
    assert.equal(show({ ...page, at: -1, when: [] }), '0 1 4');
    assert.equal(nextTurn(page, rules), null, `step ${step}`);
  }
});

test('nextTurn: says which line is turned next, every time', () => {
  const facts = scoreFacts(song.chart('both'));
  const stretch = { from: facts.bars[4].firstStep, to: facts.bars[16].lastStep };
  let told = 0;
  for (const grid of GRIDS) {
    for (const loop of [false, true]) {
      const rules = rulesFor(facts, grid, loop ? { loop, range: stretch } : {});
      const steps = loop ? [1, 2, 3].flatMap(() => range(stretch.from, stretch.to)) : range(0, facts.barOf.length - 1);
      let page = null;
      let said = null;
      for (const step of steps) {
        const next = turnPage(page, step, rules);
        const news = page ? next.lines.flatMap((line, i) => (line && line !== page.lines[i] ? [{ unit: i, line }] : [])) : [];
        if (news.length) {
          assert.equal(news.length, 1);
          assert.deepEqual(news[0], said, `${grid.join('x')}, step ${step}: ${show(next)}`);
          told += 1;
        }
        page = next;
        said = nextTurn(page, rules);
        if (page.still) assert.equal(said, null);
      }
    }
  }
  assert.ok(told > 300, `${told} turns`);
});
