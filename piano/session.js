// Practice session: the logic that follows a player through the steps of a chart.
//
// A session is a pure state machine. It has no clock, timers, audio or DOM: the page passes the
// time in with every call (seconds on its audio clock), feeds it the events of the input source
// (audio engine or note matcher) and asks target() what that source should be listening for.
//
// Wait mode stands still on each step until its keys are struck. Play-along mode ('tempo') runs
// the song at a fraction of the written tempo after a count-in and judges every step for timing:
//
// - Each step has a timing window around the moment it is due: 45 percent of the gap to its
//   nearer neighbour at the tempo being played, but no less than 60 and no more than 180 ms. A
//   strike inside it is a 'hit', one before it 'early', one after it 'late'. A chord that is
//   rolled, one key after the other, is in time from its first key to its last (offBy).
// - A strike is known only once the source reports it, and the report comes late. Part of the
//   delay is the source's own analysis, which its events state (time - onsetTime) and which is
//   taken off exactly. The rest (audio buffers, the way to the page, the player's own habit)
//   nothing states: it is estimated as the median of the offsets of the strikes timed lately
//   and taken off as well. That estimate is state.latency. Until there is one the delay is
//   anybody's guess, and no strike is called early or late that some delay would explain.
// - A step nobody strikes has to be given up ('miss') while there is still time to tell the
//   source to listen for the next one. How long it is waited for is worked out in patience().
//   A strike that comes after that is too late for its step, but it is known for what it is:
//   it is not counted as a wrong one, and it adds to the measure of the delay (comesLate).
// - The count-in is counted in the bar: from a bar line, on every beat up to the step play
//   starts at (countInTo). Its beats are announced before they fall, because a click lands on
//   its beat only when it is put on the audio clock ahead of time. Whoever finds the first chord
//   or tries it out while the beats are counted is not playing yet: what is struck before the
//   first step can be on time is not judged, and moves nothing on (opensAt).
// - A loop comes round to a new count-in. When none is asked for, it is played round in time
//   instead, as the whole bars its steps span (seamOf, comeRound).
//
// What a source hears is not always a verdict. A microphone can tell that something was struck
// without being able to say that it was the step ('unclear'), and it can follow a player who has
// moved on, past steps it never confirmed (a 'match' that lists them as `skipped`). The player in
// turn can say "I played it" (pass). None of these is a step struck and none is a step missed, so
// such a step ends as 'unconfirmed': finished, no hit, and without a wrong strike to its name.
// - An unclear strike is shown, and costs nothing: when the app cannot make out a piano, that is
//   not the player's mistake.
// - In wait mode nothing else would ever move play on, so the session can do it by itself once a
//   step has had so many unclear strikes (autoAdvance): a learner must not be stuck at a step for
//   what the microphone cannot hear. Wrong strikes never do that; those the player can put right.
//   But a page that runs away from somebody who is reading, or talking, is worse than one that
//   waits: only strikes that may well have been the step are tries at it, and none that follows
//   another so closely that it can only be the same one (countsAsTry). In a loud room even such an
//   answer may have been to talk. Whoever plays strikes again soon, and talk makes one now and then:
//   what the page marks as faint counts with the tries just before it, and never for good (FAINT_SPAN).
// - Of a chord the source may hear some keys and not the others ('progress'). A strike that brings
//   a key the step has not had yet is the chord being found, key by key, and no try. One that brings
//   none is the chord struck again with a key that is still not heard, and in wait mode that is a try
//   like an unclear one: a chord of which one key never reaches the microphone, or that only one hand
//   strikes, would be waited for without end (onProgress).
// - A chord found key by key is taken for the step with the last key found, and then its finder
//   strikes it whole, at a step that asks for something else. For a moment after play has gone on,
//   in wait mode, what can only have been the step before once more is held against nobody and is no
//   try at the step after it (isRepeat).
// - Play can be paused. Nothing is finished or counted meanwhile and the song stands still, and
//   play-along takes the step up again behind a count-in, as it starts anywhere (pause, resume).
//
// With one hand practised, the chart lists for every step the keys the other hand strikes around
// it (`also`), so that whoever plays both hands is not told that those are wrong keys. The targets
// hand the lists on. But the chart is written for the song played through: where a loop comes
// round, the step before its first step is its last, and what the other hand strikes meanwhile is
// the end of the loop and its start. The target of a loop's first step is given those keys too,
// and a key both hands strike there goes to the step played next, as the chart has such keys go
// to the step after (alsoRound).

import { AS_ONE, whereStruck } from './chart.js';

// Targets queued behind the current one, unless another number is asked for: so far a source can follow a player who
// has moved on.
const LOOKAHEAD = 8;
// Whoever does not wait for the page is soon farther on than that. In wait mode the source is told of the steps behind the
// queue as well, so that it can find them again; and of those before the current one, by which whoever plays a line again is
// told from whoever has gone on. As far to either side as music goes before it comes again note for note, eight bars or
// so: for that long nobody can tell where in it the player is, and who is farther on than the list then is lost for good.
// Whoever starts again from the top is farther back than that, and plays what may come again ahead: the steps before the list
// are told as well, in one list of numbers (see `goneBy`), by which a source can only tell that the player may be there.
const AROUND = { seconds: 30, steps: 128 }; // at the written tempo, from the current step, and at most so many steps

const WINDOW_SHARE = 0.45; // of the gap to the nearer neighbouring step
const WINDOW_MIN = 0.06; // s
const WINDOW_MAX = 0.18; // s
// A strike this long after its window still counts for its step, as 'late', where the next step leaves room.
const LATE_ROOM = 0.1; // s
// Where steps follow too closely for that: the share of the slack between them that late strikes get (see patience).
const LATE_SHARE = 0.6;

const LATENCY_DEFAULT = 0.08; // s: the guess steps are given up by until the delay is known
const LATENCY_MAX = 0.35; // s: a longer "delay" is the player, not the equipment
const LATENCY_STEPS = 25; // steps whose strikes the median runs over
const LATENCY_MIN_STEPS = 3;

// How long the source takes to report a strike: nothing for a MIDI keyboard, tens of milliseconds
// for the audio engine. It is taken to be slow until its events show otherwise, because giving a
// step up before its match can arrive costs a step the player did play.
const REPORT_DEFAULT = 0.08; // s
const REPORT_LIMIT = 1; // s: a longer claim is taken for a mistake in the event
const REPORT_EVENTS = 15; // match events the median runs over
const REPORT_MIN_EVENTS = 3;

// An unclear strike is a try at the step when the source gives it at least this chance of having
// been the step, and any strike only when so much time has passed since the last one that was.
const TRY_CHANCE = 0.1;
const TRY_GAP = 0.4; // s
// A try that may have been the noise of the room counts together with those made at most so long before it, for each try
// that play moves on after: three within 15 s. Players strike again every 2 to 5 s; talk is taken for a strike every 10 to 20.
const FAINT_SPAN = 5; // s

// For so long after play has gone on from a step in wait mode, its keys may be struck once more. Who has just found a chord
// key by key looks up, or gets the hand ready, before striking it whole.
const REPEAT_SPAN = 3.5; // s

const TEMPO_MIN = 0.1;
const TEMPO_MAX = 4;
const COUNT_IN_MAX = 32; // beats that can be asked for
const BAR_MAX = 255; // beats in a bar: as many as a MIDI file can say
// How long before it falls a beat of the count-in is announced. A page that hears of a beat only
// once it has come plays the click a frame late, and every click late by a different amount;
// this is notice enough to schedule it even at 30 frames a second with a few of them dropped.
// The count-in itself begins this long after play is started, so that its first beat gets the
// same notice, and so does the source of the step the count-in leads to.
const COUNT_IN_NOTICE = 0.15; // s
// What is struck so little after a beat is that beat, struck a little late, and the count-in leads
// up to it and not past it. A 32nd after a quarter is an eighth of it, and is meant, unless it is as
// short as 40 ms.
const LATE_ON_BEAT = 0.1; // of a beat, or
const LATE_ON_QUICK_BEAT = 0.04; // s, at the written tempo, where that is more
// The furthest from 0 a time passed in is taken to be. No clock comes anywhere near it, whatever
// it counts in, but a number can: and the difference of two times much further out, or the song
// time that difference makes at four times the tempo, is past all numbers. It would turn up as
// Infinity in the state and in the events.
const CLOCK_MAX = 1e300; // s
const TROUBLE_STEPS = 5; // how many of the hardest steps a summary lists

// The stats counter each final status adds to.
const COUNTER = { hit: 'hits', early: 'early', late: 'late', miss: 'misses', skipped: 'skipped', unconfirmed: 'unconfirmed' };
// The final statuses that go down as a time the step was not got: what a summary lists as trouble, with the wrong strikes.
const NOT_GOT = ['miss', 'skipped', 'unconfirmed'];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const isCount = (v) => Number.isFinite(v) && v > 0;

// A number of unclear strikes to move on after, as given: whole, 0 for never, and null for what is no such number.
const triesOf = (v) => (!Number.isFinite(v) || v < 0 ? null : v >= 1 ? Math.floor(v) : 0);

// The median of the last `size` values added; null until `minCount` of them have come in.
function createRunningMedian(size, minCount) {
  const recent = [];
  return {
    add(value) {
      recent.push(value);
      if (recent.length > size) recent.shift();
    },
    value() {
      if (recent.length < minCount) return null;
      const sorted = recent.slice().sort((a, b) => a - b);
      const mid = sorted.length >> 1;
      return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    },
  };
}

// The entry of a list sorted by tick that is in force at `tick`: the last one at or before it,
// or the first one when they all come later.
function inForce(list, tick) {
  if (!Array.isArray(list)) return null;
  let found = null;
  for (const entry of list) {
    if (!entry || (found && !(entry.tick <= tick))) continue;
    found = entry;
  }
  return found;
}

// What a time signature says, or 4/4 where it does not say: the beats in a bar, and the note value of one.
function beatsInBar(signature) {
  const num = signature ? signature.num : null;
  return Number.isInteger(num) && num >= 1 && num <= BAR_MAX ? num : 4;
}
const beatNote = (signature) => (signature && isCount(signature.den) ? signature.den : 4);

// The bar a step belongs to, or null where the chart does not say. That is not always the last one to
// begin before the step: a first beat that somebody has played may be struck a little before the line
// of its bar, and small notes that lead to a first beat are (see chart.js).
function barOf(chart, step) {
  const bars = chart && Array.isArray(chart.bars) ? chart.bars : [];
  return (Number.isFinite(step.bar) && bars.find((bar) => bar && bar.number === step.bar)) || null;
}

