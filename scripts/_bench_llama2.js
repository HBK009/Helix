// llama-server round 2: fixed harness.
//  - agent:false / Connection: close, because Node's keep-alive socket pool was
//    reusing a socket the server had already closed (the ECONNRESET on call 2).
//  - asks llama-server for its own `timings` block to get real tok/s.
//  - dumps the raw reply so the Qwen3 empty-content case can be diagnosed.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const MODELS = {
  dolphin7b: 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--lmstudio-community--dolphin-2.8-mistral-7b-v02-GGUF\\snapshots\\5c9e6a3a006e9facc8f0895d89ea8bff3cff622d\\dolphin-2.8-mistral-7b-v02-Q4_K_M.gguf',
  qwen06b: 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--unsloth--Qwen3-0.6B-GGUF\\snapshots\\50968a4468ef4233ed78cd7c3de230dd1d61a56b\\Qwen3-0.6B-Q4_0.gguf',
};
const BUILDS = {
  cpu: 'C:\\Users\\admin\\.cache\\lemonade\\bin\\llamacpp\\cpu\\llama-server.exe',
  vulkan: 'C:\\Users\\admin\\.cache\\lemonade\\bin\\llamacpp\\vulkan\\llama-server.exe',
};
const PROMPT = 'You are a voice assistant on a laptop. In two short sentences, explain why offline speech recognition is slow.';

function health(port) {
  return new Promise((resolve) => {
    const r = http.request({ hostname: '127.0.0.1', port, path: '/health', timeout: 1500, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    r.on('error', () => resolve(false));
    r.on('timeout', () => { r.destroy(); resolve(false); });
    r.end();
  });
}

function postJson(port, pathName, obj, timeout = 300000) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(obj);
    const r = http.request({
      hostname: '127.0.0.1', port, path: pathName, method: 'POST', agent: false,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        Connection: 'close',
      },
      timeout,
    }, (res) => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { d += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject);
    r.on('timeout', () => { r.destroy(); reject(new Error('timeout')); });
    r.write(payload);
    r.end();
  });
}

// streaming completion -> TTFT (time to first non-empty token)
function chatStream(port, maxTokens) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      messages: [{ role: 'user', content: PROMPT }],
      max_tokens: maxTokens, temperature: 0.7, stream: true,
      timings_per_token: true,
    });
    const t = Date.now();
    let ttft = null, content = '', usage = null, timings = null;
    const r = http.request({
      hostname: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST', agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Connection: 'close' },
      timeout: 300000,
    }, (res) => {
      res.setEncoding('utf8');
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk;
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const s = line.slice(6).trim();
          if (s === '[DONE]') continue;
          try {
            const j = JSON.parse(s);
            if (j.usage) usage = j.usage;
            if (j.timings) timings = j.timings;
            // count ANY delta, including reasoning_content, so we can see Qwen3's shape
            const c = j.choices?.[0]?.delta?.content;
            const rc = j.choices?.[0]?.delta?.reasoning_content;
            if (c || rc) {
              if (ttft === null) ttft = (Date.now() - t) / 1000;
              if (c) content += c;
            }
          } catch {}
        }
      });
      res.on('end', () => resolve({ total: (Date.now() - t) / 1000, ttft, content, usage, timings }));
    });
    r.on('error', reject);
    r.on('timeout', () => { r.destroy(); reject(new Error('timeout')); });
    r.write(payload);
    r.end();
  });
}

async function trial(label, build, modelKey, port, maxTokens) {
  const exe = BUILDS[build], model = MODELS[modelKey];
  console.log(`\n=== ${label}`);
  console.log(`    model ${path.basename(model)} (${(fs.statSync(model).size / 1e9).toFixed(2)} GB)`);

  const t0 = Date.now();
  const srv = spawn(exe, ['-m', model, '--port', String(port), '-c', '4096', '-t', '8', '--host', '127.0.0.1', '-np', '1'],
    { cwd: path.dirname(exe), windowsHide: true });
  let log = '';
  srv.stdout.on('data', (d) => { log += d.toString(); });
  srv.stderr.on('data', (d) => { log += d.toString(); });

  let ready = false;
  while (Date.now() - t0 < 300000) {
    await new Promise((r) => setTimeout(r, 150));
    if (await health(port)) { ready = true; break; }
    if (srv.exitCode !== null) break;
  }
  const startSec = (Date.now() - t0) / 1000;
  console.log(`    cold start -> /health ready: ${startSec.toFixed(2)}s  ready=${ready}`);
  if (!ready) {
    console.log(`    LOG: ${log.slice(-500).replace(/\n/g, ' | ')}`);
    try { srv.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 1000));
    return;
  }

  for (let i = 1; i <= 3; i++) {
    try {
      const c = await chatStream(port, maxTokens);
      const genTps = c.timings ? (c.timings.predicted_per_second ?? null) : null;
      const ppTps = c.timings ? (c.timings.prompt_per_second ?? null) : null;
      const ptok = c.timings?.prompt_n ?? null;
      const ctok = c.timings?.predicted_n ?? null;
      console.log(`    call ${i}: total=${c.total.toFixed(2)}s  TTFT=${c.ttft === null ? 'n/a' : c.ttft.toFixed(2) + 's'}  ` +
        `prompt=${ptok}tok@${ppTps ? ppTps.toFixed(1) : '?'}tok/s  gen=${ctok}tok@${genTps ? genTps.toFixed(2) : '?'}tok/s  chars=${c.content.length}`);
      if (i === 1) console.log(`      reply: "${c.content.slice(0, 160).replace(/\n/g, ' ')}"`);
    } catch (e) {
      console.log(`    call ${i}: FAILED ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  try { srv.kill(); } catch {}
  await new Promise((r) => setTimeout(r, 1500));
}

(async () => {
  const which = process.argv[2] || 'all';
  if (which === 'all' || which === 'qwen') await trial('Qwen3-0.6B Q4_0 / cpu', 'cpu', 'qwen06b', 8081, 256);
  if (which === 'all' || which === 'dolphin') await trial('dolphin 7B Q4_K_M / cpu', 'cpu', 'dolphin7b', 8082, 128);
  if (which === 'all' || which === 'vulkan') await trial('dolphin 7B Q4_K_M / vulkan', 'vulkan', 'dolphin7b', 8083, 128);
  console.log('\ndone');
  process.exit(0);
})();
