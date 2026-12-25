// Hand-written Models for the fixture page (tests/views.html): every state the view has to draw, each built on
// the real chart of the song, so that a part can be looked at and tested without the controller, a microphone
// or a piano.
//
// A fixture is `{ model, heard?, songTime? }`: the Model handed to view.render(), then (optionally) one
// `heard({ level, notes })` and one `frame({ songTime })`, so that lamps and the running strip have something to
// show. The fixture `glyphs` is `{ draw(root) }` instead: it is a specimen sheet, not a state of the app.
//
// HOW AN OWNER ADDS FIXTURES WITHOUT TOUCHING THIS FILE
// Put a file `tests/fixtures/models-<owner>.js` next to this one (owner: strip, keys, sign, pages) that exports
//
//     export function fixtures(tools) { return { 'wide-chord': { model: tools.model({ ... }) } }; }
//
// and open `tests/views.html?fixture=<owner>:wide-chord` (the shots tool takes the same name). `tools` is what
// fixtureTools() returns below: the song, its charts, and the builders this file uses itself.
//
// The Models here follow ui-build.md 1.2 and pass the controller's own checker (tests/fixtures/fake-view.js
// checkModel). The sentences are the controller's (words.js, mic.js) as they stood when this was written; they
// are copied, not imported, so that a fixture never changes under a part's test.

import { buildChart } from '../../chart.js';
import { describeError } from '../../mic.js';
import { decodeSong } from '../../song.js';
import { keyPrefersFlats, noteName } from '../../theory.js';
import { rehearsalLetter } from '../../view-data.js';
import { chordHtml, glyphList, iconSvg, lettering, nameSvg, STATUS_ICON, textHtml } from '../../view-glyphs.js';
import { retryHint } from '../../words.js';

/** The error codes of mic.js (describeError), each of which has a fixture `trouble-<code>`. */
export const MIC_ERROR_CODES = Object.freeze([
  'insecure-context', 'unsupported', 'permission-denied', 'blocked-by-embedder', 'no-microphone', 'microphone-busy', 'context-failed',
  'engine-failed', 'device-lost', 'unknown',
]);

/** Every fixture of this file, in the order the index of tests/views.html lists them. */
export const FIXTURE_NAMES = Object.freeze([
  'follow-chord', 'follow-melody', 'building', 'wrong', 'unsure', 'moved-on', 'paused', 'count-in', 'along', 'listen',
  'right-hand-only', 'left-hand-only', 'bridge', 'last-step', 'finished', 'screen-keys', 'sharps', 'notice',
  'start', 'start-returning', 'soundcheck', 'soundcheck-finished',
  ...MIC_ERROR_CODES.map((code) => `trouble-${code}`),
  'trouble-engine-failed-stopped', 'trouble-device-lost-ended', 'trouble-no-midi', 'trouble-midi-refused', 'trouble-midi-unsupported',
  'summary', 'summary-along', 'summary-end-of-song', 'menu', 'menu-import-error', 'loading', 'failed', 'glyphs',
]);

const SETTINGS = Object.freeze({
  mode: 'follow', hands: 'both', input: 'mic', tempo: 1, through: false, loop: false, octaves: false, autoAdvance: 3, accompany: false,
  headphones: false, clicks: true, keySounds: true, transpose: 0, theme: 'auto',
});
const NO_SONG = Object.freeze({ id: '', title: '', artist: '', keyName: '', bpm: 0, builtIn: true });
const NOT_RETRYABLE = ['insecure-context', 'unsupported', 'blocked-by-embedder', 'midi-unsupported'];
const CONFIRMED = ['hit', 'early', 'late'];
const FLAT = '\u266d';
const SHARP = '\u266f';

