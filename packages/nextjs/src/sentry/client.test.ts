import type { Event, StackFrame } from '@sentry/nextjs';

import { buildSentryClientConfig } from './client';
import { buildSentryServerConfig } from './server';

type Config = NonNullable<ReturnType<typeof buildSentryClientConfig>>;

const DSN = 'https://public@sentry.example.com/1';

// The Sentry SDK wraps event listeners. This is the frame of that wrapper in the theme bundle.
const SENTRY_WRAPPER: StackFrame = {
    filename: 'app:///_next/static/chunks/6089-1f94d7221b3a09f0.js',
    function: 'n',
    lineno: 2,
    colno: 5815,
    in_app: true,
};

const THEME_CODE: StackFrame = {
    filename: 'app:///_next/static/chunks/app/page-abc.js',
    function: 's',
    lineno: 1,
    colno: 500,
    in_app: true,
};

// How the Sentry SDK reports a Chrome built-in function: `<anonymous>`, without a line number.
function builtIn(name: string): StackFrame {
    return { filename: '<anonymous>', function: name, in_app: true };
}

function addedScript(colno: number): StackFrame {
    return { filename: '<anonymous>', function: 'n', lineno: 1, colno, in_app: true };
}

// The OneTrust script, as the Sentry SDK reports it after it replaces `https://cdn.cookielaw.org` with `app://`.
function oneTrust(version: string, colno: number): StackFrame {
    return {
        filename: `app:///scripttemplates/${version}/otBannerSdk.js`,
        lineno: 7,
        colno,
        in_app: true,
    };
}

const EVENT_TARGET_OF_UNDEFINED = "Cannot read properties of undefined (reading 'target')";

const PAGE_URL = 'app:///en/lounge-story';

// An inline script in the HTML of the page. The Sentry SDK reports it with the URL of the page.
function inlineScript(lineno: number, colno: number, name?: string): StackFrame {
    return { filename: PAGE_URL, function: name, lineno, colno, in_app: true };
}

const PARENT_NODE_OF_NULL = "Cannot read properties of null (reading 'parentNode')";

function error(message: string, frames?: StackFrame[], type = 'TypeError'): Event {
    return {
        exception: {
            values: [
                {
                    type,
                    value: message,
                    stacktrace: frames ? { frames } : undefined,
                },
            ],
        },
    };
}

function send(config: Config, event: Event) {
    const { beforeSend } = config;
    if (!beforeSend) {
        throw new Error('The Sentry config has no `beforeSend`.');
    }
    return beforeSend(event as Parameters<typeof beforeSend>[0], {});
}

