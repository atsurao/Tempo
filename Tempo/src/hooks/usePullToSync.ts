import {
  useRef,
  useState,
  type TouchEvent as ReactTouchEvent,
} from "react";

const START_SLOP = 10;
const TRIGGER_DISTANCE = 58;
const MAX_DISTANCE = 92;
/** The indicator moves less than the finger, so the pull feels weighted. */
const RESISTANCE = 0.55;

interface Pull {
  id: number;
  startX: number;
  startY: number;
  distance: number;
  tracking: boolean;
}

interface Options {
  enabled: boolean;
  syncing: boolean;
  onSync: () => void;
}

/**
 * A pull-down that begins at the top of a pane asks for a sync. The gesture
 * never takes over scrolling: a list scrolled away from its top keeps
 * scrolling, and only a mostly-vertical downward drag is tracked.
 */
export function usePullToSync({ enabled, syncing, onSync }: Options) {
  const [distance, setDistance] = useState(0);
  const pullRef = useRef<Pull | null>(null);

  const atTop = (target: EventTarget | null): boolean => {
    let node = target instanceof Element ? target : null;
    while (node) {
      const style = window.getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) {
        return node.scrollTop <= 0;
      }
      if (node.classList.contains("pane-body")) break;
      node = node.parentElement;
    }
    return true;
  };

  const onTouchStart = (event: ReactTouchEvent<HTMLElement>) => {
    if (!enabled || syncing || event.touches.length !== 1) return;
    if (!atTop(event.target)) return;
    const touch = event.touches[0];
    pullRef.current = {
      id: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      distance: 0,
      tracking: false,
    };
  };

  const onTouchMove = (event: ReactTouchEvent<HTMLElement>) => {
    const pull = pullRef.current;
    if (!pull) return;
    const touch = Array.from(event.touches).find((t) => t.identifier === pull.id);
    if (!touch) return;
    const dy = touch.clientY - pull.startY;
    const dx = touch.clientX - pull.startX;
    if (!pull.tracking) {
      if (Math.abs(dy) < START_SLOP) return;
      if (dy < 0 || Math.abs(dx) > Math.abs(dy)) {
        pullRef.current = null;
        setDistance(0);
        return;
      }
      pull.tracking = true;
    }
    pull.distance = dy > 0 ? Math.min(MAX_DISTANCE, dy * RESISTANCE) : 0;
    setDistance(pull.distance);
  };

  const finish = (cancelled: boolean) => {
    const pull = pullRef.current;
    pullRef.current = null;
    setDistance(0);
    if (!cancelled && pull?.tracking && pull.distance >= TRIGGER_DISTANCE && !syncing) {
      onSync();
    }
  };

  return {
    distance,
    ready: distance >= TRIGGER_DISTANCE,
    handlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd: () => finish(false),
      onTouchCancel: () => finish(true),
    },
  };
}