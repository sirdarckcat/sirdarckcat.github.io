// recorder.js: what is played on its way into this browser, and all there is to hear of what was played before.
//
//   app.js --the take that is being played (take.js)--> here --its parts--> recordings.js --> the database of the browser
//     ^------------ the list, what cannot be kept, a take to hear again ------------'
//
// What it promises:
// - A take is written down while it is being played, from when it is worth keeping: every PART_SECONDS, at once when nobody is
//   followed any more, and once more when its last sound has come. When it is over it is in the list, and gone if it was not worth
//   it. Of what is not worth keeping yet nothing is written, for a page that is gone would have left it for nobody, and where play
//   rests for long another page would take it for that and clear it away.
// - A page that is closed or left, in a pause or while somebody plays, leaves all of it to the next visit, which has it at once
//   (`leave`). One that crashes leaves it short of its last seconds.
// - As long as somebody is followed other pages leave it alone, be the wait for the next key ever so long.
// - What is worth keeping and could not be kept, or not all of it, stays in memory until the page is closed, and is in the list
//   as well. Together these have MOST_HELD bytes of sound; where there would be more the oldest go.
// - Of a recording of which only the beginning could be written there is one entry in the list and not two, and it says what the
//   whole says, for as long as the whole is here.
// - Nobody who plays has to wait for it, and nothing in it throws but what a take does that has something wrong with it.
//
// The one that is being made is in no list. It may rest for as long as play is paused, and is over when another take or another pass
// begins, when its own pass is over, or when it is closed because the song or the hands are others now.

import { createRecordings } from './recordings.js';
import { PART_SECONDS, takeOf, takeWriter } from './take.js';

const LAST_SOUND = 1; // s: so long after somebody was followed the last sound of it may still be on its way from the microphone
const STILL_THERE = 30; // s: where nothing comes to a take for so long, it is said all the same that somebody is there
const MOST_HELD = 60e6; // bytes of sound, some 40 minutes
// So long after the start a page that was closed just before it has written nothing for long enough to be known as gone (recordings.js):
// what was being recorded there is looked for once more.
const LEFT_BEHIND = 65; // s

/**
 * What is said of a take that is being played, beside what the take says itself: see recordings.js TakeRecord.
 * @typedef {{ song: string, input: string, mode: string, hands: string, tempo: number, transpose: number, title: string }} About
 */

/**
 * Makes the recorder. It asks the browser for nothing before `begin`.
 *
 * @param {object} options
 * @param {import('./recordings.js').Box | null} options.box  where the recordings are kept; null where the browser has no place
 * @param {() => Promise<{ usage: number, quota: number }>} [options.estimate]  what the browser says of its room
 * @param {() => number} options.date  the time, in milliseconds since 1970
 * @param {() => number} options.wall  seconds on a clock that nobody puts forward or back
 * @param {(run: () => void, ms: number) => *} options.later  setTimeout
 * @param {(id: *) => void} options.cancelLater  clearTimeout
 * @param {(work: () => void) => void} options.enter  runs what a timer has to do; what is thrown in it goes no further
 * @param {(promise: Promise<*>) => void} options.track  is told of everything that is waited for
 * @param {() => void} options.onChange  something of what is said here has become another by itself
 * @returns {{
 *   follow: (take: import('./take.js').Take, about: About, steps: Array<{ tick: number }>, pass: object) => void,
 *   due: number, ask: (now: number) => void, rest: (now: number, pass: object | null) => void, close: (now: number) => void,
 *   leave: () => void, fail: () => void, stop: () => void,
 *   list: (song: string) => import('./model.js').TakeEntry[], ids: () => string[], counts: () => Map<string, number>,
 *   countWith: (song: string, pass: object) => number, idOf: (take: import('./take.js').Take | null) => string,
 *   keeps: boolean, why: string, older: boolean, room: { count: number, songs: number, bytes: number, limit: number },
 *   held: (id: string) => import('./take.js').Take | null,
 *   read: (id: string, steps: object[]) => Promise<import('./take.js').Take | 'gone' | 'missed' | 'newer' | 'unreadable'>,
 *   rename: (id: string, name: string) => Promise<boolean>, forget: (ids: string[], song?: string) => Promise<boolean>,
 *   forgetSong: (song: string) => Promise<void>, moveSong: (from: string, to: string) => Promise<void>,
 *   makeRoom: (bytes: number) => Promise<boolean>, begin: () => Promise<void>, refresh: () => Promise<void>, destroy: () => void }}
 *
 * While somebody plays, with `now` on the clock of the take:
 * - `follow(take, about, steps, pass)`: somebody is being followed in this pass ({ over }), and this is the take that is written, on
 *   these steps. To be told again and again, for what is said of it may change. Another take is another recording, and the one before
 *   it is over.
 * - `ask(now)` has the next part written if it is time for that, and there is one. `due` (a getter) is that time, on the wall;
 *   Infinity for none.
 * - `rest(now, pass)`: nobody is followed any more. `pass` is the one that is on: the recording may go on only in its own.
 * - `close(now)`: it is over, for what it was played on is gone.
 * - `leave()`: the page is just being closed or left, and may never hear an answer again. To be told after `rest`. If the page is
 *   there again later all goes on.
 * - `fail()`: something is wrong with it. What is written of it stays if it is worth keeping, as after a crash.
 * - `stop()`: what is played is not to be recorded. What is being made goes, wherever it is, and so does what is only in memory.
 *
 * What there is to hear:
 * - `list(song)` are the recordings of a song, the newest first; `ids()` names those of all songs, and `counts()` says how many there
 *   are of each. `countWith(song, pass)` is how many there are of a song where that of this very pass, which may still be on its way,
 *   is not the only one; else 0.
 * - `idOf(take)`: which recording a take is; '' where none was begun of it.
 * - `keeps` (a getter): what is played now is kept, as far as is known. False where the browser keeps nothing, or had no room for the
 *   last one and nothing has gone since. `why`: what became of the last one worth keeping, for words.js takesNoteLine: 'none', 'half',
 *   'named', 'full', 'failed' or ''. `older`: some that could not be kept have gone from memory. `room`: what is kept of all songs.
 * - `held(id)` is the take of a recording that is in memory. `read(id, steps)` makes one of what is kept, on the steps of its chart;
 *   where that cannot be done it says why.
 * - `rename` and `forget` resolve with false where it could not be written. `forget(ids, song)` is for all of a song, or all there
 *   are where that is '': see recordings.js. What is being made of it goes too, and its take is not to be handed in again.
 *   `forgetSong(song)` is for a song that is deleted, `moveSong(from, to)` for one that has got another id. `makeRoom(bytes)` lets
 *   recordings go for a song that found no room.
 * - `begin()` and `refresh()` look into the browser: at the start, and whenever the list is wanted or the page is shown again.
 */
