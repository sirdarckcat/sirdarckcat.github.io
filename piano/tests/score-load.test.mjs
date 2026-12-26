// Sheet music fetched when the page already stands (score-load.js), without a browser: what is said of it before, while and
// after it comes, one attempt at a time and another after a failure, and the stand-ins that wait for it. How the start page
// and the menu show it is in view-pages.test.mjs, and that the page begins without it in page.test.mjs.
//
// Run with: node --test piano/tests/score-load.test.mjs
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as real from '../score-load.js';
import { scoreLoader } from '../score-load.js';
import { fixtureTools } from './fixtures/models.js';

// A loader whose files come, or fail, when they are told to. `made`: the parts that were made, with what was asked of them;
// `songs`: the charts that were to be written down, each done when it is told to be.
function loaderWith() {
  const attempts = [];
  const made = [];
  const songs = [];
  const parts = {
    scoreFacts(chart) {
      if (chart.broken) throw new Error('no such rhythm');
      return { of: chart };
    },
    prepareFacts: (chart) => new Promise((come, fail) => {
      songs.push({ chart, come, fail: () => fail(new Error('no such rhythm')) });
    }),
    scoreFor: (...given) => ({ given }),
    createScore(root, hooks) {
      const part = { root, hooks, calls: [] };
      made.push(part);
      return Object.fromEntries(['update', 'frame', 'destroy'].map((name) => [name, (...given) => part.calls.push([name, ...given])]));
    },
  };
  const loader = scoreLoader(() => new Promise((come, fail) => {
    attempts.push({ come: () => come(parts), fail: () => fail(new Error('offline')) });
  }));
  return { loader, attempts, made, songs };
}

// When what is on the screen has been painted, which is when a song is begun.
const painted = () => new Promise((done) => setTimeout(done, 0));

// What a failure leaves on the console is part of it, and is not to stand among the results.
async function quietly(run) {
  const { warn } = console;
  const said = [];
  console.warn = (...args) => said.push(args.join(' '));
  try {
    return [await run(), said];
  } finally {
    console.warn = warn;
  }
}

