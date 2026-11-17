// Decisive experiment: does a RESIDENT whisper-server remove the ~29.7 s
// per-turn model load that whisper-cli pays every single invocation?
// Times server startup-to-ready, then three consecutive /inference calls.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const EXE = 'C:\\Users\\admin\\.cache\\lemonade\\bin\\whispercpp\\cpu\\whisper-server.exe';
const MODEL = 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--ggerganov--whisper.cpp\\snapshots\\5359861c739e955e79d9a303bcbc70fb988958b1\\ggml-large-v3.bin';
const WAV = 'C:\\Users\\admin\\Helix\\bench-fixtures\\micpath_16k_mono.wav';
const PORT = 8090;

function multipart(buf, filename) {
  const boundary = '----bench' + Date.now();
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
    `Content-Type: audio/wav\r\n\r\n`, 'utf8');
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return { body: Buffer.concat([head, buf, tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

function post(url, buf, filename) {
  return new Promise((resolve, reject) => {
    const mp = multipart(buf, filename);
    const u = new URL(url);
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
      headers: { 'Content-Type': mp.contentType, 'Content-Length': mp.body.length },
      timeout: 300000,
    }, (r) => {
      let d = '';
      r.on('data', (c) => { d += c; });
      r.on('end', () => resolve({ status: r.statusCode, body: d }));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.write(mp.body);
    req.end();
  });
}

function probe() {
  return new Promise((resolve) => {
    const req = http.request({ hostname: '127.0.0.1', port: PORT, path: '/', timeout: 2000 }, (r) => {
      r.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
}

(async () => {
  console.log('exe:', EXE);
  console.log(`model: ${(fs.statSync(MODEL).size / 1e9).toFixed(2)} GB`);
  console.log('');

  const buf = fs.readFileSync(WAV);
  const audioSec = buf.readUInt32LE(40) / 2 / 16000;
  console.log(`fixture: ${path.basename(WAV)}  ${audioSec.toFixed(2)}s of 16 kHz audio\n`);

  // ---- start resident server, time to ready ----
  console.log('--- whisper-server cold start ---');
  const t0 = Date.now();
  const args = ['-m', MODEL, '--host', '127.0.0.1', '--port', String(PORT), '-t', '6', '--threads', '6'];
  const srv = spawn(EXE, args, { cwd: path.dirname(EXE), windowsHide: true });
  let log = '';
  srv.stdout.on('data', (d) => { log += d.toString(); });
  srv.stderr.on('data', (d) => { log += d.toString(); });

  let ready = false;
  while (Date.now() - t0 < 300000) {
    await new Promise((r) => setTimeout(r, 300));
    if (await probe()) { ready = true; break; }
  }
  const startSec = (Date.now() - t0) / 1000;
  console.log(`  ready after ${startSec.toFixed(2)}s  ready=${ready}`);
  if (!ready) {
    console.log('  LOG TAIL:', log.slice(-800));
    srv.kill();
    process.exit(1);
  }

  // ---- resident calls ----
  console.log('\n--- resident /inference calls (model already resident) ---');
  for (let i = 1; i <= 3; i++) {
    const t = Date.now();
    try {
      const r = await post(`http://127.0.0.1:${PORT}/inference`, buf, 'clip.wav');
      const sec = (Date.now() - t) / 1000;
      let parsed = r.body;
      try { parsed = JSON.parse(r.body).text; } catch {}
      console.log(`  call ${i}: ${sec.toFixed(2)}s  status=${r.status}  "${String(parsed).slice(0, 90)}"`);
      console.log(`          RTF=${(sec / audioSec).toFixed(2)}x`);
    } catch (e) {
      console.log(`  call ${i}: FAILED after ${((Date.now() - t) / 1000).toFixed(2)}s  ${e.message}`);
    }
  }

  srv.kill();
  await new Promise((r) => setTimeout(r, 500));
  console.log('\nserver stopped');
  process.exit(0);
})();
