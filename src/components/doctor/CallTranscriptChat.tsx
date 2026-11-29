import { Bot, UserRound } from "lucide-react";
import { parseCallTranscript } from "@/lib/voice-call-transcript";
import { cn } from "@/lib/utils";

export function CallTranscriptChat({ transcript }: { transcript: string }) {
  const messages = parseCallTranscript(transcript);

  if (!messages.length) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 p-5">
        <p className="text-sm text-muted-foreground">No transcript available for this call.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-2xl border border-sky-100 bg-slate-50/40 p-4 sm:p-5">
      {messages.map((message) => {
        const isAi = message.speaker === "ai";
        const isPatient = message.speaker === "patient";

        return (
          <div
            key={message.id}
            className={cn(
              "flex gap-3",
              isAi ? "justify-start" : isPatient ? "justify-start" : "justify-start",
            )}
          >
            <div
              className={cn(
                "mt-0.5 grid size-9 shrink-0 place-items-center rounded-full",
                isAi
                  ? "bg-violet-100 text-violet-700"
                  : isPatient
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-slate-200 text-slate-600",
              )}
            >
              {isAi ? <Bot className="size-4" /> : <UserRound className="size-4" />}
            </div>

            <div className="min-w-0 max-w-[min(100%,42rem)] flex-1">
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    "text-[12px] font-semibold",
                    isAi ? "text-violet-700" : isPatient ? "text-emerald-700" : "text-slate-600",
                  )}
                >
                  {message.label}
                </span>
                {message.timestamp ? (
                  <span className="font-mono text-[11px] text-muted-foreground">{message.timestamp}</span>
                ) : null}
              </div>
              <div
                className={cn(
                  "rounded-2xl px-4 py-3 text-[13.5px] leading-relaxed text-slate-800 shadow-sm",
                  isAi
                    ? "rounded-tl-md bg-violet-50 ring-1 ring-violet-100"
                    : isPatient
                      ? "rounded-tl-md bg-emerald-50 ring-1 ring-emerald-100"
                      : "rounded-tl-md bg-white ring-1 ring-slate-200",
                )}
              >
                <p className="whitespace-pre-wrap">{message.text}</p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
