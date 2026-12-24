use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::Utc;
use rand_core::{OsRng, RngCore};
use rusqlite::{params, Connection, OptionalExtension};
use tokio::sync::{broadcast, RwLock};

use crate::models::{
    AiConfig, DesignConfig, DevicePresence, PushNotification, RealtimeEvent, SsoProvider,
    SyncedEcosystemConfig, User,
};

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    pub jwt_secret: String,
    pub public_base_url: String,
    pub oussamma_base_url: String,
    pub superadmin_email: String,
    pub allow_dev_sandbox: bool,
    pub apk_dir: PathBuf,
    pub http_client: reqwest::Client,
    pub cached_sync: Arc<RwLock<(SyncedEcosystemConfig, i64)>>,
    pub events_tx: broadcast::Sender<RealtimeEvent>,
}

pub fn default_synced_config(superadmin_email: &str) -> SyncedEcosystemConfig {
    SyncedEcosystemConfig {
        connected: false,
        source: "Configuration locale par défaut".to_string(),
        synced_at: None,
        superadmin_email: superadmin_email.to_string(),
        design: DesignConfig::default(),
        ai_config: AiConfig::default(),
    }
}

impl AppState {
    pub fn emit_event(&self, event_type: &str, payload: serde_json::Value) {
        let _ = self.events_tx.send(RealtimeEvent {
            event_type: event_type.to_string(),
            payload,
            timestamp: Utc::now().to_rfc3339(),
        });
    }
}

pub fn generate_api_key() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    format!("oadm_{}", URL_SAFE_NO_PAD.encode(bytes))
}

