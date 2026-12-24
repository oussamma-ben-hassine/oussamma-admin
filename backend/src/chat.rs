use axum::{extract::State, http::StatusCode, Json};
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    auth::{api_error, db_err, ApiResult, SuperAdminAuth},
    db::AppState,
    llm::call_synced_llm,
    sync::resolve_ecosystem_config,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub id: i64,
    pub role: String, // "user" | "assistant"
    pub content: String,
    pub provider: String,
    pub model: String,
    pub created_at: String,
}

fn load_recent_messages(conn: &rusqlite::Connection, limit: i64) -> Result<Vec<ChatMessage>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, role, content, provider, model, created_at
             FROM (
                 SELECT id, role, content, provider, model, created_at
                 FROM chat_messages
                 ORDER BY id DESC
                 LIMIT ?1
             )
             ORDER BY id ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![limit], |r| {
            Ok(ChatMessage {
                id: r.get(0)?,
                role: r.get(1)?,
                content: r.get(2)?,
                provider: r.get(3)?,
                model: r.get(4)?,
                created_at: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}

fn build_personal_context(conn: &rusqlite::Connection) -> String {
    let mut parts = Vec::new();

    // Recent ecosystem push notifications
    if let Ok(mut stmt) = conn.prepare(
        "SELECT source, event_type, priority, title, body, created_at
         FROM push_notifications
         ORDER BY id DESC LIMIT 15",
    ) {
        let lines: Vec<String> = stmt
            .query_map([], |r| {
                let source: String = r.get(0)?;
                let et: String = r.get(1)?;
                let prio: String = r.get(2)?;
                let title: String = r.get(3)?;
                let body: String = r.get(4)?;
                let ts: String = r.get(5)?;
                let short_body: String = body.replace('\n', " ").chars().take(140).collect();
                Ok(format!("- [{ts}] [{source}/{et}/{prio}] {title}: {short_body}"))
            })
            .map(|it| it.flatten().collect())
            .unwrap_or_default();
        if !lines.is_empty() {
            parts.push(format!(
                "Dernières notifications écosystème oussamma.tn ({}):\n{}",
                lines.len(),
                lines.join("\n")
            ));
        }
    }

    // Recent Android device notifications
    if let Ok(mut stmt) = conn.prepare(
        "SELECT app_name, ai_priority, title, COALESCE(NULLIF(big_text,''), body), posted_at
         FROM device_notifications
         ORDER BY id DESC LIMIT 15",
    ) {
        let lines: Vec<String> = stmt
            .query_map([], |r| {
                let app: String = r.get(0)?;
                let prio: String = r.get(1)?;
                let title: String = r.get(2)?;
                let body: String = r.get(3)?;
                let ts: String = r.get(4)?;
                let short_body: String = body.replace('\n', " ").chars().take(140).collect();
                Ok(format!("- [{ts}] [{app}/{prio}] {title}: {short_body}"))
            })
            .map(|it| it.flatten().collect())
            .unwrap_or_default();
        if !lines.is_empty() {
            parts.push(format!(
                "Dernières notifications capturées sur le téléphone Android ({}):\n{}",
                lines.len(),
                lines.join("\n")
            ));
        }
    }

    if parts.is_empty() {
        "Aucune notification enregistrée pour le moment.".to_string()
    } else {
        parts.join("\n\n")
    }
}

pub async fn list_chat_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let eco = resolve_ecosystem_config(&state, false).await;
    let messages = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        load_recent_messages(&conn, 80).map_err(db_err)?
    };
    Ok(Json(json!({
        "messages": messages,
        "ai_enabled": eco.ai_config.enabled,
        "ai_provider": eco.ai_config.provider,
        "ai_model": eco.ai_config.model,
    })))
}

#[derive(Debug, Deserialize)]
pub struct SendChatInput {
    pub message: String,
    #[serde(default = "default_true")]
    pub include_context: bool,
}

fn default_true() -> bool {
    true
}

