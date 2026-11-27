<?php

declare(strict_types=1);

namespace KirbyBunny\Stream;

use Kirby\Cms\File;
use Throwable;

/**
 * Several Kirby files can point at one video on Bunny: duplicating a page copies its
 * bunny-video files as they are, video ID included. Before a video is deleted on Bunny, this
 * tells whether another file still uses it.
 */
final class VideoReferences
{
    /**
     * True when a file other than $file, anywhere in the site (drafts included), holds
     * $videoId. Reads the content of every video file, so only call it right before a delete.
     */
    public static function usedElsewhere(File $file, string $videoId): bool
    {
        $site = $file->kirby()->site();
        $parents = [$site, ...$site->index(true)->values()];

        foreach ($parents as $parent) {
            foreach ($parent->files() as $other) {
                try {
                    // type() comes from the extension: cheap, and skips images and documents
                    // before any content file is read
                    if ($other->type() !== 'video' || $other->id() === $file->id()) {
                        continue;
                    }

                    // Collections can be outdated while a page tree is being deleted
                    if ($other->exists() === false) {
                        continue;
                    }

                    if ($other->content()->bunnyvideoid()->value() === $videoId) {
                        return true;
                    }
                } catch (Throwable) {
                    continue;
                }
            }
        }

        return false;
    }
}
