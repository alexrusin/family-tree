import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// These routes work without `withSession`, so each one must opt in to
// `api.request`. Every database call fails here, which drives the unexpected
// error path of each route.
const { getSessionMock, prismaMock } = vi.hoisted(() => {
  const fail = () => Promise.reject(new Error("db down"));
  const model = { findUnique: fail, findFirst: fail };
  return {
    getSessionMock: vi.fn(),
    prismaMock: {
      familyTree: model,
      treeMember: model,
      invitation: model,
      pendingEmailChange: model,
      $transaction: fail,
    },
  };
});

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: getSessionMock } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/generated/prisma/client", () => ({
  Prisma: { PrismaClientKnownRequestError: class extends Error {} },
  PrismaClient: vi.fn(function PrismaClientMock() {
    return prismaMock;
  }),
}));
vi.mock("@prisma/adapter-pg", () => ({ PrismaPg: vi.fn(function () {}) }));

const importRoute = await import("./trees/import/route");
const acceptRoute = await import("./invitations/[token]/accept/route");
const publicTreeRoute = await import("./public-tree/[shareToken]/route");
const photoRoute = await import("./trees/[treeId]/members/[memberId]/photo/route");
const verifyRoute = await import("./account/email-change/verify/route");

const SECRET = "abcdefghijklmnopqrstuvwxyz";

function request(method: string, pathname: string, body?: BodyInit) {
  return new NextRequest(`http://localhost${pathname}`, { method, body });
}

function gedcomForm() {
  const form = new FormData();
  form.set("file", new File(["0 HEAD\n0 @I1@ INDI\n1 NAME A /B/\n0 TRLR"], "a.ged"));
  return form;
}

const cases = [
  {
    method: "POST",
    route: "/api/trees/import",
    userId: "u1",
    call: () =>
      importRoute.POST(request("POST", "/api/trees/import", gedcomForm())),
  },
  {
    method: "POST",
    route: "/api/invitations/[id]/accept",
    userId: "u1",
    call: () =>
      acceptRoute.POST(request("POST", `/api/invitations/${SECRET}/accept`), {
        params: Promise.resolve({ token: SECRET }),
      }),
  },
  {
    method: "GET",
    route: "/api/public-tree/[id]",
    userId: undefined,
    call: () =>
      publicTreeRoute.GET(request("GET", `/api/public-tree/${SECRET}`), {
        params: Promise.resolve({ shareToken: SECRET }),
      }),
  },
  {
    method: "GET",
    route: "/api/trees/[id]/members/[id]/photo",
    userId: "u1",
    call: () =>
      photoRoute.GET(request("GET", "/api/trees/t1/members/m1/photo"), {
        params: Promise.resolve({ treeId: "t1", memberId: "m1" }),
      }),
  },
  {
    method: "POST",
    route: "/api/account/email-change/verify",
    userId: undefined,
    call: () =>
      verifyRoute.POST(
        request(
          "POST",
          "/api/account/email-change/verify",
          JSON.stringify({ token: SECRET }),
        ),
      ),
  },
];

describe("api.request for routes without withSession", () => {
  const errorSpy = vi.spyOn(console, "error");

  beforeEach(() => {
    errorSpy.mockReset().mockImplementation(() => {});
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "user@example.com" },
    });
  });

  it.each(cases)("$method $route logs the error and the request", async ({ method, route, userId, call }) => {
    const response = await call();

    expect(response.status).toBe(500);
    const lines = errorSpy.mock.calls.map(([line]) => line as string);
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        level: "error",
        event: "request.error",
        method,
        route,
        error: expect.objectContaining({ message: "db down" }),
      },
      {
        level: "error",
        event: "api.request",
        method,
        route,
        status: 500,
        durationMs: expect.any(Number),
        errorCode: "ERR_INTERNAL",
        ...(userId ? { userId } : {}),
      },
    ]);
    expect(lines.join("\n")).not.toContain(SECRET);
  });
});
