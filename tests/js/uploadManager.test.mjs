import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createUploadManager } from '../../src/uploadManager.js';

const INIT_RESPONSE = {
  videoId: 'v1',
  collectionId: 'c1',
  tusCredentials: {
    signature: 's',
    expiration: 123,
    libraryId: 9,
    videoId: 'v1',
    endpoint: 'https://tus.example'
  }
};

const ctx = {
  scope: 's1',
  apiEndpoint: 'bunny-stream',
  parentType: 'page',
  parentId: 'work/x',
  collection: null
};

let m, posts, tusUploads, notes, scheduled, state, listeners, failing, held;

const video = (name, size = 100) => ({ name, size, type: 'video/mp4' });
const tick = () => new Promise(resolve => setImmediate(resolve));
const route = path => path.split('/').pop();

// The next request to this route rejects
const failNext = name => failing.add(name);

// The next request to this route waits until release() is called
const holdNext = name => {
  const gate = {};
  gate.promise = new Promise(resolve => { gate.release = resolve; });
  held.set(name, gate);
  return gate;
};

beforeEach(() => {
  posts = [];
  tusUploads = [];
  notes = [];
  scheduled = [];
  state = { path: 'pages/work+x', reloads: 0 };
  listeners = { beforeunload: [] };
  failing = new Set();
  held = new Map();

  m = createUploadManager({
    api: {
      post: async (path, data) => {
        posts.push([path, data]);
        const name = route(path);
        if (held.has(name)) {
          const gate = held.get(name);
          held.delete(name);
          await gate.promise;
        }
        if (failing.has(name)) {
          failing.delete(name);
          throw new Error(name + ' failed');
        }
        return name === 'init-upload' ? INIT_RESPONSE : { success: true };
      }
    },
    createTusUpload: (file, options) => {
      const upload = {
        file,
        options,
        started: 0,
        aborted: 0,
        start() { this.started++; },
        abort() { this.aborted++; }
      };
      tusUploads.push(upload);
      return upload;
    },
    notify: {
      success: message => notes.push(['success', message]),
      error: message => notes.push(['error', message])
    },
    view: {
      path: () => state.path,
      reload: () => { state.reloads++; }
    },
    win: {
      addEventListener: (type, fn) => { listeners[type].push(fn); },
      removeEventListener: (type, fn) => {
        listeners[type] = listeners[type].filter(l => l !== fn);
      }
    },
    schedule: (fn, ms) => { scheduled.push([fn, ms]); }
  });
});

test('add queues only video files and reports the count', async () => {
  const n = m.add([video('a.mp4'), { name: 'x.pdf', size: 1, type: 'application/pdf' }], ctx);
  assert.equal(n, 1);
  assert.deepEqual(m.list('s1').map(u => u.filename), ['a.mp4']);
});

test('first item is initialised, then uploaded through tus with the Bunny headers', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  assert.deepEqual(posts[0], ['bunny-stream/init-upload',
    { filename: 'a.mp4', parentType: 'page', parentId: 'work/x', collection: null }]);
  const o = tusUploads[0].options;
  assert.equal(o.endpoint, 'https://tus.example');
  assert.equal(o.chunkSize, 5 * 1024 * 1024);
  assert.deepEqual(o.headers, { AuthorizationSignature: 's', AuthorizationExpire: '123', VideoId: 'v1', LibraryId: '9' });
  assert.deepEqual(o.metadata, { filetype: 'video/mp4', title: 'a.mp4' });
  assert.equal(tusUploads[0].started, 1);
  assert.equal(m.list('s1')[0].status, 'uploading');
});

test('progress is reflected in the snapshot and notifies subscribers', async () => {
  let calls = 0; m.subscribe(() => calls++);
  m.add([video('a.mp4', 200)], ctx); await tick();
  const before = calls;
  tusUploads[0].options.onProgress(50, 200);
  assert.equal(m.list('s1')[0].progress, 25);
  assert.equal(m.list('s1')[0].uploaded, 50);
  assert.ok(calls > before);
});

test('success finalizes, notifies, and removes the item after 2000 ms', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  await tusUploads[0].options.onSuccess(); await tick();
  assert.deepEqual(posts[1], ['bunny-stream/finalize-upload',
    { videoId: 'v1', collectionId: 'c1', filename: 'a.mp4', parentType: 'page', parentId: 'work/x' }]);
  assert.equal(m.list('s1')[0].status, 'complete');
  assert.equal(notes[0][0], 'success');
  assert.equal(scheduled[0][1], 2000);
  scheduled[0][0]();
  assert.deepEqual(m.list('s1'), []);
});

test('uploads run one at a time, in order', async () => {
  m.add([video('a.mp4'), video('b.mp4')], ctx); await tick();
  assert.deepEqual(m.list('s1').map(u => u.status), ['uploading', 'pending']);
  await tusUploads[0].options.onSuccess(); await tick();
  assert.equal(m.list('s1')[1].status, 'uploading');
});

test('list returns only the requested scope, and snapshots hold no native objects', async () => {
  m.add([video('a.mp4')], ctx);
  m.add([video('b.mp4')], { ...ctx, scope: 's2' });
  assert.deepEqual(m.list('s2').map(u => u.filename), ['b.mp4']);
  assert.deepEqual(Object.keys(m.list('s1')[0]).sort(),
    ['error', 'filename', 'id', 'progress', 'size', 'stage', 'status', 'uploaded']);
});

test('unsubscribe stops notifications', () => {
  let calls = 0; const off = m.subscribe(() => calls++); off();
  m.add([video('a.mp4')], ctx);
  assert.equal(calls, 0);
});
