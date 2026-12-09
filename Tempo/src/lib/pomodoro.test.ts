import { describe, expect, it } from "vitest";
import {
  nextPomodoro,
  pomodoroCompletion,
  pomodoroPreset,
  presetForStart,
} from "./pomodoro";

describe("pomodoro presets", () => {
  it("identifies the preset a duration belongs to", () => {
    expect(presetForStart(25, "focus")).toBe(0);
    expect(presetForStart(50, "focus")).toBe(1);
    expect(presetForStart(3, "break")).toBe(2);
    expect(presetForStart(30, "focus")).toBeUndefined();
    expect(presetForStart(25, "break")).toBeUndefined();
  });

  it("falls back safely for a stale persisted preset", () => {
    expect(pomodoroPreset(99)).toEqual(pomodoroPreset(0));
    expect(pomodoroPreset(-1)).toEqual(pomodoroPreset(0));
  });

  it("advances focus to break and break to focus with the same pair", () => {
    expect(nextPomodoro("focus", 0)).toEqual({ mode: "break", minutes: 5 });
    expect(nextPomodoro("break", 0)).toEqual({ mode: "focus", minutes: 25 });
    expect(nextPomodoro("focus", 2)).toEqual({ mode: "break", minutes: 3 });
    expect(nextPomodoro("break", 2)).toEqual({ mode: "focus", minutes: 15 });
  });

  it("always advances the phase, running only when auto-start is on", () => {
    expect(pomodoroCompletion("focus", 0, true)).toEqual({
      next: { mode: "break", minutes: 5 },
      autoStart: true,
      cue: "focus-complete",
      message: "Focus complete — 5 minute break started.",
    });
    expect(pomodoroCompletion("focus", 0, false)).toEqual({
      next: { mode: "break", minutes: 5 },
      autoStart: false,
      cue: "focus-complete",
      message: "Focus complete — 5 minute break ready.",
    });
    expect(pomodoroCompletion("break", 2, false)).toEqual({
      next: { mode: "focus", minutes: 15 },
      autoStart: false,
      cue: "break-complete",
      message: "Break over — 15 minute focus ready.",
    });
    expect(pomodoroCompletion("break", 2, true).message).toBe(
      "Break over — 15 minute focus started.",
    );
  });
});
