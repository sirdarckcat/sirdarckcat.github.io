// The songs (view-songs.js), and what the view does with their sheet (view.js): what the list says, the opening of files, a
// title changed and a song deleted, by hand and by keyboard; that nobody loses what they type when the list changes under
// them; the ways in and out, between the menu and the songs too; taps that come late; and files dropped on the page.
//
// The words and widths are looked at in Node, the rest in a browser (Chromium, through Playwright) on the fixture page:
// hand-written Models go in, actions come out. That everything has its place, its size and its contrast at every size of a
// window is looked at with the menu and the pages, in view-pages.test.mjs.
// Run with: node --test piano/tests/view-songs.test.mjs
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chartFacts } from '../view-data.js';
import { layoutFor } from '../view-layout.js';
import { bandWords, keptLine, lengthText, lossLine, songLine } from '../view-songs.js';
import { ACCENTED, cutAway } from './fixtures/cut-away.js';
import { fixtures, MARKUP, RIGHT_TO_LEFT, SONGS_FIXTURE_NAMES } from './fixtures/models-songs.js';
import { fixtureTools } from './fixtures/models.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(pianoDir, file), 'utf8');
const given = fixtures(fixtureTools(songFrom(readFileSync(SONG_FILE))));

// ------------------------------------------------------------------------------------------ words and widths

test('lengthText: a length as a clock says it, with hours only where there are some', () => {
  for (const [seconds, text] of [[0.4, '0:01'], [58, '0:58'], [59.6, '1:00'], [185, '3:05'], [3599.7, '1:00:00'], [3729, '1:02:09']]) {
    assert.equal(lengthText(seconds), text);
  }
});

test('songLine: what is known of a song, and nothing of what is not', () => {
  const song = { id: 'a', title: 'A', seconds: 0, lyrics: false, kept: true, current: false };
  const line = (more) => songLine({ ...song, ...more }).replaceAll('\u00a0', ' ');
  assert.equal(line({}), '');
  assert.equal(line({ seconds: 185 }), '3:05');
  assert.equal(line({ lyrics: true }), 'With lyrics', 'it begins with a capital whatever comes first');
  assert.equal(line({ seconds: 185, current: true }), '3:05 \u00b7 on the stand');
  assert.equal(
    line({ seconds: 185, lyrics: true, kept: false, current: true }),
    '3:05 \u00b7 with lyrics \u00b7 until this page is closed \u00b7 on the stand',
  );
  assert.match(songLine({ ...song, seconds: 185, lyrics: true }), /\u00a0\u00b7 /, 'a line may end after a dot and never begins with one');
});

test('keptLine: that songs are kept is said only where one is, and of a list of others not that the browser keeps none', () => {
  const [kept, loose] = [{ kept: true }, { kept: false }];
  for (const songs of [[kept], [loose, kept]]) assert.match(keptLine(songs), /^Songs you open are kept in this browser on this device\./);
  assert.equal(keptLine([loose, loose]), 'Nothing in this list is kept in this browser. It stays until this page is closed.');
});

test('lossLine: before a song is deleted it is said what goes with it, its recordings too where there are any', () => {
  const [only, loose] = ['The copy in this browser may be the only one you have.', 'It would stay only until this page is closed.'];
  for (const [kept, why] of [[true, only], [false, loose]]) {
    assert.equal(lossLine({ kept, takes: 0 }), why);
    assert.equal(lossLine({ kept, takes: 1 }), `${why} Its recording goes too.`);
    assert.equal(lossLine({ kept, takes: 5 }), `${why} Its 5 recordings go too.`);
  }
});

test('bandWords: Close has its word before Menu has, and more of them never come with less room', () => {
  const facts = { ...chartFacts(null), screenKeys: false, names: 'letters', pause: true, score: 'names', chordNames: false };
  const at = (width) => ['none', 'close', 'both'].indexOf(bandWords(layoutFor(width, 844, facts)));
  assert.deepEqual([at(320), at(390), at(560)], [0, 1, 2], 'two marks on the narrowest phone');
  for (let width = 330, last = at(320); width < 560; width += 10) {
    assert.ok(at(width) >= last, `${width} px`);
    last = at(width);
  }
});

