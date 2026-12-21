import { encKey } from "./crypto";

/** Exit instead of serving 500s: a missing or malformed key must fail the deploy visibly. */
export function checkStartup() {
  try {
    encKey();
  } catch (e) {
    console.error(`WASI refused to start: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
