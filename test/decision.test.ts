import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { detectAgent } from "../src/detect.js";
import { auditSample, decisionStrictness, evaluate, type EvaluationInput } from "../src/decision.js";
import { fixtures, HEAD, type DecisionFixture } from "./fixtures/cases.js";

const config = parseConfig(readFileSync(".github/reviewsort.yml", "utf8"));
config.audit.sampleRate = 0;
const detect = config.identity.detect;
if (!detect) throw new Error("example config is missing a detect block");

function run(fixture: DecisionFixture) {
  const agentInfo = detectAgent(
    {
      authorLogin: fixture.author ?? "octocat",
      branch: fixture.branch ?? "feature/docs",
      body: fixture.body ?? "",
      commitMessages: [],
    },
    detect!,
  );
  const input: EvaluationInput = {
    config,
    configPath: ".github/reviewsort.yml",
    headSha: HEAD,
    draft: fixture.draft ?? false,
    fork: fixture.fork ?? false,
    closed: fixture.closed ?? false,
    filesTruncated: fixture.truncated ?? false,
    files: fixture.files ?? [],
    checks: fixture.checks ?? [],
    statuses: [],
    ignoreChecks: ["review-routing"],
    agent:
      fixture.identityUnknown || !agentInfo
        ? null
        : { name: agentInfo.name, detectedBy: agentInfo.detected_by, source: "local" },
    botfault: fixture.botfault ?? null,
    botfaultStale: fixture.stale ?? false,
    configReadable: fixture.configReadable ?? true,
    identityUnknown: fixture.identityUnknown ?? false,
    codeownersState: fixture.codeowners ?? "ok",
  };
  return evaluate(input);
}

describe("decision fixtures", () => {
  it("has at least 30 decision cases", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(30);
  });

  it.each(fixtures.map((fixture) => [fixture.name, fixture] as const))("%s", (_name, fixture) => {
    const decision = run(fixture);
    expect(decision.kind === "hold", fixture.name).toBe(fixture.expect.hold);
    expect(decision.kind === "no_decision", fixture.name).toBe(fixture.expect.noDecision ?? false);
    expect(decision.kind === "lane" ? decision.lane : null, fixture.name).toBe(fixture.expect.lane);
    if (fixture.expect.laneWithout) {
      expect(decision.kind === "lane" ? decision.laneWithoutStruggleBump : null).toBe(fixture.expect.laneWithout);
    }
    const blob = decision.reasons.join("\n");
    for (const part of fixture.expect.reasonIncludes) {
      expect(blob, part).toContain(part);
    }
  });

  it("evaluates an example pulls.listFiles and checks payload", () => {
    const files = JSON.parse(readFileSync("test/fixtures/payloads/list-files.json", "utf8")) as {
      filename: string;
      status: string;
      additions: number;
      deletions: number;
      patch?: string;
    }[];
    const checks = JSON.parse(readFileSync("test/fixtures/payloads/check-runs.json", "utf8")) as {
      check_runs: { name: string; status: string; conclusion: string; app?: { slug?: string } }[];
    };
    const decision = run({
      name: "example payload",
      files: files.map((file) => ({
        filename: file.filename,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        patch: file.patch ?? null,
      })),
      checks: checks.check_runs.map((check) => ({
        name: check.name,
        status: check.status,
        conclusion: check.conclusion,
        app: check.app?.slug ?? null,
      })),
      author: "octocat",
      branch: "feature/docs",
      expect: { lane: "light", hold: false, reasonIncludes: [] },
    });
    expect(decision.kind).toBe("lane");
    if (decision.kind === "lane") expect(decision.lane).toBe("light");
    expect(decision.signals.find((signal) => signal.id === "size")?.value).toEqual({ lines: 63, files: 2 });
  });
});

describe("audit sample", () => {
  it("is deterministic and rate 0 never selects", () => {
    expect(auditSample(HEAD, 0)).toBe(false);
    expect(auditSample(HEAD, 1)).toBe(true);
    expect(auditSample(HEAD, 0.1)).toBe(auditSample(HEAD, 0.1));
  });

  it("sends a sampled auto-eligible pull request to light", () => {
    let sampled = "";
    for (let i = 0; i < 200; i += 1) {
      const sha = `sample-${i}-${"a".repeat(20)}`;
      if (auditSample(sha, 0.5)) {
        sampled = sha;
        break;
      }
    }
    expect(sampled).not.toBe("");
    const optedIn = fixtures.find((fixture) => fixture.name.startsWith("opted-in agent"))!;
    const base = run(optedIn);
    expect(base.kind).toBe("lane");
    if (base.kind === "lane") expect(base.lane).toBe("light");
    const configCopy = parseConfig(readFileSync(".github/reviewsort.yml", "utf8"));
    configCopy.audit.sampleRate = 1;
    configCopy.lanes.defaultLane = "auto_eligible";
    const decision = evaluate({
      ...inputFor(optedIn),
      config: configCopy,
      headSha: sampled,
    });
    expect(decision.kind).toBe("lane");
    if (decision.kind !== "lane") return;
    expect(decision.lane).toBe("light");
    expect(decision.auditSampled).toBe(true);
    expect(decision.reasons.join("\n")).toContain("audit sample");
  });
});

