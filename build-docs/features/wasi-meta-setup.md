# F0: Meta Tech Provider setup (manual, owner: business team)

## Purpose
Meta must recognise WASI's app as a Tech Provider before any tenant can connect. None of this is code, but every other feature depends on it.

## Steps
1. **Business portfolio:** create or confirm the company's Meta business portfolio, then start **Business Verification** (legal name, address and documents must match exactly). Start now: it takes days to weeks.
2. **Meta app:**
   - Create a Business-type app and add the **WhatsApp** use case.
   - Go to Use cases → Customize → WhatsApp → **Tech Provider onboarding**.
3. **Test assets:** use the free test WhatsApp account and number to develop F1–F5.
4. **Facebook Login for Business:** create a configuration with the **Embedded Signup** login variation and the WhatsApp products, which sets version **v4**. Record the `config_id` and give it to WASI as `META_ES_CONFIG_ID`.
5. **Webhook:**
   - Callback URL: `https://<wasi-domain>/api/meta/webhook`, with a verify token.
   - Subscribe the fields `account_update`, `messages`, `message_template_status_update`, `phone_number_quality_update` and `template_category_update`. Confirm the exact field list in the dashboard.
6. **Secrets for WASI** (deployment environment only, never in git): `META_APP_ID`, `META_APP_SECRET`, `META_ES_CONFIG_ID`, `META_VERIFY_TOKEN`, `META_GRAPH_VERSION`.
7. **App Review:**
   - Request advanced access to `whatsapp_business_messaging` and `whatsapp_business_management`.
   - Record two videos: one showing a message sent from the CRM arriving in WhatsApp (F4), one showing a template created from the CRM (F5).
   - Then complete **access verification**.
8. **Limits:** 10 new tenant accounts per rolling 7 days until steps 1 and 7 are done, then 200.
9. **Domains:** add the WASI domain to the app's allowed domains for the JS SDK (HTTPS only).

## Edge cases and failure modes
- **Verification rejected because documents don't match:** fix the details on the portfolio and resubmit. Meanwhile, development continues on the test number.
- **App Review rejected:** usually unclear videos. Re-record against the acceptance criteria of F4 and F5.
- **Graph version deprecation:** pin `META_GRAPH_VERSION` and review Meta's changelog every quarter. Embedded Signup v2/v3 were deprecated on 2026-10-15.

## Acceptance criteria
- Business Verification shows **Verified**.
- The app shows Tech Provider status, with advanced access granted for both permissions.
- The webhook verification handshake against WASI succeeds and the listed fields are subscribed.
- `config_id` works: the Embedded Signup popup opens from the WASI domain.
