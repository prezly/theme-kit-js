import { Story } from '@prezly/sdk';
import type { Category, Newsroom, StoryRef } from '@prezly/sdk';
import type { Locale } from '@prezly/theme-kit-intl';

import { type AsyncResolvableContext, generate } from './generate';
import { stringify } from './stringify';

function category(japaneseStories: number): Category {
    return {
        id: 1,
        display_name: 'Contacts',
        display_description: null,
        stories_number: 5 + japaneseStories,
        public_stories_number: 5 + japaneseStories,
        image: null,
        is_featured: false,
        i18n: Object.fromEntries(
            [
                ['en', 'contacts', 3],
                ['fr', 'contacter', 2],
                ['ja_JP', 'contacts-ja', japaneseStories],
            ].map(([code, slug, count]) => [
                code,
                {
                    locale: { code },
                    name: 'Contacts',
                    description: null,
                    slug,
                    public_stories_number: count,
                } as Category.Translation,
            ]),
        ),
    };
}

function sitemap(value: Category, locales: Locale.Code[] = ['en', 'fr', 'ja_JP']) {
    return generate(
        {
            categories: [value],
            locales,
            newsroom: { public_galleries_number: 0 } as Newsroom,
            stories: [],
            generateUrl: (route, params) =>
                route === 'category' && 'slug' in params
                    ? `https://example.com/${params.localeCode}/category/${params.slug}`
                    : undefined,
        },
        { baseUrl: 'https://example.com' },
    );
}

describe('category sitemap entries', () => {
    it('omits empty translations from both URL entries and alternate links', async () => {
        const result = await sitemap(category(0));
        const alternate = [
            { lang: 'en', url: 'https://example.com/en/category/contacts' },
            { lang: 'fr', url: 'https://example.com/fr/category/contacter' },
        ];

        expect(result).toEqual([
            {
                url: 'https://example.com/en/category/contacts',
                priority: 0.8,
                changeFrequency: 'weekly',
                alternate,
            },
            {
                url: 'https://example.com/fr/category/contacter',
                priority: 0.8,
                changeFrequency: 'weekly',
                alternate,
            },
        ]);
        expect(stringify(result)).not.toContain('/ja_JP/category/');
    });

    it('includes a translation once it has a public story', async () => {
        const result = await sitemap(category(1));

        expect(result.map(({ url }) => url)).toContain(
            'https://example.com/ja_JP/category/contacts-ja',
        );
        expect(result[0].alternate).toContainEqual({
            lang: 'ja-JP',
            url: 'https://example.com/ja_JP/category/contacts-ja',
        });
    });

    it('omits missing and disabled translations', async () => {
        const result = await sitemap(category(1), ['en', 'de']);

        expect(result).toEqual([
            {
                url: 'https://example.com/en/category/contacts',
                priority: 0.8,
                changeFrequency: 'weekly',
                alternate: [],
            },
        ]);
    });

    it('omits a category when every enabled translation is empty', async () => {
        expect(await sitemap(category(0), ['ja_JP'])).toEqual([]);
    });
});

