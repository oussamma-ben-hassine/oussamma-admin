use std::{convert::Infallible, time::Duration};

use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
    Json,
};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::json;
use tokio_stream::{wrappers::BroadcastStream, StreamExt};

use crate::{
    auth::{api_error, db_err, verify_bearer_superadmin, ApiResult, SuperAdminAuth},
    db::{
        generate_api_key, get_setting, list_devices, map_notification_row, set_setting,
        upsert_device_heartbeat, AppState,
    },
    models::PushNotification,
};

#[derive(Debug, Deserialize)]
pub struct SendPushInput {
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub priority: Option<String>, // "normal" | "urgent"
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub app_slug: Option<String>, // "oussamma" | "drive" | "meds" | "lab" | "info" | ...
    #[serde(default)]
    pub event_type: Option<String>, // "login" | "change" | "report" | "alert" | "system"
    #[serde(default)]
    pub url: Option<String>,
}

fn normalize_event_type(raw: Option<&str>) -> String {
    match raw.map(|s| s.trim().to_lowercase()).as_deref() {
        Some("login") | Some("connexion") | Some("auth") => "login".to_string(),
        Some("change") | Some("changement") | Some("update") | Some("deploy") | Some("edit") => {
            "change".to_string()
        }
        Some("report") | Some("rapport") | Some("dossier") => "report".to_string(),
        Some("alert") | Some("alerte") | Some("urgent") | Some("error") => "alert".to_string(),
        _ => "system".to_string(),
    }
}

fn normalize_app_slug(raw: Option<&str>, source: &str) -> String {
    if let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) {
        return s.to_lowercase().chars().take(40).collect();
    }
    let sl = source.to_lowercase();
    for slug in ["meds", "lab", "drive", "info", "mail", "office", "hub", "coolify", "oussamma"] {
        if sl.contains(slug) {
            return slug.to_string();
        }
    }
    "system".to_string()
}

pub(crate) fn check_api_key(state: &AppState, headers: &HeaderMap) -> bool {
    let provided = headers
        .get("x-api-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let Some(provided) = provided else {
        return false;
    };
    let Ok(conn) = state.db.lock() else {
        return false;
    };
    match get_setting(&conn, "push_api_key") {
        Ok(Some(stored)) => !stored.is_empty() && stored == provided,
        _ => false,
    }
}

/// Sends a push notification to the Super-Admin Android app (and live Web dashboard).
/// Authenticated via EITHER Super-Admin Bearer JWT OR X-API-Key header.
pub async fn send_push_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<SendPushInput>,
) -> ApiResult<serde_json::Value> {
    if !verify_bearer_superadmin(&state, &headers) && !check_api_key(&state, &headers) {
        return Err(api_error(
            StatusCode::UNAUTHORIZED,
            "Authentification Super-Admin (JWT ou X-API-Key) requise.",
        ));
    }

    let title = input.title.trim().to_string();
    let body = input.body.trim().to_string();
    if title.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Le titre de la notification est requis.",
        ));
    }
    if body.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Le texte de la notification est requis.",
        ));
    }
    if title.chars().count() > 200 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Le titre ne doit pas dépasser 200 caractères.",
        ));
    }
    if body.chars().count() > 2000 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Le texte ne doit pas dépasser 2000 caractères.",
        ));
    }

    let event_type = normalize_event_type(input.event_type.as_deref());
    let priority = match input.priority.as_deref().map(|s| s.trim().to_lowercase()) {
        Some(ref p) if p == "urgent" || p == "high" || p == "critical" => "urgent".to_string(),
        _ if event_type == "alert" => "urgent".to_string(),
        _ => "normal".to_string(),
    };
    let source = input
        .source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Tour de Contrôle")
        .chars()
        .take(64)
        .collect::<String>();
    let app_slug = normalize_app_slug(input.app_slug.as_deref(), &source);
    let url = input
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
        .unwrap_or("")
        .chars()
        .take(500)
        .collect::<String>();

    let now = Utc::now().to_rfc3339();
    let notif = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        conn.execute(
            "INSERT INTO push_notifications (title, body, priority, source, app_slug, event_type, url, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![title, body, priority, source, app_slug, event_type, url, now],
        )
        .map_err(db_err)?;
        let id = conn.last_insert_rowid();
        PushNotification {
            id,
            title,
            body,
            priority,
            source,
            app_slug,
            event_type,
            url,
            created_at: now,
            delivered_at: None,
            read_at: None,
        }
    };

    state.emit_event("push", serde_json::to_value(&notif).unwrap_or_default());

    Ok(Json(json!({
        "ok": true,
        "notification": notif,
    })))
}

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    #[serde(default)]
    pub filter: Option<String>, // "all" | "unread" | "urgent" | "login" | "change" | "report" | "alert"
    #[serde(default)]
    pub app: Option<String>,
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub before_id: Option<i64>,
}

