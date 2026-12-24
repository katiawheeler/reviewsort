import { describe, expect, it } from "vitest";
import { isSafeGlob, matchGlob } from "../src/glob.js";
import { codeownersMatch } from "../src/codeowners.js";

describe("globs", () => {
  it("matches the policy patterns used in the example", () => {
    expect(matchGlob("**/*.lock", "packages/a/yarn.lock")).toBe(true);
    expect(matchGlob("**/package-lock.json", "package-lock.json")).toBe(true);
    expect(matchGlob("**/dist/**", "dist/index.js")).toBe(true);
    expect(matchGlob("**/migrations/**", "db/migrations/001.sql")).toBe(true);
    expect(matchGlob("infra/**", "infra/main.tf")).toBe(true);
    expect(matchGlob("**/*.test.*", "src/app.test.ts")).toBe(true);
    expect(matchGlob("package.json", "services/api/package.json")).toBe(true);
    expect(matchGlob("requirements*.txt", "requirements-dev.txt")).toBe(true);
    expect(matchGlob(".github/workflows/**", ".github/workflows/ci.yml")).toBe(true);
    expect(matchGlob("**/AGENTS.md", "packages/web/AGENTS.md")).toBe(true);
    expect(matchGlob("**/*.{tf,tfvars}", "infra2/main.tf")).toBe(true);
    expect(matchGlob("**/*.{tf,tfvars}", "infra2/main.tfvars")).toBe(true);
    expect(matchGlob("**/*.{tf,tfvars}", "infra2/main.md")).toBe(false);
  });

  it("rejects an unmatched brace", () => {
    expect(isSafeGlob("**/*.{tf,tfvars}")).toBe(true);
    expect(isSafeGlob("**/*.{tf")).toBe(false);
  });

  it("matches CODEOWNERS the way the last matching rule wins for a path", () => {
    expect(codeownersMatch("*", "src/app.ts")).toBe(true);
    expect(codeownersMatch("/docs/", "docs/guide.md")).toBe(true);
    expect(codeownersMatch("src/**", "src/app.ts")).toBe(true);
  });
});
