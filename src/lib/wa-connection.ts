/** Fields needed to tell whether an organisation can really send WhatsApp. */
export const waConnectionSelect = { wasiStatus: true } as const;

type ConnFields = { wasiStatus: string | null };

/** Sends go through Wasi only while Wasi reports the connection usable. */
export function isWhatsAppConnected(org: ConnFields): boolean {
  return org.wasiStatus === "connected";
}

const NOTICE_DAYS = 3;

/**
 * What to tell a tenant about their Wasi plan (build-docs/features/wasi-plan-expiry.md), or null. Never says leads
 * are lost: Wasi keeps delivering and storing them during a 402 block.
 */
export function wasiPlanNotice(
  org: ConnFields & { wasiTrialEndsAt: Date | null; wasiPaidUntil: Date | null },
  now = new Date(),
): { tone: "ending" | "expired"; text: string } | null {
  if (org.wasiStatus === "payment_needed") return { tone: "expired", text: "WhatsApp sending is paused until payment. Facebook leads still arrive." };
  if (org.wasiStatus !== "connected") return null;
  const trial = org.wasiTrialEndsAt !== null;
  const ends = org.wasiTrialEndsAt ?? org.wasiPaidUntil;
  if (!ends || ends.getTime() - now.getTime() > NOTICE_DAYS * 86_400_000) return null;
  const when = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: process.env.APP_TIMEZONE || "Asia/Kolkata" }).format(ends);
  return {
    tone: "ending",
    text: `Your WhatsApp ${trial ? "trial" : "plan"} ${ends <= now ? "ended" : "ends"} on ${when}. Pay to keep sending and receiving WhatsApp messages.`,
  };
}

export interface WhatsAppView {
  connected: boolean;
  /** Wasi connection, or null when the organisation never connected through Wasi. Never contains secrets. */
  wasi: { status: string; phoneNumber: string | null; displayName: string | null; qualityRating: string | null; connectedAt: string | null; notice: { event: string; at: string | null } | null;
    planNotice: { tone: "ending" | "expired"; text: string } | null;
  } | null;
}

export function whatsappView(
  org: ConnFields & { wasiTrialEndsAt: Date | null; wasiPaidUntil: Date | null; wasiPhoneNumber: string | null; wasiDisplayName: string | null; wasiQualityRating: string | null; wasiConnectedAt: Date | null; wasiAccountNotice: string | null; wasiAccountNoticeAt: Date | null },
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
          planNotice: wasiPlanNotice(org),
        }
      : null,
  };
}
