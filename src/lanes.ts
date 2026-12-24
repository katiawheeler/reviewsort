export const LANES = ["auto_eligible", "light", "human"] as const;

export type Lane = (typeof LANES)[number];

const RANK: Record<Lane, number> = {
  auto_eligible: 0,
  light: 1,
  human: 2,
};

export function isLane(value: string): value is Lane {
  return (LANES as readonly string[]).includes(value);
}

export function laneRank(lane: Lane): number {
  return RANK[lane];
}

/** Raise `current` to `next` when `next` is stricter. Never lowers. */
export function raiseLane(current: Lane, next: Lane): Lane {
  return RANK[next] > RANK[current] ? next : current;
}

export function laneLabel(lane: Lane): string {
  if (lane === "auto_eligible") return "AUTO-ELIGIBLE";
  return lane.toUpperCase();
}

export function laneProse(lane: Lane): string {
  if (lane === "auto_eligible") return "auto-eligible";
  return lane;
}
