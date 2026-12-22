"use client";

import { useEffect, useRef, useState } from "react";
import { format, isSameDay } from "date-fns";
import { Send, Sparkles, Check, CheckCheck, AlertCircle, Bot, FileText, ExternalLink, Download, Film, Mic, Image as ImageIcon } from "lucide-react";
import clsx from "clsx";
import { Button, Field } from "../ui";
import { Modal } from "../modal";
import { api } from "@/lib/client";
import { useToast } from "../toast";
import { isInlineImage } from "@/lib/media-inline";
import { customVariables } from "@/lib/template-vars";
import { paramValueError } from "@/lib/template-rules";
import { humanize } from "@/lib/text";

/** A template the thread can send; `body` tells which of its variables someone has to type (T2). */
export interface SendTemplate {
  key: string;
  name: string;
  body: string;
}

export interface WaMessage {
  id: string;
  direction: string;
  body: string;
  status: string;
  automated: boolean;
  templateKey: string | null;
  error: string | null;
  createdAt: string | Date;
  media?: { id: string; kind: string; mimeType: string; filename: string | null; status: string; attempts: number } | null;
}

const MEDIA_LABEL: Record<string, string> = { image: "Photo", sticker: "Sticker", video: "Video", audio: "Voice note", voice: "Voice note", document: "Document" };
/** True when the body is the "[image message]" stand-in rather than a caption. */
const isPlaceholder = (body: string) => /^\[[\w-]+ message\]$/.test(body);

/** W8: a customer's file. Images (JPEG/PNG/WebP only) inline; anything else a download link. */
function MediaView({ media, caption, canOpen }: { media: NonNullable<WaMessage["media"]>; caption: string | null; canOpen: boolean }) {
  const label = MEDIA_LABEL[media.kind] ?? "File";
  const Icon = media.kind === "video" ? Film : media.kind === "audio" || media.kind === "voice" ? Mic : media.kind === "image" || media.kind === "sticker" ? ImageIcon : FileText;
  const note = (text: string) => (
    <div className="mb-1 flex items-center gap-1.5 rounded-md bg-slate-100 px-2 py-1.5 text-xs text-slate-600">
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      {label}: {text}
    </div>
  );
  // Pending files are retried for ~30 days; after a few failed tries "Downloading…" would mislead.
  if (media.status === "pending") return note(media.attempts >= 3 ? "Not downloaded yet" : "Downloading…");
  if (media.status === "expired") return note("File not available any more");
  if (!canOpen) return note("you need WhatsApp access to open it");
  const href = `/api/whatsapp/media/${media.id}`;
  if ((media.kind === "image" || media.kind === "sticker") && isInlineImage(media.mimeType))
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className="mb-1 block rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500">
        {/* eslint-disable-next-line @next/next/no-img-element -- private, authenticated file */}
        <img src={href} alt={caption || `${label} from customer`} loading="lazy" className="max-h-64 max-w-full rounded-md object-contain" />
      </a>
    );
  return (
    <a href={href} download className="mb-1 flex items-center gap-1.5 rounded-md bg-slate-100 px-2 py-1.5 text-xs font-medium text-emerald-700 hover:bg-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500">
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="break-all">Download {label.toLowerCase()}{media.filename ? `: ${media.filename}` : ""}</span>
      <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    </a>
  );
}

function StatusIcon({ s }: { s: string }) {
  if (s === "READ") return <CheckCheck className="h-3.5 w-3.5 text-sky-500" />;
  if (s === "DELIVERED") return <CheckCheck className="h-3.5 w-3.5 text-slate-400" />;
  if (s === "SENT" || s === "SIMULATED") return <Check className="h-3.5 w-3.5 text-slate-400" />;
  if (s === "FAILED") return <AlertCircle className="h-3.5 w-3.5 text-rose-500" />;
  return null;
}

