const test = require('node:test');
const assert = require('node:assert/strict');
const spatial = require('../backend/spatial');

const SIZE = { width: 130, height: 130 };
const AREA = { x: 0, y: 0, width: 1920, height: 1040 };

function contains(rect, point) {
  return point.x >= rect.x && point.x < rect.x + rect.width &&
    point.y >= rect.y && point.y < rect.y + rect.height;
}

const display = (id, bounds, primary = false) => ({
  id, primary, scaleFactor: 1, bounds, workArea: bounds
});

function fakeScreen(displays, cursor) {
  return {
    getPrimaryDisplay: () => displays.find((d) => d.primary) || displays[0],
    getAllDisplays: () => displays,
    getCursorScreenPoint: () => cursor
  };
}

test('a named region puts the avatar in that part of the work area', () => {
  assert.deepEqual(spatial.regionPoint(AREA, 'top-left', SIZE), { x: 12, y: 12 });
  assert.deepEqual(spatial.regionPoint(AREA, 'bottom-right', SIZE), { x: 1778, y: 898 });
  assert.deepEqual(spatial.regionPoint(AREA, 'left', SIZE), { x: 12, y: 455 });
  assert.deepEqual(spatial.regionPoint(AREA, 'top', SIZE), { x: 895, y: 12 });
  assert.deepEqual(spatial.regionPoint(AREA, 'center', SIZE), { x: 895, y: 455 });
});

test('an offset work area (taskbar on top) is respected', () => {
  const offset = { x: 0, y: 40, width: 1920, height: 1000 };
  assert.deepEqual(spatial.regionPoint(offset, 'top-left', SIZE), { x: 12, y: 52 });
});

