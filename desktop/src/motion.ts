// Helix - motion
// Turns an animation file the user brought in (a Mixamo FBX, or a glTF/GLB clip) into
// motion on the VRM's own bones. Two rigs never share a skeleton, so the clip cannot
// simply be played: every rotation key is re-expressed as a turn away from the source
// skeleton's rest pose, which is exactly what a VRM normalized bone expects, because
// those bones start at identity.
//
// Only rotations travel. Hips translation and scale are dropped on purpose: a desktop
// body that walked out of frame because a clip moved its root would be a bug, not an
// animation, and Mixamo writes centimetres where a VRM is in metres.
import * as THREE from 'three'
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { VRM } from '@pixiv/three-vrm'

const clean = (raw: string) => String(raw || '')
  .replace(/^.*[:|]/, '')            // "Armature|mixamorigHips" -> "mixamorigHips"
  .replace(/mixamorig/gi, '')        // the Mixamo namespace
  .toLowerCase()
  .replace(/[^a-z0-9]/g, '')

// The names different rigs give the same joint, mapped onto VRM humanoid names.
const BONES: Record<string, string> = (() => {
  const map: Record<string, string> = {}
  const vrm = [
    'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
    'leftShoulder', 'rightShoulder', 'leftUpperArm', 'rightUpperArm',
    'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand',
    'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg',
    'leftFoot', 'rightFoot', 'leftToes', 'rightToes',
  ]
  for (const name of vrm) map[clean(name)] = name
  // Mixamo, Unreal and Blender rigs name the same joints differently.
  const alias: Record<string, string> = {
    pelvis: 'hips', spine: 'spine', spine1: 'chest', spine2: 'upperChest', spine3: 'upperChest',
    neck1: 'neck', head1: 'head',
    leftclavicle: 'leftShoulder', rightclavicle: 'rightShoulder',
    leftarm: 'leftUpperArm', rightarm: 'rightUpperArm',
    leftforearm: 'leftLowerArm', rightforearm: 'rightLowerArm',
    lefthand: 'leftHand', righthand: 'rightHand',
    leftupleg: 'leftUpperLeg', rightupleg: 'rightUpperLeg',
    leftleg: 'leftLowerLeg', rightleg: 'rightLowerLeg',
    leftfoot: 'leftFoot', rightfoot: 'rightFoot',
    lefttoebase: 'leftToes', righttoebase: 'rightToes',
    lefttoe: 'leftToes', righttoe: 'rightToes',
  }
  for (const [key, name] of Object.entries(alias)) if (!map[key]) map[key] = name
  return map
})()

export interface MotionReport { mapped: number; duration: number; dropped: number }
export interface MotionPlayer {
  /** The clip's own name, when the file carries one. */
  label: string
  report: MotionReport
  /** True once a one-shot clip has reached its end. */
  finished: boolean
  update(dt: number): void
  stop(): void
}

export type MotionLoad = { ok: true; player: MotionPlayer } | { ok: false; error: string }

