import type { NextRequest } from "next/server";
import { logError, logInfo, logWarn } from "@/lib/logger";

const SLOW_IMAGE_MS = 1000;

// Pages load many of these at once, so a fast success is only noise.
const IMAGE_PATHS = [
  /^\/api\/users\/[^/]+\/avatar$/,
  /^\/api\/trees\/[^/]+\/members\/[^/]+\/photo$/,
  /^\/api\/trees\/[^/]+\/family-pictures\/[^/]+\/image$/,
];

/**
 * Replaces each path segment that can be an ID or a secret token. Real URLs
 * must never reach the logs: invitation and share URLs contain tokens.
 */
export function toRoutePattern(pathname: string): string {
  return pathname
    .split(/[?#]/)[0]
    .split("/")
    .map((segment) => (/\d/.test(segment) || segment.length > 20 ? "[id]" : segment))
    .join("/");
}

export interface RequestScope {
  /** Set by the handler when it knows the session, for `api.request`. */
  userId?: string;
  /** Logs an error that the handler turns into a 500 response. */
  logUnexpectedError: (error: unknown) => void;
}

async function readErrorCode(response: Response): Promise<string | undefined> {
  const contentType = response.headers.get("content-type") ?? "";
  if (response.status < 400 || !contentType.includes("application/json")) {
    return undefined;
  }
  try {
    const { errorCode } = await response.clone().json();
    // Some routes copy an error message into `errorCode`, so check the shape.
    return typeof errorCode === "string" && /^ERR_[A-Z0-9_]+$/.test(errorCode)
      ? errorCode
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Logs one `api.request` for each call of a route handler. `withSession`
 * applies it; only a route that does not use `withSession` calls it directly.
 *
 * The duration ends when the handler returns its response. It does not include
 * the time to send a streamed body.
 */
export function withRequestLog<Args extends unknown[]>(
  handler: (
    request: NextRequest,
    scope: RequestScope,
    ...args: Args
  ) => Promise<Response>,
) {
  return async (request: NextRequest, ...args: Args): Promise<Response> => {
    const startedAt = Date.now();
    const { method } = request;
    const { pathname } = new URL(request.url);
    const route = toRoutePattern(pathname);
    const scope: RequestScope = {
      logUnexpectedError: (error) =>
        logError("request.error", { method, route, error }),
    };

    let response: Response;
    try {
      response = await handler(request, scope, ...args);
    } catch (error) {
      // Next.js makes this a 500, and prints the error itself.
      logError("api.request", {
        method,
        route,
        status: 500,
        durationMs: Date.now() - startedAt,
        userId: scope.userId,
      });
      throw error;
    }

    const durationMs = Date.now() - startedAt;
    const { status } = response;
    const isFastImage =
      method === "GET" &&
      status < 400 &&
      durationMs <= SLOW_IMAGE_MS &&
      IMAGE_PATHS.some((path) => path.test(pathname));
    if (isFastImage) {
      return response;
    }

    const log = status >= 500 ? logError : status >= 400 ? logWarn : logInfo;
    log("api.request", {
      method,
      route,
      status,
      durationMs,
      userId: scope.userId,
      errorCode: await readErrorCode(response),
    });
    return response;
  };
}
