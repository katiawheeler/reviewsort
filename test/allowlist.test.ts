import { getOctokit } from "@actions/github";
import { describe, expect, it } from "vitest";
import { ALLOWED_CALLS, AllowlistError, allowlistOctokit } from "../src/allowlist.js";

describe("octokit allowlist", () => {
  const client = allowlistOctokit({
    rest: {
      pulls: {
        get: () => "ok",
        merge: () => "nope",
        createReview: () => "nope",
      },
      issues: {
        createComment: () => "comment",
      },
    },
  });

  it("allows a listed read", () => {
    expect(client.rest.pulls.get()).toBe("ok");
  });

  it("throws on pulls.merge", () => {
    expect(() => client.rest.pulls.merge()).toThrow(AllowlistError);
    expect(() => client.rest.pulls.merge()).toThrow(/pulls\.merge/);
  });

  it("throws on pulls.createReview", () => {
    expect(() => client.rest.pulls.createReview()).toThrow(/pulls\.createReview/);
  });

  it("throws on git writes and any unlisted group", () => {
    const rest = client.rest as unknown as { git: { createCommit: () => void }; repos: { merge: () => void } };
    expect(() => rest.git.createCommit()).toThrow(AllowlistError);
    expect(() => rest.repos.merge()).toThrow(AllowlistError);
  });

  it("throws on request, graphql, and paginate before any HTTP call", async () => {
    const seen: string[] = [];
    const fetch = async (url: string, init: { method?: string }) => {
      seen.push(`${init.method ?? "GET"} ${url}`);
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    };
    const wrapped = allowlistOctokit(getOctokit("t", { request: { fetch } })) as unknown as {
      request: (route: string) => Promise<unknown>;
      graphql: unknown;
      paginate: unknown;
    };
    expect(() => wrapped.request("PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge")).toThrow(/request/);
    expect(() => wrapped.graphql).toThrow(/graphql/);
    expect(() => wrapped.paginate).toThrow(/paginate/);
    expect(seen).toEqual([]);
  });

  it("lists the reviewsort calls and nothing that merges or approves", () => {
    expect(ALLOWED_CALLS).toContain("repos.getCommit");
    expect(ALLOWED_CALLS).toContain("pulls.get");
    expect(ALLOWED_CALLS.join(" ")).not.toContain("pulls.listCommits");
    expect(ALLOWED_CALLS).toContain("issues.createComment");
    expect(ALLOWED_CALLS).toContain("pulls.requestReviewers");
    expect(ALLOWED_CALLS.join(" ")).not.toContain("merge");
    expect(ALLOWED_CALLS.join(" ")).not.toContain("createReview");
  });
});
