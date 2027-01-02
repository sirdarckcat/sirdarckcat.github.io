/**
 * view-takes.js: THE RECORDINGS. The sheet with what has been recorded of the song on the stand, by days: each is heard again at one
 * tap, and can be given a name or deleted. Under the list stands what the recordings of all songs take, and what can be deleted at
 * once.
 *
 * WHAT IT IS GIVEN
 * - `root`: the sheet, an element of the view (view.js), which does with it what it does with the menu: it places it, makes it a
 *   dialog, shows and hides it, moves the focus in and out and keeps it inside, and closes it on Escape and on a tap beside it. The
 *   part owns the children of root and nothing else.
 * - `update(state)` on every render while the recordings are open (`model.menu.at`), for the first time before the sheet is seen.
 *   `state` holds the Model (model.js) and the Layout.
 * - `onTurn()`: the part calls it when other controls have come up where some stood, so that the view drops a tap that was meant for
 *   those.
 *
 * WHAT IT SENDS (`onAction`, model.js): 'menu' (back to the menu, or closed), 'replay' with the id of a recording, 'rename-take',
 * 'forget-take', 'forget-takes'.
 *
 * WHAT IT PROMISES, beside what view-list.js promises of every sheet with a list that is edited in place
 * - A recording is one large button that plays it. It is called by its name or, as long as it has none, by the time of day and the
 *   stretch; under that stands in words what else is known of it. One that was broken off is not held against the whole stretch.
 * - It is one list for whoever hears it, with the days as headings.
 * - While a recording is being read it says so itself, and in the live region once. It is as high as before: another one can be
 *   chosen meanwhile, and none moves under the finger.
 * - What cannot be kept is not given a name, for that would promise that it stays. Keep stands where the first Delete was.
 * - Whoever comes back from hearing a recording finds the list as they have left it, by keyboard with the focus on that one.
 *
 * Its style sheet is view-takes.css. The sheet is made like the one with the songs and takes the rules of `.part-menu` and of
 * `.part-songs` as well.
 */

import { iconSvg, textHtml } from './view-glyphs.js';
import { askHtml, createList, editHtml, fieldHtml, put, show, wayHtml } from './view-list.js';
import { lab, row } from './view-text.js';
import { dayTitle, lengthWords, timeWords } from './words.js';

const DOT = '\u00a0\u00b7 '; // between two facts: a line may end after it and never begins with it
const MEGABYTE = 1e6;
const ALL = 'ask-all'; // the button that is about the recordings of every song, by its data-id
const UNTIL_CLOSED = 'until this page is closed';
const READING = 'Reading the recording.';
const NOTHING_YET = 'Nothing of this song yet. When you have played a part of it, you can hear that again from here.';
const SWITCHED_OFF = 'Recording is switched off: \u201cRecord what I play\u201d in the menu, under Listening, switches it on.';

// ---------------------------------------------------------------- pure: words

const unbroken = (words) => words.replaceAll(' ', '\u00a0');
const ownName = ({ at, title }) => `${timeWords(at)}${DOT}${title}`;

/**
 * What a recording is called.
 * @param {import('./model.js').TakeEntry} take
 * @returns {string} its name; without one '18:42 \u00b7 Part A 2'
 */
export const takeTitle = (take) => take.name || ownName(take);

/**
 * What stands under that: how long it is, how it was played, how it went, and that it does not stay, where it does not. A line may
 * end between two of these facts, but not within one of them; only what the stretch is called may be longer than a line.
 * @param {import('./model.js').TakeEntry} take
 * @returns {string} '1 min 24 s \u00b7 right hand \u00b7 70% tempo \u00b7 46 of 52 confirmed \u00b7 3 wrong keys'
 */
export function takeLine(take) {
  const { name, seconds, mode, hands, tempo, steps, confirmed, wrong, rounds, kept } = take;
  return [
    name && ownName(take),
    lengthWords(seconds),
    hands !== 'both' && unbroken(`${hands} hand`),
    mode === 'along' && tempo !== 1 && unbroken(`${Math.round(tempo * 100)}% tempo`), // (in Follow the song waits)
    unbroken(rounds > 0 ? `${confirmed} of ${steps} confirmed` : `${confirmed} confirmed`),
    wrong > 0 && unbroken(wrong === 1 ? '1 wrong key' : `${wrong} wrong keys`), // (Follow confirms every step in the end)
    rounds === 0 && unbroken('not to the end'),
    !kept && unbroken(UNTIL_CLOSED),
  ].filter(Boolean).join(DOT);
}