describe('language links', () => {
    /** Generates a sitemap and returns the language links of every page in it. */
    async function languageLinks(context: Partial<AsyncResolvableContext>) {
        const result = await generate(
            {
                locales: ['en', 'fr'],
                newsroom: { public_galleries_number: 0 } as Newsroom,
                categories: [],
                stories: [],
                generateUrl(route: string, params: { localeCode: string; slug?: string }) {
                    return ['', params.localeCode, route, params.slug].filter(isDefined).join('/');
                },
                ...context,
            },
            { baseUrl: 'https://example.com' },
        );
        return Object.fromEntries(result.map(({ url, alternate }) => [url, alternate]));
    }

    function isDefined(value: string | undefined) {
        return value !== undefined;
    }

    function translatedCategory(slugs: Record<string, string>) {
        const i18n = Object.entries(slugs).map(([code, slug]) => [
            code,
            { locale: { code }, name: slug, slug, public_stories_number: 1 },
        ]);
        return { i18n: Object.fromEntries(i18n) } as Category;
    }

    function translation(code: string, slug: string, status = Story.Status.PUBLISHED) {
        const visibility = Story.Visibility.PUBLIC;
        return { culture: { code }, slug, status, visibility } as StoryRef;
    }

    function story(ref: StoryRef, translations: StoryRef[] = []) {
        return { ...ref, translations } as Story;
    }

    it('lists every version of a page on each of them, itself included', async () => {
        const home = [
            { lang: 'en', url: 'https://example.com/en/index' },
            { lang: 'fr', url: 'https://example.com/fr/index' },
        ];
        const media = [
            { lang: 'en', url: 'https://example.com/en/media' },
            { lang: 'fr', url: 'https://example.com/fr/media' },
        ];

        expect(
            await languageLinks({ newsroom: { public_galleries_number: 1 } as Newsroom }),
        ).toEqual({
            'https://example.com/en/index': home,
            'https://example.com/fr/index': home,
            'https://example.com/en/media': media,
            'https://example.com/fr/media': media,
        });
    });

    it('links a category to its own translations, not to other categories', async () => {
        const food = [
            { lang: 'en', url: 'https://example.com/en/category/food' },
            { lang: 'fr', url: 'https://example.com/fr/category/cuisine' },
        ];
        const sports = [
            { lang: 'en', url: 'https://example.com/en/category/sports' },
            { lang: 'fr', url: 'https://example.com/fr/category/sport' },
        ];

        expect(
            await languageLinks({
                categories: [
                    translatedCategory({ en: 'food', fr: 'cuisine' }),
                    translatedCategory({ en: 'sports', fr: 'sport' }),
                    translatedCategory({ en: 'games' }),
                ],
            }),
        ).toMatchObject({
            'https://example.com/en/category/food': food,
            'https://example.com/fr/category/cuisine': food,
            'https://example.com/en/category/sports': sports,
            'https://example.com/fr/category/sport': sports,
            'https://example.com/en/category/games': [],
        });
    });

    it('serializes reciprocal, fully qualified category links across domains', async () => {
        const entries = await generate(
            {
                locales: ['en', 'fr'],
                newsroom: { public_galleries_number: 0 } as Newsroom,
                stories: [],
                categories: [
                    translatedCategory({ en: 'studies', fr: 'etudes' }),
                    translatedCategory({ fr: 'produits' }),
                ],
                generateUrl(route, params) {
                    if (route !== 'category' || !('slug' in params)) return undefined;
                    const host = params.localeCode === 'fr' ? '//fr.example.com' : '';
                    return `${host}/category/${params.slug}`;
                },
            },
            { baseUrl: 'https://example.com' },
        );

        const xml = stringify(entries);
        expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
        const en = 'https://example.com/category/studies';
        const fr = 'https://fr.example.com/category/etudes';
        const pages = xml.match(/<url>.*?<\/url>/gs) ?? [];
        expect(xml).toContain('<loc>https://fr.example.com/category/produits</loc>');
        expect(xml.match(/<xhtml:link/g)).toHaveLength(4);
        for (const url of [en, fr]) {
            const page = pages.find((item) => item.includes(`<loc>${url}</loc>`));
            expect(page).toContain(`hreflang="en" href="${en}"`);
            expect(page).toContain(`hreflang="fr" href="${fr}"`);
        }
    });

    it('links a story to its own translations, not to other stories', async () => {
        const english = translation('en', 'hello');
        const french = translation('fr', 'bonjour');

        expect(
            await languageLinks({
                stories: [
                    story(english, [french]),
                    story(french, [english]),
                    story(translation('en', 'goodbye')),
                ],
            }),
        ).toMatchObject({
            'https://example.com/en/story/hello': [
                { lang: 'en', url: 'https://example.com/en/story/hello' },
                { lang: 'fr', url: 'https://example.com/fr/story/bonjour' },
            ],
            'https://example.com/fr/story/bonjour': [
                { lang: 'fr', url: 'https://example.com/fr/story/bonjour' },
                { lang: 'en', url: 'https://example.com/en/story/hello' },
            ],
            'https://example.com/en/story/goodbye': [],
        });
    });

    it('leaves out story translations that visitors cannot open', async () => {
        const draft = translation('fr', 'brouillon', Story.Status.DRAFT);
        const disabledLanguage = translation('de', 'hallo');

        expect(
            await languageLinks({
                locales: ['en', 'fr'],
                stories: [story(translation('en', 'hello'), [draft, disabledLanguage])],
            }),
        ).toMatchObject({ 'https://example.com/en/story/hello': [] });
    });
});
