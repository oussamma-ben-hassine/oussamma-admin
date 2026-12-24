use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::json;

use crate::{
    auth::{api_error, db_err, verify_bearer_superadmin, ApiResult, SuperAdminAuth},
    db::AppState,
    llm::call_synced_llm,
    models::{DeviceNotification, PushNotification},
    push::check_api_key,
    sync::resolve_ecosystem_config,
};

#[derive(Debug, Deserialize)]
pub struct IngestDeviceNotifInput {
    #[serde(default)]
    pub device_id: String,
    #[serde(default)]
    pub device_name: String,
    pub package_name: String,
    #[serde(default)]
    pub app_name: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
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
    #[serde(default)]
    pub notif_key: String,
    #[serde(default)]
    pub posted_at: String,
}

/// Strips unexpanded MacroDroid literal tokens (e.g. "{not_text}") so they don't pollute storage or LLM prompts.
fn clean_macro_field(raw: &str, max_chars: usize) -> String {
    let t = raw.trim();
    if t.starts_with("{not_") && t.ends_with('}') && t.len() < 40 {
        return String::new();
    }
    if t == "{notification}" || t == "{device_name}" {
        return String::new();
    }
    t.chars().take(max_chars).collect()
}

fn map_row(r: &rusqlite::Row) -> rusqlite::Result<DeviceNotification> {
    Ok(DeviceNotification {
        id: r.get(0)?,
        device_id: r.get(1)?,
        device_name: r.get(2)?,
        package_name: r.get(3)?,
        app_name: r.get(4)?,
        title: r.get(5)?,
        body: r.get(6)?,
        big_text: r.get::<_, String>(7).unwrap_or_default(),
        sub_text: r.get::<_, String>(8).unwrap_or_default(),
        ticker: r.get::<_, String>(9).unwrap_or_default(),
        category: r.get::<_, String>(10).unwrap_or_default(),
        channel_id: r.get::<_, String>(11).unwrap_or_default(),
        notif_key: r.get(12)?,
        posted_at: r.get(13)?,
        created_at: r.get(14)?,
        ai_priority: r.get::<_, String>(15).unwrap_or_else(|_| "normal".to_string()),
        ai_category: r.get::<_, String>(16).unwrap_or_default(),
        ai_summary: r.get::<_, String>(17).unwrap_or_default(),
        ai_reason: r.get::<_, String>(18).unwrap_or_default(),
        ai_should_push: r.get::<_, i64>(19).unwrap_or(0) != 0,
        ai_analyzed_at: r.get(20)?,
    })
}

#[derive(Debug, Deserialize)]
struct LlmTriageResult {
    #[serde(default = "default_normal")]
    priority: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    reason: String,
    #[serde(default)]
    should_push: bool,
}

fn default_normal() -> String {
    "normal".to_string()
}

fn normalize_priority(p: &str) -> String {
    match p.trim().to_lowercase().as_str() {
        "critical" | "critique" | "urgent" | "urgente" => "critical".to_string(),
        "high" | "haute" | "important" | "importante" => "high".to_string(),
        "low" | "faible" | "minor" => "low".to_string(),
        _ => "normal".to_string(),
    }
}

fn extract_json_object(raw: &str) -> Option<String> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    if end > start {
        Some(raw[start..=end].to_string())
    } else {
        None
    }
}

