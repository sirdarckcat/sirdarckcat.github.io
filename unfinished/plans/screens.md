# Round two on the page: hearing it again, recordings, finger numbers

This is the contract of those who build the page parts, and the list of what the controller has to give them. Before it go `replay.md`, `recordings.md` and
`fingers.md`; where the first two say different things, `recordings.md` is the later one and holds. How the page is made (one Model, one view, one controller, fixtures
first, `layoutFor` instead of media queries, the message line as the only live region of practice) stands in `ui-build.md` and `ui.md` and holds here.

**What it stands on.** Branch `round2`, after three things have come into it and before the first page part is begun:

1. `r2-parts`: `tape.js`, `take.js`, `replay.js`, `recordings.js` and `fingering.js`, whole and tested;
2. the controller of section 2: a replay of the pass just played and of every recording of the list, and all the Model says of it;
3. the page of version 1.3: sheet music with the short notes and the bars of an edition and with better chord names (`join1`), one hand offered alone, the noisy room and a sound check with a
   chord (`answers`, which joins `tries` and `roomcheck`).

"Today" in this plan is the page of version 1.3. Section 2.6 says what its merge has to bring along. Where the builder of the controller had to depart from section 2, what is built holds.

**How to read it.** Section 1: every part of the page, one by one. 2: what the controller adds. 3: the five tasks and whose file is whose. 4: what each task proves. 5: what cannot be as the
contracts say, with numbers, and what is done instead. 6: where the contracts contradict each other or the code. 7: questions. 8: what is left out on purpose. Whoever builds one part reads
this head, his parts of section 1, section 2, section 3, his part of section 4, and 5 and 6 where they name his parts. NEW marks what does not exist yet. Words between double quotes are the
words on the page, exactly. A dot between two facts is U+00B7 with a no-break space (U+00A0) before it and a plain space after it; inside a fact ("1 min 24 s") the spaces are no-break spaces.

**The numbers** are px of CSS, measured in the real page in Chromium on this machine (which has no condensed face: labels are drawn at 0.84 of `--fs`, class `faux`). They were taken in a scratch
copy, the page of 1.3 (`round2` 818f137, `join1` 42b70d2, `tries` 8db09c0, `roomcheck` 1cd0946; with `answers` a7e9c55 for the last two every view module, its css, its fixtures and its tests are the
same, byte for byte) with a sketch of every part:
it is the commit "a sketch of all the screens" of this branch. The commit before it is the same page without the sketch: the difference of the two is the sketch. It is
there to measure with: take its geometry, write your own code. Its `app.js` still has the marks of the merge in it, so only its fixtures run
(`tests/views.html?fixture=plan:<name>&theme=light&w=390&h=844`).
"The five windows" are 390x844, 360x640, 740x360, 1024x768 and 1280x720.

In one look:

| what the contracts ask for | where | task |
| --- | --- | --- |
| the replay screen: opening, closing, keys, Back, names | 1.1 | replay |
| its state word, clock and message | 1.2 | replay |
| its buttons | 1.3 | replay |
| its header, part and count-in | 1.4 | replay (hardly anything to build) |
| its keyboards | 1.5 | fingers |
| the summary's "Hear it again" and "Recordings" | 1.6 | pages |
| the menu's two rows | 1.7 | pages |
| the menu's two switches and what it says of recording | 1.8 | pages |
| start page and trouble page: what is said of recording | 1.9 | pages |
| sound check: the same, with the switch | 1.10 | pages |
| the sheet "Recordings" | 1.11 | recordings |
| the question before a song is deleted | 1.12 | recordings |
| finger numbers on the keys | 1.13 | fingers |
| finger numbers on the flags, and in words | 1.14 | fingers |
| finger numbers on the sheet | 1.15 | sheet |
| finger numbers in the part by names | 1.16 | nobody: nothing is built |
| the passing notices | 1.17 | the controller; nothing to build on the page |
| people who do not see the page | 1.18 | each with its part |

## 1. The parts of the page

### 1.1 A replay opens and closes (`view.js`, task replay)

A replay is there while `model.replay` is not null; `model.screen` is 'practice' then. It is the practice screen: the same elements, the same parts, no page of its own.

- **The input of then.** `createStrip`, `createScore`, `createLyrics`, `createKeys` and `createSign` are given a Model whose `input` is
  `{ source: model.replay.input, status: 'listening', warnings: [], device: '', midiAvailable: model.input.midiAvailable }`. So nothing of the present input (a lamp, a warning, a microphone that is
  held) can show, and the parts need no code of their own for it. The sheets (menu, songs, recordings) get the Model as it is. NEW private function `asPlayed(model)`, which returns the Model itself
  when there is no replay.
- **The Layout.** The fact `screenKeys` in `layoutWith` is taken from the input of then: what was played on the screen keys is seen again with the large keyboard.
- **The letter rows.** `state.letters` is null in a replay, and `letterRows()` is only asked for the menu. When a replay opens, `releaseLetters()`. `onLetter` is not called in a replay.
- **It is another screen for whoever uses it.** `arrived` in `draw()` is true also when `Boolean(model.replay)` has changed. So the guard against the second half of a double tap covers all five
  buttons when a replay comes and what stands there when it goes. For both it is `changed()`: the longer wait after the end of a stretch (`STILL_PLAYING`) is for hands that are still at the keys,
  and whoever leaves a replay has none there (so `played` is false where there was a replay). The focus of somebody who works by keyboard follows as for every change of screen (`focusScreen`).
- **Names.** While it is open the region that is called 'Practice' (`practiceEl`) is called 'Replay', and so is the title of the document ("Replay", the dot, the name of the app, as with the pages);
  afterwards 'Practice' again.
- **Escape is Done**: with a sheet open Escape closes the sheet, as today; otherwise in a replay it sends `{ type: 'replay', open: false }`. Space, the arrows, the page keys and a pedal send what they
  send in practice ('pause', 'forward', 'back').
- **The system's Back is Done too.** Today the page has one entry more in the history while a sheet is open, so that Back closes the sheet and does not leave the page. It has the same one while a
  replay is open, one for both. NEW `const isOver = () => menuOpen || Boolean(model && model.replay);`, said to `holdBack` instead of what `showMenu` says today: the call goes out of `showMenu`; at the
  end of `draw()`, after `showMenu(…)`, stands `holdBack(isOver())`, and in the early way out of `draw()` (the song that is being written down behind the menu), after its `showMenu(…)`, `holdBack(true)`.
  In `onPopState`:

```js
    if (own) holdBack(isOver()); // something may have been opened again meanwhile
    else if (isOver() && !inMenu(event.state)) {
      send(menuOpen ? { type: 'menu', open: false } : { type: 'replay', open: false });
      holdBack(isOver()); // a replay is still there under the sheet that has gone
    }
```

- Closed, the Model says where one is: the summary, practice, or the sheet "Recordings" (`model.menu.at` is 'takes' then). The view does nothing for that.

### 1.2 The state word, the clock, the message (`view-sign.js`, task replay)

`signWord({ practice, settings, input, replay }, said)` and `signFacts({ practice, settings, input, replay }, display, said)`: both take `replay` too, and where it is not null it decides before everything
else.

| `practice.state` | word | how | mark |
| --- | --- | --- | --- |
| 'playing', 'countin' | "Replay" | plain | `listen` |
| 'paused' | "Replay" | in a box, as "Paused" is | `pause` |
| 'finished' | "Replay" | plain | `listen` |

- With `replay.begun` not 0 the word is "Replay · 19 Dec": `dayShort(replay.begun)` of words.js (section 2). Always the day, also for one of today; never the year.
- In a replay there is no lamp, no meter, no chips, no marks of keys still missing, no try pips, no mark of the last step, no name after "Hears", no warning.
- **The message** is what the app said then. Most of that is `practice.message`. But in play-along the sign says in the place of the state word how a step ended that did not come in time ("Early",
  "Late", "Missed", "Not heard"), and that place says "Replay" now. So the line says it: `hearOut` goes on being called in a replay, and `message` is
  `practice.message || (said ? outWord(said, replay.input) + '.' : '')`, with NEW `const outWord = (said, source) => SAID[said === 'miss' && source === 'mic' ? 'unheard' : said].word;`, by which
  `signWord` finds its word as well. "Late." stands there as long as the word stood in the sign, and nothing after a step in time. The line is the live region it always is, so whoever does not see the page
  hears it.
- **The clock** stands where the tempo stands (`.sg-tempo`), without the hidden word "Tempo ": "0:42 of 1:24", from `replay.at` and `replay.seconds`; from an hour on "1:02:09". Its short form is "0:42";
  " of 1:24" is then still there for whoever does not see the page (class `vh`). NEW pure function `clockText(at, seconds)` in view-sign.js, with both forms (`lengthText` of view-songs.js never says 0:00
  and is not the right one). Its place in the row is as wide as its widest form in this replay (both numbers as long as `seconds` is), so that nothing moves while it counts.
- **Where the row is too narrow** things give way in this order: the long clock for the short one; then the mark before the word; then the clock (that happens at 320 px of width only, in a paused
  replay with a day). The word is never cut: at 390 px there are 7 px to spare.
- **What decides that is measured**, as for all words of the sign, where the part is laid out: "Replay" joins `SIGN_WORDS`; the forms of the clock, written in eights ("8:88 of 8:88", "88:88 of 88:88",
  "8:88:88 of 8:88:88", and "8:88", "88:88", "8:88:88"), are measured beside `TEMPO_WIDEST`. The word with its day is not in that list, whose test allows a word 14 signs: it is measured by itself when
  `begun` or the Layout changes, and not at a step.
- On a sign of one line (740x360) the message shares the row as today; with a day and a message the clock takes its short form there.
- The group of the sign is called "What was heard" in a replay (`aria-label`, today "What the app hears"), and afterwards again what it was.

Measured, x + width; "day" is "Replay · 19 Dec":

| window | "Replay", clock | paused | day, playing | day, paused |
| --- | --- | --- | --- | --- |
| 320x568 | 8+130, long 163+149 | 8+154, short 262+50 | 8+209 no mark, short 262+50 | 8+263, no clock |
| 360x640 | 8+133, long 198+154 | 8+157, long | 8+246, short 301+51 | 8+240 no mark, short 301+51 |
| 390x844 | 8+136, long 223+159 | 8+160, long | 8+253, short 329+53 | 8+277, short 329+53 |
| 740x360 | 16+123, long 148+139 | 16+147, long 172+139 | 16+225, long 250+139 | 16+249, long 274+139 |
| 768x1024 | 16+153, long 568+184 | 16+177, long | 16+288, long | 16+312, long |

At 1024x768 and 1280x720 the long clock stands beside the day in every state. A replay of more than an hour has the short clock on phones held upright, and at 1024x768 and 1280x720 where it stands beside a
day. Pictures: `replay-390x844-light.png` and `-dark`, `replay-1024x768-dark.png`, `replay-earlier-390x844-light.png`, `-360x640-` and `-740x360-`, `replay-said-740x360-light.png` (a message in the one
line), `replay-along-late-390x844-light.png` ("Late." in the line).

### 1.3 The buttons (`view-sign.js`, `view-sign.css`, `view-glyphs.js`, task replay)

Five, in the block of the practice controls (`layout.controls`), in this order along the row or down the column, which is also their order in the document (`arrange`):

| button | element | on it | says to whoever does not see it | action |
| --- | --- | --- | --- | --- |
| Back | `.sg-back` (there) | mark `back` alone | "Back" | `{ type: 'back' }` |
| the big one | `.sg-main` (there) | playing, count-in: `pause` "Pause"; paused: `tri` "Continue"; over: `again` "Play again" | the same words | `{ type: 'main' }` |
| Forward | `.sg-forward` NEW | mark `forward` alone, NEW in `ICONS`: `'M16.8 3H21v18h-4.2zM3 3v18l12.4-9z'` | "Forward" | `{ type: 'forward' }` |
| Done | `.sg-done` NEW | "Done" | "Done" | `{ type: 'replay', open: false }` |
| Menu | `.sg-menu` (there) | mark `menu` alone | "Menu" | `{ type: 'menu', open: true }` |

- `mainButton({ practice, settings, replay })` says the big button's label, mark and key ('pause', 'continue', 'again'), always solid and never with Pause beside it.
- `.sg-pause` and the two answers to an offer (`.sg-answer`) are hidden in a replay, `.sg-forward` and `.sg-done` outside of one. Afterwards Back and Menu are again what they were (with their words where
  there is room for them), and so is the big button. The group is called "Replay controls" in a replay (`aria-label`, today "Practice controls").
- **The word on the big button** is set as those of practice are (`buttonPlans`, `letter`), but planned apart from them, for the button has another width here, and the words of practice must not become
  smaller for it: NEW `REPLAY_LABELS = { Pause: [['Pause']], Continue: [['Continue']], 'Play again': [['Play again'], ['Play', 'again']] }` beside `BUTTON_LABELS` and `ANSWER_LABELS`; a Map of its own for
  its three plans, reckoned with the width and height of the big button of a replay; `letter(node, facts, plans = bigPlans)`. The words are measured with the others, after them, and taken from what has been
  measured after them: that list is handed out in the order in which it was asked for. All three have their word or none, so that the button keeps its face from Pause to Continue; without the word the mark
  stands alone, as large as on a button that has nothing else (class `bare`). `aria-label` always.
- The word is there from about 120 px of width: at 932x430 (120 px, type of 25), 540x960, 600x960, 768x1024 (352, 37), 820x1180, 1024x768 (156, 25), 1100x800, 1180x820, 1280x720 (323, 32) and 1366x768,
  with 12 px and more free at either end. The mark is alone at 320x568, 360x640, 375x667, 390x844, 412x915, 430x932, 568x320, 667x375, 740x360 and 844x390.
- **Where they stand**: NEW pure function in view-sign.js, beside `countPlan`, in the coordinates of the Layout, so that `seat()` takes its rectangles as it takes the others. `MIN_CONTROL` (64 px) is an export of
  view-layout.js; it joins what view-sign.js imports from there already.

