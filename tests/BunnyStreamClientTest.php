<?php

declare(strict_types=1);

namespace KirbyBunny\Stream\Tests;

use Composer\InstalledVersions;
use GuzzleHttp\Client;
use KirbyBunny\Stream\BunnyStreamClient;

/**
 * The client's requests over real HTTP, against a stand-in API on localhost
 * (tests/fixtures/bunny-api.php). The client is the one the plugin builds itself, pointed at
 * the stand-in, so the suite covers its options, headers, bodies and error handling with
 * whichever Guzzle major is installed (7 and 8 are both allowed).
 */
class BunnyStreamClientTest extends TestCase
{
    /** @var resource|null */
    private static $server = null;
    private static string $baseUri = '';
    private static string $log = '';

    public static function setUpBeforeClass(): void
    {
        // Ask the system for a free port
        $socket = stream_socket_server('tcp://127.0.0.1:0');
        $address = stream_socket_get_name($socket, false);
        fclose($socket);

        self::$log = tempnam(sys_get_temp_dir(), 'bunny-api-');
        self::$baseUri = "http://{$address}/";
        self::$server = proc_open(
            [PHP_BINARY, '-S', $address, __DIR__ . '/fixtures/bunny-api.php'],
            [['file', '/dev/null', 'r'], ['file', '/dev/null', 'w'], ['file', '/dev/null', 'w']],
            $pipes,
            null,
            ['BUNNY_TEST_LOG' => self::$log] + getenv()
        );

        for ($try = 0; $try < 100; $try++) {
            if ($connection = @stream_socket_client("tcp://{$address}", timeout: 0.1)) {
                fclose($connection);
                return;
            }
            usleep(50_000);
        }

        self::fail('The stand-in Bunny API did not start');
    }

    public static function tearDownAfterClass(): void
    {
        if (self::$server !== null) {
            proc_terminate(self::$server);
            proc_close(self::$server);
            self::$server = null;
        }
        @unlink(self::$log);
    }

    protected function setUp(): void
    {
        parent::setUp();
        file_put_contents(self::$log, '');
    }

    /**
     * The plugin's own client, with only the address changed.
     */
    private function client(): BunnyStreamClient
    {
        $http = new \ReflectionProperty(BunnyStreamClient::class, 'http');
        $config = $http->getValue(new BunnyStreamClient('secret-key', '42'))->getConfig();

        return new BunnyStreamClient('secret-key', '42', new Client(['base_uri' => self::$baseUri] + $config));
    }

    /**
     * @return list<array> the requests the stand-in API received, oldest first
     */
    private function requests(): array
    {
        return array_map(
            fn (string $line) => json_decode($line, true, flags: JSON_THROW_ON_ERROR),
            file(self::$log, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES)
        );
    }

    public function testTheInstalledGuzzleIsASupportedMajor(): void
    {
        $this->assertContains((int)InstalledVersions::getVersion('guzzlehttp/guzzle'), [7, 8]);
    }

    public function testAVideoIsCreatedWithAJsonBodyAndTheAccessKey(): void
    {
        $this->app(['thumbnailTime' => '1500']);

        $video = $this->client()->createVideo('clip.mp4', 'col-1');

        $this->assertSame('vid-1', $video['guid']);
        [$request] = $this->requests();
        $this->assertSame('POST', $request['method']);
        $this->assertSame('/library/42/videos', $request['path']);
        $this->assertSame('secret-key', $request['headers']['accesskey']);
        $this->assertSame('application/json', $request['headers']['content-type']);
        $this->assertSame(
            ['title' => 'clip.mp4', 'collectionId' => 'col-1', 'thumbnailTime' => 1500],
            json_decode($request['body'], true)
        );
    }

