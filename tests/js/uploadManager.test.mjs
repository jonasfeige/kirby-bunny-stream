import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createUploadManager } from '../../src/uploadManager.js';

// The plugin's real English strings, rendered like the Panel's $t()
const EN = JSON.parse(readFileSync(new URL('../../translations/en.json', import.meta.url), 'utf8'));
const DE = JSON.parse(readFileSync(new URL('../../translations/de.json', import.meta.url), 'utf8'));
const translate = (key, data = {}) => {
  if (!(key in EN)) throw new Error('Missing translation: ' + key);
  return EN[key].replace(/\{(\w+)\}/g, (match, name) => data[name]);
};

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

let m, posts, tusUploads, notes, scheduled, state, listeners, failing, held, answers, storage, locks;

const STORAGE_KEY = 'jonasfeige.kirby-bunny-stream.uploads';
const stored = () => JSON.parse(storage.data.get(STORAGE_KEY) || '[]');

// What tus-js-client reports when a request got no answer / was answered with an error status
const networkError = () => ({ message: 'tus: failed to resume upload, caused by [object ProgressEvent]', originalRequest: {}, originalResponse: null });
const serverError = status => ({ message: 'tus: unexpected response', originalRequest: {}, originalResponse: { getStatus: () => status } });

const video = (name, size = 100) => ({ name, size, type: 'video/mp4' });
const tick = () => new Promise(resolve => setImmediate(resolve));
const route = path => path.split('/').pop();

// The next request to this route rejects
const failNext = name => failing.add(name);

// The next request to this route resolves with this response
const answerNext = (name, response) => answers.set(name, response);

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
  state = { path: 'pages/work+x', reloads: 0, now: 100 };
  listeners = { beforeunload: [], online: [] };
  failing = new Set();
  held = new Map();
  answers = new Map();
  storage = {
    data: new Map(),
    broken: false,
    getItem(key) { return this.data.has(key) ? this.data.get(key) : null; },
    setItem(key, value) {
      if (this.broken) throw new Error('storage is full');
      this.data.set(key, value);
    },
    removeItem(key) { this.data.delete(key); }
  };
  // mine: held by the manager under test. foreign: held by another browser tab.
  locks = { mine: new Set(), foreign: new Set() };

  m = build();
});

// A fresh manager on the same browser storage, as after closing and reopening the tab
function reopen() {
  locks.mine.clear();
  m = build();
  return m;
}

function build() {

  return createUploadManager({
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
        if (answers.has(name)) {
          const response = answers.get(name);
          answers.delete(name);
          return response;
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
        url: null,
        // Like tus-js-client: the upload URL exists once the upload was created on the server
        start() {
          this.started++;
          this.url = this.options.uploadUrl || 'https://tus.example/files/' + tusUploads.indexOf(this);
          if (this.options.onUploadUrlAvailable) this.options.onUploadUrlAvailable();
        },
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
    schedule: (fn, ms) => { scheduled.push([fn, ms]); },
    storage,
    locks: {
      hold: name => { locks.mine.add(name); return () => locks.mine.delete(name); },
      held: async () => {
        if (locks.onHeld) locks.onHeld();
        return [...locks.mine, ...locks.foreign];
      }
    },
    now: () => state.now,
    t: (key, data) => (state.t || translate)(key, data)
  });
}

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
    ['error', 'expired', 'filename', 'id', 'progress', 'size', 'stage', 'status', 'uploaded']);
});

test('unsubscribe stops notifications', () => {
  let calls = 0; const off = m.subscribe(() => calls++); off();
  m.add([video('a.mp4')], ctx);
  assert.equal(calls, 0);
});

test('tus retries for about four minutes before giving up', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  assert.deepEqual(tusUploads[0].options.retryDelays, [0, 3000, 5000, 10000, 20000, 30000, 60000, 60000, 60000]);
});

