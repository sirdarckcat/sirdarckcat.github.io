// Exact note-event matcher: decides when the keys of a target have been struck, for input that
// says exactly which key went down and when (a MIDI keyboard, the on-screen keys).
//
// It speaks the same target and event protocol as the audio engine, so the practice session does
// not care which of the two is listening:
//
//   Target = { id, notes: [midi], held: [midi], also: [midi], timed, then: [{ id, notes, held, also }] }
//   { type: 'match', id, time, onsetTime, confidence, skipped }   the target `id` was struck
//   { type: 'wrong', id, time, onsetTime, notes: [midi], counted }  a key that has no business with target `id`
//   { type: 'progress', id, have: [midi], missing: [midi] }  which of its keys count so far
//
// How a strike counts. A strike is a note-on. It counts for the target that is current when it is
// made, and until that target is done, whether its key is held or let go: a chord may be found key
// by key, with one finger or with a mouse, and a key said to be right stays right. The target is
// matched at the moment every one of its keys counts. Where the clock moves play on (`timed`, for
// play-along) a chord has to be struck as one: there a strike counts while its key stays down, and
// until `chordWindow` seconds after it was made once the key is up again; having stopped counting,
// it never counts again. Either way only strikes made since the target became current count: a key
// still down from the target before has to come up and be struck again, and one strike never
// satisfies two targets. Keys of a chord that land just after the chord was matched (it can be
// complete before its last key, with keys left over from a first try) are the rest of that strike,
// and count for nothing.
//
// Moving on. Where nothing but a match moves play on, somebody who slips at a step and plays on
// would have every right key that follows held against the step left behind. So the strikes since
// the last match are read against the queue as well, and a player who has moved on is followed.
// They are read against the steps just played too: whoever takes a passage again before going on
// is waited for in silence, because what led to a step often comes after it once more. See
// "Moving on" below.
//
// The other hand. When one hand is practised, a target lists in `also` the keys the other hand
// strikes around its step (see chart.js). Whoever plays both hands strikes those as well, and
// they say nothing about the target: like a key that is still ringing, they neither count for
// it nor against it. With octave tolerance such a key can have the note name of a key to strike,
// and then nothing about it says which hand it was: see "Octave tolerance and the other hand"
// below for how that is settled.
//
// Pure: no DOM, no timers, no clock. Time is whatever the caller passes with each event, in
// seconds; it only has to come from one clock.

import { pitchClass } from './theory.js';

const DEFAULT_CHORD_WINDOW = 0.4; // s
// Key-downs closer together than this belong to one strike. It tells a key reported twice from
// the next real strike of it, and the rest of a chord or an octave doubling from the next note:
// nobody repeats a note faster than about fifteen times a second, and two hands land a chord
// well within this.
const SAME_STRIKE = 0.05; // s
// For this long after a match its keys may be struck once more without being judged: somebody who
// strikes a step twice, to be sure of it or because a finger bounced, has made no mistake.
const AGAIN = 1; // s
// Two steps of the queue struck in a row say that the player has moved on when they begin right
// after the current step. Further on, where there is more for chance to hit, it takes so many.
const RUN_FURTHER = 3;
const RECALLED = 100; // strikes since the last match that are remembered: more than any run in a queue takes
const BEHIND = 16; // steps gone by that are remembered: a bar or two, as much as anybody takes again before going on
// With octave tolerance, a key that is taken for the other hand's although it has the note name
// of a key to strike counts for the target at this many strikes of it: nobody who means the step
// may be left waiting for good. Twice is not enough to tell such a player from the other hand,
// which often has a note twice running.
const INSISTENCE = 3;
const LOWEST_KEY = 0;
const HIGHEST_KEY = 127;

const isKey = (midi) => Number.isInteger(midi) && midi >= LOWEST_KEY && midi <= HIGHEST_KEY;

// The keys in a list, ascending, each once; anything that is not a MIDI key number is dropped.
function keyList(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter(isKey))].sort((a, b) => a - b);
}

