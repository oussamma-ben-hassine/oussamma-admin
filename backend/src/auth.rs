use axum::{
    extract::{FromRequestParts, Path, Query, State},
    http::{header, request::Parts, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::{Duration, Utc};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use rand_core::{OsRng, RngCore};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::{
    db::{load_sso_provider, load_user_by_id, upsert_superadmin_user, AppState},
    models::{is_allowed_superadmin, PublicSsoProvider, SsoProvider, User},
};

pub type ApiError = (StatusCode, Json<serde_json::Value>);
pub type ApiResult<T> = Result<Json<T>, ApiError>;

pub fn api_error(status: StatusCode, message: impl Into<String>) -> ApiError {
    (status, Json(json!({ "error": message.into() })))
}

pub fn db_err(e: impl std::fmt::Display) -> ApiError {
    api_error(
        StatusCode::INTERNAL_SERVER_ERROR,
        format!("Erreur base de données : {e}"),
    )
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SessionClaims {
    pub sub: i64,
    pub email: String,
    pub exp: usize,
    pub iat: usize,
}

pub fn create_session_jwt(user_id: i64, email: &str, secret: &str) -> Result<String, String> {
    let now = Utc::now();
    // 90 days so the personal Super-Admin Android APK stays seamlessly connected
    let exp = (now + Duration::days(90)).timestamp() as usize;
    let claims = SessionClaims {
        sub: user_id,
        email: email.to_string(),
        exp,
        iat: now.timestamp() as usize,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .map_err(|e| e.to_string())
}

/// Strict Super-Admin extractor — EVERY authenticated route requires a verified Super-Admin.
pub struct SuperAdminAuth {
    pub user: User,
}

pub fn extract_bearer_or_query_token(parts: &Parts) -> Option<String> {
    if let Some(tok) = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        return Some(tok);
    }

    if let Some(q) = parts.uri.query() {
        for pair in q.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "token" && !v.is_empty() {
                    if let Ok(decoded) = urlencoding::decode(v) {
                        return Some(decoded.into_owned());
                    }
                }
            }
        }
    }
    None
}

impl FromRequestParts<AppState> for SuperAdminAuth {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = extract_bearer_or_query_token(parts).ok_or_else(|| {
            api_error(
                StatusCode::UNAUTHORIZED,
                "Authentification Super-Admin requise.",
            )
        })?;

        let decoded = decode::<SessionClaims>(
            &token,
            &DecodingKey::from_secret(state.jwt_secret.as_bytes()),
            &Validation::default(),
        )
        .map_err(|_| api_error(StatusCode::UNAUTHORIZED, "Session expirée ou invalide."))?;

        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock error"))?;

        let user = load_user_by_id(&conn, decoded.claims.sub)
            .map_err(db_err)?
            .ok_or_else(|| api_error(StatusCode::UNAUTHORIZED, "Utilisateur introuvable."))?;

        if !user.is_superadmin(&state.superadmin_email) {
            return Err(api_error(
                StatusCode::FORBIDDEN,
                "Accès strictement réservé au Super-Admin.",
            ));
        }

        Ok(SuperAdminAuth { user })
    }
}

pub fn verify_bearer_superadmin(state: &AppState, headers: &axum::http::HeaderMap) -> bool {
    let Some(token) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return false;
    };
    let Ok(decoded) = decode::<SessionClaims>(
        token,
        &DecodingKey::from_secret(state.jwt_secret.as_bytes()),
        &Validation::default(),
    ) else {
        return false;
    };
    let Ok(conn) = state.db.lock() else {
        return false;
    };
    match load_user_by_id(&conn, decoded.claims.sub) {
        Ok(Some(user)) => user.is_superadmin(&state.superadmin_email),
        _ => false,
    }
}

