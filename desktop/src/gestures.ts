// Helix - gestures
// What the humanoid body does beyond standing there. A gesture is data: keyframes of
// bone rotations (added to the rest pose) and face weights, over a duration. The
// renderer blends them on top of the idle pose and fades them back out, so a gesture
// can interrupt another and nothing has to be reset by hand.
//
// Adding a gesture is one entry here plus its name in the express_gesture tool
// (backend/tools.js) and in the tool's enum, so the body and the model agree.

export type GestureId = 'wave' | 'curtsey' | 'bow' | 'apologise' | 'angry'

/** Bone rotations added to the rest pose, in radians. */
export type BoneDeltas = Record<string, [number, number, number]>
export type FaceWeights = Record<string, number>
export interface Pose {
  bones?: BoneDeltas
  face?: FaceWeights
  /**
   * How far the body sinks into the floor, as a fraction of its height. Bending the
   * knees without lowering the hips lifts the feet off the floor; there is no IK here
   * to plant them, so a pose that dips says how much it dips.
   */
  drop?: number
}
export interface Gesture {
  id: GestureId
  /** What the button and the tool call it. */
  label: string
  /** When this gesture is the right one, in one line. */
  hint: string
  duration: number
  /** [0..1 of the duration, pose]. Every gesture starts and ends at rest. */
  keys: Array<[number, Pose]>
}

/** The bones a gesture may move. Everything else stays where the body put it. */
export const GESTURE_BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'rightShoulder', 'leftUpperArm', 'rightUpperArm',
  'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand',
  'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg',
] as const

