// The note detector on synthetic tones: node --test piano/tests/engine.test.mjs
// The tones are made here (inharmonic partials that decay, a short knock at the attack, a little noise). The tests say
// whether the detector keeps the rules (which strike counts for which step, what is no strike at all), not how well it
// hears a real piano in a real room.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../engine.js';

const FS = 48000;

function noise(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2147483648 - 1;
  };
}

/** A strike: { midi, time, level = 0.2, hold = 0.6, cents = 0 }. */
function render(strikes, seconds, { fs = FS, floor = 1e-4, cents = 0, seed = 7 } = {}) {
  const out = new Float32Array(Math.round(seconds * fs));
  const rnd = noise(seed);
  for (let i = 0; i < out.length; i++) out[i] = floor * rnd();
  for (const { midi, time, level = 0.2, hold = 0.6, ...own } of strikes) {
    const f1 = 440 * 2 ** ((midi - 69 + (cents + (own.cents ?? 0)) / 100) / 12);
    const B = 1.2e-4 * Math.exp(0.0885 * Math.max(0, midi - 48));
    const from = Math.round(time * fs);
    const to = Math.min(out.length, from + Math.round((hold + 0.4) * fs));
    for (let n = 1; n <= 14; n++) {
      const f = n * f1 * Math.sqrt((1 + B * n * n) / (1 + B));
      if (f > Math.min(6000, 0.45 * fs)) break;
      const amp = level * 10 ** (-(4 * (n - 1) * (midi / 60)) / 20) * (midi < 45 && n === 1 ? 0.4 : 1);
      const rate = (0.6 + midi / 60 + 0.25 * n); // 1/s
      const phase = 6.28 * Math.abs(rnd());
      for (let i = from; i < to; i++) {
        const t = (i - from) / fs;
        const damp = t > hold ? Math.exp(-(t - hold) / 0.05) : 1;
        out[i] += amp * Math.min(1, t / 0.003) * Math.exp(-rate * t) * damp * Math.sin(2 * Math.PI * f * t + phase);
      }
    }
    const knock = Math.min(to, from + Math.round(0.02 * fs));
    for (let i = from; i < knock; i++) out[i] += 0.15 * level * rnd() * Math.exp(-((i - from) / fs) / 0.004);
  }
  return out;
}

const plain = (id, notes, more = {}) => ({ id, notes, held: [], also: [], then: [], ...more });
/** A list of steps as the app would give them: each with the next four behind it. */
const chain = (steps, i) => ({ ...steps[i], then: steps.slice(i + 1, i + 5).map(({ then, ...s }) => s) });

/**
 * Plays audio to an engine. `steps` are asked for one after the other; every match is answered `answer` s later with the
 * step behind it. `at` is when the first target is set.
 */
function run(audio, steps, { fs = FS, block = 1024, answer = 0.05, at = 0, engine = createEngine({ sampleRate: fs }) } = {}) {
  const events = [];
  const due = [{ time: at, i: 0 }];
  for (let pos = 0; pos < audio.length; pos += block) {
    while (due.length && due[0].time <= pos / fs) {
      const { i } = due.shift();
      engine.setTarget(i < steps.length ? chain(steps, i) : null);
    }
    for (const e of engine.process(audio.subarray(pos, Math.min(audio.length, pos + block)))) {
      events.push(e);
      if (e.type === 'match') due.push({ time: (pos + block) / fs + answer, i: steps.findIndex((s) => s.id === e.id) + 1 });
    }
  }
  return { events, matches: events.filter((e) => e.type === 'match'), engine };
}

test('answers in the shape of the contract and hears 10 to 20 times a second', () => {
  const audio = render([{ midi: 60, time: 1, hold: 1.5 }], 3);
  const { events, engine } = run(audio, [plain(1, [60])]);
  const hears = events.filter((e) => e.type === 'hear');
  assert.ok(hears.length >= 30 && hears.length <= 60, `${hears.length} hear events in 3 s`);
  for (const h of hears) assert.ok(Number.isFinite(h.level) && Array.isArray(h.notes) && Number.isFinite(h.time));
  const ringing = hears.find((h) => h.time > 1.4 && h.time < 1.6);
  assert.ok(ringing.notes.some((n) => n.midi === 60), JSON.stringify(ringing));
  assert.ok(Number.isFinite(engine.latency) && engine.latency > 0 && engine.latency < 0.3);
  for (const name of ['setTarget', 'process', 'setOptions', 'reset', 'getProfile']) assert.equal(typeof engine[name], 'function');
});

