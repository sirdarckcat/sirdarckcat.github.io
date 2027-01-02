// The recordings (view-takes.js), the list they share with the songs (view-list.js), and what the view does with their sheet
// (view.js): what the list says of each, by days; a recording heard, named and deleted, by hand and by keyboard; that nobody loses
// what they type when the list changes under them; what is said while one is read; the way back from hearing one; what can be
// deleted at once; and that a long list is written no more than it has to be.
//
// The words and widths are looked at in Node, the rest in a browser (Chromium, through Playwright) on the fixture page:
// hand-written Models go in, actions come out. The contrast of what is drawn as it is in the menu and the songs is looked at with
// those, in view-pages.test.mjs.
// Run with: node --test piano/tests/view-takes.test.mjs
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chartFacts } from '../view-data.js';
import { layoutFor } from '../view-layout.js';
import { sheetBand } from '../view-list.js';
import { forgetWays, roomLine, takeLine, takeTitle } from '../view-takes.js';
import { dayTitle, timeWords } from '../words.js';
import { ACCENTED, cutAway } from './fixtures/cut-away.js';
import { MARKUP, RIGHT_TO_LEFT } from './fixtures/models-songs.js';
import { fixtures, TAKES_FIXTURE_NAMES } from './fixtures/models-takes.js';
import { fixtureTools } from './fixtures/models.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';
import { chromium } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(pianoDir, file), 'utf8');
const tools = fixtureTools(songFrom(readFileSync(SONG_FILE)));
const given = fixtures(tools);
const plain = (text) => text.replaceAll('\u00a0', ' ');
const [newest, named, along, , brokenOff] = tools.takes();
const READING = 'Reading the recording.';

// ------------------------------------------------------------------------------------------ words and widths

test('takeTitle: the name, or the time of day and the stretch', () => {
  assert.equal(plain(takeTitle(named)), 'Without a stop');
  assert.equal(plain(takeTitle({ ...named, name: '' })), '08:05 \u00b7 The Entertainer');
});

test('takeLine: what is known of a recording, in one order, whatever of it is left out', () => {
  const line = (more) => plain(takeLine({ ...newest, steps: 52, confirmed: 46, wrong: 0, ...more }));
  // [what is asked for, what is said of it, where it stands]
  const facts = [
    [{ name: 'A' }, '18:42 \u00b7 Part A 1', 0], [{}, '1 min 24 s', 1], [{ hands: 'right' }, 'right hand', 2],
    [{ mode: 'along', tempo: 0.7 }, '70% tempo', 3], [{}, '46 of 52 confirmed', 4], [{ wrong: 3 }, '3 wrong keys', 5],
    [{ kept: false }, 'until this page is closed', 6],
  ];
  for (let chosen = 0; chosen < 2 ** facts.length; chosen++) {
    const some = facts.filter(([more], i) => !Object.keys(more).length || chosen & (1 << i));
    assert.equal(line(Object.assign({}, ...some.map(([more]) => more))), some.map(([, said]) => said).join(' \u00b7 '));
  }
  assert.equal(line({ wrong: 1 }), '1 min 24 s \u00b7 46 of 52 confirmed \u00b7 1 wrong key');
  assert.match(line({ hands: 'left' }), / \u00b7 left hand \u00b7 /);
  assert.doesNotMatch(line({ mode: 'follow', tempo: 0.7 }), /tempo/, 'the song waits: there is none');
  assert.doesNotMatch(line({ mode: 'along', tempo: 1 }), /tempo/);
  for (const rounds of [1, 3]) assert.equal(line({ rounds }), '1 min 24 s \u00b7 46 of 52 confirmed');
  assert.equal(line({ rounds: 0, confirmed: 12 }), '1 min 24 s \u00b7 12 confirmed \u00b7 not to the end');
});

test('takeLine: a line ends between two facts, not within one, and begins with none of the dots', () => {
  const line = takeLine({ ...along, name: 'A', kept: false, rounds: 0 });
  assert.deepEqual(line.split(' ').map(plain), [
    '21:10 \u00b7', 'Bridge \u00b7', '48 s \u00b7', 'right hand \u00b7', '80% tempo \u00b7', '17 confirmed \u00b7',
    '12 wrong keys \u00b7', 'not to the end \u00b7', 'until this page is closed',
  ]);
});

test('roomLine: how many of how many songs, and how much of the room there is', () => {
  const line = (count, songs, bytes, limit = 500e6) => roomLine({ count, songs, bytes, limit });
  assert.equal(plain(line(1, 1, 2e6)), '1 recording, 2 of 500 MB');
  assert.equal(plain(line(5, 1, 31.4e6)), '5 recordings of 1 song, 31 of 500 MB');
  assert.equal(plain(line(12, 3, 86e6)), '12 recordings of 3 songs, 86 of 500 MB');
  assert.equal(plain(line(1, 1, 300)), '1 recording, 1 of 500 MB', 'something is not nothing');
  assert.equal(plain(line(2, 1, 5e6, 5e6)), '2 recordings of 1 song, 5 MB', 'there is no more room, and no number for it');
  assert.ok(line(12, 3, 86e6).endsWith(' 86\u00a0of\u00a0500\u00a0MB'), 'the amount is not broken');
});

