// view.js: the view. It draws a Model and reports what the person does as actions; it never decides anything. Model
// and actions are described in model.js.
//
//   controller --render(model)--> here --update({ model, layout, display, letters })--> the parts
//   controller <--onAction(action)-- here <--onAction(action)-- the parts
//
// What is done here and nowhere else:
// - the theme (the data-theme attribute of the document element, and the colour of the browser's own bar);
// - the Layout (view-layout.js layoutFor, from the size of the root element, the facts of the chart, the names of the
//   notes, the mode and the way the part is shown) and the Display (view-data.js buildDisplay), each made once and handed
//   on until what it was made from changes;
// - the place of every part: each part's root element is put at its rectangle of the Layout, and the Layout's
//   sizes are set as custom properties for the CSS to read (no layout by media query anywhere);
// - which screen shows, its name in the title of the document, and the focus of someone who works by keyboard, which
//   goes with the place where Pause and the big button take turns, and where the answers to an offer stand for a while;
// - which of two parts shows the music, the strip or the sheet: the one the Layout has a place for. The other is hidden and
//   handed nothing, and when it is wanted again it comes up where play is. What the sheet needs comes when the page already
//   stands, and then the song has to be written down (score-load.js): until both are done the strip stands in for it, and
//   where there can be no sheet the start page and the menu are told why;
// - whether the words of the song stand under it: where they are wanted, somebody sings in the section or the bars that are
//   practised, and the Layout has a band for them;
// - a replay (`model.replay`), which is the practice screen as it was then: with the input it was played on, whatever listens
//   now, under a name of its own, and with Escape and the system's Back as ways out of it;
// - the sheet over it, which is the menu or the songs it leads to: the scrim, the focus going in and coming back, Tab kept
//   inside, Escape and the system's Back, the rest of the page made inert. Going from one to the other the sheet stays open;
// - files dropped on the page, which are opened like those that were chosen among the songs;
// - the keyboard: Space, the arrows and page keys (a page-turner pedal sends those), Escape, and the letter rows
//   that play the piano while the screen keys are the input;
// - focus given back to the page after a tap, so that Space never presses the button that was tapped last;
// - taps: those that were meant for what stood under the finger a moment ago are dropped, among them the second half of a
//   double tap on Pause (a calm second tap goes on), and they strike no key of a piano that has come up there; a second
//   finger's tap on a button, of which browsers make no click, is given its click;
// - the passing notice: over the screen, or in the sheet that is open over that, never in both. It is announced politely, but for
//   the practice screen, where the message line is the one thing that speaks.
//
// The parts (view-strip.js, view-score.js, view-lyrics.js, view-keys.js, view-sign.js, view-pages.js, view-menu.js,
// view-songs.js, view-takes.js) draw everything else, each inside its own root and knowing nothing of the others. Their contracts
// are the headers of those files.

import { isSungIn } from './lyric-rows.js';
import { createScore, onScore, scoreFacts, scoreFor, scoreReady, scoreShown, scoreState } from './score-load.js';
import { buildDisplay, chartFacts, displayKey, letterKeys, letterStarts, LETTER_SHIFT_MAX } from './view-data.js';
import { measureLettering, textHtml } from './view-glyphs.js';
import { createKeys } from './view-keys.js';
import { layoutFor, layoutProperties, MIN_SIDE } from './view-layout.js';
import { createLyrics } from './view-lyrics.js';
import { createMenu } from './view-menu.js';
import { captionEm, createPages, linesOf } from './view-pages.js';
import { createSign, mainButton } from './view-sign.js';
import { createDrop, createSongs } from './view-songs.js';
import { createTakesSheet } from './view-takes.js';
import { createStrip, wasMoved } from './view-strip.js';
import { SCORE_FULL, SCORE_LOST, SCORE_NEVER, SCORE_TURN } from './view-text.js';

const FORWARD_KEYS = ['ArrowRight', 'ArrowDown', 'PageDown'];
const BACK_KEYS = ['ArrowLeft', 'ArrowUp', 'PageUp'];
const LETTER_VELOCITY = 0.8; // a computer key cannot say how hard it was struck
const LETTER_SHIFTS = { Minus: -1, Equal: 1 }; // the two keys right of the 0 move the letter rows by an octave
const STILL_PLAYING = 500; // ms after the practice screen is left in which a tap was meant for a key, or for "I played it"
const SETTLE = 400; // ms after other controls have come up in which a tap was still meant for those before
const SAME_PLACE = 48; // px: the two taps of a double tap lie nearer together than this
const SECOND_TAP = 350; // ms after its first press in which a double tap brings its second; a calm next tap comes later
const UNSEEN = 150; // ms after a button has come to say something else in which nobody can have read it
const LONGEST_TAP = 2000; // ms: the browser makes no click of a finger that stays on the glass longer than this
const SUMMARY_KEYS = 1000; // ms the summary has to show before a key or a pedal leaves it
// What a passing notice takes beside its words and over and under them, px, and the height of a line in sizes of its type
// (style.css .view-notice, .txt).
const NOTICE_SIDES = 2 * (14 + 3);
const NOTICE_EDGES = 2 * 3;
const NOTICE_LINE = 1.16;
const FIELDS = 'input, select, textarea, [contenteditable=""], [contenteditable="true"]';
const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * What every part's `update` is handed, a new object on every render.
 * @typedef {object} PartState
 * @property {import('./model.js').Model} model  exactly as the controller made it; never changed here. In a replay the parts of
 *   the practice screen have another one with the input of then (asPlayed), and the sheets the Model itself
 * @property {import('./view-layout.js').Layout} layout  the same object until the size of the view, the facts of the
 *   chart, what the notes are called, the mode, the way the part is shown or whether anybody sings in the stretch change
 *   (compare by identity)
 * @property {object | null} display  view-data.js buildDisplay(model.chart, layout, { names, chordNames }), both as in
 *   `model.settings`: the same object until the chart, the key windows or one of the two change; null while there is no
 *   chart ('loading', 'empty')
 * @property {{ shift: number, low: number, high: number, byCode: Map<string, number>, byMidi: Map<number, string> } | null} letters
 *   view-data.js letterKeys while the screen keys are the input (`model.input.source === 'keys'`) and once a key of
 *   the letter rows has been pressed, so that the keys can carry the letters that play them; null before that, with any
 *   other input and in a replay. The menu, which explains the rows, is always told them. A new object when the rows have moved.
 * @property {string} lack  why the names of the notes are shown though sheet music has been chosen, for the pages and the menu:
 *   a sentence of view-text.js, '' where it is shown or on its way
 */

