import { inflateRawSync } from "node:zlib";

/** Pull the first JSON file out of a GitHub artifact zip. */
export function readJsonFromZip(buffer: Buffer): string | null {
  let offset = 0;
  while (offset + 30 < buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break;
    const method = buffer.readUInt16LE(offset + 8);
    const compressed = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.toString("utf8", nameStart, nameStart + nameLength);
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + compressed;
    if (dataEnd > buffer.length) return null;
    const payload = buffer.subarray(dataStart, dataEnd);
    if (name.endsWith(".json")) {
      if (method === 0) return payload.toString("utf8");
      if (method === 8) return inflateRawSync(payload).toString("utf8");
    }
    offset = dataEnd;
  }
  return null;
}
