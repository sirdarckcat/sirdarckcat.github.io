// The pages (view-pages.js) and the menu (view-menu.js).
//
// First what is pure, in Node: how wide a label is reckoned to be, which wording a footer takes, what the start
// page offers, the ladder of the sound check, the counts and the marked part of a summary, the numbers and
// words of the menu. Then both parts in a real browser (Chromium through Playwright), on the fixture page
// tests/views.html: every fixture of a page or of the menu (those of tests/fixtures/models.js and those of
// tests/fixtures/models-pages.js) at the eight sizes of ui-build.md section 5 and in both themes, looked at by
// the checks of that section: no script errors, no request outside the page's own files, nothing outside its
// rectangle or over a neighbour, every control a real one of 48 px or more, contrast from computed colours,
// and what is marked exactly what the fixture says. Last, what the parts do when they are used: the actions
// they send, the focus they keep, and that nothing is written again that did not change.
//
// Run with: node --test piano/tests/view-pages.test.mjs
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { whiteIndex } from '../view-data.js';
import { ICONS, STATUS_ICON } from '../view-glyphs.js';
import { layoutFor } from '../view-layout.js';
import {
  advanceWords, canCheck, fromMiddleC, inputWords, leadOf as menuLeadOf, lettersWords, STEPPERS, stepValue, tempoWords, transposeWords,
} from '../view-menu.js';
import {
  bandPlan, barWords, captionEm, checkPlan, checkWindow, chordsHtml, fitLabel, footerPlan, LADDER, labelEm, ladderLit, leadOf, pageOf, partPlan, startPlan,
  summaryPlan, tallyOf, tallyPlan, troubleHeading, waysPlan, whereIsKey, wrapLabel,
} from '../view-pages.js';
import { fixtures as givenFixtures, fixtureTools, MIC_ERROR_CODES } from './fixtures/models.js';
import { fixtures as ownFixtures, PAGES_FIXTURE_NAMES } from './fixtures/models-pages.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The sizes of ui-build.md section 5.
const SIZES = [[360, 640], [390, 664], [390, 844], [844, 390], [640, 360], [768, 1024], [1024, 768], [1440, 900]];
const THEMES = ['light', 'dark'];

// ------------------------------------------------------------------------------------------ the fixtures

// Built here as the fixture page builds them, so that what the browser shows can be held against the Model.
const tools = fixtureTools(JSON.parse(readFileSync(path.join(pianoDir, 'songs', 'where-is-my-husband.json'), 'utf8')));
const given = givenFixtures(tools);
const own = ownFixtures(tools);
const isMine = (fixture) => Boolean(fixture.model) && (fixture.model.screen !== 'practice' || fixture.model.menu !== null);
/** Every fixture that shows a page or the menu: name (as the fixture page takes it) -> fixture. */
const FIXTURES = new Map([
  ...Object.entries(given).filter(([, fixture]) => isMine(fixture)),
  ...Object.entries(own).map(([name, fixture]) => [`pages:${name}`, fixture]),
]);
const layoutAt = (width, height, model = given.start.model) => layoutFor(width, height, { screenKeys: model.input.source === 'keys' });

// ====================================================================================== pure: view-pages.js

test('the fixtures of this part: every one is a page or the menu, and the names are the ones listed', () => {
  assert.deepEqual(Object.keys(own), [...PAGES_FIXTURE_NAMES]);
  for (const [name, fixture] of Object.entries(own)) assert.ok(isMine(fixture), `${name} shows neither a page nor the menu`);
  for (const screen of ['start', 'soundcheck', 'trouble', 'summary', 'failed', 'loading']) {
    assert.ok([...FIXTURES.values()].some((fixture) => fixture.model.screen === screen), `no fixture for the ${screen} page`);
  }
  assert.ok(FIXTURES.size >= 45, `only ${FIXTURES.size} fixtures`);
});

test('labelEm: an upper estimate of the width of a label, in em', () => {
  assert.equal(labelEm(''), 0);
  assert.equal(labelEm('again'), labelEm('AGAIN'), 'small letters count as their capitals');
  assert.ok(labelEm('I') < labelEm('M') && labelEm('M') < labelEm('W'));
  assert.ok(Math.abs(labelEm('11') - 2 * labelEm('1')) < 1e-9, 'the width of a text is the sum of its letters');
  // Measured in the browser where the fallback face is used: 10.45 em and 11.94 em. The estimate is never under it.
  assert.ok(labelEm('WHERE IS MY HUSBAND!') >= 10.45 && labelEm('WHERE IS MY HUSBAND!') < 10.45 * 1.12);
  assert.ok(labelEm('TURN ON THE MICROPHONE') >= 11.94 && labelEm('TURN ON THE MICROPHONE') < 11.94 * 1.12);
  assert.ok(labelEm('\u00e9\u4e2d') >= 1.4, 'a glyph the table does not know is taken to be wide');
});

test('fitLabel: the size liked when the text fits, the largest that fits otherwise, never under the least', () => {
  assert.equal(fitLabel('Again', 400, 32), 32);
  const tight = fitLabel('Turn on the microphone', 300, 32);
  assert.ok(tight < 32 && tight >= 22);
  assert.ok(labelEm('Turn on the microphone') * tight <= 300, 'it fits at the size given');
  assert.ok(labelEm('Turn on the microphone') * (tight + 1) > 300, 'and would not one px larger');
  assert.equal(fitLabel('A title far too long to fit in any band whatever is done to it', 200, 40), 22);
  assert.equal(fitLabel('Too long for this', 20, 18, 22), 18, 'a size liked under the least is kept');
  assert.equal(fitLabel('', 10, 30), 30);
});

test('wrapLabel: a long heading in lines that fit, three at most', () => {
  assert.deepEqual(wrapLabel('WHERE IS MY HUSBAND!', 358, 42), ['WHERE IS MY', 'HUSBAND!']);
  assert.deepEqual(wrapLabel('WHERE IS MY HUSBAND!', 1000, 42), ['WHERE IS MY HUSBAND!']);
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
  assert.deepEqual(wrapLabel('Supercalifragilistic piece', 100, 40), ['Supercalifragilistic', 'piece'], 'a word too long for a line stands alone');
});

test('footerPlan: one line, the fullest wording that fits, the lesser button shortened first', () => {
  const again = { forms: [{ text: 'Check again', icon: 'again' }, { text: 'Check again' }, { text: 'Again', icon: 'again' }, { text: 'Again' }, { icon: 'again' }] };
  const start = { forms: [{ text: 'Start playing', icon: 'next' }, { text: 'Start playing' }, { text: 'Start', icon: 'next' }, { text: 'Start' }], main: true };

  const wide = footerPlan([again, start], 1360, 35);
  assert.deepEqual(wide, { size: 35, forms: [{ text: 'Check again', icon: 'again' }, { text: 'Start playing', icon: 'next' }], fits: true });

  const phone = footerPlan([again, start], 328, 31);
  assert.equal(phone.fits, true);
  assert.ok(phone.size >= 22 && phone.size <= 31, `size ${phone.size}`);
  assert.equal(phone.forms.length, 2);
  // What it chose fits: the labels at that size, the marks, the padding and the gap.
  const used = phone.forms.reduce((sum, form) => sum + (form.text ? 34 + (form.icon ? 38 : 0) + labelEm(form.text) * phone.size : 64), 10);
  assert.ok(used <= 328 + 0.5, `${used} px in 328`);
  assert.deepEqual(phone.forms, [{ text: '', icon: 'again' }, { text: 'Start playing', icon: 'next' }], 'the main button keeps its words and its mark; the other is its mark alone');
  // With a little more room the other button gets a word back before the main one would lose anything.
  assert.deepEqual(footerPlan([again, start], 358, 32).forms, [{ text: 'Again', icon: '' }, { text: 'Start playing', icon: 'next' }]);

  // The main button keeps its words when dropping the other's would do.
  const one = footerPlan([{ forms: [{ text: 'Again', icon: 'again' }, { icon: 'again' }] }, { forms: [{ text: 'Next: Pre-Chorus 1', icon: 'next' }, { text: 'Next: Pre-Chorus 1' }, { text: 'Next' }], main: true }], 358, 32);
  assert.equal(one.forms[1].text, 'Next: Pre-Chorus 1');
  assert.equal(one.forms[0].text, '', 'the lesser button is its mark alone');
  assert.equal(one.forms[0].icon, 'again');

  // A single button is set as large as liked when it fits, and smaller when it does not.
  assert.equal(footerPlan([{ forms: [{ text: 'Skip the check' }, { text: 'Skip' }], main: true }], 328, 31).size, 31);
  const big = footerPlan([{ forms: [{ text: 'Turn on the microphone', icon: 'mic' }, { text: 'Turn on the microphone' }], main: true }], 328, 31);
  assert.equal(big.fits, true);
  assert.equal(big.forms[0].text, 'Turn on the microphone', 'the wording of the big button holds at 360 px');
  assert.ok(labelEm('Turn on the microphone') * big.size + 34 + (big.forms[0].icon ? 38 : 0) <= 328.5);

  // Nothing fits: it says so, and gives the least size with the shortest wording.
  const none = footerPlan([{ forms: [{ text: 'A label that cannot fit a narrow place at all' }], main: true }], 120, 31);
  assert.deepEqual([none.fits, none.size], [false, 22]);
});

test('bandPlan: the heading at its size, a second label only where there is room, Menu with its word from 600 px', () => {
  const phone = layoutAt(390, 844);
  const desk = layoutAt(1440, 900);
  assert.deepEqual(bandPlan({ title: 'Sound check', sub: '1 of 4 heard' }, desk), { size: desk.page.head, sub: true, caption: false });
  assert.equal(bandPlan({ title: 'Sound check', sub: '1 of 4 heard' }, phone).sub, false, 'no room beside the heading on a phone');
  assert.equal(bandPlan({ title: 'Sound check', sub: '1 of 4 heard' }, phone).size, phone.page.head);
  assert.equal(bandPlan({ title: 'Piano practice', menu: true }, phone).caption, false);
  assert.equal(bandPlan({ title: 'Piano practice', menu: true }, desk).caption, true);
  const long = bandPlan({ title: 'Chorus one, the second time round with the long ending (take 2)', sub: '71 steps', menu: true }, phone);
  assert.deepEqual([long.size, long.sub], [22, false], 'a heading far too long is set at the least size and cut by the style sheet');
  const title = bandPlan({ title: 'WHERE IS MY HUSBAND!', sub: '923 steps', menu: true }, phone);
  assert.ok(title.size < phone.page.head && title.size >= 22 && !title.sub);
});

test('startPlan: the way in chosen last is the big button; a first visit gets the microphone and the long page', () => {
  const first = startPlan(given.start.model);
  assert.deepEqual(first, { main: 'mic', others: ['midi', 'keys', 'listen'], returning: false, setup: [], waiting: '' });

  const back = startPlan(given['start-returning'].model);
  assert.equal(back.main, 'midi');
  assert.deepEqual(back.others, ['mic', 'keys', 'listen']);
  assert.equal(back.returning, true);
  assert.deepEqual(back.setup, ['Verse 1 \u00b7 Bar 12', 'Right hand', 'Play along', '70%']);

  const noMidi = startPlan(own['start-no-midi'].model);
  assert.deepEqual([noMidi.main, noMidi.others], ['mic', ['keys', 'listen']], 'no MIDI keyboard where the browser has none');
  // The setting says MIDI, the browser has none: the microphone, not a button that cannot work.
  const lost = startPlan({ ...given['start-returning'].model, input: { source: 'none', status: 'off', midiAvailable: false } });
  assert.deepEqual([lost.main, lost.others, lost.returning], ['mic', ['keys', 'listen'], true]);

  const keys = startPlan(own['start-keys'].model);
  assert.deepEqual([keys.main, keys.others], ['keys', ['mic', 'midi', 'listen']]);
  assert.deepEqual(keys.setup, ['Pre-Chorus 1 \u00b7 Bar 21', 'Left hand', 'Play along', '55%', 'Down 3 semitones', 'Whole song', 'Loop']);

  // Who has been here before is for the controller to say: settings changed on a first visit take nothing away.
  const changed = startPlan(own['start-changed'].model);
  assert.equal(changed.returning, false);
  assert.deepEqual(changed.setup, ['Bridge \u00b7 Bar 60', 'Right hand', 'Follow']);
  const known = startPlan({ start: { returning: true, place: '' }, settings: {} });
  assert.deepEqual([known.returning, known.setup], [true, ['Both hands', 'Follow']]);
  // Whoever listened last: the big button starts an input, and that means Follow at no tempo of its own.
  assert.deepEqual(startPlan({ start: { returning: true, place: '' }, settings: { mode: 'listen', tempo: 0.5 } }).setup, ['Both hands', 'Follow']);

  assert.equal(startPlan(own['start-asking'].model).waiting, 'mic');
  assert.equal(startPlan({ settings: {}, input: { source: 'midi', status: 'starting', midiAvailable: false } }).waiting, '', 'not for an input that cannot be');
  // A Model with nothing in it is still a start page.
  assert.deepEqual(startPlan({}), { main: 'mic', others: ['keys', 'listen'], returning: false, setup: [], waiting: '' });
});

test('the ladder: thirteen steps of 5 dB whose zones are the sound check\'s own (quiet below -45 dBFS, loud above -10)', () => {
  assert.equal(LADDER.quiet + LADDER.good + LADDER.loud, LADDER.steps);
  assert.equal(LADDER.floor + LADDER.db * LADDER.quiet, -45, 'the last QUIET step ends where the check stops calling the level quiet');
  assert.equal(LADDER.floor + LADDER.db * (LADDER.quiet + LADDER.good), -10, 'the first LOUD step starts where the check calls it loud');
  assert.equal(LADDER.floor + LADDER.db * LADDER.steps, 0);
  assert.equal(ladderLit(-27), 8);
  assert.equal(ladderLit(-49), 4);
  assert.deepEqual([-200, -65, -64.9, -45, -44.9, -10, -9.9, -5, -4.9, 0, 6].map(ladderLit), [0, 0, 1, 4, 5, 11, 12, 12, 13, 13, 13]);
  assert.deepEqual([NaN, undefined, null, -Infinity].map(ladderLit), [0, 0, 0, 0]);
  // A level the check calls quiet never lights a GOOD step, one it calls good never a LOUD one, and the other way round.
  for (let level = -80; level <= 0; level += 0.5) {
    const lit = ladderLit(level);
    if (level < -45) assert.ok(lit <= LADDER.quiet, `${level} dB lights ${lit}`);
    else if (level > -10) assert.ok(lit > LADDER.quiet + LADDER.good, `${level} dB lights ${lit}`);
    else assert.ok(lit >= LADDER.quiet && lit <= LADDER.quiet + LADDER.good, `${level} dB lights ${lit}`);
  }
});