test('the sources: no timers, nothing read or stored, one live region, and a style sheet that keeps to its own', () => {
  const source = read('view-songs.js');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
  assert.doesNotMatch(code, /\b(setTimeout|setInterval|requestAnimationFrame|localStorage|indexedDB|FileReader|fetch)\b|\.arrayBuffer\(/);
  assert.doesNotMatch(code, /\bwindow\b|\bdocument\b/, 'it knows the document only through its root');
  assert.equal(code.match(/aria-live|role="(status|alert|log)"/g).length, 1);
  const imported = [...code.matchAll(/\bfrom '([^']+)'/g)].map(([, from]) => from);
  assert.deepEqual(imported, ['./view-glyphs.js', './view-list.js', './view-text.js']);
  for (const { index, 1: name } of source.matchAll(/^export (?:function|const) (\w+)/gm)) {
    assert.ok(source.slice(0, index).trimEnd().endsWith('*/'), `${name} has no JSDoc`);
  }
  const css = read('view-songs.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /@media|@container|@import|url\(|font-family/);
  const selectors = css.split('}').map((rule) => rule.split('{')[0].trim()).filter(Boolean).flatMap((all) => all.split(','));
  for (const one of selectors) assert.match(one.trim(), /^\.(part-songs|view-drop)\b/);
  const written = ['view-songs.js', 'view-list.js', 'view-text.js', 'view-glyphs.js', 'view.js'].map(read).join('\n');
  const names = new Set([...css.matchAll(/\.([a-z][\w-]*)/gi)].map(([, name]) => name));
  assert.deepEqual([...names].filter((name) => !new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(written)), [], 'classes nobody writes');
});

// ------------------------------------------------------------------------------------------ in the browser

let server = null;
let browser = null;

before(async () => {
  server = await startServer(pianoDir);
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.close();
});

// RUNS IN THE PAGE. `songs`: what the sheet says and where the focus is, and what a controller would show next.
function follow() {
  const { fixture } = window;
  const root = document.querySelector('.part-songs');
  let last = -Infinity;
  const note = () => { last = performance.now(); };
  window.addEventListener('pointerdown', note, true);
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
  const song = (li) => {
    const [title, edit] = ['.sn-title', '.sn-edit'].map((selector) => li.querySelector(selector));
    return {
      id: li.dataset.song, title: title && title.textContent, sub: text(li.querySelector('.mn-t > span')),
      current: Boolean(li.querySelector('[data-act="song"][aria-current="true"]')), edit: edit && edit.getAttribute('aria-label'),
    };
  };
  window.songs = {
    root,
    // A press right after another, or after a change, at the same place is taken for one that was meant for what was there.
    calm: () => performance.now() - last > 500,
    items: () => [...root.querySelectorAll('.sn-list > li')],
    item: (id) => window.songs.items().find((li) => li.dataset.song === id),
    read: () => ({
      open: shown(root), heading: text(root.querySelector('.mn-title')), file: shown(root.querySelector('.sn-file')),
      said: [...root.querySelectorAll('[data-slot="said"] > p')].map((el) => [el.className, text(el)]),
      kept: shown(root.querySelector('[data-slot="kept"]')) ? text(root.querySelector('[data-slot="kept"]')) : null,
      songs: window.songs.items().filter(shown).map(song),
    }),
    // The control with the focus, by its data-id; 'the sheet' for the sheet itself.
    focus() {
      const at = document.activeElement;
      if (at === root) return 'the sheet';
      return root.contains(at) ? at.dataset.id : 'outside';
    },
    // What is being edited: the text in the field with the selection in it, or that it is being asked about.
    editing() {
      const [li, ...more] = root.querySelectorAll('.sn-edited');
      if (!li || more.length) return more.length ? 'two at a time' : null;
      const field = li.querySelector('input');
      const state = field ? [field.value, field.selectionStart, field.selectionEnd] : ['asked'];
      return [li.dataset.song, ...state, ...[...li.querySelectorAll('button[aria-disabled="true"]')].map(text)];
    },
    // The list as another tab has left it, or anything else of the menu.
    change(more) {
      note();
      fixture.show({ ...fixture.model, menu: { ...fixture.model.menu, ...more } });
    },
    sent: () => fixture.actions.splice(0)
      .map(({ files, ...action }) => (files ? { ...action, files: files.map(({ name }) => name) } : action)),
  };
}

// Opens a fixture in a window of its own, hands the page to `run`, and sees to it that nothing went wrong in it by itself.
async function on(fixture, { size = [390, 844], touch = false } = {}, run) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, hasTouch: touch, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const thrown = [];
    page.on('pageerror', (error) => thrown.push(error.message));
    await page.goto(`${server.url}/tests/views.html?fixture=${encodeURIComponent(fixture)}&theme=light`);
    await page.waitForFunction(() => Boolean(document.documentElement.dataset.ready), null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => window.fixture.error), null, `the fixture ${fixture} could not be drawn`);
    await page.evaluate(follow);
    await run(page);
    assert.deepEqual([...thrown, ...await page.evaluate(() => window.fixture.errors)], [], 'something in the page failed');
  } finally {
    await context.close();
  }
}

