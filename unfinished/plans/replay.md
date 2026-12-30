# Hearing it again

After playing, or in the middle of it, the player can hear what they have just played, and the page moves along as it did then, with what was right, wrong and moved on.

## What is so today

The app does **not** record. The microphone's sound goes in blocks to the engine (`capture-worklet.js` -> `engine-worker.js`) and is forgotten. The start page, the sound
check and the menu say "Nothing is recorded and nothing is sent anywhere." This feature makes the first half of that untrue, so the sentence changes with it, in all three
places, and there is a switch.

## What is kept, and for how long

- **What the person played, for as long as the page is open, in the memory of the page. Nowhere else**: not in IndexedDB, not in localStorage, not in a file, and
  nothing is sent. Closing or reloading the page is the end of it.
- With the microphone: its sound. With a MIDI keyboard or the screen keys: the keys, how hard they were struck, when they came up, and the pedal.
- Beside it, what the page showed: the step, how each step went, what the sign said, what was heard, where the song's clock was.
- Only while somebody is being followed: from "play is on" to pause, the end of the stretch or leaving. **Not** in the sound check, not in listen mode, not while paused, not
  while a menu is open, not on any other page. After the last step of a stretch the sound goes on for three seconds more, so that the last chord rings out, unless something else
  begins before.
- Two takes at most: the pass that is being played and the one before it (which goes as soon as the new one holds something worth hearing: one step finished, or three seconds
  with something heard). A take goes when another song, other hands or another transposition is chosen, when the switch is turned off, and when its input or way of
  playing (Follow, Play along) changes a new one begins.
- 30 MB of sound at most; after that the oldest goes first, and the replay begins later.
- `settings.replay` (on at first, kept between visits) switches it off. Off: nothing is kept, what there is goes at once, and the old sentences stand on the pages.

## The parts and what they give each other

### `tape.js`, new, pure: sound written down in little room

Runs in the engine's Worker (or on the page where there is none), so it must cost next to nothing, and on the page to read it again.

```js
/**
 * @typedef {object} TapeChunk  a second or so of sound
 * @property {number} frame  the frame of the audio context at which it begins
 * @property {number} step  frames of the context to one sample of the tape: a whole number
 * @property {number} count  samples in it
 * @property {number} peak  the largest value among them, 0 to 1
 * @property {Uint8Array} data
 */
/** @param {{ sampleRate: number, post: (chunk: TapeChunk) => void }} options
 *  @returns {{ block: (frame: number, samples: Float32Array) => void, end: () => void }} `end` gives out what is begun */
export function createTapeWriter(options)
/** The sound from one frame of the context to another, at the context's rate; zeros where nothing was written down, without a click at the edges.
 *  @param {TapeChunk[]} chunks in order */
export function soundOf(chunks, from, to) // -> Float32Array
```

- One channel. 22 to 32 kHz by leaving out frames after a proper low-pass (48 -> 24, 44.1 -> 22.05, 96 -> 24 or 32, 16 stays): 11 kHz of sound are plenty for a piano through a
  microphone. About one byte a sample (blocks of some thirty samples that share a scale, with a simple predictor, or what you find better): 25 kB a second or less. Written by yourself: no
  codec of the browser, for it would tie the sound to no clock and differs from browser to browser.
- Good enough that nobody hears it beside the original: piano through a laptop's microphone, quiet and loud passages, decays into silence, headphones on. Measure it: the noise lies
  50 dB under the sound in every 50 ms, or under the noise of the room that is in the recording anyway. Quiet recordings are the rule (no automatic gain): -45 dBFS peaks must do well.
