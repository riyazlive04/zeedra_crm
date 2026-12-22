import { vi } from "vitest";

// `after()` from next/server needs a Next request scope. Tests queue its tasks instead; `settleAfter()` runs them,
// like Vercel does once the response is sent (build-docs/features/wasi-webhook-fast-ack.md).
const queue: (() => unknown)[] = [];
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: (() => unknown) | Promise<unknown>) => void queue.push(typeof task === "function" ? task : () => task),
}));

/** Runs every queued after-task (and any they queue), in order. */
export async function settleAfter() {
  while (queue.length) await queue.shift()!();
}
