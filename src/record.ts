import { createHash } from "node:crypto";
import type { Decision, SignalRecord } from "./decision.js";
import type { Lane } from "./lanes.js";

export interface ReviewsortRecord {
  schema: "reviewsort/v1";
  repo: string;
  pr: number;
  head_sha: string;
  base_sha: string;
  run_id: number | null;
  policy: { path: string; ref: string; sha256: string };
  mode: "shadow" | "live";
  agent: { name: string; detected_by: string; source: "botfault" | "local" } | null;
  ci: { state: string; checks: number };
  botfault: {
    cause: string;
    confidence: number | null;
    handbacks_used: number;
    head_sha: string;
    fresh: boolean;
    source: string;
  } | null;
  signals: SignalRecord[];
  trace: Decision["trace"];
  lane: Lane | "hold" | null;
  hold: boolean;
  no_decision: boolean;
  skipped: string | null;
  lane_without_struggle_bump: Lane | null;
  reasons: string[];
  actions: {
    labeled: string | null;
    reviewers_requested: string[];
    dry_run: boolean;
  };
  ts: string;
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function renderSummary(record: ReviewsortRecord): string {
  const lane = record.skipped
    ? `skipped (${record.skipped})`
    : record.hold
      ? "hold"
      : record.no_decision
        ? "no decision"
        : (record.lane ?? "unknown");
  const lines = [
    "## reviewsort",
    "",
    `**Lane:** ${lane}`,
    `**Mode:** ${record.mode}`,
    `**Head:** \`${record.head_sha}\``,
    `**Policy:** \`${record.policy.path}\` @ \`${record.policy.ref.slice(0, 7)}\``,
    "",
    "### Why",
    ...record.reasons.map((reason) => `- ${reason}`),
  ];
  if (record.actions.reviewers_requested.length > 0) {
    lines.push("", `Asked: ${record.actions.reviewers_requested.join(", ")}`);
  }
  if (record.actions.labeled) lines.push("", `Label: \`${record.actions.labeled}\``);
  return lines.join("\n");
}
