use axum::{extract::State, http::StatusCode, Json};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::json;

use crate::{
    auth::{api_error, db_err, redirect_uri_for_slug, ApiResult, SuperAdminAuth},
    crypto,
    db::{get_setting, set_setting, AppState},
    llm::call_synced_llm,
    models::{AiConfig, DesignConfig, SsoProviderInput, SyncedEcosystemConfig},
};

#[derive(Debug, Deserialize)]
struct ParentBootstrapPartial {
    #[serde(default)]
    design: DesignConfig,
}

#[derive(Debug, Deserialize)]
struct ParentEcosystemSync {
    synced_at: Option<String>,
    superadmin_email: Option<String>,
    design: Option<DesignConfig>,
    ai_config: Option<AiConfig>,
}

fn load_login_client(state: &AppState) -> (String, String) {
    if let Ok(conn) = state.db.lock() {
        if let Ok(Some(row)) = conn
            .query_row(
                "SELECT client_id, client_secret FROM sso_providers WHERE slug = 'oussamma'",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
        {
            return row;
        }
    }
    (String::new(), String::new())
}

/// Uses dedicated super-admin sync client (SQLite or env) if configured; falls back to login client.
pub fn load_sync_client(state: &AppState) -> (String, String, bool) {
    if let Ok(conn) = state.db.lock() {
        let cid = get_setting(&conn, "sync_client_id")
            .ok()
            .flatten()
            .unwrap_or_default();
        let csec_enc = get_setting(&conn, "sync_client_secret_enc")
            .ok()
            .flatten()
            .unwrap_or_default();
        if !cid.trim().is_empty() {
            if let Some(secret) = crypto::decrypt(&state.jwt_secret, &csec_enc) {
                if !secret.trim().is_empty() {
                    return (cid, secret, true);
                }
            }
        }
    }
    let env_cid = std::env::var("OUSSAMMA_SYNC_CLIENT_ID").unwrap_or_default();
    let env_csec = std::env::var("OUSSAMMA_SYNC_CLIENT_SECRET").unwrap_or_default();
    if !env_cid.trim().is_empty() && env_cid.trim() != "null" && !env_csec.trim().is_empty() {
        return (env_cid, env_csec, true);
    }
    let (lcid, lcsec) = load_login_client(state);
    (lcid, lcsec, false)
}

/// Pulls live theme + AI (LLM) config from oussamma.tn (60s cache).
pub async fn resolve_ecosystem_config(
    state: &AppState,
    force_refresh: bool,
) -> SyncedEcosystemConfig {
    let now_ts = Utc::now().timestamp();
    if !force_refresh {
        let guard = state.cached_sync.read().await;
        if guard.1 > 0 && now_ts - guard.1 < 60 {
            return guard.0.clone();
        }
    }

    let base = state.oussamma_base_url.trim_end_matches('/');
    let (cid, csec, _is_dedicated) = load_sync_client(state);
    let mut sync_403 = false;

    // 1. Authenticated ecosystem-sync (Design + AI config)
    if !cid.trim().is_empty() && !csec.trim().is_empty() {
        if let Ok(resp) = state
            .http_client
            .get(format!("{base}/api/admin/ecosystem-sync"))
            .header("X-Oidc-Client-Id", cid.trim())
            .header("X-Oidc-Client-Secret", csec.trim())
            .timeout(std::time::Duration::from_secs(6))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(parsed) = resp.json::<ParentEcosystemSync>().await {
                    let cfg = SyncedEcosystemConfig {
                        connected: true,
                        source: "oussamma.tn/api/admin/ecosystem-sync (Thème + Config IA)"
                            .to_string(),
                        synced_at: parsed.synced_at.or_else(|| Some(Utc::now().to_rfc3339())),
                        superadmin_email: parsed
                            .superadmin_email
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or_else(|| state.superadmin_email.clone()),
                        design: parsed.design.unwrap_or_default(),
                        ai_config: parsed.ai_config.unwrap_or_default(),
                    };
                    *state.cached_sync.write().await = (cfg.clone(), now_ts);
                    return cfg;
                }
            } else if resp.status() == StatusCode::FORBIDDEN {
                sync_403 = true;
            }
        }
    }

    // 2. Public /api/bootstrap fallback (Theme only)
    if let Ok(resp) = state
        .http_client
        .get(format!("{base}/api/bootstrap"))
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(parsed) = resp.json::<ParentBootstrapPartial>().await {
                let source = if sync_403 {
                    "oussamma.tn/api/bootstrap (Thème synchronisé — le client OIDC doit être strictement réservé à 'super-admin' pour récupérer la config IA)".to_string()
                } else {
                    "oussamma.tn/api/bootstrap (Thème synchronisé — configurez le Client Sync Super-Admin pour l'IA)".to_string()
                };
                let cfg = SyncedEcosystemConfig {
                    connected: true,
                    source,
                    synced_at: Some(Utc::now().to_rfc3339()),
                    superadmin_email: state.superadmin_email.clone(),
                    design: parsed.design,
                    ai_config: AiConfig::default(),
                };
                *state.cached_sync.write().await = (cfg.clone(), now_ts);
                return cfg;
            }
        }
    }

    state.cached_sync.read().await.0.clone()
}

