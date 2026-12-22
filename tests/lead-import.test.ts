import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zipSync, strToU8 } from "fflate";

// import-column-mapping: build-docs/features/import-column-mapping.md AC1–AC8.
const session = { orgId: "", userId: "", role: "OWNER" };
vi.mock("@/lib/auth", async () => {
  const { can } = await import("@/lib/rbac");
  const { ApiError } = await import("@/lib/errors");
  return {
    requireApiSession: async (p?: string) => {
      if (p && !can(session.role as never, p as never)) throw new ApiError(403, "forbidden");
      return session;
    },
  };
});

import { POST as importRoute } from "@/app/api/leads/import/route";
import { guessMapping, rowToLead } from "@/lib/lead-import";
import { readRows } from "@/components/leads/import-modal";
import { db } from "@/lib/db";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const post = async (body: unknown, raw?: string) => {
  const res = await importRoute(
    new Request("https://crm.test/api/leads/import", { method: "POST", headers: { "content-type": "application/json" }, body: raw ?? JSON.stringify(body) }) as never,
    { params: Promise.resolve({}) },
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const leads = () => db.lead.findMany({ where: { organizationId: session.orgId }, orderBy: { code: "asc" } });
const notesOf = (leadId: string) => db.activity.findMany({ where: { leadId, type: "NOTE" } });

/** A minimal .xlsx: one sheet, inline strings, numbers as <v>. */
function xlsx(rows: (string | number)[][]): File {
  const cell = (v: string | number, r: number, c: number) => {
    const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
    return typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
  };
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
    .map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join("")}</row>`)
    .join("")}</sheetData></worksheet>`;
  const zip = zipSync({
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Leads" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ),
    "xl/worksheets/sheet1.xml": strToU8(sheet),
  });
  return new File([zip], "leads.xlsx");
}

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 }))); // no outside calls from automations
  await db.activity.deleteMany();
  await db.lead.deleteMany();
  await db.user.deleteMany();
  await db.organization.deleteMany();
  session.orgId = (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object } })).id;
  session.userId = (await db.user.create({ data: { organizationId: session.orgId, name: "Owner", email: `o-${crypto.randomUUID()}@t.test`, passwordHash: "x", role: "OWNER" } })).id;
  session.role = "OWNER";
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AC1: every column is listed with a guessed field", () => {
  it("AC1: known headers are guessed, unknown ones are left as Don't import, a field goes to its first column only", () => {
    expect(guessMapping(["Full Name", "Contact No.", "Email", "Lead ID", "Mobile", "Remarks", "Notes"])).toEqual(["name", "phone", "email", null, null, "notes", "notes"]);
  });
  it("AC1: CSV is read with Excel's BOM removed so the first header still matches", async () => {
    const rows = await readRows(new File(["\uFEFFname,phone\nPriya,9876543210\n"], "leads.csv"));
    expect(rows).toEqual([["name", "phone"], ["Priya", "9876543210"]]);
    expect(guessMapping(rows[0])).toEqual(["name", "phone"]);
  });
  it("AC1: .xlsx is read from the first sheet; numbers stay as typed text", async () => {
    const rows = await readRows(xlsx([["Customer Name", "Mobile Number", "Pincode"], ["Priya", 919876543210, 600001], ["Arun", "9123456780", 641001]]));
    expect(rows).toEqual([["Customer Name", "Mobile Number", "Pincode"], ["Priya", "919876543210", "600001"], ["Arun", "9123456780", "641001"]]);
  });
  it("AC1: wrong type, broken Excel, header only and too many rows are refused before upload", async () => {
    await expect(readRows(new File(["x"], "leads.xls"))).rejects.toThrow("Choose a .csv or .xlsx file");
    await expect(readRows(new File(["not a zip"], "leads.xlsx"))).rejects.toThrow("couldn't be read");
    await expect(readRows(new File(["name,phone\n"], "leads.csv"))).rejects.toThrow("no data rows");
    const big = "name,phone\n" + "A,9876543210\n".repeat(5001);
    await expect(readRows(new File([big], "leads.csv"))).rejects.toThrow("up to 5,000 rows");
  });
});

