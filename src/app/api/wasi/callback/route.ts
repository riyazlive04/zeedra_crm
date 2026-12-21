import { completeConnect, type ConnectResult } from "@/lib/wasi";

export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  connected: "WhatsApp is connected.",
  invalid_state: "This connection link has expired or was already used. Please click Connect WhatsApp again.",
  denied: "WhatsApp was not connected. You can try again from Settings.",
  expired_code: "The connection took too long. Please click Connect WhatsApp again.",
  config: "WhatsApp connection isn't set up correctly on this server. Please contact support.",
  unavailable: "The WhatsApp service could not be reached. Please try again in a few minutes.",
};

/**
 * Wasi sends the browser here (the registered redirect_uri) with ?code&state or ?error&state.
 * Public route: the one-time state is the protection. Answers a tiny page that reports to the
 * Settings tab when the browser allows it, closes the popup, or returns to Settings when there is no popup.
 */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const result: ConnectResult = await completeConnect({ state: p.get("state"), code: p.get("code"), error: p.get("error") });
  const status = result.ok ? "connected" : result.reason;
  const message = MESSAGES[status];
  const back = `/settings?tab=integrations&whatsapp=${status}`;
  // JSON in a script: escape "<" so no value can close the tag.
  const payload = JSON.stringify({ type: "wasi-connect", ok: result.ok, status, message }).replace(/</g, "\\u003c");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WhatsApp</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#0f172a}main{max-width:26rem;padding:1.5rem;text-align:center}a{color:#059669}</style></head>
<body><main><p>${message}</p><p><a href="${back}">Back to Zeedra</a></p></main>
<script>(function(){var d=${payload};
// Wasi's pages usually cut window.opener; the Settings tab then notices the change by itself.
try{if(window.opener&&!window.opener.closed)window.opener.postMessage(d,location.origin)}catch(e){}
// In the popup this closes it. A full-page visit (popup was blocked) can't be closed: go back to Settings.
window.close();setTimeout(function(){location.replace(${JSON.stringify(back)})},400)})();</script></body></html>`;
  return new Response(html, { status: result.ok ? 200 : 400, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
