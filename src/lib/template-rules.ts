/**
 * Template builder rules (T1 Contract in build-docs/features/template-builder.md): the one source for limits, types and
 * checks, shared by the editor and the API (templates/schema.ts, wasi-templates.ts). Pure and client-safe, so the editor
 * shows mistakes before saving; the API applies the same checks with its own field-named messages.
 * Meta-only rules (a sample for every custom variable, no variable at the very start or end) apply only to
 * organisations on Wasi; the structural ones apply to everyone.
 */
import { customVariables, TEMPLATE_SAMPLE_VARS } from "./template-vars";

export const HEADER_TYPES = ["NONE", "TEXT", "IMAGE", "VIDEO", "DOCUMENT"] as const;
export type HeaderType = (typeof HEADER_TYPES)[number];
export const MEDIA_HEADERS: readonly string[] = ["IMAGE", "VIDEO", "DOCUMENT"];
export type ButtonType = "QUICK_REPLY" | "URL" | "PHONE_NUMBER";
// A type, not an interface, so it can be stored as Prisma JSON.
export type TemplateButton = { type: ButtonType; text: string; url?: string; phone?: string };

export const LIMITS = { name: 80, headerText: 60, body: 1024, footer: 60, buttonText: 25, sample: 200, buttons: 10, urlButtons: 2, phoneButtons: 1, fileBytes: 4 * 1024 * 1024 };

/** Accepted file types per media header (the server checks magic bytes again). */
export const HEADER_FILE: Record<"IMAGE" | "VIDEO" | "DOCUMENT", { accept: string; hint: string; wrong: string }> = {
  IMAGE: { accept: "image/jpeg,image/png", hint: "JPG or PNG up to 4 MB", wrong: "This isn't a JPG or PNG." },
  VIDEO: { accept: "video/mp4", hint: "MP4 up to 4 MB", wrong: "This isn't an MP4 video." },
  DOCUMENT: { accept: "application/pdf", hint: "PDF up to 4 MB", wrong: "This isn't a PDF." },
};

const VAR = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
/** A named variable; `{{1}}` (Meta's numbered style) is not one. */
export const VAR_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
export const CUSTOM_VAR_NAME = /^[a-z][a-z0-9_]*$/;
export const isBuiltInVar = (v: string) => Object.hasOwn(TEMPLATE_SAMPLE_VARS, v);

/** Distinct named body variables, in body order. */
export const bodyVariables = (body: string) => [...new Set(Array.from(body.matchAll(VAR), (m) => m[1]))].filter((v) => VAR_NAME.test(v));

/** Meta's rule: the trimmed body can't start or end with a variable. */
export const variableAtEdge = (body: string): "start" | "end" | null => {
  const b = body.trim();
  return b.startsWith("{{") ? "start" : b.endsWith("}}") ? "end" : null;
};

/** Meta needs a sample for every variable Zeedra has no sample of its own for. */
export const needsSample = (v: string, samples: Record<string, unknown>) => !isBuiltInVar(v) && !(typeof samples[v] === "string" && (samples[v] as string).trim());

export function headerFileError(type: HeaderType, file: { size: number; type: string }): string | null {
  if (type !== "IMAGE" && type !== "VIDEO" && type !== "DOCUMENT") return null;
  if (file.size > LIMITS.fileBytes) return "File is over 4 MB. Paste a public link instead.";
  return HEADER_FILE[type].accept.split(",").includes(file.type) ? null : HEADER_FILE[type].wrong;
}

const urlOf = (s: string) => {
  try {
    return new URL(s.trim());
  } catch {
    return null;
  }
};
export const isHttpsUrl = (s: string) => urlOf(s)?.protocol === "https:";

/** An https link whose host isn't local or on a private network (Wasi downloads it). Checks the written host only; DNS isn't resolved. */
export function isPublicHttpsUrl(s: string) {
  const u = urlOf(s);
  if (!u || u.protocol !== "https:" || u.username || u.password) return false;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!h.includes(".") && !h.includes(":")) return false; // localhost, intranet names
  if (/\.(localhost|local|internal|lan|home|corp|intranet)$/.test(h)) return false;
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/); // URL already turns 0x7f.1 or 2130706433 into dotted form
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)));
  }
  if (h.includes(":")) return !(h === "::" || h === "::1" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:") || h.startsWith("64:ff9b"));
  return true;
}

/** Meta blocks button links to WhatsApp itself. */
export const isWhatsAppLink = (s: string) => /(^|\.)(wa\.me|whatsapp\.com)$/i.test(urlOf(s)?.hostname ?? "");

export function linkError(value: string, { button = false } = {}): string | null {
  if (!isHttpsUrl(value)) return "Link must start with https://";
  if (button) return isWhatsAppLink(value) ? "WhatsApp doesn't allow wa.me or whatsapp.com links." : null;
  return isPublicHttpsUrl(value) ? null : "This link points to a private address.";
}

/** Phone as sent to the API: spaces, dashes and brackets removed. */
/** T2: a value typed for a template variable at send time. Meta refuses newlines and long runs of spaces in parameters. */
export const PARAM_VALUE_MAX = 500;
export function paramValueError(value: string): string | null {
  const v = value.trim();
  if (!v) return "Type a value.";
  if (v.length > PARAM_VALUE_MAX) return `At most ${PARAM_VALUE_MAX} characters.`;
  if (/[\r\n\t]/.test(v)) return "Keep it on one line.";
  if (/ {5,}/.test(v)) return "Use at most 4 spaces in a row.";
  return null;
}

/** T3: the template's own variables whose fixed value (set on an automation, flow step or broadcast) is missing or invalid. */
export const missingOwnValues = (body: string, params: Record<string, string> | null | undefined) =>
  customVariables(body).filter((v) => paramValueError(params?.[v] ?? ""));

