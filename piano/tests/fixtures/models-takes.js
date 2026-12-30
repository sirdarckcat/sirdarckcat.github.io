// Models for the recordings (view-takes.js): none, one, five and three hundred, of this song and of others, with names at every limit,
// recordings that are not kept and why, one that is being read, one that is being edited, and what is asked before some are deleted.
// Opened as tests/views.html?fixture=takes:<name>; tests/view-takes.test.mjs goes through them all.
//
// Built with the tools of models.js (see its head), on the chart of the song; what has no name is as `takes` there has it. The names are
// made up.
import { takesNoteLine } from '../../words.js';
import { MARKUP, RIGHT_TO_LEFT, UNBROKEN } from './models-songs.js';

/** Every fixture of this file, in the order they are listed here. */
export const TAKES_FIXTURE_NAMES = Object.freeze([
  'list', 'one', 'empty', 'others', 'off', 'off-list', 'note', 'note-none', 'note-half', 'note-named', 'note-failed', 'note-older',
  'not-kept', 'broken-off', 'reading', 'names', 'years', 'many', 'notice', 'edit', 'edit-new', 'edit-not-kept', 'ask', 'ask-not-kept',
  'foot-song', 'foot-all', 'room-one',
]);

const BLANKS = 'Eighty letters with blanks in them, to see where a name is broken in a long list';
const DAY = [[18, 42], [18, 20], [12, 3], [8, 55], [7, 9]]; // the times of day, hours and minutes, of those of one day in `many`

/**
 * The fixtures of this file (TAKES_FIXTURE_NAMES).
 * @param {object} tools  from models.js fixtureTools()
 * @returns {Record<string, { model: object, press?: string[] }>}  `press`: the controls that lead to what is meant, by their data-id
 */
export function fixtures(tools) {
  const { model, practice, menu } = tools;
  const both = tools.chart('both', 0);
  const held = practice(both, { step: tools.stepIn(both, 9), state: 'paused', message: 'Paused. Nothing is counted.' });

  // The recordings over practice, which is held meanwhile.
  const over = (takes, more = {}, rest = {}) => ({
    model: model({ practice: held, menu: menu(both, held, { at: 'takes', takes, ...more }), ...rest }),
  });
  const others = { count: 12, songs: 3, bytes: 86e6, limit: 500e6 };
  const [newest, named, right, , left] = tools.takes();
  const at = (...moment) => new Date(...moment).getTime();
  const loose = [
    { ...newest, id: 'loose-2', at: at(2026, 11, 27, 19, 24), kept: false },
    { ...right, id: 'loose-1', at: at(2026, 11, 27, 19, 8), tempo: 0.7, kept: false },
  ];
  const unkept = [...loose, ...tools.takes()];

  const all = {};

  all.list = over(tools.takes(), { room: others });
  all.one = over([newest]);
  all.empty = over([]);
  all.others = over([], { room: { count: 7, songs: 2, bytes: 48e6, limit: 500e6 } });
  all.off = over([], {}, { settings: { replay: false } });
  all['off-list'] = over(tools.takes(), {}, { settings: { replay: false } });

  // Why something is not kept, each with the list as it is then.
  const page = { recording: 'page' };
  all.note = over(unkept, { takesNote: takesNoteLine('full'), room: { ...others, count: 80, bytes: 499e6 } }, page);
  all['note-none'] = over(loose, { takesNote: takesNoteLine('none') }, page);
  all['note-half'] = over(tools.takes(), { takesNote: takesNoteLine('half') }, page);
  all['note-named'] = over(tools.takes({ name: 'The one I like' }), { takesNote: takesNoteLine('named'), room: others }, page);
  all['note-failed'] = over(unkept, { takesNote: takesNoteLine('failed') });
  all['note-older'] = over(unkept, { takesNote: takesNoteLine('full', true), room: others }, page);
  all['not-kept'] = over(unkept, { room: others });

  // One that was broken off, and one that has a name although it was.
  all['broken-off'] = over([{ ...newest, rounds: 0, confirmed: 12 }, { ...named, rounds: 0, confirmed: 143 }, left]);
  all.reading = over(tools.takes(), { room: others, reading: named.id });

  // A song and its stretches may be called anything as well.
  const names = [UNBROKEN, MARKUP, RIGHT_TO_LEFT, BLANKS, 'B'].map((name, i) => ({
    ...newest, id: `a "quoted" <id> & more ${i}`, at: at(2026, 11, 27 - i, 18, 42), name, title: i % 2 ? UNBROKEN : BLANKS,
    seconds: 3720, hands: 'left', mode: 'along', tempo: 0.65, steps: 12840, confirmed: 11902, kept: i !== 0,
  }));
  const { song } = model();
  all.names = over([...names, { ...left, title: MARKUP }], { room: others }, { song: { ...song, title: BLANKS } });
  // Days that take more than a line on a small phone, in other years than that of now.
  const days = [[2026, 8, 23], [2025, 8, 24], [2025, 8, 10], [2024, 1, 28], [2019, 11, 31]];
  all.years = over(days.map((day, i) => ({ ...newest, id: `year-${i}`, at: at(...day, 23, 59) })));
  const kinds = tools.takes();
  all.many = over(Array.from({ length: 300 }, (_, i) => ({
    ...kinds[i % 5], id: `no-${i + 1}`, at: at(2026, 11, 27 - Math.floor(i / 5), ...DAY[i % 5]),
    name: i % 7 === 3 ? `Number ${i + 1}` : '',
  })), { room: { count: 340, songs: 4, bytes: 471e6, limit: 500e6 } });

  all.notice = over(tools.takes(), {}, {
    notice: { id: 5, text: 'That recording cannot be read any more.', short: 'That recording cannot be read any more.' },
  });

  // What is being edited, and what is asked about, is known to the part alone: its buttons lead there.
  all.edit = { ...all.list, press: [`edit-${named.id}`] };
  all['edit-new'] = { ...all.list, press: [`edit-${newest.id}`] };
  all['edit-not-kept'] = { ...all['not-kept'], press: ['edit-loose-2'] };
  all.ask = { ...all.list, press: [`edit-${named.id}`, 'ask'] };
  all['ask-not-kept'] = { ...all['not-kept'], press: ['edit-loose-2', 'ask'] };
  all['foot-song'] = { ...all.list, press: ['ask-song'] };
  all['foot-all'] = { ...all.list, press: ['ask-all'] };
  // One of another song is all there is.
  all['room-one'] = { ...over([], { room: { count: 1, songs: 1, bytes: 2e6, limit: 500e6 } }), press: ['ask-all'] };

  return all;
}
