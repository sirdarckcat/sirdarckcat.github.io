// Models for the pages and the menu (view-pages.js, view-menu.js) that tests/fixtures/models.js does not have:
// the states of the first page, the start page, the sound check, the trouble page, the summary and the menu that are rare,
// long or at a limit. Opened as tests/views.html?fixture=pages:<name>; tests/view-pages.test.mjs goes through them all.
//
// Built with the tools of models.js (see its head), on the chart of the song. The sentences are written
// here in the manner of the controller's (words.js, mic.js, soundcheck.js).

import { hostError } from '../../host.js';
import { describeError } from '../../mic.js';
import { OTHER_PARTS } from './models.js';
import { chartOf } from './models-score.js';

const FLAT = '\u266d';
const SYLLABLES = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
// The keys of a hard spot as the summary writes them ('B\u266d+D\u266d F'), in Do Re Mi.
const sung = (names) => names.replace(/[A-G]/g, (letter) => SYLLABLES[letter]);

/** Every fixture of this file, in the order they are listed here. */
export const PAGES_FIXTURE_NAMES = Object.freeze([
  'empty-solfege', 'empty-busy', 'empty-error', 'empty-errors',
  'start-lyrics', 'start-no-midi', 'start-asking', 'start-claude-asking', 'start-claude-allowed', 'start-claude-never',
  'start-keys', 'start-changed', 'start-along', 'start-long-title',
  'start-solfege', 'start-solfege-returning', 'start-solfege-sharps',
  'start-staff', 'start-staff-returning', 'start-staff-solfege', 'start-staff-no-room', 'start-page', 'start-off', 'start-returning-off',
  'soundcheck-first', 'soundcheck-loud', 'soundcheck-restarting', 'soundcheck-two-keys', 'soundcheck-one-lost', 'soundcheck-transposed',
  'soundcheck-solfege', 'soundcheck-solfege-finished', 'soundcheck-noisy', 'soundcheck-chord', 'soundcheck-chord-building',
  'soundcheck-chord-again', 'soundcheck-chord-noisy', 'soundcheck-chord-two', 'soundcheck-chord-through', 'soundcheck-chord-lost',
  'soundcheck-chord-hand', 'soundcheck-chord-solfege', 'soundcheck-page', 'soundcheck-off', 'soundcheck-finished-page',
  'trouble-unknown-code', 'trouble-two-ways', 'trouble-picked-mic', 'trouble-midi-refused-off', 'trouble-unasked',
  'trouble-claude-first', 'trouble-claude-never', 'trouble-claude-elsewhere', 'trouble-claude-refused', 'trouble-claude-by-hand',
  'trouble-claude-asked', 'trouble-claude-late',
  'summary-clean', 'summary-last-section', 'summary-mixed', 'summary-long-names', 'summary-one-wrong', 'summary-keys', 'summary-along-keys',
  'summary-notice', 'summary-solfege', 'summary-hear', 'summary-hear-only', 'summary-takes-only', 'summary-along-hear',
  'menu-start', 'menu-summary', 'menu-empty', 'menu-keys', 'menu-busy', 'menu-along', 'menu-one-hand', 'menu-one-bar', 'menu-no-midi',
  'menu-limits', 'menu-solfege', 'menu-staff', 'menu-staff-no-room',
  'menu-hear', 'menu-takes', 'menu-both', 'menu-others', 'menu-over-replay', 'menu-off', 'menu-page', 'menu-full', 'menu-staff-no-keys',
  'menu-no-fingers', 'menu-install', 'menu-by-hand',
]);

// A study in 64ths, for both hands and with signs in every bar: as sheet music one bar of it is wider than a phone, and only on
// a tall one is there room for it when that is turned on its side.
const study = () => {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const line = (keysAt) => Array.from({ length: 8 * 64 }, (_, i) => (
    `${keysAt(i % 64, i >> 6).map((midi) => names[midi % 12] + (Math.floor(midi / 12) - 1)).join('+')}:1.5`
  )).join(' ');
  return chartOf({
    key: [0, false], parts: [0, 4 * 1920],
    R: line((i, bar) => [0, 4].map((over) => 60 + ((7 * i + 5 * bar) % 24) + over)),
    L: line((i, bar) => [36 + ((5 * i + 3 * bar) % 19)]),
  });
};

/**
 * The fixtures of this file (PAGES_FIXTURE_NAMES).
 * @param {object} tools  from models.js fixtureTools()
 * @returns {Record<string, { model: object, heard?: { level: number, notes: Array<{ midi: number, strength: number }> } }>}
 */