const sheet = (page) => page.evaluate(() => window.songs.read());
const focus = (page) => page.evaluate(() => window.songs.focus());
const editing = (page) => page.evaluate(() => window.songs.editing());
const sent = (page) => page.evaluate(() => window.songs.sent());
const control = (page, id) => page.locator(`.part-songs [data-id="${id}"]`);
// With the mouse, as calmly as a person presses one thing after the other.
async function press(page, id) {
  await page.waitForFunction(() => window.songs.calm());
  await control(page, id).click();
}
// With the keyboard: Enter is given to a control that was reached with Tab.
async function enter(page, id) {
  await page.keyboard.press('Tab');
  await control(page, id).focus();
  await page.keyboard.press('Enter');
}
const midi = (name) => ({ name, mimeType: 'audio/midi', buffer: Buffer.from('MThd') });

const CLOSE = { type: 'menu', open: false };
const SONGS = { type: 'menu', open: true, at: 'songs' };

test('every song with what is known of it, the last used first; titles are text, whatever is in them', async () => {
  for (const name of SONGS_FIXTURE_NAMES.filter((one) => !given[one].press)) {
    await on(`songs:${name}`, {}, async (page) => {
      const { menu } = given[name].model;
      const seen = await sheet(page);
      assert.deepEqual([seen.open, seen.heading, seen.file], [true, 'Songs', true], name);
      assert.deepEqual(seen.songs, menu.songs.map((song) => ({
        id: song.id, title: song.title, sub: songLine(song).replaceAll('\u00a0', ' '), current: song.current, edit: `Edit ${song.title}`,
      })), name);
      assert.equal(seen.kept, menu.songs.length ? keptLine(menu.songs) : null, name);
      assert.deepEqual(seen.said, [
        ...(menu.importBusy ? [['mn-busy', 'Reading MIDI files.']] : []),
        ...(menu.imported ? [['mn-came', menu.imported]] : []), ...(menu.importError ? [['mn-err', menu.importError]] : []),
      ], name);
      if (name !== 'long') return;
      const odd = await page.evaluate((title) => {
        const at = window.songs.items().find((li) => li.querySelector('.sn-title').textContent === title);
        const [name_, sub] = ['.sn-title', '.mn-t > span'].map((one) => getComputedStyle(at.querySelector(one)).direction);
        // In the field of a song that is edited, and where it is asked whether it is to go.
        const edited = window.songs.items().map((li) => {
          li.querySelector('.sn-edit').click();
          const { value } = li.querySelector('input');
          li.querySelector('[data-act="ask"]').click();
          return [value, li.querySelector('.sn-title').textContent];
        });
        return { images: window.songs.root.querySelectorAll('img').length, title: document.title, name: name_, sub, edited };
      }, RIGHT_TO_LEFT);
      const twice = menu.songs.map(({ title }) => [title, title]);
      assert.deepEqual(odd, { images: 0, title: odd.title, name: 'rtl', sub: 'ltr', edited: twice });
      assert.notEqual(odd.title, '1', 'nothing in a title is run');
      assert.ok(seen.songs.some((song) => song.title === MARKUP));
    });
  }
});

test('a title keeps the accents of its capitals, though a longer one would be cut', async () => {
  await on('songs:four', {}, async (page) => {
    const titles = await page.evaluate((title) => {
      const songs = window.fixture.model.menu.songs.map((song, i) => ({ ...song, title: `${title} ${i}` }));
      window.songs.change({ songs });
      return songs.map((song) => song.title);
    }, ACCENTED);
    assert.deepEqual(await cutAway(page, '.part-songs .sn-title'), { whole: titles, cut: [] });
  });
});

test('a song is one tap away, the menu and the page as well', async () => {
  await on('songs:four', {}, async (page) => {
    await press(page, 'song-ode');
    await press(page, 'menu');
    assert.deepEqual(await sent(page), [{ type: 'song', id: 'ode' }, { type: 'menu', open: true, at: 'menu' }]);
    await page.evaluate(() => window.songs.change({ at: 'songs' }));
    await press(page, 'close');
    assert.deepEqual(await sent(page), [CLOSE]);
  });
  // An id is whatever the library made of it.
  await on('songs:long', {}, async (page) => {
    const { id } = given.long.model.menu.songs[2];
    await page.locator('.part-songs li').nth(2).locator('[data-act="song"]').click();
    assert.deepEqual(await sent(page), [{ type: 'song', id }]);
  });
});

test('files are opened several at once, the same again, and while others are being read', async () => {
  await on('songs:none', {}, async (page) => {
    const field = control(page, 'file');
    const byHand = async () => {
      await page.waitForFunction(() => window.songs.calm());
      await page.locator('.sn-file').click();
    };
    const byKeyboard = () => enter(page, 'file');
    // After a tap the row does not keep the focus, whose ring would stay on it; with the keyboard it does.
    for (const [open, busy, then] of [[byHand, false, 'the sheet'], [byKeyboard, false, 'file'], [byHand, true, 'the sheet']]) {
      await page.evaluate((importBusy) => window.songs.change({ importBusy }), busy);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open()]);
      assert.deepEqual([chooser.isMultiple(), await focus(page)], [true, then]);
      await chooser.setFiles([midi('one.mid'), midi('two.kar')]);
      assert.deepEqual(await sent(page), [{ type: 'import', files: ['one.mid', 'two.kar'] }]);
    }
    for (const time of ['once', 'again']) {
      await field.setInputFiles(midi('tune.mid'));
      assert.deepEqual(await sent(page), [{ type: 'import', files: ['tune.mid'] }], time);
      assert.equal(await field.evaluate((el) => el.files.length), 0, 'a browser tells of a choice only when it is another one');
    }
  });
});

