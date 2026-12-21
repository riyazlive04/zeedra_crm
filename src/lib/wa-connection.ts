/** Fields needed to tell whether an organisation can really send WhatsApp. */
export const waConnectionSelect = { waProvider: true, waStatus: true, waPhoneNumberId: true, waAccessToken: true } as const;

export interface WhatsAppView {
  phoneNumberId: string | null;
  businessId: string | null;
  connected: boolean;
  provider: string;
  status: string | null;
  displayPhone: string | null;
  verifiedName: string | null;
  quality: string | null;
}

/** What Settings shows about the WhatsApp connection (never the token). */
export function whatsappView(org: Parameters<typeof isWhatsAppConnected>[0] & { waBusinessId: string | null; waDisplayPhone: string | null; waVerifiedName: string | null; waQuality: string | null }): WhatsAppView {
  return {
    phoneNumberId: org.waPhoneNumberId,
    businessId: org.waBusinessId,
    connected: isWhatsAppConnected(org),
    provider: org.waProvider,
    status: org.waStatus,
    displayPhone: org.waDisplayPhone,
    verifiedName: org.waVerifiedName,
    quality: org.waQuality,
  };
}

/** WASI: only while WASI reports CONNECTED. Legacy direct mode: a phone number id and token are saved. */
export function isWhatsAppConnected(org: { waProvider: string; waStatus: string | null; waPhoneNumberId: string | null; waAccessToken: string | null }): boolean {
  return org.waProvider === "WASI" ? org.waStatus === "CONNECTED" : Boolean(org.waPhoneNumberId && org.waAccessToken);
}
