// Somebody who plays a made-up song, as take.js is told of it: for the tests of what is made of that.

import { createTakes, readTake } from '../../take.js';

/** How a step went that nobody has played yet. */
export const untouched = () => ({ status: 'pending', offset: null, wrong: 0, unclear: 0 });

/** A verdict of the page. */
export const said = (kind, more = {}) => ({ kind, have: [], missing: [], wrong: [], tries: 0, of: 3, ...more });

/**
 * Makes a player and the app that follows them. The song has bars of four steps. The time, `now`, begins at 100 s and goes by
 * only where a call says so.
 *
 * @param {object} [options]
 * @param {number} [options.count=16]  the steps of the song
 * @param {'mic' | 'midi' | 'keys'} [options.input='keys']
 * @param {'follow' | 'along'} [options.mode='follow']
 * @param {number} [options.late=0.2]  s that go by before a strike is made out
 * @param {number} [options.from=0]  the first step of the stretch that is played,
 * @param {number} [options.to]  and the last
 * @returns {object} `play()`, `pause()`, `wait(seconds)`, `strike(seconds)` (the step that is waited for, so long after what was
 *   last), `seek(step)`; `page`, what the page shows, and `set(change)` for something else in it, which `render()` shows; `played`,
 *   the times in which it was followed, `{ from, to }`; `struck`, the strikes there were, `{ step, time }`; `takes`; `read()`, the
 *   take there is to hear again, opened
 */
export function createPlayer({ count = 16, input = 'keys', mode = 'follow', late = 0.2, from = 0, to = count - 1 } = {}) {
  const takes = createTakes();
  const steps = Array.from({ length: count }, (_, index) => ({ index, bar: 1 + Math.floor(index / 4), section: 0 }));
  const player = {
    takes,
    steps,
    now: 100,
    about: { pass: {}, input, mode, rate: 48000 },
    page: {
      revision: 0, step: from, results: steps.map(untouched), range: { from, to }, section: 0, countIn: null, verdict: said('waiting'),
      lastAdvance: null, message: null, tempo: 1, loop: false,
    },
    follows: false,
    played: [],
    struck: [],
    render(moment = player.now) {
      if (player.follows) takes.follow(player.about, player.now);
      takes.show(moment, player.page);
    },
    set(change) {
      player.page = { ...player.page, ...change };
    },
    play() {
      player.follows = true;
      player.played.push({ from: player.now, to: player.now });
      player.render();
      return player;
    },
    pause() {
      player.follows = false;
      player.played[player.played.length - 1].to = player.now;
      takes.rest(player.now);
      return player;
    },
    wait(seconds) {
      player.now += seconds;
      return player;
    },
    judge(step, status) {
      Object.assign(player.page.results[step], { status });
      player.set({ revision: player.page.revision + 1, lastAdvance: { step, status } });
    },
    strike(seconds = 0, status = 'hit') {
      const time = player.now + seconds;
      const { step } = player.page;
      player.now = time + late;
      takes.struck(time);
      player.struck.push({ step, time });
      player.judge(step, status);
      if (step < to) player.set({ step: step + 1 });
      else if (player.page.loop) player.comeRound(time);
      else player.set({ step: count });
      player.render(time);
      player.now = time;
      return player;
    },
    comeRound() {
      takes.end();
      for (const result of player.page.results.slice(from)) Object.assign(result, untouched());
      player.set({ step: from });
    },
    seek(step) {
      for (const result of player.page.results.slice(step)) Object.assign(result, untouched());
      player.set({ step, lastAdvance: null, revision: player.page.revision + 1 });
      player.render();
      return player;
    },
    read: () => readTake(takes.best, steps),
  };
  return player;
}