/**
 * The song, its charts and the builders of Models, for this file and for the owners' fixture files.
 *
 * @param {object} songJson  the parsed song file (songs/where-is-my-husband.json)
 * @returns {object} tools:
 *   - `song`: the decoded Song.
 *   - `chart(hands = 'both', transpose = 0)`: the Chart (chart.js buildChart), the same object for the same
 *     arguments, so that Models share it as the controller's do.
 *   - `stepIn(chart, bar, nth = 0)`: the index of the nth step of a bar.
 *   - `keyLabel(chart, midi)`: 'B♭', as the controller writes a key in a sentence.
 *   - `model(overrides)`: a whole Model. Without overrides: the practice screen, microphone listening, default
 *     settings, nothing else. `overrides.settings` is merged into the defaults and decides the chart (hands,
 *     transpose) unless `overrides.chart` is given; `theme` follows `settings.theme`.
 *   - `practice(chart, options)`: a Practice. `options.step` (required); `state` ('playing'); `range` (the step's
 *     section); `played` ('hit': the status of every step of the stretch before `step`; 'pending' for none);
 *     `marks` ({ [step]: status | { status, offset, wrong, unclear } }: what differs); `verdict` (merged over
 *     { kind: 'waiting' while playing or counting in, else 'none' }); `lastAdvance` (the step before, when it was
 *     played); `message` (''); `countIn` (null); `autoAdvance` (3); `finished` (false: true puts the step past
 *     the end).
 *   - `input(source = 'mic', status = 'listening', more)`: Model.input.
 *   - `menu(chart, practice, overrides)`: a Menu with the chart's sections.
 *   - `summary(chart, practice, more)`: a SummaryView of the practice's stretch, counted from its results, with
 *     `more.timed`, `more.title`, `more.next`, `more.best`.
 *   - `trouble(error, kind = 'mic', midiAvailable = true)`: a Trouble from { code, message, hint, detail }.
 */
