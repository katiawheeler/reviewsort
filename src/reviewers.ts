import type { ReviewsortConfig } from "./config.js";
import { matchCodeowners } from "./codeowners.js";
import type { Lane } from "./lanes.js";

export interface ReviewerChoice {
  reviewers: string[];
  teams: string[];
  mentions: string[];
  patterns: string[];
  notes: string[];
}

export interface ReviewerContext {
  config: ReviewsortConfig;
  lane: Lane | null;
  hold: boolean;
  noDecision: boolean;
  paths: string[];
  codeowners: string | null;
  excludeLogins: string[];
  alreadyReviewed: string[];
}

export function chooseReviewers(input: ReviewerContext): ReviewerChoice {
  if (input.hold || input.noDecision || input.lane === "auto_eligible" || input.lane === null) {
    return { reviewers: [], teams: [], mentions: [], patterns: [], notes: [] };
  }
  if (input.config.review.reviewersFrom === "none") {
    return fallbackOnly(input, []);
  }
  const count = input.lane === "human" ? input.config.review.humanCount : input.config.review.lightCount;
  const excluded = new Set(input.excludeLogins.map((login) => login.toLowerCase()));
  const reviewed = new Set(input.alreadyReviewed.map((login) => login.toLowerCase()));
  const notes: string[] = [];
  let patterns: string[] = [];
  let owners: string[] = [];
  let teams: string[] = [];
  if (input.codeowners == null) {
    notes.push("CODEOWNERS was not found, so reviewers fall back to the configured list.");
  } else {
    const matched = matchCodeowners(input.codeowners, input.paths);
    patterns = matched.patterns;
    owners = matched.reviewers.filter((login) => !excluded.has(login.toLowerCase()) && !reviewed.has(login.toLowerCase()));
    teams = matched.teams.filter((team) => !excluded.has(team.toLowerCase()));
    if (owners.length === 0 && teams.length === 0) {
      notes.push("CODEOWNERS has no owner left for these files after exclusions.");
    }
  }
  const reviewers = owners.slice(0, count);
  const teamPicks = reviewers.length < count ? teams.slice(0, count - reviewers.length) : [];
  const choice = fillFallback(input, reviewers, teamPicks, count, notes);
  choice.patterns = patterns;
  return choice;
}

function fillFallback(
  input: ReviewerContext,
  reviewers: string[],
  teams: string[],
  count: number,
  notes: string[],
): ReviewerChoice {
  const mentions = [
    ...reviewers.map((login) => `@${login}`),
    ...teams.map((team) => `@${team}`),
  ];
  if (reviewers.length + teams.length >= count) {
    return { reviewers, teams, mentions, patterns: [], notes };
  }
  const have = new Set([...reviewers.map((login) => login.toLowerCase()), ...teams.map((team) => team.toLowerCase())]);
  const fallbackUsers: string[] = [];
  const fallbackTeams: string[] = [];
  for (const handle of input.config.review.fallback) {
    if (reviewers.length + teams.length + fallbackUsers.length + fallbackTeams.length >= count) break;
    const parsed = parseHandle(handle);
    if (!parsed) continue;
    if (have.has(parsed.value.toLowerCase())) continue;
    if (input.excludeLogins.some((login) => login.toLowerCase() === parsed.value.toLowerCase())) continue;
    have.add(parsed.value.toLowerCase());
    if (parsed.kind === "team") fallbackTeams.push(parsed.value);
    else fallbackUsers.push(parsed.value);
    mentions.push(handle);
  }
  if (fallbackUsers.length + fallbackTeams.length > 0) {
    notes.push("Filled reviewer requests from the fallback list.");
  } else if (reviewers.length + teams.length === 0) {
    notes.push("No reviewer could be chosen.");
  }
  return {
    reviewers: [...reviewers, ...fallbackUsers],
    teams: [...teams, ...fallbackTeams],
    mentions,
    patterns: [],
    notes,
  };
}

function fallbackOnly(input: ReviewerContext, notes: string[]): ReviewerChoice {
  const count = input.lane === "human" ? input.config.review.humanCount : input.config.review.lightCount;
  return fillFallback(input, [], [], count, [...notes, "Reviewers are not taken from CODEOWNERS."]);
}

function parseHandle(handle: string): { kind: "user" | "team"; value: string } | null {
  if (!handle.startsWith("@")) return null;
  const name = handle.slice(1);
  if (!name) return null;
  if (name.includes("/")) {
    const slug = name.split("/")[1];
    return slug ? { kind: "team", value: slug } : null;
  }
  return { kind: "user", value: name };
}
