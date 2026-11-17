// Helix - rich replies.
// One parser for every chat surface. The model writes markdown-ish prose, and both
// the chat window (public/renderer.js) and the desktop build (desktop/src/richtext.tsx)
// turn it into the same tree here, so a reply reads the same in both windows.
//
// It returns data, never HTML: each window builds its own elements with text nodes.
// That keeps the pages' "no innerHTML" rule, and keeps this file testable in Node.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HelixRich = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
  const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
  const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const QUOTE = /^\s{0,3}>\s?(.*)$/;
  const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
  const NUMBER = /^\s{0,3}\d{1,2}[.)]\s+(.*)$/;
  const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

  const isBlank = (line) => !line.trim();

  // A URL at the start of a string, without the punctuation that usually follows it.
  function trimTail(url) {
    let out = String(url);
    while (/[.,;:!?'"]$/.test(out)) out = out.slice(0, -1);
    // A closing bracket belongs to the sentence unless the URL opened one.
    while (out.endsWith(')') && (out.match(/\(/g) || []).length < (out.match(/\)/g) || []).length) out = out.slice(0, -1);
    return out;
  }

  // Inline markup: code, links, bold, italics, Windows paths, bare URLs.
  // Everything else is text; nothing is ever interpreted as HTML.
  function inline(text, depth) {
    depth = depth || 0;
    const out = [];
    const full = String(text == null ? '' : text);
    let buf = '';
    let i = 0;
    const flush = () => { if (buf) { out.push({ t: 'text', text: buf }); buf = ''; } };

    while (i < full.length) {
      const ch = full[i];

      // `code`
      if (ch === '`') {
        let ticks = 1;
        while (full[i + ticks] === '`') ticks++;
        const close = full.indexOf('`'.repeat(ticks), i + ticks);
        if (close > i + ticks) {
          flush();
          out.push({ t: 'code', text: full.slice(i + ticks, close).trim() });
          i = close + ticks;
          continue;
        }
        buf += ch; i++; continue;
      }

      // [label](https://…)
      if (ch === '[' && depth < 3) {
        const m = /^\[([^\]\n]{1,160})\]\((https?:\/\/[^\s)]{1,600})\)/.exec(full.slice(i));
        if (m) { flush(); out.push({ t: 'link', text: m[1], href: trimTail(m[2]) }); i += m[0].length; continue; }
      }

      // **bold**
      if (ch === '*' && full[i + 1] === '*') {
        const close = full.indexOf('**', i + 2);
        if (close > i + 2) { flush(); out.push({ t: 'strong', c: inline(full.slice(i + 2, close), depth + 1) }); i = close + 2; continue; }
      }

      // *italics* (a lone star, not part of a bullet or a bold pair)
      if (ch === '*') {
        let close = full.indexOf('*', i + 1);
        while (close > -1 && full[close + 1] === '*') close = full.indexOf('*', close + 2);
        if (close > i + 1 && full[close - 1] !== ' ') {
          flush(); out.push({ t: 'em', c: inline(full.slice(i + 1, close), depth + 1) }); i = close + 1; continue;
        }
      }

      // C:\some\path or \\server\share
      if ((ch === '\\' && full[i + 1] === '\\') || (/[A-Za-z]/.test(ch) && full[i + 1] === ':' && full[i + 2] === '\\')) {
        const m = /^(?:\\\\[^\s"'<>|*?\n]+|[A-Za-z]:\\[^\s"'<>|*?\n]+)/.exec(full.slice(i));
        if (m && m[0].length > 3) {
          const path = m[0].replace(/[.,;:!?]+$/, '');
          flush(); out.push({ t: 'path', text: path }); i += path.length; continue;
        }
      }

      // a bare https://… link
      if ((ch === 'h' || ch === 'H') && /^https?:\/\//i.test(full.slice(i))) {
        const m = /^https?:\/\/[^\s<>"'\]]+/i.exec(full.slice(i));
        if (m) {
          const href = trimTail(m[0]);
          flush(); out.push({ t: 'link', text: href, href }); i += href.length; continue;
        }
      }

      buf += ch;
      i++;
    }
    flush();
    return out;
  }

  const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

  /** Parse a reply into blocks. Never throws; anything unrecognised is a paragraph. */
  function blocks(text) {
    const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (isBlank(line)) { i++; continue; }

      // ``` fenced code, language optional, closing fence optional (streaming text has none yet)
      const fence = FENCE.exec(line);
      if (fence) {
        const mark = fence[1][0];
        const body = [];
        i++;
        while (i < lines.length && !new RegExp('^\\s{0,3}' + (mark === '`' ? '`{3,}' : '~{3,}') + '\\s*$').test(lines[i])) { body.push(lines[i]); i++; }
        if (i < lines.length) i++;
        out.push({ type: 'code', lang: (fence[2] || '').toLowerCase(), text: body.join('\n') });
        continue;
      }

      const heading = HEADING.exec(line);
      if (heading) { out.push({ type: 'h', level: heading[1].length, spans: inline(heading[2]) }); i++; continue; }

      if (RULE.test(line)) { out.push({ type: 'rule' }); i++; continue; }

      if (QUOTE.test(line)) {
        const parts = [];
        while (i < lines.length) {
          const m = QUOTE.exec(lines[i]);
          if (!m) break;
          parts.push(m[1]); i++;
        }
        out.push({ type: 'quote', spans: inline(parts.join('\n')) });
        continue;
      }

      // A table needs its ---- separator row to count; otherwise the pipes are just text.
      if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
        const head = cells(line).map((c) => inline(c));
        i += 2;
        const rows = [];
        while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) { rows.push(cells(lines[i]).map((c) => inline(c))); i++; }
        out.push({ type: 'table', head, rows });
        continue;
      }

      // Lists. A continuation line (indented, not a new item) belongs to the last item.
      if (BULLET.test(line) || NUMBER.test(line)) {
        const ordered = !BULLET.test(line);
        const items = [];
        while (i < lines.length) {
          const m = ordered ? NUMBER.exec(lines[i]) : BULLET.exec(lines[i]);
          if (!m) break;
          let item = m[1];
          i++;
          while (i < lines.length && !isBlank(lines[i]) && !BULLET.test(lines[i]) && !NUMBER.test(lines[i]) && /^\s+/.test(lines[i])) {
            item += ' ' + lines[i].trim().replace(/^[-*+]\s+/, ''); i++;
          }
          items.push(inline(item));
        }
        out.push({ type: 'list', ordered, items });
        continue;
      }

      // Everything else is a paragraph, up to the next blank line or block start.
      const para = [];
      while (i < lines.length && !isBlank(lines[i]) && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !RULE.test(lines[i])
        && !QUOTE.test(lines[i]) && !BULLET.test(lines[i]) && !NUMBER.test(lines[i])) {
        para.push(lines[i].replace(/\s+$/, '')); i++;
      }
      out.push({ type: 'p', spans: inline(para.join('\n')) });
    }
    return out;
  }

  function flat(spans) {
    return (spans || []).map((s) => {
      if (s.t === 'text' || s.t === 'code' || s.t === 'path') return s.text;
      if (s.t === 'link') return s.text;
      return s.c ? flat(s.c) : '';
    }).join('');
  }

  /** The same reply as readable text, for speech and for copying. */
  function plain(text) {
    return blocks(text).map((b) => {
      if (b.type === 'code') return b.text;
      if (b.type === 'rule') return '';
      if (b.type === 'table') return [b.head, ...b.rows].map((row) => row.map(flat).join(' | ')).join('\n');
      if (b.type === 'list') return b.items.map((it, n) => (b.ordered ? `${n + 1}. ` : '- ') + flat(it)).join('\n');
      return flat(b.spans);
    }).filter((s) => s.trim()).join('\n\n').trim();
  }

  return { blocks, inline, flat, plain };
});