// A step as the matcher keeps it, or null for one that cannot be matched (none, or no keys).
function readStep(raw) {
  const notes = keyList(raw && raw.notes);
  return notes.length ? { id: raw.id, notes, held: keyList(raw.held), also: keyList(raw.also) } : null;
}

// The steps of a queue, up to the first that cannot be matched.
function readQueue(list) {
  const steps = (Array.isArray(list) ? list : []).map(readStep);
  const end = steps.indexOf(null);
  return end < 0 ? steps : steps.slice(0, end);
}

const sameStep = (a, b) => a.id === b.id && a.notes.join() === b.notes.join();

/**
 * Creates a matcher for exact note events.
 *
 * @param {object} [options]
 * @param {boolean} [options.octaveTolerant=false]  a key stands for every target key of its pitch class
 * @param {number} [options.chordWindow=0.4]  seconds after a strike in which it still counts for a `timed` target
 *   with its key released
 * @returns {{
 *   setTarget: (target: object | null) => void,
 *   setOptions: (options: { octaveTolerant?: boolean }) => void,
 *   noteOn: (midi: number, time: number) => object[],
 *   noteOff: (midi: number, time: number) => object[],
 *   reset: () => void }}
 *
 * `setTarget(target)` says what to wait for; `null` keeps listening but matches nothing.
 * - A target with the `id` and the `notes` of the current one is the same step: the strikes
 *   already counted stand, and only `held`, `also`, `timed` and the queue are refreshed. Any other
 *   target (another id, or the same id asking for other keys) starts with nothing counted, whatever
 *   keys are down at that moment.
 * - `notes` are the keys to strike. `held` are keys expected to be ringing already: never
 *   required, and striking one again is neither progress nor wrong.
 * - `also` (optional) are keys that may be struck with the step or around it without being part
 *   of it: those of the hand that is not being practised. Like a `held` key, such a key is
 *   neither progress nor wrong while its target is the current one. A key that is in `notes` is
 *   a key to strike, whatever else lists it. A target without `also` has none. (With octave
 *   tolerance, see "Octave tolerance and the other hand" below.)
 * - `timed` (optional) is true where the clock moves play on: strikes of released keys count for
 *   `chordWindow` seconds, and a player who has moved on is not followed. It holds for the queue too.
 * - `then` is the queue. On a match the matcher moves to `then[0]` by itself, with the rest of
 *   `then` as its queue, so a fast run does not depend on the caller answering in time. With an
 *   empty queue it matches nothing until the next `setTarget`.
 * - Malformed input is tolerated: entries that are not MIDI key numbers (integers 0 to 127) are
 *   dropped, a target left without keys is treated as `null`, and the queue ends before a step
 *   without keys.
 *
 * `noteOn(midi, time)` and `noteOff(midi, time)` report a key going down and coming up and
 * return the events that follow from it, oldest first (often none).
 * - `match`: every key of the target counts. `onsetTime` is when the last of the strikes that
 *   make it up fell, and `time` is the same (the decision takes no time). `confidence` is always
 *   1: the keys are known, not estimated. Only a note-on completes a match. `skipped` is there only
 *   when the match is for a step of the queue: see "Moving on".
 * - `wrong`: the struck key is not one of the target's `notes`, nor one of its `held` keys, nor
 *   one of its `also` keys. `notes` holds that one key. Earlier strikes go on counting: a slip in
 *   the middle of a chord does not undo the rest of it. `counted: false` says that the key may be
 *   the player going on with the song (see "Moving on"): it was a slip if the target is struck
 *   after all. Of the keys of the step matched last, nothing is said for a second after the match,
 *   since whoever strikes a step twice has made no mistake, and nothing of a passage played again.
 * - `progress`: sent when the list of the target's keys that count has changed and the target is
 *   not yet matched. Until the first one, nothing has been heard. The list only ever grows, but
 *   for a `timed` target: a key let go more than `chordWindow` after it was struck stops counting
 *   there and then, and one let go sooner once the window has passed, which the matcher, having no
 *   clock of its own, notices at the next event.
 * - A key of the target just matched that was up when the match fell, struck within 50 ms of
 *   it while another of the keys that made the match is down, is the rest of that strike: it is
 *   not wrong, and it does not count for the next target even when that asks for the same key.
 *   A chord can be complete before its last key lands, as it is when it is tried twice in quick
 *   succession: what was heard at the first try still counts, so the second try completes the
 *   chord with whichever missing key lands first, and its other keys follow.
 * - With no target there are no events.
 * - A second note-on for a key that is still down is the same strike reported twice when it
 *   comes within 50 ms (a keyboard that shows up as two ports), and otherwise a new strike: the
 *   release before it was lost, and the strike before it counts as that of a key let go. A
 *   note-off for a key that is not down is ignored.
 * - `time` values may arrive slightly out of order; only the order of the calls decides which
 *   keys are down. A `time` that is not a finite number is replaced by the latest one seen (0
 *   when there is none).
 *
 * Moving on (targets that are not `timed`). What was struck since the last match may end with a run
 * of steps of the queue: steps that follow one another there, each with all its keys struck once, in
 * any order, and nothing between but keys these steps have in `held` or `also`. Of such a run only
 * the steps count that ask for a key the current target has in none of its lists, because the
 * others may be its own chord being built. The player has moved on, and the last step of the run is
 * matched, when two of those steps were struck, or three where the run begins further on than
 * `then[0]`, unless one of them asks for all the keys the others ask for: these may be tries at that
 * one step. The match lists in `skipped` the ids of the targets that were passed over: the current
 * one and those before the run. The other steps of the run were struck, and are not listed. A strike
 * that completes the current target matches that and nothing else.
 * A key that may be the beginning of all this is reported as `wrong` with `counted: false`: one that
 * belongs to the step next in the queue, or that goes on from steps of the queue struck just before.
 * Whoever plays a passage again has not moved on, though a song repeats itself and what led to the
 * target often follows it too. A key that goes on from one of the last sixteen steps before the target
 * to the one after it moves nothing on and is not `wrong`. Steps that are in the queue as well, as
 * they are round a loop, are ahead and not behind: whoever begins the loop again is followed there.
 * These are the steps play went through one after the other, matched or passed over by a `setTarget`
 * to `then[0]`; any other target, `null` and `reset` begin anew.
 * Nobody is to be carried off by looking for a key, or by trying the next step once or twice. In a pop
 * song of 923 steps, with sixteen of them in the queue, players who strike one to six wrong keys near
 * the right one before they find it lose their place at one to five steps in a thousand, and fewer than
 * one in a hundred of those who play the last four to twelve steps again. Of those who slip and play on,
 * close to half are found again within four steps, and more than four in five within thirteen: repeated
 * notes say little about where in the song a player is. In a rag, which repeats fewer, it is three in
 * five or more within four steps, and nearly all within thirteen.
 *
 * With `octaveTolerant`, keys are compared by pitch class: one struck key counts for every
 * target key with its note name, in any octave, and a key is `wrong` only when its note name is
 * in none of `notes`, `held` and `also`. The rest of a strike is then any key with a note name
 * of the target just matched, so that a note doubled in octaves is not taken for playing it
 * twice.
 *
 * Octave tolerance and the other hand. A key that is itself in `also`, is not itself in `notes`
 * and has the note name of a key to strike can be either of two things: the other hand playing
 * what is written, or the step played in another octave. Nothing about the key says which, and
 * each guess is wrong for somebody. Taken for the step, the other hand completes steps before
 * the practised hand has played them (in that pop song, played faultlessly with both hands,
 * that made 16 to 61 wrong keys in a play-through, and up to one step in three was matched
 * before it was played). Taken for the other hand, one hand played alone an octave or two away
 * is not heard wherever it lands on a key the other hand has (there, at 94 to 127 of the right
 * hand's 842 steps and at 105 to 117 of the left hand's 274). So the matcher goes by the last
 * key it heard that could only be one of the two:
 * - a key that is itself in `also` and has the note name of no key to strike is the other hand.
 *   From then on the other hand is taken to be playing, and a key that could be either is its
 *   own: neither progress nor wrong, as any key of `also` is without octave tolerance;
 * - a key that counts for the target by its note name and is itself in neither `notes` nor
 *   `also` is the step in another octave. From then on a key that could be either counts for
 *   the target.
 * Until one of the two has been heard, a key that could be either counts for the target, so a
 * matcher that has heard nothing else reports such a key as progress. And nobody is left waiting
 * for good: a key that could be either and has been taken for the other hand's twice while the
 * target has been current, with no key between that only the other hand accounts for, counts
 * for the target when it is struck for the third time, and keys that could be either count for
 * the target from then on.
 *
 * What is left of the doubt: someone who plays the other hand as written and the practised hand
 * in another octave, on a key the other hand has around that step, has to strike it three times
 * (or once in yet another octave). The other hand as written is taken for the step where it has
 * one key three times running whose note name is all the step asks for (one step in the app's
 * song). And when both hands are played in other octaves than written, the two cannot be told
 * apart: a key of the other hand with the note name of a key to strike counts for the target.
 *
 * `setOptions({ octaveTolerant })` switches octave tolerance. A change starts the current target
 * again with nothing counted, and with nothing known of the other hand; naming the setting
 * already in force changes nothing.
 *
 * `reset()` forgets every key that is down, every strike counted, every time seen, the steps gone by
 * and what was heard of the other hand, as after a pause or a change of input device, when the clock
 * may start again as well. The target and the options stay.
 */