function bytesToArrayBuffer(bytes: unknown): ArrayBuffer {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array((bytes as ArrayLike<number>) || [])
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

function parseGltf(buffer: ArrayBuffer): Promise<{ scene: THREE.Object3D; animations: THREE.AnimationClip[]; error?: string }> {
  return new Promise((resolve) => {
    try {
      new GLTFLoader().parse(buffer, '', (gltf) => resolve({ scene: gltf.scene, animations: gltf.animations || [] }),
        (err) => resolve({ scene: new THREE.Group(), animations: [], error: String((err as unknown as Error)?.message || err) }))
    } catch (e) {
      resolve({ scene: new THREE.Group(), animations: [], error: String((e as Error)?.message || e) })
    }
  })
}

// A glTF that points at a separate .bin cannot be read from a single file; the loader
// reports that, and the page shows it as the reason instead of a blank body.
function parseFbx(buffer: ArrayBuffer): { scene: THREE.Object3D; animations: THREE.AnimationClip[]; error?: string } {
  try {
    const group = new FBXLoader().parse(buffer, '') as unknown as THREE.Group
    return { scene: group, animations: (group.animations || []) as THREE.AnimationClip[] }
  } catch (e) {
    return { scene: new THREE.Group(), animations: [], error: String((e as Error)?.message || e) }
  }
}

/**
 * Build a clip that the VRM can play from a file's own clip. Returns the tracked
 * bones too, so the page can say how much of the file it could use instead of
 * pretending a rigid body is dancing.
 */
function retarget(source: THREE.Object3D, clip: THREE.AnimationClip, vrm: VRM, flip: number): { clip: THREE.AnimationClip; mapped: number; dropped: number } {
  const humanoid = vrm.humanoid
  if (!humanoid) return { clip: new THREE.AnimationClip('empty', 0, []), mapped: 0, dropped: 0 }

  // The source bone behind each VRM joint, with the bind rotation the clip departs from.
  const bones = new Map<string, { bone: THREE.Bone; rest: THREE.Quaternion }>()
  source.traverse((node) => {
    if (!(node as THREE.Bone).isBone) return
    const name = BONES[clean(node.name)]
    if (!name || bones.has(name)) return
    bones.set(name, { bone: node as THREE.Bone, rest: node.quaternion.clone() })
  })

  const q = new THREE.Quaternion()
  const restInv = new THREE.Quaternion()
  const tracks: THREE.KeyframeTrack[] = []
  let dropped = 0

  for (const track of clip.tracks) {
    const dot = track.name.lastIndexOf('.')
    if (dot < 0) { dropped++; continue }
    const prop = track.name.slice(dot + 1)
    if (prop !== 'quaternion') { dropped++; continue }

    const joint = BONES[clean(track.name.slice(0, dot))]
    const entry = joint ? bones.get(joint) : undefined
    const target = joint ? humanoid.getNormalizedBoneNode(joint as never) : null
    if (!entry || !target) { dropped++; continue }

    restInv.copy(entry.rest).invert()
    const times = track.times instanceof Float32Array ? track.times : new Float32Array(track.times)
    const values = (track as THREE.QuaternionKeyframeTrack).values
    const out = new Float32Array(values.length)
    for (let i = 0; i < values.length; i += 4) {
      q.fromArray(values, i)
      q.premultiply(restInv)          // the turn away from the source rest pose
      if (flip < 0) q.set(-q.x, q.y, q.z, q.w)  // VRM 0.x mirrors its bone-local X
      q.normalize()
      q.toArray(out, i)
    }
    // Binding by uuid: the tracks point at the very node the bone is, not at a name
    // another model might also use.
    tracks.push(new THREE.QuaternionKeyframeTrack(`${target.uuid}.quaternion`, times, out))
  }

  const duration = tracks.reduce((max, t) => Math.max(max, t.times[t.times.length - 1] || 0), 0)
  return { clip: new THREE.AnimationClip(clip.name || 'motion', duration, tracks), mapped: tracks.length, dropped }
}

/**
 * Read one motion file and prepare it for this body. `loop` decides whether the clip
 * repeats; a one-shot clip reports `finished` so the caller can go back to the pose
 * the body was standing in.
 */
export async function loadMotion(
  bytes: unknown, ext: string, vrm: VRM, flip: number, loop: boolean, fallbackName = ''
): Promise<MotionLoad> {
  const buffer = bytesToArrayBuffer(bytes)
  const lower = String(ext || '').toLowerCase()
  const parsed = lower === '.fbx' ? parseFbx(buffer) : await parseGltf(buffer)
  if (parsed.error) {
    return { ok: false, error: `That file could not be opened: ${parsed.error.slice(0, 120)}` }
  }
  if (!parsed.animations.length) {
    return { ok: false, error: lower === '.fbx'
      ? 'That FBX has no animation in it. In Mixamo, download with "Animation only" or a character that carries the take.'
      : 'That file has no animation in it.' }
  }

  // A Mixamo FBX carries one take; a glTF may carry several, so take the longest.
  const best = [...parsed.animations].sort((a, b) => b.duration - a.duration)[0]
  const built = retarget(parsed.scene, best, vrm, flip)
  if (!built.mapped) {
    return { ok: false, error: 'No humanoid bones were recognised in that animation. A Mixamo character animation, or any humanoid FBX/glTF rig, works.' }
  }

  const mixer = new THREE.AnimationMixer(vrm.scene)
  const action = mixer.clipAction(built.clip)
  action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1)
  action.clampWhenFinished = !loop
  action.play()

  // A Mixamo export names its take "mixamo.com", which says nothing to the user; the
  // name of the file they chose is the real label in that case.
  const named = String(best.name || '').trim()
  const generic = !named || /mixamo\.com|armature|layer\s*\d+/i.test(named)

  const player: MotionPlayer = {
    label: generic ? (fallbackName || 'Motion') : named,
    report: { mapped: built.mapped, duration: Math.round(built.clip.duration * 10) / 10, dropped: built.dropped },
    finished: false,
    update(dt: number) {
      if (player.finished) return
      mixer.update(dt)
      if (!loop && built.clip.duration > 0 && action.time >= built.clip.duration - 1e-4) player.finished = true
    },
    stop() {
      mixer.stopAllAction()
      player.finished = true
    },
  }
  return { ok: true, player }
}