export function fixtureTools(songJson) {
  const song = decodeSong(songJson);
  const charts = new Map();
  const chart = (hands = 'both', transpose = 0) => {
    const key = `${hands}|${transpose}`;
    if (!charts.has(key)) charts.set(key, buildChart(song, { hands, transpose }));
    return charts.get(key);
  };
  const flatsOf = (one) => keyPrefersFlats(one.song.key || null);
  const keyLabel = (one, midi) => noteName(midi, { flats: flatsOf(one), octave: false }).replace('b', FLAT).replace('#', SHARP);
  const songInfo = (one) => {
    const key = one.song.key;
    return {
      id: song.id,
      title: song.title,
      artist: `${song.artist}, arranged for piano`,
      keyName: key ? `${key.tonic.replaceAll('b', FLAT).replaceAll('#', SHARP)} ${key.mode === 'minor' ? 'minor' : 'major'}` : '',
      bpm: Math.round(one.song.tempo && one.song.tempo[0] ? one.song.tempo[0].bpm : 120),
      builtIn: true,
    };
  };
  const stepIn = (one, bar, nth = 0) => one.steps.findIndex((step) => step.bar === bar) + nth;
  const input = (source = 'mic', status = 'listening', more = {}) => ({ source, status, warnings: [], device: '', midiAvailable: true, ...more });

  function model(overrides = {}) {
    const settings = { ...SETTINGS, ...(overrides.settings || {}) };
    const one = 'chart' in overrides ? overrides.chart : chart(settings.hands, settings.transpose);
    return {
      screen: 'practice',
      theme: settings.theme,
      song: one ? songInfo(one) : NO_SONG,
      chart: one,
      input: input(),
      start: overrides.screen === 'start' ? { returning: false, place: '' } : null,
      practice: null,
      soundcheck: null,
      summary: null,
      trouble: null,
      failed: null,
      menu: null,
      notice: null,
      ...overrides,
      settings,
    };
  }

  function statsOf(results) {
    const stats = { hits: 0, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0, streak: 0, bestStreak: 0, accuracy: 1 };
    let judged = 0;
    for (const result of results) {
      stats.wrong += result.wrong;
      if (result.status === 'pending') continue;
      judged += 1;
      if (result.status === 'hit') stats.hits += 1;
      else if (result.status === 'miss') stats.misses += 1;
      else stats[result.status] += 1;
      stats.streak = CONFIRMED.includes(result.status) ? stats.streak + 1 : 0;
      stats.bestStreak = Math.max(stats.bestStreak, stats.streak);
    }
    if (judged) stats.accuracy = (stats.hits + stats.early + stats.late) / judged;
    return stats;
  }

  function practice(one, options) {
    const { step, state = 'playing', played = 'hit', marks = {}, message = '', countIn = null, autoAdvance = SETTINGS.autoAdvance, finished = false } = options;
    const section = one.sections[one.steps[Math.min(step, one.steps.length - 1)].section];
    const range = options.range || { from: section.firstStep, to: section.lastStep };
    const results = one.steps.map(() => ({ status: 'pending', offset: null, wrong: 0, unclear: 0 }));
    if (played !== 'pending') for (let i = range.from; i < Math.min(step, range.to + 1); i++) results[i].status = played;
    for (const [index, mark] of Object.entries(marks)) Object.assign(results[index], typeof mark === 'string' ? { status: mark } : mark);
    const before = step - 1;
    const advanced = before >= range.from && results[before].status !== 'pending' ? { step: before, status: results[before].status } : null;
    const moving = state === 'playing' || state === 'countin';
    return {
      revision: step + 1,
      step: finished ? one.steps.length : step,
      results,
      range,
      section: one.steps[finished ? range.to : step].section,
      state: finished ? 'finished' : state,
      countIn,
      verdict: { kind: moving && !finished ? 'waiting' : 'none', have: [], missing: [], wrong: [], tries: 0, of: autoAdvance, ...(options.verdict || {}) },
      lastAdvance: 'lastAdvance' in options ? options.lastAdvance : advanced,
      message,
      stats: statsOf(results),
    };
  }

  function menu(one, play, overrides = {}) {
    const current = play ? play.section : one.steps[0].section;
    const done = [1, 0.86, 0.4, 0.12, 0, 0, 0, 0, 0, 0];
    return {
      sections: one.sections.map((section, index) => ({
        index,
        letter: rehearsalLetter(index),
        name: section.name,
        from: section.firstStep,
        to: section.lastStep,
        bars: Math.max(1, section.firstBar) === section.lastBar ? String(section.lastBar) : `${Math.max(1, section.firstBar)}\u2013${section.lastBar}`,
        done: done[index] || 0,
        current: index === current,
      })),
      importError: '',
      importBusy: false,
      songs: [{ id: song.id, title: song.title, builtIn: true, current: true }],
      tuning: 'The piano is 18 cents flat. Adjusted.',
      version: '1.0',
      storage: '',
      ...overrides,
    };
  }

  // Counts a stretch as the controller does (app.js summarizePass): the marks bar by bar, and up to three hard
  // spots of one or two bars, the costliest first.
  function summary(one, play, { timed = false, title = '', next = null, best = null } = {}) {
    const counts = { confirmed: 0, unconfirmed: 0, moved: 0, missed: 0, early: 0, late: 0, wrong: 0 };
    const tally = (into, mark) => {
      if (CONFIRMED.includes(mark.status)) into.confirmed += 1;
      if (mark.status === 'early') into.early += 1;
      if (mark.status === 'late') into.late += 1;
      if (mark.status === 'unconfirmed') into.unconfirmed += 1;
      if (mark.status === 'skipped') into.moved += 1;
      if (mark.status === 'miss') into.missed += 1;
      into.wrong += mark.wrong;
    };
    const costOf = (mark) => (['skipped', 'unconfirmed', 'miss'].includes(mark.status) ? 2 : ['early', 'late'].includes(mark.status) ? 1 : 0) + mark.wrong;
    const bars = [];
    for (let index = play.range.from; index <= play.range.to; index++) {
      const step = one.steps[index];
      const mark = { step: index, status: play.results[index].status, wrong: play.results[index].wrong };
      tally(counts, mark);
      if (!bars.length || bars[bars.length - 1].bar !== step.bar) bars.push({ bar: step.bar, label: step.bar === 0 ? 'P' : String(step.bar), steps: [] });
      bars[bars.length - 1].steps.push(mark);
    }
    const groups = [];
    bars.forEach((bar, at) => {
      const cost = bar.steps.reduce((sum, mark) => sum + costOf(mark), 0);
      if (!cost) return;
      const last = groups[groups.length - 1];
      if (last && last.to === at - 1 && last.to === last.from) Object.assign(last, { to: at, cost: last.cost + cost });
      else groups.push({ from: at, to: at, cost });
    });
    groups.sort((a, b) => b.cost - a.cost || a.from - b.from);
    const spots = groups.slice(0, 3).map((group) => {
      const marks = bars.slice(group.from, group.to + 1).flatMap((bar) => bar.steps);
      const hard = marks.filter((mark) => costOf(mark) > 0);
      const spot = { confirmed: 0, unconfirmed: 0, moved: 0, missed: 0, early: 0, late: 0, wrong: 0 };
      for (const mark of marks) tally(spot, mark);
      const nameOf = (mark) => {
        const keys = one.steps[mark.step].notes.map((note) => note.midi);
        return keys.slice(0, 4).map((midi) => keyLabel(one, midi)).join('+') + (keys.length > 4 ? '+\u2026' : '');
      };
      const bits = [];
      if (spot.moved) bits.push(`${spot.moved} moved on`);
      if (spot.unconfirmed) bits.push(`${spot.unconfirmed} not confirmed`);
      if (spot.missed) bits.push(`${spot.missed} missed`);
      if (spot.wrong) bits.push(`${spot.wrong} wrong ${spot.wrong === 1 ? 'key' : 'keys'}`);
      if (spot.late) bits.push(`${spot.late} late`);
      if (spot.early) bits.push(`${spot.early} early`);
      return {
        step: hard[0].step,
        bar: one.steps[hard[0].step].bar,
        names: hard.slice(0, 4).map(nameOf).join(' ') + (hard.length > 4 ? ' \u2026' : ''),
        text: bits.slice(0, 2).join(' \u00b7 '),
        from: marks[0].step,
        to: marks[marks.length - 1].step,
      };
    });
    return { title, steps: play.range.to - play.range.from + 1, ...counts, timed, bars, spots, next, best };
  }

  const trouble = (error, kind = 'mic', midiAvailable = true) => ({
    code: error.code,
    message: error.message,
    hint: retryHint(error.hint),
    detail: error.detail,
    canRetry: !NOT_RETRYABLE.includes(error.code),
    ways: (kind === 'midi' ? ['mic', 'keys', 'listen'] : ['midi', 'keys', 'listen']).filter((way) => way !== 'midi' || midiAvailable),
  });

  return { song, chart, stepIn, keyLabel, model, practice, input, menu, summary, trouble };
}

