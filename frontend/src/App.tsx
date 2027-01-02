import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Browser } from '@capacitor/browser';
import {
  AlertTriangle,
  BatteryCharging,
  Bell,
  BellRing,
  Check,
  CheckCheck,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Globe,
  HardDrive,
  Home,
  KeyRound,
  LayoutGrid,
  LogIn,
  LogOut,
  Mail,
  Menu,
  MessageSquare,
  Moon,
  Pill,
  Radar,
  Radio,
  RefreshCw,
  Search,
  Server,
  Settings,
  Shield,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  apiFetch,
  DEFAULT_PROD_URL,
  getAbsoluteBaseUrl,
  getApiBase,
  getToken,
  isNativeApp,
  setNativeServerUrl,
  setToken,
} from './api';
import {
  getCaptureStatus,
  getNativePushStatus,
  NativeCaptureStatus,
  NativeServiceStatus,
  openNotificationListenerSettings,
  playPingSound,
  registerDeepLinkAuthListener,
  requestNotificationPermission,
  requestUnrestrictedBattery,
  setCaptureEnabled,
  startNativePushService,
  startSsoLogin,
  stopNativePushService,
  triggerNativeLocalTest,
} from './native';
import {
  BootstrapResponse,
  DesignConfig,
  DeviceNotificationItem,
  DevicePackageSummary,
  EcosystemApp,
  EcosystemSyncInfo,
  NotificationEventType,
  PushNotificationItem,
  PushStatsResponse,
  RecapConfig,
  SsoProviderAdmin,
  StoredRecap,
  User,
} from './types';
import { ChatView } from './components/ChatView';
import { SwipeableNotifCard } from './components/SwipeableNotifCard';

type TabKey = 'home' | 'inbox' | 'device' | 'recap' | 'chat' | 'app';
type FilterKey = 'all' | 'unread' | 'login' | 'change' | 'report' | 'alert';

const DEFAULT_APPS: EcosystemApp[] = [
  { slug: 'oussamma', name: 'oussamma.tn', url: 'https://oussamma.tn', category: 'Core', description: 'Portail principal & Serveur SSO' },
  { slug: 'info', name: 'info.oussamma.tn', url: 'https://info.oussamma.tn', category: 'Intel', description: 'Intel Hub, veille & rapports' },
  { slug: 'drive', name: 'drive.oussamma.tn', url: 'https://drive.oussamma.tn', category: 'Stockage', description: 'Drive & transferts de fichiers' },
  { slug: 'meds', name: 'meds.oussamma.tn', url: 'https://meds.oussamma.tn', category: 'Santé', description: 'Oussamma Meds & rappels famille' },
  { slug: 'lab', name: 'lab.oussamma.tn', url: 'https://lab.oussamma.tn', category: 'Dev', description: 'Drupal Lab & sandboxes Coolify' },
  { slug: 'mail', name: 'mail.oussamma.tn', url: 'https://mail.oussamma.tn', category: 'Comm', description: 'Webmail & messagerie SMTP' },
  { slug: 'office', name: 'office.oussamma.tn', url: 'https://office.oussamma.tn', category: 'Outils', description: 'Suite bureautique' },
  { slug: 'hub', name: 'hub.oussamma.tn', url: 'https://hub.oussamma.tn', category: 'Portail', description: 'Hub des services' },
  { slug: 'coolify', name: 'coolify.oussamma.tn', url: 'https://coolify.oussamma.tn', category: 'Infra', description: 'Déploiements & conteneurs' },
  { slug: 'hunt', name: 'hunt.oussamma.tn', url: 'https://hunt.oussamma.tn', category: 'Jeux', description: 'WildMarket 3D — Chasse, cueillette & classement' },
];

function applyEcosystemTheme(design?: DesignConfig | null) {
  if (!design) return;
  const t = design.active_theme || 'obsidian-brass';
  document.documentElement.setAttribute('data-theme', t);
  if (design.custom_accent && /^#[0-9a-fA-F]{6}$/.test(design.custom_accent)) {
    document.documentElement.style.setProperty('--accent', design.custom_accent);
  } else {
    document.documentElement.style.removeProperty('--accent');
  }
}

function getAppIcon(slug: string) {
  switch (slug) {
    case 'oussamma':
      return <Globe size={17} />;
    case 'info':
      return <FileText size={17} />;
    case 'drive':
      return <HardDrive size={17} />;
    case 'meds':
      return <Pill size={17} />;
    case 'lab':
      return <Wrench size={17} />;
    case 'mail':
      return <Mail size={17} />;
    case 'office':
      return <FileText size={17} />;
    case 'hub':
      return <LayoutGrid size={17} />;
    case 'coolify':
      return <Server size={17} />;
    default:
      return <Globe size={17} />;
  }
}