    public function testAVideoFileIsStreamedToBunnyByteForByte(): void
    {
        // Larger than the megabyte from which Guzzle announces the body with `Expect: 100-continue`
        $file = tempnam(sys_get_temp_dir(), 'bunny-video-');
        file_put_contents($file, random_bytes(1_500_000));

        try {
            $this->client()->uploadVideoContent('vid-1', $file);

            [$request] = $this->requests();
            $this->assertSame('PUT', $request['method']);
            $this->assertSame('/library/42/videos/vid-1', $request['path']);
            $this->assertSame('application/octet-stream', $request['headers']['content-type']);
            $this->assertSame('secret-key', $request['headers']['accesskey']);
            $this->assertSame('1500000', $request['headers']['content-length']);
            $this->assertArrayNotHasKey('transfer-encoding', $request['headers']);
            $this->assertSame(1_500_000, $request['length']);
            $this->assertSame(sha1_file($file), $request['sha1']);
        } finally {
            unlink($file);
        }
    }

    public function testTheStandardUploadReplacesAVideoOfTheSameNameThenCreatesAndSends(): void
    {
        $this->app();
        $file = tempnam(sys_get_temp_dir(), 'bunny-video-');
        file_put_contents($file, 'video bytes');

        try {
            $video = $this->client()->upload($file, 'clip.mp4', 'col-1');
        } finally {
            unlink($file);
        }

        $this->assertSame('vid-1', $video['guid']);
        $requests = $this->requests();
        $this->assertSame(
            ['GET /library/42/videos', 'DELETE /library/42/videos/old-1', 'POST /library/42/videos', 'PUT /library/42/videos/vid-1'],
            array_map(fn (array $request) => $request['method'] . ' ' . $request['path'], $requests)
        );
        $this->assertSame(['itemsPerPage' => '1000', 'collection' => 'col-1'], $requests[0]['query']);
        $this->assertSame(0, $requests[1]['length']);
        $this->assertSame('video bytes', $requests[3]['body']);
    }

    public function testListsSendTheirPagingAsQuery(): void
    {
        $videos = $this->client()->listVideos('col-1');

        $this->assertSame('old-1', $videos[0]['guid']);
        [$request] = $this->requests();
        $this->assertSame(['collection' => 'col-1', 'page' => '1', 'itemsPerPage' => '1000'], $request['query']);
    }

    public function testACollectionIsFoundOrCreated(): void
    {
        $client = $this->client();

        $this->assertSame('col-1', $client->getOrCreateCollection('existing'));
        $this->assertSame('vid-1', $client->getOrCreateCollection('new one'));
        $this->assertSame(2, $client->getCollectionVideoCount('col-1'));
        $this->assertTrue($client->deleteCollection('col-1'));

        $requests = $this->requests();
        $this->assertSame(['name' => 'new one'], json_decode($requests[2]['body'], true));
        $this->assertSame('DELETE', $requests[4]['method']);
    }

    public function testVideoMetadataIsReadAndUpdated(): void
    {
        $client = $this->client();

        $this->assertSame('vid-1', $client->getVideo('vid-1')['guid']);
        $this->assertTrue($client->updateVideo('vid-1', ['collectionId' => 'col-2'])['success']);

        $requests = $this->requests();
        $this->assertSame('GET', $requests[0]['method']);
        $this->assertSame(['collectionId' => 'col-2'], json_decode($requests[1]['body'], true));
    }

    public function testAnErrorStatusBecomesThePluginsException(): void
    {
        try {
            $this->client()->getVideo('missing');
            $this->fail('A 404 has to throw');
        } catch (\Exception $e) {
            $this->assertSame(\Exception::class, $e::class);
            $this->assertStringStartsWith('Failed to get video from Bunny: ', $e->getMessage());
            $this->assertStringContainsString('404 Not Found', $e->getMessage());
        }
    }

    public function testAnUnreachableApiBecomesThePluginsException(): void
    {
        // The port of a socket that was just closed: nothing listens there
        $socket = stream_socket_server('tcp://127.0.0.1:0');
        $address = stream_socket_get_name($socket, false);
        fclose($socket);
        $client = new BunnyStreamClient('k', '1', new Client(['base_uri' => "http://{$address}/"]));

        $this->expectException(\Exception::class);
        $this->expectExceptionMessage('Failed to delete video from Bunny: ');

        $client->delete('vid-1');
    }

    public function testAFailedDuplicateCheckLetsTheUploadProceed(): void
    {
        $this->app();

        $this->assertNull($this->client()->findVideoByTitle('clip.mp4', 'missing'));
    }
}
