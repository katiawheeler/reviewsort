export const ALLOWED_CALLS = [
  "pulls.get",
  "pulls.listFiles",
  "pulls.listReviews",
  "pulls.requestReviewers",
  "checks.listForRef",
  "repos.getCombinedStatusForRef",
  "repos.getContent",
  "actions.listArtifactsForRepo",
  "actions.downloadArtifact",
  "issues.listComments",
  "issues.createComment",
  "issues.updateComment",
  "issues.addLabels",
  "issues.removeLabel",
  "issues.createLabel",
] as const;

const ALLOWED = new Set<string>(ALLOWED_CALLS);

export class AllowlistError extends Error {
  readonly call: string;

  constructor(call: string) {
    super(`Octokit call is not on the reviewsort allowlist: ${call}`);
    this.name = "AllowlistError";
    this.call = call;
  }
}

type Rest = Record<string, Record<string, (...args: never[]) => unknown>>;

/**
 * Wrap an Octokit-like client so only the reviewsort read and write calls exist.
 * Merge, review creation, and git writes are absent and throw.
 */
export function allowlistOctokit<T extends { rest: Rest }>(client: T): T {
  const rest = new Proxy({} as Rest, {
    get(_target, group: string | symbol) {
      if (typeof group !== "string") return undefined;
      const section = client.rest[group];
      return new Proxy(
        {},
        {
          get(_sectionTarget, method: string | symbol) {
            const name = `${group}.${String(method)}`;
            if (typeof method !== "string" || !ALLOWED.has(name)) {
              return () => {
                throw new AllowlistError(name);
              };
            }
            const fn = section?.[method];
            if (typeof fn !== "function") {
              return () => {
                throw new AllowlistError(name);
              };
            }
            return fn.bind(section);
          },
        },
      );
    },
  });
  return { ...client, rest };
}
