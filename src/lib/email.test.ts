import { describe, it, expect, vi, afterEach } from "vitest";

const mockSend = vi.fn().mockResolvedValue(undefined);
const MockMailtrapClient = vi.fn(function () {
  return { send: mockSend };
});

vi.mock("mailtrap", () => ({
  MailtrapClient: MockMailtrapClient,
}));

// Import after mocking
const { sendEmail } = await import("./email");

const BASE_ENV = {
  MAILTRAP_TOKEN: "test-token",
  MAILTRAP_FROM_EMAIL: "no-reply@example.com",
  MAILTRAP_INBOX_ID: "42",
};

const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("sendEmail", () => {
  it("uses sandbox mode with correct inboxId when NODE_ENV is not production", async () => {
    vi.stubEnv("NODE_ENV", "test");
    for (const [k, v] of Object.entries(BASE_ENV)) vi.stubEnv(k, v);

    await sendEmail("user@example.com", "Hello", "<p>Hi</p>", "verify");

    expect(MockMailtrapClient).toHaveBeenCalledWith({
      token: "test-token",
      sandbox: true,
      testInboxId: 42,
    });
  });

  it("uses production mode when NODE_ENV is production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const [k, v] of Object.entries(BASE_ENV)) vi.stubEnv(k, v);

    await sendEmail("user@example.com", "Hello", "<p>Hi</p>", "verify");

    expect(MockMailtrapClient).toHaveBeenCalledWith({
      token: "test-token",
      sandbox: false,
      testInboxId: undefined,
    });
  });

  it("passes to, subject, and html to the Mailtrap client", async () => {
    vi.stubEnv("NODE_ENV", "test");
    for (const [k, v] of Object.entries(BASE_ENV)) vi.stubEnv(k, v);

    await sendEmail("recipient@example.com", "My Subject", "<b>Body</b>", "verify");

    expect(mockSend).toHaveBeenCalledWith({
      from: { email: "no-reply@example.com" },
      to: [{ email: "recipient@example.com" }],
      subject: "My Subject",
      html: "<b>Body</b>",
    });
  });

  it("propagates errors thrown by the Mailtrap client", async () => {
    vi.stubEnv("NODE_ENV", "test");
    for (const [k, v] of Object.entries(BASE_ENV)) vi.stubEnv(k, v);

    const error = new Error("Mailtrap API error");
    mockSend.mockRejectedValue(error);

    await expect(
      sendEmail("user@example.com", "Hello", "<p>Hi</p>", "verify")
    ).rejects.toThrow("Mailtrap API error");
  });

  it("logs email.sent with the message IDs, not the address or the whole response", async () => {
    vi.stubEnv("NODE_ENV", "test");
    for (const [k, v] of Object.entries(BASE_ENV)) vi.stubEnv(k, v);
    mockSend.mockResolvedValue({
      success: true,
      message_ids: ["msg-1"],
      extra: "response detail",
    });

    await sendEmail("user@example.com", "Hello", "<p>Hi</p>", "verify");

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(logSpy.mock.calls[0][0])).toEqual({
      level: "info",
      event: "email.sent",
      type: "verify",
      attempt: 1,
      messageIds: ["msg-1"],
    });
  });

  it("logs email.failed when the mail settings are missing", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MAILTRAP_TOKEN", "");
    vi.stubEnv("MAILTRAP_FROM_EMAIL", "no-reply@example.com");

    await expect(
      sendEmail("user@example.com", "Hello", "<p>Hi</p>", "invitation"),
    ).rejects.toThrow("MAILTRAP_TOKEN");

    expect(errorSpy.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      expect.objectContaining({
        event: "email.failed",
        type: "invitation",
        attempts: 0,
      }),
    ]);
  });

  it("logs each retry and the final failure, with no address in the logs or the thrown error", async () => {
    vi.stubEnv("NODE_ENV", "test");
    for (const [k, v] of Object.entries(BASE_ENV)) vi.stubEnv(k, v);
    mockSend.mockRejectedValue(new Error("user@example.com is suppressed"));

    const thrown: Error = await sendEmail(
      "user@example.com",
      "Hello",
      "<p>Hi</p>",
      "verify",
    ).then(
      () => expect.unreachable("sendEmail must reject"),
      (error) => error,
    );

    expect(warnSpy.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      expect.objectContaining({ event: "email.retry", type: "verify", attempt: 1 }),
      expect.objectContaining({ event: "email.retry", type: "verify", attempt: 2 }),
    ]);
    expect(errorSpy.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      expect.objectContaining({ event: "email.failed", type: "verify", attempts: 3 }),
    ]);
    const logged = [...warnSpy.mock.calls, ...errorSpy.mock.calls].join("\n");
    expect(logged).not.toContain("user@example.com");
    expect(`${thrown.message}\n${thrown.stack}`).not.toContain("user@example.com");
    expect(thrown.message).toContain("is suppressed");
  });
});
