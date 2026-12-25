import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { getSessionMock, createTreeMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  createTreeMock: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: getSessionMock } },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { familyTree: { create: createTreeMock } },
}));

const { POST } = await import("./route");

describe("POST /api/trees/create", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionMock.mockResolvedValue({ user: { id: "u1" } });
  });

  it("creates the tree and logs tree.created without its name", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    createTreeMock.mockResolvedValue({ id: "t1", name: "Smith Family" });

    const response = await POST(
      new NextRequest("http://localhost/api/trees/create", {
        method: "POST",
        body: JSON.stringify({ name: "Smith Family" }),
      }),
    );

    expect(response.status).toBe(201);
    const lines = logSpy.mock.calls.map(([line]) => line as string);
    expect(lines.map((line) => JSON.parse(line))).toContainEqual({
      level: "info",
      event: "tree.created",
      treeId: "t1",
      userId: "u1",
    });
    expect(lines.join("\n")).not.toContain("Smith");
    logSpy.mockRestore();
  });
});