test('a work area smaller than the avatar still yields a finite spot', () => {
  const tiny = { x: 0, y: 0, width: 60, height: 60 };
  for (const name of spatial.PLACES) {
    const p = spatial.regionPoint(tiny, name, SIZE);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${name} gave ${JSON.stringify(p)}`);
  }
});

test('the avatar comes to the pointer without covering it', () => {
  for (const point of [{ x: 100, y: 500 }, { x: 1900, y: 500 }, { x: 960, y: 520 }, { x: 5, y: 5 }, { x: 1915, y: 1035 }]) {
    const p = spatial.besidePoint(point, AREA, SIZE);
    const rect = { x: p.x, y: p.y, width: SIZE.width, height: SIZE.height };
    assert.ok(!contains(rect, point), `avatar covered the pointer at ${JSON.stringify(point)}`);
    assert.ok(p.x >= AREA.x && p.y >= AREA.y &&
      p.x + SIZE.width <= AREA.x + AREA.width &&
      p.y + SIZE.height <= AREA.y + AREA.height, `avatar left the work area: ${JSON.stringify(p)}`);
  }
});

test('a point is resolved on the display the cursor is on, not always the primary', () => {
  const displays = [
    display(1, { x: 0, y: 0, width: 1920, height: 1040 }, true),
    display(2, { x: 1920, y: 0, width: 1280, height: 1024 })
  ];
  const model = spatial.build({ screen: fakeScreen(displays, { x: 2000, y: 100 }) });
  const spot = spatial.resolvePlace(model, 'top-right', SIZE);
  assert.equal(spot.displayId, 2, 'the second display holds the cursor');
  assert.deepEqual({ x: spot.x, y: spot.y }, { x: 1920 + 1280 - 130 - 12, y: 12 });
});

test('an unknown place falls back to the centre, and cursor means beside the pointer', () => {
  const displays = [display(1, AREA, true)];
  const model = spatial.build({ screen: fakeScreen(displays, { x: 400, y: 300 }) });
  assert.equal(spatial.resolvePlace(model, 'nonsense', SIZE).place, 'center');
  const atCursor = spatial.resolvePlace(model, 'cursor', SIZE);
  assert.equal(atCursor.place, 'cursor');
  assert.ok(!contains({ x: atCursor.x, y: atCursor.y, width: SIZE.width, height: SIZE.height }, model.cursor));
});

test('getting out of the way goes to the far side of the screen from the pointer', () => {
  const displays = [display(1, AREA, true)];
  const topLeft = spatial.build({ screen: fakeScreen(displays, { x: 5, y: 5 }) });
  assert.equal(spatial.farthestPlace(topLeft, topLeft.cursor, SIZE).place, 'bottom-right');

  const bottomRight = spatial.build({ screen: fakeScreen(displays, { x: 1915, y: 1035 }) });
  assert.equal(spatial.farthestPlace(bottomRight, bottomRight.cursor, SIZE).place, 'top-left');

  // From the middle, every corner is equally far, so any corner will do - but never
  // the middle the pointer is already in.
  const middle = spatial.build({ screen: fakeScreen(displays, { x: 960, y: 520 }) });
  const away = spatial.farthestPlace(middle, middle.cursor, SIZE);
  assert.notEqual(away.place, 'center');
  assert.ok(away.dist > 500, `expected a long way off, got ${away.dist}`);
});

test('looking turns toward the target, and does nothing when already facing it', () => {
  assert.equal(spatial.directionBetween({ x: 100, y: 100 }, { x: 500, y: 120 }), 'right');
  assert.equal(spatial.directionBetween({ x: 500, y: 100 }, { x: 100, y: 120 }), 'left');
  assert.equal(spatial.directionBetween({ x: 100, y: 500 }, { x: 120, y: 100 }), 'up');
  assert.equal(spatial.directionBetween({ x: 100, y: 100 }, { x: 120, y: 500 }), 'down');
  assert.equal(spatial.directionBetween({ x: 100, y: 100 }, { x: 103, y: 104 }), null);
});

test('the model reports the displays and cursor, and is honest about the active window', () => {
  const displays = [
    display(1, { x: 0, y: 0, width: 1920, height: 1040 }, true),
    display(2, { x: 1920, y: 0, width: 1280, height: 1024 })
  ];
  const model = spatial.build({ screen: fakeScreen(displays, { x: 2000, y: 100 }) });
  assert.equal(model.displays.length, 2);
  assert.equal(model.displays[0].primary, true);
  assert.equal(model.cursorDisplayId, 2);
  // Electron cannot see another app's window, so this stays null rather than guessed.
  assert.equal(model.active, null);
  assert.match(spatial.describe(model), /1280x1024 work area/);
  assert.match(spatial.describe(model), /cursor at 2000,100/);
});

test('looking turns toward the target as a unit vector, or null when already facing it', () => {
  const right = spatial.gazeBetween({ x: 100, y: 100 }, { x: 400, y: 100 });
  assert.equal(right.dx, 1);
  assert.equal(right.dy, 0);
  assert.equal(right.distance, 300);

  const upLeft = spatial.gazeBetween({ x: 400, y: 400 }, { x: 200, y: 100 });
  assert.ok(upLeft.dx < 0 && upLeft.dy < 0, 'a target up and to the left points that way');
  assert.ok(Math.abs(Math.hypot(upLeft.dx, upLeft.dy) - 1) < 1e-9, 'the aim must be a unit vector');

  const downRight = spatial.gazeBetween({ x: 100, y: 100 }, { x: 100, y: 900 });
  assert.equal(downRight.dx, 0);
  assert.equal(downRight.dy, 1);

  // Inside the dead zone there is nothing to turn toward, so there is no aim at all.
  assert.equal(spatial.gazeBetween({ x: 100, y: 100 }, { x: 103, y: 104 }), null);
  assert.equal(spatial.gazeBetween({ x: 100, y: 100 }, { x: 100, y: 100 }), null);
});

test('usableArea insets the work area by the room, and defaults to all of it', () => {
  assert.deepEqual(spatial.usableArea(AREA), AREA);
  assert.deepEqual(spatial.usableArea(AREA, { above: 100, left: 50 }), { x: 50, y: 100, width: 1870, height: 940 });
  // A missing or negative room can never push the avatar outside the work area.
  assert.deepEqual(spatial.usableArea(AREA, { above: -5, left: undefined }), AREA);
});

test('a room moves the avatar in by what its own furniture needs', () => {
  const room = { above: 118, left: 110 };
  assert.deepEqual(spatial.regionPoint(AREA, 'top-left', SIZE, spatial.EDGE_MARGIN, room), { x: 122, y: 130 });
  // Without a room, every existing caller sees exactly what it saw before.
  assert.deepEqual(spatial.regionPoint(AREA, 'top-left', SIZE), { x: 12, y: 12 });
});

test('with a room, no place clips the avatar\'s own bubble', () => {
  const room = { above: 118, left: 110 };
  for (const name of spatial.PLACES) {
    const p = spatial.regionPoint(AREA, name, SIZE, spatial.EDGE_MARGIN, room);
    // The bubble sits room.left and room.above past the avatar's top-left corner.
    assert.ok(p.x - room.left >= AREA.x, `${name} pushes the bubble off the left edge`);
    assert.ok(p.y - room.above >= AREA.y, `${name} pushes the bubble off the top edge`);
    assert.ok(p.x + SIZE.width <= AREA.x + AREA.width, `${name} leaves the work area`);
    assert.ok(p.y + SIZE.height <= AREA.y + AREA.height, `${name} leaves the work area`);
  }
});

test('a work area too small even for the room still yields a finite spot', () => {
  const tiny = { x: 0, y: 0, width: 200, height: 150 };
  for (const name of spatial.PLACES) {
    const p = spatial.regionPoint(tiny, name, SIZE, spatial.EDGE_MARGIN, { above: 118, left: 110 });
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${name} gave ${JSON.stringify(p)}`);
  }
});