```js
/**
 * How the five buttons of a replay share the block of the practice controls: along the row, or down the column.
 * @param {import('./view-layout.js').Layout['controls']} controls
 * @returns {{ back: Rect, main: Rect, forward: Rect, done: Rect, menu: Rect | null }}  `menu` null where five buttons of 64 px have no room
 */
export function replaySeats({ y, h, direction, back, menu }) {
  const down = direction === 'column';
  const room = down ? h - 16 : menu.x + menu.w - back.x;
  const five = room >= 5 * MIN_CONTROL + 4 * 6;
  const n = five ? 4 : 3; // the gaps, and the buttons beside the big one
  const spare = room - (n + 1) * MIN_CONTROL;
  const gap = down ? clamp(Math.floor(spare / n), 6, 14) : clamp(Math.floor(spare / 6), 6, 16);
  const small = down
    ? clamp(Math.floor((room - n * gap) / (n + 1.5)), MIN_CONTROL, 76)
    : clamp(Math.floor((room - n * gap - 200) / n), MIN_CONTROL, back.h);
  // The word needs 70 px at 25 px of type; the big button gives them, as long as it keeps its 64.
  const done = down ? small : Math.max(small, Math.min(70, room - n * (small + gap) - MIN_CONTROL + small));
  const main = room - n * (small + gap) - (done - small);
  // Then one after the other from `down ? y + 8 : back.x`: in the row each as high as `back` and at its y, in the column as wide as `back` and at its x.
}
```

It gives (x,y wxh):

| window | Back | big one | Forward | Done | Menu |
| --- | --- | --- | --- | --- | --- |
| 320x568 | 8,500 64x64 | 80 82 | 170 64 | 242 70 | none |
| 360x640 | 8,571 64x64 | 78 64 | 148 64 | 218 64 | 288 64 |
| 390x844 | 8,765 64x73 | 81 76 | 166 64 | 239 70 | 318 64 |
| 568x320 | 458,8 102x64 | y 86, 70 high | y 170 | y 248 | none |
| 740x360 | 622,8 110x64 | y 78 | y 148 | y 218 | y 288 |
| 844x390 | 709,8 127x64 | y 85, 66 high | y 164 | y 241 | y 318 |
| 768x1024 | 16,938 80x80 | 112 352 | 480 80 | 576 80 | 672 80 |
| 1024x768 | 526,671 64x84 | 606 156 | 778 64 | 858 70 | 944 64 |
| 1280x720 | 541,627 84x84 | 641 323 | 980 84 | 1080 84 | 1180 84 |

- **Menu is left out where five of 64 px have no room**: in a row of less than 344 px (320x568), and in a column of a window less than 360 px high (568x320; also 480x320, 667x331, 740x300, 844x340). Done
  leads to where the menu is.
- "Done" is set as large as `layout.controls.label` where that fits with 5 px free at either side, else smaller: 22 px at 360, 25 px at 390, 28 px at 740x360, 31 px at 1280. It is read while nobody plays, so
  22 px will do (that is the least of the pages). Its word nearly fills it, so the ring of the focus would run through the letters; it runs along the edge instead:
  `.part-sign-controls .sg-done:focus-visible { outline-offset: -3px; border-color: transparent; }`.
- A bar is what `take.toBar` makes of it; the view knows nothing of bars here.

Pictures: those of 1.2, `replay-paused-932x430-light.png` (the word at 120 px), `replay-end-1024x768-light.png`, `replay-end-1280x720-light.png`, `replay-done-focus-390x844-light.png` (the ring).

### 1.4 Header, part, lyrics, count-in (task replay)

- `practice` is what it was then, so the header, the part, the words, the marks of the steps are drawn as in practice, without a line of code.
- Every section and every bar of the header can be tapped, whatever the mode was: `runs` in `drawPlace` is false in a replay. They send `{ type: 'section', index }` and `{ type: 'seek', step }` as today, and so
  do the part and the sheet. What was tapped need not have been played in this pass: then the app goes to the nearest moment that was. The view says nothing of it; what is shown is where the replay is.
- **Count-in**: `practice.state` is 'countin' exactly while the count-in of then is heard, and `practice.countIn` is not null exactly then (section 2); paused in it, the state is 'paused' and `countIn` null. So
  the block of the count, the header and the parts need no change. The state word stays "Replay".

### 1.5 The keyboards in a replay (`view-keys.js`, task fingers)

- They are an instrument only when `model.input.source === 'keys'` **and** there is no `model.replay`: without that the class `play` is off, and a tap plays nothing and sends nothing.
- When a replay opens while they were one, every finger that is still down is let go of, and the app hears of it: one `{ type: 'key', …, down: false }` for each key. No action is sent from inside an update, so
  this is done as `rehold` does it: which pointers are down is noted in the update, and they are released right after it (`Promise.resolve().then(…)`, not when the part has gone meanwhile), and said to the app
  although the keys are no instrument any more by then. (The app takes a key that comes up while a replay is open. With another input it stays as it is: they are let go of in silence.)
- What was heard then lights as it did: `heard(event)` is called with it. When the input of then is 'keys' the keys go down as well, as they do under a finger: the conditions on `screenKeys` in `heard` and
  `showDown` become "an instrument, or a replay of one".
- Marks, flags, wrong keys, held keys: as in practice, from `practice.verdict` of then.

### 1.6 The summary: "Hear it again" and "Recordings" (`view-pages.js`, `view-pages.css`, task pages)

`slots.counts` (`.sm-counts`) gets three slots, in this order: the numerals (the `.tally` of `countsHtml`), `hear` NEW, the sentences (`.sm-side`). `hear` is written by `put` at every `drawSummary`, outside
of the cache by `partFor`: its length and the number of recordings still change in the first seconds after a pass (the last chord is recorded for three seconds more, and the recording is written down). NEW
function `hearHtml(summary, layout)`: a `.alts` as on the start page, with one or two buttons of the shape `.btn.alt` (a name in bold, a line under it, a mark at the end):

| button | there when | name | under it | mark | sends |
| --- | --- | --- | --- | --- | --- |
| `data-id="replay"` | `summary.replay > 0` | "Hear it again" | `lengthWords(summary.replay)`: "1 min 24 s" | `listen` | `{ type: 'replay', open: true }` |
| `data-id="takes"` | `summary.takes > 0` | "Recordings" | "5 of this song" | `next` | `{ type: 'menu', open: true, at: 'takes' }` |

Neither there: no `.alts` at all. They are drawn as the other ways in are (paper with a thin edge), so they are less than the big button of the footer, which is filled.

- Two of them stand side by side everywhere. The marks are left out where two share less than a wide window: they show with one button alone, or where the page has two columns (from 1000 px of width) and is
  not low.
- Narrow windows (`pg-narrow`, under 600 px): under the numerals, 14 px of air, then the sentences. From 600 px of width in windows that are not low: in the first column under the numerals, at most 560 px wide,
  the sentences in the second column beside both. Low windows: in the left column, 8 px under the numerals.
- Seen without scrolling in every usual window (top–bottom; the first hardest spot is the first item of `.spots`, in brackets where it stands today):

| window | the buttons, each | top of the footer | first hardest spot |
| --- | --- | --- | --- |
| 320x568 | 318–404, 140x86 | 463 | 648 (548): under the edge as today |
| 360x640 | 203–270, 160x66 | 547 | 547 (421): it begins under the edge now; its heading, 462–493, is in sight |
| 390x664 | 212–278, 175x66 | 568 | 510–595 (430–515) |
| 390x844 | 213–279, 175x66 | 750 | 512–597 (431–517) |
| 740x360 | 181–247, 174x66 | 251 | 94–190, a column of its own (as today) |
| 844x390 | 193–259, 203x66 | 314 | 94–173, a column of its own (as today) |
| 768x1024 | 228–299, 189x71 | 924 | 362–476 (352–466) |
| 1024x768 | 240–306, 270x66 | 673 | 367–452 (318–404) |
| 1280x720 | 271–337, 276x66 | 626 | 397–483 (317–403) |

- `act` 'replay' and 'takes' in `onClick` send the two actions. The keys on the summary stay what they are (Space and the arrows to the right go on, those to the left play again): nobody gets into a replay by a
  key pressed for something else.

Pictures: `summary-390x844-light.png`, `summary-740x360-light.png`, `summary-1280x720-light.png`.

### 1.7 The menu: two rows at its top (`view-menu.js`, task pages)

`BLOCKS` begins with `hear` NEW, `songs`, `takes` NEW, `mode` …; the three are rows of one shape (`row()` of view-text.js in a section of class `mn-songs`), each 64 px high.

| block | there when | title | line under it | mark | sends |
| --- | --- | --- | --- | --- | --- |
| `hear` (`data-id="replay"`) | `menu.replay > 0` | "Hear what you played" | `lengthWords(menu.replay)`: "1 min 24 s" | `listen` | `{ type: 'replay', open: true }` |
| `takes` (`data-id="takes"`) | there is a chart, and `menu.takes.length > 0` or `menu.room.count > 0` | "Recordings" | `takesLine(menu)`: "5 of this song, the last one today at 18:42" | `next` | `{ type: 'menu', open: true, at: 'takes' }` |

- "Recordings" is there as soon as there is one, of whichever song: with none of this song the line says "None of this song yet, 12 of other songs", for that is the way to "Delete all" and to the empty list.
- Both rows are there over a replay as well, and what the first one does then is what it says: what was just played is heard from its beginning. Where that is what is being heard, it begins again; where a recording
  of the list is being heard, that one is closed first (section 2.4). The view sends the same action.
- In sight with both rows, where it opens (bottoms): what to do 501 and hands 613 at 390x844, hands 567 at 360x640, 616 at 1024x768, 613 at 1280x720, 565 at 320x568. So the first half of what the head of
  view-menu.js promises holds with both rows (what to do and the hands from 620 px of height). The second half (Show, Note names and the tempo) holds where nothing has been recorded: section 5.

Picture: `menu-390x844-light.png`.

### 1.8 The menu: two switches, and what it says of recording (`view-menu.js`, `view-text.js`, task pages)

- `toggle(key, on, title, sub, cannot)` moves from view-menu.js to view-text.js and is exported there with its JSDoc, for the sound check needs the same switch. `BOOLEANS` of view-menu.js gets 'fingers' and
  'replay'.
- **Finger numbers**, in the block Notes after "Chord names" and, where there is one, "Lyrics". The numbers are on the keyboard, and on the sheet where the notes leave them room (`layout.score.finger`, 1.15). In
  most windows of a phone sheet music leaves no keyboard, and then nothing would be seen of a switch that says "On". So the switch says it; it can be pressed all the same:

```js
// The numbers stand on the keyboard, and on the sheet where the notes leave them room. Where neither is there the switch says why nothing is
// seen of them.
function fingersSwitch(on, layout) {
  const seen = layout.panels.length > 0 || Boolean(layout.score && layout.score.finger);
  const about = '1 is the thumb, 5 the little finger. A suggestion: yours may be better.';
  return toggle('fingers', on, 'Finger numbers', on && !seen ? 'There is no room for them here.' : about);
}
```

- **Record what I play**, in the block Listening after "Accept other octaves": `toggle('replay', replay, 'Record what I play', RECORDED[model.recording].why)`. It changes at once; the recordings that are there
  stay (section 2).
- **This device** (`aboutBlock`): its first sentences are `RECORDED[model.recording].about` instead of "Your playing is analysed on this device. Nothing is recorded and nothing is sent anywhere."
- **The microphone** among the inputs (`inputWords(way, input, recording)`, one argument more): where it is not running its line is `RECORDED[recording].mic` instead of `INPUT_ABOUT.mic`.

`RECORDED` is in words.js (section 2): every sentence about recording, for the three things that can be so: `model.recording` is 'device', 'page' or 'off'. Whether something is recorded and where it stays is
written in no other place of view-pages.js and view-menu.js.

Pictures: `menu-fingers-no-room-360x640-light.png`; the switch of the recordings is some three windows down (2.6 to 6.4 of them), so somebody who comes back is told of it once (1.17).

### 1.9 The start page and the trouble page (`view-pages.js`, task pages)

- `PRIVATE` and `PRIVATE_SHORT` go. `leadPlan` takes `RECORDED[model.recording].long` where it took the first and `.short` where it took the second, and gives with the plan which of its notes is that one, so
  that `noteHtml` (mark `mic`) and `drawStart` (what comes first behind the other ways in) need not compare texts. Everything else of `leadPlan` stays: which of the two stands where follows from the room, and what
  goes last is still what becomes of the sound.
- The card of the microphone among the other ways in (`waysCards`, `waysHeight`, `waysHtml`, on the start page and on the trouble page) says `RECORDED[recording].mic` for its sentence.
- Somebody who comes back and whose input is not the microphone reads nothing of it on the start page, as today. What has changed since their last visit they are told once, by a passing notice, when there is
  something to hear (1.17); the switch is in the menu.

Where it stands with the switch on and a browser that keeps things (y of the paragraph with the short sentence): 390x844 306–380 (the last other way ends at 735, footer 750), 360x640 282–381, 740x360 149–216,
1024x768 331–405, 1280x720 327–376, 390x664 287–361, 320x568 271–318 (alone). The long one stands at 768x1024 (377–459) and wherever `leadPlan` finds the room. Picture: `start-390x844-light.png`.

### 1.10 The sound check (`view-pages.js`, `view-pages.css`, task pages)

The switch itself stands there, for this page comes before the first note is ever recorded. NEW slot `rec` (class `sc-rec`): one switch in the shape of the menu,
`toggle('replay', settings.replay, 'Record what I play', sentence)`, with `RECORDED[recording].long` for the sentence where the window is 600 px wide or more, has one column and is not low (768x1024), else
`RECORDED[recording].short`. Under the bold name it says what the page says today at its foot, so the sentence at the end of `.sc-mic` ("Nothing is recorded and nothing is sent anywhere.") goes. The heading
"Microphone" (`vh`), the state and the list of microphones stay.

