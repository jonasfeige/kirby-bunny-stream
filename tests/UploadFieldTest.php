<?php

declare(strict_types=1);

namespace KirbyBunny\Stream\Tests;

use Kirby\Form\Field;
use KirbyBunny\Stream\BunnyVideoUploadField;

class UploadFieldTest extends TestCase
{
    public function testIsRegisteredAsFieldType(): void
    {
        $this->app();

        $this->assertSame(BunnyVideoUploadField::class, Field::$types['bunny-video-upload'] ?? null);
    }

    public function testStoresNoValue(): void
    {
        $app = $this->app();
        $field = new BunnyVideoUploadField(model: $app->page('test'), name: 'upload');

        $this->assertFalse($field->hasValue());
    }

    public function testDefaultPropsOnAPage(): void
    {
        $app = $this->app();
        $props = (new BunnyVideoUploadField(model: $app->page('test'), name: 'upload'))->props();

        $this->assertSame('Upload Video', $props['label']);
        $this->assertSame('video/*', $props['accept']);
        $this->assertNull($props['collection']);
        $this->assertSame('page', $props['parentType']);
        $this->assertSame('test', $props['parentId']);
        $this->assertSame('bunny-stream', $props['apiEndpoint']);
    }

    public function testBlueprintOptionsAndSiteParent(): void
    {
        $app = $this->app(parent: 'site');
        $props = (new BunnyVideoUploadField(
            model: $app->site(),
            name: 'upload',
            label: 'Videos',
            accept: 'video/mp4',
            collection: '{{ site.title }}'
        ))->props();

        $this->assertSame('Videos', $props['label']);
        $this->assertSame('video/mp4', $props['accept']);
        $this->assertSame('{{ site.title }}', $props['collection']);
        $this->assertSame('site', $props['parentType']);
        $this->assertNull($props['parentId']);
    }

    public function testThereIsNoHelpUnlessTheBlueprintSetsOne(): void
    {
        $app = $this->app();
        $props = (new BunnyVideoUploadField(model: $app->page('test'), name: 'upload'))->props();

        $this->assertNull($props['help']);
    }

    public function testHelpFromTheBlueprintIsKirbyText(): void
    {
        $app = $this->app();
        $props = (new BunnyVideoUploadField(model: $app->page('test'), name: 'upload', help: 'Up to **10 GB**'))->props();

        $this->assertSame('<p>Up to <strong>10 GB</strong></p>', (string)$props['help']);
    }

    public function testHelpCanBeSwitchedOff(): void
    {
        $app = $this->app();
        $props = (new BunnyVideoUploadField(model: $app->page('test'), name: 'upload', help: false))->props();

        $this->assertNull($props['help']);
    }

    public function testResolvesFromItsTypeName(): void
    {
        $this->app();

        $this->assertSame(BunnyVideoUploadField::class, Field::resolve('bunny-video-upload'));
    }
}
