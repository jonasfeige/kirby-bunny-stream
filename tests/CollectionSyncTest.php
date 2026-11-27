<?php

declare(strict_types=1);

namespace KirbyBunny\Stream\Tests;

use GuzzleHttp\Client;
use GuzzleHttp\Handler\MockHandler;
use GuzzleHttp\HandlerStack;
use GuzzleHttp\Psr7\Response;
use Kirby\Cms\App;
use KirbyBunny\Stream\BunnyStreamClient;
use KirbyBunny\Stream\CollectionSync;

/**
 * The sync puts every video into the collection the current rules give it, after pages were
 * renamed, moved or duplicated. Without `apply` it only reports.
 */
class CollectionSyncTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        // Kirby caches loaded blueprints per process; each test brings its own
        \Kirby\Cms\Blueprint::$loaded = [];
    }

    protected function tearDown(): void
    {
        \Kirby\Cms\Blueprint::$loaded = [];

        parent::tearDown();
    }

    /**
     * A client over an in-memory library.
     *
     * @param array<string, string> $collections  collection id => name
     * @param array<string, string|null> $videos  video id => collection id
     */
    private function library(array $collections, array $videos): BunnyStreamClient
    {
        $client = new class ('k', '1') extends BunnyStreamClient {
            public array $collections = [];
            public array $videos = [];
            public array $calls = [];
            /** Bunny's lists lag behind changes for a moment: report every collection as empty */
            public bool $staleCounts = false;
            /** How many reads of a collection's video list still show the videos that left */
            public int $lateListReads = 0;
            public array $left = [];

            public function listCollections(): array
            {
                $items = [];
                foreach ($this->collections as $id => $name) {
                    $items[] = [
                        'guid'       => $id,
                        'name'       => $name,
                        'videoCount' => $this->staleCounts ? 0 : count(array_keys($this->videos, $id, true)),
                    ];
                }
                return $items;
            }

            public function listVideos(?string $collectionId = null): array
            {
                $items = [];
                if ($collectionId !== null && $this->lateListReads > 0) {
                    $this->lateListReads--;
                    foreach ($this->left[$collectionId] ?? [] as $id) {
                        $items[] = ['guid' => $id, 'collectionId' => $collectionId];
                    }
                }
                foreach ($this->videos as $id => $inCollection) {
                    if ($collectionId === null || $inCollection === $collectionId) {
                        $items[] = ['guid' => $id, 'collectionId' => $inCollection];
                    }
                }
                return $items;
            }

            public function getOrCreateCollection(string $name): string
            {
                $id = array_search($name, $this->collections, true);
                if ($id === false) {
                    $id = 'new-' . count($this->collections);
                    $this->collections[$id] = $name;
                    $this->calls[] = "create:$name";
                }
                return (string)$id;
            }

            public function updateVideo(string $videoId, array $data): array
            {
                $this->left[$this->videos[$videoId]][] = $videoId;
                $this->videos[$videoId] = $data['collectionId'];
                $this->calls[] = "move:$videoId:" . $data['collectionId'];
                return [];
            }

            public function deleteCollection(string $collectionId): bool
            {
                unset($this->collections[$collectionId]);
                $this->calls[] = "deleteCollection:$collectionId";
                return true;
            }
        };

        $client->collections = $collections;
        $client->videos = $videos;

        $instance = new \ReflectionProperty(BunnyStreamClient::class, 'instance');
        $instance->setValue(null, $client);

        return $client;
    }

    private function entry(array $result, string $videoId = 'abc'): array
    {
        foreach ($result['videos'] as $entry) {
            if ($entry['videoId'] === $videoId) {
                return $entry;
            }
        }

        $this->fail("No entry for video $videoId");
    }

    public function testAVideoInItsPagesCollectionIsLeftAlone(): void
    {
        $app = $this->app();
        $client = $this->library(['c1' => 'test'], ['abc' => 'c1']);

        $result = CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null);

        $this->assertSame('ok', $this->entry($result)['status']);
        $this->assertSame([], $client->calls);
    }

    public function testAVideoLeftBehindByARenamedPageIsMoved(): void
    {
        $app = $this->app();
        $client = $this->library(['c1' => 'old-name'], ['abc' => 'c1']);

        $result = CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null);

        $entry = $this->entry($result);
        $this->assertSame('moved', $entry['status']);
        $this->assertSame('old-name', $entry['from']);
        $this->assertSame('test', $entry['to']);
        $this->assertSame(['create:test', 'move:abc:new-1', 'deleteCollection:c1'], $client->calls);
        $this->assertStringContainsString(
            'Bunnycollectionid: new-1',
            file_get_contents($this->tmp . '/content/test/video.mp4.txt')
        );
    }

    public function testWithoutApplyNothingIsChanged(): void
    {
        $app = $this->app();
        $client = $this->library(['c1' => 'old-name'], ['abc' => 'c1']);

        $result = CollectionSync::run($app);

        $entry = $this->entry($result);
        $this->assertSame('move', $entry['status']);
        $this->assertSame('test', $entry['to']);
        $this->assertSame([], $client->calls);
        $this->assertStringNotContainsString(
            'Bunnycollectionid',
            file_get_contents($this->tmp . '/content/test/video.mp4.txt')
        );
    }

    public function testASourceCollectionThatStillHoldsVideosIsKept(): void
    {
        $app = $this->app();
        $client = $this->library(['c1' => 'old-name'], ['abc' => 'c1', 'foreign' => 'c1']);

        CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null);

        $this->assertArrayHasKey('c1', $client->collections);
    }

    public function testACollectionThatVideosWereMovedIntoIsNeverRemoved(): void
    {
        // Two pages whose videos sit in each other's collections; Bunny's counts lag behind
        // the moves and still say 0 for both
        $this->app();
        \Kirby\Filesystem\Dir::make($this->tmp . '/content/other');
        file_put_contents($this->tmp . '/content/other/other.txt', "Title: Other\n");
        file_put_contents($this->tmp . '/content/other/clip.mp4', 'x');
        file_put_contents($this->tmp . '/content/other/clip.mp4.txt', "Template: bunny-video\n\n----\n\nBunnyvideoid: def\n");
        $app = $this->reboot();
        $client = $this->library(['c1' => 'test', 'c2' => 'other'], ['abc' => 'c2', 'def' => 'c1']);
        $client->staleCounts = true;

        $result = CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null);

        $this->assertSame(['c1' => 'test', 'c2' => 'other'], $client->collections);
        $this->assertSame([], $result['removedCollections']);
    }

    public function testACollectionIsOnlyRemovedWhenItsVideoListIsEmptyToo(): void
    {
        // The count says 0, but a video nobody moved is still listed in the collection
        $app = $this->app();
        $client = $this->library(['c1' => 'old-name'], ['abc' => 'c1', 'foreign' => 'c1']);
        $client->staleCounts = true;

        CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null);

        $this->assertArrayHasKey('c1', $client->collections);
    }

    public function testRemovingAnEmptiedCollectionWaitsForBunnysListToCatchUp(): void
    {
        $app = $this->app();
        $client = $this->library(['c1' => 'old-name'], ['abc' => 'c1']);
        $client->lateListReads = 2;
        $waits = [];

        $result = CollectionSync::run($app, apply: true, wait: function (int $seconds) use (&$waits): void {
            $waits[] = $seconds;
        });

        $this->assertSame(['old-name'], $result['removedCollections']);
        $this->assertCount(2, $waits);
    }

    public function testACollectionWhoseListNeverEmptiesIsKept(): void
    {
        $app = $this->app();
        $client = $this->library(['c1' => 'old-name'], ['abc' => 'c1']);
        $client->lateListReads = 100;

        $result = CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null);

        $this->assertSame([], $result['removedCollections']);
        $this->assertArrayHasKey('c1', $client->collections);
    }

    public function testAVideoThatIsGoneOnBunnyIsReported(): void
    {
        $app = $this->app();
        $client = $this->library(['c1' => 'test'], []);

        $result = CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null);

        $entry = $this->entry($result);
        $this->assertSame('missing', $entry['status']);
        $this->assertSame(['test/video.mp4'], $entry['files']);
        $this->assertSame([], $client->calls);
    }

    public function testTheFileBlueprintsCollectionOptionIsUsed(): void
    {
        // A site blueprint, as a project would have it (it replaces the plugin's own)
        \Kirby\Filesystem\Dir::make($this->tmp . '/site/blueprints/files');
        file_put_contents(
            $this->tmp . '/site/blueprints/files/bunny-video.yml',
            "title: Video\noptions:\n  collection: All Videos\n"
        );
        $app = $this->app();
        $this->library(['c1' => 'test'], ['abc' => 'c1']);

        $entry = $this->entry(CollectionSync::run($app));

        $this->assertSame('move', $entry['status']);
        $this->assertSame('all-videos', $entry['to']);
    }

    public function testTheCollectionPrefixIsUsed(): void
    {
        $app = $this->app(options: ['collectionPrefix' => 'My Site']);
        $this->library(['c1' => 'test'], ['abc' => 'c1']);

        $this->assertSame('my-site/test', $this->entry(CollectionSync::run($app))['to']);
    }

    private function pageBlueprint(array $uploads, ?bool $listCreate = null): array
    {
        return [
            'blueprints' => [
                'pages/test' => ['title' => 'Test'] + CollectionSyncBlueprint::withUploads($uploads, $listCreate),
            ],
        ];
    }

    public function testAVideoInTheUploadAreasCollectionIsLeftAlone(): void
    {
        $app = $this->app(extensions: $this->pageBlueprint(['shared']));
        $this->library(['c1' => 'shared'], ['abc' => 'c1']);

        $this->assertSame('ok', $this->entry(CollectionSync::run($app))['status']);
    }

    public function testAVideoThatCouldBelongToSeveralCollectionsIsNotMoved(): void
    {
        $app = $this->app(extensions: $this->pageBlueprint(['shared']));
        $client = $this->library(['c1' => 'elsewhere'], ['abc' => 'c1']);

        $entry = $this->entry(CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null));

        // The standard upload would use "test", the upload area "shared"
        $this->assertSame('ambiguous', $entry['status']);
        $this->assertEqualsCanonicalizing(['test', 'shared'], $entry['candidates']);
        $this->assertSame([], $client->calls);
    }

    public function testWithTheStandardUploadSwitchedOffOnlyTheUploadAreasCollectionCounts(): void
    {
        $app = $this->app(extensions: $this->pageBlueprint(['shared'], listCreate: false));
        $this->library(['c1' => 'elsewhere'], ['abc' => 'c1']);

        $entry = $this->entry(CollectionSync::run($app));

        $this->assertSame('move', $entry['status']);
        $this->assertSame('shared', $entry['to']);
    }

    public function testWithTheStandardUploadSwitchedOffAVideoInThePagesOwnCollectionIsMoved(): void
    {
        $app = $this->app(extensions: $this->pageBlueprint(['shared'], listCreate: false));
        $this->library(['c1' => 'test'], ['abc' => 'c1']);

        $entry = $this->entry(CollectionSync::run($app));

        $this->assertSame('move', $entry['status']);
        $this->assertSame('shared', $entry['to']);
    }

    public function testWithTheStandardUploadOnBothCollectionsStayPossible(): void
    {
        $app = $this->app(extensions: $this->pageBlueprint(['shared'], listCreate: true));
        $this->library(['c1' => 'elsewhere'], ['abc' => 'c1']);

        $this->assertSame('ambiguous', $this->entry(CollectionSync::run($app))['status']);
    }

    public function testTwoUploadAreasWithDifferentCollectionsStayUnclear(): void
    {
        $app = $this->app(extensions: $this->pageBlueprint(['shared', 'other'], listCreate: false));
        $this->library(['c1' => 'elsewhere'], ['abc' => 'c1']);

        $entry = $this->entry(CollectionSync::run($app));

        $this->assertSame('ambiguous', $entry['status']);
        $this->assertEqualsCanonicalizing(['shared', 'other'], $entry['candidates']);
    }

    public function testAVideoSharedByADuplicatedPageIsListedOnceAndStaysWithEitherPage(): void
    {
        $app = $this->app();
        $app->impersonate('kirby');
        $app->page('test')->duplicate('copy', ['files' => true]);
        $client = $this->library(['c1' => 'test'], ['abc' => 'c1']);

        $result = CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null);

        $this->assertCount(1, $result['videos']);
        $this->assertSame('ok', $this->entry($result)['status']);
        $this->assertEqualsCanonicalizing(['test/video.mp4', 'copy/video.mp4'], $this->entry($result)['files']);
        $this->assertSame([], $client->calls);
    }

    public function testAnOutdatedStoredCollectionIdIsCorrected(): void
    {
        $app = $this->app();
        $this->video($app)->bunnyPersistField('Bunnycollectionid', 'stale');
        $this->library(['c1' => 'test'], ['abc' => 'c1']);

        CollectionSync::run($this->reboot(), apply: true, wait: fn (int $seconds) => null);

        $this->assertStringContainsString(
            'Bunnycollectionid: c1',
            file_get_contents($this->tmp . '/content/test/video.mp4.txt')
        );
    }

    public function testOneFailedMoveDoesNotStopTheOthers(): void
    {
        $app = $this->app();
        file_put_contents($this->tmp . '/content/test/second.mp4', 'x');
        file_put_contents($this->tmp . '/content/test/second.mp4.txt', "Template: bunny-video\n\n----\n\nBunnyvideoid: def\n");
        $app = $this->reboot();

        $client = new class ('k', '1') extends BunnyStreamClient {
            public array $moved = [];
            public function listCollections(): array
            {
                return [['guid' => 'c1', 'name' => 'old-name', 'videoCount' => 2], ['guid' => 'c2', 'name' => 'test', 'videoCount' => 0]];
            }
            public function listVideos(?string $collectionId = null): array
            {
                return [['guid' => 'abc', 'collectionId' => 'c1'], ['guid' => 'def', 'collectionId' => 'c1']];
            }
            public function getOrCreateCollection(string $name): string
            {
                return 'c2';
            }
            public function updateVideo(string $videoId, array $data): array
            {
                if ($videoId === 'abc') {
                    throw new \Exception('Bunny said no');
                }
                $this->moved[] = $videoId;
                return [];
            }
        };
        (new \ReflectionProperty(BunnyStreamClient::class, 'instance'))->setValue(null, $client);

        $result = CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null);

        $this->assertSame('failed', $this->entry($result, 'abc')['status']);
        $this->assertSame('Bunny said no', $this->entry($result, 'abc')['error']);
        $this->assertSame('moved', $this->entry($result, 'def')['status']);
        $this->assertSame(['def'], $client->moved);
    }

    public function testTheReportNamesWhatWouldMoveAndThatNothingChanged(): void
    {
        $app = $this->app();
        $this->library(['c1' => 'old-name'], ['abc' => 'c1']);

        $lines = CollectionSync::report(CollectionSync::run($app), apply: false);

        $this->assertSame([
            'Would move  test/video.mp4: old-name -> test',
            '1 video, 0 in place, 1 to move.',
            'Nothing was changed. Run again with --apply to move the videos.',
        ], $lines);
    }

    public function testTheReportAfterApplying(): void
    {
        $app = $this->app();
        $this->library(['c1' => 'old-name'], ['abc' => 'c1']);

        $lines = CollectionSync::report(CollectionSync::run($app, apply: true, wait: fn (int $seconds) => null), apply: true);

        $this->assertSame([
            'Moved       test/video.mp4: old-name -> test',
            'Removed the emptied collection old-name',
            '1 video, 0 in place, 1 moved.',
        ], $lines);
    }

    public function testTheReportNamesMissingVideos(): void
    {
        $app = $this->app();
        $this->library([], []);

        $lines = CollectionSync::report(CollectionSync::run($app), apply: false);

        $this->assertSame([
            'Missing     test/video.mp4: video abc no longer exists on Bunny',
            '1 video, 0 in place, 0 to move, 1 missing on Bunny.',
        ], $lines);
    }

    public function testTheCollectionListIsReadPageByPage(): void
    {
        $page = fn (int $from, int $count, int $total) => new Response(200, [], json_encode([
            'totalItems' => $total,
            'items'      => array_map(fn ($i) => ['guid' => "c$i", 'name' => "name-$i"], range($from, $from + $count - 1)),
        ]));
        $mock = new MockHandler([$page(1, 1000, 1001), $page(1001, 1, 1001)]);
        $client = new BunnyStreamClient('k', '1', new Client(['handler' => HandlerStack::create($mock)]));

        $collections = $client->listCollections();

        $this->assertCount(1001, $collections);
        $this->assertSame('name-1001', $collections[1000]['name']);
        $this->assertStringContainsString('page=2', (string)$mock->getLastRequest()->getUri());
    }

    public function testACollectionBeyondTheFirstPageIsFoundNotCreatedAgain(): void
    {
        $items = array_map(fn ($i) => ['guid' => "c$i", 'name' => "name-$i"], range(1, 1000));
        $mock = new MockHandler([
            new Response(200, [], json_encode(['totalItems' => 1001, 'items' => $items])),
            new Response(200, [], json_encode(['totalItems' => 1001, 'items' => [['guid' => 'late', 'name' => 'wanted']]])),
        ]);
        $client = new BunnyStreamClient('k', '1', new Client(['handler' => HandlerStack::create($mock)]));

        $this->assertSame('late', $client->getOrCreateCollection('wanted'));
        $this->assertSame(0, $mock->count());
    }
}
