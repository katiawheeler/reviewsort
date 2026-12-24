export const ALLOWED_CALLS = [
  "pulls.get",
  "pulls.listFiles",
  "pulls.listReviews",
  "pulls.requestReviewers",
  "checks.listForRef",
  "repos.getCombinedStatusForRef",
  "repos.getContent",
  "repos.getCommit",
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
 * Wrap an Octokit client so only `rest` exists, and only the reviewsort calls
 * on it. `request`, `graphql`, `paginate`, and every other property throw.
 * Merge, review creation, and git writes throw.
 */
export function allowlistOctokit<T extends { rest: Rest }>(client: T): { rest: Rest } {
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
  const exposed = { rest };
  return new Proxy(exposed, {
    get(target, prop, receiver) {
      if (prop === "rest") return Reflect.get(target, prop, receiver);
      if (prop === "then") return undefined;
      if (typeof prop === "symbol") return Reflect.get(target, prop, receiver);
      throw new AllowlistError(String(prop));
    },
  });
}
