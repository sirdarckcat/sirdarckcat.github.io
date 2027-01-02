// The lettering of the page: note names drawn as paths (the same on every device), the accidentals that
// go with them, the marks every part shares (tick, cross, dashed ring, chevrons ...), and the measurement
// that decides how the condensed label face is set on this machine.
//
// Everything here returns markup as text, so a part can build a whole strip with one innerHTML; only
// measureLettering() touches the DOM, and only when it is called.

// Cap height is 100 units and the stems of the letters are 18 wide: a condensed poster grotesque. The
// accidentals stand 8 units above the capitals, so every glyph lives in a box from y = -8 to y = 100.
// `rule` is the fill rule its path needs: the letters cut their counters out with 'evenodd', the sharp
// and the natural are strokes laid over one another and need 'nonzero'.
const LETTERS = {
  A: { w: 56, d: 'M0 100L20 0H36L56 100H41L36.4 77H19.6L15 100ZM22.6 62H33.4L28 35Z' },
  B: {
    w: 52,
    d:
      'M0 0H28C41 0 49 8 49 23C49 34 45 42 38 46C47 50 52 59 52 72C52 89 43 100 28 100H0ZM18 16H26C30 16 32 19 32 24V32C32 37 30 40 26 ' +
      '40H18ZM18 56H27C32 56 34 59 34 65V77C34 82 32 84 27 84H18Z',
  },
  C: {
    w: 51,
    d:
      'M51 37V25A25 25 0 0 0 26 0H25A25 25 0 0 0 0 25V75A25 25 0 0 0 25 100H26A25 25 0 0 0 51 75V63H33V76A7.5 7.5 0 0 1 25.5 83.5A7.5 ' +
      '7.5 0 0 1 18 76V24A7.5 7.5 0 0 1 25.5 16.5A7.5 7.5 0 0 1 33 24V37Z',
  },
  D: { w: 52, d: 'M0 0H26A26 26 0 0 1 52 26V74A26 26 0 0 1 26 100H0ZM18 16.5H26A8 8 0 0 1 34 24.5V75.5A8 8 0 0 1 26 83.5H18Z' },
  E: { w: 47, d: 'M0 0H46V16H18V42H40V58H18V84H47V100H0Z' },
  F: { w: 46, d: 'M0 0H46V16H18V42H40V58H18V100H0Z' },
  G: {
    w: 52,
    d:
      'M52 37V25A25 25 0 0 0 27 0H25A25 25 0 0 0 0 25V75A25 25 0 0 0 25 100H27A25 25 0 0 0 52 75V48H27V63H34V76A8 8 0 0 1 26 83.5A8 8 0 ' +
      '0 1 18 76V24A8 8 0 0 1 26 16.5A8 8 0 0 1 34 24V37Z',
  },
  L: { w: 38, d: 'M0 0H18V84H38V100H0Z' },
  M: { w: 68, d: 'M0 0H20.5L34 49L47.5 0H68V100H51V42L39.5 81H28.5L17 42V100H0Z' },
  R: {
    w: 52,
    d:
      'M0 0H28C42 0 50 8 50 23V34C50 44 46 51 38.5 54.5L52 100H33.5L22.5 58H18V100H0ZM18 16H26C30 16 32 19 32 24V34C32 39 30 42 26 ' +
      '42H18Z',
  },
  S: {
    w: 50,
    d:
      'M50 36V25A25 25 0 0 0 0 25V29C0 42 7.4 49 17 55L25 60C29.8 63 32 66 32 70.5V76A7 7.5 0 0 1 18 76V64H0V75A25 25 0 0 0 50 75V70' +
      'C50 57 42.6 50 33 44L25 39C20.2 36 18 33 18 28.5V24A7 7.5 0 0 1 32 24V36Z',
  },
  // The F of Fa: its arms are shorter, so that the a can stand under them.
  f: { w: 42, d: 'M0 0H42V16H18V42H34V58H18V100H0Z' },
  // The small letters stand 74 high on stems of 17.
  a: {
    w: 46,
    d:
      'M46 100V49A23 23 0 0 0 .09 47H17A6 6.5 0 0 1 29 47V56H21C7 56 0 63.5 0 77V79C0 92 7 100 17 100C22.5 100 26.5 97.5 29 93V100Z' +
      'M29 67.5V78.5C29 83.5 27 86 23 86C19 86 17 83.5 17 78.5V75C17 70 19.5 67.5 25 67.5Z',
  },
  e: {
    w: 47,
    d:
      'M47 66.5V49.5A23.5 23.5 0 0 0 0 49.5V76.5A23.5 23.5 0 0 0 46.98 77.5H30V79A6.5 6.5 0 0 1 17 79V66.5ZM17 55.5V47A6.5 6.5 0 0 1 ' +
      '30 47V55.5Z',
  },
  i: { w: 17, d: 'M0 26H17V100H0ZM0 0H17V16H0Z' },
  l: { w: 17, d: 'M0 -4H17V100H0Z' },
  o: { w: 47, d: 'M0 49.5A23.5 23.5 0 0 1 47 49.5V76.5A23.5 23.5 0 0 1 0 76.5ZM17 47V79A6.5 6.5 0 0 0 30 79V47A6.5 6.5 0 0 0 17 47Z' },
};
// The names in syllables: the drawing of each letter, and how many units it stands from the one before it. Less than
// anywhere else where a capital leaves a hole (F and a), most between two stems (M and i).
const SYLLABLES = {
  Do: ['D', 6, 'o'],
  Re: ['R', 2, 'e'],
  Mi: ['M', 10, 'i'],
  Fa: ['f', -2, 'a'],
  Sol: ['S', 6, 'o', 7, 'l'],
  La: ['L', 4, 'a'],
  Si: ['S', 7, 'i'],
};
const ACCIDENTALS = {
  flat: {
    w: 41,
    rule: 'evenodd',
    say: 'flat',
    d: 'M0 -8H13V52C18 46 24 43 29 43C36 43 41 49 41 58C41 76 24 90 0 100ZM13 66V82C20 77 27 69 27 61C27 57 25 55 22 55C18 55 15 59 13 66Z',
  },
  // Two uprights, the right one standing higher, and two heavy bars rising to the right.
  sharp: {
    w: 46,
    rule: 'nonzero',
    say: 'sharp',
    d: 'M8 4H20V100H8ZM26 -8H38V88H26ZM0 37L46 25V43L0 55ZM0 69L46 57V75L0 87Z',
  },
  // The left upright hangs from the top, the right one stands on the bottom, the two bars join them.
  natural: {
    w: 36,
    rule: 'nonzero',
    say: 'natural',
    d: 'M0 -8H12V78H0ZM24 22H36V100H24ZM0 34L36 22V40L0 52ZM0 60L36 48V66L0 78Z',
  },
};
const ACCIDENTAL_OF = { b: 'flat', '♭': 'flat', '#': 'sharp', '♯': 'sharp', '♮': 'natural' };
const BOX_TOP = -8;
const BOX_HEIGHT = 108;
// Units between a name and its flat. The flat begins with a tall stem: after a small letter, and most of all after an l,
// it keeps a little farther off, or the two stems are read as one sign.
const GAP_FLAT = { capital: 4, o: 6, e: 6, a: 7, i: 8, l: 9 };
// A sharp or a natural starts with a bar that would touch the letter otherwise.
const GAP_OTHER = { capital: 6, o: 7, e: 7, a: 8, i: 8, l: 8 };

