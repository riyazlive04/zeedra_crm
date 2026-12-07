import { runAnalysisJob, type AnalysisRequest } from "./analysis-job";

// Dedicated worker: one annual shading analysis per message.
const ctx = self as unknown as { onmessage: ((e: MessageEvent<AnalysisRequest>) => void) | null; postMessage: (m: unknown) => void };
ctx.onmessage = (e) => ctx.postMessage(runAnalysisJob(e.data));
