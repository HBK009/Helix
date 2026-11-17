// Is Moonshine streaming STT (already installed, no download) a viable
// replacement for whisper large-v3 on this CPU? Time server startup and a
// 7.55 s transcription on the identical fixture.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const EXE = 'C:\\Users\\admin\\.cache\\lemonade\\bin\\moonshine\\cpu\\moonshine-server\\moonshine-server.exe';
const MODEL = 'C:\\Users\\admin\\.cache\\huggingface\\hub\\models--UsefulSensors--moonshine-streaming\\snapshots\\da30bae714913eb0057e733bccb4700104afb1b0\\onnx\\medium';
const WAV = 'C:\\Users\\admin\\Helix\\bench-fixtures\\micpath_16k_mono.wav';
const PORT = 8091;

function multipart(buf, filename) {
  const b = '----m' + Date.now();
  return {
    body: Buffer.concat([
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: audio/wav\r\n\r\n`, 'utf8'),
      buf,
      Buffer.from(`\r\n--${b}--\r\n`, 'utf8'),
    ]),
    ct: `multipart/form-data; boundary=${b}`,
  };
}

function post(pathName, buf, filename) {
  return new Promise((resolve, reject) => {
    const mp = multipart(buf, filename);
    const r = http.request({
      hostname: '127.0.0.1', port: PORT, path: pathName, method: 'POST', agent: false,
      headers: { 'Content-Type': mp.ct, 'Content-Length': mp.body.length, Connection: 'close' },
      timeout: 120000,
    }, (res) => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { d += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject);
    r.on('timeout', () => { r.destroy(); reject(new Error('timeout')); });
    r.write(mp.body);
    r.end();
  });
}

function probe() {
  return new Promise((resolve) => {
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: '/', timeout: 2000, agent: false }, (res) => {
      res.resume();
      resolve(true);
    });
    r.on('error', () => resolve(false));
    r.on('timeout', () => { r.destroy(); resolve(false); });
    r.end();
  });
}

(async () => {
  const buf = fs.readFileSync(WAV);
  const audioSec = buf.readUInt32LE(40) / 2 / 16000;
  console.log('exe  :', EXE);
  console.log('model:', MODEL);
  console.log(`fixture: ${audioSec.toFixed(2)}s of 16 kHz audio\n`);

  const t0 = Date.now();
  const srv = spawn(EXE, ['--model-path', MODEL, '--port', String(PORT)], { cwd: path.dirname(EXE), windowsHide: true });
  let log = '';
  srv.stdout.on('data', (d) => { log += d.toString(); });
  srv.stderr.on('data', (d) => { log += d.toString(); });

  let ready = false;
  while (Date.now() - t0 < 180000) {
    await new Promise((r) => setTimeout(r, 200));
    if (await probe()) { ready = true; break; }
    if (srv.exitCode !== null) break;
  }
  console.log(`cold start -> ready: ${((Date.now() - t0) / 1000).toFixed(2)}s  ready=${ready}`);
  if (!ready) { console.log('LOG:', log.slice(-600)); srv.kill(); process.exit(1); }

  for (const p of ['/transcribe', '/inference']) {
    for (let i = 1; i <= 2; i++) {
      const t = Date.now();
      try {
        const r = await post(p, buf, 'clip.wav');
        const sec = (Date.now() - t) / 1000;
        console.log(`  ${p} call ${i}: ${sec.toFixed(2)}s status=${r.status} RTF=${(sec / audioSec).toFixed(2)}x`);
        console.log(`     ${r.body.slice(0, 180).replace(/\n/g, ' ')}`);
      } catch (e) {
        console.log(`  ${p} call ${i}: FAILED after ${((Date.now() - t) / 1000).toFixed(2)}s  ${e.message}`);
      }
    }
    const idx = log.indexOf('/transcribe') + log.indexOf('/inference');
    if (idx >= 0) break; // only try the first endpoint that works
  }

  srv.kill();
  await new Promise((r) => setTimeout(r, 500));
  console.log('\nserver log tail:', log.slice(-400).replace(/\n/g, ' | '));
  process.exit(0);
})();
