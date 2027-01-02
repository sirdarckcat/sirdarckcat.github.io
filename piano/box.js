// What the songs (library.js) and the recordings (recordings.js) are kept in, as far as it is the same for both: how a box is
// asked for something without anybody ever hanging on it, and how one is made of the IndexedDB of the browser.
//
// A box is anything with a few asynchronous methods: `open`, which comes before everything else and again after something has
// failed, `list`, what else its owner asks of it, and `close`. Each of them may throw, reject or never answer. An error called
// 'QuotaExceededError' says that there is no room.

/** For how long an answer of a box is waited for, where nothing else is said. */
export const WAIT_SECONDS = 3;

/** The error of a box that has given no answer in time. */
export const LATE = new Error('There was no answer in time.');
const MISSING = new Error('There is nothing to keep anything in.');

const HOLD_BACK = 100; // ms: so long a page that is being left is kept from going, once it has sent something

/**
 * Whether an error says that there is no room.
 * @param {*} error
 * @returns {boolean}
 */
export const isFull = (error) => Boolean(error) && error.name === 'QuotaExceededError';

// Waiting with a limit, over the timers of the page. `within` does some work and never rejects: it resolves with { value }, or
// with { error } where the work throws, rejects or takes longer than `seconds`. `endAll` ends every wait at once, as if its time
// were over, and any that comes later.
function createLimits({ later, cancelLater }) {
  const waits = new Set();
  let ended = false;
  return {
    within(seconds, work) {
      if (ended) return Promise.resolve({ error: LATE });
      return new Promise((resolve) => {
        let timer;
        const end = (result) => {
          cancelLater(timer);
          waits.delete(giveUp);
          resolve(result);
        };
        const giveUp = () => end({ error: LATE });
        // Second by second: when a device has slept meanwhile, only one of them is over at once, and it still hears of what was done.
        const wait = (left) => {
          timer = later(() => (left > 1 ? wait(left - 1) : giveUp()), Math.min(left, 1) * 1000);
        };
        wait(seconds);
        waits.add(giveUp);
        Promise.resolve().then(work).then((value) => end({ value }), (error) => end({ error: error || MISSING }));
      });
    },
    endAll() {
      ended = true;
      for (const giveUp of [...waits]) giveUp();
    },
  };
}

/**
 * Makes what stands between a box and its owner. It asks the box for nothing by itself.
 *
 * @param {object} options
 * @param {object | null} options.box  null where the browser has none
 * @param {(run: () => void, ms: number) => *} options.later  setTimeout
 * @param {(id: *) => void} options.cancelLater  clearTimeout
 * @returns {{
 *   shut: Error | null,
 *   within: (seconds: number, work: () => *) => Promise<{ value: * } | { error: * }>, inTurn: (work: () => *) => Promise<*>,
 *   afresh: (work: () => *) => Promise<*>, anyway: (work: () => *) => Promise<*>,
 *   ask: (work: (box: object) => Promise<*>, seconds?: number) => Promise<{ value: * } | { error: * }>, destroy: () => void }}
 *
 * - `shut` (a getter): why the box is not asked for anything until it is looked into afresh; null where it is.
 * - `within(seconds, work)` does some work that never rejects and has a limit, whatever it is.
 * - `inTurn(work)` does one thing after the other, in the order it was asked for.
 * - `afresh(work)` does the same, but before that it looks once more into a box that is shut.
 * - `anyway(work)` does the same, and in it a box that was shut is asked like any other: for what nobody stands still for.
 * - `ask(work, seconds)` asks the box for something, opening it where it is not open, with one more try.
 * - `destroy()` ends every wait, now and later, and closes the box.
 */