test('whereIsKey: counted from middle C', () => {
  assert.equal(whereIsKey(60, 'C'), 'middle C');
  assert.equal(whereIsKey(58, 'B\u266d'), 'the first B\u266d below middle C');
  assert.equal(whereIsKey(34, 'B\u266d'), 'the third B\u266d below middle C');
  assert.equal(whereIsKey(73, 'D\u266d'), 'the second D\u266d above middle C');
  assert.equal(whereIsKey(80, 'A\u266d'), 'the second A\u266d above middle C');
  assert.equal(whereIsKey(72, 'C'), 'the first C above middle C');
  assert.equal(whereIsKey(48, 'C'), 'the first C below middle C');
  assert.equal(whereIsKey(21, 'A'), 'the fourth A below middle C');
  assert.equal(whereIsKey(108, 'C'), 'the fourth C above middle C');
});

test('checkWindow: as many keys as are readable, the key asked for in the middle, never off the piano', () => {
  const keys = given.soundcheck.model.soundcheck.keys;
  const phone = checkWindow(keys, 358);
  assert.equal(phone.count, 16);
  assert.equal(phone.now, 58);
  assert.ok(358 / phone.count >= 20, 'a white key of 20 px or more');
  assert.ok(whiteIndex(58) >= phone.low && whiteIndex(58) < phone.low + phone.count, 'the key asked for is on the picture');
  assert.ok(Math.abs(whiteIndex(58) - (phone.low + phone.count / 2)) <= 1, 'in the middle');
  assert.equal(checkWindow(keys, 2000).count, 52, 'the whole piano at most');
  assert.equal(checkWindow(keys, 2000).low, 0);
  assert.equal(checkWindow(keys, 100).count, 12, 'twelve keys at least');
  // At the ends of the piano the stretch stops at the last key.
  const low = checkWindow([{ midi: 21, state: 'now' }], 358);
  assert.deepEqual([low.low, low.count], [0, 16]);
  const high = checkWindow([{ midi: 108, state: 'now' }], 358);
  assert.equal(high.low + high.count, 52);
  // Nothing asked for (the check is finished): from the lowest key up.
  const done = checkWindow(given['soundcheck-finished'].model.soundcheck.keys, 358);
  assert.equal(done.now, null);
  assert.ok(whiteIndex(34) >= done.low && whiteIndex(34) < done.low + done.count);
  assert.deepEqual(checkWindow([], 358), { low: whiteIndex(60) - 2, count: 16, now: null });
});

test('checkPlan: the picture stands beside the keys only in a low window that is wide', () => {
  assert.deepEqual(checkPlan(layoutAt(390, 844)), { split: false, picture: 358 });
  assert.deepEqual(checkPlan(layoutAt(844, 390)), { split: true, picture: 386 });
  assert.deepEqual(checkPlan(layoutAt(640, 360)), { split: true, picture: 284 });
  assert.equal(checkPlan(layoutAt(768, 1024)).split, false);
  assert.equal(checkPlan(layoutAt(768, 1024)).picture, 720);
  const desk = checkPlan(layoutAt(1440, 900));
  assert.equal(desk.split, false);
  assert.equal(desk.picture, Math.floor(1440 * 0.56) - 80, 'the left of two columns');
  assert.equal(checkPlan(layoutAt(2400, 1200)).picture, 780, '780 px at most');
});

test('leadOf: the first sentence apart from the rest', () => {
  assert.deepEqual(leadOf('18 cents flat. I have tuned my ear to it.'), ['18 cents flat.', 'I have tuned my ear to it.']);
  assert.deepEqual(leadOf('Low notes come through.'), ['Low notes come through.', '']);
  assert.deepEqual(leadOf('Heard? Not quite. Again.'), ['Heard?', 'Not quite. Again.']);
  assert.deepEqual(leadOf('A file that ends in .mid is wanted. Choose one.'), ['A file that ends in .mid is wanted.', 'Choose one.'], 'a full stop inside a word ends nothing');
  assert.deepEqual(leadOf(''), ['', '']);
  assert.deepEqual(leadOf(undefined), ['', '']);
  assert.deepEqual(menuLeadOf('That is not a MIDI file. Choose a file that ends in .mid or .midi.'), ['That is not a MIDI file.', 'Choose a file that ends in .mid or .midi.']);
});

