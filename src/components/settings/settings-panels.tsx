"use client";

import { MODULES, defaultModules } from "@/lib/modules";
import type { RoleName } from "@/lib/session";
import { TimeAgo } from "../time-ago";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Plus, Trash2, Copy, RefreshCw, CheckCircle2, XCircle, CalendarDays, MessageCircle, Sparkles, KeyRound, Globe, Clock, CreditCard, Check } from "lucide-react";
import { Avatar, Badge, Button, Card, CardHeader, Field, ProgressBar, type Tone } from "../ui";
import { TEMPLATE_SAMPLE_VARS } from "@/lib/template-vars";
import { Modal } from "../modal";
import { NumberInput, Segmented, YesNo } from "../form-controls";
import { api } from "@/lib/client";
import { openWasiLink } from "@/lib/wasi-account-link";
import { useToast } from "../toast";
import type { OrgSettings } from "@/lib/settings";
import { ROLE_LABEL } from "@/lib/rbac";
import { ROLES } from "@/lib/validators";
import { PROJECT_STAGES } from "@/lib/defaults";
import { humanize, templateVariables, renderTemplate, formatINR } from "@/lib/text";
import { useEffect } from "react";
import type { PlanDef } from "@/lib/billing/plans";
import type { WhatsAppView } from "@/lib/wa-connection";

function useSaver() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function save(body: unknown, msg = "Settings saved", url = "/api/settings", method = "PATCH") {
    setBusy(true);
    try {
      await api(url, { method, body });
      toast.success(msg);
      router.refresh();
      return true;
    } catch (e) {
      toast.error("Could not save", e instanceof Error ? e.message : undefined);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { save, busy };
}

/* ── Company ─────────────────────────────────────────────────────────── */

export function CompanyPanel({ org }: { org: { name: string; phone: string | null; email: string | null; address: string | null; gstin: string | null; logoUrl: string | null } }) {
  const [f, setF] = useState({ ...org, phone: org.phone ?? "", email: org.email ?? "", address: org.address ?? "", gstin: org.gstin ?? "", logoUrl: org.logoUrl ?? "" });
  const { save, busy } = useSaver();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Card>
      <CardHeader title="Company profile" subtitle="Shown on proposals and WhatsApp messages" />
      <div className="grid gap-4 p-5 sm:grid-cols-2">
        <Field label="Company name">
          <input className="input" value={f.name} onChange={set("name")} />
        </Field>
        <Field label="GSTIN">
          <input className="input" value={f.gstin} onChange={set("gstin")} />
        </Field>
        <Field label="Phone">
          <input className="input" value={f.phone} onChange={set("phone")} />
        </Field>
        <Field label="Email">
          <input className="input" value={f.email} onChange={set("email")} />
        </Field>
        <Field label="Address" className="sm:col-span-2">
          <input className="input" value={f.address} onChange={set("address")} />
        </Field>
        <Field label="Logo URL" hint="PNG/SVG, shown on the proposal header" className="sm:col-span-2">
          <input className="input" value={f.logoUrl} onChange={set("logoUrl")} placeholder="https://…" />
        </Field>
      </div>
      <div className="flex justify-end border-t border-slate-100 px-5 py-3">
        <Button variant="primary" loading={busy} onClick={() => save({ org: { name: f.name, phone: f.phone || null, email: f.email || null, address: f.address || null, gstin: f.gstin || null, logoUrl: f.logoUrl || null } })}>
          Save
        </Button>
      </div>
    </Card>
  );
}

/* ── Business rules (pricing / qualification / field / scheduling) ───── */

type NumKey = { [K in keyof OrgSettings]: OrgSettings[K] extends number ? K : never }[keyof OrgSettings];