- **Where it stands**: right after what is said under the level (`.sc-play`: the level, its zones, the line `note`), and before the choice of the names. That choice (`picks`) leaves `.sc-play` for it and becomes
  a block of its own, `.sc` having these in this order: `.sc-play`, `.sc-rec`, `.st-picks`, `.sc-report`, `.sc-mic`. So whoever reads down from the keyboard comes by it, on a phone in most windows without
  scrolling.
- **The keyboard makes room for it.** `checkPlan(layout, lines, found, pick, noted, rec)` gets one more argument: `rec`, 16 px and the height of the switch, reckoned from the lines of its sentence
  (`linesOf`, as `foundHeight` reckons its own); 0 in low windows and with two columns, and then everything is as today. While the check runs, instead of the three lines from `const all` to `const under`:

```js
  const read = noted ? 86 + Math.ceil(noted * layout.page.text * 1.3) : 130;
  if (rec) {
    // The switch in sight under the level, and the choice of the names as well where the keyboard stays large.
    const most = [read + rec + (pick ? pick + 16 : 0), read + rec].find((under, at) => room - under >= (at ? 140 : 200));
    if (most) return { said, board: room - most };
  } else if (pick && !low && room - 130 - (pick + 10) >= 200) {
    return { said, board: room - 130 - (pick + 10) };
  }
  const under = noted ? read : room < 380 ? 70 : 130;
```

- **Two columns** (`pg-cols2`): the switch in the left one, under the level, and the microphone under it; the findings keep the right one for themselves, for those of a noisy room are long. When it is over
  (`pg-done`): the findings on the left, on the right the microphone and the switch under it. In one column, over: the findings, the switch, the microphone. In the sketch:

```css
.part-pages.pg-cols2:not(.pg-done) .sc { grid-template-rows: auto auto 1fr; }
.part-pages.pg-cols2:not(.pg-done) .sc-mic { grid-column: 1; grid-row: 3; }
.part-pages.pg-cols2 .sc-rec { grid-column: 1; grid-row: 2; align-self: start; }
.part-pages.pg-cols2 .sc-report { grid-column: 2; grid-row: 1 / span 3; }
.part-pages.pg-done .sc-rec { order: 2; }
.part-pages.pg-done .sc-mic { order: 3; }
.part-pages.pg-done.pg-cols2 .sc-report { grid-column: 1; grid-row: 1 / span 2; }
.part-pages.pg-done.pg-cols2 .sc-mic { grid-column: 2; grid-row: 1; }
.part-pages.pg-done.pg-cols2 .sc-rec { grid-column: 2; grid-row: 2; align-self: start; }
```

- The rules of `.mn-row`, `.mn-t`, `.mn-state` and of a switch that is on, today under `.part-menu`, hold under `.part-pages` too (one rule, two selectors). `onClick` of the pages sends a boolean for
  `data-set="replay"` (it sends strings today).

While the first key is asked for (top–bottom of the switch; in brackets the choice of the names where it stands under it):

| window | the keyboard's room | the switch | the footer begins at |
| --- | --- | --- | --- |
| 390x844 | 266 | 551–637 (653–703) | 750 |
| 412x915 | 279 | 565–651 (667–718) | 804 |
| 390x664, 375x667 | 192, 194 | 476–562, 478–564 | 571, 574 |
| 360x640 | 148 | 432–518 | 546 |
| 320x568 | 214 | 522–623: under the edge | 461 |
| 740x360, 844x390 | 156, 186 | 323–387, 353–417: under the edge | 284, 314 |
| 768x1024 | 390 | 636–729 (long sentence) | 924 |
| 1024x768 | 317 | 574–660 | 673 |
| 1280x720 | 299 | 530–597 | 613 |

With the chord, in a noisy room and with both it is whole in sight in the same windows, but for 360x640 in a noisy room (its first 9 px, with the chord 35); the keyboard gives way for it to 140 px at the
least. Where the chord was not heard, 56 px of it are in sight at 360x640 and 390x844, all of it in the others. When the check is over it comes after the findings: whole in sight with two columns and at 412x915, nearly
so at 390x844 (83 px of 86), partly at 768x1024 (61 of 93), under the edge on smaller phones. What is out of sight is the next thing one scrolls to, and the start page has said the sentence in sight before,
in every window (1.9).

What gives way for it: the choice of the names, in sight today on every phone held upright from 640 px of height, begins under the edge in those lower than about 800 px (13 px of it are seen at 360x640). The
start page, which comes right before, has it in sight in every window, and it stands in the menu. And the line of the microphone's state is under the edge at 1024x768 and 1280x720 while the check runs (today only in
a noisy room); that it starts or comes back is said over the keyboard, and what else goes wrong with it by the trouble page.

Pictures: `soundcheck-390x844-light.png`, `soundcheck-360x640-light.png`, `soundcheck-1024x768-light.png`, `soundcheck-noisy-390x664-light.png`, `soundcheck-noisy-1024x768-light.png`.

### 1.11 The sheet "Recordings" (`view-takes.js` NEW, `view-takes.css` NEW, `view-list.js` NEW, `view-songs.js`, task recordings)

`model.menu.at` is 'takes'. The third sheet of the view, beside the menu and the songs: `makeSheet('part-songs part-takes ', 'Recordings')`, after the songs in the document. It takes all rules of the menu and of the
songs; `view-takes.css` has only what is its own, every selector under `.part-takes`.

**One list, written once.** Both sheets are lists whose items are edited in place. What they share moves out of view-songs.js into `view-list.js`, and is not copied: writing only the items that have changed, keeping the
order without moving the one that has the focus, the place on the screen of what is being read or edited when something above it comes or goes, revealing what is edited, editing with its steps (edit, save, cancel, ask,
keep, forget), Enter and Escape in it, the focus afterwards, no keyboard over the page after a touch; and `sheetBand(name, layout)`, which says how large the heading of a sheet is and which of its two ways out have room
for their word. Where exactly the cut goes is the builder's affair, with these conditions:

- `createSongs(root, { onAction, onTurn })`, `createDrop`, `lengthText`, `songLine`, `keptLine`, `bandWords(layout)` stay exports of view-songs.js, and what the songs look like and do does not change by one px or one word but
  for 1.12. `tests/view-songs.test.mjs` passes unchanged, but for its test of the sources: view-list.js among the imports and among the files that write classes.
- `.mn-busy` stays in view-songs.js (a test of the pages looks for it there). view-list.js has no timer, no `window` and no `document`, as view-songs.js has none.
- An item is one `li` with `data-song` or `data-take`; `sn-edited` is on that `li` (the tests of the songs read both there). In it stands a block `.sn-item` NEW that has the grid of the item, and the frame while it is edited (today the `li` has both itself);
  before the block a recording that is the first of its day has the day as a heading: `<h3 class="mn-h tk-day">`. The heading is written apart from the block, so that it stays right while the item is edited or the recording
  before it is deleted. What is revealed and what keeps its place on the screen is the block.
- One flat `ul` for all days, so that the list is one list for whoever hears it: "Recordings, 5 items".

`createTakesSheet(root, { onAction, onTurn })` returns `{ update(state), destroy() }`, as `createSongs`. (`createTakes` is a function of take.js that has nothing to do with it.) From the top down:

| what | words | there when |
| --- | --- | --- |
| the band | "Recordings", Menu (`{ type: 'menu', open: true, at: 'menu' }`), Close (`{ type: 'menu', open: false }`): `sheetHtml('Recordings', …, true)` | always |
| the song | `model.song.title`, bold | always |
| a note | `menu.takesNote` | it is not '' |
| the list | below | there are recordings |
| a passing notice of the app | `model.notice.text`, in the place `sheetHtml` has for it (it is said by itself, as in the songs) | there is one |
| nothing yet | "Play a few bars of this song, and you can hear them again from here." With `model.recording` 'off': "Recording is switched off: “Record what I play” in the menu, under Listening, switches it on." | the list is empty |
| room | "12 recordings of 3 songs, 86 of 500 MB" | `room.count > 0` |
| "Delete all of this song" | a button over the whole width | one of the list has `kept` |
| "Delete all" | the same, under it | `room.count` is more than there are with `kept` in the list: other songs have some |
| where they are | "Recordings are kept in this browser on this device and sent nowhere. They go when its data is cleared." | `room.count > 0` |

**The band.** "Recordings" is longer than "Songs": `size = min(page.head, floor(room / labelEm(name)))` with `room = menu.w - min(page.pad, 24) - 12 - 2 * 64`, and the words 'none', 'close' or 'both' from what is left, as
`bandWords` reckons it today (for the songs it comes out as today in every window). `sheetHtml` is another builder's and stays as it is: the size is written on the heading it has made, `.mn-title`, as `--fs`, whenever the Layout is another one.
Sizes: 26 px at 320, 32 at 360, 37 at 390, else as large as the other headings (41 of 46 at 768x1024). The words stand beside the marks only
at 1280x720 (Close) and 568x320 (both).

**The days**: `dayTitle(take.at, menu.now)`: "Today", "Yesterday", "Saturday 19 December", with the year where it is another one: "Tuesday 30 December 2025". Newest first, as the Model has them. The year is a label of its own in
a row that may wrap, so that a long day takes a second line and nothing is cut.

**A recording** is `row()` with `data-act="take"`, `data-id="take-<id>"`, and Edit beside it (`.sn-edit`, `aria-label` "Edit " and its title). Pressed it sends `{ type: 'replay', open: true, id }`.

- Before its title, in the line of the title, the mark `listen` (`.tk-mark`, as large as the letters, not said): that a press on the row plays it is not to be guessed. It takes no line and no width from what is under it.
- Its title: the name, or, where it has none, `timeWords(at)` and the stretch: "18:42 · Part A 2". Written with `textHtml` in a `.sn-title` with `dir="auto"`, two lines at the most.
- The line under it, facts with dots between them, in this order: for one with a name the time and the stretch ("20:11 · The Entertainer"); `lengthWords(seconds)`; "right hand" or "left hand", nothing for both; "70% tempo",
  only where `mode` is 'along' and `tempo` is not 1 (in Follow the song waits, and there is no tempo); how it went; "until this page is closed" where `kept` is false. No fact is broken: its spaces are no-break spaces.
  At 390 px that makes one or two lines.
- **How it went**: "46 of 52 confirmed" where `rounds > 0`, with the numbers the summary gave. A pass that was broken off has `rounds` 0, and its `steps` are those of the whole stretch: "12 of 52" would make a good beginning
  read like a bad pass. It says "12 confirmed" and, as a fact of its own, "not to the end".
- While `menu.reading` is its id the line says "Reading the recording." and the mark `ring` stands where `listen` stood. The same is said once in the live region of the sheet (`role="status"`, the only one view-takes.js
  writes itself; that of the notice comes with `sheetHtml`). Any other recording can be chosen meanwhile, and everything else be done.

**Edit** opens the item in place, one at a time in the whole sheet (an item, or the question at the foot):

- With `kept`: its own line in bold ("18:42 · Part A 2", so that one sees which it is, and what is left when it has no name), the field "Name" (`maxlength` MAX_TITLE of words.js, the name it has, no words in an empty one), under it
  "With a name it stays until you delete it.", and "Save", "Cancel", "Delete". Save sends `{ type: 'rename-take', id, name }` where the name is another than before; an empty field may be saved, and takes the name away.
- Without `kept`: its line, "It stays only until this page is closed.", "Delete" and "Cancel": a name would promise what cannot be kept.
- Delete asks once more, in its place: "Delete this recording?" and "It cannot be brought back." (without `kept`: "It would stay only until this page is closed."), then "Delete" and "Keep". Delete sends
  `{ type: 'forget-take', id }`. The question is read with both buttons (`aria-describedby`), as with the songs.
- Enter in the field saves; Escape goes one step back and does not close the sheet.

**The foot.** `roomLine(room)`, a pure export of view-takes.js: "1 recording, 2 of 500 MB"; "5 recordings of 1 song, 31 of 500 MB"; "12 recordings of 3 songs, 86 of 500 MB". MB are 1,000,000 bytes, rounded, 1 at the least;
" of 500" is left out where `limit` is not more than `bytes`. A press on one of the two buttons puts the question in the place of both, with the focus on Keep:

- "Delete all 5 recordings of this song?" (one: "Delete the one recording of this song?"), and where one of them has a name "Those with a name go too.": "Delete" and "Keep"; `{ type: 'forget-takes', all: false }`.
- "Delete all 12 recordings of 3 songs? Those with a name go too.": the same; `{ type: 'forget-takes', all: true }`.

The two buttons stand under one another: "Delete all of this song" is too wide for half of the sheet at 360 and 390 px.

**Back from a replay.** The sheet is made anew when it opens. view-takes.js remembers the id it has sent with 'replay' last; at the next opening that recording is brought into sight, and the attribute `data-focus-first`, which
the view gives the focus of somebody who works by keyboard, moves from Close to its button. A second opening after that begins at the top again.

**In view.js** four places belong to this task. They are written here word for word, for the rest of the file is another builder's (section 3); joined with what he changes they gave no conflict:

```js
import { createTakesSheet } from './view-takes.js';                    // 1. after the import of view-songs.js

  const sheets = {                                                     // 2. instead of the one line of today
    menu: makeSheet('', 'Menu'), songs: makeSheet('part-songs ', 'Songs'), takes: makeSheet('part-songs part-takes ', 'Recordings'),
  };

    takes: createTakesSheet(sheets.takes, {                            // 3. in `parts`, after `songs`
      onAction: send,
      onTurn() {
        change = changed();
      },
    }),

      const led = ['songs', 'takes'].find((name) => from === sheets[name]);   // 4. in showMenu, instead of `const start = …`:
      const start = led ? `[data-id="${led}"]` : '[data-focus-first]';        // the row that led to the sheet gets the focus back
```

