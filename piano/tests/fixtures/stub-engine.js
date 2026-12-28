// A stand-in for piano/engine.js with the same API, for testing what is around the engine (mic.js and the page).
// It does not recognise notes. It keeps the engine's promises that others build on (the clock, the sequencing
// rule, the shape of the events), it writes down everything it is given, and a test can steer it.
//
// What it does with sound:
// - A burst (a sample of 0.25 or more after 50 ms without one) is a "strike". If there is a target, the strike
//   matches it: `match` goes out 30 ms of audio later with onsetTime = the time of that first loud sample, and
//   then[0] becomes the target, as the sequencing rule says. Without a target the burst is only counted.
//   (Only loud samples count, so that the ripple a browser's resampler puts before a click does not hide it.)
// - `hear` goes out 15 times a second with the level of the audio since the last one (-120 for digital silence), and names
//   the keys of the last match, as those of a piano go on sounding.
// - Every sample is checked against the position ramp the capture tests play (sample n of the file is
//   -(1 + n % 22050) / 32768). `ramp` in the report says how many samples fitted (valid), how many were missing
//   (lost) or came again (repeated) at how many places (breaks), and how many other samples came after the
//   first ramp sample (stray; nonZero of them were not exact zeros). Positions are counted in samples since the
//   engine was created:
//     lastStrayAt   where the last stray sample was (-1 for none)
//     runs          the first 200 runs of stray samples: { at, count }. A browser puts zeros in when a stream
//                   starts and when its capture falls behind, and mic.js fills short holes with zeros.
//     jumps         the first 200 breaks: { at, jump, fill }. jump: ramp positions skipped, counted forwards
//                   (a step back by k shows as 22050 - k - 1); fill: stray samples that came in their place.
//                   A hole that was filled exactly has jump === fill (modulo 22050).
//
// What it was told comes back from getProfile(): { stub: { ...report } }.
//
// Steering:
// - createEngine({ profile: { stub: { throwAtCreate: true } } }) throws.
// - setOptions({ stub: { throwInProcess: n } })   the next n calls of process() throw (Infinity: all of them)
// - setOptions({ stub: { throwInSetTarget: n } }), { stub: { throwInReset: n } }, { stub: { throwInGetProfile: n } }
// - setOptions({ stub: { emit: [event, ...] } })  process() returns these next; numbers in `time` and `onsetTime`
//                                                  are taken as seconds from now on the engine's clock, and each
//                                                  event gets `sample`: the samples received before this call
// - setOptions({ stub: { busyMs: n } })           every process() call takes n milliseconds

const LOUD = 0.25;
const QUIET_BEFORE = 0.05; // seconds without a loud sample that make the next loud sample a new strike
const DECISION_DELAY = 0.03; // seconds of audio between a strike and its match
const HEARS_PER_SECOND = 15;
const RAMP_PERIOD = 22050; // a multiple of 441: Chromium's fake microphone pads a looping file to its 441-frame buffers

/** The position (0 to 22049) a sample of the test ramp stands for, or -1 for any other sample. */
export function rampPosition(sample) {
  const position = -sample * 32768 - 1;
  return Number.isInteger(position) && position >= 0 && position < RAMP_PERIOD ? position : -1;
}

/**
 * Creates the stand-in engine. Same signature and same returned object as createEngine() of piano/engine.js.
 *
 * @param {object} [options]
 * @param {number} [options.sampleRate=44100]
 * @param {boolean} [options.octaveTolerant=false]
 * @param {object | null} [options.profile=null]  `{ stub: { throwAtCreate: true } }` makes this call throw
 * @returns {{ setTarget: Function, process: Function, setOptions: Function, reset: Function, getProfile: Function, latency: number }}
 */