test('a tus error marks the item failed at the upload stage and moves on', async () => {
  m.add([video('a.mp4'), video('b.mp4')], ctx); await tick();
  tusUploads[0].options.onError(networkError()); await tick();
  const [a, b] = m.list('s1');
  assert.deepEqual([a.status, a.stage, a.error], ['error', 'upload', EN['bunny-stream.upload.error.connection']]);
  assert.equal(b.status, 'uploading');
});

test('retry at the upload stage continues the same upload URL with fresh retries, without a new init', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(networkError());
  m.retry(m.list('s1')[0].id); await tick();
  // A new tus object (its automatic retries start over) that resumes the existing upload
  assert.equal(tusUploads.length, 2);
  assert.equal(tusUploads[1].options.uploadUrl, 'https://tus.example/files/0');
  assert.deepEqual(tusUploads[1].options.headers, tusUploads[0].options.headers);
  assert.equal(tusUploads[1].started, 1);
  assert.equal(posts.filter(p => p[0].endsWith('init-upload')).length, 1);
  assert.equal(m.list('s1')[0].status, 'uploading');
});

test('retry at the finalize stage repeats only the finalize request', async () => {
  failNext('finalize-upload');
  m.add([video('a.mp4')], ctx); await tick();
  await tusUploads[0].options.onSuccess(); await tick();
  assert.deepEqual([m.list('s1')[0].status, m.list('s1')[0].stage], ['error', 'finalize']);
  m.retry(m.list('s1')[0].id); await tick();
  assert.equal(m.list('s1')[0].status, 'complete');
  assert.equal(tusUploads[0].started, 1);
});

test('retry at the init stage repeats init', async () => {
  failNext('init-upload');
  m.add([video('a.mp4')], ctx); await tick();
  assert.equal(m.list('s1')[0].stage, 'init');
  m.retry(m.list('s1')[0].id); await tick();
  assert.equal(m.list('s1')[0].status, 'uploading');
});

test('retry at the upload stage waits its turn while another upload is running', async () => {
  m.add([video('a.mp4'), video('b.mp4')], ctx); await tick();
  tusUploads[0].options.onError(networkError()); await tick();
  m.retry(m.list('s1')[0].id); await tick();
  assert.equal(tusUploads.length, 2);
  assert.equal(m.list('s1')[0].status, 'pending');
  await tusUploads[1].options.onSuccess(); await tick();
  assert.equal(tusUploads[2].options.uploadUrl, 'https://tus.example/files/0');
  assert.equal(posts.filter(p => p[0].endsWith('init-upload')).length, 2);
});

test('dismiss deletes the Bunny record and removes the item', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(networkError());
  await m.dismiss(m.list('s1')[0].id);
  assert.deepEqual(posts.at(-1), ['bunny-stream/cancel-upload', { videoId: 'v1', collectionId: 'c1' }]);
  assert.deepEqual(m.list('s1'), []);
});

test('dismiss after a failed init sends no cleanup request', async () => {
  failNext('init-upload');
  m.add([video('a.mp4')], ctx); await tick();
  await m.dismiss(m.list('s1')[0].id);
  assert.equal(posts.filter(p => p[0].endsWith('cancel-upload')).length, 0);
  assert.deepEqual(m.list('s1'), []);
});

test('dismiss removes the item even when the cleanup request fails', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(networkError());
  failNext('cancel-upload');
  await m.dismiss(m.list('s1')[0].id);
  assert.deepEqual(m.list('s1'), []);
});

test('cancel while uploading aborts, cleans up, removes the item and starts the next', async () => {
  m.add([video('a.mp4'), video('b.mp4')], ctx); await tick();
  await m.cancel(m.list('s1')[0].id); await tick();
  assert.equal(tusUploads[0].aborted, 1);
  assert.ok(posts.some(p => p[0].endsWith('cancel-upload')));
  assert.deepEqual(m.list('s1').map(u => [u.filename, u.status]), [['b.mp4', 'uploading']]);
});

test('cancel during init starts no tus upload and cleans up the record once init returns', async () => {
  const gate = holdNext('init-upload');
  m.add([video('a.mp4')], ctx); await tick();   // the init request is now in flight
  await m.cancel(m.list('s1')[0].id);
  gate.release(); await tick();
  assert.equal(tusUploads.length, 0);
  assert.deepEqual(posts.at(-1), ['bunny-stream/cancel-upload', { videoId: 'v1', collectionId: 'c1' }]);
});

