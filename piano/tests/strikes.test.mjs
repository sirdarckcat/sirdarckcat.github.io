// strikes.js: whether an answer of the detector was a strike, told from what the microphone delivered around it. Pure: no
// microphone, no engine; the readings are written here as the engine sends them, 13 a second.
// Run: node --test piano/tests/strikes.test.mjs

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createStrikes } from '../strikes.js';

const STEP = 0.0755; // s from one `hear` to the next
// What a voice does to the level, in dB from its loudest syllable: a second of it.
const TALK = [-20, -4, 0, -3, -11, -22, -6, -1, -2, -8, -17, -5, -3];
const glide = (i) => [43 + ((i * 5) % 31), 50 + ((i * 7) % 29)]; // the keys a voice runs through, none of them twice in a row

// A microphone: `listen` hands on readings until a time, `strike` those of a key that sounds from then on.
function microphone() {
  const strikes = createStrikes();
  let time = 0;
  const hear = (level, midis = []) => {
    time += STEP;
    strikes.hear({ type: 'hear', time, level, notes: midis.map((midi, i) => ({ midi, strength: 1 - 0.3 * i })) });
  };
  return {
    strikes,
    hear,
    now: () => time,
    /** The room for some seconds: `level` and `notes` by the number of the reading. */
    room(seconds, level, notes = () => []) {
      for (let i = 0; i < Math.round(seconds / STEP); i++) hear(level(i), notes(i));
    },
    /** Sound that never arrived. */
    lose(seconds) {
      time += seconds;
    },
    /** A strike in the middle of the next reading. Returns when it was. The readings of it are the caller's. */
    onset: () => time + STEP / 2,
  };
}
const quiet = (i) => -70 + (i % 3 ? 0.4 : -0.4);
const talk = (loudest) => (i) => loudest + TALK[i % TALK.length];

describe('a source that reports no levels', () => {
  test('every answer of it is a strike, and nothing is known of its loudness', () => {
    const strikes = createStrikes();
    assert.equal(strikes.judge({ onsetTime: 1, keys: [60] }), 'yes');
    assert.equal(strikes.judge({ onsetTime: 2 }), 'yes');
    strikes.took(2);
    assert.equal(strikes.loudness(), null);
    assert.equal(strikes.judge({ onsetTime: 2.1 }), 'yes');
  });

  test('what is no level is no reading', () => {
    const strikes = createStrikes();
    for (const level of [NaN, undefined, null, '-20', Infinity]) strikes.hear({ type: 'hear', time: 1, level, notes: [] });
    strikes.hear({ type: 'hear', time: NaN, level: -20, notes: [] });
    assert.equal(strikes.judge({ onsetTime: 0.5, keys: [60] }), 'yes');
    strikes.took(0.5);
    assert.equal(strikes.loudness(), null);
  });
});

describe('a quiet room', () => {
  test('what is struck is known at once, whatever the source called it', () => {
    for (const keys of [[44], undefined]) {
      const mic = microphone();
      mic.room(3, quiet);
      const onsetTime = mic.onset();
      mic.hear(-31);
      assert.equal(mic.strikes.judge({ onsetTime, keys }), 'yes');
    }
  });

  test('how loud it was is known once its sound has come: at its loudest it is a moment later', () => {
    const mic = microphone();
    mic.room(3, quiet);
    assert.equal(mic.strikes.loudness(), null, 'nothing was struck yet');
    const onsetTime = mic.onset();
    mic.hear(-47);
    mic.strikes.took(onsetTime);
    const said = [-36, -31, -30, -45].map((level) => {
      mic.hear(level);
      return mic.strikes.loudness();
    });
    assert.equal(said[0], null);
    for (const { level, over } of said.slice(1)) {
      assert.equal(level, -31, 'the reading that begins within 0.15 s of it is the last of them');
      assert.ok(Math.abs(over - (70 - 31)) < 1, `${over} dB above the room`);
    }
  });

  test('a soft strike counts as much as a firm one', () => {
    const mic = microphone();
    mic.room(3, quiet);
    const onsetTime = mic.onset();
    mic.hear(-58);
    assert.equal(mic.strikes.judge({ onsetTime }), 'yes');
  });

  test('a fan as loud as the piano: nothing in it could be taken for a key, and a strike need not be louder', () => {
    const mic = microphone();
    mic.room(6, (i) => -32 + Math.sin(i));
    const onsetTime = mic.onset();
    mic.hear(-30.5);
    assert.equal(mic.strikes.judge({ onsetTime, keys: [60] }), 'yes');
    assert.equal(mic.strikes.judge({ onsetTime }), 'yes');
  });
});

