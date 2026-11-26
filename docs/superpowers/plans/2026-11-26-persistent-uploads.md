# Persistent Direct Uploads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Direct uploads stay visible across Panel navigation and can be retried or dismissed after a failure, on both `main` and `2.x`.

**Architecture:** The queue and all upload logic move from the Vue component into `src/uploadManager.js`, a plain-JS factory with injected dependencies, so it is testable with `node --test` and byte-identical on both branches. `src/panelUploadManager.js` wires one instance to the real Panel and tus-js-client. The field (main) and section (2.x) only subscribe and render.

**Tech Stack:** Plain ES modules, tus-js-client 4, Vue 3 (main) / Vue 2 (2.x), kirbyup, `node --test` (Node 24, `nvm use 24`).

**Spec:** `docs/superpowers/specs/2026-11-26-persistent-uploads-design.md`

## Global Constraints

- No PHP changes. Routes used: `init-upload`, `finalize-upload`, `cancel-upload`, with today's request bodies.
- `src/uploadManager.js` imports nothing and touches no globals; everything comes in through `deps`.
- `src/uploadManager.js`, `src/panelUploadManager.js` and `tests/js/` must end up identical on `main` and `2.x`.
- One upload runs at a time; a failed item does not block the queue (as today).
- Chunk size stays `5 * 1024 * 1024`.
- Commit `index.js` and `index.css` build output together with the source change.
- Do not tag or push. Releasing is a separate step Jonas triggers.
- 2.x work happens in the worktree `../kirby-bunny-stream-2.x`.

## Review Focus

1. Finalize request fails although Kirby created the file (timeout after the write): Dismiss would delete the Bunny video of an existing file. Expected: Retry is the obvious action, and a finalize retry that gets "file already exists" is not turned into a deletion. Pinned by the finalize-stage test in Task 2; check what the route returns for an existing file during Task 3's manual pass.
2. Two fields for the same parent on one page (or the same field after navigating away and back): each shows only its own scope, and nothing is listed twice. Pinned in Task 1.
3. Cancel during `initializing` (before `videoId` exists): the init response must not start a tus upload for a removed item; the just-created Bunny record must be cleaned up. Pinned in Task 2.
4. Upload finishes while the Panel is on another view: notification yes, reload no. Pinned in Task 2.
5. Unload guard is removed once the queue has only failed or no items, so a red item does not make every later navigation prompt. Pinned in Task 2.

---

### Task 1: Upload manager, happy path

**Files:**
- Create: `src/uploadManager.js`
- Create: `tests/js/uploadManager.test.mjs`
- Modify: `package.json` (add `"test": "node --test tests/js/"` to `scripts`)

**Interfaces:**
- Produces: `createUploadManager(deps)` returning
  - `add(files, context)`: `files` is an array of `File`-like objects (`name`, `size`, `type`); `context` is `{ scope, apiEndpoint, parentType, parentId, collection }`. Returns the number of items queued. Files whose `type` does not start with `video/` are skipped.
  - `list(scope)`: array of fresh plain objects `{ id, filename, size, uploaded, progress, status, error, stage }`, in queue order, for that scope only. No `File` or tus object in them.
  - `subscribe(fn)`: `fn()` is called after every state change; returns an unsubscribe function.
  - `hasActive()`: true while any item is `pending`, `initializing`, `uploading` or `finalizing`.
  - (Task 2 adds `cancel(id)`, `retry(id)`, `dismiss(id)`.)
- `deps`:
  - `api.post(path, data)`: Promise of the parsed response.
  - `createTusUpload(file, options)`: returns `{ start(), abort() }`; `options` is the tus-js-client options object.
  - `notify.success(message)`, `notify.error(message)`.
  - `view.path()`: current Panel view path; `view.reload()`.
  - `win.addEventListener(type, fn)`, `win.removeEventListener(type, fn)`.
  - `schedule(fn, ms)`: `setTimeout` in production.
- `status` values: `pending`, `initializing`, `uploading`, `finalizing`, `complete`, `error`. `stage` is `null` or, on an error, `init`, `upload` or `finalize`.
- `scope` is an opaque string; the components build it as `` `${parentType}:${parentId}:${name}` ``.

