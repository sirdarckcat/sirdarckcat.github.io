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
 * WHAT IT PROMISES, beside what view-list.js promises of every sheet with a list that is edited in place
 * - A song is one large button that puts it on the stand. The title has two lines at most: the whole of it is in the field
 *   under Edit. What else is known of a song is said in words, also which one is on the stand.
 * - Before a song is deleted it is said what goes with it: the copy that is kept here, and its recordings. Keep stands where
 *   the first Delete was.
 * - What came of files is said in a live region of its own and announced politely; so is a passing notice (sheetHtml).
 *   Another file can be chosen while the last ones are being read: the controller takes them in turn.
 * - It reads no file and stores nothing: the Files go to the controller.
 *
 * Its style sheet is view-songs.css. The sheet is made like the menu's and takes the rules of `.part-menu` as well.
 */

import { iconSvg, textHtml } from './view-glyphs.js';
import { askHtml, createList, editHtml, fieldHtml, put, sheetBand, show } from './view-list.js';
import { cameHtml, fileHtml, filesOf, row } from './view-text.js';

const NAME = 'Songs';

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
export const bandWords = (layout) => sheetBand(NAME, layout).words;

/**
 * What else is to be known before a song is deleted.
 * @param {import('./model.js').SongEntry} song
 * @returns {string} 'The copy in this browser may be the only one you have. Its 5 recordings go too.'
 */
export function lossLine({ kept, takes }) {
  const why = kept ? 'The copy in this browser may be the only one you have.' : 'It would stay only until this page is closed.';
  if (!takes) return why;
  return `${why} ${takes === 1 ? 'Its recording goes too.' : `Its ${takes} recordings go too.`}`;
}

// ---------------------------------------------------------------- markup

const title = (song) => `<span class="sn-title" dir="auto">${textHtml(song.title)}</span>`;

function songHtml(song) {
  const pick = row({
    id: `song-${song.id}`,
    attrs: `data-act="song"${song.current ? ' aria-current="true"' : ''}`,
    title: title(song),
    sub: songLine(song),
  });
  return `${pick}${editHtml(song.id, song.title)}`;
}

// A song that is being edited, in its place in the list.
const editedHtml = (song, { text, asks }) => (
  asks ? `<b>${title(song)}</b>${askHtml('sn-why', 'Delete this song?', lossLine(song))}` : fieldHtml('Title', text)
);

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
  const list = createList(root, {
    name: NAME,
    body: BODY,
    kind: 'song',
    last: 'file',
    needsName: true,
    acts: { song: (id) => onAction({ type: 'song', id }) },
    onSave: (id, text) => onAction({ type: 'rename-song', id, title: text }),
    onForget: (id) => onAction({ type: 'forget-song', id }),
    onAction,
    onTurn,
  });
  const { slots } = list;
  let said = ''; // markup of what came of files
  let busy = false;

  function onChange(event) {
    if (event.target.type !== 'file') return;
    const files = filesOf(event.target);
    if (files.length) onAction({ type: 'import', files });
  }

  root.addEventListener('change', onChange);

  return {
    update(state) {
      const { menu } = state.model;
      if (!menu) return;
      if (list.open(state)) [said, busy] = ['', false];
      const news = saidHtml(menu);
      const isNews = news !== said;
      if (isNews) slots.said.innerHTML = news;
      put(slots.kept, keptLine(menu.songs));
      show(slots.all, menu.songs.length > 0);
      list.draw(menu.songs.map((song) => ({
        id: song.id, text: song.title, html: songHtml(song), edit: (editing) => editedHtml(song, editing),
      })), { turned: isNews });
      // What comes of files is said at the top. Whoever has scrolled away while they were read is left where they are.
      if (news && isNews && !busy && !list.isEditing()) slots.body.scrollTop = 0;
      said = news;
      busy = menu.importBusy;
    },
    destroy() {
      root.removeEventListener('change', onChange);
      list.destroy();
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