/// Calls the synced LLM to evaluate importance, updates SQLite, emits SSE update,
/// and dispatches a real Android push notification if the LLM flags a reason to alert the user.
pub async fn analyze_and_maybe_push(
    state: AppState,
    item: DeviceNotification,
    force_llm: bool,
) -> Result<Option<DeviceNotification>, String> {
    let eco = resolve_ecosystem_config(&state, force_llm).await;
    if !eco.ai_config.enabled {
        return Ok(None);
    }

    let system_prompt = "Tu es l'assistant IA de filtrage de la Tour de Contrôle Super-Admin (admin.oussamma.tn). \
Analyse la notification Android reçue et détermine son niveau d'importance réelle pour le propriétaire. \
Réponds UNIQUEMENT en JSON valide (sans markdown) avec ce format exact : \
{\"priority\":\"low|normal|high|critical\",\"category\":\"security|finance|work|message|system|promo|other\",\"summary\":\"résumé clair en français (1 phrase courte)\",\"reason\":\"pourquoi cette priorité est attribuée (1 phrase courte)\",\"should_push\":true|false}. \
Règles : \
- critical (should_push=true) : sécurité, connexion suspecte, code 2FA/OTP inhabituel, débit bancaire important, panne serveur. \
- high (should_push=true) : message urgent/important (travail, famille, client), alerte compte, échec paiement. \
- normal (should_push=false) : message habituel, information utile non urgente. \
- low (should_push=false) : promotion, pub, notif système/presse-papiers/background sans intérêt.";

    let user_prompt = format!(
        "Application : {} ({})\nTitre : {}\nTexte : {}\nTexte complet (big_text) : {}\nSous-texte : {}\nTicker : {}\nCatégorie Android : {}\nCanal : {}\nDate : {}",
        item.app_name,
        item.package_name,
        item.title,
        item.body,
        item.big_text,
        item.sub_text,
        item.ticker,
        item.category,
        item.channel_id,
        item.posted_at,
    );

    let raw_reply = call_synced_llm(&state.http_client, &eco.ai_config, system_prompt, &user_prompt).await?;
    let json_str = extract_json_object(&raw_reply)
        .ok_or_else(|| "Réponse IA non-JSON".to_string())?;
    let parsed: LlmTriageResult = serde_json::from_str(&json_str)
        .map_err(|e| format!("JSON IA invalide : {e}"))?;

    let priority = normalize_priority(&parsed.priority);
    let should_push = parsed.should_push || priority == "critical";
    let category = parsed.category.trim().chars().take(40).collect::<String>();
    let summary = parsed.summary.trim().chars().take(320).collect::<String>();
    let reason = parsed.reason.trim().chars().take(320).collect::<String>();
    let now = Utc::now().to_rfc3339();

    let updated = {
        let conn = state.db.lock().map_err(|_| "DB lock".to_string())?;
        conn.execute(
            "UPDATE device_notifications
             SET ai_priority = ?1, ai_category = ?2, ai_summary = ?3,
                 ai_reason = ?4, ai_should_push = ?5, ai_analyzed_at = ?6
             WHERE id = ?7",
            params![
                priority,
                category,
                summary,
                reason,
                if should_push { 1 } else { 0 },
                now,
                item.id
            ],
        )
        .map_err(|e| e.to_string())?;

        conn.query_row(
            "SELECT id, device_id, device_name, package_name, app_name, title, body,
                    big_text, sub_text, ticker, category, channel_id, notif_key,
                    posted_at, created_at, ai_priority, ai_category, ai_summary,
                    ai_reason, ai_should_push, ai_analyzed_at
             FROM device_notifications WHERE id = ?1",
            params![item.id],
            map_row,
        )
        .optional()
        .map_err(|e| e.to_string())?
    };

    if let Some(ref u) = updated {
        state.emit_event(
            "device_notif_updated",
            serde_json::to_value(u).unwrap_or_default(),
        );

        // Automatically trigger a push notification to the APK if AI recommends alerting the user
        if should_push {
            let push_prio = if priority == "critical" || priority == "high" {
                "urgent"
            } else {
                "normal"
            };
            let push_title = format!(
                "[IA · {}] {}",
                match priority.as_str() {
                    "critical" => "CRITIQUE",
                    "high" => "HAUTE",
                    _ => "IMPORTANT",
                },
                if !u.title.is_empty() { &u.title } else { &u.app_name }
            );
            let mut body_parts = Vec::new();
            if !summary.is_empty() {
                body_parts.push(summary.clone());
            } else if !u.body.is_empty() {
                body_parts.push(u.body.clone());
            }
            if !reason.is_empty() {
                body_parts.push(format!("Raison : {reason}"));
            }
            let push_body = body_parts.join("\n");
            let source = if !u.app_name.is_empty() {
                u.app_name.clone()
            } else {
                u.package_name.clone()
            };

            let push_notif = {
                let conn = state.db.lock().map_err(|_| "DB lock".to_string())?;
                conn.execute(
                    "INSERT INTO push_notifications
                        (title, body, priority, source, app_slug, event_type, url, created_at)
                     VALUES (?1, ?2, ?3, ?4, 'android', 'alert', '', ?5)",
                    params![push_title, push_body, push_prio, source, now],
                )
                .map_err(|e| e.to_string())?;
                let pid = conn.last_insert_rowid();
                PushNotification {
                    id: pid,
                    title: push_title,
                    body: push_body,
                    priority: push_prio.to_string(),
                    source,
                    app_slug: "android".to_string(),
                    event_type: "alert".to_string(),
                    url: String::new(),
                    created_at: now,
                    delivered_at: None,
                    read_at: None,
                }
            };
            state.emit_event("push", serde_json::to_value(&push_notif).unwrap_or_default());
        }
    }

    Ok(updated)
}

