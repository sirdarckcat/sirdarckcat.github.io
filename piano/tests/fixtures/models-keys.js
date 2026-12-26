// Models for the states of the keyboards (view-keys.js) that tests/fixtures/models.js has none for. Open one as
// tests/views.html?fixture=keys:<name>; photograph it with node tests/views-shots.mjs --fixtures keys:<name>.
//
// Where a state is a property of a step (a chord that comes again, a key held under one that is struck), the
// step is looked for in the real chart and not written down as a number, so that the fixture still shows its
// state when the chart changes; tests/view-keys.test.mjs checks that each of them does.

import { buildDisplay, chartFacts } from '../../view-data.js';
import { edgeSide, keyMarks, planFlags } from '../../view-keys.js';
import { layoutFor } from '../../view-layout.js';

/** The fixtures of this file, in the order they are worth looking at. */
export const KEYS_FIXTURES = Object.freeze([
  'run-chord', 'run-both', 'run-long', 'run-end', 'hold-strike', 'four-keys', 'edge-tab', 'wrong-above', 'wrong-below', 'wrong-chord',
  'wrong-two', 'wrong-many', 'loop-end', 'over', 'paused-chord', 'lamps-beyond', 'context-chord', 'context-wrong', 'keys-down',
  'keys-wrong', 'solfege-run', 'solfege-six', 'solfege-heard', 'solfege-unsure', 'solfege-wrong', 'solfege-wrong-many',
  'solfege-held', 'solfege-paused', 'solfege-context', 'solfege-keys',
]);

/** The size of the window at which `edge-tab` shows its tab: the next step lies outside the window there. */
export const EDGE_WINDOW = Object.freeze({ width: 360, height: 640 });

/**
 * @param {object} tools  from fixtureTools() of tests/fixtures/models.js
 * @returns {Record<string, { model: object, heard?: { level: number, notes: Array<{ midi: number, strength: number }> } }>}
 */
