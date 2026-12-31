import { Category } from '@prezly/sdk';
import type { Newsroom, Story } from '@prezly/sdk';
import { Locale } from '@prezly/theme-kit-intl';

import { categoryPath } from '../content-delivery';
import { AsyncResolvable } from '../resolvable';
import { getPublicTranslations } from '../stories';

import { build } from './build';
import type {
    AlternateLink,
    AppUrlGenerator,
    ChangeFrequency,
    ChangeFrequencyFn,
    LastModifiedFn,
    Priority,
    PriorityFn,
    SitemapFile,
    SitemapFileEntry,
} from './types';

type SitemapFileEntryWithLocale = SitemapFileEntry & { locale: Locale.Code };

export interface Options {
    baseUrl: string;
    changeFrequency?: ChangeFrequencyFn;
    priority?: PriorityFn;
    lastModified?: LastModifiedFn;
}

type Context = {
    locales: Locale.Code[];
    newsroom: Newsroom;
    stories: Story[];
    categories: Category[];
    generateUrl: AppUrlGenerator;
};

export type AsyncResolvableContext = {
    locales: AsyncResolvable<Context['locales']>;
    newsroom: AsyncResolvable<Context['newsroom']>;
    stories: AsyncResolvable<Context['stories']>;
    categories: AsyncResolvable<Context['categories']>;
    generateUrl: AppUrlGenerator;
};

export async function generate(
    context: AsyncResolvableContext,
    options: Options,
): Promise<SitemapFile> {
    const [newsroom, locales, categories, stories] = await AsyncResolvable.resolve(
        context.newsroom,
        context.locales,
        context.categories,
        context.stories,
    );
    const resolvedContext = {
        newsroom,
        locales,
        categories,
        stories,
        generateUrl: context.generateUrl,
    };
    return build(
        [
            generateHomepageEntries(resolvedContext, options),
            generateStoriesEntries(resolvedContext, options),
            generateCategoriesEntries(resolvedContext, options),
            generateMediaEntries(resolvedContext, options),
        ],
        { baseUrl: options.baseUrl },
    );
}
async function generateHomepageEntries(
    context: Pick<Context, 'locales' | 'generateUrl'>,
    {
        priority = guessPriority,
        changeFrequency = guessChangeFrequency,
        lastModified = guessLastModified,
    }: Pick<Options, 'priority' | 'changeFrequency' | 'lastModified'>,
) {
    const { locales, generateUrl } = context;

    const entries = locales
        .map((localeCode) => ({
            locale: localeCode,
            url: generateUrl('index', { localeCode }),
            priority: priority('index', { localeCode }),
            changeFrequency: changeFrequency('index', { localeCode }),
            lastModified: lastModified('index', { localeCode }),
        }))
        .filter(isNonEmptyUrl);

    return withAlternateLinks(entries);
}

async function generateStoriesEntries(
    context: Pick<Context, 'locales' | 'stories' | 'generateUrl'>,
    {
        priority = guessPriority,
        changeFrequency = guessChangeFrequency,
        lastModified = guessLastModified,
    }: Pick<Options, 'priority' | 'changeFrequency' | 'lastModified'>,
) {
    const { locales, stories, generateUrl } = context;

    return stories
        .filter((story) => locales.includes(story.culture.code))
        .map((story) => {
            const params = { ...story, localeCode: story.culture.code };
            const versions = [story, ...getPublicTranslations(story)]
                .filter(({ culture }) => locales.includes(culture.code))
                .map((version) => ({
                    locale: version.culture.code,
                    url: generateUrl('story', { ...version, localeCode: version.culture.code }),
                }))
                .filter(isNonEmptyUrl);

            return {
                url: generateUrl('story', params),
                priority: priority('story', params),
                changeFrequency: changeFrequency('story', params),
                lastModified: lastModified('story', params),
                alternate: alternateLinks(versions),
            };
        })
        .filter(isNonEmptyUrl);
}

async function generateCategoriesEntries(
    context: Pick<Context, 'locales' | 'categories' | 'generateUrl'>,
    {
        priority = guessPriority,
        changeFrequency = guessChangeFrequency,
        lastModified = guessLastModified,
    }: Pick<Options, 'priority' | 'changeFrequency' | 'lastModified'>,
) {
    const { locales, categories, generateUrl } = context;

    return categories.flatMap((category) => {
        const entries = Category.translations(category)
            .filter(
                ({ locale, public_stories_number }) =>
                    locales.includes(locale) && public_stories_number !== 0,
            )
            .map((translation) => {
                // `path` for routes with nested category URLs (`/category/*path`),
                // `slug` for routes with one segment (`/category/:slug`).
                const params = {
                    ...translation,
                    path: categoryPath(translation),
                    localeCode: translation.locale,
                };

                return {
                    locale: translation.locale,
                    url: generateUrl('category', params),
                    priority: priority('category', params),
                    changeFrequency: changeFrequency('category', params),
                    lastModified: lastModified('category', params),
                };
            })
            .filter(isNonEmptyUrl);

        return withAlternateLinks(entries);
    });
}

async function generateMediaEntries(
    context: Pick<Context, 'newsroom' | 'locales' | 'generateUrl'>,
    {
        priority = guessPriority,
        changeFrequency = guessChangeFrequency,
        lastModified = guessLastModified,
    }: Pick<Options, 'priority' | 'changeFrequency' | 'lastModified'>,
) {
    const { newsroom, locales, generateUrl } = context;

    if (newsroom.public_galleries_number === 0) return [];

    const entries = locales
        .map((localeCode) => ({
            locale: localeCode,
            url: generateUrl('media', { localeCode }),
            priority: priority('media', { localeCode }),
            changeFrequency: changeFrequency('media', { localeCode }),
            lastModified: lastModified('media', { localeCode }),
        }))
        .filter(isNonEmptyUrl);

    return withAlternateLinks(entries);
}

export function guessChangeFrequency(
    routeName: 'index' | 'category' | 'story' | 'media',
): ChangeFrequency {
    if (routeName === 'index') return 'daily';
    return 'weekly';
}

export function guessPriority(routeName: 'index' | 'category' | 'story' | 'media'): Priority {
    if (routeName === 'index') return 0.9;
    if (routeName === 'category') return 0.8;
    return 0.7;
}

export function guessLastModified(
    routeName: 'index' | 'category' | 'story' | 'media',
    params: { localeCode: Locale.Code; updated_at?: string },
): string | Date | undefined {
    if (routeName === 'story') return params.updated_at;
    return undefined;
}

/**
 * Links the given entries to each other. They have to be versions of one page in different languages.
 */
export function withAlternateLinks(entries: SitemapFileEntryWithLocale[]): SitemapFileEntry[] {
    const alternate = alternateLinks(entries);

    return entries.map(({ locale, ...entry }): SitemapFileEntry => ({ ...entry, alternate }));
}

/**
 * Google wants every version of a page to list all of its versions, itself included.
 *
 * @see https://developers.google.com/search/docs/specialty/international/localized-versions
 */
function alternateLinks(versions: { locale: Locale.Code; url: string }[]): AlternateLink[] {
    if (versions.length === 1) return [];

    return versions.map(({ locale, url }) => ({ url, lang: Locale.from(locale).isoCode }));
}

export function isNonEmptyUrl<T extends { url?: string | undefined }>(
    value: T,
): value is T & { url: string } {
    return typeof value.url === 'string';
}