/** T3: only values for the user's own variables, trimmed; Zeedra's own always come from the lead. */
export const ownValues = (params: unknown): Record<string, string> =>
  params && typeof params === "object"
    ? Object.fromEntries(Object.entries(params as Record<string, unknown>).filter(([k, v]) => typeof v === "string" && !Object.hasOwn(TEMPLATE_SAMPLE_VARS, k)).map(([k, v]) => [k, (v as string).trim()]))
    : {};

export const normalisePhone = (p: string) => p.replace(/[\s()-]/g, "");
export const PHONE = /^\+?\d{8,15}$/;
export const phoneError = (p: string) => (PHONE.test(normalisePhone(p)) ? null : "Enter the number with country code, 8–15 digits.");

/** Meta's grouping rule: quick replies together and the other buttons together, so at most one switch between them. */
export const quickRepliesSplit = (bs: { type: string }[]) =>
  bs.filter((b, i) => i > 0 && (b.type === "QUICK_REPLY") !== (bs[i - 1].type === "QUICK_REPLY")).length > 1;

export interface TemplateDraft {
  name: string;
  key: string;
  metaTemplateName: string;
  body: string;
  headerType: HeaderType;
  headerText: string;
  headerMediaUrl: string;
  /** A media header has a file: a new one chosen, or the stored one kept. */
  hasFile: boolean;
  footer: string;
  buttons: TemplateButton[];
  samples: Record<string, string>;
}

const maxMsg = (n: number) => `Max ${n} characters.`;

/**
 * Every rule broken, keyed by field: name, key, metaTemplateName, headerText, headerFile, headerMediaUrl, body, footer,
 * `sample.<variable>`, buttons, `button.<index>.text|url|phone`. `wasi`: the organisation is on Wasi, so Meta's own
 * rules apply too (samples for custom variables, no variable at the very start or end).
 */
export function templateErrors(d: TemplateDraft, { wasi = false } = {}): Record<string, string> {
  const e: Record<string, string> = {};
  const name = d.name.trim();
  if (name.length < 2) e.name = "Enter a template name.";
  else if (name.length > LIMITS.name) e.name = maxMsg(LIMITS.name);
  if (d.key && !/^[a-z0-9_]{2,40}$/.test(d.key)) e.key = "Use 2 to 40 small letters, numbers or _.";
  if (d.metaTemplateName.length > LIMITS.name) e.metaTemplateName = maxMsg(LIMITS.name);

  if (d.headerType === "TEXT") {
    if (!d.headerText.trim()) e.headerText = "Header text is needed.";
    else if (d.headerText.includes("{{")) e.headerText = "Variables aren't allowed in the header.";
    else if (d.headerText.trim().length > LIMITS.headerText) e.headerText = maxMsg(LIMITS.headerText);
  } else if (d.headerType !== "NONE") {
    if (d.headerMediaUrl.trim()) {
      const err = linkError(d.headerMediaUrl);
      if (err) e.headerMediaUrl = err;
    } else if (!d.hasFile) e.headerFile = "Choose a file or paste a link.";
  }

  const body = d.body.trim();
  const all = [...new Set(Array.from(body.matchAll(VAR), (m) => m[1]))];
  const bad = all.find((v) => !VAR_NAME.test(v));
  const edge = wasi && variableAtEdge(body);
  if (body.length < 5) e.body = "Write the message, at least 5 characters.";
  else if (body.length > LIMITS.body) e.body = maxMsg(LIMITS.body);
  else if (bad) e.body = `Use a name, like {{offer_price}}, not {{${bad}}}.`;
  else if (/\{\{|\}\}/.test(body.replace(VAR, ""))) e.body = "Write variables as {{name}}, with letters, numbers and _ only.";
  else if (edge === "start") e.body = 'The message can\'t start with a variable. Add a word before it, like "Hi {{name}}".';
  else if (edge === "end") e.body = "The message can't end with a variable. Add a word or full stop after it.";

  for (const v of bodyVariables(d.body)) {
    const s = (d.samples[v] ?? "").trim();
    if (wasi && needsSample(v, d.samples)) e[`sample.${v}`] = `Add a sample for {{${v}}}.`;
    else if (s.length > LIMITS.sample) e[`sample.${v}`] = maxMsg(LIMITS.sample);
  }

  if (d.footer.includes("{{")) e.footer = "Variables aren't allowed in the footer.";
  else if (d.footer.trim().length > LIMITS.footer) e.footer = maxMsg(LIMITS.footer);

  const count = (t: ButtonType) => d.buttons.filter((b) => b.type === t).length;
  if (d.buttons.length > LIMITS.buttons) e.buttons = "Max 10 buttons.";
  else if (count("URL") > LIMITS.urlButtons) e.buttons = "Max 2 website buttons.";
  else if (count("PHONE_NUMBER") > LIMITS.phoneButtons) e.buttons = "Max 1 phone button.";
  else if (quickRepliesSplit(d.buttons)) e.buttons = "Keep quick replies together.";
  d.buttons.forEach((b, i) => {
    if (!b.text.trim()) e[`button.${i}.text`] = "Enter the button text.";
    else if (b.text.trim().length > LIMITS.buttonText) e[`button.${i}.text`] = maxMsg(LIMITS.buttonText);
    const linkErr = b.type === "URL" && linkError(b.url ?? "", { button: true });
    if (linkErr) e[`button.${i}.url`] = linkErr;
    const phoneErr = b.type === "PHONE_NUMBER" && phoneError(b.phone ?? "");
    if (phoneErr) e[`button.${i}.phone`] = phoneErr;
  });
  return e;
}
