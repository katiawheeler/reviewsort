import { describe, expect, it } from "vitest";
import { ActionGitHub } from "../src/octokit-github.js";

describe("artifact listing", () => {
  it("filters by name and follows pages", async () => {
    const seen: { name?: string; page?: number }[] = [];
    const octokit = {
      rest: {
        actions: {
          listArtifactsForRepo: async (params: { name?: string; page?: number }) => {
            seen.push({ name: params.name, page: params.page });
            const count = params.page === 1 ? 100 : 1;
            return {
              data: {
                artifacts: Array.from({ length: count }, (_, index) => ({
                  id: (params.page ?? 1) * 1000 + index,
                  name: "botfault-record",
                  created_at: "2026-12-01T00:00:00Z",
                  expired: false,
                  size_in_bytes: 120,
                  workflow_run: { head_sha: "abc", head_repository_id: 7 },
                })),
              },
            };
          },
        },
      },
    };
    const github = new ActionGitHub(octokit as never, "acme", "api", 7);
    const artifacts = await github.listArtifacts("botfault-record");
    expect(seen).toEqual([
      { name: "botfault-record", page: 1 },
      { name: "botfault-record", page: 2 },
    ]);
    expect(artifacts).toHaveLength(101);
    expect(artifacts[0]?.headRepositoryId).toBe(7);
    expect(artifacts[0]?.headSha).toBe("abc");
    expect(artifacts[0]?.sizeInBytes).toBe(120);
  });
});
