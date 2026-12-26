"use client";

import React, { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { Header } from '@/components/Header';
import { MetricsOverview } from '@/components/MetricsOverview';
import { QueueMetrics } from '@/types';
import { fetchMetrics, fetchQueueStatus, setQueuePause as apiSetQueuePause } from '@/lib/api';
import { useDashboardRefresh } from '@/lib/useDashboardRefresh';
import { Loader2, RefreshCw } from 'lucide-react';

export default function MetricsPage() {
  const router = useRouter();
  const { token, userEmail, isLoading, logout } = useAuth();
  const [metrics, setMetrics] = useState<QueueMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isQueuePaused, setIsQueuePaused] = useState(false);
  const [canManageQueue, setCanManageQueue] = useState(false);

  useEffect(() => {
    if (!isLoading && !token) router.push('/login');
  }, [isLoading, token, router]);

  const loadData = useCallback(async () => {
    try {
      const [data, queue] = await Promise.all([fetchMetrics(), fetchQueueStatus()]);
      setMetrics(data);
      setIsQueuePaused(queue.paused);
      setCanManageQueue(queue.canManage);
      setError(null);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to load data');
    }
  }, []);

  const socketStatus = useDashboardRefresh(token, loadData);

  if (isLoading || !token) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-400 flex items-center justify-center">
        <div className="flex items-center gap-2 text-xs font-mono">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
          <span>Loading metrics...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col font-sans">
      <Header
        socketStatus={socketStatus}
        isQueuePaused={isQueuePaused}
        canManageQueue={canManageQueue}
        onToggleQueuePause={async () => {
          const next = !isQueuePaused;
          try {
            await apiSetQueuePause(next);
            await loadData();
          } catch (error) {
            setError(error instanceof Error ? error.message : 'Unable to update queue state');
          }
        }}
        onOpenSubmitModal={() => router.push('/')}
        onOpenSettingsModal={() => router.push('/')}
        userEmail={userEmail}
        onLogout={logout}
      />

      <main className="flex-1 mx-auto w-full max-w-7xl p-4 sm:p-6 sm:py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-800/80 pb-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-zinc-100">
              Queue Metrics & Analytics
            </h1>
            <p className="text-xs text-zinc-400 mt-1">
              Aggregated queue throughput, failure rates, and priority partition depth
            </p>
          </div>

          <button
            onClick={loadData}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 transition"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>

        {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
        {metrics && <MetricsOverview metrics={metrics} />}
      </main>
    </div>
  );
}
