import { AlertTriangle } from "lucide-react";
import type { LatLng } from "@/lib/geo";

export type SwapHintState = LatLng & { message: string };

/** "Latitude and longitude look swapped": explains why and offers the corrected point in one click. */
export function SwapHint({ hint, onUse }: { hint: SwapHintState; onUse: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden />
      <div className="flex-1">
        {hint.message} Did you mean latitude <b>{hint.lat}</b>, longitude <b>{hint.lng}</b>?
      </div>
      <button type="button" onClick={onUse} className="shrink-0 font-semibold text-amber-900 underline hover:no-underline">
        Use this
      </button>
    </div>
  );
}

/** The hint to show for a parse result, if any. */
export function swapHintFor(r: { ok: boolean; swapHint?: LatLng; error?: string }): SwapHintState | null {
  if (!r.swapHint) return null;
  return { ...r.swapHint, message: r.ok ? "This point is outside India, so latitude and longitude may be the wrong way round." : r.error ?? "" };
}