test('a cursor between displays resolves to the nearest one', () => {
  const displays = [
    display(1, { x: 0, y: 0, width: 1920, height: 1040 }, true),
    display(2, { x: 2000, y: 0, width: 1280, height: 1024 })
  ];
  assert.equal(spatial.displayForPoint({ displays, cursor: { x: 1900, y: 500 } }).id, 1);
  assert.equal(spatial.displayForPoint({ displays, cursor: { x: 2020, y: 500 } }).id, 2);
});

// A three-monitor desk: primary in the middle, one on the left (negative coordinates,
// which is how Windows reports a monitor left of the primary) and one on the right.
const DESK = [
  display(1, { x: 0, y: 0, width: 1920, height: 1040 }, true),
  display(2, { x: -1280, y: 0, width: 1280, height: 1024 }),
  display(3, { x: 1920, y: 0, width: 1280, height: 1024 })
];
const WIN = { width: 344, height: 360 };   // the pet window as it really is
const ROOM = { above: 118, left: 110 };   // what the avatar's bubble needs

const deskModel = (cursor) => spatial.build({ screen: fakeScreen(DESK, cursor) });
const inside = (rect, point) => point.x >= rect.x && point.x < rect.x + rect.width &&
  point.y >= rect.y && point.y < rect.y + rect.height;

test('the working display follows the cursor rather than the primary', () => {
  assert.deepEqual(spatial.cursorWorkArea(deskModel({ x: -900, y: 400 })), DESK[1].workArea);
  assert.deepEqual(spatial.cursorWorkArea(deskModel({ x: 2400, y: 100 })), DESK[2].workArea);
  assert.deepEqual(spatial.cursorWorkArea(deskModel({ x: 600, y: 600 })), DESK[0].workArea);
  // With nothing at all there is no display to reason about, rather than a guess.
  assert.equal(spatial.cursorWorkArea({ displays: [], cursor: { x: 0, y: 0 } }), null);
});

