// The sign's own fixtures for the fixture page: the states of the place line, the listening sign and the
// controls that tests/fixtures/models.js does not have. Open one as `tests/views.html?fixture=sign:<name>`; the
// screenshot tool takes the same name (`--fixtures sign:long-name`).
//
// The sentences are the controller's (words.js, mic.js, sources.js) as they stood when this was written, copied
// so that a fixture never changes under a test. The names of sections made up here describe music; nothing in
// this file is taken from the words of a song.

import { buildChart } from '../../chart.js';

const FLAT = '\u266d';

/** The names of the fixtures of this file, in the order they are made. */
export const SIGN_FIXTURE_NAMES = Object.freeze([
  'long-name', 'last-section', 'short-section', 'pickup', 'loop-spot', 'left-rest-bars',
  'hears-three', 'loud', 'silent', 'building-wide', 'building-two', 'wrong-chord', 'unsure-2', 'unsure-never', 'unsure-5',
  'follow-unsure-ring', 'moved-unconfirmed', 'along-missed', 'along-missed-midi', 'along-early', 'along-late', 'along-slow',
  'mic-starting', 'mic-recovering', 'mic-error', 'mic-held', 'off', 'warn-no-sound', 'warn-interrupted', 'warn-processing',
  'warn-low-sample-rate', 'warn-lossy-path', 'warn-main-thread-engine', 'warn-blocks-lost', 'warn-cannot-keep-up',
  'warn-processing-message', 'midi', 'midi-no-keyboard', 'keys-live',
  'count-zero', 'count-ready', 'count-one', 'count-four', 'count-pickup', 'along-ready', 'along-paused', 'listen-ready', 'listen-paused',
  'paused-heard', 'solfege-follow', 'solfege-hears', 'solfege-four', 'solfege-five', 'solfege-wrong', 'solfege-wrong-chord',
  'solfege-unsure', 'solfege-paused',
  'one-section', 'long-names', 'thirty-sections', 'many-sections',
]);

/**
 * The fixtures of the sign.
 * @param {object} tools  tests/fixtures/models.js fixtureTools(): the song, its charts and the builders of Models
 * @returns {Record<string, { model: object, heard?: { level: number, notes: Array<{ midi: number, strength: number }> },
 *   songTime?: number }>}  one for every name of SIGN_FIXTURE_NAMES
 */
