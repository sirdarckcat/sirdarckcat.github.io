// Tests for take.js with made-up sessions: what is written of them, what is read again, and what comes back when it was put away in
// parts. Run them with `node --test piano/tests/take.test.mjs`.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import v8 from 'node:v8';
import vm from 'node:vm';
import { PART_SECONDS, readTake, secondsOf, takeOf, takeWriter } from '../take.js';
import { createTapeWriter, soundOf } from '../tape.js';
import { createPlayer, said, untouched } from './fixtures/player.js';
import { AN_HOUR, createSession, line, listen, moveOn, SESSIONS, sessionAtRandom, struck } from './fixtures/take-sessions.js';

const near = (value, wanted, within = 1e-6, what = '') => {
  assert.ok(Math.abs(value - wanted) <= within, `${what} ${value} is not ${wanted} (within ${within})`);
};

// The way to the first place at which two values are not the same, and what is there.
function firstDifference(value, wanted) {
  if ([value, wanted].some((one) => typeof one !== 'object' || one === null)) return ` ${value} is not ${wanted}`;
  const other = [...new Set([...Object.keys(value), ...Object.keys(wanted)])].find((key) => !isDeepStrictEqual(value[key], wanted[key]));
  return other === undefined ? ' of another kind' : `.${other}${firstDifference(value[other], wanted[other])}`;
}

// That two values are the same. For whole takes: `deepEqual` prints both where they are not, which are thousands of lines.
function assertSame(value, wanted, what = '') {
  if (!isDeepStrictEqual(value, wanted)) assert.fail(`${what}: ${firstDifference(value, wanted)}`);
}

// A second of sound as the tape gives it, which takes as many bytes as is said.
const RATE = 48000;
const chunk = (seconds, bytes = 24750) => {
  return { frame: Math.round(seconds * RATE), step: 2, count: 24000, peak: 0.1, data: new Uint8Array(bytes) };
};

// That everything which is heard again of a take until a time has its sound, and at a cut a little more, where it would else have
// begun to fade.
function assertSound({ spans }, take, what, until = Infinity) {
  const taped = []; // the times of which there is sound, one after the other
  for (const { frame, step, count } of take.sound) {
    const [from, to] = [frame / RATE, (frame + step * count) / RATE];
    const last = taped[taped.length - 1];
    if (last && from < last.to + 2e-3) last.to = to;
    else taped.push({ from, to });
  }
  for (const stretch of take.stretches) {
    const span = spans.find(({ from, to }) => from <= stretch.from && stretch.to <= to);
    const [from, to] = [Math.max(span.from, stretch.from - 0.04), Math.min(span.to, stretch.to + 0.04, until)];
    const isTaped = from >= to || taped.some((one) => one.from < from + 1e-3 && to - 1e-3 < one.to);
    assert.ok(isTaped, `${what}: of ${from.toFixed(2)} to ${to.toFixed(2)} something is gone`);
  }
}

describe('the clock without the waits', () => {
  test('a take begins 0.8 s before the first thing struck and ends where play was paused', () => {
    const player = createPlayer().play().wait(5).strike().strike(1).strike(1).wait(1).pause();
    const take = player.read();
    near(take.seconds, 0.8 + 1 + 1 + 1);
    assert.deepEqual(take.stretches.map(({ at }) => at), [0]);
    near(take.stretches[0].from, 104.2);
    near(take.stretches[0].to, 108);
    assert.equal(take.opensAt, 0);
    // Struck sooner than that, it begins with play.
    near(createPlayer().play().strike(0.3).wait(1).pause().read().seconds, 1.3);
  });

  test('up to three seconds stay as they were; of a longer wait there stay 1.2 s and 0.8 s', () => {
    near(createPlayer().play().strike(1).strike(3).wait(1).pause().read().seconds, 0.8 + 3 + 1);
    const take = createPlayer().play().strike(1).strike(3.5).strike(60).wait(1).pause().read();
    near(take.seconds, 0.8 + 2 + 2 + 1);
    const cuts = take.stretches.map(({ from, to }) => [from, to]);
    assert.equal(cuts.length, 3);
    cuts.flat().forEach((time, i) => near(time, [100.2, 102.2, 103.7, 105.7, 163.7, 165.5][i]));
    take.stretches.forEach(({ at }, i) => near(at, [0, 2, 4][i]));
  });

  test('a wait at the end is a wait as well', () => {
    near(createPlayer().play().strike(1).wait(2.9).pause().read().seconds, 0.8 + 2.9);
    near(createPlayer().play().strike(1).wait(20).pause().read().seconds, 0.8 + 1.2 + 0.8);
  });

  test('pauses are left out, and a wait that a pause lies in is one wait', () => {
    const player = createPlayer().play().strike(1).wait(1).pause().wait(30).play().strike(1).wait(1).pause();
    near(player.read().seconds, 0.8 + 1 + 1 + 1);
    const long = createPlayer().play().strike(1).wait(2).pause().wait(30).play().strike(2).wait(1).pause().read();
    near(long.seconds, 0.8 + 2 + 1);
    // 1.2 s of it lie before the pause, 0.8 s after it
    [100.2, 102.2, 134.2, 136].forEach((time, i) => near(long.stretches.flatMap(({ from, to }) => [from, to])[i], time));
    // Cut in the pause itself: what stays of the wait may lie on both sides of it.
    const astride = createPlayer().play().strike(1).wait(5).pause().wait(9).play().strike(0.5).wait(1).pause().read();
    near(astride.seconds, 0.8 + 2 + 1);
    const cuts = astride.stretches.flatMap(({ from, to }) => [from, to]);
    [100.2, 102.2, 105.7, 106, 115, 116.5].forEach((time, i) => near(cuts[i], time));
  });

  test('what the person does without a sound is no wait: a step moved on, another place', () => {
    const player = createPlayer().play().strike(1);
    player.wait(2.5);
    player.judge(1, 'skipped');
    player.set({ step: 2 });
    player.render();
    player.strike(2.5).wait(2.5).seek(0).strike(2.5).wait(1).pause();
    near(player.read().seconds, 0.8 + 10 + 1);
    // A line of the sign that has passed is one.
    const read = createPlayer().play().strike(1);
    read.wait(2.5).set({ message: 'It has passed.' });
    read.render();
    near(read.strike(2.5).wait(1).pause().read().seconds, 0.8 + 2 + 1);
  });

  test('where nothing was heard at all it begins with the first step that was moved on', () => {
    const player = createPlayer().play().wait(10);
    player.judge(0, 'skipped');
    player.set({ step: 1 });
    player.render();
    near(player.wait(2).pause().read().seconds, 2.8);
  });

  test('in play-along the song waits for nobody: only pauses are left out', () => {
    const player = createPlayer({ mode: 'along' }).play().strike(3).strike(8).wait(9).pause().wait(5).play();
    near(player.wait(6).strike().wait(1).pause().read().seconds, 0.8 + 8 + 9 + 6 + 1);
  });

  test('a stretch that was over can be gone on with', () => {
    const player = createPlayer().play().strike(1);
    player.takes.ring(player.now);
    player.wait(5).pause().play().strike(1).wait(2).pause();
    assert.deepEqual(player.takes.best.spans.map(({ from, to }) => [from, to]), [[100, 104], [106, 109]]);
  });

  test('the end of a stretch belongs to it for three seconds more, unless something else begins', () => {
    const done = () => {
      const player = createPlayer({ count: 2 }).play().strike(1).strike(1);
      player.takes.ring(player.now);
      return player;
    };
    assert.equal(secondsOf(done().takes.best), 5, 'the length is known at once');
    near(done().wait(7).pause().read().seconds, 0.8 + 1 + 3);
    near(done().wait(0.5).pause().read().seconds, 0.8 + 1 + 0.5);
    const next = done().wait(1);
    const before = next.takes.best;
    next.about = { ...next.about, pass: {} };
    next.play();
    near(readTake(before, next.steps).seconds, 0.8 + 1 + 1);
  });

  test('seconds for the page are whole, and none where there is nothing to hear', () => {
    assert.equal(secondsOf(null), 0);
    assert.equal(createPlayer().play().wait(9).pause().takes.best, null);
    assert.equal(secondsOf(createPlayer().play().strike(0.1).wait(0.1).pause().takes.best), 1);
    assert.equal(secondsOf(createPlayer().play().strike(1).strike(1).strike(1).wait(0.6).pause().takes.best), 3);
  });
});

