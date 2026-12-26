import Link from "next/link";
import { whatsappView } from "@/lib/wa-connection";
import { wasiConnectConfigured } from "@/lib/wasi";
import { publicTemplate } from "@/lib/wasi-templates";
import { leadPages } from "@/lib/services/wasi-leads";
import { metaCapiView } from "@/lib/meta-capi";
import clsx from "clsx";
import { requirePageSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { can } from "@/lib/rbac";
import { parseSettings } from "@/lib/settings";
import { aiEnabled } from "@/lib/ai";
import { googleConfigured } from "@/lib/google-calendar";
import { PageHeader } from "@/components/ui";
import { BRAND } from "@/lib/brand";
import { QuotationPricesPanel } from "@/components/settings/quotation-prices-panel";
import { AgreementPanel } from "@/components/settings/agreement-panel";
import { QuotationTemplatePanel } from "@/components/settings/quotation-template-panel";
import { BillingPanel, CompanyPanel, IntegrationsPanel, ProfilePanel, RulesPanel, TeamPanel, TemplatesPanel, WorkflowPanel } from "@/components/settings/settings-panels";

export const metadata = { title: "Settings" };

const TABS = [
  ["company", "Company"],
  ["pricing", "Pricing & subsidy"],
  ["quotation", "Quotation prices"],
  ["quotation-template", "Quotation template"],
  ["agreement", "Agreement"],
  ["qualification", "Qualification"],
  ["field", "GPS validation"],
  ["schedule", "Scheduling"],
  ["workflow", "Project workflow"],
  ["team", "Team"],
  ["templates", "WhatsApp templates"],
  ["integrations", "Integrations"],
  ["billing", "Billing & plan"],
  ["profile", "My profile"],
] as const;

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string; google?: string; whatsapp?: string }> }) {
  const session = await requirePageSession();
  const sp = await searchParams;
  const admin = can(session, "settings:manage");
  const isOwner = session.role === "OWNER";
  const tabs = admin ? TABS.filter(([k]) => k !== "billing" || isOwner) : TABS.filter(([k]) => k === "profile");
  const tab = tabs.find(([k]) => k === sp.tab)?.[0] ?? (admin ? (sp.google || sp.whatsapp ? "integrations" : "company") : "profile");

  const [org, me] = await Promise.all([
    db.organization.findUniqueOrThrow({ where: { id: session.orgId } }),
    db.user.findUniqueOrThrow({ where: { id: session.userId }, select: { id: true, name: true, email: true, phone: true, googleEmail: true, pinSetAt: true } }),
  ]);
  const settings = parseSettings(org.settings);
  const appUrl = process.env.APP_URL ?? "http://localhost:3000";

  return (
    <div>
      <PageHeader title="Settings" subtitle={admin ? `Configure ${BRAND.product} for how your solar business sells, prices and delivers.` : "Your profile and calendar."} />
      <div className="grid gap-6 lg:grid-cols-[210px_1fr]">
        <nav className="flex gap-1 overflow-x-auto lg:flex-col">
          {tabs.map(([k, l]) => (
            <Link key={k} href={`/settings?tab=${k}`} className={clsx("whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition", tab === k ? "bg-white text-slate-900 shadow-card ring-1 ring-slate-200" : "text-slate-600 hover:bg-white/60")}>
              {l}
            </Link>
          ))}
        </nav>
        <div className="min-w-0">
          {tab === "company" && <CompanyPanel org={{ name: org.name, phone: org.phone, email: org.email, address: org.address, gstin: org.gstin, logoUrl: org.logoUrl }} />}
          {tab === "quotation" && <QuotationPricesPanel settings={settings} />}
          {tab === "quotation-template" && (
            <QuotationTemplatePanel
              aiReady={aiEnabled()}
              initial={(await db.quotationTemplate.findMany({ where: { organizationId: session.orgId }, orderBy: { updatedAt: "desc" } })).map((t) => ({
                id: t.id, name: t.name, active: t.active, sourceFileName: t.sourceFileName, html: t.html, updatedAt: t.updatedAt.toISOString(),
              }))}
            />
          )}
          {tab === "agreement" && <AgreementPanel settings={settings} org={{ name: org.name, address: org.address }} />}
          {(tab === "pricing" || tab === "qualification" || tab === "field" || tab === "schedule") && <RulesPanel key={tab} settings={settings} section={tab} />}
          {tab === "workflow" && (
            <WorkflowPanel
              settings={settings}
              team={await db.user.findMany({ where: { organizationId: session.orgId, active: true }, select: { id: true, name: true, role: true }, orderBy: { name: "asc" } })}
            />
          )}
          {tab === "team" && (
            <TeamPanel
              me={session.userId}
              users={(
                await db.user.findMany({
                  where: { organizationId: session.orgId },
                  orderBy: [{ active: "desc" }, { name: "asc" }],
                  select: { id: true, name: true, email: true, phone: true, role: true, active: true, territory: true, avatarColor: true, googleEmail: true, lastLoginAt: true, modules: true, customRoleId: true },
                })
              ).map((u) => ({ ...u, lastLoginAt: u.lastLoginAt?.toISOString() ?? null, modules: Array.isArray(u.modules) ? (u.modules as string[]) : null }))}
              roles={(
                await db.customRole.findMany({ where: { organizationId: session.orgId }, orderBy: { name: "asc" }, include: { _count: { select: { users: true } } } })
              ).map((r) => ({ id: r.id, name: r.name, baseRole: r.baseRole, modules: Array.isArray(r.modules) ? (r.modules as string[]) : [], userCount: r._count.users }))}
            />
          )}
          {tab === "templates" && <TemplatesPanel templates={(await db.messageTemplate.findMany({ where: { organizationId: session.orgId }, omit: { headerMediaData: true }, orderBy: { name: "asc" } })).map(publicTemplate)} wasi={org.wasiStatus} />}
          {tab === "integrations" && (
            <IntegrationsPanel
              metaCapi={await metaCapiView(org)}
              facebookLeads={{
                connected: Boolean(org.wasiApiKeyEnc),
                syncedAt: org.metaLeadsSyncedAt?.toISOString() ?? null,
                imported: await db.metaLead.count({ where: { organizationId: org.id, leadId: { not: null } } }),
                skipped: (
                  await db.metaLead.findMany({ where: { organizationId: org.id, leadId: null, error: { not: null } }, orderBy: { createdAt: "desc" }, take: 5, select: { createdAt: true, error: true } })
                ).map((x) => ({ at: x.createdAt.toISOString(), error: x.error ?? "" })),
                ...(await leadPages(org.id)),
              }}
              appUrl={appUrl}
              apiKey={org.apiKey}
              orgSlug={org.slug}
              whatsapp={whatsappView(org)}
              ai={aiEnabled()}
              googleOAuth={googleConfigured()}
              googleEmail={me.googleEmail}
              googleStatus={sp.google}
              wasiConfigured={wasiConnectConfigured()}
              whatsappResult={sp.whatsapp}
            />
          )}
          {tab === "billing" && <BillingPanel />}
          {tab === "profile" && <ProfilePanel user={{ ...me, pinSetAt: me.pinSetAt?.toISOString() ?? null }} googleOAuth={googleConfigured()} />}
        </div>
      </div>
    </div>
  );
}
