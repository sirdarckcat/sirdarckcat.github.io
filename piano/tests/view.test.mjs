// The view itself (view.js): what lies between the person and the parts. Which taps are taken, the keyboard and the
// pedal, the focus and the title of someone who works without a pointer, the system's Back, a replay, which comes and goes
// where practice is, the letter rows of a computer keyboard, and which of two parts shows the music: the strip with the names
// of the notes or the sheet of music. It is looked at in a browser (Chromium, through Playwright), on the fixture page:
// hand-written Models go in, actions come out. What the parts draw has tests of its own.
// Run with: node --test piano/tests/view.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { darkNotice, emptyBarsNotice, emptyHandNotice, oneHandNotice, openedNotice, roundNotice, silentNotice } from '../words.js';
import { chromium, until, withoutWorker } from './pw.mjs';
import { startServer } from './serve.mjs';

const pianoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

const address = (fixture) => `${server.url}/tests/views.html?fixture=${encodeURIComponent(fixture)}&theme=light`;

// RUNS IN THE PAGE. Which taps are taken is a matter of fractions of a second, so the tests do not leave the time to a
// busy machine: `hand` has a clock of its own, which the view reads too, and taps as a browser reports a tap. The click
// goes to what lies under the finger when it is lifted, whatever that was when it came down.
function takeInHand() {
  let clock = 1e6;
  performance.now = () => clock;
  const { fixture } = window;
  const report = (type, x, y, more) => {
    const finger = { isPrimary: true, pointerId: 1, pointerType: 'touch', clientX: x, clientY: y };
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, ...finger, ...more });
    Object.defineProperty(event, 'timeStamp', { value: clock });
    document.elementFromPoint(x, y).dispatchEvent(event);
  };
  window.hand = {
    wait: (ms) => { clock += ms; },
    press: (x, y) => report('pointerdown', x, y),
    click: (x, y) => report('click', x, y, { detail: 1 }),
    lift(x, y) {
      report('pointerup', x, y);
      this.click(x, y);
    },
    tap(x, y) {
      this.press(x, y);
      clock += 30;
      this.lift(x, y);
    },
    // The middle of the first element a selector finds.
    middle(selector) {
      const box = document.querySelector(selector).getBoundingClientRect();
      return [box.x + box.width / 2, box.y + box.height / 2];
    },
    // What the view has sent since the last time, in short.
    sent: () => fixture.actions.splice(0).map(({ type, midi, down, open, index, step }) => {
      const way = open ? 'open' : 'close';
      const more = { key: `${midi} ${down ? 'down' : 'up'}`, menu: way, replay: way, section: index, seek: step }[type];
      return more === undefined ? type : `${type} ${more}`;
    }),
  };
  // Models of the states these tests move between.
  const { tools } = fixture;
  const chart = tools.chart('both');
  const models = {
    practice: (options = {}, more = {}) => tools.model({ ...more, practice: tools.practice(chart, { step: 10, ...options }) }),
    keys: (options = {}) => tools.model({
      settings: { input: 'keys' }, input: tools.input('keys', 'listening'), practice: tools.practice(chart, { step: 10, ...options }),
    }),
    summary(more = {}) {
      const practice = tools.practice(chart, { step: chart.sections[0].lastStep, finished: true });
      const summary = tools.summary(chart, practice, { title: 'Part A 1', next: { section: 1, name: 'Part A 2' } });
      return tools.model({ ...more, screen: 'summary', practice, summary });
    },
    start: () => tools.model({ screen: 'start' }),
    replay: (options = {}, more = {}) => ({ ...tools.replay(chart, { step: 10, ...options }), ...more }),
  };
  window.go = (name, ...rest) => fixture.show(models[name](...rest));
}

// Opens a fixture, hands the page to `run`, and sees to it that nothing went wrong in it by itself.
async function on(fixture, { size = [390, 844], touch = true, prepare = null } = {}, run) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, hasTouch: touch, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const thrown = [];
    page.on('pageerror', (error) => thrown.push(error.message));
    if (prepare) await page.addInitScript(prepare);
    await page.goto(address(fixture), { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(document.documentElement.dataset.ready), null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => window.fixture.error), null, `the fixture ${fixture} could not be drawn`);
    await page.evaluate(takeInHand);
    await run(page, context);
    assert.deepEqual([...thrown, ...await page.evaluate(() => window.fixture.errors)], [], 'something in the page failed');
  } finally {
    await context.close();
  }
}

const sent = (page) => page.evaluate(() => window.hand.sent());

// RUNS IN THE PAGE. `score`: what the two parts that can show the music are told, which of them shows, and where the place
// is in it. The step they are at is read from what they draw.
function readMusic() {
  const { fixture } = window;
  const { view, tools } = fixture;
  const parts = { strip: '.part-strip', score: '.part-score' };
  const shows = (el) => el.getClientRects().length > 0;
  const drawn = {}; // how often something in a part changed, since the last time it was asked
  for (const [name, selector] of Object.entries(parts)) {
    const root = document.querySelector(selector);
    const watch = new MutationObserver(() => {});
    watch.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    drawn[name] = () => watch.takeRecords().length > 0;
  }
  const along = (el) => new DOMMatrix(getComputedStyle(el).transform).m41;
  const round = (px) => Math.round(px * 10) / 10;
  window.score = {
    tools,
    // The setting as a tap on it changes it: nothing else is another.
    set: (score, more = {}) => fixture.show({ ...fixture.model, settings: { ...fixture.model.settings, score, ...more } }),
    shows: () => Object.keys(parts).filter((name) => shows(document.querySelector(parts[name]))).join(' and '),
    // Which parts were drawn on since the last time.
    drawn: () => Object.keys(parts).filter((name) => drawn[name]()).join(' and '),
    // Where the music stands, in a view: how far the strip has run, or the bar and the notes that are marked on the sheet and
    // where in its bar the line stands.
    place(root = document) {
      const [strip, sheet] = Object.values(parts).map((selector) => root.querySelector(selector));
      if (shows(strip)) return { strip: round(along(strip.querySelector('.st-track'))) };
      const line = [...sheet.querySelectorAll('.sc-now')].filter((el) => el.getBoundingClientRect().bottom > 0);
      return {
        bar: sheet.querySelector('.sc-no.on').textContent,
        notes: [...sheet.querySelectorAll('.sc-due:not([hidden]) .sc-key')].map((el) => Number(el.dataset.midi)).sort((a, b) => a - b),
        line: line.map((el) => round(along(el))),
      };
    },
    // The same Model in a view of its own that has never shown anything else.
    async afresh(songTime) {
      const { createView } = await import('../view.js');
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;inset:0';
      document.body.append(box);
      const other = createView(box, { onAction() {} });
      other.render(fixture.model);
      if (songTime !== undefined) other.frame({ songTime });
      const place = this.place(box);
      other.destroy();
      box.remove();
      return place;
    },
    layout: () => view.layout(),
  };
}

// The same for the tests of what shows the music. The sheet comes a moment after it was asked for the first time: `here`
// waits for it, and for its step to be the one of the Model.
const onMusic = (fixture, options, run) => on(fixture, options, async (page) => {
  await page.evaluate(readMusic);
  await run(page);
});
const here = (page) => page.waitForFunction(() => Boolean(window.fixture.view.layout().score), null, { timeout: 30000 });
const openMenu = (page) => page.evaluate(() => {
  const { model, show, tools } = window.fixture;
  show({ ...model, menu: tools.menu(model.chart, model.practice) });
});

// ------------------------------------------------------------------------------------------------- taps

test('a tap that was meant for what stood there before does nothing', async () => {
  await on('start', {}, async (page) => {
    const result = await page.evaluate(() => {
      const { hand, go, fixture } = window;
      const out = {};
      const at = (selector) => hand.middle(selector);

      // The first press on the page is taken at once, whatever has just come up.
      go('practice');
      hand.tap(...at('.sg-menu'));
      out.first = hand.sent();
      hand.wait(5000);
      hand.sent();

      // Where the menu button will be, a tap brings up the practice screen: the second half of a double tap is dropped,
      // however quick or slow, and a tap after that is taken.
      const menu = at('.sg-menu');
      const back = at('.sg-back');
      for (const gap of [60, 180, 330]) {
        go('start');
        hand.wait(5000);
        hand.press(...menu);
        hand.wait(30);
        go('practice');
        hand.wait(gap);
        hand.tap(...menu);
        out[`again after ${gap}`] = hand.sent();
      }
      hand.wait(400);
      hand.tap(...menu);
      out.later = hand.sent();
      go('start');
      hand.wait(5000);
      // Another control, though, may be tapped as quickly as anybody can.
      hand.press(...menu);
      go('practice');
      hand.wait(60);
      hand.tap(...back);
      out.elsewhere = hand.sent();

      // The menu comes up under the finger that asked for it, and goes from under the one that closed it.
      hand.wait(5000);
      hand.tap(...menu);
      out.opened = [Boolean(fixture.model.menu), ...hand.sent()];
      hand.wait(100);
      hand.tap(...menu);
      out.inMenu = [Boolean(fixture.model.menu), ...hand.sent()];
      hand.wait(1000);
      const close = at('.part-menu [data-focus-first]');
      hand.tap(...close);
      out.closed = [Boolean(fixture.model.menu), ...hand.sent()];
      hand.wait(100);
      hand.tap(...close);
      out.behind = [Boolean(fixture.model.menu), ...hand.sent()];

      // On a page the menu button stands where the menu has its close button: tapped twice it leaves the menu open.
      go('start');
      hand.wait(5000);
      hand.tap(...at('.part-pages [data-id="menu"]'));
      hand.wait(100);
      hand.tap(...at('.part-menu [data-id="close"]'));
      out.stays = [Boolean(fixture.model.menu), ...hand.sent()];
      // Whoever has chosen something meanwhile means it, however quickly it goes.
      hand.wait(50);
      hand.tap(...at('.part-menu [data-id="hands-right"]'));
      hand.wait(50);
      hand.tap(...at('.part-menu [data-id="close"]'));
      out.chosen = [Boolean(fixture.model.menu), ...hand.sent()];

      // A page that comes up behind the open menu comes up under no finger.
      go('practice');
      hand.wait(5000);
      hand.tap(...menu);
      hand.wait(5000);
      fixture.show({ ...fixture.tools.model({ screen: 'start' }), menu: fixture.model.menu });
      hand.wait(100);
      hand.tap(...close);
      out.loaded = [Boolean(fixture.model.menu), ...hand.sent()];
      // Nor is Escape a tap: what is tapped after it is meant.
      go('practice');
      hand.wait(5000);
      hand.tap(...menu);
      hand.wait(50);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      hand.wait(50);
      hand.tap(...menu);
      out.escaped = [Boolean(fixture.model.menu), ...hand.sent()];
      return out;
    });
    assert.deepEqual(result, {
      first: ['menu open'],
      'again after 60': [], 'again after 180': [], 'again after 330': [],
      later: ['menu open'],
      elsewhere: ['back'],
      opened: [true, 'menu open'],
      inMenu: [true],
      closed: [false, 'menu close'],
      behind: [false],
      stays: [true, 'menu open'],
      chosen: [false, 'set', 'menu close'],
      loaded: [false, 'menu open', 'menu close'],
      escaped: [true, 'menu open', 'menu close', 'menu open'],
    });
  });
});

