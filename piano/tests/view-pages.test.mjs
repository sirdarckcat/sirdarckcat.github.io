// The pages (view-pages.js), the keyboard on them (view-board.js) and the first bars in its place (view-opening.js), the menu
// (view-menu.js) and index.html.
//
// First what is pure, in Node: how wide a text is reckoned to be, which wording a footer takes, what the start page
// offers, how its two choices stand and what of it gives way in a low window, how the sound check shares out its height, the
// counts and the marked part of a summary, the numbers and words of the menu, and the sentences that name a note, in letters
// and in Do Re Mi.
// Then the parts in a real browser (Chromium through Playwright), on the fixture page tests/views.html: every fixture of a
// page or of the menu (those of tests/fixtures/models.js and those of tests/fixtures/models-pages.js) at nine sizes and in
// both themes: no script errors, no request outside the page's own files, nothing outside its rectangle or over a
// neighbour, no line cut at the foot, every control a real one of 48 px or more, contrast from computed colours, and what is
// marked exactly what the fixture says. Then what the parts do when they are used: the actions they send, the focus and the
// place they keep, and that nothing is written again that did not change. Last, how the page loads, and what it says when it
// cannot.
//
// Run with: node --test piano/tests/view-pages.test.mjs
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadScore, onScore, scoreFacts, scoreFor, scoreReady } from '../score-load.js';
import { boardFor, boardWindows } from '../view-board.js';
import { NOTE_NAMES, noteName } from '../theory.js';
import { buildDisplay, chartFacts, letterKeys, letterStarts, PIANO, whiteIndex } from '../view-data.js';
import { ICONS, nameSvg, nameWidth, STATUS_ICON, textHtml } from '../view-glyphs.js';
import { layoutFor, MIN_TEXT } from '../view-layout.js';
import {
  advanceWords, canCheck, chordExample, inputWords, lettersWords, loopPlan, STEPPERS, stepValue, tempoWords, transposeWords,
} from '../view-menu.js';
import { openingFor } from '../view-opening.js';
import {
  askPlan, bandPlan, barWords, captionEm, checkPlan, checkWords, chordsHtml, emptyPlan, firstRoom, followStrike, footerPlan, foundHeight,
  LADDER, labelEm, labelSize, ladderLit, leadPlan, linesOf, menuRoom, openingStep, partPlan, picksPlan, songsRoom, startPlan, startWays,
  summaryPlan, tallyOf, tallyPlan, tallyWords, titlePlan, troubleHeading, waysPlan, wrapLabel,
} from '../view-pages.js';
import {
  fileHtml, inTwo, keptHtml, leadOf, NAMES_TITLE, namesEm, namesHtml, SCORE_FULL, SCORE_LOST, SCORE_NEVER, SCORE_TITLE, SCORE_TURN,
  scoreHtml, segment, sentenceHtml, sentenceName, toggle, whereIsKey,
} from '../view-text.js';
import { barsTitle, checkNote, INPUT_ABOUT, lengthWords, listOf, RECORDED, takesLine, titleFromFileName } from '../words.js';
import { ACCENTED, cutAway } from './fixtures/cut-away.js';
import { checkModel } from './fixtures/fake-view.js';
import { fixtures as givenFixtures, fixtureTools, HOST_ERROR_CODES, MIC_ERROR_CODES } from './fixtures/models.js';
import { fixtures as ownFixtures, PAGES_FIXTURE_NAMES } from './fixtures/models-pages.js';
import { fixtures as songsFixtures } from './fixtures/models-songs.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { chromium, until, withoutWorker } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// What the start page says over its button of the microphone: while the browser asks for it, while the page around asks, and once
// that has allowed it.
const ASKED = Object.freeze({
  browser: 'The browser is asking. Choose Allow when it asks for the microphone.',
  asks: 'Claude is asking. Choose Allow, then press the button once more.',
  allowed: 'Claude allows it now. Press the button once more.',
});
// Phones upright and on their side, tablets, a laptop.
const SIZES = [[360, 640], [390, 664], [390, 844], [844, 390], [640, 360], [768, 1024], [1024, 768], [1200, 608], [1440, 900]];
// The same, and the smallest windows a phone leaves between the bars of its browser. (One of 750 x 319 is drawn as this,
// a little smaller: view-layout.js MIN_SIDE.)
const CHECK_SIZES = [[375, 553], [750, 320], ...SIZES];
// Where the foot of a page is looked at: the windows that phones, tablets and laptops leave, and in steps from the narrowest to
// the widest and from the lowest to the tallest, so that every line of a page comes to the edge.
const FOOT_SIZES = [
  [320, 568], [360, 640], [375, 667], [390, 664], [390, 844], [844, 390], [768, 1024], [1024, 768], [1200, 608], [1366, 657],
  [1440, 900], [1512, 860],
  ...[320, 360, 375, 390, 412, 600, 768, 1024, 1366, 1512, 1920].flatMap((width, i) => (
    Array.from({ length: 6 }, (_, at) => [width, 480 + 11 * i + 117 * at]))),
];
const THEMES = ['light', 'dark'];

// ------------------------------------------------------------------------------------------ the fixtures

// Built here as the fixture page builds them, so that what the browser shows can be held against the Model.
const tools = fixtureTools(songFrom(readFileSync(SONG_FILE)));
const given = givenFixtures(tools);
const own = ownFixtures(tools);
const isMine = (fixture) => Boolean(fixture.model) && (fixture.model.screen !== 'practice' || fixture.model.menu !== null);
/** Every fixture that shows a page, the menu or the songs: name (as the fixture page takes it) -> fixture. */
const FIXTURES = new Map([
  ...Object.entries(given).filter(([, fixture]) => isMine(fixture)),
  ...Object.entries(own).map(([name, fixture]) => [`pages:${name}`, fixture]),
  // How they look is looked at here, with the menu, whose rules they take. What they say and do: view-songs.test.mjs.
  ...Object.entries(songsFixtures(tools)).map(([name, fixture]) => [`songs:${name}`, fixture]),
]);
const layoutAt = (width, height, model = given.start.model) => (
  layoutFor(width, height, { screenKeys: model.input.source === 'keys', names: model.settings.names })
);
await loadScore(); // as on the page a moment after it stands
/** Whether a song has room as sheet music in a window. */
const sheetIn = ({ chart, settings, input }, width, height) => Boolean(layoutFor(width, height, {
  ...chartFacts(chart), screenKeys: input.source === 'keys', names: settings.names, pause: settings.mode === 'follow', score: 'staff',
  chordNames: settings.chordNames, staff: scoreFacts(chart), scoreFor,
}).score);
/** What is said where sheet music has been chosen for a song that has no room for it. */
const lackIn = (model, width, height) => {
  if (model.settings.score !== 'staff' || !model.chart || sheetIn(model, width, height)) return '';
  return height > width && sheetIn(model, height, width) ? SCORE_TURN : SCORE_FULL;
};

// ====================================================================================== pure: view-pages.js

test('the fixtures of this part: every one is a page or the menu, and the names are the ones listed', () => {
  assert.deepEqual(Object.keys(own), [...PAGES_FIXTURE_NAMES]);
  for (const [name, fixture] of Object.entries(own)) {
    assert.ok(isMine(fixture), `${name} shows neither a page nor the menu`);
    assert.deepEqual(checkModel(fixture.model), [], name);
  }
  for (const screen of ['loading', 'empty', 'start', 'soundcheck', 'trouble', 'summary']) {
    assert.ok([...FIXTURES.values()].some((fixture) => fixture.model.screen === screen), `no fixture for the ${screen} page`);
  }
  assert.ok(FIXTURES.size >= 45, `only ${FIXTURES.size} fixtures`);
});

test('labelEm: an upper estimate of the width of a label, in em', () => {
  assert.equal(labelEm(''), 0);
  assert.equal(labelEm('again'), labelEm('AGAIN'), 'small letters count as their capitals');
  assert.ok(labelEm('I') < labelEm('M') && labelEm('M') < labelEm('W'));
  assert.ok(Math.abs(labelEm('11') - 2 * labelEm('1')) < 1e-9, 'the width of a text is the sum of its letters');
  // Measured in the browser where the fallback face is used. The estimate is never under it.
  for (const [label, em] of [['THE ENTERTAINER', 7.9], ['BREEZE FROM ALABAMA', 10.45], ['TURN ON THE MICROPHONE', 11.94]]) {
    assert.ok(labelEm(label) >= em && labelEm(label) < em * 1.12, `${label}: ${labelEm(label)} em for ${em}`);
  }
  assert.ok(labelEm('\u00e9') >= 0.7, 'a glyph the table does not know is taken to be wide');
  assert.ok(labelEm('\u591c\u66f2\uc6d4\ud83c\udfb9') >= 4, 'Chinese, Japanese, Korean and an emoji as wide as they are high');
  assert.equal(labelEm('Cafe\u0301 \u0635\u064e'), labelEm('Caf\u00e9 \u0635'), 'an accent written by itself takes no room');
});

test('labelSize: the size liked when the text fits, the largest that fits otherwise, never under the least', () => {
  assert.equal(labelSize('Again', 400, 32), 32);
  const tight = labelSize('Turn on the microphone', 300, 32);
  assert.ok(tight < 32 && tight >= 22);
  assert.ok(labelEm('Turn on the microphone') * tight <= 300, 'it fits at the size given');
  assert.ok(labelEm('Turn on the microphone') * (tight + 1) > 300, 'and would not one px larger');
  assert.equal(labelSize('A title far too long to fit in any band whatever is done to it', 200, 40), 22);
  assert.equal(labelSize('Too long for this', 20, 18, 22), 18, 'a size liked under the least is kept');
  assert.equal(labelSize('', 10, 30), 30);
});

test('wrapLabel: a long heading in lines that fit, three at most, in any script', () => {
  assert.deepEqual(wrapLabel('BREEZE FROM ALABAMA', 358, 42), ['BREEZE FROM', 'ALABAMA']);
  assert.deepEqual(wrapLabel('BREEZE FROM ALABAMA', 1000, 42), ['BREEZE FROM ALABAMA']);
  assert.deepEqual(wrapLabel('  Prelude   in C ', 1000, 40), ['Prelude in C'], 'spaces are tidied');
  assert.deepEqual(wrapLabel('', 300, 40), []);
  const long = 'Nocturne in E flat major opus 9 number 2 arranged for two hands by the teacher v3';
  const lines = wrapLabel(long, 328, 40);
  assert.equal(lines.length, 3);
  assert.equal(lines.join(' '), long, 'nothing is lost: what does not fit stays on the last line');
  assert.ok(lines.slice(0, 2).every((line) => labelEm(line) * 40 <= 328), 'every line but the last fits');
  assert.ok(labelEm(lines[2]) * 40 > 328, 'the last is left to be cut');
  assert.deepEqual(wrapLabel(long, 328, 40, 1), [long]);
  assert.equal(wrapLabel(long, 328, 40, 99).every((line) => labelEm(line) * 40 <= 328), true);
  // A word that is wider than a line is broken where the line is full, as a title is that has no spaces: nothing of it is lost, and
  // no letter is parted from its accent or an emoji torn.
  assert.deepEqual(wrapLabel('A Supercalifragilistic piece', 200, 40), ['A', 'Superca', 'lifragilistic piece']);
  assert.deepEqual(wrapLabel('\u591c\u66f2\u7b2c\u4e8c\u756a\u5909\u30db\u9577\u8abf', 328, 42), [
    '\u591c\u66f2\u7b2c\u4e8c\u756a\u5909\u30db', '\u9577\u8abf',
  ]);
  for (const letter of ['x\u0323\u0301', '\u{1f469}\u200d\u{1f3a4}', '\u{1f1eb}\u{1f1f7}']) {
    const pieces = wrapLabel(letter.repeat(30), 200, 40, 99);
    assert.ok(pieces.length > 2 && pieces.join('') === letter.repeat(30).normalize('NFC'), JSON.stringify(pieces));
    assert.ok(pieces.every((one) => one.length % letter.normalize('NFC').length === 0 && labelEm(one) * 40 <= 200), JSON.stringify(pieces));
  }
});

test('captionEm and linesOf: how wide a sentence is in the bold body face, and how many lines it takes', () => {
  assert.equal(captionEm(''), 0);
  // Helvetica Bold: 'confirmed' is 4.834 em wide, 'Moved on' 4.667 (with its capital at 0.833).
  assert.ok(Math.abs(captionEm('confirmed') - 4.834 * 1.08) < 1e-9);
  assert.ok(captionEm('Moved on') >= 4.667 && captionEm('Moved on') < 4.667 * 1.1);
  assert.ok(captionEm('Confirmed') > captionEm('confirmed'), 'a capital is wider than its small letter');
  assert.ok(Math.abs(captionEm('In time') - 3.223 * 1.08) < 1e-9, 'but a capital I is as narrow as it is');
  assert.ok(captionEm('\u00e9\u00e9') >= 1.6, 'a letter the table does not hold is taken to be wide');

  assert.equal(linesOf('Now', 10, 25), 1, 'a word is never broken');
  const asked = 'Once more: B\u266d, the first B\u266d below middle C.';
  assert.deepEqual(
    [linesOf(asked, 328, 25), linesOf(asked, 702, 25)], [2, 1],
    'the longest sentence of the sound check on a phone, upright and on its side',
  );
  assert.equal(linesOf('a b c', 0.8 * 25, 25), 3);
});

test('footerPlan: one line, the fullest wording that fits, the lesser button shortened first', () => {
  const again = { forms: [{ text: 'Check again' }, { text: 'Again' }] };
  const start = {
    forms: [{ text: 'Start playing', icon: 'next' }, { text: 'Start playing' }, { text: 'Start', icon: 'next' }, { text: 'Start' }],
    main: true,
  };

  const wide = footerPlan([again, start], 1360, 35);
  assert.deepEqual(wide, { size: 35, forms: [{ text: 'Check again', icon: '' }, { text: 'Start playing', icon: 'next' }], fits: true });

  const phone = footerPlan([again, start], 358, 32);
  assert.deepEqual(
    phone.forms,
    [
      { text: 'Again', icon: '' }, { text: 'Start playing', icon: 'next' },
    ],
    'the lesser button is shortened, the main one keeps its words and its mark',
  );
  assert.ok(phone.fits && phone.size >= 22 && phone.size <= 32, `size ${phone.size}`);
  // What it chose fits: the labels at that size, the marks, the padding and the gap.
  const used = phone.forms.reduce((sum, form) => sum + 34 + (form.icon ? 38 : 0) + labelEm(form.text) * phone.size, 10);
  assert.ok(used <= 358 + 0.5, `${used} px in 358`);
  // At 360 px the mark goes before a word does.
  assert.deepEqual(footerPlan([again, start], 328, 31).forms, [{ text: 'Again', icon: '' }, { text: 'Start playing', icon: '' }]);

  // A single button is set as large as liked when it fits, and smaller when it does not.
  assert.equal(footerPlan([{ forms: [{ text: 'Skip the check' }, { text: 'Skip' }], main: true }], 328, 31).size, 31);
  const big = footerPlan(
    [{ forms: [{ text: 'Turn on the microphone', icon: 'mic' }, { text: 'Turn on the microphone' }], main: true }], 328, 31,
  );
  assert.equal(big.fits, true);
  assert.equal(big.forms[0].text, 'Turn on the microphone', 'the wording of the big button holds at 360 px');
  assert.ok(labelEm('Turn on the microphone') * big.size + 34 + (big.forms[0].icon ? 38 : 0) <= 328.5);

  // Nothing fits: it says so, and gives the least size with the shortest wording.
  const none = footerPlan([{ forms: [{ text: 'A label that cannot fit a narrow place at all' }], main: true }], 120, 31);
  assert.deepEqual([none.fits, none.size], [false, 22]);
});

test('bandPlan: the heading at its size, a second label only where there is room, Songs and Menu with their words from 600 px', () => {
  const phone = layoutAt(390, 844);
  const desk = layoutAt(1440, 900);
  const bare = { songs: false, caption: false };
  assert.deepEqual(bandPlan({ title: 'Sound check', sub: '1 of 4 heard' }, desk), { size: desk.page.head, sub: true, ...bare });
  assert.deepEqual(
    bandPlan({ title: 'Sound check', sub: '1 of 4 heard' }, phone), { size: phone.page.head, sub: false, ...bare },
    'no room for that beside the heading on a phone',
  );
  // The short count has its place on every phone, for which the heading gives a sixth of its size at most.
  for (const [width, height] of CHECK_SIZES) {
    const layout = layoutAt(width, height);
    const plan = bandPlan({ title: 'Sound check', sub: '1 of 4' }, layout);
    assert.ok(plan.sub && plan.size >= (layout.page.head * 5) / 6, `${width}x${height}: ${JSON.stringify(plan)}`);
  }
  assert.equal(bandPlan({ title: 'Piano', menu: true }, phone).caption, false);
  assert.equal(bandPlan({ title: 'Piano', menu: true }, desk).caption, true);
  const long = bandPlan({ title: 'Part A, the second time round with the long ending (take 2)', menu: true }, phone);
  assert.deepEqual([long.size, long.sub], [22, false], 'a heading far too long is set at the least size and cut by the style sheet');
});

test('bandPlan: Songs stands beside Menu wherever the heading keeps its size and is whole, beside "Piano" in every window', () => {
  for (let width = 320; width <= 1600; width += 1) {
    for (const height of [320, 360, 568, 640, 800, 1024]) {
      const layout = layoutAt(width, height);
      const { page } = layout;
      for (const title of ['Piano', 'Part A 1', 'Bars 9\u201316', 'Middle theme', 'The second time round']) {
        const plan = bandPlan({ title, menu: true, songs: true }, layout);
        const where = `${title} in ${width}x${height}: ${JSON.stringify(plan)}`;
        if (title === 'Piano') assert.deepEqual(plan, { size: page.head, sub: false, songs: true, caption: width >= 600 }, where);
        // It costs the heading nothing, and is left out only where it would.
        const room = width - 2 * page.pad - menuRoom(layout) - 12;
        assert.equal(plan.size, labelSize(title, room, page.head), where);
        assert.equal(plan.songs, labelEm(title) * plan.size + songsRoom(layout) <= room, where);
      }
    }
  }
  assert.equal(bandPlan({ title: 'The second time round', menu: true, songs: true }, layoutAt(390, 844)).songs, false);
  assert.equal(bandPlan({ title: 'The second time round', menu: true, songs: true }, layoutAt(1024, 768)).songs, true);
  assert.equal(bandPlan({ title: 'Piano', menu: true }, layoutAt(1024, 768)).songs, false, 'and only on the pages that ask for it');
});

test('bandPlan: the choice of the names has a place in the band beside the heading and the count, on no phone held upright', () => {
  const band = (names) => ({ title: 'Sound check', sub: '4 of 4', names });
  const fits = (width, height) => bandPlan(band('letters'), layoutAt(width, height)).sub;
  for (const [width, height] of CHECK_SIZES) assert.equal(fits(width, height), width >= 640, `${width}x${height}`);
  // It takes its width from the heading, the same in whichever names are in force.
  const layout = layoutAt(640, 360);
  assert.deepEqual(bandPlan(band('solfege'), layout), bandPlan(band('letters'), layout));
  assert.ok(bandPlan(band('letters'), layout).size <= bandPlan(band(''), layout).size);
  const { page } = layout;
  const used = 2 * page.pad + (labelEm('Sound check') + 0.7 * labelEm('4 of 4')) * bandPlan(band('letters'), layout).size + 16
    + namesEm() * page.head * 0.7 + 4 * 14 + 2 * 3;
  assert.ok(used <= 640, `${used} px in 640`);
  assert.ok(menuRoom(layout) > 64, 'the band of the other pages is as it was: Menu at its end');
});

test('startPlan: the way in chosen last is the big button; a first visit gets the microphone and the long page', () => {
  const first = startPlan(given.start.model);
  assert.deepEqual(first, { main: 'mic', others: ['midi', 'keys', 'listen'], returning: false, setup: [], waiting: '' });

  const back = startPlan(given['start-returning'].model);
  assert.deepEqual(back, {
    main: 'midi', others: ['mic', 'keys', 'listen'], returning: true, setup: ['Right hand', 'Play along', '70%'], waiting: '',
  });

  const noMidi = startPlan(own['start-no-midi'].model);
  assert.deepEqual([noMidi.main, noMidi.others], ['mic', ['keys', 'listen']], 'no MIDI keyboard where the browser has none');
  // The setting says MIDI, the browser has none: the microphone, not a button that cannot work.
  const lost = startPlan({ ...given['start-returning'].model, input: { source: 'none', status: 'off', midiAvailable: false } });
  assert.deepEqual([lost.main, lost.others, lost.returning], ['mic', ['keys', 'listen'], true]);
  // Nor the microphone where the page around gives none: the way to it says why, and stays among the others.
  const never = own['start-claude-never'].model;
  assert.equal(never.settings.input, 'mic');
  assert.deepEqual([startPlan(never).main, startPlan(never).others], ['keys', ['mic', 'listen']]);
  const played = { ...never, input: { ...never.input, midiAvailable: true }, settings: { ...never.settings, input: 'midi' } };
  assert.deepEqual([startPlan(played).main, startPlan(played).others], ['midi', ['mic', 'keys', 'listen']]);

  const keys = startPlan(own['start-keys'].model);
  assert.deepEqual([keys.main, keys.others], ['keys', ['mic', 'midi', 'listen']]);
  assert.deepEqual(keys.setup, ['Left hand', 'Play along', '55%', 'Down 3 semitones', 'Whole song', 'Loop']);

  // Who has been here before is for the controller to say: settings changed on a first visit take nothing away.
  const changed = startPlan(own['start-changed'].model);
  assert.deepEqual([changed.returning, changed.setup], [false, ['Right hand', 'Follow']]);
  const settings = given.start.model.settings;
  const known = startPlan({ ...given.start.model, start: { returning: true, place: '' } });
  assert.deepEqual([known.returning, known.setup], [true, ['Both hands', 'Follow']]);
  // Whoever listened last: the big button starts an input, and that means Follow at no tempo of its own.
  const listened = { ...given.start.model, start: { returning: true, place: '' }, settings: { ...settings, mode: 'listen', tempo: 0.5 } };
  assert.deepEqual(startPlan(listened).setup, ['Both hands', 'Follow']);

  assert.equal(startPlan(own['start-asking'].model).waiting, 'mic');
  const cannot = { ...given.start.model, input: { source: 'midi', status: 'starting', midiAvailable: false } };
  assert.equal(startPlan(cannot).waiting, '', 'not for an input that cannot be');
});

test('openingStep: the first step of the bar that the start page names', () => {
  const { chart } = given['start-returning'].model;
  const at = openingStep('Part A 2 \u00b7 Bar 12', chart);
  assert.deepEqual([chart.sections[chart.steps[at].section].name, chart.steps[at].bar, chart.steps[at - 1].bar], ['Part A 2', 12, 11]);
  assert.equal(openingStep('', chart), 0, 'no place is the beginning');
  assert.equal(openingStep('Coda \u00b7 Bar 900', chart), 0, 'and so is one the song does not have');
});

test('titlePlan and firstRoom: a long title takes lines, and the keyboard of the start page gives way to them', () => {
  const desk = layoutAt(1440, 900);
  assert.deepEqual(titlePlan('BREEZE FROM ALABAMA', desk).lines, ['BREEZE FROM ALABAMA']);
  // On a phone a line is dear: one line, a third smaller at most.
  for (const [width, height] of [[360, 640], [390, 844], [430, 932]]) {
    const layout = layoutAt(width, height);
    const phone = titlePlan('BREEZE FROM ALABAMA', layout);
    assert.deepEqual([phone.lines.length, phone.size >= 28], [1, true], `${width}x${height}: ${JSON.stringify(phone)}`);
    const short = titlePlan('THE ENTERTAINER', layout);
    assert.ok(short.lines.length === 1 && short.size >= phone.size * 1.2, `a short one is larger: ${JSON.stringify([short, phone])}`);
    const longer = titlePlan('BREEZE FROM ALABAMA FOR FOUR HANDS', layout);
    assert.ok(longer.lines.length > 1 && longer.size >= 38, `large on two lines rather than small on one: ${JSON.stringify(longer)}`);
  }
  assert.ok(titlePlan('BREEZE FROM ALABAMA FOR FOUR HANDS', layoutAt(768, 1024)).lines.length > 1);
  // A line less is worth a fifth of the size, and a word is not broken that is whole at a size like that of a title on one line.
  for (const [width, height] of [[320, 568], [360, 640], [375, 667], [390, 844], [430, 932]]) {
    const at = (words) => titlePlan(words, layoutAt(width, height));
    assert.deepEqual(at('The Entertainer with verses').lines, ['The Entertainer', 'with verses'], `${width}x${height}`);
    assert.deepEqual(at('Four little Schwanengesang songs').lines, ['Four little', 'Schwanengesang', 'songs'], `${width}x${height}`);
    assert.ok(at('The Entertainer with verses').size >= 0.8 * layoutAt(width, height).type.label * 1.3 - 0.5, `${width}x${height}`);
  }
  const { title } = own['start-long-title'].model.song;
  for (const [width, height] of CHECK_SIZES) assert.equal(titlePlan(title, layoutAt(width, height)).lines.length, 3, `${width}x${height}`);

  for (const [width, height] of [[375, 553], [390, 844], [844, 390], [640, 360]]) {
    assert.equal(firstRoom(layoutAt(width, height), 1), 0, `none at ${width}x${height}`);
  }
  for (const [width, height] of [[768, 1024], [1024, 768], [1366, 650], [1440, 900]]) {
    const room = firstRoom(layoutAt(width, height), 1);
    assert.ok(room >= 160 && room <= 360, `${width}x${height}: ${room}`);
  }
  assert.ok(firstRoom(layoutAt(1024, 768), 3) < firstRoom(layoutAt(1024, 768), 1), 'less under a title of three lines');
  assert.equal(firstRoom(layoutAt(1366, 650), 3), 0, 'and none where that leaves too little');
});

test('emptyPlan: all of the first page is in sight, with a keyboard, from 320 x 568 upright and from 640 x 340 on its side', () => {
  const at = (width, height) => emptyPlan({ error: '', said: '' }, layoutAt(width, height));
  const sizes = [[320, 568], [360, 540], [375, 553], [412, 732], [540, 720], [600, 960], [640, 340], [932, 430], [1024, 600], [1920, 1080]];
  for (const [width, height] of [...sizes, ...CHECK_SIZES].filter(([, high]) => high >= 340)) {
    const layout = layoutAt(width, height);
    const plan = at(width, height);
    const where = `${width}x${height}: ${JSON.stringify(plan)}`;
    assert.equal(plan.title.lines.join(' '), 'Learn a song at the piano', where);
    assert.ok(plan.title.lines.every((line) => labelEm(line) * plan.title.size <= waysPlan(layout).lead), where);
    assert.ok(plan.spare >= 0 && plan.board >= 104 && plan.board <= 360, where);
    // On its side a phone has a line for the heading where that spares the keyboard, and as large as that lets it be.
    assert.ok(plan.title.size >= Math.min(layout.type.label, layout.page.low ? 22 : 25), where);
    assert.ok(!layout.page.low || (plan.tight && !plan.asked), where);
  }
  // A poster where there is room for one.
  for (const [width, height] of [[768, 1024], [820, 1180], [1280, 720], [1440, 900]]) {
    const { title, asked, tight } = at(width, height);
    assert.ok(title.size > 2.4 * layoutAt(width, height).type.label && asked && !tight, `${width}x${height}: ${title.size}`);
  }
  // Lower than that the keyboard goes, and only then something of the rest is under the edge.
  for (const [width, height] of [[320, 480], [568, 320], [750, 320]]) {
    assert.deepEqual([at(width, height).board, at(width, height).spare >= 0], [0, true], `${width}x${height}`);
  }
  assert.deepEqual([at(320, 320).board, at(320, 320).spare < 0], [0, true]);
});

test('emptyPlan: what is said under the button takes its room from the keyboard alone', () => {
  const said = [
    { error: 'That is not a MIDI file. Choose a file that ends in .mid or .midi.', said: '' },
    { error: `3 files could not be used. ${'A long name of a file '.repeat(4)}: That is not a MIDI file.`, said: '2 songs added.' },
  ];
  for (const [width, height] of [[320, 320], [320, 568], [360, 540], [640, 340], [932, 430], ...CHECK_SIZES]) {
    const layout = layoutAt(width, height);
    const plain = emptyPlan({ error: '', said: '' }, layout);
    let last = plain.board + plain.spare;
    for (const opening of said) {
      const plan = emptyPlan(opening, layout);
      const where = `${width}x${height}: ${JSON.stringify([plain, plan])}`;
      const over = ({ title, tight, asked }) => ({ title, tight, asked });
      assert.deepEqual(over(plan), over(plain), where);
      assert.ok(plan.board <= plain.board && (!plan.board || plan.board >= 104), where);
      assert.ok(plan.board + plan.spare <= last, `${where}: the more is said the less is left`);
      last = plan.board + plan.spare;
    }
  }
});

test('waysPlan: the other ways in stand beside the lead where the page has two columns, and on a phone on its side', () => {
  const at = (width, height) => {
    const { beside, lead, ways, brief } = waysPlan(layoutAt(width, height));
    return { beside, lead, ways, brief };
  };
  assert.deepEqual(at(390, 844), { beside: false, lead: 358, ways: 358, brief: false });
  assert.deepEqual(at(768, 1024), { beside: false, lead: 720, ways: 720, brief: false });
  assert.deepEqual(at(844, 390), { beside: true, lead: 420, ways: 344, brief: true });
  assert.deepEqual(at(640, 360), { beside: true, lead: 308, ways: 252, brief: true });
  assert.deepEqual(at(1440, 900), { beside: true, lead: 717, ways: 587, brief: false });
  assert.equal(at(568, 320).beside, false, 'too narrow for two');
  assert.deepEqual(
    [at(375, 553).brief, at(360, 640).brief, at(390, 664).brief], [true, true, true],
    'three small ones in a line where the height is short',
  );
  // A line on which something is chosen: high enough for a finger, and quieter than the big button.
  for (const [width, height] of CHECK_SIZES) {
    const layout = layoutAt(width, height);
    const { pick } = waysPlan(layout);
    assert.ok(pick >= 48 && pick <= layout.page.button * 0.8, `${width}x${height}: ${pick} beside a button of ${layout.page.button}`);
  }
});

test('startWays and picksPlan: the two choices of the start page, one under the other, side by side, or on a line of their own', () => {
  // What stands where in every window, and on how many lines its words.
  const at = (width, height) => {
    const layout = layoutAt(width, height);
    const { side, titles, words } = picksPlan(layout);
    return [startWays(layout).line ? 'line' : side ? 'side' : 'under', titles, words].join(' ');
  };
  const SEEN = {
    '360x640': 'under 2 2', '375x553': 'under 2 2', '390x844': 'under 2 2', '430x932': 'under 2 1',
    '640x360': 'line 2 2', '750x320': 'line 1 1', '844x390': 'line 1 1', '932x430': 'line 1 1',
    '768x1024': 'under 1 1', '1024x768': 'under 1 1', '1200x608': 'under 1 1', '1440x900': 'under 1 1', '1920x1080': 'side 1 1',
  };
  for (const [size, seen] of Object.entries(SEEN)) assert.equal(at(...size.split('x').map(Number)), seen, size);
  assert.equal(at(560, 320), 'under 1 1', 'a low window too narrow for two blocks');

  for (const [width, height] of [[320, 568], [360, 540], [430, 932], [560, 320], [1920, 1080], ...CHECK_SIZES]) {
    const layout = layoutAt(width, height);
    const where = `${width}x${height}`;
    const [all, own] = [waysPlan(layout), startWays(layout)];
    const { side, titles, words, title, word, halves } = picksPlan(layout);
    assert.ok(word >= 17 && title >= 17, `${where}: ${title} and ${word} px`);
    assert.ok(words === 1 || 2 * 1.08 * word <= own.pick - 6, `${where}: two lines of ${word} px stand between the edges of a button`);
    if (own.line) {
      assert.ok(own.line >= own.pick + 12 && own.lead + own.ways === all.lead + all.ways, `${where}: ${JSON.stringify(own)}`);
      assert.ok(own.ways >= 270 && own.lead >= 280, `${where}: three ways in a row, and a lead that can be read`);
    } else {
      assert.deepEqual(own, { ...all, line: 0 }, where);
    }
    if (!side) {
      const abouts = [SCORE_TITLE, NAMES_TITLE].flatMap((about) => (titles === 2 ? inTwo(about) : [about]));
      const width_ = Math.max(...abouts.map(captionEm)) * title + 14 + halves[0] + halves[1];
      assert.ok(width_ <= own.lead + 1, `${where}: ${Math.round(width_)} px of ${own.lead}`);
      assert.ok(halves[1] > halves[0], `${where}: the longer words have the wider button`);
    }
    // Why there is no sheet music though it has been chosen is a line or two more under them, and moves nothing else.
    const { said, ...plan } = picksPlan(layout);
    assert.equal(said, 0, where);
    for (const lack of [SCORE_LOST, SCORE_TURN, SCORE_FULL, SCORE_NEVER]) {
      const { said: high, ...same } = picksPlan(layout, lack);
      assert.deepEqual(same, plan, where);
      assert.ok(high >= title && high <= 4 * 1.15 * title, `${where}: ${high} px for "${lack}"`);
    }
  }
});

// What the start page says of itself: what it does, what becomes of the sound (one of the sentences of RECORDED), and how far its
// ear can be trusted.
const SAID = {
  how: /(It|This page) shows which keys to strike/,
  private: /sent anywhere\./,
  limits: /(It|This page) may miss a chord: strike it once more and let it ring\./,
};
const saidIn = ({ how, sound, limits }) => Object.keys(SAID).filter((one) => SAID[one].test([how, sound, limits].join(' '))).join(' ');
const marksOf = ({ sound, limits }) => [sound, limits].filter(Boolean).length;
/** The same visit where nothing is recorded: the sentence that says so is the shortest there is. */
const quiet = (model) => ({ ...model, recording: 'off' });

test('leadPlan: the choices, the place and the other ways in are in sight on every visit', () => {
  const visits = {
    first: given.start.model,
    changed: own['start-changed'].model, // a setting changed on the first visit, with a place gone to
    later: given['start-returning'].model,
    inSharps: own['start-solfege-sharps'].model,
    keys: own['start-keys'].model, // every setting changed: two or three lines of them; and the ways in with their longest names
  };
  // px that are missing in the smallest windows, by an estimate which is on the safe side: the test in the browser says what
  // is left of it there.
  const MISSING = {
    inSharps: { '360x540': 20 },
    keys: { '320x568': 23, '360x540': 43, '375x553': 7, '640x360': 4, '740x340': 2, '750x320': 22 },
  };
  const sizes = [[320, 568], [360, 540], [360, 592], [375, 667], [412, 915], [740, 340], [1280, 720], [1920, 1080], ...CHECK_SIZES];
  for (const recording of Object.keys(RECORDED)) { // whatever becomes of the sound, and however long the sentence is that says so
    for (const [visit, model] of Object.entries(visits)) {
      for (const [width, height] of sizes) {
        const { spare } = leadPlan({ ...model, recording }, layoutAt(width, height, model));
        const where = `${width}x${height}`;
        assert.ok(spare >= -((MISSING[visit] || {})[where] || 0), `${recording} ${visit} ${where}: ${-spare} px too few`);
      }
    }
    // Nor is there a height between those at which something is missing, or a keyboard too low to be a picture of one.
    for (const [visit, from] of Object.entries({ first: 500, changed: 537, later: 500, inSharps: 568, keys: 591 })) {
      const model = { ...visits[visit], recording };
      for (const width of [360, 375, 390, 412, 430, 768, 1024, 1280, 1440]) {
        for (let height = from; height <= 1100; height += 3) {
          const { spare, board } = leadPlan(model, layoutAt(width, height, model));
          assert.ok(spare >= 0, `${recording} ${visit} ${width}x${height}: ${-spare} px too few`);
          assert.ok(board === 0 || board >= 130, `${recording} ${visit} ${width}x${height}: a keyboard of ${board} px`);
        }
      }
    }
    // Beside the lead of a low window the other ways lose their sentences where there is no room for them, and the page keeps its own.
    for (const width of [600, 640, 740, 768, 844, 1024]) {
      for (let height = 480; height < 520; height += 3) {
        const { spare, what, how } = leadPlan({ ...visits.first, recording }, layoutAt(width, height));
        assert.ok(spare >= 0 && what && how, `${recording} ${width}x${height}: ${spare} px to spare, "${what} ${how}"`);
      }
    }
  }
});

