import { useEffect, useRef, useState } from "react";
import { Download, Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/primitives";
import { doctorVoiceCallsApi, formatApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

function formatClock(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function CallRecordingPlayer({
  callId,
  hasRecording,
  className,
}: {
  callId: string;
  hasRecording: boolean;
  className?: string;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    if (!hasRecording) {
      setObjectUrl(null);
      setError("");
      setLoading(false);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    setLoading(true);
    setError("");
    setObjectUrl(null);
    setPlaying(false);
    setCurrent(0);
    setDuration(0);

    void doctorVoiceCallsApi
      .getRecordingObjectUrl(callId)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        createdUrl = url;
        setObjectUrl(url);
      })
      .catch((err) => {
        if (!cancelled) setError(formatApiError(err, "Unable to load this recording."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [callId, hasRecording]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTime = () => setCurrent(audio.currentTime);
    const onMeta = () => setDuration(audio.duration || 0);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => setPlaying(false);

    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("loadedmetadata", onMeta);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", onEnded);
    return () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("loadedmetadata", onMeta);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("ended", onEnded);
    };
  }, [objectUrl]);

  async function togglePlay() {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      try {
        await audio.play();
      } catch {
        setError("Unable to play this recording.");
      }
    } else {
      audio.pause();
    }
  }

  function seek(value: number) {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(value)) return;
    audio.currentTime = value;
    setCurrent(value);
  }

  if (!hasRecording) {
    return (
      <div className={cn("rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 p-5", className)}>
        <p className="text-sm text-muted-foreground">
          No recording is available for this call yet. Recordings appear after Synthflow finishes
          uploading the call audio.
        </p>
      </div>
    );
  }

  const progress = duration > 0 ? (current / duration) * 100 : 0;

  return (
    <div className={cn("rounded-2xl border border-sky-100 bg-white p-5 shadow-sm", className)}>
      <div className="mb-4 flex items-center gap-2">
        <div className="grid size-9 place-items-center rounded-xl bg-blue-50 text-blue-700">
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </div>
        <div>
          <p className="text-sm font-semibold text-foreground">Recording</p>
          <p className="text-xs text-muted-foreground">Secure clinic playback</p>
        </div>
      </div>

      {objectUrl ? <audio ref={audioRef} src={objectUrl} preload="metadata" className="hidden" /> : null}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void togglePlay()}
          disabled={!objectUrl || loading}
          className="grid size-12 shrink-0 place-items-center rounded-full bg-blue-700 text-white shadow-md shadow-blue-700/20 transition hover:bg-blue-800 disabled:opacity-50"
          aria-label={playing ? "Pause recording" : "Play recording"}
        >
          {playing ? <Pause className="size-5" fill="currentColor" /> : <Play className="size-5 translate-x-0.5" fill="currentColor" />}
        </button>

        <div className="min-w-0 flex-1 space-y-2">
          <input
            type="range"
            min={0}
            max={duration || 0}
            step={0.1}
            value={Math.min(current, duration || 0)}
            onChange={(e) => seek(Number(e.target.value))}
            disabled={!objectUrl || !duration}
            className="h-2 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-blue-700 disabled:opacity-50"
            style={{
              background: `linear-gradient(to right, #1D4ED8 ${progress}%, #E2E8F0 ${progress}%)`,
            }}
            aria-label="Recording progress"
          />
          <div className="flex justify-between text-[12px] font-medium text-slate-500">
            <span>{formatClock(current)}</span>
            <span>{duration ? formatClock(duration) : "–:––"}</span>
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {objectUrl ? (
          <a href={objectUrl} download={`call-${callId}.mp3`}>
            <Button type="button" variant="outline" size="sm">
              <Download className="size-3.5" />
              Download recording
            </Button>
          </a>
        ) : null}
        {loading ? <p className="text-xs text-muted-foreground">Preparing secure playback…</p> : null}
      </div>

      {error ? <p className="mt-3 text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
