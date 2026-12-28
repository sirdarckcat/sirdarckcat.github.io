// Was something struck? The answers of the detector, held against what the microphone delivered around them.
//
// The detector goes by pitch and partials, and a voice, a television or somebody humming has those too: in twenty seconds
// of talk with nobody at the piano it takes a low key for struck three to six times. In practice that does little harm, for
// there the player is at work; but the sound check asks whether this piano is heard at all, and there only a strike will do.
// What tells a strike is in the `hear` events, 13 a second: how loud it was, and which keys seemed to sound.
//
// 1. A strike makes the sound louder at once. So does a syllable after a pause; but it is no louder than those before it.
// 2. A steady room, one with a fan in it, has nothing that could be taken for a key: there it need not even be louder.
// 3. In talk as loud as the piano a strike hardly rises. But a key keeps its pitch while it sounds, and a voice glides
//    through it: a key that was matched is one that goes on being named, or its octave, which is how a low key is named.
//    Humming and music keep their pitches as a key does: where such tones are held this proves nothing.
//    Of a high key hardly anything is named beside a voice, it is too soon over. But the detector is seldom as sure of one
//    that a voice makes; and music, which makes them too, does so again and again.
// 4. A sound that is there at once and then does nothing but die away was struck, whether the detector took it for a strike
//    or said nothing of it. It is not the room: what is struck next need not be louder than that. Where hardly anything else
//    was heard yet, for the first strike came right after listening began and the next into its sound, the room is still no
//    louder than the quietest moment so far.
// 5. A key that was matched out of silence was struck, however loud it was before that silence: somebody tried the piano, or
//    said something, and is done with it. Whoever goes on talking seldom leaves such a silence.
//
// The numbers were fitted to what the detector said of talk, a television, humming, a metronome and a fan with nobody at
// the piano, and of strikes with and without them, simulated and recorded.
//
// Pure: no clock of its own, and for a microphone only, as the sound check is: a MIDI keyboard and the keys on the screen know
// what was struck. As long as there are no levels at all, every answer passes for a strike.

import { createLevels } from './levels.js';

const KEPT = 400; // readings, half a minute
const ROOM = 106; // of them the latest that are of the room are what is known of it: eight seconds ...
const ROOM_FEW = 12; // ... nothing is known from fewer than so many ...
const ROOM_ENOUGH = 40; // ... and from so many, three seconds, one knows how loud it gets
const AFTER = 0.15; // s after a strike within which it is at its loudest, as in levels.js
const ATTACK = 0.3; // s from a strike in which the sound may still be growing with it
const RINGS = 1; // s for which what is heard after a strike is that strike ringing, and longer while it only dies away ...
const RESTS = 2; // ... which it no longer does when it has not got softer for so many seconds: that is the room
const GROWN = 6; // dB by which the sound grows when something new begins, and by which a strike stands out
const LOUDEST = 2; // dB by which a strike is louder than all that the room did in those eight seconds, and a voice is not
const STEADY = 3; // dB from the quiet readings to the loudest one of a room without a voice; a tenth of them lie below the quiet
const CALM = 3; // dB above the room that it may be before a strike when nothing else was sounding
const SOFTER = 12; // dB below the last strike that a new one may still be; what is softer is most likely that one ringing on
const FAR_OUT = 15; // dB above the quietest moment at which a sound is a strike while the room is not known; and above the room at
// which one is that does nothing but die away ...
const DIES_TO = 0.5; // ... until so many seconds after it, as one does that nobody told of ...
const DIES = 1; // ... without growing by more dB than this; a voice has said the next syllable by then
const SILENT = 0.6; // s before a strike in which it was as quiet as it ever is here, within the dB of CALM ...
const OUT_OF_SILENCE = 12; // ... and dB above that silence at which a match is a strike
const TONES_IN = 66; // readings of the room, five seconds, that are asked for held tones:
const HELD = 4; // readings one after the other with the same key on top make one ...
const TONES = 0.2; // ... and this share of the readings in such tones makes a room of humming or music
const HUSHED = 10; // dB below the room from which on it does not matter which key seems to sound
const NAMED = 0.3; // of the strength of the key that is named first
const OCTAVE = 12;
const NAMED_FROM = 0.05; // s after a strike from which on it has to be named ...
const NAMED_TO = 0.4; // ... in every reading up to there
const NEARLY = 1; // readings that may lack it when a second match says the same ...
const AGAIN = 6; // ... within so many seconds ...
const APART = 0.6; // ... and at least so many later, or both may be of one sound
const HIGH = 74; // keys from this one up, higher than anybody speaks, were struck when the detector is ...
const SURE = 0.95; // ... so sure of them (the `confidence` of its match), the sound ...
const RISEN = 3; // ... grew by so many dB with them ...
const SELDOM = 3; // ... and no more readings than this of the five seconds before name them

const quantile = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];

