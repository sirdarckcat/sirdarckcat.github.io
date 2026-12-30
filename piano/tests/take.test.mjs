// Tests for take.js with made-up sessions: what is written of them, and what is read again. Run them with
// `node --test piano/tests/take.test.mjs`.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';
import { readTake, secondsOf } from '../take.js';
import { createPlayer, said, untouched } from './fixtures/player.js';

const near = (value, wanted, within = 1e-6, what = '') => {
  assert.ok(Math.abs(value - wanted) <= within, `${what} ${value} is not ${wanted} (within ${within})`);
};

// A second of sound as the tape gives it, which takes as many bytes as is said.
const RATE = 48000;
const chunk = (seconds, bytes = 24750) => {
  return { frame: Math.round(seconds * RATE), step: 2, count: 24000, peak: 0.1, data: new Uint8Array(bytes) };
};

// That everything which is heard again of a take has its sound, and at a cut a little more, where it would else have begun to fade.
function assertSound({ spans }, take, what) {
  const isTaped = (time) => take.sound.some(({ frame, step, count }) => {
    return frame / RATE < time + 1e-3 && time - 1e-3 < (frame + step * count) / RATE;
  });
  const isPlayed = (time) => spans.some(({ from, to }) => from <= time && time < to);
  for (const { from, to } of take.stretches) {
    for (let time = from - 0.04; time < to + 0.04; time += 0.02) {
      assert.ok(isTaped(time) || !isPlayed(time), `${what}: ${time.toFixed(2)} of ${from.toFixed(2)} to ${to.toFixed(2)} is gone`);
    }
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

  test('while it is written it grows at its end: put away in parts, it is the same', () => {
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
        // What is a second old does not change any more, but for the end of a span and the last part of what was heard.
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