Measured: a row is 64 to 105 px high at 390x844, up to 125 at 360x640 and 136 at 768x1024 (three lines under a long name), Edit 64 to 74 px wide. Five recordings of four days fill 138–675 at 390x844, 137–732 at 360x640, 139–657
at 1024x768, 138–614 at 1280x720; nothing is cut, at 320x568 neither. Pictures: `takes-390x844-light.png`, `takes-360x640-light.png` and `-dark`, `takes-1280x720-light.png`, `takes-edit-390x844-light.png`, `takes-reading-…`,
`takes-note-…` (one that is not kept, and why), `takes-empty-…`.

### 1.12 Songs: the question (`view-songs.js`, task recordings)

In `editHtml`, after the reason and before the buttons, where `song.takes > 0`: "Its 5 recordings go too."; with one: "Its recording goes too." So: "Delete this song? The copy in this browser may be the only one you have. Its 5
recordings go too." It is in the paragraph that is read with both buttons.

### 1.13 Finger numbers on the keys (`view-keys.js`, `view-keys.css`, `view-data.js`, task fingers)

`chart.steps[i].notes[j].finger` has the number: 1 to 5, 0 for none. `view-data.js` hands it on: HandView gets NEW `fingers: number[]`, in the order of its `keys`; StepView gets NEW `holdFingers: Record<number, number>`, for every key in `holds` the finger it was struck with.
`keyMarks({ step, next, verdict, … })` gives its marks NEW `finger` (number; 0 or nothing where there is none). The boards of the pages (`view-board.js`) have steps without `fingers`: read `fingers?.[i]`; they stay without numbers.

With `settings.fingers` on and a finger from 1 to 5, a mark that shows the hand's shape today has the number in it:

| mark | the shape | the number |
| --- | --- | --- |
| to strike (`strike`) | solid, with a line of 1 px of the key's edge round it | in the colour of the hand |
| not heard, when the app was not sure (`miss`) | its outline dashed | in `--hand-ink` |
| the next step (`next`) | its outline in the hand's colour, filled with the colour of the key | in the ink of the key (`--ko`) |
| still held (`hold`) | hollow, as today | in the ink |
| heard (`ok`), wrong (`wrong`), the hand that is not practised (`context`) | tick, cross, mark as today | none |

In a pause the marks of the keys stay as today, and so do the numbers. With the switch off, or with finger 0, every mark is what it is today to the px.

**Sizes**, worked out where the keyboard is built (`buildPanel`; `keyW`, `black`, `zone`, `markW`, `markAtW`, `markB`, `markAtB`, `lettersW` are there), so that nothing changes its size from step to step:

    least  = window at least 600 px wide and 600 px high ? 14 : 11           // the numeral itself, px
    room   = min(keyW - 1, zone - (lettersW ? LABEL.cap + 6 : 1.5))
    numW   = clamp(floor(min(0.62 * keyW, room - 4)), least, 18)             // on a white key
    figW   = max(markW, min(room, numW + (numW >= 14 ? 8 : 5)))              // the shape round it
    figAtW = lettersW ? figW / 2 + 2 : max(figW / 2 + 1, min(markAtW, zone - figW / 2 - 0.5))   // its middle, above the front edge
    numB   = clamp(floor(min(numW, 0.9 * black.w)), least, 18)               // on a black key
    figB   = max(markB, min(keyW - 1, numB + (numB >= 14 ? 6 : 4)))          // may be wider than the key
    figAtB = max(markAtB, figB / 2 + 1.5)

The font is the plain one (`--font-plain`, 700), at numeral / 0.716. The caps of the computer keyboard stand over the larger of the two shapes (`max(markAt + mark / 2, figAt + fig / 2)`, for white and for black keys, and the test whether black keys can have caps goes by the same), so that they stand in one place at every step.
The keyboards are built anew when the switch changes, as they are when caps come or go.

Measured in the page (sketch, The Entertainer, both hands, letters and Do Re Mi, with and without the caps; the numerals between their highest and lowest ink):

| window | numerals on keys | shapes | keys (white, black) |
| --- | --- | --- | --- |
| 320x568, 360x640, 390x844 | 11 to 12 | 12.5 to 16 | 15.1 to 18.9, 8.2 to 10.4 |
| 740x360, 844x390 | 11 to 12 | 13.3 to 16 | 15.9 to 18.1, 8.7 to 9.9 |
| 768x1024 | 14 to 19 | 18.8 to 26 | 29.2 to 38, 16.3 to 21.5 |
| 1024x768 | 14 to 16 | 20 to 23 | 26.4, 14.8 |
| 1280x720 | 16 to 19 | 22 to 26 | 33, 18.5 |

No shape covers another one, a tick, a cross, a name or a cap in any of them. A number has a contrast of 4.6 to 1 at least with its shape (the left hand in the dark; the right hand 11.7 and more), the outline of the next step 3.1 to 1 at least with its key, and in forced colours the same: the block of the keyboard keeps its colours there (`style.css`, `forced-color-adjust: none`), so nothing has to be added for them.

### 1.14 Finger numbers on the flags, and in words (`view-keys.js`, `view-keys.css`, task fingers)

The flag of a key to strike (`strike`) has its number too: in the shape of the hand, ink with the number in the colour of the ground, over the beginning of the name, on the upper left corner of the block (`<span class="ffn" aria-hidden="true">` in `FLAG_HTML`). The verdict (tick, question mark) keeps its place at the upper right; a flag that has one has no number: the key says it still.

It lies on no letter, no name becomes smaller, and no flag moves for it:

- `planFlags` gets one more input, `numeral` (the larger of `numW` and `numB` of that keyboard; 0 with the switch off), and gives its `strike` flags `finger` NEW and `number` NEW: `{ box, numeral, top } | null`, px.
- `clear(size) = FLAG.border + (FLAG.padY + NAME_HEIGHT - CAP_HEIGHT) * size - 1`: from the top of a block down to a px over its capitals. There the lower edge of the shape is: `top = clear(size) - box` from the top edge of the block, `left` -2 px.
- `room = floor(min(FLAG.badge + clear(layout.flag.single), and for every flag of the row to strike, heard or not heard: panel.flags.h - stand - height + clear(size)))`; `numeral = min(18, floor(0.75 * (room - 4)))`; `box = ceil(numeral / 0.75) + 4`, the ring of 2 px in the colour of the ground included.
- If that numeral would be smaller than the one on the keys, no flag of the row has a number. So all flags of a row have one or none has, and in one Layout they are as good as always of one size.

Measured: 14 to 15 px in a shape of 23 px at 320x568, 360x640, 740x360 and 844x390; 18 to 19 px in one of 28 px at 390x844 and from 768x1024 up. Pixels of the names under them: none, in nine windows, letters and Do Re Mi, with flats and with sharps, one to eight keys (`tools/measure-flag-ink.mjs`, beside `final/`). Under a sheet of music in a large
window the flags are small (names of 54 to 69 px): there most of them have none, and the numbers on the keys are larger than they could be. On phones there are no flags under a sheet, as today.

The number stands outside of the block of its flag (`.fb`), and covers no other one there: the test of the page that looks for what is covered (`findFaults`) finds nothing with it, in the five windows at every third step of the song, and needs
no change.

The words for people who do not see it: `flagLabel` says the finger after the name for `strike` and `miss`: "Right hand: E flat, finger 2", "Right hand: E flat, finger 2, not heard", "Left hand: C, finger 5, 3 times". With the switch off as today. (Section 6 says why not "E flat 2".)

Pictures: `fingers-390x844-light.png`, `fingers-390x844-dark.png`, `fingers-1280x720-light.png`, `fingers-solfege-33-1024x768-light.png`, `fingers-unsure-390x844-light.png`.

### 1.15 Finger numbers on the sheet (`music-glyphs.js`, `engraving.js`, `score-layout.js`, `view-score.js`, `view-score.css`, `view-layout.js`, task sheet)

This part has not been sketched; what has been measured for it, with the engraving of version 1.3, is the room it takes (`final/tools/measure-sheet.mjs`). The contract says what must hold; this section adds what the other parts have to rely on, the rule for what is left out, and what gives way.

**How the switch reaches the sheet.** `layoutFor(width, height, facts)` gets one more fact, `fingers?: boolean` ("whether the sheet has the numbers of the fingers (false)"). view.js gives it (task replay writes the line, see section 3). In a replay the switch is that of the present, as all that is said of how things look. `scoreFor` learns NEW `fingers` among its options, and to make the sheet of one arrangement alone (so many lines, so many bars in a line); `sheetUnder` weighs as today, without numbers, and asks for the one it has chosen once more with them. The ScoreLayout gets NEW `finger: number`,
the height of a numeral in px, 0 where the sheet has none. view-score.js goes by `layout.score.finger` and by nothing else. `scoreFacts(chart)` and `prepareFacts(chart)` keep their signatures and say in one answer what rows need without and with numbers, so score-load.js and view-opening.js stay untouched; the sheet on the start page has no numbers.
With the switch off the sheet is what it is today, to the px.

**Where the numbers come from.** `notation.js` is not touched: its notes do not know their finger. The finger of a head is that of `chart.steps[step].notes` with the same key; a note that is tied to an earlier one is not struck and has none. What engraving.js works out once for a measure (what goes up and down) is kept with and without numbers, not worked out anew at every turn of a page.

**What is drawn.** The figures 1 to 5 of Bravura (`fingering1` to `fingering5`, U+ED11 to U+ED15; `fingering0` as well, so that the set is whole) in `GLYPHS`. As they are made they are only 1.02 to 1.05 spaces high, so they are set larger: 1.4 spaces, and 9 px at least (at 4.5 px to a space that is 2 spaces). NEW `role: 'finger'` of Item, with `step`, `midi`, `at` and `end` of its
head: by these the parts of view-score.js that dress what is played, put the step into its block and stretch the block do the same for it. The hand that is not practised has none, and that comes by itself: its notes are in `chart.context` and in no step. The rest as the contract says: over the staff for the right hand, under it for the left, outside of heads, stems, beams, dots and ties, centred on the head, a chord's one over the other in the order of its keys, touching nothing. (The page has no rules of its own for printing: they print as their heads do.)

**What is left out**, the same in every window and in every place of the song:

1. of a chord of three keys or more the inner ones;
2. where a hand strikes the same shape again in the same bar: the same keys with the same fingers as at its step before, or two keys and more at the same distances with the same fingers;
3. of an octave, or a chord that is as wide or wider, whose outer keys 1 and 5 strike: that goes without saying.

For The Entertainer that leaves 1,310 of 2,581 numbers. The keyboard says all of them, where there is one.

**What gives way.** The numbers take 3 to 7 spaces more for a row (The Entertainer: 24.1 spaces for two staves, 30.7 with numbers by the rule, 34.0 with all of them). Left to the weighing of today, keyboards would go for that, or a line of the sheet: at 390x844 both keyboards, which say the fingers of every key; at 320x568, 360x640 and 1440x900 one of two lines. So it is not left to it:

- the arrangement is that without numbers: the same keyboards with or without flags, the same rectangle for the sheet, the same number of lines and of bars in a line;
- in it the notes become smaller by what the numbers take, but only so far (DECIDED by the coordinator, section 7, 5): where the page has a keyboard for every hand that is practised, which says each finger already, the sheet has numbers only if the notes keep
  **8 px** to a space with them; where it has none, and the sheet is the only place that can say them, down to **6 px** to a space. Where that would not do, the sheet has no numbers in that window with that song (`finger` 0) and is the one of today, to the px. So on a phone held
  upright with its keyboards the notes stay as large as they are. The two sizes are constants of score-layout.js with a comment that says why.

What numbers make of the notes where the sheet has them, px to a space (three songs; the measure takes each number to stand outside of everything its width meets; by the rule above the windows whose right column is under 8 px keep the sheet of today where they have keyboards):

| window | today | with numbers |
| --- | --- | --- |
| 320x568 | 6.8 to 7.9 | 5.3 to 6.5 (18 to 22 % less) |
| 360x640 | 8.2 to 9.5 | 6.4 to 7.9 (17 to 22 % less) |
| 390x844 | 9.7 to 10.3 | 7.4 to 8.4 (17 to 24 % less) |
| 740x360 | 8.5 to 9.8 | 7.6 to 8.4 (7 to 17 % less) |
| 844x390 | 9.8 to 10.9 | 8.5 to 9.4 (9 to 17 % less) |
| 768x1024 | 10.0 to 10.2 | 7.4 to 8.8 (14 to 26 % less) |
| 1024x768 | 9.5 to 10.0 | 8.3 to 8.4 (13 to 17 % less) |
| 1280x720 | 11.6 to 13.1 | 9.6 to 11.8 (10 to 17 % less) |

Whoever builds it may find less: a number that has room beside a stem or under a beam, a row whose highest chord has its number already. Section 7 asks whether that price is right.

### 1.16 Finger numbers in the part by names

Nothing is built (contract: propose only). At no size is there room for them without making a name smaller: on phones the names of the strip have their least size, 25 px, already (`MIN_TEXT`), and stand so close that a sixteenth is as wide as its name.

### 1.17 The passing notices

Nothing to build on the page: the place of `model.notice` is there. When each is set and what it says is in section 2:

- once on a device: what the small numbers are;
- once on a device, for somebody who has been here before this version: that what they play is recorded now, and where that is switched off. Whoever comes for the first time has read it on the start page and, with
  the microphone, met the switch on the sound check;
- that a new recording is not kept, because only those with a name are left;
- that a recording cannot be heard; that a name or a deletion could not be written down.

### 1.18 For people who do not see the page

