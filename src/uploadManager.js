/**
 * Queue for direct (TUS) uploads to Bunny Stream.
 *
 * Lives outside the Panel component so that uploads survive navigation: the upload field
 * only subscribes and renders. Plain JavaScript without imports or globals; everything it
 * needs comes in through `deps`, which also makes it testable with `node --test`.
 *
 * This file is identical on the main and 2.x branches. Keep it that way.
 *
 * deps:
 *   api.post(path, data)             Promise of the parsed response
 *   createTusUpload(file, options)   returns { start(), abort() }
 *   notify.success(message), notify.error(message)
 *   view.path()                      current Panel view path
 *   view.reload()
 *   win.addEventListener / win.removeEventListener
 *   schedule(fn, ms)                 setTimeout
 *   storage.getItem / setItem / removeItem   localStorage: unfinished uploads, so that they
 *                                    can be continued after the browser tab was closed
 *   locks.hold(name)                 marks an upload as alive in this tab; returns release()
 *   locks.held()                     Promise of the names held by any tab
 *   now()                            unix time in seconds
 *   t(key, data)                     translated text in the editor's Panel language
 *                                    (keys in translations/*.json)
 */
const STORAGE_KEY = 'jonasfeige.kirby-bunny-stream.uploads';
const lockName = videoId => 'bunny-stream-upload:' + videoId;
// A locked upload is tried again after this many ms, at most this many times in a row
const LOCKED_WAIT_TIME = 30000;
const LOCKED_WAITS = 5;