export function WhatsAppThread({
  leadId,
  initial,
  templates,
  height = 460,
  canSend = true,
}: {
  leadId: string;
  initial?: WaMessage[];
  templates: SendTemplate[];
  height?: number | string;
  canSend?: boolean;
}) {
  const [messages, setMessages] = useState<WaMessage[]>(initial ?? []);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [simLink, setSimLink] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const toast = useToast();

  async function reload() {
    const r = await api<WaMessage[]>(`/api/leads/${leadId}/messages`).catch(() => null);
    if (r) setMessages(r);
  }

  useEffect(() => {
    if (!initial) reload();
    api("/api/whatsapp", { body: { action: "markRead", leadId } }).catch(() => {});
    const t = setInterval(reload, 20_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId]);

  // Braces matter: Chrome's scrollIntoView now returns a Promise, and an effect may only return a clean-up function.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  // T2: a template with its own variables ({{offer_price}}) asks for their values before sending.
  const [askFor, setAskFor] = useState<SendTemplate | null>(null);
  function pickTemplate(key: string) {
    const t = templates.find((x) => x.key === key);
    if (!t) return;
    if (customVariables(t.body).length) setAskFor(t);
    else send({ templateKey: t.key });
  }

  async function send(payload: { body?: string; templateKey?: string; params?: Record<string, string> }): Promise<boolean> {
    setSending(true);
    try {
      const r = await api<{ status: string; error?: string; waLink: string }>("/api/whatsapp", { body: { action: "send", leadId, ...payload } });
      if (r.status === "FAILED") toast.error("WhatsApp failed", r.error);
      else if (r.status === "SIMULATED") {
        setSimLink(r.waLink);
        toast.info("Logged (WhatsApp isn't connected)", "Use 'Open in WhatsApp' to send from your phone, or connect WhatsApp in Settings → Integrations.");
      }
      setText("");
      await reload();
      return true;
    } catch (e) {
      toast.error("Send failed", e instanceof Error ? e.message : undefined);
      return false;
    } finally {
      setSending(false);
    }
  }

  async function draft() {
    setDrafting(true);
    try {
      const r = await api<{ draft: string; source: string }>("/api/whatsapp", { body: { action: "draft", leadId } });
      setText(r.draft);
    } catch (e) {
      toast.error("Could not draft reply", e instanceof Error ? e.message : undefined);
    } finally {
      setDrafting(false);
    }
  }

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200" style={{ height }}>
      <div
        className="flex-1 space-y-2 overflow-y-auto px-3 py-4"
        style={{ backgroundColor: "#efeae2", backgroundImage: "radial-gradient(rgba(0,0,0,0.035) 1px, transparent 1px)", backgroundSize: "14px 14px" }}
      >
        {messages.length === 0 && <div className="mx-auto mt-10 w-fit rounded-lg bg-white/80 px-3 py-2 text-xs text-slate-500">No messages yet. Say hello to start the conversation.</div>}
        {messages.map((m, i) => {
          const d = new Date(m.createdAt);
          const prev = messages[i - 1];
          const showDay = !prev || !isSameDay(new Date(prev.createdAt), d);
          const out = m.direction === "OUT";
          return (
            <div key={m.id}>
              {showDay && <div className="mx-auto my-2 w-fit rounded-md bg-white/90 px-2 py-0.5 text-[11px] text-slate-500 shadow-sm">{format(d, "d MMM yyyy")}</div>}
              <div className={clsx("flex", out ? "justify-end" : "justify-start")}>
                <div className={clsx("max-w-[82%] rounded-lg px-3 py-1.5 text-[13px] leading-snug shadow-sm", out ? "rounded-tr-none bg-[#d9fdd3]" : "rounded-tl-none bg-white")}>
                  {(m.automated || m.templateKey) && (
                    <div className="mb-0.5 flex items-center gap-1 text-[10px] font-medium text-emerald-700">
                      {m.automated ? <Bot className="h-3 w-3" /> : <FileText className="h-3 w-3" />}
                      {m.automated ? "Automation" : "Template"}
                      {m.templateKey && ` · ${m.templateKey}`}
                    </div>
                  )}
                  {m.media && <MediaView media={m.media} caption={isPlaceholder(m.body) ? null : m.body} canOpen={canSend} />}
                  {!(m.media && isPlaceholder(m.body)) && <div className="whitespace-pre-wrap break-words text-slate-800">{m.body}</div>}
                  {m.error && <div className="mt-1 text-[11px] text-rose-600">{m.error}</div>}
                  <div className="mt-0.5 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                    {format(d, "h:mm a")}
                    {out && <StatusIcon s={m.status} />}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>
      {canSend && (
        <div className="space-y-2 border-t border-slate-200 bg-white p-2.5">
          {simLink && (
            <a href={simLink} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-1.5 rounded-lg bg-emerald-50 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100">
              <ExternalLink className="h-3.5 w-3.5" /> Open last message in WhatsApp
            </a>
          )}
          <div className="flex gap-2">
            <select
              className="input h-8 w-auto max-w-[12rem] py-0 text-xs"
              value=""
              onChange={(e) => e.target.value && pickTemplate(e.target.value)}
              disabled={sending}
              aria-label="Send template"
            >
              <option value="">Send template…</option>
              {templates.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.name}
                </option>
              ))}
            </select>
            <Button size="sm" variant="ghost" onClick={draft} loading={drafting} className="text-violet-700 hover:bg-violet-50">
              {!drafting && <Sparkles className="h-3.5 w-3.5" />} AI reply
            </Button>
          </div>
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) send({ body: text.trim() });
            }}
          >
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (text.trim()) send({ body: text.trim() });
                }
              }}
              rows={Math.min(5, Math.max(1, text.split("\n").length))}
              placeholder="Type a message"
              className="input resize-none"
            />
            <button type="submit" disabled={sending || !text.trim()} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-40" aria-label="Send">
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
      {askFor && (
        <TemplateValues
          template={askFor}
          sending={sending}
          onClose={() => setAskFor(null)}
          onSend={async (params) => {
            if (await send({ templateKey: askFor.key, params })) setAskFor(null);
          }}
        />
      )}
    </div>
  );
}

