// The page around this one, where it has a say in the microphone.
//
// On claude.ai this page is shown in a frame, and that site asks the person before the browser does. What comes of its question
// is unlike what comes of a browser's:
//   - a yes loads this page again, and the request that brought the question up fails all the same;
//   - whoever is not signed in there is asked to do that first, which leads away from this page and back to it;
//   - a no is kept: from then on a request fails at once and nobody is asked, until the no is taken back in the site's own
//     permissions, which this page can open;
//   - its app for phones, and parts of the one for computers, give no page a microphone, and nobody is asked there either.
// All of them look to a page like a person who said no. `claude.use('permissions')`, which the site puts into every page it
// shows, tells them apart: `state('microphone')` is 'granted', 'prompt', 'denied' or 'unavailable', and `manage()` opens
// the permissions. Anywhere else there is no `claude`: the browser alone asks, and nothing here has a say.

import { describeError } from './mic.js';

/**
 * What the page around this one has to say about the microphone.
 *
 * ''         nothing: only the browser asks
 * 'asks'     it asks the person before the browser does, and loads this page again when the answer is yes
 * 'allowed'  the person has just said yes to it, and the microphone has to be asked for once more
 * 'refused'  it has been told no, and asks nobody any more
 * 'never'    it gives this page no microphone, whatever anybody says
 * @typedef {'' | 'asks' | 'allowed' | 'refused' | 'never'} Say
 */

const SAYS = { prompt: 'asks', denied: 'refused', unavailable: 'never' };
const NOTE = 'piano-follow:v1:asked'; // in sessionStorage, which outlives the new load: the person was being asked before it
const ANSWER_SECONDS = 3; // the page around gets this long to answer, before it is taken to have nothing to say
const PERSON_SECONDS = 0.5; // nobody reads a question and answers it in less: refused sooner is refused unasked

const REFUSED = 'Claude does not let this page use the microphone.';
const NO_TWICE = 'It was told no once, and it does not ask again.';
const NEVER = 'This page listens to your piano, but Claude gives it no microphone here.';

// What to tell the player, as in mic.js, and what this page can do about it: [message, hint, fix].
const ERRORS = {
  'host-refused': [REFUSED, `${NO_TWICE} Open the permissions, switch the microphone on, and come back here.`, 'permissions'],
  'host-refused/by-hand': [
    REFUSED,
    `${NO_TWICE} Open the menu beside the name of this page (\u22ef), then More, then Permissions. Switch the microphone on and ` +
      'come back here.',
  ],
  'host-never': [NEVER, 'In the Claude app it never does. Open this page in your browser, for example Safari or Chrome.'],
  'host-never/open': [
    NEVER,
    'In the Claude app it never does. Open this page in your browser, for example Safari or Chrome. There it can listen.',
    'open',
  ],
  'host-never/copy': [
    NEVER,
    'In the Claude app it never does. Copy the link, paste it into your browser, for example Safari or Chrome, and sign in there. ' +
      'Then this page can listen.',
    'copy',
  ],
  'host-late': [
    'Claude allows the microphone now, but this page has to be loaded again for it.',
    'Reload the page, then turn on the microphone.',
  ],
  'permission-denied/asks': [
    'The microphone was not allowed.',
    'Try again and choose Allow, or sign in if Claude asks for that. The page then starts again.',
  ],
};

/**
 * What to tell the player where the page around this one is behind it that there is no microphone: like describeError of mic.js, and
 * two things more.
 *
 * @param {string} key  'host-refused', 'host-never', 'host-late' or 'permission-denied', with another wording for the same code after a
 *   slash: 'host-refused/by-hand' (its permissions do not open from here), 'host-never/copy' and '/open' (there is a `link`),
 *   'permission-denied/asks' (it has asked)
 * @param {string} [detail]  for a bug report
 * @param {string} [link]  the address at which this page gets a microphone
 * @returns {{ code: string, message: string, hint: string, detail: string, fix: '' | 'permissions' | 'copy' | 'open', link: string }}
 *   `fix`: what this page can do about it at a tap, as in model.js Trouble; `link` is '' where that is not about it
 */
export function hostError(key, detail = '', link = '') {
  const [message, hint, fix = ''] = ERRORS[key];
  return Object.freeze({ code: key.split('/')[0], message, hint, detail, fix, link: fix === 'copy' || fix === 'open' ? link : '' });
}

function safely(read, other) {
  try {
    return read();
  } catch {
    return other;
  }
}

/**
 * @typedef {object} Host
 * @property {boolean} there  there is a page around this one that has a say
 * @property {Say} say
 * @property {Promise<void>} ready  settled as soon as it is known how things stand
 * @property {() => void} asking  to be called right before the microphone is asked for,
 * @property {() => void} answered  and this when it has been given
 * @property {(error: object) => Promise<object>} explain  what to tell the player of an error of mic.js: the same one, or where the
 *   page around has to do with it, another one
 * @property {() => object} never  what to tell the player where `say` is 'never'
 * @property {() => Promise<object | null>} openPermissions  opens them, and waits until they are closed again. Where they do not open:
 *   what to tell the player
 * @property {() => Promise<boolean>} copyLink  puts the address on the clipboard; false where the browser does not let it
 */