test('confirms single keys over the whole range, soon and with the right time', () => {
  for (const midi of [30, 38, 45, 52, 60, 67, 74, 81, 88]) {
    for (const level of [0.3, 0.01]) {
      const { matches } = run(render([{ midi, time: 1.2, level, hold: 1 }], 2.4), [plain('a', [midi])]);
      assert.equal(matches.length, 1, `key ${midi} at ${level}: ${matches.length} matches`);
      assert.equal(matches[0].id, 'a');
      assert.ok(Math.abs(matches[0].onsetTime - 1.2) < 0.04, `key ${midi}: onset ${matches[0].onsetTime}`);
      assert.ok(matches[0].time - 1.2 < 0.3, `key ${midi}: decided after ${matches[0].time - 1.2}`);
      assert.ok(matches[0].confidence > 0 && matches[0].confidence <= 1);
    }
  }
});

test('does not take a neighbour, an octave or a twelfth for the key', () => {
  for (const midi of [43, 55, 64, 76]) {
    for (const off of [-12, -2, -1, 1, 2, 7]) {
      const { matches } = run(render([{ midi: midi + off, time: 1, hold: 1 }], 2.2), [plain(1, [midi])]);
      assert.equal(matches.length, 0, `asked ${midi}, struck ${midi + off}`);
    }
  }
});

test('confirms chords, and not chords with a key missing or replaced', () => {
  const strike = (keys) => render(keys.map((midi, i) => ({ midi, time: 1 + 0.006 * i, hold: 1.2 })), 2.4);
  for (const chord of [[48, 55, 64], [60, 64, 67], [41, 53, 60, 69], [57, 60, 64]]) {
    const right = run(strike(chord), [plain(1, chord)]);
    assert.equal(right.matches.length, 1, `chord ${chord}`);
    assert.ok(Math.abs(right.matches[0].onsetTime - 1) < 0.05);
    const last = chord[chord.length - 1];
    // (a key whose partials another key of the chord makes as well may be missed without notice, says the contract)
    const covered = [12, 19, 24, 28, 31].some((d) => chord.includes(last - d));
    if (!covered) assert.equal(run(strike(chord.slice(0, -1)), [plain(1, chord)]).matches.length, 0, `${chord} without ${last}`);
    const replaced = run(strike([...chord.slice(0, -1), last + 1]), [plain(1, chord)]);
    assert.equal(replaced.matches.length, 0, `${chord} with ${last + 1} for ${last}`);
  }
});

test('reports a chord built key by key and confirms it when it is complete', () => {
  const audio = render([{ midi: 48, time: 1, hold: 4 }, { midi: 55, time: 1.9, hold: 3 }, { midi: 64, time: 2.8, hold: 2 }], 4.4);
  const { events, matches } = run(audio, [plain(1, [48, 55, 64])]);
  const progress = events.filter((e) => e.type === 'progress');
  assert.ok(progress.some((p) => p.have.includes(48) && p.missing.includes(64)), JSON.stringify(progress));
  assert.equal(matches.length, 1);
  assert.ok(matches[0].time > 2.8);
});

test('one strike is one target: ringing does not match, a re-strike 129 ms later does', () => {
  const steps = [1, 2, 3].map((id) => plain(id, [64]));
  const once = run(render([{ midi: 64, time: 1, hold: 2.5 }], 4), steps);
  assert.deepEqual(once.matches.map((m) => m.id), [1]);
  const twice = run(render([{ midi: 64, time: 1, hold: 0.09 }, { midi: 64, time: 1.129, hold: 1 }], 3), steps);
  assert.deepEqual(twice.matches.map((m) => m.id), [1, 2]);
  assert.ok(Math.abs(twice.matches[1].onsetTime - 1.129) < 0.04);
});

