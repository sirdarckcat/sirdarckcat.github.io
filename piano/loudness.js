// Which of a microphone's answers can have been tries at the step, by how loud it was when they were made and by what sounded then.
//
// The detector answers whatever begins like a struck key, and a voice, a television or somebody humming begins like one now and
// then: with nobody at the piano some of its answers ('unclear', 'progress') are to talk. What it names does not tell which. The
// level does, mostly (levels.js):
// - A strike in a quiet room stands far out of it, further than a syllable stands out of talk. That was a strike.
// - Where play goes on it does not, for what is heard before it is the piano: that is no noise. A piano dies away, and gets louder
//   only when a key is struck; to that the detector has an answer. A voice goes up and down by itself all the time, and a machine
//   goes on as it is. So within some seconds of a strike, when nothing was heard but such a piano, this was a strike as well,
//   but for what follows at once on a strike of something else: who looks for the keys of a step takes a moment between two
//   strikes, and other music does not. What rises far above the moment before it was a strike too, but a syllable can do that:
//   this one does not vouch for the next.
// - A visit can begin with a strike, before the room was heard, and a word can be said between two strikes. Then none was certain
//   lately, and the player's own sound passes for the room for as long as it rings on. So what was heard is looked at in the same
//   way: all that was loud has to have begun with a strike that was answered, and before that it has to have been quiet.
// - In a loud room a strike does not stand out. But it is about as loud as those the detector has confirmed lately, and what is
//   said or played at the other end of the room is not: that was no strike. As long as none has been confirmed nobody knows how
//   loud the player is, or whether there is one yet. What got louder at that moment then, and louder than the room, can have been
//   one. (Now and then the detector confirms what was talk. It does so in the middle of it, and what does not even rise a little
//   says nothing of a player.)
// - What is as loud as a strike and does not stand out may be either. Talk makes such an answer every ten to twenty seconds, a
//   player every few: it is marked as faint, and the session, which counts the tries at a step, does not hold it for long.
//
// And a strike need not be a try. Whoever has slipped looks for the keys of the chord one by one, and is not to be moved on in the
// middle of that. One key is far softer than the chord was, or it is another one than the key before it: each of them hardly
// sounded when the other was struck. (One of the two would not do: of keys that are struck together the source names now all, now
// only one.) Who has the chord, or a part of it, and is not heard strikes the same keys each time. Only so many strikes in a row
// are held against each other like this: then a search is over, and nobody is kept at a step by what merely looks like one.
//
// Pure, as levels.js is, and for the microphone only: a MIDI keyboard and the keys on the screen know what was struck. To an
// answer that nothing is known of (the first second, no levels at all) nothing is added.

import { createLevels } from './levels.js';

const CLEAR = 15; // dB above the room, or above the quarter second before it, from which a strike stands far out
const RINGING = 8; // s after a strike in which what is heard can be the piano's own sound
const RISES = 6; // dB above the lowest of the three readings before it: the level has gone up
const DIES = 8; // dB below the strike that follows: the piano has died away so far at some moment of these seconds
const STRUCK = [-0.1, 0.4]; // s from the time given for a strike, in which the level goes up with it,
const TOLD = [-0.5, 0.1]; // and from that of an answer which does not give one: 'progress'
const MOMENT = 1; // s after a strike of something else in which nobody has found the keys of the step
const UNLIKELY = 0.1; // the chance of having been the step under which the detector has heard something else, as in session.js
const NEAR = 6; // dB: a strike in a loud room is hardly ever quieter than the player's strikes are by more than this
const RISEN = 4; // dB above the quarter second before it from which a confirmed strike says how loud the player is, and from which
// anything can have been a strike as long as none was confirmed
const DROWNED = 10; // dB above the quarter second before it under which a strike hardly stands out
const LOUD_ROOM = -50; // dBFS from which on a room can be the reason for that: a firm key arrives at -35 to -15
const USUAL = 12; // confirmed strikes that say how loud the player strikes,
const SHARE = 0.75; // by their upper quartile: what the detector has taken talk for lies below it
const FEWER = 9; // dB below another strike at the step from which one was of fewer keys
const SOUNDS = 0.45; // s from a strike on in which the source names the keys that were struck, among others
const HARDLY = 0.3; // of the strength of the strongest key: with less than that another one hardly sounds beside it
const SEARCH = 6; // strikes in a row that can be those of somebody who looks for the keys of the step
const KEPT = 8.5; // s of readings kept, and between two strikes at a step that are in a row
// 'progress' does not say when the strike was made. The detector takes 0.15 to 0.4 s: it was at one of these times before (s).
const AGO = [0.3, 0.2];

