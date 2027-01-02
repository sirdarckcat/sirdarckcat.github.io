// The contract between the controller (app.js) and the view (view.js and its parts): the Model is everything the view
// is told, the Action everything it can say back. Types only: nothing here runs and no file loads it at run time. In a
// comment the types are written `import('./model.js').Model`.
//
// The controller makes a new Model whenever something has changed and hands it to `view.render`. It is plain data that
// the view reads and never writes to, and every field is always there. Three things may be compared by identity: another
// `chart` object is another chart, another `practice.results` array is another pass (or a replay that has gone back), and while
// both are the same `practice.revision` tells whether anything in them, the step or the stretch has changed.
//
// tests/fixtures/fake-view.js checkModel holds a Model against all of this.

/**
 * What the page draws, and everything it knows of the app.
 *
 * @typedef {object} View
 * @property {(model: Model) => void} render  shows a Model; when it returns, the page shows it
 * @property {(at: { songTime: number }) => void} frame  every animation frame while the song moves by the clock
 *   (play-along, its count-in, listen): where the song is, in seconds at the written tempo
 * @property {(heard: { level: number, notes: Array<{ midi: number, strength: number }> }) => void} heard  what the input
 *   hears, 10 to 20 times a second: `level` in dBFS (-120 is silence), `notes` strongest first, `strength` 0 to 1. For
 *   lamps and meters: no render follows from it. Told once more, silent, when an input is let go of or paused. In a replay both
 *   are told as they were then
 * @property {() => void} layout  measures the page again; the view does so by itself when the window changes
 * @property {() => void} destroy
 */

/**
 * The state of the whole page. `start`, `soundcheck`, `summary` and `trouble` are there on the screen of their name and null
 * on every other.
 *
 * @typedef {object} Model
 * @property {'loading' | 'empty' | 'start' | 'soundcheck' | 'practice' | 'summary' | 'trouble'} screen  'empty' while there is
 *   no song at all: the app comes without one
 * @property {'auto' | 'light' | 'dark'} theme  'auto' follows the system
 * @property {SongInfo} song
 * @property {import('./chart.js').Chart | null} chart  null on 'loading' and 'empty', and on 'trouble' where that comes before them
 *   (`trouble.ways` is 'stay' alone); only there
 * @property {Settings} settings
 * @property {Input} input
 * @property {Start | null} start
 * @property {Practice | null} practice  there on 'practice' and 'summary'
 * @property {SoundCheck | null} soundcheck
 * @property {SummaryView | null} summary
 * @property {Trouble | null} trouble
 * @property {Replay | null} replay  not null while what was played is being heard again, on the screen 'practice'
 * @property {'device' | 'page' | 'off'} recording  what becomes of what is played from now on. 'device': it is recorded and kept in
 *   this browser, on this device. 'page': it is recorded and gone when the page is closed, because this browser keeps nothing, or
 *   has no room for new ones. 'off': it is not recorded, exactly while `settings.replay` is false. As long as it is not known whether
 *   the browser keeps anything: 'device'
 * @property {{ busy: boolean, error: string, said: string }} opening  what comes of the files chosen last, on every screen: the
 *   same as `importBusy`, `importError` and `imported` of the menu, for the page 'empty', where no menu is open
 * @property {Menu | null} menu  not null while the menu is open, over whichever screen
 * @property {{ id: number, text: string, short: string } | null} notice  a passing notice; another id is another notice.
 *   `short` says the same where there is room for one line only
 */

/**
 * @typedef {object} SongInfo  all texts are empty and `bpm` is 0 while there is no song
 * @property {string} id
 * @property {string} title
 * @property {string} keyName  'B\u266d minor', or 'Si\u266d minor' as `settings.names` has it; '' when the song neither names a
 *   key nor fits one
 * @property {number} bpm  the tempo it begins at, rounded
 * @property {boolean} lyrics  it has words (`chart.lyrics`)
 */