export function createEngine({ sampleRate = 44100, octaveTolerant = false, profile = null } = {}) {
  if (profile && profile.stub && profile.stub.throwAtCreate) throw new Error('stub engine: told to throw at creation');

  const steer = { throwInProcess: 0, throwInSetTarget: 0, throwInReset: 0, throwInGetProfile: 0, emit: [], busyMs: 0 };
  const told = { sampleRate, octaveTolerant, profile, options: [], targets: 0, lastTarget: null, resets: 0 };
  const total = { calls: 0, frames: 0, bursts: 0, matches: 0, nonFinite: 0, peak: 0, blockSizes: {} };
  const ramp = {
    valid: 0, lost: 0, repeated: 0, breaks: 0, stray: 0, nonZero: 0, lastStrayAt: -1, first: -1, last: -1, runs: [], jumps: [],
  };
  let fill = 0; // stray samples since the last ramp sample
  let target = null; // the current target: { id, notes, held, also, then }
  let frames = 0; // the clock: frames processed since creation or reset
  let quiet = Infinity; // frames since the last loud sample
  let pending = []; // strikes waiting for their decision: { onset, due } in frames
  let hearFrames = 0;
  let hearEnergy = 0;
  let sounding = []; // the keys of the last match, as `hear` names them

  const taken = (name) => {
    if (!(steer[name] > 0)) return false;
    steer[name]--;
    return true;
  };

  function checkRamp(sample) {
    const position = rampPosition(sample);
    if (position < 0) {
      if (ramp.valid === 0) return;
      ramp.stray++;
      if (sample !== 0) ramp.nonZero++;
      ramp.lastStrayAt = total.frames;
      if (fill === 0 && ramp.runs.length < 200) ramp.runs.push({ at: total.frames, count: 0 });
      if (ramp.runs.length && ramp.runs[ramp.runs.length - 1].at + fill === total.frames) ramp.runs[ramp.runs.length - 1].count++;
      fill++;
      return;
    }
    if (ramp.last >= 0) {
      const step = (position - ramp.last + RAMP_PERIOD) % RAMP_PERIOD;
      if (step !== 1) {
        ramp.breaks++;
        if (step === 0 || step > RAMP_PERIOD / 2) ramp.repeated += step === 0 ? 1 : RAMP_PERIOD - step + 1;
        else ramp.lost += step - 1;
        if (ramp.jumps.length < 200) ramp.jumps.push({ at: total.frames, jump: (step - 1 + RAMP_PERIOD) % RAMP_PERIOD, fill });
      }
    } else ramp.first = position;
    fill = 0;
    ramp.last = position;
    ramp.valid++;
  }

  function setTarget(next) {
    if (taken('throwInSetTarget')) throw new Error('stub engine: told to throw in setTarget');
    told.targets++;
    told.lastTarget = next || null;
    target = next ? { ...next, then: Array.isArray(next.then) ? next.then.slice() : [] } : null;
  }

  function process(samples) {
    total.calls++;
    if (taken('throwInProcess')) throw new Error('stub engine: told to throw in process');
    if (steer.busyMs > 0) {
      const until = performance.now() + steer.busyMs;
      while (performance.now() < until);
    }
    total.blockSizes[samples.length] = (total.blockSizes[samples.length] || 0) + 1;
    const events = [];
    const seconds = (frame) => frame / sampleRate;
    for (const event of steer.emit.splice(0)) {
      const copy = { ...event, sample: total.frames };
      if (typeof copy.time === 'number') copy.time += seconds(frames);
      if (typeof copy.onsetTime === 'number') copy.onsetTime += seconds(frames);
      events.push(copy);
    }
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      const size = Math.abs(sample);
      if (!Number.isFinite(sample)) total.nonFinite++;
      if (size > total.peak) total.peak = size;
      checkRamp(sample);
      total.frames++;
      if (size >= LOUD && quiet >= QUIET_BEFORE * sampleRate) {
        total.bursts++;
        pending.push({ onset: frames, due: frames + Math.round(DECISION_DELAY * sampleRate) });
      }
      quiet = size < LOUD ? quiet + 1 : 0;
      while (pending.length && pending[0].due <= frames) {
        const strike = pending.shift();
        if (!target) continue;
        total.matches++;
        events.push({ type: 'match', id: target.id, time: seconds(frames), onsetTime: seconds(strike.onset), confidence: 1 });
        sounding = target.notes.map((midi) => ({ midi, strength: 1 }));
        const [next, ...rest] = target.then;
        target = next ? { ...next, then: rest } : null;
      }
      hearEnergy += sample * sample;
      hearFrames++;
      frames++;
      if (hearFrames >= Math.round(sampleRate / HEARS_PER_SECOND)) {
        const level = hearEnergy > 0 ? Math.max(-120, 10 * Math.log10(hearEnergy / hearFrames)) : -120;
        events.push({ type: 'hear', time: seconds(frames), level, notes: sounding });
        hearFrames = 0;
        hearEnergy = 0;
      }
    }
    return events;
  }

  function setOptions(options = {}) {
    told.options.push(options);
    if (options && options.stub) Object.assign(steer, options.stub);
  }

  function reset() {
    if (taken('throwInReset')) throw new Error('stub engine: told to throw in reset');
    told.resets++;
    target = null;
    frames = 0;
    quiet = Infinity;
    pending = [];
    hearFrames = 0;
    hearEnergy = 0;
  }

  function getProfile() {
    if (taken('throwInGetProfile')) throw new Error('stub engine: told to throw in getProfile');
    return {
      stub: {
        ...told,
        ...total,
        clock: frames / sampleRate,
        target: target ? target.id : null,
        queue: target ? target.then.map((next) => next.id) : [],
        ramp: { ...ramp, runs: ramp.runs.map((run) => ({ ...run })), jumps: ramp.jumps.slice() },
      },
    };
  }

  return { setTarget, process, setOptions, reset, getProfile, latency: DECISION_DELAY };
}
