import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createLiveness } from '../../src/uploadLiveness.js';

// An in-memory BroadcastChannel: every instance is one browser tab's end of the channel.
// Like the real one, a message reaches all other instances, never the sender, and later.
let bus;
class Channel {
  constructor() { bus.push(this); this.onmessage = null; }
  postMessage(data) {
    for (const other of bus) {
      if (other !== this) queueMicrotask(() => other.onmessage && other.onmessage({ data }));
    }
  }
}

// Web Locks as one browser shares them between tabs
function webLocks() {
  const held = new Set();
  return {
    held,
    api: {
      request(name, callback) {
        held.add(name);
        return Promise.resolve(callback()).then(() => { held.delete(name); });
      },
      query: async () => ({ held: [...held].map(name => ({ name })) })
    }
  };
}

let waits;
const wait = ms => { waits.push(ms); return new Promise(resolve => setImmediate(resolve)); };
const tab = (locks) => createLiveness({ locks, Channel, wait });

beforeEach(() => { bus = []; waits = []; });

test('without Web Locks a second tab learns what the first tab holds', async () => {
  const first = tab(undefined);
  const second = tab(undefined);
  first.hold('upload:a');
  first.hold('upload:b');
  assert.deepEqual((await second.held()).sort(), ['upload:a', 'upload:b']);
});

test('without Web Locks a released upload is no longer reported', async () => {
  const first = tab(undefined);
  const second = tab(undefined);
  const release = first.hold('upload:a');
  release();
  assert.deepEqual(await second.held(), []);
});

test('without Web Locks and with no other tab, nothing is held after a short wait', async () => {
  const only = tab(undefined);
  only.hold('upload:a');          // its own uploads are not "another tab"
  assert.deepEqual(await only.held(), []);
  assert.deepEqual(waits, [300]);
});

test('answers from several tabs are combined', async () => {
  const first = tab(undefined);
  const second = tab(undefined);
  const third = tab(undefined);
  first.hold('upload:a');
  second.hold('upload:b');
  assert.deepEqual((await third.held()).sort(), ['upload:a', 'upload:b']);
});

test('with Web Locks the browser is asked directly, without waiting', async () => {
  const locks = webLocks();
  const first = tab(locks.api);
  const second = tab(locks.api);
  const release = first.hold('upload:a');
  assert.deepEqual(await second.held(), ['upload:a']);
  assert.deepEqual(waits, []);
  release(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await second.held(), []);
});

test('a tab with Web Locks still answers a tab that has to ask', async () => {
  const locks = webLocks();
  const first = tab(locks.api);
  const second = tab(undefined);
  first.hold('upload:a');
  assert.deepEqual(await second.held(), ['upload:a']);
});

test('with neither Web Locks nor a channel nothing can be known', async () => {
  const alone = createLiveness({ locks: undefined, Channel: undefined, wait });
  alone.hold('upload:a')();
  assert.deepEqual(await alone.held(), []);
  assert.deepEqual(waits, []);
});
