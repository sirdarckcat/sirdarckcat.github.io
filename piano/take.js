// take.js: what was played, as plain data. It is written down while somebody is followed (createTakes), and read again on a
// clock without the waits (readTake). Pure: no sound, no timer, nothing of the page.
//
//   app.js --what the page shows, what was struck and heard--> createTakes --Take--> readTake --> app.js     the page of then
//                                                                                         `--> replay.js  the sound of then
//
// Every time that is handed in, and every one in a Take, is a second of the audio context's clock, as it is for the sources,
// the session and the tape. A time called `at` in what readTake gives is a second of the take as it is heard again.
//
// A take can be put away and read by a later version of the page: it says which version of itself it is, and nothing in it is an
// object of the page. While it is written its lists grow at their ends, so that it can be put away in parts.
//
// Writing:
// - A take belongs to one pass, one input and one way of playing. There are two at most: the one that is being written, and
//   the one before it for as long as the new one holds nothing worth hearing.
// - Of the page only what has changed is written, and of what was heard a few bytes a time: an hour is two megabytes or so. The
//   sound is by far the most of it. It is held to SOUND_LIMIT: the oldest goes first, and the take begins later.
// - Of a long wait the sound is kept only where it will be heard again, at its two ends. So a page that nobody plays to does not
//   push out what was played before, and what is said in the room meanwhile is not kept.
// - What a strike has brought about is written for the moment of the strike, though it takes the detector up to a third of a
//   second to make it out: seen again, the page turns with the sound. Small changes the page went through in between (a line
//   that has passed) give way to it. Never is it written before the step or the strike that was written last.
//
// Reading: what was paused is left out, and of every wait, a longer time in which nothing was struck and no step was finished,
// all but its two ends. A song that runs by the clock waits for nobody, so in play-along only the pauses are left out.

/** Seconds that a stretch which has been played to its end is still listened to, so that its last chord rings out. */
export const RINGS_ON = 3;
const WORTH_SECONDS = 3; // from this length on a take with a strike in it is worth hearing; with a step finished it always is
const VERSION = 1; // of what a take is made of. Another number is for what this module could not read
const SOUND_LIMIT = 30e6; // bytes
const OFF_ITS_LINE = 0.005; // s: how far the song's clock may be from where it was going before it is written down anew

const LONGEST_WAIT = 3; // s that are heard again as they were. Of a longer wait there stay
const RINGS_OUT = 1.2; // the seconds after its last strike, in which that sounds on,
const LEAD_IN = 0.8; // and those before the next one
const LAST_WORD = 7; // s after a strike in which a take may still be told of it: the detector may believe in one only with the next
const HEM = 0.05; // s of sound more than is heard, on both sides: at a hole in it the sound fades
// How long before its strike a step is taken up that somebody goes to: time to find the place, and not yet what was struck before.
const STEP_LEAD_IN = 0.3; // s
const BAR_BEGUN = 1; // s: back goes to where the present bar began, or, when that was no longer ago than this, to the one before

// What was heard is written into parts of so many bytes, some five seconds. Each time takes four, and two more for every note: the
// time since the last one in ticks (two bytes), the level in half decibels under full scale, the number of notes; the key and its
// strength.
const PART_BYTES = 1024;
const TICK = 0.002; // s
const MOST_TICKS = 0xffff;
const STRONGEST = 255;
const NOTHING_HEARD = Object.freeze({ level: -120, notes: Object.freeze([]) });

// What is written of the page beside how the steps went: the fields of `practice` in the Model and of the settings that may
// change while somebody plays.
const OF_THE_PAGE = ['step', 'range', 'section', 'countIn', 'verdict', 'lastAdvance', 'message', 'tempo', 'loop'];
const BY_ITS_STEPS = ['step', 'range', 'lastAdvance', 'results']; // a change of one of these is no small one: play has moved
const UNTOUCHED = Object.freeze({ status: 'pending', offset: null, wrong: 0, unclear: 0 });