| what | how it is told | part |
| --- | --- | --- |
| a replay is on | the region and `document.title`: "Replay" (1.1); the word of the sign (1.2); its groups "What was heard" and "Replay controls" (1.2, 1.3) | view.js, view-sign.js |
| how far it is | the clock; the words " of 1:24" are there for those who hear the page where only "0:42" is seen (1.2). It does not speak by itself | view-sign.js |
| what the app said then | the message line, the live region of practice, as while playing; in play-along "Early.", "Late.", "Missed." and "Not heard." as well (1.2) | view-sign.js |
| the buttons of a replay | "Back", "Pause" / "Continue" / "Play again", "Forward", "Done", "Menu" (1.3) | view-sign.js |
| the finger of a key that is due | in the label of its flag, after the name (1.14) | view-keys.js |
| something to hear, recordings | names and second lines of the buttons and rows, read as one (1.6, 1.7) | view-pages.js, view-menu.js |
| a switch and its state | `role="switch"`, `aria-checked`, "On" / "Off" (1.8, 1.10) | view-text.js |
| the days of the list | headings of the third level (1.11) | view-takes.js |
| which one Edit is for | "Edit 18:42 · Part A 2" (1.11) | view-takes.js |
| a recording is being read | "Reading the recording." in the status region of the sheet, once (1.11) | view-takes.js |
| a question before something is deleted | read with both of its buttons, the focus on the one that changes nothing (1.11, 1.12) | view-takes.js, view-songs.js |
| what cannot be kept, what is new | `takesNote` is text of the sheet; notices are said by the region that says notices today | view-takes.js; nothing |

Where a phone shows sheet music there is no keyboard with flags, and with it no text of the step, today as well. That stays so (section 8).

## 2. What the controller adds

Beyond `recordings.md`, "The controller", the page needs five things: `Model.recording`, `Menu.reading`, `Menu.now`, `room.songs`, and one entry of the store, `recordingNoted`; they are marked NEW here, the rest is that
contract in the words of model.js. There is no new setting (`replay` and `fingers` are there).

### 2.1 `model.js`, to be pasted

In `Model`, after `replay`:

```js
 * @property {'device' | 'page' | 'off'} recording  what becomes of what is played from now on. 'device': it is recorded and kept in
 *   this browser, on this device. 'page': it is recorded and gone when the page is closed, because this browser keeps nothing, or
 *   has no room for new ones. 'off': it is not recorded, exactly while `settings.replay` is false. As long as it is not known whether
 *   the browser keeps anything: 'device'
```

(NEW. In app.js: `!settings.replay ? 'off' : !recordings || recordings.keeps === false || noRoom ? 'page' : 'device'`, `recordings` being the store of recordings.js, and `noRoom` as in 2.4. `keeps` alone will not do: it stays true where the
box is only full.)

In `Settings`, instead of the line of today:

```js
 * @property {boolean} replay  what is played is recorded, so that it can be heard again (on at first). Off: nothing is, not in
 *   memory either. What has been saved stays until it is deleted
```

`Replay`, whole:

```js
/**
 * What was played is being heard again. The Model is then that of the practice screen as it was: `practice` says what it said, but
 * for its `state`, which is that of the replay: 'playing', 'countin' while the count-in of then is heard, 'paused' or 'finished'.
 * `countIn` is not null exactly in 'countin', here as well. `settings` has the `mode`, the `tempo` and the `loop` of then; for a
 * recording of the list the `hands` and the `transpose` too, with the `chart`, the `song.keyName` and the sections of the menu that
 * go with them. The current section of the menu is the one that is heard. All the rest is of the present, `input` too.
 *
 * What the state otherwise promises of `practice` is promised of then: in a replay that is paused, or over, `step` is still the one
 * that was waited for, and `verdict` what was made of it. `step` is behind the last of the chart where the stretch had been played
 * to its end.
 *
 * @typedef {object} Replay
 * @property {number} at  whole seconds from its beginning. The waits are left out
 * @property {number} seconds  how long it is, in whole seconds, one at least
 * @property {'mic' | 'midi' | 'keys'} input  what it was played on
 * @property {string} id  which recording of the list is heard; '' for the pass just played
 * @property {number} begun  when that one was begun, milliseconds since 1970; 0 for the pass just played
 */
```

In `SummaryView`, after `replay`:

```js
 * @property {number} takes  how many recordings there are of this song, that of this very pass included; 0 where there is no other
```

`Menu`: its first line becomes "What the sheet over the page shows: the menu, the songs, or the recordings."; `at` and what is new:

```js
 * @property {'menu' | 'songs' | 'takes'} at  which of the three is open
 * @property {TakeEntry[]} takes  what has been recorded of the song on the stand, the newest first, those included that last only
 *   until the page is closed. The one that is being recorded is not among them. Empty while there is no song
 * @property {{ count: number, songs: number, bytes: number, limit: number }} room  what is kept in this browser of all songs: how many
 *   recordings, of how many songs, the bytes they take, and how many they may take
 * @property {string} takesNote  why recordings cannot be kept, or what of the last one could not be; '' otherwise
 * @property {string} reading  the id of the recording that was chosen and is being read, once that has lasted 0.3 s; '' otherwise
 * @property {number} now  the time, milliseconds since 1970: what 'Today' and 'Yesterday' are told from
```

(`reading`, `now` and `room.songs` are NEW. `now` is the `date()` that app.js has, asked when the Model is made.)

In `SongEntry`:

```js
 * @property {number} takes  how many recordings there are of it, those included that last only until the page is closed
```

A typedef of its own:

```js
/**
 * @typedef {object} TakeEntry  one recording of the list
 * @property {string} id
 * @property {number} at  when it was begun, milliseconds since 1970
 * @property {string} name  as the person calls it; '' for none. One with a name is never removed to make room
 * @property {number} seconds  how long it is when it is heard again, in whole seconds, the same as `Replay.seconds` then says
 * @property {'mic' | 'midi' | 'keys'} input  what it was played on
 * @property {'follow' | 'along'} mode
 * @property {'both' | 'right' | 'left'} hands
 * @property {number} tempo  a fraction of the written tempo; without meaning in Follow, which waits
 * @property {number} transpose
 * @property {string} title  of the stretch, as the summary had it: 'Chorus 1', 'Bars 7 to 8'
 * @property {number} steps  of the stretch, also where it was broken off before its end
 * @property {number} confirmed  as the summary counted them; of the last whole round where it went round, else of what was played
 * @property {number} rounds  how often the stretch was played to its end; 0 where it was broken off before that
 * @property {boolean} kept  it is there on a later visit too, if only its beginning. False for one that can be heard only until the page
 *   is closed
 */
```

Actions. `ReplayAction` becomes `{ type: 'replay', open: boolean, id?: string }`, with this after its first sentence: "With `id` a recording of the list, from every screen on which the menu opens; without it the pass just played, also where a
recording of the list is being heard. Closed, the page is what it was; opened from the list, the list is open again." `MenuAction` gets `at?: 'menu' | 'songs' | 'takes'`. New ones, all three in the union `Action`:

```js
 * @typedef {{ type: 'rename-take', id: string, name: string }} RenameTakeAction  '' takes its name away
 * @typedef {{ type: 'forget-take', id: string }} ForgetTakeAction  deletes a recording, with a name or without
 * @typedef {{ type: 'forget-takes', all: boolean }} ForgetTakesAction  deletes those of the song on the stand, or all there are; those
 *   with a name too
```

`store.js` gets NEW `recordingNoted` and `setRecordingNoted(told)`, made as `fingersNoted` is: "whether the person has been told once that what they play is recorded".

### 2.2 `words.js`, for the page

Pure, with JSDoc. Days and times are those of the device's own calendar and clock (`new Date(at)` and its local getters), the names of days and months from one table in words.js, not from the language of the browser, for the page is in
English.

```js
/**
 * What is said of recording wherever the microphone can be turned on, for each of the three things that can be so (`Model.recording`).
 * `long`, `short`: start page, trouble page, sound check. `mic`: under the microphone among the inputs. `about`: in the menu, under
 * This device. `why`: in the menu, under the switch.
 */
export const RECORDED = Object.freeze({
  device: Object.freeze({
    long: 'What the microphone hears while you play is recorded and kept in this browser on this device, so that you can hear it ' +
      'again. Nothing is sent anywhere.',
    short: 'What you play is recorded on this device only. Nothing is sent anywhere.',
    mic: 'It hears your piano. What you play is recorded on this device only. Nothing is sent anywhere.',
    about: 'Your playing is analysed on this device. What you play is recorded and kept in this browser, so that you can hear it ' +
      'again. Nothing is sent anywhere.',
    why: 'So that you can hear it again. Kept in this browser on this device, sent nowhere. The microphone hears voices in the ' +
      'room too.',
  }),
  page: Object.freeze({
    long: 'What the microphone hears while you play is recorded and kept until you close this page, so that you can hear it again. ' +
      'Nothing is sent anywhere.',
    short: 'Recorded, and gone when you close this page. Nothing is sent anywhere.',
    mic: 'It hears your piano. Recorded, and gone when you close this page. Nothing is sent anywhere.',
    about: 'Your playing is analysed on this device. What you play is recorded and kept until you close this page, so that you can ' +
      'hear it again. Nothing is sent anywhere.',
    why: 'So that you can hear it again until you close this page. Sent nowhere. The microphone hears voices in the room too.',
  }),
  off: Object.freeze({
    long: 'Nothing is recorded and nothing is sent anywhere.',
    short: 'Nothing is recorded or sent anywhere.',
    mic: INPUT_ABOUT.mic,
    about: 'Your playing is analysed on this device. Nothing is recorded and nothing is sent anywhere.',
    why: 'So that you can hear it again. Kept in this browser on this device, sent nowhere. The microphone hears voices in the ' +
      'room too.',
  }),
});
```

`INPUT_ABOUT` stays as it is; its `mic` is the sentence for 'off'.

| function | gives | examples |
| --- | --- | --- |
| `lengthWords(seconds)` | a length in words, seconds left out from an hour on | "48 s", "1 min 24 s", "2 min", "1 h 2 min" |
| `timeWords(at)` | the time of day, two figures each | "18:42", "08:05" |
| `dayTitle(at, now)` | the day as a heading | "Today", "Yesterday", "Saturday 19 December", "Friday 19 December 2025" where the year is not that of `now`; a day after today by its name |
| `dayShort(at)` | the day beside the word "Replay" | "19 Dec"; months: Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec |
| `takesLine({ takes, room, now })` | the line under "Recordings" in the menu | "5 of this song, the last one today at 18:42", "… yesterday at 18:42", "… on 19 December", "… on 19 December 2025"; with one "1 of this song, made today at 18:42"; with none "None of this song yet, 12 of other songs", or of one other song "…, 12 of another song" |

`takesLine` is given the menu of the Model as it is: `takesLine(model.menu)`. It counts all that are in `takes`, those with `kept: false` too; those of other songs are `room.count` less those of this one that have `kept`.

### 2.3 `words.js`, for the controller itself

- `takesNoteLine(why, older)`, for `Menu.takesNote`. By `why` (2.4 says which it is when):
  - 'none' "This browser keeps no recordings. What you play can be heard again until this page is closed.";
  - 'full' "There was no room for the last recording. It can be heard until this page is closed.";
  - 'half' "Only the beginning of the last recording could be kept. All of it can be heard until this page is closed.";
  - 'named' "Only recordings with a name are left, and they fill the room there is. Delete one, and new ones are kept again.";
  - 'failed' "The last recording could not be saved. It can be heard until this page is closed.";
  - '' for ''. `older` is true once one that could not be kept has gone from memory as well (2.4); then, after any of these: "The oldest that could not be kept have gone already: about 40 minutes of them can be held."
- `recordingNotice()` NEW: text "What you play is now recorded on this device, so that you can hear it again. You can switch that off in the menu.", short "Now recorded on this device."
- `fullOfNamesNotice()`: text "The new recording is not kept: only those with a name are left. Delete one under Recordings in the menu.", short "No room for the new recording."
- `unheardNotice(why)`: 'newer' "That recording was made with a newer version of this page. Reload the page to hear it.", short "Reload the page to hear it."; 'unreadable' "That recording cannot be read any more.", short the same; 'gone' "That
  recording is not here any more.", short "That recording is gone."; 'missed' "The recordings in this browser could not be read. Reload the page to try again.", short "Reload the page to try again."
- `unsavedNotice(what)` learns 'name' ("The name could not be saved.", short "The name is not saved."), 'take' ("The recording could not be deleted.", short "It could not be deleted.") and 'takes' ("The recordings could not be deleted.", short
  "They could not be deleted.").

### 2.4 `app.js`: what the page relies on

Opening and closing:

- **The sheet.** `onMenu` takes `at: 'takes'` as it takes 'songs': the songs give way, a notice that is there goes, for it would lie over the list. Over a page without a song `at: 'takes'` is the menu.
- **Reading.** `{ type: 'replay', open: true, id }` reads the recording first; the sheet stays open, and after 0.3 s `menu.reading` is its id. Any action that comes before it has been read ends that: another recording is then the one that
  is read, and nobody who has done something else is thrown into a replay. What cannot be read: `unheardNotice`, shown in the sheet. A tap gives the page its sound; what must come from a tap has to be done at the tap, before the reading.
- **Closed again**, a replay that was opened from the list leaves the page as it was, with the list open (`menu.at` 'takes'), whatever the screen under it.
- **Over an open replay** the menu and the list can be opened (that pauses it). A recording chosen there closes the one that is open and is then opened; Done leads to the list. `{ type: 'replay', open: true }` without an id is always
  the pass just played: it begins that one again where it is being heard already; where a recording of the list is being heard, that one is closed and the pass just played is opened, and Done then leads to the screen under it,
  without the list. (Today `openReplay()` over an open replay begins whatever is open.) 'rename-take' and 'forget-take' leave the replay open, unless the recording that is heard is the one deleted: then it is closed first, and so
  for 'forget-takes'.
- **As it is today and has to stay**: a key that comes up while a replay is open is taken (`{ type: 'key', …, down: false }`), for the keyboard lets go of its keys when a replay opens (1.5); and a tap on a bar or a section that
  was not played goes to the nearest moment that was (`take.toStep`).
- **`practice.state` in a replay** is 'countin' while the count-in of then is heard, with `countIn`; in a pause during it 'paused', with `countIn` null; it goes on at the beat it stood at. (Today `asOfThen` lays the state of the
  replay over a `countIn` that is there: 'playing' with a count.)
