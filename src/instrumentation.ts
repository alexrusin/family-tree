import type { Instrumentation } from "next";
import { logError } from "@/lib/logger";

export async function register(): Promise<void> {
  // Next.js calls `register` in every runtime; `app-health` needs Node.js APIs.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startAppHealth } = await import("@/lib/app-health");
    startAppHealth();
  }
}

export const onRequestError: Instrumentation.onRequestError = (
  error,
  request,
  context,
) => {
  // Next.js prints the error, its stack and its digest just before this call, so
  // the digest is enough to match the two. `request.path` and `request.headers`
  // can contain tokens: do not log them.
  logError("request.error", {
    method: request.method,
    route: context.routePath,
    routeType: context.routeType,
    digest: (error as { digest?: string } | null)?.digest,
  });
};