function getEventMeta(eventType?: NotificationEventType | string, priority?: string) {
  if (eventType === 'login') return { label: 'Connexion', cls: 'login', icon: <LogIn size={12} /> };
  if (eventType === 'change') return { label: 'Changement', cls: 'change', icon: <RefreshCw size={12} /> };
  if (eventType === 'report') return { label: 'Rapport', cls: 'report', icon: <FileText size={12} /> };
  if (eventType === 'alert' || priority === 'urgent') {
    return { label: 'Alerte', cls: 'alert', icon: <AlertTriangle size={12} /> };
  }
  return { label: 'Système', cls: 'system', icon: <Bell size={12} /> };
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatRelative(iso?: string | null): string {
  if (!iso) return 'jamais';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 15) return 'à l’instant';
  if (diffSec < 60) return `il y a ${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `il y a ${mins} min`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `il y a ${hrs}h`;
  return formatDateTime(iso);
}

function getDateGroupLabel(iso?: string | null): string {
  if (!iso) return 'Plus tôt';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Plus tôt';
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startToday - startTarget) / 86400000);
  if (diffDays <= 0) return "Aujourd'hui";
  if (diffDays === 1) return 'Hier';
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}

function groupByDate<T>(items: T[], getIso: (item: T) => string): Array<{ label: string; items: T[] }> {
  const groups: Array<{ label: string; items: T[] }> = [];
  for (const item of items) {
    const label = getDateGroupLabel(getIso(item));
    const last = groups[groups.length - 1];
    if (last && last.label === label) {
      last.items.push(item);
    } else {
      groups.push({ label, items: [item] });
    }
  }
  return groups;
}

export default function App() {
  const native = isNativeApp();

  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  // Divergence Web vs APK : APK démarre sur "Accueil" (10 dernières + scroll infini), Web sur "Notifications"
  const [tab, setTab] = useState<TabKey>(native ? 'home' : 'inbox');
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light' | null>(null);

  // Login state
  const [email, setEmail] = useState('oussama@oussamma.tn');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [serverUrlInput, setServerUrlInput] = useState(getApiBase() || DEFAULT_PROD_URL);
  const [showServerCfg, setShowServerCfg] = useState(false);

  // Mobile Accueil infinite-scroll feed (10 latest + load more progressively)
  const [homeNotifs, setHomeNotifs] = useState<PushNotificationItem[]>([]);
  const [homeHasMore, setHomeHasMore] = useState(false);
  const [homeNextBeforeId, setHomeNextBeforeId] = useState<number | null>(null);
  const [homeLoadingMore, setHomeLoadingMore] = useState(false);
  const homeSentinelRef = useRef<HTMLDivElement | null>(null);

  // Full Notifications view & Filters
  const [notifications, setNotifications] = useState<PushNotificationItem[]>([]);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [appFilter, setAppFilter] = useState<string>('all');
  const [notifSearch, setNotifSearch] = useState('');
  const [stats, setStats] = useState<PushStatsResponse | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  // Captured Android device notifications (consulted on Web)
  const [deviceNotifs, setDeviceNotifs] = useState<DeviceNotificationItem[]>([]);
  const [devicePackages, setDevicePackages] = useState<DevicePackageSummary[]>([]);
  const [devicePkgFilter, setDevicePkgFilter] = useState<string>('all');
  const [devicePrioFilter, setDevicePrioFilter] = useState<string>('all');
  const [deviceSearch, setDeviceSearch] = useState('');
  const [analyzingId, setAnalyzingId] = useState<number | null>(null);
  const [deviceTotal, setDeviceTotal] = useState(0);
  const [deviceHasMore, setDeviceHasMore] = useState(false);
  const [deviceNextBeforeId, setDeviceNextBeforeId] = useState<number | null>(null);
  const [deviceLoadingMore, setDeviceLoadingMore] = useState(false);

  // Native Android status + Capture permission
  const [nativeStatus, setNativeStatus] = useState<NativeServiceStatus | null>(null);
  const [captureStatus, setCaptureStatus] = useState<NativeCaptureStatus>({ granted: false, enabled: false });

  // API Key, SSO & Ecosystem Sync (Theme + AI)
  const [apiKeyInfo, setApiKeyInfo] = useState<{ api_key: string; endpoint: string } | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [ssoProviders, setSsoProviders] = useState<SsoProviderAdmin[]>([]);
  const [ssoClientId, setSsoClientId] = useState('');
  const [ssoClientSecret, setSsoClientSecret] = useState('');
  const [savingSso, setSavingSso] = useState(false);
  const [ecosystem, setEcosystem] = useState<EcosystemSyncInfo | null>(null);
  const [syncClientId, setSyncClientId] = useState('');
  const [syncClientSecret, setSyncClientSecret] = useState('');
  const [syncSecretConfigured, setSyncSecretConfigured] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [aiTestReply, setAiTestReply] = useState('');

  // AI Recap state & config
  const [recapConfig, setRecapConfig] = useState<RecapConfig>({
    period_hours: 24,
    include_apps: true,
    include_device: true,
    send_push: false,
  });
  const [lastRecap, setLastRecap] = useState<StoredRecap | null>(null);
  const [recapBusy, setRecapBusy] = useState(false);

  // Toast
  const [toast, setToast] = useState('');
  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 3800);
  }, []);

  const openExternalApp = useCallback(
    async (url: string) => {
      setMenuOpen(false);
      if (native) {
        try {
          await Browser.open({ url });
          return;
        } catch {
          // fallback
        }
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    [native],
  );

  useEffect(() => {
    if (theme) {
      document.documentElement.setAttribute('data-theme', theme);
      document.documentElement.style.removeProperty('--accent');
    } else if (bootstrap?.design) {
      applyEcosystemTheme(bootstrap.design);
    }
  }, [theme, bootstrap]);

  const loadBootstrap = useCallback(async () => {
    try {
      const b = await apiFetch<BootstrapResponse>('/api/bootstrap');
      setBootstrap(b);
      if (b.design && !theme) {
        applyEcosystemTheme(b.design);
      }
    } catch {
      // ignore offline
    }
  }, [theme]);

  const loadSession = useCallback(async () => {
    await loadBootstrap();
    if (!getToken()) {
      setUser(null);
      setAuthReady(true);
      return;
    }
    try {
      const me = await apiFetch<User>('/api/auth/me');
      setUser(me);
    } catch {
      setUser(null);
    } finally {
      setAuthReady(true);
    }
  }, [loadBootstrap]);

  useEffect(() => {
    const hash = window.location.hash || '';
    const m = hash.match(/sso_token=([^&]+)/);
    if (m && m[1]) {
      setToken(decodeURIComponent(m[1]));
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    const qs = new URLSearchParams(window.location.search);
    const err = qs.get('sso_error');
    if (err) {
      if (err === 'superadmin_only') {
        setLoginError('⛔ Accès refusé : cette application est strictement réservée au Super-Admin.');
      } else {
        setLoginError(`Erreur SSO : ${err}`);
      }
    }

    const unsub = registerDeepLinkAuthListener((jwt) => {
      setToken(jwt);
      loadSession();
    });
    return () => unsub();
  }, [loadSession]);

  useEffect(() => {
    loadSession();
  }, [loadSession]);

  // Initial load for Mobile Accueil (10 latest notifications)
  const loadInitialHomeFeed = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch<{
        notifications: PushNotificationItem[];
        has_more?: boolean;
        next_before_id?: number | null;
      }>('/api/push/notifications?limit=10');
      setHomeNotifs(res.notifications || []);
      setHomeHasMore(!!res.has_more);
      setHomeNextBeforeId(res.next_before_id ?? null);
    } catch {
      // ignore
    }
  }, [user]);

  const loadMoreHomeFeed = useCallback(async () => {
    if (!user || !homeHasMore || homeLoadingMore || !homeNextBeforeId) return;
    setHomeLoadingMore(true);
    try {
      const res = await apiFetch<{
        notifications: PushNotificationItem[];
        has_more?: boolean;
        next_before_id?: number | null;
      }>(`/api/push/notifications?limit=10&before_id=${homeNextBeforeId}`);
      setHomeNotifs((prev) => {
        const existing = new Set(prev.map((x) => x.id));
        const extra = (res.notifications || []).filter((x) => !existing.has(x.id));
        return [...prev, ...extra];
      });
      setHomeHasMore(!!res.has_more);
      setHomeNextBeforeId(res.next_before_id ?? null);
    } catch {
      // ignore
    } finally {
      setHomeLoadingMore(false);
    }
  }, [user, homeHasMore, homeLoadingMore, homeNextBeforeId]);

  // IntersectionObserver for automatic continuous loading on Accueil
  useEffect(() => {
    if (tab !== 'home' || !homeHasMore) return;
    const node = homeSentinelRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          loadMoreHomeFeed();
        }
      },
      { rootMargin: '180px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [tab, homeHasMore, loadMoreHomeFeed]);

  const refreshAllData = useCallback(async () => {
    if (!user) return;
    try {
      const [listRes, statsRes] = await Promise.all([
        apiFetch<{ notifications: PushNotificationItem[] }>('/api/push/notifications?limit=200'),
        apiFetch<PushStatsResponse>('/api/push/stats'),
      ]);
      setNotifications(listRes.notifications || []);
      setStats(statsRes);
    } catch {
      // ignore
    }
  }, [user]);

  const refreshDeviceNotifs = useCallback(
    async (pkg = devicePkgFilter, prio = devicePrioFilter) => {
      if (!user) return;
      try {
        const qs = new URLSearchParams({ limit: '30' });
        if (pkg && pkg !== 'all') qs.set('pkg', pkg);
        if (prio && prio !== 'all') qs.set('priority', prio);
        const res = await apiFetch<{
          notifications: DeviceNotificationItem[];
          has_more?: boolean;
          next_before_id?: number | null;
          total?: number;
          packages?: DevicePackageSummary[];
        }>(`/api/device-notifications?${qs.toString()}`);
        setDeviceNotifs(res.notifications || []);
        setDeviceHasMore(!!res.has_more);
        setDeviceNextBeforeId(res.next_before_id ?? null);
        setDeviceTotal(res.total ?? 0);
        setDevicePackages(res.packages || []);
      } catch {
        // ignore
      }
    },
    [user, devicePkgFilter, devicePrioFilter],
  );

  const loadMoreDeviceNotifs = useCallback(async () => {
    if (!user || !deviceHasMore || deviceLoadingMore || !deviceNextBeforeId) return;
    setDeviceLoadingMore(true);
    try {
      const qs = new URLSearchParams({ limit: '30', before_id: String(deviceNextBeforeId) });
      if (devicePkgFilter !== 'all') qs.set('pkg', devicePkgFilter);
      if (devicePrioFilter !== 'all') qs.set('priority', devicePrioFilter);
      const res = await apiFetch<{
        notifications: DeviceNotificationItem[];
        has_more?: boolean;
        next_before_id?: number | null;
      }>(`/api/device-notifications?${qs.toString()}`);
      setDeviceNotifs((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...(res.notifications || []).filter((x) => !seen.has(x.id))];
      });
      setDeviceHasMore(!!res.has_more);
      setDeviceNextBeforeId(res.next_before_id ?? null);
    } catch {
      // ignore
    } finally {
      setDeviceLoadingMore(false);
    }
  }, [user, deviceHasMore, deviceLoadingMore, deviceNextBeforeId, devicePkgFilter, devicePrioFilter]);

  const handleAnalyzeDeviceNotif = async (id: number) => {
    setAnalyzingId(id);
    try {
      const res = await apiFetch<{ notification?: DeviceNotificationItem }>(
        `/api/device-notifications/${id}/analyze`,
        { method: 'POST' },
      );
      if (res.notification) {
        const updated = res.notification;
        setDeviceNotifs((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
        showToast(
          updated.ai_should_push
            ? `IA : ${(updated.ai_priority || 'normal').toUpperCase()} — Push envoyé !`
            : `IA : priorité ${updated.ai_priority || 'normal'}`,
        );
      }
    } catch (err: any) {
      showToast(`Erreur IA : ${err?.message || 'LLM non configuré'}`);
    } finally {
      setAnalyzingId(null);
    }
  };

  const refreshAdminConfig = useCallback(async () => {
    if (!user) return;
    try {
      const [keyRes, ssoRes] = await Promise.all([
        apiFetch<{ api_key: string; endpoint: string }>('/api/admin/api-key'),
        apiFetch<{
          providers: SsoProviderAdmin[];
          sync_client_id?: string;
          sync_client_secret_configured?: boolean;
          ecosystem?: EcosystemSyncInfo;
        }>('/api/admin/sso'),
      ]);
      setApiKeyInfo(keyRes);
      setSsoProviders(ssoRes.providers || []);
      setSyncClientId(ssoRes.sync_client_id || '');
      setSyncSecretConfigured(!!ssoRes.sync_client_secret_configured);
      if (ssoRes.ecosystem) {
        setEcosystem(ssoRes.ecosystem);
        if (!theme && ssoRes.ecosystem.design) {
          applyEcosystemTheme(ssoRes.ecosystem.design);
        }
      }
      const primary = (ssoRes.providers || []).find((p) => p.slug === 'oussamma');
      if (primary) {
        setSsoClientId(primary.client_id || '');
      }
    } catch {
      // ignore
    }
  }, [user, theme]);

  const refreshNativeStatus = useCallback(async () => {
    if (!native) return;
    const [st, cap] = await Promise.all([getNativePushStatus(), getCaptureStatus()]);
    setNativeStatus(st);
    setCaptureStatus(cap);
  }, [native]);

  useEffect(() => {
    if (!user) return;
    refreshAllData();
    loadInitialHomeFeed();
    refreshAdminConfig();
    if (native) {
      startNativePushService().then(() => refreshNativeStatus());
    }
    refreshDeviceNotifs();
  }, [
    user,
    native,
    refreshAllData,
    loadInitialHomeFeed,
    refreshAdminConfig,
    refreshDeviceNotifs,
    refreshNativeStatus,
  ]);

  // Real-time SSE stream
  useEffect(() => {
    if (!user) return;
    const token = getToken();
    if (!token) return;

    const url = `${getApiBase()}/api/push/stream?token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);

    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);

    es.addEventListener('push', (ev) => {
      try {
        const item: PushNotificationItem = JSON.parse((ev as MessageEvent).data);
        setNotifications((prev) => (prev.some((n) => n.id === item.id) ? prev : [item, ...prev]));
        setHomeNotifs((prev) => (prev.some((n) => n.id === item.id) ? prev : [item, ...prev]));
        playPingSound(item.priority === 'urgent' || item.event_type === 'alert');
        refreshAllData();
      } catch {
        refreshAllData();
      }
    });

    es.addEventListener('device_notif', (ev) => {
      try {
        const item: DeviceNotificationItem = JSON.parse((ev as MessageEvent).data);
        setDeviceTotal((t) => t + 1);
        setDeviceNotifs((prev) => {
          if (prev.some((n) => n.id === item.id)) return prev;
          if (devicePkgFilter !== 'all' && item.package_name !== devicePkgFilter) return prev;
          if (devicePrioFilter !== 'all' && (item.ai_priority || 'normal') !== devicePrioFilter) return prev;
          return [item, ...prev];
        });
      } catch {
        refreshDeviceNotifs();
      }
    });

    es.addEventListener('device_notif_updated', (ev) => {
      try {
        const updated: DeviceNotificationItem = JSON.parse((ev as MessageEvent).data);
        setDeviceNotifs((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
      } catch {
        refreshDeviceNotifs();
      }
    });

    es.addEventListener('updated', (ev) => {
      try {
        const updated: PushNotificationItem = JSON.parse((ev as MessageEvent).data);
        setNotifications((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
        setHomeNotifs((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
        refreshAllData();
      } catch {
        refreshAllData();
      }
    });

    es.addEventListener('deleted', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data);
        setNotifications((prev) => prev.filter((n) => n.id !== parsed.id));
        setHomeNotifs((prev) => prev.filter((n) => n.id !== parsed.id));
        refreshAllData();
      } catch {
        refreshAllData();
      }
    });

    es.addEventListener('refresh', () => {
      refreshAllData();
      loadInitialHomeFeed();
    });
    es.addEventListener('device_status', () => refreshAllData());

    const timer = window.setInterval(refreshAllData, 30000);
    return () => {
      es.close();
      setSseConnected(false);
      window.clearInterval(timer);
    };
  }, [user, native, devicePkgFilter, refreshAllData, loadInitialHomeFeed, refreshDeviceNotifs]);

  const handleDirectLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setLoginBusy(true);
    try {
      const res = await apiFetch<{ token: string; user: User }>('/api/auth/direct-login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password }),
      });
      setToken(res.token);
      setUser(res.user);
      setPassword('');
      showToast('Connecté en tant que Super-Admin');
    } catch (err: any) {
      setLoginError(err?.message || 'Échec de connexion.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleDevSandboxLogin = async () => {
    setLoginError('');
    setLoginBusy(true);
    try {
      const res = await apiFetch<{ token: string; user: User }>('/api/auth/dev-sandbox', {
        method: 'POST',
      });
      setToken(res.token);
      setUser(res.user);
      showToast('Connecté (Mode Sandbox Dev)');
    } catch (err: any) {
      setLoginError(err?.message || 'Sandbox indisponible.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    await stopNativePushService();
    setToken(null);
    setUser(null);
    setNotifications([]);
    setHomeNotifs([]);
    setStats(null);
    setMenuOpen(false);
    showToast('Déconnecté');
  };

  const handleMarkRead = async (id: number) => {
    try {
      await apiFetch(`/api/push/${id}/read`, { method: 'POST' });
      refreshAllData();
      setHomeNotifs((prev) =>
        prev.map((n) => (n.id === id ? { ...n, read_at: n.read_at || new Date().toISOString() } : n)),
      );
    } catch {
      // ignore
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await apiFetch('/api/push/read-all', { method: 'POST' });
      showToast('Toutes les notifications marquées comme lues');
      refreshAllData();
      loadInitialHomeFeed();
    } catch {
      // ignore
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiFetch(`/api/push/${id}`, { method: 'DELETE' });
      setNotifications((prev) => prev.filter((n) => n.id !== id));
      setHomeNotifs((prev) => prev.filter((n) => n.id !== id));
      showToast('Notification supprimée');
      refreshAllData();
    } catch {
      // ignore
    }
  };

  const handleClearReadNotifications = async () => {
    if (!window.confirm('Supprimer toutes les notifications déjà lues ?')) return;
    try {
      const res = await apiFetch<{ deleted?: number }>('/api/push/clear-read', { method: 'DELETE' });
      setNotifications((prev) => prev.filter((n) => !n.read_at));
      setHomeNotifs((prev) => prev.filter((n) => !n.read_at));
      showToast(`${res.deleted ?? 0} notification(s) lue(s) supprimée(s)`);
      refreshAllData();
    } catch {
      showToast('Erreur lors de la suppression');
    }
  };

  const handleClearAllNotifications = async () => {
    if (!window.confirm('Supprimer définitivement TOUTES les notifications ?')) return;
    try {
      await apiFetch('/api/push/notifications', { method: 'DELETE' });
      setNotifications([]);
      setHomeNotifs([]);
      setHomeHasMore(false);
      showToast('Toutes les notifications ont été supprimées');
      refreshAllData();
    } catch {
      showToast('Erreur lors de la suppression');
    }
  };

  const handleDeleteDeviceNotif = async (id: number) => {
    try {
      await apiFetch(`/api/device-notifications/${id}`, { method: 'DELETE' });
      setDeviceNotifs((prev) => prev.filter((n) => n.id !== id));
      setDeviceTotal((t) => Math.max(0, t - 1));
    } catch {
      // ignore
    }
  };

  const handleClearDeviceNotifs = async () => {
    if (!window.confirm('Supprimer toutes les notifications capturées du téléphone ?')) return;
    try {
      await apiFetch('/api/device-notifications', { method: 'DELETE' });
      setDeviceNotifs([]);
      setDevicePackages([]);
      setDeviceTotal(0);
      setDeviceHasMore(false);
      showToast('Historique téléphone effacé');
    } catch {
      // ignore
    }
  };

  const handleRotateApiKey = async () => {
    if (!window.confirm('Régénérer la clé API Webhook ? L’ancienne clé cessera de fonctionner.')) {
      return;
    }
    try {
      const res = await apiFetch<{ api_key: string; endpoint: string }>('/api/admin/api-key/rotate', {
        method: 'POST',
      });
      setApiKeyInfo(res);
      setShowApiKey(true);
      showToast('Nouvelle clé API générée');
    } catch (err: any) {
      showToast(`Erreur : ${err?.message}`);
    }
  };

  const handleSaveSso = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSso(true);
    try {
      const base = (bootstrap?.oussamma_base_url || 'https://oussamma.tn').replace(/\/+$/, '');
      await apiFetch('/api/admin/sso', {
        method: 'POST',
        body: JSON.stringify({
          slug: 'oussamma',
          name: 'oussamma.tn (Super-Admin SSO)',
          issuer_url: base,
          authorize_url: `${base}/oauth/authorize`,
          token_url: `${base}/oauth/token`,
          userinfo_url: `${base}/oauth/userinfo`,
          client_id: ssoClientId.trim(),
          client_secret: ssoClientSecret.trim(),
          scopes: 'openid profile email roles',
          is_active: true,
        }),
      });
      setSsoClientSecret('');
      showToast('Configuration SSO oussamma.tn enregistrée');
      await Promise.all([loadBootstrap(), refreshAdminConfig()]);
    } catch (err: any) {
      showToast(`Erreur SSO : ${err?.message}`);
    } finally {
      setSavingSso(false);
    }
  };

  const handleForceSync = async () => {
    setSyncBusy(true);
    try {
      const res = await apiFetch<{
        connected: boolean;
        source: string;
        design?: DesignConfig;
        ai_enabled?: boolean;
      }>('/api/admin/ecosystem-sync', { method: 'POST' });
      setTheme(null);
      if (res.design) applyEcosystemTheme(res.design);
      await Promise.all([loadBootstrap(), refreshAdminConfig()]);
      showToast(
        res.ai_enabled
          ? 'Thème et config IA synchronisés depuis oussamma.tn !'
          : 'Thème synchronisé depuis oussamma.tn',
      );
    } catch (err: any) {
      showToast(`Erreur sync : ${err?.message}`);
    } finally {
      setSyncBusy(false);
    }
  };

  const handleSaveSyncClient = async (e: React.FormEvent) => {
    e.preventDefault();
    setSyncBusy(true);
    try {
      const res = await apiFetch<{
        source: string;
        ai_enabled: boolean;
        design?: DesignConfig;
      }>('/api/admin/sync-client', {
        method: 'PUT',
        body: JSON.stringify({
          sync_client_id: syncClientId.trim(),
          sync_client_secret: syncClientSecret.trim(),
        }),
      });
      setSyncClientSecret('');
      setTheme(null);
      if (res.design) applyEcosystemTheme(res.design);
      await Promise.all([loadBootstrap(), refreshAdminConfig()]);
      showToast(
        res.ai_enabled
          ? 'Client Sync enregistré : Thème + IA actifs !'
          : 'Client Sync enregistré (vérifiez que le rôle autorisé est strictement super-admin).',
      );
    } catch (err: any) {
      showToast(`Erreur Client Sync : ${err?.message}`);
    } finally {
      setSyncBusy(false);
    }
  };

  const handleTestAi = async () => {
    setSyncBusy(true);
    setAiTestReply('');
    try {
      const res = await apiFetch<{ provider: string; model: string; reply: string }>(
        '/api/admin/ai/test',
        { method: 'POST' },
      );
      setAiTestReply(`${res.provider} / ${res.model} → ${res.reply}`);
      showToast('Test IA réussi !');
    } catch (err: any) {
      setAiTestReply(`Erreur : ${err?.message || 'IA indisponible'}`);
      showToast(`Erreur IA : ${err?.message}`);
    } finally {
      setSyncBusy(false);
    }
  };

  const refreshRecap = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch<{ config?: RecapConfig; last_recap?: StoredRecap | null }>(
        '/api/admin/ai/recap',
      );
      if (res.config) setRecapConfig(res.config);
      if (res.last_recap !== undefined) setLastRecap(res.last_recap);
    } catch {
      // ignore
    }
  }, [user]);

  const handleSaveRecapConfig = async (next: RecapConfig) => {
    setRecapConfig(next);
    try {
      await apiFetch('/api/admin/ai/recap/config', {
        method: 'PUT',
        body: JSON.stringify(next),
      });
      showToast('Configuration du récap IA enregistrée');
    } catch (err: any) {
      showToast(`Erreur config récap : ${err?.message}`);
    }
  };

  const handleGenerateRecap = async () => {
    setRecapBusy(true);
    try {
      const res = await apiFetch<{ recap: StoredRecap }>('/api/admin/ai/recap', {
        method: 'POST',
        body: JSON.stringify(recapConfig),
      });
      if (res.recap) {
        setLastRecap(res.recap);
        showToast(
          res.recap.pushed_to_apk
            ? 'Récap IA généré et envoyé en Push !'
            : 'Récap IA généré avec succès !',
        );
      }
      refreshAllData();
    } catch (err: any) {
      showToast(`Erreur récap IA : ${err?.message || 'LLM indisponible'}`);
    } finally {
      setRecapBusy(false);
    }
  };

  const copyText = (text: string, label: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => showToast(`${label} copié`))
      .catch(() => showToast('Copie impossible'));
  };

  const ecosystemApps = bootstrap?.apps && bootstrap.apps.length > 0 ? bootstrap.apps : DEFAULT_APPS;
  const apkFullUrl = `${getAbsoluteBaseUrl()}/api/download/apk`;

  const filterCounts = useMemo(() => {
    const byApp = notifications.filter(
      (n) => appFilter === 'all' || (n.app_slug || 'system') === appFilter,
    );
    return {
      all: byApp.length,
      unread: byApp.filter((n) => !n.read_at).length,
      login: byApp.filter((n) => n.event_type === 'login').length,
      change: byApp.filter((n) => n.event_type === 'change').length,
      report: byApp.filter((n) => n.event_type === 'report').length,
      alert: byApp.filter((n) => n.event_type === 'alert' || n.priority === 'urgent').length,
      readCount: byApp.filter((n) => !!n.read_at).length,
    };
  }, [notifications, appFilter]);

  const filteredNotifications = useMemo(() => {
    const q = notifSearch.trim().toLowerCase();
    return notifications.filter((n) => {
      if (appFilter !== 'all' && (n.app_slug || 'system') !== appFilter) return false;
      if (filter === 'unread' && n.read_at) return false;
      if (filter === 'login' && n.event_type !== 'login') return false;
      if (filter === 'change' && n.event_type !== 'change') return false;
      if (filter === 'report' && n.event_type !== 'report') return false;
      if (filter === 'alert' && n.event_type !== 'alert' && n.priority !== 'urgent') return false;
      if (q) {
        const hay = `${n.title} ${n.body} ${n.source || ''} ${n.app_slug || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [notifications, filter, appFilter, notifSearch]);

  const groupedHomeNotifs = useMemo(
    () => groupByDate(homeNotifs, (n) => n.created_at),
    [homeNotifs],
  );

  const groupedInboxNotifs = useMemo(
    () => groupByDate(filteredNotifications, (n) => n.created_at),
    [filteredNotifications],
  );

  const filteredDeviceNotifs = useMemo(() => {
    const q = deviceSearch.trim().toLowerCase();
    if (!q) return deviceNotifs;
    return deviceNotifs.filter((d) => {
      const hay = `${d.title || ''} ${d.body || ''} ${d.big_text || ''} ${d.app_name || ''} ${d.package_name || ''} ${d.ai_summary || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [deviceNotifs, deviceSearch]);

  const groupedDeviceNotifs = useMemo(
    () => groupByDate(filteredDeviceNotifs, (d) => d.posted_at),
    [filteredDeviceNotifs],
  );

  const onlineAndroidDevice = useMemo(
    () => (stats?.devices || []).find((d) => d.online),
    [stats],
  );
  const latestAndroidDevice = useMemo(() => (stats?.devices || [])[0] || null, [stats]);
  const configuredSso = (bootstrap?.sso_providers || []).filter((p) => p.configured);

  if (!authReady) {
    return (
      <div className="login-page">
        <div className="card" style={{ textAlign: 'center', padding: 32 }}>
          <Shield size={32} style={{ color: 'var(--accent)', marginBottom: 10 }} />
          <div style={{ fontWeight: 700 }}>Chargement de la Tour de Contrôle…</div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // LOGIN SCREEN
  // =========================================================================
  if (!user) {
    return (
      <div className="login-page">
        {toast && <div className="toast">{toast}</div>}
        <div className="login-stack">
          <div className="login-hero">
            <div className="login-hero-icon" style={{ padding: 0, overflow: 'hidden' }}>
              <img
                src="/icon.png"
                alt="Oussamma Admin"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            </div>
            <span className="pill accent">
              <Radio size={13} /> SUPER-ADMIN UNIQUEMENT
            </span>
            <h1>Oussamma Admin</h1>
            <p>Tour de Contrôle &amp; Notifications · admin.oussamma.tn</p>
          </div>

          <div className="card">
            {loginError && (
              <div className="error-box" style={{ marginBottom: 14 }}>
                {loginError}
              </div>
            )}

            {configuredSso.length > 0 && (
              <div style={{ marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {configuredSso.map((p) => (
                  <button
                    key={p.slug}
                    className="btn btn-primary"
                    type="button"
                    onClick={() => startSsoLogin(p.slug)}
                  >
                    <KeyRound size={17} /> Connexion SSO · {p.name}
                  </button>
                ))}
              </div>
            )}

            <form className="form-grid" onSubmit={handleDirectLogin}>
              <div className="field">
                <label htmlFor="login-email">Compte Super-Admin oussamma.tn</label>
                <input
                  id="login-email"
                  className="input"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="oussama@oussamma.tn"
                  autoComplete="email"
                />
              </div>

              <div className="field">
                <label htmlFor="login-pass">Mot de passe oussamma.tn</label>
                <input
                  id="login-pass"
                  className="input"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  autoComplete="current-password"
                />
              </div>

              <button
                className={configuredSso.length > 0 ? 'btn btn-secondary' : 'btn btn-primary'}
                type="submit"
                disabled={loginBusy}
              >
                <Shield size={17} />
                {loginBusy ? 'Vérification Super-Admin…' : 'Se connecter (identifiants)'}
              </button>
            </form>

            {bootstrap?.allow_dev_sandbox && (
              <button
                className="btn btn-secondary"
                type="button"
                style={{ width: '100%', marginTop: 10 }}
                onClick={handleDevSandboxLogin}
              >
                Connexion Sandbox Dev (Local)
              </button>
            )}

            {native && (
              <div style={{ marginTop: 14, textAlign: 'center' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowServerCfg((v) => !v)}
                >
                  <Settings size={14} /> Serveur : {getApiBase()}
                </button>
                {showServerCfg && (
                  <div className="form-grid" style={{ marginTop: 10, textAlign: 'left' }}>
                    <input
                      className="input"
                      value={serverUrlInput}
                      onChange={(e) => setServerUrlInput(e.target.value)}
                      placeholder="https://admin.oussamma.tn"
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setNativeServerUrl(serverUrlInput);
                        setShowServerCfg(false);
                        loadBootstrap();
                        showToast('URL du serveur enregistrée');
                      }}
                    >
                      Enregistrer l’URL
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {!native && (
            <div className="card">
              <div className="card-header" style={{ marginBottom: 10 }}>
                <h2 className="card-title">
                  <Smartphone size={18} style={{ color: 'var(--accent)' }} />
                  Application Android (.apk)
                </h2>
                <span className={`pill ${bootstrap?.apk?.available ? 'success' : 'muted'}`}>
                  v{bootstrap?.apk?.version || '1.0.0'}
                </span>
              </div>
              <p className="card-subtitle" style={{ marginBottom: 14 }}>
                Installez l’APK pour recevoir les alertes push en direct et synchroniser les
                notifications de votre téléphone vers cette interface web.
              </p>
              {bootstrap?.apk?.available ? (
                <div className="btn-row">
                  <a
                    className="btn btn-primary"
                    href="/api/download/apk"
                    download="oussamma-admin.apk"
                    style={{ flex: 1 }}
                  >
                    <Download size={17} />
                    Télécharger l’APK ({formatBytes(bootstrap.apk.size_bytes)})
                  </a>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => copyText(apkFullUrl, 'Lien APK')}
                    title="Copier le lien direct APK"
                  >
                    <Copy size={16} />
                  </button>
                </div>
              ) : (
                <div className="pill warning">APK en cours de préparation…</div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // AUTHENTICATED APP (DIVERGED WEB vs MOBILE APK)
  // =========================================================================
  const headerTitle =
    tab === 'home'
      ? 'Accueil'
      : tab === 'inbox'
        ? 'Notifications'
        : tab === 'device'
          ? 'Notifs téléphone'
          : tab === 'recap'
            ? 'Récap IA'
            : tab === 'chat'
              ? 'Oussama IA'
              : 'Android, Écosystème & API';

  return (
    <div className="v2-layout">
      {toast && <div className="toast">{toast}</div>}

      {menuOpen && <div className="sidebar-backdrop" onClick={() => setMenuOpen(false)} />}

      {/* Sidebar / Mobile Drawer Menu */}
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`}>
        <div className="sidebar-header">
          <div className="brand">
            <div className="brand-icon" style={{ padding: 0, overflow: 'hidden' }}>
              <img
                src="/icon.png"
                alt="Oussamma Admin"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            </div>
            <div>
              <div className="brand-title">Oussamma Admin</div>
              <div className="brand-sub">{native ? 'Application APK' : 'Tour de Contrôle Web'}</div>
            </div>
          </div>
          <button
            className="icon-btn sidebar-close-btn"
            onClick={() => setMenuOpen(false)}
            aria-label="Fermer le menu"
          >
            <X size={17} />
          </button>
        </div>

        <div className="menu-section-label">Tour de Contrôle</div>
        <div className="menu-list">
          {/* APK-only Accueil (10 latest + infinite scroll) */}
          {native && (
            <button
              className={`menu-item ${tab === 'home' ? 'active' : ''}`}
              onClick={() => {
                setTab('home');
                setMenuOpen(false);
                loadInitialHomeFeed();
              }}
            >
              <span className="menu-item-left">
                <Home size={17} />
                <span className="menu-item-title">Accueil</span>
              </span>
              {(stats?.unread || 0) > 0 && (
                <span className="pill danger" style={{ padding: '1px 7px', fontSize: 11 }}>
                  {stats?.unread}
                </span>
              )}
            </button>
          )}

          <button
            className={`menu-item ${tab === 'inbox' ? 'active' : ''}`}
            onClick={() => {
              setTab('inbox');
              setMenuOpen(false);
            }}
          >
            <span className="menu-item-left">
              <Bell size={17} />
              <span className="menu-item-title">Notifications</span>
            </span>
            {!native && (stats?.unread || 0) > 0 && (
              <span className="pill danger" style={{ padding: '1px 7px', fontSize: 11 }}>
                {stats?.unread}
              </span>
            )}
          </button>

          {/* Captured device notifications viewer (Web + APK) */}
          <button
            className={`menu-item ${tab === 'device' ? 'active' : ''}`}
            onClick={() => {
              setTab('device');
              setMenuOpen(false);
              refreshDeviceNotifs();
            }}
          >
            <span className="menu-item-left">
              <Radar size={17} />
              <span className="menu-item-title">Notifs téléphone</span>
            </span>
            {deviceTotal > 0 && (
              <span className="pill accent" style={{ padding: '1px 7px', fontSize: 11 }}>
                {deviceTotal}
              </span>
            )}
          </button>

          <button
            className={`menu-item ${tab === 'recap' ? 'active' : ''}`}
            onClick={() => {
              setTab('recap');
              setMenuOpen(false);
              refreshRecap();
            }}
          >
            <span className="menu-item-left">
              <Sparkles size={17} />
              <span className="menu-item-title">Récap IA</span>
            </span>
          </button>

          <button
            className={`menu-item ${tab === 'chat' ? 'active' : ''}`}
            onClick={() => {
              setTab('chat');
              setMenuOpen(false);
            }}
          >
            <span className="menu-item-left">
              <MessageSquare size={17} />
              <span className="menu-item-title">Oussama IA</span>
            </span>
          </button>

          <button
            className={`menu-item ${tab === 'app' ? 'active' : ''}`}
            onClick={() => {
              setTab('app');
              setMenuOpen(false);
              if (native) refreshNativeStatus();
            }}
          >
            <span className="menu-item-left">
              <Smartphone size={17} />
              <span className="menu-item-title">Android &amp; API</span>
            </span>
          </button>
        </div>

        <div className="menu-section-label">Mes applications</div>
        <div className="menu-list">
          {ecosystemApps.map((app) => (
            <button
              key={app.slug}
              className="menu-item"
              onClick={() => openExternalApp(app.url)}
              title={`Ouvrir ${app.url}`}
            >
              <span className="menu-item-left">
                {getAppIcon(app.slug)}
                <span className="menu-item-text">
                  <span className="menu-item-title">{app.name}</span>
                  <span className="menu-item-sub">{app.description}</span>
                </span>
              </span>
              <ExternalLink size={14} style={{ flexShrink: 0, opacity: 0.65 }} />
            </button>
          ))}
        </div>

        <div className="sidebar-footer">
          <div style={{ fontWeight: 700, color: 'var(--text-secondary)' }}>{user.email}</div>
          <div>{sseConnected ? '● Flux temps réel actif' : '○ Reconnexion en cours…'}</div>
          <button
            className="btn btn-secondary btn-sm"
            style={{ marginTop: 8, width: '100%' }}
            onClick={handleLogout}
          >
            <LogOut size={14} /> Déconnexion
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="v2-content">
        <header className="topbar">
          <div className="topbar-inner" style={{ maxWidth: 1120 }}>
            <div className="brand">
              <button
                className="icon-btn mobile-menu-btn"
                onClick={() => setMenuOpen(true)}
                aria-label="Ouvrir le menu"
              >
                <Menu size={19} />
              </button>
              <div>
                <div className="brand-title">{headerTitle}</div>
                <div className="brand-sub">
                  {sseConnected ? 'Temps réel actif' : 'Reconnexion…'}
                  {(stats?.unread || 0) > 0 && tab !== 'device'
                    ? ` · ${stats?.unread} non lue(s)`
                    : ''}
                </div>
              </div>
            </div>

            <div className="topbar-actions">
              <button
                className="icon-btn"
                onClick={() => {
                  refreshAllData();
                  if (tab === 'home') loadInitialHomeFeed();
                  if (tab === 'device') refreshDeviceNotifs();
                }}
                title="Actualiser"
                aria-label="Actualiser"
              >
                <RefreshCw size={17} />
              </button>
              <button
                className="icon-btn"
                onClick={() =>
                  setTheme((t) => (t === null ? 'dark' : t === 'dark' ? 'light' : null))
                }
                title={
                  theme === null
                    ? `Thème synchronisé (${bootstrap?.design?.active_theme || 'oussamma.tn'})`
                    : theme === 'dark'
                      ? 'Mode sombre'
                      : 'Mode clair'
                }
                aria-label="Changer de thème"
              >
                {theme === 'dark' ? (
                  <Sun size={17} />
                ) : theme === 'light' ? (
                  <Sparkles size={17} />
                ) : (
                  <Moon size={17} />
                )}
              </button>
            </div>
          </div>
        </header>

        <main className="main-container" style={{ maxWidth: 1120 }}>
          {/* ======================== APK ACCUEIL (10 LATEST + INFINITE SCROLL) ======================== */}
          {tab === 'home' && (
            <section>
              {homeNotifs.length > 0 && (
                <div className="home-header-bar">
                  <span className="home-hint swipe-hint-mobile">
                    Glissez à gauche pour supprimer
                  </span>
                  <div className="btn-row" style={{ gap: 6, marginLeft: 'auto' }}>
                    {(stats?.unread || 0) > 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleMarkAllRead}
                      >
                        <CheckCheck size={13} /> Tout lu
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={handleClearAllNotifications}
                    >
                      <Trash2 size={13} /> Tout effacer
                    </button>
                  </div>
                </div>
              )}

              {homeNotifs.length === 0 ? (
                <div className="card">
                  <div className="empty-state">
                    <Bell size={34} style={{ opacity: 0.45 }} />
                    <div style={{ fontWeight: 700, color: 'var(--text)' }}>
                      Aucune notification pour le moment
                    </div>
                    <div style={{ fontSize: 13 }}>
                      Les 10 dernières notifications apparaîtront ici dès leur réception.
                    </div>
                  </div>
                </div>
              ) : (
                <div className="notif-list">
                  {groupedHomeNotifs.map((group) => (
                    <React.Fragment key={group.label}>
                      <div className="notif-group-header">{group.label}</div>
                      {group.items.map((n) => {
                        const ev = getEventMeta(n.event_type, n.priority);
                        const isUrgent = n.priority === 'urgent' || n.event_type === 'alert';
                        return (
                          <SwipeableNotifCard
                            key={n.id}
                            className={`${!n.read_at ? 'is-unread' : ''} ${isUrgent ? 'is-urgent' : ''}`}
                            onClick={() => {
                              if (!n.read_at) handleMarkRead(n.id);
                            }}
                            onDelete={() => handleDelete(n.id)}
                          >
                            {(triggerDelete) => (
                              <>
                                <div className={`ncard-avatar ${ev.cls}`}>
                                  {ev.icon}
                                  {!n.read_at && <span className="ncard-unread-dot" />}
                                </div>
                                <div className="ncard-main">
                                  <div className="ncard-head">
                                    <h3 className="ncard-title">{n.title}</h3>
                                    <span
                                      className="ncard-time"
                                      title={formatDateTime(n.created_at)}
                                    >
                                      {formatRelative(n.created_at)}
                                    </span>
                                  </div>
                                  <p className="ncard-body">{n.body}</p>
                                  <div className="ncard-foot">
                                    <div className="ncard-tags">
                                      <span className={`event-badge ${ev.cls}`}>
                                        {ev.label}
                                      </span>
                                      <span className="ncard-tag">
                                        {n.source || n.app_slug || 'Système'}
                                      </span>
                                    </div>
                                    <div className="ncard-actions">
                                      {n.url && (
                                        <button
                                          type="button"
                                          className="ncard-icon-btn"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            openExternalApp(n.url!);
                                          }}
                                          title="Ouvrir"
                                          aria-label="Ouvrir le lien"
                                        >
                                          <ExternalLink size={14} />
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        className="ncard-icon-btn danger"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          triggerDelete();
                                        }}
                                        title="Supprimer"
                                        aria-label="Supprimer la notification"
                                      >
                                        <Trash2 size={14} />
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              </>
                            )}
                          </SwipeableNotifCard>
                        );
                      })}
                    </React.Fragment>
                  ))}

                  <div ref={homeSentinelRef} style={{ padding: '10px 0', textAlign: 'center' }}>
                    {homeHasMore ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={homeLoadingMore}
                        onClick={loadMoreHomeFeed}
                      >
                        {homeLoadingMore ? 'Chargement…' : 'Charger les 10 suivantes'}
                      </button>
                    ) : (
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        Toutes les notifications sont affichées ({homeNotifs.length})
                      </span>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* ======================== NOTIFICATIONS (MODERN DESIGN + DELETE) ======================== */}
          {tab === 'inbox' && (
            <>
              <div className={`status-banner ${onlineAndroidDevice ? 'online' : 'offline'}`}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Smartphone size={19} />
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                      {onlineAndroidDevice
                        ? `Android en ligne : ${onlineAndroidDevice.device_name}`
                        : latestAndroidDevice
                          ? `Android hors ligne (${latestAndroidDevice.device_name})`
                          : 'Aucun téléphone Android connecté'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      {onlineAndroidDevice
                        ? `Dernier ping ${formatRelative(onlineAndroidDevice.last_seen_at)}`
                        : latestAndroidDevice
                          ? `Dernière activité : ${formatRelative(latestAndroidDevice.last_seen_at)}`
                          : 'Installez l’APK pour recevoir les alertes push en direct.'}
                    </div>
                  </div>
                </div>
                <div className="btn-row">
                  <span className={`pill ${onlineAndroidDevice ? 'success' : 'warning'}`}>
                    <span className="dot" />
                    {onlineAndroidDevice ? 'Connecté' : 'En attente'}
                  </span>
                  {!native && bootstrap?.apk?.available && (
                    <a
                      className="btn btn-secondary btn-sm"
                      href="/api/download/apk"
                      download="oussamma-admin.apk"
                    >
                      <Download size={14} /> APK
                    </a>
                  )}
                </div>
              </div>

              <div className="notif-kpi-strip">
                <div className="notif-kpi">
                  <div className="notif-kpi-icon muted">
                    <Bell size={18} />
                  </div>
                  <div>
                    <div className="notif-kpi-val">{stats?.total ?? 0}</div>
                    <div className="notif-kpi-lbl">Total</div>
                  </div>
                </div>
                <div className="notif-kpi">
                  <div className="notif-kpi-icon">
                    <BellRing size={18} />
                  </div>
                  <div>
                    <div className="notif-kpi-val" style={{ color: 'var(--accent)' }}>
                      {stats?.unread ?? 0}
                    </div>
                    <div className="notif-kpi-lbl">Non lues</div>
                  </div>
                </div>
                <div className="notif-kpi">
                  <div className="notif-kpi-icon success">
                    <CheckCheck size={18} />
                  </div>
                  <div>
                    <div className="notif-kpi-val" style={{ color: 'var(--success)' }}>
                      {stats?.delivered ?? 0}
                    </div>
                    <div className="notif-kpi-lbl">Reçues Android</div>
                  </div>
                </div>
                <div className="notif-kpi">
                  <div className="notif-kpi-icon danger">
                    <AlertTriangle size={18} />
                  </div>
                  <div>
                    <div className="notif-kpi-val" style={{ color: 'var(--danger)' }}>
                      {stats?.urgent ?? 0}
                    </div>
                    <div className="notif-kpi-lbl">Urgentes</div>
                  </div>
                </div>
              </div>

              <section className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <Bell size={19} style={{ color: 'var(--accent)' }} />
                      Flux des notifications ({filteredNotifications.length})
                    </h2>
                    <p className="card-subtitle">
                      Connexions, changements, rapports et alertes en temps réel.
                      <span className="swipe-hint-mobile"> Glissez à gauche pour supprimer.</span>
                    </p>
                  </div>
                  <div className="btn-row" style={{ gap: 6 }}>
                    {(stats?.unread || 0) > 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleMarkAllRead}
                      >
                        <CheckCheck size={14} /> Tout lu
                      </button>
                    )}
                    {filterCounts.readCount > 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleClearReadNotifications}
                        title="Supprimer uniquement les notifications déjà lues"
                      >
                        <Trash2 size={14} /> Effacer lues
                      </button>
                    )}
                    {(stats?.total || 0) > 0 && (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={handleClearAllNotifications}
                        title="Supprimer toutes les notifications"
                      >
                        <Trash2 size={14} /> Tout effacer
                      </button>
                    )}
                  </div>
                </div>

                <div className="notif-toolbar">
                  <div className="notif-search-row">
                    <div className="notif-search-box">
                      <Search size={15} className="notif-search-icon" />
                      <input
                        type="search"
                        className="notif-search-input"
                        placeholder="Rechercher un titre, message ou app…"
                        value={notifSearch}
                        onChange={(e) => setNotifSearch(e.target.value)}
                      />
                      {notifSearch && (
                        <button
                          type="button"
                          className="notif-search-clear"
                          onClick={() => setNotifSearch('')}
                          aria-label="Effacer la recherche"
                        >
                          <X size={13} />
                        </button>
                      )}
                    </div>

                    <select
                      className="select"
                      style={{ width: 'auto', minWidth: 175, padding: '8px 12px', fontSize: 13 }}
                      value={appFilter}
                      onChange={(e) => setAppFilter(e.target.value)}
                      aria-label="Filtrer par application"
                    >
                      <option value="all">Toutes les apps</option>
                      {ecosystemApps.map((a) => (
                        <option key={a.slug} value={a.slug}>
                          {a.name}
                        </option>
                      ))}
                      <option value="system">Système</option>
                    </select>
                  </div>

                  <div className="notif-filter-scroll">
                    {(
                      [
                        { id: 'all', label: 'Toutes', count: filterCounts.all },
                        { id: 'unread', label: 'Non lues', count: filterCounts.unread },
                        { id: 'login', label: 'Connexions', count: filterCounts.login },
                        { id: 'change', label: 'Changements', count: filterCounts.change },
                        { id: 'report', label: 'Rapports', count: filterCounts.report },
                        { id: 'alert', label: 'Alertes', count: filterCounts.alert },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        className={`filter-chip ${filter === f.id ? 'active' : ''}`}
                        onClick={() => setFilter(f.id)}
                      >
                        <span>{f.label}</span>
                        <span className="filter-chip-count">{f.count}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {filteredNotifications.length === 0 ? (
                  <div className="empty-state">
                    <Bell size={32} style={{ opacity: 0.45 }} />
                    <div style={{ fontWeight: 700, color: 'var(--text)' }}>
                      Aucune notification pour ce filtre
                    </div>
                    <div style={{ fontSize: 13 }}>
                      Les connexions, changements et rapports de vos applications apparaîtront ici
                      en temps réel.
                    </div>
                  </div>
                ) : (
                  <div className="notif-list">
                    {groupedInboxNotifs.map((group) => (
                      <React.Fragment key={group.label}>
                        <div className="notif-group-header">{group.label}</div>
                        {group.items.map((n) => {
                          const ev = getEventMeta(n.event_type, n.priority);
                          const isUrgent = n.priority === 'urgent' || n.event_type === 'alert';
                          return (
                            <SwipeableNotifCard
                              key={n.id}
                              className={`${!n.read_at ? 'is-unread' : ''} ${isUrgent ? 'is-urgent' : ''}`}
                              onDelete={() => handleDelete(n.id)}
                            >
                              {(triggerDelete) => (
                                <>
                                  <div className={`ncard-avatar ${ev.cls}`}>
                                    {ev.icon}
                                    {!n.read_at && <span className="ncard-unread-dot" />}
                                  </div>
                                  <div className="ncard-main">
                                    <div className="ncard-head">
                                      <h3 className="ncard-title">{n.title}</h3>
                                      <span
                                        className="ncard-time"
                                        title={formatDateTime(n.created_at)}
                                      >
                                        {formatRelative(n.created_at)}
                                      </span>
                                    </div>

                                    <p className="ncard-body">{n.body}</p>

                                    <div className="ncard-foot">
                                      <div className="ncard-tags">
                                        <span className={`event-badge ${ev.cls}`}>
                                          {ev.label}
                                        </span>
                                        <span className="ncard-tag">
                                          {n.source || n.app_slug || 'Système'}
                                        </span>
                                        {n.read_at ? (
                                          <span className="ncard-tag">Lue</span>
                                        ) : n.delivered_at ? (
                                          <span
                                            className="pill success"
                                            style={{ fontSize: 10.5, padding: '2px 7px' }}
                                          >
                                            <CheckCheck size={11} /> Reçue
                                          </span>
                                        ) : (
                                          <span className="ncard-tag">En attente</span>
                                        )}
                                      </div>

                                      <div className="ncard-actions">
                                        {n.url && (
                                          <button
                                            type="button"
                                            className="ncard-icon-btn"
                                            onClick={() => openExternalApp(n.url!)}
                                            title="Ouvrir l’application"
                                            aria-label="Ouvrir l’application"
                                          >
                                            <ExternalLink size={14} />
                                          </button>
                                        )}
                                        {!n.read_at && (
                                          <button
                                            type="button"
                                            className="ncard-icon-btn"
                                            onClick={() => handleMarkRead(n.id)}
                                            title="Marquer comme lue"
                                            aria-label="Marquer comme lue"
                                          >
                                            <Check size={14} />
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          className="ncard-icon-btn danger"
                                          onClick={triggerDelete}
                                          title="Supprimer"
                                          aria-label="Supprimer la notification"
                                        >
                                          <Trash2 size={14} />
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                </>
                              )}
                            </SwipeableNotifCard>
                          );
                        })}
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {/* ======================== CAPTURED ANDROID DEVICE NOTIFICATIONS (WEB + APK) ======================== */}
          {tab === 'device' && (
            <section className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">
                    <Radar size={19} style={{ color: 'var(--accent)' }} />
                    Notifs téléphone ({deviceTotal})
                  </h2>
                  <p className="card-subtitle">
                    Notifications capturées depuis Android, triées par priorité IA.
                    <span className="swipe-hint-mobile"> Glissez à gauche pour supprimer.</span>
                  </p>
                </div>
                {deviceTotal > 0 && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={handleClearDeviceNotifs}
                  >
                    <Trash2 size={13} /> Tout effacer
                  </button>
                )}
              </div>

              <div className="notif-toolbar">
                <div className="notif-search-row">
                  <div className="notif-search-box">
                    <Search size={15} className="notif-search-icon" />
                    <input
                      type="search"
                      className="notif-search-input"
                      placeholder="Rechercher une app, un titre ou un résumé IA…"
                      value={deviceSearch}
                      onChange={(e) => setDeviceSearch(e.target.value)}
                    />
                    {deviceSearch && (
                      <button
                        type="button"
                        className="notif-search-clear"
                        onClick={() => setDeviceSearch('')}
                        aria-label="Effacer la recherche"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>

                  <select
                    className="select"
                    style={{ width: 'auto', minWidth: 190, padding: '8px 12px', fontSize: 13 }}
                    value={devicePkgFilter}
                    onChange={(e) => {
                      const pkg = e.target.value;
                      setDevicePkgFilter(pkg);
                      refreshDeviceNotifs(pkg, devicePrioFilter);
                    }}
                  >
                    <option value="all">Toutes les apps ({deviceTotal})</option>
                    {devicePackages.map((p) => (
                      <option key={p.package_name} value={p.package_name}>
                        {p.app_name || p.package_name} ({p.count})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="notif-filter-scroll">
                  {(
                    [
                      { id: 'all', label: 'Toutes' },
                      { id: 'critical', label: 'Critique' },
                      { id: 'high', label: 'Haute' },
                      { id: 'normal', label: 'Normale' },
                      { id: 'low', label: 'Faible' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`filter-chip ${devicePrioFilter === p.id ? 'active' : ''}`}
                      onClick={() => {
                        setDevicePrioFilter(p.id);
                        refreshDeviceNotifs(devicePkgFilter, p.id);
                      }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredDeviceNotifs.length === 0 ? (
                <div className="empty-state">
                  <Smartphone size={32} style={{ opacity: 0.45 }} />
                  <div style={{ fontWeight: 700, color: 'var(--text)' }}>
                    Aucune notification capturée pour ce filtre
                  </div>
                  <div style={{ fontSize: 13 }}>
                    Configurez MacroDroid / Tasker avec le modèle JSON disponible dans{' '}
                    <strong>Android &amp; API</strong>.
                  </div>
                </div>
              ) : (
                <div className="notif-list">
                  {groupedDeviceNotifs.map((group) => (
                    <React.Fragment key={group.label}>
                      <div className="notif-group-header">{group.label}</div>
                      {group.items.map((d) => {
                        const prio = d.ai_priority || 'normal';
                        const prioLabel =
                          prio === 'critical'
                            ? 'Critique'
                            : prio === 'high'
                              ? 'Haute'
                              : prio === 'low'
                                ? 'Faible'
                                : 'Normale';
                        return (
                          <SwipeableNotifCard
                            key={d.id}
                            className={`prio-${prio}`}
                            onDelete={() => handleDeleteDeviceNotif(d.id)}
                          >
                            {(triggerDelete) => (
                              <>
                                <div className={`ncard-avatar ${prio}`}>
                                  {prio === 'critical' || prio === 'high' ? (
                                    <AlertTriangle size={17} />
                                  ) : (
                                    <Smartphone size={17} />
                                  )}
                                </div>
                                <div className="ncard-main">
                                  <div className="ncard-head">
                                    <h3 className="ncard-title">{d.title || d.app_name}</h3>
                                    <span
                                      className="ncard-time"
                                      title={formatDateTime(d.posted_at)}
                                    >
                                      {formatRelative(d.posted_at)}
                                    </span>
                                  </div>

                                  {(d.big_text || d.body) && (
                                    <p className="ncard-body">{d.big_text || d.body}</p>
                                  )}
                                  {d.sub_text && (
                                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                      {d.sub_text}
                                    </div>
                                  )}
                                  {(d.ai_summary || d.ai_reason) && (
                                    <div className="ai-box" style={{ marginTop: 2 }}>
                                      {d.ai_summary && (
                                        <div>
                                          <strong>IA :</strong> {d.ai_summary}
                                        </div>
                                      )}
                                      {d.ai_reason && (
                                        <div style={{ color: 'var(--text-secondary)' }}>
                                          <strong>Raison :</strong> {d.ai_reason}
                                        </div>
                                      )}
                                    </div>
                                  )}

                                  <div className="ncard-foot">
                                    <div className="ncard-tags">
                                      <span className={`prio-badge ${prio}`}>{prioLabel}</span>
                                      <span className="ncard-tag">
                                        {d.app_name || d.package_name}
                                      </span>
                                      {d.ai_category && (
                                        <span className="ncard-tag">{d.ai_category}</span>
                                      )}
                                      {d.ai_should_push && (
                                        <span
                                          className="pill danger"
                                          style={{ fontSize: 10.5, padding: '2px 7px' }}
                                        >
                                          Push envoyé
                                        </span>
                                      )}
                                    </div>
                                    <div className="ncard-actions">
                                      <button
                                        type="button"
                                        className="ncard-icon-btn"
                                        disabled={analyzingId === d.id}
                                        onClick={() => handleAnalyzeDeviceNotif(d.id)}
                                        title="Analyser l’importance avec le LLM"
                                        aria-label="Analyser avec l’IA"
                                      >
                                        <Sparkles size={14} />
                                      </button>
                                      <button
                                        type="button"
                                        className="ncard-icon-btn danger"
                                        onClick={triggerDelete}
                                        title="Supprimer"
                                        aria-label="Supprimer la notification"
                                      >
                                        <Trash2 size={14} />
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              </>
                            )}
                          </SwipeableNotifCard>
                        );
                      })}
                    </React.Fragment>
                  ))}

                  {deviceHasMore && (
                    <div style={{ textAlign: 'center', paddingTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={deviceLoadingMore}
                        onClick={loadMoreDeviceNotifs}
                      >
                        {deviceLoadingMore ? 'Chargement…' : 'Charger plus'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* ======================== OUSSAMA IA CHATBOT ======================== */}
          {tab === 'chat' && (
            <ChatView
              onOpenSettings={() => setTab('app')}
              showToast={showToast}
            />
          )}

          {/* ======================== RÉCAP IA & TEST LLM ======================== */}
          {tab === 'recap' && (
            <>
              <section className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <Sparkles size={19} style={{ color: 'var(--accent)' }} />
                      Récapitulatif IA des notifications
                    </h2>
                    <p className="card-subtitle">
                      Vérifiez que votre LLM est actif, configurez le périmètre du récap et générez
                      une synthèse à la demande.
                    </p>
                  </div>
                  <span className={`pill ${ecosystem?.ai_enabled ? 'success' : 'warning'}`}>
                    <span className="dot" />
                    {ecosystem?.ai_enabled
                      ? `${ecosystem.ai_provider} / ${ecosystem.ai_model}`
                      : 'IA non synchronisée'}
                  </span>
                </div>

                <div className="btn-row" style={{ marginBottom: 14 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={recapBusy}
                    onClick={handleGenerateRecap}
                  >
                    <Sparkles size={16} />
                    {recapBusy ? 'Génération du récap…' : 'Générer un récap IA maintenant'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={syncBusy}
                    onClick={handleTestAi}
                  >
                    <Radio size={15} />
                    {syncBusy ? 'Test en cours…' : 'Tester l’IA'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setTab('app')}
                  >
                    <Settings size={15} /> Config Sync IA
                  </button>
                </div>

                {aiTestReply && (
                  <div className="code-block" style={{ marginBottom: 14 }}>
                    {aiTestReply}
                  </div>
                )}

                <div className="form-grid" style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                  <div className="form-row-2">
                    <div className="field">
                      <label htmlFor="recap-period">Période analysée</label>
                      <select
                        id="recap-period"
                        className="select"
                        value={recapConfig.period_hours}
                        onChange={(e) =>
                          handleSaveRecapConfig({
                            ...recapConfig,
                            period_hours: Number(e.target.value),
                          })
                        }
                      >
                        <option value={6}>Dernières 6 heures</option>
                        <option value={12}>Dernières 12 heures</option>
                        <option value={24}>Dernières 24 heures</option>
                        <option value={48}>Dernières 48 heures</option>
                        <option value={168}>Derniers 7 jours</option>
                      </select>
                    </div>

                    <div className="field">
                      <label>Sources incluses &amp; envoi</label>
                      <div className="btn-row" style={{ gap: 8, paddingTop: 4 }}>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                          <input
                            type="checkbox"
                            checked={recapConfig.include_apps}
                            onChange={(e) =>
                              handleSaveRecapConfig({
                                ...recapConfig,
                                include_apps: e.target.checked,
                              })
                            }
                          />
                          Apps
                        </label>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                          <input
                            type="checkbox"
                            checked={recapConfig.include_device}
                            onChange={(e) =>
                              handleSaveRecapConfig({
                                ...recapConfig,
                                include_device: e.target.checked,
                              })
                            }
                          />
                          Téléphone
                        </label>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                          <input
                            type="checkbox"
                            checked={recapConfig.send_push}
                            onChange={(e) =>
                              handleSaveRecapConfig({
                                ...recapConfig,
                                send_push: e.target.checked,
                              })
                            }
                          />
                          Envoyer en Push APK
                        </label>
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              <section className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <FileText size={18} style={{ color: 'var(--accent)' }} />
                      Dernier récapitulatif généré
                    </h2>
                    {lastRecap && (
                      <p className="card-subtitle">
                        {formatDateTime(lastRecap.generated_at)} · {lastRecap.period_hours}h ·{' '}
                        {lastRecap.app_notifs_count} apps · {lastRecap.device_notifs_count}{' '}
                        téléphone · {lastRecap.urgent_count} urgente(s) · {lastRecap.provider}/
                        {lastRecap.model}
                      </p>
                    )}
                  </div>
                  {lastRecap?.pushed_to_apk && (
                    <span className="pill success">Envoyé en Push</span>
                  )}
                </div>

                {lastRecap ? (
                  <div className="code-block" style={{ fontFamily: 'inherit', fontSize: 14, lineHeight: 1.55 }}>
                    {lastRecap.summary}
                  </div>
                ) : (
                  <div className="empty-state">
                    <Sparkles size={30} style={{ opacity: 0.45 }} />
                    <div>Aucun récap généré pour le moment.</div>
                    <div style={{ fontSize: 13 }}>
                      Cliquez sur <strong>Générer un récap IA maintenant</strong> pour obtenir une
                      synthèse de vos notifications.
                    </div>
                  </div>
                )}
              </section>
            </>
          )}

          {/* ======================== ANDROID, ECOSYSTEM SYNC & API ======================== */}
          {tab === 'app' && (
            <>
              {native && (
                <>
                  {/* Play-Protect-safe capture relay instructions (MacroDroid / Tasker) */}
                  <section className="card">
                    <div className="card-header">
                      <div>
                        <h2 className="card-title">
                          <Radar size={19} style={{ color: 'var(--accent)' }} />
                          Capture des notifications (via MacroDroid / Tasker)
                        </h2>
                        <p className="card-subtitle">
                          Envoyez les détails complets depuis MacroDroid : le LLM configuré analyse
                          chaque notification, lui attribue une couleur de priorité et envoie un
                          push si une alerte est justifiée.
                        </p>
                      </div>
                      <span className="pill success">IA Auto-Triage</span>
                    </div>

                    <div className="code-block">
                      {`POST ${getAbsoluteBaseUrl()}/api/device-notifications
Header: X-API-Key: <VOTRE_CLE_API>
Header: Content-Type: application/json
Body:
{
  "device_name": "Mon Android",
  "package_name": "{not_app_package}",
  "app_name": "{not_app_name}",
  "title": "{not_title}",
  "body": "{notification}",
  "big_text": "{not_big_text}",
  "sub_text": "{not_sub_text}",
  "ticker": "{not_ticker}",
  "category": "{not_category}",
  "channel_id": "{not_channel_id}"
}`}
                    </div>
                  </section>

                  <section className="card">
                    <div className="card-header">
                      <div>
                        <h2 className="card-title">
                          <Smartphone size={19} style={{ color: 'var(--accent)' }} />
                          Service Push Android natif
                        </h2>
                        <p className="card-subtitle">
                          Maintient la réception instantanée même écran verrouillé ou app fermée.
                        </p>
                      </div>
                      <span className={`pill ${nativeStatus?.running ? 'success' : 'danger'}`}>
                        <span className="dot" />
                        {nativeStatus?.running ? 'Actif en arrière-plan' : 'Arrêté'}
                      </span>
                    </div>

                    <div className="btn-row" style={{ marginBottom: 14 }}>
                      <span
                        className={`pill ${
                          nativeStatus?.notificationsEnabled ? 'success' : 'danger'
                        }`}
                      >
                        Notifications :{' '}
                        {nativeStatus?.notificationsEnabled ? 'Autorisées' : 'Bloquées'}
                      </span>
                      <span
                        className={`pill ${
                          nativeStatus?.ignoringBatteryOptimizations ? 'success' : 'warning'
                        }`}
                      >
                        Batterie :{' '}
                        {nativeStatus?.ignoringBatteryOptimizations
                          ? 'Non restreinte (OK)'
                          : 'Optimisée (à désactiver)'}
                      </span>
                    </div>

                    <div className="btn-row">
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={async () => {
                          await requestNotificationPermission();
                          const ok = await startNativePushService();
                          await refreshNativeStatus();
                          showToast(ok ? 'Service Push Android démarré !' : 'Impossible de démarrer');
                        }}
                      >
                        <Radio size={16} /> Démarrer / Relancer le service
                      </button>

                      {!nativeStatus?.ignoringBatteryOptimizations && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={async () => {
                            await requestUnrestrictedBattery();
                            setTimeout(refreshNativeStatus, 1500);
                          }}
                        >
                          <BatteryCharging size={16} /> Autoriser hors batterie
                        </button>
                      )}

                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={async () => {
                          const ok = await triggerNativeLocalTest(
                            'Test local Oussamma Admin',
                            'Les notifications Android fonctionnent parfaitement !',
                          );
                          showToast(ok ? 'Notification locale envoyée' : 'Permission requise');
                        }}
                      >
                        <BellRing size={16} /> Test notif locale
                      </button>
                    </div>
                  </section>
                </>
              )}

              {/* APK Download Card */}
              <section className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <Download size={19} style={{ color: 'var(--accent)' }} />
                      Télécharger l’APK Android (`oussamma-admin.apk`)
                    </h2>
                    <p className="card-subtitle">
                      Lien direct hébergé sur Coolify pour installer ou mettre à jour votre app.
                    </p>
                  </div>
                  <span className={`pill ${bootstrap?.apk?.available ? 'success' : 'warning'}`}>
                    v{bootstrap?.apk?.version || '1.0.0'} · {formatBytes(bootstrap?.apk?.size_bytes)}
                  </span>
                </div>

                <div className="code-block" style={{ marginBottom: 12 }}>
                  {apkFullUrl}
                </div>

                <div className="btn-row">
                  <a className="btn btn-primary" href={apkFullUrl} download="oussamma-admin.apk">
                    <Download size={16} /> Télécharger oussamma-admin.apk
                  </a>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => copyText(apkFullUrl, 'Lien APK')}
                  >
                    <Copy size={16} /> Copier le lien
                  </button>
                </div>

                {bootstrap?.apk?.sha256 && (
                  <div
                    style={{
                      marginTop: 10,
                      fontSize: 11,
                      color: 'var(--text-muted)',
                      wordBreak: 'break-all',
                    }}
                  >
                    SHA-256 : {bootstrap.apk.sha256}
                  </div>
                )}
              </section>

              {/* Webhook API Key Card */}
              <section className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <KeyRound size={19} style={{ color: 'var(--accent)' }} />
                      API d’événements (Webhook pour vos apps)
                    </h2>
                    <p className="card-subtitle">
                      Vos applications envoient automatiquement leurs connexions, changements et
                      rapports vers cet endpoint.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={handleRotateApiKey}
                  >
                    <RefreshCw size={13} /> Régénérer
                  </button>
                </div>

                {apiKeyInfo && (
                  <>
                    <div className="btn-row" style={{ marginBottom: 10 }}>
                      <code className="code-block" style={{ flex: 1, padding: '9px 12px' }}>
                        {showApiKey
                          ? apiKeyInfo.api_key
                          : `${apiKeyInfo.api_key.slice(0, 9)}••••••••••••••••••••••••`}
                      </code>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setShowApiKey((v) => !v)}
                        title={showApiKey ? 'Masquer' : 'Afficher'}
                      >
                        {showApiKey ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => copyText(apiKeyInfo.api_key, 'Clé API')}
                        title="Copier la clé"
                      >
                        <Copy size={16} />
                      </button>
                    </div>

                    <div className="code-block">
                      {`curl -X POST ${apiKeyInfo.endpoint} \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${showApiKey ? apiKeyInfo.api_key : '<VOTRE_CLE_API>'}" \\
  -d '{
    "app_slug": "info",
    "event_type": "report",
    "source": "info.oussamma.tn",
    "title": "Nouveau rapport généré",
    "body": "Le rapport quotidien est prêt.",
    "url": "https://info.oussamma.tn",
    "priority": "normal"
  }'`}
                    </div>
                  </>
                )}
              </section>

              {/* Ecosystem Sync: Theme + AI Config from oussamma.tn */}
              <section className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <Sparkles size={19} style={{ color: 'var(--accent)' }} />
                      Synchronisation Écosystème `oussamma.tn` (Thème + IA)
                    </h2>
                    <p className="card-subtitle">
                      {ecosystem?.source ||
                        'Synchronise automatiquement le thème et la config IA depuis oussamma.tn.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={syncBusy}
                    onClick={handleForceSync}
                  >
                    <RefreshCw size={14} /> {syncBusy ? 'Sync…' : 'Synchroniser'}
                  </button>
                </div>

                <div className="btn-row" style={{ marginBottom: 14 }}>
                  <span className={`pill ${ecosystem?.connected ? 'success' : 'warning'}`}>
                    <span className="dot" />
                    {ecosystem?.connected ? 'Connecté à oussamma.tn' : 'Hors ligne'}
                  </span>
                  <span className="pill accent">
                    Thème :{' '}
                    {ecosystem?.design?.active_theme ||
                      bootstrap?.design?.active_theme ||
                      'obsidian-brass'}
                  </span>
                  {(ecosystem?.design?.custom_accent || bootstrap?.design?.custom_accent) && (
                    <span className="pill muted">
                      Accent : {ecosystem?.design?.custom_accent || bootstrap?.design?.custom_accent}
                    </span>
                  )}
                  <span className={`pill ${ecosystem?.ai_enabled ? 'success' : 'muted'}`}>
                    IA :{' '}
                    {ecosystem?.ai_enabled
                      ? `${ecosystem.ai_provider} / ${ecosystem.ai_model}`
                      : 'Non synchronisée'}
                  </span>
                </div>

                <div className="btn-row" style={{ marginBottom: 14 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={syncBusy}
                    onClick={handleTestAi}
                  >
                    <Sparkles size={14} /> {syncBusy ? 'Test…' : 'Tester l’IA synchronisée'}
                  </button>
                </div>

                {aiTestReply && (
                  <div className="code-block" style={{ marginBottom: 14 }}>
                    {aiTestReply}
                  </div>
                )}

                <form className="form-grid" onSubmit={handleSaveSyncClient}>
                  <div className="card-subtitle" style={{ marginBottom: 2 }}>
                    Client OIDC <strong>strictement réservé à `super-admin`</strong> pour récupérer
                    la config IA (<code>/api/admin/ecosystem-sync</code>) :
                  </div>
                  <div className="form-row-2">
                    <div className="field">
                      <label htmlFor="sync-cid">Client ID Sync Super-Admin</label>
                      <input
                        id="sync-cid"
                        className="input"
                        value={syncClientId}
                        onChange={(e) => setSyncClientId(e.target.value)}
                        placeholder="oidc_..."
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="sync-csec">Client Secret Sync</label>
                      <input
                        id="sync-csec"
                        className="input"
                        type="password"
                        value={syncClientSecret}
                        onChange={(e) => setSyncClientSecret(e.target.value)}
                        placeholder={
                          syncSecretConfigured
                            ? '•••••••• (laissez vide pour conserver)'
                            : 'sec_...'
                        }
                      />
                    </div>
                  </div>
                  <div>
                    <button className="btn btn-secondary" type="submit" disabled={syncBusy}>
                      {syncBusy ? 'Enregistrement…' : 'Enregistrer le Client Sync (IA)'}
                    </button>
                  </div>
                </form>
              </section>

              {/* SSO OIDC Config */}
              <section className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <Settings size={19} style={{ color: 'var(--accent)' }} />
                      SSO OIDC `oussamma.tn`
                    </h2>
                    <p className="card-subtitle">
                      URI de redirection :{' '}
                      <code>
                        {ssoProviders.find((p) => p.slug === 'oussamma')?.redirect_uri ||
                          'https://admin.oussamma.tn/callback'}
                      </code>
                      {' · '}Endpoints : <code>/oauth/authorize</code>, <code>/oauth/token</code>
                    </p>
                  </div>
                </div>

                <form className="form-grid" onSubmit={handleSaveSso}>
                  <div className="form-row-2">
                    <div className="field">
                      <label htmlFor="sso-cid">Client ID OIDC</label>
                      <input
                        id="sso-cid"
                        className="input"
                        value={ssoClientId}
                        onChange={(e) => setSsoClientId(e.target.value)}
                        placeholder="oidc_..."
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="sso-csec">Client Secret OIDC</label>
                      <input
                        id="sso-csec"
                        className="input"
                        type="password"
                        value={ssoClientSecret}
                        onChange={(e) => setSsoClientSecret(e.target.value)}
                        placeholder="Laissez vide pour conserver l’existant"
                      />
                    </div>
                  </div>
                  <div>
                    <button className="btn btn-secondary" type="submit" disabled={savingSso}>
                      {savingSso ? 'Enregistrement…' : 'Enregistrer le SSO OIDC'}
                    </button>
                  </div>
                </form>
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
