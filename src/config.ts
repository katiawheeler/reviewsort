import { load } from "js-yaml";
import { z } from "zod";
import type { DetectConfig } from "./detect.js";
import { isSafeGlob } from "./glob.js";
import { isLane, type Lane } from "./lanes.js";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export const BOTFAULT_DEFAULT_AUTHORS = [
  "Copilot",
  "copilot-swe-agent[bot]",
  "devin-ai-integration[bot]",
  "google-labs-jules[bot]",
];

export const BOTFAULT_DEFAULT_PREFIXES = ["copilot/", "codex/", "claude/", "cursor/", "jules/"];

export const BOTFAULT_DEFAULT_SIGNATURES = ["Generated with Claude Code", "Co-authored-by: Claude"];

export const BOTFAULT_DEFAULT_TRAILERS = ["Generated with Claude Code", "Co-authored-by: Claude"];

export const BOTFAULT_DEFAULT_AGENT_NAMES: Record<string, string[]> = {
  copilot: ["Copilot", "copilot-swe-agent", "copilot/"],
  "claude-code": ["claude/", "Generated with Claude Code", "Co-authored-by: Claude"],
  codex: ["codex/"],
  cursor: ["cursor/"],
  jules: ["jules/", "google-labs-jules"],
  devin: ["devin-ai-integration"],
};

const laneSchema = z.enum(["auto_eligible", "light", "human"]);

const detectSchema = z
  .object({
    authors: z.array(z.string().min(1)).max(100).default(BOTFAULT_DEFAULT_AUTHORS),
    branch_prefixes: z.array(z.string().min(1)).max(100).default(BOTFAULT_DEFAULT_PREFIXES),
    body_signatures: z.array(z.string().min(1)).max(100).default(BOTFAULT_DEFAULT_SIGNATURES),
    commit_trailers: z.array(z.string().min(1)).max(100).default(BOTFAULT_DEFAULT_TRAILERS),
    agent_names: z
      .record(z.string(), z.array(z.string().min(1)))
      .default(BOTFAULT_DEFAULT_AGENT_NAMES),
  })
  .strict();

const requiredCheckSchema = z
  .object({
    name: z.string().min(1).max(80),
    app: z.string().min(1).max(80),
  })
  .strict();

const agentSchema = z
  .object({
    max_lane: laneSchema.optional(),
    require_checks: z.array(requiredCheckSchema).max(20).optional(),
    exclude_requester_from_reviewers: z.boolean().optional(),
  })
  .strict();

