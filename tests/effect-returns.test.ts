import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// A useEffect may return only a clean-up function. An expression body like `() => el.scrollIntoView()` returns
// whatever the call returns: Chrome's scrollIntoView now returns a Promise, and React then crashes the page
// ("destroy is not a function"), as the WhatsApp thread did (2026-12-22).
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));

// Allowed expression bodies: a clean-up function (`() => () => …`) or a React state setter (returns undefined).
const unsafe = /useEffect\(\s*\(\)\s*=>\s*(?!\s|\{|\(\)\s*=>|set[A-Z]\w*\()/;

describe("useEffect bodies", () => {
  it("whatsapp thread: no effect returns a value other than a clean-up function", () => {
    const bad = files(path.resolve(__dirname, "../src")).flatMap((f) =>
      readFileSync(f, "utf8").split("\n").flatMap((line, i) => (unsafe.test(line) ? [`${path.relative(process.cwd(), f)}:${i + 1}`] : [])),
    );
    expect(bad).toEqual([]);
  });

  it("the rule flags the old WhatsApp thread line and allows the safe forms", () => {
    expect(unsafe.test(`useEffect(() => endRef.current?.scrollIntoView({ block: "end" }), [n]);`)).toBe(true);
    expect(unsafe.test(`useEffect(() => { endRef.current?.scrollIntoView(); }, [n]);`)).toBe(false);
    expect(unsafe.test(`useEffect(() => () => client.dispose(), [c]);`)).toBe(false);
    expect(unsafe.test(`useEffect(() => setOpen(false), [p]);`)).toBe(false);
  });
});
