/**
 * Glob match for reviewsort policy paths.
 * `**` crosses directories. A pattern with no slash matches a basename anywhere.
 * Patterns are matched against repo-relative paths using `/`.
 */
export function matchGlob(pattern: string, filePath: string): boolean {
  const path = filePath.replace(/^\/+/, "").replace(/\\/g, "/");
  const source = pattern.trim().replace(/\\/g, "/");
  if (!source || source.startsWith("!")) return false;
  const body = globToRegExp(source);
  if (!source.includes("/")) {
    return new RegExp(`(^|/)${body}$`).test(path);
  }
  return new RegExp(`^${body}$`).test(path);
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

export function isSafeGlob(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.startsWith("!")) return false;
  if (trimmed.includes("\0")) return false;
  return true;
}

function globToRegExp(pattern: string): string {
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