pub fn init_db(db_path: &str, oussamma_base_url: &str) -> Result<Connection, String> {
    if let Some(parent) = std::path::Path::new(db_path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create db dir failed: {e}"))?;
    }
    let conn = Connection::open(db_path).map_err(|e| format!("open sqlite failed: {e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| format!("pragma failed: {e}"))?;

    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sso_providers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            slug TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            issuer_url TEXT NOT NULL DEFAULT '',
            authorize_url TEXT NOT NULL DEFAULT '',
            token_url TEXT NOT NULL DEFAULT '',
            userinfo_url TEXT NOT NULL DEFAULT '',
            client_id TEXT NOT NULL DEFAULT '',
            client_secret TEXT NOT NULL DEFAULT '',
            scopes TEXT NOT NULL DEFAULT 'openid profile email roles',
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS oidc_states (
            state TEXT PRIMARY KEY,
            provider_slug TEXT NOT NULL,
            code_verifier TEXT NOT NULL,
            nonce TEXT NOT NULL,
            platform TEXT NOT NULL DEFAULT 'web',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL DEFAULT '',
            avatar_url TEXT NOT NULL DEFAULT '',
            provider_slug TEXT NOT NULL DEFAULT 'oussamma',
            external_sub TEXT NOT NULL DEFAULT '',
            roles_json TEXT NOT NULL DEFAULT '[\"super-admin\"]',
            created_at TEXT NOT NULL,
            last_login_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS push_notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            body TEXT NOT NULL,
            priority TEXT NOT NULL DEFAULT 'normal',
            source TEXT NOT NULL DEFAULT 'Tour de Contrôle',
            app_slug TEXT NOT NULL DEFAULT 'system',
            event_type TEXT NOT NULL DEFAULT 'system',
            url TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            delivered_at TEXT,
            read_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_push_created ON push_notifications(created_at DESC);

        CREATE TABLE IF NOT EXISTS devices (
            device_id TEXT PRIMARY KEY,
            device_name TEXT NOT NULL DEFAULT 'Android Super-Admin',
            platform TEXT NOT NULL DEFAULT 'android',
            app_version TEXT NOT NULL DEFAULT '1.0.0',
            ignoring_battery INTEGER NOT NULL DEFAULT 0,
            last_seen_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS device_notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id TEXT NOT NULL DEFAULT 'android',
            device_name TEXT NOT NULL DEFAULT 'Android',
            package_name TEXT NOT NULL,
            app_name TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL DEFAULT '',
            big_text TEXT NOT NULL DEFAULT '',
            sub_text TEXT NOT NULL DEFAULT '',
            ticker TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT '',
            channel_id TEXT NOT NULL DEFAULT '',
            notif_key TEXT NOT NULL DEFAULT '',
            posted_at TEXT NOT NULL,
            created_at TEXT NOT NULL,
            ai_priority TEXT NOT NULL DEFAULT 'normal',
            ai_category TEXT NOT NULL DEFAULT '',
            ai_summary TEXT NOT NULL DEFAULT '',
            ai_reason TEXT NOT NULL DEFAULT '',
            ai_should_push INTEGER NOT NULL DEFAULT 0,
            ai_analyzed_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_device_notifs_id ON device_notifications(id DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_device_notifs_dedup ON device_notifications(device_id, notif_key) WHERE notif_key != '';

        CREATE TABLE IF NOT EXISTS chat_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            role TEXT NOT NULL, -- 'user' | 'assistant'
            content TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT '',
            model TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_messages_id ON chat_messages(id ASC);
        ",
    )
    .map_err(|e| format!("schema init failed: {e}"))?;

    // Safe V2/V4 migrations for existing production SQLite DBs
    for stmt in [
        "ALTER TABLE push_notifications ADD COLUMN app_slug TEXT NOT NULL DEFAULT 'system'",
        "ALTER TABLE push_notifications ADD COLUMN event_type TEXT NOT NULL DEFAULT 'system'",
        "ALTER TABLE push_notifications ADD COLUMN url TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE device_notifications ADD COLUMN big_text TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE device_notifications ADD COLUMN sub_text TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE device_notifications ADD COLUMN ticker TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE device_notifications ADD COLUMN category TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE device_notifications ADD COLUMN channel_id TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE device_notifications ADD COLUMN ai_priority TEXT NOT NULL DEFAULT 'normal'",
        "ALTER TABLE device_notifications ADD COLUMN ai_category TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE device_notifications ADD COLUMN ai_summary TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE device_notifications ADD COLUMN ai_reason TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE device_notifications ADD COLUMN ai_should_push INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE device_notifications ADD COLUMN ai_analyzed_at TEXT",
    ] {
        let _ = conn.execute(stmt, []);
    }

    let now = Utc::now().to_rfc3339();
    let base = oussamma_base_url.trim_end_matches('/');
    let env_cid = std::env::var("OUSSAMMA_SSO_CLIENT_ID").unwrap_or_default();
    let env_csec = std::env::var("OUSSAMMA_SSO_CLIENT_SECRET").unwrap_or_default();

    conn.execute(
        "INSERT OR IGNORE INTO sso_providers
            (slug, name, issuer_url, authorize_url, token_url, userinfo_url, client_id, client_secret, scopes, is_active, created_at)
         VALUES ('oussamma', 'oussamma.tn (Super-Admin SSO)', ?1, ?2, ?3, ?4, ?5, ?6, 'openid profile email roles', 1, ?7)",
        params![
            base,
            format!("{base}/oauth/authorize"),
            format!("{base}/oauth/token"),
            format!("{base}/oauth/userinfo"),
            env_cid.trim(),
            env_csec.trim(),
            now,
        ],
    )
    .map_err(|e| format!("seed sso failed: {e}"))?;

    // Auto-migrate existing rows that used the wrong /api/oidc/* paths to the real /oauth/* endpoints
    let _ = conn.execute(
        "UPDATE sso_providers
         SET authorize_url = ?1, token_url = ?2, userinfo_url = ?3
         WHERE slug = 'oussamma' AND (
            authorize_url LIKE '%/api/oidc/%' OR authorize_url = '' OR
            token_url LIKE '%/api/oidc/%' OR token_url = '' OR
            userinfo_url LIKE '%/api/oidc/%' OR userinfo_url = ''
         )",
        params![
            format!("{base}/oauth/authorize"),
            format!("{base}/oauth/token"),
            format!("{base}/oauth/userinfo"),
        ],
    );

    if !env_cid.trim().is_empty() && !env_csec.trim().is_empty() {
        let _ = conn.execute(
            "UPDATE sso_providers SET client_id = ?1, client_secret = ?2, is_active = 1
             WHERE slug = 'oussamma' AND (client_id = '' OR client_secret = '')",
            params![env_cid.trim(), env_csec.trim()],
        );
    }

    // Ensure a persistent Push Webhook API key exists
    let existing_key: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'push_api_key'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("read api key failed: {e}"))?;

    if existing_key.is_none() {
        let env_key = std::env::var("PUSH_API_KEY").unwrap_or_default();
        let key = if !env_key.trim().is_empty() {
            env_key.trim().to_string()
        } else {
            generate_api_key()
        };
        conn.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES ('push_api_key', ?1, ?2)",
            params![key, now],
        )
        .map_err(|e| format!("seed api key failed: {e}"))?;
    }

    Ok(conn)
}

pub fn get_setting(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn load_user_by_id(conn: &Connection, id: i64) -> Result<Option<User>, String> {
    conn.query_row(
        "SELECT id, email, display_name, avatar_url, provider_slug, roles_json, created_at, last_login_at
         FROM users WHERE id = ?1",
        params![id],
        |r| {
            let roles_json: String = r.get(5)?;
            let roles: Vec<String> = serde_json::from_str(&roles_json).unwrap_or_default();
            Ok(User {
                id: r.get(0)?,
                email: r.get(1)?,
                display_name: r.get(2)?,
                avatar_url: r.get(3)?,
                provider_slug: r.get(4)?,
                roles,
                created_at: r.get(6)?,
                last_login_at: r.get(7)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn upsert_superadmin_user(
    conn: &Connection,
    email: &str,
    display_name: &str,
    avatar_url: &str,
    provider_slug: &str,
    external_sub: &str,
    mut roles: Vec<String>,
) -> Result<User, String> {
    let clean_email = email.trim().to_lowercase();
    if !roles.iter().any(|r| r.eq_ignore_ascii_case("super-admin")) {
        roles.push("super-admin".to_string());
    }
    let name = if display_name.trim().is_empty() {
        clean_email.split('@').next().unwrap_or("Super-Admin").to_string()
    } else {
        display_name.trim().to_string()
    };
    let roles_json = serde_json::to_string(&roles).unwrap_or_else(|_| "[\"super-admin\"]".into());
    let now = Utc::now().to_rfc3339();

    conn.execute(
        "INSERT INTO users (email, display_name, avatar_url, provider_slug, external_sub, roles_json, created_at, last_login_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
         ON CONFLICT(email) DO UPDATE SET
            display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE users.display_name END,
            avatar_url = CASE WHEN excluded.avatar_url != '' THEN excluded.avatar_url ELSE users.avatar_url END,
            provider_slug = excluded.provider_slug,
            external_sub = CASE WHEN excluded.external_sub != '' THEN excluded.external_sub ELSE users.external_sub END,
            roles_json = excluded.roles_json,
            last_login_at = excluded.last_login_at",
        params![clean_email, name, avatar_url, provider_slug, external_sub, roles_json, now],
    )
    .map_err(|e| e.to_string())?;

    let id: i64 = conn
        .query_row("SELECT id FROM users WHERE email = ?1", params![clean_email], |r| r.get(0))
        .map_err(|e| e.to_string())?;

    load_user_by_id(conn, id)?
        .ok_or_else(|| "User upsert succeeded but row not found".to_string())
}

pub fn load_sso_provider(conn: &Connection, slug: &str) -> Result<Option<SsoProvider>, String> {
    conn.query_row(
        "SELECT id, slug, name, issuer_url, authorize_url, token_url, userinfo_url,
                client_id, client_secret, scopes, is_active, created_at
         FROM sso_providers WHERE slug = ?1",
        params![slug],
        |r| {
            Ok(SsoProvider {
                id: r.get(0)?,
                slug: r.get(1)?,
                name: r.get(2)?,
                issuer_url: r.get(3)?,
                authorize_url: r.get(4)?,
                token_url: r.get(5)?,
                userinfo_url: r.get(6)?,
                client_id: r.get(7)?,
                client_secret: r.get(8)?,
                scopes: r.get(9)?,
                is_active: r.get::<_, i64>(10)? != 0,
                created_at: r.get(11)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn map_notification_row(r: &rusqlite::Row) -> rusqlite::Result<PushNotification> {
    Ok(PushNotification {
        id: r.get(0)?,
        title: r.get(1)?,
        body: r.get(2)?,
        priority: r.get(3)?,
        source: r.get(4)?,
        app_slug: r.get::<_, String>(5).unwrap_or_else(|_| "system".to_string()),
        event_type: r.get::<_, String>(6).unwrap_or_else(|_| "system".to_string()),
        url: r.get::<_, String>(7).unwrap_or_default(),
        created_at: r.get(8)?,
        delivered_at: r.get(9)?,
        read_at: r.get(10)?,
    })
}

pub fn upsert_device_heartbeat(
    conn: &Connection,
    device_id: &str,
    device_name: &str,
    platform: &str,
    app_version: &str,
    ignoring_battery: bool,
) -> Result<(), String> {
    let now = Utc::now().to_rfc3339();
    let did = if device_id.trim().is_empty() {
        "android-primary"
    } else {
        device_id.trim()
    };
    let dname = if device_name.trim().is_empty() {
        "Android Super-Admin"
    } else {
        device_name.trim()
    };
    let plat = if platform.trim().is_empty() {
        "android"
    } else {
        platform.trim()
    };
    let ver = if app_version.trim().is_empty() {
        "1.0.0"
    } else {
        app_version.trim()
    };

    conn.execute(
        "INSERT INTO devices (device_id, device_name, platform, app_version, ignoring_battery, last_seen_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(device_id) DO UPDATE SET
            device_name = excluded.device_name,
            platform = excluded.platform,
            app_version = excluded.app_version,
            ignoring_battery = excluded.ignoring_battery,
            last_seen_at = excluded.last_seen_at",
        params![did, dname, plat, ver, if ignoring_battery { 1 } else { 0 }, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_devices(conn: &Connection) -> Result<Vec<DevicePresence>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT device_id, device_name, platform, app_version, ignoring_battery, last_seen_at
             FROM devices ORDER BY last_seen_at DESC",
        )
        .map_err(|e| e.to_string())?;

    let now = Utc::now();
    let rows = stmt
        .query_map([], |r| {
            let last_seen_at: String = r.get(5)?;
            let online = chrono::DateTime::parse_from_rfc3339(&last_seen_at)
                .map(|dt| (now - dt.with_timezone(&Utc)).num_seconds() <= 90)
                .unwrap_or(false);
            Ok(DevicePresence {
                device_id: r.get(0)?,
                device_name: r.get(1)?,
                platform: r.get(2)?,
                app_version: r.get(3)?,
                ignoring_battery: r.get::<_, i64>(4)? != 0,
                last_seen_at,
                online,
            })
        })
        .map_err(|e| e.to_string())?;

    Ok(rows.flatten().collect())
}
