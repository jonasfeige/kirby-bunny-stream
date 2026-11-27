<?php

declare(strict_types=1);

namespace KirbyBunny\Stream\Tests;

/**
 * finalize-upload creates the Kirby file for a finished direct upload. The Panel repeats the
 * request when its answer was lost, so a repeat must not reset a file that already exists.
 */
class FinalizeUploadTest extends TestCase
{
    private function finalize(string $videoId): array
    {
        $app = $this->app(extensions: [
            'request' => [
                'method' => 'POST',
                'body'   => [
                    'videoId'      => $videoId,
                    'collectionId' => 'col',
                    'filename'     => 'clip.mp4',
                    'parentType'   => 'page',
                    'parentId'     => 'test',
                ],
            ],
        ]);
        $app->impersonate('kirby');

        // Call the route's action directly: authentication is Kirby's business, not under test
        foreach ($app->api()->routes() as $route) {
            if ($route['pattern'] === 'bunny-stream/finalize-upload') {
                return $route['action']();
            }
        }

        $this->fail('finalize-upload route is not registered');
    }

    public function testCreatesTheFile(): void
    {
        $result = $this->finalize('new-id');

        $this->assertTrue($result['success']);
        $this->assertSame('BUNNY:new-id', file_get_contents($this->tmp . '/content/test/clip.mp4'));
        $this->assertStringContainsString('Bunnyvideoid: new-id', file_get_contents($this->tmp . '/content/test/clip.mp4.txt'));
    }

    public function testARepeatedFinalizeKeepsWhatTheEditorAddedSince(): void
    {
        $this->finalize('new-id');

        $meta = $this->tmp . '/content/test/clip.mp4.txt';
        file_put_contents($meta, file_get_contents($meta) . "\n\n----\n\nCaption: Written by the editor");

        $result = $this->finalize('new-id');

        $this->assertTrue($result['success']);
        $this->assertStringContainsString('Caption: Written by the editor', file_get_contents($meta));
    }
}
