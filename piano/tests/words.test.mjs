// The words the controller puts on the screen (words.js): note names in the key of the song, in letters and as Do Re Mi,
// the one line of the sign for every verdict, and the sentences of the summary, the sound check, the songs, the recordings, the
// menu and the trouble screen.
// Run: node --test piano/tests/words.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { buildChart } from '../chart.js';
import { keyFromSignature, noteName } from '../theory.js';
import {
  addedLine, askingLine, backLine, barLabel, barsSpan, barsTitle, buildingLine, caughtUpLine, checkedLine, checkNote, chordAsk,
  chordFinding, cleanTitle, copiedNotice, darkLine, darkNotice, dayShort, dayTitle, deafLine, emptyBarsNotice, emptyHandNotice,
  fingersNotice, fullOfNamesNotice, importErrorLine, INPUT_ABOUT, keyLabel, keyTitle, lengthWords, levelFinding, listOf,
  lowNotesFinding, midiTrouble, missedLine, movedOnLine, namesFor, noiseLine, noKeyboardWarning, noLyricsLine, oneHandLine,
  oneHandNotice, openedNotice, placeTitle, RECORDED, recordingNotice, refusedLine, repeatLine, roomFinding, roundNotice,
  silentNotice, spotText, stateLine, storageLine, takesLine, takesNoteLine, timeWords, titleFromFileName, transposedFinding,
  tuningFinding, tuningLine, unheardNotice, unopenedNotice, unsavedNotice, unsureLine, verdictLine, waitingLine, wrongLine,
} from '../words.js';
import { SONG_FILE, songFrom } from './fixtures/song.js';

const SONG = songFrom(readFileSync(SONG_FILE));
const FLAT = '\u266d';
const SHARP = '\u266f';
const SONG_KEY = { key: SONG.key }; // D flat major, in letters
const D_MAJOR = { key: { tonic: 'D', mode: 'major' } };
const DO_RE_MI = { key: SONG.key, names: 'solfege' };
const real = (names) => names.replaceAll('b', FLAT).replaceAll('#', SHARP); // as they are shown

describe('note names follow the key of the song', () => {
  test('every key of the octave, with the real signs and never an octave number', () => {
    const octave = (naming) => Array.from({ length: 12 }, (_, i) => keyLabel(60 + i, naming)).join(' ');
    assert.equal(octave(SONG_KEY), real('C Db D Eb E F Gb G Ab A Bb B'));
    assert.equal(octave(D_MAJOR), real('C C# D D# E F F# G G# A Bb B'));
    assert.equal(octave(DO_RE_MI), real('Do Reb Re Mib Mi Fa Solb Sol Lab La Sib Si'));
    assert.equal(octave({ key: { tonic: 'A', mode: 'minor' }, names: 'solfege' }), real('Do Do# Re Re# Mi Fa Fa# Sol Sol# La Sib Si'));
    assert.equal(octave({ key: null }), octave({ key: { tonic: 'C', mode: 'major' } }), 'a song without a key is spelled as C major');
    assert.equal(octave(), octave({ key: null, names: 'letters' }), 'and so is a name nobody said anything about');
    assert.equal(keyLabel(71), 'B', 'the letter B is no flat sign');
  });

  test('one name for a key wherever it is: in every octave, and the one theory.js gives it, in all thirty keys', () => {
    for (const minor of [false, true]) for (let accidentals = -7; accidentals <= 7; accidentals++) {
      const key = keyFromSignature(accidentals, minor);
      for (const names of ['letters', 'solfege']) for (let midi = 21; midi <= 108; midi++) {
        const label = keyLabel(midi, { key, names });
        assert.match(label, names === 'letters' ? /^[A-G][\u266d\u266f]?$/ : /^(Do|Re|Mi|Fa|Sol|La|Si)[\u266d\u266f]?$/);
        assert.equal(label, keyLabel(midi % 12 + 60, { key, names }));
        assert.equal(label, real(noteName(midi, { key, names, octave: false })));
      }
    }
  });

  test('the name of a key signature', () => {
    assert.equal(keyTitle({ tonic: 'Bb', mode: 'minor' }), `B${FLAT} minor`);
    assert.equal(keyTitle({ tonic: 'Bb', mode: 'minor' }, 'letters'), `B${FLAT} minor`);
    assert.equal(keyTitle({ tonic: 'Bb', mode: 'minor' }, 'solfege'), `Si${FLAT} minor`);
    assert.equal(keyTitle({ tonic: 'F#', mode: 'major' }), `F${SHARP} major`);
    assert.equal(keyTitle({ tonic: 'F#', mode: 'major' }, 'solfege'), `Fa${SHARP} major`);
    assert.equal(keyTitle({ tonic: 'C', mode: 'major' }), 'C major');
    assert.equal(keyTitle({ tonic: 'G', mode: 'major' }, 'solfege'), 'Sol major');
    assert.equal(keyTitle({ tonic: 'B', mode: 'minor' }), 'B minor');
    for (const names of ['letters', 'solfege', undefined]) {
      assert.equal(keyTitle(null, names), '');
      assert.equal(keyTitle({ tonic: '', mode: 'major' }, names), '');
      assert.equal(keyTitle({ mode: 'major' }, names), '');
    }
    // The tonic of a song is called what its keys are called.
    for (const minor of [false, true]) for (let accidentals = -7; accidentals <= 7; accidentals++) {
      const key = keyFromSignature(accidentals, minor);
      const tonic = Array.from({ length: 12 }, (_, i) => 60 + i).find((midi) => noteName(midi, { key, octave: false }) === key.tonic);
      for (const names of ['letters', 'solfege']) assert.equal(keyTitle(key, names).split(' ')[0], keyLabel(tonic, { key, names }));
    }
  });

  test('Do Re Mi to begin with where the notes are learned as that, letters everywhere else', () => {
    const doReMi = [
      'es', 'ca', 'gl', 'pt', 'fr', 'it', 'ro', 'el', 'ru', 'uk', 'be', 'bg', 'mk', 'sq', 'tr', 'ar', 'he', 'fa', 'vi', // spoken by many
      'oc', 'co', 'sc', 'fur', 'rm', 'lad', 'ast', 'an', 'wa', 'br', 'eu', 'scn', 'lij', 'vec', // and beside them
      'iw', 'mo', // the older codes of Hebrew and of Romanian
      'es-419', 'es-MX', 'pt-BR', 'fr-CA', 'ca-valencia', 'ar-EG', 'be-tarask', 'fr-Latn-FR', 'pt_PT', 'ES-ar', 'It', ' fr ',
    ];
    for (const language of doReMi) assert.equal(namesFor(language), 'solfege', language);
    const letters = [
      'en', 'en-GB', 'en-US', 'de', 'de-AT', 'nl', 'sv', 'da', 'nb', 'fi', 'pl', 'cs', 'sk', 'hu', 'hr', 'sr', 'sl', 'et', 'lv', 'lt', 'is',
      'ga', 'cy', 'ja', 'ko', 'zh', 'zh-Hant-TW', 'hi', 'th', 'id', 'ms', 'fil', 'sw', 'af',
      // Codes that only begin like one of those above, and what is no language.
      'arn', 'est', 'frr', 'fry', 'rom', 'ital', 'x-es', '', '-', '-es', 'C', '*',
    ];
    for (const language of letters) assert.equal(namesFor(language), 'letters', language);
    for (const none of [undefined, null, 7, true, {}, ['es'], () => 'es']) assert.equal(namesFor(none), 'letters');
  });

  test('a list as it is said', () => {
    assert.equal(listOf([]), '');
    assert.equal(listOf(['A']), 'A');
    assert.equal(listOf(['A', 'B']), 'A and B');
    assert.equal(listOf(['A', 'B', 'C']), 'A, B and C');
  });
});

