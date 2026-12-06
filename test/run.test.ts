import archiver from "archiver";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ciStateOf } from "../src/decision.js";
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
    actorLogin: "octocat",
    workflowName: "review-routing",
    jobName: "route",
    commentAuthor: "github-actions[bot]",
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
    expect(result.outputs.lane).toBe("light");
    expect(result.errors).toEqual([]);
    const comment = github.comments[0]?.body ?? "";
    expect(comment).toContain("<!-- reviewsort:sticky -->");
    expect(comment).toContain("LIGHT");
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

function archiverZip(files: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const archive = archiver("zip", { zlib: { level: 6 } });
    archive.on("data", (chunk: Buffer) => chunks.push(chunk));
    archive.on("end", () => resolve(Buffer.concat(chunks)));
    archive.on("error", reject);
    for (const [name, body] of Object.entries(files)) archive.append(body, { name });
    void archive.finalize();
  });
}

describe("sticky comment author", () => {
  it("does not update a marker written by the pull request author or another bot", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    github.comments.push({
      id: 99,
      userLogin: "octocat",
      userType: "User",
      body: `my notes\n<!-- reviewsort:sticky -->\n<!-- reviewsort:history ${JSON.stringify({ decisions: [{ sha: "deadbeef", lane: "auto_eligible" }] })} -->`,
    });
    github.comments.push({
      id: 100,
      userLogin: "coderabbitai[bot]",
      userType: "Bot",
      body: "<!-- reviewsort:sticky -->\nforged",
    });
    await run(github, { actorLogin: "octocat", modeInput: "shadow" });
    expect(github.writes()).toEqual(["createComment"]);
    expect(github.comments[0]?.body).toContain("deadbeef");
    expect(github.comments[1]?.body).toContain("forged");
    expect(github.comments[2]?.userLogin).toBe("github-actions[bot]");
  });
});

describe("botfault artifacts", () => {
  it("keeps a stale record when newer artifacts for other pull requests exist", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    const stale = JSON.stringify({
      schema: "botfault/v1",
      pr: 412,
      head_sha: "1111111111111111111111111111111111111111",
      cause: "code_bug",
      confidence: 0.9,
      history: { handbacks_used: 1, reruns_used: 0 },
    });
    github.artifacts.push({
      id: 1,
      name: "botfault-record",
      createdAt: "2026-12-01T00:00:00Z",
      expired: false,
      headSha: "1111111111111111111111111111111111111111",
      headRepositoryId: 1,
    });
    github.artifactBodies.set(1, await archiverZip({ "botfault-record-pr-412.json": stale }));
    for (let index = 0; index < 12; index += 1) {
      const id = 100 + index;
      github.artifacts.push({
        id,
        name: "botfault-record",
        createdAt: `2026-12-05T00:00:${String(index).padStart(2, "0")}Z`,
        expired: false,
        headSha: "2222222222222222222222222222222222222222",
        headRepositoryId: 1,
      });
      github.artifactBodies.set(
        id,
        await archiverZip({
          [`botfault-record-pr-${500 + index}.json`]: JSON.stringify({
            schema: "botfault/v1",
            pr: 500 + index,
            head_sha: "2222222222222222222222222222222222222222",
            cause: "flaky",
          }),
        }),
      );
    }
    const { result } = await run(github, { artifactFallback: true, modeInput: "shadow" });
    expect(github.calls.some((call) => call === "listArtifacts:botfault-record")).toBe(true);
    expect(result.outputs.lane).toBe("human");
  });

  it("ignores a botfault artifact uploaded from another repository", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    github.pull.headRef = "claude/fix";
    github.pullFiles = [
      {
        filename: "src/app.test.ts",
        status: "modified",
        additions: 2,
        deletions: 0,
        patch: "@@\n+it('ok', () => {});\n",
        previousFilename: null,
      },
    ];
    github.checks = [
      { name: "CI", status: "completed", conclusion: "success" },
      { name: "coderabbit", status: "completed", conclusion: "success", app: "coderabbitai" },
    ];
    github.artifacts.push({
      id: 3,
      name: "botfault-record",
      createdAt: "2026-12-06T00:00:00Z",
      expired: false,
      headSha: HEAD,
      headRepositoryId: 999,
    });
    github.artifactBodies.set(
      3,
      await archiverZip({
        "botfault-record-pr-412.json": JSON.stringify({
          schema: "botfault/v1",
          pr: 412,
          head_sha: HEAD,
          cause: "unknown",
          confidence: 0.9,
        }),
      }),
    );
    const { result } = await run(github, { artifactFallback: true, modeInput: "shadow" });
    expect(result.outputs.lane).toBe("auto_eligible");
  });

  it("treats an artifact for this commit with no record as stale", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    github.artifacts.push({
      id: 4,
      name: "botfault-record",
      createdAt: "2026-12-06T00:00:00Z",
      expired: false,
      headSha: HEAD,
      headRepositoryId: 1,
    });
    github.artifactBodies.set(4, await archiverZip({ "botfault-record-pr-9.json": JSON.stringify({ schema: "botfault/v1", pr: 9, head_sha: HEAD, cause: "flaky" }) }));
    const { result } = await run(github, { artifactFallback: true });
    expect(result.outputs.lane).toBe("human");
  });
});

describe("reviewer exclusion", () => {
  it("does not let the pull request body exclude a code owner", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    github.files.set(`.github/CODEOWNERS@${BASE}`, "* @katiawheeler\n");
    github.pull.headRef = "copilot/fix";
    github.pull.userLogin = "copilot-swe-agent[bot]";
    github.pull.userType = "Bot";
    github.pull.body = "Co-authored-by: Katia Wheeler <katiawheeler@users.noreply.github.com>";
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
    const record = JSON.parse(result.outputs.record) as { actions: { reviewers_requested: string[] } };
    expect(record.actions.reviewers_requested).toContain("@katiawheeler");
  });
});

describe("own workflow check", () => {
  it("ignores a pending check named the job", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    github.checks = [
      { name: "CI", status: "completed", conclusion: "success" },
      { name: "route", status: "in_progress", conclusion: null },
    ];
    const { result } = await run(github, { jobName: "route" });
    expect(result.outputs.hold).toBe("false");
    expect(result.outputs.lane).toBe("light");
  });
});

describe("commit status", () => {
  it("treats a pending status as pending, not red", () => {
    expect(
      ciStateOf({
        checks: [{ name: "CI", status: "completed", conclusion: "success" }],
        statuses: [{ context: "deploy", state: "pending" }],
        ignoreChecks: [],
      }),
    ).toBe("pending");
  });
});

describe("red CI with a stale record", () => {
  it("holds in live mode instead of requesting reviewers", async () => {
    const github = new FakeGitHub();
    github.files.set(`.github/reviewsort.yml@${BASE}`, configText);
    github.pull.headRef = "claude/fix";
    github.pullFiles = [
      {
        filename: "src/a.ts",
        status: "modified",
        additions: 5,
        deletions: 1,
        patch: "+x",
        previousFilename: null,
      },
    ];
    github.checks = [{ name: "CI", status: "completed", conclusion: "failure" }];
    const record = JSON.stringify({
      schema: "botfault/v1",
      pr: 412,
      head_sha: "1111111111111111111111111111111111111111",
      cause: "code_bug",
      confidence: 0.9,
      history: { handbacks_used: 1, reruns_used: 0 },
    });
    const { result } = await run(github, { botfaultRecordText: record, modeInput: "live" });
    expect(result.outputs.lane).toBe("hold");
    expect(github.calls).not.toContain("requestReviewers");
  });
});
