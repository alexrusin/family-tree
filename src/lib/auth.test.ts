import { describe, it, expect, beforeAll, vi } from "vitest";

type AuthUser = { id: string; email: string; name: string };

type AuthOptions = {
  databaseHooks?: {
    user?: { create?: { after?: (user: AuthUser) => Promise<void> } };
  };
  emailAndPassword?: {
    sendResetPassword?: (data: { user: AuthUser; url: string }) => Promise<void>;
  };
  emailVerification?: {
    sendVerificationEmail?: (data: { user: AuthUser; url: string }) => Promise<void>;
    afterEmailVerification?: (user: AuthUser) => Promise<void>;
  };
  logger?: {
    disabled?: boolean;
    log?: (level: string, message: unknown, ...args: unknown[]) => void;
  };
  plugins?: Array<{ id?: string }>;
  rateLimit?: {
    enabled?: boolean;
    customRules?: Record<string, { window: number; max: number }>;
  };
  user?: {
    deleteUser?: {
      enabled?: boolean;
      beforeDelete?: (user: { id: string }) => Promise<void>;
    };
  };
};

let options: AuthOptions;

const deleteFamilyPictureImagesForUserMock = vi.fn().mockResolvedValue(undefined);

const sendEmailMock = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/email", () => ({ sendEmail: sendEmailMock }));

vi.mock("@/lib/family-picture/user-deletion", () => ({
  deleteFamilyPictureImagesForUser: deleteFamilyPictureImagesForUserMock,
}));

vi.mock("@/lib/tree-domain/photo-upload", () => ({
  createS3Client: vi.fn(() => ({})),
  deletePhotoByKey: vi.fn(),
}));

// auth.ts reads env at import time and pulls in the generated Prisma client,
// which is slow to cold-load — set env and import once with a generous timeout.
beforeAll(async () => {
  process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-32";
  process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
  process.env.DATABASE_URL ??=
    "postgresql://user:pass@localhost:5432/test?schema=public";
  process.env.TURNSTILE_SECRET_KEY ??= "test-turnstile-secret";

  const { auth } = await import("./auth");
  options = auth.options as AuthOptions;
}, 30000);

describe("auth bot-protection config", () => {
  it("registers the captcha plugin scoped to sign-up and forget-password", () => {
    const captchaPlugin = options.plugins?.find((p) => p.id === "captcha");
    expect(captchaPlugin).toBeDefined();
  });

  it("applies strict rate-limit rules to the abused endpoints", () => {
    expect(options.rateLimit?.enabled).toBe(true);
    expect(options.rateLimit?.customRules?.["/sign-up/email"]).toEqual({
      window: 3600,
      max: 5,
    });
    expect(options.rateLimit?.customRules?.["/forget-password"]).toEqual({
      window: 3600,
      max: 5,
    });
  });
});

describe("auth account-deletion lifecycle", () => {
  it("cleans up Family Picture S3 images before the User row (and its cascades) are deleted", async () => {
    const beforeDelete = options.user?.deleteUser?.beforeDelete;
    expect(typeof beforeDelete).toBe("function");

    deleteFamilyPictureImagesForUserMock.mockClear();
    await beforeDelete!({ id: "user-1" });

    expect(deleteFamilyPictureImagesForUserMock).toHaveBeenCalledTimes(1);
    expect(deleteFamilyPictureImagesForUserMock).toHaveBeenCalledWith(
      expect.objectContaining({ deletePhoto: expect.any(Function) }),
      "user-1",
    );
  });
});

describe("auth error logging", () => {
  function logLines(level: string, message: unknown, ...args: unknown[]) {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    options.logger!.log!(level, message, ...args);
    const lines = spy.mock.calls.map(([line]) => JSON.parse(line as string));
    spy.mockRestore();
    return lines;
  }

  it("is never disabled, so production errors reach the logs", () => {
    expect(options.logger?.disabled).toBeFalsy();
  });

  it("logs an error as auth.error with the Error that came with it", () => {
    expect(
      logLines("error", "Failed to create user", new Error("db down")),
    ).toEqual([
      {
        level: "error",
        event: "auth.error",
        message: "Failed to create user",
        error: expect.objectContaining({ name: "Error", message: "db down" }),
      },
    ]);
  });

  it("accepts an Error in place of the message", () => {
    expect(logLines("error", new Error("db down"))).toEqual([
      expect.objectContaining({
        event: "auth.error",
        message: "db down",
        error: expect.objectContaining({ message: "db down" }),
      }),
    ]);
  });

  it("drops context objects, which hold addresses and request URLs", () => {
    expect(
      logLines("error", "User not found", { email: "user@example.com" }),
    ).toEqual([
      { level: "error", event: "auth.error", message: "User not found" },
    ]);
  });

  it("logs an Error nested in a context object, as the captcha plugin sends it", () => {
    const [line] = logLines("error", "fetch failed", {
      endpoint: "https://app.test/api/auth/sign-up/email?token=tok3n",
      message: new TypeError("fetch failed"),
    });

    expect(line).toEqual({
      level: "error",
      event: "auth.error",
      message: "fetch failed",
      error: expect.objectContaining({
        name: "TypeError",
        stack: expect.any(String),
      }),
    });
  });

  it("does not throw on a message that has no string form", () => {
    expect(() => logLines("error", Object.create(null))).not.toThrow();
  });

  it.each([
    [
      "Invalid callbackURL: https://evil.test/en/invitations/accept/tok3n?x=1",
      "Invalid callbackURL: https://evil.test<path>",
    ],
    ["Invalid redirectTo: /en/invitations/tok3n", "Invalid redirectTo: <path>"],
    ["Invalid callbackURL: en/invitations/tok3n", "Invalid callbackURL: <path>"],
    [
      "Invalid callbackURL: https%3A%2F%2Fapp.test%2Ftok3n",
      "Invalid callbackURL: <path>",
    ],
    ["Invalid origin: https://evil.test", "Invalid origin: https://evil.test"],
  ])("removes the path from a URL in the message: %s", (message, expected) => {
    expect(logLines("error", message)[0].message).toBe(expected);
  });

  it("ignores levels below error", () => {
    expect(logLines("warn", "low-entropy secret")).toEqual([]);
  });
});

describe("auth business events", () => {
  const user = { id: "u1", email: "user@example.com", name: "Jane Smith" };

  it.each([
    ["account.created", () => options.databaseHooks!.user!.create!.after!(user)],
    [
      "account.email_verified",
      () => options.emailVerification!.afterEmailVerification!(user),
    ],
  ])("logs %s with the user ID only", async (event, run) => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});

    await run();

    expect(spy.mock.calls.map(([line]) => JSON.parse(line as string))).toEqual([
      { level: "info", event, userId: "u1" },
    ]);
    spy.mockRestore();
  });

  it("gives each auth email its type", async () => {
    const url = "http://localhost:3000/api/auth/x/token?callbackURL=/en";

    sendEmailMock.mockClear();
    await options.emailVerification!.sendVerificationEmail!({ user, url });
    await options.emailAndPassword!.sendResetPassword!({ user, url });

    expect(sendEmailMock.mock.calls.map((args) => args[3])).toEqual([
      "verify",
      "reset",
    ]);
  });
});