test('another title: the whole of it in a field, saved with Enter or Save, and only if it is another one', async () => {
  await on('songs:four', {}, async (page) => {
    const { title } = given.four.model.menu.songs[2];
    await press(page, 'edit-rag');
    assert.deepEqual(await editing(page), ['rag', title, 0, title.length], 'the field has the focus and all of the title is marked');
    assert.equal(await focus(page), 'title');
    await page.keyboard.type('  Rag   ');
    await page.keyboard.press('Enter');
    assert.deepEqual(await sent(page), [{ type: 'rename-song', id: 'rag', title: 'Rag' }]);
    assert.deepEqual([await editing(page), await focus(page)], [null, 'edit-rag'], 'and the focus is where it came from');

    await enter(page, 'edit-rag');
    await page.keyboard.press('End');
    await page.keyboard.type('   ');
    await press(page, 'save');
    assert.deepEqual([await sent(page), await editing(page)], [[], null], 'the same title is no news');

    // Without a title it cannot be saved.
    await press(page, 'edit-rag');
    await page.keyboard.type(' ');
    assert.deepEqual(await editing(page), ['rag', ' ', 1, 1, 'Save']);
    await page.keyboard.press('Enter');
    await control(page, 'save').click({ force: true });
    assert.deepEqual([await sent(page), (await editing(page))[0]], [[], 'rag']);
    await control(page, 'title').focus();
    await page.keyboard.press('End');
    await page.keyboard.type('x');
    assert.deepEqual(await editing(page), ['rag', ' x', 2, 2]);

    // Enter that ends the composing of a character saves nothing.
    await page.evaluate(() => {
      const field = window.songs.root.querySelector('input[type="text"]');
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
    });
    assert.deepEqual([await sent(page), (await editing(page))[0]], [[], 'rag']);
    await enter(page, 'cancel');
    assert.deepEqual([await sent(page), await editing(page), await focus(page)], [[], null, 'edit-rag']);
    assert.equal((await sheet(page)).songs[2].title, title, 'what was typed is gone');

    // One song at a time.
    await press(page, 'edit-rag');
    await press(page, 'edit-ode');
    assert.deepEqual(await editing(page), ['ode', 'Ode to Joy', 0, 10]);
  });
});

test('a song is deleted at the second of two buttons, and what is kept of it is said', async () => {
  await on('songs:four', {}, async (page) => {
    const asked = () => page.evaluate(() => {
      const li = window.songs.root.querySelector('.sn-edited');
      const why = li.querySelector('#sn-why').textContent;
      return { why, read: [...li.querySelectorAll('button')].map((el) => [el.textContent, el.getAttribute('aria-describedby')]) };
    });
    await enter(page, 'edit-rag');
    await enter(page, 'ask');
    assert.deepEqual(await asked(), {
      why: 'Delete this song? It would stay only until this page is closed.', read: [['Delete', 'sn-why'], ['Keep', 'sn-why']],
    });
    assert.equal(await focus(page), 'keep', 'Enter once more deletes nothing');
    await page.keyboard.press('Enter');
    assert.deepEqual([(await editing(page))[0], await focus(page), await sent(page)], ['rag', 'ask', []], 'one step back');
    await press(page, 'edit-ode');
    await press(page, 'ask');
    assert.match((await asked()).why, /^Delete this song\? The copy in this browser may be the only one you have\.$/);
    await press(page, 'keep');
    assert.deepEqual([(await editing(page))[0], await sent(page)], ['ode', []]);
    await enter(page, 'ask');
    await enter(page, 'forget');
    assert.deepEqual([await sent(page), await editing(page)], [[{ type: 'forget-song', id: 'ode' }], null]);
    // The song goes when the controller says so; the focus goes to the one that has its place.
    assert.equal(await focus(page), 'edit-ode');
    await page.evaluate(() => window.songs.change({ songs: window.fixture.model.menu.songs.filter(({ id }) => id !== 'ode') }));
    assert.deepEqual([(await sheet(page)).songs.length, await focus(page)], [3, 'song-rag']);
    await page.evaluate(() => window.songs.change({ songs: [] }));
    assert.equal(await focus(page), 'file', 'and with the last of them to the opening of files');
  });
});

