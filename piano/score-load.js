/**
 * score-load.js: SHEET MUSIC, FETCHED WHEN THE PAGE ALREADY STANDS.
 *
 * What is written (notation.js), where it stands (engraving.js), the shapes of its signs (music-glyphs.js), the sheet
 * (score-layout.js) and the part that draws it (view-score.js) are a fifth of the code of the page. Whoever does not choose
 * sheet music should not wait for them, least of all with a slow connection. So no module that the page begins with imports
 * one of the five: it imports from here, under the same names, what it needs of them.
 *
 * - They are fetched as soon as the start page has been drawn (scoreSoon), whatever has been chosen. A moment later sheet
 *   music is there for the asking, also when the connection has gone by then.
 * - Until it is there the part is shown by the names of its notes (scoreShown), so that nobody waits with the hands on the
 *   keys. Whoever shows something that depends on it listens (onScore) and draws again.
 * - To write a song down takes some tenths of a second on a slow phone. That is done in pieces (scoreReady), so that the page
 *   goes on answering, and the song goes on where one is playing.
 * - Where it could not be fetched the names stay. The start page and the menu say so beside the choice, and a tap on
 *   "Sheet music" there tries again; so does play, now and then. A song that cannot be written down keeps them too.
 */

const AGAIN = 10000; // ms after a failure in which only a tap asks again

/**
 * What the rest of the page calls of the five modules.
 * @typedef {object} ScoreParts
 * @property {typeof import('./score-layout.js').scoreFacts} scoreFacts
 * @property {typeof import('./score-layout.js').prepareFacts} prepareFacts
 * @property {typeof import('./score-layout.js').scoreFor} scoreFor
 * @property {typeof import('./view-score.js').createScore} createScore
 */

// When what has just been drawn is on the screen. (There is no screen where this is tested.)
const painted = () => new Promise((done) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(done, 0));
  else setTimeout(done, 0);
});

// All five are named, so that they come side by side: by itself the browser learns of an import from the file it stands in.
async function fetchParts() {
  const [{ scoreFacts, prepareFacts, scoreFor }, { createScore }] = await Promise.all([
    import('./score-layout.js'), import('./view-score.js'), import('./notation.js'), import('./engraving.js'), import('./music-glyphs.js'),
  ]);
  return { scoreFacts, prepareFacts, scoreFor, createScore };
}

/**
 * Everything this module gives, over any way to fetch the parts.
 * @param {() => Promise<ScoreParts>} fetchThem
 */
export function scoreLoader(fetchThem) {
  let parts = null;
  let attempt = null; // the one under way: Promise<boolean>
  let state = 'coming';
  let asked = false;
  let failedAt = 0;
  const written = new WeakMap(); // chart -> whether the work on it is done
  const never = new WeakSet(); // the charts that cannot be written down
  let early = null; // the chart that was asked about last while nothing could be done yet
  const listeners = new Set();
  const tellAll = () => {
    for (const tell of [...listeners]) tell();
  };

  const settle = (got) => {
    parts = got;
    attempt = null;
    state = got ? 'here' : 'failed';
    if (!got) failedAt = performance.now();
    else if (early) scoreReady(early);
    if (got) early = null;
    tellAll();
    return state === 'here';
  };

  /**
   * Fetches it, unless it is there or on its way; after a failure once more.
   * @returns {Promise<boolean>} whether it is there then
   */
  function loadScore() {
    if (parts) return Promise.resolve(true);
    asked = true;
    state = 'coming';
    attempt = attempt || fetchThem().then(settle, (error) => {
      console.warn('Sheet music could not be fetched.', error);
      return settle(null);
    });
    return attempt;
  }

  /** The same, once, when what has just been drawn is on the screen. */
  function scoreSoon() {
    if (asked) return;
    asked = true;
    painted().then(loadScore);
  }

  /** @returns {'coming' | 'here' | 'failed'} 'coming' also before anybody has asked for it */
  function scoreState() {
    return state;
  }

  /**
   * How the part can be shown now. Asks for sheet music where it has been chosen and nobody has yet, or not for a while.
   * @param {'names' | 'staff'} score  what has been chosen (`settings.score`)
   * @returns {'names' | 'staff'}
   */
  function scoreShown(score) {
    if (score !== 'staff') return 'names';
    if (!asked || (state === 'failed' && performance.now() - failedAt > AGAIN)) loadScore();
    return parts ? 'staff' : 'names';
  }

  function cannotWrite(chart, error) {
    never.add(chart);
    console.warn('This song cannot be shown as sheet music.', error);
  }

  /**
   * Whether a song can be laid out without a wait. If not, the work on it is begun, or as soon as sheet music is there, in
   * pieces between which the page goes on; onScore says when it is done. (scoreFacts can be asked at any time, and does what
   * is left of it there and then.) Not even the first piece holds up what is being drawn now.
   * @param {import('./chart.js').Chart} chart
   * @returns {boolean}
   */
  function scoreReady(chart) {
    if (!parts) {
      early = chart;
      return false;
    }
    if (!written.has(chart)) {
      written.set(chart, false);
      const done = () => {
        written.set(chart, true);
        tellAll();
      };
      painted().then(() => parts.prepareFacts(chart)).then(done, (error) => {
        if (!never.has(chart)) cannotWrite(chart, error);
        done();
      });
    }
    return written.get(chart);
  }

  /**
   * @param {() => void} listener  called when it is there, when it could not be fetched, and when a song is ready
   * @returns {() => void} ends that
   */
  function onScore(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /** score-layout.js scoreFacts; null as long as that is not there, and for a song that cannot be written down.
   * @type {ScoreParts['scoreFacts']} */
  function scoreFacts(chart) {
    if (!parts || !chart || never.has(chart)) return null;
    let facts = null;
    try {
      facts = parts.scoreFacts(chart);
    } catch (error) {
      cannotWrite(chart, error);
    }
    written.set(chart, true);
    return facts || null;
  }

  /** score-layout.js scoreFor; null as long as that is not there. @type {ScoreParts['scoreFor']} */
  const scoreFor = (...given) => (parts ? parts.scoreFor(...given) : null);

  /** view-score.js createScore: can be made at any time, and draws from the first update on for which that is there.
   * @type {ScoreParts['createScore']} */
  function createScore(root, hooks) {
    let part = null;
    return {
      update(seen) {
        if (!part && parts) part = parts.createScore(root, hooks);
        if (part) part.update(seen);
      },
      frame(at) {
        if (part) part.frame(at);
      },
      destroy() {
        if (part) part.destroy();
      },
    };
  }

  return { loadScore, scoreSoon, scoreState, scoreShown, scoreReady, onScore, scoreFacts, scoreFor, createScore };
}

export const {
  loadScore, scoreSoon, scoreState, scoreShown, scoreReady, onScore, scoreFacts, scoreFor, createScore,
} = scoreLoader(fetchParts);
