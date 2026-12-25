// Tests for the display data the parts draw from (view-data.js), on the real chart of the built-in song
// for all three choices of hands. The numbers they measure are printed as diagnostics.
// Run with: node --test piano/tests/view-data.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildChart } from '../chart.js';
import { decodeSong } from '../song.js';
import { isBlackKey } from '../theory.js';
import {
  buildDisplay, chartFacts, displayKey, keyBox, keysIn, LETTER_SHIFT_MAX, letterKeys, PIANO, rehearsalLetter, stepsAhead, whiteIndex, whiteKey,
  whiteSpan,
} from '../view-data.js';
import { layoutFor } from '../view-layout.js';
import { FIXTURE_NAMES, fixtures, fixtureTools, MIC_ERROR_CODES } from './fixtures/models.js';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const song = decodeSong(JSON.parse(readFileSync(path.join(pianoDir, 'songs', 'where-is-my-husband.json'), 'utf8')));
const HANDS = ['both', 'right', 'left'];
const charts = Object.fromEntries(HANDS.map((hands) => [hands, buildChart(song, { hands })]));
const PPQ = song.ppq;
const SIXTEENTH = PPQ / 4;

// The sizes ui-build.md names for the checks of every part, and the two smallest phones.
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

const layoutOf = (chart, [width, height]) => layoutFor(width, height, chartFacts(chart));
const displayOf = (chart, size) => {
  const layout = layoutOf(chart, size);
  return { layout, display: buildDisplay(chart, layout) };
};
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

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
  assert.deepEqual(keysIn(23, 8), [60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72]);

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
  for (const hands of HANDS) {
    const facts = chartFacts(charts[hands]);
    assert.deepEqual(facts, { hands, whiteRight: 18, whiteLeft: 23, whiteBoth: 38, chordRight: 4, chordLeft: 3 });
  }
  t.diagnostic('white keys a section needs at most: right hand 18, left hand 23, both on one keyboard 38; largest chord: right 4 keys, left 3');
  assert.deepEqual(chartFacts(null), { hands: 'both', whiteRight: 18, whiteLeft: 20, whiteBoth: 36, chordRight: 4, chordLeft: 3 });
});

test('names follow the key: flats in this song, sharps in a sharp key', () => {
  const { display } = displayOf(charts.both, [390, 844]);
  assert.equal(display.flats, true);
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
  assert.equal(sharpDisplay.flats, false);
  assert.deepEqual(sharpDisplay.steps.map((step) => step.R.names), [['G#'], ['F#']]);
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
  for (const hands of HANDS) {
    const chart = charts[hands];
    for (const size of SIZES) {
      const { layout, display } = displayOf(chart, size);
      const cap = layout.strip.gapCap;
      assert.equal(display.x.length, chart.steps.length);
      assert.equal(display.x[0], 0);
      for (let i = 1; i < chart.steps.length; i++) {
        const gap = (chart.steps[i].tick - chart.steps[i - 1].tick) / SIXTEENTH;
        const slots = display.x[i] - display.x[i - 1];
        const least = chart.steps[i].bar !== chart.steps[i - 1].bar ? 1.5 : 1;
        assert.ok(slots >= least - 1e-9, `${hands} ${size}: step ${i} is ${slots} slots after the one before`);
        assert.ok(slots <= cap + 1e-9, `${hands} ${size}: step ${i} is ${slots} slots after the one before, cap ${cap}`);
        if (gap <= 4 && gap >= least && gap <= cap) assert.ok(Math.abs(slots - gap) < 1e-9, `${hands} ${size}: a gap of ${gap} sixteenths keeps its length`);
        if (gap > 4) assert.ok(slots < gap, `${hands} ${size}: a gap of ${gap} sixteenths is shortened`);
        assert.equal(display.steps[i].x, display.x[i]);
      }
    }
    const phone = displayOf(chart, [360, 640]);
    const wide = displayOf(chart, [1440, 900]);
    t.diagnostic(
      `${hands}: ${chart.steps.length} steps, longest gap ${phone.display.axis.longestGap} sixteenths; shortened gaps: ` +
        `${phone.display.axis.compressed} on a 360 px phone (cap ${phone.layout.strip.gapCap} slots), ${wide.display.axis.compressed} at 1440 px (cap ${wide.layout.strip.gapCap})`,
    );
  }
});

