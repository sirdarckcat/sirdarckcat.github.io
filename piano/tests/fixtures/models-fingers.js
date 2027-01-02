// Models for the numbers of the fingers on the keys and on the flags, and for the keyboards of a replay (view-keys.js). Open one as
// tests/views.html?fixture=fingers:<name>; photograph it with node tests/views-shots.mjs --fixtures fingers:<name>.
//
// Most of them wait at one place of the song, in every state there is: near the end of bar 8 each hand strikes a chord, A flat and C
// under E flat, G flat and E flat, and strikes another one next. The input a replay shows is the one it was played on: the view makes
// it so (view.js), and here it is written into the Model.

import { buildDisplay, chartFacts } from '../../view-data.js';
import { layoutFor } from '../../view-layout.js';

/** The fixtures of this file, in the order they are worth looking at. */
export const FINGERS_FIXTURE_NAMES = Object.freeze([
  'chords', 'building', 'wrong', 'unsure', 'held', 'right', 'left', 'keys', 'paused', 'off', 'none', 'solfege', 'sharps', 'dense',
  'sheet', 'replay', 'replay-keys',
]);

/**
 * @param {object} tools  from fixtureTools() of tests/fixtures/models.js
 * @returns {Record<string, { model: object, heard?: { level: number, notes: Array<{ midi: number, strength: number }> } }>}
 */
export function fixtures(tools) {
  const { chart, model, practice, input, replay, stepIn } = tools;
  const both = chart('both');
  const heard = (level, ...keys) => ({ level, notes: keys.map((midi, index) => ({ midi, strength: Math.max(0.2, 0.9 - 0.2 * index) })) });
  const step = stepIn(both, 8, 6);
  const at = (settings = {}, more = {}) => {
    const one = chart(settings.hands || 'both', settings.transpose || 0);
    return { model: model({ settings: { fingers: true, ...settings }, practice: practice(one, { step: stepIn(one, 8, 6), ...more }) }) };
  };
  const building = { verdict: { kind: 'building', have: [56, 60, 75], missing: [78, 87] }, message: 'Three of five keys so far.' };
  const all = {};

  all.chords = at();
  all.building = { ...at({}, building), heard: heard(-26, 75, 56, 60) };
  all.wrong = {
    ...at({}, {
      marks: { [step]: { wrong: 1 } }, verdict: { kind: 'wrong', have: [56], missing: [60, 75, 78, 87], wrong: [62] },
      message: 'That was D. It is not in this chord.',
    }),
    heard: heard(-24, 62, 56),
  };
  all.unsure = {
    ...at({}, {
      marks: { [step]: { unclear: 1 } }, verdict: { kind: 'unsure', have: [56, 75], missing: [60, 78, 87], tries: 1 },
      message: 'Three keys not heard. Again?',
    }),
    heard: heard(-29, 75, 56),
  };
  // One hand strikes a chord while every finger of the other is still on its keys. What a step asks for does not depend on the window:
  // any Layout will do to read it.
  const { steps } = buildDisplay(both, layoutFor(390, 844, chartFacts(both)));
  const size = (hand) => (hand ? hand.keys.length : 0);
  const struck = ({ R, L }) => size(R) + size(L);
  const held = ({ holds: { R, L } }) => R.length + L.length;
  all.held = at({}, { step: steps.findIndex((one) => held(one) >= 3 && struck(one) >= 3) });
  all.right = at({ hands: 'right' }, { step: stepIn(chart('right'), 8, 5) });
  all.left = at({ hands: 'left' }, { step: stepIn(chart('left'), 8, 3) });
  // Once somebody plays on the letter rows of a computer keyboard the keys carry its letters: press one to see them.
  all.keys = { model: { ...at({ input: 'keys' }).model, input: input('keys', 'listening') } };
  all.paused = at({}, { state: 'paused', message: 'Paused. Nothing is counted.' });
  all.off = at({ fingers: false });
  // A song that is too long for fingers: its chart says that it has none, and every finger is 0.
  const bare = {
    ...both, fingered: false, steps: both.steps.map((one) => ({ ...one, notes: one.notes.map((note) => ({ ...note, finger: 0 })) })),
  };
  all.none = { model: { ...all.chords.model, chart: bare } };
  all.solfege = at({ names: 'solfege' });
  // A semitone up the song is in D major.
  all.sharps = at({ transpose: 1 });
  // The fullest keyboards of the song: no step strikes more keys, and none of those has more round them that are held or come next.
  const full = (one) => 100 * struck(one) + held(one) + (steps[one.index + 1] ? struck(steps[one.index + 1]) : 0);
  all.dense = at({}, { step: steps.reduce((best, one) => (full(one) > full(best) ? one : best)).index });
  all.sheet = at({ score: 'staff' });

  // What was played is heard again, half way through a chord.
  const then = (played) => ({
    model: { ...replay(both, { step, input: played, ...building, settings: { fingers: true } }), input: input(played, 'listening') },
    heard: heard(-26, 75, 56, 60),
  });
  all.replay = then('mic');
  all['replay-keys'] = then('keys');

  return all;
}
