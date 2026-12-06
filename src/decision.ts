import { createHash } from "node:crypto";
import type { ReviewsortConfig } from "./config.js";
import { builtinFloorGlobs } from "./config.js";
import type { DetectedBy } from "./detect.js";
import { firstMatch, matchAny } from "./glob.js";
import { laneProse, laneRank, raiseLane, type Lane } from "./lanes.js";

export interface FileChange {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string | null;
  previousFilename?: string | null;
}

export interface CheckRun {
  name: string;
  status: string | null;
  conclusion: string | null;
}

export interface CommitStatus {
  context: string;
  state: string;
}

export interface BotfaultVerdict {
  cause: string;
  confidence: number | null;
  handbacksUsed: number;
  rerunsUsed: number;
  headSha: string;
  fresh: boolean;
  source: "step_output" | "artifact" | "label";
}

export interface AgentSignal {
  name: string;
  detectedBy: DetectedBy;
  source: "botfault" | "local";
}

export interface EvaluationInput {
  config: ReviewsortConfig;
  configPath: string;
  headSha: string;
  draft: boolean;
  fork: boolean;
  closed: boolean;
  filesTruncated: boolean;
  files: FileChange[];
  checks: CheckRun[];
  statuses: CommitStatus[];
  /** Check names to ignore, including this workflow when configured. */
  ignoreChecks: string[];
  agent: AgentSignal | null;
  botfault: BotfaultVerdict | null;
  /** true when a record or label was present but not fresh. */
  botfaultStale: boolean;
  configReadable: boolean;
  /** True when identity could not be resolved and an agent might be misread as a human. */
  identityUnknown: boolean;
  codeownersState: "ok" | "missing" | "unreadable";
}

export interface SignalRecord {
  id: string;
  value: unknown;
  provenance: "observed" | "derived" | "unknown";
}

export interface TraceEntry {
  rule: string;
  matched: boolean;
  raises_to?: Lane;
}

export interface Decision {
  hold: boolean;
  noDecision: boolean;
  lane: Lane | null;
  laneWithoutStruggleBump: Lane | null;
  reasons: string[];
  trace: TraceEntry[];
  signals: SignalRecord[];
  auditSampled: boolean;
  ciState: "green" | "pending" | "red" | "missing";
}

const OK_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

