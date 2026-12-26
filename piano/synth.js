// A small piano for the page's own playback, built from Web Audio nodes: nothing to download.
//
// A note is sixteen partials in three bands: the fundamental, partials 2 to 5, and partials 6 to
// 16 (which the top two and a half octaves do without). Each band is one oscillator playing a
// wave table, with its own level envelope. The upper bands are tuned a little sharp, as the
// stiffness of real strings makes them, and die away sooner, so a note starts bright and mellows
// as it rings. Every band falls quickly at first and slowly after (the two stages of a piano's
// decay), for longer in the bass than in the treble. Letting go of a key drops a damper on the
// note unless the sustain pedal holds it.
//
// Everything is scheduled on the audio clock, so notes can be queued ahead of time. Levels only
// ever move along ramps and exponential glides, never in steps, and an oscillator stops only
// once its note has faded to nothing, so nothing clicks.

import { midiToFreq } from './theory.js';

const MAX_VOICES = 32;
const LOWEST_KEY = 0;
const HIGHEST_KEY = 127;
const DEFAULT_VELOCITY = 0.7;

// A note asked for "now" starts this far ahead. The clock the page reads lags the one that
// renders, and a note that starts in the past loses its attack.
const LEAD = 0.01; // s
const ATTACK = 0.004; // s, from silence to the peak
const MIN_SOUND = 0.04; // s, the damper waits at least this long after the strike: a tap is still heard
const LEVEL_CURVE = 1.5; // peak level follows velocity to this power
const WAVE_SAMPLES = 4096; // points at which a wave table's shape is measured

// The three bands. Each has the partials it holds (`first` and up) with their relative strengths,
// the partial whose stretch tunes the whole band, its decay time as a share of the fundamental's,
// the share of its peak that the quick first stage of its decay falls towards (what is left is
// the aftersound), how much velocity brightens it (its level follows velocity to this power, on
// top of the level curve), and its peak level by key before velocity. The bass is all overtones
// over a weak fundamental, which small speakers lose anyway; the treble is nearly pure.
const BANDS = [
  {
    first: 1,
    weights: [1],
    tunedAt: 1,
    decayShare: 1,
    aftersound: 0.5,
    brightening: 0,
    share: (midi) => clamp(0.4 + ((midi - 27) * 0.6) / 27, 0.4, 1),
    highestKey: HIGHEST_KEY,
  },
  {
    first: 2,
    weights: [1, 0.55, 0.38, 0.25],
    tunedAt: 2,
    decayShare: 0.55,
    aftersound: 0.4,
    brightening: 0.4,
    share: (midi) => 1.6 * Math.min(1, 2 ** ((42 - midi) / 18)),
    highestKey: HIGHEST_KEY,
  },
  {
    first: 6,
    weights: [1, 0.78, 0.63, 0.52, 0.44, 0.38, 0.33, 0.29, 0.26, 0.23, 0.21],
    tunedAt: 7,
    decayShare: 0.25,
    aftersound: 0.3,
    brightening: 1,
    share: (midi) => 1.7 * Math.min(1, 2 ** ((30 - midi) / 9)),
    highestKey: 78, // above this its partials are too high and too faint to be worth an oscillator
  },
].map(withWaveTable);

const QUICK_STAGE = 8; // the quick first stage of the decay is this many times faster than the slow second one
const RING_SPAN = 8; // a note left to ring is ended after this many time constants of its slow stage (-70 dB)
const FADE_SPAN = 8; // time constants from the start of a fade to stopping the oscillators (-70 dB)
const CUT_TIME = 0.005; // s, time constant of the fade of a voice that is replaced, stolen or silenced
const SWEEP_GRACE = 1; // s after its end before a voice the browser never reported as ended is let go