const configSchema = z
  .object({
    version: z.literal(1),
    mode: z.enum(["shadow", "live"]).default("shadow"),
    identity: z
      .object({
        from: z.enum(["botfault", "local"]).default("botfault"),
        botfault_config: z.string().min(1).max(200).default(".github/botfault.yml"),
        detect: detectSchema.optional(),
      })
      .strict()
      .default({ from: "botfault", botfault_config: ".github/botfault.yml" }),
    lanes: z
      .object({
        labels: z
          .object({
            auto_eligible: z.string().min(1).max(50).default("review/auto-eligible"),
            light: z.string().min(1).max(50).default("review/light"),
            human: z.string().min(1).max(50).default("review/human"),
          })
          .strict()
          .default({
            auto_eligible: "review/auto-eligible",
            light: "review/light",
            human: "review/human",
          }),
        fork: z.string().min(1).max(50).default("needs-human"),
        default: laneSchema.default("light"),
      })
      .strict()
      .default({
        labels: {
          auto_eligible: "review/auto-eligible",
          light: "review/light",
          human: "review/human",
        },
        fork: "needs-human",
        default: "light",
      }),
    signals: z
      .object({
        size: z
          .object({
            ignore: z
              .array(z.string())
              .default(["**/*.lock", "**/package-lock.json", "**/dist/**", "**/*.snap"]),
            auto_max_lines: z.number().int().nonnegative().max(1_000_000).default(80),
            auto_max_files: z.number().int().nonnegative().max(3000).default(5),
            light_max_lines: z.number().int().nonnegative().max(1_000_000).default(400),
            light_max_files: z.number().int().nonnegative().max(3000).default(20),
          })
          .strict()
          .default({
            ignore: ["**/*.lock", "**/package-lock.json", "**/dist/**", "**/*.snap"],
            auto_max_lines: 80,
            auto_max_files: 5,
            light_max_lines: 400,
            light_max_files: 20,
          }),
        sensitive_paths: z
          .array(z.string())
          .default(["**/migrations/**", "**/auth/**", "infra/**", "**/*.tf"]),
        tests: z
          .object({
            test_globs: z
              .array(z.string())
              .default(["**/*.test.*", "**/*.spec.*", "tests/**", "__tests__/**"]),
            source_globs: z.array(z.string()).default(["src/**", "lib/**"]),
            deleted_or_skipped_tests: laneSchema.default("human"),
            source_without_tests: laneSchema.default("light"),
          })
          .strict()
          .default({
            test_globs: ["**/*.test.*", "**/*.spec.*", "tests/**", "__tests__/**"],
            source_globs: ["src/**", "lib/**"],
            deleted_or_skipped_tests: "human",
            source_without_tests: "light",
          }),
        dependencies: z
          .object({
            manifest_globs: z
              .array(z.string())
              .default(["package.json", "go.mod", "requirements*.txt", "Cargo.toml"]),
            on_change: laneSchema.default("light"),
          })
          .strict()
          .default({
            manifest_globs: ["package.json", "go.mod", "requirements*.txt", "Cargo.toml"],
            on_change: "light",
          }),
      })
      .strict()
      .default({
        size: {
          ignore: ["**/*.lock", "**/package-lock.json", "**/dist/**", "**/*.snap"],
          auto_max_lines: 80,
          auto_max_files: 5,
          light_max_lines: 400,
          light_max_files: 20,
        },
        sensitive_paths: ["**/migrations/**", "**/auth/**", "infra/**", "**/*.tf"],
        tests: {
          test_globs: ["**/*.test.*", "**/*.spec.*", "tests/**", "__tests__/**"],
          source_globs: ["src/**", "lib/**"],
          deleted_or_skipped_tests: "human",
          source_without_tests: "light",
        },
        dependencies: {
          manifest_globs: ["package.json", "go.mod", "requirements*.txt", "Cargo.toml"],
          on_change: "light",
        },
      }),
    agents: z.record(z.string().min(1), agentSchema).default({}),
    ci: z
      .object({
        require: z.literal("green").default("green"),
        ignore_checks: z.array(z.string().min(1)).max(50).default([]),
        ignore_own_workflow: z.boolean().default(true),
        botfault: z
          .object({
            hold_while: z
              .array(z.string().min(1))
              .default(["flaky", "infra", "missing_context", "code_bug", "dependency"]),
            human_on: z
              .array(z.string().min(1))
              .default(["unknown", "setup", "scope_rejected", "review_rejected", "duplicate"]),
            closed_no_decision: z
              .array(z.string().min(1))
              .default(["scope_rejected", "review_rejected", "duplicate", "abandoned"]),
            struggle_bumps_lane: z
              .object({
                handbacks_used: z.number().int().nonnegative().max(20).default(1),
                to: z.enum(["light", "human"]).default("light"),
              })
              .strict()
              .default({ handbacks_used: 1, to: "light" }),
            max_handbacks: z.number().int().nonnegative().max(20).default(2),
            max_reruns: z.number().int().nonnegative().max(20).default(1),
            on_stale: z.enum(["human", "hold", "ignore"]).default("human"),
            label_prefix: z.string().min(1).max(40).default("agent-fail/"),
            budgets_from: z.enum(["botfault", "config"]).default("botfault"),
          })
          .strict()
          .default({
            hold_while: ["flaky", "infra", "missing_context", "code_bug", "dependency"],
            human_on: ["unknown", "setup", "scope_rejected", "review_rejected", "duplicate"],
            closed_no_decision: ["scope_rejected", "review_rejected", "duplicate", "abandoned"],
            struggle_bumps_lane: { handbacks_used: 1, to: "light" },
            max_handbacks: 2,
            max_reruns: 1,
            on_stale: "human",
            label_prefix: "agent-fail/",
            budgets_from: "botfault",
          }),
      })
      .strict()
      .default({
        require: "green",
        ignore_checks: [],
        ignore_own_workflow: true,
        botfault: {
          hold_while: ["flaky", "infra", "missing_context", "code_bug", "dependency"],
          human_on: ["unknown", "setup", "scope_rejected", "review_rejected", "duplicate"],
          closed_no_decision: ["scope_rejected", "review_rejected", "duplicate", "abandoned"],
          struggle_bumps_lane: { handbacks_used: 1, to: "light" },
          max_handbacks: 2,
          max_reruns: 1,
          on_stale: "human",
          label_prefix: "agent-fail/",
          budgets_from: "botfault",
        },
      }),
    review: z
      .object({
        reviewers_from: z.enum(["CODEOWNERS", "none"]).default("CODEOWNERS"),
        fallback: z.array(z.string().min(1)).max(20).default([]),
        light: z
          .object({ count: z.number().int().min(1).max(10).default(1) })
          .strict()
          .default({ count: 1 }),
        human: z
          .object({
            count: z.number().int().min(1).max(10).default(2),
            require_code_owner: z.boolean().default(true),
          })
          .strict()
          .default({ count: 2, require_code_owner: true }),
        exclude: z.array(z.string().min(1)).max(50).default([]),
        exclude_bots: z.boolean().default(true),
        requester_from: z
          .array(z.enum(["assignee", "coauthor", "author"]))
          .default(["assignee", "coauthor"]),
      })
      .strict()
      .default({
        reviewers_from: "CODEOWNERS",
        fallback: [],
        light: { count: 1 },
        human: { count: 2, require_code_owner: true },
        exclude: [],
        exclude_bots: true,
        requester_from: ["assignee", "coauthor"],
      }),
    audit: z
      .object({
        sample_rate: z.number().min(0).max(1).default(0.1),
        artifact: z.boolean().default(true),
        keep_comment_history: z.boolean().default(true),
      })
      .strict()
      .default({ sample_rate: 0.1, artifact: true, keep_comment_history: true }),
  })
  .strict();

