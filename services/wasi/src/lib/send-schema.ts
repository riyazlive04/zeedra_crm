import { z } from "zod";

const json = z.record(z.unknown());
export const TYPES = ["text", "template", "interactive"] as const;
/** Same shapes as Meta's /messages body; Meta does the detailed validation of templates and interactive messages. */
export const sendSchema = z
  .object({
    to: z.string().regex(/^\d{8,15}$/, "to must be the recipient's number in international format, digits only"),
    type: z.enum(TYPES),
    text: z.object({ body: z.string().trim().min(1).max(4096), preview_url: z.boolean().optional() }).strict().optional(),
    template: z
      .object({ name: z.string().min(1).max(512), language: z.object({ code: z.string().min(2).max(15) }), components: z.array(json).max(10).optional() })
      .strict()
      .optional(),
    interactive: json.optional(),
  })
  .strict()
  .refine((p) => TYPES.every((t) => (t === p.type) === (p[t] !== undefined)), { message: "Include exactly the object that matches type" });

export type SendBody = z.infer<typeof sendSchema>;