describe('talk in the room', () => {
  test('a syllable is no strike: at once where no key was matched, else as soon as no key goes on sounding', () => {
    const mic = microphone();
    mic.room(9, talk(-30), glide);
    const onsetTime = mic.onset();
    mic.hear(-34, [44, 51]);
    mic.hear(-30, [47, 44]);
    assert.equal(mic.strikes.judge({ onsetTime }), 'no', 'nobody waits for what was not even a key');
    assert.equal(mic.strikes.judge({ onsetTime, keys: [44] }), 'wait');
    for (const midi of [50, 53, 58]) mic.hear(-33, [midi]);
    assert.equal(mic.strikes.judge({ onsetTime, keys: [44] }), 'wait', 'not before 0.4 s are over');
    mic.hear(-41, [61]);
    assert.equal(mic.strikes.judge({ onsetTime, keys: [44] }), 'no');
  });

  test('a strike as loud as the talk is told by its key going on, or the octave of it', () => {
    for (const midi of [44, 56]) {
      const mic = microphone();
      mic.room(9, talk(-30), glide);
      const onsetTime = mic.onset();
      for (let i = 0; i < 6; i++) mic.hear(-31 - i, i % 2 ? [midi, 63] : [63, midi]);
      assert.equal(mic.strikes.judge({ onsetTime, keys: [44] }), 'yes');
      assert.equal(mic.strikes.judge({ onsetTime, keys: [45] }), 'no', 'another key is none');
      assert.equal(mic.strikes.judge({ onsetTime }), 'no', 'and without a key the level alone decides');
      mic.strikes.took(onsetTime);
      const { level, over } = mic.strikes.loudness();
      assert.equal(level, -31);
      assert.ok(over > -3 && over < 3, `${over} dB above the talk`);
    }
  });

  test('a strike louder than all the room has done is known at once', () => {
    for (const [level, verdict] of [[-28, 'yes'], [-28.5, 'no']]) {
      const mic = microphone();
      mic.room(9, talk(-30), glide);
      mic.hear(-47);
      mic.hear(-46);
      const onsetTime = mic.onset();
      mic.hear(level);
      assert.equal(mic.strikes.judge({ onsetTime }), verdict, `${level} dBFS over a loudest syllable at -30`);
    }
  });

  test('a match may be there before the level of its moment is: it waits for that', () => {
    for (const [level, midi, verdict] of [[-27, 71, 'yes'], [-34, 71, 'no']]) {
      const mic = microphone();
      mic.room(9, talk(-30), glide);
      const onsetTime = mic.onset();
      assert.equal(mic.strikes.judge({ onsetTime, keys: [44] }), 'wait');
      for (let i = 0; i < 6; i++) mic.hear(level - i, [midi]);
      assert.equal(mic.strikes.judge({ onsetTime, keys: [44] }), verdict);
    }
  });

  test('two matches that each lack a reading make one, when they come after each other as strikes do', () => {
    const half = (mic, midi = 44) => {
      mic.room(0.5, talk(-30), glide);
      const onsetTime = mic.onset();
      for (let i = 0; i < 6; i++) mic.hear(-32, i === 3 ? [71] : [midi]);
      return mic.strikes.judge({ onsetTime, keys: [44] });
    };
    const after = (seconds) => {
      const mic = microphone();
      mic.room(9, talk(-30), glide);
      const first = half(mic);
      mic.room(seconds, talk(-30), glide);
      return [first, half(mic)];
    };
    assert.deepEqual(after(1), ['no', 'yes']);
    assert.deepEqual(after(4), ['no', 'yes']);
    assert.deepEqual(after(7), ['no', 'no'], 'too long after the first');
    const mic = microphone();
    mic.room(9, talk(-30), glide);
    assert.deepEqual([half(mic), half(mic, 57)], ['no', 'no'], 'the second has to name the key too');
  });

  test('but not two of one sound, nor one before a strike that was taken and one after it', () => {
    const mic = microphone();
    mic.room(9, talk(-30), glide);
    const onsetTime = mic.onset();
    for (let i = 0; i < 8; i++) mic.hear(-32, i === 4 ? [71] : [44]);
    for (const later of [0, 2]) {
      assert.equal(mic.strikes.judge({ onsetTime: onsetTime + later * STEP, keys: [44] }), 'no', `${later} readings on`);
    }
    const played = microphone();
    played.room(9, talk(-30), glide);
    const key = (midi, lacking) => {
      const at = played.onset();
      for (let i = 0; i < 6; i++) played.hear(-32, i === lacking ? [71] : [midi]);
      const verdict = played.strikes.judge({ onsetTime: at, keys: [midi] });
      if (verdict === 'yes') played.strikes.took(at);
      played.room(1, talk(-30), glide);
      return verdict;
    };
    assert.deepEqual([key(44), key(56, 3), key(56, 3)], ['yes', 'no', 'yes']);
  });

  test('where tones are held, in humming or music, a key that goes on sounding proves nothing', () => {
    const mic = microphone();
    mic.room(9, (i) => -34 + 3 * Math.sin(i), (i) => [55 + 2 * (Math.floor(i / 7) % 4)]);
    const onsetTime = mic.onset();
    for (let i = 0; i < 6; i++) mic.hear(-32, [57]);
    assert.equal(mic.strikes.judge({ onsetTime, keys: [57] }), 'no');
    // How loud it was does, once all of it is there.
    const later = mic.onset();
    mic.hear(-35, [57]);
    assert.equal(mic.strikes.judge({ onsetTime: later, keys: [57] }), 'wait');
    mic.hear(-24, [57]);
    assert.equal(mic.strikes.judge({ onsetTime: later, keys: [57] }), 'yes');
  });

  test('it is held tones that do that, of the last seconds: not the same key named in the pauses of the talk', () => {
    const judge = (before) => {
      const mic = microphone();
      mic.room(9, (i) => -34 + 3 * Math.sin(i), (i) => [55 + 2 * (Math.floor(i / 7) % 4)]);
      before(mic);
      const onsetTime = mic.onset();
      for (let i = 0; i < 6; i++) mic.hear(-32, [57]);
      return mic.strikes.judge({ onsetTime, keys: [57] });
    };
    assert.equal(judge((mic) => mic.room(2, talk(-30), glide)), 'no', 'who hums takes a breath');
    assert.equal(judge((mic) => mic.room(6, talk(-30), glide)), 'yes', 'and may have stopped');
    const pauses = (i) => (i % 26 < 13 ? -70 : talk(-30)(i));
    assert.equal(judge((mic) => mic.room(8, pauses, (i) => (i % 26 < 13 ? [41] : glide(i)))), 'yes', 'what hisses at one pitch is quiet');
  });

  test('a key that is hardly there beside another is not named', () => {
    const mic = microphone();
    mic.room(9, talk(-30), glide);
    const onsetTime = mic.onset();
    // (The fourth of a reading has a tenth of the strength of the first.)
    for (let i = 0; i < 6; i++) mic.hear(-31, [63 + 3 * i, 66 - i, 71 + i, 44]);
    assert.equal(mic.strikes.judge({ onsetTime, keys: [44] }), 'no');
  });

  test('a high key has not to be named, if the detector is sure of it, the sound grew with it, and it is new', () => {
    // In talk that never gets as high as these keys, 9 dB softer just before than at its loudest: `named` readings name the keys.
    const judge = ({ keys = [74], confidence = 0.95, level = -36, named = 3, seconds = 9, notes = glide }) => {
      const mic = microphone();
      const count = Math.round(seconds / STEP);
      mic.room(seconds, talk(-30), (i) => (i < count - named ? notes(i).filter((midi) => midi < 69) : keys));
      const onsetTime = mic.onset();
      mic.hear(level);
      return mic.strikes.judge({ onsetTime, keys, confidence });
    };
    assert.equal(judge({}), 'yes');
    assert.equal(judge({ keys: [73] }), 'wait', 'a voice gets there');
    assert.equal(judge({ keys: [69, 74, 81] }), 'wait', 'and to one key of this chord');
    assert.equal(judge({ confidence: 0.94 }), 'wait');
    assert.equal(judge({ level: -36.5 }), 'wait', 'less than 3 dB louder than just before');
    assert.equal(judge({ named: 4 }), 'wait', 'music has it again and again');
    assert.equal(judge({ seconds: 2.9 }), 'wait', 'nobody knows yet whether it is new');
    assert.equal(judge({ seconds: 3.1 }), 'yes');
    const held = (i) => [55 + 2 * (Math.floor(i / 7) % 4)];
    assert.equal(judge({ notes: held }), 'wait', 'where tones are held it is the level that tells');
    // It was long ago that the key was heard.
    const mic = microphone();
    mic.room(2, talk(-30), () => [79]);
    mic.room(5.1, talk(-30), glide);
    const onsetTime = mic.onset();
    mic.hear(-29);
    assert.equal(mic.strikes.judge({ onsetTime, keys: [79], confidence: 0.99 }), 'yes');
  });

  test('how loud it gets is known after three seconds of it, and for eight', () => {
    const louder = (seconds, more = () => {}) => {
      const mic = microphone();
      mic.room(seconds, talk(-34), glide);
      more(mic);
      mic.hear(-52);
      mic.hear(-52);
      const onsetTime = mic.onset();
      mic.hear(-29);
      return mic.strikes.judge({ onsetTime });
    };
    assert.equal(louder(2), 'no', 'it may be about to get louder');
    assert.equal(louder(4), 'yes');
    const shout = (mic) => mic.hear(-26);
    assert.equal(louder(4, (mic) => [shout(mic), mic.room(4, talk(-34), glide)]), 'no');
    assert.equal(louder(4, (mic) => [shout(mic), mic.room(9, talk(-34), glide)]), 'yes', 'that was long ago');
  });
});

