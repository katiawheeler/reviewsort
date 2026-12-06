import { getOctokit } from "@actions/github";
import { allowlistOctokit } from "./allowlist.js";
import type {
  ArtifactInfo,
  CheckInfo,
  GitHub,
  IssueComment,
  PullFile,
  PullRequestDetails,
  ReviewRecord,
  StatusInfo,
} from "./github.js";

export type Octokit = ReturnType<typeof getOctokit>;

const FILE_CAP = 3000;

type AllowedClient = { rest: Octokit["rest"] };

export class ActionGitHub implements GitHub {
  constructor(
    private readonly octokit: AllowedClient,
    private readonly owner: string,
    private readonly name: string,
    private readonly repositoryId: number | null,
  ) {}

  static create(token: string, owner: string, repo: string, repositoryId: number | null): ActionGitHub {
    return new ActionGitHub(allowlistOctokit(getOctokit(token)) as AllowedClient, owner, repo, repositoryId);
  }

  repo(): { owner: string; repo: string; id: number | null } {
    return { owner: this.owner, repo: this.name, id: this.repositoryId };
  }

  async getPullRequest(number: number): Promise<PullRequestDetails> {
    const response = await this.octokit.rest.pulls.get({
      owner: this.owner,
      repo: this.name,
      pull_number: number,
    });
    const pull = response.data;
    return {
      number: pull.number,
      title: pull.title,
      body: pull.body ?? "",
      draft: Boolean(pull.draft),
      merged: Boolean(pull.merged),
      state: pull.state,
      userLogin: pull.user?.login ?? "",
      userType: pull.user?.type ?? "User",
      headRef: pull.head.ref,
      headSha: pull.head.sha,
      baseRef: pull.base.ref,
      baseSha: pull.base.sha,
      headRepoFullName: pull.head.repo?.full_name ?? "",
      baseRepoFullName: pull.base.repo?.full_name ?? `${this.owner}/${this.name}`,
      labels: (pull.labels ?? []).map((label) => label.name ?? "").filter((label) => label.length > 0),
      assignees: (pull.assignees ?? []).map((user) => user?.login ?? "").filter((login) => login.length > 0),
    };
  }

  async listFiles(number: number): Promise<{ files: PullFile[]; truncated: boolean }> {
    const files: PullFile[] = [];
    for (let page = 1; page <= 30; page += 1) {
      const response = await this.octokit.rest.pulls.listFiles({
        owner: this.owner,
        repo: this.name,
        pull_number: number,
        per_page: 100,
        page,
      });
      for (const file of response.data) {
        files.push({
          filename: file.filename,
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
          patch: "patch" in file && typeof file.patch === "string" ? file.patch : null,
          previousFilename: file.previous_filename ?? null,
        });
        if (files.length >= FILE_CAP) return { files, truncated: true };
      }
      if (response.data.length < 100) break;
    }
    return { files, truncated: files.length >= FILE_CAP };
  }

  async listReviews(number: number): Promise<ReviewRecord[]> {
    const pages = await this.pages((page) =>
      this.octokit.rest.pulls
        .listReviews({ owner: this.owner, repo: this.name, pull_number: number, per_page: 100, page })
        .then((response) => response.data),
    );
    return pages.map((review) => ({
      userLogin: review.user?.login ?? "",
      state: review.state,
      commitId: review.commit_id ?? "",
    }));
  }

  async listComments(number: number): Promise<IssueComment[]> {
    const pages = await this.pages((page) =>
      this.octokit.rest.issues
        .listComments({ owner: this.owner, repo: this.name, issue_number: number, per_page: 100, page })
        .then((response) => response.data),
    );
    return pages.map((comment) => ({
      id: comment.id,
      userLogin: comment.user?.login ?? "",
      userType: comment.user?.type ?? "User",
      body: comment.body ?? "",
    }));
  }

  async getFile(path: string, ref: string): Promise<string | null> {
    try {
      const response = await this.octokit.rest.repos.getContent({
        owner: this.owner,
        repo: this.name,
        path,
        ref,
      });
      const data = response.data;
      if (Array.isArray(data) || data.type !== "file" || !("content" in data)) return null;
      return Buffer.from(data.content, "base64").toString("utf8");
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw error;
    }
  }

