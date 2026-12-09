import { useEffect, useRef } from "react";
import { db, logFocusSession } from "../db/db";
import { useUI } from "../store/ui";
import { pomodoroCompletion } from "../lib/pomodoro";
import { playSound } from "../lib/sound";
import { sendSystemNotification } from "../lib/notify";

/**
 * The focus timer is global, so its completion is too. Keeping it out of the
 * Focus pane means a session that ends while another view or Settings is open
 * still chimes, notifies, and starts the next cycle when that option is on.
 *
 * One timeout runs at the exact end time instead of a one-second interval for
 * the life of the app; a paused or idle timer costs nothing.
 */
export function usePomodoro() {
  const timer = useUI((s) => s.timer);
  const startTimer = useUI((s) => s.startTimer);
  const prepareTimer = useUI((s) => s.prepareTimer);
  const toast = useUI((s) => s.toast);
  const handled = useRef(false);

  useEffect(() => {
    if (!timer.running || timer.endsAt == null) {
      handled.current = false;
      return;
    }

    const complete = () => {
      if (handled.current) return;
      handled.current = true;
      const endedAt = Date.now();
      const outcome = pomodoroCompletion(
        timer.mode,
        timer.preset,
        timer.autoStartNext,
      );

      playSound(outcome.cue);
      toast(outcome.message);
      sendSystemNotification("Tempo", outcome.message);

      // Either way the phase advances. Auto-start runs it; otherwise the next
      // one waits at full length, so the message and the visible timer agree.
      if (outcome.autoStart) {
        startTimer(outcome.next.minutes, outcome.next.mode, timer.taskId);
        // The new timer has its own end time; handle that one normally.
        handled.current = false;
      } else {
        prepareTimer(outcome.next.minutes, outcome.next.mode, timer.taskId);
      }

      // The label is a convenience only; the session log also resolves taskId.
      void (async () => {
        let taskTitle: string | undefined;
        if (timer.taskId) {
          try {
            taskTitle = (await db.items.get(timer.taskId))?.title;
          } catch {
            taskTitle = undefined;
          }
        }
        await logFocusSession({
          startedAt: timer.startedAt ?? endedAt - timer.totalSec * 1000,
          endedAt,
          plannedMin: Math.round(timer.totalSec / 60),
          taskId: timer.taskId,
          mode: timer.mode,
          label: timer.mode === "break" ? "Break" : taskTitle,
        });
      })();
    };

    const remaining = timer.endsAt - Date.now();
    if (remaining <= 0) {
      complete();
      return;
    }
    const id = window.setTimeout(complete, remaining + 20);
    return () => window.clearTimeout(id);
  }, [timer, startTimer, prepareTimer, toast]);
}
