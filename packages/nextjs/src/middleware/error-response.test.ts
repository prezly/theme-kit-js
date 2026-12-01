import { ApiError } from '@prezly/sdk';
import { NextRequest, NextResponse } from 'next/server';

import { isUpstreamUnavailable, RETRY_AFTER_SECONDS, withErrorResponse } from './error-response';

function apiError(status: number | undefined, statusText = 'Service Unavailable') {
    return new ApiError({
        payload: { code: '', errors: {}, message: statusText, status: String(status) },
        status: status as number,
        statusText,
        headers: {},
    });
}

function request() {
    return new NextRequest('https://press.example.com/some-story');
}

function failing(error: unknown) {
    return async (_request: NextRequest): Promise<NextResponse> => {
        throw error;
    };
}

describe('withErrorResponse', () => {
    it('returns the middleware response when the middleware does not throw', async () => {
        const response = NextResponse.next();
        const middleware = withErrorResponse(async () => response);

        await expect(middleware(request())).resolves.toBe(response);
    });

    it('passes all middleware arguments through', async () => {
        const event = { waitUntil: jest.fn() };
        const inner = jest.fn(async (_request: NextRequest, _event: typeof event) =>
            NextResponse.next(),
        );
        const req = request();

        await withErrorResponse(inner)(req, event);

        expect(inner).toHaveBeenCalledWith(req, event);
    });

    it('answers 503 with Retry-After when the Prezly API is unavailable', async () => {
        const response = await withErrorResponse(failing(apiError(503)))(request());

        expect(response.status).toBe(503);
        expect(response.headers.get('Retry-After')).toBe(String(RETRY_AFTER_SECONDS));
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
        await expect(response.text()).resolves.toContain('Temporarily unavailable');
    });

    it('answers 500 without Retry-After for other errors', async () => {
        const response = await withErrorResponse(failing(new TypeError('oops')))(request());

        expect(response.status).toBe(500);
        expect(response.headers.get('Retry-After')).toBeNull();
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        await expect(response.text()).resolves.toContain('Something went wrong');
    });

    it('reports the error with the request and the response status', async () => {
        const error = apiError(0, 'fetch failed');
        const onError = jest.fn();
        const req = request();

        await withErrorResponse(failing(error), { onError })(req);

        expect(onError).toHaveBeenCalledWith(error, { request: req, status: 503 });
    });

    it('still answers when the error report fails', async () => {
        const onError = jest.fn(() => {
            throw new Error('Sentry is down too');
        });

        const response = await withErrorResponse(failing(apiError(502)), { onError })(request());

        expect(response.status).toBe(503);
    });

    it('catches a failed async error report', async () => {
        const unhandled = jest.fn();
        process.on('unhandledRejection', unhandled);
        try {
            const onError = jest.fn(async () => {
                throw new Error('Sentry is down too');
            });

            const response = await withErrorResponse(failing(apiError(503)), { onError })(
                request(),
            );
            await new Promise((resolve) => setTimeout(resolve, 10));

            expect(response.status).toBe(503);
            expect(unhandled).not.toHaveBeenCalled();
        } finally {
            process.off('unhandledRejection', unhandled);
        }
    });

    it('does not wait for an async error report', async () => {
        const onError = jest.fn(() => new Promise<void>(() => {}));

        await expect(
            withErrorResponse(failing(apiError(503)), { onError })(request()),
        ).resolves.toHaveProperty('status', 503);
    });

    it('catches errors that the middleware throws synchronously', async () => {
        const middleware = withErrorResponse((_request: NextRequest): NextResponse => {
            throw apiError(504);
        });

        await expect(middleware(request())).resolves.toHaveProperty('status', 503);
    });
});

describe('isUpstreamUnavailable', () => {
    it.each([0, undefined, 408, 429, 500, 502, 503, 504])(
        'is true for an API error with status %s',
        (status) => {
            expect(isUpstreamUnavailable(apiError(status))).toBe(true);
        },
    );

    it.each([400, 401, 403, 404, 422])('is false for an API error with status %s', (status) => {
        expect(isUpstreamUnavailable(apiError(status, 'Client error'))).toBe(false);
    });

    it.each([
        ['an Error', new Error('Something broke')],
        ['a network TypeError that the SDK did not wrap', new TypeError('fetch failed')],
        ['an object with a status', { status: 503 }],
        ['a string', 'API Error (503)'],
        ['null', null],
    ])('is false for %s', (_name, error) => {
        expect(isUpstreamUnavailable(error)).toBe(false);
    });
});
