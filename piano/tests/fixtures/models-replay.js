// Fixtures of a replay: what was played is heard again, and the practice screen shows what it showed then. Open one as
// `tests/views.html?fixture=replay:<name>`.
//
// The sentences are the controller's (words.js, mic.js) as they stood when this was written, copied so that a fixture never
// changes under a test.

const FLAT = '\u266d';

/** The names of the fixtures of this file, in the order they are made. */
export const REPLAY_FIXTURE_NAMES = Object.freeze([
  'playing', 'paused', 'ringing', 'end', 'broken-off', 'earlier', 'earlier-paused', 'long',
  'along', 'along-early', 'along-late', 'along-miss', 'count-in',
  'said', 'wrong', 'unsure', 'keys', 'staff', 'solfege', 'menu',
]);

/**
 * The fixtures of a replay.
 * @param {object} tools  tests/fixtures/models.js fixtureTools(): the song, its charts and the builders of Models
 * @returns {Record<string, { model: object, heard?: { level: number, notes: Array<{ midi: number, strength: number }> },
 *   songTime?: number }>}  one for every name of REPLAY_FIXTURE_NAMES
 */
export function fixtures(tools) {
  const { chart, replay, input, menu } = tools;
  const both = chart('both');
  const heard = (level, ...keys) => ({ level, notes: keys.map((midi, index) => ({ midi, strength: Math.max(0.2, 0.9 - 0.2 * index) })) });
  const all = {};

  // Bar 8 in Follow, half of it heard: a chord in each hand is to be struck, and the one before is still sounding.
  const chord = { step: 100, at: 42 };
  all.playing = { model: replay(both, chord), heard: heard(-28, 84, 75) };
  all.paused = { model: replay(both, { ...chord, state: 'paused' }) };
  // The last chord has been struck and rings.
  all.ringing = { model: replay(both, { step: 105, finished: true, state: 'playing', at: 83 }), heard: heard(-34, 64) };
  all.end = { model: replay(both, { step: 105, finished: true }) };
  // It is over where the person stopped, before the end of the part.
  all['broken-off'] = { model: replay(both, { step: 73, state: 'finished' }) };
  // One from the list: with its day.
  all.earlier = { model: replay(both, { ...chord, id: 'take-2' }), heard: heard(-28, 84, 75) };
  all['earlier-paused'] = { model: replay(both, { ...chord, id: 'take-2', state: 'paused' }) };
  // More than an hour of it.
  all.long = { model: replay(both, { ...chord, id: 'take-2', at: 3729, seconds: 4200 }), heard: heard(-28, 84, 75) };

  // Play-along, slower than the song: how the step before ended is said for a second.
  const along = (status, names = [70, 58]) => ({
    model: replay(both, { step: 73, at: 17, marks: { 72: status }, settings: { mode: 'along', tempo: 0.7 } }),
    songTime: both.steps[73].time - 0.2,
    heard: heard(-46, ...names),
  });
  all.along = along('hit');
  all['along-early'] = along('early');
  all['along-late'] = along('late');
  all['along-miss'] = along('miss', []);
  // The count-in to two bars that are played over and over.
  all['count-in'] = {
    model: replay(both, {
      step: 53, range: { from: 53, to: 77 }, at: 2, state: 'countin', countIn: { beat: 3, of: 4, barBeat: 3 }, lastAdvance: null,
      settings: { mode: 'along', loop: true },
    }),
    songTime: both.steps[53].time - 0.6,
  };

  // What the app said then: that the chord was struck once more, that a key was wrong, that one was not heard.
  all.said = { model: replay(both, { ...chord, message: 'That one is done. Here is the next.' }), heard: heard(-22, 84, 75, 72) };
  all.wrong = {
    model: replay(both, {
      step: 34, at: 11, marks: { 34: { wrong: 1 } }, verdict: { kind: 'wrong', wrong: [74] },
      message: `That was D. Play D${FLAT}. It is the black key just to the left.`,
    }),
    heard: heard(-22, 74),
  };
  all.unsure = {
    model: replay(both, {
      step: 86, at: 31, marks: { 86: { unclear: 1 } }, verdict: { kind: 'unsure', have: [58, 77, 89], missing: [46], tries: 1 },
      message: `Low B${FLAT} not heard. Again?`,
    }),
    heard: heard(-29, 77, 89, 58),
  };

  // Played on the keys of the screen then. Now the microphone listens, and has something to complain of.
  const muted = 'The microphone is sending no sound. It may be muted by a switch on the device or the headset, or in your sound settings.';
  all.keys = {
    model: {
      ...replay(both, { ...chord, input: 'keys' }), input: input('mic', 'listening', { warnings: [{ code: 'no-sound', message: muted }] }),
    },
    heard: heard(-12, 84, 75, 72),
  };

  all.staff = { model: replay(both, { ...chord, settings: { score: 'staff' } }), heard: heard(-28, 84, 75) };
  all.solfege = { model: replay(both, { ...chord, settings: { names: 'solfege' } }), heard: heard(-28, 84, 75) };
  // The menu is open over it, and offers what is being heard.
  all.menu = { model: replay(both, { ...chord, state: 'paused', menu: menu(both, null, { takes: tools.takes() }) }) };

  return all;
}