/**
 * Listens to the `hear` events of a source and tells of the source's answers whether something was struck.
 *
 * @returns {{
 *   hear: (event: { time: number, level: number, notes?: Array<{ midi: number, strength: number }> }) => void,
 *   judge: (answer: { onsetTime: number, keys?: number[], confidence?: number }) => 'yes' | 'no' | 'rings' | 'wait',
 *   took: (onsetTime: number) => void,
 *   loudness: () => { level: number, over: number | null } | null }}
 *
 * - `judge({ onsetTime, keys, confidence })` says whether there was a strike at that time: 'yes', 'no', or 'rings' when nothing
 *   has been heard since the last one but that. `keys` are given for a match alone, with the detector's `confidence`: they are
 *   what went on sounding if it was one.
 *   'wait': the readings to tell are not there yet, ask again after the next `hear`, at the latest half a second after the
 *   strike. Without `keys` the level alone decides, and it is there when the detector says so: that a sound was something else
 *   than the key is a strong thing to say, and music has other keys all the time.
 * - `took(onsetTime)` tells that this was a strike of the player, so that what is heard after it is not taken for the room.
 * - `loudness()` is how loud the last of these was: `level` in dBFS, with whatever else was to be heard at that moment, and
 *   `over`, how many dB that was above the room, null when too little had been heard of it. It is null while there are no
 *   levels, and until a fifth of a second after the strike: a match is there before the sound is at its loudest.
 */
