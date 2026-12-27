// Tests of how the words of a MIDI file are read: files as each kind of program writes them, made here a byte at a time, and files
// nobody should have written. Run with: node --test piano/tests/lyrics.test.mjs
//
// The last test reads a whole song whose words are under copyright. Its file is not in this folder: PIANO_MIDI is the path of it, and
// without that the test is skipped. No test prints those words, whatever fails: all that is said of them is how many there are and
// where they stand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { cleaned, lyricsOf, MAX_SYLLABLE_LENGTH, MAX_SYLLABLES } from '../lyrics.js';
import { parseMidi } from '../midifile.js';
import { decodeSong, encodeSong, songFromMidi } from '../song.js';
import { SYLLABLES } from './fixtures/verses.js';

// ------------------------------------------------------------------------------------- files

const PPQ = 480;
const BAR = 4 * PPQ;
const TEXT = 0x01;
const NAME = 0x03;
const LYRIC = 0x05;

const u16 = (value) => [(value >> 8) & 0xff, value & 0xff];
const u32 = (value) => [...u16(value >>> 16), ...u16(value & 0xffff)];
const ascii = (text) => Array.from(text, (char) => char.charCodeAt(0));
const utf8 = (text) => [...new TextEncoder().encode(text)];
function varLen(value) {
  const bytes = [value & 0x7f];
  for (let rest = value >>> 7; rest > 0; rest >>>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
}
const meta = (type, body) => [0xff, type, ...varLen(body.length), ...body];
const END = [0, ...meta(0x2f, [])];

// A file of tracks, each a list of what happens in it, [tick, ...bytes] each: in the order given where two are at one tick.
function midi(...tracks) {
  const bytes = [...ascii('MThd'), ...u32(6), ...u16(1), ...u16(tracks.length), ...u16(PPQ)];
  for (const events of tracks) {
    let at = 0;
    const body = events.slice().sort((a, b) => a[0] - b[0]).flatMap(([tick, ...event]) => {
      const delta = tick - at;
      at = tick;
      return [...varLen(delta), ...event];
    });
    for (const byte of [...ascii('MTrk'), ...u32(body.length + END.length), ...body, ...END]) bytes.push(byte);
  }
  return Uint8Array.from(bytes);
}

// A note a beat, that many of them.
const tune = (beats) => Array.from({ length: beats }, (_, i) => [[i * PPQ, 0x90, 60, 90], [(i + 1) * PPQ, 0x80, 60, 0]]).flat();
// The name of a track, and remarks at its beginning.
const named = (name) => [0, ...meta(NAME, ascii(name))];
const remarks = (...texts) => texts.map((text) => [0, ...meta(TEXT, ascii(text))]);

// A text a beat, or its bytes as they are; the texts in a list of their own stand at one tick.
const bytesOf = (...values) => Uint8Array.from(values.flatMap((value) => (typeof value === 'string' ? ascii(value) : value)));
function words(texts, { type = LYRIC, from = 0, step = PPQ, encoded = utf8 } = {}) {
  return texts.flatMap((at, i) => (Array.isArray(at) ? at : [at]).map((text) => (
    [from + i * step, ...meta(type, typeof text === 'string' ? encoded(text) : [...text])]
  )));
}

// What is read, in a row: '+' where a word goes on, '/' where a line begins.
const shown = (syllables) => syllables.map(({ text, joins, line }) => `${line ? '/ ' : ''}${text}${joins ? '+' : ' '}`).join('').trim();
const read = (bytes) => shown(lyricsOf(parseMidi(bytes)));
// The same of a file of one track, which has a note to every text.
const sung = (texts, options) => read(midi([...tune(texts.length + 1), ...words(texts, options)]));

// ------------------------------------------------------------------------------------- how programs write words

// Three stanzas, line by line, and each line made into the texts a program would write.
const LINES = [];
for (const syllable of SYLLABLES) {
  if (syllable.line) LINES.push([]);
  LINES[LINES.length - 1].push(syllable);
}
const written = (textOf, lineOf = (texts) => texts) => LINES.flatMap((line, nth) => lineOf(line.map(textOf), nth));
const inFront = (mark) => (texts, nth) => [`${typeof mark === 'function' ? mark(nth) : mark}${texts[0]}`, ...texts.slice(1)];
const behind = (mark) => (texts) => [...texts.slice(0, -1), `${texts[texts.length - 1].trim()}${mark}`];
const blankAfter = ({ text, joins }) => (joins ? text : `${text} `);
const blankBefore = ({ text }, i, line) => (i > 0 && line[i - 1].joins ? text : ` ${text}`);
const hyphenAfter = ({ text, joins }) => (joins ? `${text}-` : text);

const WITH_LINES = shown(SYLLABLES).replace('/ ', ''); // whether the first line is said to begin differs, and nothing hangs on it
const WITHOUT_LINES = shown(SYLLABLES.map((one) => ({ ...one, line: false })));
const EACH_ALONE = shown(SYLLABLES.map((one) => ({ ...one, joins: false, line: false })));
const withoutFirst = (text) => text.replace(/^\/ /, '');

test('three stanzas read the same as every program writes them that writes words and lines', () => {
  const windows = new Map([['\u2019', 0x92], ['\u201c', 0x93], ['\u201d', 0x94], ['\u2014', 0x97]]);
  const asWindows = (text) => Array.from(text, (char) => windows.get(char) ?? char.charCodeAt(0));
  const ways = {
    'RP-017: a blank after a word, a CR of its own after a line': [written(blankAfter, (texts) => [...texts, '\r'])],
    'RP-017: an LF after a stanza': [written(blankAfter, (texts, nth) => [...texts, nth % 4 === 3 ? '\n' : '\r'])],
    'a CR behind the last syllable of a line, and no blank': [written(blankAfter, behind('\r'))],
    'CR and LF there': [written(blankAfter, behind('\r\n'))],
    'an LF in front of a line': [written(blankAfter, inFront('\n'))],
    'Yamaha XF: a slash after a line, < before a page, ^ for a blank': [
      written(({ text, joins }) => (joins ? text : `${text}^`), (texts, nth) => inFront(nth % 4 ? '' : '<')(behind('/')(texts), nth)),
    ],
    'Yamaha XF: the slash at the end of a long note, a tab before every second line': [
      written(blankAfter, (texts, nth) => [...inFront(nth % 2 ? '>' : '')(texts, nth), '/']),
    ],
    'abc2midi: a blank before a word': [written(blankBefore, inFront((nth) => (nth % 4 ? '/' : '\\')))],
    'hyphens where words go on, and no blanks': [written(hyphenAfter, (texts) => [...texts, '\r'])],
    'hyphens, and a blank after each word': [written((one) => blankAfter({ ...one, text: hyphenAfter(one) }), inFront('/'))],
    'hyphens, and a blank after everything': [written((one) => `${hyphenAfter(one)} `, inFront('/'))],
    'as Windows encodes it': [written(blankAfter, behind('\r')), { encoded: asWindows }],
    'a byte order mark in front of everything': [written(blankAfter, behind('\r')), { encoded: (text) => utf8(`\ufeff${text}`) }],
  };
  for (const [way, [texts, options]] of Object.entries(ways)) assert.equal(withoutFirst(sung(texts, options)), WITH_LINES, way);
});

test('files that do not say where lines begin, or not even where words end', () => {
  assert.equal(sung(written((one) => `${blankAfter(one)}\0`)), WITHOUT_LINES, 'MuseScore from 4.6 on: a NUL after everything');
  assert.equal(sung(written(hyphenAfter)), WITHOUT_LINES, 'only hyphens');
  assert.equal(sung(written(({ text }) => `${text}\0`)), EACH_ALONE, 'MuseScore 4.4 and 4.5: neither blanks nor hyphens');
  assert.equal(sung(written(({ text }) => text)), EACH_ALONE, 'LilyPond: nothing but the syllables');
});

test('a karaoke file (.kar) has its words in text events, and is one by its own signs', () => {
  const lines = written(blankAfter, inFront((nth) => (nth % 4 ? '/' : '\\')));
  const plain = written(blankAfter);
  const beats = tune(lines.length + 1);
  const kind = remarks('@KMIDI KARAOKE FILE', '@V0100');
  const about = remarks('@LENGL', '@TJabberwocky', '@TLewis Carroll');
  const inTexts = (texts) => words(texts, { type: TEXT });
  const files = {
    'every sign': [[[named('Soft Karaoke'), ...kind], [named('Words'), ...about, ...inTexts(lines)], beats], WITH_LINES],
    'one track with everything': [[[...kind, ...about, ...beats, ...inTexts(lines)]], WITH_LINES],
    'only slashes': [[beats, inTexts(lines)], WITH_LINES],
    'only the name of the track': [[beats, [named('Lyrics'), ...inTexts(plain)]], WITHOUT_LINES],
    'only the text that says so': [[kind, beats, inTexts(plain)], WITHOUT_LINES],
  };
  for (const [what, [tracks, expected]] of Object.entries(files)) {
    // Such files have remarks as well, in the tracks of the instruments.
    const piano = [named('Piano'), ...remarks('Piano', 'Made by somebody', '(c) 1998'), [BAR, ...meta(TEXT, ascii('Verse'))]];
    assert.equal(withoutFirst(read(midi(piano, ...tracks))), expected, what);
  }
});

test('text events of any other file are remarks and never words', () => {
  const notes = ['Piano', '(c) 1998 Somebody', '/home/somebody/tune.mid', 'Verse', 'Chorus', 'Verse', 'Solo', 'Chorus', 'Chorus', 'Coda'];
  assert.equal(sung(notes, { type: TEXT }), '');
  assert.equal(read(midi([named('Words and music by Somebody'), ...tune(20), ...words(notes, { type: TEXT })])), '');
  // Beside lyric events those of a karaoke file say the same once more, or they are remarks: they do not count.
  const told = [named('Words'), ...words(['/One ', '/two ', '/three ', '/four '], { type: TEXT })];
  assert.equal(read(midi([...tune(20), ...words(['Lit', 'tle ', 'bird '])], told)), 'Lit+tle bird');
  const remark = words(['(intro) ']);
  assert.equal(read(midi([...tune(20), ...remark], told)), '/ One / two / three / four', 'but where the lyric events are remarks');
});

test('a hyphen is taken off where the file writes one wherever a word goes on, and stays where it belongs to the word', () => {
  const round = ['The ', 'mer', 'ry-', 'go-', 'round ', 'goes ', 'round ', 'and ', 'nev', 'er ', 'stops ', 'to ', 'let ', 'me ', 'off '];
  assert.equal(sung(round), 'The mer+ry-+go-+round goes round and nev+er stops to let me off', 'a file with blanks');
  const alone = [...Array(60).fill('la'), 'pat-', 'a-', 'cake', ...Array(40).fill('la')];
  assert.match(sung(alone), /^(la ){60}pat-\+a-\+cake( la){40}$/, 'a file with neither blanks nor a habit of hyphens');
  assert.match(sung([...alone, 'la ', 'la']), /^(la ){60}pat-\+a-\+cake( la){42}$/, 'one blank in a hundred syllables is a slip');
  // One syllable in twenty is a habit, and no fewer.
  const among = (count) => sung([...Array(count - 4).fill('la'), 'mer', 'ry-', 'go-', 'round']);
  assert.match(among(40), /^(la ){36}mer ry\+go\+round$/);
  assert.match(among(41), /^(la ){37}mer ry-\+go-\+round$/);
  assert.equal(sung(['Wait--', 'who ', 'goes ', 'there-- ', 'you ', 'or ']), 'Wait--+who goes there-- you or', 'two are a dash');
  assert.equal(sung(['Hum-', 'ble ', 'bum-', 'ble ', 'bee-']), 'Hum+ble bum+ble bee-', 'the last of the song goes on to nothing');
});

test('a blank that was forgotten makes no one word of two, where a mark or a capital says that there are two', () => {
  assert.equal(sung(['Hum', 'ble ', 'bees,', 'rise ', 'and', 'Shine ', 'now ']), 'Hum+ble bees, rise and Shine now');
  assert.equal(sung(['“Rise!”', 'said ', 'he: ', 'ma\u2019', 'am, ', 'O\u2019', 'Don', 'nell ']), '“Rise!” said he: ma’+am, O’+Don+nell');
  assert.equal(sung(['HUM', 'BLE ', 'BEES ', 'RISE ']), 'HUM+BLE BEES RISE', 'capitals throughout say nothing');
  assert.equal(sung(['Hum,-', 'ble ', 'bum-', 'Ble ', 'bee-', 'hive ']), 'Hum,+ble bum+Ble bee+hive', 'nor where hyphens say it');
});

test('a syllable that is held has no entry, whatever sign stands for it, and its word goes on over it', () => {
  const held = ['Hum', '-', 'ble ', 'bees ', '_', ' ', '~', 'a', '+', '* ', 'rise', '- - ', 'and ', 'shine_'];
  assert.equal(sung(held), 'Hum+ble bees a rise and shine');
  assert.equal(sung(['Hum', '', '_', 'ble ', 'bees ', 'rise ']), 'Hum+ble bees rise');
});

test('scripts without blanks are shown without them; in others each syllable is on its own where the file has none', () => {
  assert.equal(sung(['ね', 'こ', 'が', 'い', 'る', '。']), 'ね+こ+が+い+る+。', 'Japanese');
  assert.equal(sung(['小', '猫', '在', '睡', '觉']), '小+猫+在+睡+觉', 'Chinese');
  assert.equal(sung(['แมว', 'นอน', 'อยู่']), 'แมว+นอน+อยู่', 'Thai');
  assert.equal(sung(['고', '양', '이', '가']), '고 양 이 가', 'Korean, which is written with blanks');
  assert.equal(sung(['Hey', 'you', '猫', 'が', 'no', 'no']), 'Hey you 猫+が no no', 'with English in between');
  assert.equal(sung(['ね', 'こ ', 'が', 'い', 'る', 'よ', '\r', 'ね', 'こ']), 'ね+こ が+い+る+よ / ね+こ', 'blanks and lines are kept');
});

test('where a whole line stands in one event each ends with its word, a blank behind it or not', () => {
  const lines = LINES.slice(0, 4).map((line) => line.map(blankAfter).join('').trim());
  const [first, ...others] = lines;
  const found = (step) => lyricsOf(parseMidi(midi([...tune(64), ...words([`${first} `, ...others], { step })])));
  assert.deepEqual(found(2 * BAR).map(({ text }) => text), lines);
  assert.ok(found(2 * BAR).every(({ joins }) => !joins));
  assert.equal(found(4 * BAR).length, 4, 'four bars for each are not too many: they are no remarks');
  const chinese = ['小猫在窗下睡觉', '小狗在门前看家', '小鸟在树上唱歌'];
  assert.equal(lyricsOf(parseMidi(midi([...tune(64), ...words(chinese, { step: 4 * BAR })]))).length, 3, 'nor are they without blanks');
});

// ------------------------------------------------------------------------------------- bytes

test('the encoding is that of the whole file: UTF-8, Western, Japanese, Russian, or none that can be told', () => {
  assert.equal(sung(['Ca', 'fé ', 'crè', 'me ', '€ ', '😀 ']), 'Ca+fé crè+me € 😀');
  const western = ['Ca', bytesOf('f', 0xe9, ' '), bytesOf('cr', 0xe8), 'me ', bytesOf(0x80, ' '), bytesOf(0x91, 'a', 0x92)];
  assert.equal(sung(western), 'Ca+fé crè+me € ‘a’');
  assert.equal(sung([bytesOf('f', 0xe9, ' '), 'fé ', 'la ', 'la ']), 'fé fÃ© la la', 'one text that is not UTF-8 decides for all');
  // In Shift-JIS the second byte of ソ is that of a backslash, and that of ポ that of a bar.
  const japanese = [bytesOf(0x82, 0xcb), bytesOf(0x82, 0xb1), bytesOf(0x83, 0x5c), bytesOf(0x83, 0x7c), bytesOf(0x94, 0x4c)];
  assert.equal(sung(['{@JP}', ...japanese]), 'ね+こ+ソ+ポ+猫', 'said by a tag');
  assert.equal(sung(japanese), 'ね+こ+ソ+ポ+猫', 'told by its kana');
  assert.equal(sung(['{@JP}', bytesOf(0x94, 0x4c), bytesOf(0x8e, 0x71), bytesOf(0x95, 0x5c)]), '猫+子+表', 'without kana the tag says it');
  const russian = (text) => Array.from(text, (char) => (char === ' ' ? 0x20 : char.charCodeAt(0) - 0x350));
  assert.equal(sung(['Пти', 'ца ', 'мо', 'я ', 'спит '], { encoded: russian }), 'Пти+ца мо+я спит');
  // Letters that are all above 127 and not those of Russian are of a script nobody has named: better no words than wrong ones.
  const greek = (text) => Array.from(text, (char) => (char === ' ' ? 0x20 : char.charCodeAt(0) - 0x2d0));
  assert.equal(sung(['Πουλ', 'ι ', 'μου ', 'ψη', 'λα '], { encoded: greek }), '');
  const random = rng(5);
  const noise = Array.from({ length: 200 }, () => bytesOf(Array.from({ length: 6 }, () => Math.floor(random() * 256))));
  assert.equal(sung(noise), '', 'bytes that are no text');
});

test('what nobody sees is not in a text, and what parts lines or blanks of any width do as others do', () => {
  assert.equal(sung(['Hum\u200b', '\u202eble\u202c ', '\u2066bees\u2069\u0007 ', 'r\u0000i\u001fse\u00ad ']), 'Hum+ble bees rise');
  assert.equal(sung(['Hum', 'ble\u3000', 'bees\u00a0', 'a\u00a0a ', '\u202e ', 'rise\t']), 'Hum+ble bees a a rise');
  assert.equal(sung(['Hum', 'ble\r\n', 'bees ', 'rise\n\n', '\r', 'up ']), 'Hum+ble / bees rise / up');
});

test('tags, readings and the lines that begin with @ are not sung', () => {
  const tagged = ['{@LATIN}', '{#Title=Bees}', '{#}{@Latin}Hum', 'ble ', 'bees[beez] ', '[C]rise\\r', 'up ', '@{#By=I}', 'high\\n', 'now '];
  assert.equal(sung(tagged), 'Hum+ble bees rise / up high / now');
  const untagged = ['@THumble bees', 'Hum', 'ble ', 'bees ', '\\rise ', '<chorus>', '<>up {', '}high '];
  assert.equal(sung(untagged), 'Hum+ble bees / rise / up {+}high', 'in a file without tags a backslash is a page');
});

test('the names of chords that stand between the words with a % are not sung', () => {
  const chords = ['%C', 'Hum', '%Am7', 'ble ', ['%Bb', 'bees '], '%D#/F', '%B m7', 'rise ', ['up ', '%H7'], '<now '];
  assert.equal(sung(chords), 'Hum+ble bees rise up / now', 'among lyric events: a word goes on over them');
  const texts = words(['/Hum', '%Emin', 'ble ', 'bees ', '%Amin', '/rise ', '/up '], { type: TEXT });
  assert.equal(read(midi(tune(20), texts)), '/ Hum+ble bees / rise / up', 'and in a karaoke file');
  assert.equal(sung(['99', '% ', 'sure ', 'and ', '1', '% ', 'not ']), '99+% sure and 1+% not', 'any other % is sung');
});

// ------------------------------------------------------------------------------------- tracks, ticks and verses

const NOTES = tune(40);

test('the same words in several tracks are there once, and another voice is heard where the first is silent', () => {
  const lead = [...words(['Lit', 'tle ', 'bird ', 'up ', 'high']), ...words(['er ', 'down ', 'to ', 'me. '], { from: 20 * PPQ })];
  const once = 'Lit+tle bird up high+er down to me.';
  assert.equal(read(midi([...NOTES, ...lead], lead)), once, 'the same in two tracks');
  const late = lead.map(([tick, ...event]) => [tick + 7, ...event]);
  assert.equal(read(midi([...NOTES, ...lead], late, lead.slice(2))), once, 'in one a little later');
  // The second voice sings with the first, within a beat of it, alone, and with it again. No word goes on over a change of voice.
  const second = [...words(['too ', 'soon ', 'chirp ', 'chirp'], { from: 4 * PPQ, step: 2 * PPQ }), ...words(['ing '], { from: 20 * PPQ })];
  const both = 'Lit+tle bird up high / soon chirp chirp / er down to me.';
  assert.equal(read(midi(NOTES, lead, second)), both);
  assert.equal(read(midi(second, lead, NOTES)), both, 'in whatever order they stand in the file');
  // A rest of less than two bars belongs to the voice; after its last word there is room.
  const slow = words(['Lit', 'tle ', 'bird ', 'up ', 'high, '], { step: BAR });
  const between = words(['ho ', 'ho ', 'ho ', 'ho ', 'chirp '], { from: 2 * PPQ, step: BAR });
  assert.equal(read(midi([...NOTES, ...slow], between)), 'Lit+tle bird up high, / chirp');
  // Two bars to the tick are room enough.
  const restingFor = (ticks) => {
    const rests = [...words(['Lit', 'tle ', 'bird ', 'up ']), ...words(['high '], { from: 3 * PPQ + ticks })];
    return read(midi([...NOTES, ...rests], words(['chirp ', 'chirp ', 'chirp '], { from: 5 * PPQ })));
  };
  assert.equal(restingFor(2 * BAR), 'Lit+tle bird up / chirp chirp chirp / high');
  assert.equal(restingFor(2 * BAR - 1), 'Lit+tle bird up high');
  const remark = words(['Solo ', 'Flute '], { from: 10 * PPQ });
  assert.equal(read(midi([...NOTES, ...lead], remark)), once, 'two words in another track are a remark');
});

test('of what stands at one tick all is sung, in the order of the file, and the same only once', () => {
  assert.equal(sung(['Lit', 'tle ', 'bird ', ['high, ', 'How '], 'do ', ['you', '\r'], 'fly? ']), 'Lit+tle bird high, How do you / fly?');
  assert.equal(sung(['Lit-', ['tle ', 'hum-', 'ming '], 'bird ', 'high ', 'up ']), 'Lit+tle humming bird high up', 'a word in it goes on');
  assert.equal(sung(['La ', ['la ', 'la '], 'la ', 'high ', 'up ']), 'La la la high up');
  // A program that makes one track of two that both have the words: what is sung at one tick is there twice.
  const twice = ['Lit', 'tle ', 'bird ', ['high, ', 'How '], 'do ', 'you ', 'fly? '].map((at) => [...[at].flat(), ...[at].flat()]);
  assert.equal(sung(twice), 'Lit+tle bird high, How do you fly?');
});

// Verses as MuseScore writes them: all of them at every tick, and again wherever the music is repeated.
const VERSES = [
  ['Lit', 'tle ', 'bird ', 'up ', 'high, '],
  ['Sleep', 'y ', 'cat ', 'be', 'low, '],
  ['Bus', 'y ', 'bee ', 'no', 'where. '],
];
const stanza = (count) => VERSES[0].map((_, i) => VERSES.slice(0, count).map((verse) => verse[i]));

test('verses at the same ticks: the first is sung the first time, the second when the music is repeated', () => {
  const [first, second, third] = ['Lit+tle bird up high,', 'Sleep+y cat be+low,', 'Bus+y bee no+where.'];
  const chorus = ['Sing ', 'with ', 'me. '];
  assert.equal(sung(stanza(3)), first, 'a song without repeats has its first verse');
  assert.equal(sung([...stanza(2), ...stanza(2)]), `${first} ${second}`);
  const song = [...stanza(3), ...chorus, ...stanza(3), ...chorus, ...stanza(3)];
  assert.equal(sung(song), `${first} Sing with me. ${second} Sing with me. ${third}`);
  assert.equal(sung([...stanza(2), ...stanza(2), ...stanza(2), ...stanza(2)]), `${first} ${second} ${first} ${second}`, 'and round again');
  assert.equal(sung([...stanza(3), ...stanza(3)]), `${first} ${second}`, 'fewer rounds than verses');
  // The same words twice in one verse are no repeat of the music.
  const twice = [['hum ', 'buzz '], ['hum ', 'buzz '], ['my ', 'the '], ['bee ', 'fly ']];
  assert.equal(sung([...twice, ...twice]), 'hum hum my bee buzz buzz the fly');
  assert.equal(sung(twice.slice(0, 3)), 'hum hum my');
  // Nor does an end that comes once more, or only once, turn round what is before it.
  assert.equal(sung([...stanza(2), ...stanza(2), ['bye ', 'gone ']]), `${first} ${second} bye`);
  assert.equal(sung([...stanza(2), ...stanza(2), ...stanza(2).slice(3)]), `${first} ${second} up high,`);
  assert.equal(sung([...stanza(2), ...stanza(2), ...stanza(2).slice(2)]), `${first} ${second} bird up high,`);
});

// ------------------------------------------------------------------------------------- what counts as words

test('one or two words in a song, or the names of its sections, are remarks', () => {
  const song = (texts, bars, step = BAR) => read(midi([...tune(4 * bars), ...words(texts, { step })]));
  assert.equal(song(['(chorus) '], 4), '');
  assert.equal(song(['Music by nobody ', '(solo) '], 4), '');
  assert.equal(song(['La ', 'la ', 'la '], 4), 'La la la', 'three that follow each other are words');
  assert.equal(song(['Hey', 'ho', 'hey', 'ho'], 200, 2 * BAR), 'Hey ho hey ho', 'few, and slow, and in a long song');
  assert.equal(song(['ね', 'こ', 'が', 'い'], 200, 2 * BAR), 'ね+こ+が+い', 'in any script');
  const sections = ['(intro) ', 'Verse 1 ', '(chorus) ', 'Verse 2 ', '(chorus) ', 'Guitar solo ', '(chorus) ', '(outro) '];
  assert.equal(song(sections, 64, 8 * BAR), '');
  assert.equal(song(sections, 32, 4 * BAR), '', 'short ones');
});

test('words stand before the end of the last note, and those that all stand at one tick are none', () => {
  const parsed = parseMidi(midi([...tune(8), ...words([...Array(8).fill('la '), 'made ', 'by ', 'nobody '])]));
  assert.equal(shown(lyricsOf(parsed)), 'la la la la la la la la');
  assert.deepEqual(lyricsOf(parsed).map(({ tick }) => tick), Array.from({ length: 8 }, (_, i) => i * PPQ));
  assert.equal(read(midi([...NOTES, ...words([written(blankAfter)])])), '');
  assert.equal(read(midi(words(['la ', 'la ', 'la ', 'la '], { step: 5 }))), '', 'a file without notes');
});

test('a song has at most 20,000 syllables, and with more it has none', () => {
  const flood = (count) => {
    const la = [30, ...meta(LYRIC, ascii('la '))];
    return parseMidi(oneTrack([0, 0x90, 60, 90, ...Array.from({ length: count }, () => la).flat(), 1, 0x80, 60, 0]));
  };
  assert.equal(MAX_SYLLABLES, 20000);
  assert.equal(lyricsOf(flood(MAX_SYLLABLES)).length, 20000);
  assert.equal(lyricsOf(flood(MAX_SYLLABLES + 1)).length, 0);
  // Nor may two voices have more together, one after the other.
  const parsed = flood(12000);
  const [first] = parsed.tracks;
  const later = 30 * 13000;
  const second = (count) => {
    const lyrics = first.lyrics.slice(0, count).map(({ tick, bytes }) => ({ tick: tick + later, bytes }));
    return { ...first, lyrics, notes: [{ tick: later, dur: later }] };
  };
  assert.equal(lyricsOf({ ...parsed, tracks: [second(8000), first] }).length, 20000);
  assert.equal(lyricsOf({ ...parsed, tracks: [second(8001), first] }).length, 0);
});

test('a text is cut to 60 characters, between words where it can be', () => {
  assert.equal(MAX_SYLLABLE_LENGTH, 60);
  const line = 'Humble bees and bumble bees and bees that are not humble at all but rather proud';
  assert.equal(cleaned(line), 'Humble bees and bumble bees and bees that are not humble at\u2026');
  assert.equal(cleaned('m'.repeat(60)), 'm'.repeat(60));
  assert.equal(cleaned('m'.repeat(61)), `${'m'.repeat(59)}\u2026`);
  assert.equal(cleaned(`${'m'.repeat(58)}\u{1f600}\u{1f600}`), `${'m'.repeat(58)}\u2026`, 'not through the middle of a character');
  assert.equal(cleaned(' a \r\n\t b\u202e\u0000 '), 'a b');
  for (const nothing of ['', ' ', '\r\n', '\u202e', '\ufeff\u200b']) assert.equal(cleaned(nothing), '');
  assert.equal(sung([`${line} `, 'la ', 'la ', 'la ']), `${cleaned(line)} la la la`);
});

// ------------------------------------------------------------------------------------- files nobody should have written

// Seeded random numbers in [0, 1), so every run sees the same cases.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('whatever stands in the events: what is read is what a song may have, and comes back from its file as it was', () => {
  const random = rng(2026);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const pieces = [
    'la', 'Hum', 'ble', 'm'.repeat(70), 'é', 'ね', '猫', 'แมว', '\u{1f600}', '\u0301', '.', ',', ' ', ' ', ' ', '\u00a0', '\u3000', '-',
    '--', '_', '~', '*', '+', '/', '\\', '\\r', '\r', '\n', '\v', '{', '}', '{@JP}', '[', ']', '<', '>', '^', '@', '@K', '\0', '\x1f',
    '\u202e', '\ufeff',
  ];
  const upTo = (count, make) => Array.from({ length: Math.floor(random() * count) }, make);
  let found = 0;
  for (let round = 0; round < 1500; round++) {
    const isNoise = round % 5 === 4;
    const text = () => (isNoise ? bytesOf(upTo(5, () => Math.floor(random() * 256))) : upTo(4, () => pick(pieces)).join(''));
    const tracks = [0, ...upTo(4, () => 0)].map(() => {
      const options = { type: random() < 0.8 ? LYRIC : TEXT, from: Math.floor(random() * 20) * PPQ, step: pick([0, 7, 120, PPQ]) };
      return words(upTo(40, () => (random() < 0.1 ? [text(), text()] : text())), options);
    });
    if (random() < 0.3) tracks[0].unshift(named('Words'));
    const song = songFromMidi(parseMidi(midi(tune(30), ...tracks)), { id: 'noise' });
    let before = -1;
    for (const { tick, text: one, joins, line } of song.lyrics) {
      assert.ok(Number.isInteger(tick) && tick > before && tick < 30 * PPQ, `round ${round}: ticks rise, up to the last note`);
      assert.ok(one !== '' && one.length <= MAX_SYLLABLE_LENGTH && cleaned(one) === one, `round ${round}: a clean text`);
      assert.ok(typeof joins === 'boolean' && typeof line === 'boolean', `round ${round}: flags`);
      before = tick;
    }
    if (song.lyrics.length > 0) assert.equal(song.lyrics[song.lyrics.length - 1].joins, false, `round ${round}: the last word ends`);
    assert.deepEqual(decodeSong(JSON.parse(JSON.stringify(encodeSong(song)))), song, `round ${round}`);
    found += song.lyrics.length > 0;
  }
  assert.ok(found > 400, `only ${found} of the files had words`);
});

