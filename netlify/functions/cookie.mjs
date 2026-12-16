const MAX_BODY_SIZE = 128 * 1024;

const HOP_BY_HOP_HEADERS = new Set([
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "host",
    "origin",
    "referer"
]);

function getCorsHeaders(request) {
    const origin = request.headers.get("origin");

    return {
        ...(origin ? { "Access-Control-Allow-Origin": origin } : {}),
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
        "Vary": "Origin",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };
}

function respond(request, body, status = 200, extraHeaders = {}) {
    return new Response(body, {
        status,
        headers: {
            ...getCorsHeaders(request),
            "Content-Type": "application/json; charset=utf-8",
            ...extraHeaders
        }
    });
}

async function readLimitedBody(request) {
    if (!request.body) return new Uint8Array();

    const declaredLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_SIZE) {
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
        "/cookiecloud/me": ["GET"],
        "/cookiecloud/status": ["GET"],
        "/cookiecloud/save": ["GET", "PUT", "DELETE"],
        "/auth/login": ["POST"],
        "/auth/logout": ["POST"]
    };

    return routes[path]?.includes(method) ?? false;
}

function copyHeaders(source, target, excluded = new Set()) {
    for (const [name, value] of source) {
        const normalized = name.toLowerCase();
        if (
            HOP_BY_HOP_HEADERS.has(normalized) ||
            excluded.has(normalized) ||
            normalized.startsWith("sec-") ||
            normalized.startsWith("x-nf-") ||
            normalized.startsWith("x-forwarded-")
        ) {
            continue;
        }
        target.append(name, value);
    }
}

function rewriteSetCookie(cookie) {
    return cookie
        .replace(/;\s*Domain=[^;]+/gi, "")
        .replace(/;\s*SameSite=[^;]+/gi, "")
        + "; SameSite=None; Secure";
}

export default async (request) => {
    if (request.method === "OPTIONS") {
        return new Response(null, {
            status: 204,
            headers: getCorsHeaders(request)
        });
    }

    const requestUrl = new URL(request.url);

    if (
        requestUrl.pathname !== "/cookie" &&
        requestUrl.pathname !== "/.netlify/functions/cookie"
    ) {
        return respond(
            request,
            JSON.stringify({ error: "Not found", pathname: requestUrl.pathname }),
            404
        );
    }

    const path = requestUrl.searchParams.get("path");
    const methodOverride = requestUrl.searchParams.get("method")?.toUpperCase();
    const method = (request.method === "POST" && methodOverride === "PUT")
        ? "PUT"
        : request.method;

    if (!path || !allowedMethod(path, method)) {
        return respond(
            request,
            JSON.stringify({
                error: "Endpoint or method not allowed",
                path,
                method
            }),
            405
        );
    }

    const configuredOrigin = process.env.NULLWEB_API_ORIGIN;
    if (!configuredOrigin) {
        return respond(
            request,
            JSON.stringify({ error: "Proxy is not configured (missing NULLWEB_API_ORIGIN)" }),
            500
        );
    }

    let origin;
    try {
        origin = new URL(configuredOrigin);
        if (origin.protocol !== "https:") {
            throw new Error("Invalid upstream origin");
        }
    } catch {
        return respond(
            request,
            JSON.stringify({ error: "Invalid upstream configuration" }),
            500
        );
    }

    const upstreamUrl = new URL(path, origin);
    for (const [key, value] of requestUrl.searchParams) {
        if (key !== "path" && key !== "method") {
            upstreamUrl.searchParams.append(key, value);
        }
    }

    const headers = new Headers();
    copyHeaders(request.headers, headers, new Set(["content-length"]));

    let body;
    if (method === "PUT" || method === "POST") {
        try {
            body = await readLimitedBody(request);
        } catch (error) {
            return respond(
                request,
                JSON.stringify({
                    error: error.message === "BODY_TOO_LARGE"
                        ? "Request body too large"
                        : "Unable to read request body"
                }),
                error.message === "BODY_TOO_LARGE" ? 413 : 400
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

        if (upstream.status >= 300 && upstream.status < 400) {
            return respond(
                request,
                JSON.stringify({
                    error: "Unexpected upstream redirect",
                    status: upstream.status,
                    location: upstream.headers.get("location")
                }),
                502
            );
        }

        const responseHeaders = new Headers();
        copyHeaders(upstream.headers, responseHeaders, new Set(["content-encoding", "content-length"]));

        for (const [name, value] of Object.entries(getCorsHeaders(request))) {
            responseHeaders.set(name, value);
        }

        if (typeof upstream.headers.getSetCookie === "function") {
            responseHeaders.delete("set-cookie");
            for (const cookie of upstream.headers.getSetCookie()) {
                responseHeaders.append("Set-Cookie", rewriteSetCookie(cookie));
            }
        }

        const rawText = await upstream.text();
        const responseBody = rawText || JSON.stringify({
            upstreamStatus: upstream.status,
            upstreamUrl: upstreamUrl.toString(),
            note: "Upstream returned an empty body"
        });

        if (!rawText) {
            responseHeaders.set("Content-Type", "application/json; charset=utf-8");
        }

        return new Response(responseBody, {
            status: upstream.status,
            headers: responseHeaders
        });
    } catch (err) {
        return respond(
            request,
            JSON.stringify({
                error: "Cookie Cloud upstream unavailable",
                detail: err.message
            }),
            502
        );
    }
};
