import { beforeEach, expect, it, vi } from "vitest";

const sendEmailMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email", () => ({ sendEmail: sendEmailMock }));

const { sendInvitationEmail } = await import("./invitation-email");
const { sendPendingEmailChangeEmail } = await import("./pending-email-change-email");
const { sendIssueReportNotification } = await import("./issue-report-email");

beforeEach(() => {
  sendEmailMock.mockReset();
  vi.stubEnv("ISSUE_REPORT_NOTIFY_EMAIL", "support@example.com");
});

it.each([
  [
    "invitation",
    () =>
      sendInvitationEmail({
        locale: "en",
        inviterName: "Sarah",
        treeName: "Smith",
        acceptUrl: "https://app.local/x",
        role: "editor",
        message: null,
        to: "a@example.com",
      }),
  ],
  [
    "email_change",
    () =>
      sendPendingEmailChangeEmail({
        locale: "en",
        verifyUrl: "https://app.local/x",
        nextEmail: "a@example.com",
        to: "a@example.com",
      }),
  ],
  [
    "issue_report",
    () =>
      sendIssueReportNotification({
        description: "x",
        userEmail: "a@example.com",
        pageUrl: "https://app.local/x",
        treeId: null,
        locale: "en",
        appVersion: "1",
        createdAt: new Date(0),
      }),
  ],
])("sends the %s email with its type", async (type, send) => {
  await send();

  expect(sendEmailMock).toHaveBeenCalledTimes(1);
  expect(sendEmailMock.mock.calls[0][3]).toBe(type);
});