/**
 * What was played of one pass on one input in one way of playing. Plain data: numbers, texts, lists and Uint8Arrays.
 *
 * What is written stays, but for three things. The last span ends later and later while somebody is followed. The last part of
 * what was heard fills up to `used`. And of `pages` the small changes since a strike are taken back when it is made out, which is
 * never a second later. (The oldest sound goes where there is too much of it. `begins` says so.)
 *
 * @typedef {object} Take
 * @property {number} version
 * @property {number} begins  it is heard from this time on: what was played before has lost its sound. 0 where all is there
 * @property {'mic' | 'midi' | 'keys'} input
 * @property {'follow' | 'along'} mode
 * @property {number} rate  frames a second of the audio context
 * @property {Array<{ from: number, to: number }>} spans  when somebody was followed. In between play was paused
 * @property {number[]} strikes  when something was struck, right or wrong
 * @property {number[]} ends  when the stretch had been played to its end: more than once where it goes round
 * @property {PageChange[]} pages  the first has the whole page
 * @property {Array<{ at: number, data: Uint8Array, used: number }>} heard
 * @property {Array<{ at: number, songTime: number, rate: number }>} song  where the song's clock was, and how fast it ran from
 *   there on, wherever that was not to be expected
 * @property {Array<{ at: number, midi: number, velocity: number }>} keys  of an exact input; a velocity of 0 is a key let go
 * @property {Array<{ at: number, down: boolean }>} pedal
 * @property {import('./tape.js').TapeChunk[]} sound  of the microphone, without that of long waits but at their two ends
 */

/**
 * @typedef {object} PageChange  what of the page is another from `at` on; `step`, `range`, `section`, `countIn`, `verdict` and
 *   `lastAdvance` as in model.js Practice, `tempo` and `loop` as in its Settings
 * @property {number} at
 * @property {string | null} [message]  null where the line of the sign is what the verdict says by itself
 * @property {Array<{ step: number, status: string, offset: number | null, wrong: number, unclear: number }>} [results]
 */

// Whether two values of the page say the same: numbers, texts, and lists and objects of such.
function isSame(a, b) {
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a === b;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => isSame(a[key], b[key]));
}

// A value of the page of the same kind, as a copy that is nobody else's.
function copyOf(value) {
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map(copyOf);
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, copyOf(one)]));
}

const sameResult = (a, b) => a.status === b.status && a.offset === b.offset && a.wrong === b.wrong && a.unclear === b.unclear;
const isSmall = (change) => !BY_ITS_STEPS.some((key) => key in change);

// How many at the head of a list pass a test that none passes behind the first one that does not.
function headOf(list, passes) {
  let from = 0;
  let to = list.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if (passes(list[middle])) from = middle + 1;
    else to = middle;
  }
  return from;
}

// ---------------------------------------------------------------- writing