test('xAt puts every step at its place and runs evenly between steps', () => {
  for (const hands of HANDS) {
    const chart = charts[hands];
    const { display } = displayOf(chart, [390, 844]);
    for (const step of chart.steps) {
      assert.ok(Math.abs(display.xAt(step.time) - display.x[step.index]) < 1e-6, `step ${step.index}`);
      assert.ok(Math.abs(display.xAtTick(step.tick) - display.x[step.index]) < 1e-9);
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
      const middle = display.xAtTick((a.tick + b.tick) / 2);
      assert.ok(Math.abs(middle - (display.x[i - 1] + display.x[i]) / 2) < 1e-9, 'half way in time is half way on the axis');
    }
    // Before the first step and after the last the axis goes on, a slot to a sixteenth, as far as the cap.
    assert.ok(Math.abs(display.xAtTick(chart.steps[0].tick - SIXTEENTH) - (display.x[0] - 1)) < 1e-9);
    assert.ok(display.length >= display.x[display.x.length - 1]);
  }
});

test('stepsBetween finds the steps in a stretch of the axis', () => {
  const { display } = displayOf(charts.both, [390, 844]);
  const brute = (from, to) => {
    const inside = [];
    display.x.forEach((x, i) => {
      if (x >= from && x <= to) inside.push(i);
    });
    return inside.length ? [inside[0], inside[inside.length - 1]] : null;
  };
  for (let from = -10; from < display.length + 10; from += 13.37) {
    for (const width of [0.5, 3, 12, 40]) {
      const [first, last] = display.stepsBetween(from, from + width);
      const expected = brute(from, from + width);
      if (expected) assert.deepEqual([first, last], expected);
      else assert.ok(first > last, `nothing between ${from} and ${from + width}`);
    }
  }
});

test('bar lines stand at their downbeats and beat lines between them', () => {
  for (const hands of HANDS) {
    const chart = charts[hands];
    const { display } = displayOf(chart, [390, 844]);
    let before = -Infinity;
    for (const bar of display.bars) {
      assert.ok(bar.x >= before, `bar ${bar.number}`);
      before = bar.x;
      if (bar.firstStep <= bar.lastStep && chart.steps[bar.firstStep].tick === bar.tick) assert.ok(Math.abs(bar.x - display.x[bar.firstStep]) < 1e-9);
    }
    assert.equal(display.beats.length, chart.bars.reduce((all, bar) => all + bar.num - 1, 0));
    for (const beat of display.beats) {
      const bar = display.bars.find((candidate) => candidate.number === beat.bar);
      assert.ok(beat.x >= bar.x - 1e-9);
    }
  }
});

test('a phone always has two whole steps in sight ahead of the one that is due', (t) => {
  for (const hands of HANDS) {
    const chart = charts[hands];
    for (const size of SIZES) {
      const { layout, display } = displayOf(chart, size);
      const counts = [];
      const beats = [];
      for (let i = 0; i < chart.steps.length; i++) {
        const ahead = stepsAhead(display, layout.strip, i);
        const left = chart.steps.length - 1 - i;
        assert.ok(ahead >= Math.min(2, left), `${hands} ${size}: only ${ahead} whole steps ahead of step ${i}`);
        if (left >= 2) {
          counts.push(ahead);
          beats.push((chart.steps[i + ahead].tick - chart.steps[i].tick) / PPQ);
        }
      }
      const wholeBar = beats.filter((value) => value >= 4).length / beats.length;
      if ((size[0] === 360 && size[1] === 640) || (size[0] === 390 && size[1] === 844) || (size[0] === 844 && size[1] === 390) || size[0] === 1440) {
        t.diagnostic(
          `${hands} at ${size.join('x')}: now-line at ${layout.strip.nowX} px of ${layout.strip.w}, ${layout.strip.slot} px a sixteenth; whole steps ahead: least ` +
            `${Math.min(...counts)}, median ${median(counts)}; beats ahead: least ${Math.min(...beats).toFixed(2)}, median ${median(beats).toFixed(2)}; ` +
            `a whole bar or more in sight at ${(wholeBar * 100).toFixed(0)}% of the steps`,
        );
      }
      // The now-line stays near the left: at most a quarter of the way along.
      assert.ok(layout.strip.nowX <= 0.25 * layout.strip.w, `${size}: now-line at ${layout.strip.nowX} of ${layout.strip.w}`);
    }
  }
});

