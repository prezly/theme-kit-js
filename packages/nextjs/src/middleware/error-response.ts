import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

/** How long a client should wait before it retries after a 503 response. */
export const RETRY_AFTER_SECONDS = 30;

export type ErrorStatus = 500 | 503;

export interface Options {
    /**
     * Called with every error that the middleware throws, before the error response is sent.
     *
     * Report the error here, for example with `Sentry.captureException()`. The error does not
     * reach Next.js, so Next.js and the Sentry middleware wrapper do not report it.
     *
     * The response does not wait for an async report, and a failed report is ignored.
     */
    onError?(
        error: unknown,
        context: { request: NextRequest; status: ErrorStatus },
    ): void | Promise<void>;
}

type Middleware<Rest extends unknown[], Result> = (
    request: NextRequest,
    ...rest: Rest
) => Result | Promise<Result>;

/**
 * Wrap a Next.js middleware so that it never throws.
 *
 * When the middleware throws, Next.js sends its own "500 Internal Server Error" page. If the
 * response is compressed (Varnish asks for gzip), Next.js then also tries to render the
 * "not found" page into the same response. This fails with "Cannot append headers after they
 * are sent to the client" (DEV-25119, Sentry issue THEMES-NEXTJS-AMC).
 *
 * The wrapped middleware answers with its own error response instead:
 * - 503 with `Retry-After` when the Prezly API is unavailable (see `isUpstreamUnavailable()`),
 * - 500 for all other errors.
 *
 * Caches must not keep either response, so both have `Cache-Control: no-store`.
 */
export function withErrorResponse<Rest extends unknown[], Result>(
    middleware: Middleware<Rest, Result>,
    { onError }: Options = {},
): (request: NextRequest, ...rest: Rest) => Promise<Result | NextResponse> {
    return async (request, ...rest) => {
        try {
            return await middleware(request, ...rest);
        } catch (error) {
            const status: ErrorStatus = isUpstreamUnavailable(error) ? 503 : 500;

            // A failure to report the error must not replace the error response. During an
            // outage, the reporter can be slow too, so the response does not wait for it.
            try {
                Promise.resolve(onError?.(error, { request, status })).catch(() => {});
            } catch {
                // The reporter threw synchronously.
            }

            return createErrorResponse(status);
        }
    };
}

/**
 * Whether the error means that the Prezly API is unavailable for a short time:
 * - the API answered with 408, 429 or a 5xx status,
 * - the request failed without a response: a network or DNS failure, a timeout, or a full
 *   request queue. The SDK reports these as an `ApiError` with status 0 (or no status).
 *
 * Other errors, for example a 401 for a wrong access token, are not temporary.
 */
export function isUpstreamUnavailable(error: unknown): boolean {
    if (!isApiError(error)) {
        return false;
    }

    const { status } = error;

    return !status || status === 408 || status === 429 || status >= 500;
}

/**
 * `ApiError` from `@prezly/sdk`. Checked by its fields, not with `instanceof`: a theme bundle
 * can hold another copy of the SDK than the one Theme Kit imports.
 */
function isApiError(error: unknown): error is Error & { status: number | undefined } {
    return (
        error instanceof Error &&
        'payload' in error &&
        'statusText' in error &&
        'status' in error &&
        (typeof error.status === 'number' || error.status === undefined)
    );
}

const PAGES: Record<ErrorStatus, { title: string; message: string }> = {
    500: {
        title: 'Something went wrong',
        message: 'This page could not be loaded.',
    },
    503: {
        title: 'Temporarily unavailable',
        message: 'This page could not be loaded. Please try again in a moment.',
    },
};

export function createErrorResponse(status: ErrorStatus): NextResponse {
    const { title, message } = PAGES[status];
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1f2937;background:#fff}
main{max-width:32rem;padding:2rem;text-align:center}
h1{margin:0 0 .5rem;font-size:1.5rem}
p{margin:0;color:#4b5563;line-height:1.5}
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p>${message}</p>
</main>
</body>
</html>
`;

    return new NextResponse(html, {
        status,
        headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            ...(status === 503 ? { 'Retry-After': String(RETRY_AFTER_SECONDS) } : {}),
        },
    });
}