  async listChecks(sha: string): Promise<CheckInfo[]> {
    const pages = await this.pages((page) =>
      this.octokit.rest.checks
        .listForRef({ owner: this.owner, repo: this.name, ref: sha, per_page: 100, page })
        .then((response) => response.data.check_runs),
    );
    return pages.map((check) => ({
      name: check.name,
      status: check.status,
      conclusion: check.conclusion,
      app: check.app?.slug ?? null,
    }));
  }

  async getCommit(sha: string): Promise<string> {
    const response = await this.octokit.rest.repos.getCommit({
      owner: this.owner,
      repo: this.name,
      ref: sha,
    });
    return response.data.commit.message;
  }

  async listStatuses(sha: string): Promise<StatusInfo[]> {
    const response = await this.octokit.rest.repos.getCombinedStatusForRef({
      owner: this.owner,
      repo: this.name,
      ref: sha,
      per_page: 100,
    });
    return response.data.statuses.map((status) => ({
      context: status.context,
      state: status.state,
    }));
  }

  async listArtifacts(name: string): Promise<ArtifactInfo[]> {
    const items: ArtifactInfo[] = [];
    for (let page = 1; page <= 20; page += 1) {
      const response = await this.octokit.rest.actions.listArtifactsForRepo({
        owner: this.owner,
        repo: this.name,
        name,
        per_page: 100,
        page,
      });
      for (const artifact of response.data.artifacts) {
        const run = artifact.workflow_run;
        items.push({
          id: artifact.id,
          name: artifact.name,
          createdAt: artifact.created_at ?? "",
          expired: Boolean(artifact.expired),
          headSha: run?.head_sha ?? "",
          headRepositoryId: run?.head_repository_id ?? null,
          sizeInBytes: artifact.size_in_bytes ?? null,
        });
      }
      if (response.data.artifacts.length < 100) break;
    }
    return items;
  }

  async downloadArtifact(id: number): Promise<Buffer> {
    const response = await this.octokit.rest.actions.downloadArtifact({
      owner: this.owner,
      repo: this.name,
      artifact_id: id,
      archive_format: "zip",
    });
    const data: unknown = response.data;
    if (Buffer.isBuffer(data)) return data;
    if (data instanceof ArrayBuffer) return Buffer.from(data);
    if (typeof data === "string") return Buffer.from(data, "binary");
    throw new Error("artifact download returned no body");
  }

  async createComment(number: number, body: string): Promise<void> {
    await this.octokit.rest.issues.createComment({
      owner: this.owner,
      repo: this.name,
      issue_number: number,
      body,
    });
  }

  async updateComment(commentId: number, body: string): Promise<void> {
    await this.octokit.rest.issues.updateComment({
      owner: this.owner,
      repo: this.name,
      comment_id: commentId,
      body,
    });
  }

  async createLabel(name: string, color: string, description: string): Promise<void> {
    try {
      await this.octokit.rest.issues.createLabel({
        owner: this.owner,
        repo: this.name,
        name,
        color,
        description,
      });
    } catch (error) {
      if (statusOf(error) === 422) return;
      throw error;
    }
  }

  async addLabels(number: number, labels: string[]): Promise<void> {
    if (labels.length === 0) return;
    await this.octokit.rest.issues.addLabels({
      owner: this.owner,
      repo: this.name,
      issue_number: number,
      labels,
    });
  }

  async removeLabel(number: number, name: string): Promise<void> {
    try {
      await this.octokit.rest.issues.removeLabel({
        owner: this.owner,
        repo: this.name,
        issue_number: number,
        name,
      });
    } catch (error) {
      if (statusOf(error) === 404) return;
      throw error;
    }
  }

  async requestReviewers(number: number, reviewers: string[], teams: string[]): Promise<void> {
    await this.octokit.rest.pulls.requestReviewers({
      owner: this.owner,
      repo: this.name,
      pull_number: number,
      reviewers,
      team_reviewers: teams,
    });
  }

  private async pages<T>(load: (page: number) => Promise<T[]>): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= 10; page += 1) {
      const batch = await load(page);
      items.push(...batch);
      if (batch.length < 100) break;
    }
    return items;
  }
}

function statusOf(error: unknown): number | null {
  if (typeof error === "object" && error && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return null;
}