test('forgetWays: what can be deleted at once, and what is asked before it is', () => {
  const ways = (takes, count, songs) => (
    forgetWays({ takes, room: { count, songs } }).map(({ id, question, why }) => [id, question, why]));
  const loose = { ...newest, kept: false };
  const both = 'Those with a name go too.';
  assert.deepEqual(ways([], 0, 0), []);
  assert.deepEqual(ways([loose], 0, 0), [], 'what is not kept goes by itself');
  assert.deepEqual(ways([named], 1, 1), [['ask-song', 'Delete the one recording of this song?', '']]);
  assert.deepEqual(ways([newest, along], 2, 1), [['ask-song', 'Delete all 2 recordings of this song?', '']]);
  assert.deepEqual(ways([newest, named], 2, 1), [['ask-song', 'Delete all 2 recordings of this song?', both]]);
  assert.deepEqual(ways([newest, named], 12, 3), [
    ['ask-song', 'Delete all 2 recordings of this song?', both], ['ask-all', 'Delete all 12 recordings of 3 songs?', both],
  ]);
  assert.deepEqual(ways([], 1, 1), [['ask-all', 'Delete the one recording of another song?', '']]);
  assert.deepEqual(ways([loose], 4, 1), [['ask-all', 'Delete all 4 recordings of another song?', both]]);
});

test('sheetBand: how large the name of a sheet is, and which of the ways out have their word', () => {
  const facts = { ...chartFacts(null), screenKeys: false, names: 'letters', pause: true, score: 'names', chordNames: false };
  const band = (name, width, height) => Object.values(sheetBand(name, layoutFor(width, height, facts))).join(' ');
  const seen = [[320, 568], [360, 640], [390, 844], [568, 320], [740, 360], [768, 1024], [1024, 768], [1280, 720]]
    .map(([width, height]) => [`${width}x${height}`, band('Songs', width, height), band('Recordings', width, height)]);
  assert.deepEqual(seen, [
    ['320x568', '38 none', '26 none'], ['360x640', '39 none', '32 none'], ['390x844', '40 close', '37 none'],
    ['568x320', '35 both', '35 both'], ['740x360', '35 close', '35 none'], ['768x1024', '46 none', '41 none'],
    ['1024x768', '41 close', '41 none'], ['1280x720', '40 both', '40 close'],
  ]);
});

