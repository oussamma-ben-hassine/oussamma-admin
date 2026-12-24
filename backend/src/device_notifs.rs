use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use chrono::Utc;
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

use crate::{
    auth::{api_error, db_err, verify_bearer_superadmin, ApiResult, SuperAdminAuth},
    db::AppState,
    models::DeviceNotification,
    push::check_api_key,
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
    pub notif_key: String,
    #[serde(default)]
    pub posted_at: String,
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
        notif_key: r.get(7)?,
        posted_at: r.get(8)?,
        created_at: r.get(9)?,
    })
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
    let package_name = input.package_name.trim().chars().take(160).collect::<String>();
    if package_name.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "package_name requis."));
    }
    let title = input.title.trim().chars().take(300).collect::<String>();
    let body = input.body.trim().chars().take(2000).collect::<String>();
    if title.is_empty() && body.is_empty() {
        return Ok(Json(json!({ "ok": true, "skipped": true })));
    }

    let device_id = if input.device_id.trim().is_empty() {
        "android".to_string()
    } else {
        input.device_id.trim().chars().take(80).collect()
    };
    let device_name = if input.device_name.trim().is_empty() {
        "Android".to_string()
    } else {
        input.device_name.trim().chars().take(100).collect()
    };
    let app_name = if input.app_name.trim().is_empty() {
        package_name.clone()
    } else {
        input.app_name.trim().chars().take(100).collect()
    };
    let notif_key = input.notif_key.trim().chars().take(220).collect::<String>();
    let now = Utc::now().to_rfc3339();
    let posted_at = if input.posted_at.trim().is_empty() {
        now.clone()
    } else {
        input.posted_at.trim().chars().take(64).collect()
    };

    let inserted = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        let changes = conn
            .execute(
                "INSERT OR IGNORE INTO device_notifications
                    (device_id, device_name, package_name, app_name, title, body, notif_key, posted_at, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    device_id,
                    device_name,
                    package_name,
                    app_name,
                    title,
                    body,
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
                notif_key,
                posted_at,
                created_at: now,
            })
        }
    };

    if let Some(ref item) = inserted {
        state.emit_event(
            "device_notif",
            serde_json::to_value(item).unwrap_or_default(),
        );
    }

    Ok(Json(json!({
        "ok": true,
        "inserted": inserted.is_some(),
        "notification": inserted,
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
        "SELECT id, device_id, device_name, package_name, app_name, title, body, notif_key, posted_at, created_at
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