// Writes one take. While nobody is followed (before `follow`, after `rest`) nothing that it is told is written.
function createWriter({ input, mode, rate }) {
  const take = {
    version: VERSION, input, mode, rate, begins: 0, spans: [], strikes: [], ends: [], pages: [], heard: [], song: [], keys: [], pedal: [],
    sound: [],
  };
  let span = null; // the time in which somebody is being followed
  let rings = false; // the stretch is over: the span has its end already
  let hasStep = false; // a step has been finished in it
  let isEnd = false; // the next change of the page is that of the end of the stretch
  const page = {}; // as it has been written, in copies of its own
  let advanced = null; // the last step it was told to be finished: the same one may be finished again and again
  let results = []; // likewise
  let judged = { results: null, revision: -1 }; // the last ones looked at
  const verdicts = {}; // the last one of every kind: most say the same again, and need no room of their own
  let part = null; // what is heard is being written into,
  let partTime = 0; // and the time of the last one in it
  const down = new Set();
  let signAt = -Infinity; // when something was struck last, or a step finished, or play went elsewhere
  let held = []; // the last of the sound, of which it is not known yet whether it will be heard again

  function struck(time) {
    const { strikes } = take;
    if (!span || !(time > (strikes.length ? strikes[strikes.length - 1] : -Infinity))) return;
    strikes.push(time);
    signAt = Math.max(signAt, time);
  }

  const startOf = ({ frame }) => frame / rate;
  const endOf = ({ frame, step, count }) => (frame + step * count) / rate;

  // Kept is only the sound that is heard again (stretchesOf), and what is kept stays. Of a wait it is not known at once how long it
  // will be, nor whether something was struck in it after all. So long a chunk is held, and those behind it; of all before `known` it
  // is known by now. What goes with the last thing struck is heard again whatever follows, and is kept at once.
  function settle(known) {
    const stretches = stretchesOf(take);
    const isHeard = (chunk) => stretches.some(({ from, to }) => startOf(chunk) < to + HEM && endOf(chunk) > from - HEM);
    const isKnown = (chunk) => endOf(chunk) < known || (startOf(chunk) < signAt + RINGS_OUT && isHeard(chunk));
    const { to: end } = take.spans[take.spans.length - 1];
    const leadsIn = (chunk) => endOf(chunk) > end - LEAD_IN - HEM; // whatever is struck when play goes on
    while (held.length && isKnown(held[0])) {
      const chunk = held.shift();
      if (isHeard(chunk) || leadsIn(chunk)) take.sound.push(chunk);
    }
  }

  function hear(time, { level, notes }) {
    if (!span || !Number.isFinite(time)) return;
    const count = Math.min(notes.length, STRONGEST);
    const bytes = 4 + 2 * count;
    let ticks = part ? Math.max(0, Math.round((time - partTime) / TICK)) : 0;
    if (!part || ticks > MOST_TICKS || part.used + bytes > PART_BYTES) {
      part = { at: Math.max(time, partTime), data: new Uint8Array(PART_BYTES), used: 0 };
      take.heard.push(part);
      partTime = part.at;
      ticks = 0;
    }
    partTime += ticks * TICK; // as it will be read, so that what is lost of one time is not lost of all that follow
    const under = Math.min(STRONGEST, Math.max(0, Math.round(-2 * level)));
    part.data.set([ticks >> 8, ticks & 255, under, count], part.used);
    for (let i = 0; i < count; i++) {
      const { midi, strength } = notes[i];
      part.data.set([midi, Math.round(STRONGEST * Math.min(1, Math.max(0, strength)))], part.used + 4 + 2 * i);
    }
    part.used += bytes;
  }

  function songAt(time) {
    const last = take.song[take.song.length - 1];
    return last ? last.songTime + (time - last.at) * last.rate : null;
  }

  // The results that have changed since they were looked at last.
  function newResults(practice) {
    if (practice.results === judged.results && practice.revision === judged.revision) return [];
    judged = { results: practice.results, revision: practice.revision };
    const changed = [];
    practice.results.forEach((result, step) => {
      if (sameResult(result, results[step] || UNTOUCHED)) return;
      results[step] = { step, status: result.status, offset: result.offset, wrong: result.wrong, unclear: result.unclear };
      changed.push(results[step]);
    });
    return changed.slice(); // which has no room to grow in: for a single step that is most of what it takes
  }

  function write(change, time) {
    const { pages } = take;
    const last = () => pages[pages.length - 1];
    let whole = change;
    while (pages.length > 1 && last().at > time && isSmall(last())) whole = { ...pages.pop(), ...whole };
    whole.at = Math.max(time, take.spans[0].from, pages.length ? last().at : -Infinity);
    pages.push(whole);
    if (!isSmall(whole)) signAt = Math.max(signAt, whole.at);
    if (isEnd) take.ends.push(whole.at);
    isEnd = false;
  }

  return {
    take,
    get following() {
      return span !== null;
    },
    // Somebody is being followed, at least until now.
    follow(now, pedalIsDown) {
      if (!span) {
        span = { from: now, to: now };
        take.spans.push(span);
        if (pedalIsDown) take.pedal.push({ at: now, down: true });
      }
      rings = false;
      span.to = Math.max(span.to, now);
    },
    ring(time) {
      if (!span) return;
      rings = true;
      span.to = Math.max(span.from, time + RINGS_ON);
    },
    // Nobody is any more. Whatever still sounds or runs ends here.
    rest(now, pedalIsDown) {
      if (!span) return;
      span.to = rings ? Math.min(span.to, Math.max(span.from, now)) : Math.max(span.to, now);
      const at = span.to;
      for (const midi of down) take.keys.push({ at, midi, velocity: 0 });
      down.clear();
      if (pedalIsDown) take.pedal.push({ at, down: false });
      const songTime = songAt(at);
      if (songTime !== null) take.song.push({ at, songTime, rate: 0 });
      hear(at, NOTHING_HEARD);
      settle(Infinity);
      span = null;
    },
    end() {
      if (span) isEnd = true;
    },
    struck,
    hear,
    sound(chunk) {
      held.push(chunk);
      settle(span ? endOf(chunk) - LAST_WORD - LONGEST_WAIT : Infinity);
    },
    show(time, practice) {
      if (!span) return;
      const isFirst = !take.pages.length;
      const change = {};
      for (const key of OF_THE_PAGE) {
        const isAgain = key === 'lastAdvance' && practice.lastAdvance !== advanced;
        if (key in page && !isAgain && isSame(practice[key], page[key])) continue;
        const like = key === 'verdict' ? verdicts[practice.verdict.kind] : null;
        page[key] = like && isSame(practice.verdict, like) ? like : copyOf(practice[key]);
        change[key] = page[key];
      }
      advanced = practice.lastAdvance;
      verdicts[page.verdict.kind] = page.verdict;
      if (!isFirst && change.lastAdvance) hasStep = true;
      const changed = newResults(practice);
      if (changed.length) change.results = changed;
      if (Object.keys(change).length) write(change, time);
    },
    song(time, songTime, speed) {
      const last = take.song[take.song.length - 1];
      const expected = last && last.rate === speed && Math.abs(songAt(time) - songTime) < OFF_ITS_LINE;
      if (span && !expected) take.song.push({ at: time, songTime, rate: speed });
    },
    key(time, midi, velocity, isOn) {
      if (isOn && span) {
        struck(time);
        down.add(midi);
        take.keys.push({ at: time, midi, velocity });
      } else if (!isOn && down.delete(midi)) {
        take.keys.push({ at: time, midi, velocity: 0 });
      }
    },
    pedal(time, isDown) {
      if (span) take.pedal.push({ at: time, down: isDown });
    },
    // Whether a time lies in it, or after it.
    hasBegunBy: (time) => take.spans.length > 0 && take.spans[0].from <= time,
    get isWorth() {
      if (input === 'mic' && !take.sound.length && !held.length) return false;
      const seconds = take.spans.reduce((sum, { from, to }) => sum + to - from, 0);
      return hasStep || (take.strikes.length > 0 && seconds >= WORTH_SECONDS);
    },
  };
}

