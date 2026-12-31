/**
 * view-songs.js: THE SONGS. The sheet with every song that can be put on the stand: the opening of MIDI files, what came of
 * the last ones, and the list, where the person gives a song another title or deletes it. As long as there is no song, there is
 * no list. And what the page says while a file hangs over it (createDrop).
 *
 * WHAT IT IS GIVEN
 * - `root`: the sheet, an element of the view (view.js), which does with it what it does with the menu: it places it, makes it
 *   a dialog, shows and hides it, moves the focus in and out and keeps it inside, and closes it on Escape and on a tap beside
 *   it. The part owns the children of root and nothing else.
 * - `update(state)` on every render while the songs are open (`model.menu.at`), for the first time before the sheet is seen.
 *   `state` holds the Model (model.js) and the Layout.
 * - `onTurn()`: the part calls it when other controls have come up where some stood, so that the view drops a tap that was
 *   meant for those: the second half of a double tap on Edit must delete nothing, and one on Delete put no song on the stand.
 *
 * WHAT IT SENDS (`onAction`, model.js): 'menu' (back to the menu, or closed), 'import' with the Files, 'song', 'rename-song',
 * 'forget-song'.
 *
 * WHAT IT PROMISES
 * - The sheet is built anew for every opening and starts at its top. After that a song is written again only when what is said
 *   of it has changed, and never while it is being edited: another render, or another tab that adds songs and puts them in
 *   another order, takes neither the text nor the focus away, and what is in sight stays where it is.
 * - A song is one large button that puts it on the stand. The title has two lines at most: the whole of it is in the field
 *   under Edit. What else is known of a song is said in words, also which one is on the stand.
 * - Which song is being edited is known here and nowhere else, and forgotten when the sheet closes. Enter in the field saves.
 *   Escape goes back one step, and only from the list on it closes the sheet. A song is deleted at the second of two buttons,
 *   and Keep stands where the first was.
 * - What came of files is said in a live region of its own and announced politely; so is a passing notice (sheetHtml).
 *   Another file can be chosen while the last ones are being read: the controller takes them in turn.
 * - It reads no file and stores nothing: the Files go to the controller.
 *
 * Its style sheet is view-songs.css. The sheet is made like the menu's and takes the rules of `.part-menu` as well.
 */

import { iconSvg, textHtml } from './view-glyphs.js';
import { labelEm, wordRoom } from './view-pages.js';
import { cameHtml, esc, fileHtml, filesOf, lab, row, sheetHtml } from './view-text.js';
import { MAX_TITLE } from './words.js';

const REVEAL_EDGE = 12; // px round a song that is scrolled into sight

// ---------------------------------------------------------------- pure: words and widths

/**
 * How long a song is, as a clock says it.
 * @param {number} seconds
 * @returns {string} '3:05', '1:02:09'
 */
export function lengthText(seconds) {
  const whole = Math.max(1, Math.round(seconds));
  const two = (n) => String(n).padStart(2, '0');
  const minutes = Math.floor(whole / 60);
  return minutes < 60 ? `${minutes}:${two(whole % 60)}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(whole % 60)}`;
}

/**
 * What stands under the title of a song: how long it is, where that is known, and whatever else there is to say of it.
 * @param {import('./model.js').SongEntry} song
 * @returns {string} '3:05 \u00b7 with lyrics \u00b7 on the stand'; '' where there is nothing
 */
