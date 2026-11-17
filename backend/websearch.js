// Helix - Free Web Search & Page Reader
// Uses only free, key-less endpoints: DuckDuckGo Instant Answer API,
// DuckDuckGo HTML results, Wikipedia REST summary, and plain page fetching.

const https = require('https');
const http = require('http');
const zlib = require('zlib');
const { URL } = require('url');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Helix/1.0';

function rawRequest(urlString, { method = 'GET', body = null, headers = {}, timeout = 15000, redirects = 3 } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlString);
    } catch (err) {
      return reject(new Error(`Invalid URL: ${urlString}`));
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
      return reject(new Error('Only http and https URLs are supported'));
    }

    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        hostname: url.hostname,
        path: url.pathname + url.search,
        method,
        headers: {
          'User-Agent': UA,
          'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'gzip, deflate',
          ...headers
        },
        timeout
      },
      (res) => {
        const status = res.statusCode || 0;

        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirects > 0) {
          res.resume();
          const next = new URL(res.headers.location, urlString).toString();
          return resolve(rawRequest(next, { method, body, headers, timeout, redirects: redirects - 1 }));
        }

        const chunks = [];
        const encoding = (res.headers['content-encoding'] || '').toLowerCase();
        const target = encoding === 'gzip'
          ? res.pipe(zlib.createGunzip())
          : encoding === 'deflate'
            ? res.pipe(zlib.createInflate())
            : res;

        target.on('data', (c) => chunks.push(c));
        target.on('error', reject);
        target.on('end', () => {
          resolve({
            status,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            url: urlString
          });
        });
      }
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Request timed out: ${url.hostname}`));
    });
    if (body) req.write(body);
    req.end();
  });
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ');
}

function stripHtml(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/\s+/g, ' ').trim();
}

function htmlToText(html, maxChars = 6000) {
  const body = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const text = decodeEntities(
    body
      .replace(/<\/(p|div|h[1-6]|li|tr|section|article|br)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  );

  return text
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .slice(0, maxChars);
}

/**
 * DuckDuckGo HTML scraping for real web results (no API key needed).
 */
async function duckDuckGoHtml(query, maxResults = 5) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await rawRequest(url, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });

  const results = [];
  const linkRe = /<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippets = [];
  let m;
  while ((m = snippetRe.exec(res.body)) !== null) snippets.push(stripHtml(m[1]));

  let i = 0;
  while ((m = linkRe.exec(res.body)) !== null && results.length < maxResults) {
    let href = decodeEntities(m[1]);
    if (href.includes('duckduckgo.com/l/?uddg=')) {
      const wrapped = href.match(/uddg=([^&]+)/);
      if (wrapped) {
        try { href = decodeURIComponent(wrapped[1]); } catch {}
      }
    }
    results.push({
      title: stripHtml(m[2]),
      url: href,
      snippet: snippets[i] || ''
    });
    i++;
  }
  return results;
}

/**
 * DuckDuckGo Instant Answer API (free, key-less).
 */
async function duckDuckGoInstant(query) {
  const res = await rawRequest(
    `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`
  );
  try {
    const data = JSON.parse(res.body);
    const related = (data.RelatedTopics || [])
      .filter((t) => t.Text && t.FirstURL)
      .slice(0, 4)
      .map((t) => ({ title: t.Text.split(' - ')[0], url: t.FirstURL, snippet: t.Text }));

    return {
      abstract: data.AbstractText || data.Answer || '',
      abstractSource: data.AbstractSource || data.AnswerSource || '',
      definition: (data.Definition || '').split('\n')[0],
      related
    };
  } catch (err) {
    throw new Error('Could not parse DuckDuckGo response');
  }
}

/**
 * Main web search. Tries DDG instant answer plus HTML results.
 */
async function webSearch(query, maxResults = 5) {
  if (!query || !String(query).trim()) {
    throw new Error('Search query is empty');
  }
  const q = String(query).trim();

  const out = { query: q, answer: '', source: '', results: [], provider: 'duckduckgo' };

  try {
    const instant = await duckDuckGoInstant(q);
    out.answer = instant.abstract || instant.definition || '';
    out.source = instant.abstractSource || '';
    out.related = instant.related;
  } catch {
    out.answer = '';
  }

  try {
    out.results = await duckDuckGoHtml(q, maxResults);
  } catch {
    out.results = out.related || [];
  }

  if (!out.results.length && !out.answer) {
    try {
      const wiki = await rawRequest(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(q.replace(/\s+/g, '_'))}`
      );
      if (wiki.status === 200) {
        const data = JSON.parse(wiki.body);
        out.answer = data.extract || '';
        out.source = data.content_urls?.desktop?.page || 'Wikipedia';
      }
    } catch {}
  }

  if (!out.results.length && !out.answer) {
    throw new Error('No search results found (the free endpoints may be rate limited)');
  }
  return out;
}

/**
 * Fetch a web page and return readable text.
 */
async function fetchPage(url, maxChars = 6000) {
  const res = await rawRequest(url);
  if (res.status >= 400) {
    throw new Error(`Page returned HTTP ${res.status}`);
  }
  const titleMatch = res.body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return {
    url,
    title: titleMatch ? stripHtml(titleMatch[1]) : new URL(url).hostname,
    text: htmlToText(res.body, maxChars)
  };
}

module.exports = {
  webSearch,
  fetchPage,
  duckDuckGoHtml,
  duckDuckGoInstant,
  htmlToText,
  stripHtml,
  rawRequest
};