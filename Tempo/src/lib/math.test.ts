import { describe, expect, it } from "vitest";
import { hasMath, matchMathAt, renderMath, splitMath, stripMath } from "./math";
import { renderMarkdown } from "./markdown";

describe("math delimiters", () => {
  it("reads inline dollar math", () => {
    const source = "Euler: $e^{i\\pi}=-1$ rules";
    const span = matchMathAt(source, source.indexOf("$"));
    expect(span).toMatchObject({ tex: "e^{i\\pi}=-1", display: false });
    expect(span?.end).toBe(source.length - " rules".length);
  });

  it("reads \\( \\) and \\[ \\] forms", () => {
    expect(matchMathAt("a \\(x^2\\) b", 2)).toMatchObject({ tex: "x^2", display: false });
    expect(matchMathAt("a \\[x^2\\] b", 2)).toMatchObject({ tex: "x^2", display: true });
  });

  it("reads a display block on one line", () => {
    const source = "$$E=mc^2$$";
    expect(matchMathAt(source, 0)).toMatchObject({ tex: "E=mc^2", display: true, end: 10 });
  });

  it("keeps money as text", () => {
    expect(hasMath("It costs $5 and $10 today.")).toBe(false);
    expect(hasMath("Between $5 and $6 there is a fee.")).toBe(false);
    expect(hasMath("A price of $12.")).toBe(false);
    expect(hasMath("Pay $5 now, $10 later.")).toBe(false);
    expect(hasMath("$x$")).toBe(true);
  });

  it("reads a formula that starts with a digit", () => {
    expect(matchMathAt("$2x$", 0)).toMatchObject({ tex: "2x", display: false });
    expect(matchMathAt("$5x + 1$", 0)).toMatchObject({ tex: "5x + 1" });
  });

  it("keeps escaped dollars as text", () => {
    expect(hasMath("A \\$5 fee, not math")).toBe(false);
    expect(matchMathAt("\\$x$", 0)).toBeNull();
  });

  it("refuses an unclosed expression", () => {
    expect(matchMathAt("cost is $x", 8)).toBeNull();
    expect(matchMathAt("$ x $", 0)).toBeNull();
    expect(matchMathAt("Pay $5 to $10.", 4)).toBeNull();
  });

  it("does not count an empty block", () => {
    expect(matchMathAt("$$$$", 0)).toBeNull();
  });
});

describe("math output", () => {
  it("draws inline and display math", () => {
    expect(renderMath("x^2")).toContain('class="katex"');
    expect(renderMath("x^2", true)).toContain("katex-display");
  });

  it("turns bad TeX into a visible error instead of throwing", () => {
    const html = renderMath("\\frac{");
    expect(html).toContain("katex");
    expect(() => renderMath("\\notacommand{1}")).not.toThrow();
  });

  it("splits text into parts and keeps plain text unchanged", () => {
    const parts = splitMath("$x$ plus $y$");
    expect(parts.filter((part) => part.kind === "math")).toHaveLength(2);
    expect(parts[0].kind).toBe("math");
    expect(parts[1]).toEqual({ kind: "text", text: " plus " });
    expect(splitMath("no math here")).toEqual([{ kind: "text", text: "no math here" }]);
  });

  it("strips delimiters for a snippet", () => {
    expect(stripMath("Energy $E=mc^2$ now")).toBe("Energy E=mc^2 now");
  });
});

describe("markdown with math", () => {
  it("draws inline math and doesn't italicise it", () => {
    const html = renderMarkdown("The value is $a*b*c$ today.");
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("<em>");
  });

  it("keeps markdown around math", () => {
    const html = renderMarkdown("**$x$** and `$y$` and a \\$5 fee");
    expect(html).toContain("<strong>");
    expect(html).toContain("<code>$y$</code>");
    expect(html).toContain("$5 fee");
    expect((html.match(/class="katex"/g) ?? []).length).toBe(1);
  });

  it("draws a multi-line display block", () => {
    const html = renderMarkdown("Before\n\n$$\nE = mc^2\n$$\n\nAfter");
    expect(html).toContain('class="md-math-block"');
    expect(html).toContain("katex-display");
    expect(html).toContain("<p>Before</p>");
    expect(html).toContain("<p>After</p>");
    expect(html).not.toContain("$$");
  });

  it("does not draw math inside fenced code", () => {
    const html = renderMarkdown("```\n$$x^2$$\n```");
    expect(html).toContain("$$x^2$$");
    expect(html).not.toContain("katex");
  });

  it("still escapes HTML", () => {
    const html = renderMarkdown('<img src=x onerror="alert(1)"> $x$');
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain('class="katex"');
  });

  it("does not let math create links or scripts", () => {
    const html = renderMarkdown("$\\href{javascript:alert(1)}{click}$");
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain("<script");
  });

  it("draws math in headings, lists and quote lines", () => {
    const html = renderMarkdown("## $x$\n- $y^2$\n> $z$");
    expect(html).toContain("<h2>");
    expect(html).toContain("<li>");
    expect(html).toContain("<blockquote>");
    expect((html.match(/class="katex"/g) ?? []).length).toBe(3);
  });

  it("does not treat a dollar in a link address as math", () => {
    const html = renderMarkdown("[x](https://example.com/$a$)");
    expect(html).not.toContain('class="katex"');
    expect(html).toContain('href="https://example.com/$a$"');
  });

  it("draws math in a link label and escapes the address", () => {
    const html = renderMarkdown("[$x$](https://example.com/a&b)");
    expect(html).toContain('class="katex"');
    expect(html).toContain('href="https://example.com/a&amp;b"');
  });

  it("turns an escaped dollar into a dollar sign", () => {
    const html = renderMarkdown("A \\$5 fee and $x$");
    expect(html).toContain("A $5 fee");
    expect((html.match(/class="katex"/g) ?? []).length).toBe(1);
  });

  it("draws two display spans that share a line", () => {
    const html = renderMarkdown("$$a$$ and $$b$$");
    expect((html.match(/katex-display/g) ?? []).length).toBe(2);
    expect(html).toContain("and");
  });

  it("keeps words after a display span", () => {
    const html = renderMarkdown("$$x$$ trailing words");
    expect(html).toContain("katex-display");
    expect(html).toContain("trailing words");
  });
});
