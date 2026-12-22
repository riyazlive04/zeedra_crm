# T3: Custom template values in automations, nurture flows, broadcasts and quotations

## Purpose
Automated sends have no person to type a value. A template with custom variables needs its values set once, where the step is configured.

## Architecture
- **A shared component `TemplateValuesFields`** lists the chosen template's custom variables, each with a text field (fixed value). It is used in:
  - the automation rule editor (`automations-board.tsx`), action `SEND_WHATSAPP` → `{templateKey, params}`;
  - the nurture flow editor (`flow-editor.tsx`), message node → `params`;
  - the broadcast composer → `Broadcast.params` (Json, migration).
- **Quotation and appointment sends** use fixed system templates with Zeedra variables only. The picker for them keeps hiding templates with custom variables. (No UI change.)
- **The engines** (`automation/engine.ts`, `nurture/engine.ts`, broadcast runner) pass the stored `params` to `sendWhatsApp`, which runs T2's `missingTemplateValues` check.
- **Warnings:** `flowWarnings` and the automation and broadcast forms flag a step whose template has a custom variable with no value, or whose template gained a new variable after an edit.
- **Saving:** the APIs refuse a step with a missing value. A missing value at run time (the template was edited later) fails that step with a clear reason and notifies the owner once, as with paused templates.

## Impact map
- `src/lib/automation/types.ts` and `api/automations/*` (schema), `automation/engine.ts`.
- `src/lib/nurture/types.ts` (node type, `flowWarnings`), `nurture/engine.ts`, `flow-editor.tsx`, `api/flows/[id]`.
- `api/broadcasts/route.ts`, the broadcast runner, `prisma` `Broadcast.params` + migration.
- T1's picker filter is removed here.
- **What could break:** existing rules, nodes and broadcasts have no `params`. They are read as `{}`, and their templates have no custom variables, so behaviour is unchanged (regression tests).

## Edge cases and failure modes
- **Template changes after the step was set up:**
  - A variable is added → warning in the editor; a run-time failure with its reason; one notice to the owner.
  - A variable is removed → its stored value is ignored.
- **Values:** the same rules as T2 (non-empty, no newlines, ≤500).
- **Broadcast to 1,000 leads** with a fixed value → the same value for all. Zeedra's own variables are still per lead.
- **Concurrency:** a broadcast already running keeps the `params` it started with.
- **Permissions:** whoever can edit automations, flows or broadcasts can set values. No new permission.

## Acceptance criteria
1. AC1: an automation rule with a custom-variable template saves only with all values. When it runs, Wasi receives those values plus the lead's own.
2. AC2: a nurture message node and a broadcast do the same (each tested).
3. AC3: editing the template to add a variable shows a warning on the step, and the next run fails that step with the variable's name. The owner is notified once.
4. AC4: existing rules, nodes and broadcasts without `params` behave exactly as before (regression).

## As built (2026-12-22)
- Values are stored per step: `SEND_WHATSAPP.params`, the message node's `params`, `Broadcast.params` (Json, migration `20261223010000_broadcast_params`). Only string values for the template's own variables are kept (`ownValues`); a stored value for a Zeedra variable is ignored, the lead's value always wins.
- Saving: automations always need every value; a flow saved as a draft may lack them, activating it needs them; broadcasts need them at creation. One check, `assertTemplateValues`, using T2's value rules.
- Run time, a template edited after setup: automation and flow steps fail with the variable named (run log / flow log); a broadcast is cancelled before sending anything and its creator notified.
- "Notified once" is done at the edit: saving a template whose body changed notifies managers once, naming the active rules and flows now missing a value (`notifyUnfilledSteps`). Not done for a body changed by a Wasi sync (rare: edits come from Zeedra).
- Quotation and appointment sends unchanged (system templates, Zeedra variables only).