export function evaluate(input: EvaluationInput): Decision {
  const trace: TraceEntry[] = [];
  const reasons: string[] = [];
  const note = (rule: string, matched: boolean, raisesTo?: Lane) => {
    const entry: TraceEntry = { rule, matched };
    if (raisesTo) entry.raises_to = raisesTo;
    trace.push(entry);
  };

  const signals = collectSignals(input);

  if (!input.configReadable) {
    note("floor:unreadable-config", true, "human");
    reasons.push("The config on the base branch could not be read, so the lane is human.");
    return finish({
      hold: false,
      noDecision: false,
      lane: "human",
      laneWithoutStruggleBump: "human",
      reasons,
      trace,
      signals,
      auditSampled: false,
      ciState: ciStateOf(input),
    });
  }

  const floors = classifyFloors(input);
  const hardHuman = floors.policyFiles.length > 0 || input.fork || input.filesTruncated;
  note("floor:policy-files", floors.policyFiles.length > 0, floors.policyFiles.length > 0 ? "human" : undefined);
  note("floor:fork", input.fork, input.fork ? "human" : undefined);
  note("floor:truncated-file-list", input.filesTruncated, input.filesTruncated ? "human" : undefined);
  note(
    "floor:sensitive-path",
    floors.sensitive.length > 0,
    floors.sensitive.length > 0 ? "human" : undefined,
  );

  if (input.identityUnknown) {
    note("identity:unknown", true, "human");
    reasons.push("Agent identity could not be determined, so the lane is human.");
    return finish({
      hold: false,
      noDecision: false,
      lane: "human",
      laneWithoutStruggleBump: "human",
      reasons,
      trace,
      signals,
      auditSampled: false,
      ciState: ciStateOf(input),
    });
  }
  note("identity:unknown", false);

  if (input.fork) reasons.push("Fork pull requests always need a human.");
  if (input.filesTruncated) {
    reasons.push("The file list stopped at 3000 files, so the lane is human.");
  }
  for (const hit of floors.policyFiles) {
    reasons.push(`${floorSentence(hit.kind, hit.path)}`);
  }
  if (floors.sensitive.length > 0) {
    reasons.push(
      `A sensitive path matched (${floors.sensitive.slice(0, 3).join(", ")}), so the lane is human.`,
    );
  }
  if (floors.sensitive.length > 0 && input.codeownersState !== "ok") {
    reasons.push("CODEOWNERS could not be read for a sensitive path, so the lane is human.");
    note("floor:codeowners-missing", true, "human");
  } else {
    note("floor:codeowners-missing", false);
  }

  const cause = input.botfault?.fresh ? input.botfault.cause : null;
  if (
    input.closed &&
    cause &&
    input.config.ci.botfault.closedNoDecision.includes(cause)
  ) {
    note("botfault:closed", true);
    reasons.push(
      `botfault cause is ${cause} on a closed pull request, so no review was requested.`,
    );
    return finish({
      hold: false,
      noDecision: true,
      lane: null,
      laneWithoutStruggleBump: null,
      reasons,
      trace,
      signals,
      auditSampled: false,
      ciState: ciStateOf(input),
    });
  }
  note("botfault:closed", false);

  if (input.botfaultStale && input.config.ci.botfault.onStale !== "ignore") {
    note("botfault:stale", true, input.config.ci.botfault.onStale === "human" ? "human" : undefined);
    if (input.config.ci.botfault.onStale === "hold" && !hardHuman && floors.sensitive.length === 0) {
      reasons.push("The botfault record is for a different commit, so nobody was requested.");
      return finish({
        hold: true,
        noDecision: false,
        lane: null,
        laneWithoutStruggleBump: null,
        reasons,
        trace,
        signals,
        auditSampled: false,
        ciState: ciStateOf(input),
      });
    }
    reasons.push("The botfault record is for a different commit, so the lane is human.");
    return finish({
      hold: false,
      noDecision: false,
      lane: "human",
      laneWithoutStruggleBump: "human",
      reasons,
      trace,
      signals,
      auditSampled: false,
      ciState: ciStateOf(input),
    });
  }
  note("botfault:stale", input.botfaultStale);

  const ci = ciStateOf(input);
  note(ci === "green" ? "ci:green" : "ci:not-green", true);

  if (ci !== "green") {
    const held = redDecision(input, floors, hardHuman, reasons, note);
    return finish({ ...held, trace, signals, ciState: ci, auditSampled: false });
  }

  if (input.draft && !hardHuman && floors.sensitive.length === 0 && !testHuman(floors, input)) {
    note("pr:draft", true);
    reasons.push("This pull request is a draft, so nobody was requested.");
    return finish({
      hold: true,
      noDecision: false,
      lane: null,
      laneWithoutStruggleBump: null,
      reasons,
      trace,
      signals,
      auditSampled: false,
      ciState: ci,
    });
  }
  note("pr:draft", input.draft);

  let lane: Lane = "auto_eligible";
  const raise = (next: Lane) => {
    lane = raiseLane(lane, next);
  };

  if (hardHuman || floors.sensitive.length > 0 || (floors.sensitive.length > 0 && input.codeownersState !== "ok")) {
    raise("human");
  }
  if (floors.sensitive.length > 0 && input.codeownersState !== "ok") raise("human");

  if (floors.tests.deleted.length > 0 || floors.tests.skipped.length > 0 || floors.tests.patchUnknown.length > 0) {
    raise(input.config.signals.tests.deletedOrSkipped);
    note("tests:deleted-or-skipped", true, input.config.signals.tests.deletedOrSkipped);
    if (floors.tests.deleted.length > 0) {
      reasons.push(
        `A test file was deleted (${floors.tests.deleted.slice(0, 3).join(", ")}), so the lane is ${laneProse(input.config.signals.tests.deletedOrSkipped)}.`,
      );
    }
    if (floors.tests.skipped.length > 0) {
      reasons.push(
        `A skip marker was added in ${floors.tests.skipped.slice(0, 3).join(", ")}, so the lane is ${laneProse(input.config.signals.tests.deletedOrSkipped)}.`,
      );
    }
    if (floors.tests.patchUnknown.length > 0) {
      reasons.push(
        `The patch for ${floors.tests.patchUnknown.slice(0, 3).join(", ")} was not available, so a skipped test could not be ruled out.`,
      );
    }
  } else {
    note("tests:deleted-or-skipped", false);
  }

  const sizeHuman =
    floors.size.lines > input.config.signals.size.lightMaxLines ||
    floors.size.files > input.config.signals.size.lightMaxFiles;
  const sizeAboveAuto =
    floors.size.lines > input.config.signals.size.autoMaxLines ||
    floors.size.files > input.config.signals.size.autoMaxFiles;
  if (sizeHuman) {
    raise("human");
    note("size:above-light", true, "human");
    reasons.push(
      `The diff is ${floors.size.lines} lines in ${floors.size.files} files, above the light caps, so the lane is human.`,
    );
  } else {
    note("size:above-light", false);
  }
  if (!sizeHuman && sizeAboveAuto) {
    raise("light");
    note("size:above-auto", true, "light");
    reasons.push(
      `The diff is ${floors.size.lines} lines in ${floors.size.files} files, above the auto caps, so the lane is at least light.`,
    );
  } else {
    note("size:above-auto", false);
  }

  const sourceWithoutTests =
    floors.sourceChanged.length > 0 &&
    floors.tests.changed.length === 0 &&
    floors.tests.deleted.length === 0;
  if (sourceWithoutTests) {
    raise(input.config.signals.tests.sourceWithoutTests);
    note("tests:source-without-tests", true, input.config.signals.tests.sourceWithoutTests);
    reasons.push(
      `Source changed and no test file was touched, so the lane is at least ${laneProse(input.config.signals.tests.sourceWithoutTests)}.`,
    );
  } else {
    note("tests:source-without-tests", false);
  }

  if (floors.manifests.length > 0) {
    raise(input.config.signals.dependencies.onChange);
    note("dependencies", true, input.config.signals.dependencies.onChange);
    reasons.push(
      `A dependency manifest changed (${floors.manifests.slice(0, 3).join(", ")}), so the lane is at least ${laneProse(input.config.signals.dependencies.onChange)}.`,
    );
  } else {
    note("dependencies", false);
  }

  const checkFloor = requiredCheckFloor(input, floors.checks);
  if (checkFloor.missing.length > 0) {
    raise("human");
    note("checks:required", true, "human");
    reasons.push(
      `Required check ${checkFloor.missing.join(", ")} is missing on this commit, so the lane is human.`,
    );
  } else if (checkFloor.failed.length > 0) {
    raise("light");
    note("checks:required", true, "light");
    reasons.push(
      `Required check ${checkFloor.failed.join(", ")} did not succeed, so the lane is at least light.`,
    );
  } else {
    note("checks:required", checkFloor.required.length > 0);
  }

  const nothingCounted = floors.size.files === 0 && floors.manifests.length === 0 && !hardHuman && floors.sensitive.length === 0 && floors.sourceChanged.length === 0 && floors.tests.changed.length === 0;
  if (nothingCounted && laneRank(lane) < laneRank(input.config.lanes.defaultLane)) {
    raise(input.config.lanes.defaultLane);
    note("default:lane", true, input.config.lanes.defaultLane);
    reasons.push(
      `No size, test, or path rule matched, so the default lane is ${laneProse(input.config.lanes.defaultLane)}.`,
    );
  } else {
    note("default:lane", false);
  }

  const cap = agentCap(input);
  const beforeCap = lane;
  if (cap) {
    lane = raiseLane(lane, cap);
    note(`agent:max_lane=${cap}`, true, cap);
    if (lane !== beforeCap) {
      reasons.push(
        `${input.agent?.name ?? "the agent"} is limited to ${laneProse(cap)}, so the lane is at least ${laneProse(cap)}.`,
      );
    }
  } else {
    note("agent:max_lane=none", false);
  }

  const laneWithoutStruggleBump = lane;
  const handbacks = input.botfault?.fresh ? input.botfault.handbacksUsed : 0;
  const bump = input.config.ci.botfault.struggle;
  if (input.botfault?.fresh && handbacks >= bump.handbacksUsed && bump.handbacksUsed > 0) {
    const before = lane;
    lane = raiseLane(lane, bump.to);
    note("botfault:struggle-bump", true, bump.to);
    if (lane !== before) {
      const noun = handbacks === 1 ? "one botfault hand-back" : `${handbacks} botfault hand-backs`;
      reasons.push(
        `Agent needed ${noun} before CI turned green, so the lane is raised from ${laneProse(before)} to ${laneProse(lane)}.`,
      );
    }
  } else {
    note("botfault:struggle-bump", false);
  }

  let auditSampled = false;
  if (lane === "auto_eligible" && auditSample(input.headSha, input.config.audit.sampleRate)) {
    lane = raiseLane(lane, "light");
    auditSampled = true;
    note("audit:sample", true, "light");
    reasons.push("This auto-eligible pull request was selected for the audit sample, so the lane is light.");
  } else {
    note("audit:sample", false);
  }

  if (reasons.length === 0) {
    reasons.push(
      lane === "auto_eligible"
        ? "Size, paths, tests, and checks are inside the auto-eligible caps."
        : `The lane is ${laneProse(lane)}.`,
    );
  }

  return finish({
    hold: false,
    noDecision: false,
    lane,
    laneWithoutStruggleBump,
    reasons,
    trace,
    signals,
    auditSampled,
    ciState: ci,
  });
}