// Every name without its accidental, set in its letters: { w, last, letters: [{ x, d }] }, `last` the key of its last
// letter in the two tables above.
const SET = Object.fromEntries([...'ABCDEFG', ...Object.keys(SYLLABLES)].map((name) => {
  let w = 0;
  const letters = [];
  for (const part of SYLLABLES[name] ?? [name]) {
    if (typeof part === 'number') {
      w += part;
    } else {
      letters.push({ x: w, d: LETTERS[part].d });
      w += LETTERS[part].w;
    }
  }
  return [name, { w, last: name.length > 1 ? name[name.length - 1] : 'capital', letters }];
}));

/**
 * How the drawn letters are sized: a name set at `size` px has capitals `CAP_HEIGHT * size` px high,
 * and its box (capitals plus the room a flat needs above them) is `NAME_HEIGHT * size` px high.
 * @type {number}
 */
export const CAP_HEIGHT = 0.72;

/** Height of a drawn name's box in em: see CAP_HEIGHT. @type {number} */
export const NAME_HEIGHT = 0.7776;

const UNIT = NAME_HEIGHT / BOX_HEIGHT; // em per unit of the drawings

// A ring of dashes as one filled path (no stroke, so it takes `fill` like every other mark): `dashes`
// pieces of the band between two radii, each `share` of its turn long.
function dashedRing(cx, cy, outer, inner, dashes, share) {
  const point = (radius, turn) => {
    const angle = 2 * Math.PI * turn - Math.PI / 2;
    return `${(cx + radius * Math.cos(angle)).toFixed(2)} ${(cy + radius * Math.sin(angle)).toFixed(2)}`;
  };
  let d = '';
  for (let i = 0; i < dashes; i++) {
    const from = (i - share / 2) / dashes;
    const to = (i + share / 2) / dashes;
    d += `M${point(outer, from)}A${outer} ${outer} 0 0 1 ${point(outer, to)}`;
    d += `L${point(inner, to)}A${inner} ${inner} 0 0 0 ${point(inner, from)}Z`;
  }
  return d;
}