test('nor does it strike a key of the piano, which sounds at the press and does not wait for the tap', async () => {
  // (In this window a key of the left hand comes up right where the card was.)
  await on('start', { size: [393, 852] }, async (page) => {
    const result = await page.evaluate(() => {
      const { hand, go } = window;
      const card = hand.middle('.part-pages [data-id="way-keys"]');
      const out = {};
      // The card is tapped, the piano comes up under the finger, and `gap` ms later a key is struck there or at `place`.
      const then = (gap, place = card) => {
        go('start');
        hand.wait(5000);
        hand.press(...card);
        hand.wait(30);
        go('keys');
        hand.wait(gap);
        hand.sent();
        hand.tap(...place);
        return hand.sent();
      };
      for (const gap of [60, 170, 330]) out[`again after ${gap}`] = then(gap);
      const key = document.elementFromPoint(...card).closest('.part-keys .k');
      out.onKey = Boolean(key);
      const other = [...document.querySelectorAll('.part-keys .k')]
        .find((one) => Math.abs(one.getBoundingClientRect().x - card[0]) > 100 && one.getBoundingClientRect().y > 0);
      const box = other.getBoundingClientRect();
      // Whoever goes on elsewhere means it, and so does a calm next press on the same place.
      const struck = (midi) => `key ${midi} down,key ${midi} up`;
      out.elsewhere = then(60, [box.x + box.width / 2, box.bottom - 8]).join() === struck(other.dataset.midi);
      out.later = then(420).join() === struck(key.dataset.midi);
      return out;
    });
    const none = { 'again after 60': [], 'again after 170': [], 'again after 330': [] };
    assert.deepEqual(result, { ...none, onKey: true, elsewhere: true, later: true });
  });
  // The menu, closed with a tap beside it, goes from over the piano.
  await on('follow-chord', { size: [1024, 768] }, async (page) => {
    const result = await page.evaluate(() => {
      const { hand, go, fixture } = window;
      go('keys');
      const keys = document.querySelector('.part-keys').getBoundingClientRect();
      const [x, y] = [200, keys.bottom - 60];
      const onKey = () => Boolean(document.elementFromPoint(x, y).closest('.part-keys .k'));
      const under = onKey();
      hand.tap(...hand.middle('.sg-menu'));
      hand.wait(5000);
      hand.sent();
      hand.tap(x, y);
      const out = { under, closed: [Boolean(fixture.model.menu), ...hand.sent(), onKey()] };
      hand.wait(100);
      hand.tap(x, y);
      out.again = hand.sent();
      hand.wait(400);
      hand.tap(x, y);
      out.later = hand.sent().map((one) => one.replace(/\d+ /, ''));
      return out;
    });
    assert.deepEqual(result, { under: true, closed: [false, 'menu close', true], again: [], later: ['key down', 'key up'] });
  });
});

test('leaving practice drops every tap for half a second, and the finger that was already on the glass', async () => {
  await on('follow-chord', {}, async (page) => {
    const result = await page.evaluate(() => {
      const { hand, go } = window;
      const out = {};
      go('summary');
      const again = hand.middle('.part-pages [data-id="again"]');
      const next = hand.middle('.part-pages [data-id="main"]');
      go('practice');
      hand.wait(5000);
      // The last step was moved on by a tap on the big button, and more of them follow.
      hand.press(...hand.middle('.sg-main'));
      go('summary');
      for (const point of [again, next]) {
        hand.wait(150);
        hand.tap(...point);
      }
      out.soon = hand.sent();
      hand.wait(500);
      hand.tap(...next);
      out.then = hand.sent();
      // A finger that went down on the practice screen, and is lifted long after the summary has come up.
      go('practice');
      hand.wait(5000);
      hand.press(...again);
      go('summary');
      hand.wait(900);
      hand.lift(...again);
      out.lifted = hand.sent();
      return out;
    });
    assert.deepEqual(result, { soon: [], then: ['next'], lifted: [] });
  });
});

test('the big button is not pressed twice when its meaning changes under the finger, and the others are free', async () => {
  await on('follow-chord', {}, async (page) => {
    const result = await page.evaluate(() => {
      const { hand, go } = window;
      const out = {};
      const along = { settings: { mode: 'along' } };
      go('practice', { state: 'ready' }, along);
      hand.wait(5000);
      const main = hand.middle('.sg-main');
      hand.tap(...main);
      go('practice', { state: 'playing' }, along);
      hand.wait(120);
      hand.tap(...main);
      out.twice = hand.sent();
      hand.wait(100);
      hand.tap(...hand.middle('.sg-back'));
      out.back = hand.sent();
      hand.wait(400);
      hand.tap(...main);
      out.later = hand.sent();
      // Play has stopped by itself, or by a key: a tap on the big button was meant to stop it, and one beside it was not.
      hand.wait(5000);
      go('practice', { state: 'paused' }, along);
      hand.wait(100);
      hand.tap(...main);
      out.stopped = hand.sent();
      hand.wait(50);
      hand.tap(...hand.middle('.sg-menu'));
      out.menu = hand.sent();
      // "I played it" stays what it is from step to step: it may be tapped as fast as fingers go.
      go('practice', { step: 10 });
      hand.wait(5000);
      for (let step = 11; step < 15; step += 1) {
        hand.tap(...main);
        go('practice', { step });
        hand.wait(70);
      }
      out.quick = hand.sent();
      return out;
    });
    assert.deepEqual(result, {
      twice: ['main'], back: ['back'], later: ['main'], stopped: [], menu: ['menu open'], quick: ['main', 'main', 'main', 'main'],
    });
  });
});

test('Pause and what takes its place: a double tap there does one thing, and a calm second tap the next', async () => {
  for (const size of [[360, 640], [844, 390]]) {
    await on('follow-chord', { size }, async (page) => {
      const result = await page.evaluate(() => {
        const { hand, go, fixture } = window;
        const out = {};
        // Two taps on one place, their presses so many ms apart: what they have sent.
        const twice = (point, gap) => {
          hand.wait(5000);
          hand.sent();
          hand.tap(...point);
          hand.wait(gap - 30);
          hand.tap(...point);
          return hand.sent().join(' ');
        };
        go('practice');
        const pause = hand.middle('.sg-pause');
        const played = hand.middle('.sg-main');
        const gaps = [90, 180, 340, 400];
        const each = (state, point) => gaps.map((gap) => {
          go('practice', { state });
          return twice(point, gap);
        });
        out.pause = each('playing', pause);
        // Both that come up when play goes on: Pause, and "I played it".
        out.left = each('paused', pause);
        out.right = each('paused', played);

        // On a page that is slow to answer the second tap is not a calm one until there was something to read.
        const { show } = fixture;
        const slowly = (gap) => {
          go('practice');
          hand.wait(5000);
          hand.sent();
          let answer = null;
          fixture.show = (model) => { answer = model; };
          hand.tap(...pause);
          fixture.show = show;
          hand.wait(250);
          show(answer);
          hand.wait(gap);
          hand.tap(...pause);
          return hand.sent().join(' ');
        };
        out.slow = [slowly(120), slowly(160)];

        // Whoever has paused may go back, or to the menu, as quickly as anybody can.
        go('practice');
        hand.wait(5000);
        hand.tap(...pause);
        hand.wait(40);
        hand.tap(...hand.middle('.sg-back'));
        out.back = hand.sent();
        go('practice');
        hand.wait(5000);
        hand.tap(...pause);
        hand.wait(40);
        hand.tap(...hand.middle('.sg-menu'));
        out.menu = hand.sent();
        return out;
      });
      assert.deepEqual(result, {
        pause: ['pause', 'pause', 'pause', 'pause main'],
        left: ['main', 'main', 'main', 'main pause'],
        right: ['main', 'main', 'main', 'main main'],
        slow: ['pause', 'pause main'],
        back: ['pause', 'back'],
        menu: ['pause', 'menu open'],
      }, size.join('x'));
    });
  }
});

test('play that stops by itself does not take a tap on "I played it", or on Pause, for Continue', async () => {
  await on('follow-chord', {}, async (page) => {
    const result = await page.evaluate(() => {
      const { hand, go } = window;
      const out = {};
      go('practice');
      const places = { pause: hand.middle('.sg-pause'), played: hand.middle('.sg-main') };
      for (const [name, point] of Object.entries(places)) {
        for (const gap of [0, 100, 390, 410]) {
          go('practice');
          hand.wait(5000);
          hand.tap(...hand.middle('.sg-back')); // a finger is about
          hand.wait(5000);
          go('practice', { state: 'paused', message: 'The microphone was lost.' });
          hand.wait(gap);
          hand.sent();
          hand.tap(...point);
          out[`${name} after ${gap}`] = hand.sent().join(' ');
        }
        // The finger is on the glass already when it happens.
        go('practice');
        hand.wait(5000);
        hand.press(...point);
        hand.wait(60);
        go('practice', { state: 'paused' });
        hand.wait(700);
        hand.lift(...point);
        out[`${name} pressed`] = hand.sent().join(' ');
      }
      return out;
    });
    assert.deepEqual(result, {
      'pause after 0': '', 'pause after 100': '', 'pause after 390': '', 'pause after 410': 'main', 'pause pressed': '',
      'played after 0': '', 'played after 100': '', 'played after 390': '', 'played after 410': 'main', 'played pressed': '',
    });
  });
});

test('an offer comes and goes under the finger: what was meant for the buttons before does not answer it, nor the other way', async () => {
  for (const size of [[360, 640], [844, 390]]) {
    await on('follow-chord', { size }, async (page) => {
      const result = await page.evaluate(() => {
        const { hand, go } = window;
        const offered = { offer: 'right', message: 'Practise one hand? I hear only one.' };
        const out = {};
        go('practice');
        const [back, pause, played] = ['.sg-back', '.sg-pause', '.sg-main'].map((selector) => hand.middle(selector));
        go('practice', offered);
        const [yes, no] = ['.sg-answer', '.sg-answer ~ .sg-answer'].map((selector) => hand.middle(selector));
        // A strike brings it, or takes it away, and `gap` ms later a finger comes down that was on its way.
        const after = (before, now, point, gap) => {
          go('practice', before);
          hand.wait(5000);
          hand.tap(...hand.middle('.sg-menu'));
          go('practice', before);
          hand.wait(5000);
          hand.sent();
          go('practice', now);
          hand.wait(gap);
          hand.tap(...point);
          return hand.sent().join(' ');
        };
        out.comes = [pause, played].map((point) => [100, 390, 410].map((gap) => after({}, offered, point, gap)));
        out.goes = [yes, no].map((point) => [100, 390].map((gap) => after(offered, {}, point, gap)));
        out.menu = [after({}, offered, hand.middle('.sg-menu'), 20), after(offered, {}, hand.middle('.sg-menu'), 20)];
        out.back = after({}, offered, back, 100);
        // The no brings back "I played it" at once, which the second half of a double tap does not press.
        out.twice = [90, 340, 400].map((gap) => {
          go('practice', offered);
          hand.wait(5000);
          hand.sent();
          hand.tap(...no);
          go('practice');
          hand.wait(gap - 30);
          hand.tap(...no);
          return hand.sent().join(' ');
        });
        // What a tool presses for the person was chosen on what stands there: neither a finger nor the focus was on its way.
        hand.wait(5000);
        go('practice', offered);
        document.querySelector('.sg-answer').click();
        out.tool = hand.sent().join(' ');
        return out;
      });
      assert.deepEqual(result, {
        comes: [['', '', 'set'], ['', '', 'both-hands']], goes: [['', ''], ['', '']], menu: ['menu open', 'menu open'], back: '',
        twice: ['both-hands', 'both-hands', 'both-hands main'], tool: 'set',
      }, size.join('x'));
    });
  }
});

test('nothing but a change of screen holds back a key of the piano, and a click that no pointer made is always taken', async () => {
  await on('screen-keys', {}, async (page) => {
    const result = await page.evaluate(() => {
      const { hand, go } = window;
      const out = {};
      // Play stops and goes on with taps on one place, and the hand that waits over the keys strikes at once.
      const key = hand.middle('.part-keys .k.w[data-midi="60"]');
      for (const [state, tapped] of [['paused', '.sg-pause'], ['playing', '.sg-main']]) {
        hand.wait(5000);
        hand.press(...hand.middle(tapped));
        go('keys', { state });
        hand.wait(40);
        hand.tap(...key);
      }
      out.key = hand.sent();
      // What a screen reader or another tool presses.
      go('summary');
      document.querySelector('.part-pages [data-id="again"]').click();
      out.tool = hand.sent();
      // Some report it as a finger's, but no finger has been on the glass for long: nothing that comes up is held back.
      go('start');
      hand.wait(5000);
      hand.click(...hand.middle('.part-pages [data-id="menu"]'));
      go('practice');
      hand.wait(100);
      hand.tap(...hand.middle('.sg-back'));
      out.after = hand.sent();
      return out;
    });
    const struck = ['key 60 down', 'key 60 up'];
    assert.deepEqual(result, { key: [...struck, ...struck], tool: ['again'], after: ['menu open', 'back'] });
  });
});

