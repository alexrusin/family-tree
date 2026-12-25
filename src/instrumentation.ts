export async function register(): Promise<void> {
  // Next.js calls `register` in every runtime; `app-health` needs Node.js APIs.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startAppHealth } = await import("@/lib/app-health");
    startAppHealth();
  }
}
