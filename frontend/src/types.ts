export interface User {
  id: number;
  email: string;
  display_name: string;
  avatar_url: string;
  provider_slug: string;
  roles: string[];
  created_at: string;
  last_login_at: string;
}

export interface ApkInfo {
  available: boolean;
  version: string;
  filename: string;
  size_bytes?: number;
  sha256?: string;
  download_url: string;
}

export interface PublicSsoProvider {
  slug: string;
  name: string;
  configured: boolean;
}

export interface DesignConfig {
  active_theme: string;
  custom_accent: string;
}

export interface EcosystemSyncInfo {
  connected: boolean;
  source: string;
  synced_at: string | null;
  design: DesignConfig;
  ai_enabled: boolean;
  ai_provider: string;
  ai_model: string;
  ai_endpoint_url: string;
  ai_key_configured: boolean;
}

export interface EcosystemApp {
  slug: string;
  name: string;
  url: string;
  category: string;
  description: string;
}

export interface BootstrapResponse {
  service: string;
  app_name: string;
  version: string;
  public_base_url: string;
  oussamma_base_url: string;
  superadmin_only: boolean;
  allow_dev_sandbox: boolean;
  design?: DesignConfig;
  ai_ready?: boolean;
  ai_provider?: string;
  ai_model?: string;
  sso_providers: PublicSsoProvider[];
  apps?: EcosystemApp[];
  apk: ApkInfo;
}

export type NotificationEventType = 'login' | 'change' | 'report' | 'alert' | 'system';

export interface PushNotificationItem {
  id: number;
  title: string;
  body: string;
  priority: 'normal' | 'urgent';
  source: string;
  app_slug?: string;
  event_type?: NotificationEventType;
  url?: string;
  created_at: string;
  delivered_at: string | null;
  read_at: string | null;
}

export interface DeviceNotificationItem {
  id: number;
  device_id: string;
  device_name: string;
  package_name: string;
  app_name: string;
  title: string;
  body: string;
  big_text?: string;
  sub_text?: string;
  ticker?: string;
  category?: string;
  channel_id?: string;
  notif_key: string;
  posted_at: string;
  created_at: string;
  ai_priority?: 'low' | 'normal' | 'high' | 'critical' | string;
  ai_category?: string;
  ai_summary?: string;
  ai_reason?: string;
  ai_should_push?: boolean;
  ai_analyzed_at?: string | null;
}

export interface DevicePackageSummary {
  package_name: string;
  app_name: string;
  count: number;
}

export interface DevicePresence {
  device_id: string;
  device_name: string;
  platform: string;
  app_version: string;
  ignoring_battery: boolean;
  last_seen_at: string;
  online: boolean;
}

export interface PushStatsResponse {
  total: number;
  unread: number;
  delivered: number;
  urgent: number;
  devices: DevicePresence[];
}

export interface RecapConfig {
  period_hours: number;
  include_apps: boolean;
  include_device: boolean;
  send_push: boolean;
}

export interface StoredRecap {
  generated_at: string;
  period_hours: number;
  provider: string;
  model: string;
  app_notifs_count: number;
  device_notifs_count: number;
  urgent_count: number;
  pushed_to_apk: boolean;
  summary: string;
}

export interface ChatMessageItem {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  provider: string;
  model: string;
  created_at: string;
}

export interface SsoProviderAdmin {
  id: number;
  slug: string;
  name: string;
  issuer_url: string;
  authorize_url: string;
  token_url: string;
  userinfo_url: string;
  client_id: string;
  has_client_secret: boolean;
  scopes: string;
  is_active: boolean;
  redirect_uri: string;
}
