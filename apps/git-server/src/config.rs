//! What the environment says. The names are those of `apps/storage`, so one set of secrets serves both servers.

use crate::contract::Keys;
use std::env;

/// The credential of the local object store. Production refuses it.
const DEVELOPMENT_ACCESS_KEY: &str = "tauminio";
const DEVELOPMENT_SECRET_KEY: &str = "tauminio-dev-secret";

pub struct Config {
    pub port: u16,
    pub metrics_port: u16,
    pub storage: StorageConfig,
    pub keys: Keys,
    pub receipt_url: Option<String>,
    /// How much of the disk under the temporary folder may hold packs.
    pub cache_fraction: f64,
    /// A request body that moves fewer bytes than this in one window is given up. 0 turns it off.
    pub slow_body_bytes: u64,
    pub slow_body_seconds: u64,
    pub member: Option<String>,
    pub members_dns: Option<String>,
    /// Whether a fetch may be answered from the manifest in memory. Otherwise every fetch reads it from the bucket.
    pub fetches_from_memory: bool,
}

pub struct StorageConfig {
    pub endpoint: String,
    pub region: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub force_path_style: bool,
    pub bucket: String,
}

fn text(name: &str) -> Option<String> {
    env::var(name).ok().filter(|value| !value.is_empty())
}

/// Errors name the variable, never its value.
fn number<T: std::str::FromStr>(name: &str, default: T) -> Result<T, String> {
    text(name).map_or(Ok(default), |value| value.trim().parse().map_err(|_| format!("{name} is not a number")))
}

impl Config {
    pub fn read() -> Result<Self, String> {
        let is_production = text("NODE_ENV").as_deref() == Some("production");
        let need = |name: &str| text(name).ok_or_else(|| format!("{name} is missing"));
        for name in ["DATABASE_URL", "REDIS_URL"] {
            if is_production && text(name).is_some() {
                return Err(format!("{name} must not be set: this server has no database"));
            }
        }
        let access_key_id = text("TAU_S3_ACCESS_KEY_ID").unwrap_or_else(|| DEVELOPMENT_ACCESS_KEY.into());
        let secret_access_key = text("TAU_S3_SECRET_ACCESS_KEY").unwrap_or_else(|| DEVELOPMENT_SECRET_KEY.into());
        if is_production && (access_key_id == DEVELOPMENT_ACCESS_KEY || secret_access_key == DEVELOPMENT_SECRET_KEY) {
            return Err("TAU_S3_ACCESS_KEY_ID and TAU_S3_SECRET_ACCESS_KEY must not be the development ones".into());
        }
        let bucket = need("TAU_S3_PRIVATE_BUCKET")?;
        if text("TAU_S3_BUCKET").as_ref() == Some(&bucket) {
            return Err("TAU_S3_PRIVATE_BUCKET must not be the public bucket".into());
        }
        let receipt_url = text("TAU_STORAGE_RECEIPT_URL");
        if is_production && receipt_url.is_none() {
            return Err("TAU_STORAGE_RECEIPT_URL is missing".into());
        }
        let cache_fraction = number("TAU_STORAGE_PACK_CACHE_FRACTION", 0.5)?;
        if !(0.0..=0.9).contains(&cache_fraction) {
            return Err("TAU_STORAGE_PACK_CACHE_FRACTION is not between 0 and 0.9".into());
        }
        Ok(Self {
            port: number("PORT", 3100)?,
            metrics_port: number("OTEL_METRICS_PORT", 9464)?,
            storage: StorageConfig {
                endpoint: need("TAU_S3_ENDPOINT")?,
                region: text("TAU_S3_REGION").unwrap_or_else(|| "auto".into()),
                access_key_id,
                secret_access_key,
                force_path_style: text("TAU_S3_FORCE_PATH_STYLE").as_deref() == Some("true"),
                bucket,
            },
            keys: Keys::read(
                text("TAU_STORAGE_GRANT_PUBLIC_KEYS").as_deref(),
                text("TAU_STORAGE_RECEIPT_SIGNING_KEY").as_deref(),
                is_production,
            )?,
            receipt_url,
            cache_fraction,
            slow_body_bytes: number("TAU_STORAGE_SLOW_BODY_MINIMUM_BYTES", 8192)?,
            slow_body_seconds: number("TAU_STORAGE_SLOW_BODY_WINDOW_SECONDS", 30)?.max(1),
            member: text("FLY_MACHINE_ID"),
            members_dns: text("TAU_STORAGE_MEMBERS_DNS"),
            fetches_from_memory: text("TAU_GIT_FETCH_FROM_MEMORY").as_deref() == Some("true"),
        })
    }
}
