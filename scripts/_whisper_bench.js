// Compare one-shot whisper-cli.exe against a resident whisper-server.exe.
// This is the evidence for the single biggest available speedup.
const fs = require('fs');
const path = require('path');
const os = require('os');

const kokoro = require('../backend/kokoro');

function sec(t) {
  return `${((Date.now() - t) / 1000).toFixed(1)}s`;
}

// whisper-server expects multipart/form-data, not a raw audio body.
function multipart(buf, filename) {
  const boundary = '----helixbench' + Date.now();
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: audio/wav\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    body: Buffer.concat([head, buf, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function post(url, buf, filename) {
  const http = require('http');
  const mp = multipart(buf, filename);
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': mp.contentType, 'Content-Length': mp.body.length },
      },
      (r) => {
        let d = '';
        r.on('data', (c) => (d += c));
        r.on('end', () => resolve(d));
      }
    );
    req.on('error', reject);
    req.write(mp.body);
    req.end();
  });
}

(async () => {
  // Make a real speech clip with Kokoro.
  const wav = await kokoro.synthesize('Hello, I am Helix. Your assistant is ready.');
  if (!wav.success) {
    console.log('could not synthesize test audio:', wav.error);
    process.exit(1);
  }
  const baseName = path.basename(wav.filePath);
  const buf = fs.readFileSync(wav.filePath);
  console.log(`test clip: ${baseName} (${(buf.length / 1024).toFixed(0)} KB)\n`);

  // 1. Resident server, first call (model already loaded since server start).
  let t = Date.now();
  let r1 = await post('http://127.0.0.1:8090/inference', buf, baseName).catch((e) => 'ERR ' + e.message);
  console.log(`whisper-server  call 1: ${sec(t)}  -> ${JSON.stringify(String(r1).slice(0, 120))}`);

  t = Date.now();
  let r2 = await post('http://127.0.0.1:8090/inference', buf, baseName).catch((e) => 'ERR ' + e.message);
  console.log(`whisper-server  call 2: ${sec(t)}  -> ${JSON.stringify(String(r2).slice(0, 120))}`);

  t = Date.now();
  let r3 = await post('http://127.0.0.1:8090/inference', buf, baseName).catch((e) => 'ERR ' + e.message);
  console.log(`whisper-server  call 3: ${sec(t)}  -> ${JSON.stringify(String(r3).slice(0, 120))}`);

  // 2. For contrast, the one-shot path Helix uses today.
  const whisper = require('../backend/whisperstt');
  t = Date.now();
  const cli = await whisper.transcribeWav(wav.filePath);
  console.log(`\nwhisper-cli     (current): ${sec(t)}  -> ${JSON.stringify(String(cli && cli.text).slice(0, 120))}`);

  console.log('\nA resident server loads the 3.1 GB model once at startup and keeps it');
  console.log('warm, so every later transcription avoids that load entirely.');
  process.exit(0);
})();