test('judges pipelined strikes from its buffers while the app answers late', () => {
  const keys = [60, 62, 64, 65, 67, 69, 71, 72];
  const steps = keys.map((midi, i) => plain(i, [midi]));
  const audio = render(keys.map((midi, i) => ({ midi, time: 1 + 0.129 * i, hold: 0.12 })), 3);
  const { matches } = run(audio, steps, { answer: 0.18 });
  assert.deepEqual(matches.map((m) => m.id), steps.map((s) => s.id));
  matches.forEach((m, i) => assert.ok(Math.abs(m.onsetTime - 1 - 0.129 * i) < 0.045, `step ${i}: ${m.onsetTime}`));
});

test('a target set a little after its strike is still matched, a strike long before it is not', () => {
  const audio = render([{ midi: 67, time: 1, hold: 2 }], 3);
  assert.equal(run(audio, [plain(1, [67])], { at: 1.15 }).matches.length, 1);
  assert.equal(run(audio, [plain(1, [67])], { at: 1.9 }).matches.length, 0);
});

test('follows a player who moved on', () => {
  const steps = [plain('a', [60]), plain('b', [57, 64, 72]), plain('c', [62]), plain('d', [65])];
  const strikes = [[57, 1], [64, 1], [72, 1], [62, 1.5]].map(([midi, time]) => ({ midi, time, hold: 0.4 }));
  const audio = render(strikes, 3);
  const { matches } = run(audio, steps);
  assert.equal(matches[0]?.id, 'b');
  assert.deepEqual(matches[0].skipped, ['a']);
  assert.equal(matches[1]?.id, 'c');
});

test('noise, knocks, hum and silence match nothing', () => {
  const rnd = noise(3);
  const seconds = 5;
  const sounds = {
    silence: () => 0,
    noise: () => 0.05 * rnd(),
    hum: (t) => 0.1 * Math.sin(2 * Math.PI * 100 * t) + 0.05 * Math.sin(2 * Math.PI * 200 * t) + 0.02 * Math.sin(2 * Math.PI * 300 * t),
    knocks: (t) => 0.4 * rnd() * Math.exp(-(t % 0.5) / 0.01),
    clicks: (t) => ((t % 0.6) < 0.03 ? 0.3 * Math.sin(2 * Math.PI * 1000 * t) * Math.exp(-(t % 0.6) / 0.008) : 0),
  };
  for (const [name, f] of Object.entries(sounds)) {
    const audio = Float32Array.from({ length: seconds * FS }, (_, i) => f(i / FS));
    for (const notes of [[60], [79], [43], [48, 55, 64]]) {
      const { events } = run(audio, [plain(1, notes)]);
      assert.equal(events.filter((e) => e.type === 'match' || e.type === 'wrong').length, 0, `${name} for ${notes}`);
    }
  }
});

test('the click of a metronome is not called a wrong key', () => {
  // a click has a pitch, but it is gone at once: a key can only be called wrong if it still rings a moment later
  for (const hz of [1000, 1500, 2200, 2700]) {
    const audio = Float32Array.from({ length: 4 * FS }, (_, i) => {
      const t = (i / FS) % 0.6;
      return t < 0.06 ? 0.3 * Math.sin((2 * Math.PI * hz * i) / FS) * Math.exp(-t / 0.016) : 0;
    });
    for (const notes of [[43], [60], [48, 55, 64]]) {
      const { events } = run(audio, [plain(1, notes)]);
      assert.equal(events.filter((e) => e.type === 'match' || e.type === 'wrong').length, 0, `${hz} Hz for ${notes}`);
    }
  }
});

test('two steps struck 40 ms apart are two strikes, a chord spread as much is one', () => {
  const strikes = [{ midi: 72, time: 1, hold: 0.5 }, { midi: 55, time: 1.04, hold: 0.5 }];
  const audio = render(strikes, 2.5);
  const { matches } = run(audio, [plain(1, [72]), plain(2, [55]), plain(3, [72])]);
  assert.deepEqual(matches.map((m) => m.id), [1, 2]); // and the third step, the first key again, gets nothing
  assert.deepEqual(run(audio, [plain(1, [55, 72]), plain(2, [55]), plain(3, [72])]).matches.map((m) => m.id), [1]);
});

test('the size of the blocks does not matter', () => {
  const keys = [60, 64, 67, 72];
  const steps = keys.map((midi, i) => plain(i, [midi]));
  const audio = render(keys.map((midi, i) => ({ midi, time: 0.8 + 0.4 * i, hold: 0.35 })), 3);
  const text = (matches) => matches.map((m) => `${m.id} ${m.onsetTime.toFixed(3)}`).join();
  const ids = [128, 441, 4096, 1 << 20].map((block) => text(run(audio, steps, { block, answer: 0 }).matches));
  assert.equal(ids[0].split(',').length, 4);
  for (const x of ids) assert.equal(x, ids[0]);
});

