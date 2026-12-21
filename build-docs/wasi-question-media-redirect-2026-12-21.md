# Question for Wasi: media download and redirects (2026-12-21)

Zeedra now downloads customer files from `GET /api/v1/messages/{message_id}/media` with the tenant's Bearer key. Every Zeedra call to Wasi refuses redirects (`redirect: "error"`), so the key is never sent to another host.

1. Does the media endpoint always answer with the bytes itself (200), or can it ever answer 3xx, for example to a CDN, a signed storage URL or Meta's own media URL? Is any change to this planned?
2. If a redirect is possible, can its target be fetched without the Bearer key (for example a short-lived signed URL)? Zeedra would then follow it once, without the key, and only over HTTPS.
3. Does the 200 answer always carry `Content-Length` and the real `Content-Type`? Zeedra stops reading after 10 MB either way. A header just lets it refuse larger files sooner.

Until you answer, a redirect from this endpoint makes the download fail, and Zeedra retries it for up to 30 days.