export const GESTURES: Record<GestureId, Gesture> = {
  // Right arm up, hand swinging: hello, goodbye, or a friendly acknowledgement.
  wave: {
    id: 'wave',
    label: 'Wave',
    hint: 'Hello or goodbye',
    duration: 2.6,
    keys: [
      [0, {}],
      [0.16, { bones: { rightUpperArm: [0, 0.25, -2.3], rightLowerArm: [0, 0, 0.15], head: [0, 0.1, 0.05] }, face: { happy: 0.55 } }],
      [0.32, { bones: { rightUpperArm: [0, 0.25, -2.38], rightLowerArm: [0, 0, -0.4], head: [0, 0.12, 0.06] } }],
      [0.46, { bones: { rightUpperArm: [0, 0.25, -2.38], rightLowerArm: [0, 0, 0.34] } }],
      [0.6, { bones: { rightUpperArm: [0, 0.25, -2.38], rightLowerArm: [0, 0, -0.34] } }],
      [0.74, { bones: { rightUpperArm: [0, 0.25, -2.3], rightLowerArm: [0, 0, 0.28] } }],
      [0.88, { bones: { rightUpperArm: [0, 0, -0.5], rightLowerArm: [0, 0, 0.06], head: [0, 0.04, 0.02] } }],
      [1, {}],
    ],
  },
  // A small dip with both hands brought to the hem and lifted: a curtsey. The hands
  // lift the skirt because the skirt is a mesh, not a bone; this is the pose that
  // reads as lifting it.
  curtsey: {
    id: 'curtsey',
    label: 'Curtsey',
    hint: 'A little dip, skirt lifted',
    duration: 3.2,
    keys: [
      [0, {}],
      [0.18, {
        bones: {
          spine: [0.1, 0, 0], chest: [0.06, 0, 0], head: [0.05, 0, 0.05],
          leftUpperArm: [-0.08, 0, -0.16], rightUpperArm: [-0.08, 0, 0.16],
          leftLowerArm: [0, -0.55, 0], rightLowerArm: [0, 0.55, 0],
          leftHand: [0, 0, -0.25], rightHand: [0, 0, 0.25],
          leftUpperLeg: [0.09, 0, 0], rightUpperLeg: [0.09, 0, 0],
          leftLowerLeg: [-0.14, 0, 0], rightLowerLeg: [-0.14, 0, 0],
        },
        face: { happy: 0.5, relaxed: 0.3 },
      }],
      [0.42, {
        bones: {
          spine: [0.2, 0, 0], chest: [0.1, 0, 0], neck: [0.06, 0, 0], head: [0.1, 0, 0.07],
          leftUpperArm: [-0.1, 0, -0.22], rightUpperArm: [-0.1, 0, 0.22],
          leftLowerArm: [0, -0.7, 0], rightLowerArm: [0, 0.7, 0],
          leftHand: [0, 0, -0.4], rightHand: [0, 0, 0.4],
          leftUpperLeg: [0.16, 0, 0], rightUpperLeg: [0.16, 0, 0],
          leftLowerLeg: [-0.26, 0, 0], rightLowerLeg: [-0.26, 0, 0],
        },
        face: { happy: 0.6, relaxed: 0.25 },
      }],
      [0.66, {
        bones: {
          spine: [0.18, 0, 0], chest: [0.09, 0, 0], head: [0.09, 0, 0.06],
          leftUpperArm: [-0.09, 0, -0.2], rightUpperArm: [-0.09, 0, 0.2],
          leftLowerArm: [0, -0.65, 0], rightLowerArm: [0, 0.65, 0],
          leftUpperLeg: [0.14, 0, 0], rightUpperLeg: [0.14, 0, 0],
          leftLowerLeg: [-0.23, 0, 0], rightLowerLeg: [-0.23, 0, 0],
        },
        face: { happy: 0.55 },
      }],
      [0.88, { bones: { spine: [0.05, 0, 0], leftUpperLeg: [0.04, 0, 0], rightUpperLeg: [0.04, 0, 0] } }],
      [1, {}],
    ],
  },
  // Torso forward from the waist, head following: thank you, or welcome.
  bow: {
    id: 'bow',
    label: 'Bow',
    hint: 'Thank you or welcome',
    duration: 2.6,
    keys: [
      [0, {}],
      [0.2, { bones: { spine: [0.26, 0, 0], chest: [0.16, 0, 0], neck: [0.1, 0, 0], head: [0.05, 0, 0], leftUpperArm: [0, 0, -0.07], rightUpperArm: [0, 0, 0.07] }, face: { happy: 0.3 } }],
      [0.44, { bones: { spine: [0.46, 0, 0], chest: [0.28, 0, 0], neck: [0.16, 0, 0], head: [0.09, 0, 0], leftUpperArm: [0, 0, -0.1], rightUpperArm: [0, 0, 0.1] }, face: { happy: 0.35, relaxed: 0.2 } }],
      [0.64, { bones: { spine: [0.44, 0, 0], chest: [0.27, 0, 0], neck: [0.15, 0, 0], head: [0.08, 0, 0] } }],
      [0.88, { bones: { spine: [0.12, 0, 0], chest: [0.07, 0, 0], neck: [0.04, 0, 0] } }],
      [1, {}],
    ],
  },
  // A slower, deeper bow with the face down: sorry.
  apologise: {
    id: 'apologise',
    label: 'Apologise',
    hint: 'A deeper bow, face down',
    duration: 3.6,
    keys: [
      [0, {}],
      [0.22, { bones: { spine: [0.18, 0, 0], chest: [0.1, 0, 0], neck: [0.03, 0, 0], head: [0.02, 0, 0] }, face: { sad: 0.35, happy: 0 } }],
      // Deep at the waist, but the face stays up and readable rather than folding double.
      [0.46, { bones: { spine: [0.52, 0, 0], chest: [0.27, 0, 0], neck: [0.06, 0, 0], head: [0.02, 0, 0], leftUpperArm: [0, 0, -0.04], rightUpperArm: [0, 0, 0.04] }, face: { sad: 0.5, happy: 0 } }],
      [0.7, { bones: { spine: [0.5, 0, 0], chest: [0.25, 0, 0], neck: [0.05, 0, 0], head: [0.02, 0, 0] }, face: { sad: 0.45 } }],
      [0.9, { bones: { spine: [0.14, 0, 0], chest: [0.07, 0, 0], neck: [0.02, 0, 0] }, face: { sad: 0.12 } }],
      [1, {}],
    ],
  },
  // Chin down, brows down, a short shake of the head, hands tightening at the sides.
  angry: {
    id: 'angry',
    label: 'Angry',
    hint: 'Displeasure, clearly',
    duration: 2.2,
    keys: [
      [0, {}],
      [0.14, {
        bones: {
          chest: [-0.06, 0, 0], neck: [0.07, 0, 0], head: [0.13, 0, 0.03],
          leftUpperArm: [-0.12, 0, 0.14], rightUpperArm: [-0.12, 0, -0.14],
          leftLowerArm: [0, -1, 0], rightLowerArm: [0, 1, 0],
        },
        face: { angry: 1, happy: 0 },
      }],
      [0.32, { bones: { head: [0.13, -0.06, 0.03] } }],
      [0.46, { bones: { head: [0.13, 0.06, 0.03] } }],
      [0.6, { bones: { head: [0.13, -0.05, 0.03] } }],
      [0.74, { bones: { head: [0.13, 0.03, 0.03], chest: [-0.05, 0, 0] }, face: { angry: 0.85 } }],
      [1, {}],
    ],
  },
}

