import { causeFromLabel, parseBotfaultRecord, parseBotfaultRecordJson } from "./botfault-record.js";
import { appendHistory, historyLane, isSticky, parseHistory, renderSticky } from "./comment.js";
import {
  ConfigError,
  botfaultDefaultDetect,
  parseBotfaultSideConfig,
  parseConfig,
  type ReviewsortConfig,
} from "./config.js";
import { detectAgent, type DetectConfig } from "./detect.js";
import { evaluate, type BotfaultVerdict, type Decision, type EvaluationInput } from "./decision.js";
import { normalizeEvent } from "./event.js";
import type { GitHub, IssueComment, PullRequestDetails } from "./github.js";
import type { Lane } from "./lanes.js";
import { renderSummary, sha256Text, type ReviewsortRecord } from "./record.js";
import { chooseReviewers } from "./reviewers.js";
import { MAX_ZIP_BYTES, ZipRejectedError, readJsonFilesFromZip } from "./zip.js";

const CODEOWNERS_PATHS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];
const LABEL_COLORS: Record<string, { color: string; description: string }> = {
  auto_eligible: { color: "0E8A16", description: "Policy says no human review is required. This is not an approval." },
  light: { color: "FBCA04", description: "One reviewer, for intent and fit." },
  human: { color: "B60205", description: "A person who owns the area should read this." },
  fork: { color: "D93F0B", description: "Fork pull request. Needs a human." },
};

export interface RunOptions {
  eventName: string;
  payload: unknown;
  modeInput: string;
  configPath: string;
  actorLogin: string | null;
  workflowName: string | null;
  /** Login that owns the sticky comment. Defaults to github-actions[bot]. */
  commentAuthor?: string;
  botfaultRecordText: string;
  artifactFallback: boolean;
  github: GitHub;
  log: (message: string) => void;
  warn: (message: string) => void;
  writeSummary: (markdown: string) => Promise<void>;
  uploadRecord: (pullNumber: number, body: string) => Promise<void>;
  now?: () => Date;
}

export interface RunResult {
  outputs: { lane: string; record: string; hold: string };
  records: ReviewsortRecord[];
  warnings: string[];
  errors: string[];
}