/**
 * The settings of the menu. Always valid, frozen, and kept between visits (store.js).
 *
 * @typedef {object} Settings
 * @property {'follow' | 'along' | 'listen'} mode  'listen' is not kept: a later visit, and an input chosen on the start
 *   page or the trouble page, begin with the way of playing used last
 * @property {'both' | 'right' | 'left'} hands
 * @property {'mic' | 'midi' | 'keys'} input  the input chosen. In practice, outside listen mode, also the one that runs
 * @property {number} tempo  0.4 to 1 in steps of 0.05, a fraction of the written tempo; play-along and listen
 * @property {boolean} through  follow and play-along go on through the song; false: a summary ends every section
 * @property {boolean} loop  the section, or a looped spot, goes round until this is switched off
 * @property {boolean} octaves  the right note in another octave is accepted
 * @property {number} autoAdvance  follow moves on after this many unsure tries at a step; 0 is never
 * @property {boolean} accompany  the app plays the other hand in play-along, where it may sound
 * @property {boolean} headphones  the microphone cannot hear what the app plays
 * @property {boolean} clicks  the count-in is heard
 * @property {boolean} keySounds  the app sounds the keys that are struck. Kept apart for a MIDI keyboard (off at first:
 *   most sound by themselves) and for the screen keys (on): this is the value for the input chosen, and setting it
 *   changes that one
 * @property {boolean} replay  what is played is recorded, so that it can be heard again (on at first). Off: nothing is, not in
 *   memory either. What has been saved stays until it is deleted. It is one switch for all pages of the app that are open on this
 *   device, so that it may turn by itself: with it goes `Model.recording`
 * @property {number} transpose  semitones, -12 to 12. Kept for every song by itself: this is the value for the one on the stand
 * @property {'names' | 'staff'} score  how the part is shown: the notes by their names, or as sheet music. Whatever is said in
 *   words names the notes all the same
 * @property {'letters' | 'solfege'} names  what the notes are called, wherever one is named: C D E or Do Re Mi. Until the
 *   person has chosen, the language of the browser decides (words.js namesFor)
 * @property {boolean} chordNames  the names of the chords stand over the bars of the part. Kept apart for the note names (on
 *   at first) and for sheet music (off): this is the value for the one shown, and setting it changes that one
 * @property {boolean} lyrics  the words of the song are shown under the music, where it has any (on at first)
 * @property {boolean} fingers  each note says which finger plays it, 1 to 5 (on at first)
 * @property {'auto' | 'light' | 'dark'} theme
 */

/**
 * Where the notes come from, and how that is going.
 *
 * @typedef {object} Input
 * @property {'mic' | 'midi' | 'keys' | 'none'} source  'none' (status 'off') while nothing runs: before practice, after
 *   "Just listen", and where an input was lost in listen mode or on the summary. Play starts it again
 * @property {'off' | 'starting' | 'listening' | 'paused' | 'recovering' | 'error'} status  'starting' lasts as long as
 *   the browser's question is unanswered
 * @property {Array<{ code: string, message: string }>} warnings  what still works but may hurt, worded by mic.js or
 *   words.js. With 'no-sound', 'interrupted' or 'no-midi-keyboard' nothing can be heard: then `practice.message` says so
 * @property {string} device  the name of the microphone or of the MIDI keyboard; may be empty
 * @property {boolean} midiAvailable  this browser has Web MIDI and this page may use it
 */

/**
 * @typedef {object} Start
 * @property {boolean} returning  the person has practised here before
 * @property {string} place  where practice will begin, 'Verse 1 \u00b7 Bar 12' (words.js placeTitle); '' for the beginning of
 *   the song
 * @property {import('./host.js').Say} host  what the page around this one has to say about the microphone; '' where only the
 *   browser asks for it
 */

/**
 * How one step went on this pass.
 *
 * @typedef {object} Result
 * @property {'pending' | 'hit' | 'early' | 'late' | 'miss' | 'skipped' | 'unconfirmed'} status  'early', 'late' and
 *   'miss' come from play-along only. 'miss': the clock gave the step up; by microphone that means not heard, which is
 *   not the same as not played. 'skipped': the player moved on. 'unconfirmed': something was heard, or play had already
 *   gone on, and nothing made the step sure
 * @property {number | null} offset  play-along: seconds from its time, negative is early; null when not known
 * @property {number} wrong  wrong strikes at it
 * @property {number} unclear  strikes at it that the app could not make out and that count as tries
 */