test('a second finger taps a button while the first holds a key', async () => {
  await on('screen-keys', {}, async (page, context) => {
    const cdp = await context.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const point = async (selector, id) => {
      const [x, y] = await page.evaluate((one) => window.hand.middle(one), selector);
      return { x, y, id };
    };
    const until = (what) => page.waitForFunction(
      ([type, down]) => window.fixture.actions.some((action) => action.type === type && action.down === down), what,
    );
    // (Not beside one that is asked for, which would take the finger.)
    const key = await point('.part-keys .k.w[data-midi="72"]', 0);
    const main = await point('.sg-main', 1);
    await touch('touchStart', [key]);
    await until(['key', true]);
    await touch('touchStart', [key, main]);
    await touch('touchEnd', [main]);
    await until(['main', undefined]);
    // One that slides off the button before it is lifted has changed its mind.
    await touch('touchStart', [key, main]);
    await touch('touchMove', [key, { ...main, y: main.y - 200 }]);
    await touch('touchEnd', [{ ...main, y: main.y - 200 }]);
    await touch('touchEnd', []);
    await until(['key', false]);
    assert.deepEqual(await sent(page), ['key 72 down', 'main', 'key 72 up']);
    // Pause among them: while one hand holds its key a finger of the other stops the song, and lets it go on.
    await page.evaluate(() => { delete performance.now; }); // these fingers have the browser's own clock
    const pause = await point('.sg-pause', 1);
    await touch('touchStart', [key]);
    await until(['key', true]);
    for (const [action, state] of [['pause', 'paused'], ['main', 'playing']]) {
      const from = await page.evaluate(() => performance.now());
      await page.waitForFunction((at) => performance.now() > at + 500, from); // a calm finger
      await touch('touchStart', [key, pause]);
      await touch('touchEnd', [pause]);
      await until([action, undefined]);
      assert.equal(await page.evaluate(() => window.fixture.model.practice.state), state);
    }
    await touch('touchEnd', []);
    await until(['key', false]);
    assert.deepEqual(await sent(page), ['key 72 down', 'pause', 'main', 'key 72 up']);
  });
});

test('while play is paused nothing on the screen moves for what the microphone hears, and all of it does once play goes on', async () => {
  for (const [size, names] of [[[390, 844], 'letters'], [[844, 390], 'solfege'], [[1440, 900], 'letters']]) {
    await on('follow-chord', { size }, async (page) => {
      const seen = await page.evaluate((naming) => {
        const { fixture, go } = window;
        const { tools, view } = fixture;
        const screen = () => document.querySelector('.view-practice').outerHTML;
        const lit = () => document.querySelectorAll('.part-keys .lamp.on, .part-keys .lamp-edge.on, .sg-meter i.on').length;
        // A voice beside the page: loud, and now and then taken for a note or two, on the keyboards shown or beyond them.
        const talk = () => [[-16, 49, 61], [-40, 56], [-12, 52, 58, 64], [-20, 24]].map(([level, ...midis]) => {
          view.heard({ level, notes: midis.map((midi) => ({ midi, strength: 0.7 })) });
          return screen();
        });
        const out = {};
        for (const [source, mode] of [['mic', 'follow'], ['mic', 'along'], ['midi', 'follow'], ['keys', 'follow']]) {
          const more = { settings: { names: naming, mode, input: source }, input: tools.input(source, 'listening') };
          const one = out[`${source} ${mode}`] = {};
          go('practice', {}, more);
          talk();
          one.playing = lit();
          go('practice', { state: 'paused', message: 'Paused. Nothing is counted.' }, more);
          one.paused = lit();
          const still = screen();
          one.moved = talk().filter((now) => now !== still).length;
          one.after = lit();
          // Also where the next keys are looked at in the pause: a tap on a bar goes there.
          go('practice', { state: 'paused', step: 40, message: 'Paused. Nothing is counted.' }, more);
          one.elsewhere = lit();
          go('practice', {}, more);
          talk();
          one.again = lit();
        }
        return out;
      }, names);
      for (const mode of ['follow', 'along']) {
        const { playing, again, ...paused } = seen[`mic ${mode}`];
        const where = `${size.join('x')}, ${mode}`;
        assert.ok(playing > 0 && again > 0, `${where}: what is played is seen to be heard`);
        assert.deepEqual(paused, { paused: 0, moved: 0, after: 0, elsewhere: 0 }, `${where}: paused`);
      }
      // A key somebody strikes shows on its own lamp, also in the pause: nobody does that by talking.
      for (const source of ['midi follow', 'keys follow']) assert.ok(seen[source].after > 0, `${size.join('x')}: ${source}`);
    });
  }
});

test('a passing notice covers the place line, or the heading of a page, and nothing one is reading or pressing', async () => {
  for (const [fixture, over] of [['notice', '.part-sign-place'], ['pages:summary-notice', '.pg-band']]) {
    for (const size of [[360, 640], [390, 844], [844, 390], [768, 1024], [1440, 900]]) {
      await on(fixture, { size }, async (page) => {
        const seen = await page.evaluate((selector) => {
          const box = (el) => el.getBoundingClientRect().toJSON();
          const notice = document.querySelector('.view-notice');
          return {
            opacity: getComputedStyle(notice).opacity,
            notice: box(notice),
            over: box(document.querySelector(selector)),
            // The button on the page itself; on the practice screen the controls lie elsewhere.
            menu: [...document.querySelectorAll('.pg-menu')].map(box)[0] || { left: Infinity },
          };
        }, over);
        const { notice, over: under, menu } = seen;
        const where = `${fixture} ${size.join('x')}: from ${notice.top} to ${notice.bottom} px, over what ends at ${under.bottom}`;
        assert.equal(seen.opacity, '1', where);
        assert.ok(notice.top === 0 && notice.bottom <= under.bottom + 6 && notice.height >= 30, where);
        assert.ok(notice.right <= menu.left + 1, `${where}: the Menu button stays free`);
      });
    }
  }
});

test('a passing notice is in one place, the sheet that is open or the screen, and announced there, but not in practice', async () => {
  await on('start', {}, async (page) => {
    const seen = await page.evaluate(async () => {
      const { fixture } = window;
      const { fixtures } = await import(new URL('fixtures/models.js', document.baseURI).href);
      const all = fixtures(fixture.tools);
      const { menu } = all.menu.model;
      const notice = { id: 'kept', text: 'Kept in Songs.', short: 'Kept.' };
      const [start, practice] = [all.start.model, all.menu.model];
      const models = {
        start, 'the songs over it': { ...start, menu: { ...menu, at: 'songs' } }, 'the menu over it': { ...start, menu },
        'start again': start, practice: { ...practice, menu: null }, 'the menu over the piano': practice, summary: all.summary.model,
      };
      const read = (el) => {
        const { opacity, visibility } = getComputedStyle(el);
        return el.getClientRects().length && el.textContent && opacity === '1' && visibility === 'visible';
      };
      const places = () => [...document.querySelectorAll('.view-notice, .mn-notice')].filter(read).map((el) => {
        const told = el.closest('[aria-live="polite"], [role="status"]');
        return `${el.matches('.mn-notice') ? 'sheet' : 'screen'}${told ? ', announced' : ''}`;
      });
      const out = {};
      for (const [name, model] of Object.entries(models)) {
        fixture.show({ ...model, notice });
        out[name] = places();
      }
      fixture.show({ ...models.summary, notice: null });
      const words = document.querySelector('.view-notice .txt');
      return { ...out, over: [...places(), getComputedStyle(words).visibility] };
    });
    const [screen, sheet] = [['screen, announced'], ['sheet, announced']];
    assert.deepEqual(seen, {
      start: screen, 'the songs over it': sheet, 'the menu over it': sheet, 'start again': screen, practice: ['screen'],
      'the menu over the piano': sheet, summary: screen, over: ['hidden'],
    });
  });
});

test('on a page a passing notice lies over the whole heading, up to the buttons that are there, also over the next page', async () => {
  // Each is another screen than the one before it, as in the app.
  const names = ['start', 'soundcheck', 'empty', 'trouble-no-microphone', 'summary', 'start', 'summary-end-of-song'];
  for (const size of [[320, 568], [360, 640], [390, 844], [740, 360], [768, 1024], [1280, 720]]) {
    await on('start', { size }, async (page) => {
      const seen = await page.evaluate(async (list) => {
        const { fixture } = window;
        const { fixtures } = await import(new URL('fixtures/models.js', document.baseURI).href);
        const all = fixtures(fixture.tools);
        const notice = { id: 'kept', text: 'Kept in Songs.', short: 'Kept.' };
        return list.map((name) => {
          fixture.show({ ...all[name].model, notice });
          const heading = document.createRange();
          heading.selectNodeContents(document.querySelector('.pg-title'));
          const buttons = [...document.querySelectorAll('.pg-band button')].map((el) => el.getBoundingClientRect().left);
          const [words, block] = [heading, document.querySelector('.view-notice')].map((one) => one.getBoundingClientRect().right);
          return { name, words, block, free: Math.min(window.innerWidth, ...buttons) };
        });
      }, names);
      for (const { name, words, block, free } of seen) {
        const where = `${name}, ${size.join('x')}: the heading ends at ${words} px, the notice at ${block}, the buttons begin at ${free}`;
        assert.ok(block >= words, where);
        assert.ok(block <= free + 1 && block >= free - 4, where);
      }
    });
  }
});

test('on a page a passing notice is whole where the band has room for it, and its short words where it has not', async () => {
  // What the page says of a file that was opened alone: that it is kept, and the longer sentence, that it is not.
  const taken = { as: 'added', name: 'a.mid', id: 'own-1', lyrics: true, kept: true, full: false, instead: '' };
  const opened = (more) => openedNotice([{ ...taken, ...more }]);
  const notices = [opened({}), opened({ kept: false })];
  assert.deepEqual(notices.map((notice) => notice.short), ['Kept, with its lyrics.', 'Not kept in this browser.']);
  const whole = { '320x568': [], '360x640': [0], '390x844': [0], '740x360': [0], '768x1024': [0], '1024x768': [0, 1], '1280x720': [0, 1] };
  await on('start', {}, async (page) => {
    for (const [size, all] of Object.entries(whole)) {
      const [width, height] = size.split('x').map(Number);
      await page.setViewportSize({ width, height });
      await page.waitForFunction(([w, h]) => {
        const layout = window.fixture.view.layout();
        return layout.width === w && layout.height === h;
      }, [width, height]);
      const seen = await page.evaluate((list) => list.map((notice, i) => {
        window.fixture.show({ ...window.fixture.model, notice: { id: `${window.innerWidth} ${i}`, ...notice } });
        const [block, words, band] = ['.view-notice', '.view-notice .txt', '.pg-band'].map((one) => document.querySelector(one));
        const [around, inside] = [block, words].map((el) => el.getBoundingClientRect());
        const [across, down] = [Math.min(inside.left - around.left, around.right - inside.right), around.bottom - inside.bottom];
        return { text: words.textContent, clear: Math.min(across, down) - 3, over: around.bottom - band.getBoundingClientRect().bottom };
      }), notices);
      seen.forEach(({ text, clear, over }, i) => {
        assert.equal(text, all.includes(i) ? notices[i].text : notices[i].short, size);
        assert.ok(clear >= 0 && over <= 1, `${size}: "${text}" reaches ${over} px beyond the band, and is ${clear} px clear of its edge`);
      });
    }
  });
});

