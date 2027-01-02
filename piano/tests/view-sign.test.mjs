// Tests for the sign (view-sign.js): the place line, the listening sign, the controls and the block of a count-in.
//
// First everything that is decided without a document, as plain functions on the chart of a whole song. Then
// the part in a real browser (Chromium through Playwright), on the fixture page, for every practice fixture of
// tests/fixtures/models.js, of models-sign.js and of models-replay.js at the sizes people use, in both themes: no
// script errors, no request that leaves the page, nothing of the part outside its block or over its neighbour, no
// text under 25 px, the contrast of every mark and text from the computed colours, the marked things exactly the
// fixture's, the controls where the Layout puts them and reachable, the ring that shows where the keyboard is. Last,
// the part by itself: what play-along says of a step and for how long, what of the screen moves when play is paused and
// goes on or a second of a replay passes, what other names for the notes change, what a step costs, what heard() may touch,
// what destroy() leaves.
//
// Run with: node --test piano/tests/view-sign.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildChart } from '../chart.js';
import { buildDisplay, chartFacts } from '../view-data.js';
import { ICONS, STATUS_ICON } from '../view-glyphs.js';
import { layoutFor, MIN_TEXT } from '../view-layout.js';
import {
  answerSeats, barCells, buttonPlan, buttonPlans, cellsPlan, clockText, countPlan, fitButtonLabel, heardNames, lampScale, mainButton,
  mapStates, meterLit, placePlan, replayRowPlan, replaySeats, sentences, sentencesFit, signFacts, signMetrics, signWord, SIGN_WORDS,
  WARNING_LINES, wordRowPlan,
} from '../view-sign.js';
import { ACCENTED, cutAway } from './fixtures/cut-away.js';
import { checkModel } from './fixtures/fake-view.js';
import { fixtures as baseFixtures, fixtureTools, OTHER_PARTS } from './fixtures/models.js';
import { fixtures as replayFixtures, REPLAY_FIXTURE_NAMES } from './fixtures/models-replay.js';
import { chartOf } from './fixtures/models-score.js';
import { fixtures as signFixtures, SIGN_FIXTURE_NAMES } from './fixtures/models-sign.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const song = songFrom(readFileSync(SONG_FILE));
const tools = fixtureTools(song);
const both = tools.chart('both');
// The song in ten parts of other lengths than its own: one has a name of twelve letters, and the last has 18 bars (57 to 74).
const inParts = tools.divided(OTHER_PARTS);
const displayOf = (chart, width = 390, height = 844) => buildDisplay(chart, layoutFor(width, height, chartFacts(chart)));
const display = displayOf(both);

// Phones both ways, with and without the browser's bars, tablets, a laptop.
const SIZES = [
  [360, 640], [390, 664], [390, 844], [844, 390], [667, 375], [640, 360], [768, 1024], [1024, 768], [1200, 608], [1440, 900],
];
// The edges of what the Layout promises: the smallest window, low phones, the lowest one on its side, a large screen; and a wide
// phone on its side and a small laptop, whose blocks are cut in other ways.
const MORE_SIZES = [
  [320, 320], [320, 568], [360, 560], [375, 553], [640, 340], [480, 320], [600, 700], [740, 360], [1280, 720], [1920, 1080],
];
// The fixtures of models.js that show the practice screen.
const PRACTICE = ['follow-chord', 'follow-melody', 'building', 'wrong', 'unsure', 'moved-on', 'paused', 'count-in', 'along', 'listen',
  'right-hand-only', 'left-hand-only', 'bridge', 'last-step', 'finished', 'screen-keys', 'sharps', 'notice', 'no-chord-names',
  'solfege-chord', 'solfege-melody', 'solfege-widest', 'solfege-wrong', 'solfege-paused', 'solfege-along', 'solfege-sharps',
  'solfege-no-chord-names'];

// What every fixture must show: the state word (`said`: what play-along says for a second in its place), what the big
// button does, and whether it is a block of ink (the way on) or an outline (the way out); `offer`: the hand of which a button
// takes its place, with one for both; `told`: what the message line of a replay says of the step before, for a second as well.
const say = (word, does, more = {}) => ({ word, said: '', does, solid: !does.startsWith('played'), ...more });
const EXPECTED = {
  'follow-chord': say('Listening', 'played'),
  'follow-melody': say('Listening', 'played'),
  building: say('Hears', 'played'),
  wrong: say('Wrong key', 'played', { solid: true }),
  unsure: say('Not sure', 'played-unsure', { solid: true }),
  'moved-on': say('Listening', 'played'),
  paused: say('Paused', 'continue'),
  'count-in': say('Count in', 'pause'),
  along: say('Listening', 'pause'),
  listen: say('Playing', 'pause'),
  'right-hand-only': say('Listening', 'played'),
  'left-hand-only': say('Listening', 'played'),
  bridge: say('Listening', 'played'),
  'last-step': say('Listening', 'played'),
  finished: say('The end', 'play'),
  'screen-keys': say('Screen keys', 'played'),
  sharps: say('Listening', 'played'),
  notice: say('Listening', 'played'),
  'no-chord-names': say('Listening', 'played'),
  'solfege-chord': say('Listening', 'played'),
  'solfege-melody': say('Listening', 'played'),
  'solfege-widest': say('Listening', 'played'),
  'solfege-wrong': say('Wrong key', 'played', { solid: true }),
  'solfege-paused': say('Paused', 'continue'),
  'solfege-along': say('Listening', 'pause'),
  'solfege-sharps': say('Listening', 'played'),
  'solfege-no-chord-names': say('Listening', 'played'),
  'sign:long-name': say('Listening', 'played'),
  'sign:last-section': say('Listening', 'played'),
  'sign:short-section': say('Listening', 'played'),
  'sign:pickup': say('Ready', 'start'),
  'sign:loop-spot': say('Listening', 'played'),
  'sign:left-rest-bars': say('Listening', 'played'),
  'sign:hears-three': say('Listening', 'played'),
  'sign:loud': say('Listening', 'played'),
  'sign:silent': say('Listening', 'played'),
  'sign:building-wide': say('Hears', 'played'),
  'sign:building-two': say('Hears', 'played'),
  'sign:wrong-chord': say('Wrong key', 'played', { solid: true }),
  'sign:unsure-2': say('Not sure', 'played-unsure', { solid: true }),
  'sign:unsure-never': say('Not sure', 'played-unsure', { solid: true }),
  'sign:unsure-5': say('Not sure', 'played-unsure', { solid: true }),
  'sign:unsure-firmly': say('Not sure', 'played-unsure', { solid: true }),
  'sign:unsure-room': say('Not sure', 'played-unsure', { solid: true }),
  'sign:follow-unsure-ring': say('Listening', 'played-unsure'),
  'sign:moved-unconfirmed': say('Listening', 'played'),
  'sign:taken-again': say('Listening', 'played'),
  'sign:offer-right': say('Not sure', 'played-unsure', { solid: true, offer: 'Right hand' }),
  'sign:offer-left': say('Not sure', 'played-unsure', { solid: true, offer: 'Left hand' }),
  'sign:along-missed': say('Listening', 'pause', { said: 'Not heard' }),
  'sign:along-missed-midi': say('MIDI keyboard', 'pause', { said: 'Missed' }),
  'sign:along-early': say('Listening', 'pause', { said: 'Early' }),
  'sign:along-late': say('Listening', 'pause', { said: 'Late' }),
  'sign:along-slow': say('Listening', 'pause'),
  'sign:mic-starting': say('Starting', 'start'),
  'sign:mic-recovering': say('Reconnecting', 'played'),
  'sign:mic-error': say('Mic trouble', 'played'),
  'sign:mic-held': say('Mic paused', 'played'),
  'sign:off': say('Not listening', 'played'),
  'sign:warn-no-sound': say('No sound', 'played'),
  'sign:warn-interrupted': say('Interrupted', 'played'),
  'sign:warn-processing': say('Listening', 'played'),
  'sign:warn-low-sample-rate': say('Listening', 'played'),
  'sign:warn-lossy-path': say('Listening', 'played'),
  'sign:warn-main-thread-engine': say('Listening', 'played'),
  'sign:warn-blocks-lost': say('Listening', 'played'),
  'sign:warn-cannot-keep-up': say('Listening', 'played'),
  'sign:warn-processing-message': say('Not sure', 'played-unsure', { solid: true }),
  'sign:midi': say('MIDI keyboard', 'played'),
  'sign:midi-no-keyboard': say('No keyboard', 'played'),
  'sign:keys-live': say('Screen keys', 'played'),
  'sign:count-zero': say('Count in', 'pause'),
  'sign:count-ready': say('Count in', 'pause'),
  'sign:count-one': say('Count in', 'pause'),
  'sign:count-four': say('Count in', 'pause'),
  'sign:count-pickup': say('Count in', 'pause'),
  'sign:along-ready': say('Ready', 'start'),
  'sign:along-paused': say('Paused', 'continue'),
  'sign:listen-ready': say('Ready', 'play'),
  'sign:listen-paused': say('Paused', 'continue'),
  'sign:paused-heard': say('Paused', 'continue'),
  'sign:solfege-follow': say('Listening', 'played'),
  'sign:solfege-hears': say('Listening', 'played'),
  'sign:solfege-four': say('Hears', 'played'),
  'sign:solfege-five': say('Hears', 'played'),
  'sign:solfege-wrong': say('Wrong key', 'played', { solid: true }),
  'sign:solfege-wrong-chord': say('Wrong key', 'played', { solid: true }),
  'sign:solfege-unsure': say('Not sure', 'played-unsure', { solid: true }),
  'sign:solfege-paused': say('Paused', 'continue'),
  'sign:one-section': say('Listening', 'played'),
  'sign:long-names': say('Listening', 'played'),
  'sign:thirty-sections': say('Listening', 'played'),
  'sign:many-sections': say('Listening', 'played'),
  'replay:playing': say('Replay', 'pause'),
  'replay:paused': say('Replay', 'continue'),
  'replay:ringing': say('Replay', 'pause'),
  'replay:end': say('Replay', 'again'),
  'replay:broken-off': say('Replay', 'again'),
  'replay:earlier': say('Replay \u00b7 19 Dec', 'pause'),
  'replay:earlier-paused': say('Replay \u00b7 19 Dec', 'continue'),
  'replay:long': say('Replay \u00b7 19 Dec', 'pause'),
  'replay:along': say('Replay', 'pause'),
  'replay:along-early': say('Replay', 'pause', { told: 'Early.' }),
  'replay:along-late': say('Replay', 'pause', { told: 'Late.' }),
  'replay:along-miss': say('Replay', 'pause', { told: 'Not heard.' }),
  'replay:count-in': say('Replay', 'pause'),
  'replay:said': say('Replay', 'pause'),
  'replay:wrong': say('Replay', 'pause'),
  'replay:unsure': say('Replay', 'pause'),
  'replay:keys': say('Replay', 'pause'),
  'replay:staff': say('Replay', 'pause'),
  'replay:solfege': say('Replay', 'pause'),
};
const REPLAYS = REPLAY_FIXTURE_NAMES.filter((name) => name !== 'menu').map((name) => `replay:${name}`); // (the menu covers that one)
const ALL_NAMES = [...PRACTICE, ...SIGN_FIXTURE_NAMES.map((name) => `sign:${name}`), ...REPLAYS];
const LABEL_OF = {
  played: 'I played it', 'played-unsure': 'I played it', pause: 'Pause', continue: 'Continue', start: 'Start', play: 'Play',
  again: 'Play again',
};

// A Model with only what the sign reads, for the tests of its words: in the first section of the song, which has 106 steps.
const practiceOf = (more = {}) => ({
  revision: 1, step: 10, results: both.steps.map(() => ({ status: 'pending', offset: null, wrong: 0, unclear: 0 })),
  range: { from: 0, to: 105 }, section: 0,
  state: 'playing', countIn: null, verdict: { kind: 'waiting', have: [], missing: [], wrong: [], tries: 0, of: 3 }, lastAdvance: null,
  offer: '', message: '', ...more,
});
const modelOf = ({ practice = {}, settings = {}, input = {}, replay = null } = {}) => ({
  practice: practiceOf(practice),
  settings: { mode: 'follow', hands: 'both', loop: false, through: false, tempo: 1, autoAdvance: 3, ...settings },
  input: { source: 'mic', status: 'listening', warnings: [], device: '', midiAvailable: true, ...input },
  replay: replay && { at: 42, seconds: 84, input: 'mic', id: '', begun: 0, ...replay },
});

// ============================================================================ the words

test('signWord: one word for every state of the practice and of the input, in a fixed order of precedence', () => {
  const word = (how, said) => signWord(modelOf(how), said);
  const lit = { lamp: true, live: false };
  const out = { lamp: false, live: false };
  assert.deepEqual(word(), { key: 'listening', word: 'Listening', liveWord: 'Hears', tone: 'plain', icon: '', lamp: true, live: true });
  assert.equal(word({ input: { source: 'midi' } }).word, 'MIDI keyboard');
  assert.equal(word({ input: { source: 'midi' } }).liveWord, 'MIDI');
  assert.equal(word({ input: { source: 'keys' } }).word, 'Screen keys');
  assert.equal(word({ input: { source: 'keys' } }).liveWord, 'Keys');

  const verdict = (kind) => ({ practice: { verdict: { kind, have: [], missing: [], wrong: [], tries: 1, of: 3 } } });
  assert.deepEqual(word(verdict('building')), {
    key: 'building', word: 'Hears', liveWord: '', tone: 'plain', icon: '', ...lit,
  });
  assert.deepEqual(word(verdict('wrong')), {
    key: 'wrong', word: 'Wrong key', liveWord: '', tone: 'bad', icon: 'cross', ...lit,
  });
  assert.deepEqual(word(verdict('unsure')), {
    key: 'unsure', word: 'Not sure', liveWord: '', tone: 'unsure', icon: 'q', ...lit,
  });
  assert.equal(word({ ...verdict('building'), input: { source: 'midi' } }).word, 'MIDI');

  // The practice's own states come before anything the input says.
  const countIn = { practice: { state: 'countin', countIn: { beat: 2, of: 4, barBeat: 2 } }, settings: { mode: 'along' } };
  assert.deepEqual(word(countIn), { key: 'count', word: 'Count in', liveWord: '', tone: 'plain', icon: '', ...lit });
  assert.equal(word({ ...countIn, input: { status: 'starting' } }).lamp, false, 'the lamp is lit only while the input listens');
  assert.equal(word({ practice: { state: 'paused' }, input: { status: 'error' } }).word, 'Paused');
  // Paused, nothing is counted: the lamp is out (and the meter, which goes by it) though the microphone goes on hearing.
  assert.deepEqual(word({ practice: { state: 'paused' } }), {
    key: 'paused', word: 'Paused', liveWord: '', tone: 'box', icon: 'pause', ...out,
  });
  assert.equal(word({ practice: { state: 'finished' } }).word, 'The end');
  assert.equal(word({ practice: { state: 'ready' } }).word, 'Ready');
  assert.equal(word({ practice: { state: 'countin', countIn: null } }).word, 'Ready', 'a count-in without its count is not one yet');

  // Listen mode judges nothing: no lamp, whatever the input does.
  assert.deepEqual(word({ settings: { mode: 'listen' }, input: { source: 'none', status: 'off' } }), {
    key: 'playing', word: 'Playing', liveWord: '', tone: 'plain', icon: 'listen', ...out,
  });
  assert.equal(word({ settings: { mode: 'listen' }, practice: { state: 'ready' } }).word, 'Ready');
  assert.equal(word({ settings: { mode: 'listen' } }).lamp, false);

  // The input: off, in trouble, starting, getting its stream back, held.
  assert.equal(word({ input: { source: 'none', status: 'off' } }).word, 'Not listening');
  assert.equal(word({ input: { status: 'off' } }).word, 'Not listening');
  assert.equal(word({ input: { status: 'error' } }).word, 'Mic trouble');
  assert.equal(word({ input: { source: 'midi', status: 'error' } }).word, 'No input');
  assert.equal(word({ input: { status: 'starting' } }).word, 'Starting');
  assert.equal(word({ input: { status: 'recovering' } }).word, 'Reconnecting');
  assert.equal(word({ input: { status: 'paused' } }).word, 'Mic paused');
  assert.equal(word({ input: { source: 'midi', status: 'paused' } }).word, 'Paused');
  for (const status of ['off', 'error', 'starting', 'recovering', 'paused']) assert.equal(word({ input: { status } }).lamp, false, status);

  // Warnings that mean nothing can be heard are said by the word itself; the others leave it alone.
  const warned = (code) => ({ input: { warnings: [{ code, message: 'A sentence.' }] } });
  assert.deepEqual(word(warned('no-sound')), {
    key: 'no-sound', word: 'No sound', liveWord: '', tone: 'unsure', icon: 'micoff', ...out,
  });
  assert.equal(word(warned('interrupted')).word, 'Interrupted');
  assert.equal(word({ input: { source: 'midi', warnings: [{ code: 'no-midi-keyboard', message: 'A sentence.' }] } }).word, 'No keyboard');
  assert.equal(word(warned('processing-on')).word, 'Listening');
  assert.equal(word(warned('processing-on')).lamp, true);
  assert.equal(word({ ...warned('no-sound'), ...verdict('wrong') }).word, 'No sound', 'no verdict is shown while nothing can be heard');

  // What play-along says of the step that has gone by: each word with a shape of its own. By microphone a step that gave
  // no sign was not heard; whether it was missed only a MIDI keyboard and the screen keys can tell.
  const along = { settings: { mode: 'along' } };
  const midi = { ...along, input: { source: 'midi' } };
  assert.deepEqual(word(along, 'early'), {
    key: 'said', word: 'Early', liveWord: '', tone: 'early', icon: STATUS_ICON.early, ...lit,
  });
  assert.deepEqual(word(along, 'late'), {
    key: 'said', word: 'Late', liveWord: '', tone: 'late', icon: STATUS_ICON.late, ...lit,
  });
  assert.deepEqual(word(along, 'miss'), {
    key: 'said', word: 'Not heard', liveWord: '', tone: 'box', icon: STATUS_ICON.miss, ...lit,
  });
  assert.deepEqual(word(midi, 'miss'), {
    key: 'said', word: 'Missed', liveWord: '', tone: 'miss', icon: STATUS_ICON.miss, ...lit,
  });
  assert.equal(word({ ...along, input: { source: 'keys' } }, 'miss').word, 'Missed');
  assert.equal(word({ ...along, practice: { state: 'paused' } }, 'late').word, 'Paused');
  assert.equal(word({ ...along, ...warned('no-sound') }, 'miss').word, 'No sound', 'a dead microphone is the first thing to say');
  assert.equal(word({ ...along, ...verdict('wrong') }, 'late').word, 'Wrong key', 'what is wrong now comes before what was late');
  assert.equal(word({ ...along, ...verdict('building') }, 'late').word, 'Late', 'and that before what is coming in');

  // Every word is one of the list the part measures, every mark one of the shared marks, and none shouts.
  const seen = [
    word(along, 'early'), word(along, 'late'), word(along, 'miss'), word(midi, 'miss'), word(), word(verdict('building')),
    word(verdict('wrong')), word(verdict('unsure')), word(countIn), word({ practice: { state: 'paused' } }),
    word({ practice: { state: 'finished' } }), word({ practice: { state: 'ready' } }), word({ settings: { mode: 'listen' } }),
    word({ input: { status: 'off' } }), word({ input: { status: 'error' } }), word({ input: { source: 'keys', status: 'error' } }),
    word({ input: { status: 'starting' } }), word({ input: { status: 'recovering' } }), word({ input: { status: 'paused' } }),
    word(warned('no-sound')), word(warned('interrupted')), word(warned('no-midi-keyboard')), word({ input: { source: 'midi' } }),
    word({ input: { source: 'keys' } }),
  ];
  for (const one of seen) {
    assert.ok(SIGN_WORDS.includes(one.word), `"${one.word}" is measured`);
    if (one.liveWord) assert.ok(SIGN_WORDS.includes(one.liveWord), `"${one.liveWord}" is measured`);
    if (one.icon) assert.ok(Object.hasOwn(ICONS, one.icon), `the mark "${one.icon}" exists`);
  }
  for (const text of SIGN_WORDS) assert.ok(!text.includes('!') && text.length <= 14, `"${text}" is calm and short`);
  assert.equal(new Set(SIGN_WORDS).size, SIGN_WORDS.length);
});

