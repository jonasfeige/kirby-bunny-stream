# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.1] - 2026-12-09

### Changed
- Guzzle 8 is allowed next to Guzzle 7 (`guzzlehttp/guzzle: ^7.0 || ^8.0`). The plugin could not be installed together with `getkirby/cli` 2.1, which requires Guzzle 8 and is itself required by plugins such as `bnomei/kirby3-janitor` 6. The plugin's code runs unchanged on both versions; the test suite now sends the client's requests over real HTTP to check that. The same change for Kirby 5 is 2.2.1.

## [3.0.0] - 2026-12-09

The Kirby 6 release. Everything under Added and Fixed is also available for Kirby 5, in 2.1.0 to 2.2.0 on the `2.x` branch.

### Added
- Direct uploads stay visible: leaving the page or switching tabs no longer hides a running upload, the field shows it again when you come back.
- Failed direct uploads can be retried (continues from the last uploaded byte) or dismissed (deletes the unfinished video on Bunny), and are announced with a notification. The automatic retry window after a dropped connection is about four minutes instead of 40 seconds.
- Direct uploads can be continued after the browser tab was closed or reloaded: the field lists them as interrupted, adding the same file again continues from the last uploaded byte, dismissing deletes the video on Bunny. Same browser, within six hours.
- An upload that failed because the connection was lost continues by itself when the browser is back online, and says so in plain words instead of the upload library's technical message. If Bunny still holds the upload locked from the dead connection (status 423), the plugin waits and tries again, up to five times, 30 seconds apart.
- The browser asks for confirmation before a reload or close would interrupt running uploads.
- More videos can be added while one is uploading; they join the queue.
- German Panel translation for the upload field, the video preview and the upload error messages. Texts live in `translations/*.json` and can be overridden or extended for other languages from a plugin's `translations` extension (see README).
- `kirby bunny:sync` (needs the Kirby CLI): moves videos into the collections their pages belong to now, after pages were renamed, moved or duplicated or the collection settings changed. It only reports unless `--apply` is given, removes collections it has emptied, leaves videos alone whose collection is not clear (on a page that only offers the direct upload, the upload area's collection is the one that counts), and lists Kirby files whose video no longer exists on Bunny.

### Fixed
- Clicking next to the buttons of a listed upload no longer opens the file picker.
- A failed direct upload no longer leaves a video behind on Bunny that blocks the filename: dismissing or cancelling it deletes the video.
- A direct upload that finishes while another view is open no longer reloads that view.
- Repeating the last step of a direct upload no longer resets a file that was already created.
- Deleting a duplicated page no longer deletes the original's videos on Bunny. A duplicate shares its videos with the original; a video is now deleted on Bunny only when the last Kirby file that uses it is deleted or has its video replaced. With `storeThumbnails`, the duplicate uses its own copy of the thumbnail, and deleting it leaves the original's thumbnail in place.
- A library with more than 100 collections: a collection beyond the first hundred was not found and was created a second time under the same name on the next upload. The collection list is now read to its end.

### Changed
- **Requires Kirby 6 and PHP 8.3+** (**breaking**). Kirby 5 sites stay on 2.x.
- The direct upload is a field instead of a section (**breaking**): Kirby 6 no longer supports custom sections. Move `type: bunny-video-upload` from `sections:` to `fields:` in your blueprints; the type name and the `label`, `help`, `accept` and `collection` options are unchanged.
- Panel bundle rebuilt for Vue 3 with kirbyup 4 (building needs Node 24+).
- `fields/bunnyvideo` preset uses `type: filepicker` (Kirby 6 name of the `files` field).
- Upload field: the prompt text has a normal line height, a file's size is shown once while it uploads, and long file names wrap onto a second line before they are cut off.

### Removed
- The unused `max` option of the upload section.

## [2.0.0] - 2026-10-29

### Added
- `storeThumbnails` option: Bunny's thumbnail is downloaded once into a Kirby file (template `bunny-thumbnail`, `<video>-thumbnail.jpg`, linked by UUID in the new hidden `bunnythumbnail` field) so it gets srcsets and lazy loading. Backfills videos that were already ready; refetched when the file is deleted; deleted with the video.
- `$file->bunnyThumbnailFile()`.
- PHPUnit test suite (`composer install && vendor/bin/phpunit`).

### Changed
- `$file->bunnyThumbnail()` and the Panel preview prefer the stored file.

### Removed
- `customthumbnail` field and its lookup (**breaking**). Replace it with a files field on your own `bunny-video` blueprint; see README "Stored thumbnails".

## [1.3.0] - 2026-10-28

### Added
- `thumbnailTime` config option (milliseconds). Sent to Bunny when a video is created, so the thumbnail/poster can be pinned to a specific frame. Set it to `0` to make the poster the first frame. Applies to new uploads only.

## [1.2.9] - 2026-10-22

### Fixed
- Rotated videos (e.g. portrait clips from phones, which Bunny stores as a landscape frame plus a `rotation` of ±90°) reported the encoded instead of the display dimensions. `bunnyWidth()`, `bunnyHeight()`, `bunnyAspectRatio()`, the Panel preview aspect ratio and the "Dimensions" detail now honour Bunny's `rotation` field.

### Added
- `bunnyIsRotated()` file method

## [1.2.8] - 2026-10-21

### Fixed
- All errors from the direct upload API routes (Bunny API failures, missing config, PHP errors) now show their real message in the Panel when `debug` is off, not only the duplicate/validation checks

## [1.2.7] - 2026-10-21

### Fixed
- Validation errors from the direct upload section (e.g. "A file named '...' already exists") were hidden behind Kirby's generic "An unexpected error occurred" message when `debug` is off. API routes now throw Kirby exception classes so the real message is shown in production.

## [1.2.6] - 2026-10-06

### Fixed
- Persist `bunnydata` to the filesystem when a video's status changes, so the Panel preview no longer re-polls Bunny on every load once a video is ready

## [1.2.5] - 2026-10-01

### Removed
- Webhook functionality: removed `webhookSecret` config option, webhook route, and `Webhook.php` class
- Orphaned `bunnyRefreshIfNeeded()` method (logic now integrated into `bunnyData()`)

### Changed
- Simplified status polling: `bunnyData()` fetches fresh data from Bunny API when not ready, without persisting (avoids immutable errors)

## [1.2.4] - 2026-09-24

### Fixed
- "Storage for the file is immutable" error after TUS upload: made `bunnyData()` read-only (no auto-refresh during section render)

### Changed
- `bunnyData()` no longer auto-refreshes from API; refresh now only happens in file preview panel

## [1.2.3] - 2026-09-24

### Fixed
- "Storage for the file is immutable" error after TUS direct upload by refreshing File object before `update()` calls

## [1.2.2] - 2026-09-23

### Fixed
- Aspect ratio caching issue: `bunnyAspectRatio()` now returns `null` instead of `16/9` fallback when dimensions unavailable
- Added `bunnyRefreshIfNeeded()` to trigger API polling when video status isn't ready
- Dimension methods (`bunnyWidth()`, `bunnyHeight()`, `bunnyAspectRatio()`) now auto-refresh stale data

### Changed
- `bunnyData()` now automatically polls Bunny API if video isn't ready yet
- Simplified `bunnyThumbnail()` and `bunnyStatusInfo()` by removing duplicate polling logic

## [1.2.1] - 2026-09-23

### Fixed
- Direct upload (TUS) now checks for existing Kirby files before upload, preventing silent overwrites

## [1.2.0] - 2026-09-09

### Added
- Configurable `collection` option for file blueprints and upload sections
- Support for Kirby query syntax in collection option (e.g., `{{ page.parent.id }}`)
- New `collectionPrefix` config option (string or Closure) for global collection prefixes

### Changed
- Removed automatic site slug prefix from collection names (use `collectionPrefix` if needed)
- Duplicate detection now normalizes filenames for comparison (handles "Arial View.mp4" vs "arial-view.mp4")
- Direct upload duplicate check lists all videos instead of using search (avoids index delay)

### Fixed
- Duplicate detection now works for newly uploaded/processing videos
- API errors during duplicate check no longer block uploads (fail open)

## [1.1.5] - 2026-09-03

### Fixed
- Fix "Parent page not found" error when uploading videos on draft pages (use `kirby()->page()` instead of `page()` helper)

## [1.1.4] - 2026-09-03 [YANKED]

### Fixed
- Incomplete fix for draft page uploads

## [1.1.3] - 2026-07-23

### Fixed
- Delete orphaned video from Bunny when user cancels a direct TUS upload
- Clean up empty collections created during cancelled uploads

## [1.1.0] - 2026-06-15

### Added
- Direct upload section (`bunny-video-upload`) for large files via TUS protocol
- Browser-to-Bunny uploads bypass PHP upload limits
- Resumable uploads with progress tracking
- TUS credential generation in BunnyStreamClient

### Changed
- VideoUploader now exposes `resolveCollectionForParent()` for direct uploads

## [1.0.3] - 2026-06-12

### Fixed
- Plugin now installs to `site/plugins/` instead of `vendor/` via `getkirby/composer-installer`

## [1.0.2] - 2026-06-12

### Fixed
- Enable file options and improve preview styling

## [1.0.1] - 2026-06-11

### Added
- Collection lifecycle management (auto-cleanup of empty collections)

### Changed
- Use site-prefixed page paths for Bunny collections

## [1.0.0] - 2026-06-10

### Added
- Automatic video upload to Bunny Stream on file creation
- Custom Panel file preview with embedded player
- Lazy status polling for encoding progress
- HLS streaming URL generation
- MP4 direct URL generation with resolution parameter
- Custom thumbnail support
- File methods: `bunnyVideoId()`, `bunnyHlsUrl()`, `bunnyMp4Url()`, `bunnyThumbnail()`, `bunnyWidth()`, `bunnyHeight()`, `bunnyAspectRatio()`, `bunnyDuration()`, `bunnyStatus()`, `bunnyData()`, `isBunnyReady()`, `isBunnyProcessing()`
- Page methods: `bunnyVideos()`
- Extensible blueprints via `files/bunny-video-fields`
- Optional webhook support for instant status updates
- Automatic video deletion from Bunny when file is deleted
- Video title sync on file rename
- Video replacement support
