import katex from "katex";

/**
 * MathJax-style TeX in ordinary text: `$…$` and `\(…\)` inline, `$$…$$` and
 * `\[…\]` as display. KaTeX draws it, so this works offline and under the
 * desktop shell's strict content policy: no eval and no injected script.
 *
 * Money stays text because a single `$` may only open when the next
 * character is not a space, and it may only close when the character before
 * it is not a space and the one after it is not a digit. So "$5 and $10"
 * stays text, while "$2x$" is a formula.
 */
const MAX_MATH_LENGTH = 4000;
/** Very large bodies are shown as they are; parsing them would cost more than it helps. */
const MAX_SPLIT_LENGTH = 20_000;

export interface MathSpan {
  start: number;
  end: number;
  tex: string;
  display: boolean;
}

export type MathPart =
  | { kind: "text"; text: string }
  | { kind: "math"; tex: string; display: boolean; html: string };

function escapeMathHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** An odd number of backslashes before a delimiter makes it literal. */
function isEscaped(text: string, at: number): boolean {
  let count = 0;
  for (let i = at - 1; i >= 0 && text[i] === "\\"; i -= 1) count += 1;
  return count % 2 === 1;
}

/**
 * Draw one expression. Bad TeX becomes red source instead of an exception,
 * which keeps a half-typed formula in a note from breaking the preview.
 */
export function renderMath(tex: string, display = false): string {
  try {
    return katex.renderToString(tex, {
      displayMode: display,
      throwOnError: false,
      trust: false,
      strict: "ignore",
      output: "htmlAndMathml",
      maxExpand: 1000,
      maxSize: 50,
    });
  } catch {
    return `<span class="math-failed">${escapeMathHtml(
      display ? `$$${tex}$$` : `$${tex}$`,
    )}</span>`;
  }
}

/** The math span that starts exactly at `at`, or null. */
export function matchMathAt(text: string, at: number): MathSpan | null {
  if (at < 0 || at >= text.length) return null;

  if (text[at] === "\\") {
    const kind = text[at + 1];
    if (kind !== "(" && kind !== "[") return null;
    const closer = kind === "(" ? "\\)" : "\\]";
    const close = text.indexOf(closer, at + 2);
    if (close < 0) return null;
    const tex = text.slice(at + 2, close);
    if (!tex.trim() || tex.length > MAX_MATH_LENGTH) return null;
    return { start: at, end: close + 2, tex, display: kind === "[" };
  }

  if (text[at] !== "$" || isEscaped(text, at)) return null;

  if (text[at + 1] === "$") {
    const close = text.indexOf("$$", at + 2);
    if (close < 0) return null;
    const tex = text.slice(at + 2, close);
    if (!tex.trim() || tex.includes("\n") || tex.length > MAX_MATH_LENGTH) return null;
    return { start: at, end: close + 2, tex, display: true };
  }

  const first = text[at + 1];
  if (first == null || /\s/.test(first)) return null;

  for (let i = at + 1; i < text.length; i += 1) {
    const char = text[i];
    if (char === "\n") return null;
    if (char === "\\") {
      i += 1;
      continue;
    }
    if (char !== "$" || isEscaped(text, i)) continue;
    const tex = text.slice(at + 1, i);
    const after = text[i + 1];
    if (!tex.trim() || /\s$/.test(tex) || tex.length > MAX_MATH_LENGTH) return null;
    if (after != null && /\d/.test(after)) return null;
    return { start: at, end: i + 1, tex, display: false };
  }
  return null;
}

/** Every math span, in order and never overlapping. */
export function findMathSpans(text: string): MathSpan[] {
  const spans: MathSpan[] = [];
  if (!text) return spans;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char !== "$" && char !== "\\") continue;
    const span = matchMathAt(text, i);
    if (!span) continue;
    spans.push(span);
    i = span.end - 1;
  }
  return spans;
}

export function hasMath(text: string | null | undefined): boolean {
  return !!text && findMathSpans(text).length > 0;
}

/** The same words without the delimiters, for list snippets and titles. */
export function stripMath(text: string): string {
  if (!text) return text;
  const spans = findMathSpans(text);
  if (spans.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const span of spans) {
    out += text.slice(cursor, span.start) + span.tex;
    cursor = span.end;
  }
  return out + text.slice(cursor);
}

/** Text and ready-to-insert HTML, for React surfaces that show plain text. */
export function splitMath(text: string): MathPart[] {
  if (!text) return [{ kind: "text", text: "" }];
  if (text.length > MAX_SPLIT_LENGTH) return [{ kind: "text", text }];
  const spans = findMathSpans(text);
  if (spans.length === 0) return [{ kind: "text", text }];

  const parts: MathPart[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) {
      parts.push({ kind: "text", text: text.slice(cursor, span.start) });
    }
    parts.push({
      kind: "math",
      tex: span.tex,
      display: span.display,
      html: renderMath(span.tex, span.display),
    });
    cursor = span.end;
  }
  if (cursor < text.length) parts.push({ kind: "text", text: text.slice(cursor) });
  return parts;
}
