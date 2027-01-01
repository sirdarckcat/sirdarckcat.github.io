// A browser that keeps a page on the device and can install it, as far as offline.js looks at it, for tests without a browser: a
// window and a document that a test puts in the place of the real ones, and the workers, to which happens what the test says.
// (offline.test.mjs does the same with a real browser.)

/**
 * @param {object} [options]
 * @param {object} [options.nav]  what `navigator` has beside the workers, or in their place
 * @param {boolean} [options.framed]
 * @param {boolean} [options.installed]  the page is open as an app
 * @param {boolean} [options.failing]  the browser keeps nothing for it
 * @param {boolean} [options.noStorage]  there is no sessionStorage
 */
export function createFakeDevice({ nav = {}, framed = false, installed = false, failing = false, noStorage = false } = {}) {
  const worker = (state) => Object.assign(new EventTarget(), { state, told: [], postMessage(what) { this.told.push(what); } });
  const registration = Object.assign(new EventTarget(), {
    installing: null,
    waiting: null,
    active: null,
    looks: 0,
    async update() {
      this.looks += 1;
      throw new TypeError('no connection');
    },
  });
  const workers = Object.assign(new EventTarget(), {
    controller: null,
    asked: [],
    async register(...what) {
      this.asked.push(what);
      if (failing) throw new DOMException('no room', 'AbortError');
      return registration;
    },
  });
  const notes = new Map();
  const window = Object.assign(new EventTarget(), {
    navigator: { serviceWorker: workers, storage: { persist: async () => { device.persisted += 1; } }, ...nav },
    matchMedia: (query) => ({ matches: installed && query === '(display-mode: standalone)' }),
    location: { reload: () => { device.loads += 1; } },
    sessionStorage: noStorage ? null : {
      getItem: (key) => notes.get(key) ?? null,
      setItem: (key, value) => notes.set(key, value),
    },
  });
  window.self = window;
  window.top = framed ? {} : window;
  const document = Object.assign(new EventTarget(), { readyState: 'interactive', visibilityState: 'visible' });

  const device = {
    window,
    document,
    workers,
    registration,
    loads: 0, // times the page has been loaded again
    persisted: 0, // times the browser was asked to let nothing go
    /** Lets everything that waits for a promise go on. */
    rest: () => new Promise((resolve) => setImmediate(resolve)),
    async load() {
      window.dispatchEvent(new Event('load'));
      await device.rest();
    },
    /** A release comes: it is fetched, then kept, and in charge at once where nothing was before it. */
    async release() {
      const one = worker('installing');
      registration.installing = one;
      registration.dispatchEvent(new Event('updatefound'));
      await device.rest();
      registration.installing = null;
      if (registration.active) registration.waiting = one;
      else registration.active = workers.controller = one;
      one.state = registration.waiting ? 'installed' : 'activated';
      one.dispatchEvent(new Event('statechange'));
      if (!registration.waiting) workers.dispatchEvent(new Event('controllerchange'));
      return one;
    },
    /** The one that waits takes over, told to by this window or by another. */
    takeOver() {
      const one = registration.waiting;
      registration.active = workers.controller = one;
      registration.waiting = null;
      one.state = 'activated';
      one.dispatchEvent(new Event('statechange'));
      workers.dispatchEvent(new Event('controllerchange'));
    },
    /** The browser would install the page, and says so. `outcome` is what the person answers it, once it is asked. */
    offer(outcome = 'accepted') {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompts: 0, userChoice: Promise.resolve({ outcome }), async prompt() { this.prompts += 1; },
      });
      window.dispatchEvent(event);
      return event;
    },
  };
  return device;
}