- **`replay.js` plays a take at the rate it was recorded with**: `const rate = take.rate;` instead of `audio.sampleRate` (line 84), and its JSDoc says that the context may have another one (the browser makes the samples of the
  buffer fit). Within one visit the two are the same; a recording of another day may have been made with 44,100 a second and be heard with 48,000: measured, 440 Hz then came out as 479 and 3 s as 2.75, and with `take.rate` as
  440.0 Hz and 2.99 s, without a click where two pieces meet (Chromium; Safari has not been tried).

What is kept, and what is not:

- **What could not be kept can be heard until the page is closed**, as the contract promises. take.js holds two takes, the one being made and the one before it, so app.js has a list of its own for the passes that were worth keeping and were
  not kept ('full', 'failed', a browser that keeps nothing), the newest first: they are in `Menu.takes` with `kept: false`, among the others by their time, and count in `SongEntry.takes`. Together they may take 60 MB of sound, about
  40 minutes; where a new one needs more, the oldest go, and `takesNote` says so from then on (`older`, 2.3). They go when their song is deleted (and stay with it when it gets another id), by 'forget-take' and 'forget-takes', and when the switch is turned off;
  not when another song is put on the stand. (While the next pass
  is not worth hearing yet take.js shortens the one before it, from its beginning, where both are over 30 MB. One that lies in this list as well can lose some seconds of its beginning by that, if it was twenty minutes long. That is
  accepted.)
- **One that could be kept only in part** (some parts were 'kept', then one was 'full' or 'failed', and what is written is worth keeping: recordings.js leaves it in its list) is one entry, not two: `kept: true`, a name can be given to it, and
  while the page is open it is heard whole, from memory, with the length and the numbers of the whole; from the next visit on it is what was written. Deleted, it goes in both places.
- **No room.** `noRoom` is what makes `Model.recording` 'page' and the sentences on the page true while new recordings are not kept. It is true from an answer 'full' of `write` or `end` until one is answered 'kept' again, or
  `recordings.bytes` is less than it was at that answer, whatever has gone there: deleted here, or in another tab and seen at the next look. It does not keep the next pass from being tried.
- **`takesNote`** says what became of the last recording worth keeping. `why` is the first of these that holds: '' with the switch off; 'none' where this browser keeps nothing (no box, or `recordings.keeps` is false), whether something has been
  recorded or not; 'half' where only its beginning is written; 'named' where it found no room, `noRoom` still holds and every one of `recordings.takes` has a name; 'full' where it found no room; 'failed' where it could not be written for
  another reason; else ''. It goes with the next one that is kept, and when that recording is deleted.
- **An error ends the recording that is being made, and no more.** Today `keep()` sets `takes` to null for good after anything that goes wrong; then nothing is recorded any more, in silence, while the page says that it is. Now the take
  that was being made ends, what is written of it is dropped or ended like one that failed, and the next pass begins a new one.
- **The switch**, off: what is in memory goes at once, the entries with `kept: false` with it, and the recording that is being made is dropped as well, what is written of it too (`recordings.drop(id)`): of a pass in which somebody said no, nothing
  comes into the list. What was saved before stays. On again: the next pass is recorded.
- **What is deleted is gone everywhere**: also from memory, so that `Menu.replay` and `SummaryView.replay` are 0 where it was the pass just played. A recording that is still being made is not in the list and not touched by either
  'forget-takes'.
- `summaryModel()` makes another object also when `takes` has changed.

Notices (each only where no other notice is there):

- `fingersNotice()` once on a device: when play is going on (not in listen mode, not in a replay), `settings.fingers` is on, `settings.score` is 'names', the step on show has a finger from 1 to 5 and `store.fingersNoted` is false; then
  `store.setFingersNoted(true)`. With sheet music it waits: whether numbers are to be seen there is not known to app.js, and most phones show none.
- `recordingNotice()` once on a device, for somebody who has practised here when the page still said that nothing is recorded: when play has stopped, there is something to hear and `store.recordingNoted` is false; then
  `store.setRecordingNoted(true)`. In a visit where `store.returning` is false it is set without a notice, as soon as the sound check or practice is on show: whoever comes for the first time has just read it on the start page.
- `fullOfNamesNotice()` once a visit (a variable of app.js), when play has stopped after a recording that was not kept for this reason. None of these two ever while hands are on the keys.

And index.html: recordings.js and what it imports among the `modulepreload` links, as the test "index.html: every module main.js needs is on the list that is fetched at once, …" (view-pages.test.mjs) demands of all modules that
main.js reaches.

### 2.5 The ready-made Models (`tests/fixtures/models.js`, `fake-view.js`)

The defaults, so that every fixture of today stays right without being touched: `model()` gives `recording: settings.replay ? 'device' : 'off'`; `menu()` gives `takes: []`, `room: { count: 0, songs: 0, bytes: 0, limit: 500e6 }`, `takesNote: ''`,
`reading: ''`, `now` (one fixed time, below); its songs get `takes: 0` where they have none; `summary()` gives `takes` (0) and takes it from `more.takes`. The Models of a replay and of a list that whoever builds the controller makes for the
tests of app.js are offered by `fixtureTools` as well, so that the view builders need not write them again: `replay(chart, options)` (a whole Model of a replay: `at`, `seconds`, `input`, `id`, `begun`, `state`, and what `practice` takes)
and `takes(more)` (five entries of four days). Times are made with `new Date(2026, 11, 19, 18, 42).getTime()` and their like, so that they say the same in every time zone; `now` is 27 December 2026, 19:30. `checkModel` of
fake-view.js knows every new field, `menu.at` 'takes', `(recording === 'off') === !settings.replay`, the states of a replay with 'countin' and `countIn`, and that `takes` is sorted.

### 2.6 What the merge of version 1.3 has to bring along

It is made before the first page part is begun, by whoever the coordinator gives it to, on `round2` with the controller in it: first `join1`, then `answers`, which was still being worked on when this was written (or `words` itself, if 1.3 has gone out by then). Tried in a scratch copy with the commits named in the head: `join1` gives no conflict;
`answers` five in app.js (the imports; `messageNow` and `lineOf`; the event 'hear'; 'progress' with `keepStrike`; `keepStrike` with an answer that has been weighed), two in model.js (the line of SetAction beside BothHandsAction; the
union `Action`), one in words.js (`verdictLine` beside `loudRoomLine`: both stay), one in index.html and two in words.test.mjs, and none in a view module. The controller of this section will add some. Beyond the lines that git
joins, these must hold then:

- **Nobody is asked anything in a replay.** 1.3 has `practice.offer` ('' | 'right' | 'left': one hand alone is offered, with two answers in the place of the big button) and a line that asks it. `asOfThen` gives `offer: ''`; `keepPage` keeps no
  line that asks (`message: null` where `practice.offer` is not ''), so that the replay says what the verdict of then says. What the page said of a noisy room (`loudRoomLine`), or when the same key was not heard for the second time (`unsureLine` with
  `still`), is another line than that of the verdict alone, which is what `lineOf` gives: it is kept as it was said.
- `replay()` of `fixtureTools` and the defaults of `model()` give `offer: ''`; `checkModel` allows an offer only outside of a replay.
- One take more in the tests of app.js: a pass in which one hand was offered and taken. Heard again it has no offer at any moment and no question in the line, and the hand that was practised afterwards is that of the next take.

### 2.7 What the tests of the controller show of this

Beyond what `recordings.md` asks for, each with the stand-ins for box, clock and audio that are there:

- `Model.recording` in each of its cases, and that it goes to 'page' and back: a part that is 'full', then one that is 'kept'; 'full', then one deleted; 'full', then a look that finds less than there was. `takesNote` in each of its cases, and '' with
  the switch off.
- A browser without a box: three passes make three entries with `kept: false`; heard, deleted and counted like the others; more than 60 MB: the oldest goes, and the note says so.
- Kept in part: one entry, heard whole now, shorter after a reload; deleted, it is in neither place.
- Something throws in the middle of a pass: that recording ends, the next pass is recorded.
- The switch turned off in the middle of a pass of a minute: nothing of it is in the list, now and after a reload; what was there before stays.
- The pass just played chosen in the menu over a recording of the list: that one is closed, this one is heard, Done leads to the screen under it, without the list.
- A take of 44,100 on a context of 48,000: the buffers are made with 44,100, and it lasts as long as it says.
- The notices: none of them twice, none while keys are down; `recordingNotice` for somebody who has been here before, and not for somebody whose first visit it is, then or later; `fingersNotice` not with sheet music.

## 3. Who builds what

Five tasks, each on a branch of its own from `round2` as the head describes it. None of them needs another one to be finished: what one uses of another is in this plan by name, and is there in the Models, so that each shows and
tests its part alone. A file has one owner. Three files have two, and in those every line has one: the second table says whose it is, word for word. The lines lie so far apart that git joins them by itself (tried for view.js and
views.html with both sides as their builders would leave them: no conflict, and what comes out is read by Node).

What is there before all of them, and is touched by none of them: model.js, app.js, store.js, words.js, main.js, take.js, replay.js, recordings.js, their tests, `tests/fixtures/models.js`, `fake-view.js`, `player.js`, and in index.html the
preload links of recordings.js and what it imports.

| task | owns | builds |
| --- | --- | --- |
| **replay** | `view.js` (but for the four places of recordings), `view-sign.js`, `view-sign.css`, `view-glyphs.js`; tests `view.test.mjs`, `view-sign.test.mjs`, `view-glyphs.test.mjs`; fixtures `models-sign.js`, `models-replay.js` NEW; the script of `tests/views.html` | 1.1 to 1.4 |
| **fingers** | `view-keys.js`, `view-keys.css`, `view-data.js`; tests `view-keys.test.mjs`, `view-data.test.mjs`; fixtures `models-keys.js`, `models-fingers.js` NEW; of `tests/page.test.mjs` three expectations | 1.5, 1.13, 1.14 |
| **pages** | `view-pages.js`, `view-pages.css`, `view-menu.js`, `view-text.js`; tests `view-pages.test.mjs`, `page.test.mjs` (the rest); fixtures `models-pages.js` | 1.6 to 1.10 |
| **recordings** | `view-takes.js` NEW, `view-takes.css` NEW, `view-list.js` NEW, `view-songs.js`, `view-songs.css`; tests `view-songs.test.mjs`, `view-takes.test.mjs` NEW; fixtures `models-songs.js`, `models-takes.js` NEW; `index.html` (two preload links; the stylesheet after view-songs.css); of `tests/views.html` one link; of `view.js` four places | 1.11, 1.12 |
| **sheet** (late) | `music-glyphs.js`, `engraving.js`, `score-layout.js`, `view-score.js`, `view-score.css`, `view-layout.js`; tests `music-glyphs.test.mjs`, `engraving.test.mjs`, `score-layout.test.mjs`, `score-load.test.mjs`, `view-score.test.mjs`, `view-layout.test.mjs`; fixtures `models-score.js` | 1.15 |

**Files with lines of two tasks**

| file | whose lines |
| --- | --- |
| `view.js` | recordings: the four places written out in 1.11 (the import after that of view-songs.js; `sheets`; `takes` in `parts` after `songs`; in `showMenu` the line `const start = …`). Everything else is replay's |
| `tests/views.html` | recordings: one line, `<link rel="stylesheet" href="../view-takes.css">`, after the link of view-songs.css. replay: all between `<script type="module">` and its end (below) |
| `tests/page.test.mjs` | fingers, three expectations that hold the labels of flags: in 'the first visit, on a phone: …' the six of `assert.deepEqual(now.flags, ['Right hand: A flat', …])` and `now.flags.includes('Right hand: D flat')`; in 'a hand that is not heard: …' `'Left hand: D flat, not heard'`. Each gets ", finger n" after the name. The other places that look at flags hold as they are, `findFaults` too. pages: `const kept = …` in the first of these tests, and whatever else |

(`view-menu.js` belongs to pages alone: the switch of the finger numbers is built there, not by fingers.)

**What crosses from one task to another**

| what | who gives it | who uses it |
| --- | --- | --- |
| the fact `fingers` for `layoutFor` | replay writes it: in `layoutWith`, into `asked`: `fingers: Boolean(music) && model.settings.fingers`. layoutFor takes no notice of it until sheet is joined | sheet, which gives the fact to `layoutFor` itself in its tests until then; pages reads `layout.score.finger` (1.8), which is not there until then |
| the script of `tests/views.html` | replay: 'fingers' and 'replay' of `set` are answered by showing the Model with them, 'replay' with `recording` to match ('device' or 'off'); `{ type: 'replay', open: false }` by showing it with `replay: null`; for the Layout that `state.show` reckons, `screenKeys` from the input of then and the fact `fingers` for a sheet | until it is joined, fingers and pages show another Model themselves (`window.fixture.show(…)`); the fixtures of a replay in models-fingers.js have the input of then in `model.input` as well, for `asPlayed` of view.js is replay's |
| `toggle` in view-text.js | pages | pages alone |
| `Menu.at` 'takes' | pages sends it from the menu and the summary | recordings shows it. Until they are joined view.js has no such sheet in the copy of pages, and showing it throws: the tests of that press put a stand-in in the place of `window.fixture.show` first, as view.test.mjs does near line 457, and look at `window.fixture.actions` |
| the class `play`, the keys that are let go of | fingers | replay only gives view-keys.js the Model with the input of then and with `replay` |
| words | the controller, all of section 2.2 | everybody. A word that is missing is not written into a view module, but told to the joiner |

What a builder finds he needs in a file that is not his he does not write there: he works with what is there, and says in his answer exactly what is needed, ready to be pasted.

**The sentences about recording** that are on the page today are changed by pages, all of them (1.8 to 1.10): the controller has left them as they are for as long as nothing on the page showed a recording. They stand in view-menu.js:442 and
view-pages.js:614, 615 and 1529; what the tests expect of them in page.test.mjs:388 and view-pages.test.mjs:468, 2079, 2553, 2840 and 3071 (lines of the page of 1.3). `INPUT_ABOUT.mic` in words.js and its test stay: that is the sentence for
'off'.