pub async fn send_chat_handler(
    State(state): State<AppState>,
    auth: SuperAdminAuth,
    Json(input): Json<SendChatInput>,
) -> ApiResult<serde_json::Value> {
    let text = input.message.trim().to_string();
    if text.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Le message ne peut pas être vide.",
        ));
    }
    if text.chars().count() > 4000 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Message trop long (max 4000 caractères).",
        ));
    }

    let eco = resolve_ecosystem_config(&state, false).await;
    if !eco.ai_config.enabled {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Le LLM n'est pas encore synchronisé depuis oussamma.tn. Restreignez le client OIDC au rôle 'super-admin' puis cliquez sur Synchroniser dans Android & API.",
        ));
    }

    let now_user = Utc::now().to_rfc3339();
    let (user_msg, history, context_str) = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        conn.execute(
            "INSERT INTO chat_messages (role, content, provider, model, created_at)
             VALUES ('user', ?1, '', '', ?2)",
            params![text, now_user],
        )
        .map_err(db_err)?;
        let uid = conn.last_insert_rowid();
        let umsg = ChatMessage {
            id: uid,
            role: "user".to_string(),
            content: text.clone(),
            provider: String::new(),
            model: String::new(),
            created_at: now_user,
        };
        let hist = load_recent_messages(&conn, 12).unwrap_or_default();
        let ctx = if input.include_context {
            build_personal_context(&conn)
        } else {
            String::new()
        };
        (umsg, hist, ctx)
    };

    let system_prompt = format!(
        "Tu es Oussama IA, l'assistant personnel privé et exclusif du Super-Admin {} ({}) sur admin.oussamma.tn.\n\
Tu es direct, précis, utile et tu réponds en français (sauf si l'utilisateur écrit dans une autre langue).\n\
Tu connais son écosystème (oussamma.tn, info.oussamma.tn, drive.oussamma.tn, meds.oussamma.tn, lab.oussamma.tn, mail.oussamma.tn, office.oussamma.tn, hub.oussamma.tn, coolify.oussamma.tn).\n\
Quand il te pose une question sur ses alertes, notifications, connexions ou téléphone, appuie-toi sur le contexte temps réel ci-dessous.",
        auth.user.display_name, auth.user.email
    );

    let mut user_prompt = String::new();
    if !context_str.is_empty() {
        user_prompt.push_str("=== CONTEXTE TEMPS RÉEL (admin.oussamma.tn) ===\n");
        user_prompt.push_str(&context_str);
        user_prompt.push_str("\n\n");
    }
    if history.len() > 1 {
        user_prompt.push_str("=== HISTORIQUE RÉCENT ===\n");
        for m in history.iter().take(history.len() - 1) {
            let who = if m.role == "user" { "Oussama" } else { "Oussama IA" };
            let snippet: String = m.content.chars().take(600).collect();
            user_prompt.push_str(&format!("{who}: {snippet}\n"));
        }
        user_prompt.push('\n');
    }
    user_prompt.push_str("=== NOUVEAU MESSAGE ===\n");
    user_prompt.push_str(&text);

    let reply = call_synced_llm(&state.http_client, &eco.ai_config, &system_prompt, &user_prompt)
        .await
        .map_err(|e| api_error(StatusCode::BAD_GATEWAY, e))?;

    let now_bot = Utc::now().to_rfc3339();
    let bot_msg = {
        let conn = state
            .db
            .lock()
            .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
        conn.execute(
            "INSERT INTO chat_messages (role, content, provider, model, created_at)
             VALUES ('assistant', ?1, ?2, ?3, ?4)",
            params![reply, eco.ai_config.provider, eco.ai_config.model, now_bot],
        )
        .map_err(db_err)?;
        let bid = conn.last_insert_rowid();
        ChatMessage {
            id: bid,
            role: "assistant".to_string(),
            content: reply,
            provider: eco.ai_config.provider.clone(),
            model: eco.ai_config.model.clone(),
            created_at: now_bot,
        }
    };

    Ok(Json(json!({
        "ok": true,
        "user_message": user_msg,
        "assistant_message": bot_msg,
    })))
}

pub async fn clear_chat_handler(
    State(state): State<AppState>,
    _auth: SuperAdminAuth,
) -> ApiResult<serde_json::Value> {
    let conn = state
        .db
        .lock()
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "DB lock"))?;
    conn.execute("DELETE FROM chat_messages", [])
        .map_err(db_err)?;
    Ok(Json(json!({ "ok": true })))
}
