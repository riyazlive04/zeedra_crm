# Question for Wasi: Facebook lead forms on a trial (2026-12-22)

## Context
- Zeedra now connects Facebook Pages through `POST /api/v1/account/links` with `{"purpose": "facebook_pages"}`. Pay now uses `{"purpose": "pay"}`.
- Your answers (2.6) say `social_not_enabled` "does not happen for a tenant connected through Zeedra". The handover describes only the paid "Zeedra" plan (₹2,500 a month). Neither mentions a trial.

## Questions
1. Can a Zeedra tenant be on a trial at all? If so, how long does it last, and how does Zeedra tell? For example, a field on `GET /api/v1/account` such as `plan` or `trial_ends_at`.
2. Does a trial include Facebook and Instagram lead forms? That covers both `account/links` with `facebook_pages` and `GET /api/v1/leads`. If not, which error does each return: `403 social_not_enabled`, or something else?
3. When a trial ends without payment:
   - Do `GET /api/v1/leads` and the `lead.received` webhook stop, with a 402?
   - Are leads submitted while the account is blocked kept, and delivered or listed after payment? Or are they lost?
   - Do the connected Pages stay connected, or must the tenant connect them again?
4. When a tenant moves from a trial to the paid plan, do the Pages and leads carry over with no action, the same API key and the same `next_since` cursor?
5. Same as question 3 for a paid account that becomes suspended (`subscription_suspended`): are leads kept during the block?

## Why Zeedra asks
- Zeedra must tell a tenant before their leads stop, not after.
- It must also know whether the catch-up after payment recovers leads from the blocked period. If it doesn't, Zeedra has to warn that those leads are lost.
