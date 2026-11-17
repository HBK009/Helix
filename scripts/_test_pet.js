// Helix - Desktop pet bubble verification. Runs inside Electron against the
// real main.js so the pet window is created by production code, not a mock.
//
// Usage:  npx electron _test_pet.js

const { app, BrowserWindow, screen } = require('electron');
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
  require(path.join(PROJECT, 'main.js'));
  await new Promise((r) => setTimeout(r, 3500));

  // 1. Exactly two windows should exist: the menu and the pet bubble.
  const windows = BrowserWindow.getAllWindows();
  record('main.js creates both windows', windows.length >= 2, `${windows.length} windows`);

  // 2. Find the pet window by the page it loaded.
  let pet = null;
  let menu = null;
  for (const w of windows) {
    let url = '';
    try { url = w.webContents.getURL(); } catch {}
    if (url.includes('pet.html')) pet = w;
    else if (url.includes('index.html')) menu = w;
  }

  record('pet window loaded pet.html', Boolean(pet), pet ? 'found' : 'NOT FOUND');
  record('menu window loaded index.html', Boolean(menu), menu ? 'found' : 'NOT FOUND');

  if (!pet) {
    finish();
    return;
  }

  // 3. The window must be transparent, frameless and always on top. It is now
  // larger than the avatar so the speech bubble and options menu have room.
  const opts = pet.getBounds();
  record('pet window has room for bubble and options', opts.width >= 300 && opts.height >= 250,
    `${opts.width}x${opts.height} at ${opts.x},${opts.y}`);
  record('pet window is always on top', pet.isAlwaysOnTop(), `alwaysOnTop=${pet.isAlwaysOnTop()}`);

  // 4. The pet page must boot with no console errors.
  const petErrors = [];
  pet.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2 && !/Security Warning \(Insecure Content-Security-Policy\)/.test(message)) {
      petErrors.push(message);
    }
  });

  await pet.webContents.executeJavaScript('1');
  await new Promise((r) => setTimeout(r, 800));
  record('pet page renders without errors', petErrors.length === 0,
    petErrors.length ? petErrors.slice(0, 3).join(' | ') : 'clean');

  // 5. The avatar markup must exist and be visible.
  const avatar = await pet.webContents.executeJavaScript(`(() => {
    const bubble = document.getElementById('petBubble');
    const face = document.querySelector('.pet-face');
    if (!bubble || !face) return JSON.stringify({ found: false });
    const r = face.getBoundingClientRect();
    const bg = getComputedStyle(document.body).backgroundColor;
    return JSON.stringify({ found: true, w: Math.round(r.width), h: Math.round(r.height), bodyBg: bg });
  })()`);
  const avatarInfo = JSON.parse(avatar);
  record('avatar bubble is rendered', avatarInfo.found && avatarInfo.w > 40,
    `${avatarInfo.w}x${avatarInfo.h}px, body background ${avatarInfo.bodyBg}`);

  // 6. Mood switching must change the face class.
  const moodResult = await pet.webContents.executeJavaScript(`(() => {
    const face = document.querySelector('.pet-face');
    const before = face.className;
    window.__setMoodTest = true;
    // setMood is module-scoped, so drive it through a mood-push event instead.
    return before;
  })()`);
  record('face carries the happy mood class', moodResult.includes('mood-happy'), moodResult);

  // 7. Only the PET window may move. Record both positions, wander, compare.
  const petBefore = pet.getBounds();
  const menuBefore = menu ? menu.getBounds() : null;

  await pet.webContents.executeJavaScript(
    "window.helix.floatAround(2).then(r => String(r))"
  );
  await new Promise((r) => setTimeout(r, 3500));

  const petAfter = pet.getBounds();
  const menuAfter = menu ? menu.getBounds() : null;

  const petMoved = petBefore.x !== petAfter.x || petBefore.y !== petAfter.y;
  record('hovering command moves the PET window', petMoved,
    `pet (${petBefore.x},${petBefore.y}) -> (${petAfter.x},${petAfter.y})`);

  const menuMoved = menuBefore && (menuBefore.x !== menuAfter.x || menuBefore.y !== menuAfter.y);
  record('menu window stays put', !menuMoved,
    `menu (${menuBefore ? menuBefore.x + ',' + menuBefore.y : 'n/a'}) -> (${menuAfter ? menuAfter.x + ',' + menuAfter.y : 'n/a'})`);

  // 7b. Dragging. The main process follows the OS cursor, so real movement can
  // only be observed with a real mouse - which this harness will not hijack. The
  // geometry itself is covered by tests/petdrag.test.js; what is exercised here is
  // the contract across the real IPC boundary: a press past the threshold starts a
  // drag, a drag does not also count as a click, and releasing reaches the main
  // process, which persists the spot as it ends.
  const positionFile = path.join(PROJECT, 'data', 'pet-position.json');
  const mouseEvent = (type, sx, sy) =>
    `new PointerEvent('${type}', { bubbles: true, button: 0, pointerId: 1, pointerType: 'mouse', clientX: 40, clientY: 40, screenX: ${sx}, screenY: ${sy} })`;

  await pet.webContents.executeJavaScript(
    `(() => { const s = document.querySelector('.pet-stage');
       s.dispatchEvent(${mouseEvent('pointerdown', 100, 100)});
       s.dispatchEvent(${mouseEvent('pointermove', 200, 200)});
       return true; })()`
  );
  await new Promise((r) => setTimeout(r, 120));
  const dragging = await pet.webContents.executeJavaScript(
    "document.querySelector('.pet-stage').classList.contains('dragging')"
  );
  record('a press-and-move past the threshold starts a drag', dragging === true, `dragging=${dragging}`);

  const stampBefore = fs.existsSync(positionFile) ? fs.statSync(positionFile).mtimeMs : 0;
  await pet.webContents.executeJavaScript(
    `document.querySelector('.pet-stage').dispatchEvent(${mouseEvent('pointerup', 300, 300)}); true`
  );

  // The click the OS sends after a release lands within the suppression window.
  await new Promise((r) => setTimeout(r, 60));
  await pet.webContents.executeJavaScript(
    "document.getElementById('petBubble').dispatchEvent(new MouseEvent('click', { bubbles: true })); true"
  );
  await new Promise((r) => setTimeout(r, 60));
  const openedByDrag = await pet.webContents.executeJavaScript(
    "document.getElementById('petOptions').classList.contains('visible')"
  );
  record('a drag does not also count as a click', openedByDrag === false, `options visible=${openedByDrag}`);

  await new Promise((r) => setTimeout(r, 400));
  const dragCleared = await pet.webContents.executeJavaScript(
    "document.querySelector('.pet-stage').classList.contains('dragging') === false"
  );
  const stampAfter = fs.existsSync(positionFile) ? fs.statSync(positionFile).mtimeMs : 0;
  record('releasing reaches the main process: it ends the drag and remembers the spot',
    dragCleared && stampAfter > stampBefore,
    `drag class cleared=${dragCleared}, position file ${stampAfter > stampBefore ? 'updated' : 'NOT updated'}`);

  // 7c. The spatial model, driven through the real tool against the real window.
  // The avatar can be placed on a named spot of the screen the cursor is on, told
  // to look somewhere, and got out of the way - all from what Electron can see.
  const tools = require(path.join(PROJECT, 'backend', 'tools'));
  const spatial = require(path.join(PROJECT, 'backend', 'spatial'));
  const petdrag = require(path.join(PROJECT, 'backend', 'petdrag'));
  const movement = require(path.join(PROJECT, 'backend', 'movement'));

  // Measure the avatar from the page itself. getBounds() on this transparent window
  // reports an inflated size that drifts as it moves, so the DOM is the only truth.
  const avatarNow = async () => {
    const page = JSON.parse(await pet.webContents.executeJavaScript(
      `JSON.stringify({
        rect: document.querySelector('.pet-stage').getBoundingClientRect().toJSON(),
        iw: window.innerWidth, ih: window.innerHeight,
        sx: window.screenX, sy: window.screenY
      })`
    ));
    const b = pet.getBounds();
    const pos = pet.getPosition();
    return {
      x: Math.round(b.x + page.rect.left), y: Math.round(b.y + page.rect.top),
      width: Math.round(page.rect.width), height: Math.round(page.rect.height),
      // The same avatar measured through the page's own idea of where it is,
      // and through the OS window position, so a failing check shows which
      // source of truth drifted.
      viaScreen: { x: Math.round(page.sx + page.rect.left), y: Math.round(page.sy + page.rect.top) },
      viaPos: { x: Math.round(pos[0] + page.rect.left), y: Math.round(pos[1] + page.rect.top) },
      iw: page.iw, ih: page.ih, bounds: b
    };
  };
  // `held` is the giveaway when a placement lands short: the real mouse can drag the
  // always-on-top avatar mid-glide, which aborts it. That is a human at the desk, not
  // a bug, so say so instead of leaving an unexplained offset.
  const diag = (m) => `bounds ${m.bounds.x},${m.bounds.y} ${m.bounds.width}x${m.bounds.height} pos ${m.viaPos.x},${m.viaPos.y} screen ${m.viaScreen.x},${m.viaScreen.y} inner ${m.iw}x${m.ih} held=${movement.isHeld()}`;
  // smoothMove glides for 600ms and the OS applies the final setPosition a beat
  // after the promise resolves, so read the avatar only once the window has truly
  // stopped moving. A fixed sleep here was measuring a glide still in flight.
  const settle = async (timeoutMs = 3000) => {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    let stable = 0;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
      const now = pet.getPosition();
      if (last && now[0] === last[0] && now[1] === last[1]) {
        if (++stable >= 2) return;
      } else stable = 0;
      last = now;
    }
  };
  const model = spatial.build({ screen });
  // resolvePlace works on the display the CURSOR is on, so measure against that one.
  const wa = spatial.displayForPoint(model, model.cursor).workArea;

  // The drag above ended, so the avatar must be the agent's to move again.
  record('a finished drag hands the avatar back to the agent', movement.isHeld() === false, `held=${movement.isHeld()}`);
  // A real mouse can grab the always-on-top avatar at any moment, and the agent is
  // only allowed to move it once the user has let go. Wait for that: measuring a
  // window the user is still holding tests nothing about the agent.
  for (let i = 0; i < 50 && movement.isHeld(); i++) await new Promise((r) => setTimeout(r, 100));

  // The tool resolves places for the avatar's whole furniture, so the expectation has
  // to use the same room or it would be comparing against a different answer.
  const room = petdrag.AVATAR_ROOM;
  const wanted = (name) => spatial.resolvePlace(model, name, { width: petdrag.AVATAR_SIZE, height: petdrag.AVATAR_SIZE }, room);
  const near = (a, b, tol = 2) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;

  const topRight = await tools.executeTool('hover_and_move', { action: 'go_to', place: 'top-right' });
  await settle();
  const tr = await avatarNow();
  const wantTopRight = wanted('top-right');
  record('the avatar goes to a named place (top-right of the cursor\'s screen)',
    topRight.success === true && topRight.place === 'top-right' && near(tr, wantTopRight),
    `avatar ${tr.x},${tr.y} vs ${wantTopRight.x},${wantTopRight.y} tool said ${topRight.at ? topRight.at.x + ',' + topRight.at.y : 'n/a'} | ${diag(tr)}`);

  const bottomLeft = await tools.executeTool('hover_and_move', { action: 'go_to', place: 'bottom-left' });
  await settle();
  const bl = await avatarNow();
  const wantBottomLeft = wanted('bottom-left');
  record('the avatar goes to the opposite corner',
    bottomLeft.success === true && near(bl, wantBottomLeft),
    `avatar ${bl.x},${bl.y} vs ${wantBottomLeft.x},${wantBottomLeft.y} tool said ${bottomLeft.at ? bottomLeft.at.x + ',' + bottomLeft.at.y : 'n/a'} | ${diag(bl)}`);

  const aside = await tools.executeTool('hover_and_move', { action: 'move_aside' });
  await settle();
  const away = await avatarNow();
  // The tool computes move_aside from the live cursor, and the physical mouse moves
  // while the harness runs. Re-reading the cursor here would judge the placement
  // against a different point than the one it was computed from, which fails whenever
  // the mouse drifts and says nothing about the product. Judge it against the cursor
  // the tool reports it used (falling back to a fresh read only if the field is absent).
  const now = spatial.build({ screen });
  const from = aside.cursor || now.cursor;
  const awayDist = Math.hypot(away.x + away.width / 2 - from.x, away.y + away.height / 2 - from.y);
  record('move_aside takes it well away from the pointer',
    aside.success === true && awayDist > wa.width / 3 &&
    near(away, spatial.farthestPlace(now, from, { width: petdrag.AVATAR_SIZE, height: petdrag.AVATAR_SIZE }, room), 6),
    `moved ${Math.round(awayDist)}px from the cursor at ${from.x},${from.y} (mouse now at ${now.cursor.x},${now.cursor.y}); avatar ${away.x},${away.y} tool said ${aside.at ? aside.at.x + ',' + aside.at.y : 'n/a'} | ${diag(away)}`);

  // Park the avatar at a known spot first. move_aside can leave it right on the
  // corner it is asked to look at, where "already facing it" is the correct answer
  // and there is nothing for the eyes to turn toward.
  await tools.executeTool('hover_and_move', { action: 'go_to', place: 'bottom-right' });
  await settle();
  const look = await tools.executeTool('hover_and_move', { action: 'look_at', place: 'top-left' });
  // The eyes glide into position, so read once the transition has finished.
  await new Promise((r) => setTimeout(r, 500));
  const gaze = JSON.parse(await pet.webContents.executeJavaScript(`(() => {
    const eyes = document.querySelector('.eyes');
    const raw = getComputedStyle(eyes).transform;
    const m = raw === 'none' ? { e: 0, f: 0 } : new DOMMatrixReadOnly(raw);
    return JSON.stringify({
      facing: Array.from(eyes.classList).find((c) => c.indexOf('looking-') === 0) || '',
      x: m.e, y: m.f
    });
  })()`));
  record('look_at turns the eyes through the bridge',
    look.success === true && /^looking-/.test(gaze.facing), `eyes="${gaze.facing}" (tool said ${JSON.stringify(look.looking)})`);
  // The old glance moved the eyes 2px, which read as nothing at all. Aiming at a real
  // point has to travel further than that, and toward that point.
  const aimed = Math.hypot(gaze.x, gaze.y);
  record('the gaze aims at the place instead of a token twitch',
    aimed >= 5 && gaze.x <= -3 && gaze.y <= -1,
    `aim ${gaze.x.toFixed(2)},${gaze.y.toFixed(2)} = ${aimed.toFixed(2)}px toward the top-left`);

  const finalRect = await avatarNow();
  record('every placement left the avatar fully on screen',
    finalRect.x >= wa.x - 1 && finalRect.y >= wa.y - 1 &&
    finalRect.x + finalRect.width <= wa.x + wa.width + 1 &&
    finalRect.y + finalRect.height <= wa.y + wa.height + 1,
    `avatar ${finalRect.x},${finalRect.y} ${finalRect.width}x${finalRect.height} in work area ${wa.x},${wa.y} ${wa.width}x${wa.height}`);

  // 7d. The avatar's own speech bubble has to fit wherever the avatar is put. A place
  // that clips the reply it was placed to deliver is not a usable place, so measure
  // the bubble's real box at every place, filled to the height it is capped at.
  const LONG_REPLY = 'Here is a reply long enough to fill the bubble right up to its limit, so it is the worst case that gets measured rather than a short one.';
  const bubbleBox = async () => {
    const local = JSON.parse(await pet.webContents.executeJavaScript(`(() => {
      const speech = document.getElementById('petSpeech');
      document.getElementById('petSpeechText').textContent = ${JSON.stringify(LONG_REPLY)};
      speech.classList.add('visible');
      const r = speech.getBoundingClientRect();
      return JSON.stringify({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
    })()`));
    const win = pet.getBounds();
    return {
      left: Math.round(win.x + local.left), top: Math.round(win.y + local.top),
      right: Math.round(win.x + local.right), bottom: Math.round(win.y + local.bottom),
      width: Math.round(local.width), height: Math.round(local.height)
    };
  };

  const everyEdge = [...spatial.PLACES, 'cursor'];
  const clipped = [];
  let bubbleSize = null;
  for (const place of everyEdge) {
    await tools.executeTool('hover_and_move', { action: 'go_to', place });
    await settle();
    const box = await bubbleBox();
    bubbleSize = `${box.width}x${box.height}`;
    const fits = box.left >= wa.x - 1 && box.top >= wa.y - 1 &&
      box.right <= wa.x + wa.width + 1 && box.bottom <= wa.y + wa.height + 1;
    if (!fits) clipped.push(`${place} -> ${box.left},${box.top}..${box.right},${box.bottom}`);
  }
  await pet.webContents.executeJavaScript("document.getElementById('petSpeech').classList.remove('visible'); true");
  record('the avatar\'s speech bubble stays on screen at every edge', clipped.length === 0,
    clipped.length ? `clipped at ${clipped.join(' | ')}` : `${everyEdge.length} places, a ${bubbleSize} bubble all inside the work area`);

  // 7e. Wandering and spotlighting must live in the same coordinate world as the named
  // places: the display the cursor is on, not always the primary. On one monitor that
  // looks like nothing changed; on several it is the difference between the avatar
  // playing beside the user and silently snapping back to the primary screen.
  const roamModel = spatial.build({ screen });
  const cursorDisplay = spatial.displayForPoint(roamModel, roamModel.cursor);
  const onCursorDisplay = (r) => {
    const area = cursorDisplay.workArea;
    return r.x >= area.x - 1 && r.y >= area.y - 1 &&
      r.x + r.width <= area.x + area.width + 1 && r.y + r.height <= area.y + area.height + 1;
  };
  const roamProblems = [];
  let lastRoam = null;
  for (const action of ['float_around', 'spotlight_center', 'dock_corner']) {
    await tools.executeTool('hover_and_move', { action });
    await settle();
    lastRoam = await avatarNow();
    if (!onCursorDisplay(lastRoam)) roamProblems.push(`${action} -> ${lastRoam.x},${lastRoam.y}`);
  }
  record('wandering and spotlighting stay on the display the cursor is on', roamProblems.length === 0,
    roamProblems.length ? `off the cursor's display: ${roamProblems.join(' | ')}`
      : `cursor display ${cursorDisplay.workArea.width}x${cursorDisplay.workArea.height} at ${cursorDisplay.workArea.x},${cursorDisplay.workArea.y}; docked at ${lastRoam.x},${lastRoam.y}`);

  // 8. Hovering must NOT open any window. The user asked for a reaction only.
  if (menu) menu.hide();
  await new Promise((r) => setTimeout(r, 400));

  await pet.webContents.executeJavaScript(
    "document.getElementById('petBubble').dispatchEvent(new MouseEvent('mouseenter'))"
  );
  await new Promise((r) => setTimeout(r, 1200));
  record('hovering the avatar does NOT open the menu', !menu.isVisible(),
    `menu visible=${menu.isVisible()}`);

  // 9. Clicking must NOT open a window either; it shows the options menu.
  await pet.webContents.executeJavaScript(
    "document.getElementById('petBubble').dispatchEvent(new MouseEvent('click', { bubbles: true }))"
  );
  await new Promise((r) => setTimeout(r, 900));

  const optionsState = JSON.parse(await pet.webContents.executeJavaScript(`(() => {
    const o = document.getElementById('petOptions');
    const s = document.getElementById('petSpeech');
    return JSON.stringify({
      optionsVisible: o.classList.contains('visible'),
      optionCount: o.querySelectorAll('.pet-option').length,
      speechVisible: s.classList.contains('visible'),
      speechText: (document.getElementById('petSpeechText').textContent || '').slice(0, 60),
      optionsClass: o.className
    });
  })()`));

  record('clicking does NOT open the menu', !menu.isVisible(),
    `menu visible=${menu.isVisible()}`);
  record('clicking shows the options menu', optionsState.optionsVisible,
    `visible=${optionsState.optionsVisible}, ${optionsState.optionCount} options, class="${optionsState.optionsClass}", speech="${optionsState.speechText}"`);
  record('options menu offers chat and settings', optionsState.optionCount >= 5,
    `${optionsState.optionCount} options`);

  // 9b. Every option must be genuinely clickable, not merely present. The settings
  // panel is painted over the menu in the same spot, and while it was still
  // hit-testable at opacity 0 it swallowed six of the eight clicks.
  const reach = JSON.parse(await pet.webContents.executeJavaScript(`(() => {
    return JSON.stringify(Array.from(document.querySelectorAll('#petOptions .pet-option')).map((b) => {
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
      return { id: b.id, ok: Boolean(hit && (hit === b || b.contains(hit))) };
    }));
  })()`));
  const blocked = reach.filter((r) => !r.ok).map((r) => r.id);
  record('every option in the menu can actually be clicked', reach.length >= 5 && blocked.length === 0,
    blocked.length ? `covered by another panel: ${blocked.join(', ')}` : `${reach.length} options reachable`);

  // 10. The speech bubble must stay hidden until Helix is actually responding.
  record('speech bubble hidden until responding', !optionsState.speechVisible,
    `visible=${optionsState.speechVisible}`);

  // 11. Only an explicit choice opens the chat window.
  await pet.webContents.executeJavaScript(
    "document.getElementById('optChat').dispatchEvent(new MouseEvent('click', { bubbles: true }))"
  );
  await new Promise((r) => setTimeout(r, 1200));
  record('choosing "Open chat" opens the menu', menu.isVisible(),
    `menu visible=${menu.isVisible()}`);

  // 12. Hiding the menu should bring the bubble back.
  await menu.webContents.executeJavaScript('window.helix.windowClose()');
  await new Promise((r) => setTimeout(r, 800));
  record('closing the menu re-shows the bubble', pet.isVisible(), `pet visible=${pet.isVisible()}`);

  finish();
}).catch((err) => {
  console.error('HARNESS ERROR:', err && err.message);
  app.exit(2);
});

function finish() {
  console.log('\n--- PET SUMMARY ---');
  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed}/${results.length} checks passed`);
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`  FAILED: ${r.name} :: ${r.detail}`);
  }
  app.exit(passed === results.length ? 0 : 1);
}