pub async fn list_notifications_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Query(q): Query<ListQuery>,
) -> ApiResult<serde_json::Value> {
    let limit = q.limit.unwrap_or(150).clamp(1, 500);
    let fetch_limit = limit + 1;
    let mut clauses: Vec<String> = Vec::new();
    let mut bind_vals: Vec<rusqlite::types::Value> = Vec::new();

    match q.filter.as_deref() {
        Some("unread") => clauses.push("read_at IS NULL".to_string()),
        Some("urgent") => clauses.push("priority = 'urgent'".to_string()),
        Some("login") => clauses.push("event_type = 'login'".to_string()),
        Some("change") => clauses.push("event_type = 'change'".to_string()),
        Some("report") => clauses.push("event_type = 'report'".to_string()),
        Some("alert") => clauses.push("(event_type = 'alert' OR priority = 'urgent')".to_string()),
        _ => {}
    }

    if let Some(app) = q
        .app
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        bind_vals.push(rusqlite::types::Value::Text(app.to_lowercase()));
        clauses.push(format!("app_slug = ?{}", bind_vals.len()));
    }

    if let Some(before_id) = q.before_id.filter(|id| *id > 0) {
        bind_vals.push(rusqlite::types::Value::Integer(before_id));
        clauses.push(format!("id < ?{}", bind_vals.len()));
    }

    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };

    bind_vals.push(rusqlite::types::Value::Integer(fetch_limit));
    let limit_param = bind_vals.len();

    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let sql = format!(
        "SELECT id, title, body, priority, source, app_slug, event_type, url, created_at, delivered_at, read_at
         FROM push_notifications {where_sql}
         ORDER BY id DESC LIMIT ?{limit_param}"
    );
    let mut stmt = conn.prepare(&sql).map_err(db_err)?;
    let mut list: Vec<PushNotification> = stmt
        .query_map(rusqlite::params_from_iter(bind_vals), map_notification_row)
        .map_err(db_err)?
        .flatten()
        .collect();

    let has_more = (list.len() as i64) > limit;
    if has_more {
        list.truncate(limit as usize);
    }
    let next_before_id = if has_more { list.last().map(|n| n.id) } else { None };

    Ok(Json(json!({
        "notifications": list,
        "has_more": has_more,
        "next_before_id": next_before_id,
    })))
}

#[derive(Debug, Deserialize)]
pub struct PendingQuery {
    #[serde(default)]
    pub since_id: Option<i64>,
}

/// Polled by Android AdminPushService on startup and as a safety fallback.
pub async fn pending_notifications_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    headers: HeaderMap,
    Query(q): Query<PendingQuery>,
) -> ApiResult<serde_json::Value> {
    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

    if let Some(dev_id) = headers.get("x-device-id").and_then(|v| v.to_str().ok()) {
        let dev_name = headers
            .get("x-device-name")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("Android Super-Admin");
        let app_ver = headers
            .get("x-app-version")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("1.0.0");
        let ignoring_bat = headers
            .get("x-ignoring-battery")
            .and_then(|v| v.to_str().ok())
            .map(|v| v == "1" || v == "true")
            .unwrap_or(false);
        let _ = upsert_device_heartbeat(&conn, dev_id, dev_name, "android", app_ver, ignoring_bat);
    }

    let since_id = q.since_id.unwrap_or(0);
    let mut stmt = conn
        .prepare(
            "SELECT id, title, body, priority, source, app_slug, event_type, url, created_at, delivered_at, read_at
             FROM push_notifications
             WHERE id > ?1 AND delivered_at IS NULL
             ORDER BY id ASC LIMIT 50",
        )
        .map_err(db_err)?;

    let list: Vec<PushNotification> = stmt
        .query_map(params![since_id], map_notification_row)
        .map_err(db_err)?
        .flatten()
        .collect();

    Ok(Json(json!({ "notifications": list })))
}

/// Real-time Server-Sent Events stream consumed by Android AdminPushService AND Web Control Tower.
pub async fn sse_push_stream_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    headers: HeaderMap,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, Infallible>>> {
    if let Some(dev_id) = headers.get("x-device-id").and_then(|v| v.to_str().ok()) {
        let dev_name = headers
            .get("x-device-name")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("Android Super-Admin");
        let app_ver = headers
            .get("x-app-version")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("1.0.0");
        let ignoring_bat = headers
            .get("x-ignoring-battery")
            .and_then(|v| v.to_str().ok())
            .map(|v| v == "1" || v == "true")
            .unwrap_or(false);
        if let Ok(conn) = state.db.lock() {
            let _ =
                upsert_device_heartbeat(&conn, dev_id, dev_name, "android", app_ver, ignoring_bat);
        }
        state.emit_event("device_status", json!({ "device_id": dev_id }));
    }

    let rx = state.events_tx.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|msg| {
        let evt = msg.ok()?;
        let data = serde_json::to_string(&evt.payload).ok()?;
        Some(Ok(Event::default().event(evt.event_type).data(data)))
    });

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(20))
            .text("ping"),
    )
}

