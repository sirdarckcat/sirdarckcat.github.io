# Finger numbers

For every key that is to be struck the page says which
finger strikes it, 1 for the thumb to 5 for the little finger, as printed music for learners does.

A MIDI file has no place for fingers and the files people open say nothing of them. The app works a fingering out, as an editor of printed music
would. It is a suggestion, and the page calls it one. That makes the quality of the fingering the heart of this: a learner will practise what the page
says for weeks. A number that makes a passage hard to play is worse than none.

Two parts: `fingering.js` finds the fingers (round one), the pages show them (round two). This contract holds for both.

## 1. `fingering.js`, new, pure

```js
/**
 * Works out which finger plays each note of one hand.
 * @param {Array<Array<{ midi: number, time: number, seconds: number }>>} chords  what the hand plays, in order: each entry the notes it strikes
 *   as one, sorted by midi. `time`: when the key is struck, in seconds at the written tempo (within a rolled chord they differ); `seconds`: how
 *   long it is held down
 * @param {'R' | 'L'} hand
 * @returns {number[][]} for each of them the fingers in the order of its notes: 1 (thumb) to 5 (little finger), 0 where no finger is left
 */
export function fingersOf(chords, hand)
```

No DOM, no state, no randomness, no imports but `theory.js` (isBlackKey). The same input gives the same fingers.

`chart.js`: a `ChartNote` has one field more, `finger: number` ("1 the thumb to 5 the little finger, as fingering.js suggests; 0 for none"). `buildChart`
sets it on the notes of the steps, for each practised hand by itself. The notes of `context` (the hand that is not practised) have 0. Whether a hand is
practised alone or with the other changes nothing about its fingers.

### What a good fingering is

Never, as long as there is another way:

1. In a chord the fingers follow the keys: from thumb to little finger upwards in the right hand, downwards in the left, each finger once. Two
   neighbouring white keys may share the thumb only where a chord has more keys than there are fingers otherwise.
2. No two fingers of a chord are farther apart, or closer, than a grown hand can practicably put them (the table of Parncutt, Sloboda, Clarke, Raekallio and
   Desain 1997, "MinPrac" and "MaxPrac"). A chord that no hand can hold at once is played one key after the other; what is said of it then has to
   be playable that way.
3. A finger that holds a key is not asked to strike another one meanwhile, and the others stay within its reach, for as long as the
   music needs that key held. (Files hold keys too long as often as too short: where a held key would force something unplayable, it is let go.)
4. In an unbroken line two different keys that follow each other are not struck by the same finger.
5. In a line fingers cross only by the thumb going under 2, 3 or 4, or these going over the thumb. Never over 5, never 3 over 4 and the like.

Better, the more of it the better:

6. The hand keeps its position as long as it can, and changes it where the music gives it time: at a rest, after a long or detached note, at a repeated
   key, and otherwise by the thumb.
7. Spans are comfortable ("MinComf", "MaxComf") and natural ("MinRel", "MaxRel"); the thumb and the little finger stand on white keys in running passages; 4 and
   5 do not carry trills and quick repetitions where 2 and 3 can.
8. What every method teaches: the scales and arpeggios of all keys, five-finger positions, Alberti basses, broken chords, octaves with 1 and 5 (4 on
   black keys where it helps the line), thirds and sixths, the usual fingers of triads and their inversions, of seventh chords, repeated keys (the same finger
   when there is time; quick repetitions may change).
9. The same passage has the same fingers every time it comes, and a figure that is repeated on other keys has the same ones where the black keys allow it. A
   learner learns it once.
10. Where both hands' rules leave it open: the simpler for a beginner.

Tempo counts: what is hard is hard because it is quick. A gap between one key and the next (a rest, a detached note) makes a jump free, by degrees.

### How

A search over the whole part of the hand for the cheapest way through (dynamic programming over the possible hands for each chord, with as much of
the past in the state as rules 3 to 6 need), not a rule applied from note to note: a scale is fingered by where it leads. Costs from the literature as a start
(Parncutt et al. 1997; Jacobs 2001; Al Kasimi, Nichols and Raphael 2007 for chords and voices; Balliauw et al. 2017; what the hidden Markov models of
Nakamura, Saito and Yoshii 2020 get right and wrong), then tuned on real fingerings (below). Few numbers, each with a name and a reason beside it.

Speed: The Entertainer (2,581 notes, both hands) in at most 40 ms on this machine when it is quiet, 5,000 notes in at most 90. It runs inside `buildChart`, at every
opening of a song and every change of hands.

### Proof

In the repository (`tests/fingering.test.mjs`), with music that needs nobody's permission:
- All 12 major and 12 harmonic minor scales over two octaves, up and down, each hand, and the arpeggios of all major and minor triads, against the
  fingerings every method prints (a table in a fixture). Where methods differ, any of them. State in the test which ones differ and why that is accepted;
  aim at none.
