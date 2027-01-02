// tape.js: writes sound down in little room, and reads it again. The host of the engine writes what the microphone hears
// (engine-worker.js), and the page plays it back (replay.js). Pure: no Worker, no DOM, no clock.
//
// What it promises:
// - What was at frame n of the audio context comes back at frame n, whatever the block sizes, the sample rate and the holes.
// - Nobody hears it beside the original. What a piano sends through a microphone lies below 10 kHz, and that much is kept.
//   The noise that the writing adds lies 50 dB under the sound, or under the noise of the room, in every 50 ms, however quiet
//   the recording is.
// - A second of sound takes 25 kB, and less than a hundredth of a processor to write or to read.
// - What was written once stays readable. Chunks are plain data and may be stored, so a tape written in another way has to be
//   told from those of today.
//
// How the sound is written:
// - One sample of the tape stands for `step` frames: every second one at 48 and 44.1 kHz, every fourth at 96, each one at 16.
//   A low-pass comes before that. It looks as far ahead as back, so it delays nothing.
// - Samples are whole numbers, FULL_SCALE for 1. Each is guessed from the two before it, and only what the guess is off by is
//   written, in one byte. Strings swing smoothly, so most guesses are good, and what is off by little is written finely.
//   (Bytes without guesses were tried: they leave only 45 dB between the sound and the noise.)
// - BLOCK samples share one byte that comes before theirs. Its upper two bits say how they were guessed, the lower six in
//   what unit they are off. The guesses are made from the samples as they stand on the tape, so nothing adds up: every
//   sample is off by half a unit at most.
// - A chunk begins with the two samples before its first, so it can be read alone and no seam is heard.

/**
 * A second or so of sound.
 *
 * @typedef {object} TapeChunk
 * @property {number} frame  the frame of the audio context at which it begins
 * @property {number} step  frames of the context to one sample of the tape: a whole number
 * @property {number} count  samples in it
 * @property {number} peak  the largest value among them, 0 to 1
 * @property {Uint8Array} data
 */

const LEAST_RATE = 22000; // samples a second that a tape keeps at least, of a context that has as many
const REACH = 32; // the low-pass looks so many samples of the tape ahead and back
const FULL_SCALE = 2 ** 22; // so finely that a unit of 1 lies far below the noise of any microphone
const LOUDEST = 1.5 * FULL_SCALE; // the low-pass swings a little beyond full scale where a loud sound was cut off at it
const HEAD = 8; // bytes: two samples of four each
const BLOCK = 32; // samples that share a way of guessing and a unit
const UNITS = Int32Array.from({ length: 64 }, (_, i) => Math.round(2 ** (i / 4))); // the largest times MOST is above LOUDEST
// A byte holds -128 to 127 units. A unit is chosen so that no guess is off by more than this many: the samples on the tape,
// from which the guesses are made in the end, are off themselves, and that can make one and a half units more.
const MOST = 125;
const FADE = 256; // samples, about 10 ms: how long the sound takes to come up where the tape begins, and to go where it ends

// The ways to guess a sample from the last one and the one before that.
const WAYS = 4;
function guess(way, last, before) {
  if (way === 0) return 0; // silence
  if (way === 1) return last; // the same again
  if (way === 2) return 2 * last - before; // straight on
  return last - before; // as a tone of 4 kHz goes on, a sixth of the tape's rate: the highest keys, where the others fail
}

// The low-pass, on the way down to the rate of the tape and on the way back up: what it takes of the frames that lie
// `offsets` away, before and after. (Of the frame itself it takes all, and nothing of those that are whole samples away.)
// A sine that ebbs away under Blackman's window.
function lowPass(step) {
  const offsets = [];
  const shares = [];
  for (let offset = 1; offset < REACH * step; offset++) {
    if (offset % step === 0) continue;
    const angle = (Math.PI * offset) / step;
    const window = 0.42 + 0.5 * Math.cos(angle / REACH) + 0.08 * Math.cos((2 * angle) / REACH);
    offsets.push(offset);
    shares.push((Math.sin(angle) / angle) * window);
  }
  return { offsets: Int32Array.from(offsets), shares: Float64Array.from(shares) };
}