test('over a sheet a passing notice keeps to the place line, for what stands under it is read; over the strip it is whole', async () => {
  const notices = [
    roundNotice({ pass: 1, confirmed: 68, steps: 71 }), roundNotice({ pass: 12, confirmed: 148, steps: 162 }), darkNotice(),
    silentNotice(), emptyHandNotice('right'), emptyBarsNotice('right', 11, 12), oneHandNotice('right'),
  ];
  // px of the type on a phone 360 px wide. The one of a round is read with the hands on the keys: it is as large as whatever
  // else is read there.
  const least = [25, 24, 25, 24, 22, 20, 25];
  const sizes = [[320, 568], [360, 640], [390, 664], [390, 844], [430, 932], [640, 360], [844, 390], [768, 1024], [1440, 900]];
  await onMusic('along', {}, async (page) => {
    await page.evaluate(() => window.score.set('staff'));
    await here(page);
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(([w, h]) => {
        const layout = window.score.layout();
        return layout.width === w && layout.height === h;
      }, [width, height]);
      const seen = await page.evaluate((all) => {
        const { fixture, score } = window;
        const out = [];
        for (const way of ['staff', 'names']) {
          all.forEach((notice, i) => {
            score.set(way);
            fixture.show({ ...fixture.model, notice: { id: `${way} ${i}`, ...notice } });
            const [box, words] = ['.view-notice', '.view-notice .txt'].map((one) => document.querySelector(one));
            const [around, inside] = [box, words].map((el) => el.getBoundingClientRect());
            const across = Math.min(inside.left - around.left, around.right - inside.right);
            out.push({
              way, text: words.textContent, size: parseFloat(getComputedStyle(words).fontSize), on: getComputedStyle(box).opacity,
              top: around.top, bottom: around.bottom, music: score.layout().score?.y,
              clear: Math.min(across, inside.top - around.top, around.bottom - inside.bottom) - 3,
            });
          });
        }
        fixture.show({ ...fixture.model, notice: null });
        return out;
      }, notices);
      seen.forEach(({ way, text, size, on: shown, top, bottom, music, clear }, i) => {
        const notice = notices[i % notices.length];
        const where = `${way} ${width}x${height}: "${text}" at ${size} px, from ${top} to ${bottom}, the music from ${music}`;
        assert.equal(shown, '1', where);
        if (way === 'names') return assert.deepEqual([text, size >= 25], [notice.text, true], where);
        assert.ok(top === 0 && bottom <= music + 1 && clear >= 0, where);
        assert.ok(text === notice.text || text === notice.short, where);
        return assert.ok(size >= (width >= 360 ? least[i % notices.length] : 18), where);
      });
    }
  });
});

// ------------------------------------------------------------------------------------- keyboard and pedal

test('on the summary the pedal goes on, or back to the start of the stretch', async () => {
  await on('summary', { touch: false }, async (page) => {
    const press = async (...keys) => {
      for (const key of keys) await page.keyboard.press(key);
      return sent(page);
    };
    // Whoever is still playing, or pedalling, when the last step is done, sees the summary all the same.
    await page.evaluate(() => {
      window.go('practice');
      window.go('summary');
      window.hand.wait(900);
    });
    assert.deepEqual(await press('Space', 'ArrowRight', 'PageUp'), [], 'in the first second');
    await page.evaluate(() => window.hand.wait(200));
    assert.deepEqual(await press('Space', 'ArrowRight', 'ArrowDown', 'PageDown'), ['main', 'main', 'main', 'main']);
    assert.deepEqual(await press('ArrowLeft', 'ArrowUp', 'PageUp'), ['again', 'again', 'again']);
    // A pedal held down says so once.
    for (let n = 0; n < 4; n += 1) await page.keyboard.down('PageDown');
    await page.keyboard.up('PageDown');
    assert.deepEqual(await sent(page), ['main']);
    // Not behind the menu, and on no other page.
    await openMenu(page);
    assert.deepEqual(await press('Space', 'PageDown', 'PageUp'), []);
    await page.evaluate(() => {
      window.go('start');
      window.hand.wait(5000);
    });
    assert.deepEqual(await press('Space', 'PageDown', 'PageUp'), []);
  });
});

test('Enter held down on a button presses it once', async () => {
  await on('follow-chord', { touch: false }, async (page) => {
    for (let n = 0; n < 3; n += 1) await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.className.includes('sg-main')), true);
    for (let n = 0; n < 5; n += 1) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.deepEqual(await sent(page), ['main']);
    await page.keyboard.press('Enter');
    assert.deepEqual(await sent(page), ['main'], 'pressed again');
  });
});

test('by keyboard alone: the controls come first, and what comes up has the focus and a name', async () => {
  await on('follow-chord', { touch: false, size: [1280, 800] }, async (page) => {
    const seen = () => page.evaluate(() => {
      const active = document.activeElement;
      const focus = active === document.body ? 'nothing' : active.getAttribute('aria-label') || active.textContent.trim();
      return { title: document.title.split(' \u00b7 ')[0], focus };
    });
    assert.deepEqual(await seen(), { title: 'Practice', focus: 'nothing' });
    const order = [];
    for (let n = 0; n < 4; n += 1) {
      await page.keyboard.press('Tab');
      order.push(await page.evaluate(() => [...document.activeElement.classList].find((name) => name.startsWith('sg-'))));
    }
    assert.deepEqual(order, ['sg-back', 'sg-pause', 'sg-main', 'sg-menu']);
    // The summary comes up: its heading is read, and Tab goes on from there.
    await page.evaluate(() => window.go('summary'));
    const heading = await page.evaluate(() => document.querySelector('.part-pages h1').textContent.trim());
    assert.ok(heading.length > 0);
    assert.deepEqual(await seen(), { title: heading, focus: heading });
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.matches('.part-pages button')), true);
    await page.evaluate(() => window.go('practice'));
    assert.deepEqual(await seen(), { title: 'Practice', focus: 'Practice' });
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains('sg-back')), true);
    // The arrows stay the pedal's, also with the focus on the song map.
    await page.evaluate(() => {
      window.hand.sent();
      document.querySelector('.part-sign-place button').focus();
    });
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    assert.deepEqual(await sent(page), ['forward', 'back']);
    // With a pointer nothing has the focus, so that Space is the pedal and presses nothing.
    await page.evaluate(() => {
      window.hand.tap(700, 300);
      window.go('summary');
    });
    assert.deepEqual(await seen(), { title: heading, focus: 'nothing' });
    // And the title is the page's own again once the view has gone.
    await page.evaluate(() => window.fixture.view.destroy());
    assert.equal(await page.title(), 'Piano: fixtures of the view');
  });
});

test('by keyboard alone: the key that pauses is the key that goes on, for the focus stays with the place', async () => {
  await on('follow-chord', { touch: false }, async (page) => {
    const at = () => page.evaluate(() => {
      const { model } = window.fixture;
      return `${model.practice.state}: ${document.activeElement.getAttribute('aria-label') || document.activeElement.tagName}`;
    });
    const press = async (key) => {
      await page.keyboard.press(key);
      return at();
    };
    await page.keyboard.press('Tab');
    assert.equal(await press('Tab'), 'playing: Pause');
    for (const key of ['Enter', 'Space']) {
      assert.equal(await press(key), 'paused: Continue', key);
      assert.equal(await press(key), 'playing: Pause', key);
    }
    assert.deepEqual(await sent(page), ['pause', 'main', 'pause', 'main']);
    // Held down it does it once.
    for (let n = 0; n < 5; n += 1) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.equal(await at(), 'paused: Continue');
    // Whoever has gone elsewhere meanwhile stays there.
    assert.equal(await press('Tab'), 'paused: Menu');
    await page.evaluate(() => window.go('practice', { state: 'playing' }));
    assert.equal(await at(), 'playing: Menu');
    // And who was on "I played it" when play stopped, and goes on, is there again.
    await page.keyboard.press('Shift+Tab');
    await page.evaluate(() => window.go('practice', { state: 'paused' }));
    assert.equal(await at(), 'paused: Continue');
    assert.equal(await press('Enter'), 'playing: I played it');
    // Without a button in focus Space is Pause, as the pedal's keys are Back and forward.
    await page.evaluate(() => {
      window.hand.tap(200, 300);
      window.hand.sent();
    });
    await page.keyboard.press('Space');
    assert.deepEqual([await at(), ...await sent(page)], ['paused: BODY', 'pause']);
  });
});

test('by keyboard alone: an offer has the focus of the buttons it stands for, and leaves it to the big one', async () => {
  const offered = { offer: 'left', message: 'Practise one hand? I hear only one.' };
  for (const [size, first] of [[[390, 844], 'Back'], [[844, 390], 'Pause']]) {
    await on('follow-chord', { touch: false, size }, async (page) => {
      const at = () => page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.tagName);
      const go = (options) => page.evaluate((more) => window.go('practice', more), options);
      const press = async (key) => {
        await page.keyboard.press(key);
        return at();
      };
      const wait = (ms) => page.evaluate((time) => window.hand.wait(time), ms);
      const actions = async () => (await sent(page)).filter((action) => !action.startsWith('menu'));
      while (await press('Tab') !== first);
      await go(offered);
      assert.equal(await at(), 'Left hand', `${size.join('x')}: ${first} has made room for it`);
      // It comes by itself. What is pressed right after was meant for that one, and the focus stays where it is.
      await page.keyboard.press('Enter');
      await wait(390);
      await page.keyboard.press('Space');
      assert.deepEqual([await at(), ...await actions()], ['Left hand']);
      await wait(20);
      assert.equal(await press('Tab'), 'Both hands');
      assert.equal(await press('Shift+Tab'), 'Left hand');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Space');
      assert.deepEqual(await actions(), ['set', 'both-hands']);
      await go({});
      assert.equal(await at(), 'I played it');
      await page.keyboard.press('Enter');
      await wait(410);
      assert.deepEqual(await actions(), [], 'nor does an answer that comes too late press that');
      await page.keyboard.press('Enter');
      assert.deepEqual(await actions(), ['main']);
      await go({ step: 11 });
      assert.equal(await at(), 'I played it', 'and there it stays');
      // Whoever is at the menu button stays there.
      while (await press('Tab') !== 'Menu');
      await go(offered);
      assert.equal(await at(), 'Menu');
      await go({});
      assert.equal(await at(), 'Menu');
    });
  }
});

test('other names for the notes: everything has them with one render, and the scroll, the focus and the open menu stay', async () => {
  await on('follow-chord', { touch: false, size: [844, 390] }, async (page) => {
    await openMenu(page);
    const seen = await page.evaluate(() => {
      const { fixture } = window;
      const { view, show } = fixture;
      const turn = (some) => {
        const { model } = fixture;
        show({ ...model, settings: { ...model.settings, ...some } });
      };
      const scrolls = (el) => el.scrollHeight > el.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(el).overflowY);
      const list = [...document.querySelectorAll('.part-menu, .part-menu *')].find(scrolls);
      const button = [...list.querySelectorAll('button')].at(-3);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      button.focus({ preventScroll: true });
      list.scrollTop = 90;
      const id = button.dataset.id;
      const look = () => ({
        names: view.layout().facts.names,
        flag: document.querySelector('.part-keys .fg.strike .fb').getAttribute('aria-label'),
        chords: document.querySelector('.part-strip .lbl.sym') !== null,
        menu: Boolean(fixture.model.menu) && !document.querySelector('.view-menu').hidden,
        top: list.isConnected ? list.scrollTop : -1,
        focus: document.activeElement.dataset.id === id,
      });
      const layouts = [view.layout()];
      const out = [look()];
      for (const some of [{ names: 'solfege' }, { chordNames: false }, { names: 'letters' }, { chordNames: true }]) {
        turn(some);
        out.push(look());
        layouts.push(view.layout());
      }
      // Only the names of the notes are something the Layout is made from.
      const same = layouts.map((layout, i) => i > 0 && layout === layouts[i - 1]);
      return { id, out, same, sent: fixture.actions.length };
    });
    assert.ok(seen.id, 'a control of the menu has the focus');
    const [first, syllables, , letters] = seen.out;
    assert.notEqual(first.flag, syllables.flag);
    assert.match(syllables.flag, /^(Left|Right) hand: (Do|Re|Mi|Fa|Sol|La|Si)\b/);
    assert.equal(letters.flag, first.flag);
    assert.deepEqual(seen.out.map(({ names }) => names), ['letters', 'solfege', 'solfege', 'letters', 'letters']);
    assert.deepEqual(seen.out.map(({ chords }) => chords), [true, true, false, false, true]);
    for (const one of seen.out) assert.deepEqual([one.menu, one.top, one.focus], [true, 90, true], JSON.stringify(one));
    assert.deepEqual(seen.same, [false, false, true, false, true]);
    assert.equal(seen.sent, 0);
  });
});