test('the unload guard exists only while something is active', async () => {
  assert.equal(listeners.beforeunload.length, 0);
  m.add([video('a.mp4')], ctx); await tick();
  assert.equal(listeners.beforeunload.length, 1);
  const e = { preventDefault() { this.prevented = true; } };
  listeners.beforeunload[0](e);
  assert.equal(e.prevented, true);
  tusUploads[0].options.onError(networkError());
  assert.equal(listeners.beforeunload.length, 0);
});

test('the view reloads after completion only when still on the starting view', async () => {
  state.path = 'pages/work+x';
  m.add([video('a.mp4')], ctx); await tick();
  await tusUploads[0].options.onSuccess(); await tick();
  scheduled.shift()[0]();
  assert.equal(state.reloads, 1);

  m.add([video('b.mp4')], ctx); await tick();
  state.path = 'pages/elsewhere';
  await tusUploads[1].options.onSuccess(); await tick();
  scheduled.shift()[0]();
  assert.equal(state.reloads, 1);
  assert.equal(notes.filter(n => n[0] === 'success').length, 2);
});

test('dismiss after a failed finalize keeps the fully uploaded video on Bunny', async () => {
  failNext('finalize-upload');
  m.add([video('a.mp4')], ctx); await tick();
  await tusUploads[0].options.onSuccess(); await tick();
  await m.dismiss(m.list('s1')[0].id);
  assert.equal(posts.filter(p => p[0].endsWith('cancel-upload')).length, 0);
  assert.deepEqual(m.list('s1'), []);
});

test('tus keeps retrying while the browser is offline, but not on a rejected request', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  const shouldRetry = tusUploads[0].options.onShouldRetry;
  const withStatus = status => ({ originalResponse: { getStatus: () => status } });
  assert.equal(shouldRetry({ originalResponse: null }), true);   // no response: network down
  assert.equal(shouldRetry(withStatus(502)), true);
  assert.equal(shouldRetry(withStatus(423)), true);
  assert.equal(shouldRetry(withStatus(409)), true);
  assert.equal(shouldRetry(withStatus(403)), false);
});

test('a failed upload is announced with a notification', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(networkError());
  assert.deepEqual(notes, [['error', 'Upload of a.mp4 failed: ' + EN['bunny-stream.upload.error.connection']]]);
});

test('the next upload waits until a cancelled video is deleted on Bunny', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  const gate = holdNext('cancel-upload');
  m.cancel(m.list('s1')[0].id);
  m.add([video('a.mp4')], ctx); await tick();
  assert.equal(posts.filter(p => p[0].endsWith('init-upload')).length, 1);
  gate.release(); await tick();
  assert.equal(posts.filter(p => p[0].endsWith('init-upload')).length, 2);
});

test('a cleanup request that fails is announced', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  failNext('cancel-upload');
  await m.cancel(m.list('s1')[0].id);
  assert.equal(notes.length, 1);
  assert.equal(notes[0][0], 'error');
  assert.match(notes[0][1], /a\.mp4/);
});

test('a cleanup the server reports as failed is announced', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  answerNext('cancel-upload', { success: false, error: 'nope' });
  await m.cancel(m.list('s1')[0].id);
  assert.equal(notes.length, 1);
  assert.equal(notes[0][0], 'error');
});

test('cancel before the init request went out sends nothing at all', async () => {
  m.add([video('a.mp4')], ctx);
  await m.cancel(m.list('s1')[0].id); await tick();
  assert.deepEqual(posts, []);
  assert.equal(tusUploads.length, 0);
});

// --- Unfinished uploads survive closing the browser tab ---

// Starts a.mp4 (100 bytes), lets 50 bytes through, then "closes the tab"
async function interrupt() {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onChunkComplete(50, 50, 100);
  reopen();
  await m.restore();
}

