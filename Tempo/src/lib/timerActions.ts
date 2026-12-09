import { useUI } from "../store/ui";
import { presetForStart } from "./pomodoro";
import { playSound } from "./sound";

/**
 * Every user-initiated timer action goes through here, so its cue and its
 * preset stay together. The Focus pane, command palette and layout header all
 * start the same timer; without one path, a 25-minute start could inherit the
 * 15/3 preset and auto-advance to a 3-minute break.
 */
export function startTimerWithCue(
  minutes: number,
  mode: "focus" | "break",
  taskId: string | null = null,
): void {
  playSound("timer-start");
  useUI.getState().startTimer(minutes, mode, taskId, presetForStart(minutes, mode));
}

export function pauseTimerWithCue(): void {
  playSound("timer-pause");
  useUI.getState().pauseTimer();
}

export function resumeTimerWithCue(): void {
  playSound("timer-start");
  useUI.getState().resumeTimer();
}

export function resetTimerWithCue(): void {
  playSound("timer-reset");
  useUI.getState().resetTimer();
}