describe('the page as it was', () => {
  test('it turns when the step was struck, not when that was made out', () => {
    const player = createPlayer().play().strike(1).strike(0.5).strike(0.5).wait(1).pause();
    const take = player.read();
    for (const { step, time } of player.struck) {
      const at = time - take.stretches[0].from;
      assert.equal(take.page(at - 0.001).step, step);
      const after = take.page(at + 0.001);
      assert.deepEqual([after.step, after.lastAdvance, after.results[step].status], [step + 1, { step, status: 'hit' }, 'hit']);
    }
  });

  test('small changes that came in between give way to the strike; steps and strikes do not', () => {
    const player = createPlayer({ late: 0.3 }).play().strike(1).wait(1);
    const strike = player.now;
    player.takes.struck(strike);
    player.wait(0.1).set({ message: 'It has passed.' });
    player.render(); // written for 0.1 s after the strike that nobody has made out yet
    player.wait(0.2).judge(1, 'hit');
    player.set({ step: 2, message: null });
    player.render(strike);
    const take = player.wait(1).pause().read();
    const at = strike - take.stretches[0].from;
    assert.deepEqual([take.page(at - 0.001).step, take.page(at + 0.001).step, take.page(at + 0.15).message], [1, 2, null]);

    const quick = createPlayer().play().strike(1);
    quick.wait(0.5).judge(1, 'skipped');
    quick.set({ step: 2 });
    quick.render(); // the player has moved on, and only then the strike before that is made out
    quick.judge(2, 'hit');
    quick.set({ step: 3 });
    quick.takes.struck(quick.now - 0.1);
    quick.render(quick.now - 0.1);
    const again = quick.wait(1).pause().read();
    const moved = quick.now - 1 - again.stretches[0].from;
    assert.equal(again.page(moved - 0.001).step, 1);
    assert.equal(again.page(moved + 0.001).step, 3, 'never before what was written last');
  });

  test('everything of it comes back, and the same page until something changes', () => {
    const player = createPlayer().play().strike(1);
    const first = { ...player.page };
    player.wait(0.5).set({ verdict: said('wrong', { wrong: [61, 63], tries: 1 }), message: null });
    Object.assign(player.page.results[1], { wrong: 2, unclear: 1 });
    player.set({ revision: player.page.revision + 1 });
    player.takes.struck(player.now);
    player.render();
    const second = { ...player.page };
    player.wait(0.5).set({ range: { from: 0, to: 7 }, loop: true, tempo: 0.6, countIn: { beat: 1, of: 4, barBeat: 1 }, message: 'x' });
    player.render();
    const third = { ...player.page };
    const take = player.wait(1).pause().read();
    const fields = ({ step, range, section, countIn, verdict, lastAdvance, message, tempo, loop }) => {
      return { step, range, section, countIn, verdict, lastAdvance, message, tempo, loop };
    };
    const pages = [1, 1.5, 2].map((at) => ({ ...take.page(at), results: structuredClone(take.page(at).results) }));
    [first, second, third].forEach((page, i) => assert.deepEqual(fields(pages[i]), fields(page)));
    assert.deepEqual(pages[0].results[1], untouched());
    assert.deepEqual(pages[1].results[1], { status: 'pending', offset: null, wrong: 2, unclear: 1 });
    assert.ok(pages[0].revision < pages[1].revision && pages[1].revision < pages[2].revision);
    assert.equal(take.page(2.1), take.page(2.2), 'one object for as long as nothing changes');
  });

  test('results are one list, changed in place, and another one after every way back', () => {
    const player = createPlayer().play();
    for (let i = 0; i < 6; i++) player.strike(1);
    const take = player.wait(1).pause().read();
    const { results } = take.page(0.9);
    assert.equal(results[0].status, 'hit');
    assert.equal(take.page(3.9).results, results);
    assert.deepEqual(results.map(({ status }) => status).slice(0, 5), ['hit', 'hit', 'hit', 'hit', 'pending']);
    const back = take.page(1.9);
    assert.notEqual(back.results, results);
    assert.deepEqual(back.results.map(({ status }) => status).slice(0, 5), ['hit', 'hit', 'pending', 'pending', 'pending']);
    assert.notEqual(take.page(1.85).results, back.results, 'also where nothing on the page is another');
  });

  test('what was not known of the steps before is there from the start', () => {
    // The input was changed in the middle of a pass: the marks of before are on the page.
    const player = createPlayer();
    player.page.results[0].status = 'hit';
    player.page.results[1].status = 'unconfirmed';
    player.set({ step: 2 });
    const take = player.play().strike(1).wait(1).pause().read();
    assert.deepEqual(take.page(0).results.slice(0, 3).map(({ status }) => status), ['hit', 'unconfirmed', 'pending']);
  });

  test('nothing is written while nobody is followed', () => {
    const player = createPlayer().play().strike(1).wait(1).pause();
    const kept = structuredClone(player.takes.best);
    player.wait(1).set({ step: 9, message: 'Paused.' });
    player.render();
    player.takes.struck(player.now);
    player.takes.hear(player.now, { level: -20, notes: [{ midi: 60, strength: 1 }] });
    player.takes.key(player.now, 60, 0.5, true);
    player.takes.key(player.now, 60, 0, false);
    player.takes.pedal(player.now, true);
    player.takes.song(player.now, 3, 1);
    player.takes.end();
    player.takes.ring(player.now);
    player.takes.rest(player.now);
    assert.deepEqual(player.takes.best, kept);
    player.play().strike(1).pause();
    assert.equal(player.takes.best.ends.length, 0, 'nor is it remembered');
  });

  test('before anybody is followed, and once all is gone, there is nobody to tell it to', () => {
    const player = createPlayer();
    const { takes } = player;
    const tell = () => {
      const { now } = player;
      takes.show(now, player.page);
      takes.struck(now);
      takes.hear(now, { level: -20, notes: [] });
      takes.key(now, 60, 0.5, true);
      takes.pedal(now, true);
      takes.song(now, 3, 1);
      takes.sound(chunk(now));
      takes.end();
      takes.ring(now);
      takes.rest(now);
      return takes.best;
    };
    assert.equal(tell(), null);
    player.wait(1).play().strike(1).wait(1).pause();
    assert.deepEqual(takes.best.pedal[0], { at: 101, down: true }, 'but a pedal that is down is known to be');
    takes.clear();
    assert.equal(tell(), null);
  });

  test('what is told without a time is as if it had not been told', () => {
    const player = createPlayer().play().strike(1).wait(0.5);
    const kept = structuredClone(player.takes.best);
    for (const time of [undefined, NaN]) {
      player.takes.struck(time);
      player.takes.hear(time, { level: -20, notes: [{ midi: 60, strength: 1 }] });
    }
    assert.deepEqual(player.takes.best, kept);
  });
});

describe('what was heard', () => {
  const chord = (...keys) => keys.map((midi, i) => ({ midi, strength: 1 - i / 10 }));

  test('at every moment it is what was told last', () => {
    const player = createPlayer().play();
    const told = [];
    const tell = (seconds, level, notes) => {
      player.wait(seconds);
      player.takes.hear(player.now, { level, notes });
      told.push({ time: player.now, level, notes });
    };
    player.strike(0.1);
    // Ten a second for a minute, so that they fill more than one part; then after a rest longer than one can be written down.
    for (let i = 0; i < 600; i++) tell(0.1, -30 - (i % 60) / 2, chord(...[60, 64, 67, 72].slice(0, i % 5)));
    tell(140, -41, chord(40));
    tell(0.05, -120, []);
    const take = player.wait(0.5).pause().read();
    assert.ok(player.takes.best.heard.length > 2, 'more than one part');
    const last = told[told.length - 1];
    const check = ({ time, level, notes }, i) => {
      const [stretch] = take.stretches.filter(({ from, to }) => from <= time && time + 0.003 < to);
      if (!stretch) return; // it lies in a wait
      const heard = take.heard(stretch.at + time + 0.003 - stretch.from);
      const names = (list) => list.map(({ midi, strength }) => `${midi}:${strength.toFixed(2)}`).join();
      assert.deepEqual([heard.level, names(heard.notes)], [level, names(notes)], `no. ${i}`);
    };
    told.forEach(check);
    [...told].reverse().forEach(check); // out of order as well
    assert.equal(take.heard(take.seconds - 0.001).level, last.level);
    assert.equal(take.heard(take.seconds - 0.002), take.heard(take.seconds - 0.001), 'the same object until something is told');
    assert.ok(take.heard(1).level > -120);
    assert.deepEqual({ ...take.heard(0) }, { level: -120, notes: [] }, 'back where nothing had been told yet');
  });

  test('nothing sounds on over a pause', () => {
    const player = createPlayer().play().strike(1);
    player.takes.hear(player.now, { level: -20, notes: chord(60, 64) });
    player.wait(1).pause().wait(5).play().wait(1).strike().wait(1).pause();
    const take = player.read();
    assert.equal(take.heard(1).notes.length, 2);
    assert.equal(take.heard(1.9).notes.length, 0);
  });

  test("the song's clock is written only where it is not where it was going", () => {
    const player = createPlayer({ mode: 'along' }).play().strike(0.8);
    const frame = 1 / 60;
    let song = -2;
    for (let i = 0; i < 300; i++) {
      player.wait(frame).takes.song(player.now, (song += frame * 0.8) + (i % 3) * 0.001, 0.8); // a clock is never read exactly
    }
    assert.equal(player.takes.best.song.length, 1);
    song = 0; // brought round
    for (let i = 0; i < 60; i++) player.wait(frame).takes.song(player.now, (song += frame * 0.8), 0.8);
    for (let i = 0; i < 60; i++) player.wait(frame).takes.song(player.now, (song += frame * 0.5), 0.5); // slower
    assert.equal(player.takes.best.song.length, 3);
    player.pause().wait(10).play().wait(0.5);
    const take = player.strike().wait(1).pause().read();
    near(take.songTime(0.8 + frame), -2 + frame * 0.8, 1e-9);
    near(take.songTime(0.8 + 5), -2 + 5 * 0.8, 0.004);
    near(take.songTime(0.8 + 5.5), 0.5 * 0.8, 0.02);
    near(take.songTime(0.8 + 6.5), 0.8 + 0.5 * 0.5, 0.02);
    near(take.songTime(0.8 + 7.4), 0.8 + 0.5, 0.02, 'it stands from the pause until it is told of again:');
    const slow = createPlayer().play().strike(1).wait(1).pause().play().strike(1).pause().read();
    assert.deepEqual([slow.songTime(0.5), slow.songTime(slow.seconds)], [null, null], 'where the song waits it has no clock');
  });

  test('at the end of its stretch the song stands, though the last chord is still heard', () => {
    // It ends with a strike, and what is told of the clock before that is made out is told for later.
    for (const [toldLater, end] of [[0, 5], [0.2, 5.3]]) {
      const player = createPlayer({ count: 2, mode: 'along' }).play();
      player.takes.song(player.now, 4, 0.5);
      player.strike(1).strike(1);
      if (toldLater) player.takes.song(player.now + toldLater, end, 0.8);
      player.takes.ring(player.now);
      const take = player.wait(7).pause().read();
      near(take.seconds, 0.8 + 1 + 3);
      near(take.songTime(0.8), 4.5);
      for (const at of [2.1, 3, 4.8]) near(take.songTime(at), end);
    }
  });
});

