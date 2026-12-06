import { inflateRawSync } from "node:zlib";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const EOCD = 0x06054b50;

/**
 * JSON files in a zip, using the central directory for sizes.
 * @actions/artifact (archiver) sets general-purpose bit 3 and writes 0 in the
 * local header, then a data descriptor. The central directory has the real sizes.
 * A zip with only local headers still works when those headers carry sizes.
 */
export function readJsonFilesFromZip(buffer: Buffer): string[] {
  const eocd = findEocd(buffer);
  if (eocd < 0) return readLocalHeaders(buffer);
  const total = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (total === 0xffff || offset === 0xffffffff) return [];
  const files: string[] = [];
  for (let index = 0; index < total; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const name = buffer.toString("utf8", nameStart, nameStart + nameLength);
    offset = nameStart + nameLength + extraLength + commentLength;
    if (!name.endsWith(".json") || name.endsWith("/")) continue;
    const text = readLocal(buffer, localOffset, method, compressed);
    if (text != null) files.push(text);
  }
  return files;
}

/** First JSON file, for callers that only need one record. */
export function readJsonFromZip(buffer: Buffer): string | null {
  return readJsonFilesFromZip(buffer)[0] ?? null;
}

function findEocd(buffer: Buffer): number {
  const min = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD) return offset;
  }
  return -1;
}

function readLocal(buffer: Buffer, localOffset: number, method: number, compressed: number): string | null {
  if (compressed === 0xffffffff || localOffset < 0 || localOffset + 30 > buffer.length) return null;
  if (buffer.readUInt32LE(localOffset) !== LOCAL) return null;
  const nameLength = buffer.readUInt16LE(localOffset + 26);
  const extraLength = buffer.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + nameLength + extraLength;
  const end = start + compressed;
  if (start < 0 || end > buffer.length) return null;
  return decode(buffer.subarray(start, end), method);
}

function readLocalHeaders(buffer: Buffer): string[] {
  const files: string[] = [];
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== LOCAL) break;
    const flags = buffer.readUInt16LE(offset + 6);
    const method = buffer.readUInt16LE(offset + 8);
    const compressed = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.toString("utf8", nameStart, nameStart + nameLength);
    const dataStart = nameStart + nameLength + extraLength;
    if ((flags & 0x8) !== 0 && compressed === 0) break;
    const dataEnd = dataStart + compressed;
    if (dataEnd > buffer.length) break;
    if (name.endsWith(".json")) {
      const text = decode(buffer.subarray(dataStart, dataEnd), method);
      if (text != null) files.push(text);
    }
    offset = dataEnd;
  }
  return files;
}

function decode(payload: Buffer, method: number): string | null {
  try {
    if (method === 0) return payload.toString("utf8");
    if (method === 8) return inflateRawSync(payload).toString("utf8");
  } catch {
    return null;
  }
  return null;
}