export function createNoteMatcher({ octaveTolerant = false, chordWindow = DEFAULT_CHORD_WINDOW } = {}) {
  const chordSpan = Number.isFinite(chordWindow) && chordWindow >= 0 ? chordWindow : DEFAULT_CHORD_WINDOW;
  let tolerant = Boolean(octaveTolerant);

  let target = null; // { id, notes, held, also, timed, then }
  const down = new Map(); // every key that is down -> when it went down
  let strikes = new Map(); // struck key -> { time, down }: the strikes that count for the current target
  let played = []; // every key struck since the target became current, oldest first, for telling who has moved on
  let behind = []; // the steps play has gone through one after the other up to the target, oldest first
  let reported = ''; // the `have` list of the latest progress event for the current target, joined
  // The latest match: when it fell, the keys struck for it, the keys its target asked for and
  // every key that was down at that moment.
  let lastMatch = null; // { onsetTime, keys, notes, wasDown }
  let lastTime = 0;
  // With octave tolerance: whether the other hand is taken to be playing, which is what the last
  // key said that could only be the other hand or only the step in another octave; and the keys
  // that were taken for the other hand's on the strength of it while the current target has been
  // current, each with how many times.
  let otherHandPlays = false;
  const passedOver = new Map();

  const nameOf = (key) => (tolerant ? pitchClass(key) : key); // what keys are compared by
  const fits = (key, note) => nameOf(key) === nameOf(note);
  const isOf = (key, notes) => notes.some((note) => fits(key, note));

  function stamp(time) {
    if (Number.isFinite(time)) lastTime = time;
    return lastTime;
  }

  function startAgain() {
    strikes = new Map();
    played = [];
    passedOver.clear();
  }

  function makeCurrent(next) {
    target = next;
    reported = '';
    startAgain();
  }

  // Which of the target's keys count at `time`, the struck keys behind them and when the latest
  // of those strikes fell. A strike that has stopped counting is dropped for good, so that it
  // cannot count again when a later event carries a slightly earlier time.
  function evidence(time) {
    for (const [key, strike] of strikes) {
      if (target.timed && !strike.down && time - strike.time > chordSpan) strikes.delete(key);
    }
    const have = [];
    const missing = [];
    const keys = new Set();
    let latest = -Infinity;
    for (const note of target.notes) {
      let heard = false;
      for (const [key, strike] of strikes) {
        if (!fits(key, note)) continue;
        heard = true;
        keys.add(key);
        latest = Math.max(latest, strike.time);
      }
      (heard ? have : missing).push(note);
    }
    return { have, missing, keys: [...keys], latest };
  }

  function reportProgress(events, time) {
    const { have, missing } = evidence(time);
    const list = have.join();
    if (list === reported) return;
    reported = list;
    events.push({ type: 'progress', id: target.id, have, missing });
  }

  // Whether this key is the rest of the strike that has just matched: another key of the chord,
  // landing after the chord was complete, or with octave tolerance the same note in another
  // octave. Without this the rest of a chord would be wrong notes against the next target, and
  // an octave played for a repeated note would be taken for both of the repeats. A key that was
  // down when the match fell is not the rest of anything: struck again, it is a strike of its
  // own, however soon (only a machine is that quick, but a machine may be playing).
  function isRestOfMatch(key, time) {
    if (!lastMatch || Math.abs(time - lastMatch.onsetTime) >= SAME_STRIKE || lastMatch.wasDown.has(key)) return false;
    return isOf(key, lastMatch.notes) && lastMatch.keys.some((other) => other !== key && down.has(other));
  }

  // Whether this key is one of the step matched last, struck once more straight after it.
  const isAgain = (key, time) => lastMatch !== null && Math.abs(time - lastMatch.onsetTime) < AGAIN && isOf(key, lastMatch.notes);

  // Whether a struck key counts for the target: one of its keys, or with octave tolerance a key
  // with the note name of one. A key with such a name that the other hand has around the step can
  // be the other hand as written or the step in another octave, and is taken for the one that
  // was heard last beyond doubt, which this keeps track of as well.
  function countsForTarget(key) {
    if (target.notes.includes(key)) return true;
    if (!tolerant) return false;
    const named = isOf(key, target.notes);
    if (!target.also.includes(key)) {
      if (named) otherHandPlays = false; // only the step in another octave accounts for this key
      return named;
    }
    if (!named) {
      // Only the other hand accounts for this key, and whoever plays the other hand has not been
      // insisting on a key of the step.
      otherHandPlays = true;
      passedOver.clear();
      return false;
    }
    if (!otherHandPlays) return true;
    // It could be either and is taken for the other hand's, unless the player insists on it.
    const times = (passedOver.get(key) || 0) + 1;
    if (times < INSISTENCE) {
      passedOver.set(key, times);
      return false;
    }
    otherHandPlays = false;
    return true;
  }

  // Whether a key that is not one of a step's to strike may be struck all the same: one that is
  // ringing and is struck again, or one of the other hand's.
  const isExpected = (key, step) => isOf(key, step.held) || isOf(key, step.also);

  // Whether a key can have been struck for a step of which the keys `left` are still to be found,
  // and are then found: one of those, or one that may be struck around the step.
  function foundIn(key, step, left) {
    const found = left.size;
    for (const note of left) if (fits(key, note)) left.delete(note);
    return left.size < found || isExpected(key, step);
  }

  // Reads the first `count` keys played, backwards, as a run of steps of `list` of which the one at
  // `to` is the last. `from` is where the run begins (behind `to` when not even that step was
  // struck), `steps` how many of its steps ask for a key that says nothing to the current target,
  // and `varied` whether none of those asks for all the keys that they ask for together.
  function runTo(list, to, count) {
    const asked = new Set();
    let most = 0;
    let from = to + 1;
    let steps = 0;
    let i = count;
    while (from > 0) {
      const step = list[from - 1];
      const left = new Set(step.notes);
      while (left.size && i > 0 && foundIn(played[i - 1], step, left)) i--;
      if (left.size) break;
      from--;
      if (step.notes.every((note) => isOf(note, target.notes) || isExpected(note, target))) continue;
      steps++;
      const names = new Set(step.notes.map(nameOf));
      most = Math.max(most, names.size);
      for (const name of names) asked.add(name);
    }
    return { from, steps, varied: asked.size > most };
  }

  // The run of steps that says the player has moved on, the last of them struck just now: { from, to }
  // as indices in the queue, or null when there is none.
  function movedOn() {
    if (target.timed) return null;
    for (let to = 0; to < target.then.length; to++) {
      const { from, steps, varied } = runTo(target.then, to, played.length);
      if (varied && (from === 0 || steps >= RUN_FURTHER)) return { from, to };
    }
    return null;
  }

  // Whether the key played last goes on with the steps of `list`: it is one of a step that follows
  // there on one struck just before or, for a list that is `open`, one of its first step.
  function goesOnWith(list, open) {
    if (target.timed) return false;
    return list.some((step, at) => {
      const left = new Set(step.notes);
      for (let i = played.length; i > 0 && foundIn(played[i - 1], step, left); i--) {
        if (at === 0 ? open : runTo(list, at - 1, i - 1).from < at) return true;
      }
      return false;
    });
  }

  // Whether the key played last may be the player going on with the song.
  const goesOn = () => goesOnWith(target.then, true);

  // Whether it goes on with steps gone by that are not coming again: a passage is being played again.
  function goesBack() {
    const ahead = new Set([target, ...target.then].map(({ id }) => id));
    return goesOnWith(behind.filter(({ id }) => !ahead.has(id)), false);
  }

  // Says that a step was struck, the one `ahead` down the queue (0 is the target), with `keys`, the
  // last of them at `onsetTime`, and goes on with the steps behind it.
  function matched(ahead, keys, onsetTime) {
    const way = [target, ...target.then];
    const step = way[ahead];
    const next = way[ahead + 1];
    lastMatch = { onsetTime, keys, notes: step.notes, wasDown: new Set(down.keys()) };
    behind = [...behind, ...way.slice(0, ahead + 1)].slice(-BEHIND);
    makeCurrent(next ? { ...next, timed: target.timed, then: way.slice(ahead + 2) } : null);
    return { type: 'match', id: step.id, time: onsetTime, onsetTime, confidence: 1 };
  }

  function setTarget(next) {
    const step = readStep(next);
    const read = step && { ...step, timed: next.timed === true, then: readQueue(next.then) };
    if (read && target && sameStep(read, target)) {
      target = read;
      return;
    }
    const on = read && target && target.then.length > 0 && sameStep(read, target.then[0]);
    behind = on ? [...behind, target].slice(-BEHIND) : [];
    makeCurrent(read);
  }

  function setOptions({ octaveTolerant: wanted } = {}) {
    if (wanted === undefined || Boolean(wanted) === tolerant) return;
    tolerant = Boolean(wanted);
    // Strikes counted under the old rule could complete the target under the new one with no
    // strike to match it at, so the target starts again.
    startAgain();
    otherHandPlays = false;
  }

  function noteOn(midi, time) {
    if (!isKey(midi)) return [];
    const at = stamp(time);
    if (down.has(midi)) {
      if (Math.abs(at - down.get(midi)) < SAME_STRIKE) return [];
      // Its release was lost, so the strike before this one is that of a key let go. This one takes
      // its place if it counts, and does not when it is taken for the other hand's.
      const before = strikes.get(midi);
      if (before) before.down = false;
    }
    down.set(midi, at);
    if (!target || isRestOfMatch(midi, at)) return [];

    played.push(midi);
    if (played.length > RECALLED) played.shift();
    const counts = countsForTarget(midi);
    if (counts) {
      strikes.set(midi, { time: at, down: true });
      const { missing, keys, latest } = evidence(at);
      if (missing.length === 0) return [matched(0, keys, latest)];
    }
    const run = movedOn();
    if (run && !goesBack()) {
      const skipped = [target, ...target.then.slice(0, run.from)].map(({ id }) => id);
      const keys = [...down.keys()].filter((key) => isOf(key, target.then[run.to].notes));
      return [{ ...matched(run.to + 1, keys, at), skipped }];
    }
    const events = [];
    if (!counts && !isExpected(midi, target) && !isAgain(midi, at) && !goesBack()) {
      const wrong = { type: 'wrong', id: target.id, time: at, onsetTime: at, notes: [midi] };
      events.push(goesOn() ? { ...wrong, counted: false } : wrong);
    }
    reportProgress(events, at);
    return events;
  }

  function noteOff(midi, time) {
    if (!down.delete(midi)) return [];
    const at = stamp(time);
    const strike = strikes.get(midi);
    if (strike) strike.down = false;
    const events = [];
    if (target) reportProgress(events, at);
    return events;
  }

  function reset() {
    down.clear();
    startAgain();
    behind = [];
    lastMatch = null;
    lastTime = 0;
    otherHandPlays = false;
  }

  return { setTarget, setOptions, noteOn, noteOff, reset };
}