- Five-finger patterns, Hanon's first exercise (written out), Alberti basses, triads and inversions, seventh chords, octaves, thirds, repeated keys, a held bass
  under moving notes, a line with a rest in which the hand can jump, a chord too wide for a hand, six and more keys in one hand, a single note, nothing.
- Rules 1, 2, 4 and 5 on a few thousand bars of random and made-up music and on The Entertainer: never broken where another way exists (for short
  passages that can be shown by trying all ways).
- Rule 9 on The Entertainer: its repeated strains have the same fingers, but for a few notes at their seams.

Outside the repository, honest numbers from printed fingerings: LilyPond sources of the Mutopia project (mutopiaproject.org; public domain or Creative
Commons) with fingers in them (`-1` to `-5`). To build with: Czerny, Burgmueller, Hanon. **Kept back for the check, not to be opened by the
builder: Schumann (Album for the Young), Clementi, Bach, Beethoven, Koehler, Gurlitt, Mozart.** Read the scores with a small reader of your own (outside the
repository) into the input of `fingersOf` with the printed numbers beside it. Report the share of printed numbers met, by hand and by composer, beside
that of two plain ways (always the nearest finger in a fixed five-finger position; a cost of spans alone), and every place of ten pieces where ours
differs, judged one by one: as good, worse, unplayable. For comparison: two pianists agree on about 70 % of notes (Nakamura et al.), and good programs meet
60 to 65 % of a given pianist's. Printed numbers stand where they matter, so expect less than on all notes.
No data set that asks for a registration, a form or an agreement. Nothing of all that material goes into the repository.

Then two songs of today (only looked at, never in the repository): write their first bars, a middle passage and the hardest one down
as note names with fingers, both hands, and go through them with the eye of a piano teacher.

## 2. On the page (round two)

One switch, `settings.fingers`, on at first, kept between visits; it changes what is seen and leaves play alone (as `chordNames`).

### On the keyboard

A key to strike carries the mark of its hand today: a square for the left, a dot for the right. With the switch on the number of the finger stands in
that mark: 3 in a square, 3 in a circle. The hand stays told by shape as well as by colour. The keys of the step after next to be struck, which are
outlined today, carry theirs too, outlined as well, so that the hand can get ready.

- The person reads it at arm's length with both hands on the keys: as large as the key allows, on a phone at least 11 px high (the numeral itself), and at
  least 14 px from tablets up. On a black key of a small keyboard the mark may be wider than the key.
- Where names stand on flags over the keys and there is height to spare, the number may stand on the flag with the name; it is never smaller there than on the key, and names are
  never made smaller or moved for it.
- Two marks never cover each other, nor a tick, a cross, the name of a key or the letters of the computer keyboard. With the screen keys (which are pressed)
  the numbers stay readable beside a fingertip as far as the marks do today.
- Numbers of keys that have been heard, of a wrong key, of held keys: what the marks do today, the numbers do.

### In the part by names

Nothing by itself: the names stand close, and the keyboard says it for this step and the next. (If pictures show that there is room at every size without
making a name smaller, the step that is due may have them. Propose, do not build.)

### On the sheet

As an edition for learners prints them (Gould, "Behind Bars", fingering; LilyPond's and MuseScore's defaults):
- upright numerals of the music font (Bravura, SMuFL `fingering0` to `fingering5`, U+ED10 to U+ED15; `music-glyphs.js` says how signs are cut from it), about 1.3 to
  1.5 spaces high, never under 9 px on the screen;
- over the staff for the right hand and under it for the left, outside of heads, stems, beams, dots and ties, near what they belong to; centred on the head;
- those of a chord one over the other in the order of its keys;
- they never touch a head, a stem, a beam, a ledger line, an accidental, the names of chords, bar numbers, marks of the pass, or each other; what room they
  need is reckoned into the rows (`score-layout.js`) without making the notes smaller where that can be helped;
- where that would crowd the sheet (thick chords one after the other, a phone), an edition leaves out what goes without saying. Find a rule that does the same
  (the same shape again; the inner keys of a chord whose outer fingers are given) and keep to it everywhere; the keyboard says all of them anyway;
- they take part in everything their note does: in the block of the step in the colour of its heads, pale once played, none for the hand that is not
  practised, both themes, forced colours, printed.

### Words

- Menu, under "Notes": a switch "Finger numbers", under it "1 is the thumb, 5 the little finger. A suggestion: yours may be better."
- Once on a device, when numbers are first on the page while somebody practises: a passing notice, "The small numbers are fingers: 1 is the thumb, 5 the
  little finger. You can switch them off in the menu." (`store.js` keeps that it was said.)
- For people who do not see the page: the text of a step that is due names the fingers after the keys, briefly ("Right hand: E flat 2, G 4").
