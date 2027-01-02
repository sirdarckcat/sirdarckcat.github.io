// Models for the songs (view-songs.js): none, one and two hundred, songs with words, songs that are not kept, titles at every
// limit, what comes of files, a song that is being edited, and one that has recordings. Opened as
// tests/views.html?fixture=songs:<name>; tests/view-songs.test.mjs and tests/view-pages.test.mjs go through them all.
//
// Built with the tools of models.js (see its head), on the chart of the song. The sentences are written here in the
// manner of the controller's (words.js). The titles are made up, or are those of pieces that belong to everybody.

/** Every fixture of this file, in the order they are listed here. */
export const SONGS_FIXTURE_NAMES = Object.freeze([
  'none', 'one', 'four', 'many', 'long', 'busy', 'imported', 'error', 'mixed', 'not-kept', 'unreadable', 'notice',
  'edit', 'edit-long', 'delete', 'delete-unkept', 'delete-takes', 'delete-take',
]);

/** A title of 80 characters, the longest there is, without a blank. */
export const UNBROKEN = 'Nocturne_in_E_flat_major_Op.9_No.2_(arranged_for_small_hands)_final_version_FIVE';
/** A title from right to left: a lullaby for piano. */
export const RIGHT_TO_LEFT = '\u05e9\u05d9\u05e8 \u05e2\u05e8\u05e9 \u05dc\u05e4\u05e1\u05e0\u05ea\u05e8, \u05d2\u05e8\u05e1\u05d4 2';
/** A title that is no markup, whatever it looks like. */
export const MARKUP = 'Rock & roll <img src=x onerror="document.title=1"> \u2018live\u2019 </b></li>';

const MOODS = ['Morning', 'Evening', 'Little', 'Slow', 'Quick', 'Quiet', 'Northern', 'Winter', 'Summer', 'Old'];
const KINDS = ['waltz', 'march', 'study', 'lullaby', 'song without words', 'dance', 'prelude', 'barcarolle', 'round', 'romance'];

/**
 * The fixtures of this file (SONGS_FIXTURE_NAMES).
 * @param {object} tools  from models.js fixtureTools()
 * @returns {Record<string, { model: object, press?: string[] }>}  `press`: the controls that lead to what is meant, by their data-id
 */
export function fixtures(tools) {
  const { model, practice, menu } = tools;
  const both = tools.chart('both', 0);
  const held = practice(both, { step: tools.stepIn(both, 9), state: 'paused', message: 'Paused. Nothing is counted.' });

  const song = (id, title, more = {}) => ({ id, title, current: false, seconds: 0, lyrics: false, kept: true, ...more });
  const sleeves = (more = {}) => song('sleeves', 'Gr\u00fcne \u00c4rmel, langsam', { current: true, seconds: 214, lyrics: true, ...more });
  const ode = (more = {}) => song('ode', 'Ode to Joy', { seconds: 58, ...more });
  // The songs over practice, which is held meanwhile.
  const over = (songs, more = {}, rest = {}) => ({
    model: model({
      practice: held, song: titled(songs), menu: menu(both, held, { at: 'songs', songs, ...more }), ...rest,
    }),
  });
  // What is on the stand has the title it has in the list.
  function titled(songs) {
    const { song: info } = model();
    const { id, title } = songs.find((one) => one.current);
    return { ...info, id, title };
  }
  // The songs while nothing is on the stand.
  const alone = (songs, more = {}) => ({
    model: model({ screen: 'empty', chart: null, menu: { ...menu(both, null, { at: 'songs', songs, ...more }), sections: [] } }),
  });

  const four = () => [
    sleeves(),
    ode(),
    song('rag', 'Maple Leaf Rag (left hand alone, for practising)', { seconds: 262, kept: false }),
    song(tools.song.id, tools.song.title, { seconds: 153 }),
  ];

  const all = {};

  // The first visit: there is nothing to list.
  all.none = alone([]);
  const first = [ode({ current: true })];
  all.one = { model: model({ screen: 'start', song: titled(first), menu: menu(both, null, { at: 'songs', songs: first }) }) };
  all.four = over(four());
  all.many = over(Array.from({ length: 200 }, (_, i) => song(`no-${i + 1}`, `${MOODS[i % 10]} ${KINDS[(i >> 3) % 10]} no. ${i + 1}`, {
    current: i === 2, seconds: 61 + ((i * 37) % 400), lyrics: i % 5 === 0,
  })));
  all.long = over([
    song('unbroken', UNBROKEN, { current: true, seconds: 3729, lyrics: true, kept: false }),
    song('right-to-left', RIGHT_TO_LEFT, { seconds: 128 }),
    song('a "quoted" <id> & more', MARKUP, { seconds: 95 }),
    song('short', 'B', { seconds: 0.4 }),
    song('blanks', 'A title of eighty letters with blanks in it, to see where the words are broken.', { seconds: 401 }),
  ]);
  all.busy = over([sleeves()], { importBusy: true });
  all.imported = over(four(), { imported: '3 songs added. 1 was there already.' });
  all.error = over([sleeves()], {
    importError: '\u201cshopping list.txt\u201d is not a MIDI file. Choose one that ends in .mid, .midi or .kar.',
  });
  // Some of the files were songs and some were none, and others are being read already.
  all.mixed = over(four(), {
    importBusy: true,
    imported: '3 songs added.',
    importError: '\u201cscan.pdf\u201d is not a MIDI file. 2 others could not be read either.',
  });
  all['not-kept'] = over([sleeves({ kept: false }), ode({ kept: false })], {
    storage: 'This browser keeps nothing for this page. Settings last until the page is closed.',
  });
  // A song whose file can no longer be read is there to be deleted, and none is on the stand.
  all.unreadable = alone([ode()], { importError: '\u201cOde to Joy\u201d can no longer be read. Open its file again.' });
  all.notice = over(four(), {}, {
    notice: { id: 5, text: 'The microphone was unplugged. Another one is used now.', short: 'Another microphone is used.' },
  });

  // Which song is being edited is known to the part alone: its buttons lead there.
  all.edit = { ...all.four, press: ['edit-sleeves'] };
  all['edit-long'] = { ...all.long, press: ['edit-unbroken'] };
  all.delete = { ...all.four, press: ['edit-ode', 'ask'] };
  all['delete-unkept'] = { ...all.four, press: ['edit-rag', 'ask'] };
  // What has been recorded of a song goes with it.
  const recorded = (takes) => over([sleeves(), ode({ takes })], { room: { count: takes, songs: 1, bytes: takes * 6e6, limit: 500e6 } });
  all['delete-takes'] = { ...recorded(5), press: ['edit-ode', 'ask'] };
  all['delete-take'] = { ...recorded(1), press: ['edit-ode', 'ask'] };

  return all;
}
