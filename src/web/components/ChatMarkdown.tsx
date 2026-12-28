import { Fragment, useState, type ReactNode } from "react";

export type MarkdownBlock =
  | { kind: "code"; lang: string; code: string }
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "paragraph"; lines: string[] };

export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "italic"; text: string };

const FENCE_OPEN = /^\s{0,3}```\s*([A-Za-z0-9_+.#-]*).*$/;
const FENCE_CLOSE = /^\s{0,3}```\s*$/;
const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const UL_RE = /^\s*[-*]\s+(.+)$/;
const OL_RE = /^\s*\d+[.)]\s+(.+)$/;

const isBlockStarter = (line: string) =>
  FENCE_OPEN.test(line) || HEADING_RE.test(line) || UL_RE.test(line) || OL_RE.test(line);

/** Pure Markdown block parser: handles CRLF, fenced code (even unclosed), headings, lists and paragraphs. */
export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const lang = (fence[1] ?? "").trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !FENCE_CLOSE.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length && FENCE_CLOSE.test(lines[i]!)) i++;
      blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = Math.min(3, heading[1]!.length) as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, text: heading[2]!.trim() });
      i++;
      continue;
    }

    if (UL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = UL_RE.exec(lines[i]!);
        if (!m) break;
        items.push(m[1]!);
        i++;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    if (OL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = OL_RE.exec(lines[i]!);
        if (!m) break;
        items.push(m[1]!);
        i++;
      }
      blocks.push({ kind: "ol", items });
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !isBlockStarter(lines[i]!)) {
      para.push(lines[i]!);
      i++;
    }
    if (para.length) blocks.push({ kind: "paragraph", lines: para });
  }

  return blocks;
}

/** Pure inline parser: inline code, **bold**, *italic*. Never interprets HTML tags. */
export function parseInlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const re = /`([^`\n]+)`|\*\*([^*\n]+?)\*\*|(?<!\*)\*([^*\n]+?)\*(?!\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) tokens.push({ kind: "text", text: text.slice(last, m.index) });
    if (m[1] !== undefined) tokens.push({ kind: "code", text: m[1] });
    else if (m[2] !== undefined) tokens.push({ kind: "bold", text: m[2] });
    else if (m[3] !== undefined) tokens.push({ kind: "italic", text: m[3] });
    last = m.index + m[0].length;
  }
  if (last < text.length) tokens.push({ kind: "text", text: text.slice(last) });
  return tokens;
}

function renderInline(text: string): ReactNode[] {
  return parseInlineTokens(text).map((tok, i) => {
    if (tok.kind === "code") return <code key={i} className="chat-inline-code">{tok.text}</code>;
    if (tok.kind === "bold") return <strong key={i}>{tok.text}</strong>;
    if (tok.kind === "italic") return <em key={i}>{tok.text}</em>;
    return <Fragment key={i}>{tok.text}</Fragment>;
  });
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const ta = document.createElement("textarea");
        ta.value = code;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore clipboard denial */
    }
  };

  return (
    <div className="chat-code-wrap">
      <div className="chat-code-head">
        <span className="chat-code-lang">{lang || "código"}</span>
        <button type="button" className="chat-code-copy" onClick={() => void onCopy()}>
          {copied ? "Copiado ✓" : "Copiar"}
        </button>
      </div>
      <pre className="chat-code-block">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Splits the trailing Butler session footer ("🗂️ Abri a sessão...") so it renders as a clean footer. */
export function splitSessionFooter(raw: string): { body: string; footer?: string } {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const m = /(?:^|\n\n)(🗂️\s*Abri a .+)$/.exec(normalized.trimEnd());
  if (!m) return { body: normalized };
  const body = normalized.trimEnd().slice(0, m.index).trimEnd();
  return { body, footer: m[1]!.trim() };
}

/** Safe React Markdown renderer for Butler chats (strictly no dangerouslySetInnerHTML). */
export function ChatMarkdown({ text }: { text: string }) {
  const blocks = parseMarkdownBlocks(text);
  return (
    <div className="chat-md">
      {blocks.map((b, i) => {
        if (b.kind === "code") return <CodeBlock key={i} lang={b.lang} code={b.code} />;
        if (b.kind === "heading") {
          const Tag = b.level === 1 ? "h4" : b.level === 2 ? "h5" : "h6";
          return (
            <Tag key={i} className={"chat-md-h chat-md-h" + b.level}>
              {renderInline(b.text)}
            </Tag>
          );
        }
        if (b.kind === "ul") {
          return (
            <ul key={i} className="chat-md-list">
              {b.items.map((item, j) => (
                <li key={j}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }
        if (b.kind === "ol") {
          return (
            <ol key={i} className="chat-md-list">
              {b.items.map((item, j) => (
                <li key={j}>{renderInline(item)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={i} className="chat-md-p">
            {b.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {renderInline(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