export function createRecorder({ box, estimate, date, wall, later, cancelLater, enter, track, onChange }) {
  const recordings = createRecordings({ box, later, cancelLater, date, estimate });
  const ids = new WeakMap(); // take -> the id of its recording
  // The recordings that are being made: { id, take, steps, writer, about, unanswered, fate, askAt, saidAt, isResting, timer,
  // isBroken }. `unanswered`: the parts of it that are on their way. `fate`: what the last one was answered. `saidAt`: when the store
  // was last told anything of it. `timer`: runs until its last sound must have come.
  let current = null; // the one that may still go on,
  const closing = new Set(); // and those that are over, but not in the list yet
  let latest = { id: '', pass: null }; // the one that was begun last
  // id -> { record, take, bytes, isWritten }: those that were not kept, or not all of it. `isWritten`: only its end was refused.
  const held = new Map();
  let last = null; // { id, fate }: the last one that was worth keeping
  let older = false;
  let fullAt = null; // what the recordings took when there was no room for more; null where there is some, as far as is known
  let wasKeeping = true; // as the page was told
  let leftId = null; // the timer for LEFT_BEHIND

  // ---- what the store says

  const isListed = (id) => recordings.takes.some((one) => one.id === id);
  const isKeeping = () => recordings.keeps !== false && fullAt === null;

  // After every answer: there is room again when something has gone, and what could not be ended may have been by now.
  function takeStock(fate) {
    if (fate === 'full') fullAt = recordings.bytes;
    else if (fate === 'kept' || (fullAt !== null && recordings.bytes < fullAt)) fullAt = null;
    for (const [id, { isWritten }] of [...held]) if (isWritten && isListed(id)) letGo(id);
  }

  // Goes on when the store has answered. The page hears of it where `goOn` says so, or where nothing is kept any more, or again.
  function answered(asked, goOn) {
    track(asked.then((answer) => {
      const isNews = goOn(answer);
      if (!isNews && isKeeping() === wasKeeping) return;
      wasKeeping = isKeeping();
      onChange();
    }));
  }

  function refresh() {
    const looked = recordings.refresh().then(() => takeStock());
    answered(looked, () => false); // whoever has asked for it knows whether the list is on show
    return looked;
  }

  const refreshAlone = () => answered(refresh(), () => true);

  // ---- a recording that is being made

  function beginOne(take, steps) {
    const at = Math.round(date());
    const id = `take-${at.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    ids.set(take, id);
    return {
      id, take, steps, writer: takeWriter(take, steps), about: { id, at, name: '' }, unanswered: [], fate: 'kept',
      askAt: wall() + PART_SECONDS, saidAt: wall(), isResting: false, timer: null, isBroken: false,
    };
  }

  const recordOf = ({ about, writer }) => ({ ...about, ...writer.record });

  // The next part of it, if there is one. Until it is worth keeping there is none, and then the first is all there is of it by now.
  function partOf(one, now) {
    const { take, steps, writer } = one;
    const isBegun = writer.record.worth;
    const part = writer.next(now);
    if (isBegun || !writer.record.worth) return isBegun ? part : null;
    one.writer = takeWriter(take, steps);
    return one.writer.next(now);
  }

  // Has that written. After one that was refused no more is, but what is said of it goes on.
  function writeOn(one, now) {
    const part = partOf(one, now);
    if (!part || one.fate !== 'kept') return;
    one.saidAt = wall();
    one.unanswered.push(part);
    answered(recordings.write(recordOf(one), part), (fate) => {
      one.unanswered.shift();
      one.fate = fate;
      takeStock(fate);
      return fate !== 'kept';
    });
  }

  // Somebody goes on with it, or is still there.
  function wake(one) {
    one.saidAt = wall();
    answered(recordings.wake(one.id), () => false);
  }

  // The page may be left while it rests: so the store is told of it, once the last sound is there.
  function letRest(one, now) {
    const tell = () => answered(recordings.rest(one.id), () => false);
    Object.assign(one, { isResting: true, askAt: Infinity });
    if (one.take.input === 'mic') {
      one.timer = later(() => enter(() => {
        one.timer = null;
        try {
          writeOn(one, now);
        } finally {
          if (closing.has(one)) finish(one);
          else tell();
        }
      }), LAST_SOUND * 1000);
    }
    writeOn(one, now);
    if (one.timer === null) tell();
  }

  function close(now) {
    const one = current;
    if (!one) return;
    if (!one.isResting) letRest(one, now);
    current = null;
    closing.add(one);
    if (one.timer === null) finish(one);
  }

  function finish(one) {
    const record = recordOf(one);
    if (!record.worth) {
      abandon(one);
      return;
    }
    answered(recordings.end(record), (fate) => {
      takeStock(one.fate === 'kept' ? fate : undefined); // what a part was answered long ago is no news of the room there is now
      if (!closing.delete(one)) return true; // it is not wanted any more
      if (fate !== 'kept' && one.isBroken) return true;
      if (fate !== 'kept') hold(one, record);
      last = { id: one.id, fate };
      return true;
    });
  }

  // Nothing of it stays, wherever it is.
  function abandon(one) {
    if (one.timer !== null) cancelLater(one.timer);
    if (one === current) current = null;
    closing.delete(one);
    answered(recordings.drop(one.id), () => false);
  }

  const beingMade = () => [...(current ? [current] : []), ...closing];

  // ---- what is only in memory

  function hold({ id, take, fate }, record) {
    const sound = [...take.sound]; // a list of its own: that of a take which is still in use may lose its oldest
    const size = sound.reduce((sum, { data }) => sum + data.length, 0);
    held.set(id, { record, take: { ...take, sound }, bytes: size, isWritten: fate === 'kept' });
    let all = [...held.values()].reduce((sum, { bytes }) => sum + bytes, 0);
    for (const [oldest, { bytes }] of [...held]) {
      if (all <= MOST_HELD) break;
      held.delete(oldest);
      all -= bytes;
      older = true;
    }
  }

  function letGo(id) {
    held.delete(id);
    if (last && last.id === id) last = null;
  }

  // ---- the list

  function all() {
    const isMade = new Set(beingMade().map(({ id }) => id));
    const kept = recordings.takes.filter(({ id }) => !isMade.has(id)).map((one) => {
      const { record } = held.get(one.id) || {};
      return { ...one, ...record, song: one.song, name: one.name, kept: true };
    });
    const isKept = new Set(recordings.takes.map(({ id }) => id));
    const others = [...held].filter(([id]) => !isKept.has(id)).map(([, { record }]) => ({ ...record, kept: false }));
    return [...kept, ...others].sort((a, b) => b.at - a.at);
  }

  async function forget(chosen, song) {
    const kept = chosen.filter(isListed);
    // Of all of a song that is one too which is in no list yet: a pass that is only paused would be in that of the next visit.
    const making = song === undefined ? [] : beingMade().filter(({ about }) => song === '' || about.song === song);
    const going = [...kept, ...making.map(({ id }) => id)];
    if (kept.length && !(await recordings.forget(going, song))) {
      refreshAlone(); // or the next try would fail as well
      return false;
    }
    if (!kept.length && song !== undefined) answered(recordings.forget(going, song), () => false);
    for (const one of making) {
      abandon(one);
      letGo(one.id); // it may have come to its end meanwhile
    }
    for (const id of chosen) {
      letGo(id);
      if (!kept.includes(id)) answered(recordings.drop(id), () => false); // something of it may be there, though it is in no list
    }
    takeStock();
    return true;
  }

  // What nobody can ask for again is tried once more, after another look.
  async function forSong(work) {
    if (!(await work())) {
      await refresh();
      await work();
    }
    takeStock();
  }

  return {
    follow(take, about, steps, pass) {
      if (!current || current.take !== take) {
        close(0); // that take has come to its rest already
        current = beginOne(take, steps);
        latest = { id: current.id, pass };
      }
      Object.assign(current.about, about);
      if (!current.isResting) return;
      if (current.timer !== null) cancelLater(current.timer);
      Object.assign(current, { isResting: false, timer: null, askAt: wall() + PART_SECONDS });
      wake(current);
    },
    get due() {
      return current ? current.askAt : Infinity;
    },
    ask(now) {
      if (!current || wall() < current.askAt) return;
      current.askAt = wall() + PART_SECONDS;
      writeOn(current, now);
      if (wall() - current.saidAt >= STILL_THERE) wake(current);
    },
    rest(now, pass) {
      if (!current) return;
      if (!current.isResting) letRest(current, now);
      if (!pass || pass.over || pass !== latest.pass) close(now);
    },
    close,
    // (The last sound may have come since it was told to rest, which a page that stays would wait for.)
    leave() {
      for (const one of beingMade()) {
        if (!one.isBroken) writeOn(one, 0);
        if (one.fate === 'kept') recordings.hurry(recordOf(one), one.unanswered);
      }
    },
    fail() {
      const one = current;
      if (!one) return;
      if (one.timer !== null) cancelLater(one.timer);
      Object.assign(one, { isBroken: true, timer: null });
      current = null;
      closing.add(one);
      finish(one);
    },
    stop() {
      for (const one of beingMade()) abandon(one);
      held.clear();
      last = null;
      older = false;
    },

    list: (song) => all().filter((one) => one.song === song).map(({ song: its, bytes, worth, ...entry }) => entry),
    ids: () => all().map(({ id }) => id),
    counts() {
      const counts = new Map();
      for (const { song } of all()) counts.set(song, (counts.get(song) || 0) + 1);
      return counts;
    },
    countWith(song, pass) {
      const own = latest.pass === pass ? latest.id : '';
      const songs = all().filter((one) => one.song === song);
      const others = songs.filter(({ id }) => id !== own).length;
      const isThere = others < songs.length || beingMade().some(({ id, writer }) => id === own && writer.record.worth);
      return others && others + (isThere ? 1 : 0);
    },
    idOf: (take) => ids.get(take) || '',
    get keeps() {
      return isKeeping();
    },
    get why() {
      if (recordings.keeps === false) return 'none';
      const { id, fate } = (current && current.fate !== 'kept' ? current : last) || { fate: 'kept' };
      if (fate === 'kept') return '';
      if (isListed(id)) return 'half';
      const { takes } = recordings;
      return fate === 'full' && fullAt !== null && takes.length > 0 && takes.every(({ name }) => name) ? 'named' : fate;
    },
    get older() {
      return older;
    },
    get room() {
      const { takes, bytes, limit } = recordings;
      return { count: takes.length, songs: new Set(takes.map(({ song }) => song)).size, bytes, limit };
    },

    held: (id) => (held.has(id) ? held.get(id).take : null),
    async read(id, steps) {
      const parts = await recordings.parts(id);
      if (parts) {
        const take = takeOf(parts, steps);
        return take === 'broken' ? 'unreadable' : take;
      }
      if (recordings.keeps !== false) return isListed(id) ? 'unreadable' : 'gone';
      refreshAlone();
      return 'missed';
    },
    rename: (id, name) => recordings.rename(id, name),
    forget,
    forgetSong(song) {
      for (const one of beingMade()) if (one.about.song === song) abandon(one);
      for (const [id, { record }] of [...held]) if (record.song === song) letGo(id);
      return forSong(() => recordings.forgetSong(song));
    },
    moveSong(from, to) {
      const records = [...beingMade().map(({ about }) => about), ...[...held.values()].map(({ record }) => record)];
      for (const record of records) if (record.song === from) record.song = to;
      return forSong(() => recordings.moveSong(from, to));
    },
    async makeRoom(bytes) {
      const isMade = await recordings.makeRoom(bytes);
      takeStock();
      return isMade;
    },
    async begin() {
      await refresh();
      if (recordings.keeps) leftId = later(refreshAlone, LEFT_BEHIND * 1000);
    },
    refresh,
    destroy() {
      if (leftId !== null) cancelLater(leftId);
      for (const { timer } of beingMade()) if (timer !== null) cancelLater(timer);
      recordings.destroy();
    },
  };
}
