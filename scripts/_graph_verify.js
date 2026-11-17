// Verify the refreshed graph actually covers the new modules and pet files.
const fs = require('fs');
const path = require('path');

const g = JSON.parse(fs.readFileSync(path.join(__dirname, 'graphify-out', 'graph.json'), 'utf8'));
const nodes = g.nodes || [];
const edges = g.links || g.edges || [];

const counts = new Map();
for (const n of nodes) {
  const f = n.source_file || n.source || '(unknown)';
  counts.set(f, (counts.get(f) || 0) + 1);
}

console.log(`nodes: ${nodes.length}  edges: ${edges.length}  files: ${counts.size}`);

const NEW = ['websearch', 'localllm', 'sessions', 'routines', 'whisperstt', 'pet.js', 'pet.html'];
console.log('\n--- newly added modules ---');
let found = 0;
for (const [f, k] of [...counts.entries()].sort()) {
  if (NEW.some((n) => f.includes(n))) {
    console.log(`  ${String(k).padStart(4)}  ${f}`);
    found++;
  }
}
console.log(found === 7 ? '  ALL 7 new files present in graph' : `  MISSING ${7 - found} of 7`);

console.log('\n--- all files ---');
for (const [f, k] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${String(k).padStart(4)}  ${f}`);
}