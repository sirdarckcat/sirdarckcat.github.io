// Plays the events of playback.js through the synth by the audio clock: the whole song in listen mode, the other
// hand in play-along.
//
// Nothing here has a timer. The page calls pump(now) on every animation frame, and each call hands the synth the
// events that fall due within the next third of a second, each with its time on the audio clock. That is what
// playback.js and synth.js ask for: events in the order of the list (a release only lets go of a strike the
// synth already knows), a little ahead (a note is put on its beat by the clock, not by when a frame happened to
// run), never the whole song at once.
//
// The song has its own clock, in seconds at the written tempo: song = anchorSong + (now - anchorNow) * tempo.
// - Starting in the middle: events before the start are not sent, and the pedal is put where the last pedal event
//   before the start left it.
// - Pausing, seeking and changing the tempo silence the synth (allOff, which also takes away what was scheduled
//   and has not sounded) and start again from the place with a new anchor. allOff takes count-in clicks with it
//   too, so in play-along the page stops the transport before it schedules the clicks of a new count-in.
// - A stretch that ends before the song does is closed tidily: the keys still down are let go and the pedal
//   lifted at its end, on the clock, so nothing rings into the silence or into the next round of a loop.

const AHEAD = 0.35; // s of audio time scheduled in advance: twenty frames, half of them dropped
// A start is put this far in the future, so that its first notes are scheduled like all the others and not "now".
const LEAD = 0.06; // s
const ROUND_GAP = 0.4; // s of silence before a loop starts again: a breath, and time for the dampers
// How far the clock being followed may be from where this one expects it before the song is anchored afresh. A
// frame's jitter in reading two clocks is a millisecond or two; a seek or a count-in is far more.
const SLIP = 0.03; // s
const MAX_ROUNDS_PER_PUMP = 4; // a loop too short to hear is not played round and round within one frame

/**
 * Creates a transport over a synth.
 *
 * @param {object} options
 * @param {object} options.synth  as synth.js makes it: `noteOn(midi, velocity, when)`, `noteOff(midi, when)`,
 *   `pedal(down, when)` and `allOff()` are used
 * @returns {{
 *   load: (playback: object | null, span?: { from?: number, to?: number, loop?: boolean }) => void,
 *   play: (songTime: number, now: number) => void,
 *   follow: (songTime: number, now: number, tempo: number, notBefore?: number) => void,
 *   pump: (now: number) => { songTime: number, ended: boolean, rounds: number },
 *   pause: (now: number) => void,
 *   stop: () => void,
 *   seek: (songTime: number, now: number) => void,
 *   setTempo: (tempo: number, now: number) => void,
 *   songTimeAt: (now: number) => number,
 *   playing: boolean, position: number, tempo: number, rounds: number }}
 *
 * Every `now` is a reading of the audio clock the synth plays on (`audioContext.currentTime`), in seconds; song
 * times are seconds at the written tempo, as playback.js and chart.js count them.
 *
 * - `load(playback, span)` says what to play: the result of createPlayback, or null for nothing. `span` is the
 *   stretch: song times `from` (0 when left out) and `to` (the end of the song and whatever comes after its last
 *   note when left out or Infinity), and whether to go round (`loop`; it needs a finite `to`). Loading stops play
 *   and puts the position at `from`.
 * - `play(songTime, now)` starts the song from `songTime` (clamped into the span), 60 ms after `now`. Whatever
 *   was sounding is silenced first.
 * - `pump(now)` schedules what falls due in the next 0.35 s; call it every animation frame while playing. It
 *   answers where the song is, whether it has ended (the end of the span was reached and no loop was asked for:
 *   play has stopped by itself, with the position at the end), and how many times a loop has come round so far.
 *   When a loop comes round the keys still down are let go and the pedal lifted at its end, and the stretch
 *   starts again 0.4 s later.
 * - `pause(now)` silences the synth and keeps the place; `play(position, now)` takes it up again.
 *   `stop()` forgets that anything was playing, the place included (back to `from`), and silences the synth if
 *   this transport has handed it anything since it was last silenced; so does `load`.
 * - `seek(songTime, now)` moves the place; while playing, play goes on from there.
 * - `setTempo(tempo, now)` sets the fraction of the written tempo (0.1 to 4; anything else is ignored). The song
 *   does not jump: while playing it carries on from where it is, at the new tempo.
 * - `follow(songTime, now, tempo, notBefore)` is for a song clock that somebody else keeps (the practice
 *   session's, in play-along): it says where that clock is now, and this transport keeps to it, anchoring afresh
 *   whenever the two are more than 30 ms apart (a start, a seek, a count-in) or the tempo is another. It then
 *   pumps. Events before `notBefore` are never sent: a count-in runs through the bars before the step play
 *   starts at, and those are not to be heard. An anchor taken before anything has been handed to the synth
 *   silences nothing, so the clicks of a count-in that were scheduled meanwhile stay.
 * - `songTimeAt(now)` is the song clock: while playing it runs, otherwise it stands at `position`.
 * - `playing`, `position` (the place while not playing), `tempo` and `rounds` are getters.
 */
