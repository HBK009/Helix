// Temporary harness: start the real app, then switch the companion to its humanoid
// form through the same IPC path an instruction uses (settings-set -> saveAndApply ->
// applyCompanionForm), and capture what actually lands on screen.
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const CONFIG = path.join(__dirname, 'config.json');
const before = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const originalOnDesktop = !!(before.humanoid && before.humanoid.onDesktop);

require('../main');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 25000, every = 250) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await wait(every);
  }
  return null;
}

function pet() {
  return BrowserWindow.getAllWindows().find((w) => {
    try { return w.webContents.getURL().includes('pet.html'); } catch { return false; }
  });
}

async function shoot(win, name, height = 400) {
  const b = win.getBounds();
  const image = await win.webContents.capturePage({ x: b.width - 8 - 260, y: b.height - 8 - 400, width: 260, height });
  fs.writeFileSync(path.join(__dirname, name), image.toPNG());
  return image.toPNG();
}

// What is actually on the screen, cropped to the companion: capturePage on a
// transparent window composites over white, so it cannot answer "how does it look?".
async function shootScreen(win, name) {
  const { desktopCapturer, screen } = require('electron');
  const b = win.getBounds();
  const display = screen.getDisplayNearestPoint({ x: b.x + 4, y: b.y + 4 });
  const scale = display.scaleFactor || 1;
  const size = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  const source = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
  if (!source) throw new Error('no screen source');
  const image = source.thumbnail.crop({
    x: Math.round((b.x - display.bounds.x) * scale), y: Math.round((b.y - display.bounds.y) * scale),
    width: Math.round(b.width * scale), height: Math.round(b.height * scale)
  });
  fs.writeFileSync(path.join(__dirname, name), image.toPNG());
  return image.toPNG();
}

app.whenReady().then(async () => {
  const win = await until(pet);
  if (!win) { console.log('FAIL: no companion window'); app.quit(); return; }
  if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once('did-finish-load', r));
  win.show();
  await wait(800);

  const startMode = await win.webContents.executeJavaScript("[document.documentElement.dataset.form || '', window.innerWidth, window.innerHeight]").catch(() => []);
  console.log('start:', JSON.stringify(startMode));

  const switched = await win.webContents.executeJavaScript("window.helix.settingsSet({ humanoid: { onDesktop: true } })").catch((e) => ({ error: e.message }));
  console.log('switch:', JSON.stringify({ success: switched && switched.success, errors: switched && switched.errors }));

  const mounted = await until(() => win.webContents.executeJavaScript("(() => { const s = document.querySelector('.pet-stage'); const c = document.querySelector('#petForm canvas'); if (!c) return null; const r = s.getBoundingClientRect(); return { form: document.documentElement.dataset.form, stage: [Math.round(r.width), Math.round(r.height)], canvas: !!c }; })()").catch(() => null), 30000);
  console.log('mounted:', JSON.stringify(mounted));
  const boundsAfter = win.getBounds();
  console.log('window:', boundsAfter.width, 'x', boundsAfter.height);

  await wait(1500);
  await shoot(win, 'form-idle.png');
  await shootScreen(win, 'form-screen.png').catch((err) => console.log('screen shot failed:', err.message));

  // A gesture the model asks for, over the standing figure.
  win.webContents.send('agent-progress', { type: 'tool_start', name: 'express_gesture', args: { gesture: 'curtsey' }, id: 'curtsey' });
  await wait(1300);
  await shoot(win, 'form-curtsey.png');
  await wait(2400);

  win.webContents.send('agent-progress', { type: 'tool_start', name: 'express_gesture', args: { gesture: 'wave' }, id: 'wave' });
  await wait(800);
  await shoot(win, 'form-wave.png');
  await wait(2400);

  // The mouth follows the spoken clip's loudness curve: loud, then silence.
  // Cropped to the head, so the mouth itself is visible rather than inferred.
  await win.webContents.executeJavaScript("window.HelixForm.voice({ rate: 50, values: new Array(600).fill(0.95) }, () => 1); window.HelixForm.setState('speaking'); true");
  await wait(600);
  const loud = await shoot(win, 'form-mouth-open.png', 130);
  await win.webContents.executeJavaScript("window.HelixForm.voice({ rate: 50, values: new Array(600).fill(0) }, () => 1); true");
  await wait(600);
  const quiet = await shoot(win, 'form-mouth-closed.png', 130);
  console.log('mouth frames differ:', Buffer.compare(loud, quiet) !== 0);
  await win.webContents.executeJavaScript("window.HelixForm.setState('idle'); true");

  // Back to the pet face: the window returns to its small box and the face comes back.
  await win.webContents.executeJavaScript("window.helix.settingsSet({ humanoid: { onDesktop: false } })").catch(() => null);
  const back = await until(() => win.webContents.executeJavaScript("(() => ({ form: document.documentElement.dataset.form, canvas: !!document.querySelector('#petForm canvas'), face: getComputedStyle(document.querySelector('.pet-face')).display }))()").catch(() => null), 8000);
  console.log('back:', JSON.stringify(back), 'window:', win.getBounds().width, 'x', win.getBounds().height);
  await wait(400);
  {
    const b = win.getBounds();
    const image = await win.webContents.capturePage({ x: b.width - 6 - 130, y: b.height - 6 - 130, width: 130, height: 130 });
    fs.writeFileSync(path.join(__dirname, 'form-pet.png'), image.toPNG());
  }

  if (originalOnDesktop) await win.webContents.executeJavaScript("window.helix.settingsSet({ humanoid: { onDesktop: true } })").catch(() => null);
  await wait(300);
  console.log('restored to', originalOnDesktop);
  app.isQuitting = true;
  app.quit();
});

setTimeout(() => { console.log('timeout'); app.isQuitting = true; app.quit(); }, 120000);
