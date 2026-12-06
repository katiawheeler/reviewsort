import { DefaultArtifactClient } from "@actions/artifact";
import * as core from "@actions/core";
import * as github from "@actions/github";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ActionGitHub } from "./octokit-github.js";
import { runReviewsort } from "./run.js";

async function main(): Promise<void> {
  const token = core.getInput("github-token") || process.env.GITHUB_TOKEN || "";
  if (!token) {
    core.setFailed("github-token is required");
    return;
  }
  const repository = github.context.payload.repository;
  const repositoryId = repository && typeof repository.id === "number" ? repository.id : null;
  const client = ActionGitHub.create(token, github.context.repo.owner, github.context.repo.repo, repositoryId);
  const result = await runReviewsort({
    eventName: github.context.eventName,
    payload: github.context.payload,
    modeInput: core.getInput("mode"),
    configPath: core.getInput("config") || ".github/reviewsort.yml",
    actorLogin: process.env.GITHUB_ACTOR ?? null,
    workflowName: process.env.GITHUB_WORKFLOW ?? null,
    jobName: process.env.GITHUB_JOB ?? null,
    commentAuthor: core.getInput("comment-author"),
    botfaultRecordText: core.getInput("botfault-record"),
    artifactFallback: parseBool(core.getInput("botfault-artifact-fallback"), true),
    github: client,
    log: (message) => core.info(message),
    warn: (message) => core.warning(message),
    writeSummary: async (markdown) => {
      core.summary.addRaw(markdown);
      await core.summary.write();
    },
    uploadRecord: async (pullNumber, body) => {
      const dir = join(process.env.RUNNER_TEMP || tmpdir(), "reviewsort");
      const name = `reviewsort-record-pr-${pullNumber}.json`;
      const path = join(dir, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body, "utf8");
      const artifact = new DefaultArtifactClient();
      await artifact.uploadArtifact(`reviewsort-record-pr-${pullNumber}`, [path], dir, { retentionDays: 90 });
    },
  });

  core.setOutput("lane", result.outputs.lane);
  core.setOutput("record", result.outputs.record);
  core.setOutput("hold", result.outputs.hold);
  for (const warning of result.warnings) core.warning(warning);
  if (result.errors.length > 0) core.setFailed(result.errors.join("; "));
}

function parseBool(value: string, fallback: boolean): boolean {
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return fallback;
  if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
  if (normalized === "false" || normalized === "0" || normalized === "no") return false;
  return fallback;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  core.setFailed(message);
});