pub fn redirect_uri_for_slug(public_base_url: &str, slug: &str) -> String {
    if slug == "oussamma" {
        if let Ok(custom) = std::env::var("OUSSAMMA_SSO_REDIRECT_URI") {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    format!(
        "{}/api/auth/sso/{}/callback",
        public_base_url.trim_end_matches('/'),
        slug
    )
}

pub fn list_public_sso_providers(state: &AppState) -> Vec<PublicSsoProvider> {
    let Ok(conn) = state.db.lock() else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT slug, name, client_id FROM sso_providers WHERE is_active = 1 ORDER BY id ASC",
    ) else {
        return Vec::new();
    };
    stmt.query_map([], |r| {
        let cid: String = r.get(2)?;
        Ok(PublicSsoProvider {
            slug: r.get(0)?,
            name: r.get(1)?,
            configured: !cid.trim().is_empty(),
        })
    })
    .map(|rows| rows.flatten().collect())
    .unwrap_or_default()
}

fn random_b64(len: usize) -> String {
    let mut bytes = vec![0u8; len];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

#[derive(Debug, Deserialize)]
struct OidcDiscoveryDoc {
    authorization_endpoint: Option<String>,
    token_endpoint: Option<String>,
    userinfo_endpoint: Option<String>,
}

async fn resolve_oidc_endpoints(
    http: &reqwest::Client,
    provider: &SsoProvider,
) -> Result<(String, String, String), String> {
    if !provider.authorize_url.is_empty() && !provider.token_url.is_empty() {
        return Ok((
            provider.authorize_url.clone(),
            provider.token_url.clone(),
            provider.userinfo_url.clone(),
        ));
    }
    if provider.issuer_url.is_empty() {
        return Err("URLs OIDC ou Issuer URL manquantes.".to_string());
    }
    let disc_url = format!(
        "{}/.well-known/openid-configuration",
        provider.issuer_url.trim_end_matches('/')
    );
    let doc: OidcDiscoveryDoc = http
        .get(&disc_url)
        .send()
        .await
        .map_err(|e| format!("Discovery error: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Discovery JSON error: {e}"))?;
    Ok((
        doc.authorization_endpoint.unwrap_or_default(),
        doc.token_endpoint.unwrap_or_default(),
        doc.userinfo_endpoint.unwrap_or_default(),
    ))
}

#[derive(Debug, Deserialize)]
pub struct SsoStartQuery {
    #[serde(default)]
    pub platform: Option<String>, // "web" | "android"
}

pub async fn sso_start_handler(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    Query(q): Query<SsoStartQuery>,
) -> Response {
    let prov_opt = state
        .db
        .lock()
        .ok()
        .and_then(|c| load_sso_provider(&c, &slug).ok().flatten());
    let Some(prov) = prov_opt else {
        return Redirect::to("/?sso_error=provider_not_found").into_response();
    };
    if !prov.is_active || prov.client_id.trim().is_empty() {
        return Redirect::to("/?sso_error=provider_not_configured").into_response();
    }
    let Ok((auth_url, _, _)) = resolve_oidc_endpoints(&state.http_client, &prov).await else {
        return Redirect::to("/?sso_error=oidc_discovery_failed").into_response();
    };

    let oidc_state = random_b64(24);
    let code_verifier = random_b64(48);
    let nonce = random_b64(16);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(code_verifier.as_bytes()));
    let platform = match q.platform.as_deref() {
        Some("android") => "android",
        _ => "web",
    };

    if let Ok(conn) = state.db.lock() {
        let _ = conn.execute(
            "DELETE FROM oidc_states WHERE created_at < ?1",
            params![(Utc::now() - Duration::hours(1)).to_rfc3339()],
        );
        let _ = conn.execute(
            "INSERT INTO oidc_states (state, provider_slug, code_verifier, nonce, platform, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                oidc_state,
                slug,
                code_verifier,
                nonce,
                platform,
                Utc::now().to_rfc3339()
            ],
        );
    }

    let redirect_uri = redirect_uri_for_slug(&state.public_base_url, &slug);
    let sep = if auth_url.contains('?') { '&' } else { '?' };
    let url = format!(
        "{auth_url}{sep}response_type=code&client_id={}&redirect_uri={}&scope={}&state={}&nonce={}&code_challenge={}&code_challenge_method=S256",
        urlencoding::encode(prov.client_id.trim()),
        urlencoding::encode(&redirect_uri),
        urlencoding::encode(&prov.scopes),
        urlencoding::encode(&oidc_state),
        urlencoding::encode(&nonce),
        urlencoding::encode(&challenge),
    );
    Redirect::to(&url).into_response()
}

#[derive(Debug, Deserialize)]
pub struct SsoCallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    id_token: Option<String>,
}

fn decode_jwt_payload_unverified(jwt: &str) -> Option<serde_json::Value> {
    let parts: Vec<&str> = jwt.split('.').collect();
    if parts.len() < 2 {
        return None;
    }
    let decoded = URL_SAFE_NO_PAD.decode(parts[1]).ok()?;
    serde_json::from_slice(&decoded).ok()
}

fn extract_roles(val: &serde_json::Value) -> Vec<String> {
    let mut roles = Vec::new();
    if let Some(arr) = val.get("roles").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(s) = item.as_str() {
                roles.push(s.to_string());
            }
        }
    } else if let Some(s) = val.get("role").and_then(|v| v.as_str()) {
        roles.push(s.to_string());
    }
    roles
}

pub async fn sso_callback_oussamma_handler(
    state: State<AppState>,
    headers: axum::http::HeaderMap,
    q: Query<SsoCallbackQuery>,
) -> Response {
    sso_callback_handler(state, headers, Path("oussamma".to_string()), q).await
}