describe('after a strike', () => {
  const struck = () => {
    const mic = microphone();
    mic.room(3, quiet);
    const onsetTime = mic.onset();
    mic.hear(-38);
    mic.strikes.took(onsetTime);
    mic.hear(-30);
    return mic;
  };

  test('what is left of it is neither the room nor another strike', () => {
    const mic = struck();
    mic.room(4, (i) => -31 - 0.5 * i);
    const rings = mic.onset();
    mic.hear(-57);
    assert.equal(mic.strikes.judge({ onsetTime: rings }), 'rings');
    assert.equal(mic.strikes.judge({ onsetTime: rings, keys: [56] }), 'wait', 'a key may be struck softly into it');
    for (let i = 0; i < 6; i++) mic.hear(-57 - i, [44]);
    assert.equal(mic.strikes.judge({ onsetTime: rings, keys: [56] }), 'rings', 'but it would be heard then');
    // The next key: as far above the room as the first, though the last one still sounds.
    const onsetTime = mic.onset();
    mic.hear(-33);
    assert.equal(mic.strikes.judge({ onsetTime }), 'yes');
    mic.strikes.took(onsetTime);
    for (const level of [-34, -35]) mic.hear(level);
    assert.ok(Math.abs(mic.strikes.loudness().over - 37) < 1);
  });

  test('it is left of it as long as it gets softer, however slowly; what has stayed as it is for two seconds is the room', () => {
    const after = (seconds, level) => {
      const mic = struck();
      mic.room(seconds, level);
      return mic.strikes.judge({ onsetTime: mic.now() });
    };
    assert.equal(after(12, (i) => -31 - 0.1 * i), 'rings', 'the lowest string');
    assert.equal(after(1.5, () => -60), 'rings');
    assert.equal(after(3, (i) => -60 - 0.01 * i), 'no');
    // So a room of which nothing was known when the first key was struck is known when the next one is.
    const mic = microphone();
    mic.room(0.3, quiet);
    mic.strikes.took(mic.onset());
    mic.hear(-30);
    mic.room(4, quiet);
    mic.strikes.took(mic.onset());
    for (const level of [-30, -31, -32]) mic.hear(level);
    assert.ok(Math.abs(mic.strikes.loudness().over - 40) < 1);
  });

  test('two strings of one key that beat swell again, far below the strike they began with', () => {
    const mic = struck();
    mic.room(1.5, (i) => -31 - 1.2 * i);
    const onsetTime = mic.onset();
    mic.hear(-46);
    assert.equal(mic.strikes.judge({ onsetTime }), 'rings');
  });

  test('talk that begins over it is the room again', () => {
    const mic = struck();
    mic.room(8, talk(-30), glide);
    const onsetTime = mic.onset();
    mic.hear(-31, [47]);
    assert.equal(mic.strikes.judge({ onsetTime }), 'no');
  });

  test('whatever swells within a second of it belongs to it; what does later is of the room, and so is all that follows', () => {
    // Far below the strike what is left of it gets 10 dB louder, `after` so many readings; and an answer, `later` so many more.
    const swell = (after, later = 0) => {
      const mic = struck();
      mic.room(after * STEP, (i) => -34 - (22 * i) / after);
      for (let i = 0; i <= later; i++) mic.hear(-46 - i);
      return mic.strikes.judge({ onsetTime: mic.now() });
    };
    assert.equal(swell(9), 'rings');
    assert.equal(swell(9, 9), 'no', 'and it is not dying away any more');
    assert.equal(swell(16), 'no');
    // The sound of a strike grows for a moment itself.
    const mic = microphone();
    mic.room(3, quiet);
    const onsetTime = mic.onset();
    for (const level of [-58, -44, -36, -30]) mic.hear(level);
    mic.strikes.took(onsetTime);
    mic.room(2.5, (i) => -31 - i);
    assert.equal(mic.strikes.judge({ onsetTime: mic.now() }), 'rings');
  });

  test('a softer one counts, unless it is so much softer that it is what is left of the last', () => {
    for (const [level, verdict] of [[-41, 'yes'], [-44, 'rings']]) {
      const mic = struck();
      mic.room(3, (i) => -34 - 0.8 * i);
      const onsetTime = mic.onset();
      mic.hear(level);
      assert.equal(mic.strikes.judge({ onsetTime }), verdict, `${level} dBFS after one of -30`);
    }
  });

  test('one that is only beginning to sound is not put down as what is left of the last', () => {
    const mic = struck();
    mic.room(8, talk(-46), glide);
    const onsetTime = mic.onset();
    mic.hear(-52);
    assert.equal(mic.strikes.judge({ onsetTime, keys: [56] }), 'wait');
    mic.hear(-33);
    assert.equal(mic.strikes.judge({ onsetTime, keys: [56] }), 'yes');
  });

  test('a match that hardly rises out of what is left of it has to be named, however steady the room was', () => {
    const mic = microphone();
    mic.room(3, quiet);
    const first = mic.onset();
    mic.hear(-45);
    mic.strikes.took(first);
    mic.room(0.6, (i) => -46 - i);
    const onsetTime = mic.onset();
    mic.hear(-50);
    assert.equal(mic.strikes.judge({ onsetTime, keys: [56] }), 'wait');
  });
});