/**
 * What the recordings of all songs take.
 * @param {{ count: number, songs: number, bytes: number, limit: number }} room  `model.menu.room`
 * @returns {string} '12 recordings of 3 songs, 86 of 500 MB', '1 recording, 2 of 500 MB'
 */
export function roomLine({ count, songs, bytes, limit }) {
  const [taken, most] = [bytes, limit].map((all) => Math.max(1, Math.round(all / MEGABYTE)));
  const all = count === 1 ? '1 recording' : `${count} recordings of ${songs === 1 ? '1 song' : `${songs} songs`}`;
  return `${all}, ${unbroken(`${taken}${limit > bytes ? ` of ${most}` : ''} MB`)}`;
}

/**
 * What can be deleted at once: the recordings of the song on the stand, as soon as one of them is kept, and all there are, where other
 * songs have some.
 * @param {import('./model.js').Menu} menu  `takes` and `room` are read
 * @returns {Array<{ id: 'ask-song' | 'ask-all', text: string, question: string, why: string }>} `id`, `text`: of the button;
 *   `question`, `why`: what is asked before it is done
 */
export function forgetWays({ takes, room }) {
  const kept = takes.filter((take) => take.kept).length;
  const named = 'Those with a name go too.';
  const ways = [];
  if (kept > 0) {
    const isOne = takes.length === 1;
    ways.push({
      id: 'ask-song',
      text: 'Delete all of this song',
      question: isOne ? 'Delete the one recording of this song?' : `Delete all ${takes.length} recordings of this song?`,
      why: !isOne && takes.some((take) => take.name) ? named : '',
    });
  }
  if (room.count > kept) {
    const isOne = room.count === 1;
    const whose = room.songs === 1 ? 'another song' : `${room.songs} songs`;
    ways.push({
      id: ALL,
      text: 'Delete all',
      question: isOne ? `Delete the one recording of ${whose}?` : `Delete all ${room.count} recordings of ${whose}?`,
      why: isOne ? '' : named,
    });
  }
  return ways;
}

// ---------------------------------------------------------------- markup

const WHY = 'tk-why'; // the id of what is read with the buttons under it
const titleHtml = (take) => `<span class="sn-title" dir="auto">${textHtml(takeTitle(take))}</span>`;

// While it is being read its facts are not seen, but they keep their room, and the button is called what it was.
function takeHtml(take, isRead) {
  const line = textHtml(takeLine(take));
  const pick = row({
    id: `take-${take.id}`,
    attrs: 'data-act="take"',
    title: `<span class="tk-mark">${iconSvg(isRead ? 'ring' : 'listen')}</span>${titleHtml(take)}`,
    sub: isRead ? `<span class="tk-reading" aria-hidden="true">${READING}</span><span class="tk-facts">${line}</span>` : line,
  });
  return `${pick}${editHtml(take.id, takeTitle(take))}`;
}

function editedHtml(take, { text, asks }) {
  if (asks) {
    const why = take.kept ? 'It cannot be brought back.' : `It would stay only ${UNTIL_CLOSED}.`;
    return `<b>${titleHtml(take)}</b>${askHtml(WHY, 'Delete this recording?', why)}`;
  }
  const own = `<b>${textHtml(ownName(take))}</b>`;
  if (take.kept) return `${own}${fieldHtml('Name', text, { id: WHY, text: 'With a name it stays until you delete it.' })}`;
  return (
    `${own}<p id="${WHY}">It stays only ${UNTIL_CLOSED}.</p>` +
    `<div class="sn-ways">${wayHtml('cancel', 'Cancel', { cls: 'sn-wide', read: WHY })}${wayHtml('ask', 'Delete', { read: WHY })}</div>`
  );
}

// What stands in the foot: the buttons, or what is asked after a press on one of them.
const footOf = (ways) => ({
  id: '',
  html: ways.map(({ id, text }) => wayHtml('ask', text, { id })).join(''),
  edit({ from }) {
    const way = ways.find(({ id }) => id === from);
    return way ? askHtml(WHY, way.question, way.why) : '';
  },
});

// A day over its first recording. The year is a label of its own: a day that is too long for one line takes a second.
function dayHtml(day) {
  const [, date, year] = /^(.*?)(?: (\d{4}))?$/.exec(day);
  return `<h3 class="mn-h tk-day">${lab(date)}${year ? ` ${lab(year)}` : ''}</h3>`;
}