// What the practice screen is drawn for: in a replay what was played on then, which was heard. Nothing that the present input is, or
// has to complain of, is any matter there.
const sourceOf = ({ replay, input }) => (replay ? replay.input : input.source);
const asPlayed = (model) => (model.replay ? {
  ...model,
  input: { source: sourceOf(model), status: 'listening', warnings: [], device: '', midiAvailable: model.input.midiAvailable },
} : model);

/**
 * Makes the view inside `root` (model.js View). The root element is emptied, gets the class `view`, and
 * should fill what it stands in (index.html puts it over the whole window; tests/views.html in a box of a given
 * size): its own width and height are the size everything is laid out for. Under 320 px either way the view is
 * laid out for 320 and drawn smaller.
 *
 * Nothing is asked of the browser that a sandboxed frame may refuse: no storage, no MIDI, no wake lock, no
 * network. What it may use where it can: ResizeObserver (the window's resize event otherwise), the browser's list of
 * what is printed on the keys (the keys say it themselves otherwise), and, where the page is the whole window, an entry
 * in the history while the menu, the songs or a replay are open, so that the system's Back closes them.
 *
 * @param {HTMLElement} root  an element in a document
 * @param {{ onAction: (action: import('./model.js').Action) => void }} hooks  the actions come from the parts and from
 *   the keyboard. On the practice screen Space sends `{ type: 'pause' }`; ArrowRight, ArrowDown and PageDown
 *   `{ type: 'forward' }`; ArrowLeft, ArrowUp and PageUp `{ type: 'back' }`. On the summary Space and the forward keys
 *   send `{ type: 'main' }` and the back keys `{ type: 'again' }`, once it has shown for a second. Escape and a tap
 *   beside the menu or the songs send `{ type: 'menu', open: false }`, and Escape in a replay without them
 *   `{ type: 'replay', open: false }`. Files let go over the page open the songs, where what
 *   comes of them is not said already, and are sent as `{ type: 'import', files }`. While `model.input.source` is 'keys' the
 *   letter rows send `{ type: 'key', midi, down, velocity }` on the practice screen, but not in a replay; they lie where the hands
 *   of the section play (view-data.js letterStarts), and the two keys right of the 0 move them by an octave. No shortcut is taken
 *   while the menu is open (but Escape), while a text field or a select has focus, with Ctrl, Alt or Meta held, or from a key
 *   that repeats. Space and Enter are left to a button only when it was reached with Tab.
 * @returns {{ render: (model: import('./model.js').Model) => void, frame: (time: { songTime: number }) => void,
 *   heard: (event: { level: number, notes: Array<{ midi: number, strength: number }> }) => void,
 *   layout: () => (object | null), destroy: () => void }}
 *   `render(model)`: synchronous; when it returns the document shows the Model. Cheap when little changed: the
 *   Layout and the Display are kept, and the parts compare by identity and by `practice.revision`. One thing may come
 *   later: the sheet, where it is asked for before it has been loaded or a song has been written down (`layout().score` says
 *   whether it is there). Where a sheet is there already, and other hands or another key are chosen in the menu over it, the
 *   whole practice screen behind the menu follows that moment later.
 *   `frame({ songTime })`: on every animation frame while the song moves by the clock; goes to the strip only, or to
 *   the sheet where that shows, and to the words under it.
 *   `heard({ level, notes })`: on every `hear` event; goes to the keyboards and the sign on the practice screen
 *   and to the pages on the others.
 *   `layout()`: measures the root again and, if its size changed, lays out and draws again (the view also does
 *   this itself when the root or the window is resized). Returns the Layout now in force (view-layout.js), the
 *   very object the parts were given, or null before the first render: for tests and for whoever wants to look.
 *   A part that throws is reported once on the console and left as it was; the other parts are still drawn.
 *   `destroy()`: removes every listener and everything it put into the document.
 */