/**
 * @returns {{
 *   hear: (time: number, level: number, notes?: Array<{ midi: number, strength: number }>) => void,
 *   answer: (event: object) => void,
 *   weigh: (event: object, keys?: number[]) => object,
 *   afresh: () => void,
 *   reset: () => void }}
 *
 * - `hear(time, level, notes)` takes every `hear` event of the detector.
 * - `answer(event)` takes every other event of it, as it comes and before it is weighed: a 'match' says how loud the player is,
 *   and any of them that what began then has been judged. In the sound check, which weighs them itself, it takes only those that
 *   were strikes, as soon as that is known.
 * - `weigh(event, keys)` gives an 'unclear' or 'progress' event back with what is known of it, and any other as it is:
 *   `confidence: 0` when it was no strike, or no try at the step with these `keys`, for all that is known; `faint: true` when it
 *   may have been a strike or not. `drowned: true` when it was as loud as a strike of the player, as far as that is known, and
 *   hardly stood out of the quarter second before it in a room that is loud: that is the likely reason why it was not made out.
 * - `afresh()`: the strikes at the step begin with the next one, for it is asked for from its beginning.
 * - `reset()` forgets everything: another input, or the same one opened again.
 */
export function createLoudness() {
  const levels = createLevels();
  let readings = []; // the last ones, for whether a piano alone was heard, and which keys: { time, level, notes }
  let usual = []; // how loud the last confirmed strikes were, the oldest first
  let certain = -Infinity; // when the last strike was made that was one for certain
  // The strikes the detector has answered: { from, to }, when the level went up with them, and `other`, when the strike was made if
  // it was of something else than the step (-Infinity when it was not).
  let judged = [];
  let here = []; // the strikes at the step, in a row: { id, time, loud }, with the id of the step the detector was asked for

  const usualLevel = () => [...usual].sort((a, b) => a - b)[Math.floor(SHARE * usual.length)];

  // Whether all that was heard before a strike of this loudness was the piano, struck and dying away, and by somebody at the step.
  // `ringing`: a strike was certain a moment ago, and what is heard began with it. Else it has to have begun with one that was
  // answered, and to have been as quiet at some moment as it is in a room out of which a strike stands far.
  function afterPianoOnly(onsetTime, loud, ringing) {
    if (judged.some(({ other }) => other < onsetTime && other > onsetTime - MOMENT)) return false;
    let struck = ringing || (readings.length > 0 && judged.some(({ to }) => to < readings[0].time));
    let lowest = Infinity;
    for (let i = 0; i < readings.length && readings[i].time < onsetTime; i += 1) {
      const { time, level } = readings[i];
      lowest = Math.min(lowest, level);
      const rose = i >= 3 && level - Math.min(...readings.slice(i - 3, i).map((one) => one.level)) >= RISES;
      const answered = rose && judged.some(({ from, to }) => time >= from && time <= to);
      struck = struck || answered;
      if (level > loud - CLEAR && !(rose ? answered : struck)) return false;
    }
    return lowest <= loud - (ringing ? DIES : CLEAR);
  }

  // The keys the source named from a strike on, each with how strong it was, over all that has been heard of it.
  function soundingAt(onsetTime) {
    const sums = new Map();
    for (const { time, notes } of readings) {
      if (time < onsetTime || time > onsetTime + SOUNDS) continue;
      for (const { midi, strength } of notes) sums.set(midi, (sums.get(midi) ?? 0) + strength);
    }
    return sums;
  }

  // Whether a strike is one of a search: of fewer keys than one before it in the row, or of another key than the last, when of
  // `keys`, those of the step, the strongest at each of the two hardly sounded at the other. `standsOut`: what sounds is what was
  // struck, not the room.
  function isSearch(onsetTime, loud, keys, standsOut) {
    if (!here.length || here.length >= SEARCH) return false;
    if (here.some((one) => one.loud > loud + FEWER)) return true;
    if (!standsOut) return false;
    const [before, now] = [here[here.length - 1].time, onsetTime].map(soundingAt);
    const strongestOf = (sums) => keys.filter((midi) => sums.has(midi)).sort((a, b) => sums.get(b) - sums.get(a))[0];
    const [was, is] = [strongestOf(before), strongestOf(now)];
    // How strong a key is beside the strongest one. When none of the step is named at a strike that is NaN, and nothing is said of it.
    const share = (sums, midi, strongest) => (sums.get(midi) ?? 0) / sums.get(strongest);
    return share(before, is, was) < HARDLY && share(now, was, is) < HARDLY;
  }

  return {
    hear(time, level, notes = []) {
      levels.add(time, level);
      if (!Number.isFinite(time) || !Number.isFinite(level)) return;
      if (readings.length && time < readings[readings.length - 1].time) {
        readings = [];
        judged = [];
        here = [];
        certain = -Infinity;
      }
      readings.push({ time, level, notes });
      while (readings[0].time < time - KEPT) readings.shift();
    },
    answer({ type, time, onsetTime, confidence }) {
      const [from, to] = Number.isFinite(onsetTime) ? STRUCK.map((after) => onsetTime + after) : TOLD.map((after) => time + after);
      const isOther = type === 'wrong' || (type === 'unclear' && confidence < UNLIKELY);
      judged = [...judged.filter((one) => one.to > time - 2 * KEPT), { from, to, other: isOther ? onsetTime : -Infinity }];
      if (type !== 'match') return;
      const loud = levels.level(onsetTime);
      if (loud === null || !(levels.rise(onsetTime) >= RISEN)) return;
      usual = [...usual, loud].slice(-USUAL);
      certain = onsetTime;
    },
    weigh(event, keys = []) {
      const isUnsure = event.type === 'unclear' || event.type === 'progress';
      if (!isUnsure && event.type !== 'wrong') return event;
      const times = Number.isFinite(event.onsetTime) ? [event.onsetTime] : AGO.map((ago) => event.time - ago);
      const [onsetTime] = times;
      const rises = times.map((time) => levels.rise(time)).filter((rise) => rise !== null);
      const rooms = [levels.room(onsetTime), levels.room(onsetTime, 8)].filter((room) => room !== null);
      const loud = levels.level(onsetTime);
      if (!rises.length || !rooms.length || loud === null) return event;
      const rise = Math.max(...rises);
      const room = Math.max(...rooms);
      const ringing = onsetTime - certain <= RINGING;
      const isCertain = loud - room >= CLEAR || afterPianoOnly(onsetTime, loud, ringing);
      const isFar = isCertain || (ringing && rise >= CLEAR);
      if (isCertain) certain = onsetTime;
      here = here.filter(({ id }) => id === event.id);
      if (here.length && onsetTime - here[here.length - 1].time > KEPT) here = [];
      const ofSearch = isUnsure && isSearch(onsetTime, loud, keys, isFar || rise >= DROWNED);
      here.push({ id: event.id, time: onsetTime, loud });
      if (ofSearch) return { ...event, confidence: 0 };
      // A wrong key is one whatever the room; it is only looked at for what it says of the strikes after it.
      if (!isUnsure || isFar) return event;
      const drowned = rise < DROWNED && room >= LOUD_ROOM;
      if (!usual.length) return { ...event, ...(rise < RISEN || loud < room ? { confidence: 0 } : { faint: true }), drowned };
      return loud < usualLevel() - NEAR ? { ...event, confidence: 0 } : { ...event, faint: true, drowned };
    },
    afresh() {
      here = [];
    },
    reset() {
      levels.reset();
      readings = [];
      judged = [];
      here = [];
      usual = [];
      certain = -Infinity;
    },
  };
}