/// Receives a captured Android notification (via Super-Admin JWT or X-API-Key from MacroDroid/Tasker).
pub async fn ingest_device_notif_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<IngestDeviceNotifInput>,
) -> ApiResult<serde_json::Value> {
    if !verify_bearer_superadmin(&state, &headers) && !check_api_key(&state, &headers) {
        return Err(api_error(
            StatusCode::UNAUTHORIZED,
            "Authentification Super-Admin (JWT ou X-API-Key) requise.",
        ));
    }

    let package_name = clean_macro_field(&input.package_name, 160);
    if package_name.is_empty() {
        return Ok(Json(json!({ "ok": true, "skipped": true, "reason": "empty_or_template_package" })));
    }

    let title = clean_macro_field(&input.title, 300);
    let body = clean_macro_field(&input.body, 2000);
    let big_text = clean_macro_field(&input.big_text, 4000);
    let sub_text = clean_macro_field(&input.sub_text, 400);
    let ticker = clean_macro_field(&input.ticker, 400);
    let category = clean_macro_field(&input.category, 80);
    let channel_id = clean_macro_field(&input.channel_id, 120);

    if title.is_empty() && body.is_empty() && big_text.is_empty() {
        return Ok(Json(json!({ "ok": true, "skipped": true })));
    }

    let device_id = {
        let s = clean_macro_field(&input.device_id, 80);
        if s.is_empty() { "android".to_string() } else { s }
    };
    let device_name = {
        let s = clean_macro_field(&input.device_name, 100);
        if s.is_empty() { "Android".to_string() } else { s }
    };
    let app_name = {
        let s = clean_macro_field(&input.app_name, 100);
        if s.is_empty() { package_name.clone() } else { s }
    };
    let notif_key = clean_macro_field(&input.notif_key, 220);
    let now = Utc::now().to_rfc3339();
    let posted_at = {
        let s = clean_macro_field(&input.posted_at, 64);
        if s.is_empty() { now.clone() } else { s }
    };

    let inserted = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        let changes = conn
            .execute(
                "INSERT OR IGNORE INTO device_notifications
                    (device_id, device_name, package_name, app_name, title, body,
                     big_text, sub_text, ticker, category, channel_id,
                     notif_key, posted_at, created_at, ai_priority)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 'normal')",
                params![
                    device_id,
                    device_name,
                    package_name,
                    app_name,
                    title,
                    body,
                    big_text,
                    sub_text,
                    ticker,
                    category,
                    channel_id,
                    notif_key,
                    posted_at,
                    now
                ],
            )
            .map_err(db_err)?;

        if changes == 0 {
            None
        } else {
            let id = conn.last_insert_rowid();
            Some(DeviceNotification {
                id,
                device_id,
                device_name,
                package_name,
                app_name,
                title,
                body,
                big_text,
                sub_text,
                ticker,
                category,
                channel_id,
                notif_key,
                posted_at,
                created_at: now,
                ai_priority: "normal".to_string(),
                ai_category: String::new(),
                ai_summary: String::new(),
                ai_reason: String::new(),
                ai_should_push: false,
                ai_analyzed_at: None,
            })
        }
    };

    if let Some(ref item) = inserted {
        state.emit_event(
            "device_notif",
            serde_json::to_value(item).unwrap_or_default(),
        );
        // Analyze asynchronously so MacroDroid gets an instant 200 OK
        let s = state.clone();
        let cloned = item.clone();
        tokio::spawn(async move {
            let _ = analyze_and_maybe_push(s, cloned, false).await;
        });
    }

    Ok(Json(json!({
        "ok": true,
        "inserted": inserted.is_some(),
        "notification": inserted,
    })))
}