test('a running upload is remembered in browser storage', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onChunkComplete(50, 50, 100);
  assert.deepEqual(stored(), [{
    videoId: 'v1',
    collectionId: 'c1',
    filename: 'a.mp4',
    size: 100,
    uploaded: 50,
    uploadUrl: 'https://tus.example/files/0',
    transferred: false,
    credentials: INIT_RESPONSE.tusCredentials,
    context: ctx
  }]);
});

test('a finished upload is forgotten', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  await tusUploads[0].options.onSuccess(); await tick();
  assert.deepEqual(stored(), []);
});

test('a cancelled upload is forgotten', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  await m.cancel(m.list('s1')[0].id);
  assert.deepEqual(stored(), []);
});

test('after reopening, restore lists the upload as interrupted with its progress', async () => {
  await interrupt();
  const [a] = m.list('s1');
  assert.deepEqual([a.filename, a.status, a.uploaded, a.progress, a.expired], ['a.mp4', 'interrupted', 50, 50, false]);
  assert.equal(m.hasActive(), false);
});

test('adding the same file again continues the interrupted upload without a new init', async () => {
  await interrupt();
  m.add([video('a.mp4')], ctx); await tick();
  assert.equal(m.list('s1').length, 1);
  assert.equal(m.list('s1')[0].status, 'uploading');
  assert.equal(posts.filter(p => p[0].endsWith('init-upload')).length, 1);
  const o = tusUploads[1].options;
  assert.equal(o.uploadUrl, 'https://tus.example/files/0');
  assert.deepEqual(o.headers, { AuthorizationSignature: 's', AuthorizationExpire: '123', VideoId: 'v1', LibraryId: '9' });
  await o.onSuccess(); await tick();
  assert.deepEqual(posts.at(-1), ['bunny-stream/finalize-upload',
    { videoId: 'v1', collectionId: 'c1', filename: 'a.mp4', parentType: 'page', parentId: 'work/x' }]);
  assert.deepEqual(stored(), []);
});

test('a file with the same name but another size is a new upload', async () => {
  await interrupt();
  m.add([video('a.mp4', 999)], ctx); await tick();
  assert.deepEqual(m.list('s1').map(u => u.status), ['interrupted', 'uploading']);
});

test('the same file in another field does not continue the upload', async () => {
  await interrupt();
  m.add([video('a.mp4')], { ...ctx, scope: 's2' }); await tick();
  assert.equal(m.list('s1')[0].status, 'interrupted');
  assert.equal(m.list('s2').length, 1);
});

test('an interrupted upload past its signature expiry is marked expired and not continued', async () => {
  await interrupt();
  state.now = 123;
  assert.equal(m.list('s1')[0].expired, true);
  m.add([video('a.mp4')], ctx); await tick();
  assert.deepEqual(m.list('s1').map(u => u.status), ['interrupted', 'uploading']);
});

test('dismissing an interrupted upload deletes the video on Bunny and forgets it', async () => {
  await interrupt();
  await m.dismiss(m.list('s1')[0].id);
  assert.deepEqual(posts.at(-1), ['bunny-stream/cancel-upload', { videoId: 'v1', collectionId: 'c1' }]);
  assert.deepEqual(m.list('s1'), []);
  assert.deepEqual(stored(), []);
});

test('an upload that is still running in another tab is not restored', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  locks.foreign = new Set(locks.mine);      // the first tab stays open
  reopen();
  await m.restore();
  assert.deepEqual(m.list('s1'), []);
});

test('restore does not duplicate uploads this tab already has', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  await m.restore();
  await m.restore();
  assert.equal(m.list('s1').length, 1);
  assert.equal(m.list('s1')[0].status, 'uploading');
});

test('restoring twice lists an interrupted upload once', async () => {
  await interrupt();
  await m.restore();
  assert.equal(m.list('s1').length, 1);
});

