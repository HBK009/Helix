// Helix - the avatar's spatial model of the desktop.
//
// What Electron can see without a native helper is exactly two things: the
// displays (and their work areas) and the cursor. It cannot see another
// application's window - no Electron API exposes that geometry - so `active` is
// reported as null rather than guessed, and "get out of the way" therefore means
// "get out of the way of the CURSOR". Adding a native helper later only has to
// fill `active` in `build()`; nothing below depends on it.
//
// Everything here is pure maths over a plain model object, so it runs (and is
// tested) under plain Node with no Electron at all.

// Named regions of a display's work area, plus 'cursor' (the pointer).
const PLACES = [
  'center', 'top', 'bottom', 'left', 'right',
  'top-left', 'top-right', 'bottom-left', 'bottom-right'
];
const EDGE_MARGIN = 12;   // placement reads as deliberate rather than clipped
const CURSOR_GAP = 24;    // keep the avatar clear of whatever the pointer is on
const LOOK_DEAD_ZONE = 8; // closer than this and there is nothing to turn toward

// The avatar is not alone in its window: a speech bubble sits above it and the
// options menu to its left (see pet.css, and AVATAR_ROOM in backend/petdrag.js).
// `room` is how much of that furniture must still fit on screen, so a place is only
// used if the avatar's own bubble stays visible there. Zero means "the avatar alone".
const NO_ROOM = { above: 0, left: 0 };

function clamp(value, min, max) {
  // A work area smaller than the avatar must still give a usable position.
  if (min > max) return Math.round((min + max) / 2);
  return Math.round(Math.min(Math.max(value, min), max));
}

/** Keep an avatar-sized box inside `area`. */
function clampBox(pos, size, area) {
  return {
    x: clamp(pos.x, area.x, area.x + area.width - size.width),
    y: clamp(pos.y, area.y, area.y + area.height - size.height)
  };
}

/**
 * The part of `workArea` the avatar may use while its furniture keeps its room.
 * Placing against this instead of the raw edge is what stops a bubble that sits above
 * the avatar from being pushed off the top of the screen at a "top" place.
 */
function usableArea(workArea, room = NO_ROOM) {
  const above = Math.max(0, room.above || 0);
  const left = Math.max(0, room.left || 0);
  return {
    x: workArea.x + left,
    y: workArea.y + above,
    width: workArea.width - left,
    height: workArea.height - above
  };
}

/** The avatar's top-left for a named region of `workArea`. */
function regionPoint(workArea, region, size, margin = EDGE_MARGIN, room = NO_ROOM) {
  const { x, y, width, height } = usableArea(workArea, room);
  const midX = Math.round(x + (width - size.width) / 2);
  const midY = Math.round(y + (height - size.height) / 2);
  const left = x + margin;
  const right = x + width - size.width - margin;
  const top = y + margin;
  const bottom = y + height - size.height - margin;
  const area = { x, y, width, height };
  const pick = (px, py) => clampBox({ x: px, y: py }, size, area);
  switch (region) {
    case 'top-left': return pick(left, top);
    case 'top': return pick(midX, top);
    case 'top-right': return pick(right, top);
    case 'left': return pick(left, midY);
    case 'right': return pick(right, midY);
    case 'bottom-left': return pick(left, bottom);
    case 'bottom': return pick(midX, bottom);
    case 'bottom-right': return pick(right, bottom);
    default: return pick(midX, midY);
  }
}

/**
 * Place the avatar next to `point`, on whichever side of it has the most room, so
 * it comes to the pointer without covering what the pointer is on.
 */
function besidePoint(point, workArea, size, gap = CURSOR_GAP, room = NO_ROOM) {
  const space = {
    left: point.x - workArea.x,
    right: workArea.x + workArea.width - point.x,
    top: point.y - workArea.y,
    bottom: workArea.y + workArea.height - point.y
  };
  let side = 'right';
  for (const key of Object.keys(space)) if (space[key] > space[side]) side = key;
  const pos = side === 'left' ? { x: point.x - gap - size.width, y: point.y - size.height / 2 }
    : side === 'right' ? { x: point.x + gap, y: point.y - size.height / 2 }
      : side === 'top' ? { x: point.x - size.width / 2, y: point.y - gap - size.height }
        : { x: point.x - size.width / 2, y: point.y + gap };
  return clampBox(pos, size, usableArea(workArea, room));
}

/** Which display holds `point` (or the nearest one if it sits between displays). */
function displayForPoint(model, point) {
  const displays = model.displays || [];
  if (!displays.length) return null;
  const p = point || model.cursor;
  const hit = displays.find((d) => p.x >= d.bounds.x && p.x < d.bounds.x + d.bounds.width &&
    p.y >= d.bounds.y && p.y < d.bounds.y + d.bounds.height);
  if (hit) return hit;
  let best = displays[0];
  let bestDist = Infinity;
  for (const d of displays) {
    const dist = Math.hypot(d.bounds.x + d.bounds.width / 2 - p.x, d.bounds.y + d.bounds.height / 2 - p.y);
    if (dist < bestDist) { bestDist = dist; best = d; }
  }
  return best;
}

/**
 * Where the avatar's top-left should go for `place`. A region name resolves on the
 * display the cursor is on, so "top-right" means the top-right of the screen the
 * user is working on rather than always of the primary one.
 */
function resolvePlace(model, place, size, room = NO_ROOM) {
  const display = displayForPoint(model, model.cursor) || (model.displays || [])[0];
  if (!display) return null;
  if (place === 'cursor') {
    return { ...besidePoint(model.cursor, display.workArea, size, CURSOR_GAP, room), displayId: display.id, place: 'cursor' };
  }
  const name = PLACES.includes(place) ? place : 'center';
  return { ...regionPoint(display.workArea, name, size, EDGE_MARGIN, room), displayId: display.id, place: name };
}