export function RulesPanel({ settings, section }: { settings: OrgSettings; section: "pricing" | "qualification" | "field" | "schedule" }) {
  const [s, setS] = useState<OrgSettings>(settings);
  const [subsidyClaimType, setSubsidyClaimType] = useState<"house" | "community">("house");
  const { save, busy } = useSaver();
  const num = (k: NumKey, label: string, suffix?: string, hint?: string, prefix?: string) => (
    <Field label={label} hint={hint}>
      <NumberInput value={s[k] as number} onChange={(v) => setS((x) => ({ ...x, [k]: v ?? 0 }))} suffix={suffix} prefix={prefix} />
    </Field>
  );
  const bomNum = (k: keyof OrgSettings["bomRates"], label: string, suffix?: string) => (
    <Field label={label}>
      <NumberInput value={s.bomRates[k]} onChange={(v) => setS((x) => ({ ...x, bomRates: { ...x.bomRates, [k]: v ?? 0 } }))} prefix="₹" suffix={suffix} />
    </Field>
  );

  return (
    <Card>
      {section === "pricing" && (
        <>
          <CardHeader title="Pricing, tariff & subsidy" subtitle="Drives every estimate, quotation and WhatsApp message" />
          <div className="space-y-6 p-5">
            <Field label="Tamil Nadu TNEB tariff table" hint="Use the exact TANGEDCO bi-monthly telescopic slabs to convert EB bill ↔ units, instead of the flat average tariff below">
              <YesNo value={s.tnebTariffEnabled} onChange={(v) => setS((x) => ({ ...x, tnebTariffEnabled: v ?? false }))} yes="TNEB slabs" no="Flat tariff" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-3">
              {num("tariffPerUnit", "Avg. tariff", "₹/unit", s.tnebTariffEnabled ? "Unused while TNEB slabs are on" : undefined)}
              {num("fixedChargesMonthly", "Fixed charges", "₹/month")}
              {num("exportTariffPerUnit", "Net-meter export rate", "₹/unit")}
              {num("specificYield", "Specific yield", "kWh/kWp/yr", "1,350–1,550 across India")}
              {num("roofSqftPerKw", "Roof needed", "sq.ft/kW")}
              {num("gstRate", "GST (composite)", "%", "5% goods ×70% + 18% services ×30%")}
              {num("tariffEscalationPct", "Tariff escalation", "%/yr")}
              {num("degradationPct", "Panel degradation", "%/yr")}
              {num("quotationValidityDays", "Quotation validity", "days")}
            </div>
            <div>
              <div className="label">Price per kWp (pre-GST) by system size</div>
              <div className="space-y-2">
                {s.priceSlabs.map((slab, i) => (
                  <div key={i} className="flex items-center gap-2 text-sm">
                    <span className="w-16 text-slate-500">Up to</span>
                    <div className="w-32">
                      <NumberInput suffix="kW" value={slab.upToKw} onChange={(v) => setS((x) => ({ ...x, priceSlabs: x.priceSlabs.map((p, j) => (j === i ? { ...p, upToKw: v ?? 1 } : p)) }))} />
                    </div>
                    <div className="w-40">
                      <NumberInput prefix="₹" value={slab.ratePerKw} onChange={(v) => setS((x) => ({ ...x, priceSlabs: x.priceSlabs.map((p, j) => (j === i ? { ...p, ratePerKw: v ?? 1 } : p)) }))} />
                    </div>
                    <button onClick={() => setS((x) => ({ ...x, priceSlabs: x.priceSlabs.filter((_, j) => j !== i) }))} disabled={s.priceSlabs.length < 2} className="text-slate-400 hover:text-rose-600 disabled:opacity-30" aria-label="Remove slab">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
                <Button size="xs" onClick={() => setS((x) => ({ ...x, priceSlabs: [...x.priceSlabs, { upToKw: 1000, ratePerKw: 40000 }] }))}>
                  <Plus className="h-3 w-3" /> Add slab
                </Button>
              </div>
            </div>
            <div className="grid gap-4 rounded-xl bg-emerald-50/60 p-4 sm:grid-cols-3">
              <Field label="PM Surya Ghar central subsidy" hint="Credited by the Government directly to the customer's bank account" className="sm:col-span-3">
                <YesNo value={s.centralSubsidyEnabled} onChange={(v) => setS((x) => ({ ...x, centralSubsidyEnabled: v ?? true }))} yes="Enabled" no="Disabled" />
              </Field>
              {s.centralSubsidyEnabled && (
                <div className="sm:col-span-3">
                  <div className="label mb-2">Claim type. Set the rates once here and they're applied automatically from the lead/project segment</div>
                  <Segmented
                    value={subsidyClaimType}
                    onChange={(v) => setSubsidyClaimType((v ?? "house") as "house" | "community")}
                    options={[
                      { value: "house", label: "House" },
                      { value: "community", label: "Community" },
                    ]}
                  />
                  {subsidyClaimType === "house" ? (
                    <div className="mt-3 space-y-2">
                      <p className="text-xs text-slate-500">Residential rooftop (segment: Residential): ₹/kW by system-size tier, capped at a max amount</p>
                      {s.subsidyRates.house.tiers.map((tier, i) => (
                        <div key={i} className="flex items-center gap-2 text-sm">
                          <span className="w-16 text-slate-500">Up to</span>
                          <div className="w-32">
                            <NumberInput
                              suffix="kW"
                              value={tier.uptoKw}
                              onChange={(v) =>
                                setS((x) => ({
                                  ...x,
                                  subsidyRates: { ...x.subsidyRates, house: { ...x.subsidyRates.house, tiers: x.subsidyRates.house.tiers.map((t, j) => (j === i ? { ...t, uptoKw: v ?? 1 } : t)) } },
                                }))
                              }
                            />
                          </div>
                          <div className="w-40">
                            <NumberInput
                              prefix="₹"
                              suffix="/kW"
                              value={tier.ratePerKw}
                              onChange={(v) =>
                                setS((x) => ({
                                  ...x,
                                  subsidyRates: { ...x.subsidyRates, house: { ...x.subsidyRates.house, tiers: x.subsidyRates.house.tiers.map((t, j) => (j === i ? { ...t, ratePerKw: v ?? 0 } : t)) } },
                                }))
                              }
                            />
                          </div>
                          <button
                            onClick={() =>
                              setS((x) => ({ ...x, subsidyRates: { ...x.subsidyRates, house: { ...x.subsidyRates.house, tiers: x.subsidyRates.house.tiers.filter((_, j) => j !== i) } } }))
                            }
                            disabled={s.subsidyRates.house.tiers.length < 2}
                            className="text-slate-400 hover:text-rose-600 disabled:opacity-30"
                            aria-label="Remove tier"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                      <Button
                        size="xs"
                        onClick={() =>
                          setS((x) => ({ ...x, subsidyRates: { ...x.subsidyRates, house: { ...x.subsidyRates.house, tiers: [...x.subsidyRates.house.tiers, { uptoKw: 10, ratePerKw: 0 }] } } }))
                        }
                      >
                        <Plus className="h-3 w-3" /> Add tier
                      </Button>
                      <div className="w-48">
                        <Field label="Capped at, per house">
                          <NumberInput prefix="₹" value={s.subsidyRates.house.maxAmount} onChange={(v) => setS((x) => ({ ...x, subsidyRates: { ...x.subsidyRates, house: { ...x.subsidyRates.house, maxAmount: v ?? 0 } } }))} />
                        </Field>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">
                      <p className="text-xs text-slate-500 sm:col-span-2">Housing society / RWA common facilities, incl. EV charging (segment: Housing society): flat rate per kW, capped at a max system size</p>
                      <Field label="Rate per kW">
                        <NumberInput prefix="₹" value={s.subsidyRates.community.ratePerKw} onChange={(v) => setS((x) => ({ ...x, subsidyRates: { ...x.subsidyRates, community: { ...x.subsidyRates.community, ratePerKw: v ?? 0 } } }))} />
                      </Field>
                      <Field label="Capped at">
                        <NumberInput suffix="kW" value={s.subsidyRates.community.maxKw} onChange={(v) => setS((x) => ({ ...x, subsidyRates: { ...x.subsidyRates, community: { ...x.subsidyRates.community, maxKw: v ?? 1 } } }))} />
                      </Field>
                    </div>
                  )}
                </div>
              )}
              <div className="sm:col-span-3">
                <div className="label">State top-up subsidy by system size (e.g. Tamil Nadu G.O. 102). A flat amount, not per kW</div>
                <div className="space-y-2">
                  {s.stateSubsidyTiers.map((tier, i) => (
                    <div key={i} className="flex items-center gap-2 text-sm">
                      <span className="w-16 text-slate-500">Up to</span>
                      <div className="w-32">
                        <NumberInput suffix="kW" value={tier.upToKw} onChange={(v) => setS((x) => ({ ...x, stateSubsidyTiers: x.stateSubsidyTiers.map((t, j) => (j === i ? { ...t, upToKw: v ?? 1 } : t)) }))} />
                      </div>
                      <div className="w-40">
                        <NumberInput prefix="₹" value={tier.amount} onChange={(v) => setS((x) => ({ ...x, stateSubsidyTiers: x.stateSubsidyTiers.map((t, j) => (j === i ? { ...t, amount: v ?? 0 } : t)) }))} />
                      </div>
                      <button onClick={() => setS((x) => ({ ...x, stateSubsidyTiers: x.stateSubsidyTiers.filter((_, j) => j !== i) }))} disabled={s.stateSubsidyTiers.length < 1} className="text-slate-400 hover:text-rose-600 disabled:opacity-30" aria-label="Remove tier">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                  <Button size="xs" onClick={() => setS((x) => ({ ...x, stateSubsidyTiers: [...x.stateSubsidyTiers, { upToKw: 10, amount: 0 }] }))}>
                    <Plus className="h-3 w-3" /> Add tier
                  </Button>
                </div>
              </div>
            </div>
            <div>
              <div className="label">Panel rate & company margin</div>
              <p className="mb-2 text-xs text-slate-500">The system price is built bottom-up: panels priced per watt, the inverter from the catalogue below, and balance-of-system from the rates further down. These are added up, then margin and GST go on top. The "Price per kWp" slabs above no longer drive pricing; they're kept only as a quick reference.</p>
              <div className="grid gap-4 sm:grid-cols-3">
                {num("panelRatePerWatt", "Panel rate", "₹/Wp")}
                {num("marginPct", "Company margin", "%", "Added on cost before GST. Use 0 for a passthrough quote")}
              </div>
            </div>
            <div>
              <div className="label">Installation & balance-of-system rates</div>
              <p className="mb-2 text-xs text-slate-500">Per-kW build costs, each priced independently and summed into the quoted total and the itemised bill of materials on every proposal.</p>
              <div className="grid gap-4 sm:grid-cols-3">
                {bomNum("mountingPerKw", "Mounting structure", "/kW")}
                {bomNum("dcdbPerKw", "DCDB", "/kW")}
                {bomNum("acdbPerKw", "ACDB", "/kW")}
                {bomNum("dcCablePerKw", "DC cable", "/kW")}
                {bomNum("acCablePerKw", "AC copper cable", "/kW")}
                {bomNum("miscPerKw", "Miscellaneous hardware", "/kW")}
                {bomNum("installationPerKw", "Installation & commissioning", "/kW")}
                {bomNum("transportPerKw", "Transport & logistics", "/kW")}
                {bomNum("netMeteringPerKw", "Net-metering & documentation", "/kW")}
                {bomNum("lightningArrestorEach", "Lightning arrestor", "each")}
                {bomNum("earthingKitEach", "Earthing kit", "each")}
              </div>
            </div>
            <div>
              <div className="label">On-grid inverter prices by size</div>
              <p className="mb-2 text-xs text-slate-500">Set once here, not re-entered per quote. Looked up by the inverter size sizing picks for the system: the next size up if there's no exact match, or extrapolated beyond the largest entry.</p>
              <div className="grid gap-6 sm:grid-cols-2">
                {(["singlePhase", "threePhase"] as const).map((phaseKey) => (
                  <div key={phaseKey}>
                    <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{phaseKey === "singlePhase" ? "Single phase" : "Three phase"}</div>
                    <div className="space-y-2">
                      {s.inverterPrices[phaseKey].map((row, i) => (
                        <div key={i} className="flex items-center gap-2 text-sm">
                          <div className="w-24">
                            <NumberInput
                              suffix="kW"
                              value={row.kw}
                              onChange={(v) =>
                                setS((x) => ({ ...x, inverterPrices: { ...x.inverterPrices, [phaseKey]: x.inverterPrices[phaseKey].map((r, j) => (j === i ? { ...r, kw: v ?? 1 } : r)) } }))
                              }
                            />
                          </div>
                          <div className="w-32">
                            <NumberInput
                              prefix="₹"
                              value={row.price}
                              onChange={(v) =>
                                setS((x) => ({ ...x, inverterPrices: { ...x.inverterPrices, [phaseKey]: x.inverterPrices[phaseKey].map((r, j) => (j === i ? { ...r, price: v ?? 0 } : r)) } }))
                              }
                            />
                          </div>
                          <button
                            onClick={() => setS((x) => ({ ...x, inverterPrices: { ...x.inverterPrices, [phaseKey]: x.inverterPrices[phaseKey].filter((_, j) => j !== i) } }))}
                            className="text-slate-400 hover:text-rose-600"
                            aria-label="Remove size"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                      <Button size="xs" onClick={() => setS((x) => ({ ...x, inverterPrices: { ...x.inverterPrices, [phaseKey]: [...x.inverterPrices[phaseKey], { kw: 10, price: 0 }] } }))}>
                        <Plus className="h-3 w-3" /> Add kW size & price
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="grid gap-4 rounded-xl bg-sky-50/60 p-4 sm:grid-cols-3">
              {num("loanRatePct", "Default loan rate", "% p.a.")}
              {num("loanTenureMonths", "Default tenure", "months")}
              {num("loanDownPaymentPct", "Down payment", "%")}
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Panel brands (comma separated)" className="sm:col-span-3">
                <input className="input" value={s.panelBrands.join(", ")} onChange={(e) => setS((x) => ({ ...x, panelBrands: e.target.value.split(",").map((b) => b.trim()).filter(Boolean) }))} />
              </Field>
              <Field label="Inverter brands (comma separated)" className="sm:col-span-3">
                <input className="input" value={s.inverterBrands.join(", ")} onChange={(e) => setS((x) => ({ ...x, inverterBrands: e.target.value.split(",").map((b) => b.trim()).filter(Boolean) }))} />
              </Field>
              <Field label="Default panel brand">
                <select className="input" value={s.defaultPanelBrand} onChange={(e) => setS((x) => ({ ...x, defaultPanelBrand: e.target.value }))}>
                  {s.panelBrands.map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
              </Field>
              {num("defaultPanelWattage", "Default panel wattage", "Wp")}
              <Field label="Default inverter brand">
                <select className="input" value={s.defaultInverterBrand} onChange={(e) => setS((x) => ({ ...x, defaultInverterBrand: e.target.value }))}>
                  {s.inverterBrands.map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
              </Field>
            </div>
          </div>
        </>
      )}
      {section === "qualification" && (
        <>
          <CardHeader title="Qualification & scoring" subtitle="Basic qualification thresholds and Hot/Warm/Cold cut-offs" />
          <div className="grid gap-4 p-5 sm:grid-cols-2">
            {num("minMonthlyBillResidential", "Min. monthly bill (residential)", "₹")}
            {num("minMonthlyBillCommercial", "Min. monthly bill (commercial/industrial)", "₹")}
            <Field label="Require property ownership (residential)">
              <YesNo value={s.requireOwnership} onChange={(v) => setS((x) => ({ ...x, requireOwnership: v ?? true }))} />
            </Field>
            <Field label="Lead routing">
              <select className="input" value={s.autoAssign} onChange={(e) => setS((x) => ({ ...x, autoAssign: e.target.value as OrgSettings["autoAssign"] }))}>
                <option value="ROUND_ROBIN">Round-robin (tele-callers first)</option>
                <option value="LEAST_LOADED">Least open leads</option>
                <option value="NONE">Manual assignment</option>
              </select>
            </Field>
            {num("hotScore", "Hot when score ≥", "/100")}
            {num("warmScore", "Warm when score ≥", "/100")}
            <p className="text-xs text-slate-500 sm:col-span-2">
              Score = timeline (0–30) + site-visit readiness (0–20) + finance readiness (0–20) + bill size (0–15) + decision-maker (8) + recent engagement (0–7) − objection penalty. Failing basic qualification caps the score at 15.
            </p>
          </div>
        </>
      )}
      {section === "field" && (
        <>
          <CardHeader title="GPS & time validation" subtitle="How strictly visits and quotations are verified" />
          <div className="grid gap-4 p-5 sm:grid-cols-2">
            {num("geofenceRadiusM", "Geofence radius around site", "m", "100–300 m works for most urban sites")}
            {num("maxGpsAccuracyM", "Max allowed GPS error", "m")}
            {num("maxClockDriftMin", "Max device-clock drift", "min", "Detects back-dated or manipulated phones")}
            {num("maxTravelSpeedKmph", "Max plausible travel speed", "km/h", "Detects mock-location apps")}
            {num("appointmentWindowBeforeMin", "Slot window before start", "min")}
            {num("appointmentWindowAfterMin", "Slot window after end", "min")}
            <Field label="Require a booked appointment for field quotations" className="sm:col-span-2">
              <YesNo value={s.requireAppointmentForQuote} onChange={(v) => setS((x) => ({ ...x, requireAppointmentForQuote: v ?? false }))} />
            </Field>
          </div>
        </>
      )}
      {section === "schedule" && (
        <>
          <CardHeader title="Scheduling" subtitle="Working hours used for appointment slots" />
          <div className="grid gap-4 p-5 sm:grid-cols-3">
            <Field label="Day starts">
              <input type="time" className="input" value={s.workdayStart} onChange={(e) => setS((x) => ({ ...x, workdayStart: e.target.value }))} />
            </Field>
            <Field label="Day ends">
              <input type="time" className="input" value={s.workdayEnd} onChange={(e) => setS((x) => ({ ...x, workdayEnd: e.target.value }))} />
            </Field>
            {num("slotMinutes", "Slot length", "min")}
            <Field label="Working days" className="sm:col-span-3">
              <div className="flex flex-wrap gap-1.5">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => (
                  <button
                    type="button"
                    key={d}
                    onClick={() => setS((x) => ({ ...x, workdays: x.workdays.includes(i) ? x.workdays.filter((w) => w !== i) : [...x.workdays, i].sort() }))}
                    className={clsx("rounded-lg border px-3 py-1.5 text-xs font-medium", s.workdays.includes(i) ? "border-sun-500 bg-sun-50 text-sun-800" : "border-slate-200 text-slate-500")}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Timezone">
              <input className="input" value={s.timezone} onChange={(e) => setS((x) => ({ ...x, timezone: e.target.value }))} />
            </Field>
          </div>
        </>
      )}
      <div className="flex justify-end border-t border-slate-100 px-5 py-3">
        <Button variant="primary" loading={busy} onClick={() => save({ settings: s })}>
          Save changes
        </Button>
      </div>
    </Card>
  );
}

/* ── Project workflow responsibilities ──────────────────────────────── */

type WorkflowStep = OrgSettings["projectWorkflow"][number];

export function WorkflowPanel({ settings, team }: { settings: OrgSettings; team: { id: string; name: string; role: string }[] }) {
  const [rows, setRows] = useState<WorkflowStep[]>(() =>
    PROJECT_STAGES.map((s) => settings.projectWorkflow.find((w) => w.stage === s.key) ?? { stage: s.key, primaryUserId: null, coordinatorUserId: null, taskTitle: "", dueInDays: 3 }),
  );
  const { save, busy } = useSaver();
  const update = (i: number, patch: Partial<WorkflowStep>) => setRows((r) => r.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));
  const nameOf = (id: string | null) => (id ? team.find((u) => u.id === id)?.name : null);

  return (
    <Card>
      <CardHeader
        title="Project workflow responsibilities"
        subtitle="When a project reaches a stage, the primary responsible person automatically gets a task. Only Owner/Admin can change this."
      />
      <div className="divide-y divide-slate-100">
        {PROJECT_STAGES.map((s, i) => {
          const row = rows[i];
          return (
            <div key={s.key} className="grid gap-3 p-5 sm:grid-cols-[170px_1fr] sm:items-start">
              <div>
                <div className="text-sm font-semibold text-slate-800">{s.label}</div>
                <div className="text-[11px] text-slate-400">{s.hint}</div>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Primary responsible">
                  <select className="input" value={row.primaryUserId ?? ""} onChange={(e) => update(i, { primaryUserId: e.target.value || null })}>
                    <option value="">Unassigned</option>
                    {team.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} · {ROLE_LABEL[u.role as keyof typeof ROLE_LABEL] ?? u.role}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Coordinator (optional)">
                  <select className="input" value={row.coordinatorUserId ?? ""} onChange={(e) => update(i, { coordinatorUserId: e.target.value || null })}>
                    <option value="">None</option>
                    {team.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} · {ROLE_LABEL[u.role as keyof typeof ROLE_LABEL] ?? u.role}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Task title" className="lg:col-span-1">
                  <input className="input" value={row.taskTitle} onChange={(e) => update(i, { taskTitle: e.target.value })} placeholder={s.hint} />
                </Field>
                <Field label="Due in (days)">
                  <NumberInput value={row.dueInDays} onChange={(v) => update(i, { dueInDays: v ?? 3 })} />
                </Field>
              </div>
              {(row.primaryUserId || row.coordinatorUserId) && (
                <div className="text-[11px] text-slate-400 sm:col-start-2">
                  {row.primaryUserId && <>Primary: {nameOf(row.primaryUserId)}</>}
                  {row.coordinatorUserId && <> · Coordinating: {nameOf(row.coordinatorUserId)}</>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex justify-end border-t border-slate-100 px-5 py-3">
        <Button variant="primary" loading={busy} onClick={() => save({ settings: { projectWorkflow: rows } }, "Workflow responsibilities saved")}>
          Save workflow
        </Button>
      </div>
    </Card>
  );
}

/* ── Team ────────────────────────────────────────────────────────────── */

export interface TeamUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  active: boolean;
  territory: string | null;
  avatarColor: string;
  googleEmail: string | null;
  lastLoginAt: string | null;
  /** Personal module override; null = their role's modules. */
  modules: string[] | null;
  customRoleId: string | null;
}

export interface TeamRole {
  id: string;
  name: string;
  baseRole: string;
  modules: string[];
  userCount: number;
}

const BASE_ROLE_HELP: Record<string, string> = {
  ADMIN: "Sees everything and can change settings",
  SALES_MANAGER: "Sees all leads, approves quotations, assigns work",
  TELECALLER: "Sees all leads, calls and books visits",
  FIELD_SALES: "Sees only their own leads, visits and quotes",
  INSTALLER: "Sees only the installations given to them",
};

/** Tick-box grid of modules. `value` null means "follow the defaults" (built-in or company role). */
function ModuleAccess({ defaults, defaultsLabel, value, onChange, allowReset = true }: { defaults: string[]; defaultsLabel: string; value: string[] | null; onChange: (v: string[] | null) => void; allowReset?: boolean }) {
  const current = value ?? defaults;
  const toggle = (k: string) => onChange(current.includes(k) ? current.filter((x) => x !== k) : [...current, k]);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs text-slate-500">{value === null ? `Using the ${defaultsLabel} defaults` : "Custom access"}</span>
        <div className="flex gap-2 text-xs">
          <button type="button" onClick={() => onChange(MODULES.map((m) => m.key))} className="font-medium text-sun-700 hover:underline">Select all</button>
          {allowReset && value !== null && <button type="button" onClick={() => onChange(null)} className="font-medium text-slate-500 hover:underline">Reset to role defaults</button>}
        </div>
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {MODULES.map((m) => (
          <label key={m.key} className={clsx("flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2", current.includes(m.key) ? "border-sun-300 bg-sun-50/60" : "border-slate-200")}>
            <input type="checkbox" className="mt-0.5" checked={current.includes(m.key)} onChange={() => toggle(m.key)} />
            <span>
              <span className="block text-sm font-medium text-slate-800">{m.label}</span>
              <span className="block text-[11px] text-slate-500">{m.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-slate-400">Profile and Help are always available. Whether someone sees every lead or only their own follows the role it&apos;s based on.</p>
    </div>
  );
}

/** Role picker value: a built-in role key, or "custom:<id>" for a company-defined role. */
function RoleSelect({ value, roles, onChange, className }: { value: string; roles: TeamRole[]; onChange: (v: string) => void; className?: string }) {
  return (
    <select className={className ?? "input"} value={value} onChange={(e) => onChange(e.target.value)}>
      <optgroup label="Built-in roles">
        {ROLES.filter((r) => r !== "OWNER").map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
      </optgroup>
      {roles.length > 0 && (
        <optgroup label="Your roles">
          {roles.map((r) => <option key={r.id} value={`custom:${r.id}`}>{r.name}</option>)}
        </optgroup>
      )}
    </select>
  );
}

export function TeamPanel({ users, me, roles }: { users: TeamUser[]; me: string; roles: TeamRole[] }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: "", email: "", phone: "", role: "FIELD_SALES", territory: "", password: "" });
  const [newModules, setNewModules] = useState<string[] | null>(null);
  const [editing, setEditing] = useState<TeamUser | null>(null);
  const [editModules, setEditModules] = useState<string[] | null>(null);
  const [roleEdit, setRoleEdit] = useState<{ id: string | null; name: string; baseRole: string; modules: string[] } | null>(null);
  const { save, busy } = useSaver();
  const roleById = (id: string | null) => roles.find((r) => r.id === id) ?? null;
  // Defaults a person gets without a personal override: their company role's modules, else the built-in role's.
  const defaultsFor = (role: string, customRoleId: string | null) => {
    const cr = roleById(customRoleId);
    return cr ? { list: cr.modules, label: cr.name } : { list: defaultModules(role as RoleName), label: ROLE_LABEL[role as keyof typeof ROLE_LABEL] ?? role };
  };
  const newSel = f.role.startsWith("custom:") ? roleById(f.role.slice(7)) : null;
  const newDefaults = newSel ? { list: newSel.modules, label: newSel.name } : defaultsFor(f.role, null);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Team" subtitle={`${users.filter((u) => u.active).length} active users`} action={<Button size="sm" variant="primary" onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> Add user</Button>} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="table-head">
              <tr>
                <th className="px-5 py-2">User</th>
                <th className="px-3 py-2">Role</th>
                <th className="px-3 py-2">Modules</th>
                <th className="px-3 py-2">Territory</th>
                <th className="px-3 py-2">Google Calendar</th>
                <th className="px-3 py-2">Last login</th>
                <th className="px-5 py-2 text-right">Access</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => {
                const d = defaultsFor(u.role, u.customRoleId);
                return (
                  <tr key={u.id} className={clsx(!u.active && "opacity-50")}>
                    <td className="px-5 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={u.name} color={u.avatarColor} size={28} />
                        <div>
                          <div className="font-medium">{u.name}</div>
                          <div className="text-xs text-slate-500">{u.email}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      {u.role === "OWNER" || u.id === me ? (
                        <Badge tone="violet">{roleById(u.customRoleId)?.name ?? ROLE_LABEL[u.role as keyof typeof ROLE_LABEL]}</Badge>
                      ) : (
                        <RoleSelect
                          className="input h-8 w-auto py-0 text-xs"
                          value={u.customRoleId && roleById(u.customRoleId) ? `custom:${u.customRoleId}` : u.role}
                          roles={roles}
                          onChange={(v) => save(v.startsWith("custom:") ? { customRoleId: v.slice(7) } : { role: v }, "Role updated", `/api/users/${u.id}`)}
                        />
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-xs">
                      {u.role === "OWNER" ? (
                        <span className="text-slate-500">All modules</span>
                      ) : (
                        <button type="button" onClick={() => { setEditing(u); setEditModules(u.modules); }} className="rounded-md border border-slate-200 px-2 py-1 font-medium text-slate-700 hover:border-sun-400 hover:bg-sun-50">
                          {u.modules ? `Custom · ${u.modules.length}` : `Role default · ${d.list.length}`} <span className="text-sun-700">Edit</span>
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600">{u.territory ?? "-"}</td>
                    <td className="px-3 py-2.5 text-xs">{u.googleEmail ? <span className="text-emerald-700">✓ {u.googleEmail}</span> : <span className="text-slate-400">Not connected</span>}</td>
                    <td className="px-3 py-2.5 text-xs text-slate-500">{u.lastLoginAt ? <TimeAgo date={u.lastLoginAt} /> : "Never"}</td>
                    <td className="px-5 py-2.5 text-right">
                      {u.role !== "OWNER" && u.id !== me && (
                        <Button size="xs" variant={u.active ? "ghost" : "secondary"} onClick={() => save({ active: !u.active }, u.active ? "User deactivated. Their open leads went back to the pool" : "User re-activated", `/api/users/${u.id}`)}>
                          {u.active ? "Deactivate" : "Activate"}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Roles"
          subtitle="Create roles that match how your company works, like Site Engineer or Senior Telecaller."
          action={<Button size="sm" onClick={() => setRoleEdit({ id: null, name: "", baseRole: "FIELD_SALES", modules: defaultModules("FIELD_SALES") })}><Plus className="h-4 w-4" /> Create role</Button>}
        />
        {roles.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-slate-500">No company roles yet. Everyone uses the built-in roles (Admin, Sales Manager, Tele-caller, Field Sales, Installer).</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="table-head">
              <tr><th className="px-5 py-2">Role</th><th className="px-3 py-2">Works like</th><th className="px-3 py-2">Modules</th><th className="px-3 py-2">People</th><th className="px-5 py-2" /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {roles.map((r) => (
                <tr key={r.id}>
                  <td className="px-5 py-2.5 font-medium">{r.name}</td>
                  <td className="px-3 py-2.5 text-xs text-slate-600">{ROLE_LABEL[r.baseRole as keyof typeof ROLE_LABEL]}</td>
                  <td className="px-3 py-2.5 text-xs text-slate-600">{r.modules.length} of {MODULES.length}</td>
                  <td className="px-3 py-2.5 text-xs text-slate-600">{r.userCount}</td>
                  <td className="px-5 py-2.5 text-right">
                    <Button size="xs" variant="ghost" onClick={() => setRoleEdit({ id: r.id, name: r.name, baseRole: r.baseRole, modules: r.modules })}>Edit</Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-rose-600"
                      onClick={() => confirm(`Delete the role "${r.name}"? ${r.userCount ? `${r.userCount} people will go back to the built-in ${ROLE_LABEL[r.baseRole as keyof typeof ROLE_LABEL]} role.` : ""}`) && save(undefined, "Role deleted", `/api/roles/${r.id}`, "DELETE")}
                    >
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Add team member"
        subtitle="Share the email and temporary password with them. They can change it in their profile."
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={async () => {
                const roleBody = newSel ? { role: newSel.baseRole, customRoleId: newSel.id } : { role: f.role };
                if (await save({ ...f, ...roleBody, phone: f.phone || undefined, territory: f.territory || undefined, modules: newModules }, "User added", "/api/users", "POST")) {
                  setOpen(false);
                  setF({ name: "", email: "", phone: "", role: "FIELD_SALES", territory: "", password: "" });
                  setNewModules(null);
                }
              }}
            >
              Add user
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name">
            <input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field label="Email">
            <input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </Field>
          <Field label="Mobile">
            <input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
          </Field>
          <Field label="Role">
            <RoleSelect value={f.role} roles={roles} onChange={(v) => { setF({ ...f, role: v }); setNewModules(null); }} />
          </Field>
          <Field label="Territory">
            <input className="input" value={f.territory} onChange={(e) => setF({ ...f, territory: e.target.value })} placeholder="e.g. South Chennai" />
          </Field>
          <Field label="Temporary password" hint="8+ characters">
            <input className="input" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
          </Field>
        </div>
        <div className="mt-4 border-t border-slate-100 pt-4">
          <div className="mb-2 text-sm font-semibold text-slate-800">Module access</div>
          <ModuleAccess defaults={newDefaults.list} defaultsLabel={newDefaults.label} value={newModules} onChange={setNewModules} />
        </div>
      </Modal>

      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        size="lg"
        title={editing ? `Module access · ${editing.name}` : ""}
        subtitle="Tick the modules this person can open. Changes apply on their next page load."
        footer={
          <>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={async () => {
                if (editing && (await save({ modules: editModules }, "Access updated", `/api/users/${editing.id}`))) setEditing(null);
              }}
            >
              Save access
            </Button>
          </>
        }
      >
        {editing && (() => {
          const d = defaultsFor(editing.role, editing.customRoleId);
          return <ModuleAccess defaults={d.list} defaultsLabel={d.label} value={editModules} onChange={setEditModules} />;
        })()}
      </Modal>

      <Modal
        open={!!roleEdit}
        onClose={() => setRoleEdit(null)}
        size="lg"
        title={roleEdit?.id ? `Edit role · ${roleEdit.name}` : "Create role"}
        subtitle="Everyone with this role gets these modules. Changes apply on their next page load."
        footer={
          <>
            <Button onClick={() => setRoleEdit(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={async () => {
                if (!roleEdit) return;
                const body = { name: roleEdit.name, baseRole: roleEdit.baseRole, modules: roleEdit.modules };
                const ok = roleEdit.id ? await save(body, "Role saved", `/api/roles/${roleEdit.id}`, "PATCH") : await save(body, "Role created", "/api/roles", "POST");
                if (ok) setRoleEdit(null);
              }}
            >
              {roleEdit?.id ? "Save role" : "Create role"}
            </Button>
          </>
        }
      >
        {roleEdit && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Role name">
                <input className="input" value={roleEdit.name} onChange={(e) => setRoleEdit({ ...roleEdit, name: e.target.value })} placeholder="e.g. Site Engineer" />
              </Field>
              <Field label="Works like" hint={BASE_ROLE_HELP[roleEdit.baseRole]}>
                <select className="input" value={roleEdit.baseRole} onChange={(e) => setRoleEdit({ ...roleEdit, baseRole: e.target.value })}>
                  {ROLES.filter((r) => r !== "OWNER").map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                </select>
              </Field>
            </div>
            <div className="border-t border-slate-100 pt-4">
              <div className="mb-2 text-sm font-semibold text-slate-800">Modules for this role</div>
              <ModuleAccess
                defaults={roleEdit.modules}
                defaultsLabel={roleEdit.name || "new role"}
                value={roleEdit.modules}
                allowReset={false}
                onChange={(v) => setRoleEdit({ ...roleEdit, modules: v ?? [] })}
              />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

/* ── Integrations ────────────────────────────────────────────────────── */

export function IntegrationsPanel({
  appUrl,
  apiKey,
  orgSlug,
  whatsapp,
  ai,
  googleOAuth,
  googleEmail,
  googleStatus,
  wasiConfigured,
  whatsappResult,
  facebookLeads,
}: {
  appUrl: string;
  apiKey: string;
  orgSlug: string;
  whatsapp: WhatsAppView;
  facebookLeads: FacebookLeadsState;
  ai: boolean;
  googleOAuth: boolean;
  googleEmail: string | null;
  googleStatus?: string;
  wasiConfigured: boolean;
  whatsappResult?: string;
}) {
  const toast = useToast();
  const { save } = useSaver();
  const copy = (t: string) => navigator.clipboard.writeText(t).then(() => toast.success("Copied"));
  const status = (ok: boolean, on = "Connected", off = "Not connected") => (
    <Badge tone={ok ? "green" : "slate"}>
      {ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
      {ok ? on : off}
    </Badge>
  );
  const curl = `curl -X POST ${appUrl}/api/public/leads \\\n  -H "x-api-key: ${apiKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"name":"Ravi Kumar","phone":"9876543210","city":"Chennai","monthlyBill":3200,"ownsProperty":true,"source":"FACEBOOK","campaign":"Diwali"}'`;

  return (
    <div className="space-y-4">
      {googleStatus && (
        <div className={clsx("rounded-xl px-4 py-3 text-sm", googleStatus === "connected" ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800")}>
          Google Calendar: {humanize(googleStatus)}
        </div>
      )}
      <WhatsAppCard whatsapp={whatsapp} configured={wasiConfigured} result={whatsappResult} />

      <FacebookLeadsCard leads={facebookLeads} />

      <Card>
        <CardHeader title="Google Calendar" subtitle="Each salesperson connects their own calendar from their profile" icon={<CalendarDays className="h-4 w-4" />} action={status(googleOAuth, "OAuth configured", "Not configured")} />
        <div className="space-y-3 p-5 text-sm text-slate-600">
          {googleOAuth ? (
            <>
              <p>Appointments are created on the assigned salesperson&apos;s calendar with the customer invited, and free/busy is used for slot suggestions.</p>
              <ConnectGoogle email={googleEmail} />
            </>
          ) : (
            <p className="text-xs">
              Set <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> (OAuth web client) with redirect URI <code>{appUrl}/api/integrations/google/callback</code>. See docs/INTEGRATIONS.md.
            </p>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader title="Claude AI" subtitle="Lead coaching, EB-bill reading, reply drafting and daily brief" icon={<Sparkles className="h-4 w-4" />} action={status(ai, "Active", "Rule-based mode")} />
        <p className="p-5 text-xs text-slate-600">{ai ? "AI features are active." : "Set ANTHROPIC_API_KEY on the server to enable AI. Every feature has a rule-based fallback, so the CRM works fully without it."}</p>
      </Card>

      <Card>
        <CardHeader title="Lead capture API & website form" subtitle="IndiaMART, JustDial, Zapier/Make, your website" icon={<KeyRound className="h-4 w-4" />} />
        <div className="space-y-4 p-5">
          <Field label="API key">
            <div className="flex gap-2">
              <input className="input font-mono text-xs" readOnly value={apiKey} />
              <Button onClick={() => copy(apiKey)}>
                <Copy className="h-4 w-4" />
              </Button>
              <Button onClick={() => confirm("Rotate the API key? Existing integrations will stop until updated.") && save({ rotateApiKey: true }, "API key rotated")}>
                <RefreshCw className="h-4 w-4" />
              </Button>
            </div>
          </Field>
          <div>
            <div className="label">Example request</div>
            <pre className="overflow-x-auto rounded-lg bg-ink-950 p-3 text-[11px] leading-relaxed text-slate-200">{curl}</pre>
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-sun-50 p-3 text-xs text-slate-700">
            <Globe className="h-4 w-4 text-sun-600" /> Hosted landing page with instant solar estimate:
            <a href={`/p/${orgSlug}`} target="_blank" rel="noreferrer" className="font-mono font-medium text-sun-700 hover:underline">
              {appUrl}/p/{orgSlug}
            </a>
            <Button size="xs" onClick={() => copy(`${appUrl}/p/${orgSlug}`)}>
              <Copy className="h-3 w-3" />
            </Button>
          </div>
          <div className="flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
            <Clock className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Scheduled automations (reminders, re-engagement, quote expiry) run when your scheduler calls <code>POST {appUrl}/api/cron/run</code> with <code>Authorization: Bearer $CRON_SECRET</code> every 5–15 minutes.
            </span>
          </div>
        </div>
      </Card>
    </div>
  );
}

export interface FacebookLeadsState {
  connected: boolean; // Wasi account connected (the same one as WhatsApp)
  syncedAt: string | null;
  imported: number;
  skipped: { at: string; error: string }[];
  pages: { pageId: string; platform: string | null; leads: number; lastAt: string; forms: string[] }[];
  unknownPage: number; // submissions that didn't say which Page
}

const WASI_APP_URL = "https://wasi.sirahagents.com/app";
const WA_RESULT: Record<string, string> = {
  connected: "WhatsApp is connected.",
  invalid_state: "That connection link expired or was already used. Click Connect WhatsApp again.",
  denied: "WhatsApp was not connected.",
  expired_code: "The connection took too long. Click Connect WhatsApp again.",
  config: "WhatsApp connection isn't set up correctly on this server. Please contact support.",
  unavailable: "The WhatsApp service could not be reached. Try again in a few minutes.",
};

function WhatsAppCard({ whatsapp, configured, result }: { whatsapp: WhatsAppView; configured: boolean; result?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [connecting, setConnecting] = useState<null | (() => void)>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [paying, setPaying] = useState(false);
  const w = whatsapp.wasi;

  async function payNow() {
    setPaying(true);
    try {
      await openWasiLink("pay", () => {
        api("/api/whatsapp/status")
          .catch(() => {})
          .finally(() => router.refresh());
      });
    } catch (e) {
      toast.error("Pay now", e instanceof Error ? e.message : undefined);
    } finally {
      setPaying(false);
    }
  }

  // Ask Wasi for the current number name, quality and status (a cancelled key or unpaid plan shows here).
  useEffect(() => {
    if (!w) return;
    let live = true;
    api<WhatsAppView>("/api/whatsapp/status")
      .then((v) => live && JSON.stringify(v.wasi) !== JSON.stringify(w) && router.refresh())
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Wasi's signup page cuts window.opener (Meta needs that), so the popup usually can't tell this tab it finished,
  // and popup.closed can't be trusted either. This tab therefore watches the connection itself: every 3 s and on
  // focus, for up to 10 minutes. A postMessage from the callback, when the browser allows it, finishes sooner.
  function connect() {
    const baseline = w?.connectedAt ?? null;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      clearInterval(timer);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("focus", check);
      setConnecting(null);
    };
    const finish = (ok: boolean, message: string) => {
      stop();
      (ok ? toast.success : toast.error)(message);
      router.refresh();
    };
    const check = () =>
      api<WhatsAppView>("/api/whatsapp/status")
        .then((v) => v.wasi && v.wasi.connectedAt !== baseline && finish(true, "WhatsApp is connected."))
        .catch(() => {});
    const onMessage = (e: MessageEvent) => {
      if (e.origin === window.location.origin && e.data?.type === "wasi-connect") finish(Boolean(e.data.ok), String(e.data.message ?? ""));
    };
    setConnecting(() => stop);
    api<{ url: string }>("/api/whatsapp/connect", { method: "POST" })
      .then(({ url }) => {
        if (!window.open(url, "wasi-connect", "width=520,height=760")) {
          window.location.href = url; // popup blocked: do it in this tab, the callback returns to Settings
          return;
        }
        window.addEventListener("message", onMessage);
        window.addEventListener("focus", check);
        const started = Date.now();
        timer = setInterval(() => (Date.now() - started > 10 * 60_000 ? stop() : check()), 3000);
      })
      .catch((e) => {
        stop();
        toast.error("Could not start the connection", e instanceof Error ? e.message : undefined);
      });
  }

  async function disconnectWhatsApp() {
    if (!confirm("Disconnect WhatsApp? Zeedra will stop sending and receiving WhatsApp messages.")) return;
    setDisconnecting(true);
    try {
      const r = await api<{ revoked: boolean }>("/api/whatsapp/disconnect", { method: "POST" });
      if (r.revoked) toast.success("WhatsApp disconnected");
      else toast.error("Disconnected in Zeedra", "The WhatsApp service couldn't be reached. To end it fully, also disconnect Zeedra in your WhatsApp service account.");
      router.refresh();
    } catch (e) {
      toast.error("Could not disconnect", e instanceof Error ? e.message : undefined);
    } finally {
      setDisconnecting(false);
    }
  }

  const connectButton = (label: string) => (
    <Button variant="primary" loading={Boolean(connecting)} disabled={!configured} onClick={connect}>
      {label}
    </Button>
  );

  return (
    <Card>
      <CardHeader
        title="WhatsApp"
        subtitle="Automated and manual WhatsApp from your business number"
        icon={<MessageCircle className="h-4 w-4" />}
        action={
          <Badge tone={whatsapp.connected ? "green" : w ? "amber" : "slate"}>
            {whatsapp.connected ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
            {whatsapp.connected ? "Connected" : w ? humanize(w.status) : "Not connected"}
          </Badge>
        }
      />
      <div className="space-y-4 p-5 text-sm">
        {result && WA_RESULT[result] && (
          <div role="status" className={clsx("rounded-xl px-4 py-3", result === "connected" ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800")}>
            {WA_RESULT[result]}
          </div>
        )}
        {connecting && (
          <p role="status" className="rounded-lg bg-sky-50 px-4 py-3 text-sky-800">
            Finish connecting in the WhatsApp window. This page updates by itself.{" "}
            <button type="button" className="font-medium underline" onClick={connecting}>
              Stop waiting
            </button>
          </p>
        )}
        {w ? (
          <>
            <dl className="grid gap-3 sm:grid-cols-3">
              <div>
                <dt className="text-xs text-slate-500">Number</dt>
                <dd className="font-medium">{w.phoneNumber ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Business name on WhatsApp</dt>
                <dd className="font-medium">{w.displayName ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Quality rating</dt>
                <dd className="font-medium">{w.qualityRating ? humanize(w.qualityRating) : "—"}</dd>
              </div>
            </dl>
            {w.status === "reconnect_needed" && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-amber-50 p-3 text-amber-800">
                <span>This WhatsApp connection was cancelled. Messages will fail until you reconnect.</span>
                {connectButton("Reconnect WhatsApp")}
              </div>
            )}
            {w.notice && (
              <div className="rounded-lg bg-slate-50 p-3 text-slate-700">
                Latest notice from WhatsApp about your account: <b>{humanize(w.notice.event)}</b>
                {w.notice.at && <> (<TimeAgo date={w.notice.at} />)</>}.{" "}
                <a className="font-medium underline" href={WASI_APP_URL} target="_blank" rel="noopener noreferrer">
                  See details
                </a>
              </div>
            )}
            {w.planNotice && (
              <div className={`rounded-lg p-3 ${w.planNotice.tone === "expired" ? "bg-rose-50 text-rose-800" : "bg-amber-50 text-amber-800"}`}>
                {w.planNotice.text}{" "}
                <button type="button" className="font-medium underline disabled:opacity-60" onClick={payNow} disabled={paying}>
                  {paying ? "Opening…" : "Pay now"}
                </button>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-slate-500">Messages, replies and delivery ticks flow automatically. No token or webhook setup is needed.</p>
              <Button
                variant="danger"
                size="sm"
                loading={disconnecting}
                onClick={disconnectWhatsApp}
              >
                Disconnect
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-slate-600">Connect your business number in a few clicks. You'll confirm it with Facebook in a small window, then come straight back here.</p>
              {connectButton("Connect WhatsApp")}
            </div>
            {!configured && <p className="text-xs text-amber-700">WhatsApp connection isn't configured on this server yet. Ask your administrator.</p>}
          </>
        )}
      </div>
    </Card>
  );
}

/** Facebook & Instagram lead forms: Pages are connected through a one-time Wasi link; leads arrive by webhook and scheduled catch-up. */
const LEAD_IMPORT_ERROR: Record<string, string> = {
  reconnect_needed: "Wasi no longer accepts this connection. Reconnect WhatsApp above.",
  payment_needed: "Your WhatsApp plan needs payment. Use Pay now in the WhatsApp card above.",
  not_enabled: "Lead forms aren't switched on for your Wasi account yet.",
  unavailable: "Wasi could not be reached. Try again in a few minutes.",
};

export function FacebookLeadsCard({ leads }: { leads: FacebookLeadsState }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState(false);

  async function connectPages() {
    setConnecting(true);
    try {
      await openWasiLink("facebook_pages", importNow);
    } catch (e) {
      toast.error("Connect Facebook Pages", e instanceof Error ? e.message : undefined);
    } finally {
      setConnecting(false);
    }
  }

  async function importNow() {
    setBusy(true);
    try {
      const r = await api<{ fetched: number; created: number; skipped: number; error: string | null }>("/api/integrations/facebook-leads", { body: {} });
      if (r.error) toast.error("Facebook leads", `${r.created} new imported. ${LEAD_IMPORT_ERROR[r.error] ?? ""}`);
      else toast.success("Facebook leads imported", `${r.created} new of ${r.fetched} checked${r.skipped ? `, ${r.skipped} not imported` : ""}.`);
      router.refresh();
    } catch (e) {
      toast.error("Facebook leads", e instanceof Error ? e.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader title="Facebook & Instagram leads" subtitle="Every lead-form submission becomes a lead, assigned and followed up automatically" icon={<Globe className="h-4 w-4" />} />
      <div className="space-y-4 p-5">
        <p className="text-xs leading-relaxed text-slate-600">
          Connect the Facebook Pages whose lead forms should come here. They use the same account as WhatsApp. New submissions arrive instantly; anything missed is imported by the scheduler.
        </p>
        <p className="text-xs leading-relaxed text-slate-600">
          When Facebook opens, log in to Facebook as a full admin of the Page and allow every permission Facebook asks for. Then come back to this tab: recent leads are imported straight away.
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
          <span>
            <b>{leads.imported}</b> leads imported
          </span>
          <span>Last import: {leads.syncedAt ? <TimeAgo date={leads.syncedAt} /> : "never"}</span>
        </div>
        <div className="text-xs text-slate-700">
          <b>Pages sending leads</b>
          {leads.pages.length === 0 ? (
            <p className="mt-1 text-slate-500">No Page has sent a lead yet. A Page you connect in Wasi appears here after its first submission.</p>
          ) : (
            <ul className="mt-1 divide-y divide-slate-100">
              {leads.pages.map((p) => (
                <li key={`${p.pageId}-${p.platform}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                  <Badge tone={p.platform === "ig" ? "violet" : "blue"}>{p.platform === "ig" ? "Instagram" : "Facebook"}</Badge>
                  {/^\d+$/.test(p.pageId) ? (
                    <a href={`https://www.facebook.com/${p.pageId}`} target="_blank" rel="noopener noreferrer" className="font-medium text-sun-700 hover:underline">
                      Page {p.pageId}
                    </a>
                  ) : (
                    <span className="font-medium">Page {p.pageId}</span>
                  )}
                  {p.forms.length > 0 && <span className="text-slate-500">{p.forms.join(", ")}</span>}
                  <span className="ml-auto text-slate-500">
                    {p.leads} {p.leads === 1 ? "lead" : "leads"}, last <TimeAgo date={p.lastAt} />
                  </span>
                </li>
              ))}
            </ul>
          )}
          {leads.unknownPage > 0 && (
            <p className="mt-1 text-slate-500">
              {leads.unknownPage} earlier {leads.unknownPage === 1 ? "lead didn't" : "leads didn't"} say which Page {leads.unknownPage === 1 ? "it" : "they"} came from.
            </p>
          )}
        </div>
        {leads.skipped.length > 0 && (
          <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
            <b>Not imported recently</b>
            <ul className="mt-1 list-disc pl-4">
              {leads.skipped.map((x, i) => (
                <li key={i}>
                  <TimeAgo date={x.at} />: {x.error}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!leads.connected && <span className="text-xs text-slate-500">Connect WhatsApp above first.</span>}
          <Button onClick={connectPages} loading={connecting} disabled={!leads.connected}>
            <Globe className="h-4 w-4" /> Connect Facebook Pages
          </Button>
          <Button onClick={importNow} loading={busy} disabled={!leads.connected}>
            <RefreshCw className="h-4 w-4" /> Import recent leads
          </Button>
        </div>
      </div>
    </Card>
  );
}

export function ConnectGoogle({ email }: { email: string | null }) {
  const { save, busy } = useSaver();
  return email ? (
    <div className="flex flex-wrap items-center gap-3">
      <Badge tone="green">
        <CheckCircle2 className="h-3 w-3" /> Your calendar: {email}
      </Badge>
      <Button size="sm" loading={busy} onClick={() => save(undefined, "Google Calendar disconnected", "/api/integrations/google", "DELETE")}>
        Disconnect
      </Button>
    </div>
  ) : (
    <a href="/api/integrations/google" className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-sm font-medium shadow-sm hover:bg-slate-50">
      <CalendarDays className="h-4 w-4 text-sky-600" /> Connect my Google Calendar
    </a>
  );
}

/* ── Templates ───────────────────────────────────────────────────────── */

export interface Template {
  id: string;
  key: string;
  name: string;
  category: string;
  metaTemplateName: string | null;
  wasiTemplateId: string | null;
  wasiStatus: string | null;
  rejectionReason: string | null;
  language: string;
  body: string;
  active: boolean;
}

const WA_STATUS: Record<string, [Tone, string]> = {
  approved: ["green", "Approved"],
  pending: ["amber", "In review"],
  rejected: ["rose", "Rejected"],
  paused: ["orange", "Paused by WhatsApp"],
  disabled: ["red", "Disabled by WhatsApp"],
  missing: ["slate", "Missing in WhatsApp"],
};
const unfillable = (body: string) => templateVariables(body).filter((v) => !Object.hasOwn(TEMPLATE_SAMPLE_VARS, v));
const statusBadge = (s: string | null) => {
  const [tone, label] = (s && WA_STATUS[s]) || ["slate", "Not submitted"];
  return <Badge tone={tone}>{label}</Badge>;
};

/** `wasi` = the organisation's Wasi connection status; null = not on Wasi, templates are local only. */
export function TemplatesPanel({ templates, wasi = null }: { templates: Template[]; wasi?: string | null }) {
  const [edit, setEdit] = useState<Template | "new" | null>(null);
  const [syncing, setSyncing] = useState(false);
  const router = useRouter();
  const toast = useToast();
  async function sync() {
    setSyncing(true);
    try {
      const r = await api<{ linked: number; imported: number; missing: number }>("/api/templates/sync", { method: "POST" });
      toast.success("Synced from WhatsApp", `${r.linked} matched, ${r.imported} imported${r.missing ? `, ${r.missing} missing in WhatsApp` : ""}`);
      router.refresh();
    } catch (e) {
      toast.error("Could not sync", e instanceof Error ? e.message : undefined);
    } finally {
      setSyncing(false);
    }
  }
  return (
    <Card>
      <CardHeader
        title="WhatsApp templates"
        subtitle={wasi ? "Submitted to Meta for approval when saved. Only approved templates reach customers outside the 24-hour window" : "Use {{variables}}. They're filled in from the lead, sizing and appointment"}
        action={
          <div className="flex gap-2">
            {wasi === "connected" && (
              <Button size="sm" loading={syncing} onClick={sync}>
                <RefreshCw className="h-4 w-4" /> Sync from WhatsApp
              </Button>
            )}
            <Button size="sm" variant="primary" onClick={() => setEdit("new")}><Plus className="h-4 w-4" /> New template</Button>
          </div>
        }
      />
      <ul className="divide-y divide-slate-100">
        {templates.map((t) => (
          <li key={t.id} className="flex items-start gap-3 px-5 py-3">
            <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{t.name}</span>
                <code className="text-[11px] text-slate-400">{t.key}</code>
                <Badge tone={t.category === "MARKETING" ? "violet" : "blue"}>{humanize(t.category)}</Badge>
                {wasi || t.wasiStatus ? statusBadge(t.wasiStatus) : <Badge tone="slate">Session message</Badge>}
                {!t.active && <Badge tone="rose">Inactive</Badge>}
              </div>
              {t.wasiStatus === "rejected" && t.rejectionReason && <p className="mt-1 text-xs text-rose-700">Meta&apos;s reason: {humanize(t.rejectionReason)}</p>}
              {wasi && unfillable(t.body).length > 0 && <p className="mt-1 text-xs text-amber-700">Uses variables Zeedra can&apos;t fill ({unfillable(t.body).map((v) => `{{${v}}}`).join(", ")}). Edit the text before using it.</p>}
              <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-xs text-slate-500">{t.body}</p>
            </div>
            <Button size="xs" onClick={() => setEdit(t)}>
              Edit
            </Button>
          </li>
        ))}
      </ul>
      {edit && <TemplateEditor t={edit === "new" ? null : edit} wasi={wasi} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function TemplateEditor({ t, wasi, onClose }: { t: Template | null; wasi: string | null; onClose: () => void }) {
  const [f, setF] = useState({ key: t?.key ?? "", name: t?.name ?? "", category: t?.category ?? "UTILITY", metaTemplateName: t?.metaTemplateName ?? "", language: t?.language ?? "en", body: t?.body ?? "Hi {{name}}, ", active: t?.active ?? true });
  // After a create whose submit failed the template exists, so saving again updates (and resubmits) it.
  const [saved, setSaved] = useState(t);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { save } = useSaver();
  const router = useRouter();
  const toast = useToast();
  const vars = templateVariables(f.body);
  const locked = !!saved?.wasiTemplateId; // WhatsApp keeps name, category and language once submitted
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const body = { name: f.name, category: f.category, metaTemplateName: f.metaTemplateName || null, language: f.language, body: f.body, active: f.active };
      const r = saved
        ? await api<Template & { wasiError?: string }>(`/api/templates/${saved.id}`, { method: "PATCH", body })
        : await api<Template & { wasiError?: string }>("/api/templates", { method: "POST", body: { ...body, key: f.key } });
      router.refresh();
      if (r.wasiError) {
        setSaved(r);
        setError(r.wasiError);
        toast.error("Saved in Zeedra, not submitted to WhatsApp", r.wasiError);
        return;
      }
      toast.success(saved ? "Template saved" : "Template created", r.wasiStatus === "pending" ? "Submitted to Meta for review" : undefined);
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not save";
      setError(msg);
      toast.error("Could not save", msg);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={saved ? `Edit · ${saved.name}` : "New template"}
      footer={
        <>
          {saved && (
            <Button variant="ghost" className="mr-auto text-rose-600" onClick={async () => (await save(undefined, "Template deleted", `/api/templates/${saved.id}`, "DELETE")) && onClose()}>
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={submit}>
            {wasi && !locked ? "Save and submit" : "Save"}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>}
          {wasi && saved && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              WhatsApp status: {statusBadge(saved.wasiStatus)}
              {saved.wasiStatus === "rejected" && saved.rejectionReason && <span className="text-rose-700">{humanize(saved.rejectionReason)}</span>}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name">
              <input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </Field>
            <Field label="Key">
              <input className="input font-mono text-xs" disabled={!!saved} value={f.key} onChange={(e) => setF({ ...f, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} />
            </Field>
            <Field label="Category">
              <select className="input" disabled={locked} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
                <option value="UTILITY">Utility</option>
                <option value="MARKETING">Marketing</option>
              </select>
            </Field>
            <Field label="Language">
              <select className="input" disabled={locked} value={f.language} onChange={(e) => setF({ ...f, language: e.target.value })}>
                {[["en", "English"], ["ta", "Tamil"], ["hi", "Hindi"], ["te", "Telugu"], ["kn", "Kannada"], ["ml", "Malayalam"], ["mr", "Marathi"], ["gu", "Gujarati"], ["bn", "Bengali"]].map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {wasi && (
            <Field label="WhatsApp name" hint={locked ? "WhatsApp doesn't allow changing the name, category or language after submitting." : "Lowercase letters, digits and _. Leave empty to use the key."}>
              <input className="input font-mono text-xs" disabled={locked} placeholder={f.key} value={f.metaTemplateName} onChange={(e) => setF({ ...f, metaTemplateName: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} />
            </Field>
          )}
          {saved?.wasiStatus === "approved" && f.body !== saved.body && (
            <p className="text-xs text-amber-700">Changing the text sends it back to Meta for review. Until it&apos;s approved again, it only reaches customers who wrote in the last 24 hours.</p>
          )}
          <Field label="Message">
            <textarea className="input min-h-[180px] font-mono text-xs" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
          </Field>
          <div className="flex flex-wrap gap-1">
            {Object.keys(TEMPLATE_SAMPLE_VARS).map((v) => (
              <button key={v} type="button" onClick={() => setF({ ...f, body: `${f.body}{{${v}}}` })} className="rounded border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 hover:border-sun-400">
                {`{{${v}}}`}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} className="accent-amber-500" /> Active
          </label>
        </div>
        <div>
          <div className="label">Preview</div>
          <div className="rounded-xl p-4" style={{ backgroundColor: "#efeae2" }}>
            <div className="ml-auto max-w-[90%] whitespace-pre-wrap rounded-lg rounded-tr-none bg-[#d9fdd3] px-3 py-2 text-[13px] shadow-sm">{renderTemplate(f.body, TEMPLATE_SAMPLE_VARS)}</div>
          </div>
          <p className="mt-2 text-[11px] text-slate-500">Variables used: {vars.length ? vars.join(", ") : "none"}</p>
        </div>
      </div>
    </Modal>
  );
}

/* ── Profile ─────────────────────────────────────────────────────────── */

export function ProfilePanel({
  user,
  googleOAuth,
}: {
  user: { id: string; name: string; email: string; phone: string | null; googleEmail: string | null; pinSetAt: string | null };
  googleOAuth: boolean;
}) {
  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone ?? "");
  const [cur, setCur] = useState("");
  const [pw, setPw] = useState("");
  const [pinCur, setPinCur] = useState("");
  const [pin, setPin] = useState("");
  const [hasPin, setHasPin] = useState(Boolean(user.pinSetAt));
  const { save, busy } = useSaver();
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="My profile" subtitle={user.email} />
        <div className="grid gap-4 p-5 sm:grid-cols-2">
          <Field label="Name">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Mobile" hint="Shown to customers in WhatsApp messages">
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
        </div>
        <div className="flex justify-end border-t border-slate-100 px-5 py-3">
          <Button variant="primary" loading={busy} onClick={() => save({ name, phone: phone || null }, "Profile saved", `/api/users/${user.id}`)}>
            Save profile
          </Button>
        </div>
      </Card>
      <Card>
        <CardHeader title="Google Calendar" subtitle="Your appointments sync to your calendar with reminders" icon={<CalendarDays className="h-4 w-4" />} />
        <div className="p-5">{googleOAuth ? <ConnectGoogle email={user.googleEmail} /> : <p className="text-xs text-slate-500">Your administrator has not configured Google OAuth yet.</p>}</div>
      </Card>
      <Card>
        <CardHeader title="Change password" />
        <div className="grid gap-4 p-5 sm:grid-cols-2">
          <Field label="Current password">
            <input className="input" type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" />
          </Field>
          <Field label="New password" hint="8+ characters">
            <input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
          </Field>
        </div>
        <div className="flex justify-end border-t border-slate-100 px-5 py-3">
          <Button
            variant="primary"
            loading={busy}
            disabled={pw.length < 8}
            onClick={async () => {
              if (await save({ password: pw, currentPassword: cur }, "Password changed", `/api/users/${user.id}`)) {
                setPw("");
                setCur("");
              }
            }}
          >
            Update password
          </Button>
        </div>
      </Card>
      <Card>
        <CardHeader title="Quick PIN login" subtitle={hasPin ? "All set. You can sign in with your email and this PIN instead of your password." : "Not set. A short PIN lets you sign in faster on a device you use often."} icon={<KeyRound className="h-4 w-4" />} />
        <div className="grid gap-4 p-5 sm:grid-cols-2">
          <Field label="Current password" hint="Required to change your PIN">
            <input className="input" type="password" value={pinCur} onChange={(e) => setPinCur(e.target.value)} autoComplete="current-password" />
          </Field>
          <Field label={hasPin ? "New PIN" : "Set a PIN"} hint="4-6 digits">
            <input className="input tracking-[0.3em]" type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} placeholder="••••" />
          </Field>
        </div>
        <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3">
          {hasPin ? (
            <Button
              loading={busy}
              className="text-rose-700"
              onClick={async () => {
                if (await save({ pin: null, currentPassword: pinCur }, "PIN removed", `/api/users/${user.id}`)) {
                  setHasPin(false);
                  setPin("");
                  setPinCur("");
                }
              }}
            >
              Remove PIN
            </Button>
          ) : (
            <span />
          )}
          <Button
            variant="primary"
            loading={busy}
            disabled={pin.length < 4}
            onClick={async () => {
              if (await save({ pin, currentPassword: pinCur }, "PIN saved", `/api/users/${user.id}`)) {
                setHasPin(true);
                setPin("");
                setPinCur("");
              }
            }}
          >
            {hasPin ? "Update PIN" : "Set PIN"}
          </Button>
        </div>
      </Card>
    </div>
  );
}

/* ── Billing ──────────────────────────────────────────────────────────── */

interface BillingInfo {
  plan: PlanDef;
  billingStatus: "TRIALING" | "ACTIVE" | "CANCELED";
  trialDaysLeft: number | null;
  trialExpired: boolean;
  usage: { seats: number; seatLimit: number | null; leadsThisMonth: number; leadLimitMonthly: number | null };
  plans: PlanDef[];
}

export function BillingPanel() {
  const [info, setInfo] = useState<BillingInfo | null>(null);
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const toast = useToast();
  const router = useRouter();

  useEffect(() => {
    api<BillingInfo>("/api/billing").then(setInfo).catch((e) => toast.error("Could not load billing", e instanceof Error ? e.message : undefined));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function choose(planId: string) {
    setBusyPlan(planId);
    try {
      await api("/api/billing", { method: "POST", body: { plan: planId } });
      toast.success(`Moved to the ${planId[0]}${planId.slice(1).toLowerCase()} plan`, "Our team will follow up within one business day to set up billing.");
      const fresh = await api<BillingInfo>("/api/billing");
      setInfo(fresh);
      router.refresh();
    } catch (e) {
      toast.error("Could not change plan", e instanceof Error ? e.message : undefined);
    } finally {
      setBusyPlan(null);
    }
  }

  if (!info) return <Card className="p-10 text-center text-sm text-slate-500">Loading billing…</Card>;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Current plan" subtitle="Manage your subscription" icon={<CreditCard className="h-4 w-4" />} />
        <div className="flex flex-wrap items-center justify-between gap-4 p-5">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-display text-xl font-bold text-slate-900">{info.plan.name}</span>
              {info.billingStatus === "TRIALING" && !info.trialExpired && <Badge tone="blue">Trial · {info.trialDaysLeft} day{info.trialDaysLeft === 1 ? "" : "s"} left</Badge>}
              {info.billingStatus === "TRIALING" && info.trialExpired && <Badge tone="amber">Trial ended</Badge>}
              {info.billingStatus === "ACTIVE" && <Badge tone="green">Active</Badge>}
              {info.billingStatus === "CANCELED" && <Badge tone="red">Canceled</Badge>}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {formatINR(info.plan.priceMonthly)}/month + GST ({formatINR(info.plan.priceYearly)}/year + GST)
            </p>
          </div>
          {info.billingStatus !== "CANCELED" && (
            <Button
              variant="secondary"
              onClick={async () => {
                if (!confirm("Cancel your subscription? Your workspace stays accessible, but you'll lose access to plan features beyond Starter limits.")) return;
                await api("/api/billing", { method: "DELETE", body: { cancel: true } });
                toast.success("Subscription canceled");
                setInfo(await api<BillingInfo>("/api/billing"));
                router.refresh();
              }}
            >
              Cancel plan
            </Button>
          )}
        </div>
        <div className="grid gap-4 border-t border-slate-100 p-5 sm:grid-cols-2">
          <div>
            <div className="mb-1 flex items-center justify-between text-xs">
              <span className="font-medium text-slate-600">Team members</span>
              <span className="text-slate-500">
                {info.usage.seats}
                {info.usage.seatLimit ? ` / ${info.usage.seatLimit}` : " (unlimited)"}
              </span>
            </div>
            <ProgressBar value={info.usage.seatLimit ? (info.usage.seats / info.usage.seatLimit) * 100 : 0} tone={info.usage.seatLimit && info.usage.seats >= info.usage.seatLimit ? "red" : "sun"} />
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between text-xs">
              <span className="font-medium text-slate-600">Leads this month</span>
              <span className="text-slate-500">
                {info.usage.leadsThisMonth}
                {info.usage.leadLimitMonthly ? ` / ${info.usage.leadLimitMonthly}` : " (unlimited)"}
              </span>
            </div>
            <ProgressBar
              value={info.usage.leadLimitMonthly ? (info.usage.leadsThisMonth / info.usage.leadLimitMonthly) * 100 : 0}
              tone={info.usage.leadLimitMonthly && info.usage.leadsThisMonth >= info.usage.leadLimitMonthly ? "red" : "sun"}
            />
          </div>
        </div>
      </Card>

      <div>
        <h3 className="mb-3 font-display text-sm font-bold text-slate-900">Change plan</h3>
        <div className="grid gap-4 md:grid-cols-3">
          {info.plans.map((p) => {
            const current = p.id === info.plan.id && info.billingStatus !== "CANCELED";
            return (
              <Card key={p.id} className={clsx("flex flex-col p-5", current && "ring-2 ring-sun-500")}>
                <div className="flex items-center justify-between">
                  <span className="font-display text-base font-bold text-slate-900">{p.name}</span>
                  {current && <Badge tone="amber">Current</Badge>}
                </div>
                <p className="mt-1 text-xs text-slate-500">{p.tagline}</p>
                <div className="mt-3 font-display text-2xl font-bold text-slate-900">
                  {formatINR(p.priceMonthly)}
                  <span className="text-xs font-normal text-slate-400">/mo + GST</span>
                </div>
                <ul className="mt-4 flex-1 space-y-1.5">
                  {p.features.slice(0, 5).map((f) => (
                    <li key={f} className="flex items-start gap-1.5 text-xs text-slate-600">
                      <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500" /> {f}
                    </li>
                  ))}
                </ul>
                <Button variant={current ? "secondary" : "primary"} className="mt-4" disabled={current} loading={busyPlan === p.id} onClick={() => choose(p.id)}>
                  {current ? "Current plan" : "Switch to " + p.name}
                </Button>
              </Card>
            );
          })}
        </div>
        <p className="mt-3 text-xs text-slate-400">Need more than Scale, or a custom contract? Email {`support@sirahdigital.in`}.</p>
      </div>
    </div>
  );
}
