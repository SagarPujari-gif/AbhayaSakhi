import { useEffect, useRef } from 'react';
import { recordUserActivityApi } from '../services/api';

const OFFLINE_QUEUE_KEY = 'abhaya_activity_offline_queue_v1';
const SESSION_ID_KEY = 'abhaya_client_session_id_v1';
const OPEN_RECORDED_KEY = 'abhaya_app_open_recorded_v1';

interface QueuedActivity {
  eventType: 'APP_OPEN' | 'APP_RESUME' | 'APP_BACKGROUND' | 'SESSION_RESTORED';
  sessionId: string;
  clientEventId: string;
  details: string;
}

const getOrCreateSessionId = (): string => {
  try {
    const existing = sessionStorage.getItem(SESSION_ID_KEY);
    if (existing) return existing;
    const next = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    sessionStorage.setItem(SESSION_ID_KEY, next);
    return next;
  } catch {
    return `${Date.now()}`;
  }
};

const enqueueOffline = (item: QueuedActivity) => {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    const list: QueuedActivity[] = raw ? JSON.parse(raw) : [];
    list.push(item);
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(list.slice(-30)));
  } catch {
    // Ignore storage errors
  }
};

const flushOfflineQueue = async () => {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return;
    const list: QueuedActivity[] = JSON.parse(raw);
    if (!Array.isArray(list) || list.length === 0) return;
    localStorage.removeItem(OFFLINE_QUEUE_KEY);
    for (const item of list) {
      const ok = await recordUserActivityApi(item);
      if (!ok) enqueueOffline(item);
    }
  } catch {
    // Ignore
  }
};

export function useActivityTracker(isAuthenticated: boolean, userId?: string) {
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!isAuthenticated || !userId) return;

    const sessionId = getOrCreateSessionId();
    const sendEvent = async (
      eventType: QueuedActivity['eventType'],
      details: string
    ) => {
      const payload: QueuedActivity = {
        eventType,
        sessionId,
        clientEventId: `${eventType}-${sessionId}-${Math.floor(Date.now() / 1000)}`,
        details,
      };
      if (!navigator.onLine) {
        enqueueOffline(payload);
        return;
      }
      const ok = await recordUserActivityApi(payload);
      if (!ok) enqueueOffline(payload);
    };

    void flushOfflineQueue();

    try {
      if (!sessionStorage.getItem(OPEN_RECORDED_KEY)) {
        sessionStorage.setItem(OPEN_RECORDED_KEY, '1');
        void sendEvent('APP_OPEN', 'Authenticated application load');
      }
    } catch {
      void sendEvent('APP_OPEN', 'Authenticated application load');
    }

    const handleVisibility = () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        if (document.visibilityState === 'hidden') {
          void sendEvent('APP_BACKGROUND', 'Tab/app moved to background');
        } else if (document.visibilityState === 'visible') {
          void sendEvent('APP_RESUME', 'Tab/app returned to foreground');
        }
      }, 800);
    };

    const handleAndroidLifecycle = (e: Event) => {
      const detail = (e as CustomEvent<{ type?: string }>).detail;
      if (detail?.type === 'APP_BACKGROUND' || detail?.type === 'APP_RESUME') {
        void sendEvent(detail.type, 'Android lifecycle transition');
      }
    };

    const handleOnline = () => {
      void flushOfflineQueue();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('abhaya:lifecycle', handleAndroidLifecycle);
    window.addEventListener('online', handleOnline);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('abhaya:lifecycle', handleAndroidLifecycle);
      window.removeEventListener('online', handleOnline);
    };
  }, [isAuthenticated, userId]);
}
