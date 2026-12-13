import type { Event, Exception, init, StackFrame } from '@sentry/nextjs';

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

/** How the Sentry SDK marks errors that it catches in an event listener. */
const EVENT_LISTENER_MECHANISM = 'auto.browser.browserapierrors.addEventListener';

/** Theme scripts. Next.js serves them from `/_next/`, also from another asset domain. */
const THEME_SCRIPT = /\/_next\//;

/**
 * Crawlers use a script to click the category tabs and the vendor filter button in the OneTrust
 * cookie settings panel. The OneTrust click handlers then throw, for example
 * `Cannot read properties of undefined (reading 'querySelector')`. The browser marks a click from
 * a script with `isTrusted: false`. A click from a visitor always has `isTrusted: true`.
 * See Sentry issues THEMES-NEXTJS-9N6 and THEMES-NEXTJS-9Y3. All their events came from Chrome
 * on Linux.
 *
 * The error message is not checked, because each OneTrust handler fails in a different way.
 *
 * Errors from real clicks and other OneTrust errors are still reported, because our OneTrust
 * integration can cause them (for example the banner loop in DEV-24553). The theme also makes
 * events that are not trusted: the analytics code clicks the element that the URL hash names, and
 * the OneTrust integration sends the `OnetrustConsentModalCallback` event. So the error is still
 * reported when the event is not a click, or when there is theme code in the stack other than
 * the event listener wrapper of the Sentry SDK.
 */
function isOneTrustClickFromScript(exception: Exception, event: Event) {
    if (exception.mechanism?.type !== EVENT_LISTENER_MECHANISM) {
        return false;
    }

    const listenerEvent = findListenerEvent(event);
    if (listenerEvent?.type !== 'click' || listenerEvent.isTrusted !== false) {
        return false;
    }

    const filename = findThrowingFrame(exception)?.filename;
    if (filename === undefined || !ONETRUST_BANNER_SCRIPT.test(filename)) {
        return false;
    }

    // Allow one theme frame: the wrapper that the Sentry SDK puts around the OneTrust handler.
    const themeFrames = (exception.stacktrace?.frames ?? []).filter(
        (frame) => frame.filename !== undefined && THEME_SCRIPT.test(frame.filename),
    );

    return themeFrames.length <= 1;
}

/**
 * Returns the event that the event listener got when it threw. The Sentry SDK puts the arguments
 * of the listener in `extra.arguments`. In `beforeSend`, the event can be a copy, with the elements
 * as text, or the browser event itself. `type` and `isTrusted` are the same in both.
 */
function findListenerEvent(event: Event): { type?: unknown; isTrusted?: unknown } | undefined {
    const listenerArguments = event.extra?.arguments;
    const listenerEvent: unknown = Array.isArray(listenerArguments)
        ? listenerArguments[0]
        : undefined;

    return typeof listenerEvent === 'object' && listenerEvent !== null ? listenerEvent : undefined;
}

/**
 * The function that React adds to the page to move late content into its place.
 * It is part of the HTML of the page, not of a theme script.
 */
const REACT_STREAMING_REVEAL_FUNCTION = '$RS';