test('signFacts: chips, pending marks, try pips, the beat, the last step and the warning', () => {
  const facts = (how) => signFacts(modelOf(how), display);
  // The third quarter of bar 23: A flat, D flat, F in the left hand and an A flat above in the right.
  const step = 303;
  assert.deepEqual(both.steps[step].notes.map((note) => `${note.midi}${note.hand}`), ['56L', '61L', '65L', '68R']);
  const unsure = facts({
    practice: {
      step, verdict: { kind: 'unsure', have: [68, 61, 65, 61], missing: [56], wrong: [], tries: 1, of: 3 }, message: 'Again?',
    },
  });
  assert.deepEqual(
    unsure.chips,
    [
      { midi: 61, name: 'Db', kind: 'have', hand: 'L' }, { midi: 65, name: 'F', kind: 'have', hand: 'L' },
      { midi: 68, name: 'Ab', kind: 'have', hand: 'R' },
    ],
    'the keys that count, each once, from the lowest up, with their hands',
  );
  assert.deepEqual(unsure.pending, ['L']);
  assert.deepEqual(unsure.pips, { on: 1, of: 3 });
  assert.equal(unsure.message, 'Again?');
  assert.equal(unsure.last, null);
  assert.equal(unsure.listens, true);

  const building = facts({
    practice: { step, verdict: { kind: 'building', have: [56], missing: [61, 65, 68], wrong: [], tries: 0, of: 3 } },
  });
  assert.deepEqual(building.chips.map((chip) => chip.name), ['Ab']);
  assert.deepEqual(building.pending, ['L', 'L', 'R']);
  assert.equal(building.pips, null, 'pips only count unsure strikes');

  const wrong = facts({ practice: { step, verdict: { kind: 'wrong', have: [56], missing: [61], wrong: [64, 57], tries: 0, of: 3 } } });
  assert.deepEqual(wrong.chips, [{ midi: 57, name: 'A', kind: 'wrong', hand: '' }, { midi: 64, name: 'E', kind: 'wrong', hand: '' }]);
  assert.deepEqual(wrong.pending, []);

  // The app never moves on by itself: nothing to count. More tries than can be drawn: eight.
  assert.equal(facts({ practice: { verdict: { kind: 'unsure', have: [], missing: [], wrong: [], tries: 4, of: 0 } } }).pips, null);
  assert.deepEqual(facts({ practice: { verdict: { kind: 'unsure', have: [], missing: [], wrong: [], tries: 11, of: 12 } } }).pips, {
    on: 8, of: 8,
  });

  // Follow mode shows how the last step ended, with the mark the summary uses for it, until a key of the next is heard.
  for (const [status, label] of [['hit', 'confirmed'], ['skipped', 'moved on by you'], ['unconfirmed', 'not confirmed']]) {
    const last = facts({ practice: { lastAdvance: { step: 9, status } } }).last;
    assert.deepEqual(last, { status, icon: STATUS_ICON[status], label: `Last step: ${label}` });
  }
  const lastHit = { lastAdvance: { step: 9, status: 'hit' } };
  assert.equal(facts({ practice: { ...lastHit, state: 'paused' } }).last, null);
  assert.equal(facts({ practice: { lastAdvance: { step: 9, status: 'pending' } } }).last, null);
  assert.equal(
    facts({ practice: { ...lastHit, verdict: { kind: 'building', have: [46], missing: [49], wrong: [], tries: 0, of: 3 } } }).last, null,
  );
  assert.equal(facts({ practice: lastHit, settings: { mode: 'along' } }).last, null, 'play-along has a word for it, or nothing to say');

  // The tempo, where a clock runs or will: always before the start, later only when it is not the tempo of the song.
  const tempo = (mode, state, value) => facts({ practice: { state }, settings: { mode, tempo: value } }).tempo;
  assert.equal(tempo('along', 'ready', 1), '100%');
  assert.equal(tempo('listen', 'ready', 0.85), '85%');
  assert.equal(tempo('along', 'playing', 1), '');
  assert.equal(tempo('along', 'playing', 0.6), '60%');
  assert.equal(tempo('listen', 'paused', 0.55), '55%', 'in whole hundredths, whatever 0.55 is to a computer');
  assert.equal(tempo('follow', 'ready', 0.6), '', 'follow mode has no clock');

  // The count-in: its beat once it has one.
  assert.deepEqual(facts({ practice: { state: 'countin', countIn: { beat: 3, of: 4, barBeat: 3 } } }).beat, { beat: 3, of: 4 });
  assert.equal(facts({ practice: { state: 'countin', countIn: { beat: 0, of: 0, barBeat: 0 } } }).beat, null);
  assert.equal(facts().beat, null);

  // Warnings: the one that stops the listening first.
  const two = [{ code: 'processing-on', message: 'Filtered.' }, { code: 'no-sound', message: 'No sound comes.' }];
  assert.deepEqual(facts({ input: { warnings: two } }).warning, { code: 'no-sound', message: WARNING_LINES['no-sound'], critical: true });
  assert.deepEqual(
    facts({ input: { warnings: [two[0]] } }).warning,
    { code: 'processing-on', message: WARNING_LINES['processing-on'], critical: false },
  );
  const unknown = { code: 'constructor', message: 'Something new.' };
  assert.deepEqual(facts({ input: { warnings: [unknown] } }).warning, { ...unknown, critical: false }, 'a code without a line of its own');
  assert.equal(facts().warning, null);

  // No lamp and no level where nothing is listened to.
  assert.equal(facts({ settings: { mode: 'listen' } }).listens, false);
  assert.equal(facts({ input: { source: 'none', status: 'off' } }).listens, false);
  assert.equal(facts({ input: { status: 'starting' } }).listens, true);

  // A step past the end (the stretch is finished) still has a step to look at.
  assert.doesNotThrow(() => facts({ practice: { step: both.steps.length, state: 'finished' } }));
});

test('mainButton: what the big button does and says in every mode and state, and when Pause belongs beside it', () => {
  const button = (how) => mainButton(modelOf(how));
  const way = { solid: true, pause: false };
  const played = { label: 'I played it', solid: false, pause: true };
  assert.deepEqual(button(), { ...played, key: 'played', icon: 'skip' }, 'the way on is to play');
  const results = practiceOf().results;
  results[10] = { status: 'pending', offset: null, wrong: 0, unclear: 2 };
  assert.deepEqual(
    button({ practice: { results } }), { ...played, key: 'played-unsure', icon: 'ring' },
    'after an unsure strike the step would end as not confirmed: the ring says so',
  );
  assert.equal(button({ practice: { verdict: { kind: 'unsure', have: [], missing: [], wrong: [], tries: 1, of: 3 } } }).solid, true);
  assert.equal(button({ practice: { verdict: { kind: 'wrong', have: [], missing: [], wrong: [60], tries: 0, of: 3 } } }).solid, true);
  assert.equal(button({ practice: { verdict: { kind: 'building', have: [46], missing: [], wrong: [], tries: 0, of: 3 } } }).solid, false);

  // While the input is still starting (the browser may be asking about the microphone) it is the same button: the
  // controller keeps a tap on it until the input listens.
  for (const how of [{ practice: { state: 'ready' } }, { practice: { state: 'paused' } }, { settings: { mode: 'along' } }, {}]) {
    assert.deepEqual(button({ ...how, input: { status: 'starting' } }), button(how), JSON.stringify(how));
  }

  assert.deepEqual(button({ settings: { mode: 'along' } }), { key: 'pause', label: 'Pause', icon: 'pause', ...way });
  assert.equal(button({ settings: { mode: 'listen' } }).key, 'pause');
  assert.equal(
    button({ settings: { mode: 'along' }, practice: { state: 'countin', countIn: { beat: 1, of: 4, barBeat: 1 } } }).key, 'pause',
  );
  for (const mode of ['follow', 'along', 'listen']) {
    assert.deepEqual(button({ settings: { mode }, practice: { state: 'paused' } }), {
      key: 'continue', label: 'Continue', icon: 'tri', ...way,
    });
  }
  assert.deepEqual(button({ practice: { state: 'ready' } }), { key: 'start', label: 'Start', icon: 'tri', ...way });
  assert.equal(button({ settings: { mode: 'along' }, practice: { state: 'finished' } }).key, 'start');
  assert.deepEqual(button({ settings: { mode: 'listen' }, practice: { state: 'ready' } }), {
    key: 'play', label: 'Play', icon: 'tri', ...way,
  });
  assert.equal(button({ settings: { mode: 'listen' }, practice: { state: 'finished', step: both.steps.length } }).key, 'play');
  const ways = [
    {}, { settings: { mode: 'along' } }, { practice: { state: 'paused' } }, { practice: { state: 'ready' } },
    { settings: { mode: 'listen' }, practice: { state: 'ready' } }, { settings: { mode: 'along' }, practice: { state: 'finished' } },
    { practice: { state: 'finished' } }, { input: { status: 'starting' }, practice: { state: 'ready' } },
  ];
  for (const how of ways) {
    const { label, icon, pause } = button(how);
    // While play is on there is always one button that stops it, and never two.
    const running = !how.practice || how.practice.state === 'playing';
    assert.equal(Number(label === 'Pause') + Number(pause), running ? 1 : 0, JSON.stringify(how));
    assert.ok(Object.hasOwn(ICONS, icon) && !label.includes('!'));
    assert.equal(label, LABEL_OF[button(how).key]);
  }
});

test('in a replay: one word, with the day of a recording, a clock, and what was said then; nothing that says that anything listens', () => {
  const day = new Date(2026, 11, 19, 18, 42).getTime();
  const states = { playing: {}, countin: { countIn: { beat: 2, of: 4, barBeat: 2 } }, paused: {}, finished: { step: both.steps.length } };
  const otherwise = [
    {}, { settings: { mode: 'along', tempo: 0.7 } }, { settings: { mode: 'listen' } }, { input: { status: 'error' } },
    { input: { source: 'none', status: 'off' } }, { input: { warnings: [{ code: 'no-sound', message: 'A sentence.' }] } },
    ...['wrong', 'unsure', 'building'].map((kind) => (
      { practice: { verdict: { kind, have: [56], missing: [60], wrong: [57], tries: 1, of: 3 }, lastAdvance: { step: 9, status: 'hit' } } }
    )),
  ];
  for (const [state, more] of Object.entries(states)) {
    for (const [begun, word] of [[0, 'Replay'], [day, 'Replay\u00a0\u00b7 19\u00a0Dec']]) {
      const how = state === 'paused' ? { tone: 'box', icon: 'pause' } : { tone: 'plain', icon: 'listen' };
      for (const one of otherwise) {
        const model = modelOf({ ...one, practice: { ...one.practice, state, ...more }, replay: { begun } });
        for (const said of ['', 'late']) {
          assert.deepEqual(
            signFacts(model, display, said),
            {
              word: { key: 'replay', word, liveWord: '', lamp: false, live: false, ...how }, listens: false, chips: [], pending: [],
              pips: null, beat: null, last: null, tempo: '', clock: { long: '0:42 of 1:24', short: '0:42' }, message: said && 'Late.',
              warning: null,
            },
            `${state}, ${JSON.stringify(one)}, ${said || 'nothing'} said`,
          );
        }
      }
    }
  }

  // Where play-along speaks of a step the word stands now, so its line says it: in the words that belong to what was played on then,
  // whatever listens now. What the app itself said comes before that.
  const message = (said, input, text = '') => (
    signFacts(modelOf({ settings: { mode: 'along' }, practice: { message: text }, replay: { input } }), display, said).message
  );
  assert.deepEqual(['early', 'late', 'miss', ''].map((said) => message(said, 'mic')), ['Early.', 'Late.', 'Not heard.', '']);
  assert.deepEqual(['early', 'late', 'miss', ''].map((said) => message(said, 'keys')), ['Early.', 'Late.', 'Missed.', '']);
  assert.equal(message('miss', 'midi'), 'Missed.');
  for (const said of ['early', 'late', 'miss', '']) assert.equal(message(said, 'mic', 'Back to bar 7.'), 'Back to bar 7.');
  // Without one nothing has changed, and there is no clock.
  assert.equal(signFacts(modelOf(), display).clock, null);
});

test('clockText: minutes and seconds, from an hour on hours too, and the first number alone', () => {
  const at = (seconds) => clockText(seconds, 4200);
  const times = [[0, '0:00'], [9, '0:09'], [59, '0:59'], [60, '1:00'], [754, '12:34'], [3599, '59:59'], [3600, '1:00:00'], [3729, '1:02:09']];
  for (const [seconds, time] of times) assert.deepEqual(at(seconds), { long: `${time} of 1:10:00`, short: time });
  assert.equal(clockText(0, 1).long, '0:00 of 0:01');
  assert.equal(clockText(84, 84).long, '1:24 of 1:24');
});

test('mainButton in a replay: Pause, Continue and Play again, whatever the mode was, and Pause never beside it', () => {
  const way = { solid: true, pause: false };
  const wanted = {
    playing: { key: 'pause', label: 'Pause', icon: 'pause', ...way }, countin: { key: 'pause', label: 'Pause', icon: 'pause', ...way },
    paused: { key: 'continue', label: 'Continue', icon: 'tri', ...way },
    finished: { key: 'again', label: 'Play again', icon: 'again', ...way },
  };
  for (const mode of ['follow', 'along', 'listen']) {
    for (const [state, button] of Object.entries(wanted)) {
      const results = practiceOf().results;
      results[10] = { status: 'pending', offset: null, wrong: 1, unclear: 2 };
      assert.deepEqual(mainButton(modelOf({ settings: { mode }, practice: { state, results }, replay: {} })), button, `${mode}, ${state}`);
    }
  }
});

test('sentences: a message taken apart where its sentences end', () => {
  assert.deepEqual(sentences('That was A. Play A\u266d. It is the black key just to the left.'),
    ['That was A.', 'Play A\u266d.', 'It is the black key just to the left.']);
  assert.deepEqual(sentences('Low B\u266d not heard. Again?'), ['Low B\u266d not heard.', 'Again?']);
  assert.deepEqual(sentences('One more: low B\u266d.'), ['One more: low B\u266d.']);
  assert.deepEqual(sentences('Listening is paused (a call, Siri, another app). It continues when that ends.'),
    ['Listening is paused (a call, Siri, another app).', 'It continues when that ends.']);
  assert.deepEqual(sentences('Tempo 0.8 of the song'), ['Tempo 0.8 of the song'], 'a full stop inside a number ends nothing');
  assert.deepEqual(sentences('  Paused.   Nothing is counted.  '), ['Paused.', 'Nothing is counted.']);
  assert.deepEqual(sentences(''), []);
  assert.deepEqual(sentences(null), []);
  assert.deepEqual(sentences('No end'), ['No end']);
});

test('sentencesFit: only whole sentences, as many as the lines hold when the words run on', () => {
  const widthOf = (text) => 10 * text.length; // a space is as wide as a letter
  const three = ['That was A.', 'Play B.', 'It is on the left.'];
  const fit = (room, lines, lead) => sentencesFit(three, widthOf, room, lines, lead);
  assert.equal(fit(380, 1), 3, 'all on one line: 38 characters');
  assert.equal(fit(379, 1), 2);
  assert.equal(fit(190, 1), 2, 'the first two: 19 characters');
  assert.equal(fit(189, 1), 1);
  assert.equal(fit(40, 1), 1, 'the first is shown whatever is left of it');
  assert.equal(fit(200, 2), 3, 'the third begins where the second ends, and goes on in the next line');
  assert.equal(fit(190, 2), 3, 'or it begins there');
  assert.equal(fit(170, 2), 2, 'it would need a third line');
  assert.equal(fit(170, 3), 3);
  assert.equal(fit(210, 2, 30), 3, 'a mark leads the first line');
  assert.equal(fit(200, 2, 30), 2, 'and takes its room there');
  assert.equal(sentencesFit([], widthOf, 200, 2), 0);
});

// ============================================================================ where play is

