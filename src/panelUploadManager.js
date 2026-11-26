import * as tus from 'tus-js-client';
import { createUploadManager } from './uploadManager.js';

/**
 * The one upload manager of this Panel session, wired to the Panel and tus-js-client.
 * Created on first use; it outlives every upload field, so uploads survive navigation.
 *
 * This file is identical on the main and 2.x branches: it only uses window.panel members
 * that exist in both Kirby 5 and Kirby 6.
 */
let manager = null;

export function getUploadManager() {
  if (manager === null) {
    const panel = window.panel;

    manager = createUploadManager({
      api: {
        post: (path, data) => panel.api.post(path, data)
      },
      createTusUpload: (file, options) => new tus.Upload(file, options),
      notify: {
        success: message => panel.notification.success(message),
        error: message => panel.notification.error(message)
      },
      view: {
        path: () => panel.view.path,
        reload: () => panel.view.reload()
      },
      win: window,
      schedule: (fn, ms) => setTimeout(fn, ms)
    });
  }

  return manager;
}
