// replay.js: plays a take (take.js) as it was played: the sound that the microphone heard, or the keys of an exact input through
// the synth. What the page shows meanwhile is app.js's to ask of the take.
//
// Nothing here has a timer. As with transport.js the page calls pump(now) on every animation frame, and each call hands over what
// falls due within the next 0.4 s, each thing with its time on the audio clock.
//
// - The sound goes out in pieces of about a second, each begun at the very frame at which the one before it ends. Whatever is
//   done to it is done to its samples before that: the gain, the same for the whole take; a bend where it would clip; and, at
//   both sides of a place where something was left out, 20 ms down and 20 ms up. So the pieces of a stretch join without a seam.
//   They have the rate the take was recorded with, and a frame here is one of that: a context of another day may have another
//   rate, and the browser then makes them fit.
// - A run is what plays from one start to the next pause. Each has a gain node of its own, which silences it, and nothing that
//   comes after it, within 20 ms.
// - The page shows what is being heard and not what is being handed to the loudspeaker: the clock is read less the delay the
//   browser gives for that.

import { soundOf } from './tape.js';

const AHEAD = 0.4; // s of audio time handed over in advance
const LEAD = 0.06; // s: a start is put this far in the future, so that its beginning is on time like all the rest
const PIECE = 1; // s. The last one of a stretch may be half as long again: no sliver is left
const FADE = 0.02; // s, down to silence and up again
const HOLD = 0.005; // s of it before the way down begins: the clock that is read lags the one that renders

const LOUDEST = 10 ** (-4 / 20); // -4 dBFS: where the loudest moments of a take are brought to,
const TOO_LOUD = 0.01; // the loudest hundredth of them left aside,
const KNOCKS = 3; // and of a take too short for that up to so many as are knocks: one on the device is not to keep all else low
const MOST_GAIN = 10 ** (36 / 20);
// Some time after its loudest moment less than this is left of a knock, and more of a chord, but for the very shortest.
const LEFT = 0.4;
const LEFT_FROM = 0.06; // s
const LEFT_TO = 0.12;
// As in the synth: under the knee the sound is left as it is, above it bends towards the ceiling and never reaches it.
const KNEE = 0.8;
const CEILING = 0.98;

const bent = (size) => (size <= KNEE ? size : KNEE + (CEILING - KNEE) * Math.tanh((size - KNEE) / (CEILING - KNEE)));

// Whether what is loudest in a chunk is a knock.
function isKnock({ frame, step, count }, sound, rate) {
  const length = step * count;
  const [from, to] = [LEFT_FROM, LEFT_TO].map((time) => Math.round(time * rate));
  const sizes = soundOf(sound, frame, frame + length + to).map(Math.abs);
  let loudest = 0;
  for (let i = 1; i < length; i++) if (sizes[i] > sizes[loudest]) loudest = i;
  return sizes.subarray(loudest + from, loudest + to).every((size) => size < LEFT * sizes[loudest]);
}

// The gain that brings the loudest moments of a take to where they are wanted.
function gainFor({ sound, strikes }, rate) {
  const isStruck = ({ frame, step, count }) => strikes.some((time) => time * rate >= frame && time * rate < frame + step * count);
  const byPeak = [...sound].sort((a, b) => b.peak - a.peak);
  let aside = Math.floor(byPeak.length * TOO_LOUD);
  // Only while something is left that was struck: whoever plays but a short chord or two is not to hear the room instead.
  while (aside < KNOCKS && byPeak.slice(aside + 1).some(isStruck) && isKnock(byPeak[aside], sound, rate)) aside++;
  const loudest = byPeak.length ? byPeak[aside].peak : 0;
  return loudest > 0 ? Math.min(MOST_GAIN, LOUDEST / loudest) : 1;
}

/**
 * Creates a player for a take. It plays nothing until it is told to.
 *
 * @param {object} options
 * @param {object} options.take  what readTake (take.js) gives
 * @param {AudioContext} options.audio  the context it is to be heard in, which may have another rate than the one it was recorded in
 * @param {object} options.synth  synth.js on that context
 * @returns {{
 *   play: (at: number, now: number) => void, pause: (now: number) => void, seek: (at: number, now: number) => void,
 *   pump: (now: number) => { at: number, ended: boolean }, stop: () => void,
 *   playing: boolean, position: number, seconds: number }}
 *
 * Every `now` is a reading of `audio.currentTime`; every `at` a second of the take on its clock without the waits, held between
 * its beginning and its end.
 *
 * - `play(at, now)` plays from there. What was playing is silenced first. Keys that were down already are not struck again; the
 *   pedal is where it was then, wherever the synth has it now. While it plays nobody else is to move it.
 * - `pump(now)` hands over what falls due next; to be called on every animation frame while it plays. It tells which moment is
 *   being heard, and once, when the last one has been, that the take has `ended`: it does not play any more then.
 * - `pause(now)` silences it and keeps the place in `position`; `play(position, now)` goes on.
 * - `seek(at, now)` goes on from there while it plays, and otherwise only moves the place.
 * - `stop()` silences it for good.
 * - Silence is reached within 20 ms, without a click. Notes of the synth fade as synth.allOff has them fade.
 */