test('a key is held only while a finger should be on it', (t) => {
  for (const hands of HANDS) {
    const chart = charts[hands];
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
      for (const midi of all) assert.ok(step.held.includes(midi), `${hands}: step ${i} holds ${midi}, which the chart does not say is sounding`);
      if (all.length) heldSteps += 1;
      heldKeys += all.length;
      pedalOnly += step.held.filter((midi) => !all.includes(midi)).length;
    });
    t.diagnostic(`${hands}: ${heldSteps} of ${chart.steps.length} steps have a key held by a finger (${heldKeys} held keys in all); ${pedalOnly} keys that only ring in the pedal are not drawn`);
  }
});

test('"the same again" and the repeat count are said of one hand striking the very same keys', (t) => {
  for (const hands of HANDS) {
    const chart = charts[hands];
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
    t.diagnostic(`${hands}: ${stats.slashes} strikes written as a slash, ${stats.runs} runs of the same keys, the longest ${stats.longest} strikes`);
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
    const struck = new Set();
    for (const strike of display.contextStrikes) {
      assert.equal(strike.hand, other);
      assert.ok(strike.holdTo >= strike.x);
      for (const key of strike.keys) struck.add(`${strike.tick}:${key}`);
    }
    assert.equal(display.contextStrikes.reduce((all, strike) => all + strike.keys.length, 0), chart.context.length, 'every note of the other hand is in one strike');
    t.diagnostic(`${hands}: the other hand has a key down at ${withContext} of ${chart.steps.length} steps; ${display.contextStrikes.length} strikes of it for the strip`);
  }
});

test('key windows hold for a whole section wherever it fits, and move only while the hand rests', (t) => {
  for (const hands of HANDS) {
    const chart = charts[hands];
    const lines = [];
    for (const size of SIZES) {
      const { layout, display } = displayOf(chart, size);
      assert.equal(display.windows.length, layout.panels.length);
      const told = [];
      display.windows.forEach((plan, p) => {
        const panel = layout.panels[p];
        assert.equal(plan.hand, panel.hand);
        assert.equal(plan.white, panel.white);
        assert.equal(plan.at.length, chart.steps.length);
        assert.ok(plan.list.length >= 1);
        for (const window of plan.list) {
          assert.equal(window.count, panel.white);
          assert.ok(window.low >= 0 && window.low + window.count <= PIANO.white, 'a window stays on the piano');
        }
        assert.equal(plan.cut, 0, `${hands} ${size}: every step fits its window`);
        assert.equal(plan.movesHeld, 0, `${hands} ${size}: no window moves under a finger`);

        // Every key the panel has to show at a step lies wholly inside the window of that step.
        const shows = (hand) => panel.hand === 'B' || panel.hand === hand;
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
          for (const midi of neededAt(i)) {
            const box = keyBox(midi, window.low, panel.keyW);
            assert.ok(box.x >= -1e-6 && box.x + box.w <= width + 1e-6, `${hands} ${size} panel ${panel.hand}: key ${midi} of step ${i} is outside its window`);
          }
        }

        // A section that fits is shown in one window from its first key to its last.
        let moves = 0;
        for (let i = 1; i < chart.steps.length; i++) if (plan.at[i] !== plan.at[i - 1]) moves += 1;
        assert.equal(plan.moves, moves);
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
        told.push(`${panel.hand}${panel.context ? ' (context)' : ''} ${panel.white} keys of ${panel.keyW.toFixed(1)} px: ${plan.moves} moves, ${fitting}/10 sections in one window`);
      });
      lines.push(`${size.join('x')} ${layout.arrangement}: ${told.join('; ')}`);
    }
    for (const line of lines) t.diagnostic(`${hands} ${line}`);
  }
});

