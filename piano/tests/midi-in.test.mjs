// Tests for the Web MIDI input, against a stand-in for navigator.requestMIDIAccess.
// Run: node --test piano/tests/midi-in.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { openMidiInput } from '../midi-in.js';

// ------------------------------------------------------------- a stand-in for Web MIDI

class FakeTarget {
  constructor() {
    this.listeners = new Map(); // event type -> Set of listeners
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }
  removeEventListener(type, listener) {
    if (this.listeners.has(type)) this.listeners.get(type).delete(listener);
  }
  count(type) {
    return this.listeners.has(type) ? this.listeners.get(type).size : 0;
  }
  dispatch(type, event) {
    for (const listener of [...(this.listeners.get(type) || [])]) listener(event);
  }
}

// A MIDI input port. As in a browser, it delivers messages only while it is open, and opening
// or closing it is a state change the access object hears about.
class FakeInput extends FakeTarget {
  constructor(name, { manufacturer = '', failsToOpen = false } = {}) {
    super();
    this.type = 'input';
    this.name = name;
    this.manufacturer = manufacturer;
    this.state = 'connected';
    this.connection = 'closed';
    this.failsToOpen = failsToOpen;
    this.access = null;
    this.opened = 0;
    this.closed = 0;
  }
  open() {
    this.opened++;
    if (this.failsToOpen) return Promise.reject(new Error('InvalidAccessError: device busy'));
    this.connection = 'open';
    if (this.access) this.access.dispatch('statechange', { port: this });
    return Promise.resolve(this);
  }
  close() {
    this.closed++;
    this.connection = 'closed';
    if (this.access) this.access.dispatch('statechange', { port: this });
    return Promise.resolve(this);
  }
  // A message arriving from the device, received `ms` after the page's time origin.
  send(bytes, ms) {
    if (this.connection !== 'open' || this.state !== 'connected') return;
    this.dispatch('midimessage', { data: Uint8Array.from(bytes), timeStamp: ms, target: this });
  }
}

class FakeAccess extends FakeTarget {
  constructor(inputs = []) {
    super();
    this.inputs = new Map();
    this.nextId = 1;
    for (const input of inputs) this.add(input);
  }
  add(input) {
    input.access = this;
    this.inputs.set(`input-${this.nextId++}`, input);
  }
  plug(input) {
    this.add(input);
    this.dispatch('statechange', { port: input });
  }
  // keep: the browser leaves the port in the list, marked disconnected
  unplug(input, { keep = false } = {}) {
    input.state = 'disconnected';
    input.connection = 'closed';
    if (!keep) for (const [id, port] of this.inputs) if (port === input) this.inputs.delete(id);
    this.dispatch('statechange', { port: input });
  }
}

const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

// Runs fn with globalThis.navigator replaced, then puts the real one back.
async function withNavigator(value, fn) {
  Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  try {
    return await fn();
  } finally {
    if (realNavigator) Object.defineProperty(globalThis, 'navigator', realNavigator);
    else delete globalThis.navigator;
  }
}

const realPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');

