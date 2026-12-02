import { useCallback, useEffect, useRef, useState } from 'react';

interface UseMapFullscreenOptions {
  onLayoutSettled?: () => void;
}

/**
 * Manages interactive map fullscreen cleanly using the native Browser Fullscreen API
 * with an automatic CSS fixed-viewport fallback (plus Escape handling, ResizeObserver support,
 * and multi-frame resize invalidation callbacks so tiles never render blank).
 */
export function useMapFullscreen(options?: UseMapFullscreenOptions) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const onLayoutSettledRef = useRef(options?.onLayoutSettled);
  useEffect(() => {
    onLayoutSettledRef.current = options?.onLayoutSettled;
  }, [options?.onLayoutSettled]);

  const scheduleInvalidate = useCallback(() => {
    const timers: number[] = [];
    const run = () => onLayoutSettledRef.current?.();
    const raf1 = requestAnimationFrame(() => {
      run();
      requestAnimationFrame(run);
    });
    timers.push(window.setTimeout(run, 60));
    timers.push(window.setTimeout(run, 180));
    timers.push(window.setTimeout(run, 420));
    return () => {
      cancelAnimationFrame(raf1);
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  // Sync with browser fullscreenchange (covers Escape or browser UI exit)
  useEffect(() => {
    const onFsChange = () => {
      const rootEl = rootRef.current;
      const nativeActive =
        typeof document !== 'undefined' &&
        Boolean(rootEl && document.fullscreenElement === rootEl);
      if (!nativeActive && document.fullscreenElement === null) {
        // Only exit if we entered via native fullscreen (handled cleanly even in fallback mode)
        setIsFullscreen((prev) => {
          if (!prev) return false;
          // Keep state false only when native fullscreen exited; fallback uses Escape handler
          return false;
        });
      } else if (nativeActive) {
        setIsFullscreen(true);
      }
      scheduleInvalidate();
    };

    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [scheduleInvalidate]);

  // Escape key & body scroll lock in CSS fallback fullscreen
  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        }
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    const cleanupTimers = scheduleInvalidate();

    return () => {
      cleanupTimers();
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen, scheduleInvalidate]);

  const enterFullscreen = useCallback(async () => {
    const el = rootRef.current;
    if (el && typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen();
        setIsFullscreen(true);
        return;
      } catch {
        // Fallback smoothly to viewport fixed fullscreen
      }
    }
    setIsFullscreen(true);
  }, []);

  const exitFullscreen = useCallback(async () => {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        // Ignore and clear state below
      }
    }
    setIsFullscreen(false);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (isFullscreen) {
      void exitFullscreen();
    } else {
      void enterFullscreen();
    }
  }, [isFullscreen, enterFullscreen, exitFullscreen]);

  return {
    rootRef,
    isFullscreen,
    enterFullscreen,
    exitFullscreen,
    toggleFullscreen,
    scheduleInvalidate,
  };
}