/**
 * The fixtures of this file (FIXTURE_NAMES).
 * @param {object} tools  from fixtureTools()
 * @returns {Record<string, { model: object, heard?: { level: number, notes: Array<{ midi: number, strength: number }> },
 *   songTime?: number } | { draw: (root: HTMLElement) => void }>}
 */
export function fixtures(tools) {
  const { chart, model, practice, input, menu, summary, trouble, stepIn } = tools;
  const both = chart('both');
  const right = chart('right');
  const left = chart('left');
  const last = both.steps.length - 1;
  const whole = { from: 0, to: last };
  const sectionOf = (one, index) => ({ from: one.sections[index].firstStep, to: one.sections[index].lastStep });
  const heard = (level, ...keys) => ({ level, notes: keys.map((midi, index) => ({ midi, strength: Math.max(0.2, 0.9 - 0.2 * index) })) });
  const noInput = input('none', 'off');
  const all = {};

  // ---- follow: the app waits at a step until it hears its keys

  // Bar 2, beat 1: a left-hand triad (D flat, F, A flat) under one right-hand key, after a bar that went well.
  all['follow-chord'] = { model: model({ practice: practice(both, { step: 10 }) }), heard: heard(-34, 82) };
  // Bar 2, beat 3.5: the first of five A flats in a row (the flag carries the count), the chord below held.
  all['follow-melody'] = { model: model({ practice: practice(both, { step: 14 }) }), heard: heard(-30, 82, 49) };
  // Bar 6, beat 1: six keys, three of them heard so far.
  all.building = {
    model: model({ practice: practice(both, { step: 39, verdict: { kind: 'building', have: [49, 53, 56], missing: [61, 65, 70] }, message: 'Three of six keys so far.' }) }),
    heard: heard(-26, 49, 53, 56),
  };
  // Bar 2: A was struck where A flat is wanted.
  all.wrong = {
    model: model({
      practice: practice(both, {
        step: 11,
        marks: { 11: { wrong: 1 } },
        verdict: { kind: 'wrong', wrong: [69] },
        message: `That was A. Play A${FLAT}. It is the black key just to the left.`,
      }),
    }),
    heard: heard(-22, 69),
  };
  // Bar 1, beat 1: three of four keys heard, the low B flat not; one try of three used.
  all.unsure = {
    model: model({
      practice: practice(both, {
        step: 1,
        marks: { 1: { unclear: 1 } },
        verdict: { kind: 'unsure', have: [49, 53, 70], missing: [46], tries: 1 },
        message: `Low B${FLAT} not heard. Again?`,
      }),
    }),
    heard: heard(-29, 70, 53, 49),
  };
  // Bar 3: the chord on beat 1 was marked as played by the player; a step earlier in the stretch was not confirmed.
  all['moved-on'] = {
    model: model({ practice: practice(both, { step: 20, marks: { 12: 'unconfirmed', 19: 'skipped' }, message: 'Marked as played.' }) }),
    heard: heard(-52),
  };
  all.paused = {
    model: model({ practice: practice(both, { step: 25, state: 'paused', message: 'Paused. Nothing is counted.' }) }),
    heard: heard(-58),
  };

  // ---- play-along and listen: the part runs by the clock

  const beat = 60 / 116;
  all['count-in'] = {
    model: model({
      settings: { mode: 'along', tempo: 0.8 },
      practice: practice(both, { step: 32, state: 'countin', countIn: { beat: 3, of: 4, barBeat: 3 }, lastAdvance: null }),
    }),
    songTime: both.steps[32].time - 1.5 * beat,
    heard: heard(-60),
  };
  // Bar 7 at 80 percent: behind lie an early step, a late one and a missed one.
  all.along = {
    model: model({
      settings: { mode: 'along', tempo: 0.8, accompany: true },
      practice: practice(both, {
        step: 46,
        marks: { 40: { status: 'early', offset: -0.09 }, 42: { status: 'late', offset: 0.11 }, 44: 'miss', 45: { status: 'hit', offset: 0.02 } },
      }),
    }),
    songTime: both.steps[46].time - 0.4 * beat,
    heard: heard(-33, 70),
  };
  all.listen = {
    model: model({
      settings: { mode: 'listen' },
      input: noInput,
      practice: practice(both, { step: 120, played: 'pending', verdict: { kind: 'none' } }),
    }),
    songTime: both.steps[120].time + 0.1 * beat,
  };
  all.finished = {
    model: model({
      settings: { mode: 'listen', through: true },
      input: noInput,
      practice: practice(both, { step: last, range: whole, played: 'pending', finished: true, message: 'The end. Play starts it again.' }),
    }),
    songTime: both.duration,
  };

  // ---- one hand, the densest passage, the end

  all['right-hand-only'] = { model: model({ settings: { hands: 'right' }, practice: practice(right, { step: stepIn(right, 2) }) }), heard: heard(-31, 70) };
  all['left-hand-only'] = { model: model({ settings: { hands: 'left' }, practice: practice(left, { step: stepIn(left, 2) }) }), heard: heard(-36, 49, 53) };
  // The bar of the Bridge with the most keys to strike.
  const bridge = both.sections.findIndex((section) => section.name === 'Bridge');
  const load = new Map();
  for (let i = both.sections[bridge].firstStep; i <= both.sections[bridge].lastStep; i++) {
    load.set(both.steps[i].bar, (load.get(both.steps[i].bar) || 0) + both.steps[i].notes.length + 0.01);
  }
  const busiest = [...load].sort((a, b) => b[1] - a[1])[0][0];
  all.bridge = { model: model({ practice: practice(both, { step: stepIn(both, busiest) }) }), heard: heard(-27, 61) };
  all['last-step'] = { model: model({ practice: practice(both, { step: last }) }), heard: heard(-40) };

  // ---- other ways in, other keys, a notice

  // The screen keys as input: the keyboards are played on, and the letter rows of a computer keyboard play too.
  all['screen-keys'] = {
    model: model({ settings: { input: 'keys' }, input: input('keys', 'listening'), practice: practice(both, { step: 10 }) }),
  };
  // A semitone up the song is in B minor: sharps instead of flats on every name.
  all.sharps = {
    model: model({ settings: { transpose: 1 }, practice: practice(chart('both', 1), { step: 10 }) }),
    heard: heard(-33, 83),
  };
  all.notice = {
    model: model({ settings: { loop: true }, practice: practice(both, { step: 0, lastAdvance: null, message: 'Play all five keys.' }), notice: { id: 1, text: 'Round 2: 64 of 71 confirmed.' } }),
  };

  // ---- the pages

  all.start = { model: model({ screen: 'start', input: noInput }) };
  // Someone who was here before: the place they stopped at and their settings came back with them (MIDI keyboard,
  // right hand, play-along at 70 percent).
  all['start-returning'] = {
    model: model({
      screen: 'start',
      input: noInput,
      settings: { input: 'midi', hands: 'right', mode: 'along', tempo: 0.7 },
      start: { returning: true, place: 'Verse 1 \u00b7 Bar 12' },
    }),
  };
  // The four keys the controller asks for in this song, from the bass up: B flat 1, B flat 3, D flat 5, A flat 5.
  all.soundcheck = {
    model: model({
      screen: 'soundcheck',
      soundcheck: {
        keys: [{ midi: 34, state: 'done', tries: 0 }, { midi: 58, state: 'now', tries: 1 }, { midi: 73, state: 'todo', tries: 0 }, { midi: 80, state: 'todo', tries: 0 }],
        level: 'good',
        findings: [{ label: 'Low notes', text: 'Low notes come through.' }],
        devices: [],
        finished: false,
      },
    }),
    heard: heard(-27, 58),
  };
  all['soundcheck-finished'] = {
    model: model({
      screen: 'soundcheck',
      input: input('mic', 'listening', {
        warnings: [{ code: 'processing-on', message: 'Your browser is filtering the microphone for speech. Held notes may fade and be missed. Another browser or microphone may work better.' }],
        device: 'Built-in microphone',
      }),
      soundcheck: {
        keys: [{ midi: 34, state: 'missed', tries: 3 }, { midi: 58, state: 'done', tries: 0 }, { midi: 73, state: 'done', tries: 1 }, { midi: 80, state: 'done', tries: 0 }],
        level: 'quiet',
        findings: [
          { label: 'Level', text: 'The piano arrives quietly. Move the device closer if keys are missed.' },
          { label: 'Tuning', text: '18 cents flat. I have tuned my ear to it.' },
          { label: 'Low notes', text: `Low B${FLAT} was not heard. Move the device nearer the low keys.` },
          { label: 'Microphone', text: 'Your browser is filtering the microphone for speech. Held notes may fade and be missed. Another browser or microphone may work better.' },
        ],
        devices: [{ id: 'default', label: 'Built-in microphone', selected: true }, { id: 'usb-1', label: 'USB audio interface', selected: false }],
        finished: true,
      },
    }),
    heard: heard(-49),
  };

  const troubled = (error, kind = 'mic', midiAvailable = true) => ({
    model: model({ screen: 'trouble', input: input('none', 'off', { midiAvailable }), trouble: trouble(error, kind, midiAvailable) }),
  });
  for (const code of MIC_ERROR_CODES) {
    const cause = code === 'permission-denied' ? 'NotAllowedError: Permission denied' : code === 'unknown' ? 'AbortError: Starting videoinput failed' : '';
    all[`trouble-${code}`] = troubled(describeError(code, cause));
  }
  all['trouble-engine-failed-stopped'] = troubled(describeError('engine-failed', '', 'stopped'));
  all['trouble-device-lost-ended'] = troubled(describeError('device-lost', '', 'ended'));
  // A browser without Web MIDI: the MIDI keyboard is not offered as a way on.
  all['trouble-no-midi'] = troubled(describeError('device-lost'), 'mic', false);
  all['trouble-midi-refused'] = troubled({
    code: 'midi-refused',
    message: 'The MIDI keyboard was not allowed.',
    hint: 'Try again and choose Allow. If nothing asks you, allow MIDI devices for this site in the browser.',
    detail: '',
  }, 'midi');
  all['trouble-midi-unsupported'] = troubled({
    code: 'midi-unsupported',
    message: 'This browser cannot use a MIDI keyboard on this page.',
    hint: 'Chrome, Edge and Firefox can. The microphone and the keys on the screen do without it.',
    detail: '',
  }, 'midi', false);

  // Chorus 1 in follow mode: most of it confirmed, two steps not confirmed, three moved on by the player, wrong
  // keys in bars 2, 6 and 7.
  const chorus = practice(both, {
    step: sectionOf(both, 0).to,
    finished: true,
    range: sectionOf(both, 0),
    played: 'hit',
    marks: {
      [sectionOf(both, 0).to]: 'hit', 11: { status: 'hit', wrong: 2 }, 12: 'unconfirmed', 19: 'skipped', 39: { status: 'unconfirmed', wrong: 1 }, 40: 'skipped',
      46: { status: 'skipped', wrong: 1 }, 47: { status: 'hit', wrong: 1 },
    },
  });
  all.summary = {
    model: model({
      screen: 'summary',
      practice: chorus,
      summary: summary(both, chorus, { title: both.sections[0].name, next: { section: 1, name: both.sections[1].name }, best: { confirmed: 58, steps: 71 } }),
    }),
  };
  // Verse 1 played along at 70 percent: early, late and missed steps.
  const verseRange = sectionOf(both, 1);
  const verseMarks = { [verseRange.to]: 'hit' };
  for (let i = verseRange.from; i <= verseRange.to; i++) {
    const n = i - verseRange.from;
    if (n % 11 === 4) verseMarks[i] = { status: 'early', offset: -0.08 };
    else if (n % 13 === 7) verseMarks[i] = { status: 'late', offset: 0.12 };
    else if (n % 17 === 9 || (n > 60 && n < 66)) verseMarks[i] = 'miss';
  }
  const verse = practice(both, { step: verseRange.to, finished: true, range: verseRange, played: 'hit', marks: verseMarks });
  all['summary-along'] = {
    model: model({
      screen: 'summary',
      settings: { mode: 'along', tempo: 0.7 },
      practice: verse,
      summary: summary(both, verse, { timed: true, title: both.sections[1].name, next: { section: 2, name: both.sections[2].name } }),
    }),
  };
  // The whole song played through: 923 steps on 93 bars, nothing after it.
  const songMarks = { [last]: 'hit' };
  for (let i = 0; i < last; i++) {
    if (i % 37 === 20) songMarks[i] = 'unconfirmed';
    else if (i % 53 === 31) songMarks[i] = 'skipped';
    else if (i % 29 === 3) songMarks[i] = { status: 'hit', wrong: 1 };
  }
  for (let i = 698; i < 713; i += 2) songMarks[i] = { status: 'skipped', wrong: i % 4 === 0 ? 1 : 0 };
  const through = practice(both, { step: last, finished: true, range: whole, played: 'hit', marks: songMarks });
  all['summary-end-of-song'] = {
    model: model({
      screen: 'summary',
      settings: { through: true },
      practice: through,
      summary: summary(both, through, { title: tools.song.title, next: null, best: { confirmed: 801, steps: 923 } }),
    }),
  };

  // The menu over the practice screen; and with a file that could not be used, beside a song imported earlier.
  const under = practice(both, { step: 10, state: 'paused', message: 'Paused. Nothing is counted.' });
  all.menu = { model: model({ practice: under, menu: menu(both, under) }) };
  all['menu-import-error'] = {
    model: model({
      practice: under,
      menu: menu(both, under, {
        importError: 'That is not a MIDI file. Choose a file that ends in .mid or .midi.',
        songs: [{ id: tools.song.id, title: tools.song.title, builtIn: true, current: true }, { id: 'imported', title: 'Prelude in C', builtIn: false, current: false }],
        tuning: '',
        storage: 'This browser keeps nothing for this page. Settings last until the page is closed.',
      }),
    }),
  };

  all.loading = { model: model({ screen: 'loading', chart: null, input: noInput }) };
  all.failed = {
    model: model({ screen: 'failed', chart: null, input: noInput, failed: { message: 'The song could not be loaded.', hint: 'Check the connection, then try again.' } }),
  };

  all.glyphs = { draw: drawGlyphs };
  return all;
}

