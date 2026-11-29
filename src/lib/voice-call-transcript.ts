export type TranscriptSpeaker = "ai" | "patient" | "unknown";

export type TranscriptMessage = {
  id: string;
  speaker: TranscriptSpeaker;
  label: string;
  text: string;
  timestamp?: string;
};

const AI_LABELS = /^(agent|ai|assistant|bot|receptionist|ai receptionist|system)$/i;
const PATIENT_LABELS = /^(caller|patient|user|human|customer|client)$/i;

function classifySpeaker(raw: string): { speaker: TranscriptSpeaker; label: string } {
  const value = raw.trim();
  if (AI_LABELS.test(value)) return { speaker: "ai", label: "AI Receptionist" };
  if (PATIENT_LABELS.test(value)) return { speaker: "patient", label: "Patient" };
  if (/assistant|agent|bot|receptionist/i.test(value)) {
    return { speaker: "ai", label: "AI Receptionist" };
  }
  if (/caller|patient|user|human|customer/i.test(value)) {
    return { speaker: "patient", label: "Patient" };
  }
  return { speaker: "unknown", label: value || "Speaker" };
}

/**
 * Parse Synthflow / stored call transcripts into chat turns.
 * Supports common formats without inventing content:
 * - "Agent: hello\nCaller: hi"
 * - "[00:12] Agent: hello"
 * - "Agent [00:12]: hello"
 * - plain paragraphs as unknown speaker turns
 */
export function parseCallTranscript(transcript: string): TranscriptMessage[] {
  const raw = transcript.replace(/\r\n/g, "\n").trim();
  if (!raw) return [];

  const lines = raw.split("\n").map((line) => line.trim()).filter(Boolean);
  const messages: TranscriptMessage[] = [];

  const push = (speakerRaw: string, text: string, timestamp?: string) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    const { speaker, label } = classifySpeaker(speakerRaw);
    const prev = messages[messages.length - 1];
    if (prev && prev.speaker === speaker && !timestamp && !prev.timestamp) {
      prev.text = `${prev.text}\n${cleaned}`;
      return;
    }
    messages.push({
      id: `msg-${messages.length + 1}`,
      speaker,
      label,
      text: cleaned,
      timestamp,
    });
  };

  for (const line of lines) {
    const bracketSpeaker = line.match(
      /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*([A-Za-z][A-Za-z\s/_-]{0,40})\s*[:|-]\s*(.+)$/,
    );
    if (bracketSpeaker) {
      push(bracketSpeaker[2]!, bracketSpeaker[3]!, bracketSpeaker[1]);
      continue;
    }

    const speakerTime = line.match(
      /^([A-Za-z][A-Za-z\s/_-]{0,40})\s*\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*[:|-]\s*(.+)$/,
    );
    if (speakerTime) {
      push(speakerTime[1]!, speakerTime[3]!, speakerTime[2]);
      continue;
    }

    const labeled = line.match(/^([A-Za-z][A-Za-z\s/_-]{0,40})\s*[:|-]\s*(.+)$/);
    if (labeled) {
      push(labeled[1]!, labeled[2]!);
      continue;
    }

    if (messages.length) {
      const prev = messages[messages.length - 1]!;
      prev.text = `${prev.text}\n${line}`;
    } else {
      push("Speaker", line);
    }
  }

  return messages;
}