// The way that is off by the least in a block where it is off by the most, and by how much that is.
function bestWay(samples, count, last, before) {
  let best = { way: 0, worst: Infinity };
  for (let way = 0; way < WAYS; way++) {
    let worst = 0;
    for (let i = 0, a = last, b = before; i < count; i++) {
      worst = Math.max(worst, Math.abs(samples[i] - guess(way, a, b)));
      b = a;
      a = samples[i];
    }
    if (worst < best.worst) best = { way, worst };
  }
  return best;
}

/**
 * Makes a writer of sound.
 *
 * @param {object} options
 * @param {number} options.sampleRate  of the audio context
 * @param {(chunk: TapeChunk) => void} options.post  gets every chunk when it is full. The buffer of its data is nobody else's
 * @returns {{ block: (frame: number, sound: Float32Array) => void, end: () => void }}
 *   `block` takes the next sound, one channel, of any length, that begins at `frame`. Where that is not the frame after the
 *   last one, the chunk that was begun is given out and another begins. `end` gives out what is begun; the writer can be used
 *   again after it. (Of every stretch of sound without a hole the first and the last millisecond are left out: there the
 *   low-pass would look at what is not there)
 */
export function createTapeWriter({ sampleRate, post }) {
  const step = Math.max(1, Math.floor(sampleRate / LEAST_RATE));
  const full = Math.round(sampleRate / step / BLOCK) * BLOCK; // samples in a full chunk: a second
  const { offsets, shares } = lowPass(step);
  const reach = step > 1 ? REACH * step : 0; // of the low-pass, in frames

  let expected = -1; // the frame that would go on with the sound; -1 while nothing is begun
  // The frames that are still needed: from `reach` before the next sample of the tape on. That one is taken at `next`.
  const frames = new Float32Array(2 * reach + 4096);
  let next = 0;
  let filled = 0;
  // The block that is being filled.
  const samples = new Int32Array(BLOCK);
  let held = 0;
  // The chunk that is being written.
  const data = new Uint8Array(HEAD + full + full / BLOCK);
  let used = 0;
  let start = 0;
  let count = 0;
  let peak = 0;
  // The last two samples on the tape.
  let last = 0;
  let before = 0;

  function begin(frame) {
    start = frame;
    count = peak = 0;
    new Int32Array(data.buffer, 0, 2).set([last, before]);
    used = HEAD;
  }

  function give() {
    if (!count) return;
    const chunk = { frame: start, step, count, peak: Math.min(1, peak / FULL_SCALE), data: data.slice(0, used) };
    count = 0; // before it goes out: whoever gets it may call end() at once
    post(chunk);
  }

  function writeBlock() {
    const { way, worst } = bestWay(samples, held, last, before);
    let scale = 0;
    while (UNITS[scale] * MOST < worst) scale++;
    const unit = UNITS[scale];
    data[used++] = (way << 6) | scale;
    for (let i = 0; i < held; i++) {
      const guessed = guess(way, last, before);
      const off = Math.round((samples[i] - guessed) / unit);
      data[used++] = off; // one below zero as its two's complement
      before = last;
      last = guessed + off * unit;
      peak = Math.max(peak, Math.abs(last));
    }
    count += held;
    held = 0;
    if (count === full) {
      give();
      begin(start + full * step);
    }
  }

  function take(sound) {
    for (let from = 0; from < sound.length;) {
      const some = sound.subarray(from, from + frames.length - filled);
      frames.set(some, filled);
      filled += some.length;
      from += some.length;
      for (; next + reach < filled; next += step) {
        let sum = frames[next];
        for (let i = 0; i < offsets.length; i++) sum += shares[i] * (frames[next - offsets[i]] + frames[next + offsets[i]]);
        const sample = Math.round((sum / step) * FULL_SCALE);
        samples[held++] = Math.max(-LOUDEST, Math.min(LOUDEST, sample)); // what is no number is a zero in there
        if (held === BLOCK) writeBlock();
      }
      const done = next - reach;
      frames.copyWithin(0, done, filled);
      next -= done;
      filled -= done;
    }
  }

  function end() {
    if (expected < 0) return;
    expected = -1;
    if (held) writeBlock();
    give();
  }

  return {
    block(frame, sound) {
      if (frame !== expected) {
        end();
        last = before = filled = held = 0;
        next = reach;
        begin(frame + reach);
      }
      expected = frame + sound.length;
      take(sound);
    },
    end,
  };
}