/** How Chrome, Safari and Firefox report reading `parentNode` from an element that is `null`. */
const PARENT_NODE_OF_NULL =
    /^(?:Cannot read properties of null \(reading 'parentNode'\)|null is not an object \(evaluating '[\w$]+\.parentNode'\)|can't access property "parentNode", [\w$]+ is null)$/;

/**
 * React sends some parts of a page later than the rest, for example the hreflang links and
 * social tags, and moves them into a placeholder with its `$RS` function. When a hydration error
 * makes React render the page again, the placeholders are gone, so `$RS` throws once for each
 * late part. The visitor sees the same page either way.
 * See Sentry issue THEMES-NEXTJS-9ZF.
 *
 * The stack frame is the URL of the page, so Sentry opens a new issue for every page.
 *
 * Only the error thrown by `$RS` itself is dropped. The same error from theme code is still reported.
 */
function isReactStreamingRevealWithoutPlaceholder(exception: Exception) {
    if (exception.type !== 'TypeError' || !PARENT_NODE_OF_NULL.test(exception.value ?? '')) {
        return false;
    }

    return findThrowingFrame(exception)?.function === REACT_STREAMING_REVEAL_FUNCTION;
}

/** How Chrome and Safari, then Firefox, report an HTML tag in a place where they expect code. */
const HTML_TAG_IN_SCRIPT = /^(?:Unexpected token '<'|expected expression, got '<')$/;

/**
 * Some services save a copy of a newsroom page and change its HTML. Sigwatch, for example, puts
 * a highlight `<span>` inside every `<script>` tag that Next.js writes into the page. The browser
 * cannot read these scripts and reports one error for each of them.
 * See Sentry issue THEMES-NEXTJS-8P8.
 *
 * A script that the browser cannot read never runs, so the error has no call stack. The Sentry SDK
 * adds one frame with the URL of the file. For a script inside the page, that is the URL of the page.
 *
 * The same error from a script file is still reported, because it means that a theme script
 * did not load. Other syntax errors in the page are still reported too.
 */
function isPageScriptWithHtmlInside(exception: Exception, event: Event) {
    if (exception.type !== 'SyntaxError' || !HTML_TAG_IN_SCRIPT.test(exception.value ?? '')) {
        return false;
    }

    const frames = exception.stacktrace?.frames ?? [];
    if (frames.length !== 1) {
        return false;
    }

    const scriptPath = pathOfUrl(frames[0].filename);

    return scriptPath !== undefined && scriptPath === pathOfUrl(event.request?.url);
}

/**
 * The path of a URL, without the query string. The Sentry SDK replaces the domain of every script
 * URL with `app://`, so this reads `app:///some-story` and `https://example.com/some-story` the
 * same way. Browsers do not agree on how `new URL()` reads the first form.
 */
function pathOfUrl(url: string | undefined) {
    return url ? /^[a-z][a-z\d+.-]*:\/\/[^/?#]*([^?#]*)/i.exec(url)?.[1] : undefined;
}

/** What Next.js throws when it cannot read the `Next-Router-State-Tree` header of a request. */
const UNPARSEABLE_ROUTER_STATE = 'The router state header was sent but could not be parsed.';

/**
 * When a visitor clicks a link, the Next.js code in the browser sends the tree of the current page
 * in the `Next-Router-State-Tree` header, as `encodeURIComponent(JSON.stringify(tree))`. The tree is
 * always an array that starts with a segment name, so the header always starts with `%5B%22` (`["`).
 * The second form is the same header after a proxy decodes it.
 */
const ROUTER_STATE_START = /^(?:%5B%22|\[")/i;

/**
 * Security scanners put attack values in every request header, for example
 * `(select 198766*667891)`. Next.js cannot read the value, so it throws.
 * See DEV-25120 and Sentry issue THEMES-NEXTJS-AMW.
 *
 * Only values that the Next.js code in a browser can never send are dropped. A value that starts
 * like a page tree is still reported, even when it is broken, because a proxy that cuts the header
 * or a browser tab from an older deploy can cause that error for real visitors.
 */
function isRouterStateFromScanner(exception: Exception, event: Event) {
    if (exception.type !== 'Error' || exception.value !== UNPARSEABLE_ROUTER_STATE) {
        return false;
    }

    const routerState = headerValue(event.request?.headers, 'next-router-state-tree')?.trim();

    return Boolean(routerState) && !ROUTER_STATE_START.test(routerState ?? '');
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

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);

/**
 * Next.js runs the middleware with its own internal URL, for example
 * `http://localhost:3000/some-story`, not the URL that the visitor opened. The "localhost" inbound
 * filter in Sentry drops events with this URL, so Sentry did not show any middleware error
 * (DEV-25119). Rebuild the public URL from the `X-Forwarded-Host` or `Host` request header.
 *
 * Events from a theme that runs on localhost (local development) keep their URL.
 */
function restorePublicRequestUrl(event: Event): void {
    const request = event.request;
    if (!request?.url) {
        return;
    }

    let url: URL;
    try {
        url = new URL(request.url);
    } catch {
        return;
    }
    if (!LOCAL_HOSTNAMES.has(url.hostname)) {
        return;
    }

    const host =
        firstHeaderValue(request.headers, 'x-forwarded-host') ??
        firstHeaderValue(request.headers, 'host');
    if (!host) {
        return;
    }

    let publicUrl: URL;
    try {
        publicUrl = new URL(`${url.pathname}${url.search}`, `https://${host}`);
    } catch {
        return;
    }
    if (LOCAL_HOSTNAMES.has(publicUrl.hostname)) {
        return;
    }
    if (firstHeaderValue(request.headers, 'x-forwarded-proto') === 'http') {
        publicUrl.protocol = 'http:';
    }

    request.url = publicUrl.toString();
}

/** The value of a request header. The name must be in lower case. */
function headerValue(headers: Record<string, string> | undefined, name: string) {
    const key = headers && Object.keys(headers).find((header) => header.toLowerCase() === name);

    return key ? headers[key] : undefined;
}

/** The first value of a request header. Proxies join repeated values with commas. */
function firstHeaderValue(headers: Record<string, string> | undefined, name: string) {
    const value = headerValue(headers, name)?.split(',')[0]?.trim();

    return value || undefined;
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
            restorePublicRequestUrl(event);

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

            if (
                exceptions?.length &&
                exceptions.every((exception) => isOneTrustClickFromScript(exception, event))
            ) {
                return null;
            }

            if (exceptions?.length && exceptions.every(isReactStreamingRevealWithoutPlaceholder)) {
                return null;
            }

            if (
                exceptions?.length &&
                exceptions.every((exception) => isPageScriptWithHtmlInside(exception, event))
            ) {
                return null;
            }

            if (
                exceptions?.length &&
                exceptions.every((exception) => isRouterStateFromScanner(exception, event))
            ) {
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
