# Recordings are kept on the device

Recordings are saved on the device, like the songs, so that today can be compared with last week.

`replay.md` goes before this one for what a take is and how it is heard again; its sentence "in the memory of the page. Nowhere else" ends here. What it says about sending holds as it stands: **nothing is ever sent**.

## What is kept

- Every take worth keeping: at least four steps finished and ten seconds long on the replay's clock (or a whole stretch, however short, played to its end twice). What is shorter can be heard right afterwards, as `replay.md` has it, and is not
  kept. It happens by itself; nobody has to think of it with their hands on the keys.
- It is written **while it is being played**, some five seconds at a time. A page that is closed, crashes or loses its power leaves a recording that lacks its last seconds, and the next visit finds it in the list like any other.
- With a song: a recording belongs to the song on the stand. Whoever deletes a song deletes its recordings, and is told how many before they do.
- Until the person deletes it, clears the browser's data, or room is needed.

### Room

- All recordings together take 500 MB at most (about six hours of playing), and never more than half of what the browser says is free (`navigator.storage.estimate()`, where there is one; Chrome and Edge answer 10 GiB whatever there is, so there the 500 MB are the limit). A song's file is small beside that, and never has to give way.
- When room is needed they go one by one, in this order: the oldest that has no name and is not the only one left of its song and day; then the oldest that has no name. So of every day something stays for as long as there is
  room, and today can be compared with a month ago.
- **One with a name never goes by itself.** Where only those are left, the new one is not kept, and the page says so once.
- The store being full, slow, refused, emptied or missing never disturbs the playing, and never costs a song. What cannot be kept can still be heard until the page is closed, and the page says that this is so.

### Where

In a database of its own in the browser's IndexedDB, `piano-follow-takes`, apart from the songs: the database of the songs must not get a new version (a page of an earlier version that is still open could not read it any more), and what goes wrong with
hundreds of megabytes must not reach the songs. The page never asks for persistent storage (decided for the songs).

## `recordings.js`, new

The sister of `library.js`: the same promises (nothing in it throws, rejects or hangs; a box that does not answer is not waited for again until somebody looks into it afresh; the box tells the truth, and not what is remembered here; one
thing after the other), the same way of testing (a `Box` over IndexedDB, stand-ins for the tests). What both need is written once: move it out of `library.js` into a module of its own rather than copy it, without changing what `library.js` does.

```js
/**
 * What the list knows of a recording.
 * @typedef {object} TakeRecord
 * @property {string} id  'take-' and what makes it the only one
 * @property {string} song  the id of its song
 * @property {number} at  when it was begun, milliseconds since 1970
 * @property {string} name  as the person calls it; '' for none. One with a name is never removed to make room
 * @property {number} seconds  how long it is when it is heard again
 * @property {number} bytes  what it takes
 * @property {'mic' | 'midi' | 'keys'} input
 * @property {'follow' | 'along'} mode
 * @property {'both' | 'right' | 'left'} hands
 * @property {number} tempo
 * @property {number} transpose
 * @property {string} title  of the stretch, as the summary has it: 'Chorus 1', 'Bars 7 to 8'
 * @property {number} steps  of the stretch
 * @property {number} confirmed  as the summary counts them; of the last whole round where it went round
 * @property {number} rounds  how often the stretch was played to its end
 */
/**
 * @param {object} options
 * @param {Box | null} options.box  null where the browser has none
 * @param {(run, ms) => *} options.later   @param {(id) => void} options.cancelLater   @param {() => number} [options.date]
 * @param {() => Promise<{ usage: number, quota: number }>} [options.estimate]
 */
export function createRecordings(options)  // ->
{
  takes,            // getter: TakeRecord[], the newest first; those that are written down
  bytes,            // getter: of all of them
  keeps,            // getter: true, false or null: whether anything can be kept here; null while that is not known
  begin(),          // reads the list, and puts in order what an earlier visit has left unfinished
  refresh(),        // reads it again: another tab may have changed it
  write(record, part) // the next part of a recording that is being made. The first one begins it. `part` is plain data (see take.js) and is not looked at but for
                    // its size. Resolves with 'kept', 'full' or 'failed'. After one that is not 'kept' no more of that recording is written. What is written of it by then stays and comes into the list if it is worth keeping (the record says so
                    // with every part), exactly as after a crash; it goes only if it is not worth keeping or when `drop` is called. (Decided after the first check, finding F3: a failed part or a full
                    // store must not cost more than a crash at the same moment would.)
  end(record),      // it is complete: from now on it is in the list. Resolves as `write`
  drop(id),         // it was not worth it
  parts(id),        // Promise<Array<object> | null>: what it is made of, in order
  rename(id, name), forget(ids),   // Promise<boolean>, as in the library
  forgetSong(song), moveSong(from, to),  // a song is deleted; a song has got another id (library.js Taken.instead)
  destroy(),
}
```

- A recording that is being made is not in `takes`, not here and not in another tab. One that is not finished and has had nothing written for a minute belongs to a page that is gone: `begin` ends it (worth keeping) or drops it. (What is worth keeping is said by
  the one who writes: the record says so with every part.)
- Sizes are counted here, from what is handed over (typed arrays by their bytes, the rest by a fair guess), so that the limit is known without reading anything.
- Reading a take of twenty minutes takes well under a second and does not stop the page; writing a part does not cost a frame.
- `moveSong` and `forgetSong` do nothing to one that is being made but make it belong where it should.

### What was built differently (28 December, `round2` 7487720; it holds)

