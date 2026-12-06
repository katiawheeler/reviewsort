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

  it("lists the reviewsort calls and nothing that merges or approves", () => {
    expect(ALLOWED_CALLS).toContain("pulls.get");
    expect(ALLOWED_CALLS).toContain("issues.createComment");
    expect(ALLOWED_CALLS).toContain("pulls.requestReviewers");
    expect(ALLOWED_CALLS.join(" ")).not.toContain("merge");
    expect(ALLOWED_CALLS.join(" ")).not.toContain("createReview");
  });
});