test('troubleHeading: every error code of mic.js and of the MIDI keyboard has a heading of its own kind', () => {
  for (const code of MIC_ERROR_CODES) {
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
  assert.deepEqual(troubleHeading('constructor'), { title: 'Microphone trouble', icon: 'micoff', kind: 'mic' }, 'a code is never looked up beyond the list');
  // The longest heading fits the band of the narrowest phone beside its mark.
  const narrow = layoutAt(360, 640);
  for (const code of [...MIC_ERROR_CODES, 'midi-refused', 'midi-unsupported', 'midi-x']) {
    const { title } = troubleHeading(code);
    // Above the least size, so nothing of it is cut.
    assert.ok(bandPlan({ title, icon: true }, narrow).size > 22, `"${title}" is set at ${bandPlan({ title, icon: true }, narrow).size} px at 360 px`);
  }
});

test('tallyOf: the counts kept apart, and adding up to the steps', () => {
  const follow = given.summary.model.summary;
  assert.deepEqual(tallyOf(follow).map((cell) => [cell.key, cell.count, cell.icon]), [['confirmed', 66, 'tick'], ['unconfirmed', 2, 'ring'], ['moved', 3, 'skip']]);
  assert.deepEqual(tallyOf(follow).map((cell) => cell.lines.join(' ').trim()), ['Confirmed by ear', 'Not confirmed', 'Moved on by you']);

  // Screen keys and a MIDI keyboard are not heard by ear, and are never in doubt.
  const exact = tallyOf({ ...follow, unconfirmed: 0 }, false);
  assert.deepEqual(exact.map((cell) => cell.lines.join(' ').trim()), ['Confirmed', 'Moved on by you', 'Not played']);
  assert.deepEqual(tallyOf(follow, false).map((cell) => cell.key), ['confirmed', 'unconfirmed', 'moved'], 'a doubt from before the input was changed still shows');

  const along = given['summary-along'].model.summary;
  const timed = tallyOf(along);
  assert.deepEqual(timed.map((cell) => cell.key), ['intime', 'early', 'late', 'missed']);
  assert.equal(timed[0].count, along.confirmed - along.early - along.late);
  assert.deepEqual(timed.slice(1).map((cell) => cell.count), [along.early, along.late, along.missed]);

  const mixed = own['summary-mixed'].model.summary;
  assert.deepEqual(tallyOf(mixed).map((cell) => cell.key), ['intime', 'early', 'late', 'missed', 'unconfirmed', 'moved', 'unplayed']);
  assert.equal(tallyOf(mixed).at(-1).count, 9, 'the steps the pass never reached');

  for (const [name, fixture] of FIXTURES) {
    const summary = fixture.model.summary;
    if (!summary) continue;
    const cells = tallyOf(summary);
    assert.equal(cells.reduce((sum, cell) => sum + cell.count, 0), summary.steps, `${name}: the counts add up to the steps`);
    assert.equal(new Set(cells.map((cell) => cell.key)).size, cells.length, name);
    for (const cell of cells) assert.ok(cell.icon === '' ? cell.key === 'unplayed' : Object.hasOwn(ICONS, cell.icon), `${name}: ${cell.key}`);
    // Not confirmed and moved on are never one count, in either mode.
    const keys = cells.map((cell) => cell.key);
    if (summary.unconfirmed && summary.moved) assert.ok(keys.includes('unconfirmed') && keys.includes('moved'), name);
  }
  // Missed steps in follow mode are shown, though the mode has none of its own.
  assert.deepEqual(tallyOf({ ...follow, confirmed: 60, missed: 6 }).map((cell) => cell.key), ['confirmed', 'unconfirmed', 'moved', 'missed']);
});

test('captionEm: an upper estimate of the width of a caption in the bold body face', () => {
  assert.equal(captionEm(''), 0);
  // Helvetica Bold: 'confirmed' is 4.834 em wide, 'Moved on' 4.667 (with its capital at 0.833).
  assert.ok(Math.abs(captionEm('confirmed') - 4.834 * 1.08) < 1e-9);
  assert.ok(captionEm('Moved on') >= 4.667 && captionEm('Moved on') < 4.667 * 1.1);
  assert.ok(captionEm('Confirmed') > captionEm('confirmed'), 'a capital is wider than its small letter');
  assert.ok(Math.abs(captionEm('In time') - 3.223 * 1.08) < 1e-9, 'but a capital I is as narrow as it is');
  assert.ok(captionEm('éé') >= 1.6, 'a letter the table does not hold is taken to be wide');
  assert.ok(captionEm('ill') < captionEm('mmm'));
});

test('tallyPlan: as few rows as hold the captions, which may shrink a little for it; numerals no wider than their column', () => {
  // The sizes of the page: captions at nine tenths of the running text (19 px on a phone, 17 px in a low window, 20 px on a desk).
  const PHONE = 17.1;
  const LOW = 15.3;
  const DESK = 18;
  const follow = tallyOf(given.summary.model.summary);
  const timed = tallyOf(given['summary-along'].model.summary);
  const mixed = tallyOf(own['summary-mixed'].model.summary);
  const long = tallyOf(given['summary-end-of-song'].model.summary);
  const columnOf = (plan, width) => (width - 16 * (plan.columns - 1)) / plan.columns - 13;
  const widest = (cells, size) => Math.max(...cells.map((cell) => String(cell.count).length)) * 0.48 * 1.06 * size;

  const phone = tallyPlan(follow, 358, 96, PHONE);
  assert.deepEqual([phone.columns, phone.stacked, phone.caption], [3, true, PHONE], 'three counts on a phone: one row, each caption under its mark, at the size liked');
  assert.ok(phone.size <= 96 && phone.size >= 80, `size ${phone.size}`);
  const desk = tallyPlan(follow, 844, 187, DESK);
  assert.deepEqual([desk.columns, desk.size, desk.stacked, desk.caption], [3, 187, false, DESK], 'on a desk as large as liked, the caption beside its mark');

  const small = tallyPlan(follow, 328, 96, PHONE);
  assert.equal(small.columns, 3, 'three counts still stand in a row at 360 px');
  assert.ok(small.caption < PHONE && small.caption >= 15.5, `with captions a little smaller: ${small.caption}`);
  assert.equal(tallyPlan(timed, 358, 96, PHONE).columns, 4, 'the four short captions of play-along fit a phone in one row');
  assert.equal(tallyPlan(timed, 328, 96, PHONE).columns, 4);
  assert.equal(tallyPlan(timed, 320, 72, LOW).columns, 4, 'and the left half of a low window');
  assert.equal(tallyPlan(follow, 288, 96, PHONE).columns, 2, 'at 320 px the captions would fall under 14 px: two rows');

  const wrapped = tallyPlan(mixed, 358, 96, PHONE);
  assert.equal(wrapped.columns, 3, 'seven counts on a phone: rows of three');
  assert.ok(wrapped.size <= 72, 'and smaller numerals, so that the rows do not fill the screen');
  assert.equal(tallyPlan(mixed, 328, 96, PHONE).columns, 3);
  const seven = tallyPlan(mixed, 548, 133, PHONE);
  assert.deepEqual([seven.columns, seven.size <= 72], [4, true], 'seven counts beside the sentences at 1024 px: two rows');
  const row = tallyPlan(mixed, 844, 187, DESK);
  assert.deepEqual([row.columns, row.stacked], [7, true], 'and one row at 1440 px, the captions under their marks');
  assert.ok(row.size > 72 && row.size < 100, `numerals of ${row.size} px`);
  assert.equal(tallyPlan(mixed.slice(0, 5), 844, 187, DESK).columns, 5, 'five fit one row');

  // Whatever the plan, the longest numeral and the longest line of a caption fit the column beside its rule.
  for (const cells of [follow, timed, mixed, long]) {
    for (const [width, caption, liked] of [[288, PHONE, 96], [328, PHONE, 96], [358, PHONE, 96], [477, LOW, 72], [320, LOW, 72], [429, 18.9, 133], [548, PHONE, 133], [844, DESK, 187]]) {
      const plan = tallyPlan(cells, width, liked, caption);
      const column = columnOf(plan, width);
      const where = `${cells.length} counts in ${width} px`;
      assert.ok(plan.columns >= 1 && plan.columns <= cells.length, where);
      assert.ok(Number.isInteger(plan.size) && plan.size >= 40 && plan.size <= liked, `${where}: numerals of ${plan.size} px`);
      assert.ok(widest(cells, plan.size) <= column + 0.5 || plan.size === 40, `${where}: the longest numeral at ${plan.size} px in ${column.toFixed(1)} px`);
      assert.ok(plan.caption <= caption && plan.caption >= Math.max(14, caption * 0.8) - 0.001, `${where}: captions of ${plan.caption} px for ${caption}`);
      assert.equal(plan.caption, Math.round(plan.caption * 10) / 10, 'to a tenth of a pixel');
      for (const cell of cells) for (const line of cell.lines) assert.ok(captionEm(line) * plan.caption <= column + 0.01, `${where}: "${line}" in ${column.toFixed(1)} px`);
      // Rows of equal length, but for the last.
      assert.equal(plan.columns, Math.ceil(cells.length / Math.ceil(cells.length / plan.columns)), where);
    }
  }
  assert.equal(tallyPlan([{ count: 123456, lines: ['Confirmed', 'by ear'] }], 100, 96, 17).size, 40, 'never under 40 px');
  assert.equal(tallyPlan([{ count: 1, lines: ['Confirmed', 'by ear'] }], 40, 96, 17).caption, 14, 'a caption is never set under 14 px, whatever the room');
  assert.equal(tallyPlan([{ count: 1, lines: ['Confirmed', 'by ear'] }], 40, 96, 12).caption, 12, 'nor larger than liked');
  assert.deepEqual(tallyPlan([], 358, 96, PHONE).columns, 1, 'no counts: nothing to divide');
});

test('chordsHtml: a chord breaks behind a plus and never between a letter and its drawn sign', () => {
  const chords = chordsHtml('D\u266d+F+A\u266d+D\u266d+\u2026 E\u266d+G  C \u2026');
  assert.equal(chords.match(/<span class="ch">/g).length, 4, 'a chord each, however they were spaced');
  assert.equal(chords.match(/<wbr>/g).length, 5, 'a chord may break behind each plus and nowhere else');
  assert.ok(chords.startsWith('<span class="ch"><span class="nb">D<svg class="fl"'), chords.slice(0, 60));
  assert.match(chords, /<span class="vh"> flat<\/span>\+<\/span><wbr>F\+<wbr><span class="nb">A<svg/, 'the plus stays with the key before it');
  assert.ok(chords.endsWith('<span class="ch">C</span> <span class="ch">\u2026</span>'), chords.slice(-90));
  assert.equal(chords.replace(/<svg[^]*?<\/svg>/g, '').replace(/<[^>]+>/g, ''), 'D flat+F+A flat+D flat+\u2026 E flat+G C \u2026');
  assert.equal(chordsHtml(''), '');
  assert.equal(chordsHtml(undefined), '');
  assert.equal(chordsHtml('<b>'), '<span class="ch">&lt;b&gt;</span>');
});

test('waysPlan: the other ways in stand beside the lead where the page has two columns, and on a phone on its side', () => {
  assert.deepEqual(waysPlan(layoutAt(390, 844)), { beside: false, gap: 32, lead: 358, ways: 358 });
  assert.deepEqual(waysPlan(layoutAt(768, 1024)), { beside: false, gap: 32, lead: 720, ways: 720 });
  assert.deepEqual(waysPlan(layoutAt(844, 390)), { beside: true, gap: 32, lead: 420, ways: 344 });
  assert.deepEqual(waysPlan(layoutAt(640, 360)), { beside: true, gap: 32, lead: 308, ways: 252 });
  assert.equal(waysPlan(layoutAt(568, 320)).beside, false, 'too narrow for two');
  assert.deepEqual(waysPlan(layoutAt(1440, 900)), { beside: true, gap: 56, lead: 717, ways: 587 });
});

test('summaryPlan: one column under 600 px, the sentences beside the numerals from there, two columns where the Layout has them', () => {
  assert.deepEqual(summaryPlan(layoutAt(390, 844)), { content: 358, gap: 32, side: 0, tally: 358, part: 358 });
  const low = summaryPlan(layoutAt(844, 390));
  assert.deepEqual(low, { content: 796, gap: 32, side: 287, tally: 477, part: 796 });
  assert.equal(summaryPlan(layoutAt(640, 360)).side, 240, '240 px at least');
  const desk = summaryPlan(layoutAt(1440, 900));
  assert.deepEqual(desk, { content: 1360, gap: 56, side: 460, tally: 844, part: 756 });
  for (const [width, height] of SIZES) {
    const plan = summaryPlan(layoutAt(width, height));
    assert.ok(plan.tally >= 300 && plan.tally + (plan.side ? plan.gap + plan.side : 0) === plan.content, `${width}x${height}`);
    assert.ok(plan.part <= plan.content && plan.part >= 300);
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
        assert.ok(row.fill >= 0 && Math.abs(Math.max(plan.perRow, weight) - weight - row.fill) < 0.011, `${where}: the row is filled up to its length`);
        for (const cell of row.cells) {
          assert.ok(cell.bars.length >= 1);
          for (const bar of cell.bars) {
            assert.ok(bar.weight >= 1 / 3 && bar.weight <= 1, where);
            assert.ok(bar.size >= 7 && bar.size <= 15, `${where}: marks of ${bar.size} px`);
            assert.equal(bar.step, bar.marks[0].step);
            const px = Math.max(48, (width * bar.weight) / Math.max(plan.perRow, weight));
            let before = -Infinity;
            for (const mark of bar.marks) {
              assert.ok(mark.at > before, `${where}: bar ${bar.label}: the marks stand in the order of the steps`);
              const middle = (mark.at / 100) * px;
              assert.ok(middle >= 9 - 0.6 && middle <= px - 9 + 0.6, `${where}: bar ${bar.label}: a mark at ${middle} of ${px} px`);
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
          if (cell.spot >= 0) for (const bar of cell.bars) assert.ok(inSpot(bar, summary.spots[cell.spot]), `${where}: bar ${bar.label} in the loop of spot ${cell.spot}`);
          else assert.ok(cell.bars.length === 1 && !summary.spots.some((spot) => inSpot(cell.bars[0], spot)), where);
        }
      }
      // Every bar of every spot is in a loop.
      const looped = plan.rows.flatMap((row) => row.cells.filter((cell) => cell.spot >= 0).flatMap((cell) => cell.bars.map((bar) => bar.bar)));
      const hard = summary.bars.filter((bar) => summary.spots.some((spot) => bar.steps[0].step >= spot.from && bar.steps[0].step <= spot.to)).map((bar) => bar.bar);
      assert.deepEqual(looped, hard, where);
    }
  }
});

test('partPlan: a pickup bar is narrow, the steps of a bar stand where they fall in time, and a chart is not needed', () => {
  const { summary, chart } = given.summary.model;
  const plan = partPlan(summary, chart, 358);
  const bars = plan.rows.flatMap((row) => row.cells.flatMap((cell) => cell.bars));
  assert.equal(bars[0].label, 'P');
  assert.ok(bars[0].weight < 0.5, `the pickup is ${bars[0].weight} of a bar`);
  assert.equal(bars[1].weight, 1);
  assert.equal(plan.rows[0].cells.flatMap((cell) => cell.bars).length, 3, 'the pickup rides along with two whole bars');
  // Bar 1: a step on the first beat stands at the left, a later one further right, in proportion.
  const first = bars[1];
  const steps = first.marks.map((mark) => chart.steps[mark.step]);
  assert.equal(steps[0].beat, 1);
  assert.ok(first.marks[0].at < 12, `the first beat at ${first.marks[0].at}%`);
  const last = first.marks.at(-1);
  assert.ok(last.at > 60, `the last step of the bar at ${last.at}%`);
  // Without the chart the marks are spread evenly, and nothing else changes.
  const blind = partPlan(summary, null, 358);
  assert.deepEqual(blind.rows.flatMap((row) => row.cells.flatMap((cell) => cell.bars.map((bar) => bar.marks.length))), bars.map((bar) => bar.marks.length));
  const even = blind.rows[0].cells[0].bars[0].marks.map((mark) => mark.at);
  assert.ok(even.every((at, i) => i === 0 || at > even[i - 1]));
  // An empty summary is an empty part.
  assert.deepEqual(partPlan({ bars: [], spots: [] }, null, 358), { perRow: 2, rows: [] });
});

test('barWords: what a bar holds, for the name of its button', () => {
  assert.equal(barWords({ label: '8', marks: [{ status: 'hit', wrong: 0 }, { status: 'hit', wrong: 1 }, { status: 'unconfirmed', wrong: 0 }, { status: 'skipped', wrong: 0 }] }),
    'Bar 8: 2 confirmed, 1 not confirmed, 1 moved on, 1 wrong key');
  assert.equal(barWords({ label: 'P', marks: [{ status: 'hit', wrong: 0 }] }), 'Pickup bar: 1 confirmed');
  assert.equal(barWords({ label: '12', marks: [{ status: 'early', wrong: 0 }, { status: 'late', wrong: 2 }, { status: 'miss', wrong: 1 }, { status: 'pending', wrong: 0 }] }),
    'Bar 12: 1 early, 1 late, 1 missed, 1 not played, 3 wrong keys');
  assert.equal(barWords({ label: '3', marks: [] }), 'Bar 3: no steps');
});

test('pageOf: the page for a screen; anything it does not know, or without its own part of the Model, is loading', () => {
  for (const [name, fixture] of FIXTURES) {
    const { model } = fixture;
    assert.equal(pageOf(model), model.screen === 'practice' ? 'loading' : model.screen, name);
  }
  assert.equal(pageOf({ screen: 'summary', summary: null }), 'loading');
  assert.equal(pageOf({ screen: 'soundcheck', soundcheck: null }), 'loading');
  assert.equal(pageOf({ screen: 'trouble', trouble: null }), 'loading');
  assert.equal(pageOf({ screen: 'failed', failed: null }), 'loading');
  assert.equal(pageOf({ screen: 'credits' }), 'loading');
  assert.equal(pageOf(null), 'loading');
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

test('inputWords: the running input says its state and its device, any other what it is', () => {
  assert.equal(inputWords('mic', { source: 'mic', status: 'listening', device: 'Built-in microphone' }), 'Listening \u00b7 Built-in microphone');
  assert.equal(inputWords('mic', { source: 'mic', status: 'paused', device: '' }), 'Paused');
  assert.equal(inputWords('mic', { source: 'mic', status: 'recovering', device: '' }), 'Coming back');
  assert.equal(inputWords('midi', { source: 'midi', status: 'listening', device: 'Digital Piano MIDI 1' }), 'Listening \u00b7 Digital Piano MIDI 1');
  assert.match(inputWords('midi', { source: 'mic', status: 'listening', device: 'x' }), /^Plug it in/);
  assert.match(inputWords('mic', { source: 'none', status: 'off' }), /Nothing is recorded/);
  assert.match(inputWords('keys', { source: 'keys', status: 'listening' }), /^On\. Tap the keys/);
  assert.equal(inputWords('mic', { source: 'mic', status: 'who-knows' }), 'Off');
  assert.match(inputWords('keys', null), /^Tap the keys/);
});

test('fromMiddleC and lettersWords: where the letter rows of a computer keyboard start', () => {
  assert.equal(fromMiddleC(60, 'C'), 'middle C');
  assert.equal(fromMiddleC(48, 'C'), 'the C below middle C');
  assert.equal(fromMiddleC(72, 'C'), 'the C above middle C');
  assert.equal(fromMiddleC(36, 'C'), 'the C two octaves below middle C');
  assert.equal(fromMiddleC(84, 'C'), 'the C two octaves above middle C');
  assert.equal(fromMiddleC(24, 'C'), 'the C three octaves below middle C');
  assert.equal(fromMiddleC(50, 'D'), 'D3', 'a key that is not a C away is named with its octave');
  assert.equal(lettersWords(null, null), '');
  const rows = { byCode: new Map([['KeyZ', 48], ['KeyQ', 60]]) };
  const words = lettersWords(rows, { names: Array.from({ length: 128 }, () => 'C') });
  assert.match(words, /Z to \/, plays ten white keys from the C below middle C/);
  assert.match(words, /Q to P, plays ten white keys from middle C, with the digits as its black keys/);
  assert.match(words, /- and = move both rows an octave down or up\.$/);
  const moved = lettersWords({ byCode: new Map([['KeyZ', 72], ['KeyQ', 84]]) }, null);
  assert.match(moved, /from the C above middle C/);
  assert.match(moved, /from the C two octaves above middle C/);
  assert.ok(!/!/.test(words));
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
  assert.equal(canCheck(null), false);
});

test('the marks of the summary are the shared ones', () => {
  // The marked part and the tally draw view-glyphs.js STATUS_ICON: one shape for one meaning on every screen.
  assert.deepEqual(STATUS_ICON, { hit: 'tick', early: 'early', late: 'late', miss: 'miss', skipped: 'skip', unconfirmed: 'ring' });
});

test('the sources: no live region, no media query, no window or document at import time, no timers', () => {
  const read = (file) => readFileSync(path.join(pianoDir, file), 'utf8');
  for (const file of ['view-pages.js', 'view-menu.js']) {
    const source = read(file);
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/aria-live|role="(alert|status|log)"/.test(code), `${file} announces something`);
    assert.ok(!/\b(setTimeout|setInterval|requestAnimationFrame)\b/.test(code), `${file} starts a timer`);
    assert.ok(!/\bwindow\b|\bdocument\b|\bmatchMedia\b|\binnerWidth\b|\blocalStorage\b/.test(code), `${file} reaches for the window or the document`);
    assert.ok(!/getBoundingClientRect|offsetWidth|offsetHeight|clientWidth|clientHeight|getComputedStyle/.test(code), `${file} measures the document`);
    assert.ok(!/from '\.\/view(-strip|-keys|-sign|-pages|-menu)?\.js'/.test(code.replace("from './view-glyphs.js'", '')), `${file} imports another part or the view`);
    assert.ok(!/\bfetch\(|XMLHttpRequest|navigator\./.test(code), `${file} asks the browser for something`);
    // Every export states its contract.
    for (const match of source.matchAll(/^export (?:function|const) (\w+)/gm)) {
      const before = source.slice(0, match.index).trimEnd();
      assert.ok(before.endsWith('*/') || match[1] === 'createPages' || match[1] === 'createMenu', `${file}: ${match[1]} has no JSDoc`);
    }
  }
  const css = read('view-pages.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/@media|@container|@import|url\(/.test(css), 'view-pages.css decides something by a query, or loads something');
  assert.ok(!/font-family/.test(css), 'view-pages.css names a font: the stacks are the tokens of style.css');
  for (const rule of css.split('}')) {
    const selector = rule.split('{')[0].trim();
    if (!selector) continue;
    for (const one of selector.split(',')) assert.match(one.trim(), /^\.part-(pages|menu)\b/, `a selector outside the two parts: ${one.trim()}`);
  }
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
  const sheet = document.querySelector('.part-menu');
  const menuHost = document.querySelector('.view-menu');
  const menuOpen = Boolean(menuHost && !menuHost.hidden);
  const onPage = Boolean(pagesRoot && !pagesRoot.hidden);
  const view = stage.getBoundingClientRect();
  const TOL = 0.75;
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const all = (root, selector) => (root ? [...root.querySelectorAll(selector)] : []);
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const name = (el) => {
    const cls = typeof el.className === 'string' ? el.className : el.className.baseVal || '';
    return `${el.tagName.toLowerCase()}${cls.trim() ? `.${cls.trim().replace(/\s+/g, '.')}` : ''}${el.dataset && el.dataset.id ? `[${el.dataset.id}]` : ''}`;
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
      if (!el || el.closest('.vh') || el.tagName === 'OPTION' || !shown(el)) continue;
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
    // The drawn marks: note names, accidentals, the shared marks.
    for (const el of all(root, 'svg.ic, svg.nm, svg.fl')) {
      if (!shown(el) || el.closest('.vh')) continue;
      checkedMarks += 1;
      contrast(el, parse(getComputedStyle(el).fill), 3, 'mark');
    }
    // A drawn sign is a picture, and a line may break beside a picture: it stands where lines do not break.
    for (const el of all(root, 'svg.fl')) {
      if (el.closest('.vh') || !shown(el)) continue;
      if (getComputedStyle(el.parentElement).whiteSpace !== 'nowrap') bad(`a line may break between a letter and its sign in ${name(el.parentElement)}`);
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
    for (const el of all(root, '.btn, select, .chip-box, .ladder i, .mn-meter, .mn-tick, .mn-state, .mp-marks, .boxed, .pill, .mn-val')) {
      if (!shown(el)) continue;
      const style = getComputedStyle(el);
      if (parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none') {
        const line = parse(style.borderTopColor);
        const fill = parse(style.backgroundColor);
        const outside = el.parentElement ? behind(el.parentElement) : null;
        // An outline does its work against what is inside it or against what is outside it.
        if (line && outside && ratio(line, outside) < 3 && !(fill && fill.a > 0.99 && ratio(fill, outside) >= 3) && !(fill && fill.a > 0.99 && ratio(line, fill) >= 3)) {
          bad(`the outline ${hex(line)} of ${name(el)} is ${ratio(line, outside).toFixed(2)}:1 on ${hex(outside)}`);
        }
      }
    }
    for (const el of all(root, '.ladder i.on, .mn-meter i')) if (shown(el)) contrast(el, parse(getComputedStyle(el).backgroundColor), 3, 'fill', behind(el.parentElement.parentElement));
    // The lamps: a light in a slot of felt.
    for (const el of all(root, '.chip-lamp.on')) contrast(el, parse(getComputedStyle(el, '::after').backgroundColor), 3, 'lamp', parse(getComputedStyle(el).backgroundColor));
    const kb = root.querySelector('svg.kb');
    if (kb) {
      const fillOf = (selector) => {
        const el = kb.querySelector(selector);
        return el ? parse(getComputedStyle(el).fill) : null;
      };
      const felt = fillOf('.felt');
      for (const el of all(kb, '.lamp.on, .edge.on')) contrast(el, parse(getComputedStyle(el).fill), 3, 'lamp', felt);
      const white = fillOf('.k:not(.b):not(.now)');
      const black = fillOf('.k.b:not(.now)');
      if (white && black) contrast(kb, black, 3, 'black key', white);
      const nowKey = kb.querySelector('.k.now');
      if (nowKey) {
        contrast(nowKey, parse(getComputedStyle(nowKey).stroke), 3, 'keyline of the key asked for', parse(getComputedStyle(nowKey).fill));
        const dot = kb.querySelector('.m.now');
        if (dot) contrast(dot, parse(getComputedStyle(dot).fill), 3, 'dot on the key asked for', parse(getComputedStyle(nowKey).fill));
      }
      for (const el of all(kb, '.m:not(.now)')) {
        const ring = el.querySelector('.o');
        contrast(el, parse(ring ? getComputedStyle(ring).stroke : getComputedStyle(el).fill), 3, 'mark on a key', el.classList.contains('b') ? black : white);
      }
    }
  };

  // ---- geometry

  const inside = (el, frame, what) => {
    const r = box(el);
    if (r.w === 0 && r.h === 0) return;
    if (r.x < frame.x - TOL || r.r > frame.r + TOL) bad(`${name(el)} reaches from ${r.x.toFixed(1)} to ${r.r.toFixed(1)} px, outside ${what} (${frame.x.toFixed(1)} to ${frame.r.toFixed(1)})`);
  };
  const lookAtScroller = (scroller, what) => {
    if (scroller.scrollWidth > scroller.clientWidth + 1) bad(`${what} is ${scroller.scrollWidth} px wide inside ${scroller.clientWidth}`);
    // Nothing round it can be scrolled: a control reached with Tab would push the band out of the window.
    for (let el = scroller.parentElement; el && el !== document.documentElement; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0) bad(`${name(el)} round ${what} holds ${el.scrollHeight} px in ${el.clientHeight}`);
    }
    const frame = box(scroller);
    const pad = parseFloat(getComputedStyle(document.querySelector('.view-stage')).getPropertyValue('--page-pad')) || 0;
    for (const el of scroller.querySelectorAll('*')) {
      if (el.closest('.vh') || (el.parentElement && el.parentElement.closest('svg')) || !shown(el)) continue;
      inside(el, frame, what);
    }
    // What is read and what is pressed keeps clear of the edge: at least the margin the sheet gives (16 px).
    for (const el of scroller.querySelectorAll('.btn, select, p, h2, h3, .lbl, li.chip, .tc, svg.kb, .mp-row')) {
      if (el.closest('.vh') || !shown(el) || el.closest('.pg-band, .mn-band')) continue;
      const r = box(el);
      if (r.x < frame.x + Math.min(pad, 16) - TOL || r.r > frame.r - Math.min(pad, 16) + TOL) bad(`${name(el)} stands in the margin of ${what}: ${r.x.toFixed(1)} to ${r.r.toFixed(1)} px`);
    }
  };
  const clipped = (el) => el.scrollWidth > el.clientWidth + 1;
  // `scroller`: what is inside it is seen only where the scroller is, so only that much of it can lie over a neighbour.
  const lookAtControls = (root, what, scroller) => {
    const controls = all(root, 'button, select, label.btn, a[href]').filter(shown);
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
      if (!label && el.tagName !== 'SELECT') bad(`${name(el)} in ${what} has no name`);
      if (el.tagName === 'SELECT' && !el.closest('label') && !el.getAttribute('aria-label')) bad(`${name(el)} has no label`);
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
    for (const el of all(root, '[data-act], [data-set]')) if (!['BUTTON', 'SELECT'].includes(el.tagName)) bad(`${name(el)} acts but is no control`);
    for (const el of all(root, '[onclick], [tabindex]')) if (!(el.matches('.pg-main, .pg-body') && el.tabIndex === 0)) bad(`${name(el)} has a tabindex or a handler of its own`);
    if (root.querySelector('[aria-live], [role="alert"], [role="status"]')) bad(`${what} announces something`);
  };

  const out = { layout: { width: layout.width, height: layout.height, page: { ...layout.page }, menu: { ...layout.menu }, type: { ...layout.type } } };
  out.errors = fx.errors.slice();
  out.screen = fx.model.screen;
  out.menuOpen = menuOpen;
  out.onPage = onPage;
  out.theme = document.documentElement.dataset.theme || 'auto';
  out.ground = getComputedStyle(document.body).backgroundColor;

  // ---- the pages

  if (onPage) {
    const root = pagesRoot;
    const main = root.querySelector('.pg-main');
    const band = root.querySelector('.pg-band');
    const body = root.querySelector('.pg-body');
    const foot = root.querySelector('.pg-foot');
    const low = layout.page.low;
    const rootBox = box(root);
    if (Math.abs(rootBox.x) > TOL || Math.abs(rootBox.y) > TOL || Math.abs(rootBox.w - layout.width) > TOL || Math.abs(rootBox.h - layout.height) > TOL) bad('the pages do not cover the view');
    const scroller = low ? main : body;
    scroller.scrollTo({ top: 0, behavior: 'instant' });
    const bandBox = box(band);
    if (Math.abs(bandBox.h - layout.page.band) > TOL || Math.abs(bandBox.y) > TOL || Math.abs(bandBox.w - layout.width) > TOL) bad(`the band is ${bandBox.w} x ${bandBox.h} at ${bandBox.y}, not ${layout.width} x ${layout.page.band} at the top`);
    const footShown = shown(foot);
    const footBox = box(foot);
    if (footShown) {
      if (Math.abs(footBox.h - layout.page.footer) > TOL) bad(`the footer is ${footBox.h} px high, not ${layout.page.footer}`);
      if (Math.abs(footBox.b - layout.height) > TOL) bad('the footer does not stand at the bottom');
    }
    const scrollBox = box(scroller);
    const top = low ? 0 : layout.page.band;
    const bottom = footShown ? layout.height - layout.page.footer : layout.height;
    if (Math.abs(scrollBox.y - top) > TOL || Math.abs(scrollBox.b - bottom) > TOL) bad(`what scrolls reaches from ${scrollBox.y} to ${scrollBox.b}, not from ${top} to ${bottom}`);
    const scrolls = (el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowY);
    if (!scrolls(scroller) || scrolls(low ? body : main)) bad('the wrong element scrolls');
    if (scroller.tabIndex !== 0 || scroller.getAttribute('role') !== 'region' || !scroller.getAttribute('aria-label')) bad('what scrolls cannot be reached with the keyboard');
    lookAtScroller(scroller, 'the page');

    // The band: everything in it, the heading cut only at the least size.
    for (const el of band.children) {
      const r = box(el);
      if (r.x < -TOL || r.r > layout.width + TOL || r.y < bandBox.y - TOL || r.b > bandBox.b + TOL) bad(`${name(el)} leaves the band`);
    }
    const title = band.querySelector('.pg-title .lbl');
    if (title && clipped(title) && parseFloat(title.style.getPropertyValue('--fs')) > 22) bad(`the heading "${text(title)}" is cut at ${title.style.getPropertyValue('--fs')}`);
    const sub = band.querySelector('.pg-sub');
    if (sub && title && box(sub).x < box(title).r - TOL && clipped(title)) bad('the second label of the band lies over the heading');
    const menuButton = band.querySelector('.pg-menu');
    if (menuButton && box(menuButton).w < 64 - 0.5) bad('the Menu button is under 64 px wide');

    // The footer: one line of buttons at the height the Layout gives, their labels whole.
    const buttons = all(foot, 'button').filter(shown);
    const pad = layout.page.pad;
    let edge = pad - TOL;
    for (const el of buttons) {
      const r = box(el);
      if (Math.abs(r.h - layout.page.button) > TOL) bad(`${name(el)} is ${r.h} px high, not ${layout.page.button}`);
      if (Math.abs(r.y + r.h / 2 - (footBox.y + footBox.h / 2)) > 2.5) bad(`${name(el)} is not on the line of the footer`);
      if (r.x < edge) bad(`${name(el)} starts at ${r.x.toFixed(1)}: before ${edge.toFixed(1)}`);
      if (r.r > layout.width - pad + TOL) bad(`${name(el)} ends at ${r.r.toFixed(1)}: past the margin`);
      edge = r.r + 8 - TOL;
      for (const one of all(el, '.lbl')) {
        if (clipped(one)) bad(`the label "${text(one)}" of the footer is cut`);
        if (box(one).h > parseFloat(getComputedStyle(one).fontSize) * 2) bad(`the label "${text(one)}" of the footer is on two lines`);
        if (parseFloat(getComputedStyle(one).fontSize) < 22 * 0.8) bad(`the label "${text(one)}" of the footer is set at ${getComputedStyle(one).fontSize}`);
      }
    }
    // Labels that must be whole wherever they stand.
    for (const one of all(root, 'h2 .lbl, .chip-word, .zone .lbl, .sc-lvl .lbl, .boxno .lbl, .pill .lbl, .st-setup .lbl, .mp-no .lbl, .bn .lbl')) {
      if (shown(one) && !one.closest('.st-song') && clipped(one)) bad(`the label "${text(one)}" is cut`);
    }
    // The title of the song: three lines at most, and only the last of them may be cut (a title longer than that).
    const titleLines = all(root, '.st-song .lbl');
    if (titleLines.length > 3) bad(`the title of the song takes ${titleLines.length} lines`);
    titleLines.forEach((one, at) => {
      if (at < titleLines.length - 1 && clipped(one)) bad(`line ${at + 1} of the title of the song is cut: "${text(one)}"`);
      if (box(one).h > parseFloat(getComputedStyle(one).fontSize) * 2) bad(`line ${at + 1} of the title of the song is on two lines`);
    });
    lookAtControls(root, 'the page', scroller);
    if (!menuOpen) lookAtColours(root);
  }

  // ---- the menu

  if (menuOpen) {
    const root = sheet;
    const want = layout.menu;
    const got = box(root);
    if (Math.abs(got.x - want.x) > TOL || Math.abs(got.y - want.y) > TOL || Math.abs(got.w - want.w) > TOL || Math.abs(got.h - want.h) > TOL) bad('the sheet is not at the place the Layout gives');
    const band = root.querySelector('.mn-band');
    const body = root.querySelector('.mn-body');
    const bandBox = box(band);
    if (Math.abs(bandBox.h - layout.page.band) > TOL || Math.abs(bandBox.y - want.y) > TOL) bad('the band of the menu is not at its top');
    const bodyBox = box(body);
    if (Math.abs(bodyBox.y - (want.y + layout.page.band)) > TOL || Math.abs(bodyBox.b - (want.y + want.h)) > TOL) bad('the body of the menu does not fill the sheet under its band');
    if (!['auto', 'scroll'].includes(getComputedStyle(body).overflowY)) bad('the menu does not scroll inside an element of its own');
    body.scrollTop = 0;
    lookAtScroller(body, 'the menu');
    const close = band.querySelector('.mn-close');
    const closeBox = box(close);
    if (closeBox.w < 64 - 0.5 || closeBox.h < 48 - 0.5 || closeBox.r > want.x + want.w + TOL) bad('the Close button is too small or leaves the sheet');
    for (const el of all(root, '.mn-row, .mn-pick, .mn-nudge, .mn-forget').filter(shown)) if (box(el).h < 64 - 0.5) bad(`${name(el)} of the menu is ${box(el).h} px high: under 64`);
    for (const one of all(root, '.lbl')) if (shown(one) && clipped(one)) bad(`the label "${text(one)}" of the menu is cut`);
    lookAtControls(root, 'the menu', body);
    lookAtColours(root);
    if (onPage && !pagesRoot.inert) bad('the page under the menu can still be used');
  }

  out.problems = problems;
  out.checked = { text: checkedText, marks: checkedMarks };

  // ---- what is marked

  const data = (el, key) => (el ? el.dataset[key] ?? null : null);
  if (onPage) {
    const root = pagesRoot;
    const marked = { page: root.dataset.page, kind: root.dataset.kind || null };
    marked.band = {
      title: text(root.querySelector('.pg-title')),
      sub: text(root.querySelector('.pg-sub')),
      menu: Boolean(root.querySelector('.pg-band .pg-menu')),
      mark: Boolean(root.querySelector('.pg-band .pg-mark')),
      titleColour: getComputedStyle(root.querySelector('.pg-title .lbl')).color,
      bandInk: getComputedStyle(root.querySelector('.pg-band')).color,
    };
    marked.foot = all(root, '.pg-foot button').map((el) => ({ act: el.dataset.act, input: el.dataset.input || null, text: text(el), say: el.getAttribute('aria-label'), cls: el.className }));
    marked.ways = all(root, '.alts button').map((el) => (el.dataset.act === 'listen' ? 'listen' : el.dataset.input));
    marked.words = text(root.querySelector('.pg-body'));
    if (marked.page === 'start') {
      marked.start = {
        song: text(root.querySelector('.st-song')),
        facts: text(root.querySelector('.st-facts')),
        waiting: Boolean(root.querySelector('.st-wait')),
        what: text(root.querySelector('.st-what')),
        setup: all(root, '.st-setup .boxed').map(text),
        notes: all(root, '.st-notes li').map(text),
      };
    }
    if (marked.page === 'soundcheck') {
      const kb = root.querySelector('svg.kb');
      const select = root.querySelector('select');
      marked.check = {
        mic: data(root.querySelector('.pill'), 'mic'),
        micWord: text(root.querySelector('.pill')),
        chips: all(root, '.chip').map((el) => ({
          midi: Number(el.dataset.midi), state: el.dataset.state, cls: el.className, word: text(el.querySelector('.chip-word')), name: el.querySelector('.nm').getAttribute('aria-label'),
        })),
        count: text(root.querySelector('.sc-count')),
        now: text(root.querySelector('.sc-now')),
        low: Number(kb.dataset.low),
        high: Number(kb.dataset.high),
        keys: all(kb, 'rect.k').map((el) => Number(el.dataset.key)).sort((a, b) => a - b),
        states: Object.fromEntries(all(kb, 'rect.k').filter((el) => /\b(done|now|todo|missed)\b/.test(el.getAttribute('class'))).map((el) => [el.dataset.key, /\b(done|now|todo|missed)\b/.exec(el.getAttribute('class'))[1]])),
        dots: all(root, 'svg.loc .dot').map((el) => [Number(el.dataset.dot), /\bdot (\w+)/.exec(el.getAttribute('class'))[1]]),
        lit: all(root, '[data-lamp].on').map((el) => `${el.tagName === 'I' ? 'chip' : 'key'}:${el.dataset.lamp}`).sort(),
        lamps: all(kb, '.lamp').length,
        ladder: all(root, '.ladder i').map((el) => (el.classList.contains('on') ? 1 : 0)).join(''),
        zones: all(root, '.ladder i').map((el) => el.className.replace(/\s*on\b/, '').trim()[0]).join(''),
        level: data(root.querySelector('[data-level]'), 'level'),
        zoneOn: all(root, '.zone.on').map((el) => /\b(quiet|good|loud)\b/.exec(el.className)[1]),
        word: text(root.querySelector('.sc-word')),
        devices: select ? [...select.options].map((option) => ({ id: option.value, label: option.textContent, selected: option.selected })) : null,
        device: text(root.querySelector('.sc-device')),
        foundTitle: text(root.querySelector('[data-slot="found-title"]')),
        findings: all(root, '.fact').map((el) => ({ label: text(el.querySelector('dt')), text: text(el.querySelector('dd')), lead: text(el.querySelector('dd b')) })),
        none: text(root.querySelector('.sc-none')),
      };
    }
    if (marked.page === 'trouble') {
      marked.trouble = {
        what: text(root.querySelector('.tr-what')), fine: text(root.querySelector('.tr-fine')), hint: text(root.querySelector('.tr-hint')), detail: text(root.querySelector('.tr-detail')),
      };
    }
    if (marked.page === 'summary') {
      marked.summary = {
        counts: all(root, '.tc').map((el) => [el.dataset.count, Number(el.dataset.value), text(el.querySelector('.n')), text(el.querySelector('.c')), Boolean(el.querySelector('.c .ic'))]),
        of: text(root.querySelector('.sm-of')),
        wrong: Number(data(root.querySelector('[data-wrong]'), 'wrong')),
        wrongWords: text(root.querySelector('.wrongline')),
        best: text(root.querySelector('.sm-best')),
        bars: all(root, '.mp-bar').map((el) => ({ bar: Number(el.dataset.bar), step: Number(el.dataset.step), no: text(el.querySelector('.mp-no')), say: el.getAttribute('aria-label'), hard: el.classList.contains('hard') })),
        marks: all(root, '.mp-bar').map((el) => all(el, '.mk').map((mark) => [Number(mark.dataset.step), mark.dataset.status, Number(mark.dataset.wrong)])),
        shapes: [...new Set(all(root, '.mp-marks .mk').map((mark) => `${mark.dataset.status}:${mark.querySelector('path, circle').getAttribute('d') || 'circle'}`))].sort(),
        crosses: all(root, '.mp-bar').map((el) => all(el, '.wx').length),
        loops: all(root, '.mp-loop').map((el) => ({ spot: Number(el.dataset.spot), bars: all(el, '.mp-bar').map((bar) => Number(bar.dataset.bar)) })),
        spots: all(root, '.spot').map((el) => ({ from: Number(el.dataset.from), to: Number(el.dataset.to), bars: text(el.querySelector('.bn')), names: text(el.querySelector('.names')), text: text(el.querySelector('.d')) })),
        none: text(root.querySelector('.sm-nospots')),
        legend: all(root, '.legend span').map(text),
      };
    }
    out.marked = marked;
  }
  if (menuOpen) {
    const root = sheet;
    const pressed = (key) => all(root, `[data-set="${key}"][aria-pressed="true"]`).map((el) => el.dataset.value);
    const offered = (key) => all(root, `[data-set="${key}"][aria-pressed]`).map((el) => el.dataset.value);
    const stepper = (key) => {
      const buttons = all(root, `.mn-nudge[data-set="${key}"]`);
      const value = root.querySelector(`.mn-step [data-set="${key}"]`).parentElement.querySelector('.mn-val');
      return {
        value: Number(value.dataset.value), text: text(value),
        less: { to: Number(buttons[0].dataset.value), off: buttons[0].getAttribute('aria-disabled') === 'true', say: buttons[0].getAttribute('aria-label') },
        more: { to: Number(buttons[1].dataset.value), off: buttons[1].getAttribute('aria-disabled') === 'true', say: buttons[1].getAttribute('aria-label') },
      };
    };
    const file = root.querySelector('input[type="file"]');
    const said = root.querySelector('#mn-import-said');
    out.menu = {
      title: text(root.querySelector('.mn-title')),
      close: { first: root.querySelector('[data-focus-first]') === root.querySelector('.mn-close'), firsts: all(root, '[data-focus-first]').length, text: text(root.querySelector('.mn-close')) },
      heads: all(root, '.mn-h').map(text),
      pressed: { mode: pressed('mode'), hands: pressed('hands'), input: pressed('input'), theme: pressed('theme') },
      offered: { mode: offered('mode'), hands: offered('hands'), input: offered('input'), theme: offered('theme') },
      ticks: all(root, '.mn-tick .ic').filter((el) => getComputedStyle(el).visibility === 'visible').map((el) => el.closest('button').dataset.id),
      switches: Object.fromEntries(all(root, '[role="switch"]').map((el) => [el.dataset.set, [el.getAttribute('aria-checked'), el.dataset.value, text(el.querySelector('.mn-state'))]])),
      steppers: { tempo: stepper('tempo'), transpose: stepper('transpose'), autoAdvance: stepper('autoAdvance') },
      sections: all(root, '.mn-section').map((el) => ({
        index: Number(el.dataset.index), letter: text(el.querySelector('.mn-letter')), name: text(el.querySelector('.mn-t b')), sub: text(el.querySelector('.mn-t > span')),
        done: Number(el.dataset.done), share: text(el.querySelector('.mn-share')), meter: el.querySelector('.mn-meter i').style.width, current: el.getAttribute('aria-current') === 'true',
        pointer: Boolean(el.querySelector(':scope > .ic')),
      })),
      mapNote: text(root.querySelector('[data-slot="map"] .mn-note')),
      songs: all(root, '.mn-song').map((el) => ({
        id: el.dataset.song, title: text(el.querySelector('b')), sub: text(el.querySelector('.mn-t > span')), current: el.getAttribute('aria-current') === 'true',
        forget: el.parentElement.querySelector('.mn-forget') ? el.parentElement.querySelector('.mn-forget').dataset.song : null,
        forgetSay: el.parentElement.querySelector('.mn-forget') ? el.parentElement.querySelector('.mn-forget').getAttribute('aria-label') : null,
      })),
      file: { accept: file.accept, disabled: file.disabled, described: file.getAttribute('aria-describedby'), inLabel: Boolean(file.closest('label.mn-file')), busy: file.closest('label').classList.contains('busy') },
      said: said ? { cls: said.className, text: text(said) } : null,
      tuning: text(root.querySelector('.mn-tuning')),
      storage: text(root.querySelector('.mn-storage')),
      version: text(root.querySelector('.mn-version')),
      check: { off: root.querySelector('[data-act="soundcheck-again"]').getAttribute('aria-disabled') === 'true', text: text(root.querySelector('[data-act="soundcheck-again"]')) },
      letters: text(root.querySelector('.mn-letters')),
      warnings: all(root, '.mn-warn').map(text),
      inputSubs: Object.fromEntries(all(root, '[data-set="input"]').map((el) => [el.dataset.value, text(el.querySelector('.mn-t > span'))])),
      wide: root.classList.contains('mn-wide'),
      mapColumns: new Set(all(root, '.mn-section').map((el) => Math.round(el.getBoundingClientRect().left))).size,
      words: text(root.querySelector('.mn-body')),
    };
  }
  return out;
}

// How a sentence of the Model reads once textHtml has drawn its signs: the sign is a picture, its word is text.
const spoken = (words) => String(words).replace(/\u266d/g, ' flat').replace(/\u266f/g, ' sharp').replace(/\u266e/g, ' natural').replace(/\s+/g, ' ').trim();
const speakName = (name) => (name.length > 1 ? `${name[0]} ${name[1] === 'b' ? 'flat' : 'sharp'}` : name);

/** Holds what the pages show against the Model. */
function checkPage(seen, fixture, where) {
  const { model } = fixture;
  const marked = seen.marked;
  const page = pageOf(model);
  const layout = seen.layout;
  assert.equal(marked.page, page, `${where}: the page`);
  const acts = marked.foot.map((button) => button.act);
  const footLabels = marked.foot.map((button) => button.say || button.text);
  for (const label of footLabels) assert.ok(label && label.length > 0, `${where}: a button of the footer without a name`);

  if (page === 'start') {
    const plan = startPlan(model);
    assert.deepEqual(marked.band, { ...marked.band, title: 'Piano practice', menu: true });
    assert.deepEqual(acts, ['start'], `${where}: one big button`);
    assert.equal(marked.foot[0].input, plan.main, `${where}: the big button is the way in chosen last`);
    assert.match(marked.foot[0].cls, /\bbrass\b/);
    assert.deepEqual(marked.ways, plan.others, `${where}: the other ways in`);
    assert.equal(marked.start.song, model.song.title);
    for (const fact of [model.song.artist, model.song.keyName, model.song.bpm ? `${model.song.bpm} BPM` : '']) if (fact) assert.ok(marked.start.facts.includes(spoken(fact)), `${where}: ${fact}`);
    assert.equal(marked.start.waiting, plan.waiting === 'mic' || plan.waiting === 'midi', `${where}: the browser is asking`);
    assert.deepEqual(marked.start.setup, plan.setup);
    if (plan.returning) {
      assert.equal(marked.start.what, null, `${where}: the short page has no explanation`);
    } else {
      assert.equal(marked.start.what, 'This page listens to your piano.');
      const does = model.settings.mode === 'along' ? 'marks what was in time' : 'moves on when they are right';
      const how = `It shows which keys to strike, hears them through the microphone, and ${does}. Your hands stay on the piano.`;
      assert.ok(marked.words.includes(how), `${where}: what the app does`);
      assert.equal(marked.start.notes.length, 3);
    }
    // The privacy sentence stands on the page whenever the microphone is offered on it.
    assert.match(marked.words, plan.main === 'mic' ? /Your playing is analysed on this device\. Nothing is recorded and nothing is sent anywhere\./ : /Nothing is recorded or sent anywhere\./, where);
    assert.equal(marked.words.includes('MIDI keyboard'), Boolean(model.input.midiAvailable) && plan.main !== 'midi', `${where}: a MIDI keyboard only where the browser has one`);
  }

  if (page === 'soundcheck') {
    const check = model.soundcheck;
    const c = marked.check;
    const names = seen.names;
    const heard = check.keys.filter((key) => key.state === 'done').length;
    const count = `${heard} of ${check.keys.length} heard`;
    assert.equal(marked.band.title, 'Sound check');
    assert.ok((marked.band.sub === count) !== (c.count === count), `${where}: the count stands once, in the band or beside the step`);
    assert.equal(c.mic, model.input.status);
    assert.equal(c.micWord, { listening: 'On', starting: 'Starting', paused: 'Paused', recovering: 'Coming back' }[model.input.status] || 'Off');
    assert.deepEqual(c.chips.map((chip) => [chip.midi, chip.state]), check.keys.map((key) => [key.midi, key.state]), `${where}: the key chips`);
    for (const [i, chip] of c.chips.entries()) {
      const key = check.keys[i];
      assert.equal(chip.name, speakName(names[key.midi]), `${where}: the name on chip ${i}`);
      assert.equal(chip.word, key.state === 'now' ? (key.tries > 0 ? 'Once more' : 'Now') : { done: 'Heard', todo: 'Waiting', missed: 'Not heard' }[key.state], `${where}: chip ${i}`);
      assert.match(chip.cls, new RegExp(`\\b${key.state}\\b`));
    }
    // The picture: the stretch of checkWindow, the keys of the check that lie on it in their state, a lamp under each key.
    const window_ = checkWindow(check.keys, checkPlan(layoutAt(layout.width, layout.height, model)).picture);
    assert.equal(whiteIndex(c.low), window_.low, `${where}: where the picture starts`);
    assert.equal(c.keys.filter((midi) => ![1, 3, 6, 8, 10].includes(midi % 12)).length, window_.count, `${where}: white keys on the picture`);
    assert.deepEqual(c.keys, Array.from({ length: c.high - c.low + 1 }, (_, i) => c.low + i), `${where}: every key of the stretch`);
    assert.equal(c.lamps, c.keys.length, `${where}: a lamp under every key`);
    const onPicture = check.keys.filter((key) => key.midi >= c.low && key.midi <= c.high);
    assert.deepEqual(c.states, Object.fromEntries(onPicture.map((key) => [String(key.midi), key.state])), `${where}: the keys of the check on the picture`);
    const asked = check.keys.find((key) => key.state === 'now');
    if (asked) {
      assert.ok(asked.midi >= c.low && asked.midi <= c.high, `${where}: the key asked for is on the picture`);
      const name = names[asked.midi].replace('b', '\u266d').replace('#', '\u266f');
      assert.equal(c.now, spoken(`${asked.tries > 0 ? 'Once more' : 'Now'}: ${name}, ${whereIsKey(asked.midi, name)}.`), `${where}: the key asked for, in a sentence`);
    } else {
      assert.equal(c.now, check.finished ? `${heard} of ${check.keys.length} keys heard.` : '');
    }
    assert.deepEqual(c.dots, check.keys.map((key) => [key.midi, key.state]), `${where}: the keys of the check on the whole piano`);
    // The level: the ladder of what was heard last, and the zone the check names.
    const event = fixture.heard || { level: -Infinity, notes: [] };
    assert.equal(c.ladder, '1'.repeat(ladderLit(event.level)).padEnd(LADDER.steps, '0'), `${where}: the ladder for ${event.level} dB`);
    assert.equal(c.zones, 'q'.repeat(LADDER.quiet) + 'g'.repeat(LADDER.good) + 'l'.repeat(LADDER.loud));
    assert.equal(c.level, check.level);
    assert.deepEqual(c.zoneOn, check.level === 'none' ? [] : [check.level], `${where}: the zone of the level`);
    assert.equal(c.word, { none: 'Play a key', quiet: 'Quiet', good: 'Good', loud: 'Loud' }[check.level]);
    // The lamps: under the chip of a key of the check, under the key on the picture, at the edge for a key off it.
    const lit = new Set();
    for (const note of event.notes) {
      if (check.keys.some((key) => key.midi === note.midi)) lit.add(`chip:${note.midi}`);
      if (note.midi >= c.low && note.midi <= c.high) lit.add(`key:${note.midi}`);
      else lit.add(`key:${note.midi < c.low ? 'below' : 'above'}`);
    }
    assert.deepEqual(c.lit, [...lit].sort(), `${where}: the lamps that are lit`);
    // The microphone picker: there when there is a choice, with the chosen one chosen.
    if (check.devices.length) {
      assert.deepEqual(c.devices, check.devices.map((device) => ({ id: device.id, label: device.label || 'Microphone', selected: device.selected })), `${where}: the microphones`);
    } else {
      assert.equal(c.devices, null, `${where}: no picker without a choice`);
      assert.equal(c.device, model.input.device || null);
    }
    assert.equal(c.foundTitle, check.finished ? 'Your piano' : 'Your piano, so far');
    assert.deepEqual(c.findings.map((finding) => [finding.label, finding.text]), check.findings.map((finding) => [finding.label, spoken(finding.text)]), `${where}: the findings`);
    for (const [i, finding] of c.findings.entries()) assert.equal(finding.lead, spoken(leadOf(check.findings[i].text)[0]), `${where}: the news of finding ${i} in bold`);
    if (!check.findings.length) assert.ok(c.none && c.none.startsWith('Nothing to report'), where);
    assert.deepEqual(acts, check.finished ? ['soundcheck-again', 'soundcheck-done'] : ['soundcheck-skip'], `${where}: the footer`);
    if (check.finished) assert.match(marked.foot[1].cls, /\bbrass\b/);
    assert.match(marked.words, /Nothing is recorded and nothing is sent anywhere\./);
  }

  if (page === 'trouble') {
    const trouble = model.trouble;
    const heading = troubleHeading(trouble.code);
    assert.equal(marked.band.title, heading.title, `${where}: the heading`);
    assert.equal(marked.band.mark, true, `${where}: the heading has its mark`);
    assert.equal(marked.band.titleColour, marked.band.bandInk, `${where}: the heading is in the ink of the band, not in the red of a wrong key`);
    assert.equal(marked.kind, heading.kind);
    assert.equal(marked.trouble.what, spoken(trouble.message));
    assert.equal(marked.trouble.fine, heading.kind === 'midi' ? 'Your keyboard is fine.' : 'Your piano is fine.');
    assert.equal(marked.trouble.hint, trouble.hint ? spoken(trouble.hint) : null);
    assert.equal(marked.trouble.detail, trouble.detail ? `For a bug report: ${trouble.detail}` : null);
    assert.deepEqual(marked.ways, trouble.ways, `${where}: the ways on`);
    assert.deepEqual(acts, trouble.canRetry ? ['retry'] : [], `${where}: try again only when it can help`);
    if (trouble.ways.length) assert.match(marked.words, /Or carry on without it/i);
  }

  if (page === 'summary') {
    const summary = model.summary;
    const s = marked.summary;
    assert.equal(marked.band.title, summary.title);
    assert.equal(marked.band.menu, true);
    const byEar = model.input.source === 'mic';
    const cells = tallyOf(summary, byEar);
    assert.deepEqual(s.counts.map(([key, value]) => [key, value]), cells.map((cell) => [cell.key, cell.count]), `${where}: the counts`);
    for (const [i, [, value, numeral, caption, mark]] of s.counts.entries()) {
      assert.equal(numeral, String(value), `${where}: the numeral of count ${i}`);
      assert.equal(caption, cells[i].lines.join('').trim().length ? `${cells[i].lines[0]}${cells[i].lines[1]}` : '', `${where}: the caption of count ${i}`);
      assert.equal(mark, cells[i].icon !== '', `${where}: count ${i} has its mark`);
    }
    if (!summary.timed) {
      const doubt = byEar || summary.unconfirmed > 0;
      const wanted = doubt ? ['confirmed', 'unconfirmed', 'moved'] : ['confirmed', 'moved'];
      assert.deepEqual(s.counts.map(([key]) => key).slice(0, wanted.length), wanted, `${where}: confirmed, not confirmed and moved on, each on its own`);
      const why = doubt ? ' Not confirmed means I could not be sure, never that you played it wrong.' : '';
      assert.equal(s.of, `Out of ${summary.steps} ${summary.steps === 1 ? 'step' : 'steps'}.${why}`);
    } else {
      assert.deepEqual(s.counts.slice(0, 4).map(([key]) => key), ['intime', 'early', 'late', 'missed'], `${where}: in time, early, late and missed`);
      assert.match(s.of, new RegExp(`^${summary.confirmed} of ${summary.steps} steps? confirmed${byEar ? ' by ear' : ''}\\.`));
    }
    assert.equal(s.wrong, summary.wrong, `${where}: the wrong keys`);
    if (summary.wrong === 0) assert.equal(s.wrongWords, 'No wrong keys heard on the way.');
    else if (summary.wrong === 1) assert.equal(s.wrongWords, '1 wrong key heard on the way. It does not count against you.');
    else assert.equal(s.wrongWords, `${summary.wrong} wrong keys heard on the way. They do not count against you.`);
    assert.equal(s.best, summary.best ? `Best earlier pass: ${summary.best.confirmed} of ${summary.best.steps} confirmed.` : null);
    // The marked part: every bar a button, every step of it a mark, in order, as the fixture has them.
    assert.deepEqual(s.bars.map((bar) => [bar.bar, bar.step, bar.no]), summary.bars.map((bar) => [bar.bar, bar.steps[0].step, bar.label]), `${where}: the bars`);
    assert.deepEqual(s.marks, summary.bars.map((bar) => bar.steps.map((mark) => [mark.step, mark.status, mark.wrong])), `${where}: every step with its mark`);
    assert.deepEqual(s.crosses, summary.bars.map((bar) => bar.steps.reduce((sum, mark) => sum + Math.min(3, mark.wrong), 0)), `${where}: the wrong keys over their steps`);
    for (const [i, bar] of s.bars.entries()) {
      assert.ok(bar.say.startsWith(summary.bars[i].label === 'P' ? 'Pickup bar: ' : `Bar ${summary.bars[i].label}: `) && bar.say.endsWith('. Go there.'), `${where}: the name of bar ${bar.no}`);
    }
    // One shape for one status, and no two statuses with the same shape.
    const shapes = new Map(s.shapes.map((shape) => shape.split(/:(.*)/s).slice(0, 2)));
    assert.equal(shapes.size, s.shapes.length, `${where}: a status drawn in two ways`);
    assert.equal(new Set(shapes.values()).size, shapes.size, `${where}: two statuses drawn alike`);
    for (const [status, d] of shapes) assert.equal(d, STATUS_ICON[status] ? ICONS[STATUS_ICON[status]].split('|')[0] : 'circle', `${where}: the mark of ${status} is the shared one`);
    // The loops: round the bars of the hard spots, and only those.
    const hardBars = summary.bars.filter((bar) => summary.spots.some((spot) => bar.steps[0].step >= spot.from && bar.steps[0].step <= spot.to)).map((bar) => bar.bar);
    assert.deepEqual(s.loops.flatMap((loop) => loop.bars), hardBars, `${where}: the bars inside a loop`);
    assert.deepEqual(s.bars.filter((bar) => bar.hard).map((bar) => bar.bar), hardBars);
    for (const loop of s.loops) {
      const spot = summary.spots[loop.spot];
      for (const bar of loop.bars) {
        const first = summary.bars.find((one) => one.bar === bar).steps[0].step;
        assert.ok(first >= spot.from && first <= spot.to, `${where}: bar ${bar} in the loop of spot ${loop.spot}`);
      }
    }
    // The hardest spots, each a button that loops it.
    assert.deepEqual(s.spots.map((spot) => [spot.from, spot.to, spot.names, spot.text]), summary.spots.map((spot) => [spot.from, spot.to, spoken(spot.names), spoken(spot.text)]), `${where}: the hardest spots`);
    assert.ok(s.spots.length <= 3);
    if (!summary.spots.length) assert.equal(s.none, 'No bar stood out in this pass.');
    assert.deepEqual(acts, summary.next ? ['again', 'next'] : ['again'], `${where}: again, and next when there is one`);
    assert.match(marked.foot.at(-1).cls, /\bmain\b/, `${where}: the last button of the footer is the main one`);
    if (summary.next) assert.ok(['Next', summary.next.name, `Next: ${summary.next.name}`].includes(marked.foot[1].text), `${where}: "${marked.foot[1].text}"`);
    // The legend names every status on show, and nothing else.
    const statuses = new Set(summary.bars.flatMap((bar) => bar.steps.map((mark) => mark.status)));
    const WORDS = { hit: 'confirmed', early: 'early', late: 'late', unconfirmed: 'not confirmed', skipped: 'moved on', miss: 'missed', pending: 'not played' };
    const legend = Object.keys(WORDS).filter((status) => statuses.has(status)).map((status) => WORDS[status]);
    if (summary.bars.some((bar) => bar.steps.some((mark) => mark.wrong > 0))) legend.push('wrong key');
    if (hardBars.length) legend.push('hard spot');
    assert.deepEqual(s.legend, legend, `${where}: the legend`);
  }

  if (page === 'failed') {
    assert.deepEqual(acts, ['retry']);
    assert.ok(marked.words.startsWith(spoken(model.failed.message)), where);
    if (model.failed.hint) assert.ok(marked.words.endsWith(spoken(model.failed.hint)), where);
  }
  if (page === 'loading') {
    assert.deepEqual(acts, []);
    assert.equal(marked.words, 'Loading the song.');
  }

  // Nothing of the part's own words shouts. (The title of a song is the song's.)
  const own_ = marked.words.split(model.song.title).join('').split(model.summary ? model.summary.title : '\u0000').join('');
  assert.ok(!own_.includes('!'), `${where}: an exclamation mark on the page`);
  assert.ok(!/\b(great|well done|perfect|awesome|congratulations|bravo|nice)\b/i.test(own_), `${where}: praise on the page`);
}

/** Holds what the menu shows against the Model. */
function checkMenu(seen, fixture, where) {
  const { model } = fixture;
  const menu = model.menu;
  const settings = { ...model.settings, theme: seen.theme };
  const m = seen.menu;
  assert.equal(m.title, 'Menu');
  assert.deepEqual(m.close, { first: true, firsts: 1, text: 'Close' }, `${where}: Close is where the keyboard starts`);
  const heads = ['What to do', 'Hands', 'Song map', 'At the end of a section', 'Tempo', 'Input', 'Listening', 'Sound of the app', 'Transpose', 'Theme', 'Songs', 'Your piano', 'Privacy'];
  assert.deepEqual(m.heads, menu.sections.length ? heads : heads.filter((one) => one !== 'Song map'), `${where}: the order of the menu`);
  // The choices: all offered, exactly one pressed, the pressed one ticked.
  assert.deepEqual(m.offered.mode, ['follow', 'along', 'listen']);
  assert.deepEqual(m.offered.hands, ['both', 'right', 'left']);
  assert.deepEqual(m.offered.input, model.input.midiAvailable ? ['mic', 'midi', 'keys'] : ['mic', 'keys'], `${where}: a MIDI keyboard only where the browser has one`);
  assert.deepEqual(m.offered.theme, ['auto', 'light', 'dark']);
  for (const key of ['mode', 'hands', 'theme']) assert.deepEqual(m.pressed[key], [settings[key]], `${where}: ${key}`);
  assert.deepEqual(m.pressed.input, m.offered.input.includes(settings.input) ? [settings.input] : [], `${where}: input`);
  const ticked = [`mode-${settings.mode}`, `hands-${settings.hands}`, ...(m.pressed.input.length ? [`input-${settings.input}`] : []), `theme-${settings.theme}`];
  for (const id of ticked) assert.ok(m.ticks.includes(id), `${where}: ${id} carries the tick`);
  assert.equal(m.ticks.filter((id) => /^(mode|hands|input|theme)-/.test(id)).length, ticked.length, `${where}: only what is chosen is ticked`);
  // The switches: the state as a word, and the press that would turn it.
  const switches = ['loop', 'through', 'octaves', 'accompany', 'keySounds', 'clicks', 'headphones'];
  assert.deepEqual(Object.keys(m.switches), switches);
  for (const key of switches) assert.deepEqual(m.switches[key], [String(Boolean(settings[key])), String(!settings[key]), settings[key] ? 'On' : 'Off'], `${where}: ${key}`);
  // The numbers: the value, and where each press leads.
  for (const key of ['tempo', 'transpose', 'autoAdvance']) {
    const stepper = m.steppers[key];
    assert.equal(stepper.value, settings[key], `${where}: ${key}`);
    assert.deepEqual([stepper.less.to, stepper.more.to], [stepValue(key, settings[key], -1), stepValue(key, settings[key], 1)]);
    assert.deepEqual([stepper.less.off, stepper.more.off], [settings[key] <= STEPPERS[key].min, settings[key] >= STEPPERS[key].max], `${where}: ${key} at a limit`);
    assert.ok(stepper.less.say && stepper.more.say);
  }
  const tempo = tempoWords(settings.tempo, model.song.bpm);
  assert.equal(m.steppers.tempo.text, `${tempo.text}${tempo.sub}`);
  const transpose = transposeWords(settings.transpose);
  assert.equal(m.steppers.transpose.text, `${transpose.text}${transpose.sub}`);
  assert.equal(m.steppers.autoAdvance.text, advanceWords(settings.autoAdvance));
  // The song map.
  assert.deepEqual(
    m.sections.map((section) => [section.index, section.letter, section.name, section.done, section.current]),
    menu.sections.map((section) => [section.index, section.letter, spoken(section.name), Math.round(section.done * 100), section.current]),
    `${where}: the song map`,
  );
  for (const [i, section] of m.sections.entries()) {
    const want = menu.sections[i];
    assert.equal(section.sub, `bars ${want.bars}${want.current ? ' \u00b7 you are here' : ''}`, `${where}: section ${want.letter}`);
    assert.equal(section.share, `${Math.round(want.done * 100)}% confirmed`);
    assert.equal(section.meter, `${Math.round(want.done * 100)}%`);
    assert.equal(section.pointer, want.current, `${where}: the pointer of the current section`);
  }
  assert.ok(m.mapNote.startsWith(model.screen === 'practice' || model.screen === 'summary' ? 'Tap a section to go there.' : 'Tap a section to start from it.'), where);
  assert.equal(m.wide, seen.layout.menu.w >= 520);
  assert.equal(m.mapColumns, m.wide ? 2 : 1, `${where}: the map in ${m.wide ? 'two columns' : 'one column'}`);
  // The input: its state, its warnings, the letter rows.
  if (m.pressed.input.length && model.input.source === settings.input) assert.equal(m.inputSubs[settings.input], inputWords(settings.input, model.input), `${where}: the state of the input`);
  assert.deepEqual(m.warnings, (model.input.warnings || []).map((warning) => spoken(warning.message)), `${where}: the warnings of the input`);
  assert.equal(m.letters !== null, model.input.source === 'keys', `${where}: the letter rows are explained with the screen keys`);
  // The songs and the import.
  assert.deepEqual(m.songs.map((song) => [song.id, song.title, song.current, song.forget]), menu.songs.map((song) => [song.id, spoken(song.title), song.current, song.builtIn ? null : song.id]), `${where}: the songs`);
  for (const [i, song] of m.songs.entries()) if (song.forget) assert.equal(song.forgetSay, `Forget ${menu.songs[i].title}`);
  assert.deepEqual([m.file.accept, m.file.inLabel], ['.mid,.midi', true]);
  assert.equal(m.file.disabled, Boolean(menu.importBusy));
  assert.equal(m.file.busy, Boolean(menu.importBusy));
  if (menu.importBusy) assert.deepEqual([m.said.cls, m.said.text, m.file.described], ['mn-busy', 'Reading the file.', 'mn-import-said']);
  else if (menu.importError) assert.deepEqual([m.said.cls, m.said.text, m.file.described], ['mn-err', spoken(menu.importError), 'mn-import-said'], `${where}: the error of the import`);
  else assert.deepEqual([m.said, m.file.described], [null, null]);
  // The lines the controller hands over, as they are.
  assert.equal(m.tuning, menu.tuning ? spoken(menu.tuning) : 'The tuning has not been measured yet. The sound check measures it.');
  assert.equal(m.storage, menu.storage ? spoken(menu.storage) : null);
  assert.equal(m.version, menu.version ? `Version ${menu.version}` : null);
  assert.equal(m.check.off, !canCheck(model), `${where}: the sound check again`);
  assert.match(m.words, /Your playing is analysed on this device\. Nothing is recorded and nothing is sent anywhere\./);
  const own_ = menu.songs.reduce((words, song) => words.split(song.title).join(''), m.words);
  assert.ok(!own_.includes('!'), `${where}: an exclamation mark in the menu`);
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

  // Opens a fixture at a size. The view is as large as the window, as in the app.
  async function open(name, [width, height] = [390, 844], theme = 'light') {
    await page.setViewportSize({ width, height });
    await page.goto(`${server.url}/tests/views.html?fixture=${encodeURIComponent(name)}&theme=${theme}`);
    await page.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 20000 });
    const state = await page.evaluate(() => ({ ready: document.documentElement.dataset.ready, error: window.fixture.error }));
    assert.equal(state.ready, '1', `the fixture ${name} could not be drawn: ${state.error}`);
  }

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
    test(`${name}: at eight sizes, light and dark`, async () => {
      pageErrors.length = 0;
      await open(name, SIZES[0], 'light');
      for (const theme of THEMES) {
        await page.evaluate((mode) => {
          const fx = window.fixture;
          fx.show({ ...fx.model, theme: mode, settings: { ...fx.model.settings, theme: mode } });
        }, theme);
        for (const [width, height] of SIZES) {
          const where = `${name} ${width}x${height} ${theme}`;
          await resize(width, height);
          // A sound is heard 10 to 20 times a second in the app; here once, after the page was laid out anew.
          if (fixture.heard) await page.evaluate((event) => window.fixture.view.heard(event), fixture.heard);
          const seen = await page.evaluate(inspect);
          seen.names = await page.evaluate(() => (window.fixture.display ? window.fixture.display.names : null));
          assert.deepEqual(mine(seen.errors), [], `${where}: script errors`);
          assert.deepEqual([seen.layout.width, seen.layout.height], [width, height]);
          assert.equal(seen.theme, theme);
          assert.deepEqual(seen.problems, [], `${where}: ${seen.problems.length} thing(s) wrong`);
          assert.equal(seen.onPage, fixture.model.screen !== 'practice', `${where}: the pages show`);
          assert.equal(seen.menuOpen, fixture.model.menu !== null, `${where}: the menu`);
          assert.ok(seen.checked.text > 0 && seen.checked.marks > 0 || pageOf(fixture.model) === 'loading' || pageOf(fixture.model) === 'failed', `${where}: nothing was looked at`);
          if (seen.onPage) checkPage(seen, fixture, where);
          if (seen.menuOpen) checkMenu(seen, fixture, where);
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
    assert.deepEqual([...kinds].sort(), ['.css', '.html', '.js', '.json'], 'no font, no picture, nothing but the page and its modules');
  });

  // ------------------------------------------------------------------------------------- what they do

  const actions = () => page.evaluate(() => window.fixture.actions.map((action) => ({ ...action, file: action.file ? { name: action.file.name, size: action.file.size, isFile: action.file instanceof File } : undefined })));
  const clear = () => page.evaluate(() => {
    window.fixture.actions.length = 0;
  });
  // `force`: for a control that is aria-disabled, which a finger reaches all the same (Playwright would wait for it).
  const tap = async (selector, { force = false } = {}) => {
    await clear();
    await page.locator(selector).first().click({ force });
    return actions();
  };

  test('start: the big button starts the way in chosen last, the others their own, Menu opens the menu', async () => {
    await open('start');
    assert.deepEqual(await tap('.part-pages .pg-foot button'), [{ type: 'start', input: 'mic', file: undefined }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-midi"]'), [{ type: 'start', input: 'midi', file: undefined }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-keys"]'), [{ type: 'start', input: 'keys', file: undefined }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-listen"]'), [{ type: 'listen', file: undefined }]);
    // Nothing is asked of the browser by the page itself: a tap sends an action and that is all.
    assert.equal(await page.evaluate(() => document.querySelector('.part-pages').contains(document.activeElement)), false, 'the page keeps no focus after a tap');
    assert.deepEqual(await tap('.part-pages .pg-menu'), [{ type: 'menu', open: true, file: undefined }]);
    assert.equal(await page.evaluate(() => !document.querySelector('.view-menu').hidden && document.querySelector('.part-pages').inert), true, 'the menu lies over the start page');
    await open('start-returning');
    assert.deepEqual(await tap('.part-pages .pg-foot button'), [{ type: 'start', input: 'midi', file: undefined }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-mic"]'), [{ type: 'start', input: 'mic', file: undefined }]);
    await open('pages:start-asking');
    assert.deepEqual(await tap('.part-pages .pg-foot button'), [{ type: 'start', input: 'mic', file: undefined }], 'a second tap asks again');
  });

  test('sound check: skip, check again, start playing, and the microphone picked', async () => {
    await open('soundcheck');
    assert.deepEqual(await tap('.part-pages .pg-foot button'), [{ type: 'soundcheck-skip', file: undefined }]);
    await open('soundcheck-finished');
    assert.deepEqual(await tap('.part-pages .pg-foot [data-act="soundcheck-again"]'), [{ type: 'soundcheck-again', file: undefined }]);
    assert.deepEqual(await tap('.part-pages .pg-foot [data-act="soundcheck-done"]'), [{ type: 'soundcheck-done', file: undefined }]);
    await clear();
    await page.locator('.part-pages select').selectOption('usb-1');
    assert.deepEqual(await actions(), [{ type: 'pick-mic', id: 'usb-1', file: undefined }]);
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
      const before = document.querySelector('.part-pages .pill').dataset.mic;
      fx.show({ ...fx.model, input: { ...fx.model.input, status: 'recovering' } });
      const after = document.querySelector('.part-pages .pill');
      return { before, after: after.dataset.mic, word: after.textContent, same: select === document.querySelector('.part-pages select'), focus: document.activeElement === select };
    });
    assert.deepEqual(kept, { before: 'listening', after: 'recovering', word: 'Coming back', same: true, focus: true });
  });

  test('trouble: try again, and every way on', async () => {
    await open('trouble-permission-denied');
    assert.deepEqual(await tap('.part-pages .pg-foot button'), [{ type: 'retry', file: undefined }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-midi"]'), [{ type: 'start', input: 'midi', file: undefined }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-keys"]'), [{ type: 'start', input: 'keys', file: undefined }]);
    assert.deepEqual(await tap('.part-pages [data-id="way-listen"]'), [{ type: 'listen', file: undefined }]);
    await open('trouble-midi-unsupported');
    assert.equal(await page.locator('.part-pages .pg-foot button').count(), 0, 'nothing to try again');
    assert.deepEqual(await tap('.part-pages [data-id="way-mic"]'), [{ type: 'start', input: 'mic', file: undefined }]);
    await open('failed');
    assert.deepEqual(await tap('.part-pages .pg-foot button'), [{ type: 'retry', file: undefined }]);
  });

  test('summary: again, next, a hard spot looped, a bar gone to, the menu', async () => {
    await open('summary');
    const summary = given.summary.model.summary;
    assert.deepEqual(await tap('.part-pages [data-act="again"]'), [{ type: 'again', file: undefined }]);
    assert.deepEqual(await tap('.part-pages [data-act="next"]'), [{ type: 'next', file: undefined }]);
    assert.deepEqual(await tap('.part-pages .spot'), [{ type: 'loop-spot', from: summary.spots[0].from, to: summary.spots[0].to, file: undefined }]);
    const bar = summary.bars[4];
    assert.deepEqual(await tap(`.part-pages .mp-bar[data-bar="${bar.bar}"]`), [{ type: 'seek', step: bar.steps[0].step, file: undefined }]);
    assert.deepEqual(await tap('.part-pages .pg-menu'), [{ type: 'menu', open: true, file: undefined }]);
    await open('summary-end-of-song');
    assert.equal(await page.locator('.part-pages [data-act="next"]').count(), 0, 'nothing comes after the song');
    assert.deepEqual(await tap('.part-pages [data-act="again"]'), [{ type: 'again', file: undefined }]);
  });

  test('the menu: every choice is a set action; sections, songs, the sound check and Close send their own', async () => {
    await open('menu-import-error');
    const body = '.part-menu';
    assert.deepEqual(await tap(`${body} [data-id="mode-along"]`), [{ type: 'set', key: 'mode', value: 'along', file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="hands-left"]`), [{ type: 'set', key: 'hands', value: 'left', file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="input-keys"]`), [{ type: 'set', key: 'input', value: 'keys', file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="sw-loop"]`), [{ type: 'set', key: 'loop', value: true, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="sw-through"]`), [{ type: 'set', key: 'through', value: true, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="sw-octaves"]`), [{ type: 'set', key: 'octaves', value: true, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="sw-accompany"]`), [{ type: 'set', key: 'accompany', value: true, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="sw-keySounds"]`), [{ type: 'set', key: 'keySounds', value: false, file: undefined }], 'a switch that is on sends off');
    assert.deepEqual(await tap(`${body} [data-id="sw-clicks"]`), [{ type: 'set', key: 'clicks', value: false, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="sw-headphones"]`), [{ type: 'set', key: 'headphones', value: true, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="tempo-less"]`), [{ type: 'set', key: 'tempo', value: 0.95, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="tempo-more"]`, { force: true }), [], 'at its limit a number does nothing');
    assert.deepEqual(await tap(`${body} [data-id="transpose-less"]`), [{ type: 'set', key: 'transpose', value: -1, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="transpose-more"]`), [{ type: 'set', key: 'transpose', value: 1, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="autoAdvance-more"]`), [{ type: 'set', key: 'autoAdvance', value: 4, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="autoAdvance-less"]`), [{ type: 'set', key: 'autoAdvance', value: 2, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="section-3"]`), [{ type: 'section', index: 3, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="song-1"]`), [{ type: 'song', id: 'imported', file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="forget-1"]`), [{ type: 'forget-song', id: 'imported', file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="check"]`), [{ type: 'soundcheck-again', file: undefined }]);
    // The theme is a set action like any other (the fixture page answers it by changing the theme).
    assert.deepEqual(await tap(`${body} [data-id="theme-dark"]`), [{ type: 'set', key: 'theme', value: 'dark', file: undefined }]);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    assert.equal(await page.locator(`${body} [data-id="theme-dark"]`).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await tap(`${body} [data-id="close"]`), [{ type: 'menu', open: false, file: undefined }]);
    assert.equal(await page.evaluate(() => document.querySelector('.view-menu').hidden), true);

    await open('pages:menu-start');
    assert.deepEqual(await tap(`${body} [data-id="check"]`, { force: true }), [], 'no sound check without the microphone: the button says why and does nothing');
    assert.match(await page.locator(`${body} [data-id="check"]`).innerText(), /It needs the microphone/);
    await open('pages:menu-limits');
    assert.deepEqual(await tap(`${body} [data-id="tempo-less"]`, { force: true }), []);
    assert.deepEqual(await tap(`${body} [data-id="tempo-more"]`), [{ type: 'set', key: 'tempo', value: 0.45, file: undefined }]);
    assert.deepEqual(await tap(`${body} [data-id="transpose-more"]`, { force: true }), []);
    assert.deepEqual(await tap(`${body} [data-id="autoAdvance-more"]`, { force: true }), []);
  });

  test('the menu: a MIDI file is handed over as it is, and the same file can be chosen twice', async () => {
    await open('menu');
    const input = page.locator('.part-menu input[type="file"]');
    for (let round = 0; round < 2; round++) {
      await clear();
      await input.setInputFiles({ name: 'tune.mid', mimeType: 'audio/midi', buffer: Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6]) });
      assert.deepEqual(await actions(), [{ type: 'import', file: { name: 'tune.mid', size: 8, isFile: true } }], `round ${round + 1}`);
      assert.equal(await input.evaluate((el) => el.value), '', 'the field is emptied, so that the same file is a change again');
    }
    // The label is what is seen and pressed; the field itself is hidden but can be reached with the keyboard.
    await input.focus();
    assert.equal(await page.evaluate(() => document.activeElement.type), 'file');
    const ring = await page.evaluate(() => getComputedStyle(document.querySelector('.part-menu .mn-file')).outlineStyle);
    assert.equal(ring, 'solid', 'the label shows where the keyboard is');
    await open('pages:menu-busy');
    assert.equal(await page.locator('.part-menu input[type="file"]').isDisabled(), true, 'no second file while one is read');
  });

  test('the menu and the keyboard: Close first, Tab stays inside, a control that is redrawn keeps the focus', async () => {
    await open('summary');
    // The view knows the keyboard by its Tab key: the first stop on the summary is Menu.
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains('pg-menu')), true, 'Menu is the first stop of the summary');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'close', 'opened from the keyboard, the menu starts at Close');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.querySelector('.part-menu').contains(document.activeElement) && document.activeElement.dataset.id !== 'close'), true, 'Shift+Tab goes to the last control of the menu');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'close');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'mode-follow');
    // The control under the keyboard is written again (its block changed): the same control has the focus after it.
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'mode-along');
    await page.evaluate(() => {
      const fx = window.fixture;
      window.heldBefore = document.activeElement;
      fx.show({ ...fx.model, settings: { ...fx.model.settings, mode: 'along' } });
    });
    const after_ = await page.evaluate(() => ({ id: document.activeElement.dataset.id, pressed: document.activeElement.getAttribute('aria-pressed'), same: document.activeElement === window.heldBefore, there: document.activeElement.isConnected }));
    assert.deepEqual(after_, { id: 'mode-along', pressed: 'true', same: false, there: true });
    // Escape is the view's: it sends the action, and the focus goes back to the button that opened the menu.
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.querySelector('.view-menu').hidden), true);
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains('pg-menu')), true, 'the focus is back on Menu');
  });

  test('the pages and the keyboard: every control can be reached and pressed, and one that is redrawn keeps the focus', async () => {
    await open('soundcheck-finished');
    // Tab from the top: what scrolls, then the controls in the order they are read.
    const order = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      order.push(await page.evaluate(() => {
        const el = document.activeElement;
        return el.dataset.id || el.getAttribute('role') || el.tagName;
      }));
    }
    assert.deepEqual(order, ['region', 'pick-mic', 'again', 'main']);
    await clear();
    await page.keyboard.press('Enter');
    assert.deepEqual(await actions(), [{ type: 'soundcheck-done', file: undefined }]);
    // The footer is written again while "Start playing" has the focus.
    const kept = await page.evaluate(() => {
      const fx = window.fixture;
      const before_ = document.activeElement;
      const check = fx.model.soundcheck;
      fx.show({ ...fx.model, soundcheck: { ...check, finished: false } });
      const lost = document.activeElement;
      fx.show({ ...fx.model, soundcheck: { ...check, finished: true } });
      return { before: before_.dataset.id, between: lost.dataset.id || lost.tagName, after: document.activeElement.dataset.id };
    });
    assert.deepEqual(kept, { before: 'main', between: 'main', after: 'main' }, 'Skip takes the place of Start playing, and the focus with it');
    // What scrolls is scrolled by the keyboard.
    await open('summary-end-of-song', [390, 664]);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('role')), 'region');
    await page.keyboard.press('PageDown');
    await page.waitForFunction(() => document.activeElement.scrollTop > 100, null, { timeout: 5000 });
  });

  test('nothing is written again that did not change; a sound changes classes only', async () => {
    for (const name of ['start', 'soundcheck', 'trouble-no-microphone', 'summary', 'menu', 'pages:menu-keys']) {
      await open(name);
      const counted = await page.evaluate(() => {
        const fx = window.fixture;
        const roots = [document.querySelector('.part-pages'), document.querySelector('.part-menu')];
        const records = [];
        const own = (record) => !(roots.includes(record.target) && record.type === 'attributes' && !/^(class|data-)/.test(record.attributeName));
        const observer = new MutationObserver((list) => records.push(...list.filter(own)));
        for (const root of roots) observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
        // The same Model again, as a new object (the controller renders after every event), and a copy of its parts.
        fx.view.render({ ...fx.model });
        fx.view.render({ ...fx.model, settings: { ...fx.model.settings }, input: { ...fx.model.input } });
        records.push(...observer.takeRecords().filter(own));
        const same = records.length;
        fx.view.heard({ level: -30, notes: [{ midi: 58, strength: 0.7 }] });
        fx.view.heard({ level: -12, notes: [{ midi: 34, strength: 0.7 }, { midi: 100, strength: 0.4 }] });
        fx.view.heard({ level: -90, notes: [] });
        records.push(...observer.takeRecords().filter(own));
        observer.disconnect();
        const heard = records.slice(same);
        return { same, heard: heard.length, kinds: [...new Set(heard.map((record) => `${record.type}:${record.attributeName}`))] };
      });
      assert.equal(counted.same, 0, `${name}: ${counted.same} changes for a Model that did not change`);
      if (name === 'soundcheck') {
        assert.ok(counted.heard > 0, 'the sound check shows what is heard');
        assert.deepEqual(counted.kinds, ['attributes:class'], 'by classes only');
      } else {
        assert.equal(counted.heard, 0, `${name}: a sound changed the page`);
      }
    }
  });

  test('the sound check on a phone: which key, which are heard and that anything is, without scrolling', async () => {
    // Both hands are at the piano then. (On its side the level may go under the footer: the lamps say that it hears.)
    for (const [size, seen] of [[[360, 640], ['.sc-now', '.chips', '.ladder']], [[390, 844], ['.sc-now', '.chips', '.ladder', '.kb']],
      [[844, 390], ['.sc-now', '.chips', '.kb']]]) {
      await open('soundcheck', size);
      const below = await page.evaluate((selectors) => {
        const foot = document.querySelector('.pg-foot').getBoundingClientRect().top;
        return selectors.filter((selector) => document.querySelector(`.part-pages ${selector}`).getBoundingClientRect().bottom > foot);
      }, seen);
      assert.deepEqual(below, [], `${size.join('x')}: under the footer`);
    }
  });

  test('the sound check follows what is heard: the ladder and the lamps, and nothing stays lit', async () => {
    await open('soundcheck', [1024, 768]);
    const read = () => page.evaluate(() => ({
      ladder: [...document.querySelectorAll('.part-pages .ladder i')].filter((el) => el.classList.contains('on')).length,
      lit: [...document.querySelectorAll('.part-pages [data-lamp].on')].map((el) => `${el.tagName === 'I' ? 'chip' : 'key'}:${el.dataset.lamp}`).sort(),
    }));
    const hear = (level, ...keys) => page.evaluate((event) => window.fixture.view.heard(event), { level, notes: keys.map((midi) => ({ midi, strength: 0.6 })) });
    await hear(-20, 58, 60);
    assert.deepEqual(await read(), { ladder: 9, lit: ['chip:58', 'key:58', 'key:60'] });
    await hear(-3, 34);
    const low = await read();
    assert.equal(low.ladder, 13);
    assert.deepEqual(low.lit.filter((lamp) => lamp.startsWith('chip')), ['chip:34']);
    assert.ok(low.lit.includes('key:34') || low.lit.includes('key:below'), 'a key off the picture lights the edge it lies beyond');
    await hear(-60, 107);
    assert.deepEqual(await read(), { ladder: 1, lit: ['key:above'] });
    await hear(-100);
    assert.deepEqual(await read(), { ladder: 0, lit: [] });
    // Garbage does no harm.
    await page.evaluate(() => {
      window.fixture.view.heard({ level: NaN, notes: [{ midi: NaN, strength: 1 }, null, { midi: 61.4, strength: 1 }] });
      window.fixture.view.heard({});
    });
    assert.deepEqual(mine(await page.evaluate(() => window.fixture.errors)), []);
    // The Model changes while a key still sounds: the microphone reports something, or the app was not sure and
    // asks once more (only the chips are written anew). What is lit stays lit, on the chip and in the picture
    // alike, and goes out with the sound; the ladder comes down whole.
    const still = await page.evaluate(() => {
      const fx = window.fixture;
      const read = () => ({
        ladder: [...document.querySelectorAll('.part-pages .ladder i')].map((el) => (el.classList.contains('on') ? '1' : '0')).join(''),
        lit: [...document.querySelectorAll('.part-pages [data-lamp].on')].map((el) => `${el.tagName === 'I' ? 'chip' : 'key'}:${el.dataset.lamp}`).sort(),
      });
      const withKeys = (change) => ({ ...fx.model, soundcheck: { ...fx.model.soundcheck, keys: fx.model.soundcheck.keys.map(change) } });
      const out = {};
      fx.show(withKeys((key) => (key.state === 'now' ? { ...key, tries: 0 } : key)));
      out.word = document.querySelector('.part-pages .chip.now .chip-word').textContent;
      fx.view.heard({ level: -20, notes: [{ midi: 58, strength: 0.6 }, { midi: 60, strength: 0.6 }] });
      out.before = read();
      fx.show({ ...fx.model, input: { ...fx.model.input, status: 'recovering' } });
      out.micChanged = read();
      fx.view.heard({ level: -40, notes: [{ midi: 58, strength: 0.3 }] });
      out.fading = read();
      const chip = document.querySelector('.part-pages .chip.now');
      const lamp = document.querySelector('.part-pages svg.kb [data-lamp="58"]');
      fx.show(withKeys((key) => (key.state === 'now' ? { ...key, tries: 1 } : key)));
      out.wordAgain = document.querySelector('.part-pages .chip.now .chip-word').textContent;
      out.chipsAnew = chip !== document.querySelector('.part-pages .chip.now');
      out.pictureKept = lamp === document.querySelector('.part-pages svg.kb [data-lamp="58"]');
      out.asked = read();
      fx.view.heard({ level: -100, notes: [] });
      out.after = read();
      return out;
    });
    assert.deepEqual([still.word, still.wordAgain], ['Now', 'Once more']);
    assert.deepEqual(still.before, { ladder: '1111111110000', lit: ['chip:58', 'key:58', 'key:60'] });
    assert.deepEqual(still.micChanged, still.before, 'a word from the microphone changes nothing that is lit');
    assert.deepEqual(still.fading.lit, ['chip:58', 'key:58'], 'the key that stopped goes out though the page was written in between');
    assert.match(still.fading.ladder, /^1+0+$/);
    assert.ok(still.fading.ladder.indexOf('0') < 9 && still.fading.ladder.indexOf('0') > 0, `the ladder came down whole: ${still.fading.ladder}`);
    assert.ok(still.chipsAnew && still.pictureKept, 'only the chips were written anew');
    assert.deepEqual(still.asked, still.fading, 'the new chip takes the light of the key in the picture');
    assert.deepEqual(still.after, { ladder: '0000000000000', lit: [] }, 'and everything goes out with the sound');
    // A new state of the check (a key confirmed) keeps the page and moves the chips on.
    const moved = await page.evaluate(() => {
      const fx = window.fixture;
      const body = document.querySelector('.part-pages .pg-body');
      const check = fx.model.soundcheck;
      fx.show({ ...fx.model, soundcheck: { ...check, keys: check.keys.map((key) => (key.midi === 58 ? { ...key, state: 'done' } : key.midi === 73 ? { ...key, state: 'now' } : key)) } });
      return { same: body === document.querySelector('.part-pages .pg-body'), chips: [...document.querySelectorAll('.part-pages .chip')].map((el) => el.dataset.state), now: document.querySelector('.part-pages .k.now').dataset.key };
    });
    assert.deepEqual(moved, { same: true, chips: ['done', 'done', 'now', 'todo'], now: '73' });
  });

  test('a page keeps its place while it is on show, and a new page starts at its top', async () => {
    await open('summary-end-of-song', [390, 664]);
    const result = await page.evaluate(() => {
      const fx = window.fixture;
      const scroller = () => document.querySelector('.part-pages .pg-body');
      scroller().scrollTop = 900;
      const first = scroller();
      fx.view.render({ ...fx.model, notice: { id: 7, text: 'Saved.' } });
      const kept = scroller().scrollTop;
      const same = first === scroller();
      fx.show({ ...fx.model, screen: 'failed', summary: null, practice: null, failed: { message: 'The song could not be loaded.', hint: '' } });
      return { kept, same, page: document.querySelector('.part-pages').dataset.page, top: scroller().scrollTop };
    });
    assert.deepEqual(result, { kept: 900, same: true, page: 'failed', top: 0 });
  });

  test('the sound check over, its findings are in view without a hand on the page; begun again, so are the keys', async () => {
    // Where the parts of the page stand in the window it scrolls in, once it has come to rest.
    const atRest = () => page.evaluate(async () => {
      const scroller = document.querySelector(window.fixture.view.layout().page.low ? '.part-pages .pg-main' : '.part-pages .pg-body');
      for (let last = -1; last !== scroller.scrollTop;) {
        last = scroller.scrollTop;
        await new Promise((resolve) => { setTimeout(resolve, 120); });
      }
      const view = scroller.getBoundingClientRect();
      const place = (selector) => {
        const box = document.querySelector(`.part-pages ${selector}`).getBoundingClientRect();
        return { above: view.top - box.top, below: box.bottom - view.bottom, height: box.height };
      };
      const pushed = [];
      for (let el = scroller.parentElement; el; el = el.parentElement) if (el.scrollTop) pushed.push(el.className || el.tagName);
      return {
        top: scroller.scrollTop, height: view.height, pushed,
        heading: place('.sc-found h2'), findings: place('[data-slot="found"]'), chips: place('.chips'),
      };
    });
    const show = (over) => page.evaluate((finished) => {
      const fx = window.fixture;
      const keys = fx.model.soundcheck.keys.map((key, i) => ({ ...key, state: finished ? 'done' : i ? 'todo' : 'now', tries: 0 }));
      const findings = [{ label: 'Tuning', text: '18 cents flat. I have tuned my ear to it.' }, { label: 'Low notes', text: 'Low notes come through.' }];
      fx.show({ ...fx.model, soundcheck: { ...fx.model.soundcheck, keys, findings: finished ? findings : [], finished } });
    }, over);
    for (const reducedMotion of [null, 'reduce']) {
      await page.emulateMedia({ reducedMotion });
      for (const size of SIZES) {
        const where = `${size.join('x')}${reducedMotion ? ' without motion' : ''}`;
        await open('pages:soundcheck-first', size);
        await show(true);
        if (reducedMotion) {
          const waits = await page.evaluate(() => getComputedStyle(document.querySelector('.part-pages .pg-body')).scrollBehavior);
          assert.equal(waits, 'auto', `${where}: the page is there at once`);
        }
        const over = await atRest();
        assert.ok(over.heading.above <= 0.5, `${where}: the heading of the findings is in view: ${JSON.stringify(over)}`);
        assert.ok(over.findings.below <= 0.5, `${where}: so are the findings: ${JSON.stringify(over)}`);
        assert.ok(over.chips.above < over.chips.height, `${where}: and how the keys went, in part at least: ${JSON.stringify(over)}`);
        assert.deepEqual(over.pushed, [], `${where}: nothing around the page has moved`);
        // It moves on once: whoever scrolls it back to the keys keeps them, though the page is drawn again.
        await page.evaluate(() => {
          const fx = window.fixture;
          document.querySelector(fx.view.layout().page.low ? '.part-pages .pg-main' : '.part-pages .pg-body').scrollTo({ top: 0, behavior: 'instant' });
          fx.show({ ...fx.model, soundcheck: { ...fx.model.soundcheck, level: 'quiet' } });
        });
        assert.equal((await atRest()).top, 0, `${where}: it moves on once`);
        await show(false);
        await show(true);
        assert.equal((await atRest()).top, over.top, `${where}: and when the next check is over`);
        await show(false);
        assert.equal((await atRest()).top, 0, `${where}: again from the top`);
      }
      // More findings than the window holds: from their heading on.
      await open('soundcheck-finished', [360, 640]);
      const long = await atRest();
      assert.ok(long.findings.height > long.height - 60 && long.findings.below > 0, 'more than fits');
      assert.ok(long.heading.above <= 0.5 && long.heading.above > -40, `from their heading on: ${JSON.stringify(long)}`);
      assert.deepEqual(long.pushed, [], 'nothing around the page has moved');
    }
    await page.emulateMedia({ reducedMotion: null });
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
      const state = { model: { ...fx.model, menu: fx.tools.menu(fx.model.chart, fx.model.practice) }, layout: fx.layout, display: fx.display, letters: null };
      pages.update(state);
      menu.update(state);
      out.page = pagesRoot.dataset.page;
      out.bars = pagesRoot.querySelectorAll('.mp-bar').length;
      out.sections = menuRoot.querySelectorAll('.mn-section').length;
      pagesRoot.querySelector('[data-act="again"]').click();
      menuRoot.querySelector('[data-id="sw-loop"]').click();
      // The menu is not drawn for a Model without one, and a page it does not know is the loading page.
      menu.update({ ...state, model: { ...state.model, menu: null } });
      out.keptWithoutMenu = menuRoot.querySelectorAll('.mn-section').length;
      pages.update({ ...state, model: { ...state.model, screen: 'somewhere-new' } });
      out.unknown = pagesRoot.dataset.page;
      pages.heard({ level: -20, notes: [{ midi: 60, strength: 1 }] });
      pages.update({ ...state, model: { ...state.model, screen: 'loading', chart: null }, display: null });
      out.loading = pagesRoot.textContent.includes('Loading the song.');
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
    assert.equal(result.unknown, 'loading');
    assert.equal(result.loading, true);
    assert.deepEqual(result.styles, [null, null], 'the roots get no inline style');
    assert.deepEqual(result.left, { children: 0, classes: ['view-screen part-pages', 'part part-menu view-menu-sheet'], data: [[], []] });
    assert.equal(result.afterDestroy, 0);
    assert.deepEqual(mine(await page.evaluate(() => window.fixture.errors)), []);
  });

  test('the theme and the system: the dark tokens reach both parts, and reduced motion changes nothing that is shown', async () => {
    await open('pages:menu-along', [1440, 900], 'dark');
    const dark = await page.evaluate(() => ({
      ground: getComputedStyle(document.querySelector('.part-menu .mn')).backgroundColor,
      ink: getComputedStyle(document.querySelector('.part-menu .mn')).color,
      pressed: getComputedStyle(document.querySelector('.part-menu [data-id="mode-along"]')).backgroundColor,
    }));
    assert.deepEqual(dark, { ground: 'rgb(13, 17, 22)', ink: 'rgb(244, 242, 232)', pressed: 'rgb(244, 242, 232)' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open('soundcheck');
    const still = await page.evaluate(() => [...document.querySelectorAll('.part-pages *')].filter((el) => {
      const style = getComputedStyle(el);
      return style.animationName !== 'none' || parseFloat(style.transitionDuration) > 0;
    }).length);
    assert.equal(still, 0, 'nothing of the pages moves');
    await page.emulateMedia({ reducedMotion: null });
  });
});
