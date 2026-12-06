export interface ParsedBotfaultRecord {
  cause: string;
  confidence: number | null;
  handbacksUsed: number;
  rerunsUsed: number;
  headSha: string;
}

const CAUSES = new Set([
  "none",
  "flaky",
  "infra",
  "setup",
  "missing_context",
  "dependency",
  "code_bug",
  "scope_rejected",
  "review_rejected",
  "duplicate",
  "abandoned",
  "unknown",
]);

export function parseBotfaultRecord(value: unknown): ParsedBotfaultRecord | null {
  if (!isRecord(value)) return null;
  if (value.schema !== "botfault/v1") return null;
  if (typeof value.cause !== "string" || !CAUSES.has(value.cause)) return null;
  const history = isRecord(value.history) ? value.history : {};
  return {
    cause: value.cause,
    confidence: typeof value.confidence === "number" ? value.confidence : null,
    handbacksUsed: nonNegative(history.handbacks_used),
    rerunsUsed: nonNegative(history.reruns_used),
    headSha: typeof value.head_sha === "string" ? value.head_sha : "",
  };
}

export function parseBotfaultRecordJson(text: string): ParsedBotfaultRecord | null {
  try {
    return parseBotfaultRecord(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

export function causeFromLabel(name: string, prefix: string): string | null {
  if (!name.startsWith(prefix)) return null;
  const cause = name.slice(prefix.length);
  return CAUSES.has(cause) ? cause : null;
}

function nonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
