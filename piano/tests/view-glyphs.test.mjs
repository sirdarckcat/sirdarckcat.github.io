// Tests for the lettering (view-glyphs.js): what is drawn, what is said to assistive technology, and that
// nothing a person or a file wrote can become markup. How the drawings look is for the fixture 'glyphs' of
// tests/views.html.
// Run with: node --test piano/tests/view-glyphs.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import { accidentalSvg, chordHtml, iconSvg, ICONS, nameSvg, nameWidth, spokenName, STATUS_ICON, textHtml } from '../view-glyphs.js';

/** What a screen reader finds in the markup: the pictures are hidden, their words are text. */
const heard = (html) => html.replace(/<svg[^]*?<\/svg>/g, '').replace(/<[^>]+>/g, '');

test('textHtml: every sign is drawn and said, and never parted from its letter', () => {
  assert.equal(textHtml('No signs here.'), 'No signs here.');
  assert.equal(textHtml(''), '');
  assert.equal(textHtml(null), '');
  assert.equal(textHtml(undefined), '');
  assert.equal(textHtml('a < b & c'), 'a &lt; b &amp; c');
  const said = textHtml('Once more: B♭, the first B♭ below middle C.');
  assert.equal(said.match(/<span class="nb">/g).length, 2, 'both names are kept on one line');
  assert.match(said, /^Once more: <span class="nb">B<svg class="fl"[^]*?<\/svg><span class="vh"> flat<\/span>,<\/span> the first /);
  assert.match(said, / the first <span class="nb">B<svg/);
  assert.ok(!/[♭♯♮]/.test(said), 'every sign is drawn');
  assert.equal(heard(said), 'Once more: B flat, the first B flat below middle C.');
  assert.match(textHtml('F♯ minor · 96 BPM'), /^<span class="nb">F<svg[^]*<\/span> minor · 96 BPM$/);
  assert.equal(heard(textHtml('C♮ again')), 'C natural again');
  assert.equal(textHtml('Bb and F#'), 'Bb and F#', 'in a sentence the letters b and # are letters');
});

test('names and chord symbols: drawn from their form, spoken in words', () => {
  assert.equal(spokenName('Bb'), 'B flat');
  assert.equal(spokenName('F♯'), 'F sharp');
  assert.equal(spokenName('C♮'), 'C natural');
  assert.equal(spokenName('Cdim'), 'Cdim', 'what is no note name is said as it is');
  assert.match(nameSvg('Bb'), /^<svg class="nm" [^>]*role="img" aria-label="B flat"/);
  assert.match(nameSvg('Bb', { label: null }), /aria-hidden="true"/);
  const held = nameSvg('E', { size: 40, label: 'E, held', cls: 'big' });
  assert.match(held, /^<svg class="nm big" [^>]*style="font-size:40px" role="img" aria-label="E, held"/);
  assert.equal(nameSvg('H'), '');
  assert.equal(nameSvg('Bbb'), '');
  assert.equal(nameWidth('H'), 0);
  assert.ok(nameWidth('Bb') > nameWidth('B') && nameWidth('F#') > nameWidth('F'));
  for (const letter of 'ABCDEFG') {
    for (const sign of ['', 'b', '♭', '#', '♯', '♮']) {
      const name = letter + sign;
      assert.match(nameSvg(name), /^<svg/, name);
      const [, width] = /viewBox="0 -8 ([\d.]+) 108"/.exec(nameSvg(name));
      assert.ok(Math.abs(nameWidth(name) - Number(width) * 0.0072) < 1e-9, `${name} is as wide as it says`);
    }
  }

  assert.equal(heard(chordHtml('Bbm7/Ab')), 'B flatm7/A flat');
  assert.match(chordHtml('Bbm'), /^B<svg class="fl"[^]*<\/span>m$/);
  assert.equal(chordHtml('N.C.'), 'N.C.');
});

test('marks: one for every way a step can end, and nothing for a mark there is not', () => {
  for (const [status, name] of Object.entries(STATUS_ICON)) assert.ok(ICONS[name], `${status} is shown as ${name}`);
  assert.deepEqual(Object.keys(STATUS_ICON).sort(), ['early', 'hit', 'late', 'miss', 'skipped', 'unconfirmed']);
  assert.match(iconSvg('tick', 'big'), /^<svg class="ic big" viewBox="0 0 24 24" aria-hidden="true"/);
  for (const none of ['', 'nothing', 'constructor', '__proto__']) {
    assert.equal(iconSvg(none), '');
    assert.equal(accidentalSvg(none), '');
  }
  const drawn = /^<svg class="ic"[^>]*>(<path fill-rule="evenodd" d="M[^"]+"\/>)+<\/svg>$/;
  for (const name of Object.keys(ICONS)) assert.match(iconSvg(name), drawn, name);
});

test('text from a song or a file cannot become markup', () => {
  const nasty = '<img src=x onerror="boom()">♭';
  for (const html of [textHtml(nasty), chordHtml(nasty), nameSvg('C', { label: nasty, cls: nasty }), iconSvg('tick', nasty)]) {
    assert.doesNotMatch(html, /<img/);
    assert.doesNotMatch(html.replace(/<svg[^>]*>/g, (tag) => tag.replace(/"[^"]*"/g, '""')), /onerror="/, 'nor a new attribute');
  }
});
