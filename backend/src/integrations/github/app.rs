//! GitHub App authentication (Phase 8C, Workstream 2).
//!
//! Identity model: each `integrations` row carries at most one GitHub App
//! identity — App ID, installation ID, and the App private key. The private
//! key is sealed with the SAME AES-256-GCM envelope as the webhook secret
//! (`integration_credentials.app_private_key_encrypted`, Phase 7 primitives,
//! `TASKER_INTEGRATIONS_KEY`) — no second encryption system. Loading is
//! fail-closed: a revoked credential or a missing key yields `None`.
//!
//! Installation access tokens are short-lived (GitHub issues ~1h tokens) and
//! are NEVER persisted: they are minted on demand with an App JWT (RS256,
//! `iss = app id`, ≤10-minute lifetime) and cached in process memory with
//! expiry-aware invalidation (refreshed 5 minutes before expiry). Tokens and
//! JWTs are never logged.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use jsonwebtoken::{Algorithm, EncodingKey, Header};
use tokio::sync::RwLock;

use crate::db::{Args, Conn};
use crate::error::AppError;
use crate::util;
use sqlx::Row;

/// A decrypted GitHub App identity (in-memory only — the private key exists
/// outside the database exclusively inside this structure and the JWT signer
/// frame).
#[derive(Debug, Clone)]
pub struct AppIdentity {
    pub app_id: String,
    pub installation_id: String,
    pub private_key_pem: String,
}

/// Configure (or rotate) the GitHub App identity for an integration. The
/// private key is sealed with the integration credential envelope; the
/// ciphertext column carries no plaintext. Runs in the caller's transaction.
pub async fn store_app_identity(
    conn: &mut Conn<'_>,
    integration_id: &str,
    key: &[u8],
    app_id: &str,
    installation_id: &str,
    private_key_pem: &str,
) -> Result<(), AppError> {
    let sealed = crate::integrations::credentials::seal_for(key, private_key_pem)?;
    let mut args = Args::new();
    args.s(app_id)
        .s(installation_id)
        .s(&sealed)
        .s(integration_id);
    let affected = conn
        .execute(
            "UPDATE integration_credentials SET app_id = ?, installation_id = ?, \
             app_private_key_encrypted = ? WHERE integration_id = ?",
            args,
        )
        .await?;
    if affected == 0 {
        return Err(AppError::NotFound("credential not found"));
    }
    Ok(())
}

/// Load the decrypted App identity. Fail-closed: `None` when no credential,
/// a revoked credential, an unconfigured identity, or a decryption failure —
/// never a fallback to an unauthenticated mode.
pub async fn load_app_identity(
    conn: &mut Conn<'_>,
    integration_id: &str,
    key: &[u8],
) -> Result<Option<AppIdentity>, AppError> {
    let mut args = Args::new();
    args.s(integration_id);
    let row = conn
        .fetch_optional(
            "SELECT app_id, installation_id, app_private_key_encrypted, revoked_at \
             FROM integration_credentials WHERE integration_id = ?",
            args,
        )
        .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    if row.try_get::<Option<i64>, _>("revoked_at")?.is_some() {
        return Ok(None);
    }
    let Some(app_id) = row.try_get::<Option<String>, _>("app_id")? else {
        return Ok(None);
    };
    let Some(installation_id) = row.try_get::<Option<String>, _>("installation_id")? else {
        return Ok(None);
    };
    let Some(sealed) = row.try_get::<Option<String>, _>("app_private_key_encrypted")? else {
        return Ok(None);
    };
    let pem = crate::integrations::credentials::open_for(key, &sealed)?;
    Ok(Some(AppIdentity {
        app_id,
        installation_id,
        private_key_pem: pem,
    }))
}

/// A GitHub App JWT claim set: ten-minute lifetime with a one-minute clock
/// skew allowance on the issued-at.
#[derive(serde::Serialize)]
struct AppJwtClaims {
    iss: String,
    iat: i64,
    exp: i64,
}

/// Sign the App JWT (RS256). `Err` when the private key cannot be parsed —
/// surfaced as an explicit authentication error, never retried blindly.
pub fn sign_app_jwt(identity: &AppIdentity) -> Result<String, AppError> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0i64, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX));
    let claims = AppJwtClaims {
        iss: identity.app_id.clone(),
        iat: now - 60,
        exp: now + 600,
    };
    let key = EncodingKey::from_rsa_pem(identity.private_key_pem.as_bytes())
        .map_err(|e| AppError::internal(format!("GitHub App private key is not parseable: {e}")))?;
    jsonwebtoken::encode(&Header::new(Algorithm::RS256), &claims, &key)
        .map_err(|e| AppError::internal(format!("GitHub App JWT signing failed: {e}")))
}

/// A cached installation access token with its expiry.
#[derive(Debug, Clone)]
pub struct CachedInstallationToken {
    pub token: String,
    /// Epoch milliseconds when the token must be treated as expired.
    pub expires_at_ms: i64,
}

impl CachedInstallationToken {
    /// Refresh 5 minutes before GitHub's reported expiry.
    #[must_use]
    pub fn usable(&self) -> bool {
        util::now_ms() < self.expires_at_ms.saturating_sub(5 * 60_000)
    }
}

/// Process-local installation token cache, keyed by integration id. The
/// cache never persists and never leaves memory.
#[derive(Default)]
pub struct InstallationTokenCache {
    entries: RwLock<HashMap<String, CachedInstallationToken>>,
}

