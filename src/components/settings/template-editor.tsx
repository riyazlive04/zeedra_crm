"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { AlertTriangle, Braces, ChevronDown, ChevronUp, ExternalLink, FileText, ImageIcon, List, Paperclip, Phone, Plus, Reply, Trash2, Video } from "lucide-react";
import { Badge, Button, Field, Skeleton, type Tone } from "../ui";
import { Modal } from "../modal";
import { Segmented } from "../form-controls";
import { api, ClientError } from "@/lib/client";
import { useToast } from "../toast";
import { humanize, templateKeyFromName } from "@/lib/text";
import { TEMPLATE_SAMPLE_VARS } from "@/lib/template-vars";
import {
  CUSTOM_VAR_NAME,
  HEADER_FILE,
  LIMITS,
  bodyVariables,
  headerFileError,
  isBuiltInVar,
  normalisePhone,
  templateErrors,
  type ButtonType,
  type HeaderType,
  type TemplateButton,
} from "@/lib/template-rules";

export interface Template {
  id: string;
  key: string;
  name: string;
  category: string;
  metaTemplateName: string | null;
  wasiTemplateId: string | null;
  wasiStatus: string | null;
  rejectionReason: string | null;
  language: string;
  body: string;
  active: boolean;
  // T1 template builder (optional until every caller passes them)
  headerType?: string | null;
  headerText?: string | null;
  headerMediaUrl?: string | null;
  headerMediaName?: string | null;
  hasHeaderFile?: boolean;
  footer?: string | null;
  buttons?: unknown;
  paramExamples?: unknown;
}

const WA_STATUS: Record<string, [Tone, string]> = {
  approved: ["green", "Approved"],
  pending: ["amber", "In review"],
  rejected: ["rose", "Rejected"],
  paused: ["orange", "Paused by WhatsApp"],
  disabled: ["red", "Disabled by WhatsApp"],
  missing: ["slate", "Missing in WhatsApp"],
};
export const statusBadge = (s: string | null) => {
  const [tone, label] = (s && WA_STATUS[s]) || ["slate", "Not submitted"];
  return <Badge tone={tone}>{label}</Badge>;
};

export const HEADER_LABEL: Record<HeaderType, string> = { NONE: "None", TEXT: "Text", IMAGE: "Image", VIDEO: "Video", DOCUMENT: "Document" };
const BUTTON_META: Record<ButtonType, { label: string; icon: typeof Reply }> = {
  QUICK_REPLY: { label: "Quick reply", icon: Reply },
  URL: { label: "Visit website", icon: ExternalLink },
  PHONE_NUMBER: { label: "Call phone number", icon: Phone },
};
const VAR_LABEL: Record<string, string> = {
  name: "Customer name", fullName: "Customer full name", company: "Your company name", companyPhone: "Company phone", leadCode: "Lead code", city: "City",
  bill: "Monthly bill", units: "Monthly units", kw: "System size (kW)", panels: "Number of panels", panelWattage: "Panel wattage", cost: "System cost",
  subsidy: "Subsidy", netCost: "Cost after subsidy", savings: "Monthly savings", annualSavings: "Yearly savings", payback: "Payback (years)", emi: "EMI",
  loanTenure: "Loan tenure (years)", salesperson: "Salesperson name", salespersonPhone: "Salesperson phone", date: "Appointment date", time: "Appointment time",
  quoteNumber: "Quote number", validUntil: "Quote valid until", quoteLink: "Quote link", projectStage: "Project stage", projectCode: "Project code",
};
const LANGUAGES = [["en", "English"], ["ta", "Tamil"], ["hi", "Hindi"], ["te", "Telugu"], ["kn", "Kannada"], ["ml", "Malayalam"], ["mr", "Marathi"], ["gu", "Gujarati"], ["bn", "Bengali"]];
const isMedia = (h: HeaderType): h is "IMAGE" | "VIDEO" | "DOCUMENT" => h === "IMAGE" || h === "VIDEO" || h === "DOCUMENT";
const isQR = (b: { type: ButtonType }) => b.type === "QUICK_REPLY";

/** Stored buttons (JSON) → editor rows; anything malformed is dropped. */
export function parseButtons(v: unknown): TemplateButton[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((b) => {
    if (!b || typeof b.text !== "string" || !(b.type in BUTTON_META)) return [];
    const phone = typeof b.phone === "string" ? b.phone : typeof b.phone_number === "string" ? b.phone_number : "";
    return [{ type: b.type as ButtonType, text: b.text, url: typeof b.url === "string" ? b.url : "", phone }];
  });
}
const parseSamples = (v: unknown): Record<string, string> =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, s]) => typeof s === "string" || typeof s === "number").map(([k, s]) => [k, String(s)])) : {};

