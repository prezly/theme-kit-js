import type { SitemapFile, SitemapFileEntry } from './types';

interface Options {
    baseUrl: string;
}

export async function build(
    entries: SitemapFileEntry[] | Promise<SitemapFileEntry[]> | Promise<SitemapFileEntry[]>[],
    { baseUrl }: Options,
): Promise<SitemapFile> {
    const resolved = await (Array.isArray(entries)
        ? Promise.all(entries)
        : Promise.resolve(entries));

    return resolved.flat().map((entry) => ({
        ...entry,
        url: toAbsoluteUrl(entry.url, baseUrl),
        alternate: entry.alternate?.map((link) => ({
            ...link,
            url: toAbsoluteUrl(link.url, baseUrl),
        })),
    }));
}

function toAbsoluteUrl(url: string, baseUrl: string): string {
    if (url.startsWith('https://') || url.startsWith('http://') || url.startsWith('//')) {
        return url;
    }
    return `${baseUrl}${url}`;
}