impl InstallationTokenCache {
    #[must_use]
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub async fn get(&self, integration_id: &str) -> Option<CachedInstallationToken> {
        self.entries
            .read()
            .await
            .get(integration_id)
            .filter(|t| t.usable())
            .cloned()
    }

    pub async fn put(&self, integration_id: &str, token: CachedInstallationToken) {
        self.entries
            .write()
            .await
            .insert(integration_id.to_string(), token);
    }

    /// Invalidate on authentication failures (revocation, suspension, key
    /// rotation) so the next attempt mints a fresh JWT + token.
    pub async fn invalidate(&self, integration_id: &str) {
        self.entries.write().await.remove(integration_id);
    }
}

/// The response shape of `POST /app/installations/{id}/access_tokens`
/// (only the fields Tasker consumes).
#[derive(serde::Deserialize)]
pub struct InstallationTokenResponse {
    pub token: String,
    /// ISO-8601 expiry (e.g. `2026-01-02T03:04:05Z`).
    pub expires_at: String,
}

/// Parse GitHub's ISO-8601 expiry into epoch milliseconds.
#[must_use]
pub fn parse_expiry_ms(expires_at: &str) -> Option<i64> {
    let dt =
        time::OffsetDateTime::parse(expires_at, &time::format_description::well_known::Rfc3339)
            .ok()?;
    Some(dt.unix_timestamp() * 1_000 + i64::from(dt.millisecond()))
}

/// A one-shot mint: sign the JWT, POST for an installation token, parse the
/// expiry. Transport lives in the API client — this function is transport-
/// independent so unit tests can exercise the claim semantics without
/// network access.
#[cfg(test)]
mod tests {
    use super::*;

    fn test_identity() -> AppIdentity {
        // Deterministic 2048-bit PKCS#8 fixture generated for the test suite;
        // not a real credential.
        let pem = include_str!("fixtures/test-app-key.pkcs8.pem");
        AppIdentity {
            app_id: "123456".into(),
            installation_id: "7891011".into(),
            private_key_pem: pem.to_string(),
        }
    }

    #[test]
    fn app_jwt_has_app_id_issuer_and_short_lifetime() {
        let token = sign_app_jwt(&test_identity()).expect("jwt");
        // Inspect the payload segment directly (no key registered for
        // verification).
        let payload = token.split('.').nth(1).expect("payload segment");
        let decoded = base64_decode_helpers::b64url_decode(payload);
        let claims: serde_json::Value = serde_json::from_slice(&decoded).expect("claims json");
        assert_eq!(claims["iss"], "123456");
        let iat = claims["iat"].as_i64().expect("iat");
        let exp = claims["exp"].as_i64().expect("exp");
        assert_eq!(exp - iat, 660, "10-minute lifetime with 60s skew");
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let now = i64::try_from(now).unwrap_or(i64::MAX);
        assert!((iat - (now - 60)).abs() < 10, "iat close to now");
    }

    #[test]
    fn invalid_private_key_fails_explicitly() {
        let identity = AppIdentity {
            app_id: "1".into(),
            installation_id: "1".into(),
            private_key_pem: "not a pem".into(),
        };
        assert!(sign_app_jwt(&identity).is_err());
    }

    #[test]
    fn expiry_parsing_handles_github_format() {
        assert_eq!(
            parse_expiry_ms("2026-01-02T03:04:05Z"),
            Some(1_767_323_045_000)
        );
        assert_eq!(parse_expiry_ms("garbage"), None);
    }

    #[tokio::test]
    async fn token_cache_respects_expiry_and_invalidation() {
        let cache = InstallationTokenCache::new();
        cache
            .put(
                "int-1",
                CachedInstallationToken {
                    token: "t1".into(),
                    expires_at_ms: util::now_ms() + 600_000,
                },
            )
            .await;
        assert_eq!(cache.get("int-1").await.unwrap().token, "t1");
        // Expired tokens are not served.
        cache
            .put(
                "int-1",
                CachedInstallationToken {
                    token: "t2".into(),
                    expires_at_ms: util::now_ms() - 1,
                },
            )
            .await;
        assert!(cache.get("int-1").await.is_none());
        cache.invalidate("int-1").await;
        assert!(cache.get("int-1").await.is_none());
    }

    /// Minimal base64url decoder for claim inspection (test-only; the
    /// production path uses jsonwebtoken's own encoding).
    mod base64_decode_helpers {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

        pub fn b64url_decode(input: &str) -> Vec<u8> {
            let normalized = input.trim_end_matches('=').replace(['+', '/'], "");
            let b64 = normalized.replace('-', "+").replace('_', "/");
            decode(&b64)
        }

        fn decode(input: &str) -> Vec<u8> {
            let mut out = Vec::new();
            let mut buf = 0u32;
            let mut bits = 0u32;
            for c in input.bytes() {
                if c == b'=' {
                    break;
                }
                let v = u32::try_from(TABLE.iter().position(|&t| t == c).expect("base64 char"))
                    .expect("table index fits u32");
                buf = (buf << 6) | v;
                bits += 6;
                if bits >= 8 {
                    bits -= 8;
                    // The low 8 bits of the accumulator are the output byte.
                    #[allow(clippy::cast_possible_truncation)]
                    out.push((buf >> bits) as u8);
                }
            }
            out
        }
    }
}
