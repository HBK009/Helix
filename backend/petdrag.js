// Helix - Pet drag maths
//
// Dragging the avatar uses the cursor's position on the SCREEN, read in the main
// process, not pointer deltas inside the window. Deltas measured inside a window
// that is itself moving feed back on themselves and make the avatar jitter; the
// screen position does not move when the window does.
//
// The avatar is pinned to the bottom-right corner of a larger transparent window;
// the rest of that window is padding for the speech bubble and the options menu.
// "The pet" is the avatar, so it is the AVATAR rect - not the window rect - that
// must stay on screen. The old code clamped the window with a symmetric margin,
// which stopped the avatar ~110px short of the left and top edges while letting it
// hang ~90px off the right and bottom. Clamping the avatar fixes both ends.

// The visible avatar, matching .pet-stage in public/pet.css.
const AVATAR_SIZE = 130;
// Its distance from the window's right and bottom edges (also in .pet-stage).
const AVATAR_INSET = { right: 6, bottom: 6 };

// The avatar is not alone in its window: .pet-speech sits above it and over to its
// left. A place that pushes that bubble off the screen is not a place the avatar can
// use, so it needs this much room above and to its left. These come straight from
// public/pet.css - the bubble is right:10px, bottom:150px, 236px wide, and its text
// is capped so the whole bubble is at most 104px tall. Change one file and these must
// follow the other.
const AVATAR_ROOM = {
  // gap between the avatar's top and the bubble's bottom, plus the capped bubble
  above: (150 - AVATAR_INSET.bottom - AVATAR_SIZE) + 104,
  // how far the bubble reaches past the avatar's left edge
  left: (10 + 236) - (AVATAR_INSET.right + AVATAR_SIZE)
};

// ── The humanoid form ──
// The window can show the humanoid body instead of the pet face. A full figure needs
// more room than a 130px face, and it is taller than it is wide, so both forms are
// described here in one table: what the body occupies, how far it sits from the
// window's bottom-right corner, the room its bubble and menu need, and the window size
// that is exactly big enough for all of it.
//
// These numbers are a contract with public/pet.css (the --form-* defaults and the
// humanoid rules). Change one file and these must follow the other; a window smaller
// than the box here would clip the body or its own reply.
const HUMAN_AVATAR = { width: 260, height: 400 };
const HUMAN_INSET = { right: 8, bottom: 8 };
// The bubble sits above the figure: its bottom is inset.bottom + height + this gap.
const HUMAN_BUBBLE = { gap: 12, height: 104, right: 10, width: 236 };
const HUMAN_MENU = { gap: 12, width: 178 };
const HUMAN_ROOM = {
  above: HUMAN_BUBBLE.gap + HUMAN_BUBBLE.height,
  left: Math.max(0, (HUMAN_BUBBLE.right + HUMAN_BUBBLE.width) - (HUMAN_INSET.right + HUMAN_AVATAR.width))
};

const FORMS = {
  pet: {
    avatar: AVATAR_SIZE,
    inset: AVATAR_INSET,
    room: AVATAR_ROOM,
    box: { width: 340, height: 360 }
  },
  humanoid: {
    avatar: HUMAN_AVATAR,
    inset: HUMAN_INSET,
    room: HUMAN_ROOM,
    // Body, the bubble above it, and the options menu beside it.
    box: {
      width: HUMAN_INSET.right + HUMAN_AVATAR.width + HUMAN_MENU.gap + HUMAN_MENU.width,
      height: HUMAN_INSET.bottom + HUMAN_AVATAR.height + HUMAN_BUBBLE.gap + HUMAN_BUBBLE.height
    }
  }
};

function clamp(value, min, max) {
  // A work area smaller than the avatar must still give a usable position rather
  // than an inverted range.
  if (min > max) return Math.round((min + max) / 2);
  return Math.round(Math.min(Math.max(value, min), max));
}

/**
 * The body's width and height. A square avatar is still written as one number, which
 * is what every caller used before the humanoid form existed.
 */
function dims(avatar) {
  return typeof avatar === 'number' ? { width: avatar, height: avatar } : avatar;
}

/** Where the avatar sits inside its window, in window-local pixels. */
function avatarRect(pos, size, avatarSize = AVATAR_SIZE, inset = AVATAR_INSET) {
  const body = dims(avatarSize);
  return {
    x: pos.x + size.width - inset.right - body.width,
    y: pos.y + size.height - inset.bottom - body.height,
    width: body.width,
    height: body.height
  };
}

/**
 * The window position that puts the avatar's top-left at `avatar`. The inverse of
 * avatarRect, so placing the avatar and reading it back always agree.
 */
function windowPosForAvatar(avatar, size, avatarSize = AVATAR_SIZE, inset = AVATAR_INSET) {
  const body = dims(avatarSize);
  return {
    x: Math.round(avatar.x - (size.width - inset.right - body.width)),
    y: Math.round(avatar.y - (size.height - inset.bottom - body.height))
  };
}

/** How far the cursor sits inside the window when the drag starts. */
function grabOffset(cursor, windowPos) {
  return { dx: cursor.x - windowPos.x, dy: cursor.y - windowPos.y };
}

/**
 * Keep the AVATAR inside `area`. The window may overhang every edge by its
 * padding, so the avatar can be dragged flush against any screen edge.
 */
function clampToArea(pos, size, area, avatarSize = AVATAR_SIZE, inset = AVATAR_INSET) {
  const body = dims(avatarSize);
  const left = size.width - inset.right - body.width;
  const top = size.height - inset.bottom - body.height;
  return {
    x: clamp(pos.x, area.x - left, area.x + area.width - left - body.width),
    y: clamp(pos.y, area.y - top, area.y + area.height - top - body.height)
  };
}

/** Where the window should be for the current cursor. */
function nextPosition(cursor, offset, size, area, avatarSize = AVATAR_SIZE, inset = AVATAR_INSET) {
  return clampToArea(
    { x: cursor.x - offset.dx, y: cursor.y - offset.dy },
    size, area, avatarSize, inset
  );
}

/** Is a saved rect still visible on one of the connected displays? */
function isVisible(rect, areas, minVisible = 80) {
  if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.y)) return false;
  return areas.some((a) => {
    const w = Math.min(rect.x + rect.width, a.x + a.width) - Math.max(rect.x, a.x);
    const h = Math.min(rect.y + rect.height, a.y + a.height) - Math.max(rect.y, a.y);
    return w >= minVisible && h >= minVisible;
  });
}

module.exports = {
  AVATAR_SIZE,
  AVATAR_INSET,
  AVATAR_ROOM,
  HUMAN_AVATAR,
  HUMAN_INSET,
  HUMAN_ROOM,
  FORMS,
  dims,
  avatarRect,
  windowPosForAvatar,
  grabOffset,
  clampToArea,
  nextPosition,
  isVisible
};