test('an upload interrupted after the transfer only needs the file record, not the file', async () => {
  failNext('finalize-upload');
  m.add([video('a.mp4')], ctx); await tick();
  await tusUploads[0].options.onSuccess(); await tick();
  assert.equal(stored()[0].transferred, true);
  reopen(); await m.restore();
  const [a] = m.list('s1');
  assert.deepEqual([a.status, a.stage], ['error', 'finalize']);
  m.retry(a.id); await tick();
  assert.equal(m.list('s1')[0].status, 'complete');
  assert.equal(tusUploads.length, 1);
  assert.deepEqual(stored(), []);
});

test('uploading works when browser storage is unusable', async () => {
  storage.broken = true;
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onChunkComplete(50, 50, 100);
  assert.equal(m.list('s1')[0].status, 'uploading');
});

test('garbage in browser storage is ignored', async () => {
  storage.data.set(STORAGE_KEY, '{not json');
  await m.restore();
  assert.deepEqual(m.list('s1'), []);
  storage.data.set(STORAGE_KEY, JSON.stringify([{ nonsense: true }, null, 7]));
  await m.restore();
  assert.deepEqual(m.list('s1'), []);
});

// --- Continuing through the interrupted item itself: only the same file is accepted ---

test('continueWith accepts the same file and continues the upload', async () => {
  await interrupt();
  const ok = m.continueWith(m.list('s1')[0].id, video('a.mp4'), ctx); await tick();
  assert.equal(ok, true);
  assert.equal(m.list('s1').length, 1);
  assert.equal(m.list('s1')[0].status, 'uploading');
  assert.equal(tusUploads[1].options.uploadUrl, 'https://tus.example/files/0');
  assert.equal(posts.filter(p => p[0].endsWith('init-upload')).length, 1);
});

test('continueWith rejects another file and starts nothing', async () => {
  await interrupt();
  const before = posts.length;
  assert.equal(m.continueWith(m.list('s1')[0].id, video('b.mp4'), ctx), false);
  assert.equal(m.continueWith(m.list('s1')[0].id, video('a.mp4', 999), ctx), false);
  await tick();
  assert.deepEqual(m.list('s1').map(u => u.status), ['interrupted']);
  assert.equal(posts.length, before);
  assert.equal(tusUploads.length, 1);
});

test('continueWith rejects an expired upload', async () => {
  await interrupt();
  state.now = 123;
  assert.equal(m.continueWith(m.list('s1')[0].id, video('a.mp4'), ctx), false);
  assert.equal(m.list('s1')[0].status, 'interrupted');
});

// --- Translations ---

test('every message has an English and a German text with the same placeholders', () => {
  assert.deepEqual(Object.keys(DE), Object.keys(EN));
  const placeholders = text => (text.match(/\{\w+\}/g) || []).sort();
  for (const key of Object.keys(EN)) {
    assert.deepEqual(placeholders(DE[key]), placeholders(EN[key]), key);
  }
});

test('a failure without a message of its own gets a translated one', async () => {
  failNext('init-upload');
  m.add([video('a.mp4')], ctx); await tick();
  // the fake request fails with its own message, so use a tus error without one
  m.add([video('b.mp4')], ctx); await tick();
  tusUploads[0].options.onError({});
  assert.equal(m.list('s1')[1].error, EN['bunny-stream.upload.error.transfer']);
  assert.equal(notes.at(-1)[1], 'Upload of b.mp4 failed: Upload failed');
});

test('all messages go through the translation function', async () => {
  state.t = key => '[' + key + ']';
  m = build();

  // success
  m.add([video('a.mp4')], ctx); await tick();
  await tusUploads[0].options.onSuccess(); await tick();
  // transfer failure without a message, then a cleanup that fails
  m.add([video('b.mp4')], ctx); await tick();
  tusUploads[1].options.onError({});
  failNext('cancel-upload');
  await m.dismiss(m.list('s1').find(u => u.filename === 'b.mp4').id);
  // finalize failure: the request error has its own message, the notification is ours
  failNext('finalize-upload');
  m.add([video('c.mp4')], ctx); await tick();
  await tusUploads[2].options.onSuccess(); await tick();

  assert.deepEqual(notes.map(n => n[1]), [
    '[bunny-stream.upload.success]',
    '[bunny-stream.upload.failed]',
    '[bunny-stream.upload.cleanupFailed]',
    '[bunny-stream.upload.failed]'
  ]);
});