// A file whose tracks are these bytes and nothing else, put together without a list of half a million entries.
function oneTrack(body, tracks = 1) {
  const chunk = [...ascii('MTrk'), ...u32(body.length + END.length)];
  const bytes = new Uint8Array(14 + tracks * (chunk.length + body.length + END.length));
  bytes.set([...ascii('MThd'), ...u32(6), ...u16(1), ...u16(tracks), ...u16(PPQ)]);
  for (let track = 0, at = 14; track < tracks; track++, at += chunk.length + body.length + END.length) {
    bytes.set(chunk, at);
    bytes.set(body, at + chunk.length);
    bytes.set(END, at + chunk.length + body.length);
  }
  return bytes;
}

// Two megabytes of an event over and over, between the beginning and the end of a note.
const SIZE = 2 * 1024 * 1024;
function flooded(event, tracks = 1) {
  const count = Math.floor((SIZE / tracks - 40) / event.length);
  const body = new Uint8Array(4 + count * event.length + 4);
  body.set([0, 0x90, 60, 90]);
  for (let i = 0; i < count; i++) body.set(event, 4 + i * event.length);
  body.set([0x60, 0x80, 60, 0], body.length - 4);
  return oneTrack(body, tracks);
}

// Two megabytes of one text, which repeats these characters, and a remark beside it.
function endless(chars, type = LYRIC) {
  const length = SIZE - 70;
  const head = [0, 0x90, 60, 90, 0, ...meta(TEXT, ascii('Piano')), 0, 0xff, type, ...varLen(length)];
  const body = new Uint8Array(head.length + length + 4);
  body.set(head);
  for (let i = 0; i < length; i++) body[head.length + i] = chars.charCodeAt(i % chars.length);
  body.set([0x60, 0x80, 60, 0], body.length - 4);
  return oneTrack(body);
}