test('barCells: the bars of the section fill with the steps that lie behind', () => {
  // Part A 1 is the beat before the first bar and eight bars, Part A 2 the eight bars after them.
  const [opening, second] = display.sections;
  assert.deepEqual([opening.name, opening.barFrom, opening.barTo], ['Part A 1', 0, 8]);
  assert.deepEqual([second.name, second.barFrom, second.barTo], ['Part A 2', 9, 16]);
  const results = both.steps.map(() => ({ status: 'pending' }));
  const at = (step, more = {}) => ({
    step, section: both.steps[Math.min(step, both.steps.length - 1)].section, results, range: { from: 0, to: 105 }, ...more,
  });

  // Nothing played: the pickup bar is the place, every bar is empty, and a tap goes to a bar's first step.
  const start = barCells(display, at(0), 'follow');
  assert.equal(start.section, 0);
  assert.equal(start.number, 0);
  assert.equal(start.current, 0);
  assert.deepEqual(start.bars.map((bar) => bar.number), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(start.bars.map((bar) => bar.fill), new Array(9).fill(0));
  assert.deepEqual(start.bars.map((bar) => bar.step), display.bars.slice(0, 9).map((bar) => bar.firstStep));
  assert.ok(start.bars.every((bar) => bar.inRange));

  // Half-way through bar 2: what lies behind is full, bar 2 has the share of its steps that have a result.
  const bar2 = display.bars[2];
  const middle = bar2.firstStep + 3;
  for (let i = 0; i < middle; i++) results[i] = { status: i === 4 ? 'skipped' : 'hit' };
  const mid = barCells(display, at(middle), 'follow');
  assert.equal(mid.number, 2);
  assert.equal(mid.current, 2);
  assert.deepEqual(mid.bars.slice(0, 2).map((bar) => bar.fill), [1, 1], 'a step moved on from lies behind as well');
  assert.equal(mid.bars[2].fill, 3 / (bar2.lastStep - bar2.firstStep + 1));
  assert.deepEqual(mid.bars.slice(3).map((bar) => bar.fill), new Array(6).fill(0));

  // A looped spot: bars 6 and 7. The others are not part of the stretch.
  const spot = { from: display.bars[6].firstStep, to: display.bars[7].lastStep };
  const loop = barCells(display, at(display.bars[7].firstStep, { range: spot }), 'follow');
  assert.deepEqual(loop.bars.map((bar) => bar.inRange), [false, false, false, false, false, false, true, true, false]);
  assert.equal(loop.current, 7);

  // The stretch finished: no bar is the place; the number is that of the last bar. (Bars 67 to 74 are the last section.)
  const whole = barCells(
    display, { step: both.steps.length, section: 9, results, range: { from: 0, to: both.steps.length - 1 } }, 'follow',
  );
  assert.equal(whole.current, -1);
  assert.equal(whole.number, 74);
  assert.equal(whole.bars.length, 8);
  const played = both.steps.map((_, index) => ({ status: index <= opening.lastStep ? 'hit' : 'pending' }));
  const openingOnly = barCells(
    display, { step: both.steps.length, section: 0, results: played, range: { from: 0, to: opening.lastStep } }, 'follow',
  );
  assert.equal(openingOnly.current, -1);
  assert.equal(openingOnly.number, 8, 'the last bar of the stretch, wherever that is in the song');
  assert.deepEqual(openingOnly.bars.map((bar) => bar.fill), new Array(9).fill(1));

  // Listen mode judges nothing: the bars fill with the steps before the one sounding, inside the stretch.
  const none = both.steps.map(() => ({ status: 'pending' }));
  const inSecond = { from: second.firstStep, to: second.lastStep };
  const third = display.bars[11].firstStep; // of the third bar of the eight
  const hearing = barCells(display, { step: third, section: 1, results: none, range: inSecond }, 'listen');
  assert.deepEqual(hearing.bars.map((bar) => bar.fill), [1, 1, 0, 0, 0, 0, 0, 0]);
  assert.equal(hearing.current, 2);
  assert.deepEqual(
    barCells(display, { step: third, section: 1, results: none, range: inSecond }, 'follow').bars.map((bar) => bar.fill),
    new Array(8).fill(0), 'while a mode that judges shows only what was judged',
  );

  // A stretch that lies in another section leaves this one outside it; one that runs through holds it all.
  const other = barCells(display, { step: 0, section: 0, results: none, range: inSecond }, 'follow');
  assert.ok(other.bars.every((bar) => !bar.inRange));
  const through = barCells(
    display, { step: second.firstStep, section: 1, results: none, range: { from: 0, to: both.steps.length - 1 } }, 'follow',
  );
  assert.ok(through.bars.every((bar) => bar.inRange));

  // A section index from nowhere is kept inside the song.
  assert.equal(barCells(display, at(0, { section: 99 }), 'follow').section, 9);
  assert.equal(barCells(display, at(0, { section: -3 }), 'follow').section, 0);
});

test('barCells: a bar in which the practised hand rests is full once play is past it', () => {
  // In the song both hands strike in every bar. The left hand of this piece rests in the third of its six bars, which is the
  // second one of its other part.
  const [R, L] = ['C5:24 D5:24 E5:24 D5:24', 'C3:48 G3:48'];
  const left = chartOf({ R: `${R} `.repeat(6), L: `${L} ${L} r:96 ${L} ${L} ${L}`, key: [0, false], parts: [0, 1920] }, 'left');
  const shown = displayOf(left);
  const empty = 2;
  assert.deepEqual(shown.bars.map(({ firstStep, lastStep }) => lastStep - firstStep + 1), [2, 2, 0, 2, 2, 2]);
  const section = shown.sections.findIndex(({ barFrom, barTo }) => empty >= barFrom && empty <= barTo);
  const { barFrom, firstStep, lastStep } = shown.sections[section];
  const next = shown.bars[empty].firstStep; // the step after the rest
  const results = left.steps.map((_, index) => ({ status: index < next ? 'hit' : 'pending' }));
  const played = left.steps.map((_, index) => ({ status: index < next - 1 ? 'hit' : 'pending' }));
  const before = barCells(shown, { step: next - 1, section, results: played, range: { from: firstStep, to: lastStep } }, 'follow');
  const after = barCells(shown, { step: next, section, results, range: { from: firstStep, to: lastStep } }, 'follow');
  assert.equal(before.bars[empty - barFrom].fill, 0);
  assert.equal(after.bars[empty - barFrom].fill, 1);
  assert.equal(after.bars[empty - barFrom].step, next, 'a tap on the resting bar goes to the step after it');
  assert.ok(after.bars[empty - barFrom].inRange);
  for (const bar of after.bars) assert.ok(bar.fill >= 0 && bar.fill <= 1 && bar.step >= 0 && bar.step < left.steps.length);
});

test('mapStates: the sections behind, the one play is in, the ones to come', () => {
  assert.deepEqual(mapStates(display, { section: 0 }), ['current', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo']);
  assert.deepEqual(mapStates(display, { section: 3 }), ['done', 'done', 'done', 'current', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo']);
  assert.deepEqual(mapStates(display, { section: 9 }).filter((state) => state === 'done').length, 9);
  assert.equal(mapStates(display, { section: 42 })[9], 'current');
});

// ============================================================================ what is heard

test('meterLit and lampScale: the level as segments and as the size of the lamp', () => {
  assert.equal(meterLit(-120), 0);
  assert.equal(meterLit(-58), 0);
  assert.equal(meterLit(-57.9), 1);
  assert.equal(meterLit(-52), 1);
  assert.equal(meterLit(-51.9), 2);
  assert.equal(meterLit(-35), 4, 'a soft note at arm\'s length');
  assert.equal(meterLit(-15), 8, 'a firm one: just under the dotted segments');
  assert.equal(meterLit(-10), 8);
  assert.equal(meterLit(-9.9), 9, 'above -10 dBFS the dotted segments light');
  assert.equal(meterLit(-3), 10);
  assert.equal(meterLit(6), 10);
  assert.equal(meterLit(NaN), 0);
  assert.equal(meterLit(-Infinity), 0);
  assert.equal(meterLit(-30, 6), 3);
  assert.equal(meterLit(-8, 6), 5);
  assert.equal(meterLit(-7.9, 6), 6);
  assert.equal(meterLit(-20, 0), 0);
  for (let level = -130, before = 0; level <= 10; level += 0.5) {
    const lit = meterLit(level);
    assert.ok(lit >= before && lit <= 10, 'louder never lights fewer');
    before = lit;
    assert.ok(meterLit(level, 6) <= 6);
  }

  assert.equal(lampScale(-120), 0.5);
  assert.equal(lampScale(-58), 0.5);
  assert.equal(lampScale(-10), 1);
  assert.equal(lampScale(0), 1);
  assert.equal(lampScale(NaN), 0.5);
  const sizes = new Set();
  for (let level = -70, before = 0.5; level <= 0; level += 0.25) {
    const scale = lampScale(level);
    assert.ok(scale >= before && scale >= 0.5 && scale <= 1);
    before = scale;
    sizes.add(scale);
  }
  assert.equal(sizes.size, 11, 'eleven sizes: a level that wobbles changes nothing most of the time');
});

test('heardNames: the strongest keys by name, each name once, from the lowest up', () => {
  const names = display.names;
  assert.equal(names[70], 'Bb');
  const notes = (...keys) => keys.map((midi, index) => ({ midi, strength: 1 - index * 0.1 }));
  assert.deepEqual(heardNames(notes(70, 53, 49), names), ['Db', 'F', 'Bb']);
  assert.deepEqual(heardNames(notes(70, 53, 49, 56), names), ['Db', 'F', 'Bb'], 'the three strongest');
  assert.deepEqual(
    heardNames(notes(70, 53, 49, 46), names), ['Bb', 'Db', 'F'], 'an octave is one name, placed by the lowest key heard with it',
  );
  assert.deepEqual(heardNames(notes(70, 58, 66), names), ['Bb', 'Gb']);
  assert.deepEqual(heardNames(notes(70, 53, 49), names, 2), ['F', 'Bb']);
  assert.deepEqual(heardNames(notes(70, 53, 49), names, 0), []);
  assert.deepEqual(heardNames([], names), []);
  assert.deepEqual(heardNames(undefined, names), []);
  assert.deepEqual(heardNames([{ midi: 300, strength: 1 }, null, { midi: 60, strength: 0.5 }], names), ['C']);
  const solfege = buildDisplay(both, layoutFor(390, 844, chartFacts(both)), { names: 'solfege' }).names;
  assert.deepEqual(heardNames(notes(70, 53, 49), solfege), ['Reb', 'Fa', 'Sib']);
  assert.deepEqual(heardNames(notes(67, 60, 55, 48), solfege), ['Do', 'Sol'], 'an octave is one name in these as well');
});

// ============================================================================ setting a line out

// Widths as two label faces give them, in em for a character: the fallback this machine draws when no condensed
// face is installed (the widest the labels come: 'Middle theme' measures 0.536 em a character in Chromium here),
// and a real condensed face.
const FACES = { fallback: 0.54, condensed: 0.42 };
const textWidth = (text, size, face) => Math.ceil(text.length * size * FACES[face]) + 1;
function placeWidths(shown, label, face) {
  const pad = Math.round(label * 0.2);
  const digits = String(Math.max(...shown.bars.map((bar) => bar.number))).length;
  const letter = Math.max(...shown.sections.map((section) => section.letter.length));
  const mapLetter = Math.min(30, Math.max(MIN_TEXT, Math.round(label * 0.85)));
  return {
    letter: textWidth('W'.repeat(letter), label, face) + 2 * pad + 6,
    name: Math.max(...shown.sections.map((section) => textWidth(section.name, label, face))),
    bar: Math.max(textWidth(`Bar ${'8'.repeat(digits)}`, label, face), textWidth('Pickup', label, face)),
    number: textWidth('8'.repeat(digits), label, face) + 2 * pad,
    mapLetter: textWidth('W'.repeat(letter), mapLetter, face),
  };
}
const longest = (shown) => Math.max(...shown.sections.map((section) => section.barTo - section.barFrom + 1));

test('placePlan: nothing collides at any width, the name is there whole or not at all, the bars and the map keep their place', () => {
  const charts = {
    song: both,
    parts: inParts,
    one: buildChart({ ...song, sections: [] }),
    wordy: buildChart({
      ...song,
      sections: [
        { label: 'An introduction of some sixty characters, for the right hand', tick: 0 }, { label: 'B', tick: both.bars[40].tick },
      ],
    }),
    many: buildChart({ ...song, sections: both.bars.map((bar, index) => ({ label: `Phrase ${index + 1}`, tick: bar.tick })) }),
  };
  let checked = 0;
  for (const [what, chart] of Object.entries(charts)) {
    for (let width = 320; width <= 1920; width += 20) {
      for (const height of [320, 390, 640, 844, 1080]) {
        const layout = layoutFor(width, height, chartFacts(chart));
        const shown = buildDisplay(chart, layout);
        for (const face of ['fallback', 'condensed']) {
          const { w, rows, label } = layout.place;
          const { margin } = layout;
          const widths = placeWidths(shown, label, face);
          const sections = shown.sections.length;
          const plan = placePlan({ width: w, margin, rows, label, sections, longest: longest(shown), widths });
          const where = `${what} ${width}x${height} ${face}`;
          const room = w - 2 * margin;
          assert.ok(plan.gap >= 7 && plan.apart >= 2 * plan.gap, `${where}: the map and the bars stand well apart`);
          assert.ok(plan.cells === 0 || plan.cells >= 40, where);
          assert.ok(['word', 'number'].includes(plan.bar) && plan.barWidth === (plan.bar === 'word' ? widths.bar : widths.number), where);
          if (plan.map) {
            assert.ok(sections > 1, `${where}: one section needs no map`);
            const narrow = sections * 7 - 2;
            if (plan.map.mode === 'letters') {
              assert.ok(plan.map.width >= sections * (widths.mapLetter + 10) + (sections - 1) * 2, `${where}: every letter has its width`);
            }
            if (plan.map.mode === 'cells') assert.ok(plan.map.width >= narrow, `${where}: every section has a bar of 5 px`);
            if (plan.map.mode === 'track') assert.ok(plan.map.width >= 40 && plan.map.width <= 160, where);
          }
          const map = plan.map ? plan.map.width : 0;
          if (rows === 2) {
            assert.ok(plan.name > 0 && plan.name <= widths.name, `${where}: the name has a place`);
            assert.ok(widths.letter + plan.gap + plan.name + (map ? plan.gap + map : 0) <= room + 0.5,
              `${where}: the upper row holds the section and the map`);
            assert.ok(
              plan.barWidth + (plan.cells ? plan.gap + plan.cells : 0) <= room + 0.5, `${where}: the lower row holds the bar and its cells`,
            );
            if (widths.name <= room - widths.letter - plan.gap) assert.equal(plan.name, widths.name, `${where}: a name that fits is whole`);
          } else {
            const between = map ? (plan.cells ? plan.apart : plan.gap) : 0;
            const used =
              widths.letter + plan.gap
              + (plan.name ? plan.name + plan.gap : 0)
              + map + between
              + (plan.cells ? plan.cells + plan.gap : 0)
              + plan.barWidth;
            assert.ok(used <= room + 0.5, `${where}: the row holds what the plan puts in it (${used} of ${room})`);
            // The name gives way to a cell for every bar and to the map, and to nothing else.
            const least = (sections > 1 ? sections * 7 - 2 + plan.apart : 0) + Math.max(40, Math.min(longest(shown), 20) * 7) + plan.gap;
            const fits = widths.letter + plan.gap + widths.name + plan.gap + widths.number + least <= room;
            assert.equal(plan.name, fits ? widths.name : 0, `${where}: the name is there whole where it fits beside the bars and the map`);
            if (plan.name) assert.ok(plan.cells && (plan.map || sections === 1), `${where}: beside a name there are bars and a map`);
          }
          checked += 1;
        }
      }
    }
  }
  assert.ok(checked > 4000);
});

test('placePlan: a song of ten sections at the sizes the parts are checked at', (t) => {
  const shown = displayOf(inParts);
  assert.deepEqual([shown.sections.length, longest(shown)], [10, 18]);
  const seen = [];
  const named = new Set(SIZES.map(([width, height]) => `${width}x${height}`));
  for (const [width, height] of [...SIZES, ...MORE_SIZES, [390, 620]]) {
    const layout = layoutFor(width, height, chartFacts(inParts));
    for (const face of ['fallback', 'condensed']) {
      const widths = placeWidths(shown, layout.place.label, face);
      const { w, rows, label } = layout.place;
      const plan = placePlan({ width: w, margin: layout.margin, rows, label, sections: 10, longest: 18, widths });
      seen.push(
        `${width}x${height} ${face}: name ${plan.name}/${widths.name}, bar ${plan.bar}, map `
          + `${plan.map ? `${plan.map.mode} ${plan.map.width}` : 'none'}, cells ${plan.cells}`,
      );
      assert.ok(plan.map && plan.map.mode !== 'track', `${width}x${height} ${face}: every section is a button of the map`);
      if (width > 320) {
        assert.equal(
          cellsPlan(plan.cells, 18).mode, 'cells', `${width}x${height} ${face}: even the eighteen bars of the last section are cells`,
        );
      }
      if (!named.has(`${width}x${height}`)) continue;
      assert.equal(plan.name, widths.name, `${width}x${height} ${face}: the longest name of the song is whole`);
      // (On a small phone held sideways its number stands alone, in a block of its own.)
      if (![640, 667].includes(width)) assert.equal(plan.bar, 'word', `${width}x${height} ${face}: the bar is said in words`);
      if (width >= 1024) assert.equal(plan.map.mode, 'letters', `${width}x${height} ${face}: the map carries its letters`);
    }
  }
  for (const line of seen) t.diagnostic(line);
});

test('cellsPlan: a cell for every bar down to 5 px, one track below that', () => {
  assert.equal(cellsPlan(0, 8), null);
  assert.equal(cellsPlan(39, 8), null);
  assert.equal(cellsPlan(200, 0), null);
  assert.deepEqual(cellsPlan(260, 8), { mode: 'cells', gap: 3, border: 2 });
  assert.deepEqual(cellsPlan(260, 18), { mode: 'cells', gap: 3, border: 2 });
  assert.deepEqual(cellsPlan(160, 18), { mode: 'cells', gap: 2, border: 1.5 });
  assert.deepEqual(cellsPlan(124, 18), { mode: 'cells', gap: 2, border: 1.5 }, 'at a pitch of 7 px a cell is 5 px wide');
  assert.deepEqual(cellsPlan(123, 18), { mode: 'track', gap: 0, border: 2 });
  assert.deepEqual(cellsPlan(300, 93), { mode: 'track', gap: 0, border: 2 });
  for (let width = 40; width <= 1400; width += 7) {
    for (const count of [1, 2, 8, 10, 13, 18, 40, 93]) {
      const plan = cellsPlan(width, count);
      if (plan.mode !== 'cells') continue;
      const cell = (width + plan.gap) / count - plan.gap;
      assert.ok(cell >= 4.99 && cell - 2 * plan.border >= 1.9, `${count} bars in ${width} px: a cell of ${cell} px has an inside`);
    }
  }
});

test('signMetrics: the rows of the sign fit its height at every size, and no name is under 25 px', () => {
  for (let width = 320; width <= 1920; width += 20) {
    for (let height = 320; height <= 1200; height += 20) {
      const { sign } = layoutFor(width, height, chartFacts(both));
      const metrics = signMetrics(sign);
      const where = `${width}x${height} (sign ${sign.w}x${sign.h}, ${sign.lines} lines)`;
      assert.ok(metrics.top >= sign.label, `${where}: the word row is as high as its label`);
      assert.ok(metrics.message >= sign.text, where);
      if (sign.lines === 2) assert.ok(metrics.top + metrics.message * metrics.messageLines <= sign.h, `${where}: word row and message fit`);
      else assert.ok(metrics.top <= sign.h && metrics.message <= sign.h && metrics.messageLines === 1, `${where}: one line`);
      assert.ok(metrics.name >= MIN_TEXT, `${where}: names of ${metrics.name} px`);
      assert.ok(metrics.name * 0.7776 <= metrics.top, `${where}: a name fits the row`);
      assert.ok(metrics.lamp >= 20 && metrics.lamp <= metrics.top && metrics.meter <= metrics.top, where);
      assert.ok(metrics.apart >= 0.36 * metrics.name, `${where}: two names are half a capital apart`);
    }
  }
  assert.equal(signMetrics({ h: 112, lines: 2, label: 33, text: 25 }).messageLines, 2, 'a tall sign gives the message two lines');
  assert.equal(signMetrics({ h: 70, lines: 2, label: 31, text: 25 }).messageLines, 1);
});

test('wordRowPlan: what the row shows never exceeds it, in the order of what matters', () => {
  const meter = [68, 40];
  // A phone: the word, the lamp, a meter; names after 'Hears' as far as they fit.
  assert.deepEqual(wordRowPlan({ room: 336, word: 142, lamp: 31, last: 24, meter }),
    { lamp: true, pips: false, last: true, chips: 'none', names: 0, meter: 10 });
  assert.deepEqual(wordRowPlan({ room: 336, word: 93, lamp: 31, last: 24, names: [41, 41, 41], upTo: true, meter }), {
    lamp: true, pips: false, last: true, chips: 'names', names: 3, meter: 0,
  });
  assert.equal(wordRowPlan({ room: 230, word: 93, lamp: 31, last: 24, names: [41, 41, 41], upTo: true, meter }).names, 1);
  // A chord being built: every name and a mark for each missing key, or a mark for every key, never a part.
  // (336 px less the word 93, the lamp 31 + 9 and the last mark 24 + 9 leave 170.)
  const chord = { room: 336, word: 93, lamp: 31, last: 24, prefer: 'chips', meter };
  assert.deepEqual(wordRowPlan({ ...chord, room: 400, names: [50, 40, 50], marks: 3, compact: 6 }),
    { lamp: true, pips: false, last: true, chips: 'names', names: 3, meter: 0 },
    'three names and three marks are 207 px: they fit 234');
  assert.deepEqual(wordRowPlan({ ...chord, names: [50, 40, 50], marks: 3, compact: 6 }),
    { lamp: true, pips: false, last: true, chips: 'marks', names: 0, meter: 6 },
    'in 170 px they do not: six marks (109 px), and the short meter in what is left');
  assert.deepEqual(wordRowPlan({ ...chord, names: [50, 40, 50, 50, 40], marks: 1, compact: 6 }),
    { lamp: true, pips: false, last: true, chips: 'marks', names: 0, meter: 6 });
  assert.deepEqual(wordRowPlan({ ...chord, room: 200, names: [50, 40, 50, 50, 40], marks: 1, compact: 6 }),
    { lamp: true, pips: false, last: true, chips: 'none', names: 0, meter: 0 });
  assert.deepEqual(wordRowPlan({ ...chord, names: [50], marks: 3, compact: 4 }),
    { lamp: true, pips: false, last: true, chips: 'names', names: 1, meter: 6 },
    'what the chips leave goes to the meter');
  // After an unsure strike the names come before the level as well, and there is no compact form.
  // (336 px less the word 192, the lamp 31 + 9 and the pips 42 + 9 leave 53; the names and the mark are 114 px.)
  const unsure = { room: 336, word: 192, lamp: 31, pips: 42, names: [50, 40], marks: 1, meter };
  const row = (how) => wordRowPlan({ ...unsure, ...how });
  assert.deepEqual(row({ prefer: 'chips' }), { lamp: true, pips: true, last: false, chips: 'none', names: 0, meter: 6 });
  assert.deepEqual(row({ prefer: 'chips', room: 320 }), { lamp: true, pips: true, last: false, chips: 'none', names: 0, meter: 0 });
  assert.deepEqual(row({ prefer: 'chips', room: 420 }), { lamp: true, pips: true, last: false, chips: 'names', names: 2, meter: 0 },
    'where there is room for one of the two, the level gives way');
  // Where the level comes first (after a wrong key) it is there in its short form, and the names have what it leaves.
  assert.deepEqual(row({ prefer: 'meter', room: 420 }), { lamp: true, pips: true, last: false, chips: 'none', names: 0, meter: 10 });
  assert.deepEqual(row({ prefer: 'meter', room: 480 }), { lamp: true, pips: true, last: false, chips: 'names', names: 2, meter: 6 },
    'the short meter stays when the names take the rest');
  for (const prefer of ['chips', 'meter']) {
    assert.deepEqual(row({ prefer, room: 560 }), { lamp: true, pips: true, last: false, chips: 'names', names: 2, meter: 10 });
  }
  // On one line the message shares the row. The try pips come before it, its first sentence before the lamp of a
  // word in a block, the whole of its share before anything else.
  assert.deepEqual(wordRowPlan({ room: 677, word: 192, message: 360, lamp: 31, pips: 42, meter, prefer: 'meter' }), {
    lamp: true, pips: true, last: false, chips: 'none', names: 0, meter: 0,
  });
  const line = { room: 504, word: 190, message: 277, lamp: 31, meter, prefer: 'meter', names: [41], last: 24 };
  assert.deepEqual(wordRowPlan({ ...line, first: 150 }),
    { lamp: true, pips: false, last: false, chips: 'none', names: 0, meter: 0 },
    'a short first sentence leaves the lamp its place; the rest of the share keeps out the meter and the chips');
  assert.equal(wordRowPlan({ ...line, first: 300 }).lamp, false, 'a long one does not');
  assert.equal(wordRowPlan({ ...line }).lamp, false, 'nor does a message of which nothing more is known');
  assert.equal(wordRowPlan({ ...line, first: 300, lampFirst: true }).lamp, true, 'beside a plain word the lamp comes first');
  assert.deepEqual(wordRowPlan({ ...line, word: 185, pips: 42, first: 277 }),
    { lamp: false, pips: true, last: false, chips: 'none', names: 0, meter: 0 },
    'the tries are counted even where the sentence then has less than its share');
  assert.deepEqual(wordRowPlan({ ...line, room: 900, first: 150 }),
    { lamp: true, pips: false, last: true, chips: 'names', names: 1, meter: 10 });
  // No lamp, no meter.
  assert.equal(wordRowPlan({ room: 500, word: 120, lamp: 0, meter }).meter, 0);
  assert.equal(wordRowPlan({ room: 130, word: 120, lamp: 31, meter }).lamp, false);

  // Whatever is asked: what is shown fits the row, and the message keeps what it was promised.
  let seed = 7;
  const random = (most) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % (most + 1);
  };
  for (let run = 0; run < 6000; run++) {
    const need = {
      room: 120 + random(900), word: 60 + random(220), message: random(3) === 0 ? 200 + random(160) : 0,
      lamp: random(4) === 0 ? 0 : 20 + random(11),
      lampFirst: random(2) === 0, pips: random(2) ? 12 + random(100) : 0, last: random(2) ? 24 : 0,
      names: Array.from({ length: random(6) }, () => 30 + random(30)), marks: random(5), compact: random(2) ? 6 : 0, upTo: random(4) === 0,
      prefer: random(2) ? 'chips' : 'meter', meter,
    };
    if (need.message && random(2)) need.first = 60 + random(300);
    if (need.upTo) Object.assign(need, { marks: 0, compact: 0 });
    const plan = wordRowPlan(need);
    const about = `run ${run}: ${JSON.stringify({ need, plan })}`;
    const width = (thing) => (plan[thing] ? need[thing] + 9 : 0);
    let chipsWidth = 0;
    if (plan.chips === 'names') {
      const shown = [...need.names.slice(0, plan.names), ...(need.upTo ? [] : new Array(need.marks).fill(14))];
      chipsWidth = shown.reduce((sum, one) => sum + one + 5, need.upTo ? 0 : 4);
      if (!need.upTo) assert.equal(plan.names, need.names.length, `the names of a chord are all there or none is: ${about}`);
    } else if (plan.chips === 'marks') {
      chipsWidth = 9 + need.compact * 14 + (need.compact - 1) * 5;
      assert.ok(!need.upTo && need.compact > 0, about);
    }
    const meterWidth = plan.meter ? 9 + (plan.meter === 10 ? 68 : 40) : 0;
    const message = need.message ? need.message + 9 : 0;
    const opening = need.message ? Math.min(need.first ?? need.message, need.message) + 9 : 0;
    const things = width('lamp') + width('pips') + width('last') + chipsWidth + meterWidth;
    // All that stands beside the word fits the row with it.
    assert.ok(things === 0 || need.word + things <= need.room, `the row holds what is shown: ${about}`);
    // A lamp that does not come first leaves the first sentence its width; anything after the lamp, the whole share.
    if (plan.lamp && !need.lampFirst) {
      assert.ok(need.word + width('pips') + opening + width('lamp') <= need.room, `the first sentence keeps its width: ${about}`);
    }
    if (width('last') + chipsWidth + meterWidth > 0) {
      assert.ok(need.word + things + message <= need.room, `the message keeps its share: ${about}`);
    }
    assert.ok(plan.lamp || plan.meter === 0, `no meter without its lamp: ${about}`);
    for (const thing of ['lamp', 'pips', 'last']) {
      assert.ok(need[thing] > 0 || plan[thing] === false, `${thing} is not shown unasked: ${about}`);
    }
    // What comes first is there whenever it fits beside the word.
    if (need.pips > 0 && need.word + need.pips + 9 + (need.lampFirst && need.lamp ? need.lamp + 9 : 0) <= need.room) {
      assert.equal(plan.pips, true, `the pips come before the message: ${about}`);
    }
    if (need.lampFirst && need.lamp > 0 && need.word + need.lamp + 9 <= need.room) {
      assert.equal(plan.lamp, true, `the lamp of a plain word comes first: ${about}`);
    }
  }
});

test('replayRowPlan: the clock is made short first, then the mark goes, then the clock; and never is anything beyond the row', () => {
  // As at 25 px: the word with its day in a box, 263 px, of which 30 are its mark, and a clock of 159 px or of 53.
  const need = { word: 263, mark: 30, long: 159, short: 53 };
  const plan = (room, more) => replayRowPlan({ room, ...need, ...more });
  assert.deepEqual(plan(431), { mark: true, clock: 'long' });
  assert.deepEqual(plan(430), { mark: true, clock: 'short' });
  assert.deepEqual(plan(325), { mark: true, clock: 'short' });
  assert.deepEqual(plan(324), { mark: false, clock: 'short' });
  assert.deepEqual(plan(295), { mark: false, clock: 'short' });
  assert.deepEqual(plan(294), { mark: true, clock: '' });
  assert.deepEqual(plan(263), { mark: true, clock: '' });
  assert.deepEqual(plan(262), { mark: false, clock: '' }, 'the word is not cut for its mark');
  // With a message in the row the long clock leaves its share alone, the rest its first sentence.
  assert.deepEqual(plan(640, { message: 200, first: 120 }), { mark: true, clock: 'long' });
  assert.deepEqual(plan(639, { message: 200, first: 120 }), { mark: true, clock: 'short' });
  assert.deepEqual(plan(454, { message: 200, first: 120 }), { mark: true, clock: 'short' });
  assert.deepEqual(plan(453, { message: 200, first: 120 }), { mark: false, clock: 'short' });
  for (let room = 200; room < 800; room += 1) {
    for (const [message, first] of [[0, 0], [180, 180], [320, 90]]) {
      const { mark, clock } = plan(room, { message, first });
      const width = need.word - (mark ? 0 : need.mark) + (clock ? need[clock] + 9 : 0) + (first ? first + 9 : 0);
      assert.ok(width <= room || (!mark && !clock), `${width} px of ${room}`);
    }
  }
});

test('countPlan: the numeral of a count-in is nearly as tall as the name on a flag, and every beat has a square one can count', () => {
  for (let width = 320; width <= 1920; width += 20) {
    for (let height = 320; height <= 1200; height += 20) {
      const { count, flag, sign } = layoutFor(width, height, chartFacts(both));
      const plan = countPlan(count, sign.label);
      const where = `${width}x${height}`;
      const capitals = 0.72 * plan.numeral;
      // In a tall and narrow window, where the flags grow on and the sign does not, 58 px are enough.
      assert.ok(
        capitals <= count.h - 8 && capitals >= Math.min(58, 0.66 * 0.72 * flag.single),
        `${where}: ${capitals} px in ${count.h}, a flag's name has ${0.72 * flag.single}`,
      );
      assert.ok(plan.beat >= 16 && plan.beat <= 32, where);
      if (plan.lines === 2) {
        assert.ok(0.72 * sign.label + plan.gap + plan.beat <= count.h - 8, `${where}: the words stand over the squares`);
      }
      // Seven beats lead to a pickup on the fourth: they fit beside the numeral, where it is narrow a little narrower.
      const seven = (count.w - 28 - 14 - 0.5 * plan.numeral - 6 * 5) / 7;
      assert.ok(plan.lines === 1 || seven >= Math.min(20, plan.beat), `${where}: seven squares have ${seven.toFixed(1)} px each`);
    }
  }
  assert.deepEqual(countPlan({ h: 83 }, 31), { numeral: 93, lines: 2, beat: 32, gap: 8 });
  assert.deepEqual(countPlan({ h: 46 }, 28), { numeral: 50, lines: 1, beat: 21, gap: 5 });
});

test('fitButtonLabel, buttonPlan and buttonPlans: a label is made smaller, then narrower, then left out; never under 25 px', () => {
  assert.deepEqual(fitButtonLabel(100, 120, 31), { size: 31, squeeze: 1 });
  assert.deepEqual(fitButtonLabel(154, 140, 31), { size: 28, squeeze: 1 });
  assert.deepEqual(fitButtonLabel(154, 124, 31), { size: 25, squeeze: 0.99 });
  assert.deepEqual(fitButtonLabel(154, 106, 31), { size: 25, squeeze: 0.85 });
  assert.equal(fitButtonLabel(154, 105, 31), null);
  assert.equal(fitButtonLabel(0, 100, 31), null);
  assert.equal(fitButtonLabel(100, 0, 31), null);
  for (let width = 20; width <= 400; width += 3) {
    for (let room = 20; room <= 400; room += 7) {
      const fit = fitButtonLabel(width, room, 31);
      if (!fit) continue;
      assert.ok(fit.size >= MIN_TEXT && fit.size <= 31 && fit.squeeze >= 0.85 && fit.squeeze <= 1);
      assert.ok((width * fit.size * fit.squeeze) / 31 <= room + 0.01, `${width} px in ${room}`);
    }
  }

  // Along a row, on one line.
  const row = (w, full) => buttonPlan({ w, h: 64, stacked: false, size: 31, breaks: [[full]] });
  assert.deepEqual(row(340, 154), { icon: 28, label: { size: 31, squeeze: 1 }, broken: 0 });
  assert.deepEqual(
    row(180, 154), { icon: 22, label: { size: 25, squeeze: 1 }, broken: 0 }, 'a narrow phone: a smaller mark and a smaller label',
  );
  assert.deepEqual(
    row(170, 154), { icon: 22, label: { size: 25, squeeze: 0.93 }, broken: 0 }, 'narrower: the label drawn a little narrower',
  );
  assert.deepEqual(row(159, 154), { icon: 0, label: { size: 27, squeeze: 1 }, broken: 0 }, 'narrower still: the label alone');
  assert.deepEqual(row(142, 154), { icon: 0, label: { size: 25, squeeze: 0.95 }, broken: 0 });
  assert.deepEqual(row(100, 154), { icon: 28, label: null, broken: 0 }, 'where no label fits the mark stands for it');
  // A label that may be broken: a second line where that makes its letters more than a tenth larger, and with the mark only
  // where they lose no more than that by it.
  const parted = (w, h = 64) => buttonPlan({ w, h, stacked: false, size: 31, breaks: [[154], [120, 26], [10, 104, 26]] });
  assert.deepEqual(parted(340), row(340, 154), 'one line, for as long as it is as good');
  assert.deepEqual(parted(170), row(170, 154));
  assert.deepEqual(parted(140), row(140, 154));
  assert.deepEqual(parted(130), { icon: 0, label: { size: 25, squeeze: 1 }, broken: 1 });
  assert.deepEqual(parted(110), { icon: 0, label: { size: 25, squeeze: 0.88 }, broken: 1 }, 'narrower: the lines drawn narrower');
  assert.deepEqual(parted(105), { icon: 28, label: null, broken: 0 }, 'and in the end the mark stands for them');
  assert.deepEqual(parted(140, 74), { icon: 0, label: { size: 29, squeeze: 1 }, broken: 1 }, 'a higher button: larger letters');
  assert.deepEqual(parted(180, 74), { icon: 22, label: { size: 30, squeeze: 1 }, broken: 1 }, 'and a wider one: with the mark');
  assert.deepEqual(parted(120, 54), { icon: 28, label: null, broken: 0 }, 'too low for two lines, too narrow for one');
  // In a column: 'I played it' on one line, as 'I played' and 'it', or a word to a line.
  const played = (more = 0) => [[128 + more], [100 + more, 22], [6, 82 + more, 22]];
  const column = (w, h, breaks) => buttonPlan({ w, h, stacked: true, size: 28, breaks });
  assert.deepEqual(column(150, 200, played()), { icon: 28, label: { size: 28, squeeze: 1 }, broken: 0 });
  assert.deepEqual(
    column(127, 200, played()), { icon: 28, label: { size: 28, squeeze: 1 }, broken: 1 }, 'broken before it is made smaller',
  );
  assert.deepEqual(
    column(110, 200, played()), { icon: 28, label: { size: 25, squeeze: 1 }, broken: 1 }, 'and made smaller before it is broken again',
  );
  assert.deepEqual(column(96, 170, played(15)), { icon: 28, label: { size: 25, squeeze: 0.87 }, broken: 2 });
  assert.deepEqual(
    column(96, 100, played(15)), { icon: 0, label: { size: 25, squeeze: 0.87 }, broken: 2 }, 'a low button: the words without the mark',
  );
  assert.deepEqual(column(96, 90, played(15)), { icon: 28, label: null, broken: 0 });
  assert.deepEqual(column(96, 170, [[123]]), { icon: 28, label: null, broken: 0 }, 'a word too wide for the column');
  // On a phone held sideways 'I played it' never takes three lines, in the widest lettering there is (widths in em).
  for (const [w, h] of [[568, 320], [640, 310], [640, 360], [667, 325], [667, 375], [740, 360], [812, 325], [844, 390]]) {
    const { controlsAt, controls: { main, label } } = layoutFor(w, h, chartFacts(both));
    assert.equal(controlsAt, 'side');
    const breaks = [[4.88 * label], [3.83 * label, 0.82 * label], [3.31 * label]];
    const plan = buttonPlan({ ...main, stacked: true, size: label, breaks });
    assert.ok(plan.broken < 2 && plan.icon && plan.label.size >= MIN_TEXT, `${w}x${h}: ${JSON.stringify(plan)} in ${main.w}x${main.h}`);
  }

  // Beside Pause as well its words are there, in the same lettering: from 360 px of width up, never under 25 px and never
  // drawn narrower than the rules allow, inside the frame that the focus ring needs.
  for (let width = 360; width <= 1920; width += 1) {
    for (const height of [340, 390, 560, 640, 844, 1024]) {
      const { controls: { main, pause, back, menu, label, direction } } = layoutFor(width, height, { ...chartFacts(both), pause: true });
      const stacked = direction === 'column';
      const breaks = [[4.88 * label], [3.83 * label, 0.82 * label], [0.34 * label, 3.31 * label, 0.82 * label]];
      const plan = buttonPlan({ ...main, stacked, size: label, breaks });
      const where = `${width}x${height}: ${JSON.stringify(plan)} in ${main.w}x${main.h}`;
      assert.ok(plan.label && plan.label.size >= MIN_TEXT && plan.label.size <= label && plan.label.squeeze >= 0.85, where);
      assert.ok(plan.broken < 2, where);
      const widest = (Math.max(...breaks[plan.broken]) * plan.label.size * plan.label.squeeze) / label;
      const lines = breaks[plan.broken].length;
      const beside = plan.icon && !stacked ? plan.icon + 8 : 0;
      const above = plan.icon && stacked ? plan.icon + 8 : 0;
      assert.ok(widest + beside <= main.w - 20, where);
      assert.ok((0.72 + 1.04 * (lines - 1)) * plan.label.size + above <= main.h - 20 + 0.01, where);
      const area = (rect) => rect.w * rect.h;
      assert.ok(area(main) >= 1.4 * Math.max(...[pause, back, menu].map(area)), `${where}: by far the largest of the four`);
    }
  }

  // One button, all its words: one size for them, and the small mark for all once one needs it.
  const plans = buttonPlans({ w: 180, h: 64, stacked: false, size: 31 }, [[[154]], [[80]], [[136]]]);
  assert.deepEqual(plans.map((plan) => plan.label.size), [25, 25, 25]);
  assert.deepEqual(plans.map((plan) => plan.icon), [22, 22, 22]);
  const roomy = buttonPlans({ w: 340, h: 84, stacked: false, size: 33 }, [[[160]], [[80]]]);
  assert.deepEqual(roomy.map((plan) => [plan.icon, plan.label.size]), [[28, 33], [28, 33]]);
  const mixed = buttonPlans({ w: 96, h: 170, stacked: true, size: 28 }, [played(15), [[123]]]);
  assert.deepEqual(mixed.map((plan) => plan.label && plan.label.size), [25, null]);
});

test('answerSeats: the two answers to an offer are alike, well apart, and the no lies where "I played it" was', () => {
  for (const [w, h] of [...SIZES, ...MORE_SIZES, [568, 320]]) {
    const { controls } = layoutFor(w, h, { ...chartFacts(both), pause: true });
    const { back, main, whole, direction } = controls;
    const [yes, no] = answerSeats(controls);
    const where = `${w}x${h}: ${JSON.stringify([yes, no])}`;
    assert.deepEqual([yes.w, yes.h], [no.w, no.h], where);
    assert.ok(yes.w >= 64 && yes.h >= 64, where);
    assert.ok(Math.max(no.x - (yes.x + yes.w), no.y - (yes.y + yes.h)) >= 14, where);
    // In a column Back stays where it is, and they have the room of Pause and the big button; in a row they need its place too.
    const from = direction === 'column' ? whole : back;
    assert.deepEqual([yes.x, yes.y, no.x + no.w, no.y + no.h], [from.x, from.y, whole.x + whole.w, whole.y + whole.h], where);
    const [x, y] = [main.x + main.w / 2, main.y + main.h / 2];
    assert.ok(x >= no.x && x <= no.x + no.w && y >= no.y && y <= no.y + no.h, `${where}: the middle of the big button, ${x},${y}`);
  }
});

test('replaySeats: five buttons in the block of the controls, or four where five have no room, and Menu is the one that goes', () => {
  // Along the row where each begins and how wide it is, down the column how high it stands and how high it is.
  const table = {
    '320x568': [[8, 64], [80, 82], [170, 64], [242, 70], null],
    '360x640': [[8, 64], [78, 64], [148, 64], [218, 64], [288, 64]],
    '390x844': [[8, 64], [81, 76], [166, 64], [239, 70], [318, 64]],
    '568x320': [[8, 64], [86, 70], [170, 64], [248, 64], null],
    '740x360': [[8, 64], [78, 64], [148, 64], [218, 64], [288, 64]],
    '844x390': [[8, 64], [85, 66], [164, 64], [241, 64], [318, 64]],
    '768x1024': [[16, 80], [112, 352], [480, 80], [576, 80], [672, 80]],
    '1024x768': [[526, 64], [606, 156], [778, 64], [858, 70], [944, 64]],
    '1280x720': [[541, 84], [641, 323], [980, 84], [1080, 84], [1180, 84]],
  };
  const facts = { ...chartFacts(both), pause: true };
  const seatsAt = (width, height) => {
    const { controls } = layoutFor(width, height, facts);
    const seats = replaySeats(controls);
    return { controls, all: ['back', 'main', 'forward', 'done', 'menu'].map((name) => seats[name]) };
  };
  for (const [size, places] of Object.entries(table)) {
    const { controls, all } = seatsAt(...size.split('x').map(Number));
    const row = controls.direction === 'row';
    assert.deepEqual(all.map((seat) => seat && (row ? [seat.x, seat.w] : [seat.y, seat.h])), places, size);
  }

  let without = 0;
  let count = 0;
  for (let width = 320; width <= 1440; width += 5) {
    for (const height of [320, 340, 358, 360, 375, 430, 568, 640, 720, 768, 844, 1024]) {
      const { controls, all } = seatsAt(width, height);
      const { x, y, w, h, direction, back, menu } = controls;
      const row = direction === 'row';
      const where = `${width}x${height}: ${JSON.stringify(all)}`;
      const there = all.filter(Boolean);
      for (const seat of there) {
        assert.ok(seat.x >= x && seat.y >= y && seat.x + seat.w <= x + w && seat.y + seat.h <= y + h, `inside: ${where}`);
        assert.ok(seat.w >= 64 && seat.h >= 64, `large enough: ${where}`);
        if (row) assert.deepEqual([seat.y, seat.h], [back.y, back.h], where);
        else assert.deepEqual([seat.x, seat.w], [back.x, back.w], where);
      }
      there.slice(1).forEach((seat, i) => {
        const before = there[i];
        assert.ok((row ? seat.x - before.x - before.w : seat.y - before.y - before.h) >= 6, `one after the other, apart: ${where}`);
      });
      // They have the room from the first button of practice to the last, all of it.
      const [first, last] = [there[0], there.at(-1)];
      const room = row ? menu.x + menu.w - back.x : h - 16;
      assert.equal(row ? last.x + last.w - first.x : last.y + last.h - first.y, room, where);
      assert.equal(all[4] === null, room < 5 * 64 + 4 * 6, where);
      assert.ok(all.slice(0, 4).every(Boolean), where);
      if (all[4] === null) without += 1;
      count += 1;
    }
  }
  assert.ok(without > 20 && without < count / 3, `${without} of ${count} windows without the menu`);
});

// ============================================================================ the files themselves

test('the module keeps to what a part may do, and its style sheet to its own blocks', () => {
  const source = readFileSync(path.join(pianoDir, 'view-sign.js'), 'utf8');
  const imports = [...source.matchAll(/^import .* from '(.+)';$/gm)].map((match) => match[1]);
  assert.deepEqual(imports.sort(), ['./view-glyphs.js', './view-layout.js', './words.js'], 'a part imports only the shared modules');
  for (const banned of [
    'matchMedia', 'innerWidth', 'innerHeight', '.focus(', 'document.addEventListener', 'window.addEventListener', 'win.addEventListener',
    'doc.addEventListener', 'setInterval', 'requestAnimationFrame', 'localStorage', 'fetch(',
  ]) {
    assert.ok(!source.includes(banned), `view-sign.js does not use ${banned}`);
  }
  assert.ok(source.includes('export function createSign(roots, { onAction })'), 'the export and its signature are the contract\'s');

  const css = readFileSync(path.join(pianoDir, 'view-sign.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!css.includes('@media') && !css.includes('@container') && !css.includes('@import') && !css.includes('url('),
    'no media queries, nothing fetched');
  assert.ok(!css.includes('!important'));
  const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((match) => match[1].split(',').map((selector) => selector.trim()));
  assert.ok(selectors.length > 80);
  for (const selector of selectors) {
    assert.match(selector, /^\.part-sign(-place|-line|-controls|-count)?($|[ .:[])/, `"${selector}" is under .part-sign`);
  }
  for (const [, value] of css.matchAll(/font-size:\s*([0-9.]+)px/g)) assert.ok(Number(value) >= MIN_TEXT, `a font size of ${value}px`);
});

test('the fixtures of the sign and of a replay are sound Models, and every one has its expectation here', () => {
  const own = { sign: signFixtures(tools), replay: replayFixtures(tools) };
  assert.deepEqual(Object.keys(own.sign), [...SIGN_FIXTURE_NAMES]);
  assert.deepEqual(Object.keys(own.replay), [...REPLAY_FIXTURE_NAMES]);
  assert.deepEqual(checkModel(own.replay.menu.model), [], 'the one with the menu over it');
  const base = baseFixtures(tools);
  for (const name of ALL_NAMES) {
    const [owner, its] = name.split(':');
    const fixture = its ? own[owner][its] : base[name];
    assert.ok(fixture && fixture.model, `${name} exists`);
    assert.deepEqual(checkModel(fixture.model), [], `${name} is a sound Model`);
    assert.equal(fixture.model.screen, 'practice', name);
    assert.ok(Object.hasOwn(EXPECTED, name), `${name} has its expectation`);
    const { settings, practice, chart } = fixture.model;
    if (settings.mode === 'listen' && !settings.loop) {
      assert.deepEqual(practice.range, { from: 0, to: chart.steps.length - 1 }, `${name}: listen mode plays on through the song`);
    }
    // The expectation is what the pure functions say as well: the browser test then checks the document against it.
    const shown = buildDisplay(fixture.model.chart, layoutFor(390, 844, chartFacts(fixture.model.chart)));
    assert.equal(signFacts(fixture.model, shown).word.word.replace(/\s/g, ' '), EXPECTED[name].word, `${name}: the state word`);
    assert.equal(mainButton(fixture.model).key, EXPECTED[name].does, `${name}: the big button`);
    assert.equal(mainButton(fixture.model).solid, EXPECTED[name].solid, `${name}: a block or an outline`);
  }
  assert.equal(Object.keys(EXPECTED).length, ALL_NAMES.length);
});

// ============================================================================ in a browser

let server;
let browser;

before(async () => {
  server = await startServer(pianoDir);
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.close();
});

/** Opens the fixture page at a size and theme. Returns the page and what went wrong while it ran. */
async function openFixture(width, height, theme, fixture = 'follow-chord') {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: 1, colorScheme: theme, reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const trouble = { errors: [], outside: [] };
  page.on('pageerror', (error) => trouble.errors.push(`${error.message}\n${error.stack || ''}`));
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith(server.url) && !url.startsWith('data:') && !url.startsWith('blob:')) trouble.outside.push(url);
  });
  await page.goto(`${server.url}/tests/views.html?fixture=${encodeURIComponent(fixture)}&theme=${theme}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 });
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.ready), '1', `the fixture page drew ${fixture} at ${width}x${height}`,
  );
  return { context, page, trouble };
}

/**
 * Runs in the page: shows every fixture in turn and looks at what the sign drew. Returns the problems found (one
 * sentence each) and a few numbers. It knows nothing of view-sign.js but where the answers to an offer go: what must be on show
 * is worked out here from the Model and the Display, and from the expectations it is handed. `score`: how the part is shown
 * above it.
 */
async function auditInPage({ names, expected, labels, lines, score }) {
  const problems = [];
  const numbers = {
    fixtures: 0, texts: 0, smallest: Infinity, weakestText: Infinity, weakestMark: Infinity, hiddenSentences: 0, clippedNames: [],
    noName: [], leftOut: [],
    minSection: Infinity, minSectionSong: Infinity, sectionTap: 'none', minCell: Infinity, minCellAt: '', maps: {}, cells: {}, noLamp: [],
    noTempo: [], levels: {},
  };
  const own = {
    sign: (await import('./fixtures/models-sign.js')).fixtures(window.fixture.tools),
    replay: (await import('./fixtures/models-replay.js')).fixtures(window.fixture.tools),
  };
  const base = (await import('./fixtures/models.js')).fixtures(window.fixture.tools);
  const { buildDisplay } = await import('../view-data.js');
  const { iconSvg } = await import('../view-glyphs.js');
  const { answerSeats, replaySeats } = await import('../view-sign.js');
  const theme = document.documentElement.dataset.theme || 'auto';
  const music = score === 'staff' ? await import('../score-load.js') : null;
  if (music) await music.loadScore();
  // The names after 'Hears' change at most four times a second: the page's clock jumps a second before each change of them.
  const realNow = performance.now.bind(performance);
  let skew = 0;
  performance.now = () => realNow() + skew;

  const q = (selector, root = document) => root.querySelector(selector);
  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const roots = {
    place: q('.part-sign-place'), sign: q('.part-sign-line'), controls: q('.part-sign-controls'), count: q('.part-sign-count'),
  };
  const rectOf = (el) => el.getBoundingClientRect();
  const shown = (el) => {
    if (!el || el.closest('.vh') || el.closest('[hidden]')) return false;
    const rect = rectOf(el);
    return rect.width > 0.5 && rect.height > 0.5 && getComputedStyle(el).visibility !== 'hidden';
  };
  const within = (inner, outer, slack = 0.75) =>
    inner.left >= outer.left - slack && inner.right <= outer.right + slack && inner.top >= outer.top - slack
    && inner.bottom <= outer.bottom + slack;
  const overlap = (a, b) =>
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  // What a label draws: its capitals, 0.72 of its size high, in the middle of the line it was laid out on. (Its box
  // is a line high, and style.css moves it so that the capitals sit in that middle: on a row as low as the label
  // the box hangs over the edge of the block by a pixel or two, the letters do not.)
  const inkOf = (el, rect) => {
    if (!el.classList.contains('lbl') || !el.offsetHeight) return rect;
    const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    const middle = (rect.top + rect.bottom) / 2 - matrix.m42;
    const half = (parseFloat(getComputedStyle(el).fontSize) * matrix.m22 * 0.72) / 2;
    return { left: rect.left, right: rect.right, top: middle - half, bottom: middle + half };
  };
  const spoken = (value) =>
    value
      .replace(/\u266d/g, ' flat')
      .replace(/\u266f/g, ' sharp')
      .replace(/\u266e/g, ' natural')
      .replace(/\s+/g, ' ')
      .trim();

  // ---- colours
  const parse = (value) => {
    const match = /^rgba?\(([^)]+)\)$/.exec(String(value).trim());
    if (!match) return null;
    const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const hex = (value) => {
    const digits = String(value).trim().replace('#', '');
    return { r: parseInt(digits.slice(0, 2), 16), g: parseInt(digits.slice(2, 4), 16), b: parseInt(digits.slice(4, 6), 16), a: 1 };
  };
  const mix = (top, under, part) => top[part] * top.a + under[part] * (1 - top.a);
  const over = (top, under) => (top.a >= 1 ? top : { r: mix(top, under, 'r'), g: mix(top, under, 'g'), b: mix(top, under, 'b'), a: 1 });
  const luminance = ({ r, g, b }) => {
    const linear = (value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  };
  const ratio = (a, b) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  };
  // The colour an element lies on: the fills of its ancestors, from the page up.
  const behind = (el) => {
    const fills = [];
    for (let node = el.parentElement; node; node = node.parentElement) {
      const fill = parse(getComputedStyle(node).backgroundColor);
      if (fill && fill.a > 0) {
        fills.push(fill);
        if (fill.a >= 1) break;
      }
    }
    return fills.reverse().reduce((under, fill) => over(fill, under), { r: 255, g: 255, b: 255, a: 1 });
  };
  const fillOf = (el) => {
    const fill = parse(getComputedStyle(el).backgroundColor);
    return fill && fill.a > 0 ? over(fill, behind(el)) : null;
  };
  const lineOf = (el) => {
    const style = getComputedStyle(el);
    return parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none' ? parse(style.borderTopColor) : null;
  };
  const token = (name) => hex(getComputedStyle(document.documentElement).getPropertyValue(name));
  const clockOf = (seconds) => new Date(seconds * 1000).toISOString().slice(11, 19).replace(/^0(0:0?)?/, '');

  for (const name of names) {
    const [owner, its] = name.split(':');
    const fixture = its ? own[owner][its] : base[name];
    const say = (what) => problems.push(`${name}: ${what}`);
    skew += 1000;
    window.fixture.errors.length = 0;
    // What play-along says of a step stays for a second: a Model that has passed no step ends it before the next is shown.
    const settings = { ...fixture.model.settings, theme, score };
    if (music) music.scoreFacts(fixture.model.chart); // with the song written down its sheet is there at once
    window.fixture.show({ ...fixture.model, settings, practice: { ...fixture.model.practice, lastAdvance: null } });
    window.fixture.show({ ...fixture.model, theme, settings });
    if (fixture.songTime !== undefined) window.fixture.view.frame({ songTime: fixture.songTime });
    // A fixture that says nothing of what is heard is silent: the page it would be opened in has heard nothing yet.
    skew += 1000; // where the notes are called otherwise than in the last one, its names have changed just now
    window.fixture.view.heard(fixture.heard || { level: -120, notes: [] });
    numbers.fixtures += 1;
    const { model } = window.fixture;
    const { replay } = model;
    const layout = window.fixture.view.layout();
    const display = buildDisplay(model.chart, layout, { names: model.settings.names, chordNames: model.settings.chordNames });
    const practice = model.practice;
    const want = expected[name];

    // ---- no errors of the part
    for (const error of window.fixture.errors) if (/sign/i.test(error)) say(`the view reported: ${error}`);

    // ---- every block at the Layout's rectangle
    const counting = practice.state === 'countin' && practice.countIn !== null;
    for (const [part, rect] of [['place', layout.place], ['sign', layout.sign], ['controls', layout.controls], ['count', layout.count]]) {
      if (part === 'count' && !counting) {
        if (shown(roots.count)) say('the block of the count-in shows outside a count-in');
        continue;
      }
      const at = rectOf(roots[part]);
      if (
        Math.abs(at.left - rect.x) > 0.6 || Math.abs(at.top - rect.y) > 0.6 || Math.abs(at.width - rect.w) > 0.6
        || Math.abs(at.height - rect.h) > 0.6
      ) {
        say(
          `the ${part} block is at ${at.left},${at.top} ${at.width}x${at.height}, the Layout says ${rect.x},${rect.y} ${rect.w}x${rect.h}`,
        );
      }
      if (
        roots[part].getAttribute('style') && /(^|;)\s*(left|top|width|height|display|position)\s*:/.test(roots[part].getAttribute('style'))
      ) {
        say(`the ${part} root carries an inline style of the part`);
      }
    }

    // ---- nothing outside its block, nothing cut off
    const mine = [];
    for (const [part, root] of Object.entries(roots)) {
      if (part === 'count' && !counting) continue;
      const rootRect = rectOf(root);
      for (const el of all('*', root)) {
        if (!shown(el)) continue;
        const rect = rectOf(el);
        // A sentence that did not fit the message line waits on a line that is not shown: the only thing hidden on purpose.
        const sentence = el.closest('.txt > span');
        if (sentence) {
          const lineRect = rectOf(sentence.parentElement);
          if (rectOf(sentence).top >= lineRect.bottom - 1) {
            if (el === sentence) numbers.hiddenSentences += 1;
            continue;
          }
        }
        // Where the sign has two lines, a text longer than that would end in an ellipsis.
        if (
          sentence && getComputedStyle(sentence.parentElement).webkitLineClamp === '2'
          && rectOf(sentence).bottom > rectOf(sentence.parentElement).bottom + 1
        ) {
          say(`the ${sentence.parentElement.classList.contains('sg-msg') ? 'message' : 'warning'} does not fit its two lines`);
          continue;
        }
        mine.push({ el, rect, part });
        if (!within(inkOf(el, rect), rootRect)) {
          const at = `${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}x${Math.round(rect.height)}`;
          say(`<${el.tagName.toLowerCase()} class="${el.getAttribute('class') || ''}"> lies outside the ${part} block (${at})`);
        }
        for (let node = el.parentElement; node && node !== root; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
          if (!within(rect, rectOf(node), 1.5)) {
            say(
              `<${el.tagName.toLowerCase()} class="${el.getAttribute('class') || ''}"> is cut off by `
                + `.${node.className.split(' ').join('.')}`,
            );
          }
        }
      }
    }
    // What marks the place where play is stays inside its own cell: it reaches over no other.
    for (const current of all('.sg-cell.cur i, .sg-sec.cur i', roots.place)) {
      if (!shown(current)) continue;
      if (!within(rectOf(current), rectOf(current.parentElement), 0.1)) say('the mark of the place reaches over the next cell');
      if (getComputedStyle(current).outlineStyle !== 'none') say('the mark of the place is a ring outside its cell');
    }

    // ---- nothing over its neighbour
    const beside = (parent, what) => {
      const boxes = [...parent.children].filter(shown).map((el) => ({ el, rect: rectOf(el) }));
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          if (overlap(boxes[i].rect, boxes[j].rect) > 1) {
            say(`in the ${what}, .${boxes[i].el.className.split(' ')[0]} and .${boxes[j].el.className.split(' ')[0]} overlap`);
          }
        }
      }
      return boxes;
    };
    for (const row of all('.sg-row', roots.place)) if (shown(row)) beside(row, 'place line');
    const topRow = q('.sg-top', roots.sign);
    beside(topRow, 'word row');
    beside(q('.sg-controls', roots.controls), 'controls');
    const line = q('.sg-line', roots.sign);
    if (shown(line) && overlap(rectOf(topRow), rectOf(line)) > 1) say('the word row and the message line overlap');
    const rowsOfPlace = all('.sg-row', roots.place).filter(shown);
    if (rowsOfPlace.length === 2 && overlap(rectOf(rowsOfPlace[0]), rectOf(rowsOfPlace[1])) > 1) say('the rows of the place line overlap');
    // The count-in stands in the place of the sign, which is not seen for as long. It may be taller than the sign, into the
    // empty foot of the keyboards: it covers nothing that is drawn there, and nothing of the strip or the sheet.
    if (Number(getComputedStyle(q('.sg-sign', roots.sign)).opacity) !== (counting ? 0 : 1)) {
      say(`the sign is ${counting ? '' : 'not '}on show`);
    }
    if (counting) {
      const block = rectOf(roots.count);
      if (overlap(rectOf(q(layout.score ? '.part-score' : '.part-strip')), block) > 1) say('the count-in covers the music');
      for (const el of all('.part-keys *')) {
        if (el.children.length || !shown(el) || overlap(rectOf(el), block) <= 1) continue;
        say(`the count-in covers .${el.getAttribute('class')} of the keyboards`);
      }
    }

    // ---- no text under 25 px, and every text against its ground at 4.5:1
    for (const { el, part } of mine) {
      const isName = el.matches('svg.nm');
      const hasText = [...el.childNodes].some((node) => node.nodeType === 3 && node.nodeValue.trim() !== '');
      if (!isName && !hasText) continue;
      const style = getComputedStyle(el);
      let size;
      if (isName) size = rectOf(el).height / 0.7776;
      else size = parseFloat(style.fontSize) * (el.offsetHeight > 0 ? rectOf(el).height / el.offsetHeight : 1);
      numbers.texts += 1;
      const isDone = Boolean(el.closest('.sg-done')); // read while nobody plays, and on the narrowest phones a little smaller
      if (!isDone) numbers.smallest = Math.min(numbers.smallest, size);
      if (size < (isDone ? 21.9 : 24.9)) {
        say(`text of ${size.toFixed(1)} px in the ${part} block: "${isName ? el.getAttribute('aria-label') : text(el).slice(0, 30)}"`);
      }
      const colour = parse(style.color);
      const ground = fillOf(el) || behind(el);
      const contrast = colour ? ratio(over(colour, ground), ground) : 0;
      numbers.weakestText = Math.min(numbers.weakestText, contrast);
      if (contrast < 4.5) {
        const on = `rgb(${Math.round(ground.r)}, ${Math.round(ground.g)}, ${Math.round(ground.b)})`;
        const what = isName ? el.getAttribute('aria-label') : text(el).slice(0, 30);
        say(`text "${what}" has a contrast of ${contrast.toFixed(2)} (${style.color} on ${on})`);
      }
      if (/!/.test(text(el))) say(`an exclamation mark in "${text(el)}"`);
    }
    for (const el of [...Object.values(roots)].flatMap((root) => all('[aria-label]', root))) {
      if (/!/.test(el.getAttribute('aria-label'))) say('an exclamation mark in a label');
    }

    // ---- every mark against what it lies on at 3:1
    const mark = (el, kind, what) => {
      if (!shown(el)) return;
      const ground = behind(el);
      const line = lineOf(el);
      const fill = fillOf(el);
      const candidates = kind === 'border' ? [line] : kind === 'fill' ? [fill] : [line, fill];
      const best = Math.max(0, ...candidates.filter(Boolean).map((colour) => ratio(over(colour, ground), ground)));
      numbers.weakestMark = Math.min(numbers.weakestMark, best);
      if (best < 3) say(`${what} has a contrast of ${best.toFixed(2)} against what it lies on`);
    };
    const RULES = [
      ['.part-sign-place .sg-letter', 'box', 'the box of the rehearsal letter'],
      ['.part-sign-place .sg-map[data-mode="letters"] .sg-sec i', 'box', 'a lettered cell of the map'],
      ['.part-sign-place .sg-map[data-mode="cells"] .sg-sec i', 'border', 'a cell of the map'],
      ['.part-sign-place .sg-map[data-mode="cells"] .sg-sec.cur i', 'fill', 'the cell of the map play is in'],
      ['.part-sign-place .sg-cell i', 'border', 'a bar cell'],
      ['.part-sign-place .sg-cell b', 'fill', 'the fill of a bar cell'],
      ['.part-sign-place .sg-track', 'border', 'a track'],
      ['.part-sign-place .sg-map .sg-track i', 'fill', 'the marker of the map'],
      ['.part-sign-place .sg-cells .sg-track b', 'fill', 'the fill of the bars'],
      ['.part-sign-place .sg-bar[data-form="number"] .sg-bar-in', 'fill', 'the block of the bar number'],
      ['.part-sign-line .sg-core', 'fill', 'the lamp'],
      ['.part-sign-line .sg-meter i', 'border', 'a segment of the meter'],
      ['.part-sign-line .sg-meter i.on', 'fill', 'a lit segment of the meter'],
      ['.part-sign-line .sg-word:not([data-tone="plain"])', 'box', 'the block of the state word'],
      ['.part-sign-line .sg-chip.have, .part-sign-line .sg-chip.wrong', 'fill', 'a chip'],
      ['.part-sign-line .sg-sq', 'border', 'the mark of a key'],
      ['.part-sign-line .sg-sq.on', 'fill', 'the mark of a key heard'],
      ['.part-sign-line .sg-pips i', 'border', 'a try pip'],
      ['.part-sign-line .sg-pips i.on', 'fill', 'a try pip used'],
      ['.part-sign-controls .btn', 'box', 'a button'],
      ['.part-sign-count .sg-beats i', 'border', 'a beat of the count'],
      ['.part-sign-count .sg-beats i.on', 'fill', 'a beat counted'],
    ];
    for (const [selector, kind, what] of RULES) for (const el of all(selector)) mark(el, kind, what);
    // Marks drawn in the colour of the text.
    for (const el of [...Object.values(roots)].flatMap((root) => all('svg.ic', root))) {
      if (!shown(el)) continue;
      const colour = parse(getComputedStyle(el).color);
      const ground = fillOf(el.parentElement) || behind(el);
      const contrast = ratio(over(colour, ground), ground);
      numbers.weakestMark = Math.min(numbers.weakestMark, contrast);
      if (contrast < 3) say(`a mark (.${el.getAttribute('class')}) has a contrast of ${contrast.toFixed(2)}`);
    }
    // The lamp's ring is drawn by a pseudo-element, the edge of the count-in's block by a shadow.
    const lamp = q('.sg-lamp', roots.sign);
    if (shown(lamp)) {
      const ring = parse(getComputedStyle(lamp, '::before').borderTopColor);
      const contrast = ratio(ring, behind(lamp));
      numbers.weakestMark = Math.min(numbers.weakestMark, contrast);
      if (contrast < 3) say(`the ring of the lamp has a contrast of ${contrast.toFixed(2)}`);
    }
    const mainButton = q('.sg-main', roots.controls);
    const [yes, no] = all('.sg-answer', roots.controls);
    const blocks = [[mainButton, want.solid, 'the big button'], [yes, true, 'the yes to an offer'], [no, false, 'the no to an offer']];
    for (const [button, solid, what] of blocks) {
      if (!shown(button)) continue;
      const fill = fillOf(button);
      const filled = Boolean(fill) && ratio(fill, behind(button)) >= 3;
      if (filled !== solid) say(`${what} is ${filled ? 'a block' : 'an outline'}`);
    }
    if (counting) {
      const block = q('.sg-count', roots.count);
      const under = behind(block);
      const edge = parse(/rgba?\([^)]+\)/.exec(getComputedStyle(block).boxShadow)[0]);
      if (Math.max(ratio(fillOf(block), under), ratio(edge, under)) < 3) say('the block of the count-in does not stand out from the page');
    }

    // ---- the place line says where play is
    const section = display.sections[practice.section];
    const finished = practice.step >= display.steps.length;
    const barNumber = display.steps[finished ? practice.range.to : practice.step].bar;
    const nameLabel = q('.sg-name .lbl', roots.place);
    // Where the name has no room it is not shown, and still said with the letter.
    if (!shown(nameLabel)) numbers.noName.push(name);
    else if (nameLabel.scrollWidth > nameLabel.clientWidth + 1) numbers.clippedNames.push(name);
    if (text(nameLabel) !== spoken(section.name)) say(`the name reads "${text(nameLabel)}", not "${section.name}"`);
    const letterSays = spoken(text(q('.sg-letter', roots.place)));
    const letterWanted = shown(nameLabel) ? `Section ${section.letter}` : `${spoken(section.name)}, section ${section.letter}`;
    if (letterSays !== letterWanted) say(`the letter reads "${letterSays}", not "${letterWanted}"`);
    if (!shown(q('.sg-letter', roots.place))) say('the letter is not on show');
    const bar = q('.sg-bar', roots.place);
    const barSays = text(bar);
    const barWanted =
      bar.dataset.form === 'word' ? (barNumber === 0 ? 'Pickup' : `Bar ${barNumber}`) : barNumber === 0 ? 'PickupP' : `Bar ${barNumber}`;
    if (!shown(q('.sg-bar .lbl', roots.place)) || barSays !== barWanted) say(`the bar reads "${barSays}", not "${barWanted}"`);

    // A tap reaches a cell where it is as wide as a finger, and a narrow one only while play does not run. (Where the
    // bars begin with a pickup, a narrower cell, the others are a little wider than their share: the limit is not sharp.)
    const running = !replay && (practice.state === 'playing' || practice.state === 'countin');
    const taken = (button, width, what) => {
      if (Math.abs(width - 24) < 2) return;
      const rect = rectOf(button);
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const open = Boolean(hit) && button.contains(hit);
      if (open === (running && width < 24)) {
        say(`${what} ${open ? 'takes a tap while play runs, at' : 'cannot be reached by a tap, at'} ${width.toFixed(1)} px`);
      }
    };
    const map = q('.sg-map', roots.place);
    const sectionButtons = all('.sg-sec', map);
    const mapMode = shown(map) ? map.dataset.mode : 'none';
    numbers.maps[mapMode] = (numbers.maps[mapMode] || 0) + 1;
    if (shown(map) && map.dataset.mode !== 'track') {
      if (sectionButtons.length !== display.sections.length) {
        say(`the map has ${sectionButtons.length} sections, the song ${display.sections.length}`);
      }
      sectionButtons.forEach((button, index) => {
        const isCurrent = index === practice.section;
        if (button.classList.contains('cur') !== isCurrent || (button.getAttribute('aria-current') === 'true') !== isCurrent) {
          say(`section ${index} of the map is ${isCurrent ? 'not ' : ''}marked as the current one`);
        }
        if (button.classList.contains('done') !== index < practice.section) {
          say(`section ${index} of the map is ${index < practice.section ? 'not ' : ''}marked as behind`);
        }
        if (button.getAttribute('aria-label') !== `Section ${display.sections[index].letter}: ${display.sections[index].name}`) {
          say(`section ${index} of the map is named "${button.getAttribute('aria-label')}"`);
        }
        if (button.dataset.index !== String(index) || button.tagName !== 'BUTTON' || button.type !== 'button') {
          say(`section ${index} of the map is not a button for it`);
        }
        if (map.dataset.mode === 'letters' && text(button) !== display.sections[index].letter) {
          say(`section ${index} of the map is lettered "${text(button)}"`);
        }
        const rect = rectOf(button);
        const box = rectOf(button.firstElementChild);
        numbers.minSection = Math.min(numbers.minSection, box.width);
        if (display.sections.length === 10) {
          Object.assign(numbers, {
            minSectionSong: Math.min(numbers.minSectionSong, box.width), sectionTap: `${rect.width.toFixed(1)}x${rect.height.toFixed(0)}`,
          });
        }
        taken(button, rect.width, `section ${index} of the map`);
        // No dead ground between two sections: a tap along the map always lands on one.
        if (index > 0 && Math.abs(rect.left - rectOf(sectionButtons[index - 1]).right) > 0.6) {
          say(`sections ${index - 1} and ${index} of the map do not touch`);
        }
        if (box.width < 4.9) say(`the box of section ${index} of the map is ${box.width.toFixed(1)} px wide`);
      });
      // The section play is in differs from the others by more than its colour: by its fill. Where the map has its letters
      // the sections behind are underlined as well.
      const stateOf = (button) => {
        if (button.classList.contains('cur')) return 'cur';
        return map.dataset.mode === 'letters' && button.classList.contains('done') ? 'done' : 'todo';
      };
      const looks = new Set(sectionButtons.map((button) => {
        const box = button.firstElementChild;
        const tone = luminance(fillOf(box) || behind(box)) > 0.18 ? 'light' : 'dark';
        return `${stateOf(button)}|${Math.round(rectOf(box).height)}|${getComputedStyle(box).boxShadow === 'none' ? '' : 'line'}|${tone}`;
      }));
      const states = new Set(sectionButtons.map(stateOf));
      const bare = new Set([...looks].map((look) => look.slice(look.indexOf('|'))));
      if (looks.size !== states.size || bare.size !== states.size) {
        say(`the map shows ${states.size} states in ${bare.size} looks: ${[...looks].join(', ')}`);
      }
    } else if (sectionButtons.length) {
      say('a map that is not on show has buttons');
    }

    const cells = q('.sg-cells', roots.place);
    const barsOfSection = display.bars.slice(section.barFrom, section.barTo + 1);
    const cellsMode = shown(cells) ? cells.dataset.mode : 'none';
    numbers.cells[cellsMode] = (numbers.cells[cellsMode] || 0) + 1;
    const judged = (index) => practice.results[index] && practice.results[index].status !== 'pending';
    const passed = (index) => judged(index) || (model.settings.mode === 'listen' && index >= practice.range.from && index < practice.step);
    if (shown(cells) && cells.dataset.mode === 'cells') {
      const cellButtons = all('.sg-cell', cells);
      if (cellButtons.length !== barsOfSection.length) say(`${cellButtons.length} bar cells for a section of ${barsOfSection.length} bars`);
      const firstInRange = display.steps[practice.range.from].bar;
      const lastInRange = display.steps[practice.range.to].bar;
      const rangeSections = [display.steps[practice.range.from].section, display.steps[practice.range.to].section];
      const widest = Math.max(...cellButtons.map((cell) => rectOf(cell).width)); // the pickup bar is a narrower cell
      cellButtons.forEach((cell, index) => {
        const one = barsOfSection[index];
        if (!one) return;
        const count = one.lastStep - one.firstStep + 1;
        let fill = 0;
        if (count > 0) {
          for (let step = one.firstStep; step <= one.lastStep; step++) if (passed(step)) fill += 1 / count;
        } else {
          fill = one.firstStep - 1 >= 0 && passed(one.firstStep - 1) ? 1 : 0;
        }
        const drawn = Number(getComputedStyle(cell.querySelector('b')).getPropertyValue('--p') || 0);
        if (Math.abs(drawn - fill) > 0.002) say(`bar ${one.number} is filled to ${drawn}, not ${fill.toFixed(3)}`);
        const inner = rectOf(cell.querySelector('i'));
        const fillRect = rectOf(cell.querySelector('b'));
        if (
          Math.abs(fillRect.width - fill * (inner.width - 2 * parseFloat(getComputedStyle(cell.querySelector('i')).borderLeftWidth))) > 1.2
        ) {
          say(`the fill of bar ${one.number} is ${fillRect.width.toFixed(1)} px wide in a cell of ${inner.width.toFixed(1)}`);
        }
        const isCurrent = !finished && one.number === barNumber;
        if (cell.classList.contains('cur') !== isCurrent || (cell.getAttribute('aria-current') === 'true') !== isCurrent) {
          say(`bar ${one.number} is ${isCurrent ? 'not ' : ''}marked as the current one`);
        }
        const inRange =
          (rangeSections[0] < practice.section || one.number >= firstInRange)
          && (rangeSections[1] > practice.section || one.number <= lastInRange)
          && rangeSections[0] <= practice.section && rangeSections[1] >= practice.section;
        if (cell.classList.contains('out') === inRange) say(`bar ${one.number} is ${inRange ? '' : 'not '}marked as outside the stretch`);
        if (Number(cell.dataset.step) !== Math.min(one.firstStep, display.steps.length - 1)) {
          say(`a tap on bar ${one.number} goes to step ${cell.dataset.step}, not ${one.firstStep}`);
        }
        if (cell.getAttribute('aria-label') !== (one.number === 0 ? 'Pickup' : `Bar ${one.number}`)) {
          say(`bar ${one.number} is named "${cell.getAttribute('aria-label')}"`);
        }
        if (cell.tagName !== 'BUTTON' || cell.tabIndex !== -1) say('a bar cell is not a button outside the Tab order');
        const rect = rectOf(cell);
        if (inner.width < numbers.minCell) {
          Object.assign(numbers, { minCell: inner.width, minCellAt: `${name}, bar ${one.number} of ${barsOfSection.length}` });
        }
        if (inner.width < 4.9) say(`the cell of bar ${one.number} is ${inner.width.toFixed(1)} px wide`);
        taken(cell, widest, `bar ${one.number}`);
        if (index > 0 && Math.abs(rect.left - rectOf(cellButtons[index - 1]).right) > 0.6) {
          say(`bars ${one.number - 1} and ${one.number} do not touch`);
        }
      });
    } else if (shown(cells) && cells.dataset.mode === 'track') {
      let fill = 0;
      for (const one of barsOfSection) {
        const count = one.lastStep - one.firstStep + 1;
        if (count > 0) {
          for (let step = one.firstStep; step <= one.lastStep; step++) if (passed(step)) fill += 1 / count / barsOfSection.length;
        } else if (one.firstStep - 1 >= 0 && passed(one.firstStep - 1)) {
          fill += 1 / barsOfSection.length;
        }
      }
      const drawn = Number(getComputedStyle(q('.sg-track b', cells)).getPropertyValue('--p') || 0);
      if (Math.abs(drawn - fill) > 0.002) say(`the track of the bars is filled to ${drawn}, not ${fill.toFixed(3)}`);
    }

    // ---- the sign says what the app hears and decided
    const wordEl = q('.sg-word', roots.sign);
    const wordWanted = want.said || want.word;
    if (text(q('.lbl', wordEl)) !== wordWanted) say(`the state word reads "${text(q('.lbl', wordEl))}", not "${wordWanted}"`);
    const live = topRow.classList.contains('hears');
    const input = model.input;
    const listening = !replay
      && model.settings.mode !== 'listen' && input.source !== 'none' && input.status === 'listening' && practice.state === 'playing'
      && !want.said && practice.verdict.kind === 'waiting'
      && !input.warnings.some((warning) => ['no-sound', 'interrupted', 'no-midi-keyboard'].includes(warning.code));
    const sounding = fixture.heard ? fixture.heard.notes.filter((note) => display.names[note.midi]) : [];
    const liveChips = all('.sg-live .sg-chip', roots.sign).filter(shown);
    const liveNames = liveChips.map((chip) => chip.querySelector('svg').getAttribute('aria-label'));
    // Half a capital between two of them, and before the first: they read as names, not as a word.
    [q('.sg-live .lbl', roots.sign), ...liveChips].filter(shown).forEach((el, index, row) => {
      const space = index > 0 ? rectOf(el).left - rectOf(row[index - 1]).right : Infinity;
      if (space < 0.36 * parseFloat(getComputedStyle(el).fontSize) - 0.6) say(`${space.toFixed(1)} px between two names heard`);
    });
    if (live !== (listening && sounding.length > 0 && shown(q('.sg-live', roots.sign)))) {
      say(`the names of the keys sounding are ${live ? '' : 'not '}on show`);
    }
    if (live) {
      if (shown(wordEl)) say('the state word and the names heard are on show at once');
      // The strongest keys, each name once, from the lowest up: as many as the row has room for.
      const byName = new Map();
      for (const note of sounding) {
        const noteName = display.names[note.midi];
        if (byName.has(noteName)) byName.set(noteName, Math.min(byName.get(noteName), note.midi));
        else if (byName.size < liveNames.length) byName.set(noteName, note.midi);
      }
      const wanted = [...byName].sort((a, b) => a[1] - b[1]).map(([noteName]) => noteName.replace('b', ' flat').replace('#', ' sharp'));
      if (liveNames.length === 0 || liveNames.join(',') !== wanted.join(',')) {
        say(`after the live word stand ${liveNames.join(', ') || 'no names'}, not ${wanted.join(', ')}`);
      }
    } else if (!shown(wordEl)) {
      say('the state word is not on show');
    }
    // The lamp stands beside the word wherever the app has an input, but for one case: on a one-line sign, beside a
    // word in a block (which is a shape of its own), it gives its place to the first sentence of the message.
    const lampWanted = !replay && model.settings.mode !== 'listen' && input.source !== 'none';
    // (And on a window narrower than any phone a long word in a block, or five try pips, leave it no room.)
    const lampMay =
      lampWanted && wordEl.dataset.tone !== 'plain'
      && (layout.sign.lines === 1 ? Boolean(practice.message || input.warnings.length) : layout.sign.w < 360);
    if (lampWanted && !shown(lamp)) {
      if (lampMay) numbers.noLamp.push(name);
      else say('the lamp is not on show');
    } else if (!lampWanted && shown(lamp)) {
      say('the lamp is on show where nothing is listened to');
    }
    const lampLit =
      lampWanted && input.status === 'listening' && ['playing', 'countin'].includes(practice.state)
      && !['No sound', 'Interrupted', 'No keyboard'].includes(want.word);
    if (shown(lamp) && lamp.classList.contains('on') !== lampLit) say(`the lamp is ${lampLit ? 'not ' : ''}lit`);
    // The meter goes by the lamp: paused, it stays dark whatever the microphone hears.
    const meterEl = q('.sg-meter', roots.sign);
    if (shown(meterEl)) {
      const segments = all('i', meterEl).filter(shown);
      if (![6, 10].includes(segments.length)) say(`the meter has ${segments.length} segments`);
      const level = fixture.heard ? fixture.heard.level : null;
      if (level !== null && lampLit) {
        const lit = Math.min(segments.length, Math.max(0, Math.ceil(((level + 58) / 60) * segments.length - 1e-9)));
        const on = segments.filter((segment) => segment.classList.contains('on')).length;
        if (on !== lit || segments.slice(0, on).some((segment) => !segment.classList.contains('on'))) {
          say(`the meter shows ${on} of ${segments.length} for ${level} dBFS, not ${lit}`);
        }
      }
      if (!lampLit && segments.some((segment) => segment.classList.contains('on'))) {
        say('the meter shows a level while nothing is counted');
      }
    }
    if (shown(lamp)) {
      const scale = new DOMMatrixReadOnly(getComputedStyle(q('.sg-core', lamp)).transform).a;
      numbers.levels[name] = { scale, lit: all('.sg-meter i.on', roots.sign).length };
      if (lampLit && !(scale >= 0.5 && scale <= 1)) say(`the core of the lamp is drawn at ${scale} of its size`);
      if (!lampLit && scale > 0.01 && getComputedStyle(q('.sg-core', lamp)).opacity !== '0' && lamp.classList.contains('on')) {
        say('the lamp is lit while nothing is listened to');
      }
    }
    const chips = q('.sg-chips', roots.sign);
    const verdict = practice.verdict;
    const chipsWanted =
      want.word === 'Wrong key'
        ? verdict.wrong
        : ['Hears', 'Not sure', 'MIDI', 'Keys'].includes(want.word) && verdict.kind !== 'waiting'
          ? verdict.have
          : [];
    const namesOf = (keys) =>
      [...new Set(keys)].sort((a, b) => a - b).map((midi) => display.names[midi].replace('b', ' flat').replace('#', ' sharp'));
    if (shown(chips)) {
      if (chips.dataset.shows === 'names') {
        const drawn = all('.sg-chip svg', chips).map((svg) => svg.getAttribute('aria-label'));
        if (drawn.join(',') !== namesOf(chipsWanted).join(',')) {
          say(`the chips read ${drawn.join(', ')}, not ${namesOf(chipsWanted).join(', ')}`);
        }
        const pendingWanted = want.word === 'Wrong key' ? 0 : verdict.missing.length;
        if (all('.sg-sq', chips).length !== pendingWanted || all('.sg-sq.on', chips).length !== 0) {
          say(`${all('.sg-sq', chips).length} marks of missing keys, not ${pendingWanted}`);
        }
      } else if (chips.dataset.shows === 'marks') {
        if (
          all('.sg-sq.on', chips).length !== new Set(verdict.have).size
          || all('.sg-sq', chips).length !== new Set(verdict.have).size + verdict.missing.length
        ) {
          say('the marks of the chord do not count its keys');
        }
        if (all('.sg-chip', chips).length) say('names and marks of a chord at once');
      } else {
        say('chips on show without a form');
      }
    } else if (chipsWanted.length && layout.sign.w >= 700 && layout.sign.lines === 2) {
      say('a wide sign does not show the chips');
    }
    // How fast, wherever a clock runs or will: before the start always, later when it is not the tempo of the song. In a replay how
    // far it is, and of how much, which is read out also where the row holds the first alone.
    const { mode, tempo } = model.settings;
    const pace = mode !== 'follow' && (practice.state === 'ready' || tempo !== 1) ? `Tempo ${Math.round(tempo * 100)}%` : '';
    const tempoWanted = replay ? `${clockOf(replay.at)} of ${clockOf(replay.seconds)}` : pace;
    const tempoEl = q('.sg-tempo', roots.sign);
    if (replay && shown(tempoEl) && ![tempoWanted, clockOf(replay.at)].includes(text(q('.lbl', tempoEl)))) {
      say(`the clock shows "${text(q('.lbl', tempoEl))}" at ${replay.at} s`);
    }
    if (shown(tempoEl) ? text(tempoEl) !== tempoWanted : Boolean(tempoWanted)) {
      if (shown(tempoEl)) say(`the sign says "${text(tempoEl)}", not "${tempoWanted}"`);
      else numbers.noTempo.push(name);
    }
    const pips = q('.sg-pips', roots.sign);
    if (shown(pips)) {
      const drawn = all('i', pips);
      if (
        want.word !== 'Not sure' || drawn.length !== Math.min(verdict.of, 8)
        || drawn.filter((pip) => pip.classList.contains('on')).length !== Math.min(verdict.tries, verdict.of, 8)
      ) {
        say(`${drawn.length} try pips for ${verdict.tries} of ${verdict.of}`);
      }
      if (pips.getAttribute('aria-label') !== `Try ${Math.min(verdict.tries, verdict.of, 8)} of ${Math.min(verdict.of, 8)}`) {
        say(`the pips are named "${pips.getAttribute('aria-label')}"`);
      }
    } else if (want.word === 'Not sure' && verdict.of > 0) {
      say('the try pips are not on show');
    }

    // ---- the message line: the only live region of the page, with the controller's sentence as it is
    const liveRegions = all('[aria-live], [role="status"], [role="alert"], [role="log"]');
    const message = q('.sg-msg', roots.sign);
    if (liveRegions.length !== 1 || liveRegions[0] !== message || message.getAttribute('aria-live') !== 'polite') {
      say(`${liveRegions.length} live regions in the page`);
    }
    const toldWanted = practice.message || want.told || '';
    if (text(message) !== spoken(toldWanted)) say(`the message reads "${text(message)}", not "${toldWanted}"`);
    // A sentence that only says the state word again is spoken and not shown. Nor are the last ones, where the message has
    // two lines and these would not hold them whole.
    const hushed = (one) => one.classList.contains('vh');
    const told = [...message.children];
    const repeats = practice.message.startsWith(`${want.word}.`);
    if (told.length && hushed(told[0]) !== repeats) say('the message says the state word again, or hides what does not');
    const read = told.slice(repeats ? 1 : 0);
    if (read.length && !shown(read[0])) say('the message has no sentence on show');
    if (read.length && read[0].scrollWidth > read[0].clientWidth) say('the first sentence of the message is cut');
    const leaves = (line, list) => {
      const first = list.findIndex(hushed);
      if (first < 0) return;
      numbers.leftOut.push(name);
      if (first === 0 || !list.slice(first).every(hushed)) say('other sentences are left out than the last ones');
      list[first].classList.remove('vh');
      if (rectOf(list[first]).bottom <= rectOf(line).bottom + 1) say(`there is room for the sentence "${text(list[first])}"`);
      list[first].classList.add('vh');
    };
    leaves(message, read);
    const warn = q('.sg-warn', roots.sign);
    const complaints = replay ? [] : input.warnings; // what the input of now has to say is no matter of what was played then
    const warning = complaints.find((one) => ['no-sound', 'interrupted', 'no-midi-keyboard'].includes(one.code)) || complaints[0];
    if (shown(warn) !== Boolean(warning && !read.length)) say(`the warning of the input is ${shown(warn) ? '' : 'not '}on show`);
    if (shown(warn) && text(warn) !== spoken(lines[warning.code])) say(`the warning reads "${text(warn)}"`);
    if (shown(warn)) leaves(warn, [...warn.children]);
    if (shown(warn) && warn.firstElementChild.scrollWidth > warn.firstElementChild.clientWidth) {
      say('the first sentence of the warning is cut');
    }
    if (shown(lamp) && lamp.classList.contains('warn') !== (lampLit && Boolean(warning))) {
      say('the lamp does not say that the input gave a warning');
    }

    // ---- the controls: real buttons at the Layout's rectangles, 64 px or more. While Follow is on, Pause is one of its own
    // beside the big one; in every other state that has the room of both, and the two answers to an offer have it too. A replay has
    // five in the same block, or four where five have no room.
    const follow = model.settings.mode === 'follow';
    if ((layout.controls.pause !== null) !== follow) say(`the Layout has ${follow ? 'no' : 'a'} place for Pause`);
    const asked = Boolean(want.offer);
    const offered = follow && practice.state === 'playing' && !asked && !replay;
    const pauseButton = q('.sg-pause', roots.controls);
    const backButton = q('.sg-back', roots.controls);
    if (shown(pauseButton) !== offered) say(`Pause is ${offered ? 'not ' : ''}on show beside the big button`);
    if (shown(mainButton) === asked) say(`the big button is ${asked ? '' : 'not '}on show`);
    if (shown(yes) !== asked || shown(no) !== asked) say(`the answers to an offer are ${asked ? 'not ' : ''}on show`);
    if (shown(backButton) !== (!asked || layout.controls.direction === 'column')) say('Back shows, or does not, beside the answers');
    const [forward, done, menu] = ['.sg-forward', '.sg-done', '.sg-menu'].map((one) => q(one, roots.controls));
    const [yesAt, noAt] = answerSeats(layout.controls);
    const seats = replay ? replaySeats(layout.controls)
      : { ...layout.controls, ...(offered ? {} : { main: layout.controls.whole }), yes: yesAt, no: noAt };
    if (shown(forward) !== Boolean(replay) || shown(done) !== Boolean(replay)) say('Forward or Done shows, or does not');
    if (shown(menu) !== Boolean(seats.menu)) say(`Menu is ${seats.menu ? 'not ' : ''}on show`);
    const buttons = {
      ...(shown(backButton) ? { back: backButton } : {}), ...(offered && shown(pauseButton) ? { pause: pauseButton } : {}),
      ...(asked ? { yes, no } : { main: mainButton }), ...(replay ? { forward, done } : {}), ...(seats.menu ? { menu } : {}),
    };
    for (const [which, button] of Object.entries(buttons)) {
      const rect = rectOf(button);
      const at = seats[which];
      if (
        Math.abs(rect.left - at.x) > 0.6 || Math.abs(rect.top - at.y) > 0.6 || Math.abs(rect.width - at.w) > 0.6
        || Math.abs(rect.height - at.h) > 0.6
      ) {
        say(`the ${which} button is at ${rect.left},${rect.top} ${rect.width}x${rect.height}, not ${at.x},${at.y} ${at.w}x${at.h}`);
      }
      if (rect.width < 64 || rect.height < 64) say(`the ${which} button is ${rect.width}x${rect.height}`);
      if (button.tagName !== 'BUTTON' || button.type !== 'button' || button.disabled) say(`${which} is not a button that can be pressed`);
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (!hit || !button.contains(hit)) say(`the ${which} button is covered`);
      if (!button.querySelector('svg.ic') && !text(button)) say(`the ${which} button shows nothing`);
    }
    if ([backButton, menu, forward, done].map((button) => button.getAttribute('aria-label')).join() !== 'Back,Menu,Forward,Done') {
      say('Back, Menu, Forward or Done has lost its name');
    }
    // The small ones carry their word where the Layout has room for it, all of them in one size, or none does: as in a replay.
    const small = Object.entries(buttons).filter(([which]) => ['back', 'pause', 'forward', 'menu'].includes(which));
    for (const [which, button] of small) {
      const word = `${which[0].toUpperCase()}${which.slice(1)}`;
      if (text(button) !== (layout.controls.captions && !replay ? word : '')) say(`the ${which} button reads "${text(button)}"`);
    }
    if (text(done) !== 'Done') say(`Done reads "${text(done)}"`);
    if (replay && !within(rectOf(q('.lbl', done)), rectOf(done), -3)) say('"Done" stands on the edge of its button');
    const sizes = new Set(small.map(([, button]) => q('.lbl', button)).filter(Boolean).map((label) => getComputedStyle(label).fontSize));
    if (sizes.size > 1) say(`the words of the small buttons have ${sizes.size} sizes: ${[...sizes].join(', ')}`);
    // Without its word a button is known by its mark alone: that is drawn larger then, inside the ring of the focus.
    for (const [which, button] of small) {
      const mark = q('svg.ic', button);
      const drawn = mark.getBBox();
      const side = (Math.max(drawn.width, drawn.height) * rectOf(mark).width) / mark.viewBox.baseVal.width;
      if (!q('.lbl', button) && side < 28) say(`the ${which} button has no word and a mark of ${side.toFixed(1)} px`);
      if (!within(rectOf(mark), rectOf(button), -8)) say(`the mark of the ${which} button reaches under the ring of the focus`);
    }
    if (buttons.pause) {
      if (buttons.pause.getAttribute('aria-label') !== 'Pause') say(`Pause is named "${buttons.pause.getAttribute('aria-label')}"`);
      const twoBars = document.createElement('div');
      twoBars.innerHTML = iconSvg('pause');
      if (!twoBars.firstElementChild.isEqualNode(q('svg.ic', buttons.pause))) say('Pause does not carry the mark of a pause');
      // It must not be taken for its neighbours: room for a thumb that lands a little wide, and a much larger one beside it.
      const at = rectOf(buttons.pause);
      for (const which of ['back', 'main', 'menu']) {
        const other = rectOf(buttons[which]);
        const clear = Math.max(other.left - at.right, at.left - other.right, other.top - at.bottom, at.top - other.bottom);
        if (clear < 12) say(`only ${clear} px between Pause and ${which === 'main' ? 'the big button' : which}`);
        if (which !== 'main' && other.width * other.height * 1.1 >= rectOf(mainButton).width * rectOf(mainButton).height) {
          say(`"I played it" is no larger than ${which}`);
        }
      }
    }
    const letters = (value) => value.replace(/\s+/g, '').toLowerCase();
    const big = asked ? [[yes, want.offer], [no, 'Both hands']] : [[mainButton, labels[want.does]]];
    for (const [button, label] of big) {
      if (button.getAttribute('aria-label') !== label) say(`a big button is named "${button.getAttribute('aria-label')}", not "${label}"`);
      // A tap on it is never lost, not even while the input is still starting: it must not look, or be said to be, out of order.
      if (button.getAttribute('aria-disabled') === 'true' || getComputedStyle(button).borderTopStyle !== 'solid') {
        say(`"${label}" looks as if it did nothing`);
      }
      const words = q('.sg-words', button);
      if (!words && (offered ? layout.width >= 360 : asked && (layout.controls.direction === 'row' || layout.height >= 360))) {
        say(`"${label}" is only a mark`);
      }
      if (words && letters(text(words)) !== letters(label)) say(`"${label}" reads "${text(words)}"`);
      if (!shown(backButton)) continue;
      const backRect = rectOf(backButton);
      const rect = rectOf(button);
      const gap = Math.max(rect.left - backRect.right, backRect.left - rect.right, rect.top - backRect.bottom, backRect.top - rect.bottom);
      if (gap < (replay ? 6 : follow ? 12 : 16)) say(`only ${gap} px between Back and "${label}"`);
    }
    if (!asked && mainButton.dataset.does !== want.does) say(`the big button does "${mainButton.dataset.does}", not "${want.does}"`);
    // The order of the Tab key is the order they are seen in.
    const order = [...q('.sg-controls', roots.controls).children].filter(shown);
    const along = layout.controls.direction === 'column' ? 'top' : 'left';
    if (order.some((button, index) => index > 0 && rectOf(button)[along] < rectOf(order[index - 1])[along])) {
      say('the controls are not in the order they are seen in');
    }

    // ---- the count-in: the beat of the bar as a numeral, the first of them from the start, and a square for every beat
    if (counting) {
      const numeral = q('.sg-num .lbl', roots.count);
      if (text(numeral) !== String(practice.countIn.beat > 0 ? practice.countIn.barBeat : 1)) {
        say(`the numeral reads "${text(numeral)}" on beat ${practice.countIn.barBeat} of the bar`);
      }
      const ink = inkOf(numeral, rectOf(numeral));
      const capitals = ink.bottom - ink.top;
      if (capitals < 0.72 * 0.72 * layout.flag.single) {
        say(`the numeral is ${capitals.toFixed(1)} px tall, a flag of one ${layout.flag.single}`);
      }
      const beats = all('.sg-beats i', roots.count).filter(shown);
      const counted = beats.filter((one) => one.classList.contains('on')).length;
      if (beats.length !== practice.countIn.of || counted !== practice.countIn.beat) {
        say(`${counted} of ${beats.length} squares are full on beat ${practice.countIn.beat} of ${practice.countIn.of}`);
      }
      const block = rectOf(q('.sg-count', roots.count));
      for (const one of [numeral, q('.sg-counted > .lbl', roots.count), ...beats]) {
        const ink = inkOf(one, rectOf(one));
        if (!within(ink, block, -3)) say(`a thing in the block of the count-in touches its edge (${one.className || 'a beat'})`);
      }
      for (const one of beats) if (rectOf(one).width < 11) say(`a beat is ${rectOf(one).width.toFixed(1)} px wide`);
      if (!replay && practice.countIn.beat > 0 && !text(wordEl).includes(`${practice.countIn.beat} of ${practice.countIn.of}`)) {
        say('the sign does not say the beat in words');
      }
    }
  }
  performance.now = realNow;
  return { problems, numbers };
}

/** Runs the audit of every fixture at one size and theme, and fails with all it found. */
async function audit(t, width, height, theme, score = 'names') {
  const { context, page, trouble } = await openFixture(width, height, theme);
  try {
    const { problems, numbers } = await page.evaluate(auditInPage, {
      names: ALL_NAMES, expected: EXPECTED, labels: LABEL_OF, lines: WARNING_LINES, score,
    });
    const mine = trouble.errors.filter((error) => /view-sign/.test(error));
    const others = trouble.errors.filter((error) => !/view-sign/.test(error));
    if (others.length) {
      t.diagnostic(
        `script errors of other parts at ${width}x${height} ${theme}: `
          + `${[...new Set(others.map((error) => error.split('\n')[0]))].join(' | ')}`,
      );
    }
    t.diagnostic(
      `${width}x${height} ${theme}: ${numbers.fixtures} fixtures, ${numbers.texts} texts, smallest ${numbers.smallest.toFixed(1)} px, `
        + `weakest text ${numbers.weakestText.toFixed(2)}:1, weakest mark ${numbers.weakestMark.toFixed(2)}:1, narrowest box of a section `
        + `of the song ${numbers.minSectionSong.toFixed(1)} px (its tap area ${numbers.sectionTap} px; narrowest of any song `
        + `${numbers.minSection.toFixed(1)}), narrowest bar cell ${numbers.minCell.toFixed(1)} px (${numbers.minCellAt}); map `
        + `${JSON.stringify(numbers.maps)}, cells ${JSON.stringify(numbers.cells)}; ${numbers.hiddenSentences} sentences waiting off the `
        + `line, some left out in [${numbers.leftOut}]; name cut short in [${numbers.clippedNames}], ${numbers.noName.length} without `
        + 'the name; no lamp beside a block word in '
        + `[${numbers.noLamp}]; no tempo in [${numbers.noTempo}]`,
    );
    // The lamp and the meter follow the level: a loud note against silence.
    const [loud, silent] = [numbers.levels['sign:loud'], numbers.levels['sign:silent']];
    assert.ok(loud && silent, 'the lamp is on show while listening');
    assert.equal(loud.scale, 1, 'a loud note fills the lamp');
    assert.equal(silent.scale, 0.5, 'silence leaves its core small');
    assert.equal(silent.lit, 0, 'silence lights no segment');
    if (loud.lit === 0) assert.ok(width < 400 || height < 400, 'the meter has its place on every screen but the smallest');
    assert.deepEqual(numbers.clippedNames.filter((name) => name !== 'sign:long-names'), [], 'only a name of sixty characters is cut short');
    if (score === 'names' && SIZES.some(([w, h]) => w === width && h === height)) {
      const own = numbers.noName.filter((name) => name !== 'sign:long-names' && name !== 'sign:many-sections');
      assert.deepEqual(own, [], 'the names of the song have their place');
      assert.deepEqual(numbers.noTempo, [], 'the tempo has its place');
    }
    assert.deepEqual(mine, [], 'no script error of the sign');
    assert.deepEqual(trouble.outside, [], 'no request leaves the page');
    assert.equal(numbers.fixtures, ALL_NAMES.length);
    assert.deepEqual(problems.slice(0, 40), [], `${problems.length} problems at ${width}x${height} ${theme}`);
  } finally {
    await context.close();
  }
}

for (const [width, height] of SIZES) {
  for (const theme of ['light', 'dark']) {
    test(`in the browser at ${width}x${height}, ${theme}: every fixture drawn as its Model says, inside its blocks, `
      + 'readable', async (t) => {
      await audit(t, width, height, theme);
    });
  }
}

for (const [width, height] of MORE_SIZES) {
  test(`in the browser at ${width}x${height} (an edge of the Layout): every fixture drawn as its Model says`, async (t) => {
    await audit(t, width, height, 'light');
  });
}

// A sheet of music takes the second row of the place line of a phone held upright, and on a narrow one with it the name of
// the section.
for (const [width, height] of [[360, 640], [390, 844]]) {
  test(`in the browser at ${width}x${height} under a sheet of music: every fixture drawn as its Model says`, async (t) => {
    await audit(t, width, height, 'light', 'staff');
  });
}

test('in the browser: taps and keys reach the controls, and each sends its action', async () => {
  for (const [width, height] of [[390, 844], [844, 390], [1024, 768]]) {
    const column = width === 844;
    const { context, page, trouble } = await openFixture(width, height, 'light', 'sign:long-name');
    try {
      const centre = async (selector, nth = 0) => {
        const box = await page.locator(selector).nth(nth).boundingBox();
        return [box.x + box.width / 2, box.y + box.height / 2];
      };
      const actions = () => page.evaluate(() => window.fixture.actions.splice(0));
      for (const which of ['back', 'pause', 'main', 'menu']) await page.mouse.click(...(await centre(`.part-sign-controls .sg-${which}`)));
      assert.deepEqual(
        await actions(), [{ type: 'back' }, { type: 'pause' }, { type: 'main' }, { type: 'menu', open: true }],
        `${width}x${height}: the four controls`,
      );
      await page.evaluate(() => window.fixture.show({ ...window.fixture.model, menu: null }));
      // The song map and the bar cells: the fourth section, the sixth of the ten bars of this one, which is the third. A hand that
      // brushes the edge of the screen must not lose the place: while play runs, what is narrower than 24 px does nothing (on a
      // phone the map, on one on its side the bars as well).
      const tapBoth = async () => {
        await page.mouse.click(...(await centre('.part-sign-place .sg-sec', 3)));
        await page.mouse.click(...(await centre('.part-sign-place .sg-cell', 5)));
        return actions();
      };
      const toSection = { type: 'section', index: 3 };
      const toBar = { type: 'seek', step: await page.evaluate(() => {
        const { display: { sections, bars }, model } = window.fixture;
        return bars[sections[model.practice.section].barFrom + 5].firstStep;
      }) };
      const running = { 390: [toBar], 844: [], 1024: [toSection, toBar] };
      assert.deepEqual(await tapBoth(), running[width], `${width}x${height}: the map and the cells while play runs`);
      await page.evaluate(() => {
        const { model } = window.fixture;
        window.fixture.show({ ...model, practice: { ...model.practice, state: 'paused' } });
      });
      assert.deepEqual(await tapBoth(), [toSection, toBar], `${width}x${height}: the map and the cells while play is paused`);
      // After a tap the page has the focus again, not the button: Space must stay the pause key.
      assert.equal(await page.evaluate(() => document.activeElement === document.body || document.activeElement === null), true,
        'a tap leaves no focus on a control');

      // By keys alone: Tab reaches the controls, which come first in the document, and then every section of the map.
      await page.mouse.click(2, 2);
      assert.deepEqual(await actions(), [], 'the place line itself is no control');
      await page.evaluate(() => { // Tab starts before all of them
        const { model } = window.fixture;
        window.fixture.show({ ...model, practice: { ...model.practice, state: 'playing' } });
        document.body.tabIndex = -1;
        document.body.focus();
      });
      const seen = [];
      for (let i = 0; i < 80; i++) {
        await page.keyboard.press('Tab');
        const now = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || !el.closest('.part-sign')) return null;
          const parse = (value) => /^rgba?\(([^)]+)\)$/.exec(value)[1].split(/[\s,/]+/).filter(Boolean).map(Number);
          const luminance = ([r, g, b]) =>
            [r, g, b]
              .map((value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4))
              .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
          const ratio = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
          const style = getComputedStyle(el);
          let ground = parse(style.backgroundColor);
          for (let node = el.parentElement; ground.length > 3 && ground[3] === 0 && node; node = node.parentElement) {
            ground = parse(getComputedStyle(node).backgroundColor);
          }
          const rect = el.getBoundingClientRect();
          return {
            what:
              el.className.split(' ').filter((name) => name.startsWith('sg-'))[0]
              + (el.dataset.index !== undefined ? `:${el.dataset.index}` : ''),
            ring: el.matches(':focus-visible') && style.outlineStyle !== 'none' ? parseFloat(style.outlineWidth) : 0,
            contrast: ratio(parse(style.outlineColor), ground),
            inside: parseFloat(style.outlineOffset) <= -parseFloat(style.outlineWidth),
            x: rect.left, y: rect.top,
          };
        });
        if (now) seen.push(now);
        if (seen.length && !now) break;
        if (seen.length >= 14) break;
      }
      const sectionStops = Array.from({ length: 10 }, (_, index) => `sg-sec:${index}`);
      assert.deepEqual(
        seen.map((one) => one.what),
        ['sg-back', ...(column ? ['sg-menu', 'sg-pause', 'sg-main'] : ['sg-pause', 'sg-main', 'sg-menu']), ...sectionStops],
        `${width}x${height}: the order of the Tab key`,
      );
      for (const one of seen) {
        assert.ok(one.ring >= 3, `${width}x${height}: ${one.what} shows a focus ring of 3 px`);
        assert.ok(one.contrast >= 3, `${width}x${height}: the focus ring of ${one.what} has a contrast of ${one.contrast.toFixed(2)}`);
        assert.ok(one.inside, `${width}x${height}: the focus ring of ${one.what} is drawn inside the block, which is cut at its edge`);
      }
      // Enter presses the button that has the focus: the last section of the map, the big button, Pause, Back. (The control
      // before the map is Menu in a row, the big button in a column.)
      await page.keyboard.press('Enter');
      for (let i = 0; i < (column ? 10 : 11); i++) await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Enter');
      for (let i = 0; i < (column ? 2 : 1); i++) await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Enter');
      assert.deepEqual(
        await actions(), [{ type: 'section', index: 9 }, { type: 'main' }, { type: 'pause' }, { type: 'back' }],
        `${width}x${height}: presses by key`,
      );
      assert.deepEqual(trouble.errors.filter((error) => /view-sign/.test(error)), []);
    } finally {
      await context.close();
    }
  }
});

test('in the browser: an offer of one hand is answered with one tap, and nothing on the screen moves but the buttons', async () => {
  for (const [width, height] of [[360, 640], [390, 844], [844, 390], [768, 1024], [1200, 608]]) {
    const { context, page, trouble } = await openFixture(width, height, 'light');
    try {
      const { actions, moved, back } = await page.evaluate(() => {
        const { model } = window.fixture;
        const play = (more) => window.fixture.show({ ...model, practice: { ...model.practice, ...more } });
        const places = () => [...document.querySelectorAll('.view-practice *')]
          .filter((el) => !el.closest('.sg-controls .btn:not(.sg-menu), .sg-sign') && el.getClientRects().length > 0)
          .map((el) => {
            const { x, y, width: w, height: h } = el.getBoundingClientRect();
            return `${el.tagName} ${(el.getAttribute('class') || '').split(' ')[0]} ${[x, y, w, h].map((value) => value.toFixed(1))}`;
          });
        play({});
        const before = places();
        const out = { moved: [] };
        window.fixture.actions.length = 0;
        for (const hand of ['right', 'left']) {
          play({ offer: hand, message: 'Practise one hand? I hear only one.' });
          const now = places();
          out.moved.push(...before.filter((one) => !now.includes(one)), ...now.filter((one) => !before.includes(one)));
          for (const button of document.querySelectorAll('.sg-answer')) button.click();
        }
        out.actions = window.fixture.actions.splice(0);
        play({});
        out.back = String(places()) === String(before);
        return out;
      });
      const where = `${width}x${height}`;
      const both = { type: 'both-hands' };
      assert.deepEqual(
        actions, [{ type: 'set', key: 'hands', value: 'right' }, both, { type: 'set', key: 'hands', value: 'left' }, both], where,
      );
      assert.deepEqual(moved, [], `${where}: what moves when one hand is offered`);
      assert.ok(back, `${where}: and all is where it was when that is over`);
      assert.deepEqual(trouble.errors.filter((error) => /view-sign/.test(error)), []);
    } finally {
      await context.close();
    }
  }
});

test('in the browser: to pause and to go on are taps on one place, and nothing on the screen moves but the two buttons', async () => {
  for (const [width, height] of [[360, 640], [390, 844], [844, 390], [667, 375], [768, 1024], [1200, 608], [1440, 900]]) {
    const { context, page, trouble } = await openFixture(width, height, 'light');
    try {
      const { hits, moved, main, room, back } = await page.evaluate(() => {
        const { model } = window.fixture;
        const play = (state, message = '') => window.fixture.show({ ...model, practice: { ...model.practice, state, message } });
        const box = (selector) => document.querySelector(selector).getBoundingClientRect();
        const middle = ({ left, right, top, bottom }) => [(left + right) / 2, (top + bottom) / 2];
        const hit = (point) => {
          const button = document.elementFromPoint(...point).closest('button');
          return button ? button.getAttribute('aria-label') : 'nothing';
        };
        // Everything that shows, but the two buttons and the words of the sign, and where it is.
        const places = () => [...document.querySelectorAll('.view-practice *')]
          .filter((el) => !el.closest('.sg-pause, .sg-main, .sg-sign') && el.getClientRects().length > 0)
          .map((el) => {
            const { x, y, width: w, height: h } = el.getBoundingClientRect();
            return `${el.tagName} ${(el.getAttribute('class') || '').split(' ')[0]} ${[x, y, w, h].map((value) => value.toFixed(1))}`;
          });
        play('playing');
        const before = places();
        const [pause, played] = [box('.sg-pause'), box('.sg-main')];
        const points = [middle(pause), middle(played)];
        const out = { hits: [points.map(hit)] };
        play('paused', 'Paused. Nothing is counted.');
        const now = places();
        out.hits.push(points.map(hit));
        const shown = box('.sg-main');
        Object.assign(out, {
          main: [shown.left, shown.top, shown.right, shown.bottom],
          room: [Math.min(pause.left, played.left), Math.min(pause.top, played.top), Math.max(pause.right, played.right),
            Math.max(pause.bottom, played.bottom)],
          moved: before.filter((one) => !now.includes(one)).concat(now.filter((one) => !before.includes(one))),
        });
        play('playing');
        out.hits.push(points.map(hit));
        out.back = String(places()) === String(before);
        return out;
      });
      const where = `${width}x${height}`;
      assert.deepEqual(hits, [['Pause', 'I played it'], ['Continue', 'Continue'], ['Pause', 'I played it']], where);
      assert.deepEqual(main, room, `${where}: Continue has the room of both`);
      assert.deepEqual(moved, [], `${where}: what moves when play is paused`);
      assert.ok(back, `${where}: and all is where it was when play goes on`);
      assert.deepEqual(trouble.errors.filter((error) => /view-sign/.test(error)), []);
    } finally {
      await context.close();
    }
  }
});

test('in the browser: a second that passes in a replay changes the text of its clock, and nothing moves from the first to the last', async () => {
  for (const [width, height] of [[320, 568], [390, 844], [740, 360], [1280, 720]]) {
    const { context, page } = await openFixture(width, height, 'light', 'replay:playing');
    try {
      const found = await page.evaluate(() => {
        const { model, show } = window.fixture;
        const begun = new Date(2026, 11, 19, 18, 42).getTime();
        const practice = document.querySelector('.view-practice');
        // Everything that shows, and where it is; of the clock where it stands and where its first figure is.
        const places = () => [...practice.querySelectorAll('*')].filter((el) => el.getClientRects().length > 0).map((el) => {
          const { x, y, width: w, height: h } = el.getBoundingClientRect();
          const isText = el.matches('.sg-tempo > *');
          return `${el.tagName} ${el.getAttribute('class')} ${(isText ? [x] : [x, y, w, h]).map((px) => px.toFixed(1))}`;
        });
        const out = {};
        for (const [name, replay] of Object.entries({
          'the last pass': { seconds: 84 }, 'one of the list': { seconds: 84, begun }, 'an hour of it': { seconds: 4200 },
        })) {
          const at = (second) => show({ ...model, replay: { ...model.replay, ...replay, at: second } });
          at(0);
          const before = places();
          const moved = new Set();
          const changes = new MutationObserver(() => {});
          for (const part of practice.querySelectorAll('.part-sign')) {
            changes.observe(part, { subtree: true, childList: true, attributes: true, characterData: true });
          }
          for (const second of [1, 9, 10, 59, 60, replay.seconds - 1, replay.seconds]) {
            at(second);
            places().forEach((one, i) => one !== before[i] && moved.add(one));
          }
          const changed = changes.takeRecords().filter(({ type, target }) => type !== 'childList' || !target.closest('.sg-tempo'));
          changes.disconnect();
          const clock = document.querySelector('.sg-tempo');
          out[name] = { shows: clock.getClientRects().length > 0, moved: [...moved], changed: changed.map(({ target }) => target.outerHTML) };
        }
        return out;
      });
      for (const [name, one] of Object.entries(found)) {
        assert.deepEqual(one, { shows: true, moved: [], changed: [] }, `${width}x${height}: ${name}`);
      }
    } finally {
      await context.close();
    }
  }
});

test('in the browser: in a narrow row a replay gives up the length of the clock, then the mark, then the clock, and never its word', async () => {
  const WAYS = ['mark and long clock', 'mark and short clock', 'short clock', 'mark', 'nothing'];
  const seen = new Set();
  for (const [width, height] of [[320, 568], [360, 640], [390, 844], [740, 360], [1024, 768], [1280, 720]]) {
    const { context, page } = await openFixture(width, height, 'light', 'replay:playing');
    try {
      const { states, told, hours } = await page.evaluate(() => {
        const { model, show } = window.fixture;
        const begun = new Date(2026, 11, 19, 18, 42).getTime();
        const at = (state, day, message = '', seconds = 84) => {
          show({ ...model, practice: { ...model.practice, state, message }, replay: { ...model.replay, begun: day, seconds } });
          const [word, clock] = ['.sg-word', '.sg-tempo'].map((one) => document.querySelector(one));
          const label = word.querySelector('.lbl');
          const form = clock.hidden ? '' : clock.querySelector('.lbl').textContent.includes(' of ') ? 'long clock' : 'short clock';
          return {
            way: [word.querySelector('svg') ? 'mark' : '', form].filter(Boolean).join(' and ') || 'nothing',
            cut: label.scrollWidth > Math.ceil(label.getBoundingClientRect().width) || word.scrollWidth > word.clientWidth + 1,
            reads: label.textContent.replace(/\s/g, ' '),
          };
        };
        // From the shortest word to the widest: that in a box has an edge and air of its own.
        return {
          states: [at('playing', 0), at('paused', 0), at('playing', begun), at('paused', begun)],
          told: at('playing', begun, 'That one is done. Here is the next.'),
          hours: at('paused', begun, '', 4200),
        };
      });
      const where = `${width}x${height}: ${states.map(({ way }) => way).join(', ')}`;
      assert.deepEqual(states.map(({ reads }) => reads), ['Replay', 'Replay', 'Replay \u00b7 19 Dec', 'Replay \u00b7 19 Dec'], where);
      assert.ok([...states, told, hours].every(({ cut }) => !cut), `the word is whole at ${where}`);
      const ranks = [...states, hours].map(({ way }) => WAYS.indexOf(way));
      assert.deepEqual(ranks, [...ranks].sort(), `what is wider never shows more at ${where}, ${hours.way}`);
      for (const { way } of [...states, hours]) seen.add(way);
      if (width >= 1000) assert.deepEqual(new Set(ranks.slice(0, 4)), new Set([0]), `all of it has room at ${where}`);
      // In the sign of one line the message has its share of the row; in the others it has a line of its own.
      if (width === 740) assert.deepEqual([states[2].way, told.way], WAYS.slice(0, 2), where);
      else assert.equal(told.way, states[2].way, where);
    } finally {
      await context.close();
    }
  }
  assert.deepEqual([...seen].sort(), WAYS.slice(0, 4).sort(), 'each of the ways is come to at one of these sizes');
});

test('in the browser: the big button of a replay has all of its words or none, clear of its edge, and Done its ring clear of the word', async () => {
  const worded = [];
  const sizes = [
    [320, 568], [360, 640], [390, 844], [740, 360], [844, 390], [880, 430], [900, 430], [932, 430], [768, 1024], [1024, 768], [1280, 720],
  ];
  for (const [width, height] of sizes) {
    const { context, page } = await openFixture(width, height, 'light', 'replay:playing');
    try {
      await page.keyboard.press('Tab');
      const { words, air, mark, ring } = await page.evaluate(() => {
        const { model, show } = window.fixture;
        const main = document.querySelector('.sg-main');
        const box = (el) => el.getBoundingClientRect();
        const out = { words: [], air: [], mark: 0 };
        for (const state of ['playing', 'paused', 'finished']) {
          show({ ...model, practice: { ...model.practice, state } });
          const lines = [...main.querySelectorAll('.lbl')];
          out.words.push(lines.map((line) => line.textContent).join(' '));
          out.air.push(...lines.flatMap((line) => [box(line).left - box(main).left, box(main).right - box(line).right]));
          out.mark = lines.length ? 0 : box(main.querySelector('svg')).width;
        }
        // From the edge of Done to where its ring ends, and to where its word begins.
        const done = document.querySelector('.sg-done');
        done.focus();
        const { outlineStyle, outlineOffset } = getComputedStyle(done); // the ring lies within the offset, towards the edge
        const word = box(done.querySelector('.lbl'));
        out.ring = {
          style: outlineStyle, ends: -parseFloat(outlineOffset),
          word: Math.min(word.left - box(done).left, box(done).right - word.right),
        };
        return out;
      });
      const where = `${width}x${height}: ${JSON.stringify({ words, air, mark, ring })}`;
      if (words.some(Boolean)) {
        assert.deepEqual(words, ['Pause', 'Continue', 'Play again'], where);
        assert.ok(air.every((px) => px >= 8), where);
        worded.push(width);
      } else {
        assert.ok(mark >= 28, `the mark is larger where it stands alone: ${where}`);
      }
      assert.equal(ring.style, 'solid', where);
      assert.ok(ring.word >= ring.ends, where);
    } finally {
      await context.close();
    }
  }
  assert.ok(worded.includes(768) && worded.includes(1024) && worded.includes(1280) && !worded.includes(390), `with words: ${worded}`);
});

test('in the browser: called by other names the keys heard have them at once, and whoever is on the song map stays there', async () => {
  const { context, page, trouble } = await openFixture(1024, 768, 'light', 'sign:hears-three');
  try {
    const out = await page.evaluate(() => {
      const { model } = window.fixture;
      const heard = () => [...document.querySelectorAll('.part-sign-line .sg-live .sg-chip:not([hidden]) svg')]
        .map((name) => name.getAttribute('aria-label'));
      const sections = () => [...document.querySelectorAll('.part-sign-place .sg-sec')];
      const call = (settings) => window.fixture.show({ ...model, settings: { ...model.settings, ...settings } });
      const map = sections();
      const seen = [heard()];
      map[4].focus();
      const same = [];
      for (const settings of [{ names: 'solfege' }, { names: 'solfege', chordNames: false }, { names: 'letters' }]) {
        call(settings);
        seen.push(heard());
        same.push(document.activeElement === map[4] && String(sections().map((one) => map.indexOf(one))) === String(map.map((_, i) => i)));
      }
      const current = map.findIndex((one) => one.classList.contains('cur'));
      return { seen, same, current, marked: map.filter((one) => one.matches('.cur[aria-current="true"]')).length };
    });
    const [letters, syllables] = [['A flat', 'D flat'], ['La flat', 'Re flat']];
    assert.deepEqual(out, { seen: [letters, syllables, syllables, letters], same: [true, true, true], current: 0, marked: 1 });
    assert.deepEqual(trouble.errors.filter((error) => /view-sign/.test(error)), []);
  } finally {
    await context.close();
  }
});

// RUNS IN THE PAGE. A strike that was not sure at every fourth step with more than one key, all of them heard but the highest.
// Returns how many chords that were, at how many the keys heard are named and the tries counted, whether the first of four keys
// is (step 8: A flat, B and D flat are named), the steps at which the names are not there although the row would hold them in the
// place of the level if everything stood closer, and those at which it stands closer without need. (It is planned with widths that
// are rounded up: a few px do not count.)
const namedAfterUnsure = async ({ names }) => {
  const { nameSvg } = await import('../view-glyphs.js');
  const fx = window.fixture;
  const { chart } = fx.model;
  const row = document.querySelector('.part-sign-line .sg-top');
  const [chips, meter, pips] = ['.sg-chips', '.sg-meter', '.sg-pips'].map((selector) => row.querySelector(selector));
  const out = { chords: 0, named: 0, withLevel: 0, tries: 0, first: false, room: [], needless: [] };
  // px the row takes with so much between two things and between two names
  const takes = (gap, chipGap) => [...row.children].filter((el) => el.getClientRects().length > 0).reduce((sum, el) => {
    const parts = el === chips ? [...chips.children] : [el];
    return sum + gap + parts.reduce((all, part) => all + chipGap + part.getBoundingClientRect().width, -chipGap);
  }, -gap);
  for (const { index, notes } of chart.steps) {
    const keys = [...new Set(notes.map((note) => note.midi))].sort((a, b) => a - b);
    if (index % 4 || keys.length < 2) continue;
    const verdict = { kind: 'unsure', have: keys.slice(0, -1), missing: keys.slice(-1), tries: 1 };
    fx.show({
      ...fx.model, settings: { ...fx.model.settings, names },
      practice: fx.tools.practice(chart, { step: index, marks: { [index]: { unclear: 1 } }, verdict, message: 'One not heard. Again?' }),
    });
    out.chords += 1;
    if (!pips.hidden) out.tries += 1;
    if (!chips.hidden && chips.querySelectorAll('.sg-chip').length === verdict.have.length) {
      out.named += 1;
      if (index === 8 && keys.length === 4) out.first = true;
      if (!meter.hidden) out.withLevel += 1;
      const [first, second] = [...chips.children].map((el) => el.getBoundingClientRect());
      if (second.left - first.right < 4.9 && takes(9, 5) < row.clientWidth - 6) out.needless.push(index);
      continue;
    }
    const was = meter.hidden;
    chips.innerHTML = verdict.have.map((midi) => `<span class="sg-chip have">${nameSvg(fx.display.names[midi])}</span>`).join('')
      + '<span class="sg-pending"><i class="sg-sq"></i></span>';
    chips.hidden = false;
    meter.hidden = true;
    if (takes(6, 4) < row.clientWidth - 6) out.room.push(index);
    chips.innerHTML = '';
    chips.hidden = true;
    meter.hidden = was;
  }
  return out;
};

test('in the browser: after a strike that was not sure the keys heard are named wherever the row has room for them', async (t) => {
  // Where the message has a line of its own. (On a sign of one line it shares the row, and comes first.)
  for (const [width, height] of [[390, 844], [768, 1024], [1024, 768], [1200, 608], [1024, 1366], [1440, 900]]) {
    const { context, page, trouble } = await openFixture(width, height, 'light');
    try {
      for (const names of ['letters', 'solfege']) {
        const where = `${width}x${height} in ${names}`;
        const { chords, named, withLevel, tries, first, room, needless } = await page.evaluate(namedAfterUnsure, { names });
        t.diagnostic(`${where}: named at ${named} of ${chords} chords, at ${withLevel} of them beside the level`);
        assert.ok(chords > 60, where);
        assert.deepEqual(room, [], `${where}: steps at which the names have room and are not there`);
        assert.deepEqual(needless, [], `${where}: steps at which the row stands closer without need`);
        assert.equal(tries, chords, `${where}: the tries are counted beside them`);
        if (width >= 768 && height < 1100) assert.ok(first && named > chords * 0.6, `${where}: ${named} of ${chords}, ${first}`);
      }
      assert.deepEqual(trouble.errors.filter((error) => /view-sign/.test(error)), []);
    } finally {
      await context.close();
    }
  }
});

test('in the browser: play-along says early, late or missed for about a second, and nothing of a step in time', async () => {
  const { context, page, trouble } = await openFixture(390, 844, 'light', 'along');
  try {
    const out = await page.evaluate(async () => {
      const { model } = window.fixture;
      const word = () => document.querySelector('.part-sign-line .sg-word .lbl').textContent;
      // Each step is passed by an advance of its own, as the controller tells it: a new object, or none after a new start.
      const pass = (status, { mode = 'along', source = 'mic' } = {}) => {
        const lastAdvance = status ? { step: model.practice.step - 1, status } : null;
        window.fixture.show({
          ...model, settings: { ...model.settings, mode }, input: { ...model.input, source }, practice: { ...model.practice, lastAdvance },
        });
        return word();
      };
      const quiet = word();
      const stays = async () => {
        const from = performance.now();
        while (word() !== quiet && performance.now() - from < 10000) await new Promise((done) => setTimeout(done, 20));
        return performance.now() - from;
      };
      const seen = { quiet, early: pass('early') };
      seen.time = await stays();
      Object.assign(seen, { late: pass('late'), thenHit: pass('hit'), thenMissed: pass('miss') });
      Object.assign(seen, { again: pass(null), hit: pass('hit'), midi: pass('miss', { source: 'midi' }) });
      Object.assign(seen, { follow: pass('hit', { mode: 'follow' }), lateInFollow: pass('late', { mode: 'follow' }) });
      return seen;
    });
    const { time, ...words } = out;
    assert.deepEqual(words, {
      quiet: 'Listening', early: 'Early', late: 'Late', thenHit: 'Late', thenMissed: 'Not heard', again: 'Listening', hit: 'Listening',
      midi: 'Missed',
      follow: 'Listening', lateInFollow: 'Listening',
    }, 'a step in time leaves the word before it its while, a new start and another mode end it');
    assert.ok(time > 700 && time < 6000, `the word stayed ${Math.round(time)} ms`);
    assert.deepEqual(trouble.errors.filter((error) => /view-sign/.test(error)), []);
  } finally {
    await context.close();
  }
});

test('in the browser: the name of a part keeps the accents of its capitals, though a longer one would be cut', async () => {
  for (const [width, height] of [[390, 844], [740, 360]]) {
    const { context, page } = await openFixture(width, height, 'light');
    try {
      await page.evaluate((name) => {
        const { show, tools } = window.fixture;
        const chart = tools.divided([[name, 1], ['Trio', 40]]);
        show(tools.model({ chart, practice: tools.practice(chart, { step: 10 }) }));
      }, ACCENTED);
      assert.deepEqual(await cutAway(page, '.part-sign-place .sg-name .lbl'), { whole: [ACCENTED], cut: [] }, `${width}x${height}`);
    } finally {
      await context.close();
    }
  }
});

test('in the browser: the menu button opens the menu', async () => {
  const { context, page } = await openFixture(390, 844, 'light');
  try {
    await page.locator('.part-sign-controls .sg-menu').click();
    const sent = await page.evaluate(() => window.fixture.actions.filter((action) => action.type === 'menu'));
    assert.deepEqual(sent, [{ type: 'menu', open: true }]);
    assert.equal(await page.evaluate(() => document.querySelector('.part-sign-controls .sg-menu').getAttribute('aria-haspopup')), 'dialog');
  } finally {
    await context.close();
  }
});

test('in the browser: whatever fills a button, the keyboard\'s focus is two whole rings in it, one of paper and one of ink', async () => {
  for (const theme of ['light', 'dark']) {
    const { context, page } = await openFixture(1024, 2400, theme, 'glyphs'); // the specimen sheet has a button of every kind
    try {
      await page.keyboard.press('Tab');
      const buttons = page.locator('.specimen .btn:enabled');
      const count = await buttons.count();
      assert.equal(count, 4);
      for (let i = 0; i < count; i++) {
        await buttons.nth(i).focus();
        const at = await buttons.nth(i).boundingBox();
        const png = await page.screenshot({ clip: { x: Math.round(at.x) + 20, y: Math.round(at.y), width: 1, height: 14 } });
        const { colours, paper, ink, name } = await page.evaluate(async (data) => {
          const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
          const canvas = new OffscreenCanvas(1, image.height).getContext('2d');
          canvas.drawImage(image, 0, 0);
          const pixels = canvas.getImageData(0, 0, 1, image.height).data;
          const hex = (from) =>
            `#${[...pixels.slice(from, from + 3)].map((value) => value.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
          const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
          return {
            colours: Array.from({ length: image.height }, (none, y) => hex(4 * y)), paper: token('--focus-gap'), ink: token('--focus'),
            name: document.activeElement.textContent,
          };
        }, png.toString('base64'));
        // From its edge inwards: the border of 3 px, the two rings, and then what it is filled with.
        assert.deepEqual(
          colours.slice(3, 11), [...Array(4).fill(paper), ...Array(4).fill(ink)], `${theme}, '${name}': ${colours.join(' ')}`,
        );
      }
    } finally {
      await context.close();
    }
  }
});

