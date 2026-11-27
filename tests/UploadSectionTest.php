<?php

declare(strict_types=1);

namespace KirbyBunny\Stream\Tests;

/**
 * Label and help of the direct upload section follow the Panel language.
 */
class UploadSectionTest extends TestCase
{
    private function section(array $props, string $language): array
    {
        // Kirby caches loaded blueprints per process; each case brings its own
        \Kirby\Cms\Blueprint::$loaded = [];

        $app = $this->app(extensions: [
            'blueprints' => [
                'pages/default' => [
                    'sections' => [
                        'upload' => ['type' => 'bunny-video-upload'] + $props,
                    ],
                ],
            ],
        ]);
        $app->impersonate('kirby');
        $app->setCurrentTranslation($language);

        return $app->page('test')->blueprint()->section('upload')->toArray();
    }

    public function testDefaultLabelIsTranslated(): void
    {
        $this->assertSame('Upload Video', $this->section([], 'en')['label']);
        $this->assertSame('Video hochladen', $this->section([], 'de')['label']);
    }

    public function testLabelAndHelpFromTheBlueprint(): void
    {
        $section = $this->section(['label' => 'Clips', 'help' => 'Up to **10 GB**'], 'de');

        $this->assertSame('Clips', $section['label']);
        // like Kirby's own sections, help is KirbyText
        $this->assertSame('<p>Up to <strong>10 GB</strong></p>', $section['help']);
    }

    public function testLabelAndHelpCanBeGivenPerLanguage(): void
    {
        $props = [
            'label' => ['en' => 'Video upload', 'de' => 'Video-Upload'],
            'help'  => ['en' => 'Up to 10 GB', 'de' => 'Bis zu 10 GB'],
        ];

        $this->assertSame('Video upload', $this->section($props, 'en')['label']);
        $this->assertSame('Video-Upload', $this->section($props, 'de')['label']);
        $this->assertSame('<p>Bis zu 10 GB</p>', $this->section($props, 'de')['help']);
    }

    public function testDefaultHelpIsTranslated(): void
    {
        $this->assertStringStartsWith('<p>Uploads directly to Bunny Stream', $this->section([], 'en')['help']);
        $this->assertStringStartsWith('<p>Lädt direkt zu Bunny Stream hoch', $this->section([], 'de')['help']);
    }

    public function testHelpCanBeSwitchedOff(): void
    {
        $this->assertNull($this->section(['help' => false], 'de')['help']);
    }
}