test('leadPlan: what the page says of itself gives way to that, its limits first and what becomes of the sound last', () => {
  const { model } = own['start-off'];
  // `opens`: the lead begins with the first sentence of the page.
  const at = (width, height, one = model) => {
    const plan = leadPlan(one, layoutAt(width, height, one));
    return { opens: Boolean(plan.what), lead: saidIn(plan), later: saidIn(plan.later), marks: marksOf(plan) };
  };
  assert.deepEqual(at(1440, 900), { opens: true, lead: 'how private limits', later: '', marks: 2 }, 'all of it where it has room');
  assert.deepEqual(at(1024, 768), { opens: true, lead: 'how private', later: 'limits', marks: 1 });
  assert.deepEqual(at(360, 640), { opens: true, lead: 'how private', later: 'limits', marks: 0 }, 'as one paragraph');
  assert.deepEqual(at(844, 390), { opens: true, lead: 'how private', later: '', marks: 1 }, 'so low a window tells no limits');
  for (const [width, height] of [[640, 360], [320, 568]]) {
    assert.deepEqual(at(width, height), { opens: true, lead: 'private', later: 'how', marks: 1 }, `${width}x${height}`);
  }
  for (const [width, height] of [[750, 320], [375, 553], [375, 540], [360, 540]]) {
    assert.deepEqual(
      at(width, height), { opens: true, lead: 'private', later: 'how', marks: 0 },
      `in a short sentence, if it has to be, also in the smallest windows: ${width}x${height}`,
    );
  }
  // The place that practice goes on from takes more of it: then even the first sentence of the page goes before that one.
  const placed = quiet(own['start-changed'].model);
  assert.deepEqual(at(390, 844, placed), { opens: true, lead: 'how private limits', later: '', marks: 2 });
  for (const [width, height] of [[393, 727], [375, 667]]) {
    assert.deepEqual(at(width, height, placed), { opens: true, lead: 'how private', later: 'limits', marks: 0 }, `${width}x${height}`);
  }
  for (const [width, height] of [[360, 640], [390, 664]]) {
    assert.deepEqual(at(width, height, placed), { opens: true, lead: 'private', later: 'how limits', marks: 0 }, `${width}x${height}`);
  }
  assert.deepEqual(at(844, 390, placed), { opens: true, lead: 'private', later: 'how', marks: 0 });
  assert.deepEqual(at(360, 592, placed), { opens: false, lead: 'private', later: 'how', marks: 0 });
  for (const [width, height, opens] of [[640, 360, true], [320, 568, false], [750, 320, false], [375, 553, false], [360, 540, false]]) {
    assert.deepEqual(at(width, height, placed), { opens, lead: '', later: 'how private', marks: 0 }, `none: ${width}x${height}`);
  }
  // What is recorded takes a longer sentence, and it is the same that goes for it, a window earlier: in the smallest the first
  // sentence of the page, but not that one.
  for (const recording of ['device', 'page']) {
    const here = (width, height, one = model) => at(width, height, { ...one, recording });
    for (const [width, height, expected] of [
      [1440, 900, { opens: true, lead: 'how private limits', later: '', marks: 2 }],
      [768, 1024, { opens: true, lead: 'how private limits', later: '', marks: 2 }],
      [1024, 768, { opens: true, lead: 'how private', later: 'limits', marks: 0 }],
      [1280, 720, { opens: true, lead: 'how private', later: 'limits', marks: 0 }],
      [844, 390, { opens: true, lead: 'how private', later: '', marks: 0 }],
      [740, 360, { opens: true, lead: 'how private', later: '', marks: 0 }],
      [360, 640, { opens: true, lead: 'how private', later: 'limits', marks: 0 }],
      [640, 360, { opens: true, lead: 'private', later: 'how', marks: 0 }],
      [320, 568, { opens: false, lead: 'private', later: 'how', marks: 0 }],
      [360, 540, { opens: false, lead: 'private', later: 'how', marks: 0 }],
    ]) assert.deepEqual(here(width, height), expected, `${recording} ${width}x${height}`);
    assert.deepEqual(here(360, 640, placed), { opens: false, lead: 'private', later: 'how limits', marks: 0 }, recording);
    assert.deepEqual(here(390, 844, placed), { opens: true, lead: 'how private limits', later: '', marks: 1 }, recording);
  }
  // Whatever goes is said behind the other ways in, and nothing twice.
  for (const one of [model, placed, given.start.model, own['start-changed'].model, own['start-page'].model]) {
    for (const [width, height] of [[320, 568], [360, 540], ...CHECK_SIZES]) {
      const where = `${one.recording}, ${one.start.place ? 'with a place, ' : ''}${width}x${height}`;
      const { lead, later } = at(width, height, one);
      const all = `${lead} ${later}`.split(' ').filter(Boolean);
      assert.equal(new Set(all).size, all.length, `${where}: ${all}`);
      assert.ok(all.includes('how') && all.includes('private'), `${where}: ${all}`);
      // "It" is the page the first sentence names. What stands behind the other ways names it again, once: with that sentence,
      // where it has gone there too, and else by itself.
      const plan = leadPlan(one, layoutAt(width, height, one));
      const [first, ...rest] = [plan.later.how, plan.later.limits].filter(Boolean);
      const named = plan.what ? /^This page (shows|may) / : /^This page listens to your piano\. It shows /;
      assert.ok(first ? named.test(first) : plan.what, `${where}: ${first}`);
      for (const said of [plan.how, plan.limits, ...rest]) assert.doesNotMatch(said, /This page/, where);
      if (!plan.what) for (const said of [plan.how, plan.limits]) assert.doesNotMatch(said, /^It /, where);
      // What becomes of the sound: a note of its own says it in full, the run of a text in short, and each of the two once.
      const { long, short } = RECORDED[one.recording];
      const sounds = [plan.sound, plan.later.sound].filter(Boolean);
      const inText = plan.how.endsWith(short);
      assert.deepEqual([sounds, plan.later.how.includes(short)], [inText ? [] : [long], false], `${where}: ${plan.how}`);
      checkRecorded([plan.how, plan.later.how, ...sounds].join(' '), [inText ? short : long], where);
    }
  }
  // Who has been here before is told only what becomes of the sound, and that only before the microphone is asked for.
  const back = given['start-returning'].model;
  assert.deepEqual(at(390, 844, back), { opens: false, lead: '', later: '', marks: 0 }, 'a MIDI keyboard');
  const byEar = own['start-returning-off'].model;
  for (const recording of Object.keys(RECORDED)) {
    assert.deepEqual(at(430, 932, { ...byEar, recording }), { opens: false, lead: 'private', later: '', marks: 1 }, recording);
  }
  assert.deepEqual(at(390, 844, { ...byEar, recording: 'device' }), { opens: false, lead: 'private', later: '', marks: 0 }, 'in short');
});

test('leadPlan: on a phone nothing of that goes out of sight as long as the rest can stand closer', () => {
  const { model } = own['start-off'];
  const at = (width, height, one = model) => {
    const plan = leadPlan(one, layoutAt(width, height, one));
    return { said: saidIn(plan), marks: marksOf(plan), brief: plan.brief, tight: plan.tight, spare: plan.spare };
  };
  const whole = 'how private limits';
  for (const [width, height, marks, brief, tight] of [
    [412, 915, 2, false, false], [430, 932, 2, false, false], // a sentence with each of the other ways, a line for each of its own
    // what it does and what becomes of the sound in one paragraph
    [390, 870, 1, false, false], [393, 852, 1, false, false], [390, 844, 1, false, false],
    [360, 740, 2, true, false], [393, 727, 2, true, false], [390, 830, 2, true, false], // the other ways by their names alone
    [360, 700, 1, true, false], // both
    [375, 667, 1, true, true], [390, 664, 1, true, true], [384, 672, 1, true, true], // and less space between everything
  ]) {
    const { spare, ...seen } = at(width, height);
    assert.deepEqual(seen, { said: whole, marks, brief, tight }, `${width}x${height}`);
    assert.ok(spare >= 0, `${width}x${height}: ${spare}`);
  }
  // The longer sentence, of what is recorded, comes to each of these a little taller.
  for (const [width, height, marks, brief, tight] of [
    [412, 915, 1, false, false], [430, 932, 1, false, false], [390, 870, 1, false, false],
    [393, 852, 2, true, false], [390, 844, 2, true, false], [390, 830, 2, true, false],
    [360, 740, 1, true, false], [393, 727, 1, true, false], [360, 700, 1, true, true],
  ]) {
    const { spare, ...seen } = at(width, height, given.start.model);
    assert.deepEqual(seen, { said: whole, marks, brief, tight }, `recorded, ${width}x${height}`);
    assert.ok(spare >= 0, `recorded, ${width}x${height}: ${spare}`);
  }
  // Only for that: who has been here before has nothing to read, and gets the other ways with their sentences.
  const back = given['start-returning'].model;
  assert.deepEqual([at(390, 844, back).brief, at(375, 580, back).tight, at(375, 553, back).tight], [false, false, true]);
  // Where it is all in sight in two columns, everything stays as it is; and so low a window has no height to give away.
  const wide = ({ said, brief, tight }) => [said, brief, tight];
  for (const one of [model, given.start.model]) {
    assert.deepEqual(wide(at(1024, 768, one)), ['how private', false, false]);
    for (const size of [[844, 390], [560, 320]]) assert.deepEqual(wide(at(...size, one)).slice(1), [true, true], size.join('x'));
  }
});

test('leadPlan: a title larger than the headings gives way before something goes, by no more than is missing', () => {
  let windows = 0;
  let partly = 0; // those in which it keeps some of what it is larger by
  for (const { model } of [
    given.start, given['start-returning'], own['start-off'], own['start-changed'], own['start-keys'], own['start-long-title'],
  ]) {
    for (const width of [320, 360, 375, 390, 412, 430, 640, 740, 844]) {
      for (let height = 340; height <= 940; height += 12) {
        const layout = layoutAt(width, height, model);
        const { title, spare, board } = leadPlan(model, layout);
        const whole = titlePlan(model.song.title, layout);
        const where = `${width}x${height}: ${title.size} of ${whole.size} px, ${spare} to spare`;
        assert.deepEqual(title.lines, whole.lines, where);
        if (title.size === whole.size) continue;
        windows += 1;
        assert.ok(title.size < whole.size && title.size >= layout.type.label && !board, where);
        assert.ok(title.size === layout.type.label || spare < title.lines.length * 1.16, `${where}: more than is missing`);
        if (title.size > layout.type.label) partly += 1;
      }
    }
  }
  assert.ok(windows > 100, `it does in ${windows} windows alone`);
  assert.ok(partly > 100, `it keeps some of its size in ${partly} of them alone`);
});

test('leadPlan: key and tempo stand on one line in every window, and that there are lyrics where it holds that too', () => {
  const { model } = given.start;
  const facts = (width, height, one = model) => leadPlan(one, layoutAt(width, height, one)).facts;
  const sung = { ...model, song: { ...model.song, lyrics: true } };
  for (const [width, height] of [[320, 568], [360, 540], [560, 320], ...CHECK_SIZES]) {
    assert.equal(facts(width, height), 'D\u266d major \u00b7 116 BPM', `${width}x${height}`);
    assert.equal(facts(width, height, own['start-solfege'].model), 'Re\u266d major \u00b7 116 BPM', `${width}x${height}`);
    const known = `D\u266d major \u00b7 116 BPM${width > 320 ? ' \u00b7 with lyrics' : ''}`;
    assert.equal(facts(width, height, sung), known, `${width}x${height}: they take no second line`);
  }
  assert.equal(facts(390, 844, { ...model, song: { ...model.song, keyName: '', bpm: 0 } }), '');
});

test('leadPlan: a keyboard at the foot of the page gives a quarter of its height before a sentence goes', () => {
  const at = (name, width, height, recording = 'off') => {
    const { model } = given[name] || own[name];
    const layout = layoutAt(width, height, model);
    const plan = leadPlan({ ...model, recording }, layout);
    return { board: plan.board, room: firstRoom(layout, plan.title.lines.length), said: saidIn(plan), fold: plan.fold };
  };
  const later = at('start-returning', 1440, 900);
  assert.deepEqual([later.board, later.room], [360, 360], 'all of its room where nothing else wants it');
  const first = at('start', 1024, 768);
  assert.ok(first.board < first.room && first.board >= first.room * 0.75 && first.said === 'how private', JSON.stringify(first));
  const changed = at('start-changed', 1024, 720);
  assert.ok(changed.board >= 130 && changed.board < changed.room * 0.75, `more before it leaves the window: ${JSON.stringify(changed)}`);
  const tablet = at('start-changed', 768, 1024);
  assert.deepEqual([tablet.board >= 130, tablet.said], [true, 'how private limits'], JSON.stringify(tablet));
  // The same with the bars of a browser.
  const lower = at('start-changed', 768, 954);
  assert.ok(lower.board === 0 && lower.room > 160, `and it goes where that would leave no picture of it: ${JSON.stringify(lower)}`);
  for (const [width, height] of [[360, 640], [390, 844], [844, 390]]) {
    assert.equal(at('start', width, height).board, 0, `none at ${width}x${height}`);
    assert.equal(at('start', width, height).fold, true, 'and what has gone begins under the edge there');
  }
  assert.deepEqual([first.fold, lower.fold], [false, false], 'over a keyboard, and where one just had to go, it is reckoned with');
  // The same with the longer sentence, of what is recorded.
  for (const recording of ['device', 'page']) {
    for (const [width, height, said] of [
      [1024, 768, 'how private'], [1280, 720, 'how private'], [768, 1024, 'how private limits'], [1440, 900, 'how private limits'],
    ]) {
      const { board, room, said: seen } = at('start', width, height, recording);
      assert.ok(board < room && board >= room * 0.75 && seen === said, `${recording} ${width}x${height}: ${board} of ${room} px, ${seen}`);
    }
    assert.ok(at('start-changed', 1024, 720, recording).board >= 130, recording);
  }
});

test('the ladder: thirteen steps of 5 dB whose zones are the sound check\'s own (quiet below -45 dBFS, loud above -10)', () => {
  assert.equal(LADDER.quiet + LADDER.good + LADDER.loud, LADDER.steps);
  assert.equal(LADDER.floor + LADDER.db * LADDER.quiet, -45, 'the last QUIET step ends where the check stops calling the level quiet');
  assert.equal(LADDER.floor + LADDER.db * (LADDER.quiet + LADDER.good), -10, 'the first LOUD step starts where the check calls it loud');
  assert.equal(LADDER.floor + LADDER.db * LADDER.steps, 0);
  assert.deepEqual(
    [-200, -65, -64.9, -49, -45, -44.9, -27, -10, -9.9, -5, -4.9, 0, 6].map(ladderLit), [0, 0, 1, 4, 4, 5, 8, 11, 12, 12, 13, 13, 13],
  );
  assert.deepEqual([NaN, undefined, -Infinity].map(ladderLit), [0, 0, 0]);
  // A level the check calls quiet never lights a GOOD step, one it calls good never a LOUD one, and the other way round.
  for (let level = -80; level <= 0; level += 0.5) {
    const lit = ladderLit(level);
    if (level < -45) assert.ok(lit <= LADDER.quiet, `${level} dB lights ${lit}`);
    else if (level > -10) assert.ok(lit > LADDER.quiet + LADDER.good, `${level} dB lights ${lit}`);
    else assert.ok(lit >= LADDER.quiet && lit <= LADDER.quiet + LADDER.good, `${level} dB lights ${lit}`);
  }
});

test('followStrike: the highest step of the last strike stays marked until the next one', () => {
  const tops = [];
  let strike = { top: 0, dip: 0 };
  for (const lit of [0, 1, 6, 9, 8, 6, 4, 3, 4, 3, 7, 7, 5, 2, 1, 2]) tops.push((strike = followStrike(strike, lit)).top);
  //                  room  a strike  it dies away  a softer one, and it too
  assert.deepEqual(tops, [0, 1, 6, 9, 9, 9, 9, 9, 9, 9, 7, 7, 7, 7, 7, 7]);
});

test('checkPlan: the sentence, the keyboard and the level stand between the band and the footer in every window', () => {
  for (const [width, height] of CHECK_SIZES) {
    const layout = layoutAt(width, height);
    const { page, type } = layout;
    for (const lines of [1, 2]) {
      const { said, board } = checkPlan(layout, lines);
      const where = `${width}x${height}, ${lines} line(s)`;
      assert.ok(said >= lines * type.text * 1.15, `${where}: ${said} px for the sentence`);
      assert.ok(
        page.band + said + board + (page.low ? 36 : 60) <= height - page.footer,
        `${where}: a keyboard of ${board} px leaves no room for the level`,
      );
      if (lines === linesOf('Once more: B\u266d, the third B\u266d below middle C.', width - 2 * page.pad, type.text)) {
        assert.ok(board >= 115, `${where}: only ${board} px for the keyboard`);
      }
    }
    // The choice of the names under the level as well: on a phone from 640 px on, and the keyboard stays a large one.
    const { pick } = waysPlan(layout);
    const [with_, without] = [checkPlan(layout, 2, 0, pick), checkPlan(layout, 2)];
    if (width < 640 && height >= 640) {
      const under = height - page.footer - page.band - with_.said - with_.board;
      assert.ok(under >= 130 + pick && with_.board >= 200, `${width}x${height}: ${JSON.stringify(with_)}, ${under} px under it`);
    } else if (width < 640) assert.deepEqual(with_, without, `${width}x${height}`);
    // Over: the keyboard has what the findings leave, and where that is too little it is not there at all.
    for (const found of [150, 300]) {
      const over = checkPlan(layout, 2, found);
      const left = height - page.band - page.footer - over.said - found;
      assert.equal(over.board, left < 170 ? 0 : left, `${width}x${height}, findings of ${found} px`);
    }
    // When the line under the level has something to tell that is nowhere else in sight, the keyboard leaves it room.
    for (const told of [2, 3]) {
      const noted = checkPlan(layout, 2, 0, 0, told);
      const under = height - page.footer - page.band - noted.said - noted.board;
      if (page.low || page.columns === 2) assert.deepEqual(noted, without, `${width}x${height}`);
      else {
        const good = under >= 86 + told * page.text * 1.3 && noted.board >= 100;
        assert.ok(good, `${width}x${height}: ${JSON.stringify(noted)}, ${under} px under it`);
      }
    }
  }
});

test('checkPlan: the keyboard gives way to the switch of the recordings, and stays 140 px high where it does', () => {
  const REC = 102; // px: the switch with three lines under its name on a phone, and the space over it
  const gave = [];
  for (const [width, height] of CHECK_SIZES) {
    const layout = layoutAt(width, height);
    const { page } = layout;
    if (page.low || page.columns === 2) continue; // there it is given no height to keep free
    const pick = width < 640 ? waysPlan(layout).pick : 0;
    for (const told of [0, 2]) {
      const where = `${width}x${height}, ${told} lines under the level`;
      const { said, board } = checkPlan(layout, 2, 0, pick, told, REC);
      const under = height - page.footer - page.band - said - board;
      const read = told ? 86 + told * page.text * 1.3 : 130;
      if (under < read + REC) {
        // No room for both: then it is as it is without the switch, and that comes next.
        assert.deepEqual({ said, board }, checkPlan(layout, 2, 0, 0, told), where);
        assert.ok(board + under - read - REC - 1 < 140, `${where}: a keyboard of 140 px would leave it room`);
        continue;
      }
      assert.ok(board >= 140, `${where}: ${board} px for the keyboard`);
      // The names come after it, in sight too where the keyboard is a large one even so.
      const names = read + REC + pick + 16;
      if (pick) assert.equal(under >= names, board + under - names >= 200, `${where}: ${board} px, ${under} px under it`);
      gave.push(where);
    }
    // The check over, the findings have the page.
    assert.deepEqual(checkPlan(layout, 2, 150, pick, 0, REC), checkPlan(layout, 2, 150, pick), `${width}x${height}`);
  }
  assert.ok(gave.length >= 5, gave.join('; '));
});

test('askPlan: the sentence of the sound check is a little smaller where that saves a line', () => {
  const asked = (names) => [34, 58, 73, 80].map((midi) => {
    const key = noteName(midi, { key: { tonic: 'Bb', mode: 'minor' }, names, octave: false });
    return `Once more: ${sentenceName(key)}, ${whereIsKey(midi, key, names)}.`;
  });
  const [letters, solfege] = NOTE_NAMES.map(asked);
  const phone = layoutAt(360, 640);
  const { text } = phone.type;
  const lines = (texts, size) => Math.max(...texts.map((one) => linesOf(one, 328, size)));
  assert.deepEqual([lines(letters, text), lines(solfege, text)], [2, 3], 'three lines for the longer names at the size it has elsewhere');
  const plan = askPlan([...letters, ...solfege], phone);
  assert.ok(plan.lines === 2 && plan.size < text && plan.size >= text * 0.9, JSON.stringify(plan));
  assert.equal(lines(solfege, plan.size), 2);
  // Where nothing is won by it, it keeps its size.
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    const layout = layoutAt(width, height);
    assert.equal(askPlan([...letters, ...solfege], layout).size, layout.type.text, `${width}x${height}`);
  }
  assert.deepEqual(askPlan(['4 of 4 keys heard.'], phone), { size: text, lines: 1 });
  // The chord takes two lines as a key does, on the smallest phone too.
  const both = 'Now a chord: all six keys at once, both hands.';
  for (const [width, height] of [[320, 568], ...CHECK_SIZES]) {
    assert.ok(askPlan([both], layoutAt(width, height)).lines <= (width < 640 ? 2 : 1), `${width}x${height}`);
  }
});

test('foundHeight: an upper estimate of what the check found, in one column on a phone and in two beside each other', () => {
  const facts = [
    '18 cents flat. I have tuned my ear to it.', 'Low notes come through.', 'The piano arrives very loud. Move the device a little away.',
  ].map((text) => ({ label: 'Tuning', text }));
  const phone = layoutAt(390, 844);
  const desk = layoutAt(1440, 900);
  const heights = (layout) => [0, 1, 2, 3].map((many) => foundHeight(facts.slice(0, many), layout));
  const [none, one, two, three] = heights(phone);
  assert.ok(none < 60 && one > none + 70 && two > one + 50 && three > two + 90, `${heights(phone)}`);
  const [, a, b, c] = heights(desk);
  assert.ok(b === a && c > b, `two to a row on a desk: ${heights(desk)}`);
  assert.equal(foundHeight(facts, desk) - foundHeight(facts, desk, true), foundHeight([], desk), 'and without their heading');
  assert.equal(
    checkPlan(layoutAt(375, 553), 2, foundHeight(facts, layoutAt(375, 553))).board, 0, 'no keyboard over three findings on a small phone',
  );
  assert.ok(checkPlan(desk, 1, c).board > 300, 'and a large one on a desk');
});

test('checkWords: the key asked for in one sentence, and at the end how many were heard', () => {
  const { names } = buildDisplay(given.soundcheck.model.chart, layoutAt(390, 844));
  const said = (keys, more = {}) => checkWords({ keys, finished: false, ...more }, 'listening', names);
  assert.equal(
    said([
      { midi: 34, state: 'done', tries: 0 }, { midi: 58, state: 'now', tries: 0 },
    ]),
    'Now: B\u266d, the first B\u266d below middle C.',
  );
  assert.equal(said([{ midi: 34, state: 'now', tries: 1 }]), 'Once more: B\u266d, the third B\u266d below middle C.');
  assert.equal(said([{ midi: 60, state: 'now', tries: 0 }]), 'Now: C, middle C.');
  assert.equal(checkWords({ keys: [{ midi: 34, state: 'now', tries: 0 }] }, 'starting', names), 'The microphone is starting.');
  assert.equal(checkWords({ keys: [{ midi: 34, state: 'now', tries: 0 }] }, 'recovering', names), 'The microphone is coming back.');
  const over = (...states) => said(states.map((state, i) => ({ midi: [34, 58, 73, 80][i], state, tries: 0 })), { finished: true });
  assert.equal(over('done', 'done', 'done', 'done'), '4 of 4 keys heard.');
  assert.equal(over('done', 'done', 'missed', 'missed'), '2 of 4 keys heard. Not heard: D\u266d and A\u266d.');
  assert.equal(over('missed', 'missed', 'missed', 'missed'), '0 of 4 keys heard.', 'none heard: naming them all says nothing');
  assert.equal(over('done'), '1 of 1 key heard.');

  // In Do Re Mi the key and middle C are both called by these names.
  const { model } = own['soundcheck-solfege'];
  const sung = buildDisplay(model.chart, layoutAt(390, 844, model), { names: 'solfege' }).names;
  const naming = { key: model.chart.song.key, names: 'solfege' };
  const asked = (midi, tries) => checkWords({ keys: [{ midi, state: 'now', tries }] }, 'listening', sung, naming);
  assert.equal(asked(34, 1), 'Once more: Si\u266d, the third Si\u266d below middle Do.');
  assert.equal(asked(60, 0), 'Now: Do, middle Do.');
  const lost = [58, 73, 80].map((midi, i) => ({ midi, state: i ? 'missed' : 'done', tries: 0 }));
  const ended = (more) => checkWords({ keys: lost, finished: true, ...more }, 'listening', sung, naming);
  assert.equal(ended(), '1 of 3 keys heard. Not heard: Re\u266d and La\u266d.');

  // The chord, asked for after the keys, and what is said of it at the end.
  const { soundcheck } = own['soundcheck-chord-again'].model;
  const chord = (more) => ({ ...soundcheck, chord: { ...soundcheck.chord, ...more } });
  assert.equal(checkWords(chord({ tries: 0, missing: [] }), 'listening', names), 'Now a chord: all six keys at once, both hands.');
  assert.equal(checkWords(chord(), 'listening', names, { key: model.chart.song.key }), 'Low A\u266d not heard. Again?');
  assert.equal(checkWords(chord(), 'listening', sung, naming), 'Low La\u266d not heard. Again?');
  assert.equal(checkWords(chord(), 'recovering', names), 'The microphone is coming back.');
  assert.equal(checkWords({ ...chord({ state: 'missed' }), finished: true }, 'listening', names), '4 of 4 keys heard, but not this chord.');
  const through = { ...soundcheck.chord, state: 'done' };
  assert.equal(ended({ chord: through }), '1 of 3 keys and the chord heard. Not heard: Re\u266d and La\u266d.');
});

test('whereIsKey, sentenceName and leadOf: what the pages and the menu do to a text', () => {
  assert.equal(whereIsKey(60, 'C'), 'middle C');
  assert.equal(whereIsKey(58, 'Bb'), 'the first B\u266d below middle C');
  assert.equal(whereIsKey(34, 'B\u266d'), 'the third B\u266d below middle C');
  assert.equal(whereIsKey(73, 'D\u266d'), 'the second D\u266d above middle C');
  assert.equal(whereIsKey(80, 'A\u266d'), 'the second A\u266d above middle C');
  assert.equal(whereIsKey(72, 'C'), 'the first C above middle C');
  assert.equal(whereIsKey(48, 'C'), 'the first C below middle C');
  assert.equal(whereIsKey(21, 'A'), 'the fourth A below middle C');
  assert.equal(whereIsKey(108, 'C'), 'the fourth C above middle C');
  assert.deepEqual(['Bb', 'F#', 'C', 'B\u266d'].map(sentenceName), ['B\u266d', 'F\u266f', 'C', 'B\u266d']);
  assert.equal(whereIsKey(60, 'Do', 'solfege'), 'middle Do');
  assert.equal(whereIsKey(58, 'Sib', 'solfege'), 'the first Si\u266d below middle Do');
  assert.equal(whereIsKey(72, 'Do', 'solfege'), 'the first Do above middle Do');
  assert.deepEqual(['Sib', 'Fa#', 'Sol', 'Sibm', 'Bbm'].map(sentenceName), ['Si\u266d', 'Fa\u266f', 'Sol', 'Si\u266dm', 'B\u266dm']);

  assert.deepEqual(leadOf('18 cents flat. I have tuned my ear to it.'), ['18 cents flat.', 'I have tuned my ear to it.']);
  assert.deepEqual(leadOf('Low notes come through.'), ['Low notes come through.', '']);
  assert.deepEqual(leadOf('Heard? Not quite. Again.'), ['Heard?', 'Not quite. Again.']);
  assert.deepEqual(
    leadOf('A file that ends in .mid is wanted. Choose one.'), ['A file that ends in .mid is wanted.', 'Choose one.'],
    'a full stop inside a word ends nothing',
  );
  assert.deepEqual(leadOf(''), ['', '']);
});

test('sentenceHtml and keptHtml: in a sentence the names of the notes are marked, for a browser that translates the page', () => {
  assert.equal(keptHtml('Do.'), '<span translate="no">Do.</span>');
  assert.equal(keptHtml('Si\u266dm.'), `<span translate="no">${textHtml('Si\u266dm.')}</span>`);
  // `[ ]`: a word that is marked.
  const marked = (said) => said.split(/(\[[^\]]*\])/)
    .map((part) => (part[0] === '[' ? keptHtml(part.slice(1, -1)) : textHtml(part))).join('');
  for (const said of [
    'Now: [Si\u266d,] the third [Si\u266d] below middle [Do.]', 'It begins with: left hand [F.] right hand [F,] [A,] [C] and [F.]',
    '3 of 4 keys heard. Not heard: [Sol\u266f] and [B.]', 'Low [Re] was not heard. Move the device nearer the low keys.',
    'The song is written in [B\u266d] minor.', '[Si\u266d] minor \u00b7 116 BPM',
  ]) assert.equal(sentenceHtml(said.replace(/[[\]]/g, '')), marked(said));
  // A word that only begins like a name is a word.
  for (const said of ['Done & dusted. Resume, Mind, Fast, Sole, Last, Silent, Email', '']) assert.equal(sentenceHtml(said), textHtml(said));
});

test('segment and namesHtml: one of a few values, pressed when it is in force; the names are drawn as the flags have them', () => {
  assert.equal(
    segment('hands', 'left', true, '<b>L</b>', { say: 'The "left" hand', cannot: true }),
    '<button type="button" class="btn pick" data-id="hands-left" data-set="hands" data-value="left" aria-pressed="true" '
      + 'aria-disabled="true" aria-label="The &quot;left&quot; hand"><b>L</b></button>',
  );
  assert.doesNotMatch(segment('theme', 'dark', false, 'Dark'), /aria-label|aria-disabled|translate/);
  for (const names of NOTE_NAMES) {
    const html = namesHtml(names, 'segs');
    assert.ok(html.startsWith('<div class="segs" role="group" aria-label="Note names">'), html.slice(0, 80));
    const buttons = [
      ...html.matchAll(/data-set="names" data-value="(\w+)" aria-pressed="(\w+)" translate="no" aria-label="([^"]+)"/g),
    ].map(([, ...one]) => one);
    assert.deepEqual(buttons, [['letters', String(names === 'letters'), 'C D E'], ['solfege', String(names === 'solfege'), 'Do Re Mi']]);
    const drawn = ['C', 'D', 'E', 'Do', 'Re', 'Mi'].map((name) => nameSvg(name, { label: null }));
    assert.deepEqual(html.match(/<svg[\s\S]*?<\/svg>/g), drawn, 'hidden from a screen reader, which has the names of the buttons');
  }
  const widths = ['C', 'D', 'E', 'Do', 'Re', 'Mi'].reduce((sum, name) => sum + nameWidth(name), 0);
  assert.ok(Math.abs(namesEm() - widths - 4 * 0.3) < 1e-9, `${namesEm()} em`);
});

test('toggle: a switch that has its state in a word at its end, and what a press makes of it', () => {
  assert.equal(
    toggle('fingers', true, 'Keys & fingers', '<i>1 to 5</i>'),
    '<button type="button" class="btn mn-row" data-id="sw-fingers" role="switch" aria-checked="true" data-set="fingers" data-value="false">'
      + '<span class="mn-t"><b>Keys &amp; fingers</b><span><i>1 to 5</i></span></span>'
      + '<span class="mn-state"><span class="lbl">On</span></span></button>',
  );
  const off = toggle('lyrics', false, 'Lyrics', 'None.', true);
  assert.match(off, / role="switch" aria-checked="false" data-set="lyrics" data-value="true" aria-disabled="true">/);
  assert.match(off, /<span class="mn-state"><span class="lbl">Off<\/span><\/span>/);
});

test('fileHtml: the field offers every kind of file the page reads, also one that is wrapped as .rmi files are', () => {
  const field = fileHtml('main');
  assert.match(field, /^<input type="file" class="vh" multiple accept="[^"]+" data-id="main">$/);
  const endings = /accept="([^"]+)"/.exec(field)[1].split(',');
  assert.deepEqual(endings, ['.mid', '.midi', '.kar', '.rmi']);
  // Each is an ending that the title of a song is read without.
  for (const ending of endings) assert.equal(titleFromFileName(`A tune${ending}`), 'A tune', ending);
});

test('scoreHtml: the part by the names of its notes or as sheet music, which has a clef on its button as well', () => {
  for (const score of ['names', 'staff']) {
    const html = scoreHtml(score, 'segs');
    assert.match(html, /^<div class="segs" role="group" aria-label="Show">/);
    const buttons = [...html.matchAll(/ data-id="score-(\w+)" data-set="score" data-value="\1" aria-pressed="(\w+)".*?>(.*?)<\/button>/g)];
    assert.deepEqual(
      buttons.map(([, value, on, inside]) => [value, on, inside.replace(/<[^>]+>/g, ''), inside.includes('class="clef"')]),
      [['names', String(score === 'names'), 'Note names', false], ['staff', String(score === 'staff'), 'Sheet music', true]],
    );
  }
  // On two lines it is still two words to whoever hears it.
  assert.deepEqual([...scoreHtml('names', 'segs', 2).matchAll(/<span class="wd">(.*?)<\/span>/g)].map((match) => match[1]), [
    'Note <br>names', 'Sheet <br>music',
  ]);
  assert.deepEqual(['Show', 'Note names', 'one two three four'].map(inTwo), [['Show'], ['Note', 'names'], ['one two', 'three four']]);
});

test('troubleHeading: every error code of mic.js, of host.js and of the MIDI keyboard has a heading of its own kind', () => {
  for (const code of [...MIC_ERROR_CODES, ...HOST_ERROR_CODES]) {
    const heading = troubleHeading(code);
    assert.equal(heading.kind, 'mic', code);
    assert.equal(heading.icon, 'micoff', code);
    assert.ok(Object.hasOwn(ICONS, heading.icon));
    assert.ok(heading.title.length >= 8 && heading.title.length <= 24, `${code}: "${heading.title}"`);
    assert.ok(!/[!]/.test(heading.title));
    if (code !== 'unknown') assert.notEqual(heading.title, 'Microphone trouble', `${code} has no heading of its own`);
  }
  assert.deepEqual(troubleHeading('midi-refused'), { title: 'MIDI keyboard blocked', icon: 'midi', kind: 'midi' });
  assert.deepEqual(troubleHeading('midi-unsupported'), { title: 'No MIDI here', icon: 'midi', kind: 'midi' });
  assert.deepEqual(troubleHeading('midi-something-new'), { title: 'MIDI keyboard trouble', icon: 'midi', kind: 'midi' });
  assert.deepEqual(troubleHeading('something-new'), { title: 'Microphone trouble', icon: 'micoff', kind: 'mic' });
  assert.deepEqual(
    troubleHeading('constructor'), { title: 'Microphone trouble', icon: 'micoff', kind: 'mic' },
    'a code is never looked up beyond the list',
  );
  // The longest heading fits the band of the narrowest phone beside its mark.
  const narrow = layoutAt(360, 640);
  for (const code of [...MIC_ERROR_CODES, ...HOST_ERROR_CODES, 'midi-refused', 'midi-unsupported', 'midi-x']) {
    const { title } = troubleHeading(code);
    // Above the least size, so nothing of it is cut.
    assert.ok(
      bandPlan({ title, icon: true }, narrow).size > 22,
      `"${title}" is set at ${bandPlan({ title, icon: true }, narrow).size} px at 360 px`,
    );
  }
});

const captions = (summary) => tallyOf(summary).map((cell) => cell.lines.join(' ').trim());

test('tallyOf: the counts kept apart, and adding up to the steps', () => {
  const follow = given.summary.model.summary;
  assert.deepEqual(
    tallyOf(follow).map((cell) => [cell.key, cell.count, cell.icon]),
    [['confirmed', 101, 'tick'], ['unconfirmed', 2, 'ring'], ['moved', 3, 'skip']],
  );
  assert.deepEqual(captions(follow), ['Confirmed by ear', 'Not confirmed', 'Moved on by you']);

  // Screen keys and a MIDI keyboard are not heard by ear, and are never in doubt.
  assert.deepEqual(captions({ ...follow, unconfirmed: 0, input: 'keys' }), ['Confirmed', 'Moved on by you']);
  assert.deepEqual(
    captions({ ...follow, input: 'midi' }), ['Confirmed', 'Not confirmed', 'Moved on by you'],
    'a doubt from before the input was changed still shows',
  );

  const along = given['summary-along'].model.summary;
  const timed = tallyOf(along);
  assert.deepEqual(timed.map((cell) => cell.key), ['intime', 'early', 'late', 'missed']);
  assert.equal(timed[0].count, along.confirmed - along.early - along.late);
  assert.deepEqual(timed.slice(1).map((cell) => cell.count), [along.early, along.late, along.missed]);

  const mixed = own['summary-mixed'].model.summary;
  assert.deepEqual(tallyOf(mixed).map((cell) => cell.key), ['intime', 'early', 'late', 'missed', 'unconfirmed', 'moved']);

  for (const [name, fixture] of FIXTURES) {
    const summary = fixture.model.summary;
    if (!summary) continue;
    const cells = tallyOf(summary);
    assert.equal(
      cells.reduce((sum, cell) => sum + cell.count, tallyWords(summary).unplayed), summary.steps,
      `${name}: the counts and what was not played add up to the steps`,
    );
    assert.equal(new Set(cells.map((cell) => cell.key)).size, cells.length, name);
    for (const cell of cells) assert.ok(Object.hasOwn(ICONS, cell.icon), `${name}: ${cell.key}`);
    // Not confirmed and moved on are never one count, in either mode.
    const keys = cells.map((cell) => cell.key);
    if (summary.unconfirmed && summary.moved) assert.ok(keys.includes('unconfirmed') && keys.includes('moved'), name);
  }
  // Missed steps in follow mode are shown, though the mode has none of its own.
  assert.deepEqual(
    tallyOf({ ...follow, confirmed: 95, missed: 6 }).map((cell) => cell.key), ['confirmed', 'unconfirmed', 'moved', 'missed'],
  );
});

test('what a microphone did not catch is "Not heard"; "Missed" is for the inputs that leave no doubt', () => {
  const along = given['summary-along'].model.summary;
  assert.ok(along.missed > 0 && along.input === 'mic');
  assert.deepEqual(captions(along), ['In time', 'Early', 'Late', 'Not heard']);
  assert.match(tallyWords(along).text, /Not heard means that I did not catch it, never that you did not play it\./);
  const bar = { label: '12', marks: [{ status: 'miss', wrong: 0 }] };
  assert.equal(barWords(bar, 'mic'), 'Bar 12: 1 not heard');
  for (const input of ['midi', 'keys']) {
    assert.deepEqual(captions({ ...along, input }), ['In time', 'Early', 'Late', 'Missed']);
    assert.ok(!/heard/i.test(tallyWords({ ...along, input }).text), input);
    assert.equal(barWords(bar, input), 'Bar 12: 1 missed');
  }
});

test('tallyWords: what the counts mean, the number of steps said once', () => {
  const doubt = 'Not confirmed means I could not be sure, never that you played it wrong.';
  const follow = given.summary.model.summary;
  assert.deepEqual(tallyWords(follow), { text: `Out of 106 steps. ${doubt}`, unplayed: 0 });
  assert.equal(tallyWords({ ...follow, input: 'midi', unconfirmed: 0, confirmed: 103 }).text, 'Out of 106 steps.');
  const along = given['summary-along'].model.summary;
  assert.match(tallyWords(along).text, /^94 of 104 steps confirmed by ear\. Early and late keys were still the right keys\./);
  assert.match(tallyWords({ ...along, input: 'midi' }).text, /^94 of 104 steps confirmed\. /);
  assert.equal(tallyWords(own['summary-mixed'].model.summary).unplayed, 9, 'the steps the pass never reached');
});