describe('buildSentryClientConfig', () => {
    const config = buildSentryClientConfig(DSN, 'bea-next') as Config;

    // Frames from real events in Sentry issue THEMES-NEXTJS-AC3 (DEV-25076).
    it.each([
        ['Samsung Internet on a TV', 'n.data.split is not a function', addedScript(27765)],
        ['Seznam', "Cannot read properties of null (reading 'touches')", addedScript(879)],
        ['Baidu', 'window.android.onLoad is not a function', addedScript(976)],
    ])('drops errors thrown by a script that %s added to the page', (_browser, message, frame) => {
        expect(send(config, error(message, [SENTRY_WRAPPER, frame]))).toBeNull();
    });

    it('drops errors that an added script throws inside a built-in function', () => {
        const event = error('Unexpected token', [
            SENTRY_WRAPPER,
            addedScript(200),
            builtIn('JSON.parse'),
        ]);

        expect(send(config, event)).toBeNull();
    });

    it('keeps theme errors that pass through a built-in function', () => {
        const event = error("Cannot read properties of undefined (reading 'title')", [
            THEME_CODE,
            builtIn('Array.map'),
            THEME_CODE,
        ]);

        expect(send(config, event)).toBe(event);
    });

    it('keeps theme errors thrown inside a built-in function', () => {
        const event = error('Unexpected token', [THEME_CODE, builtIn('JSON.parse')]);

        expect(send(config, event)).toBe(event);
    });

    it('keeps theme errors called from an added script', () => {
        const event = error('Theme bug', [addedScript(100), THEME_CODE]);

        expect(send(config, event)).toBe(event);
    });

    it('keeps errors with only the Sentry wrapper in the stack', () => {
        const event = error('Load failed (cdn.assets.prezly.com)', [SENTRY_WRAPPER]);

        expect(send(config, event)).toBe(event);
    });

    it('keeps errors without a stack trace', () => {
        const event = error('Something failed');

        expect(send(config, event)).toBe(event);
    });

    it('keeps events without an exception', () => {
        const event: Event = { message: 'Something happened' };

        expect(send(config, event)).toBe(event);
    });

    describe('OneTrust links called without a click event', () => {
        // Frames from real events in Sentry issue THEMES-NEXTJS-68D (DEV-25110).
        it.each([
            [
                '"List of cookies" link, OneTrust 202405.1.0 (Telenet)',
                oneTrust('202405.1.0', 275943),
            ],
            [
                '"IAB vendors" link, OneTrust 202609.1.0 (otomoto.pl)',
                oneTrust('202609.1.0', 322959),
            ],
        ])('drops the error from the %s', (_link, frame) => {
            expect(
                send(config, error(EVENT_TARGET_OF_UNDEFINED, [SENTRY_WRAPPER, frame])),
            ).toBeNull();
        });

        it.each([
            ['Safari', "undefined is not an object (evaluating 'e.target')"],
            ['Firefox', 'can\'t access property "target", e is undefined'],
        ])('drops the same error as %s reports it', (_browser, message) => {
            const event = error(message, [SENTRY_WRAPPER, oneTrust('202610.1.0', 1)]);

            expect(send(config, event)).toBeNull();
        });

        it('keeps the same error when theme code throws it', () => {
            const event = error(EVENT_TARGET_OF_UNDEFINED, [SENTRY_WRAPPER, THEME_CODE]);

            expect(send(config, event)).toBe(event);
        });

        it('keeps the same error when theme code called by OneTrust throws it', () => {
            const event = error(EVENT_TARGET_OF_UNDEFINED, [
                oneTrust('202609.1.0', 322959),
                THEME_CODE,
            ]);

            expect(send(config, event)).toBe(event);
        });

        it.each([
            ['the banner loop (DEV-24553)', 'RangeError', 'Maximum call stack size exceeded.'],
            [
                'missing OneTrust data',
                'TypeError',
                "Cannot read properties of undefined (reading 'DomainData')",
            ],
            [
                'reading `target` from null',
                'TypeError',
                "Cannot read properties of null (reading 'target')",
            ],
            ['the same message with another type', 'Error', EVENT_TARGET_OF_UNDEFINED],
        ])('keeps other OneTrust errors: %s', (_case, type, message) => {
            const event = error(message, [SENTRY_WRAPPER, oneTrust('202609.1.0', 100)], type);

            expect(send(config, event)).toBe(event);
        });
    });

    describe('OneTrust clicks from a script', () => {
        // Frames and listener arguments from real events in Sentry issues THEMES-NEXTJS-9N6 and
        // THEMES-NEXTJS-9Y3. The first frame is the crawler script that clicks. It runs as `eval`
        // code, so its line number is not one of the 7 lines of `otBannerSdk.js`.
        const CRAWLER_SCRIPT: StackFrame = {
            filename: 'app:///scripttemplates/202505.2.0/otBannerSdk.js',
            function: 'eval',
            lineno: 370,
            colno: 30,
            in_app: true,
        };
        const CATEGORY_TAB_HANDLER: StackFrame = {
            ...oneTrust('202505.2.0', 321758),
            function: 'i.groupTabClick',
        };
        const CATEGORY_TAB =
            '[HTMLElement: ul.ot-cat-grp > li.ot-cat-item.ot-vs-config > div.category-menu-switch-handler]';
        const QUERY_SELECTOR_OF_UNDEFINED =
            "Cannot read properties of undefined (reading 'querySelector')";
        const EVENT_LISTENER_MECHANISM = 'auto.browser.browserapierrors.addEventListener';

        // How the Sentry SDK copies the event that the listener got.
        function listenerEvent(isTrusted: boolean, type = 'click', element = CATEGORY_TAB) {
            return { currentTarget: element, isTrusted, target: element, type };
        }

        function listenerError(
            frames: StackFrame[],
            listenerArguments: unknown[] | undefined,
            {
                message = QUERY_SELECTOR_OF_UNDEFINED,
                type = 'TypeError',
                mechanism = EVENT_LISTENER_MECHANISM,
            } = {},
        ): Event {
            return {
                exception: {
                    values: [
                        {
                            type,
                            value: message,
                            stacktrace: { frames },
                            mechanism: { type: mechanism, handled: false },
                        },
                    ],
                },
                extra: listenerArguments ? { arguments: listenerArguments } : undefined,
            };
        }

        it.each([
            [
                'a category tab, OneTrust 202505.2.0 (news.acer.com)',
                CATEGORY_TAB_HANDLER,
                CATEGORY_TAB,
                QUERY_SELECTOR_OF_UNDEFINED,
            ],
            [
                'the vendor filter button, OneTrust 202602.1.0 (newsroom.ag.be)',
                { ...oneTrust('202602.1.0', 339446), function: 'r.toggleVendorFiltersHandler' },
                '[HTMLElement: button#filter-btn-handler[aria-label="Pictogram voor filter Cookielijst"]]',
                "Cannot read properties of undefined (reading 'style')",
            ],
        ])('drops the error from %s', (_element, handler, element, message) => {
            const event = listenerError(
                [CRAWLER_SCRIPT, SENTRY_WRAPPER, handler],
                [listenerEvent(false, 'click', element)],
                { message },
            );

            expect(send(config, event)).toBeNull();
        });

        it('drops the error when the arguments are still the browser event', () => {
            const event = listenerError(
                [CRAWLER_SCRIPT, SENTRY_WRAPPER, CATEGORY_TAB_HANDLER],
                [new globalThis.Event('click')],
            );

            expect(send(config, event)).toBeNull();
        });

        it('keeps the error from a click by a visitor', () => {
            const event = listenerError(
                [SENTRY_WRAPPER, CATEGORY_TAB_HANDLER],
                [listenerEvent(true)],
            );

            expect(send(config, event)).toBe(event);
        });

        it.each([
            ['theme code', THEME_CODE],
            [
                'another script',
                { filename: 'app:///gtm.js?id=GTM-ABC123', lineno: 1, colno: 9000, in_app: true },
            ],
        ])('keeps the error when %s throws it', (_script, frame) => {
            const event = listenerError(
                [CRAWLER_SCRIPT, SENTRY_WRAPPER, frame],
                [listenerEvent(false)],
            );

            expect(send(config, event)).toBe(event);
        });

        it.each([
            ['no listener arguments', undefined],
            ['empty listener arguments', []],
            ['a listener argument that is not an event', ['click']],
        ])('keeps the error with %s', (_case, listenerArguments) => {
            const event = listenerError(
                [CRAWLER_SCRIPT, SENTRY_WRAPPER, CATEGORY_TAB_HANDLER],
                listenerArguments,
            );

            expect(send(config, event)).toBe(event);
        });

        it.each([
            ['a timer', 'auto.browser.browserapierrors.setTimeout'],
            ['the global error handler', 'auto.browser.global_handlers.onerror'],
        ])('keeps the error from %s', (_case, mechanism) => {
            const event = listenerError(
                [CRAWLER_SCRIPT, SENTRY_WRAPPER, CATEGORY_TAB_HANDLER],
                [listenerEvent(false)],
                { mechanism },
            );

            expect(send(config, event)).toBe(event);
        });

        // Our OneTrust integration calls OneTrust in a listener of its own event, which is not
        // trusted either. This is where the banner loop of DEV-24553 happened.
        it('keeps the error from the event of our OneTrust integration', () => {
            const event = listenerError(
                [
                    oneTrust('202505.2.0', 1000),
                    inlineScript(12, 80),
                    SENTRY_WRAPPER,
                    THEME_CODE,
                    oneTrust('202505.2.0', 2000),
                ],
                [listenerEvent(false, 'OnetrustConsentModalCallback', '[HTMLElement: body]')],
                { message: 'Maximum call stack size exceeded.', type: 'RangeError' },
            );

            expect(send(config, event)).toBe(event);
        });

        it('keeps the error from another event that a script makes', () => {
            const event = listenerError(
                [CRAWLER_SCRIPT, SENTRY_WRAPPER, CATEGORY_TAB_HANDLER],
                [listenerEvent(false, 'keydown')],
            );

            expect(send(config, event)).toBe(event);
        });

        // The analytics code clicks the element that the URL hash names, for campaign links.
        it('keeps the error when theme code makes the click', () => {
            const event = listenerError(
                [THEME_CODE, SENTRY_WRAPPER, CATEGORY_TAB_HANDLER],
                [listenerEvent(false)],
            );

            expect(send(config, event)).toBe(event);
        });
    });

    describe('React streaming script that finds no placeholder', () => {
        // Frames from real events in Sentry issue THEMES-NEXTJS-9ZF.
        const REACT_REVEAL = inlineScript(43, 147437, '$RS');
        const REVEAL_CALL = inlineScript(43, 147764);

        it('drops the error thrown by the `$RS` function of React', () => {
            const event = error(PARENT_NODE_OF_NULL, [REVEAL_CALL, REACT_REVEAL]);

            expect(send(config, event)).toBeNull();
        });

        it.each([
            ['Safari', "null is not an object (evaluating 'a.parentNode')"],
            ['Firefox', 'can\'t access property "parentNode", b is null'],
        ])('drops the same error as %s reports it', (_browser, message) => {
            const event = error(message, [REVEAL_CALL, REACT_REVEAL]);

            expect(send(config, event)).toBeNull();
        });

        it('keeps the same error when theme code throws it', () => {
            const event = error(PARENT_NODE_OF_NULL, [SENTRY_WRAPPER, THEME_CODE]);

            expect(send(config, event)).toBe(event);
        });

        it('keeps the same error when another inline script throws it', () => {
            const event = error(PARENT_NODE_OF_NULL, [inlineScript(12, 80)]);

            expect(send(config, event)).toBe(event);
        });

        it('keeps the same error when theme code called by `$RS` throws it', () => {
            const event = error(PARENT_NODE_OF_NULL, [REVEAL_CALL, REACT_REVEAL, THEME_CODE]);

            expect(send(config, event)).toBe(event);
        });

        it.each([
            [
                'another property',
                'TypeError',
                "Cannot read properties of null (reading 'firstChild')",
            ],
            [
                '`parentNode` of undefined',
                'TypeError',
                "Cannot read properties of undefined (reading 'parentNode')",
            ],
            ['the same message with another type', 'Error', PARENT_NODE_OF_NULL],
        ])('keeps other errors from `$RS`: %s', (_case, type, message) => {
            const event = error(message, [REVEAL_CALL, REACT_REVEAL], type);

            expect(send(config, event)).toBe(event);
        });
    });

    describe('page scripts with HTML inside, in a saved copy of the page', () => {
        const HTML_TAG_IN_SCRIPT = "Unexpected token '<'";

        // From real events in Sentry issue THEMES-NEXTJS-8P8: a copy of a newsroom page saved by Sigwatch.
        const COPY_URL =
            'https://cus-be.sigwatch.com/69315a1a3ddc155e8311e4bc/67587456410955e90c5f748d';
        const COPY_SCRIPT: StackFrame = {
            filename: 'app:///69315a1a3ddc155e8311e4bc/67587456410955e90c5f748d',
            function: '?',
            lineno: 27,
            colno: 35059,
            in_app: true,
        };

        function syntaxError(
            message: string,
            frames: StackFrame[],
            url: string | undefined = COPY_URL,
            type = 'SyntaxError',
        ): Event {
            return { ...error(message, frames, type), request: url ? { url } : undefined };
        }

        it('drops the error from a script inside the page', () => {
            expect(send(config, syntaxError(HTML_TAG_IN_SCRIPT, [COPY_SCRIPT]))).toBeNull();
        });

        it('drops the same error as Firefox reports it', () => {
            const event = syntaxError("expected expression, got '<'", [COPY_SCRIPT]);

            expect(send(config, event)).toBeNull();
        });

        it.each([
            ['a query string', `${COPY_URL}?utm_source=mail`],
            ['a hash', `${COPY_URL}#top`],
        ])('drops the error when the page URL has %s', (_name, url) => {
            expect(send(config, syntaxError(HTML_TAG_IN_SCRIPT, [COPY_SCRIPT], url))).toBeNull();
        });

        it('drops the error on the homepage', () => {
            const event = syntaxError(
                HTML_TAG_IN_SCRIPT,
                [{ ...COPY_SCRIPT, filename: 'app:///' }],
                'https://press.example.com/',
            );

            expect(send(config, event)).toBeNull();
        });

        // From a real event in the same Sentry issue: a theme script that did not load on news.uco.edu.
        it('keeps the same error from a script file', () => {
            const event = syntaxError(
                HTML_TAG_IN_SCRIPT,
                [
                    {
                        ...COPY_SCRIPT,
                        filename: 'app:///_next/static/chunks/1184-16492a9be74efd12.js',
                        lineno: 1,
                        colno: 1,
                    },
                ],
                'https://news.uco.edu/uco-opens-fall-2027-applications-early',
            );

            expect(send(config, event)).toBe(event);
        });

        it.each([
            ['another token', "Unexpected token ')'"],
            ['a script that ends too early', 'Unexpected end of input'],
            [
                'HTML that is read as JSON',
                `Unexpected token '<', "<!DOCTYPE "... is not valid JSON`,
            ],
        ])('keeps other syntax errors in the page: %s', (_case, message) => {
            const event = syntaxError(message, [COPY_SCRIPT]);

            expect(send(config, event)).toBe(event);
        });

        it('keeps the same message with another type', () => {
            const event = syntaxError(HTML_TAG_IN_SCRIPT, [COPY_SCRIPT], COPY_URL, 'Error');

            expect(send(config, event)).toBe(event);
        });

        it('keeps the same error when it has a call stack', () => {
            const event = syntaxError(HTML_TAG_IN_SCRIPT, [THEME_CODE, COPY_SCRIPT]);

            expect(send(config, event)).toBe(event);
        });

        it('keeps the same error when the event has no page URL', () => {
            const event = syntaxError(HTML_TAG_IN_SCRIPT, [COPY_SCRIPT], '');

            expect(send(config, event)).toBe(event);
        });
    });
});