export function auditSample(headSha: string, rate: number): boolean {
  if (rate <= 0) return false;
  if (rate >= 1) return true;
  const hash = createHash("sha256").update(headSha).digest();
  const value = hash.readUInt32BE(0) / 0xffffffff;
  return value < rate;
}

/**
 * Strictness used by the property tests. Hold is as strict as human.
 * no_decision is stricter still, so it never counts as a lower lane.
 */
export function decisionStrictness(decision: Decision): number {
  if (decision.noDecision) return 3;
  if (decision.hold) return 2;
  if (!decision.lane) return 3;
  return laneRank(decision.lane);
}

function redDecision(
  input: EvaluationInput,
  floors: Floors,
  hardHuman: boolean,
  reasons: string[],
  note: (rule: string, matched: boolean, raisesTo?: Lane) => void,
): Omit<Decision, "trace" | "signals" | "auditSampled" | "ciState"> {
  const testsForceHuman =
    (floors.tests.deleted.length > 0 ||
      floors.tests.skipped.length > 0 ||
      floors.tests.patchUnknown.length > 0) &&
    input.config.signals.tests.deletedOrSkipped === "human";
  const sizeForceHuman =
    floors.size.lines > input.config.signals.size.lightMaxLines ||
    floors.size.files > input.config.signals.size.lightMaxFiles;
  const humanFloor = hardHuman || floors.sensitive.length > 0 || testsForceHuman || sizeForceHuman;
  if (floors.tests.deleted.length > 0) {
    reasons.push(`A test file was deleted (${floors.tests.deleted.slice(0, 3).join(", ")}).`);
  }
  if (floors.tests.skipped.length > 0) {
    reasons.push(`A skip marker was added in ${floors.tests.skipped.slice(0, 3).join(", ")}.`);
  }
  if (sizeForceHuman) {
    reasons.push(
      `The diff is ${floors.size.lines} lines in ${floors.size.files} files, above the light caps, so the lane is human.`,
    );
  }

  const verdict = input.botfault?.fresh ? input.botfault : null;
  const policy = input.config.ci.botfault;
  if (verdict && policy.humanOn.includes(verdict.cause)) {
    note("botfault:escalate", true, "human");
    reasons.push(`botfault cause is ${verdict.cause}, so the lane is human.`);
    return heldOrHuman(true, reasons);
  }
  if (verdict && policy.closedNoDecision.includes(verdict.cause)) {
    note("botfault:escalate", true, "human");
    reasons.push(`botfault cause is ${verdict.cause}, so the lane is human.`);
    return heldOrHuman(true, reasons);
  }
  note("botfault:escalate", false);

  if (verdict && policy.holdWhile.includes(verdict.cause)) {
    const loop = loopOpen(verdict, policy);
    if (!loop.open) {
      note("botfault:loop-exhausted", true, "human");
      reasons.push(
        `botfault cause is ${verdict.cause} and ${loop.reason}, so the lane is human.`,
      );
      return heldOrHuman(true, reasons);
    }
    note("botfault:hold", true);
    if (humanFloor) {
      reasons.push(
        `botfault cause is ${verdict.cause} with the fix loop still open, but a floor already requires a human.`,
      );
      return heldOrHuman(true, reasons);
    }
    reasons.push(
      `botfault cause is ${verdict.cause} with ${loop.reason}, so nobody was requested.`,
    );
    return {
      hold: true,
      noDecision: false,
      lane: null,
      laneWithoutStruggleBump: null,
      reasons,
    };
  }

  if (humanFloor) {
    note("botfault:hold", false);
    reasons.push(ciHoldSentence(ciStateOf(input)) + " A floor still requires a human.");
    return heldOrHuman(true, reasons);
  }

  note("botfault:hold", true);
  if (input.draft) reasons.push("This pull request is a draft, so nobody was requested.");
  reasons.push(ciHoldSentence(ciStateOf(input)));
  return {
    hold: true,
    noDecision: false,
    lane: null,
    laneWithoutStruggleBump: null,
    reasons,
  };
}

