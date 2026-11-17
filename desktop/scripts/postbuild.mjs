// Copies the shared avatar files and the reply parser next to the build and links them
// from index.html, so the desktop companion uses the same avatars as the pet and its
// chat reads replies with the same parser as the chat window.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const dist = join(here, '..', 'dist')
const pub = join(here, '..', '..', 'public')
copyFileSync(join(pub, 'avatars.js'), join(dist, 'avatars.js'))
copyFileSync(join(pub, 'avatars.css'), join(dist, 'avatars.css'))
copyFileSync(join(pub, 'rich.js'), join(dist, 'rich.js'))
const file = join(dist, 'index.html')
let html = readFileSync(file, 'utf8')
if (!html.includes('avatars.js')) {
  html = html.replace('</head>', '    <link rel="stylesheet" href="./avatars.css">\n    <script src="./avatars.js"></script>\n  </head>')
  writeFileSync(file, html)
}
// The parser is a plain script, so it is in place before the deferred bundle runs.
if (!html.includes('rich.js')) {
  html = html.replace('</head>', '    <script src="./rich.js"></script>\n  </head>')
  writeFileSync(file, html)
}
console.log('postbuild: avatars and reply parser linked')
