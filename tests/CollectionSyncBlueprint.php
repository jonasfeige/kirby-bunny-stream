<?php

declare(strict_types=1);

namespace KirbyBunny\Stream\Tests;

/**
 * Page blueprint parts with direct upload areas. This file differs between the branches:
 * the upload is a section in Kirby 5 (2.x) and a field in Kirby 6 (main), and so is the list
 * of a page's videos (files section / filelist field).
 */
final class CollectionSyncBlueprint
{
    /**
     * @param array<int, string|null> $collections  one upload area per entry, with that `collection`
     * @param bool|null $listCreate  adds the list of the page's bunny-video files with that
     *                               `create` setting (false: no standard upload); null: no list
     */
    public static function withUploads(array $collections, ?bool $listCreate = null): array
    {
        $sections = [];

        foreach ($collections as $i => $collection) {
            $sections["upload$i"] = ['type' => 'bunny-video-upload', 'collection' => $collection];
        }

        if ($listCreate !== null) {
            $sections['videos'] = ['type' => 'files', 'template' => 'bunny-video'] + ['create' => $listCreate];
        }

        return ['sections' => $sections];
    }
}
