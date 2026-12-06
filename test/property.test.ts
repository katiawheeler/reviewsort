import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { decisionStrictness, evaluate, type EvaluationInput, type FileChange } from "../src/decision.js";

const config = parseConfig(readFileSync(".github/reviewsort.yml", "utf8"));
config.audit.sampleRate = 0;

const pool = [
  "src/app.ts",
  "src/app.test.ts",
  "lib/util.ts",
  "README.md",
  "docs/guide.md",
  "src/api/handler.ts",
  "src/api/handler.test.ts",
];

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function filesFrom(random: () => number, extra: string[] = []): FileChange[] {
  const chosen = pool.filter(() => random() > 0.45);
  const names = chosen.length > 0 ? chosen : ["README.md"];
  return [...names, ...extra].map((filename) => ({
    filename,
    status: "modified",
    additions: Math.floor(random() * 30),
    deletions: Math.floor(random() * 10),
    patch: "@@\n+const value = 1;\n",
    previousFilename: null,
  }));
}

function input(files: FileChange[], checksGreen: boolean, branch: string, _author: string): EvaluationInput {
  return {
    config,
    configPath: ".github/reviewsort.yml",
    headSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    draft: false,
    fork: false,
    closed: false,
    filesTruncated: false,
    files,
    checks: checksGreen
      ? [
          { name: "CI", status: "completed", conclusion: "success" },
          { name: "coderabbit", status: "completed", conclusion: "success", app: "coderabbitai" },
        ]
      : [{ name: "CI", status: "completed", conclusion: "failure" }],
    statuses: [],
    ignoreChecks: [],
    agent:
      branch.startsWith("copilot/") || branch.startsWith("claude/")
        ? {
            name: branch.startsWith("claude/") ? "claude-code" : "copilot",
            detectedBy: "branch_prefix",
            source: "local",
          }
        : null,
    botfault: null,
    botfaultStale: false,
    configReadable: true,
    identityUnknown: false,
    codeownersState: "ok",
  };
}

describe("decision properties", () => {
  it("adding a sensitive file never lowers the lane", () => {
    const random = rng(7);
    for (let i = 0; i < 40; i += 1) {
      const files = filesFrom(random);
      const before = evaluate(input(files, true, "feature/work", "octocat"));
      const after = evaluate(
        input([...files, sensitive(i)], true, "feature/work", "octocat"),
      );
      expect(decisionStrictness(after)).toBeGreaterThanOrEqual(decisionStrictness(before));
    }
  });

  it("flipping CI from green to red never lowers the lane", () => {
    const random = rng(11);
    for (let i = 0; i < 40; i += 1) {
      const files = filesFrom(random, i % 5 === 0 ? [`src/auth/case-${i}.ts`] : []);
      const green = evaluate(input(files, true, "feature/work", "octocat"));
      const red = evaluate(input(files, false, "feature/work", "octocat"));
      expect(decisionStrictness(red)).toBeGreaterThanOrEqual(decisionStrictness(green));
    }
  });

  it("an agent lane is never looser than the human lane for the same pull request", () => {
    const random = rng(19);
    for (let i = 0; i < 40; i += 1) {
      const files = filesFrom(random, i % 7 === 0 ? ["db/migrations/002.sql"] : []);
      const human = evaluate(input(files, true, "feature/work", "octocat"));
      const rulesOnly = evaluate({
        ...input(files, true, "feature/work", "octocat"),
        config: { ...config, lanes: { ...config.lanes, defaultLane: "auto_eligible" } },
      });
      const copilot = evaluate(input(files, true, "copilot/work", "copilot-swe-agent[bot]"));
      const claude = evaluate(input(files, true, "claude/work", "octocat"));
      expect(decisionStrictness(copilot)).toBeGreaterThanOrEqual(decisionStrictness(human));
      expect(decisionStrictness(claude)).toBeGreaterThanOrEqual(decisionStrictness(rulesOnly));
    }
  });

  it("adding a hand-back never lowers a green lane", () => {
    const files = filesFrom(rng(3));
    const plain = evaluate(input(files, true, "claude/work", "octocat"));
    const bumped = evaluate({
      ...input(files, true, "claude/work", "octocat"),
      botfault: {
        cause: "code_bug",
        confidence: 0.9,
        handbacksUsed: 1,
        rerunsUsed: 0,
        headSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        fresh: true,
        source: "step_output",
      },
    });
    expect(decisionStrictness(bumped)).toBeGreaterThanOrEqual(decisionStrictness(plain));
  });
});

function sensitive(index: number): FileChange {
  return {
    filename: `db/migrations/${index}.sql`,
    status: "added",
    additions: 4,
    deletions: 0,
    patch: "@@\n+select 1;\n",
    previousFilename: null,
  };
}

describe("config cannot express a looser agent", () => {
  it("rejects negated globs and unknown keys that would drop a floor", () => {
    expect(() =>
      parseConfig("version: 1\nsignals:\n  sensitive_paths:\n    - '!**/auth/**'\n"),
    ).toThrow(/negated/i);
    expect(() => parseConfig("version: 1\nhard_floors: false\n")).toThrow();
    expect(() =>
      parseConfig("version: 1\nagents:\n  claude-code:\n    max_lane: auto_eligible\n    auto_max_lines: 99999\n"),
    ).toThrow();
  });

  it("rejects an auto cap above the light cap", () => {
    expect(() =>
      parseConfig("version: 1\nsignals:\n  size:\n    auto_max_lines: 500\n    light_max_lines: 100\n"),
    ).toThrow(/auto_max_lines/);
  });

  it("rejects auto_eligible for deleted tests", () => {
    expect(() =>
      parseConfig("version: 1\nsignals:\n  tests:\n    deleted_or_skipped_tests: auto_eligible\n"),
    ).toThrow(/auto_eligible/);
  });
});