export function createReplay({ take, audio, synth }) {
  const { seconds, rate } = take;
  const framesOf = (duration) => Math.round(duration * rate);
  const end = framesOf(seconds);
  const gain = gainFor(take, rate);
  // Where each stretch begins and ends in the replay, and where it begins on the tape, all in frames.
  const stretches = take.stretches.map(({ at, from }, i) => {
    const next = take.stretches[i + 1];
    return { begin: framesOf(at), end: next ? framesOf(next.at) : end, tape: framesOf(from) };
  });

  let position = 0; // where it stands while it does not play
  // While it plays: the moment `at` it was started from, the `time` on the clock at which that sounds, and how far it is heard
  // (`heard`) and handed over: the keys to `struck`, the sound to the frame `next`.
  let run = null;

  const within = (at) => Math.min(seconds, Math.max(0, Number.isFinite(at) ? at : 0));
  const timeOf = (at) => run.time + at - run.at;
  const latency = () => audio.outputLatency || audio.baseLatency || 0;

  // The moment that is being heard. It never goes back: the browser may think better of the delay at any time.
  function heardAt(now) {
    run.heard = Math.max(run.heard, within(run.at + now - latency() - run.time));
    return run.heard;
  }

  // The sound from a frame of the replay on, as it is to be played.
  function samplesOf(first, count, stretch) {
    const tape = stretch.tape + first - stretch.begin;
    const samples = soundOf(take.sound, tape, tape + count);
    const fade = FADE * rate;
    const up = Math.max(stretch.begin, run.first);
    for (let i = 0; i < count; i++) {
      const share = Math.min(1, (first + i - up) / fade, (stretch.end - first - i) / fade);
      const value = samples[i] * gain * share;
      samples[i] = Math.sign(value) * bent(Math.abs(value));
    }
    return samples;
  }

  // The next piece of the sound. It takes some milliseconds to make, on a slow machine and for the first time a good many.
  function makePiece() {
    const first = run.next;
    const stretch = stretches.find((one) => first < one.end);
    const left = stretch.end - first;
    const count = left < 1.5 * PIECE * rate ? left : framesOf(PIECE);
    run.next += count;
    const buffer = audio.createBuffer(1, count, rate);
    buffer.copyToChannel(samplesOf(first, count, stretch), 0);
    return { first, buffer };
  }

  function sendPiece({ first, buffer }) {
    const { node, sources } = run;
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(node);
    sources.add(source);
    source.onended = () => {
      source.disconnect();
      sources.delete(source);
    };
    const when = (run.start + first - run.first) / rate;
    // Where the page has been held up, what is over is over: a source started too late would play it all, into the next one.
    const late = Math.max(0, audio.currentTime + HOLD - when);
    source.start(when + late, late);
  }

  function sendKey({ at, type, midi, velocity, down }) {
    run.usesSynth = true;
    if (type === 'on') synth.noteOn(midi, velocity, timeOf(at));
    else if (type === 'off') synth.noteOff(midi, timeOf(at));
    else synth.pedal(down, timeOf(at));
  }

  function handOver(now) {
    const until = run.at + now + AHEAD - run.time;
    while (take.sound.length && run.next < Math.min(end, framesOf(until))) sendPiece(makePiece());
    if (until <= run.struck) return;
    for (const event of take.between(run.struck, until < seconds ? until : Infinity)) sendKey(event);
    run.struck = until < seconds ? until : Infinity;
  }

  function hush() {
    if (!run) return;
    const { node, sources, usesSynth } = run;
    run = null;
    if (usesSynth) synth.allOff();
    if (!node) return;
    const now = audio.currentTime; // read anew: a way down that begins in the past, because the page was held up, is a click
    node.gain.setValueAtTime(1, now + HOLD);
    node.gain.linearRampToValueAtTime(0, now + FADE);
    for (const source of sources) source.stop(now + FADE);
  }

  function play(from, now) {
    const at = within(from);
    hush();
    const first = framesOf(at);
    run = { at, time: 0, start: 0, first, heard: at, struck: at, next: first, node: null, sources: new Set(), usesSynth: false };
    let piece = null;
    if (take.sound.length) {
      run.node = audio.createGain();
      run.node.connect(audio.destination);
      if (first < end) piece = makePiece();
    }
    // Only now, with the first piece ready, is it known when it can begin.
    const begins = Math.max(now, audio.currentTime);
    run.start = Math.ceil((begins + LEAD) * rate);
    run.time = run.start / rate;
    if (piece) sendPiece(piece);
    if (take.input !== 'mic') sendKey({ at, type: 'pedal', down: take.pedalAt(at) });
    handOver(begins);
  }

  return {
    play,
    pump(now) {
      if (!run) return { at: position, ended: false };
      handOver(now);
      const at = heardAt(now);
      if (at < seconds) return { at, ended: false };
      position = seconds;
      run = null;
      return { at, ended: true };
    },
    pause(now) {
      if (!run) return;
      position = heardAt(now);
      hush();
    },
    seek(at, now) {
      if (run) play(at, now);
      else position = within(at);
    },
    stop() {
      hush();
    },
    get playing() {
      return run !== null;
    },
    get position() {
      return position;
    },
    seconds,
  };
}