test('tallyPlan: as few rows as hold the captions, every row filled; numerals no wider than their column', () => {
  // The sizes of the page: captions at nine tenths of the running text (19 px on a phone, 17 px in a low window, 20 px on a desk).
  const PHONE = 17.1;
  const LOW = 15.3;
  const DESK = 18;
  const whole = tallyOf(given.summary.model.summary); // 101 steps confirmed: a count of three digits
  const follow = tallyOf({ ...given.summary.model.summary, confirmed: 66 }); // and as in a part with less than a hundred steps
  const timed = tallyOf(given['summary-along'].model.summary);
  const mixed = tallyOf(own['summary-mixed'].model.summary);
  const long = tallyOf(given['summary-end-of-song'].model.summary);
  const columnOf = (plan, width) => (width - 16 * (plan.rows[0] - 1)) / plan.rows[0] - 13;
  const widest = (cells, size) => Math.max(...cells.map((cell) => String(cell.count).length)) * 0.48 * 1.06 * size;

  const phone = tallyPlan(follow, 358, 96, PHONE);
  assert.deepEqual(
    [phone.rows, phone.stacked, phone.caption], [[3], true, PHONE],
    'three counts on a phone: one row, each caption under its mark, at the size liked',
  );
  assert.ok(phone.size <= 96 && phone.size >= 80, `size ${phone.size}`);
  assert.deepEqual(
    tallyPlan(follow, 844, 187, DESK), { rows: [3], size: 187, caption: DESK, stacked: false },
    'on a desk as large as liked, the caption beside its mark',
  );

  const small = tallyPlan(follow, 328, 96, PHONE);
  assert.deepEqual(small.rows, [3], 'three counts still stand in a row at 360 px');
  assert.ok(small.caption < PHONE && small.caption >= 15.5, `with captions a little smaller: ${small.caption}`);
  assert.deepEqual(tallyPlan(timed, 328, 96, PHONE).rows, [4], 'the four short captions of play-along fit a phone in one row');
  assert.deepEqual(tallyPlan(timed, 302, 72, LOW).rows, [4], 'and the left half of a low window');
  assert.deepEqual(tallyPlan(follow, 288, 96, PHONE).rows, [2, 1], 'at 320 px the captions would fall under 14 px: two rows');

  const wrapped = tallyPlan(mixed, 358, 96, PHONE);
  assert.deepEqual(wrapped.rows, [3, 3], 'six counts on a phone: two rows, both full');
  assert.ok(wrapped.size <= 72, 'and smaller numerals, so that the rows do not fill the screen');
  assert.deepEqual(tallyPlan(mixed, 548, 133, PHONE).rows, [3, 3], 'and beside the sentences at 1024 px');
  assert.deepEqual(tallyPlan(mixed, 844, 187, DESK).rows, [6], 'and one row at 1440 px');
  assert.deepEqual(tallyPlan(mixed.slice(0, 5), 358, 96, PHONE).rows, [3, 2], 'the rows are never more than one apart');

  // Whatever the plan, the longest numeral and the longest line of a caption fit the column beside its rule.
  for (const cells of [whole, follow, timed, mixed, long]) {
    for (const [width, caption, liked] of [
      [288, PHONE, 96], [328, PHONE, 96], [358, PHONE, 96], [413, LOW, 72], [302, LOW, 72], [386, 18.9, 133], [548, PHONE, 133],
      [844, DESK, 187],
    ]) {
      const plan = tallyPlan(cells, width, liked, caption);
      const column = columnOf(plan, width);
      const where = `${cells.length} counts in ${width} px`;
      assert.equal(plan.rows.reduce((sum, count) => sum + count, 0), cells.length, where);
      assert.ok(Math.max(...plan.rows) - Math.min(...plan.rows) <= 1, `${where}: rows of ${plan.rows}`);
      assert.ok(Number.isInteger(plan.size) && plan.size >= 40 && plan.size <= liked, `${where}: numerals of ${plan.size} px`);
      assert.ok(
        widest(cells, plan.size) <= column + 0.5 || plan.size === 40,
        `${where}: the longest numeral at ${plan.size} px in ${column.toFixed(1)} px`,
      );
      assert.ok(
        plan.caption <= caption && plan.caption >= Math.max(14, caption * 0.8) - 0.001,
        `${where}: captions of ${plan.caption} px for ${caption}`,
      );
      for (const cell of cells) {
        for (const line of cell.lines) {
          assert.ok(captionEm(line) * plan.caption <= column + 0.01, `${where}: "${line}" in ${column.toFixed(1)} px`);
        }
      }
    }
  }
  assert.equal(tallyPlan([{ count: 123456, lines: ['Confirmed', 'by ear'] }], 100, 96, 17).size, 40, 'never under 40 px');
  assert.equal(
    tallyPlan([{ count: 1, lines: ['Confirmed', 'by ear'] }], 40, 96, 17).caption, 14,
    'a caption is never set under 14 px, whatever the room',
  );
});

test('chordsHtml: a chord breaks behind a plus and never between a letter and its drawn sign', () => {
  const chords = chordsHtml('D\u266d+F+A\u266d+D\u266d+\u2026 E\u266d+G  C \u2026');
  assert.equal(chords.match(/<span class="ch">/g).length, 3, 'a chord each, however they were spaced');
  assert.equal(chords.match(/<wbr>/g).length, 5, 'a chord may break behind each plus and nowhere else');
  assert.ok(chords.startsWith('<span class="ch"><span class="nb">D<svg class="fl"'), chords.slice(0, 60));
  assert.match(
    chords, /<span class="vh"> flat<\/span>\+<\/span><wbr>F\+<wbr><span class="nb">A<svg/, 'the plus stays with the key before it',
  );
  assert.ok(chords.endsWith('<span class="ch">C \u2026</span>'), `the dots never stand alone on a line: ${chords.slice(-90)}`);
  assert.equal(chords.replace(/<svg[^]*?<\/svg>/g, '').replace(/<[^>]+>/g, ''), 'D flat+F+A flat+D flat+\u2026 E flat+G C \u2026');
  assert.equal(chordsHtml(''), '');
  assert.equal(chordsHtml('<b>'), '<span class="ch">&lt;b&gt;</span>');
});

test('summaryPlan: one column under 600 px, then the sentences beside the numerals, in a low window the spots beside the counts', () => {
  assert.deepEqual(summaryPlan(layoutAt(390, 844)), { gap: 32, side: 0, tally: 358, left: 358, part: 358 });
  assert.deepEqual(summaryPlan(layoutAt(844, 390)), { gap: 32, side: 0, tally: 413, left: 413, part: 796 });
  assert.deepEqual(summaryPlan(layoutAt(768, 1024)), { gap: 32, side: 302, tally: 386, left: 720, part: 720 });
  assert.deepEqual(summaryPlan(layoutAt(1440, 900)), { gap: 56, side: 460, tally: 844, left: 548, part: 756 });
  for (const [width, height] of CHECK_SIZES) {
    const { gap, side, tally, left, part } = summaryPlan(layoutAt(width, height));
    const content = width - 2 * layoutAt(width, height).page.pad;
    assert.ok(tally >= 300 && part >= 300 && part <= content, `${width}x${height}`);
    assert.ok(tally + (side && gap + side) <= content && left + (part < content ? gap + part : 0) <= content, `${width}x${height}`);
  }
});

test('partPlan: every step once, in order, on its bar at its beat; the bars of a hard spot together', () => {
  for (const [name, fixture] of FIXTURES) {
    const { summary, chart } = fixture.model;
    if (!summary) continue;
    for (const width of [328, 358, 592, 720, 756]) {
      const plan = partPlan(summary, chart, width);
      const where = `${name} at ${width}`;
      assert.ok(plan.perRow >= 2 && plan.perRow <= 8, where);
      const bars = plan.rows.flatMap((row) => row.cells.flatMap((cell) => cell.bars));
      assert.deepEqual(bars.map((bar) => bar.bar), summary.bars.map((bar) => bar.bar), `${where}: every bar once, in order`);
      assert.deepEqual(bars.map((bar) => bar.label), summary.bars.map((bar) => bar.label), where);
      assert.deepEqual(
        bars.flatMap((bar) => bar.marks.map((mark) => [mark.step, mark.status, mark.wrong])),
        summary.bars.flatMap((bar) => bar.steps.map((mark) => [mark.step, mark.status, mark.wrong])),
        `${where}: every step once, in order, with its mark`,
      );
      for (const row of plan.rows) {
        const weight = row.cells.reduce((sum, cell) => sum + cell.bars.reduce((all, bar) => all + bar.weight, 0), 0);
        assert.ok(weight <= plan.perRow + 0.4 + 1e-9, `${where}: a row of ${weight} bars`);
        assert.ok(
          row.fill >= 0 && Math.abs(Math.max(plan.perRow, weight) - weight - row.fill) < 0.011,
          `${where}: the row is filled up to its length`,
        );
        for (const cell of row.cells) {
          assert.ok(cell.bars.length >= 1);
          for (const bar of cell.bars) {
            assert.ok(bar.weight >= 1 / 3 && bar.weight <= 1, where);
            assert.ok(bar.size >= 7 && bar.size <= 19, `${where}: marks of ${bar.size} px`);
            assert.equal(bar.step, bar.marks[0].step);
            const px = Math.max(48, (width * bar.weight) / Math.max(plan.perRow, weight));
            let before = -Infinity;
            for (const mark of bar.marks) {
              assert.ok(mark.at > before, `${where}: bar ${bar.label}: the marks stand in the order of the steps`);
              // Whole, clear of the bar lines on both sides.
              const middle = (mark.at / 100) * px;
              assert.ok(middle >= 12 - 0.6 && middle <= px - 12 + 0.6, `${where}: bar ${bar.label}: a mark at ${middle} of ${px} px`);
              before = mark.at;
            }
            // No mark covers its neighbour by more than a sliver.
            for (let i = 1; i < bar.marks.length; i++) {
              const apart = ((bar.marks[i].at - bar.marks[i - 1].at) / 100) * px;
              assert.ok(apart >= Math.min(bar.size, 7) - 0.6, `${where}: bar ${bar.label}: marks ${apart} px apart at ${bar.size} px`);
            }
          }
          // A cell with a spot holds bars of that spot only, a cell without one a single bar of none.
          const inSpot = (bar, spot) => spot && bar.step >= spot.from && bar.step <= spot.to;
          if (cell.spot >= 0) {
            for (const bar of cell.bars) {
              assert.ok(inSpot(bar, summary.spots[cell.spot]), `${where}: bar ${bar.label} in the loop of spot ${cell.spot}`);
            }
          } else {
            assert.ok(cell.bars.length === 1 && !summary.spots.some((spot) => inSpot(cell.bars[0], spot)), where);
          }
        }
      }
      // Every bar of every spot is in a loop.
      const looped = plan.rows.flatMap((row) =>
        row.cells.filter((cell) => cell.spot >= 0).flatMap((cell) => cell.bars.map((bar) => bar.bar)),
      );
      const hard = summary.bars
        .filter((bar) => summary.spots.some((spot) => bar.steps[0].step >= spot.from && bar.steps[0].step <= spot.to))
        .map((bar) => bar.bar);
      assert.deepEqual(looped, hard, where);
    }
  }
});

test('partPlan: a pickup bar is narrow, and the steps of a bar stand where they fall in time', () => {
  const { summary, chart } = given.summary.model;
  const plan = partPlan(summary, chart, 358);
  const bars = plan.rows.flatMap((row) => row.cells.flatMap((cell) => cell.bars));
  assert.equal(bars[0].label, 'P');
  assert.ok(bars[0].weight < 0.5, `the pickup is ${bars[0].weight} of a bar`);
  assert.equal(bars[1].weight, 1);
  assert.equal(plan.rows[0].cells.flatMap((cell) => cell.bars).length, 3, 'the pickup rides along with two whole bars');
  // Bar 1: a step on the first beat stands at the left, a later one further right, in proportion.
  const first = bars[1];
  assert.equal(chart.steps[first.marks[0].step].beat, 1);
  assert.ok(first.marks[0].at < 12, `the first beat at ${first.marks[0].at}%`);
  const last = first.marks.at(-1);
  assert.ok(last.at > 60, `the last step of the bar at ${last.at}%`);
});

test('barWords: what a bar holds, for the name of its button', () => {
  assert.equal(
    barWords(
      {
        label: '8',
        marks: [
          { status: 'hit', wrong: 0 }, { status: 'hit', wrong: 1 }, { status: 'unconfirmed', wrong: 0 }, { status: 'skipped', wrong: 0 },
        ],
      },
      'mic',
    ),
    'Bar 8: 2 confirmed, 1 not confirmed, 1 moved on, 1 wrong key',
  );
  assert.equal(barWords({ label: 'P', marks: [{ status: 'hit', wrong: 0 }] }, 'mic'), 'Pickup bar: 1 confirmed');
  assert.equal(
    barWords(
      {
        label: '12',
        marks: [
          { status: 'early', wrong: 0 }, { status: 'late', wrong: 2 }, { status: 'miss', wrong: 1 }, { status: 'pending', wrong: 0 },
        ],
      },
      'keys',
    ),
    'Bar 12: 1 early, 1 late, 1 missed, 1 not played, 3 wrong keys',
  );
});

// ====================================================================================== pure: view-board.js

test('openingFor: an empty sheet until the song is written down, then its first bars, unless they cannot be read', async () => {
  const chart = tools.chart('both', 0);
  assert.deepEqual(openingFor(1440, 298, chart), { width: 1440, height: 298, scale: 1, score: null });
  while (!scoreReady(chart)) await new Promise((done) => onScore(done));
  const sheet = openingFor(1440, 298, chart);
  assert.deepEqual([sheet.width, sheet.height, sheet.scale, sheet.score.w, sheet.score.h], [1440, 298, 1, 1440, 298]);
  assert.equal(openingFor(1440, 298, chart), sheet, 'the same object for the same question: nothing is drawn again');
  assert.equal(openingFor(1440, 260, chart).score.h, 260);
  assert.equal(openingFor(1440, 298, tools.chart('right', 0)).score, null, 'another chart is another question');
  assert.equal(openingFor(110, 130, chart), null, 'not even one bar in so little: the keyboard stands there');

  // More than one bar, however low the picture is: where they have no room as they are, they are drawn larger and made smaller.
  for (const width of [744, 768, 1024, 1366, 1920]) {
    for (let height = 130; height <= 360; height += 10) {
      const { scale, score } = openingFor(width, height, chart);
      const where = `${width}x${height}`;
      assert.ok(score.rows * score.cols > 1, `${where}: one bar all by itself`);
      // (The two staves of these bars, with octaves up to the F over the third line that is added, are 35 of them high.)
      assert.ok(score.space * scale >= Math.max(3.7, height / 36), `${where}: ${score.space * scale} px between two lines`);
      assert.ok(Math.abs(score.h * scale - height) < 0.01, `${where}: ${score.h * scale} px high`);
      const over = score.w * scale - width;
      assert.ok(over > -0.01 && over < 1, `${where}: ${over} px beyond the edge`);
      if (height >= 190) assert.equal(scale, 1, `${where}: as sharp as it can be`);
    }
  }
});

test('boardWindows: middle C is in the picture with the keys of the step wherever both fit, and it moves as little as it can', () => {
  // The four keys of a sound check: a low one, one under middle C, two high ones.
  const keys = [[34], [58], [73], [80]];
  const inside = (low, white, midi) => whiteIndex(midi) >= low && whiteIndex(midi) < low + white;
  for (const white of [22, 24, 26, 28, 34, 48]) {
    const lows = boardWindows(keys, white);
    lows.forEach((low, i) => {
      assert.ok(low >= 0 && low + white <= PIANO.white, `${white} keys: from ${low}`);
      assert.ok(inside(low, white, keys[i][0]), `${white} keys: the key of step ${i + 1} is in the picture`);
      if (Math.abs(whiteIndex(keys[i][0]) - whiteIndex(60)) < white - 1) {
        assert.ok(inside(low, white, 60), `${white} keys: middle C is there with key ${i + 1}`);
      }
    });
    assert.deepEqual([...lows].sort((a, b) => a - b), lows, 'it only ever moves up the piano, as the keys do');
  }
  assert.equal(new Set(boardWindows(keys, 34)).size, 1, 'where one picture holds them all it does not move');
  assert.deepEqual(boardWindows([[60]], PIANO.white), [0], 'the whole piano has one place');
  // Two keys further apart than the picture is wide, from middle C on: the keys come first.
  const far = boardWindows([[21, 40]], 14);
  assert.ok(inside(far[0], 14, 21) && inside(far[0], 14, 40) && !inside(far[0], 14, 60));
});

test('boardFor: one keyboard between the margins of the view, in the room it is given, its names all of one size and side by side', () => {
  const { chart } = given.soundcheck.model;
  const keys = [34, 58, 73, 80];
  const asks = keys.map((midi, at) => ({ L: [], R: keys.slice(0, at + 1), must: [midi] }));
  for (const [width, height] of CHECK_SIZES) {
    const view = layoutAt(width, height);
    const { names } = buildDisplay(chart, view);
    const room = checkPlan(view, width < 600 ? 2 : 1).board;
    const { height: used, layout, display } = boardFor({ height: room, hands: 'right', asks, names, view });
    const where = `${width}x${height}`;
    const [panel] = layout.panels;
    assert.ok(used <= room, `${where}: ${used} px in ${room}`);
    assert.deepEqual([panel.rect.x, panel.rect.w], [view.margin, width - 2 * view.margin], where);
    assert.ok(
      Math.abs(panel.keyW * panel.white - panel.rect.w) < 1e-6 && panel.keyW >= 14,
      `${where}: ${panel.white} keys of ${panel.keyW.toFixed(1)} px`,
    );
    const rows = [panel.flags, panel.keys, panel.lamps, ...(panel.locator ? [panel.locator] : [])];
    rows.forEach((row, i) => assert.equal(row.y, i ? rows[i - 1].y + rows[i - 1].h : 0, `${where}: the rows stand one on the other`));
    assert.equal(rows.at(-1).y + rows.at(-1).h, used, where);
    assert.ok(
      layout.flag.single >= 38 && layout.flag.single > MIN_TEXT && layout.flag.single <= 120, `${where}: names of ${layout.flag.single} px`,
    );
    assert.ok(panel.keys.h >= 40, `${where}: keys of ${panel.keys.h} px`);
    // Every step has the key it asks for, and the others where the picture reaches them.
    display.steps.forEach((step, i) => {
      assert.ok(step.R.keys.includes(keys[i]), `${where}: step ${i + 1} shows its key`);
      assert.deepEqual(step.R.names, step.R.keys.map((midi) => names[midi]));
      const { list, at } = display.windows[0];
      const { low, count } = list[at[i]];
      for (const midi of step.R.keys) assert.ok(whiteIndex(midi) >= low && whiteIndex(midi) < low + count, where);
    });
  }
  // Where the page lets one choose how the keys are called, the picture is as high in Do Re Mi, whose flags are lower for want of width.
  const four = [44, 56, 61, 77];
  const ways = ['letters', 'solfege'].map((way) => Array.from({ length: 128 }, (_, midi) => noteName(midi, {
    key: chart.song.key, names: way, octave: false,
  })));
  let lower = 0;
  for (const [width, height] of CHECK_SIZES) {
    const phone = layoutAt(width, height);
    const [letters, solfege] = ways.map((called) => boardFor({
      height: checkPlan(phone, 2).board, hands: 'right', asks: [{ L: [], R: four }], names: called, ways, view: phone,
    }));
    assert.equal(solfege.height, letters.height, `${width}x${height}`);
    if (solfege.layout.flag.row < letters.layout.flag.row) lower += 1;
  }
  assert.ok(lower > 2, `the flags are lower in ${lower} windows`);
  // Both hands: what each is asked for stands in its own ink, and a hand with nothing to do is not there.
  const view = layoutAt(1440, 900);
  const { names } = buildDisplay(chart, view);
  const chord = boardFor({ height: 300, hands: 'both', asks: [{ L: [41], R: [65, 69, 72] }], names, view });
  assert.deepEqual([chord.display.steps[0].L.keys, chord.display.steps[0].R.keys], [[41], [65, 69, 72]]);
  assert.equal(boardFor({ height: 300, hands: 'both', asks: [{ L: [], R: [65] }], names, view }).display.steps[0].L, null);
  // A chord that is to be struck is there whole on the narrowest phone too, on keys as narrow as that takes.
  const wide = [{ L: [32, 44], R: [68, 72, 75, 80] }];
  for (const [width, height] of [[320, 568], ...CHECK_SIZES]) {
    const phone = layoutAt(width, height);
    const made = (whole) => boardFor({ height: 200, hands: 'both', asks: wide, names, view: phone, whole });
    const [{ L, R }] = made(true).display.steps;
    assert.deepEqual([L.keys, R.keys], [wide[0].L, wide[0].R], `${width}x${height}`);
    const [{ low, count }] = made(true).display.windows[0].list;
    assert.ok(whiteIndex(32) >= low && whiteIndex(80) < low + count, `${width}x${height}: ${count} keys from ${low}`);
    if (width >= 640) assert.deepEqual(made(true).layout, made(false).layout, `${width}x${height}: no narrower than they need be`);
  }
});

// ======================================================================================= pure: view-menu.js

test('stepValue: a step down or up on the grid of the setting, within its limits', () => {
  assert.deepEqual(Object.keys(STEPPERS), ['tempo', 'transpose', 'autoAdvance']);
  assert.equal(stepValue('tempo', 1, -1), 0.95);
  assert.equal(stepValue('tempo', 1, 1), 1, 'it stops at the limit');
  assert.equal(stepValue('tempo', 0.4, -1), 0.4);
  assert.equal(stepValue('tempo', 0.7, 1), 0.75);
  assert.equal(stepValue('tempo', 0.72, -1), 0.65, 'a value off the grid lands on it');
  assert.equal(stepValue('tempo', undefined, -1), 0.95);
  // Twelve presses from one end reach the other, with no dust from the arithmetic.
  let tempo = 1;
  const seen = [];
  for (let i = 0; i < 14; i++) seen.push((tempo = stepValue('tempo', tempo, -1)));
  assert.deepEqual(seen, [0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45, 0.4, 0.4, 0.4]);
  assert.equal(stepValue('transpose', 0, -1), -1);
  assert.equal(stepValue('transpose', 12, 1), 12);
  assert.equal(stepValue('transpose', -12, -1), -12);
  assert.equal(stepValue('autoAdvance', 0, -1), 0);
  assert.equal(stepValue('autoAdvance', 3, 1), 4);
  assert.equal(stepValue('autoAdvance', 10, 1), 10);
  assert.equal(stepValue('autoAdvance', NaN, 1), 4);
});

test('the words of the menu for its numbers', () => {
  assert.deepEqual(tempoWords(0.7, 116), { text: '70%', sub: '81 BPM' });
  assert.deepEqual(tempoWords(1, 116), { text: '100%', sub: '116 BPM' });
  assert.deepEqual(tempoWords(0.55, 0), { text: '55%', sub: '' });
  assert.deepEqual(tempoWords(undefined), { text: '100%', sub: '' });
  assert.deepEqual(transposeWords(0), { text: 'As written', sub: '' });
  assert.deepEqual(transposeWords(2), { text: 'Up 2', sub: 'semitones' });
  assert.deepEqual(transposeWords(-1), { text: 'Down 1', sub: 'semitone' });
  assert.deepEqual(transposeWords(-12), { text: 'Down 12', sub: 'semitones' });
  assert.equal(advanceWords(0), 'Never');
  assert.equal(advanceWords(1), 'After 1 try');
  assert.equal(advanceWords(3), 'After 3 tries');
  assert.equal(advanceWords(undefined), 'Never');
});

test('inputWords: the running input says its state and its device, any other what it is; the microphone what becomes of the sound', () => {
  for (const recording of Object.keys(RECORDED)) {
    const words = (way, input) => inputWords(way, input, recording);
    assert.equal(
      words('mic', { source: 'mic', status: 'listening', device: 'Built-in microphone' }), 'Listening \u00b7 Built-in microphone',
    );
    assert.equal(words('mic', { source: 'mic', status: 'paused', device: '' }), 'Paused');
    assert.equal(words('mic', { source: 'mic', status: 'recovering', device: '' }), 'Coming back');
    assert.equal(
      words('midi', { source: 'midi', status: 'listening', device: 'Digital Piano MIDI 1' }), 'Listening \u00b7 Digital Piano MIDI 1',
    );
    assert.equal(words('midi', { source: 'mic', status: 'listening', device: 'x' }), INPUT_ABOUT.midi);
    assert.equal(words('mic', { source: 'none', status: 'off' }), RECORDED[recording].mic);
    assert.equal(words('keys', { source: 'keys', status: 'listening' }), `On. ${INPUT_ABOUT.keys}`);
    assert.equal(words('mic', { source: 'mic', status: 'who-knows' }), 'Off');
  }
});

test('lettersWords: where the letter rows of a computer keyboard play, and no letter by its name', () => {
  assert.equal(lettersWords(null, null), '');
  const { names } = buildDisplay(given.menu.model.chart, layoutAt(390, 844));
  const words = lettersWords({ low: 46, high: 79 }, { names });
  assert.match(words, /The lowest is the second B\u266d below middle C, the highest the second G above middle C\./);
  assert.match(words, /The two keys right of the 0 move them an octave down or up\./);
  assert.match(words, /The letters show on the keys once you have pressed one\./);
  // Moved, it says the new place; a song in another key gives the names.
  assert.match(
    lettersWords({ low: 34, high: 67 }, { names }),
    /The lowest is the third B\u266d below middle C, the highest the first G above middle C\./,
  );
  const sharp = names.map((name) => (name === 'Bb' ? 'A#' : name));
  assert.match(lettersWords({ low: 46, high: 79 }, { names: sharp }), /the second A\u266f below middle C/);
  const { model } = own['menu-solfege'];
  const sung = buildDisplay(model.chart, layoutAt(390, 844, model), { names: 'solfege' });
  assert.match(
    lettersWords({ low: 46, high: 79 }, sung, 'solfege'),
    /The lowest is the second Si\u266d below middle Do, the highest the second Sol above middle Do\./,
  );
  assert.match(
    lettersWords({ low: 48, high: 81 }, null, 'solfege'), /the first Do below middle Do, the highest the second La above middle Do/,
  );
  // On a German keyboard Y and Z change places, on a French one A and Q: what is said of the rows holds for all.
  for (const said of [words, INPUT_ABOUT.keys]) assert.ok(!/\b[A-Z] to |\bQWERTY\b|[\[\]=]|\bletter [A-Z]\b/.test(said), said);
});

test('chordExample: the first chord of the song that is more than a letter, by the names its keys have everywhere else', () => {
  // In the first bar, on the second half of its second beat: an F over A flat, C flat and D flat.
  assert.deepEqual(NOTE_NAMES.map((names) => chordExample(given.menu.model.chart, names)), ['D\u266d7', 'Re\u266d7']);
  assert.deepEqual([1, 3, 6].map((by) => chordExample(tools.chart('both', by), 'letters')), ['D7', 'E7', 'G7']);
  const song = (tonic, mode, ...chords) => ({ song: { key: tonic ? { tonic, mode } : null }, steps: chords.map((chord) => ({ chord })) });
  assert.equal(chordExample(song('F#', 'major', null, 'F#', 'N.C.', 'C#7', 'A#m'), 'letters'), 'C\u266f7');
  assert.equal(chordExample(song('C#', 'minor', 'G#7/B#'), 'letters'), 'G\u266f7/C', 'the key it stands on is C in this song');
  // A song that has none to show: B flat minor, which is A sharp minor among sharps.
  assert.deepEqual(NOTE_NAMES.map((names) => chordExample(song('F#', 'major', 'F#', 'B'), names)), ['A\u266fm', 'La\u266fm']);
  for (const chart of [song('', '', null), song('', ''), null]) assert.equal(chordExample(chart, 'solfege'), 'Si\u266dm');
});

test('loopPlan: what the loop goes round, and the bar it could go round instead', () => {
  const { model } = given.menu;
  const { chart, practice } = model;
  const stepsOf = (bar) => chart.steps.map((step, i) => (step.bar === bar ? i : -1)).filter((i) => i >= 0);
  const bar = chart.steps[practice.step].bar;
  const here = stepsOf(bar);
  const one = { title: barsTitle(bar, bar), from: here[0], to: here.at(-1) };
  const looped = { ...model, settings: { ...model.settings, loop: true } };
  assert.deepEqual(loopPlan(model), { round: '', bar: one });
  assert.deepEqual(loopPlan(looped), { round: '', bar: one }, 'a loop round the section needs no words of its own');
  const round = { ...looped, practice: { ...practice, range: { from: one.from, to: one.to } } };
  assert.deepEqual(loopPlan(round), { round: one.title, bar: null }, 'round this bar already: it is said, and not offered again');
  assert.deepEqual(loopPlan({ ...model, practice: round.practice }).bar, one, 'the loop is off: the bar can be looped again');
  const two = stepsOf(bar + 1);
  const spot = { ...looped, practice: { ...practice, range: { from: one.from, to: two.at(-1) } } };
  assert.deepEqual(loopPlan(spot), { round: barsTitle(bar, bar + 1), bar: one });
  // Play that has run to its end stands behind the last step: the last bar is where it is.
  const range = { from: chart.sections[0].firstStep, to: chart.sections[0].lastStep };
  const ended = { ...model, practice: { ...practice, step: range.to + 1, range } };
  assert.equal(loopPlan(ended).bar.to, range.to);
  // Off the practice screen there is no bar one is at.
  for (const name of ['menu-start', 'menu-summary']) assert.deepEqual(loopPlan(own[name].model), { round: '', bar: null }, name);
});

test('canCheck: the sound check can be run again only while the microphone is the running input', () => {
  assert.equal(canCheck(given.menu.model), true);
  assert.equal(canCheck(own['menu-no-midi'].model), true, 'paused: the controller wakes it');
  assert.equal(canCheck(own['menu-start'].model), false, 'nothing runs yet');
  assert.equal(canCheck(own['menu-keys'].model), false);
  assert.equal(canCheck(own['menu-along'].model), false, 'a MIDI keyboard has nothing to check');
  assert.equal(canCheck({ chart: {}, input: { source: 'mic', status: 'starting' } }), false);
  assert.equal(canCheck({ chart: {}, input: { source: 'mic', status: 'error' } }), false);
  assert.equal(canCheck({ chart: null, input: { source: 'mic', status: 'listening' } }), false);
});

// ============================================================================================== the sources

const read = (file) => readFileSync(path.join(pianoDir, file), 'utf8');

test('the marks of the summary are the shared ones', () => {
  // The marked part and the tally draw view-glyphs.js STATUS_ICON: one shape for one meaning on every screen.
  assert.deepEqual(STATUS_ICON, { hit: 'tick', early: 'early', late: 'late', miss: 'miss', skipped: 'skip', unconfirmed: 'ring' });
});

test('the sources: what is announced, no window or document at import time, no timers', () => {
  // The parts the pages are made of; none of them knows another screen's parts or the view.
  const known = [
    './lyric-rows.js', './theory.js', './view-data.js', './view-glyphs.js', './view-keys.js', './view-layout.js', './view-board.js',
    './view-opening.js', './view-text.js', './score-load.js', './words.js',
  ];
  // What came of files on the first page, and what passes while a sheet is open.
  const announced = { 'view-pages.js': ['role="status" data-slot="said">'], 'view-text.js': ['role="status">'] };
  for (const file of ['view-pages.js', 'view-board.js', 'view-opening.js', 'view-menu.js', 'view-text.js']) {
    const source = read(file);
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
    const live = code.match(/aria-live|role="(alert|status|log)"[^>]*>/g) || [];
    assert.deepEqual(live, announced[file] || [], file);
    assert.ok(!/\b(setTimeout|setInterval|requestAnimationFrame)\b/.test(code), `${file} starts a timer`);
    assert.ok(
      !/\bwindow\b|\bdocument\b|\bmatchMedia\b|\binnerWidth\b|\blocalStorage\b/.test(code),
      `${file} reaches for the window or the document`,
    );
    // What the footer would cut is measured, once a page is drawn, and nothing else. (The menu looks where the control stands that
    // was pressed.)
    const rest = code.replace(/\n {2}const rangeOf = [\s\S]*?\n {2}const draw = /, '');
    assert.ok(
      !/getBoundingClientRect|offsetWidth|offsetHeight|clientWidth|clientHeight|getComputedStyle/.test(rest),
      `${file} measures the document`,
    );
    if (file !== 'view-menu.js') assert.ok(!/getClientRects|createRange/.test(rest), `${file} measures the document`);
    assert.ok(!/\bfetch\(|XMLHttpRequest|navigator\./.test(code), `${file} asks the browser for something`);
    for (const [, from] of code.matchAll(/\bfrom '([^']+)'/g)) assert.ok(known.includes(from), `${file} imports ${from}`);
    if (file !== 'view-board.js') assert.ok(!code.includes('./view-keys.js'), `${file} imports the keyboard: only view-board.js does`);
    // Every export states its contract.
    for (const match of source.matchAll(/^export (?:function|const) (\w+)/gm)) {
      assert.ok(source.slice(0, match.index).trimEnd().endsWith('*/'), `${file}: ${match[1]} has no JSDoc`);
    }
  }
});

test('the sources: whether something is recorded, and where it stays, is said by words.js alone', () => {
  const views = readdirSync(pianoDir).filter((file) => /^view.*\.js$/.test(file));
  assert.ok(views.includes('view-pages.js') && views.includes('view-menu.js') && views.length > 10, views.join(', '));
  for (const file of views) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\b[Rr]ecorded\b/, file); // (RECORDED is where the words are)
  }
});

