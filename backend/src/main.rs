mod notify;
mod auth;
mod chat;
mod crypto;
mod db;
mod device_notifs;
mod llm;
mod models;
mod push;
mod recap;
mod sync;

use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
};

use axum::{
    body::Body,
    extract::State,
    http::{header, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
    Json, Router,
};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::sync::{broadcast, RwLock};
use tower_http::{
    compression::CompressionLayer,
    cors::{Any, CorsLayer},
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};

use crate::{
    auth::{api_error, list_public_sso_providers, ApiResult},
    db::{default_synced_config, init_db, AppState},
};

const APK_FILENAME: &str = "oussamma-admin.apk";

async fn health_handler() -> Json<serde_json::Value> {
    Json(json!({
        "status": "ok",
        "service": "admin.oussamma.tn",
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

fn read_apk_metadata(apk_dir: &PathBuf) -> serde_json::Value {
    let apk_path = apk_dir.join(APK_FILENAME);
    if !apk_path.exists() {
        return json!({
            "available": false,
            "version": env!("CARGO_PKG_VERSION"),
            "filename": APK_FILENAME,
            "download_url": "/api/download/apk",
        });
    }
    let size = std::fs::metadata(&apk_path).map(|m| m.len()).unwrap_or(0);
    let sha_hex = std::fs::read(&apk_path)
        .map(|bytes| {
            let sha = Sha256::digest(&bytes);
            sha.iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        })
        .unwrap_or_default();

    json!({
        "available": true,
        "version": env!("CARGO_PKG_VERSION"),
        "filename": APK_FILENAME,
        "size_bytes": size,
        "sha256": sha_hex,
        "download_url": "/api/download/apk",
    })
}

fn ecosystem_apps() -> Vec<models::EcosystemApp> {
    vec![
        models::EcosystemApp {
            slug: "oussamma".to_string(),
            name: "oussamma.tn".to_string(),
            url: "https://oussamma.tn".to_string(),
            category: "Core".to_string(),
            description: "Portail principal & Serveur SSO".to_string(),
        },
        models::EcosystemApp {
            slug: "info".to_string(),
            name: "info.oussamma.tn".to_string(),
            url: "https://info.oussamma.tn".to_string(),
            category: "Intel".to_string(),
            description: "Intel Hub, veille & rapports".to_string(),
        },
        models::EcosystemApp {
            slug: "drive".to_string(),
            name: "drive.oussamma.tn".to_string(),
            url: "https://drive.oussamma.tn".to_string(),
            category: "Stockage".to_string(),
            description: "Drive & transferts de fichiers".to_string(),
        },
        models::EcosystemApp {
            slug: "meds".to_string(),
            name: "meds.oussamma.tn".to_string(),
            url: "https://meds.oussamma.tn".to_string(),
            category: "Santé".to_string(),
            description: "Oussamma Meds & rappels famille".to_string(),
        },
        models::EcosystemApp {
            slug: "lab".to_string(),
            name: "lab.oussamma.tn".to_string(),
            url: "https://lab.oussamma.tn".to_string(),
            category: "Dev".to_string(),
            description: "Drupal Lab & sandboxes Coolify".to_string(),
        },
        models::EcosystemApp {
            slug: "mail".to_string(),
            name: "mail.oussamma.tn".to_string(),
            url: "https://mail.oussamma.tn".to_string(),
            category: "Comm".to_string(),
            description: "Webmail & messagerie SMTP".to_string(),
        },
        models::EcosystemApp {
            slug: "office".to_string(),
            name: "office.oussamma.tn".to_string(),
            url: "https://office.oussamma.tn".to_string(),
            category: "Outils".to_string(),
            description: "Suite bureautique".to_string(),
        },
        models::EcosystemApp {
            slug: "hub".to_string(),
            name: "hub.oussamma.tn".to_string(),
            url: "https://hub.oussamma.tn".to_string(),
            category: "Portail".to_string(),
            description: "Hub des services".to_string(),
        },
        models::EcosystemApp {
            slug: "coolify".to_string(),
            name: "coolify.oussamma.tn".to_string(),
            url: "https://coolify.oussamma.tn".to_string(),
            category: "Infra".to_string(),
            description: "Déploiements & conteneurs".to_string(),
        },
        models::EcosystemApp {
            slug: "hunt".to_string(),
            name: "hunt.oussamma.tn".to_string(),
            url: "https://hunt.oussamma.tn".to_string(),
            category: "Jeux".to_string(),
            description: "WildMarket 3D — Chasse, cueillette & classement".to_string(),
        },
    ]
}

async fn apps_handler() -> Json<serde_json::Value> {
    Json(json!({ "apps": ecosystem_apps() }))
}

async fn bootstrap_handler(State(state): State<AppState>) -> Json<serde_json::Value> {
    let eco = sync::resolve_ecosystem_config(&state, false).await;
    Json(json!({
        "service": "admin.oussamma.tn",
        "app_name": "Oussamma Admin — Tour de Contrôle",
        "version": env!("CARGO_PKG_VERSION"),
        "public_base_url": state.public_base_url,
        "oussamma_base_url": state.oussamma_base_url,
        "superadmin_only": true,
        "allow_dev_sandbox": state.allow_dev_sandbox,
        "design": eco.design,
        "ai_ready": eco.ai_config.enabled,
        "ai_provider": if eco.ai_config.enabled { eco.ai_config.provider } else { String::new() },
        "ai_model": if eco.ai_config.enabled { eco.ai_config.model } else { String::new() },
        "sso_providers": list_public_sso_providers(&state),
        "apps": ecosystem_apps(),
        "apk": read_apk_metadata(&state.apk_dir),
    }))
}

async fn apk_info_handler(State(state): State<AppState>) -> ApiResult<serde_json::Value> {
    let apk_path = state.apk_dir.join(APK_FILENAME);
    if !apk_path.exists() {
        return Ok(Json(read_apk_metadata(&state.apk_dir)));
    }
    let meta = std::fs::metadata(&apk_path)
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let bytes = std::fs::read(&apk_path)
        .map_err(|e| api_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let sha = Sha256::digest(&bytes);
    let sha_hex: String = sha.iter().map(|b| format!("{b:02x}")).collect();

    Ok(Json(json!({
        "available": true,
        "version": env!("CARGO_PKG_VERSION"),
        "filename": APK_FILENAME,
        "size_bytes": meta.len(),
        "sha256": sha_hex,
        "download_url": "/api/download/apk",
    })))
}

async fn download_apk_handler(State(state): State<AppState>) -> Response {
    let apk_path = state.apk_dir.join(APK_FILENAME);
    let Ok(bytes) = tokio::fs::read(&apk_path).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "APK Android pas encore disponible sur ce serveur." })),
        )
            .into_response();
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            "application/vnd.android.package-archive",
        )
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{APK_FILENAME}\""),
        )
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