// Where a step sits in its bar: { beat, num, into }. `beat` is the length of one beat in seconds
// at the written tempo, `num` the beats in a bar, and `into` how many beats after its bar line
// the step comes (from 0 to less than `num`, with fractions; a little less than 0 for one that is
// struck before the line of its bar). A beat is the note value the time signature counts in; a chart
// that does not say is taken to be in 4/4 at 120, the step on a bar line.
function placeInBar(chart, step) {
  const song = (chart && chart.song) || {};
  const bar = barOf(chart, step);
  const isEarly = bar !== null && step.tick < bar.tick;
  const at = isEarly ? bar.tick : step.tick; // what is in force from the line on holds for its first beat
  const tempo = inForce(song.tempo, at);
  const bpm = tempo && isCount(tempo.bpm) ? tempo.bpm : 120;
  const signatures = Array.isArray(song.timeSignatures) ? song.timeSignatures : [];
  // A pickup bar (bar 0 of a chart) has a signature of its own that only measures the pickup.
  // In the music it is the end of a whole bar of the signature after it, and that is the bar to
  // count: its beats are placed by how far they are from the bar line that follows them.
  const pickup = step.bar === 0 && signatures.length > 1;
  const signature = pickup ? signatures[1] : inForce(signatures, at);
  const num = beatsInBar(signature);
  const den = beatNote(signature);
  let into = Number.isFinite(step.beat) ? step.beat - 1 : 0;
  if (pickup) into = num - ((beatsInBar(signatures[0]) - into) * den) / beatNote(signatures[0]);
  // Inside the bar whatever the chart says, and on the beat when it is as good as on it.
  into = ((into % num) + num) % num;
  if (Math.abs(into - Math.round(into)) < 1e-6) into = Math.round(into) % num;
  const beat = (60 / bpm) * (4 / den);
  if (isEarly && Number.isFinite(bar.time - step.time)) into = (step.time - bar.time) / beat;
  return { beat, num, into };
}

// The time of every step, in seconds at the written tempo, made usable whatever the chart holds:
// a missing time takes the one before it, and no step comes before its predecessor.
function stepTimes(steps) {
  let last = 0;
  return steps.map((step) => {
    if (Number.isFinite(step.time)) last = Math.max(last, step.time);
    return last;
  });
}

// How long after the first key of a step its last one is struck, in seconds at the written tempo, where it is a chord that a hand
// rolls: one key after the other. 0 for one that is struck together, which nobody does to the millisecond either.
function rollOf({ notes }) {
  const struck = (Array.isArray(notes) ? notes : []).filter((note) => note && Number.isFinite(note.time));
  const times = struck.map(({ time }) => time);
  const took = Math.max(...times) - Math.min(...times); // of no notes at all it is less than anything
  if (!(took > AS_ONE)) return 0;
  const asItIs = (time) => time;
  return whereStruck(struck.map(({ hand, time }) => ({ hand, tick: time })), asItIs, asItIs).rolled ? took : 0;
}

// A list of key numbers, ascending, each once.
function keyList(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter(Number.isFinite))].sort((a, b) => a - b);
}

// The share of everything tried that was right: steps struck in time, out of the steps finished
// and the wrong strikes. 1 while nothing has been tried.
function accuracyOf(hits, finished, wrong) {
  const tried = finished + wrong;
  return tried ? hits / tried : 1;
}

/**
 * Whether a strike that did not match counts as a try at what is asked for. One that is not clearly wrong does not when
 * it is given less than one chance in ten of having been what is asked for (`confidence`: the source's own of an unclear
 * one, or 0 from the page, which has heard that nothing was struck; without any the source is taken at its word that
 * something was). Nor does any strike made less than 0.4 s after the last one that counted: a source may report one strike
 * twice, and nobody listens, looks and tries again that soon.
 *
 * @param {object} event  an 'unclear', a 'progress' or a 'wrong' event of a source
 * @param {number} since  seconds from the last strike that counted to this one, by when they were made
 * @returns {boolean}
 */
export function countsAsTry(event, since) {
  const unlikely = event.type !== 'wrong' && Number.isFinite(event.confidence) && event.confidence < TRY_CHANCE;
  return !unlikely && since >= TRY_GAP - 1e-6; // (a difference of two times is not exact)
}

/**
 * What an input source is asked to wait for (the protocol of the audio engine and the note matcher).
 * @typedef {object} Target
 * @property {number} id  the step index
 * @property {number[]} notes  keys that must be struck, ascending, each once
 * @property {number[]} held  keys expected to be ringing already (a hint, never a requirement)
 * @property {number[]} also  keys that may be struck with the step or around it without being part of it: those of
 *   the hand that is not being practised. Never required and never wrong. Ascending, each once; empty when the chart
 *   names none. The chart's list for the step; in a loop some have more, its first step as a rule (see createSession)
 * @property {boolean} [timed]  true in play-along mode, where the clock moves play on, and left out otherwise: the note
 *   matcher then wants the keys of a chord struck together, and follows nobody who has moved on
 * @property {{ id: number, notes: number[], held: number[], also: number[] }[]} then  the next targets in order, at
 *   most as many as `lookahead` says
 * @property {number} [time]  in wait mode, for the target and for each one in `then`: where in the song its step is, in
 *   seconds at the written tempo (round a loop it goes on counting, so that it never falls from one target to the next)
 * @property {object[]} [far]  in wait mode: the steps behind `then`, each like an entry of `then` with its `time`, by which a
 *   source may find a player again who has gone on without the page: up to 128, no more than 30 s after the current step,
 *   and none beyond the last step of a loop
 * @property {object[]} [past]  in wait mode: the steps before the current one, likewise, the nearest last, by which a source
 *   tells whoever plays something again from whoever has gone on: up to 128, no more than 30 s before the current step,
 *   those before the first step of a loop as well: whoever runs up to a section from the bar before it plays them
 * @property {Float64Array} [old]  in wait mode: all the steps before those of `past`, by which a source tells whoever starts
 *   again from the top from whoever has gone on to where the same comes again. One list of numbers: of each step its time,
 *   then how many keys it has and those keys, and the same for the keys held with it and for those it may be struck with.
 *   Left out when there are none. (`time`, `far`, `past` and `old` are left out when `lookahead` is 0.)
 */

/**
 * How a stretch of the chart went: sent with 'done' (the whole chart) and 'loop' (the pass just finished).
 * @typedef {object} Summary
 * @property {number} steps  steps in the stretch
 * @property {number} played  of those, the steps finished (any status but 'pending')
 * @property {number} hits
 * @property {number} early
 * @property {number} late
 * @property {number} misses
 * @property {number} skipped
 * @property {number} unconfirmed  steps finished with nothing to confirm them: passed by the player, moved on from
 *   after as many tries as were asked for, or jumped over by the source
 * @property {number} wrong  wrong strikes
 * @property {number} accuracy  hits / (played + wrong), 1 when nothing was tried
 * @property {number} bestStreak  the longest run of hits of the session
 * @property {{ section: number, label: string, name: string, played: number, hits: number, unconfirmed: number,
 *   wrong: number, accuracy: number }[]} sections
 *   one entry per section of the chart in which something was tried, in chart order. `section` indexes
 *   chart.sections. `label` is the section's label, which a song can use several times ('Chorus'); `name` is what
 *   to call it for a person: the name the chart gives it to tell it from the others ('Chorus 2'), or the label when
 *   the chart gives none. `played`, `hits`, `unconfirmed` and `wrong` count as the summary's own do.
 * @property {{ step: number, wrong: number, misses: number }[]} trouble
 *   the steps of the stretch that cost the most, worst first, at most five: `wrong` is the wrong strikes made at
 *   the step, `misses` the times it was missed, skipped or left unconfirmed, and the cost the two together. Counted
 *   over the whole session, earlier loop passes and replays included
 */