// Lets the oldest sound go for as long as there is too much of it. A take begins where what is left of its sound does.
function makeRoom(takes) {
  let bytes = takes.reduce((sum, { sound }) => sum + sound.reduce((all, { data }) => all + data.length, 0), 0);
  for (const take of takes) {
    while (bytes > SOUND_LIMIT && take.sound.length > 1) {
      bytes -= take.sound.shift().data.length;
      take.begins = take.sound[0].frame / take.rate;
    }
  }
}

/**
 * Keeps what is played. Everything is told as it happens, times in seconds of the audio context's clock.
 *
 * @returns {object}
 *   - `follow({ pass, input, mode, rate }, now)`: somebody is being followed. To be called again and again for as long as
 *     that is so. Another pass (by identity), another input or another way of playing begins another take: then it returns true
 *   - `rest(now)`: nobody is followed any more. Until `follow` comes again, nothing that is told is written
 *   - `end()`: the stretch has been played to its end, as the next `show` will show it. It may go round
 *   - `ring(time)`: that was the last time: three seconds from then on still belong to the take, unless `rest` comes sooner
 *   - `show(time, page)`: what the page shows: the `practice` of the Model with `tempo` and `loop` of its settings, and `message`
 *     null where that is what the verdict says by itself. `time` is that of the strike that has brought it about, or now
 *   - `struck(time)`, `hear(time, { level, notes })`, `key(time, midi, velocity, isOn)`, `pedal(time, isDown)`: what was played,
 *     as the sources tell it. A key that goes down has been struck
 *   - `song(time, songTime, rate)`: where the song's clock is, and how fast it runs
 *   - `sound(chunk)`: a TapeChunk. Of what was struck seven seconds before its end nothing may be told any more after it. The take
 *     has it when it is known that it will be heard again: at once where somebody plays, else ten seconds later, or at `rest`
 *   - `best`: the Take there is to hear again, the last one that is worth it, or null; `clear()` drops all
 */
