# CLAUDE.md - kirby-bunny-stream

A Kirby 6 plugin for Bunny Stream video hosting (3.x, branch `main`). Kirby 5 support lives on the `2.x` branch. Videos are uploaded to Bunny on file creation, replaced with tiny placeholders locally, and served via Bunny's CDN.

## Quick Reference

```bash
# Build Vue components for Panel (kirbyup 4, needs Node 24+: `nvm use 24`)
npm run dev    # Dev server with live reload
npm run build  # Production build (index.js, index.css)

# Tests
composer install && vendor/bin/phpunit
npm test       # upload manager (node --test)

# Guzzle 7 and 8 are both allowed; run the PHP tests on each (vendor/ and composer.lock are untracked)
composer update guzzlehttp/guzzle -W --with guzzlehttp/guzzle:^8 && vendor/bin/phpunit
composer update guzzlehttp/guzzle -W --with guzzlehttp/guzzle:^7 && vendor/bin/phpunit

# Debug with Ray
ray($message)->label('bunny-stream');
```

## Releasing a New Version

This plugin is on Packagist at `jonasfeige/kirby-bunny-stream`. Packagist auto-updates from GitHub tags.

```bash
# 1. Update CHANGELOG.md with changes

# 2. Commit your changes
git add -A && git commit -m "Your commit message"

# 3. Create a git tag (this is how Packagist knows the version)
git tag 1.0.3

# 4. Push commits and tags
git push origin main --tags
```

Packagist will detect the new tag within a few minutes. No manual action needed.

**Version numbers:** Use semantic versioning (MAJOR.MINOR.PATCH)
- PATCH (1.0.x): Bug fixes, small tweaks
- MINOR (1.x.0): New features, backwards compatible
- MAJOR (x.0.0): Breaking changes

**Do NOT put version in composer.json** — Packagist reads it from git tags only.

## Architecture Decisions

### Kirby 6: the upload is a field, not a section

Kirby 6 removed custom sections (`sections` extension, `/sections/` API routes). The direct
upload is `BunnyVideoUploadField`, a `Kirby\Form\Field\DisplayField` registered under `fields`.
Blueprint options are `#[Prop]` properties; `props()` adds `parentType`, `parentId` and
`apiEndpoint`, so the Vue component needs no load request.

### Upload state lives outside the component

The queue, the tus uploads and all requests live in `src/uploadManager.js`, one instance per
Panel session (`getUploadManager()`), so uploads survive navigation. The Vue component only
subscribes and renders plain snapshots of its own scope (`parentType:parentId:fieldName`); the
native `File` and tus objects never enter Vue state. `uploadManager.js`, `panelUploadManager.js`
and `tests/js/` are identical on `main` and `2.x`: change them on both branches.

Unfinished uploads are also kept in `localStorage` (`jonasfeige.kirby-bunny-stream.uploads`:
video ID, TUS upload URL, credentials, context). After a closed tab, `manager.restore()` lists
them as `interrupted`; adding the same file (name and size) continues the upload without a new
init, within the six-hour signature lifetime. `src/uploadLiveness.js` keeps a second tab from
treating a running upload as interrupted: a Web Lock per video (`bunny-stream-upload:<id>`) in a
secure context, and on plain http (local `.test` sites!) a BroadcastChannel question that live
tabs answer within 300 ms. It is shared between the branches like the manager.

### Local development with a symlinked checkout

`composer install` puts a Kirby core into `kirby/` for the tests, and `index.php` loads this
checkout's `vendor/autoload.php`. A site that symlinks the checkout therefore loads Kirby
classes from here too, so the site's Kirby version must match the checkout's exactly (same
patch release, check `kirby/composer.json` on both sides). A mismatch shows up as errors from
inside Kirby such as `Unknown named parameter` or `Call to protected method`, typically when a
new file is listed for the first time. `baukasten-v6` links `main`; the Kirby 5 `baukasten`
links the `2.x` worktree (`../kirby-bunny-stream-2.x`).

### Why fileMethods, not fileModels