export function fixtures(tools) {
  const { song, chart, model, practice, input, stepIn } = tools;
  const both = chart('both');
  const left = chart('left');
  const last = both.steps.length - 1;
  const whole = { from: 0, to: last };
  const heard = (level, ...keys) => ({ level, notes: keys.map((midi, index) => ({ midi, strength: Math.max(0.2, 0.9 - 0.2 * index) })) });
  const sectionNamed = (one, name) => one.sections.findIndex((section) => section.name === name);
  const firstOf = (one, name) => one.sections[sectionNamed(one, name)].firstStep;
  const warning = (code, message) => ({ code, message });
  const WARNINGS = {
    'no-sound': 'The microphone is sending no sound. It may be muted by a switch on the device or the headset, or in your sound settings.',
    interrupted: 'Listening is paused while the microphone is muted (by a key or in your sound settings) or used by a call or another app.',
    'processing-on': 'Your browser is filtering the microphone for speech. Held notes may fade and be missed. '
      + 'Another browser or microphone may work better.',
    'no-midi-keyboard': 'No MIDI keyboard is connected. Plug one in and it is used at once.',
  };
  const all = {};

  // ---------------------------------------------------------------- the place line

  // The longest name of the song, in a bar with two figures: what the place line must hold at its narrowest.
  all['long-name'] = { model: model({ practice: practice(both, { step: firstOf(both, 'Pre-Chorus 1') + 9 }) }), heard: heard(-36, 65) };
  // The last and longest section (18 bars), played right through from the top: nine sections lie behind.
  all['last-section'] = {
    model: model({ settings: { through: true }, practice: practice(both, { step: stepIn(both, 80, 2), range: whole }) }),
    heard: heard(-31, 61),
  };
  // The shortest section: two bars.
  all['short-section'] = { model: model({ practice: practice(both, { step: firstOf(both, 'Pre-Chorus 3') + 3 }) }), heard: heard(-40) };
  // The pickup bar, before anything is played.
  all.pickup = {
    model: model({ practice: practice(both, { step: 0, state: 'ready', message: 'Start when ready. You are counted in.' }) }),
  };
  // A looped spot of two bars inside a section: the bars round it are not part of the stretch.
  all['loop-spot'] = {
    model: model({
      settings: { loop: true },
      practice: practice(both, {
        step: stepIn(both, 8, 1), range: { from: stepIn(both, 7), to: stepIn(both, 9) - 1 },
        message: 'Back to bar 7.',
      }),
    }),
    heard: heard(-33, 58),
  };
  // The left hand alone: where it rests there are bars without a step.
  const resting = left.bars.find((bar) => bar.number > 1 && !left.steps.some((step) => step.bar === bar.number));
  const afterRest = resting ? left.steps.findIndex((step) => step.bar > resting.number) : -1;
  all['left-rest-bars'] = {
    model: model({ settings: { hands: 'left' }, practice: practice(left, { step: afterRest > 0 ? afterRest : stepIn(left, 2) }) }),
    heard: heard(-38, 46),
  };

  // ---------------------------------------------------------------- the listening sign

  // Three keys sounding while the app waits: their names follow 'Hears'.
  all['hears-three'] = { model: model({ practice: practice(both, { step: 10 }) }), heard: heard(-20, 70, 58, 66) };
  // Too loud: every segment of the meter, the dotted ones too.
  all.loud = { model: model({ practice: practice(both, { step: 10 }) }), heard: heard(-3, 82) };
  // Digital silence.
  all.silent = { model: model({ practice: practice(both, { step: 10 }) }), heard: heard(-120) };
  // Six keys, five of them heard: more names than a phone's line holds.
  all['building-wide'] = {
    model: model({
      practice: practice(both, {
        step: 39, verdict: { kind: 'building', have: [49, 53, 56, 61, 65], missing: [70] },
        message: 'Five of six keys so far.',
      }),
    }),
    heard: heard(-24, 49, 53, 56, 61, 65),
  };
  // Four keys, one of them heard.
  all['building-two'] = {
    model: model({
      practice: practice(both, {
        step: 1, verdict: { kind: 'building', have: [46], missing: [49, 53, 70] },
        message: 'One of four keys so far.',
      }),
    }),
    heard: heard(-30, 46),
  };
  // Three keys that are not in the chord.
  all['wrong-chord'] = {
    model: model({
      practice: practice(both, {
        step: 10, marks: { 10: { wrong: 2 } }, verdict: { kind: 'wrong', wrong: [57, 60, 64] },
        message: 'That was not this chord. Once more.',
      }),
    }),
    heard: heard(-19, 57, 60, 64),
  };
  // The second unsure strike of three.
  all['unsure-2'] = {
    model: model({
      practice: practice(both, {
        step: 10, marks: { 10: { unclear: 2 } }, verdict: { kind: 'unsure', have: [70], missing: [49, 53, 56], tries: 2 },
        message: 'Three keys not heard. Again?',
      }),
    }),
    heard: heard(-41, 70),
  };
  // The app never moves on by itself: there are no tries to count.
  all['unsure-never'] = {
    model: model({
      settings: { autoAdvance: 0 },
      practice: practice(both, {
        step: 10, autoAdvance: 0, marks: { 10: { unclear: 4 } }, verdict: { kind: 'unsure', tries: 4 },
        message: 'Not sure that was it. Again?',
      }),
    }),
    heard: heard(-44),
  };
  // It moves on after five.
  all['unsure-5'] = {
    model: model({
      settings: { autoAdvance: 5 },
      practice: practice(both, {
        step: 10, autoAdvance: 5, marks: { 10: { unclear: 4 } }, verdict: { kind: 'unsure', tries: 4 },
        message: 'Not sure that was it. Again?',
      }),
    }),
    heard: heard(-37),
  };
  // After an unsure strike the app listens again: the big button would now end the step as not confirmed.
  all['follow-unsure-ring'] = {
    model: model({ practice: practice(both, { step: 10, marks: { 10: { unclear: 1 } } }) }),
    heard: heard(-48),
  };
  // The app moved on by itself after three unsure strikes.
  all['moved-unconfirmed'] = {
    model: model({
      practice: practice(both, {
        step: 11, marks: { 10: { status: 'unconfirmed', unclear: 3 } },
        message: 'Moved on. I could not be sure of that one.',
      }),
    }),
    heard: heard(-50),
  };
  // Play-along has just gone by a step that did not come in time: what the sign says of it stands for a second.
  const alongAfter = (status, { more = {}, at = input(), names = [] } = {}) => ({
    model: model({
      settings: { mode: 'along', input: at.source, ...more }, input: at,
      practice: practice(both, { step: 46, marks: { 45: status } }),
    }),
    songTime: both.steps[46].time - 0.2,
    heard: heard(-46, ...names),
  });
  all['along-missed'] = alongAfter('miss');
  all['along-missed-midi'] = alongAfter('miss', { at: input('midi', 'listening', { device: 'Digital Piano' }) });
  all['along-early'] = alongAfter('early', { names: [70, 58] });
  all['along-late'] = alongAfter('late', { names: [70, 58] });
  // Slower than the song, with nothing to say of the step before.
  all['along-slow'] = alongAfter('hit', { more: { tempo: 0.6 }, names: [70] });

  // ---------------------------------------------------------------- the input and its troubles

  all['mic-starting'] = {
    model: model({
      input: input('mic', 'starting'),
      practice: practice(both, {
        step: 10, state: 'ready',
        message: 'Start when ready. You are counted in.',
      }),
    }),
  };
  all['mic-recovering'] = { model: model({ input: input('mic', 'recovering'), practice: practice(both, { step: 10 }) }) };
  all['mic-error'] = { model: model({ input: input('mic', 'error'), practice: practice(both, { step: 10 }) }) };
  all['mic-held'] = { model: model({ input: input('mic', 'paused'), practice: practice(both, { step: 10 }) }) };
  all.off = { model: model({ input: input('none', 'off'), practice: practice(both, { step: 10 }) }) };
  all['warn-no-sound'] = {
    model: model({
      input: input('mic', 'listening', { warnings: [warning('no-sound', WARNINGS['no-sound'])] }),
      practice: practice(both, { step: 10 }),
    }),
    heard: heard(-120),
  };
  all['warn-interrupted'] = {
    model: model({
      input: input('mic', 'listening', { warnings: [warning('interrupted', WARNINGS.interrupted)] }),
      practice: practice(both, { step: 10 }),
    }),
  };
  // A warning that does not stop the listening: the lamp is dashed and the line says why.
  all['warn-processing'] = {
    model: model({
      input: input('mic', 'listening', { warnings: [warning('processing-on', WARNINGS['processing-on'])] }),
      practice: practice(both, { step: 10 }),
    }),
    heard: heard(-35, 82),
  };
  for (const code of ['low-sample-rate', 'lossy-path', 'main-thread-engine', 'blocks-lost', 'cannot-keep-up']) {
    all[`warn-${code}`] = {
      model: model({
        input: input('mic', 'listening', { warnings: [warning(code, 'What mic.js says of it at length, for the menu.')] }),
        practice: practice(both, { step: 10 }),
      }),
      heard: heard(-35, 82),
    };
  }
  // The same while the app has something to say: its sentence has the line.
  all['warn-processing-message'] = {
    model: model({
      input: input('mic', 'listening', { warnings: [warning('processing-on', WARNINGS['processing-on'])] }),
      practice: practice(both, {
        step: 1, marks: { 1: { unclear: 1 } }, verdict: { kind: 'unsure', have: [49, 53, 70], missing: [46], tries: 1 },
        message: `Low B${FLAT} not heard. Again?`,
      }),
    }),
    heard: heard(-29, 70, 53, 49),
  };
  all.midi = {
    model: model({
      settings: { input: 'midi' }, input: input('midi', 'listening', { device: 'Digital Piano' }),
      practice: practice(both, { step: 10 }),
    }),
  };
  all['midi-no-keyboard'] = {
    model: model({
      settings: { input: 'midi' },
      input: input('midi', 'listening', { warnings: [warning('no-midi-keyboard', WARNINGS['no-midi-keyboard'])] }),
      practice: practice(both, { step: 10 }),
    }),
  };
  all['keys-live'] = {
    model: model({ settings: { input: 'keys' }, input: input('keys', 'listening'), practice: practice(both, { step: 10 }) }),
    heard: heard(-12, 82, 53),
  };

  // ---------------------------------------------------------------- the clock: count-in, start, pause

  const counting = (countIn) => ({
    model: model({ settings: { mode: 'along' }, practice: practice(both, { step: 32, state: 'countin', countIn, lastAdvance: null }) }),
    songTime: both.steps[32].time - 1,
    heard: heard(-60),
  });
  // Before the first beat is known.
  all['count-zero'] = counting({ beat: 0, of: 0, barBeat: 0 });
  // The bar is known and its first beat has not sounded yet.
  all['count-ready'] = counting({ beat: 0, of: 4, barBeat: 0 });
  all['count-one'] = counting({ beat: 1, of: 4, barBeat: 1 });
  all['count-four'] = counting({ beat: 4, of: 4, barBeat: 4 });
  // To a pickup on the fourth beat: a whole bar and three beats, counted 1 2 3 4 1 2 3.
  all['count-pickup'] = counting({ beat: 6, of: 7, barBeat: 2 });
  all['along-ready'] = {
    model: model({
      settings: { mode: 'along' },
      practice: practice(both, {
        step: 32, state: 'ready', played: 'pending',
        message: 'Start when ready. You are counted in.',
      }),
    }),
    songTime: both.steps[32].time,
  };
  all['along-paused'] = {
    model: model({
      settings: { mode: 'along' },
      practice: practice(both, {
        step: 46, state: 'paused',
        message: 'Paused. Nothing is counted.',
      }),
    }),
    songTime: both.steps[46].time - 0.2,
  };
  // Listen mode plays on through the song: that is its stretch, whichever section it was started in.
  const noInput = input('none', 'off');
  all['listen-ready'] = {
    model: model({
      settings: { mode: 'listen' }, input: noInput,
      practice: practice(both, {
        step: 71, range: whole, state: 'ready', played: 'pending',
        message: 'Press play to hear it.',
      }),
    }),
    songTime: both.steps[71].time,
  };
  all['listen-paused'] = {
    model: model({
      settings: { mode: 'listen' }, input: noInput,
      practice: practice(both, {
        step: 120, range: whole, state: 'paused', played: 'pending',
        message: 'Paused.',
      }),
    }),
    songTime: both.steps[120].time,
  };

  // Follow is paused and the microphone hears somebody (playing, or on the telephone): neither the lamp nor the meter moves.
  all['paused-heard'] = {
    model: model({
      practice: practice(both, {
        step: 10, state: 'paused',
        message: 'Paused. Nothing is counted.',
      }),
    }),
    heard: heard(-22, 70, 58),
  };

  // ---------------------------------------------------------------- the notes called Do Re Mi: the names are wider

  const doReMi = (options, level, ...keys) => ({
    model: model({ settings: { names: 'solfege' }, practice: practice(both, options) }), heard: heard(level, ...keys),
  });
  all['solfege-follow'] = doReMi({ step: 10 }, -31, 82);
  // The three widest names there are, after 'Hears'.
  all['solfege-hears'] = doReMi({ step: 10 }, -20, 66, 58, 49);
  // The four widest names side by side, of which the chord wants one. (No chord of this song has them all: it is the
  // fullest the row can be asked to hold.)
  const most = both.steps.findIndex((step) => step.bar === 68 && step.notes.length === 6);
  const widest = both.steps[most].notes.map((note) => note.midi).sort((a, b) => a - b);
  all['solfege-four'] = doReMi({
    step: most, verdict: { kind: 'building', have: [54], missing: widest.filter((midi) => midi !== 54) },
    message: 'One of six keys so far.',
  }, -24, 54, 58, 61, 68);
  // The chord of this song with the widest names, all but the top key of it heard.
  all['solfege-five'] = doReMi({
    step: most, verdict: { kind: 'building', have: widest.slice(0, 5), missing: widest.slice(5) },
    message: `One more: Si${FLAT}.`,
  }, -24, ...widest.slice(0, 5));
  all['solfege-wrong'] = doReMi({
    step: 11, marks: { 11: { wrong: 1 } }, verdict: { kind: 'wrong', wrong: [69] },
    message: `That was La. Play La${FLAT}. It is the black key just to the left.`,
  }, -22, 69);
  const triad = both.steps.findIndex((step) => step.bar === 24 && step.notes.every((note) => note.hand === 'L') && step.notes.length === 3);
  all['solfege-wrong-chord'] = doReMi({
    step: triad, marks: { [triad]: { wrong: 1 } }, verdict: { kind: 'wrong', wrong: [57, 59] },
    message: `Those were La and Si. Play low Si${FLAT}, Re${FLAT} and Sol${FLAT}.`,
  }, -22, 57, 59);
  all['solfege-unsure'] = doReMi({
    step: 1, marks: { 1: { unclear: 1 } }, verdict: { kind: 'unsure', have: [49, 53, 70], missing: [46], tries: 1 },
    message: `Low Si${FLAT} not heard. Again?`,
  }, -29, 70, 53, 49);
  all['solfege-paused'] = doReMi({ step: 10, state: 'paused', message: 'Paused. Nothing is counted.' }, -35, 70);

  // ---------------------------------------------------------------- other songs: what an imported file may bring

  // The same notes under other section marks: a chart of its own, built as the controller builds one.
  const withSections = (sections) => buildChart({ ...song, sections }, { hands: 'both', transpose: 0 });
  const barTick = (number) => both.bars.find((bar) => bar.number === number).tick;
  const place = (one, bar, more = {}) => ({
    model: model({ chart: one, practice: practice(one, { step: stepIn(one, bar, 1), ...more }) }),
    heard: heard(-34, 61),
  });

  // One section, 'Song', of every bar there is: what a chart makes of a song that names none.
  all['one-section'] = place(withSections([]), 40);
  // Section names as long as a file may carry (60 characters), and one of a single letter.
  const wordy = [
    'Introduction for the right hand alone, played very quietly',
    'First statement of the main theme over a walking bass line',
    'B',
    'Development: the theme in the left hand, the chords above it',
    'Return of the main theme, louder, and the closing cadence',
  ];
  all['long-names'] = place(withSections(wordy.map((label, index) => ({ label, tick: barTick(index === 0 ? 0 : index * 19) }))), 60);
  // Thirty-one sections of three bars: rehearsal letters past Z.
  const three = [];
  for (let bar = 0; bar <= 90; bar += 3) three.push({ label: `Part ${three.length + 1}`, tick: barTick(bar) });
  all['thirty-sections'] = place(withSections(three), 85);
  // A section for every bar: more than any map can letter.
  all['many-sections'] = place(withSections(both.bars.map((bar, index) => ({ label: `Phrase ${index + 1}`, tick: bar.tick }))), 47);

  return all;
}