export function createTakes() {
  let current = null;
  let before = null;
  let about = {}; // what the current one belongs to
  let pedalIsDown = false; // also while nothing is written

  const forward = (name) => (...told) => {
    if (current) current[name](...told);
  };
  const holdToLimit = () => makeRoom([before, current].filter(Boolean).map(({ take }) => take));

  return {
    follow({ pass, input, mode, rate }, now) {
      const isNew = !current || about.pass !== pass || about.input !== input || about.mode !== mode;
      if (isNew) {
        if (current && current.following) current.rest(now, pedalIsDown);
        if (current && current.isWorth) before = current;
        current = createWriter({ input, mode, rate });
        about = { pass, input, mode };
      }
      current.follow(now, pedalIsDown);
      if (before && current.isWorth) before = null;
      return isNew;
    },
    ring: forward('ring'),
    rest(now) {
      if (current) current.rest(now, pedalIsDown);
      holdToLimit();
    },
    end: forward('end'),
    show: forward('show'),
    struck: forward('struck'),
    hear: forward('hear'),
    key: forward('key'),
    pedal(time, isDown) {
      pedalIsDown = isDown;
      if (current) current.pedal(time, isDown);
    },
    song: forward('song'),
    sound(chunk) {
      // One that is still on its way when another take begins is of the one before: where its middle lies tells.
      const owner = [current, before].find((one) => {
        return one && one.hasBegunBy((chunk.frame + (chunk.count * chunk.step) / 2) / one.take.rate);
      });
      if (!owner) return;
      owner.sound(chunk);
      holdToLimit();
    },
    get best() {
      if (current && current.isWorth) return current.take;
      return before ? before.take : null;
    },
    clear() {
      current = null;
      before = null;
    },
  };
}

// ---------------------------------------------------------------- reading

// The times of a take that are heard again, one after the other: { at, from, to }.
function stretchesOf(take) {
  const spans = [];
  let length = 0; // of all of them, laid end to end
  for (const { from: first, to } of take.spans) {
    const from = Math.max(first, take.begins);
    if (to <= from) continue;
    spans.push({ from, to, at: length });
    length += to - from;
  }
  const played = take.pages.slice(1).filter((change) => !isSmall(change)).map((change) => change.at);
  const signs = [...take.strikes, ...played].filter((time) => spans.length && time >= spans[0].from).sort((a, b) => a - b);
  if (!signs.length) return [];
  const laid = (time) => {
    const span = spans[headOf(spans, (one) => one.from <= time) - 1];
    return span.at + Math.min(time, span.to) - span.from;
  };
  const strike = take.strikes.find((time) => time >= spans[0].from);
  const first = laid(strike === undefined ? signs[0] : strike);
  const kept = [];
  let from = Math.max(0, first - LEAD_IN);
  let last = first;
  for (const next of [...signs.map(laid), length]) {
    if (take.mode === 'follow' && next - last > LONGEST_WAIT + 1e-6) {
      kept.push({ from, to: last + RINGS_OUT });
      from = next - LEAD_IN;
    }
    last = Math.max(last, next);
  }
  kept.push({ from, to: length });
  // Back on the clock each is cut where play was paused in it.
  const stretches = [];
  let at = 0;
  for (const one of kept) {
    const reached = headOf(spans, (span) => span.at < one.to);
    for (const span of spans.slice(Math.max(0, headOf(spans, (other) => other.at <= one.from) - 1), reached)) {
      const begin = span.from + Math.max(0, one.from - span.at);
      const end = Math.min(span.to, span.from + one.to - span.at);
      if (end <= begin) continue;
      stretches.push({ at, from: begin, to: end });
      at += end - begin;
    }
  }
  return stretches;
}

const lengthOf = (stretches) => stretches.reduce((sum, { from, to }) => sum + to - from, 0);

