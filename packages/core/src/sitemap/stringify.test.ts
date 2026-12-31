import { stringify } from './stringify';

const XHTML = 'http://www.w3.org/1999/xhtml';

describe('stringify', () => {
    it('declares the XHTML namespace that search engines expect for language links', () => {
        const xml = stringify([]);

        expect(xml).toContain(`xmlns:xhtml="${XHTML}"`);
        expect(xml).toContain(`${XHTML} http://www.w3.org/2002/08/xhtml/xhtml1-strict.xsd`);
        expect(xml).not.toContain('xhtml11_schema.html');
    });
});
