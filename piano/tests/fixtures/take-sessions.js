// Sessions that somebody plays to the app, of every kind, and beside them the page that has their takes put away in parts as it goes
// (takeWriter), at whatever moments a test wants: for the tests of what the parts make again (takeOf).

import { takeWriter } from '../../take.js';
import { createPlayer, said } from './player.js';

export const RATE = 48000;
const TICKS = 240; // from one step of the made-up song to the next
const SECTION = 2; // steps: so short that everything goes over the end of one
const LAMPS = 12; // times a second that the page is told what is heard,
const FRAMES = 15; // and where the song's clock is

/**
 * Sound as the tape gives it: no two chunks are alike.
 * @param {number} from  the second at which it begins
 * @param {number} [seconds=1]  how long it is
 * @param {number} [bytes=48]  what it takes
 * @returns {import('../../tape.js').TapeChunk}
 */
export function chunk(from, seconds = 1, bytes = 48) {
  const frame = Math.round(from * RATE);
  const data = new Uint8Array(bytes);
  for (let i = 0; i < Math.min(bytes, 48); i++) data[i] = (frame / 480 + 31 * i) & 255;
  return { frame, step: 2, count: Math.round((seconds * RATE) / 2), peak: 0.1, data };
}

/**
 * A player (fixtures/player.js) with the page that puts away what is played. Everything is told when it happens: the time of the
 * player never goes back. What is told late says so itself (`struck`). By microphone the sound comes by itself, a second at a time,
 * from `follow` to `rest`, and what is left of the last second a moment after that. The song has ticks, and sections of two steps.
 *
 * @param {object} [about]  as for createPlayer; `late` is 0 unless it says otherwise
 * @param {object} [page]  when it asks for the next part of every take that it puts away:
 * @param {(after: number) => number} [page.asks]  at the moment that follows another. Never, unless it says otherwise
 * @param {boolean} [page.atRest=true]  whenever nobody is followed any more
 * @param {boolean} [page.always=false]  after everything that the takes are told
 * @param {number} [page.bytes]  what a second of sound takes, see `chunk`
 * @param {(recording: object, now: number) => void} [page.onAsked]  called whenever it has asked for a part of one of them
 * @returns {object} the player, with these besides:
 *   - `recordings`: of every take that was begun `{ take, writer, parts, kept, took }`: the parts as they were handed out, as they
 *     were at that moment (`kept`, copies of their own), and how many ms each took to be written
 *   - `written`: the take in which somebody is being followed at this moment, or null
 *   - `close()`: asks for the last time, and returns `recordings`
 */
export function createSession(about = {}, page = {}) {
  const { asks = () => Infinity, atRest = true, always = false, bytes, onAsked = () => {} } = page;
  const player = createPlayer({ late: 0, ...about });
  player.steps.forEach((step, index) => Object.assign(step, { tick: index * TICKS, section: Math.floor(index / SECTION) }));
  const sectionOf = ({ step, range }) => (player.steps[step] || player.steps[range.to]).section; // as in model.js Practice
  const { takes } = player;
  const told = { ...takes }; // (its methods; `best` and `current` are asked of `takes` itself)
  const recordings = [];
  let wall = player.now; // the time of the page: that of the player, which is never behind it
  let due = asks(wall);
  let taped = null; // while the microphone is on: up to where its sound has come

  function ask(now) {
    for (const recording of recordings) {
      const from = performance.now();
      const part = recording.writer.next(now);
      const took = performance.now() - from;
      if (part) {
        recording.parts.push(part);
        recording.kept.push(structuredClone(part));
        recording.took.push(took);
      }
      onAsked(recording, now);
    }
  }

  // Lets the time of the page go by: the sound comes, and the page asks, each in its turn.
  function passTo(now) {
    for (;;) {
      const heard = taped === null ? Infinity : taped + 1;
      if (Math.min(heard, due) > now) break;
      if (heard <= due) {
        told.sound(chunk(taped, 1, bytes));
        taped = heard;
        if (always) ask(heard);
      } else {
        ask(due);
        due = asks(due);
      }
    }
    wall = Math.max(wall, now);
  }

  // Whatever the takes are told, the time has gone by first.
  for (const name of ['end', 'ring', 'show', 'struck', 'hear', 'key', 'pedal', 'song', 'sound']) {
    takes[name] = (...all) => {
      passTo(player.now);
      told[name](...all);
      if (always) ask(wall);
    };
  }
  const { show } = takes;
  takes.show = (time, page) => show(time, { ...page, section: sectionOf(page) });
  takes.follow = (facts, now) => {
    passTo(player.now);
    const isNew = told.follow(facts, now);
    player.written = takes.current;
    if (isNew) {
      if (atRest) ask(wall); // the one before is at rest now
      recordings.push({ take: takes.current, writer: takeWriter(takes.current, player.steps), parts: [], kept: [], took: [] });
    }
    if (taped === null && facts.input === 'mic') taped = now;
    if (always) ask(wall);
    return isNew;
  };
  takes.rest = (now) => {
    passTo(player.now);
    told.rest(now);
    player.written = null;
    if (atRest) ask(wall);
    if (taped !== null && now > taped) told.sound(chunk(taped, now - taped, bytes));
    taped = null;
    if (always) ask(wall);
  };

  return Object.assign(player, {
    recordings,
    written: null,
    close() {
      passTo(player.now);
      ask(wall);
      return recordings;
    },
  });
}

