import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Fresh SQLite test database (prisma/test.db, a throwaway file only tests use) with the current schema. */
export default function setup() {
  const root = path.resolve(__dirname, "..");
  for (const f of ["test.db", "test.db-journal"]) fs.rmSync(path.join(root, "prisma", f), { force: true });
  execFileSync(process.execPath, [path.join(root, "node_modules/prisma/build/index.js"), "db", "push", "--skip-generate"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: "file:./test.db" },
    stdio: "pipe",
  });
}
