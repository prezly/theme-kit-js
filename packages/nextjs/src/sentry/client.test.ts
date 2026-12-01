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
});