// Master level at full volume. One note at full velocity peaks at no more than 1 before it, so
// six of them stay below full scale even if all their peaks coincide (6 x 0.16 = 0.96).
const HEADROOM = 0.16;
const VOLUME_GLIDE = 0.015; // s, time constant of volume changes
// With the pedal down far more than six notes can ring. Rather than let the output clip, a
// shaper after the master gain rounds off what rises above the knee: below the knee it passes
// the signal unchanged, above it the output bends towards the ceiling and never reaches it.
const LIMIT_KNEE = 0.8;
const LIMIT_CEILING = 0.98;
const LIMIT_RANGE = 4; // the shaper's curve covers inputs up to this; beyond it the output stays at the curve's end
const LIMIT_POINTS = 4097; // odd, so that silence in is exactly silence out

const CLICK_HZ = 1100;
const CLICK_ACCENT_HZ = 1650;
const CLICK_LEVEL = 1.3; // against 1 for the loudest note
const CLICK_ACCENT_LEVEL = 2;
const CLICK_ATTACK = 0.001; // s
const CLICK_DECAY = 0.014; // s, time constant: a dry knock
const CLICK_DROP = 1.4; // the knock starts this much above its pitch and falls onto it
const CLICK_DROP_TIME = 0.012; // s
const CLICK_LENGTH = 0.13; // s, after which it is long inaudible and its oscillator stops

function clamp(x, low, high) {
  return Math.min(high, Math.max(low, x));
}
const isKey = (midi) => Number.isInteger(midi) && midi >= LOWEST_KEY && midi <= HIGHEST_KEY;
// A time on the audio clock as the caller gave it, or 0 (always in the past) when it gave none.
const timeOr0 = (when) => (Number.isFinite(when) ? when : 0);

// Completes a band with its wave table: the Fourier coefficients of its partials, scaled so that
// the wave peaks at 1. The partials are spread in phase (Schroeder's rule) rather than all
// rising together, which keeps the peak low for the same loudness. The wave is then turned to
// begin at a zero crossing: an oscillator begins at the start of its table, and a note that
// starts late, its attack already over, must still not start with a jump.
function withWaveTable(band) {
  const count = band.weights.length;
  const spread = band.weights.map((_, j) => (-Math.PI * j * (j + 1)) / count);
  const waveAt = (angle) => band.weights.reduce((sum, weight, j) => sum + weight * Math.sin((band.first + j) * angle + spread[j]), 0);
  const step = (2 * Math.PI) / WAVE_SAMPLES;
  let peak = 0;
  for (let i = 0; i < WAVE_SAMPLES; i++) peak = Math.max(peak, Math.abs(waveAt(i * step)));
  // A wave with no steady part rises through zero somewhere in each cycle: close in on the place.
  let low = 0;
  while (!(waveAt(low) <= 0 && waveAt(low + step) > 0)) low += step;
  let high = low + step;
  for (let i = 0; i < 50; i++) {
    const middle = (low + high) / 2;
    if (waveAt(middle) > 0) high = middle;
    else low = middle;
  }
  const real = new Float32Array(band.first + count);
  const imag = new Float32Array(band.first + count);
  for (let j = 0; j < count; j++) {
    const phase = spread[j] + (band.first + j) * low;
    real[band.first + j] = (band.weights[j] * Math.sin(phase)) / peak;
    imag[band.first + j] = (band.weights[j] * Math.cos(phase)) / peak;
  }
  return { ...band, real, imag };
}

// How stiff the strings of a key are: the coefficient B in f(k) = k f0 sqrt(1 + B k^2). It is
// smallest in the tenor, grows steeply up the treble (doubling about every nine keys) and
// gently down the wound bass strings.
const stiffness = (midi) => 3.3e-4 * 2 ** ((midi - 60) / 9) + 9e-5 * 2 ** ((40 - midi) / 10);
// How sharp partial k is of k times the fundamental, the fundamental itself staying in tune.
const stretch = (k, b) => Math.sqrt((1 + b * k * k) / (1 + b));