/**
 * What was played is being heard again. The Model is then that of the practice screen as it was: `practice` says what it said, but
 * for its `state`, which is that of the replay: 'playing', 'countin' while the count-in of then is heard, 'paused' or 'finished'.
 * `countIn` is not null exactly in 'countin', here as well. And nobody is asked anything any more: `offer` is '', and where the
 * line asked then, it has what the verdict of then says by itself. `settings` has the `mode`, the `tempo` and the `loop` of then;
 * for a recording of the list the `hands` and the `transpose` too, with the `chart`, the `song.keyName` and the sections of the menu
 * that go with them. The current section of the menu is the one that is heard. All the rest is of the present, `input` too.
 *
 * What the state otherwise promises of `practice` is promised of then: in a replay that is paused, or over, `step` is still the one
 * that was waited for, and `verdict` what was made of it. Once the stretch had been played to its end `step` is behind the last of the
 * chart and `verdict` 'none', also while the state is still 'playing' and the last chord rings. Over, the replay is at its end.
 *
 * @typedef {object} Replay
 * @property {number} at  whole seconds from its beginning. The waits are left out
 * @property {number} seconds  how long it is, in whole seconds, one at least
 * @property {'mic' | 'midi' | 'keys'} input  what it was played on
 * @property {string} id  which recording of the list is heard; '' for the pass just played
 * @property {number} begun  when that one was begun, milliseconds since 1970; 0 for the pass just played
 */

/**
 * @typedef {object} Practice
 * @property {number} revision  goes up whenever `step`, `range` or anything in `results` has changed
 * @property {number} step  the step waited for, or the one that sounds in listen mode; `chart.steps.length` once
 *   'finished'
 * @property {Result[]} results  one for every step of the chart, changed in place while the pass lasts. The marks of a
 *   pass outlast an input that was lost or changed and a visit to another mode; in listen mode itself all are 'pending'
 * @property {{ from: number, to: number }} range  first and last step of the stretch: a section, a looped spot or the
 *   whole song. Listen mode has the whole song unless `settings.loop` is on
 * @property {number} section  the section of the step; of the last step of the stretch once 'finished'
 * @property {'ready' | 'countin' | 'playing' | 'paused' | 'finished'} state  'ready' waits for the big button, or for an
 *   input that is starting. 'paused': nothing that is played moves anything or counts, whatever the input, and a chord half
 *   built is asked for from its beginning when play goes on. 'finished' once play has run to the end of the stretch: `step`
 *   is then behind the last step of the chart, and what shows a place takes it from `range.to`
 * @property {{ beat: number, of: number, barBeat: number } | null} countIn  not null exactly in 'countin'. `beat` of the
 *   `of` beats counted has fallen, on beat `barBeat` of the bar; 0 before the first
 * @property {Verdict} verdict
 * @property {{ step: number, status: string } | null} lastAdvance  the step finished last; null at the start of a pass
 *   and after going to another place
 * @property {'' | 'right' | 'left'} offer  the hand it is offered to practise alone, to somebody of whom only that one is heard
 *   where both are asked for: `message` asks, and two buttons take the place of the ways on until one of them is pressed ('set'
 *   the hands, or 'both-hands') or the other hand is heard after all. Once a song and visit, in follow while play is going on
 * @property {string} message  the one line of the sign, ready to be shown and read out; '' when there is nothing to say
 */

/**
 * What the app makes of the step that is waited for.
 *
 * @typedef {object} Verdict
 * @property {'none' | 'waiting' | 'building' | 'wrong' | 'unsure'} kind  'none' unless play is going on. 'building': some
 *   keys of a chord are there and the others have not come within half a second. A chord struck at once or nearly so
 *   goes from 'waiting' to the next step without it. 'wrong' and 'unsure' last a few seconds, or until the next strike
 *   is judged; not everything they say is counted in `results`: a key that may be the player going on with the song is
 *   once the step has been struck after all, a sound that was hardly a try never
 * @property {number[]} have  keys of the step that count so far
 * @property {number[]} missing  keys of the step not heard yet; empty when that is not known
 * @property {number[]} wrong  the keys heard instead; may be empty: wrong, but not known which
 * @property {number} tries  unsure tries at this step that count so far. In a loud room they lapse after a while
 * @property {number} of  tries that move play on; 0 is never
 */