export interface RequiredCheck {
  name: string;
  /** GitHub App slug. A job with the same name from another app does not count. */
  app: string;
}

export interface AgentPolicy {
  maxLane: Lane;
  requireChecks: RequiredCheck[];
  excludeRequester: boolean;
}

export interface ReviewsortConfig {
  version: 1;
  mode: "shadow" | "live";
  identity: {
    from: "botfault" | "local";
    botfaultConfig: string;
    /** Present when the reviewsort file itself carries a detect block. */
    detect: DetectConfig | null;
  };
  lanes: {
    labels: Record<Lane, string>;
    fork: string;
    defaultLane: Lane;
  };
  signals: {
    size: {
      ignore: string[];
      autoMaxLines: number;
      autoMaxFiles: number;
      lightMaxLines: number;
      lightMaxFiles: number;
    };
    sensitivePaths: string[];
    tests: {
      testGlobs: string[];
      sourceGlobs: string[];
      deletedOrSkipped: Lane;
      sourceWithoutTests: Lane;
    };
    dependencies: {
      manifestGlobs: string[];
      onChange: Lane;
    };
  };
  agents: Record<string, AgentPolicy>;
  ci: {
    ignoreChecks: string[];
    ignoreOwnWorkflow: boolean;
    botfault: {
      holdWhile: string[];
      humanOn: string[];
      closedNoDecision: string[];
      struggle: { handbacksUsed: number; to: Lane };
      maxHandbacks: number;
      maxReruns: number;
      onStale: "human" | "hold" | "ignore";
      labelPrefix: string;
      budgetsFrom: "botfault" | "config";
    };
  };
  review: {
    reviewersFrom: "CODEOWNERS" | "none";
    fallback: string[];
    lightCount: number;
    humanCount: number;
    requireCodeOwner: boolean;
    exclude: string[];
    excludeBots: boolean;
    requesterFrom: ("assignee" | "coauthor" | "author")[];
  };
  audit: {
    sampleRate: number;
    artifact: boolean;
    keepCommentHistory: boolean;
  };
}

export interface BotfaultSideConfig {
  detect: DetectConfig;
  maxHandbacks: number | null;
  maxReruns: number | null;
  labelPrefix: string | null;
}

export function parseConfig(text: string): ReviewsortConfig {
  let raw: unknown;
  try {
    raw = load(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`YAML parse error: ${message}`);
  }
  if (!isRecord(raw)) throw new ConfigError("reviewsort config must be a YAML mapping");
  if (raw.version === "1") raw.version = 1;
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) throw new ConfigError(formatIssues(parsed.error));
  return finalize(parsed.data);
}

export function parseBotfaultSideConfig(text: string): BotfaultSideConfig {
  let raw: unknown;
  try {
    raw = load(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`botfault config YAML parse error: ${message}`);
  }
  if (!isRecord(raw)) throw new ConfigError("botfault config must be a YAML mapping");
  const detectRaw = isRecord(raw.detect) ? raw.detect : {};
  const detectParsed = detectSchema.safeParse(detectRaw);
  if (!detectParsed.success) throw new ConfigError(formatIssues(detectParsed.error));
  const budget = isRecord(raw.budget) ? raw.budget : {};
  const labels = isRecord(raw.labels) ? raw.labels : {};
  return {
    detect: withDefaultAgentNames(detectParsed.data),
    maxHandbacks: numberOrNull(budget.max_handbacks_per_pr),
    maxReruns: numberOrNull(budget.max_reruns_per_pr),
    labelPrefix: typeof labels.prefix === "string" ? labels.prefix : null,
  };
}

