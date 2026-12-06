import { laneLabel, laneProse, type Lane } from "./lanes.js";
import type { Decision } from "./decision.js";

export const STICKY_MARKER = "<!-- reviewsort:sticky -->";
const HISTORY_PREFIX = "<!-- reviewsort:history ";

export interface HistoryDecision {
  sha: string;
  lane: string;
}

export function renderSticky(input: {
  decision: Decision;
  agentName: string | null;
  lines: number;
  files: number;
  headSha: string;
  policyPath: string;
  policyRef: string;
  mode: "shadow" | "live";
  reviewers: string[];
  requested: boolean;
  ownerPatterns: string[];
  history: HistoryDecision[];
  keepHistory: boolean;
}): string {
  const headline = input.decision.hold
    ? "HOLD"
    : input.decision.noDecision
      ? "NO DECISION"
      : laneLabel(input.decision.lane ?? "human");
  const bits = [
    input.agentName ? `agent: ${input.agentName}` : "human author",
    `CI ${input.decision.ciState}`,
    `${input.lines} lines in ${input.files} files`,
  ];
  const lines = [
    STICKY_MARKER,
    `Review lane: ${headline}  (${bits.join(", ")})`,
    "",
    "Why",
    ...input.decision.reasons.map((reason) => `- ${reason}`),
  ];
  if (input.decision.hold || input.decision.noDecision || input.decision.lane === "auto_eligible") {
    lines.push("", "Asked: nobody");
  } else if (input.reviewers.length === 0) {
    lines.push("", "Asked: nobody yet");
  } else {
    const via = input.ownerPatterns.length > 0 ? ` (CODEOWNERS for ${input.ownerPatterns.slice(0, 3).join(", ")})` : "";
    const verb = input.requested ? "Asked" : "Would ask";
    lines.push("", `${verb}: ${input.reviewers.join(", ")}${via}`);
    if (!input.requested) lines.push("Shadow mode does not request reviewers.");
  }
  lines.push(
    `Policy: ${input.policyPath} @ ${shortSha(input.policyRef)}   mode: ${input.mode}`,
    `Decision is for head ${shortSha(input.headSha)} only. A new push re-decides.`,
  );
  if (input.decision.lane && input.decision.laneWithoutStruggleBump && input.decision.lane !== input.decision.laneWithoutStruggleBump) {
    lines.push(
      `Without the struggle bump the lane would be ${laneProse(input.decision.laneWithoutStruggleBump)}.`,
    );
  }
  if (input.keepHistory) {
    lines.push(historyMarker(input.history));
  }
  return `${lines.join("\n")}\n`;
}

export function parseHistory(body: string | null | undefined): HistoryDecision[] {
  if (!body) return [];
  const start = body.indexOf(HISTORY_PREFIX);
  if (start < 0) return [];
  const jsonStart = start + HISTORY_PREFIX.length;
  const end = body.indexOf(" -->", jsonStart);
  if (end < 0) return [];
  try {
    const value: unknown = JSON.parse(body.slice(jsonStart, end));
    if (!value || typeof value !== "object") return [];
    const decisions = (value as { decisions?: unknown }).decisions;
    if (!Array.isArray(decisions)) return [];
    return decisions.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const sha = (item as { sha?: unknown }).sha;
      const lane = (item as { lane?: unknown }).lane;
      if (typeof sha !== "string" || typeof lane !== "string") return [];
      return [{ sha, lane }];
    });
  } catch {
    return [];
  }
}

export function appendHistory(existing: readonly HistoryDecision[], sha: string, lane: string): HistoryDecision[] {
  const without = existing.filter((item) => item.sha !== sha);
  const next = [...without, { sha, lane }];
  return next.slice(-20);
}

export function historyLane(decision: Decision): string {
  if (decision.hold) return "hold";
  if (decision.noDecision) return "no_decision";
  return decision.lane ?? "human";
}

function historyMarker(decisions: readonly HistoryDecision[]): string {
  return `${HISTORY_PREFIX}${JSON.stringify({ decisions })} -->`;
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function isSticky(body: string): boolean {
  return body.includes(STICKY_MARKER);
}

/** Lane shown in the history marker. Exported for tests that inspect the comment. */
export function laneForHistory(lane: Lane | null, hold: boolean, noDecision: boolean): string {
  if (hold) return "hold";
  if (noDecision) return "no_decision";
  return lane ?? "human";
}
