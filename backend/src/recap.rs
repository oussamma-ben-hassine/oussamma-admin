use axum::{extract::State, http::StatusCode, Json};
use chrono::{Duration, Utc};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    auth::{api_error, db_err, ApiResult, SuperAdminAuth},
    db::{get_setting, set_setting, AppState},
    llm::call_synced_llm,
    models::PushNotification,
    sync::resolve_ecosystem_config,
};

const KEY_RECAP_CONFIG: &str = "ai_recap_config";
const KEY_LAST_RECAP: &str = "ai_last_recap";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecapConfig {
    #[serde(default = "default_period_hours")]
    pub period_hours: i64, // 6 | 12 | 24 | 48 | 168
    #[serde(default = "default_true")]
    pub include_apps: bool,
    #[serde(default = "default_true")]
    pub include_device: bool,
    #[serde(default)]
    pub send_push: bool,
}

fn default_period_hours() -> i64 {
    24
}

fn default_true() -> bool {
    true
}

impl Default for RecapConfig {
    fn default() -> Self {
        Self {
            period_hours: 24,
            include_apps: true,
            include_device: true,
            send_push: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredRecap {
    pub generated_at: String,
    pub period_hours: i64,
    pub provider: String,
    pub model: String,
    pub app_notifs_count: usize,
    pub device_notifs_count: usize,
    pub urgent_count: usize,
    pub pushed_to_apk: bool,
    pub summary: String,
}

fn load_recap_config(conn: &rusqlite::Connection) -> RecapConfig {
    get_setting(conn, KEY_RECAP_CONFIG)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn load_last_recap(conn: &rusqlite::Connection) -> Option<StoredRecap> {
    get_setting(conn, KEY_LAST_RECAP)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
}

pub async fn get_recap_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let eco = resolve_ecosystem_config(&state, false).await;
    let (config, last_recap) = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        (load_recap_config(&conn), load_last_recap(&conn))
    };

    Ok(Json(json!({
        "config": config,
        "last_recap": last_recap,
        "ai_enabled": eco.ai_config.enabled,
        "ai_provider": eco.ai_config.provider,
        "ai_model": eco.ai_config.model,
    })))
}

#[derive(Debug, Deserialize)]
pub struct UpdateRecapConfigInput {
    pub period_hours: Option<i64>,
    pub include_apps: Option<bool>,
    pub include_device: Option<bool>,
    pub send_push: Option<bool>,
}

pub async fn update_recap_config_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Json(input): Json<UpdateRecapConfigInput>,
) -> ApiResult<serde_json::Value> {
    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let mut cfg = load_recap_config(&conn);

    if let Some(h) = input.period_hours {
        cfg.period_hours = match h {
            6 | 12 | 24 | 48 | 168 => h,
            _ => h.clamp(1, 168),
        };
    }
    if let Some(v) = input.include_apps {
        cfg.include_apps = v;
    }
    if let Some(v) = input.include_device {
        cfg.include_device = v;
    }
    if let Some(v) = input.send_push {
        cfg.send_push = v;
    }

    let raw = serde_json::to_string(&cfg)
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    set_setting(&conn, KEY_RECAP_CONFIG, &raw).map_err(db_err)?;

    Ok(Json(json!({ "ok": true, "config": cfg })))
}

#[derive(Debug, Deserialize, Default)]
pub struct GenerateRecapInput {
    pub period_hours: Option<i64>,
    pub include_apps: Option<bool>,
    pub include_device: Option<bool>,
    pub send_push: Option<bool>,
}

pub async fn generate_recap_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    body_opt: Option<Json<GenerateRecapInput>>,
) -> ApiResult<serde_json::Value> {
    let eco = resolve_ecosystem_config(&state, false).await;
    if !eco.ai_config.enabled {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Le LLM n'est pas encore synchronisé depuis oussamma.tn. Configurez le Client Sync Super-Admin dans Android & API → Synchronisation Écosystème.",
        ));
    }

    let req = body_opt.map(|j| j.0).unwrap_or_default();
    let cfg = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        let mut c = load_recap_config(&conn);
        if let Some(h) = req.period_hours {
            c.period_hours = h.clamp(1, 168);
        }
        if let Some(v) = req.include_apps {
            c.include_apps = v;
        }
        if let Some(v) = req.include_device {
            c.include_device = v;
        }
        if let Some(v) = req.send_push {
            c.send_push = v;
        }
        c
    };

    if !cfg.include_apps && !cfg.include_device {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Activez au moins une source (notifications apps ou notifications téléphone).",
        ));
    }

    let cutoff = (Utc::now() - Duration::hours(cfg.period_hours)).to_rfc3339();
    let (app_lines, device_lines, urgent_count) = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

        let mut app_lines = Vec::new();
        let mut urgent_count = 0usize;
        if cfg.include_apps {
            let mut stmt = conn
                .prepare(
                    "SELECT source, event_type, priority, title, body, created_at
                     FROM push_notifications
                     WHERE created_at >= ?1
                     ORDER BY id DESC LIMIT 120",
                )
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![cutoff], |r| {
                    let source: String = r.get(0)?;
                    let et: String = r.get(1)?;
                    let prio: String = r.get(2)?;
                    let title: String = r.get(3)?;
                    let body: String = r.get(4)?;
                    let ts: String = r.get(5)?;
                    Ok((source, et, prio, title, body, ts))
                })
                .map_err(db_err)?;
            for (source, et, prio, title, body, ts) in rows.flatten() {
                if prio == "urgent" || et == "alert" {
                    urgent_count += 1;
                }
                let short_body: String = body.replace('\n', " ").chars().take(160).collect();
                app_lines.push(format!("[{ts}] [{source} / {et} / {prio}] {title} — {short_body}"));
            }
        }

        let mut device_lines = Vec::new();
        if cfg.include_device {
            let mut stmt = conn
                .prepare(
                    "SELECT app_name, package_name, ai_priority, title, COALESCE(NULLIF(big_text,''), body), posted_at
                     FROM device_notifications
                     WHERE created_at >= ?1
                     ORDER BY id DESC LIMIT 120",
                )
                .map_err(db_err)?;
            let rows = stmt
                .query_map(params![cutoff], |r| {
                    let app: String = r.get(0)?;
                    let pkg: String = r.get(1)?;
                    let prio: String = r.get(2)?;
                    let title: String = r.get(3)?;
                    let body: String = r.get(4)?;
                    let ts: String = r.get(5)?;
                    Ok((app, pkg, prio, title, body, ts))
                })
                .map_err(db_err)?;
            for (app, pkg, prio, title, body, ts) in rows.flatten() {
                if prio == "critical" || prio == "high" {
                    urgent_count += 1;
                }
                let short_body: String = body.replace('\n', " ").chars().take(160).collect();
                device_lines.push(format!(
                    "[{ts}] [{app} ({pkg}) / {prio}] {title} — {short_body}"
                ));
            }
        }

        (app_lines, device_lines, urgent_count)
    };

    let app_count = app_lines.len();
    let device_count = device_lines.len();
    if app_count == 0 && device_count == 0 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            format!(
                "Aucune notification trouvée sur les dernières {} heures.",
                cfg.period_hours
            ),
        ));
    }

    let system_prompt = "Tu es l'assistant exécutif de la Tour de Contrôle Super-Admin (admin.oussamma.tn). \
Produis un récapitulatif clair, structuré et concis en français des notifications reçues sur la période demandée. \
Structure attendue (texte simple avec puces, sans tableau markdown complexe) : \
1) Vue d'ensemble (1-2 phrases) \
2) Alertes & points urgents à vérifier en priorité \
3) Résumé par application / source \
4) Actions recommandées (si nécessaire). \
Ignore le bruit système sans intérêt (ex: presse-papiers, services internes).";

    let mut prompt_sections = Vec::new();
    prompt_sections.push(format!(
        "Période analysée : dernières {} heures.\nTotal : {} notifs écosystème, {} notifs téléphone, {} urgentes/importantes.",
        cfg.period_hours, app_count, device_count, urgent_count
    ));
    if !app_lines.is_empty() {
        prompt_sections.push(format!(
            "=== NOTIFICATIONS ÉCOSYSTÈME OUSSAMMA.TN ({app_count}) ===\n{}",
            app_lines.join("\n")
        ));
    }
    if !device_lines.is_empty() {
        prompt_sections.push(format!(
            "=== NOTIFICATIONS TÉLÉPHONE ANDROID ({device_count}) ===\n{}",
            device_lines.join("\n")
        ));
    }

    let summary = call_synced_llm(
        &state.http_client,
        &eco.ai_config,
        system_prompt,
        &prompt_sections.join("\n\n"),
    )
    .await
    .map_err(|e| api_error(StatusCode::BAD_GATEWAY, e))?;

    let now = Utc::now().to_rfc3339();
    let stored = StoredRecap {
        generated_at: now.clone(),
        period_hours: cfg.period_hours,
        provider: eco.ai_config.provider.clone(),
        model: eco.ai_config.model.clone(),
        app_notifs_count: app_count,
        device_notifs_count: device_count,
        urgent_count,
        pushed_to_apk: cfg.send_push,
        summary: summary.clone(),
    };

    {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        let raw = serde_json::to_string(&stored)
            .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        set_setting(&conn, KEY_LAST_RECAP, &raw).map_err(db_err)?;

        if cfg.send_push {
            let push_title = format!("Récap IA ({}h)", cfg.period_hours);
            let push_body: String = summary.chars().take(1200).collect();
            conn.execute(
                "INSERT INTO push_notifications
                    (title, body, priority, source, app_slug, event_type, url, created_at)
                 VALUES (?1, ?2, 'normal', 'Récap IA', 'admin', 'report', '', ?3)",
                params![push_title, push_body, now],
            )
            .map_err(db_err)?;
            let pid = conn.last_insert_rowid();
            let push_notif = PushNotification {
                id: pid,
                title: push_title,
                body: push_body,
                priority: "normal".to_string(),
                source: "Récap IA".to_string(),
                app_slug: "admin".to_string(),
                event_type: "report".to_string(),
                url: String::new(),
                created_at: now,
                delivered_at: None,
                read_at: None,
            };
            drop(conn);
            state.emit_event("push", serde_json::to_value(&push_notif).unwrap_or_default());
        }
    }

    Ok(Json(json!({
        "ok": true,
        "recap": stored,
    })))
}