describe('a strike that nobody told of, for the detector had said nothing of it', () => {
  test('is not the room: the next one, no louder than that, is a strike at once, and so is the one after it', () => {
    const mic = microphone();
    mic.room(3, quiet);
    for (let i = 1; i <= 4; i++) {
      const onsetTime = mic.onset();
      for (const level of [-37, -30]) mic.hear(level, [44]);
      assert.equal(mic.strikes.judge({ onsetTime }), 'yes', `strike ${i}`);
      mic.room(1, (n) => -30.5 - n, () => [44]);
      assert.equal(mic.strikes.judge({ onsetTime: mic.now() }), 'rings', 'and what is left of it says nothing about the room');
      mic.room(0.6, (n) => -44 - n, () => [44]);
    }
  });

  test('a sound that is over sooner, or grows again, was a voice, and is the room', () => {
    for (const after of [[-34, -39, -46, -58], [-32, -36, -40, -44, -41, -44, -48, -52, -55]]) {
      const mic = microphone();
      mic.room(3, quiet);
      mic.hear(-30);
      for (const level of after) mic.hear(level);
      mic.room(1, quiet);
      const onsetTime = mic.onset();
      mic.hear(-30);
      assert.equal(mic.strikes.judge({ onsetTime }), 'no', after.join(' '));
    }
  });
});