test('a browser that translates the page leaves the names of the notes alone on the practice screen, wherever they stand', async () => {
  // Read as words, Do is a verb and La an article: 'That was Do.' would no longer name the key whose flag says Do. A flag is
  // a drawing, or marked, and so are the letters of the sections. (The article A and the I of 'I played it' are words.)
  const found = [];
  const look = async (page, where) => {
    const seen = await page.evaluate(() => {
      const open = [];
      let marked = 0;
      // The names a song gives its parts ('Part A 2') are words too.
      const parts = window.fixture.model.chart.sections.map((section) => section.name);
      const walker = document.createTreeWalker(document.querySelector('.view-practice') ?? document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = parts.reduce((rest, part) => rest.split(part).join(''), node.nodeValue);
        if (!/\b(Do|Re|Mi|Fa|Sol|La|Si|[B-HJ])\b|\bA\b(?! [a-z.])|\bI\b(?! played)/.test(text)) continue;
        if (node.parentElement.closest('[translate="no"]')) marked += 1;
        else if (!node.parentElement.closest('script, style')) open.push(node.nodeValue.trim().slice(0, 50));
      }
      return { open, marked };
    });
    for (const words of seen.open) found.push(`${where}: ${words}`);
    assert.ok(seen.marked > 0, `${where}: there are names to leave alone`);
  };
  const fixtures = [
    'solfege-wrong', 'solfege-chord', 'solfege-paused', 'solfege-along', 'wrong', 'unsure', 'building', 'follow-chord', 'screen-keys',
  ];
  // (On the tablet the keys carry names too.)
  await Promise.all([[390, 844], [768, 1024], [1200, 608]].map(async (size) => {
    for (const fixture of fixtures) await on(fixture, { size }, (page) => look(page, `${fixture} ${size.join('x')}`));
    // The same as sheet music: over it stand the letters of the sections and the names of the chords.
    for (const names of ['letters', 'solfege']) await on('follow-chord', { size }, async (page) => {
      await page.evaluate((called) => {
        window.go('practice', { step: 0 }, { settings: { score: 'staff', names: called, chordNames: true } });
      }, names);
      await here(page);
      const over = await page.evaluate(() => (
        ['.sc-let', '.sc-chord'].map((one) => document.querySelectorAll(`.part-score ${one}`).length > 0)
      ));
      const where = `sheet music, ${names}, ${size.join('x')}`;
      assert.deepEqual(over, [true, true], where);
      await look(page, where);
    });
  }));
  assert.deepEqual(found, []);
});

test('the Layout is told what the notes are called and whether Pause has a place, and is kept while neither changes', async () => {
  await on('follow-chord', {}, async (page) => {
    const seen = await page.evaluate(() => {
      const { go, fixture } = window;
      const { view } = fixture;
      const out = [];
      let was = null;
      const look = (what) => {
        const layout = view.layout();
        const { names, pause } = layout.facts;
        out.push([what, names, pause, layout.controls.pause !== null, layout === was]);
        was = layout;
      };
      go('practice');
      look('follow');
      go('practice', { state: 'paused' });
      look('paused');
      go('practice', { step: 11 });
      look('the next step');
      go('practice', {}, { settings: { names: 'solfege' } });
      look('syllables');
      go('practice', {}, { settings: { names: 'solfege', chordNames: false } });
      look('no chord names');
      go('practice', {}, { settings: { mode: 'along' } });
      look('along');
      go('practice', {}, { settings: { mode: 'listen' } });
      look('listen');
      return out;
    });
    assert.deepEqual(seen, [
      ['follow', 'letters', true, true, false],
      ['paused', 'letters', true, true, true],
      ['the next step', 'letters', true, true, true],
      ['syllables', 'solfege', true, true, false],
      ['no chord names', 'solfege', true, true, true],
      ['along', 'letters', false, false, false],
      ['listen', 'letters', false, false, true],
    ]);
  });
});

test('the system\'s Back closes the menu and stays on the page', async () => {
  await on('follow-chord', {}, async (page) => {
    const url = page.url();
    await openMenu(page);
    await page.goBack();
    await page.waitForFunction(() => window.fixture.model.menu === null);
    assert.equal(page.url(), url);
    assert.deepEqual(await sent(page), ['menu close']);
    // Closed any other way it leaves no entry behind that Back would have to go through.
    await openMenu(page);
    assert.deepEqual(await page.evaluate(() => window.history.state), { menu: true });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.history.state === null);
    assert.deepEqual(await sent(page), ['menu close']);
    // The browser takes its time to go back. However fast the menu is opened and closed, one entry is all there is.
    await page.evaluate(() => {
      window.addEventListener('popstate', () => { window.wentBack = true; }, { once: true });
      const { model } = window.fixture;
      const menu = window.fixture.tools.menu(model.chart, model.practice);
      for (const one of [menu, null, menu, null, menu]) window.fixture.show({ ...model, menu: one });
    });
    await page.waitForFunction(() => window.wentBack && window.history.state !== null);
    assert.equal(page.url(), url);
    assert.deepEqual(await sent(page), [], 'and nobody has closed it');
    await page.goBack();
    await page.waitForFunction(() => window.fixture.model.menu === null);
    assert.equal(page.url(), url);
  });
});

test('inside a frame the history is left alone', async () => {
  for (const fixture of ['menu', 'replay:playing']) {
    const context = await browser.newContext({ viewport: { width: 500, height: 900 } });
    try {
      const page = await context.newPage();
      await page.goto(`${server.url}/tests/fixtures/models.js`);
      const count = await page.evaluate((src) => {
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.width = 390;
        frame.height = 844;
        frame.src = src;
        document.body.replaceChildren(frame);
        return window.history.length;
      }, address(fixture));
      const frame = await (await page.waitForSelector('iframe')).contentFrame();
      await frame.waitForFunction(() => Boolean(document.documentElement.dataset.ready), null, { timeout: 30000 });
      assert.deepEqual(await frame.evaluate(() => [window.fixture.error, window.fixture.errors, window.history.state]), [null, [], null]);
      await frame.evaluate(() => window.fixture.show({ ...window.fixture.model, menu: null, replay: null }));
      assert.equal(await page.evaluate(() => window.history.length), count, fixture);
    } finally {
      await context.close();
    }
  }
});

// ------------------------------------------------------------------------------------------------- a replay

test('a replay takes the place of practice and gives it back: the sign and every button are then what they were', async () => {
  for (const size of [[390, 844], [740, 360], [1280, 720]]) {
    await on('follow-chord', { size }, async (page) => {
      const seen = await page.evaluate(() => {
        const { go } = window;
        // Everything that shows in the sign and among the controls: what it is and says, its type, and where it stands.
        const face = () => [...document.querySelectorAll('.part-sign-line, .part-sign-controls')].flatMap((root) => (
          [root, ...root.querySelectorAll('*')].filter((el) => el.getClientRects().length > 0).map((el) => {
            const { x, y, width, height } = el.getBoundingClientRect();
            const said = [...el.childNodes].filter((node) => node.nodeType === 3).map((node) => node.nodeValue).join('');
            const marks = [...el.attributes].filter(({ name }) => name !== 'style')
              .map(({ name, value }) => `${name}="${name === 'class' ? [...el.classList].sort().join(' ') : value}"`).sort();
            const at = [x, y, width, height].map((px) => px.toFixed(1)).join(' ');
            return `${el.tagName} ${marks.join(' ')} "${said}" ${getComputedStyle(el).fontSize} at ${at}`;
          })
        ));
        const slower = { settings: { mode: 'along', tempo: 0.7 } };
        const states = {
          'Follow listens': [{}], 'a wrong key': [{ verdict: { kind: 'wrong', wrong: [60] }, message: 'That was C.' }],
          'Follow is held': [{ state: 'paused' }], 'an offer': [{ offer: 'right' }], 'by the clock': [{}, slower],
          'a late step': [{ marks: { 9: 'late' } }, slower], 'about to start': [{ state: 'ready' }, slower],
          'about to be played': [{ state: 'ready' }, { settings: { mode: 'listen' } }],
        };
        const day = { id: 'take-2', state: 'paused' };
        const out = {};
        for (const [name, rest] of Object.entries(states)) {
          // (What is heard from now on the app says again, whenever a replay comes or goes.)
          window.fixture.view.heard({ level: -120, notes: [] });
          go('practice', ...rest);
          const before = face();
          const between = [];
          // Over practice, and over the summary that comes after it; of the pass just played, and one from the list.
          for (const options of [{}, day]) {
            go('replay', options);
            between.push(face());
            go('practice', ...rest);
            const after = face();
            out[`${name}, ${options.id || 'the last pass'}`] = after.filter((one, i) => one !== before[i]).concat(before.slice(after.length));
          }
          go('summary');
          go('replay');
          go('summary');
          go('practice', ...rest);
          out[`${name}, over a summary`] = face().filter((one) => !before.includes(one));
          out[`${name}, meanwhile`] = between.every((one) => (
            one.some((el) => el.includes('aria-label="Done"')) && !one.some((el) => /sg-(answer|pause|lamp|chip|last|sq)\b/.test(el))
          ));
        }
        return out;
      });
      for (const [what, found] of Object.entries(seen)) {
        assert.deepEqual(found, what.endsWith('meanwhile') ? true : [], `${size.join('x')}: ${what}`);
      }
    });
  }
});

test('a replay has a name of its own: the region, its controls, the page, and where the keyboard goes on', async () => {
  await on('follow-chord', { touch: false, size: [1280, 800] }, async (page) => {
    const seen = () => page.evaluate(() => {
      const active = document.activeElement;
      const called = (selector) => document.querySelector(selector).getAttribute('aria-label');
      return {
        title: document.title, region: called('.view-practice'), sign: called('.sg-sign'), controls: called('.sg-controls'),
        focus: active === document.body ? 'nothing' : active.getAttribute('aria-label') || active.textContent.trim(),
      };
    });
    const app = 'Piano: fixtures of the view';
    const practice = { title: `Practice \u00b7 ${app}`, region: 'Practice', sign: 'What the app hears', controls: 'Practice controls' };
    const replay = { title: `Replay \u00b7 ${app}`, region: 'Replay', sign: 'What was heard', controls: 'Replay controls' };
    const go = (name, ...rest) => page.evaluate(([one, more]) => window.go(one, ...more), [name, rest]);
    const tabs = async (count) => {
      const order = [];
      for (let n = 0; n < count; n += 1) {
        await page.keyboard.press('Tab');
        order.push((await seen()).focus);
      }
      return order;
    };
    // Nobody works by keyboard: nothing has the focus.
    await go('replay');
    assert.deepEqual(await seen(), { ...replay, focus: 'nothing' });
    await go('practice');
    assert.deepEqual(await seen(), { ...practice, focus: 'nothing' });
    // Somebody does: from Pause to the replay, through its buttons in the order they are seen in, and back.
    await tabs(2);
    assert.equal((await seen()).focus, 'Pause');
    await go('replay');
    assert.deepEqual(await seen(), { ...replay, focus: 'Replay' });
    assert.deepEqual(await tabs(5), ['Back', 'Pause', 'Forward', 'Done', 'Menu']);
    await go('replay', { state: 'paused' });
    assert.equal((await seen()).focus, 'Menu', 'which is not taken away while the replay stays');
    await go('practice');
    assert.deepEqual(await seen(), { ...practice, focus: 'Practice' });
    assert.deepEqual(await tabs(4), ['Back', 'Pause', 'I played it', 'Menu']);
    // Over a summary it leaves the focus to the heading of that.
    await go('summary');
    const heading = (await seen()).focus;
    await go('replay', { finished: true });
    assert.deepEqual(await seen(), { ...replay, focus: 'Replay' });
    assert.deepEqual(await tabs(2), ['Back', 'Play again']);
    await go('summary');
    assert.deepEqual([(await seen()).title, (await seen()).focus], [`${heading} \u00b7 ${app}`, heading]);
  });
});