test('two megabytes of words of any kind are gone through once', { timeout: 300000 }, () => {
  const lyric = (delta, text) => [delta, ...meta(LYRIC, ascii(text))];
  const files = {
    'events of no length': flooded(lyric(0, '')),
    'a syllable at every tick': flooded(lyric(1, 'a')),
    'all of them at one tick': flooded(lyric(0, 'a')),
    'words that go on and on': flooded(lyric(1, 'a-')),
    'verses': flooded(['a ', 'b ', 'c ', 'd '].flatMap((text, i) => lyric(i ? 0 : 1, text))),
    'nothing but line breaks': flooded(lyric(1, '\r')),
    'letters above 127': flooded(lyric(1, '\xe9t')),
    'a karaoke file': flooded([1, ...meta(TEXT, ascii('/a'))]),
    'the same in 60 tracks': flooded(lyric(96, 'la '), 60),
    'one text of letters': endless('a'),
    'one text of blanks': endless(' '),
    'one text of blanks with a letter now and then': endless(`${' '.repeat(100000)}a`),
    'one text of words': endless('a '),
    'one text of open tags': endless('{'),
    'one text of open readings': endless('[a'),
    'one text of angles': endless('<>'),
    'one text of slashes': endless('/'),
    'one text of slashes between letters': endless('a\\'),
    'one text of hyphens': endless('-'),
    'one text of NULs': endless('\0a'),
    'the name of a track': endless('words by ', NAME),
  };
  for (const [what, bytes] of Object.entries(files)) {
    const parsed = parseMidi(bytes);
    const before = process.cpuUsage();
    const found = lyricsOf(parsed).length;
    const { user, system } = process.cpuUsage(before);
    // It takes 0.8 s at the most, in time of the processor. Whatever goes back and forth over two megabytes takes minutes.
    assert.ok(user + system < 5e6, `${what}: ${Math.round((user + system) / 1000)} ms`);
    // One text is a remark, and half a million are no song. In sixty tracks there are as many as a song has, all the same.
    if (what === 'the same in 60 tracks') assert.ok(found > 4000 && found < 6000, `${what}: ${found} syllables`);
    else assert.equal(found, 0, what);
  }
});

