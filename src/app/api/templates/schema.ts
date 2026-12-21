import { z } from "zod";
import { ApiError } from "@/lib/errors";
import { toWasiName, unknownTemplateVars } from "@/lib/wasi-templates";

export const templateSchema = z.object({
  key: z.string().trim().regex(/^[a-z0-9_]{2,40}$/, "Use lowercase letters, digits and underscores"),
  name: z.string().trim().min(2).max(80),
  category: z.enum(["UTILITY", "MARKETING"]),
  /** Name in WhatsApp (W5); defaults to the key. Normalised to lowercase letters, digits and `_`. */
  metaTemplateName: z.string().trim().max(80).nullable().optional(),
  language: z.string().trim().min(2).max(10).default("en"),
  body: z.string().trim().min(5).max(1024),
  active: z.boolean().default(true),
});

export const notConnected = "Saved in Zeedra but not submitted: WhatsApp needs attention in Settings, Integrations. Save again once it's fixed.";

/** Before anything goes to WhatsApp: a usable name and only variables Zeedra can fill (and give Meta a sample for). */
export function assertSubmittable(body: string, name: string) {
  const unknown = unknownTemplateVars(body);
  if (unknown.length) throw new ApiError(400, `Unknown variable ${unknown.map((v) => `{{${v}}}`).join(", ")}. Use the variables listed under the message.`);
  if (!toWasiName(name)) throw new ApiError(400, "The WhatsApp name needs at least one letter or digit.");
}
