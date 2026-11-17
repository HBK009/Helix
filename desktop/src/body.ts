// Helix - the body on screen
//
// One renderer for the VRM character Helix wears, used by the desktop window (the
// Avatar page and the presence beside the chat) and by the desktop companion window
// (public/pet.html, built from pet-form.ts). The rules are the same everywhere: the
// model arrives through the bridge as bytes, the page owns lighting and framing, and
// the body itself owns breathing, blinking, gaze, gestures, clips and a mouth that
// follows the voice.
//
// This module is deliberately free of React and of any page: it takes a DOM element
// and plain callbacks, so both windows can drive it without sharing a component tree.
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm'
import { GESTURES, GESTURE_BONES, sampleGesture, type Gesture, type GestureId, type Pose } from './gestures'
import { loadMotion, type MotionPlayer } from './motion'

/** What the body is doing, as the rest of the app already names it. */
export type BodyState = 'idle' | 'listening' | 'thinking' | 'speaking'

/** Where the mouth gets its opening from. `measured()` is false when no clip is behind the sound. */
export interface BodyMouth {
  measured(): boolean
  level(): number
}

/** A clip to play, and whether it repeats. */
export interface MotionChoice { id: string; loop: boolean }

export interface BodyStatus { status: 'loading' | 'ready' | 'error'; message?: string }

export interface BodyOptions {
  /** The element the canvas fills. */
  host: HTMLElement
  /** Which avatar library entry to wear. */
  id: string
  /** Reads the model bytes. The page cannot fetch from file://, so it goes through the bridge. */
  readAvatar: (id: string) => Promise<{ success: boolean; bytes?: unknown; error?: string }>
  /** Reads an animation clip. Without it, clips are simply not offered. */
  readMotion?: (id: string) => Promise<{ success: boolean; bytes?: unknown; motion?: { ext?: string; name?: string }; error?: string }>
  /** 'portrait' frames head to waist; 'full' shows the whole figure, so a bow reads. */
  framing?: 'portrait' | 'full'
  /** How loud the voice is right now. */
  mouth?: BodyMouth
  /** True when the user has asked for reduced motion. */
  calm?: () => boolean
  onStatus?: (status: BodyStatus) => void
  /** What the body is doing with a clip, for the caption under it. */
  onMotionNote?: (note: string) => void
  onMotionEnd?: () => void
}

export interface BodyHandle {
  setState(state: BodyState): void
  /** Play a keyframed gesture by name. Returns false for a name the body does not know. */
  playGesture(id: string): boolean
  /** Start a clip, or stop the current one with null. */
  playMotion(choice: MotionChoice | null): void
  dispose(): void
}

// Every joint a clip can reach. Feet and toes are here so a finished animation can be
// put back exactly where the body was standing, not left with one foot turned.
const POSE_BONES = [...GESTURE_BONES, 'leftFoot', 'rightFoot', 'leftToes', 'rightToes'] as const

