// view.js: the view. It draws a Model and reports what the person does; it never decides anything
// (ui-build.md, section 1.1).
//
//   controller --render(model)--> here --update({ model, layout, display, letters })--> the parts
//   controller <--onAction(action)-- here <--onAction(action)-- the parts
//
// What is done here and nowhere else:
// - the theme (the data-theme attribute of the document element, and the colour of the browser's own bar);
// - the Layout (view-layout.js layoutFor, from the size of the root element and the facts of the chart) and the
//   Display (view-data.js buildDisplay), each made once and handed on until what it was made from changes;
// - the place of every part: each part's root element is put at its rectangle of the Layout, and the Layout's
//   sizes are set as custom properties for the CSS to read (no layout by media query anywhere);
// - which screen shows, and the menu over it: the scrim, the focus going in and coming back, Tab kept inside,
//   Escape, the rest of the page made inert;
// - the keyboard: Space, the arrows and page keys (a page-turner pedal sends those), Escape, and the letter rows
//   that play the piano while the screen keys are the input;
// - focus given back to the page after a tap, so that Space never presses the button that was tapped last;
// - taps that were not meant for the screen they land on: the finger that strikes the last key of a stretch;
// - the passing notice.
//
// The parts (view-strip.js, view-keys.js, view-sign.js, view-pages.js, view-menu.js) draw everything else, each
// inside its own root and knowing nothing of the others. Their contracts are the headers of those files.

import { buildDisplay, chartFacts, displayKey, letterKeys, LETTER_SHIFT_MAX } from './view-data.js';
import { measureLettering, textHtml } from './view-glyphs.js';
import { createKeys } from './view-keys.js';
import { layoutFor, layoutProperties, MIN_SIDE } from './view-layout.js';
import { createMenu } from './view-menu.js';
import { createPages } from './view-pages.js';
import { createSign } from './view-sign.js';
import { createStrip } from './view-strip.js';

const FORWARD_KEYS = ['ArrowRight', 'ArrowDown', 'PageDown'];
const BACK_KEYS = ['ArrowLeft', 'ArrowUp', 'PageUp'];
const LETTER_VELOCITY = 0.8; // a computer key cannot say how hard it was struck
const STILL_PLAYING = 500; // ms after the practice screen is left in which a tap was meant for a key, or for "I played it"
const LONGEST_TAP = 2000; // ms: the browser makes no click of a finger that stays on the glass longer than this
const FIELDS = 'input, select, textarea, [contenteditable=""], [contenteditable="true"]';
const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * What every part's `update` is handed, a new object on every render.
 * @typedef {object} PartState
 * @property {object} model  the Model of ui-build.md 1.2, exactly as the controller made it; never changed here
 * @property {import('./view-layout.js').Layout} layout  the same object until the size of the view or the
 *   facts of the chart change (compare by identity)
 * @property {object | null} display  view-data.js buildDisplay(model.chart, layout): the same object until the
 *   chart or the key windows change; null while there is no chart ('loading', 'failed')
 * @property {{ shift: number, low: number, high: number, byCode: Map<string, number>, byMidi: Map<number, string> } | null} letters
 *   view-data.js letterKeys(shift) while the screen keys are the input (`model.input.source === 'keys'`), so that
 *   the keys can carry the letters that play them; null otherwise. A new object when the rows are shifted.
 */