test('view-pages.css: two queries, for what the layout cannot know, and no selector outside the two parts', () => {
  const css = read('view-pages.css').replace(/\/\*[\s\S]*?\*\//g, '');
  // Whether the system forces its own colours, and whether there is a mouse to drag a file with.
  const queries = css.match(/@media[^{]*\{/g);
  assert.deepEqual([...new Set(queries)].sort(), ['@media (forced-colors: active) {', '@media (hover: hover) and (pointer: fine) {']);
  assert.ok(!/@container|@import|url\(/.test(css), 'view-pages.css decides something by a query, or loads something');
  assert.ok(!/font-family/.test(css), 'view-pages.css names a font: the stacks are the tokens of style.css');
  for (const rule of queries.reduce((rest, query) => rest.replace(query, ''), css).split('}')) {
    const selector = rule.split('{')[0].trim();
    if (!selector) continue;
    for (const one of selector.split(',')) {
      assert.match(one.trim(), /^\.part-(pages|menu)\b/, `a selector outside the two parts: ${one.trim()}`);
    }
  }
});

test('view-pages.css: every class it styles is one the parts write', () => {
  const css = read('view-pages.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const writers = [
    'view-pages.js', 'view-board.js', 'view-opening.js', 'view-menu.js', 'view-songs.js', 'view-text.js', 'view-glyphs.js', 'view.js',
  ];
  const source = writers.map(read).join('\n');
  const names = new Set([...css.matchAll(/\.([a-z][\w-]*)/gi)].map((match) => match[1]).filter((name) => !/^\d/.test(name)));
  const unused = [...names].filter((name) => !new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(source));
  assert.deepEqual(unused, []);
});

// Adds every module that a file imports, itself or through another, to those there are.
function follow(file, needed = new Set()) {
  for (const [, from] of read(file).matchAll(/^(?:import|export)\b[^;]*?\bfrom '\.\/([^']+)'/gm)) {
    if (needed.has(from)) continue;
    needed.add(from);
    follow(from, needed);
  }
  return needed;
}

test('index.html: every module main.js needs is on the list that is fetched at once, and every file it names is in the folder', () => {
  const needed = follow('main.js');
  assert.ok(needed.size > 20, `only ${needed.size} modules were found`);
  const html = read('index.html');
  const listed = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((match) => match[1]);
  assert.deepEqual(listed.toSorted(), [...needed].sort(), 'the modulepreload links and the imports differ');
  // Nothing by a path that leaves the folder: the page is also shown from elsewhere, in a frame. (Its own address is no file.)
  for (const [, address] of html.replace(/<link rel="canonical"[^>]+>/, '').matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    if (address.startsWith('data:')) continue;
    assert.match(address, /^[\w-]+\.(?:js|css|png|webmanifest)$/);
    assert.ok(existsSync(path.join(pianoDir, address)), `${address} does not exist`);
  }
});

test('score-load.js: what sheet music alone needs is not fetched with the page, and later all of it at once', () => {
  const first = follow('main.js');
  const code = read('score-load.js').replace(/\/\*[\s\S]*?\*\//g, '');
  const later = [...code.matchAll(/\bimport\('\.\/([^']+)'\)/g)].map((match) => match[1]);
  assert.ok(later.length > 1, 'nothing is fetched later');
  // One that is missing here would only be asked for when the file that imports it has come.
  const wanted = new Set(later);
  for (const file of later) follow(file, wanted);
  const alone = [...wanted].filter((file) => !first.has(file)).sort();
  assert.deepEqual(later.toSorted(), alone, 'each has to be named there, and imported by nothing the page begins with');
});

// A module with syntax the browser does not know is not run at all, and with it the whole page. A tablet on a music stand
// is often an old one.
test('no module looks behind in a regular expression: Safari before 16.4 cannot read that', () => {
  const modules = readdirSync(pianoDir).filter((name) => name.endsWith('.js'));
  assert.ok(modules.length > 25, `only ${modules.length} modules were found`);
  assert.deepEqual(modules.filter((name) => /\(\?<[=!]/.test(read(name))), []);
});

// ============================================================================================ in the browser

/**
 * Looks at what the fixture page shows, from inside it. Returns plain data: the layout, the errors the page
 * collected, what is wrong with the geometry and the contrast of the pages and the menu (sentences), and what
 * they mark, for holding against the Model in Node.
 */
function inspect() {
  const fx = window.fixture;
  const layout = fx.view.layout();
  const problems = [];
  const stage = document.querySelector('.view-stage');
  const pagesRoot = document.querySelector('.part-pages');
  const menuHost = document.querySelector('.view-menu');
  const menuOpen = Boolean(menuHost && !menuHost.hidden);
  const sheets = [...document.querySelectorAll('.part-menu')];
  // The menu or the songs: the one that is open.
  const sheet = sheets.find((el) => !menuOpen || el.getClientRects().length > 0);
  const onPage = Boolean(pagesRoot && !pagesRoot.hidden);
  const view = stage.getBoundingClientRect();
  const TOL = 0.75;
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const all = (root, selector) => (root ? [...root.querySelectorAll(selector)] : []);
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  // The keyboard of a page is drawn by view-keys.js, its sheet music by view-score.js: their colours and their text are looked
  // at in the tests of those parts.
  const drawn = (el) => Boolean(el.closest('.part-keys, .part-score'));
  const name = (el) => {
    const cls = typeof el.className === 'string' ? el.className : el.className.baseVal || '';
    const id = el.dataset && el.dataset.id ? `[${el.dataset.id}]` : '';
    return `${el.tagName.toLowerCase()}${cls.trim() ? `.${cls.trim().replace(/\s+/g, '.')}` : ''}${id}`;
  };
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left - view.left, y: r.top - view.top, w: r.width, h: r.height, r: r.right - view.left, b: r.bottom - view.top };
  };
  const bad = (what) => {
    if (problems.length < 40 && !problems.includes(what)) problems.push(what);
  };

  // ---- colours

  const parse = (value) => {
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(value);
    if (!m) return null;
    const alpha = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: +m[1], g: +m[2], b: +m[3], a: alpha };
  };
  const luminance = ({ r, g, b }) => {
    const lin = (v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const ratio = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const hex = (c) => `#${[c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  // The colour behind an element: the nearest fill under it. Every fill of the two parts is opaque.
  const behind = (el) => {
    for (let at = el; at && at.nodeType === 1; at = at.parentElement) {
      const fill = parse(getComputedStyle(at).backgroundColor);
      if (fill && fill.a > 0.99) return fill;
      if (fill && fill.a > 0.01) bad(`a fill that is neither clear nor opaque on ${name(at)}`);
    }
    return parse(getComputedStyle(document.body).backgroundColor);
  };
  const seenPairs = new Set();
  let checkedText = 0;
  let checkedMarks = 0;
  const contrast = (el, colour, least, kind, ground = behind(el)) => {
    if (!colour || !ground) {
      bad(`a colour that cannot be read on ${name(el)}`);
      return;
    }
    const key = `${kind}|${hex(colour)}|${hex(ground)}`;
    if (seenPairs.has(key)) return;
    seenPairs.add(key);
    const got = ratio(colour, ground);
    if (got < least) bad(`${kind} ${hex(colour)} on ${hex(ground)} is ${got.toFixed(2)}:1, under ${least}:1 (${name(el)})`);
  };
  const lookAtColours = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue.trim()) continue;
      const el = node.parentElement;
      if (!el || el.closest('.vh') || el.tagName === 'OPTION' || drawn(el) || !shown(el)) continue;
      const style = getComputedStyle(el);
      checkedText += 1;
      contrast(el, parse(style.color), 4.5, 'text');
      // A label is set at a share of its size and drawn taller where the system has no condensed face: its size is the one asked for.
      const label = el.closest('.lbl');
      const size = parseFloat(style.fontSize) / (label ? parseFloat(getComputedStyle(label).getPropertyValue('--cnd-fs')) || 1 : 1);
      if (size < 14 - 0.05) bad(`text of ${size.toFixed(1)} px in ${name(el)}: "${node.nodeValue.trim().slice(0, 30)}"`);
      if (parseFloat(style.opacity) < 1) bad(`faded text in ${name(el)}`);
    }
    for (const el of all(root, 'select')) if (shown(el)) contrast(el, parse(getComputedStyle(el).color), 4.5, 'text');
    // The drawn marks: accidentals and the shared marks.
    for (const el of all(root, 'svg.ic, svg.fl')) {
      if (!shown(el) || drawn(el) || el.closest('.vh')) continue;
      checkedMarks += 1;
      contrast(el, parse(getComputedStyle(el).fill), 3, 'mark');
      // A drawn sign is a picture, and a line may break beside a picture: it stands where lines do not break.
      if (el.matches('.fl') && getComputedStyle(el.parentElement).whiteSpace !== 'nowrap') {
        bad(`a line may break between a letter and its sign in ${name(el.parentElement)}`);
      }
    }
    // The marks of the marked part, on the sheet of their bar.
    for (const bar of all(root, 'svg.mp-marks')) {
      const ground = behind(bar);
      for (const el of all(bar, '.mk, .wx')) {
        checkedMarks += 1;
        const ring = el.querySelector('.o');
        contrast(el, parse(ring ? getComputedStyle(ring).stroke : getComputedStyle(el).fill), 3, 'mark', ground);
      }
    }
    // Lines that carry meaning: the outline of every control, the ladder, the share of a section.
    for (const el of all(root, '.btn, select, .ladder i, .mn-meter, .mn-state, .mp-bar, .boxed, .pill, .mn-val')) {
      if (!shown(el)) continue;
      const style = getComputedStyle(el);
      if (parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none') {
        const line = parse(style.borderTopColor);
        const fill = parse(style.backgroundColor);
        const outside = el.parentElement ? behind(el.parentElement) : null;
        // An outline does its work against what is inside it or against what is outside it.
        if (
          line && outside && ratio(line, outside) < 3 && !(fill && fill.a > 0.99 && ratio(fill, outside) >= 3)
          && !(fill && fill.a > 0.99 && ratio(line, fill) >= 3)
        ) {
          bad(`the outline ${hex(line)} of ${name(el)} is ${ratio(line, outside).toFixed(2)}:1 on ${hex(outside)}`);
        }
      }
    }
    for (const el of all(root, '.ladder i.on, .mn-meter i')) {
      if (shown(el)) {
        contrast(el, parse(getComputedStyle(el).backgroundColor), 3, 'fill', behind(el.parentElement.parentElement));
      }
    }
  };

  // ---- a browser that translates the page

  // It leaves alone what is marked, and the name of a note is, wherever it stands in words: read as a word, Do is a verb.
  // (Not looked at: the titles of songs and the names of files, the names a song gives its parts, as "Part A", and the article A,
  // also before MIDI.)
  const lookAtNames = (root) => {
    const { chart } = window.fixture.model;
    const parts = chart ? chart.sections.map((section) => section.name) : [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (el.closest('[translate="no"], .st-song, .mn-songs, .sn-title, [data-slot="said"]')) continue;
      const said = parts.reduce((text, part) => text.split(part).join(''), node.nodeValue);
      if (/\b(Do|Re|Mi|Fa|Sol|La|Si|[B-G])\b|\bA\b(?! (?:[a-z.]|MIDI))/.test(said)) {
        bad(`a name that may be translated in ${name(el)}: "${node.nodeValue.trim().slice(0, 40)}"`);
      }
    }
  };

  // ---- geometry

  const lookAtScroller = (scroller, what) => {
    if (scroller.scrollWidth > scroller.clientWidth + 1) bad(`${what} is ${scroller.scrollWidth} px wide inside ${scroller.clientWidth}`);
    // Nothing round it can be scrolled: a control reached with Tab would push the band out of the window.
    for (let el = scroller.parentElement; el && el !== document.documentElement; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0) {
        bad(`${name(el)} round ${what} holds ${el.scrollHeight} px in ${el.clientHeight}`);
      }
    }
    const frame = box(scroller);
    const pad = Math.min(16, parseFloat(getComputedStyle(stage).getPropertyValue('--page-pad')) || 0);
    for (const el of all(scroller, '*')) {
      if (el.closest('.vh') || drawn(el) || (el.parentElement && el.parentElement.closest('svg')) || !shown(el)) continue;
      // The title on the stand has one line in the menu, and an ellipsis where that ends: what goes on behind it is not seen.
      const r = box(el.matches('.mn-songs bdi') ? el.parentElement : el);
      if (r.w === 0 && r.h === 0) continue;
      if (r.x < frame.x - TOL || r.r > frame.r + TOL) {
        bad(`${name(el)} reaches from ${r.x.toFixed(1)} to ${r.r.toFixed(1)} px, outside ${what}`);
      }
      // What is read and what is pressed keeps clear of the edge: at least the margin the sheet gives (16 px).
      // (Of the way to the songs, which goes from edge to edge, the words are.)
      if (!el.matches('.btn, input, select, p, h2, h3, .lbl, .mn-t, .tc, .mp-row') || el.matches('.sc-now, .mn-songs .btn')) continue;
      if (el.closest('.pg-band, .mn-band')) continue;
      if (r.x < frame.x + pad - TOL || r.r > frame.r - pad + TOL) {
        bad(`${name(el)} stands in the margin of ${what}: ${r.x.toFixed(1)} to ${r.r.toFixed(1)} px`);
      }
    }
  };
  const clipped = (el) => el.scrollWidth > el.clientWidth + 1;
  // A label has room for accents over its line and under it.
  const onTwoLines = (label) => {
    const { fontSize, paddingTop, paddingBottom } = getComputedStyle(label);
    return label.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom) > parseFloat(fontSize) * 1.5;
  };
  // `scroller`: what is inside it is seen only where the scroller is, so only that much of it can lie over a neighbour.
  const lookAtControls = (root, what, scroller) => {
    const controls = all(root, 'button, select, input:not(.vh), label.btn, a[href]').filter(shown);
    const frame = box(scroller);
    const seen = (el) => {
      const r = box(el);
      if (!scroller.contains(el)) return r;
      const y = Math.max(r.y, frame.y);
      const b = Math.min(r.b, frame.b);
      return { ...r, y, b, h: Math.max(0, b - y) };
    };
    for (const el of controls) {
      const r = box(el);
      if (r.w < 48 - 0.5 || r.h < 48 - 0.5) bad(`${name(el)} in ${what} is ${r.w.toFixed(1)} x ${r.h.toFixed(1)} px: under 48`);
      const label = (el.getAttribute('aria-label') || text(el) || '').trim();
      const field = ['SELECT', 'INPUT'].includes(el.tagName);
      if (!label && !field) bad(`${name(el)} in ${what} has no name`);
      if (field && !el.closest('label') && !el.getAttribute('aria-label')) bad(`${name(el)} has no label`);
      if (el.tagName === 'BUTTON' && el.type !== 'button') bad(`${name(el)} is a submit button`);
    }
    const boxes = controls.map(seen);
    for (let i = 0; i < controls.length; i++) {
      const a = boxes[i];
      for (let j = i + 1; j < controls.length; j++) {
        if (controls[i].contains(controls[j]) || controls[j].contains(controls[i])) {
          bad(`${name(controls[j])} lies inside ${name(controls[i])}`);
          continue;
        }
        const b = boxes[j];
        const w = Math.min(a.r, b.r) - Math.max(a.x, b.x);
        const h = Math.min(a.b, b.b) - Math.max(a.y, b.y);
        if (w > 4 && h > 4) bad(`${name(controls[i])} and ${name(controls[j])} in ${what} overlap by ${w.toFixed(1)} x ${h.toFixed(1)} px`);
      }
    }
    // Whatever answers a tap is a real control.
    for (const el of all(root, '[data-act], [data-set]')) {
      if (!['BUTTON', 'SELECT'].includes(el.tagName)) {
        bad(`${name(el)} acts but is no control`);
      }
    }
    // What scrolls is on the way of Tab; the heading of a page is not, but takes the focus when the page comes up.
    const reached = (el) => el.matches(el.tabIndex === 0 ? '.pg-main, .pg-body' : '.pg-title');
    for (const el of all(root, '[onclick], [tabindex]')) if (!reached(el)) bad(`${name(el)} has a tabindex or a handler of its own`);
    // (What came of files is, among the songs and on the first page, and what passes, in a sheet.)
    const told = ':is(.part-songs, [data-page="empty"]) [data-slot="said"], .part-menu .mn > div:last-child';
    const live = all(root, '[aria-live], [role="alert"], [role="status"]').filter((el) => !el.matches(told));
    if (live.length) bad(`${what} announces something`);
  };

  const out = {
    layout: {
      width: layout.width, height: layout.height, margin: layout.margin, page: { ...layout.page }, menu: { ...layout.menu },
      fingers: layout.panels.length > 0 || Boolean(layout.score && layout.score.finger), // there is a place for their numbers
    },
  };
  out.errors = fx.errors.slice();
  out.menuOpen = menuOpen;
  out.onPage = onPage;
  out.theme = document.documentElement.dataset.theme || 'auto';

  // ---- the pages

  if (onPage) {
    const root = pagesRoot;
    const main = root.querySelector('.pg-main');
    const band = root.querySelector('.pg-band');
    const body = root.querySelector('.pg-body');
    const foot = root.querySelector('.pg-foot');
    const { low } = layout.page;
    const rootBox = box(root);
    if (
      Math.abs(rootBox.x) > TOL || Math.abs(rootBox.y) > TOL || Math.abs(rootBox.w - layout.width) > TOL
      || Math.abs(rootBox.h - layout.height) > TOL
    ) {
      bad('the pages do not cover the view');
    }
    const scroller = low ? main : body;
    scroller.scrollTo({ top: 0, behavior: 'instant' });
    const bandBox = box(band);
    if (Math.abs(bandBox.h - layout.page.band) > TOL || Math.abs(bandBox.y) > TOL || Math.abs(bandBox.w - layout.width) > TOL) {
      bad(`the band is ${bandBox.w} x ${bandBox.h} at ${bandBox.y}, not ${layout.width} x ${layout.page.band} at the top`);
    }
    const buttons = all(foot, '.btn');
    const footShown = shown(foot);
    if (footShown !== buttons.length > 0) bad('a footer without a button, or a button without its footer');
    const footBox = box(foot);
    if (footShown) {
      // Over its buttons it may reach up to the top of a line that it would cut (footCuts): not on the start page, and not far.
      const rise = root.dataset.page === 'start' ? 0 : (layout.height - layout.page.footer - (low ? 0 : layout.page.band)) / 4;
      if (footBox.h < layout.page.footer - TOL || footBox.h > layout.page.footer + rise + TOL) {
        bad(`the footer is ${footBox.h} px high, not ${layout.page.footer}`);
      }
      if (Math.abs(footBox.b - layout.height) > TOL) bad('the footer does not stand at the bottom');
    }
    const scrollBox = box(scroller);
    const top = low ? 0 : layout.page.band;
    // In a low window the choices of the start page stand over the footer, and still.
    const line = root.querySelector('.pg > .st-picks');
    out.bottom = (footShown ? footBox.y : layout.height) - (line ? box(line).h : 0);
    if (Math.abs(scrollBox.y - top) > TOL || Math.abs(scrollBox.b - out.bottom) > TOL) {
      bad(`what scrolls reaches from ${scrollBox.y} to ${scrollBox.b}, not from ${top} to ${out.bottom}`);
    }
    const scrolls = (el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowY);
    if (!scrolls(scroller) || scrolls(low ? body : main)) bad('the wrong element scrolls');
    if (scroller.tabIndex !== 0 || scroller.getAttribute('role') !== 'region' || !scroller.getAttribute('aria-label')) {
      bad('what scrolls cannot be reached with the keyboard');
    }
    lookAtScroller(scroller, 'the page');

    // The band: everything in it, the heading cut only at the least size.
    for (const el of band.children) {
      const r = box(el);
      if (r.x < -TOL || r.r > layout.width + TOL || r.y < bandBox.y - TOL || r.b > bandBox.b + TOL) bad(`${name(el)} leaves the band`);
    }
    const title = band.querySelector('.pg-title .lbl');
    if (clipped(title) && parseFloat(title.style.getPropertyValue('--fs')) > 22) {
      bad(`the heading "${text(title)}" is cut at ${title.style.getPropertyValue('--fs')}`);
    }
    const sub = band.querySelector('.pg-sub');
    if (sub && box(sub).x < box(title).r - TOL) bad('the second label of the band lies over the heading');
    // Songs and Menu side by side at its end, as high as it is; the heading ends before them.
    const ways = all(band, '.pg-songs, .pg-menu');
    let end = layout.width;
    for (const el of [...ways].reverse()) {
      const r = box(el);
      if (r.w < 64 - 0.5) bad(`${name(el)} is under 64 px wide`);
      if (Math.abs(r.r - end) > TOL || Math.abs(r.h - bandBox.h) > TOL) bad(`${name(el)} does not close the band`);
      end = r.x;
    }
    if (ways.length && box(title).r > end) bad('the heading runs into the buttons of the band');
    for (const one of ways.flatMap((el) => all(el, '.lbl'))) if (clipped(one)) bad(`the label "${text(one)}" in the band is cut`);

    // The footer: one line of buttons at the height the Layout gives, their labels whole.
    const { pad } = layout.page;
    let edge = pad - TOL;
    for (const el of buttons) {
      const r = box(el);
      if (Math.abs(r.h - layout.page.button) > TOL) bad(`${name(el)} is ${r.h} px high, not ${layout.page.button}`);
      if (Math.abs(r.y + r.h / 2 - (layout.height - layout.page.footer / 2)) > 2.5) bad(`${name(el)} is not on the line of the footer`);
      if (r.x < edge) bad(`${name(el)} starts at ${r.x.toFixed(1)}: before ${edge.toFixed(1)}`);
      if (r.r > layout.width - pad + TOL) bad(`${name(el)} ends at ${r.r.toFixed(1)}: past the margin`);
      edge = r.r + 8 - TOL;
    }
    for (const one of all(root, '.pg-row .lbl')) {
      if (clipped(one)) bad(`the label "${text(one)}" of a big button is cut`);
      if (onTwoLines(one)) bad(`the label "${text(one)}" of a big button is on two lines`);
      if (parseFloat(getComputedStyle(one).fontSize) < 22 * 0.8) {
        bad(`the label "${text(one)}" of a big button is set at ${getComputedStyle(one).fontSize}`);
      }
    }
    // Labels that must be whole wherever they stand.
    for (const one of all(root, 'h2 .lbl, .zone .lbl, .sc-level .lbl, .facts .lbl, .pill .lbl, .st-setup .lbl, .mp-no .lbl, .bn .lbl')) {
      if (shown(one) && !one.closest('.st-song, .vh') && clipped(one)) bad(`the label "${text(one)}" is cut`);
    }
    // The title of the song: three lines at most, and only the last of them may be cut (a title longer than that).
    const titleLines = all(root, '.st-song .lbl');
    if (titleLines.length > 3) bad(`the title of the song takes ${titleLines.length} lines`);
    titleLines.forEach((one, at) => {
      if (at < titleLines.length - 1 && clipped(one)) bad(`line ${at + 1} of the title of the song is cut: "${text(one)}"`);
      if (onTwoLines(one)) bad(`line ${at + 1} of the title of the song is on two lines`);
    });
    // A name on the card of a way in stands inside it.
    for (const one of all(root, '.alt b')) {
      const [name_, card] = [box(one), box(one.closest('.btn'))];
      if (name_.x < card.x + 3 - TOL || name_.r > card.r - 3 + TOL) bad(`the name "${text(one)}" is wider than its card`);
    }
    lookAtControls(root, 'the page', scroller);
    lookAtNames(root);
    if (!menuOpen) lookAtColours(root);
  }

  // ---- the menu

  if (menuOpen) {
    const root = sheet;
    const want = layout.menu;
    const got = box(root);
    if (
      Math.abs(got.x - want.x) > TOL || Math.abs(got.y - want.y) > TOL || Math.abs(got.w - want.w) > TOL || Math.abs(got.h - want.h) > TOL
    ) {
      bad('the sheet is not at the place the Layout gives');
    }
    const band = root.querySelector('.mn-band');
    const body = root.querySelector('.mn-body');
    const bandBox = box(band);
    if (Math.abs(bandBox.h - layout.page.band) > TOL || Math.abs(bandBox.y - want.y) > TOL) bad('the band of the menu is not at its top');
    const bodyBox = box(body);
    if (Math.abs(bodyBox.y - (want.y + layout.page.band)) > TOL || Math.abs(bodyBox.b - (want.y + want.h)) > TOL) {
      bad('the body of the menu does not fill the sheet under its band');
    }
    if (!['auto', 'scroll'].includes(getComputedStyle(body).overflowY)) bad('the menu does not scroll inside an element of its own');
    body.scrollTop = 0;
    lookAtScroller(body, 'the menu');
    const closeBox = box(band.querySelector('.mn-close'));
    if (closeBox.w < 64 - 0.5 || closeBox.h < 48 - 0.5 || closeBox.r > want.x + want.w + TOL) {
      bad('the Close button is too small or leaves the sheet');
    }
    for (const el of all(root, '.mn-row, .mn-card, .pick, .mn-nudge, .mn-body button, .mn-body input:not(.vh)').filter(shown)) {
      if (box(el).h < 64 - 0.5) {
        bad(`${name(el)} of the menu is ${box(el).h} px high: under 64`);
      }
    }
    for (const one of all(root, '.lbl')) if (shown(one) && clipped(one)) bad(`the label "${text(one)}" of the menu is cut`);
    // One left edge: whatever the kind of control, its words start at the same distance from it. (The way to the songs is as
    // wide as the sheet: its words start where the headings do.)
    const words = all(root, '.mn-t, .mn-letter').filter((el) => !el.closest('.mn-songs'));
    const insets = new Set(words.map((el) => Math.round(box(el).x - box(el.closest('.btn')).x)));
    if (insets.size > 1) bad(`the words of the rows and of the cards start ${[...insets].join(' and ')} px from their edges`);
    lookAtControls(root, 'the menu', body);
    lookAtNames(root);
    lookAtColours(root);
    if (onPage && !pagesRoot.inert) bad('the page under the menu can still be used');
  }

  out.problems = problems;
  out.checked = { text: checkedText, marks: checkedMarks };

  // ---- what is marked

  if (onPage) {
    const root = pagesRoot;
    const scroller = root.querySelector(layout.page.low ? '.pg-main' : '.pg-body');
    const marked = { page: root.dataset.page };
    marked.band = {
      title: text(root.querySelector('.pg-title')),
      sub: text(root.querySelector('.pg-sub')),
      songs: Boolean(root.querySelector('.pg-band .pg-songs')),
      menu: Boolean(root.querySelector('.pg-band .pg-menu')),
      ways: all(root, '.pg-songs, .pg-menu').map((el) => [text(el), el.getAttribute('aria-label')]),
      mark: Boolean(root.querySelector('.pg-band .pg-mark')),
      titleColour: getComputedStyle(root.querySelector('.pg-title .lbl')).color,
      bandInk: getComputedStyle(root.querySelector('.pg-band')).color,
    };
    marked.buttons = all(root, '.pg-row .btn').map((el) => ({
      act: el.dataset.act, href: el.getAttribute('href'), input: el.dataset.input || null, text: text(el), brass: el.matches('.brass'), main: el.matches('.main'),
      foot: Boolean(el.closest('.pg-foot')), fill: hex(parse(getComputedStyle(el).backgroundColor)),
    }));
    marked.names = all(root, '[data-set="names"]')
      .map((el) => [el.dataset.value, el.getAttribute('aria-pressed'), el.getAttribute('aria-label')]);
    marked.score = all(root, '[data-set="score"]').map((el) => [el.dataset.value, el.getAttribute('aria-pressed'), text(el)]);
    if (marked.page === 'empty') {
      const open = root.querySelector('.em-open');
      const file = open.querySelector('input');
      const rows = (...selectors) => selectors.map((selector) => root.querySelector(selector))
        .filter((el) => shown(el) && box(el).h).map((el) => [Math.round(box(el).y), Math.round(box(el).b)]);
      marked.empty = {
        title: text(root.querySelector('.st-song')), how: text(root.querySelector('.em-how')),
        open: {
          text: text(open), brass: open.matches('.btn.brass.main'), high: Math.round(box(open).h), label: file.labels[0] === open,
          whole: !all(open, '.lbl').some(clipped) && !clipped(open), mark: open.querySelectorAll('.ic').length,
        },
        file: { multiple: file.multiple, accept: file.accept, off: file.disabled, id: file.dataset.id },
        said: all(root, '[data-slot="said"] > *').map((el) => [el.className, text(el)]),
        asked: text(root.querySelector('.em-file h2')), told: all(root, '.em-file p').filter(shown).map(text),
        // Where they stand, from the first to the last: [top, bottom].
        lead: rows('.st-song', '.em-how', '.em-open', '[data-slot="said"]'), about: rows('.em-file'), foot: rows('.st-first'),
        // For who sees it: it says nothing that is not said in words.
        picture: shown(root.querySelector('.st-first')) && root.querySelectorAll('.st-first > :not([aria-hidden="true"])').length === 0,
        scrolls: scroller.scrollHeight - scroller.clientHeight,
      };
    }
    marked.ways = all(root, '.alts button').map((el) => (el.dataset.act === 'start' ? el.dataset.input : el.dataset.act));
    marked.wayNames = all(root, '.alts button b').map(text);
    marked.waySaid = Object.fromEntries(all(root, '.alts button').map((el) => [el.dataset.id.slice(4), text(el.querySelector('span'))]));
    marked.words = text(root.querySelector('.pg-body'));
    marked.tokens = Object.fromEntries(
      ['sheet', 'ink', 'bad'].map((one) => [one, getComputedStyle(stage).getPropertyValue(`--${one}`).trim().toLowerCase()]),
    );
    // Where the parts of the page end that must be in sight before anything is scrolled. (What the sound check found has a
    // box as high as the microphone's beside it: its last line counts.)
    marked.bottoms = Object.fromEntries(
      ['.alts', '.sc-now', '.pg-board', '.sc-level', '.sc-play .sc-note', '.sc-report > :last-child', '.spot', '.st-go']
        .map((selector) => [selector, root.querySelector(selector)])
        .filter(([, el]) => el && shown(el))
        .map(([selector, el]) => [selector, box(el).b]),
    );
    const board = root.querySelector('.pg-board .part-keys');
    if (board && shown(board)) {
      const frame = box(board);
      const inPicture = (el) => box(el).x >= frame.x - 2 && box(el).r <= frame.r + 2;
      const kindOf = (el, prefix) => new RegExp(`\\b${prefix}(strike|ok|miss|hold|next|wrong|ctx|context)\\b`).exec(el.className)[1];
      marked.board = {
        across: [frame.x, frame.r],
        flags: all(board, '.fg:not(.off)').map((el) => [kindOf(el, ''), el.querySelector('.fb').getAttribute('aria-label')]),
        keys: Object.fromEntries(all(board, '.k.on').filter(inPicture).map((el) => [el.dataset.midi, kindOf(el, 's-')])),
        middleC: all(board, '.k.mc').filter(inPicture).length,
        lit: all(board, '.lamp.on').map((el) => Number(el.dataset.lamp)),
        // The verdicts at the corners of flags that reach out of a box which cuts off what does.
        cut: all(board, '.fg:not(.off) .fq').filter(shown).filter((el) => {
          let at = el.parentElement;
          const cuts = ({ overflowX, contain }) => overflowX !== 'visible' || /paint|strict|content/.test(contain);
          while (at !== root && !cuts(getComputedStyle(at))) at = at.parentElement;
          return box(el).x < box(at).x - 0.5 || box(el).r > box(at).r + 0.5;
        }).length,
      };
    }
    const opening = root.querySelector('.pg-board .st-sheet');
    if (opening && shown(opening)) {
      const { x, y, w, h, b } = box(opening);
      marked.opening = { x, w, h, ends: b, room: box(root.querySelector('.pg-board')).h, over: y - box(root.querySelector('.st-first')).y };
      marked.opening.due = all(opening, '.sc-due .sc-key').map((el) => Number(el.dataset.midi)).sort((p, q) => p - q);
    }
    if (marked.page === 'start') {
      marked.start = {
        song: text(root.querySelector('.st-song')),
        facts: text(root.querySelector('.st-facts')),
        waiting: text(root.querySelector('.st-wait')),
        what: text(root.querySelector('.st-what')),
        // What becomes of the sound can stand in such a paragraph alone.
        how: text([...root.querySelectorAll('.st-how')].find((el) => /which keys to strike/.test(el.textContent))),
        later: Boolean(root.querySelector('.st-later .st-how')),
        behind: root.querySelectorAll('.st-later > *').length,
        place: text(root.querySelector('.st-setup .boxed')),
        setup: text(root.querySelector('.st-setup b')),
        notes: all(root, '.st-notes li').map(text),
        first: root.querySelector('.st-first').hidden ? null : text(root.querySelector('.st-first .vh')),
        choices: all(root, '.st-pick [role="group"]').map((el) => el.getAttribute('aria-label')),
        lack: text(root.querySelector('.st-lack')) || '',
      };
    }
    if (marked.page === 'soundcheck') {
      const select = root.querySelector('select');
      const steps = all(root, '.ladder i');
      marked.check = {
        mic: root.querySelector('.pill').dataset.mic,
        micWord: text(root.querySelector('.pill')),
        device: text(root.querySelector('.sc-in b')),
        deviceWhole: !clipped(root.querySelector('.sc-in b')),
        now: text(root.querySelector('.sc-now')),
        keys: text(root.querySelector('[data-slot="keys"]')),
        ladder: steps.map((el) => (el.classList.contains('on') ? 1 : 0)).join(''),
        zones: steps.map((el) => el.className.trim()[0]).join(''),
        zoneOn: all(root, '.zone.on').map((el) => /\b(quiet|good|loud)\b/i.exec(text(el))[1].toLowerCase()),
        level: text(root.querySelector('.sc-zones .vh')),
        note: text(root.querySelector('.sc-play .sc-note')),
        beside: text(root.querySelector('.pg-foot .sc-note')),
        devices: select
          ? [...select.options].map((option) => ({ id: option.value, label: option.textContent, selected: option.selected }))
          : null,
        found: text(root.querySelector('.sc-report h2')),
        bare: root.querySelector('.sc-report h2').matches('.vh'),
        findings: all(root, '.facts > div').map((el) => ({
          label: text(el.querySelector('dt')), text: text(el.querySelector('dd')), lead: text(el.querySelector('dd b')),
        })),
        none: text(root.querySelector('.sc-report p')),
        // The switch: what it is, its state, what a press makes of it, and its words.
        rec: all(root, '.sc-rec .btn').map((el) => [
          el.getAttribute('role'), el.getAttribute('aria-checked'), el.dataset.set, el.dataset.value,
          text(el.querySelector('b')), text(el.querySelector('.mn-t > span')), text(el.querySelector('.mn-state')).toLowerCase(),
        ]),
      };
    }
    if (marked.page === 'trouble') {
      marked.trouble = {
        what: text(root.querySelector('.tr-what')), fine: text(root.querySelector('.tr-fine')), hint: text(root.querySelector('.tr-hint')),
        detail: text(root.querySelector('.tr-detail')), link: text(root.querySelector('.tr-link')),
      };
    }
    if (marked.page === 'summary') {
      const cards = all(root, '.spot').map((el) => Math.round(box(el).h));
      const frames = all(root, '.mp-loop').map((el) => {
        const line = getComputedStyle(el, '::after');
        const tag = box(el.querySelector('.mp-tag'));
        const frame = box(el);
        return `${line.borderTopWidth} ${line.borderTopStyle} `
          + `${tag.x >= frame.x && tag.r <= frame.r + TOL && tag.y >= frame.y - TOL && tag.b <= frame.b ? 'tag inside' : 'tag outside'}`;
      });
      marked.summary = {
        counts: all(root, '.tc').map((el) => [
          el.dataset.count, Number(el.dataset.value), text(el.querySelector('.n')),
          [...el.querySelector('.c > span').childNodes]
            .map((node) => node.textContent)
            .filter(Boolean)
            .join(' '),
          Boolean(el.querySelector('.c .ic')),
        ]),
        hear: all(root, '.sm-counts .btn').map((el) => [
          el.dataset.act, text(el.querySelector('b')), text(el.querySelector('span')), Boolean(el.querySelector('.ic')),
        ]),
        said: text(root.querySelector('.sm-side p')),
        unplayed: Number((root.querySelector('[data-count="unplayed"]') || { dataset: { value: 0 } }).dataset.value),
        wrongWords: text(root.querySelector('.wrongline')),
        best: text(root.querySelector('.sm-best')),
        bars: all(root, '.mp-bar').map((el) => ({
          bar: Number(el.dataset.bar), step: Number(el.dataset.step), no: text(el.querySelector('.mp-no')),
          say: el.getAttribute('aria-label'),
        })),
        marks: all(root, '.mp-bar').map((el) =>
          all(el, '.mk').map((mark) => [Number(mark.dataset.step), mark.dataset.status, Number(mark.dataset.wrong)]),
        ),
        crosses: all(root, '.mp-bar').map((el) => all(el, '.wx').length),
        missed: [...new Set(all(root, '.mp-marks .mk.miss').map((el) => hex(parse(getComputedStyle(el).fill))))],
        wrong: [...new Set(all(root, '.mp-marks .wx').map((el) => hex(parse(getComputedStyle(el).fill))))],
        loops: all(root, '.mp-loop').map((el) => ({
          spot: Number(el.dataset.spot), bars: all(el, '.mp-bar').map((bar) => Number(bar.dataset.bar)),
        })),
        frames: [...new Set(frames)],
        spots: all(root, '.spot').map((el) => ({
          from: Number(el.dataset.from), to: Number(el.dataset.to), bars: text(el.querySelector('.bn')),
          names: text(el.querySelector('.names')), text: text(el.querySelector('.d')),
        })),
        cards: new Set(cards).size,
        spotsFirst:
          Boolean(
            root.querySelector('.sm-spots').compareDocumentPosition(root.querySelector('.sm-part')) & Node.DOCUMENT_POSITION_FOLLOWING,
          ) && box(root.querySelector('.sm-spots')).y <= box(root.querySelector('.sm-part')).y + TOL,
        none: text(root.querySelector('.sm-nospots')),
        legend: all(root, '.legend > span').map(text),
      };
    }
    out.marked = marked;
  }
  out.sheet = menuOpen ? sheet.getAttribute('aria-label') : null;
  if (out.sheet === 'Menu') {
    const root = sheet;
    const pressed = (key) => all(root, `[data-set="${key}"][aria-pressed="true"]`).map((el) => el.dataset.value);
    const offered = (key) => all(root, `[data-set="${key}"][aria-pressed]`).map((el) => el.dataset.value);
    const stepper = (key) => {
      const [less, more] = all(root, `.mn-nudge[data-set="${key}"]`).map((el) => ({
        to: Number(el.dataset.value), off: el.getAttribute('aria-disabled') === 'true', say: el.getAttribute('aria-label'),
      }));
      const value = root.querySelector(`.mn-step [data-set="${key}"]`).parentElement.querySelector('.mn-val');
      return { value: Number(value.dataset.value), text: text(value), less, more };
    };
    const sectionOf = (heading) => {
      const found = all(root, '.mn-sec').find((el) => text(el.querySelector('.mn-h')) === heading);
      return found ? text(found) : null;
    };
    const ways = all(root, '.mn-songs .btn');
    const loopBar = root.querySelector('[data-id="loop-bar"]');
    const check = root.querySelector('[data-id="check"]');
    const notice = root.querySelector('.mn-notice');
    const map = all(root, '.mn-card');
    out.menu = {
      title: text(root.querySelector('.mn-title')),
      close: {
        first: root.querySelector('[data-focus-first]') === root.querySelector('.mn-close'), firsts: all(root, '[data-focus-first]').length,
        text: text(root.querySelector('.mn-close')),
      },
      heads: all(root, '.mn-h').map(text),
      pressed: {
        mode: pressed('mode'), hands: pressed('hands'), score: pressed('score'), names: pressed('names'), input: pressed('input'),
        theme: pressed('theme'),
      },
      offered: {
        mode: offered('mode'), hands: offered('hands'), score: offered('score'), names: offered('names'), input: offered('input'),
        theme: offered('theme'),
      },
      notesBlock: all(root, '[data-slot="notes"] .btn').map((el) => el.dataset.id),
      lack: text(root.querySelector('[data-slot="notes"] .mn-note')) || '',
      cannot: all(root, '.pick[aria-disabled="true"]').map((el) => el.dataset.value),
      hands: sectionOf('Hands'),
      switches: Object.fromEntries(
        all(root, '[role="switch"]').map((el) => [
          el.dataset.set,
          [el.getAttribute('aria-checked'), el.dataset.value, text(el.querySelector('.mn-state')), text(el.querySelector('.mn-t > span'))],
        ]),
      ),
      steppers: { tempo: stepper('tempo'), transpose: stepper('transpose'), autoAdvance: stepper('autoAdvance') },
      loopBar: loopBar ? { from: Number(loopBar.dataset.from), to: Number(loopBar.dataset.to), text: text(loopBar) } : null,
      sections: map.map((el) => ({
        index: Number(el.dataset.index), letter: text(el.querySelector('.mn-letter')), name: text(el.querySelector('b')),
        bars: text(el.querySelector('.mn-bars')),
        done: Number(el.dataset.done), share: text(el.querySelector('.mn-share')), meter: el.querySelector('.mn-meter i').style.width,
        current: el.getAttribute('aria-current') === 'true',
      })),
      mapNote: text(root.querySelector('[data-slot="map"] .mn-note')),
      // Two to a row, in reading order, all the meters of one length.
      mapColumns: new Set(map.map((el) => Math.round(box(el).x))).size,
      mapOrder: map.every((el, at) => !at || box(el).y > box(map[at - 1]).y + 1 || box(el).x > box(map[at - 1]).x),
      meters: all(root, '.mn-meter').map((el) => Math.round(box(el).w * 10) / 10),
      // The rows at the top: right under the band and under one another, from edge to edge, their words in line with the headings.
      // The title of the song has one line, whatever its length.
      ways: ways.map((el) => [el.dataset.id, text(el.querySelector('b')), text(el.querySelector('.mn-t > span'))]),
      waysFirst: all(root, '.mn-body .btn').slice(0, ways.length).every((el, at) => el === ways[at]),
      waysStacked: ways.every((el, at) => (
        Math.abs(box(el).y - box(at ? ways[at - 1] : root.querySelector('.mn-band')).b) < TOL && Math.abs(box(el).w - box(root).w) < TOL)),
      waysAligned: ways.every((el) => (
        Math.abs(box(el.querySelector('.mn-t')).x - box(root.querySelector('[data-slot="hands"] .mn-h')).x) < TOL)),
      waysWhole: ways.every((el) => el.dataset.id === 'songs' || !all(el, 'b, .mn-t > span').some(clipped)),
      songsLow: box(root.querySelector('[data-id="songs"]')).h < 65,
      files: root.querySelectorAll('input').length,
      check: { off: check.getAttribute('aria-disabled') === 'true', text: text(check) },
      warnings: all(root, '.mn-warn').map(text),
      input: sectionOf('Input'),
      inputSubs: Object.fromEntries(
        all(root, '[data-set="input"]').map((el) => [el.dataset.value, text(el.querySelector('.mn-t > span'))]),
      ),
      notes: Object.fromEntries(
        ['mn-tuning', 'mn-screen', 'mn-storage', 'mn-version', 'mn-letters', 'mn-kept', 'mn-install']
          .map((cls) => [cls, text(root.querySelector(`.${cls}`))]),
      ),
      asApp: ['install', 'update'].flatMap((id) => all(root, `[data-id="${id}"]`)).map((el) => text(el.querySelector('b'))),
      notice: notice.hidden
        ? null
        : {
            text: text(notice), inside: box(notice).y >= layout.menu.y && box(notice).b <= layout.menu.y + layout.menu.h,
            clicks: getComputedStyle(notice).pointerEvents,
          },
      words: text(root.querySelector('.mn-body')),
    };
  }
  return out;
}

// How a sentence of the Model reads once textHtml has drawn its signs: the sign is a picture, its word is text.
const spoken = (words) =>
  String(words)
    .replace(/\u266d/g, ' flat')
    .replace(/\u266f/g, ' sharp')
    .replace(/\u266e/g, ' natural')
    .replace(/\s+/g, ' ')
    .trim();
const spokenKey = (name) => spoken(sentenceName(name));

/**
 * What is wrong at the foot of the page that shows, before anything is scrolled (sentences). Runs in the page.
 * No line of text is cut: its letters reach from 0.74 em over the base line to 0.21 em under it, those of a label to the base
 * line, and what stands in a block of its own begins with that. A spot that is cut shows its bars, a row of bars its numbers and
 * half its marks, a list its words. What was moved for that begins at the footer and takes along what comes after it, and the
 * footer is higher than its buttons need only for a line that begins there.
 */
function footCuts() {
  const layout = window.fixture.view.layout();
  const root = document.querySelector('.part-pages');
  const scroller = root.querySelector(layout.page.low ? '.pg-main' : '.pg-body');
  const foot = root.querySelector('.pg-foot');
  const all = (selector, from = scroller) => [...from.querySelectorAll(selector)];
  const box = (el) => el.getBoundingClientRect();
  scroller.scrollTo({ top: 0, behavior: 'instant' });
  const edge = box(scroller).bottom;
  const found = [];
  const look = (what, top, bottom) => {
    if (top < edge - 0.75 && bottom > edge + 0.75) found.push(`${what}: ${(edge - top).toFixed(1)} of ${(bottom - top).toFixed(1)} px`);
  };

  const pen = document.createElement('canvas').getContext('2d');
  const lines = [];
  const texts = document.createTreeWalker(scroller, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode;
    const el = text.parentElement;
    if (!text.data.trim() || el.closest('.vh, .pg-board, .mp, select')) continue;
    const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(el);
    pen.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = pen.measureText('x');
    const range = document.createRange();
    range.selectNodeContents(text);
    for (const { top, height } of range.getClientRects()) {
      const drawn = height / (up + down); // a label is drawn taller than it is set, and all of a page smaller in a tiny window
      const em = parseFloat(fontSize) * drawn;
      const base = top + up * drawn;
      const block = el.closest('.bad, .pill, .zone .lbl');
      const over = block ? box(block).top : base - 0.74 * em;
      lines.push([text.data.trim().slice(0, 30), over, base + (el.closest('.lbl') ? 0 : 0.21) * em]);
    }
  }
  // The names on a button are drawn, and a list keeps its words to itself: they are in the middle half of its height.
  const middle = (el) => [box(el).top + box(el).height / 4, box(el).bottom - box(el).height / 4];
  for (const el of all('.pick')) lines.push([el.className, ...middle(el)]);
  for (const line of lines) look(...line);

  for (const el of all('.sc-pick select')) look('the list of microphones', box(el.closest('.sc-pick')).top, middle(el)[1]);
  for (const el of all('.spots > li')) look('the bars of a spot', box(el).top, box(el.querySelector('.bn .lbl')).bottom);
  for (const el of all('.mp-row')) {
    const marks = all('.mk', el).map((one) => (box(one).top + box(one).bottom) / 2);
    look('a row of bars', box(el).top, Math.max(...all('.mp-no .lbl', el).map((one) => box(one).bottom), ...marks));
  }

  const rise = foot.getClientRects().length ? box(foot).height - layout.page.footer * (box(root).width / layout.width) : 0;
  if (rise > 1 && !lines.some(([, top, bottom]) => top > edge - 1 && top < edge + (bottom - top) / 2)) {
    found.push(`the footer is ${rise.toFixed(1)} px higher than its buttons need, and no line begins there`);
  }
  if (rise > (edge + rise - box(scroller).top) / 4) found.push(`the footer is ${rise.toFixed(1)} px higher than its buttons need`);
  for (const list of new Set(all('.pg-under').map((el) => el.parentElement))) {
    const items = [...list.children];
    const now = items.map(box);
    if (Math.max(...now.map(({ bottom }) => bottom)) > box(list).bottom + 1) found.push('what was moved lies over the rest');
    const under = list.style.getPropertyValue('--under');
    list.style.setProperty('--under', '0px');
    const were = items.map(box);
    list.style.setProperty('--under', under);
    // The first of them begins at the footer; those beside it and all that come later go with it, and nothing before it.
    const first = items.findIndex((el) => el.matches('.pg-under'));
    const way = edge + rise - were[first].top;
    const amiss = items.filter((el, i) => Math.abs(now[i].top - were[i].top - (were[i].top > were[first].top - 1 ? way : 0)) > 1);
    if (amiss.length) found.push(`${amiss.length} of ${items.length} not where they should be: ${amiss[0].className || amiss[0].tagName}`);
  }
  return found;
}

/**
 * What is said of recording is exactly this, once each, and nothing else.
 * @param {string} words  all that a page or the menu says
 * @param {string[]} said  what may stand there of it, a longer text before one that it holds
 */
function checkRecorded(words, said, where) {
  let rest = words;
  for (const one of said) {
    assert.ok(rest.includes(one), `${where}: "${one}" is not said`);
    rest = rest.replace(one, '');
  }
  assert.doesNotMatch(rest, /\brecord(ed|ings?|s)?\b/i, `${where}: something else is said of recording`);
}

/**
 * The other ways in say what they are, each in its sentence, or none does. That of the microphone says what becomes of the sound.
 * @returns {string[]} what is said there of recording
 */
function checkWays({ waySaid }, model, chosen, where) {
  const said = { ...INPUT_ABOUT, mic: RECORDED[model.recording].mic, stay: 'To play the keys on the screen, or just listen.' };
  const own_ = Object.entries(waySaid).filter(([way]) => way !== 'mic' || chosen !== 'mic'); // from one microphone to another is told so
  const brief = Object.values(waySaid).every((one) => one === null);
  assert.deepEqual(own_, own_.map(([way]) => [way, brief ? null : said[way]]), `${where}: what the ways are`);
  return own_.filter(([way, words]) => way === 'mic' && words).map(([, words]) => words);
}

/** Holds what the pages show against the Model. */
function checkPage(seen, fixture, where) {
  const { model } = fixture;
  const { marked, layout } = seen;
  const { sheet, ink, bad } = marked.tokens;
  const page = model.screen;
  assert.equal(marked.page, page, `${where}: the page`);
  const acts = marked.buttons.map((button) => button.act);
  const main = marked.buttons.at(-1);
  assert.equal(
    marked.buttons.filter((button) => button.brass).length,
    page === 'start' || (page === 'soundcheck' && model.soundcheck.finished) ? 1 : 0, `${where}: brass is for the button that begins`,
  );
  // A second button is as white as the sheet: a grey one reads as one that cannot be used.
  for (const button of marked.buttons) if (!button.brass && !button.main) assert.equal(button.fill, sheet, `${where}: ${button.act}`);
  // How the part is shown can be chosen on the start page. So can what the notes are called, and that in the sound check as
  // well: in its band from 640 px, in a narrower window under its level while that is there.
  const { height } = layout;
  const { names: called, score } = model.settings;
  const shapes = [['names', String(score === 'names'), 'Note names'], ['staff', String(score === 'staff'), 'Sheet music']];
  assert.deepEqual(marked.score, page === 'start' ? shapes : [], `${where}: the choice of how the part is shown`);
  const choice = [['letters', String(called === 'letters'), 'C D E'], ['solfege', String(called === 'solfege'), 'Do Re Mi']];
  const chosen = page === 'start' || (page === 'soundcheck' && (layout.width >= 640 || !model.soundcheck.finished));
  assert.deepEqual(marked.names, chosen ? choice : [], `${where}: the choice of the names`);
  const inSight = (...selectors) => {
    for (const selector of selectors) {
      assert.ok(
        marked.bottoms[selector] <= seen.bottom + 0.75,
        `${where}: ${selector} ends at ${marked.bottoms[selector]} px, and what is in sight at ${seen.bottom}`,
      );
    }
  };

  if (page === 'start') {
    const plan = startPlan(model);
    const s = marked.start;
    assert.equal(marked.band.title, 'Piano');
    assert.deepEqual(acts, ['start'], `${where}: one big button`);
    assert.deepEqual([main.input, main.brass], [plan.main, true], `${where}: the big button is the way in chosen last`);
    assert.equal(main.foot, layout.page.columns !== 2, `${where}: in a wide window it stands under the words it belongs to`);
    assert.deepEqual(marked.ways, plan.others, `${where}: the other ways in`);
    assert.equal(s.song, model.song.title);
    // (The key says what the choice of the names does.)
    const facts = [spoken(model.song.keyName), `${model.song.bpm} BPM`, model.song.lyrics && 'with lyrics'];
    assert.equal(s.facts, facts.filter(Boolean).join(' \u00b7 '), where);
    const { host } = model.start;
    const waits = plan.waiting === 'mic' ? ASKED[host === 'asks' ? 'asks' : 'browser'] : null;
    assert.equal(s.waiting, plan.main === 'mic' && host === 'allowed' ? ASKED.allowed : waits, `${where}: what is asked, and by whom`);
    assert.equal(s.setup, plan.setup.length ? plan.setup.join(' \u00b7 ') : null);
    assert.equal(s.place, model.start.place || null);
    // How the part is shown comes first: only then are names asked for by their name. Why that cannot be stands under both.
    assert.deepEqual(s.choices, ['Show', 'Note names'], `${where}: the two choices`);
    const lack = lackIn(model, layout.width, height);
    assert.equal(s.lack, lack, `${where}: why there is no sheet music`);
    if (plan.returning) {
      assert.deepEqual([s.what, s.how], [null, null], `${where}: who has been here before gets no explanation`);
    } else {
      const what = 'This page listens to your piano.';
      assert.ok(s.what === what || (s.what === null && s.later), `${where}: the page begins with ${s.what}`);
      const does = model.settings.mode === 'along' ? 'marks what was in time' : 'moves on when they are right';
      // Behind the other ways in it stands on its own, or after the first sentence where that has gone there too.
      const it = !s.later ? 'It' : s.what ? 'This page' : `${what} It`;
      assert.ok(s.how.startsWith(`${it} shows which keys to strike and ${does}.`), `${where}: what the app does`);
    }
    // What becomes of the sound is said to whoever is about to be asked for the microphone, once and in full where that has room.
    const { long, short } = RECORDED[model.recording];
    const sound = plan.returning && plan.main !== 'mic' ? [] : [s.notes.includes(long) ? long : short];
    if (plan.main !== 'mic') assert.ok(!marked.words.includes(long), `${where}: what a microphone hears that is not turned on`);
    checkRecorded(marked.words, [...sound, ...checkWays(marked, model, plan.main, where)], where);
    assert.equal(
      /MIDI/.test(`${marked.words} ${main.text}`), model.input.midiAvailable, `${where}: a MIDI keyboard only where the browser has one`,
    );
    // The picture at the foot, where the window has the room: the first chord, both hands of it, on the keys, or in the first
    // bars where the part is shown as sheet music.
    const room = leadPlan(model, layoutAt(layout.width, height, model), lack).board;
    const sheet = room > 0 && score === 'staff' && !lack ? openingFor(layout.width, room, model.chart) : null;
    assert.deepEqual([Boolean(marked.board), Boolean(marked.opening)], [room > 0 && !sheet, Boolean(sheet)], `${where}: the picture`);
    if (room) {
      const step = model.chart.steps[openingStep(model.start.place, model.chart)];
      const keys = step.notes.map((note) => note.midi).sort((a, b) => a - b);
      for (const midi of keys) assert.ok(s.first.includes(spokenKey(seen.names[midi])), `${where}: ${s.first}`);
      if (sheet) {
        assert.deepEqual(marked.opening.due, keys, `${where}: the notes it begins with`);
        const { x, w, h, ends, over, room: high } = marked.opening;
        assert.deepEqual([x, w, h, high, over], [0, layout.width, room, room, 0], `${where}: the sheet, from edge to edge`);
        assert.ok(ends <= seen.bottom + 0.75, `${where}: the sheet ends at ${ends} px, and what is in sight at ${seen.bottom}`);
      } else {
        assert.deepEqual(marked.board.keys, Object.fromEntries(keys.map((midi) => [midi, 'strike'])), `${where}: the keys it begins with`);
        assert.equal(marked.board.flags.length, keys.length);
        assert.deepEqual(marked.board.across, [layout.margin, layout.width - layout.margin], `${where}: from margin to margin`);
      }
    } else {
      assert.equal(s.first, null);
    }
  }

  if (page === 'soundcheck') {
    const check = model.soundcheck;
    const c = marked.check;
    const { names } = seen;
    const heard = check.keys.filter((key) => key.state === 'done').length;
    assert.equal(marked.band.title, 'Sound check');
    // How many were heard is said once: in the band while it goes on (the narrowest has no room for it), in the sentence when it is
    // over.
    const count = check.finished ? null : `${heard} of ${check.keys.length}`;
    const counts = [count, `${count} heard`, ...(layout.width < 360 ? [null] : [])];
    if (count) assert.ok(counts.includes(marked.band.sub), `${where}: ${marked.band.sub}`);
    else assert.equal(marked.band.sub, null, where);
    assert.equal((marked.words.match(/\d of \d/g) || []).length, check.finished ? 1 : 0, where);
    const { chord } = check;
    const naming = { key: model.chart.song.key, names: called };
    assert.equal(c.now, spoken(checkWords(check, model.input.status, names, naming)), `${where}: the sentence`);
    // The sentence and what it speaks of are in sight without a hand on the page; so are the level, and the result.
    inSight('.sc-now');
    if (check.finished) {
      assert.ok(marked.bottoms['.sc-level'] === undefined, `${where}: what helped to play it is gone`);
      if (check.findings.length <= 2) inSight('.sc-report > :last-child');
    } else {
      inSight('.pg-board', '.sc-level');
    }
    // What the room does is said where it is seen from the piano: among the findings beside the keyboard, else in short under the
    // level, and in a low window beside the button.
    const { low, columns } = layout.page;
    const chordNow = Boolean(chord) && chord.state === 'now';
    const under = check.noisy && !low && columns === 1;
    if (!check.finished) {
      assert.equal(c.note, spoken(checkNote({ noisy: under, chord: chordNow })), `${where}: under the level`);
      if (under) inSight('.sc-play .sc-note');
    }
    assert.equal(c.beside, check.noisy && low && !check.finished ? checkNote({ noisy: true, chord: chordNow }) : null, where);
    const board = marked.board;
    assert.ok(board || check.finished, `${where}: no keyboard`);
    if (board) {
      assert.deepEqual(board.across, [layout.margin, layout.width - layout.margin], `${where}: from margin to margin`);
      assert.equal(board.cut, 0, `${where}: a verdict cut off at the end of the keyboard`);
    }
    if (board && (chordNow || (check.finished && chord && chord.state === 'missed' && heard === check.keys.length))) {
      // The chord, asked for or all that was not heard: the whole of it, each hand's keys in its own ink, as practice shows it.
      const [there, gone] = check.finished
        ? [chord.keys.map((key) => key.midi).filter((midi) => !chord.lost.includes(midi)), chord.lost]
        : [chord.have, chord.building ? [] : chord.missing];
      const kindOf = (midi) => (there.includes(midi) ? 'ok' : gone.includes(midi) ? 'miss' : 'strike');
      assert.deepEqual(board.keys, Object.fromEntries(chord.keys.map(({ midi }) => [midi, kindOf(midi)])), `${where}: the chord`);
      const said = { ok: ', heard', miss: ', not heard', strike: '' };
      const flags = chord.keys.map(({ midi, hand }) => (
        [kindOf(midi), `${hand === 'L' ? 'Left' : 'Right'} hand: ${spokenKey(names[midi])}${said[kindOf(midi)]}`]
      ));
      assert.deepEqual([...board.flags].sort(), flags.sort(), `${where}: the flags of the chord`);
      assert.equal(board.middleC, 1, `${where}: middle C`);
    } else if (board) {
      // The key asked for planted, the heard ones ticked, and middle C to count from.
      const KIND = { done: 'ok', now: 'strike', missed: 'miss' };
      const wanted = check.keys.filter((key) => key.state !== 'todo');
      const kinds = new Map(wanted.map((key) => [String(key.midi), KIND[key.state]]));
      for (const [midi, kind] of Object.entries(board.keys)) assert.equal(kind, kinds.get(midi), `${where}: key ${midi}`);
      const asked = check.keys.find((key) => key.state === 'now');
      if (asked) assert.equal(board.keys[asked.midi], 'strike', `${where}: the key asked for is in the picture`);
      const flagOf = (key) => `Right hand: ${spokenKey(names[key.midi])}${{ done: ', heard', missed: ', not heard', now: '' }[key.state]}`;
      const inPicture = wanted.filter((key) => board.keys[key.midi]);
      assert.deepEqual(board.flags, inPicture.map((key) => [KIND[key.state], flagOf(key)]), `${where}: the flags`);
      const near = asked && Math.abs(whiteIndex(asked.midi) - whiteIndex(60)) < Math.floor(layout.width / 30) - 1;
      if (near) assert.equal(board.middleC, 1, `${where}: middle C`);
    }
    if (!check.finished) {
      const said = { done: 'heard', now: 'asked for now', todo: 'still to come', missed: 'not heard' };
      const states = check.keys.map((key) => `${whereIsKey(key.midi, names[key.midi], called)}: ${said[key.state]}`);
      const hands = (chordNow ? ['L', 'R'] : [])
        .map((hand) => [hand, chord.keys.filter((key) => key.hand === hand).map((key) => sentenceName(names[key.midi]))])
        .filter(([, list]) => list.length)
        .map(([hand, list]) => `${hand === 'L' ? 'left' : 'right'} hand ${listOf(list)}`);
      assert.equal(c.keys, spoken([...states, ...(hands.length ? [`The chord: ${hands.join(', ')}`] : [])].join('. ')), where);
    }
    // The level: the ladder of what was heard last, and the zone the check names.
    const event = fixture.heard || { level: -Infinity, notes: [] };
    assert.equal(c.ladder, '1'.repeat(ladderLit(event.level)).padEnd(LADDER.steps, '0'), `${where}: the ladder for ${event.level} dB`);
    assert.equal(c.zones, 'q'.repeat(LADDER.quiet) + 'g'.repeat(LADDER.good) + 'l'.repeat(LADDER.loud));
    assert.deepEqual(c.zoneOn, check.level === 'none' ? [] : [check.level], `${where}: the zone of the level`);
    assert.equal(c.level, check.level === 'none' ? 'nothing heard yet' : check.level);
    if (board) {
      assert.deepEqual(
        board.lit.filter((midi) => !event.notes.some((note) => note.midi === midi)), [], `${where}: a lamp for a key that does not sound`,
      );
    }
    // The microphone: the whole name of the one in use and its state in a word; the list only where there is a choice.
    assert.deepEqual(
      [c.mic, c.micWord],
      [model.input.status, { listening: 'On', starting: 'Starting', paused: 'Paused', recovering: 'Coming back' }[model.input.status]],
    );
    assert.deepEqual([c.device, c.deviceWhole], [model.input.device || 'Microphone', true], `${where}: the microphone in use`);
    assert.deepEqual(
      c.devices,
      check.devices.length
        ? check.devices.map((device) => ({ id: device.id, label: device.label || 'Microphone', selected: device.selected }))
        : null,
      `${where}: the microphones`,
    );
    assert.equal(c.found, check.findings.length && !check.finished ? 'Your piano, so far' : 'Your piano');
    // Its line is given up in a low window alone, and only where the findings are whole then.
    if (c.bare) {
      assert.ok(check.finished && layout.page.low, where);
      inSight('.sc-report > :last-child');
    }
    assert.deepEqual(
      c.findings.map((finding) => [finding.label, finding.text, finding.lead]),
      check.findings.map((finding) => [finding.label, spoken(finding.text), spoken(leadOf(finding.text)[0])]), `${where}: the findings`,
    );
    if (!check.findings.length) assert.equal(c.none, check.finished ? 'Nothing to report.' : 'Nothing yet.');
    assert.deepEqual(acts, check.finished ? ['soundcheck-again', 'soundcheck-done'] : ['soundcheck-skip'], `${where}: the footer`);
    // What becomes of what is played is said by its switch and nowhere else, all of it where a line is long and the page one column.
    const { recording, settings: { replay } } = model;
    const kept = RECORDED[recording][layout.width >= 600 && !low && columns === 1 ? 'long' : 'short'];
    const title = 'Record what I play';
    assert.deepEqual(
      c.rec, [['switch', String(replay), 'replay', String(!replay), title, kept, replay ? 'on' : 'off']], `${where}: the switch`,
    );
    checkRecorded(marked.words, [title, kept], where);
  }

  if (page === 'trouble') {
    const { trouble } = model;
    const heading = troubleHeading(trouble.code);
    assert.deepEqual([marked.band.title, marked.band.mark], [heading.title, true], `${where}: the heading`);
    assert.equal(
      marked.band.titleColour, marked.band.bandInk, `${where}: the heading is in the ink of the band, not in the red of a wrong key`,
    );
    assert.equal(marked.trouble.what, spoken(trouble.message));
    const fine = heading.kind === 'midi' ? 'Your keyboard is fine.' : 'Your piano is fine.';
    assert.equal(marked.trouble.fine, trouble.code === 'host-never' ? null : fine, where); // there it has never been in question
    assert.equal(marked.trouble.hint, spoken(trouble.hint));
    assert.equal(marked.trouble.detail, trouble.detail ? `For a bug report: ${trouble.detail}` : '');
    assert.deepEqual(marked.ways, trouble.ways, `${where}: the ways on`);
    // From the microphone to the microphone is to another one, and only then.
    const another = trouble.ways.filter((way, at) => /another/i.test(marked.wayNames[at]));
    assert.deepEqual(
      another, trouble.ways.filter((way) => way === 'mic' && model.settings.input === 'mic'), `${where}: ${marked.wayNames}`,
    );
    const helps = { permissions: 'permissions', copy: 'copy-link', open: undefined }; // the last is a link, and nothing that acts
    const does = trouble.fix ? [helps[trouble.fix]] : trouble.canRetry ? ['retry'] : [];
    assert.deepEqual(acts, does, `${where}: what helps, and to try again only when that can`);
    if (acts.length) assert.equal(main.href, trouble.fix === 'open' ? trouble.link : null, where);
    const address = trouble.fix === 'copy' ? trouble.link.replace('https://', '') : null;
    assert.equal(marked.trouble.link, address, `${where}: the address, for who has to mark it by hand`);
    assert.match(marked.words, /Or carry on without it/i);
    checkRecorded(marked.words, checkWays(marked, model, model.settings.input, where), where);
  }

  if (page === 'summary') {
    const { summary } = model;
    const s = marked.summary;
    assert.deepEqual([marked.band.title, marked.band.menu], [summary.title, true]);
    const cells = tallyOf(summary);
    assert.deepEqual(
      s.counts, cells.map((cell) => [cell.key, cell.count, String(cell.count), cell.lines.join(' ').trim(), true]),
      `${where}: the counts, their captions and their marks`,
    );
    // What was played can be heard again, and there are recordings of the song: a button each, where there is any.
    const ways = [
      summary.replay && ['replay', 'Hear it again', lengthWords(summary.replay)],
      summary.takes && ['takes', 'Recordings', `${summary.takes} of this song`],
    ].filter(Boolean);
    const isMarked = ways.length === 1 || (layout.page.columns === 2 && !layout.page.low);
    assert.deepEqual(s.hear, ways.map((way) => [...way.map(spoken), isMarked]), `${where}: to hear it again`);
    checkRecorded(marked.words, summary.takes ? ['Recordings'] : [], where);
    const words = tallyWords(summary);
    assert.equal(s.unplayed, words.unplayed);
    assert.equal(s.said, words.unplayed ? `${words.text} ${words.unplayed} were not played.` : words.text, where);
    if (summary.wrong === 0) assert.equal(s.wrongWords, 'No wrong keys heard on the way.');
    else if (summary.wrong === 1) assert.equal(s.wrongWords, '1 wrong key heard on the way. It does not count against you.');
    else assert.equal(s.wrongWords, `${summary.wrong} wrong keys heard on the way. They do not count against you.`);
    assert.equal(s.best, summary.best ? `Best earlier pass: ${summary.best.confirmed} of ${summary.best.steps}.` : null);
    // The marked part: every bar a button, every step of it a mark, in order, as the fixture has them.
    assert.deepEqual(
      s.bars.map((bar) => [bar.bar, bar.step, bar.no]), summary.bars.map((bar) => [bar.bar, bar.steps[0].step, bar.label]),
      `${where}: the bars`,
    );
    assert.deepEqual(
      s.marks, summary.bars.map((bar) => bar.steps.map((mark) => [mark.step, mark.status, mark.wrong])),
      `${where}: every step with its mark`,
    );
    assert.deepEqual(
      s.crosses, summary.bars.map((bar) => bar.steps.filter((mark) => mark.wrong).length),
      `${where}: a cross over every step with a wrong key`,
    );
    s.bars.forEach((bar, i) =>
      assert.equal(bar.say, `${barWords({ label: summary.bars[i].label, marks: summary.bars[i].steps }, summary.input)}. Go there.`, where),
    );
    // Red is for what was wrong. A step the microphone missed may have been played: its dash is in ink.
    if (summary.missed) assert.deepEqual(s.missed, [summary.input === 'mic' ? ink : bad], `${where}: the dash of a missed step`);
    if (summary.wrong) assert.deepEqual(s.wrong, [bad], `${where}: the cross of a wrong key`);
    // The frames: round the bars of the hard spots and only those, all drawn alike, the mark inside the corner.
    const hardBars = summary.bars
      .filter((bar) => summary.spots.some((spot) => bar.steps[0].step >= spot.from && bar.steps[0].step <= spot.to))
      .map((bar) => bar.bar);
    assert.deepEqual(s.loops.flatMap((loop) => loop.bars), hardBars, `${where}: the bars inside a frame`);
    assert.deepEqual(s.frames, hardBars.length ? ['7px solid tag inside'] : [], where);
    // The hardest spots, each a button that loops it, all of one height, before the part.
    assert.deepEqual(
      s.spots.map((spot) => [spot.from, spot.to, spot.names, spot.text]),
      summary.spots.map((spot) => [spot.from, spot.to, spoken(spot.names), spoken(spot.text)]), `${where}: the hardest spots`,
    );
    assert.ok(s.spotsFirst, `${where}: the spots stand before the part or beside it`);
    assert.ok(s.cards <= 1, `${where}: cards of ${s.cards} heights`);
    assert.equal(s.none, summary.spots.length ? null : 'No bar stood out in this pass.');
    assert.deepEqual(acts, summary.next ? ['again', 'next'] : ['again'], `${where}: again, and next when there is one`);
    assert.ok(main.main && !(summary.next && marked.buttons[0].main), `${where}: the last button of the footer is the main one`);
    assert.equal(marked.buttons[0].text, 'Again');
    if (summary.next) assert.ok(['Next', summary.next.name, `Next: ${summary.next.name}`].includes(main.text), `${where}: "${main.text}"`);
    // The legend names every status on show, and nothing else.
    const statuses = new Set(summary.bars.flatMap((bar) => bar.steps.map((mark) => mark.status)));
    const lost = summary.input === 'mic' ? 'not heard' : 'missed';
    const WORDS = {
      hit: 'confirmed', early: 'early', late: 'late', unconfirmed: 'not confirmed', skipped: 'moved on', miss: lost, pending: 'not played',
    };
    const legend = Object.keys(WORDS).filter((status) => statuses.has(status)).map((status) => WORDS[status]);
    if (summary.wrong) legend.push('wrong key');
    if (hardBars.length) legend.push('hard spot');
    assert.deepEqual(s.legend, legend, `${where}: the legend`);
    if (summary.input === 'mic') assert.ok(!/\bmissed\b/i.test(marked.words), `${where}: "missed" of what a microphone did not catch`);
  }

  if (page === 'empty') {
    const { opening } = model;
    const e = marked.empty;
    const plan = emptyPlan(opening, layoutAt(layout.width, height, model));
    assert.deepEqual([marked.band.title, acts], ['Piano', []], where);
    assert.equal(e.title, 'Learn a song at the piano', where);
    assert.equal(e.how, 'This page shows which keys to strike, listens to your piano and moves on when they are right.', where);
    // One large button, which is there at any time: files that are chosen while others are read wait for those.
    const word = opening.busy ? 'Reading MIDI files' : 'Open a MIDI file';
    assert.deepEqual(
      e.open, { text: word, brass: true, high: layout.page.button, label: true, whole: true, mark: 1 }, `${where}: the button`,
    );
    assert.deepEqual(e.file, { multiple: true, accept: '.mid,.midi,.kar,.rmi', off: false, id: 'main' }, where);
    assert.deepEqual(e.said, [
      ...(opening.busy ? [['vh', 'Reading MIDI files.']] : []),
      ...(opening.said ? [['mn-came', opening.said]] : []), ...(opening.error ? [['mn-err', opening.error]] : []),
    ], `${where}: what came of the files`);
    assert.equal(e.asked, plan.asked ? 'What is a MIDI file?' : null, where);
    assert.match(e.told[0], /^A MIDI file holds the notes of a song and ends in \.mid\. Search the web /, where);
    assert.equal(e.told.at(-1), 'It is read here, kept in this browser and sent nowhere.', where);
    assert.deepEqual(e.told.slice(1, -1), layout.width >= 720 ? ['Open it with the button or drop it on this page.'] : [], where);
    // One under the other, or in two columns over the keyboard; and all of it in sight where the plan says so.
    const { beside } = waysPlan(layoutAt(layout.width, height, model));
    for (const rows of beside ? [[...e.lead, ...e.foot], [...e.about, ...e.foot]] : [[...e.lead, ...e.about, ...e.foot]]) {
      rows.forEach(([top], at) => assert.ok(!at || top >= rows[at - 1][1], `${where}: ${JSON.stringify(rows)}`));
      if (plan.spare >= 0) assert.ok(e.scrolls <= 0 && rows.at(-1)[1] <= height, `${where}: ${e.scrolls} px under the edge`);
    }
    // The keyboard at its foot: a plain chord, C in the left hand and C E G in the right.
    assert.equal(Boolean(marked.board), plan.board > 0, `${where}: the keyboard`);
    if (plan.board) {
      assert.deepEqual(marked.board.keys, { 48: 'strike', 60: 'strike', 64: 'strike', 67: 'strike' }, where);
      const names = called === 'solfege' ? ['Do', 'Do', 'Mi', 'Sol'] : ['C', 'C', 'E', 'G'];
      assert.deepEqual(
        marked.board.flags, names.map((name, at) => ['strike', `${at ? 'Right' : 'Left'} hand: ${name}`]), `${where}: the flags`,
      );
      assert.equal(e.picture, true, where);
      assert.deepEqual(marked.board.across, [layout.margin, layout.width - layout.margin], `${where}: from margin to margin`);
      assert.ok(height - e.foot[0][1] <= 1, `${where}: it stands at the foot of the page`);
    }
  }
  if (page === 'loading') assert.deepEqual([acts, marked.words], [[], 'Loading your songs.']);
  // Songs and Menu, alike: with their words from 600 px, as marks with a name under that. The summary has Songs where it fits.
  const both = page === 'start' || (page === 'summary' && marked.band.songs);
  const ways = both ? ['Songs', 'Menu'] : ['empty', 'summary'].includes(page) ? ['Menu'] : [];
  assert.deepEqual(marked.band.ways, ways.map((word) => (layout.width >= 600 ? [word, null] : ['', word])), `${where}: the band`);
  if (page === 'summary') {
    assert.equal(marked.band.songs, bandPlan({ title: model.summary.title, menu: true, songs: true }, layout).songs, where);
  }

  // Nothing of the part's own words shouts. (The title of a song is the song's.)
  const own_ = marked.words.split(model.song.title).join('').split(model.summary ? model.summary.title : '\u0000').join('');
  assert.ok(!own_.includes('!'), `${where}: an exclamation mark on the page`);
  assert.ok(!/\b(great|well done|perfect|awesome|congratulations|bravo|nice)\b/i.test(own_), `${where}: praise on the page`);
}

const HEADS = [
  'What to do', 'Hands', 'Notes', 'Tempo', 'Loop or play on', 'Song map', 'Input', 'Listening', 'Sound of the app', 'Transpose', 'Theme',
  'Your piano', 'This device',
];

/** Holds what the menu shows against the Model. */
function checkMenu(seen, fixture, where) {
  const { model } = fixture;
  const { menu, chart } = model;
  const settings = { ...model.settings, theme: seen.theme };
  const m = seen.menu;
  assert.equal(m.title, 'Menu');
  assert.deepEqual(m.close, { first: true, firsts: 1, text: 'Close' }, `${where}: Close is where the keyboard starts`);
  assert.deepEqual(m.heads, chart ? HEADS : HEADS.filter((one) => one !== 'Song map'), `${where}: the order of the menu`);
  // The choices: all offered, exactly one pressed.
  assert.deepEqual(m.offered.mode, ['follow', 'along', 'listen']);
  assert.deepEqual(m.offered.hands, ['both', 'right', 'left']);
  assert.deepEqual(m.offered.score, ['names', 'staff']);
  assert.deepEqual(m.offered.names, ['letters', 'solfege']);
  assert.deepEqual(
    m.notesBlock, ['score-names', 'score-staff', 'names-letters', 'names-solfege', 'sw-chordNames', 'sw-lyrics', 'sw-fingers'],
    `${where}: how the part is shown, what the notes are called, the chords, the words, and the fingers`,
  );
  assert.equal(m.lack, lackIn(model, seen.layout.width, seen.layout.height), `${where}: why there is no sheet music`);
  assert.deepEqual(
    m.offered.input, model.input.midiAvailable ? ['mic', 'midi', 'keys'] : ['mic', 'keys'],
    `${where}: a MIDI keyboard only where the browser has one`,
  );
  assert.deepEqual(m.offered.theme, ['auto', 'light', 'dark']);
  for (const key of ['mode', 'hands', 'score', 'names', 'theme']) assert.deepEqual(m.pressed[key], [settings[key]], `${where}: ${key}`);
  assert.deepEqual(m.pressed.input, m.offered.input.includes(settings.input) ? [settings.input] : [], `${where}: input`);
  // A hand the song does not have cannot be chosen, and it is said why.
  assert.deepEqual(m.cannot, menu.noHand ? [menu.noHand] : [], where);
  assert.equal(m.hands.includes('This song has no'), Boolean(menu.noHand));
  if (menu.noHand) assert.ok(m.hands.endsWith(`This song has no ${menu.noHand} hand.`), where);
  // The switches: the state as a word, and the press that would turn it.
  const switches = [
    'chordNames', 'lyrics', 'fingers', 'loop', 'through', 'octaves', 'replay', 'accompany', 'keySounds', 'clicks', 'headphones',
  ];
  assert.deepEqual(Object.keys(m.switches), switches);
  const states = { ...settings, lyrics: settings.lyrics && !menu.noLyrics }; // a song without words shows none, whatever is wanted
  for (const key of switches) {
    assert.deepEqual(
      m.switches[key].slice(0, 3), [String(Boolean(states[key])), String(!states[key]), states[key] ? 'On' : 'Off'],
      `${where}: ${key}`,
    );
  }
  assert.equal(m.switches.lyrics[3], menu.noLyrics || 'The words, under the music.', `${where}: why there are no words`);
  // Where the numbers are wanted and nothing is seen of them, it is said why.
  let fingers = '1 is the thumb, 5 the little finger. A suggestion: yours may be better.';
  if (settings.fingers && chart && !chart.fingered) fingers = 'This song is too long for them.';
  else if (settings.fingers && !seen.layout.fingers) fingers = 'There is no room for them here.';
  assert.equal(m.switches.fingers[3], fingers, `${where}: the numbers of the fingers`);
  // The loop: what it goes round, and the bar one is at as another choice.
  const loop = loopPlan(model);
  assert.equal(
    m.switches.loop[3], loop.round ? `Now: ${loop.round}. Turn it off to play on.` : 'Go round the section again without stopping.', where,
  );
  assert.deepEqual(
    m.loopBar, loop.bar ? { from: loop.bar.from, to: loop.bar.to, text: `Loop this bar${loop.bar.title}, where you are.` } : null, where,
  );
  assert.ok(m.switches.through[3].startsWith('For Follow and Play along.'), `${where}: Listen plays on whatever this says`);
  assert.equal(
    m.switches.chordNames[3], `Over the bars, such as ${spoken(chordExample(chart, settings.names))}.`,
    `${where}: an example in the names chosen`,
  );
  // The numbers: the value, and where each press leads.
  for (const key of ['tempo', 'transpose', 'autoAdvance']) {
    const stepper = m.steppers[key];
    assert.equal(stepper.value, settings[key], `${where}: ${key}`);
    assert.deepEqual([stepper.less.to, stepper.more.to], [stepValue(key, settings[key], -1), stepValue(key, settings[key], 1)]);
    // Each song is moved by itself: where there is none, neither way is open.
    const cannot = key === 'transpose' && !chart;
    assert.deepEqual(
      [stepper.less.off, stepper.more.off], [cannot || settings[key] <= STEPPERS[key].min, cannot || settings[key] >= STEPPERS[key].max],
      `${where}: ${key} at a limit`,
    );
    assert.ok(stepper.less.say && stepper.more.say);
  }
  const tempo = tempoWords(settings.tempo, model.song.bpm);
  assert.equal(m.steppers.tempo.text, `${tempo.text}${tempo.sub}`);
  const transpose = transposeWords(settings.transpose);
  assert.equal(m.steppers.transpose.text, `${transpose.text}${transpose.sub}`);
  const keyName = spoken(model.song.keyName);
  const named = Boolean(chart) && Boolean(keyName); // without a song the line says that it needs one
  assert.equal(m.words.includes(`The song is written in ${keyName}.`), named && !settings.transpose, where);
  assert.equal(m.words.includes(`The song is now in ${keyName}.`), named && Boolean(settings.transpose), where);
  assert.equal(m.words.includes('It needs a song first.'), !chart, where);
  assert.equal(m.steppers.autoAdvance.text, advanceWords(settings.autoAdvance));
  // The song map: two cards to a row at every width, and one sentence that names the place.
  assert.deepEqual(
    m.sections,
    menu.sections.map((section) => {
      const share = Math.round(section.done * 100);
      return {
        index: section.index,
        letter: section.letter,
        name: spoken(section.name),
        bars: section.name === `Bars ${section.bars}` ? null : `bars ${section.bars}`, // never the same thing twice
        done: share,
        share: `${share}% confirmed`,
        meter: `${share}%`,
        current: section.current,
      };
    }),
    `${where}: the song map`,
  );
  if (chart) {
    const here = menu.sections.find((section) => section.current);
    const how = ['practice', 'summary'].includes(model.screen) ? 'go there' : 'start from it';
    assert.equal(
      m.mapNote, `${here.name} is where you are. Tap a section to ${how}. The bar shows how much of it has been confirmed.`, where,
    );
    assert.deepEqual([m.mapColumns, m.mapOrder], [2, true], `${where}: the map`);
    assert.ok(Math.max(...m.meters) - Math.min(...m.meters) < 1.5, `${where}: meters of ${m.meters} px cannot be compared`);
  }
  // The input: its state, its warnings, the letter rows, and how to hear a MIDI keyboard.
  if (m.pressed.input.length && model.input.source === settings.input) {
    assert.equal(
      m.inputSubs[settings.input], inputWords(settings.input, model.input, model.recording), `${where}: the state of the input`,
    );
  }
  assert.deepEqual(m.warnings, model.input.warnings.map((warning) => spoken(warning.message)), `${where}: the warnings of the input`);
  const letters = model.input.source === 'keys' && model.practice ? letterKeys(0, letterStarts(chart, model.practice.section)) : null;
  assert.equal(
    m.notes['mn-letters'], letters ? spoken(lettersWords(letters, { names: seen.names }, settings.names)) : null,
    `${where}: the letter rows are explained where they play`,
  );
  assert.equal(
    m.input.includes('If your keyboard makes no sound itself, turn on \u201cSound the keys I press\u201d below.'),
    settings.input === 'midi' && !settings.keySounds, where,
  );
  // At the top what was just played, where there is any of it; the way to the songs, which says which one is on the stand (the list
  // and the opening of files are there); and that to the recordings, as soon as there is one of any song.
  const hasTakes = Boolean(chart) && (menu.takes.length > 0 || menu.room.count > 0);
  assert.deepEqual(m.ways, [
    ...(menu.replay ? [['replay', 'Hear what you played', spoken(lengthWords(menu.replay))]] : []),
    ['songs', 'Songs', spoken(model.song.title) || 'Open a MIDI file.'],
    ...(hasTakes ? [['takes', 'Recordings', takesLine(menu)]] : []),
  ], `${where}: the rows at the top`);
  assert.deepEqual(
    [m.waysFirst, m.waysStacked, m.waysAligned, m.waysWhole, m.songsLow], [true, true, true, true, true], `${where}: how they stand`,
  );
  assert.equal(m.files, 0, where);
  // The lines the controller hands over, as they are.
  const { notes } = m;
  assert.equal(
    notes['mn-tuning'], menu.tuning ? spoken(menu.tuning) : 'The tuning has not been measured yet. The sound check measures it.',
  );
  assert.equal(notes['mn-storage'], menu.storage || null);
  assert.equal(notes['mn-screen'], menu.screenNote || null);
  assert.equal(notes['mn-version'], `Version ${menu.version}`);
  // The page as an app of the device.
  const { kept, install, update } = menu.app;
  assert.equal(notes['mn-kept'], kept ? 'The page is kept on this device, and opens without a connection too.' : null);
  const rows = [install === 'ask' && 'Install the app', update && 'Load the new version'].filter(Boolean);
  assert.deepEqual(m.asApp, rows, `${where}: installing, and a new version`);
  assert.equal(Boolean(notes['mn-install']), install === 'by-hand', where);
  if (install === 'by-hand') assert.match(notes['mn-install'], /^To install the app, choose Share in Safari, then Add to Home /);
  assert.equal(m.check.off, !canCheck(model), `${where}: the sound check again`);
  assert.deepEqual(
    m.notice, model.notice ? { text: spoken(model.notice.text), inside: true, clicks: 'none' } : null,
    `${where}: a notice under the sheet would not be seen`,
  );
  const { mic, about, why } = RECORDED[model.recording];
  const title = 'Record what I play';
  assert.equal(m.switches.replay[3], why, `${where}: what the switch is for`);
  checkRecorded(
    m.words, [...(hasTakes ? ['Recordings'] : []), ...(model.input.source === 'mic' ? [] : [mic]), title, why, about], where,
  );
  assert.ok(!m.words.split(model.song.title).join('').includes('!'), `${where}: an exclamation mark in the menu`);
}

describe('in the browser', { concurrency: false }, () => {
  let server;
  let browser;
  let page;
  const requests = [];
  const pageErrors = [];

  before(async () => {
    server = await startServer(pianoDir);
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: SIZES[0][0], height: SIZES[0][1] } });
    page.on('request', (request) => requests.push(request.url()));
    page.on('pageerror', (error) => pageErrors.push(String(error && error.message ? error.message : error)));
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) await server.close();
  });

  // Opens a fixture at a size. The view is as large as the window, as in the app. Sheet music comes a moment after the page
  // (score-load.js): `whole` false does not wait for it.
  async function open(name, [width, height] = [390, 844], theme = 'light', { whole = true } = {}) {
    await page.setViewportSize({ width, height });
    await page.goto(`${server.url}/tests/views.html?fixture=${encodeURIComponent(name)}&theme=${theme}`);
    await page.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 });
    const state = await page.evaluate(() => ({ ready: document.documentElement.dataset.ready, error: window.fixture.error }));
    assert.equal(state.ready, '1', `the fixture ${name} could not be drawn: ${state.error}`);
    if (whole) await allThere();
  }

  // Sheet music has come, and where it is on show the song is written down.
  const allThere = () => page.evaluate(async () => {
    const { loadScore: load, onScore: listen, scoreReady: ready } = await import('../score-load.js');
    const { chart, settings } = window.fixture.model;
    if (!(await load())) throw new Error('sheet music could not be fetched');
    while (settings.score === 'staff' && !ready(chart)) await new Promise((done) => listen(done));
  });

  async function resize(width, height) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(([w, h]) => {
      const layout = window.fixture.view.layout();
      return layout && layout.width === w && layout.height === h;
    }, [width, height], { timeout: 10000 });
  }

  // What the view reports of a part that threw: of mine it is a failure of this test, of another owner's it is theirs.
  const mine = (errors) => errors.filter((error) => !/^\[view\] (strip|keys|sign|place|controls)\./.test(error));

  for (const [name, fixture] of FIXTURES) {
    test(`${name}: at every size, light and dark`, async () => {
      pageErrors.length = 0;
      await open(name, SIZES[0], 'light');
      for (const theme of THEMES) {
        await page.evaluate((mode) => {
          const fx = window.fixture;
          fx.show({ ...fx.model, theme: mode, settings: { ...fx.model.settings, theme: mode } });
        }, theme);
        for (const [width, height] of fixture.model.screen === 'soundcheck' ? [[320, 568], ...CHECK_SIZES] : SIZES) {
          const where = `${name} ${width}x${height} ${theme}`;
          await resize(width, height);
          // A sound is heard 10 to 20 times a second in the app; here once, after the page was laid out anew.
          if (fixture.heard) await page.evaluate((event) => window.fixture.view.heard(event), fixture.heard);
          const seen = await page.evaluate(inspect);
          seen.names = await page.evaluate(() => (window.fixture.display ? window.fixture.display.names : null));
          assert.deepEqual(mine(seen.errors), [], `${where}: script errors`);
          assert.deepEqual([seen.layout.width, seen.layout.height, seen.theme], [width, height, theme]);
          assert.deepEqual(seen.problems, [], `${where}: ${seen.problems.length} thing(s) wrong`);
          assert.equal(seen.onPage, fixture.model.screen !== 'practice', `${where}: the pages show`);
          assert.equal(seen.menuOpen, fixture.model.menu !== null, `${where}: the menu`);
          assert.ok(seen.checked.text > 0, `${where}: nothing was looked at`);
          if (seen.onPage) checkPage(seen, fixture, where);
          if (seen.menuOpen) assert.equal(seen.sheet, fixture.model.menu.at === 'songs' ? 'Songs' : 'Menu', where);
          if (seen.sheet === 'Menu') checkMenu(seen, fixture, where);
          // (The start page reckons what has room: it has a test of its own.)
          if (seen.onPage && fixture.model.screen !== 'start') assert.deepEqual(await page.evaluate(footCuts), [], `${where}: its foot`);
        }
      }
      assert.deepEqual(pageErrors, [], `${name}: errors of the page`);
    });
  }

  test('no request leaves the page\'s own files', () => {
    assert.ok(requests.length > FIXTURES.size * 5, `only ${requests.length} requests were seen`);
    const outside = requests.filter((url) => !url.startsWith(`${server.url}/`));
    assert.deepEqual([...new Set(outside)], []);
    const kinds = new Set(requests.map((url) => path.extname(new URL(url).pathname)));
    assert.deepEqual([...kinds].sort(), ['.css', '.html', '.js', '.mid'], 'no font, no picture, nothing but the page and the song');
  });

  // ------------------------------------------------------------------------------------- what they do

  const actions = () =>
    page.evaluate(() =>
      window.fixture.actions.map((action) =>
        action.files
          ? { type: action.type, files: action.files.map((file) => ({ name: file.name, size: file.size, isFile: file instanceof File })) }
          : { ...action },
      ),
    );
  const clear = () => page.evaluate(() => {
    window.fixture.actions.length = 0;
  });
  // `force`: for a control that is aria-disabled, which a finger reaches all the same (Playwright would wait for it).
  const tap = async (selector, { force = false } = {}) => {
    await clear();
    await page.locator(selector).first().click({ force });
    return actions();
  };
  // Where the parts of a page or of the menu stand in the window, by selector.
  const places = (...selectors) => page.evaluate((list) => Object.fromEntries(list.map((selector) => {
    const el = document.querySelector(selector);
    const { top, bottom, left, right } = el ? el.getBoundingClientRect() : {};
    return [selector, el ? { top, bottom, left, right } : null];
  })), selectors);
  const scrollTop = () =>
    page.evaluate(
      () => document.querySelector(window.fixture.view.layout().page.low ? '.part-pages .pg-main' : '.part-pages .pg-body').scrollTop,
    );

  test('start: the big button starts the way in chosen last, the others their own, Menu opens the menu', async () => {
    await open('start');
    assert.deepEqual(await tap('.part-pages [data-id="main"]'), [{ type: 'start', input: 'mic' }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-midi"]'), [{ type: 'start', input: 'midi' }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-keys"]'), [{ type: 'start', input: 'keys' }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-listen"]'), [{ type: 'listen' }]);
    // Nothing is asked of the browser by the page itself: a tap sends an action and that is all.
    assert.equal(
      await page.evaluate(() => document.querySelector('.part-pages').contains(document.activeElement)), false,
      'the page keeps no focus after a tap',
    );
    assert.deepEqual(await tap('.part-pages .pg-menu'), [{ type: 'menu', open: true }]);
    assert.equal(
      await page.evaluate(() => !document.querySelector('.view-menu').hidden && document.querySelector('.part-pages').inert), true,
      'the menu lies over the start page',
    );
    await open('start-returning', [1440, 900]);
    assert.deepEqual(
      await tap('.part-pages [data-id="main"]'), [{ type: 'start', input: 'midi' }],
      'and in a wide window, where it stands under the words',
    );
    assert.deepEqual(await tap('.part-pages [data-id="way-mic"]'), [{ type: 'start', input: 'mic' }]);
    await open('pages:start-asking');
    assert.deepEqual(await tap('.part-pages [data-id="main"]'), [{ type: 'start', input: 'mic' }], 'a second tap asks again');
  });

  test('start: the other ways in are in sight on every phone, and in a wide window the button follows the words', async () => {
    for (const size of [[360, 640], [375, 553], [390, 664], [390, 844], [844, 390], [750, 319], [640, 360]]) {
      for (const name of ['start', 'start-returning', 'pages:start-keys']) {
        await open(name, size);
        const at = await places('.part-pages .alts', '.part-pages .pg > .st-picks', '.part-pages .pg-foot');
        const floor = (at['.part-pages .pg > .st-picks'] || at['.part-pages .pg-foot']).top;
        assert.ok(at['.part-pages .alts'].bottom <= floor, `${name} ${size.join('x')}: ${JSON.stringify(at)}`);
      }
    }
    for (const size of [[1024, 768], [1440, 900], [1920, 1080]]) {
      await open('start', size);
      const at = await places('.part-pages .st-notes', '.part-pages [data-id="main"]', '.part-pages .st-first');
      const button = at['.part-pages [data-id="main"]'];
      assert.ok(button.top - at['.part-pages .st-notes'].bottom < 40, `${size.join('x')}: ${JSON.stringify(at)}`);
      assert.ok(
        at['.part-pages .st-first'].top >= button.bottom && Math.abs(at['.part-pages .st-first'].bottom - size[1]) < 1,
        `${size.join('x')}: the keyboard is the foot of the page`,
      );
      assert.equal(await scrollTop(), 0);
      assert.equal(
        await page.evaluate(() =>
          (({ scrollHeight, clientHeight }) => scrollHeight - clientHeight)(document.querySelector('.part-pages .pg-body')),
        ),
        0, `${size.join('x')}: nothing to scroll`,
      );
    }
  });

  test('start: on a phone the page says as much of itself in sight as has room, what becomes of the sound before all else', async () => {
    // Which sentences are wholly in sight without scrolling: on all but the small phones the advice for a missed chord as well.
    // (Without a MIDI keyboard there is one way in less, and on the least of those the room for it.)
    const all = ['how', 'private', 'limits'];
    const [sound, both] = [['private'], ['how', 'private']];
    // That nothing is recorded is said in less than what is: on two of the small phones the advice has room under it alone, and so has
    // the first sentence of the page on the smallest.
    const SEEN = {
      '320x568': [sound], '360x540': [sound], '375x553': [sound], '360x640': [both], '375x667': [both, all], '390x664': [both, all],
      '360x740': [all], '393x727': [all], '360x800': [all], '390x844': [all], '412x915': [all],
    };
    for (const [size, [recorded, nothing = recorded]] of Object.entries(SEEN)) {
      for (const name of [
        'start', 'pages:start-solfege', 'pages:start-no-midi', 'pages:start-staff', 'pages:start-page', 'pages:start-off',
      ]) {
        const more = name === 'pages:start-no-midi' && ['375x667', '390x664'].includes(size);
        const expected = more ? all : name === 'pages:start-off' ? nothing : recorded;
        await open(name, size.split('x').map(Number));
        const seen = await page.evaluate(() => {
          const said = (where) => [...document.querySelectorAll(`.part-pages ${where} .st-how, .part-pages ${where} .st-notes li`)]
            .map((el) => ({ text: el.textContent, bottom: el.getBoundingClientRect().bottom }));
          return {
            lead: said('[data-slot="about"]'), later: said('.st-later'),
            what: [...document.querySelectorAll('.part-pages .st-what')].map((el) => ({ bottom: el.getBoundingClientRect().bottom })),
            edge: document.querySelector('.part-pages .pg-foot').getBoundingClientRect().top,
          };
        });
        const where = `${name} ${size}: ${JSON.stringify(seen)}`;
        const text = (list) => Object.keys(SAID).filter((one) => list.some((said) => SAID[one].test(said.text)));
        assert.deepEqual(text(seen.lead), expected, where);
        for (const { bottom } of [...seen.lead, ...seen.what]) assert.ok(bottom <= seen.edge, where);
        // Nothing is lost, and nothing said twice. (The smallest windows are told no limits.)
        const rest = all.filter((one) => !expected.includes(one) && (one !== 'limits' || Number(size.split('x')[1]) >= 640));
        assert.deepEqual(text(seen.later), rest, where);
        assert.equal(await scrollTop(), 0, where);
      }
    }
  });

  test('start: where the place leaves no room for that, what becomes of the sound comes first behind the other ways in', async () => {
    for (const [size, opens] of [
      [[320, 590], 1], [[640, 360], 1], // here the first sentence of the page still has a place in the lead
      [[320, 568], 0], [[360, 540], 0], [[375, 553], 0], [[740, 340], 0], [[750, 320], 0],
    ]) for (const recording of Object.keys(RECORDED)) {
      await open('pages:start-changed', size);
      await page.evaluate((what) => window.fixture.show({ ...window.fixture.model, recording: what }), recording);
      const seen = await page.evaluate(() => {
        const later = document.querySelector('.part-pages .st-later');
        const [first] = later.querySelectorAll('li');
        const body = document.querySelector(window.fixture.view.layout().page.low ? '.part-pages .pg-main' : '.part-pages .pg-body');
        const reach = body.scrollHeight - body.clientHeight; // how far it can be scrolled
        return {
          text: first ? first.textContent : '', first: Boolean(first) && later.firstElementChild.contains(first),
          said: document.querySelectorAll('.part-pages [data-slot="about"] > *:not(.st-setup)').length,
          rest: later.lastElementChild.textContent,
          under: later.lastElementChild.getBoundingClientRect().bottom - reach - body.getBoundingClientRect().bottom,
        };
      });
      const where = `${recording} ${size.join('x')}: ${JSON.stringify(seen)}`;
      assert.deepEqual([seen.text, seen.first, seen.said], [RECORDED[recording].long, true, opens], where);
      const how = opens ? /^This page shows which keys to strike/ : /^This page listens to your piano\. It shows which keys to strike/;
      assert.match(seen.rest, how, where);
      assert.ok(seen.under <= 0.5, `its end can be scrolled to, ${where}`);
    }
  });

  test('start: no line of the page is cut by the edge of what is in sight: what has no room begins under it', async () => {
    // Of all that stands on the page, what the edge runs through, by the px of it that show.
    const cut = () => page.evaluate(() => {
      const root = document.querySelector('.part-pages');
      const edge = Math.min(...[root.querySelector('.pg > .st-picks'), root.querySelector('.pg-foot')]
        .filter((el) => el && el.getClientRects().length).map((el) => el.getBoundingClientRect().top), window.innerHeight);
      const main = root.querySelector('.pg-main');
      const found = [...main.querySelectorAll('.btn, .boxed, .pg-board')].map((el) => [el.className, el.getBoundingClientRect()]);
      const words = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      while (words.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(words.currentNode);
        if (words.currentNode.parentElement.closest('.vh, .pg-board')) continue;
        for (const line of range.getClientRects()) found.push([words.currentNode.data.slice(0, 30), line]);
      }
      return found.filter(([, { top, bottom }]) => top < edge - 0.75 && bottom > edge + 0.75)
        .map(([what, { top, bottom }]) => `${what}: ${Math.round(edge - top)} of ${Math.round(bottom - top)} px`);
    });
    // On a phone from the height of the smallest with the bars of a browser to that of the tallest, and on its side.
    const tall = [320, 360, 375, 390, 412].flatMap((width) => Array.from({ length: 24 }, (_, i) => [width, 540 + 7 * i]));
    const low = [600, 640, 740, 844].flatMap((width) => Array.from({ length: 12 }, (_, i) => [width, 324 + 17 * i]));
    for (const name of ['start', 'pages:start-off', 'pages:start-no-midi', 'pages:start-asking']) {
      await open(name);
      for (const [width, height] of [...tall, ...low, [768, 1024], [1024, 768], [1200, 608], [1440, 900]]) {
        await resize(width, height);
        assert.deepEqual(await cut(), [], `${name} ${width}x${height}`);
      }
    }
    // It is not lost there: it begins right under the edge and can be scrolled to, down to its end.
    for (const [width, height] of [[320, 568], [360, 640], [375, 553], [640, 360], [740, 340]]) {
      await open('start', [width, height]);
      const seen = await page.evaluate(() => {
        const body = document.querySelector(window.fixture.view.layout().page.low ? '.part-pages .pg-main' : '.part-pages .pg-body');
        const later = document.querySelector('.part-pages .st-later');
        const under = (el) => el.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom;
        const begins = later.firstElementChild.getBoundingClientRect().top - body.getBoundingClientRect().bottom;
        body.scrollTop = body.scrollHeight;
        return { begins, ends: under(later.lastElementChild) };
      });
      assert.ok(seen.begins >= 0 && seen.begins <= 10 && seen.ends <= -6, `${width}x${height}: ${JSON.stringify(seen)}`);
    }
  });

  test('start: while the browser asks, that is said in the place of the two choices, and nothing else on the page moves', async () => {
    const laid = () => page.evaluate(() => [...document.querySelectorAll('.part-pages *')]
      .filter((el) => !el.closest('.st-pick, .st-wait, .pg-board > *') && el.getClientRects().length)
      .map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return [el.tagName, el.getAttribute('class'), x, y, width, height].join(' ');
      }));
    const asks = (way, host = '') => page.evaluate(([source, say]) => {
      const fx = window.fixture;
      const input = { ...fx.model.input, source, status: source === 'none' ? 'off' : 'starting' };
      fx.show({ ...fx.model, input, start: { ...fx.model.start, host: say } });
    }, [way, host]);
    for (const name of ['start', 'pages:start-changed', 'pages:start-staff', 'pages:start-solfege']) {
      await open(name);
      for (const size of [[320, 568], [360, 640], [375, 553], [390, 844], [844, 390], [750, 320], [768, 1024], [1024, 768], [1440, 900]]) {
        await resize(...size);
        const before = await laid();
        for (const [way, host] of [['mic', ''], ['midi', ''], ['mic', 'asks'], ['none', 'allowed']]) {
          await asks(way, host);
          const where = `${name} ${size.join('x')} ${way} ${host}`;
          assert.deepEqual(await laid(), before, where);
          const seen = await page.evaluate(() => {
            const box = (one) => document.querySelector(`.part-pages ${one}`).getBoundingClientRect();
            const [wait, words, picks] = ['.st-wait', '.st-wait > span', '.st-pick'].map(box);
            return {
              hidden: getComputedStyle(document.querySelector('.part-pages .st-pick')).visibility,
              covers: wait.top <= picks.top + 0.5 && wait.bottom >= picks.bottom - 0.5
                && wait.left <= picks.left && wait.right >= picks.right,
              clear: Math.min(words.top - wait.top, wait.bottom - words.bottom, words.left - wait.left, wait.right - words.right) - 3,
            };
          });
          assert.ok(seen.hidden === 'hidden' && seen.covers && seen.clear >= 1, `${where}: ${JSON.stringify(seen)}`);
        }
        await asks('none');
        assert.deepEqual(await laid(), before, `${name} ${size.join('x')}: answered`);
        assert.equal(await page.locator('.part-pages .st-pick').isVisible(), true);
      }
    }
  });

  test('start: both choices are in sight of every window, on a first visit and on later ones, and their words inside them', async () => {
    // px under the foot in the smallest windows where every setting was changed: of the other ways in, and in the low ones of the
    // line that names the settings.
    const LACK = { 'pages:start-keys': { '320x568': 14, '360x540': 12, '750x320': 18, '750x319': 18 } };
    for (const size of [[320, 568], [360, 540], [360, 592], ...CHECK_SIZES, [750, 319], [1920, 1080]]) {
      for (const name of [
        'start', 'start-returning', 'pages:start-solfege', 'pages:start-staff', 'pages:start-changed', 'pages:start-solfege-sharps',
        'pages:start-keys',
      ]) {
        await open(name, size);
        // As the labels are drawn here, and at their full size, as on a device that has a condensed face.
        for (const full of [false, true]) {
          const where = `${name} ${size.join('x')}${full ? ', full labels' : ''}`;
          const seen = await page.evaluate((whole) => {
            if (whole) document.documentElement.classList.remove('faux');
            const box = (el) => {
              const { left, right, top, bottom, height } = el.getBoundingClientRect();
              return { left, right, top, bottom, height };
            };
            const find = (one) => document.querySelector(`.part-pages ${one}`);
            const floor = [find('.pg-foot'), { getClientRects: () => [0], getBoundingClientRect: () => ({ top: window.innerHeight }) }]
              .find((el) => el.getClientRects().length).getBoundingClientRect().top;
            const line = find('.pg > .st-picks');
            return {
              choices: [...document.querySelectorAll('.part-pages .st-pick [role="group"]')].map((choice) => {
                const halves = [...choice.children];
                const word = choice.previousElementSibling;
                return {
                  name: choice.getAttribute('aria-label'),
                  halves: halves.map(box),
                  reached: halves.every((el) => {
                    const at = box(el);
                    return el.contains(document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2));
                  }),
                  // px between the edge of a button and the first and the last of what stands on it
                  clear: Math.min(...halves.flatMap((el) => [...el.children].flatMap((one) => [
                    box(one).left - box(el).left - 3, box(el).right - box(one).right - 3, box(one).top - box(el).top - 3,
                    box(el).bottom - box(one).bottom - 3,
                  ]))),
                  word: { ...box(word), text: word.textContent, size: parseFloat(getComputedStyle(word).fontSize) },
                };
              }),
              names: [...document.querySelectorAll('.part-pages .st-pick .ns')].map((el) => box(el).right - box(el).left)
                .reduce((sum, width) => sum + width, 0) / parseFloat(getComputedStyle(find('.st-pick .ns')).fontSize),
              ends: [find('.st-facts'), find('.st-setup'), find('.alts')].filter(Boolean).map((el) => box(el).bottom),
              main: box(find('[data-id="main"]')),
              floor,
              line: line ? box(line).top : floor,
            };
          }, full);
          assert.deepEqual(seen.choices.map((choice) => choice.name), ['Show', 'Note names'], where);
          for (const { name: about, halves, reached, clear, word } of seen.choices) {
            const [left, right] = halves;
            const what = `${where}, ${about}: ${JSON.stringify({ halves, clear, word })}`;
            assert.ok(reached, `something lies over it: ${what}`);
            // (A window of 750 x 319 is drawn a little smaller.)
            assert.ok(left.height >= 47.5 && left.top === right.top && Math.abs(left.right - right.left) <= 3.5, what);
            assert.ok(left.height < seen.main.height * 0.85, `as loud as the big button: ${what}`);
            assert.ok(clear >= 1, `its words stand on the edge: ${what}`);
            assert.ok(left.bottom <= seen.floor + 0.5, `under the footer: ${what}`);
            // Its name beside it, in reading size.
            assert.deepEqual([word.text, word.size >= 13], [about, true], what);
            assert.ok(word.right < left.left && word.top < left.bottom && word.bottom > left.top, what);
          }
          // Under each other they are parted at one line; beside each other they stand on one.
          const [[a], [b]] = seen.choices.map((choice) => choice.halves);
          const parted = Math.abs(a.left - b.left) < 0.5 && Math.abs(a.right - b.right) < 0.5;
          assert.ok(a.top === b.top || parted, `${where}: ${JSON.stringify([a, b])}`);
          assert.ok(Math.abs(seen.names - namesEm()) < 0.05, `${where}: the names take ${seen.names} em, reckoned with ${namesEm()}`);
          // The key, the place and the other ways in as well.
          const lack = (LACK[name] || {})[size.join('x')] || 0;
          assert.ok(Math.max(...seen.ends) <= seen.line + lack + 0.5, `${where}: ${JSON.stringify(seen)}`);
          assert.equal(await scrollTop(), 0, where);
        }
      }
    }
  });

  test('start: another choice of names changes the names, and nothing else on the page', async () => {
    await open('start', [1440, 900]);
    const read = () => page.evaluate(() => {
      const all = (selector) => [...document.querySelectorAll(`.part-pages ${selector}`)];
      return {
        pressed: all('[data-set="names"][aria-pressed="true"]').map((el) => el.dataset.value),
        flags: all('.pg-board .fg:not(.off) .fb').map((el) => el.getAttribute('aria-label')),
        said: all('.st-first .vh')[0].textContent,
      };
    });
    const letters = await read();
    const begins = 'It begins with: left hand A flat and A flat. right hand A flat, C, E flat and A flat.';
    assert.deepEqual([letters.pressed, letters.said], [['letters'], begins]);
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('.part-pages *')) el.stays = true;
    });
    assert.deepEqual(await tap('.part-pages [data-id="names-solfege"]'), [{ type: 'set', key: 'names', value: 'solfege' }]);
    const sung = await read();
    const beginsInDo = 'It begins with: left hand La flat and La flat. right hand La flat, Do, Mi flat and La flat.';
    assert.deepEqual([sung.pressed, sung.said], [['solfege'], beginsInDo]);
    assert.deepEqual(sung.flags, letters.flags.map((flag) => flag.replace(/\b[ACE]\b/, (name) => ({ A: 'La', C: 'Do', E: 'Mi' })[name])));
    // The Layout is another one, for the flags are wider; the page is the same, and so is all of it that names no note.
    const fresh = () => page.evaluate(() => [
      ...new Set(
        [...document.querySelectorAll('.part-pages *')]
          .filter((el) => !el.stays && !el.closest('.pg-board'))
          .map((el) => el.closest('[data-slot]').dataset.slot),
      ),
    ]);
    assert.deepEqual(await fresh(), ['picks', 'first']);
    // Chosen with the keyboard, it keeps the focus; and a page that was scrolled stays where it is.
    await open('start', [360, 640]);
    for (const id of ['songs', 'menu', 'region', 'score-names', 'score-staff', 'names-letters', 'names-solfege']) {
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.id || document.activeElement.getAttribute('role')), id);
    }
    await page.evaluate(() => {
      document.querySelector('.part-pages .pg-body').scrollTop = 24;
    });
    await clear();
    await page.keyboard.press('Enter');
    assert.deepEqual(await actions(), [{ type: 'set', key: 'names', value: 'solfege' }]);
    assert.deepEqual(
      await page.evaluate(() => [document.activeElement.dataset.id, document.activeElement.getAttribute('aria-pressed')]),
      ['names-solfege', 'true'],
    );
    assert.equal(await scrollTop(), 24);
    // Play along, chosen in the menu over the page, changes its words and not its place.
    await page.evaluate(() => {
      const fx = window.fixture;
      fx.show({ ...fx.model, settings: { ...fx.model.settings, mode: 'along' } });
    });
    assert.equal(await scrollTop(), 24);
    assert.deepEqual(mine(await page.evaluate(() => window.fixture.errors)), []);
  });

  // Another setting in the Model on show, as the controller answers a tap.
  const put = (settings) => page.evaluate((some) => {
    const fx = window.fixture;
    fx.show({ ...fx.model, settings: { ...fx.model.settings, ...some } });
  }, settings);

  test('start: how the part is shown is chosen over the names, the picture follows, and nothing else on the page changes', async () => {
    await open('start', [1440, 900]);
    const read = () => page.evaluate(() => {
      const all = (selector) => [...document.querySelectorAll(`.part-pages ${selector}`)];
      const fresh = all('*').filter((el) => !el.stays && !el.closest('.pg-board')).map((el) => el.closest('[data-slot]').dataset.slot);
      return {
        pressed: all('[data-set="score"][aria-pressed="true"]').map((el) => el.dataset.value).join(),
        keys: all('.pg-board .part-keys').length,
        notes: all('.pg-board .part-score .sc-due .sc-key').map((el) => Number(el.dataset.midi)).sort((a, b) => a - b),
        said: all('.st-first .vh')[0].textContent,
        fresh: [...new Set(fresh)],
      };
    });
    const notes = [32, 44, 68, 72, 75, 80]; // the first chord of the song, both hands of it
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('.part-pages *')) el.stays = true;
    });
    const names = await read();
    assert.deepEqual([names.pressed, names.keys, names.notes, names.fresh], ['names', 1, [], []]);
    assert.deepEqual(await tap('.part-pages [data-id="score-staff"]'), [{ type: 'set', key: 'score', value: 'staff' }]);
    await put({ score: 'staff', chordNames: false });
    await allThere();
    const staff = await read();
    assert.deepEqual(staff, { ...names, pressed: 'staff', keys: 0, notes, fresh: ['picks'] });
    // Its sentence stays in names, and those are chosen as before. (They are marked in it, so it is written with other ones.)
    await put({ names: 'solfege' });
    const said = 'It begins with: left hand La flat and La flat. right hand La flat, Do, Mi flat and La flat.';
    const sung = { ...staff, said, fresh: ['picks', 'first'] };
    assert.deepEqual(await read(), sung);
    assert.deepEqual(await tap('.part-pages [data-id="score-names"]'), [{ type: 'set', key: 'score', value: 'names' }]);
    await put({ score: 'names', names: 'letters', chordNames: true });
    assert.deepEqual(await read(), { ...names, fresh: ['picks', 'first'] }, 'and back');

    // Chosen with the keyboard, it keeps the focus.
    await open('start', [360, 640]);
    for (const id of ['songs', 'menu', 'region', 'score-names', 'score-staff']) {
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.id || document.activeElement.getAttribute('role')), id);
    }
    await clear();
    await page.keyboard.press('Enter');
    assert.deepEqual(await actions(), [{ type: 'set', key: 'score', value: 'staff' }]);
    await put({ score: 'staff', chordNames: false });
    assert.deepEqual(
      await page.evaluate(() => [document.activeElement.dataset.id, document.activeElement.getAttribute('aria-pressed')]),
      ['score-staff', 'true'],
    );
    // In a low window they stand over the big button, after the ways: so they are reached.
    await open('pages:start-staff', [844, 390]);
    const ways = ['way-midi', 'way-keys', 'way-listen'];
    for (const id of ['region', 'songs', 'menu', ...ways, 'score-names', 'score-staff', 'names-letters', 'names-solfege', 'main']) {
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.id || document.activeElement.getAttribute('role')), id);
    }
    assert.deepEqual(mine(await page.evaluate(() => window.fixture.errors)), []);
  });

  test('start and menu: sheet music on its way is an empty sheet; what cannot be fetched is said, and is tried again', async () => {
    const read = () => page.evaluate(() => {
      const said = (selector) => [...document.querySelectorAll(selector)].map((el) => el.textContent).join();
      // px of the picture under the edge of what is in sight
      const beyond = (el) => {
        let view = el.parentElement;
        while (!/auto|scroll/.test(getComputedStyle(view).overflowY)) view = view.parentElement;
        return Math.max(0, Math.round(el.getBoundingClientRect().bottom - view.getBoundingClientRect().bottom));
      };
      return {
        pressed: document.querySelector('.part-pages [data-set="score"][aria-pressed="true"]').dataset.value,
        picture: [...document.querySelectorAll('.part-pages .pg-board .part')].map((el) => el.classList[1]).join(),
        notes: document.querySelectorAll('.part-pages .part-score .sc-key').length,
        page: said('.part-pages .st-lack'),
        menu: said('.part-menu [data-slot="notes"] .mn-note'),
        hidden: beyond(document.querySelector('.part-pages .pg-board')),
      };
    });
    // The part that draws it comes, or does not, when it is told to.
    let tell;
    let asked = new Promise((done) => {
      tell = done;
    });
    await page.route('**/view-score.js', (route) => tell(route));
    const answer = async (come) => {
      const route = await asked;
      asked = new Promise((done) => {
        tell = done;
      });
      await (come ? route.continue() : route.abort());
      await until(page, async (state) => (await import('../score-load.js')).scoreState() === state, come ? 'here' : 'failed');
      if (come) await page.waitForSelector('.part-pages .part-score .sc-key', { state: 'attached' });
    };
    try {
      await open('pages:start-staff', [1440, 900], 'light', { whole: false });
      const waiting = { pressed: 'staff', picture: 'part-score', notes: 0, page: '', menu: '', hidden: 0 };
      assert.deepEqual(await read(), waiting, 'chosen, and an empty sheet where it will stand');
      assert.deepEqual(await tap('.part-pages [data-id="main"]'), [{ type: 'start', input: 'mic' }], 'and nobody has to wait for it');
      await answer(false);
      const lost = { ...waiting, picture: 'part-keys', page: SCORE_LOST };
      assert.deepEqual(await read(), lost, 'the keys instead, and why');
      for (const [width, height] of [[768, 1024], [1024, 768], [1280, 720], [1440, 900]]) {
        await resize(width, height);
        assert.deepEqual(await read(), lost, `${width}x${height}: what is said takes no key out of sight`);
      }
      assert.deepEqual(await tap('.part-pages .pg-menu'), [{ type: 'menu', open: true }]);
      assert.deepEqual(await read(), { ...lost, menu: SCORE_LOST });
      // The same choice again is no other one to the controller, but it is asked for again.
      await page.locator('.part-menu [data-id="score-staff"]').click();
      await answer(true);
      assert.deepEqual(await read(), { ...waiting, notes: 6 }, 'there it is, on the page and in the menu, without a render of the app');

      // Whoever has not chosen it is told nothing; choosing it asks again.
      await open('start', [1440, 900], 'light', { whole: false });
      await answer(false);
      assert.deepEqual(await read(), { ...lost, pressed: 'names', page: '' });
      await tap('.part-pages [data-id="score-staff"]');
      await put({ score: 'staff', chordNames: false });
      assert.deepEqual(await read(), waiting);
      await answer(true);
      assert.deepEqual(await read(), { ...waiting, notes: 6 });
      assert.deepEqual(mine(await page.evaluate(() => window.fixture.errors)), []);
    } finally {
      await page.unroute('**/view-score.js');
    }
  });

  test('sound check: skip, check again, start playing, and the microphone picked', async () => {
    await open('soundcheck');
    assert.deepEqual(await tap('.part-pages .pg-foot button'), [{ type: 'soundcheck-skip' }]);
    await open('soundcheck-finished');
    assert.deepEqual(await tap('.part-pages .pg-foot [data-act="soundcheck-again"]'), [{ type: 'soundcheck-again' }]);
    assert.deepEqual(await tap('.part-pages .pg-foot [data-act="soundcheck-done"]'), [{ type: 'soundcheck-done' }]);
    await clear();
    await page.locator('.part-pages select').selectOption('usb-1');
    assert.deepEqual(await actions(), [{ type: 'pick-mic', id: 'usb-1' }]);
    // A tap on the picker itself is not an action.
    await clear();
    await page.locator('.part-pages select').focus();
    await page.evaluate(() => document.querySelector('.part-pages select').click());
    assert.deepEqual(await actions(), []);
    // A word from the microphone (it is coming back) changes its state and leaves the list of devices as it stands:
    // written anew, an open list would close under the finger.
    const kept = await page.evaluate(() => {
      const fx = window.fixture;
      const select = document.querySelector('.part-pages select');
      const before_ = document.querySelector('.part-pages .pill').dataset.mic;
      fx.show({ ...fx.model, input: { ...fx.model.input, status: 'recovering' } });
      const after_ = document.querySelector('.part-pages .pill');
      return {
        before: before_, after: after_.dataset.mic, word: after_.textContent, same: select === document.querySelector('.part-pages select'),
        focus: document.activeElement === select,
      };
    });
    assert.deepEqual(kept, { before: 'listening', after: 'recovering', word: 'Coming back', same: true, focus: true });
  });

  test('sound check: the sentence, the keyboard under it and the level, in this order; the list of microphones last', async () => {
    for (const size of [...CHECK_SIZES, [750, 319]]) {
      await open('pages:soundcheck-loud', size);
      const at = Object.values(
        await places(
          '.part-pages .sc-now', '.part-pages .pg-board', '.part-pages .sc-level', '.part-pages .sc-report', '.part-pages .sc-in',
          '.part-pages .sc-pick select',
        ),
      );
      const where = `${size.join('x')}: ${JSON.stringify(at)}`;
      assert.ok(Math.abs(at[1].top - at[0].bottom) < 1, `${where}: the keyboard directly under the sentence`);
      for (let i = 1; i < 3; i++) assert.ok(at[i].top >= at[i - 1].bottom - 1, where);
      assert.ok(at[3].top >= at[1].bottom && at[5].top >= at[4].bottom, where);
      // One line each until they have something to report.
      const lines = await page.evaluate(() => {
        const fx = window.fixture;
        fx.show({
          ...fx.model, input: { ...fx.model.input, device: 'Built-in microphone' },
          soundcheck: { ...fx.model.soundcheck, findings: [], devices: [] },
        });
        const [heading, word, mic] = ['.sc-report h2', '.sc-report p', '.sc-in'].map((selector) =>
          document.querySelector(`.part-pages ${selector}`).getBoundingClientRect(),
        );
        return [word.top < heading.bottom, mic.height];
      });
      assert.ok(lines[0] && lines[1] <= 36, `${size.join('x')}: ${lines}`);
    }
  });

  test('sound check: the names can be chosen in the band where that has the room, at the first key as at the end', async () => {
    const choice = '.part-pages .pg-band .pg-names';
    for (const size of CHECK_SIZES) {
      for (const name of ['soundcheck', 'soundcheck-finished']) {
        await open(name, size);
        const where = `${name} ${size.join('x')}`;
        const at = await places(
          choice, `${choice} button:first-child`, `${choice} button:last-child`, '.part-pages .pg-band', '.part-pages .pg-title',
        );
        const [whole, first, last, band, title] = Object.values(at);
        assert.equal(Boolean(whole), size[0] >= 640, where);
        if (!whole) continue;
        // Two cells at its end, as high as it is.
        for (const cell of [first, last]) {
          assert.ok(Math.abs(cell.top - band.top) < 1 && Math.abs(cell.bottom - band.bottom) < 1, `${where}: ${JSON.stringify(at)}`);
          assert.ok(cell.right - cell.left >= 64, `${where}: ${JSON.stringify(at)}`);
        }
        const inLine = title.right < first.left && Math.abs(first.right - last.left) < 1 && Math.abs(last.right - size[0]) < 1;
        assert.ok(inLine, `${where}: ${JSON.stringify(at)}`);
      }
    }
    await open('pages:soundcheck-first', [1024, 768]);
    const said = async () => (await page.locator('.part-pages .sc-now').textContent()).trim();
    assert.equal(await said(), 'Now: A flat, the second A flat below middle C.');
    await page.evaluate(() => {
      document.querySelector('.part-pages .sc').stays = true;
    });
    assert.deepEqual(await tap(`${choice} [data-value="solfege"]`), [{ type: 'set', key: 'names', value: 'solfege' }]);
    assert.equal(await said(), 'Now: La flat, the second La flat below middle Do.');
    assert.equal(await page.locator('.part-pages .pg-board .fg:not(.off) .fb').getAttribute('aria-label'), 'Right hand: La flat');
    assert.equal(await page.locator(`${choice} [data-value="solfege"]`).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => document.querySelector('.part-pages .sc').stays), true, 'the page is not made anew');
    assert.deepEqual(await tap(`${choice} [data-value="letters"]`), [{ type: 'set', key: 'names', value: 'letters' }]);
    assert.equal(await said(), 'Now: A flat, the second A flat below middle C.');
  });

  test('sound check: on a phone held upright the names are chosen under the level and the switch, and the choice keeps its place', async () => {
    const row = '.part-pages .sc > .st-picks [role="group"][aria-label="Note names"]';
    const parts = [row, '.part-pages .sc-rec', '.part-pages .sc-note', '.part-pages .sc-level', '.part-pages .pg-board', '.part-pages .pg-foot'];
    const said = async () => (await page.locator('.part-pages .sc-now').textContent()).trim();
    // (Playwright scrolls what it is to click clear of the footer, by a few pixels.)
    const top = async () => (await places(row))[row].top + await scrollTop();
    const askFor = (midis) => page.evaluate((list) => {
      const fx = window.fixture;
      const { soundcheck } = fx.model;
      fx.show({ ...fx.model, soundcheck: { ...soundcheck, keys: soundcheck.keys.map((key, i) => ({ ...key, midi: list[i] })) } });
    }, midis);
    // (In the window of 335 px the sentence for the A flat takes two lines in letters and three in Do Re Mi: it has three in both.)
    for (const size of [[375, 553], [335, 780], [360, 640], [375, 667], [390, 664], [390, 844], [412, 915]]) {
      await open('pages:soundcheck-first', size);
      const [choice, rec, note, level, board, foot] = Object.values(await places(...parts));
      const where = `${size.join('x')}: ${JSON.stringify([choice, rec, note, level, board, foot])}`;
      assert.ok(choice.top >= rec.bottom && rec.top >= note.bottom && note.top >= level.bottom && level.top >= board.bottom, where);
      assert.ok(choice.bottom - choice.top >= 48, where);
      if (size[1] < 640) continue; // the smallest shows neither over the footer
      // In sight in the tallest. In the others that is the switch over it, and it is the next thing to scroll to.
      if (size[1] > 800) assert.ok(choice.bottom <= foot.top && board.bottom - board.top >= 200, where);
      assert.equal(await said(), 'Now: A flat, the second A flat below middle C.', where);
      assert.deepEqual(await tap(`${row} [data-value="solfege"]`), [{ type: 'set', key: 'names', value: 'solfege' }]);
      assert.equal(await said(), 'Now: La flat, the second La flat below middle Do.', where);
      // The four keys of this song are in one picture, their flags side by side. In Do Re Mi these are smaller for want of width: the
      // keys have what they leave, and the choice stays under the finger that has just used it.
      const moved = Math.abs(await top() - choice.top);
      assert.ok(moved < 1, `${where}: it moved by ${moved} px`);
      // Nor does it move where the keys lie farther apart than a picture reaches.
      await askFor([44, 49, 70, 96]);
      const sung = await top();
      assert.deepEqual(await tap(`${row} [data-value="letters"]`), [{ type: 'set', key: 'names', value: 'letters' }]);
      const spelled = await top();
      assert.ok(Math.abs(spelled - sung) < 1, `${where}: with keys far apart it moved from ${sung} to ${spelled}`);
    }
    // It goes with what helps to play the keys: the result has the page.
    await open('soundcheck-finished', [390, 844]);
    assert.equal((await places(row))[row], null);
  });

  test('sound check: every key stays flagged once it was heard, and the next one is planted beside it', async () => {
    await open('pages:soundcheck-first', [1024, 768]);
    // A check of four keys, the third given up: what the keyboard has at every moment.
    const states = [
      ['now', 'todo', 'todo', 'todo'], ['done', 'now', 'todo', 'todo'], ['done', 'done', 'now', 'todo'], ['done', 'done', 'missed', 'now'],
      ['done', 'done', 'missed', 'done'],
    ];
    const seen = [];
    for (const state of states) {
      seen.push(await page.evaluate((list) => {
        const fx = window.fixture;
        const keys = fx.model.soundcheck.keys.map((key, i) => ({ ...key, state: list[i], tries: 0 }));
        fx.show({ ...fx.model, soundcheck: { ...fx.model.soundcheck, keys, finished: !list.includes('now') } });
        return [...document.querySelectorAll('.part-pages .pg-board .fg:not(.off)')]
          .map((el) => /\b(ok|strike|miss)\b/.exec(el.className)[1])
          .join(' ');
      }, state));
    }
    assert.deepEqual(seen, ['strike', 'ok strike', 'ok ok strike', 'ok ok miss strike', 'ok ok miss ok']);
    assert.match(await page.locator('.part-pages .sc-now').innerText(), /^3 of 4 keys heard\. Not heard: D/);
  });

  test('trouble: try again, and every way on', async () => {
    await open('trouble-permission-denied');
    assert.deepEqual(await tap('.part-pages .pg-foot button'), [{ type: 'retry' }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-midi"]'), [{ type: 'start', input: 'midi' }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-keys"]'), [{ type: 'start', input: 'keys' }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-listen"]'), [{ type: 'listen' }]);
    await open('trouble-midi-unsupported');
    assert.equal(await page.locator('.part-pages .pg-foot button').count(), 0, 'nothing to try again');
    assert.deepEqual(await tap('.part-pages [data-id="way-mic"]'), [{ type: 'start', input: 'mic' }]);
    // A microphone that was picked does not start: the first way on is the one the device normally uses.
    await open('pages:trouble-picked-mic');
    const first = page.locator('.part-pages .alts button').first();
    assert.match(await first.innerText(), /^Use another microphone\nThe one this device normally uses\./);
    assert.deepEqual(await tap('.part-pages .alts button'), [{ type: 'start', input: 'mic' }]);
  });

  test('trouble: what the page can do about it is its big button; an address is there to be marked, or to be opened', async () => {
    await open('pages:trouble-claude-refused');
    assert.deepEqual(await tap('.part-pages .pg-foot button'), [{ type: 'permissions' }]);
    await open('pages:trouble-claude-first');
    assert.deepEqual(await tap('.part-pages .pg-foot button'), [{ type: 'copy-link' }]);
    assert.deepEqual(await tap('.part-pages .alts button'), [{ type: 'stay' }]);
    // Marked whole at a touch, and taken along as it is.
    const { trouble } = own['trouble-claude-first'].model;
    await page.locator('.part-pages .tr-link').click();
    assert.equal(`https://${await page.evaluate(() => String(getSelection()))}`, trouble.link);
    await open('pages:trouble-claude-elsewhere');
    const away = page.locator('.part-pages .pg-foot a');
    assert.deepEqual(
      await away.evaluate((el) => [el.href, el.target, el.rel, getComputedStyle(el).textDecorationLine]),
      [own['trouble-claude-elsewhere'].model.trouble.link, '_blank', 'noopener', 'none'],
    );
    assert.equal(await page.locator('.part-pages .tr-link').count(), 0);
  });

  const midi = (name) => ({ name, mimeType: 'audio/midi', buffer: Buffer.from([0x4d, 0x54, 0x68, 0x64]) });
  const arrived = (...names) => [{ type: 'import', files: names.map((name) => ({ name, size: 4, isFile: true })) }];

  test('the first page: its button opens files, several at once and the same again; the menu is a tap away', async () => {
    await open('empty');
    const field = page.locator('.part-pages input[type="file"]');
    const byKeyboard = async () => {
      await page.keyboard.press('Tab');
      await field.focus();
      await page.keyboard.press('Enter');
    };
    // After a tap the button does not keep the focus, whose ring would stay on it; with the keyboard it does.
    for (const [press, kept] of [[() => page.locator('.em-open').click(), false], [byKeyboard, true]]) {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press()]);
      assert.deepEqual([chooser.isMultiple(), await field.evaluate((el) => el === document.activeElement)], [true, kept]);
      await clear();
      await chooser.setFiles([midi('one.mid'), midi('two.mid')]);
      assert.deepEqual(await actions(), arrived('one.mid', 'two.mid'));
    }
    for (const time of ['the first time', 'the same file again']) {
      await clear();
      await field.setInputFiles(midi('tune.mid'));
      assert.deepEqual(await actions(), arrived('tune.mid'), time);
    }
    assert.deepEqual(await tap('.part-pages .pg-menu'), [{ type: 'menu', open: true }]);
    assert.deepEqual(mine(await page.evaluate(() => window.fixture.errors)), []);
  });

  test('the first page: while files are read and after, nothing over the button moves, and the focus stays on it', async () => {
    for (const size of [[320, 568], [360, 640], [390, 844], [740, 360], [1024, 768], [1280, 720]]) {
      await open('empty', size);
      const seen = await page.evaluate(() => {
        const fx = window.fixture;
        const field = document.querySelector('.part-pages input[type="file"]');
        field.focus();
        const read = () => {
          const at = (selector) => {
            const { left, top, right, bottom } = document.querySelector(selector).getBoundingClientRect();
            return [left, top, right, bottom].map(Math.round);
          };
          const said = document.querySelector('.part-pages [data-slot="said"]');
          return {
            places: ['.st-song', '.em-how', '.em-open'].map(at), focus: document.activeElement === field && field.isConnected,
            under: Math.round(said.getBoundingClientRect().height),
            words: [document.querySelector('.em-word'), said].map((el) => el.textContent),
          };
        };
        const bad = 'That is not a MIDI file. Choose a file that ends in .mid or .midi.';
        const mixed = { said: '2 songs added.', error: `1 file could not be used. ${bad}` };
        return [{}, { busy: true }, { error: bad }, { busy: true, error: bad }, mixed, {}].map((some) => {
          fx.show({ ...fx.model, opening: { busy: false, error: '', said: '', ...some } });
          return read();
        });
      });
      for (const { places: at, focus } of seen) assert.deepEqual([at, focus], [seen[0].places, true], size.join('x'));
      assert.deepEqual(
        seen.map(({ under }) => under > 0), [false, false, true, true, true, false], `${size.join('x')}: said under it, and gone again`,
      );
      // The button says that files are being read, and whoever does not see it is told.
      const [opens, reads] = [['Open a MIDI file', false], ['Reading MIDI files', true]];
      const words = seen.map(({ words: [word, told] }) => [word, told.startsWith('Reading MIDI files.')]);
      assert.deepEqual(words, [opens, reads, opens, reads, opens, opens]);
    }
  });

  test('the first page: that a file can be dropped on it is said where there is a mouse, and only there', async () => {
    await open('empty', [1024, 768]);
    const said = (one) => one.locator('.em-drop').isVisible();
    assert.equal(await said(page), true);
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });
    try {
      const tablet = await context.newPage();
      await tablet.goto(page.url());
      await tablet.waitForFunction(() => document.documentElement.dataset.ready);
      assert.equal(await tablet.evaluate(() => matchMedia('(hover: hover)').matches), false);
      assert.equal(await said(tablet), false);
      assert.equal(await tablet.locator('.em-file p').first().isVisible(), true);
    } finally {
      await context.close();
    }
  });

  test('start: Songs and Menu are in the band', async () => {
    await open('start');
    assert.deepEqual(await tap('.part-pages .pg-songs'), [{ type: 'menu', open: true, at: 'songs' }]);
    await open('start');
    assert.deepEqual(await tap('.part-pages .pg-menu'), [{ type: 'menu', open: true }]);
  });

  test('what a file names keeps the accents of its capitals wherever a longer name would be cut', async () => {
    const whole = { whole: [ACCENTED], cut: [] };
    await open('start');
    await page.evaluate((title) => {
      const { model, show } = window.fixture;
      show({ ...model, song: { ...model.song, title } });
    }, ACCENTED);
    assert.deepEqual(await cutAway(page, '.part-pages .st-song .lbl'), whole);
    await page.locator('.part-pages .pg-menu').click();
    assert.deepEqual(await cutAway(page, '.part-menu .mn-songs .mn-t > span'), whole);
    await open('summary');
    await page.evaluate((title) => {
      const { model, show } = window.fixture;
      show({ ...model, summary: { ...model.summary, title, next: { ...model.summary.next, name: title } } });
    }, ACCENTED);
    assert.deepEqual(await cutAway(page, '.part-pages .pg-title .lbl'), whole);
    assert.deepEqual(await cutAway(page, '.part-pages [data-act="next"] .lbl'), { whole: [`Next: ${ACCENTED}`], cut: [] });
  });

  test('summary: again, next, a hard spot looped, a bar gone to, the menu, the songs', async () => {
    await open('summary');
    const { summary } = given.summary.model;
    assert.deepEqual(await tap('.part-pages [data-act="again"]'), [{ type: 'again' }]);
    assert.deepEqual(await tap('.part-pages [data-act="next"]'), [{ type: 'next' }]);
    assert.deepEqual(await tap('.part-pages .spot'), [{ type: 'loop-spot', from: summary.spots[0].from, to: summary.spots[0].to }]);
    const bar = summary.bars[4];
    assert.deepEqual(await tap(`.part-pages .mp-bar[data-bar="${bar.bar}"]`), [{ type: 'seek', step: bar.steps[0].step }]);
    assert.deepEqual(await tap('.part-pages .pg-menu'), [{ type: 'menu', open: true }]);
    await open('summary');
    assert.deepEqual(await tap('.part-pages .pg-songs'), [{ type: 'menu', open: true, at: 'songs' }]);
    await open('summary-end-of-song');
    assert.equal(await page.locator('.part-pages [data-act="next"]').count(), 0, 'nothing comes after the song');
    assert.deepEqual(await tap('.part-pages [data-act="again"]'), [{ type: 'again' }]);
    // A long title keeps its size, and the way to the songs is in the menu.
    assert.deepEqual([await page.locator('.part-pages .pg-songs').count(), await page.locator('.part-pages .pg-menu').count()], [0, 1]);
  });

  test('sound check: whether what is played is recorded is switched right under the level, in sight of who sits at the piano', async () => {
    const states = {
      'pages:soundcheck-first': [], 'pages:soundcheck-chord': [], 'pages:soundcheck-noisy': [[360, 640]],
      'pages:soundcheck-chord-noisy': [[360, 640]],
    };
    const windows = [
      [360, 640], [375, 667], [390, 664], [390, 844], [412, 732], [412, 915], [768, 1024], [1024, 768], [1180, 820], [1280, 720], [1366, 768],
    ];
    const parts = ['.sc-play', '.sc-rec .btn', '.sc-report', '.sc-in', '.pg-foot', '.pg-board'].map((one) => `.part-pages ${one}`);
    for (const [name, under] of Object.entries(states)) {
      await open(name);
      for (const size of windows) {
        await resize(...size);
        const [play, rec, report, mic, foot, board] = Object.values(await places(...parts));
        const where = `${name} ${size.join('x')}: ${JSON.stringify({ play, rec, report, mic, foot, board })}`;
        assert.ok(rec.top >= play.bottom && rec.top - play.bottom < 20 && mic.top >= rec.bottom, where);
        if (!under.some((one) => one.join() === size.join())) assert.ok(rec.bottom <= foot.top + 0.5, where);
        assert.ok(board.bottom - board.top >= 139, where);
        // In a wide window the findings have the right half for themselves, from the top on.
        const isBeside = report.left >= rec.right && Math.abs(report.top - play.top) < 2 && mic.right <= report.left;
        assert.equal(isBeside, size[0] >= 1000, where);
      }
    }
    // It is as high as its words need, before and after, whatever stands beside it.
    for (const name of ['pages:soundcheck-noisy', 'pages:soundcheck-chord-hand', 'pages:soundcheck-finished-page']) {
      await open(name);
      for (const size of windows) {
        await resize(...size);
        const spare = await page.evaluate(() => {
          const button = document.querySelector('.part-pages .sc-rec .btn');
          const { height } = button.getBoundingClientRect();
          return [height - 64, height - button.querySelector('.mn-t').getBoundingClientRect().height - 22];
        });
        assert.ok(spare[0] >= -0.5 && Math.min(...spare) <= 1, `${name} ${size.join('x')}: ${spare}`);
      }
    }
    // The order in which it is read: before the names, and before what was found.
    const order = await page.evaluate(() => [...document.querySelectorAll('.part-pages .sc > *')].map((el) => el.className));
    assert.deepEqual(order, ['sc-play', 'sc-rec', 'st-picks', 'sc-report', 'sc-mic']);
    // Turned with the keyboard it keeps the focus, and nothing but it is written again.
    await open('pages:soundcheck-first');
    await page.evaluate(() => {
      document.querySelector('.part-pages .sc-play').stays = true;
      document.querySelector('.part-pages .st-pick').stays = true;
      document.querySelector('.part-pages .sc-rec .btn').focus();
      window.fixture.actions.length = 0;
    });
    await page.keyboard.press('Enter');
    assert.deepEqual(await actions(), [{ type: 'set', key: 'replay', value: false }]);
    const seen = await page.evaluate(() => {
      const { model, show } = window.fixture;
      show({ ...model, recording: 'off', settings: { ...model.settings, replay: false } });
      const button = document.querySelector('.part-pages .sc-rec .btn');
      const stays = ['.sc-play', '.st-pick'].map((one) => document.querySelector(`.part-pages ${one}`).stays);
      return [button.getAttribute('aria-checked'), button === document.activeElement, ...stays];
    });
    assert.deepEqual(seen, ['false', true, true, true]);
    assert.deepEqual(await tap('.part-pages .sc-rec .btn'), [{ type: 'set', key: 'replay', value: true }]);
  });

  test('summary: what was played is heard again, and the recordings are opened, from under the counts, in sight', async () => {
    const buttons = ['replay', 'takes'].map((act) => `.part-pages .sm-hear [data-act="${act}"]`);
    const windows = [
      [320, 568], [360, 640], [390, 664], [390, 844], [740, 360], [844, 390], [768, 1024], [1024, 768], [1280, 720],
    ];
    await open('summary');
    assert.equal(await page.locator('.part-pages .sm-hear *').count(), 0, 'nothing to hear, and nothing is there');
    const say = (replay, takes) => page.evaluate((more) => {
      const { model, show } = window.fixture;
      show({ ...model, summary: { ...model.summary, ...more } });
    }, { replay, takes });
    for (const [replay, takes, name] of [
      [84, 5, 'summary'], [3720, 300, 'summary'], [1, 1, 'summary'], [0, 12, 'summary'], [84, 5, 'summary-along'],
    ]) {
      await open(name, windows[0]);
      await say(replay, takes);
      for (const size of windows) {
        await resize(...size);
        const where = `${name}, ${replay} s, ${takes}, ${size.join('x')}`;
        const at = await places('.part-pages .tally', ...buttons, '.part-pages .sm-side', '.part-pages .pg-foot', '.part-pages .spot');
        const [tally, again, list, side, foot, spot] = Object.values(at);
        const there = [again, list].filter(Boolean);
        assert.equal(there.length, replay ? 2 : 1, where);
        for (const one of there) {
          assert.ok(one.top >= tally.bottom + 7 && one.bottom <= foot.top, `${where}: ${JSON.stringify(at)}`);
          assert.ok(one.bottom - one.top >= 64 && one.right - one.left >= 130, `${where}: ${JSON.stringify(at)}`);
        }
        if (again) assert.ok(again.top === list.top && again.bottom === list.bottom && again.right < list.left, where);
        // The sentences under them, or beside them and the numerals.
        if (size[0] < 600 || size[1] < 500) assert.ok(side.top >= list.bottom, where);
        else assert.ok(Math.abs(side.top - tally.top) < 2 && side.left > list.right, `${where}: ${JSON.stringify(at)}`);
        if (size[0] >= 600) assert.ok(spot.top < foot.top, where);
        // The large button of the footer stays the one that is filled, and is the largest; no word is cut.
        const seen = await page.evaluate(() => {
          const all = [...document.querySelectorAll('.part-pages .pg-body .sm-counts .btn, .part-pages .pg-foot .btn')];
          const fills = all.map((el) => getComputedStyle(el).backgroundColor);
          const words = [...document.querySelectorAll('.part-pages .sm-hear b, .part-pages .sm-hear span')];
          return {
            filled: fills.filter((fill) => fill === fills[fills.length - 1]).length,
            high: all.map((el) => el.getBoundingClientRect().height),
            cut: words.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
          };
        });
        assert.deepEqual([seen.filled, seen.cut], [1, []], where);
      }
    }
    // The sheet with the recordings and the replay are other parts': here it is looked at what is sent.
    await open('pages:summary-hear');
    await page.evaluate(() => {
      window.fixture.keep = window.fixture.show;
      window.fixture.show = () => {};
    });
    assert.deepEqual(await tap(buttons[0]), [{ type: 'replay', open: true }]);
    assert.deepEqual(await tap(buttons[1]), [{ type: 'menu', open: true, at: 'takes' }]);
    // The last notes of a pass are recorded after its end: then only these two change, and keep the focus.
    const kept = await page.evaluate(([first]) => {
      const { model, keep } = window.fixture;
      const others = ['.tally', '.sm-side p', '.spot', '.mp-bar'].map((one) => document.querySelector(`.part-pages ${one}`));
      document.querySelector(first).focus();
      keep({ ...model, summary: { ...model.summary, replay: 87, takes: 6 } });
      const button = document.querySelector(first);
      return {
        said: button.querySelector('span').textContent,
        focus: button === document.activeElement,
        stay: others.every((one) => one.isConnected),
      };
    }, buttons);
    assert.deepEqual(kept, { said: lengthWords(87), focus: true, stay: true });
  });

  test('summary: the counts and the hardest spot are in sight before anything is scrolled', async () => {
    for (const size of SIZES) {
      await open('summary', size);
      const at = await places('.part-pages .tally', '.part-pages .spot', '.part-pages .pg-foot');
      const foot = at['.part-pages .pg-foot'].top;
      const spot = at['.part-pages .spot'];
      // Of the smallest phone it has the last line of the window: enough to see that it goes on.
      assert.ok(
        at['.part-pages .tally'].bottom <= foot && (size[1] === 640 ? spot.top + 60 : spot.bottom) <= foot,
        `${size.join('x')}: ${JSON.stringify(at)}`,
      );
    }
  });

  test('the page after a round and the sound check: no line is cut at the foot, in a window of any size', async () => {
    // Without a hard spot, with one, two and three; played along; with long names; the last part. The sound check at its first
    // key, under way, over, and with no key heard.
    const states = [
      'pages:summary-clean', 'pages:summary-one-wrong', 'summary', 'pages:summary-mixed', 'summary-along', 'pages:summary-long-names',
      'pages:summary-last-section', 'pages:summary-hear', 'pages:soundcheck-noisy', 'pages:soundcheck-first', 'soundcheck', 'soundcheck-finished', 'pages:soundcheck-transposed',
    ];
    for (const name of states) {
      await open(name);
      for (const [width, height] of FOOT_SIZES) {
        await resize(width, height);
        assert.deepEqual(await page.evaluate(footCuts), [], `${name} ${width}x${height}`);
      }
    }
  });

  test('the sound check is over: what it found stands right under its heading, whatever there is to choose beside it', async () => {
    const { devices, findings } = given['soundcheck-finished'].model.soundcheck;
    assert.ok(devices.length > 1 && findings.length > 2, 'the fixture says little');
    await open('soundcheck-finished');
    for (let told = 1; told <= findings.length; told += 1) {
      await page.evaluate((list) => {
        const { model, show } = window.fixture;
        show({ ...model, soundcheck: { ...model.soundcheck, findings: list } });
      }, findings.slice(0, told));
      for (const [width, height] of FOOT_SIZES.slice(0, 12)) {
        await resize(width, height);
        const gap = await page.evaluate(() => {
          const [report, head, first] = ['', ' h2', ' dt'].map((one) => document.querySelector(`.part-pages .sc-report${one}`));
          const above = head.matches('.vh') ? report.getBoundingClientRect().top : head.getBoundingClientRect().bottom;
          return first.getBoundingClientRect().top - above;
        });
        assert.ok(gap >= 0 && gap <= 16, `${told} told, ${width}x${height}: ${gap} px`);
      }
    }
  });

  test('what has no room at the foot of a page is not lost: the page scrolls on to its last line, and the button stays', async () => {
    const moved = new Set();
    for (const name of ['summary', 'pages:summary-mixed', 'soundcheck-finished', 'pages:soundcheck-chord-hand']) {
      await open(name);
      for (const [width, height] of [...FOOT_SIZES.filter(([, h]) => h < 700), [390, 844], [390, 940], [568, 320], [667, 331], [812, 331]]) {
        await resize(width, height);
        const seen = await page.evaluate(() => {
          const root = document.querySelector('.part-pages');
          const { page: sizes, height: tall } = window.fixture.view.layout();
          const scroller = root.querySelector(sizes.low ? '.pg-main' : '.pg-body');
          const button = root.querySelector('.pg-foot .btn:last-child').getBoundingClientRect();
          const rise = root.querySelector('.pg-foot').offsetHeight - sizes.footer;
          scroller.scrollTop = scroller.scrollHeight;
          const leaves = [...scroller.querySelectorAll('*')].filter((el) => !el.children.length);
          return {
            under: scroller.getBoundingClientRect().bottom - Math.max(...leaves.map((el) => el.getBoundingClientRect().bottom)),
            off: tall - sizes.footer / 2 - (button.top + button.bottom) / 2,
            taken: rise / (scroller.offsetHeight + rise),
            moved: [...root.querySelectorAll('.pg-under')].map((el) => el.parentElement.className),
          };
        });
        seen.moved.forEach((list) => moved.add(list));
        const good = seen.under >= 6 && Math.abs(seen.off) < 2.5 && seen.taken <= 0.25;
        assert.ok(good, `${name} ${width}x${height}: ${JSON.stringify(seen)}`);
      }
    }
    // Each of them moved by itself somewhere: the microphones, the switch, a line of the legend, a row of bars, a spot.
    assert.deepEqual([...moved].sort(), ['legend', 'mp', 'sc-mic', 'sc-rec', 'spots']);
  });

  test('the foot of a page: a mark hangs from the line there as long as the page goes on under it, clear of the buttons', async () => {
    // No line is cut there, so nothing else says that there is more.
    const look = () => page.evaluate(() => {
      const root = document.querySelector('.part-pages');
      const { low } = window.fixture.view.layout().page;
      const scroller = root.querySelector(low ? '.pg-main' : '.pg-body');
      const edge = scroller.getBoundingClientRect().bottom;
      // Where every line of text and every button of the page ends.
      const ends = [...scroller.querySelectorAll('button, select')].map((el) => el.getBoundingClientRect().bottom);
      const texts = document.createTreeWalker(scroller, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (texts.nextNode()) {
        if (!texts.currentNode.data.trim() || texts.currentNode.parentElement.closest('.vh')) continue;
        range.selectNodeContents(texts.currentNode);
        for (const { bottom } of range.getClientRects()) ends.push(bottom);
      }
      const marks = [...root.querySelectorAll('.pg-more')].map((el) => {
        const { top, left, width, height, backgroundColor } = getComputedStyle(el, '::before');
        const at = el.getBoundingClientRect();
        const [x, y] = [at.left + parseFloat(left), at.top + el.clientTop + parseFloat(top)];
        const box = { left: x, right: x + parseFloat(width), top: y, bottom: y + parseFloat(height) };
        const over = [...root.querySelectorAll('.pg-foot .btn, .pg > .st-picks .pick')].map((one) => one.getBoundingClientRect())
          .some((one) => one.left < box.right && one.right > box.left && one.top < box.bottom && one.bottom > box.top);
        return { at: at.top - edge, height: parseFloat(height), drawn: backgroundColor !== 'rgba(0, 0, 0, 0)', over };
      });
      return { more: Math.max(...ends) > edge + 1, marks };
    });
    const count = { more: 0, all: 0 };
    for (const name of [
      'start', 'pages:start-changed', 'soundcheck-finished', 'pages:soundcheck-restarting', 'trouble-permission-denied', 'summary',
      'summary-end-of-song', 'pages:summary-clean',
    ]) {
      await open(name);
      for (const [width, height] of [...FOOT_SIZES.slice(0, 12), [740, 360], [640, 360], [568, 320], [320, 480]]) {
        await resize(width, height);
        const where = `${name} ${width}x${height}`;
        const { more, marks } = await look();
        count.all += 1;
        count.more += more;
        assert.equal(marks.length, more ? 1 : 0, `${where}: ${more ? 'nothing says that it goes on' : 'it has ended'}`);
        for (const { at, height: high, drawn, over } of marks) {
          assert.ok(Math.abs(at) < 1 && high >= 4 && drawn && !over, `${where}: ${JSON.stringify(marks)}`);
        }
        // At the end of the page it has gone, and back at its beginning it is there again.
        for (const end of [true, false]) {
          await page.evaluate((toEnd) => {
            for (const el of document.querySelectorAll('.part-pages .pg-main, .part-pages .pg-body')) {
              el.scrollTop = toEnd ? el.scrollHeight : 0;
            }
            return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          }, end);
          assert.equal((await look()).marks.length, more && !end ? 1 : 0, `${where}, scrolled to its ${end ? 'end' : 'beginning'}`);
        }
      }
    }
    assert.ok(count.more > 40 && count.all - count.more > 20, `${count.more} of ${count.all} go on`);
  });

  test('the foot of a page is looked at again when something is written, and the page keeps its place', async () => {
    // The check is under way, and one after the other what it finds is written: on a page that stands still, and on one that was scrolled.
    const { findings } = given['soundcheck-finished'].model.soundcheck;
    await open('pages:soundcheck-first', [390, 664]);
    for (let told = 1; told <= findings.length; told += 1) {
      await page.evaluate((list) => {
        const { model, show } = window.fixture;
        document.querySelector('.part-pages .pg-body').scrollTop = 60;
        show({ ...model, soundcheck: { ...model.soundcheck, findings: list } });
      }, findings.slice(0, told));
      assert.equal(await scrollTop(), 60, `${told} told`);
      assert.deepEqual(await page.evaluate(footCuts), [], `${told} told`);
    }
    // Somebody is at the end of a page of which something was moved, and the hard spots are written again. Not every browser holds on
    // to what is in sight: were the page shorter for a moment, the place would be lost there.
    await open('summary', [390, 664]);
    await page.addStyleTag({ content: '.part-pages .pg-body { overflow-anchor: none; }' });
    let moved = 0;
    for (let height = 600; height < 760; height += 8) {
      await resize(390, height);
      const seen = await page.evaluate(() => {
        const { model, show } = window.fixture;
        const { summary } = model;
        const body = document.querySelector('.part-pages .pg-body');
        body.scrollTop = body.scrollHeight;
        const from = body.scrollTop;
        const spots = summary.spots.map((spot) => ({ ...spot, text: spot.text.replace(/\d/g, (count) => 9 - count) }));
        show({ ...model, summary: { ...summary, spots } });
        return { from, to: body.scrollTop, moved: body.querySelectorAll('.pg-under').length };
      });
      moved += seen.moved;
      assert.equal(seen.to, seen.from, `390x${height}`);
      assert.deepEqual(await page.evaluate(footCuts), [], `390x${height}, written again`);
    }
    assert.ok(moved > 0, 'nothing was moved: these sizes say nothing');
  });

  test('the foot of a page: in a face whose lines are taller than most, and in a window smaller than any layout', async (t) => {
    // As tall as those of Noto Sans, whatever face this machine has: their boxes lie over each other.
    const local = ['Liberation Sans', 'FreeSans', 'Arial', 'Helvetica', 'DejaVu Sans', 'Roboto'].map((name) => `local("${name}")`);
    const face = `@font-face { font-family: Tall; src: ${local}; ascent-override: 107%; descent-override: 29%; line-gap-override: 0%; }
      :root { --font-plain: Tall !important; --font-label: Tall !important; }`;
    for (const name of ['summary', 'pages:summary-mixed', 'soundcheck-finished']) {
      await open(name);
      await page.addStyleTag({ content: face });
      if (!(await page.evaluate(async () => (await document.fonts.load('16px Tall').catch(() => [])).length))) {
        t.skip('this machine has none of these faces');
        return;
      }
      for (const [width, height] of FOOT_SIZES.filter((_, i) => i % 3 === 0)) {
        await resize(width, height);
        assert.deepEqual(await page.evaluate(footCuts), [], `${name} ${width}x${height}`);
      }
    }
    // Where two columns stand side by side, the footer does not climb from a line of the one to a line of the other.
    for (let height = 520; height <= 640; height += 12) {
      await resize(600, height);
      const rise = await page.locator('.part-pages .pg-foot').evaluate((foot) => parseFloat(foot.style.getPropertyValue('--rise')) || 0);
      assert.ok(rise < 40, `600x${height}: ${rise} px`);
    }
    // 280 px wide, all of it is drawn at seven eighths.
    for (const name of ['summary', 'soundcheck-finished']) {
      await open(name);
      for (let height = 480; height < 760; height += 13) {
        await page.setViewportSize({ width: 280, height });
        await page.waitForFunction((h) => Math.abs(window.fixture.view.layout().height - (h * 320) / 280) < 1, height);
        assert.deepEqual(await page.evaluate(footCuts), [], `${name} 280x${height}`);
      }
    }
  });

  test('the menu: every choice is a set action; sections, the songs, the sound check and Close send their own', async () => {
    await open('menu-import-error');
    const menu = '.part-menu';
    assert.deepEqual(await tap(`${menu} [data-id="mode-along"]`), [{ type: 'set', key: 'mode', value: 'along' }]);
    assert.deepEqual(await tap(`${menu} [data-id="hands-left"]`), [{ type: 'set', key: 'hands', value: 'left' }]);
    assert.deepEqual(await tap(`${menu} [data-id="score-staff"]`), [{ type: 'set', key: 'score', value: 'staff' }]);
    assert.deepEqual(await tap(`${menu} [data-id="score-names"]`), [{ type: 'set', key: 'score', value: 'names' }]);
    assert.deepEqual(await tap(`${menu} [data-id="names-solfege"]`), [{ type: 'set', key: 'names', value: 'solfege' }]);
    assert.deepEqual(await tap(`${menu} [data-id="names-letters"]`), [{ type: 'set', key: 'names', value: 'letters' }]);
    assert.deepEqual(await tap(`${menu} [data-id="sw-chordNames"]`), [{ type: 'set', key: 'chordNames', value: false }]);
    assert.deepEqual(await tap(`${menu} [data-id="sw-chordNames"]`), [{ type: 'set', key: 'chordNames', value: true }]);
    assert.deepEqual(await tap(`${menu} [data-id="input-keys"]`), [{ type: 'set', key: 'input', value: 'keys' }]);
    assert.deepEqual(await tap(`${menu} [data-id="sw-loop"]`), [{ type: 'set', key: 'loop', value: true }]);
    assert.deepEqual(await tap(`${menu} [data-id="sw-through"]`), [{ type: 'set', key: 'through', value: true }]);
    assert.deepEqual(await tap(`${menu} [data-id="sw-octaves"]`), [{ type: 'set', key: 'octaves', value: true }]);
    assert.deepEqual(await tap(`${menu} [data-id="sw-accompany"]`), [{ type: 'set', key: 'accompany', value: true }]);
    assert.deepEqual(
      await tap(`${menu} [data-id="sw-clicks"]`), [{ type: 'set', key: 'clicks', value: false }], 'a switch that is on sends off',
    );
    assert.deepEqual(await tap(`${menu} [data-id="sw-headphones"]`), [{ type: 'set', key: 'headphones', value: true }]);
    assert.deepEqual(await tap(`${menu} [data-id="tempo-less"]`), [{ type: 'set', key: 'tempo', value: 0.95 }]);
    assert.deepEqual(await tap(`${menu} [data-id="tempo-more"]`, { force: true }), [], 'at its limit a number does nothing');
    assert.deepEqual(await tap(`${menu} [data-id="transpose-less"]`), [{ type: 'set', key: 'transpose', value: -1 }]);
    assert.deepEqual(await tap(`${menu} [data-id="transpose-more"]`), [{ type: 'set', key: 'transpose', value: 1 }]);
    assert.deepEqual(await tap(`${menu} [data-id="autoAdvance-more"]`), [{ type: 'set', key: 'autoAdvance', value: 4 }]);
    assert.deepEqual(await tap(`${menu} [data-id="autoAdvance-less"]`), [{ type: 'set', key: 'autoAdvance', value: 2 }]);
    assert.deepEqual(await tap(`${menu} [data-id="section-3"]`), [{ type: 'section', index: 3 }]);
    assert.deepEqual(await tap(`${menu} [data-id="check"]`), [{ type: 'soundcheck-again' }]);
    const { bar } = loopPlan(given['menu-import-error'].model);
    assert.deepEqual(
      await tap(`${menu} [data-id="loop-bar"]`), [{ type: 'loop-spot', from: bar.from, to: bar.to }], 'the bar one is at is one tap away',
    );
    // The theme is a set action like any other (the fixture page answers it by changing the theme).
    assert.deepEqual(await tap(`${menu} [data-id="theme-dark"]`), [{ type: 'set', key: 'theme', value: 'dark' }]);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    assert.equal(await page.locator(`${menu} [data-id="theme-dark"]`).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await tap(`${menu} [data-id="close"]`), [{ type: 'menu', open: false }]);
    assert.equal(await page.evaluate(() => document.querySelector('.view-menu').hidden), true);
    await open('menu');
    assert.deepEqual(await tap(`${menu} [data-id="songs"]`), [{ type: 'menu', open: true, at: 'songs' }]);
    await open('pages:menu-install');
    assert.deepEqual(await tap(`${menu} [data-id="install"]`), [{ type: 'install' }]);
    assert.deepEqual(await tap(`${menu} [data-id="update"]`), [{ type: 'update' }]);

    await open('pages:menu-start');
    assert.deepEqual(
      await tap(`${menu} [data-id="check"]`, { force: true }), [],
      'no sound check without the microphone: the button says why and does nothing',
    );
    assert.match(await page.locator(`${menu} [data-id="check"]`).innerText(), /It needs the microphone/);
    await open('pages:menu-limits');
    assert.deepEqual(await tap(`${menu} [data-id="tempo-less"]`, { force: true }), []);
    assert.deepEqual(await tap(`${menu} [data-id="tempo-more"]`), [{ type: 'set', key: 'tempo', value: 0.45 }]);
    assert.deepEqual(await tap(`${menu} [data-id="transpose-more"]`, { force: true }), []);
    assert.deepEqual(await tap(`${menu} [data-id="autoAdvance-more"]`, { force: true }), []);
    await open('pages:menu-one-hand');
    assert.deepEqual(await tap(`${menu} [data-id="hands-left"]`, { force: true }), [], 'a hand the song does not have cannot be chosen');
  });

  test('the menu over the first page: what is of one song alone is off there, and says that it needs one', async () => {
    const menu = '.part-menu';
    // The line under the two buttons that move a song.
    const underTranspose = () => page.evaluate(() => {
      const line = document.querySelector('.part-menu [data-id="transpose-more"]').closest('.mn-step').nextElementSibling;
      return line && line.matches('.mn-note') ? line.textContent : '';
    });
    await open('pages:menu-empty');
    for (const id of ['transpose-less', 'transpose-more', 'check']) {
      assert.equal(await page.locator(`${menu} [data-id="${id}"]`).getAttribute('aria-disabled'), 'true', id);
      assert.deepEqual(await tap(`${menu} [data-id="${id}"]`, { force: true }), [], `${id} sends nothing`);
    }
    assert.equal(await underTranspose(), 'It needs a song first.');
    assert.match(await page.locator(`${menu} [data-id="check"]`).innerText(), /It needs a song first\./);
    // With a song on the stand it can be moved either way, and the line names its key.
    await open('pages:menu-start');
    for (const id of ['transpose-less', 'transpose-more']) {
      assert.equal(await page.locator(`${menu} [data-id="${id}"]`).getAttribute('aria-disabled'), null, id);
    }
    assert.match(await underTranspose(), /^The song is written in /);
  });

  test('the menu: what one comes back for stands first; how the notes are shown is in sight, tempo and loop are near', async () => {
    for (const size of CHECK_SIZES) {
      await open('menu', size);
      const at = Object.values(await places(
        '.part-menu [data-id="mode-follow"]', '.part-menu [data-id="hands-both"]', '.part-menu [data-id="score-staff"]',
        '.part-menu [data-id="names-solfege"]', '.part-menu [data-id="sw-chordNames"]', '.part-menu .mn-step',
        '.part-menu [data-id="sw-loop"]', '.part-menu .mn-map',
      ));
      const where = `${size.join('x')}: ${JSON.stringify(at)}`;
      const tops = at.map((one) => one.top);
      assert.deepEqual([...tops].sort((a, b) => a - b), tops, where);
      const [, , part, names, , tempo, loop] = at;
      const under = ({ bottom }) => (bottom - size[1]) / size[1]; // the edge, in windows
      // Whoever cannot read the part looks for another way to show it where the sheet opens, and for other names right under
      // that. (A phone on its side shows no more than what to do.)
      if (size[1] >= 600) assert.ok(under(part) <= 0 && under(names) <= 0, where);
      if (size[1] >= 600) assert.ok(under(tempo) < 0.53 && under(loop) < 0.8, where);
      if (size[1] >= 900) assert.ok(under(tempo) < 0.06, `the tempo is hardly out of sight in a tall window, ${where}`);
    }
  });

  test('the menu, once something has been recorded: what to do and with which hands is still in sight where it opens', async () => {
    for (const size of [[320, 568], [375, 667], [412, 732], ...CHECK_SIZES]) {
      await open('pages:menu-both', size);
      const at = Object.values(await places(
        '.part-menu [data-id="replay"]', '.part-menu [data-id="songs"]', '.part-menu [data-id="takes"]',
        '.part-menu [data-id="mode-listen"]', '.part-menu [data-id="hands-both"]', '.part-menu .mn-step',
      ));
      const where = `${size.join('x')}: ${JSON.stringify(at)}`;
      const [, , takes, mode, hands, tempo] = at;
      assert.ok(at.every((one, i) => !i || one.top >= at[i - 1].bottom - 0.5), where);
      assert.ok(takes.bottom <= size[1] && at.slice(0, 3).every((one) => one.bottom - one.top >= 64), where);
      if (size[1] >= 620) assert.ok(mode.bottom <= size[1] && hands.bottom <= size[1], where);
      if (size[1] >= 600) assert.ok((tempo.bottom - size[1]) / size[1] < 0.75, where);
    }
  });

  test('the menu: what was played is heard again, and the recordings are opened, also over a replay', async () => {
    for (const name of ['pages:menu-both', 'pages:menu-over-replay']) {
      await open(name);
      // The sheet with the recordings is another part's: here it is looked at what is sent, and not at what comes of it.
      await page.evaluate(() => {
        window.fixture.show = () => {};
      });
      assert.deepEqual(await tap('.part-menu [data-id="replay"]'), [{ type: 'replay', open: true }], name);
      assert.deepEqual(await tap('.part-menu [data-id="takes"]'), [{ type: 'menu', open: true, at: 'takes' }], name);
    }
    // Reached with the keyboard in the order in which they are read.
    await open('pages:menu-both');
    await page.evaluate(() => document.querySelector('.part-menu [data-id="close"]').focus());
    const order = [];
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press('Tab');
      order.push(await page.evaluate(() => document.activeElement.dataset.id));
    }
    assert.deepEqual(order, ['replay', 'songs', 'takes', 'mode-follow']);
  });

  test('the menu: how many recordings there are, and of when the last one is, is said whole on every phone', async () => {
    for (const width of [320, 360, 390]) {
      await open('pages:menu-both', [width, 640]);
      for (const [many, ...moment] of [[1, 2026, 11, 27, 18, 42], [12, 2026, 11, 26, 18, 42], [300, 2025, 8, 30, 18, 42]]) {
        const seen = await page.evaluate(([count, at]) => {
          const { model, show } = window.fixture;
          const [last] = model.menu.takes;
          const takes = Array.from({ length: count }, (_, i) => ({ ...last, id: `take-${i}`, at: new Date(...at).getTime() - i }));
          show({ ...model, menu: { ...model.menu, takes } });
          const row = document.querySelector('.part-menu [data-id="takes"]');
          const [text, line] = [row.querySelector('.mn-t'), row.querySelector('.mn-t > span')];
          return { said: line.textContent, cut: line.scrollWidth > line.clientWidth, out: text.scrollHeight > row.clientHeight };
        }, [many, moment]);
        assert.deepEqual([seen.cut, seen.out], [false, false], `${width}: ${seen.said}`);
        assert.ok(seen.said.startsWith(`${many} of this song, `), seen.said);
      }
    }
  });

  test('the menu: the numbers of the fingers and the recordings are switched on and off, and the switch keeps the focus', async () => {
    await open('menu', [390, 664]);
    for (const [key, more] of [['fingers', () => ({})], ['replay', (on) => ({ recording: on ? 'device' : 'off' })]]) {
      const control = `.part-menu [data-id="sw-${key}"]`;
      for (const value of [false, true, false]) {
        assert.deepEqual(await tap(control), [{ type: 'set', key, value }], `${key} ${value}`);
        const seen = await page.evaluate(([selector, name, on, also]) => {
          const { model, show } = window.fixture;
          const el = document.querySelector(selector);
          el.focus();
          show({ ...model, ...also, settings: { ...model.settings, [name]: on } });
          const now = document.querySelector(selector);
          const said = now.querySelector('.mn-state').textContent;
          return [now.getAttribute('role'), now.getAttribute('aria-checked'), said, now === document.activeElement];
        }, [control, key, value, more(value)]);
        assert.deepEqual(seen, ['switch', String(value), value ? 'On' : 'Off', true], `${key} ${value}`);
      }
    }
    // Another tab of the app has turned it, or the room for recordings is full: the menu that is open says so.
    const words = await page.evaluate(() => {
      const { model, show } = window.fixture;
      show({ ...model, recording: 'page', settings: { ...model.settings, replay: true } });
      return document.querySelector('.part-menu [data-id="sw-replay"]').textContent;
    });
    assert.equal(words, `Record what I play${RECORDED.page.why}On`);
  });

  test('the menu: where there is no place for the numbers of the fingers their switch says so, and can still be turned', async () => {
    const line = () => page.locator('.part-menu [data-id="sw-fingers"] .mn-t > span').textContent();
    const ABOUT = '1 is the thumb, 5 the little finger. A suggestion: yours may be better.';
    const NO_ROOM = 'There is no room for them here.';
    // Sheet music leaves no keyboard on most phones, and then the numbers are on the sheet. On the smallest it has no room for them.
    for (const [size, said] of [[[320, 568], NO_ROOM], [[390, 664], ABOUT], [[740, 360], ABOUT], [[1280, 720], ABOUT]]) {
      await open('pages:menu-staff-no-keys', size);
      assert.equal(await line(), said, size.join('x'));
      assert.deepEqual(await tap('.part-menu [data-id="sw-fingers"]'), [{ type: 'set', key: 'fingers', value: false }], size.join('x'));
      await page.evaluate(() => {
        const { model, show } = window.fixture;
        show({ ...model, settings: { ...model.settings, fingers: false } });
      });
      assert.equal(await line(), ABOUT, `switched off it says what they are, ${size.join('x')}`);
    }
    for (const size of CHECK_SIZES) {
      await open('menu', size);
      assert.equal(await line(), ABOUT, `by the names of the notes there is a keyboard, ${size.join('x')}`);
    }
    await open('pages:menu-no-fingers');
    assert.equal(await line(), 'This song is too long for them.');
  });

  test('the menu: both rows that say how the notes are shown are in sight where it opens, and something of the next one', async () => {
    // In the smallest windows of a phone the first of them, and something of the second: that there is more is seen there as well.
    const SEEN = { '320x568': 1, '375x553': 1, '360x640': 2, '375x667': 2, '390x664': 2, '390x700': 2, '412x732': 2, '1280x720': 2 };
    for (const name of ['menu', 'pages:menu-start', 'pages:menu-staff', 'pages:menu-solfege']) {
      await open(name);
      const faux = await page.evaluate(() => document.documentElement.classList.contains('faux'));
      for (const [size, whole] of Object.entries(SEEN)) {
        await resize(...size.split('x').map(Number));
        // As the labels are drawn here, and at their full size, as on a device that has a condensed face.
        for (const full of [false, true]) {
          await page.evaluate((on) => document.documentElement.classList.toggle('faux', on), faux && !full);
          const [notes, ...rows] = Object.values(await places(
            '.part-menu [data-slot="notes"] .mn-h', '.part-menu [data-id="score-staff"]', '.part-menu [data-id="names-solfege"]',
            '.part-menu [data-id="sw-chordNames"]',
          ));
          const edge = Number(size.split('x')[1]);
          const where = `${name} ${size}${full ? ', full labels' : ''}: ${JSON.stringify(rows)}`;
          assert.ok(notes.bottom <= rows[0].top + 4.1, `the letters of the heading keep clear of the row under it, ${where}`);
          assert.ok(rows[whole - 1].bottom <= edge && rows[whole].top <= edge - 12, where);
          assert.ok(rows.every((row) => row.bottom - row.top >= 64), `a hand can hit them, ${where}`);
        }
      }
    }
  });

  test('the menu: the control that was pressed stays where it is, whatever changes above it; a new opening starts at the top', async () => {
    await open('menu', [390, 664]);
    // Every answer of the app changes blocks above the control pressed: a note comes or goes, the sections change.
    const answers = {
      'hands-left': { settings: { hands: 'left' }, menu: { noHand: 'right' } },
      'transpose-more': { settings: { transpose: 1, mode: 'along' }, warnings: 2 },
      'input-keys': { settings: { input: 'keys', mode: 'follow' }, warnings: 0 },
      'theme-light': { settings: { mode: 'along' }, warnings: 1 },
      check: { menu: { noHand: '' } },
      'sw-fingers': { settings: { fingers: false }, menu: { replay: 84 } }, // the pass has just been written down
      'sw-replay': { settings: { replay: false }, menu: { replay: 0 }, more: { recording: 'off' } }, // what was in memory is gone
    };
    for (const [id, answer] of Object.entries(answers)) {
      const moved = await page.evaluate(([used, { settings = {}, menu = {}, warnings = 0, more = {} }]) => {
        const fx = window.fixture;
        const find = () => document.querySelector(`.part-menu [data-id="${used}"]`);
        const body = document.querySelector('.part-menu .mn-body');
        const place = () => find().getBoundingClientRect().top;
        find().scrollIntoView({ block: 'center' });
        find().click();
        find().focus();
        const before_ = { top: place(), height: body.scrollHeight };
        const words = 'Your browser is filtering the microphone for speech. Held notes may fade and be missed.';
        const input = { ...fx.model.input, warnings: Array.from({ length: warnings }, () => ({ code: 'processing-on', message: words })) };
        fx.show({ ...fx.model, ...more, input, settings: { ...fx.model.settings, ...settings }, menu: { ...fx.model.menu, ...menu } });
        return { by: Math.abs(place() - before_.top), grew: body.scrollHeight - before_.height, focus: document.activeElement === find() };
      }, [id, answer]);
      assert.ok(moved.by < 1 && moved.focus, `${id}: ${JSON.stringify(moved)}`);
      assert.notEqual(moved.grew, 0, `${id}: nothing changed its height, so nothing was tried`);
    }
    // Closed in the middle and opened again: at the top.
    const again = await page.evaluate(() => {
      const fx = window.fixture;
      const { menu } = fx.model;
      const at = document.querySelector('.part-menu .mn-body').scrollTop;
      fx.show({ ...fx.model, menu: null });
      fx.show({ ...fx.model, menu });
      return [at > 100, document.querySelector('.part-menu .mn-body').scrollTop];
    });
    assert.deepEqual(again, [true, 0]);
  });

  test('the menu: other names change under it at once, and leave the menu, its place and the focus alone', async () => {
    // The chord it names is the first of the song that is more than a letter. (The 7 of a D flat seventh leaves its flat more room
    // than the m of a minor chord, which begins further left: that one is looked at too.)
    for (const [name, size, minor] of [
      ['menu', [390, 664]], ['menu', [390, 664], 'Ebm'], ['pages:menu-start', [1024, 768]], ['pages:menu-start', [1024, 768], 'Ebm'],
      ['pages:menu-keys', [1440, 900]], ['pages:menu-keys', [1440, 900], 'Ebm'],
    ]) {
      await open(name, size);
      const seen = await page.evaluate((chord) => {
        const fx = window.fixture;
        const { chart } = fx.model;
        if (chord) fx.show({ ...fx.model, chart: { ...chart, steps: chart.steps.map((step) => ({ ...step, chord })) } });
        const root = document.querySelector('.part-menu');
        const body = root.querySelector('.mn-body');
        const find = (id) => root.querySelector(`[data-id="${id}"]`);
        // The space between the sign of the chord and the letter after it, in em.
        const apart = (line) => {
          const letter = document.createRange();
          letter.selectNodeContents(line.querySelector('.nb').lastChild);
          const space = letter.getBoundingClientRect().left - line.querySelector('.fl').getBoundingClientRect().right;
          return space / parseFloat(getComputedStyle(line).fontSize);
        };
        const read = () => ({
          pressed: [...root.querySelectorAll('[data-set="names"][aria-pressed="true"]')].map((el) => el.dataset.value).join(),
          chord: find('sw-chordNames').querySelector('.mn-t > span').textContent,
          apart: apart(find('sw-chordNames').querySelector('.mn-t > span')),
          letters: (root.querySelector('.mn-letters') || { textContent: '' }).textContent,
        });
        for (const el of root.querySelectorAll('*')) el.stays = true;
        find('names-solfege').scrollIntoView({ block: 'center' });
        const before_ = { ...read(), top: find('names-solfege').getBoundingClientRect().top, scroll: body.scrollTop };
        find('names-solfege').focus();
        find('names-solfege').click();
        const after_ = { ...read(), top: find('names-solfege').getBoundingClientRect().top, scroll: body.scrollTop };
        const fresh = [...root.querySelectorAll('*')].filter((el) => !el.stays).map((el) => el.closest('[data-slot]').dataset.slot);
        return {
          before: before_, after: after_, open: !document.querySelector('.view-menu').hidden, focus: document.activeElement.dataset.id,
          fresh: [...new Set(fresh)],
        };
      }, minor);
      const { before: was, after: is } = seen;
      assert.deepEqual([was.pressed, is.pressed], ['letters', 'solfege'], name);
      assert.match(was.chord, minor ? /such as E.*m\.$/ : /such as D.*7\.$/);
      assert.match(is.chord, minor ? /such as Mi.*m\.$/ : /such as Re.*7\.$/);
      assert.ok(Math.min(was.apart, is.apart) > 0.06, `${name}: the flat runs into what follows: ${was.apart} and ${is.apart} em`);
      assert.deepEqual([is.top, is.scroll, seen.open, seen.focus], [was.top, was.scroll, true, 'names-solfege'], name);
      // The letter rows are told by the keys they play: that place changes its names too.
      const keys = name.endsWith('menu-keys');
      assert.deepEqual(seen.fresh, keys ? ['notes', 'input'] : ['notes'], name);
      if (keys) assert.ok(/middle C\b/.test(was.letters) && /middle Do\b/.test(is.letters) && !/middle C\b/.test(is.letters), is.letters);
    }
  });

  test('the menu and the keyboard: Close first, Tab stays inside, a control that is redrawn keeps the focus', async () => {
    await open('summary');
    const focused = () => page.evaluate(() => document.activeElement.dataset.id);
    // The view knows the keyboard by its Tab key: the first stops on the summary are those of its band.
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'songs');
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'menu');
    await page.keyboard.press('Enter');
    assert.equal(await focused(), 'close', 'opened from the keyboard, the menu starts at Close');
    await page.keyboard.press('Shift+Tab');
    assert.equal(
      await page.evaluate(
        () => document.querySelector('.part-menu').contains(document.activeElement) && document.activeElement.dataset.id !== 'close',
      ),
      true, 'Shift+Tab goes to the last control of the menu',
    );
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'close');
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'songs');
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'mode-follow');
    // The control under the keyboard is written again (its block changed): the same control has the focus after it.
    await page.keyboard.press('Tab');
    assert.equal(await focused(), 'mode-along');
    await page.evaluate(() => {
      const fx = window.fixture;
      window.heldBefore = document.activeElement;
      fx.show({ ...fx.model, settings: { ...fx.model.settings, mode: 'along' } });
    });
    const after_ = await page.evaluate(() => ({
      id: document.activeElement.dataset.id, pressed: document.activeElement.getAttribute('aria-pressed'),
      same: document.activeElement === window.heldBefore,
    }));
    assert.deepEqual(after_, { id: 'mode-along', pressed: 'true', same: false });
    // Escape is the view's: it sends the action, and the focus goes back to the button that opened the menu.
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.querySelector('.view-menu').hidden), true);
    assert.equal(await focused(), 'menu', 'the focus is back on Menu');
  });

  test('the pages and the keyboard: every control can be reached and pressed, and one that is redrawn keeps the focus', async () => {
    await open('soundcheck-finished');
    // Tab from the top: what scrolls, then the controls in the order they are read.
    const order = [];
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('Tab');
      order.push(await page.evaluate(() => {
        const el = document.activeElement;
        return el.dataset.id || el.getAttribute('role') || el.tagName;
      }));
    }
    assert.deepEqual(order, ['region', 'sw-replay', 'pick-mic', 'again', 'main']);
    await clear();
    await page.keyboard.press('Enter');
    assert.deepEqual(await actions(), [{ type: 'soundcheck-done' }]);
    await open('empty');
    const first = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab');
      first.push(await page.evaluate(() => document.activeElement.dataset.id || document.activeElement.getAttribute('role')));
    }
    assert.deepEqual(first, ['menu', 'region', 'main'], 'the first page has the menu and its one button');
    await open('soundcheck-finished');
    await page.locator('.part-pages [data-id="main"]').focus();
    // The footer is written again while "Start playing" has the focus.
    const kept = await page.evaluate(() => {
      const fx = window.fixture;
      const check = fx.model.soundcheck;
      const ids = [document.activeElement.dataset.id];
      const keys = check.keys.map((key, at) => ({ ...key, state: at ? 'todo' : 'now' }));
      fx.show({ ...fx.model, soundcheck: { ...check, keys, finished: false } });
      ids.push(document.activeElement.dataset.id);
      fx.show({ ...fx.model, soundcheck: check });
      return [...ids, document.activeElement.dataset.id];
    });
    assert.deepEqual(kept, ['main', 'main', 'main'], 'Skip takes the place of Start playing, and the focus with it');
    // The heading has the focus when a page comes up, and the band with it is written again for every key that is heard.
    await open('soundcheck');
    await page.keyboard.press('Tab');
    const heading = await page.evaluate(() => {
      const fx = window.fixture;
      const check = fx.model.soundcheck;
      document.querySelector('.part-pages h1').focus();
      const keys = check.keys.map((key, at) => ({ ...key, state: ['done', 'done', 'now', 'todo'][at] }));
      fx.show({ ...fx.model, soundcheck: { ...check, keys } });
      const at = document.activeElement;
      const { outlineStyle, boxShadow } = getComputedStyle(at);
      return { at: at.tagName, band: at.parentElement.textContent, ring: [outlineStyle, boxShadow] };
    });
    assert.deepEqual(
      [heading.at, heading.ring], ['H1', ['none', 'none']], 'the focus is on the heading, which is no control and has no ring',
    );
    assert.match(heading.band, /2 of 4/);
    // What scrolls is scrolled by the keyboard.
    await open('summary-end-of-song', [390, 664]);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('role')), 'region');
    await page.keyboard.press('PageDown');
    await page.waitForFunction(() => document.activeElement.scrollTop > 100, null, { timeout: 5000 });
  });

  test('the ring of the keyboard shows on every control: a line of 2 px round it changes by 3 to 1, clear of the footer', async () => {
    // How many px differ by 3 to 1 or more between two pictures of one place.
    const changed = (pictures) => page.evaluate(async (list) => {
      const [a, b] = await Promise.all(list.map(async (data) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }));
        const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, image.width, image.height).data;
      }));
      const light = (data, i) => [0.2126, 0.7152, 0.0722].reduce((sum, share, k) => {
        const v = data[i + k] / 255;
        return sum + share * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      }, 0.05);
      let count = 0;
      for (let i = 0; i < a.length; i += 4) {
        const pair = [light(a, i), light(b, i)];
        if (Math.max(...pair) / Math.min(...pair) >= 3) count += 1;
      }
      return count;
    }, pictures.map((picture) => picture.toString('base64')));
    const shown = [
      ['empty', 'light'], ['empty', 'dark', [740, 360]], ['start', 'light'], ['pages:start-staff', 'light', [844, 390]],
      ['pages:soundcheck-loud', 'light'],
      ['pages:soundcheck-solfege', 'light', [844, 390]],
      ['pages:soundcheck-solfege', 'dark', [844, 390]], ['pages:summary-mixed', 'light'], ['pages:summary-mixed', 'dark'],
      ['pages:trouble-claude-first', 'light'], ['pages:trouble-claude-elsewhere', 'dark'],
      ['menu', 'light'], ['songs:edit', 'light'], ['songs:delete', 'dark'],
    ];
    for (const [name, theme, size = [390, 844]] of shown) {
      await open(name, size, theme);
      await page.keyboard.press('Tab');
      const root = name === 'menu' ? '.part-menu' : name.startsWith('songs:') ? '.part-songs' : '.part-pages';
      const controls = await page.$$(`${root} :is(button, select, input, a[href], [tabindex="0"])`);
      assert.ok(controls.length >= 3, name);
      for (const control of controls) {
        // Brought into sight by the browser itself, as with Tab. (The field of the file is not seen: its row is.)
        const at = await control.evaluate((el) => {
          el.focus();
          const box = (el.matches('.vh') ? el.closest('label') : el).getBoundingClientRect();
          const foot = el.closest('.pg-main') && document.querySelector('.pg-foot').getBoundingClientRect().top;
          const label = `${el.className} ${el.getAttribute('aria-label') || el.textContent}`.slice(0, 60);
          el.blur();
          return {
            label,
            clear: !foot || el.matches('[tabindex="0"]') || box.bottom + 7 <= foot,
            round: 2 * (box.width + box.height),
            clip: { x: Math.max(0, box.left - 8), y: Math.max(0, box.top - 8), width: box.width + 16, height: box.height + 16 },
          };
        });
        const pictures = [await page.screenshot({ clip: at.clip })];
        await control.focus();
        pictures.push(await page.screenshot({ clip: at.clip }));
        const line = await changed(pictures) / at.round;
        assert.ok(line >= 1.8, `${name} ${theme}, ${at.label}: a ring of ${line.toFixed(1)} px`);
        assert.ok(at.clear, `${name}, ${at.label}: the ring is cut off by the footer`);
      }
    }
  });

  test('nothing is written again that did not change; a sound changes classes only', async () => {
    for (const name of [
      'empty', 'pages:empty-errors', 'start', 'pages:start-staff', 'soundcheck', 'trouble-no-microphone', 'summary', 'menu',
      'pages:menu-keys', 'songs:mixed', 'songs:edit',
    ]) {
      await open(name, [1024, 768]);
      const counted = await page.evaluate(() => {
        const fx = window.fixture;
        const roots = [...document.querySelectorAll('.part-pages, .part-menu')];
        const records = [];
        const own = (record) =>
          !(roots.includes(record.target) && record.type === 'attributes' && !/^(class|data-)/.test(record.attributeName));
        const observer = new MutationObserver((list) => records.push(...list.filter(own)));
        for (const root of roots) observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
        // The same Model again, as a new object (the controller renders after every event), and a copy of its parts.
        fx.view.render({ ...fx.model });
        fx.view.render({ ...fx.model, settings: { ...fx.model.settings }, input: { ...fx.model.input } });
        records.push(...observer.takeRecords().filter(own));
        const same = records.length;
        fx.view.heard({ level: -30, notes: [{ midi: 58, strength: 0.7 }] });
        fx.view.heard({ level: -12, notes: [{ midi: 60, strength: 0.7 }, { midi: 100, strength: 0.4 }] });
        fx.view.heard({ level: -90, notes: [] });
        records.push(...observer.takeRecords().filter(own));
        observer.disconnect();
        const heard = records.slice(same);
        const kinds = new Set(
          heard.map((record) => (record.target.closest('.part-keys') ? 'the keyboard' : `${record.type}:${record.attributeName}`)),
        );
        return { same, kinds: [...kinds].sort() };
      });
      assert.equal(counted.same, 0, `${name}: ${counted.same} changes for a Model that did not change`);
      // The lamps are the keyboard's, wherever a page has one.
      const lamps = ['the keyboard'];
      const wanted = { soundcheck: ['attributes:class', ...lamps], start: lamps, empty: lamps, 'pages:empty-errors': lamps }[name] || [];
      assert.deepEqual(counted.kinds, wanted, `${name}: what a sound changes`);
    }
  });

  test('the sound check follows what is heard: the ladder, its mark of the last strike, and the lamps', async () => {
    await open('soundcheck', [1024, 768]);
    const read = () => page.evaluate(() => ({
      ladder: [...document.querySelectorAll('.part-pages .ladder i')].map((el) => (el.classList.contains('on') ? '1' : '0')).join(''),
      lit: [...document.querySelectorAll('.part-pages .pg-board .lamp.on')].map((el) => Number(el.dataset.lamp)).sort((a, b) => a - b),
    }));
    const hear = (level, ...keys) =>
      page.evaluate((event) => window.fixture.view.heard(event), { level, notes: keys.map((midi) => ({ midi, strength: 0.6 })) });
    await hear(-20, 56, 60);
    assert.deepEqual(await read(), { ladder: '1111111110000', lit: [56, 60] });
    // It dies away, and the top of the strike stays: the word under the ladder is about that one.
    await hear(-34, 56);
    assert.deepEqual(await read(), { ladder: '1111111010000', lit: [56] });
    await hear(-58);
    assert.deepEqual(await read(), { ladder: '1100000010000', lit: [] });
    // A softer strike takes its place.
    await hear(-38, 44);
    assert.equal((await read()).ladder, '1111110000000');
    await hear(-100);
    assert.deepEqual(await read(), { ladder: '0000010000000', lit: [] });
    // The Model changes while a key still sounds: what is lit stays lit, and goes out with the sound or the microphone.
    const still = await page.evaluate(() => {
      const fx = window.fixture;
      const steps = () => document.querySelectorAll('.part-pages .ladder i.on').length;
      const lit = () =>
        [...document.querySelectorAll('.part-pages .pg-board .lamp.on')].map((el) => Number(el.dataset.lamp)).sort((a, b) => a - b);
      const body = document.querySelector('.part-pages .pg-body');
      const lamp = document.querySelector('.part-pages .pg-board [data-lamp="56"]');
      const out = [];
      const sound = { level: -20, notes: [{ midi: 56, strength: 0.6 }, { midi: 60, strength: 0.6 }] };
      fx.view.heard(sound);
      const { soundcheck, input } = fx.model;
      const next = { 56: 'done', 61: 'now' };
      fx.show({
        ...fx.model,
        soundcheck: { ...soundcheck, keys: soundcheck.keys.map((key) => ({ ...key, state: next[key.midi] || key.state, tries: 0 })) },
      });
      out.push([lit(), steps()]);
      fx.view.heard({ level: -100, notes: [] });
      out.push([lit(), steps()]);
      fx.view.heard(sound);
      fx.show({ ...fx.model, input: { ...input, status: 'recovering' } });
      out.push([lit(), steps()]);
      out.push(
        body === document.querySelector('.part-pages .pg-body')
          && lamp === document.querySelector('.part-pages .pg-board [data-lamp="56"]'),
      );
      return out;
    });
    // (One step stays: the top of the last strike.)
    assert.deepEqual(still, [[[56, 60], 9], [[], 1], [[], 1], true], 'and neither the page nor its keyboard is made anew');
    assert.deepEqual(mine(await page.evaluate(() => window.fixture.errors)), []);
  });

  test('a page keeps its place while it is on show, and a new page starts at its top', async () => {
    await open('summary-end-of-song', [390, 664]);
    const result = await page.evaluate(() => {
      const fx = window.fixture;
      const scroller = () => document.querySelector('.part-pages .pg-body');
      scroller().scrollTop = 900;
      const first = scroller();
      fx.view.render({ ...fx.model, notice: { id: 7, text: 'Saved.', short: 'Saved.' } });
      const kept = scroller().scrollTop;
      const same = first === scroller();
      fx.show({ ...fx.model, screen: 'empty', chart: null, summary: null, practice: null });
      return { kept, same, page: document.querySelector('.part-pages').dataset.page, top: scroller().scrollTop };
    });
    assert.deepEqual(result, { kept: 900, same: true, page: 'empty', top: 0 });
  });

  test('the sound check over, its result is in sight without a hand on the page; begun again, so are the keys', async () => {
    const show = (over) => page.evaluate((finished) => {
      const fx = window.fixture;
      const keys = fx.model.soundcheck.keys.map((key, i) => ({ ...key, state: finished ? 'done' : i ? 'todo' : 'now', tries: 0 }));
      const findings = [
        { label: 'Tuning', text: '18 cents flat. I have tuned my ear to it.' }, { label: 'Low notes', text: 'Low notes come through.' },
      ];
      fx.show({ ...fx.model, soundcheck: { ...fx.model.soundcheck, keys, findings: finished ? findings : [], finished } });
    }, over);
    for (const size of CHECK_SIZES) {
      const where = size.join('x');
      await open('pages:soundcheck-first', size);
      // Whoever has scrolled down to the microphone meets the result all the same.
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('.part-pages .pg-main, .part-pages .pg-body')) el.scrollTop = 200;
      });
      await show(true);
      assert.equal(await scrollTop(), 0, where);
      const at = await places('.part-pages .sc-now', '.part-pages .sc-report', '.part-pages .pg-foot');
      const foot = at['.part-pages .pg-foot'].top;
      assert.ok(at['.part-pages .sc-now'].top >= 0 && at['.part-pages .sc-report'].bottom <= foot + 0.5, `${where}: ${JSON.stringify(at)}`);
      await show(false);
      const board = await places('.part-pages .pg-board');
      assert.ok(board['.part-pages .pg-board'].bottom <= foot, `${where}: the keyboard is back`);
      assert.equal(await scrollTop(), 0, where);
    }
  });

  test('the parts by themselves: made on an empty element, they draw from the state alone and leave nothing behind', async () => {
    await open('summary');
    const result = await page.evaluate(async () => {
      const { createPages } = await import('../view-pages.js');
      const { createMenu } = await import('../view-menu.js');
      const fx = window.fixture;
      const sent = [];
      const out = {};
      // Inside the stage, so that the tokens and the sizes of the Layout reach them.
      const stage = document.querySelector('.view-stage');
      const pagesRoot = document.createElement('div');
      pagesRoot.className = 'view-screen part-pages';
      const menuRoot = document.createElement('div');
      menuRoot.className = 'part part-menu view-menu-sheet';
      stage.append(pagesRoot, menuRoot);
      const pages = createPages(pagesRoot, { onAction: (action) => sent.push(action) });
      const menu = createMenu(menuRoot, { onAction: (action) => sent.push(action) });
      out.empty = pagesRoot.childElementCount + menuRoot.childElementCount;
      const state = {
        model: { ...fx.model, menu: fx.tools.menu(fx.model.chart, fx.model.practice) }, layout: fx.layout, display: fx.display,
        letters: null, lack: '',
      };
      pages.heard({ level: -20, notes: [{ midi: 60, strength: 1 }] });
      pages.update(state);
      menu.update(state);
      out.page = pagesRoot.dataset.page;
      out.bars = pagesRoot.querySelectorAll('.mp-bar').length;
      out.sections = menuRoot.querySelectorAll('.mn-card').length;
      pagesRoot.querySelector('[data-act="again"]').click();
      menuRoot.querySelector('[data-id="sw-loop"]').click();
      // The menu is not drawn for a Model without one.
      menu.update({ ...state, model: { ...state.model, menu: null } });
      out.keptWithoutMenu = menuRoot.querySelectorAll('.mn-card').length;
      pages.update({ ...state, model: { ...state.model, screen: 'loading', chart: null }, display: null });
      out.loading = pagesRoot.textContent.includes('Loading your songs.');
      out.styles = [pagesRoot.getAttribute('style'), menuRoot.getAttribute('style')];
      pages.destroy();
      menu.destroy();
      out.left = {
        children: pagesRoot.childElementCount + menuRoot.childElementCount,
        classes: [pagesRoot.className, menuRoot.className],
        data: [Object.keys(pagesRoot.dataset), Object.keys(menuRoot.dataset)],
      };
      // After destroy() a tap on the root reaches nobody.
      const before_ = sent.length;
      pagesRoot.innerHTML = '<button type="button" data-act="again"></button>';
      pagesRoot.firstChild.click();
      menuRoot.innerHTML = '<button type="button" data-set="loop" data-value="true"></button>';
      menuRoot.firstChild.click();
      out.afterDestroy = sent.length - before_;
      pagesRoot.remove();
      menuRoot.remove();
      out.sent = sent;
      return out;
    });
    assert.equal(result.empty, 0, 'nothing is drawn before the first update');
    assert.equal(result.page, 'summary');
    assert.equal(result.bars, given.summary.model.summary.bars.length);
    assert.equal(result.sections, given.summary.model.chart.sections.length);
    assert.deepEqual(result.sent, [{ type: 'again' }, { type: 'set', key: 'loop', value: true }]);
    assert.equal(result.keptWithoutMenu, result.sections, 'an update without a menu changes nothing');
    assert.equal(result.loading, true);
    assert.deepEqual(result.styles, [null, null], 'the roots get no inline style');
    assert.deepEqual(result.left, { children: 0, classes: ['view-screen part-pages', 'part part-menu view-menu-sheet'], data: [[], []] });
    assert.equal(result.afterDestroy, 0);
    assert.deepEqual(mine(await page.evaluate(() => window.fixture.errors)), []);
  });

  test('the theme and the system: dark tokens, no motion, and with forced colours what is chosen still shows', async () => {
    await open('pages:menu-along', [1440, 900], 'dark');
    const fills = () =>
      page.evaluate(() =>
        ['.mn', '[data-id="mode-along"]', '[data-id="mode-follow"]', '[data-id="sw-loop"]', '[data-id="sw-clicks"]'].map(
          (selector) => getComputedStyle(document.querySelector(`.part-menu ${selector}`)).backgroundColor,
        ),
      );
    const [ground, on, off] = await fills();
    assert.deepEqual([ground, on], ['rgb(13, 17, 22)', 'rgb(244, 242, 232)']);
    assert.notEqual(off, on);
    await page.emulateMedia({ forcedColors: 'active' });
    const forced = await fills();
    assert.equal(forced[1], forced[3], 'a chosen row and a switch that is on look alike');
    assert.notEqual(forced[1], forced[2], 'the chosen row differs from the one that is not');
    assert.notEqual(forced[3], forced[4], 'and so does the switch');
    const fillOf = (...selectors) =>
      page.evaluate((all) => all.map((selector) => getComputedStyle(document.querySelector(selector)).backgroundColor), selectors);
    assert.equal((await fillOf('.part-menu .mn-meter i'))[0], forced[1], 'the meter of a section');
    // Of the names the pair in force is filled, on the start page and in the band of the sound check.
    for (const name of ['start', 'soundcheck']) {
      await open(name, [1024, 768]);
      const [chosen, not] = await fillOf('.part-pages [data-value="letters"]', '.part-pages [data-value="solfege"]');
      assert.ok(chosen === forced[1] && not !== chosen, `${name}: ${chosen} and ${not}`);
    }
    const [isOn] = await fillOf('.part-pages .sc-rec .btn');
    assert.equal(isOn, forced[1], 'the switch of the sound check, on');
    await open('soundcheck');
    const [lit, unlit, word, other] = await fillOf('.ladder i.on', '.ladder i:not(.on)', '.zone.on .lbl', '.zone:not(.on) .lbl');
    assert.deepEqual([lit, word], [forced[1], forced[1]], 'the level and the word for it');
    assert.ok(unlit !== lit && other !== word);
    // The plate which the browser puts behind a numeral leaves the caption under it whole.
    await open('pages:summary-mixed', [1024, 768]);
    const caption = page.locator('.part-pages .tc .c').first();
    const seen = await caption.screenshot();
    await page.addStyleTag({ content: '.part-pages .tc .n { visibility: hidden; }' });
    assert.ok(seen.equals(await caption.screenshot()), 'a caption is covered in part');
    await page.emulateMedia({ forcedColors: null, reducedMotion: 'reduce' });
    await open('soundcheck');
    const still = await page.evaluate(() => [...document.querySelectorAll('.part-pages *')].filter((el) => {
      const style = getComputedStyle(el);
      return style.animationName !== 'none' || parseFloat(style.transitionDuration) > 0;
    }).length);
    assert.equal(still, 0, 'nothing of the pages moves');
    await page.emulateMedia({ reducedMotion: null });
  });

  // ---------------------------------------------------------------- index.html

  // Opens the page itself in a tab of its own. `held` are the files that are on their way until release() is called;
  // `lost` maps the name of a file to what comes in its place until found() is.
  async function load({ held = null, lost = {}, clock = false, ...options } = {}) {
    const tab = await browser.newPage({ viewport: { width: 390, height: 844 }, ...options });
    await tab.addInitScript(withoutWorker);
    const waiting = [];
    let holding = Boolean(held);
    if (held) await tab.route(held, (route) => (holding ? waiting.push(route) : route.continue()));
    let losing = true;
    for (const [file, reply] of Object.entries(lost)) {
      await tab.route(`**/${file}`, (route) => (losing ? route.fulfill(reply) : route.continue()));
    }
    if (clock) await tab.clock.install();
    await tab.goto(`${server.url}/`, { waitUntil: 'commit' });
    return {
      tab,
      words: async () => (await tab.locator('body').innerText()).replace(/\s+/g, ' ').trim(),
      started: () =>
        tab.waitForFunction(
          () => document.querySelector('#app[data-screen="empty"]') && !document.querySelector('#boot').getClientRects().length,
        ),
      async release() {
        holding = false;
        await Promise.all(waiting.map((route) => route.continue()));
      },
      found() {
        losing = false;
      },
    };
  }
  const NOT_LOADED =
    'The page has not loaded completely. Check the connection, then reload the page. If that does not help, try another browser. Reload';

  test('index.html: its words are painted before any other file has come, and are gone when the app draws', async () => {
    const { tab, words, started, release } = await load({ held: /\.(?:css|js)$/ });
    await tab.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0);
    assert.equal(await words(), 'Loading the page.');
    await release();
    await started();
    assert.doesNotMatch(await words(), /Loading the page|has not loaded/);
    await tab.close();
  });

  test('index.html: a file that does not come or an app that does not start is said, with a button that loads the page again', async () => {
    const script = (body) => ({ contentType: 'text/javascript', body });
    const missing = { status: 503, body: 'x' };
    for (const [file, reply] of [
      ['main.js', missing], ['theory.js', missing], ['view-strip.js', { status: 404, body: 'x' }], ['style.css', missing],
      ['view-keys.css', missing],
      // An old copy of a module beside new ones; a browser the app cannot start in.
      ['words.js', script('export {};')],
      ['view.js', script('export function createView(root) { root.textContent = "half"; throw new Error("no"); }')],
    ]) {
      const { tab, words, started, found } = await load({ lost: { [file]: reply } });
      await tab.getByRole('alert').waitFor();
      assert.equal(await words(), NOT_LOADED, file);
      found();
      await tab.getByRole('button', { name: 'Reload' }).click();
      await started();
      await tab.close();
    }
  });

  test('index.html: what it says of a failure fits every window, and the button is as large as the others', async () => {
    const { tab } = await load({ lost: { 'main.js': { status: 503, body: 'x' } } });
    await tab.getByRole('alert').waitFor();
    for (const [width, height] of [...CHECK_SIZES, [320, 568]]) {
      await tab.setViewportSize({ width, height });
      const at = await tab.evaluate(() => {
        const boot = document.querySelector('#boot');
        const [box, button] = [boot, boot.querySelector('button')].map((el) => el.getBoundingClientRect());
        return {
          inside: box.top > 0 && box.bottom <= innerHeight && box.right <= innerWidth, cut: boot.scrollHeight > boot.clientHeight,
          tall: button.height >= 64,
        };
      });
      assert.deepEqual(at, { inside: true, cut: false, tall: true }, `${width}x${height}`);
    }
    await tab.close();
  });

  test('index.html: after 15 s without the app it says so, and the app may still come', async () => {
    const { tab, words, started, release } = await load({ held: '**/main.js', clock: true });
    await tab.locator('#boot').waitFor();
    await tab.clock.runFor(14000);
    assert.equal(await words(), 'Loading the page.');
    await tab.clock.runFor(1500);
    assert.equal(await words(), NOT_LOADED);
    await tab.clock.resume();
    await release();
    await started();
    await tab.close();
  });

  test('index.html: without JavaScript it says what it needs, and does not go on loading', async () => {
    const { tab, words } = await load({ javaScriptEnabled: false });
    await tab.locator('noscript p').waitFor();
    assert.equal(await words(), 'This page listens to your piano and shows the keys to play. It needs JavaScript to do that.');
    await tab.close();
  });
});
