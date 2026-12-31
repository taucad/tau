//! The bucket. Packs and the like are written once under names nobody else picks; the manifest is replaced only on the
//! condition that it is still the one that was read.

use crate::config::StorageConfig;
use bytes::Bytes;
use futures_util::TryStreamExt;
use object_store::aws::{AmazonS3, AmazonS3Builder, Checksum, S3ConditionalPut};
use object_store::path::Path;
use object_store::{
    Attribute, Attributes, BackoffConfig, ClientOptions, Error, GetOptions, ObjectStore, ObjectStoreExt, PutMode,
    PutOptions, PutPayload, RetryConfig, UpdateVersion,
};
use std::time::Duration;

const MANIFEST: &str = "manifest.json";

#[derive(Clone)]
pub struct Storage {
    /// Tries again by itself. For files whose name only this writer knows, and for reading.
    files: AmazonS3,
    /// Never tries again: an answer that got lost may have been a yes, and only the caller can find out.
    manifests: AmazonS3,
}

/// What a read of the manifest found.
pub enum Read {
    Absent,
    /// Still the one the caller has.
    Same,
    Found {
        bytes: Bytes,
        etag: String,
    },
}

/// What came of replacing it.
pub enum Write {
    Won {
        etag: String,
    },
    Lost,
    /// It may have happened or not.
    NoAnswer(String),
}

pub struct Stored {
    /// Within the repository's folder.
    pub key: String,
    pub bytes: u64,
    pub modified_ms: u64,
}

pub enum Sort {
    Plain,
    Json,
    Preview,
}

impl Storage {
    pub fn new(config: &StorageConfig) -> Result<Self, String> {
        // This client takes a host-style endpoint to name the bucket already; the setting is the service's own address.
        let endpoint = match config.endpoint.split_once("://") {
            Some((scheme, host)) if !config.force_path_style => format!("{scheme}://{}.{host}", config.bucket),
            _ => config.endpoint.clone(),
        };
        let build = |timeout: u64, retry: RetryConfig| {
            let client = ClientOptions::new()
                .with_connect_timeout(Duration::from_secs(5))
                .with_timeout(Duration::from_secs(timeout))
                .with_pool_idle_timeout(Duration::from_secs(90))
                .with_allow_http(true);
            AmazonS3Builder::new()
                .with_endpoint(&endpoint)
                .with_region(&config.region)
                .with_access_key_id(&config.access_key_id)
                .with_secret_access_key(&config.secret_access_key)
                .with_bucket_name(&config.bucket)
                .with_virtual_hosted_style_request(!config.force_path_style)
                .with_checksum_algorithm(Checksum::SHA256)
                .with_conditional_put(S3ConditionalPut::ETagMatch)
                .with_retry(retry)
                .with_client_options(client)
                .build()
                .map_err(|_| "TAU_S3_* does not name a usable bucket".to_owned())
        };
        let backoff = BackoffConfig {
            init_backoff: Duration::from_millis(100),
            max_backoff: Duration::from_secs(2),
            ..BackoffConfig::default()
        };
        let patient = RetryConfig { backoff, max_retries: 4, retry_timeout: Duration::from_secs(120) };
        Ok(Self {
            files: build(280, patient)?,
            manifests: build(15, RetryConfig { max_retries: 0, ..RetryConfig::default() })?,
        })
    }

    /// Reads the manifest, unless it is still the one with this tag.
    pub async fn read_manifest(&self, folder: &str, have: Option<&str>) -> Result<Read, Error> {
        let options = GetOptions { if_none_match: have.map(Into::into), ..GetOptions::default() };
        match self.files.get_opts(&Path::from(format!("{folder}{MANIFEST}")), options).await {
            Ok(found) => {
                let etag = found.meta.e_tag.clone().unwrap_or_default();
                Ok(Read::Found { bytes: found.bytes().await?, etag })
            }
            Err(Error::NotModified { .. }) => Ok(Read::Same),
            Err(Error::NotFound { .. }) => Ok(Read::Absent),
            Err(error) => Err(error),
        }
    }

    /// Replaces the manifest that has this tag, or writes the first one.
    pub async fn write_manifest(&self, folder: &str, bytes: Vec<u8>, replaces: Option<&str>) -> Write {
        let mode = match replaces {
            Some(etag) => PutMode::Update(UpdateVersion { e_tag: Some(etag.into()), version: None }),
            None => PutMode::Create,
        };
        let options = PutOptions { mode, attributes: attributes(&Sort::Json), ..PutOptions::default() };
        let path = Path::from(format!("{folder}{MANIFEST}"));
        match self.manifests.put_opts(&path, bytes.into(), options).await {
            Ok(done) => match done.e_tag {
                Some(etag) => Write::Won { etag },
                None => Write::NoAnswer("the bucket gave no tag".into()),
            },
            Err(Error::Precondition { .. } | Error::AlreadyExists { .. }) => Write::Lost,
            Err(error) => Write::NoAnswer(error.to_string()),
        }
    }

    pub async fn get(&self, folder: &str, key: &str) -> Result<Option<object_store::GetResult>, Error> {
        match self.files.get(&Path::from(format!("{folder}{key}"))).await {
            Ok(found) => Ok(Some(found)),
            Err(Error::NotFound { .. }) => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub async fn put(&self, folder: &str, key: &str, bytes: Bytes, sort: Sort) -> Result<(), Error> {
        let options = PutOptions { attributes: attributes(&sort), ..PutOptions::default() };
        let payload = PutPayload::from_bytes(bytes);
        self.files.put_opts(&Path::from(format!("{folder}{key}")), payload, options).await.map(|_| ())
    }

    /// Whether it was written. No if there was one already.
    pub async fn create(&self, folder: &str, key: &str, bytes: Bytes, sort: Sort) -> Result<bool, Error> {
        let options = PutOptions { mode: PutMode::Create, attributes: attributes(&sort), ..PutOptions::default() };
        let payload = PutPayload::from_bytes(bytes);
        match self.files.put_opts(&Path::from(format!("{folder}{key}")), payload, options).await {
            Ok(_) => Ok(true),
            Err(Error::AlreadyExists { .. } | Error::Precondition { .. }) => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub async fn list(&self, folder: &str, below: &str) -> Result<Vec<Stored>, Error> {
        self.files
            .list(Some(&Path::from(format!("{folder}{below}"))))
            .map_ok(|found| Stored {
                key: found.location.as_ref().strip_prefix(folder).unwrap_or_default().into(),
                bytes: found.size,
                modified_ms: u64::try_from(found.last_modified.timestamp_millis()).unwrap_or(u64::MAX),
            })
            .try_collect()
            .await
    }

    pub async fn delete(&self, folder: &str, key: &str) -> Result<(), Error> {
        match self.files.delete(&Path::from(format!("{folder}{key}"))).await {
            Err(Error::NotFound { .. }) => Ok(()),
            other => other,
        }
    }
}

fn attributes(sort: &Sort) -> Attributes {
    let kind = match sort {
        Sort::Plain => "application/octet-stream",
        Sort::Json => "application/json",
        Sort::Preview => "image/webp",
    };
    let mut attributes = Attributes::from_iter([(Attribute::ContentType, kind)]);
    if matches!(sort, Sort::Preview) {
        attributes.insert(Attribute::CacheControl, "private, no-store".into());
    }
    attributes
}
