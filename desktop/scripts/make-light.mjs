// Generates src/light.css, the light theme, from the dark stylesheets.
//
// The dark design is written with literal colours, so a light theme is made by
// re-colouring a copy of every rule that sets a colour and scoping it to
// html[data-theme="light"]. Nothing is edited by hand: change the dark CSS, run
// `npm run light`, and the light theme follows. The orb, the camera view and the
// code preview stay dark on purpose, so they are left out.
//
//   surfaces (backgrounds, borders, shadows)  lightness is inverted and softened
//   text (color, fill, stroke)                 inverted, and kept dark enough to read
//   text on a bright accent (a button)         plainly inverted, so it stays readable
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '..', 'src')
const read = (f) => readFileSync(join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const KEEP_DARK = /\b(orb(?!-label)|orbit|waveform|scan-line|focus-corner|camera-view|mini-preview|file-preview|companion|brand-mark|status-pulse|toggle)\b/
const SURFACE = /^(background|background-color|background-image|border|border-(top|right|bottom|left)(-color)?|border-color|outline|outline-color|box-shadow|text-shadow|filter)$/
const TEXT = /^(color|fill|stroke|caret-color)$/
const COLOR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})\b|rgba?\([^)]*\)|(?<![\w-])(?:white|black)(?![\w-])/gi

// ── colour maths ──
function parse(token) {
  const t = token.toLowerCase()
  if (t === 'white') return [255, 255, 255, 1]
  if (t === 'black') return [0, 0, 0, 1]
  if (t.startsWith('#')) {
    let h = t.slice(1)
    if (h.length <= 4) h = [...h].map((c) => c + c).join('')
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1]
  }
  const n = t.match(/[\d.]+%?/g).map((v) => (v.endsWith('%') ? parseFloat(v) * 2.55 : parseFloat(v)))
  return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1]
}
function toHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
  const d = max - min
  if (!d) return [0, 0, l]
  const s = d / (1 - Math.abs(2 * l - 1))
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [(h * 60 + 360) % 360, s, l]
}
function fromHsl([h, s, l]) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return [r + m, g + m, b + m].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255))
}
const out = ([r, g, b], a) => (a >= 0.995 ? `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}` : `rgba(${r}, ${g}, ${b}, ${Math.round(a * 100) / 100})`)

function surface(token, shadow) {
  const [r, g, b, a] = parse(token)
  const [h, s, l] = toHsl([r, g, b])
  // A dark surface becomes a pale one; a bright accent stays an accent, a touch deeper.
  const nl = l < 0.4 ? 1 - l * 0.95 : 1 - l
  const ns = l < 0.4 ? s * 0.5 : s
  return out(fromHsl([h, ns, Math.max(0.05, Math.min(0.99, nl))]), shadow ? a * 0.55 : a)
}
// WCAG contrast, to make sure converted text can be read on the pale page.
const lum = ([r, g, b]) => { const f = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2] }
const PAGE = lum([242, 244, 249])
const ratio = (rgb) => (PAGE + 0.05) / (lum(rgb) + 0.05)
const TARGET = 5.4   // above 4.5, so text still reads on slightly tinted panels

function text(token, onAccent) {
  const [r, g, b, a] = parse(token)
  const [h, s, l] = toHsl([r, g, b])
  if (onAccent) return out(fromHsl([h, s, 1 - l]), a)
  // Light text on dark becomes dark text on light; then it is darkened until it is readable.
  let nl = Math.min(0.4, 1 - l)
  let rgb = fromHsl([h, Math.min(1, s * 1.05), nl])
  while (ratio(rgb) < TARGET && nl > 0.05) { nl -= 0.01; rgb = fromHsl([h, Math.min(1, s * 1.05), nl]) }
  return out(rgb, a)
}

