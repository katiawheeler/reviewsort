export interface NormalizedEvent {
  kind: "workflow_run" | "ignore";
  reason: string;
  prNumbers: number[];
  headSha: string | null;
  runId: number | null;
}

export function normalizeEvent(eventName: string, payload: unknown): NormalizedEvent {
  if (!isRecord(payload)) return ignore("The event payload was empty.");
  if (eventName !== "workflow_run") return ignore(`Event ${eventName} is not handled. v0.1 runs on workflow_run.`);
  const run = asRecord(payload.workflow_run);
  if (!run) return ignore("workflow_run payload is missing workflow_run.");
  const action = asString(payload.action);
  if (action !== "completed") return ignore(`workflow_run action ${action ?? "unknown"} is not completed.`);
  const numbers = asArray(run.pull_requests)
    .map((item) => (isRecord(item) ? asNumber(item.number) : null))
    .filter((item): item is number => item !== null);
  return {
    kind: "workflow_run",
    reason: "",
    prNumbers: numbers,
    headSha: asString(run.head_sha),
    runId: asNumber(run.id),
  };
}

function ignore(reason: string): NormalizedEvent {
  return { kind: "ignore", reason, prNumbers: [], headSha: null, runId: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