**Joining**: replay, fingers, pages, recordings in any order, sheet last. "Late" says no more than that: what sheet builds on (`join1`) is in `round2` before any of the five begins, so it can begin with the others, but it takes longest and nobody
waits for it. Until then the keyboard has the numbers with its switch on and the sheet none, which is whole in itself. For the joiner there is then: what the builders have asked for in files of others, the walk of 4.6, and one look at every
sentence of the page that says "recorded": in every state it says what is so.

**Which files get longest** (so that nobody is surprised): view-list.js is mostly what leaves view-songs.js; view-takes.js will be about 250 lines; view-keys.js grows by about 90, view-sign.js by about 140, view-pages.js by about 80.

## 4. What each task proves

For all: the windows 390x844, 360x640, 740x360, 1024x768 and 1280x720 and whichever others a table of section 1 names for the part; light and dark; Chromium through `tests/pw.mjs` and `tests/serve.mjs`; The Entertainer and, for words,
`verses.js`. Tests wait for what they need (`dataset.ready`, a state), never for a time. Every size and place in this plan is a number of the sketch, taken without the condensed face of the labels (this machine has none; the class `faux`): a test
asks for the rule (whole, on top, at least so large, nothing covered), and for the number only where the plan calls it one that has to hold. Forced colours (`forcedColors: 'active'`) where a colour carries a meaning: named below. "What it is
today" is always held against `round2` as the branch began, not against the builder's own other states. Every builder looks at pictures of all of his fixtures in both themes at the five windows before he calls the task done, and says so.

### 4.1 replay

Fixtures `models-replay.js` (owner `replay`, `REPLAY_FIXTURE_NAMES`), all made with `tools.replay` of models.js: `playing` (Follow, a chord in each hand, 0:42 of 1:24), `paused`, `end`, `along` (Play along, a tempo of 0.7 then), `along-early`,
`along-late`, `along-miss` (by microphone: how the step before ended, `practice.lastAdvance`), `earlier` and `earlier-paused` (`id` and `begun` of 19 December), `long` (1:02:09 of 1:10:00, with a day), `count-in`, `said` (what the app said then, two
lines), `wrong`, `unsure`, `keys` (played on the screen keys then, the present input the microphone with a warning), `staff`, `solfege`, `menu` (the menu open over it).

- **Pure** (view-sign.test.mjs): `signWord` for each state with and without a day; the message of `signFacts` for each way a step can end, by microphone and by keys, with and without a `practice.message`; `clockText` at 0, 9, 59, 60, 3599, 3600,
  3729 s, both forms; `mainButton` for the four states; `replaySeats` for each window: inside of the block, at least 64 px, 6 px between two, in order, and the table of 1.3; `menu` null exactly where the row has less than 344 px or the
  column less than 344 px between its ends, over all windows from 320 to 1440 px of width in both directions.
- **In the page**, every fixture, the five windows and 320x568: no text is cut, no element of the sign or of the buttons lies over another; no lamp, meter, chip, pip, warning, mark of a missing key, no answer to an offer; the clock and the word do
  not move by a px between 0:00 and the end; what gives way in a narrow row goes in the order of 1.2; the message is still the only live region; every button and every group has its name. The word on the big button is there or not for all three
  of its words alike, at least 8 px from either end.
- **There and back** (view.test.mjs): Model of practice, of the replay, of practice again: Back, Menu, the big button with its word, Pause, the answers of an offer, the tempo and the lamp are what they were, markup and rectangles; the same over a
  summary. And without any replay every button of practice is what it is on `round2`, markup and size of its letters, in all windows of the test of today: for "I played it", "Continue", "Start", "Play", "Pause" and the four answers. (In the sketch
  the first try made them smaller; 88 cases compared.)
- Region, groups and `document.title` change and change back; the focus of somebody who works by keyboard is on the region that is called "Replay" (`focusScreen`), and afterwards where it goes today; the second half of a double tap that
  opened it presses nothing, on none of the five buttons; after Done a tap on the summary counts at once.
- **Keys**: Escape sends `replay` false, with a sheet open it closes the sheet; Space, arrows, page keys send what 1.1 says; letters send nothing; every section and bar of the header can be tapped with `settings.mode` 'follow', 'along' and
  'listen'.
- **Back**: opened over practice, over a summary and from the list, `page.goBack()` closes the replay and leaves the page where it is; with the menu over it, the menu first, then the replay; opened and closed five times, Back leaves the page at
  once; in a frame no history is written.
- With `keys`: the large keyboard, no warning, no lamp; it does not play.

### 4.2 fingers

Fixtures `models-fingers.js` (owner `fingers`, `FINGERS_FIXTURE_NAMES`), each with `settings.fingers` as it needs it: `chords` (step 100 of The Entertainer, bar 8: a chord in each hand, the next step outlined), `building`, `wrong`, `unsure`, `held`,
`right`, `left` (one hand practised), `keys` (screen keys with the caps of the letters), `paused`, `off`, `none` (a chart whose fingers are 0), `solfege`, `sharps`, `dense` (the step of the song with the most keys), `sheet` (step 100 under a sheet of
music), `replay` and `replay-keys` (`model.replay` is there, and `model.input` has what it was played on: in the finished page view.js sees to that).

- **Pure**: `buildDisplay` gives `fingers` in the order of `keys`, and `holdFingers` for every key of `holds`, for every step of the song in both hands and in each alone; `keyMarks` with and without; `planFlags` with `numeral` 0 gives what it gives
  today, whatever the step; with it: every flag to strike of a row has a number or none has; its `top` and `box` by 1.14; `flagLabel`.
- **Sizes**, every fixture in the five windows, 320x568, 844x390 and 768x1024: the numeral itself (what a canvas measures of it, highest to lowest ink) is at least 11 px high, at least 14 px in windows from 600 px of width and height; on a flag
  never smaller than on the keys of that keyboard; constant through every step of the song.
- **Nothing covers anything**: the shapes of the keys, ticks, crosses, octave names that show, caps of the letters and the numbers of the flags, each with each, at every step of the song at 390x844 and 1280x720 and at every tenth in the others.
  Under the number of a flag no ink of a name: pictures of the flags with the numbers made invisible, once with the names and once without, are the same px for px inside of the shapes (letters, Do Re Mi, flats, sharps).
- **What the switch does not change**: text, size and place of every name, flag and mark outside of its shape are the same with it on and off, and with it off everything is px for px what it is on `round2`. It takes effect at once, in a pause too.
- **Colours**: a number against its shape 4.5 to 1 at least, an outline against its key 3 to 1 at least, both themes and forced colours; the hand is told by the shape there too.
- **A replay**: with `replay-keys` a tap sends nothing and lights nothing; what `heard` brings makes keys go down; with two fingers on two keys when the replay opens, `{ type: 'key', …, down: false }` is sent for each, once, and not from inside the
  update (as the test "no action is sent from inside an update" asks it of a keyboard that is built anew). With `replay` keys light as in practice.
- page.test.mjs: its three expectations (section 3), and the whole file passes.

### 4.3 pages

Fixtures in `models-pages.js`: `summary-hear` (84 s, 5 recordings), `summary-hear-only`, `summary-takes-only`, both again under `summary-along`; `start-page`, `start-off`, `start-returning-off`; `soundcheck-page`, `soundcheck-off`,
`soundcheck-finished-page`; `trouble-device-lost-ended-off`; `menu-hear`, `menu-takes`, `menu-both`, `menu-others` (none of this song, 12 of others), `menu-off`, `menu-page` (`recording`), `menu-full` (`recording` 'page' with recordings in the
list), `menu-staff-no-keys` (sheet music in a window without a keyboard). The ones of today have `recording: 'device'` and nothing to hear; the ones of the sound check with a chord, a chord that is lost and a noisy room are there already.

- **Words**: with each of the three values of `model.recording`, on the start page, the trouble page (with the microphone among its ways), the sound check, before and after, and in the menu: exactly the sentence of `RECORDED` that section 1 names,
  and no other sentence about recording anywhere on the page. In the sources: the word "recorded" stands in no string of a view module.
- **Summary**: what 1.6 says is in sight, in every window of its table, without scrolling; the button of the footer is still the largest and the only one that is filled; nothing cut with 1, 12 and 300 recordings and with "1 h 2 min"; the pages are
  not written anew when only `replay` or `takes` changes (a mark set on another element stays).
- **Menu**: both rows send what 1.7 says (section 3 says how that is tested before the parts are joined), over a replay as well; the switches are `role="switch"` with the state in `aria-checked`, send booleans, and keep the focus when the Model
  comes back. "There is no room for them here." stands under "Finger numbers" exactly where the switch is on and the Layout has neither a keyboard nor numbers on its sheet: with `menu-staff-no-keys` at 390x664 and 740x360, not at 1280x720, and
  nowhere with the part by names.
- **The menu's bounds.** The test of today "the menu: what one comes back for stands first; …" gets new ones, for the new switch stands above them: the stepper of the tempo ends less than 0.53 of the window's height under its edge (today 0.46),
  that of the loop less than 0.8 (as today), and at 900 px of height or more the tempo less than 0.06 (today 0). The test after it ("both rows that say how the notes are shown …") holds unchanged, and so does everything else that is asked of the
  menu. One test more, with both rows: what to do and the hands in sight from 620 px of height, the tempo ends less than 0.75 of the window under the edge (measured 0.69 at 360x640, 0.73 at 1200x608).
- **Sound check**: `checkPlan` with and without `rec`: without it what it gives today, in every window; with it the keyboard has 140 px at the least where it gives way to the switch. In the page, for the first key, a chord, a noisy room and both:
  the switch whole in sight at 375x667, 390x664, 390x844, 412x732, 412x915, 768x1024, 1024x768, 1180x820, 1280x720 and 1366x768, and at 360x640 for the first key and the chord; it is as high as its lines need, also when the check is over with
  two columns; the findings of a noisy room are on the right side of the wide windows from the top on; read in order the switch comes before the choice of the names. Pressed, `{ type: 'set', key: 'replay', value: false }`.
- Forced colours: the state of a switch is told by its word ("On", "Off"), so one picture is enough.

### 4.4 recordings

Fixtures `models-takes.js` (owner `takes`, `TAKES_FIXTURE_NAMES`): `list` (five of four days, one with a name, one with the right hand, one played along at 0.7), `one`, `empty`, `others` (none of this song, some of others), `off`, `off-list` (switched
off, the list there), `note` (each of the five sentences, and one with the oldest gone), `not-kept` (two with `kept: false`), `broken-off` (one with `rounds` 0, one with a name and `rounds` 0), `reading`, `names` (80 characters, markup, right to left,
one word of 80 letters), `years`, `many` (300 of 60 days), `edit`, `edit-not-kept`, `ask`, `foot-song`, `foot-all`, `room-one`. In `models-songs.js`: `delete-takes` (5), `delete-take` (1).

- **Pure**: `roomLine`, the title and the line of a recording for every combination of what can be left out, "46 of 52 confirmed" with `rounds` 1 and 3, "12 confirmed · not to the end" with 0; `sheetBand('Songs', layout)` gives in every window the
  size and the words of today.
- **The songs are what they were**: every test of view-songs.test.mjs but that of the sources passes unchanged, and pictures of all fixtures of today in the five windows and both themes are px for px those of `round2`.
- **The list**: order, days, one `ul`; every button at least 64 px high; the mark before every title, and in its place the ring at the one that is read; nothing cut at 320x568 with `names` and `years`; markup in a name is text; a name from right to
  left does not turn the line under it.
- **Editing**, by touch, mouse and keyboard: open, save, empty name, cancel, Escape step by step, ask, keep, delete; while the list changes under it (one comes at the top, one goes, the one that is edited goes): the field keeps its text and the
  focus, and its place on the screen by a px. No double tap deletes: the first of two taps opens the question, the second falls on nothing (`onTurn`, the guard of view.js).
- **Reading**: the word and the mark at that recording alone, said once; another can be chosen; Close and Menu go.
- **Back from a replay**: the recording heard is in sight and has the focus of somebody who works by keyboard; of somebody who touches nothing has. From the list to the menu with Menu: the focus is on the row "Recordings".
- **300 recordings** on a processor slowed six times (`Emulation.setCPUThrottlingRate`): the sheet opens in less than half a second, a Model in which one entry changed writes one item and takes less than 16 ms.
- Sources, as the test of the songs asks it of theirs: view-takes.js and view-list.js read no clock, have no timer, no `window` and no `document` of their own, and every export has its JSDoc; view-takes.css has no query, no import and no font, every
  selector begins with `.part-takes`, and every class is one that is written.

### 4.5 sheet

Fixtures in `models-score.js`: `fingers` (bar 8, both hands), `fingers-right`, `fingers-left`, `fingers-dense` (the bars with most chords), `fingers-played` (half of a line played), `fingers-ties`, `fingers-beams` (stems up and down, two voices),
`fingers-off`. They are made with `tools.rewritten` where the song has no such bars.

- **Off is today**: `engraveBar`, `barNeeds`, `barReach` and `scoreFor` without `fingers` give for every bar of The Entertainer, both hands and each alone, in the key of the file and a semitone up, what they give on `round2` as the branch began
  (deepEqual against that commit once, by hand; the tests of today stay unchanged).
- **On**: over all of these bars, and those of `passages.js` where they can be written down: no box of a number crosses the box of a head, stem, beam, flag, dot, tie, ledger line, sign, clef, chord name, bar number, mark of the pass or another
  number; every number is on its hand's side, its middle at most 0.1 of a space from that of its head; those of a chord in the order of its keys; what is left out is left out by the three rules of 1.15 and by nothing else.
- **Size**: a numeral is at least 9 px high in every window in which there is a sheet, and 1.3 to 1.5 spaces from 6.5 px to a space up.
- **The arrangement**: `layoutFor` with and without `fingers`: the same keyboards, flags, rectangle, lines and bars in a line, in all windows of the test of today; where the sheet has numbers, the notes keep 8 px to a space if the
  page has a keyboard for every hand practised and 6 px if it has none (1.15); where that would not do, `finger` 0 and the sheet of today, to the px. Say for the windows of the table of 1.15 and four songs which have numbers on the sheet and how large the notes are there.
