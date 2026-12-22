"use client";

import { useRef, useState } from "react";
import { Button } from "../ui";
import { Modal } from "../modal";
import { humanize, parseCSV } from "@/lib/text";
import { SOURCES } from "@/lib/validators";
import { api } from "@/lib/client";
import { IMPORT_FIELDS, MAX_IMPORT_ROWS, guessMapping, type ImportField, type ImportTarget } from "@/lib/lead-import";
import { useToast } from "../toast";

type Result = { created: number; duplicates: number; failed: number; errors: { row: number; error: string }[] };

const MAX_FILE = 5 * 1024 * 1024;
const MAX_COLUMNS = 200;
// Rows per request: without automations a batch is a few bulk queries; with them every lead runs its automations.
const BATCH = { fast: 100, automations: 5 };

const cellText = (v: unknown): string =>
  v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "boolean" ? (v ? "yes" : "no") : String(v);

/** The file's non-empty rows as text, header first. CSV or Excel (.xlsx, first sheet). */
export async function readRows(file: File): Promise<string[][]> {
  if (file.size > MAX_FILE) throw new Error("The file must be under 5 MB");
  let rows: string[][];
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import("read-excel-file/browser");
    // parseNumber keeps numbers as typed (phone numbers, PIN codes) instead of turning them into floats.
    const data = await readSheet(file, { parseNumber: (s: string) => s }).catch(() => {
      throw new Error("This Excel file couldn't be read. Save it again as .xlsx or CSV.");
    });
    rows = data.map((r) => r.map(cellText)).filter((r) => r.some((v) => v.trim()));
  } else if (/\.csv$/i.test(file.name)) {
    rows = parseCSV(await file.text()); // text() drops the BOM Excel puts at the start of a CSV
  } else throw new Error("Choose a .csv or .xlsx file");
  if (rows.length < 2) throw new Error("The file has no data rows");
  if (rows.length > MAX_IMPORT_ROWS + 1) throw new Error(`Import up to ${MAX_IMPORT_ROWS.toLocaleString("en-IN")} rows at a time`);
  if (rows[0].length > MAX_COLUMNS) throw new Error(`The file has more than ${MAX_COLUMNS} columns`);
  return rows;
}

