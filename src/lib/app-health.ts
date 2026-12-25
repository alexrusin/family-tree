import { freemem, totalmem } from "node:os";
import { getAppVersion } from "@/lib/app-version";
import { logInfo, logWarn } from "@/lib/logger";

const HEALTH_INTERVAL_MS = 5 * 60 * 1000;

const EXPECTED_SETTINGS = [
  "DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "TURNSTILE_SECRET_KEY",
  "MAILTRAP_TOKEN",
  "MAILTRAP_FROM_EMAIL",
  "S3_BUCKET",
  "OPENAI_API_KEY",
] as const;

function toMb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

function uptimeSec(): number {
  return Math.round(process.uptime());
}

function logStart(): void {
  // Names only, never values. docker-compose passes an unset variable as an
  // empty string, so empty counts as missing.
  const missingSettings = EXPECTED_SETTINGS.filter((name) => !process.env[name]);
  const log = missingSettings.length > 0 ? logWarn : logInfo;
  log("app.start", {
    version: getAppVersion(),
    nodeVersion: process.version,
    missingSettings,
  });
}

function logHealth(): void {
  const { rss, heapUsed } = process.memoryUsage();
  logInfo("app.health", {
    rssMb: toMb(rss),
    heapUsedMb: toMb(heapUsed),
    freeMemMb: toMb(freemem()),
    totalMemMb: toMb(totalmem()),
    uptimeSec: uptimeSec(),
  });
}

/** Logs the start, the stop and the periodic memory state of this server process. */
export function startAppHealth(): void {
  logStart();

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    // Log only: Next.js has its own handler that closes the server and exits.
    process.once(signal, () => {
      logInfo("app.stop", { signal, uptimeSec: uptimeSec() });
    });
  }

  setInterval(logHealth, HEALTH_INTERVAL_MS).unref();
}
