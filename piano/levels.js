// How loud the room is, how loud a strike was, and how far it stood out: the levels a microphone reports, kept for a few seconds.
//
// The detector says 13 times a second how loud the sound was (`hear`: `level` in dBFS, an RMS over the time since the
// `hear` before it, and `time`, when that ended). What it says about strikes goes by their pitch and their partials, and
// a voice, a television or somebody humming can have those too. The level tells what they cannot: whether something was
// struck at that moment, for a strike makes the whole sound louder at once.
//
// Pure: no clock, no events; whoever listens to a source passes its readings on. Only those of a microphone tell anything: a MIDI
// keyboard and the keys on the screen know what was struck, and make up a level for the meter to move. Without readings nothing
// here has an answer: level(), rise() and room() are null.

const BEFORE = 0.25; // s before a strike whose level it is held against: what sounded there, and a voice between two syllables
const AFTER = 0.15; // s after it within which it is at its loudest
const FEW = 2; // readings before a strike under which nothing is said about it
const SHARE = 0.75; // of the readings of the room lie under its level: a voice is quiet between its words, and it is they that count
const ROOM_FEW = 12; // readings under which nothing is said about the room: about a second

/**
 * Keeps the readings of the last few seconds.
 *
 * @param {object} [options]
 * @param {number} [options.seconds=8]  how long a reading is kept
 * @returns {{
 *   add: (time: number, level: number) => void,
 *   level: (onsetTime: number) => number | null,
 *   rise: (onsetTime: number) => number | null,
 *   room: (until: number, seconds?: number) => number | null,
 *   reset: () => void }}
 *
 * - `add(time, level)` takes one `hear` event: when the reading ended (s) and its level (dBFS). What is no number is no
 *   reading. A time before that of the last reading is a clock that began anew: what was kept before is dropped.
 * - `level(onsetTime)` is how loud a strike at that time was, in dBFS: the loudest reading from the one that holds it to 0.15 s
 *   after it, so far. Null while that one is not there.
 * - `rise(onsetTime)` is by how many dB it stood out: that level above the mean of the readings in the quarter second before it.
 *   Negative when it was quieter than what it was struck into. Null while there are too few readings to say.
 * - `room(until, seconds = 3)` is how loud the room was in the `seconds` before that time, in dBFS: the level that a quarter
 *   of the readings reached. Null while there are too few of them.
 * - `reset()` forgets everything: the times start anew (the detector was reset, the source was paused or is another one).
 */
export function createLevels({ seconds = 8 } = {}) {
  let readings = []; // { time, level }, the oldest first; each is of the sound since the one before it

  const holding = (onsetTime) => readings.findIndex(({ time }) => time >= onsetTime);

  // How loud a strike was that lies in this reading.
  function loudest(at, onsetTime) {
    const own = readings.slice(at).filter((_, i) => i === 0 || readings[at + i - 1].time <= onsetTime + AFTER);
    return Math.max(...own.map(({ level }) => level));
  }

  return {
    add(time, level) {
      if (!Number.isFinite(time) || !Number.isFinite(level)) return;
      if (readings.length && time < readings[readings.length - 1].time) readings = [];
      readings.push({ time, level });
      while (readings[0].time < time - seconds) readings.shift();
    },
    level(onsetTime) {
      const at = holding(onsetTime);
      return at < 0 ? null : loudest(at, onsetTime);
    },
    rise(onsetTime) {
      const at = holding(onsetTime);
      if (at < FEW) return null;
      const before = readings.slice(0, at).filter(({ time }) => time > onsetTime - BEFORE);
      if (before.length < FEW) return null;
      return loudest(at, onsetTime) - before.reduce((sum, { level }) => sum + level, 0) / before.length;
    },
    room(until, span = 3) {
      const levels = readings.filter(({ time }) => time <= until && time > until - span).map(({ level }) => level);
      if (levels.length < ROOM_FEW) return null;
      return levels.sort((a, b) => a - b)[Math.floor(SHARE * levels.length)];
    },
    reset() {
      readings = [];
    },
  };
}
