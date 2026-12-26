// The view itself (view.js): what lies between the person and the parts. Which taps are taken, the keyboard and the
// pedal, the focus and the title of someone who works without a pointer, the system's Back, and the letter rows of a
// computer keyboard. It is looked at in a browser (Chromium, through Playwright), on the fixture page: hand-written
// Models go in, actions come out. What the parts draw has tests of its own.
// Run with: node --test piano/tests/view.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from './pw.mjs';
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
      const more = { key: `${midi} ${down ? 'down' : 'up'}`, menu: open ? 'open' : 'close', section: index, seek: step }[type];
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
    summary() {
      const practice = tools.practice(chart, { step: chart.sections[0].lastStep, finished: true });
      const summary = tools.summary(chart, practice, { title: 'Chorus 1', next: { section: 1, name: 'Verse 1' } });
      return tools.model({ screen: 'summary', practice, summary });
    },
    start: () => tools.model({ screen: 'start' }),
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

test('the keys of the piano are never held back, and a click that no pointer made is always taken', async () => {
  await on('screen-keys', {}, async (page) => {
    const result = await page.evaluate(() => {
      const { hand, go } = window;
      const out = {};
      const key = hand.middle('.part-keys .k.w[data-midi="60"]');
      go('start');
      hand.wait(5000);
      hand.press(...key);
      go('keys');
      hand.wait(40);
      hand.tap(...key);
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
    assert.deepEqual(result, { key: ['key 60 down', 'key 60 up'], tool: ['again'], after: ['menu open', 'back'] });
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
    const key = await point('.part-keys .k.w[data-midi="60"]', 0);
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
    assert.deepEqual(await sent(page), ['key 60 down', 'main', 'key 60 up']);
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
    assert.deepEqual(await sent(page), ['key 60 down', 'pause', 'main', 'key 60 up']);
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
    assert.equal(await page.title(), 'Piano practice: fixtures of the view');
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
  const fixtures = ['solfege-wrong', 'solfege-chord', 'solfege-paused', 'solfege-along', 'wrong', 'unsure', 'building', 'follow-chord', 'screen-keys'];
  // (On the tablet the keys carry names too.)
  await Promise.all([[390, 844], [768, 1024], [1200, 608]].map(async (size) => {
    for (const fixture of fixtures) await on(fixture, { size }, async (page) => {
      const seen = await page.evaluate(() => {
        const open = [];
        let marked = 0;
        const walker = document.createTreeWalker(document.querySelector('.view-practice') ?? document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!/\b(Do|Re|Mi|Fa|Sol|La|Si|[B-HJ])\b|\bA\b(?! [a-z.])|\bI\b(?! played)/.test(node.nodeValue)) continue;
          if (node.parentElement.closest('[translate="no"]')) marked += 1;
          else if (!node.parentElement.closest('script, style')) open.push(node.nodeValue.trim().slice(0, 50));
        }
        return { open, marked };
      });
      for (const words of seen.open) found.push(`${fixture} ${size.join('x')}: ${words}`);
      assert.ok(seen.marked > 0, `${fixture}: there are names to leave alone`);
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
    }, address('menu'));
    const frame = await (await page.waitForSelector('iframe')).contentFrame();
    await frame.waitForFunction(() => Boolean(document.documentElement.dataset.ready), null, { timeout: 30000 });
    assert.deepEqual(await frame.evaluate(() => [window.fixture.error, window.fixture.errors, window.history.state]), [null, [], null]);
    await frame.evaluate(() => window.fixture.show({ ...window.fixture.model, menu: null }));
    assert.equal(await page.evaluate(() => window.history.length), count);
  } finally {
    await context.close();
  }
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
    const rows = await rowsOf(page, 0);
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