- [ ] **Step 1: Write the failing tests**

Build a `setup()` helper in the test file that returns fakes for every dep and records calls: `posts` (array of `[path, data]`), `tusUploads` (each fake keeps its `options` and counts `start`/`abort`), `notes`, `scheduled` (array of `[fn, ms]`, run by hand), a mutable `state.path`, `state.reloads`, and `listeners` on the fake `win`. The fake `api.post` answers `init-upload` with `{ videoId: 'v1', collectionId: 'c1', tusCredentials: { signature: 's', expiration: 123, libraryId: 9, videoId: 'v1', endpoint: 'https://tus.example' } }` unless a test overrides it.

```js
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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test`
Expected: FAIL, cannot find `src/uploadManager.js`.

- [ ] **Step 3: Implement `createUploadManager(deps)` in `src/uploadManager.js`**

Port the logic of `queueFiles`, `processQueue`, `startUpload` and `finalizeUpload` from `src/components/BunnyVideoUpload.vue`. Internal items carry the `File`, the tus object, `videoId`, `collectionId`, the `context` and `viewPath` (from `deps.view.path()` at `add` time); `list()` maps them to the snapshot shape. The success message stays `` `${filename} uploaded successfully. Video is now processing on Bunny.` ``. The view reload moves to Task 2; here the scheduled callback only removes the item.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add src/uploadManager.js tests/js/uploadManager.test.mjs package.json
git commit -m "feat: upload manager that outlives the upload field"
```

### Task 2: Failure path, cancel, unload guard, conditional reload

**Files:**
- Modify: `src/uploadManager.js`
- Modify: `tests/js/uploadManager.test.mjs`

**Interfaces:**
- Consumes: `createUploadManager(deps)` from Task 1.
- Produces:
  - `cancel(id)`: for `pending`, `initializing`, `uploading`. Aborts the tus upload if any, posts `cancel-upload` with `{ videoId, collectionId }` if a `videoId` exists, removes the item, continues the queue.
  - `retry(id)`: for `error` items. `stage: 'upload'` calls `start()` again on the same tus object (tus-js-client resumes from the stored upload URL); `stage: 'init'` repeats init; `stage: 'finalize'` repeats finalize. Does nothing while another item is `initializing` or `uploading`, except for `stage: 'finalize'`.
  - `dismiss(id)`: for `error` items. Posts `cancel-upload` if a `videoId` exists, then removes the item. A failed cleanup request is swallowed.
  - tus option `retryDelays: [0, 3000, 5000, 10000, 20000, 30000, 60000, 60000, 60000]`.

- [ ] **Step 1: Write the failing tests**

```js
test('tus retries for about four minutes before giving up', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  assert.deepEqual(tusUploads[0].options.retryDelays, [0, 3000, 5000, 10000, 20000, 30000, 60000, 60000, 60000]);
});

test('a tus error marks the item failed at the upload stage and moves on', async () => {
  m.add([video('a.mp4'), video('b.mp4')], ctx); await tick();
  tusUploads[0].options.onError(new Error('offline')); await tick();
  const [a, b] = m.list('s1');
  assert.deepEqual([a.status, a.stage, a.error], ['error', 'upload', 'offline']);
  assert.equal(b.status, 'uploading');
});

