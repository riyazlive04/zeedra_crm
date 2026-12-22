# Wasi's answers: trial, blocks and lead forms (2026-12-22)
Answers to `wasi-question-trial-leads-2026-12-22.md`. Wasi checked them against its code.

- **Trial:** one 7-day free trial per account and per WhatsApp number, started at signup. `GET /api/v1/account` returns `trial_ends_at` (ISO) during a trial, else null. A paid account returns `paid_until` (end of the paid month; null for offline billing). There is no `plan` field.
- KL Solar Tecj's trial ends **2026-12-29 06:24 UTC (11:54 IST)**.
- **A trial includes lead forms** (account links `facebook_pages`, `GET /api/v1/leads`, `lead.received`), the same as the paid plan. `social_not_enabled` can't currently happen. The only Pages error is `409 lead_ads_unavailable` (Wasi not set up), which isn't the case today.
- **Trial ends unpaid** (checked hourly): every Hub API call returns `402 payment_required`, except `POST /api/v1/account/links`, so `pay` still works.
  - `lead.received` keeps being delivered during the block.
  - Leads are stored, and `GET /api/v1/leads` with the last `next_since` returns all of them after payment.
  - Pages stay connected.
- **Trial → paid:** only the status changes. Same key, webhook, secret, Pages, leads and cursor.
- **Paid → suspended** (`402 subscription_suspended`, 3 days after `paid_until`): the same as an unpaid trial.
- **What Zeedra should show:** before the end, "Your trial / plan ends on <date>. Pay to keep sending and receiving WhatsApp messages." During a block, don't say leads are lost; say sending and the API are paused until payment.