export function createView(root, { onAction }) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const html = doc.documentElement;

  const make = (parent, tag, cls) => {
    const el = doc.createElement(tag);
    el.className = cls;
    parent.append(el);
    return el;
  };

  // ---------------------------------------------------------------- the skeleton

  root.replaceChildren();
  root.classList.add('view');
  // Everything stands on the stage, which has the size the Layout was made for.
  const stage = make(root, 'div', 'view-stage');
  const practiceEl = make(stage, 'div', 'view-screen view-practice');
  practiceEl.setAttribute('role', 'region');
  practiceEl.setAttribute('aria-label', 'Practice');
  practiceEl.tabIndex = -1;
  // First in the document, though they stand last: Tab comes to them before the ten sections of the place line.
  const controlsEl = make(practiceEl, 'div', 'part part-sign part-sign-controls');
  const placeEl = make(practiceEl, 'div', 'part part-sign part-sign-place');
  const stripEl = make(practiceEl, 'div', 'part part-strip');
  const scoreEl = make(practiceEl, 'div', 'part part-score');
  scoreEl.hidden = true;
  const lyricsEl = make(practiceEl, 'div', 'part part-lyrics');
  lyricsEl.hidden = true;
  // The count-in belongs to the sign and has a block of its own (the Layout's `count`) in the sign's place, which
  // reaches farther up where the sign is one low line. It is shown only while a count lasts.
  const countEl = make(practiceEl, 'div', 'part part-sign part-sign-count');
  countEl.hidden = true;
  const keysEl = make(practiceEl, 'div', 'part part-keys');
  const signEl = make(practiceEl, 'div', 'part part-sign part-sign-line');
  const pagesEl = make(stage, 'div', 'view-screen part-pages');
  const noticeEl = make(stage, 'div', 'part view-notice');
  const noticeText = make(noticeEl, 'span', 'txt');
  const menuEl = make(stage, 'div', 'view-menu');
  const scrimEl = make(menuEl, 'div', 'view-menu-scrim');
  // Two sheets in one place, of which one shows: the menu, and the songs, which are made like it.
  const makeSheet = (cls, name) => {
    const el = make(menuEl, 'div', `part part-menu ${cls}view-menu-sheet`);
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', name);
    el.tabIndex = -1;
    return el;
  };
  const sheets = {
    menu: makeSheet('', 'Menu'), songs: makeSheet('part-songs ', 'Songs'), takes: makeSheet('part-songs part-takes ', 'Recordings'),
  };
  const dropEl = make(stage, 'div', 'view-drop');
  dropEl.hidden = true;
  practiceEl.hidden = true;
  pagesEl.hidden = true;
  menuEl.hidden = true;

  let destroyed = false;
  const send = (action) => {
    if (!destroyed) onAction(action);
  };

  const parts = {
    strip: createStrip(stripEl, { onAction: send }),
    score: createScore(scoreEl, { onAction: send }),
    lyrics: createLyrics(lyricsEl),
    keys: createKeys(keysEl, { onAction: send }),
    sign: createSign({ place: placeEl, sign: signEl, controls: controlsEl, count: countEl }, { onAction: send }),
    pages: createPages(pagesEl, { onAction: send }),
    menu: createMenu(sheets.menu, { onAction: send }),
    songs: createSongs(sheets.songs, {
      onAction: send,
      onTurn() {
        change = changed();
      },
    }),
    takes: createTakesSheet(sheets.takes, {
      onAction: send,
      onTurn() {
        change = changed();
      },
    }),
  };
  const pauseButton = controlsEl.querySelector('.sg-pause');
  const mainButtonEl = controlsEl.querySelector('.sg-main');
  const answerEl = controlsEl.querySelector('.sg-answer'); // the first of two, which come and go together
  // A part that fails must not take the rest of the screen with it: what it threw is reported once, and the
  // other parts are still drawn. A method a part does not have (frame, heard) is simply not called.
  const reported = new Set();
  const call = (name, method, argument) => {
    const part = parts[name];
    if (typeof part[method] !== 'function') return;
    try {
      part[method](argument);
    } catch (error) {
      const key = `${name}.${method}`;
      if (reported.has(key)) return;
      reported.add(key);
      if (win && win.console) win.console.error(`[view] ${key}() failed:`, error);
    }
  };

  // ---------------------------------------------------------------- state

  let model = null;
  let size = null; // { w, h, k }: what the Layout is made for, and how much smaller it is drawn
  let lettered = false;
  let themeSet = null;
  const barColors = new Map(); // each <meta name="theme-color"> of the page -> the colour it came with
  let factsChart; // the chart `facts` was read from
  let facts = null;
  let layout = null;
  // The Layout with the strip and the one with a sheet, with what each was made from: { key, music, asked, layout }. One of
  // them is in use. The other is there where it has been asked, on a page, whether a sheet would have room.
  const made = { names: null, staff: null };
  let display = null;
  let displayChart = null;
  let displayFor = '';
  let shown = 'strip'; // or 'score': the part the music is in
  let placed = null; // `model.practice` of the render before
  let clock = null; // the last frame's time, until play is put elsewhere
  let screen = '';
  let inReplay = false; // the practice screen shows what was played then
  let menuOpen = false;
  let sheetEl = sheets.menu; // the sheet that is open, or was last
  let opener = null; // what had focus when it opened
  let byKeyboard = false; // focus is being moved with Tab: a focused button was reached, not tapped
  const titled = doc.title;
  let shownAt = 0; // when the screen that shows came up, on the clock of events (ms), as every time here
  let press = null; // the last press of a finger or the mouse, until something else is used: { at, x, y, onKeys }
  let second = null; // a button another finger went down on while the first was still on the glass: { id, button }
  let change = null; // when other controls last came up under the fingers: { at, until, by } (changed)
  let turn = null; // the same for the big button, which means now this and now that, and for Pause beside it,
  let turning = ''; // or for all but Menu where the answers to an offer have come or gone: which buttons that are
  let unread = 0; // until when, after that, one that is pressed by keyboard was meant for what stood there before
  let meaning = ''; // what it says
  let lent = false; // it has the focus that was Pause's (passFocus)
  let noticeId = null;
  let unseen = null; // what was heard last while the practice screen was not showing
  let rows = null; // where the letter rows lie: { chart, section, starts }
  let letterShift = 0;
  let letters = null; // view-data.js letterKeys of all that
  let lettersUsed = false; // a key of the letter rows has been pressed
  let printed = new Map(); // code of a computer key -> what is printed on it, as far as that is known
  const lettersDown = new Map(); // computer key -> the piano key it holds down

  // ---------------------------------------------------------------- size, layout, display

  // Reads the size of the root from the document. Only here, never on a step.
  function measure() {
    let w = root.clientWidth;
    let h = root.clientHeight;
    if (!(w > 0) || !(h > 0)) {
      w = (win && win.innerWidth) || MIN_SIDE;
      h = (win && win.innerHeight) || MIN_SIDE;
    }
    // A window smaller than the smallest the Layout answers for is laid out at that size and drawn smaller.
    const k = Math.min(1, w / MIN_SIDE, h / MIN_SIDE);
    const next = { w: Math.max(MIN_SIDE, Math.floor(w / k)), h: Math.max(MIN_SIDE, Math.floor(h / k)), k };
    if (size && size.w === next.w && size.h === next.h && size.k === next.k) return false;
    size = next;
    return true;
  }

  const put = (el, rect) => {
    el.style.setProperty('--x', `${rect.x}px`);
    el.style.setProperty('--y', `${rect.y}px`);
    el.style.setProperty('--w', `${rect.w}px`);
    el.style.setProperty('--h', `${rect.h}px`);
  };

  // Over the place line on the practice screen; on a page over the heading, up to the first button beside it. Over the strip it
  // grows down from there, over the rail. What stands under the place line of a sheet is read, and so is the page that has
  // come up with a new song: there it says no more than has room over that, all of it or its short words.
  function placeNotice(notice) {
    const onPage = practiceEl.hidden;
    const beside = onPage ? pagesEl.querySelector('.pg-songs, .pg-menu, .pg-names') : null;
    const { band } = layout.page;
    const place = onPage ? { x: 0, y: 0, w: beside ? beside.offsetLeft : layout.width, h: band } : layout.notice;
    put(noticeEl, place);
    let words = notice.text;
    let size = 0;
    if (onPage || layout.score) {
      const { text } = layout.type;
      const room = place.w - NOTICE_SIDES;
      const lines = Math.floor(((onPage ? band : layout.score.y) - place.y - NOTICE_EDGES) / (text * NOTICE_LINE));
      // (A face may be a little wider than linesOf takes it to be.)
      if (lines > 1 && linesOf(words, room * 0.92, text) > lines) words = notice.short;
      if (lines < 2) {
        if (captionEm(words) * text > room) words = notice.short;
        size = Math.min(text, Math.floor(room / captionEm(words)));
      }
    }
    noticeText.innerHTML = textHtml(words);
    noticeText.style.cssText = size ? `font-size:${size}px;white-space:nowrap` : '';
  }

  function applyLayout() {
    stage.style.width = `${layout.width}px`;
    stage.style.height = `${layout.height}px`;
    stage.style.transform = size.k < 1 ? `scale(${size.k})` : '';
    for (const [name, value] of Object.entries(layoutProperties(layout))) stage.style.setProperty(name, value);
    put(placeEl, layout.place);
    if (layout.score) put(scoreEl, layout.score);
    else put(stripEl, layout.strip);
    if (layout.lyrics) put(lyricsEl, layout.lyrics);
    put(countEl, layout.count);
    put(keysEl, layout.hands);
    keysEl.hidden = !layout.panels.length;
    put(signEl, layout.sign);
    put(controlsEl, layout.controls);
    for (const el of Object.values(sheets)) put(el, layout.menu);
    root.dataset.arrangement = layout.arrangement;
    root.dataset.controls = layout.controlsAt;
    root.dataset.sign = layout.signAt;
  }

  // ---------------------------------------------------------------- the menu and the songs

  const setInert = (el, on) => {
    el.inert = on;
    if (on) el.setAttribute('aria-hidden', 'true');
    else el.removeAttribute('aria-hidden');
  };

  // What lies over the page: a sheet, a replay, or a sheet over a replay. Escape and the system's Back take away what is on top.
  const isOver = () => menuOpen || Boolean(model && model.replay);
  const closeTop = () => send(menuOpen ? { type: 'menu', open: false } : { type: 'replay', open: false });

  // The system's Back does that instead of leaving the page: while anything is open the page has an entry more in the
  // history, one for all of it. Not in a frame, whose history is that of the page around it.
  const past = win && win.top === win ? win.history : null;
  const inMenu = (state) => Boolean(state && state.menu);
  let leaving = false; // nothing is open any more and the entry is on its way out, for which the browser takes a moment
  function holdBack(open) {
    if (!past || leaving) return;
    try {
      if (open && !inMenu(past.state)) {
        past.pushState({ menu: true }, '');
      } else if (!open && inMenu(past.state)) {
        past.back();
        leaving = true;
      }
    } catch {
      // No history can be written here: Back does what it always does.
    }
  }

  function onPopState(event) {
    const own = leaving;
    leaving = false;
    if (own) {
      holdBack(isOver()); // something may have been opened again meanwhile
    } else if (isOver() && !inMenu(event.state)) {
      closeTop();
      holdBack(isOver()); // a replay is still there under the sheet that has gone
    }
  }

  // Someone who works by keyboard goes on at the top of what has come up: the heading of a page, or practice as a whole.
  function focusScreen() {
    const target = practiceEl.hidden ? pagesEl.querySelector('h1') : practiceEl;
    if (target) target.focus({ preventScroll: true });
  }

  // Called after the part in the sheet has drawn, so that what is to get the focus exists. `at`: the sheet to be open, or
  // nothing.
  function showMenu(at) {
    const open = Boolean(at);
    if (open === menuOpen && (!open || sheets[at] === sheetEl)) return;
    const from = menuOpen ? sheetEl : null;
    menuOpen = open;
    change = changed();
    if (open) {
      if (!from) {
        const active = doc.activeElement;
        opener = active && active !== doc.body && root.contains(active) ? active : null;
      }
      sheetEl = sheets[at];
      for (const el of Object.values(sheets)) el.hidden = el !== sheetEl;
      menuEl.hidden = false;
      setInert(practiceEl, true);
      setInert(pagesEl, true);
      // From the keyboard the focus goes to the sheet's first control, or to the row that led to the other sheet, from where
      // one has come back; after a tap to the sheet itself, so that a key pressed next presses nothing.
      const led = ['songs', 'takes'].find((name) => from === sheets[name]);
      const start = led ? `[data-id="${led}"]` : '[data-focus-first]';
      const first = byKeyboard ? sheetEl.querySelector(start) : null;
      (first || sheetEl).focus({ preventScroll: true });
    } else {
      menuEl.hidden = true;
      setInert(practiceEl, false);
      setInert(pagesEl, false);
      const back = opener;
      opener = null;
      if (!byKeyboard) return;
      if (back) back.focus({ preventScroll: true });
      if (!back || doc.activeElement !== back) focusScreen(); // it is gone, or on a screen that no longer shows
    }
  }

  function keepTabInside(event) {
    const items = [...sheetEl.querySelectorAll(FOCUSABLE)].filter((el) => !el.disabled && el.getClientRects().length > 0);
    const active = doc.activeElement;
    const inside = sheetEl.contains(active) && active !== sheetEl;
    if (!items.length) {
      event.preventDefault();
      sheetEl.focus({ preventScroll: true });
    } else if (event.shiftKey && (!inside || active === items[0])) {
      event.preventDefault();
      items[items.length - 1].focus();
    } else if (!event.shiftKey && (!inside || active === items[items.length - 1])) {
      event.preventDefault();
      items[0].focus();
    }
  }

  // Pressed, Pause gives its place to the big button, and gets it back when play goes on. The focus goes with the place:
  // the same key pauses and goes on, as the same finger does. An offer takes it to its first answer, and leaves it to the big
  // button. `focused`: what had it before they were drawn.
  function passFocus(focused) {
    if (focused && focused.hidden && (!answerEl.hidden || focused.matches('.sg-answer'))) {
      (answerEl.hidden ? mainButtonEl : answerEl).focus({ preventScroll: true });
      lent = false;
    } else if (pauseButton.hidden) {
      if (focused !== pauseButton) return;
      mainButtonEl.focus({ preventScroll: true });
      lent = true;
    } else {
      if (lent && focused === mainButtonEl) pauseButton.focus({ preventScroll: true });
      lent = false;
    }
  }

  // ---------------------------------------------------------------- drawing

  // 'auto' leaves the theme to the system (no attribute), as style.css is written. The page names a colour for the
  // browser's bar in each theme of the system; one chosen here overrules both, or a dark page on a light phone
  // would have a white bar over it.
  function applyTheme(theme) {
    const chosen = theme === 'light' || theme === 'dark';
    if (chosen) html.dataset.theme = theme;
    else delete html.dataset.theme;
    const ground = chosen && win ? win.getComputedStyle(html).getPropertyValue('--ground').trim() : '';
    for (const meta of doc.querySelectorAll('meta[name="theme-color"]')) {
      if (!barColors.has(meta)) barColors.set(meta, meta.content);
      meta.content = ground || barColors.get(meta);
    }
  }

  function hear(event) {
    call('keys', 'heard', event);
    call('sign', 'heard', event);
  }

  // Whether the words are to have a place: where nobody sings in what is practised it belongs to the music and the keys.
  function wantsLyrics() {
    const { chart, practice, settings } = model;
    return Boolean(settings.lyrics && chart) && (practice ? isSungIn(chart, practice.range) : chart.lyrics.length > 0);
  }

  // The Layout for the Model on show, made anew only when something it depends on is another. `music`: what it has to know of the
  // song to make room for it as sheet music (score-layout.js scoreFacts); null for the Layout with the strip.
  function layoutWith(music) {
    const { mode, names, chordNames } = model.settings;
    const score = music ? 'staff' : 'names';
    const asked = {
      ...facts, screenKeys: sourceOf(model) === 'keys', names, pause: mode === 'follow', score, chordNames: Boolean(music) && chordNames,
      lyrics: wantsLyrics(), fingers: Boolean(music) && model.settings.fingers,
    };
    const key = `${size.w}x${size.h}@${size.k}|${Object.values(asked).join('|')}`;
    const last = made[score];
    if (last && last.key === key && last.music === music) return last.layout;
    Object.assign(asked, { staff: music, scoreFor });
    made[score] = { key, music, asked, layout: layoutFor(size.w, size.h, asked) };
    return made[score].layout;
  }

  // Why the names of the notes are shown though sheet music has been chosen (PartState.lack).
  function lackOf(chart) {
    if (model.settings.score !== 'staff' || !chart) return '';
    if (scoreState() === 'failed') return SCORE_LOST;
    if (!scoreReady(chart)) return '';
    const music = scoreFacts(chart);
    if (!music) return SCORE_NEVER;
    if (layoutWith(music).score) return '';
    const here = made.staff;
    if (!here.lack) here.lack = size.h > size.w && layoutFor(size.h, size.w, here.asked).score ? SCORE_TURN : SCORE_FULL;
    return here.lack;
  }

  function draw() {
    if (model.theme !== themeSet) {
      themeSet = model.theme;
      applyTheme(themeSet);
    }
    if (!size) measure();
    if (!lettered) {
      measureLettering(html);
      lettered = true;
    }

    // The facts of the music the Layout depends on, read once per chart.
    const chart = model.chart || null;
    if (chart !== factsChart) {
      factsChart = chart;
      facts = chartFacts(chart);
    }
    const screenKeys = model.input.source === 'keys';
    const { names, chordNames, score } = model.settings;
    // Where there is to be a sheet, what the Layout must know for it. A song is written down while a page is read, so that
    // practice comes up at once, or while the strip stands in for the sheet, so that play goes on meanwhile.
    let music = null;
    if (score === 'staff' && chart) {
      const onPage = model.screen !== 'practice';
      const inPlace = !onPage && !practiceEl.hidden && shown === 'score';
      if (onPage) {
        // The pages are the same in either Layout, and keep the one there is.
        if (scoreReady(chart) && layout && layout.score) music = scoreFacts(chart);
      } else if (scoreShown(score) === 'staff') {
        if (!scoreReady(chart) && inPlace && menuOpen && model.menu) {
          // The song in other hands or another key, chosen in the menu over the sheet: the menu says so at once, and the
          // screen behind it follows when that is written down.
          call(model.menu.at, 'update', { model, layout, display, letters: screenKeys ? letterRows() : null, lack: '' });
          showMenu(model.menu.at);
          holdBack(true);
          drawNotice();
          return;
        }
        if (scoreReady(chart) || inPlace) music = scoreFacts(chart);
      }
    }
    const next = layoutWith(music);
    const relaid = next !== layout;
    if (relaid) {
      layout = next;
      // The one that goes out of use is forgotten: with a new one a part that comes up again begins where play is.
      made[music ? 'names' : 'staff'] = null;
      applyLayout();
    }
    const wanted = chart ? `${displayKey(layout)}|${names}|${chordNames}` : '';
    if (chart !== displayChart || wanted !== displayFor) {
      displayChart = chart;
      displayFor = wanted;
      display = chart ? buildDisplay(chart, layout, { names, chordNames }) : null;
    }
    const { replay } = model;
    if (!screenKeys || replay) releaseLetters();

    const onPractice = model.screen === 'practice' && display !== null && Boolean(model.practice);
    const arrived = model.screen !== screen || practiceEl.hidden === onPractice || Boolean(replay) !== inReplay;
    if (arrived) {
      shownAt = now();
      // The last key of a stretch brings up the summary while the hands are still at it, which no press has asked for. (Whoever
      // comes from a replay has none at the keys.)
      // What comes up behind the open menu, a song that has been loaded, comes up under nobody's finger.
      const played = !practiceEl.hidden && !onPractice && !inReplay;
      if (!menuOpen) change = played ? { at: shownAt, until: shownAt + STILL_PLAYING, by: null } : changed();
      screen = model.screen;
      inReplay = Boolean(replay);
      root.dataset.screen = screen;
      practiceEl.hidden = !onPractice;
      practiceEl.setAttribute('aria-label', inReplay ? 'Replay' : 'Practice');
      pagesEl.hidden = onPractice;
      if (!onPractice) releaseLetters();
      meaning = '';
    }
    const counting = onPractice && model.practice.state === 'countin' && model.practice.countIn !== null;
    if (countEl.hidden === counting) countEl.hidden = !counting;
    const lack = onPractice && !model.menu ? '' : lackOf(chart);
    const seen = screenKeys && lettersUsed && !replay;
    const state = { model: asPlayed(model), layout, display, letters: seen ? letterRows() : null, lack };
    if (onPractice) {
      const { offer } = model.practice;
      const label = offer || mainButton(model).label;
      if (meaning && label !== meaning) {
        const asked = offer || !answerEl.hidden;
        turn = turned();
        turning = asked ? '.sg-controls .btn:not(.sg-menu)' : '.sg-main, .sg-pause';
        if (asked) unread = now() + SETTLE;
      }
      meaning = label;
      const focused = byKeyboard ? doc.activeElement : null;
      call('sign', 'update', state);
      passFocus(focused);
      const before = shown;
      shown = layout.score ? 'score' : 'strip';
      if (shown !== before) {
        stripEl.hidden = shown !== 'strip';
        scoreEl.hidden = shown !== 'score';
      }
      const hadWords = !lyricsEl.hidden;
      lyricsEl.hidden = !layout.lyrics;
      call(shown, 'update', state);
      call('lyrics', 'update', state);
      // What comes up in the middle of play stands where the clock has put what was there.
      if (wasMoved(placed, model.practice)) clock = null;
      placed = model.practice;
      if (shown !== before && clock) call(shown, 'frame', clock);
      if (!hadWords && clock) call('lyrics', 'frame', clock);
      call('keys', 'update', state);
      // A key let go on the summary must not come back lit: keys and a MIDI keyboard report a change only once.
      if (unseen) hear(unseen);
      unseen = null;
    } else {
      call('pages', 'update', state);
    }
    if (model.menu) call(model.menu.at, 'update', { ...state, model, letters: screenKeys ? letterRows() : null });
    showMenu(model.menu && model.menu.at);
    holdBack(isOver());
    if (arrived) {
      const h1 = pagesEl.querySelector('h1');
      const heading = onPractice ? practiceEl.getAttribute('aria-label') : h1 ? h1.textContent : '';
      doc.title = titled.includes(heading) ? titled : `${heading} \u00b7 ${titled}`;
      if (byKeyboard && !menuOpen) focusScreen();
    }
    drawNotice(arrived || relaid);
  }

  // A notice shows while the Model holds one, here as long as no sheet is open: that has it in itself. `moved`: what it lies over is
  // another screen now, or of another size. (Called when that is drawn: the notice keeps clear of the buttons that are there.)
  function drawNotice(moved = false) {
    const { notice, menu } = model;
    if (practiceEl.hidden && !menu) noticeEl.setAttribute('aria-live', 'polite');
    else noticeEl.removeAttribute('aria-live');
    if (notice && (moved || notice.id !== noticeId)) placeNotice(notice);
    noticeId = notice ? notice.id : null;
    noticeEl.classList.toggle('on', Boolean(notice) && !menu);
  }

  // ---------------------------------------------------------------- the letter rows

  // Worked out when they are wanted: when a letter key has been pressed, or the menu is about to explain them.
  function letterRows() {
    const section = model.practice ? model.practice.section : 0;
    if (!rows || rows.chart !== model.chart || rows.section !== section) {
      rows = { chart: model.chart, section, starts: letterStarts(model.chart, section) };
      letterShift = 0;
      letters = null;
    }
    if (!letters) letters = letterKeys(letterShift, rows.starts, printed);
    return letters;
  }

  function releaseLetters() {
    for (const midi of lettersDown.values()) send({ type: 'key', midi, down: false, velocity: 0 });
    lettersDown.clear();
  }

  // What is printed on the keys of this computer: 'KeyZ' is a Y in Germany and a W in France.
  const capital = (text) => (text.toUpperCase().length === text.length ? text.toUpperCase() : text);
  function askPrinted() {
    const { keyboard } = win.navigator;
    if (!keyboard || typeof keyboard.getLayoutMap !== 'function') return;
    const known = (map) => {
      if (destroyed) return;
      printed = new Map([...map].map(([code, text]) => [code, capital(text)]));
      letters = null;
      draw();
    };
    keyboard.getLayoutMap().then(known, () => {}); // a frame may not ask: there each key says it when it is pressed
  }

  function onLetter(event) {
    const by = LETTER_SHIFTS[event.code] || 0;
    const midi = letterRows().byCode.get(event.code);
    if (!by && midi === undefined) return;
    event.preventDefault();
    if (event.repeat || lettersDown.has(event.code)) return;
    const text = capital(event.key);
    if (by) {
      releaseLetters();
      letterShift = Math.min(LETTER_SHIFT_MAX, Math.max(-LETTER_SHIFT_MAX, letterShift + by));
      letters = null;
    } else if (text.length === 1 && !event.shiftKey && printed.get(event.code) !== text && letters.byMidi.get(midi) !== text) {
      printed = new Map(printed).set(event.code, text);
      letters = null;
    }
    if (!lettersUsed) {
      lettersUsed = true;
      letters = null;
      askPrinted();
    }
    if (!by) {
      lettersDown.set(event.code, midi);
      send({ type: 'key', midi, down: true, velocity: LETTER_VELOCITY });
    }
    if (!letters) draw(); // what is written on the keys has changed, and no render has shown it yet
  }

  // ---------------------------------------------------------------- keys

  const isField = (el) => Boolean(el && el.matches && el.matches(FIELDS));
  const isButton = (el) => Boolean(el && el.matches && el.matches('button, [role="button"], a[href], summary'));

  function onKeyDown(event) {
    if (destroyed || !model || event.defaultPrevented) return;
    const active = doc.activeElement;
    // Held down, Enter presses a button again with every repeat.
    if (event.key === 'Enter' && event.repeat && isButton(active)) event.preventDefault();
    if (event.key === 'Tab') {
      byKeyboard = true;
      if (menuOpen) keepTabInside(event);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') {
      if (event.repeat || !isOver()) return; // held down it does not take away what lay under the sheet as well
      event.preventDefault();
      press = null; // no finger has closed it: what is tapped next is meant
      closeTop();
      return;
    }
    const onSummary = model.screen === 'summary';
    if (menuOpen || !(onSummary || model.screen === 'practice') || isField(active)) return;
    const space = event.key === ' ' || event.code === 'Space';
    const forward = FORWARD_KEYS.includes(event.key);
    if (space || forward || BACK_KEYS.includes(event.key)) {
      // A button reached with Tab is pressed by Space as buttons are. Otherwise Space is pause, whatever was
      // tapped last. And whoever has gone to the part of the summary that scrolls, scrolls it with the arrows.
      if (byKeyboard && (space ? isButton(active) : onSummary && active.getAttribute('role') === 'region')) return;
      event.preventDefault();
      if (event.repeat || (onSummary && now() - shownAt < SUMMARY_KEYS)) return;
      if (onSummary) send({ type: space || forward ? 'main' : 'again' });
      else send({ type: space ? 'pause' : forward ? 'forward' : 'back' });
      return;
    }
    if (model.input.source === 'keys' && !practiceEl.hidden && !model.replay) onLetter(event);
  }

  function onKeyUp(event) {
    const midi = lettersDown.get(event.code);
    if (midi === undefined) return;
    lettersDown.delete(event.code);
    send({ type: 'key', midi, down: false, velocity: 0 });
  }

  // ---------------------------------------------------------------- taps

  const now = () => (win ? win.performance.now() : 0);

  // Other controls have come up: until when a press is still taken to be meant for those before, and the press that
  // brought them up, if one did. Nothing before the first press on the page: no finger was on its way.
  function changed() {
    if (!press) return null;
    const at = now();
    return { at, until: at + SETTLE, by: !press.onKeys && at - press.at < LONGEST_TAP ? press : null };
  }

  // The same for the big button and Pause, which stand in one place: whoever has paused may go on with the very next tap
  // there. After the person's own tap only the second half of a double tap is taken to be meant for what was there.
  function turned() {
    const one = changed();
    if (one && one.by) one.until = Math.max(one.by.at + SECOND_TAP, one.at + UNSEEN);
    return one;
  }

  // Whether the last press was meant for what stood there before: it began before the change, or right after it, where
  // nobody can have read yet what has come up. Whoever brings something up with a tap expects it: then only a press on
  // the same place is dropped, the second half of a double tap, and not a quick one elsewhere.
  const again = (one) => Math.hypot(press.x - one.by.x, press.y - one.by.y) <= SAME_PLACE;
  const late = (one) => Boolean(one) && (press.at < one.at || (press.at < one.until && (!one.by || again(one))));
  const isLate = (target) => Boolean(press) && (late(change) || (late(turn) && Boolean(target.closest(turning))));

  function onPointerDown(event) {
    byKeyboard = false;
    press = { at: event.timeStamp, x: event.clientX, y: event.clientY, onKeys: keysEl.contains(event.target) };
    // With a press elsewhere the double tap is over: one on the first place is meant again.
    for (const one of [change, turn]) if (one && one.by && !again(one)) one.until = one.at;
    // A key of the piano sounds at the press and does not wait for the click, which onPress drops: here the press ends.
    if (press.onKeys && late(change)) event.stopPropagation();
    const button = event.isPrimary ? null : event.target.closest('button');
    second = button && { id: event.pointerId, button };
  }

  // Browsers make a click of the first finger only. One that taps a button while another holds a key gets its click here.
  function onPointerUp(event) {
    if (!second || second.id !== event.pointerId) return;
    const { button } = second;
    second = null;
    if (!isLate(button) && button.contains(doc.elementFromPoint(event.clientX, event.clientY))) button.click();
  }

  const byPointer = (event) => event.detail > 0 || Boolean(event.pointerType);

  // A click long after the last press is no finger's: it was made by the keyboard, or by a tool that clicks for the
  // person. It is taken, and no finger was on its way to what stood there before it. But an offer comes up by itself and has
  // the focus of a button that somebody may be about to press by keyboard, and that one has its focus back when it goes.
  function onPress(event) {
    if (press && event.timeStamp - press.at > LONGEST_TAP) press = null;
    const tapped = byPointer(event);
    const early = tapped ? isLate(event.target) : byKeyboard && now() < unread && Boolean(event.target.closest(turning));
    if (!early) return;
    event.preventDefault();
    event.stopPropagation();
    if (tapped) releaseFocus();
  }

  // After a tap the thing tapped must not keep the focus: Space and the pedal's keys would go to it.
  function onClick(event) {
    if (byPointer(event)) releaseFocus();
  }

  function releaseFocus() {
    byKeyboard = false;
    const active = doc.activeElement;
    const typing = isField(active) && active.type !== 'file'; // a file field is pressed like a button
    if (!active || active === doc.body || !root.contains(active) || typing) return;
    if (menuOpen) {
      if (active !== sheetEl) sheetEl.focus({ preventScroll: true });
    } else {
      active.blur();
    }
  }

  function onScrim() {
    send({ type: 'menu', open: false });
  }

  // What comes of them is said on the page of somebody who has no song yet, and else among the songs: those open first.
  function onFiles(files) {
    if (!model) return;
    const told = model.menu ? model.menu.at === 'songs' : model.screen === 'empty';
    if (!told) send({ type: 'menu', open: true, at: 'songs' });
    send({ type: 'import', files });
  }

  function onResize() {
    if (destroyed || !measure()) return;
    if (model) draw();
  }

  // Sheet music is there now or could not be fetched, or a song has been written down.
  const unheard = onScore(() => {
    if (model) draw();
  });

  function onWindowBlur() {
    releaseLetters(); // the key-up of a key held while the window lost focus never arrives
  }

  doc.addEventListener('keydown', onKeyDown);
  doc.addEventListener('keyup', onKeyUp);
  root.addEventListener('pointerdown', onPointerDown, true);
  root.addEventListener('pointerup', onPointerUp, true);
  root.addEventListener('click', onPress, true);
  root.addEventListener('click', onClick);
  scrimEl.addEventListener('click', onScrim);
  const drop = createDrop(dropEl, { onFiles });
  let observer = null;
  if (win) {
    win.addEventListener('resize', onResize);
    win.addEventListener('orientationchange', onResize);
    win.addEventListener('blur', onWindowBlur);
    win.addEventListener('popstate', onPopState);
    if (typeof win.ResizeObserver === 'function') {
      observer = new win.ResizeObserver(onResize);
      observer.observe(root);
    }
  }

  return {
    render(next) {
      if (destroyed || !next) return;
      model = next;
      draw();
    },
    frame(time) {
      if (destroyed || !model || practiceEl.hidden) return;
      clock = time;
      call(shown, 'frame', time);
      if (layout.lyrics) call('lyrics', 'frame', time);
    },
    heard(event) {
      if (destroyed || !model) return;
      if (practiceEl.hidden) {
        unseen = event;
        call('pages', 'heard', event);
      } else {
        hear(event);
      }
    },
    layout() {
      onResize();
      return layout;
    },
    destroy() {
      if (destroyed) return;
      releaseLetters();
      destroyed = true;
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('keyup', onKeyUp);
      root.removeEventListener('pointerdown', onPointerDown, true);
      root.removeEventListener('pointerup', onPointerUp, true);
      root.removeEventListener('click', onPress, true);
      root.removeEventListener('click', onClick);
      scrimEl.removeEventListener('click', onScrim);
      drop.destroy();
      if (win) {
        win.removeEventListener('resize', onResize);
        win.removeEventListener('orientationchange', onResize);
        win.removeEventListener('blur', onWindowBlur);
        win.removeEventListener('popstate', onPopState);
      }
      if (observer) observer.disconnect();
      unheard();
      for (const name of Object.keys(parts)) call(name, 'destroy');
      root.replaceChildren();
      root.classList.remove('view');
      for (const name of ['arrangement', 'controls', 'sign', 'screen']) delete root.dataset[name];
      if (themeSet === 'light' || themeSet === 'dark') applyTheme('auto');
      doc.title = titled;
    },
  };
}
