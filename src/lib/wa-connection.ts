/** Fields needed to tell whether an organisation can really send WhatsApp. */
export const waConnectionSelect = { wasiStatus: true } as const;

type ConnFields = { wasiStatus: string | null };

/** Sends go through Wasi only while Wasi reports the connection usable. */
export function isWhatsAppConnected(org: ConnFields): boolean {
  return org.wasiStatus === "connected";
}

export interface WhatsAppView {
  connected: boolean;
  /** Wasi connection, or null when the organisation never connected through Wasi. Never contains secrets. */
  wasi: { status: string; phoneNumber: string | null; displayName: string | null; qualityRating: string | null; connectedAt: string | null; notice: { event: string; at: string | null } | null } | null;
}

export function whatsappView(
  org: ConnFields & { wasiPhoneNumber: string | null; wasiDisplayName: string | null; wasiQualityRating: string | null; wasiConnectedAt: Date | null; wasiAccountNotice: string | null; wasiAccountNoticeAt: Date | null },
): WhatsAppView {
  return {
    connected: isWhatsAppConnected(org),
    wasi: org.wasiStatus
      ? {
          status: org.wasiStatus,
          phoneNumber: org.wasiPhoneNumber,
          displayName: org.wasiDisplayName,
          qualityRating: org.wasiQualityRating,
          connectedAt: org.wasiConnectedAt?.toISOString() ?? null,
          notice: org.wasiAccountNotice ? { event: org.wasiAccountNotice, at: org.wasiAccountNoticeAt?.toISOString() ?? null } : null,
        }
      : null,
  };
}