// Time constant of the slow stage of the fundamental: about 3 s at the bottom, 1 s at middle C, 0.3 s at the top.
const slowDecay = (midi) => clamp(2.6 * 2 ** ((36 - midi) / 18), 0.25, 3.2);
// Time constant of the damper: bass strings take longer to stop.
const damperTime = (midi) => clamp(0.07 - ((midi - 36) * 0.04) / 48, 0.03, 0.07);
// Higher notes carry more of their power where the ear is keenest, so they are turned down to
// sit level with the bass.
const registerLevel = (midi) => clamp(1 - ((midi - 36) * 0.5) / 72, 0.5, 1);

// How one key sounds struck at one velocity: the peak of the whole voice, the time constant of
// its slow decay, how long after its peak it has died away, and for each band its place among
// the bands, its frequency and the course of its level.
function recipe(midi, velocity) {
  const fundamental = midiToFreq(midi);
  const b = stiffness(midi);
  const slow = slowDecay(midi);
  const level = velocity ** LEVEL_CURVE * registerLevel(midi);
  const used = BANDS.map((band, index) => ({ band, index, share: band.share(midi) * velocity ** band.brightening }))
    .filter(({ band }) => midi <= band.highestKey);
  // The bands' peaks add up to the level: however they fall together, the voice peaks no higher.
  const total = used.reduce((sum, { share }) => sum + share, 0);
  const bands = used.map(({ band, index, share }) => {
    const peak = (level * share) / total;
    const quick = (slow * band.decayShare) / QUICK_STAGE;
    return {
      index,
      frequency: fundamental * stretch(band.tunedAt, b),
      peak,
      settle: peak * band.aftersound, // the level the quick stage falls towards
      quick,
      // The quick stage hands over to the slow one at the moment it has slowed to the slow
      // one's pace: the fall then has no corner in it.
      handover: quick * Math.log(((QUICK_STAGE - 1) * (1 - band.aftersound)) / band.aftersound),
      slow: slow * band.decayShare,
    };
  });
  return { level, slow, ring: Math.max(...bands.map((band) => band.handover + RING_SPAN * band.slow)), bands };
}

// The shaper's curve: the identity up to the knee, then bending towards the ceiling.
function limiterCurve() {
  const curve = new Float32Array(LIMIT_POINTS);
  const room = LIMIT_CEILING - LIMIT_KNEE;
  for (let i = 0; i < LIMIT_POINTS; i++) {
    const x = ((2 * i) / (LIMIT_POINTS - 1) - 1) * LIMIT_RANGE;
    const size = Math.abs(x);
    curve[i] = Math.sign(x) * (size <= LIMIT_KNEE ? size : LIMIT_KNEE + room * Math.tanh((size - LIMIT_KNEE) / room));
  }
  return curve;
}