/**
 * @typedef {object} SoundCheck
 * @property {Array<{ midi: number, state: 'done' | 'now' | 'todo' | 'missed', tries: number }>} keys  from low to high
 * @property {CheckChord | null} chord  what is asked for after them; null for a song without a chord, and where hardly a key was heard
 * @property {'none' | 'quiet' | 'good' | 'loud'} level  of the keys struck; 'none' also where none of them stood out of the room
 * @property {boolean} noisy  noise in the room costs strikes
 * @property {Array<{ label: string, text: string }>} findings
 * @property {Array<{ id: string, label: string, selected: boolean }>} devices  empty when there is no choice
 * @property {boolean} finished  every key is done or missed, and so is the chord
 */

/**
 * The chord of the sound check: one that practice will ask for.
 *
 * @typedef {object} CheckChord
 * @property {Array<{ midi: number, hand: 'R' | 'L' }>} keys  from low to high
 * @property {'done' | 'now' | 'todo' | 'missed'} state
 * @property {number} tries  strikes that were not all of it
 * @property {number[]} have  its keys that came through at the last strike
 * @property {number[]} missing  those that did not; empty when that is not known
 * @property {boolean} building  the last strike was one key more: it is found key by key
 * @property {number[]} lost  once it is 'missed', the keys that came through at none of its strikes
 */

/**
 * One pass over a stretch, counted. The counts are those of the marks in `bars`.
 *
 * @typedef {object} SummaryView
 * @property {string} title  the section, the looped bars ('Bars 7 to 8') or the song
 * @property {'mic' | 'midi' | 'keys'} input  what the pass was judged by. By microphone a missed step is one that was
 *   not heard; the exact inputs know that it was not played
 * @property {number} steps
 * @property {number} confirmed  the early and the late ones included
 * @property {number} unconfirmed
 * @property {number} moved  moved on by the player with nothing heard
 * @property {number} missed
 * @property {number} early
 * @property {number} late
 * @property {number} wrong  wrong strikes on the way
 * @property {boolean} timed  early, late and missed mean something
 * @property {Array<{ bar: number, label: string, steps: Array<{ step: number, status: string, wrong: number }> }>} bars
 *   every step of the stretch, bar by bar; the label of a pickup bar is 'P'
 * @property {Spot[]} spots  the hardest bars, worst first, at most three
 * @property {{ section: number, name: string } | null} next  what 'next' would play; null at the end of the song
 * @property {{ confirmed: number, steps: number } | null} best  the best earlier pass over the same stretch
 * @property {number} replay  how many seconds there are to hear again, whole; 0 for none
 * @property {number} takes  how many recordings there are of this song, that of this very pass included; 0 where there is no other
 */

/**
 * @typedef {object} Spot  one hard bar, or two that are neighbours
 * @property {number} step  its first step that cost something
 * @property {number} bar  the bar of that step
 * @property {string} names  its hard steps by their keys, 'A\u266d G A\u266d+C', in the names chosen
 * @property {string} text  what happened, '4 moved on \u00b7 1 not confirmed'
 * @property {number} from  the steps to loop
 * @property {number} to
 */

/**
 * An input that could not be started, or that was lost.
 *
 * @typedef {object} Trouble
 * @property {string} code
 * @property {string} message
 * @property {string} hint  what to do about it
 * @property {string} detail  for a bug report; may be empty
 * @property {boolean} canRetry  asking again can help
 * @property {'' | 'permissions' | 'copy' | 'open'} fix  what does help, before asking again: a tap that opens the permissions of the
 *   page around this one, that copies `link`, or that opens it; '' for nothing of the kind
 * @property {string} link  the address at which this page gets a microphone, for 'copy' and 'open'; '' otherwise
 * @property {Array<'mic' | 'midi' | 'keys' | 'listen' | 'stay'>} ways  how to go on without it. 'mic' where the trouble is with
 *   MIDI, and where it is with the microphone that was picked and not with all of them: there it means another one. 'stay' alone
 *   where nothing has been tried yet, and it is the first thing said that this page gets no microphone where it is
 */

