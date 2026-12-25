import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logError, logInfo, logWarn, maskEmails } from "./logger";

const logSpy = vi.spyOn(console, "log");
const warnSpy = vi.spyOn(console, "warn");
const errorSpy = vi.spyOn(console, "error");

beforeEach(() => {
  for (const spy of [logSpy, warnSpy, errorSpy]) {
    spy.mockReset();
    spy.mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.clearAllMocks();
});

function lastLine(spy: typeof logSpy): string {
  const args = spy.mock.lastCall;
  expect(args).toHaveLength(1);
  return args![0] as string;
}

describe("logger", () => {
  it("writes one JSON line per event to the console method for its level", () => {
    logInfo("app.start", { version: "1.2.3", missing: ["A", "B"] });
    logWarn("email.retry", { attempt: 1 });
    logError("picture.failed", { message: "line one\nline two" });

    expect(JSON.parse(lastLine(logSpy))).toEqual({
      level: "info",
      event: "app.start",
      version: "1.2.3",
      missing: ["A", "B"],
    });
    expect(JSON.parse(lastLine(warnSpy))).toEqual({
      level: "warn",
      event: "email.retry",
      attempt: 1,
    });
    expect(lastLine(errorSpy)).not.toContain("\n");
    expect(JSON.parse(lastLine(errorSpy))).toEqual({
      level: "error",
      event: "picture.failed",
      message: "line one\nline two",
    });
  });

  it("does not let a field replace the level or the event name", () => {
    logInfo("app.start", { level: "x", event: "y" });

    expect(JSON.parse(lastLine(logSpy))).toEqual({
      level: "info",
      event: "app.start",
    });
  });

  it("serializes an Error as name, message, code and stack only", () => {
    const error = Object.assign(new TypeError("boom"), {
      code: "P2002",
      request: { headers: { authorization: "secret" } },
    });

    logError("picture.crashed", { error });

    expect(JSON.parse(lastLine(errorSpy)).error).toEqual({
      name: "TypeError",
      message: "boom",
      code: "P2002",
      stack: expect.stringContaining("TypeError: boom"),
    });
  });

  it.each(["Jane Smith", '{"name":"Jane Smith",\n"bio": Jane}'])(
    "does not repeat the body that a JSON parse error quotes: %s",
    async (body) => {
      const error = await new Response(body).json().catch((e: unknown) => e);
      expect((error as Error).message).toContain("Jane");

      logError("request.error", { error });

      const line = lastLine(errorSpy);
      expect(line).not.toContain("Jane");
      expect(JSON.parse(line).error).toMatchObject({
        name: "SyntaxError",
        message: "Invalid JSON",
        stack: expect.stringContaining("SyntaxError: Invalid JSON"),
      });
    },
  );

  it("masks email addresses in strings, nested values and Errors", () => {
    logError("email.failed", {
      note: "to alex.smith+tag@example.co.uk now",
      nested: { list: ["bob@example.com"] },
      error: new Error("rejected carol@example.com"),
    });

    const line = lastLine(errorSpy);
    expect(line).not.toMatch(/alex\.smith|bob@|carol|example/);
    const parsed = JSON.parse(line);
    expect(parsed.note).toBe("to <email> now");
    expect(parsed.nested.list).toEqual(["<email>"]);
    expect(parsed.error.message).toBe("rejected <email>");
  });

  it("does not throw on values it cannot serialize, and keeps the other fields", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const throwing = {
      toJSON() {
        throw new Error("no");
      },
    };

    expect(() =>
      logError("x.y", { circular, throwing, big: BigInt(1), kept: 7 }),
    ).not.toThrow();

    expect(JSON.parse(lastLine(errorSpy))).toEqual({
      level: "error",
      event: "x.y",
      circular: "[unserializable]",
      throwing: "[unserializable]",
      big: "[unserializable]",
      kept: 7,
    });
  });

  it("does not throw when the console itself throws", () => {
    logSpy.mockImplementation(() => {
      throw new Error("EPIPE");
    });

    expect(() => logInfo("app.health")).not.toThrow();
  });
});

describe("maskEmails", () => {
  it.each([
    ["o'brien@example.com", "<email>"],
    ["иван@пример.рф", "<email>"],
    ["?email=user%40example.com&x=1", "?email=<email>&x=1"],
    ["<user@example.com>", "<<email>>"],
  ])("masks %s", (input, expected) => {
    expect(maskEmails(input)).toBe(expected);
  });

  it("leaves scoped package paths in a stack trace alone", () => {
    const frame = "at x (/app/node_modules/@aws-sdk/client-s3/dist/index.js:1:2)";
    expect(maskEmails(frame)).toBe(frame);
  });
});