/** A server message → the field it names (zod detail path first, then keywords), or null for the top alert. */
function fieldOf(msg: string, path?: string): string | null {
  if (path) {
    const [head, a, b] = path.split(".");
    if (head === "paramExamples" && a) return `sample.${a}`;
    if (head === "buttons") return a && b ? `button.${a}.${b}` : "buttons";
    if (head === "file") return "headerFile";
    if (["name", "key", "metaTemplateName", "headerText", "headerMediaUrl", "body", "footer"].includes(head)) return head;
  }
  const m = msg.toLowerCase();
  const v = msg.match(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/)?.[1];
  if (m.includes("sample") && v) return `sample.${v}`;
  if (m.includes("header text")) return "headerText";
  if (m.includes("header") || m.includes("4 mb") || m.includes("file")) return /link|url/.test(m) ? "headerMediaUrl" : "headerFile";
  if (m.includes("footer")) return "footer";
  if (m.includes("button")) return "buttons";
  if (m.includes("whatsapp name")) return "metaTemplateName";
  if (/\bkey\b/.test(m)) return "key";
  if (/sample|variable|message|body|\{\{/.test(m)) return "body";
  if (m.includes("name")) return "name";
  return null;
}

type Row = TemplateButton & { id: number };
const FOCUSABLE = 'input, [role="menuitem"]:not(:disabled)';

/** Popover menu: ↑/↓ move, Enter selects, Esc closes it (not the modal) and returns focus to the trigger. */
function Menu({ id, label, align = "left", children }: { id: string; label: ReactNode; align?: "left" | "right"; children: (close: (refocus?: boolean) => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    document.getElementById(id)?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    const outside = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, id]);
  function onKeyDown(e: React.KeyboardEvent) {
    if (!open) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const items = Array.from(document.getElementById(id)?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      const i = items.indexOf(document.activeElement as HTMLElement);
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }
  }
  return (
    <div
      ref={wrap}
      className="relative"
      onKeyDown={onKeyDown}
      onBlur={(e) => e.relatedTarget && !wrap.current?.contains(e.relatedTarget as Node) && setOpen(false)}
    >
      <Button ref={trigger} id={`${id}-trigger`} size="sm" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        {label}
      </Button>
      {open && (
        <div id={id} role="menu" className={clsx("card absolute z-20 mt-1 max-h-64 w-72 overflow-y-auto p-1 shadow-pop", align === "right" ? "right-0" : "left-0")}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

const itemClass = "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-slate-700 outline-none hover:bg-slate-50 focus:bg-sun-50 disabled:cursor-not-allowed disabled:text-slate-400";

function VariableMenuBody({ onPick }: { onPick: (v: string) => void }) {
  const [q, setQ] = useState("");
  const [custom, setCustom] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const s = q.trim().toLowerCase();
  const list = Object.keys(TEMPLATE_SAMPLE_VARS).filter((v) => !s || v.toLowerCase().includes(s) || (VAR_LABEL[v] ?? "").toLowerCase().includes(s));
  return (
    <>
      <input className="input mb-1 py-1.5 text-xs" placeholder="Search" aria-label="Search variables" value={q} onChange={(e) => setQ(e.target.value)} />
      {list.map((v) => (
        <button key={v} type="button" role="menuitem" className={itemClass} onClick={() => onPick(v)}>
          <span>{VAR_LABEL[v] ?? humanize(v)}</span>
          <code className="font-mono text-[10px] text-slate-500">{`{{${v}}}`}</code>
        </button>
      ))}
      {!list.length && <p className="px-2 py-1.5 text-xs text-slate-500">No match.</p>}
      <div className="mt-1 border-t border-slate-100 pt-1">
        {custom === null ? (
          <button type="button" role="menuitem" className={itemClass} onClick={() => setCustom("")}>
            Custom variable…
          </button>
        ) : (
          <div className="p-1">
            <Field label="Variable name" error={err} hint="Name, like offer_price">
              <input
                autoFocus
                className="input py-1.5 font-mono text-xs"
                value={custom}
                aria-invalid={err ? true : undefined}
                onChange={(e) => {
                  setCustom(e.target.value.toLowerCase().replace(/\s+/g, "_"));
                  setErr(null);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  if (CUSTOM_VAR_NAME.test(custom)) onPick(custom);
                  else setErr("Use small letters, numbers and _ only, starting with a letter.");
                }}
              />
            </Field>
          </div>
        )}
      </div>
    </>
  );
}

function Count({ id, n, max }: { id: string; n: number; max: number }) {
  return (
    <span id={id} aria-live={n >= max * 0.8 ? "polite" : "off"} className={clsx("block text-right text-[11px]", n > max ? "text-rose-600" : "text-slate-400")}>
      {n}/{max}
      <span className="sr-only"> characters</span>
    </span>
  );
}

function Section({ id, title, desc, action, children }: { id: string; title: string; desc?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3 border-t border-slate-100 pt-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 id={`${id}-title`} className="text-sm font-semibold text-slate-900">
            {title}
          </h3>
          {desc && <p className="text-xs text-slate-500">{desc}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Saved header image: skeleton until loaded, the file name if it fails. */
function StoredImage({ src, name }: { src: string; name: string }) {
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");
  if (state === "error") return <FileChip name={name} icon={ImageIcon} />;
  return (
    <>
      {state === "loading" && <Skeleton className="h-16 w-16" />}
      {/* eslint-disable-next-line @next/next/no-img-element -- authenticated route, not optimisable */}
      <img src={src} alt={name} onLoad={() => setState("ok")} onError={() => setState("error")} className={clsx("h-16 w-16 rounded-md border border-slate-200 object-cover", state !== "ok" && "hidden")} />
    </>
  );
}
const FileChip = ({ name, icon: Icon }: { name: string; icon: typeof Reply }) => (
  <span className="chip max-w-full border-slate-200 bg-slate-50 text-slate-700">
    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
    <span className="truncate">{name}</span>
  </span>
);

function Preview({ headerType, headerText, imageSrc, docName, body, sample, footer, buttons }: { headerType: HeaderType; headerText: string; imageSrc: string | null; docName: string | null; body: string; sample: (v: string) => string; footer: string; buttons: Row[] }) {
  const shown = buttons.length > 3 ? buttons.slice(0, 2) : buttons;
  return (
    <div aria-hidden="true">
      <div className="rounded-xl p-4" style={{ backgroundColor: "#efeae2", backgroundImage: "radial-gradient(rgba(0,0,0,0.035) 1px, transparent 1px)", backgroundSize: "14px 14px" }}>
        <div className="ml-auto max-w-[90%]">
          <div className="rounded-lg rounded-tr-none bg-[#d9fdd3] px-2 pb-1 pt-2 text-[13px] leading-snug shadow-sm">
            {headerType === "TEXT" && headerText && <p className="mb-1 px-1 font-semibold">{headerText}</p>}
            {headerType === "IMAGE" &&
              (imageSrc ? (
                // eslint-disable-next-line @next/next/no-img-element -- local object URL or authenticated route
                <img src={imageSrc} alt="" className="mb-1 aspect-[1.91/1] w-full rounded-md object-cover" />
              ) : (
                <div className="mb-1 flex aspect-[1.91/1] items-center justify-center rounded-md bg-slate-300/60 text-slate-500"><ImageIcon className="h-8 w-8" /></div>
              ))}
            {headerType === "VIDEO" && <div className="mb-1 flex aspect-[1.91/1] items-center justify-center rounded-md bg-slate-800 text-white/80"><Video className="h-8 w-8" /></div>}
            {headerType === "DOCUMENT" && (
              <div className="mb-1 flex items-center gap-2 rounded-md bg-white/60 px-2 py-2 text-xs">
                <FileText className="h-5 w-5 shrink-0 text-rose-500" />
                <span className="truncate">{docName || "Document"}</span>
              </div>
            )}
            <p className="whitespace-pre-wrap break-words px-1">
              {body.split(/(\{\{\s*[a-zA-Z0-9_]+\s*\}\})/).map((part, i) => {
                if (i % 2 === 0) return part;
                const v = part.replace(/[{}\s]/g, "");
                const s = sample(v);
                return s ? <span key={i} className="rounded bg-sun-100 px-0.5">{s}</span> : <span key={i} className="rounded bg-rose-100 px-0.5">{part}</span>;
              })}
            </p>
            {footer && <p className="mt-1 px-1 text-[11px] text-slate-500">{footer}</p>}
            <p className="px-1 text-right text-[10px] text-slate-500">10:30</p>
          </div>
          {shown.map((b) => {
            const Icon = BUTTON_META[b.type].icon;
            return (
              <div key={b.id} className="mt-1 flex items-center justify-center gap-1.5 rounded-lg bg-white py-2 text-center text-[13px] text-sky-600 shadow-sm">
                <Icon className="h-3.5 w-3.5" /> {b.text || BUTTON_META[b.type].label}
              </div>
            );
          })}
          {buttons.length > 3 && (
            <div className="mt-1 flex items-center justify-center gap-1.5 rounded-lg bg-white py-2 text-center text-[13px] text-sky-600 shadow-sm">
              <List className="h-3.5 w-3.5" /> See all options
            </div>
          )}
        </div>
      </div>
      <p className="mt-2 text-[11px] text-slate-500">Samples are only for Meta&apos;s review. Customers see real values.</p>
    </div>
  );
}

let rowSeq = 0;
const toRows = (bs: TemplateButton[]): Row[] => bs.map((b) => ({ ...b, id: ++rowSeq }));
const contentOf = (f: { body: string; headerType: string; headerText: string; headerMediaUrl: string; footer: string; buttons: Row[] }) =>
  JSON.stringify([f.body, f.headerType, f.headerText, f.headerMediaUrl, f.footer, f.buttons.map(({ type, text, url, phone }) => [type, text, url, phone])]);

export function TemplateEditor({ t, wasi, onClose }: { t: Template | null; wasi: string | null; onClose: () => void }) {
  const [f, setF] = useState(() => ({
    key: t?.key ?? "",
    name: t?.name ?? "",
    category: t?.category ?? "UTILITY",
    metaTemplateName: t?.metaTemplateName ?? "",
    language: t?.language ?? "en",
    body: t?.body ?? "Hi {{name}}, ",
    active: t?.active ?? true,
    headerType: ((t?.headerType && t.headerType in HEADER_LABEL ? t.headerType : "NONE") as HeaderType),
    headerText: t?.headerText ?? "",
    headerMediaUrl: t?.headerMediaUrl ?? "",
    footer: t?.footer ?? "",
    buttons: toRows(parseButtons(t?.buttons)),
  }));
  const [initialContent] = useState(() => contentOf(f));
  const [samples, setSamples] = useState(() => parseSamples(t?.paramExamples));
  // After a create whose submit failed the template exists, so saving again updates (and resubmits) it.
  const [saved, setSaved] = useState(t);
  const [file, setFile] = useState<File | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [storedRemoved, setStoredRemoved] = useState(false);
  const [showLink, setShowLink] = useState(!!t?.headerMediaUrl);
  const [advanced, setAdvanced] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const [serverErrs, setServerErrs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const formRef = useRef<HTMLFieldSetElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const caret = useRef<[number, number] | null>(null);
  const focusAfter = useRef<string | null>(null);
  const router = useRouter();
  const toast = useToast();

  const autoKey = f.name.trim() ? templateKeyFromName(f.name) : "";
  const locked = !!saved?.wasiTemplateId; // WhatsApp keeps its name, category and language once submitted; the display name stays editable
  const fileRule = isMedia(f.headerType) ? HEADER_FILE[f.headerType] : null;
  const media = fileRule !== null;
  const storedUsable = !!saved?.hasHeaderFile && !storedRemoved && saved.headerType === f.headerType;
  const vars = bodyVariables(f.body);
  const changed = contentOf(f) !== initialContent || !!file || storedRemoved;
  const sample = (v: string) => samples[v]?.trim() || (isBuiltInVar(v) ? String(TEMPLATE_SAMPLE_VARS[v]) : "");

  const errors = templateErrors({ ...f, samples, hasFile: !!file || storedUsable }, { wasi: !!wasi });
  if (fileErr && media) errors.headerFile = fileErr;
  const err = (k: string): string | undefined => serverErrs[k] ?? (submitted || touched.has(k) || (k === "headerText" && f.headerText.includes("{{")) ? errors[k] : undefined);
  const touch = (k: string) => setTouched((s) => (s.has(k) ? s : new Set(s).add(k)));
  const domId = (k: string) => `tpl-${k.replace(/\./g, "-")}`;
  const bind = (k: string, describedBy?: string) => ({ id: domId(k), onBlur: () => touch(k), "aria-invalid": err(k) ? true : undefined, "aria-describedby": describedBy });

  function set(patch: Partial<typeof f>) {
    setF((x) => ({ ...x, ...patch }));
    if (Object.keys(serverErrs).length) setServerErrs({});
  }

  // Local preview of a newly chosen file; revoked when it changes or the editor closes.
  useEffect(() => {
    if (!file) return setObjectUrl(null);
    const url = URL.createObjectURL(file);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Keep focus on the control that moved a button row (or its sibling arrow when it became disabled at an edge).
  useEffect(() => {
    const id = focusAfter.current;
    if (!id) return;
    focusAfter.current = null;
    const el = document.getElementById(id) as HTMLButtonElement | null;
    const other = document.getElementById(id.endsWith("-up") ? id.replace(/-up$/, "-down") : id.replace(/-down$/, "-up")) as HTMLButtonElement | null;
    (el && !el.disabled ? el : (other ?? document.getElementById("tpl-button-menu-trigger")))?.focus();
  }, [f.buttons]);

  function pickFile(next: File | undefined) {
    if (!next || !media) return;
    const e = headerFileError(f.headerType, next);
    setFileErr(e);
    touch("headerFile");
    if (e) {
      if (next.size > LIMITS.fileBytes) setShowLink(true);
      return;
    }
    setFile(next);
    set({ headerMediaUrl: "" });
  }

  function setHeaderType(v: HeaderType | null) {
    if (!v || v === f.headerType) return;
    set({ headerType: v });
    setFile(null);
    setFileErr(null);
  }

  function insertVar(v: string) {
    const token = `{{${v}}}`;
    const [s, e] = caret.current ?? [f.body.length, f.body.length];
    set({ body: f.body.slice(0, s) + token + f.body.slice(e) });
    const pos = s + token.length;
    caret.current = [pos, pos];
    requestAnimationFrame(() => {
      bodyRef.current?.focus();
      bodyRef.current?.setSelectionRange(pos, pos);
    });
  }
  const saveCaret = (el: HTMLTextAreaElement) => (caret.current = [el.selectionStart, el.selectionEnd]);

  const setButton = (id: number, patch: Partial<TemplateButton>) => set({ buttons: f.buttons.map((b) => (b.id === id ? { ...b, ...patch } : b)) });
  function addButton(type: ButtonType) {
    const row: Row = { type, text: "", url: "", phone: "", id: ++rowSeq };
    const last = f.buttons.findLastIndex((b) => isQR(b) === (type === "QUICK_REPLY"));
    const at = last === -1 ? f.buttons.length : last + 1;
    set({ buttons: [...f.buttons.slice(0, at), row, ...f.buttons.slice(at)] });
    requestAnimationFrame(() => document.getElementById(domId(`btn-${row.id}-text`))?.focus());
  }
  function moveButton(i: number, dir: -1 | 1) {
    const j = i + dir;
    const list = [...f.buttons];
    [list[i], list[j]] = [list[j], list[i]];
    focusAfter.current = domId(`btn-${list[j].id}-${dir < 0 ? "up" : "down"}`);
    set({ buttons: list });
    setAnnounce(`Moved to position ${j + 1} of ${list.length}`);
  }
  function removeButton(i: number) {
    const near = f.buttons[i + 1] ?? f.buttons[i - 1];
    focusAfter.current = near ? domId(`btn-${near.id}-remove`) : "tpl-button-menu-trigger";
    set({ buttons: f.buttons.filter((_, k) => k !== i) });
    setAnnounce("Button removed");
  }
  const qrFirst = f.buttons.length > 0 && isQR(f.buttons[0]);
  const bothGroups = f.buttons.some(isQR) && f.buttons.some((b) => !isQR(b));
  const swapGroups = () => set({ buttons: qrFirst ? [...f.buttons.filter((b) => !isQR(b)), ...f.buttons.filter(isQR)] : [...f.buttons.filter(isQR), ...f.buttons.filter((b) => !isQR(b))] });

  function focusFirstInvalid() {
    requestAnimationFrame(() => {
      const el = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid]');
      el?.scrollIntoView({ block: "center" });
      el?.focus();
    });
  }

  async function submit() {
    setSubmitted(true);
    setError(null);
    setServerErrs({});
    if (file) {
      const e = headerFileError(f.headerType, file);
      if (e) {
        errors.headerFile = e;
        setFileErr(e);
      }
    }
    if (Object.keys(errors).length) {
      if (errors.key) setAdvanced(true);
      focusFirstInvalid();
      return;
    }
    setBusy(true);
    try {
      const link = media ? f.headerMediaUrl.trim() : "";
      const data = {
        ...(saved ? {} : { key: f.key }),
        name: f.name,
        category: f.category,
        metaTemplateName: f.metaTemplateName || null,
        language: f.language,
        body: f.body,
        active: f.active,
        headerType: f.headerType,
        headerText: f.headerType === "TEXT" ? f.headerText.trim() : null,
        headerMediaUrl: link || null,
        footer: f.footer.trim() || null,
        buttons: f.buttons.map(({ type, text, url, phone }) =>
          type === "URL" ? { type, text: text.trim(), url: (url ?? "").trim() } : type === "PHONE_NUMBER" ? { type, text: text.trim(), phone: normalisePhone(phone ?? "") } : { type, text: text.trim() },
        ),
        // Only samples for variables still in the body; Zeedra's own variables only when the user typed one.
        paramExamples: Object.fromEntries(vars.flatMap((v) => (samples[v]?.trim() ? [[v, samples[v].trim()]] : []))),
      };
      const url = saved ? `/api/templates/${saved.id}` : "/api/templates";
      const method = saved ? "PATCH" : "POST";
      let form: FormData | undefined;
      if (file && media && !link) {
        form = new FormData();
        form.append("data", JSON.stringify(data));
        form.append("file", file);
      }
      const r = await api<Template & { wasiError?: string; wasiWarning?: string }>(url, form ? { method, form } : { method, body: data });
      router.refresh();
      if (r.wasiError) {
        setSaved(r);
        setFile(null);
        setStoredRemoved(false);
        const taken = /already|taken/i.test(r.wasiError) && /name/i.test(r.wasiError);
        if (taken) setServerErrs({ metaTemplateName: "That WhatsApp name is already used. Change it." });
        setError(`Saved in Zeedra, not submitted to WhatsApp. Try Save again. ${r.wasiError}`);
        toast.error("Saved in Zeedra, not submitted to WhatsApp", r.wasiError);
        return;
      }
      if (r.wasiWarning) {
        // Submitted, but WhatsApp kept a part the edit removed: keep the editor open with the reason.
        setSaved(r);
        setFile(null);
        setStoredRemoved(false);
        setError(r.wasiWarning);
        toast.error("WhatsApp kept part of the old template", r.wasiWarning);
        return;
      }
      toast.success(saved ? "Template saved" : "Template created", r.wasiStatus === "pending" ? "Submitted to Meta for review" : undefined);
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not save";
      const fieldErrs: Record<string, string> = {};
      if (e instanceof ClientError && [400, 409].includes(e.status)) {
        for (const d of e.details?.length ? e.details : [{ path: "", message: e.message }]) {
          const k = fieldOf(d.message, d.path);
          if (k) fieldErrs[k] = d.message;
        }
      }
      if (Object.keys(fieldErrs).length) {
        setServerErrs(fieldErrs);
        if (fieldErrs.key) setAdvanced(true);
        focusFirstInvalid();
      } else setError(msg);
      toast.error("Could not save", msg);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!saved) return;
    setBusy(true);
    try {
      await api(`/api/templates/${saved.id}`, { method: "DELETE" });
      toast.success("Template deleted");
      router.refresh();
      onClose();
    } catch (e) {
      toast.error("Could not delete", e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  const imageSrc = f.headerType !== "IMAGE" ? null : objectUrl ?? (storedUsable && saved ? `/api/templates/${saved.id}/header` : null);
  const docName = file?.name ?? (storedUsable ? saved?.headerMediaName ?? null : null);
  const preview = (
    <Preview headerType={f.headerType} headerText={f.headerText} imageSrc={imageSrc} docName={docName} body={f.body} sample={sample} footer={f.footer} buttons={f.buttons} />
  );
  const count = (t: ButtonType) => f.buttons.filter((b) => b.type === t).length;
  const full = f.buttons.length >= LIMITS.buttons;
  const lockHint = locked ? "WhatsApp doesn't allow changing the WhatsApp name, category or language after submitting." : undefined;

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={saved ? `Edit · ${saved.name}` : "New template"}
      footer={
        <>
          {saved && (
            <Button variant="ghost" className="mr-auto text-rose-600" disabled={busy} onClick={remove}>
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={submit}>
            {wasi && !locked ? "Save and submit" : locked && changed ? "Save and resubmit" : "Save"}
          </Button>
        </>
      }
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <fieldset ref={formRef} disabled={busy} className="min-w-0 space-y-5">
          {error && (
            <p role="alert" className="flex gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> {error}
            </p>
          )}
          {wasi && saved && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              WhatsApp status: {statusBadge(saved.wasiStatus)}
              {saved.wasiStatus === "rejected" && saved.rejectionReason && <span className="text-rose-700">Meta rejected this template: {humanize(saved.rejectionReason)}</span>}
            </div>
          )}
          {saved?.wasiStatus === "approved" && changed && (
            <p className="text-xs text-amber-700">Changing the text sends it back to Meta for review. Until it&apos;s approved again, it only reaches customers who wrote in the last 24 hours.</p>
          )}

          <Section id="tpl-basics" title="Basics">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Template name" error={err("name")}>
                <input className="input" autoFocus value={f.name} onChange={(e) => set({ name: e.target.value })} {...bind("name")} />
              </Field>
              <Field label="Category" hint={lockHint}>
                <select className="input" disabled={locked} value={f.category} onChange={(e) => set({ category: e.target.value })}>
                  <option value="UTILITY">Utility</option>
                  <option value="MARKETING">Marketing</option>
                </select>
              </Field>
              <Field label="Language" hint={lockHint}>
                <select className="input" disabled={locked} value={f.language} onChange={(e) => set({ language: e.target.value })}>
                  {LANGUAGES.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </Field>
              {wasi && (
                <Field label="WhatsApp name" error={err("metaTemplateName")} hint={locked ? lockHint : "Lowercase letters, digits and _. Leave empty to use the key."}>
                  <input
                    className="input font-mono text-xs"
                    disabled={locked}
                    placeholder={f.key || saved?.key || autoKey}
                    value={f.metaTemplateName}
                    onChange={(e) => set({ metaTemplateName: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })}
                    {...bind("metaTemplateName")}
                  />
                </Field>
              )}
            </div>
            <details open={advanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
              <summary className="cursor-pointer text-xs text-slate-500">Advanced</summary>
              <Field className="mt-2" label="Key" error={err("key")} hint={saved ? undefined : "Used inside Zeedra. Filled in from the name."}>
                <input className="input font-mono text-xs" disabled={!!saved} placeholder={autoKey} value={f.key} onChange={(e) => set({ key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} {...bind("key")} />
              </Field>
            </details>
          </Section>

          <Section id="tpl-header" title="Header" desc="Optional. A title, photo, video or PDF on top.">
            <fieldset>
              <legend className="sr-only">Header type</legend>
              <Segmented value={f.headerType} onChange={setHeaderType} options={(Object.keys(HEADER_LABEL) as HeaderType[]).map((v) => ({ value: v, label: HEADER_LABEL[v] }))} />
            </fieldset>
            {f.headerType === "TEXT" && (
              <Field label="Header text" error={err("headerText")}>
                <input className="input" value={f.headerText} onChange={(e) => set({ headerText: e.target.value })} {...bind("headerText", "tpl-headerText-count")} />
                <Count id="tpl-headerText-count" n={f.headerText.length} max={LIMITS.headerText} />
              </Field>
            )}
            {fileRule && (
              <div className="space-y-2">
                <div
                  className="rounded-lg border border-dashed border-slate-300 p-4 text-center"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (!busy) pickFile(e.dataTransfer.files[0]);
                  }}
                >
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {file ? (
                      f.headerType === "IMAGE" && objectUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- local object URL
                        <img src={objectUrl} alt={file.name} className="h-16 w-16 rounded-md border border-slate-200 object-cover" />
                      ) : (
                        <FileChip name={file.name} icon={f.headerType === "VIDEO" ? Video : FileText} />
                      )
                    ) : storedUsable && saved ? (
                      f.headerType === "IMAGE" ? (
                        <StoredImage src={`/api/templates/${saved.id}/header`} name={saved.headerMediaName || "Header image"} />
                      ) : (
                        <FileChip name={saved.headerMediaName || HEADER_LABEL[f.headerType]} icon={f.headerType === "VIDEO" ? Video : FileText} />
                      )
                    ) : (
                      <p className="w-full text-xs text-slate-500">{fileRule.hint}</p>
                    )}
                    <Button size="xs" variant={file || storedUsable ? "ghost" : "secondary"} onClick={() => fileRef.current?.click()} {...bind("headerFile", "tpl-headerFile-msg")}>
                      <Paperclip className="h-3.5 w-3.5" aria-hidden /> {file || storedUsable ? "Replace" : "Choose file"}
                    </Button>
                    {(file || storedUsable) && (
                      <Button size="xs" variant="ghost" className="text-rose-600" onClick={() => {
                          if (file) setFile(null);
                          else setStoredRemoved(true);
                          requestAnimationFrame(() => document.getElementById(domId("headerFile"))?.focus());
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                  <input
                    ref={fileRef}
                    type="file"
                    className="hidden"
                    accept={fileRule.accept}
                    onChange={(e) => {
                      pickFile(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                  <p id="tpl-headerFile-msg" className={clsx("mt-2 text-xs", err("headerFile") ? "text-rose-600" : "text-slate-500")}>
                    {err("headerFile") ?? (file || storedUsable ? fileRule.hint : "")}
                  </p>
                </div>
                {saved?.hasHeaderFile && !storedRemoved && saved.headerType !== f.headerType && <p className="text-xs text-slate-500">The saved file will be removed when you save.</p>}
                {showLink ? (
                  <Field label="Public link (https)" error={err("headerMediaUrl")}>
                    <input
                      className="input text-xs"
                      type="url"
                      inputMode="url"
                      placeholder="https://"
                      value={f.headerMediaUrl}
                      onChange={(e) => {
                        set({ headerMediaUrl: e.target.value });
                        if (e.target.value) {
                          setFile(null);
                          setFileErr(null);
                        }
                      }}
                      {...bind("headerMediaUrl")}
                    />
                  </Field>
                ) : (
                  <button type="button" className="text-xs text-sun-700 underline" onClick={() => setShowLink(true)}>
                    or paste a public link
                  </button>
                )}
              </div>
            )}
          </Section>

          <Section id="tpl-body" title="Message" desc="What the customer reads.">
            <div>
              <textarea
                ref={bodyRef}
                className="input min-h-[160px] text-sm"
                aria-labelledby="tpl-body-title"
                value={f.body}
                onChange={(e) => {
                  set({ body: e.target.value });
                  saveCaret(e.target);
                }}
                onSelect={(e) => saveCaret(e.currentTarget)}
                {...bind("body", clsx("tpl-body-count", err("body") && "tpl-body-err"))}
              />
              <div className="mt-1 flex items-start justify-between gap-3">
                {err("body") ? (
                  <p id="tpl-body-err" className="text-xs text-rose-600">
                    {err("body")}
                  </p>
                ) : (
                  <span />
                )}
                <Count id="tpl-body-count" n={f.body.length} max={LIMITS.body} />
              </div>
            </div>
            <Menu id="tpl-var-menu" label={<><Braces className="h-4 w-4" aria-hidden /> Add variable</>}>
              {(close) => (
                <VariableMenuBody
                  onPick={(v) => {
                    close(false);
                    insertVar(v);
                  }}
                />
              )}
            </Menu>
            <div>
              <p className="label">Samples</p>
              <p className="mb-2 text-xs text-slate-500">{wasi ? "Example values Meta checks during review." : "Example values for the preview."}</p>
              {vars.length ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {vars.map((v) => {
                    const builtIn = isBuiltInVar(v);
                    return (
                      <Field
                        key={v}
                        label={
                          <span className="inline-flex items-center gap-1.5">
                            <code className="font-mono">{v}</code>
                            {!builtIn && wasi && <Badge tone="amber">Required</Badge>}
                          </span>
                        }
                        error={err(`sample.${v}`)}
                        hint={builtIn ? "Filled in by Zeedra. Change if you like." : undefined}
                      >
                        <input
                          className="input text-xs"
                          value={samples[v] ?? (builtIn ? String(TEMPLATE_SAMPLE_VARS[v]) : "")}
                          onChange={(e) => {
                            setSamples((s) => ({ ...s, [v]: e.target.value }));
                            if (Object.keys(serverErrs).length) setServerErrs({});
                          }}
                          {...bind(`sample.${v}`)}
                        />
                      </Field>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-slate-500">No variables yet. Use Add variable to personalise the message.</p>
              )}
            </div>
          </Section>

          <Section id="tpl-footer" title="Footer">
            <Field label="Footer text" error={err("footer")} hint="Optional. Shown small and grey.">
              <input className="input" value={f.footer} onChange={(e) => set({ footer: e.target.value })} {...bind("footer", "tpl-footer-count")} />
              <Count id="tpl-footer-count" n={f.footer.length} max={LIMITS.footer} />
            </Field>
          </Section>

          <Section
            id="tpl-buttons"
            title={`Buttons (${f.buttons.length}/${LIMITS.buttons})`}
            desc="Optional. Up to 10."
            action={
              <Menu id="tpl-button-menu" align="right" label={<><Plus className="h-4 w-4" aria-hidden /> Add button</>}>
                {(close) =>
                  (Object.keys(BUTTON_META) as ButtonType[]).map((type) => {
                    const cap = type === "URL" ? LIMITS.urlButtons : type === "PHONE_NUMBER" ? LIMITS.phoneButtons : Infinity;
                    const off = full || count(type) >= cap;
                    const Icon = BUTTON_META[type].icon;
                    return (
                      <button
                        key={type}
                        type="button"
                        role="menuitem"
                        disabled={off}
                        className={itemClass}
                        onClick={() => {
                          close(false);
                          addButton(type);
                        }}
                      >
                        <span className="inline-flex items-center gap-2">
                          <Icon className="h-3.5 w-3.5" aria-hidden /> {BUTTON_META[type].label}
                        </span>
                        {off && <span className="text-[10px]">Limit reached ({full ? LIMITS.buttons : cap})</span>}
                      </button>
                    );
                  })
                }
              </Menu>
            }
          >
            {err("buttons") && (
              <p id="tpl-buttons-err" role="alert" tabIndex={-1} data-invalid className="text-xs text-rose-600">
                {err("buttons")}
              </p>
            )}
            {bothGroups && (
              <button type="button" className="text-xs text-sun-700 underline" onClick={swapGroups}>
                {qrFirst ? "Put quick replies last" : "Put quick replies first"}
              </button>
            )}
            {f.buttons.length ? (
              <div className="space-y-2">
                {f.buttons.map((b, i) => {
                  const meta = BUTTON_META[b.type];
                  const k = `btn-${b.id}`;
                  const name = b.text.trim() || meta.label;
                  const firstInGroup = i === 0 || isQR(f.buttons[i - 1]) !== isQR(b);
                  const lastInGroup = i === f.buttons.length - 1 || isQR(f.buttons[i + 1]) !== isQR(b);
                  const fieldId = (x: string) => ({ ...bind(`button.${i}.${x}`), id: domId(`${k}-${x}`) });
                  return (
                    <div key={b.id} role="group" aria-labelledby={domId(`${k}-title`)} className="rounded-lg border border-slate-200 p-3">
                      <div className="mb-2 flex items-center gap-2">
                        <meta.icon className="h-4 w-4 text-slate-500" aria-hidden />
                        <span id={domId(`${k}-title`)} className="flex-1 text-xs font-medium text-slate-700">
                          {meta.label}
                        </span>
                        <Button size="xs" variant="ghost" id={domId(`${k}-up`)} aria-label={`Move '${name}' up`} disabled={firstInGroup} onClick={() => moveButton(i, -1)}>
                          <ChevronUp className="h-4 w-4" />
                        </Button>
                        <Button size="xs" variant="ghost" id={domId(`${k}-down`)} aria-label={`Move '${name}' down`} disabled={lastInGroup} onClick={() => moveButton(i, 1)}>
                          <ChevronDown className="h-4 w-4" />
                        </Button>
                        <Button size="xs" variant="ghost" id={domId(`${k}-remove`)} aria-label={`Remove '${name}'`} className="text-rose-600" onClick={() => removeButton(i)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className={clsx("grid gap-2", b.type !== "QUICK_REPLY" && "sm:grid-cols-2")}>
                        <Field label="Button text" error={err(`button.${i}.text`)}>
                          <input className="input" value={b.text} onChange={(e) => setButton(b.id, { text: e.target.value })} {...fieldId("text")} aria-describedby={domId(`${k}-count`)} />
                          <Count id={domId(`${k}-count`)} n={b.text.length} max={LIMITS.buttonText} />
                        </Field>
                        {b.type === "URL" && (
                          <Field label="Website link" error={err(`button.${i}.url`)}>
                            <input className="input text-xs" type="url" inputMode="url" placeholder="https://" value={b.url ?? ""} onChange={(e) => setButton(b.id, { url: e.target.value })} {...fieldId("url")} />
                          </Field>
                        )}
                        {b.type === "PHONE_NUMBER" && (
                          <Field label="Phone number" error={err(`button.${i}.phone`)} hint="With country code, like +91 98400 55500">
                            <input className="input" type="tel" inputMode="tel" value={b.phone ?? ""} onChange={(e) => setButton(b.id, { phone: e.target.value })} {...fieldId("phone")} />
                          </Field>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-500">No buttons. Add quick replies or a link so customers can respond in one tap.</p>
            )}
            <p aria-live="polite" className="sr-only">
              {announce}
            </p>
          </Section>

          <div className="lg:hidden">
            <Button size="sm" aria-expanded={showPreview} onClick={() => setShowPreview(!showPreview)}>
              {showPreview ? "Hide preview" : "Show preview"}
            </Button>
            {showPreview && <div className="mt-3">{preview}</div>}
          </div>

          <label className="flex items-center gap-2 border-t border-slate-100 pt-4 text-sm">
            <input type="checkbox" checked={f.active} onChange={(e) => set({ active: e.target.checked })} className="accent-amber-500" /> Active
          </label>
        </fieldset>
        <div className="hidden self-start lg:sticky lg:top-0 lg:block">
          <p className="label">Preview</p>
          {preview}
        </div>
      </div>
    </Modal>
  );
}