describe('places to go to', () => {
  test('a step: the last time it was struck, or else the first time from there on', () => {
    const player = createPlayer().play();
    for (let i = 0; i < 6; i++) player.strike(1);
    player.wait(1).seek(2);
    for (let i = 0; i < 4; i++) player.strike(1);
    const take = player.wait(1).pause().read();
    const first = (step) => 0.8 + step;
    const second = (step) => 0.8 + 5 + 1 + (step - 1);
    near(take.toStep(3, 0), first(3) - 0.3, 1e-6, 'none before: the first after');
    near(take.toStep(3, 4), first(3) - 0.3);
    near(take.toStep(3, take.seconds), second(3) - 0.3);
    near(take.toStep(1, take.seconds), first(1) - 0.3);
    near(take.toStep(15, 0), first(5) - 0.3, 1e-6, 'never struck: the nearest one');
    near(take.toStep(15, take.seconds), second(5) - 0.3);
    const page = take.page(take.toStep(3, 0));
    assert.equal(page.step, 3, 'which is then waited for');
  });

  test('steps that follow closely are taken up between the one before and themselves', () => {
    const take = createPlayer({ late: 0.05 }).play().strike(1).strike(0.2).strike(0.1).wait(1).pause().read();
    near(take.toStep(1, 0), 0.8 + 0.1);
    near(take.toStep(2, 0), 0.8 + 0.2 + 0.05);
    assert.equal(take.page(take.toStep(2, 0)).step, 2);
  });

  test('a bar back and on', () => {
    const player = createPlayer().play();
    for (let i = 0; i < 12; i++) player.strike(1); // three bars, a step a second
    const take = player.wait(1).pause().read();
    const begins = [0, 4, 8].map((step) => 0.8 + step - 0.3);
    near(take.toBar(1, 0), begins[0]);
    near(take.toBar(1, begins[0]), begins[1]);
    near(take.toBar(1, 6), begins[2]);
    assert.equal(take.toBar(1, begins[2]), begins[2], 'none after it: where it is');
    assert.equal(take.toBar(1, 9), 9);
    near(take.toBar(-1, begins[2] + 2), begins[2], 1e-6, 'well into a bar: to its beginning');
    near(take.toBar(-1, begins[2] + 0.9), begins[1], 1e-6, 'it has only just begun: the one before');
    near(take.toBar(-1, begins[2]), begins[1]);
    near(take.toBar(-1, begins[0] + 0.5), 0, 1e-6, 'before the first: the beginning');
    assert.equal(take.toBar(-1, 0), 0);
  });

  test('where no step was ever finished there is no other place', () => {
    const player = createPlayer().play().wait(1);
    for (let i = 0; i < 3; i++) player.wait(1).takes.struck(player.now); // wrong keys, all of them
    const take = player.wait(1).pause().read();
    near(take.seconds, 3.8);
    assert.deepEqual([take.toStep(0, 2), take.toStep(5, 2), take.toBar(1, 2), take.toBar(-1, 2)], [2, 2, 2, 0]);
  });

  test('a loop of ten rounds is opened at the last one that was finished; the others lie before it', () => {
    const player = createPlayer({ from: 4, to: 7 });
    player.set({ loop: true });
    player.play();
    for (let i = 0; i < 10 * 4 + 2; i++) player.strike(1);
    const take = player.wait(1).pause().read();
    near(take.seconds, 0.8 + 41 + 1);
    near(take.opensAt, 0.8 + 9 * 4 - 0.3);
    const page = take.page(take.opensAt);
    assert.deepEqual([page.step, page.results.every(({ status }) => status === 'pending')], [4, true]);
    // Every round is a bar, though it is the same one.
    let at = take.seconds;
    const back = [];
    while (at > 0) back.push((at = take.toBar(-1, at)));
    assert.equal(back.length, 11 + 1, 'the beginnings of eleven rounds, and that of the take');
    near(back[1], take.opensAt);
    near(take.toStep(6, take.opensAt), 0.8 + 8 * 4 + 2 - 0.3, 1e-6, 'the round before');

    const opens = (strikes) => {
      const some = createPlayer({ from: 4, to: 7 });
      some.set({ loop: true });
      some.play();
      for (let i = 0; i < strikes; i++) some.strike(1);
      return some.wait(1).pause().read().opensAt;
    };
    assert.equal(opens(3), 0, 'none finished: the present one');
    assert.equal(opens(4), 0, 'the first');
    assert.equal(opens(7), 0);
    near(opens(8), 0.8 + 4 - 0.3);
  });

  test('a loop of a single step goes round with every strike', () => {
    const player = createPlayer({ from: 2, to: 2 });
    player.set({ loop: true });
    player.play();
    for (let i = 0; i < 5; i++) player.strike(1);
    const take = player.wait(1).pause().read();
    near(take.opensAt, 0.8 + 4 - 0.3);
    near(take.toBar(-1, take.opensAt), 0.8 + 3 - 0.3);
  });
});

describe('keys and pedal', () => {
  const given = (events) => events.map(({ at, type, midi, velocity, down }) => {
    return `${at.toFixed(2)} ${type}${midi === undefined ? ` ${down}` : ` ${midi}`}${velocity ? ` ${velocity}` : ''}`;
  });

  test('they come back in order, on the clock without the waits', () => {
    const player = createPlayer().play().wait(1);
    const { takes } = player;
    takes.key(player.now, 60, 0.5, true);
    takes.pedal(player.wait(0.5).now, true);
    takes.key(player.wait(0.5).now, 60, 0, false);
    takes.pedal(player.wait(5).now, false); // in the middle of a wait
    takes.key(player.wait(5).now, 62, 0.9, true);
    takes.key(player.wait(0.5).now, 62, 0, false);
    takes.key(player.now, 65, 0, false); // was never down
    player.wait(3).pause();
    const take = player.read();
    assert.deepEqual(given(take.between(0, Infinity)), [
      '0.80 on 60 0.5', '1.30 pedal true', '1.80 off 60', '2.00 pedal false', '2.80 on 62 0.9', '3.30 off 62',
    ]);
    assert.deepEqual(given(take.between(1.25, 1.95)), ['1.30 pedal true', '1.80 off 60']);
    const [first] = take.between(0, Infinity);
    assert.deepEqual([take.between(0, first.at).length, take.between(first.at, 1).length], [0, 1], 'from a moment to just before another');
    assert.deepEqual([1.2, 1.4, 1.9, 2.1].map(take.pedalAt), [false, true, true, false]);
  });

  test('a pause lets go of everything; the pedal that is still down is down again afterwards', () => {
    const player = createPlayer().play().wait(1);
    const { takes } = player;
    takes.pedal(player.now, true);
    takes.key(player.now, 60, 0.5, true);
    takes.key(player.now, 64, 0.6, true);
    player.wait(1).pause();
    takes.key(player.wait(3).now, 60, 0, false); // comes up in the pause
    player.wait(1).play().wait(1);
    takes.key(player.now, 64, 0, false); // and this one after it: it was silent already
    takes.key(player.now, 67, 0.7, true);
    player.wait(1).pause();
    assert.deepEqual(given(player.read().between(0, Infinity)), [
      '0.80 on 60 0.5', '0.80 on 64 0.6', '0.80 pedal true', '1.80 off 60', '1.80 off 64', '1.80 pedal false', '1.80 pedal true',
      '2.80 on 67 0.7', '3.80 off 67', '3.80 pedal false',
    ]);
  });

  test('a key that goes down is a strike', () => {
    const player = createPlayer().play().wait(1);
    player.takes.key(player.now, 60, 0.5, true);
    near(player.wait(2.5).pause().takes.best.strikes[0], 101);
  });
});

describe('two takes at most', () => {
  const another = (player, change = {}) => {
    player.about = { ...player.about, pass: {}, ...change };
    return player;
  };

  test('the one before goes as soon as there is something to hear in the new one', () => {
    const player = createPlayer().play().strike(1).strike(1).wait(1).pause();
    const first = player.takes.best;
    another(player).play().wait(20);
    player.render();
    assert.equal(player.takes.best, first, 'nothing has been heard');
    player.strike();
    assert.notEqual(player.takes.best, first, 'a step is finished');
    // Three seconds with something heard, but no step
    const second = player.takes.best;
    another(player).play().wait(1);
    player.takes.struck(player.now);
    player.wait(1.9).render();
    assert.equal(player.takes.best, second);
    player.wait(0.2).render();
    assert.notEqual(player.takes.best, second);
    player.pause();
    assert.equal(secondsOf(player.takes.best), 3);
  });

  test('and nothing holds on to it any more', async () => {
    v8.setFlagsFromString('--expose-gc');
    const collect = vm.runInNewContext('gc');
    const player = createPlayer().play().strike(1).wait(1).pause();
    const first = new WeakRef(player.takes.best);
    const isThere = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      collect();
      return first.deref() !== undefined;
    };
    another(player).play().wait(1);
    assert.equal(await isThere(), true);
    player.strike().wait(1).render();
    assert.equal(await isThere(), false);
  });

  test('of two short ones that follow neither takes its place', () => {
    const player = createPlayer().play().strike(1).wait(1).pause();
    const first = player.takes.best;
    for (let i = 0; i < 3; i++) another(player).play().wait(1).pause();
    assert.equal(player.takes.best, first);
  });

  test('another input and another way of playing begin a new one, and going on does not', () => {
    const player = createPlayer().play().strike(1).wait(1).pause();
    const { takes, about } = player;
    assert.equal(takes.follow(about, player.now), false);
    takes.rest(player.now);
    assert.equal(takes.follow({ ...about, input: 'mic' }, player.now), true);
    assert.equal(takes.follow({ ...about, input: 'mic' }, player.now), false);
    assert.equal(takes.follow({ ...about, mode: 'along' }, player.now), true);
    assert.equal(takes.follow({ ...about, mode: 'along', pass: {} }, player.now), true);
  });

  test('all go when they are to go', () => {
    const player = createPlayer().play().strike(1).wait(1).pause();
    another(player).play().wait(1);
    player.takes.clear();
    assert.equal(player.takes.best, null);
    player.wait(1).render();
    const { now } = player;
    player.strike(1);
    const take = player.read();
    assert.deepEqual([take.page(0).step, take.page(0).results[0].status], [1, 'hit'], 'the next begins with the page as it is');
    assert.equal(player.takes.best.spans[0].from, now, 'and not before that');
  });
});

