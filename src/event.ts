export interface NormalizedEvent {
  kind: "decide" | "ignore";
  reason: string;
  prNumbers: number[];
  headSha: string | null;
  runId: number | null;
}

export function normalizeEvent(eventName: string, payload: unknown): NormalizedEvent {
  if (!isRecord(payload)) return ignore("The event payload was empty.");
  if (eventName === "workflow_run") return workflowRun(payload);
  if (eventName === "check_suite") return checkSuite(payload);
  if (eventName === "pull_request") return pullRequest(payload);
  return ignore(`Event ${eventName} is not handled. reviewsort runs on workflow_run, check_suite, and pull_request.`);
}

function workflowRun(payload: Record<string, unknown>): NormalizedEvent {
  const run = asRecord(payload.workflow_run);
  if (!run) return ignore("workflow_run payload is missing workflow_run.");
  const action = asString(payload.action);
  if (action !== "completed") return ignore(`workflow_run action ${action ?? "unknown"} is not completed.`);
  return {
    kind: "decide",
    reason: "",
    prNumbers: pullNumbers(run.pull_requests),
    headSha: asString(run.head_sha),
    runId: asNumber(run.id),
  };
}

function checkSuite(payload: Record<string, unknown>): NormalizedEvent {
  const suite = asRecord(payload.check_suite);
  if (!suite) return ignore("check_suite payload is missing check_suite.");
  const action = asString(payload.action);
  if (action !== "completed") return ignore(`check_suite action ${action ?? "unknown"} is not completed.`);
  return {
    kind: "decide",
    reason: "",
    prNumbers: pullNumbers(suite.pull_requests),
    headSha: asString(suite.head_sha),
    runId: asNumber(suite.id),
  };
}

function pullRequest(payload: Record<string, unknown>): NormalizedEvent {
  const action = asString(payload.action);
  if (action !== "ready_for_review") {
    return ignore(`pull_request action ${action ?? "unknown"} is not ready_for_review.`);
  }
  const pull = asRecord(payload.pull_request);
  if (!pull) return ignore("pull_request payload is missing pull_request.");
  const number = asNumber(pull.number);
  const head = asRecord(pull.head);
  return {
    kind: "decide",
    reason: "",
    prNumbers: number == null ? [] : [number],
    headSha: head ? asString(head.sha) : null,
    runId: null,
  };
}

function pullNumbers(value: unknown): number[] {
  return asArray(value)
    .map((item) => (isRecord(item) ? asNumber(item.number) : null))
    .filter((item): item is number => item !== null);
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