/**
 * Creates the piano on an audio context.
 *
 * @param {BaseAudioContext} audioContext  the context to build on (a live one or an offline one)
 * @param {object} [options]
 * @param {AudioNode} [options.destination]  where the sound goes; the context's destination by default
 * @returns {{
 *   noteOn: (midi: number, velocity?: number, when?: number) => void,
 *   noteOff: (midi: number, when?: number) => void,
 *   pedal: (down: boolean, when?: number) => void,
 *   click: (when?: number, accent?: boolean) => void,
 *   allOff: () => void,
 *   setVolume: (volume: number) => void }}
 *
 * Every `when` is a time on the context's clock (`audioContext.currentTime`), in seconds. One
 * that is left out, not a finite number or already past means now. Calls need not come in order
 * of `when`: a release can be scheduled right after its strike, and the pedal's moves before or
 * after the notes they hold. What has already sounded cannot be changed. Schedule a second or
 * so ahead, not a whole song: a note holds its nodes (seven, five in the treble) from the call
 * until it has died away, and the browser works on them all that time. The context has to be
 * running for anything to be heard; resuming one the browser holds back until the user has
 * touched the page is the page's business.
 *
 * - `noteOn(midi, velocity, when)` strikes a key (MIDI number, 0 to 127; A4 = 69 = 440 Hz).
 *   `velocity` runs from 0 to 1 and sets how loud and how bright the note is (0.7 when left out;
 *   above 1 counts as 1). A velocity that is not above 0 is a release, as in MIDI. A note asked
 *   for now starts 10 ms later, so that its attack is not lost. Striking a key that is still
 *   sounding replaces the sounding note, and a key struck twice for the same moment sounds once.
 *   A struck note rings until it is released or has died away (some 25 s in the bass, 2 s at the
 *   top). Anything that is not a key is ignored.
 * - `noteOff(midi, when)` lets go of the key: of its latest strike at or before `when`, among
 *   those asked for so far, that has not been let go. The damper stops the note within half a
 *   second, or waits for the pedal to come up if the pedal is down at `when`. A strike sounds
 *   for at least 40 ms first. With no such strike it does nothing.
 * - `pedal(down, when)` moves the sustain pedal. While it is down, notes that are let go ring
 *   on; when it comes up, the damper falls on all of those. It does not bring back a note the
 *   damper has already reached.
 * - `click(when, accent)` plays a short dry knock for a count-in, higher and louder with `accent`.
 * - `allOff()` silences everything at once (a fade of some 40 ms) and takes away all that is
 *   scheduled and has not yet sounded, notes and clicks alike. The pedal is up afterwards.
 * - `setVolume(volume)` sets the output level, 0 to 1 (1 at first), gliding there. The level
 *   follows the square of `volume`, close to how loudness is heard. Values outside the range are
 *   clamped; anything that is not a finite number is ignored.
 *
 * Up to 32 notes sound at once; a note beyond that takes the place of the quietest of them. Six
 * notes at full velocity stay below full scale at full volume, and beyond that a limiter keeps
 * the output from ever clipping.
 */