describe('sound', () => {
  test('a take of the microphone is worth hearing only with its sound', () => {
    const player = createPlayer({ input: 'mic' }).play().strike(1).wait(1);
    assert.equal(player.takes.best, null);
    player.takes.sound(chunk(100));
    player.pause();
    assert.deepEqual(player.read().sound.map(({ frame }) => frame), [4800000]);
  });

  test('what is still on its way when another take begins is of the one before', () => {
    const player = createPlayer({ input: 'mic' }).play().strike(1);
    player.takes.sound(chunk(100));
    player.wait(0.8).about = { ...player.about, pass: {} };
    player.play(); // at 101.8
    player.takes.sound({ ...chunk(101), count: 19000 }); // up to 101.79
    player.takes.sound(chunk(101.79)); // a block of sound is never that exact
    player.strike(0.5).wait(3).pause();
    assert.deepEqual(player.takes.best.sound.map(({ frame }) => frame), [Math.round(101.79 * RATE)]);
  });

  test('of more than 30 MB the oldest goes, and the take begins later', () => {
    const player = createPlayer({ input: 'mic', count: 4000 }).play();
    const seconds = 1500;
    player.wait(0.5);
    for (let i = 0; i < seconds; i++) {
      player.takes.sound(chunk(player.now - 0.5));
      player.strike(1);
    }
    player.wait(1).pause();
    const { best } = player.takes;
    const bytes = best.sound.reduce((sum, { data }) => sum + data.length, 0);
    assert.ok(bytes <= 30e6 && bytes > 30e6 - 24750, `${bytes}`);
    const take = player.read();
    const kept = Math.floor(30e6 / 24750);
    near(take.stretches[0].from, 100 + seconds - kept, 1e-6, 'the first strike that is left comes 0.5 s later:');
    assert.equal(take.page(0).step, seconds - kept - 1, 'with the page as it was then');
    assert.equal(take.page(0).results[0].status, 'hit');
    assert.equal(take.toStep(3, 100), take.toStep(seconds - kept - 1, 100), 'what lies before is not there to go to');
  });

  test('with the oldest sound goes what was played to it, pauses and all, and in the end there is nothing to hear', () => {
    const player = createPlayer({ input: 'mic', count: 40 });
    for (let i = 0; i < 5; i++) {
      player.play();
      const from = player.now;
      player.strike(0.5).wait(0.5).pause().takes.sound(chunk(from, 8e6));
      player.wait(10);
    }
    const { best } = player.takes;
    assert.deepEqual([best.sound.length, best.begins], [3, 122]);
    const take = player.read();
    assert.deepEqual(take.stretches.map(({ from, to }) => [from, to]), [[122, 123], [133, 134], [144, 145]]);
    assert.equal(take.seconds, 3);
  });

  // Lets seconds go by while the microphone hears: whenever one is over its sound is there.
  function listen(player, seconds, bytes) {
    for (let i = 0; i < seconds; i++) {
      player.wait(1);
      if (player.follows) player.takes.follow(player.about, player.now);
      player.takes.sound(chunk(player.now - 1, bytes));
    }
    return player;
  }

  test('a song that goes on by itself is kept to its end, though the last strike goes for it', () => {
    const player = createPlayer({ input: 'mic', mode: 'along' }).play().strike();
    const { best } = listen(player, 7, 8e6).pause().takes;
    assert.deepEqual([best.sound.length, best.begins], [3, 104]);
    assert.equal(secondsOf(best), 0);
    assert.deepEqual([player.read().seconds, player.read().stretches], [0, []]);
  });

  test('while nobody plays nothing that was played goes for it, and what is said in the room is not kept', () => {
    const player = createPlayer({ input: 'mic' }).play();
    for (let i = 0; i < 10; i++) listen(player.strike(), 1, 1e6);
    const [{ frame }] = player.takes.best.sound;
    listen(player, 600, 1e6); // since the strike at 109
    const { sound, begins } = player.takes.best;
    assert.deepEqual([begins, sound[0].frame, sound.length], [0, frame, 11], 'of ten minutes there is the end of the last chord');
    // Its sound was there before it was told of.
    listen(player.strike(-0.1).wait(0.1), 4, 1e6).pause();
    assert.deepEqual(sound.slice(11).map((one) => one.frame / RATE), [709, 710, 711, 713]);
    const take = player.read();
    near(take.seconds, 9 + 1.2 + 0.8 + 1.2 + 0.8);
    assertSound(player.takes.best, take, 'the wait and what was played on both sides of it');
  });

  test('what is no long wait has all its sound: wrong keys, steps moved on by hand, and a last chord that rings out', () => {
    const player = createPlayer({ input: 'mic' }).play().strike();
    for (let step = 1; step < 4; step++) {
      listen(player, 3).takes.struck(player.now);
      listen(player, 3).judge(step, 'skipped');
      player.set({ step: step + 1 });
      player.render();
    }
    player.takes.end();
    player.takes.ring(player.now);
    player.follows = false;
    const over = player.now;
    listen(player, 6); // a page that is held up is late to say that the last chord has rung out
    player.pause();
    const take = player.read();
    near(take.seconds, over + 3 - 100);
    assertSound(player.takes.best, take, 'eighteen seconds, and three more');
  });

  test('a soft strike that the detector believed in only with the next one, seconds later, has its sound', () => {
    const player = createPlayer({ input: 'mic' }).play().strike();
    listen(player, 9);
    for (const time of [102.5, 109]) {
      player.now = time;
      player.strike();
    }
    listen(player, 1).pause();
    const take = player.read();
    assert.deepEqual(take.stretches.map(({ from, to }) => [from, to]), [[100, 103.7], [108.2, 110]]);
    assertSound(player.takes.best, take, 'the soft one, and the next');
  });

  test('it stays in order, also where a step turns out to have been finished before the key that was told last', () => {
    const player = createPlayer({ input: 'mic' }).play().strike();
    listen(player, 6).takes.struck(105.9);
    player.set({ verdict: said('building') });
    player.render(105.9);
    listen(player, 2).judge(1, 'hit');
    player.set({ step: 2 });
    player.render(103);
    listen(player, 1).pause();
    assert.deepEqual(player.takes.best.sound.map(({ frame }) => frame / RATE), [100, 101, 102, 103, 104, 105, 106, 107, 108]);
    assertSound(player.takes.best, player.read(), 'three seconds, and three more');
  });

  test('that before the first strike is not kept, and how long the take is can be said before this is certain', () => {
    const player = createPlayer({ input: 'mic' }).play();
    listen(listen(player, 4).strike(), 1);
    assert.equal(secondsOf(player.takes.best), 2);
    player.pause();
    const kept = ({ takes }) => takes.best.sound.map(({ frame }) => frame / RATE);
    assert.deepEqual(kept(player), [103, 104]);
    // A pause before it, and the first strike soon after that: what leads in to it lies on both sides.
    const other = createPlayer({ input: 'mic' }).play();
    listen(other, 4).pause().wait(5).play().strike(0.3).now = 109;
    listen(other, 1).pause();
    assert.deepEqual(kept(other), [103, 109]);
    assert.deepEqual(other.read().stretches.map(({ from, to }) => [from, to]), [[103.5, 104], [109, 110]]);
  });

  test('both takes together are held to that', () => {
    const player = createPlayer({ input: 'mic' }).play();
    player.takes.sound(chunk(100, 20e6));
    player.strike(1).takes.sound(chunk(101, 8e6));
    player.wait(1).about = { ...player.about, pass: {} };
    player.play();
    const first = player.takes.best;
    player.takes.struck(102);
    player.wait(1).takes.follow(player.about, player.now);
    player.takes.sound(chunk(102, 6e6));
    assert.deepEqual(first.sound.map(({ data }) => data.length), [8e6]);
    assert.equal(first.begins, 101);
  });
});

describe('a take is plain data', () => {
  test('it can be written down and read again elsewhere', () => {
    const player = createPlayer().play().strike(1).strike(5).wait(0.5).pause().wait(3).play().strike(1);
    player.takes.hear(player.now, { level: -20, notes: [{ midi: 60, strength: 0.5 }] });
    player.takes.key(player.now, 60, 0.5, true);
    player.wait(1).pause();
    const { best } = player.takes;
    assert.equal(best.version, 1);
    const copy = structuredClone(best);
    assert.deepEqual(copy, best);
    const plain = (value, where) => {
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value) || value instanceof Uint8Array) return;
      const { constructor } = value;
      assert.ok(constructor === Object || constructor === Array, `${where} is no plain data`);
      for (const [key, one] of Object.entries(value)) plain(one, `${where}.${key}`);
    };
    plain(best, 'take');
    const [a, b] = [readTake(best, player.steps), readTake(copy, player.steps)];
    assert.equal(a.seconds, b.seconds);
    for (let at = 0; at < a.seconds; at += 0.1) {
      assert.deepEqual([a.page(at), a.heard(at)], [b.page(at), b.heard(at)]);
    }
  });

  test('nothing in it is an object of the page', () => {
    const player = createPlayer().play();
    player.set({ verdict: said('wrong', { wrong: [61], have: [60] }), countIn: { beat: 1, of: 4, barBeat: 1 } });
    player.render();
    player.strike(1);
    const { best } = player.takes;
    const before = structuredClone(best);
    // The page goes on with what is its own.
    const { verdict, countIn, range, lastAdvance, results } = player.page;
    verdict.wrong.push(62);
    countIn.beat = 2;
    range.to = 3;
    lastAdvance.status = 'miss';
    results[0].status = 'miss';
    assert.deepEqual(best, before);
  });

  test('while it is written it grows at its end', () => {
    for (const input of ['keys', 'mic']) {
      const player = createPlayer({ input, count: 60 }).play();
      const lists = ['spans', 'strikes', 'ends', 'pages', 'heard', 'song', 'keys', 'pedal', 'sound'];
      let earlier = null;
      let take = null;
      for (let i = 0; i < 200; i++) {
        player.wait(0.15).takes.hear(player.now, { level: -30, notes: [{ midi: 60, strength: 0.5 }] });
        player.takes.key(player.now, 60, i % 2 ? 0 : 0.5, i % 2 === 0);
        if (input === 'mic' && i % 7 === 0) player.takes.sound(chunk(player.now - 1, 100));
        if (i % 5 === 0) {
          player.set({ message: `line ${i}` });
          player.render();
        }
        if (i % 6 === 0) player.strike();
        if (i % 50 === 49) player.pause().wait(1).play();
        take = player.takes.best;
        if (!take) continue;
        // Where everything is told at once, what is a second old does not change any more, but for the end of a span and the last
        // part of what was heard. (What may change later than that: see `a take in parts`.)
        for (const list of earlier ? lists : []) {
          const settled = earlier[list].filter((one) => (one.to ?? one.at ?? one.frame / 48000 ?? one) < player.now - 1);
          const last = settled.length - (list === 'spans' || list === 'heard' ? 1 : 0);
          assert.deepEqual(take[list].slice(0, Math.max(0, last)), settled.slice(0, Math.max(0, last)), `${input}: ${list}`);
        }
        earlier = structuredClone(take);
      }
      assert.ok(take.pages.length > 60 && take.heard.length > 1 && take.spans.length > 3);
    }
  });

  // An hour of slow practice, as heavy as it gets: 2,000 chords of three keys, a wrong strike at every fourth, half built at every
  // second, the lamps twelve times a second as by microphone, and the keys as well, as from a keyboard.
  function anHour() {
    const player = createPlayer({ count: 2000 }).play();
    const tell = (seconds) => {
      for (const end = player.now + seconds; player.now < end; player.now += 1 / 12) {
        const notes = [60, 64, 67].slice(0, Math.floor(player.now * 7) % 4).map((midi) => ({ midi, strength: 0.5 }));
        player.takes.hear(player.now, { level: -40, notes });
      }
    };
    for (let step = 0; step < 2000; step++) {
      tell(0.6);
      if (step % 4 === 0) {
        player.takes.struck(player.now);
        player.page.results[step].wrong += 1;
        player.set({ revision: player.page.revision + 1, verdict: said('wrong', { wrong: [61], have: [60], missing: [64] }) });
        player.render();
      } else if (step % 2) {
        player.set({ verdict: said('building', { have: [60], missing: [64, 67] }) });
        player.render();
      }
      for (const midi of [60, 64, 67]) player.takes.key(player.now, midi, 0.3 + (step % 50) / 100, true);
      tell(0.3);
      for (const midi of [60, 64, 67]) player.takes.key(player.now, midi, 0, false);
      tell(0.3);
      player.set({ verdict: said('waiting') });
      player.render();
      tell(0.6);
      player.strike();
    }
    return player.pause();
  }

  test('an hour of slow practice takes less than 3 MB', async () => {
    v8.setFlagsFromString('--expose-gc');
    const collect = vm.runInNewContext('gc');
    // The memory in use, once what is not used any more has gone: buffers do so a moment later.
    const used = async () => {
      let least = Infinity;
      for (let steady = 0; steady < 3; ) {
        collect();
        await new Promise((resolve) => setTimeout(resolve, 5));
        const { heapUsed, arrayBuffers } = process.memoryUsage();
        steady = heapUsed + arrayBuffers < least - 1e4 ? 0 : steady + 1;
        least = Math.min(least, heapUsed + arrayBuffers);
      }
      return least;
    };
    // Fetched and let go of in functions of their own, for this one may hold on to whatever has passed through it.
    const held = {};
    const fetch = () => {
      held.take = anHour().takes.best;
      return held.take.pages.length;
    };
    const changes = fetch();
    const withIt = await used();
    held.take = null;
    const bytes = withIt - (await used());
    assert.ok(changes > 5000);
    console.log(`    an hour of practice: ${(bytes / 1e6).toFixed(2)} MB, ${changes} changes of the page`);
    assert.ok(bytes < 3e6, `${bytes} bytes`);
  });

  test('any moment of it is found in under a millisecond', () => {
    const player = anHour();
    const take = player.read();
    assert.ok(take.seconds > 3000);
    let state = 7;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const moments = Array.from({ length: 150 }, () => random() * take.seconds);
    const ask = (at) => [take.page(at), take.heard(at), take.songTime(at), take.toStep(1000, at), take.toBar(-1, at), take.pedalAt(at)];
    const least = moments.map(() => Infinity); // for each by itself: the machine may be doing something else at any time
    for (let round = 0; round < 8; round++) {
      moments.forEach((at, i) => {
        const from = performance.now();
        ask(at);
        least[i] = Math.min(least[i], performance.now() - from);
      });
    }
    const usual = least.reduce((sum, one) => sum + one, 0) / least.length;
    console.log(`    any moment of an hour: ${usual.toFixed(3)} ms, ${Math.max(...least).toFixed(3)} ms at most`);
    assert.ok(usual < 1, `${usual} ms`);
  });
});