function heldOrHuman(
  human: boolean,
  reasons: string[],
): Omit<Decision, "trace" | "signals" | "auditSampled" | "ciState"> {
  if (!human) {
    return { hold: true, noDecision: false, lane: null, laneWithoutStruggleBump: null, reasons };
  }
  return { hold: false, noDecision: false, lane: "human", laneWithoutStruggleBump: "human", reasons };
}

function loopOpen(
  verdict: BotfaultVerdict,
  policy: ReviewsortConfig["ci"]["botfault"],
): { open: boolean; reason: string } {
  const rerunCauses = new Set(["flaky", "infra"]);
  if (rerunCauses.has(verdict.cause)) {
    if (verdict.rerunsUsed < policy.maxReruns) {
      return {
        open: true,
        reason: `reruns left (${verdict.rerunsUsed} of ${policy.maxReruns} used)`,
      };
    }
    return { open: false, reason: "the rerun was already used and CI is still red" };
  }
  if (verdict.handbacksUsed < policy.maxHandbacks) {
    return {
      open: true,
      reason: `hand-backs left (${verdict.handbacksUsed} of ${policy.maxHandbacks} used)`,
    };
  }
  return { open: false, reason: "hand-backs are used up" };
}

function testHuman(floors: Floors, input: EvaluationInput): boolean {
  if (floors.tests.deleted.length === 0 && floors.tests.skipped.length === 0 && floors.tests.patchUnknown.length === 0) {
    return false;
  }
  return input.config.signals.tests.deletedOrSkipped === "human";
}

