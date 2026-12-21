/** Runs once at server start (Node runtime only). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") (await import("./lib/startup")).checkStartup();
}
