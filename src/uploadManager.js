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
 */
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

  function find(id) {
    return items.find(item => item.id === id);
  }

  function remove(item) {
    const index = items.indexOf(item);
    if (index !== -1) {
      items.splice(index, 1);
    }
  }

  function fail(item, stage, error, fallback) {
    item.status = 'error';
    item.stage = stage;
    item.error = (error && error.message) || fallback;
    changed();

    // The field may not be on screen: say so wherever the editor is now
    deps.notify.error(`Upload of ${item.filename} failed: ${item.error}`);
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
        deps.notify.error(`The unfinished video ${item.filename} could not be deleted on Bunny. Delete it in the Bunny dashboard before uploading this file again.`);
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

    // An item that already has its tus upload is a retry: continue it, don't start over
    if (next.tus) {
      transfer(next, next.tus.url);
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
        throw new Error('Invalid init response');
      }

      item.videoId = response.videoId;
      item.collectionId = response.collectionId;

      upload(item, response.tusCredentials);
    } catch (error) {
      if (item.cancelled) {
        return;
      }
      fail(item, 'init', error, 'Failed to initialize upload');
      processQueue();
    }
  }

  // Step 2: upload the file from the browser directly to Bunny
  function upload(item, credentials) {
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
        fail(item, 'upload', error, 'Upload failed');
        processQueue();
      },
      onProgress: (bytesUploaded, bytesTotal) => {
        item.uploaded = bytesUploaded;
        item.progress = (bytesUploaded / bytesTotal) * 100;
        changed();
      },
      onSuccess: () => {
        if (item.cancelled) {
          return;
        }
        return finalize(item);
      }
    };

    transfer(item, null);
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
      changed();

      deps.notify.success(`${item.filename} uploaded successfully. Video is now processing on Bunny.`);

      deps.schedule(() => {
        remove(item);
        changed();

        // Show the new file, unless the Panel has moved on to another view
        if (deps.view.path() === item.viewPath) {
          deps.view.reload();
        }
      }, 2000);
    } catch (error) {
      fail(item, 'finalize', error, 'Failed to create file record');
    }

    processQueue();
  }

  return {
    /**
     * Queues the video files among `files` and returns how many were queued.
     * context: { scope, apiEndpoint, parentType, parentId, collection }
     */
    add(files, context) {
      const videos = Array.from(files).filter(file => file.type.startsWith('video/'));

      for (const file of videos) {
        items.push({
          id: ++nextId,
          file,
          filename: file.name,
          size: file.size,
          uploaded: 0,
          progress: 0,
          status: 'pending',
          stage: null,
          error: null,
          tus: null,
          tusOptions: null,
          videoId: null,
          collectionId: null,
          context,
          viewPath: deps.view.path()
        });
      }

      if (videos.length > 0) {
        changed();
        processQueue();
      }

      return videos.length;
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
          stage: item.stage
        }));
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
     * Removes a failed upload and deletes its video record on Bunny. Not after a failed
     * finalize: the video is fully uploaded then, and the Kirby file may exist although
     * the request failed, so the video stays.
     */
    async dismiss(id) {
      const item = find(id);
      if (!item || item.status !== 'error') {
        return;
      }

      remove(item);
      changed();

      if (item.videoId && item.stage !== 'finalize') {
        await cleanUp(item, item.videoId, item.collectionId);
      }
    }
  };
}