#[tokio::main]
async fn main() {
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "oussamma_admin=info,tower_http=info".into()),
        )
        .init();

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8099);
    let public_base_url = std::env::var("PUBLIC_BASE_URL")
        .unwrap_or_else(|_| format!("http://localhost:{port}"));
    let oussamma_base_url =
        std::env::var("OUSSAMMA_BASE_URL").unwrap_or_else(|_| "https://oussamma.tn".to_string());
    let jwt_secret = std::env::var("JWT_SECRET")
        .unwrap_or_else(|_| "change-me-admin-oussamma-jwt-secret-key-min-32-chars".to_string());
    let superadmin_email =
        std::env::var("SUPERADMIN_EMAIL").unwrap_or_else(|_| "oussama@oussamma.tn".to_string());
    let db_path =
        std::env::var("DATABASE_PATH").unwrap_or_else(|_| "./data/admin.db".to_string());
    let apk_dir = PathBuf::from(std::env::var("APK_DIR").unwrap_or_else(|_| "./apk".to_string()));
    let frontend_dist =
        std::env::var("FRONTEND_DIST").unwrap_or_else(|_| "../frontend/dist".to_string());
    let allow_dev_sandbox = std::env::var("ALLOW_DEV_SANDBOX")
        .map(|v| v == "true" || v == "1")
        .unwrap_or(false);

    let conn = init_db(&db_path, &oussamma_base_url).expect("SQLite init failed");
    let (events_tx, _) = broadcast::channel(256);
    let http_client = reqwest::Client::builder()
        .user_agent("oussamma-admin/1.0")
        .build()
        .expect("reqwest client");

    let state = AppState {
        db: Arc::new(Mutex::new(conn)),
        jwt_secret,
        public_base_url,
        oussamma_base_url,
        superadmin_email: superadmin_email.clone(),
        allow_dev_sandbox,
        apk_dir,
        http_client,
        cached_sync: Arc::new(RwLock::new((default_synced_config(&superadmin_email), 0))),
        events_tx,
    };

    // Initial background ecosystem sync (Theme + AI config from oussamma.tn)
    {
        let s = state.clone();
        tokio::spawn(async move {
            let _ = sync::resolve_ecosystem_config(&s, true).await;
        });
    }

    let api = Router::new()
        .route("/health", get(health_handler))
        .route("/bootstrap", get(bootstrap_handler))
        .route("/apps", get(apps_handler))
        // Auth (strictly Super-Admin)
        .route("/auth/sso/{slug}/start", get(auth::sso_start_handler))
        .route("/auth/sso/{slug}/callback", get(auth::sso_callback_handler))
        .route("/auth/direct-login", post(auth::direct_login_handler))
        .route("/auth/dev-sandbox", post(auth::dev_sandbox_handler))
        .route("/auth/me", get(auth::get_me_handler))
        // Push Control Tower
        .route("/push/send", post(push::send_push_handler))
        .route(
            "/push/notifications",
            get(push::list_notifications_handler).delete(push::clear_notifications_handler),
        )
        .route("/push/pending", get(push::pending_notifications_handler))
        .route("/push/stream", get(push::sse_push_stream_handler))
        .route("/push/heartbeat", post(push::heartbeat_handler))
        .route("/push/stats", get(push::push_stats_handler))
        .route("/push/read-all", post(push::mark_all_read_handler))
        .route("/push/clear-read", delete(push::clear_read_notifications_handler))
        .route("/push/{id}/delivered", post(push::ack_delivered_handler))
        .route("/push/{id}/read", post(push::mark_read_handler))
        .route("/push/{id}", delete(push::delete_notification_handler))
        // Captured Android device notifications (viewed on Web app)
        .route(
            "/device-notifications",
            get(device_notifs::list_device_notifs_handler)
                .post(device_notifs::ingest_device_notif_handler)
                .delete(device_notifs::clear_device_notifs_handler),
        )
        .route(
            "/device-notifications/{id}",
            delete(device_notifs::delete_device_notif_handler),
        )
        .route(
            "/device-notifications/{id}/analyze",
            post(device_notifs::analyze_device_notif_handler),
        )
        // Admin API Key & Ecosystem Sync (SSO + Theme + AI)
        .route("/admin/api-key", get(push::get_api_key_handler))
        .route("/admin/api-key/rotate", post(push::rotate_api_key_handler))
        .route(
            "/admin/sso",
            get(sync::get_sso_admin_handler).post(sync::upsert_sso_handler),
        )
        .route("/admin/sync-client", put(sync::update_sync_client_handler))
        .route("/admin/ecosystem-sync", post(sync::force_sync_handler))
        .route("/admin/ai/test", post(sync::test_ai_config_handler))
        .route(
            "/admin/ai/recap",
            get(recap::get_recap_handler).post(recap::generate_recap_handler),
        )
        .route(
            "/admin/ai/recap/config",
            put(recap::update_recap_config_handler),
        )
        // Personal Super-Admin AI Chatbot (Oussama IA)
        .route(
            "/chat",
            get(chat::list_chat_handler)
                .post(chat::send_chat_handler)
                .delete(chat::clear_chat_handler),
        )
        // APK Download
        .route("/download/apk-info", get(apk_info_handler))
        .route("/download/apk", get(download_apk_handler));

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers(Any);

    let index_html = format!("{}/index.html", frontend_dist.trim_end_matches('/'));
    let static_service =
        ServeDir::new(&frontend_dist).not_found_service(ServeFile::new(index_html));

    let app = Router::new()
        .route("/callback", get(auth::sso_callback_oussamma_handler))
        .nest("/api", api)
        .fallback_service(static_service)
        .layer(cors)
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    tracing::info!("admin.oussamma.tn listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("bind failed");
    axum::serve(listener, app).await.expect("server error");
}