/**
 * What the sheet over the page shows: the menu, the songs, or the recordings.
 *
 * @typedef {object} Menu
 * @property {'menu' | 'songs' | 'takes'} at  which of the three is open
 * @property {Array<{ index: number, letter: string, name: string, from: number, to: number, bars: string, done: number,
 *   current: boolean }>} sections  the map of the song: first and last step, the bars as text ('1\u20139'), the share of
 *   the best pass that was confirmed (0 to 1). Empty while there is no chart. The parts of a song that names no sections
 *   are called by their bars: the name 'Bars 9\u201316' already says what `bars` says
 * @property {'' | 'left' | 'right'} noHand  the hand this song has no notes for: it cannot be chosen
 * @property {SongEntry[]} songs  those the person has opened from files, the one last used first
 * @property {string} importError  why a file chosen last could not be used, or some of them; '' again once the songs have been left
 * @property {string} imported  what came of the files chosen last, where that is not to be seen otherwise: '3 songs added.' It goes
 *   with `importError`
 * @property {boolean} importBusy
 * @property {string} noLyrics  why there are no words to show; '' where the song has some
 * @property {string} tuning  what the app measured of the piano; '' until it has
 * @property {string} storage  why nothing can be kept between visits; '' when it can
 * @property {string} screenNote  that the screen may go dark here; '' where it is kept awake
 * @property {number} replay  how many seconds there are to hear again, whole: over 'practice' and 'summary'. 0 for none
 * @property {TakeEntry[]} takes  what has been recorded of the song on the stand, the newest first, those included that last only
 *   until the page is closed. The one that is being recorded is not among them. Empty while there is no song
 * @property {{ count: number, songs: number, bytes: number, limit: number }} room  what is kept in this browser of all songs: how many
 *   recordings, of how many songs, the bytes they take, and how many they may take
 * @property {string} takesNote  why recordings cannot be kept, or what of the last one could not be; '' otherwise
 * @property {string} reading  the id of the recording that was chosen and is being read, once that has lasted 0.3 s; '' otherwise
 * @property {number} now  the time, milliseconds since 1970: what 'Today' and 'Yesterday' are told from
 * @property {AsApp} app
 * @property {string} version
 */

/**
 * @typedef {object} AsApp  the page as an app of the device
 * @property {boolean} kept  all its files are on the device: it opens without a connection too
 * @property {'' | 'ask' | 'by-hand'} install  how it can be installed: the browser asks when it is told to, or the person finds
 *   it in the browser's menu. '' where neither is so, or it is installed already
 * @property {boolean} update  a new version is on the device and comes with the next load
 */

/**
 * @typedef {object} SongEntry  one song of the list
 * @property {string} id
 * @property {string} title
 * @property {boolean} current  it is the one in use
 * @property {number} seconds  how long it is at the written tempo; 0 where that is not known
 * @property {boolean} lyrics  it has words
 * @property {boolean} kept  it is there on a later visit too. False where it could not be written down, for want of room or otherwise
 * @property {number} takes  how many recordings there are of it, those included that last only until the page is closed
 */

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
 * @property {number} wrong  how many wrong keys were struck in that round, or so far
 * @property {number} rounds  how often the stretch was played to its end; 0 where it was broken off before that
 * @property {boolean} kept  it is there on a later visit too, if only its beginning. False for one that can be heard only until the page
 *   is closed
 */

