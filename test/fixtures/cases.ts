import type { BotfaultVerdict, CheckRun, FileChange } from "../../src/decision.js";

export const HEAD = "9f2c1ab9f2c1ab9f2c1ab9f2c1ab9f2c1ab9f2c1";

export interface Expectation {
  lane: "auto_eligible" | "light" | "human" | null;
  hold: boolean;
  noDecision?: boolean;
  reasonIncludes: string[];
  laneWithout?: "auto_eligible" | "light" | "human" | null;
}

export interface DecisionFixture {
  name: string;
  files?: FileChange[];
  checks?: CheckRun[];
  author?: string;
  branch?: string;
  body?: string;
  draft?: boolean;
  fork?: boolean;
  closed?: boolean;
  truncated?: boolean;
  botfault?: BotfaultVerdict | null;
  stale?: boolean;
  configReadable?: boolean;
  identityUnknown?: boolean;
  codeowners?: "ok" | "missing" | "unreadable";
  expect: Expectation;
}

const green: CheckRun[] = [{ name: "CI", status: "completed", conclusion: "success" }];
const rabbit: CheckRun[] = [
  ...green,
  { name: "coderabbit", status: "completed", conclusion: "success", app: "coderabbitai" },
];
const red: CheckRun[] = [{ name: "CI", status: "completed", conclusion: "failure" }];

function file(
  filename: string,
  additions = 10,
  deletions = 0,
  patch: string | null = "@@\n+const value = 1;\n",
  status = "modified",
): FileChange {
  return { filename, status, additions, deletions, patch, previousFilename: null };
}

function removed(filename: string): FileChange {
  return file(filename, 0, 20, "@@\n-it(\"gone\", () => {});\n", "removed");
}

function many(count: number, additions = 1): FileChange[] {
  return Array.from({ length: count }, (_, index) => file(`src/f${index}.ts`, additions, 0, "@@\n+const n = 1;\n"));
}

function verdict(
  cause: string,
  handbacksUsed = 0,
  rerunsUsed = 0,
  fresh = true,
): BotfaultVerdict {
  return {
    cause,
    confidence: 0.9,
    handbacksUsed,
    rerunsUsed,
    headSha: fresh ? HEAD : "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    fresh,
    source: "step_output",
  };
}

const srcAndTest = [
  file("src/api/routes.ts", 40, 11),
  file("src/api/routes.test.ts", 12, 0, "@@\n+it(\"covers the route\", () => {\n+  expect(true).toBe(true);\n+});\n"),
];

