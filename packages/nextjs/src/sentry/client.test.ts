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

function error(message: string, frames?: StackFrame[]): Event {
    return {
        exception: {
            values: [
                {
                    type: 'TypeError',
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
});

describe('buildSentryServerConfig', () => {
    it('keeps errors from `<anonymous>` code with a line number', () => {
        const config = buildSentryServerConfig(DSN, 'bea-next') as Config;
        const event = error('n.data.split is not a function', [SENTRY_WRAPPER, addedScript(27765)]);

        expect(send(config, event)).toBe(event);
    });
});
