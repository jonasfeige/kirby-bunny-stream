<?php

declare(strict_types=1);

use Kirby\Toolkit\I18n;

return [
    'props' => [
        // Like Kirby's own sections, label and help take a plain text, a translation key or
        // one text per language (`help: { en: ..., de: ... }`), shown in the Panel language
        'label' => function ($label = null) {
            return $label === null
                ? I18n::translate('bunny-stream.upload.label', 'Upload Video')
                : I18n::translate($label, $label);
        },
        // Without a help text the plugin's own explains what happens to the video;
        // `help: false` shows none
        'help' => function ($help = null) {
            if ($help === false) {
                return null;
            }

            return $help === null
                ? I18n::translate('bunny-stream.upload.help')
                : I18n::translate($help, $help);
        },
        'accept' => function ($accept = 'video/*') {
            return $accept;
        },
        'max' => function ($max = null) {
            return $max;
        },
        // Custom collection path (static string or Kirby query)
        // Examples: "my-collection", "{{ page.parent.id }}"
        'collection' => function ($collection = null) {
            return $collection;
        },
    ],
    'computed' => [
        // KirbyText, like the help of Kirby's own sections
        'help' => function () {
            if (!$this->help) {
                return null;
            }

            return $this->kirby()->kirbytext($this->model()->toSafeString($this->help));
        },
        'parentType' => function () {
            $parent = $this->model();
            if ($parent instanceof \Kirby\Cms\Site) {
                return 'site';
            }
            return 'page';
        },
        'parentId' => function () {
            $parent = $this->model();
            if ($parent instanceof \Kirby\Cms\Site) {
                return null;
            }
            return $parent->id();
        },
        'apiEndpoint' => function () {
            return 'bunny-stream';
        },
    ],
];
