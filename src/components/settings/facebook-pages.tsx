"use client";

import { Download, RefreshCw } from "lucide-react";
import type { ConnectedPage } from "@/lib/services/wasi-pages";
import { Badge, Button, type Tone } from "../ui";

export type PagesState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; pages: ConnectedPage[] };

const STATE: Record<ConnectedPage["state"], { tone: Tone; label: string }> = {
  connected: { tone: "green", label: "Connected" },
  reconnect: { tone: "red", label: "Needs reconnecting" },
  paused: { tone: "amber", label: "Paused" },
};

/** L2: which Facebook Pages are connected, their state, and "Pull past leads" for each. */
export function FacebookPages({ state, starting, onPull, onRetry }: { state: PagesState; starting: string | null; onPull: (pageId: string) => void; onRetry: () => void }) {
  return (
    <div className="text-xs text-slate-700" aria-live="polite">
      <b>Connected Pages</b>
      {state.status === "loading" && <p className="mt-1 text-slate-500">Checking your Pages…</p>}
      {state.status === "error" && (
        <div className="mt-1 flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-3 text-amber-900">
          <span>Couldn&apos;t check your Pages. {state.message}</span>
          <Button size="sm" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" /> Try again
          </Button>
        </div>
      )}
      {state.status === "ready" && state.pages.length === 0 && (
        <p className="mt-1 rounded-lg bg-amber-50 p-3 text-amber-900">
          <b>Not connected.</b> No Facebook Page is connected to this account. If you just connected one, it may be linked to another account, or Facebook wasn&apos;t given access to it.
        </p>
      )}
      {state.status === "ready" && state.pages.length > 0 && (
        <ul className="mt-1 divide-y divide-slate-100">
          {state.pages.map((p) => {
            const running = p.pull?.status === "running";
            return (
              <li key={p.pageId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <Badge tone={STATE[p.state].tone}>{STATE[p.state].label}</Badge>
                <span className="font-medium">{p.name ?? `Page ${p.pageId}`}</span>
                {p.state === "connected" && (
                  <Button size="sm" className="ml-auto" loading={running || starting === p.pageId} disabled={running || starting !== null} onClick={() => onPull(p.pageId)}>
                    <Download className="h-3.5 w-3.5" /> {running ? "Pulling past leads" : "Pull past leads"}
                  </Button>
                )}
                {p.state === "reconnect" && <p className="w-full text-red-700">New leads aren&apos;t arriving. Use Connect Facebook Pages below. {p.error && `Facebook said: ${p.error}`}</p>}
                {running && <p className="w-full text-slate-500">{p.pull!.imported} found so far. If you leave this page, they are added when you come back or at the next scheduled check.</p>}
                {p.pull?.status === "failed" && <p className="w-full text-red-700">Past leads weren&apos;t all pulled. {p.pull.error}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {state.status === "ready" && state.pages.some((p) => p.state === "connected") && (
        <p className="mt-1 text-slate-500">Facebook keeps leads for 90 days. Past leads are added without sending messages or starting flows.</p>
      )}
    </div>
  );
}
