// Helix - lightweight, source-aware research brief for information requests.
// This is deliberately retrieval, not autonomous self-modification. It gives the
// agent current public facts, while installing software or changing Helix still
// goes through the normal approval gate.
const { webSearch } = require('./websearch');
const { wrapUntrusted } = require('./guard');

const DIRECT_ACTION = /^(?:open|launch|start|stop|close|create|write|save|delete|rename|move|copy|send|set|turn|change|install|run|execute|click|type|scroll|remind|play|pause|mute|unmute)\b/i;
const KNOWLEDGE_CUE = /(?:\?|\b(?:what|who|when|where|why|how|which|explain|compare|recommend|research|learn|lookup|latest|current|today|recent|version|release|documentation|docs|api|error|issue|problem)\b)/i;
const LOCAL_CONTEXT = /\b(?:you|your|helix|my (?:computer|pc|files|settings|screen|system|disk|memory|downloads))\b/i;

function needsResearch(prompt) {
  const text = String(prompt || '').trim();
  return text.length >= 8 && !DIRECT_ACTION.test(text) && !LOCAL_CONTEXT.test(text) && KNOWLEDGE_CUE.test(text);
}

function compact(result) {
  const rows = [];
  if (result.answer) rows.push(`Overview (${result.source || 'search'}): ${String(result.answer).slice(0, 900)}`);
  for (const item of (result.results || []).slice(0, 4)) {
    if (!item || !item.url) continue;
    rows.push(`Source: ${String(item.title || item.url).slice(0, 160)}\nURL: ${String(item.url).slice(0, 500)}\nSummary: ${String(item.snippet || '').slice(0, 500)}`);
  }
  return rows.join('\n\n').slice(0, 4000);
}

async function researchBrief(prompt) {
  if (!needsResearch(prompt)) return null;
  try {
    const result = await webSearch(prompt, 4);
    const text = compact(result);
    if (!text) return null;
    return {
      query: result.query,
      sourceCount: (result.results || []).length,
      content: wrapUntrusted('web research brief', text)
    };
  } catch (err) {
    return { query: String(prompt).slice(0, 240), sourceCount: 0, error: String(err.message || err).slice(0, 240) };
  }
}

module.exports = { needsResearch, compact, researchBrief };
