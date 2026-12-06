import archiver from "archiver";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ZipRejectedError, readJsonFilesFromZip, readJsonFromZip } from "../src/zip.js";

function localOnly(json: string): Buffer {
  const name = Buffer.from("record.json");
  const payload = deflateRawSync(Buffer.from(json));
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(payload.length, 18);
  header.writeUInt16LE(name.length, 26);
  return Buffer.concat([header, name, payload]);
}

/** Same options @actions/artifact uses: archiver zip, zlib level 6. */
function archiverZip(files: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const archive = archiver("zip", { zlib: { level: 6 } });
    archive.on("data", (chunk: Buffer) => chunks.push(chunk));
    archive.on("end", () => resolve(Buffer.concat(chunks)));
    archive.on("error", reject);
    for (const [name, body] of Object.entries(files)) archive.append(body, { name });
    void archive.finalize();
  });
}

describe("artifact zip", () => {
  it("reads a deflated local header that carries sizes", () => {
    const json = JSON.stringify({ schema: "botfault/v1", pr: 412 });
    expect(readJsonFromZip(localOnly(json))).toBe(json);
  });

  it("reads an archiver zip with data descriptors", async () => {
    const first = JSON.stringify({ schema: "botfault/v1", pr: 7, head_sha: "aaa" });
    const second = JSON.stringify({ schema: "botfault/v1", pr: 412, head_sha: "bbb" });
    const zip = await archiverZip({
      "botfault-record-pr-7.json": first,
      "botfault-record-pr-412.json": second,
      "notes.txt": "not json",
    });
    const files = readJsonFilesFromZip(zip);
    expect(files).toContain(first);
    expect(files).toContain(second);
    expect(files).toHaveLength(2);
  });

  it("rejects an entry that expands past 1 MiB", async () => {
    const zip = await archiverZip({ "bomb.json": "x".repeat((1 << 20) + 64) });
    expect(() => readJsonFilesFromZip(zip)).toThrow(ZipRejectedError);
  });

  it("reads the committed archiver artifact fixture", () => {
    const zip = readFileSync("test/fixtures/payloads/botfault-record.zip");
    const files = readJsonFilesFromZip(zip);
    expect(files.some((text) => text.includes('"schema":"botfault/v1"') || text.includes('"schema": "botfault/v1"'))).toBe(
      true,
    );
  });
});
