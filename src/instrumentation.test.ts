import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequestError, register } from "./instrumentation";

const SETTINGS = [
  "DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "TURNSTILE_SECRET_KEY",
  "MAILTRAP_TOKEN",
  "MAILTRAP_FROM_EMAIL",
  "S3_BUCKET",
  "OPENAI_API_KEY",
];

const logSpy = vi.spyOn(console, "log");
const warnSpy = vi.spyOn(console, "warn");
const onceSpy = vi.spyOn(process, "once");
const exitSpy = vi.spyOn(process, "exit");

function events(spy: typeof logSpy) {
  return spy.mock.calls.map(([line]) => JSON.parse(line as string));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  logSpy.mockImplementation(() => {});
  warnSpy.mockImplementation(() => {});
  // Capture the handlers instead of attaching them to the test process.
  onceSpy.mockImplementation(() => process);
  exitSpy.mockImplementation(() => undefined as never);
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("APP_VERSION", "1.2.3");
  for (const name of SETTINGS) vi.stubEnv(name, `value-of-${name}`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("register", () => {
  it("does nothing outside the Node.js runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");

    await register();

    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(onceSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("logs app.start with the versions when every setting is present", async () => {
    await register();

    expect(events(logSpy)).toEqual([
      {
        level: "info",
        event: "app.start",
        version: "1.2.3",
        nodeVersion: process.version,
        missingSettings: [],
      },
    ]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("logs app.start as a warning with the names, never the values, of missing settings", async () => {
    // docker-compose passes an unset variable as an empty string.
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("S3_BUCKET", undefined);

    await register();

    expect(events(warnSpy)).toEqual([
      expect.objectContaining({
        event: "app.start",
        missingSettings: ["S3_BUCKET", "OPENAI_API_KEY"],
      }),
    ]);
    expect(warnSpy.mock.calls[0][0]).not.toContain("value-of-");
  });

  it.each(["SIGTERM", "SIGINT"])("only logs app.stop on %s", async (signal) => {
    await register();
    logSpy.mockClear();

    const handler = onceSpy.mock.calls.find(([name]) => name === signal)![1];
    handler(signal);

    expect(events(logSpy)).toEqual([
      {
        level: "info",
        event: "app.stop",
        signal,
        uptimeSec: expect.any(Number),
      },
    ]);
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it("logs app.health every 5 minutes on a timer that does not hold the process open", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    await register();
    logSpy.mockClear();

    vi.advanceTimersByTime(5 * 60 * 1000 - 1);
    expect(logSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(events(logSpy)).toEqual([
      {
        level: "info",
        event: "app.health",
        rssMb: expect.any(Number),
        heapUsedMb: expect.any(Number),
        freeMemMb: expect.any(Number),
        totalMemMb: expect.any(Number),
        uptimeSec: expect.any(Number),
      },
    ]);
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(logSpy).toHaveBeenCalledTimes(2);
    expect(setIntervalSpy.mock.results[0].value.hasRef()).toBe(false);
  });
});

describe("onRequestError", () => {
  it("logs the route pattern and digest, never the real path, headers or stack", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await onRequestError(
      Object.assign(new Error("boom"), { digest: "12345" }),
      {
        path: "/en/invitations/accept/tok3n?x=1",
        method: "GET",
        headers: { cookie: "session=tok3n" },
      },
      {
        routerKind: "App Router",
        routePath: "/[lang]/invitations/accept/[token]",
        routeType: "render",
        renderSource: "react-server-components",
        revalidateReason: undefined,
      },
    );

    expect(events(errorSpy)).toEqual([
      {
        level: "error",
        event: "request.error",
        method: "GET",
        route: "/[lang]/invitations/accept/[token]",
        routeType: "render",
        digest: "12345",
      },
    ]);
    errorSpy.mockRestore();
  });
});
