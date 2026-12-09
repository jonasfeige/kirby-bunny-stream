# Kirby Bunny Stream

A Kirby CMS plugin for seamless video hosting via [Bunny Stream](https://bunny.net/stream/).

> **Please note:** Almost all of this plugin's code was written by an AI under my direction. A lot of care went into making it behave like a regular Kirby plugin but please judge it with this in mind and test it before you rely on it. Issues, corrections and reviews from more experienced developers are very welcome.

## Features

- **Automatic upload** – Videos are uploaded to Bunny Stream when added to the Panel
- **Direct upload** – Optional browser-to-Bunny uploads via TUS protocol for large files (bypasses PHP limits)
- **Panel preview** – Custom file preview shows embedded player when ready, processing status otherwise
- **Lazy status polling** – Automatically checks encoding status without requiring webhooks
- **HLS streaming** – Serve adaptive bitrate video via Bunny's global CDN
- **Stored thumbnails** – Optionally keep Bunny's thumbnail as a Kirby image file (srcset, lazy loading, no CDN round trip)
- **Extensible blueprints** – Add custom fields while keeping core functionality

## Requirements

This is version 3.x of the plugin, for Kirby 6 and PHP 8.3 or newer. Kirby 5 sites use version 2.x.

| Plugin version | Kirby | PHP  | Branch                                                              |
| -------------- | ----- | ---- | ------------------------------------------------------------------- |
| 3.x            | 6     | 8.3+ | [`main`](https://github.com/jonasfeige/kirby-bunny-stream/tree/main) |
| 2.x            | 5     | 8.1+ | [`2.x`](https://github.com/jonasfeige/kirby-bunny-stream/tree/2.x)   |

Both versions offer the same features. The one difference in use is the direct upload: Kirby 6 no longer supports custom sections, so `bunny-video-upload` is a field in 3.x and a section in 2.x.

- On Kirby 5, stay on the 2.x releases: `composer require jonasfeige/kirby-bunny-stream:^2.0`. Its documentation is the [README on the `2.x` branch](https://github.com/jonasfeige/kirby-bunny-stream/tree/2.x#readme).
- Moving a site from Kirby 5 to Kirby 6? See [Upgrading from 2.x](#upgrading-from-2x-kirby-5).

## Installation

### Composer (recommended)

```bash
composer require jonasfeige/kirby-bunny-stream
```

### Manual

Download and extract to `site/plugins/kirby-bunny-stream`.

## Configuration

Add to your `site/config/config.php`:

```php
return [
    'jonasfeige.kirby-bunny-stream' => [
        'apiKey' => 'your-bunny-api-key',       // Required
        'libraryId' => 'your-library-id',        // Required
        'cdnHostname' => 'vz-xxx.b-cdn.net',     // Required: from Bunny dashboard
        'collectionPrefix' => null,              // Optional: see Collections section
        'thumbnailTime' => null,                 // Optional: poster frame in ms (0 = first frame)
        'storeThumbnails' => false,              // Optional: keep the thumbnail as a Kirby file, see Stored thumbnails
    ],
];
```

### Options

| Option             | Type            | Default | Description                                                                                                                                                                                          |
| ------------------ | --------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiKey`           | string          | `null`  | Bunny Stream API key (required)                                                                                                                                                                      |
| `libraryId`        | string          | `null`  | Video library ID (required)                                                                                                                                                                          |
| `cdnHostname`      | string          | `null`  | CDN hostname from Bunny dashboard (required)                                                                                                                                                         |
| `collectionPrefix` | string\|Closure | `null`  | Prefix for Bunny collection names (see below)                                                                                                                                                        |
| `thumbnailTime`    | int             | `null`  | Video time in milliseconds for the thumbnail/poster frame. `0` uses the first frame, so poster and playback start match. `null` keeps Bunny's default. Applies to new uploads only.                  |
| `storeThumbnails`  | bool            | `false` | Download the video's thumbnail into a Kirby file (template `bunny-thumbnail`) next to the video the first time it is requested after encoding finished. See [Stored thumbnails](#stored-thumbnails). |

### Collections

Videos are organized into Bunny collections based on their parent:

- **Site files**: `site`
- **Page files**: `{page-id}` (e.g., `work/project-name`)

Bunny does not support nested collections: a library holds one flat list of them. `work/project-name` is therefore a single collection with a slash in its name, not a `project-name` collection inside `work`, and every page with videos adds another entry to that list. This is one of the reasons the collection names can be customized: the `collection` option lets you group videos into fewer collections, and `collectionPrefix` puts a common start on all names so that they sort together.

#### Custom Collection (per blueprint/field)

Override the default collection using the `collection` option:

```yaml
# In file blueprint (site/blueprints/files/my-video.yml)
extends: files/bunny-video-fields
options:
  collection: "{{ page.parent.id }}"

# In upload field
fields:
  upload:
    type: bunny-video-upload
    collection: "all-videos"
```

Supports static strings or Kirby query syntax (`{{ page.parent.id }}`).

#### Collection Prefix (global)

Add a prefix to all collection names via config:

```php
// Static prefix
'collectionPrefix' => 'my-site',
// Result: my-site/work/project-name

// Dynamic prefix
'collectionPrefix' => function ($parent) {
    return site()->title()->value();
},
```

#### Same filename twice

Bunny videos are told apart by filename within a collection, and the two upload methods treat a second video of the same name differently:

- **Direct upload**: refuses it with an error message. Nothing is replaced.
- **Standard upload**: deletes the existing video of that name in the collection on Bunny and uploads the new one. That is useful for uploading again after a failure.

With the default collections (one per page) a name can only clash within its own page. With a shared collection (`collection: "all-videos"`), a standard upload of `intro.mp4` on one page deletes the video of an `intro.mp4` on any other page in that collection, whose Kirby file then points at a video that no longer exists. If you share a collection across pages, use the direct upload only (see `create: false` under [Direct Upload](#direct-upload-large-files)) or make sure filenames are unique.

#### Renamed, moved and duplicated pages

A video is put into its collection when it is uploaded, and it stays there. The plugin does not follow later changes to the page:

- After a page is renamed (new slug) or moved, its existing videos remain in the collection named after the old path. New uploads go to a collection named after the new path. The same applies to all child pages.
- A new page that takes over an old page's path uploads into that old collection.
- A duplicated page uses the original's videos, in the original's collection.

Playback is not affected, since videos are addressed by their ID. To find a video in the Bunny library regardless of its collection, search for its filename. To bring the collections back in line with the site, see [`bunny:sync`](#tidying-up-the-library-bunnysync) below.

If the Bunny library should stay easy to browse, one stable arrangement is a single page that holds all videos (its collection never changes name), with other pages selecting from it through a [picker field](#selecting-videos) instead of holding videos themselves.

#### Tidying up the library: `bunny:sync`

With the [Kirby CLI](https://github.com/getkirby/cli) installed in the project, one command puts every video into the collection its page belongs to now:

```bash
kirby bunny:sync           # reports what it would do, changes nothing
kirby bunny:sync --apply   # moves the videos
```

For each video that a Kirby file points at, it compares the collection the video is in on Bunny with the collections that file could upload to today: the one from the file blueprint's `collection` option (or the default, the page's path), and the one of each direct upload field in the page's blueprint. `collectionPrefix` and queries such as `{{ page.parent.id }}` are evaluated against the site as it is now.

- A video that already is in one of those collections is left alone.
- If there is exactly one such collection, the video is moved there. A collection that this empties is removed.
- If there are several (for example a page that offers both upload methods with different collections, or two upload fields with different collections), the video is reported as unclear and left where it is.
- If the page offers only the direct upload (its file list for `bunny-video` has `create: false`), only the upload field's collection counts, so there is one answer.
- A Kirby file whose video no longer exists on Bunny is reported as missing.

Videos in the Bunny library that no Kirby file points at are not touched. The command only moves videos between collections; it never deletes a video. It can be run as often as you like.

Bunny's lists take a few seconds to reflect a move. The command waits for that before it removes an emptied collection, and a second run started within seconds of the first can still report the previous state.

## Bunny Security Settings

The plugin fetches video thumbnails directly from Bunny's CDN. Depending on your Bunny library's security settings, you may need to configure access.

### Recommended Setup

In your Bunny Stream dashboard, go to your library settings and configure:

#### Option 1: Disable direct URL blocking (simplest)

- Set **"Block direct url file access"** to **OFF**

This allows thumbnails to load from any source. Videos are still protected by Bunny's standard security.

#### Option 2: Allow your domains (more restrictive)

- Keep **"Block direct url file access"** **ON**
- Add your domains to **"Allowed domains"**:
  - `yourdomain.com` (production)
  - `*.yourdomain.com` (subdomains)
  - `localhost` (local development)

This restricts thumbnail access to requests originating from your domains.

### Not Supported

The plugin does **not** currently support:

- **CDN token authentication** (signed URLs)
- **Embed view token authentication**

If you enable these features in Bunny, thumbnails will not load in the Panel or on your frontend.

## Upgrading from 2.x (Kirby 5)

3.0 requires Kirby 6. Kirby 6 removed custom Panel sections, so the direct upload is a field now:

```yaml
# 2.x
sections:
  videoUpload:
    type: bunny-video-upload

# 3.x
fields:
  videoUpload:
    type: bunny-video-upload
```

The type name and the `label`, `help`, `accept` and `collection` options are unchanged. A
`bunny-video-upload` left under `sections` shows an "Invalid section type" box in the Panel.
Templates, file methods, stored content and config options need no changes.

## Usage

### Adding Videos

Add a file list to your page blueprint:

```yaml
fields:
  videos:
    type: filelist
    blueprint: bunny-video
    label: Videos
```

Upload a video and it will automatically be sent to Bunny Stream: Kirby stores the upload as usual, then a `file.create:after` hook sends the file to Bunny within the same request and replaces the original with a small placeholder. Bunny handles storage and delivery from there.

The video therefore goes through your server first: PHP's upload limits (`upload_max_filesize`, `post_max_size`) apply, and the upload in the Panel only finishes once Bunny has received the file.

### Direct Upload (Large Files)

For large files that exceed PHP upload limits, use the direct upload field. This uploads directly from the browser to Bunny via the TUS protocol, bypassing your server entirely.

Add to your page blueprint:

```yaml
fields:
  videoUpload:
    type: bunny-video-upload
    label: Upload Video
    help: Supports files up to 10GB

  videos:
    type: filelist
    blueprint: bunny-video
    create: false # Disable standard upload
```

Both upload methods produce identical file records. They differ in how the file gets to Bunny:

|                         | Standard (file list)                                                                                              | Direct (`bunny-video-upload`)                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Upload path             | Browser → your server → Bunny                                                                                     | Browser → Bunny (TUS)                          |
| Size limit              | PHP's `upload_max_filesize` and `post_max_size`                                                                   | Bunny's own limit                              |
| Server load             | Stores the whole file temporarily; the second transfer runs inside the Panel request and can hit PHP's time limit | None, the file never reaches your server       |
| After a lost connection | Starts again from zero                                                                                            | Retries, continues from the last uploaded byte |
| Same filename again     | Replaces the existing video (see [Same filename twice](#same-filename-twice))                                     | Refused with an error                          |
| Best for                | Short clips on a server with generous limits                                                                      | Everything else                                |

If in doubt, offer only the direct upload and set `create: false` on the file list, as in the example above.

#### Interrupted uploads

A direct upload keeps running when you leave the page or switch tabs in the Panel; the field shows it again when you come back.

Reloading or closing the browser tab stops the upload, so the browser asks for confirmation first. When you come back, the field lists it as interrupted with the progress it had. Click the interrupted item and choose the same file again, or drop that file onto it, and it continues from where it stopped; or dismiss it, which deletes the unfinished video on Bunny. This works in the same browser, for six hours after the upload was started. After that it can only be dismissed. For this the browser keeps a small record of each unfinished upload in its local storage.

An upload that is still running in another tab of the same browser is not listed as interrupted.

After a dropped connection the upload retries on its own for about four minutes. If it still fails, you get a notification and the item stays in the list. It continues by itself as soon as the browser is back online, and it has two buttons: **Retry** continues from the last uploaded byte, **Dismiss** removes it and deletes the unfinished video on Bunny. Retry works for six hours after the upload was started.

If only the last step fails (the video is on Bunny, but the Kirby file could not be created), Retry repeats just that step. Dismiss then leaves the video on Bunny.

If an unfinished upload is lost for good (browser data cleared, or a different browser), its video stays in your Bunny library and blocks that filename ("A video named … already exists in this collection"). Delete it in the Bunny dashboard, then upload again.

### Duplicating and deleting pages

Duplicating a page with its files copies the placeholder files, not the videos: the copy's files point at the same videos on Bunny as the original's. Deleting either page, or a single file, leaves a video on Bunny as long as another Kirby file in the site (drafts included) still uses it; the video is deleted with the last file that uses it. Replacing the video on one of the pages gives that page a new video and leaves the other page's alone.

### Stored thumbnails

Bunny serves one full-resolution `thumbnail.jpg` per video and cannot resize it. With
`'storeThumbnails' => true` the plugin downloads that image once and keeps it as a regular
Kirby image file, so it gets srcsets, lazy loading and your thumbs pipeline like any other
image:

- The file is created the first time a ready video's thumbnail is requested (Panel preview,
  status polling or a frontend render calling `bunnyThumbnail()` / `bunnyThumbnailFile()`),
  so videos that were already encoded get theirs on their next request.
- It lands next to the video as `<video name>-thumbnail.jpg` with the template
  `bunny-thumbnail`, linked from the video by UUID (hidden field `bunnythumbnail`). Renaming
  either file keeps the pair.
- Deleting the video deletes its thumbnail. Deleting only the thumbnail makes the plugin
  fetch it again on the next request (the way to refresh it after changing the frame on Bunny).
- Editors never have to see these files: a file list or picker lists them only when it
  asks for `blueprint: bunny-thumbnail`. Note that a file list **without** a `blueprint`
  filter lists every file of the page, thumbnails included, so filter your lists.

Show them if you want to:

```yaml
fields:
  thumbnails:
    type: filelist
    blueprint: bunny-thumbnail
    create: false
```

Use them in templates:

```php
<?php if ($still = $video->bunnyThumbnailFile()): ?>
    <img src="<?= $still->url() ?>" srcset="<?= $still->srcset([320, 640, 960]) ?>" alt="">
<?php endif ?>
```

`bunnyThumbnail()` keeps returning a URL string and prefers the stored file, so existing
templates and the Panel preview benefit without changes. The default blueprint ships in
`blueprints/files/bunny-thumbnail.yml`; override it with your own
`site/blueprints/files/bunny-thumbnail.yml`.

#### Replacing the removed `customthumbnail` field (2.0)

Versions before 2.0 shipped a `customthumbnail` files field on `bunny-video`. If you want an
editor-picked override, add the field to your own blueprint (extending the default keeps its
preview, info and accept settings; keeping the field name keeps existing values) and read it
in your template before falling back to the plugin:

```yaml
# site/blueprints/files/bunny-video.yml
extends: files/bunny-video
fields:
  customthumbnail:
    type: filepicker
    max: 1
```

```php
$poster = $video->customthumbnail()->toFile() ?? $video->bunnyThumbnailFile();
```

### Selecting Videos

Use the preset field to select only videos that have finished encoding:

```yaml
fields:
  video:
    extends: fields/bunnyvideo
    label: Select Video
```

Or use a standard file picker:

```yaml
fields:
  video:
    type: filepicker
    query: page.files.template("bunny-video")
    max: 1
```

### Filtering by Status

Filter videos by encoding status in blueprints:

```yaml
# Only ready videos
query: page.files.template("bunny-video").filter(file => file.isBunnyReady)

# Only processing videos
query: page.files.template("bunny-video").filter(file => file.isBunnyProcessing)
```

Or in PHP:

```php
// Get ready videos from current page
$readyVideos = $page->bunnyVideos();

// Get all videos including processing ones
$allVideos = $page->bunnyVideos(readyOnly: false);

// Manual filtering
$videos = $page->files()->template('bunny-video');
$ready = $videos->filter(fn($f) => $f->isBunnyReady());
$processing = $videos->filter(fn($f) => $f->isBunnyProcessing());
```

### In Templates

```php
<?php if ($video = $page->video()->toFile()): ?>
  <?php if ($video->isBunnyReady()): ?>
    <video
      poster="<?= $video->bunnyThumbnail() ?>"
      src="<?= $video->bunnyHlsUrl() ?>"
    ></video>
  <?php else: ?>
    <p>Video is processing...</p>
  <?php endif ?>
<?php endif ?>
```

### Custom Blueprints

To add custom fields, create your own blueprint that extends the base:

```yaml
# site/blueprints/files/bunny-video.yml
extends: files/bunny-video-fields

title: Project Video

image:
  src: "{{ file.bunnyThumbnail }}"
  icon: loader
  cover: true
  back: yellow-500

accept:
  mime:
    - video/*

fields:
  caption:
    type: text
  credits:
    type: text
```

The `files/bunny-video-fields` blueprint includes the required hidden fields for Bunny metadata.

## File Methods

| Method                            | Returns         | Description                                                                                        |
| --------------------------------- | --------------- | -------------------------------------------------------------------------------------------------- |
| `$file->bunnyVideoId()`           | `?string`       | Bunny video GUID                                                                                   |
| `$file->bunnyHlsUrl()`            | `?string`       | HLS stream URL                                                                                     |
| `$file->bunnyMp4Url($resolution)` | `?string`       | Direct MP4 URL (480, 720, 1080, etc.)                                                              |
| `$file->bunnyThumbnailFile()`     | `?File`         | Stored thumbnail file (option `storeThumbnails`), created on first request once the video is ready |
| `$file->bunnyThumbnail()`         | `string\|false` | Thumbnail URL (stored file, else CDN)                                                              |
| `$file->bunnyWidth()`             | `?int`          | Display width (Bunny `rotation` applied)                                                           |
| `$file->bunnyHeight()`            | `?int`          | Display height (Bunny `rotation` applied)                                                          |
| `$file->bunnyIsRotated()`         | `bool`          | Video is stored rotated by ±90° (e.g. portrait phone clips)?                                       |
| `$file->bunnyAspectRatio()`       | `?float`        | Display width / height, `null` until dimensions are known                                          |
| `$file->bunnyDuration()`          | `?int`          | Video length in seconds                                                                            |
| `$file->bunnyStatus()`            | `int`           | Bunny status code (0-6)                                                                            |
| `$file->bunnyData()`              | `array`         | Raw Bunny metadata                                                                                 |
| `$file->isBunnyReady()`           | `bool`          | Encoding complete (status 4)?                                                                      |
| `$file->isBunnyProcessing()`      | `bool`          | Still encoding (status 0-3)?                                                                       |

## Page Methods

| Method                      | Returns | Description                     |
| --------------------------- | ------- | ------------------------------- |
| `$page->bunnyVideos()`      | `Files` | Ready videos on this page       |
| `$page->bunnyVideos(false)` | `Files` | All videos including processing |

## Status Codes

| Code | Status           |
| ---- | ---------------- |
| 0    | Queued           |
| 1    | Processing       |
| 2    | Encoding         |
| 3    | Finished         |
| 4    | Ready (playable) |
| 5    | Error            |
| 6    | Upload failed    |

## Panel Preview

The plugin includes a custom Panel file preview that shows:

- **Processing**: Spinner with current status
- **Ready**: Embedded video player

## Translations

The upload field, the video preview and the upload error messages follow the Panel language of the logged-in user. English and German are included (`translations/en.json`, `translations/de.json`).

The field's `label` and `help` come from your blueprint and can be given per language (`help: { en: …, de: … }`), as for any Kirby field. Without a `help` there is none.

To change a text or add another language, register the keys in a small plugin of your own. For changing an existing English or German text, that plugin's folder name must sort after `kirby-bunny-stream` (Kirby loads plugins alphabetically and the later one wins); a new language works with any name:

```php
// site/plugins/zz-bunny-translations/index.php
Kirby::plugin('my/zz-bunny-translations', [
    'translations' => [
        'fr' => [
            'bunny-stream.upload.drop' => 'Déposez vos vidéos ici',
        ],
    ],
]);
```

## License

MIT