**Kirby does NOT support `fileModels` as a plugin extension.** Only `pageModels`, `blockModels`, and `userModels` exist. We tried registering `fileModels` but Kirby silently ignores it.

The solution: use `fileMethods` with explicit `bunny` prefixes:
- `bunnyVideoId()`, `bunnyHlsUrl()`, `bunnyThumbnail()`, etc.
- Cannot override core methods like `width()` via fileMethods
- Explicit naming avoids conflicts and is clearer for users

### Why fileMethods over custom File subclass

Custom File subclasses ARE possible (extend `Kirby\Cms\File`), but require:
- Overriding `files()` method in every page model that uses them
- Manual wiring per page type

For an open-source plugin that should work on any page type without configuration, `fileMethods` is the right choice.

### Blueprint Extensibility

Users may want to add custom fields. We provide:
- `files/bunny-video-fields` - base blueprint with required hidden fields
- `files/bunny-video` - default blueprint that extends it

Users create their own `site/blueprints/files/bunny-video.yml` extending `files/bunny-video-fields` to add custom fields while keeping required metadata.

## Key Files

```
index.php                     # Plugin registration, hooks, fileMethods, API routes
src/
  BunnyStreamClient.php       # API client (upload, delete, getVideo, cdnUrl, TUS credentials)
  BunnyStreamState.php        # State flags to prevent re-entrant processing
  BunnyVideoPreview.php       # Panel file preview (accepts, props, details)
  BunnyVideoUploadField.php   # Direct upload field (DisplayField; props for the Vue component)
  VideoUploader.php           # Upload logic, collection resolution
  VideoReferences.php         # Whether another Kirby file uses the same Bunny video (duplicated pages); asked before every Bunny delete
  CollectionSync.php          # `kirby bunny:sync`: moves videos into the collections the current rules give them; identical on main and 2.x
  components/
    BunnyVideoPreview.vue     # Vue component for Panel preview
    BunnyVideoUpload.vue      # Vue component for the direct TUS upload field (view only)
  uploadManager.js            # Direct upload queue: init, tus, finalize, retry, cancel (no Vue, no globals)
  panelUploadManager.js       # The shared manager instance, wired to window.panel and tus-js-client
  index.js                    # Vue component registration
translations/
  en.json, de.json            # All Panel texts (keys `bunny-stream.*`); registered in index.php,
                              # used via $t() in Vue, deps.t in the upload manager, I18n in PHP.
                              # Identical on main and 2.x; a JS test checks en and de have the
                              # same keys and placeholders
blueprints/
  files/
    bunny-video.yml           # Default file blueprint
    bunny-video-fields.yml    # Base blueprint for extending
  fields/
    bunnyvideo.yml            # Preset filepicker field (selects only ready videos)
```

## How It Works

### Standard Upload Flow (Server-Side)

1. User uploads video in Panel → `file.create:after` hook fires
2. Hook checks: is template `bunny-video`? is type `video`?
3. `VideoUploader::process()` calls `BunnyStreamClient::upload()`
4. On success: update file metadata with `bunnyvideoid`, `bunnydata`
5. Replace original video file with tiny placeholder (`BUNNY:{videoId}`)
6. Bunny handles storage and CDN delivery

### Direct Upload Flow (Browser-Side TUS)

For large files that exceed PHP upload limits, use the `bunny-video-upload` field:

1. User drops/selects video in the Panel field
2. Vue component calls `POST /api/bunny-stream/init-upload`
   - Creates video record on Bunny
   - Returns TUS credentials (signature, expiration, videoId)
3. Browser uploads directly to Bunny via TUS protocol (`tus-js-client`)
   - Chunked uploads (5MB chunks), retried automatically for about four minutes
   - A failed upload stays in the list: Retry continues from the last byte, Dismiss deletes
     the video on Bunny (`cancel-upload`)
   - Progress tracking in UI, also after leaving and returning to the page (see above)
4. On completion, Vue calls `POST /api/bunny-stream/finalize-upload`
   - Creates Kirby file record with placeholder content
   - Writes directly to filesystem (bypasses MIME validation)
5. File appears in the standard file list

