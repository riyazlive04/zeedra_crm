import type { AnalysisOptions, AnalysisResult, DesignData } from "./shading";
import { runAnalysisJob, type AnalysisRequest, type AnalysisResponse } from "./analysis-job";

type Job = { req: AnalysisRequest; resolve: (r: AnalysisResult) => void; reject: (e: Error) => void };

/**
 * Runs annual analyses in a Web Worker so the editor stays responsive. Falls back to the main thread
 * when workers are unavailable, or for good if the worker crashes (its pending jobs are re-run here).
 */
export function createAnalysisClient() {
  let worker: Worker | null = null;
  let broken = false;
  let seq = 0;
  const jobs = new Map<string, Job>();

  const settle = (job: Job, r: AnalysisResponse) => ("error" in r ? job.reject(new Error(r.error)) : job.resolve(r.result));
  // setTimeout lets the UI paint its spinner before the blocking run.
  const runLocal = (job: Job) => setTimeout(() => settle(job, runAnalysisJob(job.req)), 30);

  function getWorker(): Worker | null {
    if (worker || broken || typeof Worker === "undefined") return worker;
    try {
      worker = new Worker(new URL("./shading.worker.ts", import.meta.url));
    } catch {
      broken = true;
      return null;
    }
    worker.onmessage = (e: MessageEvent<AnalysisResponse>) => {
      const job = jobs.get(e.data.id);
      if (!job) return;
      jobs.delete(e.data.id);
      settle(job, e.data);
    };
    worker.onerror = (e) => {
      e.preventDefault();
      broken = true;
      worker?.terminate();
      worker = null;
      const pending = [...jobs.values()];
      jobs.clear();
      pending.forEach(runLocal);
    };
    return worker;
  }

  return {
    analyse(design: DesignData, opts: AnalysisOptions): Promise<AnalysisResult> {
      return new Promise((resolve, reject) => {
        const job: Job = { req: { id: String(++seq), design, opts }, resolve, reject };
        const w = getWorker();
        if (!w) return void runLocal(job);
        jobs.set(job.req.id, job);
        w.postMessage(job.req);
      });
    },
    /** Stop the worker; a later analyse() starts a new one. Pending jobs are dropped. */
    dispose() {
      worker?.terminate();
      worker = null;
      jobs.clear();
    },
  };
}
