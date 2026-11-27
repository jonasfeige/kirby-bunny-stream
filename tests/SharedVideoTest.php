<?php

declare(strict_types=1);

namespace KirbyBunny\Stream\Tests;

use Kirby\Cms\App;
use KirbyBunny\Stream\BunnyStreamClient;
use KirbyBunny\Stream\ThumbnailStore;
use KirbyBunny\Stream\VideoReferences;

/**
 * Duplicating a page copies its bunny-video files as they are, so two Kirby files then point at
 * one video on Bunny. Deleting one of them must leave the video (and the other file's stored
 * thumbnail) alone; only the last file takes the video with it.
 */
class SharedVideoTest extends TestCase
{
    /** A client that records deletes instead of calling Bunny */
    private function fakeClient(): BunnyStreamClient
    {
        $client = new class ('k', '1') extends BunnyStreamClient {
            public array $deleted = [];

            public function delete(string $videoId): bool
            {
                $this->deleted[] = $videoId;
                return true;
            }

            public function getCollectionVideoCount(string $collectionId): int
            {
                return 1;
            }
        };

        $instance = new \ReflectionProperty(BunnyStreamClient::class, 'instance');
        $instance->setValue(null, $client);

        return $client;
    }

    private function appWithDuplicate(): App
    {
        $app = $this->app();
        $app->impersonate('kirby');
        $app->page('test')->duplicate('copy', ['files' => true]);

        return $app;
    }

    public function testDeletingADuplicatedPageKeepsTheVideoOnBunny(): void
    {
        $app = $this->appWithDuplicate();
        $client = $this->fakeClient();

        $app->page('copy')->delete(true);

        $this->assertSame([], $client->deleted);
        $this->assertFileExists($this->tmp . '/content/test/video.mp4');
    }

    public function testDeletingTheOriginalKeepsTheVideoForTheDuplicate(): void
    {
        $app = $this->appWithDuplicate();
        $client = $this->fakeClient();

        $app->page('test')->delete(true);

        $this->assertSame([], $client->deleted);
    }

    public function testTheLastFileTakesTheVideoWithIt(): void
    {
        $app = $this->appWithDuplicate();
        $client = $this->fakeClient();

        $app->page('copy')->delete(true);
        $app->page('test')->delete(true);

        $this->assertSame(['abc'], $client->deleted);
    }

    public function testAFileWithoutACopyStillDeletesItsVideo(): void
    {
        $app = $this->app();
        $app->impersonate('kirby');
        $client = $this->fakeClient();

        $this->video($app)->delete();

        $this->assertSame(['abc'], $client->deleted);
    }

    public function testACopyInADraftCounts(): void
    {
        $app = $this->appWithDuplicate();

        // Page::duplicate() creates a draft
        $this->assertTrue($app->page('copy')->isDraft());
        $this->assertTrue(VideoReferences::usedElsewhere($this->video($app), 'abc'));
    }

    public function testAnotherVideoIdDoesNotCount(): void
    {
        $app = $this->appWithDuplicate();

        $this->assertFalse(VideoReferences::usedElsewhere($this->video($app), 'other-id'));
    }

    public function testDeletingTheDuplicateKeepsTheOriginalsStoredThumbnail(): void
    {
        $app = $this->app();
        $app->impersonate('kirby');
        ThumbnailStore::ensure($this->video($app), function (string $url, string $target): bool {
            return copy(__DIR__ . '/fixtures/thumbnail.jpg', $target);
        });

        $app = $this->reboot();
        $app->impersonate('kirby');
        ThumbnailStore::flush();
        $app->page('test')->duplicate('copy', ['files' => true]);
        $this->fakeClient();

        $app->page('copy')->file('video.mp4')->delete();

        $this->assertFileExists($this->tmp . '/content/test/video-thumbnail.jpg');
    }

    public function testTheDuplicateUsesItsOwnCopyOfTheThumbnail(): void
    {
        $app = $this->app();
        $app->impersonate('kirby');
        ThumbnailStore::ensure($this->video($app), function (string $url, string $target): bool {
            return copy(__DIR__ . '/fixtures/thumbnail.jpg', $target);
        });

        $app = $this->reboot();
        $app->impersonate('kirby');
        ThumbnailStore::flush();
        $app->page('test')->duplicate('copy', ['files' => true]);

        $thumb = ThumbnailStore::ensure($app->page('copy')->file('video.mp4'), fn (): bool => false);

        $this->assertNotNull($thumb);
        $this->assertSame('copy', $thumb->parent()->slug());
    }
}