**TUS Credentials**: Generated via `BunnyStreamClient::generateTusCredentials()`:
```php
$signature = hash('sha256', $libraryId . $apiKey . $expiration . $videoId);
```

Both upload methods produce identical file records. Users can have both methods available on the same page.

### Status Polling (Lazy)

Status updates happen lazily:
- `bunnyThumbnail()` checks stored status
- If not ready (status !== 4), polls Bunny API
- Updates `bunnydata` if status changed to ready
- Panel preview does the same in `BunnyVideoPreview::props()`

### Panel Preview

`BunnyVideoPreview` extends `Kirby\Panel\Ui\FilePreview`:
- `accepts()` - returns true for `bunny-video` template
- `props()` - returns data for Vue component (embedUrl, status, dimensions)
- Vue component shows spinner when processing, embedded player when ready

## File Metadata

Stored in file's content (txt file):
```yaml
Bunnyvideoid: abc-123-def
Bunnycollectionid: xyz-789
Bunnydata: {"status":4,"width":1920,"height":1080,...}
Bunnythumbnail: file://abcdef1234567890   # stored thumbnail (option storeThumbnails), see src/ThumbnailStore.php
```

## Bunny Status Codes

| Code | Meaning |
|------|---------|
| 0 | Queued |
| 1 | Processing |
| 2 | Encoding |
| 3 | Finished |
| 4 | Ready ✓ |
| 5 | Error |
| 6 | Upload failed |

## Debugging

Always use Ray for debugging:
```php
ray($variable)->label('bunny-stream');
bunny_debug("message");  // Helper function in index.php
```

Use Kirby MCP tools for documentation questions:
- `kirby_online` - search official docs
- `kirby_search` - search local knowledge base

## Common Issues

### Thumbnails return 403 Forbidden

Bunny's "Block direct url file access" is enabled. Either:
1. Disable it in Bunny dashboard, OR
2. Add your domains to "Allowed domains"

Token authentication is NOT supported.

### Panel preview stays on spinner

Status not updating. Check:
1. Is video actually finished in Bunny dashboard?
2. Is `bunnydata` being updated? (lazy poll should handle this)
3. Check Ray logs for API errors

### Hook runs multiple times

The `BunnyStreamState::$processing` flag prevents re-entrant calls. If you see duplicate processing, check that flag is being set/unset correctly. The `$directUploadInProgress` flag prevents hooks from running during direct upload finalization.

## Config Options

```php
'jonasfeige.kirby-bunny-stream' => [
    'apiKey' => '...',           // Required: Bunny API key
    'libraryId' => '...',        // Required: Video library ID
    'cdnHostname' => '...',      // Required: e.g., vz-xxx.b-cdn.net
    'collectionPrefix' => null,  // Optional: prefix for collection names (see below)
    'thumbnailTime' => null,     // Optional: poster frame in ms, sent on video creation (0 = first frame)
]
```

### Collections

Videos are organized into Bunny collections based on their parent:
- **Site files**: `site`
- **Page files**: `{page-id}` (e.g., `work/some-project`)

#### Custom Collection (per blueprint/section)

Use the `collection` option in file blueprints or upload fields:

```yaml
# Static collection name
collection: "all-videos"

# Kirby query syntax
collection: "{{ page.parent.id }}"
```

#### Collection Prefix (global config)

Add a prefix to all collection names:

```php
// Static prefix
'collectionPrefix' => 'my-site',
// Result: my-site/work/some-project

// Dynamic prefix via closure
'collectionPrefix' => function ($parent) {
    return site()->title()->value();
},
// Result: My Site Name/work/some-project
```

#### Duplicate Detection

Duplicate detection (same filename) operates within each collection:
- **Direct upload (TUS)**: Blocks upload with error if duplicate exists
- **Standard upload**: Replaces existing video (for re-upload after failures)

## TODO / Future Improvements

- [ ] Support token authentication for private videos
- [ ] Add encoding progress indicator
- [ ] Consider adding `file.update:after` hook for re-uploading replaced videos
- [ ] Add CLI command for bulk migration of existing videos