export const fixtures: DecisionFixture[] = [
  {
    name: "small human docs change uses the default lane",
    files: [file("README.md", 12, 2)],
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "four line human readme uses the default lane",
    files: [file("README.md", 4, 0, "@@\n+a\n+b\n+c\n+d\n")],
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "source without tests is light",
    files: [file("src/app.ts", 20, 2)],
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["no test file"] },
  },
  {
    name: "source with tests under the auto caps uses the default lane for a human",
    files: srcAndTest,
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "copilot on a small diff uses the default lane",
    files: srcAndTest,
    checks: rabbit,
    author: "copilot-swe-agent[bot]",
    branch: "copilot/fix-route",
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "opted-in agent stays at the default lane",
    files: srcAndTest,
    checks: rabbit,
    branch: "claude/fix-route",
    author: "octocat",
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "missing required check is not auto-eligible",
    files: srcAndTest,
    checks: green,
    branch: "claude/fix-route",
    expect: { lane: "light", hold: false, reasonIncludes: ["coderabbit", "not auto-eligible"] },
  },
  {
    name: "neutral required check blocks auto",
    files: srcAndTest,
    checks: [...green, { name: "coderabbit", status: "completed", conclusion: "neutral", app: "coderabbitai" }],
    branch: "claude/fix-route",
    expect: { lane: "light", hold: false, reasonIncludes: ["did not succeed"] },
  },
  {
    name: "one hand-back does not loosen an agent already at the default lane",
    files: srcAndTest,
    checks: rabbit,
    branch: "claude/fix-route",
    botfault: verdict("code_bug", 1),
    expect: {
      lane: "light",
      hold: false,
      laneWithout: "light",
      reasonIncludes: ["default lane"],
    },
  },
  {
    name: "size above the auto caps is light",
    files: [file("src/app.ts", 90, 20), file("src/app.test.ts", 10, 0)],
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["above the auto caps"] },
  },
  {
    name: "size above the light caps is human",
    files: [file("src/app.ts", 420, 30), file("src/app.test.ts", 5, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["above the light caps"] },
  },
  {
    name: "too many files is human",
    files: many(21),
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["above the light caps"] },
  },
  {
    name: "migration path is human",
    files: [file("db/migrations/001.sql", 8, 0), file("src/app.test.ts", 4, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["sensitive path", "migrations"] },
  },
  {
    name: "auth path is human",
    files: [file("src/auth/login.ts", 8, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["sensitive path"] },
  },
  {
    name: "terraform is human",
    files: [file("modules/vpc.tf", 15, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["sensitive path"] },
  },
  {
    name: "infra directory is human",
    files: [file("infra/main.tf", 15, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["sensitive path"] },
  },
  {
    name: "workflow file is a hard floor",
    files: [file(".github/workflows/ci.yml", 4, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["workflow file"] },
  },
  {
    name: "CODEOWNERS change is a hard floor",
    files: [file(".github/CODEOWNERS", 1, 1)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["CODEOWNERS"] },
  },
  {
    name: "reviewsort config change is a hard floor",
    files: [file(".github/reviewsort.yml", 3, 1, "@@\n-auto_max_lines: 80\n+auto_max_lines: 100000\n")],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["Reviewsort config"] },
  },
  {
    name: "botfault config change is a hard floor",
    files: [file(".github/botfault.yml", 2, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["botfault config"] },
  },
  {
    name: "AGENTS.md is a hard floor",
    files: [file("AGENTS.md", 6, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "CLAUDE.md is a hard floor",
    files: [file("CLAUDE.md", 6, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "action.yml is a hard floor",
    files: [file("action.yml", 4, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["action definition"] },
  },
  {
    name: "Dockerfile is a hard floor",
    files: [file("Dockerfile", 4, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["action definition"] },
  },
  {
    name: "cursor rules are a hard floor",
    files: [file(".cursor/rules/review.mdc", 4, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "deleted test is human",
    files: [file("src/app.ts", 5, 0), removed("src/app.test.ts")],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["deleted"] },
  },
  {
    name: "added it.skip is human",
    files: [file("src/app.test.ts", 3, 0, "@@\n+it.skip(\"later\", () => {\n+  expect(1).toBe(1);\n+});\n")],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["skip marker"] },
  },
  {
    name: "added xit is human",
    files: [file("test/app.spec.js", 2, 0, "@@\n+xit(\"later\", () => {});\n")],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["skip marker"] },
  },
  {
    name: "added pytest skip is human",
    files: [file("tests/test_api.py", 3, 0, "@@\n+@pytest.mark.skip\n+def test_api():\n+    assert True\n")],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["skip marker"] },
  },
  {
    name: "missing test patch is human",
    files: [file("src/app.test.ts", 10, 0, null)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["not available"] },
  },
  {
    name: "package.json change is light",
    files: [file("package.json", 2, 1, "@@\n-    \"zod\": \"1\"\n+    \"zod\": \"2\"\n")],
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["manifest", "package.json"] },
  },
  {
    name: "go.mod change is light",
    files: [file("go.mod", 1, 1)],
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["manifest"] },
  },
  {
    name: "Cargo.toml change is light",
    files: [file("Cargo.toml", 1, 0)],
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["manifest"] },
  },
  {
    name: "requirements change is light",
    files: [file("requirements-dev.txt", 1, 0)],
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["manifest"] },
  },
  {
    name: "lockfile only uses the default lane",
    files: [file("package-lock.json", 400, 20)],
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "ignored dist files do not count as size",
    files: [file("dist/index.js", 5000, 0)],
    checks: green,
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "draft is a hold",
    files: srcAndTest,
    checks: green,
    draft: true,
    expect: { lane: null, hold: true, reasonIncludes: ["draft"] },
  },
  {
    name: "red code_bug with hand-backs left asks nobody",
    files: srcAndTest,
    checks: red,
    branch: "claude/fix-route",
    botfault: verdict("code_bug", 0),
    expect: { lane: null, hold: true, reasonIncludes: ["code_bug", "hand-backs left", "nobody was requested"] },
  },
  {
    name: "red code_bug with hand-backs used up is human",
    files: srcAndTest,
    checks: red,
    branch: "claude/fix-route",
    botfault: verdict("code_bug", 2),
    expect: { lane: "human", hold: false, reasonIncludes: ["hand-backs are used up"] },
  },
  {
    name: "red flaky before the rerun is a hold",
    files: srcAndTest,
    checks: red,
    botfault: verdict("flaky", 0, 0),
    expect: { lane: null, hold: true, reasonIncludes: ["flaky", "nobody was requested"] },
  },
  {
    name: "red flaky after the rerun is human",
    files: srcAndTest,
    checks: red,
    botfault: verdict("flaky", 0, 1),
    expect: { lane: "human", hold: false, reasonIncludes: ["rerun was already used"] },
  },
  {
    name: "red infra before the rerun is a hold",
    files: [file("README.md", 2, 0)],
    checks: red,
    botfault: verdict("infra", 0, 0),
    expect: { lane: null, hold: true, reasonIncludes: ["infra"] },
  },
  {
    name: "unknown cause is human",
    files: srcAndTest,
    checks: red,
    botfault: verdict("unknown"),
    expect: { lane: "human", hold: false, reasonIncludes: ["unknown"] },
  },
  {
    name: "setup cause is human",
    files: srcAndTest,
    checks: red,
    botfault: verdict("setup"),
    expect: { lane: "human", hold: false, reasonIncludes: ["setup"] },
  },
  {
    name: "red with no botfault record holds",
    files: srcAndTest,
    checks: red,
    expect: { lane: null, hold: true, reasonIncludes: ["not green", "nobody was requested"] },
  },
  {
    name: "pending CI holds",
    files: srcAndTest,
    checks: [{ name: "CI", status: "in_progress", conclusion: null }],
    expect: { lane: null, hold: true, reasonIncludes: ["pending"] },
  },
  {
    name: "missing CI holds",
    files: [file("README.md", 2, 0)],
    checks: [],
    expect: { lane: null, hold: true, reasonIncludes: ["no check runs"] },
  },
  {
    name: "red CI with a stale botfault record holds",
    files: srcAndTest,
    checks: red,
    branch: "claude/fix-route",
    botfault: verdict("code_bug", 1, 0, false),
    stale: true,
    expect: { lane: null, hold: true, reasonIncludes: ["not green", "nobody was requested"] },
  },
  {
    name: "stale botfault record is human",
    files: srcAndTest,
    checks: rabbit,
    branch: "claude/fix-route",
    botfault: verdict("code_bug", 1, 0, false),
    stale: true,
    expect: { lane: "human", hold: false, reasonIncludes: ["different commit"] },
  },
  {
    name: "truncated file list is human",
    files: [file("README.md", 1, 0)],
    checks: green,
    truncated: true,
    expect: { lane: "human", hold: false, reasonIncludes: ["3000"] },
  },
  {
    name: "fork is human",
    files: [file("README.md", 1, 0)],
    checks: green,
    fork: true,
    expect: { lane: "human", hold: false, reasonIncludes: ["Fork"] },
  },
  {
    name: "unreadable config is human",
    files: [file("README.md", 1, 0)],
    checks: green,
    configReadable: false,
    expect: { lane: "human", hold: false, reasonIncludes: ["could not be read"] },
  },
  {
    name: "unknown identity is human",
    files: srcAndTest,
    checks: rabbit,
    identityUnknown: true,
    expect: { lane: "human", hold: false, reasonIncludes: ["identity could not be determined"] },
  },
  {
    name: "missing CODEOWNERS on a sensitive path is human",
    files: [file("src/auth/login.ts", 4, 0)],
    checks: green,
    codeowners: "missing",
    expect: { lane: "human", hold: false, reasonIncludes: ["CODEOWNERS could not be read"] },
  },
  {
    name: "closed duplicate is record only",
    files: [file("README.md", 2, 0)],
    checks: red,
    closed: true,
    botfault: verdict("duplicate"),
    expect: { lane: null, hold: false, noDecision: true, reasonIncludes: ["no review was requested"] },
  },
  {
    name: "closed abandoned is record only",
    files: [file("README.md", 2, 0)],
    checks: red,
    closed: true,
    botfault: verdict("abandoned"),
    expect: { lane: null, hold: false, noDecision: true, reasonIncludes: ["abandoned"] },
  },
  {
    name: "sensitive path beats an open fix loop",
    files: [file("src/auth/login.ts", 8, 0)],
    checks: red,
    botfault: verdict("code_bug", 0),
    expect: { lane: "human", hold: false, reasonIncludes: ["sensitive path", "human"] },
  },
  {
    name: "green after a flaky rerun evaluates normally",
    files: srcAndTest,
    checks: rabbit,
    branch: "claude/fix-route",
    botfault: verdict("flaky", 0, 1),
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "cursor branch uses the default lane",
    files: srcAndTest,
    checks: green,
    branch: "cursor/reviewsort-v01",
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "skipped and success checks are green",
    files: [file("README.md", 4, 0)],
    checks: [
      { name: "CI", status: "completed", conclusion: "success" },
      { name: "nightly", status: "completed", conclusion: "skipped" },
    ],
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "the running workflow check is ignored when listed",
    files: [file("README.md", 4, 0)],
    checks: [
      { name: "CI", status: "completed", conclusion: "success" },
      { name: "review-routing", status: "in_progress", conclusion: null },
    ],
    expect: { lane: "light", hold: false, reasonIncludes: ["default lane"] },
  },
  {
    name: "body signature detects claude and still needs coderabbit",
    files: srcAndTest,
    checks: green,
    body: "Generated with Claude Code",
    expect: { lane: "light", hold: false, reasonIncludes: ["coderabbit", "not auto-eligible"] },
  },
  {
    name: "added it.only is a skipped test",
    files: [file("src/a.test.ts", 1, 1, "@@\n-it('a',()=>{})\n+it.only('a',()=>{})\n")],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["skip marker"] },
  },
  {
    name: "lowercase agents.md is a hard floor",
    files: [file("agents.md", 3, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "claude settings are a hard floor",
    files: [file(".claude/settings.json", 3, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "copilot instructions are a hard floor",
    files: [file(".github/copilot-instructions.md", 3, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "instruction files are a hard floor",
    files: [file(".github/instructions/x.instructions.md", 3, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "GEMINI.md is a hard floor",
    files: [file("GEMINI.md", 3, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "dependabot config is a hard floor",
    files: [file(".github/dependabot.yml", 3, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["build or action"] },
  },
  {
    name: "Makefile is a hard floor",
    files: [file("Makefile", 3, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["build or action"] },
  },
  {
    name: "a composite action is a hard floor",
    files: [file(".github/actions/setup/action.yml", 3, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["action definition"] },
  },
  {
    name: "windsurf rules are a hard floor",
    files: [file(".windsurfrules", 3, 0)],
    checks: green,
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "a required check from another app does not count",
    files: srcAndTest,
    checks: [
      ...green,
      { name: "coderabbit", status: "completed", conclusion: "success", app: "github-actions" },
    ],
    branch: "claude/fix-route",
    expect: { lane: "light", hold: false, reasonIncludes: ["not auto-eligible"] },
  },
  {
    name: "claude commands are a hard floor for an opted-in agent",
    files: [file(".claude/commands/x.md", 3, 0)],
    checks: rabbit,
    branch: "claude/fix-route",
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "claude local settings are a hard floor",
    files: [file(".claude/settings.local.json", 3, 0)],
    checks: rabbit,
    branch: "claude/fix-route",
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "CLAUDE.local.md is a hard floor",
    files: [file("CLAUDE.local.md", 3, 0)],
    checks: rabbit,
    branch: "claude/fix-route",
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "mcp.json is a hard floor",
    files: [file(".mcp.json", 3, 0)],
    checks: rabbit,
    branch: "claude/fix-route",
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
  {
    name: "github prompts are a hard floor",
    files: [file(".github/prompts/review.md", 3, 0)],
    checks: rabbit,
    branch: "claude/fix-route",
    expect: { lane: "human", hold: false, reasonIncludes: ["instruction file"] },
  },
];
