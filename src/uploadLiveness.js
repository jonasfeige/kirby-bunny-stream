/**
 * Tells an upload that is running in another browser tab from one a closed tab left behind.
 * A tab "holds" a name for every upload it has; `held()` returns the names held anywhere.
 *
 * Two mechanisms, because the reliable one is not always there:
 * - Web Locks: the browser itself releases a tab's locks when the tab goes away. Only
 *   available in a secure context (https or localhost).
 * - BroadcastChannel, for plain http: a tab that wants to know asks all other tabs and
 *   collects their answers for a moment. A tab that is gone does not answer.
 *
 * Plain JavaScript without globals, identical on the main and 2.x branches.
 *
 * deps:
 *   locks     navigator.locks, or undefined
 *   Channel   the BroadcastChannel constructor, or undefined
 *   wait(ms)  Promise that resolves after ms
 */
const CHANNEL = 'bunny-stream-uploads';
const ANSWER_TIME = 300;

export function createLiveness(deps) {
  // What this tab holds
  const mine = new Set();
  // Questions this tab has asked and is still collecting answers for: id => Set of names
  const asking = new Map();
  let nextQuestion = 0;
  // Lets a tab ignore its own questions' ids being reused by another tab
  const tabId = Math.random().toString(36).slice(2);

  const channel = deps.Channel ? new deps.Channel(CHANNEL) : null;

  if (channel) {
    channel.onmessage = event => {
      const message = event.data || {};

      if (message.type === 'who') {
        channel.postMessage({ type: 'held', question: message.question, names: Array.from(mine) });
      } else if (message.type === 'held' && asking.has(message.question)) {
        (message.names || []).forEach(name => asking.get(message.question).add(name));
      }
    };
  }

  return {
    /** Marks a name as held by this tab; returns the function that releases it. */
    hold(name) {
      mine.add(name);

      let unlock = () => {};
      if (deps.locks) {
        const released = new Promise(resolve => { unlock = resolve; });
        deps.locks.request(name, () => released).catch(() => {});
      }

      return () => {
        mine.delete(name);
        unlock();
      };
    },

    /** Names held by any tab (with Web Locks, including this one). */
    async held() {
      if (deps.locks) {
        const state = await deps.locks.query();
        return state.held.map(lock => lock.name);
      }

      if (!channel) {
        return [];
      }

      const question = tabId + ':' + (++nextQuestion);
      const names = new Set();
      asking.set(question, names);
      channel.postMessage({ type: 'who', question });
      await deps.wait(ANSWER_TIME);
      asking.delete(question);

      return Array.from(names);
    }
  };
}