export function fixtures(tools) {
  const { chart, model, practice, input, stepIn } = tools;
  const both = chart('both');
  const right = chart('right');
  const left = chart('left');
  const heard = (level, ...keys) => ({ level, notes: keys.map((midi, index) => ({ midi, strength: Math.max(0.2, 0.9 - 0.2 * index) })) });
  const sectionOf = (one, index) => ({ from: one.sections[index].firstStep, to: one.sections[index].lastStep });
  // What a step asks of each hand does not depend on the window: any Layout will do to read it.
  const viewsOf = (one, width = 390, height = 844) => buildDisplay(one, layoutFor(width, height, chartFacts(one)));
  const steps = viewsOf(both).steps;
  const find = (list, test) => Math.max(0, list.findIndex(test));
  const again = (hand) => (hand ? hand.run.length - hand.run.index : 0);
  const size = (hand) => (hand ? hand.keys.length : 0);
  const sixOf = (step) => [...(step.L ? step.L.keys : []), ...(step.R ? step.R.keys : [])];
  // The first step of the chart a test holds for, waited at.
  const first = (test, more = {}) => ({ model: model({ practice: practice(both, { step: find(steps, test), ...more }) }) });
  const all = {};

  // ---- the count of a run

  // A chord of three that comes again and again, over a chord that is held.
  all['run-chord'] = first((step) => size(step.R) >= 3 && again(step.R) >= 2);
  // Both hands repeat: two counts on one keyboard.
  all['run-both'] = first((step) => again(step.R) >= 2 && again(step.L) >= 2);
  // The longest run of the song: a count of two digits.
  all['run-long'] = first((step) => again(step.R) >= 10 || again(step.L) >= 10);
  // A chord near the right end of its keyboard (in a window of 390 by 844) that comes again: the count stands at its
  // left, and the flags over their keys.
  const turnedIn = (names) => {
    const phone = layoutFor(390, 844, { ...chartFacts(both), names });
    const phoneViews = buildDisplay(both, phone, { names });
    return (step, at) =>
      phone.panels.some((panel, index) => {
        const own = step[panel.hand];
        if (size(own) < 3) return false;
        const plan = phoneViews.windows[index];
        const marks = keyMarks({ step, next: null, verdict: null, hands: [panel.hand], practised: ['L', 'R'] });
        const row = { layout: phone, panel, low: plan.list[plan.at[at]].low, marks, names: phoneViews.names };
        return planFlags({ ...row, counts: { [panel.hand]: again(own) } }).some((flag) => flag.countAt < 0);
      });
  };
  all['run-end'] = first(turnedIn('letters'));

  // ---- many flags in a row

  // One hand strikes a key while it still holds another.
  all['hold-strike'] = first((step) => (step.R && step.holds.R.length > 0) || (step.L && step.holds.L.length > 0));
  // Four keys in one hand, and the other hand's key.
  all['four-keys'] = first((step) => size(step.R) >= 4 || size(step.L) >= 4, { lastAdvance: null });

  // ---- the window

  // The next step lies outside the window (in a window of EDGE_WINDOW): the tab at that end of the keyboard.
  const small = layoutFor(EDGE_WINDOW.width, EDGE_WINDOW.height, chartFacts(both));
  const smallViews = buildDisplay(both, small);
  const leaves = (step, at) =>
    at + 1 < smallViews.steps.length &&
    small.panels.some((panel, index) => {
      const plan = smallViews.windows[index];
      const window = plan.list[plan.at[at]];
      return edgeSide(smallViews.steps[at + 1], panel.hand === 'B' ? ['L', 'R'] : [panel.hand], window.low, window.count) !== null;
    });
  all['edge-tab'] = { model: model({ practice: practice(both, { step: find(smallViews.steps, leaves) }) }) };

  // ---- wrong keys

  // A wrong key above everything the keyboards show, and one below.
  all['wrong-above'] = {
    model: model({
      practice: practice(both, {
        step: 10, marks: { 10: { wrong: 1 } }, verdict: { kind: 'wrong', wrong: [96] }, message: 'That was C. Play B\u266d.',
      }),
    }),
    heard: heard(-24, 96),
  };
  all['wrong-below'] = {
    model: model({
      practice: practice(both, {
        step: 10, marks: { 10: { wrong: 1 } }, verdict: { kind: 'wrong', wrong: [22] }, message: 'That was B\u266d. Play D\u266d.',
      }),
    }),
    heard: heard(-24, 22),
  };
  // A wrong key in a chord of six of which two are heard: the fullest row there is, and one flag more.
  const six = find(steps, (step) => size(step.R) + size(step.L) >= 6);
  const sixKeys = sixOf(steps[six]);
  all['wrong-chord'] = {
    model: model({
      practice: practice(both, {
        step: six,
        marks: { [six]: { wrong: 1 } },
        verdict: { kind: 'wrong', have: sixKeys.slice(0, 2), missing: sixKeys.slice(2), wrong: [sixKeys[2] + 1] },
        message: 'One key was wrong.',
      }),
    }),
    heard: heard(-22, sixKeys[2] + 1, sixKeys[0], sixKeys[1]),
  };
  // Two wrong keys at once.
  all['wrong-two'] = {
    model: model({
      practice: practice(both, {
        step: 11, marks: { 11: { wrong: 2 } }, verdict: { kind: 'wrong', wrong: [69, 71] }, message: 'Two keys were wrong.',
      }),
    }),
    heard: heard(-22, 69, 71),
  };

  // Four wrong keys at once, over keys that are held: more than there is room to name.
  const over = find(steps, (step) => size(step.R) >= 2 && step.holds.L.length >= 3);
  const near = [...steps[over].R.keys.slice(0, 2).map((key) => key - 1), ...steps[over].holds.L.slice(-2).map((key) => key + 1)];
  all['wrong-many'] = {
    model: model({
      practice: practice(both, {
        step: over, marks: { [over]: { wrong: near.length } }, verdict: { kind: 'wrong', wrong: near }, message: 'Four keys were wrong.',
      }),
    }),
    heard: heard(-22, ...near),
  };

  // ---- the step after

  // The last step of a stretch that is played round and round: the step after it is the first again.
  const range = sectionOf(both, 0);
  all['loop-end'] = { model: model({ settings: { loop: true }, practice: practice(both, { step: range.to, range }) }) };
  // The stretch has been played to its end: nothing is asked, and the keyboards stay where its last step left them.
  all.over = { model: model({ practice: practice(both, { step: range.to + 1, range, state: 'finished', verdict: { kind: 'none' } }) }) };
  // Paused in the middle of a chord.
  const building = { kind: 'building', have: sixKeys.slice(0, 2), missing: sixKeys.slice(2) };
  all['paused-chord'] = { model: model({ practice: practice(both, { step: six, state: 'paused', verdict: building }) }) };

  // ---- lamps

  // Heard: the lowest and the highest key of the piano, which no keyboard shows, and two that are shown.
  all['lamps-beyond'] = { model: model({ practice: practice(both, { step: 10 }) }), heard: heard(-18, 21, 108, 60, 70) };

  // ---- the hand that is not practised

  // The left hand practised, a chord in each hand: the right hand's keys are context.
  const leftSteps = viewsOf(left).steps;
  all['context-chord'] = {
    model: model({
      settings: { hands: 'left' },
      practice: practice(left, { step: find(leftSteps, (step) => step.context.length >= 3 && size(step.L) >= 3) }),
    }),
  };
  // The right hand practised, and a wrong key down among the left hand's keys.
  all['context-wrong'] = {
    model: model({
      settings: { hands: 'right' },
      practice: practice(right, {
        step: stepIn(right, 2), marks: { [stepIn(right, 2)]: { wrong: 1 } },
        verdict: { kind: 'wrong', wrong: [48] }, message: 'That was C. Play B\u266d.',
      }),
    }),
    heard: heard(-22, 48),
  };

  // ---- the keys as an instrument

  // Three keys are down: two of the chord (heard and ticked) and one that nothing asks for.
  all['keys-down'] = {
    model: model({
      settings: { input: 'keys' },
      input: input('keys', 'listening'),
      practice: practice(both, { step: six, verdict: building, message: 'Two of six keys so far.' }),
    }),
    heard: heard(-20, sixKeys[0], sixKeys[1], 60),
  };
  // A wrong key is down.
  all['keys-wrong'] = {
    model: model({
      settings: { input: 'keys' },
      input: input('keys', 'listening'),
      practice: practice(both, {
        step: 11, marks: { 11: { wrong: 1 } }, verdict: { kind: 'wrong', wrong: [69] }, message: 'That was A. Play A\u266d.',
      }),
    }),
    heard: heard(-20, 69),
  };

  // ---- Do Re Mi: every name wider, and the flags of a chord far beside their keys

  const syllables = (options, ...keys) => ({
    model: model({ settings: { names: 'solfege' }, practice: practice(both, options) }),
    heard: heard(keys.length ? -22 : -60, ...keys),
  });
  // A chord near the right end of its keyboard that comes again: its count at its left, its flags higher for their pointers.
  all['solfege-run'] = syllables({ step: find(steps, turnedIn('solfege')) });
  // The widest six names of the song, three in each hand: one row of a phone on its side is full of them.
  const wide = find(steps, (step) => String(sixOf(step).map((midi) => midi % 12)) === '3,6,0,3,6,10');
  const wideKeys = sixOf(steps[wide]);
  all['solfege-six'] = syllables({ step: wide });
  all['solfege-heard'] = syllables({
    step: wide, verdict: { kind: 'building', have: wideKeys.slice(1, 4), missing: [wideKeys[0], ...wideKeys.slice(4)] },
    message: 'Three of six keys so far.',
  }, ...wideKeys.slice(1, 4));
  all['solfege-unsure'] = syllables({
    step: wide, marks: { [wide]: { unclear: 1 } },
    verdict: { kind: 'unsure', have: wideKeys.slice(1), missing: wideKeys.slice(0, 1), tries: 1 },
    message: 'Low Mi\u266d not heard. Again?',
  }, ...wideKeys.slice(1));
  all['solfege-wrong'] = syllables({
    step: wide, marks: { [wide]: { wrong: 1 } },
    verdict: { kind: 'wrong', have: wideKeys.slice(0, 2), missing: wideKeys.slice(2), wrong: [wideKeys[2] - 1] },
    message: 'That was Si. It is not in this chord.',
  }, wideKeys[2] - 1, wideKeys[0], wideKeys[1]);
  all['solfege-wrong-many'] = syllables({
    step: over, marks: { [over]: { wrong: near.length } }, verdict: { kind: 'wrong', wrong: near }, message: 'Four wrong keys. Once more.',
  }, ...near);
  all['solfege-held'] = syllables({ step: find(steps, (step) => size(step.R) >= 2 && step.holds.L.length >= 2) });
  all['solfege-paused'] = syllables({ step: wide, state: 'paused', message: 'Paused. Nothing is counted.' });
  all['solfege-context'] = {
    model: model({ settings: { hands: 'left', names: 'solfege' }, practice: all['context-chord'].model.practice }),
  };
  all['solfege-keys'] = {
    model: model({
      settings: { input: 'keys', names: 'solfege' },
      input: input('keys', 'listening'),
      practice: practice(both, { step: six, verdict: building, message: 'Two of six keys so far.' }),
    }),
    heard: heard(-20, sixKeys[0], sixKeys[1], 60),
  };

  return all;
}
