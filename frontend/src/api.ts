import { Capacitor } from '@capacitor/core';

const TOKEN_KEY = 'oussamma_admin_jwt';
const SERVER_URL_KEY = 'oussamma_admin_server_url';
export const DEFAULT_PROD_URL = 'https://admin.oussamma.tn';

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getApiBase(): string {
  if (isNativeApp()) {
    const saved = localStorage.getItem(SERVER_URL_KEY)?.trim();
    return (saved || DEFAULT_PROD_URL).replace(/\/+$/, '');
  }
  return '';
}

export function setNativeServerUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  if (clean) {
    localStorage.setItem(SERVER_URL_KEY, clean);
  }
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export function getAbsoluteBaseUrl(): string {
  const base = getApiBase();
  if (base) return base;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return DEFAULT_PROD_URL;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers || {});
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(`${getApiBase()}${path}`, {
    ...options,
    headers,
  });

  if (resp.status === 401) {
    setToken(null);
    throw new Error('UNAUTHORIZED');
  }

  const text = await resp.text();
  let parsed: any = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { error: text };
  }

  if (!resp.ok) {
    throw new Error(parsed?.error || `HTTP ${resp.status}`);
  }
  return parsed as T;
}
