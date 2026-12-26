import { useEffect, useEffectEvent, useState } from 'react';
import { closeSocket, initializeSocket, SocketStatus } from './socket';

export function useDashboardRefresh(token: string | null, refresh: () => Promise<void>, queryKey = '') {
  const [status, setStatus] = useState<SocketStatus>('disconnected');
  const refreshLatest = useEffectEvent(refresh);

  useEffect(() => {
    if (!token) return;
    let pending: number | undefined;
    let running = false;
    let queued = false;
    let disposed = false;

    function schedule() {
      if (pending !== undefined || disposed) return;
      if (running) {
        queued = true;
        return;
      }
      pending = window.setTimeout(async () => {
        pending = undefined;
        running = true;
        try {
          await refreshLatest();
        } finally {
          running = false;
          if (queued) {
            queued = false;
            schedule();
          }
        }
      }, 250);
    }

    const initial = window.setTimeout(() => {
      schedule();
      initializeSocket(schedule, (state) => {
        setStatus(state);
        if (state === 'connected') schedule();
      });
    }, 0);
    const poll = window.setInterval(() => {
      if (!document.hidden) schedule();
    }, 15_000);
    document.addEventListener('visibilitychange', schedule);

    return () => {
      disposed = true;
      window.clearTimeout(initial);
      window.clearTimeout(pending);
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', schedule);
      closeSocket();
    };
  }, [token, queryKey]);

  return status;
}