test('a match out of silence is a strike, however loud it was before that silence; for a try that is not enough', () => {
  // Somebody plays this and that for four seconds; then there is a pause, and a key is struck that is softer than that.
  const judged = ({ seconds = 0.8, pause = quiet, level = -57, keys = [34] }) => {
    const mic = microphone();
    mic.room(2, quiet);
    mic.room(4, (n) => (n % 3 ? -46 : -40));
    mic.room(seconds, pause);
    const onsetTime = mic.onset();
    mic.hear(level);
    mic.hear(level - 1);
    return mic.strikes.judge({ onsetTime, keys });
  };
  assert.equal(judged({}), 'yes');
  assert.equal(judged({ keys: null }), 'no', 'a try');
  assert.equal(judged({ seconds: 0.4 }), 'wait', 'a pause between two words');
  assert.equal(judged({ pause: () => -62, level: -45 }), 'wait', 'no silence, only less of a noise');
  assert.equal(judged({ level: -60 }), 'wait', 'hardly louder than the silence');
  // How quiet it gets here is not known from the first moment on.
  const early = microphone();
  early.room(0.8, quiet);
  const onsetTime = early.onset();
  early.hear(-40);
  assert.equal(early.strikes.judge({ onsetTime, keys: [34] }), 'wait');
});

