// Registers a client app (e.g. the CRM) and prints its credentials once.
// Usage: npm run client:create -- "Zeedra CRM" https://crm.example.com/api/webhooks/wasi
import crypto from "node:crypto";
import { db } from "../src/lib/db";
import { encrypt, sha256Hex } from "../src/lib/crypto";

async function main() {
  const [name, eventsUrl] = process.argv.slice(2);
  if (!name?.trim() || !eventsUrl) throw new Error('Usage: npm run client:create -- "<name>" <eventsUrl>');
  const url = new URL(eventsUrl);
  if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("eventsUrl must use https (http only for localhost)");

  const apiKey = `wasi_${crypto.randomBytes(24).toString("base64url")}`;
  const signingSecret = crypto.randomBytes(32).toString("base64url");
  const app = await db.clientApp.create({
    data: { name: name.trim(), eventsUrl: url.toString(), apiKeyHash: sha256Hex(apiKey), signingSecretEnc: encrypt(signingSecret) },
  });

  console.log(`Client app created: ${app.name} (${app.id})`);
  console.log("Put these in the client's environment. They are shown only once:");
  console.log(`  WASI_API_KEY=${apiKey}`);
  console.log(`  WASI_SIGNING_SECRET=${signingSecret}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
