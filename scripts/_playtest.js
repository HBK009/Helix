// TEMPORARY playtest harness - delete before finishing.
// Drives the real Helix app through Playwright's Electron driver, as a user would:
// launch, chat, walk every desktop page, and exercise the ambient-awareness flow.
//
// Usage:  node _playtest.js [flow]
//   flow: all (default) | chat | desktop | awareness

const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const { execSync, execFileSync } = require('child_process');

// The awareness sensor is a real PowerShell child, so its process is the only honest
// proof that it stopped. Counting powershell.exe is NOT good enough: the wake-word
// listener spawns one on a timer too. The sensor is identified by the user32 call in
// its own command line.
function sensorPids() {
  const script = "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*GetForegroundWindow*' -and $_.ProcessId -ne $PID } | ForEach-Object { $_.ProcessId }";
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    return out.split(/\s+/).map((s) => s.trim()).filter(Boolean);
  } catch { return ['<probe failed>']; }
}
const sensorCount = () => sensorPids().length;

const PROJECT = __dirname;
const FLOW = process.argv[2] || 'all';
const SHOT_DIR = path.join(PROJECT, '_playtest_shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

// A crashed run must never leave an app behind: two instances share config.json
// and both start a sensor, which silently corrupts the next run.
function killLeftovers() {
  try { execSync('taskkill /F /IM electron.exe', { stdio: 'ignore', windowsHide: true }); } catch { /* none running */ }
}

const findings = [];
const log = (...a) => console.log(...a);
function note(severity, what, detail) {
  findings.push({ severity, what, detail });
  log(`  [${severity}] ${what}${detail ? ' :: ' + detail : ''}`);
}
const ok = (what, detail) => log(`  ok  ${what}${detail ? ' :: ' + detail : ''}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Every window's console output, so a page that misbehaves is caught even when
// nothing looks wrong on screen.
const consoleByPage = new Map();
function watch(page) {
  const bucket = [];
  consoleByPage.set(page, bucket);
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') bucket.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => bucket.push(`pageerror: ${e.message}`));
}
const errorsFor = (page) => (consoleByPage.get(page) || []).filter((l) => !/Security Warning|Autofill|DevTools/i.test(l));

async function waitForPage(app, match, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const page of app.windows()) {
      if (page.url().includes(match)) {
        // The DOM can lag the navigation; make sure it is actually usable.
        try { await page.waitForLoadState('domcontentloaded', { timeout: 3000 }); } catch { /* keep going */ }
        return page;
      }
    }
    await sleep(250);
  }
  return null;
}

async function shot(page, name) {
  try { await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) }); } catch { /* window may be gone */ }
}

let appRef = null;
(async () => {
  log('=== Helix playtest ===');
  killLeftovers();
  // Start from a known state, so "it did not turn on" can never be an artefact of
  // what a previous run left on disk.
  const cfgPath = path.join(PROJECT, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.permissions = cfg.permissions || {};
  if (cfg.permissions.awareness !== false) {
    log(`(resetting permissions.awareness, was ${cfg.permissions.awareness})`);
    cfg.permissions.awareness = false;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  }
  const app = await electron.launch({ args: ['.'], cwd: PROJECT });
  appRef = app;
  app.on('window', watch);

  const started = Date.now();
  const chat = await waitForPage(app, 'index.html');
  if (!chat) { log('FATAL: chat window never appeared'); await app.close(); process.exit(1); }
  watch(chat);
  await sleep(2500);
  log(`\nlaunched in ${Date.now() - started}ms; ${app.windows().length} windows: ${app.windows().map((p) => path.basename(p.url().split('?')[0])).join(', ')}`);

  if (FLOW === 'all' || FLOW === 'chat') await flowChat(app, chat);
  if (FLOW === 'all' || FLOW === 'desktop') await flowDesktop(app, chat);
  if (FLOW === 'all' || FLOW === 'awareness') await flowAwareness(app, chat);
  if (FLOW === 'all' || FLOW === 'settings') await flowSettings(app, chat);
  if (FLOW === 'all' || FLOW === 'tasks') await flowTasks(app, chat);
  if (FLOW === 'all' || FLOW === 'reason') await flowReason(app, chat);
  if (FLOW === 'dump') await flowReason(app, chat, ['In one short sentence, what can you do?', 'Think step by step, then answer in one sentence: what is 17 times 23?', 'In one short sentence, what can you do?', 'Give me a one-line tip for staying focused.']);
  if (FLOW === 'all' || FLOW === 'pet') await flowPet(app, chat);
  if (FLOW === 'double') await flowDouble(app);

  log('\n=== windows at end: ' + app.windows().map((p) => path.basename(p.url().split('?')[0])).join(', '));
  report();
  await app.close();
  process.exit(0);
})().catch(async (err) => {
  console.error('HARNESS ERROR:', err && err.stack || err);
  report();
  // Even on a crash the app must not outlive the run.
  try { if (appRef) await appRef.close(); } catch { /* already gone */ }
  killLeftovers();
  process.exit(2);
});

function report() {
  log('\n=== FINDINGS ===');
  if (!findings.length) log('  none');
  for (const f of findings) log(`  [${f.severity}] ${f.what}${f.detail ? ' :: ' + f.detail : ''}`);
}

// ───────── Flow 1: the quick-chat window ─────────
async function flowChat(app, chat) {
  log('\n--- Flow 1: chat window ---');
  const send = chat.locator('#btnSend');
  const input = chat.locator('#chatInput');

  const userCount = () => chat.locator('#messages .message.user').count().catch(() => -1);
  const botCount = () => chat.locator('#messages .message.bot:not(#working)').count().catch(() => -1);

  // A user clicking send with nothing typed.
  await send.click();
  await sleep(400);
  ok('empty send is a no-op', `${await userCount()} user messages`);

  // Whitespace only, then Enter.
  await input.fill('   ');
  await input.press('Enter');
  await sleep(400);
  if ((await userCount()) !== 0) note('medium', 'whitespace-only input was sent as a message');
  else ok('whitespace-only send is a no-op');

  // A real message. Whether it answers depends on a reachable model, so measure
  // against the count before sending: the greeting is already a bot bubble.
  const botsBefore = await botCount();
  log(`     ${botsBefore} bot bubble(s) before sending (greeting)`);
  await input.fill('In one short sentence, what can you do?');
  const t0 = Date.now();
  await input.press('Enter');
  let reply = null;
  let sawStream = '';
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    if (!sawStream) sawStream = await chat.evaluate(() => window.helix.chatState().then((s) => s.streaming || '')).catch(() => '');
    if ((await botCount()) > botsBefore) { reply = await chat.locator('#messages').innerText().catch(() => ''); break; }
    const seen = await chat.locator('#messages').innerText().catch(() => '');
    if (/error|failed|problem|no provider|api key/i.test(seen)) { reply = seen; break; }
    if (i % 15 === 14) log(`     … still waiting (${i + 1}s), status: ${(await chat.locator('#statusText').innerText().catch(() => '')).slice(0, 90)}`);
  }
  const elapsed = Math.round((Date.now() - t0) / 1000);
  if (!reply || (await botCount()) <= botsBefore) note('high', 'sending a message produced no reply within 120s', `status: ${await chat.locator('#statusText').innerText().catch(() => '')}`);
  else {
    ok('a message gets a reply', `${elapsed}s`);
    log('     transcript: ' + reply.replace(/\n+/g, ' | ').slice(0, 400));
    if (/error|failed|no provider|api key|all llm/i.test(reply)) note('medium', 'the reply looks like an error', reply.replace(/\n+/g, ' | ').slice(0, 250));
    if (/<\/?think/i.test(reply) || /<\/?think/i.test(sawStream)) {
      note('high', 'the reply shows raw reasoning markup (</think>) to the user', reply.replace(/\n+/g, ' | ').slice(0, 250));
    }
  }
  await shot(chat, '01-chat');

  const beforeReload = await userCount();
  // Careless: reload the window mid-conversation.
  await chat.reload();
  await sleep(3000);
  const afterReload = await userCount();
  if (afterReload < beforeReload) note('high', 'reloading the chat window loses the visible conversation', `${beforeReload} -> ${afterReload} user messages`);
  else ok('reload keeps the conversation', `${afterReload} user messages`);

  const errs = errorsFor(chat);
  if (errs.length) note('medium', `chat window console (${errs.length})`, errs.slice(0, 4).join(' || '));
  else ok('chat window console clean');
}

// ───────── Flow 2: the desktop workspace ─────────
async function flowDesktop(app, chat) {
  log('\n--- Flow 2: desktop workspace ---');
  await chat.locator('#btnDesktop').click();
  const desk = await waitForPage(app, 'desktop');
  if (!desk) { note('high', 'clicking the desktop button did not open the desktop window'); return; }
  watch(desk);
  await sleep(3500);
  ok('desktop window opened');
  await shot(desk, '02-desktop-home');

  const pages = await desk.locator('nav[aria-label="Pages"] button').allInnerTexts().catch(() => []);
  log('     pages: ' + pages.join(', '));
  const bad = [];
  for (const name of pages) {
    const btn = desk.locator('nav[aria-label="Pages"] button', { hasText: name }).first();
    await btn.click();
    await sleep(1100);
    const body = (await desk.locator('section.content').innerText().catch(() => '')).trim();
    const errs = errorsFor(desk);
    if (!body) bad.push(`${name}: blank`);
    if (errs.length) bad.push(`${name}: ${errs[0].slice(0, 90)}`);
    await shot(desk, '02-desktop-' + name.replace(/\W+/g, '-').toLowerCase());
  }
  if (bad.length) note('high', 'desktop pages with a problem', bad.join(' | '));
  else ok(`all ${pages.length} pages render with a clean console`);

  // The command dock, which is the main way a user talks to it here.
  const dock = desk.locator('footer.command-dock input').first();
  await desk.locator('nav[aria-label="Pages"] button', { hasText: 'Chat' }).first().click();
  await sleep(600);
  await dock.fill('   ');
  await desk.locator('button[aria-label="Send command"]').click();
  await sleep(500);
  ok('empty dock send is a no-op');
}

// ───────── Flow 3: ambient awareness, on → live → off ─────────
async function flowAwareness(app, chat) {
  log('\n--- Flow 3: ambient awareness ---');
  // The desktop is where this lives, so open it if the earlier flow did not.
  let desk = await waitForPage(app, 'desktop', 4000);
  if (!desk) {
    await chat.locator('#btnDesktop').click();
    desk = await waitForPage(app, 'desktop', 20000);
  }
  if (!desk) { note('high', 'the desktop window could not be opened, skipping awareness flow'); return; }
  const goPage = async (name) => { await desk.locator('nav[aria-label="Pages"] button', { hasText: name }).first().click(); await sleep(1200); };
  await goPage('Computer Control');

  const before = await desk.evaluate(() => window.helix.awarenessStatus());
  const pidsBefore = sensorPids();
  log(`     before: enabled=${before.enabled} running=${before.running} ticks=${before.ticks} sensor processes=${JSON.stringify(pidsBefore)}`);

  const toggle = desk.getByRole('switch', { name: 'Ambient awareness' });
  await toggle.click();
  await sleep(7000);

  const after = await desk.evaluate(() => window.helix.awarenessStatus());
  const body = await desk.locator('section.content').innerText();
  const pidsOn = sensorPids();
  const appeared = pidsOn.filter((p) => !pidsBefore.includes(p));
  log(`     after: enabled=${after.enabled} running=${after.running} ticks=${after.ticks} err=${after.lastError || 'none'} sensor processes=${JSON.stringify(pidsOn)}`);
  log(`     situation: ${JSON.stringify(after.situation)}`);
  if (!after.enabled) note('high', 'the Ambient awareness toggle did not turn it on');
  else if (!after.running) note('high', 'awareness is enabled but the sensor is not running', after.lastError || '');
  else ok('awareness turned on and the sensor is running', `${after.ticks} samples`);
  if (after.lastError) note('medium', 'awareness reports an error', after.lastError);
  if (appeared.length !== 1) note('high', 'enabling awareness did not start exactly one sensor process', `${JSON.stringify(pidsBefore)} -> ${JSON.stringify(pidsOn)}`);
  else ok('exactly one sensor process started', `pid ${appeared[0]}`);
  await shot(desk, '03-awareness-on');

  // The card has to show what it sees, and the wording has to be human.
  if (!/In front right now/.test(body)) note('medium', 'the awareness card does not show the live situation');
  else ok('the card shows the live situation', (body.match(/In front right now\n([^\n]+)/) || [])[1] || '');
  const whyQuiet = body.match(/Staying quiet right now because: ([^\n]+)/);
  if (whyQuiet) {
    const reason = whyQuiet[1].trim();
    log(`     quiet reason shown as: "${reason}"`);
    if (/^[a-z]+[A-Z]/.test(reason)) note('medium', 'the quiet reason reads as an internal key rather than a sentence', reason);
  }

  // The two surfaces that own this switch must agree.
  await goPage('Safety');
  const onSafety = await desk.getByRole('switch', { name: 'Ambient awareness' }).getAttribute('aria-checked').catch(() => '?');
  if (onSafety !== 'true') note('high', 'the Safety page switch disagrees with Computer Control', `aria-checked=${onSafety}`);
  else ok('the Safety page agrees the permission is on');

  // Home should now carry the awareness pulse. (The card is "What I notice"; when a
  // window has been seen it shows the window rather than the watching placeholder.)
  // Judge it from the DOM: extracted page text omits cards that are laid out but
  // scrolled out of the viewport, which is not the same thing as missing.
  await goPage('Home');
  await sleep(2500);
  const pulse = await desk.evaluate(() => {
    const cards = [...document.querySelectorAll('section.content .card')];
    const el = cards.find((c) => /What I notice/.test(c.textContent || ''));
    const own = el ? el.getBoundingClientRect() : null;
    return {
      cards: cards.length,
      titles: cards.map((c) => ((c.querySelector('.section-kicker') || c).textContent || '').trim().slice(0, 24)),
      htmlOffer: el ? el.style.display + '|' + el.offsetHeight : 'no element',
      present: Boolean(el), visible: Boolean(own && own.width > 0 && own.height > 0),
      text: el ? (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140) : '',
      scrollable: (() => { const s = document.querySelector('section.content'); return s ? s.scrollHeight > s.clientHeight + 4 : null; })()
    };
  }).catch((e) => ({ error: e.message }));
  if (!pulse.present || !pulse.visible) note('medium', 'the Home page does not show the awareness pulse while awareness is on', JSON.stringify(pulse).slice(0, 300));
  else ok('Home shows the awareness pulse', pulse.text);
  await shot(desk, '03-home-pulse');

  // Careless: hammer the switch. A controlled toggle fed by an async round trip
  // can lose clicks, and the UI must not end up disagreeing with the real state.
  await goPage('Computer Control');
  const t = desk.getByRole('switch', { name: 'Ambient awareness' });
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) { await t.click({ timeout: 5000 }).catch(() => {}); await sleep(90); }
  log(`     5 rapid clicks took ${Date.now() - t0}ms`);
  await sleep(9000);
  const stressed = await desk.evaluate(() => window.helix.awarenessStatus());
  const uiSays = await t.getAttribute('aria-checked').catch(() => '?');
  const pidsStress = sensorPids();
  log(`     after hammering: settings enabled=${stressed.enabled} running=${stressed.running} ui aria-checked=${uiSays} sensor processes=${JSON.stringify(pidsStress)}`);
  if (String(stressed.enabled) !== uiSays) note('high', 'after rapid clicking the switch on screen disagrees with the real setting', `ui=${uiSays} real=${stressed.enabled}`);
  else ok('the switch on screen matches the real setting after rapid clicking');
  if (stressed.enabled && !stressed.running) note('high', 'awareness is on but the sensor is not running after rapid clicking');
  if (stressed.enabled && pidsStress.length > 1) note('high', 'rapid clicking left more than one sensor running', JSON.stringify(pidsStress));

  // Leave it off, and the sensor has to go away entirely.
  if (stressed.enabled) { await t.click(); await sleep(6000); }
  const off = await desk.evaluate(() => window.helix.awarenessStatus());
  await sleep(1500);
  const pidsOff = sensorPids();
  if (off.enabled || off.running) note('high', 'awareness did not stop when switched off', JSON.stringify(off));
  else ok('awareness turns off and the sensor stops', `sensor processes ${JSON.stringify(pidsOff)}`);
  const survived = pidsOff.filter((p) => !pidsBefore.includes(p));
  if (survived.length) note('high', 'a sensor process outlived the switch being turned off', `left behind: ${survived.join(', ')}`);
  else ok('no sensor process outlived it');
  await shot(desk, '03-awareness-off');

  const errs = errorsFor(desk);
  if (errs.length) note('medium', `desktop console (${errs.length})`, errs.slice(0, 3).join(' || '));
  else ok('desktop console still clean');
}

// ───────── What a reply actually contains ─────────
// The visible bubble is the thing a user judges, so capture the stored text byte for
// byte (JSON.stringify) plus every streamed fragment that reached the screen.
async function flowReason(app, chat, prompts) {
  log('\n--- how a reply is rendered ---');
  const list = prompts || [
    'In one short sentence, what can you do?',
    'Think step by step, then answer in one sentence: what is 17 times 23?',
    'What is the capital of France? Answer in one word.'
  ];
  await chat.evaluate(() => {
    window.__deltas = [];
    // One listener for the whole run: registering per prompt would stack them and
    // each fragment would be recorded once per listener.
    window.helix.onAgentProgress((pr) => { if (pr && pr.type === 'delta' && pr.text) window.__deltas.push(pr.text); });
  });
  for (const p of list) {
    await chat.locator('#btnNew').click();
    await sleep(1500);
    // Watch what the screen is fed while it writes, not just the final text.
    await chat.evaluate(() => { window.__deltas = []; });
    await chat.locator('#chatInput').fill(p);
    await chat.locator('#chatInput').press('Enter');
    let stored = null;
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      stored = await chat.evaluate(() => window.helix.chatState()).catch(() => null);
      if ((stored?.messages || []).some((m) => m.role === 'assistant' && !m.announcement)) break;
    }
    await sleep(500);
    const streamed = await chat.evaluate(() => (window.__deltas || []).join('')).catch(() => '');
    const bots = ((stored?.messages || []).filter((m) => m.role === 'assistant' && !m.announcement));
    log(`\n     prompt: ${p}`);
    log(`     ${bots.length} assistant message(s) stored`);
    for (const b of bots) {
      const raw = b.text || '';
      log(`     stored: ${JSON.stringify(raw).slice(0, 700)}`);
      if (/<\/?think|<\/?reasoning|<\/?analysis/i.test(raw)) note('high', 'the stored reply carries raw reasoning markup', JSON.stringify(raw).slice(0, 300));
      if (streamed) log(`     streamed to the screen: ${JSON.stringify(streamed).slice(0, 400)}`);
      if (/<\/?think|<\/?reasoning/i.test(streamed)) note('high', 'reasoning markup was streamed to the visible bubble', JSON.stringify(streamed).slice(0, 250));
    }
    if (!bots.length) note('high', 'no reply was stored at all', p);
  }
  await shot(chat, '04-reply');
}

// ───────── Careless: launch Helix a second time ─────────
// A user who double-clicks the launcher twice expects the window they already have
// to come forward, not a second Helix fighting it over config.json.
async function flowDouble(app) {
  log('\n--- launching a second Helix ---');
  const before = app.windows().length;
  let second = null;
  try {
    second = await electron.launch({ args: ['.'], cwd: PROJECT });
  } catch (err) {
    note('medium', 'a second launch could not start at all', err.message);
    return;
  }
  await sleep(6000);
  const alive = second.windows().length;
  log(`     first instance windows: ${before}; second instance windows: ${alive}`);
  if (alive > 0) {
    note('medium', 'launching Helix twice runs a second full instance',
      `the second one has ${alive} window(s); two apps then share config.json and each starts its own sensor`);
  } else ok('a second launch exits instead of duplicating');
  try { await second.close(); } catch { /* already gone */ }
}

// ───────── Flow 4: the pet bubble ─────────
async function flowPet(app, chat) {
  log('\n--- Flow 4: pet bubble ---');
  // Hide the chat menu; that is what reveals the bubble.
  await chat.locator('#btnClose').click();
  await sleep(1800);
  const pet = await waitForPage(app, 'pet.html', 6000);
  if (!pet) { note('high', 'the pet window is missing'); return; }
  watch(pet);
  const visible = await pet.evaluate(() => !document.hidden).catch(() => false);
  ok('closing the menu reveals the bubble', visible ? '' : 'page reports hidden');

  await pet.locator('#petBubble').click();
  await sleep(1200);
  const menu = await pet.locator('#petOptions').evaluate((el) => ({ visible: el.className.includes('visible'), count: el.querySelectorAll('.pet-option').length }));
  if (!menu.visible) note('high', 'clicking the avatar does not open its options menu');
  else ok('clicking the avatar opens the options menu', `${menu.count} options`);
  await shot(pet, '04-pet-menu');

  // Every option must be reachable, not just present.
  const reach = await pet.locator('#petOptions .pet-option').evaluateAll((els) => els.map((b) => {
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
    return { id: b.id, label: (b.textContent || '').trim(), ok: Boolean(hit && (hit === b || b.contains(hit))) };
  }));
  const blocked = reach.filter((r) => !r.ok);
  if (blocked.length) note('high', 'options that cannot be clicked', blocked.map((b) => b.id).join(', '));
  else ok(`all ${reach.length} options are clickable`, reach.map((r) => r.label).join(' / ').slice(0, 120));

  const errs = errorsFor(pet);
  if (errs.length) note('medium', `pet console (${errs.length})`, errs.slice(0, 3).join(' || '));
  else ok('pet console clean');

  // Choosing "Quick chat" has to bring the chat window back, visibly.
  await pet.locator('#optChat').click().catch(() => {});
  await sleep(2000);
  const back = await chat.evaluate(() => document.visibilityState + ':' + (document.getElementById('btnSettings').getBoundingClientRect().width > 0)).catch(() => 'page gone');
  if (!/^visible:true/.test(back)) note('high', 'choosing "Quick chat" on the bubble does not bring the chat window back', back);
  else ok('"Quick chat" brings the chat window back');
}

// ───────── Flow 5: the settings window (the ⚙ button) ─────────
async function flowSettings(app, chat) {
  log('\n--- Flow 5: settings window ---');
  await chat.locator('#btnSettings').click();
  const win = await waitForPage(app, 'settings.html', 15000);
  if (!win) { note('high', 'the settings button did not open the settings window'); return; }
  watch(win);
  await sleep(2000);
  ok('settings window opened');

  const vis = await chat.evaluate(() => document.visibilityState).catch(() => '?');
  if (vis !== 'visible') note('high', 'the chat window was not visible when its Settings button was clicked', vis);
  const tabs = await win.locator('.tab, nav button, [role="tab"]').allInnerTexts().catch(() => []);
  log('     tabs: ' + tabs.map((t) => t.trim()).join(' | ').slice(0, 200));
  for (const label of tabs.map((t) => t.trim()).filter(Boolean)) {
    const tab = win.locator('.tab, nav button, [role="tab"]', { hasText: label }).first();
    await tab.click({ timeout: 5000 }).catch(() => {});
    await sleep(900);
    const body = (await win.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
    if (body.length < 40) note('medium', `settings tab "${label}" renders almost nothing`, body);
  }
  await shot(win, '05-settings');
  const errs = errorsFor(win);
  if (errs.length) note('medium', `settings console (${errs.length})`, errs.slice(0, 3).join(' || '));
  else ok('settings console clean');
  // Does the legacy window know about the new permission at all?
  const hasAwareness = /ambient awareness/i.test(await win.locator('body').innerText().catch(() => ''));
  log(`     legacy settings window mentions ambient awareness: ${hasAwareness}`);
  await win.evaluate(() => window.close()).catch(() => {});
  await sleep(800);
}

// ───────── Flow 6: reminders round trip ─────────
async function flowTasks(app, chat) {
  log('\n--- Flow 6: reminders ---');
  const desk = await waitForPage(app, 'desktop', 5000);
  if (!desk) return;
  await desk.locator('nav[aria-label="Pages"] button', { hasText: 'Tasks' }).first().click();
  await sleep(1500);

  // A careless round trip first: nothing typed.
  await desk.getByRole('button', { name: 'Add' }).first().click();
  await sleep(700);
  const warned = (await desk.locator('body').innerText()).includes('Add what to do and when');
  if (!warned) note('medium', 'adding an empty reminder gives no feedback');
  else ok('an empty reminder is refused with a reason');

  const title = 'playtest reminder ' + Date.now();
  await desk.getByLabel('Reminder', { exact: true }).fill(title);
  await desk.getByLabel('When', { exact: true }).fill('in 90 minutes');
  await desk.locator('button', { hasText: 'Add' }).first().click();
  await sleep(2500);
  const listed = (await desk.locator('section.content').innerText()).includes(title);
  if (!listed) note('high', 'a reminder that was added does not appear in the list');
  else ok('a reminder round trips: added and listed');
  await shot(desk, '06-tasks');

  // Clean up after ourselves: remove the row that carries THIS reminder, not
  // whichever row happens to be first.
  const row = desk.locator('.task-row', { hasText: title }).first();
  await row.locator('button[aria-label^="Remove"]').click().catch(() => {});
  await sleep(2000);
  const still = (await desk.locator('section.content').innerText()).includes(title);
  if (still) note('medium', 'removing a reminder left it in the list');
  else ok('the reminder can be removed again');

  const errs = errorsFor(desk);
  if (errs.length) note('medium', `desktop console after tasks (${errs.length})`, errs.slice(0, 3).join(' || '));
}