pub async fn analyze_device_notif_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Path(id): Path<i64>,
) -> ApiResult<serde_json::Value> {
    let item = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        conn.query_row(
            "SELECT id, device_id, device_name, package_name, app_name, title, body,
                    big_text, sub_text, ticker, category, channel_id, notif_key,
                    posted_at, created_at, ai_priority, ai_category, ai_summary,
                    ai_reason, ai_should_push, ai_analyzed_at
             FROM device_notifications WHERE id = ?1",
            params![id],
            map_row,
        )
        .optional()
        .map_err(db_err)?
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Notification introuvable."))?
    };

    let eco = resolve_ecosystem_config(&state, false).await;
    if !eco.ai_config.enabled {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Le LLM n'est pas encore synchronisé depuis oussamma.tn (Android & API → Synchronisation Écosystème).",
        ));
    }

    let updated = analyze_and_maybe_push(state, item, false)
        .await
        .map_err(|e| api_error(StatusCode::BAD_GATEWAY, e))?;

    Ok(Json(json!({
        "ok": true,
        "notification": updated,
    })))
}

#[derive(Debug, Deserialize)]
pub struct ListDeviceQuery {
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub before_id: Option<i64>,
    #[serde(default)]
    pub pkg: Option<String>,
    #[serde(default)]
    pub priority: Option<String>, // "all" | "critical" | "high" | "normal" | "low"
}

pub async fn list_device_notifs_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Query(q): Query<ListDeviceQuery>,
) -> ApiResult<serde_json::Value> {
    let limit = q.limit.unwrap_or(30).clamp(1, 200);
    let fetch_limit = limit + 1;

    let mut clauses: Vec<String> = Vec::new();
    let mut binds: Vec<rusqlite::types::Value> = Vec::new();

    if let Some(pkg) = q
        .pkg
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        binds.push(rusqlite::types::Value::Text(pkg.to_string()));
        clauses.push(format!("package_name = ?{}", binds.len()));
    }
    if let Some(prio) = q
        .priority
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        binds.push(rusqlite::types::Value::Text(prio.to_lowercase()));
        clauses.push(format!("ai_priority = ?{}", binds.len()));
    }
    if let Some(before_id) = q.before_id.filter(|id| *id > 0) {
        binds.push(rusqlite::types::Value::Integer(before_id));
        clauses.push(format!("id < ?{}", binds.len()));
    }

    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    binds.push(rusqlite::types::Value::Integer(fetch_limit));
    let limit_param = binds.len();

    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

    let sql = format!(
        "SELECT id, device_id, device_name, package_name, app_name, title, body,
                big_text, sub_text, ticker, category, channel_id, notif_key,
                posted_at, created_at, ai_priority, ai_category, ai_summary,
                ai_reason, ai_should_push, ai_analyzed_at
         FROM device_notifications {where_sql}
         ORDER BY id DESC LIMIT ?{limit_param}"
    );
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mut items: Vec<DeviceNotification> = stmt
        .query_map(rusqlite::params_from_iter(binds), map_row)
        .map_err(db_err)?
        .flatten()
        .collect();

    let has_more = (items.len() as i64) > limit;
    if has_more {
        items.truncate(limit as usize);
    }
    let next_before_id = if has_more { items.last().map(|n| n.id) } else { None };

    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM device_notifications", [], |r| r.get(0))
        .unwrap_or(0);

    let mut pkg_stmt = conn
        .prepare(
            "SELECT package_name, MAX(app_name), COUNT(*) as cnt
             FROM device_notifications
             GROUP BY package_name
             ORDER BY cnt DESC, package_name ASC",
        )
        .map_err(db_err)?;
    let packages: Vec<serde_json::Value> = pkg_stmt
        .query_map([], |r| {
            Ok(json!({
                "package_name": r.get::<_, String>(0)?,
                "app_name": r.get::<_, String>(1)?,
                "count": r.get::<_, i64>(2)?,
            }))
        })
        .map_err(db_err)?
        .flatten()
        .collect();

    Ok(Json(json!({
        "notifications": items,
        "has_more": has_more,
        "next_before_id": next_before_id,
        "total": total,
        "packages": packages,
    })))
}

pub async fn delete_device_notif_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Path(id): Path<i64>,
) -> ApiResult<serde_json::Value> {
    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    conn.execute("DELETE FROM device_notifications WHERE id = ?1", params![id])
        .map_err(db_err)?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn clear_device_notifs_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    conn.execute("DELETE FROM device_notifications", [])
        .map_err(db_err)?;
    Ok(Json(json!({ "ok": true })))
}