// ---------------------------------------------------------------- what a player does

const isExact = (player) => player.about.input !== 'mic';

/** Time goes by, while the page is told what is heard, and that somebody is still followed. */
export function listen(player, seconds) {
  const until = player.now + seconds;
  const { takes } = player;
  for (let lamp = Math.floor(player.now * LAMPS) + 1; lamp / LAMPS <= until; lamp++) {
    player.now = lamp / LAMPS;
    if (player.follows && lamp % LAMPS === 0) takes.follow(player.about, player.now);
    const notes = lamp % 5 ? [{ midi: 48 + (lamp % 30), strength: (1 + (lamp % 7)) / 8 }] : [];
    if (!isExact(player)) takes.hear(player.now, { level: -30 - (lamp % 40), notes });
  }
  player.now = until;
  return player;
}

/**
 * The step that is waited for has been struck.
 * @param {object} player
 * @param {number} [late=0.1]  by microphone: so many seconds ago. A key is told of when it goes down
 */
export function struck(player, late = 0.1) {
  const { now, takes } = player;
  if (!isExact(player)) {
    player.now = now - late;
    player.strike().now = now;
    return player;
  }
  const key = 48 + ((player.page.step * 7) % 36);
  takes.key(now, key, 0.4 + (key % 5) / 10, true);
  takes.hear(now, { level: -20, notes: [{ midi: key, strength: 0.6 }] });
  listen(player.strike(), 0.05);
  takes.key(player.now, key, 0, false);
  takes.hear(player.now, { level: -120, notes: [] });
  return player;
}

/** A key that is not asked for. */
export function wrong(player) {
  const { takes, page } = player;
  const time = isExact(player) ? player.now : player.now - 0.1;
  if (isExact(player)) takes.key(time, 30, 0.5, true);
  else takes.struck(time);
  page.results[Math.min(page.step, page.results.length - 1)].wrong += 1;
  player.set({ revision: page.revision + 1, verdict: said('wrong', { wrong: [30], tries: 1 }) });
  player.render(time);
  if (isExact(player)) takes.key(listen(player, 0.05).now, 30, 0, false);
  return player;
}

/** Something small on the page: a line of the sign or, without one, a chord half built. */
export function line(player, message) {
  player.set(message === undefined ? { verdict: said('building', { have: [60], missing: [64] }) } : { message });
  player.render();
  return player;
}

/** The step is given up, and play moves on. */
export function moveOn(player, status = 'skipped') {
  const { step } = player.page;
  player.judge(step, status);
  player.set({ step: step + 1 });
  player.render();
  return player;
}

/** The song goes on by itself for a while. `song` is its clock: where it is, `time`, and how fast it runs, `rate`. */
export function along(player, seconds, song) {
  const until = player.now + seconds;
  const frame = 1 / FRAMES;
  while (player.now + frame <= until) {
    listen(player, frame);
    song.time += frame * song.rate;
    player.takes.song(player.now, song.time + ((player.now * 1000) % 3) * 2e-4, song.rate); // a clock is never read exactly
  }
  return listen(player, until - player.now);
}

/** The stretch has been played to its end. The summary is there, and the last chord rings out. */
function finish(player) {
  player.takes.end();
  player.set({ verdict: said('none') });
  player.render();
  player.takes.ring(player.now);
  player.follows = false;
  return player;
}

/** Another pass begins at once. */
function another(player) {
  player.about = { ...player.about, pass: {} };
  return player.play();
}

// ---------------------------------------------------------------- sessions

// One made-up number after the other, the same ones for the same seed.
function numbers(seed) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

/**
 * Sessions of every kind. Each is `{ name, about, play }`: `about` is for createSession, beside the input, and `play(player)` has
 * a player of it play. All end with nobody being followed. `inputs` says which inputs one is for, where that is not all three.
 */