/**
 * The marks every part shares, as path data in a 24 x 24 box. What each one means on this page:
 * `tick` confirmed · `cross` a wrong key · `ring` not confirmed (heard, not sure) · `skip` moved on by the
 * player · `early`, `late`, `miss` the three other ends of a step in play-along · `q` not sure · `tri` the
 * next step lies that way, and play · `pause` · `back` · `forward` · `next` · `menu` · `again` · `loop` · `mic` ·
 * `micoff` · `midi` · `keys` (screen keys) · `listen` · `songs` · `install` · `close`. A mark made of two shapes laid over
 * one another has their paths separated by '|'.
 * @type {Readonly<Record<string, string>>}
 */
export const ICONS = Object.freeze({
  tick: 'M2.4 12.7 6.3 8.8 10 12.4 17.9 3.6 21.8 7.2 10.2 20.2z',
  cross: 'M3 6.2 6.2 3 12 8.8 17.8 3 21 6.2 15.2 12 21 17.8 17.8 21 12 15.2 6.2 21 3 17.8 8.8 12z',
  ring: dashedRing(12, 12, 9.9, 6.5, 6, 0.62),
  skip: 'M2 4h4.6l6 8-6 8H2l6-8zM11.4 4H16l6 8-6 8h-4.6l6-8z',
  // Struck before the beat: the half of the disc before the middle is filled. Late: the half after it.
  early: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20zM12 5a7 7 0 0 1 0 14z',
  late: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20zM12 5a7 7 0 0 0 0 14z',
  miss: 'M3 9.4h18v5.2H3z',
  q:
    'M6.6 8.4C6.6 4.6 9 2.3 12.3 2.3c3.2 0 5.5 2.1 5.5 5.1 0 2.4-1.1 3.6-2.7 4.8-1.2.9-1.6 1.5-1.6 2.9H9.9c0-2.4.7-3.6 2.2-4.7 ' +
    '1.3-1 1.8-1.6 1.8-2.8 0-1.1-.7-1.9-1.8-1.9-1.2 0-1.9.9-1.9 2.7zM9.8 17.4h3.8v3.9H9.8z',
  tri: 'M5 2.5 21 12 5 21.5z',
  pause: 'M4.5 3h5.4v18H4.5zM14.1 3h5.4v18h-5.4z',
  back: 'M3 3h4.2v18H3zM21 3v18L8.6 12z',
  forward: 'M16.8 3H21v18h-4.2zM3 3v18l12.4-9z',
  next: 'M2 9.6h10.5V3.2L22 12l-9.5 8.8v-6.4H2z',
  menu: 'M3 4h18v4H3zM3 10h18v4H3zM3 16h18v4H3z',
  again: 'M12 3a9 9 0 1 0 8.7 11.3l-3.9-1A5 5 0 1 1 12 7v3.6l6.4-5.3L12 0z',
  loop:
    'M7 5h10a5 5 0 0 1 5 5v4h-3.4v-4A1.6 1.6 0 0 0 17 8.4H7V12L1.5 6.7 7 1.4zM17 19H7a5 5 0 0 1-5-5v-1h3.4v1A1.6 1.6 0 0 0 7 ' +
    '15.6h10V12l5.5 5.3-5.5 5.3z',
  mic: 'M8.4 1.5h7.2v12H8.4zM4.6 10h2.3v5h10.2v-5h2.3v7.2h-6.2v2.3H17v3H7v-3h3.8v-2.3H4.6z',
  micoff: 'M8.4 1.5h7.2v12H8.4zM4.6 10h2.3v5h10.2v-5h2.3v7.2h-6.2v2.3H17v3H7v-3h3.8v-2.3H4.6z|M1.6 4 4 1.6l18.4 18.4-2.4 2.4z',
  midi: 'M2 5h20v14H2zM5 8v8h2.6V8zM10.7 8v8h2.6V8zM16.4 8v8H19V8z',
  keys: 'M2 4h20v16H2zM4.2 6.2v11.6h4.2v-5.4H7V6.2zM10.6 12.4v5.4h2.8v-5.4zM15.6 12.4v5.4h4.2V6.2H17v6.2zM9.2 6.2v4h5.6v-4z',
  listen:
    'M2 8.5h4.4L12.6 3v18l-6.2-5.5H2zM15 7.6a6 6 0 0 1 0 8.8l-1.7-2a3.4 3.4 0 0 0 0-4.8z' +
    'M18.3 4.4a10.6 10.6 0 0 1 0 15.2l-1.7-2a8 8 0 0 0 0-11.2z',
  songs:
    'M7.4 4.8 22 2v14.8h-2.6V7.4L10 9.2v9.6H7.4z|M2 18.8a4 3.4 0 1 0 8 0 4 3.4 0 1 0-8 0z|M14 16.8a4 3.4 0 1 0 8 0 4 3.4 0 1 0-8 0z',
  install: 'M9.4 2h5.2v7.2h5L12 16.8 4.4 9.2h5zM3 18.4h18V22H3z',
  close: 'M4.2 2 12 9.8 19.8 2 22 4.2 14.2 12 22 19.8 19.8 22 12 14.2 4.2 22 2 19.8 9.8 12 2 4.2z',
  // The hands, by the marks their keys have in the part: a square for the left one, a disc for the right one.
  left: 'M4 4h16v16H4z',
  right: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z',
  both: 'M1 7.4h9.2v9.2H1z|M17.8 6.8a5.2 5.2 0 1 0 0 10.4 5.2 5.2 0 1 0 0-10.4z',
});