interface Floors {
  policyFiles: { path: string; kind: string }[];
  sensitive: string[];
  size: { lines: number; files: number };
  tests: { changed: string[]; deleted: string[]; skipped: string[]; patchUnknown: string[] };
  sourceChanged: string[];
  manifests: string[];
  checks: Map<string, string>;
}

function classifyFloors(input: EvaluationInput): Floors {
  const floors = builtinFloorGlobs(input.configPath, input.config.identity.botfaultConfig);
  const policyFiles: { path: string; kind: string }[] = [];
  const sensitive: string[] = [];
  let lines = 0;
  let files = 0;
  const tests = { changed: [] as string[], deleted: [] as string[], skipped: [] as string[], patchUnknown: [] as string[] };
  const sourceChanged: string[] = [];
  const manifests: string[] = [];
  const seenManifest = new Set<string>();

  for (const file of input.files) {
    const names = [file.filename];
    if (file.previousFilename) names.push(file.previousFilename);
    for (const name of names) {
      for (const floor of floors) {
        if (matchAny([floor.pattern], name)) {
          policyFiles.push({ path: name, kind: floor.kind });
          break;
        }
      }
      const sensitivePattern = firstMatch(input.config.signals.sensitivePaths, name);
      if (sensitivePattern) sensitive.push(name);
    }

    const ignored = matchAny(input.config.signals.size.ignore, file.filename);
    if (!ignored && file.status !== "removed") {
      lines += Math.max(0, file.additions) + Math.max(0, file.deletions);
      files += 1;
    } else if (!ignored && file.status === "removed") {
      lines += Math.max(0, file.additions) + Math.max(0, file.deletions);
      files += 1;
    }

    const isTest = matchAny(input.config.signals.tests.testGlobs, file.filename) ||
      (file.previousFilename ? matchAny(input.config.signals.tests.testGlobs, file.previousFilename) : false);
    const isSource = matchAny(input.config.signals.tests.sourceGlobs, file.filename);
    if (isTest) {
      if (file.status === "removed" || (file.previousFilename && matchAny(input.config.signals.tests.testGlobs, file.previousFilename) && !matchAny(input.config.signals.tests.testGlobs, file.filename))) {
        tests.deleted.push(file.previousFilename && file.status !== "removed" ? file.previousFilename : file.filename);
      } else {
        tests.changed.push(file.filename);
        if (file.patch == null) tests.patchUnknown.push(file.filename);
        else if (skipAdded(file.patch)) tests.skipped.push(file.filename);
      }
    }
    if (isSource && file.status !== "removed") sourceChanged.push(file.filename);
    if (matchAny(input.config.signals.dependencies.manifestGlobs, file.filename) && !seenManifest.has(file.filename)) {
      seenManifest.add(file.filename);
      manifests.push(file.filename);
    }
  }

  return {
    policyFiles: uniqueHits(policyFiles),
    sensitive: unique(sensitive),
    size: { lines, files },
    tests: {
      changed: unique(tests.changed),
      deleted: unique(tests.deleted),
      skipped: unique(tests.skipped),
      patchUnknown: unique(tests.patchUnknown),
    },
    sourceChanged: unique(sourceChanged),
    manifests,
    checks: checkMap(input),
  };
}

