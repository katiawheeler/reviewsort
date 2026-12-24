import { describe, expect, it } from "vitest";
import { normalizeEvent } from "../src/event.js";

describe("events", () => {
  it("accepts a completed check suite", () => {
    const event = normalizeEvent("check_suite", {
      action: "completed",
      check_suite: { id: 9, head_sha: "abc", pull_requests: [{ number: 4 }] },
    });
    expect(event.kind).toBe("decide");
    expect(event.prNumbers).toEqual([4]);
    expect(event.headSha).toBe("abc");
  });

  it("accepts ready_for_review", () => {
    const event = normalizeEvent("pull_request", {
      action: "ready_for_review",
      pull_request: { number: 4, head: { sha: "abc" } },
    });
    expect(event.kind).toBe("decide");
    expect(event.prNumbers).toEqual([4]);
    expect(event.headSha).toBe("abc");
  });

  it("ignores other pull_request actions", () => {
    const event = normalizeEvent("pull_request", { action: "opened", pull_request: { number: 4 } });
    expect(event.kind).toBe("ignore");
  });
});