- **In the page**: pale once played, in the block of the step in the colour of its heads, stretched with it, both themes, forced colours (they take the colour their head takes); the time a bar takes to be written is at most a tenth more.

### 4.6 What only the joined page can show (for the joiner)

`tests/page.test.mjs`, in the real page with its own store, on the screen keys: a section is played with one wrong key; the summary offers "Hear it again" and its length; pressed, the word is "Replay", the clock runs, the keys marked are those of then;
Escape leads back to the summary, and so does the browser's Back. The menu then has both rows; "Recordings" shows one entry of today, "… confirmed"; it is played and closed, and the list is there with the focus on it; it gets a name and keeps it after
a reload; "Hear what you played" over that recording plays the pass just played, and Done leads to the page, not to the list; "Delete all" and Delete, and both rows are gone. With the switch off in the menu no word of the page says that anything is
recorded. A visit with the data of version 1.2 is told once that it is recorded now; the next visit is not. In every one of these states `faults()` is empty.

## 5. What cannot be as the contracts say

Measured in the real page (sketch), with what is done instead.

| the contract | what stands against it | instead |
| --- | --- | --- |
| "0:42 of 1:24" beside the word (replay.md), and the day with it (recordings.md) | at 390 px of width the row has 374 px; "Replay · 19 Dec" takes 253, the long clock 159 | the short clock, "0:42", beside a day on phones held upright; the length is told to whoever does not see it and is known from the list (1.2) |
| "Pause / Continue / Play again" on the big button | beside four others it is 64 to 82 px wide on phones held upright, and 66 to 70 px high on most that are held on their side | the mark alone there; the word from about 120 px of width on: at 932x430, on tablets, at 1024x768 and 1280x720. Whoever does not see the page is told the word everywhere (1.3) |
| the buttons of a replay on the smallest phones | five of 64 px need 344 px; a row 320 px wide gives 304, a column in a window less than 360 px high as little | the Menu is left out there; Done leads to where it is (1.3) |
| number on the flag "where there is height to spare", names never moved | on the upper right corner, where it was drawn first, it covered up to 7 % of the ink of a name on phones and 14 % on the small flags under a sheet of music | over the first letter, the lower edge a px above its capitals; there it covers no ink anywhere. Under a sheet in large windows there is room for 13 to 15 px, less than the 14 to 18 on the keys: there the flags have none, mostly (1.14) |
| the mark on a black key | a black key of a phone is 8.2 to 10.4 px wide, an 11 px numeral with its shape 12.5 to 15 | the shape is wider than the key, as the contract allows (1.13) |
| numbers "on the keyboard and on the sheet" with the switch on | most phones show sheet music without a keyboard, and the sheet has numbers only where the notes leave them room | the switch can be pressed and says "There is no room for them here." (1.8); the notice about them waits for a part that is shown by names (2.4) |
| on the sheet "without making the notes smaller where that can be helped" | a row of two staves takes 24.1 spaces, with numbers 30.7 (The Entertainer) | it cannot be helped: keyboards, lines and bars stay, and the notes are 7 to 26 % smaller (1.15) |
| "The big button says so" while a recording is read | the list is open then, and it has no big button | the recording's own large button says it (1.11) |
| "What cannot be kept can still be heard until the page is closed" | a minute of sound takes about 1.5 MB, and take.js holds the pass just played and the one before it, no more | about 40 minutes of them are held (60 MB), the oldest go first, and the sheet says so (2.3, 2.4) |
| on the sound check "the switch itself stands beside" what is said of recording | that page is full: the keyboard to look at, the level, what was heard, the names, the microphone | the switch has the sentence as its second line and stands right under the level, and the keyboard gives way for it: in sight in most windows. In those lower than 640 px, in low ones and at 360x640 in a noisy room it is under the edge or mostly so, and on small phones when the check is over; it is the next thing one scrolls to, and the start page has said the sentence in sight. For it the choice of the names goes under the edge in phones lower than about 800 px, and the line of the microphone at 1024x768 and 1280x720 (1.10) |
| "near its top" (Recordings in the menu), and the switch of the fingers under Notes | what stands under them moves down. The switch of the fingers alone: the way of writing and the names stay in sight from 608 px of height, the tempo ends 0.49 of the window under the edge at 360x640, 0.19 at 390x844, 0.32 at 1024x768, 0.40 at 1280x720. With both rows as well "Note names" ends at 737 px at 360x640, 796 at 1280x720, 799 at 1024x768: out of sight there; in sight at 390x844 (796) and 768x1024 (819) | accepted; what to do and the hands stay in sight with everything (1.7), and whoever has recorded something knows the menu. Question 7 |
| the switch "Record what I play" in the menu | it stands where the contract puts it, under Listening, 2.6 to 6.4 windows down | whoever has been told by an earlier version that nothing is recorded is told once that it is now, and where the switch is (1.17); whoever comes for the first time reads the sentence on the start page, and with the microphone meets the switch on the sound check |
| "to be seen without scrolling on every usual window" (Hear it again) | it is; for it the hardest spots go down by 81 px at 390x844 and 126 at 360x640 | at 360x640 the first of them begins under the edge now, its heading is in sight (1.6) |
| "Delete all of this song" and "Delete all" | side by side the first is too wide at 360 and 390 px | one under the other (1.11) |
| numbers in the part by names | no size at which there is room | nothing is built (1.16) |

## 6. Where the contracts contradict each other, or the code

`recordings.md` is later than `replay.md` and holds against it.

| what | what holds |
| --- | --- |
| replay.md: what was played is kept "in the memory of the page. Nowhere else", its sentences ("What you play is kept on this page …"), the switch "Keep what I play" | recordings.md: kept on the device; its sentences; "Record what I play" |
| replay.md names four buttons; its section on the controller has a replay paused by the menu | a fifth button, Menu, for otherwise it could not be opened by touch |
| replay.md: `state` is 'playing', 'paused' or 'finished', `countIn` "as it was"; model.js and `checkModel`: `countIn` is not null exactly in 'countin' | 'countin' while the count-in of then is heard (2.1) |
| replay.md: the word of the sign is "Replay"; in play-along that word says how a step ended that did not come in time | "Replay" in its place, and what the word said in the message line: "Late." (1.2) |
| replay.md: no lamp or warning of the present; model.js: `input` is of the present in a replay | the view gives the parts the input of then (1.1); the Model stays as it is |
| replay.md: Escape is Done; the page: Escape closes a sheet | the sheet first, then Done; the system's Back the same (1.1) |
| replay.md: "Hear what you played" in the menu; recordings.md: the menu and the list can be opened over a recording that is heard | it is always the pass just played; a recording of the list is closed for it (1.7, 2.4) |
| recordings.md: `Menu.room` is `{ count, bytes, limit }`; its page says "12 recordings of 3 songs" | `room.songs` NEW |
| recordings.md: the page says "once" that only those with a name are left; `takesNote` stands for as long as it is so | both: a notice once a visit, and the line in the sheet |
| recordings.md: "Where the browser keeps nothing: “…recorded and kept until you close this page…”"; recordings.js: `keeps` stays true where there is only no more room | `Model.recording` is 'page' while new recordings find no room (2.4) |
| recordings.md: the sentence stands where the microphone is turned on, "(start page, sound check)"; the page has it in three more places: the trouble page, the line under the microphone (`INPUT_ABOUT.mic`: cards and menu) and "This device" in the menu, for which only replay.md has words | all of them change together, or the page would contradict itself; the words for the last two are made of those of recordings.md (`RECORDED`, `mic` and `about`) |
| recordings.md: "Recordings" is in the menu "as soon as there is one"; and the sheet has words for an empty list | there as soon as there is one of any song; the empty list is seen where this song has none, or no longer |
| recordings.md: `SummaryView.takes`, "the recordings of this song", shown "where there are others" | the number is that of all of this song; 0 where there is none but that of this pass (2.1) |
| recordings.md: "the tempo where it is not the song's"; in Follow there is no tempo, but the setting has one | only with `mode` 'along' |
| recordings.md: "46 of 52 right"; the summary of the same pass and words.js: what was not confirmed may have been right ("The doubt is always the app's, never the player's.") | "46 of 52 confirmed": one word for one thing. This is decided |
| recordings.md: how it went, "so that two of them can be compared at a glance"; take.js: of a pass that was broken off `steps` are those of the whole stretch | "12 confirmed", "not to the end" (1.11) |
| recordings.md: every recording can have a name, with which it stays; one with `kept: false` cannot stay | such a one has no field for a name |
| recordings.md: a recording is kept or not; recordings.js: of one that found no more room its beginning may have been written | one entry, `kept: true`; heard whole as long as the page is open (2.4) |
| songs: a title that is empty is not saved; recordings: an empty name takes the name away | each as it is |
| fingers.md: "the text of a step that is due names the fingers after the keys ('Right hand: E flat 2, G 4')"; the page has no text of a step, every flag has a label of its own, and a bare number after the name of a key is its octave ("C4") | "Right hand: E flat, finger 2" on each flag |
| fingers.md: numerals of 1.3 to 1.5 spaces, 9 px at least; those of Bravura are 1.02 to 1.05 spaces high, and a space may be 4.5 px | set larger: 1.4 spaces, 9 px at least, which is 2 spaces at the smallest |
| fingers.md: "The keys of the step after next to be struck, which are outlined today"; outlined today is the next step | the next step |
| the head of view-menu.js and its test: "Show", the names and the tempo in sight or near | new bounds for the tempo (4.3); the head says that the second half holds where nothing has been recorded |
| branch `report`: `Menu.at` 'report', a sheet of its own, a constant `PRIVATE` in words.js | not in this round. Whoever joins it lists four values; none of the names of this plan is used there |

**Words that no contract gives** and that this plan had to find, because a state would have none: the lines of `takesNoteLine` but that of a browser that keeps nothing, and all notices of 2.3; "Reading the recording."; "not to the end"; the lines and questions of 1.11
for one with `kept: false`; the questions at the foot; "Recording is switched off: …"; "None of this song yet, …"; the short, `mic`, `about` and `why` sentences for a browser that keeps nothing; "of this song" under "Recordings" on the summary; "There is no
room for them here."; "Early.", "Late.", "Missed." and "Not heard." in the message line of a replay; the names "What was heard" and "Replay controls" for those who hear the page.

## 7. Questions, and what the coordinator has decided (27 December, 19:20 UTC)

The decisions hold; where one changes a sentence of the plan, the plan above has been changed already.

1. **Version 1.3 comes into `round2` first**, after the controller has been checked and repaired and before the first page part, by one worker, along 2.6. That worker also puts right what the decisions below change in words.js and the ready-made Models.
2. **Yes**: whoever comes from an earlier version is told once, as 2.3 and 2.4 say.
3. **Yes**: "What you play is recorded on this device only. Nothing is sent anywhere.", in `short` and in `mic` (2.2 has it now).
4. **60 MB**, as proposed.
5. **Not as proposed.** A keyboard that is on the page says every finger already, and it is read from the piano stool: there the notes do not get smaller than 8 px to a space for numbers. Where the sheet is the only place that can say them, down to 6 px. Below that the sheet is the one of today. (1.15 and 4.5 have it now.)
6. **Both**, on the key and on the flag. The judges at the end look at whether it is too much on a phone; so keep the number on the flag easy to leave out (one condition in one place).
7. **Two rows**, as proposed.

What was asked, in the words of the planner:

1. **When does version 1.3 come into `round2`?** Its merge changes view-sign.js, view.js, view-pages.js and app.js, and this plan is written for the page after it. Proposal: right after the controller has been checked and before the first page part is
   begun, by one worker who does nothing else, along 2.6. If 1.3 is not ready then, wait for it: built on 1.2 the five parts would each meet it in the joining.
2. **Is somebody who comes from an earlier version told that they are recorded now?** No contract asks for it; the page told them until now that nothing is. Proposal: yes, once, as 2.3 and 2.4 say.
3. **The short sentence under the microphone**, "Recorded on this device only. Nothing is sent anywhere.", is the contract's own, but it does not say what is recorded: on a phone it follows right after "It shows which keys to strike and
   moves on when they are right." Proposal: "What you play is recorded on this device only. Nothing is sent anywhere."; it fits in the 14 windows in which it was tried. Until the answer comes the contract's sentence stands. It is one place in
   words.js (`RECORDED.device.short`, and `RECORDED.device.mic` after "It hears your piano.").
4. **How much is held of what cannot be kept?** Proposal: 60 MB of sound, about 40 minutes. A phone gives a page several times that; more than an hour of it would never be heard again.
5. **What numbers cost on the sheet**: notes 7 to 26 % smaller (1.15), with every keyboard and line kept. Proposal: accept that; the switch gives the old size back. The other way, one number for a chord, the outermost, costs 3 to 15 %, but then a chord
   does not say its hand.
6. **The number on the key and on the flag as well?** Proposal: both. The keys have it always; on the flag it is larger on phones (14 to 19 px instead of 11 to 12) and beside the name that is being read.
7. **The menu**: with something recorded, "Note names" is under the edge in windows between 600 and 800 px of height, and the tempo ends up to 0.7 of a window below it. Proposal: accept that. The other way is one row instead of two: "Recordings" with
   "Hear what you played" at the top of its sheet.

## 8. Left out on purpose

- In the list: transposition, input, way of playing and number of rounds. The contract names what makes two of them comparable; the Model has the rest.
- The numbers of the fingers in the part by names (1.16), and on the boards of the pages.
- Silencing the message line in a replay for those who hear the page: it says what it said then, and that is what one wants to know.
- A text of the step where there are no flags (sheet music on a phone): it is missing today as well, and belongs to a round of its own.
- Marking the sections and bars that were not played in this pass: a tap there goes to the nearest moment that was (1.4).
- A way to the recordings on the page without a song: they go with their songs. Should any have been left behind (a deletion that could not be written down), "Delete all" reaches them from the sheet of whichever song is opened next.
- Asking the browser for persistent storage, sharing or saving a recording as a file: no contract asks for it.