// The rules once more, slowly and word by word, over sessions that nobody would think of.
describe('sessions at random', () => {
  function randomPlayer(seed) {
    let state = seed;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const player = createPlayer({ count: 12, late: 0, input: 'mic' });
    player.set({ loop: random() < 0.5 });
    // Its sound is there a second at a time, and what is left of one when play has paused.
    let taped = player.now;
    const tape = (seconds) => {
      player.takes.sound({ ...chunk(taped), count: Math.round((seconds * RATE) / 2) });
      taped += seconds;
    };
    const listen = (seconds) => {
      const until = player.now + seconds;
      while (taped + 1 <= until) {
        player.now = taped + 1;
        tape(1);
      }
      player.now = until;
    };
    const pause = () => {
      player.pause();
      tape(player.now - taped);
    };
    const shown = []; // every page with its time, as it should come back
    const statuses = (results) => results.map(({ status }) => status).join();
    const note = () => shown.push({ time: player.now, step: player.page.step, results: statuses(player.page.results) });
    player.play();
    note();
    for (let i = 0; i < 60; i++) {
      listen([0.1, 0.5, 2, 2.99, 3.2, 7][Math.floor(random() * 6)] + random() / 100);
      const what = random();
      if (what < 0.65) {
        if (player.page.step === 12) player.seek(0);
        else player.strike();
      } else if (what < 0.8) {
        player.seek(Math.floor(random() * 12));
      } else {
        pause();
        taped = player.wait(random() * 8).play().now;
      }
      note();
    }
    listen(random() * 5);
    pause();
    return { player, shown, statuses, random };
  }

  test('every page, wait and pause is as the rules have it', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const { player, shown, statuses, random } = randomPlayer(seed * 7919);
      const { best } = player.takes;
      const take = player.read();
      const where = `seed ${seed}`;
      // In small steps along the clock: is this moment heard again?
      const signs = [...best.strikes, ...best.pages.slice(1).map(({ at }) => at)].sort((a, b) => a - b);
      const inPlay = (time) => best.spans.some(({ from, to }) => from <= time && time < to);
      const played = (since, until) => {
        return best.spans.reduce((sum, { from, to }) => sum + Math.max(0, Math.min(until, to) - Math.max(since, from)), 0);
      };
      const kept = (time) => {
        if (!inPlay(time) || played(time, best.strikes[0]) > 0.8) return false;
        const last = signs.filter((sign) => sign <= time).at(-1);
        const next = signs.find((sign) => sign > time) ?? Infinity;
        if (last === undefined || played(last, next) <= 3) return true;
        return played(last, time) < 1.2 || played(time, next) <= 0.8;
      };
      let heard = 0;
      const grain = 0.01;
      for (let time = 100; time < player.now; time += grain) {
        const is = take.stretches.some(({ from, to }) => from <= time && time < to);
        const edge = [time - grain, time + grain].some((other) => kept(other) !== kept(time));
        if (!edge) assert.equal(is, kept(time), `${where}: ${time.toFixed(2)}`);
        if (is) heard += grain;
      }
      near(take.seconds, heard, 0.02 * take.stretches.length + 0.02, where);
      // And the page at any moment, in order or not.
      for (let i = 0; i < 50; i++) {
        const at = random() * take.seconds;
        const stretch = take.stretches.filter((one) => one.at <= at).at(-1);
        const time = stretch.from + at - stretch.at;
        const page = take.page(at);
        const then = shown.filter((one) => one.time <= time).at(-1);
        assert.deepEqual([page.step, statuses(page.results)], [then.step, then.results], `${where}: at ${at}`);
      }
    }
  });

  test('whatever is heard again has its sound', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const { player } = randomPlayer(seed * 7919);
      assertSound(player.takes.best, player.read(), `seed ${seed}`);
    }
  });
});

// ---------------------------------------------------------------- put away in parts

const EVERY_KIND = [...SESSIONS, ...Array.from({ length: 12 }, (_, i) => sessionAtRandom((i + 1) * 7919))];
const inputsOf = ({ inputs = ['mic', 'midi', 'keys'] }) => inputs;
const everyFive = (after) => after + PART_SECONDS;

// Plays a session on an input to a page that asks for parts as it is said, and gives the takes there were, and their parts.
function put(session, input, page) {
  const player = createSession({ ...session.about, input }, page);
  session.play(player);
  return { player, recordings: player.close() };
}

// A session of its own: what is played is given.
const playing = (about, play) => ({ name: 'a session', about, play });

describe('a take in parts', () => {
  // When the page asks for the next part.
  const CUTS = {
    'every five seconds': { asks: everyFive },
    'after everything that is told': { always: true },
    'now and then': { asks: (after) => after + 0.05 + ((after * 7.3) % 9) },
    'when nobody plays any more': {},
    'once, at the end': { atRest: false },
  };

  for (const [when, page] of Object.entries(CUTS)) {
    test(`all of them make the take in memory, to the last value: cut ${when}`, () => {
      for (const session of EVERY_KIND) {
        for (const input of inputsOf(session)) {
          const what = `${session.name}, ${input}`;
          const { player, recordings } = put(session, input, page);
          for (const { take, parts, kept } of recordings) {
            assertSame(kept, parts, `${what}: nobody changes a part that has been handed out`);
            parts.forEach(({ part }, i) => assert.equal(part, i));
            if (parts.length) assertSame(takeOf(kept, player.steps), take, what);
            else assert.equal(secondsOf(take), 0, `${what}: of what can be heard there is a part`);
          }
        }
      }
    });
  }

  test('they hold no more than the take does, and only what has come to it since', () => {
    const session = SESSIONS.find(({ name }) => name === 'somebody plays on and on');
    for (const input of inputsOf(session)) {
      const { recordings: [{ take, parts }] } = put(session, input, { asks: everyFive });
      assert.ok(parts.length > 5, `${parts.length}`);
      for (const list of ['strikes', 'ends', 'pages', 'song', 'keys', 'pedal', 'sound']) {
        assert.equal(parts.reduce((sum, part) => sum + part[list].length, 0), take[list].length, `${input}: ${list}`);
      }
      const [first, ...others] = parts;
      assert.deepEqual([first.version, first.input, first.mode, first.rate], [1, input, 'follow', RATE]);
      assert.equal(first.ticks.length, session.about.count);
      others.forEach((part) => assert.ok(!('version' in part) && !('ticks' in part)));
    }
  });

  test('a part is plain data, and its bytes are its own', () => {
    const plain = (value, where) => {
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return;
      if (value instanceof Uint8Array) {
        assert.equal(value.buffer.byteLength, value.length, `${where}: the whole buffer is written, whatever is shown of it`);
        return;
      }
      assert.ok([Object, Array].includes(value.constructor), `${where} is no plain data`);
      for (const [key, one] of Object.entries(value)) plain(one, `${where}.${key}`);
    };
    for (const session of SESSIONS) {
      for (const input of inputsOf(session)) {
        for (const { parts } of put(session, input, { asks: everyFive }).recordings) plain(parts, session.name);
      }
    }
  });

  test('there is none before something was played, and none while nothing is', () => {
    const onceStruck = playing({}, (player) => {
      struck(listen(player.play(), 60));
      listen(player, 60).pause();
    });
    const nobody = playing({}, (player) => {
      listen(player.play(), 30).pause();
      listen(listen(player, 5).play(), 30).pause();
    });
    for (const input of ['mic', 'keys']) {
      const times = [];
      const onAsked = ({ parts }, now) => {
        if (parts.length > times.length) times.push(now);
      };
      put(onceStruck, input, { asks: everyFive, onAsked });
      assert.equal(times.length, 2, `${input}: ${times}`);
      const [strike, end] = times; // that with all that is heard around it, and how it ended
      assert.ok(strike > 160 && strike <= 175 && end > 219, `${input}: ${times}`);
      assert.equal(put(nobody, input, { asks: everyFive }).recordings[0].parts.length, 0);
    }
  });

  test('what comes after a pause goes on in the parts of before it, and sound that is late is in the next one', () => {
    const session = playing({}, (player) => {
      for (let i = 0; i < 3; i++) {
        struck(listen(player.play(), 1));
        listen(listen(player, 1.3).pause(), 100);
      }
    });
    const { player, recordings } = put(session, 'mic', {});
    assert.equal(recordings.length, 1);
    const [{ take, kept }] = recordings;
    const news = kept.map(({ part, spans, sound }) => [part, spans.length, sound.length]);
    assert.deepEqual(news, [[0, 1, 2], [1, 1, 3], [2, 1, 3], [3, 0, 1]]);
    assertSame(takeOf(kept, player.steps), take);
  });

  test('another writer, begun in the middle, begins with all there is by then', () => {
    let second = null; // as when the first recording could not go on
    const player = createSession({ count: 30, input: 'mic' }, {
      asks: everyFive,
      onAsked({ take, parts }, now) {
        if (parts.length === 3 && !second) second = { writer: takeWriter(take, player.steps), parts: [] };
        const part = second && second.writer.next(now);
        if (part) second.parts.push(part);
      },
    }).play();
    for (let i = 0; i < 25; i++) struck(listen(player, 1.2));
    const [{ take, parts }] = listen(player, 1).pause().close();
    assert.ok(second.parts.length > 2 && second.parts.length < parts.length);
    assertSame(takeOf(second.parts, player.steps), take);
  });

  test('one that is not written any more can be put away as well, and made again as often as anybody likes', () => {
    const { player, recordings: [{ take }] } = put(EVERY_KIND[0], 'mic', {});
    const writer = takeWriter(structuredClone(take), player.steps);
    const parts = [writer.next(0)];
    assert.equal(writer.next(1e9), null, 'one part has all');
    const before = structuredClone(parts);
    const made = takeOf(parts, player.steps);
    assertSame(made, take);
    made.strikes.push(1);
    made.heard[0].data.fill(9);
    assertSame([parts, takeOf(parts, player.steps)], [before, take]);
  });

  test('the sound comes back sample by sample', () => {
    // A tone that is struck with every step, quiet as by a microphone, written down by the tape itself.
    const player = createPlayer({ input: 'mic', count: 40 }).play();
    const writer = takeWriter(player.takes.current, player.steps);
    const parts = [];
    const tape = createTapeWriter({ sampleRate: RATE, post: (chunk) => player.takes.sound(chunk) });
    const block = new Float32Array(480);
    const from = player.now * RATE;
    let last = 0;
    for (let frame = 0; frame < 24 * RATE; frame += block.length) {
      const waits = frame > 12 * RATE && frame < 18 * RATE;
      if (frame % (0.75 * RATE) === 0 && !waits) player.strike((last = frame) / RATE + 100 - player.now);
      for (let i = 0; i < block.length; i++) {
        const time = (frame + i - last) / RATE;
        block[i] = 0.02 * Math.exp(-3 * time) * Math.sin(2 * Math.PI * 220 * time);
      }
      tape.block(from + frame, block);
      player.now = 100 + (frame + block.length) / RATE;
      if (frame % (5 * RATE) === 0) parts.push(writer.next(player.now));
    }
    player.pause();
    tape.end();
    parts.push(writer.next(player.now));
    const { current: take } = player.takes;
    const made = takeOf(structuredClone(parts.filter(Boolean)), player.steps);
    let samples = 0;
    for (const { from: begin, to: end } of player.read().stretches) {
      const [first, behind] = [begin, end].map((time) => Math.round(time * RATE));
      const sound = soundOf(take.sound, first, behind);
      assertSame(soundOf(made.sound, first, behind), sound);
      assert.ok(sound.some((sample) => Math.abs(sample) > 0.015), 'and it is that of the strikes');
      samples += sound.length;
    }
    assert.ok(parts.filter(Boolean).length > 3 && samples > 15 * RATE, `${samples}`);
  });
});

