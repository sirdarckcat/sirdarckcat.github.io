// The page as an app of the device: it opens without a connection, and it can be installed.
//
// What keeps its files is a worker of the browser's (sw.js); here it is started, and here the page hears from it. From the second
// visit on the page comes from the device, and a new release reaches it in two steps: whenever the page is loaded the browser
// looks for one, which the worker then fetches beside the page that is open, and the next load shows it. Where nobody has
// pressed anything yet that load can follow at once (`take`): the page looks as it did, and is the new one.
//
// Only a page with a window of its own is kept. Inside Claude, or in the frame of any other page, there is nothing to install.

const NOTE = 'piano-follow:v1:renewed'; // in sessionStorage: this window has been loaded again by itself
const LOOK_MINUTES = 5; // an installed app is seldom loaded: a new release is also looked for when somebody comes back to it,
// this long after the last time

function safely(read, other) {
  try {
    return read();
  } catch {
    return other;
  }
}

/**
 * @typedef {object} Offline
 * @property {import('./model.js').AsApp} state  how things stand, a new object whenever that has changed
 * @property {(asked?: boolean) => void} take  loads the page again, and with it the new release. By itself a window does that
 *   only once: were the server to give out two releases by turns, the page would never come to rest. `asked`: the person wants it
 * @property {() => Promise<void>} install  brings up the browser's question. Straight from a tap
 * @property {() => void} destroy
 */

/**
 * @param {object} options
 * @param {Window} options.win
 * @param {Document} options.doc
 * @param {() => number} options.date  milliseconds since 1970
 * @param {boolean} [options.isGuest]  the page is part of another one (host.js)
 * @param {() => void} [options.onChange]  `state` has changed
 * @returns {Offline}
 */
export function createOffline({ win, doc, date, isGuest = false, onChange = () => {} }) {
  const nav = safely(() => win.navigator) || {};
  const isOwn = !isGuest && safely(() => win.top === win.self, false);
  // Missing in a private window of some browsers, in the browser inside another app, and without https; a sandboxed frame throws.
  const workers = (isOwn && safely(() => nav.serviceWorker, null)) || null;
  const isInstalled = safely(() => nav.standalone === true || win.matchMedia('(display-mode: standalone)').matches, false);
  // Safari on an iPhone or iPad asks nothing and says nothing: the person finds it in a menu. (On a Mac it has no `standalone`.)
  const byHand = Boolean(workers) && nav.standalone === false && nav.maxTouchPoints > 1;

  let registration = null;
  let question = null; // the browser's own, whether to install: it is held back until somebody asks for it
  let isKept = Boolean(workers && workers.controller); // this page has come from the device, or would the next time
  let isOld = false; // another window has taken the new release, and this page is still the one before
  let isTaking = false;
  let looked = 0;
  let state = Object.freeze({ kept: false, install: byHand ? 'by-hand' : '', update: false });

  const ends = [];
  function listen(target, type, run) {
    target.addEventListener(type, run);
    ends.push(() => target.removeEventListener(type, run));
  }

  function look() {
    const active = Boolean(registration && registration.active);
    const next = {
      kept: active,
      install: question ? 'ask' : byHand ? 'by-hand' : '',
      update: isOld || (active && Boolean(registration.waiting)),
    };
    if (Object.keys(next).every((key) => next[key] === state[key])) return;
    state = Object.freeze(next);
    onChange();
  }

  async function begin() {
    looked = date(); // the browser does, when a page is loaded
    try {
      registration = await workers.register(new URL('./sw.js', import.meta.url).href, { updateViaCache: 'none' });
      const follow = () => {
        if (registration.installing) listen(registration.installing, 'statechange', look);
        look();
      };
      listen(registration, 'updatefound', follow);
      follow();
    } catch {
      return; // the browser keeps nothing for this page: it goes on as one that needs its connection
    }
    // What the person has opened is to stay as well. Asked for an app that is installed no browser brings up a question for this.
    if (isInstalled) safely(() => nav.storage.persist().catch(() => {}));
  }

  function onController() {
    if (isTaking) {
      win.location.reload();
      return;
    }
    isOld = isOld || isKept;
    isKept = true;
    look();
  }

  function onVisible() {
    if (doc.visibilityState !== 'visible' || !registration || date() - looked < LOOK_MINUTES * 60000) return;
    looked = date();
    registration.update().catch(() => {}); // no connection
  }

  function ask(event) {
    event.preventDefault(); // or the browser lays a bar over the page, while somebody plays perhaps
    question = event;
    look();
  }

  function onInstalled() {
    question = null;
    look();
  }

  if (workers) {
    listen(win, 'beforeinstallprompt', ask);
    listen(win, 'appinstalled', onInstalled);
    listen(workers, 'controllerchange', onController);
    listen(doc, 'visibilitychange', onVisible);
    // Not before the page is whole: it has the connection to itself until then.
    if (doc.readyState === 'complete') begin();
    else listen(win, 'load', begin);
  }

  const isNoted = () => safely(() => {
    if (win.sessionStorage.getItem(NOTE)) return true;
    win.sessionStorage.setItem(NOTE, '1');
    return false;
  }, true);

  return {
    get state() {
      return state;
    },
    take(asked = false) {
      if (!state.update || (!asked && isNoted())) return;
      isTaking = true;
      if (registration.waiting) registration.waiting.postMessage('take over');
      else win.location.reload();
    },
    async install() {
      const asked = question;
      if (!asked) return;
      try {
        await asked.prompt();
        await asked.userChoice;
      } catch {
        // it has been asked already
      }
      if (question === asked) question = null; // it can be asked once; the browser sends another where the answer was no
      look();
    },
    destroy() {
      for (const end of ends) end();
    },
  };
}