export const SESSIONS = [
  {
    name: 'somebody plays on and on',
    about: { count: 60 },
    play(player) {
      player.play();
      for (let i = 0; i < 40; i++) {
        listen(player, 0.3 + (i % 4) * 0.25);
        if (i % 9 === 4) wrong(listen(player, 0.3));
        if (i % 7 === 3) line(listen(player, 0.2));
        if (i % 11 === 6) line(listen(player, 0.2), `line ${i}`);
        struck(player);
      }
      listen(player, 1.5).pause();
    },
  },
  {
    name: 'waits, short and long',
    about: { count: 30 },
    play(player) {
      listen(player.play(), 4);
      for (const wait of [1, 2.9, 3.2, 7, 0.5, 20, 1, 65, 0.4, 9]) struck(listen(player, wait));
      wrong(listen(player, 12)); // in a wait
      moveOn(listen(player, 5)); // and a step given up in one
      struck(listen(player, 6));
      listen(player, 15).pause(); // a wait at the end
    },
  },
  {
    name: 'pauses of every kind',
    about: { count: 30 },
    play(player) {
      struck(listen(player.play(), 1)).pause(); // right after a strike
      struck(listen(listen(player, 30).play(), 0.3)); // and soon struck again
      listen(player, 5).pause(); // in a wait
      struck(listen(listen(player, 9).play(), 0.5));
      listen(player, 1).pause();
      listen(player, 2).play().pause(); // nothing in between
      struck(listen(listen(player, 1).play(), 2));
      line(listen(player, 1), 'It has passed.');
      listen(player, 0.2).pause();
      // A short one. What was struck before it is told only now, and takes back that line.
      struck(listen(listen(player, 0.5).play(), 0.5), 1.6);
      listen(player, 8).pause();
    },
  },
  {
    name: 'a loop of ten rounds',
    about: { count: 16, from: 4, to: 7 },
    play(player) {
      player.set({ loop: true });
      player.play();
      for (let i = 0; i < 10 * 4 + 2; i++) struck(listen(player, 1));
      listen(player, 1).pause();
    },
  },
  {
    name: 'a loop of a single step',
    about: { count: 16, from: 2, to: 2 },
    play(player) {
      player.set({ loop: true });
      player.play();
      for (let i = 0; i < 12; i++) struck(listen(player, 0.5 + (i % 3)));
      listen(player, 1).pause();
    },
  },
  {
    name: 'a song that goes on by itself',
    about: { count: 40, mode: 'along' },
    play(player) {
      const song = { time: -2, rate: 0.8 };
      player.play();
      for (let i = 0; i < 12; i++) struck(along(player, 0.4 + (i % 4) * 0.5, song));
      moveOn(along(player, 12, song), 'miss'); // nobody plays, and the song goes on
      along(player, 2, song).pause();
      listen(player, 6).play();
      Object.assign(song, { time: 0, rate: 0.5 }); // brought round, and slower
      for (let i = 0; i < 6; i++) struck(along(player, 1.1, song));
      along(player, 9, song).pause();
    },
  },
  {
    name: 'strikes that are told of late, seven seconds at most',
    about: { count: 30 },
    inputs: ['mic'],
    play(player) {
      struck(listen(player.play(), 1));
      for (const late of [7, 3, 6.5, 0.9, 7]) {
        // What the page went through meanwhile gives way to the strike when that is told of at last.
        line(listen(player, 2), 'It has passed.');
        line(listen(player, late / 3));
        line(listen(player, late / 3), null);
        struck(listen(player, late / 3), late);
      }
      // A soft one, which the detector believes in only with the next: both are told at once, the first after a wait.
      struck(listen(player, 9), 6.4);
      struck(player);
      listen(player, 2).pause();
    },
  },
  {
    name: 'a stretch played to its end, which rings out',
    about: { count: 6 },
    play(player) {
      player.play();
      for (let i = 0; i < 6; i++) struck(listen(player, 0.8));
      listen(finish(player), 2.9).pause();
    },
  },
  {
    name: 'a stretch played to its end and gone on with',
    about: { count: 6, from: 0, to: 3 },
    play(player) {
      player.play();
      for (let i = 0; i < 4; i++) struck(listen(player, 0.7));
      listen(finish(player), 0.5).pause(); // cut off: a menu was opened
      player.set({ step: 2, verdict: said('waiting') });
      struck(listen(listen(player, 4).play(), 1));
      listen(finish(player), 9).pause(); // the page was held up, and is late to say that it has rung out
    },
  },
  {
    name: 'what is heard fills more than one array, and then nothing is heard for minutes',
    about: { count: 12 },
    inputs: ['mic'],
    play(player) {
      player.play();
      for (let i = 0; i < 10; i++) struck(listen(player, 2.5));
      player.now += 140;
      struck(player);
      listen(player, 1).pause();
    },
  },
  {
    name: 'the pedal, and keys that are held over a pause',
    about: { count: 12 },
    inputs: ['midi', 'keys'],
    play(player) {
      const { takes } = player;
      struck(listen(player.play(), 1));
      takes.pedal(listen(player, 0.2).now, true);
      takes.key(listen(player, 0.2).now, 40, 0.5, true);
      struck(listen(player, 0.5));
      takes.pedal(listen(player, 0.5).now, false);
      takes.pedal(listen(player, 0.1).now, true);
      listen(player, 1).pause(); // with the pedal and a key down
      takes.key(listen(player, 2).now, 40, 0, false);
      struck(listen(listen(player, 2).play(), 0.5));
      takes.pedal(listen(player, 4).now, false); // in a wait
      struck(listen(player, 4));
      listen(player, 1).pause();
    },
  },
  {
    name: 'going elsewhere, back and on',
    about: { count: 24 },
    play(player) {
      player.play();
      for (let i = 0; i < 6; i++) struck(listen(player, 0.9));
      listen(player, 0.5).seek(2);
      for (let i = 0; i < 3; i++) struck(listen(player, 0.6));
      listen(player, 4).seek(12);
      moveOn(moveOn(listen(player, 1)));
      struck(listen(player, 1));
      listen(player, 0.5).seek(0);
      listen(player, 2).pause();
    },
  },
  {
    name: 'steps given up before anything is struck',
    about: { count: 12 },
    play(player) {
      moveOn(listen(player.play(), 2));
      moveOn(listen(player, 11));
      for (let i = 0; i < 5; i++) struck(listen(player, 1.5));
      listen(player, 1).pause();
    },
  },
  {
    name: 'one pass after the other, one of them with nothing played',
    about: { count: 24 },
    play(player) {
      player.play();
      for (let i = 0; i < 5; i++) struck(listen(player, 0.9));
      another(listen(player, 0.6));
      another(listen(player, 4));
      for (let i = 0; i < 5; i++) struck(listen(player, 1.1));
      listen(player, 1).pause();
    },
  },
  {
    name: 'nobody plays at all',
    about: { count: 8 },
    play(player) {
      listen(player.play(), 16).pause();
      listen(listen(player, 2).play(), 30).pause();
    },
  },
];

