import { build } from './build';

describe('build', () => {
    it('makes language links absolute, like the page URL', async () => {
        const entries = [
            {
                url: '/about',
                alternate: [
                    { lang: 'en' as const, url: '/about' },
                    { lang: 'fr' as const, url: '/fr/a-propos' },
                ],
            },
        ];

        expect(await build(entries, { baseUrl: 'https://example.com' })).toEqual([
            {
                url: 'https://example.com/about',
                alternate: [
                    { lang: 'en', url: 'https://example.com/about' },
                    { lang: 'fr', url: 'https://example.com/fr/a-propos' },
                ],
            },
        ]);
    });

    it.each(['https://other.com/fr', 'http://other.com/fr', '//other.com/fr'])(
        'keeps %s, which already has a host',
        async (url) => {
            const entry = { url, alternate: [{ lang: 'fr' as const, url }] };

            expect(await build([entry], { baseUrl: 'https://example.com' })).toEqual([entry]);
        },
    );
});