/**
 * Makes the view inside `root` (ui-build.md 1.1). The root element is emptied, gets the class `view`, and
 * should fill what it stands in (index.html puts it over the whole window; tests/views.html in a box of a given
 * size): its own width and height are the size everything is laid out for. Under 320 px either way the view is
 * laid out for 320 and drawn smaller.
 *
 * Nothing is asked of the browser that a sandboxed frame may refuse: no storage, no MIDI, no wake lock, no
 * network. ResizeObserver is used where it exists, the window's resize event otherwise.
 *
 * @param {HTMLElement} root  an element in a document
 * @param {{ onAction: (action: object) => void }} hooks  `onAction` is called with one of the actions of
 *   ui-build.md 1.3, from the parts and from the keyboard: Space sends `{ type: 'pause' }`; ArrowRight, ArrowDown
 *   and PageDown `{ type: 'forward' }`; ArrowLeft, ArrowUp and PageUp `{ type: 'back' }`, all three only on the
 *   practice screen; Escape and a tap beside the menu `{ type: 'menu', open: false }`; and, while
 *   `model.input.source` is 'keys' on the practice screen, the letter rows `{ type: 'key', midi, down, velocity }`
 *   (view-data.js letterKeys; "-" and "=" move the rows by an octave). No shortcut is taken while the menu is
 *   open (but Escape), while a text field or a select has focus, with Ctrl, Alt or Meta held, or from a key
 *   that repeats. Space and Enter are left to a button only when it was reached with Tab.
 * @returns {{ render: (model: object) => void, frame: (time: { songTime: number }) => void,
 *   heard: (event: { level: number, notes: Array<{ midi: number, strength: number }> }) => void,
 *   layout: () => (object | null), destroy: () => void }}
 *   `render(model)`: synchronous; when it returns the document shows the Model. Cheap when little changed: the
 *   Layout and the Display are kept, and the parts compare by identity and by `practice.revision`.
 *   `frame({ songTime })`: on every animation frame while the song moves by the clock; goes to the strip only.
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
  const placeEl = make(practiceEl, 'div', 'part part-sign part-sign-place');
  const stripEl = make(practiceEl, 'div', 'part part-strip');
  // The numeral of a count-in belongs to the sign and has a square of its own (the Layout's `count`), since the
  // sign itself may be one low line. It is shown only while a count lasts.
  const countEl = make(practiceEl, 'div', 'part part-sign part-sign-count');
  countEl.hidden = true;
  const keysEl = make(practiceEl, 'div', 'part part-keys');
  const signEl = make(practiceEl, 'div', 'part part-sign part-sign-line');
  const controlsEl = make(practiceEl, 'div', 'part part-sign part-sign-controls');
  const pagesEl = make(stage, 'div', 'view-screen part-pages');
  const noticeEl = make(stage, 'div', 'part view-notice');
  const noticeText = make(noticeEl, 'span', 'txt');
  const menuEl = make(stage, 'div', 'view-menu');
  const scrimEl = make(menuEl, 'div', 'view-menu-scrim');
  const sheetEl = make(menuEl, 'div', 'part part-menu view-menu-sheet');
  sheetEl.setAttribute('role', 'dialog');
  sheetEl.setAttribute('aria-modal', 'true');
  sheetEl.setAttribute('aria-label', 'Menu');
  sheetEl.tabIndex = -1;
  practiceEl.hidden = true;
  pagesEl.hidden = true;
  menuEl.hidden = true;

  let destroyed = false;
  const send = (action) => {
    if (!destroyed) onAction(action);
  };

  const parts = {
    strip: createStrip(stripEl, { onAction: send }),
    keys: createKeys(keysEl, { onAction: send }),
    sign: createSign({ place: placeEl, sign: signEl, controls: controlsEl, count: countEl }, { onAction: send }),
    pages: createPages(pagesEl, { onAction: send }),
    menu: createMenu(sheetEl, { onAction: send }),
  };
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
  let layoutKey = '';
  let display = null;
  let displayChart = null;
  let displayFor = '';
  let screen = '';
  let menuOpen = false;
  let opener = null; // what had focus when the menu opened
  let byKeyboard = false; // focus is being moved with Tab: a focused button was reached, not tapped
  let pressed = Infinity; // when the last press of a finger or the mouse began, on the clock of events (ms)
  let pressesFrom = 0; // the screen that shows takes the presses that began at this time or later
  let noticeId = null;
  let unseen = null; // what was heard last while the practice screen was not showing
  let letterShift = 0;
  let letters = null;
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

  // Over the place line on the practice screen; on a page, over the foot of what scrolls (style.css), clear of
  // the heading, the counts and the buttons.
  function placeNotice() {
    noticeEl.classList.toggle('on-page', practiceEl.hidden);
    put(noticeEl, layout.notice);
  }

  function applyLayout() {
    stage.style.width = `${layout.width}px`;
    stage.style.height = `${layout.height}px`;
    stage.style.transform = size.k < 1 ? `scale(${size.k})` : '';
    for (const [name, value] of Object.entries(layoutProperties(layout))) stage.style.setProperty(name, value);
    put(placeEl, layout.place);
    put(stripEl, layout.strip);
    put(countEl, layout.count);
    put(keysEl, layout.hands);
    put(signEl, layout.sign);
    put(controlsEl, layout.controls);
    put(sheetEl, layout.menu);
    placeNotice();
    root.dataset.arrangement = layout.arrangement;
    root.dataset.controls = layout.controlsAt;
    root.dataset.sign = layout.signAt;
  }

  // ---------------------------------------------------------------- the menu

  const setInert = (el, on) => {
    el.inert = on;
    if (on) el.setAttribute('aria-hidden', 'true');
    else el.removeAttribute('aria-hidden');
  };

  // Called after the menu part has drawn, so that what is to get the focus exists.
  function showMenu(open) {
    if (open === menuOpen) return;
    menuOpen = open;
    if (open) {
      const active = doc.activeElement;
      opener = active && active !== doc.body && root.contains(active) ? active : null;
      menuEl.hidden = false;
      setInert(practiceEl, true);
      setInert(pagesEl, true);
      // From the keyboard the focus goes to the menu's first control; after a tap to the sheet itself, so
      // that a key pressed next presses nothing.
      const first = byKeyboard ? sheetEl.querySelector('[data-focus-first]') : null;
      (first || sheetEl).focus({ preventScroll: true });
    } else {
      menuEl.hidden = true;
      setInert(practiceEl, false);
      setInert(pagesEl, false);
      const back = opener;
      opener = null;
      if (back && back.isConnected && byKeyboard) back.focus({ preventScroll: true });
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
    const counts = [facts.whiteRight, facts.whiteLeft, facts.whiteBoth, facts.chordRight, facts.chordLeft];
    const key = `${size.w}x${size.h}@${size.k}|${facts.hands}|${counts.join('|')}|${screenKeys}`;
    if (key !== layoutKey) {
      layoutKey = key;
      layout = layoutFor(size.w, size.h, { ...facts, screenKeys });
      applyLayout();
    }
    const wanted = chart ? displayKey(layout) : '';
    if (chart !== displayChart || wanted !== displayFor) {
      displayChart = chart;
      displayFor = wanted;
      display = chart ? buildDisplay(chart, layout) : null;
    }
    if (screenKeys && (!letters || letters.shift !== letterShift)) letters = letterKeys(letterShift);
    if (!screenKeys && letters) {
      letters = null;
      releaseLetters();
    }

    const onPractice = model.screen === 'practice' && display !== null && Boolean(model.practice);
    if (model.screen !== screen || practiceEl.hidden === onPractice) {
      if (win) pressesFrom = win.performance.now() + (practiceEl.hidden || onPractice ? 0 : STILL_PLAYING);
      screen = model.screen;
      root.dataset.screen = screen;
      practiceEl.hidden = !onPractice;
      pagesEl.hidden = onPractice;
      placeNotice();
      if (!onPractice) releaseLetters();
    }
    const counting = onPractice && model.practice.state === 'countin' && model.practice.countIn !== null;
    if (countEl.hidden === counting) countEl.hidden = !counting;
    const state = { model, layout, display, letters };
    if (onPractice) {
      call('sign', 'update', state);
      call('strip', 'update', state);
      call('keys', 'update', state);
      // A key let go on the summary must not come back lit: keys and a MIDI keyboard report a change only once.
      if (unseen) hear(unseen);
      unseen = null;
    } else {
      call('pages', 'update', state);
    }
    if (model.menu) call('menu', 'update', state);
    showMenu(Boolean(model.menu));

    // A notice shows while the Model holds one; a new id shows it afresh.
    const notice = model.notice;
    if (!notice) {
      if (noticeId !== null) noticeEl.classList.remove('on');
      noticeId = null;
    } else if (notice.id !== noticeId) {
      noticeId = notice.id;
      noticeText.innerHTML = textHtml(notice.text);
      noticeEl.classList.add('on');
    }
  }

  // ---------------------------------------------------------------- keys and taps

  const isField = (el) => Boolean(el && el.matches && el.matches(FIELDS));
  const isButton = (el) => Boolean(el && el.matches && el.matches('button, [role="button"], a[href], summary'));

  function releaseLetters() {
    for (const midi of lettersDown.values()) send({ type: 'key', midi, down: false, velocity: 0 });
    lettersDown.clear();
  }

  function onKeyDown(event) {
    if (destroyed || !model || event.defaultPrevented) return;
    if (event.key === 'Tab') {
      byKeyboard = true;
      if (menuOpen) keepTabInside(event);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') {
      if (menuOpen) {
        event.preventDefault();
        send({ type: 'menu', open: false });
      }
      return;
    }
    if (menuOpen || model.screen !== 'practice' || isField(doc.activeElement)) return;
    if (event.key === ' ' || event.code === 'Space') {
      // A button reached with Tab is pressed by Space as buttons are. Otherwise Space is pause, whatever was
      // tapped last.
      if (byKeyboard && isButton(doc.activeElement)) return;
      event.preventDefault();
      if (!event.repeat) send({ type: 'pause' });
      return;
    }
    if (FORWARD_KEYS.includes(event.key) || BACK_KEYS.includes(event.key)) {
      event.preventDefault();
      if (!event.repeat) send({ type: FORWARD_KEYS.includes(event.key) ? 'forward' : 'back' });
      return;
    }
    if (!letters) return;
    if (event.code === 'Minus' || event.code === 'Equal') {
      event.preventDefault();
      const next = Math.min(LETTER_SHIFT_MAX, Math.max(-LETTER_SHIFT_MAX, letterShift + (event.code === 'Equal' ? 1 : -1)));
      if (event.repeat || next === letterShift) return;
      releaseLetters();
      letterShift = next;
      draw();
      return;
    }
    const midi = letters.byCode.get(event.code);
    if (midi === undefined) return;
    event.preventDefault();
    if (event.repeat || lettersDown.has(event.code)) return;
    lettersDown.set(event.code, midi);
    send({ type: 'key', midi, down: true, velocity: LETTER_VELOCITY });
  }

  function onKeyUp(event) {
    const midi = lettersDown.get(event.code);
    if (midi === undefined) return;
    lettersDown.delete(event.code);
    send({ type: 'key', midi, down: false, velocity: 0 });
  }

  function onPointerDown(event) {
    byKeyboard = false;
    pressed = event.timeStamp;
  }

  const byPointer = (event) => event.detail > 0 || Boolean(event.pointerType);

  // The last strike of a stretch brings up the summary while the finger is still on the glass, and the browser makes
  // a tap of it on whatever lies under the finger by then: a bar, or "Next". So a screen takes no press that began
  // before it showed, and none that comes on the heels of playing, from a hand still on its way. A click long after
  // the last press is no finger's: it was sent by a tool that clicks for the person, and is taken.
  function onPress(event) {
    if (!byPointer(event) || pressed >= pressesFrom || event.timeStamp - pressed > LONGEST_TAP) return;
    event.preventDefault();
    event.stopPropagation();
    releaseFocus();
  }

  // After a tap the thing tapped must not keep the focus: Space and the pedal's keys would go to it.
  function onClick(event) {
    if (byPointer(event)) releaseFocus();
  }

  function releaseFocus() {
    byKeyboard = false;
    const active = doc.activeElement;
    if (!active || active === doc.body || !root.contains(active) || isField(active)) return;
    if (menuOpen) {
      if (active !== sheetEl) sheetEl.focus({ preventScroll: true });
    } else {
      active.blur();
    }
  }

  function onScrim() {
    send({ type: 'menu', open: false });
  }

  function onResize() {
    if (destroyed || !measure()) return;
    if (model) draw();
  }

  function onWindowBlur() {
    releaseLetters(); // the key-up of a key held while the window lost focus never arrives
  }

  doc.addEventListener('keydown', onKeyDown);
  doc.addEventListener('keyup', onKeyUp);
  root.addEventListener('pointerdown', onPointerDown, true);
  root.addEventListener('click', onPress, true);
  root.addEventListener('click', onClick);
  scrimEl.addEventListener('click', onScrim);
  let observer = null;
  if (win) {
    win.addEventListener('resize', onResize);
    win.addEventListener('orientationchange', onResize);
    win.addEventListener('blur', onWindowBlur);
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
      call('strip', 'frame', time);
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
      root.removeEventListener('click', onPress, true);
      root.removeEventListener('click', onClick);
      scrimEl.removeEventListener('click', onScrim);
      if (win) {
        win.removeEventListener('resize', onResize);
        win.removeEventListener('orientationchange', onResize);
        win.removeEventListener('blur', onWindowBlur);
      }
      if (observer) observer.disconnect();
      for (const name of Object.keys(parts)) call(name, 'destroy');
      root.replaceChildren();
      root.classList.remove('view');
      for (const name of ['arrangement', 'controls', 'sign', 'screen']) delete root.dataset[name];
      if (themeSet === 'light' || themeSet === 'dark') applyTheme('auto');
    },
  };
}