describe("trace", () => {
  it("records identity once", () => {
    const known = run(fixtures.find((fixture) => fixture.name.startsWith("four line"))!);
    const unknown = run(fixtures.find((fixture) => fixture.name.startsWith("unknown identity"))!);
    expect(known.trace.filter((entry) => entry.rule === "identity:unknown")).toEqual([
      { rule: "identity:unknown", matched: false },
    ]);
    expect(unknown.trace.filter((entry) => entry.rule === "identity:unknown")).toEqual([
      { rule: "identity:unknown", matched: true, raises_to: "human" },
    ]);
  });
});

describe("default floor and max lane", () => {
  function withDefault(lane: "auto_eligible" | "light") {
    const copy = parseConfig(readFileSync(".github/reviewsort.yml", "utf8"));
    copy.audit.sampleRate = 0;
    copy.lanes.defaultLane = lane;
    return copy;
  }

  it("reaches auto-eligible only when the default is auto-eligible too", () => {
    const fixture = fixtures.find((item) => item.name.startsWith("opted-in agent"))!;
    const decision = evaluate({ ...inputFor(fixture), config: withDefault("auto_eligible") });
    expect(decision.kind === "lane" && decision.lane).toBe("auto_eligible");
  });

  it("raises one hand-back from auto-eligible to light when the default allows auto", () => {
    const fixture = fixtures.find((item) => item.name.startsWith("opted-in agent"))!;
    const decision = evaluate({
      ...inputFor(fixture),
      config: withDefault("auto_eligible"),
      botfault: {
        cause: "code_bug",
        confidence: 0.9,
        handbacksUsed: 1,
        rerunsUsed: 0,
        headSha: HEAD,
        fresh: true,
        source: "step_output",
      },
    });
    expect(decision.kind).toBe("lane");
    if (decision.kind !== "lane") return;
    expect(decision.laneWithoutStruggleBump).toBe("auto_eligible");
    expect(decision.lane).toBe("light");
    expect(decision.reasons.join("\n")).toContain("one botfault hand-back");
  });

  it("raises copilot to light when the default is auto-eligible", () => {
    const fixture = fixtures.find((item) => item.name.startsWith("copilot on a small"))!;
    const decision = evaluate({ ...inputFor(fixture), config: withDefault("auto_eligible") });
    expect(decision.kind === "lane" && decision.lane).toBe("light");
    expect(decision.reasons.join("\n")).toContain("limited to light");
  });
});

function inputFor(fixture: DecisionFixture): EvaluationInput {
  const decisionInput = run(fixture);
  void decisionInput;
  const agentInfo = detectAgent(
    {
      authorLogin: fixture.author ?? "octocat",
      branch: fixture.branch ?? "feature/docs",
      body: fixture.body ?? "",
      commitMessages: [],
    },
    detect!,
  );
  return {
    config,
    configPath: ".github/reviewsort.yml",
    headSha: HEAD,
    draft: false,
    fork: false,
    closed: false,
    filesTruncated: false,
    files: fixture.files ?? [],
    checks: fixture.checks ?? [],
    statuses: [],
    ignoreChecks: ["review-routing"],
    agent: agentInfo ? { name: agentInfo.name, detectedBy: agentInfo.detected_by, source: "local" } : null,
    botfault: null,
    botfaultStale: false,
    configReadable: true,
    identityUnknown: false,
    codeownersState: "ok",
  };
}

describe("ratchet", () => {
  it("a loosened pull-request copy of the config is not what the decision reads", () => {
    const base = parseConfig(readFileSync(".github/reviewsort.yml", "utf8"));
    base.audit.sampleRate = 0;
    const loosened = parseConfig(readFileSync(".github/reviewsort.yml", "utf8"));
    loosened.signals.size.autoMaxLines = 1_000_000;
    loosened.signals.size.lightMaxLines = 1_000_000;
    loosened.signals.sensitivePaths = [];
    loosened.audit.sampleRate = 0;
    const files = [
      {
        filename: ".github/reviewsort.yml",
        status: "modified",
        additions: 2,
        deletions: 1,
        patch: "@@\n-auto_max_lines: 80\n+auto_max_lines: 1000000\n",
        previousFilename: null,
      },
      {
        filename: "src/auth/session.ts",
        status: "modified",
        additions: 10,
        deletions: 0,
        patch: "@@\n+export const session = true;\n",
        previousFilename: null,
      },
    ];
    const shared = {
      configPath: ".github/reviewsort.yml",
      headSha: HEAD,
      draft: false,
      fork: false,
      closed: false,
      filesTruncated: false,
      files,
      checks: [{ name: "CI", status: "completed", conclusion: "success" }],
      statuses: [],
      ignoreChecks: [],
      agent: null,
      botfault: null,
      botfaultStale: false,
      configReadable: true,
      identityUnknown: false,
      codeownersState: "ok" as const,
    };
    const baseDecision = evaluate({ ...shared, config: base });
    const loosenedDecision = evaluate({ ...shared, config: loosened });
    expect(baseDecision.kind).toBe("lane");
    expect(loosenedDecision.kind).toBe("lane");
    if (baseDecision.kind === "lane") expect(baseDecision.lane).toBe("human");
    if (loosenedDecision.kind === "lane") expect(loosenedDecision.lane).toBe("human");
  });

  it("ranks holds with human so a red CI result is never looser", () => {
    const green = run(fixtures.find((fixture) => fixture.name.startsWith("small human"))!);
    const red = run(fixtures.find((fixture) => fixture.name === "red with no botfault record holds")!);
    expect(decisionStrictness(red)).toBeGreaterThanOrEqual(decisionStrictness(green));
  });
});
