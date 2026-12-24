import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BatteryCharging,
  Bell,
  BellRing,
  Check,
  CheckCheck,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  Moon,
  Radio,
  RefreshCw,
  Send,
  Settings,
  Shield,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Zap,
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
  getNativePushStatus,
  NativeServiceStatus,
  playPingSound,
  registerDeepLinkAuthListener,
  requestNotificationPermission,
  requestUnrestrictedBattery,
  startNativePushService,
  startSsoLogin,
  stopNativePushService,
  triggerNativeLocalTest,
} from './native';
import {
  BootstrapResponse,
  DesignConfig,
  EcosystemSyncInfo,
  PushNotificationItem,
  PushStatsResponse,
  SsoProviderAdmin,
  User,
} from './types';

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

type TabKey = 'control' | 'inbox' | 'app';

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

export default function App() {
  const native = isNativeApp();

  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [tab, setTab] = useState<TabKey>('control');
  const [theme, setTheme] = useState<'dark' | 'light' | null>(null);

  // Login state
  const [email, setEmail] = useState('oussama@oussamma.tn');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [serverUrlInput, setServerUrlInput] = useState(getApiBase() || DEFAULT_PROD_URL);
  const [showServerCfg, setShowServerCfg] = useState(false);

  // Push Control Tower state
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [priority, setPriority] = useState<'normal' | 'urgent'>('normal');
  const [source, setSource] = useState('Tour de Contrôle');
  const [sending, setSending] = useState(false);

  // Inbox & Stats
  const [notifications, setNotifications] = useState<PushNotificationItem[]>([]);
  const [filter, setFilter] = useState<'all' | 'unread' | 'urgent'>('all');
  const [stats, setStats] = useState<PushStatsResponse | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  // Native Android status
  const [nativeStatus, setNativeStatus] = useState<NativeServiceStatus | null>(null);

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

  // Toast
  const [toast, setToast] = useState('');
  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 3800);
  }, []);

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
      // ignore if offline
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

  // Capture #sso_token on web or deep link on Android APK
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

  const refreshAllData = useCallback(async () => {
    if (!user) return;
    try {
      const [listRes, statsRes] = await Promise.all([
        apiFetch<{ notifications: PushNotificationItem[] }>('/api/push/notifications?limit=150'),
        apiFetch<PushStatsResponse>('/api/push/stats'),
      ]);
      setNotifications(listRes.notifications || []);
      setStats(statsRes);
    } catch {
      // ignore transient network errors
    }
  }, [user]);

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
    const st = await getNativePushStatus();
    setNativeStatus(st);
  }, [native]);

  // Start Android Foreground Push Service automatically after Super-Admin login
  useEffect(() => {
    if (!user) return;
    refreshAllData();
    refreshAdminConfig();
    if (native) {
      startNativePushService().then(() => refreshNativeStatus());
    }
  }, [user, native, refreshAllData, refreshAdminConfig, refreshNativeStatus]);

  // Real-time SSE stream for instant updates in Control Tower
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
        setNotifications((prev) => {
          if (prev.some((n) => n.id === item.id)) return prev;
          return [item, ...prev];
        });
        playPingSound(item.priority === 'urgent');
        refreshAllData();
      } catch {
        refreshAllData();
      }
    });

    es.addEventListener('updated', (ev) => {
      try {
        const updated: PushNotificationItem = JSON.parse((ev as MessageEvent).data);
        setNotifications((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
        refreshAllData();
      } catch {
        refreshAllData();
      }
    });

    es.addEventListener('deleted', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data);
        setNotifications((prev) => prev.filter((n) => n.id !== parsed.id));
        refreshAllData();
      } catch {
        refreshAllData();
      }
    });

    es.addEventListener('refresh', () => refreshAllData());
    es.addEventListener('device_status', () => refreshAllData());

    const timer = window.setInterval(refreshAllData, 30000);
    return () => {
      es.close();
      setSseConnected(false);
      window.clearInterval(timer);
    };
  }, [user, refreshAllData]);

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
    setStats(null);
    showToast('Déconnecté');
  };

  const handleSendPush = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim()) {
      showToast('Veuillez saisir un titre et un texte.');
      return;
    }
    setSending(true);
    try {
      await apiFetch('/api/push/send', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          body: body.trim(),
          priority,
          source: source.trim() || 'Tour de Contrôle',
        }),
      });
      setTitle('');
      setBody('');
      setPriority('normal');
      showToast('🚀 Notification Push envoyée vers votre Android !');
      refreshAllData();
    } catch (err: any) {
      showToast(`Erreur : ${err?.message || 'Envoi impossible'}`);
    } finally {
      setSending(false);
    }
  };

  const handleQuickTestPush = async () => {
    setSending(true);
    try {
      const nowStr = new Date().toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      await apiFetch('/api/push/send', {
        method: 'POST',
        body: JSON.stringify({
          title: 'Test Tour de Contrôle',
          body: `Liaison Push Android active à ${nowStr} depuis admin.oussamma.tn`,
          priority: 'normal',
          source: 'Test',
        }),
      });
      showToast('Push de test envoyé !');
      refreshAllData();
    } catch (err: any) {
      showToast(`Erreur : ${err?.message || 'Test impossible'}`);
    } finally {
      setSending(false);
    }
  };

  const handleMarkRead = async (id: number) => {
    try {
      await apiFetch(`/api/push/${id}/read`, { method: 'POST' });
      refreshAllData();
    } catch {
      // ignore
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await apiFetch('/api/push/read-all', { method: 'POST' });
      showToast('Toutes les notifications marquées comme lues');
      refreshAllData();
    } catch {
      // ignore
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiFetch(`/api/push/${id}`, { method: 'DELETE' });
      setNotifications((prev) => prev.filter((n) => n.id !== id));
      refreshAllData();
    } catch {
      // ignore
    }
  };

  const handleResend = async (n: PushNotificationItem) => {
    try {
      await apiFetch('/api/push/send', {
        method: 'POST',
        body: JSON.stringify({
          title: n.title,
          body: n.body,
          priority: n.priority,
          source: n.source || 'Tour de Contrôle',
        }),
      });
      showToast('Notification renvoyée !');
      refreshAllData();
    } catch (err: any) {
      showToast(`Erreur : ${err?.message}`);
    }
  };

  const handleRotateApiKey = async () => {
    if (!window.confirm('Régénérer la clé API Push ? L’ancienne clé cessera de fonctionner.')) {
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

  const copyText = (text: string, label: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => showToast(`${label} copié`))
      .catch(() => showToast('Copie impossible'));
  };

  const apkFullUrl = `${getAbsoluteBaseUrl()}/api/download/apk`;

  const filteredNotifications = useMemo(() => {
    if (filter === 'unread') return notifications.filter((n) => !n.read_at);
    if (filter === 'urgent') return notifications.filter((n) => n.priority === 'urgent');
    return notifications;
  }, [notifications, filter]);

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
  // LOGIN SCREEN (Strict Super-Admin Only + Direct APK Download Link on Web)
  // =========================================================================
  if (!user) {
    return (
      <div className="login-page">
        {toast && <div className="toast">{toast}</div>}
        <div className="login-stack">
          <div className="login-hero">
            <div className="login-hero-icon">
              <Shield size={32} strokeWidth={2.2} />
            </div>
            <span className="pill accent">
              <Radio size={13} /> SUPER-ADMIN UNIQUEMENT
            </span>
            <h1>Oussamma Admin</h1>
            <p>Tour de Contrôle &amp; Push Android · admin.oussamma.tn</p>
          </div>

          <div className="card">
            {loginError && (
              <div className="error-box" style={{ marginBottom: 14 }}>
                {loginError}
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

              <button className="btn btn-primary" type="submit" disabled={loginBusy}>
                <Shield size={17} />
                {loginBusy ? 'Vérification Super-Admin…' : 'Se connecter (Super-Admin)'}
              </button>
            </form>

            {configuredSso.length > 0 && (
              <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {configuredSso.map((p) => (
                  <button
                    key={p.slug}
                    className="btn btn-secondary"
                    type="button"
                    onClick={() => startSsoLogin(p.slug)}
                  >
                    <KeyRound size={16} /> Connexion SSO · {p.name}
                  </button>
                ))}
              </div>
            )}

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
                Installez l’application personnelle Super-Admin sur votre téléphone Android pour
                recevoir instantanément les notifications push de la Tour de Contrôle.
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
  // AUTHENTICATED CONTROL TOWER
  // =========================================================================
  return (
    <div className="app-shell">
      {toast && <div className="toast">{toast}</div>}

      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-icon">
              <Shield size={20} strokeWidth={2.3} />
            </div>
            <div>
              <div className="brand-title">Oussamma Admin</div>
              <div className="brand-sub">
                Tour de Contrôle · {sseConnected ? 'Temps réel actif' : 'Reconnexion…'}
              </div>
            </div>
          </div>

          <nav className="desktop-tabs">
            <button
              className={`tab-btn ${tab === 'control' ? 'active' : ''}`}
              onClick={() => setTab('control')}
            >
              <Send size={16} /> Envoyer Push
            </button>
            <button
              className={`tab-btn ${tab === 'inbox' ? 'active' : ''}`}
              onClick={() => setTab('inbox')}
            >
              <Bell size={16} /> Historique
              {(stats?.unread || 0) > 0 && (
                <span className="pill danger" style={{ padding: '1px 7px', fontSize: 11 }}>
                  {stats?.unread}
                </span>
              )}
            </button>
            <button
              className={`tab-btn ${tab === 'app' ? 'active' : ''}`}
              onClick={() => setTab('app')}
            >
              <Smartphone size={16} /> App Android &amp; API
            </button>
          </nav>

          <div className="topbar-actions">
            <button
              className="icon-btn"
              onClick={() => refreshAllData()}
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
                  ? `Thème synchronisé (${bootstrap?.design?.active_theme || 'oussamma.tn'}) — cliquer pour changer`
                  : theme === 'dark'
                    ? 'Mode sombre — cliquer pour mode clair'
                    : 'Mode clair — cliquer pour synchroniser oussamma.tn'
              }
              aria-label="Changer de thème"
            >
              {theme === 'dark' ? <Sun size={17} /> : theme === 'light' ? <Sparkles size={17} /> : <Moon size={17} />}
            </button>
            <button
              className="icon-btn"
              onClick={handleLogout}
              title={`Déconnexion (${user.email})`}
              aria-label="Déconnexion"
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </header>

      <main className="main-container">
        {/* ======================== TAB 1: CONTROL TOWER ======================== */}
        {tab === 'control' && (
          <>
            {/* Android Device Presence Banner */}
            <div className={`status-banner ${onlineAndroidDevice ? 'online' : 'offline'}`}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Smartphone size={20} />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>
                    {onlineAndroidDevice
                      ? `Android connecté : ${onlineAndroidDevice.device_name}`
                      : latestAndroidDevice
                        ? `Android hors ligne (${latestAndroidDevice.device_name})`
                        : 'Aucun appareil Android connecté pour le moment'}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {onlineAndroidDevice
                      ? `Service Push actif · dernier ping ${formatRelative(onlineAndroidDevice.last_seen_at)}`
                      : latestAndroidDevice
                        ? `Dernière activité : ${formatRelative(latestAndroidDevice.last_seen_at)}`
                        : 'Installez l’APK sur votre téléphone et connectez-vous en Super-Admin.'}
                  </div>
                </div>
              </div>
              <div className="btn-row">
                <span className={`pill ${onlineAndroidDevice ? 'success' : 'warning'}`}>
                  <span className="dot" />
                  {onlineAndroidDevice ? 'En ligne' : 'En attente'}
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

            {/* KPI Stats */}
            <div className="stats-grid">
              <div className="stat-card">
                <span className="stat-label">Total envoyées</span>
                <span className="stat-value">{stats?.total ?? 0}</span>
              </div>
              <div className="stat-card">
                <span className="stat-label">Non lues</span>
                <span className="stat-value" style={{ color: 'var(--accent)' }}>
                  {stats?.unread ?? 0}
                </span>
              </div>
              <div className="stat-card">
                <span className="stat-label">Reçues Android</span>
                <span className="stat-value" style={{ color: 'var(--success)' }}>
                  {stats?.delivered ?? 0}
                </span>
              </div>
              <div className="stat-card">
                <span className="stat-label">Urgentes</span>
                <span className="stat-value" style={{ color: 'var(--danger)' }}>
                  {stats?.urgent ?? 0}
                </span>
              </div>
            </div>

            {/* Push Composer */}
            <section className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">
                    <BellRing size={19} style={{ color: 'var(--accent)' }} />
                    Envoyer une notification Push
                  </h2>
                  <p className="card-subtitle">
                    Envoi direct vers votre application Android Super-Admin avec titre et texte.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={sending}
                  onClick={handleQuickTestPush}
                >
                  <Zap size={14} /> Test rapide
                </button>
              </div>

              <form className="form-grid" onSubmit={handleSendPush}>
                <div className="field">
                  <label htmlFor="push-title">Titre de la notification *</label>
                  <input
                    id="push-title"
                    className="input"
                    type="text"
                    required
                    maxLength={200}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Ex : Déploiement Coolify terminé, Alerte serveur…"
                  />
                </div>

                <div className="field">
                  <label htmlFor="push-body">Texte de la notification *</label>
                  <textarea
                    id="push-body"
                    className="textarea"
                    required
                    maxLength={2000}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder="Saisissez le message qui s’affichera dans la notification Android…"
                  />
                </div>

                <div className="form-row-2">
                  <div className="field">
                    <label>Priorité</label>
                    <div className="priority-toggle">
                      <button
                        type="button"
                        className={`priority-opt ${priority === 'normal' ? 'active-normal' : ''}`}
                        onClick={() => setPriority('normal')}
                      >
                        <Bell size={15} /> Normale
                      </button>
                      <button
                        type="button"
                        className={`priority-opt ${priority === 'urgent' ? 'active-urgent' : ''}`}
                        onClick={() => setPriority('urgent')}
                      >
                        <AlertTriangle size={15} /> Urgente
                      </button>
                    </div>
                  </div>

                  <div className="field">
                    <label htmlFor="push-source">Source / Étiquette</label>
                    <input
                      id="push-source"
                      className="input"
                      type="text"
                      maxLength={64}
                      value={source}
                      onChange={(e) => setSource(e.target.value)}
                      placeholder="Tour de Contrôle"
                    />
                  </div>
                </div>

                <div className="btn-row" style={{ marginTop: 4 }}>
                  <button
                    className="btn btn-primary"
                    type="submit"
                    disabled={sending || !title.trim() || !body.trim()}
                    style={{ flex: 1 }}
                  >
                    <Send size={17} />
                    {sending ? 'Envoi en cours…' : 'Envoyer le Push sur l’application'}
                  </button>
                </div>
              </form>
            </section>

            {/* Latest 5 Notifications Preview */}
            <section className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <Bell size={18} style={{ color: 'var(--accent)' }} />
                  Dernières notifications
                </h2>
                {notifications.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setTab('inbox')}
                  >
                    Voir tout ({notifications.length})
                  </button>
                )}
              </div>

              {notifications.length === 0 ? (
                <div className="empty-state">
                  <Bell size={28} style={{ opacity: 0.45 }} />
                  <div>Aucune notification envoyée pour le moment.</div>
                </div>
              ) : (
                <div className="notif-list">
                  {notifications.slice(0, 5).map((n) => (
                    <div
                      key={n.id}
                      className={`notif-item ${!n.read_at ? 'unread' : ''} ${n.priority === 'urgent' ? 'urgent' : ''}`}
                    >
                      <div className="notif-top">
                        <h3 className="notif-title">{n.title}</h3>
                        <div className="btn-row" style={{ gap: 6 }}>
                          {n.priority === 'urgent' && (
                            <span className="pill danger">Urgente</span>
                          )}
                          {n.delivered_at ? (
                            <span className="pill success" title={`Reçue le ${formatDateTime(n.delivered_at)}`}>
                              <CheckCheck size={13} /> Reçue
                            </span>
                          ) : (
                            <span className="pill muted">Envoyée</span>
                          )}
                        </div>
                      </div>
                      <p className="notif-body">{n.body}</p>
                      <div className="notif-meta">
                        <span>
                          #{n.id} · {n.source} · {formatDateTime(n.created_at)}
                        </span>
                        <div className="btn-row" style={{ gap: 6 }}>
                          {!n.read_at && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => handleMarkRead(n.id)}
                            >
                              <Check size={13} /> Lu
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {/* ======================== TAB 2: INBOX / HISTORY ======================== */}
        {tab === 'inbox' && (
          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">
                  <Bell size={19} style={{ color: 'var(--accent)' }} />
                  Historique des Push ({filteredNotifications.length})
                </h2>
                <p className="card-subtitle">
                  Suivi en temps réel des notifications envoyées et reçues sur Android.
                </p>
              </div>
              <div className="btn-row">
                {(stats?.unread || 0) > 0 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleMarkAllRead}
                  >
                    <CheckCheck size={14} /> Tout marquer lu
                  </button>
                )}
              </div>
            </div>

            <div className="btn-row" style={{ marginBottom: 14 }}>
              {(['all', 'unread', 'urgent'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`btn btn-sm ${filter === f ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setFilter(f)}
                >
                  {f === 'all' ? 'Toutes' : f === 'unread' ? 'Non lues' : 'Urgentes'}
                </button>
              ))}
            </div>

            {filteredNotifications.length === 0 ? (
              <div className="empty-state">
                <Bell size={30} style={{ opacity: 0.45 }} />
                <div>Aucune notification dans ce filtre.</div>
              </div>
            ) : (
              <div className="notif-list">
                {filteredNotifications.map((n) => (
                  <div
                    key={n.id}
                    className={`notif-item ${!n.read_at ? 'unread' : ''} ${n.priority === 'urgent' ? 'urgent' : ''}`}
                  >
                    <div className="notif-top">
                      <h3 className="notif-title">{n.title}</h3>
                      <div className="btn-row" style={{ gap: 6 }}>
                        {n.priority === 'urgent' && <span className="pill danger">Urgente</span>}
                        {n.read_at ? (
                          <span className="pill accent">Lue</span>
                        ) : n.delivered_at ? (
                          <span className="pill success">
                            <CheckCheck size={13} /> Reçue Android
                          </span>
                        ) : (
                          <span className="pill muted">En attente Android</span>
                        )}
                      </div>
                    </div>
                    <p className="notif-body">{n.body}</p>
                    <div className="notif-meta">
                      <span>
                        #{n.id} · {n.source} · {formatDateTime(n.created_at)}
                      </span>
                      <div className="btn-row" style={{ gap: 6 }}>
                        {!n.read_at && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => handleMarkRead(n.id)}
                          >
                            <Check size={13} /> Marquer lu
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleResend(n)}
                          title="Renvoyer ce push"
                        >
                          <Send size={13} /> Renvoyer
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => handleDelete(n.id)}
                          title="Supprimer"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* ======================== TAB 3: ANDROID APP & API ======================== */}
        {tab === 'app' && (
          <>
            {/* Native Android Service Panel (visible inside APK) */}
            {native && (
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
                    className={`pill ${nativeStatus?.notificationsEnabled ? 'success' : 'danger'}`}
                  >
                    Notifications : {nativeStatus?.notificationsEnabled ? 'Autorisées' : 'Bloquées'}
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
                        'Si vous voyez ceci, les notifications Android fonctionnent parfaitement !',
                      );
                      showToast(ok ? 'Notification locale envoyée' : 'Permission requise');
                    }}
                  >
                    <BellRing size={16} /> Test notif locale
                  </button>
                </div>
              </section>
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
                    Lien direct hébergé sur Coolify pour installer ou mettre à jour votre app
                    Android.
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
                <a
                  className="btn btn-primary"
                  href={apkFullUrl}
                  download="oussamma-admin.apk"
                >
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
                <div style={{ marginTop: 10, fontSize: 11, color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                  SHA-256 : {bootstrap.apk.sha256}
                </div>
              )}
            </section>

            {/* Push Webhook API Key Card */}
            <section className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">
                    <KeyRound size={19} style={{ color: 'var(--accent)' }} />
                    API Push externe (Webhook)
                  </h2>
                  <p className="card-subtitle">
                    Envoyez un push vers votre téléphone depuis Coolify, vos scripts, bots ou autres
                    apps `oussamma.tn`.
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
                    <code
                      className="code-block"
                      style={{ flex: 1, padding: '9px 12px' }}
                    >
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
  -d '{"title":"Alerte serveur","body":"Nouveau déploiement terminé","priority":"normal"}'`}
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
                    {ecosystem?.source || 'Synchronise automatiquement le thème et la config IA depuis oussamma.tn.'}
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
                  Thème : {ecosystem?.design?.active_theme || bootstrap?.design?.active_theme || 'obsidian-brass'}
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

              {ecosystem?.ai_enabled && (
                <div className="btn-row" style={{ marginBottom: 14 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={syncBusy}
                    onClick={handleTestAi}
                  >
                    <Sparkles size={14} /> Tester l’IA synchronisée
                  </button>
                </div>
              )}

              {aiTestReply && (
                <div className="code-block" style={{ marginBottom: 14 }}>
                  {aiTestReply}
                </div>
              )}

              <form className="form-grid" onSubmit={handleSaveSyncClient}>
                <div className="card-subtitle" style={{ marginBottom: 2 }}>
                  Client OIDC <strong>strictement réservé à `super-admin`</strong> pour récupérer la config IA
                  (utilisé uniquement pour <code>/api/admin/ecosystem-sync</code>) :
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

      {/* Mobile Bottom Navigation */}
      <nav className="bottom-nav">
        <button
          className={`bottom-nav-btn ${tab === 'control' ? 'active' : ''}`}
          onClick={() => setTab('control')}
        >
          <Send size={20} />
          <span>Envoyer</span>
        </button>
        <button
          className={`bottom-nav-btn ${tab === 'inbox' ? 'active' : ''}`}
          onClick={() => setTab('inbox')}
        >
          <Bell size={20} />
          <span>Historique</span>
          {(stats?.unread || 0) > 0 && <span className="badge-count">{stats?.unread}</span>}
        </button>
        <button
          className={`bottom-nav-btn ${tab === 'app' ? 'active' : ''}`}
          onClick={() => setTab('app')}
        >
          <Smartphone size={20} />
          <span>Android &amp; API</span>
        </button>
      </nav>
    </div>
  );
}
