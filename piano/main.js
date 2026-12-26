// The page's own start, with a window on what goes through it: the model, the actions, the time of the song, and a look at the
// document after every render.
import { startApp } from './app.js';
import { createView } from './view.js';
window.__log = [];
window.__auto = null; // { late: s, jitter: s, skip: [steps], wrong: { step: midi } }: plays along by the clock
window.__rec = null; // a list: what stands where in every frame
let struck = -1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const seenIn = (el) => Boolean(el && !el.closest('[hidden]') && el.getClientRects().length);
const text = (sel) => { const el = document.querySelector(sel); return el && seenIn(el) ? el.textContent.replace(/\s+/g, ' ').trim() : null; };
const nowAt = () => {
  for (const el of document.querySelectorAll('.part-score .sc-now')) {
    const t = el.style.transform;
    if (t.includes('-9999')) continue;
    const m = /translate3d\(([-\d.]+)px/.exec(t);
    const line = el.closest('.sc-unit');
    return { x: Number(m[1]) + parseFloat(line.style.left), y: parseFloat(line.style.top) };
  }
  return null;
};
window.__place = nowAt;
// What the three places say: the sheet, the keyboards, the sign and the place line.
window.__look = () => {
  const model = window.__model;
  const p = model.practice;
  const layout = window.__view.layout();
  const step = p ? p.step : null;
  const s = p && step < model.chart.steps.length ? model.chart.steps[step] : null;
  const sheet = document.querySelector('.part-score');
  const base = sheet ? sheet.getBoundingClientRect() : null;
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map((v) => Math.round(v * 10) / 10); };
  const blocks = {};
  for (const el of document.querySelectorAll('.part-score .sc-due')) {
    if (el.hidden || !seenIn(el)) continue;
    const hand = el.classList.contains('hand-R') ? 'R' : 'L';
    blocks[hand] = {
      midi: [...el.querySelectorAll('.sc-key')].map((k) => Number(k.dataset.midi)).sort((a, b) => a - b),
      heard: [...el.querySelectorAll('.sc-key.heard')].map((k) => Number(k.dataset.midi)).sort((a, b) => a - b),
      cls: [...el.classList].filter((c) => !['sc-due', `hand-${hand}`].includes(c)).join(' '), box: box(el),
    };
  }
  const flags = [...document.querySelectorAll('.part-keys .fg:not(.off)')].filter(seenIn).map((el) => ({
    cls: el.className.replace('fg ', ''), says: el.querySelector('.fb').getAttribute('aria-label'), size: parseFloat(el.style.fontSize), box: box(el.querySelector('.fb')) }));
  const keys = {};
  for (const el of document.querySelectorAll('.part-keys .k.on')) {
    if (!seenIn(el)) continue;
    const kind = /s-(\w+)/.exec(el.className)[1];
    (keys[kind] ??= new Set()).add(Number(el.dataset.midi));
  }
  for (const k of Object.keys(keys)) keys[k] = [...keys[k]].sort((a, b) => a - b);
  const filled = [...document.querySelectorAll('.part-score .sc-line.on .sc-no.on')].map((e) => Number(e.textContent));
  return {
    screen: model.screen, state: p && p.state, mode: model.settings.mode, step, bar: s && s.bar, beat: s && s.beat,
    want: s && { R: s.notes.filter((n) => n.hand === 'R').map((n) => n.midi).sort((a, b) => a - b), L: s.notes.filter((n) => n.hand === 'L').map((n) => n.midi).sort((a, b) => a - b) },
    verdict: p && { kind: p.verdict.kind, have: [...p.verdict.have], missing: [...p.verdict.missing], wrong: [...p.verdict.wrong], tries: p.verdict.tries, of: p.verdict.of },
    msg: p && p.message, blocks, flags, keys, filled, now: nowAt(), sheetAt: base && [base.left, base.top, base.width, base.height].map(Math.round),
    lines: [...document.querySelectorAll('.part-score .sc-line.on')].filter(seenIn).map((e) => [...e.querySelectorAll('.sc-bar')].map((b) => Number(b.dataset.step))),
    bars: [...document.querySelectorAll('.part-score .sc-line.on')].filter(seenIn).map((e) => [...e.querySelectorAll('.sc-no')].map((x) => Number(x.textContent))),
    strays: [...document.querySelectorAll('.part-score .sc-stray')].filter(seenIn).map((e) => Number(e.dataset.midi)),
    marks: [...document.querySelectorAll('.part-score .sc-line.on .sc-m')].filter(seenIn).map((e) => e.className.replace('sc-m', '').trim() + (e.querySelector('.sc-x') ? '+x' : '')),
    sign: { word: text('.part-sign-line .sg-word'), chips: [...document.querySelectorAll('.part-sign-line .sg-chip')].filter(seenIn).map((e) => (e.querySelector('[aria-label]') || e).getAttribute('aria-label') || e.textContent),
      msg: text('.part-sign-line .sg-msg'), live: text('.part-sign-line .sg-live') },
    place: { letter: text('.part-sign-place .sg-letter'), name: text('.part-sign-place .sg-name'), bar: text('.part-sign-place .sg-bar') },
    main: text('.part-sign-controls .sg-main'), notice: text('.view-notice'), score: layout && layout.score && { rows: layout.score.rows, cols: layout.score.cols, space: layout.score.space },
    panels: layout ? layout.panels.length : 0,
  };
};
startApp({ root: document.getElementById('app'), createView: (root, hooks) => {
  const view = createView(root, hooks);
  window.__act = (action) => hooks.onAction(action);
  window.__view = view;
  let last = '';
  return { ...view, render(model) {
    window.__model = model;
    const out = view.render(model);
    const p = model.practice;
    const key = JSON.stringify([model.screen, p && p.step, p && p.state, p && p.verdict && [p.verdict.kind, p.verdict.have, p.verdict.missing, p.verdict.wrong], p && p.countIn && p.countIn.beat]);
    if (key !== last) {
      last = key;
      window.__log.push({ key, at: performance.now(), songTime: window.__songTime ?? null });
      if (window.__watch && p) window.__watch();
      if (window.__saw) window.__saw(JSON.stringify({ step: p ? p.step : null, screen: model.screen, status: model.input.status, last: p && p.lastAdvance }));
    }
    return out;
  }, frame(time) {
    window.__songTime = time.songTime;
    window.__songAt = { at: performance.now(), songTime: time.songTime };
    const out = view.frame(time);
    const { __auto: auto, __model: model, __rec: rec } = window;
    if (rec) {
      const at = nowAt();
      rec.push([performance.now(), time.songTime, at && at.x, at && at.y, model.practice.step,
        [...document.querySelectorAll('.part-score .sc-line.on')].map((e) => [...e.querySelectorAll('.sc-no')].map((x) => x.textContent).join('+')).join('|')]);
    }
    if (auto && model.practice && model.practice.state === 'playing') {
      const { step } = model.practice;
      const s = model.chart.steps[step];
      if (s && step !== struck) {
        const due = s.time + ((auto.at || {})[step] ?? auto.late ?? 0) + (auto.jitter || 0) * (((step * 7919) % 13) / 6 - 1);
        if (time.songTime >= due) {
          struck = step;
          const keys = (auto.keys || {})[step] ?? s.notes.map((n) => n.midi);
          if (!(auto.skip || []).includes(step)) (async () => { if (auto.ear) { window.__ear([{ type: 'match' }]); return; } window.__midi.down(keys); await sleep(60); window.__midi.up(keys); })();
        }
      }
    }
    return out;
  } };
} });
