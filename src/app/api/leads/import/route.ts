import { route } from "@/lib/api";
import { leadCreateSchema } from "@/lib/validators";
import { createLead, importLeads, type ImportRow } from "@/lib/services/leads";
import { importSchema, rowToLead } from "@/lib/lead-import";
import { ApiError } from "@/lib/errors";
import { audit, logActivity } from "@/lib/activity";

// The browser reads the CSV/Excel file and sends its rows in batches with the column matching the user chose.
export const maxDuration = 60;
const MAX_BODY = 10 * 1024 * 1024;
const TOO_LARGE = "The file is too large. Import up to 5,000 rows at a time.";

export const POST = route("leads:import", async ({ req, session }) => {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) throw new ApiError(413, TOO_LARGE);
  const text = await req.text();
  if (text.length > MAX_BODY) throw new ApiError(413, TOO_LARGE);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ApiError(400, "Invalid JSON body");
  }
  const { rows, mapping, source, firstRow, automations } = importSchema.parse(json);
  const headers = rows[0];

  const errors: { row: number; error: string }[] = [];
  const valid: ImportRow[] = [];
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].every((v) => !v.trim())) continue;
    const row = firstRow + i - 1;
    const { rec, note } = rowToLead(rows[i], headers, mapping, source);
    const parsed = leadCreateSchema.safeParse(rec);
    if (parsed.success) valid.push({ row, input: parsed.data, note });
    else errors.push({ row, error: parsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ") });
  }

  let created = 0;
  let duplicates = 0;
  if (!automations) {
    const r = await importLeads(session.orgId, valid, session.userId);
    created = r.created;
    duplicates = r.duplicates;
    errors.push(...r.errors);
  } else {
    // Automations on: each lead goes through createLead (welcome message, tasks, flows). The dialog sends small batches.
    for (const { row, input, note } of valid) {
      try {
        const r = await createLead(session.orgId, input, session.userId);
        if (r.duplicate) duplicates++;
        else created++;
        if (note) await logActivity({ orgId: session.orgId, leadId: r.lead.id, userId: session.userId, type: "NOTE", title: "Note (imported)", body: note });
      } catch (e) {
        errors.push({ row, error: e instanceof Error ? e.message : "Failed" });
      }
    }
  }
  errors.sort((a, b) => a.row - b.row);
  await audit({ orgId: session.orgId, userId: session.userId, action: "import", entity: "lead", meta: { created, duplicates, errors: errors.length, automations } });
  return { created, duplicates, errors: errors.slice(0, 50), failed: errors.length };
});
