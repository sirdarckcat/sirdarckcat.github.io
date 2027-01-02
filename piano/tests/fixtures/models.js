// Hand-written Models for the fixture page (tests/views.html): every state the view has to draw, each built on
// the chart of a whole song, so that a part can be looked at and tested without the controller, a microphone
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
// The Models here are as model.js describes them and pass the controller's own checker (tests/fixtures/fake-view.js
// checkModel). The sentences are the controller's (words.js, mic.js) as they stood when this was written; they
// are copied, not imported, so that a fixture never changes under a part's test.

import { buildChart } from '../../chart.js';
import { describeError } from '../../mic.js';
import { nameIn, noteName } from '../../theory.js';
import { rehearsalLetter } from '../../view-data.js';
import { chordHtml, iconSvg, ICONS, nameSvg, STATUS_ICON, textHtml } from '../../view-glyphs.js';
import { notesOf } from './models-score.js';
import { singTo } from './verses.js';

/** The error codes of mic.js (describeError), each of which has a fixture `trouble-<code>`. */
export const MIC_ERROR_CODES = Object.freeze([
  'insecure-context', 'unsupported', 'permission-denied', 'blocked-by-embedder', 'no-microphone', 'microphone-busy', 'context-failed',
  'engine-failed', 'device-lost', 'unknown',
]);

/** Those of host.js alone (hostError), which are shown by the fixtures `trouble-claude-…` of models-pages.js. */
export const HOST_ERROR_CODES = Object.freeze(['host-refused', 'host-never', 'host-late']);

/**
 * Other section marks for the song (`divided`, below), whose own parts have short names and at most nine bars each: ten parts, one of
 * them with a name of twelve letters and ten bars, and the last with 18. Each is a name and the bar it begins at.
 */
export const OTHER_PARTS = Object.freeze([
  ['Theme 1', 0], ['Theme 2', 9], ['Middle theme', 15], ['Theme 3', 25], ['Theme 4', 29], ['Interlude', 33], ['Theme 5', 41],
  ['Theme 6', 49], ['Bridge', 53], ['Last theme', 57],
]);

/** Every fixture of this file, in the order the index of tests/views.html lists them. */
export const FIXTURE_NAMES = Object.freeze([
  'follow-chord', 'follow-melody', 'building', 'wrong', 'unsure', 'moved-on', 'paused', 'count-in', 'along', 'listen',
  'right-hand-only', 'left-hand-only', 'bridge', 'last-step', 'finished', 'screen-keys', 'sharps', 'notice',
  'solfege-chord', 'solfege-melody', 'solfege-widest', 'solfege-wrong', 'solfege-paused', 'solfege-along', 'solfege-sharps',
  'no-chord-names', 'solfege-no-chord-names',
  'start', 'start-returning', 'soundcheck', 'soundcheck-finished',
  ...MIC_ERROR_CODES.map((code) => `trouble-${code}`),
  'trouble-engine-failed-stopped', 'trouble-device-lost-ended', 'trouble-no-midi', 'trouble-midi-refused', 'trouble-midi-unsupported',
  'summary', 'summary-along', 'summary-end-of-song', 'menu', 'menu-import-error', 'loading', 'empty', 'glyphs',
]);

const SETTINGS = Object.freeze({
  mode: 'follow', hands: 'both', input: 'mic', tempo: 1, through: false, loop: false, octaves: false, autoAdvance: 3, accompany: false,
  headphones: false, clicks: true, keySounds: true, replay: true, transpose: 0, theme: 'auto', score: 'names', names: 'letters',
  chordNames: true, lyrics: true, fingers: true,
});
// What the page takes for now: 27 December 2026, half past seven in the evening. (Made like this it says the same in every time zone.)
const NOW = new Date(2026, 11, 27, 19, 30).getTime();
const ROOM = 500e6; // bytes the recordings may take
const SECOND = 23e3; // bytes that a second of one takes
const NO_SONG = Object.freeze({ id: '', title: '', keyName: '', bpm: 0, lyrics: false });
const NOT_RETRYABLE = ['insecure-context', 'unsupported', 'blocked-by-embedder', 'midi-unsupported', 'host-never', 'host-late'];
const CONFIRMED = ['hit', 'early', 'late'];
const FILTERED =
  'Your browser is filtering the microphone for speech. Held notes may fade and be missed. Another browser or microphone may work better.';
const FLAT = '\u266d';
const SHARP = '\u266f';
// The chord the controller asks for in this song after the four keys: its first step for both hands, before a strike at it.
const CHECK_CHORD = Object.freeze({
  keys: [[32, 'L'], [44, 'L'], [68, 'R'], [72, 'R'], [75, 'R'], [80, 'R']].map(([midi, hand]) => ({ midi, hand })),
  tries: 0,
  have: [],
  missing: [],
  building: false,
  lost: [],
});