// ── a tiny CSS reader: rules, @media (recursed), everything else skipped ──
function blocks(css) {
  const list = []
  let i = 0
  while (i < css.length) {
    const open = css.indexOf('{', i), semi = css.indexOf(';', i)
    if (open < 0) break
    if (semi >= 0 && semi < open) { i = semi + 1; continue }          // @import ...;
    let depth = 1, j = open + 1
    while (j < css.length && depth) { const ch = css[j++]; if (ch === '{') depth++; else if (ch === '}') depth-- }
    list.push({ prelude: css.slice(i, open).trim(), body: css.slice(open + 1, j - 1) })
    i = j
  }
  return list
}
function split(text, sep) {
  const parts = []
  let depth = 0, cur = ''
  for (const ch of text) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === sep && !depth) { parts.push(cur); cur = '' } else cur += ch
  }
  if (cur.trim()) parts.push(cur)
  return parts
}

function themed(selector) {
  const sel = selector.trim()
  if (sel === ':root' || sel === 'html') return 'html[data-theme="light"]'
  return `html[data-theme="light"] ${sel}`
}

function ruleCss(prelude, body) {
  const selectors = split(prelude, ',').map((s) => s.trim()).filter((s) => s && !KEEP_DARK.test(s))
  if (!selectors.length) return ''
  const decls = split(body, ';').map((d) => d.trim()).filter(Boolean).map((d) => { const k = d.indexOf(':'); return [d.slice(0, k).trim(), d.slice(k + 1).trim()] })
  // Does this rule paint a bright accent behind its text?
  let onAccent = false
  for (const [prop, value] of decls) {
    if (prop === 'background' || prop === 'background-color') {
      const first = value.match(COLOR)
      if (first) { const [r, g, b] = parse(first[0]); const [, s, l] = toHsl([r, g, b]); onAccent = l > 0.38 && s > 0.4 }
    }
  }
  const changed = []
  for (const [prop, value] of decls) {
    COLOR.lastIndex = 0
    if (!COLOR.test(value)) continue
    COLOR.lastIndex = 0
    const isText = TEXT.test(prop), isSurface = SURFACE.test(prop)
    if (!isText && !isSurface) continue
    const shadow = /shadow/.test(prop)
    changed.push(`${prop}: ${value.replace(COLOR, (t) => (isText ? text(t, onAccent) : surface(t, shadow)))}`)
  }
  if (!changed.length) return ''
  return `${selectors.map(themed).join(',\n')} { ${changed.join('; ')}; }\n`
}

function walk(list) {
  let css = ''
  for (const { prelude, body } of list) {
    if (prelude.startsWith('@media')) { const inner = walk(blocks(body)); if (inner) css += `${prelude} {\n${inner}}\n` }
    else if (!prelude.startsWith('@')) css += ruleCss(prelude, body)
  }
  return css
}

const dark = ['aura.css', 'sidebar.css', 'extra.css'].map(read).join('\n')
// Things that stay dark in the light theme (the orb, the camera and screen previews, the code box)
// need their text kept light, because the page's text colour is now dark.
const STAY_DARK = ['.mini-preview', '.camera-view', '.file-preview'].map((s) => `html[data-theme="light"] ${s}`).join(',\n') + ' { color: #cfe3f3; }\n'
const generated = walk(blocks(dark)) + STAY_DARK
const header = `/* GENERATED by scripts/make-light.mjs from aura.css, sidebar.css and extra.css. Do not edit:
   change the dark CSS and run "npm run light". */\n`
const next = header + generated
const target = join(src, 'light.css')
// `--check` writes nothing: it fails when light.css is not what the dark CSS would produce.
if (process.argv.includes('--check')) {
  const current = existsSync(target) ? readFileSync(target, 'utf8') : ''
  if (current !== next) { console.error('light.css is out of date. Run "npm run light" in desktop/.'); process.exit(1) }
  console.log('light.css is up to date')
} else {
  writeFileSync(target, next)
  console.log(`light.css: ${generated.split('\n').length} lines`)
}