pub async fn sso_callback_handler(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(slug): Path<String>,
    Query(q): Query<SsoCallbackQuery>,
) -> Response {
    if let Some(err) = q.error {
        return Redirect::to(&format!("/?sso_error={}", urlencoding::encode(&err))).into_response();
    }
    let (Some(code), Some(st)) = (q.code, q.state) else {
        return Redirect::to("/?sso_error=missing_code_or_state").into_response();
    };

    let state_row: Option<(String, String, String)> = state.db.lock().ok().and_then(|conn| {
        let r = conn
            .query_row(
                "SELECT provider_slug, code_verifier, platform FROM oidc_states WHERE state = ?1",
                params![st],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .ok()
            .flatten();
        let _ = conn.execute("DELETE FROM oidc_states WHERE state = ?1", params![st]);
        r
    });

    let Some((stored_slug, code_verifier, platform)) = state_row else {
        return Redirect::to("/?sso_error=invalid_state").into_response();
    };
    if stored_slug != slug {
        return Redirect::to("/?sso_error=slug_mismatch").into_response();
    }

    let prov_opt = state
        .db
        .lock()
        .ok()
        .and_then(|c| load_sso_provider(&c, &slug).ok().flatten());
    let Some(prov) = prov_opt else {
        return Redirect::to("/?sso_error=provider_not_found").into_response();
    };

    let Ok((_, token_url, userinfo_url)) = resolve_oidc_endpoints(&state.http_client, &prov).await
    else {
        return Redirect::to("/?sso_error=oidc_discovery_failed").into_response();
    };

    let redirect_uri = redirect_uri_for_slug(&state.public_base_url, &slug);
    let form = [
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("redirect_uri", redirect_uri.as_str()),
        ("client_id", prov.client_id.trim()),
        ("client_secret", prov.client_secret.trim()),
        ("code_verifier", code_verifier.as_str()),
    ];

    let tok_resp = match state.http_client.post(&token_url).form(&form).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return Redirect::to("/?sso_error=token_exchange_failed").into_response(),
    };
    let Ok(tok) = tok_resp.json::<TokenResponse>().await else {
        return Redirect::to("/?sso_error=token_parse_failed").into_response();
    };

    let mut claims = tok
        .id_token
        .as_deref()
        .and_then(decode_jwt_payload_unverified)
        .unwrap_or_else(|| json!({}));

    if !userinfo_url.is_empty() {
        if let Some(at) = tok.access_token.as_deref() {
            if let Ok(ui_resp) = state
                .http_client
                .get(&userinfo_url)
                .bearer_auth(at)
                .send()
                .await
            {
                if ui_resp.status().is_success() {
                    if let Ok(ui_val) = ui_resp.json::<serde_json::Value>().await {
                        if let (Some(base_obj), Some(ui_obj)) =
                            (claims.as_object_mut(), ui_val.as_object())
                        {
                            for (k, v) in ui_obj {
                                base_obj.insert(k.clone(), v.clone());
                            }
                        }
                    }
                }
            }
        }
    }

    let email = claims
        .get("email")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if email.is_empty() {
        return Redirect::to("/?sso_error=email_missing").into_response();
    }

    let roles = extract_roles(&claims);
    if !is_allowed_superadmin(&email, &roles, &state.superadmin_email) {
        if platform == "android" {
            let html = r#"<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Accès refusé — Oussamma Admin</title>
<style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#0f172a;color:#f8fafc;padding:24px;text-align:center}
.card{max-width:420px;background:#1e293b;padding:32px;border-radius:20px;border:1px solid #ef4444}</style></head>
<body><div class="card"><h2>⛔ Accès refusé</h2><p>Cette application est strictement réservée au <strong>Super-Admin</strong> de l'écosystème oussamma.tn.</p></div></body></html>"#;
            return (StatusCode::FORBIDDEN, Html(html)).into_response();
        }
        return Redirect::to("/?sso_error=superadmin_only").into_response();
    }

    let display_name = claims
        .get("name")
        .or_else(|| claims.get("preferred_username"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let avatar_url = claims
        .get("picture")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let external_sub = claims
        .get("sub")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let user = match state.db.lock() {
        Ok(conn) => match upsert_superadmin_user(
            &conn,
            &email,
            &display_name,
            &avatar_url,
            &slug,
            &external_sub,
            roles,
        ) {
            Ok(u) => u,
            Err(_) => return Redirect::to("/?sso_error=user_upsert_failed").into_response(),
        },
        Err(_) => return Redirect::to("/?sso_error=db_lock_failed").into_response(),
    };

    let Ok(jwt) = create_session_jwt(user.id, &user.email, &state.jwt_secret) else {
        return Redirect::to("/?sso_error=jwt_sign_failed").into_response();
    };
    let ip = crate::notify::extract_ip(&headers);
    crate::notify::notify_superadmin_event("admin.oussamma.tn", &user.email, &ip, "auth.sso_login", &format!("Plateforme: {platform}"));

    if platform == "android" {
        let deep_link = format!(
            "tn.oussamma.admin://auth#sso_token={}",
            urlencoding::encode(&jwt)
        );
        let html = format!(
            r#"<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connexion réussie — Oussamma Admin</title>
<style>body{{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#0b1120;color:#f8fafc;padding:24px;text-align:center}}
.card{{max-width:420px;background:#111c33;padding:32px;border-radius:20px;box-shadow:0 20px 50px rgba(0,0,0,.45);border:1px solid rgba(56,189,248,.25)}}
a.btn{{display:inline-block;margin-top:20px;padding:15px 28px;background:#0ea5e9;color:#082f49;font-weight:700;font-size:17px;border-radius:14px;text-decoration:none}}</style></head>
<body><div class="card"><h2>✅ Super-Admin connecté</h2><p>Retour automatique vers <strong>Oussamma Admin</strong>…</p>
<a class="btn" href="{deep_link}">Ouvrir Oussamma Admin</a></div>
<script>window.location.href = "{deep_link}";</script></body></html>"#
        );
        return Html(html).into_response();
    }

    Redirect::to(&format!("/#sso_token={}", urlencoding::encode(&jwt))).into_response()
}

#[derive(Debug, Deserialize)]
pub struct DirectLoginInput {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
struct ParentLoginResp {
    user: Option<ParentUserObj>,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ParentUserObj {
    email: String,
    #[serde(default)]
    display_name: String,
    #[serde(default)]
    avatar_url: String,
    #[serde(default)]
    roles: Vec<String>,
}

/// Direct Super-Admin login inside Web or Android APK, verified live against oussamma.tn.
pub async fn direct_login_handler(
    State(state): State<AppState>,
    Json(input): Json<DirectLoginInput>,
) -> ApiResult<serde_json::Value> {
    let email = input.email.trim().to_lowercase();
    if email.is_empty() || input.password.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "E-mail et mot de passe requis.",
        ));
    }

    let login_url = format!(
        "{}/api/auth/login",
        state.oussamma_base_url.trim_end_matches('/')
    );
    let resp = state
        .http_client
        .post(&login_url)
        .json(&json!({ "email": email, "password": input.password }))
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| {
            api_error(
                StatusCode::BAD_GATEWAY,
                format!("Erreur de connexion à oussamma.tn : {e}"),
            )
        })?;

    let status = resp.status();
    let parsed: ParentLoginResp = resp.json().await.map_err(|_| {
        api_error(
            StatusCode::BAD_GATEWAY,
            "Réponse invalide de oussamma.tn.",
        )
    })?;

    if !status.is_success() {
        return Err(api_error(
            StatusCode::UNAUTHORIZED,
            parsed
                .error
                .unwrap_or_else(|| "Identifiants oussamma.tn incorrects.".to_string()),
        ));
    }

    let Some(pu) = parsed.user else {
        return Err(api_error(
            StatusCode::UNAUTHORIZED,
            "Utilisateur oussamma.tn introuvable.",
        ));
    };

    if !is_allowed_superadmin(&pu.email, &pu.roles, &state.superadmin_email) {
        return Err(api_error(
            StatusCode::FORBIDDEN,
            "Accès strictement réservé au Super-Admin.",
        ));
    }

    let user = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        upsert_superadmin_user(
            &conn,
            &pu.email,
            &pu.display_name,
            &pu.avatar_url,
            "oussamma",
            "",
            pu.roles,
        )
        .map_err(db_err)?
    };

    let token = create_session_jwt(user.id, &user.email, &state.jwt_secret)
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(Json(json!({ "token": token, "user": user })))
}

pub async fn dev_sandbox_handler(State(state): State<AppState>) -> ApiResult<serde_json::Value> {
    if !state.allow_dev_sandbox {
        return Err(api_error(
            StatusCode::FORBIDDEN,
            "Mode Sandbox désactivé en production.",
        ));
    }

    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    let user = upsert_superadmin_user(
        &conn,
        &state.superadmin_email,
        "Oussama (Super-Admin)",
        "",
        "sandbox",
        "sandbox:superadmin",
        vec!["super-admin".to_string()],
    )
    .map_err(db_err)?;

    let token = create_session_jwt(user.id, &user.email, &state.jwt_secret)
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(Json(json!({ "token": token, "user": user })))
}

pub async fn get_me_handler(auth: SuperAdminAuth) -> ApiResult<User> {
    Ok(Json(auth.user))
}