/**
 * Runs in the page: the part by itself, in four blocks of its own that lie where the view's do, driven as the
 * view drives it, with everything it could reach for being counted.
 */
async function aloneInPage({ steps }) {
  const { createSign } = await import('../view-sign.js');
  const { display, model, view } = window.fixture;
  const layout = view.layout();
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${layout.width || innerWidth}px;height:${innerHeight}px;visibility:hidden`;
  document.body.append(host);
  const roots = {};
  for (const [name, cls] of [
    ['place', 'part-sign-place'], ['sign', 'part-sign-line'], ['controls', 'part-sign-controls'], ['count', 'part-sign-count'],
  ]) {
    const rect = layout[name === 'sign' ? 'sign' : name];
    const el = document.createElement('div');
    el.className = `part part-sign ${cls}`;
    el.style.cssText = `--x:${rect.x}px;--y:${rect.y}px;--w:${rect.w}px;--h:${rect.h}px`;
    host.append(el);
    roots[name] = el;
  }
  const styles = Object.fromEntries(Object.entries(roots).map(([name, el]) => [name, el.getAttribute('style')]));

  // ---- what the part must never reach for
  const counts = { reads: 0, listeners: 0, focus: 0, timers: new Set(), timersMade: 0 };
  const proto = HTMLElement.prototype;
  const restore = [];
  const countGetter = (owner, name) => {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name);
    if (!descriptor || !descriptor.get) return;
    Object.defineProperty(owner, name, { ...descriptor, get() { counts.reads += 1; return descriptor.get.call(this); } });
    restore.push(() => Object.defineProperty(owner, name, descriptor));
  };
  for (const name of ['offsetWidth', 'offsetHeight', 'offsetLeft', 'offsetTop']) countGetter(proto, name);
  for (const name of ['clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight']) countGetter(Element.prototype, name);
  const wrap = (owner, name, onCall) => {
    const original = owner[name];
    owner[name] = function wrapped(...args) {
      onCall(args);
      return original.apply(this, args);
    };
    restore.push(() => { owner[name] = original; });
    return original;
  };
  wrap(Element.prototype, 'getBoundingClientRect', () => { counts.reads += 1; });
  wrap(Element.prototype, 'getClientRects', () => { counts.reads += 1; });
  wrap(window, 'getComputedStyle', () => { counts.reads += 1; });
  wrap(document, 'addEventListener', () => { counts.listeners += 1; });
  wrap(window, 'addEventListener', () => { counts.listeners += 1; });
  wrap(proto, 'focus', () => { counts.focus += 1; });
  const realSet = window.setTimeout;
  const realClear = window.clearTimeout;
  window.setTimeout = (callback, delay, ...rest) => {
    counts.timersMade += 1;
    const id = realSet(() => {
      counts.timers.delete(id);
      callback(...rest);
    }, delay);
    counts.timers.add(id);
    return id;
  };
  window.clearTimeout = (id) => {
    counts.timers.delete(id);
    realClear(id);
  };
  restore.push(() => { window.setTimeout = realSet; window.clearTimeout = realClear; });

  const out = { problems: [], actions: [] };
  const say = (what) => out.problems.push(what);
  const sign = createSign(roots, { onAction: (action) => out.actions.push(action) });
  const chart = model.chart;
  const section = chart.sections[0];
  const practiceAt = (step, more = {}) => {
    const results = chart.steps.map((_, index) => ({ status: index < step ? 'hit' : 'pending', offset: null, wrong: 0, unclear: 0 }));
    return {
      ...model.practice, revision: step + 1, step, results, range: { from: section.firstStep, to: section.lastStep },
      section: chart.steps[step].section, state: 'playing', countIn: null,
      verdict: { kind: 'waiting', have: [], missing: [], wrong: [], tries: 0, of: 3 },
      lastAdvance: step > 0 ? { step: step - 1, status: 'hit' } : null, message: '', ...more,
    };
  };
  const stateAt = (step, more) => ({ model: { ...model, practice: practiceAt(step, more) }, layout, display, letters: null });

  // ---- the first drawing may measure; after that a step measures nothing
  sign.update(stateAt(0));
  out.firstReads = counts.reads;
  counts.reads = 0;
  const mutations = [];
  const observer = new MutationObserver((records) => mutations.push(...records));
  observer.observe(host, { subtree: true, childList: true, attributes: true, characterData: true });
  const flush = () => mutations.push(...observer.takeRecords());

  const times = [];
  const perStep = [];
  for (let step = 1; step <= steps; step++) {
    const state = stateAt(step);
    const from = performance.now();
    sign.update(state);
    times.push(performance.now() - from);
    flush();
    perStep.push({
      step, bar: chart.steps[step].bar, records: mutations.length,
      added: mutations.reduce((sum, record) => sum + record.addedNodes.length, 0),
      kinds: mutations.map((record) => {
        const target = (record.target.className || record.target.nodeName || '').toString().split(' ')[0];
        return `${target}${record.type === 'attributes' ? `@${record.attributeName}` : `#${record.type}`}`;
      }),
    });
    mutations.length = 0;
  }
  // Nor do a pause and going on.
  const pauseButton = roots.controls.querySelector('.sg-pause');
  out.pauses = [pauseButton.hidden];
  for (const more of [{ state: 'paused', message: 'Paused. Nothing is counted.' }, {}]) {
    sign.update(stateAt(steps, more));
    out.pauses.push(pauseButton.hidden);
  }
  flush();
  mutations.length = 0;
  out.stepReads = counts.reads;
  out.times = times;
  // Within a bar a step changes a handful of things and builds nothing; a new bar changes the number as well.
  const sameBar = perStep.filter((one, index) => index > 0 && one.bar === perStep[index - 1].bar);
  out.mostRecordsInBar = Math.max(...sameBar.map((one) => one.records));
  out.mostAddedInBar = Math.max(...sameBar.map((one) => one.added));
  out.mostRecords = Math.max(...perStep.map((one) => one.records));
  out.worst = perStep.find((one) => one.records === out.mostRecords);

  // ---- the same state again changes nothing at all
  const again = stateAt(steps);
  sign.update(again);
  sign.update({ ...again });
  flush();
  out.recordsForNothing = mutations.length;
  mutations.length = 0;

  // ---- heard(): no measuring, no new elements for the level, names at most four times a second
  counts.reads = 0;
  const hear = (level, ...keys) => sign.heard({ level, notes: keys.map((midi, index) => ({ midi, strength: 1 - index * 0.1 })) });
  hear(-30, 70);
  await new Promise((done) => realSet(done, 300));
  flush();
  mutations.length = 0;
  const begun = performance.now();
  let calls = 0;
  while (performance.now() - begun < 1000) {
    hear(-20 - (calls % 7) * 5, calls % 2 ? 70 : 61, calls % 3 ? 53 : 56);
    calls += 1;
    await new Promise((done) => realSet(done, 25));
  }
  flush();
  const liveBox = roots.sign.querySelector('.sg-live');
  const textChanges = mutations.filter((record) => record.type === 'childList' && liveBox.contains(record.target));
  // One change of the names writes each of the name slots once at most.
  out.heardCalls = calls;
  out.nameWrites = textChanges.length;
  out.heardReads = counts.reads;
  out.heardOutsideSign = mutations.filter((record) => !roots.sign.contains(record.target)).length;
  const kindOf = (record) =>
    `${record.target.className.split(' ')[0]}${record.type === 'attributes' ? `@${record.attributeName}` : `#${record.type}`}`;
  out.heardKinds = [...new Set(mutations.map(kindOf))].sort();
  await new Promise((done) => realSet(done, 300));
  flush();
  mutations.length = 0;

  // ---- the controls send their actions and nothing else
  for (const selector of ['.sg-back', '.sg-pause', '.sg-main', '.sg-menu']) roots.controls.querySelector(selector).click();
  const sectionButton = roots.place.querySelectorAll('.sg-sec')[2];
  if (sectionButton) sectionButton.click();
  const cell = roots.place.querySelectorAll('.sg-cell')[4];
  if (cell) cell.click();
  out.hadMap = Boolean(sectionButton);
  out.hadCells = Boolean(cell);
  out.cellStep = cell ? Number(cell.dataset.step) : -1;

  // ---- nothing of the roots but classes and data- attributes was touched
  for (const [name, el] of Object.entries(roots)) {
    if (el.getAttribute('style') !== styles[name]) {
      say(`the part changed the inline style of the ${name} root`);
    }
  }
  out.listeners = counts.listeners;
  out.focus = counts.focus;

  // ---- destroy(): the blocks are empty, no timer is left, and what comes after does nothing
  hear(-30, 61);
  hear(-30, 70, 49); // a change of names inside the quarter second: a timer is waiting now
  const late = stateAt(steps, { lastAdvance: { step: steps - 1, status: 'late' } }); // and one for the word of a late step
  sign.update({ ...late, model: { ...late.model, settings: { ...model.settings, mode: 'along' } } });
  out.timersBefore = counts.timers.size;
  sign.destroy();
  out.timersAfter = counts.timers.size;
  const classOf = { place: 'part-sign-place', sign: 'part-sign-line', controls: 'part-sign-controls', count: 'part-sign-count' };
  for (const [name, el] of Object.entries(roots)) {
    if (el.childNodes.length) say(`destroy() left ${el.childNodes.length} nodes in the ${name} root`);
    if (Object.keys(el.dataset).length) say(`destroy() left data attributes on the ${name} root`);
    if (el.className !== `part part-sign ${classOf[name]}`) say(`destroy() left classes on the ${name} root`);
  }
  try {
    sign.update(stateAt(3));
    hear(-20, 70);
    sign.destroy();
  } catch (error) {
    say(`after destroy(): ${error.message}`);
  }
  if (Object.values(roots).some((el) => el.childNodes.length)) say('update() after destroy() drew something');
  await new Promise((done) => realSet(done, 320));
  out.timersLater = counts.timers.size;

  observer.disconnect();
  for (const undo of restore.reverse()) undo();
  host.remove();
  return out;
}

test('in the browser, the part by itself: a step is cheap and measures nothing, heard() is light, destroy() leaves nothing', async (t) => {
  for (const [width, height] of [[390, 844], [844, 390]]) {
    const { context, page, trouble } = await openFixture(width, height, 'light');
    try {
      const client = await context.newCDPSession(page);
      await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const out = await page.evaluate(aloneInPage, { steps: 60 });
      await client.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      const sorted = [...out.times].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      t.diagnostic(
        `${width}x${height}: an update of the sign at 4x CPU slow-down: median ${median.toFixed(2)} ms, 90th percentile `
          + `${sorted[Math.floor(sorted.length * 0.9)].toFixed(2)} ms, worst ${sorted[sorted.length - 1].toFixed(2)} ms; ${out.firstReads} `
          + `reads of the layout on the first drawing, ${out.stepReads} in ${out.times.length} steps; at most ${out.mostRecordsInBar} `
          + `changes for a step inside a bar, ${out.mostRecords} for any step; heard() ${out.heardCalls} times in a second: `
          + `${out.nameWrites} writes of names; touched ${out.heardKinds.join(', ')}`,
      );
      assert.deepEqual(out.problems, []);
      assert.ok(out.firstReads > 0, 'the labels are measured once');
      assert.deepEqual(out.pauses, [false, true, false], 'Pause shows while play is on');
      assert.equal(out.stepReads, 0, 'a step measures nothing');
      assert.ok(median < 4, `a step of the sign costs ${median.toFixed(2)} ms at 4x slow-down`);
      assert.ok(out.mostRecordsInBar <= 8, `a step inside a bar changes ${out.mostRecordsInBar} things`);
      assert.equal(out.mostAddedInBar, 0, 'a step inside a bar builds nothing');
      assert.ok(out.mostRecords <= 16, `no step changes more than a few things (${out.mostRecords}: ${JSON.stringify(out.worst)})`);
      assert.equal(out.recordsForNothing, 0, 'the same state again changes nothing');
      assert.equal(out.heardReads, 0, 'heard() measures nothing');
      assert.equal(out.heardOutsideSign, 0, 'heard() touches the listening sign only');
      assert.ok(out.heardCalls >= 20, `heard() was called ${out.heardCalls} times in the second`);
      // Four changes a second at most, each writing up to three name slots.
      assert.ok(out.nameWrites <= 5 * 3, `the names after the live word were written ${out.nameWrites} times in a second`);
      // Classes of the meter's segments and of the row, the size of the lamp's core, the names after the live word.
      const allowed = /^(sg-core@style|@class|on@class|hot@class|sg-top@class|sg-chip@hidden|sg-chip#childList)$/;
      for (const kind of out.heardKinds) assert.match(kind, allowed, `heard() changed ${kind}`);
      assert.equal(out.listeners, 0, 'the part listens on neither document nor window');
      assert.equal(out.focus, 0, 'the part never sets the focus');
      assert.ok(out.hadMap && out.hadCells);
      assert.deepEqual(out.actions, [
        { type: 'back' }, { type: 'pause' }, { type: 'main' }, { type: 'menu', open: true }, { type: 'section', index: 2 },
        { type: 'seek', step: out.cellStep },
      ]);
      assert.equal(
        out.timersBefore, 2, 'a change of names inside the quarter second waits on one timer, the word of a late step on another',
      );
      assert.equal(out.timersAfter, 0, 'destroy() stops them');
      assert.equal(out.timersLater, 0);
      assert.deepEqual(trouble.errors.filter((error) => /view-sign/.test(error)), []);
    } finally {
      await context.close();
    }
  }
});