- Exact to the sample: what was at frame n comes back at frame n (the filters' delay is taken off).
- A hole in the frame numbers ends a chunk and begins another.
- Cost: under 1 % of a processor of this machine at 48 kHz.

### `engine-worker.js`, `mic.js`, `sources.js`, `midi-in.js`

- Host, message in: `{ type: 'tape', on: boolean }`. While on, every audio block goes to the writer before the engine sees it, also when the engine is behind and drops it. Message out:
  `{ type: 'tape', ...TapeChunk }`, its buffer transferred. Off: what is begun is sent. The engine and its times are not touched.
- `createMicInput`: `record(on)`; config `onTape(chunk)`. The state is remembered and given to every engine that starts, like the target. On the routes with a ScriptProcessorNode the frames are
  corrected as those of events are. Chunks that arrive after `stop()` are dropped; `stop()` itself first gets what is on the way as far as that is possible at once (it need not wait: a second lost at the
  end of a source that is being closed is fine).
- Every source: `record(on)`; option `onTape(chunk)` for the microphone. The exact sources do nothing in `record`: their notes arrive by `onNote(midi, velocity, isOn, time)` as today, and new,
  the sustain pedal of a MIDI keyboard by `onPedal(isDown, time)` (controller 64, down from 64 up; released when the keyboard goes away or the source stops). The app sounds the pedal
  too where it sounds the keys (`settings.keySounds`; `synth.pedal(down, when)` is there).

### `take.js`, new, pure: what happened, on the clock of the audio context

A take is plain data (numbers, strings, lists, Uint8Arrays), so that a later version can keep it. Two halves:

- Writing: told by the app what the page shows (after every render while somebody is followed), what was heard, the notes, the pedal, the chunks of sound, where the song's clock is (only when that is not where
  it was going anyway), when it rests and goes on. What a strike has brought about is written down for the moment of the strike (`onsetTime` of the source's event), not for when the detector had made up its mind
  (up to a third of a second later), but never before what was written last: seen again, the page turns with the sound.
- Reading, by a time `at` from 0 to `seconds`, on a clock without the waits: what was paused is left out, and of every stretch of more than three seconds in which nothing was heard and nothing happened, all but the first
  1.2 s (sound rings out) and the last 0.8 s. It begins 0.8 s before the first thing heard. It tells: the page at a moment; what was heard then; where the song's clock was; the moment a step was struck (the last time before or,
  if there is none, the first after the present moment; the nearest step where that one was never struck); the moment the bar before and the next one began; notes and pedal between two moments; the stretches of sound.
- A looped passage: one take over all rounds. It is opened at the beginning of the last round that was finished (or of the present one, if it is the first); the rounds before lie before it.
- Memory: an hour of slow practice (3,600 s, 2,000 steps) under 3 MB without the sound. Asking for any moment: under a millisecond.

### `replay.js`, new: plays a take

As `transport.js` is for the song: no timer, `pump(now)` on every frame, 0.4 s ahead. `createReplay({ take, audio, synth })` -> `play(at, now)`, `pause(now)`, `seek(at, now)`, `pump(now)` -> `{ at, ended }`, `playing`, `seconds`, `stop()`.

- Sound: pieces of a second or two through AudioBufferSourceNodes at the rate of the context they were recorded in (which is the present one), each begun exactly where the one before ends, no gap and no
  click between them; at every place where something was left out 20 ms down and up again. One gain for the whole take, so that its loudest moments (the peaks of the chunks but the topmost hundredth) stand at -4 dBFS; no more than 36 dB, and nothing clips.
- Notes: through the synth, as the keys were struck, with the pedal.
- Pause, seek, stop: silent within 20 ms, without a click.
- Page and sound agree: what the page shows at a moment is what is being HEARD, so the output latency of the context (`outputLatency`, else `baseLatency`, else 0) is taken into account.

### `app.js`, `model.js`, `words.js`, `store.js`

Settings: `replay` and `fingers` (see `fingers.md`), both booleans, on at first. `store.js` keeps, as it keeps `noted`, that the fingers have been explained (`fingersNoted`).