export function createUploadManager(deps) {
  const items = [];
  const subscribers = new Set();
  let nextId = 0;
  let guarding = false;
  // Resolves when every cleanup request sent so far has finished
  let cleaning = Promise.resolve();

  const isActive = item =>
    item.status === 'pending' ||
    item.status === 'initializing' ||
    item.status === 'uploading' ||
    item.status === 'finalizing';

  // Asks the browser to confirm a reload or close while uploads would be lost
  function onBeforeUnload(event) {
    event.preventDefault();
    event.returnValue = '';
  }

  function changed() {
    const active = items.some(isActive);

    if (active && !guarding) {
      deps.win.addEventListener('beforeunload', onBeforeUnload);
    } else if (!active && guarding) {
      deps.win.removeEventListener('beforeunload', onBeforeUnload);
    }
    guarding = active;

    subscribers.forEach(fn => fn());
  }

  // The TUS signature has run out: the upload can no longer be continued
  const isExpired = item => Boolean(item.credentials) && deps.now() >= item.credentials.expiration;

  // --- Unfinished uploads in browser storage. Storage may be full, disabled or hold
  // anything, and must never break an upload. ---

  function readRecords() {
    try {
      const records = JSON.parse(deps.storage.getItem(STORAGE_KEY) || '[]');
      return Array.isArray(records)
        ? records.filter(r => r && typeof r.videoId === 'string' && typeof r.filename === 'string' && r.context && r.credentials)
        : [];
    } catch (error) {
      return [];
    }
  }

  function writeRecords(records) {
    try {
      if (records.length > 0) {
        deps.storage.setItem(STORAGE_KEY, JSON.stringify(records));
      } else {
        deps.storage.removeItem(STORAGE_KEY);
      }
    } catch (error) {
      // Without the record the upload cannot be continued after a closed tab; it still runs
    }
  }

  function remember(item) {
    const records = readRecords().filter(r => r.videoId !== item.videoId);
    records.push({
      videoId: item.videoId,
      collectionId: item.collectionId,
      filename: item.filename,
      size: item.size,
      // Bytes Bunny has confirmed, not bytes sent
      uploaded: item.accepted,
      uploadUrl: item.uploadUrl,
      // The whole file is on Bunny, only the Kirby file record is missing
      transferred: item.transferred,
      credentials: item.credentials,
      context: item.context
    });
    writeRecords(records);
  }

  function forget(item) {
    if (item.videoId) {
      writeRecords(readRecords().filter(r => r.videoId !== item.videoId));
    }
  }

  // Is this the file of that interrupted upload? Name and size have to match.
  function canContinue(item, file) {
    return item.status === 'interrupted' &&
      !isExpired(item) &&
      item.filename === file.name &&
      item.size === file.size;
  }

  // Gives an interrupted upload its file back and queues it
  function attach(item, file, context) {
    item.file = file;
    item.context = context;
    item.viewPath = deps.view.path();
    item.status = 'pending';
  }

  function createItem(values) {
    return Object.assign({
      id: ++nextId,
      file: null,
      filename: '',
      size: 0,
      uploaded: 0,
      accepted: 0,
      progress: 0,
      status: 'pending',
      stage: null,
      error: null,
      tus: null,
      tusOptions: null,
      credentials: null,
      uploadUrl: null,
      transferred: false,
      connectionLost: false,
      // Waiting out Bunny's lock: how often so far, and the wait that is running
      lockedWaits: 0,
      lockWait: null,
      videoId: null,
      collectionId: null,
      context: null,
      viewPath: null,
      release: null
    }, values);
  }

  // Back online: continue the uploads that only failed because the connection was lost
  deps.win.addEventListener('online', () => {
    items
      .filter(item => item.status === 'error' && item.stage === 'upload' && item.connectionLost)
      .forEach(item => api.retry(item.id));
  });

  function find(id) {
    return items.find(item => item.id === id);
  }

  function remove(item) {
    const index = items.indexOf(item);
    if (index !== -1) {
      items.splice(index, 1);
    }
    if (item.release) {
      item.release();
      item.release = null;
    }
  }

  function fail(item, stage, error, fallback, silent = false) {
    item.status = 'error';
    item.stage = stage;
    item.error = (error && error.message) || fallback;
    changed();

    if (silent) {
      return;
    }

    // The field may not be on screen: say so wherever the editor is now
    deps.notify.error(deps.t('bunny-stream.upload.failed', { filename: item.filename, error: item.error }));
  }

  // Deletes the video record on Bunny. Never blocks the UI; a failure is announced,
  // because the record then stays on Bunny and blocks the filename.
  function cleanUp(item, videoId, collectionId) {
    const request = cleaning.then(async () => {
      try {
        const response = await deps.api.post(item.context.apiEndpoint + '/cancel-upload', { videoId, collectionId });
        if (response && response.success === false) {
          throw new Error(response.error);
        }
      } catch (error) {
        deps.notify.error(deps.t('bunny-stream.upload.cleanupFailed', { filename: item.filename }));
      }
    });

    cleaning = request;
    return request;
  }

  // One upload at a time; a failed item does not block the queue
  function processQueue() {
    if (items.some(i => i.status === 'initializing' || i.status === 'uploading')) {
      return;
    }

    const next = items.find(i => i.status === 'pending');
    if (!next) {
      return;
    }

    // An item that already has its tus upload is a retry, one that only has credentials was
    // interrupted by a closed tab: continue either, don't start over
    if (next.tus) {
      transfer(next, next.tus.url || next.uploadUrl);
    } else if (next.credentials) {
      upload(next);
    } else {
      initialize(next);
    }
  }

  // Step 1: create the video on Bunny and get the TUS credentials
  async function initialize(item) {
    item.status = 'initializing';
    item.stage = null;
    item.error = null;
    changed();

    try {
      // A video that is still being deleted would trip the duplicate check
      await cleaning;
      if (item.cancelled) {
        return;
      }

      const response = await deps.api.post(item.context.apiEndpoint + '/init-upload', {
        filename: item.filename,
        parentType: item.context.parentType,
        parentId: item.context.parentId,
        collection: item.context.collection
      });

      // Cancelled while the request was running: the video now exists on Bunny, remove it
      if (item.cancelled) {
        if (response.videoId) {
          cleanUp(item, response.videoId, response.collectionId);
        }
        return;
      }

      if (!response.videoId || !response.tusCredentials) {
        throw new Error(deps.t('bunny-stream.upload.error.init'));
      }

      item.videoId = response.videoId;
      item.collectionId = response.collectionId;
      item.credentials = response.tusCredentials;
      item.release = deps.locks.hold(lockName(item.videoId));
      remember(item);

      upload(item);
    } catch (error) {
      if (item.cancelled) {
        return;
      }
      fail(item, 'init', error, deps.t('bunny-stream.upload.error.init'));
      processQueue();
    }
  }

  // Step 2: upload the file from the browser directly to Bunny
  function upload(item) {
    const credentials = item.credentials;

    item.tusOptions = {
      endpoint: credentials.endpoint,
      // Keeps trying for about four minutes before the item fails
      retryDelays: [0, 3000, 5000, 10000, 20000, 30000, 60000, 60000, 60000],
      // tus-js-client's default rule gives up at once while the browser is offline, which
      // is exactly the dropped connection the delays are for. Same rule without that check:
      // retry unless the server rejected the request.
      onShouldRetry: error => {
        const status = error && error.originalResponse ? error.originalResponse.getStatus() : 0;
        return status < 400 || status >= 500 || status === 409 || status === 423;
      },
      chunkSize: 5 * 1024 * 1024,
      // The manager keeps its own record for continuing later; tus-js-client's would pile up
      storeFingerprintForResuming: false,
      metadata: {
        filetype: item.file.type,
        title: item.filename
      },
      headers: {
        AuthorizationSignature: credentials.signature,
        AuthorizationExpire: String(credentials.expiration),
        VideoId: credentials.videoId,
        LibraryId: String(credentials.libraryId)
      },
      onError: error => {
        if (item.cancelled) {
          return;
        }

        // tus-js-client's messages are long and technical: say what happened instead.
        // A request without an answer is a lost connection, which can simply continue.
        const response = error && error.originalResponse;
        item.connectionLost = Boolean(error && error.originalRequest && !response);

        const status = response ? response.getStatus() : null;

        // 423 Locked: after a connection died, Bunny keeps the upload locked for a while
        // (longer than a minute has been seen). Not a failure yet: wait and try again.
        if (status === 423 && item.lockedWaits < LOCKED_WAITS) {
          item.lockedWaits++;
          const wait = item.lockWait = {};

          const message = deps.t('bunny-stream.upload.error.locked');
          fail(item, 'upload', { message }, message, true);

          deps.schedule(() => {
            // Unless retried by hand, dismissed or cancelled in the meantime
            if (item.lockWait === wait && item.status === 'error' && items.includes(item)) {
              api.retry(item.id);
            }
          }, LOCKED_WAIT_TIME);

          processQueue();
          return;
        }

        let message = deps.t('bunny-stream.upload.error.transfer');
        if (item.connectionLost) {
          message = deps.t('bunny-stream.upload.error.connection');
        } else if (response) {
          message = deps.t('bunny-stream.upload.error.server', { status });
        }

        fail(item, 'upload', { message }, message);
        processQueue();
      },
      onProgress: (bytesUploaded, bytesTotal) => {
        item.uploaded = bytesUploaded;
        item.progress = (bytesUploaded / bytesTotal) * 100;
        changed();
      },
      onUploadUrlAvailable: () => {
        item.uploadUrl = item.tus.url;
        remember(item);
      },
      onChunkComplete: (chunkSize, bytesAccepted) => {
        item.accepted = bytesAccepted;
        item.lockedWaits = 0;
        remember(item);
      },
      onSuccess: () => {
        if (item.cancelled) {
          return;
        }
        item.transferred = true;
        remember(item);
        return finalize(item);
      }
    };

    transfer(item, item.uploadUrl);
  }

  // Starts the tus upload. With the URL of an earlier attempt it continues that upload from
  // the last uploaded byte; a new tus object each time, so its automatic retries start over.
  function transfer(item, uploadUrl) {
    item.tus = deps.createTusUpload(
      item.file,
      uploadUrl ? Object.assign({}, item.tusOptions, { uploadUrl }) : item.tusOptions
    );

    item.status = 'uploading';
    item.stage = null;
    item.error = null;
    changed();
    item.tus.start();
  }

  // Step 3: create the Kirby file record
  async function finalize(item) {
    item.status = 'finalizing';
    item.stage = null;
    item.error = null;
    changed();

    try {
      await deps.api.post(item.context.apiEndpoint + '/finalize-upload', {
        videoId: item.videoId,
        collectionId: item.collectionId,
        filename: item.filename,
        parentType: item.context.parentType,
        parentId: item.context.parentId
      });

      item.status = 'complete';
      forget(item);
      changed();

      deps.notify.success(deps.t('bunny-stream.upload.success', { filename: item.filename }));

      deps.schedule(() => {
        remove(item);
        changed();

        // Show the new file, unless the Panel has moved on to another view
        if (deps.view.path() === item.viewPath) {
          deps.view.reload();
        }
      }, 2000);
    } catch (error) {
      fail(item, 'finalize', error, deps.t('bunny-stream.upload.error.finalize'));
    }

    processQueue();
  }

  const api = {
    /**
     * Queues the video files among `files` and returns how many were queued.
     * context: { scope, apiEndpoint, parentType, parentId, collection }
     */
    add(files, context) {
      const videos = Array.from(files).filter(file => file.type.startsWith('video/'));

      for (const file of videos) {
        // The same file as an upload interrupted by a closed tab: continue that one
        const interrupted = items.find(item => item.context.scope === context.scope && canContinue(item, file));

        if (interrupted) {
          attach(interrupted, file, context);
          continue;
        }

        items.push(createItem({
          file,
          filename: file.name,
          size: file.size,
          context,
          viewPath: deps.view.path()
        }));
      }

      if (videos.length > 0) {
        changed();
        processQueue();
      }

      return videos.length;
    },

    /**
     * Continues one interrupted upload with its file. Returns false, and starts nothing,
     * if this is not the same file (name and size) or the upload is too old to continue.
     */
    continueWith(id, file, context) {
      const item = find(id);
      if (!item || !canContinue(item, file)) {
        return false;
      }

      attach(item, file, context);
      changed();
      processQueue();
      return true;
    },

    /**
     * Plain snapshots of the uploads of one scope, in queue order.
     * The File and the tus upload stay inside the manager.
     */
    list(scope) {
      return items
        .filter(item => item.context.scope === scope)
        .map(item => ({
          id: item.id,
          filename: item.filename,
          size: item.size,
          uploaded: item.uploaded,
          progress: item.progress,
          status: item.status,
          error: item.error,
          stage: item.stage,
          expired: item.status === 'interrupted' && isExpired(item)
        }));
    },

    /**
     * Lists the uploads a closed tab or reload left unfinished, from browser storage, as
     * 'interrupted': add the same file again to continue, or dismiss. Uploads that are
     * running in another tab are left alone. Safe to call on every mount.
     */
    async restore() {
      if (readRecords().length === 0) {
        return;
      }

      let held = [];
      try {
        held = await deps.locks.held();
      } catch (error) {
        // Cannot tell: treat every stored upload as unfinished
      }

      // Read after the wait: an upload may have been finished or dismissed meanwhile
      let restored = false;
      for (const record of readRecords()) {
        if (items.some(item => item.videoId === record.videoId) || held.includes(lockName(record.videoId))) {
          continue;
        }

        const uploaded = Number(record.uploaded) || 0;
        const size = Number(record.size) || 0;

        items.push(createItem({
          filename: record.filename,
          size,
          uploaded,
          accepted: uploaded,
          progress: size > 0 ? (uploaded / size) * 100 : 0,
          status: record.transferred ? 'error' : 'interrupted',
          stage: record.transferred ? 'finalize' : null,
          error: record.transferred ? deps.t('bunny-stream.upload.error.interrupted') : null,
          credentials: record.credentials,
          uploadUrl: record.uploadUrl || null,
          transferred: Boolean(record.transferred),
          videoId: record.videoId,
          collectionId: record.collectionId || null,
          context: record.context,
          release: deps.locks.hold(lockName(record.videoId))
        }));
        restored = true;
      }

      if (restored) {
        changed();
      }
    },

    /** Calls fn() after every change; returns the function that unsubscribes. */
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },

    hasActive() {
      return items.some(isActive);
    },

    /** Stops a waiting or running upload and deletes its video record on Bunny. */
    async cancel(id) {
      const item = find(id);
      if (!item || !['pending', 'initializing', 'uploading'].includes(item.status)) {
        return;
      }

      item.cancelled = true;
      if (item.tus) {
        item.tus.abort();
      }

      forget(item);
      remove(item);
      changed();
      processQueue();

      if (item.videoId) {
        await cleanUp(item, item.videoId, item.collectionId);
      }
    },

    /**
     * Retries a failed upload at the step that failed. A failed transfer continues from
     * the last uploaded byte; it waits its turn if another upload is running.
     */
    retry(id) {
      const item = find(id);
      if (!item || item.status !== 'error') {
        return;
      }

      // A wait for Bunny's lock ends here; its timer must not retry a second time
      item.lockWait = null;

      // An upload restored after a closed tab was not started from any view yet
      if (item.viewPath === null) {
        item.viewPath = deps.view.path();
      }

      if (item.stage === 'finalize') {
        finalize(item);
        return;
      }

      item.status = 'pending';
      item.stage = null;
      item.error = null;
      changed();
      processQueue();
    },

    /**
     * Removes a failed or interrupted upload and deletes its video record on Bunny. Not after a failed
     * finalize: the video is fully uploaded then, and the Kirby file may exist although
     * the request failed, so the video stays.
     */
    async dismiss(id) {
      const item = find(id);
      if (!item || (item.status !== 'error' && item.status !== 'interrupted')) {
        return;
      }

      forget(item);
      remove(item);
      changed();

      if (item.videoId && item.stage !== 'finalize') {
        await cleanUp(item, item.videoId, item.collectionId);
      }
    }
  };

  return api;
}