test('Escape goes back one step at a time, and only from the list on does it close the sheet', async () => {
  await on('songs:four', {}, async (page) => {
    await enter(page, 'edit-ode');
    await page.keyboard.type('Something else');
    await enter(page, 'ask');
    const steps = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Escape');
      const [id = null, title] = await editing(page) || [];
      steps.push([id, title, await focus(page), await sent(page)]);
    }
    assert.deepEqual(steps, [
      ['ode', 'Something else', 'ask', []], [null, undefined, 'edit-ode', []], [null, undefined, 'outside', [CLOSE]],
    ], 'what was typed is still there after the first step');
  });
});

test('with a finger no field takes the focus by itself, which would bring up a keyboard over the sheet', async () => {
  await on('songs:four', { touch: true }, async (page) => {
    await control(page, 'edit-ode').tap();
    assert.deepEqual([await focus(page), (await editing(page))[1]], ['the sheet', 'Ode to Joy']);
    await page.waitForFunction(() => window.songs.calm());
    await control(page, 'title').tap();
    assert.equal(await focus(page), 'title', 'tapped, it does');
  });
});

test('nobody loses what they type, or their place, when the list changes under them', async () => {
  await on('songs:many', {}, async (page) => {
    await page.evaluate(() => window.songs.item('no-60').scrollIntoView({ block: 'center' }));
    await press(page, 'edit-no-60');
    await page.keyboard.type('Half a ti');
    await page.keyboard.press('ArrowLeft');
    const seen = await page.evaluate(() => {
      const { songs, fixture } = window;
      const li = songs.item('no-60');
      const field = li.querySelector('input');
      const top = () => Math.round(li.getBoundingClientRect().top);
      // (A field that is taken out and put back has the focus again, but the keyboard of a phone has gone down and come up.)
      let left = 0;
      field.addEventListener('blur', () => { left += 1; });
      const state = () => [songs.item('no-60') === li && li.contains(field) && !left, top(), songs.focus(), ...songs.editing()];
      const out = [state()];
      const all = fixture.model.menu.songs;
      const fresh = [1, 2, 3].map((n) => ({ ...all[0], id: `fresh-${n}`, title: `Fresh ${n}`, current: false }));
      const moved = [...all.slice(100, 110), ...fresh, ...all.slice(0, 100), ...all.slice(110)];
      const steps = [
        { songs: moved, importBusy: true }, // another tab, or files that have been read
        { songs: moved.map((song) => ({ ...song, title: `${song.title}.` })), importBusy: false, imported: '3 songs added.' },
        { songs: [all[59], ...all.slice(0, 59)] }, // it is the first now, and most of the others are gone
      ];
      for (const step of steps) {
        songs.change(step);
        out.push(state());
        const order = songs.items().map((one) => one.dataset.song);
        out.push(order.join() === step.songs.map(({ id }) => id).join());
      }
      return out;
    });
    const [first, ...rest] = seen;
    assert.deepEqual(first.slice(2), ['title', 'no-60', 'Half a ti', 8, 8]);
    assert.deepEqual(rest.slice(0, 4), [first, true, first, true], 'and it stands where it stood');
    // (At the top of the list it cannot stay in the middle of the sheet.)
    assert.deepEqual([rest[4][0], ...rest[4].slice(2), rest[5]], [true, 'title', 'no-60', 'Half a ti', 8, 8, true]);
    // Without it there is nothing to edit.
    await page.evaluate(() => window.songs.change({ songs: window.fixture.model.menu.songs.slice(1) }));
    assert.deepEqual([await editing(page), await focus(page)], [null, 'song-no-1']);
  });
});

test('what is in sight stays there when songs come over it; what came of files is shown to who is waiting for it', async () => {
  await on('songs:many', {}, async (page) => {
    const seen = await page.evaluate(() => {
      const { songs, fixture } = window;
      const body = songs.root.querySelector('.mn-body');
      const at = (id) => Math.round(songs.item(id).getBoundingClientRect().top);
      const out = [];
      const all = fixture.model.menu.songs;
      const add = (n) => ({ songs: [...Array.from({ length: n }, (_, i) => ({ ...all[5], id: `fresh-${n}-${i}` })), ...all] });
      body.scrollTop = 3000;
      const [first] = songs.items().filter((li) => li.getBoundingClientRect().top >= body.getBoundingClientRect().top);
      const was = at(first.dataset.song);
      songs.change(add(3));
      out.push(at(first.dataset.song) === was);
      // Files have been chosen: the sheet goes to where it says so, unless one has scrolled away meanwhile.
      songs.change({ importBusy: true });
      out.push(body.scrollTop);
      songs.change({ importBusy: false, imported: '1 song added.' });
      out.push(body.scrollTop);
      songs.change({ importBusy: true, imported: '' });
      body.scrollTop = 2000;
      songs.change({ importBusy: false, imported: '2 songs added.' });
      out.push(Math.abs(body.scrollTop - 2000) < 60);
      return out;
    });
    assert.deepEqual(seen, [true, 0, 0, true]);
  });
});