export function botfaultDefaultDetect(): DetectConfig {
  return {
    authors: [...BOTFAULT_DEFAULT_AUTHORS],
    branch_prefixes: [...BOTFAULT_DEFAULT_PREFIXES],
    body_signatures: [...BOTFAULT_DEFAULT_SIGNATURES],
    commit_trailers: [...BOTFAULT_DEFAULT_TRAILERS],
    agent_names: Object.fromEntries(
      Object.entries(BOTFAULT_DEFAULT_AGENT_NAMES).map(([name, patterns]) => [name, [...patterns]]),
    ),
  };
}

export function builtinFloorGlobs(configPath: string, botfaultConfigPath: string): { pattern: string; kind: string }[] {
  const rows = [
    { pattern: ".github/workflows/**", kind: "workflow" },
    { pattern: "**/CODEOWNERS", kind: "codeowners" },
    { pattern: ".github/reviewsort.yml", kind: "reviewsort-config" },
    { pattern: configPath, kind: "reviewsort-config" },
    { pattern: ".github/botfault.yml", kind: "botfault-config" },
    { pattern: botfaultConfigPath, kind: "botfault-config" },
    { pattern: "**/AGENTS.md", kind: "instructions" },
    { pattern: "**/CLAUDE.md", kind: "instructions" },
    { pattern: "**/CLAUDE*.md", kind: "instructions" },
    { pattern: "**/GEMINI.md", kind: "instructions" },
    { pattern: "**/.cursorrules", kind: "instructions" },
    { pattern: "**/.windsurfrules", kind: "instructions" },
    { pattern: ".cursor/**", kind: "instructions" },
    { pattern: ".claude/settings.json", kind: "instructions" },
    { pattern: "**/.claude/settings.json", kind: "instructions" },
    { pattern: ".claude/**", kind: "instructions" },
    { pattern: "**/.claude/**", kind: "instructions" },
    { pattern: ".mcp.json", kind: "instructions" },
    { pattern: "**/.mcp.json", kind: "instructions" },
    { pattern: ".github/prompts/**", kind: "instructions" },
    { pattern: "**/.github/prompts/**", kind: "instructions" },
    { pattern: ".github/copilot-instructions.md", kind: "instructions" },
    { pattern: "**/.github/copilot-instructions.md", kind: "instructions" },
    { pattern: ".github/instructions/*.instructions.md", kind: "instructions" },
    { pattern: "**/.github/instructions/*.instructions.md", kind: "instructions" },
    { pattern: ".github/instructions/**/*.instructions.md", kind: "instructions" },
    { pattern: "**/dependabot.yml", kind: "build" },
    { pattern: "**/dependabot.yaml", kind: "build" },
    { pattern: "**/Makefile", kind: "build" },
    { pattern: ".github/actions/**", kind: "action" },
    { pattern: "**/.github/actions/**", kind: "action" },
    { pattern: "**/action.yml", kind: "action" },
    { pattern: "**/action.yaml", kind: "action" },
    { pattern: "**/Dockerfile", kind: "build" },
    { pattern: "**/Dockerfile.*", kind: "build" },
  ];
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (!row.pattern || seen.has(row.pattern)) return false;
    seen.add(row.pattern);
    return true;
  });
}

type Parsed = z.infer<typeof configSchema>;

