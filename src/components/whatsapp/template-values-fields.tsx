"use client";

import { Field } from "../ui";
import { customVariables } from "@/lib/template-vars";
import { paramValueError } from "@/lib/template-rules";
import { humanize } from "@/lib/text";

/**
 * T2/T3: one field per variable the template's author added ({{offer_price}}). Zeedra's own variables are filled in
 * from each lead when the message goes out, so they get no field. Renders nothing for a template without own variables.
 */
export function TemplateValuesFields({
  body,
  values,
  onChange,
  showErrors,
  disabled,
  autoFocus,
  inputClassName = "input",
  hint,
}: {
  body: string;
  values: Record<string, string> | undefined;
  onChange: (values: Record<string, string>) => void;
  showErrors?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  inputClassName?: string;
  hint?: string;
}) {
  const vars = customVariables(body);
  if (!vars.length) return null;
  return (
    <fieldset className="space-y-2">
      {hint && <legend className="mb-1 text-xs text-slate-500">{hint}</legend>}
      {vars.map((v, i) => {
        const value = values?.[v] ?? "";
        const error = paramValueError(value);
        // Before the first save attempt, only flag a value that is wrong, not one still empty.
        const shown = showErrors || value ? error : null;
        return (
          <Field key={v} label={humanize(v)} error={shown}>
            <input
              className={inputClassName}
              value={value}
              disabled={disabled}
              autoFocus={autoFocus && i === 0}
              aria-invalid={!!shown}
              onChange={(e) => onChange({ ...values, [v]: e.target.value })}
            />
          </Field>
        );
      })}
    </fieldset>
  );
}

/** True when every own variable of the template has a valid value. */
export const valuesComplete = (body: string, values: Record<string, string> | undefined) => customVariables(body).every((v) => !paramValueError(values?.[v] ?? ""));
