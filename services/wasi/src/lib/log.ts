// Structured one-line JSON logs. Secret-looking keys are redacted at any depth so tokens never reach log storage.
const SECRET_KEY = /token|secret|authorization|signature|password|^pin$/i;

export function log(level: "info" | "warn" | "error", msg: string, data: Record<string, unknown> = {}) {
  const line = JSON.stringify({ level, msg, ...data, at: new Date().toISOString() }, (k, v) => (SECRET_KEY.test(k) ? "[redacted]" : v));
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}