function requiredCheckFloor(input: EvaluationInput, checks: Map<string, string>): { required: string[]; missing: string[]; failed: string[] } {
  const required = input.agent ? (input.config.agents[input.agent.name] ?? input.config.agents.default)?.requireChecks ?? [] : [];
  const missing: string[] = [];
  const failed: string[] = [];
  for (const name of required) {
    const conclusion = lookupCheck(checks, name);
    if (!conclusion) missing.push(name);
    else if (conclusion !== "success") failed.push(name);
  }
  return { required, missing, failed };
}

function lookupCheck(checks: Map<string, string>, name: string): string | null {
  const direct = checks.get(name.toLowerCase());
  if (direct) return direct;
  return null;
}

function checkMap(input: EvaluationInput): Map<string, string> {
  const map = new Map<string, string>();
  for (const check of consideredChecks(input)) {
    map.set(check.name.toLowerCase(), check.conclusion ?? check.status ?? "missing");
  }
  return map;
}

function agentCap(input: EvaluationInput): Lane | null {
  if (!input.agent) return null;
  const policy = input.config.agents[input.agent.name] ?? input.config.agents.default;
  return policy?.maxLane ?? "light";
}

export function ciStateOf(input: Pick<EvaluationInput, "checks" | "statuses" | "ignoreChecks">): Decision["ciState"] {
  const checks = consideredChecks(input);
  const statuses = input.statuses.filter((status) => !ignored(input.ignoreChecks, status.context));
  if (checks.length === 0 && statuses.length === 0) return "missing";
  const pendingCheck = checks.some((check) => check.status !== "completed");
  const pendingStatus = statuses.some((status) => status.state === "pending");
  const badCheck = checks.some(
    (check) => check.status === "completed" && !OK_CONCLUSIONS.has(check.conclusion ?? ""),
  );
  const badStatus = statuses.some((status) => status.state !== "success");
  if (badCheck || badStatus) return "red";
  if (pendingCheck || pendingStatus) return "pending";
  return "green";
}

