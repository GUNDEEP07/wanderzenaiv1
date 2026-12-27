import React from 'react';

/**
 * Renders a chat reply's light markdown as React elements: **bold**, "- " / "* " / "1. " list
 * lines and "#" headings. Everything else stays plain text — nothing is parsed as HTML.
 */

/** Split "**bold** and plain" into strings and <strong> parts. */
export function inlineParts(text) {
  const out = [];
  const re = /\*\*([^*\n]+?)\*\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(<strong key={`b${m.index}`} style={{ fontWeight: 700, color: 'rgba(255,255,255,0.95)' }}>{m[1]}</strong>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Group lines into paragraphs, lists and headings. */
export function blocksOf(text) {
  const blocks = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    const heading = line.match(/^\s*#{1,6}\s+(.*)$/);
    const prev = blocks[blocks.length - 1];
    if (bullet) {
      const ordered = /^\s*\d/.test(line);
      if (prev && prev.type === 'list' && prev.ordered === ordered) prev.items.push(bullet[1]);
      else blocks.push({ type: 'list', ordered, items: [bullet[1]] });
    } else if (heading) {
      blocks.push({ type: 'heading', text: heading[1] });
    } else if (!line.trim()) {
      blocks.push({ type: 'gap' });
    } else if (prev && prev.type === 'para') {
      prev.lines.push(line);
    } else {
      blocks.push({ type: 'para', lines: [line] });
    }
  }
  return blocks.filter((b, i, all) => b.type !== 'gap' || (i > 0 && i < all.length - 1 && all[i - 1].type !== 'gap'));
}

export default function ChatText({ text }) {
  return (
    <>
      {blocksOf(text).map((b, i) => {
        if (b.type === 'gap') return <div key={i} style={{ height: 6 }} />;
        if (b.type === 'heading') return <div key={i} style={{ fontWeight: 700, margin: '2px 0' }}>{inlineParts(b.text)}</div>;
        if (b.type === 'list') {
          const Tag = b.ordered ? 'ol' : 'ul';
          return (
            <Tag key={i} style={{ margin: '2px 0', paddingLeft: 18 }}>
              {b.items.map((it, j) => <li key={j} style={{ margin: '3px 0' }}>{inlineParts(it)}</li>)}
            </Tag>
          );
        }
        return (
          <p key={i} style={{ margin: 0 }}>
            {b.lines.map((l, j) => <React.Fragment key={j}>{j > 0 && <br />}{inlineParts(l)}</React.Fragment>)}
          </p>
        );
      })}
    </>
  );
}
