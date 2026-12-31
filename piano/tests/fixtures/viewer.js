// A stand-in for the page on claude.ai that shows an artifact, as far as the microphone goes. It shows a page in a frame and
// comes between that page and the browser's question the way the real one does:
//   - the page has `claude.use('permissions')` with `state`, `request` and `manage`;
//   - as long as the frame has not been given the microphone, getUserMedia() asks here instead of in the browser. A yes loads the page
//     again, now with the microphone, and the call that brought the question up fails all the same, ten seconds later at most;
//   - a no is kept: from then on the call fails at once and nobody is asked. The panel that manage() opens takes it back;
//   - where no page is given the microphone, as in the app for phones, getUserMedia() is the browser's own, which refuses.
// With `says=nothing` it is one that has no word for how things stand, as an old app may be.
//
// Two parts: the outer page as text, for a file the test's server serves (`?page=<address>&stands=<state>`), and the script that
// the frame runs before anything of the page (Playwright: context.addInitScript). The outer page counts what happened in
// `window.seen` { loads, asked, managed }.

/**
 * How things stand with the microphone, in the words of claude.ai.
 * @typedef {'granted' | 'prompt' | 'denied' | 'unavailable'} Stands
 */

export const VIEWER_HTML = `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Viewer</title><meta name="viewport" content="width=device-width">
<style>
body { margin: 0; font: 16px/1.4 sans-serif; }
header { height: 48px; box-sizing: border-box; padding: 8px 16px; }
iframe { display: block; width: 100vw; height: calc(100vh - 48px); border: 0; }
</style>
<header>Piano</header>
<iframe id="frame" sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock"></iframe>
<dialog id="ask">
  <h2>Let this artifact use your microphone?</h2><p>Allowing will reload this artifact.</p>
  <button id="yes">Allow</button> <button id="no">Don\u2019t allow</button> <button id="later">Close</button>
</dialog>
<dialog id="panel"><h2>Permissions</h2><label><input type="checkbox" id="switch"> Microphone</label> <button id="done">Done</button></dialog>
<script>
const at = new URLSearchParams(location.search);
const one = (id) => document.getElementById(id);
const frame = one('frame');
let stands = at.get('stands');
window.seen = { loads: 0, asked: 0, managed: 0 };

function load() {
  seen.loads += 1;
  const given = stands === 'granted';
  frame.allow = 'fullscreen; clipboard-write; autoplay' + (given ? '; microphone' : '');
  frame.src = at.get('page') + '?viewer=' + (given ? 'given' : stands === 'unavailable' ? 'none' : 'asks') + '&tells=' + at.get('tells') + '&says=' + at.get('says');
}

// Brings a dialog up and waits for one of its buttons.
function choice(dialog) {
  dialog.showModal();
  return new Promise((done) => dialog.addEventListener('click', function pick({ target }) {
    if (target.localName !== 'button') return;
    dialog.removeEventListener('click', pick);
    dialog.close();
    done(target.id);
  }));
}

const answers = {
  state: (name) => (name === 'microphone' ? stands : 'unavailable'),
  async request() {
    if (stands === 'prompt') {
      seen.asked += 1;
      const said = await choice(one('ask'));
      if (said === 'yes') setTimeout(load, 300);
      stands = { yes: 'granted', no: 'denied', later: 'prompt' }[said];
    }
    return { microphone: stands };
  },
  async manage() {
    if (at.get('panel') === 'no') throw { code: 'unavailable', message: 'the Permissions panel did not open' };
    seen.managed += 1;
    one('switch').checked = stands === 'granted';
    await choice(one('panel'));
    const now = one('switch').checked ? 'granted' : 'denied';
    if (now !== stands) setTimeout(load, 300);
    stands = now;
    return null;
  },
};

addEventListener('message', async ({ source, data }) => {
  if (source !== frame.contentWindow || !data || !data.viewer) return;
  const back = { answer: data.viewer };
  try {
    back.told = await answers[data.method](...data.args);
  } catch (error) {
    back.failed = error;
  }
  if (source === frame.contentWindow) source.postMessage(back, '*');
});

load();
</script>
</html>`;

/** What the viewer runs in the frame before the page. In any other window it does nothing. */
export function viewerRuntime() {
  if (window === window.top) return;
  const given = new URLSearchParams(window.location.search).get('viewer');
  if (!given) return;
  // Safari and Firefox do not say what a frame may do.
  if (window.location.search.includes('tells=no')) Object.defineProperty(Document.prototype, 'featurePolicy', { configurable: true, value: undefined });
  const waiting = new Map();
  let count = 0;
  const call = (method, ...args) => new Promise((resolve, reject) => {
    count += 1;
    waiting.set(count, { resolve, reject });
    window.parent.postMessage({ viewer: count, method, args }, '*');
  });
  window.addEventListener('message', ({ source, data }) => {
    if (source !== window.parent || !data || !waiting.has(data.answer)) return;
    const { resolve, reject } = waiting.get(data.answer);
    waiting.delete(data.answer);
    if (data.failed) reject(data.failed);
    else resolve(data.told);
  });
  const permissions = { state: (name) => call('state', name), request: (names) => call('request', names), manage: () => call('manage') };
  const isMute = window.location.search.includes('says=nothing');
  window.claude = { use: async (name) => (name === 'permissions' && !isMute ? permissions : null) };
  if (given !== 'asks') return;
  navigator.mediaDevices.getUserMedia = async () => {
    const { microphone } = await permissions.request(['microphone']);
    if (microphone === 'granted') await new Promise((done) => setTimeout(done, 10000));
    throw new DOMException('The viewer has not allowed this artifact to use this device.', 'NotAllowedError');
  };
}
