export type LogFields = Record<string, unknown>;

type LogLevel = "info" | "warn" | "error";

const UNSERIALIZABLE = "[unserializable]";

// The local part leaves out `/`, so scoped package paths in a stack trace
// (`node_modules/@aws-sdk/...`) do not match, and the URL delimiters, so only
// the address in a query string is replaced. The length limits keep the regex
// linear on long strings.
const EMAIL_PATTERN =
  /[\p{L}\p{N}.!#$%'*+^_`{|}~-]{1,64}(?:@|%40)[\p{L}\p{N}](?:[\p{L}\p{N}.-]{0,253}[\p{L}\p{N}])?/giu;

export function maskEmails(text: string): string {
  return text.replace(EMAIL_PATTERN, "<email>");
}

function serializeError(error: Error): LogFields {
  const { code } = error as { code?: unknown };
  let { message, stack } = error;
  // The runtime quotes the invalid text here, which can be a request body.
  if (error.name === "SyntaxError" && message.endsWith("is not valid JSON")) {
    stack = stack?.replace(message, "Invalid JSON");
    message = "Invalid JSON";
  }
  return {
    name: error.name,
    message,
    code: typeof code === "string" || typeof code === "number" ? code : undefined,
    stack,
  };
}

// `this[key]` is the value before `toJSON`. An Error with its own `toJSON` can
// expose request data, so it must not get past the Error check.
function replacer(this: unknown, key: string, value: unknown): unknown {
  const original = (this as LogFields)[key];
  if (original instanceof Error) {
    return serializeError(original);
  }
  return typeof value === "string" ? maskEmails(value) : value;
}

function toJsonValue(value: unknown): unknown {
  try {
    const json = JSON.stringify(value, replacer);
    return json === undefined ? undefined : JSON.parse(json);
  } catch {
    return UNSERIALIZABLE;
  }
}

function write(level: LogLevel, event: string, fields: LogFields): void {
  try {
    const line: LogFields = { level, event };
    for (const [key, value] of Object.entries(fields)) {
      if (key !== "level" && key !== "event") {
        line[key] = toJsonValue(value);
      }
    }
    const method = level === "info" ? "log" : level;
    console[method](JSON.stringify(line));
  } catch {
    // A logging failure must never change what the caller does.
  }
}

/**
 * Structured logs: one JSON object per line, read in CloudWatch.
 *
 * Event names use `<area>.<what happened>` and the `review-logs` skill reads
 * them, so a rename is a breaking change. Log IDs, codes, counts and durations
 * only. Email masking is a safety net: do not pass addresses, names, tokens,
 * free text or real URLs.
 */
export function logInfo(event: string, fields: LogFields = {}): void {
  write("info", event, fields);
}

export function logWarn(event: string, fields: LogFields = {}): void {
  write("warn", event, fields);
}

export function logError(event: string, fields: LogFields = {}): void {
  write("error", event, fields);
}