pub async fn get_sso_admin_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let eco = resolve_ecosystem_config(&state, false).await;
    let (providers, sync_cid, sync_has_secret) = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        let mut stmt = conn
            .prepare(
                "SELECT id, slug, name, issuer_url, authorize_url, token_url, userinfo_url,
                        client_id, client_secret, scopes, is_active
                 FROM sso_providers ORDER BY id ASC",
            )
            .map_err(db_err)?;

        let list: Vec<serde_json::Value> = stmt
            .query_map([], |r| {
                let slug: String = r.get(1)?;
                let csec: String = r.get(8)?;
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "slug": slug,
                    "name": r.get::<_, String>(2)?,
                    "issuer_url": r.get::<_, String>(3)?,
                    "authorize_url": r.get::<_, String>(4)?,
                    "token_url": r.get::<_, String>(5)?,
                    "userinfo_url": r.get::<_, String>(6)?,
                    "client_id": r.get::<_, String>(7)?,
                    "has_client_secret": !csec.trim().is_empty(),
                    "scopes": r.get::<_, String>(9)?,
                    "is_active": r.get::<_, i64>(10)? != 0,
                    "redirect_uri": redirect_uri_for_slug(&state.public_base_url, &slug),
                }))
            })
            .map_err(db_err)?
            .flatten()
            .collect();

        let scid = get_setting(&conn, "sync_client_id")
            .ok()
            .flatten()
            .unwrap_or_default();
        let shas = !get_setting(&conn, "sync_client_secret_enc")
            .ok()
            .flatten()
            .unwrap_or_default()
            .is_empty();
        (list, scid, shas)
    };

    Ok(Json(json!({
        "providers": providers,
        "redirect_uri_oussamma": redirect_uri_for_slug(&state.public_base_url, "oussamma"),
        "sync_client_id": sync_cid,
        "sync_client_secret_configured": sync_has_secret,
        "ecosystem": {
            "connected": eco.connected,
            "source": eco.source,
            "synced_at": eco.synced_at,
            "design": eco.design,
            "ai_enabled": eco.ai_config.enabled,
            "ai_provider": eco.ai_config.provider,
            "ai_model": eco.ai_config.model,
            "ai_endpoint_url": eco.ai_config.endpoint_url,
            "ai_key_configured": !eco.ai_config.api_key.trim().is_empty(),
        }
    })))
}

