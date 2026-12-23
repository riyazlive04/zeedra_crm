import { z } from "zod";
import { DIRECTIONS, SOURCES, SEGMENTS } from "./validators";

// Lead import: which lead field each file column goes to (build-docs/features/import-column-mapping.md).
// Shared by the import dialog (guess + labels) and /api/leads/import (validation + row conversion).

export const IMPORT_FIELDS = {
  name: "Name",
  phone: "Phone",
  altPhone: "Alternate phone",
  email: "Email",
  address: "Address",
  city: "City",
  district: "District",
  state: "State",
  pincode: "PIN code",
  source: "Source",
  direction: "Direction (Inbound / Outbound)",
  campaign: "Campaign",
  segment: "Segment",
  monthlyBill: "Monthly bill",
  monthlyUnits: "Monthly units",
  ownsProperty: "Owns property",
} as const;
export type ImportField = keyof typeof IMPORT_FIELDS;
/** A column goes to a lead field, to the lead's notes ("notes", any number of columns), or nowhere (null). */
export type ImportTarget = ImportField | "notes";

export const MAX_IMPORT_ROWS = 5000;

const HEADER_GUESS: Record<string, ImportTarget> = {
  name: "name", "full name": "name", full_name: "name", customer: "name", "customer name": "name",
  phone: "phone", mobile: "phone", "phone number": "phone", phone_number: "phone", "mobile number": "phone", whatsapp: "phone",
  "contact number": "phone", "contact no": "phone", "contact no.": "phone", "mobile no": "phone", "mobile no.": "phone",
  "alternate phone": "altPhone", "alternate number": "altPhone", "alt phone": "altPhone",
  email: "email", "email address": "email", "e-mail": "email",
  city: "city", town: "city", address: "address", district: "district", state: "state",
  pincode: "pincode", "pin code": "pincode", pin: "pincode",
  source: "source", direction: "direction", "inbound/outbound": "direction", campaign: "campaign", "campaign name": "campaign", campaign_name: "campaign",
  segment: "segment", type: "segment",
  bill: "monthlyBill", "monthly bill": "monthlyBill", "eb bill": "monthlyBill", "electricity bill": "monthlyBill", monthlybill: "monthlyBill",
  units: "monthlyUnits", "monthly units": "monthlyUnits",
  "own house": "ownsProperty", owner: "ownsProperty", "owns property": "ownsProperty",
  notes: "notes", note: "notes", remarks: "notes", comments: "notes",
};

export const guessTarget = (header: string): ImportTarget | null => HEADER_GUESS[header.trim().toLowerCase()] ?? null;

/** First guess for a whole header row: a lead field goes to its first matching column only. */
export function guessMapping(headers: string[]): (ImportTarget | null)[] {
  const used = new Set<ImportTarget>();
  return headers.map((h) => {
    const t = guessTarget(h);
    if (!t || (t !== "notes" && used.has(t))) return null;
    used.add(t);
    return t;
  });
}

const TARGETS = ["notes", ...(Object.keys(IMPORT_FIELDS) as ImportField[])] as [ImportTarget, ...ImportTarget[]];

export const importSchema = z
  .object({
    /** The file's rows, header first, as text. */
    rows: z.array(z.array(z.string().max(5000)).max(200)).min(2, "The file has no data rows").max(MAX_IMPORT_ROWS + 1, `Import up to ${MAX_IMPORT_ROWS.toLocaleString("en-IN")} rows at a time`),
    mapping: z.array(z.enum(TARGETS).nullable()),
    source: z.enum(SOURCES).catch("OTHER"),
    /** Row number in the file of this batch's first data row (the header is row 1), for error messages. */
    firstRow: z.number().int().min(2).max(MAX_IMPORT_ROWS + 1).default(2),
    /** Run "lead created" automations (welcome message, tasks, flows) for each new lead. Off: bulk insert, no triggers. */
    automations: z.boolean().default(false),
  })
  .superRefine((b, ctx) => {
    if (b.mapping.length !== b.rows[0]?.length) ctx.addIssue({ code: "custom", path: ["mapping"], message: "The column matching doesn't fit this file. Choose the file again." });
    const fields = b.mapping.filter((t) => t && t !== "notes");
    if (new Set(fields).size !== fields.length) ctx.addIssue({ code: "custom", path: ["mapping"], message: "Each lead field can be matched to one column only" });
    if (!fields.includes("name") || !fields.includes("phone")) ctx.addIssue({ code: "custom", path: ["mapping"], message: "Match a column to Name and one to Phone" });
  });

const truthy = (v: string) => /^(y|yes|true|1|own|owned)$/i.test(v);
const upperIn = (list: readonly string[], v: string) => (list.includes(v.toUpperCase()) ? v.toUpperCase() : undefined);

/** One data row → lead input (before `leadCreateSchema`) and the text for its note ("Header: value" lines). */
export function rowToLead(row: string[], headers: string[], mapping: (ImportTarget | null)[], defaultSource: string) {
  const rec: Record<string, unknown> = {};
  const notes: string[] = [];
  mapping.forEach((t, j) => {
    const v = (row[j] ?? "").trim();
    if (!t || !v) return;
    if (t === "notes") notes.push(`${headers[j]?.trim() || `Column ${j + 1}`}: ${v}`);
    else if (t === "ownsProperty") rec[t] = truthy(v);
    else if (t === "source") rec[t] = upperIn(SOURCES, v);
    else if (t === "segment") rec[t] = upperIn(SEGMENTS, v);
    else if (t === "direction") rec[t] = upperIn(DIRECTIONS, v); // blank or unknown → default from source
    else if (t === "monthlyBill" || t === "monthlyUnits") rec[t] = Number(v.replace(/[^\d.]/g, "")) || undefined;
    else rec[t] = v;
  });
  rec.source ??= defaultSource;
  return { rec, note: notes.join("\n").slice(0, 4000) };
}