export async function runReviewsort(options: RunOptions): Promise<RunResult> {
  const warnings: string[] = [];
  const errors: string[] = [];
  const records: ReviewsortRecord[] = [];
  const warn = (message: string) => {
    warnings.push(message);
    options.warn(message);
  };
  const event = normalizeEvent(options.eventName, options.payload);
  if (event.kind === "ignore") {
    options.log(event.reason);
    return { outputs: emptyOutputs(), records, warnings, errors };
  }
  if (event.prNumbers.length === 0) {
    const message =
      "workflow_run did not include a pull request number. reviewsort does not look up a pull request from a commit, because that API call is outside the allowlist, so this run wrote nothing.";
    warn(message);
    return { outputs: emptyOutputs(), records, warnings, errors };
  }

  for (const number of event.prNumbers) {
    try {
      const record = await routePullRequest(options, number, event.headSha, event.runId, warn);
      if (record) records.push(record);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  const first = records[0];
  if (first) {
    try {
      await options.writeSummary(renderSummary(first));
    } catch (error) {
      warn(error instanceof Error ? error.message : String(error));
    }
  }
  return {
    outputs: first
      ? {
          lane: outputLane(first),
          record: JSON.stringify(first),
          hold: first.hold ? "true" : "false",
        }
      : emptyOutputs(),
    records,
    warnings,
    errors,
  };
}

async function routePullRequest(
  options: RunOptions,
  number: number,
  eventHead: string | null,
  runId: number | null,
  warn: (message: string) => void,
): Promise<ReviewsortRecord | null> {
  const pull = await options.github.getPullRequest(number);
  const now = (options.now ?? (() => new Date()))();
  const headSha = pull.headSha;
  const moved = Boolean(eventHead && eventHead !== headSha);

  const loaded = await loadConfig(options, pull.baseSha, warn);
  const mode = resolveMode(options.modeInput, loaded.config);

  if (moved) {
    const record = baseRecord({
      options,
      pull,
      runId,
      mode,
      policyText: loaded.raw,
      decision: null,
      agent: null,
      botfault: null,
      checks: 0,
      labeled: null,
      reviewers: [],
      skipped: "head_moved",
      reasons: ["The pull request head moved after CI finished, so nothing was changed."],
      now,
    });
    await maybeUpload(options, loaded.config, record);
    options.log(`PR #${number} head moved; record only.`);
    return record;
  }

  if (pull.merged) {
    const record = baseRecord({
      options,
      pull,
      runId,
      mode,
      policyText: loaded.raw,
      decision: null,
      agent: null,
      botfault: null,
      checks: 0,
      labeled: null,
      reviewers: [],
      skipped: "merged",
      reasons: ["The pull request merged before reviewsort ran."],
      now,
    });
    await maybeUpload(options, loaded.config, record);
    return record;
  }

  const identity = await loadIdentity(options, loaded.config, pull.baseSha, warn);
  const active = identity.config;
  const files = await options.github.listFiles(number);
  const checks = await options.github.listChecks(headSha);
  const statuses = await options.github.listStatuses(headSha);
  const codeowners = await loadCodeowners(options, pull.baseSha);
  const commitMessages = await headCommitMessages(options, headSha, warn);
  const agent = identity.detect
    ? detectAgent(
        {
          authorLogin: pull.userLogin,
          branch: pull.headRef,
          body: pull.body,
          commitMessages,
        },
        identity.detect,
      )
    : null;
  const botfault = await loadBotfault(options, pull, active, Boolean(agent), warn);
  const ignoreChecks = [...active.ci.ignoreChecks];
  if (active.ci.ignoreOwnWorkflow && options.workflowName) ignoreChecks.push(options.workflowName);

  const evaluation: EvaluationInput = {
    config: active,
    configPath: options.configPath,
    headSha,
    draft: pull.draft,
    fork: pull.headRepoFullName !== "" && pull.headRepoFullName !== pull.baseRepoFullName,
    closed: pull.state === "closed",
    filesTruncated: files.truncated,
    files: files.files,
    checks,
    statuses,
    ignoreChecks,
    agent: agent
      ? { name: agent.name, detectedBy: agent.detected_by, source: identity.source }
      : null,
    botfault: botfault.verdict,
    botfaultStale: botfault.stale,
    configReadable: loaded.readable,
    identityUnknown: identity.unknown,
    codeownersState: codeowners.state,
  };
  const decision = evaluate(evaluation);
  if (!loaded.readable && loaded.error) {
    decision.reasons = [
      `The config on the base branch could not be read (${loaded.error}), so the lane is human.`,
    ];
  }

  const exclude = excludeLogins(active, pull, agent?.name ?? null, commitMessages);
  const reviews = await options.github.listReviews(number);
  const alreadyReviewed = reviews
    .filter((review) => sameSha(review.commitId, headSha) && review.userLogin)
    .map((review) => review.userLogin);
  const choice = chooseReviewers({
    config: active,
    lane: decision.kind === "lane" ? decision.lane : null,
    hold: decision.kind === "hold",
    noDecision: decision.kind === "no_decision",
    paths: files.files.map((file) => file.filename),
    codeowners: codeowners.text,
    excludeLogins: exclude,
    alreadyReviewed,
  });
  for (const note of choice.notes) warn(`PR #${number}: ${note}`);

  const dryRun = mode !== "live";
  let labeled: string | null = null;
  let requested: string[] = [];
  const closedOrSkipped = pull.state === "closed" || decision.kind === "no_decision";
  const size = sizeFromDecision(decision, files.files);

  if (!closedOrSkipped) {
    if (mode === "shadow") {
      await upsertComment(options, pull, decision, agent?.name ?? null, size, choice, loaded, mode, false);
    } else if (evaluation.fork) {
      labeled = active.lanes.fork;
      await ensureLabel(options, labeled, "fork");
      await options.github.addLabels(number, [labeled]);
    } else if (decision.kind === "hold") {
      await removeLaneLabels(options, number, active);
      await upsertComment(options, pull, decision, agent?.name ?? null, size, choice, loaded, mode, false);
    } else if (decision.kind === "lane") {
      labeled = active.lanes.labels[decision.lane];
      await removeLaneLabels(options, number, active, labeled);
      await ensureLabel(options, labeled, decision.lane);
      await options.github.addLabels(number, [labeled]);
      if (choice.reviewers.length > 0 || choice.teams.length > 0) {
        try {
          await options.github.requestReviewers(number, choice.reviewers, choice.teams);
          requested = choice.mentions;
        } catch (error) {
          warn(
            `PR #${number}: reviewer request failed (${error instanceof Error ? error.message : String(error)}). Handles are not preflighted because that API is outside the allowlist.`,
          );
        }
      }
      await upsertComment(
        options,
        pull,
        decision,
        agent?.name ?? null,
        size,
        { ...choice, mentions: requested },
        loaded,
        mode,
        requested.length > 0,
      );
    }
  }

  const record = baseRecord({
    options,
    pull,
    runId,
    mode,
    policyText: loaded.raw,
    decision,
    agent: agent
      ? { name: agent.name, detected_by: agent.detected_by, source: identity.source }
      : null,
    botfault: botfault.verdict,
    checks: checks.length,
    labeled: dryRun ? null : labeled,
    reviewers: dryRun ? [] : requested,
    skipped: null,
    reasons: decision.reasons,
    now,
    signals: decision.signals,
    trace: decision.trace,
  });
  await maybeUpload(options, loaded.config, record);
  options.log(
    `PR #${number} ${record.hold ? "hold" : record.no_decision ? "no decision" : record.lane ?? "no decision"} (${mode}).`,
  );
  return record;
}

async function upsertComment(
  options: RunOptions,
  pull: PullRequestDetails,
  decision: Decision,
  agentName: string | null,
  size: { lines: number; files: number },
  choice: { mentions: string[]; patterns: string[] },
  loaded: LoadedConfig,
  mode: "shadow" | "live",
  requested: boolean,
): Promise<void> {
  const comments = await options.github.listComments(pull.number);
  const existing = findSticky(comments, stickyAuthor(options));
  const history = loaded.config.audit.keepCommentHistory
    ? appendHistory(existing ? parseHistory(existing.body) : [], pull.headSha, historyLane(decision))
    : [];
  const body = renderSticky({
    decision,
    agentName,
    lines: size.lines,
    files: size.files,
    headSha: pull.headSha,
    policyPath: options.configPath,
    policyRef: pull.baseSha,
    mode,
    reviewers: choice.mentions,
    requested,
    ownerPatterns: choice.patterns,
    history,
    keepHistory: loaded.config.audit.keepCommentHistory,
  });
  if (existing) await options.github.updateComment(existing.id, body);
  else await options.github.createComment(pull.number, body);
}

function stickyAuthor(options: RunOptions): string {
  const author = options.commentAuthor?.trim();
  return author && author.length > 0 ? author : "github-actions[bot]";
}

function findSticky(comments: IssueComment[], author: string): IssueComment | null {
  const login = author.toLowerCase();
  return (
    comments.find((comment) => comment.userLogin.toLowerCase() === login && isSticky(comment.body)) ?? null
  );
}

async function removeLaneLabels(
  options: RunOptions,
  number: number,
  config: ReviewsortConfig,
  keep?: string,
): Promise<void> {
  for (const name of Object.values(config.lanes.labels)) {
    if (name === keep) continue;
    await options.github.removeLabel(number, name);
  }
}

async function ensureLabel(options: RunOptions, name: string, kind: Lane | "fork"): Promise<void> {
  const style = LABEL_COLORS[kind] ?? LABEL_COLORS.human;
  if (!style) return;
  await options.github.createLabel(name, style.color, style.description);
}

async function loadConfig(options: RunOptions, baseSha: string, warn: (message: string) => void): Promise<LoadedConfig> {
  let raw: string;
  try {
    raw = (await options.github.getFile(options.configPath, baseSha)) ?? "";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warn(`Could not read ${options.configPath} at ${baseSha}: ${message}`);
    return { config: fallbackConfig(), raw: "", readable: false, error: message };
  }
  if (!raw.trim()) {
    return { config: fallbackConfig(), raw: "", readable: false, error: "file is missing" };
  }
  try {
    return { config: parseConfig(raw), raw, readable: true, error: null };
  } catch (error) {
    const message = error instanceof ConfigError ? error.message : String(error);
    return { config: fallbackConfig(), raw, readable: false, error: message };
  }
}

interface LoadedConfig {
  config: ReviewsortConfig;
  raw: string;
  readable: boolean;
  error: string | null;
}

function fallbackConfig(): ReviewsortConfig {
  return parseConfig("version: 1\n");
}

async function loadIdentity(
  options: RunOptions,
  config: ReviewsortConfig,
  baseSha: string,
  warn: (message: string) => void,
): Promise<{ detect: DetectConfig | null; source: "botfault" | "local"; unknown: boolean; config: ReviewsortConfig }> {
  if (config.identity.from === "local") {
    return { detect: config.identity.detect ?? botfaultDefaultDetect(), source: "local", unknown: false, config };
  }
  try {
    const text = await options.github.getFile(config.identity.botfaultConfig, baseSha);
    if (text) {
      const side = parseBotfaultSideConfig(text);
      return { detect: side.detect, source: "botfault", unknown: false, config: withBotfaultBudgets(config, side) };
    }
  } catch (error) {
    warn(
      `Could not read ${config.identity.botfaultConfig}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (config.identity.detect) {
    warn(`${config.identity.botfaultConfig} is missing. Using the local detect block.`);
    return { detect: config.identity.detect, source: "local", unknown: false, config };
  }
  return { detect: null, source: "botfault", unknown: true, config };
}

function withBotfaultBudgets(
  config: ReviewsortConfig,
  side: { maxHandbacks: number | null; maxReruns: number | null; labelPrefix: string | null },
): ReviewsortConfig {
  if (config.ci.botfault.budgetsFrom !== "botfault") return config;
  const prefix = side.labelPrefix
    ? side.labelPrefix.endsWith("/")
      ? side.labelPrefix
      : `${side.labelPrefix}/`
    : config.ci.botfault.labelPrefix;
  return {
    ...config,
    ci: {
      ...config.ci,
      botfault: {
        ...config.ci.botfault,
        maxHandbacks: side.maxHandbacks ?? config.ci.botfault.maxHandbacks,
        maxReruns: side.maxReruns ?? config.ci.botfault.maxReruns,
        labelPrefix: prefix,
      },
    },
  };
}

async function loadCodeowners(
  options: RunOptions,
  baseSha: string,
): Promise<{ text: string | null; state: "ok" | "missing" | "unreadable" }> {
  for (const path of CODEOWNERS_PATHS) {
    try {
      const text = await options.github.getFile(path, baseSha);
      if (text != null) return { text, state: "ok" };
    } catch {
      return { text: null, state: "unreadable" };
    }
  }
  return { text: null, state: "missing" };
}

async function loadBotfault(
  options: RunOptions,
  pull: PullRequestDetails,
  config: ReviewsortConfig,
  isAgent: boolean,
  warn: (message: string) => void,
): Promise<{ verdict: BotfaultVerdict | null; stale: boolean }> {
  const text = options.botfaultRecordText.trim();
  if (text) {
    const parsed = parseBotfaultRecordJson(text);
    if (!parsed) return { verdict: null, stale: true };
    const fresh = sameSha(parsed.headSha, pull.headSha);
    return {
      verdict: {
        ...parsed,
        fresh,
        source: "step_output",
      },
      stale: !fresh,
    };
  }
  if (options.artifactFallback) {
    try {
      const found = await botfaultFromArtifacts(options, pull.number, pull.headSha);
      if (found) return found;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warn(`botfault artifact lookup failed: ${message}`);
      // An agent pull request must not fall through to "no record" and a looser lane.
      if (isAgent) return { verdict: null, stale: true };
    }
  }
  const causes = pull.labels
    .map((label) => causeFromLabel(label, config.ci.botfault.labelPrefix))
    .filter((cause): cause is string => cause !== null);
  if (causes.length === 1 && causes[0]) {
    return {
      verdict: {
        cause: causes[0],
        confidence: null,
        handbacksUsed: 0,
        rerunsUsed: 0,
        headSha: "",
        fresh: false,
        source: "label",
      },
      stale: true,
    };
  }
  if (causes.length > 1) return { verdict: null, stale: true };
  return { verdict: null, stale: false };
}

const BOTFAULT_ARTIFACT = "botfault-record";

async function botfaultFromArtifacts(
  options: RunOptions,
  pullNumber: number,
  headSha: string,
): Promise<{ verdict: BotfaultVerdict | null; stale: boolean } | null> {
  const repositoryId = options.github.repo().id;
  const artifacts = (await options.github.listArtifacts(BOTFAULT_ARTIFACT))
    .filter((artifact) => !artifact.expired && artifact.name === BOTFAULT_ARTIFACT)
    .filter((artifact) => artifact.headRepositoryId != null && artifact.headRepositoryId === repositoryId)
    .filter((artifact) => sameSha(artifact.headSha, headSha))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  if (artifacts.length === 0) return null;
  for (const artifact of artifacts) {
    if (artifact.sizeInBytes != null && artifact.sizeInBytes > MAX_ZIP_BYTES) {
      throw new ZipRejectedError(`botfault artifact ${artifact.id} is ${artifact.sizeInBytes} bytes`);
    }
    const zip = await options.github.downloadArtifact(artifact.id);
    const entries = readJsonFilesFromZip(zip);
    for (const json of entries) {
      let value: unknown;
      try {
        value = JSON.parse(json) as unknown;
      } catch {
        throw new ZipRejectedError("botfault artifact JSON could not be parsed");
      }
      if (!isRecord(value) || value.pr !== pullNumber) continue;
      const parsed = parseBotfaultRecord(value);
      if (!parsed) throw new ZipRejectedError("botfault record could not be parsed");
      if (sameSha(parsed.headSha, headSha)) {
        return { verdict: { ...parsed, fresh: true, source: "artifact" }, stale: false };
      }
    }
  }
  return { verdict: null, stale: true };
}

function excludeLogins(
  config: ReviewsortConfig,
  pull: PullRequestDetails,
  agentName: string | null,
  commitMessages: string[],
): string[] {
  const excluded = config.review.exclude.map((handle) => handle.replace(/^@/, ""));
  if (config.review.excludeBots && (pull.userType === "Bot" || /\[bot\]$/i.test(pull.userLogin))) {
    excluded.push(pull.userLogin);
  }
  const policy = agentName ? (config.agents[agentName] ?? config.agents.default) : undefined;
  if (policy?.excludeRequester) {
    if (config.review.requesterFrom.includes("assignee")) excluded.push(...pull.assignees);
    if (config.review.requesterFrom.includes("author") && pull.userType !== "Bot") excluded.push(pull.userLogin);
    if (config.review.requesterFrom.includes("coauthor")) {
      excluded.push(...coauthorLogins(commitMessages.join("\n")));
    }
  }
  return excluded;
}

function coauthorLogins(text: string): string[] {
  const logins: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!/co-authored-by:/i.test(line)) continue;
    const match = /<([^>]+)>/.exec(line);
    const email = match?.[1];
    if (!email) continue;
    const noreply = /(?:^|\+)([A-Za-z0-9-]+)@users\.noreply\.github\.com$/i.exec(email);
    if (noreply?.[1]) logins.push(noreply[1]);
  }
  return logins;
}

async function headCommitMessages(
  options: RunOptions,
  sha: string,
  warn: (message: string) => void,
): Promise<string[]> {
  try {
    const message = await options.github.getCommit(sha);
    return message ? [message] : [];
  } catch (error) {
    warn(
      `Could not read head commit ${sha}: ${error instanceof Error ? error.message : String(error)}. Commit trailers are ignored for this run.`,
    );
    return [];
  }
}

function sizeFromDecision(
  decision: Decision,
  files: { additions: number; deletions: number }[],
): { lines: number; files: number } {
  const signal = decision.signals.find((item) => item.id === "size");
  const value = signal?.value;
  if (value && typeof value === "object" && "lines" in value && "files" in value) {
    const lines = (value as { lines?: unknown }).lines;
    const count = (value as { files?: unknown }).files;
    if (typeof lines === "number" && typeof count === "number") return { lines, files: count };
  }
  let lines = 0;
  for (const file of files) lines += Math.max(0, file.additions) + Math.max(0, file.deletions);
  return { lines, files: files.length };
}

function resolveMode(modeInput: string, config: ReviewsortConfig): "shadow" | "live" {
  const value = modeInput.trim().toLowerCase();
  if (value === "live" || value === "shadow") return value;
  return config.mode ?? "shadow";
}

function sameSha(left: string, right: string): boolean {
  if (!left || !right) return false;
  if (left === right) return true;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  return shorter.length >= 7 && longer.startsWith(shorter);
}

function outputLane(record: ReviewsortRecord): string {
  if (record.skipped) return "skipped";
  if (record.hold) return "hold";
  if (record.no_decision) return "no_decision";
  return record.lane ?? "";
}

function emptyOutputs(): RunResult["outputs"] {
  return { lane: "", record: "", hold: "false" };
}

async function maybeUpload(options: RunOptions, config: ReviewsortConfig, record: ReviewsortRecord): Promise<void> {
  if (!config.audit.artifact) return;
  await options.uploadRecord(record.pr, `${JSON.stringify(record, null, 2)}\n`);
}

function baseRecord(input: {
  options: RunOptions;
  pull: PullRequestDetails;
  runId: number | null;
  mode: "shadow" | "live";
  policyText: string;
  decision: Decision | null;
  agent: ReviewsortRecord["agent"];
  botfault: BotfaultVerdict | null;
  checks: number;
  labeled: string | null;
  reviewers: string[];
  skipped: string | null;
  reasons: string[];
  now: Date;
  signals?: Decision["signals"];
  trace?: Decision["trace"];
}): ReviewsortRecord {
  const decision = input.decision;
  const repo = input.options.github.repo();
  return {
    schema: "reviewsort/v1",
    repo: `${repo.owner}/${repo.repo}`,
    pr: input.pull.number,
    head_sha: input.pull.headSha,
    base_sha: input.pull.baseSha,
    run_id: input.runId,
    policy: {
      path: input.options.configPath,
      ref: input.pull.baseSha,
      sha256: sha256Text(input.policyText),
    },
    mode: input.mode,
    agent: input.agent,
    ci: { state: decision?.ciState ?? "missing", checks: input.checks },
    botfault: input.botfault
      ? {
          cause: input.botfault.cause,
          confidence: input.botfault.confidence,
          handbacks_used: input.botfault.handbacksUsed,
          head_sha: input.botfault.headSha,
          fresh: input.botfault.fresh,
          source: input.botfault.source,
        }
      : null,
    signals: input.signals ?? [],
    trace: input.trace ?? [],
    lane: decision?.kind === "hold" ? "hold" : decision?.kind === "lane" ? decision.lane : null,
    hold: decision?.kind === "hold",
    no_decision: decision?.kind === "no_decision",
    skipped: input.skipped,
    lane_without_struggle_bump: decision?.kind === "lane" ? decision.laneWithoutStruggleBump : null,
    reasons: input.reasons,
    actions: {
      labeled: input.labeled,
      reviewers_requested: input.reviewers,
      dry_run: input.mode !== "live",
    },
    ts: input.now.toISOString(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