test('an upload restored after its transfer says so in the editor\'s language', async () => {
  failNext('finalize-upload');
  m.add([video('a.mp4')], ctx); await tick();
  await tusUploads[0].options.onSuccess(); await tick();
  state.t = key => '[' + key + ']';
  reopen(); await m.restore();
  assert.equal(m.list('s1')[0].error, '[bunny-stream.upload.error.interrupted]');
});

// --- Found in the pre-release review ---

test('an upload dismissed while restore was checking other tabs is not listed', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  reopen();
  locks.onHeld = () => storage.data.delete(STORAGE_KEY);   // gone by the time the check returns
  await m.restore();
  assert.deepEqual(m.list('s1'), []);
});

test('tus keeps no resume records of its own', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  assert.equal(tusUploads[0].options.storeFingerprintForResuming, false);
});

// --- Failure messages and coming back online ---

test('a rejected upload names the status instead of the library\'s raw message', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(serverError(403));
  assert.equal(m.list('s1')[0].error, 'Bunny did not accept the upload (status 403).');
});

test('an upload that lost its connection continues by itself when the browser is back online', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(networkError());
  assert.equal(m.list('s1')[0].status, 'error');
  listeners.online.forEach(fn => fn());
  await tick();
  assert.equal(m.list('s1')[0].status, 'uploading');
  assert.equal(tusUploads[1].options.uploadUrl, 'https://tus.example/files/0');
});

test('coming back online does not retry an upload Bunny rejected', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(serverError(403));
  listeners.online.forEach(fn => fn());
  await tick();
  assert.equal(m.list('s1')[0].status, 'error');
  assert.equal(tusUploads.length, 1);
});

// --- Bunny keeps an upload locked for a while after its connection died (status 423) ---

test('a locked upload waits and tries again by itself, without an error notification', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(serverError(423));
  assert.equal(m.list('s1')[0].status, 'error');
  assert.equal(m.list('s1')[0].error, EN['bunny-stream.upload.error.locked']);
  assert.deepEqual(notes, []);
  assert.equal(scheduled.at(-1)[1], 30000);

  scheduled.pop()[0](); await tick();
  assert.equal(m.list('s1')[0].status, 'uploading');
  assert.equal(tusUploads[1].options.uploadUrl, 'https://tus.example/files/0');
});

test('after five waits a locked upload stays failed and says so', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  for (let i = 0; i < 5; i++) {
    tusUploads.at(-1).options.onError(serverError(423));
    scheduled.pop()[0](); await tick();
  }
  const before = scheduled.length;
  tusUploads.at(-1).options.onError(serverError(423));
  assert.equal(m.list('s1')[0].error, 'Bunny did not accept the upload (status 423).');
  assert.equal(notes.length, 1);
  assert.equal(scheduled.length, before);
});

test('progress resets the count of locked waits', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  for (let i = 0; i < 5; i++) {
    tusUploads.at(-1).options.onError(serverError(423));
    scheduled.pop()[0](); await tick();
  }
  tusUploads.at(-1).options.onChunkComplete(10, 10, 100);
  tusUploads.at(-1).options.onError(serverError(423));
  assert.equal(m.list('s1')[0].error, EN['bunny-stream.upload.error.locked']);
});

test('a manual retry during the wait is not repeated by the timer', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(serverError(423));
  m.retry(m.list('s1')[0].id); await tick();
  assert.equal(tusUploads.length, 2);
  scheduled.pop()[0](); await tick();
  assert.equal(tusUploads.length, 2);
  assert.equal(m.list('s1')[0].status, 'uploading');
});

test('a dismissed locked upload is not retried by the timer', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(serverError(423));
  await m.dismiss(m.list('s1')[0].id);
  scheduled.pop()[0](); await tick();
  assert.equal(tusUploads.length, 1);
  assert.deepEqual(m.list('s1'), []);
});