/**
 * A session that nobody would think of: strikes, wrong keys, lines of the sign, steps given up, other places, pauses and waits as
 * they come, by microphone the strikes told up to seven seconds late (but before the next pause). The same one for the same seed.
 * @param {number} seed
 * @returns {{ name: string, about: object, play: (player: object) => void }}
 */
export function sessionAtRandom(seed) {
  const chance = numbers(seed);
  const about = { count: 12, mode: chance() < 0.25 ? 'along' : 'follow', from: 0, to: chance() < 0.3 ? 3 : 11 };
  const loop = chance() < 0.5;
  return {
    name: `at random, no. ${seed}`,
    about,
    play(player) {
      const random = numbers(seed + 1);
      const song = { time: 0, rate: 1 };
      const wait = (seconds) => (about.mode === 'along' ? along(player, seconds, song) : listen(player, seconds));
      player.set({ loop });
      player.play();
      for (let i = 0; i < 40; i++) {
        wait([0.1, 0.5, 1.3, 2, 2.99, 3.2, 7, 11][Math.floor(random() * 8)] + random() / 100);
        const what = random();
        const { step, range } = player.page;
        if (what < 0.5) {
          const { from } = player.played[player.played.length - 1];
          if (step > range.to) player.seek(range.from);
          else struck(player, Math.min(player.now - from, random() < 0.2 ? random() * 7 : 0.1));
        } else if (what < 0.6) {
          wrong(player);
        } else if (what < 0.7) {
          line(player, random() < 0.5 ? undefined : `line ${i}`);
        } else if (what < 0.75) {
          if (step <= range.to) moveOn(player);
        } else if (what < 0.85) {
          player.seek(range.from + Math.floor(random() * (range.to - range.from + 1)));
        } else {
          player.pause();
          listen(player, random() * 8).play();
        }
      }
      wait(random() * 5).pause();
    },
  };
}

/** An hour of slow practice, as heavy as it gets: 2,000 chords, every fourth after a wrong strike and every second half built. */
export const AN_HOUR = {
  name: 'an hour of slow practice',
  about: { count: 2000 },
  play(player) {
    player.play();
    for (let step = 0; step < 2000; step++) {
      listen(player, 0.6);
      if (step % 4 === 0) wrong(player);
      else if (step % 2) line(player);
      line(listen(player, 0.6), step % 3 ? null : 'Once more.');
      struck(listen(player, 0.6));
    }
    listen(player, 1).pause();
  },
};
