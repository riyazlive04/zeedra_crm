# Request for Wasi: partner signup never returns to Zeedra (2026-12-22)

## What happens
- A new Zeedra tenant (KL Solar Tecj) clicked **Connect WhatsApp** in Zeedra three times. Each time Zeedra opened `/marketing/signup.html?partner=zeedra&redirect_uri=<registered callback>&state=<state>` in a popup.
- In the popup the tenant signed up, paid and connected the number through Meta. Wasi then showed its own dashboard with the number connected.
- There was **no Allow screen and no redirect** to `redirect_uri`. Zeedra's callback was never called, and all three states are still unused in Zeedra's database. So Zeedra has no key, and the tenant sees "not connected".
- On the same day, an existing tenant (Sirah Digital) who was already paid and connected went straight to Allow, and the connection worked. So the registered `redirect_uri` and the code exchange are fine.

## What Zeedra needs
1. After signup → payment → Embedded Signup, carry `partner`, `redirect_uri` and `state` through every step (including the Razorpay and Meta returns) and end on the **Allow** screen. It must not end on the Wasi dashboard.
2. Confirm: if a tenant who is already connected opens the partner URL again, do they go straight to Allow? (This is Zeedra's workaround for tenants affected now.)
3. Optional: if the partner context is lost, show a "Return to Zeedra" link that resumes Allow, rather than the dashboard.