test('only what has changed is written again, however long the list is', async () => {
  await on('songs:many', {}, async (page) => {
    const counted = await page.evaluate(() => {
      const { songs, fixture } = window;
      const touched = new Set();
      const note = (list) => list.forEach(({ target }) => {
        const li = target.nodeType === 1 && target.closest('li');
        touched.add(li ? li.dataset.song : target.dataset.slot || target.className);
      });
      const observer = new MutationObserver(note);
      observer.observe(songs.root, { subtree: true, childList: true, attributes: true, characterData: true });
      const after = (more) => {
        songs.change(more);
        note(observer.takeRecords());
        const out = [...touched];
        touched.clear();
        return out;
      };
      const all = fixture.model.menu.songs;
      return [
        after({}), after({ songs: all.map((song) => ({ ...song })) }),
        after({ songs: all.map((song) => (song.id === 'no-7' ? { ...song, title: 'Another' } : song)) }),
        after({ importError: 'That file could not be read.' }),
      ];
    });
    assert.deepEqual(counted, [[], [], ['no-7'], ['said']]);
  });
});

test('the ways in and out by keyboard: from the band, from the menu and back to its row, and round inside the sheet', async () => {
  await on('start', {}, async (page) => {
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    assert.deepEqual([await sent(page), await focus(page)], [[SONGS], 'close']);
    // Everything in the sheet, and nothing beside it.
    const inside = await page.evaluate(() => window.songs.root.querySelectorAll('button, input').length);
    const round = [];
    for (let i = 0; i <= inside; i++) {
      await page.keyboard.press('Tab');
      round.push(await focus(page));
    }
    assert.ok(!round.includes('outside'), round.join());
    assert.equal(new Set(round).size, round.length - 1, 'and then it begins again');
    // To the menu and back: the sheet stays open, and what led away from the menu has the focus there.
    await page.locator('.part-songs [data-id="menu"]').focus();
    await page.keyboard.press('Enter');
    const inMenu = () => page.evaluate(() => {
      const [menu, songs] = ['Menu', 'Songs'].map((name) => document.querySelector(`.part-menu[aria-label="${name}"]`));
      const { dataset } = document.activeElement;
      return [menu.hidden, songs.hidden, document.querySelector('.view-menu').hidden, menu.contains(document.activeElement) && dataset.id];
    });
    assert.deepEqual(await inMenu(), [false, true, false, 'songs']);
    await page.keyboard.press('Enter');
    assert.deepEqual([(await sheet(page)).open, await focus(page)], [true, 'close']);
    await sent(page);
    await page.keyboard.press('Escape');
    assert.deepEqual(await sent(page), [CLOSE]);
    assert.equal(await page.evaluate(() => document.activeElement.matches('.pg-songs')), true, 'back on the button that opened it');
  });
});

test('the ring of the keyboard lies over no word of a small button and over nothing beside it, on the narrowest phone too', async () => {
  for (const name of ['edit', 'delete']) {
    await on(`songs:${name}`, { size: [320, 568] }, async (page) => {
      await page.keyboard.press('Tab');
      const seen = await page.evaluate(() => {
        const controls = [...window.songs.root.querySelectorAll('.sn-list :is(button, input)')];
        return controls.filter((el) => !el.matches('.mn-row')).map((el) => {
          el.focus({ preventScroll: true });
          const box = el.getBoundingClientRect();
          const [gap, line] = ['outlineOffset', 'outlineWidth'].map((one) => parseFloat(getComputedStyle(el)[one]));
          // How far a box reaches over the button once that has grown by so many px, at the side where it reaches furthest.
          const beyond = (at, px) => (
            Math.max(box.left - at.left, box.top - at.top, at.right - box.right, at.bottom - box.bottom) - px
          );
          const apart = (at, px) => Math.max(at.left - box.right, at.top - box.bottom, box.left - at.right, box.top - at.bottom) - px;
          const word = document.createRange();
          word.selectNodeContents(el.querySelector('.lbl') || el);
          return {
            name: el.dataset.id, line,
            over: el.matches('input') ? -Infinity : beyond(word.getBoundingClientRect(), gap),
            beside: Math.min(...controls.filter((other) => other !== el).map((other) => apart(other.getBoundingClientRect(), gap + line))),
          };
        });
      });
      assert.ok(seen.length >= 5, name);
      for (const { name: id, line, over, beside } of seen) {
        assert.equal(line, 4, `${id} has a ring`);
        assert.ok(over <= 0.5, `${name}, ${id}: the ring lies ${over} px over its word`);
        assert.ok(beside >= 0, `${name}, ${id}: the ring lies ${-beside} px over what is beside it`);
      }
    });
  }
});