const BODY =
  '<section class="mn-sec"><p class="tk-song"><b class="sn-title" dir="auto" data-slot="song"></b></p>' +
  '<p class="tk-note" data-slot="note"></p><ul class="sn-list" role="list" aria-label="Recordings" data-slot="list"></ul>' +
  '<p class="tk-none" data-slot="none"></p><div class="vh" role="status" data-slot="said"></div></section>' +
  '<section class="mn-sec" data-slot="all"><p data-slot="room"></p><div data-slot="foot"></div>' +
  '<p class="mn-note">Recordings are kept in this browser on this device and sent nowhere. They go when its data is cleared.</p></section>';

// ---------------------------------------------------------------- the part

/**
 * @param {HTMLElement} root  the sheet the view gives the part
 * @param {{ onAction: (action: import('./model.js').Action) => void, onTurn: () => void }} hooks
 * @returns {{ update: (state: import('./view.js').PartState) => void, destroy: () => void }}
 */
export function createTakesSheet(root, { onAction, onTurn }) {
  let titled = ''; // markup of the title of the song
  let made = new Map(); // id of a recording -> { says, item }: its Item, and what it was made of
  let today = ''; // the day it was then, by its name
  let heard = null; // { id, place }: the recording that was chosen last, and where in the sheet it stood

  const list = createList(root, {
    name: 'Recordings',
    body: BODY,
    kind: 'take',
    last: 'close',
    acts: {
      take(id) {
        heard = { id, place: list.placeOf(id) };
        onAction({ type: 'replay', open: true, id });
      },
    },
    onSave: (id, name) => onAction({ type: 'rename-take', id, name }),
    onForget: (id, from) => onAction(id ? { type: 'forget-take', id } : { type: 'forget-takes', all: from === ALL }),
    onAction,
    onTurn,
  });
  const { slots } = list;

  // The list is as it was left, and whoever works by keyboard goes on where they were (view.js).
  function comeBack({ id, place }) {
    const button = list.control(`take-${id}`);
    if (!button) return;
    root.querySelector('[data-focus-first]').removeAttribute('data-focus-first');
    button.dataset.focusFirst = '';
    // The view shows the sheet when all of it is written: before that nothing in it has a place.
    queueMicrotask(() => {
      if (button.getClientRects().length) list.putBack(id, place);
    });
  }

  // The items of the list. There may be hundreds, and it is drawn at every step: what says the same is not made again.
  function itemsOf({ takes, reading, now }) {
    const known = today === dayTitle(now, 0) ? made : new Map();
    today = dayTitle(now, 0);
    made = new Map(takes.map((take) => {
      const isRead = take.id === reading;
      const says = JSON.stringify([take, isRead]);
      const old = known.get(take.id);
      if (old && old.says === says) return [take.id, old];
      const { id, name } = take;
      const html = takeHtml(take, isRead);
      return [id, { says, item: { id, text: name, day: dayTitle(take.at, now), html, edit: (editing) => editedHtml(take, editing) } }];
    }));
    let last = '';
    return [...made.values()].map(({ item }) => {
      const over = item.day === last ? '' : dayHtml(item.day);
      last = item.day;
      return { ...item, over };
    });
  }

  return {
    update(state) {
      const { model } = state;
      const { menu } = model;
      if (!menu) return;
      const { takes, takesNote, room, reading } = menu;
      const opened = list.open(state);
      if (opened) titled = '';
      const title = textHtml(model.song.title);
      if (title !== titled) slots.song.innerHTML = title;
      titled = title;
      const turned = slots.note.textContent !== takesNote;
      put(slots.note, takesNote);
      put(slots.none, takes.length ? '' : model.recording === 'off' ? SWITCHED_OFF : NOTHING_YET);
      show(slots.list, takes.length > 0);
      show(slots.all, room.count > 0);
      put(slots.room, roomLine(room));
      list.draw(itemsOf(menu), { foot: footOf(forgetWays(menu)), turned });
      const said = reading ? READING : '';
      if (slots.said.textContent !== said) slots.said.textContent = said;
      if (opened && heard) comeBack(heard);
      // The list can be looked at while one is being heard: that one still leads back here.
      if (opened && !model.replay) heard = null;
    },
    destroy() {
      list.destroy();
    },
  };
}