test('the sources: no clock, no timer, no window, one live region, and a style sheet that keeps to its own', () => {
  const bare = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
  for (const file of ['view-takes.js', 'view-list.js']) {
    const source = read(file);
    const code = bare(source);
    assert.doesNotMatch(code, /\b(setTimeout|setInterval|requestAnimationFrame|localStorage|indexedDB|fetch)\b/, file);
    assert.doesNotMatch(code, /\bDate\b|\bperformance\b|\bwindow\b|\bdocument\b/, `${file}: it knows the document only through its root`);
    for (const { index, 1: name } of source.matchAll(/^export (?:function|const) (\w+)/gm)) {
      assert.ok(source.slice(0, index).trimEnd().endsWith('*/'), `${file}: ${name} has no JSDoc`);
    }
  }
  assert.equal(bare(read('view-takes.js')).match(/aria-live|role="(status|alert|log)"/g).length, 1);
  assert.doesNotMatch(bare(read('view-list.js')), /aria-live|role="(status|alert|log)"/);
  const css = read('view-takes.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /@media|@container|@import|url\(|font-family/);
  const selectors = css.split('}').map((rule) => rule.split('{')[0].trim()).filter(Boolean).flatMap((all) => all.split(','));
  for (const one of selectors) assert.match(one.trim(), /^\.part-takes\b/);
  const written = ['view-takes.js', 'view-list.js', 'view-text.js', 'view-glyphs.js', 'view.js'].map(read).join('\n');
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

// RUNS IN THE PAGE. `takes`: what the sheet says and where the focus is, and what a controller would show next.
async function follow() {
  const { iconSvg } = await import('../view-glyphs.js');
  const { fixture } = window;
  const root = document.querySelector('.part-takes');
  let last = -Infinity;
  const note = () => { last = performance.now(); };
  window.addEventListener('pointerdown', note, true);
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
  const slot = (name) => root.querySelector(`[data-slot="${name}"]`);
  const marks = ['listen', 'ring'].map((name) => {
    const made = document.createElement('div');
    made.innerHTML = iconSvg(name);
    return [name, made.querySelector('path').getAttribute('d')];
  });
  const markOf = (li) => {
    const [only, ...more] = li.querySelectorAll('.tk-mark path');
    return only && !more.length ? marks.find(([, d]) => d === only.getAttribute('d'))[0] : null;
  };
  const take = (li) => ({
    id: li.dataset.take, day: text(li.querySelector('h3')), mark: markOf(li), title: text(li.querySelector('.sn-title')),
    sub: text(li.querySelector('.mn-t > span')), edit: li.querySelector('.sn-edit')?.getAttribute('aria-label') ?? null,
  });
  window.takes = {
    root,
    body: () => root.querySelector('.mn-body'),
    // A press right after another, or after a change, at the same place is taken for one that was meant for what was there.
    calm: () => performance.now() - last > 500,
    items: () => [...root.querySelectorAll('.sn-list > li')],
    item: (id) => window.takes.items().find((li) => li.dataset.take === id),
    top: (id) => Math.round(window.takes.item(id).querySelector('.sn-item').getBoundingClientRect().top),
    read: () => ({
      open: shown(root), heading: text(root.querySelector('.mn-title')), song: text(slot('song')), said: text(slot('said')),
      ...Object.fromEntries(['note', 'none', 'room', 'notice'].map((name) => [name, shown(slot(name)) ? text(slot(name)) : ''])),
      foot: shown(slot('foot')) ? [...slot('foot').querySelectorAll('button')].map(text) : [],
      lists: root.querySelectorAll('ul, ol').length,
      takes: window.takes.items().filter(shown).map(take),
    }),
    // The control with the focus, by its data-id; 'the sheet' for the sheet itself.
    focus() {
      const at = document.activeElement;
      if (at === root) return 'the sheet';
      return root.contains(at) ? at.dataset.id : 'outside';
    },
    // What is being edited: what stands in bold over it, the text in the field with the selection in it, and what it can be answered with.
    editing() {
      const [one, ...more] = root.querySelectorAll('.sn-edited');
      if (!one || more.length) return more.length ? 'two at a time' : null;
      const field = one.querySelector('input');
      return {
        id: one.dataset.take || 'foot', over: text(one.querySelector('.sn-item > b')), says: text(one.querySelector('p')),
        field: field && [field.value, field.selectionStart, field.selectionEnd],
        ways: [...one.querySelectorAll('.sn-item button')].map(text),
        read: [...one.querySelectorAll('.sn-item :is(button, input)[aria-describedby]')].map((el) => (
          text(document.getElementById(el.getAttribute('aria-describedby'))))),
      };
    },
    // The list as another tab has left it, or anything else of the menu.
    change(more) {
      note();
      fixture.show({ ...fixture.model, menu: { ...fixture.model.menu, ...more } });
    },
    sent: () => fixture.actions.splice(0),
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

const sheet = (page) => page.evaluate(() => window.takes.read());
const focus = (page) => page.evaluate(() => window.takes.focus());
const editing = (page) => page.evaluate(() => window.takes.editing());
const sent = (page) => page.evaluate(() => window.takes.sent());
const control = (page, id) => page.locator(`.part-takes [data-id="${id}"]`);
const calm = (page) => page.waitForFunction(() => window.takes.calm());
// With the mouse, as calmly as a person presses one thing after the other.
async function press(page, id) {
  await calm(page);
  await control(page, id).click();
}
// With a finger.
async function tap(page, id) {
  await calm(page);
  await control(page, id).tap();
}
// With the keyboard: Enter is given to a control that was reached with Tab.
async function enter(page, id) {
  await page.keyboard.press('Tab');
  await control(page, id).focus();
  await page.keyboard.press('Enter');
}

const CLOSE = { type: 'menu', open: false };
const play = (id) => ({ type: 'replay', open: true, id });

test('every recording with what is known of it, under its day, the newest first, in one list; and what stands round that', async () => {
  for (const name of TAKES_FIXTURE_NAMES.filter((one) => !given[one].press)) {
    await on(`takes:${name}`, {}, async (page) => {
      const { song, recording, notice, menu } = given[name].model;
      const { takes, room, takesNote, reading, now } = menu;
      const seen = await sheet(page);
      const days = takes.map((take) => dayTitle(take.at, now));
      assert.deepEqual(seen.takes, takes.map((take, i) => ({
        id: take.id, day: days[i] === days[i - 1] ? null : days[i], mark: take.id === reading ? 'ring' : 'listen',
        title: plain(takeTitle(take)), sub: (take.id === reading ? READING : '') + plain(takeLine(take)),
        edit: `Edit ${takeTitle(take)}`,
      })), name);
      const off = recording === 'off';
      const none = takes.length ? '' : off ? 'Recording is switched off: \u201cRecord what I play\u201d in the menu, under Listening, ' +
        'switches it on.' : 'Nothing of this song yet. When you have played a part of it, you can hear that again from here.';
      assert.deepEqual({ ...seen, takes: [] }, {
        open: true, heading: 'Recordings', song: song.title, said: reading ? READING : '', note: takesNote, none,
        room: room.count ? plain(roomLine(room)) : '', foot: forgetWays(menu).map(({ text }) => text), notice: notice ? notice.text : '',
        lists: 1, takes: [],
      }, name);
    });
  }
});

test('a list that is left open over midnight says what was played today is of yesterday', async () => {
  await on('takes:list', {}, async (page) => {
    await page.evaluate(() => window.takes.change({ now: window.fixture.model.menu.now + 5 * 3600e3 }));
    assert.deepEqual((await sheet(page)).takes.map(({ day }) => day), [
      'Yesterday', null, 'Saturday 26 December', 'Saturday 19 December', 'Friday 19 December 2025',
    ]);
  });
});

test('a name is text, whatever is in it, and one from right to left does not turn what stands under it', async () => {
  await on('takes:names', {}, async (page) => {
    const { takes } = given.names.model.menu;
    const at = takes.findIndex(({ name }) => name === RIGHT_TO_LEFT);
    const seen = await page.evaluate((nth) => {
      const { root, items } = window.takes;
      const turned = ['.sn-title', '.mn-t > span'].map((one) => getComputedStyle(items()[nth].querySelector(one)).direction);
      const edited = items().map((one) => {
        one.querySelector('.sn-edit').click();
        const said = [(one.querySelector('input') || {}).value, one.querySelector('.sn-item > b').textContent];
        one.querySelector('[data-act="ask"]').click();
        return [...said, one.querySelector('.sn-title').textContent];
      });
      return { turned, images: root.querySelectorAll('img').length, title: document.title, edited };
    }, at);
    assert.deepEqual([seen.turned, seen.images], [['rtl', 'ltr'], 0]);
    assert.notEqual(seen.title, '1', 'nothing in a name is run');
    const own = (take) => `${timeWords(take.at)}\u00a0\u00b7 ${take.title}`;
    assert.deepEqual(seen.edited, takes.map((take) => [take.kept ? take.name : undefined, own(take), takeTitle(take)]));
    assert.ok(takes.some(({ name }) => name === MARKUP));
  });
});

test('everything that is pressed is large enough, nothing is cut, and no fact is broken, on the narrowest phone too', async () => {
  for (const [name, size] of [['names', [320, 568]], ['years', [320, 568]], ['not-kept', [320, 568]], ['names', [740, 360]]]) {
    await on(`takes:${name}`, { size }, async (page) => {
      const wrong = await page.evaluate(() => {
        const { root } = window.takes;
        const out = [];
        const box = window.takes.body().getBoundingClientRect();
        for (const el of root.querySelectorAll('.mn-body button')) {
          const { width, height } = el.getBoundingClientRect();
          if (Math.min(width, height) < 64) out.push(`${el.dataset.id} is ${width} by ${height} px`);
        }
        const texts = document.createTreeWalker(window.takes.body(), NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
          const { currentNode: node } = texts;
          const holder = node.parentElement;
          if (!node.data.trim() || !holder.getClientRects().length || holder.closest('.vh, .sn-title')) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const button = holder.closest('button');
          const room = (button || holder.closest('section')).getBoundingClientRect();
          for (const { left, right, top, bottom } of range.getClientRects()) {
            const over = Math.max(room.left - left, right - Math.min(room.right, box.right), room.top - top, bottom - room.bottom);
            if (over > 0.5) out.push(`"${node.data}" reaches out of its place`);
          }
          // The facts under a title, but for the name of a stretch, which may be longer than any line.
          if (!holder.matches('.mn-t > span')) continue;
          let from = 0;
          for (const fact of node.data.split('\u00b7 ')) {
            range.setStart(node, from);
            range.setEnd(node, from + fact.length);
            from += fact.length + 2;
            const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top)));
            if (lines.size > 1 && !/^(Eighty|Nocturne)/.test(fact)) out.push(`"${fact}" is broken`);
          }
        }
        return out;
      });
      assert.deepEqual(wrong, [], `${name} at ${size.join('x')}`);
    });
  }
});

test('a name keeps the accents of its capitals, though a longer one would be cut', async () => {
  await on('takes:list', {}, async (page) => {
    const names = await page.evaluate((name) => {
      const takes = window.fixture.model.menu.takes.map((take, i) => ({ ...take, name: `${name} ${i}` }));
      window.takes.change({ takes });
      return takes.map((take) => take.name);
    }, ACCENTED);
    assert.deepEqual(await cutAway(page, '.part-takes li .sn-title'), { whole: names, cut: [] });
  });
});

test('a recording is heard at one tap; the menu and the page are one tap away', async () => {
  await on('takes:list', { touch: true }, async (page) => {
    await tap(page, `take-${along.id}`);
    await tap(page, 'menu');
    assert.deepEqual(await sent(page), [play(along.id), { type: 'menu', open: true, at: 'menu' }]);
    await page.evaluate(() => window.takes.change({ at: 'takes' }));
    await tap(page, 'close');
    assert.deepEqual(await sent(page), [CLOSE]);
  });
  // An id is whatever was made of it.
  await on('takes:names', {}, async (page) => {
    await page.locator('.part-takes li').nth(1).locator('[data-act="take"]').click();
    assert.deepEqual(await sent(page), [play(given.names.model.menu.takes[1].id)]);
  });
});

test('a recording gets a name, another one, or none again: saved with Enter or Save, and only if it is another one', async () => {
  await on('takes:list', {}, async (page) => {
    await press(page, `edit-${newest.id}`);
    assert.deepEqual(await editing(page), {
      id: newest.id, over: '18:42 \u00b7 Part A 1', says: 'With a name it stays until you delete it.', field: ['', 0, 0],
      ways: ['Save', 'Cancel', 'Delete'], read: ['With a name it stays until you delete it.'],
    });
    assert.equal(await focus(page), 'name');
    await page.keyboard.type('  First try ');
    await page.keyboard.press('Enter');
    assert.deepEqual(await sent(page), [{ type: 'rename-take', id: newest.id, name: 'First try' }]);
    assert.deepEqual([await editing(page), await focus(page)], [null, `edit-${newest.id}`], 'and the focus is where it came from');

    await enter(page, `edit-${named.id}`);
    const one = await editing(page);
    assert.deepEqual([one.over, one.field], ['08:05 \u00b7 The Entertainer', ['Without a stop', 0, 14]], 'all of it is marked');
    await page.keyboard.press('End');
    await page.keyboard.type('  ');
    await press(page, 'save');
    assert.deepEqual([await sent(page), await editing(page)], [[], null], 'the same name is no news');

    await press(page, `edit-${named.id}`);
    await page.keyboard.press('Delete');
    await press(page, 'save');
    assert.deepEqual(await sent(page), [{ type: 'rename-take', id: named.id, name: '' }], 'an empty field takes the name away');

    await press(page, `edit-${named.id}`);
    await page.keyboard.type('Never saved');
    await enter(page, 'cancel');
    assert.deepEqual([await sent(page), await editing(page), await focus(page)], [[], null, `edit-${named.id}`]);
    assert.equal((await sheet(page)).takes[1].title, 'Without a stop');
  });
});

test('what stays only until the page is closed is not given a name', async () => {
  await on('takes:not-kept', {}, async (page) => {
    await enter(page, 'edit-loose-2');
    const says = 'It stays only until this page is closed.';
    assert.deepEqual(await editing(page), {
      id: 'loose-2', over: '19:24 \u00b7 Part A 1', says, field: null, ways: ['Cancel', 'Delete'], read: [says, says],
    });
    assert.equal(await focus(page), 'cancel');
    await enter(page, 'ask');
    const asked = 'Delete this recording? It would stay only until this page is closed.';
    assert.deepEqual([(await editing(page)).says, await focus(page)], [asked, 'keep']);
    await press(page, 'forget');
    assert.deepEqual(await sent(page), [{ type: 'forget-take', id: 'loose-2' }]);
  });
});

test('a recording is deleted at the second of two buttons, and the focus goes to the one that has its place', async () => {
  await on('takes:list', {}, async (page) => {
    await enter(page, `edit-${named.id}`);
    await enter(page, 'ask');
    const why = 'Delete this recording? It cannot be brought back.';
    assert.deepEqual(await editing(page), {
      id: named.id, over: 'Without a stop', says: why, field: null, ways: ['Delete', 'Keep'], read: [why, why],
    });
    assert.equal(await focus(page), 'keep', 'Enter once more deletes nothing');
    await page.keyboard.press('Enter');
    assert.deepEqual([(await editing(page)).ways.length, await focus(page), await sent(page)], [3, 'ask', []], 'one step back');
    await page.keyboard.press('Enter');
    await enter(page, 'forget');
    assert.deepEqual([await sent(page), await editing(page)], [[{ type: 'forget-take', id: named.id }], null]);
    // It goes when the controller says so.
    assert.equal(await focus(page), `edit-${named.id}`);
    const without = (id) => page.evaluate((gone) => (
      window.takes.change({ takes: window.fixture.model.menu.takes.filter((take) => take.id !== gone) })), id);
    await without(named.id);
    assert.deepEqual([(await sheet(page)).takes.length, await focus(page)], [4, `take-${along.id}`]);
    // The day goes with the last recording of it, and comes down to the next one where there are more.
    await without(newest.id);
    assert.deepEqual((await sheet(page)).takes.map(({ day }) => day), ['Yesterday', 'Saturday 19 December', 'Friday 19 December 2025']);
    await page.evaluate(() => window.takes.change({ takes: [] }));
    assert.equal(await focus(page), 'close', 'and with the last of them to the way out');
  });
});

test('Escape goes back one step at a time, and only from the list on does it close the sheet', async () => {
  await on('takes:list', {}, async (page) => {
    await enter(page, `edit-${along.id}`);
    await page.keyboard.type('Half a na');
    await enter(page, 'ask');
    const steps = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Escape');
      const { field = null } = await editing(page) || {};
      steps.push([field && field[0], await focus(page), await sent(page)]);
    }
    assert.deepEqual(steps, [['Half a na', 'ask', []], [null, `edit-${along.id}`, []], [null, 'outside', [CLOSE]]]);
  });
});

test('all of this song, or all there are, are deleted after a question, in the place of both buttons', async () => {
  const cases = [
    ['ask-song', 'Delete all 5 recordings of this song? Those with a name go too.', false],
    ['ask-all', 'Delete all 12 recordings of 3 songs? Those with a name go too.', true],
  ];
  for (const [id, why, all] of cases) {
    await on('takes:list', {}, async (page) => {
      await enter(page, id);
      assert.deepEqual(await editing(page), {
        id: 'foot', over: null, says: why, field: null, ways: ['Delete', 'Keep'], read: [why, why],
      });
      assert.equal(await focus(page), 'keep');
      for (const [key, then] of [['Enter', 'kept'], ['Escape', 'gone back']]) {
        await page.keyboard.press(key);
        assert.deepEqual([await editing(page), await focus(page), await sent(page)], [null, id, []], then);
        await page.keyboard.press('Enter');
      }
      await enter(page, 'forget');
      assert.deepEqual([await sent(page), await editing(page)], [[{ type: 'forget-takes', all }], null]);
    });
  }
  // One thing at a time in the whole sheet, and no question about what is no longer there.
  await on('takes:list', {}, async (page) => {
    await press(page, `edit-${newest.id}`);
    await press(page, 'ask-all');
    assert.equal((await editing(page)).id, 'foot');
    await page.evaluate(() => window.takes.change({ room: { count: 5, songs: 1, bytes: 15e6, limit: 500e6 } }));
    assert.deepEqual([await editing(page), (await sheet(page)).foot], [null, ['Delete all of this song']]);
  });
});

test('with a finger no field takes the focus by itself, which would bring up a keyboard over the sheet', async () => {
  await on('takes:list', { touch: true }, async (page) => {
    await tap(page, `edit-${named.id}`);
    assert.deepEqual([await focus(page), (await editing(page)).field[0]], ['the sheet', 'Without a stop']);
    await tap(page, 'name');
    assert.equal(await focus(page), 'name', 'tapped, it does');
  });
});

test('nobody loses what they type, or their place, when the list changes under them', async () => {
  await on('takes:many', {}, async (page) => {
    await page.evaluate(() => window.takes.item('no-60').scrollIntoView({ block: 'center' }));
    await press(page, 'edit-no-60');
    await page.keyboard.type('Half a na');
    await page.keyboard.press('ArrowLeft');
    const [first, ...rest] = await page.evaluate(() => {
      const { takes, fixture } = window;
      const li = takes.item('no-60');
      const field = li.querySelector('input');
      // (A field that is taken out and put back has the focus again, but the keyboard of a phone has gone down and come up.)
      let left = 0;
      field.addEventListener('blur', () => { left += 1; });
      const isSame = () => takes.item('no-60') === li && li.contains(field) && !left;
      const state = () => [isSame(), takes.top('no-60'), takes.focus(), takes.editing().field];
      const out = [state()];
      const all = fixture.model.menu.takes;
      const fresh = { ...all[0], id: 'fresh', at: all[0].at + 60e3 };
      const steps = [
        { takes: [fresh, ...all] }, // what has just been played
        { takes: [fresh, ...all.slice(0, 20), ...all.slice(21)], takesNote: 'There was no room for the last recording.' }, // one goes
        { takes: [fresh, ...all.slice(0, 55), ...all.slice(59)], takesNote: '' }, // it is the first of its day now
      ];
      for (const step of steps) {
        takes.change(step);
        out.push(state());
      }
      return out;
    });
    assert.deepEqual([first[0], ...first.slice(2)], [true, 'name', ['Half a na', 8, 8]]);
    assert.deepEqual(rest, [first, first, first], 'and it stands where it stood');
    // Without it there is nothing to edit.
    await page.evaluate(() => window.takes.change({ takes: window.fixture.model.menu.takes.filter(({ id }) => id !== 'no-60') }));
    assert.deepEqual([await editing(page), /^take-no-\d+$/.test(await focus(page))], [null, true]);
  });
});

test('what is in sight stays there when a recording comes over it', async () => {
  await on('takes:many', {}, async (page) => {
    const moved = await page.evaluate(() => {
      const { takes, fixture } = window;
      takes.body().scrollTop = 3000;
      const edge = takes.body().getBoundingClientRect().top;
      const { take: id } = takes.items().find((li) => li.getBoundingClientRect().top >= edge).dataset;
      const was = takes.top(id);
      const [first] = fixture.model.menu.takes;
      takes.change({ takes: [{ ...first, id: 'fresh', at: first.at + 60e3 }, ...fixture.model.menu.takes] });
      return takes.top(id) - was;
    });
    assert.equal(moved, 0);
  });
});

test('while a recording is read it says so, and so does the sheet, once; nothing moves, and everything else can be done', async () => {
  await on('takes:list', {}, async (page) => {
    const seen = await page.evaluate((id) => {
      const { takes } = window;
      const heights = () => takes.items().map((li) => li.getBoundingClientRect().height).join();
      const status = takes.root.querySelector('[data-slot="said"]');
      let said = 0;
      const count = (list) => { said += list.length; };
      const observer = new MutationObserver(count);
      observer.observe(status, { childList: true, characterData: true, subtree: true });
      const was = heights();
      takes.change({ reading: id });
      takes.change({ reading: id });
      takes.change({ now: window.fixture.model.menu.now + 1000 });
      count(observer.takeRecords());
      const line = takes.item(id).querySelector('.mn-t > span');
      const visible = [...line.children].filter((el) => getComputedStyle(el).opacity !== '0').map((el) => el.textContent);
      return {
        said, role: status.getAttribute('role'), steady: heights() === was, visible,
        marks: takes.read().takes.map(({ mark }) => mark),
      };
    }, named.id);
    const marks = ['listen', 'ring', 'listen', 'listen', 'listen'];
    assert.deepEqual(seen, { said: 1, role: 'status', steady: true, visible: [READING], marks });
    await press(page, `take-${along.id}`);
    await press(page, `edit-${newest.id}`);
    assert.equal((await editing(page)).id, newest.id);
    await press(page, 'close');
    assert.deepEqual(await sent(page), [play(along.id), CLOSE]);
  });
  await on('takes:reading', {}, async (page) => {
    await press(page, 'menu');
    assert.deepEqual(await sent(page), [{ type: 'menu', open: true, at: 'menu' }]);
  });
});

// RUNS IN THE PAGE. A recording is opened and closed again, as the controller does it; `over`: the list is opened over it meanwhile.
const hearIt = ({ id, over }) => {
  const { fixture } = window;
  const list = fixture.model;
  const replayed = fixture.tools.replay(fixture.tools.chart(), { step: 9, id: 'take-4' });
  fixture.show({ ...replayed, replay: { ...replayed.replay, id } });
  if (over) {
    fixture.show({ ...replayed, menu: list.menu });
    fixture.show({ ...replayed, menu: null });
  }
  fixture.show({ ...list, menu: null });
  fixture.show(list);
};

test('back from hearing one, the list is as it was left, and who works by keyboard is on that recording', async () => {
  for (const [how, over, then] of [['keyboard', false, 'take-no-150'], ['keyboard', true, 'take-no-150'], ['mouse', false, 'the sheet']]) {
    await on('takes:many', {}, async (page) => {
      await page.evaluate(() => window.takes.item('no-150').scrollIntoView({ block: 'center' }));
      const was = await page.evaluate(() => window.takes.top('no-150'));
      if (how === 'keyboard') await enter(page, 'take-no-150');
      else await press(page, 'take-no-150');
      assert.deepEqual(await sent(page), [play('no-150')]);
      await page.evaluate(hearIt, { id: 'no-150', over });
      assert.deepEqual([await page.evaluate(() => window.takes.top('no-150')), await focus(page)], [was, then], how);
      // Opened once more it begins at its top.
      await page.evaluate(() => {
        const list = window.fixture.model;
        window.fixture.show({ ...list, menu: null });
        window.fixture.show(list);
      });
      assert.deepEqual(
        [await page.evaluate(() => window.takes.body().scrollTop), await focus(page)], [0, how === 'keyboard' ? 'close' : 'the sheet'],
      );
    });
  }
  // It may have been deleted meanwhile.
  await on('takes:list', {}, async (page) => {
    await enter(page, `take-${named.id}`);
    await page.evaluate((id) => {
      const list = window.fixture.model;
      window.fixture.show({ ...list, menu: null });
      window.fixture.show({ ...list, menu: { ...list.menu, takes: list.menu.takes.filter((take) => take.id !== id) } });
    }, named.id);
    assert.equal(await focus(page), 'close');
  });
});

test('from the list to the menu by keyboard: the row that leads to the recordings has the focus', async () => {
  await on('takes:list', {}, async (page) => {
    await enter(page, 'menu');
    assert.deepEqual(await sent(page), [{ type: 'menu', open: true, at: 'menu' }]);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'takes');
  });
});

