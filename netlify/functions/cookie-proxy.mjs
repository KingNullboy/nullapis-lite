
// NullWeb Cookie Cloud reverse proxy
// Netlify Function
//
// Required environment variable:
// NULLWEB_API_ORIGIN=https://api.nullweb.org
//
// Client endpoint:
// /.netlify/functions/cookie-proxy?path=/api/cookie/save

const MAX_BODY_SIZE = 128 * 1024;

const CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Max-Age": "86400",
    "Access-Control-Expose-Headers": "*",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
};

// Headers that must not be forwarded between HTTP hops.
const HOP_BY_HOP_HEADERS = new Set([
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "host"
]);

function respond(body, status = 200, extraHeaders = {}) {
    return new Response(body, {
        status,
        headers: {
            ...CORS_HEADERS,
            "Content-Type": "application/json; charset=utf-8",
            ...extraHeaders
        }
    });
}

async function readLimitedBody(request) {
    if (!request.body) return new Uint8Array();

    const declaredLength = Number(
        request.headers.get("content-length")
    );

    if (
        Number.isFinite(declaredLength) &&
        declaredLength > MAX_BODY_SIZE
    ) {
        throw new Error("BODY_TOO_LARGE");
    }

    const reader = request.body.getReader();
    const chunks = [];
    let total = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();

            if (done) break;

            total += value.byteLength;

            if (total > MAX_BODY_SIZE) {
                await reader.cancel();
                throw new Error("BODY_TOO_LARGE");
            }

            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }

    const result = new Uint8Array(total);
    let offset = 0;

    for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return result;
}

function allowedMethod(path, method) {
    const routes = {
        "/api/cookie/status": ["GET"],
        "/api/cookie/save": ["GET", "PUT", "DELETE"]
    };

    return routes[path]?.includes(method) ?? false;
}

function getConnectionHeaders(headers) {
    const value = headers.get("connection");

    return value
        ? value.split(",").map(header => header.trim().toLowerCase())
        : [];
}

function copyHeaders(source, target, excluded = new Set()) {
    const connectionHeaders = getConnectionHeaders(source);

    for (const name of connectionHeaders) {
        excluded.add(name);
    }

    for (const [name, value] of source) {
        const normalized = name.toLowerCase();

        if (
            HOP_BY_HOP_HEADERS.has(normalized) ||
            excluded.has(normalized)
        ) {
            continue;
        }

        target.append(name, value);
    }
}

export default async (request) => {
    // Handle browser preflight.
    if (request.method === "OPTIONS") {
        return new Response(null, {
            status: 204,
            headers: CORS_HEADERS
        });
    }

    const requestUrl = new URL(request.url);

    if (
        requestUrl.pathname !==
        "/.netlify/functions/cookie-proxy"
    ) {
        return respond(
            JSON.stringify({ error: "Not found" }),
            404
        );
    }

    const path = requestUrl.searchParams.get("path");
    const method = request.method;

    if (!path || !allowedMethod(path, method)) {
        return respond(
            JSON.stringify({
                error: "Endpoint or method not allowed"
            }),
            405
        );
    }

    // Validate the fixed upstream.
    const configuredOrigin = process.env.NULLWEB_API_ORIGIN;

    if (!configuredOrigin) {
        return respond(
            JSON.stringify({
                error: "Proxy is not configured"
            }),
            500
        );
    }

    let origin;

    try {
        origin = new URL(configuredOrigin);

        if (
            origin.protocol !== "https:" ||
            origin.username ||
            origin.password ||
            origin.pathname !== "/" ||
            origin.search ||
            origin.hash
        ) {
            throw new Error("Invalid upstream origin");
        }
    } catch {
        return respond(
            JSON.stringify({
                error: "Invalid upstream configuration"
            }),
            500
        );
    }

    // Construct the upstream URL.
    const upstreamUrl = new URL(path, origin);

    for (const [key, value] of requestUrl.searchParams) {
        if (key !== "path") {
            upstreamUrl.searchParams.append(key, value);
        }
    }

    // Forward all end-to-end request headers.
    const headers = new Headers();

    copyHeaders(
        request.headers,
        headers,
        new Set(["content-length"])
    );

    let body;

    if (method === "PUT") {
        try {
            body = await readLimitedBody(request);
        } catch (error) {
            if (error.message === "BODY_TOO_LARGE") {
                return respond(
                    JSON.stringify({
                        error: "Request body too large",
                        maxSize: MAX_BODY_SIZE
                    }),
                    413
                );
            }

            return respond(
                JSON.stringify({
                    error: "Unable to read request body"
                }),
                400
            );
        }
    }

    try {
        const upstream = await fetch(upstreamUrl, {
            method,
            headers,
            body,
            redirect: "manual",
            signal: AbortSignal.timeout(15000)
        });

        // Never forward credentials through redirects.
        if (
            upstream.status >= 300 &&
            upstream.status < 400
        ) {
            return respond(
                JSON.stringify({
                    error: "Unexpected upstream redirect"
                }),
                502
            );
        }

        // Preserve upstream response headers.
        const responseHeaders = new Headers();

        copyHeaders(
            upstream.headers,
            responseHeaders,
            new Set()
        );

        // Apply proxy security and CORS headers.
        for (const [name, value] of Object.entries(CORS_HEADERS)) {
            responseHeaders.set(name, value);
        }

        // Preserve multiple Set-Cookie headers where supported.
        if (typeof upstream.headers.getSetCookie === "function") {
            responseHeaders.delete("set-cookie");

            for (const cookie of upstream.headers.getSetCookie()) {
                responseHeaders.append("Set-Cookie", cookie);
            }
        }

        const responseBody = [
            204,
            205,
            304
        ].includes(upstream.status)
            ? null
            : upstream.body;

        return new Response(responseBody, {
            status: upstream.status,
            headers: responseHeaders
        });

    } catch {
        return respond(
            JSON.stringify({
                error: "Cookie Cloud upstream unavailable"
            }),
            502
        );
    }
};