/**
 * How long a take is to hear, in whole seconds, as the page says it.
 * @param {Take | null} take
 * @returns {number} 0 where there is nothing to hear
 */
export function secondsOf(take) {
  const seconds = take ? lengthOf(stretchesOf(take)) : 0;
  return seconds > 0 ? Math.max(1, Math.round(seconds)) : 0;
}

// Tells what was heard at a time: the last thing told until then. Quickest when it is asked in order.
function hearingOf(parts) {
  let index = -1; // the part that is being read,
  let next = 0; // where in it the next one begins,
  let time = -Infinity; // the time of the last one read,
  let heard = NOTHING_HEARD; // and what that was
  return (asked) => {
    const following = parts[index + 1];
    if (asked < time || (following && following.at <= asked)) {
      index = headOf(parts, (part) => part.at <= asked) - 1;
      next = 0;
      time = index < 0 ? -Infinity : parts[index].at;
      heard = NOTHING_HEARD;
    }
    if (index < 0) return heard;
    const { data, used } = parts[index];
    let last = -1;
    while (next < used) {
      const then = time + (data[next] * 256 + data[next + 1]) * TICK;
      if (then > asked) break;
      time = then;
      last = next;
      next += 4 + 2 * data[next + 3];
    }
    if (last < 0) return heard;
    const notes = [];
    for (let i = last + 4; i < next; i += 2) notes.push({ midi: data[i], strength: data[i + 1] / STRONGEST });
    heard = { level: -data[last + 2] / 2, notes };
    return heard;
  };
}

/**
 * Opens a take to be heard again. Every `at` is a second from its beginning, on the clock without the waits; one beyond either
 * end counts as that end. Asked for in order everything costs next to nothing, and out of order well under a millisecond.
 *
 * @param {Take} take  not to be written to any more while this is in use
 * @param {Array<{ bar: number }>} steps  of the chart it was played on
 * @returns {object}
 *   - `input`, `mode`, `rate`, `strikes`, `sound`: as in the Take
 *   - `seconds`: how long it is; 0 where nothing was played
 *   - `opensAt`: where to begin: at the beginning, or, where the stretch went round, at that of the last round that was finished
 *   - `stretches`: what is heard, `{ at, from, to }` in order: what is heard from `at` on was played `from` that second of the
 *     clock `to` that. Between one and the next something has been left out
 *   - `page(at)`: what the page showed: `{ revision, results, step, range, section, countIn, verdict, lastAdvance, message, tempo,
 *     loop }`, the first eight as in model.js Practice. The same object until something in it changes. `results` is one list,
 *     changed in place, for as long as it is asked in order, and another one after every way back
 *   - `heard(at)`: `{ level, notes }` as the view was told, the same object until it was told anew
 *   - `songTime(at)`: where the song's clock was, or null where the song did not move by it
 *   - `toStep(step, at)`: where to go to hear a step, a little before it was struck: the last time before `at`, or else the first
 *     one after it. For a step that was not struck the nearest one that was
 *   - `toBar(direction, at)`: the same for a bar: 1 is the next one that was played (`at` itself where there is none), -1 the
 *     present one, or the one before if the present one has only just begun
 *   - `between(from, to)`: what was done to the keys and the pedal from one moment to just before another: `{ at, type: 'on', midi,
 *     velocity }`, `{ at, type: 'off', midi }`, `{ at, type: 'pedal', down }`
 *   - `pedalAt(at)`: whether the pedal was down just before
 */