export function ImportModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [mapping, setMapping] = useState<(ImportTarget | null)[]>([]);
  const [source, setSource] = useState("FACEBOOK");
  const [automations, setAutomations] = useState(false);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [done, setDone] = useState(0);
  const stop = useRef(false);
  const toast = useToast();

  const used = new Set(mapping.filter((t) => t && t !== "notes"));
  const missing = (["name", "phone"] as const).filter((f) => !used.has(f)).map((f) => IMPORT_FIELDS[f]);

  async function choose(file: File | undefined) {
    setRows(null);
    setResult(null);
    setReadError(null);
    if (!file) return;
    setReading(true);
    try {
      const r = await readRows(file);
      setRows(r);
      setMapping(guessMapping(r[0]));
    } catch (e) {
      setReadError(e instanceof Error ? e.message : "Couldn't read the file");
    } finally {
      setReading(false);
    }
  }

  // Rows go in batches: each request stays short (well inside the server's time limit) and progress is real.
  async function upload() {
    if (!rows || missing.length) return;
    const data = rows.slice(1);
    const total: Result = { created: 0, duplicates: 0, failed: 0, errors: [] };
    stop.current = false;
    setLoading(true);
    setDone(0);
    try {
      const size = automations ? BATCH.automations : BATCH.fast;
      for (let i = 0; i < data.length && !stop.current; i += size) {
        const r = await api<Result>("/api/leads/import", { body: { rows: [rows[0], ...data.slice(i, i + size)], mapping, source, firstRow: i + 2, automations } });
        total.created += r.created;
        total.duplicates += r.duplicates;
        total.failed += r.failed;
        total.errors = [...total.errors, ...r.errors].slice(0, 50);
        setDone(Math.min(i + size, data.length));
        setResult({ ...total });
      }
      if (stop.current) toast.info("Import stopped", `${total.created} leads were imported before stopping`);
      else toast.success(`Imported ${total.created} leads`, `${total.duplicates} duplicates merged, ${total.failed} failed`);
    } catch (e) {
      setResult({ ...total });
      toast.error("Import stopped by an error", `${total.created} leads were imported before it. ${e instanceof Error ? e.message : ""}`);
    } finally {
      setLoading(false);
      onDone();
    }
  }

  function close() {
    stop.current = true;
    setRows(null);
    setResult(null);
    setReadError(null);
    onClose();
  }

  const samples = (j: number) =>
    rows!
      .slice(1)
      .map((r) => r[j]?.trim())
      .filter(Boolean)
      .slice(0, 2)
      .join(" · ");

  return (
    <Modal
      open={open}
      onClose={close}
      size="lg"
      title="Import leads"
      subtitle="CSV or Excel (.xlsx) from Facebook Lead Ads, IndiaMART, JustDial or your own sheet. Choose which lead field each column goes to."
      footer={
        <>
          {loading ? (
            <Button onClick={() => (stop.current = true)}>Stop after this batch</Button>
          ) : (
            <Button onClick={close}>Close</Button>
          )}
          <Button variant="primary" onClick={upload} loading={loading} disabled={!rows || missing.length > 0 || !!result}>
            Import {rows ? `${rows.length - 1} rows` : ""}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <label className="block">
          <span className="label">File (.csv or .xlsx, up to 5,000 rows)</span>
          <input
            type="file"
            accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={loading}
            onChange={(e) => choose(e.target.files?.[0])}
            className="block w-full text-sm file:mr-3 file:rounded-lg file:cursor-pointer file:border file:border-solid file:border-sun-400 file:bg-sun-50 hover:file:bg-sun-100 file:shadow-sm file:px-3 file:py-2 file:text-sm file:font-medium file:text-sun-700"
          />
        </label>
        {reading && <p className="text-sm text-slate-500">Reading the file…</p>}
        {readError && (
          <p role="alert" className="text-sm text-rose-600">
            {readError}
          </p>
        )}
        {rows && !result && !loading && (
          <>
            <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-200">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Column in your file</th>
                    <th className="px-3 py-2 font-medium">Import as</th>
                  </tr>
                </thead>
                <tbody>
                  {rows[0].map((h, j) => (
                    <tr key={j} className="border-t border-slate-100">
                      <td className="px-3 py-2">
                        <div className="font-medium">{h.trim() || `Column ${j + 1}`}</div>
                        <div className="truncate text-xs text-slate-500">{samples(j) || "(empty)"}</div>
                      </td>
                      <td className="px-3 py-2">
                        <select
                          className="input"
                          aria-label={`Import "${h.trim() || `Column ${j + 1}`}" as`}
                          value={mapping[j] ?? ""}
                          onChange={(e) => setMapping(mapping.map((t, k) => (k === j ? ((e.target.value || null) as ImportTarget | null) : t)))}
                        >
                          <option value="">Don&apos;t import</option>
                          {(Object.entries(IMPORT_FIELDS) as [ImportField, string][]).map(([f, label]) => (
                            <option key={f} value={f} disabled={used.has(f) && mapping[j] !== f}>
                              {label}
                              {used.has(f) && mapping[j] !== f ? " (already matched)" : ""}
                            </option>
                          ))}
                          <option value="notes">Add to notes</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {missing.length > 0 && (
              <p role="alert" className="text-sm text-rose-600">
                Match a column to {missing.join(" and ")} to import.
              </p>
            )}
            <label className="block">
              <span className="label">Source (when no column is matched to Source)</span>
              <select className="input" value={source} onChange={(e) => setSource(e.target.value)}>
                {SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {humanize(s)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={automations} onChange={(e) => setAutomations(e.target.checked)} />
              <span>
                Send the welcome message and run automations for new leads
                <span className="block text-xs text-slate-500">
                  Runs your &quot;new lead&quot; automations and WhatsApp flows for every imported lead (welcome message, call tasks). Much slower for big files.
                </span>
              </span>
            </label>
            <p className="text-xs text-slate-500">
              Every new lead is scored and assigned. Duplicates (same phone) are merged into the existing lead. Columns set to &quot;Add to notes&quot; are saved as a note on
              the lead.
            </p>
          </>
        )}
        {rows && (loading || result) && (
          <div>
            <div className="mb-1 flex justify-between text-sm">
              <span>{loading ? "Importing…" : done < rows.length - 1 ? "Stopped" : "Done"}</span>
              <span>
                {done.toLocaleString("en-IN")} of {(rows.length - 1).toLocaleString("en-IN")} rows ({Math.floor((done / (rows.length - 1)) * 100)}%)
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Import progress"
              aria-valuemin={0}
              aria-valuemax={rows.length - 1}
              aria-valuenow={done}
              className="h-2 overflow-hidden rounded-full bg-slate-100"
            >
              <div className="h-full bg-sun-500 transition-all" style={{ width: `${(done / (rows.length - 1)) * 100}%` }} />
            </div>
            {loading && <p className="mt-1 text-xs text-slate-500">Keep this window open until the import finishes.</p>}
          </div>
        )}
        {result && (
          <div className="rounded-lg border border-slate-200 p-3 text-sm">
            <div>
              ✅ {result.created} created · 🔁 {result.duplicates} duplicates · ⚠ {result.failed} failed
            </div>
            {result.errors.length > 0 && (
              <ul className="mt-2 max-h-32 overflow-y-auto text-xs text-rose-600">
                {result.errors.map((e) => (
                  <li key={e.row}>
                    Row {e.row}: {e.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