export function createTransport({ synth }) {
  let playback = null;
  let from = 0;
  let to = Infinity;
  let looping = false;
  let tempo = 1;
  let playing = false;
  let position = 0; // where the song stands while not playing
  let anchorSong = 0;
  let anchorNow = 0;
  let cursor = 0; // song time up to which events have been handed to the synth
  let rounds = 0;
  // A loop is anchored for its next round while the last notes of this one are still to sound. Until that round
  // begins, the song is where the old anchor has it: { song, now, tempo, until }.
  let handover = null;
  let pedalDown = false; // as the synth has been told
  const down = new Set(); // keys struck and not yet let go, as the synth has been told
  // Whether the synth has been handed anything since it was last silenced. Silencing takes count-in clicks with
  // it, so it is only done when there is something of this transport's to take away.
  let sent = false;

  const songAt = (now) => anchorSong + (now - anchorNow) * tempo;
  const clockOf = (songTime) => anchorNow + (songTime - anchorSong) / tempo;
  const inSpan = (songTime) => Math.min(Number.isFinite(to) ? to : Infinity, Math.max(from, Number.isFinite(songTime) ? songTime : from));

  // Where the pedal is at a moment of the song: where the last pedal event before it left it.
  function pedalAt(songTime) {
    if (!playback) return false;
    const events = playback.events;
    let lo = 0;
    let hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].time < songTime) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo - 1; i >= 0; i--) if (events[i].type === 'pedal') return events[i].down;
    return false;
  }

  function send(event) {
    const when = clockOf(event.time);
    sent = true;
    if (event.type === 'on') {
      synth.noteOn(event.midi, event.velocity, when);
      down.add(event.midi);
    } else if (event.type === 'off') {
      synth.noteOff(event.midi, when);
      down.delete(event.midi);
    } else if (event.type === 'pedal') {
      synth.pedal(event.down, when);
      pedalDown = event.down;
    }
  }

  // Lets go of everything at a moment of the audio clock, without touching what sounds before it.
  function release(when) {
    for (const midi of down) synth.noteOff(midi, when);
    down.clear();
    if (pedalDown) synth.pedal(false, when);
    pedalDown = false;
  }

  function silence() {
    synth.allOff();
    down.clear();
    pedalDown = false;
    sent = false;
  }

  // Puts the song at `songTime` at the moment `when` of the audio clock, the pedal as it stands there.
  function anchor(songTime, when, floor) {
    anchorSong = songTime;
    anchorNow = when;
    cursor = Math.max(songTime, floor);
    if (pedalAt(cursor)) {
      synth.pedal(true, Math.max(when, clockOf(cursor)));
      pedalDown = true;
      sent = true;
    }
  }

  function schedule(now) {
    if (!playback) return false;
    for (let round = 0; round <= MAX_ROUNDS_PER_PUMP; round++) {
      const horizon = songAt(now + AHEAD);
      const until = Math.min(horizon, to);
      if (until > cursor) {
        for (const event of playback.between(cursor, until)) send(event);
        cursor = until;
      }
      if (horizon < to) return false;
      // The end of the stretch is within reach: close it on the clock.
      const end = clockOf(to);
      release(end);
      if (!looping || round === MAX_ROUNDS_PER_PUMP) return true;
      rounds += 1;
      handover = { song: anchorSong, now: anchorNow, tempo, until: end + ROUND_GAP };
      anchor(from, end + ROUND_GAP, from);
    }
    return true;
  }

  // Where the song is heard to be: what the page shows. A start lies a little ahead of the clock (LEAD), and until it has come
  // the song stands at the place it starts from: a moment before that place is in another step, on another page of the music.
  function heardAt(now) {
    if (handover && now < handover.until) return inSpan(handover.song + (now - handover.now) * handover.tempo);
    handover = null;
    return inSpan(songAt(Math.max(now, anchorNow)));
  }

  function play(songTime, now) {
    silence();
    playing = true;
    handover = null;
    anchor(inSpan(songTime), now + LEAD, from);
  }

  function pump(now) {
    if (!playing) return { songTime: position, ended: false, rounds };
    const closed = schedule(now);
    // Without an end of its own the song is over when its last event has sounded.
    const last = playback && playback.events.length ? playback.events[playback.events.length - 1].time : 0;
    const over = Number.isFinite(to) ? closed && !looping && songAt(now) >= to : !playback || songAt(now) > last;
    if (!over) return { songTime: heardAt(now), ended: false, rounds: handover ? rounds - 1 : rounds };
    playing = false;
    position = Number.isFinite(to) ? to : Math.max(from, last);
    down.clear();
    pedalDown = false;
    return { songTime: position, ended: true, rounds };
  }

  return {
    load(next, span = {}) {
      if (sent) silence();
      playback = next || null;
      from = Number.isFinite(span.from) ? Math.max(0, span.from) : 0;
      to = Number.isFinite(span.to) && span.to > from ? span.to : Infinity;
      looping = Boolean(span.loop) && Number.isFinite(to);
      playing = false;
      handover = null;
      position = from;
      rounds = 0;
    },
    play,
    pump,
    follow(songTime, now, rate, notBefore = -Infinity) {
      if (!playback || !Number.isFinite(songTime)) return;
      const scale = Number.isFinite(rate) && rate > 0 ? rate : tempo;
      if (!playing || scale !== tempo || Math.abs(songAt(now) - songTime) > SLIP) {
        if (sent) silence();
        tempo = scale;
        playing = true;
        handover = null;
        anchor(songTime, now, Number.isFinite(notBefore) ? notBefore : -Infinity);
      }
      schedule(now);
    },
    pause(now) {
      if (!playing) return;
      position = heardAt(now);
      playing = false;
      handover = null;
      silence();
    },
    stop() {
      if (sent) silence();
      playing = false;
      handover = null;
      position = from;
    },
    seek(songTime, now) {
      if (playing) play(songTime, now);
      else position = inSpan(songTime);
    },
    setTempo(next, now) {
      if (!Number.isFinite(next) || next < 0.1 || next > 4 || next === tempo) return;
      const at = playing ? heardAt(now) : position;
      tempo = next;
      if (playing) play(at, now);
    },
    songTimeAt(now) {
      return playing ? heardAt(now) : position;
    },
    get playing() {
      return playing;
    },
    get position() {
      return position;
    },
    get tempo() {
      return tempo;
    },
    get rounds() {
      return rounds;
    },
  };
}
