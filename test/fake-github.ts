import type {
  ArtifactInfo,
  CheckInfo,
  GitHub,
  IssueComment,
  PullFile,
  PullRequestDetails,
  ReviewRecord,
  StatusInfo,
} from "../src/github.js";

const WRITES = new Set([
  "createComment",
  "updateComment",
  "createLabel",
  "addLabels",
  "removeLabel",
  "requestReviewers",
]);

export class FakeGitHub implements GitHub {
  calls: string[] = [];
  comments: IssueComment[] = [];
  files = new Map<string, string>();
  pull: PullRequestDetails = {
    number: 412,
    title: "fix route",
    body: "",
    draft: false,
    merged: false,
    state: "open",
    userLogin: "octocat",
    userType: "User",
    headRef: "feature/docs",
    headSha: "9f2c1ab9f2c1ab9f2c1ab9f2c1ab9f2c1ab9f2c1",
    baseRef: "main",
    baseSha: "04be7d104be7d104be7d104be7d104be7d104be7",
    headRepoFullName: "acme/api",
    baseRepoFullName: "acme/api",
    labels: [],
    assignees: [],
  };
  pullFiles: PullFile[] = [
    {
      filename: "README.md",
      status: "modified",
      additions: 4,
      deletions: 0,
      patch: "@@\n+hello\n",
      previousFilename: null,
    },
  ];
  truncated = false;
  checks: CheckInfo[] = [{ name: "CI", status: "completed", conclusion: "success" }];
  statuses: StatusInfo[] = [];
  reviews: ReviewRecord[] = [];
  artifacts: ArtifactInfo[] = [];
  artifactBodies = new Map<number, Buffer>();
  commitMessage = "";
  /** When set, getCommit rejects and the run treats trailers as empty. */
  commitError: string | null = null;

  writes(): string[] {
    return this.calls.filter((call) => WRITES.has(call));
  }

  repo(): { owner: string; repo: string; id: number | null } {
    return { owner: "acme", repo: "api", id: 1 };
  }

  async getPullRequest(): Promise<PullRequestDetails> {
    this.calls.push("getPullRequest");
    return this.pull;
  }

  async listFiles(): Promise<{ files: PullFile[]; truncated: boolean }> {
    this.calls.push("listFiles");
    return { files: this.pullFiles, truncated: this.truncated };
  }

  async listReviews(): Promise<ReviewRecord[]> {
    this.calls.push("listReviews");
    return this.reviews;
  }

  async listComments(): Promise<IssueComment[]> {
    this.calls.push("listComments");
    return this.comments;
  }

  async getFile(path: string, ref: string): Promise<string | null> {
    this.calls.push(`getFile:${path}:${ref}`);
    return this.files.get(`${path}@${ref}`) ?? this.files.get(path) ?? null;
  }

  async getCommit(): Promise<string> {
    this.calls.push("getCommit");
    if (this.commitError) throw new Error(this.commitError);
    return this.commitMessage;
  }

  async listChecks(): Promise<CheckInfo[]> {
    this.calls.push("listChecks");
    return this.checks;
  }

  async listStatuses(): Promise<StatusInfo[]> {
    this.calls.push("listStatuses");
    return this.statuses;
  }

  async listArtifacts(name: string): Promise<ArtifactInfo[]> {
    this.calls.push(`listArtifacts:${name}`);
    return this.artifacts.filter((artifact) => artifact.name === name);
  }

  async downloadArtifact(id: number): Promise<Buffer> {
    this.calls.push("downloadArtifact");
    const body = this.artifactBodies.get(id);
    if (!body) throw new Error("missing artifact");
    return body;
  }

  async createComment(_number: number, body: string): Promise<void> {
    this.calls.push("createComment");
    this.comments.push({ id: this.comments.length + 1, userLogin: "github-actions[bot]", userType: "Bot", body });
  }

  async updateComment(commentId: number, body: string): Promise<void> {
    this.calls.push("updateComment");
    const comment = this.comments.find((item) => item.id === commentId);
    if (comment) comment.body = body;
  }

  async createLabel(): Promise<void> {
    this.calls.push("createLabel");
  }

  async addLabels(): Promise<void> {
    this.calls.push("addLabels");
  }

  async removeLabel(): Promise<void> {
    this.calls.push("removeLabel");
  }

  async requestReviewers(): Promise<void> {
    this.calls.push("requestReviewers");
  }
}
