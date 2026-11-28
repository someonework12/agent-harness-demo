import { readFileSync } from "node:fs";

/** Prompts are read from disk on every call, so editing a prompt file takes effect on the next run. */
export function prompt(name: string): string {
  return readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), "utf8");
}

export function stripFences(s: string): string {
  return s
    .replace(/^\s*```(?:html|json)?\s*/i, "")
    .replace(/\s*```\s*$/, "")
    .trim();
}

export function parseJson<T>(s: string): T {
  const cleaned = stripFences(s);
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Some models add a sentence around the JSON. Try the outermost {...} block.
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        // fall through to the error below
      }
    }
    throw new Error(`Model did not return valid JSON: ${s.slice(0, 200)}`);
  }
}

export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "page"
  );
}

/** Pull the HTML document out of a reply that may have chatter or fences around it. */
export function extractHtml(s: string): string {
  const cleaned = stripFences(s);
  const start = cleaned.search(/<!doctype html/i);
  const endMatch = cleaned.toLowerCase().lastIndexOf("</html>");
  if (start >= 0 && endMatch > start) return cleaned.slice(start, endMatch + "</html>".length);
  return cleaned;
}
