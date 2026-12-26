// What the synth has to do to play a chart, as plain data: every strike of a key, every release
// and every move of the sustain pedal, each with its time. Listen mode plays all of it; an
// accompaniment plays only the hand that is not being practised. Nothing here makes a sound,
// reads a clock or sets a timer: the page maps the times to its audio clock and calls the synth.

const SOUNDS = ['all', 'practised', 'context'];

// A song's velocities are MIDI's, 1 to 127. The synth takes 0 to 1 and treats anything not above
// 0 as a release, so 127 is its 1 and the softest strike, 1, stays a strike. midi-in.js scales
// the keys of a MIDI keyboard the same way, so the synth plays the song as it would play someone
// playing it.
const FULL_VELOCITY = 127;
// For a note whose velocity is not known (a chart made by hand): what the synth takes when it
// is given none.
const DEFAULT_VELOCITY = 0.7;

// No key comes up sooner than this after its strike, however short the note is written: a 64th
// note is 32 ms at 116 BPM, and less the faster the song. Held for 60 ms, a note carries within
// 2 dB of the energy of one held for 128 ms, about a sixteenth at that tempo (measured on the
// sound synth.js renders, from the bass to the top), and 32nds there, of 64 ms, keep their
// written length.
const MIN_LENGTH = 0.06; // s
// A key that is struck again comes up at least this long before the new strike. The synth lets
// go of the latest strike it has been told of at or before a release, so a release after the
// new strike silences the new note instead of the old one, and so does one at the very moment
// of the strike when the synth was told of the strike first (measured: the new note 27 to 56 dB
// down). Any time between the two, however short, keeps them apart, whether or not the synth
// knows of the new strike yet. A millisecond is far more than arithmetic on an audio clock can
// blur and far less than can be heard (the synth's damper takes 30 to 70 ms), and it is no more
// than many files already leave between notes that are repeated (a tick, 1.08 ms at 116 BPM and
// 480 ticks a beat), which therefore keep their written lengths.
const RESTRIKE_GAP = 0.001; // s

// What comes first among the events of one moment: the pedal, then the keys that come up, then
// the keys that go down. A pedal that goes down as a key comes up still catches the note (as
// chart.js and the synth both have it), and in this order that also holds for whoever takes
// the events one by one.
const TURN = { pedal: 0, off: 1, on: 2 };

/**
 * One thing for the synth to do at one moment of the song.
 * @typedef {object} PlaybackEvent
 * @property {number} time  when: seconds from tick 0 at the written tempo, as chart.tickToTime counts
 * @property {'on' | 'off' | 'pedal'} type  'on' strikes a key, 'off' lets go of it, 'pedal' moves
 *   the sustain pedal
 * @property {number} [midi]  the key (MIDI number): on 'on' and 'off' only
 * @property {number} [velocity]  how hard the key is struck, above 0 and up to 1: on 'on' only
 * @property {boolean} [down]  true when the pedal goes down, false when it comes up: on 'pedal' only
 */