describe('the one line of the sign', () => {
  const chord = [48, 60, 64, 67, 72]; // C, C, E, G, C: one name three times, low, high and in between

  test('waiting: a hint only where a stretch opens with a chord', () => {
    assert.equal(waitingLine({ keys: chord, first: true }), 'Play all five keys.');
    assert.equal(waitingLine({ keys: [46, 49, 53], first: true }), 'Play all three keys.');
    assert.equal(waitingLine({ keys: [58, 70], first: true }), 'Play both keys.');
    assert.equal(waitingLine({ keys: [70], first: true }), '', 'one key needs no telling');
    assert.equal(waitingLine({ keys: chord, first: false }), '', 'and nothing on every later step');
    assert.equal(waitingLine({ keys: Array.from({ length: 12 }, (_, i) => 48 + i), first: true }), 'Play all 12 keys.');
    assert.equal(waitingLine({ keys: undefined, first: true }), '');
  });

  test('building: how far a chord has got, and the one key that is left', () => {
    assert.equal(buildingLine({ have: [], missing: chord, keys: chord }), '', 'nothing counts yet: nothing to say');
    assert.equal(buildingLine({ have: [48], missing: [60, 64, 67, 72], keys: chord }), 'One of five keys so far.');
    assert.equal(buildingLine({ have: [48, 60], missing: [64, 67, 72], keys: chord }), 'Two of five keys so far.');
    assert.equal(buildingLine({ have: [48, 60, 64], missing: [67, 72], keys: chord }), 'Three of five keys so far.');
    assert.equal(buildingLine({ have: [48, 60, 64, 67], missing: [72], keys: chord }), 'One more: high C.');
    assert.equal(buildingLine({ have: [60, 64, 67, 72], missing: [48], keys: chord }), 'One more: low C.');
    assert.equal(buildingLine({ have: [48, 60, 67, 72], missing: [64], keys: chord }), 'One more: E.');
    assert.equal(buildingLine({ have: [49, 53], missing: [46], keys: [46, 49, 53] }), `One more: low B${FLAT}.`);
    assert.equal(buildingLine({ have: [58], missing: [70], keys: [58, 70] }), `One more: high B${FLAT}.`);
    assert.equal(buildingLine({ have: [62], missing: [66], keys: [62, 66], naming: D_MAJOR }), `One more: F${SHARP}.`);
    assert.equal(buildingLine({ have: [49, 53], missing: [46], keys: [46, 49, 53], naming: DO_RE_MI }), `One more: low Si${FLAT}.`);
    assert.equal(buildingLine({ have: [48, 60], missing: [64, 67, 72], keys: chord, naming: DO_RE_MI }), 'Two of five keys so far.');
  });

  test('wrong, one key wanted: what it was, what to play, and where that is when it is next door', () => {
    assert.equal(wrongLine({ wrong: [69], keys: [68] }), `That was A. Play A${FLAT}. It is the black key just to the left.`);
    assert.equal(wrongLine({ wrong: [69], keys: [70] }), `That was A. Play B${FLAT}. It is the black key just to the right.`);
    assert.equal(wrongLine({ wrong: [70], keys: [69] }), `That was B${FLAT}. Play A. It is the white key just to the left.`);
    assert.equal(wrongLine({ wrong: [64], keys: [65] }), 'That was E. Play F. It is the white key just to the right.');
    assert.equal(wrongLine({ wrong: [60], keys: [62] }), 'That was C. Play D. It is the next white key to the right.');
    assert.equal(wrongLine({ wrong: [70], keys: [68] }), `That was B${FLAT}. Play A${FLAT}. It is the next black key to the left.`);
    assert.equal(
      wrongLine({ wrong: [61], keys: [63], naming: SONG_KEY }),
      `That was D${FLAT}. Play E${FLAT}. It is the next black key to the right.`,
    );
    assert.equal(
      wrongLine({ wrong: [64], keys: [66], naming: SONG_KEY }),
      `That was E. Play G${FLAT}.`,
      'two keys off and of another colour: the flag says it better',
    );
    assert.equal(wrongLine({ wrong: [60], keys: [67] }), 'That was C. Play G.');
    assert.equal(
      wrongLine({ wrong: [65], keys: [66], naming: D_MAJOR }),
      `That was F. Play F${SHARP}. It is the black key just to the right.`,
    );
    assert.equal(
      wrongLine({ wrong: [66], keys: [68], naming: DO_RE_MI }),
      `That was Sol${FLAT}. Play La${FLAT}. It is the next black key to the right.`,
    );
  });

  test('wrong, the right note in the wrong octave', () => {
    assert.equal(wrongLine({ wrong: [82], keys: [70] }), `That was B${FLAT} too high. Play it lower.`);
    assert.equal(wrongLine({ wrong: [58], keys: [70] }), `That was B${FLAT} too low. Play it higher.`);
    assert.equal(wrongLine({ wrong: [36], keys: [72] }), 'That was C too low. Play it higher.');
    assert.equal(wrongLine({ wrong: [82], keys: [70], naming: DO_RE_MI }), `That was Si${FLAT} too high. Play it lower.`);
  });

  test('wrong, several keys heard or several wanted', () => {
    assert.equal(wrongLine({ wrong: [69, 71], keys: [70] }), `Those were A and B. Play B${FLAT}.`);
    // Counted: so many names are cut short on a small phone.
    assert.equal(wrongLine({ wrong: [60, 62, 64], keys: [70] }), `Three wrong keys. Play B${FLAT}.`);
    const flat = (wrong, keys) => wrongLine({ wrong, keys, naming: SONG_KEY });
    assert.equal(flat([54], [58, 70]), `That was G${FLAT}. Play low B${FLAT} and high B${FLAT}.`);
    assert.equal(flat([54], [46, 49, 53]), `That was G${FLAT}. Play low B${FLAT}, D${FLAT} and F.`);
    assert.equal(flat([54], [49, 53]), `That was G${FLAT}. Play D${FLAT} and F.`, 'two different keys need no "low"');
    assert.equal(flat([54], chord), `That was G${FLAT}. It is not in this chord.`);
    assert.equal(flat([54, 56], chord), `Those were G${FLAT} and A${FLAT}. They are not in this chord.`);
    assert.equal(flat([54, 56, 58, 60], chord), 'Four wrong keys. Once more.');
    assert.equal(
      wrongLine({ wrong: [54, 60], keys: [46, 49, 53], naming: DO_RE_MI }),
      `Those were Sol${FLAT} and Do. Play low Si${FLAT}, Re${FLAT} and Fa.`,
    );
  });

  test('wrong, and the source did not say which key', () => {
    assert.equal(wrongLine({ wrong: [], keys: [70] }), `That was not B${FLAT}. Once more.`);
    assert.equal(wrongLine({ wrong: [], keys: [70], naming: DO_RE_MI }), `That was not Si${FLAT}. Once more.`);
    assert.equal(wrongLine({ wrong: [], keys: chord }), 'That was not this chord. Once more.');
    assert.equal(wrongLine({ wrong: undefined, keys: [58, 70] }), 'That was not this chord. Once more.');
  });

  test('unsure: the doubt is the app\'s, and it names what it did not hear when it knows', () => {
    assert.equal(unsureLine({ missing: [46], keys: [46, 49, 53, 70] }), `Low B${FLAT} not heard. Again?`);
    assert.equal(unsureLine({ missing: [72], keys: chord }), 'High C not heard. Again?');
    assert.equal(unsureLine({ missing: [64, 67], keys: chord }), 'E and G not heard. Again?');
    assert.equal(unsureLine({ missing: [48, 72], keys: chord }), 'Two keys not heard. Again?', 'two that a bare name does not tell apart');
    assert.equal(unsureLine({ missing: [46, 53], keys: [46, 49, 53, 70] }), 'Two keys not heard. Again?', 'one of them has a twin');
    assert.equal(unsureLine({ missing: [46, 53], keys: [46, 49, 53] }), `B${FLAT} and F not heard. Again?`);
    assert.equal(unsureLine({ missing: [60, 64, 67], keys: chord }), 'Three keys not heard. Again?');
    assert.equal(unsureLine({ missing: [48, 60, 64, 67], keys: chord }), 'Four keys not heard. Again?');
    assert.equal(unsureLine({ missing: [], keys: chord }), 'Not sure that was it. Again?');
    assert.equal(unsureLine({ missing: chord, keys: chord }), 'Not sure that was it. Again?', 'nothing of it heard is nothing known');
    assert.equal(unsureLine({ missing: undefined, keys: [70] }), 'Not sure that was it. Again?');
    assert.equal(unsureLine({ missing: [70], keys: [70] }), 'Not sure that was it. Again?');
    assert.equal(unsureLine({ missing: [66], keys: [62, 66, 69], naming: D_MAJOR }), `F${SHARP} not heard. Again?`);
    assert.equal(unsureLine({ missing: [46], keys: [46, 49, 53, 70], naming: DO_RE_MI }), `Low Si${FLAT} not heard. Again?`);
    assert.equal(unsureLine({ missing: [64, 67], keys: chord, naming: DO_RE_MI }), 'Mi and Sol not heard. Again?');
  });

  test('every verdict has its line, whoever asks for it', () => {
    const keys = chord;
    const lineOf = (kind, more = {}, first = false, naming = undefined) => {
      return verdictLine({ verdict: { kind, have: [], missing: [], wrong: [], tries: 0, of: 3, ...more }, keys, first, naming });
    };
    const built = { have: [48, 60, 64, 72], missing: [67] };
    assert.equal(lineOf('waiting', {}, true), waitingLine({ keys, first: true }));
    assert.equal(lineOf('waiting'), '');
    assert.equal(lineOf('none', {}, true), '');
    assert.equal(lineOf('building', built), 'One more: G.');
    assert.equal(lineOf('unsure', built, true), 'G not heard. Again?');
    assert.equal(lineOf('unsure', built, false, DO_RE_MI), 'Sol not heard. Again?');
    assert.equal(lineOf('wrong', { ...built, wrong: [65] }), wrongLine({ wrong: [65], keys }));
    assert.equal(lineOf('wrong', { wrong: [65] }, true, DO_RE_MI), wrongLine({ wrong: [65], keys, naming: DO_RE_MI }));
  });

  test('unsure for the second time without the same key: what to do about that one', () => {
    const still = (missing, keys = chord, naming = {}) => unsureLine({ missing, keys, still: true, naming });
    assert.equal(still([64]), 'E not heard. More firmly?');
    assert.equal(still([46], [46, 49, 53, 70]), `Low B${FLAT} not heard. More firmly?`);
    assert.equal(still([72], chord, DO_RE_MI), 'High Do not heard. More firmly?');
    assert.equal(still([64, 67]), 'E and G not heard. Again?', 'several keys are a hand, or a chord too soft: the advice is for one');
    assert.equal(still([]), 'Not sure that was it. Again?');
    const verdict = { kind: 'unsure', have: [48, 60, 64, 72], missing: [67], wrong: [], tries: 2, of: 3 };
    assert.equal(verdictLine({ verdict, keys: chord, first: false, still: true }), 'G not heard. More firmly?');
  });

  test('in a loud room: the reason, and that it is worth another try', () => {
    assert.equal(noiseLine(), 'Noise in the room. I could not hear that one. Again?');
  });

  test('moved on, back, and the states in which nothing is judged', () => {
    assert.equal(movedOnLine('skipped', true), 'Marked as played.');
    assert.equal(movedOnLine('unconfirmed', true), 'Marked as played.');
    assert.equal(movedOnLine('unconfirmed', false), 'Moved on. I could not be sure of that one.');
    assert.equal(movedOnLine('hit', false), '', 'a step that was heard is not talked about');
    assert.equal(movedOnLine('miss', false), '');
    assert.equal(repeatLine('hit'), 'That one is done. Here is the next.');
    for (const status of ['unconfirmed', 'skipped']) assert.equal(repeatLine(status), 'Moved on from that one. Here is the next.');
    assert.equal(oneHandLine(), 'Practise one hand? I hear only one.');
    assert.equal(backLine(7), 'Back to bar 7.');
    assert.equal(backLine(0), 'Back to the pickup.');
    assert.equal(stateLine('follow', 'paused'), 'Paused. Nothing is counted.');
    assert.equal(stateLine('along', 'paused'), 'Paused. Nothing is counted.');
    assert.equal(stateLine('listen', 'paused'), 'Paused.');
    for (const mode of ['follow', 'along', 'listen']) {
      assert.equal(stateLine(mode, 'paused', { cut: true }), 'The sound was interrupted. Press Continue.');
    }
    assert.equal(stateLine('along', 'ready', { tempo: 0.6, bpm: 70 }), '60%, 70 BPM. You are counted in.');
    assert.equal(stateLine('along', 'ready', { tempo: 1, bpm: 116 }), '100%, 116 BPM. You are counted in.');
    assert.equal(stateLine('follow', 'ready', { tempo: 1, bpm: 116 }), '', 'there is no tempo to follow, and nothing to start');
    assert.equal(stateLine('listen', 'ready'), 'Press play to hear it.');
    assert.equal(stateLine('listen', 'finished'), 'The end. Play starts it again.');
    for (const mode of ['follow', 'along', 'listen']) for (const state of ['playing', 'countin']) assert.equal(stateLine(mode, state), '');
    assert.equal(stateLine('follow', 'finished'), '');
    assert.equal(stateLine('along', 'finished'), '');
  });

  test('caught up, waiting for the browser, and an input that hears nothing', () => {
    assert.equal(caughtUpLine(3), 'Caught up: three steps on.');
    assert.equal(caughtUpLine(12), 'Caught up: 12 steps on.');
    assert.equal(askingLine('mic'), 'Allow the microphone. The browser is asking.');
    assert.equal(askingLine('midi'), 'Allow the MIDI keyboard. The browser is asking.');
    assert.equal(askingLine('mic', true), 'Allow the microphone. Claude is asking.');
    assert.equal(deafLine(noKeyboardWarning().code), 'No keyboard. Plug one in. It is used at once.');
    assert.equal(deafLine('no-sound'), 'No sound. It may be muted. More in the menu.');
    assert.equal(deafLine('interrupted'), 'Interrupted. Muted, or in a call. It goes on when that ends.');
    assert.equal(deafLine('recovering'), 'Reconnecting. The microphone stopped. One moment.');
    for (const other of ['listening', 'starting', 'high-latency', 'voice-processing', 'toString', '', undefined]) {
      assert.equal(deafLine(other), '', String(other));
    }
    assert.equal(darkLine(), 'The screen may go dark here. Set a longer screen time-out.');
  });

  // Short, plain, the doubt the app's, no exclamation marks, no praise, names in the key and in the naming chosen.
  test('what every line keeps to, for every step of the song in every hand, in sharp keys, in letters and as Do Re Mi', () => {
    const praise = /\b(great|good job|well done|perfect|nice|awesome|excellent|bravo|super|correct|congrat\w*|amazing|wow)\b/i;
    const blame = /\byou (missed|failed|got|were wrong|played (it )?wrong|made)\b|\byour (mistake|error|fault)\b|\bwrong\b|\bbad\b|\bfail/i;
    let longest = '';
    let lines = 0;
    // Whatever looks like a name of either kind.
    const inLetters = /(?<![A-Za-z])[A-G][\u266d\u266f]?(?![A-Za-z\u266d\u266f])/g;
    const asDoReMi = /(?<![A-Za-z])(?:Do|Re|Mi|Fa|Sol|La|Si)[\u266d\u266f]?(?![A-Za-z\u266d\u266f])/g;
    let named = 0;
    const check = (line, naming, what) => {
      if (line === '') return;
      lines += 1;
      if (line.length > longest.length) longest = line;
      assert.ok(!line.includes('!'), `${what}: no exclamation mark in "${line}"`);
      assert.ok(!praise.test(line), `${what}: no praise in "${line}"`);
      assert.ok(!blame.test(line), `${what}: no blame in "${line}"`);
      assert.match(line, /^[A-Z\d].*[.?]$/, `${what}: a sentence: "${line}"`);
      const [first] = line.split(/(?<=[.?]) /);
      assert.ok(first.length <= 28, `${what}: a phone 360 px wide has room for one short sentence, not for "${first}"`);
      assert.ok(!/([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[b#]/.test(line), `${what}: real signs, not letters, in "${line}"`);
      const [ours, theirs] = naming.names === 'solfege' ? [asDoReMi, inLetters] : [inLetters, asDoReMi];
      assert.ok(!line.match(theirs), `${what}: one kind of names only in "${line}"`);
      for (const name of line.match(ours) || []) {
        named += 1;
        assert.ok(naming.all.includes(name), `${what}: ${name} is no name of the key in "${line}"`);
      }
      assert.ok(!/\d\d\d|undefined|null|NaN|\[object/.test(line), `${what}: nothing of the machine in "${line}"`);
    };
    const withNames = (naming) => ({ ...naming, all: Array.from({ length: 12 }, (_, i) => keyLabel(60 + i, naming)) });
    const untransposed = ['both', 'right', 'left'].map((hands) => ({ hands, title: `D${FLAT} major` }));
    // The same notes taken for B flat minor, which has the same signature: a minor key raises its leading note, so that one with
    // flats has sharps as well.
    const minor = { ...SONG, key: keyFromSignature(-5, true) };
    for (const { song = SONG, title, ...options } of [
      ...untransposed,
      { hands: 'both', transpose: 1, title: 'D major' }, // sharps, and one flat
      { hands: 'both', transpose: 5, title: `G${FLAT} major` }, // C flat
      { hands: 'right', transpose: -2, title: 'B major' },
      { song: minor, hands: 'both', transpose: 1, title: 'B minor' }, // sharps only
      { song: minor, hands: 'left', transpose: -3, title: 'G minor' }, // flats and sharps
    ]) {
      const chart = buildChart(song, options);
      assert.equal(keyTitle(chart.song.key), title);
      for (const names of ['letters', 'solfege']) {
        const naming = withNames({ key: chart.song.key, names });
        for (const step of chart.steps) {
          const keys = step.notes.map((note) => note.midi);
          const what = `${options.hands} ${options.transpose || 0} ${names} step ${step.index}`;
          check(waitingLine({ keys, first: true }), naming, what);
          for (let have = 1; have < keys.length; have++) {
            check(buildingLine({ have: keys.slice(0, have), missing: keys.slice(have), keys, naming }), naming, what);
          }
          for (const missing of [[], [keys[0]], [keys[keys.length - 1]], keys.slice(0, 2), keys.slice(0, 3), keys]) {
            for (const still of [false, true]) check(unsureLine({ missing, keys, still, naming }), naming, what);
          }
          for (const off of [-13, -12, -2, -1, 1, 2, 12, 14]) check(wrongLine({ wrong: [keys[0] + off], keys, naming }), naming, what);
          check(wrongLine({ wrong: [keys[0] + 1, keys[0] + 3], keys, naming }), naming, what);
          check(wrongLine({ wrong: [], keys, naming }), naming, what);
          check(backLine(step.bar), naming, what);
        }
      }
    }
    const plain = withNames(SONG_KEY);
    for (const mode of ['follow', 'along', 'listen']) for (const state of ['ready', 'countin', 'playing', 'paused', 'finished']) {
      for (const cut of [false, true]) check(stateLine(mode, state, { tempo: 0.85, bpm: 99, cut }), plain, 'state');
    }
    check(movedOnLine('skipped', true), plain, 'moved');
    check(movedOnLine('unconfirmed', false), plain, 'moved');
    for (const status of ['hit', 'unconfirmed', 'skipped']) check(repeatLine(status), plain, 'once more');
    check(oneHandLine(), plain, 'one hand');
    check(noiseLine(), plain, 'a loud room');
    for (const steps of [2, 3, 8, 12]) check(caughtUpLine(steps), plain, 'caught up');
    for (const input of ['mic', 'midi']) for (const byClaude of [false, true]) check(askingLine(input, byClaude), plain, 'asking');
    for (const code of ['no-midi-keyboard', 'no-sound', 'interrupted', 'recovering']) check(deafLine(code), plain, code);
    check(darkLine(), plain, 'dark');
    // (Seventeen lines at least for each step of each chart, in either naming.)
    assert.ok(lines > 200000 && named > 200000, 'the sweep said something');
    assert.ok(longest.length <= 64, `the longest line is one line of a sign: "${longest}" (${longest.length})`);
  });
});

describe('the summary, the song map and the notices', () => {
  test('a stretch of bars as a title, on the song map and under the summary', () => {
    assert.equal(barsTitle(7, 7), 'Bar 7');
    assert.equal(barsTitle(7, 8), 'Bars 7 to 8');
    assert.equal(barsTitle(0, 0), 'Pickup');
    assert.equal(barsTitle(0, 2), 'Pickup to bar 2');
    assert.equal(barsSpan(1, 9), '1\u20139');
    assert.equal(barsSpan(0, 9), '1\u20139', 'a pickup is not counted');
    assert.equal(barsSpan(5, 5), '5');
    assert.equal(barsSpan(0, 0), '1');
    assert.equal(barLabel(0), 'P');
    assert.equal(barLabel(12), '12');
    assert.equal(placeTitle('Part B 1', 12), 'Part B 1 \u00b7 Bar 12');
    assert.equal(placeTitle('Part A 1', 0), 'Part A 1 \u00b7 Pickup');
    assert.equal(placeTitle('', 7), 'Bar 7');
    assert.equal(placeTitle('Bars 9\u201316', 12), 'Bar 12', 'a part named by its bars is not named twice');
  });

  test('a hard spot says the two things that happened most, in a fixed order', () => {
    assert.equal(spotText({ moved: 4, unconfirmed: 1 }), '4 moved on \u00b7 1 not confirmed');
    assert.equal(spotText({ wrong: 1 }), '1 wrong key');
    assert.equal(spotText({ wrong: 3, late: 2, early: 1 }), '3 wrong keys \u00b7 2 late');
    assert.equal(spotText({ missed: 2, early: 1 }, 'midi'), '2 missed \u00b7 1 early');
    assert.equal(spotText({ missed: 2, early: 1 }, 'keys'), '2 missed \u00b7 1 early');
    assert.equal(spotText({ missed: 2, early: 1 }, 'mic'), '2 not heard \u00b7 1 early', 'which is not to say that they were not played');
    assert.equal(spotText({ moved: 1, unconfirmed: 1, missed: 1, wrong: 1, late: 1, early: 1 }), '1 moved on \u00b7 1 not confirmed');
    assert.equal(spotText({ confirmed: 5, moved: 0 }), '');
    assert.equal(spotText({}), '');
  });

  test('what each way of playing is: a sentence each, and the promise about the microphone', () => {
    assert.deepEqual(Object.keys(INPUT_ABOUT), ['mic', 'midi', 'keys', 'listen']);
    for (const text of Object.values(INPUT_ABOUT)) assert.match(text, /^[A-Z][^!]*\.$/);
    assert.match(INPUT_ABOUT.mic, /Nothing is recorded or sent anywhere\./);
    assert.ok(Object.isFrozen(INPUT_ABOUT));
  });

  test('the notices, and what they say where one line of a phone is all they have', () => {
    const says = [
      [roundNotice({ pass: 2, confirmed: 14, steps: 16 }), 'Round 2: 14 of 16 confirmed.', 'Round 2: 14 of 16.'],
      [silentNotice(), 'This browser gives no sound. The rest works.', 'No sound in this browser.'],
      [copiedNotice(true), 'Copied. Now paste it into your browser.', 'Copied. Now paste it.'],
      [copiedNotice(false), 'It could not be copied. Select the address and copy it.', 'Not copied. Select it below.'],
      [emptyHandNotice('left'), 'This song has no left hand. Showing both.', 'No left hand in this song.'],
      [emptyHandNotice('right'), 'This song has no right hand. Showing both.', 'No right hand in this song.'],
      [oneHandNotice('right'), 'Right hand only. For both hands again: in the menu.', 'Both hands: in the menu.'],
      [oneHandNotice('left'), 'Left hand only. For both hands again: in the menu.', 'Both hands: in the menu.'],
      [emptyBarsNotice('left', 11, 11), 'Bar 11: no left hand. Looping the section.', 'Bar 11: no left hand.'],
      [emptyBarsNotice('right', 0, 2), 'Pickup to bar 2: no right hand. Looping the section.', 'Pickup to bar 2: no right hand.'],
      [darkNotice(), 'The screen may go dark.', 'The screen may go dark.'],
      [
        fingersNotice(),
        'The small numbers are fingers: 1 is the thumb, 5 the little finger. You can switch them off in the menu.',
        'Small numbers: 1 is the thumb.',
      ],
    ];
    for (const [notice, text, short] of says) assert.deepEqual(notice, { text, short });
  });

  test('storage, said once and only when there is something to say', () => {
    assert.equal(storageLine('ok'), '');
    assert.equal(storageLine('missing'), 'This browser keeps nothing for this page. Settings last until the page is closed.');
    assert.equal(storageLine('full'), 'The browser has no room left to save. Some things last only until the page is closed.');
    assert.equal(storageLine(undefined), '');
  });
});

describe('the sound check and the tuning', () => {
  test('the tuning, for the menu and for the sound check', () => {
    assert.equal(tuningLine(-18), 'The piano is 18 cents flat. Adjusted.');
    assert.equal(tuningLine(12.4), 'The piano is 12 cents sharp. Adjusted.');
    assert.equal(tuningLine(-5), 'The piano is 5 cents flat. Adjusted.');
    assert.equal(tuningLine(4.9), 'The piano is in tune.');
    assert.equal(tuningLine(0), 'The piano is in tune.');
    for (const none of [null, undefined, NaN, '12', Infinity]) assert.equal(tuningLine(none), '', 'not measured: nothing said');
    assert.equal(tuningFinding(-18), '18 cents flat. I have tuned my ear to it.');
    assert.equal(tuningFinding(31), '31 cents sharp. I have tuned my ear to it.');
    assert.equal(tuningFinding(-2), 'In tune.');
    assert.equal(transposedFinding(1), 'I hear the keys a semitone too high. If your piano can transpose, set that to 0.');
    assert.equal(transposedFinding(-1), 'I hear the keys a semitone too low. If your piano can transpose, set that to 0.');
    assert.equal(transposedFinding(-5), 'I hear the keys 5 semitones too low. If your piano can transpose, set that to 0.');
  });

  test('the low key and the level', () => {
    assert.equal(lowNotesFinding({ midi: 34, state: 'done', tries: 0 }), 'Low notes come through.');
    assert.equal(lowNotesFinding({ midi: 34, state: 'done', tries: 2 }), `Low B${FLAT} was faint.`);
    assert.equal(
      lowNotesFinding({ midi: 34, state: 'missed', tries: 3 }),
      `Low B${FLAT} was not heard. Move the device nearer the low keys.`,
    );
    assert.equal(
      lowNotesFinding({ midi: 32, state: 'missed', tries: 3, naming: D_MAJOR }),
      `Low G${SHARP} was not heard. Move the device nearer the low keys.`,
    );
    assert.equal(lowNotesFinding({ midi: 34, state: 'done', tries: 1, naming: DO_RE_MI }), `Low Si${FLAT} was faint.`);
    assert.equal(lowNotesFinding({ midi: 34, state: 'now', tries: 1 }), '');
    assert.equal(lowNotesFinding({ midi: 34, state: 'todo', tries: 0 }), '');
    assert.equal(levelFinding('quiet'), 'The piano arrives quietly. Move the device closer if keys are missed.');
    assert.equal(levelFinding('loud'), 'The piano arrives very loud. Move the device a little away.');
    assert.equal(levelFinding('good'), 'The piano arrives at a good level.');
    assert.equal(levelFinding('none'), '');
  });

  test('the room, when it is over and while the check runs', () => {
    assert.equal(
      roomFinding(),
      'There is talking or other noise in the room. Keys and chords may need a second strike. '
        + 'A quieter room or the device nearer the piano helps.',
    );
    assert.equal(checkNote({ noisy: false, chord: false }), 'One key at a time. A lamp lights under every key the app hears.');
    assert.equal(checkNote({ noisy: false, chord: true }), 'A lamp lights under every key the app hears.');
    const loud = (what) => `Noise in the room. A ${what} may need a second strike, or a quieter moment.`;
    assert.equal(checkNote({ noisy: true, chord: false }), loud('key'));
    assert.equal(checkNote({ noisy: true, chord: true }), loud('chord'));
  });

  const hands = (left, right) => [...left.map((midi) => ({ midi, hand: 'L' })), ...right.map((midi) => ({ midi, hand: 'R' }))];

  test('the chord: what to strike, and after a strike what practice would say of it', () => {
    const waiting = { have: [], missing: [], building: false, tries: 0 };
    const ask = (keys, more) => chordAsk({ keys, ...waiting, ...more });
    const six = hands([32, 44], [68, 72, 75, 80]);
    assert.equal(ask(six), 'Now a chord: all six keys at once, both hands.');
    assert.equal(ask(hands([44], [68])), 'Now a chord: both keys at once, both hands.');
    assert.equal(ask(hands([], [60, 64])), 'Now a chord: both keys at once.');
    assert.equal(ask(hands([44, 48, 51], [])), 'Now a chord: all three keys at once.');
    assert.equal(ask(six, { tries: 1, building: true, have: [68], missing: [32, 44, 72, 75, 80] }), 'One of six keys so far.');
    assert.equal(ask(six, { tries: 1, building: true, have: [32, 44, 68, 72, 75], missing: [80] }), `One more: high A${FLAT}.`);
    assert.equal(ask(six, { tries: 1, have: [44, 68, 72, 75, 80], missing: [32] }), `Low A${FLAT} not heard. Again?`);
    assert.equal(ask(six, { tries: 2 }), 'Not sure that was it. Again?');
    const named = { tries: 1, have: [44, 68, 72, 75, 80], missing: [32], naming: DO_RE_MI };
    assert.equal(ask(six, named), `Low La${FLAT} not heard. Again?`);
  });

  test('how the check ended: the keys, the chord, and which were not heard', () => {
    const [low, high] = [`A${FLAT}`, 'F'];
    assert.equal(checkedLine({ keys: 4, lost: [], chord: null }), '4 of 4 keys heard.');
    assert.equal(checkedLine({ keys: 1, lost: [], chord: null }), '1 of 1 key heard.');
    assert.equal(checkedLine({ keys: 4, lost: [low, high], chord: null }), `2 of 4 keys heard. Not heard: A${FLAT} and F.`);
    assert.equal(checkedLine({ keys: 4, lost: [], chord: 'done' }), '4 of 4 keys and the chord heard.');
    assert.equal(checkedLine({ keys: 4, lost: [low], chord: 'done' }), `3 of 4 keys and the chord heard. Not heard: A${FLAT}.`);
    // Keys one at a time came through and this did not: that is what somebody has to know before the song begins.
    assert.equal(checkedLine({ keys: 4, lost: [], chord: 'missed' }), '4 of 4 keys heard, but not this chord.');
    assert.equal(checkedLine({ keys: 4, lost: [low], chord: 'missed' }), `3 of 4 keys heard. Not heard: A${FLAT} and the chord.`);
    // Nothing at all: a list of everything says no more than that.
    assert.equal(checkedLine({ keys: 2, lost: [low, high], chord: null }), '0 of 2 keys heard.');
  });

  test('the chord: what came through, or which keys did not and what helps', () => {
    const six = hands([32, 44], [68, 72, 75, 80]);
    const said = (keys, lost, naming) => chordFinding({ keys, state: 'missed', lost, ...(naming && { naming }) });
    for (const keys of [six, hands([44], [68])]) assert.equal(chordFinding({ keys, state: 'done', lost: [] }), 'The chord came through.');
    for (const state of ['todo', 'now']) assert.equal(chordFinding({ keys: six, state, lost: [] }), '');
    assert.equal(
      said(six, [32]),
      `The left hand's low A${FLAT} did not come through. Play the left hand as firmly as the right, or move the `
        + 'device nearer the low keys.',
    );
    assert.equal(
      said(six, [72, 80], DO_RE_MI),
      `The right hand's Do and high La${FLAT} did not come through. Play the right hand as firmly as the left, or `
        + 'move the device nearer the high keys.',
    );
    const alone = 'To play with one hand alone, choose it in the menu.';
    assert.equal(
      said(six, [32, 44]),
      `The left hand did not come through. Play it as firmly as the right, or move the device nearer the low keys. ${alone}`,
    );
    assert.equal(
      said(six, [68, 72, 75, 80]),
      `The right hand did not come through. Play it as firmly as the left, or move the device nearer the high keys. ${alone}`,
    );
    // Keys of both hands, or of the one hand that plays: no hand is the weaker one.
    const every = 'did not come through. Strike every key as firmly as the others, or move the device nearer.';
    assert.equal(said(six, [32, 80]), `Low A${FLAT} and high A${FLAT} ${every}`);
    assert.equal(said(hands([], [60, 64, 67]), [64]), `E ${every}`);
    assert.equal(said(hands([], [60, 64, 67, 72]), [60]), `Low C ${every}`);
    assert.equal(said(six, [32, 44, 68, 72]), `Four of six keys ${every}`);
    // Every key was there once, or none ever: which one is the trouble cannot be said.
    for (const lost of [[], six.map((key) => key.midi)]) {
      assert.equal(said(six, lost), 'The chord did not come through as a whole. Strike all its keys at once, and hold them a moment.');
    }
    // Every chord of the song, whichever of its keys are lost: sentences, and names of the kind that was chosen.
    const texts = new Set();
    for (const names of ['letters', 'solfege']) for (const which of ['both', 'left', 'right']) {
      const chart = buildChart(SONG, { hands: which });
      const naming = { key: chart.song.key, names };
      for (const { notes } of chart.steps.filter((step) => step.notes.length > 1)) {
        const midis = notes.map((note) => note.midi);
        for (const lost of [[midis[0]], midis.slice(-1), midis.slice(0, 2), midis.slice(1), midis.slice(0, -1)]) {
          const text = chordFinding({ keys: notes, state: 'missed', lost, naming });
          texts.add(text);
          assert.match(text, /^[A-Z][^!]*\.$/, text);
          assert.doesNotMatch(text, /undefined|null|NaN|\[object/, text);
          assert.doesNotMatch(text, names === 'letters' ? /\b(Do|Re|Mi|Fa|Sol|La|Si)\b/ : /\b[A-G]\b/, text);
          assert.ok(text.length <= 190, text);
        }
      }
    }
    assert.ok(texts.size > 100, `${texts.size}`);
  });

  test('trouble with a MIDI keyboard is worded like the microphone\'s, and the warning says what to do', () => {
    const refused = midiTrouble('midi-refused');
    assert.deepEqual(Object.keys(refused), ['code', 'message', 'hint', 'detail']);
    assert.deepEqual([refused.code, refused.message, refused.detail], ['midi-refused', 'The MIDI keyboard was not allowed.', '']);
    const none = midiTrouble('midi-unsupported');
    assert.deepEqual([none.code, none.message], ['midi-unsupported', 'This browser cannot use a MIDI keyboard on this page.']);
    assert.equal(midiTrouble('anything else').code, 'midi-unsupported');
    for (const text of [refused.message, refused.hint, none.message, none.hint]) assert.match(text, /^[A-Z][^!]*\.$/);
    assert.deepEqual(
      noKeyboardWarning(),
      { code: 'no-midi-keyboard', message: 'No MIDI keyboard is connected. Plug one in and it is used at once.' },
    );
  });
});

describe('importing: one readable sentence, and a title from the name of the file', () => {
  test('the errors of the song modules become sentences for a person', () => {
    assert.equal(importErrorLine('too-large'), 'That file is too big to be a piano piece.');
    assert.equal(importErrorLine('unreadable'), 'That file could not be read.');
    assert.equal(importErrorLine('too-many'), 'No more songs can be kept. Delete some first.');
    assert.equal(
      importErrorLine(new Error('Not a MIDI file: a MIDI file starts with "MThd". Choose a .mid or .midi file.')),
      'That is not a MIDI file. Choose a file that ends in .mid or .midi.',
    );
    assert.equal(
      importErrorLine(new Error('Truncated MIDI file: track 2 ends early. It may be incomplete: try exporting or downloading it again.')),
      'That MIDI file is incomplete. Try exporting or downloading it again.',
    );
    assert.equal(
      importErrorLine(new Error('Corrupt MIDI file: a variable-length number is too long.')),
      'That MIDI file is damaged and cannot be read.',
    );
    assert.equal(
      importErrorLine(new Error('parseMidi needs the bytes of a MIDI file as an ArrayBuffer or a Uint8Array.')),
      'That file could not be used.',
    );
    assert.equal(importErrorLine(new Error('Invalid song: notes must be a list.')), 'That file could not be used.');
    // The modules' own plain sentences pass as they are.
    assert.equal(
      importErrorLine(new Error('This MIDI file has no notes a piano could play.')),
      'This MIDI file has no notes a piano could play.',
    );
    const format2 = 'Unsupported MIDI file: format 2. Only format 0 (one track) and format 1 (simultaneous tracks) can be read.';
    assert.equal(importErrorLine(new Error(format2)), format2);
  });

  test('nothing that was not written for a person is ever shown', () => {
    const fallback = 'That file could not be used.';
    assert.equal(importErrorLine(new TypeError('Cannot read properties of undefined (reading \'length\')')), fallback);
    assert.equal(importErrorLine(new RangeError('Invalid typed array length: -1')), fallback);
    class OwnError extends Error {}
    assert.equal(importErrorLine(new OwnError('internal detail')), fallback);
    for (const odd of [undefined, null, '', 'a string that was thrown', 42, {}, { message: 'looks like an error' }, new Error('')]) {
      assert.equal(importErrorLine(odd), fallback);
    }
    assert.equal(
      importErrorLine(new Error('  line one\n\tline two\u0000\u0007 ')),
      'line one line two',
      'no line breaks or control characters',
    );
    const long = importErrorLine(new Error(`This MIDI file ${'goes on and on '.repeat(40)}.`));
    assert.equal(long.length, 240);
    assert.ok(long.endsWith('\u2026'));
    const stack = importErrorLine(Object.assign(new Error('This MIDI file is odd.'), { stack: 'Error: at parse (midifile.js:1:1)' }));
    assert.equal(stack, 'This MIDI file is odd.');
  });

  test('a title a person types: one line, nothing that cannot be seen, at most 80 characters', () => {
    assert.equal(cleanTitle('  My\tsong \n for\u0007 two  '), 'My song for two');
    assert.equal(cleanTitle('Snow_man (B\u266d minor)!'), 'Snow_man (B\u266d minor)!', 'what was typed is not a file name');
    assert.equal(cleanTitle('\u200bA\u200e \u202egn\u2060os\u202c \ufeff'), 'A gnos', 'nor what turns the writing round or has no width');
    assert.equal(cleanTitle('A so\u00adna\u061cta \ufff9\u206f in C'), 'A sonata in C', 'the same as in lyrics');
    assert.equal(cleanTitle('\u0645\u06cc\u200c\u062e'), '\u0645\u06cc\u200c\u062e', 'the joiners some scripts are written with stay');
    assert.equal(cleanTitle('\u2028one\u2029two\u0085'), 'one two');
    for (const none of ['', '   ', '\n\t', '\u200b\u200f', undefined, null, 7, {}, ['a']]) assert.equal(cleanTitle(none), '');
    assert.equal(cleanTitle('x'.repeat(200)).length, 80);
    assert.equal(cleanTitle(`${'x'.repeat(79)}\ud83c\udfb9 more`), 'x'.repeat(79), 'and no half of a character at the cut');
    assert.equal(cleanTitle(`${'x'.repeat(78)}\ud83c\udfb9 more`), `${'x'.repeat(78)}\ud83c\udfb9`);
  });

  test('the name of the file becomes a title', () => {
    assert.equal(titleFromFileName('My_Tune.mid'), 'My Tune');
    assert.equal(titleFromFileName('moonlight sonata.MIDI'), 'moonlight sonata');
    assert.equal(titleFromFileName('song.kar'), 'song');
    assert.equal(titleFromFileName('a.b.c.smf'), 'a.b.c');
    assert.equal(titleFromFileName('Song.RMI'), 'Song');
    assert.equal(titleFromFileName('  spaced   out__name .mid'), 'spaced out name');
    assert.equal(titleFromFileName('tab\there\nand\u0000there.mid'), 'tab here and there');
    assert.equal(titleFromFileName('.mid'), 'Your song');
    assert.equal(titleFromFileName(''), 'Your song');
    assert.equal(titleFromFileName('___.midi'), 'Your song');
    for (const odd of [undefined, null, 7, {}, ['a.mid']]) assert.equal(titleFromFileName(odd), 'Your song');
    const long = titleFromFileName(`${'long name '.repeat(30)}.mid`);
    assert.ok(long.length <= 80);
    assert.equal(long, long.trim());
    assert.equal(
      titleFromFileName('<b>bold</b>.mid'),
      '<b>bold</b>',
      'plain text: showing it safely is the view\'s business, as with every text',
    );
  });
});

describe('the songs that are kept: what has become of the files that were opened', () => {
  const added = { as: 'added', name: 'one.mid', id: 'own-1', lyrics: false, kept: true, full: false, instead: '', error: null };
  const known = { ...added, as: 'known' };
  const refused = (name, error) => ({ ...added, as: 'refused', name, id: '', kept: false, error });
  const loose = { ...added, kept: false };
  const full = { ...loose, full: true };
  const noMidi = new Error('Not a MIDI file: a MIDI file starts with "MThd". Choose a .mid or .midi file.');

  test('one file: whether it is kept, whether it has lyrics, whether it was there', () => {
    const stays = 'The song stays until the page is closed.';
    const says = [
      [[added], 'Kept in Songs.', 'Kept in Songs.'],
      [[{ ...added, lyrics: true }], 'Kept in Songs, with its lyrics.', 'Kept, with its lyrics.'],
      [[known], 'This one was in Songs already.', 'In Songs already.'],
      [[loose], `It could not be kept. ${stays}`, 'Not kept in this browser.'],
      [[{ ...loose, lyrics: true }], `It could not be kept. ${stays}`, 'Not kept in this browser.'],
      [[full], `There was no room to keep it. ${stays}`, 'No room to keep it.'],
      [[refused('a.mid', 'unreadable')], 'That file could not be read.', 'That file could not be used.'],
    ];
    for (const [taken, text, short] of says) assert.deepEqual(openedNotice(taken), { text, short });
  });

  test('several files: how many were added, how many were there, and which could not be used', () => {
    assert.equal(addedLine([added, added, added, known]), '3 songs added. 1 was there already.');
    assert.equal(addedLine([added, known, known]), '1 song added. 2 were there already.');
    assert.equal(addedLine([known]), '1 song was there already.');
    assert.equal(addedLine([known, known]), '2 songs were there already.');
    assert.equal(addedLine([refused('a.mid', noMidi)]), '');
    assert.equal(addedLine([]), '');
    // One that is not kept says nothing of the others: the browser may have kept them, and more before them.
    assert.equal(addedLine([loose, added, loose]), '3 songs added. 2 of them could not be kept. They stay until the page is closed.');
    const alone = 'It could not be kept. It stays until the page is closed.';
    assert.equal(addedLine([loose, known]), `1 song added. ${alone} 1 was there already.`);
    const some = 'There was no room to keep 2 of them. They stay until the page is closed.';
    assert.equal(addedLine([full, added, full]), `3 songs added. ${some}`);
    assert.equal(addedLine([full]), '1 song added. There was no room to keep it. It stays until the page is closed.');
    const stay = 'They stay until the page is closed.';
    assert.equal(addedLine([loose, loose, known]), `2 songs added. None of them could be kept. ${stay} 1 was there already.`);
    assert.equal(addedLine([full, full]), `2 songs added. There was no room to keep any of them. ${stay}`);
    const both = [added, refused('notes.txt', noMidi), refused('big.mid', 'too-large'), added];
    const why = 'That is not a MIDI file. Choose a file that ends in .mid or .midi.';
    assert.equal(refusedLine(both), `2 files could not be used. notes.txt: ${why}`);
    assert.equal(refusedLine([added, refused('', 'too-many')]), '1 file could not be used. No more songs can be kept. Delete some first.');
    assert.equal(refusedLine([refused('notes.txt', noMidi)]), why, 'alone it needs no name');
    const odd = refused('a\u0000b\n.mid', 'unreadable');
    assert.equal(refusedLine([odd, added]), '1 file could not be used. a b .mid: That file could not be read.');
    assert.equal(refusedLine([added, known]), '');
    // In passing there is no time to read why, unless there is nothing else to be said.
    assert.deepEqual(openedNotice(both), { text: '2 songs added. 2 files could not be used.', short: '2 added. 2 could not be used.' });
    assert.deepEqual(openedNotice([known, refused('notes.txt', noMidi)]), {
      text: '1 song was there already. 1 file could not be used.', short: '1 file could not be used.',
    });
    assert.deepEqual(openedNotice([refused('a.mid', noMidi), refused('b.mid', noMidi)]), {
      text: `2 files could not be used. a.mid: ${why}`, short: '2 files could not be used.',
    });
    assert.equal(openedNotice([full, added, known]).text, addedLine([full, added, known]));
    // Where there is no room for all of it, it is what nobody expects.
    const shorts = [
      [[added, added, known], '2 songs added.'], [[known, known], '2 songs were there already.'],
      [[loose, loose], 'Not kept in this browser.'], [[loose, refused('a.mid', noMidi)], 'Not kept in this browser.'],
      [[full, added], 'No room to keep them all.'],
    ];
    for (const [taken, short] of shorts) assert.equal(openedNotice(taken).short, short);
  });

  test('a song that is not given, not found or not written down, and a song without lyrics', () => {
    assert.equal(missedLine(), 'The songs in this browser could not be read. Reload the page to try again.');
    assert.deepEqual(unopenedNotice('missed'), { text: missedLine(), short: 'Reload the page to try again.' });
    assert.equal(unopenedNotice('gone').text, 'That song is not here any more.');
    assert.equal(unopenedNotice('unreadable').text, 'That song cannot be read any more. Open its file again, or delete it.');
    assert.equal(unsavedNotice('title').text, 'The new title could not be saved.');
    assert.equal(unsavedNotice('deleted').text, 'The song could not be deleted.');
    assert.equal(noLyricsLine(false), 'None were found in its file.');
    assert.equal(noLyricsLine(true), 'They were left out when it was opened. Open its file again to see them.');
  });

  test('what every one of these sentences keeps to', () => {
    const notices = [
      ...[added, { ...added, lyrics: true }, known, loose, full, refused('a.mid', 'too-large')].map((one) => openedNotice([one])),
      openedNotice([added, known]), openedNotice([loose, full, refused('a.mid', 'too-many')]),
      ...['missed', 'gone', 'unreadable'].map(unopenedNotice), ...['title', 'deleted'].map(unsavedNotice),
    ];
    const lines = notices.flatMap(({ text, short }) => [text, short]);
    for (const line of [...lines, missedLine(), noLyricsLine(true), noLyricsLine(false)]) {
      assert.match(line, /^[A-Z\d][^!]*\.$/, 'whole sentences, and none is shouted');
      assert.doesNotMatch(line, /undefined|null|NaN|\[object|\s\s|IndexedDB|database|storage/i);
    }
    for (const { short } of notices) assert.ok(short.length <= 30, `a phone has one line for "${short}"`);
  });
});

describe('the recordings: what becomes of what is played', () => {
  const REASONS = ['none', 'full', 'half', 'named', 'failed'];

  test('what is said wherever the microphone can be turned on is true for each of the three things that can be so', () => {
    assert.deepEqual(Object.keys(RECORDED), ['device', 'page', 'off']);
    for (const [so, said] of Object.entries(RECORDED)) {
      assert.deepEqual(Object.keys(said), ['long', 'short', 'mic', 'about', 'why']);
      assert.ok(Object.isFrozen(said));
      for (const text of Object.values(said)) assert.match(text, /^[A-Z][^!]*\.$/);
      const { why, ...now } = said; // under the switch it is said what the switch does, on or off
      for (const [where, text] of Object.entries(now)) {
        assert.equal(/Nothing is recorded/.test(text), so === 'off', `${so}, ${where}`);
        assert.equal(/clos/.test(text), so === 'page', `${so}, ${where}: how long it lasts`);
        assert.match(text, /[Nn]othing is (recorded or )?sent anywhere/, `${so}, ${where}`);
      }
      assert.match(why, /sent nowhere.*voices in the room/i);
    }
    // On a phone it follows right after what the page does with what it hears: so it says itself what is recorded.
    const onDevice = 'What you play is recorded on this device only. Nothing is sent anywhere.';
    assert.deepEqual([RECORDED.device.short, RECORDED.device.mic], [onDevice, `It hears your piano. ${onDevice}`]);
    assert.equal(RECORDED.off.mic, INPUT_ABOUT.mic, 'one sentence for one thing');
    assert.doesNotMatch(RECORDED.off.why, /browser|clos/, 'true in a browser that keeps nothing too');
  });

  test('why one could not be kept, and that older ones have gone from memory too', () => {
    assert.equal(takesNoteLine('none'), 'This browser keeps no recordings. What you play can be heard again until this page is closed.');
    assert.equal(takesNoteLine('full'), 'There was no room for the last recording. It can be heard until this page is closed.');
    assert.equal(
      takesNoteLine('half'), 'Only the beginning of the last recording could be kept. All of it can be heard until this page is closed.',
    );
    assert.equal(
      takesNoteLine('named'),
      'Only recordings with a name are left, and they fill the room there is. Delete one, and new ones are kept again.',
    );
    assert.equal(takesNoteLine('failed'), 'The last recording could not be saved. It can be heard until this page is closed.');
    for (const nothing of ['', undefined, 'constructor']) assert.equal(takesNoteLine(nothing, true), '');
    const older = 'The oldest that could not be kept have gone already: about 40 minutes of them can be held.';
    for (const why of REASONS) assert.equal(takesNoteLine(why, true), `${takesNoteLine(why)} ${older}`);
  });

  test('the notices: that there is a recording at all, and what has become of one', () => {
    assert.deepEqual(recordingNotice(), {
      text: 'What you play is now recorded on this device, so that you can hear it again. You can switch that off in the menu.',
      short: 'Now recorded on this device.',
    });
    assert.deepEqual(fullOfNamesNotice(), {
      text: 'The new recording is not kept: only those with a name are left. Delete one under Recordings in the menu.',
      short: 'No room for the new recording.',
    });
    const newer = 'That recording was made with a newer version of this page. Reload the page to hear it.';
    assert.deepEqual(unheardNotice('newer'), { text: newer, short: 'Reload the page to hear it.' });
    assert.equal(unheardNotice('unreadable').text, 'That recording cannot be read any more.');
    assert.equal(unheardNotice('gone').text, 'That recording is not here any more.');
    assert.equal(unheardNotice('missed').text, 'The recordings in this browser could not be read. Reload the page to try again.');
    assert.equal(unsavedNotice('name').text, 'The name could not be saved.');
    assert.equal(unsavedNotice('take').text, 'The recording could not be deleted.');
    assert.equal(unsavedNotice('takes').text, 'The recordings could not be deleted.');
  });

  test('what every one of these sentences keeps to', () => {
    const notices = [
      recordingNotice(), fullOfNamesNotice(), ...['newer', 'unreadable', 'gone', 'missed'].map(unheardNotice),
      ...['name', 'take', 'takes'].map(unsavedNotice),
    ];
    const lines = [...notices.flatMap(({ text, short }) => [text, short]), ...REASONS.map((why) => takesNoteLine(why, true))];
    for (const line of lines) {
      assert.match(line, /^[A-Z][^!]*\.$/, 'whole sentences, and none is shouted');
      assert.doesNotMatch(line, /undefined|null|NaN|\[object|\s\s|IndexedDB|database|storage/i);
    }
    for (const { short } of notices) assert.ok(short.length <= 30, `a phone has one line for "${short}"`);
  });

  test('how long, at what time and on which day: by the calendar and the clock of the device, in words of its own', () => {
    const plain = (text) => text.replaceAll('\u00a0', ' ');
    const lengths = [
      [1, '1 s'], [48, '48 s'], [59.7, '1 min'], [60, '1 min'], [84, '1 min 24 s'], [120, '2 min'], [3599, '59 min 59 s'],
      [3600, '1 h'], [3659, '1 h'], [3720, '1 h 2 min'], [7384, '2 h 3 min'], [0, '0 s'],
    ];
    for (const [seconds, words] of lengths) assert.equal(plain(lengthWords(seconds)), words);
    assert.doesNotMatch(lengthWords(84), / /, 'it is one fact, and no line ends within it');
    const on = (...date) => new Date(...date).getTime();
    assert.deepEqual([on(2026, 11, 19, 18, 42), on(2026, 0, 2, 8, 5), on(2026, 5, 1, 0, 0)].map(timeWords), ['18:42', '08:05', '00:00']);
    const now = on(2026, 11, 27, 19, 30);
    const days = [
      [on(2026, 11, 27, 0, 0), 'Today'], [on(2026, 11, 27, 23, 59), 'Today'], [on(2026, 11, 26, 23, 59), 'Yesterday'],
      [on(2026, 11, 26, 0, 0), 'Yesterday'], [on(2026, 11, 25, 23, 59), 'Friday 25 December'], [on(2026, 11, 19), 'Saturday 19 December'],
      [on(2025, 11, 19), 'Friday 19 December 2025'], [on(2025, 11, 27, 19, 30), 'Saturday 27 December 2025'],
      [on(2026, 11, 28), 'Monday 28 December'], [on(2027, 0, 1), 'Friday 1 January 2027'],
    ];
    for (const [at, title] of days) assert.equal(dayTitle(at, now), title);
    assert.equal(dayTitle(on(2026, 11, 31, 22), on(2027, 0, 1, 9)), 'Yesterday', 'over the end of a year');
    assert.equal(dayTitle(on(2026, 2, 28, 22), on(2026, 2, 29, 23)), 'Yesterday', 'a day is not always 24 hours');
    const months = Array.from({ length: 12 }, (_, month) => dayShort(on(2026, month, 19)));
    assert.equal(plain(months.join()), '19 Jan,19 Feb,19 Mar,19 Apr,19 May,19 Jun,19 Jul,19 Aug,19 Sep,19 Oct,19 Nov,19 Dec');
    assert.doesNotMatch(months.join(), / /);
  });

  test('the list in one line', () => {
    const now = new Date(2026, 11, 27, 19, 30).getTime();
    const list = (count, ...date) => Array.from({ length: count }, (_, i) => ({ at: new Date(...date).getTime() - i * 3.6e6 }));
    const room = { count: 12, songs: 3 };
    const says = [
      [list(5, 2026, 11, 27, 18, 42), '5 of this song, the last one today at 18:42'],
      [list(2, 2026, 11, 26, 18, 42), '2 of this song, the last one yesterday at 18:42'],
      [list(2, 2026, 11, 19, 18, 42), '2 of this song, the last one on 19 December'],
      [list(2, 2025, 11, 19, 18, 42), '2 of this song, the last one on 19 December 2025'],
      [list(1, 2026, 11, 27, 8, 5), '1 of this song, made today at 08:05'],
      [list(1, 2026, 11, 19, 18, 42), '1 of this song, made on 19 December'],
    ];
    for (const [takes, line] of says) assert.equal(takesLine({ takes, room, now }), line);
    assert.equal(takesLine({ takes: [], room, now }), 'None of this song yet, 12 of other songs');
    assert.equal(takesLine({ takes: [], room: { count: 12, songs: 1 }, now }), 'None of this song yet, 12 of another song');
    assert.equal(takesLine({ takes: [], room: { count: 0, songs: 0 }, now }), 'None of this song yet');
  });
});