export function readTake(take, steps) {
  const stretches = stretchesOf(take);
  const seconds = lengthOf(stretches);
  const begin = stretches.length ? stretches[0].from : 0;

  function timeOf(at) {
    const stretch = stretches[Math.max(0, headOf(stretches, (one) => one.at <= at) - 1)];
    return stretch ? Math.min(stretch.to, stretch.from + Math.max(0, at - stretch.at)) : 0;
  }
  // The moment of a time that was left out is the one at which it is passed over.
  function momentOf(time) {
    const stretch = stretches[headOf(stretches, (one) => one.from <= time) - 1];
    return stretch ? stretch.at + Math.min(time, stretch.to) - stretch.from : 0;
  }

  // Every step that was finished, in the order of its doing.
  const struck = take.pages.slice(1).filter((change) => change.lastAdvance && change.at >= begin)
    .map(({ at, lastAdvance }) => ({ time: at, at: momentOf(at), step: lastAdvance.step }));
  const leadingTo = (at, last) => at - Math.min(STEP_LEAD_IN, (at - last) / 2);
  const beforeStrike = (index) => leadingTo(struck[index].at, index > 0 ? struck[index - 1].at : 0);
  // Where every bar begins. One that is played again at once, as a loop has it, begins again.
  const barOf = (index) => steps[struck[index].step].bar;
  const bars = struck.map((_, i) => i)
    .filter((i) => i === 0 || barOf(i) !== barOf(i - 1) || struck[i].step <= struck[i - 1].step)
    .map(beforeStrike);

  // A round begins with the first thing that was struck, right or wrong, or missed after the one before it was over.
  function openingPlace() {
    if (take.ends.length < 2) return 0;
    const over = take.ends[take.ends.length - 2];
    const signs = [...take.strikes, ...struck.map(({ time }) => time)].filter((time) => time > over);
    return signs.length ? leadingTo(momentOf(signs.reduce((a, b) => Math.min(a, b))), momentOf(over)) : 0;
  }

  const events = [
    ...take.keys.map(({ at, midi, velocity }) => (velocity > 0 ? { at, type: 'on', midi, velocity } : { at, type: 'off', midi })),
    ...take.pedal.map(({ at, down }) => ({ at, type: 'pedal', down })),
  ].sort((a, b) => a.at - b.at).map((event) => ({ ...event, at: momentOf(event.at) }));
  const eventsBefore = (at) => headOf(events, (event) => event.at < at);

  let page = null;
  let results = [];
  let turned = 0; // how many changes are in that page
  let asked = Infinity;
  function pageAt(at) {
    const time = timeOf(at);
    if (at < asked) {
      page = null;
      results = steps.map(() => ({ ...UNTOUCHED }));
      turned = 0;
    }
    asked = at;
    const due = Math.max(1, headOf(take.pages, (change) => change.at <= time));
    if (page && due === turned) return page;
    const next = { ...page, results, revision: due };
    for (const { at: when, results: changed = [], ...change } of take.pages.slice(turned, due)) {
      Object.assign(next, change);
      for (const { step, ...result } of changed) Object.assign(results[step], result);
    }
    turned = due;
    page = next;
    return page;
  }

  const hearing = hearingOf(take.heard);

  return {
    input: take.input,
    mode: take.mode,
    rate: take.rate,
    strikes: take.strikes,
    sound: take.sound,
    seconds,
    opensAt: openingPlace(),
    stretches,
    page: pageAt,
    heard: (at) => hearing(timeOf(at)),
    songTime(at) {
      const time = timeOf(at);
      const line = take.song[headOf(take.song, (one) => one.at <= time) - 1];
      return line ? line.songTime + (time - line.at) * line.rate : null;
    },
    toStep(step, at) {
      const away = (one) => Math.abs(one.step - step);
      const nearest = struck.reduce((least, one) => Math.min(least, away(one)), Infinity);
      const times = struck.map((_, i) => i).filter((i) => away(struck[i]) === nearest);
      if (!times.length) return at;
      const earlier = times.filter((i) => struck[i].at <= at);
      return beforeStrike(earlier.length ? earlier[earlier.length - 1] : times[0]);
    },
    toBar(direction, at) {
      const begun = headOf(bars, (bar) => bar <= at); // how many bars have
      if (direction > 0) return begun < bars.length ? bars[begun] : at;
      const [before = 0, present = 0] = [bars[begun - 2], bars[begun - 1]];
      return at - present > BAR_BEGUN ? present : before;
    },
    between: (from, to) => events.slice(eventsBefore(from), eventsBefore(to)),
    pedalAt(at) {
      const moves = events.slice(0, eventsBefore(at)).filter((event) => event.type === 'pedal');
      return moves.length > 0 && moves[moves.length - 1].down;
    },
  };
}