test('a window that must move inside a section does so where the hand has rested longest', () => {
  // One hand, one section, two places three octaves apart with a bar of rest between them, and a
  // window of two octaves: the only sensible move is in the rest.
  const notes = [];
  for (let i = 0; i < 8; i++) notes.push({ tick: i * 240, dur: 200, midi: 48 + (i % 5), hand: 'R', vel: 80 });
  for (let i = 0; i < 8; i++) notes.push({ tick: 3840 + i * 240, dur: 200, midi: 84 + (i % 5), hand: 'R', vel: 80 });
  const chart = buildChart({ ppq: 480, notes }, { hands: 'right' });
  const layout = layoutFor(360, 640, chartFacts(chart));
  const display = buildDisplay(chart, layout);
  const plan = display.windows[0];
  assert.equal(layout.panels[0].hand, 'R');
  assert.ok(whiteSpan(48, 88) > layout.panels[0].white, 'the section is wider than the window');
  assert.equal(plan.moves, 1);
  assert.equal(plan.movesInside, 1);
  assert.equal(plan.movesHeld, 0);
  assert.notEqual(plan.at[7], plan.at[8], 'the window moves between the two places');
  assert.equal(new Set(plan.at.slice(0, 8)).size, 1);
  assert.equal(new Set(plan.at.slice(8)).size, 1);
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
  t.diagnostic(`buildDisplay for ${chart.steps.length} steps: ${elapsed.toFixed(1)} ms`);
});

test('the letter rows of a computer keyboard: two rows of ten white keys with their black keys above, moved by octaves', () => {
  const keys = letterKeys();
  assert.equal(keys.shift, 0);
  // The bottom letter row is C3 to E4, the top one C4 to E5: white keys only, in order.
  const bottom = ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'].map((code) => keys.byCode.get(code));
  const top = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP'].map((code) => keys.byCode.get(code));
  assert.deepEqual(bottom, [48, 50, 52, 53, 55, 57, 59, 60, 62, 64]);
  assert.deepEqual(top, bottom.map((midi) => midi + 12));
  for (const midi of [...bottom, ...top]) assert.equal(isBlackKey(midi), false);
  // The row above each has the black keys, each over the gap it lies in on a piano.
  assert.deepEqual(['KeyS', 'KeyD', 'KeyG', 'KeyH', 'KeyJ', 'KeyL', 'Semicolon'].map((code) => keys.byCode.get(code)), [49, 51, 54, 56, 58, 61, 63]);
  assert.deepEqual(['Digit2', 'Digit3', 'Digit5', 'Digit6', 'Digit7', 'Digit9', 'Digit0'].map((code) => keys.byCode.get(code)), [61, 63, 66, 68, 70, 73, 75]);
  for (const [code, midi] of keys.byCode) if (/^Key[SDGHJL]$|^Semicolon$|^Digit/.test(code)) assert.equal(isBlackKey(midi), true, code);
  // Every key from C3 to E5 can be played, and each carries the character of a key that plays it.
  assert.deepEqual([keys.low, keys.high], [48, 76]);
  for (let midi = 48; midi <= 76; midi++) assert.equal(keys.byCode.get([...keys.byCode].find(([, m]) => m === midi)[0]), midi);
  assert.equal(keys.byMidi.get(48), 'Z');
  assert.equal(keys.byMidi.get(49), 'S');
  assert.equal(keys.byMidi.get(60), 'Q'); // where both rows reach a key, the top row's letter
  assert.equal(keys.byMidi.get(59), 'M');
  assert.equal(keys.byMidi.get(61), '2');
  // Shifted, everything moves by octaves and no further than two: the whole range of the song is within reach.
  assert.equal(letterKeys(1).byCode.get('KeyZ'), 60);
  assert.equal(letterKeys(-2).low, 24);
  assert.equal(letterKeys(LETTER_SHIFT_MAX).high, 100);
  assert.equal(letterKeys(7).shift, LETTER_SHIFT_MAX);
  assert.equal(letterKeys(-7).shift, -LETTER_SHIFT_MAX);
  assert.equal(letterKeys('x').shift, 0);
  assert.ok(letterKeys(-2).low <= charts.both.range.low && letterKeys(2).high >= charts.both.range.high);
});