export function songLine({ seconds, lyrics, kept, current }) {
  const said = [
    seconds > 0 && lengthText(seconds),
    lyrics && 'with lyrics',
    !kept && 'until this page is closed',
    current && 'on the stand',
  ].filter(Boolean).join('\u00a0\u00b7 ');
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/**
 * What becomes of the songs a person opens, said only as far as it is true here. Where none of the list is kept that says nothing of
 * the browser: it may have had no room for them, or a song on the stand was deleted in another tab.
 * @param {import('./model.js').SongEntry[]} songs
 * @returns {string}
 */
export const keptLine = (songs) => (songs.some((song) => song.kept)
  ? 'Songs you open are kept in this browser on this device. They go when its data is cleared.'
  : 'Nothing in this list is kept in this browser. It stays until this page is closed.');

/**
 * Which of the two ways out of the sheet have room for their words beside the heading, which keeps its size. A mark is there
 * in any case.
 * @param {import('./view-layout.js').Layout} layout
 * @returns {'none' | 'close' | 'both'}
 */
export function bandWords({ menu, page }) {
  const room = menu.w - Math.min(page.pad, 24) - 12 - labelEm('Songs') * page.head - 2 * 64;
  const [close, back] = ['Close', 'Menu'].map((word) => wordRoom(word, page));
  if (room < close) return 'none';
  return room < close + back ? 'close' : 'both';
}

// ---------------------------------------------------------------- markup

const title = (song) => `<span class="sn-title" dir="auto">${textHtml(song.title)}</span>`;
const button = (act, text, cls = '', more = '') => (
  `<button type="button" class="btn${cls && ` ${cls}`}" data-act="${act}" data-id="${act}"${more}>${lab(text)}</button>`
);

function songHtml(song) {
  const pick = row({
    id: `song-${song.id}`,
    attrs: `data-act="song"${song.current ? ' aria-current="true"' : ''}`,
    title: title(song),
    sub: songLine(song),
  });
  return (
    `${pick}<button type="button" class="btn sn-edit" data-act="edit" data-id="edit-${esc(song.id)}" ` +
    `aria-label="Edit ${esc(song.title)}">${lab('Edit')}</button>`
  );
}

// A song that is being edited, in its place in the list.
function editHtml(song, { text, asks }) {
  if (asks) {
    const why = song.kept ? 'The copy in this browser may be the only one you have.' : 'It would stay only until this page is closed.';
    // It is read with both buttons, for the focus passes it by.
    const read = ' aria-describedby="sn-why"';
    return (
      `<b>${title(song)}</b><p id="sn-why"><b>Delete this song?</b> ${why}</p>` +
      `<div class="sn-ways">${button('forget', 'Delete', 'sn-wide', read)}${button('keep', 'Keep', '', read)}</div>`
    );
  }
  return (
    `<label class="sn-field"><span>Title</span><input type="text" data-id="title" value="${esc(text)}" maxlength="${MAX_TITLE}" ` +
    'dir="auto" enterkeyhint="done" autocomplete="off" spellcheck="false"></label>' +
    `<div class="sn-ways">${button('save', 'Save', 'main')}${button('cancel', 'Cancel')}${button('ask', 'Delete')}</div>`
  );
}

const saidHtml = ({ importBusy, imported, importError }) => (
  (importBusy ? `<p class="mn-busy">${iconSvg('ring')}<span>Reading MIDI files.</span></p>` : '') + cameHtml(imported, importError)
);

const BODY =
  '<section class="mn-sec"><label class="btn mn-row sn-file"><span class="mn-t"><b>Open MIDI files</b>' +
  `<span>From this device: .mid, .midi or .kar. They are read here and sent nowhere.</span></span>${iconSvg('next')}` +
  `${fileHtml('file')}</label>` +
  '<div role="status" data-slot="said"></div></section>' +
  '<section class="mn-sec" data-slot="all"><ul class="sn-list" data-slot="list"></ul><p class="mn-note" data-slot="kept"></p></section>';

// ---------------------------------------------------------------- the part

/**
 * @param {HTMLElement} root  the sheet the view gives the part
 * @param {{ onAction: (action: import('./model.js').Action) => void, onTurn: () => void }} hooks
 * @returns {{ update: (state: import('./view.js').PartState) => void, destroy: () => void }}
 */
export function createSongs(root, { onAction, onTurn }) {
  const doc = root.ownerDocument;
  let slots = {};
  let body = null; // the element that scrolls
  let items = new Map(); // id of a song -> { song, li, html }: its place in the list, and the markup that stands there
  let editing = null; // { id, text, asks }: the song being edited, its title as typed so far, and whether Delete is being asked about
  let said = ''; // markup of what came of files
  let busy = false;
  let laid = null; // the Layout the band was made for
  let byFinger = false; // the sheet is used by touch: a field that took the focus would bring up a keyboard over half of it

  const control = (id) => [...root.querySelectorAll('[data-id]')].find((el) => el.dataset.id === id) || null;

  function build() {
    root.innerHTML = sheetHtml('Songs', BODY, true);
    slots = {};
    for (const el of root.querySelectorAll('[data-slot]')) slots[el.dataset.slot] = el;
    body = root.querySelector('.mn-body');
    items = new Map();
    editing = null;
    said = '';
    busy = false;
    laid = null;
  }

  const show = (el, on) => {
    if (el.hidden === on) el.hidden = !on;
  };
  const put = (el, text) => {
    if (el.textContent !== text) el.textContent = text;
    show(el, Boolean(text));
  };

  // ---- the list

  function write(item) {
    const { song, li } = item;
    const edited = Boolean(editing) && editing.id === song.id;
    const html = edited ? editHtml(song, editing) : songHtml(song);
    if (item.html === html) return;
    item.html = html;
    li.className = edited ? 'sn-edited' : '';
    li.innerHTML = html;
  }

  // Puts the items in their order. The one that holds the focus is not moved, for it would lose it: the others go round it.
  function arrange() {
    const { list } = slots;
    const order = [...items.values()].map((item) => item.li);
    if (order.length === list.children.length && order.every((li, at) => li === list.children[at])) return;
    const held = order.findIndex((li) => li.contains(doc.activeElement));
    order.forEach((li, at) => {
      if (at !== held) list.insertBefore(li, at < held ? order[held] : null);
    });
  }

  // Draws what has changed in the list. The focus that was on something that is gone goes to what stands there now.
  function drawList(songs) {
    const { list } = slots;
    const active = doc.activeElement;
    const place = [...list.children].findIndex((li) => li.contains(active));
    const { id = '' } = place < 0 ? {} : active.dataset;
    const known = items;
    items = new Map(songs.map((song) => [song.id, { li: null, html: '', ...known.get(song.id), song }]));
    if (editing && !items.has(editing.id)) editing = null;
    for (const [song, item] of known) if (!items.has(song)) item.li.remove();
    for (const item of items.values()) {
      if (!item.li) {
        item.li = doc.createElement('li');
        item.li.dataset.song = item.song.id;
      }
      if (!editing || editing.id !== item.song.id) write(item);
    }
    arrange();
    if (place < 0 || list.contains(doc.activeElement)) return;
    const there = list.children[Math.min(place, list.children.length - 1)];
    const next = control(id) || (there && there.querySelector('[data-act]')) || control('file');
    next.focus({ preventScroll: true });
  }

  // The song that has to stay where it is on the screen when something above it comes or goes.
  function inSight() {
    if (editing && items.has(editing.id)) return items.get(editing.id).li;
    if (!body.scrollTop) return null;
    return [...slots.list.children].find((li) => li.offsetTop + li.offsetHeight > body.scrollTop) || null;
  }

  // ---- editing

  // Scrolls no farther than it takes to have the whole of an item in sight.
  function reveal({ offsetTop, offsetHeight }) {
    const end = offsetTop + offsetHeight + REVEAL_EDGE - body.clientHeight;
    body.scrollTop = Math.min(Math.max(body.scrollTop, end), offsetTop - REVEAL_EDGE);
  }

  // Begins to edit a song, goes on to another step of that, or ends it (null). `then`: what gets the focus, by its data-id.
  function edit(next, then) {
    const both = [editing, next].filter(Boolean).map((one) => items.get(one.id));
    editing = next;
    both.forEach(write);
    onTurn();
    if (next) reveal(items.get(next.id).li);
    const to = byFinger ? root : control(then);
    to.focus({ preventScroll: true });
    if (to.type === 'text') to.select();
  }

  // Back to the list: the focus goes to the button that led away from it.
  const leave = () => edit(null, `edit-${editing.id}`);
  const typed = () => editing.text.trim();

  const ACTS = {
    menu: () => onAction({ type: 'menu', open: true, at: 'menu' }),
    close: () => onAction({ type: 'menu', open: false }),
    song: (id) => onAction({ type: 'song', id }),
    edit: (id) => edit({ id, text: items.get(id).song.title, asks: false }, 'title'),
    save(id) {
      const text = typed();
      if (!text) return;
      const { song } = items.get(id);
      leave();
      if (text !== song.title) onAction({ type: 'rename-song', id, title: text });
    },
    cancel: leave,
    ask: () => edit({ ...editing, asks: true }, 'keep'),
    keep: () => edit({ ...editing, asks: false }, 'ask'),
    forget(id) {
      leave();
      onAction({ type: 'forget-song', id });
    },
  };

  // ---- what is done with it

  function onClick(event) {
    const el = event.target.closest('[data-act]');
    if (!el || el.getAttribute('aria-disabled') === 'true') return;
    const li = el.closest('li');
    ACTS[el.dataset.act](li ? li.dataset.song : '');
  }

  function onChange(event) {
    if (event.target.type !== 'file') return;
    const files = filesOf(event.target);
    if (files.length) onAction({ type: 'import', files });
  }

  function onInput(event) {
    if (event.target.type !== 'text') return;
    editing.text = event.target.value;
    control('save').setAttribute('aria-disabled', String(!typed()));
  }

  // (An Enter that ends the composing of a character is none.)
  function onKeyDown(event) {
    if (event.key === 'Tab') byFinger = false;
    if (!editing || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (editing.asks) ACTS.keep();
      else leave();
    } else if (event.key === 'Enter' && event.target.type === 'text') {
      event.preventDefault();
      ACTS.save(editing.id);
    }
  }

  const onPointerDown = (event) => {
    byFinger = event.pointerType !== 'mouse';
  };

  const listeners = { click: onClick, change: onChange, input: onInput, keydown: onKeyDown, pointerdown: onPointerDown };
  for (const [type, listener] of Object.entries(listeners)) root.addEventListener(type, listener);

  return {
    update({ model, layout }) {
      const { menu, notice } = model;
      if (!menu) return;
      // A sheet that is not on the screen yet is being opened.
      const opened = !body || !root.getClientRects().length;
      if (opened) build();
      if (layout !== laid) root.dataset.words = bandWords(layout);
      laid = layout;
      put(slots.notice, notice ? notice.text : '');
      put(slots.kept, keptLine(menu.songs));
      show(slots.all, menu.songs.length > 0);
      const news = saidHtml(menu);
      const order = [...items.keys()];
      const moved = order.length !== menu.songs.length || menu.songs.some((song, at) => song.id !== order[at]);
      const steady = opened ? null : inSight();
      const above = steady ? steady.offsetTop - body.scrollTop : 0;
      if (news !== said) slots.said.innerHTML = news;
      drawList(menu.songs);
      if (steady && steady.isConnected) body.scrollTop = steady.offsetTop - above;
      // What comes of files is said at the top. Whoever has scrolled away while they were read is left where they are.
      if (news && news !== said && !busy && !editing) body.scrollTop = 0;
      if (!opened && (moved || news !== said)) onTurn();
      said = news;
      busy = menu.importBusy;
    },
    destroy() {
      for (const [type, listener] of Object.entries(listeners)) root.removeEventListener(type, listener);
      root.replaceChildren();
      slots = {};
      body = null;
    },
  };
}

// ---------------------------------------------------------------- files dropped on the page

/**
 * What the page says while a file hangs over it, and the taking of what is let go. It listens on the whole document. What is
 * dragged that is no file from outside is left to the browser: text, a link, a picture of this page or of another one.
 * @param {HTMLElement} el  an element of the view that lies over the whole page while a file does, and is hidden otherwise
 * @param {{ onFiles: (files: File[]) => void }} hooks
 * @returns {{ destroy: () => void }}
 */
export function createDrop(el, { onFiles }) {
  const doc = el.ownerDocument;
  const hide = () => {
    el.hidden = true;
  };

  // (A picture dragged from a page is a file too, and comes with its markup.)
  function isFile({ dataTransfer }) {
    const types = dataTransfer ? [...dataTransfer.types] : [];
    return types.includes('Files') && !types.includes('text/html');
  }

  function onOver(event) {
    if (!isFile(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!el.hidden) return;
    const several = event.dataTransfer.items.length > 1;
    el.innerHTML = `<p>${several ? 'Let go to open the files.' : 'Let go to open the file.'}</p>`;
    el.hidden = false;
  }

  function onDrop(event) {
    if (!isFile(event)) return;
    event.preventDefault();
    hide();
    const files = [...event.dataTransfer.files];
    if (files.length) onFiles(files);
  }

  const listeners = { dragenter: onOver, dragover: onOver, drop: onDrop };
  for (const [type, listener] of Object.entries(listeners)) doc.addEventListener(type, listener);
  // While it is shown it has every event of the drag, and what leaves it leaves the page. A pointer on it drags nothing: the end
  // of the drag was not told then.
  const ends = ['dragleave', 'pointermove', 'pointerdown'];
  for (const type of ends) el.addEventListener(type, hide);

  return {
    destroy() {
      for (const [type, listener] of Object.entries(listeners)) doc.removeEventListener(type, listener);
      for (const type of ends) el.removeEventListener(type, hide);
    },
  };
}
