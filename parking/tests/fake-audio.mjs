// A fake AudioContext for the sound tests. It records every node, connection,
// start and stop time and gain automation, and can tell a parameter's value at
// any time, so a test can look at the curves the code drew. Shared by the
// parking sensor tests (audio.test.mjs) and the car sound tests
// (carsound.test.mjs).

// An AudioParam that keeps its automation events and can tell its value at
// any time, so a test can look at the curve the code drew.
export class FakeParam {
  constructor(ctx, value) {
    this.ctx = ctx;
    this.base = value;
    this.events = [];
    this.log = [];
    this.inputs = []; // nodes connected into this parameter (modulation)
  }
  get value() {
    return this.valueAt(this.ctx.currentTime);
  }
  set value(v) {
    this.base = v;
    this.log.push(['value', v]);
  }
  add(e) {
    for (const k of ['v', 't']) if (!Number.isFinite(e[k])) throw new TypeError(`non-finite ${k}`);
    if (e.type === 'target' && !(e.tc >= 0)) throw new RangeError('time constant must be >= 0');
    if (e.t < 0) throw new RangeError('negative time');
    let i = this.events.length;
    while (i > 0 && this.events[i - 1].t > e.t) i--;
    this.events.splice(i, 0, e);
    this.log.push([e.type, e.v, e.t]);
  }
  setValueAtTime(v, t) {
    this.add({ type: 'set', v, t });
  }
  linearRampToValueAtTime(v, t) {
    this.add({ type: 'linear', v, t });
  }
  exponentialRampToValueAtTime(v, t) {
    // as the real one: a ramp towards zero cannot be exponential
    if (v === 0) throw new RangeError('exponential ramp to 0');
    this.add({ type: 'exp', v, t });
  }
  setTargetAtTime(v, t, tc) {
    this.add({ type: 'target', v, t, tc });
  }
  cancelScheduledValues(t) {
    this.events = this.events.filter((e) => e.t < t);
    this.log.push(['cancel', t]);
  }
  valueAt(T) {
    let v = this.base;
    let tPrev = 0;
    let target = null;
    const settle = (t) => (target.tc === 0 ? target.v : target.v + (target.from - target.v) * Math.exp(-(t - target.t) / target.tc));
    for (const e of this.events) {
      if (e.t > T) {
        if (e.type === 'linear' || e.type === 'exp') {
          const from = target ? settle(tPrev) : v;
          const k = (T - tPrev) / (e.t - tPrev);
          if (e.type === 'linear') return from + (e.v - from) * k;
          // an exponential ramp from zero or across zero holds its start
          if (from === 0 || from * e.v < 0) return from;
          return from * Math.pow(e.v / from, k);
        }
        break;
      }
      if (target) {
        v = settle(e.t);
        target = null;
      }
      if (e.type === 'target') target = { v: e.v, t: e.t, tc: e.tc, from: v };
      else v = e.v;
      tPrev = e.t;
    }
    return target ? settle(T) : v;
  }
  // the latest value this parameter is heading for
  get goal() {
    return this.events.length ? this.events[this.events.length - 1].v : this.base;
  }
}

export class FakeNode {
  constructor(ctx, kind) {
    this.ctx = ctx;
    this.kind = kind;
    this.outputs = [];
    this.wired = []; // every connection ever made, kept after a disconnect
    this.disconnected = false;
    ctx.nodes.push(this);
  }
  connect(n) {
    if (n instanceof FakeParam) n.inputs.push(this);
    this.outputs.push(n);
    this.wired.push(n);
    return n;
  }
  disconnect() {
    for (const n of this.outputs) if (n instanceof FakeParam) n.inputs = n.inputs.filter((m) => m !== this);
    this.outputs = [];
    this.disconnected = true;
  }
}

// A node that plays: oscillators and buffer sources. Each starts once and
// fires 'ended' once its stop time has passed.
export class FakeSource extends FakeNode {
  constructor(ctx, kind) {
    super(ctx, kind);
    this.source = true;
    this.startAt = null;
    this.offset = 0;
    this.stopAt = null;
    this.stops = 0;
    this.onended = null;
    this.ended = false;
  }
  start(t = 0, offset = 0) {
    if (this.startAt !== null) throw new Error('InvalidStateError: started twice');
    if (!Number.isFinite(t) || t < 0) throw new RangeError('bad start time');
    this.startAt = t;
    this.offset = offset;
  }
  stop(t = 0) {
    if (this.startAt === null) throw new Error('InvalidStateError: not started');
    if (!Number.isFinite(t) || t < 0) throw new RangeError('bad stop time');
    this.stopAt = t;
    this.stops++;
  }
}

