/**
 * Glob match for reviewsort policy paths.
 * `**` crosses directories. A pattern with no slash matches a basename anywhere.
 * `{a,b}` expands to alternatives. Patterns are matched against repo-relative paths using `/`.
 */
export function matchGlob(pattern: string, filePath: string): boolean {
  const path = filePath.replace(/^\/+/, "").replace(/\\/g, "/");
  const source = pattern.trim().replace(/\\/g, "/");
  if (!source || source.startsWith("!")) return false;
  return expandBraces(source).some((alternative) => matchOne(alternative, path));
}

export function matchAny(patterns: readonly string[], filePath: string): boolean {
  return patterns.some((pattern) => matchGlob(pattern, filePath));
}

export function firstMatch(patterns: readonly string[], filePath: string): string | null {
  for (const pattern of patterns) {
    if (matchGlob(pattern, filePath)) return pattern;
  }
  return null;
}

/** Case-insensitive match for built-in floors. Config globs stay case-sensitive. */
export function matchGlobIgnoreCase(pattern: string, filePath: string): boolean {
  return matchGlob(pattern.toLowerCase(), filePath.toLowerCase());
}

export function isSafeGlob(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.startsWith("!")) return false;
  if (trimmed.includes("\0")) return false;
  const expanded = expandBraces(trimmed);
  if (expanded.length === 0 || expanded.length > 32) return false;
  if (expanded.some((item) => item.includes("{") || item.includes("}"))) return false;
  return true;
}

/** Body of a glob, shared with CODEOWNERS so `**` means the same thing. */
export function compileGlobBody(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern.startsWith("**/", i)) {
      out += "(?:.*/)?";
      i += 2;
      continue;
    }
    if (pattern.startsWith("**", i)) {
      out += ".*";
      i += 1;
      continue;
    }
    const char = pattern[i] ?? "";
    if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

function matchOne(pattern: string, path: string): boolean {
  const body = compileGlobBody(pattern);
  if (!pattern.includes("/")) {
    return new RegExp(`(^|/)${body}$`).test(path);
  }
  return new RegExp(`^${body}$`).test(path);
}

function expandBraces(pattern: string): string[] {
  const start = pattern.indexOf("{");
  if (start < 0) return [pattern];
  let depth = 0;
  let end = -1;
  for (let i = start; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return [pattern];
  const prefix = pattern.slice(0, start);
  const suffix = pattern.slice(end + 1);
  const parts = splitCommas(pattern.slice(start + 1, end));
  return parts.flatMap((part) => expandBraces(prefix + part + suffix));
}

function splitCommas(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of body) {
    if (char === "{") depth += 1;
    else if (char === "}" && depth > 0) depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}
