export interface PullRequestDetails {
  number: number;
  title: string;
  body: string;
  draft: boolean;
  merged: boolean;
  state: string;
  userLogin: string;
  userType: string;
  headRef: string;
  headSha: string;
  baseRef: string;
  baseSha: string;
  headRepoFullName: string;
  baseRepoFullName: string;
  labels: string[];
  assignees: string[];
}

export interface PullFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string | null;
  previousFilename: string | null;
}

export interface ReviewRecord {
  userLogin: string;
  state: string;
  commitId: string;
}

export interface IssueComment {
  id: number;
  userLogin: string;
  userType: string;
  body: string;
}

export interface CheckInfo {
  name: string;
  status: string | null;
  conclusion: string | null;
  /** GitHub App slug that created the check, when the API sent one. */
  app?: string | null;
}

export interface StatusInfo {
  context: string;
  state: string;
}

export interface ArtifactInfo {
  id: number;
  name: string;
  createdAt: string;
  expired: boolean;
  /** Head SHA of the workflow run that uploaded the artifact. */
  headSha: string;
  /** Head repository of that workflow run. Fork uploads are not the base repo. */
  headRepositoryId: number | null;
  /** Bytes on the artifact listing. Missing means the zip parser still caps the body. */
  sizeInBytes?: number | null;
}

export interface GitHub {
  repo(): { owner: string; repo: string; id: number | null };
  getPullRequest(number: number): Promise<PullRequestDetails>;
  listFiles(number: number): Promise<{ files: PullFile[]; truncated: boolean }>;
  listReviews(number: number): Promise<ReviewRecord[]>;
  listComments(number: number): Promise<IssueComment[]>;
  getFile(path: string, ref: string): Promise<string | null>;
  listChecks(sha: string): Promise<CheckInfo[]>;
  listStatuses(sha: string): Promise<StatusInfo[]>;
  /** Commit message for this SHA. The same call for every trigger. */
  getCommit(sha: string): Promise<string>;
  /** Artifacts with this exact name, newest page first is not required. */
  listArtifacts(name: string): Promise<ArtifactInfo[]>;
  downloadArtifact(id: number): Promise<Buffer>;
  createComment(number: number, body: string): Promise<void>;
  updateComment(commentId: number, body: string): Promise<void>;
  createLabel(name: string, color: string, description: string): Promise<void>;
  addLabels(number: number, labels: string[]): Promise<void>;
  removeLabel(number: number, name: string): Promise<void>;
  requestReviewers(number: number, reviewers: string[], teams: string[]): Promise<void>;
}
