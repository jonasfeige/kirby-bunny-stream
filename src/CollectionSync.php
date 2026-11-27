<?php

declare(strict_types=1);

namespace KirbyBunny\Stream;

use Kirby\Cms\App;
use Kirby\Cms\File;
use Throwable;

/**
 * Puts every video into the collection it belongs in under the current rules.
 *
 * A video is filed when it is uploaded and stays there: after a page was renamed, moved or
 * duplicated, or the collection settings changed, the Bunny library no longer mirrors the
 * site. The sync compares each video's actual collection on Bunny with the collections its
 * Kirby file(s) could upload to today, and moves it when there is exactly one answer.
 *
 * Identical on main and 2.x.
 */
final class CollectionSync
{
    public const UPLOAD_TYPE = 'bunny-video-upload';

    /** How often, and how many seconds apart, an emptied collection is checked before it is given up on */
    private const CHECKS = 5;
    private const WAIT = 3;

    /**
     * @param bool $apply  false: only report what would be done
     * @param callable(int $seconds): void|null $wait  pauses between checks of an emptied
     *   collection (see removeEmpty()); sleeps by default
     * @return array{videos: list<array<string, mixed>>, removedCollections: list<string>}
     *   One entry per Bunny video that Kirby files point at, with `videoId`, `files` (file
     *   ids), `status`, `from` (current collection name or null), `to` and `candidates`:
     *   - ok:        already in a collection it could have been uploaded to
     *   - move:      would be moved to `to` (without apply); moved / failed (`error`) with apply
     *   - ambiguous: could belong to several collections (`candidates`), left where it is
     *   - missing:   the video no longer exists on Bunny
     */
    public static function run(App $kirby, bool $apply = false, ?callable $wait = null): array
    {
        $client = BunnyStreamClient::instance();

        $names = [];
        foreach ($client->listCollections() as $collection) {
            $names[$collection['guid']] = $collection['name'];
        }

        $actual = [];
        foreach ($client->listVideos() as $video) {
            $actual[$video['guid']] = $video['collectionId'] ?? null;
        }

        $videos = [];
        $emptied = [];
        $filled = [];

        foreach (self::filesByVideo($kirby) as $videoId => $files) {
            $entry = [
                'videoId'    => (string)$videoId,
                'files'      => array_map(fn (File $file): string => $file->id(), $files),
                'status'     => 'ok',
                'from'       => null,
                'to'         => null,
                'candidates' => [],
            ];

            if (array_key_exists($videoId, $actual) === false) {
                $entry['status'] = 'missing';
                $videos[] = $entry;
                continue;
            }

            $currentId = $actual[$videoId] ?: null;
            $entry['from'] = $currentId !== null ? ($names[$currentId] ?? null) : null;

            $candidates = [];
            foreach ($files as $file) {
                $candidates = [...$candidates, ...self::candidates($file)];
            }
            $entry['candidates'] = $candidates = array_values(array_unique($candidates));

            if ($entry['from'] !== null && in_array($entry['from'], $candidates, true)) {
                if ($apply) {
                    self::store($files, $currentId);
                }
            } elseif (count($candidates) !== 1) {
                $entry['status'] = 'ambiguous';
            } else {
                $entry['status'] = 'move';
                $entry['to'] = $candidates[0];

                if ($apply) {
                    try {
                        $targetId = $client->getOrCreateCollection($entry['to']);
                        $client->updateVideo((string)$videoId, ['collectionId' => $targetId]);
                        self::store($files, $targetId);
                        $entry['status'] = 'moved';
                        $filled[$targetId] = true;

                        if ($currentId !== null) {
                            $emptied[$currentId] = true;
                        }
                    } catch (Throwable $e) {
                        $entry['status'] = 'failed';
                        $entry['error'] = $e->getMessage();
                    }
                }
            }

            $videos[] = $entry;
        }

        return [
            'videos'             => $videos,
            'removedCollections' => $emptied === [] ? [] : self::removeEmpty($client, array_keys(array_diff_key($emptied, $filled)), $wait ?? 'sleep'),
        ];
    }

