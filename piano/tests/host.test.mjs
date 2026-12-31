// host.js: what the page around this one has to do with the microphone, and what the player is told of it. Against a stand-in for the
// frame of claude.ai (fixtures/fake-claude.js); tests/host-page.test.mjs goes the same ways in a real browser.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { createHost, hostError } from '../host.js';
import { describeError } from '../mic.js';
import { createFakeClaude } from './fixtures/fake-claude.js';

const NOTE = 'piano-follow:v1:asked';
const LINK = 'https://claude.ai/artifact/A1b2C3d4E5f6G7h8J9k0Lm';
const refusal = describeError('permission-denied', 'NotAllowedError: no');

/** A host in such a frame, with a clock that only the test moves: `wait(seconds)`. */
function open(claude) {
  let time = 100;
  const timers = new Map();
  let ids = 0;
  const said = [];
  const host = createHost({
    win: claude.window,
    doc: claude.document,
    later: (run, ms) => {
      timers.set(++ids, { at: time + ms / 1000, run });
      return ids;
    },
    cancelLater: (id) => timers.delete(id),
    now: () => time,
    onChange: (say) => said.push(say),
  });
  const wait = async (seconds) => {
    time += seconds;
    for (const [id, timer] of [...timers]) if (timer.at <= time && timers.delete(id)) timer.run();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { host, said, wait, timers };
}

/** The microphone is asked for, and refused after `seconds`; meanwhile the person has `answered`. */
async function refused({ host, wait }, seconds, answered = () => {}) {
  host.asking();
  await wait(seconds);
  answered();
  return host.explain(refusal);
}

describe('how things stand', () => {
  test('without anybody around there is nothing to say, nothing is asked and nothing is written down', async () => {
    for (const win of [{}, { claude: null }, { claude: {} }, undefined, { get claude() { throw new Error('no'); } }]) {
      const said = [];
      const later = () => assert.fail('no timer');
      const host = createHost({ win, doc: undefined, later, cancelLater: later, now: () => 0, onChange: (say) => said.push(say) });
      await host.ready;
      host.asking();
      assert.equal(await host.explain(refusal), refusal, 'an error stays as it is');
      host.answered();
      assert.deepEqual([host.there, host.say, said], [false, '', []]);
    }
  });

  test('what the site says is what is said, and a frame that has been given the microphone needs no asking', async () => {
    const cases = [
      ['prompt', false, 'asks'], ['denied', false, 'refused'], ['unavailable', false, 'never'], ['granted', true, ''],
      // A browser that does not tell what a frame may do.
      ['prompt', null, 'asks'], ['denied', null, 'refused'], ['unavailable', null, 'never'], ['granted', null, ''],
      // The browser knows better than the site, and a state nobody has heard of is none.
      ['prompt', true, ''], ['unavailable', true, ''], ['no-such-state', false, ''],
    ];
    for (const [stands, given, say] of cases) {
      const claude = createFakeClaude({ stands, given });
      const { host, said, timers } = open(claude);
      assert.equal(host.there, true);
      await host.ready;
      assert.deepEqual([host.say, said], [say, say ? [say] : []], `${stands}, ${given}`);
      assert.deepEqual([claude.asked, claude.session.size, timers.size], [['microphone'], 0, 0]);
    }
  });

  test('a page of its own window is not a frame that was given the microphone, whatever the browser says of it', async () => {
    const claude = createFakeClaude({ stands: 'unavailable', given: true, framed: false });
    const { host } = open(claude);
    await host.ready;
    assert.equal(host.say, 'never');
  });

  test('a site that fails, or has no permissions to speak of, has nothing to say; one that is silent has three seconds', async () => {
    for (const voice of ['fails', 'mute']) {
      const claude = createFakeClaude({ voice });
      const opened = open(claude);
      await opened.host.ready;
      assert.equal(opened.host.say, '', voice);
      assert.equal(await refused(opened, 5), refusal, `${voice}: somebody was asked, and what mic.js says stands`);
      assert.equal(opened.host.say, '');
    }
    const silent = open(createFakeClaude({ voice: 'silent' }));
    let ready = false;
    silent.host.ready.then(() => (ready = true));
    await silent.wait(2.9);
    assert.equal(ready, false);
    await silent.wait(0.2);
    assert.deepEqual([ready, silent.host.say, silent.timers.size], [true, '', 0]);
  });
});

describe('a request for the microphone', () => {
  test('refused by a site that does not say how things stand: nobody was asked, or the frame has no leave, so it gives none', async () => {
    const barred = describeError('blocked-by-embedder', refusal.detail);
    // [how it answers, what the browser says of the frame, the error, seconds until it, whether the site is behind it]
    const cases = [
      ['mute', null, refusal, 0.01, true], ['fails', null, refusal, 0.01, true], ['mute', false, barred, 0.01, true],
      ['mute', false, barred, 4, true], ['mute', null, refusal, 4, false], ['mute', true, refusal, 0.01, false],
    ];
    for (const [voice, given, error, seconds, isBehind] of cases) {
      const opened = open(createFakeClaude({ voice, given, link: LINK }));
      await opened.host.ready;
      opened.host.asking();
      await opened.wait(seconds);
      const told = await opened.host.explain(error);
      const why = `${voice}, ${given}, ${error.code}, ${seconds} s`;
      assert.deepEqual([told.code, told.fix || ''], isBehind ? ['host-never', 'copy'] : ['permission-denied', ''], why);
      assert.equal(opened.host.say, isBehind ? 'never' : '', why);
    }
  });

  test('a yes loads the page again: there it says that it is allowed now, until the next request, and on no later load', async () => {
    for (const given of [true, null]) {
      const claude = createFakeClaude({ given: given === null ? null : false });
      const before = open(claude);
      await before.host.ready;
      before.host.asking();
      assert.equal(claude.session.get(NOTE), '1');
      // The person says yes, and all the page still hears of it is that it is left.
      const load = async () => {
        const next = createFakeClaude({ stands: 'granted', given, session: claude.session });
        const opened = open(next);
        await opened.host.ready;
        return opened;
      };
      const { host, said } = await load();
      assert.equal(host.say, 'allowed');
      assert.equal(claude.session.size, 0, 'said once');
      host.asking();
      assert.deepEqual([host.say, said, claude.session.size], ['', ['allowed', ''], 0]);
      host.answered();
      assert.equal((await load()).host.say, '');
    }
  });

  test('a page that was loaded again without an answer, or after a no, does not say that it is allowed', async () => {
    for (const [stands, say] of [['prompt', 'asks'], ['denied', 'refused'], ['unavailable', 'never']]) {
      const claude = createFakeClaude({ stands, session: new Map([[NOTE, '1']]) });
      const { host } = open(claude);
      await host.ready;
      assert.deepEqual([host.say, claude.session.size], [say, 0]);
    }
  });

  test('where the storage throws it all goes on, and only what outlives a load is lost', async () => {
    const opened = open(createFakeClaude({ session: null }));
    await opened.host.ready;
    const error = await refused(opened, 5);
    assert.deepEqual([opened.host.say, error.code], ['asks', 'permission-denied']);
  });

  // [what it is, how the site stands before, after, what the browser says of the frame then, seconds until the refusal,
  //  what the player is told, what is said from then on, whether the note stays]
  const outcomes = [
    ['the person says no', 'prompt', 'denied', false, 4, hostError('host-refused', refusal.detail), 'refused', false],
    ['it was told no on another day', 'denied', 'denied', false, 0.01, hostError('host-refused', refusal.detail), 'refused', false],
    ['the person closes the question', 'prompt', 'prompt', false, 4, hostError('permission-denied/asks', refusal.detail), 'asks', false],
    ['it has stopped asking', 'prompt', 'prompt', false, 0.01, hostError('host-refused', refusal.detail), 'refused', false],
    ['there is no microphone for any page', 'unavailable', 'unavailable', false, 0.01, hostError('host-never', refusal.detail), 'never', false],
    ['the person says yes, and the page is not loaded again', 'prompt', 'granted', false, 10, hostError('host-late', refusal.detail), 'asks', true],
    ['the same where the browser does not tell', 'prompt', 'granted', null, 10, hostError('host-late', refusal.detail), 'asks', true],
    ['they have said yes in another tab', 'granted', 'granted', false, 0.01, hostError('host-late', refusal.detail), '', false],
    ['the browser asks, and the person says no', 'granted', 'granted', true, 4, refusal, '', false],
    ['the browser refuses unasked', 'granted', 'granted', true, 0.01, describeError('permission-denied', refusal.detail, 'unasked'), '', false],
    ['the same where the browser does not tell', 'granted', 'granted', null, 4, refusal, '', false],
  ];
  for (const [why, before, after, given, seconds, told, say, noted] of outcomes) {
    test(`refused: ${why}`, async () => {
      const claude = createFakeClaude({ stands: before, given });
      const opened = open(claude);
      await opened.host.ready;
      const error = await refused(opened, seconds, () => (claude.stands = after));
      assert.deepEqual({ ...error }, { ...told });
      assert.deepEqual([opened.host.say, claude.session.has(NOTE)], [say, noted]);
    });
  }

  test('any other trouble with the microphone is none of its business', async () => {
    const { host } = open(createFakeClaude({ stands: 'denied' }));
    await host.ready;
    for (const code of ['no-microphone', 'microphone-busy', 'device-lost', 'unknown']) {
      const error = describeError(code);
      assert.equal(await host.explain(error), error);
    }
  });
});

describe('the ways out', () => {
  test('to where there is a microphone: a link to claude.ai is to be copied, any other can be opened, and without one that is told in words', async () => {
    const cases = [[LINK, 'copy', LINK], ['https://piano.example/app/', 'open', 'https://piano.example/app/'], ['', '', '']];
    for (const [link, fix, address] of cases) {
      const opened = open(createFakeClaude({ stands: 'unavailable', link }));
      await opened.host.ready;
      const first = opened.host.never();
      assert.deepEqual([first.code, first.fix, first.link, first.detail], ['host-never', fix, address, '']);
      const later = await refused(opened, 0);
      assert.deepEqual({ ...later }, { ...first, detail: refusal.detail });
      assert.match(first.hint, /your browser, for example Safari or Chrome/);
    }
  });

  test('the link is copied, or it is said that it was not', async () => {
    const claude = createFakeClaude({ stands: 'unavailable', link: LINK });
    const { host } = open(claude);
    assert.deepEqual([await host.copyLink(), claude.copied], [true, [LINK]]);
    claude.clipboard = false;
    assert.equal(await host.copyLink(), false);
    delete claude.window.navigator;
    assert.equal(await host.copyLink(), false);
  });

  test('the permissions: switched on there, the microphone is allowed, here at once and after the load that follows', async () => {
    const claude = createFakeClaude({ stands: 'denied', panel: () => (claude.stands = 'granted') });
    const { host } = open(claude);
    await host.ready;
    assert.equal(await host.openPermissions(), null);
    assert.deepEqual([claude.opened, host.say, claude.session.has(NOTE)], [1, 'allowed', true]);
    const next = open(createFakeClaude({ stands: 'granted', given: true, session: claude.session }));
    await next.host.ready;
    assert.equal(next.host.say, 'allowed');
  });

  test('the permissions: closed as they were, nothing has changed', async () => {
    const claude = createFakeClaude({ stands: 'denied' });
    const { host, said } = open(claude);
    await host.ready;
    assert.equal(await host.openPermissions(), null);
    assert.deepEqual([host.say, said, claude.session.size], ['refused', ['refused'], 0]);
  });

  test('the permissions do not open: the way there by hand is told, now and from then on', async () => {
    const claude = createFakeClaude({ stands: 'denied', panel: null });
    const opened = open(claude);
    await opened.host.ready;
    const error = await opened.host.openPermissions();
    assert.deepEqual([error.code, error.fix, claude.session.size], ['host-refused', '', 0]);
    assert.match(error.hint, /menu beside the name of this page .* More, then Permissions/);
    assert.equal((await refused(opened, 0)).hint, error.hint);
  });
});

describe('its words', () => {
  const keys = [
    'host-refused', 'host-refused/by-hand', 'host-never', 'host-never/copy', 'host-never/open', 'host-late', 'permission-denied/asks',
  ];

  test('whole sentences that name no button and nothing a player cannot act on; every one with a hint of its own', () => {
    for (const key of keys) {
      const { code, message, hint } = hostError(key, '', LINK);
      assert.equal(code, key.split('/')[0]);
      for (const text of [message, hint]) {
        assert.match(text, /^[A-Z][^<>{}!]*[.]$/, key);
        assert.doesNotMatch(text, /Error|undefined|null|getUserMedia|iframe|\b(press|click|tap|button)/i, key);
      }
    }
    assert.equal(new Set(keys.map((key) => hostError(key).hint)).size, keys.length);
  });

  test('a link is told only where it is what helps', () => {
    for (const key of keys) {
      const { fix, link } = hostError(key, '', LINK);
      assert.equal(link, ['copy', 'open'].includes(fix) ? LINK : '', key);
      assert.ok(Object.isFrozen(hostError(key)));
    }
  });
});
