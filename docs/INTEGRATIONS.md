# Integrations setup

Every integration is optional, and the CRM works fully without them. Configure them in this order of value.

## 1. WhatsApp (through Wasi)

Zeedra Solar sends and receives WhatsApp through [Wasi](https://wasi.sirahagents.com), which holds the Meta connection. Zeedra stores no Meta tokens.

1. **Server (once):** set `WASI_URL`, `WASI_PARTNER_ID`, `WASI_PARTNER_SECRET`, `WASI_REDIRECT_URI` (`https://YOUR_DOMAIN/api/wasi/callback`, registered with Wasi character for character) and `DATA_ENCRYPTION_KEY` (see DEPLOYMENT.md).
2. **Each company:** an admin opens **Settings → Integrations → WhatsApp → Connect WhatsApp** and confirms the number with Facebook in the popup. Nothing else to paste.
3. **Webhook:** set automatically when connecting. Wasi posts signed events to `https://YOUR_DOMAIN/api/webhooks/wasi/{orgId}`.
4. **Templates outside the 24-hour window.** Meta only lets you start a conversation with an *approved template*. Enter the approved template name on the Zeedra template (**Settings → WhatsApp templates**). Variables (`{{name}}`, `{{kw}}` …) are sent by name, so the approved template uses the same names.

If the connection is cancelled or the Wasi plan is unpaid, sends fail with a clear reason and Settings shows **Reconnect WhatsApp** or **Pay now**. Companies that never connected still get a wa.me link for every message. Sending is paced at 5 messages a second per company (Wasi's limit is 300 a minute per company). Disconnect in Settings also cancels the connection in Wasi.

Inbound messages from unknown numbers create leads automatically (source = WhatsApp). Delivery and read receipts update message ticks.

## 2. Google Calendar

1. In Google Cloud Console, create an **OAuth 2.0 Client ID** (type *Web application*).
2. Authorized redirect URI: `https://YOUR_DOMAIN/api/integrations/google/callback`
3. Enable the **Google Calendar API**. On the consent screen, add the scopes `calendar.events` and `calendar.freebusy`.
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` and restart.
5. Each salesperson connects their own calendar from **My profile → Connect my Google Calendar**.

Booked visits are created on the salesperson's calendar with the customer as an attendee when an email is known. Reschedules and cancellations sync, and free/busy blocks those slots in the booking dialog.

## 3. Claude AI

Set `ANTHROPIC_API_KEY`. `AI_MODEL` defaults to `claude-opus-5-5`. AI powers:
- **EB-bill scanning:** a photo or PDF fills units, amount, sanctioned load, DISCOM and consumer number, and bi-monthly bills are converted to monthly.
- **Lead co-pilot:** summary, why Hot/Warm/Cold, next best action, objection talk-track, and a ready WhatsApp message.
- **WhatsApp reply drafts** in the customer's language (English, Tamil, Hindi, Hinglish).
- **Daily sales brief** on the dashboard.

Requests use structured outputs and the server-side refusal fallback (`fallbacks: "default"`), with per-organisation rate limits.

## 4. Lead sources

**Website or landing page.** Each workspace gets a hosted page at `https://YOUR_DOMAIN/p/<org-slug>` with an instant estimate. Add `?utm_source=facebook&utm_campaign=diwali` to attribute ads.

**Facebook & Instagram lead forms (through Wasi).** Wasi holds Meta's Lead Ads permission, so Zeedra stores no Facebook token.
1. Connect WhatsApp first (Settings → Integrations → WhatsApp). Leads use the same Wasi account.
2. In **Settings → Integrations → Facebook & Instagram leads**, click **Connect Facebook Pages**. A new tab opens straight on the Facebook step (no Wasi login). Log in to Facebook as a full admin of the Page and allow every permission Facebook asks for, then come back: the card shows the Page and whether it is connected. Click **Pull past leads** to bring in leads from the last 90 days (Meta's limit); they are added without messages or automations.
3. New submissions arrive instantly (Wasi's `lead.received` webhook) and become leads with source Facebook or Instagram. The scheduler (section 5) and the **Check for missed leads** button catch up on anything missed. Submissions without a usable phone number are listed on the card with the reason.

**Send lead results to Facebook (Meta Conversions API).** Reports each stage a Facebook or Instagram form lead reaches, so ads can be optimised for good leads. Only Meta's lead ID, the stage and the time are sent.
1. In Meta Events Manager, open the dataset (pixel) your lead ads use and copy its ID.
2. Go to its Settings → Conversions API → **Generate access token**. You need developer access to the business.
3. In **Settings → Integrations → Send lead results to Facebook**, paste both and click **Connect**.
4. Copy the code from Events Manager → Test events into **Send test event**. "Zeedra Test" should appear there. This needs at least one received form lead.
Meta's advice for optimising on a stage: about 200 form leads a month, and a stage reached within 28 days by 1–40% of leads (Qualified or Site Visit Done usually fits solar better than Won).

**API** (Zapier/Make, IndiaMART/JustDial push, your own site):

```bash
curl -X POST https://YOUR_DOMAIN/api/public/leads \
  -H "x-api-key: <Settings → Integrations → API key>" \
  -H "Content-Type: application/json" \
  -d '{"name":"Ravi Kumar","phone":"9876543210","city":"Chennai","monthlyBill":3200,
       "ownsProperty":true,"source":"FACEBOOK","campaign":"Diwali"}'
```

Accepted fields: `name`*, `phone`*, `email`, `city`, `pincode`, `address`, `segment`, `monthlyBill`, `monthlyUnits`, `ownsProperty`, `roofType`, `source`, `campaign`, `lat`, `lng`. The response includes the lead reference and an instant estimate. Duplicates (same phone) are merged.

**CSV import** (Leads → Import) accepts Facebook, IndiaMART and Excel exports. Headers are matched automatically.

## 5. Scheduler

Time-based automations (visit reminders, re-engagement and quotation expiry) and the Facebook-leads catch-up run when something calls:

```
POST /api/cron/run
Authorization: Bearer $CRON_SECRET
```

every 5–15 minutes. `vercel.json` and `docker-compose.yml` are pre-configured. Alternatives are cron-job.org, GitHub Actions, or a system crontab:

```
*/10 * * * * curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://YOUR_DOMAIN/api/cron/run
```