/** T2: one field per variable the template's author added; Zeedra's own variables are filled in from the lead by the server. */
function TemplateValues({ template, sending, onClose, onSend }: { template: SendTemplate; sending: boolean; onClose: () => void; onSend: (params: Record<string, string>) => void }) {
  const vars = customVariables(template.body);
  const [values, setValues] = useState<Record<string, string>>({});
  const [tried, setTried] = useState(false);
  const errors = Object.fromEntries(vars.map((v) => [v, paramValueError(values[v] ?? "")]));
  const ok = vars.every((v) => !errors[v]);
  // Typed values replace their variables; Zeedra's own stay as {{name}} until the server fills them from the lead.
  const submit = () => {
    setTried(true);
    if (ok) onSend(Object.fromEntries(vars.map((v) => [v, values[v].trim()])));
  };
  const preview = template.body.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (m, v: string) => (vars.includes(v) && values[v]?.trim() ? values[v].trim() : m));
  return (
    <Modal
      open
      onClose={onClose}
      title={`Send ${template.name}`}
      subtitle="Type the values this template needs. Details like the customer's name are filled in automatically."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={sending} onClick={submit}>
            <Send className="h-4 w-4" /> Send
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {vars.map((v, i) => (
          <Field key={v} label={humanize(v)} error={tried ? errors[v] : null}>
            <input
              className="input"
              autoFocus={i === 0}
              value={values[v] ?? ""}
              aria-invalid={tried && !!errors[v]}
              onChange={(e) => setValues({ ...values, [v]: e.target.value })}
            />
          </Field>
        ))}
        <button type="submit" hidden />
      </form>
      <div className="mt-4 rounded-lg p-3" style={{ backgroundColor: "#efeae2" }}>
        <div className="text-[11px] font-medium text-slate-600">Preview</div>
        <div className="mt-1 w-fit max-w-full whitespace-pre-wrap break-words rounded-lg rounded-tr-none bg-[#d9fdd3] px-3 py-1.5 text-[13px] text-slate-800 shadow-sm">{preview}</div>
      </div>
    </Modal>
  );
}