/**
 * Lays a chart out as timed events for the synth. Pure data: no audio, no DOM, no timers. The
 * page maps each event's `time` to its audio clock (`when`) and calls
 * `synth.noteOn(midi, velocity, when)` for an 'on', `synth.noteOff(midi, when)` for an 'off' and
 * `synth.pedal(down, when)` for a 'pedal', in the order of the list: the synth lets go of a
 * strike only if it has been told of the strike before it is told of the release.
 *
 * Which notes. `sound` 'practised' takes the notes of the chart's steps (the hands being
 * practised), 'context' takes `chart.context` (the other hand; nothing when both are practised)
 * and 'all', the default, takes both: the whole arrangement, whichever hands the chart is for.
 * Every such note is one 'on' at the tick it is struck, so a rolled chord is played rolled. The
 * one exception: notes of the two hands on the same key at the same moment are one strike, with
 * the louder velocity and the later release. That is so whether the chart has them as two notes
 * (one hand practised, the other its context) or as one note of a step (both practised: see
 * Velocity), and whichever of them the song lists first. So 'all' is the same list whichever
 * hands the chart is for, with one reservation: where a key is struck twice within a 64th note
 * and buildChart makes one note of a step of the two strikes, that note is one strike here,
 * while the same two strikes in `context`, or in two steps, are two.
 *
 * Times are seconds at the written tempo, and every one is `chart.tickToTime` of a tick of the
 * song, except a release that was moved (see below). No event comes before time 0. The last one
 * is usually the release of the last note, exactly at `chart.duration`, and it can come later
 * still (a pedal that lifts after the last note, a short last note kept down for its 60 ms): a
 * loop over windows that stops at `chart.duration` has not sent it. `between(last, Infinity)`
 * gives what is left.
 *
 * Velocity. The chart's notes carry none: each note's is found in `chart.song.notes` by tick,
 * key and hand, and that MIDI velocity (1 to 127) is divided by 127, as midi-in.js does for a
 * MIDI keyboard. 127 is the synth's full 1; the softest, 1, stays above 0, which the synth would
 * take for a release; loudness and brightness then follow the synth's own curve. A note that has
 * no velocity in the song gets 0.7, the synth's own default, and so does one that is not in the
 * song at all. When `chart.hands` is 'both', a note of a step is looked up in the other hand as
 * well, at its own tick and key, and gets the louder of the two (0.7 for a hand without a
 * velocity): it may stand for both hands on its key and carries the hand of one only (see
 * buildChart). A note of a step that stands for two strikes of its key, one after the other, has
 * the velocity of the first. A song written by hand that has a note twice (the same tick, key
 * and hand) strikes it once, with the louder velocity.
 *
 * Releases. Every 'on' has exactly one 'off' for its key, later than itself and earlier than
 * the next 'on' of that key. It comes at the end of the note's written length, but
 * - no sooner than 60 ms after the strike, so that a 64th-note grace still sounds as a note, and
 * - at least 1 ms before the next strike of the same key (half-way between the two strikes when
 *   they are less than 2 ms apart), which wins over the 60 ms. So a key that is struck again
 *   while its earlier note is still held, as when one hand strikes a key the other is holding,
 *   is let go first, never after: the synth lets go of the latest strike it knows, and a late
 *   release would silence the new note. The earlier note ends there (chart.js counts the same
 *   way: a new strike starts the string afresh).
 * Only notes that are sounded count as strikes here: with 'context', a key of the practised
 * hand cuts nothing short. What rings on after a release is up to the pedal and the synth.
 *
 * Pedal. Each span of `chart.song.pedal` gives a 'pedal' event with `down` true at its `down`
 * tick and one with `down` false at its `up` tick, whatever `sound` is: the pedal belongs to the
 * performance. A chart without notes to sound still has the pedal's events; that of a song with
 * neither notes nor pedal has no events at all.
 *
 * Order. The events are sorted by time. At one time the pedal's moves come first (up before
 * down), then the 'off's, then the 'on's, each kind by key from the bass up.
 *
 * Starting in the middle. Events before the starting point are simply not sent; the synth
 * ignores a release without a strike. The pedal's position there is that of the last 'pedal'
 * event before it (up when there is none).
 *
 * @param {import('./chart.js').Chart} chart  as buildChart returns it; it is not changed, and
 *   the events do not follow later changes to it. A transposed chart plays transposed. Everything
 *   is laid out here, once (a few milliseconds for a song, a quarter of a second for 100 000
 *   notes): make one playback for a chart and a sound and keep it.
 * @param {{ sound?: 'all' | 'practised' | 'context' }} [options]
 * @returns {{
 *   events: ReadonlyArray<Readonly<PlaybackEvent>>,
 *   between: (from: number, to: number) => Array<Readonly<PlaybackEvent>> }}
 *   `events` is the whole list in playing order. The list and its events are frozen: the same
 *   objects are handed out again and again.
 *   `between(from, to)` gives the events with `from <= time < to`, in order, as a new list of
 *   those objects. Windows that follow on from each other (the `to` of one is the `from` of the
 *   next) give every event exactly once. It is meant to be called every animation frame: the
 *   window is found by binary search and nothing is allocated but the list returned. A window
 *   that is empty or backwards, or a bound that is not a number, gives an empty list; -Infinity
 *   and Infinity are fine.
 * @throws {RangeError} when `sound` is not one of the three values
 */
