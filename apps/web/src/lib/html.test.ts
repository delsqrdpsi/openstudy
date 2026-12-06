import { describe, expect, it } from "vitest";
import { renderMath } from "./html";

describe("renderMath", () => {
  it("renders real inline and display math", () => {
    expect(renderMath("Energy $E = mc^2$ here")).toContain("katex");
    expect(renderMath("$$\\int_0^1 x\\,dx$$")).toContain("katex-display");
  });
  it("leaves money alone instead of rendering the words between prices as math", () => {
    const html = "<ul><li>Owes <b>$120</b> next year</li><li>Cash: only <b>$100</b></li></ul>";
    expect(renderMath(html)).toBe(html);
    expect(renderMath("pay $5 or $10 today")).toBe("pay $5 or $10 today");
  });
  it("still renders math that follows a rejected price span", () => {
    const out = renderMath("The bank eats $10k in legal fees.<br>$\\Rightarrow$ You pay");
    expect(out).toContain("$10k in legal fees.");
    expect(out).toContain("katex");
    expect(out).not.toContain("$\\Rightarrow$");
  });
  it("treats an escaped dollar as a plain dollar", () => {
    expect(renderMath("costs \\$60 today")).toBe("costs $60 today");
  });
  it("renders a number in math, and every formula after it on the line", () => {
    // Seen on a real board: the first number was taken for a price, which flipped
    // every later dollar, so ", new" was set as math and the arrow shown as raw text.
    const out = renderMath("old $0.10$, new $0.20$ $\\rightarrow$ $r = 2$");
    expect(text(out)).not.toContain("$");
    expect(text(out)).not.toContain("rightarrow");
    expect(out.match(/class="katex"/g)).toHaveLength(4);
    expect(out).toMatch(/^old <span class="katex">.*<\/span>, new <span class="katex">/);
  });
  it("never sets the words between two formulas as math", () => {
    const out = renderMath("so $x$ and then $y$ follow");
    expect(out).toContain(" and then ");
    expect(out.match(/class="katex"/g)).toHaveLength(2);
    expect(renderMath("a $ b $ c")).toBe("a $ b $ c");
  });
  it("leaves price ranges and prices next to math alone", () => {
    expect(renderMath("between $5-$10 a month")).toBe("between $5-$10 a month");
    const out = renderMath("old $0.10, new $0.20, so $r = 2$");
    expect(out).toContain("old $0.10, new $0.20, so ");
    expect(out.match(/class="katex"/g)).toHaveLength(1);
  });
});

/** The words a student reads: markup dropped, KaTeX's hidden source annotation dropped. */
function text(html: string): string {
  return html.replace(/<annotation[\s\S]*?<\/annotation>/g, "").replace(/<[^>]+>/g, "");
}
