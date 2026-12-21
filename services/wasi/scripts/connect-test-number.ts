// Connects Meta's test number (or any number you hold a token for) to a client app's organisation.
// For development and App Review recordings only; tenants connect through Embedded Signup (F2).
//
// Usage (token via environment, so it stays out of shell history):
//   META_TEST_TOKEN=<token> npm run connect:test -- <clientAppId> <crmOrganizationId> <phoneNumberId> <wabaId>
// Find the IDs in the Meta App Dashboard → WhatsApp → API Setup. The temporary token there lasts 24 h;
// run this again with a new token when it expires.
import { connectTestNumber } from "../src/lib/connections";
import { dispatchDue } from "../src/lib/outbox";
import { db } from "../src/lib/db";

async function main() {
  const [clientAppId, externalOrgId, phoneNumberId, wabaId] = process.argv.slice(2);
  const token = process.env.META_TEST_TOKEN ?? "";
  if (!clientAppId || !externalOrgId || !phoneNumberId || !wabaId || !token) {
    throw new Error("Usage: META_TEST_TOKEN=<token> npm run connect:test -- <clientAppId> <crmOrganizationId> <phoneNumberId> <wabaId>");
  }
  const conn = await connectTestNumber({ clientAppId, externalOrgId, phoneNumberId, wabaId, token });
  console.log(`Connected ${conn.displayPhone ?? conn.phoneNumberId} (${conn.verifiedName ?? "no verified name"}) to organisation ${externalOrgId}.`);
  const sent = await dispatchDue();
  console.log(sent.delivered ? "The CRM was notified." : "The CRM could not be reached yet; /api/cron/dispatch will retry.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