/**
 * What the person did, as the view reports it (`onAction`). An action that makes no sense where the app is does
 * nothing. 'start', 'listen', 'retry' and 'permissions' must come straight from a tap: the browser gives sound and the
 * microphone only then.
 *
 * @typedef {{ type: 'start', input: 'mic' | 'midi' | 'keys' }} StartAction  chooses an input and starts it. 'mic' on the
 *   trouble page of a picked microphone forgets the pick and starts the one the browser gives; the sound check, where the
 *   list is, follows. ('retry' asks for the picked one again)
 * @typedef {{ type: 'listen' }} ListenAction  "Just listen": plays the song without any input
 * @typedef {{ type: 'retry' }} RetryAction  tries the input of the trouble page again
 * @typedef {{ type: 'permissions' } | { type: 'copy-link' } | { type: 'stay' }} WayOutAction  what `trouble.fix` and the way 'stay'
 *   offer: to open the permissions, to copy the link, and to go on to the first page
 * @typedef {{ type: 'soundcheck-skip' } | { type: 'soundcheck-done' } | { type: 'soundcheck-again' }} CheckAction
 * @typedef {{ type: 'pick-mic', id: string }} PickMicAction  the microphone to use, from now on and on later visits
 *
 * @typedef {{ type: 'main' }} MainAction  the big button. Follow: "I played it". Play-along and listen: start, pause,
 *   continue. Paused: continue. On the summary: the next stretch, or this one again
 * @typedef {{ type: 'pause' }} PauseAction  Space, and in follow a button of its own: pauses, and otherwise does what the big
 *   button does. A pause of the player's lasts until the player ends it: the menu, opened and closed, does not
 * @typedef {{ type: 'forward' }} ForwardAction  right arrow, pedal. Follow: as 'main'. Otherwise one bar on
 * @typedef {{ type: 'back' }} BackAction  left arrow, pedal: to the start of the bar, or of the one before
 * @typedef {{ type: 'seek', step: number }} SeekAction
 * @typedef {{ type: 'section', index: number }} SectionAction  to the start of a section; closes the menu
 * @typedef {{ type: 'loop-spot', from: number, to: number }} LoopSpotAction  goes round these steps, from the first of
 *   them, in whichever mode: from the summary, the practice screen or the menu, which it closes. Turns `loop` on
 * @typedef {{ type: 'again' } | { type: 'next' }} SummaryAction
 * @typedef {{ type: 'replay', open: boolean, id?: string }} ReplayAction  hears again what was played: from the summary, and from the
 *   menu over it or over practice that is not going on. With `id` a recording of the list, from every screen on which the menu opens;
 *   without it the pass just played, also where a recording of the list is being heard. It plays at once, from its beginning, or,
 *   where the stretch went round, from that of the last round that was finished; told to open once more it does so again. Closed, the
 *   page is what it was, practice paused by the player; opened from the list, the list is open again. While it is open 'main' and
 *   'pause' pause it and go on (and after its end play it again), 'back' and 'forward' go a bar back or on, 'seek' and 'section' to
 *   where that was played. The menu, opened, pauses it. A setting that only changes what is seen leaves it open; any other, and
 *   whatever begins something else, closes it first and is then done as from there
 * @typedef {{ type: 'rename-take', id: string, name: string }} RenameTakeAction  '' takes its name away
 * @typedef {{ type: 'forget-take', id: string }} ForgetTakeAction  deletes a recording, with a name or without
 * @typedef {{ type: 'forget-takes', all: boolean }} ForgetTakesAction  deletes those of the song on the stand, or all there are; those
 *   with a name too
 *
 * @typedef {{ type: 'menu', open: boolean, at?: 'menu' | 'songs' | 'takes' }} MenuAction  on every screen; opening it pauses play.
 *   `at`: which sheet, the menu where it is left out; while one is open it goes to the other. Without a song there is nothing for
 *   'takes' to show: it is the menu then
 * @typedef {{ type: 'set', key: string, value: * }} SetAction  a key of Settings and its new value, on every screen. 'score',
 *   'lyrics', 'names', 'chordNames', 'fingers' and 'theme' change what is seen and leave play alone
 * @typedef {{ type: 'both-hands' }} BothHandsAction  the no to `practice.offer`: play goes on as it was
 * @typedef {{ type: 'import', files: File[] }} ImportAction  MIDI files, chosen or dropped on the page. They are read and kept; one
 *   alone comes into use at once, which closes the songs
 * @typedef {{ type: 'song', id: string }} SongAction  takes a song of the list into use; closes the songs
 * @typedef {{ type: 'rename-song', id: string, title: string }} RenameSongAction
 * @typedef {{ type: 'forget-song', id: string }} ForgetSongAction  deletes a song, with its place, its best passes and its recordings
 * @typedef {{ type: 'install' } | { type: 'update' }} AsAppAction  has the browser ask whether to install the page, straight
 *   from a tap; loads the page again, as the new version of it
 *
 * @typedef {{ type: 'key', midi: number, down: boolean, velocity?: number }} KeyAction  a key on the screen or of the
 *   letter rows; heard while the input is 'keys'
 *
 * @typedef {StartAction | ListenAction | RetryAction | WayOutAction | CheckAction | PickMicAction | MainAction | PauseAction |
 *   ForwardAction | BackAction | SeekAction | SectionAction | LoopSpotAction | SummaryAction | ReplayAction | RenameTakeAction |
 *   ForgetTakeAction | ForgetTakesAction | MenuAction | SetAction | BothHandsAction | ImportAction | SongAction |
 *   RenameSongAction | ForgetSongAction | AsAppAction | KeyAction} Action
 */

export {};