test('the system\'s Back closes the songs, also when the menu led to them, and one tap beside them does', async () => {
  await on('start', { size: [1024, 768] }, async (page) => {
    const url = page.url();
    await page.locator('.pg-menu').click();
    await page.locator('.part-menu [data-id="songs"]').click();
    assert.equal((await sheet(page)).open, true);
    await sent(page);
    await page.goBack();
    await page.waitForFunction(() => window.fixture.model.menu === null);
    assert.deepEqual([page.url(), await sent(page), (await sheet(page)).open], [url, [CLOSE], false]);
    await page.locator('.pg-songs').click();
    await sent(page);
    await page.locator('.view-menu-scrim').click({ position: { x: 20, y: 400 } });
    assert.deepEqual([await sent(page), (await sheet(page)).open], [[CLOSE], false]);
    await page.waitForFunction(() => window.history.state === null);
    assert.equal(page.url(), url);
  });
});

test('the sheet is made anew when it is opened again: at its top, and nothing in it is being edited', async () => {
  await on('songs:many', {}, async (page) => {
    await press(page, 'edit-no-30');
    await page.keyboard.type('Never saved');
    const seen = await page.evaluate(() => {
      const { fixture, songs } = window;
      const { model } = fixture;
      fixture.show({ ...model, menu: null });
      fixture.show(model);
      return [songs.editing(), songs.root.querySelector('.mn-body').scrollTop, songs.item('no-30').querySelector('.sn-title').textContent];
    });
    assert.deepEqual(seen, [null, 0, given.many.model.menu.songs[29].title]);
    assert.deepEqual(await sent(page), []);
  });
});

// RUNS IN THE PAGE. Which taps are taken is a matter of fractions of a second: `hand` has a clock of its own, which the view
// reads too, and taps as a browser reports a tap. It says what each tap has sent.
function takeInHand() {
  let clock = 1e6;
  performance.now = () => clock;
  const report = (type, x, y) => {
    const finger = { isPrimary: true, pointerId: 1, pointerType: 'touch', clientX: x, clientY: y, detail: type === 'click' ? 1 : 0 };
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, ...finger });
    Object.defineProperty(event, 'timeStamp', { value: clock });
    document.elementFromPoint(x, y).dispatchEvent(event);
  };
  const tap = (x, y) => {
    report('pointerdown', x, y);
    clock += 30;
    report('pointerup', x, y);
    report('click', x, y);
    return window.songs.sent().map(({ type, at, open }) => (type === 'menu' ? at || (open ? 'menu' : 'close') : type));
  };
  window.hand = {
    // Taps twice where the first element is that a selector finds: the second time after `ms`.
    twice(selector, ms) {
      clock += 1000;
      const box = document.querySelector(selector).getBoundingClientRect();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const first = tap(x, y);
      clock += ms;
      return [first, tap(x, y)];
    },
    // Taps where that element was, `ms` after something has changed by itself, long after the last tap.
    after(ms, change, selector) {
      clock += 3000;
      const box = document.querySelector(selector).getBoundingClientRect();
      change();
      clock += ms;
      return tap(box.x + box.width / 2, box.y + box.height / 2);
    },
  };
}

test('a double tap does one thing: what came up under the finger is not pressed by its second half', async () => {
  await on('songs:four', { touch: true }, async (page) => {
    await page.evaluate(takeInHand);
    const seen = await page.evaluate(() => {
      const { hand, songs, fixture } = window;
      const out = {};
      // From the menu's first row to the songs: another list lies there then.
      fixture.show({ ...fixture.model, menu: { ...fixture.model.menu, at: 'menu' } });
      out.songs = hand.twice('.part-menu [data-id="songs"]', 90);
      out.menu = hand.twice('.part-songs [data-id="menu"]', 90);
      songs.change({ at: 'songs' });
      // Edit, and what stands there then; Delete, and Delete once more where Save was; Keep.
      const id = (name) => `.part-songs [data-id="${name}"]`;
      out.edit = [hand.twice(id('edit-ode'), 90), songs.editing()[0], songs.focus()];
      out.ask = [hand.twice(id('ask'), 90), songs.editing()];
      out.keep = [hand.twice(id('keep'), 90), songs.editing()[0]];
      hand.twice(id('ask'), 90);
      out.forget = hand.twice(id('forget'), 90);
      // Songs that come just as one is tapped: another one lies under the finger.
      const all = fixture.model.menu.songs;
      const added = () => songs.change({ songs: [{ ...all[1], id: 'fresh' }, ...all] });
      out.moved = hand.after(200, added, id('song-ode'));
      out.calm = hand.after(600, () => {}, id('song-ode'));
      return out;
    });
    assert.deepEqual(seen, {
      songs: [['songs'], []], menu: [['menu'], []], edit: [[[], []], 'ode', 'the sheet'], ask: [[[], []], ['ode', 'asked']],
      keep: [[[], []], 'ode'], forget: [['forget-song'], []], moved: [], calm: ['song'],
    });
  });
});

