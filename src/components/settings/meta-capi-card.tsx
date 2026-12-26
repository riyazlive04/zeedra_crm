"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Send, XCircle } from "lucide-react";
import { api } from "@/lib/client";
import type { MetaCapiView } from "@/lib/meta-capi";
import { TimeAgo } from "../time-ago";
import { useToast } from "../toast";
import { Badge, Button, Card, CardHeader, Field } from "../ui";

/** Meta Conversions API: the tenant's own dataset and token. The saved token is never shown again. */
export function MetaCapiCard({ capi }: { capi: MetaCapiView }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [datasetId, setDatasetId] = useState(capi.datasetId ?? "");
  const [token, setToken] = useState("");
  const [testCode, setTestCode] = useState("");
  const form = !capi.connected || editing || Boolean(capi.error);

  async function run(action: "connect" | "test" | "disconnect", body: object, done: string, detail?: string) {
    setBusy(action);
    try {
      await api("/api/integrations/meta-capi", { body: { action, ...body } });
      toast.success(done, detail);
      return true;
    } catch (e) {
      toast.error("Send lead results to Facebook", e instanceof Error ? e.message : undefined);
      return false;
    } finally {
      setBusy(null);
      router.refresh();
    }
  }
  async function connect(e: FormEvent) {
    e.preventDefault();
    if (await run("connect", { datasetId, token }, "Dataset connected", "Send a test event to check it.")) {
      setToken("");
      setEditing(false);
    }
  }
  function test(e: FormEvent) {
    e.preventDefault();
    void run("test", { testCode }, "Test event sent", "Look for \"Zeedra Test\" in Events Manager → Test events.");
  }
  async function disconnect() {
    if (!confirm("Stop sending lead results to Facebook? The saved token is deleted.")) return;
    if (await run("disconnect", {}, "Disconnected")) {
      setDatasetId("");
      setEditing(false);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Send lead results to Facebook"
        subtitle="Tells Meta which form leads turned out well, so your ads can find more like them"
        icon={<Send className="h-4 w-4" />}
        action={
          <Badge tone={capi.error ? "amber" : capi.connected ? "green" : "slate"}>
            {capi.connected && !capi.error ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
            {capi.error ? "Paused" : capi.connected ? "Connected" : "Not connected"}
          </Badge>
        }
      />
      <div className="space-y-4 p-5">
        <p className="text-xs leading-relaxed text-slate-600">
          Each time a Facebook or Instagram form lead changes stage, Zeedra sends Meta the lead&apos;s Meta ID, the stage and the time. No names, phone numbers or emails are sent.
        </p>
        {capi.error && (
          <p role="alert" className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
            {capi.error}
          </p>
        )}
        {capi.connected && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
            <span>Dataset {capi.datasetId}</span>
            <span>
              <b>{capi.sent}</b> sent
            </span>
            {capi.waiting > 0 && <span>{capi.waiting} waiting</span>}
            <span>Last sent: {capi.lastSentAt ? <TimeAgo date={capi.lastSentAt} /> : "never"}</span>
          </div>
        )}
        {form && (
          <form onSubmit={connect} className="space-y-3" autoComplete="off">
            <p className="text-xs leading-relaxed text-slate-600">
              In Meta Events Manager, open the dataset (pixel) your lead ads use. Copy its ID, then go to Settings → Conversions API → Generate access token.
            </p>
            <Field label="Dataset (pixel) ID">
              <input className="input" inputMode="numeric" required value={datasetId} onChange={(e) => setDatasetId(e.target.value)} />
            </Field>
            <Field label="Access token">
              <input className="input" type="password" autoComplete="new-password" required value={token} onChange={(e) => setToken(e.target.value)} />
            </Field>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" loading={busy === "connect"}>
                {capi.connected ? "Save new token" : "Connect"}
              </Button>
              {editing && <Button type="button" onClick={() => setEditing(false)}>Cancel</Button>}
            </div>
          </form>
        )}
        {capi.connected && (
          <>
            <form onSubmit={test} className="flex flex-wrap items-end gap-2">
              <Field label="Test event code">
                <input className="input" placeholder="TEST12345" required value={testCode} onChange={(e) => setTestCode(e.target.value)} />
              </Field>
              <Button type="submit" loading={busy === "test"}>
                Send test event
              </Button>
            </form>
            <div className="flex flex-wrap gap-2">
              {!form && <Button onClick={() => setEditing(true)}>Change dataset or token</Button>}
              <Button loading={busy === "disconnect"} onClick={disconnect}>
                Disconnect
              </Button>
            </div>
          </>
        )}
        {capi.refused.length > 0 && (
          <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
            <b>Not accepted recently</b>
            <ul className="mt-1 list-disc pl-4">
              {capi.refused.map((x, i) => (
                <li key={i}>
                  {x.stage}, <TimeAgo date={x.at} />: {x.error}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}