export function fixtures(tools) {
  const { model, practice, input, menu, summary } = tools;
  const both = tools.chart('both', 0);
  const rangeOf = (chart, index) => ({ from: chart.sections[index].firstStep, to: chart.sections[index].lastStep });
  const heard = (level, ...keys) => ({ level, notes: keys.map((midi) => ({ midi, strength: 0.8 })) });
  const noInput = input('none', 'off');
  const all = {};

  // ---- no song yet

  const empty = (more) => ({ model: model({ screen: 'empty', chart: null, input: noInput, ...more }) });
  const opening = (more) => ({ opening: { busy: false, error: '', said: '', ...more } });
  all['empty-solfege'] = empty({ settings: { names: 'solfege' } });
  all['empty-busy'] = empty(opening({ busy: true }));
  all['empty-error'] = empty(opening({ error: 'That is not a MIDI file. Choose one that ends in .mid, .midi or .kar.' }));
  // As much as can be said of files: none of several could be used, the first has a long name, and more are being read.
  all['empty-errors'] = empty(opening({
    busy: true,
    error:
      '\u201cNocturne in E flat major opus 9 number 2 arranged for two hands (final).pdf\u201d is not a MIDI file. '
      + '3 others could not be read either.',
  }));

  // ---- start

  // A song with words: that is said where it takes no line of its own.
  all['start-lyrics'] = { model: model({ screen: 'start', chart: tools.chart('both', 0, true), input: noInput }) };
  // A browser without Web MIDI: the screen keys and just listening are the only other ways in.
  all['start-no-midi'] = { model: model({ screen: 'start', input: input('none', 'off', { midiAvailable: false }) }) };
  // The big button was tapped and the browser is asking for the microphone.
  all['start-asking'] = { model: model({ screen: 'start', input: input('mic', 'starting') }) };
  // The same on claude.ai, which asks before the browser does (host.js); and after a yes, when the page has been loaded again for it.
  const framed = { midiAvailable: false }; // no page is given a MIDI keyboard there
  all['start-claude-asking'] = { model: model({ screen: 'start', input: input('mic', 'starting', framed), start: { host: 'asks' } }) };
  all['start-claude-allowed'] = {
    model: model({ screen: 'start', input: input('none', 'off', framed), start: { returning: true, host: 'allowed' } }),
  };
  // In its app, for who has chosen to stay there: the big button is for what there is.
  all['start-claude-never'] = { model: model({ screen: 'start', input: input('none', 'off', framed), start: { host: 'never' } }) };
  // Someone who plays on the screen keys, transposed, looping, through the song: the short page with many words. So that they are
  // many, the parts of the song have longer names here.
  all['start-keys'] = {
    model: model({
      screen: 'start',
      settings: { input: 'keys', hands: 'left', mode: 'along', tempo: 0.55, transpose: -3, through: true, loop: true },
      chart: tools.divided(OTHER_PARTS, { hands: 'left', transpose: -3 }),
      start: { returning: true, place: 'Middle theme \u00b7 Bar 21' },
      input: noInput,
    }),
  };
  // A first visit on which something was changed in the menu: what practice starts with, and the explanation.
  all['start-changed'] = {
    model: model({
      screen: 'start',
      settings: { hands: 'right' },
      start: { returning: false, place: 'Bridge \u00b7 Bar 58' },
      input: noInput,
    }),
  };
  // A first visit on which Play along was chosen in the menu: the explanation is of that one.
  all['start-along'] = { model: model({ screen: 'start', settings: { mode: 'along', tempo: 0.6 }, input: noInput }) };
  // A song opened from a file: a title as long as the controller lets one be, and nothing known about it.
  const longSong = {
    id: 'nocturne', title: 'Nocturne in E flat major opus 9 number 2 arranged for two hands by the teacher v3', keyName: '', bpm: 96,
    lyrics: false,
  };
  all['start-long-title'] = { model: model({ screen: 'start', song: longSong, input: noInput }) };
  // In Do Re Mi: a first visit, a later one, and one in a key with sharps (up a semitone).
  all['start-solfege'] = { model: model({ screen: 'start', settings: { names: 'solfege' }, input: noInput }) };
  all['start-solfege-returning'] = {
    model: model({
      screen: 'start',
      settings: { names: 'solfege', hands: 'right', mode: 'along', tempo: 0.7 },
      start: { returning: true, place: 'Part A 2 \u00b7 Bar 12' },
      input: noInput,
    }),
  };
  all['start-solfege-sharps'] = {
    model: model({
      screen: 'start',
      settings: { names: 'solfege', transpose: 1 },
      start: { returning: true, place: 'Part A 1 \u00b7 Bar 6' },
      input: noInput,
    }),
  };
  // As sheet music: a first visit, a later one with one hand from the middle of the song on, and one in Do Re Mi.
  const staff = { score: 'staff', chordNames: false };
  all['start-staff'] = { model: model({ screen: 'start', settings: staff, input: noInput }) };
  all['start-staff-returning'] = {
    model: model({
      screen: 'start',
      settings: { ...staff, hands: 'right', mode: 'along', tempo: 0.7 },
      start: { returning: true, place: 'Bridge \u00b7 Bar 58' },
      input: noInput,
    }),
  };
  all['start-staff-solfege'] = { model: model({ screen: 'start', settings: { ...staff, names: 'solfege' }, input: noInput }) };
  // A song from a file that has no room as sheet music on a phone.
  const full = study();
  const studySong = { id: 'study', title: 'Study', keyName: 'C major', bpm: 100, lyrics: false };
  all['start-staff-no-room'] = { model: model({ screen: 'start', chart: full, song: studySong, settings: staff, input: noInput }) };
  // What is played is kept until the page is closed, or not at all: on a first visit, and before the microphone on a later one.
  all['start-page'] = { model: model({ screen: 'start', input: noInput, recording: 'page' }) };
  all['start-off'] = { model: model({ screen: 'start', settings: { replay: false }, input: noInput }) };
  all['start-returning-off'] = {
    model: model({
      screen: 'start',
      settings: { input: 'mic', replay: false },
      start: { returning: true, place: 'Part A 2 \u00b7 Bar 12' },
      input: noInput,
    }),
  };

  // ---- sound check

  const check = (more) => ({
    keys: [
      { midi: 44, state: 'now', tries: 0 }, { midi: 56, state: 'todo', tries: 0 }, { midi: 61, state: 'todo', tries: 0 },
      { midi: 77, state: 'todo', tries: 0 },
    ],
    chord: null,
    level: 'none',
    noisy: false,
    findings: [],
    devices: [],
    finished: false,
    ...more,
  });
  // The first moment: nothing heard yet.
  all['soundcheck-first'] = { model: model({ screen: 'soundcheck', soundcheck: check() }), heard: heard(-80) };
  // Too loud, three microphones to choose from (one with a long name), a key heard that is not on the picture.
  all['soundcheck-loud'] = {
    model: model({
      screen: 'soundcheck',
      input: input('mic', 'listening', { device: 'USB audio interface with a very long product name (2 in, 2 out)' }),
      soundcheck: check({
        keys: [
          { midi: 44, state: 'done', tries: 0 }, { midi: 56, state: 'done', tries: 2 }, { midi: 61, state: 'now', tries: 2 },
          { midi: 77, state: 'todo', tries: 0 },
        ],
        level: 'loud',
        findings: [{ label: 'Level', text: 'The piano arrives very loud. Move the device a little away if wrong keys are heard.' }],
        devices: [
          { id: 'default', label: 'Built-in microphone', selected: false },
          { id: 'usb-1', label: 'USB audio interface with a very long product name (2 in, 2 out)', selected: true },
          { id: 'bt-1', label: '', selected: false },
        ],
      }),
    }),
    heard: heard(-4, 61, 101, 22),
  };
  // Another microphone was picked: the stream starts again and the check stays on show.
  all['soundcheck-restarting'] = {
    model: model({
      screen: 'soundcheck',
      input: input('mic', 'starting'),
      soundcheck: check({
        keys: [
          { midi: 44, state: 'done', tries: 0 }, { midi: 56, state: 'now', tries: 0 }, { midi: 61, state: 'todo', tries: 0 },
          { midi: 77, state: 'todo', tries: 0 },
        ],
        level: 'none',
        devices: [
          { id: 'default', label: 'Built-in microphone', selected: false }, { id: 'usb-1', label: 'USB audio interface', selected: true },
        ],
      }),
    }),
  };
  // A song of a narrow range asks for two keys only; finished, and nothing to report.
  all['soundcheck-two-keys'] = {
    model: model({
      screen: 'soundcheck',
      soundcheck: check({
        keys: [
          { midi: 60, state: 'done', tries: 0 }, { midi: 72, state: 'done', tries: 1 },
        ],
        level: 'good', finished: true,
      }),
    }),
    heard: heard(-22),
  };

  // The highest key was struck three times and not heard; the others were.
  all['soundcheck-one-lost'] = {
    model: model({
      screen: 'soundcheck',
      soundcheck: check({
        keys: [44, 56, 61, 77].map((midi) => ({ midi, state: midi === 77 ? 'missed' : 'done', tries: midi === 77 ? 3 : 0 })),
        level: 'quiet',
        findings: [
          { label: 'Level', text: 'The piano arrives quietly. Move the device a little closer.' },
          { label: 'High notes', text: 'High notes hardly come through. Turn the device so that it faces the strings.' },
        ],
        finished: true,
      }),
    }),
    heard: heard(-52),
  };

  // A digital piano that was left transposed: every key was struck three times, and none was the one asked for.
  all['soundcheck-transposed'] = {
    model: model({
      screen: 'soundcheck',
      soundcheck: check({
        keys: [44, 56, 61, 77].map((midi) => ({ midi, state: 'missed', tries: 3 })),
        level: 'good',
        findings: [{ label: 'Tuning', text: 'I hear the keys 2 semitones too low. If your piano can transpose, set that to 0.' }],
        finished: true,
      }),
    }),
    heard: heard(-24),
  };

  // In Do Re Mi: a key with a sign in its name is asked for once more; and the end, with two that were not heard.
  all['soundcheck-solfege'] = {
    model: model({
      screen: 'soundcheck',
      settings: { names: 'solfege' },
      soundcheck: check({
        keys: [
          { midi: 44, state: 'missed', tries: 3 }, { midi: 56, state: 'done', tries: 0 }, { midi: 61, state: 'now', tries: 1 },
          { midi: 77, state: 'todo', tries: 0 },
        ],
        level: 'good',
        findings: [{ label: 'Low notes', text: `Low La${FLAT} was not heard. Move the device nearer the low keys.` }],
      }),
    }),
    heard: heard(-27, 61),
  };
  all['soundcheck-solfege-finished'] = {
    model: model({
      screen: 'soundcheck',
      settings: { names: 'solfege' },
      soundcheck: check({
        keys: [44, 56, 61, 77].map((midi) => ({ midi, state: [44, 77].includes(midi) ? 'missed' : 'done', tries: 0 })),
        level: 'good',
        findings: [{ label: 'Low notes', text: `Low La${FLAT} was not heard. Move the device nearer the low keys.` }],
        finished: true,
      }),
    }),
    heard: heard(-31),
  };

  // Somebody is talking: two keys were heard, hardly over it, and strikes at the third were not to be told from it.
  const lowHeard = { label: 'Low notes', text: 'Low notes come through.' };
  const room = {
    label: 'Room',
    text: 'There is talking or other noise in the room. Keys and chords may need a second strike. A quieter room or the device '
      + 'nearer the piano helps.',
  };
  all['soundcheck-noisy'] = {
    model: model({
      screen: 'soundcheck',
      soundcheck: check({
        keys: [
          { midi: 44, state: 'done', tries: 0 }, { midi: 56, state: 'done', tries: 0 }, { midi: 61, state: 'now', tries: 0 },
          { midi: 77, state: 'todo', tries: 0 },
        ],
        level: 'good',
        noisy: true,
        findings: [room, lowHeard],
      }),
    }),
    heard: heard(-29, 55, 62, 67),
  };

  // The chord after the keys: asked for, one of its keys heard, struck whole with one that did not come through, and in talk.
  const four = (lost = []) => [44, 56, 61, 77].map((midi) => ({
    midi, state: lost.includes(midi) ? 'missed' : 'done', tries: lost.includes(midi) ? 3 : 0,
  }));
  const chord = (more) => ({
    keys: [[32, 'L'], [44, 'L'], [68, 'R'], [72, 'R'], [75, 'R'], [80, 'R']].map(([midi, hand]) => ({ midi, hand })),
    state: 'now', tries: 0, have: [], missing: [], building: false, lost: [],
    ...more,
  });
  const asked = (more) => ({ keys: four(), level: 'good', findings: [lowHeard], ...more });
  const page = (more, level, ...keys) => (
    { model: model({ screen: 'soundcheck', soundcheck: check(more) }), heard: heard(level, ...keys) }
  );
  all['soundcheck-chord'] = page(asked({ chord: chord() }), -52, 77);
  const some = { tries: 1, have: [68], missing: [32, 44, 72, 75, 80], building: true };
  all['soundcheck-chord-building'] = page(asked({ chord: chord(some) }), -26, 68);
  const most = { tries: 1, have: [44, 68, 72, 75, 80], missing: [32] };
  all['soundcheck-chord-again'] = page(asked({ chord: chord(most) }), -22, 44, 68, 72, 75, 80);
  all['soundcheck-chord-noisy'] = page(
    asked({ keys: four([77]), chord: chord({ tries: 2 }), noisy: true, findings: [room, lowHeard] }), -24, 63, 68,
  );
  // One hand alone, two keys.
  const pair = [60, 64].map((midi) => ({ midi, hand: 'R' }));
  all['soundcheck-chord-two'] = {
    ...page(asked({ keys: [60, 64, 67, 72].map((midi) => ({ midi, state: 'done', tries: 0 })), chord: chord({ keys: pair }) }), -40),
  };

  // How it ends: all of it through; one key of the left hand not; the whole left hand not, and one of the single keys; in Do Re Mi.
  const over = (more, ...findings) => ({ keys: four(), level: 'good', finished: true, findings, ...more });
  const chordFact = (text) => ({ label: 'Chord', text });
  const tuned = { label: 'Tuning', text: 'In tune.' };
  all['soundcheck-chord-through'] = page(
    over({ chord: chord({ state: 'done', have: [32, 44, 68, 72, 75, 80] }) }, chordFact('The chord came through.'), tuned, lowHeard),
    -31,
  );
  const softly = 'Play the left hand as firmly as the right, or move the device nearer the low keys.';
  const gone = { state: 'missed', tries: 3, ...most, lost: [32] };
  const lowest = `The left hand's low A${FLAT} did not come through. ${softly}`;
  all['soundcheck-chord-lost'] = page(over({ chord: chord(gone) }, chordFact(lowest), tuned, lowHeard), -33);
  const oneHand = 'The left hand did not come through. Play it as firmly as the right, or move the device nearer the low '
    + 'keys. To play with one hand alone, choose it in the menu.';
  all['soundcheck-chord-hand'] = page(
    over({
      keys: four([77]),
      chord: chord({ state: 'missed', tries: 3, have: [68, 72, 75, 80], missing: [32, 44], lost: [32, 44] }),
      level: 'quiet',
      noisy: true,
    }, { label: 'Level', text: 'The piano arrives quietly. Move the device closer if keys are missed.' }, room, chordFact(oneHand),
    { label: 'Tuning', text: '18 cents flat. I have tuned my ear to it.' }, lowHeard),
    -47,
  );
  const sungLowest = `The left hand's low La${FLAT} did not come through. ${softly}`;
  const solfege = page(over({ chord: chord(gone) }, chordFact(sungLowest), lowHeard), -33);
  solfege.model = model({ screen: 'soundcheck', settings: { names: 'solfege' }, soundcheck: solfege.model.soundcheck });
  all['soundcheck-chord-solfege'] = solfege;

  // What is played is kept until the page is closed, before and after; and not at all.
  const kept = (recording, more, level) => ({
    model: model({ screen: 'soundcheck', settings: { replay: recording !== 'off' }, recording, soundcheck: check(more) }),
    heard: heard(level),
  });
  all['soundcheck-page'] = kept('page', {}, -80);
  all['soundcheck-off'] = kept('off', {}, -80);
  all['soundcheck-finished-page'] = kept('page', over({}, tuned, lowHeard), -33);

  // ---- trouble

  // A code this version of the page has never heard of, with a lot to say, and no MIDI in the browser.
  all['trouble-unknown-code'] = {
    model: model({
      screen: 'trouble',
      input: input('none', 'off', { midiAvailable: false }),
      trouble: {
        code: 'stream-interrupted',
        message: 'The microphone stopped in the middle of listening and did not come back by itself.',
        hint:
          'Close other apps and browser tabs that may be using the microphone, check that the cable or the headset is still connected, '
          + 'then try again. If it keeps happening, another browser may get on better with this microphone.',
        detail:
          'InvalidStateError: The AudioContext was interrupted by the system '
          + '(interruption-1700000000-0f3a9c21-77b4-4d9e-a1c0-5e2f6b8d9a10)',
        canRetry: true,
        ways: ['keys', 'listen'],
      },
    }),
  };
  // Nothing to try again and no MIDI in the browser: the fewest ways on there can be, and no footer.
  all['trouble-two-ways'] = {
    model: model({
      screen: 'trouble',
      input: input('none', 'off', { midiAvailable: false }),
      trouble: {
        code: 'unsupported', message: 'This browser cannot give the page a microphone.', hint: 'Open the page in another browser.',
        detail: '', canRetry: false, ways: ['keys', 'listen'],
      },
    }),
  };
  // A microphone that was picked does not start: the one the browser would choose is the first way on, and there are four.
  all['trouble-picked-mic'] = {
    model: model({
      screen: 'trouble',
      input: noInput,
      trouble: {
        code: 'microphone-busy',
        message: 'The microphone could not be started.',
        hint: 'Another app may be using it, for example a call or a recorder. Close that app, then try again.',
        detail: 'NotReadableError: Could not start audio source',
        canRetry: true,
        ways: ['mic', 'midi', 'keys', 'listen'],
      },
    }),
  };

  // A way on is the microphone, and nothing is recorded.
  all['trouble-midi-refused-off'] = {
    model: model({
      screen: 'trouble',
      settings: { input: 'midi', replay: false },
      input: noInput,
      trouble: {
        code: 'midi-refused',
        message: 'The MIDI keyboard was not allowed.',
        hint: 'Try again and choose Allow. If nothing asks you, allow MIDI devices for this site in the browser.',
        detail: '',
        canRetry: true,
        ways: ['mic', 'keys', 'listen'],
      },
    }),
  };
  // Refused before anybody can have read a question.
  const refusal = 'NotAllowedError: Permission denied';
  all['trouble-unasked'] = {
    model: model({ screen: 'trouble', input: noInput, trouble: tools.trouble(describeError('permission-denied', refusal, 'unasked')) }),
  };
  // On claude.ai (host.js). In its app: the first thing said on a first visit, what is said when the microphone is tried all the same, and
  // the first of the two where a link leads to a page that gets a microphone. Then: it was told no, and its permissions open from here or
  // do not; it has asked, and nobody has allowed it; and it was told yes, but has not loaded the page again.
  const claude = (key, { ways, link = '', detail = refusal } = {}) => {
    const trouble = tools.trouble(hostError(key, detail, link), 'mic', false);
    return { model: model({ screen: 'trouble', input: input('none', 'off', framed), trouble: { ...trouble, ways: ways || trouble.ways } }) };
  };
  const link = 'https://claude.ai/artifact/A1b2C3d4E5f6G7h8J9k0Lm';
  all['trouble-claude-first'] = claude('host-never/copy', { link, detail: '', ways: ['stay'] });
  all['trouble-claude-never'] = claude('host-never/copy', { link });
  all['trouble-claude-elsewhere'] = claude('host-never/open', { link: 'https://piano.example/', detail: '', ways: ['stay'] });
  all['trouble-claude-refused'] = claude('host-refused');
  all['trouble-claude-by-hand'] = claude('host-refused/by-hand');
  all['trouble-claude-asked'] = claude('permission-denied/asks');
  all['trouble-claude-late'] = claude('host-late');

  // ---- summary

  // Everything confirmed, nothing wrong, no hard spot, no earlier pass.
  const cleanRange = rangeOf(both, 2);
  const clean = practice(both, {
    step: cleanRange.to, finished: true, range: cleanRange, played: 'hit', marks: { [cleanRange.to]: 'hit' },
  });
  all['summary-clean'] = {
    model: model({
      screen: 'summary', practice: clean,
      summary: summary(both, clean, { title: both.sections[2].name, next: { section: 3, name: both.sections[3].name } }),
    }),
  };

  // The last section of the song: nothing comes next, so "again" is the button that matters.
  const lastIndex = both.sections.length - 1;
  const lastRange = rangeOf(both, lastIndex);
  const lastMarks = { [lastRange.to]: 'hit', [lastRange.from + 2]: 'skipped', [lastRange.from + 3]: { status: 'unconfirmed', wrong: 2 } };
  const lastPass = practice(both, { step: lastRange.to, finished: true, range: lastRange, played: 'hit', marks: lastMarks });
  all['summary-last-section'] = {
    model: model({
      screen: 'summary', practice: lastPass,
      summary: summary(both, lastPass, {
        title: both.sections[lastIndex].name, next: null, best: { confirmed: 3, steps: lastRange.to - lastRange.from + 1 },
      }),
    }),
  };

  // Play-along with every kind of mark, and a pass that was left before its end: seven counts to keep apart.
  const mixedRange = rangeOf(both, 3);
  const mixedMarks = {};
  for (let i = mixedRange.from; i <= mixedRange.to; i++) {
    const n = i - mixedRange.from;
    if (i > mixedRange.to - 9) mixedMarks[i] = 'pending';
    else if (n % 7 === 2) mixedMarks[i] = { status: 'early', offset: -0.07 };
    else if (n % 9 === 5) mixedMarks[i] = { status: 'late', offset: 0.1 };
    else if (n % 11 === 6) mixedMarks[i] = { status: 'miss', wrong: 1 };
    else if (n % 13 === 8) mixedMarks[i] = 'unconfirmed';
    else if (n % 17 === 12) mixedMarks[i] = 'skipped';
  }
  const mixed = practice(both, { step: mixedRange.to, finished: true, range: mixedRange, played: 'hit', marks: mixedMarks });
  all['summary-mixed'] = {
    model: model({
      screen: 'summary',
      settings: { mode: 'along', tempo: 0.85 },
      practice: mixed,
      summary: summary(both, mixed, {
        timed: true, title: both.sections[3].name, next: { section: 4, name: both.sections[4].name },
        best: { confirmed: 12, steps: mixedRange.to - mixedRange.from + 1 },
      }),
    }),
  };

  // The longest words a summary can be given: a section label of sixty letters, long names in the hard spots,
  // and wrong keys by the hundred.
  const partRange = rangeOf(both, 0);
  const part = practice(both, {
    step: partRange.to,
    finished: true,
    range: partRange,
    played: 'hit',
    marks: {
      [partRange.to]: 'hit', 12: 'unconfirmed', 13: { status: 'skipped', wrong: 60 }, 19: 'skipped',
      39: { status: 'unconfirmed', wrong: 4 }, 40: 'skipped', 47: { status: 'hit', wrong: 64 },
    },
  });
  const wordy = summary(both, part, {
    title: 'Theme one, the second time round, with the long ending (take 2)',
    next: { section: 1, name: 'Theme two with the pickup and the walking bass line' },
  });
  const longNames = `B${FLAT}+D${FLAT}+F+A${FLAT}+\u2026 E${FLAT}+G${FLAT}+B${FLAT}+D${FLAT}+\u2026 A${FLAT}+C+E${FLAT}+G${FLAT}+\u2026 `
    + `D${FLAT}+F+A${FLAT}+C+\u2026 \u2026`;
  all['summary-long-names'] = {
    model: model({
      screen: 'summary',
      practice: part,
      summary: { ...wordy, spots: wordy.spots.map((spot) => ({ ...spot, names: longNames, text: '12 moved on \u00b7 11 not confirmed' })) },
    }),
  };

  // One wrong key: the sentence in the singular.
  const oneWrong = practice(both, {
    step: partRange.to, finished: true, range: partRange, played: 'hit',
    marks: { [partRange.to]: 'hit', 30: { status: 'hit', wrong: 1 } },
  });
  all['summary-one-wrong'] = {
    model: model({
      screen: 'summary', practice: oneWrong,
      summary: summary(both, oneWrong, { title: both.sections[0].name, next: { section: 1, name: both.sections[1].name } }),
    }),
  };

  // The same with the screen keys: nothing was heard by ear, and nothing can have been in doubt.
  const byKeys = ({ summary: counted, ...rest }) => ({
    ...rest, input: input('keys', 'listening'), summary: { ...counted, input: 'keys' },
  });
  all['summary-keys'] = { model: byKeys(all['summary-one-wrong'].model) };
  // Play-along on the screen keys: a step that was missed was missed, for the app reads those keys exactly.
  const missedMarks = Object.fromEntries(Object.entries(mixedMarks).filter(([, mark]) => mark !== 'unconfirmed' && mark !== 'pending'));
  const missed = practice(both, {
    step: mixedRange.to, finished: true, range: mixedRange, played: 'hit', marks: { ...missedMarks, [mixedRange.to]: 'miss' },
  });
  all['summary-along-keys'] = {
    model: byKeys(model({
      screen: 'summary',
      settings: { mode: 'along', tempo: 0.85, input: 'keys' },
      practice: missed,
      summary: summary(both, missed, {
        input: 'keys', timed: true, title: both.sections[3].name, next: { section: 4, name: both.sections[4].name },
      }),
    })),
  };

  // A passing notice lies over the heading of the page for a few seconds.
  all['summary-notice'] = {
    model: model({
      screen: 'summary',
      practice: clean,
      summary: summary(both, clean, { title: both.sections[2].name, next: { section: 3, name: both.sections[3].name } }),
      notice: { id: 1, text: 'MIDI keyboard connected.', short: 'MIDI keyboard connected.' },
    }),
  };

  // In Do Re Mi, up a semitone: hard spots with sharps in their names.
  const sharp = tools.chart('both', 1);
  const spotted = practice(sharp, {
    step: partRange.to, finished: true, range: partRange, played: 'hit',
    marks: {
      [partRange.to]: 'hit', 12: 'unconfirmed', 13: 'skipped', 19: 'skipped', 39: { status: 'unconfirmed', wrong: 2 }, 47: 'skipped',
    },
  });
  const counted = summary(sharp, spotted, { title: sharp.sections[0].name, next: { section: 1, name: sharp.sections[1].name } });
  all['summary-solfege'] = {
    model: model({
      screen: 'summary', settings: { names: 'solfege', transpose: 1 }, practice: spotted,
      summary: { ...counted, spots: counted.spots.map((spot) => ({ ...spot, names: sung(spot.names) })) },
    }),
  };

  // The pass can be heard again, and there are recordings of the song; one of the two alone; both after Play along.
  const again = ({ model: { summary: one, ...rest } }, replay, takes) => ({ model: { ...rest, summary: { ...one, replay, takes } } });
  all['summary-hear'] = again(all['summary-mixed'], 84, 5);
  all['summary-hear-only'] = again(all['summary-mixed'], 84, 0);
  all['summary-takes-only'] = again(all['summary-mixed'], 0, 5);
  all['summary-along-hear'] = again(all['summary-along-keys'], 84, 5);

  // ---- menu

  const under = practice(both, { step: 33, state: 'paused', message: 'Paused. Nothing is counted.' });
  const twoSongs = [
    { id: tools.song.id, title: tools.song.title, current: true, seconds: 153, lyrics: false, kept: true },
    { id: 'prelude', title: 'Prelude in C', current: false, seconds: 128, lyrics: false, kept: true },
  ];

  // Over the start page, before anything runs: the map sets where practice will start; no sound check yet.
  all['menu-start'] = { model: model({ screen: 'start', input: noInput, menu: menu(both, null, { tuning: '' }) }) };
  // Over the summary.
  all['menu-summary'] = {
    model: model({
      screen: 'summary', practice: clean,
      summary: summary(both, clean, { title: both.sections[2].name, next: { section: 3, name: both.sections[3].name } }),
      menu: menu(both, clean),
    }),
  };
  // Over the first page, where there is no song yet.
  all['menu-empty'] = empty({ menu: { ...menu(both, null, { songs: [], tuning: '' }), sections: [] } });
  // The screen keys are the input: the menu says how the letter rows of a computer keyboard play.
  all['menu-keys'] = {
    model: model({
      settings: { input: 'keys' }, input: input('keys', 'listening'), practice: under, menu: menu(both, under, { tuning: '' }),
    }),
  };
  // A file is being read.
  all['menu-busy'] = { model: model({ practice: under, menu: menu(both, under, { importBusy: true, songs: twoSongs }) }) };
  // Everything that can be switched is the other way round, and a MIDI keyboard is the input.
  const transposed = tools.chart('right', -2);
  const along = practice(transposed, {
    step: transposed.sections[4].firstStep + 3, state: 'paused', message: 'Paused. Nothing is counted.', autoAdvance: 0,
  });
  all['menu-along'] = {
    model: model({
      settings: {
        mode: 'along', hands: 'right', input: 'midi', tempo: 0.7, through: true, loop: true, octaves: true, autoAdvance: 0, accompany: true,
        headphones: true,
        clicks: false, keySounds: false, transpose: -2, theme: 'dark',
      },
      chart: transposed,
      input: input('midi', 'listening', { device: 'Digital Piano MIDI 1' }),
      practice: along,
      menu: menu(transposed, along, { tuning: '' }),
    }),
  };
  // A song for the right hand alone, on a device whose screen goes dark, and a notice that passes while the menu is open.
  const melody = tools.chart('right', 0);
  const single = practice(melody, { step: 12, state: 'paused', message: 'Paused. Nothing is counted.' });
  all['menu-one-hand'] = {
    model: model({
      settings: { hands: 'right' },
      practice: single,
      menu: menu(melody, single, { noHand: 'left', screenNote: 'The screen may go dark here. Set a longer screen time-out.' }),
      notice: { id: 3, text: 'The microphone was unplugged. Another one is used now.', short: 'Another microphone is used.' },
    }),
  };
  // The loop goes round one bar: the menu says which.
  const inBar = both.steps[under.step].bar;
  const barSteps = both.steps.map((step, index) => (step.bar === inBar ? index : -1)).filter((index) => index >= 0);
  const looped = practice(both, {
    step: under.step, state: 'paused', message: 'Paused. Nothing is counted.', range: { from: barSteps[0], to: barSteps.at(-1) },
  });
  all['menu-one-bar'] = { model: model({ settings: { loop: true }, practice: looped, menu: menu(both, looped) }) };
  // No MIDI in the browser, a paused microphone with something to say, an imported song with the longest title
  // on the stand, sections with the longest labels, and some that are called by their bars.
  const wordyMenu = menu(both, under, {
    songs: [
      { id: longSong.id, title: longSong.title, current: true, seconds: 262, lyrics: false, kept: false },
      { id: tools.song.id, title: tools.song.title, current: false, seconds: 153, lyrics: false, kept: true },
    ],
    tuning: 'The piano is 31 cents sharp. Adjusted.',
    storage: 'This browser keeps nothing for this page. Settings last until the page is closed.',
    version: '1.0.3',
  });
  wordyMenu.sections = wordyMenu.sections.map((section, index) => ({
    ...section,
    name: [section.name, 'A section with a label of sixty letters to see how it wraps', `Bars ${section.bars}`][index % 3],
  }));
  all['menu-no-midi'] = {
    model: model({
      song: longSong,
      input: input('mic', 'paused', {
        midiAvailable: false,
        device: 'USB audio interface with a very long product name (2 in, 2 out)',
        warnings: [
          {
            code: 'processing-on',
            message:
              'Your browser is filtering the microphone for speech. Held notes may fade and be missed. '
              + 'Another browser or microphone may work better.',
          },
          { code: 'low-rate', message: 'The microphone runs at a low sample rate. High notes may be missed.' },
        ],
      }),
      practice: under,
      menu: wordyMenu,
    }),
  };
  // The numbers at their limits: a press further does nothing, and says so by its look.
  const raised = tools.chart('both', 12);
  const listening = practice(raised, {
    step: 5, state: 'paused', message: 'Paused.', autoAdvance: 10, range: { from: 0, to: raised.steps.length - 1 },
  });
  all['menu-limits'] = {
    model: model({
      settings: { mode: 'listen', tempo: 0.4, transpose: 12, autoAdvance: 10 }, chart: raised, input: noInput, practice: listening,
      menu: menu(raised, listening),
    }),
  };

  // In Do Re Mi, without the names of the chords, and with the letter rows, whose places the menu tells.
  all['menu-solfege'] = {
    model: model({
      settings: { names: 'solfege', chordNames: false, input: 'keys' }, input: input('keys', 'listening'), practice: under,
      menu: menu(both, under, { tuning: '' }),
    }),
  };

  // As sheet music, with the names of the chords all the same.
  all['menu-staff'] = {
    model: model({ settings: { score: 'staff', chordNames: true }, practice: under, menu: menu(both, under) }),
  };
  const early = practice(full, { step: 5 });
  all['menu-staff-no-room'] = {
    model: model({ chart: full, song: studySong, settings: staff, practice: early, menu: menu(full, early) }),
  };

  // ---- menu: what can be heard again, and what is said of recording

  const paused = (more, rest = {}) => ({ model: model({ practice: under, menu: menu(both, under, more), ...rest }) });
  const takes = tools.takes();
  // The pass that has just been paused; recordings of earlier ones; both; and recordings of other songs alone.
  all['menu-hear'] = paused({ replay: 84 });
  all['menu-takes'] = paused({ takes });
  all['menu-both'] = paused({ replay: 84, takes });
  all['menu-others'] = paused({ room: { count: 12, songs: 3, bytes: 31e6, limit: 500e6 } });
  // Opened while what was played is being heard: it is offered all the same.
  all['menu-over-replay'] = {
    model: tools.replay(both, { step: 33, state: 'paused', menu: menu(both, under, { takes }) }),
  };
  // Nothing is recorded any more. What was kept before is there.
  all['menu-off'] = paused({ takes }, { settings: { replay: false } });
  // A browser that keeps nothing: what was played in this visit can be heard as long as the page is open.
  all['menu-page'] = paused({
    replay: 84, takes: tools.takes({ kept: false, name: '' }).slice(0, 2),
    storage: 'This browser keeps nothing for this page. Settings last until the page is closed.',
    takesNote: 'This browser keeps no recordings. What you play can be heard again until this page is closed.',
  }, { recording: 'page' });
  // One that has no room for more.
  all['menu-full'] = paused({
    replay: 84, takes, takesNote: 'There was no room for the last recording. It can be heard until this page is closed.',
  }, { recording: 'page' });
  // Sheet music in a window that leaves it no keyboard: there is no place for the numbers of the fingers.
  all['menu-staff-no-keys'] = paused({}, { settings: staff });
  // A song so long that it has none.
  const bare = {
    ...both, fingered: false, steps: both.steps.map((step) => ({ ...step, notes: step.notes.map((one) => ({ ...one, finger: 0 })) })),
  };
  all['menu-no-fingers'] = { model: model({ chart: bare, practice: under, menu: menu(bare, under) }) };
  // The page as an app of the device: one the browser would install, with a new version waiting; and on an iPhone.
  const asApp = (app) => ({ model: model({ practice: under, menu: menu(both, under, { app }) }) });
  all['menu-install'] = asApp({ kept: true, install: 'ask', update: true });
  all['menu-by-hand'] = asApp({ kept: true, install: 'by-hand', update: false });

  return all;
}