test('what has been recorded of a song goes with it, and the question says so, to whoever hears it as well', async () => {
  for (const [name, takes] of [['delete-takes', 'Its 5 recordings go too.'], ['delete-take', 'Its recording goes too.']]) {
    await on(`songs:${name}`, {}, async (page) => {
      const why = `Delete this song? The copy in this browser may be the only one you have. ${takes}`;
      const read = await page.evaluate(() => ['forget', 'keep'].map((id) => {
        const button = window.songs.root.querySelector(`[data-id="${id}"]`);
        return document.getElementById(button.getAttribute('aria-describedby')).textContent;
      }));
      assert.deepEqual(read, [why, why], name);
      await press(page, 'forget');
      assert.deepEqual(await sent(page), [{ type: 'forget-song', id: 'ode' }], name);
    });
  }
});

// ------------------------------------------------------------------------------------------ files dropped on the page

// What lies over the page, and whether the browser was kept from doing what it does with what is dragged.
const over = (page) => page.evaluate(() => {
  const el = document.querySelector('.view-drop');
  return el.hidden ? null : el.textContent;
});

test('files let go over the page are opened, and the page says so while they hang over it', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'piano-songs-'));
  const files = ['one.mid', 'two.mid'].map((name) => path.join(folder, name));
  for (const file of files) writeFileSync(file, 'MThd');
  try {
    // Where what comes of them is said already, no other sheet opens for it.
    for (const [fixture, first] of [['start', [SONGS]], ['follow-chord', [SONGS]], ['menu', [SONGS]], ['songs:four', []], ['empty', []]]) {
      await on(fixture, { size: [1024, 768] }, async (page) => {
        const client = await page.context().newCDPSession(page);
        const drag = (type, list, x = 500, y = 300) => client.send('Input.dispatchDragEvent', {
          type, x, y, data: { items: [], files: list, dragOperationsMask: 1 },
        });
        await drag('dragEnter', files);
        await drag('dragOver', files, 520, 310);
        assert.equal(await over(page), 'Let go to open the files.', fixture);
        const whole = await page.evaluate(() => {
          const { width, height } = document.querySelector('.view-drop').getBoundingClientRect();
          return [width, height];
        });
        assert.deepEqual(whole, [1024, 768], `${fixture}: over all of the page`);
        // Taken away again, which not every browser tells: then the pointer is free, and moves.
        await drag('dragCancel', files);
        await page.mouse.move(540, 320);
        assert.deepEqual([await over(page), await sent(page)], [null, []], `${fixture}: taken away again`);
        await drag('dragEnter', files.slice(0, 1));
        await drag('dragOver', files.slice(0, 1));
        assert.equal(await over(page), 'Let go to open the file.', fixture);
        await drag('drop', files.slice(0, 1));
        await page.waitForFunction(() => window.fixture.actions.some(({ type }) => type === 'import'));
        assert.deepEqual([await over(page), await sent(page)], [null, [...first, { type: 'import', files: ['one.mid'] }]], fixture);
      });
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('what is dragged that is no file from outside is left to the browser', async () => {
  await on('start', { size: [1024, 768] }, async (page) => {
    const drag = (data, file) => page.evaluate(([kinds, name]) => ['dragenter', 'dragover', 'drop'].map((type) => {
      const dataTransfer = new DataTransfer();
      if (name) dataTransfer.items.add(new File(['x'], name, { type: 'image/png' }));
      for (const [kind, text] of Object.entries(kinds)) dataTransfer.setData(kind, text);
      const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: 400, clientY: 400 });
      document.elementFromPoint(400, 400).dispatchEvent(event);
      return event.defaultPrevented || !document.querySelector('.view-drop').hidden;
    }), [data, file]);
    assert.deepEqual(await drag({ 'text/plain': 'some words' }), [false, false, false]);
    assert.deepEqual(await drag({ 'text/uri-list': 'https://example.org/' }), [false, false, false]);
    assert.deepEqual(await drag({ 'text/html': '<img src="a.png">' }, 'a.png'), [false, false, false], 'a picture of some page');
    assert.deepEqual(await sent(page), []);
    assert.deepEqual(await drag({}, 'a.png'), [true, true, true], 'while any file is taken: what it is, the controller says');
    assert.deepEqual(await sent(page), [SONGS, { type: 'import', files: ['a.png'] }]);
    // However the drag ends, nothing stays over the page.
    const ends = await page.evaluate(() => ['dragleave', 'pointermove', 'pointerdown'].map((type) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['x'], 'tune.mid'));
      const el = document.querySelector('.view-drop');
      document.body.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer }));
      const shown = !el.hidden;
      el.dispatchEvent(new PointerEvent(type, { bubbles: true }));
      return shown && el.hidden;
    }));
    assert.deepEqual(ends, [true, true, true]);
  });
});