// ------------------------------------------------------------------------------------- a file that is not in this folder

const { PIANO_MIDI } = process.env;
const theFile = PIANO_MIDI && existsSync(PIANO_MIDI) ? parseMidi(readFileSync(PIANO_MIDI)) : null;
const needsTheFile = { skip: !theFile && 'PIANO_MIDI is not set' };

test('a whole song: every syllable is there, in its place, and words end where the file has a blank', needsTheFile, () => {
  // Compared here, so that what fails says a number and never a text.
  const events = theFile.tracks[0].lyrics.map(({ tick, bytes }) => ({ tick, text: Buffer.from(bytes, 'latin1').toString('utf8') }));
  const ticks = [...new Set(events.map(({ tick }) => tick))];
  const at = new Map(ticks.map((tick) => [tick, events.filter((event) => event.tick === tick).map(({ text }) => text)]));
  const lyrics = lyricsOf(theFile);
  assert.deepEqual([events.length, ticks.length, lyrics.length], [771, 762, 762]);
  assert.equal(lyrics.filter(({ tick }, i) => tick !== ticks[i]).length, 0, 'syllables at another tick');

  const whole = (texts) => texts.join('').replace(/\s+/g, ' ').trim();
  assert.equal(lyrics.filter(({ tick, text }) => text !== whole(at.get(tick))).length, 0, 'syllables with another text');
  const withTwo = lyrics.filter(({ tick }) => at.get(tick).length === 2).map(({ tick }) => tick);
  assert.deepEqual(withTwo, [32400, 32640, 32880, 33600, 65040, 80640, 80880, 81600, 123360]);
  const hasBlank = ({ tick }) => /\s$/.test(at.get(tick).join(''));
  assert.equal(lyrics.filter((one) => one.joins && hasBlank(one)).length, 0, 'words that go on over a blank');
  // It has none after one full stop and before one capital, as it has at all the others.
  const forgotten = lyrics.filter((one) => !one.joins && !hasBlank(one)).map(({ tick }) => tick);
  assert.deepEqual(forgotten, [16800, 67560]);
  assert.deepEqual([lyrics.filter(({ joins }) => joins).length, lyrics.filter(({ line }) => line).length], [147, 0]);
  const together = lyrics.map(({ text, joins }) => (joins ? text : `${text} `)).join('');
  const inTheFile = events.map(({ tick, text }) => (forgotten.includes(tick) ? `${text} ` : text));
  assert.ok(whole([together]) === whole(inTheFile), 'all of it, read in one go');
});
