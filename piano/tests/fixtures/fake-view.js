// A view that draws nothing. It keeps every Model the controller hands it, checks each one against the shapes of
// model.js (checkModel, the one checker), and lets a test send actions as a person would cause them.
//
// Plain ES module without imports, so that the same file serves the Node tests and the page of the browser test.

const SCREENS = ['loading', 'empty', 'start', 'soundcheck', 'practice', 'summary', 'trouble'];
const THEMES = ['auto', 'light', 'dark'];
const SCORES = ['names', 'staff'];
const NAMES = ['letters', 'solfege'];
const MODES = ['follow', 'along', 'listen'];
const HANDS = ['both', 'right', 'left'];
const INPUTS = ['mic', 'midi', 'keys'];
const SOURCES = ['mic', 'midi', 'keys', 'none'];
const STATUSES = ['off', 'starting', 'listening', 'paused', 'recovering', 'error'];
const STATES = ['ready', 'countin', 'playing', 'paused', 'finished'];
const RESULTS = ['pending', 'hit', 'early', 'late', 'miss', 'skipped', 'unconfirmed'];
const VERDICTS = ['waiting', 'building', 'wrong', 'unsure', 'none'];
const KEY_STATES = ['done', 'now', 'todo', 'missed'];
const LEVELS = ['none', 'quiet', 'good', 'loud'];
const WAYS = ['mic', 'midi', 'keys', 'listen', 'stay'];
const SAYS = ['', 'asks', 'allowed', 'refused', 'never'];
const FIXES = ['', 'permissions', 'copy', 'open'];
const RECORDING = ['device', 'page', 'off'];
const SHEETS = ['menu', 'songs', 'takes'];
const SWITCHES = [
  'through', 'loop', 'octaves', 'accompany', 'headphones', 'clicks', 'keySounds', 'replay', 'chordNames', 'lyrics', 'fingers',
];
const SETTING_KEYS = ['mode', 'hands', 'input', 'tempo', 'autoAdvance', 'transpose', 'score', 'names', 'theme', ...SWITCHES];
const MODEL_KEYS = [
  'screen', 'theme', 'song', 'chart', 'settings', 'input', 'start', 'practice', 'soundcheck', 'summary', 'trouble', 'replay', 'recording',
  'opening', 'menu', 'notice',
];
const PRACTICE_KEYS = [
  'revision', 'step', 'results', 'range', 'section', 'state', 'countIn', 'verdict', 'lastAdvance', 'offer', 'message',
];
const SUMMARY_KEYS = [
  'title', 'input', 'steps', 'confirmed', 'unconfirmed', 'moved', 'missed', 'early', 'late', 'wrong', 'timed', 'bars', 'spots', 'next',
  'best', 'replay', 'takes',
];
const TAKE_KEYS = [
  'id', 'at', 'name', 'seconds', 'input', 'mode', 'hands', 'tempo', 'transpose', 'title', 'steps', 'confirmed', 'wrong', 'rounds',
  'kept',
];

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === 'string';
const isFilled = (value) => typeof value === 'string' && value !== '';
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isKey = (value) => Number.isInteger(value) && value >= 0 && value <= 127;
const isFlag = (value) => typeof value === 'boolean';
const sameKeys = (object, keys) => isObject(object) && Object.keys(object).sort().join() === keys.slice().sort().join();
const listOf = (value) => (Array.isArray(value) ? value : []);