/** The region whose middle is farthest from `from` - i.e. out of the way. */
function farthestPlace(model, from, size, room = NO_ROOM) {
  const display = displayForPoint(model, from) || (model.displays || [])[0];
  if (!display) return null;
  const point = from || model.cursor;
  let best = null;
  for (const name of PLACES) {
    const p = regionPoint(display.workArea, name, size, EDGE_MARGIN, room);
    const dist = Math.hypot(p.x + size.width / 2 - point.x, p.y + size.height / 2 - point.y);
    if (!best || dist > best.dist) best = { place: name, x: p.x, y: p.y, dist, displayId: display.id };
  }
  return best;
}

/**
 * The work area the avatar should act in: the display the cursor is on, in the same
 * absolute coordinates every other placement uses. This is the one place that decides
 * "which screen", so named places, wandering and spotlighting cannot disagree about it
 * - on a single monitor it is indistinguishable from taking the primary; on several it
 * follows the user instead of yanking the avatar back to the primary every time.
 */
function cursorWorkArea(model) {
  const display = displayForPoint(model, model.cursor) || (model.displays || [])[0];
  return display ? display.workArea : null;
}

/**
 * A [min, max] pair that never inverts. A window wider than the usable area has only
 * one possible position, and a caller picking at random inside the range must never be
 * handed a backwards interval, which would scatter the avatar off the display.
 */
function span(min, max) {
  if (min <= max) return { min, max };
  const mid = Math.round((min + max) / 2);
  return { min: mid, max: mid };
}

/**
 * The window positions a wander may visit on `area`. Every bound carries `area`'s
 * ORIGIN: monitors left of the primary use negative coordinates, so a formula written
 * against `workAreaSize` - a size with no origin - silently drops the avatar at (0,0),
 * i.e. back on the primary, no matter which display the pointer was on.
 *
 * `room` is the space the avatar's speech bubble needs above and to its left, so a
 * wander cannot park the avatar somewhere its own reply runs off the screen.
 */
function wanderBounds(area, size, margin = 40, room = NO_ROOM) {
  const { x, y, width, height } = usableArea(area, room);
  return {
    x: span(x + margin, x + width - size.width - margin),
    y: span(y + margin, y + height - size.height - margin)
  };
}

/**
 * The window position that puts the avatar in a prominent spot on `area`, again in
 * that display's own coordinates so "center" means the middle of the screen the user
 * is actually on. `room` keeps the bubble on the display with the avatar - which is
 * what makes the top docking usable at all, since without that inset the avatar's own
 * reply is the one thing that gets pushed off the top of the screen.
 */
function spotlightPoint(area, position, size, margin = 30, room = NO_ROOM) {
  const { x, y, width, height } = usableArea(area, room);
  const middle = (lo, extent, spanSize) => Math.round(lo + (extent - spanSize) / 2);
  let px = middle(x, width, size.width);
  let py = middle(y, height, size.height);

  if (position === 'bottom-right') {
    px = x + width - size.width - margin;
    py = y + height - size.height - margin;
  } else if (position === 'top-right') {
    px = x + width - size.width - margin;
    py = y + margin;
  } else if (position === 'left') {
    px = x + margin;
  }
  return { x: Math.round(px), y: Math.round(py) };
}

/** Which way to turn to face `to` from `from`, or null if it is already there. */
function directionBetween(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.hypot(dx, dy) < LOOK_DEAD_ZONE) return null;
  return Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
}

/**
 * The same bearing as directionBetween, but as a unit vector rather than one of four
 * words. Aiming the eyes at a real direction instead of snapping to left/right/up/
 * down is the difference between a glance you can see and a two-pixel twitch.
 * Returns null inside the dead zone, where there is nothing to turn toward.
 */
function gazeBetween(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance < LOOK_DEAD_ZONE) return null;
  return { dx: dx / distance, dy: dy / distance, distance };
}

/** Read the desktop from Electron. The one place that touches `screen`. */
function build({ screen }) {
  const primary = screen.getPrimaryDisplay();
  const displays = screen.getAllDisplays().map((d) => ({
    id: d.id,
    primary: d.id === primary.id,
    scaleFactor: d.scaleFactor,
    bounds: d.bounds,
    workArea: d.workArea
  }));
  const cursor = screen.getCursorScreenPoint();
  const on = displays.find((d) => cursor.x >= d.bounds.x && cursor.x < d.bounds.x + d.bounds.width &&
    cursor.y >= d.bounds.y && cursor.y < d.bounds.y + d.bounds.height);
  return {
    displays,
    cursor,
    cursorDisplayId: on ? on.id : primary.id,
    // Electron cannot see another application's window. Null until a native
    // helper can fill it in; no consumer below relies on it.
    active: null
  };
}

/** A short, model-readable summary of the desktop. */
function describe(model) {
  const display = displayForPoint(model, model.cursor);
  if (!display) return 'no display was available';
  const others = (model.displays || []).length - 1;
  return `${display.workArea.width}x${display.workArea.height} work area at ${display.workArea.x},${display.workArea.y}` +
    `${display.primary ? ' (primary)' : ''}, cursor at ${model.cursor.x},${model.cursor.y}` +
    (others > 0 ? `, ${others} other display${others === 1 ? '' : 's'}` : '');
}

module.exports = {
  PLACES,
  EDGE_MARGIN,
  CURSOR_GAP,
  NO_ROOM,
  LOOK_DEAD_ZONE,
  build,
  describe,
  displayForPoint,
  usableArea,
  regionPoint,
  besidePoint,
  resolvePlace,
  farthestPlace,
  cursorWorkArea,
  wanderBounds,
  spotlightPoint,
  directionBetween,
  gazeBetween,
  clampBox
};