test('retry at the upload stage restarts the same tus upload without a new init', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(new Error('offline'));
  m.retry(m.list('s1')[0].id); await tick();
  assert.equal(tusUploads.length, 1);
  assert.equal(tusUploads[0].started, 2);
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

test('dismiss deletes the Bunny record and removes the item', async () => {
  m.add([video('a.mp4')], ctx); await tick();
  tusUploads[0].options.onError(new Error('offline'));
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

test('cancel while uploading aborts, cleans up, removes the item and starts the next', async () => {
  m.add([video('a.mp4'), video('b.mp4')], ctx); await tick();
  await m.cancel(m.list('s1')[0].id); await tick();
  assert.equal(tusUploads[0].aborted, 1);
  assert.ok(posts.some(p => p[0].endsWith('cancel-upload')));
  assert.deepEqual(m.list('s1').map(u => [u.filename, u.status]), [['b.mp4', 'uploading']]);
});

test('cancel during init starts no tus upload and cleans up the record once init returns', async () => {
  const gate = holdNext('init-upload');           // resolves when gate.release() is called
  m.add([video('a.mp4')], ctx);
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
  tusUploads[0].options.onError(new Error('offline'));
  assert.equal(listeners.beforeunload.length, 0);   // a failed item does not guard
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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test`
Expected: the 11 new tests FAIL (`m.retry is not a function` and similar); the 7 from Task 1 pass.

- [ ] **Step 3: Implement `cancel`, `retry`, `dismiss`, the retry delays, the unload guard and the conditional reload in `src/uploadManager.js`**

The guard handler calls `event.preventDefault()` and sets `event.returnValue = ''`; add and remove it from one place that runs after every state change, based on `hasActive()`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test`
Expected: PASS, 18 tests.

- [ ] **Step 5: Commit**

```bash
git add src/uploadManager.js tests/js/uploadManager.test.mjs
git commit -m "feat: retry, dismiss and cleanup for failed direct uploads"
```

### Task 3: Wire the field on main

**Files:**
- Create: `src/panelUploadManager.js`
- Modify: `src/components/BunnyVideoUpload.vue`
- Modify: `index.js`, `index.css` (build output)
- Modify: `CHANGELOG.md`, `README.md`, `CLAUDE.md`

**Interfaces:**
- Consumes: `createUploadManager(deps)` and its methods from Tasks 1 and 2.
- Produces: `getUploadManager()` from `src/panelUploadManager.js`, returning the one shared instance (created on first call). It imports `tus-js-client` and builds `deps` from `window.panel`: `api` from `panel.api`, `notify` from `panel.notification`, `view.path` from `panel.view.path`, `view.reload` from `panel.view.reload()`, `win: window`, `schedule: setTimeout`, `createTusUpload: (file, options) => new tus.Upload(file, options)`.

- [ ] **Step 1: Write `src/panelUploadManager.js`** as described under Interfaces. Use only `window.panel` members that exist in both Kirby 5 and 6, so Task 4 can copy the file unchanged; if one differs, branch on its presence inside this file.

- [ ] **Step 2: Reduce `BunnyVideoUpload.vue` to a view**

  - `data`: `isDragging`, `uploads: []`.
  - computed `scope`: `` `${parentType}:${parentId}:${name}` ``; computed `isUploading` as before, from `uploads`.
  - `created`: `this.manager = getUploadManager()` (non-reactive instance property), `this.off = this.manager.subscribe(() => { this.uploads = this.manager.list(this.scope); })`, then fill `uploads` once.
  - `beforeUnmount`: `this.off()`.
  - `queueFiles(files)`: `manager.add(files, { scope, apiEndpoint, parentType, parentId, collection })`; if it returns 0, show the existing "Please select video files only" error.
  - Template: keep the markup; the cancel button shows for `pending`, `initializing`, `uploading` and calls `manager.cancel(upload.id)`; an `error` item gets a **Retry** and a **Dismiss** button (`manager.retry` / `manager.dismiss`), styled like the cancel button; all with `@click.stop`.
  - Remove `markRaw`, `tus` import, `startUpload`, `finalizeUpload`, `processQueue`, `cancelUpload`, `clearCompleted`, `uploadIdCounter`.

- [ ] **Step 3: Build and run both test suites**

Run: `nvm use 24 && npm run build && npm test && vendor/bin/phpunit`
Expected: build writes `index.js` and `index.css`; 18 JS tests pass; PHPUnit passes unchanged.

- [ ] **Step 4: Check in the Panel (`baukasten-v6`)**

Each line is a pass/fail check:
  1. Start a large upload, open another page, come back: the item is there with live progress.
  2. Switch to another tab of the same page and back: same.
  3. Let it finish while on another page: success notification, no reload of that page; the file is in the list when you return.
  4. Reload the browser tab during an upload: the browser asks for confirmation.
  5. Go offline in DevTools until the item turns red (about four minutes), go online, Retry: progress continues from where it stopped, not from 0.
  6. Fail an upload again, Dismiss: the video is gone from the Bunny library, and the same file can be uploaded again.
  7. Cancel during upload: item disappears, video gone from Bunny.
  8. Review Focus 1: note what `finalize-upload` returns when the file already exists, and that Retry on it does not delete anything.

- [ ] **Step 5: Document**

  - `CHANGELOG.md`, under `[Unreleased]`, `### Added`: uploads stay visible when leaving and returning to the page; Retry and Dismiss on failed uploads; browser warning when leaving with active uploads. `### Fixed`: a failed direct upload no longer leaves a Bunny video behind that blocks the filename (as long as it is dismissed); the view no longer reloads when an upload finishes on a different page.
  - `README.md`: a short "Interrupted uploads" note in the direct upload section, including the known limit (tab closed on a failed upload leaves a video in Bunny that must be deleted there before re-uploading under the same name).
  - `CLAUDE.md`: add `uploadManager.js` and `panelUploadManager.js` to Key Files; replace the `markRaw` sentence in the Kirby 6 section with one line saying upload state lives in the manager and native objects never enter Vue state; update step 3 of the Direct Upload Flow (retry window, resume on Retry).

- [ ] **Step 6: Commit**

```bash
git add src index.js index.css CHANGELOG.md README.md CLAUDE.md
git commit -m "feat: direct uploads survive Panel navigation, with retry and dismiss"
```

### Task 4: Port to 2.x

**Files (in `../kirby-bunny-stream-2.x`):**
- Create: `src/uploadManager.js`, `src/panelUploadManager.js`, `tests/js/uploadManager.test.mjs` (copied from main)
- Modify: `src/components/BunnyVideoUpload.vue`, `package.json` (add the `test` script), `index.js`, `index.css`, `CHANGELOG.md`, `README.md`, `CLAUDE.md`

**Interfaces:**
- Consumes: everything from Tasks 1 to 3, unchanged.

- [ ] **Step 1: Copy the three shared files from main and add the `test` script.** Check that `/tests` is export-ignored in this branch's `.gitattributes`.

- [ ] **Step 2: Run the JS tests**

Run: `nvm use 24 && npm test`
Expected: PASS, 18 tests.

- [ ] **Step 3: Apply the Task 3 component change to the section component**

Same shape as on main, with these differences: the hook is `beforeDestroy`; the section keeps its `load()` request and its `parentType`, `parentId`, `apiEndpoint`, `collectionOption` data, and the scope is computed from those plus `name`; subscribe in `created` as on main (the scope is a computed, so the list fills in once `load()` has set the parent). Pass `collection: this.collectionOption` in the context.

- [ ] **Step 4: Verify `panelUploadManager.js` against Kirby 5**

In the Kirby 5 `baukasten` Panel console, confirm `panel.api.post`, `panel.notification.success`, `panel.view.path` and `panel.view.reload` exist. If one does not, add the presence check in `panelUploadManager.js` on **both** branches so the file stays identical.

- [ ] **Step 5: Build, then repeat the eight Panel checks from Task 3 Step 4 in `baukasten`**

Run: `npm run build && vendor/bin/phpunit`
Expected: build output updated, PHPUnit passes.

- [ ] **Step 6: Document** as in Task 3 Step 5, in this branch's `CHANGELOG.md` (`[Unreleased]`), `README.md` and `CLAUDE.md`.

- [ ] **Step 7: Confirm the shared files match and commit**

Run: `diff -r ../kirby-bunny-stream/tests/js tests/js && diff ../kirby-bunny-stream/src/uploadManager.js src/uploadManager.js && diff ../kirby-bunny-stream/src/panelUploadManager.js src/panelUploadManager.js`
Expected: no output.

```bash
git add src tests/js package.json index.js index.css CHANGELOG.md README.md CLAUDE.md
git commit -m "feat: direct uploads survive Panel navigation, with retry and dismiss"
```

## After the plan

Releasing is not part of this plan. Note for that step: `main` has no `3.0.0` tag yet, locally or on GitHub, and is two commits ahead of `origin/main`; the Kirby 6 changes still sit under `[Unreleased]` in the changelog. So this work can either ship inside 3.0.0 or as 3.1.0 after it; 2.x gets 2.1.0.
