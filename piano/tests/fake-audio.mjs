// A stand-in AudioContext for the tests of the synth and of the replay. It records every node,
// connection, start and stop time and every automation call, and can tell the value of a
// parameter at any time, so a test can look at the curves the synth drew without rendering any
// audio. What buffers are played, it can render.
//
// It is stricter than a browser where browsers differ or forgive. It throws on automation whose
// result depends on the browser, on anything scheduled before the present moment (a browser
// quietly moves it to now, and the curve is no longer the one that was meant) and on cancelling
// in the middle of a ramp (the value jumps back). A synth that passes here relies on none of it.

const isRamp = (event) => event !== undefined && (event.type === 'linear' || event.type === 'exponential');

/** An AudioParam that keeps its automation events and can tell its value at any time. */
export class FakeParam {
  constructor(context, defaultValue) {
    this.context = context;
    this.base = defaultValue; // the value while no event has taken effect
    this.events = []; // { type: 'set' | 'linear' | 'exponential' | 'target', value, time, timeConstant }, in time order
    this.calls = []; // every method call, in call order: [name, ...arguments]
  }
  get value() {
    return this.base;
  }
  set value(v) {
    if (!Number.isFinite(v)) throw new TypeError('AudioParam.value: not a finite number');
    if (this.events.length > 0) throw new Error('AudioParam.value set after automation: which one wins differs between browsers');
    this.base = v;
    this.calls.push(['value', v]);
  }
  schedule(event) {
    if (!Number.isFinite(event.value) || !Number.isFinite(event.time)) throw new TypeError(`${event.type}: not a finite number`);
    const now = this.context.currentTime;
    if (event.time < now) throw new RangeError(`${event.type}: ${event.time} is in the past (now ${now})`);
    let i = this.events.length;
    while (i > 0 && this.events[i - 1].time > event.time) i--;
    const before = this.events[i - 1];
    const after = this.events[i];
    // Where a ramp follows a setTarget, or nothing at all, browsers disagree on where it starts from.
    if (isRamp(event) && !before) throw new Error('a ramp with no event before it: its starting point differs between browsers');
    if ((isRamp(event) && before.type === 'target') || (event.type === 'target' && isRamp(after))) {
      throw new Error('a ramp straight after a setTargetAtTime: its starting point differs between browsers');
    }
    this.events.splice(i, 0, event);
  }
  setValueAtTime(value, time) {
    this.calls.push(['setValueAtTime', value, time]);
    this.schedule({ type: 'set', value, time });
    return this;
  }
  linearRampToValueAtTime(value, time) {
    this.calls.push(['linearRampToValueAtTime', value, time]);
    this.schedule({ type: 'linear', value, time });
    return this;
  }
  exponentialRampToValueAtTime(value, time) {
    this.calls.push(['exponentialRampToValueAtTime', value, time]);
    if (value === 0) throw new RangeError('exponentialRampToValueAtTime: the value must not be 0');
    this.schedule({ type: 'exponential', value, time });
    return this;
  }
  setTargetAtTime(value, time, timeConstant) {
    this.calls.push(['setTargetAtTime', value, time, timeConstant]);
    if (!Number.isFinite(timeConstant)) throw new TypeError('setTargetAtTime: not a finite number');
    if (timeConstant < 0) throw new RangeError('setTargetAtTime: negative time constant');
    this.schedule({ type: 'target', value, time, timeConstant });
    return this;
  }
  cancelScheduledValues(time) {
    this.calls.push(['cancelScheduledValues', time]);
    if (!Number.isFinite(time)) throw new TypeError('cancelScheduledValues: not a finite number');
    if (time < this.context.currentTime) throw new RangeError('cancelScheduledValues: in the past');
    const kept = this.events.filter((event) => event.time < time);
    if (kept.length > 0 && isRamp(this.events[kept.length])) {
      throw new Error('cancelScheduledValues in the middle of a ramp: the value jumps back');
    }
    this.events = kept;
    return this;
  }
  /** The value at `time`, following the events as Web Audio defines them. */
  valueAt(time) {
    let value = this.base; // the value at the latest event passed
    let reached = 0; // and the time of that event
    let glide = null; // the setTargetAtTime in force, with the value it started from
    const glided = (t) => {
      if (glide.timeConstant === 0) return glide.value;
      return glide.value + (glide.from - glide.value) * Math.exp(-(t - glide.time) / glide.timeConstant);
    };
    for (const event of this.events) {
      if (event.time > time) {
        if (event.type === 'linear') return value + ((event.value - value) * (time - reached)) / (event.time - reached);
        if (event.type === 'exponential') {
          // as the real one: no exponential ramp from zero or across zero, the value just holds
          if (value === 0 || value * event.value < 0) return value;
          return value * (event.value / value) ** ((time - reached) / (event.time - reached));
        }
        break;
      }
      if (glide) value = glided(event.time);
      glide = event.type === 'target' ? { ...event, from: value } : null;
      if (!glide) value = event.value;
      reached = event.time;
    }
    return glide ? glided(time) : value;
  }
}

