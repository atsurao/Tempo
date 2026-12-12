import { matchMathAt, renderMath } from "./math";

const SLOT_OPEN = "\uE000";
const SLOT_CLOSE = "\uE001";
const SLOT_RE = /\uE000(\d+)\uE001/g;
const DISPLAY_LINE = /^\uE000D(\d+)\uE001$/;
const LINK_AT = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/y;

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Pull `$$…$$` and `\[…\]` lines out before the line pass, so display math
 * can span several lines. Fenced code is skipped: a code sample keeps its
 * dollars.
 */
function extractDisplayMath(source: string): { text: string; blocks: string[] } {
  const lines = source.split("\n");
  const out: string[] = [];
  const blocks: string[] = [];
  let fenced = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trimStart().startsWith("```")) {
      fenced = !fenced;
      out.push(line);
      continue;
    }
    if (fenced) {
      out.push(line);
      continue;
    }

    const trimmed = line.trim();
    const opener = trimmed.startsWith("$$") ? "$$" : trimmed.startsWith("\\[") ? "\\[" : null;
    if (!opener) {
      out.push(line);
      continue;
    }
    const closer = opener === "$$" ? "$$" : "\\]";
    const rest = trimmed.slice(opener.length);

    if (rest.endsWith(closer) && !rest.slice(0, -closer.length).includes(closer)) {
      const tex = rest.slice(0, rest.length - closer.length);
      if (tex.trim()) {
        blocks.push(tex);
        out.push(`${SLOT_OPEN}D${blocks.length - 1}${SLOT_CLOSE}`);
        continue;
      }
    }
    // Two spans on one line, or a span with words after it, stay on the line:
    // inline() draws each one where it stands.
    if (rest.includes(closer)) {
      out.push(line);
      continue;
    }

    const body = [rest];
    let closed = false;
    let end = i;
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j].trim();
      if (next.endsWith(closer)) {
        body.push(next.slice(0, next.length - closer.length));
        closed = true;
        end = j;
        break;
      }
      body.push(lines[j]);
    }
    if (!closed) {
      out.push(line);
      continue;
    }
    const tex = body.join("\n").trim();
    if (!tex) {
      out.push(line);
      continue;
    }
    blocks.push(tex);
    out.push(`${SLOT_OPEN}D${blocks.length - 1}${SLOT_CLOSE}`);
    i = end;
  }

  return { text: out.join("\n"), blocks };
}

/**
 * Inline text: code spans, links and math are lifted into slots first, so
 * emphasis can never reach into them. Links come before math because a URL
 * may hold a dollar sign, and that dollar is part of the address, not a
 * formula. Everything else is escaped before any markup is added, so note
 * content cannot inject HTML.
 */
function inline(text: string): string {
  const slots: string[] = [];
  let work = "";
  let index = 0;

  while (index < text.length) {
    if (text[index] === "`") {
      const close = text.indexOf("`", index + 1);
      if (close > index) {
        slots.push(`<code>${escapeHtml(text.slice(index + 1, close))}</code>`);
        work += `${SLOT_OPEN}${slots.length - 1}${SLOT_CLOSE}`;
        index = close + 1;
        continue;
      }
    }

    LINK_AT.lastIndex = index;
    const link = LINK_AT.exec(text);
    if (link) {
      // The label is rendered recursively, which moves the shared regex; keep
      // this match's end before that call, or the loop would start over.
      const end = LINK_AT.lastIndex;
      slots.push(
        `<a href="${escapeHtml(link[2])}" target="_blank" rel="noopener noreferrer">${inline(
          link[1],
        )}</a>`,
      );
      work += `${SLOT_OPEN}${slots.length - 1}${SLOT_CLOSE}`;
      index = end;
      continue;
    }

    const math = matchMathAt(text, index);
    if (math) {
      slots.push(renderMath(math.tex, math.display));
      work += `${SLOT_OPEN}${slots.length - 1}${SLOT_CLOSE}`;
      index = math.end;
      continue;
    }

    work += text[index];
    index += 1;
  }

  let out = escapeHtml(work);
  out = out.replace(/\\\$/g, "$");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  out = out.replace(SLOT_RE, (_whole, slot: string) => slots[Number(slot)] ?? "");
  return out;
}

/**
 * Deliberately small markdown renderer: headings, lists, checkboxes,
 * quotes, rules, code, math and inline emphasis. Everything is escaped
 * first, so note content can never inject markup.
 */
export function renderMarkdown(source: string): string {
  const extracted = extractDisplayMath(source.replace(/\r\n/g, "\n"));
  const lines = extracted.text.split("\n");
  const html: string[] = [];
  let listType: "ul" | "ol" | null = null;
  let inCode = false;
  let paragraph: string[] = [];

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };
  const flushParagraph = () => {
    if (paragraph.length) {
      html.push(`<p>${paragraph.map(inline).join("<br />")}</p>`);
      paragraph = [];
    }
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");

    if (line.startsWith("```")) {
      flushParagraph();
      closeList();
      if (inCode) {
        html.push("</code></pre>");
        inCode = false;
      } else {
        html.push("<pre><code>");
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      html.push(`${escapeHtml(raw)}\n`);
      continue;
    }

    const display = DISPLAY_LINE.exec(line.trim());
    if (display) {
      flushParagraph();
      closeList();
      const tex = extracted.blocks[Number(display[1])] ?? "";
      html.push(`<div class="md-math-block">${renderMath(tex, true)}</div>`);
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      closeList();
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      closeList();
      const level = heading[1].length;
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      flushParagraph();
      closeList();
      html.push("<hr />");
      continue;
    }

    if (line.startsWith("> ")) {
      flushParagraph();
      closeList();
      html.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
      continue;
    }

    const task = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(line);
    if (task) {
      flushParagraph();
      if (listType !== "ul") {
        closeList();
        html.push('<ul class="md-tasks">');
        listType = "ul";
      }
      const checked = task[1].toLowerCase() === "x";
      html.push(
        `<li class="md-task" data-checked="${checked}"><span class="md-box">${
          checked ? "✓" : ""
        }</span><span>${inline(task[2])}</span></li>`,
      );
      continue;
    }

    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      flushParagraph();
      if (listType !== "ul") {
        closeList();
        html.push("<ul>");
        listType = "ul";
      }
      html.push(`<li>${inline(bullet[1])}</li>`);
      continue;
    }

    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ordered) {
      flushParagraph();
      if (listType !== "ol") {
        closeList();
        html.push("<ol>");
        listType = "ol";
      }
      html.push(`<li>${inline(ordered[1])}</li>`);
      continue;
    }

    closeList();
    paragraph.push(line);
  }

  flushParagraph();
  closeList();
  if (inCode) html.push("</code></pre>");
  return html.join("\n");
}