// The small records of the Model, each as model.js has it.
const isWarning = (w) => isObject(w) && isText(w.code) && isFilled(w.message);
const isOffset = (value) => value === null || Number.isFinite(value);
const isResult = (r) => isObject(r) && RESULTS.includes(r.status) && isOffset(r.offset) && isCount(r.wrong) && isCount(r.unclear);
const isCheckKey = (key) => isObject(key) && isKey(key.midi) && KEY_STATES.includes(key.state) && isCount(key.tries);
const CHORD_KEYS = ['keys', 'state', 'tries', 'have', 'missing', 'building', 'lost'];
const isChordKey = (key) => isObject(key) && isKey(key.midi) && (key.hand === 'R' || key.hand === 'L');
const isFinding = (f) => isObject(f) && isFilled(f.label) && isFilled(f.text) && !f.text.includes('!');
const isDevice = (d) => isObject(d) && isText(d.id) && isText(d.label) && isFlag(d.selected);
const isBar = (bar) => isObject(bar) && Number.isInteger(bar.bar) && isText(bar.label) && Array.isArray(bar.steps);
const isMark = (mark) => isObject(mark) && isCount(mark.step) && RESULTS.includes(mark.status) && isCount(mark.wrong);
const isSpot = (spot) => {
  if (!isObject(spot) || !isCount(spot.step) || !Number.isInteger(spot.bar)) return false;
  return isText(spot.names) && isText(spot.text) && isCount(spot.from) && isCount(spot.to);
};
const isBest = (best) => isObject(best) && isCount(best.confirmed) && isCount(best.steps);
const isSongEntry = (one) => {
  if (!isObject(one) || !isFilled(one.id) || !isFilled(one.title) || !Number.isFinite(one.seconds) || one.seconds < 0) return false;
  return isFlag(one.current) && isFlag(one.lyrics) && isFlag(one.kept) && isCount(one.takes);
};
const isTakeEntry = (one) => {
  if (!sameKeys(one, TAKE_KEYS) || !isFilled(one.id) || !isCount(one.at) || !isText(one.name) || !isFilled(one.title)) return false;
  if (!isCount(one.seconds) || one.seconds < 1 || !isCount(one.steps) || !isCount(one.confirmed)) return false;
  if (!isCount(one.wrong) || one.confirmed > one.steps) return false;
  if (!INPUTS.includes(one.input) || !['follow', 'along'].includes(one.mode) || !HANDS.includes(one.hands)) return false;
  return one.tempo >= 0.4 && one.tempo <= 1 && Math.abs(one.transpose) <= 12 && isCount(one.rounds) && isFlag(one.kept);
};
const isRoom = (room) => {
  if (!sameKeys(room, ['count', 'songs', 'bytes', 'limit']) || !Object.values(room).every((value) => value >= 0)) return false;
  return isCount(room.count) && isCount(room.songs) && room.songs <= room.count && (room.songs > 0) === (room.count > 0);
};
const isMapEntry = (section, i) => {
  if (!isObject(section) || section.index !== i || !isFilled(section.letter) || !isText(section.name)) return false;
  return isCount(section.from) && isCount(section.to) && isFilled(section.bars);
};

// Whether every note to strike says its finger, and every hand that plays has some, or none has one in a chart that says so. A chart never
// changes, so each is looked at once.
const lookedAt = new WeakSet();
function hasFingers(chart) {
  if (lookedAt.has(chart)) return true;
  const notes = chart.steps.flatMap((step) => listOf(isObject(step) && step.notes)).filter(isObject);
  const hasSome = (hand) => notes.every((note) => note.hand !== hand) || notes.some((note) => note.hand === hand && note.finger > 0);
  const isSaid = chart.fingered ? hasSome('R') && hasSome('L') : notes.every(({ finger }) => finger === 0);
  if (!isFlag(chart.fingered) || !isSaid || !notes.every(({ finger }) => isCount(finger) && finger <= 5)) return false;
  lookedAt.add(chart);
  return true;
}

/**
 * Checks a Model against model.js: every field present, every value of its kind, and the things that have
 * to agree with one another agreeing (the step inside its stretch, the summary's counts with its marks, exactly
 * the screen's own part filled in). What the state of play says of the rest it does not say in a replay, where the rest is of
 * then and the state of now. It never throws, whatever it is handed.
 *
 * @param {*} model  what the controller handed to render()
 * @returns {string[]} what is wrong with it, one sentence each; empty for a sound Model
 */