export class FakeNode {
  constructor(context, kind) {
    this.context = context;
    this.kind = kind;
    this.outputs = []; // what this node feeds now
    this.wired = []; // everything it has ever fed, kept after a disconnect
    this.disconnected = false;
    context.nodes.push(this);
  }
  connect(destination) {
    if (!(destination instanceof FakeNode) && !(destination instanceof FakeParam)) throw new TypeError('connect: not a node or parameter');
    this.outputs.push(destination);
    this.wired.push(destination);
    return destination;
  }
  disconnect() {
    this.outputs = [];
    this.disconnected = true;
  }
}

/** An oscillator: starts once, may have its stop time moved until it has stopped, then fires `ended`. */
export class FakeOscillator extends FakeNode {
  constructor(context) {
    super(context, 'oscillator');
    this.type = 'sine';
    this.wave = null;
    this.frequency = new FakeParam(context, 440);
    this.detune = new FakeParam(context, 0);
    this.startTime = null;
    this.stopTime = null;
    this.ended = false;
    this.onended = null;
  }
  setPeriodicWave(wave) {
    if (!(wave instanceof FakePeriodicWave)) throw new TypeError('setPeriodicWave: not a PeriodicWave');
    this.wave = wave;
    this.type = 'custom';
  }
  start(when = 0) {
    if (this.startTime !== null) throw new Error('InvalidStateError: start() called twice');
    if (!Number.isFinite(when)) throw new TypeError('start: not a finite number');
    if (when < this.context.currentTime) throw new RangeError(`start: ${when} is in the past (now ${this.context.currentTime})`);
    this.startTime = when;
  }
  stop(when = 0) {
    if (this.startTime === null) throw new Error('InvalidStateError: stop() before start()');
    if (!Number.isFinite(when)) throw new TypeError('stop: not a finite number');
    if (when < 0) throw new RangeError('stop: negative time');
    // the latest call wins, unless the oscillator has stopped already
    if (!this.ended) this.stopTime = when;
  }
  /** Whether it makes any sound at all: it does not when stopped at or before its start. */
  get sounds() {
    return this.startTime !== null && !(this.stopTime !== null && this.stopTime <= this.startTime);
  }
}

/** A piece of sound in memory, one channel of it. */
class FakeBuffer {
  constructor(channels, length, sampleRate) {
    if (channels !== 1 || !(Number.isInteger(length) && length > 0) || !(sampleRate > 0)) {
      throw new Error('NotSupportedError: createBuffer');
    }
    this.length = length;
    this.sampleRate = sampleRate;
    this.samples = new Float32Array(length);
  }
  copyToChannel(samples, channel) {
    if (channel !== 0) throw new Error('IndexSizeError: copyToChannel: no such channel');
    this.samples.set(samples);
  }
}

/** What plays such a piece, once: from `start` to its end or to `stop`, then fires `ended`. */
export class FakeBufferSource extends FakeNode {
  constructor(context) {
    super(context, 'buffer');
    this.buffer = null;
    this.startTime = null;
    this.offset = 0;
    this.stopTime = Infinity;
    this.ended = false;
    this.onended = null;
  }
  start(when = 0, offset = 0) {
    if (this.startTime !== null) throw new Error('InvalidStateError: start() called twice');
    if (!Number.isFinite(when) || !Number.isFinite(offset) || offset < 0) throw new RangeError('start: not a time');
    if (when < this.context.currentTime) throw new RangeError(`start: ${when} is in the past (now ${this.context.currentTime})`);
    this.startTime = when;
    this.offset = offset;
  }
  stop(when = 0) {
    if (this.startTime === null) throw new Error('InvalidStateError: stop() before start()');
    if (!Number.isFinite(when) || when < 0) throw new RangeError('stop: not a time');
    this.stopTime = when;
  }
  get endTime() {
    if (this.startTime === null) return Infinity;
    return Math.min(this.stopTime, this.startTime + this.buffer.length / this.buffer.sampleRate - this.offset);
  }
}