// The page may be closed, crash or lose its power at any time. Then there is what had been handed out by then.
describe('a take that was cut off', () => {
  // Plays the sessions and looks at every moment at which the page has asked: at what there is of a take then, `made` of its parts so
  // far, and at the take in memory.
  function atEveryMoment(sessions, look, page = {}) {
    let moments = 0;
    for (const session of sessions) {
      for (const input of inputsOf(session).filter((one) => one !== 'keys')) {
        for (const shift of [0, 0.7, 1.9, 3.3]) {
          let player = null;
          const onAsked = ({ take, writer, kept }, now) => {
            moments += 1;
            const isFollowed = take === player.written;
            const made = kept.length ? takeOf(kept, player.steps) : null;
            look({ what: `${session.name}, ${input}, at ${now.toFixed(2)}`, player, now, take, record: writer.record, made, isFollowed });
          };
          const asks = (after) => (after === 100 ? after + shift + 0.01 : after + PART_SECONDS);
          player = createSession({ ...session.about, input }, { asks, onAsked, ...page });
          session.play(player);
          player.close();
        }
      }
    }
    return moments;
  }

  const endOf = ({ spans }) => spans[spans.length - 1].to;

  test('what there is of it at any moment is the head of the take in memory, with nothing missing before its end', () => {
    const ends = new Map(); // of every take, when what there was of it ended
    const moments = atEveryMoment(EVERY_KIND, ({ what, take, made }) => {
      if (!made) return;
      const end = endOf(made);
      assert.ok(end >= (ends.get(take) ?? 0), `${what}: it never gets shorter`);
      ends.set(take, end);
      for (const list of ['strikes', 'ends', 'pages', 'song']) {
        const count = made[list].length;
        assertSame(made[list], take[list].slice(0, count), `${what}: ${list}`);
        const next = take[list][count];
        assert.ok(next === undefined || (next.at ?? next) > end, `${what}: ${list}`);
      }
      made.spans.forEach(({ from, to }, i) => {
        assert.equal(from, take.spans[i].from, what);
        if (i < made.spans.length - 1) assert.equal(to, take.spans[i].to, what);
        else assert.ok(to <= take.spans[i].to, what);
      });
      assertSame(made.sound, take.sound, `${what}: all the sound that is in the take has been handed out`);
      assert.equal(made.begins, take.begins);
    });
    assert.ok(moments > 3000, `${moments}`);
  });

  test('it can be heard again, and has the sound of all that is heard of it', () => {
    atEveryMoment(EVERY_KIND, ({ what, player, made, record, isFollowed }) => {
      if (!made) return;
      const read = readTake(made, player.steps);
      assert.equal(record.seconds, secondsOf(made), what);
      // Of the last second the sound may be on its way when play has just been paused.
      if (made.input === 'mic') assertSound(made, read, what, isFollowed ? Infinity : endOf(made) - 1);
      for (let at = 0; at < read.seconds; at += 1.7) {
        const page = read.page(at);
        assert.ok(page.verdict && page.range && page.step >= 0, what);
        read.heard(at);
        read.songTime(at);
      }
      assert.ok(read.opensAt >= 0 && read.opensAt < read.seconds, what);
    });
  });

  // How long ago the first strike was that is lost, where the page dies just before the next part would have come.
  function mostThatIsLost(sessions, input) {
    let most = 0;
    atEveryMoment(sessions, ({ now, take, made, isFollowed }) => {
      if (!isFollowed || take.input !== input) return;
      const lost = take.strikes.find((time) => !made || time > endOf(made));
      if (lost !== undefined) most = Math.max(most, now + PART_SECONDS - lost);
    });
    return most;
  }

  test('it lacks twelve seconds of playing at most, or fifteen of what was struck after a long wait by microphone', () => {
    const steady = SESSIONS.filter(({ name }) => ['somebody plays on and on', 'a loop of ten rounds'].includes(name));
    const [keys, playing, waiting] = [[SESSIONS, 'midi'], [steady, 'mic'], [SESSIONS, 'mic']].map((all) => mostThatIsLost(...all));
    console.log(`    lost where the page dies: ${keys.toFixed(1)} s at most by keys, ${playing.toFixed(1)} s by microphone, `
      + `${waiting.toFixed(1)} s after a long wait`);
    near(keys, 12, 0.3);
    near(playing, 12, 0.3);
    near(waiting, 15, 0.3);
  });

  test('once play has paused it lacks nothing, but the last bit of sound that is on its way', () => {
    let moments = 0;
    atEveryMoment(SESSIONS, ({ what, take, made, isFollowed }) => {
      if (isFollowed || !made) return;
      moments += 1;
      assertSame(made, take, what);
    });
    assert.ok(moments > 100, `${moments}`);
  });

  test('keys and a pedal that were down are let go of at its end', () => {
    const player = createSession({ input: 'midi' }).play();
    const { takes } = player;
    takes.key(player.now, 60, 0.5, true);
    takes.key(player.wait(0.25).now, 64, 0.5, true);
    takes.pedal(player.now, true);
    takes.key(player.wait(0.25).now, 60, 0, false);
    takes.key(player.wait(0.25).now, 72, 0.5, true);
    struck(listen(player, 0.5));
    const { writer } = player.recordings[0];
    const made = takeOf([writer.next(player.wait(20).now)], player.steps);
    const at = endOf(made);
    assert.deepEqual(made.keys.slice(-2), [{ at, midi: 64, velocity: 0 }, { at, midi: 72, velocity: 0 }]);
    assert.deepEqual(made.pedal, [{ at: 100.25, down: true }, { at, down: false }]);
    const down = new Set();
    for (const { type, midi = 'pedal', down: isDown = type === 'on' } of readTake(made, player.steps).between(0, Infinity)) {
      if (isDown) down.add(midi);
      else down.delete(midi);
    }
    assert.equal(down.size, 0, 'nothing sounds on when all of it has been heard');
  });
});

