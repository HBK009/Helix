// Helix - Settings window.
// Everything shown here comes through the preload bridge, and every change is a
// small patch the main process validates. User-provided text is only ever put on
// the page with textContent, never as HTML.
(function () {
  const helix = window.helix;
  const $ = (sel, root = document) => root.querySelector(sel);
  const state = { settings: null, options: null, keys: null, about: null, cloudVoices: null };

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const c of [].concat(children)) if (c) node.append(c);
    return node;
  }

  function getPath(obj, p) { return p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
  function patchFor(path, value) {
    const keys = path.split('.');
    const out = {};
    let o = out;
    keys.forEach((k, i) => { if (i === keys.length - 1) o[k] = value; else { o[k] = {}; o = o[k]; } });
    return out;
  }

  let toastTimer = null;
  function toast(message, isError) {
    const t = $('#toast');
    t.textContent = message;
    t.classList.toggle('error', !!isError);
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  async function save(patch) {
    const res = await helix.settingsSet(patch);
    state.settings = res.settings;
    const problems = Object.entries(res.errors || {});
    if (problems.length) toast(`${problems[0][0]}: ${problems[0][1]}`, true);
    else toast('Saved');
    render();
    return res;
  }

  // ── Tabs ──
  function showTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + name));
    if (name === 'memory') loadMemory();
    if (name === 'safety') { loadTools(); loadAudit(); }
  }

  // ── Render settings into the controls ──
  function render() {
    const s = state.settings;
    if (!s) return;
    if (window.HelixTheme && s.ui) window.HelixTheme.apply(s.ui.theme);
    document.querySelectorAll('[data-setting]').forEach((input) => {
      const value = getPath(s, input.dataset.setting);
      if (input.type === 'checkbox') input.checked = !!value;
      else if (document.activeElement !== input) input.value = value == null ? '' : value;
    });
    if (document.activeElement !== $('#wakeWords')) $('#wakeWords').value = (s.wakeWords || []).join('\n');
    renderAvatars();
    renderPetMenu();
    if (state.about) $('#aboutLine').textContent = `Helix ${state.about.version} · ${state.about.platform} · data in ${state.about.dataDir}`;
    renderKeys();
    document.title = `${s.botName} Settings`;
  }

  // One pill per provider Helix knows about, from the same list the main process
  // uses, so adding a provider never leaves a stale row here.
  function renderKeys() {
    const box = $('#keyStatus');
    box.textContent = '';
    const ids = (state.options && state.options.providers) || ['mistral', 'openrouter'];
    const labels = (state.options && state.options.providerLabels) || { mistral: 'Mistral', openrouter: 'OpenRouter' };
    for (const id of ids) {
      const ok = state.keys && state.keys[id];
      box.append(el('span', { class: 'pill ' + (ok ? 'ok' : 'bad'), text: `${labels[id] || id}: ${ok ? 'set' : 'missing'}` }));
    }
    if (state.about && state.about.envPath) {
      box.append(el('small', { class: 'note', text: ` ${state.about.envPath}` }));
    }
  }

  // ── Avatar tab ──
  let previewMood = 'happy';
  function renderAvatars() {
    const grid = $('#avatarGrid');
    const current = state.settings.avatar;
    grid.textContent = '';
    for (const id of window.Avatars.ids()) {
      const a = window.Avatars.AVATARS[id];
      const art = id === 'classic'
        ? el('div', { class: 'classic-preview', text: a.icon })
        : (() => { const host = el('div', { 'data-avatar-art': '', 'data-mood': 'happy' }); host.innerHTML = window.Avatars.render(id); return host; })();
      const card = el('button', { class: 'avatar-card' + (id === current ? ' selected' : ''), type: 'button', 'aria-pressed': String(id === current), onclick: () => save({ avatar: id }) },
        [art, el('div', { class: 'name', text: a.label }), el('div', { class: 'blurb', text: a.blurb })]);
      // A little life on hover: the preview gets excited.
      const host = card.querySelector('[data-avatar-art]');
      if (host) {
        card.addEventListener('mouseenter', () => { host.dataset.mood = 'excited'; });
        card.addEventListener('mouseleave', () => { host.dataset.mood = 'happy'; });
      }
      grid.append(card);
    }
    const big = $('#bigPreview');
    big.dataset.mood = previewMood;
    big.innerHTML = window.Avatars.render(current);
    big.style.display = current === 'classic' ? 'none' : '';
    const chips = $('#moodChips');
    chips.textContent = '';
    if (current === 'classic') { chips.append(el('span', { class: 'foot', text: 'Classic has no expression preview here. It shows its faces on the desktop bot.' })); return; }
    for (const mood of window.Avatars.MOODS) {
      chips.append(el('button', { class: 'chip' + (mood === previewMood ? ' on' : ''), type: 'button', text: mood, onclick: () => { previewMood = mood; renderAvatars(); if (helix.petPreview) helix.petPreview(mood); } }));
    }
  }

  // ── Pet menu editor ──
  function renderPetMenu() {
    const list = $('#petMenuList');
    if (!list) return;
    const catalogue = (state.options && state.options.petMenu) || [];
    const current = (state.settings && state.settings.pet && state.settings.pet.menu) || [];
    if (!catalogue.length) { list.textContent = ''; return; }
    const byId = new Map(catalogue.map((entry) => [entry.id, entry]));
    list.textContent = '';
    for (let i = 0; i < current.length; i++) {
      const id = current[i];
      const entry = byId.get(id);
      if (!entry) continue; // skip unknown
      const row = el('div', { class: 'menu-item', 'data-id': id, draggable: 'true' }, [
        el('label', { class: 'menu-row' }, [
          el('input', { type: 'checkbox', checked: true, onchange: (e) => {
            const checked = e.target.checked;
            const newMenu = (state.settings.pet.menu || []).filter((x) => x !== id);
            if (checked) {
              // insert back at current position
              newMenu.splice(i, 0, id);
              state.settings.pet.menu = newMenu;
              save({ pet: { menu: newMenu } });
            } else {
              if (newMenu.length === 0) { e.target.checked = true; toast('Keep at least one choice', true); return; }
              state.settings.pet.menu = newMenu;
              save({ pet: { menu: newMenu } });
            }
          } }),
          el('span', { class: 'menu-icon', text: entry.icon }),
          el('span', { class: 'menu-label', text: entry.label })
        ]),
        el('div', { class: 'menu-actions' }, [
          el('button', { class: 'btn small', type: 'button', text: '↑', title: 'Move up', onclick: () => moveMenuItem(id, -1) }),
          el('button', { class: 'btn small', type: 'button', text: '↓', title: 'Move down', onclick: () => moveMenuItem(id, 1) })
        ])
      ]);
      row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', id); row.classList.add('dragging'); });
      row.addEventListener('dragend', () => row.classList.remove('dragging'));
      row.addEventListener('dragover', (e) => { e.preventDefault(); });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        const from = e.dataTransfer.getData('text/plain');
        if (from === id) return;
        const menu = [...(state.settings.pet.menu || [])];
        const fromIdx = menu.indexOf(from);
        const toIdx = menu.indexOf(id);
        if (fromIdx === -1 || toIdx === -1) return;
        menu.splice(fromIdx, 1);
        menu.splice(toIdx, 0, from);
        state.settings.pet.menu = menu;
        save({ pet: { menu: menu } });
      });
      list.append(row);
    }
    // Also show unchecked items at the bottom for easy enabling
    for (const entry of catalogue) {
      if (current.includes(entry.id)) continue;
      const row = el('div', { class: 'menu-item disabled' }, [
        el('label', { class: 'menu-row' }, [
          el('input', { type: 'checkbox', checked: false, onchange: (e) => {
            const newMenu = [...(state.settings.pet.menu || [])];
            newMenu.push(entry.id);
            state.settings.pet.menu = newMenu;
            save({ pet: { menu: newMenu } });
          } }),
          el('span', { class: 'menu-icon', text: entry.icon }),
          el('span', { class: 'menu-label', text: entry.label, className: 'menu-label muted' })
        ])
      ]);
      list.append(row);
    }
  }

  function moveMenuItem(id, delta) {
    const menu = [...(state.settings.pet.menu || [])];
    const idx = menu.indexOf(id);
    if (idx === -1) return;
    const newIdx = idx + delta;
    if (newIdx < 0 || newIdx >= menu.length) return;
    const [item] = menu.splice(idx, 1);
    menu.splice(newIdx, 0, item);
    state.settings.pet.menu = menu;
    save({ pet: { menu: menu } });
  }

  // ── Online voice ──
  // Which voice providers have a key, and a way to add one. The key is write-only:
  // it goes to the main process and then to .env, and never comes back here.
  async function loadCloudVoices() {
    if (!helix.cloudVoiceStatus) return;
    let res = null;
    try { res = await helix.cloudVoiceStatus(); } catch (err) { return; }
    if (!res || !res.providers) return;
    state.cloudVoices = res.providers;
    const status = $('#cloudKeyStatus');
    status.textContent = '';
    const picker = $('#cloudKeyProvider');
    const chosen = picker.value;
    picker.textContent = '';
    for (const p of res.providers) {
      status.append(el('span', { class: 'pill ' + (p.configured ? 'ok' : 'bad'), text: `${p.label}: ${p.configured ? 'set' : 'missing'}` }));
      picker.append(el('option', { value: p.id, text: p.label }));
    }
    if (chosen) picker.value = chosen;
  }

  // ── Memory tab ──
  async function loadMemory() {
    const facts = await helix.memoryList();
    $('#memCount').textContent = `${facts.length} thing${facts.length === 1 ? '' : 's'} remembered`;
    $('#btnForgetAll').disabled = facts.length === 0;
    const list = $('#memList');
    list.textContent = '';
    if (!facts.length) { list.append(el('div', { class: 'empty', text: 'Nothing yet. Helix learns as you chat.' })); return; }
    for (const f of facts) {
      const sub = [f.category, f.source === 'explicit' ? 'you asked me to remember this' : f.source === 'auto' ? 'learned automatically' : f.source, f.seen > 1 ? `seen ${f.seen}×` : null].filter(Boolean).join(' · ');
      list.append(el('div', { class: 'item' }, [
        el('div', { class: 'main' }, [el('div', { text: f.fact }), el('div', { class: 'sub', text: sub })]),
        el('div', { class: 'actions' }, [el('button', { class: 'btn small danger', type: 'button', text: 'Forget', onclick: async () => {
          const r = await helix.memoryForget(f.id);
          toast(r.success ? 'Forgotten' : r.error, !r.success);
          loadMemory();
        } })])
      ]));
    }
  }

  // ── Safety & tools tab ──
  async function loadTools() {
    const tools = await helix.toolsList();
    $('#toolCount').textContent = tools.length ? `Custom tools (${tools.length})` : 'Custom tools';
    const list = $('#toolList');
    list.textContent = '';
    if (!tools.length) { list.append(el('div', { class: 'empty', text: 'Helix has not made any tools yet. When it does, you approve the code first.' })); return; }
    for (const t of tools) {
      const actions = el('div', { class: 'actions' });
      if (t.trusted) actions.append(el('button', { class: 'btn small', type: 'button', text: 'Ask each time', onclick: async () => { await helix.toolsUntrust(t.name); loadTools(); } }));
      actions.append(el('button', { class: 'btn small danger', type: 'button', text: 'Delete', onclick: async () => { const r = await helix.toolsDelete(t.name); if (r.success) toast('Tool deleted'); loadTools(); } }));
      const title = el('div', {}, [document.createTextNode(t.name), el('span', { class: 'tag', text: t.trusted ? 'runs without asking' : 'asks first' })]);
      list.append(el('div', { class: 'item' }, [el('div', { class: 'main' }, [title, el('div', { class: 'sub', text: t.description })]), actions]));
    }
  }

  async function loadAudit() {
    const rows = await helix.auditRecent();
    const list = $('#auditList');
    list.textContent = '';
    if (!rows.length) { list.append(el('div', { class: 'empty', text: 'No actions recorded yet.' })); return; }
    for (const r of rows) {
      const kind = r.decision === 'deny' ? 'deny' : r.decision === 'confirm' ? (r.approved ? 'allow' : 'deny') : 'allow';
      const outcome = r.decision === 'deny' ? 'blocked' : r.decision === 'confirm' ? (r.approved ? 'you allowed' : 'you declined') : 'ran automatically';
      list.append(el('div', { class: 'item' }, [
        el('span', { class: 'dot ' + kind }),
        el('div', { class: 'main' }, [el('div', { text: `${r.tool} · ${outcome}` }), el('div', { class: 'sub', text: `${new Date(r.ts).toLocaleString()} · ${(r.args || '').slice(0, 110)}` })])
      ]));
    }
  }

  // ── Wiring ──
  function init() {
    document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
    document.querySelectorAll('[data-setting]').forEach((input) => {
      const path = input.dataset.setting;
      input.addEventListener('change', () => save(patchFor(path, input.type === 'checkbox' ? input.checked : input.value)));
    });
    $('#btnWake').addEventListener('click', () => save({ wakeWords: $('#wakeWords').value.split(/[\n,]+/).map((w) => w.trim()).filter(Boolean) }));
    $('#btnShortcut').addEventListener('click', async () => { const r = await helix.shortcutCreate(); toast(r.success ? 'Shortcut added to your desktop' : r.error, !r.success); });
    $('#btnData').addEventListener('click', () => helix.openDataFolder());
    $('#btnDesktop').addEventListener('click', () => helix.desktopOpen());
    $('#btnRefreshAudit').addEventListener('click', loadAudit);
    $('#btnCloudKey').addEventListener('click', async () => {
      const provider = $('#cloudKeyProvider').value;
      const value = $('#cloudKeyValue').value.trim();
      const r = await helix.cloudVoiceKey(provider, value);
      if (!r || !r.success) { toast((r && r.error) || 'Could not save that key', true); return; }
      $('#cloudKeyValue').value = '';
      toast(value ? 'Key saved' : 'Key cleared');
      loadCloudVoices();
    });
    $('#btnCloudTest').addEventListener('click', async () => {
      const btn = $('#btnCloudTest');
      btn.disabled = true;
      toast('Synthesising…');
      let r = null;
      try { r = await helix.synthesizeCloud('Hi, this is my new voice. It works.'); } catch (err) { r = { success: false, error: err.message }; }
      btn.disabled = false;
      if (!r || !r.success) { toast((r && r.error) || 'The voice provider did not answer', true); return; }
      try {
        const clip = new Audio(`data:${r.mime || 'audio/wav'};base64,${r.audio}`);
        await clip.play();
        toast(`Played in ${r.ms || 0}ms`);
      } catch (err) { toast('Could not play the clip', true); }
    });
    $('#btnForgetAll').addEventListener('click', async () => {
      const r = await helix.memoryClear();
      if (r.success) toast(r.cleared ? `Forgot ${r.cleared} things` : 'Nothing to forget');
      loadMemory();
    });
    const btnReset = $('#btnPetMenuReset');
    if (btnReset) btnReset.addEventListener('click', () => {
      save({ pet: { menu: ['desktop', 'chat', 'talk', 'settings', 'hide', 'quit'] } });
    });

    helix.onSettingsChanged((s) => { state.settings = s; render(); });
    helix.onSettingsTab((tab) => showTab(tab));

    helix.settingsGet().then((res) => {
      state.settings = res.settings; state.options = res.options; state.keys = res.keys; state.about = res.about;
      const sel = $('#kokoroVoice');
      sel.textContent = '';
      for (const v of res.options.voices) sel.append(el('option', { value: v, text: v }));
      render();
      loadCloudVoices();
      const hash = location.hash.replace('#', '');
      if (hash) showTab(hash);
    });
  }

  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', init);
})();
