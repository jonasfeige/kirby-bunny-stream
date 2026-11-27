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

// localStorage can be disabled; the manager copes with a storage that throws
const storage = {
  getItem: key => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: key => window.localStorage.removeItem(key)
};

// Web Locks tell an upload that is running in another tab from one a closed tab left
// behind: the browser releases a tab's locks when the tab goes away. Only available in a
// secure context (https or localhost); without it every stored upload counts as left behind.
const locks = {
  hold(name) {
    if (!navigator.locks) {
      return () => {};
    }

    let release;
    const released = new Promise(resolve => { release = resolve; });
    navigator.locks.request(name, () => released).catch(() => {});
    return release;
  },

  async held() {
    if (!navigator.locks) {
      return [];
    }

    const state = await navigator.locks.query();
    return state.held.map(lock => lock.name);
  }
};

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
      schedule: (fn, ms) => setTimeout(fn, ms),
      storage,
      locks,
      now: () => Date.now() / 1000,
      t: (key, data) => panel.t(key, data)
    });
  }

  return manager;
}
