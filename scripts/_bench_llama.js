// llama-server cold start + warm completion timing on this hardware.
// Mirrors the exact spawn in backend/localllm.js startLlamaServer(), then
// measures TTFT via streaming because TTFT, not total, is what decides
// whether the assistant feels conversational.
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

function req(opts, body) {
  return new Promise((resolve, reject) => {
    const r = http.request(opts, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject);
    r.setTimeout(300000, () => { r.destroy(); reject(new Error('timeout')); });
    if (body) r.write(body);
    r.end();
  });
}

function health(port) {
  return new Promise((resolve) => {
    const r = http.request({ hostname: '127.0.0.1', port, path: '/health', timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    r.on('error', () => resolve(false));
    r.on('timeout', () => { r.destroy(); resolve(false); });
    r.end();
  });
}

// streaming chat completion, measuring time-to-first-token
function chatStream(port, maxTokens = 120) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      messages: [{ role: 'user', content: PROMPT }],
      max_tokens: maxTokens, temperature: 0.7, stream: true,
    });
    const t = Date.now();
    let ttft = null, chars = 0, content = '';
    const r = http.request({
      hostname: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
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
          const payloadStr = line.slice(6).trim();
          if (payloadStr === '[DONE]') continue;
          try {
            const j = JSON.parse(payloadStr);
            const c = j.choices?.[0]?.delta?.content;
            if (c) { if (ttft === null) ttft = (Date.now() - t) / 1000; chars += c.length; content += c; }
            if (j.usage) chars = chars; // keep simple
          } catch {}
        }
      });
      res.on('end', () => {
        const total = (Date.now() - t) / 1000;
        resolve({ total, ttft, chars, content });
      });
    });
    r.on('error', reject);
    r.on('timeout', () => { r.destroy(); reject(new Error('timeout')); });
    r.write(payload);
    r.end();
  });
}

async function trial(label, build, modelKey, port) {
  const exe = BUILDS[build];
  const model = MODELS[modelKey];
  if (!fs.existsSync(exe)) { console.log(`${label}: SKIP (no ${build} build)`); return; }

  console.log(`\n=== ${label}`);
  console.log(`    model ${path.basename(model)} (${(fs.statSync(model).size / 1e9).toFixed(2)} GB)`);

  const t0 = Date.now();
  const args = ['-m', model, '--port', String(port), '-c', '4096', '-t', '8', '--host', '127.0.0.1', '-np', '1'];
  const srv = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true });
  let log = '';
  srv.stdout.on('data', (d) => { log += d.toString(); });
  srv.stderr.on('data', (d) => { log += d.toString(); });

  let ready = false;
  while (Date.now() - t0 < 300000) {
    await new Promise((r) => setTimeout(r, 200));
    if (await health(port)) { ready = true; break; }
    if (srv.exitCode !== null) break;
  }
  const startSec = (Date.now() - t0) / 1000;
  console.log(`    cold start -> /health ready: ${startSec.toFixed(2)}s  ready=${ready}`);
  if (!ready) {
    console.log(`    LOG: ${log.slice(-400).replace(/\n/g, ' | ')}`);
    try { srv.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 800));
    return;
  }

  for (let i = 1; i <= 2; i++) {
    try {
      const c = await chatStream(port);
      const genToks = /"completion_tokens":(\d+)/.exec('');
      console.log(`    completion ${i}: total=${c.total.toFixed(2)}s  TTFT=${c.ttft === null ? 'n/a' : c.ttft.toFixed(2) + 's'}  chars=${c.chars}`);
      if (i === 1) console.log(`      reply: "${c.content.slice(0, 150).replace(/\n/g, ' ')}"`);
    } catch (e) {
      console.log(`    completion ${i}: FAILED ${e.message}`);
    }
  }
  // pull prompt-eval and generation rates out of the server log AFTER the runs
  const promptLine = log.match(/prompt eval time =\s*([\d.]+)\s*ms\s*\/\s*([\d.]+)\s*tokens\s*\(\s*([\d.]+)\s*tokens per sec\)/);
  const genLine = log.match(/eval time\s*=\s*([\d.]+)\s*ms\s*\/\s*(\d+)\s*runs\s*\(\s*([\d.]+)\s*tokens per sec\)/);
  if (promptLine) console.log(`    prompt eval: ${promptLine[1]}ms / ${promptLine[2]} tokens = ${promptLine[3]} tok/s`);
  if (genLine) console.log(`    generation:  ${genLine[1]}ms / ${genLine[2]} runs = ${genLine[3]} tok/s`);
  if (!promptLine && !genLine) console.log(`    (no server timing lines captured; log was ${log.length} bytes)`);

  try { srv.kill(); } catch {}
  await new Promise((r) => setTimeout(r, 1500));
}

(async () => {
  const which = process.argv[2] || 'all';
  if (which === 'all' || which === 'qwen') await trial('Qwen3-0.6B Q4_0 / cpu build', 'cpu', 'qwen06b', 8081);
  if (which === 'all' || which === 'dolphin') await trial('dolphin-2.8-mistral-7b Q4_K_M / cpu build', 'cpu', 'dolphin7b', 8082);
  if (which === 'all' || which === 'vulkan') await trial('dolphin-2.8-mistral-7b Q4_K_M / vulkan build', 'vulkan', 'dolphin7b', 8083);
  console.log('\ndone');
  process.exit(0);
})();
