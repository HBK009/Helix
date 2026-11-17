// Helix - Avatars
// A small registry of avatars shared by the chat window, the desktop pet and the
// settings window. "classic" is the original CSS face; "bolt" (robot) and "nova"
// (AI core) are SVG avatars that react to the same moods and the same
// talking state the rest of the app already sets.
//
// State comes from a "source" element (.pet-face in the pet window, #botAvatar in
// the chat window) whose classes are mood-<name> and talking. A MutationObserver
// mirrors them onto data-mood / data-talking on the avatar host, and avatars.css
// does the rest, so no mood plumbing in pet.js or renderer.js had to change.
(function (root) {
  const MOODS = ['happy', 'thinking', 'excited', 'listening', 'working', 'done', 'confused', 'error', 'sleepy'];
  const DEFAULT_AVATAR = 'bolt';

  let uidCounter = 0;

  function boltSvg(u) {
    return `<svg class="av-svg av-bolt" viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Bolt the robot">
<defs>
<linearGradient id="${u}-metal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a5683"/><stop offset="1" stop-color="#1d2340"/></linearGradient>
<linearGradient id="${u}-visor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#090e20"/><stop offset="1" stop-color="#16204a"/></linearGradient>
<radialGradient id="${u}-shine" cx="0.3" cy="0.15" r="0.9"><stop offset="0" stop-color="#ffffff" stop-opacity="0.38"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
<clipPath id="${u}-vclip"><rect x="27" y="38" width="66" height="36" rx="16"/></clipPath>
</defs>
<ellipse class="av-shadow" cx="60" cy="113" rx="26" ry="4" fill="#000000" opacity="0.25"/>
<g class="av-body">
<path d="M42 92h36l-5 13a6 6 0 0 1-6 4H53a6 6 0 0 1-6-4z" fill="#232b4d" stroke="#4a5683" stroke-width="1.5"/>
<circle class="av-chest" cx="60" cy="100" r="2.8"/>
<line x1="60" y1="21" x2="60" y2="10" stroke="#8591c4" stroke-width="3" stroke-linecap="round"/>
<circle class="av-orb" cx="60" cy="8" r="4.5"/>
<rect x="8" y="50" width="12" height="22" rx="4.5" fill="#2a3257" stroke="#4a5683" stroke-width="1.5"/>
<rect x="100" y="50" width="12" height="22" rx="4.5" fill="#2a3257" stroke="#4a5683" stroke-width="1.5"/>
<circle class="av-ear-led" cx="14" cy="61" r="2.6"/>
<circle class="av-ear-led" cx="106" cy="61" r="2.6"/>
<rect x="18" y="20" width="84" height="72" rx="24" fill="url(#${u}-metal)" stroke="#6573b0" stroke-width="2"/>
<rect x="18" y="20" width="84" height="72" rx="24" fill="url(#${u}-shine)"/>
<rect class="av-visor" x="27" y="38" width="66" height="36" rx="16" fill="url(#${u}-visor)" stroke-width="2.5"/>
<g clip-path="url(#${u}-vclip)">
<rect class="av-scan" x="-16" y="38" width="12" height="36"/>
<g class="av-eyes">
<g class="eyes-normal"><ellipse class="av-eye" cx="46" cy="56" rx="5.5" ry="7.5"/><ellipse class="av-eye av-eye-r" cx="74" cy="56" rx="5.5" ry="7.5"/></g>
<g class="eyes-happy" display="none"><path class="av-stroke" d="M40 60Q46 49 52 60"/><path class="av-stroke" d="M68 60Q74 49 80 60"/></g>
<g class="eyes-x" display="none"><path class="av-stroke" d="M41 51L51 61M51 51L41 61"/><path class="av-stroke" d="M69 51L79 61M79 51L69 61"/></g>
<g class="eyes-line" display="none"><path class="av-stroke" d="M40 58H52M68 58H80"/></g>
</g>
<path class="av-mouth av-stroke" d="M53 67Q60 71 67 67"/>
</g>
<g class="av-fx"><text class="fx fx-z" x="90" y="30">z</text><text class="fx fx-z fx-z2" x="99" y="19">z</text><text class="fx fx-q" x="92" y="30">?</text><text class="fx fx-bang" x="92" y="30">!</text></g>
</g>
</svg>`;
  }

  function novaSvg(u) {
    return `<svg class="av-svg av-nova" viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Nova the AI core">
<defs>
<radialGradient id="${u}-core" cx="0.35" cy="0.3" r="0.9"><stop offset="0" stop-color="#ffffff" stop-opacity="0.9"/><stop offset="0.35" stop-color="currentColor"/><stop offset="1" stop-color="#0d1330"/></radialGradient>
<radialGradient id="${u}-halo" cx="0.5" cy="0.5" r="0.5"><stop offset="0.5" stop-color="currentColor" stop-opacity="0.5"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></radialGradient>
<clipPath id="${u}-eclip"><circle cx="60" cy="60" r="13"/></clipPath>
</defs>
<g class="av-body">
<circle class="nova-halo" cx="60" cy="60" r="58" fill="url(#${u}-halo)"/>
<g class="nova-ring r1"><ellipse cx="60" cy="60" rx="52" ry="17" fill="none" class="av-stroke thin"/><circle class="nova-sat" cx="112" cy="60" r="3.4"/></g>
<g class="nova-ring r2"><ellipse cx="60" cy="60" rx="46" ry="14" fill="none" class="av-stroke thin" transform="rotate(62 60 60)"/><circle class="nova-sat" cx="60" cy="14" r="2.8"/></g>
<circle class="nova-talk" cx="60" cy="60" r="40" fill="none" stroke-width="2" stroke-dasharray="3 6"/>
<circle class="nova-sphere" cx="60" cy="60" r="32" fill="url(#${u}-core)"/>
<ellipse cx="50" cy="44" rx="11" ry="6" fill="#ffffff" opacity="0.22" transform="rotate(-30 50 44)"/>
<g class="nova-eye">
<circle class="nova-iris" cx="60" cy="60" r="13"/>
<g clip-path="url(#${u}-eclip)"><circle class="nova-pupil" cx="60" cy="60" r="6" fill="#0b1026"/><circle cx="64" cy="56" r="2.4" fill="#ffffff"/><rect class="nova-lid" x="44" y="45" width="32" height="15" fill="#16204a"/></g>
</g>
<g class="av-fx"><text class="fx fx-z" x="92" y="30">z</text><text class="fx fx-z fx-z2" x="101" y="19">z</text><text class="fx fx-q" x="94" y="30">?</text><text class="fx fx-bang" x="94" y="30">!</text></g>
</g>
</svg>`;
  }

  const AVATARS = {
    classic: { id: 'classic', label: 'Classic', blurb: 'The original purple face', icon: '😊', svg: null },
    bolt:    { id: 'bolt',    label: 'Bolt',    blurb: 'Neon-visor robot',        icon: '🤖', svg: boltSvg },
    nova:    { id: 'nova',    label: 'Nova',    blurb: 'Glowing AI core',         icon: '🔮', svg: novaSvg }
  };

  function ids() { return Object.keys(AVATARS); }
  function normalizeId(id) { return AVATARS[id] ? id : DEFAULT_AVATAR; }
  function nextId(id) { const list = ids(); return list[(list.indexOf(normalizeId(id)) + 1) % list.length]; }

  // SVG markup for an avatar, with unique gradient/clip ids so several can share a page.
  function render(id) {
    const a = AVATARS[normalizeId(id)];
    return a.svg ? a.svg('av' + (++uidCounter)) : '';
  }

  // ── DOM wiring (browser only) ──
  const observers = [];

  function syncHost(host, source) {
    const classes = Array.from(source.classList);
    const mood = classes.map((c) => /^mood-(.+)$/.exec(c)).filter(Boolean).map((m) => m[1])[0] || 'happy';
    host.dataset.mood = MOODS.includes(mood) ? mood : 'happy';
    host.dataset.talking = source.classList.contains('talking') ? '1' : '0';
  }

  function bind(host) {
    const selector = host.getAttribute('data-state-from');
    const source = selector ? document.querySelector(selector) : null;
    if (!source) return;
    syncHost(host, source);
    const obs = new MutationObserver(() => syncHost(host, source));
    obs.observe(source, { attributes: true, attributeFilter: ['class'] });
    observers.push(obs);
  }

  function apply(id) {
    const avatar = normalizeId(id);
    document.documentElement.dataset.avatar = avatar;
    observers.splice(0).forEach((o) => o.disconnect());
    document.querySelectorAll('[data-avatar-art]').forEach((host) => {
      host.innerHTML = render(avatar);
      bind(host);
    });
    return avatar;
  }

  const api = { MOODS, AVATARS, DEFAULT_AVATAR, ids, normalizeId, nextId, render, apply };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Avatars = api;
})(typeof window !== 'undefined' ? window : globalThis);
