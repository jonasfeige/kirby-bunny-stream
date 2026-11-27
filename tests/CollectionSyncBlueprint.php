<?php

declare(strict_types=1);

namespace KirbyBunny\Stream\Tests;

/**
 * Page blueprint parts with direct upload areas. This file differs between the branches:
 * the upload is a section in Kirby 5 (2.x) and a field in Kirby 6 (main).
 */
final class CollectionSyncBlueprint
{
    /**
     * @param array<int, string|null> $collections  one upload area per entry, with that `collection`
     */
    public static function withUploads(array $collections): array
    {
        $sections = [];

        foreach ($collections as $i => $collection) {
            $sections["upload$i"] = ['type' => 'bunny-video-upload', 'collection' => $collection];
        }

        return ['sections' => $sections];
    }
}