const endOf = (chunk) => chunk.frame + chunk.count * chunk.step;

// The samples of a chunk, full scale being 1.
function samplesOf({ count, data }) {
  const samples = new Float32Array(count);
  let [last, before] = new Int32Array(data.slice(0, HEAD).buffer);
  let at = HEAD;
  for (let from = 0; from < count; from += BLOCK) {
    const way = data[at] >> 6;
    const unit = UNITS[data[at++] & 63];
    for (let i = from; i < Math.min(count, from + BLOCK); i++) {
      const off = (data[at++] << 24) >> 24; // with its sign, which a Uint8Array does not know
      const sample = guess(way, last, before) + off * unit;
      before = last;
      last = sample;
      samples[i] = sample / FULL_SCALE;
    }
  }
  return samples;
}

// How much is let through of a sample that lies so many samples from where the tape begins or ends.
const letThrough = (distance) => (distance < FADE ? 0.5 - 0.5 * Math.cos(Math.PI * (distance / FADE)) : 1);

/**
 * The sound from one frame of the context to another, at the context's rate. Where nothing was written down it is silent, and
 * around such a hole it goes and comes within some 10 ms, so that nothing clicks. Pieces that follow each other fit together
 * to the bit: the sound from a to b and the sound from b to c are the sound from a to c.
 *
 * @param {TapeChunk[]} chunks  of one context, in order: all there are, or at least those from the chunk before the piece to
 *   the one after it. (Where the list ends the tape ends, and the sound goes)
 * @param {number} from  a whole number, like `to`
 * @param {number} to  the frame after the last
 * @returns {Float32Array} `to - from` samples
 */
export function soundOf(chunks, from, to) {
  const step = chunks.length ? chunks[0].step : 1;
  const { offsets, shares } = lowPass(step);
  const reach = REACH * step;
  // Every sample of the tape gives of itself to the frames around it. `beside` is room for what falls beside the piece.
  const beside = 2 * reach;
  const sound = new Float32Array(beside + to - from + beside);
  let begins = 0; // the stretch without a hole that a chunk belongs to
  let ends = 0;
  chunks.forEach((chunk, i) => {
    if (i === 0 || chunk.frame !== endOf(chunks[i - 1])) {
      let j = i;
      while (j + 1 < chunks.length && chunks[j + 1].frame === endOf(chunks[j])) j++;
      begins = chunk.frame;
      ends = endOf(chunks[j]);
    }
    if (chunk.frame >= to + reach || endOf(chunk) <= from - reach) return;
    const samples = samplesOf(chunk);
    const first = Math.max(0, Math.ceil((from - reach - chunk.frame) / step));
    const behind = Math.min(chunk.count, Math.ceil((to + reach - chunk.frame) / step));
    for (let k = first; k < behind; k++) {
      const frame = chunk.frame + k * step;
      const sample = samples[k] * letThrough((frame - begins) / step) * letThrough((ends - frame) / step);
      const at = beside + frame - from;
      sound[at] += sample;
      for (let n = 0; n < offsets.length; n++) {
        const share = sample * shares[n];
        sound[at - offsets[n]] += share;
        sound[at + offsets[n]] += share;
      }
    }
  });
  return sound.slice(beside, sound.length - beside);
}
