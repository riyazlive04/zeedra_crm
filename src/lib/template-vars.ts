import { templateVariables } from "./text";

/**
 * Every {{variable}} a WhatsApp template can use, with a sample value. Keys = leadTemplateVars (automation/engine.ts)
 * plus the extras appointments, quotations and projects pass. Used for the editor preview and, through Wasi,
 * as the `bodyParamExamples` Meta needs to review a template (W5).
 */
export const TEMPLATE_SAMPLE_VARS: Record<string, string | number> = {
  name: "Ravi", fullName: "Ravi Kumar", company: "Your Solar Co.", companyPhone: "+91 98400 55500", leadCode: "LD-00042", city: "Chennai",
  bill: "₹3,200", units: 385, kw: 3.3, panels: 6, panelWattage: 550, cost: "₹2,08,000", subsidy: "₹78,000", netCost: "₹1,30,000",
  savings: "₹3,100", annualSavings: "₹37,200", payback: 3.5, emi: "₹1,780", loanTenure: 7, salesperson: "Arun", salespersonPhone: "+91 98400 55501",
  date: "Sat, 25 Oct", time: "11:00 AM", quoteNumber: "QT-2026-00042", validUntil: "6 Nov 2026", quoteLink: "https://app.example.com/q/AbC123",
  projectStage: "Installation", projectCode: "PR-00042",
};

/** Variables in a body that aren't Zeedra's own (the user's, like {{offer_price}}, or numbered ones): Zeedra has no value for them. */
export const customVariables = (body: string) => templateVariables(body).filter((v) => !Object.hasOwn(TEMPLATE_SAMPLE_VARS, v));

/** T2: the body's variables that have no usable value; a template with any of them isn't sent (no "-" stand-in). */
export const missingTemplateValues = (body: string, vars: Record<string, string | number | null | undefined>) =>
  templateVariables(body).filter((v) => !String(vars[v] ?? "").trim());
