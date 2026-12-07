import { annualAnalysis, buildScene, type AnalysisOptions, type AnalysisResult, type DesignData } from "./shading";

export type AnalysisRequest = { id: string; design: DesignData; opts: AnalysisOptions };
export type AnalysisResponse = { id: string; result: AnalysisResult } | { id: string; error: string };

/** One annual run. Never throws: a bad design comes back as `{ error }`. Used by the worker and the fallback. */
export function runAnalysisJob(req: AnalysisRequest): AnalysisResponse {
  try {
    return { id: req.id, result: annualAnalysis(req.design, buildScene(req.design), req.opts) };
  } catch (e) {
    return { id: req.id, error: e instanceof Error ? e.message : String(e) };
  }
}
