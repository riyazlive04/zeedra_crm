/** The `value` of a WhatsApp `messages` webhook change, passed through to client apps unchanged. */
export interface MetaValue {
  metadata?: { phone_number_id?: string; display_phone_number?: string };
  contacts?: unknown[];
  messages?: { id: string }[];
  statuses?: { id: string; status: string }[];
  [key: string]: unknown;
}

export interface MetaPayload {
  object?: string;
  entry?: { id?: string; changes?: { field?: string; value?: MetaValue }[] }[];
}

export interface PendingEvent {
  /** Stable across Meta's webhook retries, so a retry never queues a second copy. */
  id: string;
  type: "message.received" | "message.status";
  value: MetaValue;
}

/** Splits one `messages` change into one event per inbound message and per status receipt. */
export function messageEvents(value: MetaValue): PendingEvent[] {
  return [
    ...(value.messages ?? []).map((m) => ({
      id: `msg:${m.id}`,
      type: "message.received" as const,
      value: { metadata: value.metadata, contacts: value.contacts, messages: [m] },
    })),
    ...(value.statuses ?? []).map((s) => ({
      id: `status:${s.id}:${s.status}`,
      type: "message.status" as const,
      value: { metadata: value.metadata, statuses: [s] },
    })),
  ];
}
