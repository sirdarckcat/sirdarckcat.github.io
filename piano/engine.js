/**
 * Hears, strike by strike, whether the piano key or chord that the app waits for has just been struck: a committee of two.
 *
 *   microphone -> low-pass, about 11 kHz (createFront)
 *     -> templates (createTemplates): what is new at a strike, explained as a mix of the spectra of piano keys;
 *        how badly is the key asked for needed in that mix?
 *     -> partials (createPartials): how much new energy lies on the partials of the key, how much of it do other keys
 *        explain, how well do the peaks sit, and when did they come up?
 *     -> the committee (createEngine): one record of the strikes that either of them heard. For every strike and every
 *        key asked for, what both say about it is weighed by a very small network into the log-odds that this key was
 *        struck. These add up to those of a key, of a chord, of a chord built key by key, and of a player who has moved
 *        on; and every kind of decision has one threshold.
 *     -> the finder (createFinder), when the strikes have long matched nothing: where in the piece do they fit, in order and
 *        in rhythm? It finds a player who has gone on without the page, and the committee has the last word on that, too.
 *
 * The members look at the sound in different ways and err on different strikes: that is why there are two. Neither decides
 * anything. The committee owns the target, the queue, the record of what was matched and every event that leaves, and it tells
 * the members what it decided, so that both learn the same: how the piano is tuned, what its keys sound like, what still rings.
 *
 * No imports, no clock, no state outside createEngine: the module runs unchanged in a Web Worker and in Node.
 *
 * NUMBERS FITTED ON RECORDINGS. The weights in NET, WEIGHING, ANY_KEY, TARGET and KEY_ODDS, the levels of partials in TYPICAL and
 * the weights of the partials member (LEVELS, WEIGHTS) were fitted on the material below, and the thresholds were chosen on it. None
 * of its sound is in this file. The last two allow non-commercial use only: who wants to use this module otherwise must ask what
 * that means for numbers fitted on them, or fit these again without them.
 *   - University of Iowa Musical Instrument Samples, piano (Lawrence Fritts): free to use, credit asked
 *   - "Upright Piano KW" (Gonzalo and Roberto, FreePats project): CC0 1.0
 *   - FluidR3 GM, acoustic grand piano (Frank Wen; as rendered for midi-js-soundfonts by Benjamin Gleitzman): CC BY 3.0
 *   - three readings (Stewart Wills, Karen Savage, Moira Fogarty) and a song from LibriVox: public domain
 *   - MAESTRO v3, five excerpts (Curtis Hawthorne et al., Google Magenta): CC BY-NC-SA 4.0
 *   - PianoVAM v1, three excerpts (Yonghyun Kim et al., ISMIR 2025): CC BY-NC 4.0
 * The pianos were also heard with two strings of a key out of tune with each other, through a gain control or a noise
 * suppression, with holes in the sound and under a voice; the excerpts also as through a phone across a room; and some pianos,
 * noises and chairs were computed from nothing.
 */

// ================================================================================================= what all parts share

const LOW = 21; // A0
const HIGH = 108; // C8
const KEYS = HIGH - LOW + 1; // inside the module a key is its place on the keyboard, 0 to 87; MIDI numbers come in and go out
const OVERTONES = [12, 19, 24, 28, 31, 34, 36]; // semitones from a key up to its partials 2 to 8
const COVER = [12, 19, 24, 28, 31]; // a key this far above another key of the chord shares all its partials with it

const STEPS_AHEAD = 8; // queued targets that are weighed against the current one, and whose keys are in every mix by name

const ANALYSIS_RATE = 11025; // Hz, about: the input is decimated by a whole factor to the rate nearest to this
const KEPT = 4096; // decimated samples kept: as many as the longest window can take at any rate
const TICK = 64; // decimated samples between two looks at the sound (5 to 6 ms); every other step is a multiple of it
const [HOLE, SILENCE] = [0.002, 0.5]; // s: so many exact zeros within the sound, but no more, stand for samples that were lost
const LITTLE = 0.1; // share of its window that a frame may have lost and still count as whole: its spectrum is right to 20 dB ...
const HARDLY = 0.002; // ... and where strikes are looked for: to 50 dB, for the edge of a hole is as sudden as a strike

const clip = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
// Stiffness of the strings of a MIDI key, a curve measured on one grand: partial n lies at n f sqrt((1 + B n^2) / (1 + B)).
const stiffness = (midi) => 1.2e-4 * Math.exp(0.0885 * Math.max(0, midi - 48)) * (midi < 30 ? 1 + (30 - midi) / 8 : 1);

// The spectrum of n real samples through a Hann window: they go through a complex transform of half the length, the even ones as
// real and the odd ones as imaginary parts, whose result is then taken apart. `run` leaves bins 0 to n / 2 in re and im.
function makeFft(n) {
  const m = n >> 1;
  const bits = Math.round(Math.log2(m));
  const rev = new Uint32Array(m); // place of sample pair i in bit-reversed order
  for (let i = 0; i < m; i++) for (let b = 0; b < bits; b++) rev[i] |= ((i >> b) & 1) << (bits - 1 - b);
  const cos = Float64Array.from({ length: m + 1 }, (_, i) => Math.cos((2 * Math.PI * i) / n));
  const sin = Float64Array.from({ length: m + 1 }, (_, i) => Math.sin((2 * Math.PI * i) / n));
  const win = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  const zr = new Float64Array(m);
  const zi = new Float64Array(m);
  const re = new Float64Array(m + 1);
  const im = new Float64Array(m + 1);
  /** Transforms the n samples of `buf` from `from` on; returns their energy behind the window. */
  function run(buf, from) {
    let energy = 0;
    for (let i = 0, j = from; i < m; i++, j += 2) {
      const a = buf[j] * win[2 * i];
      const b = buf[j + 1] * win[2 * i + 1];
      zr[rev[i]] = a;
      zi[rev[i]] = b;
      energy += a * a + b * b;
    }
    for (let i = 0; i < m; i += 2) {
      const xr = zr[i + 1];
      const xi = zi[i + 1];
      zr[i + 1] = zr[i] - xr;
      zi[i + 1] = zi[i] - xi;
      zr[i] += xr;
      zi[i] += xi;
    }
    for (let half = 2, step = n >> 2; half < m; half <<= 1, step >>= 1) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const c = cos[t];
        const s = sin[t];
        for (let a = k; a < m; a += 2 * half) {
          const b = a + half;
          const xr = zr[b] * c + zi[b] * s;
          const xi = zi[b] * c - zr[b] * s;
          zr[b] = zr[a] - xr;
          zi[b] = zi[a] - xi;
          zr[a] += xr;
          zi[a] += xi;
        }
      }
    }
    for (let k = 0; k <= m; k++) {
      const a = k === m ? 0 : k;
      const b = k === 0 ? 0 : m - k;
      const er = 0.5 * (zr[a] + zr[b]); // the transform of the even samples ...
      const ei = 0.5 * (zi[a] - zi[b]);
      const or = 0.5 * (zi[a] + zi[b]); // ... and that of the odd ones, half a turn further at every bin
      const oi = 0.5 * (zr[b] - zr[a]);
      re[k] = er + or * cos[k] + oi * sin[k];
      im[k] = ei + oi * cos[k] - or * sin[k];
    }
    return energy;
  }
  return { n, re, im, energy: 0, made: -1, run };
}

// Zeroth-order modified Bessel function, for the Kaiser window of the low-pass.
function bessel0(x) {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 40; k++) {
    term *= (x / (2 * k)) * (x / (2 * k));
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

/**
 * The microphone signal brought down to 11 or 12 kHz, once for all: everything a piano key is told by lies below 5 kHz.
 * `sound` holds the last KEPT samples, written twice, so that any stretch of them is in one piece: the last n samples begin at
 * `at + KEPT - n`, and sample m (counted from 0) is at `m & (KEPT - 1)`.
 */
function createFront(fs) {
  const D = Math.max(1, Math.round(fs / ANALYSIS_RATE));
  const taps = D > 1 ? 24 * D + 1 : 1;
  const fir = new Float64Array(taps).fill(1);
  if (D > 1) {
    const cut = 0.44 / D; // cycles per input sample: 0.44 of the new rate
    const edge = bessel0(6);
    let sum = 0;
    for (let i = 0; i < taps; i++) {
      const m = i - (taps - 1) / 2;
      const w = bessel0(6 * Math.sqrt(1 - ((2 * m) / (taps - 1)) ** 2)) / edge;
      fir[i] = (m === 0 ? 2 * cut : Math.sin(2 * Math.PI * cut * m) / (Math.PI * m)) * w;
      sum += fir[i];
    }
    for (let i = 0; i < taps; i++) fir[i] /= sum;
  }
  const delay = (taps - 1) / 2; // input samples by which the low-pass is late
  const line = new Float64Array(2 * taps); // the last `taps` input samples, written twice
  let next = 0;
  let phase = 0;
  let taken = 0; // input samples so far
  let zeros = 0; // exact zeros that came in last, in a row
  // Where no sound is to be had, from and to which sample: before the first one, and in holes; `to` is Infinity while a hole goes on.
  let gaps = [];
  const under = (x) => x - Math.sin(2 * Math.PI * x) / (2 * Math.PI); // the part of a Hann window left of x (0 to 1)
  let start = 0; // input samples taken before the first one of these
  const spectra = new Map(); // by length
  const front = {
    rate: fs / D,
    sound: new Float32Array(2 * KEPT),
    at: 0, // where the next sample goes
    made: 0, // samples made so far
    full: 0, // the sample from which on there was sound without a break; Infinity while exact zeros come in
    timeOf: (n) => (start + n * D - delay) / fs, // the time in the input, in seconds, at which n samples had been made ...
    sampleAt: (t) => (t * fs - start + delay) / D, // ... and back
    /** The spectrum of the last n samples, { re, im, energy }: made once, for whoever asks. Not to be written to. */
    spectrum(n) {
      let fft = spectra.get(n);
      if (!fft) spectra.set(n, (fft = makeFft(n)));
      if (fft.made !== front.made) {
        fft.energy = fft.run(front.sound, front.at + KEPT - n);
        fft.made = front.made;
      }
      return fft;
    },
    /** How much of the window of a frame of the last n samples lies where sound was lost, 0 to 1. */
    lost(n) {
      const before = (at) => under(clip(1 - (front.made - at) / n, 0, 1));
      let lost = 0;
      for (const { from, to } of gaps) lost += before(to) - before(from);
      return lost;
    },
    /** Takes one input sample; returns whether another decimated one was made of it. */
    take(x) {
      taken++;
      if (x === 0) {
        zeros++;
        if (zeros === Math.ceil(HOLE * fs)) {
          front.full = Infinity;
          // (Zeros that come first are the silence of a gate: nothing was heard that could come back after them.)
          if (taken > zeros) gaps.push({ from: front.sampleAt((taken - zeros) / fs), to: Infinity });
        } else if (zeros === Math.ceil(SILENCE * fs) && gaps.length && gaps[gaps.length - 1].to === Infinity) {
          gaps.pop(); // (so long a silence is a true one)
        }
      } else if (zeros) {
        if (front.full === Infinity) front.full = front.sampleAt(taken / fs);
        if (gaps.length && gaps[gaps.length - 1].to === Infinity) gaps[gaps.length - 1].to = front.full;
        zeros = 0;
        while (gaps.length && gaps[0].to < front.made - KEPT) gaps.shift();
      }
      if (D > 1) {
        line[next] = x;
        line[next + taps] = x;
        if (++next === taps) next = 0;
        if (++phase < D) return false;
        phase = 0;
        x = 0;
        for (let i = 0, j = next; i < taps; i++, j++) x += fir[i] * line[j];
      }
      front.sound[front.at] = x;
      front.sound[front.at + KEPT] = x;
      front.at = (front.at + 1) & (KEPT - 1);
      front.made++;
      return true;
    },
    /** Forgets all sound; the clock goes on from `before` input samples. */
    reset(before = 0) {
      line.fill(0);
      front.sound.fill(0);
      [next, phase, taken, start, zeros, front.at, front.made, front.full] = [0, 0, before, before, 0, 0, 0, 0];
      gaps = [{ from: -Infinity, to: 0 }];
      for (const fft of spectra.values()) fft.made = -1;
    },
  };
  front.reset();
  return front;
}

/**
 * A very small network: the numbers x go to its hidden units and to its answers directly. `mean` and `spread` bring every number to
 * a common scale; `units` holds per hidden unit a weight for every number and a bias, each answer a weight for every hidden unit,
 * one for every number, and a bias. Its two answers are log-odds: that a key was struck, and that it was struck given that some key
 * of its target was.
 */
function weigh({ mean, spread, units, struck, among }, x) {
  const n = mean.length;
  const hidden = units.length / (n + 1);
  const inputs = new Float64Array(n);
  for (let i = 0; i < n; i++) inputs[i] = clip((x[i] - mean[i]) / spread[i], -5, 5);
  let alone = struck[hidden + n];
  let given = among[hidden + n];
  for (let u = 0; u < hidden; u++) {
    const at = u * (n + 1);
    let sum = units[at + n];
    for (let i = 0; i < n; i++) sum += units[at + i] * inputs[i];
    sum = Math.tanh(sum);
    alone += sum * struck[u];
    given += sum * among[u];
  }
  for (let i = 0; i < n; i++) {
    alone += inputs[i] * struck[hidden + i];
    given += inputs[i] * among[hidden + i];
  }
  return [alone, given];
}
// ================================================================================================= member 1: templates
// At every strike the spectrum of WHAT IS NEW (the frame that begins with the strike less the frame that ended just before it) is
// explained as a non-negative mix of note templates and a few broad bumps for knocks and noise. For each key asked about, 44
// numbers are read off the mix and the spectra around it (FEATURES), and a very small network per window (NET) turns them into
// log-odds: that the key was struck, and that it was struck given that some key of its target was.

const SHORT_WINDOW = 0.0464; // s: the short analysis window (512 samples at 11025 Hz); the others are 2 and 4 times it
const BAND_STEP = 48; // log-frequency bands per octave where FFT bins are narrower than that
const TOP_HZ = 5200; // nothing a piano note needs lies above this
const HISTORY = 2.2; // s of band spectra kept: how far back a buffered strike can still be judged
const FLOOR_RISES = 3; // dB a second by which the floor of a band may rise: a fan is known soon, a key struck again and again is not ...
const FLOOR_AROUND = [10, 2]; // ... nor one that rings on: it is no more than twice the geometric mean over 10 bands to either side
const FLOOR_K = 3; // a band counts as risen only above this many times its floor (the floor is a minimum: about half the mean)
const FLOOR_NOV = 5; // ... but noise must not look like strikes: for the novelty it has to stand out this many times
const FLOOR_SIZE = 5; // ... and the network knows the size of a strike against this many times the floor
const FLOOR_ABS = 3e-6; // ... and above this (a sinusoid at -110 dBFS: below it is quantisation)
const FLOOR_REL = 1e-3; // ... and above this share of the loudest band of late (60 dB)

// ---- the model of a piano note
const PARTIALS = 32; // partials kept per key (those above TOP_HZ are left out)
// Typical levels in dB of partials 1 to 12 of a key just struck, for keys 27, 33, 39 ... 93 (medians over the development
// libraries, a full long window after the strike); in between they are interpolated, beyond the twelfth they fall on.
const TYPICAL = [
  [-41, -7, -12, -8, -1, -10, -11, -28, -18, -10, -13, -13],
  [-26, -5, -6, -6, -6, -7, -12, -25, -13, -10, -15, -17],
  [-15, -4, -6, -12, -10, -7, -6, -24, -17, -15, -14, -22],
  [-11, 0, -10, -12, -22, -15, -13, -29, -18, -15, -26, -24],
  [-5, 0, -8, -11, -14, -16, -15, -25, -25, -21, -29, -24],
  [0, -1, -11, -17, -20, -19, -17, -28, -29, -32, -36, -37],
  [0, -4, -14, -16, -24, -22, -29, -29, -43, -51, -44, -54],
  [0, -10, -20, -21, -27, -28, -39, -39, -53, -56, -53, -55],
  [0, -19, -29, -34, -38, -47, -52, -49, -58, -60, -60, -60],
  [0, -25, -35, -42, -48, -56, -60, -60, -60, -60, -60, -60],
  [0, -27, -34, -50, -56, -60, -60, -60, -60, -60, -60, -60],
  [0, -26, -38, -50, -56, -60, -60, -60, -60, -60, -60, -60],
];
const TYPICAL_LOW = 27;
const TYPICAL_STEP = 6;
const FAINT = 0.003; // partials 50 dB below the strongest of their key are left out of its template
const TOL_KEY = 12; // cents a key may be off its expected place
const TOL_STIFF = 0.5; // share of the stiffness shift of a partial that is uncertain
const TOL_MAX = 40; // cents: never widen a partial more than this
const NOISE_ATOMS = 5; // broad bumps that take what is not a note
const TRUST = 2; // weight of the template's partial levels against the data in the mix
const BUSY = 1; // a band that rang this many times louder before than the loudest new band is half blind to what is new
const ITERATIONS = 22; // multiplicative updates per decomposition ...
const FIRST_ROUNDS = 4; // ... the first ones with the keys asked about alone, to see what they leave unexplained ...
const LAST_ROUNDS = 7; // ... of which this many are made again without a key, to see how much the key is needed

// ---- strikes
const NOV_LAG = 2; // hops between the frames the flux compares
const NOV_ABS = 0.3; // least novelty of a strike (sum of log rises over the bands): soft ones under a pedal have no more
const NOV_REL = 0.3; // ... and this many times the usual novelty of late (what is no strike is told by the evidence, not here)
const ONSET_BACK = 0.028; // s from the peak of the novelty back to the strike
const MIN_GAP = 0.03; // s between two strikes
const AHEAD = 0.075; // s: a ripple this soon before a strike ...
const LOUDER = 2.5; // ... of this many times its novelty is that strike, seen through the end of its window
const BEFORE_LATE = 0.12; // the frame taken for "before the strike" may end this share of a window after it
const EARLY_AT = 0.7; // a strike is judged at the full window after it; what is new is also looked at this share of a window after it
const BLIND = 6; // at most this many keys join the mix because they fit what the keys asked about leave unexplained ...
const BLIND_MIN = 0.1; // ... each fitting it at least this well, against how the best key of all fits what is new
const NEXT_TO_NOTHING = 1e-4; // a key that got less than this share of what is new is not needed
const GHOST_NEED = 0.01; // a key below another that is needed less than this by itself may not stand in for the key above
const TUNE_CLEAR = 1.25; // the comb of the keys asked for must gather this many times its mean over all offsets at the best one ...
const TUNE_UNDER = 0.3; // ... and this share of what is new must lie under it there
const TUNE_SPAN = 12; // steps of 5 cents to either side of A = 440 within which a piano is looked for: 60 cents, for 45 and its stretch;
const TUNE_REACH = 70; // ... if more is gathered farther off, up to 3.5 semitones away, it was another key that was struck
const TOLD_FROM = [33 - LOW, 40 - LOW]; // keys below the second lie some cents lower than the piano as a whole, how many is not known ...
const TOLD_LOW = 0.5; // ... so that they count this much for where it lies, against 1 of the others, and those below the first nothing;
const TOLD_BEFORE = 0.2; // what an earlier session found counts this much: less than any strike, however that falls between two steps
const ABOVE = [12, 19]; // keys above a key asked for that are in the mix by name
const ALIKE = 0.4; // stored levels of a key with less than this in common with the typical ones (0 to 1; real keys: 0.5 and more) are none
const LOOK_BACK = 1.4; // s before a strike in which the loudest moment of a key is looked for
const RING_AT = 0.18; // s after a strike at which a key nobody asked for must still sound ...
const RINGS = 0.1; // ... at this share of its level just after it: a string does, the click of a metronome does not
const CLEAR_ABS = 8; // only strikes of this novelty ...
const CLEAR_REL = 3; // ... and this many times the usual one tell where the piano lies
const SHOWN = 6; // keys at most that are said to sound: the strongest ones
// The evidence about a key at a strike, in the order in which evidence() gives it. Logarithms of ratios, unless said.
const FEATURES = [
  'need', // how much worse the mix explains what is new without the key (nats per unit of what is new)
  'needBeside', // ... against the same for its strongest neighbour in the mix
  'rose', // what is new in the key's bands against what was in them before
  'grew', 'faded', // what is new in its bands at the full window against 0.7 of a window: more, less
  'share', // the part of the new sound the mix gives to the key
  'part', // what is new against all that sounds
  'strength', 'unusual', // novelty of the strike; and against the usual novelty of late
  'freshShare', // the part of each partial that is new, on average (0 to 1)
  'beside', // the comb of the key over what is new against the combs a semitone away
  'step', // short window: the key's bands just after the strike against just before
  'soundNew', 'soundStep', 'soundOwn', // sound no steady partial explains, in the key's bands: against their level, against
  // the frames before, and as a part of all such sound (0 to 1)
  'wake', 'shadow', // stronger strikes less than a window before, and after
  'high', 'high2', // the register: octaves from C4 over two, and its square
  'noise', 'left', 'strange', // what went to the noise bumps, what the mix left unexplained, what went to keys nobody asked for
  'covered', 'coveredNeed', 'single', 'singleNeed', // kind of target: is it a covered key of a chord, a single key (0 or 1)
  'gap', 'gapMean', // the partials the key should show: the one that is most missing, and on average
  'soundUsual', 'soundOff', // new sound at the strike against the 0.28 s before; how far its peak is from the strike
  'topNew', // as freshShare, over the strongest partials only
  'contrast', // the partials against the places a semitone to either side
  'own', 'ownGap', 'ownPart', // contrast and gapMean of the partials no other key of the target has; how many these are
  'abrupt', // how much of the rise came in one short frame
  'size', // the number of keys of the target
  'back', 'dip', // the key's level after the strike, and just before, against its loudest in the 1.4 s before
  // What could be seen at all? A key whose partials lie on those of ringing keys, or under the noise, leaves no trace: then its
  // absence says little. The measure is a strike as strong as the other keys of the target (a single key: as all that is new).
  'visible', 'ownVisible', // how far the key's bands can be believed (0 to 1); those of the partials no other key of the target has
  'wouldShow', 'overNoise', // what such a strike would bring in the key's bands against what was in them before; against the noise
  'showed', // what did come, against that
];

// Magnitude response of a Hann window to a steady sinusoid x bins away (1 at x = 0, 0.5 at +-1, 0 at +-2).
function hannLobe(x) {
  const d = (y) => (Math.abs(y) < 1e-9 ? 1 : Math.sin(Math.PI * y) / (Math.PI * y));
  return Math.abs(d(x) + 0.5 * (d(x - 1) + d(x + 1)));
}

// `moved(cents)` is called when a strike shows the piano to lie elsewhere than was believed.
function createTemplates(front, moved) {
  const { rate: fa, sound, timeOf } = front;
  const N0 = 2 ** Math.round(Math.log2(SHORT_WINDOW * fa));
  const HOP = N0 >> 2;
  const hopSeconds = HOP / fa;

  // ---- the three analysis stages: short (strikes), middle and long (decisions) windows over the same signal
  const frames = Math.ceil(HISTORY / hopSeconds);
  const stages = [0, 1, 2].map((s) => {
    const N = N0 << s;
    const every = s === 2 ? 2 : 1;
    const binHz = fa / N;
    const kTop = Math.min(Math.floor(TOP_HZ / binHz), Math.floor(0.47 * N));
    const kCross = Math.ceil(1 / (2 ** (1 / BAND_STEP) - 1)); // from this bin up a band of 1/48 octave is wider than a bin
    const kLow = Math.max(2, Math.round([120, 62, 62][s] / binHz));
    // Bands: one per bin from kLow to kCross - 1, then 48 per octave; every bin gives its magnitude to the two
    // bands whose centres bracket it, so that the sum over the bands is the sum over the bins.
    const centres = [];
    for (let k = kLow; k < kCross; k++) centres.push(k);
    for (let i = 0; ; i++) {
      const c = kCross * 2 ** (i / BAND_STEP);
      centres.push(c);
      if (c >= kTop) break;
    }
    const nb = centres.length;
    const lowBand = new Int32Array(kTop + 1).fill(-1); // band that gets the share (1 - frac) of the bin
    const frac = new Float32Array(kTop + 1); // share of the band above
    for (let k = kLow, j = 0; k <= kTop; k++) {
      while (j + 1 < nb && centres[j + 1] <= k) j++;
      lowBand[k] = j;
      frac[k] = j + 1 < nb ? (k - centres[j]) / (centres[j + 1] - centres[j]) : 0;
    }
    const cap = Math.ceil(frames / every) + 2;
    return {
      s, N, every, binHz, kLow, kTop, kCross, centres: Float64Array.from(centres), nb, lowBand, frac, cap,
      hist: new Float32Array(cap * nb), // band magnitudes of the last `cap` frames
      count: 0, // frames made so far
      whole: new Int32Array(cap), // the last frame up to this one that lost no sound
      heard: 0, // frames that the floor was read from
      smooth: new Float32Array(nb), // the level of a band on a short average, the least it was, and what noise alone brings
      least: new Float32Array(nb),
      floor: new Float32Array(nb),
      creep: 10 ** ((FLOOR_RISES / 20) * hopSeconds * every),
      top: 0, // the loudest band of late
      // only on the short stage: the two frames before, as complex numbers, and the new sound per band and frame
      p1r: s === 0 ? new Float64Array(kTop + 1) : null,
      p1i: s === 0 ? new Float64Array(kTop + 1) : null,
      p2r: s === 0 ? new Float64Array(kTop + 1) : null,
      p2i: s === 0 ? new Float64Array(kTop + 1) : null,
      fresh: s === 0 ? new Float32Array(cap * nb) : null,
    };
  });
  const st0 = stages[0];
  const maxBands = Math.max(...stages.map((st) => st.nb));
  const logs = new Float64Array(maxBands + 1);
  let steady = 0; // short frames since sound was lost

  let hops = 0; // hops done

  function spectrum(st) {
    const { N, nb, lowBand, frac, kLow, kTop } = st;
    const { re, im } = front.spectrum(N);
    const at = st.count % st.cap;
    const row = at * nb;
    const out = st.hist;
    const lost = front.lost(N);
    const whole = lost <= (st.s === 0 ? HARDLY : LITTLE);
    st.whole[at] = whole ? st.count : st.count > 0 ? st.whole[(st.count - 1) % st.cap] : -1;
    for (let j = 0; j < nb; j++) out[row + j] = 0;
    const scale = 4 / N / (whole ? 1 - lost : 1); // a steady sinusoid of amplitude 1 gives a peak of 1
    for (let k = kLow; k <= kTop; k++) {
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]) * scale;
      const j = lowBand[k];
      const f = frac[k];
      out[row + j] += m * (1 - f);
      if (f > 0) out[row + j + 1] += m * f;
    }
    if (st.fresh) {
      // New sound, whatever its phase against what is ringing: how far each bin is from where the two frames
      // before say it should be (same magnitude, phase turned on by as much again), where its magnitude rises.
      // A key struck again adds to its own ringing with any phase: the magnitude may hardly rise, this does.
      // Where sound was lost, nothing is new, and behind it what is louder than it was before.
      const { p1r, p1i, p2r, p2i, fresh } = st;
      for (let j = 0; j < nb; j++) fresh[row + j] = 0;
      steady = whole ? steady + 1 : 0;
      for (let k = kLow; whole && k <= kTop; k++) {
        const ar = re[k];
        const ai = im[k];
        const br = p1r[k];
        const bi = p1i[k];
        if (ar * ar + ai * ai > br * br + bi * bi) {
          const ur = br * p2r[k] + bi * p2i[k];
          const ui = bi * p2r[k] - br * p2i[k];
          const un = Math.sqrt(ur * ur + ui * ui);
          const pr = un > 0 ? (br * ur - bi * ui) / un : br;
          const pi = un > 0 ? (br * ui + bi * ur) / un : bi;
          const c = scale * (steady > 2 ? Math.sqrt((ar - pr) * (ar - pr) + (ai - pi) * (ai - pi))
            : Math.sqrt(ar * ar + ai * ai) - Math.sqrt(br * br + bi * bi));
          const j = lowBand[k];
          const f = frac[k];
          fresh[row + j] += c * (1 - f);
          if (f > 0) fresh[row + j + 1] += c * f;
        }
        p2r[k] = br;
        p2i[k] = bi;
        p1r[k] = ar;
        p1i[k] = ai;
      }
    }
    // (Exact zeros, of a gate or for sound that was lost, say nothing about the noise of the room.)
    if (front.made - front.full >= N) learnFloor(st, row);
    let top = 0;
    for (let j = 0; j < nb; j++) if (out[row + j] > top) top = out[row + j];
    // The loudest band of late (it falls by half in about a third of a second): what lies 60 dB below is nothing.
    st.top = Math.max(top, st.top * (1 - 2 * hopSeconds * st.every));
    st.count++;
    return row;
  }
  // The floor of every band: it falls at once to the least that the band has on a short average, and rises slowly.
  function learnFloor(st, row) {
    const { nb, hist, smooth, least, floor, creep } = st;
    const a = Math.max(0.125, 1 / ++st.heard);
    for (let j = 0; j < nb; j++) {
      smooth[j] += a * (hist[row + j] - smooth[j]);
      least[j] = st.heard > 1 ? Math.min(least[j] * creep, smooth[j]) : smooth[j];
      logs[j + 1] = logs[j] + Math.log(least[j] + 1e-12);
    }
    const [reach, times] = FLOOR_AROUND;
    for (let j = 0; j < nb; j++) {
      const from = Math.max(0, j - reach);
      const to = Math.min(nb, j + reach + 1);
      floor[j] = Math.min(least[j], times * Math.exp((logs[to] - logs[from]) / (to - from)));
    }
  }

  // ------------------------------------------------------------------------------------ the model of the piano
  // What is believed about every key: where its first partial lies (cents from equal temperament at A = 440 plus
  // the piano's overall offset), how stiff its strings are (B: partial n lies at n f1 sqrt((1 + B n n) / (1 + B))),
  // and how strong its partials are when it has just been struck (shares of the magnitude, summing to 1).
  // It starts as a guess that fits no piano in particular and is corrected by the strikes the engine was sure of.
  let tuning = 0; // cents: the whole piano against A = 440
  const keyCents = new Float32Array(KEYS);
  const keyB = new Float32Array(KEYS);
  const keyAmp = new Float32Array(KEYS * PARTIALS);
  const keySeen = new Float32Array(KEYS); // strikes learned from, per key
  const keyVersion = new Int32Array(KEYS);
  let modelVersion = 0; // goes up whenever every template has to be made again
  function priorModel() {
    for (let k = 0; k < KEYS; k++) {
      const m = LOW + k;
      // Stretched octaves: the bass a little flat, the top sharp (a mild curve; real pianos differ by tens of cents).
      keyCents[k] = m < 36 ? -0.8 * (36 - m) : m > 72 ? 0.5 * (m - 72) : 0;
      keyB[k] = stiffness(m);
      const f1 = 440 * 2 ** ((m - 69) / 12);
      let sum = 0;
      for (let n = 1; n <= PARTIALS; n++) {
        const f = n * f1 * Math.sqrt((1 + keyB[k] * n * n) / (1 + keyB[k]));
        // Level in dB: from the table (in between its keys interpolated, 3 dB less for every partial beyond the twelfth);
        // small microphones take more away from what lies below 110 Hz.
        const at = Math.min(TYPICAL.length - 1.001, Math.max(0, (m - TYPICAL_LOW) / TYPICAL_STEP));
        const row = Math.floor(at);
        const c = Math.min(n, 12) - 1;
        const table = TYPICAL[row][c] * (row + 1 - at) + TYPICAL[row + 1][c] * (at - row) - 3 * Math.max(0, n - 12);
        const db = Math.max(table, -60) - 12 * Math.max(0, Math.log2(110 / f));
        const a = f > TOP_HZ ? 0 : 10 ** (db / 20);
        keyAmp[k * PARTIALS + n - 1] = a;
        sum += a;
      }
      for (let n = 0; n < PARTIALS; n++) keyAmp[k * PARTIALS + n] /= sum;
    }
  }
  priorModel();
  const typical = keyAmp.slice(); // the levels of a key not heard yet

  // What was learned about single keys is no longer true.
  function forgetKeys() {
    keyAmp.set(typical);
    keySeen.fill(0);
    modelVersion++;
  }
  // How much the levels `amp` have in common with those typical of key k: from 0, nothing, to 1.
  function likeness(k, amp) {
    let common = 0;
    for (let n = 0; n < PARTIALS; n++) common += Math.min(amp[n], typical[k * PARTIALS + n]);
    return common;
  }

  const partialHz = (k, n) => {
    const B = keyB[k];
    return n * 440 * 2 ** ((LOW + k - 69) / 12 + (tuning + keyCents[k]) / 1200) * Math.sqrt((1 + B * n * n) / (1 + B));
  };

  // Templates: for a stage and a key, the bands each partial falls into (a Hann lobe, widened by how uncertain
  // the place of the partial is), with weights summing to 1 per partial, and the share of each partial.
  const templateCache = [new Array(KEYS).fill(null), new Array(KEYS).fill(null), new Array(KEYS).fill(null)];
  const scratch = new Float32Array(maxBands);
  function template(st, k) {
    const cached = templateCache[st.s][k];
    if (cached && cached.version === modelVersion && cached.keyVersion === keyVersion[k]) return cached;
    const { nb, lowBand, frac, kLow, kTop, binHz } = st;
    const band = [];
    const weight = [];
    const start = [0];
    const share = [];
    const number = [];
    const sure = Math.min(1, keySeen[k] / 3); // 0: the place of the partials is a guess; 1: the key has been heard
    const m = LOW + k;
    let strongest = 0;
    for (let n = 0; n < PARTIALS; n++) if (keyAmp[k * PARTIALS + n] > strongest) strongest = keyAmp[k * PARTIALS + n];
    const loose = TOL_KEY + Math.max(0, 40 - m) + 0.5 * Math.max(0, m - 84); // the ends of the keyboard are tuned by ear
    for (let n = 1; n <= PARTIALS; n++) {
      const a = keyAmp[k * PARTIALS + n - 1];
      if (!(a > FAINT * strongest)) continue;
      const p = partialHz(k, n) / binHz;
      if (p < kLow + 1 || p > kTop - 2) continue;
      // How far off the partial may be, in cents: the key itself, and the stiffness, which counts with n squared.
      const tol = Math.min(TOL_MAX, (loose + TOL_STIFF * 866 * keyB[k] * n * n) * (1 - 0.4 * sure));
      let lo = nb;
      let hi = -1;
      for (let q = -1; q <= 1; q++) {
        const pq = p * 2 ** ((q * tol) / 1200);
        const wq = q === 0 ? 0.5 : 0.25;
        for (let bin = Math.ceil(pq - 2); bin <= Math.floor(pq + 2); bin++) {
          if (bin < kLow || bin > kTop) continue;
          const v = wq * hannLobe(bin - pq);
          if (v <= 0) continue;
          const j = lowBand[bin];
          const f = frac[bin];
          scratch[j] += v * (1 - f);
          if (j < lo) lo = j;
          if (j > hi) hi = j;
          if (f > 0) {
            scratch[j + 1] += v * f;
            if (j + 1 > hi) hi = j + 1;
          }
        }
      }
      let sum = 0;
      let top = 0;
      for (let j = lo; j <= hi; j++) if (scratch[j] > top) top = scratch[j];
      for (let j = lo; j <= hi; j++) if (scratch[j] >= 0.03 * top) sum += scratch[j];
      if (sum > 0) {
        for (let j = lo; j <= hi; j++) {
          if (scratch[j] >= 0.03 * top) {
            band.push(j);
            weight.push(scratch[j] / sum);
          }
        }
        start.push(band.length);
        share.push(a);
        number.push(n);
      }
      for (let j = lo; j <= hi; j++) scratch[j] = 0;
    }
    let total = 0;
    for (const a of share) total += a;
    const made = {
      version: modelVersion,
      keyVersion: keyVersion[k],
      key: k,
      np: share.length,
      band: Int32Array.from(band),
      weight: Float64Array.from(weight),
      start: Int32Array.from(start),
      share: Float32Array.from(share.map((a) => a / (total || 1))),
      number: Int32Array.from(number),
      at: new Int8Array(PARTIALS + 1).fill(-1), // where partial n is in the lists
      hz: Float64Array.from(number, (n) => partialHz(k, n)),
    };
    for (let p = 0; p < number.length; p++) made.at[number[p]] = p;
    templateCache[st.s][k] = made;
    return made;
  }

  // Broad bumps along the band axis for what is not a note: knocks, hammer thumps, noise, speech.
  const noiseAtoms = stages.map((st) => {
    const { nb } = st;
    const atoms = [];
    const width = (2 * nb) / (NOISE_ATOMS + 1);
    for (let i = 0; i < NOISE_ATOMS; i++) {
      const centre = ((i + 1) * nb) / (NOISE_ATOMS + 1);
      const w = new Float32Array(nb);
      let sum = 0;
      for (let j = 0; j < nb; j++) {
        const x = (j - centre) / width;
        w[j] = Math.abs(x) < 1 ? 0.5 + 0.5 * Math.cos(Math.PI * x) : 0;
        if ((i === 0 && j < centre) || (i === NOISE_ATOMS - 1 && j > centre)) w[j] = 1; // the ends of the axis
        sum += w[j];
      }
      for (let j = 0; j < nb; j++) w[j] /= sum;
      atoms.push(w);
    }
    return atoms;
  });

  /**
   * The mix: the band magnitudes `v` of a stage explained as a non-negative sum of the templates `atoms` (masses h,
   * one per atom; the partial shares of each, PARTIALS per atom in `fit`, may move away from the template as the
   * data ask, held back by TRUST) and of the noise bumps (masses g). Makes `rounds` multiplicative
   * (expectation-maximisation) updates for the Kullback-Leibler divergence, in place, leaving out the atoms marked
   * in `skip` (if given), and returns the divergence that is left. `w` says how much each band can be believed (0 to
   * 1): what a band cannot tell is taken to be as the model has it (the EM rule for missing data), so that a partial
   * that falls on something loud and ringing speaks neither for nor against its key.
   */
  const model = new Float64Array(maxBands);
  const ratio = new Float64Array(maxBands);
  function refine(st, v, w, total, atoms, h, fit, g, rounds, skip) {
    const { nb } = st;
    const bumps = noiseAtoms[st.s];
    const eps = (1e-9 * total) / nb + 1e-30;
    for (let it = 0; it <= rounds; it++) {
      for (let j = 0; j < nb; j++) {
        let m = eps;
        for (let q = 0; q < NOISE_ATOMS; q++) m += g[q] * bumps[q][j];
        model[j] = m;
      }
      for (let i = 0; i < atoms.length; i++) {
        const hi = h[i];
        if (hi <= 0 || (skip && skip[i])) continue;
        const { np, start, band, weight } = atoms[i];
        const a = i * PARTIALS;
        for (let p = 0, e = 0; p < np; p++) {
          const x = hi * fit[a + p];
          for (const end = start[p + 1]; e < end; e++) model[band[e]] += x * weight[e];
        }
      }
      if (it === rounds) break;
      for (let j = 0; j < nb; j++) ratio[j] = 1 + w[j] * (v[j] / model[j] - 1);
      for (let i = 0; i < atoms.length; i++) {
        const hi = h[i];
        if (hi <= 0 || (skip && skip[i])) continue;
        const { np, start, band, weight, share } = atoms[i];
        const a = i * PARTIALS;
        let sum = 0;
        for (let p = 0, e = 0; p < np; p++) {
          let r = 0;
          for (const end = start[p + 1]; e < end; e++) r += weight[e] * ratio[band[e]];
          const q = hi * fit[a + p] * r; // the magnitude this partial is given
          fit[a + p] = q;
          sum += q;
        }
        if (sum > 1e-12 * total) {
          // new shares: what was given, pulled towards the template
          for (let p = 0; p < np; p++) fit[a + p] = (fit[a + p] / sum + TRUST * share[p]) / (1 + TRUST);
          h[i] = sum;
        } else {
          for (let p = 0; p < np; p++) fit[a + p] = share[p];
          h[i] = 0;
        }
      }
      for (let q = 0; q < NOISE_ATOMS; q++) {
        let r = 0;
        const bump = bumps[q];
        for (let j = 0; j < nb; j++) r += bump[j] * ratio[j];
        g[q] *= r;
      }
    }
    let left = 0;
    for (let j = 0; j < nb; j++) {
      const x = v[j];
      left += w[j] * (model[j] - x + (x > 0 ? x * Math.log(x / model[j]) : 0));
    }
    return left;
  }

  // ------------------------------------------------------------------------------------------------ strikes
  const lg = new Float32Array(st0.cap * st0.nb); // log of the short-window magnitudes, clamped from below
  const nov = new Float32Array(256); // novelty of the last 256 hops
  let novUsual = 0; // the usual novelty of late (a slow mean that strikes hardly move)
  let lastPeakHop = -100;
  const onsets = []; // strikes of the last two seconds
  const minGapHops = Math.max(2, Math.round(MIN_GAP / hopSeconds));
  const onsetBack = ONSET_BACK * fa;
  const startHops = Math.round(0.15 / hopSeconds); // the floors are not known before
  const longestHole = SILENCE * fa; // samples: how far to look for a frame that lost nothing

  function novelty(row0) {
    const nb = st0.nb;
    const at = (st0.count - 1) % st0.cap;
    const cur = at * nb;
    const least = Math.max(FLOOR_ABS, FLOOR_REL * st0.top);
    if (st0.whole[at] === st0.count - 1) {
      for (let j = 0; j < nb; j++) lg[cur + j] = Math.log(Math.max(st0.hist[row0 + j], FLOOR_NOV * st0.floor[j], least));
    } else {
      // (Where sound was lost everything stays as it was: what comes back behind it is not new.)
      const last = ((st0.count - 2 + st0.cap) % st0.cap) * nb;
      lg.copyWithin(cur, last, last + nb);
    }
    let sum = 0;
    if (st0.count > NOV_LAG) {
      const prev = ((st0.count - 1 - NOV_LAG) % st0.cap) * nb;
      for (let j = 0; j < nb; j++) {
        let p = lg[prev + j];
        if (j > 0 && lg[prev + j - 1] > p) p = lg[prev + j - 1];
        if (j + 1 < nb && lg[prev + j + 1] > p) p = lg[prev + j + 1];
        const d = lg[cur + j] - p;
        if (d > 0) sum += d;
      }
    }
    nov[hops & 255] = sum;
    // a peak one hop ago?
    let found = null;
    if (hops >= 2) {
      const b = nov[(hops - 1) & 255];
      const peak = b > sum && b >= nov[(hops - 2) & 255] && b >= Math.max(NOV_ABS, NOV_REL * novUsual);
      if (peak && hops - 1 - lastPeakHop >= minGapHops && hops > startHops) {
        lastPeakHop = hops - 1;
        found = makeStrike(hops * HOP - onsetBack, hops - 1, b); // (the frame of hop h ends at sample (h + 1) HOP)
        onsets.push(found);
      }
    }
    novUsual += (hopSeconds / 0.5) * (Math.min(sum, 3 * novUsual + 2) - novUsual);
    return found;
  }
  // A strike: at which sample, when, the hop at which its novelty peaked, and how high, against how high it usually was; what is
  // judged on each stage, and what was new there a little earlier; whether it was asked for the tuning, and how much its answer weighs.
  const makeStrike = (n, hop, strength) => ({
    n, t: timeOf(n), hop, strength, usual: novUsual, ev: [null, null, null], early: [null, null, null], tuned: false, told: 0,
  });
  // The strike that another member of the committee found at sample n.
  function strikeAt(n) {
    const hop = Math.round((n + onsetBack) / HOP) - 1;
    let strength = 0;
    for (let i = Math.max(0, hop - 1); i <= hop + 1 && i < hops; i++) strength = Math.max(strength, nov[i & 255]);
    return makeStrike(n, hop, strength);
  }

  // Frames: frame f of a stage ends at decimated sample (f every + 1) HOP. One that lost sound tells nothing: before a hole it is
  // the last whole one that counts, and after it the first one (count, while that is still to come).
  const lastWhole = (st, f) => {
    if (f < 0 || f >= st.count || f < st.count - st.cap) return f;
    const g = st.whole[f % st.cap];
    return g < 0 || (f - g) * st.every * HOP < longestHole + st.N ? g : f;
  };
  const nextWhole = (st, f) => {
    if (f < 0 || f < st.count - st.cap) return f;
    let g = f;
    while (g < st.count && st.whole[g % st.cap] !== g) g++;
    return (g - f) * st.every * HOP < longestHole + st.N ? g : f;
  };
  const afterIndex = (st, n, frac) => nextWhole(st, Math.ceil(((n + frac * st.N) / HOP - 1) / st.every));
  // "Before" is the last frame that holds next to nothing of the strike: one that ends BEFORE_LATE of a window after
  // it (2 percent of the new note is in it). Every millisecond later lets an earlier strike fill more of that frame.
  const beforeIndex = (st, n) => lastWhole(st, Math.floor(((n + BEFORE_LATE * st.N) / HOP - 1) / st.every));

  /**
   * What is new at strike o on a stage, `frac` of a window after it: the band magnitudes then, less those of the
   * frame just before the strike (the largest of three bands, so that a partial that drifts is not new), where they
   * stand clear of the floor. Null when the frames are not there (yet, or any more).
   */
  function rise(st, o, frac) {
    const { nb, cap, hist } = st;
    const after = afterIndex(st, o.n, frac);
    const before = beforeIndex(st, o.n);
    if (after >= st.count || after < st.count - cap + 1 || before < 0 || before < st.count - cap) return null;
    const A = (after % cap) * nb;
    const Bf = (before % cap) * nb;
    const v = new Float32Array(nb);
    const least = Math.max(FLOOR_ABS, FLOOR_REL * st.top);
    let total = 0;
    for (let j = 0; j < nb; j++) {
      let b = hist[Bf + j];
      if (j > 0 && hist[Bf + j - 1] > b) b = hist[Bf + j - 1];
      if (j + 1 < nb && hist[Bf + j + 1] > b) b = hist[Bf + j + 1];
      const a = hist[A + j];
      if (a > b && a > FLOOR_K * st.floor[j] && a > least) {
        v[j] = a - b;
        total += v[j];
      }
    }
    // How far each band can be believed: a new partial that falls on a ringing one adds to it with any phase, so a band
    // that rang much louder before than what is new now says little. The measure is the loudest band that is mostly new.
    let all = 0;
    let loudest = 0;
    for (let j = 0; j < nb; j++) {
      all += hist[A + j];
      if (v[j] > loudest && 3 * v[j] > hist[A + j]) loudest = v[j];
    }
    const w = new Float32Array(nb);
    const x = new Float32Array(nb); // what is new, as far as it can be believed
    let clear = 0;
    const unit = loudest > 0 ? loudest : total / nb;
    for (let j = 0; j < nb; j++) {
      const b = hist[Bf + j] / (BUSY * unit);
      w[j] = 1 / (1 + b * b);
      x[j] = w[j] * v[j];
      clear += x[j];
    }
    return { v, total, A, Bf, all, w, x, clear };
  }

  // How much of the band magnitudes `v` (from row `at` on) lies on the partials of a template.
  function lobes(t, v, at) {
    let sum = 0;
    for (let p = 0; p < t.np; p++) {
      let r = 0;
      for (let q = t.start[p]; q < t.start[p + 1]; q++) r += t.weight[q] * v[at + t.band[q]];
      sum += t.share[p] * r;
    }
    return sum;
  }

  /**
   * Judges a strike on a stage, a full window after it: what is new is shared out among the keys in `forced`, the
   * keys that fit it best and the noise bumps.
   */
  const mark = new Uint8Array(KEYS);
  const salience = new Float32Array(KEYS);
  const residual = new Float32Array(maxBands);
  function evaluate(o, d, forced, now) {
    const st = stages[d];
    const e = {
      total: 0, raw: 0, all: 0, pitched: 0, noise: 0, top: -1, list: null, w: null, A: 0, salience: null, atoms: null, v: null, left: 0,
      has: new Uint8Array(KEYS), mass: new Float32Array(KEYS), up: new Float32Array(KEYS), rose: new Float32Array(KEYS),
      kept: new Float32Array(KEYS), level: new Float32Array(KEYS),
      need: new Float32Array(KEYS).fill(-1), lack: new Float32Array(KEYS).fill(-1), strange: new Map(),
      h: null, fit: null, g: null, h0: null, fit0: null, g0: null,
    };
    for (const k of forced) if (k >= 0 && k < KEYS) e.has[k] = 1;
    const r = rise(st, o, 1);
    if (!r || !(r.total > 0)) return e;
    const { v, w, A, Bf } = r;
    const total = r.clear;
    e.v = v;
    e.w = w;
    e.A = A;
    e.raw = r.total; // all that is new ...
    e.total = total; // ... and as much of it as can be believed
    e.all = r.all;
    if (!(total > 0)) return e;
    // Where the piano lies, if this is clearly a strike of the keys asked for (before the templates are used: the
    // first clear strike moves them).
    if (d === 2 && !o.tuned && o.strength >= Math.max(CLEAR_ABS, CLEAR_REL * o.usual)) {
      const { keys, weight } = telling(now.keys);
      const off = keys.length ? offsetOf(st, v, r.total, keys) : null;
      if (off !== null) {
        [o.tuned, o.told] = [true, weight];
        tuned(off, weight);
      }
    }
    // Who is in the mix: first the keys asked about. They are fitted roughly, and then the keys that fit best what
    // they leave unexplained join them, one at a time, each taking its bands with it (so that the keys an octave
    // or a twelfth below a key that was struck, which fit half as well, do not come in on its back).
    mark.fill(0);
    const list = [];
    for (const k of forced) {
      if (k < 0 || k >= KEYS || mark[k]) continue;
      mark[k] = 1;
      if (template(st, k).np > 0) list.push(k);
    }
    const atoms = list.map((k) => template(st, k));
    let n = atoms.length;
    const h = new Float32Array(n + BLIND).fill(total / (n + 1));
    const fit = new Float32Array((n + BLIND) * PARTIALS);
    for (let i = 0; i < n; i++) fit.set(atoms[i].share, i * PARTIALS);
    const g = new Float32Array(NOISE_ATOMS).fill(total / (n + 1) / NOISE_ATOMS);
    refine(st, v, w, total, atoms, h, fit, g, FIRST_ROUNDS, null);
    const rest = residual;
    let best = 0;
    for (let j = 0; j < st.nb; j++) rest[j] = w[j] * Math.max(0, v[j] - model[j]);
    for (let k = 0; k < KEYS; k++) {
      salience[k] = lobes(template(st, k), r.x, 0);
      if (salience[k] > best) best = salience[k];
    }
    e.salience = Float32Array.from(salience);
    for (let i = 0; i < BLIND; i++) {
      let pick = -1;
      let most = BLIND_MIN * best;
      for (let k = 0; k < KEYS; k++) {
        if (mark[k]) continue;
        const s = lobes(template(st, k), rest, 0);
        if (s > most) {
          most = s;
          pick = k;
        }
      }
      if (pick < 0) break;
      mark[pick] = 1;
      const t = template(st, pick);
      for (let q = 0; q < t.band.length; q++) rest[t.band[q]] = 0;
      list.push(pick);
      atoms.push(t);
      fit.set(t.share, n * PARTIALS);
      h[n++] = most;
    }
    refine(st, v, w, total, atoms, h, fit, g, ITERATIONS - FIRST_ROUNDS - LAST_ROUNDS, null);
    // (the state before the last rounds is kept: the mix without a key starts from it and gets as many rounds)
    e.h0 = Float32Array.from(h);
    e.fit0 = Float32Array.from(fit);
    e.g0 = Float32Array.from(g);
    e.left = refine(st, v, w, total, atoms, h, fit, g, LAST_ROUNDS, null);
    let top = -1;
    for (let i = 0; i < n; i++) {
      const k = list[i];
      e.mass[k] = h[i];
      e.pitched += h[i];
      if (top < 0 || h[i] > e.mass[top]) top = k;
      // how much the key's bands rose against what was in them before
      const was = lobes(atoms[i], st.hist, Bf);
      e.up[k] = lobes(atoms[i], v, 0);
      e.rose[k] = e.up[k] / (was + 1e-12);
      e.level[k] = lobes(atoms[i], st.hist, A);
      e.kept[k] = e.level[k] / (was + 1e-12);
    }
    e.top = top;
    for (let q = 0; q < NOISE_ATOMS; q++) e.noise += g[q];
    e.atoms = atoms;
    e.h = h;
    e.fit = fit;
    e.g = g;
    e.list = list;
    return e;
  }

  /**
   * How much key k is needed to explain what is new at a strike: the mix is made again without it (the same last
   * rounds, from the same state), and the answer is how much worse it fits, in nats per unit of what is new. A key
   * that was struck leaves partials nobody else can take; one that only got a share of another key's partials is
   * not missed. With `t`, the question is asked for a key of target t: then the keys in the mix that lie an octave,
   * a twelfth, two octaves ... below k, which could stand in for it partial by partial, are left out as well,
   * unless they are needed themselves (struck, they have partials of their own between those of k) or t asks for
   * them.
   */
  const hOut = new Float32Array(KEYS + BLIND); // (a mix may have every key by name, and keeps room for BLIND more)
  const fitOut = new Float32Array((KEYS + BLIND) * PARTIALS);
  const gOut = new Float32Array(NOISE_ATOMS);
  const skipOut = new Uint8Array(KEYS + BLIND);
  function needed(e, d, k, t = null) {
    const memo = t ? e.lack : e.need;
    if (memo[k] >= 0) return memo[k];
    const i = e.list ? e.list.indexOf(k) : -1;
    if (i < 0 || !(e.h[i] > NEXT_TO_NOTHING * e.total)) return (memo[k] = 0); // (to ask would cost a refit)
    const below = [];
    if (t) {
      for (const c of OVERTONES) {
        const j = e.list.indexOf(k - c);
        if (j >= 0 && e.h[j] > 0 && !t.keys.includes(k - c) && !t.also.includes(k - c) && needed(e, d, k - c) < GHOST_NEED) below.push(j);
      }
    }
    skipOut.fill(0);
    skipOut[i] = 1;
    for (const j of below) skipOut[j] = 1;
    hOut.set(e.h0);
    fitOut.set(e.fit0);
    gOut.set(e.g0);
    const left = refine(stages[d], e.v, e.w, e.total, e.atoms, hOut, fitOut, gOut, LAST_ROUNDS, skipOut);
    return (memo[k] = Math.max(0, left - e.left) / e.total);
  }

  /**
   * Where the keys `keys` really lie, from a strike of them: the comb of their partials is slid over what is new, over all places
   * a piano may have whatever is believed of this one, and the one at which it gathers most is the answer, in cents against the
   * believed place. Null when none stands out, or when even the best one gathers little of what is new (the strike was something
   * else, or one of the keys next to them).
   */
  const LOBE = new Float32Array(129);
  for (let i = 0; i <= 128; i++) LOBE[i] = hannLobe((i - 64) / 32);
  const combScore = new Float32Array(2 * TUNE_REACH + 1);
  const cover = new Float32Array(maxBands);
  function offsetOf(st, v, total, keys) {
    const { lowBand, frac, kLow, kTop, binHz, nb } = st;
    let mean = 0;
    let best = 0;
    const shiftTo = (i) => 2 ** ((5 * (i - TUNE_REACH) - tuning) / 1200);
    for (let i = 0; i <= 2 * TUNE_REACH; i++) {
      const shift = shiftTo(i);
      let sum = 0;
      for (const k of keys) {
        for (let n = 1; n <= PARTIALS; n++) {
          const a = keyAmp[k * PARTIALS + n - 1];
          if (!(a > 0)) continue;
          const p = (partialHz(k, n) * shift) / binHz;
          if (p < kLow + 2 || p > kTop - 2) continue;
          for (let bin = Math.ceil(p - 2); bin <= Math.floor(p + 2); bin++) {
            const j = lowBand[bin];
            const f = frac[bin];
            sum += a * LOBE[Math.round((bin - p) * 32) + 64] * (v[j] * (1 - f) + (j + 1 < nb ? v[j + 1] * f : 0));
          }
        }
      }
      combScore[i] = sum;
      if (Math.abs(i - TUNE_REACH) <= TUNE_SPAN) mean += sum / (2 * TUNE_SPAN + 1);
      if (sum > combScore[best]) best = i;
    }
    if (!(mean > 0) || combScore[best] < TUNE_CLEAR * mean || Math.abs(best - TUNE_REACH) >= TUNE_SPAN) return null;
    // how much of what is new lies under the comb at its best place
    const shift = shiftTo(best);
    cover.fill(0, 0, nb);
    for (const k of keys) {
      for (let n = 1; n <= PARTIALS; n++) {
        if (!(keyAmp[k * PARTIALS + n - 1] > 0)) continue;
        const p = (partialHz(k, n) * shift) / binHz;
        if (p < kLow + 2 || p > kTop - 2) continue;
        for (let bin = Math.ceil(p - 2); bin <= Math.floor(p + 2); bin++) {
          const j = lowBand[bin];
          const f = frac[bin];
          const w = LOBE[Math.round((bin - p) * 32) + 64];
          if (w * (1 - f) > cover[j]) cover[j] = w * (1 - f);
          if (j + 1 < nb && w * f > cover[j + 1]) cover[j + 1] = w * f;
        }
      }
    }
    let under = 0;
    for (let j = 0; j < nb; j++) under += cover[j] * v[j];
    if (under < TUNE_UNDER * total) return null;
    const l = combScore[best - 1];
    const c = combScore[best];
    const r = combScore[best + 1];
    return 5 * (best - TUNE_REACH + (2 * c - l - r > 0 ? (0.5 * (l - r)) / (l - 2 * c + r) : 0)) - tuning;
  }

  // Which of `keys` can tell where the piano lies, and how much that counts.
  function telling(keys) {
    const sure = keys.filter((k) => k >= TOLD_FROM[1]);
    return sure.length ? { keys: sure, weight: 1 } : { keys: keys.filter((k) => k >= TOLD_FROM[0]), weight: TOLD_LOW };
  }
  // Strikes that matched before the long window could say where the piano lies.
  let untuned = []; // [{ o, keys, weight }]
  function tuneLate() {
    untuned = untuned.filter(({ o, keys, weight }) => {
      const r = rise(stages[2], o, 1);
      if (!r) return !gone(o, 2);
      const off = r.total > 0 ? offsetOf(stages[2], r.v, r.total, keys) : null;
      if (off !== null) {
        tuned(off, weight);
        borneOut(weight);
      }
      return false;
    });
  }

  // The tuning of the whole piano: where most of the clear strikes of late said their keys lie (5-cent bins).
  const tuneHist = new Float32Array(21);
  let told = 0; // the weight of those that were matches (of this session: what was stored may be another piano's)
  const borneOut = (weight) => {
    told = 0.97 * told + weight;
  };
  function tuned(cents, weight) {
    const abs = tuning + cents;
    if (!(Math.abs(abs) <= 50)) return;
    // (Until one was matched, the last one is believed: a piano a third of a semitone off cannot wait for a second one, and what came
    // before may have been somebody singing.)
    const first = told < 1;
    for (let i = 0; i < 21; i++) tuneHist[i] *= first ? 0 : 0.97;
    const x = (abs + 50) / 5;
    const i = Math.floor(x);
    tuneHist[i] += weight * (1 - (x - i));
    if (i + 1 < 21) tuneHist[i + 1] += weight * (x - i);
    let best = 0;
    for (let j = 1; j < 21; j++) if (tuneHist[j] > tuneHist[best]) best = j;
    let sum = 0;
    let at = 0;
    for (let j = Math.max(0, best - 2); j <= Math.min(20, best + 2); j++) {
      sum += tuneHist[j];
      at += tuneHist[j] * j;
    }
    const est = (at / sum) * 5 - 50;
    if ((sum >= 1.5 || first) && Math.abs(est - tuning) >= 3) {
      const far = Math.abs(est - tuning) > TOL_KEY;
      tuning = est;
      modelVersion++;
      if (far) {
        forgetKeys(); // (they are those of another piano, or of this one before it was tuned)
        moved(tuning);
      }
    }
  }

  // How loud key k is right now on stage d (the magnitudes under its partials in the latest frame).
  const levelNow = (d, k) => {
    const st = stages[d];
    const f = lastWhole(st, st.count - 1);
    return f >= 0 ? lobes(template(st, k), st.hist, (f % st.cap) * st.nb) : 0;
  };

  // What went to keys that nobody asked for and that were not sounding before: not the keys of target t, nor of the current
  // target `now` or those waiting behind it, not `also` or `held`, not the keys on the partials of a key of t (they are that key's own).
  function strangers(e, t, now) {
    if (e.strange.has(t)) return e.strange.get(t);
    let sum = 0;
    for (const j of e.list) {
      if (e.rose[j] < 1 || t.keys.includes(j) || t.also.includes(j) || t.held.includes(j)) continue;
      if (OVERTONES.some((c) => t.keys.includes(j - c))) continue;
      if (now.keys.includes(j) || now.then.some((q) => q.keys.includes(j))) continue;
      sum += e.mass[j];
    }
    e.strange.set(t, sum);
    return sum;
  }

  // How much of `v` lies on partial n of key k.
  function partialOf(st, k, n, v) {
    if (k < 0 || k >= KEYS) return 0;
    const t = template(st, k);
    const p = t.at[n];
    if (p < 0) return 0;
    let r = 0;
    for (let q = t.start[p]; q < t.start[p + 1]; q++) r += t.weight[q] * v[t.band[q]];
    return r;
  }

  // Does another key of target t have a partial that a window of this length cannot tell from one of key k at `hz`?
  function sharedPartial(st, t, k, hz) {
    for (const m of t.keys) {
      if (m === k) continue;
      const other = template(st, m);
      const n = Math.round(hz / other.hz[0] * (other.number[0] || 1));
      for (let i = n - 1; i <= n + 1; i++) {
        if (i < 1 || i > PARTIALS || other.at[i] < 0) continue;
        const f = other.hz[other.at[i]];
        if (Math.abs(f - hz) < Math.max(1.5 * st.binHz, 0.02 * hz)) return true;
      }
    }
    return false;
  }

  const freshOf = new Float32Array(8);
  const rowOf = new Int32Array(8);
  const USUAL_HOPS = 24; // the short frames (0.28 s) before a strike that say what is usual in a key's bands
  const own = new Uint8Array(maxBands);
  /**
   * The evidence that key k (a key of target t) was struck at strike o, as judgement e of stage d has it: the numbers named in
   * FEATURES, each clipped to where it means something, of which `weigh` makes log-odds. All are ratios: nothing here depends on
   * how loud the playing is.
   */
  function evidence(o, d, e, k, t, now) {
    const x = new Float32Array(FEATURES.length);
    const st = stages[d];
    const tk = template(st, k);
    const total = e.total + 1e-12;
    const need = needed(e, d, k, t);
    let besideNeed = 0;
    let beside = 0;
    for (const dk of [-2, -1, 1, 2]) {
      const j = k + dk;
      if (j < 0 || j >= KEYS || t.keys.includes(j) || t.also.includes(j)) continue;
      if (e.salience && Math.abs(dk) === 1 && e.salience[j] > beside) beside = e.salience[j];
      // (a neighbour that got next to nothing is not needed: the question would only cost time)
      if (e.mass[j] > 0.1 * e.mass[k] && e.mass[j] > 5e-4 * total) besideNeed = Math.max(besideNeed, needed(e, d, j));
    }
    const lneed = Math.log(need + 0.002);
    x[0] = lneed;
    x[1] = clip(Math.log((need + 0.002) / (besideNeed + 0.002)), -3, 4);
    x[2] = clip(Math.log(e.rose[k] + 0.05), -3, 3);
    const early = o.early[d];
    const upEarly = early ? lobes(tk, early.v, 0) : 0;
    const growth = Math.log((e.up[k] + 0.02 * e.level[k] + 1e-12) / (upEarly + 0.02 * e.level[k] + 1e-12));
    x[3] = clip(growth, 0, 3);
    x[4] = clip(-growth, 0, 3);
    x[5] = Math.log(e.mass[k] / total + 0.002);
    x[6] = Math.log(e.raw / (e.all + 1e-12) + 0.01);
    x[7] = Math.log(o.strength + 1);
    x[8] = clip(Math.log((o.strength + 1) / (o.usual + 1)), -1, 3);
    // how much of each partial is new, each partial counting as the template has it
    let part = 0;
    // the strong partials the key must show if it was struck: is one of them missing from what is new?
    let strongest = 0;
    for (let p = 0; p < tk.np; p++) if (tk.share[p] > strongest) strongest = tk.share[p];
    let gap = 0;
    let gapSum = 0;
    let gapN = 0;
    let topNew = 0;
    let contrast = 0;
    let contrastN = 0;
    let ownC = 0;
    let ownG = 0;
    let ownN = 0;
    let visible = 0;
    let ownVisible = 0;
    let ownShare = 0;
    let spike = 0; // what the key's comb gathers of one unit of its own sound
    let noiseThere = 0;
    for (let p = 0; p < tk.np; p++) {
      let r = 0;
      let a = 0;
      let f = 0;
      let s2 = 0;
      let seen = 0; // how far this partial can be believed
      for (let q = tk.start[p]; q < tk.start[p + 1]; q++) {
        const u = tk.weight[q];
        r += u * e.v[tk.band[q]];
        a += u * st.hist[e.A + tk.band[q]];
        s2 += u * u;
        f += u * st.floor[tk.band[q]];
        seen += u * e.w[tk.band[q]];
      }
      visible += tk.share[p] * seen;
      spike += tk.share[p] * tk.share[p] * s2;
      noiseThere += tk.share[p] * f;
      if (t.keys.length === 1 || !sharedPartial(st, t, k, tk.hz[p])) {
        ownVisible += tk.share[p] * seen;
        ownShare += tk.share[p];
      }
      part += tk.share[p] * (r / (a + 1e-12));
      const should = e.mass[k] * tk.share[p] + 0.02 * total;
      const g = clip(Math.log((r / s2 + 0.02 * total) / should), -3, 1) * seen;
      if (tk.number[p] <= 8 && tk.share[p] >= 0.05 * strongest) {
        // Does the partial stand out against the places a semitone to either side? And could another key of the target
        // have made it? Only what a key alone can make tells it from a key that was left out.
        const beside2 = Math.max(partialOf(st, k - 1, tk.number[p], e.v), partialOf(st, k + 1, tk.number[p], e.v));
        const c = clip(Math.log((r + 1e-3 * total) / (beside2 + 1e-3 * total)), -3, 3) * seen;
        const u = Math.sqrt(tk.share[p]);
        contrast += u * c;
        contrastN += u;
        if (!sharedPartial(st, t, k, tk.hz[p])) {
          ownC += u * c;
          ownG += u * g;
          ownN += u;
        }
      }
      if (tk.share[p] < 0.2 * strongest || gapN >= 5) continue;
      if (g < gap) gap = g;
      gapSum += g;
      gapN++;
      topNew += (r / (a + 1e-12) - topNew) / gapN;
    }
    x[9] = part;
    x[26] = gap;
    x[27] = gapN ? gapSum / gapN : 0;
    x[30] = topNew;
    x[31] = contrastN ? contrast / contrastN : 0;
    x[32] = ownN ? ownC / ownN : 0;
    x[33] = ownN ? ownG / ownN : 0;
    x[34] = contrastN ? ownN / contrastN : 0;
    let others = 0;
    for (const m of t.keys) if (m !== k) others += e.mass[m];
    const strike = (t.keys.length > 1 ? others / (t.keys.length - 1) + 1e-3 * total : total) * spike;
    x[39] = visible;
    x[40] = ownShare > 0 ? ownVisible / ownShare : 0;
    x[41] = clip(Math.log((strike + 1e-12) / (e.level[k] / (e.kept[k] + 1e-12) + 1e-12)), -4, 4);
    x[42] = clip(Math.log((strike + 1e-12) / (FLOOR_SIZE * noiseThere + 1e-12)), -3, 5);
    x[43] = clip(Math.log((e.up[k] + 0.02 * strike + 1e-12) / (strike + 1e-12)), -4, 3);
    x[10] = clip(Math.log(((e.salience ? e.salience[k] : 0) + 1e-3 * total) / (beside + 1e-3 * total)), -3, 3);
    // the short window: did the key's bands step up, and with what new sound, at the strike itself?
    const hp = o.hop;
    const { nb, cap, fresh, hist, count: frames } = st0;
    if (frames - 1 >= hp + 2 && hp - 6 >= frames - cap && hp >= 6) {
      const t0 = template(st0, k);
      freshOf.fill(0);
      for (let i = 0; i < 8; i++) rowOf[i] = (Math.max(0, i < 3 ? lastWhole(st0, hp - 5 + i) : hp - 5 + i) % cap) * nb;
      const rowBefore = (Math.max(0, lastWhole(st0, hp - 3)) % cap) * nb;
      const rowAfter = (Math.min(frames - 1, nextWhole(st0, hp + 2)) % cap) * nb;
      let before = 0;
      let after = 0;
      for (let p = 0; p < t0.np; p++) {
        for (let q = t0.start[p]; q < t0.start[p + 1]; q++) {
          const w = t0.share[p] * t0.weight[q];
          const b = t0.band[q];
          for (let i = 0; i < 8; i++) freshOf[i] += w * fresh[rowOf[i] + b];
          before += w * hist[rowBefore + b];
          after += w * hist[rowAfter + b];
        }
      }
      const base = (freshOf[0] + freshOf[1] + freshOf[2]) / 3;
      let at = 3;
      for (let i = 4; i < 8; i++) if (freshOf[i] > freshOf[at]) at = i;
      const row = ((hp - 5 + at) % cap) * nb;
      let whole = 0;
      let mine = 0;
      own.fill(0, 0, nb);
      for (let q = 0; q < t0.band.length; q++) own[t0.band[q]] = 1;
      for (let b = 0; b < nb; b++) {
        whole += fresh[row + b];
        if (own[b]) mine += fresh[row + b];
      }
      x[11] = clip(Math.log((after + 1e-12) / (before + 1e-12)), -1, 4);
      x[12] = clip(Math.log(freshOf[at] / (before + 1e-12) + 0.02), -4, 3);
      x[13] = clip(Math.log((freshOf[at] + 1e-12) / (base + 1e-12)), -1, 4);
      x[14] = mine / (whole + 1e-12);
      let usual = 0;
      let n = 0;
      for (let i = hp - 3; i >= Math.max(0, hp - 3 - USUAL_HOPS) && i > frames - cap; i--) {
        if (lastWhole(st0, i) !== i) continue;
        const r0 = (i % cap) * nb;
        for (let p = 0; p < t0.np; p++) {
          const sh = t0.share[p];
          for (let q = t0.start[p]; q < t0.start[p + 1]; q++) usual += sh * t0.weight[q] * fresh[r0 + t0.band[q]];
        }
        n++;
      }
      x[28] = clip(Math.log((freshOf[at] + 1e-9) / (usual / (n || 1) + 1e-9)), -1, 4);
      x[29] = Math.abs(at - 5) / 3;
      // how much of the rise came in that one frame: a string that is struck starts at once, one that beats swells
      x[35] = clip(Math.log((freshOf[at] + 1e-9) / (Math.max(0, after - before) + 0.05 * after + 1e-9)), -3, 2);
    }
    // other strikes less than a window away
    let wake = 0;
    let shadow = 0;
    for (const y of onsets) {
      if (y.n < o.n && y.n > o.n - st.N) wake = Math.max(wake, y.strength / (o.strength + 1e-9));
      else if (y.n > o.n && y.n < o.n + st.N) shadow = Math.max(shadow, y.strength / (o.strength + 1e-9));
    }
    x[15] = Math.min(4, Math.log(1 + wake));
    x[16] = Math.min(4, Math.log(1 + shadow));
    const reg = (LOW + k - 60) / 24;
    x[17] = reg;
    x[18] = reg * reg;
    x[19] = e.noise / total;
    x[20] = clip(e.left / total, 0, 3);
    x[21] = Math.log(strangers(e, t, now) / total + 0.02);
    const covered = t.covered[t.keys.indexOf(k)] ? 1 : 0;
    x[22] = covered;
    x[23] = covered * lneed;
    const single = t.keys.length === 1 ? 1 : 0;
    x[24] = single;
    x[25] = single * lneed;
    x[36] = Math.log(t.keys.length);
    // How loud is the key after the strike, and how loud was it just before, against its loudest in the time before? A
    // partial of a ringing key beats: it fades, and comes back in a tenth of a second to where it had been.
    const beforeRow = beforeIndex(st, o.n);
    let loud = 0;
    const oldest = Math.max(0, beforeRow - LOOK_BACK / (hopSeconds * st.every), st.count - st.cap);
    for (let i = beforeRow - 2; i > oldest; i -= st.every === 1 ? 4 : 2) {
      const l = lobes(tk, st.hist, (i % st.cap) * st.nb);
      if (l > loud) loud = l;
    }
    x[37] = clip(Math.log((e.level[k] + 1e-9) / (loud + 1e-9)), -3, 3);
    x[38] = clip(Math.log(((e.level[k] + 1e-9) / (e.kept[k] + 1e-9)) / (loud + 1e-9)), -4, 1);
    return x;
  }

  // The judgement of strike o on stage d that covers the keys of t, made now if it can be made (null when the full
  // window after the strike is not there yet, or the strike is too old). What was new 0.7 of a window after the
  // strike is kept beside it.
  function evaluation(o, d, t, now) {
    const st = stages[d];
    if (!o.early[d]) o.early[d] = rise(st, o, EARLY_AT);
    let e = o.ev[d];
    if (!mixed(o, d, t)) {
      if (afterIndex(st, o.n, 1) >= st.count || gone(o, d)) return null;
      // Who else could have made the partials of a key: its neighbours, and the keys an octave and a twelfth above it,
      // are in the mix by name; the keys as far below a single key are too (under a chord they would stand in for any
      // of its keys, and come in only if they fit what is left).
      const { keys } = now;
      const forced = keys.length === 1 ? [keys[0] - 2, keys[0] + 2, keys[0] - 12, keys[0] - 19] : [];
      for (const k of keys) forced.push(k, k - 1, k + 1);
      for (const k of keys) for (const c of ABOVE) forced.push(k + c);
      forced.push(...now.also);
      for (const q of now.then.slice(0, STEPS_AHEAD)) forced.push(...q.keys);
      forced.push(...t.keys, ...(e ? e.forced : [])); // (judged without these keys before: once more, with both)
      e = o.ev[d] = evaluate(o, d, forced, now);
      e.forced = forced;
    }
    return e;
  }

  // Has the history of stage d lost the frames that strike o is judged by?
  function gone(o, d) {
    const oldest = stages[d].count - stages[d].cap;
    return afterIndex(stages[d], o.n, 1) < oldest + 1 || beforeIndex(stages[d], o.n) < oldest;
  }

  // A single key matched clearly: its partial levels, as the decomposition found them, correct the template.
  function learn(k, hit, single) {
    const e = hit.o.ev[hit.d];
    if (!e || !e.list) return;
    const i = e.list.indexOf(k);
    if (i < 0 || e.pitched < 0.4 * e.total || e.mass[k] < (single ? 0.5 : 0.1) * e.pitched) return;
    const t = e.atoms[i];
    const fit = e.fit.subarray(i * PARTIALS, (i + 1) * PARTIALS);
    const rate = Math.max(0.25, 1 / (1 + keySeen[k])) * (single ? 1 : 0.5);
    let kept = 0; // the share of the partials this stage sees stays what it was
    for (let p = 0; p < t.np; p++) kept += keyAmp[k * PARTIALS + t.number[p] - 1];
    let said = 0;
    const data = new Float32Array(t.np); // what the data alone said
    for (let p = 0; p < t.np; p++) {
      data[p] = Math.max(0, fit[p] * (1 + TRUST) - TRUST * t.share[p]);
      said += data[p];
    }
    if (!(said > 0)) return;
    for (let p = 0; p < t.np; p++) {
      const at = k * PARTIALS + t.number[p] - 1;
      keyAmp[at] += rate * ((data[p] / said) * kept - keyAmp[at]);
    }
    keySeen[k]++;
    keyVersion[k]++;
  }

  // Does key k still sound a while after strike o (short window)? At the share `least` of its first level, from `since` s after it on.
  function rings(o, k, least = RINGS, since = RING_AT) {
    const from = Math.max(0, Math.floor(o.n / HOP), st0.count - st0.cap);
    const frame = (after) => Math.min(st0.count - 1, Math.max(from, Math.round((o.n + after * fa) / HOP) - 1));
    const level = (f) => lobes(template(st0, k), st0.hist, (f % st0.cap) * st0.nb);
    let peak = 0;
    for (let f = from; f <= Math.min(from + 5, st0.count - 1); f++) peak = Math.max(peak, level(f));
    for (let f = frame(since); f <= frame(RING_AT); f++) if (!(level(f) >= least * peak)) return false;
    return true;
  }

  /**
   * What strike o says about every key of target t on stage d (1: the middle window, 2: the long one), while the committee waits
   * for target `now`: the log-odds that it was struck, and that it was struck given that some key of the target was; null when it
   * is too early or too late to say. The key that got least of what is new is asked about first, and if one has less than `least`,
   * the others are not asked about: an empty list says that.
   */
  function odds(o, d, t, now, least = -Infinity) {
    const e = evaluation(o, d, t, now);
    if (!e) return null;
    const said = [];
    for (const i of [...t.keys.keys()].sort((a, b) => e.mass[t.keys[a]] - e.mass[t.keys[b]])) {
      const k = t.keys[i];
      const [struck, among] = e.total > 0 ? weigh(NET[d], evidence(o, d, e, k, t, now)) : [-9, -9];
      if (struck < least) return [];
      said[i] = { struck, among, level: e.level[k] };
    }
    return said;
  }
  // Is the mix that `odds` needs there already?
  const mixed = (o, d, t) => o.ev[d] !== null && t.keys.every((k) => o.ev[d].has[k]);
  // The key with the name of key k, in any octave, that got most of what was new at strike o; -1 if none got anything.
  function octaveOf(o, k) {
    const e = o.ev[2] || o.ev[1];
    let best = -1;
    for (let j = k % 12; e && j < KEYS; j += 12) if (e.mass[j] > (best < 0 ? 0 : e.mass[best])) best = j;
    return best;
  }
  // The keys not asked for that got most of what was new at strike o, each with the odds that it was struck by itself, from the windows
  // in whose mix it is. (The mix of one window may well give the partials of a key to its neighbour.)
  function strangersAt(o, t, now, many) {
    const e = o.ev[2] || o.ev[1];
    if (!e || !(e.total > 0)) return [];
    const keys = e.list.filter((k) => !t.keys.includes(k) && e.mass[k] >= 0.02 * e.total).sort((a, b) => e.mass[b] - e.mass[a]);
    return keys.slice(0, many).map((k) => {
      const lone = { keys: [k], also: [], held: t.held, covered: [false] };
      const said = [1, 2].filter((d) => o.ev[d] && o.ev[d].total > 0 && o.ev[d].list.includes(k))
        .map((d) => weigh(NET[d], evidence(o, d, o.ev[d], k, lone, now))[0]);
      return { key: k, odds: (1.1 * said.reduce((sum, x) => sum + x, 0)) / said.length };
    });
  }

  return {
    HOP,
    strikeAt,
    odds,
    mixed,
    octaveOf,
    strangersAt,
    rings,
    levelNow,
    learn,
    /** Strike o was one of `keys`: where the piano lies is read off it as soon as the long window is in. */
    tune(o, keys) {
      if (o.told) borneOut(o.told);
      o.told = 0;
      if (o.tuned || o.strength < Math.max(CLEAR_ABS, CLEAR_REL * o.usual)) return;
      o.tuned = true;
      const those = telling(keys);
      if (those.keys.length) untuned.push({ o, ...those });
    },
    /** One hop further; returns the strike that was found, if any. */
    advance() {
      const row0 = spectrum(st0);
      spectrum(stages[1]);
      if (hops % stages[2].every === 0) spectrum(stages[2]);
      const found = novelty(row0);
      hops++;
      while (onsets.length && onsets[0].t < timeOf(front.made) - HISTORY + 0.3) onsets.shift();
      if (untuned.length) tuneLate();
      return found;
    },
    /** What was learned about the piano, small enough to keep: the tuning (null until two matches told it) and the keys. */
    learned() {
      const keys = [];
      for (let k = 0; k < KEYS; k++) {
        if (!keySeen[k]) continue;
        const amp = Array.from(keyAmp.subarray(k * PARTIALS, (k + 1) * PARTIALS), (x) => Math.round(x * 1e4) / 1e4);
        keys.push({ midi: k + LOW, seen: Math.min(1000, keySeen[k]), amp });
      }
      return { cents: told >= 1.9 ? tuning : null, keys };
    },
    /**
     * ... and the way back: `cents` of the whole piano, and keys as `learned` gives them. Both are a first guess: the first clear
     * strike says where the piano lies, and where that is elsewhere the keys are forgotten again.
     */
    recall(cents, keys) {
      tuning = clip(cents, -50, 50);
      tuneHist.fill(0);
      tuneHist[Math.min(20, Math.round((tuning + 50) / 5))] = TOLD_BEFORE;
      told = 0;
      forgetKeys();
      for (const key of keys) {
        const k = key && Number.isInteger(key.midi) ? key.midi - LOW : -1;
        if (k < 0 || k >= KEYS || !Array.isArray(key.amp) || key.amp.length !== PARTIALS) continue;
        if (!key.amp.every((a) => Number.isFinite(a) && a >= 0 && a <= 1)) continue;
        const sum = key.amp.reduce((all, a) => all + a, 0);
        const amp = key.amp.map((a) => a / sum);
        if (!(likeness(k, amp) >= ALIKE)) continue;
        keyAmp.set(amp, k * PARTIALS);
        keySeen[k] = Number.isFinite(key.seen) && key.seen > 0 ? Math.min(key.seen, 1000) : 1;
      }
      modelVersion++;
    },
    /** What seems to sound right now, strongest first: { midi, strength }. */
    sounding() {
      const st = stages[1];
      const notes = [];
      if (st.count === 0) return notes;
      const row = ((st.count - 1) % st.cap) * st.nb;
      const least = Math.max(FLOOR_ABS, FLOOR_REL * st.top);
      let best = 0;
      for (let k = 0; k < KEYS; k++) {
        const t = template(st, k);
        let sum = 0;
        let weakest = Infinity; // a key is heard by its first three partials: all must be there
        for (let p = 0; p < Math.min(3, t.np); p++) {
          let r = 0;
          for (let q = t.start[p]; q < t.start[p + 1]; q++) {
            const x = st.hist[row + t.band[q]];
            if (x > FLOOR_K * st.floor[t.band[q]] && x > least) r += t.weight[q] * x;
          }
          sum += r;
          if (r < weakest) weakest = r;
        }
        salience[k] = t.np ? Math.min(sum, 6 * weakest) : 0;
        if (salience[k] > best) best = salience[k];
      }
      for (let k = 1; best > 0 && k < KEYS - 1; k++) {
        const s = salience[k];
        if (s <= 0.3 * best || s < salience[k - 1] || s <= salience[k + 1]) continue;
        notes.push({ midi: k + LOW, strength: Math.round((s / best) * 100) / 100 });
      }
      return notes.sort((x, y) => y.strength - x.strength).slice(0, SHOWN);
    },
    reset() {
      for (const st of stages) {
        for (const list of [st.hist, st.floor, st.smooth, ...(st.fresh ? [st.fresh, st.p1r, st.p1i, st.p2r, st.p2i] : [])]) list.fill(0);
        [st.count, st.heard, st.top] = [0, 0, 0];
      }
      lg.fill(0);
      nov.fill(0);
      onsets.length = 0;
      [novUsual, lastPeakHop, hops, steady, untuned] = [0, -100, 0, 0, []];
    },
  };
}
// ================================================================================================= member 2: partials
// Two bands of short frames (93 ms; 186 ms for the low keys). The NEW ENERGY of every bin is what the sound one frame-length ago,
// turned on and faded, does not explain. Per strike and key: how much of it lies on the key's partials, how much of that the other
// keys asked for (and the noise) explain, how well the peaks sit, which new peak stays unexplained; a weighted sum of these is
// the evidence, and the four keys next to it are weighed the same way.

// ---- analysis
const FRAME = 1024; // frame of the main band, in its samples: 85 ms at 12 kHz, 93 ms at 11.025 kHz
const STEP = 128; // an eighth of a frame
const FRAME2 = 512; // frame of the bass band (a quarter of the rate: twice as long)
const STEP2 = 64;
const FRAME3 = 512; // frame for finding strikes: 43 to 46 ms
const STEP3 = 64; // ... every 5 to 6 ms
const SPLIT = 64; // keys below E4 are weighed in both bands ...
const BOTH = [0.7, 0.5, 0.3]; // ... and this is how the two weights of evidence add up (they err largely independently)
const LAG = 8; // frames back to the frame that ended where the present one begins (both bands)
const ROT = 4; // frames over which the phase rotation of a bin is measured
const YOUNG = 0.9; // a bin that had less than this share of its power half a frame earlier is still coming up
const RING = 128; // frames of spectra kept (1.4 s)
const CRING = 16; // frames of complex spectra kept
const QUICK = 0.15; // weight of the newest frame in the averages the noise is read from
const CREEP = 3; // dB a second by which the noise floor may rise
const CLEAN = 3; // times the noise is taken off the new energy
const NOTHING = 1e-12; // mean square (-120 dB of full scale) below which a frame is digital silence, ...
const SETTLED = 24; // ... and frames after it, all full of sound, before the noise is read again
const UNKNOWN = 1e9; // (stands for a least level that was not measured yet)
const HUSH = 0.12; // times the noise is added to a level before its rise is taken
const TOPS = 10; // peaks of new energy kept per frame
const F_MIN = 60; // Hz: nothing below is used (microphones cut it)

// ---- finding strikes
const RISE = 3; // frames over which the level of a bin must rise
const RISE_FROM = 1e-6; // ... from at least this share (60 dB) of the loudest of the last two seconds
const PICK = 0.05; // dB: the mean rise over all bins stands this much above its mean over the last tenth of a second
const APART = 0.03; // s between two strikes that can be told apart
const STRIKE = [3.2, 3.44, 1.47]; // weight of evidence that it was a strike: a ln(rise above the mean) - b ln(mean + 0.1 dB) - c
const LATE = 0.005; // s by which the middle of the frame with the steepest rise lies behind the strike

// ---- partials
const H = 8; // partials judged per key
const M = 24; // partials of another key that may lie on them
const TC = 22; // cents a partial may lie from its place
const RES = 0.25; // bins: ... and how well a peak's place is known among others
const SHARED = 1.6; // bins: partials of two keys closer than this cannot be told apart
const SHARED_C = 0.016; // ... nor closer than 28 cents
const FADE = 0.1; // share of what was there before that may come as new without a strike (beats, dampers)
const FIRST = -1; // frames looked at around the one that begins at the strike
const LAST = 5;
const HIDES = 1; // doubt in a strike below which the frames of the one before it end where it begins
const SOON = 1; // ... the first of them after which a decision is tried

// ---- what else may bring new energy, and the tuning
const STIR = 0.5; // against a strike speaks this much for every dB by which it is weaker ...
const WEAKER = 9; // ... than the last strike of the same key less 9 dB
const MUCH_WEAKER = 20; // ... or than the loudest strike before it less 20 dB
const SINK = 3; // dB a second by which a strike's sound falls, at least
const TUNED = 3; // sure strikes after which the tuning counts as measured; until then it is guessed blindly:
const GRID = 0.5; // how sharply the peaks of the last strikes must agree about it (1 = all the same) for that,
const FORGET = 0.7; // ... what the strikes before said counting this much less at every new one,
const TONE = 30; // ... and a peak standing this many times above what is around it, as the partial of a string does
const STRIKES = 4; // so many strikes in a row overrule a tuning that was measured or came with a profile,
const ELSEWHERE = 18; // ... when they lie this many cents from it
const CLEAR_GRID = 0.7; // ... and agree this sharply

// How strong each partial of a struck key usually is against its strongest one, in dB (medians over the strikes of the
// development recordings and pianos whose partials nobody else shared), for the keys 33, 39 ... 87; rows: partials 1 to 10.
const LEVEL_KEYS = [33, 39, 45, 51, 57, 63, 69, 75, 81, 87];
const LEVELS = [
  [-45, -10, -7, -5, 0, 0, 0, 0, 0, 0],
  [-4, -1, -1, 0, -2, -7, -17, -21, -25, -24],
  [-13, -7, -8, -12, -15, -15, -23, -30, -32, -32],
  [-18, -15, -13, -15, -17, -19, -24, -34, -38, -41],
  [-11, -22, -20, -16, -19, -24, -29, -36, -45, -48],
  [-16, -15, -14, -19, -24, -27, -35, -45, -48, -51],
  [-10, -13, -16, -18, -20, -27, -40, -47, -51, -54],
  [-31, -31, -29, -26, -31, -39, -43, -50, -54, -57],
  [-23, -22, -22, -27, -31, -43, -46, -50, -54, -57],
  [-12, -18, -21, -29, -32, -45, -48, -52, -56, -60],
];

// The weights of the evidence, fitted by logistic regression to 83 000 strikes and non-strikes: three values per row, for the keys
// named in `knots` (a straight line between them), one row per partial 1 to 8.
//   level   how strong the new energy on the partial is, per 10 dB over 30 dB below the strongest new peak
//   excess  how far it stands above what the other keys and the noise around it explain, per 10 dB
//   own     that no other key asked for has a partial there
//   off     how far the peak lies from its place, per 20 cents
//   gain    how far the new energy stands above what sounded there before, per 10 dB
//   others  how strong the strongest other key asked for is, lead: the key's strongest partial against it, per 10 dB
//   fresh   the strongest new peak against the loudest one before the strike, per 10 dB
//   rest    the strongest new peak nobody explains, per 10 dB over -20 dB, rival: over -8 dB, per 8 dB
const WEIGHTS = {
  main: {
    knots: [42, 60, 78],
    base: [3.91, 1.97, -0.27],
    level: [
      [0.21, 0.47, 0.99], [0.43, 0.33, -0.01], [0.18, 0.21, 0.03], [-0.05, 0.41, -0.23],
      [0.04, 0.33, 0.01], [0.08, 0.07, -0.01], [0.22, 0.36, -0.1], [0.23, -0.31, 0.01],
    ],
    excess: [
      [0.08, 0.17, -0.09], [-0.06, 0.09, 0.09], [0.07, 0.05, 0.05], [0.28, 0, 0.28],
      [0.11, -0.07, 0.33], [-0.02, -0.01, 0.02], [0.1, 0.09, 0.12], [0.05, -0.02, 0.34],
    ],
    own: [
      [0.06, 0.49, 0.03], [-0.27, 0.26, -0.06], [-0.21, 0.05, -0.15], [-0.41, -0.22, -0.11],
      [0.14, -0.42, 0.05], [-0.53, -0.25, -0.22], [-0.34, 0.12, 0.44], [-0.66, -0.18, 0.37],
    ],
    off: [
      [0.11, -0.08, 0.27], [-0.06, -0.13, -0.24], [-0.31, -0.34, -0.43], [-0.3, -0.4, -0.47],
      [-0.21, -0.84, -0.66], [-0.16, -0.27, -0.37], [-0.58, -0.76, -0.5], [-0.15, -0.36, -0.11],
    ],
    gain: [
      [0.39, -0.01, -0.16], [0.11, -0.05, 0.03], [0.11, -0.12, 0.08], [-0.06, -0.3, 0.21],
      [0.22, -0.09, 0.28], [0.01, -0.11, 0.17], [0.05, 0.1, 0], [-0.18, 0.14, -0.11],
    ],
    others: [-0.23, 0.16, 1.07],
    lead: [-0.13, 0.09, 1.48],
    fresh: [0.01, -0.07, 0.13],
    rest: [-0.27, -0.66, -0.6],
    rival: [-0.45, -1.19, -1.78],
  },
  bass: {
    knots: [36, 48, 60],
    base: [1.71, 2.08, 0.28],
    level: [
      [0.44, 0.43, 0.76], [0.24, 0.36, 0.48], [0.2, 0.17, 0.32], [-0.01, 0.28, 0.2],
      [0.14, 0.11, 0.32], [0.04, 0.18, -0.05], [0.14, 0.45, 0.11], [0.19, 0.01, -0.01],
    ],
    excess: [
      [0.21, 0.17, 0.05], [0.03, 0.13, 0.09], [0.19, 0.14, 0.08], [0.17, 0.02, 0.04],
      [0.23, -0.1, 0.16], [-0.05, 0.1, -0.03], [0.04, 0.03, -0.05], [0.11, -0.17, -0.07],
    ],
    own: [
      [0.19, -0.1, 0.26], [-0.36, -0.26, 0.27], [-0.14, -0.17, -0.06], [-0.26, -0.17, -0.01],
      [0, -0.23, -0.1], [-0.27, -0.31, -0.09], [-0.06, -0.12, -0.02], [-0.3, -0.15, -0.02],
    ],
    off: [
      [0.16, 0.02, -0.17], [-0.13, -0.06, -0.21], [0.03, -0.16, -0.45], [-0.14, -0.34, -0.29],
      [-0.13, -0.51, -0.3], [-0.05, -0.3, -0.13], [-0.21, -0.53, -0.08], [-0.16, -0.26, -0.02],
    ],
    gain: [
      [0.18, 0.03, -0.3], [0.2, -0.14, -0.19], [0.16, -0.06, -0.1], [0.18, -0.28, -0.08],
      [0.16, 0.02, 0.12], [0.04, -0.17, -0.02], [0.14, -0.03, 0.05], [-0.21, 0.1, 0],
    ],
    others: [-0.02, -0.09, 0.53],
    lead: [-0.03, 0.12, 0.39],
    fresh: [0.03, 0.31, 0.16],
    rest: [-0.24, -0.29, -0.7],
    rival: [-0.15, -0.49, -0.86],
  },
};

// A Hamming-windowed sinc that cuts at 1 / (2 d) of the sampling rate, for decimating by d.
function lowpass(taps, d) {
  const h = new Float32Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = (Math.PI * (i - (taps - 1) / 2)) / d;
    h[i] = (x === 0 ? 1 : Math.sin(x) / x) * (taps > 1 ? 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)) : 1);
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return h;
}

const dB = (x) => 4.342944819 * Math.log(x + 1e-30);

// The value at x of the line through the points (xs, ys), level beyond its ends.
function along(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) if (x <= xs[i]) return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i] - xs[i - 1]);
  return ys[ys.length - 1];
}

function createPartials(front, moved) {
  const { rate: fd, sound, timeOf } = front;

  const TAPS2 = 65; // the low-pass in front of the bass band
  const fir2 = lowpass(TAPS2, 4);

  const SLOTS = 16; // frames for which what was measured at a key's partials is remembered
  const FIELDS = 4; // new energy, energy before, new energy around, cents off
  function makeBand(index, n, hop, rate, top) {
    const bins = n / 2 + 1;
    const binHz = rate / n;
    return {
      index,
      n,
      bins,
      binHz,
      creep: 10 ** ((CREEP / 10) * (hop / rate)),
      top,
      lo: 5,
      hi: Math.min(n / 2 - 7, Math.floor(top / binHz) + 14),
      frames: 0,
      full: 0, // frames since there was digital silence, or sound was lost
      whole: new Int32Array(RING), // the last frame up to this one that lost no sound
      against: new Int32Array(RING), // the frame that this one is held against, to see what is new
      Xr: new Float32Array(CRING * bins),
      Xi: new Float32Array(CRING * bins),
      Pw: new Float32Array(RING * bins), // power spectra
      Ew: new Float32Array(RING * bins), // new-energy spectra
      Sl: new Float64Array(RING * bins), // running sums of the logarithm of the new energy
      peak: new Float64Array(RING), // the strongest peak of new energy
      loud: new Float64Array(RING), // the strongest peak of power
      topF: new Float32Array(RING * TOPS), // the strongest peaks of new energy, strongest first: Hz
      topE: new Float32Array(RING * TOPS),
      smooth: new Float64Array(bins), // the new energy of a bin, averaged over some frames
      least: new Float64Array(bins), // ... and the least it was lately
      noise: new Float64Array(bins), // what noise alone brings
      stamp: new Int32Array(KEYS * SLOTS),
      seen: new Float32Array(KEYS * SLOTS * H * FIELDS),
      pairs: new Array(KEYS * KEYS).fill(null),
      tol: new Float32Array(KEYS * H), // Hz
    };
  }
  const main = makeBand(0, FRAME, STEP, fd, Math.min(5000, 0.46 * fd));
  const bass = makeBand(1, FRAME2, STEP2, fd / 4, Math.min(1200, 0.105 * fd));
  const bands = [main, bass];
  // The last samples of the bass band, written twice.
  const slow = { buf: new Float32Array(2 * FRAME2), at: 0, made: 0, fft: makeFft(FRAME2) };
  const bins3 = FRAME3 / 2 + 1;
  const lo3 = Math.max(2, Math.ceil(80 / (fd / FRAME3)));
  const hi3 = Math.min(bins3 - 3, Math.floor(Math.min(5000, 0.46 * fd) / (fd / FRAME3)));
  const fps3 = fd / STEP3;
  const P3 = new Float32Array(8 * bins3); // power spectra of the last short frames
  const smooth3 = new Float64Array(bins3); // the power of a bin averaged over some frames, the least it was, and the noise
  const least3 = new Float64Array(bins3);
  const noise3 = new Float64Array(bins3);
  const creep3 = 10 ** ((CREEP / 10) * (STEP3 / fd));
  const odf = new Float32Array(128); // mean rise of the level, frame by frame
  const tops = new Float64Array(8); // loudest bin in each of the last quarters of a second
  const near3 = Math.max(2, Math.round(APART * fps3));
  const avg3 = Math.max(4, Math.round(0.1 * fps3));

  // ---- what was learned about the piano (kept by reset)
  let tuning = 0; // cents the piano is off A = 440 as a whole
  let learned = 0; // sure strikes behind it
  const keyOff = new Float32Array(KEYS); // what each key is off beyond that
  const keyN = new Uint16Array(KEYS);

  // ---- every key's partials
  const kf = new Float64Array(KEYS); // nominal pitch, Hz
  const kB = new Float64Array(KEYS); // stiffness expected
  const pf = new Float64Array(KEYS * M); // where the partials lie, Hz
  const mu = new Float64Array(KEYS * M); // how strong they usually are against the strongest, energy
  const usable = [new Uint32Array(KEYS), new Uint32Array(KEYS)]; // which of the first H are used, per band
  for (let k = 0; k < KEYS; k++) {
    const midi = LOW + k;
    kf[k] = 440 * 2 ** ((midi - 69) / 12);
    kB[k] = stiffness(midi);
    let last = 0;
    for (let m = 0; m < M; m++) {
      last = m < LEVELS.length ? along(LEVEL_KEYS, LEVELS[m], midi) : last - 3;
      mu[k * M + m] = 10 ** (last / 10);
    }
  }
  function local(k, values, counts) {
    if (counts[k]) return values[k];
    let sum = 0;
    let weight = 0;
    for (let d = -5; d <= 5; d++) {
      if (k + d < 0 || k + d >= KEYS || !counts[k + d]) continue;
      sum += values[k + d] / (1 + Math.abs(d));
      weight += 1 / (1 + Math.abs(d));
    }
    return weight ? (0.7 * sum) / weight : 0;
  }
  function tune() {
    for (const band of bands) {
      band.pairs.fill(null);
      band.stamp.fill(-1);
      usable[band.index].fill(0);
    }
    for (let k = 0; k < KEYS; k++) {
      const f0 = kf[k] * 2 ** ((tuning + local(k, keyOff, keyN)) / 1200);
      const B = kB[k];
      for (let m = 0; m < M; m++) {
        const n = m + 1;
        const f = n * f0 * Math.sqrt((1 + B * n * n) / (1 + B));
        pf[k * M + m] = f;
        if (m >= H) continue;
        for (const band of bands) {
          const cents = Math.hypot(TC, (RES * 1731 * band.binHz) / f) + Math.min(30, 520 * B * n * n);
          band.tol[k * H + m] = f * cents * 5.776e-4;
          if (f > F_MIN && f < band.top) usable[band.index][k] |= 1 << m;
        }
      }
    }
  }
  tune();

  // What a partial of key x puts at the first partials of key q in a band's frames: { hit: partials of q that lie on
  // one of x, list: [partial of q, partial of x, share of its energy ...] }.
  function pair(band, q, x) {
    let p = band.pairs[q * KEYS + x];
    if (p) return p;
    let hit = 0;
    const list = [];
    for (let n = 0; n < H; n++) {
      const f = pf[q * M + n];
      const reach = Math.max(SHARED * band.binHz, SHARED_C * f);
      for (let m = 0; m < M; m++) {
        const d = Math.abs(pf[x * M + m] - f);
        if (d <= reach) hit |= 1 << n;
        const a = d / band.binHz;
        if (a < 3) list.push(n, m, Math.cos((a * Math.PI) / 6) ** 6);
      }
    }
    p = { hit, list };
    band.pairs[q * KEYS + x] = p;
    return p;
  }

  let [short3, full3, lastPick] = [0, 0, -100]; // short frames so far, those since digital silence, the last one that was a strike
  let onsets = []; // the strikes found of late
  let struckAt = []; // when each key was last matched ...
  let struckWith = []; // ... and the strongest peak of new energy then

  // The noise floor from the least level of every bin: the geometric mean over the bins around, so that single tones that
  // never stop ringing do not count as noise; times two, because the least is less than the mean.
  const running = new Float64Array(FRAME / 2 + 2);
  function floorOf(least, floor, lo, hi, reach) {
    if (least[lo] === UNKNOWN) return; // (nothing was heard yet: no noise)
    running[lo] = 0;
    for (let b = lo; b <= hi; b++) running[b + 1] = running[b] + Math.log(least[b] + 1e-30);
    for (let b = lo; b <= hi; b++) {
      const from = Math.max(lo, b - reach);
      const to = Math.min(hi, b + reach) + 1;
      floor[b] = 2 * Math.exp((running[to] - running[from]) / (to - from));
    }
  }

  // The frame that frame j of a band is held against: the one that ends where it begins. Where sound was lost there, it is the last
  // whole one before that, or before a strike that the loss has cut short; -1 when there is none.
  function reference(band, j) {
    if (j < LAG) return -1;
    let f = band.whole[(j - LAG) & (RING - 1)];
    if (f === j - LAG) return f;
    for (const o of onsets) {
      const last = o.at[band.index] - LAG;
      if (last >= 0 && last < f && last + LAG > f) f = band.whole[last & (RING - 1)];
    }
    return f > j - RING ? f : -1;
  }

  // ---- one frame of a band: spectrum and new-energy spectrum
  function analyse(band, { re, im, energy }, lost) {
    const { bins, Xr, Xi, Pw, Ew, Sl, lo, hi, smooth, least, noise, whole } = band;
    const j = band.frames;
    const s = j & (RING - 1);
    const isWhole = lost <= LITTLE;
    const scale = isWhole ? 1 / (1 - lost) : 1;
    whole[s] = isWhole ? j : j > 0 ? whole[(j - 1) & (RING - 1)] : -1;
    // (Digital silence, of a microphone that starts or a gate, says nothing about the noise of the room.)
    band.full = isWhole && energy > NOTHING * band.n ? band.full + 1 : 0;
    const held = reference(band, j);
    band.against[s] = held;
    const known = isWhole && held >= 0; // whether it can be said what is new
    const heldRow = (held & (RING - 1)) * bins;
    // (Phases can be told ahead only from two frames that follow each other.)
    const steady = held === j - LAG && j >= LAG + ROT && whole[(held - ROT) & (RING - 1)] === held - ROT;
    const cur = (j & (CRING - 1)) * bins;
    const ref = ((j - LAG) & (CRING - 1)) * bins;
    const old = ((j - LAG - ROT) & (CRING - 1)) * bins;
    const pb = s * bins;
    let peak = 0;
    let loud = 0;
    let sum = 0;
    for (let b = 0; b < bins; b++) {
      const zr = scale * re[b];
      const zi = scale * im[b];
      const p = zr * zr + zi * zi;
      Pw[pb + b] = p;
      let e = 0;
      if (known && b >= lo - 3 && b <= hi + 1) {
        const xr = Xr[ref + b];
        const xi = Xi[ref + b];
        const yr = Xr[old + b];
        const yi = Xi[old + b];
        const before = steady ? xr * xr + xi * xi : Pw[heldRow + b];
        if (!steady || yr * yr + yi * yi < YOUNG * before) {
          // The bin was still coming up one frame-length ago (a strike was filling the frame): its phase is the
          // same tone's, so what is new is what the magnitude gained.
          const gain = Math.sqrt(p) - Math.sqrt(before);
          e = gain > 0 ? gain * gain : 0;
        } else {
          // The frame one frame-length back, turned on by the rotation it showed over the half frame before it, twice.
          const cr = xr * yr + xi * yi;
          const ci = xi * yr - xr * yi;
          const m2 = cr * cr + ci * ci;
          let fr = 0;
          let fi = 0;
          if (m2 > 1e-30) {
            const rr = (cr * cr - ci * ci) / m2;
            const ri = (2 * cr * ci) / m2;
            fr = xr * rr - xi * ri;
            fi = xr * ri + xi * rr;
          }
          // A string that decays or is damped keeps its phase and loses amplitude: the forecast times some g between
          // 0 and 1. New energy is what no such g explains.
          const f2 = fr * fr + fi * fi;
          const g = f2 > 0 ? Math.max(0, Math.min(1, (zr * fr + zi * fi) / f2)) : 0;
          const dr = zr - g * fr;
          const di = zi - g * fi;
          e = dr * dr + di * di;
        }
        if (p > loud) loud = p;
      }
      if (band.full > LAG) smooth[b] += QUICK * (e - smooth[b]);
      if (band.full > SETTLED) least[b] = Math.min(least[b] * band.creep, smooth[b]);
      Ew[pb + b] = Math.max(0, e - CLEAN * noise[b]);
      sum += Math.log(e + 1e-20);
      Sl[pb + b] = sum;
      Xr[cur + b] = zr;
      Xi[cur + b] = zi;
    }
    if (j % 8 === 0) floorOf(least, noise, lo - 3, hi + 1, 10);
    const { topF, topE, binHz } = band;
    const tb = s * TOPS;
    for (let i = 0; i < TOPS; i++) topE[tb + i] = 0;
    for (let b = lo; b <= hi; b++) {
      if (!(Ew[pb + b] > Ew[pb + b - 1] && Ew[pb + b] >= Ew[pb + b + 1])) continue;
      const e = Ew[pb + b - 1] + Ew[pb + b] + Ew[pb + b + 1];
      if (e > peak) peak = e;
      if (e <= topE[tb + TOPS - 1]) continue;
      let i = TOPS - 1;
      for (; i > 0 && topE[tb + i - 1] < e; i--) [topE[tb + i], topF[tb + i]] = [topE[tb + i - 1], topF[tb + i - 1]];
      topE[tb + i] = e;
      topF[tb + i] = (b + (Ew[pb + b + 1] - Ew[pb + b - 1]) / e) * binHz;
    }
    band.peak[s] = peak;
    band.loud[s] = 1.5 * loud;
    band.frames = j + 1;
  }

  // The new energy at the first H partials of key k in frame j of a band; returns where in band.seen it was put.
  function measure(band, k, j) {
    const slot = k * SLOTS + (j & (SLOTS - 1));
    const at = slot * H * FIELDS;
    if (band.stamp[slot] === j) return at;
    band.stamp[slot] = j;
    const { bins, binHz, Ew, Pw, Sl, seen, tol, lo } = band;
    const row = (j & (RING - 1)) * bins;
    const ref = (band.against[j & (RING - 1)] & (RING - 1)) * bins;
    const has = usable[band.index][k];
    for (let n = 0; n < H; n++) {
      const o = at + n * FIELDS;
      seen[o] = seen[o + 1] = seen[o + 2] = 0;
      seen[o + 3] = 99;
      if (!((has >> n) & 1)) continue;
      const f = pf[k * M + n];
      const t = tol[k * H + n];
      const b0 = Math.max(lo, Math.ceil((f - t) / binHz - 0.5));
      const b1 = Math.min(bins - 3, Math.floor((f + t) / binHz + 0.5));
      let best = 0;
      let bin = -1;
      for (let b = b0; b <= b1; b++) {
        const e = Ew[row + b];
        const a = Ew[row + b - 1];
        const c = Ew[row + b + 1];
        if (!(e > a && e >= c) || a + e + c <= best) continue;
        const la = Math.log(a + 1e-30);
        const lc = Math.log(c + 1e-30);
        const bend = la - 2 * Math.log(e) + lc;
        const place = (b + (bend < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (la - lc)) / bend)) : 0)) * binHz;
        if (Math.abs(place - f) > t) continue;
        best = a + e + c;
        bin = b;
        seen[o + 3] = (place / f - 1) * 1731;
      }
      const c0 = Math.round(f / binHz);
      const c = bin < 0 ? c0 : bin;
      seen[o] = best;
      seen[o + 1] = Pw[ref + c - 1] + Pw[ref + c] + Pw[ref + c + 1];
      const l0 = Math.max(3, c0 - 13);
      const l1 = Math.max(l0 + 1, c0 - 3);
      const h0 = c0 + 2;
      const h1 = Math.min(bins - 1, c0 + 12);
      seen[o + 2] = 3 * Math.exp((Sl[row + l1] - Sl[row + l0] + Sl[row + h1] - Sl[row + h0]) / (l1 - l0 + h1 - h0));
    }
    return at;
  }

  // ---- finding strikes: a frame of 512 samples every 64, the mean rise of the level over all bins (what rises in the
  // bins beside it does not count), its peaks (after SuperFlux: Boeck and Widmer 2013)
  function listen() {
    const j = short3++;
    const { re, im, energy } = front.spectrum(FRAME3);
    if (front.lost(FRAME3) > HARDLY) {
      // Where sound was lost everything stays as it was: what comes back behind it is not new.
      P3.copyWithin((j & 7) * bins3, ((j - 1) & 7) * bins3, (((j - 1) & 7) + 1) * bins3);
      [full3, odf[j & 127]] = [0, 0];
      return strikeBefore(j);
    }
    full3 = energy > NOTHING * FRAME3 ? full3 + 1 : 0;
    const quarter = Math.floor(j / (fps3 / 4));
    if (quarter !== Math.floor((j - 1) / (fps3 / 4))) tops[quarter & 7] = 0;
    let top = tops[quarter & 7];
    for (let b = lo3; b <= hi3; b++) top = Math.max(top, re[b] * re[b] + im[b] * im[b]);
    tops[quarter & 7] = top;
    for (let i = 0; i < 8; i++) top = Math.max(top, tops[i]);
    const floor = RISE_FROM * top + 1e-12;
    const row = (j & 7) * bins3;
    const old = ((j - RISE) & 7) * bins3;
    let sum = 0;
    for (let b = lo3 - 1; b <= hi3 + 1; b++) {
      const p = re[b] * re[b] + im[b] * im[b];
      if (full3 > LAG) smooth3[b] += QUICK * (p - smooth3[b]);
      if (full3 > SETTLED) least3[b] = Math.min(least3[b] * creep3, smooth3[b]);
      P3[row + b] = p;
    }
    if (j % 8 === 0) floorOf(least3, noise3, lo3 - 1, hi3 + 1, 8);
    for (let b = lo3; b <= hi3; b++) {
      const before = Math.max(P3[old + b - 1], P3[old + b], P3[old + b + 1]);
      const least = floor + HUSH * noise3[b];
      if (P3[row + b] > before) sum += Math.log((P3[row + b] + least) / (before + least));
    }
    odf[j & 127] = j > RISE ? (4.342944819 * sum) / (hi3 - lo3 + 1) : 0;
    return strikeBefore(j);
  }
  function strikeBefore(j) {
    const c = j - 2; // the frame that may be a peak: two later ones are known
    if (c < avg3) return null;
    const o = odf[c & 127];
    if (o <= meanBefore(c) + PICK) return null;
    for (let i = -2; i <= near3; i++) if (odf[(c - i) & 127] > o) return null;
    // (Two peaks as close as this are one strike: the higher one.)
    let instead = null;
    if (c - lastPick < near3) {
      const last = onsets[onsets.length - 1];
      if (!last) return null;
      instead = onsets.pop();
    }
    lastPick = c;
    const found = makeStrike(timeOf((c + 1) * STEP3 - FRAME3 / 2) - LATE, c);
    onsets.push(found);
    if (onsets.length > 60) onsets.shift();
    return { found, instead };
  }
  function meanBefore(c) {
    let mean = 0;
    for (let i = 1; i <= avg3; i++) mean += odf[(c - i) & 127] / avg3;
    return mean;
  }
  // A strike at time t, whose rise peaks at short frame c.
  function makeStrike(t, c) {
    const m = front.sampleAt(t) - 1;
    const mean = meanBefore(c);
    const over = Math.max(odf[(c - 1) & 127], odf[c & 127], odf[(c + 1) & 127]) - mean;
    return {
      t: Math.max(0, t),
      over, // dB: how far the rise stands above the mean of the moment before
      // the frame of each band that begins at the strike
      at: [Math.round((m + FRAME) / STEP) - 1, Math.round(((m + 1 + (TAPS2 - 1) / 2) / 4 - 1 + FRAME2) / STEP2) - 1],
      // How far this may be no strike at all, as weight of evidence: noise, a string's beats and a falling damper raise
      // the whole spectrum far less, against how restless it was before, than strikes do.
      doubt: clip(STRIKE[2] - STRIKE[0] * Math.log(Math.max(0.02, over)) + STRIKE[1] * Math.log(mean + 0.1), 0, 6),
      level: 0, // the strongest peak of new energy it brought
      known: new Map(), // evidence worked out so far: per context and key
    };
  }
  // The strike that another member of the committee found at time t.
  const strikeAt = (t) => makeStrike(t, Math.round((front.sampleAt(t + LATE) + FRAME3 / 2) / STEP3) - 1);

  // ---- evidence
  const raw = { frame: 0, off: 0, own: 0, max: 0, others: 0, rest: 0, tot: new Float64Array(H) };
  const fits = (band, x, f) => { // does a partial of key x lie at f Hz?
    const reach = Math.max(1.2 * band.binHz, SHARED_C * f);
    for (let m = Math.max(0, Math.floor(f / pf[x * M]) - 2), end = Math.min(M, m + 4); m < end; m++) {
      if (Math.abs(pf[x * M + m] - f) <= reach) return true;
    }
    return false;
  };
  /**
   * Measures key q in frames j0 to j1 of a band, given that the keys `others` may have been struck with it: picks the
   * frame that shows most new energy at the partials that are q's own, and works out there what the others put at each
   * of q's partials (their strength is read from the partials that are theirs alone).  Fills `raw`.
   */
  function survey(band, q, others, j0, j1) {
    const { seen } = band;
    const all = usable[band.index][q];
    let own = all;
    for (const x of others) own &= ~pair(band, q, x).hit;
    const look = own || all;
    let most = -1;
    let max = 0;
    for (let j = j0; j <= j1; j++) {
      max = Math.max(max, band.peak[j & (RING - 1)]);
      const at = measure(band, q, j);
      let sum = 0;
      for (let n = 0, o = at; n < H; n++, o += FIELDS) if ((look >> n) & 1) sum += Math.max(0, seen[o] - FADE * seen[o + 1]);
      if (sum > most) [most, raw.frame, raw.off] = [sum, j, at];
    }
    raw.own = own;
    raw.max = max;
    raw.others = 0;
    raw.tot.fill(1e-9 * max);
    raw.rest = 0;
    if (!(max > 0)) return false;
    // The strongest new peak that neither q nor the others explain.
    for (let i = (raw.frame & (RING - 1)) * TOPS, end = i + TOPS; i < end && band.topE[i] > 1e-4 * max; i++) {
      if (fits(band, q, band.topF[i]) || others.some((x) => fits(band, x, band.topF[i]))) continue;
      raw.rest = band.topE[i];
      break;
    }
    for (const x of others) {
      let mine = usable[band.index][x] & ~pair(band, x, q).hit;
      for (const y of others) if (y !== x) mine &= ~pair(band, x, y).hit;
      const at = measure(band, x, raw.frame);
      let s = 0;
      if (mine & 63) {
        let found = 0;
        let usual = 0;
        for (let n = 0; n < H; n++) {
          if (!((mine >> n) & 1)) continue;
          found += Math.max(1e-6 * max, seen[at + n * FIELDS]);
          usual += mu[x * M + n];
        }
        s = found / usual;
      } else {
        // Nothing of its own: at most what fits under everything that was found.
        s = Infinity;
        for (let n = 0, left = 4; n < H && left; n++) {
          if (!((usable[band.index][x] >> n) & 1)) continue;
          left--;
          s = Math.min(s, Math.max(1e-6 * max, seen[at + n * FIELDS]) / mu[x * M + n]);
        }
        if (s === Infinity) s = 0;
      }
      s = Math.min(s, 4 * max);
      raw.others = Math.max(raw.others, s);
      const { list } = pair(band, q, x);
      for (let i = 0; i < list.length; i += 3) raw.tot[list[i]] += s * mu[x * M + list[i + 1]] * list[i + 2];
    }
    return true;
  }

  /**
   * Weight of evidence (natural log of the odds, for even odds beforehand) that key q was struck in frames j0 to j1 of
   * a band, when the keys `others` may have been struck with it; -20 when nothing new was there.
   */
  function evidence(band, q, others, j0, j1) {
    if (!survey(band, q, others, j0, j1)) return -20;
    const { seen, loud } = band;
    const has = usable[band.index][q];
    const { off, own, max, tot } = raw;
    const W = band === main ? WEIGHTS.main : WEIGHTS.bass;
    const knots = W.knots;
    const midi = Math.max(knots[0], Math.min(knots[knots.length - 1], q + LOW));
    let i0 = 0;
    while (i0 + 2 < knots.length && midi > knots[i0 + 1]) i0++;
    const part = (midi - knots[i0]) / (knots[i0 + 1] - knots[i0]);
    const w = (row) => row[i0] + part * (row[i0 + 1] - row[i0]);
    const within = (x, least, most) => Math.max(least, Math.min(most, x));
    let score = w(W.base);
    let top = -60;
    for (let n = 0; n < H; n++) {
      if (!((has >> n) & 1)) continue;
      const o = off + n * FIELDS;
      const e = Math.max(-60, dB(Math.max(0, seen[o] - FADE * seen[o + 1]) / max));
      top = Math.max(top, e);
      const explained = Math.max(within(dB(tot[n] / max), -90, 10), within(dB(seen[o + 2] / max), -90, 10));
      const before = within(dB(seen[o + 1] / max), -60, 20);
      score += w(W.level[n]) * (e + 30) / 10
        + w(W.excess[n]) * within(e - explained, -20, 30) / 10
        + ((own >> n) & 1 ? w(W.own[n]) : 0)
        + w(W.off[n]) * (seen[o + 3] < 90 ? Math.abs(seen[o + 3]) : 30) / 20
        + w(W.gain[n]) * within(e - before, -30, 20) / 10;
    }
    const strongest = within(dB(raw.others / max), -60, 6);
    const rest = within(dB(raw.rest / max), -40, 0); // the strongest new peak nobody explains
    let ringing = 0;
    for (let i = j0 - FIRST - 1; i <= j0 - FIRST + 1; i++) ringing = Math.max(ringing, loud[band.against[i & (RING - 1)] & (RING - 1)]);
    return score + w(W.others) * strongest / 10 + w(W.lead) * within(top - strongest, -40, 40) / 10
      + w(W.fresh) * within(dB(max / Math.max(ringing, 1e-20)), -40, 30) / 10
      + w(W.rest) * (rest + 20) / 10 + w(W.rival) * Math.max(0, rest + 8) / 8;
  }

  /**
   * When key q came up, in seconds after the time of strike `o`: the middle of the first frame that holds a quarter of
   * the most new energy its own partials reach (a frame half filled by a tone has a quarter of its power).
   */
  function arrival(o, q, others) {
    let own = usable[0][q];
    for (const x of others) own &= ~pair(main, q, x).hit;
    own ||= usable[0][q];
    const begin = start(o, 0);
    const from = begin - 6;
    if (from < 0 || from - LAG <= main.frames - RING) return null;
    const sums = [];
    for (let j = from; j <= Math.min(begin + LAST, main.frames - 1); j++) {
      const at = measure(main, q, j);
      let sum = 0;
      for (let n = 0, p = at; n < H; n++, p += FIELDS) if ((own >> n) & 1) sum += Math.max(0, main.seen[p] - FADE * main.seen[p + 1]);
      sums.push(sum);
    }
    const quarter = Math.max(...sums) / 4;
    if (!(quarter > 0)) return null;
    const i = sums.findIndex((sum) => sum >= quarter);
    const part = i > 0 ? (quarter - sums[i - 1]) / (sums[i] - sums[i - 1]) : 1;
    return ((i - 1 + part - 6 + LAG / 2) * STEP) / fd;
  }

  const blend = (short, long) => BOTH[0] * short + BOTH[1] * long + BOTH[2];

  // The frame of a band with which begins what is looked at for strike `o`: the one that begins with the strike, or, when sound
  // was lost right after it, the first whole one behind that.
  function start(o, index) {
    const { whole, frames } = bands[index];
    let j = o.at[index];
    while (j >= 0 && j < frames && j > frames - RING && whole[j & (RING - 1)] !== j) j++;
    return j;
  }

  // What strike `o` says about key q among `others`: { s: evidence, lead: over the best neighbour, off: cents, wait: how
  // much is still to come (2: frames of the short window, 1: of the long one, 0: nothing) }, or null when too few frames
  // are in or none are left.  Keys below SPLIT are weighed with both windows, which err independently.
  function look(o, q, others) {
    const id = `${q}:${others}`;
    const known = o.known.get(id);
    const [begin, begin2] = [start(o, 0), start(o, 1)];
    const j0 = begin + FIRST;
    if ((known && known.wait === 0) || j0 - LAG <= main.frames - RING) return known ?? null;
    // Frames that reach beyond the next strike say nothing about this one.
    const next = onsets.find((x) => x.t > o.t + APART && x.doubt < HIDES);
    const m1 = next ? Math.max(begin + SOON, Math.min(begin + LAST, next.at[0] - LAG)) : begin + LAST;
    const b1 = next ? Math.min(begin2 + LAST, next.at[1] - LAG) : begin2 + LAST;
    const j1 = Math.min(m1, main.frames - 1);
    if (j1 < begin + SOON || j0 < LAG + ROT) return null;
    const long = q + LOW < SPLIT && begin2 + FIRST >= LAG + ROT && b1 >= begin2 + FIRST;
    const wait = j1 < m1 ? 2 : long && bass.frames - 1 < b1 ? 1 : 0;
    if (known && known.j1 === j1 && known.wait === wait) return known;
    const both = long && wait === 0;
    const weighBoth = (key) => {
      const s = evidence(main, key, others, j0, j1);
      return both ? blend(s, evidence(bass, key, others, begin2 + FIRST, b1)) : s;
    };
    let s = evidence(main, q, others, j0, j1);
    const { off: at, own, max } = raw;
    let sum = 0;
    let cents = 0;
    for (let n = 0; n < 5; n++) {
      const p = at + n * FIELDS;
      if (!((own >> n) & 1) || main.seen[p + 3] > 90 || main.seen[p] < 0.003 * max) continue;
      const weight = Math.sqrt(main.seen[p]);
      sum += weight;
      cents += weight * main.seen[p + 3];
    }
    if (both) s = blend(s, evidence(bass, q, others, begin2 + FIRST, b1));
    let lead = 9;
    if (s > -3) {
      for (const d of [-1, 1, -2, 2]) {
        const r = q + d;
        if (r >= 0 && r < KEYS && !others.includes(r)) lead = Math.min(lead, s - weighBoth(r));
      }
    }
    const found = { s, lead, off: sum > 0 ? cents / sum : null, j1, wait, max, covered: !own };
    o.known.set(id, found);
    return found;
  }

  // Before enough sure strikes have told how the piano is tuned: the peaks of new energy lie near a grid of semitones
  // whichever keys were struck; where that grid lies is read off as the direction of their mean on a circle of 100 cents.
  // What came first may have been claps or a voice: the last strikes count most, and where they do not agree, what was known
  // before holds.
  const grid = { x: 0, y: 0, w: 0, known: 0, against: 0, least: GRID };
  function guessTuning(o) {
    if (o.read || main.frames - 1 < o.at[0] + 2) return;
    o.read = true;
    if (o.doubt > 0 || o.at[0] + 2 <= main.frames - RING) return;
    const slot = (o.at[0] + 2) & (RING - 1);
    const at = slot * TOPS;
    const row = slot * main.bins;
    const { topF, topE, Sl } = main;
    for (const sum of ['x', 'y', 'w']) grid[sum] *= FORGET;
    for (let i = at; i < at + TOPS && topE[i] > 0.003 * topE[at]; i++) {
      if (topF[i] < 130 || topF[i] > 2100) continue;
      // Only what stands out like a tone counts: the peaks of a noise that sets in (a microphone switched on) say nothing.
      const c = Math.round(topF[i] / main.binHz);
      const from = Math.max(3, c - 13);
      const logs = Sl[row + c - 3] - Sl[row + from] + Sl[row + c + 12] - Sl[row + c + 2];
      if (topE[i] < TONE * 3 * Math.exp(logs / (c - 3 - from + 10))) continue;
      const angle = 2 * Math.PI * 12 * Math.log2(topF[i] / 440);
      const weight = Math.sqrt(topE[i] / topE[at]);
      grid.x += weight * Math.cos(angle);
      grid.y += weight * Math.sin(angle);
      grid.w += weight;
    }
    if (grid.w < 1) return;
    const agree = Math.hypot(grid.x, grid.y) / grid.w;
    // (a grid of semitones has the same place again 100 cents further: the one nearest to what is known is meant)
    const round = (cents) => ((((cents % 100) + 150) % 100) - 50);
    const guess = grid.known + round((Math.atan2(grid.y, grid.x) * 50) / Math.PI - grid.known);
    if (learned >= TUNED) {
      // Measured already, or known from a profile.  When strike after strike clearly lies elsewhere, this is another piano.
      const off = round(guess - tuning);
      grid.against = agree >= CLEAR_GRID && Math.abs(off) > ELSEWHERE ? grid.against + 1 : 0;
      if (grid.against < STRIKES) return;
      learned = grid.known = grid.against = 0;
      moved(guess);
      keyOff.fill(0);
      keyN.fill(0);
    }
    const cents = agree < grid.least ? grid.known : guess;
    if (Math.abs(cents - tuning) < 2) return;
    tuning = cents;
    tune();
    for (const other of onsets) other.known.clear();
  }

  // What still rings may stir: a beat or a falling damper brings new energy too, but far less than the strike before it
  // did.  Returns the weight of evidence for that against a strike of key q at o whose strongest new peak is `max`.
  function stir(o, q, max) {
    let against = 0;
    if (struckAt[q] !== undefined) against = STIR * Math.max(0, dB(struckWith[q] / max) - SINK * (o.t - struckAt[q]) - WEAKER);
    let top = -300;
    for (const p of onsets) if (p.t < o.t - APART && p.level) top = Math.max(top, (p.loud ??= dB(p.level)) - SINK * (o.t - p.t));
    return Math.max(against, STIR * Math.max(0, top - dB(max) - MUCH_WEAKER));
  }

  // What the keys that matched say about the tuning, and what they left ringing: each with the time of its strike and what `look`
  // said of it.
  function learn(picks) {
    let changed = false;
    for (const { key, t, seen: { s, lead, off, max } } of picks) {
      struckAt[key] = t;
      struckWith[key] = max;
      if (off === null || s < 1.5 || lead < 2) continue;
      const midi = key + LOW;
      if (midi >= 36 && midi <= 96) {
        learned++;
        tuning = Math.max(-60, Math.min(50, tuning + off / Math.min(learned + 1, 25)));
        grid.known = tuning;
      }
      keyOff[key] = Math.max(-30, Math.min(30, keyOff[key] + 0.25 * off));
      if (keyN[key] < 1000) keyN[key]++;
      changed = true;
    }
    if (changed) tune();
  }

  /** Was sound lost right after strike o, and is there another strike behind that? Then what is heard there belongs to that one. */
  function eclipsed(o) {
    const begin = start(o, 0);
    return begin > o.at[0] + 1 && onsets.some((x) => x.t > o.t + APART && x.at[0] <= begin + LAST);
  }

  /** How much of strike o is still to come: 3: everything, 2: frames of the short window, 1: of the long one (`low` keys), 0: nothing. */
  function wait(o, low) {
    const begin = start(o, 0);
    if (main.frames - 1 < begin + SOON) return 3;
    if (main.frames - 1 < begin + LAST) return 2;
    return low && bass.frames - 1 < start(o, 1) + LAST ? 1 : 0;
  }

  return {
    wait,
    eclipsed,
    look,
    arrival,
    stir,
    strikeAt,
    learn,
    /** What was learned about the piano: how many cents it is off as a whole, or null while that is only a guess. */
    learned: () => ({ cents: learned >= 2 ? tuning : null }),
    /** The piano lies `cents` off, says an earlier session or the other member: a guess that only a `sharper` one of its own overrules. */
    recall(cents, sharper = true) {
      tuning = grid.known = cents;
      grid.least = sharper ? CLEAR_GRID : GRID;
      learned = grid.against = 0;
      keyOff.fill(0);
      keyN.fill(0);
      tune();
      for (const o of onsets) o.known.clear();
    },
    /** TICK samples further; returns the strike that was found, if any, and the one it takes the place of. */
    advance() {
      let news = null;
      for (let i = 4; i <= TICK; i += 4) {
        const newest = ((front.at - TICK + i - 1) & (KEPT - 1)) + KEPT;
        let z = 0;
        for (let t = 0; t < TAPS2; t++) z += fir2[t] * sound[newest - t];
        slow.buf[slow.at] = z;
        slow.buf[slow.at + FRAME2] = z;
        slow.at = (slow.at + 1) & (FRAME2 - 1);
        if (++slow.made % STEP2 !== 0) continue;
        slow.fft.energy = slow.fft.run(slow.buf, slow.at);
        analyse(bass, slow.fft, front.lost(4 * FRAME2));
      }
      if (front.made % STEP3 === 0) news = listen();
      if (front.made % STEP === 0) {
        analyse(main, front.spectrum(FRAME), front.lost(FRAME));
        for (const o of onsets) {
          guessTuning(o);
          if (o.level || main.frames - 1 < o.at[0] + LAST || o.at[0] + LAST < main.frames - RING) continue;
          for (let j = o.at[0]; j <= o.at[0] + LAST; j++) o.level = Math.max(o.level, main.peak[j & (RING - 1)]);
        }
      }
      return news;
    },
    reset() {
      for (const band of bands) {
        for (const list of ['Xr', 'Xi', 'Pw', 'Ew', 'Sl', 'peak', 'loud', 'topE', 'topF', 'smooth', 'noise']) band[list].fill(0);
        band.least.fill(UNKNOWN);
        band.stamp.fill(-1);
        [band.frames, band.full] = [0, 0];
      }
      for (const list of [slow.buf, P3, odf, tops, smooth3, noise3]) list.fill(0);
      least3.fill(UNKNOWN);
      [slow.at, slow.made, short3, full3, lastPick] = [0, 0, 0, 0, -100];
      [onsets, struckAt, struckWith] = [[], [], []];
    },
  };
}
// ================================================================================================= the finder
// Where is a player who has gone on without the page, farther than the queue of targets reaches? The members are asked about one target
// at a time, and forget what they heard within seconds. The finder keeps what each clear strike says of all 88 keys, and when the page
// has stood still for some of them it lays them against the steps of the piece in order, those gone by and those to come: at one pace
// that sways a little, with a step left out or a strike too many now and then. Such an account of the strikes is worth what each of them
// says for its step, less a price for all that is not in time.
// People who practise stop, try again and go back, and music repeats itself: so the best account that ends ahead of the page is held
// against the best one that never goes beyond the page's place, and against none at all, for other music and noise. Only when it is far
// better than both has the player gone on. In the same way it is told whether a player who seems to be a few steps on, within the queue,
// has rather gone back to where the same comes before.
// That is not enough for people who go over a bar again and again, or play one hand alone: in such an account going back costs
// much each time and a key that is not heard as well, and going on in time nothing, so where the same music comes again ahead the
// account that goes there once soon beats the one that stays. So the strikes that are to show that the player has gone on are laid
// once more, elsewhere, as somebody plays who practises: when they fit about as well nearer to the page, nobody can tell, and the
// page waits. Nor is it enough for those who start again from the top, or farther back than the steps that are looked at reach: so
// before the page goes on, the same strikes are held against the whole piece up to its place as well.

// ---- strikes
const TRAIL = 40; // strikes that are remembered at most ...
const TRAIL_SECONDS = 12; // ... for so many s
const LOST_OF = 8; // the player may be lost when of so many strikes ...
const LOST_AT = 4; // ... so many matched nothing: only then is there anybody to look for, ...
const AT_ONCE = 10; // ... and with no more strikes in one call than this, for none must take longer than the sound it gets, ...
const FAR_AT_ONCE = 20000; // ... nor with more steps, strike by strike, when the whole piece up to the page is gone through: they take
// no longer than those strikes do
const AROUND = 128; // steps before the page's place, and behind its queue, that are looked at at most
// ---- what one strike says for a step
// Log-odds that a key was struck: from its share of what was new, in the middle and in the long window (logarithms), and from the
// evidence of its partials: as it is, and its lead over the keys next door where there is any.
const KEY_ODDS = { base: 1, soon: 0.31, late: 0.48, partials: 0.635, lead: 0.26, least: 0.003 };
const STRUCK_SHARE = 0.026; // of the 88 keys are struck at a strike, on average, whatever is played
const MATCHED = 6; // log-odds of the keys of a strike that matched
const DEAF = 0.03; // the chance that a key of a step cannot be heard at all ...
const ASTRAY = 0.01; // ... and that one is struck with it that it does not have
const SAYS = 5; // no strike speaks more strongly than this for a step or against it
const ANY_OCTAVE = 1.5; // when a key of any octave counts: off for one heard in another than written, the best of about five (ln 5)
const OFF_PAGE = 3; // off for every other step when it matched the page's: the player was there, most likely, but it may have been chance
// ---- what an account of the strikes pays, in log-odds
const PACES = 13; // paces looked at, ...
const SLOWEST = 0.5; // ... from this one ...
const FASTEST = 1.5; // ... to this one, as shares of the written tempo
const SWAY = 0.4; // to go on at the next one of them
const EARLY = 0.024; // s that a strike may be early or late, two times in three, ...
const EARLIER = 0.05; // ... and so much of the time since the one before it
const LEFT_OUT = 0.8; // a step without a strike: soft ones and fast ones are missed
const LEFT_MOST = 8; // a strike is at most so many steps after the one before it
const TOO_MANY = 2.2; // a strike that is none of a step ...
const MANY_MOST = 2; // ... of which no more than so many come in a row
const AGAIN = 4; // the same step once more, whenever it is: what is not in time has all the time there is to be at
const PAUSED = 4; // the next step, or with some left out one soon after it, but not in time
const WENT_BACK = 7; // any step up to the page's: whoever practises goes back and tries again, ...
const NO_PAUSE = 2; // ... with this on top when the strike came no later than the next step was due, for people stop before that, ...
const DUE = 1.3; // ... that is within so many times the time to it at the pace they had; ...
const HAD_GONE_ON = 2; // ... and this for whoever had played on without the page
const WENT_AHEAD = 12; // any step ahead of the page: there are many, and whoever goes on has mostly come there in time ...
const FARTHER = 0.02; // ... and this for each step on the way: of places that fit exactly alike the nearest is meant. No more than
// that: a hundred steps cost less than what one strike says, so a place that fits a little better wins however far it is
const GAVE_UP = 1; // from here on something that is no part of the piece
// ---- found
const BETTER = 6; // when the account that ends ahead is better by this, ...
const IN_A_ROW = 6; // ... so many strikes ahead of the page followed each other in time, ...
const JOINED = 4; // ... and so many more when the first of them came in the beat of the strike before it, for a scale or a tune in the
// key of the piece runs through many a passage of it, and goes on as it began (for these the strikes ahead before one out of time
// count as well: whoever plays on has such a one now and then), ...
const DIFFERENT = 4; // ... they tell so many steps apart that ask for different keys, or for the same with other keys held or
// struck by the other hand: a chord struck again and again fits many a place ahead; ...
// ---- ... and not just as well elsewhere
const SURER = 4; // ... it is better by this than any account that ends before the page, too, however far back: whoever starts again
// from the top pays for going back, and more for coming to where the same music comes again ahead, so that alone never takes them
// there, and a wrong key that would fit there may not do it either; whoever has played on from the page has paid neither; ...
const LATELY = 10; // ... and so many strikes on the way, the last ones, a bar or two, when they are laid elsewhere, ...
const BEHIND = 16; // ... from so many steps before the page on, a bar of sixteenths: whoever works at something has it about where the
// page is, and whoever has gone farther back pays for that in the accounts themselves, ...
const ROUND = 3; // ... where to go back costs this each time, as often as it suits (one strike in twenty is such a one, e^-3), ...
const ONE_HAND = 0.5; // ... and a key of a step that was not heard no more than this, for one hand may be played alone, ...
const TOLD = 8; // ... fit less well by this: with two times back the same music stays below it, whatever the strikes are like
const NEARER = 3; // elsewhere is what ends so many steps before the way does, or more: less is the same finding; ...
const WORK = 64; // ... and no more than so many ahead of the page, four bars of sixteenths: whoever works at a passage with the
// page at its start is no farther on, and who is has gone on in any case, to one place or the other
const LEAVE = 3; // an account that was on the way and left it has so many strikes after that, or more: one or two fit many a place
// ---- gone back
const CLEARLY = 4; // when the account that ends before the page is better by this: a step or two that were not heard must not look like it
const NOWHERE = -1e9;

/**
 * The finder by itself: `anyOctave` says whether a key of any octave counts as the key of its name just now.
 * @param {() => boolean} [anyOctave]
 */
export function createFinder(anyOctave = () => false) {
  const stride = Math.log(FASTEST / SLOWEST) / (PACES - 1);
  const unheard = Math.log(STRUCK_SHARE / (1 - STRUCK_SHARE)); // log-odds of a key of which nothing is known
  let trail = []; // the strikes of late, oldest first: { t, odds: log-odds of every key, s: the strike, or id: the target it matched }
  let given = null; // the steps as they were handed over: { past, current, far, tidy, old }
  let line = null; // ... and as they are looked at, in order: { t: the target, time, free: keys that may be struck with it }
  let here = 0; // the page's place in it
  let gaps = null; // the written time to each step from each of the LEFT_MOST before it, as the pace at which it takes a second
  let whole = null; // the whole piece up to the page's place, once it is asked for (see `layWhole`)
  let named = false; // whether a key of any octave counted as the key of its name when the accounts were made
  let columns = []; // what the accounts come to that end with each of the strikes, newest first
  let weighed = 0; // how many strikes of the trail have theirs
  let news = false; // whether a strike has come since they were looked at
  const own = new Float64Array(KEYS);
  const other = new Float64Array(KEYS);
  const byName = new Float64Array(KEYS);
  const places = (ratio) => Math.log(ratio) / stride; // how many paces lie between two that have this ratio
  const placeOf = (id) => line.findIndex(({ t }) => t.id === id);

  // Puts the steps in a line. False when one of them is no target or has no time.
  function layOut() {
    const { past, current, far, tidy } = given;
    const steps = [...past, ...current, ...far].map((step) => ({ t: tidy(step), time: step?.time }));
    if (!steps.every(({ t, time }) => t && Number.isFinite(time))) return false;
    line = steps.map(({ t, time }) => {
      const free = [...new Set([...t.held, ...t.also])].filter((k) => !t.keys.includes(k));
      return { t, time, free };
    });
    gaps = gapsOf(line.map(({ time }) => time));
    [whole, weighed] = [null, 0];
    return true;
  }
  function gapsOf(times) {
    const table = new Float64Array(times.length * LEFT_MOST);
    for (let a = 0; a < times.length; a++) {
      for (let d = 1; d <= LEFT_MOST && d <= a; d++) {
        table[a * LEFT_MOST + d - 1] = places(Math.max(0.001, times[a] - times[a - d]) / SLOWEST);
      }
    }
    return table;
  }

  // The steps long gone by, as they were handed over in one list of numbers: for each its time, and how many keys it has, how many
  // are held with it and how many more may be struck with it, each count with those keys behind it. There can be thousands of them,
  // so they stay flat: `keys` are those of all the steps, one after the other; the ones of step a begin at ends[a], what else may
  // be struck with it at free[a]. Null when anything is odd.
  function unpack(list) {
    const [times, keys, free, ends] = [[], [], [], [0]];
    const length = list && Number.isInteger(list.length) ? list.length : 0;
    for (let i = 0; i < length;) {
      const first = keys.length;
      times.push(list[i++]);
      for (let kind = 0; kind < 3; kind++) {
        const count = list[i++];
        if (!Number.isInteger(count) || count < 0 || i + count > length) return null;
        for (const end = i + count; i < end; i++) {
          const key = Math.round(list[i]) - LOW;
          if (!(key >= 0 && key < KEYS)) return null;
          if (!keys.includes(key, first)) keys.push(key);
        }
        if (!kind) free.push(keys.length);
      }
      if (!Number.isFinite(times[times.length - 1]) || free[free.length - 1] === first) return null;
      ends.push(keys.length);
    }
    return { times, keys, free, ends };
  }
  // ... and behind them, laid out in the same way, those of the line up to the page's place.
  function layWhole() {
    const { times, keys, free, ends } = unpack(given.old) ?? { times: [], keys: [], free: [], ends: [0] };
    for (const step of line.slice(0, here + 1)) {
      times.push(step.time);
      keys.push(...step.t.keys);
      free.push(keys.length);
      keys.push(...step.free);
      ends.push(keys.length);
    }
    return { count: times.length, table: gapsOf(times), keys, free, ends };
  }

  // What a strike says key by key: `other` for a key that is none of the step's, `own` for one of them, over and above that. Returns
  // what it says for a step without keys.
  function listen(odds) {
    let all = 0;
    for (let k = 0; k < KEYS; k++) {
      const p = 1 / (1 + Math.exp(-odds[k]));
      const [yes, no] = [p / STRUCK_SHARE, (1 - p) / (1 - STRUCK_SHARE)];
      other[k] = Math.log(yes * ASTRAY + no * (1 - ASTRAY));
      own[k] = Math.log(yes * (1 - DEAF) + no * DEAF) - other[k];
      all += other[k];
    }
    // (A key of any octave: each key of a step is the one of its name that was heard best.)
    for (let k = 0; named && k < KEYS; k++) {
      byName[k] = own[k];
      for (let j = k % 12; j < KEYS; j += 12) byName[k] = Math.max(byName[k], own[j] - ANY_OCTAVE);
    }
    return all;
  }
  // What a strike says for each step of the line, against its being any other step there or something else: `usual` is what the steps
  // come to, and is found here unless it is given. `lenient`: one hand may have been left out.
  function speaks(odds, usual, lenient = false) {
    const all = listen(odds);
    const heard = named ? byName : own;
    const sums = line.map(({ t, free }) => {
      let sum = all;
      for (const k of t.keys) sum += lenient ? Math.max(heard[k], -ONE_HAND) : heard[k];
      for (const k of free) sum -= other[k];
      return sum;
    });
    const level = usual ?? Math.log(0.5 + 0.5 * sums.reduce((mean, sum) => mean + Math.exp(Math.min(sum, 20)) / sums.length, 0));
    return { usual: level, says: sums.map((sum) => clip(sum - level, -SAYS, SAYS)) };
  }

  // One more strike: what the best account comes to that ends with it, for each step and each pace there.
  function weigh({ t, odds, s, id }) {
    const size = line.length * PACES;
    const matched = id === undefined ? -1 : placeOf(id);
    const { usual, says: said } = speaks(odds);
    const says = said.map((x, a) => (matched < 0 || a === matched ? x : x - OFF_PAGE));
    const [last] = columns;
    const column = {
      t, s, says,
      odds, usual, id, // what it is made of, for the whole piece
      value: new Float64Array(size), // the account ...
      from: new Int32Array(size), // ... and where it was with the strike before: `size` for each strike in between; below 0: not in
      // time, from step a when it is -2 - a, from anywhere when it is -1
      open: new Float64Array(size), // what it is worth to whoever goes on from there: the best of a pace and the ones next to it ...
      through: new Int32Array(size), // ... and which of them that is
      best: new Float64Array(line.length), // the best of all paces
      none: last ? Math.max(last.none, last.stay - GAVE_UP) : 0, // the best account in which it is no part of the piece ...
      stay: NOWHERE, // ... that ends at the page's place or before it ...
      gone: NOWHERE, // ... and that ends ahead of it
      enter: 0, // what one comes to that begins with it anywhere in the whole piece up to there ...
      long: null, // ... and the best one that ends at each step of that, once it is asked for (see `farBack`)
    };
    const { value, from, open, through, best } = column;
    const before = pathsTo(t, 0);
    // Not in time: the player goes back, or on, from wherever that was.
    const early = (sum) => (t < nextDue(last, sum) ? NO_PAUSE : 0);
    const back = last ? Math.max(column.none, last.stay - early(last.stay), last.gone - early(last.gone) - HAD_GONE_ON) - WENT_BACK : 0;
    const on = (last ? Math.max(column.none, last.stay, last.gone) : 0) - WENT_AHEAD;
    for (let a = 0; a < line.length; a++) {
      const ahead = a > here;
      const cell = a * PACES;
      let [start, was] = [ahead ? on - FARTHER * (a - here) : back, -1];
      // ... Or it is the same step once more, or the next one, or one soon after that.
      for (let d = 0; last && d <= LEFT_MOST && d <= a; d++) {
        const x = last.best[a - d] - (d ? PAUSED + (d - 1) * LEFT_OUT : AGAIN);
        if (x > start) [start, was] = [x, d - a - 2];
      }
      value.fill(start, cell, cell + PACES);
      from.fill(was, cell, cell + PACES);
      // In time: from a step up to LEFT_MOST before it.
      for (let b = 0; b < before.length; b++) {
        const { c, price, took, sigma } = before[b];
        for (let d = 1; d <= LEFT_MOST && d <= a; d++) {
          const paid = price + (d - 1) * LEFT_OUT;
          if (c.best[a - d] - paid <= start) continue;
          const middle = gaps[a * LEFT_MOST + d - 1] - took;
          const fastest = Math.min(PACES - 1, middle + 3 * sigma);
          for (let r = Math.max(0, Math.ceil(middle - 3 * sigma)); r <= fastest; r++) {
            const p = cell - d * PACES + r;
            const off = (r - middle) / sigma;
            const x = c.open[p] - paid - 0.5 * off * off;
            if (x <= value[cell + r]) continue;
            value[cell + r] = x;
            from[cell + r] = b * size + p;
          }
        }
      }
      let most = NOWHERE;
      for (let r = cell; r < cell + PACES; r++) {
        value[r] += says[a];
        if (value[r] > most) most = value[r];
      }
      for (let r = cell; r < cell + PACES; r++) {
        let p = r;
        if (r > cell && value[r - 1] - SWAY > value[r]) p = r - 1;
        if (r < cell + PACES - 1 && value[r + 1] - SWAY > value[r] && value[r + 1] > value[p]) p = r + 1;
        open[r] = p === r ? value[r] : value[p] - SWAY;
        through[r] = p;
      }
      best[a] = most;
      if (ahead) column.gone = Math.max(column.gone, most);
      else column.stay = Math.max(column.stay, most);
    }
    column.enter = last ? back : -WENT_BACK; // (the player was at the page's place: whoever is far from it has gone back there)
    columns = [column, ...columns.slice(0, TRAIL - 1)];
  }
  // The strikes that one at t may follow in time, when the columns from `from` on are those before it: { c: the column of each, price:
  // for the strikes in between, took: the time it took, as the pace at which a second takes it, sigma: how many paces that is off }.
  function pathsTo(t, from) {
    return columns.slice(from, from + MANY_MOST + 1).map((c, between) => {
      const gap = t - c.t;
      return { c, price: between * TOO_MANY, took: places(gap), sigma: Math.hypot(EARLY, EARLIER * gap) / gap / stride };
    });
  }

  // What the best account comes to that ends with the last strike anywhere in the whole piece up to the page's place. Null when there
  // is more to weigh than one call may: the next one goes on.
  function farBack() {
    whole ??= layWhole();
    let work = 0;
    for (let c = columns.length - 1; c >= 0; c--) {
      if (columns[c].long) continue;
      if (work && work + whole.count > FAR_AT_ONCE) return null;
      work += whole.count;
      columns[c].long = weighWhole(columns[c], pathsTo(columns[c].t, c + 1));
    }
    return columns[0].long.reduce((best, x) => Math.max(best, x), NOWHERE);
  }
  // One strike of these accounts, which pay what those of the line pay. There can be thousands of steps, so they are laid at one pace
  // only: that of the best account ahead, for it is what they are held against.
  function weighWhole({ odds, usual, id, value, gone, enter }, before) {
    const { count, table, keys, free, ends } = whole;
    const pace = value.indexOf(gone) % PACES;
    const all = listen(odds) - usual;
    const heard = named ? byName : own;
    const matched = id === undefined || placeOf(id) < 0 ? -1 : count - 1 - here + placeOf(id);
    const paths = before.map(({ c, price, took, sigma }) => {
      const middle = pace + took;
      return { was: c.long, price, middle, sigma, least: middle - 3 * sigma, most: middle + 3 * sigma };
    });
    const last = paths.length ? paths[0].was : null;
    const long = new Float64Array(count);
    let paused = NOWHERE; // the best of the steps before this one, less what was left out since
    for (let a = 0; a < count; a++) {
      let x = enter;
      if (last) {
        if (a) paused = Math.max(paused - LEFT_OUT, last[a - 1]);
        x = Math.max(x, last[a] - AGAIN, paused - PAUSED);
      }
      for (let b = 0; b < paths.length; b++) {
        const path = paths[b];
        for (let d = 1; d <= LEFT_MOST && d <= a; d++) {
          const at = table[a * LEFT_MOST + d - 1];
          if (at > path.most) break; // (what lies farther back is still farther off)
          if (at < path.least) continue;
          const off = (at - path.middle) / path.sigma;
          x = Math.max(x, path.was[a - d] - path.price - (d - 1) * LEFT_OUT - 0.5 * off * off);
        }
      }
      let says = all;
      for (let i = ends[a]; i < free[a]; i++) says += heard[keys[i]];
      for (let i = free[a]; i < ends[a + 1]; i++) says -= other[keys[i]];
      long[a] = x + clip(says, -SAYS, SAYS) - (matched < 0 || a === matched ? 0 : OFF_PAGE);
    }
    return long;
  }

  // Until when is the next strike in time for the account worth `sum` that ends with a strike?
  function nextDue({ t, value }, sum) {
    const cell = value.indexOf(sum);
    const a = Math.floor(cell / PACES);
    if (cell < 0 || a + 1 >= line.length) return t;
    return t + (DUE * (line[a + 1].time - line[a].time)) / (SLOWEST * Math.exp(stride * (cell % PACES)));
  }

  // The strikes at the end of the best account ahead that followed each other in time there, newest first: { s, says, at: the step,
  // pace: which one, heard: all about the strike }. `joined`: whether the first of them came in the beat of the strike before it, as
  // if that had been one of the steps before its own; `count`: how many strikes the account has ahead of the page in all, with those
  // before that first one, which came early or late.
  function trace() {
    const size = line.length * PACES;
    const way = [];
    let [count, joined, inTime] = [0, false, true];
    let c = 0;
    let cell = columns[0].value.indexOf(columns[0].gone, (here + 1) * PACES);
    while (c < columns.length && cell >= (here + 1) * PACES) {
      count += 1;
      if (inTime) way.push({ s: columns[c].s, says: columns[c].says, at: Math.floor(cell / PACES), pace: cell % PACES, heard: columns[c] });
      const from = columns[c].from[cell];
      if (inTime && from < 0) [joined, inTime] = [c + 1 < columns.length && inBeat(cell, columns[c].t - columns[c + 1].t), false];
      if (from === -1) break;
      c += from < 0 ? 1 : Math.floor(from / size) + 1;
      if (c >= columns.length) break;
      // (What is not in time comes from a step at any pace: from the one at which the account was worth most there.)
      cell = from < 0 ? columns[c].value.indexOf(columns[c].best[-2 - from], (-2 - from) * PACES) : columns[c].through[from % size];
    }
    return { way, count, joined };
  }
  // Was one of the steps before that of a cell due `gap` seconds before it?
  function inBeat(cell, gap) {
    const [a, r] = [Math.floor(cell / PACES), cell % PACES];
    const [took, sigma] = [places(gap), Math.hypot(EARLY, EARLIER * gap) / gap / stride];
    for (let d = 1; d <= LEFT_MOST && d <= a; d++) if (Math.abs(r - gaps[a * LEFT_MOST + d - 1] + took) <= 3 * sigma) return true;
    return false;
  }

  // How many steps of different keys do the strikes on the way tell apart? Each of them stands for the step there that it fits best.
  function tellApart(way) {
    const fits = way.map(({ says }) => way.reduce((best, { at }) => (says[at] > says[best] ? at : best), way[0].at));
    return new Set(fits.map((at) => line[at].t.asks)).size;
  }

  // What the strike of a column says for each step of the line when it is laid beside a way: as in its account, but one hand may have
  // been left out.
  function softly({ odds, usual, id }) {
    const said = speaks(odds, usual, true).says;
    const matched = id === undefined ? -1 : placeOf(id);
    return matched < 0 ? said : said.map((x, a) => (a === matched ? x : x - OFF_PAGE));
  }

  // By how much do the last strikes on the way fit it better than they fit elsewhere? Elsewhere is an account that keeps to where
  // people practise who have the page where it is, from BEHIND steps before it to WORK steps ahead of it, and ends nearer to it than
  // the way does: the player goes back when and as often as it suits, and may play one hand alone. It lays every strike at another
  // step than the way has it, or runs with the way at first and leaves it, going back: whoever was ahead of the page for a few
  // strikes and then plays a bar again plays what may come again right after it.
  // Every account is laid at the pace the way has at each strike, and the way is read like the others, with one hand that may
  // have been left out: the same music is worth the same anywhere.
  function told(way) {
    const row = way.slice(0, LATELY).reverse();
    const [first, end] = [Math.max(0, here - BEHIND), way[0].at];
    let was = null; // what the best account comes to that ends at each step, with the strike before
    let there = 0; // ... and the way itself, laid like them
    row.forEach(({ at, pace, heard }, i) => {
      heard.near ??= softly(heard); // (what a strike says there is found when it is asked for, and kept)
      const gap = i ? heard.t - row[i - 1].heard.t : 1;
      const [took, sigma] = [places(gap), Math.hypot(EARLY, EARLIER * gap) / gap / stride];
      const now = new Float64Array(end + 1);
      // (Whoever was on the way up to the strike before may have left it with this one, back to that step or one before it.)
      const leaves = i && row.length - i >= LEAVE && row[i - 1].at <= here + WORK;
      const [left, from] = leaves ? [there - ROUND, row[i - 1].at] : [NOWHERE, -1];
      let round = NOWHERE; // the best of a step and those behind it, to go back from
      for (let j = end; j >= first; j--) {
        let x = 0;
        if (i) {
          round = Math.max(round, was[j] - ROUND);
          x = j <= from ? Math.max(round, left) : round;
          for (let d = 1; d <= LEFT_MOST && d <= j - first; d++) {
            const off = (pace - gaps[j * LEFT_MOST + d - 1] + took) / sigma;
            if (off >= -3 && off <= 3) x = Math.max(x, was[j - d] - (d - 1) * LEFT_OUT - 0.5 * off * off);
          }
        }
        now[j] = j === at ? NOWHERE : x + heard.near[j];
      }
      if (i) {
        const d = at - row[i - 1].at;
        const off = (pace - gaps[at * LEFT_MOST + d - 1] + took) / sigma;
        there -= (d - 1) * LEFT_OUT + 0.5 * off * off;
      }
      there += heard.near[at];
      was = now;
    });
    let elsewhere = NOWHERE;
    for (let j = first; j <= Math.min(end - NEARER, here + WORK); j++) elsewhere = Math.max(elsewhere, was[j]);
    return there - elsewhere;
  }

  // Brings the accounts up to the last strike while the page waits for the target `id`, with AT_ONCE strikes in one call. Are they?
  // False when there is nothing to go by, null when there are more strikes to weigh: the next call goes on.
  function catchUp(id) {
    if (given && !line && !layOut()) given = null;
    if (!given) return false;
    const place = placeOf(id);
    if (place < 0) return false;
    if (place !== here || named !== anyOctave()) [here, named, whole, weighed] = [place, anyOctave(), null, 0];
    if (!weighed) {
      columns = [];
      // (When a strike matched a target that lies ahead, a loop has come round since: up to there nothing counts any more.)
      trail = trail.slice(1 + trail.reduce((last, x, i) => (x.id !== undefined && placeOf(x.id) >= here ? i : last), -1));
    }
    for (let n = 0; n < AT_ONCE && weighed < trail.length; n++) weigh(trail[weighed++]);
    return weighed < trail.length ? null : weighed > 0;
  }

  return {
    /**
     * The steps around the page's place: `past` before it, `current` its own and those queued, `far` the ones behind them, with times;
     * and `old`, all that lie before those of `past`, in one list of numbers (see `unpack`).
     */
    place(past, current, far, tidy, old) {
      const list = (steps) => (Array.isArray(steps) ? steps : []);
      const [gone, behind] = [list(past).slice(-AROUND), list(far).slice(0, AROUND)];
      given = gone.length || behind.length ? { past: gone, current, far: behind, tidy, old } : null;
      line = null;
    },
    /** Is there anything to look for a player in? */
    ready: () => given !== null,
    /** A strike at t that matched nothing: s, with the log-odds of every key in `said`; or the keys `said` that matched the target `id`. */
    hear(t, said, s, id) {
      const odds = s ? said : new Float64Array(KEYS).fill(unheard);
      if (!s) for (const k of said) odds[k] = MATCHED;
      // (what matched nothing may turn out to have been a match after all)
      const known = trail.findIndex((x) => Math.abs(x.t - t) < 0.001);
      if (known >= 0) trail.splice(known, 1);
      let at = trail.length;
      while (at > 0 && trail[at - 1].t > t) at--;
      trail.splice(at, 0, { t, odds, s, id });
      // (the accounts that end with a later one, or with this one as it was known before, are gone)
      if (at < weighed) [columns, weighed] = [columns.slice(weighed - at), at];
      news = true;
      while (trail.length > TRAIL || trail[0].t < t - TRAIL_SECONDS) {
        trail.shift();
        weighed = Math.max(0, weighed - 1);
      }
    },
    forget() {
      [trail, weighed, news] = [[], 0, false];
    },
    /**
     * Has the player gone on, while the page waits for the target `id`? Null, or the `way` there, the strikes ahead of the page that
     * show it as { s, at }, newest first, and the `line` of targets that `at` counts in, from the page's own on.
     */
    find(id) {
      if (!given || !news || !trail.length) return null;
      const late = trail.slice(-LOST_OF);
      news = !!late[late.length - 1].s && late.filter(({ s }) => s).length >= LOST_AT;
      if (!news) return null;
      const ready = catchUp(id);
      news = weighed < trail.length;
      if (!ready) return null;
      const [last] = columns;
      if (last.gone < Math.max(last.none, last.stay) + BETTER) return null;
      const far = farBack();
      if (far === null) news = true; // (the next call goes on with it)
      if (far === null || last.gone < far + SURER) return null;
      const { way, count, joined } = trace();
      if (way.length < IN_A_ROW || (joined && count < IN_A_ROW + JOINED) || tellApart(way) < DIFFERENT || told(way) < TOLD) return null;
      const ahead = way.filter(({ s }) => s).map(({ s, at }) => ({ s, at: at - here }));
      return { way: ahead, line: line.slice(here).map(({ t }) => t) };
    },
    /**
     * Is the player, while the page waits for the target `id`, rather going over something again that lies before the last match?
     * Null as long as there are more strikes to weigh than one call may: the next one goes on, and the answer comes with one of them.
     */
    goesOver(id) {
      const ready = catchUp(id);
      if (!ready) return ready;
      // (The last strikes may have been some too many.)
      let [before, on] = [NOWHERE, NOWHERE];
      columns.slice(0, LOST_OF).forEach(({ best }, later) => {
        for (let a = 0; a < best.length; a++) {
          const sum = best[a] - later * TOO_MANY;
          if (a < here - 1) before = Math.max(before, sum);
          else on = Math.max(on, sum);
        }
      });
      return before > on + CLEARLY;
    },
  };
}
// ================================================================================================= the tracker
// Where in the piece is a player who goes over things again? The committee waits for one target and asks whether each strike was that
// one. The tracker keeps, strike after strike, for every step of the piece what the best account comes to in which the last strike of
// the piece was that step: the next step in about the time it takes at the player's own pace, the same once more, one too many, or a new
// start somewhere. The page has no part in it: the account goes on where the player is, wherever the page is taken. The piece is laid
// out up to three times: as both hands play it, and as each of them would play it alone.

const TRACK_KEPT = 14; // strikes that can still be taken back or said better
const TRACK_SAYS = 5; // no strike speaks more strongly than this for a step or against it
const TRACK_MISSED = 3; // a key of a step that was not heard costs no more than this
const TRACK_SKIP = 4; // a strike is at most so many steps after the one before it, ...
const TRACK_LEFT = 1.5; // ... with this for each step left out
const TRACK_EXTRA = 2.2; // a strike that is none of a step
const TRACK_AGAIN = 3; // the same step struck once more ...
const TRACK_SPREAD = 0.25; // ... or 1, when so soon that it is the rest of a chord
const TRACK_QUIT = 1; // from here on something that is no part of the piece
const TRACK_SWAY = 0.2; // a step comes early or late by this, as a logarithm, two times in three
const TRACK_LATE = 2.5; // ... and no more than this is paid for one that comes late: people stop and look ...
const TRACK_LATER = 6; // ... (but after a pause nobody leaves steps out) ...
const TRACK_EARLY = 4; // ... or early
const TRACK_LEARN = 0.35; // share of what a step was off that goes into the pace
const START_KNOWN = 3.5; // a new start where the player has started last, with START_NEXT more for each place they have started at since, ...
const START_NEXT = 0.7;
const START_FRONT = 3.5; // ... at the farthest step they had come to, ...
const START_BAR = 3.5; // ... at the first step of a bar, with this for each e-fold it is farther back ...
const START_BARS = 1.2;
const START_ANY = 7.5; // ... at any other step before the page, with this for each e-fold it is farther away than so many steps ...
const START_FAR = 1.2;
const START_NEAR = 16;
const START_AHEAD = 12; // ... at one the player has never been to, ...
const START_OUT = 10; // ... and at one before the stretch that is practised
const START_NEW = 3; // on top for a step the player has never been to, unless it is in one of the bars just before the page
const START_NEAR_BARS = 3;
const START_ALONE = 2; // on top for one hand alone, unless that hand was playing alone before
const START_IN_TIME = 1; // on top when the strike came no later than the next step was due: people stop before they start again
const TRACK_NEVER = -1e9;

function createTracker(anyOctave = () => false) {
  const unlikely = Math.log(STRUCK_SHARE / (1 - STRUCK_SHARE));
  let given = null; // the piece as it was handed over
  let piece = null; // ... and laid out: { count, times, bars, keys, ends: [keys from, held from, also from] by step, ways }
  let trail = []; // the strikes of late: { t, odds, matched: it has moved the page }
  let states = []; // what the accounts come to after each of them, and before the first
  let homes = []; // the steps where the player has started of late, the last one first
  let returned = []; // ... and of these the ones they had gone back to
  let barOf = []; // how many bars have begun up to each step
  let been = new Uint8Array(0); // the steps the player has been to
  let taken = -1; // where the player has taken the page, until they start there
  let page = 0; // the step the page waits at ...
  let [first, front, last] = [0, 0, 0]; // ... the first it may go to, the farthest it had come to, and the last one of the stretch
  const own = new Float64Array(KEYS);
  const other = new Float64Array(KEYS);
  const byName = new Float64Array(KEYS);

  // `list`: for each step its time, and its notes, held and also, each with their count before them. `hands`: for each of the notes in turn
  // the hand that strikes it, 1 for the left, 2 for the right, 3 for both.
  function lay(list, bars, hands) {
    const [times, keys, ends, by] = [[], [], [], []];
    for (let i = 0, n = 0; i < list.length;) {
      times.push(list[i++]);
      const at = [];
      for (let kind = 0; kind < 3; kind++) {
        at.push(keys.length);
        for (let count = list[i++]; count > 0; count--) {
          by.push(kind ? 0 : hands?.[n++] ?? 3);
          keys.push(Math.round(list[i++]) - LOW);
        }
      }
      ends.push(at);
    }
    ends.push([keys.length, keys.length, keys.length]);
    // The ways to play it: which steps in turn, and which of their keys.
    const way = (hand) => {
      const [steps, notes, index] = [[], [], new Int32Array(times.length).fill(-1)];
      for (let a = 0; a < times.length; a++) {
        const mine = [];
        for (let i = ends[a][0]; i < ends[a][1]; i++) if (by[i] & hand) mine.push(keys[i]);
        if (!mine.length) continue;
        index[a] = steps.length;
        steps.push(a);
        notes.push(mine);
      }
      return { hand, steps, notes, index };
    };
    const ways = [way(3), way(1), way(2)];
    return { count: times.length, times, keys, ends, bars: bars ?? [], ways: ways[1].steps.length && ways[2].steps.length ? ways : [ways[0]] };
  }

  const blank = (tempo = NaN) => ({
    t: -Infinity,
    none: 0, // what it comes to when the last strike was no part of the piece
    base: -TRACK_QUIT, // ... and when none has been since the last match
    tempo, // the player's pace against the written one, as a logarithm
    alone: 0, // the way that was the best
    accounts: piece.ways.map(({ steps: { length: n } }) => ({
      sum: new Float64Array(n).fill(TRACK_NEVER),
      at: new Float64Array(n).fill(-Infinity), // when the step was struck
      pace: new Float64Array(n).fill(NaN),
      run: new Int32Array(n), // how many steps since the start
      from: new Int32Array(n).fill(-1), // the step they started at
      prev: new Int32Array(n).fill(-1), // the one of this way before this one
    })),
  });

  // What a strike says for each step of each way, against its being any other step or something else.
  function speak(odds) {
    let all = 0;
    for (let k = 0; k < KEYS; k++) {
      const p = 1 / (1 + Math.exp(-odds[k]));
      const [yes, no] = [p / STRUCK_SHARE, (1 - p) / (1 - STRUCK_SHARE)];
      other[k] = Math.log(yes * ASTRAY + no * (1 - ASTRAY));
      own[k] = Math.log(yes * (1 - DEAF) + no * DEAF) - other[k];
      all += other[k];
    }
    const named = anyOctave();
    for (let k = 0; named && k < KEYS; k++) {
      byName[k] = own[k];
      for (let j = k % 12; j < KEYS; j += 12) byName[k] = Math.max(byName[k], own[j] - ANY_OCTAVE);
    }
    const heard = named ? byName : own;
    let [mean, many] = [0, 0];
    const says = piece.ways.map(({ steps, notes }) => {
      const out = new Float64Array(steps.length);
      for (let i = 0; i < steps.length; i++) {
        let sum = all;
        let best = TRACK_NEVER;
        for (const k of notes[i]) {
          sum += Math.max(heard[k], -TRACK_MISSED);
          best = Math.max(best, heard[k]);
        }
        for (let j = piece.ends[steps[i]][1]; j < piece.ends[steps[i] + 1][0]; j++) if (other[piece.keys[j]] < 0) sum -= other[piece.keys[j]];
        out[i] = best > 0 ? sum : Math.min(sum, all - 1); // (a step of which no key was heard was not struck)
        mean += Math.exp(Math.min(out[i], 20));
      }
      many += steps.length;
      return out;
    });
    const usual = Math.log(0.5 + (0.5 * mean) / many);
    for (const out of says) for (let i = 0; i < out.length; i++) out[i] = clip(out[i] - usual, -TRACK_SAYS, TRACK_SAYS);
    return says;
  }

  // The price of a new start at step a.
  function startAt(a) {
    if (a > front + 1) return START_AHEAD + 0.02 * (a - front);
    if (a < first) return START_OUT;
    if (Math.abs(a - front) <= 1) return START_FRONT;
    const bars = Math.abs(barOf[Math.max(0, page - 1)] - barOf[a]);
    const any = START_ANY + START_FAR * Math.max(0, Math.log(Math.max(1, Math.abs(page - a)) / START_NEAR));
    const bar = piece.bars[a] ? START_BAR + START_BARS * Math.log(Math.max(1, bars)) : Infinity;
    const at = homes.findIndex((home) => Math.abs(home - a) <= 1);
    return Math.min(Math.min(any, bar) + (been[a] || bars <= START_NEAR_BARS ? 0 : START_NEW), at >= 0 ? START_KNOWN + START_NEXT * at : Infinity);
  }

  function weigh(was, { t, odds, matched }) {
    const says = speak(odds);
    const now = blank(was.tempo);
    now.t = t;
    const { times, ways } = piece;
    let most = was.none;
    let due = -Infinity;
    was.accounts.forEach(({ sum, at, pace }, w) => {
      const { steps } = ways[w];
      for (let i = 0; i < steps.length; i++) {
        if (sum[i] - TRACK_QUIT <= most) continue;
        most = sum[i] - TRACK_QUIT;
        due = i + 1 < steps.length ? at[i] + 1.3 * (times[steps[i + 1]] - times[steps[i]]) * Math.exp(Number.isNaN(pace[i]) ? 0 : pace[i]) : -Infinity;
      }
    });
    now.none = most;
    const early = t < due ? START_IN_TIME : 0;
    let [top, topPace] = [TRACK_NEVER, NaN];
    ways.forEach(({ steps }, w) => {
      const [before, after] = [was.accounts[w], now.accounts[w]];
      const alone = w && was.alone !== w ? START_ALONE : 0;
      for (let i = 0; i < steps.length; i++) {
        const a = steps[i];
        let sum = most - startAt(a) - early - alone;
        let [run, from, pace, prev] = [1, a, NaN, -1];
        if (before.sum[i] > TRACK_NEVER / 2) {
          const again = before.sum[i] - (t - before.at[i] < TRACK_SPREAD ? 1 : TRACK_AGAIN);
          if (again > sum) [sum, run, from, pace, prev] = [again, before.run[i], before.from[i], before.pace[i], i];
        }
        for (let left = 0; left < TRACK_SKIP && left < i; left++) {
          const j = i - 1 - left;
          const least = before.sum[j] - left * TRACK_LEFT;
          if (least <= sum) continue;
          const gap = Math.log(Math.max(0.02, t - before.at[j]) / Math.max(0.02, times[a] - times[steps[j]]));
          const known = !Number.isNaN(before.pace[j]);
          const [usual, sway] = known ? [before.pace[j], TRACK_SWAY] : [was.tempo, 2 * TRACK_SWAY];
          const off = Number.isNaN(usual) || !Number.isFinite(gap) ? 0 : gap - usual;
          const most1 = off > 0 ? (left ? TRACK_LATER : TRACK_LATE) : TRACK_EARLY;
          const paid = Math.min(most1, (0.5 * off * off) / (sway * sway + (0.03 / Math.max(0.05, t - before.at[j])) ** 2));
          if (least - paid <= sum) continue;
          [sum, run, from, prev] = [least - paid, before.run[j] + 1, before.from[j], j];
          pace = !Number.isFinite(gap) ? NaN : known ? before.pace[j] + TRACK_LEARN * clip(off, -0.5, 0.5)
            : Number.isNaN(was.tempo) ? gap : was.tempo + 0.6 * clip(gap - was.tempo, -0.7, 0.7);
        }
        sum += says[w][i];
        const stays = before.sum[i] - TRACK_EXTRA > sum;
        after.sum[i] = stays ? before.sum[i] - TRACK_EXTRA : sum;
        after.at[i] = stays ? before.at[i] : t;
        after.pace[i] = stays ? before.pace[i] : pace;
        after.run[i] = stays ? before.run[i] : run;
        after.from[i] = stays ? before.from[i] : from;
        after.prev[i] = stays ? i : prev;
        if (after.sum[i] > top) [top, topPace, now.alone] = [after.sum[i], after.pace[i], w];
      }
    });
    // (The pace of whoever is surely somewhere is the player's.)
    if (top > now.none + 2 && !Number.isNaN(topPace)) now.tempo = Number.isNaN(was.tempo) ? topPace : was.tempo + 0.2 * (topPace - was.tempo);
    now.base = matched ? top - TRACK_QUIT : was.base;
    return now;
  }

  // Whoever has started somewhere will start there again.
  function startedAt(a) {
    homes = [a, ...homes.filter((home) => Math.abs(home - a) > 1)].slice(0, 4);
    taken = -1;
  }

  function again(from) {
    states.length = from + 1;
    for (let i = from; i < trail.length; i++) states.push(weigh(states[i], trail[i]));
  }

  const latest = () => states[states.length - 1];
  // Calls `look(step, sum, account, i, way)` for every step of every way.
  function overAll(state, look) {
    state.accounts.forEach((account, w) => piece.ways[w].steps.forEach((a, i) => look(a, account.sum[i], account, i, w)));
  }

  // The steps before the one struck last (the i-th of way w) that the player has struck whole on the way there, as far as the strikes on
  // record tell.
  function struckTo(w, last) {
    const struck = [];
    const { steps } = piece.ways[w];
    for (let [n, i] = [states.length - 1, last]; n > 0 && i >= 0; n--) {
      const { t, accounts } = states[n];
      const { at, prev } = accounts[w];
      const [from, held] = piece.ends[steps[i]];
      const isWhole = piece.keys.slice(from, held).every((k) => trail[n - 1].odds[k] > 0);
      if (i !== last && at[i] === t && isWhole && !struck.includes(steps[i])) struck.push(steps[i]);
      i = prev[i];
    }
    return struck;
  }

  return {
    /** The piece, as the packed list of all its steps: the id of a step is its place there. `bars`: 1 for the first step of each bar. */
    lay(list, bars, hands) {
      // (It comes with every target, as a copy: the same numbers are the same piece.)
      if (given === list || (given && list && given.length === list.length && given.every((x, i) => x === list[i]))) return;
      given = list ?? null;
      piece = given && given.length ? lay(given, bars, hands) : null;
      let bar = 0;
      barOf = piece ? piece.times.map((_, a) => (piece.bars[a] ? ++bar : bar)) : [];
      [trail, states, homes, returned, been] = [[], piece ? [blank()] : [], [], [], new Uint8Array(piece ? piece.count : 0)];
    },
    ready: () => piece !== null,
    /** The page waits at step `at`; it may go to steps from `from` on, had come to `far`, and the stretch ends with `to`. */
    page(at, from, far, to) {
      [page, first, front, last] = [at, from ?? 0, Math.max(at, far ?? at), to ?? (piece ? piece.count - 1 : at)];
    },
    /** The player has taken the page to step `at`: they will most likely start there. */
    put(at) {
      if (!piece) return;
      const state = blank(latest().tempo);
      piece.ways.forEach(({ steps, index }, w) => {
        let i = at > 0 ? index[at - 1] : -1;
        for (let a = at - 1; i < 0 && a >= 0; a--) i = index[a];
        if (i < 0) return;
        const account = state.accounts[w];
        [account.sum[i], account.from[i]] = [2 - (w ? START_ALONE : 0), steps[i]];
      });
      state.base = 2 - TRACK_QUIT;
      [trail, states, taken] = [[], [state], at];
    },
    /** A strike at t with the log-odds of every key; `at`: the step it has moved the page on from. */
    hear(t, odds, at = -1) {
      if (!piece) return;
      const said = Float64Array.from(odds ?? new Float64Array(KEYS).fill(unlikely));
      if (at >= 0) been[at] = 1;
      if (at >= 0 && taken >= 0) startedAt(taken);
      const known = trail.findIndex((x) => Math.abs(x.t - t) < 0.001);
      if (known >= 0) {
        trail[known] = { t, odds: said, matched: at >= 0 || trail[known].matched };
        again(known);
        return;
      }
      let place = trail.length;
      while (place > 0 && trail[place - 1].t > t) place--;
      trail.splice(place, 0, { t, odds: said, matched: at >= 0 });
      again(place);
      if (trail.length > TRACK_KEPT) {
        trail.shift();
        states.shift();
      }
    },
    /** The strike at t was part of a chord that is told of by its last strike. */
    drop(t) {
      const known = trail.findIndex((x) => Math.abs(x.t - t) < 0.001);
      if (known < 0) return;
      trail.splice(known, 1);
      again(known);
    },
    forget() {
      if (piece) [trail, states] = [[], [blank()]];
    },
    /** What the best account comes to that ends before the page's place, less the best of all others. */
    behind() {
      if (!piece) return TRACK_NEVER;
      let [before, on] = [TRACK_NEVER, latest().base];
      overAll(latest(), (a, sum) => {
        if (a < page - 1) before = Math.max(before, sum);
        else on = Math.max(on, sum);
      });
      return before - on;
    },
    /**
     * May the page not go on from its place for now? Not while the best account that ends before it is better by `limit`; and at the first
     * strikes of a new start there, up to `strikes` of them, not until the page's own is better by as much as `fresh`. That is for places
     * the player has gone back to before: nobody who plays right on is kept waiting.
     */
    holds(limit, fresh, strikes) {
      if (!piece) return false;
      const state = latest();
      let [best, young, on] = [TRACK_NEVER, TRACK_NEVER, state.base];
      const isKnown = (a) => !1 || returned.some((home) => Math.abs(home - a) <= 1);
      overAll(state, (a, sum, { run, at, from }, i) => {
        if (a >= page - 1) on = Math.max(on, sum);
        else best = Math.max(best, sum);
        if (a < page - 1 && run[i] <= strikes && at[i] === state.t && isKnown(from[i])) young = Math.max(young, sum);
      });
      return best - on > limit || young - on > -fresh;
    },
    /**
     * Where is the player, if not where the page is? { at: the step struck last, by: how much better the account is than any that ends
     * at the page's place (its last match, itself, the next two), ahead of what has been played, or nowhere; clear: ... than any of another
     * place where other keys come next; strikes: how many since the start there, apart: how many different steps, from: where they
     * started, alone: the hand that plays alone (1 left, 2 right) or 0 }. Null when that is before the first step the page may go to.
     */
    place() {
      if (!piece || !trail.length) return null;
      const state = latest();
      let [at, top, account, index, way] = [-1, TRACK_NEVER, null, -1, 0];
      overAll(state, (a, sum, x, i, w) => {
        if (sum > top) [at, top, account, index, way] = [a, sum, x, i, w];
      });
      const isPage = (a) => a >= page - 1 && a <= page + 2;
      if (isPage(at) || at < first || at > Math.min(front + 2, last) || account.at[index] !== state.t) return null;
      const asks = (a) => (a < piece.count ? piece.keys.slice(piece.ends[a][0], piece.ends[a][1]).join() : '');
      const alike = (a) => asks(a + 1) === asks(at + 1) && asks(a + 2) === asks(at + 2);
      let [rest, rival] = [state.base, TRACK_NEVER];
      overAll(state, (a, sum) => {
        if (isPage(a) || a > front + 2 || a < first) rest = Math.max(rest, sum);
        else if (sum > rival && sum > top - 8 && Math.abs(a - at) > 2 && !alike(a)) rival = sum;
      });
      const apart = new Set();
      for (let i = index; i >= 0 && i > index - 8 && piece.ways[way].steps[i] >= account.from[index]; i--) apart.add(piece.ways[way].notes[i].join());
      const strikes = account.run[index];
      return { at, struck: () => struckTo(way, index), by: top - rest, clear: top - rival, strikes, apart: Math.min(apart.size, strikes), from: account.from[index], alone: piece.ways[way].hand % 3, t: state.t };
    },
    /** The page has gone to the player, who had started at step `from`. */
    went(from) {
      startedAt(from);
      returned = [from, ...returned.filter((home) => Math.abs(home - from) > 1)].slice(0, 4);
    },
    /** What is known of step a: { keys, held, also }. */
    step(a) {
      const [from, held, also] = piece.ends[a];
      return { keys: piece.keys.slice(from, held), held: piece.keys.slice(held, also), also: piece.keys.slice(also, piece.ends[a + 1][0]) };
    },
    last: () => last,
    state: latest,
    // (For looking inside: the best places.)
    best(n) {
      const all = [];
      overAll(latest(), (a, sum, x, i, w) => all.push([sum, `${a}${['', 'l', 'r'][w]}<${x.from[i]} ${sum.toFixed(1)} n${x.run[i]}`]));
      return all.sort((x, y) => y[0] - x[0]).slice(0, n).map((x) => x[1]).join(' | ');
    },
  };
}
// ================================================================================================= the committee

// ---- strikes
const JOIN = 0.03; // s: what two members heard this close together is one strike
const CLOSE = 0.12; // s within which the strike that matched before still brings new energy
const DOUBTFUL = 3; // doubt of the partials member from which a strike may be no more than a ripple of another one, or noise ...
const WEAK = 1; // ... and novelty below which the templates member does not say otherwise
const REACH = 0.186; // s from a strike to the end of the long window behind it
const STRIKES_KEPT = 1.8; // s for which a strike can be judged for another target
const STAGES = 4; // a strike is judged when the first windows are in, all short ones, the long one, and (for low keys) everything
const DECIDE = 128; // decimated samples between two decisions (11 ms)
const QUEUE = 16; // targets that `then` may hold
const MIXES = 6; // mixes made for one decision at most, the rest later: a call must not take longer than the sound it gets
const HOPELESS = -6; // a queued target with a key that the templates member gives less than these log-odds was not struck
// ---- which strikes count
const GUARD = 0.02; // s: what comes this soon after the strike that matched belongs to that strike (two hands may be 35 ms apart)
const SAME_KEY = 0.1; // s: nobody strikes the same key twice within this (and a note may swell for this long) ...
const CLOSE_BEHIND = 0.5; // s after a match beyond which none of this matters any more
const ECHO = 0.17; // ... and what only the templates member hears this soon after a strike of the same key is that strike once more
const BACK = 0.5; // s of audio before a new target was set that may still count for it
const CHORD_SPREAD = 0.22; // s: keys heard within this of the last one were struck "together"
const REMEMBERED = 6; // s for which a strike can count (for a target set after it: BACK) ...
const NEIGHBOURS = 0.5; // ... and so much longer it is on record: what does not count because of one close before it never will
const BUILD_SPAN = 30; // s within which a chord may be built key by key ...
const STILL = 0.02; // ... each key still ringing at this share of its level then when the chord is complete
// ---- bars, in log-odds
const SINGLE = 0.5; // a single key: likelier than not is not enough, for noise and ringing strings get many chances to pass for one
const CHORD = 0; // a chord as a whole, ...
const COVERED = 1.2; // ... where a key that only repeats partials of a lower one gets this on top: a soft one has next to nothing to show
const UNDER = [0, 2, 2, 1.2, 1.2]; // ... and that lower one loses this, by stage, for many of its partials are there without it: ...
const SHOWS_FROM = 15; // ... nothing at this strength of the strike and all at four times as much, for a faint one shows little of any key
const SOONER = [99, 2, 1, 0, 0]; // on top while evidence is still to come, by stage
const BUILT = 1.5; // each key of a chord that is built key by key
const LIKELY = 3; // a key of a chord with less is far from sure (a single one with less than MOST): was it rather another key? What ...
const INSTEAD = 2; // ... that one has over this goes off
const BELOW = [-12, -19, -24]; // where the keys lie that have all partials of a key among their own
const OTHER_OCTAVE = 1.5; // `octaveTolerant`: what goes off a key of a chord heard in another octave: it is the best of about five (ln 5)
const RIPPLE = 1; // what a doubtful strike close behind another has to say more to count: it is one more chance to err
// ---- strikes in a row
const STEPS_A_STRIKE = 2; // of the queued targets no more than so many are weighed for each clear strike since the last match
const STEPS_APART = 0.045; // s: two targets are not struck closer together
const LOST = 3; // what it costs an account of the strikes to have none that fits a target ...
const WITHIN = 1; // ... or, when all its keys were struck again with the next chord, of three keys or more, which ends the account ...
const UNHEARD = 1.5; // ... and what more when the player took their time, for the members hardly miss a strike without others close to it:
const CALM = 0.25; // from so many s for each target ...
const HURRY = 0.1; // ... or, when one strike is all there is to go by, already from this: it may be a slip onto the next key
const MOST = 5; // no strike speaks more strongly than this for a target
const MOVED = 1.5; // the player has moved on when the best account of the strikes comes to this ...
const SURE = 1.5; // ... and the last strike alone to this
const AFTER_ALL = -1.5; // a target on the way that was struck this likely is matched after all: who plays on has mostly struck it
const WITNESSES = 4; // when the finder has found the player farther ahead, one of so many strikes before must be sure of its target
// ---- what is said about strikes that match nothing
const ONE_STRIKE = 0.15; // s: what comes this soon after a strike belongs to it
const HAVE = 0; // odds from which a key of a chord counts as heard
const TRIED = 0.1; // the chance of having been the target from which the app takes a strike for a try at it
const UNLIKELY = -2; // when no key asked for has more than this, the others are asked about together as well as one by one ...
const TOGETHER = 1; // ... for this much less, since of the two answers the better is taken
const FOREIGN = 7; // a key nobody asked for is called wrong when its odds less those of the target's unlikeliest key come to this ...
const NAMED = 2; // ... and its own to no less than this, for it is named ...
const RESTLESS = 4; // ... and so much more for each e-fold of what new sound is usual there: a voice brings some all the time ...
const LEFT_RINGING = 0.3; // ... unless it was matched itself less than this many s before
const STRUCK = 2.5; // `wrong` is said about a strike only when some key was struck as surely as this, ...
const SOME_KEY = 4; // ... and `unclear` when one was as surely as this ...
const PERHAPS = 0.75; // ... or, if that is only more likely than not, when it was the target with this chance: a voice seldom seems so ...
const LASTS = 0.15; // ... and the likeliest key keeps this share of its first level (knocks, claps and clicks: 0.02 to 0.12) ...
const LASTS_FROM = 0.12; // ... from so many s after the strike on, ...
const SHORT = 96 - LOW; // ... unless it is this one (C7) or higher: such short strings die away as fast themselves
// A piano a semitone or two off strikes the neighbours of every key asked for, and those of the bass are told less surely. But no
// voice goes that low, and a knock does not ring: a strike that both members heard, with ...
const OUT_OF_QUIET = 12; // ... so many times the usual novelty before it (and one more), whose likeliest key lies ...
const VOICES = 40 - LOW; // ... below this one (E2, 82 Hz) ...
const BESIDE = 5; // ... and so many semitones or fewer from one asked for (farther off, a chord or a noise is as likely), and keeps ...
const HUMS = 0.42; // ... this share of its first level from LASTS_FROM on (strings: 0.44 and more, most knocks: 0.1 to 0.3), ...
const BASS = -1; // ... was that key, if its odds are no less than this ...
const NONE = -3; // ... and those of each key asked for no more than this
// Log-odds that a key was struck at all, for a strike that matched nothing: from those of the likeliest key nobody asked for (-2 to 8)
// and of the likeliest one of the target (-6 to 6); from how much new sound it brought (a logarithm); from the doubt in it, which
// strings that beat and noise that gets louder are full of; and from how far the whole spectrum rose (a logarithm again), which for as
// much new sound a chair or a clap does more than a string.
const ANY_KEY = { stranger: 0.74, own: 0.58, strength: 0.73, doubt: -0.29, over: -0.5, base: 2.25 };
// Log-odds that such a strike of some key was the target after all: from its weakest key (-9 to 5), which counts more when another
// key of the chord was heard for sure; and from the likeliest key nobody asked for. The base stands for one refused strike in five
// being right.
const TARGET = { weakest: 0.72, partial: 0.53, stranger: -0.62, base: 1.5 };

/**
 * A detector for one microphone. Feed it samples as they come, tell it what to wait for, and act on the events it returns.
 *
 * A target is `{ id, notes, held, also, then }`: `notes` the MIDI numbers to be struck (one, or a chord whose keys may come up to
 * CHORD_SPREAD apart or be added one by one), `held` the ones that go on sounding from before, `also` the ones that may be struck
 * with it and are neither asked for nor wrong (the other hand's), `then` the targets that follow, nearest first, up to sixteen, each
 * `{ id, notes, held, also }`. When a target is matched the engine goes on to the next one of `then` by itself: the app need not be
 * quick. To hand over the same id with the same keys again refreshes the queue. An id that the engine has gone on to by itself is
 * taken for the app's late answer, even when that target was matched as well meanwhile. Any other id, and the same one with other
 * keys, makes a new current target, for which the last half second counts too.
 *
 * A player who goes on without a match is followed for a few targets of `then`. To have players found again who are farther on, hand
 * over what lies around as well: `far`, the targets behind those of `then`, `past`, the ones before the current one, the nearest
 * last, and for each of them, the current one and those of `then` a `time`: when it comes in the piece, in s at the written tempo.
 * It takes six strikes or more that fit there in order and in rhythm, and neither at the current target nor anywhere before it. The
 * same lists keep a player who has gone back from being followed along `then`, when what comes there has come before.
 *
 * Every event has `type` and `time` (s of audio since the start or the last reset); those about a strike also have `onsetTime`,
 * when it was made, and `id`, the target it was held against:
 *   match     the target was struck. `confidence` 0 to 1, how sure that is (of a chord with an octave in it often less: the upper
 *             key can hardly be told from the partials of the lower one); `skipped`, if there, the ids of the targets before it that
 *             the player has gone past without a strike that could be told (all of them, from the current one on, for one of `far`)
 *   wrong     another key was struck, for sure: `notes` has it
 *   unclear   some key was probably struck, but it could not be told that it was the target: `confidence` 0 to 1, how likely it was
 *             all the same; `notes` what it sounded like, keys of the target or others, if that can be said. Voices, claps and
 *             other noise should draw none, but now and then one does.
 *   progress  a strike that was some of the keys of a chord and hardly all of them: those it `have` by now, struck and still
 *             ringing, and those `missing`
 *   hear      13 times a second, always: `level` in dBFS (-120 for silence), `notes` what sounds, as { midi, strength }
 * A strike that made no match gets one of the three after it at most. (When the player goes on, it may turn out to have been its
 * target after all: then a match comes later, together with that of the strike which shows it.)
 *
 * @param {object} [options]
 * @param {number} [options.sampleRate] Hz, of the samples that will come
 * @param {boolean} [options.octaveTolerant] take a key of the same name in any octave for the key asked for
 * @param {object|null} [options.profile] what `getProfile` gave in an earlier session; anything else is ignored
 */
export function createEngine(options) {
  const { sampleRate = 48000, octaveTolerant = false, profile = null } = options ?? {};
  const fs = Number.isFinite(sampleRate) && sampleRate >= 8000 && sampleRate <= 192000 ? sampleRate : 48000;
  const front = createFront(fs);
  // (When one of them finds that the piano lies elsewhere than was believed, it tells the other, and all strikes are judged once more.)
  const templates = createTemplates(front, (cents) => {
    partials.recall(cents);
    judgeAgain();
  });
  const partials = createPartials(front, (cents) => {
    templates.recall(cents, []);
    judgeAgain();
  });
  const finder = createFinder(() => octaves);
  const tracker = createTracker(() => octaves);
  let octaves = !!octaveTolerant;
  let stored = null; // cents: how far off an earlier session found the piano, as long as nothing speaks against it
  let untried = false; // whether what an earlier session learned has yet to be borne out by a strike
  let count = 0; // input samples taken
  let squares = 0; // sum of squares of the input since the last `hear` ...
  let squaresN = 0; // ... over so many samples

  // ------------------------------------------------------------------------------------------------ strikes
  let strikes = []; // the strikes of late, oldest first
  const makeStrike = (t) => ({
    t, // s: when it was made
    templates: null, partials: null, // the same strike as these members have it
    traced: 0, // the stage at which the finder got it ...
    tracked: 0, // ... and the tracker
    keys: null, // the log-odds of all keys, with the stage at which they were found
    byTemplates: false, byPartials: false, // whether they found it by themselves
    opinions: new Map(), // what was said of the keys of a target, by the target's `asks`
    told: false, // whether everything has been said about it ...
    over: false, // ... for a target before this one that asked for the same keys, or before the piano was found to lie elsewhere
    was: null, // the likeliest key when it was refused, as { asks, key, odds }: for the target that asks `asks`
  });
  function enter(strike) {
    let at = strikes.length;
    while (at > 0 && strikes[at - 1].t > strike.t) at--;
    strikes.splice(at, 0, strike);
    return strike;
  }
  // A member heard something begin: a new strike, or one that the other member has heard already. `instead`: the strike just beside
  // it that the member takes back for this stronger one.
  function report(member, by, own, instead = null) {
    const replaced = instead && strikes.find((s) => s[member] === instead);
    if (replaced) {
      [replaced[member], replaced.t] = [own, own.t];
      replaced.opinions.clear();
      return;
    }
    let nearest = null;
    for (const s of strikes) {
      const gap = Math.abs(s.t - own.t);
      if (!s[by] && gap < JOIN && !(nearest && Math.abs(nearest.t - own.t) <= gap)) nearest = s;
    }
    const strike = nearest ?? enter(makeStrike(own.t));
    [strike[member], strike[by]] = [own, true];
    if (member === 'partials') strike.t = own.t; // (its times are the most exact)
  }
  // What was said of the strikes on record is no longer true: all are weighed once more. (But one that was refused does not complete
  // the current target by itself any more: whoever has struck it again since would find that strike taken for the next target.)
  function askAgain() {
    for (const s of strikes) {
      s.over = s.told;
      s.opinions.clear();
    }
    fresh = true;
  }
  // ... and not even what the members measured, for the piano lies elsewhere than was believed.
  function judgeAgain() {
    for (const s of strikes) {
      s.templates?.ev.fill(null);
      s.partials?.known.clear();
    }
    askAgain();
    [stored, untried] = [null, false];
  }
  // How far the whole spectrum rose at strike s, as a logarithm once more: little differences count for the small ones.
  const rise = (s) => Math.log(0.02 + Math.max(0, s.partials.over));
  // The strike that s is part of: a ripple just before a much stronger strike has that strike in its window.
  function strikeOf(s) {
    let best = s;
    for (const y of strikes) {
      const soonAfter = y.t > s.t && y.t < s.t + AHEAD;
      if (soonAfter && y.templates && best.templates && y.templates.strength > LOUDER * best.templates.strength) best = y;
    }
    return best;
  }

  // ------------------------------------------------------------------------------------------------ targets
  let target = null; // what the app waits for, as makeTarget gives it
  let queue = []; // the targets after it
  let fresh = true; // whether the target is new, so that the strikes on record have to be looked at once more
  let trackerRange = { first: 0, front: 0, last: 0 };
  let mayGo = false; // whether the page may go along with the player among the steps already played
  let owed = []; // ids of targets the engine moved on to by itself and the app has yet to answer
  let lastMatched = null; // id of the last match
  let since = -1; // s: only strikes later than this count for the target
  let before = { t: -10, keys: [] }; // the last strike that matched
  let struckAt = Array.from({ length: KEYS }, () => []); // when each key was matched, the last times
  let lastTold = -10; // s: the last strike that `wrong` or `unclear` was said about

  const keysOf = (list) => (Array.isArray(list)
    ? [...new Set(list.map((midi) => Math.round(+midi) - LOW).filter((k) => k >= 0 && k < KEYS))].sort((a, b) => a - b) : []);
  function makeTarget(id, keys, held, also) {
    const covered = keys.map((k) => COVER.some((c) => keys.includes(k - c)));
    return {
      id, keys, held, also,
      covered, // whether a key only repeats partials of a lower one
      under: keys.map((k, i) => !covered[i] && COVER.some((c) => keys.includes(k + c))), // ... or is itself the lower one
      asks: `${keys}|${held}|${also}`, // targets that ask the same get the same answers
      then: [], // the targets after it
      doubted: [], // what became of strikes that may have been this target or one of the same keys before it, but were not believed
      had: keys.map(() => null), // for each key the surest strike of it that did not complete the target: { s, x }, as in `together`
    };
  }
  function tidy(t) {
    if (!t || typeof t !== 'object') return null;
    const keys = keysOf(t.notes);
    return keys.length ? makeTarget(t.id, keys, keysOf(t.held), keysOf(t.also)) : null;
  }

  // ------------------------------------------------------------------------------------------------ evidence
  const now = () => front.timeOf(front.made);
  let mixes = 0; // how many more mixes may be made for this decision
  // A strike so doubtful that it is asked about for the current target alone: a ripple of another one, or noise, more likely than not.
  const ripple = (s) => s.partials.doubt >= DOUBTFUL && !(s.byTemplates && s.templates.strength >= WEAK);
  // One before a much stronger strike that its windows still reach counts for nothing: what they have to tell is about that one.
  const mirage = (s) => ripple(s)
    && strikes.some((y) => y.t > s.t && y.t < s.t + REACH && y.templates && y.templates.strength > LOUDER * s.templates.strength);
  // Which keys may have been struck together with key k of target t at strike s: the others of the target, those of the other
  // hand, and those of the strike that matched just before.
  function company(s, t, k) {
    const list = new Set([...t.keys, ...t.also]);
    if (s.t - before.t < CLOSE && s.t > before.t) for (const other of before.keys) list.add(other);
    list.delete(k);
    return [...list].sort((a, b) => a - b);
  }
  // When key k was matched last before strike s; and how long before it that was, in seconds.
  function lastMatch(s, k) {
    let last = -10;
    for (const t of struckAt[k]) if (t < s.t && t > last) last = t;
    return last;
  }
  const ago = (s, k) => s.t - lastMatch(s, k);

  /**
   * Lets the members speak about strike s as a strike of target t, as far as they can say something by now, and adds up what they
   * say: for each key of the target the log-odds that it was struck, and that it was struck given that some key of it was.
   * Returns whether there is anything new.
   */
  function consult(s, t) {
    let said = s.opinions.get(t.asks);
    if (!said || (said.out && t === target)) s.opinions.set(t.asks, (said = { stage: 0, soon: null, late: null, keys: [], out: false }));
    if (said.stage === STAGES || said.out || s.t < now() - STRIKES_KEPT) return false;
    s.templates ??= templates.strikeAt(front.sampleAt(s.t));
    s.partials ??= partials.strikeAt(s.t);
    if (partials.eclipsed(s.partials)) return false;
    const wait = partials.wait(s.partials, t.keys[0] + LOW < SPLIT);
    if (said.stage === 0 && wait > 2) return false;
    for (const [window, d] of [['soon', 1], ['late', 2]]) {
      if (said[window]) continue;
      if (!templates.mixed(s.templates, d, t) && mixes-- <= 0) return false; // (it is asked again at the next decision)
      said[window] = templates.odds(s.templates, d, t, target, t === target ? -Infinity : HOPELESS);
      if (!said[window]) break;
      if (!said[window].length) return (said.out = true);
    }
    if (!said.soon) return false;
    const stage = wait === 2 ? 1 : !said.late ? 2 : wait === 1 ? 3 : STAGES;
    if (stage === said.stage) return false;
    said.stage = stage;
    said.keys = weighAll(s, t, said);
    if (octaves) octavesOff(s, t, said);
    return true;
  }
  // What is said of strike s when key i of target t is taken for `other`: of that one. Null when it cannot be told.
  function ifInstead(s, t, said, i, other) {
    const instead = { ...makeTarget(t.id, t.keys.map((k, j) => (j === i ? other : k)), t.held, t.also), then: t.then };
    const soon = templates.odds(s.templates, 1, instead, target);
    const late = said.late && templates.odds(s.templates, 2, instead, target);
    return soon && (late || !said.late) ? weighAll(s, instead, { ...said, soon, late })[i] : null;
  }
  // A key of any octave counts as the key of its name. Which one it was is read off the mix: of every name asked for, the key that
  // got most of what is new. They are asked about once, all together, and each speaks where it is likelier than the key itself, for a
  // chord with OTHER_OCTAVE less: else a key that is missing would soon be found in the partials of the others.
  function octavesOff(s, t, said) {
    const heard = t.keys.map((k) => templates.octaveOf(s.templates, k));
    const keys = [...new Set(heard.filter((k) => k >= 0))].sort((a, b) => a - b);
    if (keys.every((k) => t.keys.includes(k))) return;
    const instead = { ...makeTarget(t.id, keys, t.held, t.also), then: t.then };
    const soon = templates.odds(s.templates, 1, instead, target);
    const late = said.late && templates.odds(s.templates, 2, instead, target);
    if (!soon || (said.late && !late)) return;
    const found = weighAll(s, instead, { ...said, soon, late });
    const less = t.keys.length > 1 ? OTHER_OCTAVE : 0;
    heard.forEach((k, i) => {
      const x = found.find(({ key }) => key === k);
      if (x && x.struck - less > said.keys[i].struck) said.keys[i] = { ...x, struck: x.struck - less, among: x.among - less };
    });
  }

  // What is said about every key of target t at strike s, put into numbers and weighed by the network of the stage that `said` is at.
  function weighAll(s, t, said) {
    const own = s.templates;
    const of = t.keys.map((k, i) => {
      const beside = company(s, t, k);
      const seen = partials.look(s.partials, k, beside);
      return {
        soon: said.soon[i],
        late: said.late ? said.late[i] : null,
        seen,
        came: seen ? partials.arrival(s.partials, k, beside) : null,
        stir: seen ? partials.stir(s.partials, k, seen.max) : 0,
      };
    });
    const others = (i, read) => (of.length > 1 ? of.reduce((sum, x, j) => (j === i ? sum : sum + read(x)), 0) / (of.length - 1) : 0);
    const by = (x) => (x.seen ? clip(x.seen.s, -12, 12) : -12);
    const soon = (x) => clip(x.soon.struck, -9, 9);
    const late = (x) => (x.late ? clip(x.late.struck, -9, 9) : 0);
    let next = 0;
    let earlier = 0;
    for (const y of strikes) {
      if (y === s || !y.templates || Math.abs(y.t - s.t) > 0.5) continue;
      const weight = Math.exp(-Math.abs(y.t - s.t) / 0.1) * Math.min(2, (y.templates.strength + 0.5) / (own.strength + 0.5));
      if (y.t > s.t) next = Math.max(next, weight);
      else earlier = Math.max(earlier, weight);
    }
    return t.keys.map((k, i) => {
      const x = of[i];
      const high = (k + LOW - 60) / 24;
      let kin = 0;
      for (const c of OVERTONES) for (const j of [k - c, k + c]) if (j >= 0 && j < KEYS) kin = Math.max(kin, 1 - ago(s, j) / 0.4);
      const [struck, among] = weigh(WEIGHING[said.stage - 1], [
        // templates: both answers of the middle window, and of the long one; whether that one is in
        soon(x), clip(x.soon.among, -9, 9), late(x), x.late ? clip(x.late.among, -9, 9) : 0, x.late ? 1 : 0,
        // partials: the evidence, its lead over the keys next door, the doubt in the strike, what speaks for mere ringing;
        by(x), x.seen ? clip(x.seen.lead, -6, 9) : 0, s.partials.doubt, Math.min(8, x.stir),
        // ... how long before or after the strike the key came up, or that it did not;
        x.came === null ? 0 : clip(-20 * x.came, 0, 1.5), x.came === null ? 0 : clip(20 * x.came, 0, 3), x.came === null ? 1 : 0,
        // ... whether all its partials lie on those of other keys, and whether the long window is in
        x.seen && x.seen.covered ? 1 : 0, x.seen && x.seen.wait === 0 && k + LOW < SPLIT ? 1 : 0,
        // the target: how many keys, whether this one is covered, or the only one; the register
        Math.log(t.keys.length), t.covered[i] ? 1 : 0, t.keys.length === 1 ? 1 : 0, high, high * high,
        // how shortly before a strike was matched, one of this key, one of a key a harmonic away
        Math.exp(-Math.max(0, s.t - before.t) / 0.15) * (s.t > before.t ? 1 : 0), clip(1 - ago(s, k) / 0.4, 0, 1), clip(kin, 0, 1),
        // the strike: how strong, against what is usual; who found it; others close behind it, or before
        Math.log(1 + own.strength), clip(Math.log((own.strength + 1) / (own.usual + 1)), -1, 3),
        s.byTemplates ? 1 : 0, s.byPartials ? 1 : 0, next, earlier,
        // what is said of the other keys of the chord, on average
        others(i, soon), others(i, late), others(i, by),
        // how much of the key's level is left now that the long window is in; how far off tune its partials were found
        x.late ? clip(Math.log((templates.levelNow(1, k) + 1e-9) / (x.soon.level + 1e-9)), -4, 1) : 0,
        x.seen && x.seen.off !== null ? Math.min(3, Math.abs(x.seen.off) / 10) : 0,
        // how far the whole spectrum rose at the strike: a hammer makes a noise, strings that swell do not
        rise(s),
      ]);
      return { key: k, struck, among, level: (x.late ?? x.soon).level, d: x.late ? 2 : 1, seen: x.seen };
    });
  }

  // ------------------------------------------------------------------------------------------------ decisions
  const chance = (x) => 1 / (1 + Math.exp(-x));

  // Is strike s, for key k, only what the last strike that matched still brings? Out of noise a strike comes up slowly, and is found
  // more than once: as long as the next one within SAME_KEY is stronger, it is that strike which counts.
  function again(s, k) {
    let last = lastMatch(s, k);
    if (s.t - last > CLOSE_BEHIND) return false;
    let strength = strikes.find((y) => y.t === last)?.templates?.strength ?? Infinity;
    for (const y of strikes) {
      const swells = y.t > last && y.t < Math.min(s.t, last + SAME_KEY) && y.templates?.strength > strength;
      if (swells) [last, strength] = [y.t, y.templates.strength];
    }
    return s.t - last < (s.partials.doubt >= DOUBTFUL ? ECHO : SAME_KEY);
  }
  // Was strike s refused for another target before this one was set, and most likely some other key? Then a key that lies beside
  // that one, or shares partials with it, counts only if it is likelier still. (x: what is said of the key now)
  function wasOther(s, x) {
    if (!s.was || s.was.asks === target.asks || x.key === s.was.key || x.struck > s.was.odds) return false;
    const apart = Math.abs(x.key - s.was.key);
    return apart <= 2 || OVERTONES.includes(apart);
  }
  // How much of UNDER a key loses at strike s, 0 to 1.
  const shows = (s) => clip(Math.log(s.templates.strength / SHOWS_FROM) / Math.log(4), 0, 1);
  // What strike s has to say more to count, because it may be a ripple of the one at `last`, or of the one that matched.
  const surcharge = (s, last) => (s.partials.doubt >= DOUBTFUL && s.t - Math.max(last, before.t) < CHORD_SPREAD ? RIPPLE : 0);

  // The strikes that count for target t, with what was said of them so far, in order of time.
  function rowsOf(t) {
    const rows = [];
    for (const s of strikes) {
      const said = s.t > since ? s.opinions.get(t.asks) : null;
      if (said && said.stage > 0 && !said.out && !mirage(s)) rows.push({ s, said });
    }
    return rows;
  }
  /**
   * The log-odds that all keys of target t were struck together, the last of them at rows[e], less what is asked on top while
   * evidence is still to come; the chance of it, for which a covered key is given nothing (so `confidence` says when a chord passes
   * for want of proof against it); and the strike that counts for each key. Null when they were not, or too long ago. UNDER is asked
   * when that strike is `alone`, all there is to go by; who has played on speaks for the strikes before.
   */
  function together(t, rows, e, alone = false) {
    const { t: end } = rows[e].s;
    if (end < now() - REMEMBERED) return null;
    const single = t.keys.length === 1;
    const hits = [];
    let stage = STAGES;
    let least = MOST;
    let fair = MOST; // the least with COVERED and UNDER
    let sum = 0;
    for (let i = 0; i < t.keys.length; i++) {
      let hit = null;
      for (let r = e; r >= 0 && rows[r].s.t >= end - (single ? 0 : CHORD_SPREAD); r--) {
        const { s, said } = rows[r];
        const x = said.keys[i];
        if (again(s, x.key) || wasOther(s, x)) continue;
        const less = surcharge(s, r > 0 ? rows[r - 1].s.t : -10);
        if (!hit || x.struck - less > hit.x.struck - hit.less) hit = { s, x, less, stage: said.stage };
      }
      if (!hit) return null;
      hits.push(hit);
      stage = Math.min(stage, hit.stage);
      sum += Math.min(hit.x.struck - hit.less, single ? MOST : 4);
      const odds = (hit.x.struck + hit.x.among) / 2 - hit.less;
      least = Math.min(least, odds);
      fair = Math.min(fair, odds + (t.covered[i] ? COVERED : 0) - (alone && t.under[i] ? UNDER[hit.stage] * shows(hit.s) : 0));
    }
    if (!hits.some(({ s }) => s === rows[e].s)) return null; // (this one adds nothing to the strikes before it)
    const whole = (weakest) => (single ? sum : Math.min(sum / t.keys.length, weakest + 0.7));
    return { t, odds: whole(fair) - SOONER[stage], chance: chance(whole(least)), hits };
  }
  // Where a key that seems to have been struck is far from sure, it is asked whether it was another one, for whose partials it is
  // taken: what speaks for that one then speaks against this one. In a chord it may be a key next door: if that one fits the partials
  // better, or if the partials of this one tell nothing, for they are there whenever the lower key is struck. A single key, for which no
  // other key of a chord speaks, is asked about unless it is as sure as can be: it may be one of those below it that have all its
  // partials among their own. Returns whether that changed anything.
  function another({ t, hits }) {
    const chord = hits.length > 1;
    let changed = false;
    hits.forEach(({ s, x }, i) => {
      if (x.asked || x.struck > (chord ? LIKELY : MOST) || (chord && !t.covered[i] && !(x.seen?.lead < 0))) return;
      x.asked = true;
      for (const by of chord ? [-2, -1, 1, 2] : BELOW) {
        const other = x.key + by;
        if (other < 0 || other >= KEYS || [t.keys, t.also, t.held].some((list) => list.includes(other))) continue;
        if (octaves && by % 12 === 0) continue;
        const y = ifInstead(s, t, s.opinions.get(t.asks), i, other);
        if (!y || y.struck <= INSTEAD) continue;
        x.struck -= y.struck - INSTEAD;
        x.among -= y.struck - INSTEAD;
        changed = true;
      }
    });
    return changed;
  }
  const stillRings = ({ x }) => templates.levelNow(x.d, x.key) >= STILL * x.level;
  // Strike s, about which everything is known, did not complete the current target: which of its keys was it?
  function keep(s, said) {
    said.keys.forEach((x, i) => {
      const had = target.had[i];
      if (x.struck < HAVE || again(s, x.key) || wasOther(s, x)) return;
      if (!had || x.struck > had.x.struck || !stillRings(had)) target.had[i] = { s, x };
    });
  }
  // A chord built key by key: every key was struck for sure since it was asked for, and still rings. (Struck all at once it is no
  // such chord, and `together` has judged it.)
  function built(t, rows) {
    const hits = [];
    const end = rows[rows.length - 1].s.t;
    for (let i = 0; i < t.keys.length; i++) {
      const had = t.had[i];
      let hit = had && had.s.t > end - BUILD_SPAN && had.x.struck >= BUILT && stillRings(had) ? had : null;
      for (const { s, said } of rows) {
        const x = said.keys[i];
        if (said.stage < 3 || x.struck < BUILT || again(s, x.key) || wasOther(s, x)) continue;
        if (!(hit && x.struck <= hit.x.struck) && stillRings({ x })) hit = { s, x };
      }
      if (!hit) return null;
      hits.push(hit);
    }
    if (hits.every(({ s }) => s === hits[0].s)) return null;
    const odds = Math.min(...hits.map(({ x }) => x.struck));
    return { t, odds, chance: chance(odds), hits };
  }
  // How the current target was struck, or null when it was not. The first half of a spread chord may look like all of it: unless that
  // is sure, a strike close behind is heard first, and the better of both counts, lest the second half be taken for the next chord.
  function completed() {
    const rows = rowsOf(target);
    const chord = target.keys.length > 1;
    const bar = chord ? CHORD : SINGLE;
    let best = null;
    let from = 0;
    for (let e = 0; e < rows.length && !(best && rows[e].s.t > from + CHORD_SPREAD); e++) {
      if (rows[e].s.over) continue;
      let found = together(target, rows, e, true);
      if (found && found.odds >= bar && another(found)) found = together(target, rows, e, true);
      if (!found || found.odds < bar || (best && best.odds >= found.odds)) continue;
      if (!chord || found.odds >= SURE) return found;
      if (!best) from = rows[e].s.t;
      best = found;
    }
    const unheard = (s) => s.t > from && s.t < from + CHORD_SPREAD && s.partials.doubt < DOUBTFUL && !s.opinions.get(target.asks)?.stage;
    if (best) return strikes.some(unheard) ? null : best;
    return chord && rows.length ? built(target, rows) : null;
  }

  /**
   * Has the player moved on? The strikes since the last match are weighed as a whole: every account of them gives some of them,
   * in order, to targets in order; each target that was struck speaks with its odds, each one without a strike costs LOST or more.
   * The account that comes to most, if it ends with a strike of a queued target, says which targets were played: a list of what
   * `together` found, with null for a target that was passed over. Null when the current target is still the best guess.
   */
  function movedOn() {
    const line = [target, ...queue.slice(0, STEPS_AHEAD)];
    const partOf = (t, whole) => t.keys.every((k) => whole.keys.includes(k) || whole.also.includes(k));
    // May targets `from` to `to` (without that one) have been passed over? Not if the keys of that one are all of one of them, too: they
    // may just be the first ones of it.
    const skips = (from, to) => !line.slice(from, to).some((t) => partOf(line[to], t));
    // What it costs to pass over targets `from` to `to` (without that one) between two moments.
    const passing = (from, to, start, end, calm = CALM) => {
      const each = (end - start) / (to - from + 1) > calm ? UNHEARD : 0;
      let sum = 0;
      for (let i = from; i < to; i++) {
        const within = line[to].keys.length >= 3 && line[i].keys.every((k) => line[to].keys.includes(k));
        const unheard = within ? -WITHIN : -LOST;
        const row = line.slice(0, i + 1).every((t) => t.keys.join() === target.keys.join());
        sum += (row && i < target.doubted.length ? Math.max(unheard, target.doubted[i]) : unheard) - each;
      }
      return sum;
    };
    const accounts = []; // per target, those that end with a strike of it
    let best = null;
    line.forEach((t, j) => {
      accounts.push([]);
      const rows = rowsOf(t);
      for (let e = 0; e < rows.length; e++) {
        const found = together(t, rows, e);
        if (!found || found.odds < AFTER_ALL) continue;
        const { t: at } = strikeOf(rows[e].s);
        let sum = skips(0, j) ? passing(0, j, since, at) : -Infinity;
        let previous = null;
        for (let i = 0; i < j; i++) {
          if (!skips(i + 1, j)) continue;
          const apart = line[i].keys.some((k) => t.keys.includes(k)) ? SAME_KEY : STEPS_APART;
          for (const account of accounts[i]) {
            if (account.at > at - apart) continue;
            const whole = account.sum + passing(i + 1, j, account.at, at);
            if (whole > sum) [sum, previous] = [whole, account];
          }
        }
        if (sum === -Infinity) continue;
        // (Who strikes the same target clearly for a second time has tried it, not come by it.)
        const tried = accounts[j].some((account) => account.found.odds >= SURE && account.at <= at - SAME_KEY) ? UNHEARD : 0;
        const odds = clip(found.odds, 0.01 - LOST, MOST);
        const account = { j, at, found, previous, sum: sum + odds + tried };
        accounts[j].push(account);
        const enough = j > 0 && found.odds >= SURE && !partOf(t, target)
          && (previous || tried ? account.sum : odds + passing(0, j, since, at, HURRY)) >= MOVED;
        if (enough && !(best && best.sum >= account.sum)) best = account;
      }
    });
    if (!best) return null;
    const played = Array.from({ length: best.j + 1 }, () => null);
    for (let account = best; account; account = account.previous) played[account.j] = account.found;
    return played;
  }

  // Was target t perhaps struck before without being believed? What was said of each such strike since the last match, up to `until`;
  // of those that come closer together than anybody strikes a key again, of the likelier one. In a row of targets that ask for the
  // same keys, the next ones may have been these.
  function refused(t, until) {
    const list = [];
    let last = -10;
    for (const s of strikes) {
      const said = s.opinions.get(t.asks);
      if (s.t <= since || s.t >= until - SAME_KEY || !said || said.out || said.stage < STAGES || s.partials.doubt >= DOUBTFUL) continue;
      if (said.keys.some((x) => again(s, x.key))) continue;
      const odds = Math.min(0, ...said.keys.map((x) => x.struck));
      if (s.t - last >= SAME_KEY) {
        list.push(odds);
        last = s.t;
      } else {
        list.push(Math.max(list.pop(), odds));
      }
    }
    return list;
  }
  // Target t was struck: says so, learns from it, and goes on to the target after it.
  function match({ t, chance: confidence, hits }, skipped, events) {
    const times = hits.map(({ s }) => strikeOf(s).t);
    const last = Math.max(...times);
    const first = Math.min(...times.filter((time) => time >= last - CHORD_SPREAD));
    const event = { type: 'match', id: t.id, time: count / fs, onsetTime: Math.max(0, first), confidence };
    if (skipped.length) event.skipped = skipped;
    events.push(event);
    const doubted = [...t.doubted, ...refused(t, first)].sort((a, b) => b - a);
    hits.forEach(({ s, x }, i) => {
      if (x.struck > 2 && x.key === t.keys[i]) templates.learn(x.key, { o: s.templates, d: x.d }, hits.length === 1);
      struckAt[x.key].push(times[i]);
      if (struckAt[x.key].length > 4) struckAt[x.key].shift();
    });
    partials.learn(hits.filter(({ x }) => x.seen).map(({ s, x }) => ({ key: x.key, t: s.t, seen: x.seen })));
    templates.tune(strikeOf(hits[0].s).templates, hits.map(({ x }) => x.key));
    before = { t: last, keys: hits.map(({ x }) => x.key) };
    finder.hear(last, before.keys, null, t.id);
    if (tracker.ready()) {
      const main = hits.reduce((x, y) => (y.s.t > x.s.t ? y : x)).s;
      for (const { s } of hits) if (s !== main) tracker.drop(s.t);
      tracker.hear(main.t, oddsOf(main), t.id);
      main.tracked = STAGES + 1;
      tracker.page(t.id + 1, trackerRange.first, trackerRange.front, trackerRange.last);
    }
    untried = false;
    since = last + GUARD;
    lastMatched = t.id;
    const at = queue.indexOf(t);
    const rest = at >= 0 ? queue.slice(at + 1) : queue;
    [target, queue, fresh] = [rest[0] ?? null, rest.slice(1), true];
    if (target) {
      target.then = queue;
      if (target.keys.join() === t.keys.join()) target.doubted = doubted;
      owed.push(target.id);
    }
  }

  // Looks at everything that is new, and says what follows from it: as many matches as the strikes on record are good for, or else
  // what there is to say about those that matched nothing.
  function decide(events) {
    mixes = MIXES;
    for (let round = 0; round < 12 && target; round++) {
      let news = fresh;
      fresh = false;
      for (const s of strikes) if (s.t > since && consult(s, target)) news = true;
      if (fresh) continue; // (one of them has told where the piano lies: all of them once more, before anything is decided)
      if (!news) return;
      const found = completed();
      for (const s of strikes) if (s.t > since) track(s, found && found.hits.some((hit) => hit.s === s) ? 1 : 2);
      const over = true && found && mayGo && tracker.holds(3, 2.5, 3);
      if (found && !over) {
        match(found, [], events);
        continue;
      }
      // (It counts for the target no more, and nothing is said of it.)
      if (found) for (const { s } of found.hits) [s.over, s.told] = [true, true];
      for (const s of strikes) leaveTrace(s, STAGES);
      if (queue.length) {
        // (No account gets far ahead on few strikes: what cannot be reached need not be asked about.)
        const clear = strikes.filter((s) => s.t > since && s.partials && s.partials.doubt < DOUBTFUL).length;
        const near = queue.slice(0, Math.min(STEPS_AHEAD, STEPS_A_STRIKE * clear));
        for (const s of strikes) {
          if (s.t <= since || ripple(s) || !(s.opinions.get(target.asks)?.stage >= 2)) continue;
          for (const t of near) consult(s, t);
        }
        const played = movedOn();
        // (Or does the same come before the target, and the player has gone back there? The strikes that say so are asked, too.)
        if (played) for (const s of strikes) leaveTrace(s, 2);
        const over = !played ? false : tracker.ready() && mayGo && tracker.holds(3, 3, 3) ? true : finder.goesOver(target.id);
        // (The finder has more strikes to weigh than one decision may: the next one goes on, and nothing is said before.)
        if (over === null) {
          fresh = true;
          return;
        }
        if (played && !over) {
          const line = [target, ...queue];
          let skipped = [];
          played.forEach((one, j) => {
            if (one) match(one, skipped, events);
            skipped = one ? [] : [...skipped, line[j].id];
          });
          continue;
        }
      }
      for (const s of strikes) judge(s, events);
      if (!goesAlong(events) && !goneOn(events)) return;
    }
  }
  // Is the player somewhere else among the steps already played? The page goes there, and waits for the step after the one struck last.
  function goesAlong(events) {
    if (!mayGo || !tracker.ready()) return false;
    const found = tracker.place();
    if (false) { const st = tracker.state(); globalThis.__log.push({ t: +st.t.toFixed(2), page: target.id, none: +(st.base).toFixed(1), behind: +tracker.behind().toFixed(1), tempo: +st.tempo.toFixed(2), ...(found ? { at: found.at, by: +found.by.toFixed(1), n: found.strikes, apart: found.apart, from: found.from } : {}) }); }
    if (!found || found.by < 4 || found.clear < 2 || found.strikes < 3 || found.apart < 3) return false;
    if (!1 && found.at > target.id) return false;
    const s = strikes.find(({ t }) => Math.abs(t - found.t) < 0.001);
    if (!s || s.t <= since) return false;
    const { keys, held, also } = tracker.step(found.at);
    const there = makeTarget(found.at, keys, held, also);
    mixes = MIXES;
    consult(s, there);
    const rows = rowsOf(there);
    const end = rows.findIndex((row) => row.s === s);
    let one = end >= 0 ? together(there, rows, end) : null;
    const isSure = one !== null && one.odds >= SURE;
    if (!isSure && (found.strikes < 5 || found.by < 6)) return false;
    if (!isSure) one = { t: there, chance: 0.5, hits: [] };
    const from = target.id;
    const struck = found.struck();
    queue = [];
    for (let a = found.at + 1; a <= tracker.last() && queue.length < QUEUE; a++) {
      const step = tracker.step(a);
      queue.push(makeTarget(a, step.keys, step.held, step.also));
    }
    if (!queue.length) return false;
    if (isSure) match(one, [], events);
    else goesTo(there, s, events);
    const event = events[events.length - 1];
    event.back = true;
    event.struck = struck;
    event.why = found.at < from ? 'back' : 'front';
    event.sure = { by: +found.by.toFixed(1), strikes: found.strikes, from: found.from, sure: isSure };
    tracker.went(found.from);
    return true;
  }
  // The page goes on from target t without a match: a strike there was heard, and not all of its keys.
  function goesTo(t, s, events) {
    events.push({ type: 'match', id: t.id, time: count / fs, onsetTime: Math.max(0, s.t), confidence: 0.5, unsure: true });
    since = s.t + GUARD;
    s.told = true;
    s.tracked = STAGES + 1;
    lastMatched = t.id;
    [target, queue, fresh] = [queue[0], queue.slice(1), true];
    target.then = queue;
    owed.push(target.id);
    tracker.page(target.id, trackerRange.first, trackerRange.front, trackerRange.last);
  }
  // Has the player gone on without the page, farther than `movedOn` looks? The finder says where to, and the members have the last
  // word: one of the last strikes on the way there must have been its target for sure. That one is matched, and none of those before.
  function goneOn(events) {
    const found = finder.find(target.id);
    if (!found) return false;
    const { way, line } = found;
    for (const { s, at } of way.slice(0, WITNESSES)) {
      mixes = MIXES;
      consult(s, line[at]);
      const rows = rowsOf(line[at]);
      const end = rows.findIndex((row) => row.s === s);
      const one = end >= 0 ? together(line[at], rows, end) : null;
      if (!one || one.odds < SURE) continue;
      queue = line.slice(1);
      match(one, line.slice(0, at).map(({ id }) => id), events);
      queue = queue.slice(0, QUEUE);
      if (target) target.then = queue;
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------------------------------------ strikes that match nothing
  // Keys that are no mistake although the target does not ask for them: those of the other hand, held ones, those still to come, and
  // the ones whose partials those of the target are taken for.
  const expected = (k) => [target, ...queue].some((t) => t.also.includes(k) || (t === target ? t.held : t.keys).includes(k))
    || target.keys.some((j) => [0, 12, 19, 24].includes(Math.abs(k - j)) || (octaves && (k - j) % 12 === 0));

  // The keys nobody asked for that may have been struck at s, each with the odds that it was, the likeliest first. A low key may be
  // taken for some of those above it whose partials are all among its own. So where two of these seem to have been struck, the key
  // below both is asked about as well; and where that is likely, it is what was struck, and not they. They are asked about one by
  // one. But a hand that lies on the wrong keys strikes several, and each of them by itself is hardly believed, for it does not
  // explain the others: when no key of the target is likely (`own`: the odds of the likeliest), they are also asked about together.
  function strangers(s, own) {
    const most = templates.strangersAt(s.templates, target, target, 3).filter(({ odds }) => odds > -2).map(({ key }) => key);
    const under = most.filter((k) => !expected(k)).flatMap((k) => BELOW.map((by) => k + by))
      .filter((k, i, list) => k >= 0 && list.indexOf(k) < i);
    const keys = [...new Set([...most, ...under])].filter((k) => !target.keys.includes(k)).sort((a, b) => a - b);
    const ask = (some) => {
      const instead = makeTarget(null, some, target.held, [...target.keys, ...target.also]);
      const [soon, late] = [1, 2].map((d) => templates.odds(s.templates, d, instead, target));
      return soon && late ? weighAll(s, instead, { stage: STAGES, soon, late }).map((x) => x.struck) : some.map(() => -9);
    };
    const hand = keys.length > 1 && own <= UNLIKELY ? ask(keys) : null;
    const found = [];
    for (const [i, key] of keys.entries()) {
      const odds = Math.max(ask([key])[0], hand ? hand[i] - TOGETHER : -9);
      const low = !expected(key) && found.find((x) => x.odds >= INSTEAD && BELOW.includes(x.key - key));
      if (low) low.odds = Math.max(low.odds, odds);
      else found.push({ key, odds });
    }
    return found.sort((a, b) => b.odds - a.odds);
  }

  // The log-odds that key by key was struck at s, whatever is asked for: rough, but had for all of them at once. For the finder.
  function keysAt(s) {
    const share = (e, k) => Math.log((e && e.total > 0 ? e.mass[k] / e.total : 0) + KEY_ODDS.least);
    return Float64Array.from({ length: KEYS }, (_, k) => {
      const seen = partials.look(s.partials, k, []);
      return KEY_ODDS.base + KEY_ODDS.soon * share(s.templates.ev[1], k) + KEY_ODDS.late * share(s.templates.ev[2] ?? s.templates.ev[1], k)
        + KEY_ODDS.partials * clip(seen ? seen.s : -12, -12, 12) + (seen && seen.s > -3 ? KEY_ODDS.lead * clip(seen.lead, -6, 9) : 0);
    });
  }

  // ... and once for each stage.
  function oddsOf(s) {
    const stage = s.templates.ev[2] ? 2 : 1;
    if (!s.keys || s.keys.stage < stage) s.keys = { stage, odds: keysAt(s) };
    return s.keys.odds;
  }
  // Hands strike s to the tracker as soon as all short windows are in, and once more when everything is.
  function track(s, least = 2) {
    if (!tracker.ready() || s.tracked > STAGES || !s.templates || !s.partials) return;
    const stage = s.opinions.get(target.asks)?.stage ?? 0;
    const known = stage >= STAGES ? STAGES : stage >= least ? 2 : 0;
    if (known <= s.tracked || s.partials.doubt >= DOUBTFUL || mirage(s)) return;
    s.tracked = known;
    tracker.hear(s.t, oddsOf(s));
  }
  // Strike s has completed nothing: hands it to the finder, as it is known by now, if it has come to stage `least`.
  function leaveTrace(s, least) {
    const stage = s.opinions.get(target.asks)?.stage ?? 0;
    if (!finder.ready() || s.told || s.t <= since || stage < least || stage <= s.traced) return;
    if (s.partials.doubt >= DOUBTFUL || mirage(s)) return;
    s.traced = stage;
    finder.hear(s.t, keysAt(s), s);
  }

  // Everything about strike s is known, and it did not complete the target. One strike, one answer: a wrong key, perhaps the target
  // after all, one more key of a chord, or some key that cannot be told.
  function judge(s, events) {
    const said = s.opinions.get(target.asks);
    if (s.told || s.t <= since || !said || said.stage < STAGES) return;
    s.told = true;
    if (mirage(s)) return;
    const chord = target.keys.length > 1;
    if (chord) keep(s, said);
    if (s.t < lastTold + ONE_STRIKE || s.t < before.t + SAME_KEY) return;
    const own = Math.max(...said.keys.map((x) => x.struck));
    const others = strangers(s, own);
    const stranger = clip(others[0]?.odds ?? -2, -2, 8);
    const [likely] = [...others, ...said.keys.map((x) => ({ key: x.key, odds: x.struck }))].sort((a, b) => b.odds - a.odds);
    s.was = { asks: target.asks, ...likely };
    const anyKey = ANY_KEY.base + ANY_KEY.stranger * stranger + ANY_KEY.own * clip(own, -6, 6)
      + ANY_KEY.strength * Math.log(1 + s.templates.strength) + ANY_KEY.doubt * s.partials.doubt + ANY_KEY.over * rise(s);
    // (What lies on the partials of a likelier key is most likely that key: perhaps one that is still to come, and no mistake.)
    const partial = (key, i) => others.slice(0, i).some((likelier) => OVERTONES.includes(key - likelier.key));
    const foreign = others.find(({ key }, i) => !expected(key) && !partial(key, i));
    const chances = said.keys.map((x) => Math.max(x.struck, x.among));
    const sure = anyKey >= STRUCK && foreign && foreign.odds >= NAMED + RESTLESS * Math.log(1 + s.templates.usual)
      && foreign.odds - Math.min(...chances) >= FOREIGN;
    const bass = foreign && foreign.key < VOICES && target.keys.some((k) => Math.abs(k - foreign.key) <= BESIDE)
      && foreign.odds >= BASS && Math.max(...chances) <= NONE
      && s.byTemplates && s.byPartials && s.templates.strength >= OUT_OF_QUIET * (s.templates.usual + 1)
      && templates.rings(s.templates, foreign.key, HUMS, LASTS_FROM);
    const wrong = (sure || bass) && ago(s, foreign.key) > LEFT_RINGING && templates.rings(s.templates, foreign.key);
    // The first strike that both members heard fits no key at all as an earlier session knew them: this may be another piano.
    if (untried && s.byTemplates && s.byPartials && s.partials.doubt < DOUBTFUL && !wrong && own < HAVE) {
      s.told = false;
      templates.recall(0, []);
      partials.recall(0, false);
      judgeAgain();
      return;
    }
    if (wrong) untried = false;
    if (anyKey < 0 && !wrong) return;
    // (How likely it is that the target was struck after all goes by the key that speaks least for it.)
    const weakest = clip(Math.min(...said.keys.map((x) => (x.struck + x.among) / 2)), -9, 5);
    const confidence = chance(anyKey) * chance(TARGET.base + TARGET.weakest * weakest + TARGET.stranger * stranger
      + (chord && own >= BUILT ? TARGET.partial * Math.min(0, weakest) : 0));
    // (What comes so soon after a match is most likely the last key of that chord: nothing is said of it but that it may be the target.)
    const tried = confidence >= TRIED;
    if (s.t < before.t + ONE_STRIKE && (wrong || !tried)) return;
    const event = { type: 'unclear', id: target.id, time: count / fs, onsetTime: Math.max(0, s.t) };
    if (mayGo && tracker.behind() > 0) event.behind = true;
    if (wrong) {
      [event.type, event.notes] = ['wrong', [foreign.key + LOW]];
    } else {
      if (chord && !tried && own >= HAVE) {
        lastTold = s.t;
        events.push(mayGo && tracker.behind() > 0 ? { ...progress(s), behind: true } : progress(s));
        return;
      }
      if (anyKey < SOME_KEY && confidence < PERHAPS) return;
      const likeliest = others.length && others[0].odds > own ? others[0].key : said.keys.find((x) => x.struck === own).key;
      if (likeliest < SHORT && !templates.rings(s.templates, likeliest, LASTS, LASTS_FROM)) return;
      const heard = said.keys.filter((x) => x.struck >= HAVE).map(({ key }) => key);
      if (others.length && (others[0].odds >= HAVE || !heard.length)) heard.push(others[0].key);
      event.notes = heard.sort((a, b) => a - b).map((key) => key + LOW);
      event.confidence = confidence;
    }
    lastTold = s.t;
    events.push(event);
  }
  // Which keys of the chord that is asked for were struck now, or have been and still ring, and which are missing.
  function progress(s) {
    const have = target.had.map((had) => had !== null && (had.s === s || stillRings(had)));
    const [there, missing] = [true, false].map((which) => target.keys.filter((k, i) => have[i] === which).map((k) => k + LOW));
    return { type: 'progress', id: target.id, time: count / fs, have: there, missing };
  }

  // ------------------------------------------------------------------------------------------------ the loop
  const hearEvery = Math.max(1, Math.round((0.075 * front.rate) / TICK));
  function tick(events) {
    const { made } = front;
    const heard = partials.advance();
    if (heard) report('partials', 'byPartials', heard.found, heard.instead);
    if (made % templates.HOP === 0) {
      const found = templates.advance();
      if (found) report('templates', 'byTemplates', found);
    }
    if (made % DECIDE === 0) {
      const t = now();
      while (strikes.length && strikes[0].t < t - REMEMBERED - NEIGHBOURS) strikes.shift();
      if (target) decide(events);
    }
    if ((made / TICK) % hearEvery === 0) {
      const level = squares > 0 ? Math.max(-120, 10 * Math.log10(squares / squaresN)) : -120;
      [squares, squaresN] = [0, 0];
      events.push({ type: 'hear', time: count / fs, level, notes: level > -90 ? templates.sounding() : [] });
    }
  }

  // Something in here failed, which should not be: the console has it, once. All sound is forgotten, for half of it may be missing;
  // the targets, what was learned and the clock stay, and the next strike is heard as after a pause.
  let failed = false;
  function mend(error) {
    if (!failed) console.error(error);
    failed = true;
    front.reset(count);
    templates.reset();
    partials.reset();
    [strikes, fresh] = [[], true];
  }

  // What an earlier session learned about this piano.
  function recall(saved) {
    if (!saved || typeof saved !== 'object' || saved.format !== 'committee' || saved.version !== 1) return;
    if (!Number.isFinite(saved.tuningCents) || Math.abs(saved.tuningCents) > 50) return;
    templates.recall(saved.tuningCents, Array.isArray(saved.keys) ? saved.keys : []);
    partials.recall(saved.tuningCents);
    [stored, untried] = [saved.tuningCents, true];
  }
  try {
    recall(profile);
  } catch {
    // (a profile that cannot be read is none)
  }

  return {
    /** What to wait for from now on (see above); null: nothing, only `hear`. */
    setTarget(next) {
      try {
        const then = Array.isArray(next?.then) ? next.then.slice(0, QUEUE) : [];
        const line = [next, ...then].map(tidy);
        if (!line[0]) {
          [target, queue, owed, lastMatched] = [null, [], [], null];
          finder.forget();
          return;
        }
        tracker.lay(next.piece, next.bars, next.hands);
        take(line.filter(Boolean));
        mayGo = Number.isInteger(next.back);
        trackerRange = { first: next.back ?? 0, front: next.front, last: next.last };
        tracker.page(target ? target.id : next.id, trackerRange.first, trackerRange.front, trackerRange.last);
        finder.place(next.past, [next, ...then], next.far, tidy, next.old);
      } catch {
        [target, queue, owed] = [null, [], []];
        finder.forget();
      }
    },
    /** Takes the next samples (a Float32Array of any length, -1 to 1); returns the events they brought. Never throws. */
    process(samples) {
      const events = [];
      const length = samples && Number.isInteger(samples.length) ? samples.length : 0;
      for (let i = 0; i < length; i++) {
        let x = typeof samples[i] === 'number' ? samples[i] : 0;
        if (!(x >= -4 && x <= 4)) x = x > 4 ? 4 : x < -4 ? -4 : 0; // NaN becomes 0, the absurd is clipped
        squares += x * x;
        squaresN++;
        count++;
        if (!front.take(x) || front.made % TICK !== 0) continue;
        try {
          tick(events);
        } catch (error) {
          mend(error);
        }
      }
      return events;
    },
    setOptions(options) {
      if (!options || typeof options.octaveTolerant !== 'boolean' || options.octaveTolerant === octaves) return;
      octaves = options.octaveTolerant;
      askAgain();
    },
    /** Forgets all sound and targets, and sets the clock to 0; what was learned about the piano stays. */
    reset() {
      front.reset();
      templates.reset();
      partials.reset();
      [count, squares, squaresN] = [0, 0, 0];
      [strikes, target, queue, owed, lastMatched, since, lastTold, failed] = [[], null, [], [], null, -1, -10, false];
      struckAt = struckAt.map(() => []);
      before = { t: -10, keys: [] };
      finder.forget();
      tracker.forget();
    },
    /**
     * What was learned about the piano, for the next session: null, or an object with `tuningCents`, off A = 440 by so much: measured
     * from strikes that were clear; until there are enough of them, what an earlier session found, or null.
     */
    getProfile() {
      const known = templates.learned();
      const cents = [known, partials.learned()].map((x) => x.cents).filter(Number.isFinite);
      const middle = cents.length ? Math.round((10 * (cents[0] + cents[cents.length - 1])) / 2) / 10 : stored;
      if (middle === null && !known.keys.length) return null;
      return { format: 'committee', version: 1, tuningCents: middle, keys: known.keys };
    },
    latency: 0.12, // s from a strike to its match, usually
  };

  // The app names what it waits for: `line`, the current target and those after it.
  function take(line) {
    const [first] = line;
    const was = target;
    // (the same id with other keys, the hands having been changed at a step, is another step)
    const same = was && line.find((t) => t.id === was.id && t.asks === was.asks);
    if (same) [same.doubted, same.had] = [was.doubted, was.had];
    const answered = owed.indexOf(first.id);
    owed = answered >= 0 ? owed.slice(answered + 1) : [];
    if (same === first) {
      [target, queue] = [first, line.slice(1)]; // the target the engine is on already
    } else if (answered >= 0) {
      // A late answer: the engine has matched that target too meanwhile. Only what comes after its own is news.
      const here = line.findIndex((t) => t.id === (target ? target.id : lastMatched));
      if (here >= 0 && target) {
        [target, queue] = [line[here], line.slice(here + 1)];
      } else if (here >= 0 && here + 1 < line.length) {
        [target, queue] = [line[here + 1], line.slice(here + 2)]; // the queue had run out: on to the one after the last match
        owed.push(target.id);
      }
    } else {
      if (!queue.some((t) => t.id === first.id)) { // (the page was taken elsewhere: what was struck so far tells nothing)
        finder.forget();
        tracker.put(first.id);
      }
      [target, queue] = [first, line.slice(1)];
      since = Math.max(since, count / fs - BACK);
      // (A strike that was refused while the same keys were asked for was a try at that target: it is none at this one.)
      if (was && was.keys.join() === first.keys.join()) for (const s of strikes) s.over = s.told;
    }
    if (target) target.then = queue;
    fresh = true;
  }
}
// ================================================================================================= the fitted weights
// Written by the program that fitted them, on the material named at the head of this file; see `weigh` for what they mean.

// The templates member: from the numbers of FEATURES, for the middle window (1) and the long one (2). 96 hidden units:
// two networks of 48, started differently and added up.
const NET = {
  1: {
    mean: [
      -5.14, 0.0634, -1.86, 0.237, 0.163, -4.01, -2.63, 1.45, 0.358, 0.142, -0.00851, 0.149, -0.734, 0.851, 0.439, 0.779, 0.601, 0.103,
      0.321, 0.205, 1.1, -3.17, 0.149, -0.788, 0.249, -1.21, -0.0855, 0.0791, 0.633, 0.364, 0.145, -0.00538, -0.0447, 0.0622, 0.668, 1.07,
      0.961, -1.05, -1.26, 0.567, 0.572, -2.36, -1.46, -0.246,
    ],
    spread: [
      1.81, 1.96, 1.66, 0.519, 0.4, 2.2, 1.24, 1.16, 0.908, 0.251, 1.49, 0.853, 1.27, 1.09, 0.239, 0.762, 0.749, 0.558, 0.407, 1.05,
      0.828, 1.21, 0.357, 1.98, 0.433, 2.36, 0.248, 0.217, 1.02, 0.261, 0.263, 0.783, 0.744, 0.182, 0.362, 0.984, 0.644, 1.14, 1.08,
      0.366, 0.385, 2.34, 2.17, 2.61,
    ],
    units: [
      6.44e-6, -5.3e-6, -1.12e-5, -2.4e-5, 2.15e-6, 1.57e-5, -4.74e-5, -2.35e-5, -2.28e-5, -1.62e-6, 4.94e-7, 9.85e-6, 3.29e-6, 1.31e-5,
      -2.21e-5, -1.25e-5, -4.32e-5, 1.92e-5, 1.31e-5, 8.64e-6, 3.68e-5, -2.86e-5, -2.11e-5, 4.48e-6, 4.04e-5, -3.93e-5, 3.03e-5, -1.04e-5,
      -6.91e-6, 2.99e-5, -2.6e-7, 2.81e-5, 3.93e-5, 2.08e-5, 2.14e-5, -1.83e-5, -3.41e-5, -1.94e-5, -2.34e-5, -2.45e-5, -2.11e-5,
      -1.94e-5, -4.36e-5, 2.64e-5, 0.000837, 8.73e-6, -8.16e-6, -9.28e-6, -2.67e-5, 1.42e-6, 1.75e-5, -4.98e-5, -2.25e-5, -2.27e-5,
      3.86e-7, -3.24e-7, 1.3e-5, 6.52e-6, 1.48e-5, -2.51e-5, -1.56e-5, -4.62e-5, 2.19e-5, 1.29e-5, 9.43e-6, 3.97e-5, -2.98e-5, -2.41e-5,
      4.64e-6, 4.64e-5, -4.38e-5, 3.27e-5, -1.24e-5, -6.78e-6, 3.07e-5, 2.19e-6, 2.93e-5, 4.43e-5, 2.27e-5, 2.47e-5, -2.17e-5, -3.86e-5,
      -2.12e-5, -3e-5, -2.6e-5, -2.17e-5, -2.06e-5, -4.68e-5, 2.91e-5, 0.000859, 0.0446, 0.00406, -0.105, 0.0683, -0.0298, -0.0401,
      -0.0592, -0.101, -0.0929, -0.0836, -0.0866, -0.138, -0.205, -0.411, 0.0366, 0.159, 0.17, 0.108, 0.025, 0.0274, -0.0278, -0.0439,
      -0.012, 0.0318, -0.0404, -0.0123, 0.0616, 0.00106, -0.195, -0.00228, -0.0309, 0.0133, 0.0573, -0.128, -0.0682, 0.0885, 0.0671,
      -0.055, 0.0436, 0.0165, -0.0207, -0.0662, 0.0628, -0.0633, 0.638, -0.195, -0.0136, 0.189, -0.04, 0.124, -0.368, 0.0533, 0.394,
      -0.0627, 0.378, -0.0721, -0.259, -0.133, 0.488, -0.276, -0.0185, -0.255, -0.0668, 0.186, 0.154, 0.187, 0.112, -0.0704, 0.142,
      0.0285, -0.006, -0.00731, 0.0881, -0.302, 0.0391, 0.159, -0.19, -0.131, -0.0113, -0.0556, -0.0172, -0.366, 0.128, -0.267, 0.148,
      0.041, 0.0393, -0.11, 0.107, 1.39, -0.0551, -0.028, 0.0117, 0.321, -0.0575, 0.0299, 0.552, -0.117, -0.123, 0.027, 0.29, -0.0326,
      -0.0259, 0.0483, 0.0444, -0.00679, -0.296, 0.145, -0.0125, -0.152, -0.0615, 0.046, -0.00429, -0.00539, 0.129, 0.0353, -0.23, 0.17,
      0.151, -0.0143, -0.14, 0.634, 0.0268, -0.0706, 0.0587, -0.297, 0.131, 0.126, 0.0511, -0.0276, 0.0517, -0.111, 0.055, 0.216, -0.588,
      -0.00133, 0.000164, -0.00235, -0.00324, -0.00299, -0.000685, -0.00254, -0.00344, -0.00342, 0.00113, 0.000769, -0.000871, -0.00129,
      -0.00149, 0.000377, 0.00307, 0.000445, -0.0012, -0.000189, -0.00179, -0.00117, -0.00159, 0.00173, -0.000472, -0.00201, 0.0014,
      -0.000745, 6.64e-5, -0.0032, -0.000531, -0.0017, 0.00207, -0.00112, -0.0015, -0.000286, 0.00194, 0.00382, 0.000378, 0.00163,
      -0.00139, 0.000882, 0.00147, -0.00103, -0.00343, -1.91, -0.205, 0.101, 0.371, 0.0008, 0.0756, -0.242, -0.288, 0.154, 0.0746, -0.154,
      -0.0267, -0.265, 0.396, 0.0818, -0.86, 0.114, 0.0414, 0.0817, -0.0875, 0.113, 0.563, 0.247, 0.0177, 0.0904, 0.12, 0.0662, -0.0999,
      -0.0785, -0.146, 0.00135, 0.113, 0.0603, -0.02, 0.0445, -0.111, 0.0839, -0.0717, -0.11, 0.0104, 0.512, -0.0864, 0.334, -0.182,
      0.0805, -1.47, 0.0036, 0.13, 0.065, -0.08, -0.0239, 0.0108, -0.193, 0.216, -0.0169, 0.00992, 0.0904, -0.094, 0.00719, 0.00823,
      0.00591, 0.156, -1.24, -0.000793, 0.0181, 0.262, 0.279, -0.0615, -0.0342, -0.0848, -0.0302, 0.0591, 0.0246, -0.012, 0.153, 0.0162,
      0.0359, -0.0148, 0.0268, -0.0568, 0.0807, 0.0346, -0.0497, -0.0681, -0.158, -0.0108, 0.0216, -0.074, 0.0475, 0.0627, 1.13, -1.91e-7,
      2.1e-7, 4.01e-7, 6.99e-7, -1.38e-7, -7.14e-7, 2.14e-6, 1.16e-6, 8.38e-7, 5.2e-8, -1.62e-7, -3.85e-7, -2.81e-7, -5.95e-7, 8.44e-7,
      7.38e-7, 2.14e-6, -8.47e-7, -6.32e-7, -3.56e-7, -1.79e-6, 1.28e-6, 1.01e-6, -2.91e-7, -1.79e-6, 1.74e-6, -1.5e-6, 8.66e-7, 6.74e-8,
      -1.39e-6, -3.98e-9, -1.45e-6, -1.76e-6, -6.22e-7, -9.39e-7, 7.39e-7, 1.73e-6, 7.76e-7, 1.18e-6, 1e-6, 8.13e-7, 1.18e-6, 2.34e-6,
      -1.54e-6, -4.01e-5, 0.0911, -0.0776, 0.0208, -0.12, 0.0319, 0.108, -0.179, 0.0506, 0.0477, -0.0718, 0.00265, 0.233, 0.165, -0.215,
      -0.135, 0.126, -0.0315, 0.128, -0.0554, 0.134, 0.023, -0.0649, -0.048, 0.00296, -0.0862, 0.038, -0.0518, 0.0319, 0.114, 0.07,
      0.0362, 0.103, -0.00409, 0.0383, 0.112, 0.0119, 0.18, 0.176, 0.148, -0.0723, -0.0634, -0.418, -0.395, 0.181, -0.295, -0.32, -0.054,
      0.135, 0.0487, -0.0163, -0.462, -0.271, 0.112, -0.0343, 0.0184, -0.0164, 0.0414, 0.0681, 0.364, -0.305, -0.0247, 0.0925, -0.0127,
      0.0879, -0.0442, 0.0984, 0.2, -0.0341, -0.0176, 0.242, -0.202, 0.0764, 0.134, -0.161, -0.0311, 0.0623, -0.0932, -0.0787, -0.0701,
      -0.0727, 0.0467, -0.126, -0.167, -0.192, 0.256, 0.0886, -0.00514, -0.26, 0.015, 0.182, -0.0436, 0.11, 0.159, -0.0183, 0.0275,
      0.0901, -0.936, -0.234, -0.0295, -0.0555, 0.123, 0.0208, -0.00747, -0.0773, -0.0213, 0.0704, -0.132, 0.013, -0.0311, 0.00455, 0.295,
      -0.266, -0.0257, 0.0727, 0.328, -0.241, -0.00651, 0.0318, 0.0697, -0.0335, 0.0577, 0.0674, -0.195, 0.048, -0.0462, 0.126, -0.271,
      0.218, 0.0947, -0.107, 0.0857, 0.468, 0.434, -0.0835, 0.524, -0.197, -0.0029, 0.2, -0.113, 0.212, -0.619, -0.239, -0.229, -0.131,
      -0.106, 0.242, -0.0862, -0.0725, -0.22, 0.0048, 0.38, -0.161, 0.155, 0.0979, 0.034, 0.000349, -0.0112, -0.0351, -0.0179, -0.0915,
      8.3e-5, -0.0982, 0.0912, 0.224, 0.00961, 0.123, -0.153, -0.0582, -0.108, -0.024, -0.0545, -0.215, 0.0833, -0.0374, 0.26, -0.0469,
      -0.0628, -0.185, 0.153, 1.71, 0.211, 0.141, 0.0993, -0.0699, 0.317, 0.0931, 0.0521, -0.0951, -0.0859, 0.23, -0.00807, 0.138,
      -0.0949, -0.0615, 0.101, 0.188, -0.189, 0.121, 0.226, -0.032, -0.00988, -0.141, 0.106, -0.121, -0.0956, 0.0203, 0.112, 0.05,
      -0.0528, -0.0471, 0.165, -0.0609, -0.0505, -0.24, -0.376, -0.126, 0.104, 0.0045, -0.133, 0.0316, 0.294, 0.0308, -0.068, 0.0115,
      0.852, 0.0525, 0.199, -0.0751, -0.163, -0.293, 0.0774, 0.132, -0.256, 0.187, -0.178, 0.124, 0.136, -0.407, -0.172, -0.193, 0.294,
      0.0123, 0.335, 0.0288, -0.109, -0.277, 0.000933, 0.16, 0.0173, -0.0117, 0.0906, -0.106, 0.116, -0.0316, -0.0636, -0.158, 0.288,
      0.0567, 0.00857, 0.00582, -0.263, -0.128, 0.125, 0.273, -0.0996, -0.115, -0.0221, 0.344, -0.174, -1.27, 0.0787, -0.172, 0.0584,
      0.0503, 0.0939, 0.163, -0.347, -0.161, 0.186, 0.128, -0.132, -0.118, -0.23, 0.043, 0.171, -0.106, 0.146, -0.0388, 0.14, 0.0282,
      -0.00872, 0.0156, -0.0183, 0.00858, 0.143, -0.027, 0.0749, -0.169, 0.0951, -0.0539, 0.214, 0.269, 0.134, -0.0192, 0.0309, 0.0328,
      -0.797, 0.0499, -0.0685, 0.0259, -0.0991, -0.26, -0.254, 0.236, -1.15, 4.34e-7, -4.82e-7, -8.57e-7, -1.86e-6, 3.23e-7, 1.43e-6,
      -4.11e-6, -1.99e-6, -1.77e-6, -6.5e-8, 1.27e-7, 8.81e-7, 4.31e-7, 1.12e-6, -1.73e-6, -1.31e-6, -3.96e-6, 1.65e-6, 1.13e-6, 7.05e-7,
      3.25e-6, -2.5e-6, -1.93e-6, 3.62e-7, 3.56e-6, -3.41e-6, 2.65e-6, -1.15e-6, -3.77e-7, 2.56e-6, 4.12e-8, 2.62e-6, 3.45e-6, 1.57e-6,
      1.86e-6, -1.57e-6, -3.19e-6, -1.63e-6, -2.34e-6, -2.08e-6, -1.72e-6, -1.95e-6, -4.11e-6, 2.67e-6, 7.47e-5, -0.196, 0.0539, 0.431,
      0.449, 0.00842, -0.0891, -0.128, 0.184, -0.148, 0.503, 0.0635, -0.416, 0.135, 0.153, 0.242, -0.0384, -0.0606, 0.181, -0.074, 0.184,
      0.303, -0.0612, 0.0627, 0.0157, -0.0458, -0.0667, -0.00682, -0.0508, -0.174, 0.0113, 0.23, -0.168, -0.0622, 0.067, -0.0131, -0.0407,
      0.0487, -0.033, -0.521, 0.106, -0.0267, 0.278, 0.0208, 0.226, 1.35, 0.0462, 0.0417, 0.08, 0.0557, -0.0445, -0.112, -0.39, -0.418,
      -0.0518, 0.0639, 0.0907, 0.0731, 0.0521, 0.0833, 0.0338, -0.0908, -0.179, -0.603, -0.2, -0.0786, -0.0275, -0.0242, -0.0373, 0.0594,
      -0.00217, -0.162, -0.0921, 0.0511, 0.0221, -0.0595, 0.156, 0.109, -0.00943, -0.0386, 0.06, -0.0312, -0.388, -0.143, -0.125, 0.149,
      0.0601, -0.0869, -0.477, 0.0199, -1.98, -0.081, 0.0487, -0.0356, 0.0893, -0.135, -0.305, -0.131, 0.0291, -0.0508, -0.319, 0.0708,
      0.23, 0.122, -0.0901, -0.0773, -0.0714, 0.11, -0.444, -0.21, -0.0387, 0.0812, -0.104, 0.031, -0.00618, 0.0949, 0.0342, -0.389,
      0.623, -0.305, -0.17, 0.166, -0.0245, 0.0732, -0.112, -0.0822, -0.157, 0.101, -0.264, 0.0988, -0.062, -0.0499, 0.0704, -0.0389,
      -0.136, 1.89, 1.37e-6, -9.38e-7, -1.81e-6, -4.61e-6, 6.34e-7, 3.15e-6, -8.18e-6, -4.06e-6, -3.93e-6, -1.48e-7, 3.33e-8, 1.7e-6,
      6.28e-7, 2.13e-6, -3.51e-6, -2.58e-6, -7.72e-6, 3.2e-6, 2.08e-6, 1.37e-6, 6.27e-6, -5.1e-6, -3.89e-6, 5.91e-7, 7.38e-6, -6.93e-6,
      5.03e-6, -1.61e-6, -1.2e-6, 4.88e-6, 8.77e-8, 5.19e-6, 6.97e-6, 3.65e-6, 3.85e-6, -3.2e-6, -6.34e-6, -3.45e-6, -4.78e-6, -4.27e-6,
      -3.56e-6, -3.6e-6, -7.83e-6, 5.06e-6, 0.000145, -0.113, 0.24, -0.0985, 0.0973, 0.0551, -0.0557, -0.0446, 0.0221, -0.135, 0.27,
      -0.108, -0.168, 0.15, 0.184, -0.0968, -0.0133, 0.268, 0.228, 0.554, -0.025, -0.0632, 0.122, -0.0829, -0.00543, -0.0575, -0.0322,
      -0.0279, 0.0256, -0.315, 0.0404, 0.0729, -0.0134, 0.151, 0.385, 0.0696, 0.0949, 0.155, -0.00379, 0.00554, -0.0192, 0.087, -0.0785,
      0.0414, -0.0411, 0.753, 1.68e-5, -1.35e-5, -1.81e-5, -5.47e-5, 5.93e-6, 3.52e-5, -9.6e-5, -4.32e-5, -4.47e-5, 1.84e-6, -8.95e-7,
      2.49e-5, 1.33e-5, 2.87e-5, -4.62e-5, -3.09e-5, -9.28e-5, 4.18e-5, 2.34e-5, 1.75e-5, 7.51e-5, -5.95e-5, -4.67e-5, 6.92e-6, 8.86e-5,
      -8.38e-5, 6.15e-5, -2.01e-5, -1.12e-5, 5.94e-5, 4.66e-6, 5.84e-5, 8.48e-5, 4.46e-5, 4.69e-5, -4.11e-5, -7.47e-5, -4.2e-5, -5.98e-5,
      -4.96e-5, -4.16e-5, -4.06e-5, -9.21e-5, 5.81e-5, 0.00172, 0.426, -0.00361, -0.0391, -0.111, -0.0832, 0.478, 0.228, 0.00335, 0.00188,
      0.103, 0.103, -0.0189, -0.0364, -0.214, 0.0938, 0.0989, -0.0152, -0.182, -0.0782, -0.0423, -0.135, -0.3, 0.197, -0.17, 0.00699,
      0.0933, -0.0784, 0.136, 0.116, -0.0395, 0.0844, 0.256, 0.111, 0.0139, -0.153, 0.0999, 0.177, 0.00231, 0.0428, -0.154, 0.0901,
      0.0951, -0.0139, 0.00844, -0.831, -0.553, -0.24, 0.0252, -0.0796, 1.26e-5, -0.628, -0.306, -0.0564, 0.0492, -0.217, 0.0708, -0.0315,
      0.0237, -0.00532, -0.139, -0.0299, 0.0432, 0.127, 0.0683, 0.137, 0.207, 0.188, 0.0344, -0.0421, 0.0304, -0.0975, -0.134, 0.0971,
      0.0351, 0.0123, -0.0725, -0.0888, -0.0187, 0.0611, -0.0719, 0.016, -0.0279, 0.0182, -0.0166, 0.0995, -0.0627, -0.0534, 0.0753,
      0.107, 2.01, -0.102, -0.145, -0.0121, 0.0344, -0.108, -0.116, -0.3, 0.36, 0.0886, 0.00856, -0.0702, 0.119, -0.0352, 0.102, -0.202,
      0.0482, 0.194, 0.204, 0.151, 0.144, 0.12, 0.135, 0.0414, -0.0866, -0.0876, 0.0719, 0.039, -0.144, -0.0497, 0.0365, 0.195, -0.111,
      0.0369, 0.0416, 0.116, -0.051, -0.0192, -0.0319, -0.125, 0.178, -0.00491, -0.562, -0.541, 0.391, -0.198, -0.0479, -0.105, 0.0314,
      0.0359, 0.051, 0.0143, -0.136, -0.267, -0.0531, 0.0521, -0.154, -0.171, -0.126, -0.0322, -0.177, 0.633, 0.046, -0.0612, -0.0586,
      0.0586, -0.05, 0.0975, -0.076, 0.181, -0.0627, -0.0355, 0.0613, -0.0379, 0.0908, 0.0396, 0.101, 0.0932, -0.0184, -0.0439, 0.0847,
      -0.00568, -0.31, 0.0154, -0.148, 0.107, -0.0258, -0.136, -0.161, 0.0927, -0.491, -0.0463, 0.0468, 0.21, -0.301, 0.164, -0.13,
      0.0709, 0.04, -0.0337, 0.195, 0.131, -0.423, -0.227, -0.33, 0.117, 0.359, -0.224, 0.231, 0.0992, 0.0872, -0.0356, -0.0331, -0.0743,
      0.048, -0.0945, -0.0117, -0.0931, 0.027, 0.123, 0.08, 0.113, 0.094, 0.0112, -0.037, -0.0336, 0.313, 0.0457, 0.341, -0.0411, 0.101,
      0.0208, 0.022, -0.079, 0.0992, -2.65, 0.127, 0.19, 0.137, 0.107, -0.126, 0.123, -0.385, -0.136, -0.0873, 0.208, -0.0768, 0.112,
      -0.102, 0.207, 0.0769, -0.253, 0.0576, -0.285, -0.0895, -0.0168, 0.0167, 0.00945, 0.0362, 0.00638, 0.136, -0.123, 0.0762, -0.227,
      0.18, 0.0589, 0.213, -0.0479, 0.0259, 0.0476, 0.0664, -0.0507, -0.283, 0.136, -0.0991, 0.0958, 0.00656, -0.102, -0.0647, 0.0998,
      0.24, -1.81e-5, 1.24e-5, 3.1e-5, 8.03e-5, 2.84e-6, -3.32e-5, 0.000113, 6.4e-5, 7.42e-5, 5.53e-6, 3.31e-6, -3.07e-5, -5.94e-6,
      -2.89e-5, 5.11e-5, 1.27e-5, 9.31e-5, -3.64e-5, -2.51e-5, -1.8e-5, -6.49e-5, 6.94e-5, 3.84e-5, -3.45e-6, -8.68e-5, 8.36e-5, -5.92e-5,
      -1.08e-5, 2.1e-5, -5.76e-5, 4.85e-6, -5.5e-5, -8.64e-5, -5.78e-5, -5.27e-5, 4.28e-5, 5.51e-5, 4.38e-5, 4.77e-5, 5.64e-5, 4.66e-5,
      1.43e-5, 7.16e-5, -3.19e-5, -0.00169, -0.104, 0.0658, -0.22, 0.0875, -0.00256, 0.136, 0.0307, -0.187, 0.0123, 0.0229, 0.272, 0.108,
      0.145, 0.169, -0.484, -0.00718, 0.00501, 0.479, 0.209, -0.00646, -0.0779, -0.0253, 0.124, -0.0829, -0.0365, 0.0562, -0.0557, 0.0368,
      -0.0196, 0.0272, -0.0587, 0.348, 0.152, 0.00283, 0.207, -0.225, 0.0615, -0.134, -0.119, -0.029, -0.031, 0.0942, 0.152, -0.0644,
      0.452, -0.593, 0.32, -0.000889, -0.0583, -0.0686, -0.278, 0.0872, 0.0322, -0.117, -0.0328, 0.274, 0.169, -0.619, 0.347, 0.127,
      -0.169, 0.0123, 0.12, 0.156, -0.103, -0.249, 0.0459, -0.0338, 0.0978, -0.15, 0.124, 0.155, 0.0409, -0.232, 0.0458, 0.00266, 0.191,
      0.0934, -0.17, 0.11, -0.172, -0.389, -0.0406, -0.26, 0.0989, 0.107, -0.0545, 0.0797, -0.161, -1.24, -0.0657, 0.192, -0.202, -0.0976,
      0.00872, 0.0421, -0.0584, 0.0612, -0.000219, -0.252, 0.38, -0.0743, 0.006, -0.376, -0.164, 0.0715, 0.0399, 0.352, 0.126, 0.0891,
      0.0373, -0.0407, -0.00683, 0.026, -0.0123, 0.0499, -0.0808, 0.000795, 0.0346, -0.0134, -0.137, 0.439, 0.172, -0.0492, 0.179, 0.155,
      0.0512, -0.0865, 0.0764, -0.173, -0.0742, -0.0364, 0.0948, -0.0608, -0.0922, -0.0395, 0.171, -0.392, 0.009, -0.167, 0.656, 0.135,
      -0.239, 0.05, -0.0255, 0.112, 0.294, 0.129, -0.082, -0.295, 0.0309, -0.00932, -0.0161, 0.0625, -0.0329, 0.0794, -0.15, 0.0454,
      -0.00296, 0.0563, 0.072, -0.132, 0.266, -0.0802, 0.0371, -0.284, 0.373, 0.0246, 0.16, -0.046, -0.14, 0.167, 0.0566, -0.0502, -0.618,
      -0.106, -0.189, 0.272, 0.0609, 1.51, -8.76e-7, 9.1e-7, 1.49e-6, 3.16e-6, -3.61e-7, -2.47e-6, 7.18e-6, 3.65e-6, 3.17e-6, 1.97e-7,
      -2.78e-7, -1.45e-6, -6.87e-7, -1.97e-6, 3.18e-6, 2.33e-6, 6.78e-6, -2.94e-6, -2.03e-6, -1.25e-6, -5.84e-6, 4.29e-6, 3.38e-6,
      -7.64e-7, -6.25e-6, 6.03e-6, -4.75e-6, 2.42e-6, 8.31e-7, -4.54e-6, -1.63e-8, -4.6e-6, -6.05e-6, -2.71e-6, -3.3e-6, 2.74e-6, 5.58e-6,
      2.77e-6, 4e-6, 3.6e-6, 2.95e-6, 3.46e-6, 7.22e-6, -4.75e-6, -0.000126, -0.066, -0.0399, -0.0334, 0.514, -0.3, 0.23, 0.0328, 0.21,
      0.104, 0.0524, -0.104, -0.0275, -0.0103, 0.0587, -0.122, -0.309, 0.131, -0.382, -0.232, -0.0352, -0.0279, 0.0306, -0.0852, 0.11,
      0.00225, 0.0365, -0.0509, 0.0552, -0.438, 0.0405, 0.0847, 0.0519, 0.0228, 0.00945, -0.108, 0.0347, 0.282, -0.00865, 0.117, -0.289,
      -0.0652, 0.0218, 0.139, -0.085, -1.06, -0.212, -0.0975, 0.312, 0.176, 0.0386, -0.0569, -0.143, -0.0699, -0.0501, 0.237, 0.0621,
      0.0217, 0.474, -0.279, -0.145, 0.147, 0.122, 0.0983, -0.0663, 0.00466, 0.106, -0.0492, -0.0125, -0.0685, -0.0475, 0.0704, -0.0295,
      0.0852, 0.25, -0.0208, -0.0198, -0.165, -0.0463, 0.0315, 0.0335, -0.0431, -0.282, 0.834, 0.487, -0.295, 0.0604, 0.0944, 0.0687,
      -0.0413, 1.24, 0.302, 0.167, -0.0221, 0.0427, 0.0168, 0.324, -0.00202, -0.00992, -0.00936, 0.078, 0.0841, -0.0757, -0.0308, 0.0585,
      0.00681, 0.00796, -0.116, 0.155, -0.0154, 0.00592, -0.0634, -0.126, 0.0277, 0.0548, -0.0518, 0.0941, -0.0981, -0.271, 0.0417,
      0.0668, -0.0415, -0.0512, -0.0843, -0.0937, 0.113, -0.0367, -0.0527, 0.0358, 0.0579, -0.125, -0.0671, -0.0249, -0.0178, 0.0297,
      -0.349, -0.014, 0.0244, 0.0504, 0.121, 0.00567, 0.0921, -0.0679, -0.265, -0.119, 0.0159, 0.0441, 0.065, -0.00242, -0.195, 0.22,
      0.389, -0.306, 0.0909, 0.0827, -0.0548, 0.0696, 0.00117, -0.0309, -0.0191, -0.0647, 0.141, -0.0892, -0.0536, 0.21, 0.0212, 0.0185,
      0.122, 0.279, 0.156, 0.0389, -0.00935, 0.322, -0.045, -0.00476, -0.0284, -0.0105, -0.343, -0.0521, 0.263, -0.629, 0.121, -0.0732,
      -0.284, -0.0074, -0.105, 0.0847, -0.663, -0.0013, -0.591, -0.143, 0.104, 0.21, -0.0118, 0.167, 0.132, -0.314, -0.367, 0.254, 0.142,
      -0.164, 0.147, -0.184, -0.00808, 0.0222, 0.0738, 0.145, 0.0127, -0.0285, -0.4, 0.0179, -0.0232, 0.0369, 0.0371, -0.0274, -0.00622,
      -0.0644, 0.331, -0.206, -0.291, -0.0359, 0.00903, -0.268, 0.137, 0.0509, -0.785, -0.108, 0.0691, -0.0169, -0.036, -0.071, -0.291,
      -0.0868, 0.238, -0.0227, -0.103, -0.00705, -0.313, -0.115, 0.0104, 0.0147, -0.133, 0.0862, 0.427, -0.00635, 0.022, 0.111, -0.0301,
      -0.0576, 0.0375, 0.0644, -0.0533, 0.00824, -0.193, -0.0902, -0.0391, -0.424, -0.245, -0.264, -0.0742, -0.297, 0.0441, -0.0151,
      0.114, 0.0708, -0.0832, -0.00989, -0.242, 0.203, 0.181, -0.877, 0.000266, -0.000139, -0.00064, -0.000141, 0.00069, 0.000473,
      -0.00096, -0.000373, -0.000504, -0.000502, -0.000326, -0.000425, -0.000171, -3.8e-5, -0.00051, -0.000713, -0.00149, 0.000637,
      0.000329, 0.000394, 0.0012, -0.000533, -0.0011, 0.000485, 0.00127, -0.00113, 0.000937, -0.00064, -0.00022, 0.00093, -0.000386,
      0.000273, 0.000737, 0.000535, 0.000731, -0.000241, -0.00149, -0.000803, -0.000837, -0.000896, -0.00107, -0.00125, -0.0016, 0.000895,
      0.202, -0.0682, 0.148, 0.107, -0.149, 0.389, -0.14, 0.023, 0.184, 0.158, 0.0565, 0.293, -0.0982, 0.154, 0.233, 0.245, 0.0501,
      -0.275, -0.114, -0.0155, -0.026, 0.00978, -0.00225, -0.164, 0.0455, -0.079, 0.127, -0.062, 0.0619, 0.068, -0.0375, -0.0773, -0.076,
      -0.0859, 0.0983, 0.113, 0.117, 0.00386, 0.0295, 0.0318, -0.000371, -0.00643, 0.03, -0.0502, 0.136, -0.803, 0.00431, -0.0523, 0.0047,
      -0.296, -0.0112, -0.0567, 0.205, 0.298, 0.438, -0.0597, 0.24, -0.0969, 0.0514, 0.359, -0.0111, -0.589, -0.574, 0.015, 0.00236,
      -0.206, -0.126, -0.0319, 0.00978, -0.047, 0.00712, -0.0278, -0.0513, 0.015, -0.0789, -0.0478, -0.134, 0.0185, -0.13, 0.0355, 0.0694,
      -0.0116, -0.0875, -0.0763, -0.0126, 0.0321, -0.00802, 0.274, -0.258, -0.0694, -0.99, -0.186, -0.177, 0.02, 0.0967, -0.106, -0.344,
      -0.134, -0.0721, -0.0783, -0.309, 0.123, -0.0459, -0.0611, -0.0785, -0.0878, -0.0264, -0.0529, 0.171, -0.0768, 0.0287, 0.111,
      0.0354, 0.132, -0.0174, 0.0261, 0.0143, 0.0847, 0.136, 0.14, -0.0063, -0.155, -0.0744, 0.0244, 0.125, 0.0753, 0.017, -0.131,
      -0.0279, -0.00609, -0.0641, -0.111, -0.11, 0.0342, 0.163, 2.34, -0.207, -0.108, 0.29, 0.1, 0.0251, -0.141, 0.129, 0.2, 0.348, 0.181,
      -0.0318, -0.113, -0.0584, 0.000632, -0.23, 0.145, -0.153, 0.189, 0.0409, 0.0673, 0.0806, 0.177, 0.0332, 0.0155, -0.0717, 0.0104,
      0.0507, -0.0523, 0.059, -0.02, 0.087, -0.0775, -0.115, 0.134, -0.0188, -0.000565, 0.128, 0.15, -0.207, 0.00958, -0.062, 0.15,
      0.0466, 0.0977, 0.313, 0.149, 0.254, -0.0463, 0.036, 0.11, 0.141, 0.352, 0.296, 0.0844, 0.00907, 0.0339, 0.305, 0.11, 0.125, 0.0425,
      -0.0301, -0.00709, -0.19, 0.0311, -0.015, 0.0134, -0.0286, -0.0956, 0.0612, -0.0416, 0.112, 0.0319, 0.165, -0.17, -0.0672, -0.00568,
      0.0955, -0.0682, -0.0356, -0.143, 0.056, 0.266, 0.00393, 0.146, -0.0341, -0.00696, 0.119, 0.0838, -0.111, 0.628, -0.218, -0.0906,
      -0.251, -0.0794, 0.182, -0.158, 0.246, -0.156, -0.192, -0.353, 0.158, -0.0638, 0.0929, 0.0585, -0.0107, 0.0937, -0.132, -0.109,
      -0.233, -0.0639, -0.013, -0.014, -0.0441, 0.00695, -0.0916, 0.036, -0.0753, 0.175, -0.0652, 0.0187, -0.277, 0.225, -0.0788, 0.0129,
      0.0589, 0.0583, -0.044, 0.0876, 0.208, -0.133, -0.109, -0.168, -0.0429, -0.132, 0.678, 0.0843, -0.077, -0.24, 0.00677, -0.125,
      0.145, -0.622, -0.224, -0.298, -0.157, 0.0851, 0.275, 0.0855, 0.0641, 0.225, -0.0554, -0.303, 0.277, -0.0192, -0.214, 0.217, -0.432,
      -0.0105, 0.036, -0.0744, 0.189, 0.00849, 0.0534, -0.0723, -0.0304, -0.0682, 0.0832, -0.086, 0.014, -0.0238, -0.0889, 0.224, -0.0875,
      -0.0356, -0.0789, 0.0195, -0.134, 0.301, -0.00657, -0.803, -0.294, -0.304, -0.106, -0.161, -0.1, -0.282, 0.137, 0.199, 0.062, -0.17,
      -0.0126, -0.125, 0.0263, -0.163, -0.0692, 0.0923, 0.00722, 0.258, 0.133, 0.00511, 0.0198, -0.0146, -0.0693, 0.0425, -0.0394, 0.0225,
      -0.123, 0.197, -0.112, -0.0514, -0.107, -0.165, -0.155, -0.0148, -0.145, 0.0466, 0.235, -0.152, 0.123, -0.0442, -0.0138, -0.0377,
      0.0424, -0.0208, -0.513, 0.0106, 0.097, 0.0348, -0.295, 0.219, -0.156, 0.209, 0.454, 0.318, 0.13, 0.136, -0.251, -0.0948, 0.0325,
      0.304, 0.173, -0.259, 0.175, -0.0527, 0.0941, -0.00768, 0.00034, -0.118, 0.00341, -0.1, 0.119, 0.0859, -0.0316, 0.00327, -0.0396,
      -0.053, -0.115, -0.0313, 0.0339, 0.0596, 0.116, 0.095, 0.039, 0.00161, -0.113, 0.101, 0.025, 0.0524, 0.00133, -0.875, -2.12e-6,
      -4.36e-7, -9.72e-6, 2.36e-6, -1.85e-5, 5.53e-6, -7.58e-5, -9.89e-5, -9.07e-5, -2.05e-5, -2.37e-6, -1e-5, -1.7e-5, -1.54e-5, 1.12e-5,
      -6.2e-6, 5.25e-6, -7.55e-6, -3.43e-5, 2.33e-5, 4.4e-5, -4.39e-5, -6.26e-5, 7.5e-5, 3.73e-5, -4.85e-5, -3.34e-5, -3.83e-5, -5e-5,
      6.83e-5, -1.66e-5, 2.47e-5, -1.39e-5, -2.36e-5, 7.21e-5, 1.08e-5, -4.51e-5, -6.54e-5, -6.66e-5, -2.51e-5, -2.1e-5, -3.25e-5,
      -7.17e-5, 3.68e-5, 0.00119, 0.165, 0.0835, -0.146, -0.0452, 0.0844, 0.382, 0.137, -0.142, 0.0799, 0.06, -0.112, 0.0845, 0.176,
      -0.387, 0.305, 0.0877, -0.0732, -0.0792, -0.0227, -0.0509, 0.0227, -0.21, 0.0261, -0.0634, -0.196, 0.142, -0.187, -0.03, 0.139,
      -0.0313, -0.0141, 0.0949, 0.102, 0.0261, -0.0172, 0.12, 0.283, 0.0672, 0.17, -0.446, -0.0916, 0.0519, 0.286, -0.102, 0.182, 0.0469,
      0.155, -0.0386, -0.0207, -0.106, 0.21, 0.0693, 0.29, 0.139, -0.0478, 0.11, 0.159, 0.136, 0.0611, 0.164, -0.713, 0.028, 0.0243,
      0.121, -0.04, 0.0405, -0.0797, 0.042, 0.0206, 0.0629, 0.0656, -0.0657, 0.0252, -0.154, -0.0828, -0.0236, -0.0299, 0.0215, 0.112,
      -0.0255, 0.0464, 0.246, 0.00956, 0.14, -0.144, -0.0503, 0.172, 0.157, -0.102, 0.235, -0.437, -0.102, 0.0422, -0.0545, -0.142,
      -0.605, -0.237, -0.034, 0.0252, -0.126, -0.012, 0.0598, 0.0266, 0.0865, -0.2, -0.0592, 0.097, -0.186, 0.0764, -0.0154, 0.211, 0.195,
      -0.0208, -0.0726, 0.132, -0.153, -0.0205, 0.184, -0.0808, -0.0747, 0.00531, -0.0283, 0.0518, 0.0524, -0.148, 0.0445, -0.0202,
      -0.0264, -0.107, 0.104, 0.0686, 0.00229, -0.029, 0.0496, 1.02, -8.68e-7, 4.44e-7, -5.83e-6, 4.55e-6, -1.19e-5, 5.19e-6, -4.8e-5,
      -6.5e-5, -5.9e-5, -1.28e-5, -1.5e-6, -6.45e-6, -9.73e-6, -8.31e-6, 1.02e-5, -4.88e-6, 4.52e-6, -5.15e-6, -2.45e-5, 1.48e-5, 2.7e-5,
      -3.05e-5, -4.3e-5, 5.2e-5, 2.36e-5, -3.16e-5, -2.25e-5, -2.57e-5, -3.1e-5, 4.78e-5, -1.08e-5, 1.69e-5, -8.84e-6, -1.54e-5, 4.78e-5,
      8.7e-6, -2.97e-5, -4.1e-5, -4.28e-5, -1.5e-5, -1.08e-5, -2.05e-5, -4.68e-5, 2.69e-5, 0.000674, 0.133, 0.0943, -0.0435, -0.479,
      0.196, 0.108, 0.0373, 0.104, 0.0497, -0.0397, -0.0176, 0.271, 0.0451, 0.101, 0.0544, 0.0666, -0.19, -0.0231, -0.0353, -0.0136,
      -0.0248, -0.0454, -0.0537, -0.0169, 0.0204, -0.03, -0.0228, 0.0724, 0.0952, -0.0382, 0.00583, 0.104, 0.0254, -0.0732, -0.0198,
      -0.196, 0.0217, -0.175, -0.0953, -0.0695, -0.0687, -0.116, -0.0388, 0.0463, 0.338, -0.176, -0.00933, 0.292, 0.337, 0.0997, -0.105,
      -0.506, 0.224, -0.163, 0.507, -0.0132, -0.507, 0.418, 0.188, -0.255, -0.0155, 0.0197, 0.0812, 0.294, 0.0625, 0.38, 0.0492, 0.0791,
      0.103, -0.073, 0.0198, -0.0935, -0.0636, -0.32, 0.0284, 0.174, -0.0583, -0.176, 0.199, -0.091, 0.0293, -0.0623, 0.125, -0.299,
      0.229, -0.103, 0.28, 0.0409, 0.165, 1.33, 0.31, -0.369, 0.247, -0.0343, 0.0302, 0.0708, -0.0641, 0.0931, 0.155, -0.145, -0.14,
      -0.131, 0.309, -0.211, -0.274, 0.162, 0.0328, -0.197, -0.306, 0.0414, 0.259, 0.0121, 0.107, 0.0158, 0.0777, -0.0108, -0.11, -0.136,
      0.238, -0.0388, 0.0482, -0.168, -0.212, -0.0361, -0.115, 0.148, 0.0758, -0.136, -0.021, 0.133, -0.126, 0.137, -0.18, 0.101, -1,
      -0.111, 0.269, -0.199, 0.198, -0.361, 0.0847, 0.0494, -0.266, 0.117, -0.249, 0.158, 0.202, -0.12, -0.29, 0.00252, 0.0652, 0.0185,
      0.232, 0.0867, -0.0495, -0.0552, 0.138, 0.0654, -0.0238, -0.0475, 0.15, -0.087, -0.0704, 0.0405, -0.0343, -0.151, 0.379, 0.19,
      -0.0436, 0.0215, -0.186, 0.321, -0.19, 0.137, -0.0319, -0.182, 0.00172, 0.0767, -0.128, -0.86, 7.39e-6, 2.05e-6, 3.13e-5, -7.08e-6,
      5.7e-5, -2.15e-5, 0.00025, 0.000332, 0.000302, 6.7e-5, 7.98e-6, 3.53e-5, 5.39e-5, 4.9e-5, -4.55e-5, 2.66e-5, -1.47e-5, 2.79e-5,
      0.000122, -7.57e-5, -0.000142, 0.000151, 0.000223, -0.000268, -0.000124, 0.000162, 0.00011, 0.00013, 0.000163, -0.000244, 5.52e-5,
      -8.63e-5, 4.68e-5, 7.86e-5, -0.000247, -4.12e-5, 0.000151, 0.000215, 0.00022, 8.04e-5, 6.32e-5, 0.000108, 0.000239, -0.000127,
      -0.00377, 0.0835, 0.0457, -0.033, -0.00208, -0.0541, 0.26, 0.137, 0.346, -0.0398, 0.257, -0.0326, -0.184, -0.325, 0.178, 0.0729,
      -0.0542, -0.0152, 0.573, 0.196, 0.0403, 0.0939, -0.0102, 0.0219, 0.0748, -0.018, 0.0362, 0.418, -0.645, 0.135, 0.176, -0.349,
      -0.118, -0.0504, 0.0871, -0.125, 0.186, -0.0545, 0.255, -0.113, -0.0184, 0.102, -0.0791, 0.155, 0.124, -1.25, 4.77e-6, 4.37e-6,
      2.47e-5, -1.44e-5, 4.73e-5, -1.74e-5, 0.000201, 0.000273, 0.000248, 5.14e-5, 6.13e-6, 2.16e-5, 3.78e-5, 3.03e-5, -4.53e-5, 1.79e-5,
      -1.25e-5, 2.04e-5, 0.000106, -6.05e-5, -0.000112, 0.000127, 0.000179, -0.000221, -9.52e-5, 0.00013, 8.92e-5, 0.000108, 0.000124,
      -0.000202, 4.37e-5, -6.7e-5, 3.57e-5, 6.62e-5, -0.000199, -3.71e-5, 0.000122, 0.000169, 0.000179, 6.22e-5, 4.21e-5, 8.06e-5,
      0.000189, -0.000113, -0.00263, -2.07e-6, -5.84e-7, -8.54e-6, 2.45e-7, -1.63e-5, 3.15e-6, -6.48e-5, -8.15e-5, -7.59e-5, -1.76e-5,
      -2.08e-6, -8.38e-6, -1.55e-5, -1.43e-5, 7.34e-6, -4.57e-6, 3.41e-6, -6.38e-6, -2.66e-5, 2.05e-5, 3.83e-5, -3.59e-5, -5.23e-5,
      6.19e-5, 3.18e-5, -4.01e-5, -2.81e-5, -3.2e-5, -4.33e-5, 5.66e-5, -1.41e-5, 2.07e-5, -1.17e-5, -2.02e-5, 6.13e-5, 7.65e-6, -3.76e-5,
      -5.66e-5, -5.71e-5, -2.21e-5, -1.97e-5, -2.79e-5, -5.98e-5, 2.97e-5, 0.00107, -0.218, 0.21, 0.104, -0.215, 0.059, -0.0702, -0.187,
      0.16, 0.0163, -0.15, 0.313, -0.00579, -0.0089, -0.245, -0.119, 0.247, -0.156, 0.28, 0.00142, 0.179, 0.143, -0.0243, -0.0456,
      0.00226, -0.03, -0.0172, -0.0805, 0.0169, 0.151, 0.0728, 0.0231, 0.464, 0.206, -0.1, 0.0853, 0.197, -0.000199, -0.0159, -0.123,
      -0.0801, -0.144, -0.019, 0.0484, 0.0658, 0.292, -0.00714, -0.156, -0.0142, -0.0961, 0.049, 0.0666, 0.0452, 0.137, -0.0912, 0.0443,
      -0.2, -0.0233, -0.298, -0.0951, 0.574, 0.0291, -0.0581, -0.422, -0.24, -0.139, -0.163, -0.102, -0.0463, -0.0392, -0.0419, -0.00709,
      0.0616, 0.00651, 0.0852, 0.00116, 0.0754, -0.316, -0.103, 0.118, -0.103, 0.109, -0.0795, -0.0295, 0.105, -0.161, 0.0464, -0.195,
      -0.08, -0.032, -0.835, 0.00105, 0.00127, 0.000379, 0.00108, -0.000662, 0.000652, 0.000228, -0.000451, -0.000846, -0.000152,
      0.000325, -0.000463, -0.000615, -0.00118, -0.000116, 0.000478, 0.00117, -0.000309, 0.000425, 0.000456, -6.65e-5, 0.00121, -0.000593,
      0.000584, 0.00155, -0.000985, -0.000928, 0.00036, -0.00131, -0.000228, -1.71e-5, 0.000202, -2.4e-6, -1.68e-5, 0.00137, -0.000714,
      -0.00126, -0.000451, -0.000213, -1.64e-5, -0.000357, -0.000427, 0.000403, 0.000686, 3.55, -0.0264, -0.0578, 0.0754, -0.0822, 0.173,
      -0.629, -0.156, 0.144, -0.108, -0.0158, -0.134, -0.0616, 0.0907, 0.17, 0.154, -0.118, 0.152, -0.00462, 0.121, 0.065, 0.0171, 0.278,
      -0.134, 0.111, -0.00121, -0.0939, 0.103, -0.178, -0.156, -0.0879, 0.121, -0.447, -0.184, -0.069, 0.0768, 0.232, -0.0326, -0.00262,
      -0.0625, 0.414, 0.0814, 0.0392, -0.115, -0.0996, -0.602, 0.0219, 0.183, 0.016, -0.146, -0.154, 0.143, -0.063, -0.243, 0.104, -0.183,
      0.204, 0.0635, -0.205, -0.199, -0.208, 0.244, -0.000904, 0.371, 0.0801, -0.0434, 0.0376, -0.111, 0.0901, 0.0372, -0.123, 0.0582,
      -0.0512, 0.118, -0.00384, -0.0666, -0.143, 0.25, -0.0134, 0.0168, 0.00629, -0.0949, -0.25, 0.275, 0.196, -0.245, -0.0203, 0.189,
      0.435, -0.163, -0.879, -0.181, -0.194, 0.375, 0.0646, 0.0391, -0.556, 0.0333, 0.109, 0.0727, 0.0113, -0.0124, -0.229, -0.206,
      0.0635, 0.231, -0.0947, -0.142, -0.0896, -0.0907, -0.0212, -0.0382, 0.0713, -0.0572, 0.0559, -0.0743, 0.115, 0.24, -0.187, -0.00801,
      -0.0232, 0.258, -0.212, -0.00401, -0.401, -0.0205, 0.0943, -0.495, -0.0772, 0.00365, 0.485, 0.0758, 0.392, -0.0964, -0.151, -1.96,
      -0.158, 0.0377, 0.279, 0.00884, 0.065, -0.0913, 0.229, -0.137, 0.441, 0.179, -0.0524, -0.0806, 0.172, -0.213, -0.185, 0.271, 0.295,
      -0.163, -0.148, 0.0123, -0.0121, -0.0177, -0.0138, -0.0461, -0.109, -0.0265, -0.03, 0.129, 0.457, -0.0501, -0.0125, -0.0654, -0.15,
      0.045, -0.0656, -0.0209, -0.431, 0.494, 0.381, -0.0977, -0.0084, 0.258, 0.069, -0.165, 0.915, -0.059, -0.0668, 0.0401, 0.253,
      -0.0572, -0.0342, -0.0542, -0.3, -0.0611, 0.0708, -0.0709, 0.0509, -0.0474, 0.00984, -0.0332, 0.000186, 0.151, -0.316, -0.0596,
      -0.0769, -0.071, -0.00655, 0.00754, 0.0569, -0.0136, -0.0215, -0.0489, 0.0353, -0.122, -0.0336, 0.0943, -0.0781, -0.0646, -0.0558,
      -0.0591, -0.0436, -0.00279, 0.00229, -0.0475, 0.0487, 0.0465, 0.0599, -0.0695, -0.0637, -0.777, -0.0262, -0.000608, 0.0389, -0.279,
      -0.0625, -0.0578, 0.131, 0.218, 0.389, -0.109, 0.21, -0.00486, 0.153, 0.478, -0.0972, -0.65, -0.554, -0.0959, -0.0548, -0.218,
      -0.0918, -0.0848, 0.00799, -0.0777, 0.0237, -0.0619, -0.0523, 0.0248, -0.0599, -0.0596, -0.127, -0.0453, -0.103, 0.00853, 0.0618,
      -0.0454, -0.116, -0.0851, -0.0306, 0.0588, -0.0102, 0.256, -0.251, -0.0565, -0.875, -0.504, -0.138, 0.0143, 0.0855, -0.00707,
      -0.434, -0.3, -0.0406, 0.119, -0.195, -0.0615, 0.0267, 0.0732, 0.105, -0.0645, -0.0412, 0.122, 0.209, 0.0279, 0.0725, 0.118, 0.297,
      -0.168, 0.19, -0.0527, -0.0515, -0.00224, -0.092, 0.0526, 0.0374, -0.11, -0.176, 0.00171, 0.0967, 0.181, 0.082, -0.13, 0.0867,
      0.032, 0.115, -0.25, -0.138, 0.0768, 0.0173, 1.29, -0.0154, -0.166, -0.162, 0.0462, -0.0438, 0.319, 0.187, -0.122, 0.0893, 0.121,
      0.0898, -0.0313, -0.0622, 0.136, -0.124, -0.0678, -0.0432, -0.0618, 0.0284, -0.0705, -0.105, 0.0893, 0.0246, -0.05, -0.0268, 0.0194,
      -0.0635, 0.281, 0.0267, 0.0318, 0.252, 0.622, 0.295, -0.00877, 0.083, -0.108, -0.0435, -0.0976, -0.0607, -0.0544, 0.00346, 0.0719,
      -0.0736, -0.125, -1.35, 0.0163, 0.126, 0.0339, -0.07, -0.0379, -0.00377, -0.195, 0.142, -0.0429, 0.0371, 0.0834, -0.0611, -0.0201,
      -0.0211, 0.00855, 0.228, -1.29, -0.00715, 0.0343, 0.212, 0.252, -0.0733, -0.0362, -0.0768, -0.0116, 0.0468, 0.0187, -0.0203, 0.132,
      0.0109, 0.0593, -0.0115, 0.0102, -0.0473, 0.0583, 0.0538, 0.000995, -0.0525, -0.141, -0.00888, 0.00785, -0.0736, 0.0276, 0.0318,
      1.03, -0.187, 0.0549, 0.156, -0.0366, 0.253, -0.00824, 0.152, 0.161, 0.163, 0.106, 0.208, -0.0228, 0.14, 0.292, 0.123, 0.0402,
      -0.187, -0.207, 0.133, -0.00957, 0.0159, 0.103, -0.142, 0.0277, 0.0409, -0.0468, -0.128, 0.176, 0.0826, 0.0609, 0.0276, 0.0813,
      -0.063, 0.132, 0.106, 0.194, -0.133, 0.135, 0.0365, 0.0424, 0.00672, -0.0278, -0.0898, 0.192, -0.799, 0.0609, -0.148, -0.075,
      0.0633, 0.0748, 0.107, -0.348, -0.127, -0.0736, -0.185, -0.0395, -0.000419, 0.558, -0.544, -0.0968, 0.0773, -0.0334, 0.0129,
      -0.0112, 0.0764, 0.159, -0.0683, 0.0415, 0.0141, 0.000512, 0.0701, -0.0404, 0.0868, 0.425, -0.0359, -0.0555, -0.0513, -0.00393,
      0.00153, 0.00294, 0.036, 0.0854, 0.602, 0.684, -0.0748, 0.101, 0.0993, 0.0046, -0.0399, -1.39, 0.332, 0.0394, -0.0432, 0.0518,
      0.0575, 0.624, 0.209, 0.0795, 0.167, 0.436, -0.361, 0.0343, -0.0395, 0.148, 0.0561, -0.211, 0.196, -0.152, 0.0422, -0.000408,
      -0.202, 0.0301, -0.0063, 0.0473, -0.0511, -0.0641, 0.196, -0.168, -0.0325, 0.0354, 0.148, 0.145, 0.0293, 0.00356, -0.0241, -0.0371,
      0.107, -0.0462, 0.0355, -0.00619, 0.0938, 0.0701, -0.107, -0.194, -3.35, 0.105, 0.171, 0.0418, -0.0425, 0.0374, 0.0511, 0.332,
      -0.372, -0.0513, -0.0319, 0.0353, -0.142, -0.0466, -0.127, 0.251, 0.0238, -0.196, -0.178, -0.102, -0.117, -0.134, -0.0997, -0.0675,
      0.0724, -0.102, -0.00748, -0.0765, 0.163, 0.0993, -0.0663, -0.227, 0.156, -0.0205, -0.0688, -0.11, -0.0261, -0.139, -0.0517, 0.0672,
      -0.0596, 0.00515, 0.549, 0.599, -0.339, 0.217, 0.018, -0.00999, 0.195, -0.0644, 0.0947, 0.104, -0.34, -0.274, 0.071, 0.276,
      -0.00526, -0.0492, -0.0714, -0.042, 0.0729, 0.225, -0.158, 0.0104, 0.116, 0.000669, -0.0632, -0.0748, -0.011, 0.0156, 0.276, -0.164,
      -0.00537, -0.154, 0.179, -0.0346, 0.209, 0.184, 0.0368, 0.0558, 0.0528, 0.272, -0.568, 0.209, -0.0204, 0.0626, -0.0414, -0.132,
      -0.293, 0.0707, -1.38, 0.0566, -0.144, 0.199, 0.0915, -0.0141, -0.0126, -0.588, -0.0799, 0.195, 0.0506, -0.168, -0.0322, -0.169,
      0.0344, 0.117, -0.206, 0.174, 0.00573, 0.147, 0.169, 0.0896, 0.0503, -0.0308, -0.0357, 0.149, -0.143, 0.106, -0.167, 0.0666,
      -0.0717, 0.276, 0.0624, 0.0992, -0.0239, 0.0105, -0.0105, -0.817, -0.0167, -0.113, 0.178, -0.0573, -0.436, -0.142, 0.157, 1.45,
      -1.71e-6, 3.72e-6, -2.61e-5, 2.52e-5, -4.99e-5, 2.85e-5, -0.000222, -0.000307, -0.000276, -5.84e-5, -6.59e-6, -3.1e-5, -4.31e-5,
      -3.77e-5, 5.12e-5, -2.28e-5, 1.87e-5, -2.51e-5, -0.000117, 6.65e-5, 0.000122, -0.000142, -0.000205, 0.000248, 0.000108, -0.000149,
      -0.000106, -0.000119, -0.000143, 0.000217, -4.98e-5, 7.86e-5, -4.05e-5, -6.94e-5, 0.00022, 4.3e-5, -0.00014, -0.000185, -0.000195,
      -6.69e-5, -4.41e-5, -9.4e-5, -0.00022, 0.000116, 0.00301, -0.0927, -0.00566, 0.024, 0.26, -0.0198, 0.0117, 0.463, -0.146, -0.0929,
      0.0105, 0.297, -0.026, -0.0897, 0.0748, 0.0108, 0.0169, -0.215, 0.105, 0.108, -0.161, -0.0699, 0.116, -0.00987, -0.0108, 0.0302,
      0.0917, -0.221, 0.219, 0.0711, -0.0708, -0.139, 0.504, 0.0429, -0.103, -0.00279, -0.455, -0.019, 0.0719, 0.0374, 0.00748, -0.0121,
      -0.0647, 0.135, 0.198, -0.496, 0.00192, 0.00211, 0.002, 0.0059, -0.00368, 0.000745, 0.00344, 0.00262, 0.00167, -0.000106, 0.00123,
      0.0018, 0.00278, 0.00126, -0.00225, -0.00246, 0.00319, -0.00187, -0.00021, 0.00136, -0.00226, 0.00314, 0.00123, -9.04e-5, 0.00104,
      -0.000186, -0.00181, 0.00105, -0.000341, -0.000116, 0.00206, -0.000353, -0.00253, 0.00346, 0.00378, -0.00257, -0.000839, -0.00295,
      -0.00074, 0.00181, 0.000834, 0.000951, 0.000482, 0.000703, 1.99, -0.00108, -0.00134, -0.000439, -0.00115, 0.000764, -0.000649,
      -0.000308, 0.0004, 0.000809, 0.000118, -0.000361, 0.000434, 0.000585, 0.00121, 0.000161, -0.000458, -0.00124, 0.00036, -0.000469,
      -0.000505, 0.000109, -0.00134, 0.000586, -0.000585, -0.00157, 0.000996, 0.000957, -0.000418, 0.00135, 0.000293, -4.79e-5, -0.000212,
      4.45e-5, -8.92e-5, -0.00146, 0.000765, 0.00129, 0.000455, 0.000233, -1.09e-5, 0.000338, 0.000436, -0.000422, -0.000699, -3.41,
      0.0477, -0.232, 0.131, 0.00849, 0.0458, -0.0158, 0.334, 0.297, 0.266, 0.094, -0.172, -0.177, -0.0569, -0.0523, -0.228, -0.133,
      -0.0853, 0.327, 0.171, 0.0578, -0.0799, 0.269, 0.00196, -0.0124, -0.139, 0.163, 0.112, -0.108, -0.0932, 0.00433, 0.0128, -0.0989,
      -0.0682, 0.0234, -0.0712, 0.0835, 0.113, 0.136, -0.0766, -0.0163, -0.0389, 0.0137, -0.0384, 0.0976, -0.2, -0.0656, 0.0502, -0.283,
      -0.468, 0.0698, 0.00743, -0.187, -0.0338, 0.0574, -0.106, -0.168, 0.032, -0.366, -0.134, -0.135, 0.0514, 0.246, -0.236, 0.129,
      -0.00473, -0.104, 0.077, -0.0481, 0.0494, -0.013, 0.0577, 0.101, -0.0375, -0.0919, 0.0709, 0.0496, 0.108, 0.0063, -0.125, 0.0348,
      -0.0723, 0.0465, -0.351, -0.149, -0.0383, -0.0837, -0.0237, 0.0629, -0.199, -0.0538, -0.101, -0.0123, 0.254, -0.198, 0.121, -0.256,
      0.0204, 0.15, 0.0115, 0.00409, 0.229, -0.215, -0.177, -0.299, 0.0481, 0.497, -0.052, 0.149, 0.18, 0.00931, -0.0516, 0.137, -0.154,
      0.224, 0.128, -0.0975, 0.023, 0.0232, 0.159, 0.0438, 0.0972, -0.144, -0.0297, -0.0128, -0.152, 0.152, -0.0358, 0.211, 0.0425, 0.327,
      0.165, -0.00075, -0.0847, 0.198, 0.0478, 0.0356, 0.0375, 0.121, -0.232, 0.384, -0.261, -0.154, -0.343, -0.14, 0.0159, 0.0749,
      0.00266, -0.0832, -0.127, 0.175, 0.344, -0.228, 0.545, 0.318, 0.03, 0.0527, -0.0815, 0.0958, -0.195, -0.0624, -0.132, 0.0465,
      -0.0224, 0.322, 0.00301, -0.0118, -0.235, 0.0228, -0.0611, 0.0504, -0.113, -0.216, 0.127, -0.168, 0.287, 0.143, 0.0638, -0.153,
      0.0638, 1.4, 0.239, 0.203, 0.148, -0.0906, -0.00728, 0.227, -0.0932, 0.0159, 0.117, 0.337, -0.121, 0.131, -0.0754, -0.128, 0.0279,
      0.308, -0.115, -0.161, 0.247, -0.0219, -0.0964, -0.0561, -0.0556, -0.0213, -0.0301, 0.0543, 0.0128, -0.127, -0.0914, -0.0161, 0.302,
      -0.0775, -0.0442, -0.0972, -0.12, 0.0108, 0.15, -0.037, -0.145, 0.276, 0.178, 0.198, 0.0291, -0.0467, -0.122, -0.411, 0.204, 0.424,
      -0.00438, 0.0649, -0.481, 0.0324, 0.185, 0.119, 0.103, -0.0667, -0.188, -0.226, 0.411, -0.161, 0.00417, -0.0457, 0.069, 0.0637,
      0.00292, 0.204, 0.302, -0.0275, -0.0207, 0.156, -0.0362, 0.00844, 0.000794, -0.158, 0.00777, 0.216, -0.109, 0.00977, -0.0898,
      -0.0625, -0.0948, 0.0475, -0.132, -0.11, 0.664, 0.0607, 0.0994, -0.19, -0.051, -1.54, -2.06e-5, -2.64e-6, -6.93e-5, 1.16e-5,
      -0.000139, 2.59e-5, -0.000517, -0.000639, -0.000591, -0.000139, -1.65e-5, -5.84e-5, -0.000122, -0.000113, 5.94e-5, -4.25e-5,
      2.98e-5, -4.81e-5, -0.000222, 0.000157, 0.000304, -0.000281, -0.000433, 0.000515, 0.000257, -0.000327, -0.00023, -0.000254,
      -0.000344, 0.000458, -0.000112, 0.000167, -9.32e-5, -0.000163, 0.000509, 5.87e-5, -0.000309, -0.000448, -0.000455, -0.000177,
      -0.000162, -0.000214, -0.000465, 0.000246, 0.0087, -0.252, 0.095, -0.145, -0.198, 0.0559, -0.0551, -0.0657, 0.0284, -0.0114,
      -0.0958, 0.171, 0.171, -0.334, 0.256, -0.666, 0.0146, -0.0624, -0.112, 0.278, -0.0981, 0.0279, -0.124, -0.0112, 0.109, -0.0464, 0.2,
      0.0144, 0.0372, -0.336, 0.0384, 0.0566, 0.264, 0.0612, -0.0482, 0.0121, -0.0351, -0.158, -0.252, -0.161, 0.0301, 0.0525, -0.0487,
      0.0808, -0.268, -0.905, -2.44e-6, -1.76e-6, -9.07e-6, 1.9e-7, -1.66e-5, 3.62e-6, -6.92e-5, -8.93e-5, -8.21e-5, -1.84e-5, -2.18e-6,
      -8.38e-6, -1.55e-5, -1.38e-5, 9.15e-6, -5.38e-6, 3.51e-6, -6.17e-6, -3.06e-5, 2.13e-5, 4.04e-5, -3.93e-5, -5.64e-5, 6.74e-5,
      3.27e-5, -4.24e-5, -2.86e-5, -3.43e-5, -4.51e-5, 6.15e-5, -1.48e-5, 2.2e-5, -1.26e-5, -2.17e-5, 6.51e-5, 9.3e-6, -4e-5, -5.96e-5,
      -6.06e-5, -2.31e-5, -1.97e-5, -2.89e-5, -6.43e-5, 3.28e-5, 0.00108, -0.143, -0.203, 0.0432, -0.00234, -0.0841, -0.152, -0.382,
      -0.211, -0.0325, -0.049, 0.0199, -0.32, -0.174, -0.184, -0.124, 0.0543, 0.0497, 0.166, -0.0648, 0.00458, -0.00538, -0.00473, 0.0601,
      -0.0515, 0.017, -0.0946, 0.0195, -0.175, 0.0768, 0.058, -0.082, -0.0633, -0.0218, 0.129, 0.198, -0.0129, -0.263, -0.0115, -0.182,
      0.0572, -0.109, -0.127, -0.00478, 0.0546, -0.943,
    ],
    struck: [
      -1.52e-5, -1.61e-5, -0.151, 0.419, 0.387, 0.0678, -0.56, -0.548, 6.53e-7, -0.268, -0.325, -0.423, -0.356, -0.256, -0.336, 0.447,
      -1.26e-6, 0.501, 0.504, -0.454, -2.44e-6, 0.268, -3.07e-5, 0.267, -0.333, -0.437, 0.275, 0.461, -0.265, 2.94e-5, 0.356, -0.457,
      -0.306, 0.517, 2.21e-6, 0.325, 0.602, 0.187, -0.295, -0.656, 0.309, -0.000729, 0.237, 0.488, -0.219, 0.272, -0.286, 0.303, -0.48,
      0.269, 0.33, -2.53e-5, 0.305, -0.311, -0.291, -1.6e-5, -0.2, 0.523, -0.325, -0.339, 8.26e-5, 0.468, 6.86e-5, -2.22e-5, -0.313,
      -0.302, -0.156, -0.344, -0.326, -0.442, 0.609, 0.204, 0.521, -0.308, 0.321, -0.532, 0.201, -0.468, 0.491, 0.441, 0.455, -0.48,
      -7.2e-5, 0.305, -0.0641, 0.134, 0.268, -0.314, -0.301, -0.406, -0.253, -0.534, -0.000173, -0.395, -2.34e-5, 0.34, 0.0588, 0.0235,
      -0.23, -0.322, 0.177, 0.313, -0.0171, -0.204, -0.0386, 0.269, -0.0611, -0.0944, -0.12, 0.0664, 0.154, 0.122, -0.0724, -0.224, 0.013,
      -0.0589, -0.114, -0.0853, 0.00591, 0.0292, -0.274, 0.101, -0.00841, 0.0069, -0.0551, 0.0266, -0.0987, 0.262, 0.133, -0.126, -0.0479,
      0.163, 0.193, 0.0932, -0.0407, -0.358, -0.0439, 0.0904, 0.0314, -0.169, -1.61,
    ],
    among: [
      8.65e-6, 1.02e-5, -0.101, 0.357, 0.352, -0.0183, -0.457, -0.0682, -2.87e-7, -0.101, -0.305, -0.243, -0.377, -0.275, -0.345, 0.236,
      6.71e-7, 0.182, 0.0803, -0.282, 1.44e-6, 0.28, 1.94e-5, 0.255, -0.273, -0.0784, 0.248, 0.151, -0.217, -2.01e-5, 0.301, -0.383,
      -0.246, 0.475, -1.18e-6, 0.224, 0.29, 0.0901, -0.241, 0.11, 0.358, 0.000634, 0.233, 0.0992, -0.276, 0.0732, -0.258, 0.28, 0.0542,
      0.244, 0.106, -1.94e-5, 0.3, -0.262, -0.211, -1.22e-5, -0.112, 0.318, -0.281, -0.329, 6.32e-5, 0.338, 5.33e-5, -1.7e-5, -0.197,
      -0.302, -0.00271, -0.369, -0.317, -0.443, 0.0545, -0.0307, 0.136, -0.281, 0.268, -0.0994, 0.244, -0.245, 0.434, 0.0946, 0.21,
      -0.181, -5.43e-5, 0.285, -0.0116, 0.0014, 0.196, -0.133, -0.248, -0.345, -0.316, -0.314, -0.000136, -0.33, -1.82e-5, 0.273, 0.0836,
      0.0711, -0.196, -0.15, 0.159, 0.202, 0.391, -0.107, -0.0858, 0.171, -0.147, -0.133, 0.109, -0.0153, 0.235, -0.0582, 0.0294, 0.0165,
      -0.095, 0.0456, 0.0534, 0.0558, -0.124, -0.0652, -0.00254, 0.00165, -0.045, -0.0562, -0.156, -0.00982, 0.0555, 0.218, 0.153, -0.137,
      0.0173, 0.117, -0.0648, 0.128, -0.0598, -0.126, -0.0718, -0.255, -0.0341, 0.0741, 0.548,
    ],
  },
  2: {
    mean: [
      -4.97, 0.165, -1.69, 0.246, 0.222, -4.08, -2.44, 1.45, 0.358, 0.164, 0.2, 0.15, -0.733, 0.851, 0.438, 1.28, 0.999, 0.103, 0.321,
      0.274, 1.1, -3.17, 0.149, -0.784, 0.249, -1.17, -0.0944, 0.0716, 0.634, 0.364, 0.17, 0.125, 0.0682, 0.0505, 0.684, 1.07, 0.961,
      -0.982, -1.16, 0.628, 0.627, -1.98, -1.22, -0.636,
    ],
    spread: [
      2.04, 2.07, 1.76, 0.583, 0.497, 2.22, 1.3, 1.16, 0.908, 0.268, 1.7, 0.854, 1.27, 1.09, 0.239, 1.04, 0.975, 0.558, 0.407, 1.28,
      0.862, 1.18, 0.357, 1.97, 0.433, 2.34, 0.269, 0.216, 1.03, 0.261, 0.282, 0.951, 0.91, 0.174, 0.355, 0.984, 0.644, 1.24, 1.1, 0.373,
      0.391, 2.5, 2.25, 2.62,
    ],
    units: [
      -0.0161, 0.0992, -0.0872, -0.0509, 0.0694, -0.0388, 0.262, -0.0111, -0.13, -0.181, 0.12, -0.0587, 0.13, -0.0643, -0.182, 0.0561,
      -0.157, -0.0972, -0.183, -0.126, -0.172, -0.00319, 0.0347, 0.00208, -0.184, 0.183, -0.0308, 0.0451, 0.0532, 0.084, -0.234, -0.0709,
      -0.0491, 0.0368, -0.0819, 0.0916, 0.565, -0.0605, 0.0626, 0.141, 0.14, 0.453, 0.268, -0.199, -0.794, -3.66e-7, 9.26e-8, -5.5e-6,
      1.26e-5, -6.99e-6, 1.03e-6, 2.76e-6, 4.43e-6, -2.16e-6, -5.33e-6, -6.72e-7, -5.71e-6, -2.99e-6, 2.71e-6, 3.16e-6, -2.99e-7, 1.46e-6,
      1.62e-6, -1.06e-7, 6.79e-6, -2.93e-6, -2.26e-6, 2.4e-6, 2.58e-6, -5.32e-6, 4.28e-6, -2.06e-6, -9.7e-6, -1.02e-5, -3.03e-7, -5.07e-6,
      4.12e-6, 1.9e-7, -4.52e-6, -4.39e-6, -5.04e-6, 7.6e-6, 1.83e-6, 1.05e-5, -3.63e-6, -9.03e-7, -2.87e-6, 5.13e-6, -6.59e-6, -0.000189,
      0.0414, 0.0959, -0.0826, 0.178, -0.158, 0.28, -0.0574, -0.555, -0.671, 0.0288, -0.111, 0.0615, 0.0237, 0.0727, 0.0203, 0.0555,
      0.365, -0.0842, 0.00421, 6.53e-6, 0.0952, -0.15, 0.0178, -0.12, -0.0525, -0.000727, -0.0349, -0.011, -0.366, -0.0169, 0.0563,
      -0.0553, 0.0215, -0.0519, 0.00756, 0.0364, 0.196, 0.12, -0.0157, -0.0495, -0.0272, 0.0651, 0.268, -0.0234, 0.338, -0.202, 0.105,
      0.0589, -0.0187, -0.214, -0.244, -0.0852, 0.0977, -0.0255, -0.0716, 0.0089, -0.0133, -0.0716, 0.616, -0.128, -0.148, -0.000742,
      -0.0869, 0.0282, -0.155, -0.0293, 0.0739, 0.0374, -0.0206, -0.109, -0.0607, -0.0214, 0.186, -0.449, 0.0142, -0.101, -0.000459,
      -0.278, -0.231, -0.0111, -0.0796, -0.509, -0.068, -0.129, 0.00372, 0.0988, 0.435, 0.19, -0.248, 0.961, -0.0565, 0.103, 0.0325,
      -0.293, -0.0398, -0.0722, 0.7, -0.515, 0.152, -0.257, 0.114, 0.0445, -0.158, -0.144, -0.119, -0.13, -0.209, -0.114, -0.0285, -0.401,
      -0.367, -0.15, 0.0486, -0.0419, -0.055, 0.0495, -0.0278, 0.106, 0.272, 0.0376, -0.402, 0.349, 0.0331, -0.0565, 0.0627, 0.0508,
      -0.199, 0.368, -0.139, 0.0256, 0.0898, 0.0567, 0.271, 0.217, 0.328, -0.0895, 0.0815, 0.311, 0.0562, 0.0219, 0.0221, -0.158, 0.0694,
      -0.151, 0.235, -0.188, -0.256, 0.267, -0.217, 0.57, -0.149, 0.247, 0.0074, -0.181, 0.0611, 0.0523, 0.173, 0.0112, -0.0421, -0.0776,
      -0.129, -0.0737, -0.00547, 0.341, -0.0497, 0.096, -0.155, -0.236, 0.135, 0.105, 0.0304, 0.158, 0.577, -0.0161, -0.0262, 0.0243,
      0.0597, 0.00871, 0.0663, 0.968, -0.464, 0.154, 0.169, 0.167, -0.156, -0.367, -0.0787, 0.199, 0.0474, 0.0618, -0.043, 0.147, -0.0653,
      0.373, -0.355, -0.0287, -0.165, -0.208, 0.111, 0.198, 0.227, 0.113, -0.0746, 0.012, 0.188, -0.0772, 0.0873, 0.0828, -0.256, 0.0168,
      0.0538, -0.0865, -0.218, -0.0527, -0.0228, -0.0688, -0.175, -0.179, -0.194, 0.242, 0.0562, -0.0495, -0.216, 0.126, -0.245, -0.0112,
      0.0399, 0.104, -0.361, 0.0973, -0.124, -0.0518, -0.229, -0.258, -0.0282, 0.121, -0.0245, -0.102, -0.151, 0.0192, 0.214, -1.31,
      -0.0389, -0.0107, 0.0583, 0.106, 0.0385, -0.0121, -0.0208, -0.0337, -0.0706, -0.0152, 0.00929, 0.3, 0.0664, 0.0142, 0.0319, -0.0612,
      -0.0078, 0.0309, 0.0343, -0.225, -0.0602, -0.114, 0.175, 0.00276, -0.122, 0.0632, 0.152, 0.2, 4e-7, 5.21e-6, 2.28e-5, -0.000107,
      6.86e-5, -1.72e-5, -6.29e-5, -7.81e-5, -9.3e-6, 2.82e-5, -7.07e-6, 4.29e-5, 2.66e-5, -2.12e-5, -4.9e-5, 2.87e-5, -3.38e-5, 4.37e-6,
      2.03e-5, -2.77e-5, 5.73e-5, -3.17e-5, -2.39e-5, -1.77e-5, 6.2e-5, -5.32e-5, 2.82e-5, 6.08e-5, 0.000101, 4.17e-5, 2.92e-5, -3.36e-5,
      -1.51e-6, 2.57e-5, 6.29e-5, 4.87e-5, -8.95e-5, -3.59e-5, -8.71e-5, 1.18e-5, -2.11e-5, 3.25e-5, -5.17e-5, 4.09e-5, 0.00215, 0.0816,
      0.0119, -0.0733, -0.675, 0.125, 0.0754, 0.0815, -0.0859, 0.108, -0.111, 0.106, 0.573, 0.337, -0.0622, 0.0643, -0.0904, -0.0998,
      -0.186, -0.0887, 0.0202, -0.104, 0.0634, -0.0463, 0.0154, -0.0767, -0.0204, -0.0111, 0.147, 0.0661, -0.115, -0.0859, -0.075,
      0.000935, 0.0266, -0.0303, -0.523, 0.0419, -0.29, -0.071, -0.118, -0.034, 0.103, -0.106, -0.0884, 0.728, -0.371, -0.0251, -0.00418,
      0.218, 0.0855, -0.411, -0.227, -0.0159, 0.0899, -0.154, -0.252, 0.0183, 0.167, 0.37, -0.0708, -0.11, 0.147, -0.0535, 0.0678, -0.089,
      0.0795, 0.313, -0.169, 0.153, 0.0245, 0.0622, 0.121, -0.00573, -0.196, 0.0717, -0.181, -0.207, -0.0765, 0.132, 0.067, 0.133, -0.2,
      0.0452, 0.0256, 0.123, -0.0637, -0.0132, -0.047, -0.15, 0.392, -0.0913, 0.135, -0.0749, 0.148, -0.233, 0.0225, -0.275, 0.237,
      0.0555, -0.0416, 0.165, 0.000861, -0.0983, -0.0802, 0.028, 0.145, -0.0629, 0.0545, -0.163, 0.065, 0.0349, -0.231, 0.0432, 0.0981,
      0.0523, -0.0426, -0.000535, 0.226, 0.0556, -0.093, -0.0675, 0.466, 0.201, -0.0985, 0.128, -0.0317, -0.124, 0.0602, -0.00575, -0.275,
      -0.243, -0.261, -0.0374, -0.0844, 0.175, -0.158, -0.0415, 0.109, -0.163, 0.0297, -0.311, 0.00748, 0.00408, -0.0787, -0.0345, 0.112,
      -0.018, -0.0636, -0.313, 0.176, 0.457, -0.228, 0.0338, 0.0426, -0.0323, -0.0995, 0.088, -0.0644, 0.21, 0.0263, -0.132, 0.00149,
      -0.0863, 0.23, 0.026, -0.023, -0.128, 0.0942, 0.126, 0.0186, 0.069, 0.0216, -0.0889, 0.054, 0.211, 0.189, -0.00336, 0.0256, 0.0516,
      0.511, 0.233, 0.177, 0.0218, -0.0942, -0.226, -0.0707, 0.195, 0.159, 0.194, 0.26, -0.15, 0.126, -0.163, 0.0442, -0.038, 0.301,
      0.165, -0.166, 0.154, 0.0765, -0.349, 0.103, 0.0918, -0.0898, -0.0133, 0.0605, 0.0455, -0.144, 0.0809, -0.114, 0.219, -0.0364,
      0.149, -0.126, 0.0938, 0.119, -0.35, -0.0954, 0.109, 0.325, 0.195, 0.168, -0.087, -0.215, -0.168, 0.121, 0.284, -0.242, -0.24,
      -0.0132, 0.0417, 0.126, -0.303, 0.0693, -0.128, 0.222, 0.0182, -0.403, -0.257, -0.253, 0.0484, -0.131, 0.238, 0.185, -0.0995,
      -0.166, -0.0057, 0.193, 0.094, -0.0835, -0.0753, 0.0751, 0.047, 0.0902, -0.0734, -0.124, 0.391, 0.0962, 0.0351, -0.000985, -0.0712,
      0.0464, 0.0381, 0.172, -0.237, -0.106, 0.0946, 0.319, -0.145, -0.943, 0.148, -0.0283, 0.0104, -0.0121, 0.0402, 0.118, -0.126,
      -0.286, -0.0473, 0.149, -0.0953, -0.0882, -0.0371, 0.0558, 0.0134, 0.0391, -0.0468, 0.186, 0.179, -0.00748, 0.0305, 0.0272, 0.0446,
      0.111, 0.241, -0.0503, 0.11, -0.169, 0.195, -0.0825, 0.139, 0.152, -0.0343, 0.0828, 0.172, -0.0262, -0.635, 0.0577, 0.00968, 0.0989,
      0.00787, -0.219, -0.193, 0.128, -1.12, -1.82e-6, -8.9e-7, -9.46e-6, 2.1e-5, -1.17e-5, 7.46e-7, 6.16e-6, 1.08e-5, -1.09e-6, -1.01e-5,
      1.96e-7, -1.18e-5, -6.37e-6, 2.75e-6, 7.58e-6, -3.91e-6, 2.57e-7, -5.13e-7, -4.33e-7, 9.39e-6, -6.91e-6, -3.1e-7, 4.7e-6, 2.93e-6,
      -1.1e-5, 8.24e-6, -6.11e-6, -1.46e-5, -1.86e-5, -3.74e-6, -9.87e-6, 6.33e-6, -3.69e-7, -7.16e-6, -1.02e-5, -7.62e-6, 1.41e-5,
      2.23e-6, 1.74e-5, -3.15e-6, 2.59e-6, -7.06e-6, 8.71e-6, -8.14e-6, -0.000268, -0.192, 0.162, 0.244, 0.0801, -0.0753, -0.0829, 0.0409,
      -0.0232, 0.201, 0.254, -0.158, -0.105, -0.372, 0.21, 0.189, 0.0977, -0.00207, 0.0458, 0.000123, 0.0106, 0.216, 0.0687, -0.0372,
      0.0332, 0.0119, 0.0159, 0.01, -0.104, -0.0163, 0.0358, 0.198, 0.0562, -0.081, -0.0173, -0.0284, -0.169, 0.0421, -0.405, -0.874,
      0.0505, -0.0491, 0.0647, 0.234, 0.123, 1.77, 0.159, 0.0909, 0.295, -0.237, 0.579, 0.0163, 0.197, 0.124, 0.0248, 0.4, -0.099, -0.121,
      -0.0339, -0.141, 0.124, 0.289, -0.0243, 0.316, 0.191, 0.00928, -0.143, 0.0183, -0.0226, 0.00976, 0.0275, 0.0131, 0.0063, -0.0196,
      0.336, 0.0641, 0.14, -0.0279, 0.094, -0.0644, -0.0836, 0.097, 0.0258, 0.0406, -0.0486, 0.0379, 0.0819, -0.0625, 0.0401, 0.0594,
      -3.46, 5.08e-6, 1.73e-6, 3.8e-5, -8.93e-5, 5.14e-5, -6.55e-6, -2.92e-5, -4.56e-5, 5.86e-6, 3.87e-5, -9.29e-7, 4.54e-5, 2.29e-5,
      -1.45e-5, -3.43e-5, 1.6e-5, -7.92e-6, -3.31e-7, 3.3e-6, -3.71e-5, 2.99e-5, -2.89e-6, -1.96e-5, -1.28e-5, 4.65e-5, -3.62e-5, 2.31e-5,
      5.98e-5, 7.78e-5, 1.77e-5, 3.78e-5, -2.88e-5, -7.82e-8, 2.75e-5, 4.38e-5, 3.54e-5, -6.04e-5, -1.48e-5, -6.75e-5, 1.57e-5, -9.35e-6,
      2.81e-5, -3.62e-5, 3.47e-5, 0.0013, -0.0443, -0.116, -0.181, 0.167, 0.0027, 0.163, 0.199, 0.062, -0.0778, 0.2, -0.0885, -0.0395,
      0.304, 0.0607, -0.411, 0.268, -0.348, 0.183, 0.0153, 0.0514, 0.0642, 0.148, 0.0794, -0.129, -0.158, -0.0196, -0.0554, -0.068,
      -0.143, 0.0124, 0.145, 0.0504, 0.27, 0.247, 0.0115, 0.0591, 0.261, 0.137, 0.0779, -0.0217, -0.22, -0.517, -0.219, 0.137, 1.3,
      -0.323, -0.0144, -0.0286, 0.437, -0.162, 0.133, -0.0374, -0.0245, -0.107, 0.105, 0.371, 0.0143, -0.00798, 0.219, -0.0487, -0.038,
      -0.118, 0.37, 0.232, -0.0618, 0.0121, 0.0768, -0.0537, 0.0673, 0.11, -0.0293, -0.0986, 0.132, -0.123, 0.0065, 0.0588, 0.292, 0.0542,
      0.0214, -0.109, -0.307, 0.0114, 0.0531, -0.11, -0.0396, 0.00348, -0.132, 0.0859, 0.17, 0.203, -6.87e-7, -2.45e-7, -2.91e-6, 6.44e-6,
      -3.76e-6, 2.2e-7, 1.88e-6, 3.34e-6, -2.94e-7, -3.11e-6, 6.71e-8, -3.78e-6, -1.99e-6, 9.02e-7, 2.33e-6, -1.24e-6, 2.2e-7, -7.25e-8,
      5.85e-9, 2.94e-6, -2.08e-6, -1.55e-7, 1.44e-6, 9.17e-7, -3.55e-6, 2.57e-6, -1.95e-6, -4.78e-6, -5.81e-6, -1.01e-6, -3.09e-6,
      1.99e-6, -4.24e-8, -2.12e-6, -3.13e-6, -2.34e-6, 4.35e-6, 7.31e-7, 5.48e-6, -1.07e-6, 7.29e-7, -2.25e-6, 2.7e-6, -2.69e-6, -8.39e-5,
      0.542, 0.16, -0.0361, -0.353, 0.0144, 0.493, 0.599, -0.0375, -0.0624, 0.0752, -0.0688, -0.0842, 0.098, -0.261, 0.129, 0.00316,
      -0.131, -0.179, -0.0717, -0.0831, -0.348, -0.0377, 0.0911, 0.108, -0.0767, -0.00244, -0.0708, -0.0327, 0.129, -0.0144, 0.0205,
      0.287, -0.00573, 0.108, 0.0506, 0.179, 0.151, -0.0427, 0.208, 0.162, 0.0493, 0.0367, 0.0934, -0.0195, -1.86, -0.236, -0.28, 0.42,
      0.301, -0.0478, -0.921, 0.104, 0.0472, 0.242, 0.00676, -0.112, -0.177, -0.125, 0.276, 0.15, 0.117, 0.0296, -0.108, 0.126, 0.0696,
      -0.0532, 0.12, -0.0214, 0.0268, -0.0142, 0.152, 0.197, -0.407, -0.136, 0.00817, 0.347, -0.0662, 0.107, -0.268, 0.0479, 0.0274,
      -0.198, -0.166, 0.104, 0.601, 0.0686, 0.288, -0.381, -0.177, -1.69, -3.09e-6, -1.2e-6, -1.71e-5, 3.91e-5, -2.29e-5, 2.17e-6,
      1.26e-5, 2.1e-5, -1.75e-6, -1.79e-5, 5.31e-7, -2.16e-5, -1.12e-5, 5.68e-6, 1.56e-5, -7.51e-6, 2.21e-6, -8.6e-7, -1e-6, 1.76e-5,
      -1.3e-5, 4.6e-7, 8.89e-6, 5.3e-6, -2.09e-5, 1.58e-5, -1.13e-5, -2.71e-5, -3.48e-5, -7.47e-6, -1.77e-5, 1.24e-5, -3.14e-7, -1.26e-5,
      -1.97e-5, -1.46e-5, 2.67e-5, 5.29e-6, 3.22e-5, -5.95e-6, 5.01e-6, -1.34e-5, 1.6e-5, -1.53e-5, -0.000535, -0.106, -0.167, 0.292,
      0.069, 0.212, -0.122, 0.21, -0.481, -0.241, 0.202, 0.00898, -0.265, -0.067, -0.0262, -0.121, 0.137, -0.182, 0.0333, 0.124, 0.0618,
      -0.0314, 0.0494, -0.0222, 0.0564, -0.047, -0.0813, -0.0395, 0.07, -0.208, 0.0148, 0.185, -0.00484, -0.0681, 0.00603, -0.0301, 0.132,
      -0.0244, 0.243, -0.164, 0.141, -0.106, 0.0597, 0.117, 0.17, -0.921, 0.0102, 0.18, -0.0383, 0.0807, -0.241, -0.0187, -0.117, -0.384,
      -0.0774, 0.0628, 0.211, 0.107, 0.181, 0.236, 0.0159, 0.152, 0.0346, -0.611, -0.275, -0.0512, -0.0342, -0.135, -0.0297, 0.0446,
      0.109, -0.148, -0.0904, 0.0268, -0.0234, -0.0438, 0.082, 0.0414, -0.0498, 0.0138, 0.0241, -0.0136, -0.253, -0.104, -0.0269, 0.122,
      0.0394, -0.0161, -0.242, -0.069, -2.27, 0.111, 0.266, 0.124, -0.0985, 0.0832, 0.177, -0.181, -0.26, 0.00389, 0.264, 0.0488, 0.237,
      0.0993, -0.0765, -0.0601, 0.0932, -0.166, -0.447, -0.0527, 0.0296, 0.0394, -0.119, 0.00345, 0.0255, 0.0164, -0.0413, 0.0962, -0.138,
      -0.0689, -0.0243, 0.28, 0.059, 0.0764, -0.035, 0.111, -0.0861, -0.0304, -0.0152, -0.188, 0.365, 0.163, 0.216, -0.263, -0.0334, 0.67,
      -0.0206, -0.0453, -0.0135, 0.129, -0.102, -0.0753, -0.0845, 0.0553, 0.0105, -0.0395, 0.00104, 0.00796, 0.00912, 0.15, -0.0773,
      -0.0406, 0.0997, 0.162, -0.361, 0.00868, 0.0674, -0.136, 0.0915, -0.141, 0.00901, -0.0189, 0.0437, -0.131, 0.101, -0.042, 0.0122,
      -0.104, -0.0317, -0.449, -0.203, 0.165, 0.0141, -0.0636, 0.00523, 0.0217, 0.146, 0.0897, -0.00414, -0.000264, 0.134, -0.0349,
      -0.00516, -0.0109, -0.0185, 0.0213, -0.0443, -0.00594, 0.0274, 0.00358, -0.0112, 0.019, -0.0185, 0.0102, -0.043, 0.0346, 0.026,
      -0.0182, 0.00381, 0.00196, 0.00894, 0.00523, -0.0222, 0.0206, -0.0291, -0.0196, 0.0152, 0.000867, 0.0712, -0.0397, -0.0281, -0.0247,
      -0.00133, 0.000881, -0.045, -0.0505, 0.00434, 0.0562, -8.83e-5, -0.00513, -0.0244, -0.0211, -0.00612, -0.00801, 0.0103, -0.685,
      0.0118, 0.0671, 0.439, -0.00998, 0.372, 0.0264, -0.25, -0.129, -0.0407, 0.26, 0.0277, 0.0622, 0.088, -0.15, 0.0534, 0.531, -0.284,
      -0.0372, 0.269, 0.0957, 0.141, -0.053, -0.0755, -0.0602, 0.0784, 0.163, 0.0996, 0.0346, 0.0307, 0.00591, 0.167, -0.0471, -0.0401,
      -0.0738, -0.0655, 0.0564, 0.212, 0.00302, -0.279, 0.296, 0.0389, 0.304, -0.00741, -0.031, 0.165, -0.00283, 0.0433, 0.277, -0.469,
      0.112, -0.156, 0.809, -0.174, 0.0574, -0.103, 0.0216, -0.151, -0.407, -0.423, 0.18, 0.356, -0.343, 0.218, 0.116, -0.139, -0.221,
      0.16, 0.072, 0.0233, 0.21, -0.143, 0.00926, 0.0194, 0.657, 0.00189, -0.086, 0.128, 0.0626, -0.0226, 0.143, 0.0195, 0.142, 0.0296,
      0.146, -0.00447, -0.0433, -0.0645, -0.0907, 0.199, -1.22, 0.361, -0.0976, -0.394, -0.159, -0.0972, 0.122, 0.691, -0.451, 0.148,
      0.0958, 0.101, 0.266, -0.582, -0.0352, 0.654, 0.211, -0.345, 0.15, -0.103, -0.0809, -0.48, -0.0796, -0.0156, -0.00387, -0.0394,
      -0.101, 0.139, 0.0477, 0.0228, 0.00311, -0.0965, 0.207, 0.0676, -0.145, 0.0515, -0.0736, 0.214, -0.0667, 0.0527, -0.655, 0.0094,
      -0.179, 0.239, -0.197, 1.24, 0.0541, -0.0588, -0.0383, -0.0493, 0.0323, -0.0457, 0.0402, 0.464, 0.516, -0.0767, 0.124, -0.0232,
      -0.129, -0.0267, 0.2, -0.358, -0.173, 0.0314, -0.0392, 0.0583, -0.0464, 0.00972, 0.066, -0.0114, -0.0447, 0.124, 0.0243, 0.0718,
      0.122, -0.202, -0.0934, 0.0536, -0.0192, 0.00048, -0.00428, 0.0335, 0.00619, -0.0822, 0.00707, -0.205, -0.0141, 0.0314, -0.0579,
      0.0169, -1.31, -0.0128, -0.00682, 0.00626, -0.172, 0.0284, 0.048, 0.351, -0.0901, -0.0602, -0.16, 0.00358, -0.0185, 0.112, 0.0648,
      -0.00902, -0.374, 0.224, -0.174, -0.0392, -0.144, -0.0832, -0.0647, -0.0328, -0.0217, -0.106, 0.0683, 0.0956, -0.119, -0.0585,
      -0.0544, -0.22, -0.327, -0.125, 0.0505, 0.0326, -0.153, 0.434, -0.0364, -0.0319, 0.0855, 0.0726, 0.561, 0.251, -0.096, -0.996,
      -0.146, -0.0105, 0.469, -0.0215, 0.2, -0.0493, -0.0848, -0.0884, -0.102, 0.34, 0.0233, -0.167, 0.238, -0.0403, -0.22, 0.305, -0.384,
      0.0291, -0.0869, -0.0104, 0.0416, 0.0139, -0.0559, -0.0374, -0.102, -0.0834, -0.0107, 0.0386, -0.0102, 0.0241, 0.12, -0.0554,
      -0.154, 0.0138, -0.0822, -0.0129, -0.275, 0.977, 0.439, -0.181, 0.0426, 0.216, 0.175, -0.0916, 1.08, 0.378, 0.169, -0.0353, -0.111,
      -0.237, 0.472, 0.243, 0.192, 0.0442, 0.192, -0.184, 0.0288, 0.0696, 0.378, -0.0641, -0.424, 0.289, -0.243, -0.0347, -0.0175, -0.175,
      0.0195, 0.00914, 0.025, -0.0111, 0.037, 0.0634, -0.0959, -0.309, 0.0523, 0.0608, 0.0138, 0.0877, 0.0601, -0.0573, 0.0491, 0.124,
      -0.0636, 0.0729, -0.0128, 0.0816, 0.0126, 0.0764, -0.185, -2.71, -0.0056, 0.0728, -0.26, -0.157, -0.324, 0.0469, -0.399, -0.368,
      -0.35, -0.263, 0.0745, 0.228, -0.0503, 0.0968, 0.0756, 0.0658, -0.739, 0.222, 0.0572, -0.147, 0.127, -0.0449, 0.0455, 0.0398,
      -0.0648, 0.0489, -0.0548, 0.0572, -0.3, 0.0303, -0.202, -0.00445, -0.0103, -0.00817, 0.000339, 0.00795, 0.368, -0.168, -0.278,
      0.036, 0.0152, -0.502, 0.073, 0.226, -1.3, -0.0685, -0.105, 0.0159, -0.0438, -0.0355, -0.267, -0.247, 0.232, 0.0421, -0.122,
      -0.0434, -0.0774, -0.167, 0.164, 0.0159, 0.0394, 0.113, -0.0158, -0.0237, 0.0933, 0.119, -0.0957, -0.0402, 0.0792, -0.17, 0.123,
      0.094, -0.123, 0.0156, 0.0546, -0.168, -0.288, -0.218, -0.0701, -0.149, 0.0401, 0.0566, 0.0703, 0.0953, -0.0395, -0.0626, -0.0561,
      -0.0238, 0.109, 0.812, -0.0915, -0.113, 0.0363, -0.0742, 0.182, -0.104, -0.0993, -0.0784, -0.132, 0.0534, 0.0105, -0.111, -0.0863,
      -0.0997, 0.0967, 0.0763, -0.133, 0.295, 0.046, 0.0634, -0.017, -0.0332, 0.0709, -0.101, 0.0821, -0.121, 0.0502, -0.267, 0.317,
      0.000487, -0.0398, 0.0295, 0.00656, 0.0611, -0.00113, 0.0371, -0.239, 0.0832, -0.0655, 0.0605, 0.138, -0.0802, -0.108, 0.181, -0.95,
      -0.393, -0.246, -0.00898, -0.179, -0.16, -0.38, -0.111, -0.0431, -0.0787, -0.212, 0.23, 0.0267, -0.0905, -0.025, -0.219, -0.189,
      0.015, 0.192, -0.183, -0.108, 0.106, 0.0948, 0.0779, -0.0607, 0.142, -0.134, -0.324, 0.194, 0.169, -0.0186, -0.0872, -0.154, -0.115,
      0.0975, -0.143, 0.0148, -0.0296, 0.0107, 0.0288, 0.0502, 0.205, -0.0102, 0.114, 0.0831, 0.882, -0.0754, -0.0399, -0.00712, -0.0174,
      -0.0175, 0.0585, 0.00713, 0.275, 0.249, -0.0852, 0.00207, 0.261, 0.186, 0.552, -0.225, -0.311, -0.0503, -0.247, -0.127, -0.0499,
      0.0122, 0.0133, 0.0718, -0.105, 0.0889, -0.0765, -0.0381, -0.0151, 0.0218, -0.0524, -0.0396, -0.0825, -0.0421, 0.0855, 0.0468,
      -0.0539, -0.132, -0.0556, -0.0651, 0.0953, 0.115, 0.166, -0.177, 0.0502, -0.34, -0.0666, -0.0741, 0.0322, -0.139, 0.00678, -0.00374,
      0.0207, 0.065, 0.0355, -0.0149, 0.0309, 0.335, 0.43, 0.328, 0.198, 0.0556, -0.07, -0.28, -0.0614, -0.00402, -0.0447, 0.0598,
      -0.0543, 0.0391, -0.0524, 0.0879, -0.0301, 0.00959, 0.234, 0.0826, -0.016, -0.0591, -0.141, 0.0108, 0.0504, -0.334, -0.0542,
      0.00791, 0.0162, 0.0752, 0.078, 0.0822, -0.136, -0.0538, -0.746, 0.0542, 0.011, 0.0207, 0.0198, 0.171, 0.12, 0.0721, -0.0905,
      -0.143, 0.14, 0.0286, 0.299, 0.139, 0.0829, -0.0621, -0.0357, -0.0573, 0.205, 0.0145, -0.0481, -0.0843, -0.106, 0.112, -0.102,
      0.107, -0.0962, 0.000879, -0.0222, 0.261, 0.077, 0.177, 0.0691, 0.0366, -0.108, -0.104, -0.237, -0.054, -0.105, -0.108, -0.0748,
      0.0814, 0.0334, -0.0523, 0.0277, 1.55, -0.376, -0.036, -0.0493, -0.0843, -0.0296, -0.0364, 0.073, 0.0767, 0.152, 0.0466, 0.0777,
      0.00712, 0.203, -0.0103, -0.676, -0.032, 0.239, 0.304, 0.285, 0.0914, 0.0631, -0.0572, -0.00907, 0.0556, -0.0691, -0.0379, 0.00568,
      0.0809, -0.0736, -0.0153, -0.0987, 0.413, 0.118, 0.0704, 0.0217, -0.0286, -0.0246, -0.0168, -0.271, 0.00688, -0.0605, 0.00252,
      0.0901, -0.0154, 0.528, 0.0256, -0.0266, -0.0254, -0.11, -0.028, 0.102, -0.0317, 0.319, 0.142, 0.0143, -0.147, 0.0401, -0.183,
      0.036, -0.00101, -0.319, 0.103, 0.41, 0.0264, 0.0506, 0.0394, 0.00307, 0.00936, -0.00237, 0.0399, 0.0467, 0.0773, -0.119, 0.131,
      0.0817, -0.0181, -0.067, 0.0687, 0.041, -0.0732, -0.0524, 0.0541, 0.104, 0.0528, -0.183, -0.0864, -0.0224, 0.166, 0.0243, 1.32,
      -0.121, -0.0228, 0.0428, 0.182, -0.218, -0.153, 0.123, -0.219, -0.18, -0.108, 0.107, 0.0834, 0.0253, 0.0328, -0.143, 0.0738, 0.157,
      -0.261, -0.079, -0.0924, 0.0184, -0.0554, 0.00508, -0.067, -0.00321, -0.017, -0.133, 0.122, -0.251, 0.0196, -0.0317, -0.144, -0.123,
      0.0397, -0.0963, 0.00646, 0.0879, -0.0288, -0.0427, 0.201, 0.152, 0.148, 0.0539, 0.0102, 1.9, 0.000142, 0.000259, 0.000152, 8.76e-5,
      3.51e-5, 0.000114, 0.000377, 0.000389, 0.000349, 0.000204, 0.000239, 0.000153, 0.000295, 0.000376, 0.000191, 0.000147, 0.000125,
      9.25e-5, 3.57e-5, -4.67e-5, -0.000394, -0.000138, 0.00016, -7.99e-5, -0.000196, 0.000105, 0.000181, 0.000227, 0.000396, -0.000185,
      0.00018, 9.29e-5, -0.000174, 0.000176, -0.000326, -0.000113, 0.000217, 0.000489, 0.000452, 0.000131, 8.43e-5, 0.000104, 0.000265,
      0.000256, -0.0104, 0.0554, -0.176, -0.167, -0.0821, -0.178, 0.0253, 0.334, 0.438, 0.118, -0.248, -0.104, -0.321, -0.21, 0.00984,
      0.00348, -0.357, 0.195, 0.41, -0.00059, 0.0275, -0.0229, 0.175, -0.0554, 0.0142, -0.144, 0.0993, -0.0213, 0.134, -0.0127, 0.0942,
      -0.23, 0.0501, -0.0382, -0.0271, -0.121, 0.0353, -0.0339, 0.00575, 0.187, -0.377, -0.00129, -0.285, 0.18, 0.037, -0.762, -0.0201,
      -0.142, 0.102, -0.147, 0.169, -0.191, 0.0508, 0.493, 0.655, 0.0159, 0.108, -0.128, -0.0695, -0.00887, -0.0508, -0.18, -0.339,
      0.0981, 0.00713, -0.0137, -0.0797, 0.193, 0.0113, 0.097, 0.0269, -0.0381, 0.0452, 0.00662, 0.284, 0.00658, 0.00603, 0.0201, -0.0281,
      0.0372, -0.0243, -0.0326, -0.16, -0.093, -0.000198, 0.0666, 0.0385, -0.0874, -0.273, 0.046, -0.385, 0.000126, 0.000224, 0.000123,
      0.000105, 2.4e-5, 9.55e-5, 0.000308, 0.000331, 0.000294, 0.000168, 0.000192, 0.000118, 0.000213, 0.000287, 0.000137, 0.000129,
      0.000124, 8.89e-5, 5.22e-5, -1.22e-5, -0.000313, -0.000108, 0.000132, -6.16e-5, -0.000126, 8.52e-5, 0.000147, 0.00019, 0.000292,
      -0.000168, 0.000145, 8.12e-5, -0.000131, 0.000145, -0.000263, -0.000121, 0.000154, 0.000394, 0.000363, 0.000106, 4.86e-5, 9.34e-5,
      0.000236, 0.000207, -0.0075, 0.391, -0.183, -0.0646, -0.194, 0.132, 0.304, 0.293, -0.187, 0.0146, -0.00339, 0.0062, -0.155, 0.0579,
      -0.427, 0.217, 0.274, -0.0116, 0.0963, -0.162, -0.174, -0.212, 0.0185, 0.0495, -0.15, -0.093, -0.144, 0.0233, -0.0293, 0.385,
      -0.0886, -0.0504, 0.0398, 0.103, -0.0298, 0.0105, 0.0607, 0.192, 0.465, 0.436, -0.294, -0.0797, 0.154, 0.181, -0.149, 0.127, 0.302,
      0.279, 0.131, -0.0798, -0.0898, 0.269, -0.0852, 0.0474, 0.0374, 0.18, -0.0403, 0.135, -0.0102, -0.0895, -0.00944, -0.128, 0.0438,
      -0.231, 0.12, 0.0908, -0.00797, 0.0489, -0.0212, 0.0587, -0.0379, 0.0684, 0.0889, -0.0897, -0.0172, -0.0416, 0.178, 0.0125, 0.0915,
      0.0225, 0.0233, -0.0305, 0.0511, 0.00203, -0.148, 0.187, 0.177, 0.201, -0.0873, 0.0162, -0.0248, -0.28, -0.139, -0.0278, -0.0646,
      -0.0419, -0.328, -0.00823, -0.0352, -0.00583, -0.0993, -0.0323, -0.0141, -0.0172, 0.0855, -0.164, -0.0616, -0.0147, 0.0347, -0.205,
      -0.012, 0.0681, 0.0761, 0.173, -0.136, 0.0202, -0.0446, -0.00649, 0.167, 0.136, 0.0402, -0.0758, -0.148, -0.0591, 0.164, -0.116,
      0.103, -0.0514, 0.0111, 0.00439, 0.0276, 0.163, 0.0248, 0.047, 0.00659, 0.404, 0.171, 0.081, 0.161, 0.0704, 0.0443, -0.0252, -0.106,
      -0.0314, -0.0529, 0.00798, -0.0603, 0.021, -0.111, -0.211, 0.629, -0.127, 0.0262, -0.129, -0.385, -0.0481, -0.0388, 0.173, 0.0239,
      -0.00831, 0.122, -0.0294, -0.122, -0.0933, 0.241, -0.0269, 0.123, -0.353, -0.163, -0.0429, 0.046, 0.0414, 0.111, 0.286, 0.288,
      0.0394, 0.0604, 0.0346, -0.195, 0.0393, -1.01, 0.109, 2.5e-5, -0.143, -0.585, 0.0816, 0.131, 0.0702, -0.0481, 0.0605, -0.179,
      0.0785, 0.604, 0.471, -0.0238, 0.0727, -0.112, -0.0192, -0.158, -0.0847, 0.00136, -0.108, 0.042, -0.0199, 0.019, -0.0386, -0.00382,
      -0.00365, 0.104, 0.17, -0.0769, -0.17, 0.00453, 0.00658, 0.0478, -0.00761, -0.561, -0.0185, -0.34, 0.0264, -0.123, -0.0102, 0.0435,
      -0.145, -0.0827, 0.698, -0.187, 0.0152, 0.455, 0.00649, 0.215, -0.0525, -0.234, -0.00225, -0.22, 0.39, 0.00437, -0.191, 0.364,
      -0.144, -0.193, 0.158, -0.192, -0.0417, -0.0568, 0.00778, 0.0138, 0.0461, -0.121, -0.095, -0.108, -0.01, 0.00758, 0.00308, 0.123,
      0.0146, 0.16, -0.0681, -0.213, -0.00852, -0.0582, -0.00631, -0.243, 1.05, 0.45, -0.112, 0.0504, 0.255, 0.103, -0.101, 1.16, 0.15,
      -0.0656, 0.0255, -0.359, 0.131, -0.133, 0.149, 0.112, 0.035, -0.115, -0.37, -0.0623, -0.114, -0.274, 0.182, 0.0154, 0.0106, -0.452,
      -0.0849, 0.0755, -0.0737, -0.0336, -0.06, 0.0149, -0.101, 0.0319, 0.0894, -0.0815, -0.012, -0.0309, -0.187, -0.272, -0.0341,
      -0.0175, 0.0875, 0.182, -0.0418, 0.0461, 0.143, 0.14, 0.0236, 0.106, -0.0859, -0.152, 0.0537, 0.252, 0.0511, -0.214, -0.122, -0.241,
      0.0364, -0.276, 0.239, -0.0367, -0.328, 0.0397, -0.116, -0.304, -0.111, 0.047, -0.182, 0.224, 0.0222, -0.235, 0.101, 0.047, -0.43,
      0.144, -0.246, 0.14, 0.015, 0.213, -0.0611, 0.384, -0.0864, -0.117, -0.0858, 0.163, -0.0715, -0.102, -0.073, 0.145, -0.229, 0.199,
      -0.143, -0.0023, -0.0255, -0.107, 0.0489, 0.731, 0.0874, -0.0114, 0.05, -0.337, 0.213, 0.143, -0.0106, 0.0564, -0.000896, 0.199,
      -0.247, -0.0423, -0.113, -0.0394, 0.0865, -0.0485, 0.052, 0.517, 0.0803, 0.192, 0.00983, -0.0349, 0.105, -0.0777, -0.0464, -0.0644,
      0.227, -0.326, 0.318, 0.089, -0.058, -0.00941, 0.129, 0.0353, -0.0229, 0.0423, -0.1, 0.144, -0.0974, -0.0502, 0.0529, -0.0864,
      0.0932, 0.117, -1.65, 0.0739, -0.0865, -0.0148, -0.136, 0.237, -0.0353, 0.125, 0.0988, -0.0865, -0.0503, -0.0353, -0.0358, 0.00842,
      -0.13, -0.236, 0.133, -0.18, 0.168, 0.059, -0.0622, -0.0965, 0.0152, -0.0459, 0.0607, -0.247, 0.189, 0.0558, 0.0179, 0.0595, 0.0745,
      -0.0928, 0.000239, -0.0572, 0.0655, -0.147, 0.0493, 0.412, -0.027, 0.0821, 0.0789, 0.0806, 0.231, 0.239, -0.221, -0.298, -0.265,
      -0.173, -0.071, 0.15, -0.227, -0.114, -0.182, 0.0901, -0.0365, -0.341, 0.0888, -0.0284, -0.145, -0.0801, -0.0877, -0.272, 0.237,
      0.364, -0.116, 0.0278, 0.187, -0.000609, -0.0253, 0.0318, 0.0561, -0.158, -0.107, -0.0328, 0.28, 0.0113, -0.245, -0.14, -0.0582,
      0.178, -0.00456, -0.0602, -0.00582, 0.0811, 0.0501, -0.0695, -0.0534, -0.131, 0.253, 0.15, 1.92, -0.171, -0.126, -0.0894, 0.0102,
      0.144, 0.0757, -0.35, -0.216, -0.199, -0.245, 0.165, -0.114, 0.0598, 0.0205, 0.0979, -0.475, -0.165, 0.115, -0.0979, -0.137, 0.34,
      -0.0945, -0.0616, 0.0624, -0.00547, -0.0314, -0.0953, 0.123, -0.0907, 0.0792, -0.227, -0.0969, -0.166, 0.0899, -0.079, -0.158, 0.36,
      0.0601, -0.188, -0.252, -0.127, -0.116, 0.117, 0.261, 0.233, 0.14, -0.0861, -0.0109, -0.0478, -0.117, 0.0502, 0.0757, -0.11, 0.0589,
      -0.215, 0.115, 0.132, 0.0229, -0.115, 0.0333, 0.13, 0.00991, -0.0349, -0.434, -0.0196, -0.109, -0.0465, 0.0711, -0.0482, 0.0451,
      0.0365, 0.095, -0.291, 0.109, -0.0419, -0.0833, 0.035, 0.174, -0.362, 0.0273, 0.121, 0.0245, -0.163, 0.123, 0.014, -0.0867, 0.234,
      0.0599, -0.157, -0.379, 0.0264, 0.0327, 0.0934, -0.288, 0.0789, -0.0853, -0.0286, -0.208, -0.23, -0.0656, 0.102, -0.0233, -0.11,
      -0.197, 0.046, 0.229, -1.33, -0.042, 0.0114, 0.119, 0.106, 0.064, 0.0324, 0.00429, -0.041, -0.125, 0.00661, -0.0046, 0.346, 0.0422,
      -0.00221, 0.0578, 0.00929, -0.0287, 0.0359, 0.0239, -0.18, -0.0349, -0.0489, 0.186, -0.0272, -0.14, 0.0818, 0.159, 0.106, -0.000139,
      -0.000251, -0.000146, -9.67e-5, -3.03e-5, -0.00011, -0.000362, -0.000376, -0.000336, -0.000196, -0.000227, -0.000142, -0.000272,
      -0.000352, -0.000179, -0.000144, -0.00013, -9.26e-5, -4.06e-5, 3.7e-5, 0.000375, 0.00013, -0.000153, 7.47e-5, 0.000176, -0.0001,
      -0.000171, -0.000219, -0.000367, 0.000183, -0.000172, -9.1e-5, 0.000163, -0.000169, 0.000311, 0.000116, -0.000199, -0.000468,
      -0.00043, -0.000126, -7.51e-5, -0.000102, -0.00026, -0.000244, 0.00963, -0.2, -0.133, 0.0159, 0.0357, 0.0358, -0.444, -0.428, 0.176,
      0.0275, -0.153, -0.0483, 0.00235, -0.138, 0.2, 0.0114, -0.0177, 0.151, 0.0671, -0.00382, 0.0849, 0.21, 0.0634, -0.107, 0.151,
      -0.105, 0.102, 0.0858, -0.127, -0.0477, 0.0986, -0.205, -0.358, -0.205, -0.026, -0.121, 0.0586, -0.0336, 0.106, 0.00653, -0.116,
      -0.0742, -0.0567, 0.0195, 0.0661, 1.26, 0.097, 0.275, -0.222, -0.34, 0.0276, 0.0825, 0.154, -0.329, 0.108, -0.138, 0.182, -0.0317,
      -0.224, -0.321, -0.257, 0.0837, -0.17, 0.24, 0.191, -0.0953, -0.113, -0.0242, 0.196, 0.146, -0.127, -0.11, 0.0401, 0.101, 0.197,
      -0.0383, -0.131, 0.472, 0.0485, -0.0301, -0.0169, 0.022, 0.0326, 0.00464, 0.19, -0.248, -0.124, 0.0356, 0.325, -0.143, -0.846,
      -0.357, 0.0881, 0.227, 0.228, -0.193, -0.485, 0.0384, -0.0269, 0.166, -0.0426, -0.0806, 0.0216, -0.238, 0.431, -0.0136, 0.0217,
      -0.0828, -0.142, 0.128, 0.0608, -0.0965, 0.154, 0.0853, -0.0928, 0.0605, 0.0549, 0.0868, -0.00267, -0.225, 0.00919, 0.0886, -0.0227,
      -0.135, -0.255, -0.0455, -0.134, -0.352, -0.17, -0.177, 0.364, 0.0318, 0.414, 0.0428, -0.352, -1.52, -0.0728, 0.103, 0.287, -0.105,
      0.119, -0.0802, 0.291, 0.00537, 0.147, 0.075, -0.154, -0.258, 0.426, 0.145, -0.235, -0.0667, -0.36, -0.263, -0.0587, 0.141, 0.0242,
      -0.0691, -0.0051, -0.101, -0.0252, -0.116, -0.0464, 0.0572, 0.198, 0.0177, -0.0599, -0.0842, -0.261, 0.157, -0.00179, 0.296, -0.251,
      0.304, 0.127, 0.197, 0.0582, 0.0124, -0.0275, 0.102, 0.839, -0.039, -0.0537, 0.0963, 0.115, -0.171, 0.004, 0.126, -0.637, -0.453,
      0.0522, 0.0149, -0.0984, 0.113, 0.263, -0.214, -0.0865, 0.121, -0.277, 0.0161, -0.0466, -0.0272, -0.0337, 0.0608, -0.0284, -0.0354,
      -0.104, -0.0596, 0.0563, -0.273, 0.059, 0.103, 0.0703, -0.0249, -0.0579, -0.0647, -0.0254, -0.134, 0.106, -0.0528, 0.123, -0.0637,
      0.0107, -0.0428, 0.04, -1.38, -0.032, -0.035, -0.0782, -0.0326, -0.121, 0.0195, -0.0504, 0.31, 0.37, -0.156, 0.0411, 0.255, 0.247,
      0.4, -0.177, -0.408, -0.139, -0.233, -0.17, -0.084, -0.00981, -0.0603, 0.0983, -0.107, 0.079, -0.0559, 0.00697, -0.018, 0.00729,
      -0.14, -0.0995, -0.0767, -0.0483, 0.108, 0.109, -0.0431, -0.209, -0.0761, -0.0286, 0.0653, 0.0813, 0.19, -0.198, -0.0353, -0.44,
      -0.172, -0.0776, -0.0814, 0.141, -0.126, -0.111, -0.0741, -0.0479, -0.0693, -0.217, 0.0914, -0.078, -0.0434, -0.0178, -0.0367,
      -0.0995, 0.00665, -0.0618, -0.065, -0.0026, 0.0494, -0.0165, -0.0557, 0.037, 0.0266, 0.0146, -0.0636, 0.00348, -0.146, -0.021,
      -0.146, -0.019, -0.097, 0.133, 0.0976, 0.00105, -0.0564, -0.0818, -0.0668, 0.0168, -0.0217, -0.0121, -0.104, 0.0629, 2.68, -0.255,
      0.161, -0.106, -0.272, -0.0685, -0.137, 0.615, -0.399, 0.267, 0.0264, 0.194, 0.258, -0.751, 0.0931, 0.0401, 0.131, -0.247, 0.138,
      0.139, -0.0969, -0.233, -0.0645, 0.00904, -0.0131, -0.104, -0.000356, 0.0134, 0.0861, -0.1, -0.0124, -0.213, 0.384, 0.139, -0.0855,
      0.143, -0.179, -0.135, 0.327, -0.0508, -0.327, 0.00364, -0.0213, 0.189, 0.0222, 1.19, 0.000138, 0.000251, 0.000145, 9.44e-5,
      3.09e-5, 0.000109, 0.000359, 0.000373, 0.000333, 0.000195, 0.000227, 0.000143, 0.000271, 0.000351, 0.000176, 0.000143, 0.000125,
      8.97e-5, 4.17e-5, -3.64e-5, -0.000372, -0.000128, 0.000152, -7.4e-5, -0.000177, 0.000102, 0.000172, 0.000217, 0.000367, -0.000183,
      0.000171, 9.01e-5, -0.000162, 0.000168, -0.000308, -0.000117, 0.0002, 0.000466, 0.000429, 0.000124, 7.44e-5, 0.000102, 0.000259,
      0.000244, -0.00958, -0.077, -0.0191, 0.0288, -0.143, 0.0706, 0.0377, -0.0396, 0.0623, 0.0388, -0.0139, 0.0334, 0.377, 0.426, 0.425,
      0.0791, 0.0608, -0.0942, -0.265, -0.106, -0.0458, -0.0193, 0.0638, 0.00465, 0.0146, 0.0326, 0.0453, -0.064, -0.0361, 0.266, 0.105,
      0.0102, -0.155, -0.134, 0.00153, -0.0219, -0.243, -0.00235, 0.0237, 0.092, 0.145, 0.102, 0.0929, -0.16, -0.0403, -0.513, 0.179,
      0.26, -0.412, 0.0996, 0.0475, 0.783, -0.0764, 0.0824, -0.224, 0.0812, -0.00321, 0.0281, 0.255, -0.272, -0.188, 0.0368, -0.109,
      0.147, -0.00645, 0.0373, 0.111, -0.0494, 0.0548, -0.0835, 0.139, -0.109, -0.2, 0.254, 0.0798, -0.0163, -0.171, 0.196, 0.0652, 0.377,
      -0.0757, -0.0735, 0.282, 0.145, -0.0442, -0.456, -0.3, -0.291, 0.214, 0.102, 1.9, 0.347, 0.194, -0.0462, -0.0978, -0.0563, 0.403,
      0.256, 0.213, 0.0731, 0.205, -0.148, 0.0528, 0.033, 0.324, -0.015, -0.448, 0.326, -0.126, 0.00335, -0.0331, -0.234, 0.0653, -0.0196,
      0.0367, -0.0214, 0.0431, 0.0336, -0.086, -0.223, 0.0448, 0.0282, 0.0238, 0.148, -0.0299, -0.101, 0.0141, 0.182, -0.0834, 0.0804,
      -0.0141, 0.106, 0.0135, 0.105, -0.184, -2.94, 0.0288, -0.0351, 0.232, 0.106, 0.17, -0.116, 0.322, 0.219, 0.411, 0.0903, -0.0788,
      -0.232, -0.109, -0.209, 0.133, -0.223, 0.842, -0.177, -0.0318, 0.172, -0.164, -0.013, -0.0105, -0.0157, 0.0544, -0.0365, 0.0657,
      -0.0765, 0.35, -0.00982, 0.0376, 0.0925, 0.0661, 0.000349, 0.0291, -0.0803, -0.387, 0.0554, 0.0545, -0.0329, 0.0297, 0.547, 0.023,
      -0.127, 1.19, 0.147, -0.0486, 0.0247, -0.0405, 0.0191, 0.0837, -0.172, -0.27, 0.0243, 0.14, -0.0902, -0.0677, -0.0945, 0.0655,
      0.0381, 0.00435, -0.0161, 0.172, 0.176, -0.0461, 0.0278, -0.00846, 0.0374, 0.0681, 0.291, -0.0278, 0.102, -0.176, 0.142, -0.062,
      0.175, 0.183, -0.0166, 0.0455, 0.163, -0.061, -0.72, 0.0309, 0.00715, 0.0668, -0.0605, -0.31, -0.24, 0.21, -1.24, -0.0917, -0.00135,
      0.0652, 0.0147, -0.0955, -0.0804, 0.0479, -0.374, -0.36, 0.0637, -0.0824, -0.0373, -0.0185, -0.13, -0.19, 0.56, 0.131, 0.123,
      0.0252, -0.0739, 0.0224, 0.0636, -0.0261, 0.0387, 0.0494, -0.202, 0.0331, -0.102, -0.115, 0.107, 0.0676, -0.000632, 0.0277,
      -0.00165, 0.0642, 0.0227, -0.00207, 0.00455, -0.0551, 0.224, 0.0962, -0.061, 0.0374, -0.0173, 1.76, 0.0667, 0.0165, -0.00364,
      0.0112, -0.154, 0.0657, 0.165, 0.0875, 0.0412, -0.00223, -0.0379, 0.0712, -0.0333, 0.114, -0.134, -0.293, 0.21, -0.0738, 0.0442,
      -0.103, -0.0168, 0.0826, 0.0488, -0.0581, -0.0947, 0.176, 0.0598, 0.139, -0.173, 0.0558, 0.0233, -0.095, 0.0415, -0.102, -0.159,
      -0.0199, 0.199, 0.0154, 0.0388, -0.0473, 0.0122, 0.118, 0.196, -0.0357, 1.08, 0.0816, 0.0876, -0.237, 0.681, -0.383, 0.488, -0.0193,
      0.237, 0.143, 0.0938, -0.263, -0.058, 0.183, 0.329, -0.0891, -0.113, 0.226, -0.274, -0.157, -0.0484, -0.0466, -0.00824, 0.0853,
      0.106, 0.0038, 0.147, 0.0795, -0.208, -0.374, 0.000131, 0.0149, 0.0785, -0.0329, 0.135, 0.121, -0.0305, -0.0414, 0.0536, 0.0576,
      -0.019, -0.0317, -0.0314, 0.0361, -0.212, -0.86, -0.598, -0.18, -0.0172, 0.17, -0.103, -0.451, -0.471, 0.00502, 0.125, -0.139,
      0.152, 0.13, -0.0703, 0.201, -0.286, -0.122, 0.158, 0.175, 0.103, -0.0119, 0.235, 0.138, -0.0581, -0.0225, 0.071, -0.0214, 0.0165,
      0.111, -0.179, -0.0189, -0.127, -0.249, -0.118, -0.0421, 0.0115, -0.127, -0.132, 0.0723, -0.15, -0.0677, -0.0161, -0.0344, -0.108,
      -0.00143, 1.66, -0.00487, -0.0277, 0.0299, -0.201, 0.0345, -0.0187, 0.297, -0.137, -0.0865, -0.219, 0.0786, -0.0916, 0.153, 0.0991,
      -0.103, -0.376, 0.237, -0.157, -0.0648, -0.213, -0.0557, -0.017, -0.0798, -0.104, -0.23, 0.102, 0.0783, -0.131, -0.108, -0.000288,
      -0.29, -0.266, -0.196, 0.0385, -0.0312, -0.12, 0.435, -0.0367, -0.0447, 0.134, 0.111, 0.789, 0.315, -0.0524, -0.999, -0.211, 0.0834,
      0.277, 0.33, -0.011, -0.143, 0.0575, 0.102, 0.105, 0.247, -0.0581, -0.129, -0.0109, 0.0906, 0.233, 0.1, 0.206, 0.0783, -0.0442,
      0.091, 0.162, 0.185, -0.081, 0.013, -0.136, 0.0114, 0.0222, -0.27, 0.102, 0.00168, 0.191, 0.0133, -0.01, -0.0533, 0.0175, -0.0754,
      0.153, -0.122, -0.442, 0.0827, -0.121, 0.137, 0.0541, 0.111, 0.885, -0.195, -0.0119, 0.0306, 0.364, 0.116, -0.223, -0.578, 0.308,
      0.0704, 0.132, -0.267, -0.083, 0.148, 0.175, -0.0799, 0.121, 0.182, -0.175, 0.13, 0.325, 0.301, 0.0893, -0.0461, 0.123, -0.0716,
      0.0369, 0.214, -0.233, -0.216, 0.011, 0.321, -0.309, 0.035, -0.023, -0.0186, 0.11, -0.000622, -0.144, 0.218, 0.0574, -0.0551, 0.152,
      -0.243, -0.285, 0.00196, 0.12, -2.65e-5, 0.00081, 0.172, -0.131, 0.112, 0.0932, -0.192, -0.178, 0.0273, -0.114, -0.07, -0.253,
      -0.0237, -0.26, -0.0274, 0.141, 0.16, 0.00739, -0.0487, -0.127, 0.091, 0.0854, -0.0404, -0.0178, 0.022, 0.00989, -0.0947, -0.175,
      0.0423, 0.0273, 0.0175, 0.0228, -0.0376, -0.0619, -0.111, 0.144, -0.126, -0.0783, 0.0195, -0.00669, 0.0967, 0.0833, -0.0375, 0.0497,
      0.00477, 0.0196, 0.563, -0.0852, 0.512, -0.144, 0.273, 0.132, 0.0974, 0.21, -0.0658, -0.155, -0.201, -0.157, 0.201, 0.587, -0.187,
      0.33, 0.296, -0.0491, 0.0237, 0.0321, -0.0956, -0.0285, 0.179, 0.0418, 0.0141, -0.0315, 0.368, 0.0453, 0.158, -0.0173, -0.0104,
      0.00619, 0.0149, 0.0152, 0.0827, 0.0358, 0.0272, 0.218, 0.0529, 0.0307, -0.0275, 0.0956, -0.748, -0.000766, -0.000414, -7.02e-5,
      -0.00116, 0.000175, -0.000338, 0.000221, 0.000479, 0.000544, 3.49e-5, 0.000204, 0.00102, 0.00151, 0.00116, 0.000567, -0.000426,
      -0.000943, -9.13e-5, -0.000255, -0.000486, -0.000511, -0.000267, 5.4e-5, -0.000261, -0.00124, 0.000107, 0.000551, -0.000207,
      0.00153, -0.000146, 6.71e-5, -0.000469, -0.000885, 0.000281, -0.000502, 0.000386, 0.00103, 0.000722, 0.000626, -1.43e-5, 0.000316,
      -0.000423, -0.000465, 0.000347, -3.73, -0.498, 0.0572, 0.211, 0.181, 0.0619, -0.172, -0.404, 0.347, 0.0218, -0.0472, 0.0331, -0.125,
      0.463, 0.0862, -0.975, -0.136, 0.333, -0.0642, 0.0115, 0.0825, 0.431, 0.137, 0.0172, 0.0302, 0.0382, 0.0771, -0.147, -0.0523,
      -0.117, -0.019, 0.0984, -0.0841, 0.0936, 0.11, -0.0367, 0.0213, -0.245, 0.139, 0.0272, 0.5, -0.0787, 0.0643, -0.316, 0.102, -1.54,
      0.000138, 0.00025, 0.000145, 9.14e-5, 3.1e-5, 0.00011, 0.000361, 0.000372, 0.000332, 0.000195, 0.000228, 0.000142, 0.000275,
      0.000356, 0.000181, 0.000143, 0.000125, 8.86e-5, 3.86e-5, -4.02e-5, -0.000377, -0.00013, 0.000152, -7.42e-5, -0.000182, 0.000102,
      0.000172, 0.000219, 0.000372, -0.000182, 0.000171, 9e-5, -0.000164, 0.00017, -0.000309, -0.000112, 0.000203, 0.000471, 0.000435,
      0.000125, 7.61e-5, 0.000101, 0.000259, 0.000246, -0.00977, -1.56e-5, -2.64e-5, -9.95e-6, -1.91e-5, -2.71e-6, -1.02e-5, -2.52e-5,
      -3.62e-5, -3.16e-5, -1.45e-5, -1.74e-5, -8.53e-6, -8.47e-6, -1.94e-5, -3.32e-6, -1.53e-5, -1.58e-5, -1.14e-5, -1.43e-5, -8.64e-6,
      2.43e-5, 1.01e-5, -1.41e-5, 5.33e-6, 1.01e-6, -8.61e-6, -1.25e-5, -1.94e-5, -1.67e-5, 2.24e-5, -1.08e-5, -9.62e-6, 5.05e-6,
      -1.32e-5, 2.39e-5, 2.23e-5, -7.92e-6, -3.49e-5, -3.36e-5, -5.85e-6, 7.66e-6, -1.1e-5, -2.86e-5, -1.86e-5, 0.000452, 6.71e-5,
      0.000114, 4.74e-5, 7.84e-5, 7.77e-6, 4.55e-5, 0.000126, 0.000156, 0.000135, 6.98e-5, 8.01e-5, 4.04e-5, 5.6e-5, 0.000102, 3.43e-5,
      6.74e-5, 7.47e-5, 4.84e-5, 4.99e-5, 2.54e-5, -0.000123, -4.54e-5, 6.02e-5, -2.23e-5, -1.81e-5, 3.65e-5, 5.76e-5, 8.73e-5, 9.05e-5,
      -9.24e-5, 5.45e-5, 4.06e-5, -3.76e-5, 6.22e-5, -0.00011, -8.21e-5, 4.35e-5, 0.000165, 0.000157, 3.6e-5, -1.36e-5, 4.88e-5, 0.000124,
      8.66e-5, -0.0024, -0.0412, -0.000954, -0.0335, 0.0398, -0.164, -0.125, -0.0726, -0.0168, 0.0274, -0.113, 0.0194, -0.325, -0.242,
      -0.164, 0.0753, 0.0353, 0.0435, -0.0826, 0.0313, 0.0554, 0.0754, 0.0627, -0.0482, 0.0418, -0.0562, 0.0791, 0.0446, 0.0869, -0.275,
      -0.101, -0.12, -0.0482, -0.0372, -0.000496, 0.0242, 0.144, -0.000801, 0.0451, 0.0456, 0.0275, -0.088, -0.0421, 0.102, -0.0198,
      -1.61,
    ],
    struck: [
      0.357, 1.25e-6, -0.45, 0.375, 0.508, 0.438, -0.396, -0.533, -2.42e-5, -0.445, -0.282, -0.268, -0.185, -0.371, -0.359, 0.354,
      3.04e-6, 0.514, 0.521, -1.35e-5, 0.294, 0.352, 9.11e-7, 0.404, -0.614, 5.86e-6, 0.347, 0.453, -0.313, -0.191, 0.0458, -0.328, -0.56,
      0.687, 0.331, 0.352, 0.668, 0.399, -0.689, -0.215, 0.248, -0.283, 0.324, 0.295, -0.229, 0.322, -0.28, -0.285, 0.000111, 0.358,
      0.425, 7.89e-5, 0.464, -0.201, -0.177, -0.327, -0.462, 0.718, -0.343, -0.296, 0.379, 0.309, -0.312, 0.386, -0.227, -0.554,
      -0.000102, -0.271, -0.387, -0.468, 0.428, 0.403, 0.358, -0.203, 0.564, 0.000101, 0.321, 0.444, 0.374, 0.656, 0.428, -0.34, -0.229,
      0.399, -0.375, 0.478, 0.37, -0.453, -0.107, -0.551, 0.165, -0.631, 0.000104, -5.64e-6, 2.67e-5, 0.222, 0.15, 0.0222, -0.163, -0.432,
      0.153, 0.19, -0.0764, -0.153, -0.196, 0.0972, -0.0895, -0.216, 0.0652, 0.0787, 0.162, 0.135, -0.258, -0.248, -0.0284, 0.0654,
      0.0345, -0.143, -0.0168, 0.0678, -0.119, 0.036, -0.0658, 0.0816, -0.00512, 0.0456, -0.0992, 0.17, 0.0381, -0.139, -0.0175, 0.0113,
      0.14, -0.179, -0.0505, -0.171, -0.109, -0.0818, -0.0355, -0.0445, -1.81,
    ],
    among: [
      0.0372, -2.73e-6, -0.228, 0.344, 0.258, 0.346, -0.341, -0.191, 2.38e-5, -0.194, -0.331, -0.256, -0.241, -0.284, -0.395, 0.2,
      -7.17e-6, 0.0983, 0.25, 2.47e-5, 0.405, 0.249, -2.21e-6, 0.324, -0.522, -1.24e-5, 0.102, 0.0494, -0.308, -0.161, 0.0281, -0.32,
      -0.191, 0.523, 0.0908, 0.219, 0.34, 0.369, 0.0211, -0.187, 0.174, -0.252, 0.137, 0.175, -0.167, 0.359, -0.169, -0.0148, 0.000153,
      0.33, 0.156, 0.000129, 0.334, -0.256, -0.154, -0.363, -0.186, 0.331, -0.187, -0.342, 0.162, -0.0234, -0.277, 0.235, -0.23, -0.221,
      -0.000149, -0.282, -0.383, -0.387, 0.0769, 0.071, 0.178, -0.109, 0.381, 0.000147, 0.141, 0.547, 0.354, 0.0928, 0.187, -0.101,
      -0.159, 0.28, -0.29, 0.32, 0.0254, -0.299, -0.216, -0.234, 0.0124, -0.527, 0.000149, -1.17e-5, 5.74e-5, 0.115, 0.0569, 0.092,
      -0.152, 0.00929, 0.121, 0.121, 0.161, -0.0127, -0.0642, 0.122, -0.143, -0.117, 0.179, 0.0932, 0.251, 0.053, 0.0837, 0.0805, -0.167,
      -0.0336, -0.0206, 0.00179, -0.116, -0.0072, 0.0108, -0.00921, -0.0782, -0.0541, -0.154, 0.0273, -0.00878, 0.139, 0.0584, -0.129,
      0.0285, 0.0496, -0.0685, 0.0574, -0.125, -0.124, -0.136, -0.401, -0.141, 0.0462, 0.0591,
    ],
  },
};

// The committee: from the numbers put down in `weighAll`, for each of the STAGES of a strike. 48 hidden units: two networks of
// 24, added up.
const WEIGHING = [
  {
    mean: [
      -4.57, -0.799, -0.00117, -0.000331, 0.000217, -2.87, 5.82, 4.43, 1.24, 0.277, 0.108, 0.022, 0.117, 0.0272, 0.889, 0.136, 0.299,
      0.124, 0.338, 0.0964, 0.0888, 0.0428, 1.23, 0.297, 0.793, 0.665, 0.504, 0.642, -3.16, -0.000587, -1.88, -2.42e-5, 0.643, -1.84,
    ],
    spread: [
      3.5, 2.44, 0.09, 0.0395, 0.0157, 3.32, 4.08, 2.08, 2.37, 0.199, 0.238, 0.148, 0.322, 0.164, 0.662, 0.344, 0.459, 0.569, 0.417,
      0.179, 0.228, 0.159, 1.15, 0.834, 0.406, 0.473, 0.419, 0.326, 3.59, 0.0626, 2.7, 0.0109, 0.77, 1.53,
    ],
    units: [
      -0.383, -0.131, 0.0217, -0.0328, -0.0295, 0.161, 0.0421, 0.108, 0.196, 0.114, -0.072, -0.016, 0.0085, 0.384, -0.452, 0.0398, 0.0534,
      -0.317, -0.0406, 0.0737, -0.197, 0.127, -0.0199, 0.233, -0.00335, -0.048, -0.291, -0.557, -0.322, 0.0127, 0.0623, -0.0125, 0.0425,
      -0.294, 0.602, 0.401, 0.0452, -0.00918, -0.00789, 0.0134, 0.0999, 0.00589, -0.158, 0.333, -0.0344, -0.113, -0.0621, 0.0279, -0.116,
      0.168, -0.119, 0.24, -0.41, 0.0316, -0.0222, -0.0882, 0.0113, -0.462, -0.53, -0.227, -0.0629, -0.00381, -0.034, 0.146, -0.0302,
      -0.0308, -0.022, -0.0669, -1.1, 0.278, -0.319, -0.357, -0.00625, 0.00338, 0.0088, 0.317, -0.00114, 0.0398, -0.014, -0.264, 0.0939,
      -0.138, 0.0166, 0.094, -0.14, 0.0524, 0.26, -0.299, -0.159, 0.0176, 0.211, -0.26, 0.225, 0.12, 0.0293, -0.254, 0.199, 0.119,
      -0.0413, -0.00928, -0.138, -0.00235, 0.0403, -0.1, 1.99, 0.261, -0.561, -0.0127, -0.00881, 0.00691, -0.73, -0.318, -0.369, -0.467,
      -0.258, 0.0168, -0.0989, 0.136, -0.0158, 0.0137, -0.235, 0.112, 0.131, -0.0521, 0.32, -0.327, -0.135, -0.103, -0.168, -0.0451,
      -0.193, -0.0309, 0.177, -0.112, -0.0135, 0.0317, -0.0226, 0.194, 0.115, -0.922, 0.39, -0.152, -0.0116, 0.0273, 0.0204, -0.0704,
      -0.0172, -0.215, -0.313, 0.0178, 0.0902, -0.19, -0.0274, 0.49, 0.0156, -0.00254, 0.0415, -0.382, -0.107, -0.132, -0.301, 0.0756,
      -0.355, -0.0105, -0.146, -0.0916, -0.0299, -0.498, 0.093, -0.000542, 0.221, 0.0372, -0.109, 0.327, -0.00778, -0.201, -0.0102,
      -0.00645, -0.0387, -0.00385, -0.125, -0.104, 0.223, 0.198, -0.117, -0.058, -0.0427, -0.0562, -0.148, -0.173, -0.109, -0.047, 0.0465,
      0.148, -0.937, -0.474, 0.137, 0.181, 0.501, -0.0881, -0.00136, -0.0567, 0.0699, 0.187, -0.00148, -0.103, -0.011, -0.0326, 0.601,
      -0.588, -0.0266, 0.209, 0.0164, 0.00255, -0.0128, 0.149, 0.0297, 0.0787, -0.0903, 0.134, 0.045, -0.0266, -0.0475, 0.0288, 0.555,
      0.0979, -0.817, -0.0731, -0.0911, -0.961, -0.27, -0.234, -0.105, 0.278, -0.0558, 0.0304, 0.0411, 0.0551, -0.329, 0.0405, -0.405,
      0.0491, 0.0724, 0.0393, 0.175, -0.074, 0.0391, -0.0132, 0.0397, 0.0228, -0.113, -0.018, -0.126, 0.0261, -0.073, 0.0228, -0.0462,
      0.0109, 0.0562, -0.319, -0.0274, 0.108, -0.557, -0.0892, -0.0159, -0.366, -0.0595, -0.189, -0.0198, 0.0607, 0.256, -0.125, -0.266,
      -0.154, -0.00713, 0.0561, 0.00179, -0.0603, -0.0601, -1.08, 0.517, 0.37, 0.00921, 0.00274, -0.00681, 0.136, -0.1, -0.183, -0.00527,
      0.108, -0.119, -0.0868, -0.0273, 0.182, -0.418, -0.0555, -0.0303, 0.0714, 0.273, 0.129, -0.113, -0.18, -0.0374, 0.0243, -0.0419,
      -0.3, 0.0214, 0.0509, -0.371, 0.00531, 0.0357, 0.00476, -0.0964, 0.071, -2.31, 0.517, -0.47, 0.031, 0.00459, -0.0315, 0.185, 0.0846,
      -0.427, -0.0421, -0.0227, -0.493, -0.1, -0.121, -0.24, 0.0799, 0.00823, -0.0794, -0.0615, -0.115, 0.0282, 0.0156, -0.0746, -0.113,
      0.167, 0.0638, -0.073, -0.806, 0.0933, 0.135, 0.0223, 0.0666, 0.00715, 0.0565, 0.00026, -0.421, -0.125, -0.00623, -0.0142, 0.0209,
      0.0174, 0.522, 0.121, -0.148, -0.16, -0.412, 0.133, -0.0589, 0.723, -0.0259, -0.158, 0.242, -0.0777, -0.0462, -0.303, 0.232,
      -0.0856, -0.0155, -0.453, -0.0667, -0.0443, 0.0846, -0.0565, 0.065, 0.177, -0.00774, 0.293, 0.0437, -0.134, -0.0324, -1.62, -0.01,
      0.141, 0.0271, -0.0284, -0.0404, -0.345, 0.926, -0.0709, 0.324, -0.0694, -0.0483, 0.187, 0.0637, -0.067, -0.137, 0.129, -0.0911,
      0.281, -0.447, -0.0551, 0.208, -0.361, -0.0722, -0.0946, 0.0722, -0.131, -0.0406, -0.00496, -0.0788, 0.0169, 0.166, -0.0124, 0.245,
      -0.0192, 0.399, -0.00103, 0.00169, 0.000286, -4.47e-5, -0.000314, -0.000249, 0.00165, -0.000457, -0.000459, 0.00181, 0.0013,
      -0.000344, -0.000153, -0.00122, -0.00257, -0.0018, 0.00211, 0.000759, 0.00379, -0.000488, -0.000195, -0.00608, -0.00337, -0.000597,
      -0.00147, 0.00353, -0.00233, 0.000508, -0.000605, 0.000137, -0.000862, -0.000473, 0.00157, 0.000819, 0.032, -0.311, 0.126, -0.0179,
      0.0149, 0.0102, 0.565, -0.292, -0.221, 0.00206, -0.313, 0.424, 0.0553, -0.0909, 0.0679, 0.116, 0.0246, 0.117, -0.137, -0.0633,
      0.0408, -0.0491, 0.0192, -0.181, 0.162, 0.094, 0.0721, -0.0889, -0.774, 0.0332, -0.00945, 0.042, -0.00272, -0.119, 0.264, 1.58,
      0.563, -0.273, 0.00605, 0.0978, 0.0339, 0.327, 0.0728, 0.0479, 0.336, -0.0371, 0.0373, -0.0971, -0.077, -0.0057, -1.06, 0.14, 0.375,
      0.0088, -0.0753, 0.08, -0.342, 0.088, 0.294, -0.00355, 0.0738, 0.14, 0.0357, 0.0184, -0.988, -0.0128, -0.4, 0.0408, -0.0981, -0.199,
      -0.867, 0.429, -0.454, 0.0337, -0.00508, -0.0343, 0.0312, -0.207, -0.655, 0.079, -0.261, -0.0479, -0.124, -0.00855, -0.225, -0.205,
      -0.048, -0.0779, 0.0798, 0.00394, 0.575, -0.647, 0.107, 0.0255, -0.0704, 0.013, -0.14, -0.71, 0.447, 0.0867, 0.0387, -0.107,
      -0.00231, -0.011, 0.217, -0.283, 0.0649, -0.362, -0.00975, -0.00856, -0.00406, -0.0136, 0.221, -0.307, 0.148, 0.0419, -0.125,
      0.0535, -0.0579, 0.715, -0.0949, -0.0976, -0.208, -0.435, -0.103, 0.361, -0.704, 0.054, 0.0255, 0.0287, 0.176, -0.155, 0.257, 0.079,
      -0.158, -0.022, 0.0235, -0.016, -0.53, 0.0966, -0.987, -0.112, 0.0411, -0.00798, 0.00664, 0.00611, 0.22, -0.0958, 0.0445, 0.129,
      -0.12, -0.216, -0.057, -0.0588, 0.0193, 0.169, -0.143, -0.00185, 0.0673, 0.0274, -0.104, -0.0325, 0.0314, -0.124, 0.024, -0.229,
      0.126, -0.732, 1.04, -0.0613, -0.019, -0.00161, -0.0105, -0.00194, -0.178, 0.39, -0.171, 0.24, -0.00786, 0.0401, 0.0185, 0.139,
      -0.0798, 0.221, -0.15, 0.16, 0.1, 0.251, 0.0213, -0.0571, 0.000596, 0.381, 0.579, 0.269, -0.222, -0.365, -0.416, 0.00663, -0.386,
      0.0103, -0.114, -0.0388, 0.0241, -0.0865, 0.529, -0.00808, 0.61, 0.0235, 0.209, 0.268, -0.736, -0.145, -0.158, -0.041, -0.0441,
      -0.0137, -0.438, -0.000874, 0.0017, -0.296, 0.00982, -0.0212, -0.0274, 0.102, -0.0424, 0.0598, 0.233, -0.0387, -0.108, -0.0468,
      -0.0943, -2.13, 0.129, 0.115, -0.0749, -0.0131, -0.0944, 0.0253, 0.0539, -0.108, -0.0308, 0.0894, -0.0197, 0.0698, 0.103, -0.148,
      -0.508, 0.389, 0.0364, -0.0302, -0.0427, 0.0854, 0.032, 0.0616, 0.0463, 0.0518, 0.0178, -0.02, -0.0601, 0.00369, -0.38, 0.0565,
      0.0585, -0.0689, -0.0807, -0.363, 0.311, -0.0463, 0.111, -0.322, -0.0322, -0.0802, -0.0351, -0.11, -0.779, 0.0332, -0.462, 0.00989,
      -0.0281, 0.189, 0.231, -0.265, 0.203, -0.0067, 0.0242, 0.0104, 0.129, 0.141, 0.141, -0.241, 0.193, 0.0538, 0.0325, 0.125, -0.0177,
      -0.542, -0.157, -0.489, -0.0547, 0.221, 0.174, -0.011, -0.0955, -0.0505, -0.0136, 0.0115, -0.0598, -0.0326, -0.0521, 0.799,
      -0.000173, 0.689, 0.0261, -0.0447, -0.331, 0.458, 0.423, 0.466, 0.0251, -0.0166, -0.0301, -0.394, 0.00707, 0.0087, 0.104, -0.263,
      -0.247, 0.0928, -0.174, 0.514, 0.094, -0.116, -0.223, -0.477, 0.482, -0.0239, -0.136, 0.165, -0.189, 0.129, -0.1, 0.0775, -0.0857,
      0.0447, 0.0227, 0.0312, 0.00297, 0.00184, -0.0112, -0.0952, -0.944, -0.109, 0.221, -0.00441, -0.0322, -0.00322, 0.193, -0.123,
      -0.485, 0.489, 0.093, 0.0535, 0.15, 0.0502, -0.138, 0.112, -0.179, 0.158, 0.178, 0.236, 0.468, 0.343, -0.0178, 0.0161, -0.054,
      -0.0878, 0.028, -0.359, 0.0391, -0.196, -0.0165, 0.115, -0.0307, -0.0506, 0.457, 0.0189, 0.00646, 0.161, -0.014, 0.0243, 0.00724,
      0.174, -0.0178, -0.207, -0.172, 0.144, 0.0107, 0.101, -0.0563, -0.267, 0.0442, 0.144, 0.0744, 0.0825, 0.19, -0.315, 0.406, -0.0422,
      0.152, 0.111, 0.257, 0.0126, -0.186, -1.25, 0.0172, -0.0218, 0.133, -0.014, -0.054, 0.1, 1.02, 0.308, -0.383, -0.0155, 0.0793,
      0.0348, 0.346, 0.0212, 0.0166, -0.00648, 0.036, 0.0325, -0.142, -0.0332, 0.11, -0.963, 0.0759, 0.2, -0.124, -0.0227, 0.0689, -0.115,
      -0.0515, 0.466, -0.104, 0.026, 0.115, -0.0216, 0.0301, -1.08, -0.0224, -0.405, 0.0532, -0.104, -0.214, -0.705, -0.0188, 0.35,
      0.0189, 0.00221, -0.0105, 0.253, 0.0827, 0.462, 0.178, -0.0592, -0.0108, -0.0757, 0.0959, 0.239, 0.305, -0.00543, -0.0905, 0.0898,
      -0.16, 0.26, 0.316, -0.0521, 0.117, -0.486, 0.00691, 0.086, 0.25, -0.183, 0.207, 0.00942, 0.136, 0.00705, -0.0383, -0.334, 0.546,
      0.0198, -0.0887, 0.00547, -0.00349, 0.00694, -0.11, 0.0426, -0.0987, -0.4, 0.0425, 0.036, -0.105, 0.0261, -0.294, -0.171, 0.0491,
      0.166, -0.184, -0.0738, -0.27, -0.0461, 0.136, -0.489, 0.0487, -0.109, -0.187, 0.0406, -0.685, 0.00424, 0.0157, 0.18, 0.0429,
      -0.0549, 0.661, 0.287, 0.0318, -0.412, -0.0214, 0.00839, 0.00643, -0.221, 0.0223, -0.243, 0.19, 0.00074, -0.0353, 0.00519, 0.346,
      -0.0431, 0.0104, 0.35, -0.344, -0.277, -0.0408, 0.522, 0.548, -0.156, 0.0983, -0.0792, 0.0794, -0.0292, 0.0429, 0.0673, -0.0286,
      -0.023, 0.0874, -0.0243, -0.709, -0.126, -0.24, 0.169, -0.471, -0.0119, -0.0431, -0.0146, -0.615, -0.129, -0.102, -0.487, -0.0173,
      0.00967, -0.104, 0.014, 0.0303, 0.0981, -0.187, 0.0392, 0.0336, 0.085, 0.231, -1.7, 0.206, 0.126, -0.187, -0.104, -0.104, -0.0339,
      0.103, -0.21, 0.0107, -0.109, -0.0222, 0.00316, 0.18, -0.551, -0.141, -0.000308, -0.00536, 0.00738, 0.00823, -0.0735, -0.0229,
      -0.22, 0.0688, -0.112, 0.163, -0.117, 0.0363, -0.0404, -0.434, 0.0115, 0.0982, -0.203, 0.0563, 0.0372, -0.105, 0.00533, -0.00298,
      -0.0344, 0.181, 0.171, -0.0747, -0.519, -0.354, -0.00327, -0.0808, 8.48e-5, -0.0255, 0.133, 1.82, 0.389, 0.0698, 0.0223, -0.0101,
      -0.0162, -0.216, 0.0319, -0.109, 0.105, -0.00343, -0.214, -0.0671, -0.133, -0.0123, -0.343, -0.0696, -0.118, -0.372, 0.99, 0.0138,
      -0.0943, 0.155, -0.0688, 0.184, -0.17, -0.0823, -0.199, 0.276, -0.149, 0.0073, -0.102, -0.0217, 0.0429, -0.0908, -0.602, 0.0193,
      0.258, -0.000306, -0.00519, -5.07e-5, 0.301, -0.152, -0.315, 0.0893, -0.467, 0.682, -0.0286, -0.241, -0.0666, 0.116, -0.161, 0.0402,
      0.00585, 0.0295, 0.196, 0.132, -0.0553, -0.0686, 0.0125, -0.00678, -0.0545, -0.163, 0.132, -0.187, 0.00784, 0.107, 0.0237, -0.105,
      0.15, -1.6, -0.209, -0.141, -0.0131, 0.0118, 0.0107, 0.658, -0.0534, 0.151, 0.0849, -0.474, 0.326, -0.0146, -0.227, 0.0327, -0.122,
      0.204, -0.0461, -0.307, -0.167, 0.179, -0.305, 0.0913, -0.442, -0.149, -0.0517, 0.146, -0.00262, -0.203, 0.0038, -0.00869, 0.0506,
      0.00622, -0.0733, -0.0646, 0.717, 0.289, 0.0191, 0.0018, 0.0261, 0.0126, 0.412, -0.00446, -0.111, 0.252, -0.361, -0.0216, 0.0497,
      0.572, 0.0269, -0.315, 0.0948, 0.308, 0.268, -0.348, 0.293, -0.308, -0.0578, -0.36, 0.115, 0.0119, 0.101, -0.0857, 0.118, 0.362,
      0.0159, 0.253, 0.0132, -0.0928, -0.0387, -1.7, 0.105, 0.0656, 0.00841, 0.013, -0.00229, 0.154, -0.0132, -0.00385, 0.0793, -0.101,
      -0.0401, -0.0187, 0.0411, 0.0061, -0.323, -0.0297, 0.131, -0.685, -0.25, -0.0716, -0.418, -0.153, -0.349, -0.124, 0.136, 0.208,
      -0.131, -0.0825, -0.0198, 0.00157, -0.065, 0.00421, 0.0377, -0.237, -1.85, -0.0287, -0.0155, 0.0195, -0.0335, -0.0348, -0.577,
      0.0847, 0.179, 0.23, -0.0466, -0.0985, 0.122, -0.165, -0.016, 0.192, -0.88, 0.101, -0.0998, 0.0277, 0.0151, 0.263, 0.111, 0.167,
      -0.18, -0.129, 0.146, -0.127, 0.303, -0.123, 0.0147, 0.13, -0.0273, 0.0679, -0.0099, 1.05, 0.0411, -0.0315, 0.0111, 0.0159, 0.0104,
      -0.211, 0.0709, -0.0893, -0.0783, -0.148, 0.051, -0.026, 0.0184, -0.341, -0.0141, 0.0136, -0.439, -0.094, -0.0363, 0.136, 0.0069,
      -0.148, -0.126, -0.319, 0.28, 0.195, 0.426, 0.182, 1.11, -0.0102, 0.53, 0.0181, 0.013, 0.0959, -0.604, 0.336, 0.332, -0.00685,
      0.027, 0.0199, 0.0904, 0.113, 0.0341, -0.0271, -0.115, 0.169, -0.0292, -0.153, 0.405, -0.13, -0.113, 0.0629, -0.123, 0.0253, 0.395,
      0.286, 0.122, 0.00892, -0.151, -0.0953, 0.302, 0.427, -0.135, 0.172, -0.0125, -0.0186, 0.0177, -0.00756, 0.176, -1.73, -0.452,
      -0.594, -0.00832, 0.00291, 0.00636, 0.155, -0.0844, -0.302, -0.0171, -0.302, 0.0849, -0.193, 0.148, 0.0535, -0.228, -0.118, -0.0243,
      0.194, -0.21, 0.0816, -0.515, -0.0538, 0.0201, -0.0468, 0.0396, 0.111, 0.26, -0.0369, -0.267, -0.00801, -0.0987, 0.00167, -0.0471,
      0.126, 0.692, 0.159, -0.264, 0.00367, 0.00639, -0.00618, -0.0947, -0.00821, -0.219, 0.0328, -0.138, 0.0113, 0.0333, 0.00899, 0.0352,
      0.369, 0.0375, 0.128, 0.151, 0.0517, 1.01, 0.766, -0.0499, -0.234, -0.142, 0.00499, 0.102, -0.115, -0.0913, -0.118, -0.0272, -0.109,
      -0.0496, 0.161, -0.138, -1.77, 0.0426, -0.148, 0.00659, 0.023, 0.0022, -0.359, 0.0097, 0.158, -0.37, -0.0669, 0.083, -0.0602,
      -0.0157, -0.0303, -0.0439, 0.0158, -0.0677, 0.177, -0.208, 0.114, -0.0282, -0.0134, 0.643, 0.356, 0.071, -0.171, 0.628, -0.582,
      0.018, 0.00625, -0.223, 0.0149, 0.0021, 0.83, 0.0447, 0.594, -0.571, 0.0365, -0.0101, -0.0321, -0.00247, -0.0923, -0.611, -0.112,
      -0.203, -0.32, -0.142, -0.106, -0.259, -0.0809, -0.0452, -0.133, 0.0258, -0.0308, 0.0595, -0.124, 0.0673, -0.0522, 0.119, 0.0347,
      -0.171, -0.865, 0.36, 0.116, 0.0213, -0.0539, -0.0122, 0.052, 0.239, -0.496, -0.625, 0.618, 0.0221, -0.0726, -0.0556, 0.00249,
      -0.0274, 0.141, 0.117, -0.0168, -0.0209, 0.0218, -0.0384, -0.0579, -0.0218, 0.00769, 0.301, 0.0249, -0.0359, -0.794, 0.507, 0.00274,
      0.0197, -0.326, 0.00439, 0.00272, -0.0255, -0.00286, -0.488, 0.0398, -0.52, -0.00825, 0.0295, 0.388, -0.0941, 0.846, 0.179, 0.0162,
      2.59e-5, -0.00811, -0.103, -0.0483, -0.117, 0.212, 0.145, -0.0902, -0.084, -0.0863, 0.0598, -0.647, -0.0811, -0.162, 0.0746, 0.216,
      0.102, -0.341, -0.0405, -0.0778, 0.0693, -0.142, -0.317, 0.0198, 0.0145, -0.358, 0.00452, -0.145, -0.000507, 0.00838, -0.0454, -1.9,
      -0.142, -0.0925, -0.0307, -0.0282, 0.00344, -0.2, 0.149, -0.161, 0.342, -0.27, -0.0883, -0.113, -0.108, 0.0854, 0.0268, 0.048,
      -0.168, -0.272, -0.0571, -0.437, -0.963, -0.037, 0.262, 0.239, 0.0527, -0.176, 0.265, -0.124, -0.000804, -0.00118, -0.0557,
      -0.00359, -0.0013, 0.223, -0.263, 0.0684, 0.0222, -0.000521, 0.00342, -0.0108, -0.139, 0.0186, -0.0186, 0.0624, 0.0456, 0.0807,
      0.0491, 0.133, 0.00436, -0.815, -0.255, 0.158, 0.125, 0.219, 0.688, 0.0616, 0.457, -0.05, -0.143, 0.0237, -0.12, -0.102, 0.0294,
      0.302, -0.00785, 0.502, 0.00113, -0.02, 0.000133, -0.478, -0.0519, -0.00157, -0.00059, 0.000924, 0.000611, -0.262, -0.0375, -0.0709,
      0.034, -0.0504, -0.168, -0.00611, -0.0594, 0.171, 0.0339, -0.125, -0.00345, -0.219, 0.0673, -0.0535, -0.102, -0.00951, 0.0129,
      0.0286, 0.0268, 0.0699, 0.0268, -0.201, -0.0774, -0.00114, 0.0847, -0.00584, 0.0407, 0.0283, 1.64,
    ],
    struck: [
      -0.257, -0.33, -0.38, -0.42, 0.383, -0.398, 0.483, 0.298, 0.385, 0.447, 0.291, -0.287, -0.00191, -0.396, 0.58, 0.445, -0.382,
      -0.396, 0.353, -0.663, -0.246, 0.389, 0.264, -0.356, -0.357, 0.485, 0.291, 0.459, -0.348, -0.617, -0.26, 0.306, 0.258, -0.304, 0.28,
      0.335, -0.25, 0.33, 0.192, -0.254, -0.68, 0.417, 0.583, -0.544, 0.441, -0.39, -0.368, -0.101, 0.536, 0.505, 0.0053, 0.0364, 0.0391,
      0.359, -0.00445, 0.00318, -0.182, -0.108, -0.0177, -0.00414, -0.16, 0.0896, 0.503, -0.114, -0.105, 0.000298, -0.0958, 0.357,
      -0.0196, -0.0586, 0.169, -0.132, 0.00793, -0.0775, 0.473, 0.171, 0.229, 0.00873, 0.035, 0.0623, -0.0463, 0.0761, -1.51,
    ],
    among: [
      -0.146, -0.36, -0.162, -0.37, 0.0324, -0.218, 0.33, -0.202, 0.0555, 0.106, 0.235, -0.219, 0.000594, -0.226, 0.597, 0.229, -0.306,
      -0.159, 0.259, -0.55, 0.566, 0.302, 0.275, -0.221, -0.185, 0.717, 0.283, 0.0848, -0.306, -0.549, 0.169, 0.322, 0.268, -0.184, 0.237,
      -0.189, -0.235, 0.266, 0.134, -0.254, -0.282, 0.259, 0.192, 0.326, 0.238, -0.235, -0.27, 0.121, 0.0442, 1.09, 0.00081, -0.00253,
      0.00407, 0.33, -0.00467, -0.0635, 0.000663, -0.0354, -0.0259, -0.0466, -0.142, 0.0453, 0.249, -0.0797, -0.117, -0.0345, -0.0983,
      0.182, -0.111, -0.0837, 0.0233, -0.0836, -0.0203, -0.0997, 0.143, 0.0808, -0.0427, 0.00767, 0.0801, 0.00541, -0.0159, 0.095, 0.671,
    ],
  },
  {
    mean: [
      -4.57, -0.799, -0.061, -0.0165, 0.0102, -2.32, 4.9, 4.43, 1.08, 0.253, 0.211, 0.0149, 0.117, 0.0481, 0.889, 0.136, 0.299, 0.124,
      0.338, 0.0944, 0.0925, 0.0442, 1.23, 0.297, 0.793, 0.665, 0.589, 0.642, -3.16, -0.0419, -1.5, -0.00064, 0.677, -1.84,
    ],
    spread: [
      3.5, 2.44, 0.647, 0.254, 0.102, 3.19, 4.37, 2.08, 2.21, 0.205, 0.421, 0.122, 0.322, 0.215, 0.662, 0.344, 0.459, 0.569, 0.417, 0.182,
      0.233, 0.162, 1.15, 0.834, 0.406, 0.473, 0.364, 0.326, 3.59, 0.529, 2.49, 0.0474, 0.784, 1.53,
    ],
    units: [
      -0.294, -0.295, 0.0563, -0.185, -0.196, -0.192, 0.0141, -0.374, 0.202, 0.0963, -0.153, 0.0436, -0.0798, 0.517, -0.419, -0.0475,
      0.307, -0.145, 0.00979, 0.127, -0.544, 0.305, 0.0606, 0.114, 0.0924, -0.133, -0.0256, -0.0713, -0.675, 0.189, -0.0627, -0.182,
      -0.0433, 0.194, 0.862, 0.167, -0.337, 0.0232, 0.000195, -0.0137, -0.161, 0.0754, -0.442, 0.0355, -0.129, 0.0213, 0.00142, 0.0809,
      -0.00583, -0.191, -0.0893, -0.397, 0.0114, 0.018, 0.988, 0.424, 0.132, -0.00182, -0.17, 0.147, -0.0249, -0.134, -0.0488, 0.105,
      -0.0142, 0.318, -0.0222, -0.195, -0.249, -1.6, 0.419, 0.539, 0.000811, -0.11, -0.0677, -0.782, 0.0695, -0.0586, 0.332, 0.422,
      -0.0917, -0.0948, 0.144, -0.0713, -0.0272, -0.00612, 0.0701, -0.104, 0.207, -0.0345, 0.101, -0.209, 0.204, 0.0142, -0.14, -0.336,
      -0.176, 0.184, -0.0984, -0.0127, -0.139, 0.00366, 0.0802, -0.0663, 2.56, 0.131, -0.368, 0.0218, -0.102, -0.0709, -0.65, -0.204,
      -0.0883, -0.372, -0.0879, -0.028, -0.0703, 0.162, -0.0447, 0.277, -0.32, 0.406, 0.0372, -0.0605, 0.339, -0.754, -0.187, -0.0191,
      -0.0999, -0.0958, -0.046, 0.0126, 0.158, -0.197, 0.0425, -0.0922, -0.00799, 0.04, 0.203, -0.62, 0.109, -0.108, 0.0393, -0.012,
      0.0389, 0.0303, -0.0625, -0.155, -0.254, 0.029, 0.145, 0.0483, -0.0842, -0.249, -0.132, -0.0546, 0.0359, -0.289, 0.14, -0.238,
      -0.394, 0.15, -0.358, 0.136, -0.0134, -0.0271, 0.145, -0.486, 0.123, 0.0431, 0.272, 0.119, -0.164, 0.412, 0.0397, -0.0261, -0.00666,
      0.0491, 0.0168, 0.0265, 0.263, -0.0693, -0.248, -0.165, 0.0253, -0.0258, 0.028, -0.0908, -0.104, -0.12, 0.144, 0.0256, 0.0575,
      0.143, -0.276, 0.282, -0.0235, 0.212, 0.0892, 0.303, -0.0185, -0.248, -1.24, 0.0418, 0.00349, 0.194, -0.127, -0.0681, 0.159, 1.29,
      0.285, 0.591, 0.0579, 0.0613, -0.141, -0.326, -0.0795, -0.11, -0.0841, -0.146, -0.124, -0.0636, 0.0245, 0.218, 0.391, -0.33, -0.236,
      -0.335, 0.279, -0.0411, -0.146, 0.031, -0.104, 0.0244, 0.0309, 0.0853, -0.0227, -0.175, 0.053, 0.144, 0.000522, 0.0415, 0.0644,
      -0.167, -1.15, -0.0484, 0.128, 0.0469, -0.0105, 0.0713, 0.415, -0.025, -0.113, 0.077, -0.0879, -0.00972, -0.0723, -0.0361, -0.021,
      -0.505, -0.0384, 0.11, -0.781, -0.468, 0.109, -0.558, -0.0887, -0.505, -0.343, 0.141, 0.269, -0.192, -0.0937, -0.206, -0.094,
      -0.103, 0.0998, -0.083, -0.41, -2.45, 0.174, -0.246, 0.163, 0.125, -0.157, -0.254, -0.0998, 0.0624, -0.349, 0.0796, 0.224, -0.00347,
      -0.0371, 0.107, -0.00619, 0.103, -0.0529, 0.159, -0.085, -0.288, -0.183, -0.00651, 0.836, 0.727, 0.183, -0.0574, 0.0232, 0.121,
      0.0529, 0.138, -0.216, 0.104, -0.03, 0.471, 0.339, 0.457, -0.435, 0.0316, -0.0231, -0.0789, 0.0119, -0.0928, -0.551, -0.0149,
      -0.252, -0.394, -0.1, -0.0908, -0.106, 0.0178, -0.0212, -0.0275, -0.00203, -0.0489, 0.292, -0.255, 0.0258, -0.159, -0.0491, 0.0304,
      -0.206, -0.836, 0.302, 0.0993, 0.0567, -0.0189, 0.0196, -0.0177, 0.264, -0.579, -0.28, 0.0277, -0.0582, 0.0969, 0.0124, -0.642,
      -0.0514, 0.0964, -0.04, -0.0479, -0.0195, 0.129, 0.358, 0.114, 0.391, 0.451, -0.15, -0.0789, -0.0332, 0.207, 0.397, 0.05, 0.211,
      -0.178, -0.0477, 0.0301, 0.0273, 0.0327, -0.193, -0.0501, 0.0996, 0.0254, -0.08, -0.0422, -1.06, -0.447, -0.216, -0.00281, 0.0713,
      0.112, -0.234, -0.0613, 0.13, -0.0589, 0.315, -0.091, -0.0497, -0.392, -0.0152, 0.181, -0.149, -0.189, -0.234, 0.137, -0.164,
      0.0628, -0.0402, 0.297, -0.0105, 0.108, 0.0611, -0.0472, -0.0982, -0.296, 0.00278, -0.247, 0.118, 0.24, 0.00881, 1.86, -0.162,
      -0.208, 0.00741, -0.112, -0.0871, -0.326, -0.131, -0.145, 0.201, -0.207, -0.144, -0.11, -0.0104, -0.312, -0.234, -0.171, 0.099,
      -0.0178, 0.107, -0.673, -0.376, -0.0553, 0.287, 0.37, 0.141, 0.0297, 0.217, -0.0771, 0.19, 0.0386, -0.149, -0.0422, 0.0326, 0.245,
      -0.116, -0.241, -0.00799, 0.022, 0.0919, 0.00537, 0.116, 0.0166, -0.0212, -0.00375, -0.498, 0.284, 0.168, -0.121, -0.097, -0.225,
      -0.0826, -0.205, -0.519, 0.17, -0.0222, 0.11, -0.448, -0.104, 0.158, -0.131, -0.0524, 0.271, -0.369, -0.0541, -0.0542, 0.04, 0.112,
      -0.0842, 0.162, 1.42, 0.474, -0.213, 0.0668, 0.0775, 0.0971, 0.215, 0.0158, -0.00699, 0.137, -0.0469, -0.0191, -0.176, 0.122,
      0.00838, -1.02, -0.0826, 0.23, -0.19, -0.0357, 0.256, -0.0688, -0.0993, 0.41, -0.089, 0.0688, 0.0888, 0.0705, 0.017, -0.905, 0.0277,
      -0.523, -0.0882, -0.138, -0.265, -0.767, -0.0573, -0.239, -0.0128, 0.0154, -0.0133, 0.00916, -0.197, 0.0543, -0.351, -0.0266,
      -0.116, -0.0234, -0.101, -0.128, -0.328, 0.0294, 0.0213, -0.0872, -0.0059, 0.0715, -0.0107, 0.0203, -0.209, 0.225, -0.0493, 0.0488,
      -0.36, -0.377, -0.231, 0.0441, 0.104, 0.0285, 0.017, 1.03, 0.361, -0.00487, -0.174, 0.0421, 0.0448, -0.0131, -0.24, -0.261, 0.352,
      -0.225, -0.339, -0.641, -0.0421, 0.0482, 0.119, -0.0863, -0.0323, -0.0116, 0.0719, 0.231, 0.409, 0.618, 0.00458, -0.103, 0.123,
      -0.0775, -0.0149, 0.42, 0.0491, 0.156, 0.0178, -0.0992, -0.00176, -0.148, 0.0701, -0.823, -0.0122, 0.0799, -0.0476, -0.0227, -0.043,
      0.0551, -0.0597, 0.107, 0.185, -0.061, -0.11, 0.0341, -0.0363, 0.101, 0.192, -0.0816, 0.0608, -0.0235, 0.113, -0.302, 0.0964, 0.012,
      -0.0404, -0.0747, -0.135, -0.00721, -0.855, 0.97, -0.00383, 0.0789, -0.121, -0.06, -0.0728, -0.203, 0.481, 0.116, 0.22, -0.0117,
      0.12, 0.0607, 0.605, 0.0936, 0.0277, -0.0465, -0.277, -0.137, 0.0357, 0.157, -0.00845, -0.18, 0.415, 0.186, 0.159, -0.205, 0.125,
      -0.285, 0.314, -0.116, 0.112, 0.0633, -0.102, -0.0859, -0.117, -0.149, -0.0811, 0.0909, 0.0568, -0.0974, 0.0649, -0.608, -0.162,
      -0.258, -0.0963, 0.123, 0.0819, -0.373, 0.0719, -0.0638, -0.198, -0.11, -0.0821, -0.0913, 0.104, -0.016, 0.0704, 0.153, -0.0368,
      -0.195, -0.0448, 0.000922, -1.85, 0.118, 0.0892, -0.115, 0.0421, -0.159, 0.0393, 0.00169, -0.147, -0.0686, 0.125, 0.128, 0.0091,
      0.151, -0.242, -0.683, 0.508, -0.0152, 0.156, -0.013, 0.0314, 0.00535, 0.0407, 0.0673, 0.0414, 0.0292, 0.00807, -0.0387, -0.0575,
      -0.344, 0.00475, 0.166, -0.0654, -0.065, -0.297, 0.164, -0.0303, 0.0437, -0.275, -0.0259, -0.0885, -0.0216, -0.0477, -0.676, 0.0156,
      -0.516, 0.032, -0.00421, 0.203, 0.28, -0.173, 0.0106, 0.045, -0.0364, 0.0826, -0.322, 0.032, 0.0735, -0.0564, -0.111, 0.0435,
      -0.0045, 0.0907, 0.00597, -0.263, 0.00425, -0.655, -0.199, -0.0222, 0.0158, -0.265, 0.0327, 0.156, -0.398, -0.000801, -0.0373,
      0.0723, -0.0813, 0.965, 0.0992, 0.823, 0.0315, -0.00171, -0.0803, -0.505, 0.309, 0.0634, -0.0501, -0.0607, -0.0609, -0.101, 0.00486,
      -0.0429, -0.00221, 0.088, -0.241, -0.0948, -0.222, 0.0256, -0.331, -0.0456, -0.181, -0.274, 1.1, -0.0803, -0.0713, 0.167, -0.0812,
      0.206, -0.0838, -0.0836, -0.0584, 0.236, -0.246, 0.0641, -0.0731, -0.0688, 0.101, 0.0361, -0.81, -0.189, 0.273, -0.0371, -0.0245,
      -0.0448, 0.0874, -0.0699, -0.307, 0.315, -0.156, -0.0881, 0.0768, -0.0224, -0.102, 0.029, -0.098, 0.187, -0.113, 0.039, 0.455,
      0.339, 0.0311, 0.0991, -0.0476, -0.0988, 0.224, -0.495, -0.0148, -0.0895, -0.0565, -0.0283, -0.00258, -0.0375, 0.453, 0.495, 0.0428,
      0.288, 0.00988, 0.053, -0.0431, 0.186, 0.0171, -0.251, -0.12, 0.0406, -0.142, 0.0326, -0.0482, -0.185, 0.143, 0.145, 0.0216, 0.103,
      0.162, -0.503, 0.614, 0.00707, 0.136, -0.0478, 0.249, -0.0494, -0.0608, -1.05, 0.0585, 0.0721, 0.0815, -0.0553, 0.0805, 0.216,
      0.852, 0.388, -0.311, 0.086, 0.0689, 0.00837, 0.248, 0.0514, 0.0247, 0.0931, -0.0486, -0.0213, -0.156, -0.0398, 0.0138, -1.02,
      0.0237, 0.196, -0.0644, -0.0882, 0.129, -0.118, -0.0229, 0.319, -0.00929, -0.0195, 0.111, 0.0358, -0.0343, -0.967, -0.0266, -0.58,
      0.0421, -0.0508, -0.162, -0.722, 0.303, -0.172, 0.0939, 0.0999, 0.0399, 0.148, -0.066, -0.0165, -0.284, 0.179, 0.205, -0.0534,
      0.104, -0.0348, 0.475, 0.37, 0.0511, -0.707, 0.283, -0.0388, -0.646, 0.644, 0.109, -0.0664, 0.0394, 0.0495, -0.0207, -0.0512,
      -0.0427, -0.0353, -0.154, -0.0129, -0.278, 0.0483, 0.603, 0.179, -0.254, -0.0791, 0.0344, 0.0631, -0.0321, -0.0383, -0.154, -0.313,
      -0.105, 0.0189, -0.0485, 0.0182, -0.0776, -0.211, 0.0312, 0.0681, -0.308, -0.00306, 0.0685, -0.243, 0.0699, -0.319, 0.106, -0.13,
      -0.182, 0.245, -0.681, 0.219, 0.132, 0.34, 0.041, -0.133, 0.422, -0.0987, 0.234, -0.421, 0.165, -0.0978, -0.0886, -0.36, 0.0205,
      -0.372, -0.0452, -0.0271, 0.000731, -0.126, 0.218, -0.0262, -0.0283, 0.579, -0.275, -0.109, -0.188, 0.587, 0.585, 0.218, 0.0674,
      -0.0838, 0.0732, 0.034, 0.02, 0.0524, -0.00554, 0.0448, 0.159, 0.0703, -0.38, -0.274, -0.5, 0.158, -0.375, -0.0308, -0.14, 0.0137,
      -0.68, -0.147, -0.0396, -0.498, -0.00433, 0.0206, -0.133, 0.131, -0.0549, 0.0685, -0.415, 0.00844, -0.127, 0.0459, 0.0443, -1.62,
      -0.0212, 0.197, -0.24, -0.0948, -0.0331, 0.000651, 0.123, -0.227, 0.12, 0.0193, -0.0424, 0.0507, 0.115, -0.548, -0.251, 0.0663,
      0.0728, 0.142, 0.0228, 0.014, -0.0347, -0.245, 0.132, -0.0651, 0.0152, -0.0185, -0.0327, 0.00619, -0.331, -0.0107, 0.123, -0.113,
      0.0247, 0.0474, -0.0678, 0.0507, 0.0465, 0.0141, 0.259, 0.0175, -0.273, -0.676, -0.411, 0.000364, -0.0284, 0.00318, -0.0718, 0.0535,
      1.45, 0.157, 0.14, -0.0242, -0.0961, -0.0697, -0.269, 0.016, -0.0525, 0.133, 0.0923, -0.164, -0.0594, -0.179, 0.0778, -0.327,
      -0.079, -0.291, -0.212, 1.06, 0.039, -0.0107, 0.111, 0.0425, 0.145, -0.11, -0.0688, -0.0992, 0.232, -0.27, 0.11, -0.0505, -0.0595,
      0.093, 0.0457, -0.668, 0.0531, 0.252, 0.00402, -0.0436, 0.0154, 0.21, -0.167, -0.404, 0.128, -0.289, 0.925, -0.0779, -0.228,
      0.00185, 0.0898, -0.126, 0.131, 0.162, 0.0277, 0.104, 0.175, -0.0534, 0.0781, -0.201, 0.0685, -0.0354, -0.331, 0.237, -0.134,
      0.0699, -0.023, 0.124, 0.0155, 0.0812, -0.821, -0.282, -0.000162, -0.0229, 0.0676, 0.0725, 0.212, -0.00732, -0.131, 0.215, -0.441,
      0.609, 0.0652, 0.0212, -0.0123, -0.129, -0.0177, -0.0155, 0.0282, -0.067, 0.194, -0.523, 0.0549, -0.153, -0.46, -0.165, 0.086,
      0.217, -0.135, 0.00138, -0.0795, -0.00659, 0.0425, -0.149, 0.184, 0.664, 0.135, 0.222, 0.0125, -0.0365, 0.0563, 0.47, 0.16, -0.282,
      -0.453, 0.132, 0.124, 0.138, -0.123, -0.18, -0.000111, 0.196, 0.224, 0.0659, -0.309, -0.511, -0.574, 0.11, -0.0298, -0.214, 0.113,
      0.143, -0.318, -0.0833, -0.0809, -0.0469, 0.16, 0.11, 0.185, 0.045, 0.11, 0.116, -0.0447, 0.0195, 0.016, 0.0178, 0.415, -0.265,
      -0.113, -0.0291, -0.397, 0.029, -0.0768, -0.00342, -0.0173, -0.281, 0.00683, 0.00417, -0.322, 0.107, 0.132, -0.36, -0.152, -0.308,
      0.0107, 0.0526, 0.158, 0.0548, -0.359, -0.178, -0.0526, 0.00794, 0.0405, -0.0882, 0.0116, -1.52, -0.446, 0.145, -0.0539, 0.0851,
      0.0828, -0.37, 0.000333, 0.0266, -0.116, 0.217, 0.0231, 0.131, -0.527, 0.0276, 0.373, -0.608, -0.367, -0.383, 0.0998, -0.272, 0.384,
      -0.231, 0.22, 0.0608, -0.00507, -0.073, 0.115, -0.0254, 0.127, -0.0131, -0.198, 0.0629, 0.127, 0.00855, 0.782, 0.241, 0.161, -0.117,
      0.0607, 0.232, -0.0967, -0.0418, -0.0585, -0.0225, -0.222, 0.258, -0.0173, 0.247, -0.436, 0.0518, -0.0291, -0.145, 0.0391, -0.173,
      0.209, 0.301, -0.142, -0.379, 0.0606, 0.185, 0.301, 0.614, 0.172, 0.707, -0.0953, 0.23, 0.069, 0.0175, 0.273, -1.09, 0.335, 0.363,
      0.0464, 0.0588, -0.129, 0.222, 0.103, -0.197, -0.0991, -0.0912, 0.253, 0.0591, -0.049, 0.249, -0.04, -0.0909, 0.0509, -0.0667,
      0.0897, 0.21, 0.242, 0.181, -0.0242, -0.0997, -0.102, -0.0068, 0.299, -0.00282, 0.0231, 0.0486, 0.115, -0.09, -0.104, 0.213, -2.1,
      -0.0391, -0.671, 0.0494, -0.112, -0.191, -0.252, -0.0858, -0.318, 0.173, 0.00226, -0.0588, -0.000758, 0.00297, 0.566, -0.519,
      0.0949, -0.125, -0.283, -0.103, 0.205, -0.575, 0.148, -0.19, 0.4, 0.106, -0.103, 0.0774, 0.0812, -0.118, 0.106, -0.0311, -0.143,
      0.0395, 0.195, 0.195, -0.15, 0.0654, -0.0519, 0.0113, -0.0237, -0.192, -0.0328, -0.111, -0.129, -0.107, 0.243, 0.144, 0.184, 0.0364,
      -0.681, -0.0392, -0.182, 0.125, 0.316, 0.176, 0.659, 0.12, -0.24, 0.106, -0.122, -0.0365, -0.303, 0.205, 0.0605, 0.0645, 0.409,
      -0.0449, 0.0869, 0.0705, -0.872, -0.184, -0.0263, -0.0635, 0.0558, -0.102, -0.342, 0.024, 0.213, -0.37, 0.0537, 0.18, -0.0196,
      0.0117, 0.0238, -0.0985, 0.0358, -0.342, 0.403, -0.193, -0.0258, 0.135, -0.0118, 0.549, 0.554, -0.0034, 0.00619, 0.465, -0.389,
      -0.0496, -0.0649, -0.113, -0.0358, 0.0751, 0.819, 0.00235, 0.464, -0.441, -0.00914, -0.0521, 0.0529, -0.0609, -0.0793, -0.553,
      -0.0328, -0.196, -0.353, -0.0297, -0.0668, -0.17, -0.11, -0.049, -0.243, 0.0173, -0.0649, 0.182, -0.0721, 0.0201, -0.107, -0.0531,
      0.0411, -0.153, -0.833, 0.29, 0.186, 0.086, 0.0566, -0.213, -0.00195, 0.375, -0.583, -0.134, 0.0895, -0.0714, 0.035, -0.11, -0.0496,
      -0.152, -0.00621, 0.21, -0.0991, -0.0907, -0.00581, -0.0455, -0.0626, 0.31, 0.0282, 0.79, 0.206, -0.118, -0.596, 0.297, 0.0391,
      -0.0441, 0.132, -0.094, -0.0117, 0.021, 0.0925, -0.797, -0.177, -0.726, -0.0835, -0.0107, 0.522, 0.184, 0.765, 0.495, 0.054,
      -0.0354, -0.147, -0.422, -0.0699, -0.132, 0.241, 0.307, 0.0494, -0.156, -0.0577, 0.0701, -0.0376, -0.0784, 0.0199, 0.106, 0.143,
      -0.0104, -0.165, -0.0544, 0.125, 0.0238, -0.118, -0.395, 0.0893, 0.0546, -0.0844, 0.0742, 0.0212, -0.000718, 0.0633, -0.237, -1.91,
      -0.336, -0.128, -0.0547, 0.06, 0.0956, 0.0057, 0.132, 0.0517, 0.0377, -0.187, 0.0609, 0.0619, -0.0236, 0.0271, 0.0377, -0.0749,
      0.0328, -0.0344, -0.0949, -0.0614, -1.72, -0.181, 0.23, 0.0814, -0.0398, -0.151, 0.276, -0.0889, -0.105, -0.00898, 0.0832, 0.0244,
      0.00901, 0.249, 0.000658, 0.241, -0.106, -0.00393, -0.0139, 0.0229, 0.041, 0.0987, -0.587, 0.35, -0.154, -0.00185, 0.152, -0.00285,
      -0.00848, 0.409, -0.00264, -0.00143, -0.0165, -0.00108, 0.758, 0.513, -0.0678, 0.26, -0.245, 0.0443, 0.0263, -0.233, -0.0151,
      -0.0092, -0.115, -0.0888, -0.04, 0.0893, 0.322, -0.712, -0.139, -0.0292, -0.0289, 0.00378, 0.0299, -0.187, 0.0582, 0.112, -0.0344,
      -0.0712, 0.0324, 0.0149, -0.0747, 0.0874, 0.153, -0.0258, -0.117, -0.199, -0.109, 0.033, -0.0296, 0.131, -0.11, -0.144, -0.0272,
      0.072, -0.0109, -0.0845, 0.188, -0.000956, 0.236, 0.00347, 0.122, -0.067, 1.73,
    ],
    struck: [
      -0.251, -0.68, -0.524, -0.392, 0.356, -0.368, 0.284, 0.52, 0.371, 0.545, 0.228, -0.237, -0.314, -0.31, 0.527, 0.4, -0.331, -0.388,
      0.176, -0.614, -0.345, 0.387, 0.316, -0.328, -0.345, 0.454, 0.412, 0.455, -0.408, -0.567, -0.251, 0.312, 0.296, -0.309, 0.367,
      0.342, -0.35, 0.283, 0.174, -0.297, -0.375, 0.333, 0.627, -0.55, 0.349, -0.516, -0.453, -0.152, 0.69, 0.334, 0.0817, 0.122, 0.042,
      0.438, 0.0187, -0.122, -0.167, -0.136, -0.131, -0.0683, -0.138, 0.131, 0.513, -0.159, -0.0441, 0.0673, -0.152, 0.399, 0.22, -0.252,
      0.194, -0.0791, 0.0286, -0.143, 0.443, 0.177, 0.219, 0.0183, 0.0441, 0.115, -0.0031, 0.0188, -1.4,
    ],
    among: [
      -0.365, -0.33, -0.336, -0.418, -0.0233, -0.117, 0.167, -0.165, 0.256, 0.173, 0.212, -0.14, -0.242, -0.188, 0.562, 0.154, -0.392,
      -0.171, 0.203, -0.531, 0.541, 0.283, 0.303, -0.0897, -0.281, 0.784, 0.291, -0.115, -0.38, -0.589, 0.241, 0.323, 0.247, -0.179,
      0.283, -0.0218, -0.241, 0.278, 0.165, -0.349, -0.325, 0.32, 0.186, -0.192, 0.311, -0.303, -0.234, 0.106, -0.0604, 0.97, -0.025,
      0.103, -0.0851, 0.414, -0.036, -0.0469, -0.0121, -0.126, -0.126, -0.111, -0.128, 0.131, 0.232, -0.111, -0.133, -0.0559, -0.118,
      0.167, 0.015, -0.206, -0.0348, -0.0292, -0.083, -0.123, 0.232, 0.0746, -0.0845, 0.000751, 0.118, 0.0295, -0.00477, 0.245, 0.719,
    ],
  },
  {
    mean: [
      -4.57, -0.799, -4.77, -1.06, 1, -2.32, 4.92, 4.43, 1.08, 0.253, 0.211, 0.0149, 0.117, 0.0826, 0.889, 0.136, 0.299, 0.124, 0.338,
      0.0927, 0.0941, 0.0448, 1.23, 0.297, 0.793, 0.665, 0.602, 0.642, -3.16, -3.25, -1.5, -0.115, 0.676, -1.84,
    ],
    spread: [
      3.5, 2.44, 3.62, 2.6, 0.001, 3.19, 4.37, 2.08, 2.22, 0.205, 0.421, 0.122, 0.322, 0.276, 0.662, 0.344, 0.459, 0.569, 0.417, 0.182,
      0.236, 0.163, 1.15, 0.834, 0.406, 0.473, 0.353, 0.326, 3.59, 3.69, 2.49, 0.511, 0.783, 1.53,
    ],
    units: [
      0.208, -0.26, -0.0665, -0.591, 2.38e-234, -0.514, -0.169, -0.0313, -0.381, -0.0854, 0.00293, -0.0735, 0.0898, 0.013, -0.103, -0.176,
      0.297, -0.0455, -0.316, 0.0129, -0.179, -0.196, -0.185, 0.133, -0.151, -0.125, 0.182, 0.112, 8.15e-5, -0.28, -0.0695, -0.264, 0.181,
      0.303, -0.401, -0.0329, -0.147, 0.156, -0.0553, -1.82e-197, -0.0939, 0.165, -0.281, 0.339, -0.0868, 0.0534, 0.0112, 0.0185, -0.0305,
      -0.535, 0.233, -0.00109, 0.548, -0.0256, 0.0638, 0.766, 0.189, -0.339, 0.0525, -0.0732, -0.204, -0.0436, 0.171, 0.0391, -0.0108,
      0.211, -0.115, -0.01, 0.175, -0.357, 0.374, 0.46, -0.0925, -0.359, 1.2e-316, -0.371, 0.0235, -0.0647, 0.161, 0.372, -0.0786,
      -0.0491, 0.0287, 0.0558, -0.169, 0.19, 0.0355, 0.105, 0.248, 0.178, 0.0838, -0.246, 0.18, -0.231, -0.00119, -0.166, -0.368, 0.168,
      0.0448, -0.325, -0.125, -0.24, 0.0284, 0.0514, 2.59, 0.0161, -0.486, 0.00348, -0.433, -2.18e-316, -0.367, -0.167, -0.227, -0.309,
      -0.108, -0.106, -0.113, -0.0711, -0.309, -0.292, 0.0512, 0.0838, -0.177, 0.103, 0.0588, -0.46, 0.0606, 0.105, 0.604, 0.0346, -0.19,
      0.118, -0.0231, 0.266, 0.0139, -0.242, -0.136, 0.071, 0.31, -0.263, 0.114, -0.114, 0.127, -0.105, -2.04e-316, 0.0189, -0.0732,
      -0.275, -0.22, -0.0804, 0.243, 0.0337, -0.0491, -0.0705, -0.0481, 0.00138, -0.149, -0.396, 0.237, 0.122, -0.565, 0.0815, -0.311,
      0.0307, -0.0457, -0.0185, -0.0282, -0.349, -0.121, 0.213, 0.381, 0.0239, -0.0749, 0.514, -0.035, -0.0442, 0.212, -0.391, -0.528,
      -2.19e-316, -0.194, 0.0523, -0.0857, 0.293, -0.0445, 0.076, -0.0688, 0.196, 0.0809, -0.179, 0.12, 0.199, 0.0147, -0.172, 0.141,
      -1.89, 0.0882, 0.16, -0.0896, 0.0496, -0.0526, 0.0236, -0.0106, 0.081, -0.235, 0.0836, -0.00312, 0.0318, 0.114, 0.581, 0.246, 0.408,
      0.0596, -0.0552, -6.36e-243, 0.0442, 0.0937, -0.234, 0.183, 0.0404, 0.0219, 0.117, 0.0377, 0.759, 0.223, -0.134, 0.138, 0.0821,
      0.092, -0.149, -0.255, 0.133, -0.0996, 0.116, -0.0475, 0.0218, 0.0586, 0.0895, -0.0512, -0.0113, 0.102, -0.961, 0.0618, -0.275,
      -1.56, -0.103, -0.137, -0.0427, -0.12, 1.13e-316, -0.108, 0.0622, -0.155, 0.0931, 0.0724, 0.0626, 0.00138, -0.057, -0.173, -0.144,
      -0.00249, 0.105, 0.0335, 0.0436, 0.0908, -0.0663, 0.0269, 0.208, 0.109, 0.0869, 0.0988, -0.282, -0.021, -0.117, -0.143, -0.0525,
      -0.102, -0.00855, -0.0179, -0.793, 0.178, 0.113, -0.0318, 0.138, 1.91e-316, -0.111, -0.277, -0.257, -0.104, -0.243, 0.408, -0.00284,
      0.13, -0.181, -0.0201, -0.307, -0.0118, 0.176, 0.0261, 0.319, 0.555, 0.0215, -0.0892, -0.0498, 0.039, 0.111, 0.601, -0.0744, 0.197,
      -0.0216, 0.04, 0.135, -0.171, 0.585, -1.47, 0.413, -0.335, 0.325, -0.326, -2.13e-316, 0.139, -0.0822, -0.511, -0.0237, -0.143,
      -0.212, -0.053, -0.0699, -0.0493, -0.0427, -0.0372, -0.149, -0.0044, -0.0937, 0.0714, -0.0826, -0.0111, -0.202, 0.034, 0.0698,
      -0.19, -0.9, 0.284, 0.12, -0.0244, 0.0826, -0.101, 0.000758, 0.287, -0.557, 0.00166, -0.00037, -0.000906, -0.00204, -1.84e-316,
      -0.00118, -0.00162, -0.00118, 0.00023, -0.00235, -0.000803, 0.00155, 2.8e-5, 0.0019, 0.00112, 0.00234, -0.000975, -0.00068,
      -0.000281, 0.00218, 0.0021, 0.00288, 0.00172, -0.000813, -0.000361, -0.000533, 0.000812, -0.00142, -0.000377, -8.88e-5, 0.000445,
      -0.00333, -0.00208, -0.000732, -3.21, -0.149, -0.203, 0.0172, 0.172, 1.35e-316, -0.503, 0.201, -0.131, 0.158, 0.158, 0.182, 0.188,
      -0.0917, 0.211, 0.0821, -0.311, -0.0967, 0.165, -0.232, 0.291, 0.352, -0.46, -0.00477, -0.236, 0.0397, 0.0463, 0.425, 0.0371,
      -0.00312, 0.0542, -0.0919, 0.127, -0.102, 0.0459, 0.372, -0.289, 0.0359, -0.00446, 0.19, 1.63e-316, 0.163, -0.0309, -0.155, 0.144,
      0.261, 0.0365, 0.179, 0.112, 0.2, 0.022, 0.0365, 0.0858, 0.209, 0.403, -0.278, 0.518, 0.112, 0.282, -0.0653, -0.0532, -0.104,
      -0.585, -0.652, 0.158, 0.23, 0.0843, 0.18, 0.207, 0.0702, -0.0538, -0.337, -0.172, 0.0501, 0.257, 1.67e-252, -0.0559, -0.0307,
      -0.0615, -0.000279, -0.513, 0.101, 0.0531, -0.217, 0.0324, -0.268, -0.0864, -0.296, -0.558, 0.165, -0.06, 0.147, -0.508, -0.0575,
      0.242, 0.00513, -0.234, 0.325, -0.282, 0.0763, -0.0881, -0.0597, 0.0694, -0.0441, 0.153, 1.39, 0.35, -0.142, 0.258, -0.101,
      -2.19e-316, 0.36, -0.0169, -0.029, 0.229, -0.134, -0.0153, -0.146, -0.0959, 0.0226, -1.16, 0.0593, 0.192, -0.0492, -0.0504, 0.275,
      -0.346, 0.0234, 0.209, -0.00381, 0.033, 0.078, 0.0277, 0.0503, -0.22, -0.791, -0.235, 0.0768, -0.106, -0.168, -1.23, -0.147, -0.2,
      0.134, 0.147, 3.67e-230, -0.15, -0.127, -0.0808, -0.278, 0.033, 0.0764, 0.0157, 0.0309, 0.0714, -0.234, 0.107, -0.109, 0.153,
      -0.00681, 0.315, -0.085, -0.0818, 0.249, 0.257, 0.239, -0.0392, -0.092, -0.324, -0.14, 0.177, -0.0473, 0.0771, 0.0545, 0.894,
      -0.404, 0.00161, -0.000396, 0.00225, 0.00141, 7.09e-267, -0.0023, -0.00172, 0.000996, -0.000873, -0.00114, 0.0012, -0.000413,
      0.000182, 0.00268, 0.00109, 0.00141, 0.000409, -0.000824, -0.00244, 8.3e-5, -0.00101, 0.00511, 0.0027, 0.00264, 0.00103, -0.00271,
      4.32e-5, 2.22e-5, 0.000845, 0.00161, 0.00199, 0.00104, -0.0017, -0.000667, -0.0516, -0.25, 0.0827, -0.194, 0.0923, -1.66e-316,
      -0.0938, -0.17, 0.13, 0.291, -0.0944, -0.115, 0.0215, 0.0286, -0.0356, 0.0328, -0.112, -0.0105, 0.15, 0.221, -0.027, 0.194, 0.0296,
      0.118, -0.0905, -0.00783, 0.00819, -0.718, 0.962, 0.0384, 0.0614, -0.0451, 0.0147, 0.00558, -0.0571, 0.241, -0.12, 0.165, -0.0964,
      0.5, 2.6e-196, 0.297, 0.144, 0.131, -0.00418, 0.139, -0.0525, 0.0432, -0.027, -0.136, -0.121, 0.337, 0.171, 0.125, -0.17, -0.751,
      -0.579, -0.122, -0.0637, 0.0484, -0.0597, -0.0192, 0.0197, -0.0409, -0.105, -0.0228, -0.0784, 0.0245, 0.306, 0.111, 0.98, 0.13,
      -0.171, 0.062, -0.404, -1.95e-235, -0.254, -0.00844, -0.143, -0.307, -0.0988, -0.119, 0.0705, -0.145, -0.0107, 0.242, -0.14, 0.0154,
      -0.339, 0.103, 0.0102, -1.18, 0.0449, 0.435, -0.125, -0.0308, -0.122, 0.0549, -0.0707, -0.326, -0.345, -0.268, -0.0429, -0.0614,
      0.0962, -0.0898, -0.3, 0.283, -0.166, 0.249, 1.15e-316, 0.0757, 0.0452, 0.0733, 0.112, 0.0769, 0.0355, 0.00158, -0.0968, -0.0304,
      -0.476, 0.0371, -0.079, -0.0455, -0.114, -0.0664, -0.03, -0.0264, 0.262, -0.176, -0.0366, -0.0769, 0.0305, -0.0735, -0.569, -0.581,
      -0.408, 0.0799, -0.0239, 0.119, 0.0345, -0.0767, 0.0624, -0.114, 0.0217, 1.97e-316, -0.18, -0.0145, 0.103, -0.115, -0.119, 0.0727,
      0.000365, 0.063, 0.0157, -0.307, 0.0272, -0.562, -0.245, 0.163, -0.156, -0.364, 0.143, 0.111, -0.336, 0.0241, -0.115, 0.141,
      0.00761, 0.668, 0.621, 0.665, 0.0162, 0.086, -0.0992, -0.522, 0.214, -0.149, 0.115, 0.0622, 3.57e-317, -0.249, 0.0331, 0.109,
      -0.124, 0.3, -0.00688, -0.083, -0.0433, 0.0535, -0.236, 0.00897, 0.102, 0.0213, 0.0493, -0.494, -0.198, 0.0991, 0.309, 0.15, 0.165,
      -0.279, 0.0819, 0.081, -0.0361, -0.207, -0.209, 0.00889, 0.0939, -0.516, -0.908, -0.136, 0.165, 0.0484, -0.0527, 1.29e-316, 0.293,
      -0.19, -0.235, 0.114, -0.108, -0.0202, 0.0126, -0.0039, 0.0593, -0.217, 0.0311, 0.0963, -0.104, 0.125, 0.108, -0.164, -0.0108,
      -0.21, 0.101, -0.0258, 0.155, -0.197, -0.862, -0.125, -0.00289, 0.153, 0.0597, -0.0442, 0.161, 1.83, 0.0558, -0.142, 0.11, 0.0423,
      2.36e-316, 0.0511, -0.032, -0.124, 0.0537, -0.0491, -0.22, -0.0228, -0.166, -0.477, -0.225, -0.258, 0.442, 0.276, 0.107, 0.028,
      0.107, -0.255, 0.354, 0.524, 0.0427, -0.288, 0.319, 0.0756, -0.0409, -0.0351, -0.152, -0.0536, 0.0325, 0.302, 0.0437, 0.199, -0.107,
      0.21, -0.13, 8.19e-317, 0.392, -0.138, -0.0933, 0.117, -0.0542, 0.0185, -0.121, 0.041, 0.0605, -1.13, 0.0872, 0.216, -0.169,
      -0.0401, 0.13, -0.539, 0.0928, 0.159, -0.0163, 0.0776, 0.0938, -0.0285, -0.0283, -0.18, -0.787, -0.287, 0.044, -0.0734, -0.242,
      -1.42, -0.203, 0.572, -0.11, 0.657, -2.11e-316, 0.246, 0.158, 0.244, 0.44, 0.18, 0.0545, 0.159, -0.0235, 0.179, 0.51, -0.157, 0.187,
      0.219, 0.112, -0.267, 0.594, -0.0433, 0.166, -0.437, -0.00269, 0.136, -0.178, -0.0397, -0.251, -0.0184, 0.136, 0.0871, -0.00691,
      -0.19, 0.528, 0.113, -0.0582, 0.151, -0.0391, -1.49e-316, 0.184, -0.00577, -0.461, -0.147, -0.162, 0.0538, 0.0109, -0.0464, -0.0167,
      0.0393, 0.0533, -0.102, -0.296, 0.0226, 0.0679, -0.429, 0.0792, -0.364, 0.0308, 0.0442, 0.127, -0.00888, -0.276, -0.0782, 0.124,
      0.308, 0.0708, -0.0882, 0.294, -0.774, 0.209, -0.0934, 0.105, -0.485, -1.31e-316, -0.301, 0.00356, -0.29, -0.0744, -0.0376, 0.0455,
      -0.205, 0.254, 0.0623, 0.165, 0.481, -0.143, -0.307, 0.105, 0.579, 0.589, -0.0338, -0.0185, -0.0581, 0.0672, 0.016, 0.0855, 0.0698,
      0.0678, -0.00561, 0.115, -0.0473, -0.428, -0.109, -0.497, -0.146, -0.152, 0.0753, 0.103, -7.19e-317, -0.0658, 0.16, -0.148, 0.138,
      -0.387, 0.166, 0.101, -0.207, 0.0979, -0.306, -0.228, -0.171, -0.606, 0.119, -0.0418, -0.0118, -0.371, -0.415, 0.216, -0.0612,
      -0.0257, 0.0678, -0.126, 0.226, 0.0219, 0.0756, -0.0186, -0.0839, -0.0374, 0.987, -0.323, 0.14, 0.0809, -0.00175, 6.98e-317, 0.319,
      -0.18, -0.171, -0.0173, -0.119, 0.0589, 0.0258, -0.0631, 0.0919, -0.12, 0.188, 0.0779, 0.02, 0.0975, 0.234, -0.11, 0.0224, -0.119,
      0.0626, -0.0438, 0.201, -0.231, -1.21, -0.296, 0.0905, 0.0801, 0.0621, 0.00635, 0.267, 2.18, 0.303, 0.39, 0.107, 0.00209,
      -1.51e-316, -0.367, 0.0538, -0.0838, 0.199, -0.0232, -0.0302, 0.0533, 0.0213, 0.309, 0.0365, 0.0187, -0.243, -0.472, 0.544, 0.0237,
      -0.0638, 0.0921, -0.0961, 0.208, 0.0186, 0.00175, -0.0618, 0.125, 0.0812, -0.0763, -0.0117, -0.579, 0.0461, -0.148, -1.52, 0.235,
      0.134, 0.204, 0.248, -1.22e-316, 0.0499, 0.0351, -0.101, 0.0541, -0.304, 0.465, -0.0961, 0.0462, -0.132, 0.143, -0.00342, -0.0721,
      0.327, 0.0919, 0.0217, 0.19, -0.185, -0.0617, -0.07, -0.0409, -0.0325, -0.142, 0.248, 0.136, 0.0334, -0.126, 0.369, -0.0481, 0.224,
      -0.68, -0.214, -0.0379, -0.127, 0.0696, 7.31e-318, -0.254, -0.135, 0.0104, 0.148, -0.243, 0.451, 0.0674, -0.109, 0.0551, -0.207,
      0.00494, 0.076, 0.179, -0.0945, -0.184, -0.0971, -0.151, -0.144, -0.468, 0.0855, 0.171, 0.399, 0.0511, 0.0552, 0.0167, -0.0481,
      0.0717, -0.0194, 0.135, 0.399, 0.156, 0.0681, 0.0732, 0.304, 2.13e-316, 0.387, 0.226, -0.168, 0.146, 0.298, -0.0129, -0.156, -0.12,
      -0.105, 0.136, 0.409, -0.00186, -0.0973, -0.162, -0.418, -0.459, -0.229, -0.00673, -0.111, 0.179, 0.157, 0.0421, -0.363, -0.134,
      -0.0775, -0.0713, 0.186, -0.0786, -0.233, 0.274, -0.102, -0.0888, 0.0167, -0.0894, 8.41e-318, -0.101, 0.0159, -0.12, 0.0648, 0.121,
      -0.0591, -0.0173, -0.00964, -0.211, 0.0715, 0.0294, -0.0431, -0.0189, -0.0427, -0.0654, 0.0101, -0.0561, 0.183, 0.0546, 0.0931,
      0.0187, -0.489, 0.066, -0.157, -0.175, -0.187, -0.19, 0.00555, 0.0293, -1.32, -0.301, -0.0979, -0.289, -0.0187, 1.55e-317, -0.461,
      -0.0909, -0.0518, -0.125, 0.344, 0.157, 0.197, -0.329, 0.109, 0.235, -0.522, -0.325, -0.48, 0.0351, -0.194, 0.48, -0.236, 0.195,
      -0.0243, 0.033, 0.151, 0.102, 0.0239, 0.013, 0.24, -0.142, -0.192, 0.121, -0.0787, 0.435, 0.441, -0.00468, 0.0857, -0.349,
      1.28e-316, -0.0868, -0.017, 0.00819, -0.335, -0.165, 0.0816, -0.0604, 0.0523, -0.0219, 0.222, -0.0671, -0.38, -0.462, 0.182,
      -0.0233, -0.118, -0.0273, -0.349, -0.346, 0.121, 0.183, 0.437, -0.296, 0.506, 0.164, 0.199, -0.00472, 0.119, 0.00327, -0.254,
      0.0895, 0.22, 0.108, 0.193, 8.69e-317, -0.00539, -0.0927, -0.151, -0.197, 0.0113, 0.196, -0.0944, -0.0486, 0.132, 0.191, -0.309,
      0.122, -0.2, 0.0447, -0.3, -0.352, 0.0498, 0.244, -0.0384, 0.0555, -0.0245, 0.263, 0.0385, -0.0406, -0.0195, -0.0346, -0.511, 0.263,
      -0.0721, -0.559, 0.223, -0.13, 0.333, 0.0679, -6.28e-317, 0.185, -0.02, -0.114, 0.0678, 0.135, -0.17, -0.069, -0.0568, 0.0216,
      0.273, -0.142, -0.329, -0.0455, 0.0407, 0.207, 0.0846, -0.0305, 0.0294, 0.0307, 0.0867, 0.147, -0.125, -0.204, -0.539, -0.692,
      -0.724, 0.0176, -0.00449, -0.239, 0.103, 0.454, -0.389, 0.342, -0.309, 1.69e-316, -0.147, -0.042, -0.0731, -0.123, -0.104, -0.0448,
      -0.0263, 0.0536, 0.0268, 0.334, -0.012, -0.0478, -0.00215, 0.112, 0.167, 0.0191, -0.0106, -0.146, 0.147, 0.028, 0.0529, 0.0296,
      0.077, 0.465, 0.534, 0.352, -0.00659, 0.0363, -0.15, -0.193, 0.0392, -0.111, 0.0633, 0.0352, -1.2e-317, -0.116, 0.0106, -0.0164,
      -0.322, 0.0826, 0.223, -0.14, 0.0157, 0.055, -0.216, 0.0517, 0.128, -0.133, -0.0965, 0.203, -0.269, 0.0501, -0.0168, 0.136, -0.278,
      -0.296, 0.324, -0.815, -0.139, 0.176, 0.111, -0.0127, -0.0346, 0.57, 0.181, 0.327, -0.354, 0.284, -0.277, 2.29e-316, 0.107, -0.0654,
      -0.574, 0.0018, -0.175, -0.192, -0.00261, -0.0546, -0.0587, -0.112, -0.0555, -0.122, 0.03, -0.0946, 0.0668, -0.01, -0.00918, -0.123,
      0.0121, 0.121, -0.145, -0.878, 0.384, 0.0474, 0.00403, 0.0975, -0.123, -0.00571, 0.338, -0.585, 0.249, -0.146, -0.0078, -0.215,
      6.58e-220, -0.127, -0.163, -0.0573, -0.0403, -0.0965, -0.151, -0.1, -0.146, -0.067, 0.488, 0.183, 0.805, 0.00781, -0.267, -0.278,
      0.0961, 0.0651, -0.115, 0.134, -0.163, -0.0207, 0.0898, 0.0498, -0.239, -0.638, -0.583, -0.109, 0.0504, 0.559, -0.227, 0.236,
      -0.134, 0.287, 0.148, 2.17e-316, -0.164, 0.0564, 0.0986, -0.0683, -0.129, -0.111, -0.23, -0.202, -0.089, -0.684, 0.161, -0.129,
      -0.233, 0.0311, 0.248, 0.13, -0.169, 0.35, 0.0233, -0.0531, -0.115, 0.0849, 0.0444, -0.322, -0.606, -0.563, 0.0754, 0.0123, 0.0491,
      -0.935, -0.0908, 0.191, -0.258, -0.445, -9.49e-317, -0.179, 0.0782, -0.0467, 0.167, -0.0786, -0.025, -0.0693, 0.0153, 0.0793,
      -0.0578, -0.251, 0.249, -0.032, -0.0123, 0.0531, -2.02, 0.0782, 0.348, -0.193, 0.00136, 0.0199, 0.043, -0.0918, -0.0671, -0.395,
      0.032, -0.0297, 0.00446, 0.159, 0.328, 0.0398, -0.118, 0.135, 0.101, 2.21e-316, 0.138, 0.151, -0.409, 0.34, -0.135, 0.046, 0.166,
      0.095, 0.0507, 0.0485, -0.124, -0.1, 0.000165, 0.271, 0.17, 0.797, 0.0668, 0.0366, -0.0822, 0.123, 0.0709, -0.667, 0.0697, 0.0576,
      -0.00312, 0.141, 0.0978, 0.0735, 0.35, -0.654, 0.404, 0.51, -0.147, -0.436, -4.16e-218, 0.0454, 0.0312, -0.2, 0.262, 0.337, 0.0576,
      0.0705, -0.114, 0.136, -0.0824, 0.111, 0.148, 0.351, 0.138, -0.00495, -0.179, 0.128, -0.0273, -0.252, 0.0449, -0.0333, -0.36, 0.225,
      0.0743, -0.25, 0.0866, -0.326, -0.0152, -0.137, 1.69,
    ],
    struck: [
      -0.391, -0.42, -0.431, -0.353, 0.396, -0.563, 0.324, 0.128, 0.294, 0.573, 0.18, -0.255, -0.331, -0.305, 0.627, 0.347, 0.000614,
      -0.425, 0.527, -0.392, -0.179, 0.395, 0.318, -0.32, -0.292, 0.593, 0.439, 0.288, -0.419, -0.26, -0.427, 0.252, 0.225, -0.275, 0.382,
      0.219, -0.306, 0.3, 0.256, -0.312, 0.266, 0.4, 0.594, -0.452, 0.287, -0.73, -0.436, -0.374, 0.685, 0.154, 0.214, 0.181, 0, 0.276,
      -0.0295, -0.0744, -0.133, -0.113, -0.207, -0.0977, -0.169, -0.0414, 0.338, -0.0789, -0.0446, 0.0738, 0.0695, 0.442, 0.157, -0.224,
      0.162, 0.105, -0.073, -0.0826, 0.345, 0.307, 0.0189, 0.091, -0.12, 0.166, -0.0788, 0.186, -1.24,
    ],
    among: [
      -0.287, -0.299, -0.239, -0.308, 0.0672, -0.524, 0.268, -0.199, 0.224, 0.203, -0.121, -0.241, -0.232, -0.262, 0.469, 0.24, -0.000858,
      -0.151, 0.413, -0.409, 0.669, 0.262, 0.231, 0.0218, -0.154, 0.336, 0.434, -0.0224, -0.365, -0.255, -0.098, 0.278, 0.126, -0.215,
      0.328, -0.166, -0.296, 0.169, 0.115, -0.275, -0.542, 0.152, 0.229, -0.267, 0.485, -0.674, -0.279, -0.258, 0.0543, 0.592, 0.0857,
      0.359, 0, 0.245, 0.000338, -0.167, -0.00186, -0.131, -0.0849, -0.107, -0.166, -0.0611, 0.221, -0.105, -0.144, -0.0222, 0.0584, 0.26,
      -0.00854, -0.223, 0.0691, 0.131, -0.0149, -0.0465, 0.1, 0.215, -0.141, 0.0162, -0.0254, 0.174, -0.0502, 0.283, 0.793,
    ],
  },
  {
    mean: [
      -4.57, -0.799, -4.77, -1.06, 1, -2.27, 5, 4.43, 1.11, 0.253, 0.211, 0.0151, 0.117, 0.503, 0.889, 0.136, 0.299, 0.124, 0.338, 0.0846,
      0.095, 0.0451, 1.23, 0.297, 0.793, 0.665, 0.605, 0.642, -3.16, -3.25, -1.46, -0.146, 0.675, -1.84,
    ],
    spread: [
      3.5, 2.44, 3.62, 2.6, 0.001, 3.29, 4.34, 2.08, 2.25, 0.205, 0.421, 0.123, 0.322, 0.501, 0.662, 0.344, 0.459, 0.569, 0.417, 0.177,
      0.237, 0.164, 1.15, 0.834, 0.406, 0.473, 0.35, 0.326, 3.59, 3.69, 2.59, 0.655, 0.783, 1.53,
    ],
    units: [
      0.066, -0.338, -0.101, -0.455, 2.38e-234, -0.568, -0.25, -0.255, -0.406, 0.152, -0.0104, 0.00352, 0.0587, 0.0445, -0.309, -0.244,
      0.0973, -0.278, 0.0742, 0.0899, -0.277, -0.0393, 0.0184, -0.0821, 0.0351, -0.0152, 0.115, 0.0603, -0.0329, -0.177, 0.184, -0.214,
      0.136, 0.0968, 0.0244, 0.0345, -0.107, 0.157, -0.179, -1.82e-197, -0.294, 0.353, -0.435, 0.434, -0.0596, -0.0384, -0.0461, -0.0744,
      -0.151, -0.331, 0.2, -0.239, 0.335, 0.0964, 0.378, 0.604, 0.322, -0.263, 0.0263, 0.0226, -0.168, -0.0631, 0.0733, 0.0784, 0.0149,
      0.183, 0.236, -0.105, -0.0278, -0.0849, 0.518, 0.59, -0.07, -0.23, 1.2e-316, -0.454, 0.0207, -0.0696, 0.189, 0.412, -0.0483,
      -0.0757, -0.0218, 0.0369, -0.168, 0.0333, 0.00204, 0.294, 0.248, 0.043, 0.0582, -0.0927, 0.183, -0.158, -0.0287, -0.281, -0.176,
      0.127, 0.0439, -0.285, -0.0888, -0.0398, 0.0305, -0.0259, 2.06, -0.00559, -0.0506, -0.087, -0.019, -2.18e-316, -0.484, -0.164,
      -0.144, -0.0489, -0.0453, -0.00918, 0.114, 0.284, 0.522, 0.306, 0.066, -0.37, -0.385, -0.166, -0.219, 0.493, -0.000554, 0.213, 0.12,
      0.0114, -0.182, 0.131, 0.0418, 0.283, 0.242, -0.175, -0.258, 0.193, -0.134, 0.485, 0.103, -0.0582, 0.135, 0.0903, -2.04e-316, 0.113,
      0.0884, -0.301, -0.169, 0.0476, 0.253, 0.0451, -0.145, -0.0783, 0.0959, 0.0494, -0.0768, -0.256, 0.071, -0.133, -0.693, 0.0697,
      -0.186, -0.104, 0.0589, 0.0811, -0.184, -0.327, -0.107, 0.026, 0.372, -0.0978, -0.0615, 0.159, 0.0158, 0.00386, 0.167, -0.41,
      -0.567, -2.19e-316, -0.0599, 0.0592, -0.0893, 0.266, 0.0453, 0.0793, -0.118, 0.128, -0.00539, -0.0791, 0.103, 0.0809, -0.0174,
      -0.0809, 0.0842, -1.75, -0.0326, 0.0552, -0.0688, 0.0109, 0.0287, -0.00899, -0.0184, 0.104, -0.181, 0.0795, 0.0353, 0.0404, 0.128,
      0.538, -0.0708, 0.468, -0.0312, 0.466, -6.36e-243, 0.301, 0.208, 0.172, 0.334, 0.232, 0.138, 0.146, 0.0386, -0.0384, 0.295, -0.0243,
      -0.109, -0.00417, 0.244, 0.00701, 0.307, -0.0261, -0.049, -0.56, 0.112, 0.19, -0.0597, -0.024, -0.2, 0.0905, 0.366, 0.206, 0.0231,
      -0.341, 0.228, 0.245, -0.0915, 0.0848, -0.399, 1.13e-316, -0.153, 0.142, -0.126, -0.194, -0.0523, -0.0446, -0.176, 0.0316, 0.46,
      0.174, 0.15, -0.0715, -0.448, 0.193, 0.107, -0.724, 0.235, 0.0404, -0.0582, -0.0878, -0.206, 0.0364, -0.011, -0.118, -0.115, 0.111,
      0.345, -0.348, 0.222, -1.37, 0.112, 0.0417, -0.0285, 0.0801, 1.91e-316, 0.0161, -0.241, -0.171, 0.0092, -0.402, 0.841, 0.0221,
      -0.115, 0.0363, 0.0856, -0.0952, 0.0168, 0.12, -0.0176, 0.27, 0.505, -0.0615, 0.0666, -0.0872, 0.0639, -0.0424, 0.125, 0.0273,
      0.0534, -0.00661, 0.0786, 0.328, -0.201, 0.25, -1.79, 0.388, -0.378, 0.285, -0.377, -2.13e-316, 0.0882, -0.129, -0.564, -0.0675,
      -0.117, -0.253, -0.0802, -0.0372, -0.114, -0.0325, -0.0783, -0.128, -0.0369, -0.113, -0.0604, 0.0353, -0.0155, -0.0203, 0.0709,
      0.0455, -0.205, -0.779, 0.44, 0.0692, -0.00925, 0.0785, -0.119, -0.0424, 0.33, -0.626, -0.0439, -0.0622, -0.0201, -0.0585,
      -1.84e-316, -0.0705, -0.0316, -0.21, 0.0617, 0.0285, -0.0319, -0.0205, -0.00654, -0.0668, -0.143, 0.00829, 0.14, 0.0261, 0.0898,
      0.13, 0.00896, -0.056, 0.191, 0.211, 0.0652, 0.0733, -0.227, -0.165, -0.197, -0.225, -0.00168, 0.0583, 0.0158, 0.163, -1.69, -0.21,
      -0.0974, -0.21, 0.129, 1.35e-316, -0.623, 0.0188, 0.201, 0.128, 0.225, 0.209, 0.164, -0.304, -0.00437, 0.115, -0.434, -0.0464,
      -0.0198, -0.0618, 0.204, 0.444, -0.407, 0.13, -0.0902, -0.0428, 0.194, 0.355, 0.0714, 0.0493, 0.178, -0.124, 0.316, 0.0203, 0.0763,
      0.578, -0.243, 0.0458, 0.0973, 0.118, 1.63e-316, 0.32, -0.133, -0.154, -0.0725, 0.0591, -0.0861, 0.0822, -0.0618, -0.0452, 0.124,
      0.129, 0.195, 0.127, 0.103, -0.101, 0.24, 0.0293, 0.047, 0.0131, 0.212, -0.0632, -0.083, -1.23, -0.0815, 0.16, 0.222, 0.0419,
      0.00566, 0.347, 1.08, -0.327, -0.19, -0.00274, 0.118, 1.67e-252, 0.154, 0.036, -0.104, 0.0529, -0.485, 0.177, 0.126, -0.268, 0.262,
      -0.388, -0.109, -0.213, -0.306, 0.292, -0.0693, 0.132, -0.491, -0.0975, 0.201, -0.0397, -0.057, 0.227, -0.255, 0.0419, -0.146,
      -0.0223, -0.0185, -0.235, 0.156, 1.63, 0.324, -0.137, 0.233, -0.108, -2.19e-316, 0.22, -0.0268, -0.0167, 0.222, -0.00849, 0.0194,
      -0.127, -0.125, 0.217, -1.08, 0.145, 0.31, -0.0752, -0.0356, 0.179, -0.0885, -0.0318, 0.442, -0.0634, 0.0948, 0.0388, 0.12, -0.043,
      -0.206, -0.787, -0.365, 0.112, -0.096, -0.267, -1.03, -0.0258, -0.296, 0.133, 0.0551, 3.67e-230, -0.125, -0.197, -0.141, -0.292,
      -0.0812, -0.00589, -0.0926, 0.0175, 0.206, -0.31, -0.014, -0.0378, -0.0143, -0.0404, 0.246, -0.131, -0.00296, -0.041, 0.2, -0.11,
      -0.0451, -0.193, -0.427, -0.203, 0.191, 0.0276, 0.0427, 0.00914, 1.01, 0.26, -0.137, -0.0386, 0.225, 0.0532, 7.09e-267, 0.438,
      0.0398, 0.135, -0.111, 0.276, -0.0579, -0.115, -0.0197, 0.198, 0.0732, -0.046, -0.0617, -0.615, 0.275, 0.15, 0.288, 0.13, 0.0308,
      0.247, -0.0703, -0.00375, -0.152, 0.129, 0.0207, 0.036, -0.0199, -0.386, 0.181, -0.347, -1.12, -0.13, 0.0549, -0.097, 0.0296,
      -1.66e-316, -0.0201, -0.0815, 0.108, 0.224, -0.0268, -0.126, 0.0199, 0.0265, -0.0351, 0.202, -0.11, 0.067, 0.0639, 0.191, -0.0566,
      -0.000435, 0.0108, 0.0943, -0.0904, -0.0871, 0.0885, -0.723, 1.04, 0.0692, 0.0262, -0.13, 0.0072, 0.0162, -0.242, 0.295, -0.0778,
      0.351, -0.214, 0.491, 2.6e-196, 0.298, 0.152, 0.0882, 0.0934, 0.163, -0.225, -0.111, 0.0533, 0.0377, -0.306, 0.252, -0.0615, 0.2,
      -0.16, -0.424, -0.717, -0.0929, -0.0167, 0.0615, -0.00997, -0.0089, 0.0686, -0.188, -0.118, 0.0108, 0.0253, 0.488, 0.145, 0.0602,
      0.585, 0.0186, -0.0448, -0.154, -0.189, -1.95e-235, -0.28, -0.00781, 0.096, -0.198, -0.0145, -0.0682, -0.0529, -0.0871, -0.155,
      0.227, -0.108, 0.33, -0.0934, -0.124, -0.343, -1.24, -0.13, 0.393, -0.104, -0.11, -0.0311, 0.0811, -0.0365, -0.101, -0.383, -0.16,
      -0.0543, 0.116, 0.288, -0.0943, -0.462, 0.398, -0.273, 0.263, 1.15e-316, 0.134, 0.0605, 0.131, 0.038, 0.114, 0.0365, -0.00127,
      -0.067, -0.0678, -0.415, 0.0236, 0.0613, -0.114, -0.0599, -0.0842, 0.0187, -0.0383, 0.0942, -0.174, -0.0437, -0.035, -0.059,
      -0.0797, -0.482, -0.561, -0.417, 0.0617, 0.00991, 0.215, 0.379, -0.0512, 0.108, -0.178, -0.0379, 1.97e-316, -0.167, -0.0273, 0.0887,
      -0.233, -0.0661, 0.108, 0.04, 0.0796, -0.199, -0.248, -0.0382, -0.485, -0.305, 0.212, -0.171, -0.418, 0.185, -0.0719, -0.264,
      0.00355, -0.105, 0.146, 0.0583, 0.727, 0.575, 0.618, 0.00331, 0.103, -0.023, -0.372, 0.169, -0.129, 0.119, -0.212, 3.57e-317,
      -0.117, 0.0106, 0.102, 0.0502, 0.0664, -0.175, -0.0565, -0.0914, 0.364, -0.271, 0.174, -0.0802, 0.00504, 1.01, -0.116, -0.169,
      -0.00914, 0.0388, 0.097, -0.0931, 0.0175, -0.231, 0.275, 0.0476, -0.167, -0.11, -0.124, 0.082, -0.0816, -0.392, 0.0628, 0.24,
      0.0396, -0.37, 1.29e-316, 0.302, -0.042, -0.217, 0.432, -0.279, 0.00628, 0.0409, 0.116, 0.336, -0.304, 0.0675, 0.0508, 0.00358,
      0.012, 0.339, -0.113, 0.0501, -0.34, -0.209, 0.0528, 0.181, -0.537, 0.165, 0.259, -0.224, -0.062, -0.376, -0.0604, -0.0308, 1.36,
      0.149, -0.554, 0.0828, -0.645, 2.36e-316, -0.299, -0.206, -0.272, -0.473, -0.194, -0.105, -0.204, -0.07, 0.0539, -0.364, 0.062,
      -0.0115, -0.0778, -0.126, 0.0878, -0.474, 0.0685, -0.0263, 0.471, -0.0122, -0.183, 0.0178, 0.0724, 0.27, -0.0701, -0.245, -0.0889,
      -0.0348, 0.253, -0.38, 0.39, 0.282, 0.268, -0.426, 8.19e-317, 0.0774, 0.000987, -0.121, 0.326, 0.0809, -0.0212, -0.068, -0.204,
      0.317, -0.57, 0.164, -0.0233, 0.12, 0.106, -0.00572, -0.443, 0.0978, 0.00373, -0.187, 0.0578, 0.0823, -0.423, 0.157, -0.0522,
      -0.511, -0.138, -0.371, -0.00675, -0.36, -1.1, -0.0906, -0.189, 0.15, 0.491, -2.11e-316, 0.187, -0.0748, 0.1, -0.192, -0.0246,
      0.00626, 0.0847, -0.0182, -0.0236, 0.259, 0.218, -0.0492, 0.123, 0.163, -0.162, 1.58, -0.125, -0.213, 0.0344, 0.0797, -0.074,
      -0.0956, 0.0877, 0.148, 0.496, 0.039, 0.0712, -0.0647, -0.0953, -0.528, -0.218, -0.00493, -0.257, -0.0831, -1.49e-316, -0.136,
      0.065, -0.161, -0.184, 0.0758, 0.0721, 0.0617, -0.166, -0.118, 0.514, 0.0609, -0.314, 0.157, -0.0684, -0.411, -0.352, 0.181, 0.145,
      -0.059, -0.0438, -0.0453, 0.101, -0.115, 0.0965, 0.667, 0.717, -0.0605, 0.0237, 0.0378, -1.08, 0.213, -0.101, 0.069, -0.457,
      -1.31e-316, -0.356, -0.117, -0.229, -0.0914, 0.00596, -0.0106, -0.166, 0.221, 0.143, 0.235, 0.583, -0.171, -0.411, 0.118, 0.49,
      0.697, -0.0651, 0.0255, -0.0288, 0.0555, -0.013, 0.0115, 0.0672, 0.0957, -0.0758, 0.0914, 0.163, -0.351, -0.182, -0.378, -0.107,
      -0.153, -0.0315, 0.197, -7.19e-317, -0.313, 0.226, -0.0596, 0.121, -0.135, 0.34, 0.156, -0.0756, 0.0345, -0.347, -0.211, 0.174,
      0.0536, -0.232, -0.112, -0.18, -0.116, -0.06, -0.347, 0.0937, 0.187, 0.402, -0.027, 0.111, -0.0383, -0.0443, 0.0639, 0.0892, 0.0772,
      0.8, -0.383, 0.0995, 0.0899, -0.0616, 6.98e-317, 0.302, -0.169, -0.233, -0.003, -0.208, 0.0635, -0.0147, 0.00278, 0.106, -0.276,
      0.101, 0.0246, -0.0151, 0.0991, 0.155, -0.157, 0.0218, -0.21, 0.0856, -0.0171, 0.262, -0.206, -1, -0.33, 0.0707, 0.151, 0.0533,
      -0.0209, 0.226, 2.45, 0.065, 0.0644, -0.0663, 0.102, -1.51e-316, 0.204, -0.354, 0.437, -0.454, 0.102, 0.132, 0.00386, -0.0232,
      0.0925, 0.398, 0.0455, 0.268, -0.469, 0.0686, -0.373, -0.535, -0.522, 0.167, 0.0533, -0.0357, 0.218, -0.0517, -0.0443, -0.101,
      -0.14, -0.14, -0.177, 0.0602, 0.1, 0.134, 0.093, 0.168, 0.143, 0.184, -1.22e-316, 0.223, -0.311, -0.209, 0.0281, -0.43, 0.49,
      -0.056, -0.24, -0.129, 0.128, -0.343, 0.0284, 0.16, 0.0155, 0.0776, 0.152, 0.0129, 0.0348, -0.238, 0.0534, -0.00369, -0.156, 0.295,
      -0.174, -0.158, 0.0621, 0.159, -0.0435, 0.217, -0.933, -0.0312, 0.0368, -0.163, 0.00586, 7.31e-318, -0.108, -0.0601, -0.0357, 0.196,
      -0.681, 0.273, 0.0227, -0.0733, -0.0638, -0.244, -0.00802, -0.218, -0.0371, 0.0619, 0.0377, -0.531, -0.00834, -0.175, -0.239,
      -0.0269, 0.16, 0.167, -0.138, 0.0136, -0.158, -0.121, 0.132, -0.271, 0.231, 1.27, 0.119, 0.217, 0.293, 0.353, 2.13e-316, 0.584,
      0.21, -0.138, 0.123, 0.0255, -0.0735, -0.000483, 0.08, -0.186, -0.142, 0.389, -0.0494, 0.165, -0.173, -0.175, -0.811, -0.12, -0.281,
      0.253, -0.0145, 0.046, -0.0428, -0.0781, -0.112, 0.00671, 0.0348, 0.285, 0.00896, -0.0334, -0.852, 0.00868, -0.0647, 0.000893,
      -0.0929, 8.41e-318, -0.0928, -0.0603, -0.229, 0.04, 0.0364, -0.0406, -0.0198, -0.00492, -0.0804, -0.144, 0.00135, 0.0195, 0.081,
      0.0393, -0.0555, -0.179, -0.0469, 0.136, 0.141, 0.0583, -0.115, -0.108, -0.259, -0.163, -0.233, -0.0667, 0.0198, 0.00118, 0.12,
      -1.69, -0.336, 0.14, -0.222, -0.001, 1.55e-317, -0.376, -0.00898, -0.0244, -0.0911, 0.35, 0.053, 0.162, -0.469, -0.0663, 0.302,
      -0.422, -0.315, -0.392, 0.0233, -0.305, 0.359, -0.171, 0.12, -0.0516, 0.00232, 0.0736, -0.0258, 0.00794, -0.0446, 0.244, -0.251,
      -0.269, 0.0863, 0.0347, 0.998, 0.426, 0.0249, 0.089, -0.277, 1.28e-316, -0.038, -0.0152, -0.0685, -0.282, -0.121, 0.147, -0.0509,
      0.0453, -0.0612, 0.333, -0.0408, -0.432, -0.488, 0.304, -0.0419, -0.123, 0.00843, -0.418, -0.322, 0.081, 0.133, 0.405, -0.215,
      0.515, 0.155, 0.185, -0.038, 0.0958, -0.0292, -0.62, 0.028, 0.2, -0.00677, 0.0878, 8.69e-317, 0.0231, 0.0355, -0.277, -0.162,
      -0.173, 0.0399, -0.18, -0.0349, 0.139, -0.218, -0.134, 0.289, -0.162, -0.343, 0.175, -0.224, 0.0288, 0.21, 0.0139, -0.047, 0.137,
      0.745, 0.14, -0.217, -0.23, -0.118, -0.621, 0.0449, 0.000398, -0.545, 0.229, -0.264, 0.142, -0.198, -6.28e-317, 0.0988, -0.0359,
      -0.273, 0.105, 0.0181, -0.121, -0.0499, -0.126, 0.168, 0.366, 0.00869, -0.159, 0.309, -0.106, 0.0278, -0.142, 0.159, 0.262, 0.0657,
      -0.106, -0.133, 0.00181, -0.00846, -0.692, -0.67, -0.547, 0.00271, -0.0831, 0.0718, -0.228, -0.15, -0.0649, -0.00859, -0.225,
      1.69e-316, -0.141, -0.284, 0.103, -0.0786, -0.042, 0.0569, -0.0379, 0.126, -0.353, -0.232, -0.211, -0.0406, 0.0292, 0.315, 0.449,
      0.44, 0.027, -0.241, 0.241, -0.114, -0.0764, -0.0541, 0.373, 0.171, 0.0504, 0.0995, -0.214, 0.00805, 0.2, -1.01, 0.165, -0.309,
      0.191, -0.024, -1.2e-317, -0.098, -0.112, -0.0912, -0.359, -0.000217, 0.201, -0.109, 0.0316, 0.0761, -0.294, 0.019, 0.0293, -0.162,
      -0.0255, 0.156, -0.227, 0.0403, -0.178, 0.162, -0.243, -0.256, 0.158, -0.584, -0.184, 0.185, 0.135, -0.0019, -0.0248, 0.775, 0.195,
      0.381, -0.374, 0.264, -0.378, 2.29e-316, 0.0952, -0.123, -0.577, -0.0353, -0.107, -0.223, -0.0257, -0.0583, -0.116, -0.12, -0.0904,
      -0.161, 0.00688, -0.079, -0.049, 0.0178, 0.0575, -0.0176, 0.058, 0.122, -0.157, -0.835, 0.463, 0.0592, -0.0142, 0.0624, -0.0934,
      -0.0348, 0.421, -0.549, -0.011, 0.0644, -0.132, -0.141, 6.58e-220, -0.366, -0.333, 0.109, -0.136, -0.119, -0.0945, -0.0376, 0.105,
      -0.124, 0.0361, -0.104, 0.347, 0.149, -0.301, -0.216, 0.222, -0.24, -0.458, 0.226, -0.17, 0.0115, 0.104, 0.112, -0.0933, -0.263,
      -0.329, -0.303, 0.257, 0.452, -0.52, -0.0814, -0.0857, 0.00813, 0.173, 2.17e-316, 0.0961, 0.0663, 0.108, -0.00943, 0.0193, 0.045,
      -0.043, -0.143, -0.0834, -0.738, 0.0918, -0.136, -0.117, -0.123, -0.0167, 0.000389, -0.0479, 0.337, -0.0342, -0.00671, -0.0569,
      0.139, -0.149, -0.655, -0.638, -0.422, 0.0993, -0.0467, 0.0128, -0.251, -0.0751, 0.267, -0.407, -0.371, -9.49e-317, -0.19, 0.0616,
      0.0548, 0.0427, -0.111, 0.0186, 0.0471, -0.00816, -0.0432, 0.149, 0.0984, 0.0887, 0.0902, -0.112, -0.278, -1.66, -0.135, 0.115,
      -0.151, -0.0019, 0.0274, -0.0502, 0.0816, 0.0911, -0.15, 0.202, -0.044, 0.0358, 0.214, 0.223, 0.00668, 0.0585, 0.0181, 0.107,
      2.21e-316, 0.0755, 0.0821, -0.43, 0.345, -0.0725, 0.0119, 0.162, 0.073, 0.057, 0.0718, -0.149, -0.0715, 0.0219, 0.188, 0.0747,
      0.829, 0.0657, 0.146, -0.169, 0.0751, 0.0497, -0.592, 0.128, 0.0322, -0.00454, 0.125, 0.117, -0.00261, 0.541, -0.347, -0.187,
      -0.193, -0.0463, -0.114, -4.16e-218, 0.601, 0.00727, -0.0987, 0.0737, -0.115, 0.0674, 0.204, -0.699, 0.189, -0.151, -0.17, -0.046,
      -0.155, -0.111, -0.00645, -0.156, 0.119, -0.349, -0.142, 0.0411, 0.187, -0.218, 0.0647, 0.21, 0.101, 0.175, -0.211, -0.0433,
      -0.0247, 0.938,
    ],
    struck: [
      -0.274, -0.444, -0.444, -0.382, 0.369, -0.423, 0.325, -0.346, 0.293, 0.5, 0.195, -0.277, -0.397, -0.29, 0.578, 0.397, 0.285, -0.431,
      0.441, -0.467, -0.273, 0.404, 0.289, -0.443, -0.379, 0.505, 0.409, 0.431, -0.418, -0.22, -0.491, 0.415, 0.229, -0.257, 0.358, 0.227,
      -0.314, 0.326, 0.292, -0.426, -0.421, 0.482, 0.603, -0.453, 0.104, -0.532, -0.414, -0.289, 0.748, 0.173, 0.238, 0.116, 0, 0.153,
      -0.00792, -0.144, -0.159, -0.235, -0.218, -0.1, -0.173, 0.00789, 0.367, -0.105, -0.108, -0.039, -0.043, 0.336, 0.232, -0.13, 0.0373,
      0.0191, -0.0225, -0.0325, 0.335, 0.332, 0.163, 0.0999, -0.2, 0.0462, -0.102, 0.131, -1.39,
    ],
    among: [
      -0.296, -0.285, -0.215, -0.238, 0.152, -0.473, 0.291, -0.377, 0.238, 0.22, -0.225, -0.206, -0.23, -0.268, 0.538, 0.168, 0.195,
      -0.163, 0.412, -0.306, 0.556, 0.26, 0.274, -0.215, -0.371, 0.411, 0.526, 0.185, -0.426, -0.224, -0.0213, 0.254, 0.207, -0.161,
      0.341, -0.229, -0.204, 0.194, 0.222, -0.276, -0.296, 0.0553, 0.257, -0.203, 0.788, -0.342, -0.243, -0.223, 0.0546, 0.683, 0.00592,
      0.326, 0, 0.139, -0.00708, -0.146, -0.0127, -0.152, -0.129, -0.137, -0.17, 0.0192, 0.236, -0.0724, -0.123, -0.107, -0.00472, 0.184,
      0.0301, -0.148, 0.019, 0.099, -0.0331, -0.0466, 0.155, 0.188, -0.0451, 0.0505, -0.0625, 0.0758, -0.0955, 0.338, 0.777,
    ],
  },
];
