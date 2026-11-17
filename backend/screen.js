// Helix - Screen capture
// The one place that reaches the screen. desktopCapturer from Electron is the
// only capture path that works on this box (screenshot-desktop's helper exe is
// broken). desktopCapturer already runs in the main process, but the desktop
// vision path runs in the background renderer context where Electron is
// available, so this module is the desktop-side owner: one real-file capture
// (for OCR/vision) plus one thumbnail path (for the UI preview).
const electron = require('electron');

/** Write a real PNG screenshot to disk, best effort. Uses Electron's own
 * desktopCapturer directly so it does not depend on screenshot-desktop's broken
 * helper exe at all. */
async function screenshotDesktopFile(filename) {
  const { desktopCapturer } = electron;
  const sources = await desktopCapturer.getSources({ types: ['screen'] });
  if (!sources.length) throw new Error('No screen source found');
  const source = sources[0];
  const img = source.thumbnail || source.app;
  if (!img || typeof img.toPNG !== 'function') throw new Error('No thumbnail available from the screen source');
  const buffer = img.toPNG();
  if (!buffer || buffer.length < 100) throw new Error('Screenshot capture produced an empty image');
  require('fs').writeFileSync(filename, buffer);
}

/** Electron desktopCapturer thumbnail, best-res display. */
async function thumbnailFromDesktopCapturer(size = 1920 * 1080) {
  const { desktopCapturer } = electron;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(Math.sqrt(size * 16 / 9)), height: Math.round(Math.sqrt(size * 9 / 16)) }
  });
  if (!sources.length) throw new Error('No screen source found');
  const source = sources[0];
  const img = source.thumbnail || source.app;
  if (!img || !(img.toPNG || img.toDataURL)) throw new Error('No thumbnail available from the screen source');
  // Best effort: if the source exposes a raw file, return its path.
  if (source.filename) return { path: source.filename, thumbnail: img };
  return { thumbnail: img };
}

module.exports = { screenshotDesktopFile, thumbnailFromDesktopCapturer };
