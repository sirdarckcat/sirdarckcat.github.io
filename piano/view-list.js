/**
 * view-list.js: A SHEET WITH A LIST THAT IS EDITED IN PLACE. What the songs (view-songs.js) and the recordings (view-takes.js) have
 * in common: the band with the ways out of the sheet, the items and their order, and the steps in which one of them gets another
 * name or is deleted. What stands in an item is the part's to say: it hands over the markup.
 *
 * HOW IT IS USED. A part makes the sheet with createList. At every update it calls `open`, writes whatever else of the sheet has
 * changed, and then calls `draw` with the items as they are now.
 *
 * AN ITEM (Item) is an `li` with its id in `data-song` or `data-take`. In it stands what is to stand over the item, if anything, and
 * then a block, `.sn-item`: with the item itself or, while the `li` has the class `sn-edited`, with what it is edited with. The two
 * are written apart. A sheet can have a foot as well, `[data-slot="foot"]`, where something is deleted that is no item: that is an
 * Item without an id, and has a block like the others.
 *
 * WHAT IT PROMISES
 * - The sheet is built anew for every opening and starts at its top. After that a block is written again only when its markup is
 *   another one, and never while somebody types in it: another render, or another tab that adds items and puts them in another
 *   order, takes neither the text nor the focus away.
 * - What is being edited, or else the first thing in sight, stays where it is on the screen, whatever comes or goes over it. Where
 *   the control that had the focus is gone, what stands there now has it.
 * - One thing is edited at a time. Which one is known here and nowhere else, and forgotten when the sheet closes. Enter in the field
 *   saves. Escape goes back one step, and only from the list on it closes the sheet (view.js). Whatever is deleted is deleted at the
 *   second of two buttons.
 * - After a touch no field takes the focus by itself: it would bring up a keyboard over half of the sheet.
 *
 * Its rules are in view-songs.css.
 */

import { labelEm, wordRoom } from './view-pages.js';
import { esc, lab, sheetHtml } from './view-text.js';
import { MAX_TITLE } from './words.js';

const REVEAL_EDGE = 12; // px round an item that is scrolled into sight
const MARKS = 2 * 64; // px of the band that the two ways out take at least: a mark each

const isSame = (some, others) => some.length === others.length && some.every((one, at) => one === others[at]);

/**
 * What the band of a sheet has room for: its name, as large as the headings of the pages or as large as fits, and beside it the
 * words of the two ways out. A mark is there in any case.
 * @param {string} name  of the sheet
 * @param {import('./view-layout.js').Layout} layout
 * @returns {{ size: number, words: 'none' | 'close' | 'both' }} `size`: px of the name's type; `words`: which of the two have theirs
 */
export function sheetBand(name, { menu, page }) {
  const room = menu.w - Math.min(page.pad, 24) - 12 - MARKS;
  const em = labelEm(name);
  const size = Math.min(page.head, Math.floor(room / em));
  const left = room - em * size;
  const [close, back] = ['Close', 'Menu'].map((word) => wordRoom(word, page));
  if (left < close) return { size, words: 'none' };
  return { size, words: left < close + back ? 'close' : 'both' };
}

// ---------------------------------------------------------------- markup

/**
 * A button of a sheet that says in a word what it does.
 * @param {string} act  what a press on it does (createList): `data-act`
 * @param {string} text
 * @param {{ id?: string, cls?: string, read?: string }} [more]  `id`: what it is found by (`data-id`), where that is not `act`; `cls`:
 *   more classes; `read`: the id of what is read with it
 * @returns {string} markup
 */
export const wayHtml = (act, text, { id = act, cls = '', read = '' } = {}) => (
  `<button type="button" class="btn${cls && ` ${cls}`}" data-act="${act}" data-id="${id}"${read && ` aria-describedby="${read}"`}>` +
  `${lab(text)}</button>`
);

/**
 * The button beside an item that leads to where it is edited.
 * @param {string} id  of the item
 * @param {string} name  what the item is called there
 * @returns {string} markup
 */
export const editHtml = (id, name) => (
  `<button type="button" class="btn sn-edit" data-act="edit" data-id="edit-${esc(id)}" aria-label="Edit ${esc(name)}">` +
  `${lab('Edit')}</button>`
);

/**
 * What an item is edited with: the field for its name, and what can be done then.
 * @param {string} name  what stands over the field: 'Title'. In small letters it is what the field is found by (`data-id`)
 * @param {string} text  what stands in it
 * @param {{ id: string, text: string }} [note]  what is to be known of it, which is read with it; `id`: of its own in the document
 * @returns {string} markup
 */
