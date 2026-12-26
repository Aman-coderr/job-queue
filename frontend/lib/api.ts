import { Job, JobType, Priority, WorkerInfo, QueueMetrics } from '@/types';

const STORAGE_KEYS = {
  TOKEN: 'queuecraft_auth_token',
  API_URL: 'queuecraft_api_url',
};

const DEFAULT_API_URL = process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, '') ??
  (process.env.NODE_ENV === 'development' ? 'http://localhost:3000' : '');

export const AUTH_CHANGED = 'queuecraft:auth-changed';

export function getApiUrl(): string {
  try {
    const custom = localStorage.getItem(STORAGE_KEYS.API_URL);
    if (custom) return custom;
  } catch {
    // SSR / Storage access handling
  }
  return DEFAULT_API_URL;
}

export function setApiUrl(url: string): void {
  localStorage.setItem(STORAGE_KEYS.API_URL, url.trim().replace(/\/+$/, ''));
}

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEYS.TOKEN);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null, email?: string): void {
  if (token) {
    if (email) localStorage.setItem('queuecraft_user_email', email);
    else if (getAuthToken() !== token) localStorage.removeItem('queuecraft_user_email');
    localStorage.setItem(STORAGE_KEYS.TOKEN, token);
  } else {
    localStorage.removeItem(STORAGE_KEYS.TOKEN);
    localStorage.removeItem('queuecraft_user_email');
  }
  window.dispatchEvent(new Event(AUTH_CHANGED));
}

export function getUserEmail(): string | null {
  try {
    return localStorage.getItem('queuecraft_user_email');
  } catch {
    return null;
  }
}

export function isDemoMode(): boolean {
  try {
    return localStorage.getItem('queuecraft_demo_mode') === 'true';
  } catch {
    return false;
  }
}

export function setDemoMode(val: boolean): void {
  localStorage.setItem('queuecraft_demo_mode', String(val));
}

function getHeaders(extraHeaders: Record<string, string> = {}): Record<string, string> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extraHeaders,
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

async function authenticatedFetch(path: string, init?: RequestInit) {
  const token = getAuthToken();
  const response = await fetch(`${getApiUrl()}${path}`, { ...init, signal: init?.signal ?? AbortSignal.timeout(30_000) });
  if (response.status === 401 && token && getAuthToken() === token) {
    setAuthToken(null);
  }
  return response;
}

// Step 3: Auth API
export async function registerUser(email: string, password: string): Promise<{ message: string; userId?: string }> {
  const baseUrl = getApiUrl();
  const res = await fetch(`${baseUrl}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Signup failed (${res.status})`);
  }
  return data;
}

export async function loginUser(email: string, password: string): Promise<{ token: string }> {
  const baseUrl = getApiUrl();
  const res = await fetch(`${baseUrl}/auth/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Sign in failed (${res.status})`);
  }
  return data;
}

// Step 1 & Step 4: Job API
export async function createJob(
  type: JobType,
  priority: Priority,
  payload: Record<string, unknown>,
  idempotencyKey?: string
): Promise<{ message: string; jobId: string; duplicate?: boolean }> {
  const headers: Record<string, string> = getHeaders();
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }

  const res = await authenticatedFetch(`/jobs/create`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ type, priority, payload }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Job creation failed (${res.status})`);
  }
  return data;
}

export async function uploadJobFile(file: File): Promise<string> {
  const formData = new FormData();
  formData.append('file', file);

  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await authenticatedFetch(`/jobs/upload`, {
    method: 'POST',
    headers,
    body: formData,
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.message || `File upload failed (${res.status})`);
  }

  const data = await res.json();
  return data.uploadId;
}

export async function fetchJobs(filters: { status: string; type: string; search: string; page: number }) {
  const params = new URLSearchParams({ page: String(filters.page) });
  if (filters.search.trim()) params.set('search', filters.search.trim());
  if (filters?.status && filters.status !== 'ALL') params.append('status', filters.status);
  if (filters?.type && filters.type !== 'ALL') params.append('type', filters.type);

  const query = params.toString() ? `?${params.toString()}` : '';
  const res = await authenticatedFetch(`/jobs${query}`, {
    method: 'GET',
    headers: getHeaders(),
  });

  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    throw new Error(error.message || `Failed to fetch jobs (${res.status})`);
  }
  return { jobs: await res.json() as Job[], hasMore: res.headers.get('X-Has-More') === 'true' };
}

export async function fetchJobById(id: string): Promise<Job> {
  const res = await authenticatedFetch(`/jobs/${id}`, {
    method: 'GET',
    headers: getHeaders(),
  });
  if (!res.ok) {
    throw new Error(`Job not found (${res.status})`);
  }
  return res.json();
}

export async function cancelJob(id: string): Promise<{ message: string; jobId: string }> {
  const res = await authenticatedFetch(`/jobs/${id}/cancel`, {
    method: 'POST',
    headers: getHeaders(),
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.message || `Failed to cancel job (${res.status})`);
  }
  return res.json();
}

// Queue Controls
export async function fetchQueueStatus(): Promise<{ paused: boolean; canManage: boolean; canSubmitEmail: boolean }> {
  const res = await authenticatedFetch(`/jobs/queue/status`, {
    method: 'GET',
    headers: getHeaders(),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch queue status (${res.status})`);
  }
  return res.json();
}

export async function setQueuePause(paused: boolean): Promise<void> {
  const endpoint = paused ? '/jobs/queue/pause' : '/jobs/queue/resume';
  const res = await authenticatedFetch(endpoint, {
    method: 'POST',
    headers: getHeaders(),
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    throw new Error(error.message || `Failed to update queue state`);
  }
}

export async function fetchMetrics(): Promise<QueueMetrics> {
  const res = await authenticatedFetch('/jobs/metrics', { headers: getHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch metrics (${res.status})`);
  return res.json();
}

export async function fetchWorkers(): Promise<WorkerInfo[]> {
  const res = await authenticatedFetch('/jobs/workers', { headers: getHeaders() });
  if (!res.ok) throw new Error(`Failed to fetch workers (${res.status})`);
  return res.json();
}
