import { useEffect, useRef, useState } from "react"
import { ArrowRight, Headphones, Pause, Play, RotateCcw } from "lucide-react"
import { SIGN_UP_URL } from "../lib/app"

const DEMO_AUDIO_SRC = "/audio/demo-call.mp3"

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00"
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs.toString().padStart(2, "0")}`
}

export default function Hero() {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [hasStarted, setHasStarted] = useState(false)
  const [isEnded, setIsEnded] = useState(false)
  const [progress, setProgress] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [error, setError] = useState("")

  useEffect(() => {
    const audio = new Audio(DEMO_AUDIO_SRC)
    audio.preload = "metadata"
    audioRef.current = audio

    const onTimeUpdate = () => {
      const total = audio.duration || 0
      setCurrentTime(audio.currentTime)
      setDuration(total)
      setProgress(total > 0 ? (audio.currentTime / total) * 100 : 0)
    }
    const onLoaded = () => setDuration(audio.duration || 0)
    const onPlay = () => {
      setIsPlaying(true)
      setIsEnded(false)
      setError("")
    }
    const onPause = () => setIsPlaying(false)
    const onEnded = () => {
      setIsPlaying(false)
      setIsEnded(true)
      setProgress(100)
    }
    const onError = () => {
      setIsPlaying(false)
      setError("Unable to play the demo recording. Please try again.")
    }

    audio.addEventListener("timeupdate", onTimeUpdate)
    audio.addEventListener("loadedmetadata", onLoaded)
    audio.addEventListener("play", onPlay)
    audio.addEventListener("pause", onPause)
    audio.addEventListener("ended", onEnded)
    audio.addEventListener("error", onError)

    return () => {
      audio.pause()
      audio.removeEventListener("timeupdate", onTimeUpdate)
      audio.removeEventListener("loadedmetadata", onLoaded)
      audio.removeEventListener("play", onPlay)
      audio.removeEventListener("pause", onPause)
      audio.removeEventListener("ended", onEnded)
      audio.removeEventListener("error", onError)
      audioRef.current = null
    }
  }, [])

  async function playDemo() {
    const audio = audioRef.current
    if (!audio) return

    // Single shared instance — never start a second overlapping stream.
    if (!audio.paused) {
      audio.pause()
      return
    }

    if (isEnded || audio.ended) {
      audio.currentTime = 0
      setIsEnded(false)
      setProgress(0)
    }

    setHasStarted(true)
    setError("")
    try {
      await audio.play()
    } catch {
      setError("Tap again to play the demo — browsers may require a direct interaction.")
    }
  }

  function replayDemo() {
    const audio = audioRef.current
    if (!audio) return
    audio.pause()
    audio.currentTime = 0
    setIsEnded(false)
    setProgress(0)
    setCurrentTime(0)
    void audio.play().catch(() => {
      setError("Unable to replay the demo recording.")
    })
    setHasStarted(true)
  }

  const label = isPlaying
    ? "Pause demo"
    : isEnded
      ? "Replay demo"
      : hasStarted
        ? "Resume demo"
        : "Listen to AI Demo"

  const Icon = isPlaying ? Pause : isEnded ? RotateCcw : hasStarted ? Play : Headphones

  return (
    <>
      <section className="hero-banner" id="hero-banner">
        <div className="container">
          <div className="hero-banner-content">
            <h1 className="hero-banner-title">
              AI phone receptionist
              <br />
              for modern clinics
            </h1>
            <p className="hero-banner-description">
              Answer patient calls, book from your real availability, and confirm visits with email OTP
              all managed through your doctor portal.
            </p>
            <div className="hero-banner-actions">
              <a href={SIGN_UP_URL} className="btn btn-hero-primary">
                Get started
                <ArrowRight size={18} aria-hidden />
              </a>
              <button
                type="button"
                className={`btn btn-hero-secondary${isPlaying ? " is-playing" : ""}`}
                onClick={() => void playDemo()}
                aria-pressed={isPlaying}
                aria-label={label}
              >
                <Icon size={18} aria-hidden />
                {label}
              </button>
              {hasStarted && !isEnded ? (
                <button
                  type="button"
                  className="btn btn-hero-replay"
                  onClick={replayDemo}
                  aria-label="Replay demo from the start"
                  title="Replay from start"
                >
                  <RotateCcw size={16} aria-hidden />
                  <span className="sr-only">Replay</span>
                </button>
              ) : null}
            </div>

            {hasStarted ? (
              <div className="hero-demo-player" aria-live="polite">
                <div className="hero-demo-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}>
                  <span style={{ width: `${progress}%` }} />
                </div>
                <div className="hero-demo-meta">
                  <span>{formatTime(currentTime)}</span>
                  <span>{duration ? formatTime(duration) : "–:––"}</span>
                </div>
              </div>
            ) : null}

            {error ? <p className="hero-demo-error">{error}</p> : null}
          </div>
        </div>
      </section>

      <section className="hero-laptop" id="hero-laptop">
        <div className="container">
          <img
            src="/images/laptop.png"
            alt="AI Receptionist on a laptop"
            className="hero-laptop-img"
            id="hero-laptop-img"
          />
        </div>
      </section>
    </>
  )
}
