import { randomUUID } from "crypto";
import { readdirSync } from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { generateInvitationToken } from "@/lib/tree-domain/invitation-token";
import { generateShareToken } from "@/lib/tree-utils";
import { toRoutePattern, withRequestLog } from "./request-log";

const logSpy = vi.spyOn(console, "log");
const warnSpy = vi.spyOn(console, "warn");
const errorSpy = vi.spyOn(console, "error");
const spies = [logSpy, warnSpy, errorSpy];

beforeEach(() => {
  vi.useFakeTimers();
  for (const spy of spies) spy.mockReset().mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

function events() {
  return spies.flatMap((spy) =>
    spy.mock.calls.map(([line]) => JSON.parse(line as string)),
  );
}

function request(pathname: string, method = "GET") {
  return new NextRequest(`http://localhost${pathname}`, { method });
}

describe("toRoutePattern", () => {
  it("replaces tree IDs, invitation tokens and share tokens", () => {
    const treeId = randomUUID();
    const letters = "abcdefghijklmnopqrstuvwxyzABCDEFGH";

    expect(toRoutePattern(`/api/trees/${treeId}/members`)).toBe(
      "/api/trees/[id]/members",
    );
    expect(
      toRoutePattern(`/api/invitations/${generateInvitationToken()}/accept`),
    ).toBe("/api/invitations/[id]/accept");
    expect(toRoutePattern(`/api/public-tree/${generateShareToken()}`)).toBe(
      "/api/public-tree/[id]",
    );
    // A token can have no digit; its length alone must then hide it.
    expect(toRoutePattern(`/api/public-tree/${letters.slice(0, 22)}`)).toBe(
      "/api/public-tree/[id]",
    );
  });

  it("drops the query string and the fragment", () => {
    expect(toRoutePattern("/api/account?token=secret#x")).toBe("/api/account");
  });

  it("keeps every static API segment", () => {
    const apiDir = path.resolve(__dirname, "../app/api");
    const segments = readdirSync(apiDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("["))
      .map((entry) => entry.name);

    expect(segments.length).toBeGreaterThan(10);
    for (const segment of segments) {
      expect(toRoutePattern(`/api/${segment}`)).toBe(`/api/${segment}`);
    }
  });
});

describe("withRequestLog", () => {
  it("logs one info event with method, route, status, duration and user", async () => {
    const handler = withRequestLog(async (_request, scope) => {
      scope.userId = "u1";
      vi.advanceTimersByTime(25);
      return Response.json({ ok: true }, { status: 201 });
    });

    const response = await handler(request("/api/trees/t1/members?q=x", "POST"));

    expect(response.status).toBe(201);
    expect(events()).toEqual([
      {
        level: "info",
        event: "api.request",
        method: "POST",
        route: "/api/trees/[id]/members",
        status: 201,
        durationMs: 25,
        userId: "u1",
      },
    ]);
  });

  it.each([
    [404, "warn"],
    [500, "error"],
  ])("logs a returned %i as %s with its error code and an intact body", async (status, level) => {
    const handler = withRequestLog(async () =>
      Response.json({ errorCode: "ERR_NOT_FOUND" }, { status }),
    );

    const response = await handler(request("/api/account"));

    await expect(response.json()).resolves.toEqual({
      errorCode: "ERR_NOT_FOUND",
    });
    expect(events()).toEqual([
      expect.objectContaining({ level, status, errorCode: "ERR_NOT_FOUND" }),
    ]);
  });

  it("logs only a value shaped like an error code", async () => {
    const handler = withRequestLog(async () =>
      Response.json({ errorCode: "Bad photo of Jane" }, { status: 400 }),
    );

    await handler(request("/api/account"));

    expect(events()[0]).not.toHaveProperty("errorCode");
  });

  it.each([
    ["a successful JSON response", () => Response.json({ errorCode: "ERR_X" })],
    ["an error response that is not JSON", () => new Response("no", { status: 502 })],
  ])("does not read the body of %s", async (_name, makeResponse) => {
    const response = makeResponse();
    const cloneSpy = vi.spyOn(response, "clone");

    await withRequestLog(async () => response)(request("/api/account"));

    expect(cloneSpy).not.toHaveBeenCalled();
    expect(events()).toHaveLength(1);
  });

  it("returns the response when the error body is malformed or already read", async () => {
    const malformed = new Response("{", {
      status: 400,
      headers: { "content-type": "application/json" },
    });
    const consumed = Response.json({ errorCode: "ERR_X" }, { status: 400 });
    await consumed.text();

    for (const response of [malformed, consumed]) {
      await expect(
        withRequestLog(async () => response)(request("/api/account")),
      ).resolves.toBe(response);
    }
    expect(events()).toHaveLength(2);
  });

  it("logs a thrown error as a 500 and rethrows it", async () => {
    const boom = new Error("boom");
    const handler = withRequestLog(async () => {
      throw boom;
    });

    await expect(handler(request("/api/account"))).rejects.toBe(boom);

    expect(events()).toEqual([
      expect.objectContaining({
        level: "error",
        event: "api.request",
        status: 500,
      }),
    ]);
  });

  it("logs an unexpected error with the same method and route", async () => {
    const handler = withRequestLog(async (_request, scope) => {
      scope.logUnexpectedError(new Error("boom"));
      return Response.json({ errorCode: "ERR_INTERNAL" }, { status: 500 });
    });

    await handler(request("/api/trees/t1", "DELETE"));

    const same = { level: "error", method: "DELETE", route: "/api/trees/[id]" };
    expect(events()).toEqual([
      {
        ...same,
        event: "request.error",
        error: expect.objectContaining({ message: "boom" }),
      },
      expect.objectContaining({ ...same, event: "api.request", status: 500 }),
    ]);
  });

  describe.each([
    "/api/users/u1/avatar",
    "/api/trees/t1/members/m1/photo",
    "/api/trees/t1/family-pictures/fp1/image?v=2",
  ])("image request %s", (pathname) => {
    function serve(ms: number, status = 200, method = "GET") {
      return withRequestLog(async () => {
        vi.advanceTimersByTime(ms);
        return new Response(null, { status });
      })(request(pathname, method));
    }

    it("is logged only when it is slow or fails", async () => {
      await serve(1000);
      expect(events()).toEqual([]);

      await serve(1001);
      expect(events()).toHaveLength(1);

      await serve(1, 404);
      expect(events()).toHaveLength(2);
    });
  });

  it("logs a fast avatar upload and a fast Family Picture download", async () => {
    const handler = withRequestLog(async () => new Response(null));

    await handler(request("/api/account/avatar", "PATCH"));
    await handler(request("/api/trees/t1/family-pictures/fp1/download"));

    expect(events()).toHaveLength(2);
  });
});
