// Fixtures of the strip's own (view-strip.js): the states of the chart strip that tests/fixtures/models.js has no
// Model for. Opened as tests/views.html?fixture=strip:<name>; the shots tool takes the same names.
//
// Every one is built on the chart of the song with the builders of models.js, like the fixtures there. What the song never comes
// to (a chord that is rolled, a long run of one key, a run over a bar line, bars with next to nothing in them) is shown in a few
// bars that are written into it.

import { ROLLED_BAR } from './models-score.js';

/** The names of the fixtures of this file, in the order they are listed. */
export const STRIP_FIXTURE_NAMES = Object.freeze([
  'first-step', 'all-marks', 'wrong-behind', 'wrong-left', 'loop-start', 'loop-end', 'stretch-end', 'section-start', 'along-early',
  'along-late', 'along-miss', 'along-miss-midi', 'along-overdue', 'along-held', 'count-inside', 'count-last', 'listen-paused',
  'harmony-change', 'rolled', 'repeat-due', 'long-run', 'count-at-line', 'short-bars', 'section-done',
]);

/** Those that show such bars, and are drawn on a chart of their own. */
export const REWRITTEN = Object.freeze(['rolled', 'long-run', 'count-at-line', 'short-bars']);

/**
 * @param {object} tools  from fixtureTools() of models.js
 * @returns {Record<string, { model: object, songTime?: number }>}
 */