test('taps: what opened a replay presses nothing in it, and whoever closes it goes on at once', async () => {
  for (const size of [[390, 844], [844, 390], [1024, 768]]) {
    await on('summary', { size }, async (page) => {
      const result = await page.evaluate(() => {
        const { hand, go } = window;
        const out = {};
        go('replay');
        const buttons = Object.fromEntries(['back', 'main', 'forward', 'done', 'menu'].map((name) => [name, hand.middle(`.sg-${name}`)]));
        const next = '.part-pages [data-id="main"]';
        for (const [name, point] of Object.entries(buttons)) {
          for (const from of ['summary', 'practice']) {
            // Tapped where the button is to be, twice.
            go(from);
            hand.wait(5000);
            hand.press(...point);
            hand.wait(30);
            go('replay');
            hand.wait(120);
            hand.sent();
            hand.tap(...point);
            out[`${name}, over ${from}`] = hand.sent();
            hand.wait(400);
            hand.tap(...point);
            out[`${name}, then`] = hand.sent();
          }
        }
        // After Done, which stands elsewhere: at once. (Whoever plays on into a summary is not taken at his word that soon.)
        go('replay');
        hand.wait(5000);
        hand.press(...buttons.done);
        hand.wait(30);
        go('summary');
        hand.sent();
        hand.wait(40);
        const box = document.querySelector(next).getBoundingClientRect();
        const spots = [box.x + 20, box.right - 20].map((x) => [x, box.y + box.height / 2]);
        const far = spots.find(([x, y]) => Math.hypot(x - buttons.done[0], y - buttons.done[1]) > 60);
        hand.tap(...far);
        out.after = hand.sent();
        // And the second half of a double tap on Done is not a tap on what has come up there.
        go('replay');
        hand.wait(5000);
        hand.tap(...buttons.done);
        go('practice');
        hand.wait(120);
        hand.sent();
        hand.tap(...buttons.done);
        out.twice = hand.sent();
        return out;
      });
      const does = { back: 'back', main: 'main', forward: 'forward', done: 'replay close', menu: 'menu open' };
      for (const [name, action] of Object.entries(does)) {
        for (const from of ['summary', 'practice']) assert.deepEqual(result[`${name}, over ${from}`], [], `${size}: ${name}, over ${from}`);
        assert.deepEqual(result[`${name}, then`], [action], `${size}: ${name}, tapped again`);
      }
      assert.deepEqual([result.after, result.twice], [['next'], []], size.join('x'));
    });
  }
});

test('the keys of a replay: Escape is Done, the pedal goes through it as through practice, and letters play nothing', async () => {
  await on('screen-keys', { touch: false }, async (page) => {
    const press = async (...keys) => {
      for (const key of keys) await page.keyboard.press(key);
      return sent(page);
    };
    const go = (name, ...rest) => page.evaluate(([one, more]) => window.go(one, ...more), [name, rest]);
    // A letter that is held down when the replay opens is let go of, for no key-up is waited for there.
    await go('keys');
    const { KeyZ } = await rowsOf(page, 0);
    await page.keyboard.down('KeyZ');
    await page.evaluate(() => window.go('replay', { input: 'keys' }, { input: window.fixture.tools.input('keys', 'listening') }));
    assert.deepEqual(await sent(page), [`key ${KeyZ} down`, `key ${KeyZ} up`]);
    await page.keyboard.up('KeyZ');
    assert.deepEqual(await press('KeyZ', 'KeyX', 'Equal', 'KeyQ'), [], 'and none plays, though these keys are the input still');
    assert.deepEqual(await caps(page), {}, 'nor do the keys carry the letters');
    assert.deepEqual(
      await press('Space', 'ArrowRight', 'ArrowDown', 'PageDown', 'ArrowLeft', 'ArrowUp', 'PageUp'),
      ['pause', 'forward', 'forward', 'forward', 'back', 'back', 'back'],
    );
    // Escape closes what lies on top: the menu, then the replay. Held down it closes the first of them alone.
    await go('replay');
    await openMenu(page);
    await page.keyboard.down('Escape');
    for (let n = 0; n < 3; n += 1) await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    assert.deepEqual(await sent(page), ['menu close']);
    assert.ok(await page.evaluate(() => Boolean(window.fixture.model.replay)));
    assert.deepEqual(await press('Escape'), ['replay close']);
    assert.equal(await page.evaluate(() => window.fixture.model.replay), null);
    assert.deepEqual(await press('Escape'), [], 'in practice it does nothing');
  });
});

test('in a replay every section and every bar of the header takes a tap, however narrow, whatever the mode was', async () => {
  await on('follow-chord', { size: [360, 640] }, async (page) => {
    const result = await page.evaluate(() => {
      const { hand, go } = window;
      const out = { narrow: 0 };
      const taps = (selector) => [...document.querySelectorAll(selector)].map((el) => {
        const box = el.getBoundingClientRect();
        hand.wait(1000);
        hand.tap(box.x + box.width / 2, box.y + box.height / 2);
        return [box.width < 24, hand.sent().join()];
      });
      const step = window.fixture.tools.chart('both').sections[1].firstStep;
      for (const mode of ['follow', 'along', 'listen']) {
        go('replay', { step, settings: { mode } });
        const [sections, bars] = ['.sg-sec', '.sg-cell'].map(taps);
        out[mode] = [sections, bars].map((all) => all.filter(([, action]) => !/^(section|seek) \d+$/.test(action)).length);
        out.count = [sections.length, bars.length];
        go('practice', { step }, { settings: { mode } });
        out.narrow += [...taps('.sg-sec'), ...taps('.sg-cell')].filter(([isNarrow, action]) => isNarrow && !action).length;
      }
      return out;
    });
    const { count, narrow, ...modes } = result;
    assert.ok(count.every((n) => n > 5), `${count} sections and bars`);
    assert.ok(narrow > 0, 'while play runs the narrow ones take none');
    assert.deepEqual(modes, { follow: [0, 0], along: [0, 0], listen: [0, 0] });
  });
});

test('a replay shows the input of then: its keyboard, and nothing of what listens now', async () => {
  await on('replay:keys', { size: [1024, 768] }, async (page) => {
    const seen = () => page.evaluate(() => {
      const { fixture } = window;
      const shows = (selector) => [...document.querySelectorAll(selector)].some((el) => el.getClientRects().length > 0);
      const layout = fixture.view.layout();
      return {
        keyboard: layout.panels[0].keys.h, screenKeys: layout.facts.screenKeys, warning: shows('.sg-warn'), lamp: shows('.sg-lamp'),
        ear: document.querySelector('.part-strip').hasAttribute('data-ear'), // what has not come was not heard, rather than missed
      };
    });
    const then = await seen();
    assert.deepEqual({ ...then, keyboard: 0 }, { keyboard: 0, screenKeys: true, warning: false, lamp: false, ear: false });
    await page.evaluate(() => window.fixture.show({ ...window.fixture.model, replay: null }));
    const now = await seen();
    assert.deepEqual({ ...now, keyboard: 0 }, { keyboard: 0, screenKeys: false, warning: true, lamp: true, ear: true });
    assert.ok(then.keyboard > now.keyboard, `${then.keyboard} px of keyboard for playing on, ${now.keyboard} for looking at`);
    // The menu is told of the present input all the same.
    await page.evaluate(() => {
      const { model, show, tools } = window.fixture;
      show({ ...model, replay: { at: 1, seconds: 84, input: 'keys', id: '', begun: 0 }, menu: tools.menu(model.chart, model.practice) });
    });
    assert.match(await page.evaluate(() => document.querySelector('.part-menu').textContent), /The microphone is sending no sound/);
  });
});

test('the system\'s Back closes a replay and stays on the page, and what lies over the replay before it', async () => {
  await on('follow-chord', {}, async (page) => {
    const url = page.url();
    const open = (name) => page.evaluate((one) => window.fixture.model[one] !== null, name);
    const gone = (name) => page.waitForFunction((one) => window.fixture.model[one] === null, name);
    const free = () => page.waitForFunction(() => window.history.state === null);
    // Over practice, over the summary, and one that was opened from a list which has gone meanwhile.
    for (const from of ['practice', 'summary', 'songs']) {
      await page.evaluate((name) => {
        const { fixture } = window;
        window.go(name === 'summary' ? name : 'practice');
        const { model, show, tools } = fixture;
        if (name === 'songs') show({ ...model, menu: { ...tools.menu(model.chart, model.practice), at: 'songs' } });
        window.go('replay');
      }, from);
      assert.deepEqual(await page.evaluate(() => window.history.state), { menu: true }, from);
      await page.goBack();
      await gone('replay');
      assert.deepEqual([page.url(), ...await sent(page)], [url, 'replay close'], from);
      await free();
    }
    // The menu over it goes first, and Back is held for the replay under it, also while the app has not answered yet.
    await page.evaluate(() => window.go('replay'));
    await openMenu(page);
    await page.evaluate(() => {
      const { show } = window.fixture;
      window.fixture.show = () => { window.fixture.show = show; };
    });
    await page.goBack();
    await page.waitForFunction(() => window.fixture.actions.length > 0);
    assert.deepEqual(await page.evaluate(() => [window.history.state, window.hand.sent()]), [{ menu: true }, ['menu close']]);
    await page.goBack();
    await gone('menu');
    assert.ok(await open('replay'));
    assert.deepEqual([page.url(), ...await sent(page)], [url, 'menu close']);
    await page.goBack();
    await gone('replay');
    assert.deepEqual([page.url(), ...await sent(page)], [url, 'replay close']);
    // Closed any other way, however often, it leaves nothing behind that Back would have to go through.
    for (let n = 0; n < 5; n += 1) {
      await page.evaluate(() => window.go('replay'));
      await page.keyboard.press('Escape');
      assert.equal(await open('replay'), false);
    }
    await free();
    await page.goBack();
    assert.notEqual(page.url(), url, 'and Back leaves the page');
    await page.goForward();
    await page.waitForFunction(() => window.fixture && Boolean(document.documentElement.dataset.ready));
  });
});

// ----------------------------------------------------------------------------------------- the letter rows

// What the keys show of the letters, as { key: letter }.
const caps = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.part-keys .k[data-midi]')]
  .map((key) => [key.dataset.midi, key.querySelector('.kt.let')])
  .filter(([, tag]) => tag && tag.textContent.trim() && getComputedStyle(tag).display !== 'none')
  .map(([midi, tag]) => [midi, tag.textContent.trim()])));

const rowsOf = (page, section, shift = 0) => page.evaluate(async ([index, by]) => {
  const { letterKeys, letterStarts } = await import('/view-data.js');
  const rows = letterKeys(by, letterStarts(window.fixture.tools.chart('both'), index));
  return Object.fromEntries(rows.byCode);
}, [section, shift]);