describe('scoreLoader', () => {
  test('before it is there the part is shown by the names of its notes, whatever has been chosen', async () => {
    const { loader, attempts } = loaderWith();
    assert.equal(loader.scoreState(), 'coming');
    assert.equal(loader.scoreShown('names'), 'names');
    assert.equal(attempts.length, 0, 'who has not chosen it does not ask for it');
    assert.equal(loader.scoreShown('staff'), 'names');
    assert.equal(attempts.length, 1, 'who has chosen it does');
    assert.equal(loader.scoreShown('staff'), 'names');
    assert.equal(attempts.length, 1, 'once');
    const coming = loader.loadScore();
    assert.equal(attempts.length, 1, 'there is one attempt at a time');
    attempts[0].come();
    assert.equal(await coming, true);
    assert.deepEqual([loader.scoreState(), loader.scoreShown('staff'), loader.scoreShown('names')], ['here', 'staff', 'names']);
    assert.equal(await loader.loadScore(), true);
    assert.equal(attempts.length, 1, 'what is there is not fetched again');
  });

  test('who listens is told when it is there and when it failed, until that is ended', async () => {
    const { loader, attempts } = loaderWith();
    const told = [];
    const stop = loader.onScore(() => told.push(`first ${loader.scoreState()}`));
    loader.onScore(() => told.push(`second ${loader.scoreShown('staff')}`));
    const [came, said] = await quietly(() => {
      const coming = loader.loadScore();
      attempts[0].fail();
      return coming;
    });
    assert.equal(came, false);
    assert.equal(said.length, 1, 'the reason is on the console');
    assert.deepEqual(told.splice(0), ['first failed', 'second names']);
    assert.equal(attempts.length, 1, 'to ask how it can be shown does not try again at once');
    // A tap on the choice does.
    const coming = loader.loadScore();
    assert.deepEqual([attempts.length, loader.scoreState()], [2, 'coming'], 'and while it tries, nothing has failed');
    stop();
    attempts[1].come();
    assert.equal(await coming, true);
    assert.deepEqual(told, ['second staff']);
  });

  test('a connection that comes back while somebody plays: it is asked for again after a while, by itself', async (t) => {
    const { loader, attempts } = loaderWith();
    let now = 5000;
    t.mock.method(performance, 'now', () => now);
    await quietly(() => {
      const coming = loader.loadScore();
      attempts[0].fail();
      return coming;
    });
    now += 9000;
    assert.deepEqual([loader.scoreShown('staff'), attempts.length], ['names', 1]);
    now += 2000;
    assert.deepEqual([loader.scoreShown('names'), attempts.length], ['names', 1], 'not for those who have not chosen it');
    assert.deepEqual([loader.scoreShown('staff'), attempts.length], ['names', 2]);
    attempts[1].come();
    assert.equal(await loader.loadScore(), true);
    assert.equal(loader.scoreShown('staff'), 'staff');
  });

  test('scoreReady: a song is written down once, ahead of time, and who listens is told when it is done', async () => {
    const { loader, attempts, songs } = loaderWith();
    const told = [];
    loader.onScore(() => told.push([loader.scoreReady(one), loader.scoreReady(other)].join()));
    const one = {};
    const other = {};
    assert.deepEqual([loader.scoreReady(one), attempts.length], [false, 0], 'nothing can be done before it is there');
    const coming = loader.loadScore();
    attempts[0].come();
    await coming;
    assert.deepEqual(told.splice(0), ['false,false']);
    assert.deepEqual([loader.scoreReady(one), loader.scoreReady(one)], [false, false]);
    assert.equal(songs.length, 0, 'who asks does not wait for the first piece of the work');
    await painted();
    assert.ok(songs.length === 2 && songs[0].chart === one && songs[1].chart === other, 'each once');
    songs[1].come();
    await painted();
    assert.deepEqual(told.splice(0), ['false,true']);
    // One that cannot be written is not tried for ever: it is ready, and there will be no layout for it.
    const [facts, said] = await quietly(async () => {
      songs[0].fail();
      await painted();
      return [loader.scoreFacts(one), loader.scoreFacts(other)];
    });
    assert.deepEqual([told, said.length, songs.length], [['true,true'], 1, 2]);
    assert.ok(facts[0] === null && facts[1].of === other);
  });

  test('scoreFacts: the rest of the work is done at once, and a song that cannot be written down is told from one that waits', async () => {
    const { loader, attempts, songs } = loaderWith();
    const chart = {};
    const broken = { broken: true };
    assert.deepEqual([loader.scoreFacts(chart), loader.scoreFacts(null)], [null, null]);
    const coming = loader.loadScore();
    attempts[0].come();
    await coming;
    assert.equal(loader.scoreFacts(chart).of, chart);
    assert.equal(loader.scoreReady(chart), true, 'and is not begun again');
    const [seen, said] = await quietly(() => [
      loader.scoreReady(broken), loader.scoreFacts(broken), loader.scoreReady(broken), loader.scoreFacts(broken), loader.scoreFacts(null),
    ]);
    assert.deepEqual(seen, [false, null, true, null, null]);
    assert.ok(said.length === 1 && /cannot be shown as sheet music.*no such rhythm/.test(said[0]), said.join());
    // The pieces that were under way fail as well, of which nothing more is said.
    const [, more] = await quietly(async () => {
      await painted();
      songs[0].fail();
      await painted();
    });
    assert.deepEqual([songs.length, more, loader.scoreReady(broken)], [1, [], true]);
  });

  test('scoreReady: a song that was asked about before it was there is begun when it comes, though nobody asks again', async () => {
    const { loader, attempts, songs } = loaderWith();
    const chart = {};
    loader.scoreReady({});
    loader.scoreReady(chart);
    const [first] = await quietly(() => {
      const coming = loader.loadScore();
      attempts[0].fail();
      return coming;
    });
    assert.deepEqual([first, songs.length], [false, 0]);
    const coming = loader.loadScore();
    attempts[1].come();
    await coming;
    await painted();
    assert.ok(songs.length === 1 && songs[0].chart === chart, 'the last one: that is the song on show');
    songs[0].come();
    await painted();
    assert.equal(loader.scoreReady(chart), true);
  });

  test('scoreSoon: once, when the page that was just drawn is on the screen', async () => {
    const { loader, attempts } = loaderWith();
    const frames = [];
    globalThis.requestAnimationFrame = (run) => frames.push(run);
    try {
      loader.scoreSoon();
      loader.scoreSoon();
      assert.deepEqual([frames.length, attempts.length], [1, 0], 'nothing is asked for while the page is being drawn');
      frames[0]();
      assert.equal(attempts.length, 0, 'nor before that picture has been painted');
      await new Promise((done) => setTimeout(done, 0));
      assert.equal(attempts.length, 1);
      attempts[0].come();
      assert.equal(await loader.loadScore(), true);
      loader.scoreSoon();
      assert.equal(frames.length, 1);
      // Asked for by a tap before that, it is not asked for again.
      const other = loaderWith();
      other.loader.loadScore();
      other.loader.scoreSoon();
      assert.deepEqual([other.attempts.length, frames.length], [1, 1]);
    } finally {
      delete globalThis.requestAnimationFrame;
    }
  });

  test('the stand-ins: no layout before it is there, and a part that draws from its first update after that on', async () => {
    const { loader, attempts, made } = loaderWith();
    const chart = {};
    const root = {};
    const hooks = { onAction() {} };
    assert.deepEqual([loader.scoreFacts(chart), loader.scoreFor(100, 50, null, { like: 12 })], [null, null]);
    const part = loader.createScore(root, hooks);
    const unused = loader.createScore({}, hooks);
    part.update('early');
    part.frame({ songTime: 1 });
    assert.equal(made.length, 0);
    const coming = loader.loadScore();
    attempts[0].come();
    await coming;
    assert.deepEqual(loader.scoreFacts(chart), { of: chart });
    assert.deepEqual(loader.scoreFor(100, 50, 'facts', { like: 12 }), { given: [100, 50, 'facts', { like: 12 }] });
    part.frame({ songTime: 2 });
    assert.equal(made.length, 0, 'there is nothing to move before there is something to draw');
    part.update('late');
    part.frame({ songTime: 3 });
    part.update('later');
    part.destroy();
    unused.destroy();
    assert.equal(made.length, 1);
    assert.ok(made[0].root === root && made[0].hooks === hooks);
    assert.deepEqual(made[0].calls, [['update', 'late'], ['frame', { songTime: 3 }], ['update', 'later'], ['destroy']]);
  });
});

test('the real one: everything the page needs of sheet music is behind it', async () => {
  const song = JSON.parse(readFileSync(new URL('../songs/where-is-my-husband.json', import.meta.url), 'utf8'));
  const chart = fixtureTools(song).chart('both', 0);
  assert.deepEqual([real.scoreState(), real.scoreFacts(chart), real.scoreFor(1024, 300, null)], ['coming', null, null]);
  assert.equal(await real.loadScore(), true);
  assert.equal(real.scoreShown('staff'), 'staff');
  await new Promise((done) => {
    real.onScore(done);
    assert.equal(real.scoreReady(chart), false, 'the song is still to be written');
  });
  assert.equal(real.scoreReady(chart), true);
  const facts = real.scoreFacts(chart);
  assert.ok(facts, 'the facts of the song');
  const score = real.scoreFor(1024, 300, facts, { like: 12 });
  assert.deepEqual([score.w, score.h], [1024, 300]);
  // The stand-in promises what view-score.js does.
  assert.deepEqual(Object.keys(real.createScore({}, { onAction() {} })).sort(), ['destroy', 'frame', 'update']);
});
