/** The focus/break pairs offered in the Focus pane. */
export const POMODORO_PRESETS = [
  { label: "25 / 5", focusMin: 25, breakMin: 5 },
  { label: "50 / 10", focusMin: 50, breakMin: 10 },
  { label: "15 / 3", focusMin: 15, breakMin: 3 },
] as const;

type PomodoroPreset = (typeof POMODORO_PRESETS)[number];

export type PomodoroMode = "focus" | "break";

/** A persisted index can outlive a preset list change; fall back safely. */
export function pomodoroPreset(index: number): PomodoroPreset {
  return POMODORO_PRESETS[index] ?? POMODORO_PRESETS[0];
}

/** The preset a duration came from, so a start and its auto-next agree. */
export function presetForStart(
  minutes: number,
  mode: PomodoroMode,
): number | undefined {
  const index = POMODORO_PRESETS.findIndex((item) =>
    mode === "focus" ? item.focusMin === minutes : item.breakMin === minutes,
  );
  return index >= 0 ? index : undefined;
}

/** The other half of a cycle, with the length that preset gives it. */
export function nextPomodoro(
  mode: PomodoroMode,
  preset: number,
): { mode: PomodoroMode; minutes: number } {
  const pair = pomodoroPreset(preset);
  return mode === "focus"
    ? { mode: "break", minutes: pair.breakMin }
    : { mode: "focus", minutes: pair.focusMin };
}

/**
 * What a finished phase becomes. The phase always advances; the option only
 * decides whether the next one starts running or waits at its full length.
 */
export function pomodoroCompletion(
  mode: PomodoroMode,
  preset: number,
  autoStartNext: boolean,
): {
  next: { mode: PomodoroMode; minutes: number };
  autoStart: boolean;
  cue: "focus-complete" | "break-complete";
  message: string;
} {
  const next = nextPomodoro(mode, preset);
  const focusDone = mode === "focus";
  const message = autoStartNext
    ? focusDone
      ? `Focus complete — ${next.minutes} minute break started.`
      : `Break over — ${next.minutes} minute focus started.`
    : focusDone
      ? `Focus complete — ${next.minutes} minute break ready.`
      : `Break over — ${next.minutes} minute focus ready.`;
  return {
    next,
    autoStart: autoStartNext,
    cue: focusDone ? "focus-complete" : "break-complete",
    message,
  };
}
