import { z, type ZodTypeAny } from "zod";
import { Prisma, type MessageTemplate } from "@prisma/client";
import { readForm } from "@/lib/api";
import { ApiError } from "@/lib/errors";
import { templateVariables } from "@/lib/text";
import { HEADER_TYPES, isHttpsUrl, isPublicHttpsUrl, isWhatsAppLink, LIMITS, MEDIA_HEADERS, needsSample, normalisePhone, PHONE, quickRepliesSplit, VAR_NAME, variableAtEdge } from "@/lib/template-rules";
import { toWasiName } from "@/lib/wasi-templates";

// Rules mirror Wasi's and Meta's, so mistakes show before submitting (build-docs/features/template-builder.md, Contract).
// Limits and checks come from lib/template-rules.ts, shared with the editor; the messages here name the field.

const blankToNull = (v: unknown) => (typeof v === "string" && !v.trim() ? null : v);
const noVariables = (s: string) => !s.includes("{{") && !s.includes("}}");
const maxChars = (n: number) => `at most ${n} characters`;

const buttonText = z.string().trim().min(1, "needs text").max(LIMITS.buttonText, `text can be at most ${LIMITS.buttonText} characters`);
const buttonSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("QUICK_REPLY"), text: buttonText }),
  z.object({
    type: z.literal("URL"),
    text: buttonText,
    url: z
      .string()
      .trim()
      .max(2000, "link is too long")
      .refine(isHttpsUrl, "the link must start with https://")
      .refine((s) => !isWhatsAppLink(s), "WhatsApp doesn't allow wa.me or whatsapp.com links in buttons"),
  }),
  z.object({
    type: z.literal("PHONE_NUMBER"),
    text: buttonText,
    phone: z.string().transform(normalisePhone).pipe(z.string().regex(PHONE, "use a phone number with country code, like +919840055500")),
  }),
]);

const buttonsSchema = z
  .array(buttonSchema)
  .max(LIMITS.buttons, `at most ${LIMITS.buttons} buttons`)
  .superRefine((bs, ctx) => {
    const count = (type: string) => bs.filter((b) => b.type === type).length;
    if (count("URL") > LIMITS.urlButtons) ctx.addIssue({ code: "custom", message: `at most ${LIMITS.urlButtons} link buttons` });
    if (count("PHONE_NUMBER") > LIMITS.phoneButtons) ctx.addIssue({ code: "custom", message: `at most ${LIMITS.phoneButtons} call button` });
    if (quickRepliesSplit(bs))
      ctx.addIssue({ code: "custom", message: "keep quick replies next to each other and the other buttons together: WhatsApp shows them as groups" });
  });

export const templateSchema = z.object({
  /** Optional on create: when missing or empty, made from the name (templateKeyFromName). */
  key: z.preprocess((v) => (typeof v === "string" && !v.trim() ? undefined : v), z.string().trim().regex(/^[a-z0-9_]{2,40}$/, "Use lowercase letters, digits and underscores").optional()),
  name: z.string().trim().min(2).max(LIMITS.name),
  category: z.enum(["UTILITY", "MARKETING"]),
  /** Name in WhatsApp (W5); defaults to the key. Normalised to lowercase letters, digits and `_`. */
  metaTemplateName: z.string().trim().max(LIMITS.name).nullable().optional(),
  language: z.string().trim().min(2).max(10).default("en"),
  body: z.string().trim().min(5).max(LIMITS.body),
  active: z.boolean().default(true),
  headerType: z.enum(HEADER_TYPES).default("NONE"),
  headerText: z.preprocess(blankToNull, z.string().trim().max(LIMITS.headerText, maxChars(LIMITS.headerText)).refine(noVariables, "can't contain variables").nullable().optional()),
  headerMediaUrl: z.preprocess(blankToNull, z.string().trim().max(2000, "link is too long").refine(isPublicHttpsUrl, "use a public https:// link (not a local or private address)").nullable().optional()),
  footer: z.preprocess(blankToNull, z.string().trim().max(LIMITS.footer, maxChars(LIMITS.footer)).refine(noVariables, "can't contain variables").nullable().optional()),
  buttons: buttonsSchema.optional(),
  paramExamples: z
    .record(z.string().regex(VAR_NAME, "variable names use letters, digits and _"), z.string().trim().min(1, "can't be empty").max(LIMITS.sample, maxChars(LIMITS.sample)))
    .refine((r) => Object.keys(r).length <= 100, "too many samples")
    .optional(),
});
export type TemplateInput = z.infer<typeof templateSchema>;