/**
 * A song, its charts and the builders of Models, for this file and for the owners' fixture files. The fixtures are written for
 * The Entertainer (tests/fixtures/song.js): the bars and steps they name are those of that song.
 *
 * @param {import('../../song.js').Song} song
 * @returns {object} tools:
 *   - `song`: the Song.
 *   - `chart(hands = 'both', transpose = 0, sung = false)`: the Chart (chart.js buildChart), the same object for the same
 *     arguments, so that Models share it as the controller's do. `sung`: with words, those of verses.js.
 *   - `divided(parts, { hands = 'both', transpose = 0 })`: the Chart of the song under other section marks: `parts` is
 *     [[name, the bar it begins at], ...], see OTHER_PARTS.
 *   - `rewritten(lines, hands = 'both')`: the Chart of the song with a few bars that are not in it, for what it never comes to.
 *     `lines` is { R: [bar, line], L: [bar, line] }, both or one of them: from that bar on, and for as long as the line lasts, the
 *     hand plays the line (written as notesOf of models-score.js reads it) and nothing else.
 *   - `stepIn(chart, bar, nth = 0)`: the index of the nth step of a bar.
 *   - `keyLabel(chart, midi, names = 'letters')`: 'B♭' or 'Si♭', as the controller writes a key in a sentence.
 *   - `model(overrides)`: a whole Model. Without overrides: the practice screen, microphone listening, default
 *     settings, nothing else. `overrides.settings` is merged into the defaults and decides the chart (hands,
 *     transpose) unless `overrides.chart` is given; `theme` follows `settings.theme`. With `settings.names` 'solfege' the
 *     view draws Do Re Mi; the sentences (`practice.message`) are the caller's to write in the same names.
 *   - `practice(chart, options)`: a Practice. `options.step` (required); `state` ('playing'); `range` (the step's
 *     section); `played` ('hit': the status of every step of the stretch before `step`; 'pending' for none);
 *     `marks` ({ [step]: status | { status, offset, wrong, unclear } }: what differs); `verdict` (merged over
 *     { kind: 'waiting' while playing or counting in, else 'none' }); `lastAdvance` (the step before, when it was
 *     played); `offer` (''); `message` (''); `countIn` (null); `autoAdvance` (3); `finished` (false: true puts the
 *     step past the end).
 *   - `input(source = 'mic', status = 'listening', more)`: Model.input.
 *   - `replay(chart, options)`: a whole Model in which what was played on that chart is heard again. Of the recording: `seconds` (84)
 *     and `at` (12, or all of them where it is over), `input` ('mic': what it was played on), `id` ('' for the pass just played) and
 *     `begun` (0, or for one with an id the time of the last but one of `takes`). `step` (required) and the rest are those of
 *     `practice`, but for two. `state` ('playing', or 'finished' with `finished`) is that of the replay, and changes nothing of what
 *     was made of the step then. `finished`: the stretch (that of the step) had been played to its end by then, its last step too. So
 *     { finished: true, state: 'playing' } is the last chord while it rings, and { state: 'finished' } alone is over where play had
 *     been broken off. `settings`, `menu` and `notice` as for `model`; the hands and the transposition are those of the chart, and
 *     the menu offers the pass just played where that is what is heard.
 *   - `takes(more)`: five recordings of the song (TakeEntry), of four days and in every way of playing, the newest first, as they are
 *     listed at `menu().now`. `more` is merged over every one of them.
 *   - `menu(chart, practice, overrides)`: a Menu with the chart's sections. `now` is 27 December 2026, 19:30. What is not said
 *     otherwise goes by `takes` ([]): the `room` is what those take of them that are kept, and the song on the stand has as many.
 *   - `summary(chart, practice, more)`: a SummaryView of the practice's stretch, counted from its results, with
 *     `more.input` ('mic': what the pass was judged by), `more.timed`, `more.title`, `more.next`, `more.best`, `more.replay` (0),
 *     `more.takes` (0).
 *   - `trouble(error, kind = 'mic', midiAvailable = true)`: a Trouble from { code, message, hint, detail }.
 */
