import { execSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { evaluate } from "../src/decision.js";

const TAGLINE =
  "Decide how much human review an agent's pull request needs, and who should do it. Never approves or merges.";

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === "coverage" || entry === ".git") continue;
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) found.push(...filesUnder(path));
    else if (/\.(ts|yml|yaml|md|json)$/.test(entry) && entry !== "package-lock.json") found.push(path);
  }
  return found;
}

describe("project metadata", () => {
  it("uses the tagline in the readme, action, and package", () => {
    expect(readFileSync("README.md", "utf8")).toContain(TAGLINE);
    expect(readFileSync("package.json", "utf8")).toContain(`"description": "${TAGLINE}"`);
    expect(readFileSync("action.yml", "utf8")).toContain(`description: "${TAGLINE}"`);
  });

  it("does not mention an employer", () => {
    const blob = filesUnder(".").map((path) => readFileSync(path, "utf8")).join("\n").toLowerCase();
    expect(blob).not.toContain("van" + "ta");
  });

  it("has no action that approves, merges, or pushes", () => {
    const blob = filesUnder("src").map((path) => readFileSync(path, "utf8")).join("\n");
    expect(blob).not.toContain("pulls.merge");
    expect(blob).not.toContain("pulls.createReview");
    expect(blob).not.toContain("createOrUpdateFileContents");
    expect(blob).not.toContain("git push");
    expect(blob).not.toContain("/merges");
  });

  it("keeps fixture files, including logs, out of gitignore", () => {
    const gitignore = readFileSync(".gitignore", "utf8");
    expect(gitignore).not.toMatch(/^\*\.log$/m);
    const ignored = execSync("git check-ignore -v test/fixtures/keep.log test/fixtures/payloads/list-files.json || true", {
      encoding: "utf8",
    });
    expect(ignored).not.toContain("test/fixtures/keep.log");
    expect(ignored).not.toContain("list-files.json");
  });

  it("routes a changed log file to a lane", () => {
    const config = parseConfig(readFileSync(".github/reviewsort.yml", "utf8"));
    config.audit.sampleRate = 0;
    const decision = evaluate({
      config,
      configPath: ".github/reviewsort.yml",
      headSha: "9f2c1ab9f2c1ab9f2c1ab9f2c1ab9f2c1ab9f2c1",
      draft: false,
      fork: false,
      closed: false,
      filesTruncated: false,
      files: [
        {
          filename: "test/fixtures/keep.log",
          status: "modified",
          additions: 4,
          deletions: 0,
          patch: "+a\n+b\n+c\n+d\n",
          previousFilename: null,
        },
      ],
      checks: [{ name: "CI", status: "completed", conclusion: "success" }],
      statuses: [],
      ignoreChecks: [],
      agent: null,
      botfault: null,
      botfaultStale: false,
      configReadable: true,
      identityUnknown: false,
      codeownersState: "ok",
    });
    expect(decision.kind).toBe("lane");
    if (decision.kind === "lane") expect(decision.lane).toBe("light");
  });

  it("asks for read access to contents in the dogfood workflow", () => {
    const workflow = readFileSync(".github/workflows/reviewsort.yml", "utf8");
    expect(workflow).toContain("contents: read");
    expect(workflow).toContain("statuses: read");
    expect(workflow).not.toContain("contents: write");
    expect(workflow).toContain("mode: shadow");
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toContain("name: review-routing");
    expect(workflow).toContain("github.event.pull_request.head.ref");
    expect(workflow).toContain("github.event.workflow_run.head_branch");
    expect(workflow).toContain("github.event.check_suite.head_branch");
    expect(workflow).toContain("cancel-in-progress: false");
    expect(workflow).not.toContain("github.event.pull_request.number");
  });
});
