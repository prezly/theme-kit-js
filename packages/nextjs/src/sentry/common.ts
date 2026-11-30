import type { Exception, init, StackFrame } from '@sentry/nextjs';

const IGNORED_EVENT_CULPRITS = [
    // This usually means that something happened outside of application code.
    // All instances of errors with this origin that I found usually were caused by referring to variables that couldn't ever exist in our code.
    // Likely misbehaving browser extensions or people playing around in DevTools trying to break the app.
    '<anonymous>',
    '?(<anonymous>)',
    'global code',
];

function shouldStackFrameBeIgnored(frame: StackFrame) {
    const { abs_path, function: frameFunction } = frame;

    if (
        abs_path &&
        IGNORED_EVENT_CULPRITS.some((ignoredCulprit) => abs_path.includes(ignoredCulprit))
    ) {
        return true;
    }

    if (
        frameFunction &&
        IGNORED_EVENT_CULPRITS.some((ignoredCulprit) => frameFunction.includes(ignoredCulprit))
    ) {
        return true;
    }

    return false;
}

function shouldExceptionBeIgnored(exception: Exception) {
    const { stacktrace } = exception;

    // Ignore global code errors that are not related to the application code.
    // See comments in `IGNORED_EVENT_CULPRITS` const for context on each entry
    if (stacktrace?.frames?.some(shouldStackFrameBeIgnored)) {
        return true;
    }

    return false;
}

/**
 * Some browsers add their own scripts to the page, for example Samsung Internet on TVs,
 * Seznam and Baidu. These scripts have no URL, so Chrome-based browsers report them as
 * `<anonymous>`, with a line and column number. Errors thrown there do not come from theme code.
 *
 * Chrome also reports its built-in functions, such as `Array.map` or `JSON.parse`, as
 * `<anonymous>`, but without a line number. A theme error can pass through these functions,
 * so frames without a line number are skipped and only the frame where the error was thrown is checked.
 *
 * Note: the Sentry SDK fills in `filename` in the browser, not `abs_path`.
 */
function isThrownByScriptWithoutUrl(exception: Exception) {
    return findThrowingFrame(exception)?.filename === '<anonymous>';
}

/**
 * The OneTrust script. The Sentry SDK replaces the domain of every script URL with `app://`
 * before `beforeSend`, so the file name is matched, not `cdn.cookielaw.org`.
 */
const ONETRUST_BANNER_SCRIPT = /\/otBannerSdk\.js(?:$|[?#])/;

/** How Chrome, Safari and Firefox report reading `target` from an event that is `undefined`. */
const EVENT_TARGET_OF_UNDEFINED =
    /^(?:Cannot read properties of undefined \(reading 'target'\)|undefined is not an object \(evaluating '[\w$]+\.target'\)|can't access property "target", [\w$]+ is undefined)$/;

/**
 * In the OneTrust cookie settings panel, the "List of cookies" and "IAB vendors" links
 * wait a moment after a click, then read `event.target`. A real click always passes the event.
 * Automated security scanners call these handlers without an event, so the delayed code throws.
 * See DEV-25110 and Sentry issue THEMES-NEXTJS-68D.
 *
 * Only this error is dropped. Other errors from the OneTrust script are still reported, because
 * our OneTrust integration can cause them (for example the banner loop in DEV-24553).
 */
function isOneTrustLinkCalledWithoutEvent(exception: Exception) {
    if (exception.type !== 'TypeError' || !EVENT_TARGET_OF_UNDEFINED.test(exception.value ?? '')) {
        return false;
    }

    const filename = findThrowingFrame(exception)?.filename;

    return filename !== undefined && ONETRUST_BANNER_SCRIPT.test(filename);
}

/**
 * Returns the frame where the error was thrown. Frames without a line number are browser
 * built-in functions, such as `Array.map`, and are skipped.
 */
function findThrowingFrame(exception: Exception): StackFrame | undefined {
    const frames = exception.stacktrace?.frames ?? [];

    // Sentry lists frames from the outermost call to the frame where the error was thrown.
    for (let index = frames.length - 1; index >= 0; index -= 1) {
        const frame = frames[index];
        if (typeof frame.lineno === 'number') {
            return frame;
        }
    }

    return undefined;
}

interface Options {
    /**
     * Drop errors thrown by scripts that the browser added to the page.
     * Only for the browser: on the server, `<anonymous>` frames with a line number come from `eval()` code.
     */
    ignoreScriptsWithoutUrl?: boolean;
}

export function buildSentryConfig(
    dsn: string,
    themeName: string | null,
    { ignoreScriptsWithoutUrl = false }: Options = {},
): Parameters<typeof init>[0] {
    return {
        dsn,
        // Adjust this value in production, or use tracesSampler for greater control
        tracesSampleRate: 0.005,
        // ...
        // Note: if you want to override the automatic release value, do not set a
        // `release` value here - use the environment variable `SENTRY_RELEASE`, so
        // that it will also get attached to your source maps

        ignoreErrors: [
            // This particular error is coming from Microsoft Outlook SafeLink crawler.
            // It doesn't affect the user experience in any way, but produces a lot of unwanted Sentry events.
            // See https://forum.sentry.io/t/unhandledrejection-non-error-promise-rejection-captured-with-value/14062
            'Object Not Found Matching Id',
            // This error is caused by `beacon.min.js` polyfill in Cloudflare Insights. From what we see, it doesn't affect the user experience.
            'Illegal invocation',
        ],

        beforeSend: (event) => {
            const exceptions = event.exception?.values;

            if (exceptions?.every(shouldExceptionBeIgnored)) {
                return null;
            }

            if (
                ignoreScriptsWithoutUrl &&
                exceptions?.length &&
                exceptions.every(isThrownByScriptWithoutUrl)
            ) {
                return null;
            }

            if (exceptions?.length && exceptions.every(isOneTrustLinkCalledWithoutEvent)) {
                return null;
            }

            return event;
        },

        // Attach theme tag to each event
        initialScope: (scope) => {
            if (themeName) {
                scope.setTags({ prezly_theme: themeName });
            }
            return scope;
        },
    };
}
