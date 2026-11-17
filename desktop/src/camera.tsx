import { useCallback, useEffect, useRef, useState } from 'react'
import { hx } from './bridge'
import { clock, useApp } from './state'
import { Button, Card, Empty, Icon, Kicker } from './ui'

// The camera is only ever opened from here, by a button press, and is switched off again when
// you leave the page, turn the permission off, or press Stop. Photos are taken in this window
// and a single picture is sent for description only when you press Analyze.
export function CameraPane() {
  const a = useApp()
  const allowed = a.settings.permissions.camera
  const video = useRef<HTMLVideoElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const [live, setLive] = useState(false)
  const [still, setStill] = useState<string | null>(null)
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<{ q: string; a: string; ts: number }[]>([])
  const { setCameraOn, toast } = a

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop())
    stream.current = null
    setLive(false)
    setCameraOn(false)
  }, [setCameraOn])

  useEffect(() => stop, [stop])                       // leaving the page turns the camera off
  useEffect(() => { if (!allowed) stop() }, [allowed, stop])

  const start = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
      stream.current = s
      if (video.current) { video.current.srcObject = s; await video.current.play().catch(() => {}) }
      setLive(true); setStill(null); setCameraOn(true)
    } catch {
      toast('I cannot reach the camera. Check that it is plugged in and that Windows allows camera access for desktop apps.', 'error')
    }
  }

  const snap = () => {
    const v = video.current
    if (!v || !v.videoWidth) { toast('The camera is still warming up. Try again in a second.'); return }
    const w = Math.min(1280, v.videoWidth)
    const h = Math.round((v.videoHeight * w) / v.videoWidth)
    const c = document.createElement('canvas')
    c.width = w; c.height = h
    c.getContext('2d')!.drawImage(v, 0, 0, w, h)
    setStill(c.toDataURL('image/jpeg', 0.85))
  }

  const analyze = async () => {
    if (!still) { toast('Take a photo first.'); return }
    setBusy(true)
    const r = await hx().desktopImageAnalyze(still, question)
    setBusy(false)
    if (r?.success) setResults((list) => [{ q: question || 'Describe the picture', a: r.text || '', ts: Date.now() }, ...list].slice(0, 6))
    else toast(r?.error || 'Could not analyze that photo', 'error')
  }

  if (!allowed) {
    return (
      <Card>
        <Kicker left="Camera" right="Off" />
        <div className="camera-off">
          <Icon name="Vision" size={26} />
          <h3>The camera is off.</h3>
          <p>Helix never uses it by itself. Turn it on here and it opens only when you press Start, and you will see a red “Camera on” light in the top bar while it is running.</p>
          <Button primary onClick={() => void a.save({ permissions: { camera: true } }, false)}>Allow the camera</Button>
        </div>
      </Card>
    )
  }

  return (
    <>
      <Card className="vision-main">
        <Kicker left="Camera" right={live ? 'Camera on' : 'Camera idle'} rightClass={live ? 'rec' : ''} />
        <div className="camera-view real-capture camera-live">
          <video ref={video} muted playsInline className={live && !still ? '' : 'hidden'} aria-label="Camera preview" />
          {still && <img src={still} alt="Photo just taken" />}
          {!live && !still && <div className="camera-copy"><span>CAMERA IDLE</span><h2>Show me something.</h2><p>Start the camera, take a photo, then ask about it.</p></div>}
        </div>
        <div className="ask-row">
          <input aria-label="Question about the photo" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ask about the photo, e.g. what component is this?" onKeyDown={(e) => e.key === 'Enter' && void analyze()} />
          {!live ? <Button onClick={() => void start()}><Icon name="Vision" size={13} /> Start camera</Button>
            : <><Button onClick={snap}>Take photo</Button><Button danger onClick={stop}>Stop camera</Button></>}
          <Button primary disabled={!still || busy} onClick={() => void analyze()}>{busy ? 'Looking…' : 'Analyze'}</Button>
        </div>
        <div className="detected"><span>One picture is sent to your vision model only when you press Analyze. Nothing is recorded or saved.</span></div>
      </Card>
      <Card>
        <Kicker left="What I saw" right={results.length ? `${results.length} photos` : ''} />
        {results.length === 0 ? <Empty>No photo analyzed yet.</Empty> : results.map((r) => <div key={r.ts} className="vision-result"><small>{clock(r.ts)} · {r.q}</small><p>{r.a}</p></div>)}
      </Card>
    </>
  )
}