export function checkModel(model) {
  const problems = [];
  const need = (ok, what) => {
    if (!ok) problems.push(what);
    return Boolean(ok);
  };
  // The controller words these itself: plain, and never shouting. (Titles are the song's own and are not checked.)
  const worded = (text, where) => need(isText(text) && !text.includes('!'), `${where} must be text without an exclamation mark`);

  if (!need(isObject(model), 'the model must be an object')) return problems;
  const fields = Object.keys(model).join(', ');
  need(sameKeys(model, MODEL_KEYS), `the model must have exactly the fields ${MODEL_KEYS.join(', ')}; it has ${fields}`);
  const screen = String(model.screen);
  need(SCREENS.includes(model.screen), `screen "${screen}" is not a screen`);
  need(THEMES.includes(model.theme), `theme "${String(model.theme)}" is not a theme`);

  const { song, chart, settings, input, practice } = model;
  if (need(isObject(song), 'song must be an object')) {
    const songKeys = ['id', 'title', 'keyName', 'bpm', 'lyrics'];
    need(sameKeys(song, songKeys), `song must have ${songKeys.join(', ')}`);
    need(['id', 'title', 'keyName'].every((key) => isText(song[key])), 'song id, title and keyName must be text');
    need(Number.isFinite(song.bpm) && song.bpm >= 0, 'song.bpm must be a number');
    need(isFlag(song.lyrics), 'song.lyrics must be a boolean');
  }

  // The chart is chart.js's own; only what the rest of the Model leans on is looked at.
  const hasChart = isObject(chart);
  const steps = hasChart ? listOf(chart.steps) : [];
  const sections = hasChart ? listOf(chart.sections) : [];
  const count = steps.length;
  const stepAt = (index) => (isCount(index) && isObject(steps[index]) ? steps[index] : null);
  need(chart === null || hasChart, 'chart must be a chart or null');
  if (hasChart) {
    need(Array.isArray(chart.steps) && count > 0, 'a chart must have steps');
    need(Array.isArray(chart.sections) && sections.length > 0, 'a chart must have sections');
    need(Array.isArray(chart.bars), 'a chart must have bars');
    const isFingered = Array.isArray(chart.steps) && hasFingers(chart);
    need(isFingered, 'every hand that plays must have its fingers, 0 to 5, or the chart say that it has none');
    const sung = listOf(chart.lyrics);
    const isSung = (one) => isObject(one) && isFilled(one.text) && isCount(one.step) && one.step < count;
    need(Array.isArray(chart.lyrics) && sung.every(isSung), 'a chart must have lyrics, each with its step');
    need(isObject(song) && song.lyrics === sung.length > 0, 'song.lyrics must say whether the chart has any');
    need(isObject(song) && song.id !== '' && song.title !== '', 'with a chart the song must be named');
  }
  const chartWanted = !['loading', 'empty'].includes(model.screen);
  // The first thing said may come before there is a song, and with one.
  const isFirst = screen === 'trouble' && isObject(model.trouble) && listOf(model.trouble.ways).join() === 'stay';
  need(isFirst || hasChart === chartWanted, `on screen "${screen}" the chart must be ${hasChart ? 'null' : 'there'}`);

  if (need(sameKeys(settings, SETTING_KEYS), 'settings must have exactly the keys of Settings')) {
    const tempo = Number.isFinite(settings.tempo) ? settings.tempo : NaN;
    need(MODES.includes(settings.mode), 'settings.mode');
    need(HANDS.includes(settings.hands), 'settings.hands');
    need(INPUTS.includes(settings.input), 'settings.input');
    need(tempo >= 0.4 && tempo <= 1, 'settings.tempo must be 0.4 to 1');
    need(Math.abs(tempo * 20 - Math.round(tempo * 20)) < 1e-9, 'settings.tempo must be a step of 0.05');
    for (const key of SWITCHES) need(isFlag(settings[key]), `settings.${key} must be a boolean`);
    need(isCount(settings.autoAdvance), 'settings.autoAdvance must be a count');
    need(Number.isInteger(settings.transpose) && Math.abs(settings.transpose) <= 12, 'settings.transpose must be -12 to 12');
    need(SCORES.includes(settings.score), 'settings.score');
    need(NAMES.includes(settings.names), 'settings.names');
    need(THEMES.includes(settings.theme) && settings.theme === model.theme, 'settings.theme must be the theme');
  }

  const { start } = model;
  need((start !== null) === (screen === 'start'), 'start must be there on its own screen and nowhere else');
  if (start !== null && need(sameKeys(start, ['returning', 'place', 'host']), 'start must have returning, place and host')) {
    need(SAYS.includes(start.host), `start.host is ${start.host}`);
    need(isFlag(start.returning), 'start.returning must be a boolean');
    need(isText(start.place), 'start.place must be text');
  }

  const inputKeys = ['source', 'status', 'warnings', 'device', 'midiAvailable'];
  if (need(sameKeys(input, inputKeys), `input must have ${inputKeys.join(', ')}`)) {
    need(SOURCES.includes(input.source), `input.source "${String(input.source)}"`);
    need(STATUSES.includes(input.status), `input.status "${String(input.status)}"`);
    need(input.source !== 'none' || input.status === 'off', 'without a source the status must be off');
    need(Array.isArray(input.warnings) && input.warnings.every(isWarning), 'input.warnings');
    need(isText(input.device), 'input.device must be text');
    need(isFlag(input.midiAvailable), 'input.midiAvailable must be a boolean');
  }

  // Each screen's own part is there on that screen and nowhere else.
  const onPractice = model.screen === 'practice' || model.screen === 'summary';
  need((practice !== null) === onPractice, `practice must be ${onPractice ? 'there' : 'null'} on screen "${screen}"`);
  for (const part of ['soundcheck', 'summary', 'trouble']) {
    const wanted = model.screen === part;
    need((model[part] !== null) === wanted, `${part} must be ${wanted ? 'there' : 'null'} on screen "${screen}"`);
  }

  need(RECORDING.includes(model.recording), `recording "${String(model.recording)}"`);
  need(isObject(settings) && (model.recording === 'off') === !settings.replay, 'nothing is recorded exactly while the switch is off');

  const { replay } = model;
  const replayKeys = ['at', 'seconds', 'input', 'id', 'begun'];
  if (replay !== null && need(sameKeys(replay, replayKeys), `replay must have ${replayKeys.join(', ')}`)) {
    need(model.screen === 'practice', 'a replay is on the practice screen');
    need(isCount(replay.at) && isCount(replay.seconds) && replay.at <= replay.seconds, 'replay.at must be a whole second of it');
    need(replay.seconds > 0, 'a replay is a second long at least');
    need(INPUTS.includes(replay.input), 'replay.input must be what it was played on');
    need(isObject(settings) && settings.mode !== 'listen', 'nobody plays in listen mode, so there is no replay of it');
    const isNamed = isText(replay.id) && isCount(replay.begun) && (replay.id === '') === (replay.begun === 0);
    need(isNamed, 'replay.id and replay.begun must name a recording of the list, or be empty and 0');
    need(isObject(practice) && practice.state !== 'ready', 'a replay plays, is paused or is over');
    const isOver = isObject(practice) && practice.state === 'finished';
    need(!isOver || replay.at === replay.seconds, 'a replay that is over is at its end');
    need(replay.id !== '' || !isObject(model.menu) || model.menu.replay === replay.seconds, 'the menu offers the pass that is heard');
  }

  if (practice !== null && need(isObject(practice), 'practice must be an object') && hasChart) {
    need(sameKeys(practice, PRACTICE_KEYS), `practice must have exactly ${PRACTICE_KEYS.join(', ')}`);
    need(isCount(practice.revision), 'practice.revision must be a count');
    need(STATES.includes(practice.state), `practice.state "${String(practice.state)}"`);
    const finished = practice.step === count;
    const going = practice.state === 'playing' || practice.state === 'countin';
    need(isCount(practice.step) && practice.step <= count, 'practice.step must be a step, or the number of steps');
    const agrees = (practice.state === 'finished') === finished;
    need(replay || agrees, 'practice.step is the number of steps exactly when the stretch is finished');
    need(model.screen !== 'summary' || finished, 'on the summary the stretch is finished');
    const range = practice.range;
    const inOrder = isObject(range) && isCount(range.from) && isCount(range.to) && range.from <= range.to && range.to < count;
    if (need(inOrder, 'practice.range must be steps of the chart, in order') && !finished) {
      const inside = practice.step >= range.from && practice.step <= range.to;
      need(inside, `step ${String(practice.step)} must be inside the stretch ${range.from} to ${range.to}`);
    }
    if (inOrder && isObject(settings) && settings.mode === 'listen' && !settings.loop) {
      need(range.from === 0 && range.to === count - 1, 'listen mode has the whole song as its stretch unless the loop is on');
    }
    need(isCount(practice.section) && practice.section < sections.length, 'practice.section must be a section');
    const stepNow = finished ? null : stepAt(practice.step);
    if (stepNow) need(stepNow.section === practice.section, 'practice.section must be the section of the step');
    if (need(Array.isArray(practice.results) && practice.results.length === count, 'practice.results must have one entry per step')) {
      const bad = practice.results.findIndex((result) => !isResult(result));
      need(bad < 0, `practice.results[${bad}] is not { status, offset, wrong, unclear }`);
    }
    const countIn = practice.countIn;
    const counts = isObject(countIn) && [countIn.beat, countIn.of, countIn.barBeat].every(isCount);
    const fallen = counts && (countIn.barBeat > 0) === (countIn.beat > 0);
    const counting = fallen && countIn.beat <= countIn.of && countIn.barBeat <= countIn.beat;
    need(countIn === null || counting, 'practice.countIn must be { beat, of, barBeat } or null');
    need((countIn !== null) === (practice.state === 'countin'), 'practice.countIn is there exactly during a count-in');
    const verdict = practice.verdict;
    const verdictKeys = ['kind', 'have', 'missing', 'wrong', 'tries', 'of'];
    if (need(sameKeys(verdict, verdictKeys), `practice.verdict must have ${verdictKeys.join(', ')}`)) {
      need(VERDICTS.includes(verdict.kind), `verdict.kind "${String(verdict.kind)}"`);
      for (const list of ['have', 'missing', 'wrong']) {
        need(Array.isArray(verdict[list]) && verdict[list].every(isKey), `verdict.${list} must be keys`);
      }
      need(isCount(verdict.tries) && isCount(verdict.of), 'verdict.tries and verdict.of must be counts');
      need(replay || (isObject(settings) && verdict.of === settings.autoAdvance), 'verdict.of must be settings.autoAdvance');
      if (stepNow) {
        const stepKeys = listOf(stepNow.notes).map((note) => note && note.midi);
        const named = [...listOf(verdict.have), ...listOf(verdict.missing)];
        need(named.every((midi) => stepKeys.includes(midi)), 'verdict.have and verdict.missing must be keys of the step');
      }
      need(replay || going || verdict.kind === 'none', `while ${String(practice.state)} the verdict must be none`);
      need(!finished || verdict.kind === 'none', 'behind the last step the verdict must be none');
    }
    const last = practice.lastAdvance;
    const ended = isObject(last) && isCount(last.step) && last.step < count && RESULTS.includes(last.status) && last.status !== 'pending';
    need(last === null || ended, 'practice.lastAdvance must be { step, status } or null');
    worded(practice.message, 'practice.message');
    need(['', 'right', 'left'].includes(practice.offer), `practice.offer "${String(practice.offer)}"`);
    const offerable = practice.state === 'playing' && isObject(settings) && settings.mode === 'follow' && settings.hands === 'both';
    need(!practice.offer || offerable, 'one hand alone is offered only while follow waits for both');
    need(!practice.offer || replay === null, 'nobody is asked anything in a replay');
    need(!practice.offer || isFilled(practice.message), 'practice.message must ask what practice.offer offers');
  }

  const check = model.soundcheck;
  const checkKeys = ['keys', 'chord', 'level', 'noisy', 'findings', 'devices', 'finished'];
  if (check !== null && need(sameKeys(check, checkKeys), `soundcheck must have ${checkKeys.join(', ')}`)) {
    const list = listOf(check.keys);
    need(list.length >= 1 && list.length <= 4, 'the sound check asks for one to four keys');
    if (need(Array.isArray(check.keys) && list.every(isCheckKey), 'soundcheck.keys must be { midi, state, tries }')) {
      const asked = [...list, ...(isObject(check.chord) ? [check.chord] : [])];
      const over = asked.every((one) => one.state === 'done' || one.state === 'missed');
      need(list.every((key, i) => i === 0 || key.midi > list[i - 1].midi), 'soundcheck.keys must go from low to high');
      need(asked.filter((one) => one.state === 'now').length <= 1, 'one key at a time is asked for, and the chord after them');
      need(check.finished === over, 'soundcheck.finished must say whether every key and the chord are done or missed');
    }
    const { chord } = check;
    if (chord !== null && need(sameKeys(chord, CHORD_KEYS), `soundcheck.chord must have ${CHORD_KEYS.join(', ')}`)) {
      const midis = listOf(chord.keys).map((key) => key && key.midi);
      need(midis.length >= 2 && chord.keys.every(isChordKey), 'soundcheck.chord.keys must be two or more { midi, hand }');
      need(midis.every((midi, i) => i === 0 || midi > midis[i - 1]), 'soundcheck.chord.keys must go from low to high');
      need(KEY_STATES.includes(chord.state) && isCount(chord.tries) && isFlag(chord.building), 'soundcheck.chord: state, tries, building');
      const isPart = (part) => Array.isArray(part) && part.every((midi) => midis.includes(midi));
      for (const part of ['have', 'missing', 'lost']) need(isPart(chord[part]), `soundcheck.chord.${part} must be keys of it`);
      const split = [...listOf(chord.have), ...listOf(chord.missing)].sort((a, b) => a - b).join();
      need(!listOf(chord.missing).length || split === midis.join(), 'a key of the chord is there or missing');
    }
    need(isFlag(check.noisy), 'soundcheck.noisy must be true or false');
    need(LEVELS.includes(check.level), `soundcheck.level "${String(check.level)}"`);
    need(Array.isArray(check.findings) && check.findings.every(isFinding), 'soundcheck.findings must be { label, text }');
    if (need(Array.isArray(check.devices) && check.devices.every(isDevice), 'soundcheck.devices must be { id, label, selected }')) {
      const chosen = check.devices.filter((device) => device.selected).length;
      const choice = check.devices.length === 0 || (check.devices.length >= 2 && chosen === 1);
      need(choice, 'a choice of microphones is two or more, one of them selected');
    }
  }

  const summary = model.summary;
  if (summary !== null && need(isObject(summary), 'summary must be an object') && hasChart) {
    need(sameKeys(summary, SUMMARY_KEYS), `summary must have exactly ${SUMMARY_KEYS.join(', ')}`);
    need(isFilled(summary.title), 'summary.title must be text');
    need(INPUTS.includes(summary.input), 'summary.input must be the input the pass was judged by');
    const counts = ['steps', 'confirmed', 'unconfirmed', 'moved', 'missed', 'early', 'late', 'wrong'];
    if (need(counts.every((key) => isCount(summary[key])) && summary.steps > 0, 'the summary counts must be counts')) {
      const ended = summary.confirmed + summary.unconfirmed + summary.moved + summary.missed;
      need(ended <= summary.steps, 'the summary counts more steps than there are');
      need(summary.early + summary.late <= summary.confirmed, 'early and late steps are confirmed steps');
      const timings = summary.missed + summary.early + summary.late;
      need(summary.timed || timings === 0, 'nothing is early, late or missed when nothing is timed');
    }
    need(isFlag(summary.timed), 'summary.timed must be a boolean');
    const barred = need(Array.isArray(summary.bars) && summary.bars.every(isBar), 'summary.bars must be { bar, label, steps }');
    const marks = barred ? summary.bars.flatMap((bar) => bar.steps) : [];
    if (barred && need(marks.every(isMark), 'the marks of the summary must be { step, status, wrong }')) {
      need(marks.length === summary.steps, 'the summary must mark every step of the stretch');
      need(marks.every((mark, i) => i === 0 || mark.step === marks[i - 1].step + 1), 'the marks of the summary must follow each other');
      const inItsBar = (bar) => bar.steps.every((mark) => stepAt(mark.step) && stepAt(mark.step).bar === bar.bar);
      need(summary.bars.every(inItsBar), 'every mark must stand in its bar');
      const tally = (...statuses) => marks.filter((mark) => statuses.includes(mark.status)).length;
      need(tally('hit', 'early', 'late') === summary.confirmed, 'summary.confirmed must count the marks');
      const others = tally('unconfirmed') === summary.unconfirmed && tally('skipped') === summary.moved && tally('miss') === summary.missed;
      need(others, 'the summary counts must count the marks');
      need(tally('early') === summary.early && tally('late') === summary.late, 'summary.early and summary.late must count the marks');
      need(marks.reduce((sum, mark) => sum + mark.wrong, 0) === summary.wrong, 'summary.wrong must add up the wrong keys of the marks');
      if (isObject(practice) && isObject(practice.range) && marks.length) {
        const covered = marks[0].step === practice.range.from && marks[marks.length - 1].step === practice.range.to;
        need(covered, 'the summary must cover the stretch');
      }
      const marked = (step) => marks.some((mark) => mark.step === step);
      if (need(Array.isArray(summary.spots) && summary.spots.length <= 3, 'summary.spots must be at most three')) {
        for (const spot of summary.spots) {
          if (!need(isSpot(spot), 'a spot must be { step, bar, names, text, from, to }')) continue;
          const lies = spot.from <= spot.step && spot.step <= spot.to && marked(spot.from) && marked(spot.to);
          need(lies, 'a spot must lie in the stretch');
          need(spot.names !== '' && spot.text !== '' && !spot.text.includes('!'), 'a spot must say what and where');
        }
      }
    }
    const next = summary.next;
    const follows = isObject(next) && isCount(next.section) && next.section < sections.length && isText(next.name);
    need(next === null || follows, 'summary.next must be { section, name } or null');
    need(summary.best === null || isBest(summary.best), 'summary.best must be { confirmed, steps } or null');
    need(isCount(summary.replay), 'summary.replay must be whole seconds');
    need(isCount(summary.takes), 'summary.takes must be a count');
  }

  const trouble = model.trouble;
  const troubleKeys = ['code', 'message', 'hint', 'detail', 'canRetry', 'fix', 'link', 'ways'];
  if (trouble !== null && need(sameKeys(trouble, troubleKeys), `trouble must have ${troubleKeys.join(', ')}`)) {
    need(isFilled(trouble.code), 'trouble.code must be text');
    need(isFilled(trouble.message) && isFilled(trouble.hint) && isText(trouble.detail), 'trouble must have a message and a hint');
    need(isFlag(trouble.canRetry), 'trouble.canRetry must be a boolean');
    need(FIXES.includes(trouble.fix), `trouble.fix is ${trouble.fix}`);
    need(['copy', 'open'].includes(trouble.fix) ? isFilled(trouble.link) : trouble.link === '', 'trouble.link must be there for copy and open alone');
    const ways = listOf(trouble.ways);
    const known = Array.isArray(trouble.ways) && ways.every((way) => WAYS.includes(way)) && new Set(ways).size === ways.length;
    need(known, 'trouble.ways must be ways on');
    need(
      ways.join() === 'stay' || (ways.includes('keys') && ways.includes('listen') && !ways.includes('stay')),
      'the screen keys and listening are always ways on, or it is the first thing said and there is only to stay',
    );
    const midiThere = isObject(input) && input.midiAvailable;
    need(midiThere || !ways.includes('midi'), 'a MIDI keyboard is no way on where the browser has no MIDI');
  }

  const { opening } = model;
  if (need(sameKeys(opening, ['busy', 'error', 'said']), 'opening must have busy, error and said')) {
    need(isFlag(opening.busy), 'opening.busy must be a boolean');
    worded(opening.error, 'opening.error');
    worded(opening.said, 'opening.said');
  }

  const menu = model.menu;
  const menuKeys = [
    'at', 'sections', 'noHand', 'noLyrics', 'importError', 'imported', 'importBusy', 'songs', 'tuning', 'version', 'storage', 'screenNote',
    'app', 'replay', 'takes', 'room', 'takesNote', 'reading', 'now',
  ];
  if (menu !== null && need(sameKeys(menu, menuKeys), `menu must have ${menuKeys.join(', ')}`)) {
    if (need(Array.isArray(menu.sections), 'menu.sections must be a list')) {
      need(menu.sections.length === sections.length, 'menu.sections must list the sections of the chart');
      menu.sections.forEach((section, i) => {
        if (!need(isMapEntry(section, i), `menu.sections[${i}] must be { index, letter, name, from, to, bars, done, current }`)) return;
        need(Number.isFinite(section.done) && section.done >= 0 && section.done <= 1, `menu.sections[${i}].done must be 0 to 1`);
        need(isFlag(section.current), `menu.sections[${i}].current must be a boolean`);
        if (!isObject(sections[i])) return;
        const spans = section.from === sections[i].firstStep && section.to === sections[i].lastStep;
        need(spans, `menu.sections[${i}] must span its section`);
      });
      const entries = menu.sections.filter(isObject);
      need(entries.filter((section) => section.current).length === (hasChart ? 1 : 0), 'one section of the map is the current one');
      need(new Set(entries.map((section) => section.letter)).size === menu.sections.length, 'every section has a letter of its own');
    }
    need(SHEETS.includes(menu.at), 'menu.at must be menu, songs or takes');
    need(menu.at !== 'takes' || hasChart, 'without a song there are no recordings to show');
    worded(menu.importError, 'menu.importError');
    worded(menu.imported, 'menu.imported');
    worded(menu.noLyrics, 'menu.noLyrics');
    need(isFlag(menu.importBusy), 'menu.importBusy must be a boolean');
    const { importBusy: busy, importError: error, imported: said } = menu;
    need(isObject(opening) && busy === opening.busy && error === opening.error && said === opening.said, 'opening must say what menu says');
    if (need(Array.isArray(menu.songs), 'menu.songs must be a list')) {
      if (need(menu.songs.every(isSongEntry), 'menu.songs must be { id, title, current, seconds, lyrics, kept, takes }')) {
        need(new Set(menu.songs.map((one) => one.id)).size === menu.songs.length, 'every song has an id of its own');
        need(menu.songs.filter((one) => one.current).length === (hasChart ? 1 : 0), 'one song is the current one');
      }
    }
    if (need(Array.isArray(menu.takes) && menu.takes.every(isTakeEntry), `menu.takes must be { ${TAKE_KEYS.join(', ')} }`)) {
      const { takes } = menu;
      need(takes.every((one, i) => i === 0 || one.at <= takes[i - 1].at), 'menu.takes must begin with the newest');
      need(new Set(takes.map((one) => one.id)).size === takes.length, 'every recording has an id of its own');
      const { takes: count = 0 } = listOf(menu.songs).find((one) => isObject(one) && one.current) || {};
      need(takes.length === count, 'menu.takes must be as many as the song on the stand has');
      if (need(isRoom(menu.room), 'menu.room must be { count, songs, bytes, limit }')) {
        need(takes.filter((one) => one.kept).length <= menu.room.count, 'menu.room must count what is kept of this song too');
      }
      need(menu.reading === '' || takes.some((one) => one.id === menu.reading), 'menu.reading must be one of the list, or empty');
    }
    worded(menu.takesNote, 'menu.takesNote');
    need(menu.takesNote === '' || model.recording !== 'off', 'with the switch off nothing is said of what could not be kept');
    need(Number.isFinite(menu.now) && menu.now > 0, 'menu.now must be the time');
    worded(menu.tuning, 'menu.tuning');
    worded(menu.storage, 'menu.storage');
    worded(menu.screenNote, 'menu.screenNote');
    need(['', 'left', 'right'].includes(menu.noHand), 'menu.noHand must name a hand or be empty');
    need(isFilled(menu.version), 'menu.version must be text');
    need(isCount(menu.replay), 'menu.replay must be whole seconds');
    need(menu.replay === 0 || onPractice, 'nothing is heard again but from the practice screen and its summary');
    const { app } = menu;
    if (need(sameKeys(app, ['kept', 'install', 'update']), 'menu.app must have kept, install and update')) {
      need(isFlag(app.kept) && isFlag(app.update), 'menu.app.kept and menu.app.update must be booleans');
      need(['', 'ask', 'by-hand'].includes(app.install), 'menu.app.install must be ask or by-hand, or empty');
    }
  }

  const notice = model.notice;
  const marked = isObject(notice) && (isText(notice.id) || Number.isFinite(notice.id));
  if (notice !== null && need(marked, 'notice must be { id, text, short }')) {
    for (const key of ['text', 'short']) need(worded(notice[key], `notice.${key}`) && notice[key] !== '', 'a notice must say something');
  }
  return problems;
}