export function fixtureTools(song) {
  const charts = new Map();
  const sungSong = singTo(song);
  const chart = (hands = 'both', transpose = 0, sung = false) => {
    const key = `${hands}|${transpose}|${sung}`;
    if (!charts.has(key)) charts.set(key, buildChart(sung ? sungSong : song, { hands, transpose }));
    return charts.get(key);
  };
  const signed = (name) => name.replaceAll('b', FLAT).replaceAll('#', SHARP);
  const keyLabel = (one, midi, names = 'letters') => signed(noteName(midi, { key: one.song.key || null, names, octave: false }));
  const songInfo = (one, names) => {
    const key = one.song.key;
    return {
      id: song.id,
      title: song.title,
      keyName: key ? `${signed(nameIn(key.tonic, names))} ${key.mode === 'minor' ? 'minor' : 'major'}` : '',
      bpm: Math.round(one.song.tempo && one.song.tempo[0] ? one.song.tempo[0].bpm : 120),
      lyrics: one.lyrics.length > 0,
    };
  };
  const stepIn = (one, bar, nth = 0) => one.steps.findIndex((step) => step.bar === bar) + nth;
  const tickOf = (number) => chart().bars.find((bar) => bar.number === number).tick;
  const divided = (parts, options = {}) => {
    const sections = parts.map(([label, bar]) => ({ label, tick: tickOf(bar) }));
    return buildChart({ ...song, sections }, { hands: 'both', transpose: 0, ...options });
  };
  const rewritten = (lines, hands = 'both') => {
    let { notes } = song;
    for (const [hand, [number, line]] of Object.entries(lines)) {
      const from = tickOf(number);
      const own = notesOf(hand, line);
      const stays = (note) => note.hand !== hand || note.tick < from || note.tick >= from + own.endTick;
      notes = [...notes.filter(stays), ...own.notes.map((note) => ({ ...note, tick: note.tick + from }))];
    }
    return buildChart({ ...song, notes }, { hands });
  };
  const input = (source = 'mic', status = 'listening', more = {}) => (
    { source, status, warnings: [], device: '', midiAvailable: true, ...more }
  );

  function model(overrides = {}) {
    const settings = { ...SETTINGS, ...(overrides.settings || {}) };
    const one = 'chart' in overrides ? overrides.chart : chart(settings.hands, settings.transpose);
    const { importBusy: busy = false, importError: error = '', imported: said = '' } = overrides.menu || {};
    return {
      screen: 'practice',
      theme: settings.theme,
      song: one ? songInfo(one, settings.names) : NO_SONG,
      chart: one,
      input: input(),
      practice: null,
      soundcheck: null,
      summary: null,
      trouble: null,
      replay: null,
      recording: settings.replay ? 'device' : 'off',
      opening: { busy, error, said },
      menu: null,
      notice: null,
      ...overrides,
      start: overrides.screen === 'start' ? { returning: false, place: '', host: '', ...overrides.start } : null,
      trouble: overrides.trouble ? { fix: '', link: '', ...overrides.trouble } : null,
      settings,
    };
  }

  function stretchOf(one, step) {
    const section = one.sections[one.steps[Math.min(step, one.steps.length - 1)].section];
    return { from: section.firstStep, to: section.lastStep };
  }

  function practice(one, options) {
    const { step, state = 'playing', played = 'hit', marks = {}, offer = '', message = '', countIn = null, finished = false } = options;
    const { autoAdvance = SETTINGS.autoAdvance, range = stretchOf(one, step) } = options;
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
      verdict: {
        kind: moving && !finished ? 'waiting' : 'none', have: [], missing: [], wrong: [], tries: 0, of: autoAdvance, ...options.verdict,
      },
      lastAdvance: 'lastAdvance' in options ? options.lastAdvance : advanced,
      offer,
      message,
    };
  }

  // As in the app what was made of a step then stays on show when the replay is paused, or over; behind the last step there is none.
  function replay(one, options) {
    const { finished = false, state = finished ? 'finished' : 'playing', verdict, settings, menu: over = null, notice = null } = options;
    const { seconds = 84, at = state === 'finished' ? seconds : 12, input: played = 'mic' } = options;
    const { id = '', begun = id ? takes()[3].at : 0, range = stretchOf(one, options.step) } = options;
    const step = finished ? range.to + 1 : options.step;
    const then = practice(one, { ...options, step, range, verdict: { kind: finished ? 'none' : 'waiting', ...verdict } });
    return model({
      chart: one,
      settings: { ...settings, hands: one.hands, transpose: one.transpose },
      input: input('mic', 'paused'),
      practice: { ...then, state },
      replay: { at, seconds, input: played, id, begun },
      menu: over && !id ? { ...over, replay: seconds } : over,
      notice,
    });
  }

  function takes(more = {}) {
    const on = (...moment) => new Date(...moment).getTime();
    const entry = (id, at, one) => ({
      id: `take-${id}`, at, name: '', seconds: 84, input: 'mic', mode: 'follow', hands: 'both', tempo: 1, transpose: 0, title: 'Part A 1',
      steps: 106, confirmed: 97, wrong: 0, rounds: 1, kept: true, ...one, ...more,
    });
    return [
      entry('5', on(2026, 11, 27, 18, 42), { wrong: 6 }),
      entry('4', on(2026, 11, 27, 8, 5), { name: 'Without a stop', title: song.title, seconds: 372, steps: 952, confirmed: 881 }),
      entry('3', on(2026, 11, 26, 21, 10), {
        mode: 'along', hands: 'right', tempo: 0.8, title: 'Bridge', seconds: 48, steps: 19, confirmed: 17, wrong: 12, rounds: 6,
      }),
      entry('2', on(2026, 11, 19, 18, 42), { input: 'midi', title: 'Bars 7 to 8', seconds: 120, steps: 28, confirmed: 28, rounds: 9 }),
      entry('1', on(2025, 11, 19, 17, 3), {
        input: 'keys', hands: 'left', transpose: -2, seconds: 31, steps: 65, confirmed: 14, wrong: 1, rounds: 0,
      }),
    ];
  }

  function menu(one, play, overrides = {}) {
    const current = play ? play.section : one.steps[0].section;
    const done = [1, 0.86, 0.4, 0.12, 0, 0, 0, 0, 0, 0];
    const { takes: listed = [] } = overrides;
    const kept = listed.filter((take) => take.kept);
    const bytes = kept.reduce((sum, { seconds }) => sum + seconds * SECOND, 0);
    const songs = overrides.songs || [
      { id: song.id, title: song.title, current: true, seconds: 153, lyrics: one.lyrics.length > 0, kept: true },
    ];
    return {
      at: 'menu',
      sections: one.sections.map((section, index) => ({
        index,
        letter: rehearsalLetter(index),
        name: section.name,
        from: section.firstStep,
        to: section.lastStep,
        bars: [...new Set([Math.max(1, section.firstBar), section.lastBar])].join('\u2013'),
        done: done[index] || 0,
        current: index === current,
      })),
      importError: '',
      imported: '',
      importBusy: false,
      noLyrics: one.lyrics.length ? '' : 'This song has no lyrics.',
      tuning: 'The piano is 18 cents flat. Adjusted.',
      version: '1.0',
      storage: '',
      noHand: '',
      screenNote: '',
      app: { kept: false, install: '', update: false },
      replay: 0,
      takes: listed,
      room: { count: kept.length, songs: kept.length ? 1 : 0, bytes, limit: ROOM },
      takesNote: '',
      reading: '',
      now: NOW,
      ...overrides,
      songs: songs.map((entry) => ({ takes: entry.current ? listed.length : 0, ...entry })),
    };
  }

  // Counts a stretch as the controller does (app.js summarizePass): the marks bar by bar, and up to three hard
  // spots of one or two bars, the costliest first.
  function summary(one, play, more = {}) {
    const { input = 'mic', timed = false, title = '', next = null, best = null, replay = 0, takes = 0 } = more;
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
    const COST = { skipped: 2, unconfirmed: 2, miss: 2, early: 1, late: 1 };
    const costOf = (mark) => (COST[mark.status] || 0) + mark.wrong;
    const bars = [];
    for (let index = play.range.from; index <= play.range.to; index++) {
      const step = one.steps[index];
      const mark = { step: index, status: play.results[index].status, wrong: play.results[index].wrong };
      tally(counts, mark);
      const opens = !bars.length || bars[bars.length - 1].bar !== step.bar;
      if (opens) bars.push({ bar: step.bar, label: step.bar === 0 ? 'P' : String(step.bar), steps: [] });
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
      if (spot.missed) bits.push(`${spot.missed} ${input === 'mic' ? 'not heard' : 'missed'}`);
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
    return { title, input, steps: play.range.to - play.range.from + 1, ...counts, timed, bars, spots, next, best, replay, takes };
  }

  const trouble = (error, kind = 'mic', midiAvailable = true) => ({
    code: error.code,
    message: error.message,
    hint: error.hint,
    detail: error.detail,
    canRetry: !NOT_RETRYABLE.includes(error.code),
    fix: error.fix || '',
    link: error.link || '',
    ways: (kind === 'midi' ? ['mic', 'keys', 'listen'] : ['midi', 'keys', 'listen']).filter((way) => way !== 'midi' || midiAvailable),
  });

  return { song, chart, divided, rewritten, stepIn, keyLabel, model, practice, input, replay, takes, menu, summary, trouble };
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

  // Bar 3, beat 2.5: a left-hand chord (A flat, B, D flat) under one right-hand key, after two bars that went well.
  all['follow-chord'] = { model: model({ practice: practice(both, { step: 33 }) }), heard: heard(-34, 73) };
  // Bar 62, beat 3.5: the right hand alone, F and A flat for the first of four times in a row (the flag carries the count).
  all['follow-melody'] = { model: model({ practice: practice(both, { step: 789 }) }), heard: heard(-30, 80, 53) };
  // Bar 2, beat 1.5: six keys, three of them heard so far.
  all.building = {
    model: model({
      practice: practice(both, {
        step: 18, verdict: { kind: 'building', have: [53, 56, 61], missing: [75, 78, 87] }, message: 'Three of six keys so far.',
      }),
    }),
    heard: heard(-26, 53, 56, 61),
  };
  // Bar 3: D was struck where D flat is wanted, over the chord that is held.
  all.wrong = {
    model: model({
      practice: practice(both, {
        step: 34,
        marks: { 34: { wrong: 1 } },
        verdict: { kind: 'wrong', wrong: [74] },
        message: `That was D. Play D${FLAT}. It is the black key just to the left.`,
      }),
    }),
    heard: heard(-22, 74),
  };
  // Bar 7, beat 3: three of four keys heard, the low B flat not; one try of three used.
  all.unsure = {
    model: model({
      practice: practice(both, {
        step: 86,
        marks: { 86: { unclear: 1 } },
        verdict: { kind: 'unsure', have: [58, 77, 89], missing: [46], tries: 1 },
        message: `Low B${FLAT} not heard. Again?`,
      }),
    }),
    heard: heard(-29, 77, 89, 58),
  };
  // Bar 2: the chord on beat 1 was marked as played by the player; a step earlier in the stretch was not confirmed.
  all['moved-on'] = {
    model: model({ practice: practice(both, { step: 17, marks: { 12: 'unconfirmed', 16: 'skipped' }, message: 'Marked as played.' }) }),
    heard: heard(-52),
  };
  all.paused = {
    model: model({ practice: practice(both, { step: 58, state: 'paused', message: 'Paused. Nothing is counted.' }) }),
    heard: heard(-58),
  };

  // ---- play-along and listen: the part runs by the clock

  const beat = 60 / 116;
  all['count-in'] = {
    model: model({
      settings: { mode: 'along', tempo: 0.8 },
      practice: practice(both, { step: 53, state: 'countin', countIn: { beat: 3, of: 4, barBeat: 3 }, lastAdvance: null }),
    }),
    songTime: both.steps[53].time - 1.5 * beat,
    heard: heard(-60),
  };
  // Bar 6 at 80 percent: behind lie an early step, a late one and a missed one.
  all.along = {
    model: model({
      settings: { mode: 'along', tempo: 0.8, accompany: true },
      practice: practice(both, {
        step: 73,
        marks: {
          67: { status: 'early', offset: -0.09 }, 69: { status: 'late', offset: 0.11 }, 71: 'miss', 72: { status: 'hit', offset: 0.02 },
        },
      }),
    }),
    songTime: both.steps[73].time - 0.4 * beat,
    heard: heard(-33, 75),
  };
  all.listen = {
    model: model({
      settings: { mode: 'listen' },
      input: noInput,
      practice: practice(both, { step: 120, range: whole, played: 'pending', verdict: { kind: 'none' } }),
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

  all['right-hand-only'] = {
    model: model({ settings: { hands: 'right' }, practice: practice(right, { step: stepIn(right, 2, 1) }) }),
    heard: heard(-31, 73),
  };
  all['left-hand-only'] = {
    model: model({ settings: { hands: 'left' }, practice: practice(left, { step: stepIn(left, 2, 1) }) }),
    heard: heard(-36, 53, 56),
  };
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
    model: model({ settings: { input: 'keys' }, input: input('keys', 'listening'), practice: practice(both, { step: 33 }) }),
  };
  // A semitone up the song is in D major: sharps instead of flats on every name.
  all.sharps = {
    model: model({ settings: { transpose: 1 }, practice: practice(chart('both', 1), { step: 33 }) }),
    heard: heard(-33, 74),
  };
  all.notice = {
    model: model({
      settings: { loop: true },
      practice: practice(both, { step: 0, lastAdvance: null, message: 'Play all six keys.' }),
      notice: { id: 1, text: 'Round 2: 96 of 106 confirmed.', short: 'Round 2: 96 of 106.' },
    }),
  };

  // ---- Do Re Mi: the same screen with wider names, in Follow with its Pause button, paused, and by the clock

  const solfege = { names: 'solfege' };
  all['solfege-chord'] = { model: model({ settings: solfege, practice: practice(both, { step: 33 }) }), heard: heard(-34, 73) };
  all['solfege-melody'] = { model: model({ settings: solfege, practice: practice(both, { step: 789 }) }), heard: heard(-30, 80, 53) };
  // The widest chord of the right hand: Sol flat, Si flat, Re flat, Sol flat.
  const rightOf = (step) => step.notes.filter((note) => note.hand === 'R').map((note) => note.midi % 12).join();
  const widest = both.steps.findIndex((step) => rightOf(step) === '6,10,1,6');
  all['solfege-widest'] = { model: model({ settings: solfege, practice: practice(both, { step: widest }) }), heard: heard(-30) };
  all['solfege-wrong'] = {
    model: model({
      settings: solfege,
      practice: practice(both, {
        step: 34,
        marks: { 34: { wrong: 1 } },
        verdict: { kind: 'wrong', wrong: [74] },
        message: `That was Re. Play Re${FLAT}. It is the black key just to the left.`,
      }),
    }),
    heard: heard(-22, 74),
  };
  all['solfege-paused'] = {
    model: model({ settings: solfege, practice: practice(both, { step: 58, state: 'paused', message: 'Paused. Nothing is counted.' }) }),
    heard: heard(-58),
  };
  all['solfege-along'] = {
    model: model({ settings: { ...solfege, mode: 'along', tempo: 0.8 }, practice: practice(both, { step: 73 }) }),
    songTime: both.steps[73].time - 0.4 * beat,
    heard: heard(-33, 75),
  };
  // Two semitones down the song is in B major. Of all its chords with sharps the first one there has the widest names: Fa sharp,
  // La sharp, Do sharp, Fa sharp.
  all['solfege-sharps'] = {
    model: model({ settings: { ...solfege, transpose: -2 }, practice: practice(chart('both', -2), { step: 0 }) }),
    heard: heard(-33),
  };
  // Without the names of the chords the rail keeps the numbers of the bars and the letters of the sections.
  all['no-chord-names'] = {
    model: model({ settings: { chordNames: false }, practice: practice(both, { step: 33 }) }),
    heard: heard(-34, 73),
  };
  all['solfege-no-chord-names'] = {
    model: model({ settings: { ...solfege, chordNames: false }, practice: practice(both, { step: 33 }) }),
    heard: heard(-34, 73),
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
      start: { returning: true, place: 'Part A 2 \u00b7 Bar 12' },
    }),
  };
  // The four keys the controller asks for in this song, from the bass up: A flat 2, A flat 3, D flat 4, F 5.
  all.soundcheck = {
    model: model({
      screen: 'soundcheck',
      soundcheck: {
        keys: [
          { midi: 44, state: 'done', tries: 0 }, { midi: 56, state: 'now', tries: 1 },
          { midi: 61, state: 'todo', tries: 0 }, { midi: 77, state: 'todo', tries: 0 },
        ],
        chord: { ...CHECK_CHORD, state: 'todo' },
        level: 'good',
        noisy: false,
        findings: [{ label: 'Low notes', text: 'Low notes come through.' }],
        devices: [],
        finished: false,
      },
    }),
    heard: heard(-27, 56),
  };
  all['soundcheck-finished'] = {
    model: model({
      screen: 'soundcheck',
      input: input('mic', 'listening', {
        warnings: [{ code: 'processing-on', message: FILTERED }],
        device: 'Built-in microphone',
      }),
      soundcheck: {
        keys: [
          { midi: 44, state: 'missed', tries: 3 }, { midi: 56, state: 'done', tries: 0 },
          { midi: 61, state: 'done', tries: 1 }, { midi: 77, state: 'done', tries: 0 },
        ],
        chord: { ...CHECK_CHORD, state: 'done', have: CHECK_CHORD.keys.map((key) => key.midi) },
        level: 'quiet',
        noisy: false,
        findings: [
          { label: 'Level', text: 'The piano arrives quietly. Move the device closer if keys are missed.' },
          { label: 'Chord', text: 'The chord came through.' },
          { label: 'Tuning', text: '18 cents flat. I have tuned my ear to it.' },
          { label: 'Low notes', text: `Low A${FLAT} was not heard. Move the device nearer the low keys.` },
          { label: 'Microphone', text: FILTERED },
        ],
        devices: [
          { id: 'default', label: 'Built-in microphone', selected: true }, { id: 'usb-1', label: 'USB audio interface', selected: false },
        ],
        finished: true,
      },
    }),
    heard: heard(-49),
  };

  const troubled = (error, kind = 'mic', midiAvailable = true) => ({
    model: model({
      screen: 'trouble',
      settings: { input: kind },
      input: input('none', 'off', { midiAvailable }),
      trouble: trouble(error, kind, midiAvailable),
    }),
  });
  for (const code of MIC_ERROR_CODES) {
    const causes = { 'permission-denied': 'NotAllowedError: Permission denied', unknown: 'AbortError: Starting videoinput failed' };
    const cause = causes[code] || '';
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

  // The first section in follow mode: most of it confirmed, two steps not confirmed, three moved on by the player, wrong
  // keys in bars 2, 6 and 7.
  const first = practice(both, {
    step: sectionOf(both, 0).to,
    finished: true,
    range: sectionOf(both, 0),
    played: 'hit',
    marks: {
      [sectionOf(both, 0).to]: 'hit',
      17: { status: 'hit', wrong: 2 }, 18: 'unconfirmed', 29: 'skipped', 66: { status: 'unconfirmed', wrong: 1 }, 67: 'skipped',
      78: { status: 'skipped', wrong: 1 }, 79: { status: 'hit', wrong: 1 },
    },
  });
  all.summary = {
    model: model({
      screen: 'summary',
      practice: first,
      summary: summary(both, first, {
        title: both.sections[0].name, next: { section: 1, name: both.sections[1].name }, best: { confirmed: 87, steps: 106 },
      }),
    }),
  };
  // The second section played along at 70 percent: early, late and missed steps.
  const range = sectionOf(both, 1);
  const marks = { [range.to]: 'hit' };
  for (let i = range.from; i <= range.to; i++) {
    const n = i - range.from;
    if (n % 11 === 4) marks[i] = { status: 'early', offset: -0.08 };
    else if (n % 13 === 7) marks[i] = { status: 'late', offset: 0.12 };
    else if (n % 17 === 9 || (n > 60 && n < 66)) marks[i] = 'miss';
  }
  const second = practice(both, { step: range.to, finished: true, range, played: 'hit', marks });
  all['summary-along'] = {
    model: model({
      screen: 'summary',
      settings: { mode: 'along', tempo: 0.7 },
      practice: second,
      summary: summary(both, second, { timed: true, title: both.sections[1].name, next: { section: 2, name: both.sections[2].name } }),
    }),
  };
  // The whole song played through: 952 steps on 75 bars, nothing after it.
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
      summary: summary(both, through, { title: tools.song.title, next: null, best: { confirmed: 826, steps: 952 } }),
    }),
  };

  // The menu over the practice screen; and with a file that could not be used, beside a song opened earlier.
  const under = practice(both, { step: 33, state: 'paused', message: 'Paused. Nothing is counted.' });
  all.menu = { model: model({ practice: under, menu: menu(both, under) }) };
  all['menu-import-error'] = {
    model: model({
      practice: under,
      menu: menu(both, under, {
        importError: 'That is not a MIDI file. Choose a file that ends in .mid or .midi.',
        songs: [
          { id: tools.song.id, title: tools.song.title, current: true, seconds: 153, lyrics: false, kept: true },
          { id: 'prelude', title: 'Prelude in C', current: false, seconds: 128, lyrics: false, kept: true },
        ],
        tuning: '',
        storage: 'This browser keeps nothing for this page. Settings last until the page is closed.',
      }),
    }),
  };

  all.loading = { model: model({ screen: 'loading', chart: null, input: noInput }) };
  // The first visit: the app comes without a song.
  all.empty = { model: model({ screen: 'empty', chart: null, input: noInput }) };

  all.glyphs = { draw: drawGlyphs };
  return all;
}

