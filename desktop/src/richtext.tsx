// Rendering a reply, in this window, from the tree public/rich.js builds.
// The desktop page loads that parser as a plain script (scripts/postbuild.mjs links it),
// so the desktop and the chat window show the same blocks instead of two regex flavours.
import { useMemo } from 'react'

export interface RichSpan { t: 'text' | 'code' | 'path' | 'link' | 'strong' | 'em'; text?: string; href?: string; c?: RichSpan[] }
export type RichBlock =
  | { type: 'p' | 'quote' | 'h'; level?: number; spans: RichSpan[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'list'; ordered: boolean; items: RichSpan[][] }
  | { type: 'table'; head: RichSpan[][]; rows: RichSpan[][][] }
  | { type: 'rule' }

interface RichApi { blocks: (text: string) => RichBlock[]; plain: (text: string) => string }

declare global {
  interface Window { HelixRich?: RichApi }
}

type Toast = (text: string, kind?: 'info' | 'ok' | 'error') => void

/** The reply as plain text: for speech and copying, where markup would be read out loud. */
export const richPlain = (text: string): string => (window.HelixRich ? window.HelixRich.plain(text) : text)

const copy = async (value: string, note: string, toast?: Toast) => {
  try { await navigator.clipboard.writeText(value); toast?.(note, 'ok') }
  catch { toast?.('Could not copy that', 'error') }
}

function Spans({ spans, toast }: { spans: RichSpan[]; toast?: Toast }) {
  return (
    <>
      {spans.map((s, i) => {
        if (s.t === 'code') return <code key={i} className="rich-inline">{s.text}</code>
        if (s.t === 'strong') return <strong key={i}><Spans spans={s.c || []} toast={toast} /></strong>
        if (s.t === 'em') return <em key={i}><Spans spans={s.c || []} toast={toast} /></em>
        // Links and paths are copyable, not clickable: the app blocks navigation and has
        // no channel for opening a URL from a page, so this does the one honest thing.
        if (s.t === 'link') return <button key={i} className="rich-token rich-link" title={`Copy ${s.href}`} onClick={() => void copy(s.href || '', 'Link copied', toast)}>{s.text}</button>
        if (s.t === 'path') return <button key={i} className="rich-token rich-path" title="Copy this path" onClick={() => void copy(s.text || '', 'Path copied', toast)}>{s.text}</button>
        return <span key={i}>{s.text}</span>
      })}
    </>
  )
}

function Block({ block, toast }: { block: RichBlock; toast?: Toast }) {
  switch (block.type) {
    case 'code':
      return (
        <div className="rich-code">
          <div className="rich-code-bar"><span>{block.lang || 'code'}</span><button onClick={() => void copy(block.text, 'Code copied', toast)}>Copy</button></div>
          <pre>{block.text}</pre>
        </div>
      )
    case 'h':
      return <p className={`rich-heading rich-h${Math.min(6, Math.max(1, block.level || 1))}`}><Spans spans={block.spans} toast={toast} /></p>
    case 'quote':
      return <blockquote className="rich-quote"><Spans spans={block.spans} toast={toast} /></blockquote>
    case 'list':
      return block.ordered
        ? <ol className="rich-list">{block.items.map((item, i) => <li key={i}><Spans spans={item} toast={toast} /></li>)}</ol>
        : <ul className="rich-list">{block.items.map((item, i) => <li key={i}><Spans spans={item} toast={toast} /></li>)}</ul>
    case 'table':
      return (
        <div className="rich-table-wrap">
          <table className="rich-table">
            <thead><tr>{block.head.map((cell, i) => <th key={i}><Spans spans={cell} toast={toast} /></th>)}</tr></thead>
            <tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}><Spans spans={cell} toast={toast} /></td>)}</tr>)}</tbody>
          </table>
        </div>
      )
    case 'rule':
      return <hr className="rich-rule" />
    default:
      return <p className="msg-text"><Spans spans={block.spans} toast={toast} /></p>
  }
}

/** A reply, rendered. Falls back to the plain paragraph if the parser is not loaded. */
export function RichText({ text, toast }: { text: string; toast?: Toast }) {
  const blocks = useMemo(() => (window.HelixRich ? window.HelixRich.blocks(text) : null), [text])
  if (!blocks) return <p className="msg-text">{text}</p>
  return <div className="rich">{blocks.map((block, i) => <Block key={i} block={block} toast={toast} />)}</div>
}