describe('a take on the chart of a later version', () => {
  // A step at every 240th tick is what the made-up songs have. A later version may make these of the same song.
  const split = (tick, i) => (i % 3 ? [tick] : [tick, tick + 20]);
  const CHARTS = {
    'every step where it was, and every third in two': (ticks) => ticks.flatMap(split),
    'every two steps joined to one': (ticks) => ticks.filter((_, i) => i % 2 === 0),
    'every step a little later': (ticks) => ticks.map((tick) => tick + 10),
    'every step a little sooner': (ticks) => ticks.map((tick) => tick - 10),
    'without its beginning': (ticks) => ticks.slice(5),
    'without its end': (ticks) => ticks.slice(0, 6),
    'with more before and after it': (ticks) => [-480, -240, ...ticks, ticks.length * 240, ticks.length * 240 + 120],
    'a single step': (ticks) => [ticks[4] + 1],
    'split, joined and moved': (ticks) => {
      return ticks.filter((_, i) => i % 5 !== 3).flatMap(split).map((tick, i) => tick + (i % 4 === 2 ? 15 : 0));
    },
  };
  const barAndSection = (tick) => ({ bar: 1 + Math.floor(tick / 960), section: Math.max(0, Math.floor(tick / 1440)) });
  const chartOf = (ticks) => ticks.map((tick, index) => ({ index, tick, ...barAndSection(tick) }));

  // What the page showed at a moment, as it has to be on other steps: by the rule, word by word.
  function assertPage(is, was, then, today, what) {
    const placeOf = (step) => today.filter(({ tick }) => tick <= then[step].tick).length - 1;
    const onPage = (step) => (step === then.length ? today.length : Math.max(0, placeOf(step)));
    assert.equal(is.step, onPage(was.step), `${what}: the step`);
    assert.deepEqual(is.range, { from: onPage(was.range.from), to: onPage(was.range.to) }, `${what}: the stretch`);
    assert.equal(is.section, today[is.step === today.length ? is.range.to : is.step].section, `${what}: the section`);
    const { lastAdvance } = was;
    const finished = lastAdvance && placeOf(lastAdvance.step) >= 0 ? { ...lastAdvance, step: placeOf(lastAdvance.step) } : null;
    assert.deepEqual(is.lastAdvance, finished, `${what}: the step finished last`);
    assert.equal(is.results.length, today.length);
    is.results.forEach((result, step) => {
      const from = was.results.filter((_, before) => placeOf(before) === step);
      if (!from.length) assert.deepEqual(result, untouched(), `${what}: step ${step} was none then`);
      else assert.ok(from.some((one) => isDeepStrictEqual(one, result)), `${what}: step ${step}`);
    });
    for (const same of ['countIn', 'verdict', 'message', 'tempo', 'loop']) assert.deepEqual(is[same], was[same], `${what}: ${same}`);
  }

  for (const [name, made] of Object.entries(CHARTS)) {
    test(`${name}: every step is the one at its tick or the last before it; what has no place is left out`, () => {
      for (const session of SESSIONS.filter(({ about }) => about.count <= 30)) {
        const [input] = inputsOf(session);
        const { player, recordings: [{ take, kept }] } = put(session, input, { asks: everyFive });
        if (!kept.length) continue;
        const then = player.steps;
        const today = chartOf(made(then.map(({ tick }) => tick)));
        const [was, is] = [readTake(take, then), readTake(takeOf(kept, today), today)];
        // The clock, the sound and what was heard and struck are as they were.
        for (const same of ['seconds', 'stretches', 'sound', 'strikes', 'input', 'mode', 'rate']) {
          assertSame(is[same], was[same], `${session.name}: ${same}`);
        }
        assertSame(is.between(0, Infinity), was.between(0, Infinity), session.name);
        for (let at = 0; at < was.seconds; at += 0.31) {
          const what = `${session.name}, at ${at.toFixed(2)}`;
          assertPage(is.page(at), was.page(at), then, today, what);
          assert.deepEqual([is.heard(at), is.songTime(at)], [was.heard(at), was.songTime(at)], what);
        }
        // And there is nowhere to go that is not in it.
        const places = [...today.map(({ index }) => is.toStep(index, 3)), is.toBar(1, 3), is.toBar(-1, 3), is.opensAt];
        for (const place of places) assert.ok(place >= 0 && place <= is.seconds, `${session.name}: ${place}`);
      }
    });
  }

  test('of two steps that are one today, how the second went is what counts once that is known', () => {
    const player = createSession({}).play();
    for (const status of ['hit', 'skipped', 'hit', 'hit']) {
      listen(player, 1).strike(0, status);
    }
    const { recordings: [{ kept }] } = Object.assign(listen(player, 1).pause(), { all: player.close() });
    const today = chartOf([0, 480, 960]);
    const read = readTake(takeOf(kept, today), today);
    const shown = [0.9, 1.9, 2.9, 3.9].map((at) => [read.page(at).step, ...read.page(at).results.slice(0, 2).map(({ status }) => status)]);
    assert.deepEqual(shown, [[0, 'hit', 'pending'], [1, 'skipped', 'pending'], [1, 'skipped', 'hit'], [2, 'skipped', 'hit']]);
  });

  test('where only the sections are others, the section is that of today', () => {
    const { player, recordings: [{ take, kept }] } = put(SESSIONS[0], 'keys', {});
    const today = player.steps.map((step) => ({ ...step, section: Math.floor(step.index / 5) }));
    const [was, is] = [readTake(take, player.steps), readTake(takeOf(kept, today), today)];
    for (let at = 0; at < was.seconds; at += 0.5) {
      const [{ section: then, ...page }, { section: now, ...same }] = [was.page(at), is.page(at)];
      assert.deepEqual([then, now], [Math.floor(page.step / 2), Math.floor(page.step / 5)]);
      assertSame(same, page);
    }
  });
});

// What kind of an answer takeOf gives: 'newer', 'broken' or 'a take' (which nobody wants to see printed).
function answerTo(parts, steps) {
  const made = takeOf(parts, steps);
  return typeof made === 'object' && made !== null && made.version === 1 ? 'a take' : made;
}

describe('what cannot be read', () => {
  const { player, recordings: [{ take, kept: parts }] } = put(SESSIONS[0], 'mic', { asks: everyFive });
  const { steps } = player;

  test('parts of a later version say so, and nothing is asked of them but that', () => {
    const [first, ...others] = parts;
    assert.equal(answerTo([{ ...first, version: 2 }, ...others], steps), 'newer');
    assert.equal(answerTo([{ version: 7, whatever: ['it', 'is'] }, null], steps), 'newer');
    for (const version of [undefined, null, 0, -1, 1.5, '1', '2', NaN, {}]) {
      assert.equal(answerTo([{ ...first, version }, ...others], steps), 'broken', `${version}`);
    }
  });

  test('nor can a take of another version be opened, and there is nothing to hear in it', () => {
    for (const version of [0, 2, undefined]) {
      assert.equal(readTake({ ...take, version }, steps), null);
      assert.equal(secondsOf({ ...take, version }), 0);
    }
  });

  test('one that is missing, comes twice or not in its turn is found out', () => {
    assert.ok(parts.length > 5);
    parts.forEach((part, i) => {
      const what = `part ${i} of ${parts.length}`;
      const [before, after] = [parts.slice(0, i), parts.slice(i + 1)];
      // That the last one is missing nobody can tell: that is a take short of its last seconds.
      assert.equal(answerTo([...before, ...after], steps), after.length ? 'broken' : 'a take', `${what} is missing`);
      assert.equal(answerTo([...before, part, part, ...after], steps), 'broken', `${what} is there twice`);
      if (after.length) assert.equal(answerTo([...before, after[0], part, ...after.slice(1)], steps), 'broken', `${what} is late`);
    });
    assert.equal(answerTo([...parts].reverse(), steps), 'broken');
  });

  test('whatever else is handed over, it never throws', () => {
    for (const no of [undefined, null, [], {}, 5, 'parts', [null], [undefined], [{}], [[]], ['part'], new Uint8Array(4)]) {
      assert.equal(answerTo(no, steps), 'broken');
    }
    for (const no of [undefined, null, [], 5]) assert.equal(answerTo(parts, no), 'broken');
    const junk = [undefined, null, -1, 1e9, NaN, 'text', {}, [null], [{}], true];
    for (const at of [0, 1, 3]) {
      for (const field of Object.keys(parts[at])) {
        for (const value of junk) {
          const answer = answerTo(parts.map((part, i) => (i === at ? { ...part, [field]: value } : part)), steps);
          assert.ok(['a take', 'broken'].includes(answer) || field === 'version', `${field} of part ${at}: ${answer}`);
        }
      }
    }
  });
});

describe('what is said of a take with every part', () => {
  // What is said at the end of a session, all of it handed out.
  const saidOf = (about, play, input = 'keys') => put(playing(about, play), input, { asks: everyFive }).recordings[0].writer.record;
  const strikes = (player, count, every) => {
    for (let i = 0; i < count; i++) struck(listen(player, every - (player.about.input === 'mic' ? 0 : 0.05)));
    return player;
  };

  test('before the first one there is nothing to say', () => {
    const player = createPlayer().play();
    const { record } = takeWriter(player.takes.current, []);
    assert.deepEqual(record, { seconds: 0, steps: 0, confirmed: 0, wrong: 0, rounds: 0, worth: false });
  });

  test('how long it is to hear, how many steps the stretch has, and how many of them were confirmed', () => {
    const about = { count: 20, from: 4, to: 11 };
    assert.deepEqual(saidOf(about, (player) => {
      strikes(player.play(), 5, 2);
      listen(player, 1).judge(9, 'skipped');
      player.set({ step: 10 });
      player.render();
      player.strike(1, 'early').strike(1, 'miss');
      listen(player, 1).pause();
    }), { seconds: 13, steps: 8, confirmed: 6, wrong: 0, rounds: 0, worth: true });
    // Going back takes away what had been said of the steps from there on.
    assert.equal(saidOf(about, (player) => listen(strikes(player.play(), 5, 2).seek(6), 1).pause()).confirmed, 2);
  });

  test('how many wrong keys there were on the way: of a stretch that goes round those of its last whole round', () => {
    const slips = (player, step, wrong) => {
      player.page.results[step].wrong = wrong;
      player.set({ revision: player.page.revision + 1 });
      player.render();
    };
    assert.equal(saidOf({ count: 20, from: 4, to: 11 }, (player) => {
      slips(strikes(player.play(), 2, 2), 6, 2);
      slips(strikes(player, 3, 2), 9, 1);
      listen(player, 1).pause();
    }).wrong, 3);
    const rounds = (...counts) => saidOf({ from: 4, to: 7 }, (player) => {
      player.set({ loop: true });
      player.play();
      for (const wrong of counts) {
        listen(player, 1);
        slips(player, 4, wrong);
        strikes(player, 4, 1);
      }
      listen(player, 1).pause();
    }).wrong;
    assert.deepEqual([rounds(2), rounds(2, 0), rounds(0, 3), rounds(1, 2, 1)], [2, 0, 3, 1]);
  });

  test('of a stretch that goes round: as the summary counted the last round that was finished', () => {
    const round = (player, statuses) => {
      for (const status of statuses) {
        listen(player, 1);
        line(player, `at ${player.now}`); // something else on the page at the very moment at which it goes round, before it does
        player.strike(0, status);
      }
      line(player, `after ${player.now}`); // and after it
    };
    const about = { from: 4, to: 7 };
    const looped = (rounds) => saidOf(about, (player) => {
      player.set({ loop: true });
      player.play();
      for (const statuses of rounds) round(player, statuses);
      listen(player, 1).pause();
    });
    const [good, bad] = [['hit', 'late', 'early', 'hit'], ['hit', 'hit', 'hit', 'skipped']];
    const [worse, begun] = [['miss', 'miss', 'unconfirmed', 'hit'], ['hit']];
    const facts = (rounds) => {
      const { steps, confirmed, rounds: count } = looped(rounds);
      return [steps, confirmed, count];
    };
    assert.deepEqual(facts([begun]), [4, 1, 0], 'as far as it has got');
    assert.deepEqual(facts([good]), [4, 4, 1]);
    assert.deepEqual(facts([good, begun]), [4, 4, 1], 'and not what has been begun since');
    assert.deepEqual(facts([good, bad]), [4, 3, 2]);
    assert.deepEqual(facts([good, bad, worse]), [4, 1, 3]);
    assert.deepEqual(facts([worse, bad, good, begun]), [4, 4, 3]);
    // The stretch is made shorter in the middle of a round: the last whole one was of four steps, whatever comes after it.
    const { steps, confirmed, rounds } = saidOf(about, (player) => {
      player.set({ loop: true });
      round(player.play(), good);
      player.set({ range: { from: 4, to: 5 } });
      listen(player, 1).pause();
    });
    assert.deepEqual([steps, confirmed, rounds], [4, 4, 1]);
  });

  test('worth keeping are four steps in ten seconds, or two whole rounds; and something was struck', () => {
    const worth = (play, { input = 'keys', ...about } = {}) => saidOf(about, play, input).worth;
    const some = (count, every, rest) => (player) => listen(strikes(player.play(), count, every), rest).pause();
    for (const input of ['mic', 'keys']) {
      assert.equal(worth(some(4, 2.5, 1.7), { input }), true, 'just over ten seconds');
      assert.equal(worth(some(4, 2.5, 1.5), { input }), false, 'just under');
      assert.equal(worth(some(3, 5, 5), { input, mode: 'along' }), false, 'three steps, in fifteen seconds');
      assert.equal(worth(some(4, 5, 5), { input, mode: 'along' }), true);
      assert.equal(worth(some(4, 9, 60), { input }), false, 'a minute and a half, but waits: eight seconds');
    }
    const round = (player) => {
      player.set({ loop: true });
      return player.play();
    };
    const stretch = { from: 4, to: 5 };
    assert.equal(worth((player) => listen(strikes(round(player), 4, 0.5), 0.2).pause(), stretch), true, 'a short stretch, twice');
    assert.equal(worth((player) => listen(strikes(round(player), 3, 0.5), 0.2).pause(), stretch), false, 'once and a half');
    // A song that goes on by itself with nobody there gets through its steps, and round.
    const goesRound = (struckAt) => (player) => {
      round(player);
      for (let i = 0; i < 12; i++) {
        if (i === struckAt) player.takes.struck(player.now);
        moveOn(listen(player, 2), 'miss');
        if (player.page.step > stretch.to) player.comeRound();
        player.render();
      }
      listen(player, 1).pause();
    };
    assert.equal(worth(goesRound(null), { ...stretch, mode: 'along' }), false, 'nobody played');
    assert.equal(worth(goesRound(3), { ...stretch, mode: 'along' }), true);
    // What a microphone has heard of which there is no sound.
    const player = createPlayer({ input: 'mic' }).play();
    const writer = takeWriter(player.takes.current, []);
    for (let i = 0; i < 12; i++) player.strike(1);
    writer.next(player.wait(1).pause().now);
    assert.deepEqual([writer.record.seconds, writer.record.worth], [13, false]);
  });
});

