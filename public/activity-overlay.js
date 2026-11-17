// The activity cue: a short, click-through marker anchored to Helix while a tool
// runs. It lives in this file rather than inline in the page so the page can carry a
// strict CSP with no inline script.
(() => {
  const cue = document.querySelector('#cue');
  const path = document.querySelector('#path');
  const ring = document.querySelector('#ring');
  const core = document.querySelector('#core');
  const label = document.querySelector('#label');
  let timer = 0;

  const place = (node, x, y) => { node.style.left = `${x}px`; node.style.top = `${y}px`; };

  window.addEventListener('activity-cue', (event) => {
    const detail = (event && event.detail) || {};
    const x = Math.max(30, Math.min(window.innerWidth - 30, Number(detail.x) || window.innerWidth / 2));
    const y = Math.max(30, Math.min(window.innerHeight - 30, Number(detail.y) || window.innerHeight / 2));
    place(ring, x, y);
    place(core, x, y);
    place(label, x, y);
    // The label comes from the main process, but it is text on a page: never HTML.
    label.textContent = String(detail.label || 'Helix is working').slice(0, 120);
    path.setAttribute('d', '');
    cue.classList.add('show');
    clearTimeout(timer);
    timer = setTimeout(() => cue.classList.remove('show'), Number(detail.duration) || 1800);
  });
})();