/**
 * @param {object} options
 * @param {Window} options.win
 * @param {Document} options.doc  its canonical link, if it has one, is the address at which the page can be opened by itself
 * @param {(run: () => void, ms: number) => *} options.later
 * @param {(timer: *) => void} options.cancelLater
 * @param {() => number} options.now  seconds
 * @param {(say: Say) => void} [options.onChange]
 * @returns {Host}
 */
export function createHost({ win, doc, later, cancelLater, now, onChange = () => {} }) {
  const claude = safely(() => win.claude, null);
  const there = Boolean(claude) && typeof claude.use === 'function';
  const link = safely(() => doc.querySelector('link[rel="canonical"]').href, '') || '';
  // A link to claude.ai leads back into its app: such an address has to be carried to the browser by hand.
  const way = link && (safely(() => new URL(link).hostname === 'claude.ai', true) ? 'copy' : 'open');
  let say = '';
  let stands = ''; // the same in the words of the page around, as it said last
  let asked = { at: -Infinity, stands: '' }; // the last request for the microphone, and how things stood then
  let opens = true; // the permissions do, as far as is known

  const never = (detail) => hostError(way ? `host-never/${way}` : 'host-never', detail, link);

  const note = {
    write: () => safely(() => win.sessionStorage.setItem(NOTE, '1')),
    read: () => Boolean(safely(() => win.sessionStorage.getItem(NOTE), null)),
    drop: () => safely(() => win.sessionStorage.removeItem(NOTE)),
  };

  // Whether this frame has been given the microphone; null where that is not told (Safari and Firefox do not), and where there is
  // no frame.
  const given = () => safely(() => (win.top === win.self ? null : Boolean(doc.featurePolicy.allowsFeature('microphone'))), null);

  function set(next) {
    if (next === say) return;
    say = next;
    onChange(say);
  }

  const inTime = (promise) => new Promise((resolve, reject) => {
    const timer = later(() => reject(new Error('no answer')), ANSWER_SECONDS * 1000);
    Promise.resolve(promise).then(resolve, reject).finally(() => cancelLater(timer));
  });

  // Asks how things stand; '' where there is no answer.
  async function look() {
    try {
      const permissions = await inTime(claude.use('permissions'));
      stands = permissions ? String(await inTime(permissions.state('microphone'))) : '';
    } catch {
      stands = '';
    }
    return stands;
  }

  async function begin() {
    await look();
    const noted = note.read();
    note.drop();
    if (stands === 'granted' || given()) set(noted ? 'allowed' : '');
    else set(SAYS[stands] || '');
  }

  return {
    there,
    get say() {
      return say;
    },
    ready: there ? begin() : Promise.resolve(),
    never: () => never(),

    asking() {
      asked = { at: now(), stands };
      if (!there) return;
      if (say === 'allowed') set('');
      if (stands !== 'granted' && !given()) note.write();
    },

    answered() {
      if (there) note.drop();
    },

    async explain(error) {
      if (!there || !['permission-denied', 'blocked-by-embedder'].includes(error.code)) return error;
      const unasked = now() - asked.at < PERSON_SECONDS;
      await look();
      const { detail } = error;
      // It has been told yes just now, or in another tab: the note stays, for the load that is due.
      if (stands === 'granted' && (asked.stands === 'prompt' || given() === false)) return hostError('host-late', detail);
      note.drop();
      if (stands === 'granted' || given()) return describeError('permission-denied', detail, unasked ? 'unasked' : '');
      // Where it does not say how things stand, a refusal that nobody was asked about, or for want of the frame's leave, is its own.
      if (stands === 'unavailable' || (!SAYS[stands] && (unasked || error.code === 'blocked-by-embedder'))) {
        set('never');
        return never(detail);
      }
      if (stands === 'prompt' && !unasked) {
        set('asks');
        return hostError('permission-denied/asks', detail);
      }
      if (!SAYS[stands]) return error;
      // It was told no; or its question has been closed so often that it has stopped asking for now.
      set('refused');
      return hostError(opens ? 'host-refused' : 'host-refused/by-hand', detail);
    },

    async openPermissions() {
      note.write(); // what is switched on there loads this page again
      try {
        await (await claude.use('permissions')).manage();
      } catch {
        opens = false;
        note.drop();
        return hostError('host-refused/by-hand');
      }
      if (await look() === 'granted') set('allowed');
      else note.drop();
      return null;
    },

    async copyLink() {
      try {
        await win.navigator.clipboard.writeText(link);
        return true;
      } catch {
        return false;
      }
    },
  };
}