export function createPlayback(chart, { sound = 'all' } = {}) {
  if (!SOUNDS.includes(sound)) {
    throw new RangeError(`sound must be "all", "practised" or "context", not ${JSON.stringify(sound)}.`);
  }
  const { song, tickToTime } = chart;

  // How hard the song strikes each key: by tick, key and hand. A song written by hand may have
  // such a note twice, and then the louder counts, as it does wherever one moment has two notes
  // for one key.
  const velocities = new Map();
  const noteId = (tick, midi, hand) => `${tick}:${midi}:${hand}`;
  for (const { tick, midi, hand, vel } of song.notes) {
    const id = noteId(tick, midi, hand);
    const velocity = vel > 0 ? Math.min(1, vel / FULL_VELOCITY) : DEFAULT_VELOCITY;
    velocities.set(id, Math.max(velocity, velocities.get(id) ?? 0));
  }
  // No velocity is 0 (that would be a release), so 0 can stand for a note the song does not have.
  const velocityOf = (note, hand) => velocities.get(noteId(note.tick, note.midi, hand)) ?? 0;
  // With both hands practised the chart makes one note of the two hands' notes on a key, with the
  // hand of the first of them (at one tick, of the one the song lists first), so what the other
  // hand strikes there is found under that hand's name. Looked up under the one hand only, a key
  // the two hands strike together would be as loud as whichever of them the song lists first, and
  // where that is the softer one, softer than it is with one hand practised.
  const otherHandToo = chart.hands === 'both';
  const velocityOfStepNote = (note) => {
    const own = velocityOf(note, note.hand);
    return otherHandToo ? Math.max(own, velocityOf(note, note.hand === 'L' ? 'R' : 'L')) : own;
  };

  const strikes = [];
  const strike = (note, velocity) => {
    strikes.push({
      midi: note.midi,
      time: tickToTime(note.tick),
      release: tickToTime(note.tick + note.dur),
      velocity: velocity || DEFAULT_VELOCITY,
    });
  };
  if (sound !== 'context') for (const step of chart.steps) for (const note of step.notes) strike(note, velocityOfStepNote(note));
  if (sound !== 'practised') for (const note of chart.context) strike(note, velocityOf(note, note.hand));
  // Key by key, each key's strikes in order: what a strike has to give way to is the next one
  // of its own key.
  strikes.sort((a, b) => a.midi - b.midi || a.time - b.time);

  const events = [];
  for (let i = 0; i < strikes.length; ) {
    const { midi, time } = strikes[i];
    let { velocity, release } = strikes[i];
    let next = i + 1;
    // One key has one set of strings: two hands on it at once are one strike.
    for (; next < strikes.length && strikes[next].midi === midi && strikes[next].time === time; next++) {
      velocity = Math.max(velocity, strikes[next].velocity);
      release = Math.max(release, strikes[next].release);
    }
    let off = Math.max(release, time + MIN_LENGTH);
    if (next < strikes.length && strikes[next].midi === midi) {
      const again = strikes[next].time;
      off = Math.min(off, again - Math.min(RESTRIKE_GAP, (again - time) / 2));
    }
    events.push({ time, type: 'on', midi, velocity }, { time: off, type: 'off', midi });
    i = next;
  }
  for (const { down, up } of song.pedal ?? []) {
    events.push({ time: tickToTime(down), type: 'pedal', down: true }, { time: tickToTime(up), type: 'pedal', down: false });
  }
  events.sort(
    (a, b) => a.time - b.time || TURN[a.type] - TURN[b.type] || (a.type === 'pedal' ? Number(a.down) - Number(b.down) : a.midi - b.midi)
  );
  for (const event of events) Object.freeze(event);
  Object.freeze(events);

  // The times once more, as bare numbers side by side: all that the search reads on every frame.
  const times = Float64Array.from(events, (event) => event.time);
  // How many events come before `time`: the index of the first one at or after it.
  const countBefore = (time) => {
    let low = 0;
    let high = times.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (times[middle] < time) low = middle + 1;
      else high = middle;
    }
    return low;
  };

  return {
    events,
    // The comparison also turns away a bound that is not a number, which the search could not place.
    between: (from, to) => (from < to ? events.slice(countBefore(from), countBefore(to)) : []),
  };
}
