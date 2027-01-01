import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy } from 'lucide-react';

export interface MarkdownTextProps {
  content: string;
  className?: string;
}

type BlockNode =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'paragraph'; lines: string[] };

function parseMarkdownBlocks(raw: string): BlockNode[] {
  const normalized = raw.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: BlockNode[] = [];
  let i = 0;

  const fenceOpenRe = /^(`{3,})([^`\n]*)$/;

  while (i < lines.length) {
    const line = lines[i]!;

    // Fenced code block ```lang (supports 3+ backticks and info strings with spaces)
    const fenceMatch = fenceOpenRe.exec(line.trimStart());
    if (fenceMatch) {
      const fenceLen = fenceMatch[1]!.length;
      const lang = (fenceMatch[2] ?? '').trim();
      const closeRe = new RegExp(`^\`{${fenceLen},}\\s*$`);
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i]!.trimStart())) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length && closeRe.test(lines[i]!.trimStart())) {
        i += 1;
      }
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Blank line
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Heading (#, ##, ###)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1]!.length) as 1 | 2 | 3;
      blocks.push({ kind: 'heading', level, text: headingMatch[2]!.trim() });
      i += 1;
      continue;
    }

    // Unordered list (- , * , + )
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    // Ordered list (1. , 2. )
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    // Paragraph (accumulate until blank line or structural block)
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      !fenceOpenRe.test(lines[i]!.trimStart()) &&
      !/^#{1,3}\s+/.test(lines[i]!) &&
      !/^\s*[-*+]\s+/.test(lines[i]!) &&
      !/^\s*\d+\.\s+/.test(lines[i]!)
    ) {
      pLines.push(lines[i]!);
      i += 1;
    }
    if (pLines.length === 0) {
      pLines.push(lines[i]!);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', lines: pLines });
  }

  return blocks;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function renderInlineTokens(
  text: string,
  keyPrefix: string
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  // Matches: `inline code`, **bold**, *italic*, [label](url)
  const tokenRegex =
    /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|\[[^\]\n]+\]\([^)\n]+\))/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      out.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}_${idx++}`;

    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      out.push(
        <code
          key={key}
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: '0.9em',
            padding: '1px 4px',
            borderRadius: 4,
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-hairline)',
          }}
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (
      token.startsWith('**') &&
      token.endsWith('**') &&
      token.length >= 4
    ) {
      out.push(
        <strong key={key} style={{ fontWeight: 600 }}>
          {renderInlineTokens(token.slice(2, -2), key)}
        </strong>
      );
    } else if (
      token.startsWith('*') &&
      token.endsWith('*') &&
      token.length >= 2
    ) {
      out.push(
        <em key={key} style={{ fontStyle: 'italic' }}>
          {renderInlineTokens(token.slice(1, -1), key)}
        </em>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]\n]+)\]\(([^)\n]+)\)$/.exec(token);
      if (linkMatch) {
        const label = linkMatch[1]!;
        const href = linkMatch[2]!;
        if (isSafeHttpUrl(href)) {
          out.push(
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                color: 'var(--accent)',
                textDecoration: 'underline',
              }}
            >
              {label}
            </a>
          );
        } else {
          out.push(label);
        }
      } else {
        out.push(token);
      }
    } else {
      out.push(token);
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    out.push(text.slice(lastIndex));
  }

  return out;
}

const FencedCodeBlock: React.FC<{ lang: string; code: string }> = ({
  lang,
  code,
}) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div
      style={{
        borderRadius: 6,
        border: '1px solid var(--border-hairline)',
        background: 'var(--bg-panel)',
        overflow: 'hidden',
        margin: '4px 0',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '3px 8px',
          borderBottom: '1px solid var(--border-hairline)',
          background: 'var(--bg-surface)',
          fontSize: 10,
          color: 'var(--text-muted)',
        }}
      >
        <span style={{ fontFamily: 'var(--font-mono)' }}>
          {lang || 'code'}
        </span>
        <button
          type="button"
          className="vec-btn vec-btn-outline vec-btn-sm"
          style={{ height: 18, padding: '0 6px', fontSize: 10 }}
          onClick={handleCopy}
          data-testid="markdown-copy-code"
        >
          {copied ? <Check size={10} /> : <Copy size={10} />}
          <span>
            {copied ? t('aiSidebar.copiedCode') : t('aiSidebar.copyCode')}
          </span>
        </button>
      </div>
      <pre
        style={{
          margin: 0,
          padding: '7px 9px',
          fontFamily: 'var(--font-mono)',
          fontSize: 10.5,
          lineHeight: 1.45,
          overflowX: 'auto',
          whiteSpace: 'pre',
          userSelect: 'text',
        }}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const MarkdownText: React.FC<MarkdownTextProps> = ({
  content,
  className,
}) => {
  const blocks = parseMarkdownBlocks(content);

  if (blocks.length === 0) {
    return null;
  }

  return (
    <div
      className={className}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        whiteSpace: 'normal',
        wordBreak: 'break-word',
        userSelect: 'text',
      }}
      data-testid="markdown-text"
    >
      {blocks.map((block, idx) => {
        const key = `md_b_${idx}`;
        if (block.kind === 'heading') {
          const fontSize =
            block.level === 1 ? 13.5 : block.level === 2 ? 12.5 : 11.5;
          return (
            <div
              key={key}
              role="heading"
              aria-level={block.level}
              style={{
                fontSize,
                fontWeight: 700,
                lineHeight: 1.35,
                color: 'var(--text-primary)',
                marginTop: idx > 0 ? 2 : 0,
              }}
            >
              {renderInlineTokens(block.text, key)}
            </div>
          );
        }

        if (block.kind === 'code') {
          return (
            <FencedCodeBlock
              key={key}
              lang={block.lang}
              code={block.code}
            />
          );
        }

        if (block.kind === 'ul') {
          return (
            <ul
              key={key}
              style={{
                margin: 0,
                paddingLeft: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              {block.items.map((item, liIdx) => (
                <li key={`${key}_li_${liIdx}`}>
                  {renderInlineTokens(item, `${key}_li_${liIdx}`)}
                </li>
              ))}
            </ul>
          );
        }

        if (block.kind === 'ol') {
          return (
            <ol
              key={key}
              style={{
                margin: 0,
                paddingLeft: 20,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              {block.items.map((item, liIdx) => (
                <li key={`${key}_li_${liIdx}`}>
                  {renderInlineTokens(item, `${key}_li_${liIdx}`)}
                </li>
              ))}
            </ol>
          );
        }

        return (
          <p key={key} style={{ margin: 0, lineHeight: 1.5 }}>
            {block.lines.map((line, lineIdx) => (
              <React.Fragment key={`${key}_ln_${lineIdx}`}>
                {lineIdx > 0 && <br />}
                {renderInlineTokens(line, `${key}_ln_${lineIdx}`)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
};