    /**
     * The result of run() as lines for the command line: what needs attention first, then
     * one summary line.
     *
     * @return list<string>
     */
    public static function report(array $result, bool $apply): array
    {
        $lines = [];
        $count = ['ok' => 0, 'move' => 0, 'moved' => 0, 'failed' => 0, 'ambiguous' => 0, 'missing' => 0];

        foreach ($result['videos'] as $entry) {
            $count[$entry['status']]++;
            $files = implode(', ', $entry['files']);
            $from = $entry['from'] ?? 'no collection';

            $lines[] = match ($entry['status']) {
                'move'      => "Would move  {$files}: {$from} -> {$entry['to']}",
                'moved'     => "Moved       {$files}: {$from} -> {$entry['to']}",
                'failed'    => "Failed      {$files}: {$from} -> {$entry['to']} ({$entry['error']})",
                'ambiguous' => "Unclear     {$files}: in {$from}, could belong to " . implode(' or ', $entry['candidates']) . '; left where it is',
                'missing'   => "Missing     {$files}: video {$entry['videoId']} no longer exists on Bunny",
                default     => null,
            };
        }

        $lines = array_values(array_filter($lines));

        foreach ($result['removedCollections'] as $name) {
            $lines[] = "Removed the emptied collection {$name}";
        }

        $total = count($result['videos']);
        $summary = [$total . ($total === 1 ? ' video' : ' videos'), $count['ok'] . ' in place'];
        $summary[] = $apply ? $count['moved'] . ' moved' : $count['move'] . ' to move';

        foreach (['failed' => 'failed', 'ambiguous' => 'unclear', 'missing' => 'missing on Bunny'] as $status => $label) {
            if ($count[$status] > 0) {
                $summary[] = $count[$status] . ' ' . $label;
            }
        }

        $lines[] = implode(', ', $summary) . '.';

        if ($apply === false && $count['move'] > 0) {
            $lines[] = 'Nothing was changed. Run again with --apply to move the videos.';
        }

        return $lines;
    }

    /**
     * All bunny-video files of the site, drafts included, grouped by their Bunny video ID
     * (a duplicated page shares its videos with the original).
     *
     * @return array<string, list<File>>
     */
    private static function filesByVideo(App $kirby): array
    {
        $site = $kirby->site();
        $grouped = [];

        foreach ([$site, ...$site->index(true)->values()] as $parent) {
            foreach ($parent->files() as $file) {
                try {
                    if ($file->type() !== 'video' || $file->template() !== 'bunny-video') {
                        continue;
                    }

                    $videoId = $file->content()->bunnyvideoid()->value();
                } catch (Throwable) {
                    continue;
                }

                if ($videoId) {
                    $grouped[$videoId][] = $file;
                }
            }
        }

        return $grouped;
    }

    /**
     * The collections this file could be uploaded to today: the one a standard upload uses
     * (file blueprint option or the default), and the one of each direct upload area in its
     * parent's blueprint. A stored video does not record which way it came in.
     *
     * When the parent's blueprint switches the standard upload off (every list of its
     * bunny-video files has `create: false`) and has direct upload areas, only theirs count.
     *
     * @return list<string>
     */
    private static function candidates(File $file): array
    {
        $parent = $file->parent();

        try {
            $standard = VideoUploader::collectionName($parent, $file->blueprint()->options()['collection'] ?? null);
        } catch (Throwable) {
            $standard = VideoUploader::collectionName($parent, null);
        }

        try {
            $blueprint = $parent->blueprint()->toArray();
            $direct = [];

            foreach (self::uploadAreas($blueprint) as $area) {
                $option = $area['collection'] ?? null;
                $direct[] = VideoUploader::collectionName($parent, is_string($option) ? $option : null);
            }

            $names = $direct !== [] && self::standardUploadIsOff($blueprint) ? $direct : [$standard, ...$direct];
        } catch (Throwable) {
            // A broken page blueprint leaves the standard upload's collection
            $names = [$standard];
        }

        return array_values(array_unique($names));
    }

