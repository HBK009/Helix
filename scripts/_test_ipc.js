// Helix - IPC surface verification. Runs inside Electron so the real IPC
// boundary is exercised rather than inspected.
//
// Usage:  npx electron _test_ipc.js
//
// The handler registry is private in this Electron version, so channel
// existence is proven the only way that actually counts: invoking each channel
// from the renderer and catching "no handler registered". It also loads the
// real UI and fails on genuine renderer console errors.

const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`);
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const PROJECT = __dirname;

  // 1. Load the real main.js so every handler registers for real.
  require(path.join(PROJECT, 'main.js'));
  await new Promise((r) => setTimeout(r, 1500));

  const preloadSrc = fs.readFileSync(path.join(PROJECT, 'preload.js'), 'utf8');
  const channels = [...new Set(
    [...preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
  )];
  record('preload bridge declares channels', channels.length >= 30, `${channels.length} unique channels`);

  // 2. Load the real UI and capture genuine renderer errors.
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(PROJECT, 'preload.js'),
      contextIsolation: true,
      // nodeIntegration is enabled ONLY in this harness so the probe can reach
      // ipcRenderer directly. Production main.js keeps it false.
      nodeIntegration: true,
      sandbox: false
    }
  });

  const consoleErrors = [];
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2 && !/Security Warning \(Insecure Content-Security-Policy\)/.test(message)) {
      consoleErrors.push(message);
    }
  });

  await win.loadFile(path.join(PROJECT, 'public', 'index.html'));
  await new Promise((r) => setTimeout(r, 2500));

  record('renderer boots without genuine console errors', consoleErrors.length === 0,
    consoleErrors.length ? consoleErrors.slice(0, 3).join(' | ') : 'clean console');

  // 3. Prove the context bridge reached the renderer.
  const bridge = await win.webContents.executeJavaScript(
    'Object.keys(window.helix || {}).sort().join(",")'
  );
  const requiredBridge = ['chatAgent', 'webSearch', 'routineAdd', 'sessionList', 'whisperStatus', 'localLlmStatus', 'awarenessStatus', 'proactiveStatus'];
  const missingBridge = requiredBridge.filter((k) => !String(bridge).split(',').includes(k));
  record('context bridge exposes new APIs in renderer', missingBridge.length === 0,
    missingBridge.length ? 'missing: ' + missingBridge.join(', ') : `${String(bridge).split(',').length} APIs exposed`);

  // 4. Probe every declared channel across the real IPC boundary.
  //    contextIsolation hides require from executeJavaScript, so the probe
  //    runs in its own throwaway window that does have node access.
  const probeWin = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: false, nodeIntegration: true, sandbox: false }
  });
  await probeWin.loadURL('data:text/html,<html><body>probe</body></html>');
  const probeResult = await probeWin.webContents.executeJavaScript(`(async () => {
    const ipc = require('electron').ipcRenderer;
    const channels = ${JSON.stringify(channels)};
    const missing = [];
    for (const channel of channels) {
      try {
        await ipc.invoke(channel);
      } catch (err) {
        if (/no handler registered|not a function/i.test(err.message)) missing.push(channel);
      }
    }
    return JSON.stringify({ checked: channels.length, missing });
  })()`);
  probeWin.destroy();

  const parsed = JSON.parse(probeResult);
  record('every preload channel has a live handler', parsed.missing.length === 0,
    parsed.missing.length ? `no handler: ${parsed.missing.join(', ')}` : `${parsed.checked} channels probed`);

  // 5. Exercise the new handlers end to end over IPC.
  const reminder = await win.webContents.executeJavaScript(
    "window.helix.routineAdd('ipc smoke test', 'in 2 hours').then(r => JSON.stringify(r.success))"
  );
  record('routineAdd works across real IPC', reminder === 'true', `returned ${reminder}`);

  const search = await win.webContents.executeJavaScript(
    "window.helix.webSearch('free llm', 2).then(r => r.success && r.result.results.length >= 0).catch(e => 'ERR:' + e.message)"
  );
  record('webSearch works across real IPC', search === true, `returned ${search}`);

  const sessionsRes = await win.webContents.executeJavaScript(
    'window.helix.sessionList().then(r => r.success)'
  );
  record('sessionList works across real IPC', sessionsRes === true, `returned ${sessionsRes}`);

  const whisperRes = await win.webContents.executeJavaScript(
    'window.helix.whisperStatus().then(r => JSON.stringify(r.available))'
  );
  record('whisperStatus reports availability', whisperRes === 'true', `returned ${whisperRes}`);

  const localRes = await win.webContents.executeJavaScript(
    'window.helix.localLlmStatus().then(r => JSON.stringify(r.runtime.kind))'
  );
  record('localLlmStatus answers over IPC', typeof localRes === 'string' && localRes.length > 0,
    `runtime kind = ${localRes}`);

  // 6. Awareness and initiative: both must come up switched off, with no sensor
  //    process running, which is the whole point of them being opt-in.
  const awarenessRes = await win.webContents.executeJavaScript(
    'window.helix.awarenessStatus().then(r => JSON.stringify({ ok: r.success, enabled: r.enabled, running: r.running }))'
  );
  record('awarenessStatus answers over IPC and starts off and idle',
    awarenessRes === '{"ok":true,"enabled":false,"running":false}', `returned ${awarenessRes}`);

  const proactiveRes = await win.webContents.executeJavaScript(
    'window.helix.proactiveStatus().then(r => JSON.stringify({ ok: r.success, enabled: r.enabled, level: r.level, canSee: r.canSee }))'
  );
  record('proactiveStatus answers over IPC',
    proactiveRes === '{"ok":true,"enabled":false,"level":"chatty","canSee":false}', `returned ${proactiveRes}`);

  console.log('\n--- IPC SUMMARY ---');
  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed}/${results.length} checks passed`);
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`  FAILED: ${r.name} :: ${r.detail}`);
  }

  app.exit(passed === results.length ? 0 : 1);
}).catch((err) => {
  console.error('HARNESS ERROR:', err && err.message);
  app.exit(2);
});