/**
 * Creates a practice session over a chart. Nothing happens until `start(now)`.
 *
 * `now` is always passed in, in seconds on one clock of the caller's choosing (the page uses its audio clock).
 * A `now` that is missing, not a number or earlier than one already seen is read as the latest one seen (0 when
 * there is none). One further than 1e300 from 0, where no clock gets, is read as 1e300 on that side of 0, so
 * that what is worked out from the times passed in (`state.songTime`, an `offset`, the `time` of a count-in
 * beat) is never past all numbers, as the difference of two such times can be. (The chart's own times and tempo
 * are taken as they are.)
 * No call throws, whatever it is given; calls that make no sense in the current state do nothing.
 *
 * @param {object} chart  a Chart from chart.js. Read, never changed: `steps` (`time`, `tick`, `bar`, `beat`,
 *   `notes`, `held`, `also`, `section`), `sections` (`label`, `name`), `duration`, `song.tempo` /
 *   `song.timeSignatures` for the bars and beats of play-along, `bars` (`number`, `tick`, `time`) for those and the
 *   targets of a loop, and `context` (`tick`, `midi`) and `song.ppq` for the latter.
 * @param {object} [options]
 * @param {'wait' | 'tempo'} [options.mode='wait']  'tempo' is play-along; anything else is wait mode
 * @param {{ from: number, to: number } | null} [options.loop=null]  see `setLoop`
 * @param {number} [options.tempoScale=1]  see `setTempoScale`; only play-along mode uses it
 * @param {number} [options.countInBeats=4]  the least number of beats counted in before play-along starts, 0 to
 *   32; 0 is no count-in. See 'The count-in'.
 * @param {number} [options.startStep=0]  where to start; clamped into the chart, or into the loop
 * @param {number} [options.autoAdvance=0]  after how many tries at a step wait mode moves on without the step
 *   confirmed; 0 is never. See `setAutoAdvance`; here, anything that is no such number is 0. Only wait mode
 *   uses it.
 * @param {number} [options.lookahead=8]  how many steps `target()` queues behind the current one, a whole number from
 *   0: as far as that the source can follow a player who has moved on
 * @param {number} [options.latency]  the delay to compensate in play-along mode, in seconds (0 to 0.35), when the
 *   caller knows it: 0 for a source that reports a strike as it is made (a MIDI keyboard, the on-screen keys), or
 *   the `state.latency` an earlier session on the same setup ended with, if its `state.latencyKnown` was true. It
 *   is taken for the delay until this session has measured its own. Leave it out when the delay is not known: a
 *   guess passed here is trusted like a measurement.
 * @returns {{
 *   target: () => Target | null,
 *   start: (now: number) => void,
 *   handle: (event: object, now: number) => object[],
 *   tick: (now: number) => object[],
 *   skip: (now: number) => object[],
 *   pass: (now: number) => object[],
 *   pause: (now: number) => void,
 *   resume: (now: number) => void,
 *   seek: (stepIndex: number, now: number) => void,
 *   setLoop: (loop: { from: number, to: number } | null, now?: number) => void,
 *   setTempoScale: (scale: number, now: number) => void,
 *   setAutoAdvance: (tries: number) => void,
 *   state: object }}
 *
 * `target()` is what the input source should be waiting for now: the current step, with the next `lookahead` in
 * `then`, which carries on at the start of the loop after its last step and ends with the chart otherwise. Each of
 * them has the keys of its step in `notes`, and the step's `held` and `also` lists as the chart gives them, put in
 * order (`also` is the keys of the hand that is not being practised; a step the chart gives no such list has none);
 * in a loop a target may have more in `also` than the chart gives its step, see below. In wait mode it also has the
 * steps behind those in `then` and the ones before it, in `far` and `past`, and all of them say when their step comes;
 * and in `old` the steps before those of `past`, as numbers.
 * It is null before `start`, while paused, once done, and during a count-in until 0.15 s before the first strike
 * that can count (see `handle`). Pass it to the source whenever it may have changed: after `start`, `seek`,
 * `setLoop`, `pause`, `resume` and every call that returned events.
 *
 * The first step of a loop. The chart's `also` is made for the song played through: what the other hand strikes
 * from the step before a step until the step after it. Round a loop, the step before its first step is its
 * last, and whoever plays both hands strikes the end of the loop and its start with the other hand while that
 * first step is waited for. So for as long as a loop is set, the target of its first step, as the current one
 * and as an entry of `then` alike, on the first pass as on any other, has in `also`:
 * - the chart's list of that step and the chart's list of the loop's last step;
 * - the keys of the notes in the chart's `context` (the other hand) struck from a 64th note (`song.ppq / 16`
 *   ticks) before the loop's last step until the loop is over. It is over at the step that follows its last step
 *   in the chart, or at the first bar line after its last step where that comes later; after the last step of
 *   the chart, and in the last of its bars, it is over with the song;
 * - and the keys of the notes in `context` struck from the bar line at or before the loop's first step until
 *   that step;
 * less the keys of the first step itself, ascending, each once. A loop of one step is its own first and last
 * step. Steps, notes and bars are placed by their `tick`: a chart that has no `context`, or no ticks, adds
 * nothing to the two lists, and one with no `bars` has no bar lines (the loop is then over at the step that
 * follows its last, and nothing is added before its first). A step that is struck before the line of the bar it
 * belongs to (`bar`), as people play a first beat, or as small notes lead to one, counts as struck on that line for
 * this and for all that is said of bars below.
 *
 * A key struck twice in a loop. A key that a step strikes and the other hand strikes around it as well is struck
 * twice: whichever strike comes first counts for the step, and the other may land while the next step is waited
 * for. chart.js lists such a key with the step after it, and with the one after that when that step strikes the
 * key too, and so on, in the order of the song. While a loop is set the session does the same in the order the
 * loop is played, going by `context`. A step of the loop hands on to the step played after it (the last to the
 * first) each of its keys that is struck around it as well: by the other hand from a 64th note before the step
 * before it until the step after it in the chart or, for the first step, in the two stretches of `context`
 * named above and from that step until the one after it; or because the key was handed to that step itself.
 * The target of a step of the loop has in `also` the keys handed to its step, less its own, as well as the list
 * it has otherwise. As in the chart, it is the key that is handed on and nothing else: what the other hand
 * strikes between a strike that counted for a step ahead of its time and that time is not listed with the step
 * after.
 *
 * A target none of this gives more is as the chart has it. `setLoop` changes the lists with the loop, even where it
 * moves nothing else.
 *
 * `start(now)` starts play at the current step: at once in wait mode, after the count-in in play-along mode.
 * On an empty chart the session is done there and then, and the next call that returns events delivers 'done'.
 *
 * `handle(event, now)` takes an event of the input source and returns what follows from it. `now` is the time
 * of the call, not of the strike; the event's own times are on the source's clock and only their difference is
 * used. Events before `start`, while paused and after the end are ignored, as are events of other types than
 * these:
 * - 'match' for the current step finishes it and moves on. A match for a step up to `lookahead` ahead, which
 *   the source can only have reached through its queue, finishes the steps before it too. It is taken to have
 *   matched those on the way, and they are hits, but for the ones the match lists in `skipped`: these the
 *   source says it jumped over, following a player who had moved on, so nothing confirmed them and they are
 *   finished as 'unconfirmed'. Each step finished has its own 'advance' event, in playing order, the step
 *   matched last. Only the steps from the current one up to the one before the step matched can be skipped:
 *   whatever else the list names is ignored, the step matched included, and so is a `skipped` that is not a
 *   list. In wait mode a match may be for a step of `far` as well: the source has found the player again, who
 *   had gone on without the page. It counts only if its `skipped` names every step on the way, the current one
 *   included, for no source gets there step by step; and they are all finished as 'unconfirmed'. Any other
 *   match is stale and ignored, whatever it lists. After a `seek`, or a `setLoop` that moved play, the source
 *   may still be reporting from where play was: until a match has come for the very step play was moved to, or
 *   one for a step further on in `then` or `far` whose `skipped` shows that the source was listening for that
 *   step and jumped over it, every other match is ignored as well. Such a list names the step play was moved
 *   to and nothing but steps that can be skipped (in a loop, in the order they are played). A source that
 *   jumped from where play was lists the step it was listening for, which is none of those, so its match is
 *   not believed even when its list names the step play was moved to; nor is one whose list holds anything
 *   else that is no such step.
 * - 'wrong' counts against the current step and ends the streak, unless it names another step. One that says
 *   `counted: false` (the note matcher's word for a key that may be the player going on with the song) is passed
 *   on with that mark, and costs nothing yet. If the step is then struck after all, it was a slip: however many
 *   such strikes the step has had, they count as one, by a 'wrong' event without the mark just before the
 *   'advance'. If the step is finished in any other way they are forgotten. In play-along mode a strike is let off
 *   when it is a step coming late: keys of one of the steps given up in a row just before the current one, each key
 *   once, while a delay of up to 0.35 s could still explain the time. That step stays a miss, nothing is counted and
 *   no event is returned; its first key adds to the measure of the delay.
 * - 'unclear' (a strike was heard that neither completed the step nor is clearly wrong) is a try at the current
 *   step, unless it names another step. It costs nothing: the streak goes on and the accuracy stands. It is counted
 *   when its `confidence`, the chance the source gives the strike of having been the step, is at least 0.1 or is not
 *   given, and when it was struck at least 0.4 s after the last one that was counted at this step on this go; one
 *   that is not counted is passed on, marked as such. In wait mode the step is finished as 'unconfirmed', and play
 *   moves on, when one that is counted makes as many at the step as `setAutoAdvance` says. One marked as `faint` (the
 *   page's word for what may have been the noise of the room; no source says it) counts only together with the tries
 *   of the last 5 s for each that `setAutoAdvance` asks for, 15 s for three: the tries at the step are those not so
 *   marked, or all those of that time, whichever are more. `unclear` in the results can go down by that.
 * - 'progress' (a strike was heard that did not complete the step, and of the step's keys `have` count now and `missing`
 *   do not) is, in wait mode, a try at the current step like an unclear strike, counted by the same rule and passed on
 *   as an 'unclear' event with `have` as its `notes`, when it brings no key that the step has not had on this go, by
 *   an event of this type or among the `notes` of an unclear one: the same keys once more, or fewer. So is one that has
 *   nothing `missing`, for the source heard every key and does not call it the step. One that brings a new key is the
 *   chord being found: it counts for nothing and no event is returned. A chord is asked for from its beginning when play
 *   comes to its step, by whatever way, and when play is resumed: what was heard of it before is forgotten then. (The
 *   note matcher sends its list only when a key has been added to it, so none of its events is ever a try.) In
 *   play-along mode, where the clock moves play on, these events are ignored.
 * - The step before, struck once more (wait mode). An 'unclear' event for the current step that names keys, all of them
 *   keys of the step play has just gone on from and not all keys of the current one, is no try, and a 'wrong' one counts
 *   for nothing, when the strike was made within 3.5 s after play went on and no key has been heard yet that only the
 *   current step has: a 'repeat' event is returned instead. A key that is wrong for sure is let off like that only
 *   after a step of two keys or more that took more than one strike to complete (0.4 s or more from the first that
 *   brought a key of it to the last), because whoever has found a chord key by key strikes it whole. After a chord
 *   struck as one it is more likely a slip at the current step, whose keys often lie beside those of the step before.
 *   (The note matcher says nothing of these keys for one second.) After a `seek`, a `setLoop` that moved play and a
 *   pause there is no step before.
 * After a count-in none of these counts for anything, and none is passed on, when its strike was made more than
 * 0.18 s before the step counted in to falls due. (No window is wider, and that step has none before it that would
 * make its own narrower on this side.) A 'match' among them has taken the source on to the next step: it is called
 * back by a target() that is null until the next call that returns events, and is then as it was.
 *
 * `tick(now)` lets time pass; call it every frame. In play-along mode it announces the beats of the count-in
 * and that the source is to listen, and gives up ('miss') the steps whose time has gone by. In wait mode it returns
 * nothing.
 *
 * The count-in (play-along). Play is counted in at the tempo being played, in the time signature where it
 * starts, and in the bar: there is a beat on every beat from a bar line up to the step play starts at, the beat
 * an entry off the beat hangs from included, and whole bars are counted before the step's own until the beats
 * are `countInBeats` or more. In 4/4 the default of four gives the four beats of the bar before a step on a bar
 * line, seven beats (a bar and three) before a step on the fourth beat, and five before a step half a beat after
 * a bar line, the fifth on that bar line. A step up to a tenth of a beat, or 40 ms, after a beat is that beat as
 * somebody has struck it, and is counted in like one on it. A pickup bar, bar 0 of a chart, counts as the end of
 * a whole bar of the time signature after it. Each beat is announced by a 'countin' event 0.15 s before it falls,
 * by whichever call that returns events comes first, so that its click can be scheduled on the audio clock; the
 * first beat falls 0.15 s after play is started, for the same reason. A beat once announced is not taken back:
 * when `seek` or `setLoop` moves play or `pause` stops it, a click already scheduled for later is the caller's to
 * silence, and when the tempo is changed, a beat announced before the change keeps the time it was given.
 *
 * Timing in play-along mode. A step is due when the song clock reaches its time. When a strike was made is
 * `now` less the reporting time its event states (`time - onsetTime`) less the delay, and how far that is from
 * the moment the step was due is its `offset`. The step's window is 45 percent of the gap to the nearer
 * neighbouring step at the tempo being played, but at least 60 and at most 180 ms, either side of that moment:
 * a match whose strike falls inside it is a 'hit', one before it 'early', one after it 'late'. The delay is
 * `state.latency` once it is known (`state.latencyKnown`): given as the `latency` option, or measured from three
 * strikes. Until then nothing is known of it but that it lies between 0 and 0.35 s, and a strike gets the benefit
 * of the doubt: it is timed with the delay, of those, that puts it nearest the moment its step was due. So a
 * strike is called early or late, and its `offset` is other than 0, only if it was so whatever the delay is.
 * A chord that is rolled (one hand strikes its keys one after the other, with more than 55 ms from the first to the last)
 * is matched with its last key. It is in time from when its first key is due until its last one is: its `offset` is 0
 * all the while, and counted from the nearer of the two before and after. It is waited for from its last key on, and
 * tells nothing of the delay.
 * `tick` gives a step up when a strike that still counts could no longer be reported, going by
 * `state.latency` and the reporting time of the source's latest matches (80 ms until it has made three). Where
 * the next step leaves room, a strike counts until 100 ms after the window, but not into the window of the next
 * step. Where it leaves less than the window, a strike counts until three fifths of the slack after the step
 * was due (at most the window), the slack being the gap to the next step less the reporting time. `handle`
 * gives nothing up: a match for the current step counts however early or late it comes, but for what is struck
 * during a count-in (see there; the delay is taken off for that as far as it is known, and not at all while it is
 * a guess), and but for a strike of the step before. In a run of equal chords every strike fits every step. One that is
 * nearer to the time of the step before is that step's own when it was given up without one, or when the one it got
 * fitted it less well (that was the strike of the step before it, come late): it counts for nothing here, adds to the
 * measure of the delay, and is told by an 'again' event.
 *
 * Loops in play-along mode. The loop comes round when its last step is finished. With a count-in, play then
 * starts afresh: the count-in to its first step begins 0.15 s later. With `countInBeats` 0 the song keeps time
 * instead. The loop is then the whole bars its steps span, from the bar line at or before its first step to the
 * first bar line after its last (a pickup bar counting as the end of a whole bar), and the song clock goes back
 * by their length: the first step falls due again that long after the last time, wherever the last step was
 * struck. Its last step and its first are then neighbours like any two steps, for the timing window, for giving
 * up and for a strike that comes late. Passes that went by whole while no call was made are not played.
 *
 * `skip(now)` gives up the current step as 'skipped' and moves on. `pass(now)` finishes it as 'unconfirmed' and
 * moves on: the player says the step was played, and nothing confirmed it. Both do so in either mode, and neither
 * touches the song clock of play-along mode.
 *
 * `setAutoAdvance(tries)` sets after how many tries at a step wait mode moves on without the step
 * confirmed: 0 is never, and any other number is that many, fractions dropped (2.9 is 2, and less than 1 is
 * never). Anything that is not a finite number from 0 up is ignored. The tries are the strikes counted on the
 * current go at the step, `results[i].unclear`: the `handle` that takes the one which brings them to the number
 * returns its 'unclear' event and then the 'advance' with status 'unconfirmed'. A number set while a step is
 * being tried holds from that step's next strike that is counted, which moves play on if the step has had as many
 * by then, more included. Wrong strikes never count towards it, and play-along mode, where the clock moves play on,
 * never does this.
 *
 * `pause(now)` stops play where it is and `resume(now)` takes it up again at the same step. While paused,
 * `state.paused` is true and `target()` is null; `handle`, `tick`, `skip` and `pass` do nothing and return no
 * events, so that nothing the source reports is counted and no step is finished or given up, however long the
 * pause; and the song of play-along mode stands still at the song time `pause` found it at. `pause` itself
 * finishes nothing either: a step whose time was up but that no `tick` had given up yet is still the step to
 * play. `resume` leaves the results as they stand, the wrong and unclear strikes counted at the current step
 * included, and the streak too. In play-along mode play then starts at that step as it starts anywhere: after a
 * count-in of its own, whose first beat falls 0.15 s after `resume`, or with the step due at once when no
 * count-in is asked for; the beats left of a count-in that was paused are never announced, and a strike for a
 * step given up before the pause is no longer taken for that step coming late. `seek`, `setLoop`,
 * `setTempoScale` and `setAutoAdvance` do their work while paused and leave play paused: where a `seek` put it
 * is where `resume` starts, at the tempo set by then. Only a session that is running can be paused: `pause` does
 * nothing before `start`, once done or when paused already, `resume` does nothing unless paused, and `start`
 * does nothing while paused. A call that does nothing does not take its time in either: the times of the ticks
 * that go on during a pause are never seen.
 *
 * `seek(stepIndex, now)` moves play to a step, clamped into the loop or the chart: the results from that step
 * on are cleared for another go, the streak ends, play-along counts in again, and a session that was done runs
 * again. Before `start` it only chooses where play will start.
 *
 * `setLoop(loop, now)` plays the steps `from` to `to` (inclusive, clamped into the chart, taken in either order)
 * round and round, or the whole chart once with `null`. If play is outside the new loop it moves to its start
 * as `seek` would; otherwise nothing else changes. `now` may be left out, like any other.
 *
 * `setTempoScale(scale, now)` sets the fraction of the written tempo play-along runs at (0.1 to 4; anything
 * that is not a positive number is ignored). The song does not jump: it carries on from where it is.
 *
 * `state` is one live object, updated in place by every call; read it, do not write to it.
 * - `mode`, `running` (started and not done; it stays true while paused), `paused` (between `pause` and
 *   `resume`), `done`, `tempoScale`, `loop` ({ from, to } as clamped, or null), `autoAdvance` (the number of
 *   tries as `setAutoAdvance` read it: whole, 0 for never).
 * - `position`: the index of the current step; `chart.steps.length` once done.
 * - `songTime`: seconds at the written tempo. In wait mode the time of the current step (the chart's duration
 *   once done). In play-along mode it runs with `now`, stands still while paused and stops when the session is
 *   done. Play starts with it at the time of the step play starts at, or, with a count-in, 0.15 s of the caller's
 *   clock before the first beat of that (less than the step's time, and possibly negative); before `start` it
 *   stands there, and `resume` puts it there again. When a loop without a count-in comes round, it goes back by
 *   the length of the loop.
 * - `results[i]`: `{ status, offset, wrong, unclear }` for the latest go at step i. `status` is 'pending',
 *   'hit', 'early', 'late', 'miss', 'skipped' or 'unconfirmed'; in wait mode a matched step is always a 'hit'.
 *   `offset` is how far from its time the step was struck in play-along mode, in real seconds after the delay is
 *   taken off (negative is early), and null when that is unknown: wait mode, steps not matched. `wrong` counts
 *   the wrong strikes made while it was the current step, and `unclear` those that were tries without being wrong: the
 *   unclear ones, and the ones that brought nothing new of its chord (see 'progress'). A step about to be played again
 *   (after a `seek`, or when the loop comes round) is 'pending' again, with nothing counted.
 * - `stats`: `{ hits, early, late, misses, skipped, unconfirmed, wrong, streak, bestStreak, accuracy }`. The
 *   counts are always the tally of `results`: in a loop they hold the pass being played, not the ones before it.
 *   `streak` is the hits in a row since the last wrong strike, the last step mistimed, missed, skipped or left
 *   unconfirmed, or the last `seek`; `bestStreak` the longest of the session. `accuracy` is hits / (steps
 *   finished + wrong strikes), 1 while nothing has been tried: an unconfirmed step is a step finished and no
 *   hit, and unclear strikes are not counted at all.
 * - `latency`: the delay being compensated in play-along mode, in seconds (0 to 0.35). It is the `latency`
 *   option, or a guess of 0.08 when there was none, until three strikes have been timed; then the median of
 *   the offsets of the last 25: those of the steps matched, and of the steps struck just too late to be.
 * - `latencyKnown`: whether `latency` is more than that guess: it was given as an option, or has been measured.
 *
 * The events returned by `handle`, `tick`, `skip` and `pass`, in the order things happened:
 * - `{ type: 'advance', step, status, offset }`: the step was finished and play moved on: by a match ('hit',
 *   'early', 'late'), by `skip` ('skipped'), or with nothing to confirm it ('unconfirmed': by `pass`, by the
 *   try that made as many as `setAutoAdvance` says, or by a match that lists it as skipped).
 * - `{ type: 'miss', step }`: the step's time went by unmatched (play-along), and play moved on.
 * - `{ type: 'wrong', step, notes }`: a wrong strike against the step; `notes` is the source's guess at the keys.
 *   With `counted: false` it was not the step, but whether it was a slip is not known yet (see `handle`).
 * - `{ type: 'unclear', step, notes, tries }`: an unclear strike at the step, or one that brought nothing new of its
 *   chord; `notes` is the source's guess at the keys, which may be none, or the keys of the chord that count, and
 *   `tries` how many tries the step has had on this go (`results[step].unclear`), this one included. With
 *   `counted: false` this one is not: it was no try, for all the source can tell.
 * - `{ type: 'repeat', step, status, notes }`: a strike was `step` once more, which play has just gone on from (wait
 *   mode): nothing is counted, there or at the step play is on. `status` is how that step had ended ('hit', or
 *   'unconfirmed', 'skipped'); `notes` as in the event of the source.
 * - `{ type: 'again', step }`: a match for `step` was the strike of the step before, which has all its keys (play-along):
 *   play stays, and the source, which has gone on to the next step, is to be given `target()` once more.
 * - `{ type: 'target', step }`: `target()` is another one although play has not moved: the count-in to `step` has
 *   come so far that the source is to listen for it, or the source has to be called back (see `handle`).
 * - `{ type: 'loop', step, pass, summary }`: the loop came round to its first step `step` for the `pass`-th
 *   time; `summary` is the Summary of the pass just finished.
 * - `{ type: 'done', step, summary }`: the last step `step` (null for an empty chart) was finished and the
 *   session is over; `summary` is the Summary of the whole chart.
 * - `{ type: 'countin', step, beat, of, barBeat, downbeat, time }`: beat `beat` of the `of` beats counted in
 *   before `step` is about to fall, at `time` on the clock of `now`: the moment to schedule its click for.
 *   `barBeat` is the beat of the bar it falls on, from 1, and `downbeat` whether that is the first, the one to
 *   accent; beat 1 always is. A beat that fell before the call was made (calls came more than 0.15 s apart)
 *   is still announced, with the time it fell at.
 */