// Runs fn with performance.now() reading `ms`, then puts the real clock back.
function atPageTime(ms, fn) {
  Object.defineProperty(globalThis, 'performance', { value: { now: () => ms }, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    Object.defineProperty(globalThis, 'performance', realPerformance);
  }
}

// Opens the MIDI input on a browser whose requestMIDIAccess gives `access`, recording every call.
async function openOn(access, options = {}) {
  const notes = [];
  const pedals = [];
  const states = [];
  const requests = [];
  const navigator = {
    requestMIDIAccess(asked) {
      requests.push(asked);
      return Promise.resolve(access);
    },
  };
  const handle = await withNavigator(navigator, () =>
    openMidiInput({
      onNote: (...args) => notes.push(args),
      onPedal: (...args) => pedals.push(args),
      onState: (state) => states.push(state),
      ...options,
    })
  );
  return { handle, notes, pedals, states, requests };
}

const NOTE_ON = 0x90;
const NOTE_OFF = 0x80;
const CONTROL = 0xb0;
const SUSTAIN = 64;

// ------------------------------------------------------------- asking

test('importing the module asks for nothing; one call asks once, without system exclusive', async () => {
  const access = new FakeAccess();
  const asked = []; // the options of every request (checked afterwards: the module would take a throw here for a refusal)
  const navigator = {
    requestMIDIAccess(options) {
      asked.push(options);
      return Promise.resolve(access);
    },
  };
  await withNavigator(navigator, async () => {
    await import('../midi-in.js');
    assert.equal(asked.length, 0, 'nothing is asked at import');
    const handle = await openMidiInput({});
    assert.equal(asked.length, 1);
    assert.ok(!asked[0] || !asked[0].sysex, 'system exclusive access is not needed');
    handle.close();
  });
});

test('a browser without Web MIDI is reported, not thrown', async () => {
  for (const navigator of [{}, { requestMIDIAccess: null }, undefined]) {
    const states = [];
    const notes = [];
    const handle = await withNavigator(navigator, () => openMidiInput({ onNote: (...a) => notes.push(a), onState: (s) => states.push(s) }));
    assert.deepEqual(states, [{ supported: false, granted: false, inputs: [] }]);
    assert.deepEqual(notes, []);
    handle.close();
    handle.close();
  }
});

test('with no navigator at all it is unsupported too', async () => {
  delete globalThis.navigator;
  try {
    const states = [];
    const handle = await openMidiInput({ onState: (s) => states.push(s) });
    assert.deepEqual(states, [{ supported: false, granted: false, inputs: [] }]);
    handle.close();
  } finally {
    Object.defineProperty(globalThis, 'navigator', realNavigator);
  }
});

test('refused permission is reported, not thrown', async () => {
  const refusals = [
    () => Promise.reject(Object.assign(new Error('Permission to use Web MIDI API was not granted.'), { name: 'NotAllowedError' })),
    () => Promise.reject(Object.assign(new Error('Disallowed by permissions policy'), { name: 'SecurityError' })),
    () => {
      throw Object.assign(new Error('thrown, not rejected'), { name: 'SecurityError' });
    },
  ];
  for (const requestMIDIAccess of refusals) {
    const states = [];
    const handle = await withNavigator({ requestMIDIAccess }, () => openMidiInput({ onState: (s) => states.push(s) }));
    assert.deepEqual(states, [{ supported: true, granted: false, inputs: [] }]);
    handle.close();
  }
});

test('a failure that is not a refusal counts as unsupported: the platform has no MIDI, or could not start it', async () => {
  const failures = [
    Object.assign(new Error('The implementation did not support the requested operation.'), { name: 'NotSupportedError' }),
    Object.assign(new Error('Platform dependent initialization failed.'), { name: 'InvalidStateError' }),
    new Error('a failure with no name of its own'),
    'a failure that is not an error object',
    undefined,
  ];
  for (const failure of failures) {
    const states = [];
    const notes = [];
    const requestMIDIAccess = () => Promise.reject(failure);
    const handle = await withNavigator({ requestMIDIAccess }, () =>
      openMidiInput({ onNote: (...a) => notes.push(a), onState: (s) => states.push(s) })
    );
    assert.deepEqual(states, [{ supported: false, granted: false, inputs: [] }], `rejected with ${failure && failure.name}`);
    assert.deepEqual(notes, []);
    handle.close();
  }
});

test('every handler is optional', async () => {
  const keyboard = new FakeInput('Keys');
  const access = new FakeAccess([keyboard]);
  const requestMIDIAccess = () => Promise.resolve(access);
  const handle = await withNavigator({ requestMIDIAccess }, () => openMidiInput());
  keyboard.send([NOTE_ON, 60, 100], 10);
  keyboard.send([CONTROL, SUSTAIN, 127], 20);
  access.unplug(keyboard);
  handle.close();
  await withNavigator({}, () => openMidiInput());
  await withNavigator({ requestMIDIAccess: () => Promise.reject(new Error('no')) }, () => openMidiInput({ onNote: 5, onState: 'x' }));
});

// ------------------------------------------------------------- notes

test('every input is opened and listened to, and the state names them', async () => {
  const upper = new FakeInput('Stage Piano');
  const lower = new FakeInput('Pad Controller');
  const { states, notes } = await openOn(new FakeAccess([upper, lower]));
  assert.deepEqual(states, [{ supported: true, granted: true, inputs: ['Stage Piano', 'Pad Controller'] }]);
  assert.equal(upper.opened, 1, 'a port that is not open delivers nothing');
  assert.equal(lower.opened, 1);
  upper.send([NOTE_ON, 60, 127], 1500);
  lower.send([NOTE_ON, 36, 64], 1750);
  assert.deepEqual(notes, [
    [60, 1, true, 1.5],
    [36, 64 / 127, true, 1.75],
  ]);
});

test('note-on with velocity 0 is a note-off, and note-offs carry velocity 0', async () => {
  const keyboard = new FakeInput('Keys');
  const { notes } = await openOn(new FakeAccess([keyboard]));
  keyboard.send([NOTE_ON, 64, 1], 1000);
  keyboard.send([NOTE_ON, 64, 0], 1100);
  keyboard.send([NOTE_ON, 65, 90], 1200);
  keyboard.send([NOTE_OFF, 65, 77], 1300);
  assert.deepEqual(notes, [
    [64, 1 / 127, true, 1.0],
    [64, 0, false, 1.1],
    [65, 90 / 127, true, 1.2],
    [65, 0, false, 1.3],
  ]);
});

test('notes on every channel are taken', async () => {
  const keyboard = new FakeInput('Keys');
  const { notes } = await openOn(new FakeAccess([keyboard]));
  for (let channel = 0; channel < 16; channel++) {
    keyboard.send([NOTE_ON | channel, 40 + channel, 127], 100 * channel + 1);
    keyboard.send([NOTE_OFF | channel, 40 + channel, 0], 100 * channel + 50);
  }
  assert.equal(notes.length, 32);
  assert.deepEqual(notes[30], [55, 1, true, 1.501]);
  assert.deepEqual(notes[31], [55, 0, false, 1.55]);
});

test('every other kind of message is ignored', async () => {
  const keyboard = new FakeInput('Keys');
  const { notes, pedals } = await openOn(new FakeAccess([keyboard]));
  const others = [
    [0xa0, 60, 50], // polyphonic key pressure
    [0xa0, 64, 127], // the same, of the key that has the pedal's number
    [0xb0, 1, 127], // modulation wheel
    [0xb0, 66, 127], // the middle pedal
    [0xb0, 67, 127], // the left pedal
    [0xb0, 64], // the right one, cut short
    [0xb0, 123, 0], // all notes off
    [0xc0, 5], // program change
    [0xd0, 90], // channel pressure
    [0xe0, 0, 64], // pitch bend
    [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7], // system exclusive
    [0xf8], // timing clock
    [0xfe], // active sensing
    [0x90, 60], // a note-on cut short
    [0x90],
    [],
  ];
  for (const bytes of others) keyboard.send(bytes, 500);
  keyboard.dispatch('midimessage', { timeStamp: 500 });
  keyboard.dispatch('midimessage', { data: null, timeStamp: 500 });
  assert.deepEqual([notes, pedals], [[], []]);
  keyboard.send([NOTE_ON, 60, 100], 600);
  assert.equal(notes.length, 1, 'and the input still works after them');
});

// ------------------------------------------------------------- the sustain pedal

test('the sustain pedal is down from 64 on, and is told when it changes, on whatever channel', async () => {
  const keyboard = new FakeInput('Keys');
  const { pedals, notes } = await openOn(new FakeAccess([keyboard]));
  // A pedal that tells how far it is down sends every step of the way.
  const values = [[0, 100], [30, 110], [63, 120], [64, 130], [90, 140], [127, 150], [127, 160], [70, 170], [63, 180], [0, 190]];
  for (const [value, ms] of values) keyboard.send([CONTROL, SUSTAIN, value], ms);
  assert.deepEqual(pedals, [[true, 0.13], [false, 0.18]]);
  keyboard.send([CONTROL | 9, SUSTAIN, 127], 300);
  keyboard.send([CONTROL | 9, SUSTAIN, 0], 400);
  assert.deepEqual(pedals.slice(2), [[true, 0.3], [false, 0.4]]);
  assert.deepEqual(notes, []);
});

test('two keyboards: the pedal is down as long as one of the two is', async () => {
  const upper = new FakeInput('Upper');
  const lower = new FakeInput('Lower');
  const { pedals } = await openOn(new FakeAccess([upper, lower]));
  upper.send([CONTROL, SUSTAIN, 127], 100);
  lower.send([CONTROL, SUSTAIN, 127], 200);
  upper.send([CONTROL, SUSTAIN, 0], 300);
  assert.deepEqual(pedals, [[true, 0.1]]);
  lower.send([CONTROL, SUSTAIN, 0], 400);
  assert.deepEqual(pedals, [[true, 0.1], [false, 0.4]]);
});

test('a pedal that is still down when its keyboard goes away comes up, after the keys; plugged in again it begins up', async () => {
  const keyboard = new FakeInput('Keys');
  const access = new FakeAccess([keyboard]);
  const order = [];
  const { pedals } = await openOn(access, {
    clock: () => 7,
    onNote: (midi, velocity, isOn) => order.push([midi, isOn]),
    onPedal: (...args) => order.push(args) && pedals.push(args),
  });
  atPageTime(1000, () => {
    keyboard.send([CONTROL, SUSTAIN, 100], 400);
    keyboard.send([NOTE_ON, 60, 100], 1000);
    access.unplug(keyboard, { keep: true });
    assert.deepEqual(order, [[true, 6.4], [60, true], [60, false], [false, 7]], 'on the given clock, as the keys');
    keyboard.state = 'connected';
    access.dispatch('statechange', { port: keyboard });
    keyboard.send([CONTROL, SUSTAIN, 0], 1000);
    assert.equal(pedals.length, 2, 'it was up');
    keyboard.send([CONTROL, SUSTAIN, 127], 1000);
    assert.deepEqual(pedals[2], [true, 7]);
  });
});

test('a message without a usable time stamp is stamped on arrival', async () => {
  const keyboard = new FakeInput('Keys');
  const { notes } = await openOn(new FakeAccess([keyboard]));
  for (const stamp of [undefined, 0, NaN]) {
    const before = performance.now() / 1000;
    keyboard.send([NOTE_ON, 60, 100], stamp);
    const after = performance.now() / 1000;
    const time = notes.at(-1)[3];
    assert.ok(time >= before && time <= after, `time stamp ${stamp}: got ${time}, expected between ${before} and ${after}`);
  }
});

test('with a clock given, times are told on it, set back by as long as the message has waited', async () => {
  const keyboard = new FakeInput('Keys');
  const access = new FakeAccess([keyboard]);
  let reading = 100; // the given clock, in seconds; the page's own clock stands at 5 s meanwhile
  const { notes } = await openOn(access, { clock: () => reading });
  const told = () => notes.at(-1)[3];
  const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual}, expected ${expected}`);
  atPageTime(5000, () => {
    keyboard.send([NOTE_ON, 60, 100], 5000);
    near(told(), 100, 'a message handled as it arrives');
    reading = 250.5;
    keyboard.send([NOTE_ON, 62, 100], 4700);
    near(told(), 250.2, 'a message that has waited 0.3 s');
    keyboard.send([NOTE_OFF, 62, 0], 3800);
    near(told(), 249.3, 'a release that has waited 1.2 s');
    keyboard.send([NOTE_ON, 62, 100], 5002);
    near(told(), 250.5, 'a message stamped ahead of the page clock is not told as still to come');
    for (const stamp of [undefined, 0, NaN, -40]) {
      keyboard.send([NOTE_ON, 64, 100], stamp);
      near(told(), 250.5, `a message with time stamp ${stamp} is taken as received now`);
    }
    reading = 300;
    access.unplug(keyboard);
  });
  const hanging = notes.slice(-3).map(([midi, , isOn, time]) => [midi, isOn, time]);
  assert.deepEqual(hanging, [[60, false, 300], [62, false, 300], [64, false, 300]], 'keys left hanging are released at its reading too');
});

test('a clock that is not a function is not used', async () => {
  const keyboard = new FakeInput('Keys');
  const { notes } = await openOn(new FakeAccess([keyboard]), { clock: 12 });
  keyboard.send([NOTE_ON, 60, 127], 1500);
  assert.deepEqual(notes, [[60, 1, true, 1.5]]);
});

// ------------------------------------------------------------- devices coming and going

test('an input plugged in later is listened to, and the state says so', async () => {
  const access = new FakeAccess();
  const { states, notes } = await openOn(access);
  assert.deepEqual(states, [{ supported: true, granted: true, inputs: [] }]);
  const keyboard = new FakeInput('Late Keys');
  access.plug(keyboard);
  assert.deepEqual(states.at(-1), { supported: true, granted: true, inputs: ['Late Keys'] });
  assert.equal(states.length, 2);
  keyboard.send([NOTE_ON, 72, 127], 2000);
  assert.deepEqual(notes, [[72, 1, true, 2]]);
});

test('an input that is removed is dropped, whether or not the browser keeps it in its list', async () => {
  for (const keep of [false, true]) {
    const stays = new FakeInput('Stays');
    const goes = new FakeInput('Goes');
    const access = new FakeAccess([stays, goes]);
    const { states, notes } = await openOn(access);
    access.unplug(goes, { keep });
    assert.deepEqual(states.at(-1).inputs, ['Stays'], `keep=${keep}`);
    assert.equal(goes.count('midimessage'), 0, 'its listener is taken off');
    assert.equal(stays.count('midimessage'), 1);
    stays.send([NOTE_ON, 60, 127], 100);
    assert.equal(notes.length, 1);
  }
});

test('an input that comes back is listened to again, once', async () => {
  const keyboard = new FakeInput('Keys');
  const access = new FakeAccess([keyboard]);
  const { states, notes } = await openOn(access);
  access.unplug(keyboard, { keep: true });
  keyboard.state = 'connected';
  access.dispatch('statechange', { port: keyboard });
  assert.deepEqual(
    states.map((s) => s.inputs),
    [['Keys'], [], ['Keys']]
  );
  assert.equal(keyboard.count('midimessage'), 1);
  assert.equal(keyboard.opened, 2, 'and opened again');
  keyboard.send([NOTE_ON, 60, 127], 3000);
  assert.deepEqual(notes, [[60, 1, true, 3]]);
});

test('keys still down on an input that goes away are released', async () => {
  const stays = new FakeInput('Stays');
  const goes = new FakeInput('Goes');
  const access = new FakeAccess([stays, goes]);
  const { notes } = await openOn(access);
  stays.send([NOTE_ON, 48, 100], 1000);
  goes.send([NOTE_ON, 60, 100], 1000);
  goes.send([NOTE_ON, 64, 100], 1010);
  goes.send([NOTE_ON, 67, 100], 1020);
  goes.send([NOTE_OFF, 64, 0], 1500);
  notes.length = 0;
  const before = performance.now() / 1000;
  access.unplug(goes);
  const after = performance.now() / 1000;
  assert.deepEqual(
    notes.map(([midi, velocity, isOn]) => [midi, velocity, isOn]),
    [
      [60, 0, false],
      [67, 0, false],
    ],
    'the two keys still down on it, and not the key held on the other input'
  );
  for (const [, , , time] of notes) assert.ok(time >= before && time <= after, 'stamped with the time it was noticed');
});

test('state changes that do not change the list of inputs are not reported', async () => {
  const keyboard = new FakeInput('Keys');
  const access = new FakeAccess([keyboard]);
  const { states } = await openOn(access);
  // opening the port was itself a state change; so are output ports coming and going
  access.dispatch('statechange', { port: keyboard });
  access.dispatch('statechange', { port: { type: 'output', name: 'Synth', state: 'connected' } });
  assert.equal(states.length, 1);
  assert.equal(keyboard.count('midimessage'), 1, 'and the input is not listened to twice');
  assert.equal(keyboard.opened, 1);
});

test('inputs without a name are still listed', async () => {
  const access = new FakeAccess([new FakeInput('', { manufacturer: 'Acme' }), new FakeInput(''), new FakeInput(null)]);
  const { states } = await openOn(access);
  assert.deepEqual(states[0].inputs, ['Acme', 'MIDI input', 'MIDI input']);
});

test('an input that cannot be opened does not stop the others', async () => {
  const busy = new FakeInput('Busy', { failsToOpen: true });
  const fine = new FakeInput('Fine');
  const { states, notes } = await openOn(new FakeAccess([busy, fine]));
  assert.deepEqual(states[0].inputs, ['Busy', 'Fine']);
  fine.send([NOTE_ON, 60, 127], 100);
  assert.equal(notes.length, 1);
  // the rejected open() must not surface as an unhandled rejection: give it a turn to do so
  await new Promise((resolve) => setImmediate(resolve));
});

// ------------------------------------------------------------- close

test('close detaches everything and nothing is reported afterwards', async () => {
  const first = new FakeInput('First');
  const second = new FakeInput('Second');
  const access = new FakeAccess([first, second]);
  const { handle, notes, pedals, states } = await openOn(access);
  first.send([NOTE_ON, 60, 100], 100); // still down when the input is closed
  first.send([CONTROL, SUSTAIN, 127], 100); // and so is this
  assert.equal(access.count('statechange'), 1);
  handle.close();
  assert.equal(access.count('statechange'), 0);
  assert.equal(first.count('midimessage'), 0);
  assert.equal(second.count('midimessage'), 0);
  assert.equal(first.closed, 1, 'the ports are given back');
  assert.equal(second.closed, 1);

  const told = () => [notes.length, pedals.length, states.length];
  const before = told();
  assert.deepEqual(before, [1, 1, 1]);
  // a browser would deliver nothing now; make sure of it even if one did
  first.connection = 'open';
  first.send([NOTE_OFF, 60, 0], 200);
  first.send([CONTROL, SUSTAIN, 0], 200);
  access.plug(new FakeInput('Too Late'));
  access.unplug(second);
  assert.deepEqual(told(), before);

  handle.close();
  assert.equal(first.closed, 1, 'closing twice does nothing more');
});

test('a handler may close the input from inside a call', async () => {
  const one = new FakeInput('One');
  const two = new FakeInput('Two');
  const access = new FakeAccess([one, two]);
  const notes = [];
  const pedals = [];
  const states = [];
  let handle = null;
  const requestMIDIAccess = () => Promise.resolve(access);
  handle = await withNavigator({ requestMIDIAccess }, () =>
    openMidiInput({
      onNote: (...args) => {
        notes.push(args);
        if (!args[2]) handle.close(); // at the first release
      },
      onPedal: (isDown) => pedals.push(isDown),
      onState: (state) => states.push(state),
    })
  );
  one.send([NOTE_ON, 60, 100], 100);
  one.send([NOTE_ON, 62, 100], 110);
  two.send([NOTE_ON, 64, 100], 120);
  two.send([CONTROL, SUSTAIN, 127], 130);
  // both inputs go at once with three keys down: the first release closes everything
  one.state = 'disconnected';
  two.state = 'disconnected';
  access.inputs.clear();
  access.dispatch('statechange', { port: one });
  assert.equal(notes.filter(([, , isOn]) => !isOn).length, 1, 'no handler is called once close() has been called');
  assert.deepEqual(pedals, [true]);
  assert.equal(states.length, 1);
  assert.equal(access.count('statechange'), 0);
});