export function createAsker({ box, later, cancelLater }) {
  const { within, endAll } = createLimits({ later, cancelLater });
  let shut = box ? null : MISSING;
  let isOpen = false; // as far as is known
  let turn = Promise.resolve();

  // Opens the box where it is not open, with one more try.
  async function openBox() {
    for (let tries = 0; !isOpen && tries < 2; tries++) {
      const { error = null } = await within(WAIT_SECONDS, () => box.open());
      isOpen = !error;
      shut = error;
    }
  }

  function inTurn(work) {
    const done = turn.then(work);
    turn = done.catch(() => {});
    return done;
  }

  return {
    get shut() {
      return shut;
    },
    within,
    inTurn,
    async afresh(work) {
      if (shut && box) {
        // It is tried aside, so that nothing else has to wait for it.
        const { error } = await within(WAIT_SECONDS, () => box.open().then(() => box.list()));
        isOpen = !error;
        if (isOpen) shut = null;
      }
      return inTurn(work);
    },
    anyway: (work) => inTurn(() => {
      if (box) shut = null;
      return work();
    }),
    // The box may have been closed since the last time (the person has cleared what the browser keeps, another tab has a newer
    // version of the page), so what fails is tried once more after opening it again. There is no use in that where it is full.
    async ask(work, seconds = WAIT_SECONDS) {
      let result = { error: shut };
      for (let tries = 0; !shut && tries < 2; tries++) {
        await openBox();
        result = shut ? { error: shut } : await within(seconds, () => work(box));
        if (!result.error || isFull(result.error)) break;
        isOpen = false;
        if (result.error === LATE) shut = LATE;
      }
      return result;
    },
    destroy() {
      endAll();
      try {
        if (box) box.close();
      } catch {
        // it was gone already
      }
    },
  };
}

function giveUp(transaction) {
  try {
    transaction.abort();
  } catch {
    // it is finished, and only that has not been said yet
  }
}

/**
 * A database of the browser, as a box is made of it.
 *
 * @param {IDBFactory} factory
 * @param {{ name: string, version: number, stores: Record<string, IDBObjectStoreParameters> }} options  `stores`: what is in it
 * @returns {{ open: () => Promise<void>, transact: (mode: IDBTransactionMode, work: (...stores: *) => void) => Promise<*>,
 *   send: (work: (...stores: *) => void) => void, close: () => void }}
 *
 * - `transact(mode, work)` does some work in a transaction of its own. `work` gets the stores in their order, and last a function
 *   that takes the answer. It resolves with that once all is written, and rejects where nothing is.
 * - `send(work)` has something written for a page that is just being left. Such a page hears of nothing any more: a transaction that
 *   has asked for something and waits for the answer comes to nothing. This one asks for nothing. The browser finishes it while the
 *   page is kept from going, which takes a tenth of a second, all of it or nothing, and nobody hears which. Whatever else was under
 *   way is given up, and rejects if the page comes back or runs on for a moment. It throws where there is no connection.
 */
export function createDatabase(factory, { name, version, stores }) {
  let database = null; // the connection in use. One that has been closed fails, and is opened anew
  const names = Object.keys(stores);
  const underWay = new Set(); // the transactions that are not finished
  return {
    open: () => new Promise((resolve, reject) => {
      const request = factory.open(name, version);
      request.onupgradeneeded = () => {
        for (const store of names) request.result.createObjectStore(store, stores[store]);
      };
      request.onerror = (event) => {
        event.preventDefault(); // Firefox tells the whole page of an error that nobody has dealt with
        reject(request.error);
      };
      request.onsuccess = () => {
        database = request.result;
        // Another tab has a newer version of this page, or the person deletes everything: neither must wait for this page.
        database.onversionchange = ({ target }) => target.close();
        resolve();
      };
    }),
    transact: (mode, work) => new Promise((resolve, reject) => {
      // 'strict': it is on the disk and not only on its way there. (Browsers that do not know the word take no notice.)
      const transaction = database.transaction(names, mode, { durability: 'strict' });
      const end = (settle, what) => {
        underWay.delete(transaction);
        settle(what);
      };
      underWay.add(transaction);
      let given;
      transaction.oncomplete = () => end(resolve, given);
      transaction.onabort = () => end(reject, transaction.error || new Error('The database gave up.'));
      work(...names.map((store) => transaction.objectStore(store)), (value) => {
        given = value;
      });
    }),
    send(work) {
      for (const one of underWay) giveUp(one); // they wait for this page, and this one would wait for them
      const transaction = database.transaction(names, 'readwrite', { durability: 'relaxed' }); // which takes the least time
      try {
        work(...names.map((store) => transaction.objectStore(store)));
        transaction.commit();
      } catch (error) {
        transaction.abort();
        throw error;
      }
      // What is not finished when the page is gone comes to nothing after all: Chrome finds out first how much room there is, and has
      // files to write. So the page stays for a moment, which it can only do by being busy.
      const end = performance.now() + HOLD_BACK;
      while (performance.now() < end);
    },
    close() {
      if (database) database.close();
    },
  };
}