export function fixtures(tools) {
  const { chart, rewritten, model, practice, input, stepIn } = tools;
  const both = chart('both');
  const sectionOf = (index) => ({ from: both.sections[index].firstStep, to: both.sections[index].lastStep });
  const along = { mode: 'along' };
  const all = {};

  // The very first step: the pickup chord with four keys in the right hand, the rehearsal letter A on the rail,
  // nothing behind the now-line.
  all['first-step'] = { model: model({ practice: practice(both, { step: 0 }) }) };

  // One of every verdict behind the now-line (seen side by side where the past zone is wide), the last with wrong keys.
  all['all-marks'] = {
    model: model({
      practice: practice(both, {
        step: 20,
        marks: { 13: 'early', 14: 'late', 15: 'miss', 16: 'skipped', 17: 'unconfirmed', 18: { status: 'hit', wrong: 2 }, 19: 'hit' },
      }),
    }),
  };

  // Wrong keys were struck on the way, over eighths (the start of bar 63): one, two, and more than three at the step that was
  // finished last.
  const eighth = stepIn(both, 63, 1);
  const wrongs = [{ status: 'hit', wrong: 1 }, { status: 'unconfirmed', wrong: 2 }, { status: 'hit', wrong: 5 }];
  const marks = Object.fromEntries(wrongs.map((mark, i) => [eighth - wrongs.length + i, mark]));
  all['wrong-behind'] = { model: model({ practice: practice(both, { step: eighth, marks }) }) };

  // Two wrong keys at a step that only the left hand strikes: its mark, with the crosses, stands in the lower lane.
  const low = both.steps.findIndex((step, index) => index > 0 && step.notes.every((note) => note.hand === 'L'));
  all['wrong-left'] = { model: model({ practice: practice(both, { step: low + 1, marks: { [low]: { status: 'hit', wrong: 2 } } }) }) };

  // A hard spot of two bars on a loop: at its first step (the repeat sign opens under the now-line, what lies
  // before is set off), and near its end (the sign that turns back, what lies after is set off).
  const spot = { from: stepIn(both, 5), to: stepIn(both, 7) - 1 };
  const looped = { loop: true };
  all['loop-start'] = { model: model({ settings: looped, practice: practice(both, { step: spot.from, range: spot, lastAdvance: null }) }) };
  all['loop-end'] = { model: model({ settings: looped, practice: practice(both, { step: spot.to - 1, range: spot }) }) };

  // Two steps before the end of the first section, no loop: the double line that closes the stretch, the next
  // section's letter beyond it.
  all['stretch-end'] = { model: model({ practice: practice(both, { step: both.sections[0].lastStep - 2 }) }) };

  // Play-along, ready at the start of the Bridge: nothing has moved yet, a tap on a bar seeks. Its first chord has more keys
  // than the lane of the left hand has room for on a phone.
  const bridge = both.sections.findIndex((section) => section.name === 'Bridge');
  all['section-start'] = {
    model: model({
      settings: along,
      practice: practice(both, { step: both.sections[bridge].firstStep, state: 'ready', range: sectionOf(bridge), lastAdvance: null }),
    }),
  };

  // Play-along on the instant of a step, the one before it struck early, struck late, not heard by the microphone, and
  // not struck at all by what a MIDI keyboard says.
  const judged = [['early', 'early', 'mic'], ['late', 'late', 'mic'], ['miss', 'miss', 'mic'], ['miss-midi', 'miss', 'midi']];
  for (const [name, status, source] of judged) {
    const step = stepIn(both, 3, 5);
    all[`along-${name}`] = {
      model: model({ settings: along, input: input(source), practice: practice(both, { step, marks: { [step - 1]: status } }) }),
      songTime: both.steps[step].time,
    };
  }

  // Play-along with the player late: the step that is due has gone by the now-line and is not judged yet. On a phone
  // the mark of the step before gives way to its block. Then the same moment held: play will go on with that step, and
  // the strip stands at it.
  const overdue = stepIn(both, 3, 5);
  for (const [name, state] of [['along-overdue', 'playing'], ['along-held', 'paused']]) {
    all[name] = {
      model: model({ settings: along, practice: practice(both, { step: overdue, state, marks: { [overdue - 1]: 'late' } }) }),
      songTime: both.steps[overdue].time + 0.12,
    };
  }

  // Counted in to the third section, half way and just before the first step: that step waits near the now-line with the
  // next ones behind it, nothing of the section before is in sight, and in the last beat the strip begins to run.
  const beat = 60 / 116;
  const entry = both.sections[2].firstStep;
  for (const [name, at, before] of [['count-inside', 2, 2.5], ['count-last', 4, 0.4]]) {
    const countIn = { beat: at, of: 4, barBeat: at };
    all[name] = {
      model: model({
        settings: along,
        practice: practice(both, { step: entry, state: 'countin', range: sectionOf(2), countIn, lastAdvance: null }),
      }),
      songTime: both.steps[entry].time - before * beat,
    };
  }

  // Listening, paused between two steps: the strip stays where the clock left it.
  const heard = stepIn(both, 12, 1);
  all['listen-paused'] = {
    model: model({
      settings: { mode: 'listen' },
      input: input('none', 'off'),
      practice: practice(both, {
        step: heard, state: 'paused', range: { from: 0, to: both.steps.length - 1 }, played: 'pending', lastAdvance: null,
      }),
    }),
    songTime: (both.steps[heard].time + both.steps[heard + 1].time) / 2,
  };

  // Bar 1, the second half of beat 2: the harmony changes on beat 3, inside the bar, and gets a label of its own on the rail.
  all['harmony-change'] = { model: model({ practice: practice(both, { step: stepIn(both, 1, 5) }) }) };

  // The step before a rolled chord: in bar 10 of this chart the left hand rolls the first one it has there, from the bottom.
  const rolled = rewritten({ L: [10, ROLLED_BAR] });
  all.rolled = { model: model({ chart: rolled, practice: practice(rolled, { step: stepIn(rolled, 10, 1) }) }) };

  // The end of bar 23, where the left hand strikes a chord for the second time of four: further on that is a slash, but this is
  // the strike that is due, and it has its names.
  all['repeat-due'] = { model: model({ practice: practice(both, { step: stepIn(both, 23, 9) }) }) };

  // Bar 66, where a long run starts in this chart: the same key eleven times, counted once and slashed ten times.
  const run = rewritten({ R: [66, `Db5+Db6:6 ${Array(11).fill('Db5:6').join(' ')} Ab4:24`] });
  all['long-run'] = { model: model({ chart: run, practice: practice(run, { step: stepIn(run, 66) }) }) };

  // The end of bar 37: here a run of three starts on its last sixteenth, and nothing is struck on the next downbeat, so that the bar line
  // stands close behind that key: the count is wider than the room before it.
  const crossing = rewritten({
    R: [37, 'F4:12 Db5:12 F4:12 Db5:12 Eb5:12 Ab5:12 Eb5:18 F5:6 r:6 F5:12 F5:6 Db5:24 Ab5:48'],
    L: [38, 'r:12 F3+Ab3+Db4:12 Ab2:12 Gb3+Ab3+C4:12 Db3:12 F3+Ab3+Db4:12 Ab3+Db4+F4:24'],
  });
  all['count-at-line'] = { model: model({ chart: crossing, practice: practice(crossing, { step: stepIn(crossing, 38) - 4 }) }) };

  // The left hand alone, before two bars (62 and 63) in which it strikes once and seven beats apart: their labels do not fit into
  // them whole, and beat lines are squeezed together so far that one stands in the names.
  const short = rewritten({ L: [62, 'Gb2+Gb3:24 r:144 Eb3:24 r:72 Db3:24'] }, 'left');
  all['short-bars'] = {
    model: model({ chart: short, settings: { hands: 'left' }, practice: practice(short, { step: stepIn(short, 62) - 1 }) }),
  };

  // The first section played to its end: everything is behind the now-line, which stands on the closing line.
  all['section-done'] = {
    model: model({ practice: practice(both, { step: both.sections[0].lastStep + 1, range: sectionOf(0), finished: true }) }),
  };

  return all;
}
