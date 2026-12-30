// PROPOSAL (scratch): the sheet with the recordings.
import { iconSvg, textHtml } from './view-glyphs.js';
import { labelEm, wordRoom } from './view-pages.js';
import { esc, lab, row, sheetHtml } from './view-text.js';
const DAY = 86400000;
const dayOf = (at) => Math.floor(at / DAY); // the fixtures are in UTC
const clock = (at) => new Date(at).toISOString().slice(11, 16);
const dayTitle = (at, now) => {
  const away = dayOf(now) - dayOf(at);
  if (away === 0) return 'Today';
  if (away === 1) return 'Yesterday';
  const date = new Date(at);
  const day = date.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
  const rest = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return [day + ' ' + rest, date.getUTCFullYear() === new Date(now).getUTCFullYear() ? '' : String(date.getUTCFullYear())].filter(Boolean).join('|');
};
const long = (n) => (n >= 60 ? Math.floor(n / 60) + ' min' + (n % 60 ? ' ' + (n % 60) + ' s' : '') : n + ' s');
const title = (take) => take.name || clock(take.at) + ' \u00b7 ' + take.title;
// A stretch that was broken off is not held against all of its steps: that would read as a bad pass.
const wentLine = ({ rounds, confirmed, steps }) => (globalThis.AS_PLAN ? `${confirmed} of ${steps} right` : rounds > 0 ? `${confirmed} of ${steps} confirmed` : `${confirmed} confirmed\u00a0\u00b7 not to the end`);
const line = (take) => [
  take.name && clock(take.at) + ' \u00b7 ' + take.title, long(take.seconds), take.hands === 'right' ? 'right hand' : take.hands === 'left' ? 'left hand' : '',
  take.mode === 'along' && take.tempo < 1 ? Math.round(take.tempo * 100) + '% tempo' : '', wentLine(take),
  take.kept ? '' : 'until this page is closed',
].filter(Boolean).map((fact) => fact.split('\u00a0\u00b7 ').map((one) => one.replaceAll(' ', '\u00a0')).join('\u00a0\u00b7 ')).join('\u00a0\u00b7 ');
const button = (act, text, cls = '') => '<button type="button" class="btn' + (cls && ' ' + cls) + '" data-act="' + act + '" data-id="' + act + '">' + lab(text) + '</button>';
export function createTakes(root, { onAction }) {
  let editing = null;
  let state = null;
  const item = (take) => {
    if (editing && editing.id === take.id) {
      return '<li class="sn-edited" data-take="' + take.id + '">' + (editing.asks
        ? '<b><span class="sn-title">' + textHtml(title(take)) + '</span></b><p><b>Delete this recording?</b> It cannot be brought back.</p><div class="sn-ways">' + button('forget', 'Delete', 'sn-wide') + button('keep', 'Keep') + '</div>'
        : '<b class="tk-own">' + textHtml(clock(take.at) + ' \u00b7 ' + take.title) + '</b><label class="sn-field"><span>Name</span><input type="text" data-id="title" value="' + esc(take.name) + '"' + '"></label><p class="mn-note">With a name it stays until you delete it.</p><div class="sn-ways">' + button('save', 'Save', 'main') + button('cancel', 'Cancel') + button('ask', 'Delete') + '</div>') + '</li>';
    }
    return '<li data-take="' + take.id + '">' + row({ id: 'take-' + take.id, attrs: 'data-act="take"', title: (globalThis.NO_MARK ? '' : '<span class="tk-mark">' + iconSvg(state.model.menu.reading === take.id ? 'ring' : 'listen') + '</span>') + '<span class="sn-title" dir="auto">' + textHtml(title(take)) + '</span>', sub: state.model.menu.reading === take.id ? 'Reading the recording.' : line(take), tail: '' })
      + '<button type="button" class="btn sn-edit" data-act="edit" data-id="edit-' + take.id + '">' + lab('Edit') + '</button></li>';
  };
  const draw = () => {
    const { menu, song } = state.model;
    const days = new Map();
    for (const take of menu.takes) {
      const day = dayTitle(take.at, menu.now);
      days.set(day, [...(days.get(day) || []), take]);
    }
    const { count, songs, bytes, limit } = menu.room;
    const kept = menu.takes.filter((take) => take.kept).length;
    const room = count + ' recordings of ' + songs + ' songs, ' + Math.round(bytes / 1e6) + ' of ' + Math.round(limit / 1e6) + ' MB';
    root.innerHTML = sheetHtml('Recordings', '<section class="mn-sec"><p class="tk-song"><b>' + textHtml(song.title) + '</b></p>' + (menu.takesNote ? '<p class="tk-note">' + menu.takesNote + '</p>' : '')
      + (menu.takes.length ? [...days].map(([day, takes]) => '<h3 class="mn-h tk-day">' + day.split('|').map(lab).join('') + '</h3><ul class="sn-list">' + takes.map(item).join('') + '</ul>').join('')
        : '<p class="tk-none">' + (state.model.recording === 'off' ? 'Recording is switched off: \u201cRecord what I play\u201d in the menu, under Listening, switches it on.' : 'Play a few bars of this song, and you can hear them again from here.') + '</p>') + '</section>'
      + '<section class="mn-sec"><p>' + room + '</p><div class="mn-list tk-ways">' + (kept ? button('forget-song', 'Delete all of this song') : '') + (count > kept ? button('forget-all', 'Delete all') : '') + '</div>'
      + '<p class="mn-note">Recordings are kept in this browser on this device and sent nowhere. They go when its data is cleared.</p></section>', true);
    const { menu: sheet, page } = state.layout;
    const left = sheet.w - Math.min(page.pad, 24) - 12 - labelEm('Recordings') * page.head - 2 * 64;
    const [close, back] = ['Close', 'Menu'].map((word) => wordRoom(word, page));
    root.dataset.words = left < close ? 'none' : left < close + back ? 'close' : 'both';
    root.dataset.left = Math.round(left);
    const fit = Math.min(page.head, Math.floor((sheet.w - Math.min(page.pad, 24) - 12 - 2 * 64) / labelEm('Recordings')));
    root.querySelector('.mn-title').style.setProperty('--fs', fit + 'px');
    root.querySelector('.mn-notice').hidden = true;
  };
  root.addEventListener('click', (event) => {
    const el = event.target.closest('[data-act]');
    if (!el) return;
    const li = el.closest('li');
    const id = li ? li.dataset.take : '';
    const act = el.dataset.act;
    if (act === 'edit' || act === 'keep') editing = { id, asks: false };
    else if (act === 'ask') editing = { id, asks: true };
    else if (act === 'cancel') editing = null;
    else return void onAction({ type: act, id });
    draw();
  });
  return { update(next) { state = next; draw(); }, destroy() { root.replaceChildren(); } };
}
