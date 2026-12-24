import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseBotfaultSideConfig, parseConfig } from "../src/config.js";

const example = readFileSync(".github/reviewsort.yml", "utf8");

describe("config", () => {
  it("parses the example file", () => {
    const config = parseConfig(example);
    expect(config.version).toBe(1);
    expect(config.mode).toBe("shadow");
    expect(config.lanes.defaultLane).toBe("light");
    expect(config.agents["claude-code"]?.maxLane).toBe("auto_eligible");
    expect(config.agents.default?.maxLane).toBe("light");
    expect(config.agents.copilot?.excludeRequester).toBe(true);
    expect(config.ci.botfault.onStale).toBe("human");
    expect(config.identity.detect?.authors).toContain("Copilot");
  });

  it("defaults a minimal file to shadow and light", () => {
    const config = parseConfig("version: 1\n");
    expect(config.mode).toBe("shadow");
    expect(config.lanes.labels.light).toBe("review/light");
    expect(config.agents.default?.maxLane).toBe("light");
  });

  it("inherits a named agent's unset max lane from default", () => {
    const config = parseConfig(
      "version: 1\nagents:\n  default:\n    max_lane: human\n  claude-code:\n    require_checks:\n      - name: coderabbit\n        app: coderabbitai\n",
    );
    expect(config.agents["claude-code"]?.maxLane).toBe("human");
    expect(config.agents["claude-code"]?.requireChecks).toEqual([{ name: "coderabbit", app: "coderabbitai" }]);
  });

  it("reads a botfault detect block without requiring the rest of that file", () => {
    const side = parseBotfaultSideConfig(`
version: 1
detect:
  authors: [Copilot]
budget:
  max_handbacks_per_pr: 2
  max_reruns_per_pr: 1
labels:
  prefix: agent-fail/
policies: []
`);
    expect(side.detect.authors).toEqual(["Copilot"]);
    expect(side.maxHandbacks).toBe(2);
    expect(side.detect.branch_prefixes.length).toBeGreaterThan(0);
  });

  it("ships a JSON schema that rejects unknown root keys", () => {
    const schema = JSON.parse(readFileSync("schema/reviewsort.config.schema.json", "utf8")) as {
      additionalProperties: boolean;
      required: string[];
      properties: Record<string, unknown>;
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toContain("version");
    for (const key of ["mode", "identity", "lanes", "signals", "agents", "ci", "review", "audit"]) {
      expect(schema.properties).toHaveProperty(key);
    }
  });
});
