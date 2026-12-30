// Which of a microphone's answers can have been strikes, by how loud it was when they were made.
//
// The detector answers whatever begins like a struck key, and a voice, a television or somebody humming begins like one now and
// then: with nobody at the piano some of its answers ('unclear', 'progress') are to talk. What it names does not tell which. The
// level does, mostly (levels.js):
// - A strike in a quiet room stands far out of it, further than a syllable stands out of talk. That was a strike.
// - Where play goes on it does not, for what is heard before it is the piano: that is no noise. A piano dies away, and gets louder
//   only when a key is struck; to that the detector has an answer. A voice goes up and down by itself all the time, and a machine
//   goes on as it is. So within some seconds of a strike, when nothing was heard but such a piano, this was a strike as well. So
//   was what rises far above the moment before it, but a syllable can do that too: this one does not vouch for the next.
// - In a loud room a strike does not stand out. But it is about as loud as those the detector has confirmed lately, and what is
//   said or played at the other end of the room is not: that was no strike. As long as none has been confirmed nobody knows how
//   loud the player is, or whether there is one yet, and only what stands far out can have been one. (Now and then the detector
//   confirms what was talk. It does so in the middle of it, and what does not even rise a little says nothing of a player.)
// - What is as loud as a strike and does not stand out may be either. Talk makes such an answer every ten to twenty seconds, a
//   player every few: it is marked as faint, and the session, which counts the tries at a step, does not hold it for long.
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
const NEAR = 6; // dB: a strike in a loud room is hardly ever quieter than the player's strikes are by more than this
const RISEN = 4; // dB above the quarter second before it from which a confirmed strike says how loud the player is
const DROWNED = 10; // dB above the quarter second before it under which a strike hardly stands out
const LOUD_ROOM = -50; // dBFS from which on a room can be the reason for that: a firm key arrives at -35 to -15
const USUAL = 12; // confirmed strikes that say how loud the player strikes,
const SHARE = 0.75; // by their upper quartile: what the detector has taken talk for lies below it
const AFTER = 0.15; // s after a strike within which it is at its loudest, as in levels.js
const KEPT = 8.5; // s of readings kept
// 'progress' does not say when the strike was made. The detector takes 0.15 to 0.4 s: it was at one of these times before (s).
const AGO = [0.3, 0.2];

/**
 * @returns {{
 *   hear: (time: number, level: number) => void,
 *   answer: (event: object) => void,
 *   weigh: (event: object) => object,
 *   reset: () => void }}
 *
 * - `hear(time, level)` takes every `hear` event of the detector.
 * - `answer(event)` takes every other event of it, as it comes and before it is weighed: a 'match' says how loud the player is,
 *   and any of them that what began then has been judged.
 * - `weigh(event)` gives an 'unclear' or 'progress' event back with what the level says of it, and any other as it is:
 *   `confidence: 0` when it was no strike, for all that is known; `faint: true` when it may have been one or not. `drowned: true`
 *   when it was as loud as a strike of the player, as far as that is known, and hardly stood out of the quarter second before it
 *   in a room that is loud: that is the likely reason why it was not made out.
 * - `reset()` forgets everything: another input, or the same one opened again.
 */
export function createLoudness() {
  const levels = createLevels();
  let readings = []; // the last ones, for how loud a strike itself was: { time, level }
  let usual = []; // how loud the last confirmed strikes were, the oldest first
  let certain = -Infinity; // when the last strike was made that was one for certain
  let judged = []; // the strikes the detector has answered: { from, to }, when the level went up with them

  // How loud a strike made at a time was: the loudest reading from the one that holds it to 0.15 s after it.
  function levelOf(onsetTime) {
    const at = readings.findIndex(({ time }) => time >= onsetTime);
    if (at < 0) return null;
    const own = readings.slice(at).filter((_, i) => i === 0 || readings[at + i - 1].time <= onsetTime + AFTER);
    return Math.max(...own.map(({ level }) => level));
  }

  const usualLevel = () => [...usual].sort((a, b) => a - b)[Math.floor(SHARE * usual.length)];

  // Whether all that was heard before a strike of this loudness was the piano, struck and dying away.
  function afterPianoOnly(onsetTime, loud) {
    let lowest = Infinity;
    for (let i = 0; i < readings.length && readings[i].time < onsetTime; i += 1) {
      const { time, level } = readings[i];
      lowest = Math.min(lowest, level);
      const rose = i >= 3 && level - Math.min(...readings.slice(i - 3, i).map((one) => one.level)) >= RISES;
      if (rose && level > loud - CLEAR && !judged.some(({ from, to }) => time >= from && time <= to)) return false;
    }
    return lowest <= loud - DIES;
  }

  return {
    hear(time, level) {
      levels.add(time, level);
      if (!Number.isFinite(time) || !Number.isFinite(level)) return;
      if (readings.length && time < readings[readings.length - 1].time) {
        readings = [];
        judged = [];
        certain = -Infinity;
      }
      readings.push({ time, level });
      while (readings[0].time < time - KEPT) readings.shift();
    },
    answer({ type, time, onsetTime }) {
      const [from, to] = Number.isFinite(onsetTime) ? STRUCK.map((after) => onsetTime + after) : TOLD.map((after) => time + after);
      judged = [...judged.filter((one) => one.to > time - KEPT), { from, to }];
      if (type !== 'match') return;
      const loud = levelOf(onsetTime);
      if (loud === null || !(levels.rise(onsetTime) >= RISEN)) return;
      usual = [...usual, loud].slice(-USUAL);
      certain = onsetTime;
    },
    weigh(event) {
      if (event.type !== 'unclear' && event.type !== 'progress') return event;
      const times = Number.isFinite(event.onsetTime) ? [event.onsetTime] : AGO.map((ago) => event.time - ago);
      const rises = times.map((time) => levels.rise(time)).filter((rise) => rise !== null);
      const rooms = [levels.room(times[0]), levels.room(times[0], 8)].filter((room) => room !== null);
      const loud = levelOf(times[0]);
      if (!rises.length || !rooms.length || loud === null) return event;
      const rise = Math.max(...rises);
      const room = Math.max(...rooms);
      const intoRinging = times[0] - certain <= RINGING;
      if (loud - room >= CLEAR || (intoRinging && afterPianoOnly(times[0], loud))) {
        certain = times[0];
        return event;
      }
      if (intoRinging && rise >= CLEAR) return event;
      const drowned = rise < DROWNED && room >= LOUD_ROOM;
      if (!usual.length) return { ...event, confidence: 0, drowned };
      return loud < usualLevel() - NEAR ? { ...event, confidence: 0 } : { ...event, faint: true, drowned };
    },
    reset() {
      levels.reset();
      readings = [];
      judged = [];
      usual = [];
      certain = -Infinity;
    },
  };
}