function consideredChecks(input: Pick<EvaluationInput, "checks" | "ignoreChecks">): CheckRun[] {
  return input.checks.filter((check) => !ignored(input.ignoreChecks, check.name));
}

function ignored(names: readonly string[], name: string): boolean {
  const needle = name.toLowerCase();
  return names.some((item) => item.toLowerCase() === needle);
}

function skipAdded(patch: string): boolean {
  const added = patch
    .split(/\r?\n/)
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .join("\n");
  return /\.skip\b/.test(added) || /\bxit\s*\(/.test(added) || /@pytest\.mark\.skip\b/.test(added);
}

function floorSentence(kind: string, path: string): string {
  if (kind === "workflow") return `A workflow file changed (${path}), so the lane is human.`;
  if (kind === "codeowners") return `CODEOWNERS changed (${path}), so the lane is human.`;
  if (kind === "reviewsort-config") return `Reviewsort config changed (${path}), so the lane is human.`;
  if (kind === "botfault-config") return `botfault config changed (${path}), so the lane is human.`;
  if (kind === "instructions") return `An agent instruction file changed (${path}), so the lane is human.`;
  if (kind === "action" || kind === "build") return `A build or action definition changed (${path}), so the lane is human.`;
  return `A protected file changed (${path}), so the lane is human.`;
}

function ciHoldSentence(state: Decision["ciState"]): string {
  if (state === "missing") return "This commit has no check runs or statuses, so nobody was requested.";
  if (state === "pending") return "CI is still pending, so nobody was requested.";
  return "CI is not green, so nobody was requested.";
}

function collectSignals(input: EvaluationInput): SignalRecord[] {
  const floors = input.configReadable ? classifyFloors(input) : null;
  const records: SignalRecord[] = [
    {
      id: "identity",
      value: input.agent ? { name: input.agent.name, detected_by: input.agent.detectedBy, source: input.agent.source } : "human",
      provenance: "observed",
    },
    {
      id: "ci",
      value: ciStateOf(input),
      provenance: input.filesTruncated ? "observed" : "observed",
    },
    {
      id: "size",
      value: floors ? floors.size : { lines: null, files: null },
      provenance: input.filesTruncated || !input.configReadable ? "unknown" : "observed",
    },
    {
      id: "sensitive_paths",
      value: floors?.sensitive ?? [],
      provenance: input.filesTruncated || !input.configReadable ? "unknown" : "observed",
    },
    {
      id: "tests",
      value: floors
        ? {
            test_files_changed: floors.tests.changed.length,
            deleted: floors.tests.deleted.length,
            skipped_added: floors.tests.skipped.length,
          }
        : null,
      provenance: !input.configReadable ? "unknown" : "derived",
    },
    {
      id: "dependencies",
      value: floors?.manifests ?? [],
      provenance: input.configReadable ? "observed" : "unknown",
    },
    {
      id: "botfault",
      value: input.botfault
        ? {
            cause: input.botfault.cause,
            confidence: input.botfault.confidence,
            handbacks_used: input.botfault.handbacksUsed,
            fresh: input.botfault.fresh,
            source: input.botfault.source,
          }
        : null,
      provenance: input.botfault?.fresh ? "observed" : input.botfault || input.botfaultStale ? "unknown" : "observed",
    },
  ];
  const agentPolicy = input.agent ? input.config.agents[input.agent.name] ?? input.config.agents.default : undefined;
  for (const name of agentPolicy?.requireChecks ?? []) {
    const found = (floors?.checks ?? checkMap(input)).get(name.toLowerCase()) ?? null;
    records.push({
      id: `checks:${name}`,
      value: found,
      provenance: found ? "observed" : "unknown",
    });
  }
  return records;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function uniqueHits(values: { path: string; kind: string }[]): { path: string; kind: string }[] {
  const seen = new Set<string>();
  const out: { path: string; kind: string }[] = [];
  for (const value of values) {
    const key = `${value.kind}:${value.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function finish(decision: Decision): Decision {
  return decision;
}