test('wandering happens on the cursor\'s display, in that display\'s coordinates', () => {
  const area = spatial.cursorWorkArea(deskModel({ x: -900, y: 400 }));
  const bounds = spatial.wanderBounds(area, WIN);

  // The point of the whole exercise: the range is NEGATIVE, i.e. on the left monitor.
  // A formula built from workAreaSize (a size with no origin) would have produced a
  // positive range here and quietly dropped the avatar on the primary instead.
  assert.ok(bounds.x.max < 0, `expected a range on the left monitor, got ${JSON.stringify(bounds)}`);

  // Every corner of the range is a legal window position on that display.
  for (const x of [bounds.x.min, bounds.x.max]) {
    for (const y of [bounds.y.min, bounds.y.max]) {
      assert.ok(inside(area, { x, y }) && inside(area, { x: x + WIN.width, y: y + WIN.height }),
        `wander target ${x},${y} is not on the display the cursor was on`);
    }
  }
});

test('spotlighting happens on the cursor\'s display, in that display\'s coordinates', () => {
  const left = spatial.cursorWorkArea(deskModel({ x: -900, y: 400 }));
  const right = spatial.cursorWorkArea(deskModel({ x: 2400, y: 100 }));
  for (const position of ['center', 'bottom-right', 'top-right', 'left', 'nonsense']) {
    const onLeft = spatial.spotlightPoint(left, position, WIN);
    assert.ok(onLeft.x < 0, `${position} on the left monitor gave the positive x ${onLeft.x}`);
    assert.ok(inside(left, { x: onLeft.x, y: onLeft.y }) &&
      inside(left, { x: onLeft.x + WIN.width, y: onLeft.y + WIN.height }),
      `${position} landed off the display the cursor was on: ${JSON.stringify(onLeft)}`);

    const onRight = spatial.spotlightPoint(right, position, WIN);
    assert.ok(onRight.x >= 1920, `${position} on the right monitor gave x ${onRight.x}`);
    assert.ok(inside(right, { x: onRight.x, y: onRight.y }) &&
      inside(right, { x: onRight.x + WIN.width, y: onRight.y + WIN.height }),
      `${position} landed off the display the cursor was on: ${JSON.stringify(onRight)}`);
  }
});

test('a wander leaves the avatar\'s bubble on the display with the avatar', () => {
  for (const cursor of [{ x: -900, y: 400 }, { x: 600, y: 600 }, { x: 2400, y: 100 }]) {
    const area = spatial.cursorWorkArea(deskModel(cursor));
    const bounds = spatial.wanderBounds(area, WIN, 40, ROOM);
    assert.ok(bounds.x.min - ROOM.left >= area.x, 'the bubble would leave the left edge');
    assert.ok(bounds.y.min - ROOM.above >= area.y, 'the bubble would leave the top edge');
  }
});

test('a display smaller than the window still gives a finite, non-inverted range', () => {
  const tiny = { x: 0, y: 0, width: 200, height: 150 };
  for (const bounds of [spatial.wanderBounds(tiny, WIN), spatial.wanderBounds(tiny, WIN, 40, ROOM)]) {
    for (const axis of [bounds.x, bounds.y]) {
      assert.ok(Number.isFinite(axis.min) && Number.isFinite(axis.max), `gave ${JSON.stringify(axis)}`);
      assert.ok(axis.min <= axis.max, `inverted range ${JSON.stringify(axis)}`);
    }
  }
});

test('on a single display spotlighting is the same prominent spot it always was', () => {
  const single = spatial.build({ screen: fakeScreen([display(1, AREA, true)], { x: 900, y: 500 }) });
  const area = spatial.cursorWorkArea(single);
  // With no room to reserve, center is the plain middle of the work area - exactly the
  // number the old workAreaSize formula produced on a monitor anchored at (0, 0).
  assert.deepEqual(spatial.spotlightPoint(area, 'center', SIZE), { x: 895, y: 455 });
  // And a wander covers that same single screen.
  const bounds = spatial.wanderBounds(area, SIZE);
  assert.ok(bounds.x.min >= area.x && bounds.x.max + SIZE.width <= area.x + area.width);
});