test('the sheet is made anew when it is opened again: at its top, and nothing in it is being edited', async () => {
  await on('takes:many', {}, async (page) => {
    await press(page, 'edit-no-30');
    await page.keyboard.type('Never saved');
    const seen = await page.evaluate(() => {
      const { fixture, takes } = window;
      const { model } = fixture;
      fixture.show({ ...model, menu: null });
      fixture.show(model);
      return [takes.editing(), takes.body().scrollTop];
    });
    assert.deepEqual([...seen, await sent(page)], [null, 0, []]);
  });
});

// RUNS IN THE PAGE. Which taps are taken is a matter of fractions of a second: `twice` has a clock of its own, which the view reads
// too, and taps as a browser reports a tap, the second time after `ms`. It says what has been sent, and what stands there now.
function takeInHand() {
  let clock = 1e6;
  performance.now = () => clock;
  const report = (type, x, y) => {
    const finger = { isPrimary: true, pointerId: 1, pointerType: 'touch', clientX: x, clientY: y, detail: type === 'click' ? 1 : 0 };
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, ...finger });
    Object.defineProperty(event, 'timeStamp', { value: clock });
    document.elementFromPoint(x, y).dispatchEvent(event);
  };
  window.twice = (id, ms) => {
    clock += 1000;
    const box = [...window.takes.root.querySelectorAll('[data-id]')].find((el) => el.dataset.id === id).getBoundingClientRect();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    for (const wait of [0, ms]) {
      clock += wait;
      report('pointerdown', x, y);
      clock += 30;
      report('pointerup', x, y);
      report('click', x, y);
    }
    return [window.takes.sent().map(({ type }) => type), window.takes.editing()?.ways.join() ?? null];
  };
}