const LABELS: Record<string, string> = {
  key: "Key", name: "Name", category: "Category", metaTemplateName: "WhatsApp name", language: "Language", body: "Body", active: "Active",
  headerType: "Header type", headerText: "Header text", headerMediaUrl: "Header link", footer: "Footer", buttons: "Buttons", paramExamples: "Samples",
};
function label(path: (string | number)[]) {
  const [field, item] = path;
  if (field === "buttons" && typeof item === "number") return `Button ${item + 1}`;
  if (field === "paramExamples" && typeof item === "string") return `Sample for {{${item}}}`;
  return LABELS[String(field)] ?? "Template";
}

/** Zod's result, or a 400 whose message names the field ("Footer: at most 60 characters"). */
function parseTemplate<S extends ZodTypeAny>(schema: S, json: unknown): z.infer<S> {
  const r = schema.safeParse(json);
  if (r.success) return r.data;
  const details = r.error.issues.map((i) => ({ path: i.path.join("."), message: `${label(i.path)}: ${i.message}` }));
  throw new ApiError(400, details[0].message, details);
}

export type HeaderFile = { data: Uint8Array<ArrayBuffer>; mime: string; name: string };

/** The header file's real type from its first bytes; the browser's type isn't trusted. */
function sniff(b: Uint8Array): { mime: string; headerType: string } | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", headerType: "IMAGE" };
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return { mime: "image/png", headerType: "IMAGE" };
  if (ascii(4, 8) === "ftyp") return { mime: "video/mp4", headerType: "VIDEO" };
  if (ascii(0, 4) === "%PDF") return { mime: "application/pdf", headerType: "DOCUMENT" };
  return null;
}
export const headerTypeOfMime = (mime: string) => (mime.startsWith("image/") ? "IMAGE" : mime.startsWith("video/") ? "VIDEO" : "DOCUMENT");

/**
 * The template from JSON, or from multipart/form-data: a `data` part (the same JSON as a string) and an optional
 * `file` part (the header file, ≤4 MB, JPEG/PNG, MP4 or PDF by its bytes).
 */