export class FakeOscillator extends FakeSource {
  constructor(ctx) {
    super(ctx, 'osc');
    this.type = 'sine';
    this.frequency = new FakeParam(ctx, 440);
    this.detune = new FakeParam(ctx, 0);
  }
}

export class FakeBufferSource extends FakeSource {
  constructor(ctx) {
    super(ctx, 'buffer');
    this.buffer = null;
    this.loop = false;
    this.playbackRate = new FakeParam(ctx, 1);
  }
}

class FakeBuffer {
  constructor(channels, length, sampleRate) {
    if (!(channels >= 1 && length >= 1 && sampleRate > 0)) throw new RangeError('bad buffer');
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.data = Array.from({ length: channels }, () => new Float32Array(length));
  }
  getChannelData(i) {
    return this.data[i];
  }
}

// A fake AudioContext class. options: panner (has createStereoPanner),
// state (at creation), noEnded (never fires 'ended'), fail (constructor
// throws), sampleRate.
export function fakeAudio(options = {}) {
  const o = { panner: true, state: 'running', noEnded: false, fail: false, sampleRate: 48000, ...options };
  const made = [];
  class FakeAudioContext {
    constructor() {
      if (o.fail) throw new Error('NotAllowedError');
      this.currentTime = 0;
      this.sampleRate = o.sampleRate;
      this.state = o.state;
      this.nodes = [];
      this.calls = [];
      this.destination = new FakeNode(this, 'destination');
      made.push(this);
    }
    createGain() {
      const n = new FakeNode(this, 'gain');
      n.gain = new FakeParam(this, 1);
      return n;
    }
    createOscillator() {
      return new FakeOscillator(this);
    }
    createBiquadFilter() {
      const n = new FakeNode(this, 'filter');
      n.type = 'lowpass';
      n.frequency = new FakeParam(this, 350);
      n.Q = new FakeParam(this, 1);
      n.gain = new FakeParam(this, 0);
      n.detune = new FakeParam(this, 0);
      return n;
    }
    createBuffer(channels, length, sampleRate) {
      return new FakeBuffer(channels, length, sampleRate);
    }
    createBufferSource() {
      return new FakeBufferSource(this);
    }
    resume() {
      this.calls.push('resume');
      if (this.state !== 'closed') this.state = 'running';
      return Promise.resolve();
    }
    suspend() {
      this.calls.push('suspend');
      if (this.state !== 'closed') this.state = 'suspended';
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    // the audio clock moves only while running, as a real one does
    advance(dt) {
      if (this.state === 'running') this.currentTime += dt;
      if (o.noEnded) return;
      for (const n of this.nodes) {
        if (!n.source || n.ended || n.stopAt === null || n.stopAt > this.currentTime) continue;
        n.ended = true;
        if (n.onended) n.onended({ target: n });
      }
    }
    // what the tests look at
    get oscillators() {
      return this.nodes.filter((n) => n.kind === 'osc');
    }
    get tone() {
      return this.oscillators[0];
    }
    get toneGain() {
      return this.tone.outputs[0];
    }
    // beeps that sound: every oscillator but the tone, less those called off
    get beeps() {
      return this.oscillators.slice(1).filter((n) => !(n.stopAt !== null && n.stopAt <= n.startAt));
    }
    get master() {
      return this.nodes.find((n) => n.kind === 'gain' && n.outputs.includes(this.destination));
    }
    get panner() {
      return this.nodes.find((n) => n.kind === 'panner');
    }
    // nodes still wired into the graph
    get live() {
      return this.nodes.filter((n) => !n.disconnected && n.kind !== 'destination');
    }
  }
  if (o.panner) {
    FakeAudioContext.prototype.createStereoPanner = function () {
      const n = new FakeNode(this, 'panner');
      n.pan = new FakeParam(this, 0);
      return n;
    };
  }
  return { Ctx: FakeAudioContext, made, options: o };
}

// Largest jump of a parameter between samples step apart over [t0, t1].
export function maxStep(param, t0, t1, step = 0.0001) {
  let worst = 0;
  let prev = param.valueAt(t0);
  for (let t = t0 + step; t <= t1; t += step) {
    const v = param.valueAt(t);
    worst = Math.max(worst, Math.abs(v - prev));
    prev = v;
  }
  return worst;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
