# Persistent direct uploads and a working failure path

## Intent

Two problems with the direct (TUS) upload, both seen in practice:

1. Leaving the page or switching Panel tabs destroys the upload component. The upload keeps
   running and finalizes, but nothing shows it any more, and coming back shows an empty field.
2. A dropped connection ends in a dead end. tus-js-client retries for about 40 seconds, then the
   item turns red with no way to retry. The video record created on Bunny at init is never
   cleaned up, so dropping the file again fails the duplicate check in `init-upload`.

## Goals

- A running upload is visible again whenever its field is on screen.
- A failed upload can be retried from the last uploaded byte, or dismissed with cleanup.
- Same behaviour on `main` (Kirby 6, Vue 3, field) and `2.x` (Kirby 5, Vue 2, section).

## Non-goals

- Resuming after a reload or browser crash (would need re-picking the file, stored state and a
  re-signing route).
- A global progress indicator outside the field.
- Any change to the duplicate check or other PHP code.

## Anti-goals

- Locking the Panel during an upload.
- Deleting or replacing a Bunny video the current editor did not create in this session.

## Approaches

**Visibility**

- **A. Queue in a store outside the component (picked).** The field reattaches to running
  uploads. Moderate refactor.
- B. Modal dialog during upload, like Kirby's own uploader. Simplest, but locks the Panel for the
  length of a multi-GB upload.
- C. Only warn before leaving. Does not fix the problem.

**Dropped connections**

- **a. Fix the failure path (picked).** Retry, longer automatic retry window, cleanup on dismiss.
  Covers every case where the tab stays open.
- b. Resume after reload. Clearly more work; deferred until someone loses an upload that way.

Picked by Jonas on 2026-11-26: A plus a.

## Design

- `src/uploadManager.js`: plain JavaScript, no Vue import, identical on both branches. Owns the
  queue, the tus uploads, init, finalize, cancel, retry and dismiss. One instance per Panel
  session. This mirrors Kirby's own `panel.upload`, which also keeps upload state at Panel level.
- The field (main) and section (2.x) become thin views: subscribe on mount, show the uploads of
  their own scope (parent plus field name), unsubscribe on unmount. Native `File` and tus objects
  never enter Vue state.
- Failure path:
  - automatic retry window of about four minutes;
  - a failed item stays, with **Retry** (continues from the last byte, or repeats the failed
    init or finalize request) and **Dismiss** (deletes the Bunny record through `cancel-upload`).
- While uploads are active, the browser warns on reload or close.
- On completion the success notification always shows; the view reloads only if the Panel is
  still on the view the upload was started from.
- No PHP changes. The TUS signature is valid for six hours.

## Changed after the final review (2026-11-26)

- Dismiss after a failed finalize does not delete the video: it is fully uploaded, and the Kirby
  file may exist although the request failed.
- tus keeps retrying while the browser is offline (`onShouldRetry` without the online check);
  the library default gives up at once, which made the retry window useless for a dropped
  connection.
- Every failure shows an error notification, since the field may not be on screen.

## Added on 2026-11-26: continue after a closed tab

Jonas asked for the deferred option b after testing, with local storage as the store (the
changes system and a server-side record were considered and set aside for 2.1.0).

- The manager keeps a record per unfinished upload in `localStorage`: video ID, collection ID,
  filename, size, confirmed bytes, TUS upload URL, credentials, context. Written after init, on
  every confirmed chunk and when the transfer is complete; removed on finalize, cancel, dismiss.
- `restore()` (called when the field mounts) lists stored uploads as `interrupted`. Adding a
  file with the same name and size in the same field continues it without a new init; Dismiss
  deletes the video on Bunny. Past the signature expiry (six hours) only Dismiss is offered.
- An upload whose transfer had finished is restored as a failed finalize: Retry needs no file.
- A Web Lock per video marks uploads that are alive in some tab, so a second tab does not
  restore them. Without the Locks API (plain http, e.g. local `.test` sites) the tab asks the
  others over a BroadcastChannel and waits 300 ms for answers (added 2026-11-27 after a second
  tab on `http://baukasten.test` listed a running upload as interrupted).
- Same browser only. No PHP changes.

## Known limit

An unfinished upload whose browser record is lost (cleared data, other browser) leaves an orphan
on Bunny that blocks that filename. The duplicate check stays as it is (see anti-goals); the changelog and README say how to
clear it.

## Left to the builder

Markup and styling of the Retry and Dismiss buttons, following the existing cancel button.
