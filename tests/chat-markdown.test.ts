import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatMarkdown, parseMarkdownBlocks, splitSessionFooter } from "../src/web/components/ChatMarkdown";

describe("ChatMarkdown", () => {
  it("renders fenced code blocks with language badge, Copy button and preserved CRLF newlines", () => {
    const md = [
      "Exemplo de **Strategy**:",
      "",
      "```ts",
      "interface Frete {",
      "  calcular(peso: number): number;",
      "}",
      "```",
    ].join("\r\n");

    const html = renderToStaticMarkup(React.createElement(ChatMarkdown, { text: md }));
    expect(html).toContain('class="chat-code-lang">ts<');
    expect(html).toContain("Copiar");
    expect(html).toContain('<pre class="chat-code-block"><code>interface Frete {\n  calcular(peso: number): number;\n}</code></pre>');
    expect(html).toContain("<strong>Strategy</strong>");
  });

  it("renders headings, inline code, italic, bullet lists, numbered lists and line breaks", () => {
    const md = [
      "## Resumo",
      "Use `npm test` e *revise* o diff.",
      "Segunda linha do parágrafo.",
      "",
      "- Primeiro item com **negrito**",
      "- Segundo item com `código`",
      "",
      "1. Passo um",
      "2. Passo dois",
    ].join("\n");

    const html = renderToStaticMarkup(React.createElement(ChatMarkdown, { text: md }));
    expect(html).toContain('<h5 class="chat-md-h chat-md-h2">Resumo</h5>');
    expect(html).toContain('<code class="chat-inline-code">npm test</code>');
    expect(html).toContain("<em>revise</em>");
    expect(html).toContain("<br/>Segunda linha do parágrafo.");
    expect(html).toContain('<ul class="chat-md-list">');
    expect(html).toContain("<li>Primeiro item com <strong>negrito</strong></li>");
    expect(html).toContain('<ol class="chat-md-list">');
    expect(html).toContain("<li>Passo dois</li>");
  });

  it("handles unclosed code fences gracefully without dropping code", () => {
    const md = "Veja:\n```js\nconst x = 1;\nconsole.log(x);";
    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toEqual([
      { kind: "paragraph", lines: ["Veja:"] },
      { kind: "code", lang: "js", code: "const x = 1;\nconsole.log(x);" },
    ]);
    const html = renderToStaticMarkup(React.createElement(ChatMarkdown, { text: md }));
    expect(html).toContain('<pre class="chat-code-block"><code>const x = 1;\nconsole.log(x);</code></pre>');
  });

  it("is strictly XSS-safe: escapes raw HTML/script tags as text", () => {
    const md = 'Oi <script>alert(1)<\/script> e `<img src=x onerror=alert(2)>`';
    const html = renderToStaticMarkup(React.createElement(ChatMarkdown, { text: md }));
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(2)&gt;");
  });

  it("splits trailing session footer cleanly from the answer body", () => {
    const full = "Resposta curta.\n\n🗂️ Abri a sessão normal (sem projeto vinculado) · hermes · dd047f4e · concluída.";
    const { body, footer } = splitSessionFooter(full);
    expect(body).toBe("Resposta curta.");
    expect(footer).toBe("🗂️ Abri a sessão normal (sem projeto vinculado) · hermes · dd047f4e · concluída.");
  });
});
