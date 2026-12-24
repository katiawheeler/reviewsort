import { describe, expect, it } from "vitest";
import { botfaultDefaultDetect } from "../src/config.js";
import { detectAgent } from "../src/detect.js";

// Cases copied from katiawheeler/botfault@63cef7e9193cb0aaa013d599ebb4101afb15a6c0
// test/detect.test.ts. They run against the vendored detect implementation.
const detect = botfaultDefaultDetect();

describe("botfault detect conformance", () => {
  it("matches the author before the branch", () => {
    const agent = detectAgent(
      {
        authorLogin: "copilot-swe-agent[bot]",
        branch: "feature/not-an-agent",
        body: "",
        commitMessages: [],
      },
      detect,
    );
    expect(agent).toEqual({
      name: "copilot",
      detected_by: "author",
      task_hint: null,
    });
  });

  it("reads a task hint from a known branch prefix", () => {
    const agent = detectAgent(
      {
        authorLogin: "Copilot",
        branch: "copilot/issue-fix",
        body: "",
        commitMessages: [],
      },
      detect,
    );
    expect(agent).toMatchObject({ name: "copilot", detected_by: "author", task_hint: "issue-fix" });
  });

  it("matches a branch prefix when the author is a human", () => {
    const agent = detectAgent(
      {
        authorLogin: "katiawheeler",
        branch: "cursor/botfault-v01",
        body: "",
        commitMessages: [],
      },
      detect,
    );
    expect(agent).toMatchObject({ name: "cursor", detected_by: "branch_prefix" });
  });

  it("matches a body signature", () => {
    const agent = detectAgent(
      {
        authorLogin: "octocat",
        branch: "feature/docs",
        body: "Generated with Claude Code",
        commitMessages: [],
      },
      detect,
    );
    expect(agent).toMatchObject({ name: "claude-code", detected_by: "body_signature" });
  });

  it("matches a commit trailer when the body is empty", () => {
    const agent = detectAgent(
      {
        authorLogin: "octocat",
        branch: "feature/docs",
        body: "",
        commitMessages: ["docs\n\nCo-authored-by: Claude <noreply@anthropic.com>"],
      },
      detect,
    );
    expect(agent).toMatchObject({ name: "claude-code", detected_by: "commit_trailer" });
  });

  it("returns null for an ordinary pull request", () => {
    expect(
      detectAgent(
        { authorLogin: "octocat", branch: "feature/docs", body: "please review", commitMessages: ["docs"] },
        detect,
      ),
    ).toBeNull();
  });
});