/**
 * Makes a fake view and the `createView` to hand to startApp.
 *
 * @returns {{
 *   createView: (root: *, hooks: { onAction: Function }) => object,
 *   send: (action: object) => void,
 *   models: object[], frames: number[], heard: object[], problems: string[], last: object | null,
 *   root: *, destroyed: boolean, layouts: number,
 *   assertSound: () => void }}
 *   `createView` makes the View of model.js: its `render` records the Model and checks it. `send(action)` hands an
 *   action to the controller, as the real view does from a tap or a key. `models` is every Model rendered, in
 *   order, and `last` the latest; `frames` the song times of every frame() call; `heard` what heard() was given.
 *   `problems` is everything checkModel found in any Model, each with the number of the render it was found in;
 *   `assertSound()` throws an Error listing them when there are any. `root` is what createView was given.
 */
export function createFakeView() {
  const view = {
    models: [],
    frames: [],
    heard: [],
    problems: [],
    root: undefined,
    destroyed: false,
    layouts: 0,
    onAction: null,
    get last() {
      return view.models.length ? view.models[view.models.length - 1] : null;
    },
    createView(root, hooks) {
      view.root = root;
      view.onAction = hooks.onAction;
      return {
        render(model) {
          view.models.push(model);
          const where = `render ${view.models.length} (${model && model.screen})`;
          for (const problem of checkModel(model)) view.problems.push(`${where}: ${problem}`);
        },
        frame(frame) {
          if (!frame || !Number.isFinite(frame.songTime)) view.problems.push('frame() must be given { songTime }');
          else view.frames.push(frame.songTime);
        },
        heard(heard) {
          const sound = heard && Number.isFinite(heard.level) && Array.isArray(heard.notes);
          if (!sound) view.problems.push('heard() must be given { level, notes }');
          else view.heard.push(heard);
        },
        layout() {
          view.layouts += 1;
        },
        destroy() {
          view.destroyed = true;
        },
      };
    },
    send(action) {
      view.onAction(action);
    },
    assertSound() {
      if (!view.problems.length) return;
      throw new Error(`${view.problems.length} problem(s) with the Models:\n${view.problems.slice(0, 12).join('\n')}`);
    },
  };
  return view;
}
