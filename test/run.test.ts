import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { runReviewsort } from "../src/run.js";
import { FakeGitHub } from "./fake-github.js";

const configText = readFileSync(".github/reviewsort.yml", "utf8");
const HEAD = "9f2c1ab9f2c1ab9f2c1ab9f2c1ab9f2c1ab9f2c1";
const BASE = "04be7d104be7d104be7d104be7d104be7d104be7";

function workflowRun(head = HEAD) {
  return {
    action: "completed",
    workflow_run: {
      id: 42,
      head_sha: head,
      pull_requests: [{ number: 412 }],
      head_commit: { message: "docs: clarify the readme" },
    },
  };
}

async function run(github: FakeGitHub, extra: Partial<Parameters<typeof runReviewsort>[0]> = {}) {
  const uploads: string[] = [];
  const result = await runReviewsort({
    eventName: "workflow_run",
    payload: workflowRun(),
    modeInput: "shadow",
    configPath: ".github/reviewsort.yml",
    actorLogin: "github-actions[bot]",
    workflowName: "review-routing",
    botfaultRecordText: "",
    artifactFallback: false,
    github,
    log: () => undefined,
    warn: () => undefined,
    writeSummary: async () => undefined,
    uploadRecord: async (_number, body) => {
      uploads.push(body);
    },
    now: () => new Date("2026-12-06T15:34:00Z"),
    ...extra,
  });
  return { result, uploads };
}

describe("run", () => {
  it("shadow mode makes exactly one write", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    const { result } = await run(github);
    expect(github.writes()).toEqual(["createComment"]);
    expect(result.outputs.hold).toBe("false");
    expect(result.outputs.lane).toBe("auto_eligible");
    expect(result.errors).toEqual([]);
    const comment = github.comments[0]?.body ?? "";
    expect(comment).toContain("<!-- reviewsort:sticky -->");
    expect(comment).toContain("AUTO-ELIGIBLE");
    expect(comment).not.toContain("botfault:sticky");
  });

  it("updates the existing sticky comment instead of creating another", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    github.comments.push({
      id: 7,
      userLogin: "github-actions[bot]",
      userType: "Bot",
      body: `<!-- reviewsort:sticky -->\nold\n<!-- reviewsort:history ${JSON.stringify({ decisions: [{ sha: "abc", lane: "hold" }] })} -->`,
    });
    await run(github);
    expect(github.writes()).toEqual(["updateComment"]);
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0]?.body).toContain("abc");
    expect(github.comments[0]?.body).toContain(HEAD);
  });

  it("does not trust a sticky comment written by the pull request author", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    github.comments.push({
      id: 3,
      userLogin: "octocat",
      userType: "User",
      body: "<!-- reviewsort:sticky --> spoofed",
    });
    await run(github);
    expect(github.writes()).toEqual(["createComment"]);
    expect(github.comments).toHaveLength(2);
  });

  it("reads config from the base sha and treats a config edit as human", async () => {
    const github = new FakeGitHub();
    const strict = configText;
    const loose = configText.replace("auto_max_lines: 80", "auto_max_lines: 1000000");
    github.files.set(`.github/reviewsort.yml@${BASE}`, strict);
    github.files.set(`.github/reviewsort.yml@${HEAD}`, loose);
    github.pullFiles = [
      {
        filename: ".github/reviewsort.yml",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@\n-auto_max_lines: 80\n+auto_max_lines: 1000000\n",
        previousFilename: null,
      },
    ];
    const { result } = await run(github);
    expect(result.outputs.lane).toBe("human");
    const refs = github.calls.filter((call) => call.startsWith("getFile:.github/reviewsort.yml"));
    expect(refs.some((call) => call.endsWith(BASE))).toBe(true);
    expect(refs.some((call) => call.endsWith(HEAD))).toBe(false);
  });

  it("writes a record and nothing else when the head moved", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    const { result, uploads } = await run(github, { payload: workflowRun("cccccccccccccccccccccccccccccccccccccccc") });
    expect(github.writes()).toEqual([]);
    expect(result.outputs.lane).toBe("skipped");
    expect(uploads).toHaveLength(1);
    expect(uploads[0]).toContain("head_moved");
  });

  it("hold asks nobody", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    github.checks = [{ name: "CI", status: "completed", conclusion: "failure" }];
    github.pull.headRef = "claude/fix";
    github.pullFiles = [
      {
        filename: "src/app.ts",
        status: "modified",
        additions: 10,
        deletions: 0,
        patch: "@@\n+const a = 1;\n",
        previousFilename: null,
      },
    ];
    const record = {
      schema: "botfault/v1",
      cause: "code_bug",
      confidence: 0.9,
      head_sha: HEAD,
      history: { attempt: 1, reruns_used: 0, handbacks_used: 0 },
    };
    const { result } = await run(github, { botfaultRecordText: JSON.stringify(record), modeInput: "live" });
    expect(result.outputs.hold).toBe("true");
    expect(result.outputs.lane).toBe("hold");
    expect(github.calls).not.toContain("requestReviewers");
    expect(github.comments[0]?.body).toContain("nobody was requested");
  });

  it("live mode requests a reviewer for a light lane and sets one label", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    github.files.set(`.github/CODEOWNERS@${BASE}`, "* @katiawheeler\n");
    github.pullFiles = [
      {
        filename: "src/app.ts",
        status: "modified",
        additions: 20,
        deletions: 0,
        patch: "@@\n+const a = 1;\n",
        previousFilename: null,
      },
    ];
    const { result } = await run(github, { modeInput: "live" });
    expect(result.outputs.lane).toBe("light");
    expect(github.calls).toContain("requestReviewers");
    expect(github.calls).toContain("addLabels");
    expect(github.calls.filter((call) => call === "createComment" || call === "updateComment")).toHaveLength(1);
    const record = JSON.parse(result.outputs.record) as { actions: { dry_run: boolean; reviewers_requested: string[] } };
    expect(record.actions.dry_run).toBe(false);
    expect(record.actions.reviewers_requested).toContain("@katiawheeler");
  });

  it("stops when workflow_run has no pull request number", async () => {
    const github = new FakeGitHub();
    const { result } = await run(github, {
      payload: { action: "completed", workflow_run: { id: 1, head_sha: HEAD, pull_requests: [] } },
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings[0]).toMatch(/allowlist/);
    expect(github.writes()).toEqual([]);
  });
});

describe("artifact zip", () => {
  it("reads a deflated json record", async () => {
    const { readJsonFromZip } = await import("../src/zip.js");
    const json = JSON.stringify({ schema: "botfault/v1", pr: 412 });
    const name = Buffer.from("record.json");
    const payload = deflateRawSync(Buffer.from(json));
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(payload.length, 18);
    header.writeUInt16LE(name.length, 26);
    const zip = Buffer.concat([header, name, payload]);
    expect(readJsonFromZip(zip)).toBe(json);
  });
});
