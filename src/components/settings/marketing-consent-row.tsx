"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import type { OrgMarketingConsent } from "@/lib/wasi";
import { Modal } from "../modal";
import { TimeAgo } from "../time-ago";
import { useToast } from "../toast";
import { Badge, Button } from "../ui";

const URL = "/api/wasi/marketing-consent";
type State = OrgMarketingConsent & { refusal: string | null };

/** M4: the business confirms, once, that it collects WhatsApp marketing opt-in. State and wording always come live from Wasi. */
export function MarketingConsentRow() {
  const toast = useToast();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | "confirm" | "withdraw">(null);
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setTicked(false); // whatever was ticked may not be the text shown next
    try {
      setState(await api<State>(URL));
      setError(null);
    } catch (e) {
      setState(null);
      setDialog(null);
      setError(e instanceof Error ? e.message : "Could not load marketing consent.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const close = useCallback(() => setDialog(null), []);
  async function open(which: "confirm" | "withdraw") {
    setBusy(true);
    await load(); // the wording may have changed since the page opened
    setDialog(which);
    setBusy(false);
  }
  async function save(confirmed: boolean) {
    if (!state) return;
    setBusy(true);
    try {
      setState(await api<State>(URL, { method: "PUT", body: confirmed ? { confirmed, statementVersion: state.statement.version } : { confirmed } }));
      setDialog(null);
      toast.success(confirmed ? "Marketing consent confirmed" : "Marketing consent withdrawn");
    } catch (e) {
      toast.error("Marketing consent not changed", e instanceof Error ? e.message : undefined);
      await load(); // new wording, or the real state after an unclear answer
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 p-3">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          Marketing consent
          {state && <Badge tone={state.confirmed ? "green" : "amber"}>{state.confirmed ? "Confirmed" : "Not confirmed"}</Badge>}
          {state?.confirmed && state.confirmedAt && (
            <span className="text-xs font-normal text-slate-500">
              <TimeAgo date={state.confirmedAt} />
            </span>
          )}
        </p>
        <p className="mt-1 text-xs text-slate-500" role={error ? "alert" : undefined}>
          {error ??
            (!state
              ? "Checking…"
              : state.confirmed
                ? "Marketing templates can go to leads with no recorded choice. Leads who opted out stay blocked."
                : "Marketing templates are refused for leads with no recorded opt-in until your business confirms that it collects consent.")}
        </p>
        {state?.refusal && <p className="mt-1 text-xs text-slate-500">{state.refusal}</p>}
      </div>
      {error ? (
        <Button size="sm" onClick={load}>
          Try again
        </Button>
      ) : (
        state &&
        !state.refusal && (
          <Button size="sm" variant={state.confirmed ? "secondary" : "primary"} loading={busy && !dialog} onClick={() => open(state.confirmed ? "withdraw" : "confirm")}>
            {state.confirmed ? "Withdraw" : "Enable"}
          </Button>
        )
      )}

      <Modal
        open={dialog !== null && state !== null}
        onClose={close}
        title={dialog === "withdraw" ? "Withdraw marketing consent" : "Enable marketing consent"}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            {dialog === "withdraw" ? (
              <Button variant="danger" loading={busy} disabled={busy} onClick={() => save(false)}>
                Withdraw
              </Button>
            ) : (
              <Button variant="primary" loading={busy} disabled={busy || !ticked} onClick={() => save(true)}>
                Confirm
              </Button>
            )}
          </>
        }
      >
        {dialog === "withdraw" ? (
          <p className="text-sm text-slate-600">Marketing templates will again be refused for leads with no recorded opt-in. Utility templates and normal chat still go out.</p>
        ) : (
          <div className="space-y-4 text-sm">
            <p className="text-slate-600">
              After you confirm, flows, automations and broadcasts can send Marketing templates to every lead with no recorded choice, <b>including imported leads</b>. Only confirm if this is true for all of them.
            </p>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-slate-200 p-3">
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={ticked} disabled={busy} onChange={(e) => setTicked(e.target.checked)} />
              <span className="whitespace-pre-wrap">{state?.statement.text}</span>
            </label>
            <p className="text-xs text-slate-500">Your email address is recorded with this confirmation.</p>
          </div>
        )}
      </Modal>
    </div>
  );
}
