use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesignConfig {
    #[serde(default = "default_theme")]
    pub active_theme: String,
    #[serde(default)]
    pub custom_accent: String,
}

fn default_theme() -> String {
    "obsidian-brass".to_string()
}

impl Default for DesignConfig {
    fn default() -> Self {
        Self {
            active_theme: default_theme(),
            custom_accent: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AiConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub endpoint_url: String,
    #[serde(default)]
    pub system_prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncedEcosystemConfig {
    pub connected: bool,
    pub source: String,
    pub synced_at: Option<String>,
    pub superadmin_email: String,
    pub design: DesignConfig,
    pub ai_config: AiConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct User {
    pub id: i64,
    pub email: String,
    pub display_name: String,
    pub avatar_url: String,
    pub provider_slug: String,
    pub roles: Vec<String>,
    pub created_at: String,
    pub last_login_at: String,
}

impl User {
    pub fn is_superadmin(&self, superadmin_email: &str) -> bool {
        is_allowed_superadmin(&self.email, &self.roles, superadmin_email)
    }
}

pub fn is_allowed_superadmin(email: &str, roles: &[String], superadmin_email: &str) -> bool {
    let email_match = !superadmin_email.trim().is_empty()
        && email.trim().eq_ignore_ascii_case(superadmin_email.trim());
    let role_match = roles.iter().any(|r| {
        let lower = r.trim().to_lowercase();
        lower == "super-admin" || lower == "superadmin"
    });
    email_match || role_match
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PushNotification {
    pub id: i64,
    pub title: String,
    pub body: String,
    pub priority: String, // "normal" | "urgent"
    pub source: String,
    #[serde(default)]
    pub app_slug: String, // "oussamma" | "drive" | "meds" | "lab" | "info" | ...
    #[serde(default = "default_event_type")]
    pub event_type: String, // "login" | "change" | "report" | "alert" | "system"
    #[serde(default)]
    pub url: String,
    pub created_at: String,
    pub delivered_at: Option<String>,
    pub read_at: Option<String>,
}

fn default_event_type() -> String {
    "system".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EcosystemApp {
    pub slug: String,
    pub name: String,
    pub url: String,
    pub category: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceNotification {
    pub id: i64,
    pub device_id: String,
    pub device_name: String,
    pub package_name: String,
    pub app_name: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub big_text: String,
    #[serde(default)]
    pub sub_text: String,
    #[serde(default)]
    pub ticker: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub channel_id: String,
    pub notif_key: String,
    pub posted_at: String,
    pub created_at: String,
    // LLM importance analysis
    #[serde(default = "default_ai_priority")]
    pub ai_priority: String, // "low" | "normal" | "high" | "critical" | "pending"
    #[serde(default)]
    pub ai_category: String,
    #[serde(default)]
    pub ai_summary: String,
    #[serde(default)]
    pub ai_reason: String,
    #[serde(default)]
    pub ai_should_push: bool,
    pub ai_analyzed_at: Option<String>,
}

fn default_ai_priority() -> String {
    "normal".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DevicePresence {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub app_version: String,
    pub ignoring_battery: bool,
    pub last_seen_at: String,
    pub online: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RealtimeEvent {
    pub event_type: String,
    pub payload: serde_json::Value,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SsoProvider {
    pub id: i64,
    pub slug: String,
    pub name: String,
    pub issuer_url: String,
    pub authorize_url: String,
    pub token_url: String,
    pub userinfo_url: String,
    pub client_id: String,
    pub client_secret: String,
    pub scopes: String,
    pub is_active: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublicSsoProvider {
    pub slug: String,
    pub name: String,
    pub configured: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SsoProviderInput {
    pub slug: String,
    pub name: String,
    #[serde(default)]
    pub issuer_url: String,
    #[serde(default)]
    pub authorize_url: String,
    #[serde(default)]
    pub token_url: String,
    #[serde(default)]
    pub userinfo_url: String,
    #[serde(default)]
    pub client_id: String,
    #[serde(default)]
    pub client_secret: String,
    #[serde(default = "default_scopes")]
    pub scopes: String,
    #[serde(default = "default_true")]
    pub is_active: bool,
}

fn default_scopes() -> String {
    "openid profile email roles".to_string()
}

fn default_true() -> bool {
    true
}