export function createSynth(audioContext, { destination = audioContext.destination } = {}) {
  const ctx = audioContext;
  let volume = 1;
  // The shaper reads its input as -1 to 1 across the whole of its curve, so the master gain also
  // scales the signal down by the curve's range, and the curve gives that back.
  const masterLevel = () => (HEADROOM * volume * volume) / LIMIT_RANGE;

  const master = ctx.createGain();
  master.gain.value = masterLevel();
  const limiter = ctx.createWaveShaper();
  limiter.curve = limiterCurve();
  master.connect(limiter);
  limiter.connect(destination);
  const waves = BANDS.map((band) => ctx.createPeriodicWave(band.real, band.imag, { disableNormalization: true }));

  const voices = []; // every note scheduled or sounding
  const clicks = []; // every click scheduled or sounding
  const pedalMoves = []; // { time, down } in time order: where the pedal is now and what it does from now on

  // ------------------------------------------------------------- voices

  function drop(voice) {
    const i = voices.indexOf(voice);
    if (i < 0) return;
    voices.splice(i, 1);
    voice.oscillators[0].onended = null;
    for (const node of [...voice.oscillators, ...voice.envelopes, voice.out]) node.disconnect();
  }

  // Takes away a voice that has not begun to sound.
  function discard(voice, now) {
    for (const oscillator of voice.oscillators) oscillator.stop(now);
    drop(voice);
  }

  // Lets go of voices whose end the browser never reported.
  function sweep(now) {
    for (const voice of voices.slice()) if (voice.end + SWEEP_GRACE < now) drop(voice);
  }

  // Draws afresh the fades of a voice that are still to come (the damper and the cut), and sets
  // when its oscillators stop. A fade that has begun is left alone: it cannot be taken back.
  function refade(voice, now) {
    const gain = voice.out.gain;
    gain.cancelScheduledValues(now);
    // A damper that falls after the cut has nothing left to stop and would only slow the cut
    // down, and neither fade has anything to do once the note is over.
    const damped = voice.damp < Math.min(voice.cut, voice.ringsOut);
    const over = damped ? Math.min(voice.ringsOut, voice.damp + FADE_SPAN * voice.damperTime) : voice.ringsOut;
    const cutShort = voice.cut < over;
    if (damped && voice.damp >= now) gain.setTargetAtTime(0, voice.damp, voice.damperTime);
    if (cutShort && voice.cut >= now) gain.setTargetAtTime(0, voice.cut, CUT_TIME);
    voice.end = cutShort ? Math.min(over, voice.cut + FADE_SPAN * CUT_TIME) : over;
    for (const oscillator of voice.oscillators) oscillator.stop(voice.end);
  }

  function cut(voice, time, now) {
    if (time >= voice.cut) return;
    voice.cut = time;
    refade(voice, now);
  }

  // The first moment from `from` on at which the pedal is up, as far as is known.
  function pedalUpFrom(from) {
    let i = 0;
    let down = false;
    for (; i < pedalMoves.length && pedalMoves[i].time <= from; i++) down = pedalMoves[i].down;
    if (!down) return from;
    for (; i < pedalMoves.length; i++) if (!pedalMoves[i].down) return pedalMoves[i].time;
    return Infinity;
  }

  // Works out when the damper falls on a voice whose key has been let go, after the key's
  // release or the pedal's moves have changed. A damper that is already down stays down.
  function redamp(voice, now) {
    if (voice.keyUp === Infinity || voice.damp < now) return;
    const damp = pedalUpFrom(Math.max(voice.keyUp, now));
    if (damp === voice.damp) return;
    voice.damp = damp;
    refade(voice, now);
  }

  // Roughly how loud a voice still is at `time`: for choosing which one to give up.
  function loudness(voice, time) {
    const rung = Math.exp(-(time - voice.start) / voice.slow);
    const damped = time > voice.damp ? Math.exp(-(time - voice.damp) / voice.damperTime) : 1;
    return voice.level * rung * damped;
  }

  function build(midi, velocity, asked, start) {
    const { level, slow, ring, bands } = recipe(midi, velocity);
    const out = ctx.createGain(); // the damper and the cut act here, on all bands at once
    out.connect(master);
    const oscillators = [];
    const envelopes = [];
    for (const band of bands) {
      const oscillator = ctx.createOscillator();
      oscillator.setPeriodicWave(waves[band.index]);
      oscillator.frequency.value = band.frequency;
      const envelope = ctx.createGain();
      const gain = envelope.gain;
      gain.value = 0;
      gain.setValueAtTime(0, start);
      gain.linearRampToValueAtTime(band.peak, start + ATTACK);
      gain.setTargetAtTime(band.settle, start + ATTACK, band.quick);
      gain.setTargetAtTime(0, start + ATTACK + band.handover, band.slow);
      oscillator.connect(envelope);
      envelope.connect(out);
      oscillator.start(start);
      oscillators.push(oscillator);
      envelopes.push(envelope);
    }
    const ringsOut = start + ATTACK + ring;
    const voice = {
      midi,
      asked, // when the caller meant the strike to be: what a release is matched against
      start, // when it sounds
      keyUp: Infinity,
      damp: Infinity, // when the damper falls
      cut: Infinity, // when it is cut short
      ringsOut, // when it has died away by itself
      end: ringsOut, // when its oscillators stop
      level,
      slow,
      damperTime: damperTime(midi),
      out,
      oscillators,
      envelopes,
    };
    for (const oscillator of oscillators) oscillator.stop(voice.end);
    oscillators[0].onended = () => drop(voice);
    return voice;
  }

  function noteOn(midi, velocity = DEFAULT_VELOCITY, when) {
    if (!isKey(midi)) return;
    if (!(velocity > 0)) {
      noteOff(midi, when);
      return;
    }
    const now = ctx.currentTime;
    const asked = Math.max(timeOr0(when), now);
    const start = Math.max(asked, now + LEAD);
    sweep(now);

    // One set of strings per key: a new strike takes over from the one before, and gives way
    // to one already scheduled after it.
    let nextStrike = Infinity;
    for (const voice of voices.slice()) {
      if (voice.midi !== midi) continue;
      if (voice.start === start) discard(voice, now);
      else if (voice.start < start) cut(voice, start, now);
      else nextStrike = Math.min(nextStrike, voice.start);
    }
    const sounding = voices.filter((voice) => voice.start <= start && start < voice.end && start < voice.cut);
    if (sounding.length >= MAX_VOICES) {
      const quietest = sounding.reduce((a, b) => (loudness(b, start) < loudness(a, start) ? b : a));
      // one that would only just be starting is not started at all
      if (quietest.start === start) discard(quietest, now);
      else cut(quietest, start, now);
    }
    const voice = build(midi, Math.min(velocity, 1), asked, start);
    voices.push(voice);
    cut(voice, nextStrike, now);
  }

  function noteOff(midi, when) {
    const now = ctx.currentTime;
    const time = Math.max(timeOr0(when), now);
    let voice = null;
    for (const candidate of voices) {
      if (candidate.midi !== midi || candidate.keyUp < Infinity || candidate.asked > time) continue;
      if (!voice || candidate.asked >= voice.asked) voice = candidate;
    }
    if (!voice) return;
    voice.keyUp = Math.max(time, voice.start + MIN_SOUND);
    redamp(voice, now);
  }

  function pedal(down, when) {
    const now = ctx.currentTime;
    const time = Math.max(timeOr0(when), now);
    // Of the past, only where the pedal is now still matters.
    while (pedalMoves.length > 1 && pedalMoves[1].time <= now) pedalMoves.shift();
    let i = pedalMoves.length;
    while (i > 0 && pedalMoves[i - 1].time > time) i--;
    pedalMoves.splice(i, 0, { time, down: Boolean(down) });
    for (const voice of voices) redamp(voice, now);
  }

  // ------------------------------------------------------------- the click

  function dropClick(scheduled) {
    const i = clicks.indexOf(scheduled);
    if (i < 0) return;
    clicks.splice(i, 1);
    scheduled.oscillator.onended = null;
    scheduled.oscillator.disconnect();
    scheduled.envelope.disconnect();
  }

  function click(when, accent = false) {
    const now = ctx.currentTime;
    const start = Math.max(timeOr0(when), now + LEAD);
    for (const old of clicks.slice()) if (old.start + CLICK_LENGTH + SWEEP_GRACE < now) dropClick(old);
    const pitch = accent ? CLICK_ACCENT_HZ : CLICK_HZ;
    const oscillator = ctx.createOscillator();
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(pitch * CLICK_DROP, start);
    oscillator.frequency.exponentialRampToValueAtTime(pitch, start + CLICK_DROP_TIME);
    const envelope = ctx.createGain();
    const gain = envelope.gain;
    gain.value = 0;
    gain.setValueAtTime(0, start);
    gain.linearRampToValueAtTime(accent ? CLICK_ACCENT_LEVEL : CLICK_LEVEL, start + CLICK_ATTACK);
    gain.setTargetAtTime(0, start + CLICK_ATTACK, CLICK_DECAY);
    oscillator.connect(envelope);
    envelope.connect(master);
    oscillator.start(start);
    oscillator.stop(start + CLICK_LENGTH);
    const scheduled = { start, oscillator, envelope };
    clicks.push(scheduled);
    oscillator.onended = () => dropClick(scheduled);
  }

  // ------------------------------------------------------------- everything at once

  function allOff() {
    const now = ctx.currentTime;
    for (const voice of voices.slice()) {
      if (voice.start > now) discard(voice, now);
      else cut(voice, now, now);
    }
    for (const scheduled of clicks.slice()) {
      if (scheduled.start <= now) continue;
      scheduled.oscillator.stop(now);
      dropClick(scheduled);
    }
    pedalMoves.length = 0;
  }

  function setVolume(value) {
    if (!Number.isFinite(value)) return;
    volume = clamp(value, 0, 1);
    master.gain.setTargetAtTime(masterLevel(), ctx.currentTime, VOLUME_GLIDE);
  }

  return { noteOn, noteOff, pedal, click, allOff, setVolume };
}