function finalize(data: Parsed): ReviewsortConfig {
  const globs = [
    ...data.signals.size.ignore,
    ...data.signals.sensitive_paths,
    ...data.signals.tests.test_globs,
    ...data.signals.tests.source_globs,
    ...data.signals.dependencies.manifest_globs,
  ];
  for (const glob of globs) {
    if (!isSafeGlob(glob)) {
      throw new ConfigError(
        `glob ${JSON.stringify(glob)} is empty or negated. Negated globs would loosen a floor and are rejected.`,
      );
    }
  }
  if (data.signals.size.auto_max_lines > data.signals.size.light_max_lines) {
    throw new ConfigError("signals.size.auto_max_lines cannot be higher than light_max_lines");
  }
  if (data.signals.size.auto_max_files > data.signals.size.light_max_files) {
    throw new ConfigError("signals.size.auto_max_files cannot be higher than light_max_files");
  }
  if (data.signals.tests.deleted_or_skipped_tests === "auto_eligible") {
    throw new ConfigError("signals.tests.deleted_or_skipped_tests cannot be auto_eligible");
  }
  const labels = [
    data.lanes.labels.auto_eligible,
    data.lanes.labels.light,
    data.lanes.labels.human,
    data.lanes.fork,
  ];
  if (new Set(labels).size !== labels.length) {
    throw new ConfigError("lane labels must be distinct, including the fork label");
  }
  for (const handle of [...data.review.fallback, ...data.review.exclude]) {
    if (!handle.startsWith("@")) {
      throw new ConfigError(`reviewer handle ${handle} must start with @`);
    }
  }
  const defaultRaw = data.agents.default;
  const defaultPolicy: AgentPolicy = {
    maxLane: defaultRaw?.max_lane ?? "light",
    requireChecks: (defaultRaw?.require_checks ?? []).map((check) => ({ ...check })),
    excludeRequester: defaultRaw?.exclude_requester_from_reviewers ?? false,
  };
  const agents: Record<string, AgentPolicy> = { default: defaultPolicy };
  for (const [name, raw] of Object.entries(data.agents)) {
    if (name === "default") continue;
    const maxLane = raw.max_lane ?? defaultPolicy.maxLane;
    if (!isLane(maxLane)) throw new ConfigError(`agents.${name}.max_lane is not a lane`);
    agents[name] = {
      maxLane,
      requireChecks: (raw.require_checks ?? defaultPolicy.requireChecks).map((check) => ({ ...check })),
      excludeRequester: raw.exclude_requester_from_reviewers ?? defaultPolicy.excludeRequester,
    };
  }
  return {
    version: 1,
    mode: data.mode,
    identity: {
      from: data.identity.from,
      botfaultConfig: data.identity.botfault_config,
      detect: data.identity.detect ? withDefaultAgentNames(data.identity.detect) : null,
    },
    lanes: {
      labels: data.lanes.labels,
      fork: data.lanes.fork,
      defaultLane: data.lanes.default,
    },
    signals: {
      size: {
        ignore: data.signals.size.ignore,
        autoMaxLines: data.signals.size.auto_max_lines,
        autoMaxFiles: data.signals.size.auto_max_files,
        lightMaxLines: data.signals.size.light_max_lines,
        lightMaxFiles: data.signals.size.light_max_files,
      },
      sensitivePaths: data.signals.sensitive_paths,
      tests: {
        testGlobs: data.signals.tests.test_globs,
        sourceGlobs: data.signals.tests.source_globs,
        deletedOrSkipped: data.signals.tests.deleted_or_skipped_tests,
        sourceWithoutTests: data.signals.tests.source_without_tests,
      },
      dependencies: {
        manifestGlobs: data.signals.dependencies.manifest_globs,
        onChange: data.signals.dependencies.on_change,
      },
    },
    agents,
    ci: {
      ignoreChecks: data.ci.ignore_checks,
      ignoreOwnWorkflow: data.ci.ignore_own_workflow,
      botfault: {
        holdWhile: data.ci.botfault.hold_while,
        humanOn: data.ci.botfault.human_on,
        closedNoDecision: data.ci.botfault.closed_no_decision,
        struggle: {
          handbacksUsed: data.ci.botfault.struggle_bumps_lane.handbacks_used,
          to: data.ci.botfault.struggle_bumps_lane.to,
        },
        maxHandbacks: data.ci.botfault.max_handbacks,
        maxReruns: data.ci.botfault.max_reruns,
        onStale: data.ci.botfault.on_stale,
        labelPrefix: data.ci.botfault.label_prefix.endsWith("/")
          ? data.ci.botfault.label_prefix
          : `${data.ci.botfault.label_prefix}/`,
        budgetsFrom: data.ci.botfault.budgets_from,
      },
    },
    review: {
      reviewersFrom: data.review.reviewers_from,
      fallback: data.review.fallback,
      lightCount: data.review.light.count,
      humanCount: data.review.human.count,
      requireCodeOwner: data.review.human.require_code_owner,
      exclude: data.review.exclude,
      excludeBots: data.review.exclude_bots,
      requesterFrom: data.review.requester_from,
    },
    audit: {
      sampleRate: data.audit.sample_rate,
      artifact: data.audit.artifact,
      keepCommentHistory: data.audit.keep_comment_history,
    },
  };
}

function withDefaultAgentNames(detect: z.infer<typeof detectSchema>): DetectConfig {
  return {
    authors: detect.authors,
    branch_prefixes: detect.branch_prefixes,
    body_signatures: detect.body_signatures,
    commit_trailers: detect.commit_trailers,
    agent_names: { ...BOTFAULT_DEFAULT_AGENT_NAMES, ...detect.agent_names },
  };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