export function createStrikes() {
  const levels = createLevels();
  let readings = []; // { time, level, notes, rings }, the oldest first; `rings`: it is of the last strike and not of the room
  let strike = null; // the last one that was told of: { time, level, room, lowest, softer, dying }: `room` the level of that
  // before it, `lowest` how far it has died away and `softer` when it did so last, `dying` whether that is all it has done
  let nearly = -Infinity; // when a match was last named in nearly all of its readings

  // Is a reading what is left of the last strike?
  function ringing({ time, level }) {
    if (!strike || time <= strike.time) return false;
    if (time < strike.time + ATTACK) return true;
    if (level < strike.lowest - DIES) Object.assign(strike, { lowest: level, softer: time });
    else if (level > strike.lowest + GROWN || time > strike.softer + RESTS) strike.dying = false;
    return strike.dying || time < strike.time + RINGS;
  }

  // The share of these readings that lie in held tones.
  function tones(heard, loud) {
    let held = 0;
    let run = [];
    for (const reading of [...heard, null]) {
      const top = reading && reading.level > loud - HUSHED && reading.notes.length ? reading.notes[0].midi : null;
      if (run.length && top !== run[0]) {
        if (run.length >= HELD) held += run.length;
        run = [];
      }
      if (top !== null) run.push(top);
    }
    return held / heard.length;
  }

  // The readings until a time that are of the room: neither of a strike that was told of nor of one that nobody told of.
  function ofTheRoom(until) {
    const heard = readings.filter(({ time }) => time <= until);
    const room = [];
    for (let i = 0; i < heard.length; i++) {
      const struck = heard[i].rings ? 1 : untold(heard, i);
      if (struck) i += struck - 1;
      else room.push(heard[i]);
    }
    return room;
  }

  // How many readings, from this one on, are of a strike that nobody told of? 0 when there was none.
  function untold(heard, at) {
    if (at === 0) return 0;
    const began = heard[at - 1].level;
    const sound = heard.slice(at);
    let lowest = sound[0].level;
    if (lowest < began + GROWN) return 0;
    let i = 1;
    for (; i < sound.length && sound[i].level > began + CALM; i++) {
      const { level } = sound[i];
      const grows = level > lowest + DIES;
      if (grows && sound[i - 1].time > sound[0].time + AFTER) break;
      lowest = grows ? level : Math.min(lowest, level);
    }
    return sound[i - 1].time - sound[0].time >= DIES_TO ? i : 0;
  }

  // What the room is like by its readings: its level and its loudest one, whether it is steady, and whether tones are held in
  // it. null while too little was heard of it.
  function likeness(all) {
    const heard = all.slice(-ROOM);
    if (heard.length < ROOM_FEW) return null;
    const sorted = heard.map((reading) => reading.level).sort((a, b) => a - b);
    const level = quantile(sorted, 0.75);
    const loudest = sorted[sorted.length - 1];
    return {
      level,
      loudest: heard.length < ROOM_ENOUGH ? Infinity : loudest,
      steady: loudest - quantile(sorted, 0.1) <= STEADY,
      tonal: tones(heard.slice(-TONES_IN), level) >= TONES,
    };
  }

  // Whether all readings are there that say how loud a strike was.
  const whole = (onsetTime) => readings.length > 0 && readings[readings.length - 1].time > onsetTime + AFTER;

  const soft = (loud) => strike !== null && loud < strike.level - SOFTER;

  // The quietest it has been until a time, as long as what was heard is hardly ever the room itself. Infinity when too little was
  // heard to say, or when the room is known: it may have been that quiet between two words.
  function quietest(until, room) {
    const heard = readings.filter(({ time }) => time <= until).map(({ level }) => level);
    const isKnown = room !== null && room.loudest < Infinity;
    return isKnown || heard.length < (room ? ROOM_ENOUGH : ROOM_FEW) ? Infinity : Math.min(...heard);
  }

  // By the level alone: is this a sound that the room does not make?
  function standsOut(onsetTime, loud, room) {
    const rise = levels.rise(onsetTime);
    if (rise === null || soft(loud)) return false;
    if (rise >= GROWN && loud >= quietest(onsetTime, room) + FAR_OUT) return true;
    if (!room) return false;
    if (room.steady && (rise >= GROWN || loud - rise <= room.level + CALM)) return true;
    return rise >= GROWN && loud >= room.loudest + LOUDEST;
  }

  // Was it as quiet as it ever is here for some time before this sound?
  function outOfSilence(onsetTime, loud) {
    const before = readings.filter(({ time }) => time <= onsetTime);
    if (before.length < ROOM_FEW) return false;
    const silence = quantile(before.map(({ level }) => level).sort((a, b) => a - b), 0.1);
    return loud >= silence + OUT_OF_SILENCE && before.every(({ time, level }) => time <= onsetTime - SILENT || level <= silence + CALM);
  }

  // Whether a reading names one of these keys.
  const names = (keys) => ({ notes }) => notes.some(({ midi, strength }) => strength >= NAMED && keys.includes(midi));

  // Of the readings after a strike, how many name none of its keys? null while they are not all there.
  function unnamed(onsetTime, keys) {
    if (readings[readings.length - 1].time < onsetTime + NAMED_TO) return null;
    const after = readings.filter(({ time }) => time > onsetTime + NAMED_FROM && time <= onsetTime + NAMED_TO);
    return after.length - after.filter(names([...keys, ...keys.map((key) => key + OCTAVE)])).length;
  }

  // Are these high keys that the detector is sure of, and new here?
  function highAndNew(onsetTime, keys, confidence) {
    if (Math.min(...keys) < HIGH || !(confidence >= SURE) || !(levels.rise(onsetTime) >= RISEN)) return false;
    const before = readings.filter(({ time }) => time <= onsetTime).slice(-TONES_IN);
    return before.length >= ROOM_ENOUGH && before.filter(names(keys)).length <= SELDOM;
  }

  // Has the sound only died away since a strike? null while it is too early to say. (Where it is down in the room it goes with that.)
  function diesAway(onsetTime, loud, room) {
    if (readings[readings.length - 1].time < onsetTime + DIES_TO) return null;
    const heard = readings.filter(({ time }) => time >= onsetTime && time <= onsetTime + DIES_TO).map(({ level }) => level);
    let lowest = loud;
    for (const level of heard.slice(heard.indexOf(loud))) {
      if (level > lowest + DIES && level > room.level + CALM) return false;
      lowest = Math.min(lowest, level);
    }
    return true;
  }

  return {
    hear({ time, level, notes }) {
      if (!Number.isFinite(time) || !Number.isFinite(level)) return;
      if (readings.length && time < readings[readings.length - 1].time) {
        readings = [];
        strike = null;
        nearly = -Infinity;
      }
      levels.add(time, level);
      readings.push({ time, level, notes: Array.isArray(notes) ? notes : [], rings: ringing({ time, level }) });
      if (readings.length > KEPT) readings.shift();
      if (strike && time <= strike.time + ATTACK) strike.level = levels.level(strike.time) ?? -Infinity;
    },
    judge({ onsetTime, keys, confidence }) {
      const loud = levels.level(onsetTime);
      if (loud === null) return readings.length ? 'wait' : 'yes';
      const heard = ofTheRoom(onsetTime);
      const room = likeness(heard);
      if (standsOut(onsetTime, loud, room)) return 'yes';
      const [last] = readings.filter(({ time }) => time <= onsetTime).slice(-1);
      const no = !last || heard.includes(last) ? 'no' : 'rings';
      if (!keys) return no;
      if (outOfSilence(onsetTime, loud)) return 'yes';
      if (soft(loud) && !(room && room.steady)) return whole(onsetTime) ? no : 'wait';
      if (!room || !room.tonal) {
        if (highAndNew(onsetTime, keys, confidence)) return 'yes';
        const lacking = unnamed(onsetTime, keys);
        if (lacking === null) return 'wait';
        const second = onsetTime - nearly >= APART && onsetTime - nearly <= AGAIN;
        if (lacking <= NEARLY) nearly = onsetTime;
        if (lacking === 0 || (lacking <= NEARLY && second)) return 'yes';
      }
      if (!room || loud < room.level + FAR_OUT) return whole(onsetTime) ? no : 'wait';
      const dies = diesAway(onsetTime, loud, room);
      return dies === null ? 'wait' : dies ? 'yes' : no;
    },
    took(onsetTime) {
      const room = likeness(ofTheRoom(onsetTime));
      strike = {
        time: onsetTime, level: levels.level(onsetTime) ?? -Infinity, room: room && room.level,
        lowest: Infinity, softer: onsetTime, dying: true,
      };
      for (const reading of readings) if (reading.time > onsetTime) reading.rings = ringing(reading);
      nearly = -Infinity;
    },
    loudness() {
      if (!strike || !whole(strike.time)) return null;
      const { level, room } = strike;
      return { level, over: room === null ? null : level - room };
    },
  };
}
