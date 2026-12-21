import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** Fresh SQLite test database (prisma/test.db, a throwaway file only tests use) with the current schema. */
export default function setup() {
  const root = path.resolve(__dirname, "..");
  for (const f of ["test.db", "test.db-journal"]) fs.rmSync(path.join(root, "prisma", f), { force: true });
  // Resolve the CLI the way Node resolves modules (works with WASI's own or the repo's node_modules).
  const prismaCli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
  execFileSync(process.execPath, [prismaCli, "db", "push", "--skip-generate"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: "file:./test.db" },
    stdio: "pipe",
  });
}