describe("AC2 + AC4: the server imports with the chosen matching; skipped columns are not saved", () => {
  it("AC4: 'Contact No.' matched to Phone imports; AC2: a column set to Don't import is not saved", async () => {
    const r = await post({
      rows: [["Customer", "Contact No.", "Email", "City"], ["Priya Raman", "98765 43210", "priya@x.in", "Chennai"]],
      mapping: ["name", "phone", null, "city"],
      source: "INDIAMART",
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ created: 1, duplicates: 0, failed: 0 });
    const [lead] = await leads();
    expect(lead).toMatchObject({ name: "Priya Raman", city: "Chennai", email: null, source: "INDIAMART" });
    expect(lead.phone).toContain("9876543210");
  });
  it("AC4: a matched Source column wins over the default; values are converted (bill, owns property, segment)", async () => {
    const r = await post({
      rows: [["n", "p", "src", "bill", "own", "seg"], ["Arun", "9123456780", "referral", "₹3,500", "Yes", "commercial"]],
      mapping: ["name", "phone", "source", "monthlyBill", "ownsProperty", "segment"],
      source: "FACEBOOK",
    });
    expect(r.json).toMatchObject({ created: 1 });
    expect((await leads())[0]).toMatchObject({ source: "REFERRAL", monthlyBill: 3500, ownsProperty: true, segment: "COMMERCIAL" });
  });
  it("AC4: bad rows are reported with their row number; empty rows are skipped; the rest import", async () => {
    const r = await post({ rows: [["n", "p"], ["Priya", "9876543210"], ["", ""], ["X", "12"]], mapping: ["name", "phone"], source: "OTHER" });
    expect(r.json).toMatchObject({ created: 1, failed: 1 });
    expect((r.json.errors as { row: number }[])[0].row).toBe(4);
  });
});

describe("AC9: batches (progress) — row numbers stay those of the file", () => {
  it("AC9: a batch starting at file row 102 reports its bad row as 103; leads import across batches", async () => {
    const header = ["n", "p"];
    await post({ rows: [header, ["Priya", "9876543210"]], mapping: ["name", "phone"], source: "OTHER", firstRow: 2 });
    const r = await post({ rows: [header, ["Arun", "9123456780"], ["X", "12"]], mapping: ["name", "phone"], source: "OTHER", firstRow: 102 });
    expect(r.json).toMatchObject({ created: 1, failed: 1 });
    expect((r.json.errors as { row: number }[])[0].row).toBe(103);
    expect(await leads()).toHaveLength(2);
  });
  it("AC9: firstRow must be a row number inside the file", async () => {
    expect((await post({ rows: [["n", "p"], ["Priya", "9876543210"]], mapping: ["name", "phone"], source: "OTHER", firstRow: 1 })).status).toBe(400);
  });
});

describe("AC5: an invalid matching → 400 and nothing is imported", () => {
  const rows = [["a", "b", "c"], ["Priya", "9876543210", "Chennai"]];
  it.each([
    ["unknown field", ["name", "phone", "password"]],
    ["a field twice", ["name", "phone", "phone"]],
    ["no phone", ["name", null, "city"]],
    ["no name", [null, "phone", "city"]],
    ["wrong length", ["name", "phone"]],
  ])("AC5: %s", async (_label, mapping) => {
    const r = await post({ rows, mapping, source: "OTHER" });
    expect(r.status).toBe(400);
    expect(await leads()).toHaveLength(0);
  });
  it("AC5: malformed JSON → 400; a body over 10 MB → 413; nothing imported", async () => {
    expect((await post(null, "{rows:")).status).toBe(400);
    const huge = JSON.stringify({ rows: [["n", "p"], ["x".repeat(4000), "9876543210"]], mapping: ["name", "phone"], source: "OTHER", pad: "x".repeat(10 * 1024 * 1024) });
    expect((await post(null, huge)).status).toBe(413);
    expect(await leads()).toHaveLength(0);
  });
  it("AC5: a user without leads:import → 403", async () => {
    session.role = "FIELD_SALES";
    expect((await post({ rows, mapping: ["name", "phone", "city"], source: "OTHER" })).status).toBe(403);
  });
});

describe("AC7: notes, and AC8: Add to notes for any number of columns", () => {
  it("AC7 + AC8: notes columns are saved as one note, 'Header: value' per line; empty cells are left out", async () => {
    const r = await post({
      rows: [["Name", "Phone", "Notes", "Lead ID", "Budget"], ["Priya", "9876543210", "Call after 6", "FB-123", ""]],
      mapping: ["name", "phone", "notes", "notes", "notes"],
      source: "FACEBOOK",
    });
    expect(r.json).toMatchObject({ created: 1 });
    const [lead] = await leads();
    const notes = await notesOf(lead.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ title: "Note (imported)", body: "Notes: Call after 6\nLead ID: FB-123", userId: session.userId });
  });
  it("AC7: a duplicate row's note is added to the existing lead; no note when the notes cells are empty", async () => {
    const rows = [["Name", "Phone", "Remarks"], ["Priya", "9876543210", ""], ["Priya R", "+91 98765 43210", "Wants 5 kW"]];
    const r = await post({ rows, mapping: ["name", "phone", "notes"], source: "OTHER" });
    expect(r.json).toMatchObject({ created: 1, duplicates: 1 });
    const all = await leads();
    expect(all).toHaveLength(1);
    expect((await notesOf(all[0].id)).map((n) => n.body)).toEqual(["Remarks: Wants 5 kW"]);
  });
  it("AC8: a blank header is named by its column number", () => {
    expect(rowToLead(["Priya", "9876543210", "hello"], ["Name", "Phone", " "], ["name", "phone", "notes"], "OTHER").note).toBe("Column 3: hello");
  });
});