- Nothing is written of a pass before it is worth keeping (four steps finished and ten seconds long); then all of it so far, then some five seconds at a time. So a pass that is broken off in its first 15 to 20 seconds by a crash is lost whole.
- `rest(id)`: play has stopped, the recording is complete so far and is in the next visit's list at once. `wake(id)`: a page that waits says every half minute that it is still there, so that no other tab clears its recording away.
- `hurry(record, parts)`, and the Box's `hurry(record, from, parts)`: the page is being closed, reloaded or left. What is missing is written without a question, what was under way is given up, and the page stays a tenth of a second longer.
  Chromium loses nothing then; a browser that is killed loses up to 12 seconds.
- `forget(ids, song)`: with '' for the ids all recordings of the song (or all there are), also those that a crashed page has left and no list shows yet; what another open tab is making goes on.
- "Record what I play" is one switch for all open pages of the device, kept by itself (`piano-follow:v1:recording`), and goes before the settings.
- Recordings of a song deleted in another tab while it is played here stay: the id of a song comes from its file, so they are there again when the file is opened again, and "Delete all" reaches them.

## `take.js`: in parts, and across versions

- `takeWriter` hands out what has been added since the last time, in parts that follow one another (all lists of a take grow at their end; what may still change in the last second stays back until the next part), and `takeOf(parts)` makes the take of them again:
  the same as the one in memory, to the last value. Parts that begin later because the oldest sound had to go say so.
- A take says which version of the format it is. One that this version cannot read is in the list and says so when it is chosen, instead of failing.
- The steps of a song are made by the app, and a later version may make others (another rule for rolled chords, for grace notes). So the first part holds the tick of every step of its chart. If the chart of today has the same ones, all is well; if not, every step of
  the take is taken to be the one of today at that tick, or the last one before it, and what has no place is left out. The sound is untouched by all that.

## The controller

- `model.js`: `Menu.at` has a third value, 'takes'. `Menu.takes: TakeEntry[]` (of the song on the stand, the newest first: the record without `song` and `bytes`, and `kept`: false for one that can only be heard until the page is closed), `Menu.room: { count, bytes, limit }` for
  all songs together, `Menu.takesNote: string` (why nothing can be kept, or that the last one could not; '' otherwise). `SongEntry.takes: number`. `Replay` has two fields more: `id` and `begun` (when it was played, milliseconds; 0 for the pass just played).
  `SummaryView.takes: number`, the recordings of this song.
- Actions: `{ type: 'replay', open: true, id }` plays a recording of the list, from any screen on which the menu opens; without `id` the pass just played, as in `replay.md`. Closed, it goes back to where it was opened, and if that was the list, to the list.
  `{ type: 'rename-take', id, name }`, `{ type: 'forget-take', id }`, `{ type: 'forget-takes', all: boolean }` (of this song, or all there are).
- A recording may have been made with other hands, another transposition or tempo than are set now. While it is heard, the Model is that of then: `chart`, `settings.hands`, `transpose`, `mode`, `tempo`, `loop`. Afterwards everything is as it was. Nothing of it is stored as a setting.
- The setting `replay` switches the recording: off, nothing is recorded any more, not in memory either. What is saved stays and can be heard; it goes when the person deletes it.
- Reading a saved one takes a moment: the big button says so, and whoever does something else meanwhile is not thrown into a replay afterwards.

## On the page

- **The menu**, near its top: "Recordings", under it how many there are of this song and when the last one was made ("5 of this song, the last one today at 18:42"). It is there as soon as there is one. "Hear what you played" (`replay.md`) stays beside it for the pass just played.
- **The sheet "Recordings"**, a sister of "Songs" (`view-songs.js`: same frame, same band, same ways out, same way of editing in place). Under the heading the song's title. The list by days, the newest first: "Today", "Yesterday", "Friday 19 December" (the year where it is another).
  A recording is one large button that plays it: the time and the stretch ("18:42 · Chorus 1"), or its name; under it how long it is, the hands where it is not both, the tempo where it is not the song's, how it went ("46 of 52 right"), so that two of them can be
  compared at a glance. Beside it "Edit": a field for the name ("With a name it stays until you delete it."), Save, Cancel, Delete, which asks once more, as with songs.
  At the foot: how much room they take ("12 recordings of 3 songs, 86 of 500 MB"), "Delete all of this song" and "Delete all", each asked once more; and where they are: "Recordings are kept in this browser on this device and sent nowhere. They go when its data is cleared."
  Empty: one sentence that says how to get one, or that recording is switched off.
- **Songs**: the question before a song is deleted says "Its 5 recordings go too."
- **Summary**: beside "Hear it again" the way to "Recordings" with their number, where there are others.
- **Replay**: while an earlier one is heard, the day stands beside the word "Replay" ("Replay · 19 Dec").
- **What is said of it, everywhere the microphone is turned on** (start page, sound check): "What the microphone hears while you play is recorded and kept in this browser on this device, so that you can hear it again. Nothing is sent anywhere." Short: "Recorded on this device only. Nothing is sent
  anywhere." On the sound check, which comes before the first note is ever recorded, the switch itself stands beside it. With the switch off the old sentences stand there. Where the browser keeps nothing: "…recorded and kept until you close this page…".
- **The switch**, in the menu under "Listening": "Record what I play", under it "So that you can hear it again. Kept in this browser on this device, sent nowhere. The microphone hears voices in the room too."

## Proof

- Over boxes that work, are slow, fail, never answer, are full from the first byte, fill up in the middle, or are emptied by another tab: never an exception, never a wait, never a song lost, the list true.
- In a real browser: an hour's take written in parts while a page draws at 60 frames a second, on a processor slowed six times; the tab killed in the middle, and what the next visit finds; two tabs; the browser's own quota made small; the list with 300 recordings.
- A take read back is the one that was written, value by value; the sound sample by sample.
- A take of the present version read with charts whose steps have been split, joined and moved.
- The first visit after the update: the songs, places and settings are there, untouched.
