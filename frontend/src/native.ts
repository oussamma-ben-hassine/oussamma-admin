import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { registerPlugin } from '@capacitor/core';
import { DEFAULT_PROD_URL, getApiBase, getToken, isNativeApp } from './api';

export interface NativeServiceStatus {
  running: boolean;
  ignoringBatteryOptimizations: boolean;
  notificationsEnabled: boolean;
  deviceId: string;
  deviceName: string;
}

export interface NativeCaptureStatus {
  granted: boolean;
  enabled: boolean;
}

interface AdminPushPluginInterface {
  startService(options: { token: string; apiBase: string }): Promise<{ started: boolean }>;
  stopService(): Promise<void>;
  getServiceStatus(): Promise<NativeServiceStatus>;
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  requestIgnoreBatteryOptimizations(): Promise<void>;
  sendLocalTest(options: { title: string; body: string }): Promise<{ sent: boolean }>;
  getCaptureStatus(): Promise<NativeCaptureStatus>;
  setCaptureEnabled(options: { enabled: boolean }): Promise<NativeCaptureStatus>;
  openNotificationListenerSettings(): Promise<void>;
}

const AdminPush = registerPlugin<AdminPushPluginInterface>('AdminPush');

export async function getCaptureStatus(): Promise<NativeCaptureStatus> {
  if (!isNativeApp()) return { granted: false, enabled: false };
  try {
    return await AdminPush.getCaptureStatus();
  } catch {
    return { granted: false, enabled: false };
  }
}

export async function setCaptureEnabled(enabled: boolean): Promise<NativeCaptureStatus> {
  if (!isNativeApp()) return { granted: false, enabled: false };
  try {
    return await AdminPush.setCaptureEnabled({ enabled });
  } catch {
    return { granted: false, enabled: false };
  }
}

export async function openNotificationListenerSettings(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await AdminPush.openNotificationListenerSettings();
  } catch {
    // ignore
  }
}

export async function startNativePushService(): Promise<boolean> {
  if (!isNativeApp()) return false;
  const token = getToken();
  if (!token) return false;
  try {
    await AdminPush.requestNotificationPermission().catch(() => {});
    const res = await AdminPush.startService({
      token,
      apiBase: getApiBase() || DEFAULT_PROD_URL,
    });
    return !!res?.started;
  } catch {
    return false;
  }
}

export async function stopNativePushService(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await AdminPush.stopService();
  } catch {
    // ignore
  }
}

export async function getNativePushStatus(): Promise<NativeServiceStatus> {
  if (!isNativeApp()) {
    return {
      running: false,
      ignoringBatteryOptimizations: true,
      notificationsEnabled: true,
      deviceId: '',
      deviceName: '',
    };
  }
  try {
    return await AdminPush.getServiceStatus();
  } catch {
    return {
      running: false,
      ignoringBatteryOptimizations: false,
      notificationsEnabled: false,
      deviceId: '',
      deviceName: 'Android',
    };
  }
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (!isNativeApp()) return true;
  try {
    const res = await AdminPush.requestNotificationPermission();
    return !!res?.granted;
  } catch {
    return false;
  }
}

export async function requestUnrestrictedBattery(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await AdminPush.requestIgnoreBatteryOptimizations();
  } catch {
    // ignore
  }
}

export async function triggerNativeLocalTest(title: string, body: string): Promise<boolean> {
  if (!isNativeApp()) return false;
  try {
    const res = await AdminPush.sendLocalTest({ title, body });
    return !!res?.sent;
  } catch {
    return false;
  }
}

export async function startSsoLogin(slug: string): Promise<void> {
  const base = getApiBase();
  if (isNativeApp()) {
    const url = `${base}/api/auth/sso/${encodeURIComponent(slug)}/start?platform=android`;
    await Browser.open({ url });
  } else {
    window.location.href = `/api/auth/sso/${encodeURIComponent(slug)}/start?platform=web`;
  }
}

export function registerDeepLinkAuthListener(onToken: (jwt: string) => void): () => void {
  if (!isNativeApp()) return () => {};
  let removeFn: (() => void) | null = null;
  CapApp.addListener('appUrlOpen', (event) => {
    const url = event.url || '';
    const match = url.match(/sso_token=([^&#]+)/);
    if (match && match[1]) {
      const jwt = decodeURIComponent(match[1]);
      Browser.close().catch(() => {});
      onToken(jwt);
    }
  }).then((handle) => {
    removeFn = () => handle.remove();
  });
  return () => {
    if (removeFn) removeFn();
  };
}

export function playPingSound(urgent = false): void {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const freqs = urgent ? [880, 660, 990] : [587.33, 880];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = urgent ? 'triangle' : 'sine';
      osc.frequency.value = f;
      const t0 = ctx.currentTime + idx * 0.16;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.16);
    });
  } catch {
    // ignore
  }
}