test('a double tap deletes nothing: the first of the two opens the question, the second falls on nothing', async () => {
  await on('takes:list', { touch: true }, async (page) => {
    await page.evaluate(takeInHand);
    const seen = await page.evaluate((id) => ({
      edit: window.twice(`edit-${id}`, 90), ask: window.twice('ask', 90),
      keep: window.twice('keep', 90), back: window.twice('cancel', 90),
    }), named.id);
    assert.deepEqual(seen, {
      edit: [[], 'Save,Cancel,Delete'], ask: [[], 'Delete,Keep'], keep: [[], 'Save,Cancel,Delete'], back: [[], null],
    });
    await page.evaluate(() => { window.takes.body().scrollTop = 1e6; });
    for (const id of ['ask-song', 'ask-all']) {
      assert.deepEqual(await page.evaluate((one) => window.twice(one, 90), id), [[], 'Delete,Keep'], id);
      assert.deepEqual(await page.evaluate(() => window.twice('keep', 90)), [[], null], id);
    }
  });
});

test('only what has changed is written again, however long the list is', async () => {
  await on('takes:many', {}, async (page) => {
    const counted = await page.evaluate(() => {
      const { takes, fixture } = window;
      const touched = new Set();
      const note = (list) => list.forEach(({ target }) => {
        const at = target.nodeType === 1 ? target : target.parentElement;
        const li = at.closest('li');
        touched.add(li ? li.dataset.take : at.dataset.slot || at.className);
      });
      const observer = new MutationObserver(note);
      observer.observe(takes.root, { subtree: true, childList: true, attributes: true, characterData: true });
      const after = (more) => {
        takes.change(more);
        note(observer.takeRecords());
        const out = [...touched];
        touched.clear();
        return out;
      };
      const all = fixture.model.menu.takes;
      return [
        after({}), after({ takes: all.map((take) => ({ ...take })), now: fixture.model.menu.now + 1000 }),
        after({ takes: all.map((take) => (take.id === 'no-7' ? { ...take, name: 'Another' } : take)) }),
        after({ room: { ...fixture.model.menu.room, count: 339 } }), after({ reading: 'no-9' }),
      ];
    });
    assert.deepEqual(counted, [[], [], ['no-7'], ['room'], ['no-9', 'said']]);
  });
});

