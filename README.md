# Oussamma Admin — Tour de Contrôle (`admin.oussamma.tn`)

Application personnelle **Super-Admin uniquement** (Rust `Axum` + SQLite WAL + React/TypeScript/Vite + **APK Android Capacitor**) permettant d'envoyer et recevoir instantanément des **notifications push Android** depuis la Tour de Contrôle (`https://admin.oussamma.tn`) sans dépendre de Firebase.

## Fonctionnalités V1

- **Accès strictement réservé au Super-Admin** :
  - Connexion directe avec vos identifiants `oussamma.tn` (`oussama@oussamma.tn` / rôle `super-admin`), vérifiés en temps réel auprès de `https://oussamma.tn/api/auth/login`.
  - Support optionnel du **SSO OIDC `oussamma.tn`** (PKCE `S256` + deep-link Android `tn.oussamma.admin://auth`).
  - Tout compte non Super-Admin est systématiquement refusé (`403 Forbidden`).
- **Envoi de Push (Titre + Texte)** :
  - Envoi depuis l'interface Web ou mobile (`POST /api/push/send`) avec **titre**, **texte**, **priorité** (`normal` / `urgent`) et **source**.
  - **API Webhook (`X-API-Key`)** générée automatiquement pour déclencher des push depuis Coolify, des scripts ou d'autres apps de l'écosystème `oussamma.tn`.
- **Application Android autonome (`.apk`)** :
  - Téléchargeable directement depuis **`https://admin.oussamma.tn/api/download/apk`**.
  - Service Foreground Android (`AdminPushService`) avec flux **SSE temps réel** (< 1s) + polling de sécurité (20s), accusé de réception (`Reçue Android ✓✓`), bouton d'action rapide `✓ Marquer lu` dans la notification et redémarrage automatique au démarrage du téléphone (`BootReceiver`).

## Exemple Webhook Push

```bash
curl -X POST https://admin.oussamma.tn/api/push/send \
  -H "Content-Type: application/json" \
  -H "X-API-Key: <VOTRE_CLE_API>" \
  -d '{"title":"Alerte serveur","body":"Déploiement terminé sur Coolify","priority":"normal"}'
```

## Développement local

```bash
# 1. Frontend
cd frontend && npm install && npm run build

# 2. Backend (port 8099)
cd ../backend && ALLOW_DEV_SANDBOX=true cargo run
```