export function createSession(chart, options) {
  const {
    mode = 'wait', loop = null, tempoScale = 1, countInBeats = 4, startStep = 0, autoAdvance = 0, lookahead = LOOKAHEAD, latency,
  } = options && typeof options === 'object' ? options : {};
  const steps = chart && Array.isArray(chart.steps) ? chart.steps.map((step) => step || {}) : [];
  const sections = chart && Array.isArray(chart.sections) ? chart.sections : [];
  const count = steps.length;
  const times = stepTimes(steps);
  const rolls = steps.map(rollOf);
  // What the chart says of the hand that is not practised, in the order its notes are struck, and
  // of its bar lines, in ticks, for the targets of a loop (alsoRound). A chart put together by hand
  // may say nothing of either.
  const otherHand = (chart && Array.isArray(chart.context) ? chart.context : [])
    .filter((note) => note && Number.isFinite(note.tick))
    .map(({ tick, midi }) => ({ tick, midi }))
    .sort((a, b) => a.tick - b.tick);
  const barLines = (chart && Array.isArray(chart.bars) ? chart.bars : []).map((bar) => (bar ? bar.tick : NaN)).filter(Number.isFinite);
  const ppq = chart && chart.song ? chart.song.ppq : NaN;
  // How far ahead of a step a chord struck with it may begin, as the chart has it: a 64th note.
  const spread = Number.isFinite(ppq) && ppq > 0 ? ppq / 16 : 0;
  const timed = mode === 'tempo';
  const queued = Number.isInteger(lookahead) && lookahead >= 0 ? lookahead : LOOKAHEAD;
  const countIn = Number.isFinite(countInBeats) ? clamp(Math.floor(countInBeats), 0, COUNT_IN_MAX) : 4;

  const delayGiven = Number.isFinite(latency);
  const latencies = createRunningMedian(LATENCY_STEPS, LATENCY_MIN_STEPS);
  const reports = createRunningMedian(REPORT_EVENTS, REPORT_MIN_EVENTS);
  // What each step has cost over the whole session; unlike the results, never cleared.
  const trouble = steps.map(() => ({ wrong: 0, misses: 0 }));

  const stats = { hits: 0, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0, streak: 0, bestStreak: 0, accuracy: 1 };
  const state = {
    mode: timed ? 'tempo' : 'wait',
    running: false,
    paused: false,
    done: false,
    position: 0,
    songTime: 0,
    tempoScale: 1,
    loop: null,
    autoAdvance: triesOf(autoAdvance) ?? 0,
    results: steps.map(() => ({ status: 'pending', offset: null, wrong: 0, unclear: 0 })),
    stats,
    latency: delayGiven ? clamp(latency, 0, LATENCY_MAX) : LATENCY_DEFAULT,
    latencyKnown: delayGiven,
  };

  let scale = 1;
  // The range being played: the loop, or the whole chart.
  let first = 0;
  let reached = 0; // the farthest step play has come to since the player last took it somewhere
  let aside = []; // results of steps gone back over, by step, until they are played anew
  let last = count - 1;
  let looping = false;
  // Set while the loop is one that is played round in time (play-along with no count-in), null otherwise:
  // { start (song time of the bar line it begins on), length (seconds of song: the bars it spans),
  // gap (seconds of song from its last step to its first coming round) }.
  let seam = null;
  let lap = 0; // seconds of song from a step of the loop to the same step a time round later
  // While there is a loop: the keys its steps may be struck with, where that is not the chart's
  // list (see alsoRound). By step.
  let roundAlso = new Map();
  let packed = null; // all steps as a source is told of those long gone by: { list, ends: where each step ends in it }; see `goneBy`
  let passes = 0; // times the loop has come round
  let lastNow = -Infinity;
  // The song clock of play-along mode: song time `anchorSong` was reached at `anchorNow`.
  let anchorNow = 0;
  let anchorSong = 0;
  // The count-in play last (re)started with, null when it had none: { step, beat (seconds of song),
  // num (beats in a bar), of (beats counted), start (song time of the first), next (beats made into
  // events so far), fallen (the events of beats that fell before a change of tempo, yet to be returned) }.
  let lead = null;
  let deaf = false; // whether the source is without a target because a count-in has still some way to go
  // After a jump the source may still report strikes from where play was: until a match has come
  // that shows it listening for the very step play is on, by naming that step or by listing it as
  // the one it jumped over, no other match is believed.
  let strict = false;
  // The steps given up in a row just before the step play is on, oldest first, for as long as
  // their strikes may still come late (see comesLate): { step, due (when it fell due, on the clock
  // of `now`), keys (those not heard since), timed (one of them has measured the delay) }.
  let gone = [];
  // The step play has come from without a break: { step, away (how far from its time it was struck, in
  // real seconds; Infinity when it was given up without a strike) }.
  let came = null;
  let lastTry = -Infinity; // when the strike was made that counted last as a try at the current step
  let tried = []; // its tries: { at (when it was made), faint }
  const had = new Set(); // the keys of the current step that a strike has brought since the source was asked for it
  let begun = null; // when the first strike was made that brought one of them
  // In wait mode the step play has just gone on from: { step, status, keys, at (when play went on), found (whether it was
  // completed by more than one strike) }.
  let behind = null;
  let doubtful = null; // the keys of the last strike at the current step that may have been the player going on
  const owed = []; // events from calls that return nothing, for the next call that does

  // The time of a call: never backwards, never NaN and never beyond CLOCK_MAX, whatever is passed in.
  function clock(now) {
    const given = Number.isFinite(now) ? clamp(now, -CLOCK_MAX, CLOCK_MAX) : NaN;
    if (given > lastNow) lastNow = given;
    else if (lastNow === -Infinity) lastNow = 0;
    return lastNow;
  }

  const songAt = (t) => anchorSong + (t - anchorNow) * scale;
  const clockOf = (songTime) => anchorNow + (songTime - anchorSong) / scale;

  // The whole bars a stretch of steps spans, for playing it round in time: from the bar line at
  // or before its first step to the first bar line after its last.
  function seamOf(from, to) {
    const head = placeInBar(chart, steps[from]);
    const tail = placeInBar(chart, steps[to]);
    const start = times[from] - head.into * head.beat;
    const length = times[to] + (tail.num - tail.into) * tail.beat - start;
    return { start, length, gap: times[from] + length - times[to] };
  }

  // The keys of a step: those to strike, ascending, each once.
  const keysOf = (index) => keyList((Array.isArray(steps[index].notes) ? steps[index].notes : []).map((note) => note && note.midi));

  // Where a step is in the song, in ticks: NaN, which no tick is before or after, when the chart does not say.
  const tickOf = (index) => (Number.isFinite(steps[index].tick) ? steps[index].tick : NaN);

  // The same for telling its bar: what is struck before the line of its bar is on it.
  function barTickOf(index) {
    const bar = barOf(chart, steps[index]);
    return bar && bar.tick > tickOf(index) ? bar.tick : tickOf(index);
  }

  // Adds to `keys` what the other hand strikes from tick `from` up to tick `to`, and returns them.
  function struckFrom(from, to, keys) {
    if (!(from < to)) return keys;
    let low = 0;
    let high = otherHand.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (otherHand[middle].tick < from) low = middle + 1;
      else high = middle;
    }
    for (; low < otherHand.length && otherHand[low].tick < to; low++) keys.push(otherHand[low].midi);
    return keys;
  }

  // The keys the steps of a loop may be struck with, where that is more than the chart lists: what
  // their targets have in `also`, by step. The chart lists for every step what the other hand
  // strikes from the step before it until the step after it, as the song is written. Round a loop
  // the step before the first is the last: from the moment that one is struck the first is the step
  // waited for, while the other hand plays the loop to its end and takes it up again from its
  // start. So the first step is given, on top of its own list:
  // - the list of the last step: what the other hand strikes around that one;
  // - of the notes of the other hand, those struck from the last step on (a 64th note sooner, as
  //   early as a chord struck with it may begin) until the loop is over: at the step that follows
  //   in the chart, or at the first bar line after the last step where that comes later (a loop is
  //   played as the whole bars it spans, see seamOf). The list of the last step holds most of
  //   them, but not the keys that step strikes itself, nor what comes after the step that follows;
  // - and those struck from the bar line the loop begins on until its first step, which is
  //   further back than the chart's list reaches when the loop begins in the middle of a bar.
  // A key of the first step itself is a key to strike, whatever else it is, and is left out.
  //
  // Left out, it is struck twice where the other hand strikes it as well, and the strike that comes
  // first counts for the step: the other one may find the next step waited for. The chart lists
  // such a key with the step after, and hands it on again while the steps strike it themselves.
  // It does so in the order of the song. Here the same is done in the order of the loop, from what
  // the other hand strikes around each of its steps: so the last step hands on to the first, and
  // the first, which has the seam around it, to the second. A step is given what is handed to it.
  function alsoRound(from, to) {
    const lists = new Map();
    const firstTick = tickOf(from);
    const lastTick = tickOf(to);
    // The bars the loop spans: from the last bar line at or before its first step to the first
    // one after its last step, the last bar of the song going on to its end.
    let begins = -Infinity;
    let barEnds = Infinity;
    const [firstIn, lastIn] = [barTickOf(from), barTickOf(to)];
    for (const line of barLines) {
      if (line <= firstIn && line > begins) begins = line;
      if (line > lastIn && line < barEnds) barEnds = line;
    }
    // Where the chart has no bar line to go by, a loop begins with its first step, and is over
    // with the step that follows its last.
    if (begins === -Infinity) begins = firstTick;
    const follows = to + 1 < count ? tickOf(to + 1) : Infinity;
    const over = barLines.length && !(follows > barEnds) ? barEnds : follows;
    // What the other hand strikes while the first step is waited for, where the loop comes round.
    const seam = struckFrom(begins, firstTick, struckFrom(lastTick - spread, over, []));
    // The keys handed on to the step in hand: twice round, for the first step is handed what
    // the last has only after a time round. (Nothing more comes of a third: a key still handed
    // on then is one that every step of the loop strikes.)
    let handed = [];
    for (let pass = 0; pass < 2; pass++) {
      for (let index = from; index <= to; index++) {
        const own = keysOf(index);
        const around = [...handed];
        if (index === from) {
          around.push(...seam);
          const listed = [...keyList(steps[from].also), ...keyList(steps[to].also), ...around];
          if (pass) lists.set(index, keyList(listed).filter((key) => !own.includes(key)));
          if (from < to) struckFrom(firstTick, tickOf(from + 1), around);
        } else {
          // A step that is handed nothing it does not strike itself keeps the list of the chart, as it is.
          const more = handed.filter((key) => !own.includes(key));
          if (pass && more.length) lists.set(index, keyList([...keyList(steps[index].also), ...more]));
          struckFrom(tickOf(index - 1) - spread, index + 1 < count ? tickOf(index + 1) : Infinity, around);
        }
        handed = keyList(around).filter((key) => own.includes(key));
      }
    }
    return lists;
  }

  function setRange(range) {
    const from = range && typeof range === 'object' ? range.from : NaN;
    const to = range && typeof range === 'object' ? range.to : NaN;
    looping = count > 0 && typeof from === 'number' && typeof to === 'number' && !Number.isNaN(from) && !Number.isNaN(to);
    first = looping ? clamp(Math.floor(Math.min(from, to)), 0, count - 1) : 0;
    last = looping ? clamp(Math.floor(Math.max(from, to)), 0, count - 1) : count - 1;
    state.loop = looping ? { from: first, to: last } : null;
    seam = timed && looping && !countIn ? seamOf(first, last) : null;
    lap = looping ? seamOf(first, last).length : 0;
    roundAlso = looping ? alsoRound(first, last) : new Map();
    packed = null;
  }

  // The step played after `index`: the next one, the first of the loop after its last, -1 after the end.
  function following(index) {
    if (index < last) return index + 1;
    return looping ? first : -1;
  }

  // Is step `index` one that a source is told of although it lies behind its queue? (When that goes round a loop, none is.)
  const isFar = (index) => !timed && queued > 0 && index > state.position + queued && index <= last
    && index - state.position - queued <= AROUND.steps && times[index] - times[state.position] <= AROUND.seconds;

  // How far ahead of play the step `id` is: 0 for the current step, up to `queued` down the source's queue, more behind that; -1
  // when the source was not told of it.
  function stepsAhead(id) {
    let index = state.position;
    for (let ahead = 0; ahead <= queued && index >= 0; ahead++) {
      if (index === id) return ahead;
      index = following(index);
    }
    return isFar(id) ? id - state.position : -1;
  }

  // The steps on the way to the one `ahead` of play, in playing order: the current step and those
  // after it, up to the one before that step. They are what a match for it finishes.
  function wayTo(ahead) {
    const way = [];
    for (let index = state.position; way.length < ahead; index = following(index)) way.push(index);
    return way;
  }

  const targetOf = (index) => ({
    id: index,
    notes: keysOf(index),
    held: keyList(steps[index].held),
    also: roundAlso.has(index) ? [...roundAlso.get(index)] : keyList(steps[index].also),
  });

  // What a source is told in wait mode on top of the current target and its queue `then`: the time of each, which goes on
  // round a loop as if that were written out, and the steps before and behind them.
  function around(then) {
    const here = times[state.position];
    let round = 0;
    then.forEach((target, i) => {
      if (target.id <= (i ? then[i - 1].id : state.position)) round += lap;
      target.time = times[target.id] + round;
    });
    const placed = (index) => ({ ...targetOf(index), time: times[index] });
    const past = [];
    for (let index = state.position - 1; index >= 0 && here - times[index] <= AROUND.seconds && past.length < AROUND.steps; index--) {
      past.unshift(placed(index));
    }
    const far = [];
    for (let index = state.position + queued + 1; isFar(index); index++) far.push(placed(index));
    const old = goneBy(state.position - past.length);
    return { time: here, past, far, piece: packed.list, bars: packed.bars, hands: packed.hands, back: first, front: Math.max(reached, state.position), last, ...(old.length ? { old } : {}) };
  }

  // The steps before step `until`, packed into one list of numbers, for a list of a thousand targets with every call would cost a
  // slow device more than the step it is made for: of each step its time, then how many keys it has, how many are held with it
  // and how many the other hand may strike, each count with those keys behind it.
  function goneBy(until) {
    if (!packed) {
      const list = [];
      const ends = [0];
      for (let index = 0; index < count; index++) {
        const { notes, held, also } = targetOf(index);
        list.push(times[index], notes.length, ...notes, held.length, ...held, also.length, ...also);
        ends.push(list.length);
      }
      packed = { list: Float64Array.from(list), ends, bars: steps.map((step, i) => (i && steps[i - 1].bar === step.bar ? 0 : 1)), hands: steps.flatMap((step, i) => keysOf(i).map((key) => step.notes.reduce((both, note) => both | (note.midi !== key ? 0 : note.hand === 'L' ? 1 : 2), 0))) };
    }
    return packed.list.slice(0, packed.ends[until]);
  }

  // Whether play is under way: started, not paused and not done.
  const playing = () => state.running && !state.paused;

  function rate() {
    const finished = stats.hits + stats.early + stats.late + stats.misses + stats.skipped + stats.unconfirmed;
    stats.accuracy = accuracyOf(stats.hits, finished, stats.wrong);
  }

  // Makes a step 'pending' again and takes what it had added out of the stats.
  function clear(index) {
    const result = state.results[index];
    if (result.status !== 'pending') stats[COUNTER[result.status]] -= 1;
    stats.wrong -= result.wrong;
    result.status = 'pending';
    result.offset = null;
    result.wrong = 0;
    result.unclear = 0;
  }

  function settle(index, status, offset) {
    const result = state.results[index];
    result.status = status;
    result.offset = offset;
    stats[COUNTER[status]] += 1;
    stats.streak = status === 'hit' ? stats.streak + 1 : 0;
    stats.bestStreak = Math.max(stats.bestStreak, stats.streak);
    if (NOT_GOT.includes(status)) trouble[index].misses += 1;
    rate();
  }

  function summarize(from, to) {
    const counts = { played: 0, hits: 0, early: 0, late: 0, misses: 0, skipped: 0, unconfirmed: 0, wrong: 0 };
    const total = { steps: Math.max(0, to - from + 1), ...counts };
    const bySection = new Map();
    const hardest = [];
    for (let i = from; i <= to; i++) {
      const { status, wrong } = state.results[i];
      const finished = status !== 'pending';
      total.wrong += wrong;
      if (finished) {
        total.played += 1;
        total[COUNTER[status]] += 1;
      }
      const index = steps[i].section;
      if ((finished || wrong) && Number.isInteger(index) && sections[index]) {
        if (!bySection.has(index)) {
          const label = String(sections[index].label ?? '');
          const name = String(sections[index].name ?? label);
          bySection.set(index, { section: index, label, name, played: 0, hits: 0, unconfirmed: 0, wrong: 0 });
        }
        const section = bySection.get(index);
        section.played += finished ? 1 : 0;
        section.hits += status === 'hit' ? 1 : 0;
        section.unconfirmed += status === 'unconfirmed' ? 1 : 0;
        section.wrong += wrong;
      }
      if (trouble[i].wrong + trouble[i].misses) hardest.push({ step: i, ...trouble[i] });
    }
    hardest.sort((a, b) => b.wrong + b.misses - (a.wrong + a.misses) || a.step - b.step);
    return {
      ...total,
      accuracy: accuracyOf(total.hits, total.played, total.wrong),
      bestStreak: stats.bestStreak,
      sections: [...bySection.values()].map((section) => ({
        ...section,
        accuracy: accuracyOf(section.hits, section.played, section.wrong),
      })),
      trouble: hardest.slice(0, TROUBLE_STEPS),
    };
  }

  // The count-in to a step. The beats from the bar line of the step's own bar up to the step are
  // all counted, and whole bars before them until that makes `countIn` beats or more: a count
  // begins on a bar line, where a player hears "one", and leaves no beat silent before an entry
  // that comes off the beat.
  function countInTo(index) {
    const { beat, num, into } = placeInBar(chart, steps[index]);
    const ownBar = Math.ceil(into - Math.max(LATE_ON_BEAT, LATE_ON_QUICK_BEAT / beat));
    const of = ownBar + Math.ceil(Math.max(0, countIn - ownBar) / num) * num;
    return { step: index, beat, num, of, start: times[index] - (of - ownBar + into) * beat, next: 0, fallen: [] };
  }

  // Sets the song clock for play to start at a step at time `t`: the step falls due at once, or
  // when its count-in has run.
  function cue(index, t) {
    lead = countIn ? countInTo(index) : null;
    deaf = lead !== null;
    anchorNow = t;
    anchorSong = lead ? lead.start - COUNT_IN_NOTICE * scale : times[index];
    state.songTime = anchorSong;
  }

  // The source is asked for a step from its beginning: what it has heard of one before counts no more.
  function forget() {
    had.clear();
    begun = null;
  }

  // Makes a step the current one, to be played from there afresh: no step from the current one
  // on ever holds a result, which is what keeps the stats the tally of the results.
  function place(index) {
    state.position = index;
    lastTry = -Infinity;
    tried = [];
    forget();
    behind = null;
    doubtful = null;
    for (let i = index; i < count; i++) clear(i);
    rate();
  }

  // Starts play at a step: nothing of what went before reaches into it.
  function enter(index, t) {
    place(index);
    gone = [];
    came = null;
    if (timed) cue(index, t);
    else state.songTime = times[index];
  }

  // Brings a loop that is played round in time back to its first step. The song clock goes back
  // by the length of the loop and is anchored afresh at `t`, where no sum of large numbers blurs
  // it. If more than a whole pass has gone by since the last step was due (no call was made all
  // that while), the song is put in the pass that is going by now: passes nobody saw are not
  // replayed, and a call however late finds the end of its work. (A time so far on that the song
  // time is past all numbers says nothing of where in a pass it is: the pass begins.)
  function comeRound(t) {
    let song = songAt(t) - seam.length;
    if (song >= seam.start + seam.length) song = seam.start + (Number.isFinite(song) ? (song - seam.start) % seam.length : 0);
    anchorNow = t;
    anchorSong = song;
    state.songTime = song;
    place(first);
  }

  // A jump breaks the run: the streak ends, and what the source reports next may be from before it.
  function jump(index, t) {
    reached = index;
    aside = [];
    strict = true;
    stats.streak = 0;
    enter(index, t);
  }

  function finish(out) {
    state.running = false;
    state.done = true;
    state.position = count;
    if (!timed && count) state.songTime = Math.max(times[count - 1], Number.isFinite(chart.duration) ? chart.duration : 0);
    out.push({ type: 'done', step: count ? count - 1 : null, summary: summarize(0, count - 1) });
  }

  // Leaves the step just finished: on to the next, round to the start of the loop, or to the end.
  function moveOn(out, t) {
    reached = Math.max(reached, state.position);
    if (state.position < last) {
      state.position += 1;
      lastTry = -Infinity;
      tried = [];
      forget();
      doubtful = null;
      if (!timed) state.songTime = times[state.position];
    } else if (looping) {
      passes += 1;
      out.push({ type: 'loop', step: first, pass: passes, summary: summarize(first, last) });
      if (seam) comeRound(t);
      else enter(first, t);
    } else {
      finish(out);
    }
  }

  // Whether a strike made at `struck` can be a step given up coming late: no delay the session
  // allows for explains a longer wait.
  const inReach = (entry, struck) => struck - entry.due <= LATENCY_MAX + windowOf(entry.step);

  function complete(status, offset, out, t, struck = t) {
    const step = state.position;
    const found = begun !== null && struck - begun >= TRY_GAP;
    if (doubtful && !NOT_GOT.includes(status)) charge(doubtful, out);
    // A step given up joins the row of those that may still come late, less the ones out of reach
    // even of a strike reported as slowly as can be. A step finished any other way ends the row.
    gone = status === 'miss' ? gone.filter((entry) => inReach(entry, t - REPORT_LIMIT)) : [];
    if (status === 'miss') gone.push({ step, due: clockOf(times[step] + rolls[step]), keys: targetOf(step).notes, timed: false });
    settle(step, status, offset);
    came = { step, away: status === 'miss' ? Infinity : Math.abs(offset ?? 0) };
    out.push(status === 'miss' ? { type: 'miss', step } : { type: 'advance', step, status, offset });
    moveOn(out, t);
    if (!timed) behind = { step, status, keys: keysOf(step), at: t, found };
  }

  // Half the width of a step's timing window, in real seconds at the tempo being played. The
  // neighbours are those the step has in the chart; in a loop played round in time, its last
  // step and its first are neighbours as well.
  function windowOf(index) {
    const before = index > 0 ? times[index] - times[index - 1] : Infinity;
    const after = index < count - 1 ? times[index + 1] - times[index] : Infinity;
    const round = seam && (index === first || index === last) ? seam.gap : Infinity;
    return clamp((WINDOW_SHARE * Math.min(before, after, round)) / scale, WINDOW_MIN, WINDOW_MAX);
  }

  // How far from being in time a strike is that was made `away` real seconds after its step fell due
  // (delay taken off): a chord that is rolled is in time until its last key is due as well.
  const offBy = (index, away) => (away > 0 ? Math.max(0, away - rolls[index] / scale) : away);

  // How long after it was due (delay taken off) a step is waited for before it is given up, in
  // real seconds. Giving up makes the source listen for the next step, and that moment parts the
  // strikes: one made less than the report time before it is heard too late to count for this
  // step, and one made at any time before it cannot count for the next. What there is to share
  // out is the `slack`: the time from when a strike made right on time is reported to when the
  // next step falls due.
  // - Where the slack allows, both steps get their whole window, and a strike up to LATE_ROOM
  //   after this step's window still counts for it, as 'late', if that leaves the next window whole.
  // - In fast passages it does not. Late strikes then get LATE_SHARE of the slack, though no more
  //   than the window: any step may be struck a little late, while a strike of the next step is
  //   lost only after a step that was not struck at all. They do not get all of it, because a
  //   strike lost that way has its own step given up in turn, and so on down the run.
  // - A step is never given up before a strike made right on time can have been reported.
  // - A chord that is rolled is struck with its last key: all this is reckoned from when that is due.
  // The last step of the range has nothing close behind it (the end, or the count-in of the
  // loop), unless the loop is played round in time: then its first step is the next.
  function patience(index) {
    const report = reports.value() ?? REPORT_DEFAULT;
    const window = windowOf(index);
    const closing = index >= last;
    if (closing && !seam) return report + window + LATE_ROOM;
    const slack = ((closing ? seam.gap : times[index + 1] - times[index]) - rolls[index]) / scale - report;
    const room = slack - windowOf(closing ? first : index + 1);
    const late = room >= window ? Math.min(window + LATE_ROOM, room) : clamp(LATE_SHARE * slack, 0, window);
    return report + late;
  }

  // How long the source took to report the strike of an event, by the event's own account; null when it gives none.
  function reportTime(event) {
    if (!Number.isFinite(event.time) || !Number.isFinite(event.onsetTime)) return null;
    return clamp(event.time - event.onsetTime, 0, REPORT_LIMIT);
  }

  // When the strike of an event was made, on the clock of `now`, as far as the source can tell.
  const strikeTime = (event, t) => t - (reportTime(event) || 0);

  // Adds the raw offset of a strike to the measure of the delay, which is known once there are enough. (A chord that is
  // rolled tells how long the player took for it, and nothing of the delay.)
  function measure(raw, index) {
    if (rolls[index]) return;
    latencies.add(raw);
    const measured = latencies.value();
    if (measured === null) return;
    state.latency = clamp(measured, 0, LATENCY_MAX);
    state.latencyKnown = true;
  }

  // The source has found the player at another step of those already played: play goes on from there. What is known of the steps in
  // between stays with them until they are played anew.
  function goesAlong(event, t, out) {
    const from = state.position;
    if (timed || !Number.isInteger(event.id) || event.id < first || event.id > last || event.id === from) return;
    reached = Math.max(reached, from);
    strict = false;
    stats.streak = 0;
    const struck = event.struck || [];
    if (event.id < from) {
      for (let i = event.id; i < from; i++) if (state.results[i].status !== 'pending') aside[i] = { ...state.results[i] };
      enter(event.id, t);
      out.push({ type: 'back', from, step: event.id });
    } else {
      out.push({ type: 'back', from, step: event.id });
      while (state.position < event.id) {
        const kept = aside[state.position];
        complete(struck.includes(state.position) ? 'hit' : kept ? kept.status : 'unconfirmed', null, out, t);
        if (kept) state.results[state.position - 1].wrong = kept.wrong;
      }
    }
    complete(event.unsure ? 'unconfirmed' : 'hit', null, out, t, strikeTime(event, t));
  }

  function onMatch(event, t, out) {
    // Even a stale match shows how slow the source is.
    if (reportTime(event) !== null) reports.add(reportTime(event));
    if (event.back) {
      goesAlong(event, t, out);
      return;
    }
    const ahead = stepsAhead(event.id);
    // The source gets ahead by matching, so the steps before the one it names were struck as
    // well. Their own events never came, and with them went all that was known of their timing.
    // Or it gets ahead by following a player who had moved on, and then it says which steps it
    // jumped over: those nothing confirmed. A step it lists that is not on the way was not jumped
    // over by this match, whatever became of it, so the list is only asked about the steps that are.
    const jumped = Array.isArray(event.skipped) ? event.skipped : [];
    // After a jump of play, a match from down the queue is believed only if its list shows the
    // source listening for the step play is on, and not for one where play was: it names that
    // step, and nothing that is not on the way. A source that jumps lists its own target first,
    // so one still where play was names a step off the way, even when its jump took it over the
    // step play is on. Were every match from down the queue ignored, play would stay behind a
    // source that has moved on, for good.
    // One for a step behind the queue is a player found again: such a source names every step passed over.
    if (ahead < 0) return;
    const way = wayTo(ahead);
    if (ahead > queued && !way.every((id) => jumped.includes(id))) return;
    if (strict && ahead > 0 && !(jumped.includes(state.position) && jumped.every((id) => way.includes(id)))) return;
    strict = false;
    for (let i = 0; i < ahead; i++) complete(jumped.includes(state.position) ? 'unconfirmed' : 'hit', null, out, t);
    if (!timed) {
      complete('hit', null, out, t, strikeTime(event, t));
      return;
    }
    const step = state.position;
    const raw = strikeTime(event, t) - clockOf(times[step]);
    // A guess at the delay would call strikes early that a keyboard reported the moment they were
    // made, and strikes late that came through slow audio. While the delay is not known, a strike
    // is timed with the delay, of all there can be, that puts it nearest its step.
    const delay = state.latencyKnown ? state.latency : clamp(raw, 0, LATENCY_MAX);
    const away = raw - delay;
    const offset = offBy(step, away);
    // In a run of equal chords a strike of the step before would be called an early one of this step, and so would every
    // right strike after it to the end of the run.
    if (ahead === 0 && came && came.step === step - 1 && targetOf(step).notes.every((key) => targetOf(step - 1).notes.includes(key))) {
      const back = clockOf(times[step]) - clockOf(times[step - 1]);
      if (Math.abs(offBy(step - 1, away + back)) < Math.min(Math.abs(offset), came.away)) {
        const late = gone.find((entry) => entry.step === step - 1);
        if (late) Object.assign(late, { timed: true, keys: [] });
        measure(raw + back, step - 1);
        out.push({ type: 'again', step });
        return;
      }
    }
    const window = windowOf(step);
    complete(offset < -window ? 'early' : offset > window ? 'late' : 'hit', offset, out, t);
    // A strike is judged by the delay measured before it, then adds to the measure.
    measure(raw, step);
  }

  // In play-along mode, a strike the source calls wrong may be a step given up just before, coming
  // late: keys of that step which have not been heard since, while a delay of up to LATENCY_MAX
  // could still explain the time. That is no wrong strike. It is too late to count for its step,
  // but its first key does measure the delay, and nothing else can when the delay is much longer
  // than assumed in a fast passage, where every strike then comes after its step has been given
  // up. The oldest step that fits is the one meant: strikes come in the order of the steps. (A
  // source may report the keys of a chord one by one.)
  function comesLate(event, t) {
    const keys = keyList(event.notes);
    const struck = strikeTime(event, t);
    gone = gone.filter((entry) => inReach(entry, struck));
    const late = keys.length ? gone.find((entry) => keys.every((key) => entry.keys.includes(key))) : undefined;
    if (!late) return false;
    late.keys = late.keys.filter((key) => !keys.includes(key));
    if (!late.timed) measure(struck - late.due, late.step);
    late.timed = true;
    return true;
  }

  // Counts a wrong strike against the current step.
  function charge(notes, out) {
    const step = state.position;
    state.results[step].wrong += 1;
    trouble[step].wrong += 1;
    stats.wrong += 1;
    stats.streak = 0;
    rate();
    out.push({ type: 'wrong', step, notes });
  }

  // A strike judged against a target play has left says nothing about the step play is on.
  const isStale = (event) => event.id != null && event.id !== state.position;

  // Whether a strike of these keys was the step before, which play has just gone on from, once more. It was not when it has a
  // key of neither step or can be the current step as well, nor when the player is at the current step already.
  function isRepeat(notes, event, t) {
    if (!behind || !notes.length || strikeTime(event, t) - behind.at > REPEAT_SPAN) return false;
    const asked = keysOf(state.position);
    if (!notes.every((key) => behind.keys.includes(key)) || notes.every((key) => asked.includes(key))) return false;
    return !asked.some((key) => had.has(key) && !behind.keys.includes(key));
  }

  const repeatEvent = (notes) => ({ type: 'repeat', step: behind.step, status: behind.status, notes });

  // Keeps the keys of the current step that a strike has brought.
  function bring(keys, struck) {
    const asked = keysOf(state.position);
    for (const key of keys.filter((one) => asked.includes(one))) had.add(key);
    if (begun === null && had.size) begun = struck;
  }

  // A key that may be the player going on with the song cannot be judged before play leaves the step. Struck after all,
  // the step tells that it was a slip. All such keys together count as one: the more there are, the likelier it is that
  // the player did go on, and that the step was only completed by keys of later ones.
  function onWrong(event, t, out) {
    if (event.behind || isStale(event) || comesLate(event, t)) return;
    const notes = keyList(event.notes);
    if (isRepeat(notes, event, t) && behind.found && behind.keys.length > 1) {
      out.push(repeatEvent(notes));
    } else if (event.counted === false) {
      doubtful = notes;
      out.push({ type: 'wrong', step: state.position, notes, counted: false });
    } else charge(notes, out);
  }

  // A strike the source could make nothing of: heard while the step was current, not the step for
  // all it can tell, and not clearly anything else either.
  function onUnclear(event, t, out) {
    if (event.behind || isStale(event)) return;
    const notes = keyList(event.notes);
    if (isRepeat(notes, event, t)) {
      out.push(repeatEvent(notes));
      return;
    }
    bring(notes, strikeTime(event, t));
    attempt(event, notes, t, out);
  }

  // A strike that brought some keys of the chord the step asks for, and not all. As long as each
  // brings one more, the chord is being found. One that adds none to those heard before comes from
  // somebody who strikes what there is to strike, while a key is not heard; and where none is missing
  // the source has heard them all and still does not take it for the step.
  function onProgress(event, t, out) {
    if (event.behind || timed || isStale(event)) return;
    const have = keyList(event.have);
    const grows = have.some((key) => !had.has(key)) && keyList(event.missing).length > 0;
    bring(have, strikeTime(event, t));
    if (!grows) attempt(event, have, t, out);
  }

  // A strike that may have been the step, and that nothing confirms. It is held against nobody, and
  // it is a try at the step only if it may well have been one (countsAsTry). In wait mode, where only
  // a match moves play on, a step that has had as many tries as were asked for is left unconfirmed,
  // and play moves on by itself.
  function attempt(event, notes, t, out) {
    const step = state.position;
    const result = state.results[step];
    const struck = strikeTime(event, t);
    if (!countsAsTry(event, struck - lastTry)) {
      out.push({ type: 'unclear', step, notes, tries: result.unclear, counted: false });
      return;
    }
    lastTry = struck;
    const span = state.autoAdvance ? FAINT_SPAN * state.autoAdvance : Infinity;
    const isRecent = (one) => struck - one.at <= span;
    tried.push({ at: struck, faint: Boolean(event.faint) });
    result.unclear = Math.max(tried.filter((one) => !one.faint).length, tried.filter(isRecent).length);
    out.push({ type: 'unclear', step, notes, tries: result.unclear });
    if (!timed && state.autoAdvance && result.unclear >= state.autoAdvance) complete('unconfirmed', null, out, t);
  }

  // The events of the beats of the count-in that fall within `notice` seconds of `t`, each made
  // once. The comparison is made in song time, as the clock is set in cue(), so that the first
  // beat is announced by a call made at the very time play was started.
  function beatsWithin(notice, t) {
    const events = [];
    const song = songAt(t);
    for (; lead.next < lead.of; lead.next += 1) {
      const falls = lead.start + lead.next * lead.beat;
      if (song < falls - notice * scale) break;
      const inBar = lead.next % lead.num;
      events.push({
        type: 'countin',
        step: lead.step,
        beat: lead.next + 1,
        of: lead.of,
        barBeat: inBar + 1,
        downbeat: inBar === 0,
        time: clockOf(falls),
      });
    }
    return events;
  }

  // Announces the beats of the count-in that are about to fall, and those that fell unannounced.
  function countBeats(out, t) {
    if (lead) out.push(...lead.fallen.splice(0), ...beatsWithin(COUNT_IN_NOTICE, t));
  }

  // From when on strikes count after a count-in, as the source reports them: the widest window there
  // is before the step counted in to, for nothing comes before that step on this go. While the delay
  // is not known, strikes get the benefit of the doubt again, as if there were none.
  const opensAt = () => clockOf(times[lead.step]) - WINDOW_MAX + (state.latencyKnown ? state.latency : 0);
  const tooSoon = (event, t) => lead !== null && strikeTime(event, t) < opensAt() - 1e-9;

  // Says that target() is another one: what the source is to listen for, or nothing while `quiet`.
  function hush(quiet, out) {
    deaf = quiet;
    out.push({ type: 'target', step: state.position });
  }

  // One call that returns events: `act(t, out)` does the call's own part. While play is not under
  // way there is no part to do, and the time of the call is not taken either.
  function report(now, act) {
    if (!playing()) return owed.splice(0);
    const t = clock(now);
    const out = [];
    if (timed) {
      state.songTime = songAt(t);
      countBeats(out, t);
      // The source is told of the step before strikes at it count, because one that finds nobody
      // listening is lost, and this is called once a frame at best.
      if (deaf && t >= opensAt() - COUNT_IN_NOTICE) hush(false, out);
    }
    act(t, out);
    // When the loop has just come round to a count-in, the first beat of that is to be announced at once.
    if (timed && state.running) countBeats(out, t);
    return out;
  }

  if (isCount(tempoScale)) scale = clamp(tempoScale, TEMPO_MIN, TEMPO_MAX);
  state.tempoScale = scale;
  setRange(loop);
  if (count) enter(clamp(typeof startStep === 'number' && !Number.isNaN(startStep) ? Math.floor(startStep) : 0, first, last), 0);

  return {
    target() {
      if (!playing() || deaf) return null;
      const then = [];
      for (let index = following(state.position); index >= 0 && then.length < queued; index = following(index)) {
        then.push(targetOf(index));
      }
      const target = { ...targetOf(state.position), then };
      if (timed) return { ...target, timed };
      return queued ? { ...target, ...around(then) } : target;
    },

    start(now) {
      if (state.running || state.done) return;
      const t = clock(now);
      if (!count) {
        finish(owed);
        return;
      }
      state.running = true;
      enter(state.position, t);
    },

    handle(event, now) {
      return report(now, (t, out) => {
        if (!event) return;
        if (tooSoon(event, t)) {
          // A source that took the strike for the step has gone on to the next one.
          if (event.type === 'match' && !deaf) hush(true, out);
        } else if (event.type === 'match') onMatch(event, t, out);
        else if (event.type === 'wrong') onWrong(event, t, out);
        else if (event.type === 'unclear') onUnclear(event, t, out);
        else if (event.type === 'progress') onProgress(event, t, out);
      });
    },

    tick(now) {
      return report(now, (t, out) => {
        // Whether a step's time has gone by is asked in song time. Whenever the loop comes round the
        // song clock is anchored at `t`, so the song time of `t` is then exact, and no step of the
        // new pass can seem overdue because a huge `t` swallowed the little that is added to it.
        const lastDue = () => times[state.position] + rolls[state.position];
        while (timed && state.running && songAt(t) >= lastDue() + (state.latency + patience(state.position)) * scale) {
          complete('miss', null, out, t);
        }
      });
    },

    skip(now) {
      return report(now, (t, out) => complete('skipped', null, out, t));
    },

    pass(now) {
      return report(now, (t, out) => complete('unconfirmed', null, out, t));
    },

    pause(now) {
      if (!playing()) return;
      const t = clock(now);
      // The song is brought up to the moment of the pause, and there it stands: nothing reads the song clock until `resume`.
      if (timed) state.songTime = songAt(t);
      state.paused = true;
    },

    resume(now) {
      if (!state.paused) return;
      const t = clock(now);
      state.paused = false;
      // Play starts at the step it is on, as it starts anywhere, but the step is not played afresh:
      // what was counted at it before the pause stands. Only a strike that could have come late
      // for a step given up before the pause cannot come any more, and the source asks for a chord
      // from its beginning.
      gone = [];
      came = null;
      behind = null;
      forget();
      if (timed) cue(state.position, t);
    },

    seek(stepIndex, now) {
      if (!count || typeof stepIndex !== 'number' || Number.isNaN(stepIndex)) return;
      if (state.done) {
        state.done = false;
        state.running = true;
      }
      jump(clamp(Math.floor(stepIndex), first, last), clock(now));
    },

    setLoop(range, now) {
      setRange(range);
      if (count && !state.done && (state.position < first || state.position > last)) jump(first, clock(now));
    },

    setTempoScale(value, now) {
      if (!isCount(value)) return;
      // The song clock is anchored again where it stands, so the new tempo takes over without a jump.
      // While paused it does not run, and `resume` will set it by the tempo there is then.
      if (timed && playing()) {
        const t = clock(now);
        // A beat of the count-in that has fallen with no call to announce it fell at the tempo that
        // was: its time is worked out while the clock still runs at that.
        if (lead) lead.fallen.push(...beatsWithin(0, t));
        anchorSong = songAt(t);
        anchorNow = t;
        state.songTime = anchorSong;
      }
      scale = clamp(value, TEMPO_MIN, TEMPO_MAX);
      state.tempoScale = scale;
      // Before play starts the song stands where play will start from, and the notice the count-in
      // is given is so much of the caller's time, whatever the tempo: so much less or more of the song's.
      if (timed && count && !state.running && !state.done) cue(state.position, anchorNow);
    },

    setAutoAdvance(tries) {
      state.autoAdvance = triesOf(tries) ?? state.autoAdvance;
    },

    state,
  };
}
