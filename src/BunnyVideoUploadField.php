<?php

declare(strict_types=1);

namespace KirbyBunny\Stream;

use Kirby\Cms\Site;
use Kirby\Form\Field\DisplayField;
use Kirby\Reflection\Attributes\Prop;
use Kirby\Toolkit\HtmlString;

/**
 * Direct upload field: the browser sends videos straight to Bunny via TUS, so PHP upload
 * limits never apply. Stores nothing itself; a finished upload becomes a regular
 * bunny-video file on the page or site the field sits on.
 *
 * Up to 2.x (Kirby 5) this was a section of the same type name.
 */
class BunnyVideoUploadField extends DisplayField
{
    /**
     * File types the file picker offers
     */
    #[Prop]
    protected string $accept = 'video/*';

    /**
     * Custom Bunny collection: a static name or a Kirby query such as "{{ page.parent.id }}".
     * Passed through unresolved; the init-upload route resolves it.
     */
    #[Prop]
    protected string|null $collection = null;

    public function label(): string
    {
        if ($this->label === null || $this->label === []) {
            return \Kirby\Toolkit\I18n::translate('bunny-stream.upload.label', 'Upload Video');
        }

        return parent::label();
    }

    /**
     * Without a help text in the blueprint the plugin's own explains what happens to the
     * video, in the Panel language. `help: false` shows none.
     */
    public function help(): HtmlString|null
    {
        if ($this->help === null || $this->help === []) {
            return new HtmlString($this->kirby()->kirbytext(
                \Kirby\Toolkit\I18n::translate('bunny-stream.upload.help')
            ));
        }

        return parent::help();
    }

    public function props(): array
    {
        $model = $this->model();
        $isSite = $model instanceof Site;

        return [
            ...parent::props(),
            'parentType'  => $isSite ? 'site' : 'page',
            'parentId'    => $isSite ? null : $model->id(),
            'apiEndpoint' => 'bunny-stream',
        ];
    }
}
