"use client";

import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useState, useTransition } from "react";
import { Search, X, Upload, Download } from "lucide-react";
import { Button } from "../ui";
import { STAGE_LABEL } from "../badges";
import { humanize } from "@/lib/text";
import { DIRECTIONS, SOURCES, SEGMENTS, STAGES } from "@/lib/validators";
import { api } from "@/lib/client";
import { ImportModal } from "./import-modal";

export function LeadFilters({ users, canImport, canExport }: { users: { id: string; name: string }[]; canImport: boolean; canExport: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [pending, start] = useTransition();
  const [importOpen, setImportOpen] = useState(false);

  function setParam(key: string, value: string | null) {
    const p = new URLSearchParams(params.toString());
    if (value) p.set(key, value);
    else p.delete(key);
    p.delete("page");
    start(() => router.push(`${pathname}?${p.toString()}`));
  }

  const select = (key: string, label: string, options: [string, string][]) => (
    <select value={params.get(key) ?? ""} onChange={(e) => setParam(key, e.target.value || null)} className="input h-9 w-auto min-w-[8.5rem] py-1.5 text-xs" aria-label={label}>
      <option value="">{label}</option>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );

  const active = ["stage", "temperature", "source", "direction", "segment", "assignedToId", "open", "followUpDue", "q"].some((k) => params.get(k));

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
      <form
        className="relative min-w-[14rem] flex-1"
        onSubmit={(e) => {
          e.preventDefault();
          setParam("q", q.trim() || null);
        }}
      >
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, phone, code, area…" className="input h-9 pl-9 text-sm" />
      </form>
      {select("temperature", "Temperature", [["HOT", "🔥 Hot"], ["WARM", "☀️ Warm"], ["COLD", "❄️ Cold"]])}
      {select("stage", "Stage", STAGES.map((s) => [s, STAGE_LABEL[s]]))}
      {select("source", "Source", SOURCES.map((s) => [s, humanize(s)]))}
      {select("direction", "Direction", DIRECTIONS.map((d) => [d, humanize(d)]))}
      {select("segment", "Segment", SEGMENTS.map((s) => [s, humanize(s)]))}
      {users.length > 0 && select("assignedToId", "Owner", [["none", "Unassigned"], ...users.map((u) => [u.id, u.name] as [string, string])])}
      {select("sort", "Sort: newest", [["score", "Highest score"], ["followup", "Follow-up due"], ["bill", "Biggest bill"]])}
      <label className="flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-600">
        <input type="checkbox" checked={params.get("open") === "1"} onChange={(e) => setParam("open", e.target.checked ? "1" : null)} className="accent-amber-500" />
        Open only
      </label>
      {active && (
        <Button size="sm" variant="ghost" onClick={() => start(() => router.push(pathname))}>
          <X className="h-3.5 w-3.5" /> Clear
        </Button>
      )}
      {pending && <span className="text-xs text-slate-400">Loading…</span>}
      <div className="ml-auto flex gap-2">
        {canImport && (
          <Button size="sm" onClick={() => setImportOpen(true)}>
            <Upload className="h-3.5 w-3.5" /> Import
          </Button>
        )}
        {canExport && (
          <a href={`/api/leads/export?${params.toString()}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50">
            <Download className="h-3.5 w-3.5" /> Export
          </a>
        )}
      </div>
      <ImportModal open={importOpen} onClose={() => setImportOpen(false)} onDone={() => router.refresh()} />
    </div>
  );
}
