import { useMemo } from "react";
import { clockTime } from "../../lib/clock";
import { useTimeFormat } from "../../hooks/useTimeFormat";
import { Coffee, Pause, Play, RotateCcw, Timer } from "lucide-react";
import { useFocusSessions, useItems, useNow } from "../../db/hooks";
import { useUI } from "../../store/ui";
import { isDone } from "../../lib/tasks";
import { sod } from "../../lib/date";
import { POMODORO_PRESETS, nextPomodoro, pomodoroPreset } from "../../lib/pomodoro";
import { playSound } from "../../lib/sound";
import {
  pauseTimerWithCue,
  resetTimerWithCue,
  resumeTimerWithCue,
  startTimerWithCue,
} from "../../lib/timerActions";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function FocusPane() {
  const timer = useUI((s) => s.timer);
  const setTimerTask = useUI((s) => s.setTimerTask);
  const setTimerAutoStart = useUI((s) => s.setTimerAutoStart);
  const setTimerPreset = useUI((s) => s.setTimerPreset);

  const items = useItems();
  const sessions = useFocusSessions();
  const timeFormat = useTimeFormat();
  const now = useNow(1000);
  const preset = timer.preset;

  const remaining = timer.running && timer.endsAt ? Math.max(0, Math.round((timer.endsAt - now) / 1000)) : timer.remainingSec;
  const progress = timer.totalSec > 0 ? 1 - remaining / timer.totalSec : 0;
  const openTasks = useMemo(
    () => items.filter((i) => i.type === "task" && !i.deletedAt && !isDone(i)).slice(0, 40),
    [items],
  );

  const todaySessions = useMemo(
    () => sessions.filter((s) => s.startedAt >= sod(now)),
    [sessions, now],
  );
  // Breaks belong in the log but are not deep work. Legacy rows have no mode.
  const todayFocus = todaySessions.filter((s) => s.mode !== "break");
  const todayMinutes = Math.round(
    todayFocus.reduce((sum, s) => sum + Math.max(s.plannedMin, 1), 0),
  );

  const radius = 66;
  const circumference = 2 * Math.PI * radius;

  const start = () => {
    const p = pomodoroPreset(preset);
    startTimerWithCue(
      timer.mode === "focus" ? p.focusMin : p.breakMin,
      timer.mode,
      timer.taskId,
    );
  };

  return (
    <div className="focus">
      <div className="timer-card">
        <div className="timer-ring">
          <svg viewBox="0 0 150 150">
            <circle cx="75" cy="75" r={radius} fill="none" stroke="var(--border)" strokeWidth="3" />
            <circle
              cx="75"
              cy="75"
              r={radius}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - progress)}
              style={{ transition: "stroke-dashoffset 400ms linear" }}
            />
          </svg>
          <div className="center" style={{ flexDirection: "column" }}>
            <div className="timer-time">
              {pad(Math.floor(remaining / 60))}:{pad(remaining % 60)}
            </div>
            <div className="timer-mode">
              {timer.mode === "focus" ? (remaining === timer.totalSec ? "ready" : "focus") : "break"}
            </div>
          </div>
        </div>

        <div className="timer-controls">
          <button
            className="btn icon"
            onClick={resetTimerWithCue}
            title="Reset"
          >
            <RotateCcw size={14} />
          </button>
          {timer.running ? (
            <button
              className="btn primary"
              onClick={pauseTimerWithCue}
            >
              <Pause size={13} /> Pause
            </button>
          ) : (
            <button
              className="btn primary"
              onClick={() => {
                if (timer.remainingSec < timer.totalSec) resumeTimerWithCue();
                else start();
              }}
            >
              <Play size={13} /> {timer.remainingSec < timer.totalSec ? "Resume" : "Start"}
            </button>
          )}
          <button
            className="btn icon"
            title={timer.mode === "focus" ? "Switch to break" : "Switch to focus"}
            onClick={() => {
              const next = nextPomodoro(timer.mode, preset);
              startTimerWithCue(next.minutes, next.mode, timer.taskId);
            }}
          >
            {timer.mode === "focus" ? <Coffee size={14} /> : <Timer size={14} />}
          </button>
        </div>

        <div className="focus-presets">
          {POMODORO_PRESETS.map((p, i) => (
            <button
              key={p.label}
              className="focus-preset"
              data-active={preset === i}
              onClick={() => setTimerPreset(i)}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="focus-auto">
          <div className="focus-auto-copy">
            <span>Auto-start next cycle</span>
            <span className="faint">
              Start the break after focus, then the next focus after the break.
            </span>
          </div>
          <Switch
            checked={timer.autoStartNext}
            label="Automatically start the next timer"
            onChange={(on) => {
              setTimerAutoStart(on);
              if (on) playSound("success");
            }}
          />
        </div>

        <div className="focus-task">
          <Timer size={11} />
          <Select
            value={timer.taskId ?? ""}
            ariaLabel="Task to focus on"
            options={[
              { value: "", label: "No task attached" },
              ...openTasks.map((t) => ({ value: t.id, label: t.title })),
            ]}
            onChange={(v) => setTimerTask(v || null)}
          />
        </div>
      </div>

      <div>
        <div className="section-title" style={{ marginTop: 0 }}>
          <Timer size={11} /> Focused today
        </div>
        <div className="focus-total">
          <span className="big">{todayMinutes}</span>
          <span className="faint">minutes · {todayFocus.length} sessions</span>
        </div>
        <div className="week-progress">
          <span style={{ width: `${Math.min(100, (todayMinutes / 120) * 100)}%` }} />
        </div>
        <div className="faint" style={{ fontSize: "var(--fs-xs)", marginTop: 4 }}>
          Goal: 2 hours of deep work
        </div>
      </div>

      <div>
        <div className="section-title" style={{ marginTop: 0 }}>
          Session log
        </div>
        <div className="focus-sessions">
          {todaySessions.length === 0 && (
            <div className="today-empty">No sessions yet today. Start the timer.</div>
          )}
          {todaySessions.map((session) => {
            const label =
              session.mode === "break"
                ? "Break"
                : (items.find((i) => i.id === session.taskId)?.title ??
                  session.label ??
                  "Focus");
            return (
              <div className="session-row" key={session.id}>
                <span className="session-time">{clockTime(session.startedAt, timeFormat)}</span>
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {label}
                </span>
                <span className="faint">{session.plannedMin}m</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
