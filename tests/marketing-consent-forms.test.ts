import { describe, expect, it } from "vitest";
import { isConsentYes, mapMetaFields } from "@/lib/meta-lead-fields";

// M3: consent questions in lead forms (build-docs/features/marketing-consent.md AC6, edge cases).
describe("M3 AC6: consent question detection", () => {
  it.each([
    ["can_we_send_you_updates_on_whatsapp?", "Yes"],
    ["I agree to receive offers on WhatsApp", "I agree"],
    ["marketing_consent", "true"],
    ["opt_in", "Yes, send me updates"],
    ["whatsapp_updates", "checked"],
  ])("M3 AC6: %s = %s → consent yes", (q, a) => expect(isConsentYes(q, a)).toBe(true));

  it.each([
    ["can_we_send_you_updates_on_whatsapp?", "No"],
    ["can_we_send_you_updates_on_whatsapp?", "Maybe later"],
    ["whatsapp_number", "Yes"],
    ["best_time_to_contact_you", "Yes"],
    ["do_you_own_the_house?", "Yes"],
  ])("M3 edge: %s = %s → not consent", (q, a) => expect(isConsentYes(q, a)).toBe(false));

  it("M3 AC6: mapMetaFields keeps the answer on the timeline and does not take it as the phone", () => {
    const m = mapMetaFields([
      { name: "phone_number", values: ["9840012345"] },
      { name: "can_we_send_you_updates_on_whatsapp?", values: ["Yes"] },
    ]);
    expect(m.phone).toBe("9840012345");
    expect(m.marketingConsent?.note).toBe("Lead form: Can we send you updates on whatsapp? → Yes");
    expect(m.extras).toContainEqual({ question: "Can we send you updates on whatsapp?", answer: "Yes" });
    expect(mapMetaFields([{ name: "full_name", values: ["A"] }]).marketingConsent).toBeNull();
  });
});