class FakePeriodicWave {
  constructor(real, imag, constraints) {
    if (!(real instanceof Float32Array) || !(imag instanceof Float32Array)) {
      throw new TypeError('createPeriodicWave: Float32Arrays expected');
    }
    if (real.length !== imag.length || real.length < 2) throw new Error('IndexSizeError: createPeriodicWave: bad lengths');
    this.real = Float32Array.from(real);
    this.imag = Float32Array.from(imag);
    this.disableNormalization = Boolean(constraints && constraints.disableNormalization);
  }
  /** The wave at a phase (in turns, 0 to 1), from its coefficients as given. */
  at(turn) {
    let sum = 0;
    for (let k = 1; k < this.real.length; k++) {
      sum += this.real[k] * Math.cos(2 * Math.PI * k * turn) + this.imag[k] * Math.sin(2 * Math.PI * k * turn);
    }
    return sum;
  }
}

/**
 * A stand-in AudioContext. Its clock stands still until `advance()` moves it.
 *
 * @param {object} [options]
 * @param {boolean} [options.firesEnded=true]  whether oscillators report their end (a browser may not, on a page in the background)
 */
export class FakeAudioContext {
  constructor({ firesEnded = true } = {}) {
    this.currentTime = 0;
    this.sampleRate = 48000;
    this.state = 'running';
    this.nodes = [];
    this.firesEnded = firesEnded;
    this.destination = new FakeNode(this, 'destination');
  }
  createGain() {
    const node = new FakeNode(this, 'gain');
    node.gain = new FakeParam(this, 1);
    return node;
  }
  createOscillator() {
    return new FakeOscillator(this);
  }
  createPeriodicWave(real, imag, constraints) {
    return new FakePeriodicWave(real, imag, constraints);
  }
  createBuffer(channels, length, sampleRate) {
    return new FakeBuffer(channels, length, sampleRate);
  }
  createBufferSource() {
    return new FakeBufferSource(this);
  }
  createWaveShaper() {
    const node = new FakeNode(this, 'shaper');
    node.curve = null;
    node.oversample = 'none';
    return node;
  }
  /** Moves the clock on and reports the end of every oscillator whose stop time has come, and of every buffer played. */
  advance(seconds) {
    this.currentTime += seconds;
    for (const node of this.nodes) {
      const end = node.kind === 'oscillator' ? node.stopTime ?? Infinity : node.kind === 'buffer' ? node.endTime : Infinity;
      if (node.ended || end > this.currentTime) continue;
      node.ended = true;
      if (this.firesEnded && node.onended) node.onended({ target: node });
    }
  }
  /**
   * What reaches the loudspeaker of the buffers that are played, each straight into a gain node: from one time to another, at
   * the rate of the context. (Time is counted in whole frames, and a buffer that does not begin at one is refused.)
   */
  render(from, to) {
    const rate = this.sampleRate;
    const first = Math.round(from * rate);
    const out = new Float32Array(Math.round(to * rate) - first);
    for (const node of this.nodes) {
      if (node.kind !== 'buffer' || node.startTime === null) continue;
      const [through] = node.wired;
      if (!through.wired.includes(this.destination)) continue;
      const [start, skipped] = [node.startTime * rate, node.offset * rate];
      if (Math.abs(start - Math.round(start)) > 1e-3 || Math.abs(skipped - Math.round(skipped)) > 1e-3) {
        throw new Error(`a buffer that begins between two frames: ${start}, ${skipped}`);
      }
      for (let i = Math.round(skipped); i < node.buffer.length; i++) {
        const frame = Math.round(start) + i - Math.round(skipped);
        if (frame / rate >= node.stopTime) break;
        const at = frame - first;
        if (at >= 0 && at < out.length) out[at] += node.buffer.samples[i] * through.gain.valueAt(frame / rate);
      }
    }
    return out;
  }
  get oscillators() {
    return this.nodes.filter((node) => node.kind === 'oscillator');
  }
  /** The nodes still wired into the graph (the destination aside). */
  get live() {
    return this.nodes.filter((node) => !node.disconnected && node.kind !== 'destination');
  }
}

/** What a WaveShaperNode gives for an input sample: its curve, read with linear interpolation. */
export function shape(curve, x) {
  const position = ((Math.min(1, Math.max(-1, x)) + 1) / 2) * (curve.length - 1);
  const i = Math.min(Math.floor(position), curve.length - 2);
  return curve[i] + (curve[i + 1] - curve[i]) * (position - i);
}