const SPECIMEN_SIZES = [25, 61, 110]; // the smallest name of the strip, a flag whose capitals are 44 px, a large single flag
const SPECIMEN_CSS = `
.specimen{position:absolute;inset:0;overflow:auto;padding:16px;background:var(--ground);color:var(--ink)}
.specimen h2{margin:18px 0 6px;font:700 15px/1.2 var(--font-plain);color:var(--ink-2)}
.specimen .row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px 18px;padding:8px 10px;background:var(--sheet)}
.specimen .row.band{background:var(--band);color:var(--band-ink)}
.specimen .cell{display:flex;align-items:center;justify-content:center}
.specimen .sw{display:grid;grid-template-columns:repeat(6,auto);gap:4px;align-items:center;justify-content:start}
.specimen .sw i{display:flex;align-items:center;justify-content:center;width:64px;height:34px}
.specimen .sw b{display:block;width:30px;height:18px}
`;

// The specimen sheet: every drawn glyph at three sizes, the label face, the marks, the shared classes and the inks
// on every surface they are used on.
function drawGlyphs(root) {
  const doc = root.ownerDocument;
  const icons = Object.keys(ICONS);
  const style = doc.createElement('style');
  style.textContent = SPECIMEN_CSS;
  const sheet = doc.createElement('div');
  sheet.className = 'specimen';
  const section = (title, html, cls = '') => `<h2>${title}</h2><div class="row ${cls}">${html}</div>`;
  const each = (items, html) => items.map(html).join('');
  const cell = (html, style = '') => `<span class="cell" style="${style}">${html}</span>`;
  const label = (text, size) => `<span class="lbl" style="--fs:${size}px">${text}</span>`;
  const button = (text, cls = '', more = '') => `<button class="btn ${cls}" type="button" ${more}>${label(text, 28)}</button>`;
  let html = '';
  const signs = ['', FLAT, SHARP, '\u266e'];
  for (const size of SPECIMEN_SIZES) {
    for (const [what, roots] of [['letters', [...'ABCDEFG']], ['syllables', ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si']]]) {
      const names = signs.flatMap((sign) => roots.map((root) => root + sign));
      html += section(`Drawn note names at ${size} px (capitals ${Math.round(size * 0.72)} px): ${what}, flats, sharps, naturals`,
        each(names, (name) => cell(nameSvg(name, { size }), `font-size:${size}px`)));
    }
  }
  html += section('Chord symbols in the rail (chordHtml) and names in a sentence (textHtml)',
    `<span class="lbl sym" style="--fs:32px">${['Bbm', 'Gb/Bb', 'C#7', 'Sibm', 'Solb/Sib', 'Do#7'].map(chordHtml).join(' &nbsp; ')}</span>`
      + `<span class="txt">${textHtml(`That was A. Play A${FLAT}. Then F${SHARP}, and C\u266e again.`)}</span>`);
  const sizes = [25, 32, 48];
  html += section('The label face at 25, 32 and 48 px', each(sizes, (size) => label('Part A 2 · Bar 12 · Listening', size)));
  html += section('The same on the band', each(sizes, (size) => label('The Entertainer · 116 BPM', size)), 'band');
  html += section(`Marks (iconSvg) at 28 px: ${icons.join(', ')}`, each(icons, (name) => cell(iconSvg(name))));
  const large = (name) => iconSvg(name).replace('class="ic"', 'class="ic" style="width:56px;height:56px"');
  html += section('The same at 56 px on the band', each(icons, (name) => cell(large(name))), 'band');
  html += section('What became of a step, by shape (STATUS_ICON)',
    each(Object.entries(STATUS_ICON), ([status, name]) => cell(`${iconSvg(name)}<span class="txt">${status}</span>`, 'gap:6px')));
  const block = ([cls, text]) => `<span class="${cls}" style="font-size:32px">${label(text, 32)}</span>`;
  html += section('Blocks and a box', each([['block', 'band'], ['block bad', 'bad'], ['boxed', 'A']], block));
  const buttons = [['Back'], ['I played it', 'main'], ['Start', 'brass'], ['Follow', '', 'aria-pressed="true"'], ['Next', '', 'disabled']];
  html += section('Buttons: plain, main, brass, pressed, disabled', each(buttons, (one) => button(...one)));
  const surfaces = ['--ground', '--sheet', '--key-w', '--key-b', '--band', '--felt'];
  const inks = [
    '--lh', '--rh', '--bad', '--ink', '--ink-2', '--hair', '--lh-text', '--rh-text', '--brass', '--band-lh', '--band-rh', '--lamp',
  ];
  const swatch = (ink, surface) => `<i style="background:var(${surface})"><b style="background:var(${ink})"></b></i>`;
  html += `<h2>The inks as marks on every surface: ${surfaces.join(', ')}</h2>`
    + `<div class="sw">${each(inks, (ink) => each(surfaces, (surface) => swatch(ink, surface)))}</div>`;
  const texts = [
    ['--ink', '--sheet'], ['--ink-2', '--sheet'], ['--ink', '--ground'], ['--ink-2', '--ground'], ['--lh-text', '--sheet'],
    ['--rh-text', '--sheet'], ['--band-ink', '--band'], ['--band-2', '--band'], ['--band-lh', '--band'], ['--band-rh', '--band'],
    ['--brass', '--band'], ['--lh-ink', '--lh'], ['--rh-ink', '--rh'], ['--bad-ink', '--bad'], ['--brass-ink', '--brass'],
    ['--tint-ink', '--lh-tint'], ['--tint-ink', '--rh-tint'],
  ];
  html += section('Text on its ground', each(texts, ([ink, ground]) => (
    `<span class="txt" style="color:var(${ink});background:var(${ground});padding:4px 8px">${ink.slice(2)} on ${ground.slice(2)}</span>`
  )));
  sheet.innerHTML = html;
  root.replaceChildren(style, sheet);
}