export const GESTURE_IDS = Object.keys(GESTURES) as GestureId[]

type Vec = [number, number, number]
interface BoneChannel { times: number[]; values: Vec[] }
interface FaceChannel { times: number[]; values: number[] }
interface Compiled {
  bones: Map<string, BoneChannel>
  face: Map<string, FaceChannel>
  drop: { times: number[]; values: number[] }
}

const cache = new Map<GestureId, Compiled>()

// Sparse keys become channels: a bone only mentioned halfway through fades in from
// rest and back out at the end, which is what makes the poses readable as data.
function compile(g: Gesture): Compiled {
  const hit = cache.get(g.id)
  if (hit) return hit
  const keys = [...g.keys].sort((a, b) => a[0] - b[0])
  const bones = new Map<string, BoneChannel>()
  const face = new Map<string, FaceChannel>()
  const drop = { times: [] as number[], values: [] as number[] }
  for (const [t, pose] of keys) {
    if (pose.drop !== undefined) { drop.times.push(t); drop.values.push(pose.drop) }
    for (const [name, v] of Object.entries(pose.bones || {})) {
      const ch = bones.get(name) || { times: [], values: [] }
      ch.times.push(t); ch.values.push(v)
      bones.set(name, ch)
    }
    for (const [name, v] of Object.entries(pose.face || {})) {
      const ch = face.get(name) || { times: [], values: [] }
      ch.times.push(t); ch.values.push(v)
      face.set(name, ch)
    }
  }
  for (const ch of bones.values()) {
    if (ch.times[0] > 0) { ch.times.unshift(0); ch.values.unshift([0, 0, 0]) }
    if (ch.times[ch.times.length - 1] < 1) { ch.times.push(1); ch.values.push([0, 0, 0]) }
  }
  for (const ch of face.values()) {
    if (ch.times[0] > 0) { ch.times.unshift(0); ch.values.unshift(0) }
    if (ch.times[ch.times.length - 1] < 1) { ch.times.push(1); ch.values.push(0) }
  }
  // A gesture that sinks starts and ends at its own standing height.
  if (drop.times.length) {
    if (drop.times[0] > 0) { drop.times.unshift(0); drop.values.unshift(0) }
    if (drop.times[drop.times.length - 1] < 1) { drop.times.push(1); drop.values.push(0) }
  }
  const compiled = { bones, face, drop }
  cache.set(g.id, compiled)
  return compiled
}

const smooth = (t: number) => t * t * (3 - 2 * t)

function segment(times: number[], t: number): [number, number, number] {
  for (let i = 0; i < times.length - 1; i++) {
    if (t <= times[i + 1]) {
      const span = times[i + 1] - times[i]
      const k = span <= 0 ? 0 : smooth(Math.max(0, Math.min(1, (t - times[i]) / span)))
      return [i, i + 1, k]
    }
  }
  const last = times.length - 1
  return [last, last, 0]
}

/** The pose at a fraction of the gesture, already blended between its keys. */
export function sampleGesture(g: Gesture, progress: number): { bones: Record<string, Vec>; face: FaceWeights; drop: number } {
  const c = compile(g)
  const t = Math.max(0, Math.min(1, progress))
  const bones: Record<string, Vec> = {}
  const face: FaceWeights = {}
  let sink = 0
  for (const [name, ch] of c.bones) {
    const [a, b, k] = segment(ch.times, t)
    const from = ch.values[a]
    const to = ch.values[b]
    bones[name] = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k, from[2] + (to[2] - from[2]) * k]
  }
  for (const [name, ch] of c.face) {
    const [a, b, k] = segment(ch.times, t)
    face[name] = ch.values[a] + (ch.values[b] - ch.values[a]) * k
  }
  if (c.drop.times.length) {
    const [a, b, k] = segment(c.drop.times, t)
    sink = c.drop.values[a] + (c.drop.values[b] - c.drop.values[a]) * k
  }
  return { bones, face, drop: sink }
}

// ── The one channel gestures arrive on ──
// The model asks for a gesture in the middle of a turn, the Avatar page can try one
// from a button, and every body on screen plays it. No React state: this happens
// between frames, not renders.
type Listener = (g: Gesture) => void
const listeners = new Set<Listener>()

export function playGesture(id: string): boolean {
  const g = GESTURES[id as GestureId]
  if (!g) return false
  for (const l of listeners) l(g)
  return true
}

export function onGesture(fn: Listener): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