describe('buildSentryServerConfig', () => {
    it('keeps errors from `<anonymous>` code with a line number', () => {
        const config = buildSentryServerConfig(DSN, 'bea-next') as Config;
        const event = error('n.data.split is not a function', [SENTRY_WRAPPER, addedScript(27765)]);

        expect(send(config, event)).toBe(event);
    });

    // Next.js runs the middleware with an internal localhost URL, and the Sentry "localhost"
    // inbound filter drops events with such a URL (DEV-25119).
    describe('middleware events with the internal Next.js URL', () => {
        const config = buildSentryServerConfig(DSN, 'bea-next') as Config;

        function middlewareError(url: string, headers: Record<string, string>): Event {
            return {
                ...error('API Error (503): Service Unavailable', [THEME_CODE], 'Error'),
                request: { url, headers },
            };
        }

        function urlOf(event: ReturnType<typeof send>) {
            return (event as Event | null)?.request?.url;
        }

        it('restores the public URL from the Host header', () => {
            const event = middlewareError('http://localhost:3000/some-story?utm_source=mail', {
                host: 'pers.antwerpen.be',
            });

            expect(urlOf(send(config, event))).toBe(
                'https://pers.antwerpen.be/some-story?utm_source=mail',
            );
        });

        it('prefers the X-Forwarded-Host header', () => {
            const event = middlewareError('http://127.0.0.1:3000/some-story', {
                Host: 'theme-nextjs-bea:3000',
                'X-Forwarded-Host': 'press.example.com, proxy.internal',
            });

            expect(urlOf(send(config, event))).toBe('https://press.example.com/some-story');
        });

        it('uses http when the proxy says that the visitor used http', () => {
            const event = middlewareError('http://localhost:3000/some-story', {
                host: 'press.example.com',
                'x-forwarded-proto': 'http',
            });

            expect(urlOf(send(config, event))).toBe('http://press.example.com/some-story');
        });

        it('keeps the URL when the theme runs on localhost', () => {
            const event = middlewareError('http://localhost:3000/some-story', {
                host: 'localhost:3000',
            });

            expect(urlOf(send(config, event))).toBe('http://localhost:3000/some-story');
        });

        it('keeps the URL when there is no Host header', () => {
            const event = middlewareError('http://localhost:3000/some-story', {});

            expect(urlOf(send(config, event))).toBe('http://localhost:3000/some-story');
        });

        it('keeps public URLs', () => {
            const event = middlewareError('https://press.example.com/some-story', {
                host: 'other.example.com',
            });

            expect(urlOf(send(config, event))).toBe('https://press.example.com/some-story');
        });
    });

    // Security scanners put attack values in the header that Next.js uses for page navigation,
    // and Next.js throws when it cannot read them (DEV-25120).
    describe('router state headers that a browser never sends', () => {
        const config = buildSentryServerConfig(DSN, 'bea-next') as Config;
        const UNPARSEABLE_ROUTER_STATE =
            'The router state header was sent but could not be parsed.';

        // The tree of `/de/media`, encoded as the Next.js code in the browser sends it.
        const BROWSER_ROUTER_STATE = encodeURIComponent(
            JSON.stringify([
                '',
                {
                    children: [
                        ['localeCode', 'de', 'd'],
                        { children: ['media', { children: ['__PAGE__', {}, null, null] }] },
                        null,
                        null,
                    ],
                },
                null,
                null,
                true,
            ]),
        );

        function routerStateError(
            headers: Record<string, string> | undefined,
            message = UNPARSEABLE_ROUTER_STATE,
        ): Event {
            return {
                ...error(message, [THEME_CODE], 'Error'),
                request: { url: 'https://pressroom.mariejo.com/de/media', headers },
            };
        }

        it.each([
            // From a real event in Sentry issue THEMES-NEXTJS-AMW.
            ['an SQL test value', '(select 198766*667891)'],
            ['plain text', 'abc'],
            ['an object', '%7B%7D'],
            ['an array of numbers', '%5B1%5D'],
        ])('drops the error when the header is %s', (_name, value) => {
            const event = routerStateError({ 'next-router-state-tree': value });

            expect(send(config, event)).toBeNull();
        });

        it('finds the header in any letter case', () => {
            const event = routerStateError({ 'Next-Router-State-Tree': '(select 198766*667891)' });

            expect(send(config, event)).toBeNull();
        });

        it.each([
            ['a cut-off header from a browser', BROWSER_ROUTER_STATE.slice(0, 40)],
            [
                'a header that a proxy decoded and cut off',
                decodeURIComponent(BROWSER_ROUTER_STATE).slice(0, 40),
            ],
            // From a real event in Sentry issue THEMES-NEXTJS-AMW. A scanner made this tree, but it
            // cannot be told apart from a broken header of a real visitor.
            [
                'a page tree that Next.js cannot read',
                '%5B%22%22%2C%7B%22children%22%3A%5B%22(locale)%22%5D%7D%5D',
            ],
        ])('keeps the error for %s', (_name, value) => {
            const event = routerStateError({ 'next-router-state-tree': value });

            expect(send(config, event)).toBe(event);
        });

        it.each([
            ['the header is empty', { 'next-router-state-tree': '' }],
            ['there is no header', {}],
            ['the event has no headers', undefined],
        ])('keeps the error when %s', (_name, headers) => {
            const event = routerStateError(headers);

            expect(send(config, event)).toBe(event);
        });

        it('keeps other errors of requests with a scanner value in the header', () => {
            const event = routerStateError(
                { 'next-router-state-tree': '(select 198766*667891)' },
                'API Error (503): Service Unavailable',
            );

            expect(send(config, event)).toBe(event);
        });
    });
});