test('works at every sample rate from 16 to 96 kHz', () => {
  for (const fs of [16000, 22050, 32000, 44100, 48000, 88200, 96000]) {
    const steps = [plain(1, [57]), plain(2, [60, 64, 67])];
    const audio = render([{ midi: 57, time: 1 }, { midi: 60, time: 1.7 }, { midi: 64, time: 1.7 }, { midi: 67, time: 1.7 }], 2.8, { fs });
    const { matches } = run(audio, steps, { fs });
    assert.deepEqual(matches.map((m) => m.id), [1, 2], `at ${fs} Hz`);
  }
});

test('never throws, whatever it is given', () => {
  const profile = { format: 'templates', version: 1, keys: [{ midi: 60, amp: [1] }, null], tuneHist: 'x' };
  const e = createEngine({ sampleRate: NaN, profile });
  const odd = [
    null, undefined, 5, 'a', [], {}, { id: 1 }, { id: 1, notes: 'x' }, { id: 1, notes: [NaN, 500, -3] },
    { id: 1, notes: [60], then: [null, 3, { id: 2, notes: [61] }], held: 'x', also: null },
  ];
  for (const t of odd) assert.doesNotThrow(() => e.setTarget(t));
  const bad = Float32Array.from({ length: 9000 }, (_, i) => [NaN, Infinity, -Infinity, 1e30, 0][i % 5]);
  const blocks = [new Float32Array(0), bad, null, undefined, [0.1, 'x', null], new Float32Array(1)];
  for (const x of blocks) assert.ok(Array.isArray(e.process(x)));
  assert.doesNotThrow(() => { e.setOptions(null); e.setOptions({ octaveTolerant: true }); e.reset(); e.getProfile(); });
  // and it still works afterwards
  const audio = render([{ midi: 60, time: 1 }], 2);
  assert.equal(run(audio, [plain(1, [60])], { engine: e }).matches.length, 1);
});

test('reset forgets the past', () => {
  const steps = [plain(1, [60]), plain(2, [64])];
  const audio = render([{ midi: 60, time: 1 }, { midi: 64, time: 1.6 }], 2.6);
  const first = run(audio, steps);
  first.engine.reset();
  const again = run(audio, steps, { engine: first.engine });
  assert.deepEqual(again.matches.map((m) => m.id), first.matches.map((m) => m.id));
});

test('finds the tuning of the piano and keeps it in the profile', () => {
  for (const cents of [-28, 0, 24]) {
    const keys = [57, 60, 64, 67, 69, 62, 65, 71];
    const audio = render(keys.map((midi, i) => ({ midi, time: 1 + 0.6 * i, hold: 0.5 })), 6.4, { cents });
    const { matches, engine } = run(audio, keys.map((midi, i) => plain(i, [midi])));
    assert.equal(matches.length, keys.length, `${matches.length} matches at ${cents} cents`);
    const profile = JSON.parse(JSON.stringify(engine.getProfile()));
    assert.ok(Math.abs(profile.tuningCents - cents) < 8, `${profile.tuningCents} for ${cents}`);
    assert.ok(JSON.stringify(profile).length < 100000);
    const again = createEngine({ sampleRate: FS, profile });
    const next = run(render([{ midi: 72, time: 1 }], 2, { cents }), [plain(1, [72])], { engine: again });
    assert.equal(next.matches.length, 1);
  }
});

test('takes a small part of a processor', () => {
  const keys = [48, 60, 64, 67, 72, 76, 55, 59];
  const strikes = [];
  for (let i = 0; i < 60; i++) strikes.push({ midi: keys[i % keys.length], time: 0.5 + 0.15 * i, hold: 0.4 });
  const audio = render(strikes, 10);
  const steps = strikes.map((s, i) => plain(i, [s.midi]));
  const from = process.cpuUsage();
  run(audio, steps);
  const used = process.cpuUsage(from);
  assert.ok((used.user + used.system) / 1e6 / 10 < 0.2, `${(used.user + used.system) / 1e7} of a core`);
});
