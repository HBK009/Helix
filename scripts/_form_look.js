// Temporary harness: the desktop window's own render of the same VRM, for comparison
// with the companion's.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const S = require('../backend/settings');
const A = require('../backend/avatars');

const settings = S.normalize({ ui: { theme: 'dark', onboarded: true } });
settings.humanoid.onDesktop = true;

ipcMain.handle('settings-get', () => ({
  settings,
  options: { avatars: S.AVATARS, avatarLabels: S.AVATAR_LABELS, voices: S.KOKORO_VOICES, personas: S.PERSONA_PRESETS, providers: S.PROVIDER_IDS, providerLabels: S.PROVIDER_LABELS, petMenu: S.PET_MENU },
  keys: { mistral: false, openrouter: false, custom: false },
  about: { version: 'test', platform: process.platform, dataDir: '', envPath: '' }
}));
ipcMain.handle('chat-state', () => ({ messages: [], running: null, streaming: '', steps: [] }));
ipcMain.handle('session-list', () => ({ success: true, sessions: [] }));
ipcMain.handle('avatars-list', () => A.list());
ipcMain.handle('avatars-read', (_e, id) => A.load(id));
ipcMain.handle('motions-list', () => ({ success: true, motions: [] }));
ipcMain.handle('desktop-system', () => ({
  snapshot: { cpu: 10, cpuCount: 8, cpuModel: 'test', memory: { total: 16, used: 8 }, appMemory: 1, disk: null, network: true, uptime: 1, host: 'test', platform: process.platform },
  runtime: { lastProvider: null, lastMs: null, lastError: null, requests: 0 },
  services: { model: { model: 'test', provider: null, useLocal: false, providers: [], order: [], ready: [], customModel: '' }, local: { running: false }, voice: { kokoro: true, vad: { mode: 'energy', model: '', detail: '' }, live: null }, speech: { whisper: false }, vision: { key: false, allowed: true }, computer: { shell: 'powershell', allowed: true }, memory: { facts: 0 }, reminders: { count: 0 }, sessions: { count: 0 } }
}));
ipcMain.handle('awareness-status', () => ({ success: true, enabled: false, running: false, ticks: 0, lastError: null, persist: false, timelineMinutes: 60, situation: null, recent: [] }));
ipcMain.handle('proactive-status', () => ({ success: true, running: false, enabled: false, level: 'chatty', canSee: false, lastSpokenAt: null, lastText: null, lastError: null, spokenLastHour: 0, maxPerHour: 6, quietNow: true, skips: {} }));

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1440, height: 940, show: true, backgroundColor: '#0a0f1c', webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  await win.loadFile(path.join(__dirname, 'desktop', 'dist', 'index.html'), { hash: 'Avatar' });
  await new Promise((r) => setTimeout(r, 9000));
  const image = await win.webContents.capturePage({ x: 330, y: 250, width: 300, height: 440 });
  fs.writeFileSync(path.join(__dirname, 'desktop-body.png'), image.toPNG());
  console.log('captured desktop body');
  app.quit();
});
setTimeout(() => app.quit(), 60000);