test('on a phone with a notch, held on its side, the page stands beside the notch and over the bar at the foot', async () => {
  const context = await browser.newContext({ viewport: { width: 844, height: 340 }, hasTouch: true });
  try {
    const page = await context.newPage();
    const tools = await context.newCDPSession(page);
    await tools.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 47, right: 47, bottom: 21 } });
    await page.addInitScript(withoutWorker);
    await page.goto(`${server.url}/index.html`);
    await page.waitForFunction(() => document.getElementById('app').dataset.screen === 'empty', null, { timeout: 30000 });
    const edges = await page.evaluate(() => ['#app', '.view-stage'].map((selector) => {
      const { left, top, right, bottom } = document.querySelector(selector).getBoundingClientRect();
      return [left, top, right, bottom].map(Math.round);
    }));
    assert.deepEqual(edges, [[47, 0, 797, 319], [47, 0, 797, 319]]);
  } finally {
    await context.close();
  }
});

test('the letters appear with the first letter key, lie where the hands of the section play, and move by an octave', async () => {
  await on('screen-keys', { touch: false, size: [1280, 800] }, async (page) => {
    assert.deepEqual(await caps(page), {}, 'nobody has touched the letter rows yet');
    const first = await rowsOf(page, 0);
    await page.keyboard.press('Space');
    assert.deepEqual(await caps(page), {}, 'and Space is no letter');
    await page.keyboard.press('KeyZ');
    await page.keyboard.press('KeyQ');
    assert.deepEqual(await sent(page), ['pause', ...[first.KeyZ, first.KeyQ].flatMap((midi) => [`key ${midi} down`, `key ${midi} up`])]);
    const shown = await caps(page);
    assert.equal(shown[first.KeyZ], 'Z');
    assert.equal(shown[first.KeyQ], 'Q');
    // The key right of the 0 and the one after it.
    await page.keyboard.press('Equal');
    await page.keyboard.press('KeyZ');
    await page.keyboard.press('Minus');
    await page.keyboard.press('Minus');
    await page.keyboard.press('KeyZ');
    assert.deepEqual(await sent(page), [12, -12].flatMap((by) => [`key ${first.KeyZ + by} down`, `key ${first.KeyZ + by} up`]));
    // In a section whose hands play elsewhere the rows lie there, and the move is forgotten.
    const other = await page.evaluate(async () => {
      const { letterStarts } = await import('/view-data.js');
      const chart = window.fixture.tools.chart('both');
      const home = String(letterStarts(chart, 0));
      const index = chart.sections.findIndex((section, i) => String(letterStarts(chart, i)) !== home);
      window.go('keys', { step: chart.sections[index].firstStep });
      return index;
    });
    const there = await rowsOf(page, other);
    await page.keyboard.press('KeyZ');
    assert.deepEqual(await sent(page), [`key ${there.KeyZ} down`, `key ${there.KeyZ} up`]);
    assert.equal((await caps(page))[there.KeyZ], 'Z');
    // With another input they are gone.
    await page.evaluate(() => window.go('practice'));
    await page.keyboard.press('KeyZ');
    assert.deepEqual(await sent(page), []);
    assert.deepEqual(await caps(page), {});
  });
});

test('the letters are those printed on this keyboard: the browser is asked, and otherwise each key says it itself', async () => {
  const german = () => {
    const map = new Map([['KeyZ', 'y'], ['KeyY', 'z'], ['KeyX', 'x'], ['Semicolon', '\u00f6'], ['Digit2', '2'], ['Minus', '\u00df']]);
    Object.defineProperty(navigator, 'keyboard', { value: { getLayoutMap: () => Promise.resolve(map) } });
  };
  await on('screen-keys', { touch: false, size: [1280, 800], prepare: german }, async (page) => {
    const rows = await rowsOf(page, 0);
    await page.keyboard.press('KeyX');
    await page.waitForFunction(
      (midi) => document.querySelector(`.part-keys .k[data-midi="${midi}"] .kt.let`).textContent.trim() === 'Y', rows.KeyZ,
    );
    const shown = await caps(page);
    assert.deepEqual([shown[rows.KeyZ], shown[rows.KeyY], shown[rows.KeyX]], ['Y', 'Z', 'X']);
  });

  const silent = () => Object.defineProperty(navigator, 'keyboard', { value: undefined });
  await on('screen-keys', { touch: false, size: [1280, 800], prepare: silent }, async (page) => {
    // In Part B 1 the hands play so near each other that the top row begins where the bottom one ends.
    await page.evaluate(() => window.go('keys', { step: window.fixture.tools.chart('both').sections[2].firstStep }));
    const rows = await rowsOf(page, 2);
    const strike = (code, key, more = {}) => page.evaluate(([one, text, rest]) => {
      for (const type of ['keydown', 'keyup']) {
        document.body.dispatchEvent(new KeyboardEvent(type, { code: one, key: text, bubbles: true, cancelable: true, ...rest }));
      }
    }, [code, key, more]);
    await strike('KeyX', 'x');
    assert.equal((await caps(page))[rows.KeyZ], 'Z', 'not known better yet');
    await strike('KeyZ', 'y');
    await strike('Digit5', '%', { shiftKey: true });
    const shown = await caps(page);
    assert.equal(shown[rows.KeyZ], 'Y');
    assert.equal(shown[rows.Digit5] ?? '5', '5', 'with Shift a key says something else than what it is called');
    const played = ['KeyX', 'KeyZ', 'Digit5'].map((code) => rows[code]).filter((midi) => midi !== undefined);
    assert.deepEqual(await sent(page), played.flatMap((midi) => [`key ${midi} down`, `key ${midi} up`]));
    // Both rows play this black key, which carries the 1: with the other computer key it must not make the caps anew.
    assert.equal(rows.Quote, rows.Digit1);
    await strike('Quote', '\'');
    await page.evaluate(() => { window.cap = document.querySelector('.part-keys .let'); });
    await strike('Quote', '\'');
    assert.ok(await page.evaluate(() => window.cap === document.querySelector('.part-keys .let')), 'the caps are left as they are');
    assert.equal((await caps(page))[rows.Quote], '1');
  });
});

// ------------------------------------------------------------------------------------------ forced colours

test('where the system forces its colours, what is lit, played or present still shows by its fill', async () => {
  for (const [fixture, filled] of [
    ['follow-chord', ['.sg-core', '.sg-meter i.on', '.sg-cell b', '.sg-sec.cur i']], ['count-in', ['.sg-beats i.on']],
  ]) {
    for (const size of [[390, 844], [1440, 900]]) {
      await on(fixture, { size }, async (page) => {
        await page.evaluate(() => { if (window.fixture.heard) window.fixture.view.heard(window.fixture.heard); });
        await page.emulateMedia({ forcedColors: 'active' });
        // Of a fill that is forced only the opacity is left, so the colours are compared without it.
        const [ground, ...fills] = await page.evaluate((selectors) => {
          document.body.insertAdjacentHTML('beforeend', '<p id="ground" style="background: Canvas"></p>');
          return ['#ground', ...selectors].map((selector) => [...new Set([...document.querySelectorAll(selector)].map(
            (el) => getComputedStyle(el).backgroundColor.match(/[\d.]+/g).slice(0, 3).join(' '),
          ))]);
        }, filled);
        fills.forEach((fill, at) => {
          const what = `${fixture} ${size.join('x')}: ${filled[at]} is filled with ${fill}, the ground is ${ground}`;
          assert.ok(fill.length === 1 && fill[0] !== ground[0], what);
        });
      });
    }
  }
});

// --------------------------------------------------------------------------- the strip or the sheet of music

test('one part shows the music, the names of the notes or the sheet: the other is hidden and costs nothing', async () => {
  await onMusic('follow-chord', { size: [768, 1024] }, async (page) => {
    const first = await page.evaluate(() => {
      const { score, fixture } = window;
      fixture.view.frame({ songTime: 3 });
      return [score.shows(), document.querySelector('.part-score').childElementCount, score.layout().score];
    });
    assert.deepEqual(first, ['strip', 0, null], 'nothing is there of a sheet nobody has asked for');
    await page.evaluate(() => window.score.set('staff'));
    await here(page);
    const seen = await page.evaluate(() => {
      const { score, fixture, go } = window;
      const out = [];
      // On through some steps, held, on, and all the frames of a second: whatever play does, one of the two is drawn on.
      const play = (setting) => {
        score.set(setting);
        const layout = score.layout();
        const which = [score.shows(), layout.strip === null, layout.score === null];
        score.drawn();
        const settings = { score: setting };
        for (const [step, state] of [[11, 'playing'], [12, 'playing'], [12, 'paused'], [12, 'playing'], [14, 'playing'], [13, 'playing']]) {
          go('practice', { step, state }, { settings });
        }
        const follow = score.drawn();
        go('practice', { step: 13 }, { settings: { ...settings, mode: 'along' } });
        score.drawn();
        for (let i = 0; i < 30; i++) fixture.view.frame({ songTime: 4 + i / 30 });
        out.push([setting, ...which, follow, score.drawn()]);
      };
      for (const setting of ['staff', 'names', 'staff', 'names']) play(setting);
      return out;
    });
    const staff = ['staff', 'score', true, false, 'score', 'score'];
    const names = ['names', 'strip', false, true, 'strip', 'strip'];
    assert.deepEqual(seen, [staff, names, staff, names], 'the setting, what shows, no strip, no sheet, drawn on by steps and by frames');
  });
});

test('the other way to show the part comes up in the middle of play where play is, with one render', async () => {
  const twice = [['names', 40], ['staff', 47], ['names', 61], ['staff', 60]]; // the second time either part has been seen before
  for (const [size, changes] of [[[390, 844], twice], [[1440, 900], twice.slice(0, 2)]]) {
    await onMusic('along', { size }, async (page) => {
      await page.evaluate(() => window.score.set('staff'));
      await here(page);
      const seen = await page.evaluate(async (all) => {
        const { score, fixture, go } = window;
        const { steps } = fixture.tools.chart('both');
        const out = [];
        // Play goes on for a step in the one way, stands at the next, with the clock `past` it (as a share of the way to the one
        // after it), is held there or not, is put elsewhere while it is held or not, and then the other way is chosen.
        const change = async (what, setting, mode, step, { past = null, held = false, moved = 0 } = {}) => {
          const more = { settings: { mode, score: setting === 'staff' ? 'names' : 'staff' } };
          go('practice', { step: step - 1 }, more);
          go('practice', { step }, more);
          let time = past === null ? undefined : steps[step].time * (1 - past) + steps[step + 1].time * past;
          if (past !== null) fixture.view.frame({ songTime: time });
          if (held) fixture.show({ ...fixture.model, practice: { ...fixture.model.practice, state: 'paused' } });
          if (moved) {
            go('practice', { step: step + moved, state: 'paused' }, more);
            time = undefined;
          }
          score.set(setting);
          const notes = steps[step + moved].notes.map(({ midi }) => midi);
          out.push({ what: `${what}, then ${setting}`, place: score.place(), afresh: await score.afresh(time), notes });
        };
        for (const [setting, first] of all) {
          await change('waiting for the player', setting, 'follow', first);
          await change('playing along', setting, 'along', first + 5, { past: 0.4 });
          await change('playing along, held', setting, 'along', first + 9, { past: 0.4, held: true });
          await change('listening', setting, 'listen', first + 14, { past: 0.6 });
          await change('listening, held', setting, 'listen', first + 20, { past: 0.6, held: true });
          await change('listening, held and put elsewhere', setting, 'listen', first + 20, { past: 0.6, held: true, moved: -6 });
        }
        return out;
      }, changes);
      assert.equal(seen.length, 6 * changes.length);
      for (const { what, place, afresh, notes } of seen) {
        assert.deepEqual(place, afresh, `${size.join('x')}: ${what}`);
        if (what.endsWith('staff')) assert.deepEqual(place.notes, notes, `${size.join('x')}: ${what}`);
      }
    });
  }
});

