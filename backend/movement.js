// Helix - Desktop Movement & Hover Engine
// Allows Helix to float, wander, and move smoothly across the Windows desktop!

const { screen } = require('electron');
const spatial = require('./spatial');
// The avatar travels with a speech bubble above and to its left, so wherever it lands
// has to leave that room. This is the same AVATAR_ROOM the placement tools use, so a
// wander and a `go_to` agree about how much of a display the avatar actually needs.
const petdrag = require('./petdrag');

// How far a wander stays off a display's edge, and how far a dock sits from it.
const WANDER_MARGIN = 40;
const SPOTLIGHT_MARGIN = 30;

let currentAnimation = null;
let currentResolve = null;
let aborted = false;
// The user is dragging the avatar. While held, nothing else may move the window:
// a drag always outranks anything the agent asked for.
let held = false;

function easeInOutQuad(t) {
  return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
}

// On Windows a transparent frameless window grows a pixel or two every time it is
// moved with a bare setPosition. A single glide is hundreds of steps, so an idle
// wander inflates the window from 340px to over 540px - and because the avatar is
// pinned to the window's bottom-right corner, it then lands nowhere near where the
// geometry says. setBounds re-states the size and holds it. The size is captured
// ONCE per window: re-reading a size that has already grown would just feed the
// growth back in, which drifts exactly as fast as setPosition does.
const pinnedSizes = new WeakMap();

function pinnedSize(win) {
  let size = pinnedSizes.get(win);
  if (!size) {
    const bounds = win.getBounds();
    size = { width: bounds.width, height: bounds.height };
    pinnedSizes.set(win, size);
  }
  return size;
}

/**
 * Put `win` at (x, y) without letting it change size. Every move in this module
 * goes through here, so the window's size is only ever read once.
 */
function place(win, x, y) {
  if (!win || win.isDestroyed()) return;
  const size = pinnedSize(win);
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: size.width, height: size.height });
}

/**
 * Change a window's size on purpose - the companion growing into the humanoid body,
 * or shrinking back to the pet face. The pinned size above exists so that MOVING never
 * changes the size; this is the one place the size is meant to change, so the pin is
 * replaced here and every later move keeps the new one. Without this, the next
 * `place()` would put the old size straight back, and the window would only ever grow.
 */
function resize(win, width, height) {
  if (!win || win.isDestroyed()) return;
  const box = { x: 0, y: 0, width: Math.round(width), height: Math.round(height) };
  pinnedSizes.set(win, { width: box.width, height: box.height });
  win.setBounds({ ...win.getBounds(), width: box.width, height: box.height });
}

/**
 * End the glide in flight, resolving its promise whether it finished or was
 * aborted. Resolving on abort matters: a promise left pending forever would hang
 * every `await` above it, including floatAround's loop.
 */
function settleGlide() {
  if (currentAnimation) {
    clearInterval(currentAnimation);
    currentAnimation = null;
  }
  if (currentResolve) {
    const done = currentResolve;
    currentResolve = null;
    done();
  }
}

/**
 * Smoothly glide window to (targetX, targetY)
 */
function smoothMove(win, targetX, targetY, duration = 600) {
  return new Promise((resolve) => {
    if (held || !win || win.isDestroyed()) return resolve();

    settleGlide();          // a newer glide supersedes the one in flight
    aborted = false;
    currentResolve = resolve;

    const [startX, startY] = win.getPosition();
    const startTime = Date.now();

    currentAnimation = setInterval(() => {
      if (aborted || !win || win.isDestroyed()) return settleGlide();

      const elapsed = Date.now() - startTime;
      const progress = Math.min(1, elapsed / duration);
      const ease = easeInOutQuad(progress);

      const currentX = Math.round(startX + (targetX - startX) * ease);
      const currentY = Math.round(startY + (targetY - startY) * ease);

      place(win, currentX, currentY);

      if (progress >= 1) settleGlide();
    }, 16); // ~60fps
  });
}

/**
 * Make Helix playfully wander / hover around the desktop!
 */
async function floatAround(win, steps = 3) {
  if (held || !win || win.isDestroyed()) return;

  // Wander the display the cursor is on, in that display's own coordinates. On one
  // monitor this is the same screen the avatar always used; on several it stops
  // yanking the avatar back to the primary every time it decides to play.
  const area = spatial.cursorWorkArea(spatial.build({ screen }));
  if (!area) return;
  // The size the mover will actually apply (see place()) rather than getSize(), which
  // reports an inflated box for a transparent frameless window and drifts as it moves.
  const size = pinnedSize(win);
  const bounds = spatial.wanderBounds(area, size, WANDER_MARGIN, petdrag.AVATAR_ROOM);
  const between = (axis) =>
    Math.floor(Math.random() * (bounds[axis].max - bounds[axis].min + 1)) + bounds[axis].min;

  for (let i = 0; i < steps; i++) {
    // Abort between steps too: a drag (or another move) must not be fought by a
    // wander that was already in flight when the user grabbed the avatar.
    if (aborted || held || !win || win.isDestroyed()) break;

    // Pick a playful random spot
    await smoothMove(win, between('x'), between('y'), 900);
    // Pause briefly to "look around"
    await new Promise(r => setTimeout(r, 600));
  }
}

/**
 * Move to a prominent spot to "show what it wants to show"
 */
async function moveToSpotlight(win, position = 'center') {
  if (!win || win.isDestroyed()) return;

  // "Center" and "dock" are read against the screen the pointer is on, in that
  // screen's coordinates, so spotlighting the avatar puts it beside whatever the user
  // is working in rather than on the primary whether or not they are looking at it.
  const area = spatial.cursorWorkArea(spatial.build({ screen }));
  if (!area) return;
  const target = spatial.spotlightPoint(area, position, pinnedSize(win), SPOTLIGHT_MARGIN, petdrag.AVATAR_ROOM);

  await smoothMove(win, target.x, target.y, 700);
}

/**
 * Cute happy wiggle animation on desktop
 */
async function petWiggle(win) {
  if (held || !win || win.isDestroyed()) return;
  // A fresh animation of its own, so it clears a previous abort rather than
  // being refused because the user moved the avatar a moment ago.
  aborted = false;
  const [origX, origY] = win.getPosition();

  const offsets = [-15, 15, -10, 10, -5, 5, 0];
  for (const dx of offsets) {
    if (aborted || held || !win || win.isDestroyed()) break;
    place(win, origX + dx, origY);
    await new Promise(r => setTimeout(r, 45));
  }
}

/** Stop whatever is moving the window, e.g. because the user grabbed the avatar. */
function cancel() {
  aborted = true;
  settleGlide();
}

/** The user has taken the avatar. Nothing else may move it until release(). */
function hold() {
  held = true;
  cancel();
}

function release() {
  held = false;
}

function isHeld() {
  return held;
}

module.exports = {
  cancel,
  hold,
  release,
  isHeld,
  place,
  resize,
  smoothMove,
  floatAround,
  moveToSpotlight,
  petWiggle
};
