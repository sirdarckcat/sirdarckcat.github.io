// PROPOSAL (scratch, r2:plan): Models for the pictures of the plan. tests/views.html?fixture=plan:<name>

import { fixtures as ready } from './models.js'; // base from

/** @param {object} tools  from fixtureTools() of tests/fixtures/models.js */
export function fixtures(tools) {
  const { chart, model, practice, input } = tools;
  const both = chart('both');
  const right = chart('right');
  const heard = (level, ...keys) => ({ level, notes: keys.map((midi, index) => ({ midi, strength: Math.max(0.2, 0.9 - 0.2 * index) })) });
  const all = {};
  // Bar 8: a chord in each hand (A flat, C under E flat, G flat, E flat); the next step is a chord in each hand again.
  all.fingers = { model: model({ practice: practice(both, { step: 100 }) }) };
  all['fingers-next-only'] = { model: model({ practice: practice(both, { step: 14 }) }) };
  // Not sure of two of them.
  all['fingers-unsure'] = {
    model: model({
      practice: practice(both, {
        step: 100, verdict: { kind: 'unsure', have: [56, 75], missing: [60, 78, 87] }, message: 'C, G flat and E flat not heard. Again?',
      }),
    }),
  };
  all['fingers-building'] = {
    model: model({
      practice: practice(both, { step: 100, verdict: { kind: 'building', have: [56, 60, 75], missing: [78, 87] }, message: 'Three of five keys so far.' }),
    }),
    heard: heard(-26, 56, 60, 75),
  };
  all['fingers-wrong'] = {
    model: model({
      practice: practice(both, { step: 100, verdict: { kind: 'wrong', have: [56], missing: [60, 75, 78, 87], wrong: [62] }, message: 'D is not in this chord.' }),
    }),
    heard: heard(-26, 62),
  };
  all['fingers-right'] = { model: model({ settings: { hands: 'right' }, practice: practice(right, { step: 100 }) }) };
  all['fingers-keys'] = {
    model: model({ settings: { input: 'keys' }, input: input('keys', 'listening'), practice: practice(both, { step: 100 }) }),
  };
  all['fingers-paused'] = { model: model({ practice: practice(both, { step: 100, state: 'paused', message: 'Paused. Nothing is counted.' }) }) };
  // The number at the corner of a flag over every kind of name: sharps, Do Re Mi, many keys, small flags under a sheet of music.
  for (const [name, settings] of Object.entries({
    sharps: { transpose: 1 }, solfege: { names: 'solfege' }, 'solfege-sharps': { names: 'solfege', transpose: 1 },
    sheet: { score: 'staff' }, 'sheet-sharps': { score: 'staff', transpose: 1 }, 'sheet-solfege': { score: 'staff', names: 'solfege', transpose: 1 },
  })) {
    const one = chart('both', settings.transpose || 0);
    for (const step of [100, 0, 33, 60, 14]) {
      all[`fingers-${name}-${step}`] = { model: model({ settings, practice: practice(one, { step }) }) };
    }
  }
  // The replay screen: the pass just played, 42 seconds in.
  const then = (more) => practice(both, { step: 60, ...more });
  all.replay = { model: { ...model({ practice: then({}) }), replay: { at: 42, seconds: 84, input: 'mic', id: '', begun: 0 } } };
  all['replay-earlier'] = {
    model: {
      ...model({ practice: then({ state: 'paused' }) }),
      replay: { at: 42, seconds: 84, input: 'mic', id: 't1', begun: Date.UTC(2026, 11, 19, 18, 42) },
    },
  };
  const alongThen = (step, status) => ({
    ...model({ settings: { mode: 'along', tempo: 0.7 }, practice: then({ step, lastAdvance: { step: step - 1, status } }) }),
    replay: { at: 42, seconds: 84, input: 'mic', id: '', begun: 0 },
  });
  for (const status of ['early', 'late', 'miss', 'hit']) all[`replay-along-${status}`] = { before: [alongThen(59, 'hit')], model: alongThen(60, status) };
  all['replay-end'] = {
    model: { ...model({ practice: then({ step: 105, state: 'finished' }) }), replay: { at: 84, seconds: 84, input: 'mic', id: '', begun: 0 } },
  };
  all['replay-said'] = {
    model: {
      ...model({ practice: then({ verdict: { kind: 'wrong', have: [], missing: [], wrong: [62] }, message: 'D is not in this chord.' }) }),
      replay: { at: 42, seconds: 84, input: 'mic', id: '', begun: 0 },
    },
  };
  const said = { verdict: { kind: 'wrong', have: [], missing: [], wrong: [62] }, message: 'D is not in this chord.' };
  const earlier = { input: 'mic', id: 't1', begun: Date.UTC(2026, 11, 19, 18, 42) };
  all['replay-earlier-plays'] = { model: { ...model({ practice: then({}) }), replay: { at: 42, seconds: 84, ...earlier } } };
  all['replay-earlier-said'] = { model: { ...model({ practice: then(said) }), replay: { at: 42, seconds: 84, ...earlier } } };
  all['replay-paused'] = { model: { ...model({ practice: then({ state: 'paused' }) }), replay: { at: 42, seconds: 84, input: 'mic', id: '', begun: 0 } } };
  all['replay-long'] = { model: { ...model({ practice: then({}) }), replay: { at: 3729, seconds: 4470, input: 'mic', id: '', begun: 0 } } };
  all['replay-earlier-long'] = { model: { ...model({ practice: then({ state: 'paused' }) }), replay: { at: 3729, seconds: 4470, ...earlier } } };
  // The pages and the menu with something to hear.
  const base = ready(tools);
  const seen = (name, change) => ({ ...base[name], model: change(base[name].model) });
  for (const name of ['summary', 'summary-along', 'summary-end-of-song']) {
    all[name] = seen(name, (m) => ({ ...m, summary: { ...m.summary, replay: 84, takes: 5 } }));
    all[`${name}-first`] = seen(name, (m) => ({ ...m, summary: { ...m.summary, replay: 84, takes: 0 } }));
  }
  const withTakes = (m, more) => ({ ...m, menu: { ...m.menu, takesSaid: '5 of this song, the last one today at 18:42', ...more } });
  all.menu = seen('menu', (m) => withTakes(m, { replay: 84 }));
  all['menu-staff'] = seen('menu', (m) => ({ ...m, settings: { ...m.settings, score: 'staff' } }));
  all['soundcheck-noisy'] = base['pages:soundcheck-noisy'] || base['soundcheck'];
  all['menu-takes'] = seen('menu', (m) => withTakes(m, { replay: 0 }));
  all['menu-hear'] = seen('menu', (m) => ({ ...m, menu: { ...m.menu, replay: 84 } }));
  for (const name of ['start', 'start-returning', 'soundcheck', 'soundcheck-finished']) all[name] = base[name];
  // plan takes
  const T = (day, time) => Date.parse(day + 'T' + time + ':00Z');
  const take = (id, day, time, more = {}) => ({
    id, at: T(day, time), name: '', seconds: 84, input: 'mic', mode: 'follow', hands: 'both', tempo: 1, transpose: 0, title: 'Part A 1',
    steps: 52, confirmed: 46, rounds: 1, kept: true, ...more,
  });
  const takes = [
    take('a', '2026-12-27', '18:42'),
    take('b', '2026-12-27', '18:05', { hands: 'right', mode: 'along', tempo: 0.7, seconds: 260, title: 'Part A 2', steps: 106, confirmed: 98 }),
    take('c', '2026-12-26', '20:11', { name: 'First time without stopping', seconds: 372, title: 'The Entertainer', steps: 952, confirmed: 871 }),
    take('d', '2026-12-19', '17:30', { seconds: 48, title: 'Part A 1', steps: 106, confirmed: 12, rounds: 0 }),
    take('e', '2025-12-30', '09:15', { hands: 'left', seconds: 731, title: 'Trio', steps: 380, confirmed: 344 }),
  ];
  const sheet = (more = {}) => seen('menu', (m) => ({
    ...m, menu: { ...m.menu, at: 'takes', takes, now: T('2026-12-27', '19:02'), room: { count: 12, songs: 3, bytes: 86e6, limit: 500e6 }, takesNote: '', reading: '', ...more },
  }));
  all.takes = sheet();
  all['takes-reading'] = sheet({ reading: 'b' });
  const full = 'There was no room for the last recording. It can be heard until this page is closed.';
  all['takes-note'] = sheet({ takesNote: full, takes: [take('n', '2026-12-27', '18:58', { kept: false, seconds: 45, confirmed: 31, steps: 52 }), ...takes] });
  all['takes-off'] = seen('menu', (m) => ({ ...m, recording: 'off', menu: { ...m.menu, at: 'takes', takes: [], now: T('2026-12-27', '19:02'), room: { count: 7, songs: 2, bytes: 41e6, limit: 500e6 }, takesNote: '', reading: '' } }));
  all['takes-empty'] = sheet({ takes: [], room: { count: 7, songs: 2, bytes: 41e6, limit: 500e6 } });
  return all;
}