// What is measured is the time the page has to itself: the smallest of a few tries, for anything else on the machine only adds to it.
test('three hundred recordings, a processor six times slower: it opens in half a second, a change takes less than a frame', async () => {
  await on('takes:many', {}, async (page) => {
    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    const { open, change, written } = await page.evaluate(() => {
      const { fixture, takes } = window;
      const list = fixture.model;
      const timed = (model) => {
        const from = performance.now();
        fixture.view.render(model);
        takes.body().getBoundingClientRect();
        return performance.now() - from;
      };
      const tries = (run, times) => Math.min(...Array.from({ length: times }, (_, i) => run(i)));
      const closed = { ...list, menu: null };
      const opening = tries(() => {
        fixture.view.render(closed);
        return timed(list);
      }, 3);
      const naming = (i) => list.menu.takes.map((take) => (take.id === 'no-7' ? { ...take, name: `Number ${i}` } : take));
      const changing = tries((i) => timed({ ...list, menu: { ...list.menu, takes: naming(i) } }), 8);
      return { open: opening, change: changing, written: takes.item('no-7').querySelector('.sn-title').textContent };
    });
    assert.equal(written, 'Number 7');
    assert.ok(open < 500, `it opens in ${Math.round(open)} ms`);
    assert.ok(change < 16, `a change takes ${change.toFixed(1)} ms`);
  });
});

test('the system\'s Back closes the recordings', async () => {
  await on('start', {}, async (page) => {
    const url = page.url();
    await page.evaluate(() => {
      const { fixture } = window;
      const chart = fixture.tools.chart();
      fixture.show({ ...fixture.model, menu: fixture.tools.menu(chart, null, { at: 'takes', takes: fixture.tools.takes() }) });
    });
    assert.equal((await sheet(page)).open, true);
    await page.goBack();
    await page.waitForFunction(() => window.fixture.model.menu === null);
    assert.deepEqual([page.url(), await sent(page), (await sheet(page)).open], [url, [CLOSE], false]);
  });
});
