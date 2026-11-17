// Helix - IPC sender check
// Only Helix's own local pages may call the main process. If anything else ever
// ends up in a window (a navigated page, an injected frame), its calls are refused.
function isTrustedUrl(url) {
  try {
    // Normalize backslashes to forward slashes for Windows paths
    const normalizedUrl = String(url).replace(/\\/g, '/');
    const u = new URL(normalizedUrl);
    return u.protocol === 'file:' && /\/(public\/(index|pet|settings)|desktop\/dist\/index)\.html$/i.test(decodeURIComponent(u.pathname));
  } catch { return false; }
}

function isTrustedSender(event) {
  const url = (event && event.senderFrame && event.senderFrame.url) ||
    (event && event.sender && typeof event.sender.getURL === 'function' && event.sender.getURL()) || '';
  return isTrustedUrl(url);
}

module.exports = { isTrustedUrl, isTrustedSender };