export async function readTemplateRequest<S extends ZodTypeAny>(req: Request, schema: S): Promise<{ input: z.infer<S>; file: HeaderFile | null }> {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) {
    let json: unknown;
    try {
      json = await req.json();
    } catch {
      throw new ApiError(400, "Invalid JSON body");
    }
    return { input: parseTemplate(schema, json), file: null };
  }
  const form = await readForm(req);
  const data = form.get("data");
  if (typeof data !== "string") throw new ApiError(400, "Expected the template as JSON in the \"data\" part");
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    throw new ApiError(400, "Invalid JSON in the \"data\" part");
  }
  const input = parseTemplate(schema, json);
  const f = form.get("file");
  if (f === null || (typeof f !== "string" && !f.size && !f.name)) return { input, file: null }; // empty file input
  if (typeof f === "string") throw new ApiError(400, "Header file: the \"file\" part must be a file");
  if (f.size > LIMITS.fileBytes) throw new ApiError(400, "Header file: it's over 4 MB. Put it somewhere public and paste its https link instead.");
  if (!f.size) throw new ApiError(400, "Header file: the file is empty");
  const bytes = new Uint8Array(await f.arrayBuffer());
  const kind = sniff(bytes);
  if (!kind) throw new ApiError(400, "Header file: use a JPEG or PNG image, an MP4 video or a PDF");
  const name = f.name.replace(/[\u0000-\u001f\u007f"\\/:*?<>|]/g, "_").replace(/^[\s.]+/, "").trim().slice(0, 150) || "header";
  return { input, file: { data: bytes, mime: kind.mime, name } };
}

type Content = Pick<MessageTemplate, "body" | "headerType" | "headerText" | "headerMediaData" | "headerMediaMime" | "headerMediaName" | "headerMediaUrl" | "footer" | "buttons" | "paramExamples">;
export const EMPTY_CONTENT: Omit<Content, "body"> = { headerType: "NONE", headerText: null, headerMediaData: null, headerMediaMime: null, headerMediaName: null, headerMediaUrl: null, footer: null, buttons: null, paramExamples: null };
const NO_FILE = { headerMediaData: null, headerMediaMime: null, headerMediaName: null };

/**
 * The template's content after this request: `prev` with the given fields applied. A file replaces the link; a link
 * replaces the file; a header that isn't media (NONE or TEXT) clears both. Samples keep only this body's variables.
 */
export function nextContent(prev: Content, input: Partial<TemplateInput>, file: HeaderFile | null): Content {
  const headerType = input.headerType ?? prev.headerType;
  const media = MEDIA_HEADERS.includes(headerType);
  if (file && !media) throw new ApiError(400, "Header file: choose an image, video or document header for a file");
  const body = input.body ?? prev.body;
  const samples = input.paramExamples !== undefined ? input.paramExamples : (prev.paramExamples as Record<string, string> | null);
  const vars = new Set(templateVariables(body));
  const kept = samples && Object.fromEntries(Object.entries(samples).filter(([v]) => vars.has(v)));
  return {
    body,
    headerType,
    headerText: headerType === "TEXT" ? (input.headerText !== undefined ? input.headerText : prev.headerText) : null,
    ...(!media
      ? { ...NO_FILE, headerMediaUrl: null }
      : file
        ? { headerMediaData: file.data, headerMediaMime: file.mime, headerMediaName: file.name, headerMediaUrl: null }
        : input.headerMediaUrl
          ? { ...NO_FILE, headerMediaUrl: input.headerMediaUrl }
          : {
              headerMediaData: prev.headerMediaData, headerMediaMime: prev.headerMediaMime, headerMediaName: prev.headerMediaName,
              headerMediaUrl: input.headerMediaUrl === null ? null : prev.headerMediaUrl,
            }),
    footer: input.footer !== undefined ? input.footer : prev.footer,
    buttons: input.buttons !== undefined ? (input.buttons.length ? input.buttons : null) : prev.buttons,
    // Pruned only when the body or the samples change, so a rename never counts as a content change.
    paramExamples: input.body !== undefined || input.paramExamples !== undefined ? (kept && Object.keys(kept).length ? kept : null) : prev.paramExamples,
  };
}

/** Content as Prisma data: JSON nulls become SQL NULL; the file's bytes only when they changed. */
export function contentData(c: Content, prev: Pick<Content, "headerMediaData"> | null) {
  const { headerMediaData, headerMediaMime, headerMediaName, buttons, paramExamples, ...rest } = c;
  return {
    ...rest,
    buttons: buttons == null ? Prisma.DbNull : (buttons as Prisma.InputJsonValue),
    paramExamples: paramExamples == null ? Prisma.DbNull : (paramExamples as Prisma.InputJsonValue),
    ...(headerMediaData !== prev?.headerMediaData ? { headerMediaData, headerMediaMime, headerMediaName } : {}),
  };
}

/** True when anything WhatsApp reviews changed. */
export const contentChanged = (a: Content, b: Content) =>
  a.headerMediaData !== b.headerMediaData ||
  (["body", "headerType", "headerText", "headerMediaUrl", "footer"] as const).some((k) => a[k] !== b[k]) ||
  JSON.stringify(a.buttons) !== JSON.stringify(b.buttons) ||
  JSON.stringify(a.paramExamples) !== JSON.stringify(b.paramExamples);

/**
 * Rules across fields, on the content as it will be stored. Each one a 400 naming the field, before anything is stored
 * or sent. `wasi`: the organisation is on Wasi, so Meta's own rules apply too (a sample for every custom variable, no
 * variable at the very start or end); the structural ones apply to every organisation.
 */
export function assertContent(c: Content, { wasi }: { wasi: boolean }) {
  const vars = templateVariables(c.body);
  const numbered = vars.find((v) => !VAR_NAME.test(v));
  if (numbered) throw new ApiError(400, `Body: use a name, like {{offer_price}}, instead of {{${numbered}}}`);
  if (/\{\{|\}\}/.test(c.body.replace(/\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g, ""))) throw new ApiError(400, "Body: write variables as {{name}}, with letters, digits and _ only");
  if (wasi && variableAtEdge(c.body))
    throw new ApiError(400, "Body: WhatsApp doesn't allow a variable at the very start or end of the message. Add some text before or after it.");
  const missing = wasi && vars.find((v) => needsSample(v, (c.paramExamples ?? {}) as Record<string, unknown>));
  if (missing) throw new ApiError(400, `Body: add a sample for {{${missing}}}. Meta needs one to review the template.`);
  if (c.headerType === "TEXT" && !c.headerText) throw new ApiError(400, "Header text: type the header text");
  if (MEDIA_HEADERS.includes(c.headerType)) {
    if (!c.headerMediaMime && !c.headerMediaUrl) throw new ApiError(400, "Header file: add the header file, or a public https link to it. WhatsApp needs it on every edit.");
    if (c.headerMediaMime && headerTypeOfMime(c.headerMediaMime) !== c.headerType)
      throw new ApiError(400, `Header file: the file doesn't match the header type. Use ${{ IMAGE: "a JPEG or PNG image", VIDEO: "an MP4 video", DOCUMENT: "a PDF" }[c.headerType]}.`);
  }
}

export const notConnected = "Saved in Zeedra but not submitted: WhatsApp needs attention in Settings, Integrations. Save again once it's fixed.";

/** Before anything goes to WhatsApp: a usable name. */
export function assertWasiName(name: string) {
  if (!toWasiName(name)) throw new ApiError(400, "The WhatsApp name needs at least one letter or digit.");
}