export const fieldHtml = (name, text, note) => (
  `<label class="sn-field"><span>${name}</span><input type="text" data-id="${name.toLowerCase()}" value="${esc(text)}" ` +
  `maxlength="${MAX_TITLE}" dir="auto" enterkeyhint="done" autocomplete="off" spellcheck="false"` +
  `${note ? ` aria-describedby="${note.id}"` : ''}></label>${note ? `<p class="mn-note" id="${note.id}">${note.text}</p>` : ''}` +
  `<div class="sn-ways">${wayHtml('save', 'Save', { cls: 'main' })}${wayHtml('cancel', 'Cancel')}${wayHtml('ask', 'Delete')}</div>`
);

/**
 * The question before something is deleted, with its two answers. It is read with both of them, for the focus passes it by.
 * @param {string} id  of its own in the document
 * @param {string} question
 * @param {string} [why]  what else is to be known; markup
 * @returns {string} markup
 */
export const askHtml = (id, question, why = '') => (
  `<p id="${id}"><b>${question}</b>${why && ` ${why}`}</p>` +
  `<div class="sn-ways">${wayHtml('forget', 'Delete', { cls: 'sn-wide', read: id })}${wayHtml('keep', 'Keep', { read: id })}</div>`
);

// ---------------------------------------------------------------- what is written into the sheet

/**
 * Shows or hides an element. Nothing is done where nothing changes.
 * @param {HTMLElement} el
 * @param {boolean} on
 */
export function show(el, on) {
  if (el.hidden === on) el.hidden = !on;
}

/**
 * Writes a text. An element without one is hidden.
 * @param {HTMLElement} el
 * @param {string} text
 */
export function put(el, text) {
  if (el.textContent !== text) el.textContent = text;
  show(el, Boolean(text));
}

// ---------------------------------------------------------------- the list

/**
 * What is being edited.
 * @typedef {object} Editing
 * @property {string} id  of the item; '' for the foot
 * @property {string} text  what stands in its field, as far as it is typed
 * @property {boolean} asks  whether it is asked if it is to be deleted
 * @property {string} from  the control that led here, by its `data-id`
 */

/**
 * One thing in the list, as it is now.
 * @typedef {object} Item
 * @property {string} id  '' for what stands in the foot
 * @property {string} html  what stands in its block. A press on what has `data-act="edit"` in it edits it, one on `data-act="ask"`
 *   asks at once if it is to be deleted
 * @property {(editing: Editing) => string} edit  what stands there while it is edited; '' where that has no meaning any more
 * @property {string} [text]  what stands in its field when that begins
 * @property {string} [over]  what stands over its block
 */

/**
 * Makes the sheet inside `root`: see the head of this file.
 * @param {HTMLElement} root  the sheet the view gives the part
 * @param {object} part
 * @param {string} part.name  what the sheet is called
 * @param {string} part.body  markup of what scrolls in it, with the `ul` of the list as `[data-slot="list"]`
 * @param {'song' | 'take'} part.kind  the attribute that has the id of an item: `data-song`, `data-take`
 * @param {string} part.last  the control that gets the focus when nothing of the list is left, by its `data-id`
 * @param {boolean} [part.needsName]  an item cannot be without a name
 * @param {Record<string, (id: string) => void>} part.acts  what else a press on `data-act` does. It is given the id of the item
 * @param {(id: string, text: string) => void} part.onSave  another name has been given to an item
 * @param {(id: string, from: string) => void} part.onForget  something is to be deleted: an item, or, without an id, what the control
 *   `from` in the foot is about
 * @param {(action: import('./model.js').Action) => void} part.onAction
 * @param {() => void} part.onTurn  other controls have come up where some stood: a tap that was meant for those is to be dropped
 * @returns {{ slots: Record<string, HTMLElement>, control: (id: string) => HTMLElement | null, isEditing: () => boolean,
 *   placeOf: (id: string) => number, putBack: (id: string, place: number) => void, open: Function, draw: Function,
 *   destroy: () => void }} `slots`: what has a `data-slot`, by that, and `body`, which scrolls; `control`: finds one by its `data-id`;
 *   the others are described where they stand
 */
