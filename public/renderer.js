// Helix chat window.
// The conversation lives in the main process (backend/hub.js) and is shared with the
// Desktop, so this page only renders it: messages, live steps, the streaming reply.
// Voice has two modes. The mic button is ONE-SHOT: speak once, the text is typed and
// sent. Live is a hands-free conversation: it listens, answers aloud, and listens again,
// and talking over Helix interrupts the reply.
(function () {
  'use strict';
  const helix = window.helix;
  const $ = (id) => document.getElementById(id);
  const el = {
    messages: $('messages'), container: $('chatContainer'), input: $('chatInput'), send: $('btnSend'), stop: $('btnStop'),
    mic: $('btnVoice'), live: $('btnLive'), liveStrip: $('liveStrip'), liveText: $('liveText'), liveWave: $('liveWave'), liveEnd: $('btnLiveEnd'),
    status: $('statusText'), botStatus: $('botStatus'), dot: $('statusDot'), avatar: $('botAvatar'), emoji: $('expressionEmoji'), mood: $('botMood'),
    chips: $('quickChips')
  };

  const READY_TEXT = 'Type, tap the mic to speak once, or start a live chat.';
  const GIGGLES = ['Teehee! That tickles! 😊', 'Boop! Floating right beside you! ✨', "Waku waku! Let's explore your PC! 🚀", 'Hehe! Need me to show you something cool? 💖', 'Ready for action, boss! ⚡'];

  const state = {
    settings: null, voice: 'af_heart', speakReplies: true, micAllowed: true,
    running: false, runningOrigin: null, steps: [], openSteps: {}, streaming: '', spoke: false, queued: null,
    mode: 'idle',            // idle | mic | live
    mic: null, micTimer: null, pendingVoice: null, nativeActive: false
  };

  // ───── small helpers ─────
  function h(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const sfx = (name) => { try { if (window.sfx && window.sfx[name]) window.sfx[name](); } catch (e) { /* sound is optional */ } };
  const setStatus = (text) => { el.status.textContent = text || READY_TEXT; };
  // Scrolling follows the conversation only while the user is already at the bottom.
  // Anyone reading back through the chat keeps their place and gets a way down.
  const atBottom = () => el.container.scrollHeight - el.container.scrollTop - el.container.clientHeight < 80;
  function scrollDown(force) {
    const jump = $('btnJump');
    if (!force && !atBottom()) { if (jump) jump.hidden = false; return; }
    el.container.scrollTop = el.container.scrollHeight;
    if (jump) jump.hidden = true;
  }

  const TOOL_NAMES = {
    execute_shell: 'PowerShell', launch_application: 'Open app', open_url: 'Browser', system_control: 'System', analyze_screen: 'Screen',
    manage_file: 'File', run_python: 'Python', hover_and_move: 'Move', show_content: 'Show', remember_fact: 'Remember', web_search: 'Web search',
    read_webpage: 'Read page', set_reminder: 'Reminder', list_reminders: 'Reminders', search_history: 'History', forget_fact: 'Forget',
    list_memories: 'Memories', create_tool: 'New tool', delete_tool: 'Delete tool'
  };
  const toolName = (name) => (String(name).startsWith('custom_skill_') ? `Skill: ${name.slice(13)}` : String(name).startsWith('custom_') ? `Tool: ${name.slice(7)}` : TOOL_NAMES[name] || name);

  // A reply sometimes arrives inside a JSON wrapper. That is the only thing stripped
  // for display now: the markup is read by the shared parser (public/rich.js), so this
  // window and the Desktop show the same blocks instead of two different regex habits.
  function unwrapJson(text) {
    let clean = String(text || '');
    try {
      const candidate = clean.replace(/```(?:json)?\s*/gi, '').replace(/```/g, '').trim();
      if (candidate.startsWith('{') && candidate.endsWith('}')) {
        const parsed = JSON.parse(candidate);
        if (parsed.text) clean = parsed.text;
      }
    } catch (e) { /* not JSON: keep the text */ }
    return clean;
  }

  // Speech and the status line still want flat words, not blocks.
  function cleanResponse(text) {
    if (window.HelixRich) return window.HelixRich.plain(unwrapJson(text));
    return unwrapJson(text).replace(/```\w*\n?([\s\S]*?)```/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1').replace(/^#{1,6}\s*/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }

  // ───── rich replies ─────
  // The parser builds blocks and spans; this page turns them into elements with text
  // nodes, never HTML. Links and paths are copied, because the app blocks navigation
  // and no channel exists for opening a URL from a page.
  const rich = window.HelixRich;
  function copyText(value) { try { navigator.clipboard.writeText(value); } catch (e) { /* clipboard denied */ } }

  function tokenNode(cls, label, value, note) {
    const node = h('button', 'rich-token ' + cls, label);
    node.type = 'button';
    node.title = note;
    node.addEventListener('click', () => { copyText(value); setStatus('Copied. Paste it where you need it.'); });
    return node;
  }

  function spanNodes(spans) {
    const frag = document.createDocumentFragment();
    for (const s of spans || []) {
      if (s.t === 'code') frag.append(h('code', 'rich-inline', s.text));
      else if (s.t === 'strong' || s.t === 'em') {
        const node = document.createElement(s.t === 'strong' ? 'strong' : 'em');
        node.append(spanNodes(s.c));
        frag.append(node);
      } else if (s.t === 'link') frag.append(tokenNode('rich-link', s.text, s.href, 'Copy this link'));
      else if (s.t === 'path') frag.append(tokenNode('rich-path', s.text, s.text, 'Copy this path'));
      else frag.append(document.createTextNode(s.text || ''));
    }
    return frag;
  }

  function blockNode(b) {
    if (b.type === 'code') {
      const box = h('div', 'rich-code');
      const bar = h('div', 'rich-code-bar');
      bar.append(h('span', '', b.lang || 'code'));
      const copy = h('button', '', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', () => { copyText(b.text); setStatus('Code copied.'); });
      bar.append(copy);
      const pre = document.createElement('pre');
      pre.textContent = b.text;
      box.append(bar, pre);
      return box;
    }
    if (b.type === 'h') {
      const node = h('p', 'rich-heading rich-h' + Math.min(6, Math.max(1, b.level || 1)));
      node.append(spanNodes(b.spans));
      return node;
    }
    if (b.type === 'quote') {
      const node = document.createElement('blockquote');
      node.className = 'rich-quote';
      node.append(spanNodes(b.spans));
      return node;
    }
    if (b.type === 'list') {
      const node = document.createElement(b.ordered ? 'ol' : 'ul');
      node.className = 'rich-list';
      for (const item of b.items) { const li = document.createElement('li'); li.append(spanNodes(item)); node.append(li); }
      return node;
    }
    if (b.type === 'table') {
      const wrap = h('div', 'rich-table-wrap');
      const table = h('table', 'rich-table');
      const head = document.createElement('thead');
      const headRow = document.createElement('tr');
      for (const cell of b.head) { const th = document.createElement('th'); th.append(spanNodes(cell)); headRow.append(th); }
      head.append(headRow);
      const body = document.createElement('tbody');
      for (const row of b.rows) {
        const tr = document.createElement('tr');
        for (const cell of row) { const td = document.createElement('td'); td.append(spanNodes(cell)); tr.append(td); }
        body.append(tr);
      }
      table.append(head, body);
      wrap.append(table);
      return wrap;
    }
    if (b.type === 'rule') { const hr = document.createElement('hr'); hr.className = 'rich-rule'; return hr; }
    const p = h('p', 'msg-text');
    p.append(spanNodes(b.spans));
    return p;
  }

  function richInto(parent, text) {
    if (!rich) { parent.append(document.createTextNode(cleanResponse(text))); return; }
    const frag = document.createDocumentFragment();
    for (const b of rich.blocks(unwrapJson(text))) frag.append(blockNode(b));
    parent.append(frag);
  }

  // ───── avatar mood ─────
  const MOODS = {
    happy: ['😊', 'Happy ✨'], thinking: ['🤔', 'Thinking…'], excited: ['🤩', 'Yay! 🚀'], confused: ['❓', 'Hmm?'], working: ['⚡', 'Working…'],
    done: ['✨', 'All done'], error: ['😅', 'Oops'], sleepy: ['😴', 'Sleepy'], listening: ['👂', 'Listening…']
  };
  function setMood(mood) {
    const [emoji, label] = MOODS[mood] || MOODS.happy;
    el.emoji.textContent = emoji;
    el.mood.textContent = label;
    const talking = el.avatar.classList.contains('talking');
    el.avatar.className = 'bot-avatar mood-' + (MOODS[mood] ? mood : 'happy') + (talking ? ' talking' : '');
  }
  const restMood = () => setMood(state.mode === 'live' || state.mode === 'mic' ? 'listening' : 'happy');

  // ───── rendering the shared conversation ─────
  // A chip for each step. A finished step keeps what it returned, so the chip opens a
  // pane with the real output instead of leaving the work decorative.
  function stepsRow(steps) {
    if (!steps || !steps.length) return null;
    const row = h('div', 'steps');
    for (const s of steps) {
      const wrap = h('div', 'step-wrap');
      const key = s.key || `${s.tool}:${s.detail || ''}`;
      const chip = h('span', `step ${s.status || ''}${s.output ? ' has-output' : ''}`);
      chip.append(h('b', '', toolName(s.tool)));
      if (s.detail) chip.append(h('span', '', s.detail));
      if (s.ms != null) chip.append(h('small', '', s.ms < 1000 ? `${Math.round(s.ms)} ms` : `${(s.ms / 1000).toFixed(1)} s`));
      if (s.output) {
        const pane = document.createElement('pre');
        pane.className = 'step-output';
        pane.textContent = s.output;
        // The live bubble is rebuilt on every streamed token, so what the user opened is
        // remembered by step rather than by element.
        pane.hidden = !state.openSteps[key];
        chip.title = 'Show what this step returned';
        chip.tabIndex = 0;
        chip.setAttribute('role', 'button');
        chip.setAttribute('aria-expanded', String(!!state.openSteps[key]));
        const toggle = () => {
          state.openSteps[key] = !state.openSteps[key];
          pane.hidden = !state.openSteps[key];
          chip.setAttribute('aria-expanded', String(!!state.openSteps[key]));
        };
        chip.addEventListener('click', toggle);
        chip.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
        wrap.append(chip, pane);
      } else wrap.append(chip);
      row.append(wrap);
    }
    return row;
  }

  // What the turn cost, under the reply: steps, total time, and when the first words
  // appeared. Numbers the hub measured, not guesses made by this page.
  function turnFooter(meta) {
    if (!meta || typeof meta !== 'object') return null;
    const bits = [];
    if (meta.tools) bits.push(`${meta.tools} step${meta.tools === 1 ? '' : 's'}`);
    if (meta.ms != null) bits.push(meta.ms < 1000 ? `${Math.round(meta.ms)} ms` : `${(meta.ms / 1000).toFixed(1)} s`);
    if (meta.firstMs != null && meta.firstMs >= 200) bits.push(`first words ${(meta.firstMs / 1000).toFixed(1)} s`);
    if (!bits.length) return null;
    return h('div', 'turn-meta', bits.join(' · '));
  }

  // Your own words can be taken back. Saving drops that message and everything after
  // it in the hub, then asks again with the new wording.
  function startEdit(row, m) {
    if (state.running) { setStatus('Press Stop before editing a message.'); return; }
    const box = h('div', 'edit-box');
    const input = document.createElement('textarea');
    input.className = 'edit-input';
    input.value = m.text;
    input.rows = 3;
    const bar = h('div', 'edit-actions');
    const save = h('button', 'edit-save', 'Save & resend');
    const cancel = h('button', 'edit-cancel', 'Cancel');
    save.type = 'button'; cancel.type = 'button';
    bar.append(save, cancel);
    box.append(input, bar);
    row.textContent = '';
    row.append(box);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    const restore = () => helix.chatState().then((s) => renderAll(s.messages)).catch(() => { /* keep what is on screen */ });
    cancel.addEventListener('click', restore);
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') restore(); });
    save.addEventListener('click', async () => {
      const text = input.value.trim();
      if (!text) return;
      const res = await helix.chatEdit(m.id);
      if (!res || !res.success) { setStatus((res && res.error) || 'Could not edit that message.'); return; }
      sendText(text);
    });
  }

  function messageNode(m) {
    const row = h('div', `message ${m.role === 'user' ? 'user' : 'bot'}${m.error ? ' error' : ''}${m.announcement ? ' announce' : ''}`);
    row.dataset.id = m.id;
    const bubble = h('div', 'msg-bubble');
    const steps = m.role === 'assistant' ? stepsRow(m.steps) : null;
    if (steps) bubble.append(steps);
    if (m.role === 'assistant') {
      bubble.classList.add('rich');
      richInto(bubble, m.text);
      const footer = turnFooter(m.meta);
      if (footer) bubble.append(footer);
      row.append(bubble);
      return row;
    }
    bubble.append(document.createTextNode(m.text));
    const actions = h('div', 'msg-actions');
    const edit = h('button', 'msg-action', 'Edit');
    edit.type = 'button';
    edit.addEventListener('click', () => startEdit(row, m));
    actions.append(edit);
    row.append(bubble, actions);
    return row;
  }

  function addMessage(m) {
    if (el.messages.querySelector(`[data-id="${CSS.escape(m.id)}"]`)) return;
    el.messages.insertBefore(messageNode(m), $('working'));
    scrollDown();
  }

  // The reply being written: live steps, then the text as it streams in.
  function renderWorking() {
    let row = $('working');
    if (!state.running) { if (row) row.remove(); return; }
    if (!row) { row = h('div', 'message bot'); row.id = 'working'; row.append(h('div', 'msg-bubble')); el.messages.append(row); }
    const bubble = row.firstChild;
    bubble.textContent = '';
    bubble.classList.toggle('streaming', !!state.streaming);
    bubble.classList.add('rich');
    const steps = stepsRow(state.steps.slice(-4));
    if (steps) bubble.append(steps);
    if (state.streaming) richInto(bubble, state.streaming);
    else { const dots = h('span', 'typing'); dots.append(h('i'), h('i'), h('i')); bubble.append(dots); }
    scrollDown();
  }

  function renderAll(messages) {
    el.messages.textContent = '';
    for (const m of messages) el.messages.append(messageNode(m));
    scrollDown(true);
    renderWorking();
    filterMessages($('findInput').value);
  }

  function setRunning(running, origin) {
    state.running = running;
    state.runningOrigin = running ? origin : null;
    el.send.hidden = running;
    el.stop.hidden = !running;
    el.dot.classList.toggle('busy', running);
    el.botStatus.textContent = running ? (origin && origin !== 'chat' ? `answering the ${origin === 'desktop' ? 'Desktop' : origin}…` : 'working…') : 'online';
    if (!running) { state.steps = []; state.streaming = ''; renderWorking(); }
    else renderWorking();
    if (!running && state.pendingVoice) { const text = state.pendingVoice; state.pendingVoice = null; sendText(text); }
  }

  function onChatEvent(e) {
    if (!e) return;
    if (e.type === 'user') { addMessage(e.message); }
    else if (e.type === 'running') {
      setRunning(e.running, e.origin);
      if (e.running) { setMood('thinking'); setStatus(e.origin === 'chat' ? 'Helix is thinking… ✨' : `Helix is answering the ${e.origin}…`); }
      else {
        setStatus();
        // A message typed while Helix was busy goes out now, not into the bin.
        if (state.queued) { const next = state.queued; state.queued = null; setTimeout(() => sendText(next), 350); }
      }
    } else if (e.type === 'assistant') {
      state.streaming = '';
      const m = e.message;
      addMessage(m);
      if (m.error) { setMood('error'); sfx('error'); }
      else if (m.announcement) { setMood('excited'); }
      else if (m.steps && m.steps.length) { setMood('excited'); sfx('excited'); }
      else { setMood('happy'); sfx('sparkle'); }
      if (!m.error && !m.announcement) speakReplyIfNeeded(m);
      setTimeout(() => { if (!state.running) restMood(); }, 1600);
    } else if (e.type === 'reset' || e.type === 'loaded' || e.type === 'edited') {
      helix.chatState().then((s) => { renderAll(s.messages); setRunning(!!s.running, s.running && s.running.origin); });
    }
  }

  function onProgress(p) {
    if (!p) return;
    if (p.type === 'tool_start') {
      state.steps.push({ key: (p.step && p.step.id) || `${p.name}:${Date.now()}`, tool: p.name, detail: (p.args && Object.values(p.args).find((v) => typeof v === 'string') || '').toString().slice(0, 40), status: 'running', output: null, ms: null });
      setMood('working'); sfx('working'); setStatus(`⚡ Running: ${toolName(p.name)}…`);
    } else if (p.type === 'approval_wait' || p.type === 'approval_result' || p.type === 'tool_end') {
      const name = p.name || p.tool;
      for (let i = state.steps.length - 1; i >= 0; i--) {
        if (state.steps[i].tool !== name) continue;
        state.steps[i].status = p.type === 'approval_wait' ? 'waiting' : p.type === 'approval_result' ? (p.approved ? 'running' : 'denied')
          : p.result && p.result.denied ? 'denied' : p.result && (p.result.success === false || p.result.error) ? 'failed' : 'ok';
        if (p.type === 'tool_end' && p.step) { state.steps[i].output = p.step.output; state.steps[i].ms = p.step.ms; }
        break;
      }
      if (p.type === 'approval_wait') setStatus('Waiting for your OK in the system dialog…');
      if (p.type === 'tool_end') sfx('pop');
    } else if (p.type === 'delta') {
      state.streaming = (state.streaming + p.text).slice(-4000);
    } else if (p.type === 'delta_reset' || p.type === 'speech_end') {
      state.streaming = '';
    } else if (p.type === 'speech') {
      // Only the window that asked speaks, so two open windows never talk over each other.
      if (p.origin === 'chat' && state.speakReplies) { state.spoke = true; speaker.say(p.text); }
    } else if (p.type === 'paused') {
      setStatus(p.note || 'Saved so it can carry on later.');
    }
    if (state.running) renderWorking();
  }

  // ───── speaking ─────
  // The online voice, when one is chosen in settings. A failure is reported once and
  // then ignored, so a provider having a bad day does not fill the status line and the
  // reply still gets read by the next voice in line.
  let cloudWarned = false;
  async function cloudSpeech(text) {
    const cloud = state.settings && state.settings.voice && state.settings.voice.cloud;
    if (!cloud || !cloud.provider) return null;
    if (window.NetworkState && !window.NetworkState.isOnline()) return null;
    let res = null;
    try { res = await helix.synthesizeCloud(text); } catch (err) { res = { success: false, error: err.message }; }
    if (res && res.success && res.audio) {
      cloudWarned = false;
      return { url: `data:${res.mime || 'audio/wav'};base64,${res.audio}` };
    }
    if (!cloudWarned && res && res.error) { cloudWarned = true; setStatus(res.error); }
    return null;
  }

  const speaker = VoiceKit.createSpeaker({
    voice: () => state.voice,
    // A chosen cloud voice speaks first; it returns real audio, so the mouth follows it.
    cloudSpeech: (text) => cloudSpeech(text),
    // Online the system voice answers at once, with no model to load; offline, Kokoro
    // is the voice, because a local model is the only one that works without a network.
    preferBrowser: () => !!window.VoiceAgent && window.VoiceAgent.supportsFastVoice() &&
      (window.NetworkState ? window.NetworkState.isOnline() : true),
    onSpeaking: (busy) => {
      el.avatar.classList.toggle('talking', busy);
      if (helix.voiceLiveSpeaking) helix.voiceLiveSpeaking(busy);
      if (state.mode === 'live') el.liveText.textContent = busy ? 'Speaking… talk to interrupt' : 'Listening…';
    }
  });

  function cleanForSpeech(text) {
    return cleanResponse(text)
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').replace(/https?:\/\/\S+/g, 'link').replace(/[A-Za-z]:\\\S+/g, 'file path').trim();
  }
  // Streaming already spoke the reply sentence by sentence; only read the whole thing if it arrived in one piece.
  function speakReplyIfNeeded(m) {
    const spokeAlready = state.spoke;
    state.spoke = false;
    if (m.origin !== 'chat' || !state.speakReplies || spokeAlready) return;
    const text = cleanForSpeech(m.text).slice(0, 400);
    if (text) speaker.say(text);
  }

  // ───── sending ─────
  async function quickCommand(text) {
    const t = text.toLowerCase();
    if (/\b(hover\s*around|wander|roam|fly\s*around|move\s*around)\b/.test(t)) { if (helix.floatAround) await helix.floatAround(3); return 'Wheee! Look at me floating across your desktop! 🐾✨'; }
    if (/\b(come\s*here|come\s*to\s*center|center\s*spotlight|spotlight)\b/.test(t)) { if (helix.moveSpotlight) await helix.moveSpotlight('center'); return 'Here I am, right in the center for you! 🎯✨'; }
    if (/\b(dock|go\s*to\s*corner|corner|move\s*aside)\b/.test(t)) { if (helix.moveSpotlight) await helix.moveSpotlight('bottom-right'); return 'Tucked away in the corner! Call me whenever you need me! 📌🐾'; }
    if (/\b(wiggle|dance|shake)\b/.test(t)) { if (helix.petWiggle) await helix.petWiggle(); return 'Hehe! Wiggle wiggle! ✨🐾'; }
    return null;
  }

  async function sendText(raw) {
    const text = String(raw || '').trim();
    if (!text) return;
    if (state.running) {
      // Talking while Helix is still finishing: send it the moment it stops.
      if (state.mode === 'live') { state.pendingVoice = text; return; }
      state.queued = text;
      el.input.value = '';
      setStatus('Queued. I will send it as soon as this reply finishes.');
      return;
    }
    el.input.value = '';
    const quick = await quickCommand(text);
    if (quick) {
      await helix.chatNote(text, quick);
      setMood('excited'); sfx('excited');
      if (state.speakReplies) speaker.say(cleanForSpeech(quick));
      return;
    }
    sfx('thinking');
    try {
      const res = await helix.chatAgent(text);
      if (res && !res.success && res.error) { setStatus(res.error); setMood('error'); }
    } catch (err) {
      setStatus(`Could not send: ${err.message}`); setMood('error');
    }
  }

  function stopEverything() {
    helix.agentStop();
    speaker.stop();
    state.pendingVoice = null;
    setStatus(state.mode === 'live' ? 'Stopped. I am still listening.' : 'Stopped.');
    restMood();
  }

  // ───── finding, history, attaching ─────
  // Finding filters the conversation in place, so the matched messages keep their
  // steps and the count says how much of the whole it is.
  function filterMessages(query) {
    const q = String(query || '').trim().toLowerCase();
    let shown = 0;
    let total = 0;
    for (const row of el.messages.querySelectorAll('.message')) {
      if (row.id === 'working') continue;
      total++;
      const hit = !q || row.textContent.toLowerCase().includes(q);
      row.classList.toggle('filtered-out', !hit);
      if (hit) shown++;
    }
    $('findCount').textContent = q ? `${shown} of ${total}` : '';
  }
  function toggleFind() {
    const bar = $('findBar');
    bar.hidden = !bar.hidden;
    if (bar.hidden) { $('findInput').value = ''; filterMessages(''); return; }
    $('findInput').focus();
    $('findInput').select();
  }
  function closeFind() { $('findBar').hidden = true; $('findInput').value = ''; filterMessages(''); }

  // The conversation is not one long log: past conversations can be reopened.
  async function toggleHistory() {
    const panel = $('historyPanel');
    if (!panel.hidden) return closeHistory();
    const list = $('historyList');
    list.textContent = '';
    panel.hidden = false;
    list.append(h('div', 'history-empty', 'Reading…'));
    let sessions = [];
    try { const res = await helix.sessionList(); sessions = (res && res.sessions) || []; } catch (e) { /* history is optional */ }
    list.textContent = '';
    if (!sessions.length) { list.append(h('div', 'history-empty', 'Nothing saved yet. A conversation appears here once it finishes.')); return; }
    for (const s of sessions) {
      const item = h('button', 'history-item');
      item.type = 'button';
      item.append(h('b', '', s.title || s.preview || 'Conversation'));
      item.append(h('small', '', `${new Date(s.startedAt).toLocaleString()} · ${s.messageCount} message${s.messageCount === 1 ? '' : 's'}`));
      item.addEventListener('click', async () => {
        const res = await helix.chatLoad(s.id);
        if (!res || !res.success) { setStatus((res && res.error) || 'Could not open that conversation.'); return; }
        closeHistory();
        setStatus('Opened that conversation.');
      });
      list.append(item);
    }
  }
  function closeHistory() { $('historyPanel').hidden = true; }

  // Attaching gives the agent a path to read with its normal file tools; the page
  // never touches the file itself.
  async function attachFile() {
    const res = await helix.attachFile();
    if (!res || res.cancelled) return;
    if (!res.success) { setStatus(res.error || 'Could not attach that file.'); return; }
    const line = `[Attached file: ${res.path}]`;
    el.input.value = el.input.value.trim() ? `${el.input.value.trim()}\n${line}` : line;
    el.input.focus();
    setStatus(`Attached ${res.name}. Say what you want done with it.`);
  }

  // ───── voice: one-shot mic and Live chat ─────
  function micReady() {
    if (!state.micAllowed) { setStatus('The microphone is turned off in Settings → Safety.'); return false; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { setStatus('No microphone is available.'); return false; }
    return true;
  }

  function paintMode() {
    const live = state.mode === 'live';
    el.live.classList.toggle('on', live);
    el.live.disabled = state.mode === 'mic';
    el.mic.disabled = live;
    el.mic.classList.toggle('listening', state.mode === 'mic');
    el.liveStrip.hidden = !live;
    el.dot.classList.toggle('live', live);
    el.live.setAttribute('aria-label', live ? 'End live chat' : 'Start live chat');
    if (live) el.liveText.textContent = 'Listening…';
  }

  async function openMic(options, onLevel) {
    const started = await helix.voiceLiveStart(options);
    if (!started || !started.success) return { error: (started && started.error) || 'Could not start listening.' };
    try {
      state.mic = await VoiceKit.streamMicrophone({ onLevel, onFrame: (frames) => { helix.voiceLivePush(frames); } });
      return {};
    } catch (err) {
      helix.voiceLiveStop();
      return { error: 'I cannot reach the microphone. Check Windows microphone permissions.' };
    }
  }

  function closeMic() {
    clearTimeout(state.micTimer);
    if (state.mic) { try { state.mic.stop(); } catch (e) { /* closed */ } state.mic = null; }
    helix.voiceLiveStop();
  }

  function endVoice(message) {
    const was = state.mode;
    state.mode = 'idle';
    closeMic();
    if (was === 'live') speaker.stop();
    paintMode();
    restMood();
    setStatus(message);
  }

  // One time: listen for a single sentence, type it, send it.
  async function micOnce() {
    if (state.mode === 'mic') return endVoice('Cancelled.');
    if (state.mode !== 'idle' || !micReady()) return;
    speaker.stop();
    const opened = await openMic({ minSilenceMs: 700 }, (lvl) => el.liveWave.style.setProperty('--lvl', lvl));
    if (opened.error) return fallbackListen(opened.error);
    state.mode = 'mic';
    paintMode();
    setMood('listening'); sfx('wake');
    setStatus('Listening… speak now 🎤');
    state.micTimer = setTimeout(() => { if (state.mode === 'mic') endVoice("Didn't hear anything. Tap the mic and try again."); }, 12000);
  }

  // Live: hands-free, back and forth, interruptible.
  async function toggleLive() {
    if (state.mode === 'live') return endVoice('Live chat ended.');
    if (state.mode !== 'idle' || !micReady()) return;
    speaker.stop();
    const opened = await openMic({ minSilenceMs: 600 }, (lvl) => el.liveWave.style.setProperty('--lvl', lvl));
    if (opened.error) { setStatus(opened.error); return; }
    state.mode = 'live';
    paintMode();
    setMood('listening'); sfx('wake');
    setStatus('Live chat is on. Just talk, and talk over me any time.');
  }

  function onVoiceLive(p) {
    if (!p) return;
    if (p.type === 'transcript') {
      const text = String(p.text || '').trim();
      if (!text) return;
      if (state.mode === 'mic') { endVoice(); el.input.value = text; sendText(text); return; }
      if (state.mode === 'live') { el.liveText.textContent = 'Thinking…'; setMood('thinking'); sendText(text); }
    } else if (state.mode !== 'idle') {
      if (p.type === 'speech_start') {
        setMood('listening');
        if (p.bargeIn) speaker.stop();           // talking over Helix cuts the reply
        if (state.mode === 'live') el.liveText.textContent = 'Listening…';
      } else if (p.type === 'transcribing') {
        if (state.mode === 'live') el.liveText.textContent = 'Transcribing…';
        else setStatus('Transcribing… 🧠');
      } else if (p.type === 'error') {
        setStatus(p.error || 'Speech recognition failed.');
      } else if (p.type === 'ended') {
        endVoice(p.reason || 'Voice ended.');
      }
    }
  }

  // No local Whisper: Windows speech, then the browser's speech recognition.
  function fallbackListen(reason) {
    if (helix.startNativeVoice) {
      state.nativeActive = true;
      el.mic.classList.add('listening');
      setMood('listening');
      setStatus('Listening via Windows speech… 🎤');
      helix.startNativeVoice();
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) { setStatus(reason || 'Voice input is not available. Try typing.'); return; }
    try {
      const r = new Recognition();
      r.lang = 'en-US'; r.continuous = false; r.interimResults = false;
      r.onstart = () => { el.mic.classList.add('listening'); setMood('listening'); setStatus('Listening… 🎤'); };
      r.onresult = (ev) => { const t = ev.results[0][0].transcript; if (t && t.trim()) { el.input.value = t.trim(); sendText(t); } };
      r.onerror = () => setStatus('I could not hear that. Try again.');
      r.onend = () => { el.mic.classList.remove('listening'); restMood(); };
      r.start();
    } catch (err) { setStatus(reason || 'Voice input is not available.'); }
  }

  function nativeDone() {
    state.nativeActive = false;
    if (state.mode === 'idle') { el.mic.classList.remove('listening'); restMood(); }
  }

  // ───── settings ─────
  function applySettings(s) {
    if (!s) return;
    state.settings = s;
    state.voice = (s.voice && s.voice.kokoroVoice) || state.voice;
    state.speakReplies = !(s.pet && s.pet.speakReplies === false);
    state.micAllowed = !(s.permissions && s.permissions.microphone === false);
    if (window.Avatars) window.Avatars.apply(s.avatar);
    if (window.HelixTheme && s.ui) window.HelixTheme.apply(s.ui.theme);
    const name = document.querySelector('.bot-name');
    if (name) name.textContent = s.botName;
    document.title = s.botName;
    // The window's own geometry follows this in the main process; here it is only how
    // the page draws itself.
    applyHud(!!(s.ui && s.ui.hud));
    el.mic.disabled = !state.micAllowed || state.mode === 'live';
    el.live.disabled = !state.micAllowed || state.mode === 'mic';
    el.mic.title = state.micAllowed ? "Speak once: I'll type what you say and send it" : 'Microphone is off in Settings → Safety';
    el.live.title = state.micAllowed ? 'Live chat: talk back and forth, hands-free' : 'Microphone is off in Settings → Safety';
  }

  // ───── quick settings menu ─────
  // The gear opens this instead of a second window. A section's controls open in place
  // under its row (on hover, or by clicking), and every control writes the same
  // validated setting the settings window writes.
  const CLOUD_VOICES = [['', 'Off (system voice)'], ['fish', 'Fish Audio'], ['groq', 'Groq'], ['openai', 'OpenAI'], ['custom', 'Custom endpoint']];
  const THEMES = [['dark', 'Dark'], ['light', 'Light'], ['auto', 'Match Windows']];

  const settingValue = (path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), state.settings || {});
  function patchFor(path, value) {
    const keys = path.split('.');
    const out = {};
    let o = out;
    keys.forEach((k, i) => { if (i === keys.length - 1) o[k] = value; else { o[k] = {}; o = o[k]; } });
    return out;
  }

  async function saveSetting(path, value) {
    const res = await helix.settingsSet(patchFor(path, value));
    if (res && res.settings) applySettings(res.settings);
    const problems = Object.entries((res && res.errors) || {});
    if (problems.length) setStatus(`${problems[0][0]}: ${problems[0][1]}`);
    return res;
  }

  function menuField(field) {
    const row = h('label', 'menu-field');
    row.append(h('span', '', field.label));
    if (field.type === 'toggle') {
      const box = h('input');
      box.type = 'checkbox';
      box.checked = !!settingValue(field.key);
      box.addEventListener('change', () => saveSetting(field.key, box.checked));
      row.append(box);
    } else if (field.type === 'select') {
      const sel = h('select');
      for (const [value, text] of field.options) { const option = h('option', '', text); option.value = value; sel.append(option); }
      sel.value = String(settingValue(field.key) == null ? '' : settingValue(field.key));
      sel.addEventListener('change', () => saveSetting(field.key, sel.value));
      row.append(sel);
    } else {
      const input = h('input');
      input.type = 'text';
      input.value = settingValue(field.key) || '';
      input.addEventListener('change', () => saveSetting(field.key, input.value));
      row.append(input);
    }
    return row;
  }

  // Each entry is one row. `fields` opens controls under it; `action` does something
  // and closes the menu.
  const MENU = [
    { glyph: '🎨', label: 'Appearance', fields: () => [
      { type: 'select', label: 'Theme', key: 'ui.theme', options: THEMES },
      { type: 'toggle', label: 'Stay on top', key: 'ui.alwaysOnTop' },
      { type: 'toggle', label: 'Reduce motion', key: 'ui.reduceMotion' }
    ] },
    { glyph: '🎭', label: 'Companion', fields: () => [
      { type: 'toggle', label: 'Speak replies', key: 'pet.speakReplies' },
      { type: 'toggle', label: 'Mood label', key: 'pet.showMoodLabel' },
      { type: 'toggle', label: 'Wander when idle', key: 'pet.wanderIdle' }
    ] },
    { glyph: '🎤', label: 'Voice & AI', fields: () => [
      { type: 'select', label: 'Online voice', key: 'voice.cloud.provider', options: CLOUD_VOICES },
      { type: 'toggle', label: 'Use local model', key: 'useLocalLlm' },
      { type: 'text', label: 'Chat model', key: 'model' }
    ] },
    { glyph: '🧠', label: 'Memory', fields: () => [
      { type: 'toggle', label: 'Learn about me', key: 'learning.enabled' }
    ] },
    { glyph: '🛡️', label: 'Safety', fields: () => [
      { type: 'toggle', label: 'Strict mode', key: 'safety.strict' },
      { type: 'toggle', label: 'Approvals in page', key: 'safety.inPageApprovals' }
    ] },
    { glyph: '📚', label: 'Skills & playbooks', action: () => helix.desktopOpen('Skills') }
  ];

  function menuRow(section) {
    const group = h('div', 'menu-group');
    const row = h('button', 'menu-row');
    row.type = 'button';
    row.setAttribute('aria-expanded', 'false');
    row.append(h('span', 'menu-glyph', section.glyph), h('span', 'menu-label', section.label), h('span', 'menu-chev', '▸'));
    group.append(row);
    if (section.fields) {
      const panel = h('div', 'menu-panel');
      for (const field of section.fields()) panel.append(menuField(field));
      group.append(panel);
      // The panel opens on hover (CSS); clicking pins it so it also works by keyboard.
      row.addEventListener('click', () => {
        const open = !group.classList.contains('open');
        group.classList.toggle('open', open);
        row.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    } else if (section.action) {
      row.addEventListener('click', () => { closeMenu(); section.action(); });
    }
    return group;
  }

  function buildMenu() {
    const col = $('menuCol');
    col.textContent = '';
    for (const section of MENU) col.append(menuRow(section));

    // HUD is a switch, not a section: one click and the window changes shape.
    const inHud = document.body.classList.contains('hud');
    const group = h('div', 'menu-group hud-row');
    const row = h('button', 'menu-row');
    row.type = 'button';
    row.append(h('span', 'menu-glyph', '🖥'), h('span', 'menu-label', inHud ? 'Leave HUD' : 'Switch to HUD'), h('span', 'menu-chev', '⇱'));
    row.addEventListener('click', async () => { closeMenu(); await helix.hudMode(!document.body.classList.contains('hud')); });
    group.append(row);
    col.append(group);
  }

  function closeMenu() {
    $('settingsMenu').hidden = true;
    $('menuScrim').hidden = true;
  }

  async function openMenu() {
    const box = $('settingsMenu');
    if (!box.hidden) { closeMenu(); return; }
    try { const res = await helix.settingsGet(); if (res && res.settings) applySettings(res.settings); } catch (err) { /* render from what we have */ }
    buildMenu();
    box.hidden = false;
    $('menuScrim').hidden = false;
    const first = box.querySelector('.menu-row');
    if (first) first.focus();
  }

  // ───── HUD ─────
  // The main process sizes the window; the page only swaps its own layout, so the two
  // cannot disagree about whether it is a HUD.
  function applyHud(on) {
    const hud = !!on;
    document.body.classList.toggle('hud', hud);
    $('hudBadge').hidden = !hud;
    $('btnHudExit').hidden = !hud;
  }

  // ───── start ─────
  async function init() {
    setTimeout(() => sfx('happy'), 300);
    setMood('happy');

    el.send.addEventListener('click', () => { sfx('pop'); sendText(el.input.value); });
    el.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { sfx('pop'); sendText(el.input.value); } });
    el.stop.addEventListener('click', stopEverything);
    el.container.addEventListener('scroll', () => { const jump = $('btnJump'); if (jump) jump.hidden = atBottom(); });
    $('btnJump').addEventListener('click', () => { scrollDown(true); el.input.focus(); });
    $('btnAttach').addEventListener('click', attachFile);
    $('btnFind').addEventListener('click', toggleFind);
    $('btnFindClose').addEventListener('click', closeFind);
    $('findInput').addEventListener('input', () => filterMessages($('findInput').value));
    $('findInput').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeFind(); });
    $('btnHistory').addEventListener('click', toggleHistory);
    $('btnHistoryClose').addEventListener('click', closeHistory);
    el.mic.addEventListener('click', micOnce);
    el.live.addEventListener('click', toggleLive);
    el.liveEnd.addEventListener('click', () => endVoice('Live chat ended.'));
    $('btnDesktop').addEventListener('click', () => helix.desktopOpen());
    $('btnSettings').addEventListener('click', () => { sfx('pop'); openMenu(); });
    $('menuClose').addEventListener('click', closeMenu);
    $('menuScrim').addEventListener('click', closeMenu);
    $('menuAll').addEventListener('click', () => { closeMenu(); helix.settingsOpen(); });
    $('btnHudExit').addEventListener('click', () => helix.hudMode(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('settingsMenu').hidden) closeMenu(); });
    if (helix.onHudState) helix.onHudState(applyHud);
    $('btnNew').addEventListener('click', async () => { if (state.running) return setStatus('Press Stop first.'); await helix.chatNew(); setStatus('New conversation.'); });
    $('btnMinimize').addEventListener('click', () => { sfx('pop'); helix.windowClose(); });
    $('btnClose').addEventListener('click', () => { sfx('sleepy'); helix.windowClose(); });
    el.avatar.addEventListener('click', () => {
      sfx('pop');
      if (helix.petWiggle) helix.petWiggle();
      el.avatar.style.animation = 'none'; void el.avatar.offsetHeight; el.avatar.style.animation = 'wiggle 0.5s ease';
      setMood('excited');
      if (state.speakReplies) speaker.say(cleanForSpeech(GIGGLES[Math.floor(Math.random() * GIGGLES.length)]));
    });
    el.chips.addEventListener('click', (e) => { const chip = e.target.closest('.chip'); if (chip && chip.dataset.cmd) { sfx('pop'); sendText(chip.dataset.cmd); } });

    helix.onChatEvent(onChatEvent);
    helix.onAgentProgress(onProgress);
    helix.onVoiceLive(onVoiceLive);
    helix.onSettingsChanged(applySettings);
    if (helix.onToggleVoice) helix.onToggleVoice(() => micOnce());
    if (helix.onVoiceResult) helix.onVoiceResult((text) => { if (text && text.trim()) { nativeDone(); el.input.value = text.trim(); sendText(text); } });
    if (helix.onVoiceStatus) helix.onVoiceStatus((status) => {
      if (status === 'listening' || status === 'wake_detected') { el.mic.classList.add('listening'); setMood('listening'); sfx('wake'); setStatus(status === 'wake_detected' ? 'Hi! I heard you. Tell me what to do ✨' : 'Listening… 🎤'); }
      else if (status === 'wake_listening') setStatus("Wake word is on: say 'Hey Helix' or tap the mic.");
      else if (status === 'silence') { nativeDone(); setStatus("Didn't hear anything. Tap the mic again."); }
      else if (status === 'ended' || status === 'error') nativeDone();
    });
    if (helix.onRoutineFired) helix.onRoutineFired((routine) => {
      const msg = `⏰ Reminder! ${routine.task || routine.label}`;
      setMood('excited'); sfx('excited'); setStatus('Reminder fired! ⏰');
      if (state.speakReplies) speaker.say(cleanForSpeech(msg));
    });

    try {
      const [settings, chat] = await Promise.all([helix.settingsGet(), helix.chatState()]);
      applySettings(settings && settings.settings);
      if (chat.messages.length) renderAll(chat.messages);
      else {
        const greeting = (settings && settings.settings && settings.settings.botName) ? `Hi! I'm ${settings.settings.botName}. Ask me anything, tap the mic to speak once, or press Live to talk back and forth.` : "Hi! I'm Helix.";
        el.messages.append(messageNode({ id: 'greeting', role: 'assistant', text: greeting }));
      }
      state.steps = (chat.steps || []).map((s) => ({ key: s.id, tool: s.tool, detail: s.detail, status: s.status, output: s.output, ms: s.ms }));
      state.streaming = chat.streaming || '';
      setRunning(!!chat.running, chat.running && chat.running.origin);
    } catch (err) {
      setStatus(`Could not load the conversation: ${err.message}`);
    }
  }

  init();
})();