describe('how late the detector may tell of a strike', () => {
  // It has what was struck on record for so long, and longer than that ago it cannot find anything (engine.js).
  const engine = readFileSync(new URL('../engine.js', import.meta.url), 'utf8');
  const inEngine = (name) => {
    const [, seconds] = engine.match(new RegExp(`^const ${name} = ([\\d.]+);`, 'm')) || [];
    assert.ok(seconds, `there is no ${name} in engine.js: how late does it tell of a strike now?`);
    return Number(seconds);
  };

  test('a part never holds what a strike may still take back, and has the sound of whatever it does hold', () => {
    const ON_ITS_WAY = 0.25; // s from the detector to the page, which may be busy
    const late = inEngine('REMEMBERED') + inEngine('NEIGHBOURS') + ON_ITS_WAY;
    const OFTEN = 0.05; // s: so often the page changes, and asks for a part
    for (const mode of ['follow', 'along']) {
      let count = 0; // of the parts, and of the changes of the page that are in them
      let pages = 0;
      const onAsked = ({ parts }) => {
        if (!player.written || parts.length === count) return;
        const { stay, pages: more } = parts[count];
        assert.equal(stay.pages, pages, `${mode}: what has been handed out is taken back by a strike that is told of ${late} s late`);
        count += 1;
        pages += more.length;
        const made = takeOf(parts, player.steps);
        assertSound(made, readTake(made, player.steps), `${mode}, at ${player.now}`);
      };
      const player = createSession({ mode, input: 'mic', count: 30 }, { asks: (after) => after + OFTEN, atRest: false, onAsked });
      player.play();
      // One strike is told of at once. Another one comes so long after that, and is told of as late as can be. Meanwhile the page goes
      // on, and what it shows since that other strike has to give way to it.
      for (const gap of [0.3, 0.9, 2.95, 4, 9]) {
        const told = struck(listen(player, 1)).now + gap + late;
        for (let i = 0; player.now + OFTEN < told; i++) line(listen(player, OFTEN), `line ${i}`);
        struck(listen(player, told - player.now), late);
      }
      assert.ok(count > 30, `${count}`);
      listen(player, 1).pause();
    }
  });
});

describe('a take in parts, of which the oldest sound has gone', () => {
  test('the parts that come later say so, and what they make is what can still be heard', () => {
    // So heavy a sound that of a minute there stay thirty seconds, or seven: then nothing of what is certain is ever there.
    for (const [mode, bytes, room] of [['follow', 1e6, 30], ['along', 1e6, 30], ['follow', 4e6, 7], ['along', 4e6, 7]]) {
      const data = new Uint8Array(bytes);
      const player = createPlayer({ input: 'mic', count: 80, late: 0, mode }).play();
      const steps = player.steps.map((step, index) => ({ ...step, tick: 240 * index }));
      const { current: take } = player.takes;
      const writer = takeWriter(take, steps);
      const parts = [];
      const ask = () => {
        const part = writer.next(player.now);
        if (part) parts.push(part);
      };
      for (let second = 1; second <= 60; second++) {
        player.strike(1).takes.sound({ ...chunk(player.now - 1), data });
        if (second % PART_SECONDS) continue;
        ask();
        const what = `${mode}, ${room} s, after ${second} s`;
        assert.equal(answerTo(parts, steps), second === PART_SECONDS ? 'broken' : 'a take', `${what}: before that there is no part`);
        const made = takeOf(parts, steps);
        if (parts.length) assertSame([made.begins, made.sound], [take.begins, take.sound], what);
        if (second < 40) continue;
        // Seven seconds back everything is certain.
        const read = readTake(made, steps);
        near(read.seconds, room - 7, 1e-6, what);
        assert.ok(read.stretches.every(({ from }) => from >= 100 + second - room), what);
        assert.deepEqual([writer.record.seconds, writer.record.worth], [secondsOf(made), read.seconds > 10], what);
      }
      player.pause();
      ask();
      assert.equal(parts.reduce((sum, { sound, gone }) => sum + sound.length - gone, 0), room, 'as many are left as have room');
      assertSame(takeOf(parts, steps), take);
      near(secondsOf(take), room, 1e-6);
    }
  });

  // A song of two steps goes round by itself, and every second something happens: the step is struck ('s'), missed as nobody plays
  // ('m'), or another key is struck ('w'). There is room for so many seconds of its sound.
  function goesOn(played, room) {
    const player = createPlayer({ input: 'mic', count: 2, late: 0, mode: 'along' });
    player.steps.forEach((step, index) => Object.assign(step, { tick: 240 * index }));
    player.set({ loop: true });
    player.play();
    const writer = takeWriter(player.takes.current, player.steps);
    const data = new Uint8Array(30e6 / room);
    for (const what of played) {
      if (what === 's') player.strike(1);
      else if (what === 'w') player.wait(1).takes.struck(player.now);
      else moveOn(player.wait(1), 'miss');
      if (player.page.step === 2) player.comeRound();
      player.render();
      player.takes.sound({ ...chunk(player.now - 1), data });
    }
    return { player: player.pause(), writer };
  }

  test('what is said of it is said of what can still be heard', () => {
    const said = (...how) => {
      const { player, writer } = goesOn(...how);
      writer.next(player.now);
      const { seconds, rounds, worth } = writer.record;
      return [seconds, rounds, worth];
    };
    const [struck, missed, wrong] = ['s', 'm', 'w'].map((what) => (count) => what.repeat(count));
    assert.deepEqual(said(struck(4), 7), [4, 2, true], 'two rounds');
    assert.deepEqual(said(struck(40), 7), [7, 4, true], 'of twenty');
    assert.deepEqual(said(struck(40) + missed(5), 7), [7, 4, true]);
    assert.deepEqual(said(struck(40) + missed(8), 7), [7, 4, false], 'the last strike has gone');
    assert.deepEqual(said(struck(40) + wrong(11), 14), [14, 2, true], 'two rounds and four steps are left');
    assert.deepEqual(said(struck(40) + wrong(13), 14), [14, 1, false], 'one and two');
  });

  test('a take that loses its sound to the one that comes after it says so as well', () => {
    const { player, writer } = goesOn('sssssss', 7);
    const { current: take } = player.takes;
    const parts = [writer.next(player.now)];
    assert.equal(writer.next(player.now), null);
    const from = player.now;
    player.about = { ...player.about, pass: {} };
    player.play().wait(0.5).takes.struck(player.now);
    player.wait(1.5).render(); // too short to be heard instead of the one before
    for (const time of [from, from + 1]) player.takes.sound(chunk(time, 4e6));
    assert.ok(player.takes.best === take);
    assert.equal(take.sound.length, 5);
    parts.push(writer.next(player.now));
    assertSame(takeOf(parts, player.steps), take);
  });
});

describe('an hour in parts', () => {
  test('they make the hour again; each is light, and written in much less than a frame', () => {
    const least = (list) => Math.min(...list); // the machine may be doing something else at any time
    const PER_MINUTE = 60 / PART_SECONDS;
    for (const [input, most] of [['mic', 130e3], ['midi', 4e3]]) {
      const { player, recordings } = put(AN_HOUR, input, { asks: everyFive, bytes: 24750 }); // (a noisy room)
      const [{ take, kept, took }] = recordings;
      assert.ok(kept.length > 3500 / PART_SECONDS, `${kept.length}`);
      assertSame(takeOf(kept, player.steps), take, `an hour by ${input}`);
      const weights = kept.filter((_, i) => i % 20 === 10).map((part) => v8.serialize(part).length).sort((a, b) => a - b);
      const [first, last] = [took.slice(1, 1 + PER_MINUTE), took.slice(-1 - PER_MINUTE, -1)].map(least);
      const makes = Array.from({ length: 5 }, () => {
        const from = performance.now();
        assert.equal(takeOf(kept, player.steps).input, input);
        return performance.now() - from;
      });
      const usual = weights[weights.length >> 1];
      console.log(`    a part by ${input}: ${(usual / 1e3).toFixed(1)} kB, ${first.toFixed(2)} ms in the first minute, `
        + `${last.toFixed(2)} ms after an hour; the take is made of them in ${least(makes).toFixed(1)} ms`);
      assert.ok(usual < most, `${usual} bytes`);
      assert.ok(first < 4 && last < 8, `${first} ms, ${last} ms`);
    }
  });
});
