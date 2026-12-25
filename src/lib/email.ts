import { MailtrapClient } from "mailtrap";
import { logError, logInfo, logWarn, maskEmails } from "@/lib/logger";

// ============================================================================
// Email Configuration Validation
// ============================================================================

function validateEmailConfig(): void {
  const requiredVars = ["MAILTRAP_TOKEN", "MAILTRAP_FROM_EMAIL"];
  const isSandbox = process.env.NODE_ENV !== "production";

  if (isSandbox) {
    requiredVars.push("MAILTRAP_INBOX_ID");
  }

  const missingVars = requiredVars.filter((v) => !process.env[v]);

  if (missingVars.length > 0) {
    throw new Error(
      `Missing required email configuration: ${missingVars.join(", ")}. ` +
      `Please set these environment variables in your .env.local file.`
    );
  }
}

function createMailClient(): MailtrapClient {
  validateEmailConfig();

  return new MailtrapClient({
    token: process.env.MAILTRAP_TOKEN!,
    sandbox: process.env.NODE_ENV !== "production",
    testInboxId:
      process.env.NODE_ENV !== "production"
        ? Number(process.env.MAILTRAP_INBOX_ID)
        : undefined,
  });
}

// ============================================================================
// Email Sending
// ============================================================================

export type EmailType =
  | "verify"
  | "reset"
  | "invitation"
  | "email_change"
  | "issue_report";

interface EmailOptions {
  type: EmailType;
  to: string;
  subject: string;
  html: string;
  retries?: number;
}

export async function sendEmail(
  to: string,
  subject: string,
  html: string,
  type: EmailType
): Promise<void> {
  let mailClient: MailtrapClient;
  try {
    mailClient = createMailClient();
  } catch (error) {
    logError("email.failed", { type, attempts: 0, error });
    throw error;
  }
  return sendEmailWithRetry({ type, to, subject, html }, mailClient);
}

async function sendEmailWithRetry(
  options: EmailOptions,
  mailClient: MailtrapClient,
  attempt = 1
): Promise<void> {
  const maxRetries = options.retries ?? 3;
  const { type } = options;

  try {
    const result = await mailClient.send({
      from: { email: process.env.MAILTRAP_FROM_EMAIL! },
      to: [{ email: options.to }],
      subject: options.subject,
      html: options.html,
    });

    logInfo("email.sent", {
      type,
      attempt,
      messageIds: result?.message_ids,
    });
  } catch (error) {
    if (attempt < maxRetries) {
      logWarn("email.retry", { type, attempt, maxAttempts: maxRetries, error });
      // Exponential backoff: 1s, 2s, 4s...
      const delayMs = process.env.NODE_ENV === "test"
        ? 0
        : Math.pow(2, attempt - 1) * 1000;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return sendEmailWithRetry(options, mailClient, attempt + 1);
    }

    logError("email.failed", { type, attempts: attempt, error });
    throw new Error(
      // Callers log this error, and Mailtrap can repeat the address in its message.
      `Failed to send email: ${error instanceof Error ? maskEmails(error.message) : "Unknown error"}`
    );
  }
}