// A soft blob under the body. It is the cheapest thing that stops a model looking
// pasted onto the page: a shadow only where it touches the floor, and none of the
// cost or the artefacts of a real shadow map.
function contactShadowTexture(): THREE.Texture | null {
  if (typeof document === 'undefined') return null
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  gradient.addColorStop(0, 'rgba(3,8,18,0.6)')
  gradient.addColorStop(0.55, 'rgba(3,8,18,0.26)')
  gradient.addColorStop(1, 'rgba(3,8,18,0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, size, size)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function bytesOf(data: unknown): ArrayBuffer {
  const b = data instanceof Uint8Array ? data : new Uint8Array((data as ArrayLike<number>) || [])
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

export function createBody(opts: BodyOptions): BodyHandle {
  const { host } = opts
  const framing = opts.framing || 'portrait'
  const calm = opts.calm || (() => false)

  let disposed = false
  let frame = 0
  let vrm: VRM | null = null
  let player: MotionPlayer | null = null
  let motionEnded = false
  let state: BodyState = 'idle'
  let flip = 1
  let playing: { gesture: Gesture; startedAt: number } | null = null

  const rest = new Map<string, [number, number, number]>()
  const nodes = new Map<string, THREE.Object3D>()
  // The body's own measurements, taken once it is standing on the floor. They let the
  // weight and the shadow be in proportion to this model rather than to a guess.
  let hipsBase: THREE.Vector3 | null = null
  let bodyHeight = 1.4
  let bodyWidth = 0.5
  let contact: THREE.Mesh | null = null

  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
  } catch {
    opts.onStatus?.({ status: 'error', message: 'This PC could not open a 3D view.' })
    return { setState() {}, playGesture: () => false, playMotion() {}, dispose() {} }
  }

  opts.onStatus?.({ status: 'loading' })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 40)
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  // Filmic tone mapping keeps bright hair and skin from clipping to white, which is
  // what made every model look like flat cut-out art beside the page it sits on.
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.04
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%'
  host.appendChild(renderer.domElement)

  scene.add(new THREE.HemisphereLight(0xdbe8ff, 0x2a3648, 2.4))
  const key = new THREE.DirectionalLight(0xffffff, 1.9)
  key.position.set(1.2, 2.2, 2.4)
  scene.add(key)
  const fill = new THREE.DirectionalLight(0x9dc4ff, 0.9)
  fill.position.set(-1.8, 1.2, -1.4)
  scene.add(fill)
  // Where the eyes aim. Moving it is what makes the head look at the cursor.
  const gaze = new THREE.Object3D()
  scene.add(gaze)

  const pointer = { x: 0, y: 0 }
  const onMove = (e: PointerEvent) => {
    const r = host.getBoundingClientRect()
    pointer.x = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 2
    pointer.y = ((e.clientY - r.top) / Math.max(1, r.height) - 0.5) * 2
  }
  const onLeave = () => { pointer.x = 0; pointer.y = 0 }
  host.addEventListener('pointermove', onMove)
  host.addEventListener('pointerleave', onLeave)

  const frameModel = () => {
    if (!vrm) return
    const box = new THREE.Box3().setFromObject(vrm.scene)
    const size = new THREE.Vector3(); box.getSize(size)
    if (!Number.isFinite(size.y) || size.y <= 0) return
    const top = box.max.y
    // A portrait runs head down to about the waist, whatever the model's own scale is.
    // The whole figure is framed instead when a bow or a curtsey has to be visible.
    const bottom = framing === 'full' ? box.min.y : top - Math.max(0.4, size.y) * 0.52
    const focusH = top - bottom
    const centerY = framing === 'full' ? (top + bottom) / 2 : (top + bottom) / 2 + Math.max(0.4, size.y) * 0.05
    const vFov = (camera.fov * Math.PI) / 180
    const distV = focusH / 2 / Math.tan(vFov / 2)
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.2, camera.aspect))
    // Shoulders, not the arm span: a T-posed model would otherwise be pushed far away.
    const bodyW = Math.min(size.x, Math.max(0.3, size.y * 0.42))
    const distH = (bodyW * 0.68) / Math.tan(hFov / 2)
    const dist = Math.max(distV, distH) * (framing === 'full' ? 1.16 : 1.42)
    camera.position.set(0, centerY + focusH * 0.05, dist)
    camera.lookAt(0, centerY, 0)
    gaze.position.set(0, top - size.y * 0.075, Math.max(0.6, dist * 0.75))
  }

  const resize = () => {
    const w = Math.max(1, host.clientWidth)
    const h = Math.max(1, host.clientHeight)
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    frameModel()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  resize()

  opts.readAvatar(opts.id).then((res) => {
    if (disposed) return
    if (!res?.success) { opts.onStatus?.({ status: 'error', message: res?.error || 'Could not open that avatar.' }); return }
    const loader = new GLTFLoader()
    loader.register((parser) => new VRMLoaderPlugin(parser))
    try {
      loader.parse(bytesOf(res.bytes), '', (gltf) => {
        if (disposed) return
        const model = gltf.userData.vrm as VRM | undefined
        if (!model) { opts.onStatus?.({ status: 'error', message: 'That file is a 3D model, but not a VRM avatar.' }); return }
        VRMUtils.rotateVRM0(model)
        model.scene.traverse((o) => { o.frustumCulled = false })
        scene.add(model.scene)
        // Every VRM arrives at its own origin, often with its feet below it. Stand it
        // on y = 0 first, so the framing, the shadow and the gestures all agree on
        // where the floor is instead of each assuming something different.
        model.scene.updateMatrixWorld(true)
        const raw = new THREE.Box3().setFromObject(model.scene)
        if (Number.isFinite(raw.min.y)) model.scene.position.y -= raw.min.y
        model.scene.updateMatrixWorld(true)
        const bounds = new THREE.Box3().setFromObject(model.scene)
        const span = new THREE.Vector3()
        bounds.getSize(span)
        bodyHeight = Math.max(0.6, span.y)
        // Shoulders, not an outstretched arm span, for anything that scales with width.
        bodyWidth = Math.max(0.25, Math.min(span.x, span.y * 0.6))
        const shadowTexture = contactShadowTexture()
        if (shadowTexture) {
          contact = new THREE.Mesh(
            new THREE.CircleGeometry(bodyWidth * 1.1, 32),
            new THREE.MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false, opacity: 0.9 })
          )
          contact.rotation.x = -Math.PI / 2
          contact.position.y = 0.004
          contact.renderOrder = -1
          scene.add(contact)
        }
        // VRM models arrive T-posed. Relax the arms into a natural A-pose so the
        // character stands like a person and is framed at a readable size. That pose
        // is kept as the rest the gestures are added to.
        flip = model.meta?.metaVersion === '0' ? -1 : 1
        for (const name of POSE_BONES) {
          const bone = model.humanoid?.getNormalizedBoneNode(name)
          if (!bone) continue
          if (name === 'leftUpperArm') bone.rotation.z = -1.15 * flip
          if (name === 'rightUpperArm') bone.rotation.z = 1.15 * flip
          if (name === 'leftLowerArm') bone.rotation.z = -0.25 * flip
          if (name === 'rightLowerArm') bone.rotation.z = 0.25 * flip
          rest.set(name, [bone.rotation.x, bone.rotation.y, bone.rotation.z])
          nodes.set(name, bone)
        }
        const hipsNode = nodes.get('hips')
        if (hipsNode) hipsBase = hipsNode.position.clone()
        if (model.lookAt) model.lookAt.target = gaze
        vrm = model
        frameModel()
        opts.onStatus?.({ status: 'ready' })
      }, (err) => {
        if (disposed) return
        opts.onStatus?.({ status: 'error', message: `Could not read that model: ${String((err as unknown as Error)?.message || err).slice(0, 120)}` })
      })
    } catch (e) {
      opts.onStatus?.({ status: 'error', message: `Could not read that model: ${String((e as Error)?.message || e).slice(0, 120)}` })
    }
  }).catch(() => { if (!disposed) opts.onStatus?.({ status: 'error', message: 'Could not read that avatar.' }) })

  // Used to add a small rotation on top of whatever the bones already hold.
  const addQ = new THREE.Quaternion()
  const addE = new THREE.Euler()

  let last = performance.now()
  let time = 0
  let lookYaw = 0
  let lookPitch = 0
  // What the body is easing toward. A state change is a turn, not a cut.
  let smoothTilt = 0
  let smoothNod = 0
  let smoothSway = 1
  let smoothMood = 0.12
  let mouth = 0
  let nextBlink = 2
  let blinkAt = -1

  const express = (name: string, weight: number) => {
    try { vrm?.expressionManager?.setValue(name, weight) } catch { /* this model has no such expression */ }
  }

  const tick = () => {
    if (disposed) return
    frame = requestAnimationFrame(tick)
    // A window nobody can see (minimised, or behind another window) has nothing to
    // show: the frame is skipped rather than paying for a render no one sees.
    if (document.hidden) { last = performance.now(); return }
    const now = performance.now()
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))
    last = now
    time += dt
    if (!vrm) { renderer.render(scene, camera); return }

    const s = state
    const slow = calm()
    const ease = Math.min(1, dt * 6)

    // Gaze and head: the character follows the cursor, with the tiny corrections a
    // person makes when they are not looking at anything in particular, then leans
    // into the state.
    const saccade = Math.sin(time * 0.83) * 0.018 + Math.sin(time * 1.9 + 1.1) * 0.009
    lookYaw += (pointer.x * 0.42 + saccade - lookYaw) * ease
    lookPitch += (-pointer.y * 0.26 - lookPitch) * ease

    // The state is a target the body eases toward, not a pose it is switched into:
    // idle to thinking used to jerk the head because the new angles were applied on
    // the very next frame.
    let targetTilt = 0
    let targetNod = 0
    let targetSway = 1
    let targetMood = 0.12
    if (s === 'listening') { targetTilt = 0.075; targetNod = -0.03; targetSway = 0.4; targetMood = 0.2 }
    else if (s === 'thinking') { targetTilt = -0.06; targetNod = -0.07; targetSway = 1.35; targetMood = 0.05 }
    else if (s === 'speaking') { targetTilt = 0; targetNod = 0; targetSway = 0.8; targetMood = 0.3 }
    const follow = Math.min(1, dt * 5.5)
    smoothTilt += (targetTilt - smoothTilt) * follow
    smoothNod += (targetNod - smoothNod) * follow
    smoothSway += (targetSway - smoothSway) * follow
    smoothMood += (targetMood - smoothMood) * follow
    const tilt = smoothTilt + (s === 'speaking' ? Math.sin(time * 2.1) * 0.02 : 0)
    const nod = smoothNod + (s === 'speaking' ? Math.sin(time * 5.2) * 0.022 : 0)
    const sway = Math.sin(time * 0.5) * 0.028 * smoothSway * (slow ? 0.3 : 1)
    const mood = smoothMood

    // A gesture, blended over the rest pose. Reduced motion keeps the meaning and
    // takes most of the movement out of it.
    let pose: Pose | null = null
    if (playing) {
      const progress = (now - playing.startedAt) / 1000 / playing.gesture.duration
      if (progress >= 1) playing = null
      else pose = sampleGesture(playing.gesture, progress)
    }
    const amp = slow ? 0.6 : 1
    const delta = (name: string): [number, number, number] => {
      const d = pose?.bones?.[name]
      return d ? [d[0] * flip * amp, d[1] * amp, d[2] * flip * amp] : [0, 0, 0]
    }

    // A clip that is playing owns the bones this frame; with none, the body stands in
    // its rest pose. Either way breathing, gaze and a gesture are then added as small
    // turns on top, so a wave still reads while a dance is running.
    if (player) {
      player.update(dt)
      if (player.finished && !motionEnded) { motionEnded = true; opts.onMotionEnd?.() }
    }
    if (!player || player.finished) {
      for (const [name, bone] of nodes) {
        const r = rest.get(name)
        if (r) bone.rotation.set(r[0], r[1], r[2])
      }
    }
    const lean = (bone: THREE.Object3D, x: number, y: number, z: number) => {
      if (!x && !y && !z) return
      addQ.setFromEuler(addE.set(x, y, z))
      bone.quaternion.multiply(addQ)
    }
    for (const [name, bone] of nodes) {
      if (name === 'head') continue
      const d = delta(name)
      // Breathing on the chest, then whatever the gesture adds to it.
      const breathe = name === 'chest' ? Math.sin(time * 1.5) * (slow ? 0.004 : 0.011) : 0
      lean(bone, d[0], d[1], breathe + d[2])
    }

    // The head also follows the cursor, and a gesture leans it further.

    // The pelvis carries the body. Before this, every idle motion and every gesture
    // was rotation above the hips, so the figure pivoted like a mannequin on a pole:
    // the knees bent without the body lowering, which lifted the feet off the floor.
    const hipsNode = nodes.get('hips')
    if (hipsNode && hipsBase) {
      const legBend = Math.max(0, -(delta('leftLowerLeg')[0] + delta('rightLowerLeg')[0]) / 2)
      // Bending a knee shortens the leg, so the hips drop by the same amount rather
      // than the feet being dragged upward by it.
      const drop = Math.min(0.17, legBend * bodyHeight * 0.24)
      const breath = Math.sin(time * 0.9) * bodyHeight * 0.0035 * (slow ? 0.4 : 1)
      const drift = Math.sin(time * 0.37 + 0.6) * bodyWidth * 0.05 * (slow ? 0.3 : 1)
      hipsNode.position.set(hipsBase.x + drift, hipsBase.y + breath - drop, hipsBase.z)
      // A small turn of the pelvis with the weight. The spine above it counters it, so
      // the shoulders stay level while the hips move.
      lean(hipsNode, 0, 0, -drift * 2.4)
      const spine = nodes.get('spine')
      if (spine) lean(spine, 0, 0, drift * 1.1)
    }

    const headNode = nodes.get('head')
    if (headNode) {
      const h = delta('head')
      lean(headNode, lookPitch + nod + h[0], lookYaw + sway + h[1], tilt + sway * 0.5 + h[2])
    }

    // Blinking: a short close every few seconds, on top of whatever else is showing,
    // and now and then a second one straight after, the way people actually blink.
    if (time > nextBlink && blinkAt < 0) blinkAt = time
    let blink = 0
    if (blinkAt >= 0) {
      const p = (time - blinkAt) / 0.16
      blink = p >= 1 ? 0 : Math.sin(Math.max(0, p) * Math.PI)
      if (p >= 1) {
        blinkAt = -1
        nextBlink = time + 2.4 + Math.random() * 4
        if (Math.random() < 0.18) nextBlink = time + 0.26
      }
    }

    // The mouth follows the voice itself when the clip could be measured. A voice with
    // no clip behind it (the system voice) gets a small, even movement, and nothing at
    // all outside the speaking state: the avatar only talks while it is speaking.
    const meter = opts.mouth
    const target = s !== 'speaking' ? 0
      : meter && meter.measured() ? 0.05 + meter.level() * 0.9
        : 0.08 + 0.26 * Math.abs(Math.sin(time * 9.5))
    // Opening is quicker than closing: a jaw drops on the syllable and comes back
    // slower, which is most of what makes it read as speech rather than a flap.
    mouth += (target - mouth) * Math.min(1, dt * (target > mouth ? 30 : 17))

    const face = pose?.face || {}
    express('blink', blink)
    express('aa', mouth)
    express('happy', face.happy ?? mood)
    express('angry', face.angry ?? 0)
    express('sad', face.sad ?? 0)
    express('relaxed', face.relaxed ?? (s === 'listening' ? 0.22 : 0))

    vrm.update(dt)
    renderer.render(scene, camera)
  }
  tick()

  const handle: BodyHandle = {
    setState(next) { state = next },
    playGesture(id) {
      const gesture = GESTURES[id as GestureId]
      if (!gesture) return false
      playing = { gesture, startedAt: performance.now() }
      return true
    },
    playMotion(choice) {
      const read = opts.readMotion
      if (!vrm || !read) return
      player?.stop()
      player = null
      motionEnded = false
      opts.onMotionNote?.('')
      if (!choice) return
      opts.onMotionNote?.('Reading the motion…')
      read(choice.id).then((res) => {
        if (disposed || !vrm) return
        if (!res?.success) { opts.onMotionNote?.(res?.error || 'Could not read that motion.'); return }
        return loadMotion(res.bytes, res.motion?.ext || '', vrm, vrm.meta?.metaVersion === '0' ? -1 : 1, choice.loop, res.motion?.name || '')
          .then((out) => {
            if (disposed || !vrm) return
            if (!out.ok) { opts.onMotionNote?.(out.error); return }
            player = out.player
            opts.onMotionNote?.(`${out.player.label} · ${out.player.report.duration}s`)
          })
      }).catch(() => { if (!disposed) opts.onMotionNote?.('Could not read that motion.') })
    },
    dispose() {
      disposed = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      host.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', onLeave)
      player?.stop()
      player = null
      if (vrm) {
        scene.remove(vrm.scene)
        VRMUtils.deepDispose(vrm.scene)
        vrm = null
      }
      if (contact) {
        scene.remove(contact)
        contact.geometry.dispose()
        const material = contact.material as THREE.MeshBasicMaterial
        material.map?.dispose()
        material.dispose()
        contact = null
      }
      renderer.dispose()
      renderer.forceContextLoss()
      renderer.domElement.remove()
    }
  }
  return handle
}