pub async fn upsert_sso_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Json(input): Json<SsoProviderInput>,
) -> ApiResult<serde_json::Value> {
    let slug = input.slug.trim().to_lowercase();
    if slug.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Slug SSO requis."));
    }
    let base = state.oussamma_base_url.trim_end_matches('/');
    let auth_url = if input.authorize_url.trim().is_empty() && slug == "oussamma" {
        format!("{base}/oauth/authorize")
    } else {
        input.authorize_url.trim().to_string()
    };
    let tok_url = if input.token_url.trim().is_empty() && slug == "oussamma" {
        format!("{base}/oauth/token")
    } else {
        input.token_url.trim().to_string()
    };
    let ui_url = if input.userinfo_url.trim().is_empty() && slug == "oussamma" {
        format!("{base}/oauth/userinfo")
    } else {
        input.userinfo_url.trim().to_string()
    };

    {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO sso_providers
                (slug, name, issuer_url, authorize_url, token_url, userinfo_url, client_id, client_secret, scopes, is_active, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(slug) DO UPDATE SET
                name = excluded.name,
                issuer_url = excluded.issuer_url,
                authorize_url = excluded.authorize_url,
                token_url = excluded.token_url,
                userinfo_url = excluded.userinfo_url,
                client_id = excluded.client_id,
                client_secret = CASE WHEN excluded.client_secret != '' THEN excluded.client_secret ELSE sso_providers.client_secret END,
                scopes = excluded.scopes,
                is_active = excluded.is_active",
            params![
                slug,
                input.name.trim(),
                input.issuer_url.trim(),
                auth_url,
                tok_url,
                ui_url,
                input.client_id.trim(),
                input.client_secret.trim(),
                input.scopes.trim(),
                if input.is_active { 1 } else { 0 },
                now,
            ],
        )
        .map_err(db_err)?;
    }

    let _ = resolve_ecosystem_config(&state, true).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
pub struct UpdateSyncClientInput {
    pub sync_client_id: String,
    #[serde(default)]
    pub sync_client_secret: String,
}

pub async fn update_sync_client_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
    Json(input): Json<UpdateSyncClientInput>,
) -> ApiResult<serde_json::Value> {
    {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        set_setting(&conn, "sync_client_id", input.sync_client_id.trim()).map_err(db_err)?;
        if !input.sync_client_secret.trim().is_empty() && !input.sync_client_secret.contains('•') {
            let enc = crypto::encrypt(&state.jwt_secret, input.sync_client_secret.trim());
            set_setting(&conn, "sync_client_secret_enc", &enc).map_err(db_err)?;
        }
    }
    let eco = resolve_ecosystem_config(&state, true).await;
    Ok(Json(json!({
        "ok": true,
        "connected": eco.connected,
        "source": eco.source,
        "synced_at": eco.synced_at,
        "design": eco.design,
        "ai_enabled": eco.ai_config.enabled,
        "ai_provider": eco.ai_config.provider,
        "ai_model": eco.ai_config.model,
    })))
}

pub async fn force_sync_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let eco = resolve_ecosystem_config(&state, true).await;
    Ok(Json(json!({
        "ok": true,
        "connected": eco.connected,
        "source": eco.source,
        "synced_at": eco.synced_at,
        "design": eco.design,
        "ai_enabled": eco.ai_config.enabled,
        "ai_provider": eco.ai_config.provider,
        "ai_model": eco.ai_config.model,
    })))
}

pub async fn test_ai_config_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let eco = resolve_ecosystem_config(&state, true).await;
    if !eco.ai_config.enabled {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "La configuration IA n'est pas encore synchronisée ou est désactivée dans oussamma.tn.",
        ));
    }
    let reply = call_synced_llm(
        &state.http_client,
        &eco.ai_config,
        "Tu es l'assistant de la Tour de Contrôle Super-Admin admin.oussamma.tn. Réponds en 1 phrase courte en français.",
        "Confirme que la connexion IA synchronisée depuis oussamma.tn fonctionne.",
    )
    .await
    .map_err(|e| api_error(StatusCode::BAD_GATEWAY, e))?;

    Ok(Json(json!({
        "ok": true,
        "provider": eco.ai_config.provider,
        "model": eco.ai_config.model,
        "reply": reply,
    })))
}
