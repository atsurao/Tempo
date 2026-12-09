/**
 * Short synthesized cues for the moments worth hearing: the focus timer,
 * reminders, and completed tasks, habits and goals.
 *
 * Web Audio is used instead of audio files so the same code works in the
 * macOS webview and the iPhone app, and the bundle stays asset-free. The
 * context is created lazily and unlocked by the first pointer or key event,
 * which is what iOS requires before it will play anything.
 */
export type SoundName =
  | "timer-start"
  | "timer-pause"
  | "timer-reset"
  | "focus-complete"
  | "break-complete"
  | "task-complete"
  | "habit-complete"
  | "goal-complete"
  | "reminder"
  | "success"
  | "error";

interface Note {
  /** Offset from the start of the cue, in seconds. */
  at: number;
  freq: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
  /** Optional pitch bend at the end of the note. */
  glideTo?: number;
}

const PATTERNS: Record<SoundName, Note[]> = {
  "timer-start": [
    { at: 0, freq: 440, dur: 0.1, type: "triangle", gain: 0.32 },
    { at: 0.09, freq: 659.25, dur: 0.18, type: "triangle", gain: 0.36 },
  ],
  "timer-pause": [{ at: 0, freq: 329.63, dur: 0.16, type: "triangle", gain: 0.3 }],
  "timer-reset": [
    { at: 0, freq: 440, dur: 0.09, type: "triangle", gain: 0.28 },
    { at: 0.07, freq: 329.63, dur: 0.14, type: "triangle", gain: 0.28 },
  ],
  "focus-complete": [
    { at: 0, freq: 523.25, dur: 0.45, gain: 0.36 },
    { at: 0.13, freq: 659.25, dur: 0.45, gain: 0.34 },
    { at: 0.26, freq: 783.99, dur: 0.52, gain: 0.32 },
    { at: 0.4, freq: 1046.5, dur: 0.85, gain: 0.28 },
  ],
  "break-complete": [
    { at: 0, freq: 783.99, dur: 0.28, type: "triangle", gain: 0.32 },
    { at: 0.14, freq: 659.25, dur: 0.3, type: "triangle", gain: 0.32 },
    { at: 0.29, freq: 523.25, dur: 0.62, type: "triangle", gain: 0.34 },
  ],
  "task-complete": [
    { at: 0, freq: 880, dur: 0.12, type: "triangle", gain: 0.3 },
    { at: 0.09, freq: 1174.66, dur: 0.3, type: "triangle", gain: 0.26 },
  ],
  "habit-complete": [
    { at: 0, freq: 659.25, dur: 0.11, type: "triangle", gain: 0.3 },
    { at: 0.08, freq: 987.77, dur: 0.22, type: "triangle", gain: 0.28 },
  ],
  "goal-complete": [
    { at: 0, freq: 523.25, dur: 0.38, gain: 0.32 },
    { at: 0.11, freq: 659.25, dur: 0.38, gain: 0.32 },
    { at: 0.22, freq: 783.99, dur: 0.42, gain: 0.3 },
    { at: 0.34, freq: 1046.5, dur: 0.75, gain: 0.3 },
  ],
  reminder: [
    { at: 0, freq: 880, dur: 0.38, gain: 0.3 },
    { at: 0.2, freq: 1108.73, dur: 0.48, gain: 0.26 },
    { at: 0.56, freq: 880, dur: 0.36, gain: 0.28 },
    { at: 0.75, freq: 1108.73, dur: 0.56, gain: 0.24 },
  ],
  success: [
    { at: 0, freq: 659.25, dur: 0.16, type: "triangle", gain: 0.3 },
    { at: 0.11, freq: 880, dur: 0.3, type: "triangle", gain: 0.28 },
  ],
  error: [
    { at: 0, freq: 220, dur: 0.18, type: "triangle", gain: 0.28, glideTo: 164.81 },
    { at: 0.15, freq: 164.81, dur: 0.24, type: "triangle", gain: 0.24 },
  ],
};

let context: AudioContext | null = null;
let bus: GainNode | null = null;
let audioOn = true;

function audioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (context?.state === "closed") {
    context = null;
    bus = null;
  }
  if (context && bus) return context;

  const Ctor =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    context = new Ctor();
    bus = context.createGain();
    bus.gain.value = 0.18;
    bus.connect(context.destination);
  } catch {
    context = null;
    bus = null;
    return null;
  }
  return context;
}

/** The Settings switch gates every cue. */
export function setAudioEnabled(on: boolean): void {
  audioOn = on;
}

/**
 * Called from real gestures. iOS will not start an AudioContext outside one,
 * and an interruption can suspend it again later, so this resumes any state
 * that is not already running.
 */
export function unlockAudio(): void {
  const ctx = audioContext();
  if (!ctx || ctx.state === "running") return;
  void ctx.resume().catch(() => {
    /* the next gesture can try again */
  });
}

export function playSound(name: SoundName): void {
  if (!audioOn) return;
  const notes = PATTERNS[name];
  const ctx = audioContext();
  if (!notes || !ctx || !bus) return;

  if (ctx.state !== "running") {
    void ctx.resume().catch(() => {
      /* best effort; no cue is better than a broken one */
    });
  }

  const master = bus;

  const base = ctx.currentTime + 0.015;
  for (const note of notes) {
    const start = base + note.at;
    const end = start + note.dur;
    const oscillator = ctx.createOscillator();
    const envelope = ctx.createGain();
    oscillator.type = note.type ?? "sine";
    oscillator.frequency.setValueAtTime(note.freq, start);
    if (note.glideTo) {
      oscillator.frequency.exponentialRampToValueAtTime(note.glideTo, end);
    }

    const level = note.gain ?? 0.32;
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(level, start + 0.015);
    envelope.gain.exponentialRampToValueAtTime(0.0001, end);

    oscillator.connect(envelope);
    envelope.connect(master);
    oscillator.start(start);
    oscillator.stop(end + 0.02);
  }
}