    /**
     * True when the blueprint lists the parent's bunny-video files (files section in Kirby 5,
     * filelist field in Kirby 6) and none of these lists, nor a files picker, takes uploads
     * for that template. Without such a list nothing is known, so both ways stay possible.
     */
    private static function standardUploadIsOff(array $blueprint): bool
    {
        $lists = 0;

        foreach (self::definitions($blueprint) as $definition) {
            $type = $definition['type'] ?? null;

            if (in_array($type, ['files', 'filelist'], true) && ($definition['template'] ?? $definition['blueprint'] ?? null) === 'bunny-video') {
                if (($definition['create'] ?? true) !== false) {
                    return false;
                }

                $lists++;
            }

            // A picker field can upload too: `uploads: bunny-video` or `uploads: { template: bunny-video }`
            $uploads = $definition['uploads'] ?? null;

            if ($uploads === 'bunny-video' || (is_array($uploads) && ($uploads['template'] ?? null) === 'bunny-video')) {
                return false;
            }
        }

        return $lists > 0;
    }

    /**
     * Every direct upload area in a blueprint definition: a section in Kirby 5, a field in
     * Kirby 6.
     *
     * @return list<array<string, mixed>>
     */
    private static function uploadAreas(array $blueprint): array
    {
        return array_values(array_filter(
            self::definitions($blueprint),
            fn (array $definition): bool => ($definition['type'] ?? null) === self::UPLOAD_TYPE
        ));
    }

    /**
     * Every section or field definition (an array with a `type`) in a blueprint, wherever
     * it is nested.
     *
     * @return list<array<string, mixed>>
     */
    private static function definitions(array $node): array
    {
        $found = is_string($node['type'] ?? null) ? [$node] : [];

        foreach ($node as $value) {
            if (is_array($value)) {
                $found = [...$found, ...self::definitions($value)];
            }
        }

        return $found;
    }

    /**
     * Records the collection in the Kirby files, where it differs.
     *
     * @param list<File> $files
     */
    private static function store(array $files, ?string $collectionId): void
    {
        foreach ($files as $file) {
            if ($collectionId !== null && $file->content()->bunnycollectionid()->value() !== $collectionId) {
                $file->bunnyPersistField('Bunnycollectionid', $collectionId);
            }
        }
    }

    /**
     * Deletes the collections the sync has emptied. Deleting a collection on Bunny deletes
     * the videos in it, and Bunny's video list lags a few seconds behind a move. So a
     * collection is only deleted when no video was moved into it in this run (the caller
     * leaves those out), its count is zero and its video list is empty. A lagging list still
     * shows the videos that left, which keeps the collection: the harmless direction. The
     * check is repeated a few times, WAIT seconds apart, until the list has caught up.
     *
     * @param list<string> $collectionIds
     * @param callable(int $seconds): void $wait
     * @return list<string> names of the deleted collections
     */
    private static function removeEmpty(BunnyStreamClient $client, array $collectionIds, callable $wait): array
    {
        $removed = [];
        $pending = array_fill_keys($collectionIds, true);

        try {
            for ($attempt = 1; $pending !== [] && $attempt <= self::CHECKS; $attempt++) {
                if ($attempt > 1) {
                    $wait(self::WAIT);
                }

                foreach ($client->listCollections() as $collection) {
                    $id = $collection['guid'];

                    if (isset($pending[$id]) === false) {
                        continue;
                    }

                    if (($collection['videoCount'] ?? 1) !== 0 || ($collection['liveStreamCount'] ?? 0) !== 0) {
                        // Still holds something that is not ours to move
                        unset($pending[$id]);
                    } elseif ($client->listVideos($id) === []) {
                        $client->deleteCollection($id);
                        $removed[] = $collection['name'];
                        unset($pending[$id]);
                    }
                }
            }
        } catch (Throwable) {
            // An empty collection left behind does no harm
        }

        return $removed;
    }
}
