// capture-worklet.js: the audio-thread end of the microphone capture. mic.js is its only client.
//
// One self-contained file without imports: a worklet cannot use import(), and the page may run under a strict
// content security policy, so this is a plain file next to mic.js, never a blob or a string.
//
// It collects the render quanta of ONE input channel into blocks of 1024 frames and posts each block as
//   { type: 'audio', frame, samples, sent }
// where `samples` is a transferred Float32Array and `frame` is the context frame of samples[0] (its time on the
// AudioContext's clock is frame / sampleRate). Blocks are consecutive. When the context's clock jumps, the
// half-filled block is dropped, and the receiver sees the jump in the frame numbers. `sent` is Date.now() at that
// moment (there is no `performance` here): it tells the engine's host how long a block has been waiting.
//
// Messages to the processor, over the node's port:
//   { type: 'port', port }     a MessagePort that leads straight to the engine's Worker. The processor says
//                              { type: 'hello' } through it, so that the far end can confirm that the route works.
//   { type: 'start', direct }  start posting blocks: through that port (direct), or to the node's own port, from
//                              where the page passes them on. Nothing is posted before this message.
//   { type: 'stop' }           post nothing more, let go of the port, and let the browser retire the processor.
// While blocks go straight to the Worker, the node's own port gets { type: 'alive', frame } four times a second:
// that is how the page tells a microphone that stopped from an engine that stopped.

const SLOW = 0.054; // seconds: the time constant of the energy that tells a dead input channel from a live one

class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.size = o.blockFrames || 1024;
    this.buf = new Float32Array(this.size);
    this.fill = 0; // frames written into buf so far
    this.start = 0; // context frame of buf[0]
    this.next = -1; // context frame expected at the next process() call
    this.energy = []; // slow energy of each input channel, to tell a dead channel from a live one
    this.pick = 0; // the input channel in use
    this.direct = null; // the port to the Worker, once the page has handed one over
    this.sink = null; // where blocks go: nowhere yet (null), the node's port (the page relays), or `direct`
    this.aliveAt = -Infinity; // frame of the last 'alive' sent to the page
    this.done = false;
    this.port.onmessage = (e) => this.command(e.data || {});
  }

  command(m) {
    if (m.type === 'port' && m.port) {
      this.direct = m.port;
      this.direct.postMessage({ type: 'hello' });
    } else if (m.type === 'start') {
      this.sink = m.direct && this.direct ? this.direct : this.port;
    } else if (m.type === 'stop') {
      this.sink = null;
      this.done = true;
      if (this.direct) this.direct.close();
    }
  }

  process(inputs, outputs) {
    // While capturing this must return true whatever happens: a browser retires a processor that returns false
    // while its input is inactive, and a microphone that is taken away for a moment is exactly that.
    if (!this.sink) return !this.done;
    const chans = inputs[0] || [];
    // The quantum is 128 frames today, but read it. The output always has its one channel; the input has none
    // while the microphone delivers nothing (muted, ended, or being replaced).
    const n = outputs[0] && outputs[0][0] ? outputs[0][0].length : chans.length ? chans[0].length : 128;
    // The context's clock jumped (Chromium skips a few quanta when it starts): a half-filled block would carry
    // a wrong stamp, so it is dropped and a new one starts here.
    if (currentFrame !== this.next) this.fill = 0;
    this.next = currentFrame + n;
    let from = 0;
    while (from < n) {
      if (this.fill === 0) this.start = currentFrame + from;
      const count = Math.min(n - from, this.size - this.fill);
      this.copy(chans, from, count);
      this.fill += count;
      from += count;
      if (this.fill === this.size) this.flush();
    }
    return true;
  }

  copy(chans, from, count) {
    const out = this.buf;
    const at = this.fill;
    const nch = chans.length;
    if (nch === 0) {
      out.fill(0, at, at + count); // no input at all: exact zeros, which the receiver reads as "no microphone signal"
      return;
    }
    if (nch === 1) this.pick = 0;
    else {
      // One channel, never a sum: adding two spaced microphones filters the sound like a comb, and a dead second
      // channel would halve the level. Stay on the channel in use unless it is dead (40 dB below the loudest):
      // that covers a stereo track with sound on one side only and an interface with the microphone on input 2.
      let best = 0;
      let bestEnergy = -1;
      // The slow energy falls 40 dB in half a second, whatever the sample rate and however many frames come at a
      // time: a channel that dies is left before a second of zeros has gone out.
      const ease = 1 - Math.exp(-count / (SLOW * sampleRate));
      for (let c = 0; c < nch; c++) {
        const x = chans[c];
        let e = 0;
        for (let i = 0; i < count; i++) e += x[from + i] * x[from + i];
        const slow = (this.energy[c] = (this.energy[c] || 0) + (e / count - (this.energy[c] || 0)) * ease);
        if (slow > bestEnergy) {
          bestEnergy = slow;
          best = c;
        }
      }
      if (this.pick >= nch || this.energy[this.pick] < bestEnergy * 1e-4) this.pick = best;
    }
    const x = chans[this.pick];
    for (let i = 0; i < count; i++) out[at + i] = x[from + i];
  }

  flush() {
    const samples = this.buf;
    this.sink.postMessage({ type: 'audio', frame: this.start, samples, sent: Date.now() }, [samples.buffer]);
    this.buf = new Float32Array(this.size); // the old one went away with the message
    this.fill = 0;
    if (this.sink !== this.port && this.start - this.aliveAt >= sampleRate / 4) {
      this.aliveAt = this.start;
      this.port.postMessage({ type: 'alive', frame: this.start });
    }
  }
}

try {
  registerProcessor('capture', CaptureProcessor);
} catch (error) {
  // The file arrived twice, under two addresses (see addWorklet() in mic.js): the first one is in place and will do.
  if (error.name !== 'NotSupportedError') throw error;
}