test('a microphone at which everything arrives faintly: a syllable is no strike there either, and a strike is one', () => {
  const FAINT = 45; // dB
  for (const [level, midis, verdict] of [[-31, [47], 'no'], [-31, [44], 'yes'], [-27, [47], 'yes']]) {
    const mic = microphone();
    mic.room(9, (i) => talk(-30)(i) - FAINT, glide);
    mic.hear(-47 - FAINT);
    mic.hear(-46 - FAINT);
    const onsetTime = mic.onset();
    for (let i = 0; i < 6; i++) mic.hear(level - 2 * i - FAINT, midis.map((midi) => midi + (midi === 44 ? 0 : 3 * i)));
    assert.equal(mic.strikes.judge({ onsetTime, keys: [44] }), verdict, `${level} dB, ${midis}`);
  }
});

describe('a sound as loud as the keys just before the strike, in a room that is quiet otherwise', () => {
  const afterBang = (after) => {
    const mic = microphone();
    mic.room(4, quiet);
    mic.hear(-30); // a door
    mic.room(0.5, quiet);
    const onsetTime = mic.onset();
    after.forEach((level) => mic.hear(level));
    return mic.strikes.judge({ onsetTime, keys: [60] });
  };

  test('a key that is not named is known by doing nothing but dying away', () => {
    assert.equal(afterBang([-32, -30, -31]), 'wait');
    assert.equal(afterBang([-32, -30, -31, -33, -34, -35, -37, -38]), 'yes');
  });

  test('a voice has said its next syllable by then', () => {
    assert.equal(afterBang([-32, -30, -38, -44, -36, -33, -39, -42]), 'no');
  });
});

test('times that start anew: nothing of before is remembered', () => {
  const mic = microphone();
  mic.room(9, talk(-30), glide);
  mic.strikes.took(mic.now() - 0.1);
  for (let i = 1; i <= 20; i++) mic.strikes.hear({ type: 'hear', time: i * STEP, level: -70, notes: [] });
  mic.strikes.hear({ type: 'hear', time: 21 * STEP, level: -50, notes: [] });
  assert.equal(mic.strikes.judge({ onsetTime: 20.5 * STEP }), 'yes', 'in the talk, or as what is left of a strike, it would be nothing');
});

test('before a second of the room has been heard, and after a hole in the sound, only a key that goes on sounding is a strike', () => {
  const answers = (mic) => {
    const onsetTime = mic.onset();
    for (let i = 0; i < 6; i++) mic.hear(-25, [60]);
    return [mic.strikes.judge({ onsetTime }), mic.strikes.judge({ onsetTime, keys: [60] })];
  };
  for (const level of [talk(-30), quiet]) {
    const early = microphone();
    early.room(0.5, level, glide);
    assert.deepEqual(answers(early), ['no', 'yes']);
  }
  const holed = microphone();
  holed.room(4, quiet);
  holed.lose(0.3);
  assert.deepEqual(answers(holed), ['no', 'yes']);
});

describe('the first strike comes right after listening began, and each of the others into the sound of the one before', () => {
  // A key every 1.6 s that dies away by 12 dB a second, and what is said of each strike.
  const said = (before, keys) => {
    const mic = microphone();
    mic.room(before, quiet);
    return Array.from({ length: 5 }, () => {
      const onsetTime = mic.onset();
      mic.hear(-30, keys);
      for (let i = 1; i < 21; i++) mic.hear(-26 - 12 * i * STEP, i < 4 ? keys : []);
      const verdict = mic.strikes.judge({ onsetTime });
      if (verdict === 'yes') mic.strikes.took(onsetTime);
      return verdict;
    });
  };

  test('from the second on they are strikes, though next to nothing is known of the room', () => {
    for (const before of [0.3, 0.5, 0.8]) assert.deepEqual(said(before, [60]).slice(1), ['yes', 'yes', 'yes', 'yes'], `${before} s`);
  });

  test('the syllables of somebody who talks from the first moment on are none for that', () => {
    for (let began = 0; began < TALK.length; began++) {
      const mic = microphone();
      for (let i = 0; i < 90; i++) {
        const onsetTime = mic.onset();
        mic.hear(talk(-30)(began + i), glide(i));
        assert.notEqual(mic.strikes.judge({ onsetTime }), 'yes', `${began}: ${mic.now().toFixed(1)} s`);
      }
    }
  });
});