const SPECIMEN_SIZES = [25, 61, 110]; // the smallest name of the strip, a flag whose capitals are 44 px, a large single flag
const SPECIMEN_CSS = `
.specimen{position:absolute;inset:0;overflow:auto;padding:16px;background:var(--ground);color:var(--ink)}
.specimen h2{margin:18px 0 6px;font:700 15px/1.2 var(--font-body);color:var(--ink-2)}
.specimen .row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px 18px;padding:8px 10px;background:var(--sheet)}
.specimen .row.band{background:var(--band);color:var(--band-ink)}
.specimen .cell{display:flex;align-items:center;justify-content:center}
.specimen .sw{display:grid;grid-template-columns:repeat(6,auto);gap:4px;align-items:center;justify-content:start}
.specimen .sw i{display:flex;align-items:center;justify-content:center;width:64px;height:34px}
.specimen .sw b{display:block;width:30px;height:18px}
.specimen .sw span{font:700 13px/1 var(--font-body);padding:0 8px}
`;

// The specimen sheet: every drawn glyph at three sizes, the label face, the marks, the shared classes and the inks
// on every surface they are used on.
function drawGlyphs(root) {
  const doc = root.ownerDocument;
  const list = glyphList();
  const style = doc.createElement('style');
  style.textContent = SPECIMEN_CSS;
  const sheet = doc.createElement('div');
  sheet.className = 'specimen';
  const section = (title, html, cls = '') => `<h2>${title}</h2><div class="row ${cls}">${html}</div>`;
  const namesAt = (names, size) => names.map((name) => `<span class="cell" style="font-size:${size}px">${nameSvg(name, { size })}</span>`).join('');
  let html = '';
  for (const size of SPECIMEN_SIZES) {
    html += section(`Drawn note names at ${size} px (capitals ${Math.round(size * 0.72)} px): letters, flats, sharps, naturals`,
      namesAt([...list.letters, ...list.flats, ...list.sharps, ...list.naturals], size));
  }
  html += section('The one function, lettering(text, size): a note name is drawn, a chord symbol is set in the label face',
    ['Bb', 'F#', 'C'].map((name) => `<span class="cell">${lettering(name, 61)}</span>`).join('')
      + [`B${FLAT}m`, `D${FLAT}`, 'F/A', `E${FLAT}7`, `F${SHARP}m7${FLAT}5`].map((symbol) => `<span class="cell">${lettering(symbol, 44, { kind: 'chord' })}</span>`).join(''));
  html += section('Chord symbols in the rail (chordHtml) and names in a sentence (textHtml)',
    `<span class="lbl sym" style="--fs:32px">${chordHtml(`B${FLAT}m`)} &nbsp; ${chordHtml(`G${FLAT}/B${FLAT}`)} &nbsp; ${chordHtml(`C${SHARP}7`)}</span>`
      + `<span class="txt">${textHtml(`That was A. Play A${FLAT}. Then F${SHARP}, and C\u266e again.`)}</span>`);
  html += section('The label face at 25, 32 and 48 px', [25, 32, 48].map((size) => `<span class="lbl" style="--fs:${size}px">Chorus 1 · Bar 12 · Listening</span>`).join(''));
  html += section('The same on the band', [25, 32, 48].map((size) => `<span class="lbl" style="--fs:${size}px">Pre-Chorus 2 · 116 BPM</span>`).join(''), 'band');
  const icons = list.icons.map((name) => `<span class="cell" title="${name}">${iconSvg(name)}</span>`).join('');
  html += section(`Marks (iconSvg) at 28 px: ${list.icons.join(', ')}`, icons);
  html += section('The same at 56 px on the band', list.icons.map((name) => `<span class="cell" style="width:56px;height:56px">${iconSvg(name).replace('class="ic"', 'class="ic" style="width:56px;height:56px"')}</span>`).join(''), 'band');
  html += section('What became of a step, by shape (STATUS_ICON)',
    Object.entries(STATUS_ICON).map(([status, name]) => `<span class="cell" style="gap:6px">${iconSvg(name)}<span class="txt">${status}</span></span>`).join(''));
  html += section('Blocks and boxes',
    ['', 'lh', 'rh', 'bad', 'brass'].map((cls) => `<span class="block ${cls}" style="font-size:32px"><span class="lbl" style="--fs:32px">${cls || 'band'} 12</span></span>`).join('')
      + '<span class="boxed" style="font-size:32px"><span class="lbl" style="--fs:32px">A</span></span>');
  html += section('Buttons: plain, main, brass, quiet, pressed, disabled',
    '<button class="btn" type="button"><span class="lbl" style="--fs:28px">Back</span></button>'
      + '<button class="btn main" type="button"><span class="lbl" style="--fs:28px">I played it</span></button>'
      + '<button class="btn brass" type="button"><span class="lbl" style="--fs:28px">Start</span></button>'
      + '<button class="btn quiet" type="button"><span class="lbl" style="--fs:28px">Skip</span></button>'
      + '<button class="btn" type="button" aria-pressed="true"><span class="lbl" style="--fs:28px">Follow</span></button>'
      + '<button class="btn" type="button" disabled><span class="lbl" style="--fs:28px">Next</span></button>');
  const surfaces = ['--ground', '--sheet', '--key-w', '--key-b', '--band', '--felt'];
  const inks = ['--lh', '--rh', '--bad', '--ink', '--ink-2', '--hair', '--lh-text', '--rh-text', '--bad-text', '--brass', '--band-lh', '--band-rh', '--band-bad', '--lamp'];
  html += `<h2>The inks as marks on every surface: ${surfaces.join(', ')}</h2><div class="sw">${inks.map((ink) => surfaces.map((surface) => `<i style="background:var(${surface})" data-ink="${ink}" data-surface="${surface}"><b style="background:var(${ink})"></b></i>`).join('')).join('')}</div>`;
  html += section('Text on its ground', [
    ['--ink', '--sheet'], ['--ink-2', '--sheet'], ['--ink', '--ground'], ['--ink-2', '--ground'], ['--lh-text', '--sheet'], ['--rh-text', '--sheet'], ['--bad-text', '--sheet'],
    ['--band-ink', '--band'], ['--band-2', '--band'], ['--band-lh', '--band'], ['--band-rh', '--band'], ['--band-bad', '--band'], ['--brass', '--band'],
    ['--lh-ink', '--lh'], ['--rh-ink', '--rh'], ['--bad-ink', '--bad'], ['--brass-ink', '--brass'], ['--tint-ink', '--lh-tint'], ['--tint-ink', '--rh-tint'],
  ].map(([ink, ground]) => `<span class="txt" data-text="${ink}" data-on="${ground}" style="color:var(${ink});background:var(${ground});padding:4px 8px">${ink.slice(2)} on ${ground.slice(2)}</span>`).join(''));
  sheet.innerHTML = html;
  root.replaceChildren(style, sheet);
}