/**
 * The mark for the status a step ended with, as session.js names them: a key of ICONS.
 * 'hit' is a tick, 'unconfirmed' the dashed ring, 'skipped' the chevrons, and so on; 'pending' has none.
 * @type {Readonly<Record<string, string>>}
 */
export const STATUS_ICON = Object.freeze({ hit: 'tick', early: 'early', late: 'late', miss: 'miss', skipped: 'skip', unconfirmed: 'ring' });

// The accidentals of a chord symbol: of its root, and of the bass after the slash. The 'b' of 'm7b5' is neither.
const CHORD_SIGNS = /(^|\/)(Do|Re|Mi|Fa|Sol|La|Si|[A-G])([b#])/g;

const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The parts of a note name: { root, accidental } with root a key of SET (a letter or a syllable) and accidental a key
// of ACCIDENTALS or null; null when the text is not a note name.
function readName(name) {
  const match = /^([A-G]|Do|Re|Mi|Fa|Sol|La|Si)([b#♭♯♮]?)$/.exec(String(name));
  return match ? { root: match[1], accidental: ACCIDENTAL_OF[match[2]] ?? null } : null;
}

// Where the accidental of a name begins, and the width of it all, in units.
function setName({ root, accidental }) {
  const { w, last } = SET[root];
  if (!accidental) return { x: w, w };
  const x = w + (accidental === 'flat' ? GAP_FLAT : GAP_OTHER)[last];
  return { x, w: x + ACCIDENTALS[accidental].w };
}

/**
 * How a note name is spoken: 'B flat' for 'Bb', 'Fa sharp' for 'Fa#'. Anything that is not a note name
 * comes back as it is.
 * @param {string} name  a letter A to G, or Do Re Mi Fa Sol La Si, with at most one accidental: b or ♭, # or ♯, ♮
 * @returns {string}
 */
export function spokenName(name) {
  const read = readName(name);
  if (!read) return String(name);
  return read.accidental ? `${read.root} ${ACCIDENTALS[read.accidental].say}` : read.root;
}

/**
 * Width of a drawn note name, in em of the size it is set at (see CAP_HEIGHT): 0.331 for 'F', 0.698 for
 * 'Bb'. Parts use it to place names and to see whether a row of them fits, without measuring the DOM.
 * @param {string} name  as for spokenName
 * @returns {number} 0 when the text is not a note name
 */
export function nameWidth(name) {
  const read = readName(name);
  return read ? setName(read).w * UNIT : 0;
}

/**
 * A note name as inline SVG: the letter and its accidental drawn as paths in `currentColor`.
 *
 * The element has the class `nm` (style.css gives it its height in em, 0.7776, of which the capital takes
 * 0.72), so it takes its size from the font size around it; with `size` it carries its own font size and
 * is that many px whatever surrounds it. It is announced as an image named 'B flat'.
 *
 * @param {string} name  as for spokenName; anything else gives an empty string
 * @param {{ size?: number, label?: string | null, cls?: string }} [options]  `size`: px (capitals are 0.72 of
 *   it); `label`: what assistive technology reads instead of the spoken name, or null to hide the image from
 *   it (when the same words are in text nearby); `cls`: more classes for the element
 * @returns {string} markup
 */
export function nameSvg(name, { size, label, cls = '' } = {}) {
  const read = readName(name);
  if (!read) return '';
  const { x: after, w: width } = setName(read);
  const drawn = (rule, x, d) => `<path fill-rule="${rule}"${x ? ` transform="translate(${x})"` : ''} d="${d}"/>`;
  let paths = SET[read.root].letters.map(({ x, d }) => drawn('evenodd', x, d)).join('');
  if (read.accidental) paths += drawn(ACCIDENTALS[read.accidental].rule, after, ACCIDENTALS[read.accidental].d);
  const style = size ? ` style="font-size:${+size}px"` : '';
  const spoken = label === null ? ' aria-hidden="true"' : ` role="img" aria-label="${escapeHtml(label ?? spokenName(name))}"`;
  const classes = cls ? `nm ${escapeHtml(cls)}` : 'nm';
  return `<svg class="${classes}" viewBox="0 ${BOX_TOP} ${width} ${BOX_HEIGHT}"${style}${spoken} focusable="false">${paths}</svg>`;
}

/**
 * An accidental for running text and chord symbols: the drawn sign (class `fl`, sized in em of the text
 * around it and sitting on its baseline), followed by the word for assistive technology.
 * @param {'flat' | 'sharp' | 'natural'} kind
 * @returns {string} markup; an empty string for any other kind
 */
export function accidentalSvg(kind) {
  const sign = Object.hasOwn(ACCIDENTALS, kind) ? ACCIDENTALS[kind] : null;
  if (!sign) return '';
  return (
    `<svg class="fl" viewBox="0 ${BOX_TOP} ${sign.w} ${BOX_HEIGHT}" aria-hidden="true" focusable="false">` +
    `<path fill-rule="${sign.rule}" d="${sign.d}"/></svg><span class="vh"> ${sign.say}</span>`
  );
}

/**
 * Running text made safe for innerHTML, with every ♭, ♯ and ♮ in it replaced by the drawn sign, so that
 * 'Play A♭.' looks the same on every device. Note names in sentences are written with these signs
 * (words.js does); the ASCII 'b' and '#' are left alone here, because in a sentence they are letters.
 *
 * A word with a drawn sign in it is wrapped in `<span class="nb">`, which style.css keeps on one line: a line
 * may break beside a picture, and a flat alone at the start of a line is not a name.
 * @param {string} text  nothing (null, undefined) is no text
 * @returns {string} markup
 */
export function textHtml(text) {
  return escapeHtml(text ?? '')
    .split(/(\s+)/)
    .map((word) => {
      const drawn = word.replace(/[♭♯♮]/g, (sign) => accidentalSvg(ACCIDENTAL_OF[sign]));
      return drawn === word ? word : `<span class="nb">${drawn}</span>`;
    })
    .join('');
}

/**
 * Names of notes or chords for innerHTML, marked for a browser that translates the page: it is to leave them as they are.
 * Do is a verb to a translator and La an article, and the flags go on calling the keys by their names.
 * @param {string} name  as a sentence writes it, with what stands right after it ('Si♭', 'Do,', 'Si♭m.')
 * @returns {string} markup
 */
export const keptHtml = (name) => `<span translate="no">${textHtml(name)}</span>`;

// A word that is the name of a note, its sign and what stands right after it included.
const NOTE_WORD = /^(?:Do|Re|Mi|Fa|Sol|La|Si|[A-G])(?![A-Za-z])/;

/**
 * A sentence with the names of notes in it for innerHTML: as textHtml writes it, with the names marked as
 * keptHtml marks them.
 * @param {string} text
 * @returns {string} markup
 */
export function sentenceHtml(text) {
  return String(text).split(/(\s+)/).map((word) => (NOTE_WORD.test(word) ? keptHtml(word) : textHtml(word))).join('');
}

/**
 * A chord symbol ('Bbm', 'F/A', 'F#m7b5', 'N.C.'; 'Sibm', 'Fa/La' in syllables) for the label face: the
 * accidentals of the root and of the bass become drawn signs, everything else stays text. Put it in an
 * element with the classes `lbl sym` (the label face without the capitals).
 * @param {string} symbol
 * @returns {string} markup
 */
export function chordHtml(symbol) {
  return escapeHtml(symbol).replace(CHORD_SIGNS, (_, lead, root, sign) => `${lead}${root}${accidentalSvg(ACCIDENTAL_OF[sign])}`);
}

/**
 * The same as plain text, with ♭ and ♯ for the signs: 'Si♭m7/Fa'. For telling how wide it gets, without markup.
 * @param {string} symbol
 * @returns {string}
 */
export function chordText(symbol) {
  return String(symbol).replace(CHORD_SIGNS, (_, lead, root, sign) => `${lead}${root}${sign === 'b' ? '♭' : '♯'}`);
}

/**
 * One of the shared marks as inline SVG in `currentColor` (class `ic`, 28 px unless the CSS around it
 * says otherwise). Hidden from assistive technology: say what it means in text or in an aria-label.
 * @param {string} name  a key of ICONS
 * @param {string} [cls]  more classes for the element
 * @returns {string} markup; an empty string for a name that is not in ICONS
 */
export function iconSvg(name, cls = '') {
  if (!Object.hasOwn(ICONS, name)) return '';
  return (
    `<svg class="ic${cls ? ` ${escapeHtml(cls)}` : ''}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">` +
    `${ICONS[name].split('|').map((d) => `<path fill-rule="evenodd" d="${d}"/>`).join('')}</svg>`
  );
}

const SAMPLE = 'HAMBURGEFONSTIV 0123';
const FAUX_STRETCH = 1.19; // how much taller than its size style.css draws a label where no condensed face exists

/**
 * Finds out how the label face can be set here, and says so to the CSS. Call it once, when the view is
 * made (it measures two short texts and reads one font metric; nothing is measured again later).
 *
 * The label stack asks for a condensed bold grotesque. Where the system has none, the same text comes out
 * as wide as in the plain stack: the root element then gets the class `faux`, under which style.css sets
 * labels in a plain bold grotesque at 0.84 of the size, stretched 1.19 tall, so that both ways fill the
 * same box. Browsers also put the capitals a little above or below the middle of a line; `--cap-dy` (in
 * em, set on the same element) moves them back, so a label sits in the middle of its block.
 *
 * @param {HTMLElement} root  the element the classes and properties go on: the document element
 * @returns {{ faux: boolean, capDy: number }} what was found; `{ faux: false, capDy: 0 }` where nothing
 *   can be measured (no layout, as in a test without a browser)
 */
export function measureLettering(root) {
  const doc = root?.ownerDocument;
  const body = doc?.body;
  if (!body || typeof root.getBoundingClientRect !== 'function') return { faux: false, capDy: 0 };
  const widthOf = (css) => {
    const span = doc.createElement('span');
    span.textContent = SAMPLE;
    span.style.cssText = `position:absolute;left:0;top:0;visibility:hidden;white-space:nowrap;font-size:100px;font-weight:700;${css}`;
    body.appendChild(span);
    const { width } = span.getBoundingClientRect();
    span.remove();
    return width;
  };
  const condensed = widthOf('font-stretch:condensed;font-family:var(--font-label)');
  const plain = widthOf('font-family:var(--font-plain)');
  // Nothing is laid out (a detached or hidden document): leave the CSS as it is.
  if (!(condensed > 0) || !(plain > 0)) return { faux: false, capDy: 0 };
  const faux = condensed > plain * 0.9;
  root.classList.toggle('faux', faux);

  // Where the capitals sit in a line of the label face: the baseline from the layout (a box of no height
  // stands on it), the cap height from the font's own outline of an H.
  const size = 64;
  const probe = doc.createElement('span');
  probe.className = 'lbl';
  probe.style.cssText = `position:absolute;left:0;top:0;visibility:hidden;transform:none;--fs:${size}px`;
  probe.innerHTML = 'H<i style="display:inline-block;width:1px;height:0;vertical-align:baseline"></i>';
  body.appendChild(probe);
  const fontSize = parseFloat(doc.defaultView.getComputedStyle(probe).fontSize) || size;
  const family = doc.defaultView.getComputedStyle(probe).fontFamily;
  const top = probe.getBoundingClientRect().top;
  const height = probe.getBoundingClientRect().height;
  const baseline = probe.firstElementChild.getBoundingClientRect().bottom - top;
  probe.remove();
  let cap = CAP_HEIGHT * fontSize;
  try {
    const context = doc.createElement('canvas').getContext('2d');
    context.font = `700 ${faux ? '' : 'condensed '}${fontSize}px ${family}`;
    const ascent = context.measureText('H').actualBoundingBoxAscent;
    if (ascent > fontSize * 0.55 && ascent < fontSize * 0.85) cap = ascent;
  } catch {
    // No canvas here: the usual cap height of a grotesque is near enough.
  }
  const sane = baseline > fontSize * 0.5 && baseline < fontSize * 1.1 && height > 0;
  const capDy = sane ? +(((height / 2 - (baseline - cap / 2)) * (faux ? FAUX_STRETCH : 1)) / fontSize).toFixed(4) : 0;
  root.style.setProperty('--cap-dy', String(capDy));
  return { faux, capDy };
}