test('sheet music that is still on its way, or cannot be fetched: the names stay, play goes on, and it comes by itself', async () => {
  await onMusic('follow-chord', {}, async (page) => {
    // The file that draws it is held back until the test lets it go.
    let come = null;
    const asked = () => new Promise((done) => { come = done; });
    await page.route('**/view-score.js', (route) => come(route));
    const step = (number) => page.evaluate(async (at) => {
      window.go('practice', { step: at }, { settings: { score: 'staff' } });
      const { scoreState } = await import('../score-load.js');
      const { score } = window;
      return [scoreState(), score.shows(), JSON.stringify(score.place()) === JSON.stringify(await score.afresh())];
    }, number);

    let request = asked();
    assert.deepEqual(await step(11), ['coming', 'strip', true]);
    const first = await request;
    assert.deepEqual(await step(12), ['coming', 'strip', true]);
    await first.abort();
    await until(page, async () => (await import('../score-load.js')).scoreState() === 'failed');
    assert.deepEqual(await step(13), ['failed', 'strip', true]);
    // Play asks again, and not at every step.
    await page.evaluate(() => window.hand.wait(9000));
    assert.deepEqual(await step(14), ['failed', 'strip', true]);
    await page.evaluate(() => window.hand.wait(2000));
    request = asked();
    assert.deepEqual(await step(15), ['coming', 'strip', true]);
    const second = await request;
    // Nothing is drawn by a view that is gone when it comes.
    await page.evaluate(async () => {
      const { createView } = await import('../view.js');
      const box = document.createElement('div');
      box.id = 'gone';
      document.body.append(box);
      const view = createView(box, { onAction() {} });
      view.render(window.fixture.model);
      view.destroy();
    });
    await second.continue();
    await here(page);
    const seen = await page.evaluate(() => {
      const { score, fixture } = window;
      const notes = fixture.model.chart.steps[15].notes.map(({ midi }) => midi);
      return { shows: score.shows(), notes, place: score.place(), gone: { ...document.getElementById('gone').dataset } };
    });
    assert.equal(seen.shows, 'score', 'it stands there without another render');
    assert.deepEqual(seen.place.notes, seen.notes);
    assert.deepEqual(seen.gone, {});
  });
});

test('a song that cannot be written down keeps the names of its notes: the menu says so, and the console why, once', async () => {
  await onMusic('follow-chord', {}, async (page) => {
    const said = [];
    page.on('console', (message) => said.push(message.text()));
    await page.evaluate(() => window.score.set('staff'));
    await here(page);
    const seen = await page.evaluate(() => {
      const { score, fixture } = window;
      const { view, tools, model } = fixture;
      const broken = Object.defineProperty({ ...model.chart }, 'tickToTime', { get() { throw new Error('no such rhythm'); } });
      const out = [score.shows()];
      for (const step of [10, 11]) {
        view.render({ ...model, chart: broken, practice: tools.practice(broken, { step }) });
        out.push(score.shows());
      }
      const practice = tools.practice(broken, { step: 11, state: 'paused' });
      view.render({ ...model, chart: broken, practice, menu: tools.menu(broken, practice) });
      out.push(document.querySelector('.part-menu [data-slot="notes"] .mn-note').textContent);
      view.render(model);
      return [...out, score.shows()];
    });
    assert.deepEqual(seen, ['score', 'strip', 'strip', 'This song cannot be shown as sheet music.', 'score']);
    assert.equal(said.length, 1, said.join());
    assert.match(said[0], /cannot be shown as sheet music.*no such rhythm/);
  });
});

// RUNS IN THE PAGE. A chart like another whose rhythm says when it is read, which only the notation does: `window.read` holds
// the names of those that were.
function telling() {
  window.read = [];
  window.tells = (song, name) => Object.defineProperty({ ...song }, 'tickToTime', {
    get() {
      if (!window.read.includes(name)) window.read.push(name);
      return song.tickToTime;
    },
  });
}

test('a song that is not written down yet is shown by its names till then: play goes on, and the sheet comes by itself', async () => {
  await onMusic('along', {}, async (page) => {
    await page.evaluate(telling);
    const first = await page.evaluate(async () => {
      const { fixture, score, tells } = window;
      const { loadScore } = await import('../score-load.js');
      await loadScore();
      const { model, tools } = fixture;
      const chart = tells(tools.chart('both'), 'the song');
      const settings = { ...model.settings, score: 'staff' };
      window.at = (step) => fixture.view.render({ ...model, chart, settings, practice: tools.practice(chart, { step }) });
      const out = [];
      for (const step of [20, 21]) {
        window.at(step);
        out.push([score.shows(), window.read.length]);
      }
      fixture.view.frame({ songTime: (chart.steps[21].time + chart.steps[22].time) / 2 });
      return out;
    });
    assert.deepEqual(first, [['strip', 0], ['strip', 0]], 'no step waits for the song to be written down');
    await here(page);
    const seen = await page.evaluate(() => {
      const { score, fixture, read } = window;
      const { notes } = fixture.tools.chart('both').steps[21];
      const there = { shows: score.shows(), read, place: score.place(), notes: notes.map(({ midi }) => midi) };
      window.at(21);
      return { ...there, again: score.place() };
    });
    assert.deepEqual([seen.shows, seen.read, seen.place.notes], ['score', ['the song'], seen.notes]);
    assert.deepEqual(seen.place, seen.again, 'it stands where play is, with nothing drawn by the app');
  });
});

test('other hands chosen in the menu over the sheet: the menu says so at once, the sheet follows when they are written down', async () => {
  await onMusic('follow-chord', {}, async (page) => {
    await page.evaluate(telling);
    await page.evaluate(() => window.score.set('staff'));
    await here(page);
    const choose = (hands, { closed = false } = {}) => page.evaluate(([which, close]) => {
      const { fixture, score, tells } = window;
      const { model, tools } = fixture;
      const chart = tells(tools.chart(which), which);
      const practice = tools.practice(chart, { step: 6, state: 'paused' });
      const settings = { ...model.settings, score: 'staff', hands: which };
      const show = (menu) => fixture.view.render({ ...model, chart, practice, settings, menu });
      fixture.view.render({ ...model, menu: tools.menu(model.chart, model.practice) });
      const look = () => ({
        pressed: document.querySelector('.part-menu [data-set="hands"][aria-pressed="true"]').dataset.value,
        read: window.read.includes(which), shows: score.shows(), notes: score.place().notes.join(),
      });
      window.wanted = chart.steps[6].notes.map(({ midi }) => midi).join();
      const was = score.place().notes.join();
      show(tools.menu(chart, practice));
      const out = [was, look()];
      if (close) {
        show(null);
        out.push(look());
      }
      return [...out, window.wanted];
    }, [hands, closed]);
    const [both, open, right] = await choose('right');
    assert.notEqual(both, right);
    assert.deepEqual(open, { pressed: 'right', read: false, shows: 'score', notes: both });
    await page.waitForFunction(() => window.score.place().notes.join() === window.wanted, null, { timeout: 30000 });
    // Whoever is back at the sheet before that is done finds it there.
    const [, still, back, left] = await choose('left', { closed: true });
    assert.deepEqual(still, { pressed: 'left', read: false, shows: 'score', notes: both });
    assert.deepEqual(back, { pressed: 'left', read: true, shows: 'score', notes: left });
  });
});

test('what nobody sees is not drawn when sheet music comes: the pages and the menu behind practice stay as they were', async () => {
  await onMusic('start', {}, async (page) => {
    await page.evaluate(telling);
    await page.evaluate(async () => {
      const { fixture, tells } = window;
      const { loadScore } = await import('../score-load.js');
      await loadScore();
      const { model, tools } = fixture;
      const chart = tells(tools.chart('both'), 'the song');
      const settings = { ...model.settings, score: 'staff' };
      const practise = (state) => ({ screen: 'practice', start: null, practice: tools.practice(chart, { step: 0, state }) });
      const show = (more) => fixture.view.render({ ...model, chart, settings, ...more });
      show({}); // the start page, with an empty sheet as its picture
      show({ ...practise('paused'), menu: tools.menu(chart, practise('paused').practice) });
      show(practise('playing'));
      window.drawn = [window.read.length];
      const watch = new MutationObserver((list) => window.drawn.push(...list.map(({ target }) => target.className)));
      for (const part of ['.part-pages', '.part-menu']) {
        watch.observe(document.querySelector(part), { subtree: true, childList: true, attributes: true, characterData: true });
      }
    });
    await here(page);
    assert.deepEqual(await page.evaluate(() => [window.score.shows(), window.drawn]), ['score', [0]]);
  });
});

test('with sheet music too the Layout is kept while nothing it is made from changes, and on a page the one there is', async () => {
  await onMusic('follow-chord', { size: [360, 640] }, async (page) => {
    await page.evaluate(() => window.score.set('staff'));
    await here(page);
    const seen = await page.evaluate(() => {
      const { go, score, fixture } = window;
      const out = [];
      let was = null;
      const look = (what) => {
        const layout = score.layout();
        const keys = document.querySelector('.part-keys').getClientRects().length;
        // The page of the fixtures makes a Layout of its own for every Model.
        const right = fixture.model.screen !== 'practice' || JSON.stringify(layout) === JSON.stringify(fixture.layout);
        out.push([what, right, Boolean(layout.score), layout.panels.length, keys, layout === was]);
        was = layout;
      };
      const settings = { score: 'staff', chordNames: false };
      go('practice', {}, { settings });
      look('sheet music');
      go('practice', { state: 'paused' }, { settings });
      look('paused');
      go('practice', { step: 11 }, { settings });
      look('the next step');
      go('summary', { settings });
      look('a page');
      go('practice', { step: 12 }, { settings });
      look('practice again');
      go('practice', { step: 12 }, { settings: { ...settings, transpose: 3 } });
      look('another key, of which the keyboards ask no more or less');
      go('practice', { step: 12 }, { settings: { ...settings, transpose: 3, chordNames: true } });
      look('the names of the chords, which take a line of the sheet');
      go('practice', { step: 12 });
      look('the names of the notes');
      go('practice', { step: 12 }, { settings: { chordNames: false } });
      look('the names of the chords, which the strip has room for either way');
      return out;
    });
    assert.deepEqual(seen, [
      // what changed, the right Layout, with a sheet, its keyboards, whether they are shown, the same Layout as before
      ['sheet music', true, true, 0, 0, false],
      ['paused', true, true, 0, 0, true],
      ['the next step', true, true, 0, 0, true],
      ['a page', true, true, 0, 0, true],
      ['practice again', true, true, 0, 0, true],
      ['another key, of which the keyboards ask no more or less', true, true, 0, 0, false],
      ['the names of the chords, which take a line of the sheet', true, true, 0, 0, false],
      ['the names of the notes', true, false, 2, 1, false],
      ['the names of the chords, which the strip has room for either way', true, false, 2, 1, true],
    ]);
  });
});

test('a song is written down while a page is read, for who has chosen sheet music and for nobody else', async () => {
  await onMusic('soundcheck', {}, async (page) => {
    // A song tells when it is read for its rhythm, which only the notation does.
    const open = (score) => page.evaluate(async (way) => {
      const { loadScore } = await import('../score-load.js');
      await loadScore(); // the start page has seen to that before
      const { model, show, tools } = window.fixture;
      const song = tools.chart('both');
      window.read = window.read || new Set();
      const chart = Object.defineProperty({ ...song }, 'tickToTime', {
        get() {
          window.read.add(way);
          return song.tickToTime;
        },
      });
      show({ ...model, chart, settings: { ...model.settings, score: way } });
    }, score);
    await open('names');
    await open('staff');
    await page.waitForFunction(() => window.read.size > 0, null, { timeout: 10000 });
    assert.deepEqual(await page.evaluate(() => [...window.read]), ['staff']);
    assert.equal(await page.evaluate(() => window.fixture.model.screen), 'soundcheck', 'and nobody has begun to play');
  });
});
