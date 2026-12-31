// The frame claude.ai shows this page in, as far as host.js looks at it, for tests without a browser: a window and a document that a
// test puts in the place of the real ones, and what the site says, which the test changes as it goes on. (viewer.js is the same for
// a real browser.)

/**
 * @param {object} [options]  what it begins with; all of it is on the object returned, and can be changed there
 * @param {string} [options.stands]  what `state('microphone')` says: 'granted', 'prompt', 'denied' or 'unavailable'
 * @param {boolean | null} [options.given]  what the browser says of this frame; null in one that does not tell
 * @param {'speaks' | 'fails' | 'silent' | 'mute'} [options.voice]  how the site answers: it does, with an error, never, or it has no
 *   permissions to speak of
 * @param {string} [options.link]  the canonical link of the document
 * @param {Map<string, string> | null} [options.session]  what is in sessionStorage; handed on to the next load by the test. null: it throws
 * @param {(() => void) | null} [options.panel]  what the person does in the permissions, once they are open; null: they do not open
 * @param {boolean} [options.clipboard]  whether the clipboard takes anything
 * @param {boolean} [options.framed]
 */
export function createFakeClaude(options = {}) {
  const claude = {
    stands: 'prompt', given: false, voice: 'speaks', link: '', session: new Map(), panel: () => {}, clipboard: true, framed: true,
    asked: [], // every permission whose state was asked for
    opened: 0, // times the permissions were opened
    copied: [],
    ...options,
  };
  const answer = (value) => {
    if (claude.voice === 'silent') return new Promise(() => {});
    if (claude.voice === 'fails') return Promise.reject(new Error('the site is not well'));
    return Promise.resolve(value());
  };
  const permissions = {
    state: (name) => answer(() => {
      claude.asked.push(name);
      return name === 'microphone' ? claude.stands : 'unavailable';
    }),
    async manage() {
      claude.opened += 1;
      if (!claude.panel) throw Object.assign(new Error('the Permissions panel did not open'), { code: 'unavailable' });
      claude.panel();
      return null;
    },
  };
  const window = {
    claude: { use: (name) => (claude.voice === 'mute' ? Promise.resolve(null) : answer(() => (name === 'permissions' ? permissions : null))) },
    get top() {
      return claude.framed ? {} : window;
    },
    get self() {
      return window;
    },
    get sessionStorage() {
      if (!claude.session) throw new Error('no storage in this frame');
      return {
        getItem: (key) => (claude.session.has(key) ? claude.session.get(key) : null),
        setItem: (key, value) => claude.session.set(key, String(value)),
        removeItem: (key) => claude.session.delete(key),
      };
    },
    navigator: {
      clipboard: {
        async writeText(text) {
          if (!claude.clipboard) throw Object.assign(new Error('Write permission denied.'), { name: 'NotAllowedError' });
          claude.copied.push(text);
        },
      },
    },
  };
  const document = {
    querySelector: (selector) => (selector === 'link[rel="canonical"]' && claude.link ? { href: claude.link } : null),
    get featurePolicy() {
      return claude.given === null ? undefined : { allowsFeature: (feature) => (feature === 'microphone' ? claude.given : false) };
    },
  };
  return Object.assign(claude, { window, document });
}