Model:
```js
/** @typedef {object} Replay  what was played is being heard again (on the screen 'practice')
 * @property {number} at  whole seconds from its beginning, without the waits
 * @property {number} seconds  how long it is, whole
 * @property {'mic' | 'midi' | 'keys'} input  what it was played on */
// Model.replay: Replay | null.   SummaryView.replay and Menu.replay: whole seconds there are to hear again, 0 for none
```
While `replay` is there: `practice` is what it was then, with `state` 'playing', 'paused' or 'finished' of the replay and not of then, and `countIn` as it was; `settings` are the present ones, but `mode`, `tempo` and
`loop` those of then; `view.frame` and `view.heard` are called as they were then; `practice.results` is a new array whenever the replay goes back.

Action `{ type: 'replay', open: boolean }`. Open: from the summary, and from the menu over 'practice' (paused) and 'summary'. It plays at once (it comes from a tap). Closed, it goes back to where it was opened: the summary, or practice paused by the player (`Continue`
goes on with the pass as if nothing had been: session, marks, place, best passes and what is stored are untouched by a replay).
While it is open:
- `main`, `pause`: pause and go on; after its end from its beginning. `back`, `forward`: a bar back or on. `seek`, `section`: to where that was played.
- `menu`: opening it pauses the replay; closing it leaves it paused.
- `set` of what only changes the look (score, names, chordNames, lyrics, fingers, theme) keeps it open; every other setting, `start`, `listen`, `song`, `import` of one file, `loop-spot`, `soundcheck-again`: the replay is closed first, then done as from where it was opened.
- The microphone is held as in listen mode, and nothing is judged. An input that is lost meanwhile is let go of quietly, as in listen mode.
- The page hidden: paused. The audio context stopped by the system: paused, as playing.
- The wake lock holds while it plays.

`app.js` grows by little: what can be said without the app belongs into the modules above. Somebody else is changing `pushTarget`, `onSessionEvents` and the options of `createSession` in `app.js` for the finder: leave
those lines alone where you can.

Everything that goes wrong in recording (memory, a chunk that cannot be read) ends the recording and never the playing.

## On the page (round two)

- **Summary**: one more way on, "Hear it again" with its length ("1 min 24 s"), to be seen without scrolling on every usual window, lesser than the big button. None where there is nothing to hear.
- **Menu**: at its top while there is something to hear: "Hear what you played", with its length.
- **The replay itself** is the practice screen: same part, same keyboard, same sign, so that the person knows where they are. What is different is said plainly: the state word is "Replay", beside it "0:42 of 1:24"; the
  buttons are Back (a bar), Pause / Continue / Play again, Forward (a bar), Done. No meter, lamp or input warning of the present; the keys that were heard then light as they did then. The message line says what it said then.
  Escape is Done. The header's bars and sections take one there.
- **The sentences** (while the switch is on): start page and sound check: "What you play is kept on this page so that you can hear it again, until you close it. Nothing is sent anywhere." Short: "Kept on this page until you close it, sent nowhere."
  Menu, "This device": "Your playing is analysed on this device. What you play is kept until you close the page, so that you can hear it again. Nothing is sent anywhere." Off: as today.
- **The switch**, in the menu under "Listening": "Keep what I play", under it "So that I can hear it again. It stays on this page and goes when I close it."

## Proof

- `tape`: the numbers above on real piano recordings (wav files played through simulated rooms and microphones; not in the repository), exactness, holes, all sample rates; without the recordings in the repository (there made-up sound with the partials and decays of a piano).
- `take`, `replay`, `app`: with made-up sessions, among them: every way out of and into a pause, seeking back in the middle, a loop of ten rounds, a page hidden, an input lost, an hour of practice.
- In a browser with the fake microphone (`e2e/live2.mjs` shows how): "The Entertainer", two dozen steps with two waits of six seconds and one wrong key; then the replay with everything that leaves the context captured: the sound is that of the wav (correlation over 0.95 after the gain is taken out), the waits are gone, and every step
  turns within 60 ms of its strike being heard. The same with the screen keys.
- What it costs while playing: processor time of the Worker and of the page with the switch on and off; memory after twenty minutes.
- With the switch off nothing of all this runs.