#[derive(Debug, Deserialize)]
pub struct HeartbeatInput {
    #[serde(default)]
    pub device_id: String,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub app_version: String,
    #[serde(default)]
    pub ignoring_battery: bool,
}

pub async fn heartbeat_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Json(input): Json<HeartbeatInput>,
) -> ApiResult<serde_json::Value> {
    {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        upsert_device_heartbeat(
            &conn,
            &input.device_id,
            &input.device_name,
            &input.platform,
            &input.app_version,
            input.ignoring_battery,
        )
        .map_err(db_err)?;
    }
    state.emit_event("device_status", json!({ "device_id": input.device_id }));
    Ok(Json(json!({ "ok": true })))
}

pub async fn ack_delivered_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Path(id): Path<i64>,
) -> ApiResult<serde_json::Value> {
    let now = Utc::now().to_rfc3339();
    let notif = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        conn.execute(
            "UPDATE push_notifications SET delivered_at = COALESCE(delivered_at, ?1) WHERE id = ?2",
            params![now, id],
        )
        .map_err(db_err)?;
        conn.query_row(
            "SELECT id, title, body, priority, source, app_slug, event_type, url, created_at, delivered_at, read_at
             FROM push_notifications WHERE id = ?1",
            params![id],
            map_notification_row,
        )
        .optional()
        .map_err(db_err)?
    };

    if let Some(ref n) = notif {
        state.emit_event("updated", serde_json::to_value(n).unwrap_or_default());
    }
    Ok(Json(json!({ "ok": true, "notification": notif })))
}

pub async fn mark_read_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Path(id): Path<i64>,
) -> ApiResult<serde_json::Value> {
    let now = Utc::now().to_rfc3339();
    let notif = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        conn.execute(
            "UPDATE push_notifications
             SET read_at = COALESCE(read_at, ?1),
                 delivered_at = COALESCE(delivered_at, ?1)
             WHERE id = ?2",
            params![now, id],
        )
        .map_err(db_err)?;
        conn.query_row(
            "SELECT id, title, body, priority, source, app_slug, event_type, url, created_at, delivered_at, read_at
             FROM push_notifications WHERE id = ?1",
            params![id],
            map_notification_row,
        )
        .optional()
        .map_err(db_err)?
    };

    if let Some(ref n) = notif {
        state.emit_event("updated", serde_json::to_value(n).unwrap_or_default());
    }
    Ok(Json(json!({ "ok": true, "notification": notif })))
}

pub async fn mark_all_read_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let now = Utc::now().to_rfc3339();
    let changed = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        conn.execute(
            "UPDATE push_notifications
             SET read_at = ?1, delivered_at = COALESCE(delivered_at, ?1)
             WHERE read_at IS NULL",
            params![now],
        )
        .map_err(db_err)?
    };
    state.emit_event("refresh", json!({ "action": "read_all" }));
    Ok(Json(json!({ "ok": true, "updated": changed })))
}

pub async fn delete_notification_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Path(id): Path<i64>,
) -> ApiResult<serde_json::Value> {
    {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        conn.execute("DELETE FROM push_notifications WHERE id = ?1", params![id])
            .map_err(db_err)?;
    }
    state.emit_event("deleted", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

pub async fn clear_notifications_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        conn.execute("DELETE FROM push_notifications", [])
            .map_err(db_err)?;
    }
    state.emit_event("refresh", json!({ "action": "cleared" }));
    Ok(Json(json!({ "ok": true })))
}

pub async fn clear_read_notifications_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let deleted = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        conn.execute(
            "DELETE FROM push_notifications WHERE read_at IS NOT NULL",
            [],
        )
        .map_err(db_err)?
    };
    state.emit_event("refresh", json!({ "action": "cleared_read", "deleted": deleted }));
    Ok(Json(json!({ "ok": true, "deleted": deleted })))
}

pub async fn push_stats_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;

    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM push_notifications", [], |r| r.get(0))
        .unwrap_or(0);
    let unread: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM push_notifications WHERE read_at IS NULL",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let delivered: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM push_notifications WHERE delivered_at IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let urgent: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM push_notifications WHERE priority = 'urgent'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let devices = list_devices(&conn).unwrap_or_default();

    Ok(Json(json!({
        "total": total,
        "unread": unread,
        "delivered": delivered,
        "urgent": urgent,
        "devices": devices,
    })))
}

pub async fn get_api_key_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let key = get_setting(&conn, "push_api_key")
        .map_err(db_err)?
        .unwrap_or_default();
    Ok(Json(json!({
        "api_key": key,
        "endpoint": format!("{}/api/push/send", state.public_base_url.trim_end_matches('/')),
    })))
}

pub async fn rotate_api_key_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let new_key = generate_api_key();
    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    set_setting(&conn, "push_api_key", &new_key).map_err(db_err)?;
    Ok(Json(json!({
        "api_key": new_key,
        "endpoint": format!("{}/api/push/send", state.public_base_url.trim_end_matches('/')),
    })))
}

