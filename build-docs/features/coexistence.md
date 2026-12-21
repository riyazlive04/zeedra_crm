# F8: Coexistence (optional)

## Purpose
Many solar installers already chat with customers in the WhatsApp Business app. Coexistence lets them keep using the app on the same number while the CRM uses the API.

## Architecture
- **Onboarding page:** a choice between "Use my existing WhatsApp Business app number" and "New number".
  - Coexistence adds `extras.featureType: "whatsapp_business_app_onboarding"` and `sessionInfoVersion: "3"`. The fetched docs mention a v5 where coexistence is on by default; this is confirmed at build time.
  - Finishing produces the event `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`. **Phone registration is skipped.**
- **Extra webhook fields:**
  - `history`: up to 180 days of past chats, with media only within 14 days. Imported as inbound and outbound messages, marked `imported`.
  - `smb_message_echoes`: messages the tenant sends from the app are saved as outbound so the CRM thread stays complete.
  - `smb_app_state_sync`: contact sync.
- `Connection.coexistence = true`. Disconnecting is done by the tenant inside the WhatsApp Business app (the Deregister API isn't allowed).

## Impact map
- WASI: onboarding page and webhook handler.
- CRM: `whatsapp-inbound.ts` (echo and history import, de-duplicated by `providerId`), thread UI ("sent from phone" label), and lead auto-creation for imported contacts (must not fire automations for history).

## Edge cases and failure modes
- **History import must not fire automations or nurture flows:** imported messages skip `fireTrigger` and `handleInboundForFlows`.
- **Tenant declines history sync** (error 2593109): carry on without history.
- **24-hour deadline:** the tenant must sync contacts and history within 24 h, or they're offboarded. Remind them in the UI.
- **Limits shown to the tenant before connecting:** a fixed 20 messages per second; no groups, calling, broadcast lists, or disappearing or view-once messages.
- **Requirement:** WhatsApp Business app 2.24.17 or newer.

## Acceptance criteria
- AC1: A coexistence finish skips register and saves `coexistence=true`.
- AC2: History events import messages without firing automations or flows and without duplicates.
- AC3: An echo event saves an outbound message that appears in the thread.