test('the fixtures: every named Model is there, built on the real chart, at a step the display knows', (t) => {
  const songFile = JSON.parse(readFileSync(path.join(pianoDir, 'songs', 'where-is-my-husband.json'), 'utf8'));
  const tools = fixtureTools(songFile);
  const all = fixtures(tools);
  assert.deepEqual(Object.keys(all).sort(), [...FIXTURE_NAMES].sort());
  // The ones the plan of the page names, whatever else there is.
  const named = [
    'follow-chord', 'follow-melody', 'building', 'wrong', 'unsure', 'moved-on', 'paused', 'count-in', 'along', 'listen', 'right-hand-only',
    'left-hand-only', 'bridge', 'last-step', 'finished', 'start', 'start-returning', 'soundcheck', 'soundcheck-finished', 'summary', 'summary-along',
    'summary-end-of-song', 'menu', 'menu-import-error', 'loading', 'failed', 'glyphs', ...MIC_ERROR_CODES.map((code) => `trouble-${code}`),
  ];
  for (const name of named) assert.ok(all[name], name);
  assert.equal(tools.chart('both'), tools.chart('both'), 'the same chart object every time, as the controller hands it');
  const screens = new Map();
  for (const [name, fixture] of Object.entries(all)) {
    if (name === 'glyphs') {
      assert.equal(typeof fixture.draw, 'function');
      continue;
    }
    const { model } = fixture;
    screens.set(model.screen, (screens.get(model.screen) || 0) + 1);
    assert.equal(model.theme, model.settings.theme, name);
    assert.equal(model.chart === null, ['loading', 'failed'].includes(model.screen), name);
    assert.equal(model.practice !== null, ['practice', 'summary'].includes(model.screen), name);
    for (const part of ['soundcheck', 'summary', 'trouble', 'failed']) assert.equal(model[part] !== null, model.screen === part, `${name}: ${part}`);
    if (model.chart) assert.equal(model.chart.hands, model.settings.hands, name);
    if (model.screen !== 'practice') continue;
    // What the view does with it: a layout for a phone, the display, and the step in both.
    const layout = layoutFor(390, 844, { ...chartFacts(model.chart), screenKeys: model.input.source === 'keys' });
    const display = buildDisplay(model.chart, layout);
    const step = Math.min(model.practice.step, model.chart.steps.length - 1);
    assert.ok(display.steps[step], name);
    assert.equal(display.steps[step].section, model.practice.section, name);
    assert.ok(model.practice.verdict.have.concat(model.practice.verdict.missing).every((midi) => model.chart.steps[step].notes.some((note) => note.midi === midi)), name);
  }
  // No text of any Model shouts, and none comes from anywhere but the app's own words and the song's names.
  const texts = Object.values(all).filter((fixture) => fixture.model).flatMap(({ model }) => [
    model.practice ? model.practice.message : '', model.notice ? model.notice.text : '', model.trouble ? model.trouble.message + model.trouble.hint : '',
    model.failed ? model.failed.message + model.failed.hint : '', model.menu ? model.menu.importError + model.menu.tuning + model.menu.storage : '',
    ...(model.soundcheck ? model.soundcheck.findings.map((finding) => finding.text) : []), ...(model.summary ? model.summary.spots.map((spot) => spot.text) : []),
  ]);
  assert.ok(texts.every((text) => !text.includes('!')));
  // The summary of the whole song marks every step once.
  const whole = all['summary-end-of-song'].model.summary;
  assert.equal(whole.steps, charts.both.steps.length);
  assert.equal(whole.bars.reduce((sum, bar) => sum + bar.steps.length, 0), charts.both.steps.length);
  assert.equal(whole.confirmed + whole.unconfirmed + whole.moved + whole.missed, whole.steps);
  t.diagnostic(`${Object.keys(all).length} fixtures: ${[...screens].map(([screen, count]) => `${count} on ${screen}`).join(', ')}, and the glyph specimen`);
});