export function createList(root, { name, body, kind, last, needsName = false, acts, onSave, onForget, onAction, onTurn }) {
  const doc = root.ownerDocument;
  const slots = {};
  let places = new Map(); // id of an item -> { item, el, block, html, over }: where it stands, and the markup that is there
  let editing = null; // Editing, or null
  let laid = null; // the Layout the band was made for
  let before = null; // what `open` has found: { steady, above, place, id }
  let opened = false;
  let byFinger = false; // the sheet is used by touch

  const control = (id) => [...root.querySelectorAll('[data-id]')].find((el) => el.dataset.id === id) || null;

  function build() {
    root.innerHTML = sheetHtml(name, body, true);
    for (const el of root.querySelectorAll('[data-slot]')) slots[el.dataset.slot] = el;
    slots.body = root.querySelector('.mn-body');
    places = new Map();
    editing = null;
    laid = null;
  }

  // ---- the items

  function newPlace(id) {
    const el = id ? doc.createElement('li') : slots.foot;
    if (id) el.dataset[kind] = id;
    const block = doc.createElement('div');
    block.className = 'sn-item';
    el.append(block);
    return { el, block, html: '', over: '' };
  }

  function write(place) {
    const { item, el, block } = place;
    const isEdited = Boolean(editing) && editing.id === item.id;
    const html = isEdited ? item.edit(editing) : item.html;
    if (place.html === html) return;
    place.html = html;
    el.classList.toggle('sn-edited', isEdited);
    block.innerHTML = html;
  }

  function writeOver(place) {
    const { block, item: { over = '' } } = place;
    if (place.over === over) return;
    place.over = over;
    while (block.previousSibling) block.previousSibling.remove();
    block.insertAdjacentHTML('beforebegin', over);
  }

  // Puts the items in their order. The one that holds the focus is not moved, for it would lose it: the others go round it.
  function arrange(order) {
    const { list } = slots;
    if (isSame(order, [...list.children])) return;
    const held = order.findIndex((li) => li.contains(doc.activeElement));
    order.forEach((li, at) => {
      if (at !== held) list.insertBefore(li, at < held ? order[held] : null);
    });
  }

  // What has to stay where it is on the screen when something above it comes or goes.
  function inSight() {
    if (editing) return places.get(editing.id).block;
    const { scrollTop } = slots.body;
    const blocks = scrollTop ? [...places.values()].map((place) => place.block) : [];
    return blocks.find((block) => block.offsetTop + block.offsetHeight > scrollTop) || null;
  }

  // ---- editing

  // Scrolls no farther than it takes to have the whole of a block in sight.
  function reveal({ offsetTop, offsetHeight }) {
    const end = offsetTop + offsetHeight + REVEAL_EDGE - slots.body.clientHeight;
    slots.body.scrollTop = Math.min(Math.max(slots.body.scrollTop, end), offsetTop - REVEAL_EDGE);
  }

  // Begins to edit, goes on to another step of that, or ends it (null). `then`: what gets the focus, by its data-id; without it the
  // first control that is there now.
  function turnTo(next, then) {
    const both = [editing, next].filter(Boolean).map((one) => places.get(one.id));
    editing = next;
    both.forEach(write);
    onTurn();
    const { block = null } = next ? places.get(next.id) : {};
    if (block) reveal(block);
    const to = byFinger ? root : then ? control(then) : block.querySelector('input, button');
    to.focus({ preventScroll: true });
    if (to.type === 'text') to.select();
  }

  // Back to the list: the focus goes to the button that led away from it.
  const leave = () => turnTo(null, editing.from);
  // From the question back to where it was asked. In the foot that is the list.
  const back = () => (editing.asks && editing.id ? turnTo({ ...editing, asks: false }, 'ask') : leave());
  const typed = () => editing.text.trim();
  const canSave = () => !needsName || typed() !== '';

  const ACTS = {
    menu: () => onAction({ type: 'menu', open: true, at: 'menu' }),
    close: () => onAction({ type: 'menu', open: false }),
    edit: (id, from) => turnTo({ id, text: places.get(id).item.text, asks: false, from }),
    save(id) {
      if (!canSave()) return;
      const [text, { item }] = [typed(), places.get(id)];
      leave();
      if (text !== item.text) onSave(id, text);
    },
    cancel: leave,
    ask(id, from) {
      const one = editing && editing.id === id ? editing : { id, text: '', from };
      turnTo({ ...one, asks: true }, 'keep');
    },
    keep: back,
    forget(id) {
      const { from } = editing;
      leave();
      onForget(id, from);
    },
    ...acts,
  };

  // ---- what is done with it

  function onClick(event) {
    const el = event.target.closest('[data-act]');
    if (!el || el.getAttribute('aria-disabled') === 'true') return;
    const li = el.closest('li');
    ACTS[el.dataset.act](li ? li.dataset[kind] : '', el.dataset.id);
  }

  function onInput(event) {
    if (event.target.type !== 'text') return;
    editing.text = event.target.value;
    control('save').setAttribute('aria-disabled', String(!canSave()));
  }

  // (An Enter that ends the composing of a character is none.)
  function onKeyDown(event) {
    if (event.key === 'Tab') byFinger = false;
    if (!editing || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      back();
    } else if (event.key === 'Enter' && event.target.type === 'text') {
      event.preventDefault();
      ACTS.save(editing.id);
    }
  }

  const onPointerDown = (event) => {
    byFinger = event.pointerType !== 'mouse';
  };

  const listeners = { click: onClick, input: onInput, keydown: onKeyDown, pointerdown: onPointerDown };
  for (const [type, listener] of Object.entries(listeners)) root.addEventListener(type, listener);

  return {
    slots,
    control,
    isEditing: () => editing !== null,

    /**
     * How far under the upper edge of what is in sight an item stands.
     * @param {string} id
     * @returns {number} px
     */
    placeOf: (id) => places.get(id).block.offsetTop - slots.body.scrollTop,

    /**
     * Has an item where it stood once, or as near to that as it is whole in sight. It must be on the screen.
     * @param {string} id
     * @param {number} place  as placeOf said
     */
    putBack(id, place) {
      const { block } = places.get(id);
      slots.body.scrollTop = block.offsetTop - place;
      reveal(block);
    },

    /**
     * Begins an update: builds the sheet where it is being opened, and keeps in mind what is to stay where it is.
     * @param {{ model: import('./model.js').Model, layout: import('./view-layout.js').Layout }} state
     * @returns {boolean} whether it is being opened: it is not on the screen yet
     */
    open({ model: { notice }, layout }) {
      opened = !slots.body || !root.getClientRects().length;
      if (opened) build();
      if (layout !== laid) {
        const { size, words } = sheetBand(name, layout);
        root.querySelector('.mn-title').style.setProperty('--fs', `${size}px`);
        root.dataset.words = words;
        laid = layout;
      }
      put(slots.notice, notice ? notice.text : '');
      const active = doc.activeElement;
      const steady = opened ? null : inSight();
      before = {
        steady, above: steady ? steady.offsetTop - slots.body.scrollTop : 0,
        id: active !== root && root.contains(active) ? active.dataset.id : '',
        place: [...slots.list.children].findIndex((li) => li.contains(active)),
      };
      return opened;
    },

    /**
     * Ends it: writes what has changed of the items, and puts everything back in its place.
     * @param {Item[]} items  in their order
     * @param {{ foot?: Item, turned?: boolean }} [more]  `foot`: what stands in the foot, in a sheet that has one; `turned`: something
     *   over the list has come or gone
     */
    draw(items, { foot, turned = false } = {}) {
      const { list } = slots;
      const known = places;
      places = new Map([...items, ...(foot ? [foot] : [])].map((item) => [
        item.id, { ...(known.get(item.id) || newPlace(item.id)), item },
      ]));
      if (editing && !(places.has(editing.id) && places.get(editing.id).item.edit(editing))) editing = null;
      for (const [id, { el }] of known) if (!places.has(id)) el.remove();
      const atFoot = foot && places.get('').html;
      for (const place of places.values()) {
        const isTyping = editing && editing.id === place.item.id && !editing.asks;
        if (!isTyping) write(place);
        writeOver(place);
      }
      arrange(items.map(({ id }) => places.get(id).el));

      // The focus that was on something that is gone goes to what stands there now.
      if (before.id && !root.contains(doc.activeElement)) {
        const there = before.place < 0 ? null : list.children[Math.min(before.place, list.children.length - 1)];
        const next = control(before.id) || (there && there.querySelector('[data-act]')) || control(last);
        next.focus({ preventScroll: true });
      }
      if (before.steady && before.steady.isConnected) slots.body.scrollTop = before.steady.offsetTop - before.above;
      const isMoved = !isSame([...known.keys()], [...places.keys()]) || (foot && places.get('').html !== atFoot);
      if (!opened && (isMoved || turned)) onTurn();
    },

    destroy() {
      for (const [type, listener] of Object.entries(listeners)) root.removeEventListener(type, listener);
      root.replaceChildren();
      slots.body = null;
    },
  };
}
