//! HTTP: which requests exist, who may make them, and how their bodies are read.

use crate::contract::{GRANT_HEADER, Grant, Keys, Replays};
use crate::limits;
use crate::log;
use crate::members::Members;
use crate::refusal::Refusal;
use crate::service::Service;
use crate::spool::Spool;
use bytes::Bytes;
use flate2::write::MultiGzDecoder;
use futures_util::StreamExt;
use http_body_util::{BodyExt, Full, StreamBody, combinators::UnsyncBoxBody};
use hyper::body::{Frame, Incoming};
use hyper::header::{CACHE_CONTROL, CONNECTION, CONTENT_ENCODING, CONTENT_TYPE, ETAG, HeaderValue};
use hyper::{Method, Request, Response, StatusCode};
use std::convert::Infallible;
use std::io::Write;
use std::sync::{Arc, atomic::Ordering::Relaxed};
use std::time::{Duration, Instant};
use tokio_stream::wrappers::ReceiverStream;

pub type Body = UnsyncBoxBody<Bytes, Infallible>;
type Answer = Response<Body>;

/// What Git calls this server. tau-api writes the list of branches with it.
const AGENT: &str = concat!("tau-git/", env!("CARGO_PKG_VERSION"));

pub struct Server {
    pub service: Arc<Service>,
    pub keys: Arc<Keys>,
    pub replays: Replays,
    pub members: Members,
    /// This machine, on every answer, so that tau-api can send a project's next request to it again.
    pub member: Option<HeaderValue>,
    pub slow_body_bytes: u64,
    pub slow_body_window: Duration,
}

fn full(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into()).boxed_unsync()
}

fn answer(status: StatusCode, kind: &'static str, body: impl Into<Bytes>) -> Answer {
    let mut answer = Response::new(full(body));
    *answer.status_mut() = status;
    answer.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static(kind));
    answer
}

fn json(value: &serde_json::Value) -> Answer {
    answer(StatusCode::OK, "application/json", value.to_string())
}

/// Closes the connection: what is left of the request is not read.
fn turn_away(status: StatusCode) -> Answer {
    let mut answer = Response::new(full(Bytes::new()));
    *answer.status_mut() = status;
    answer.headers_mut().insert(CONNECTION, HeaderValue::from_static("close"));
    answer
}

fn refused(refusal: &Refusal) -> Answer {
    let mut body = serde_json::json!({ "code": refusal.code, "message": refusal.message });
    if let Some(seconds) = refusal.retry_after {
        body["retryAfterSeconds"] = seconds.into();
    }
    let status = StatusCode::from_u16(refusal.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let mut answer = answer(status, "application/json", body.to_string());
    answer.headers_mut().insert("tau-storage-outcome", HeaderValue::from_static("refused"));
    answer
}

/// `<length>\n<receipt>`, before Git's own bytes.
fn framed(receipt: Option<String>) -> Bytes {
    let receipt = receipt.unwrap_or_default();
    format!("{}\n{receipt}", receipt.len()).into()
}

fn git_answer(kind: &'static str, body: Body) -> Answer {
    let mut answer = answer(StatusCode::OK, kind, Bytes::new());
    *answer.body_mut() = body;
    answer.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    answer.headers_mut().insert("tau-storage-framing", HeaderValue::from_static("receipt-prefixed"));
    answer
}

/// The operation of `/v1/storage/<project>/<operation>`, as a word that numbers may be counted under.
fn operation(path: &str) -> Option<(&str, &'static str)> {
    let (project, name) = path.strip_prefix("/v1/storage/")?.split_once('/')?;
    let known = [
        "git-upload-pack",
        "git-receive-pack",
        "remove-ref",
        "derive",
        "git-read",
        "tombstone",
        "preview",
        "version",
        "version-name",
        "settle",
        "artifact-publish",
        "artifact-share",
        "artifact-remove",
        "artifact-list",
        "artifact-open",
        "artifact-file",
        "artifact-visit",
        "artifact-visit-file",
    ];
    Some((project, known.into_iter().find(|known| *known == name)?))
}

impl Server {
    pub async fn handle(self: Arc<Self>, request: Request<Incoming>) -> Result<Answer, Infallible> {
        let path = request.uri().path().to_owned();
        let mut answer = match (request.method(), path.as_str()) {
            (&Method::GET, "/health/live") => answer(StatusCode::OK, "text/plain", "ok"),
            // First, so that the proxy sends no more requests here while the ones in work are finished.
            (&Method::GET, "/health/ready") if self.service.is_stopping.load(Relaxed) => {
                answer(StatusCode::SERVICE_UNAVAILABLE, "text/plain", "stopping")
            }
            (&Method::GET, "/health/ready") => answer(StatusCode::OK, "text/plain", "ok"),
            (&Method::GET, "/v1/members") => json(&serde_json::json!({ "members": self.members.get().await })),
            (&Method::GET, "/v1/dialect") => {
                json(&serde_json::json!({ "agent": AGENT, "capabilitiesWhenEmpty": true }))
            }
            _ => match operation(&path) {
                Some((project, operation)) => self.serve(request, &path, project, operation).await,
                None => turn_away(StatusCode::NOT_FOUND),
            },
        };
        if let Some(member) = &self.member {
            answer.headers_mut().insert("tau-storage-member", member.clone());
        }
        Ok(answer)
    }

    async fn serve(&self, request: Request<Incoming>, path: &str, project: &str, operation: &'static str) -> Answer {
        let begun = Instant::now();
        let metrics = &self.service.repositories.metrics;
        let token = request.headers().get(GRANT_HEADER).and_then(|token| token.to_str().ok());
        let opened = self.keys.open_grant(token, request.method().as_str(), path, &self.replays);
        // A grant for one project is no grant for another.
        let opened = opened.and_then(|grant| if grant.project == project { Ok(grant) } else { Err("path") });
        let grant = match opened {
            Ok(grant) => grant,
            Err(reason) => {
                metrics.grants_rejected.with_label_values(&[reason]).inc();
                log::warn(
                    "A storage grant was refused before its body was read",
                    &[("reason", reason.into()), ("operation", operation.into())],
                );
                return turn_away(StatusCode::UNAUTHORIZED);
            }
        };
        let name = grant.project.clone();
        let result = self.perform(request, grant, operation).await;
        let outcome = if result.is_ok() { "ok" } else { "refused" };
        metrics.request_seconds.with_label_values(&[operation, outcome]).observe(begun.elapsed().as_secs_f64());
        result.unwrap_or_else(|refusal| {
            // A lost race or a restart is no failure: the client comes again.
            if refusal.status == 500 || refusal.cause.is_some() {
                let facts = [
                    ("operation", operation.into()),
                    ("projectId", name.into()),
                    ("code", refusal.code.into()),
                    ("cause", refusal.cause.clone().into()),
                ];
                log::error("A storage request failed", &facts);
            }
            refused(&refusal)
        })
    }

    async fn perform(
        &self,
        request: Request<Incoming>,
        grant: Grant,
        operation: &'static str,
    ) -> Result<Answer, Refusal> {
        let service = &self.service;
        service.check_route(&grant)?;
        match operation {
            "git-upload-pack" => {
                let read = self.read(request, limits::NEGOTIATION_BYTES, operation);
                let ((body, is_over), open) = tokio::try_join!(read, service.open_to_read(&grant))?;
                if is_over {
                    return Err(Refusal::new(413, "GIT_READ_REFUSED", "The request body is too large."));
                }
                let done = service.fetch(&grant, body, open).await?;
                let start = futures_util::stream::iter([framed(done.receipt), done.head]);
                let kind = "application/x-git-upload-pack-result";
                let parts = match done.pack {
                    Some(pack) => start.chain(ReceiverStream::new(pack)).left_stream(),
                    None => start.right_stream(),
                };
                let parts = parts.filter(|part| std::future::ready(!part.is_empty())).map(|part| Ok(Frame::data(part)));
                Ok(git_answer(kind, StreamBody::new(parts).boxed_unsync()))
            }
            "git-receive-pack" => {
                let most = grant.remaining_bytes.min(limits::REPOSITORY_BYTES) + limits::OVERRUN_BYTES;
                let read = self.read(request, most, operation);
                let ((body, is_over), open) = tokio::try_join!(read, service.open_held(&grant))?;
                let length = body.len();
                service.repositories.metrics.pack_bytes.with_label_values(&["push"]).observe(length as f64);
                let done = service.push(grant, body, is_over, open).await?;
                let whole = [framed(done.receipt), done.report].concat();
                let mut answer = git_answer("application/x-git-receive-pack-result", full(whole));
                let headers = answer.headers_mut();
                headers.insert("tau-storage-body-bytes", HeaderValue::from(length));
                headers.insert("tau-storage-history-before", HeaderValue::from(u16::from(done.had_history)));
                Ok(answer)
            }
            "git-read" => {
                let (body, is_over) = self.read(request, limits::READ_BODY_BYTES, operation).await?;
                if is_over {
                    return Err(Refusal::new(413, "GIT_READ_REFUSED", "The request body is too large."));
                }
                Ok(answer(StatusCode::OK, "application/octet-stream", service.read(&grant, &body).await?))
            }
            "preview" => {
                let (body, is_over) = self.read(request, limits::PREVIEW_BYTES, operation).await?;
                if is_over {
                    return Err(Refusal::new(413, "GIT_READ_REFUSED", "The request body is too large."));
                }
                Ok(json(&service.preview(&grant, body).await?))
            }
            "version" | "version-name" => {
                let (body, is_over) = self.read(request, limits::QUESTION_BYTES, operation).await?;
                if is_over {
                    return Err(Refusal::new(413, "GIT_READ_REFUSED", "The request body is too large."));
                }
                if operation == "version" {
                    return Ok(answer(StatusCode::OK, "application/gzip", service.version(&grant, &body).await?));
                }
                Ok(json(&service.version_name(&grant, &body).await?))
            }
            _ if operation.starts_with("artifact-") => {
                let (body, is_over) = self.read(request, limits::QUESTION_BYTES, operation).await?;
                if is_over {
                    return Err(Refusal::new(413, "GIT_READ_REFUSED", "The request body is too large."));
                }
                // The signed path says whether it is a member who asks or somebody with a link.
                let is_member = !operation.starts_with("artifact-visit");
                match operation {
                    "artifact-publish" => Ok(json(&service.publish_artifact(grant, &body).await?)),
                    "artifact-share" => Ok(json(&service.share_artifact(grant, &body).await?)),
                    "artifact-remove" => Ok(json(&service.remove_artifact(grant, &body).await?)),
                    "artifact-list" => Ok(json(&service.artifacts(&grant).await?)),
                    "artifact-open" | "artifact-visit" => {
                        Ok(json(&service.open_artifact(&grant, &body, is_member).await?))
                    }
                    _ => {
                        let file = service.artifact_file(&grant, &body, is_member).await?;
                        let mut answer = answer(StatusCode::OK, file.kind, file.bytes);
                        let tag = HeaderValue::from_str(&format!("\"{}\"", file.id)).map_err(Refusal::failed)?;
                        answer.headers_mut().insert(ETAG, tag);
                        Ok(answer)
                    }
                }
            }
            "remove-ref" => Ok(json(&service.remove_ref(grant).await?)),
            "settle" => Ok(json(&service.settle(grant).await?)),
            "tombstone" => Ok(json(&service.tombstone(grant).await?)),
            _ => {
                let open = service.open(&grant).await?;
                let receipt = service.repair(&grant, &open).await;
                Ok(json(&receipt.map_or_else(|| serde_json::json!({}), |text| serde_json::json!({ "receipt": text }))))
            }
        }
    }

    /// Reads a body to its end, unpacked if it was compressed. Says whether there was more than `limit`; the rest is
    /// read and dropped, so that the client gets to read the answer.
    async fn read(
        &self,
        request: Request<Incoming>,
        limit: u64,
        operation: &'static str,
    ) -> Result<(Bytes, bool), Refusal> {
        enum Sink {
            Plain(Spool),
            Zipped(Box<MultiGzDecoder<Spool>>),
        }
        let is_zipped = request.headers().get(CONTENT_ENCODING).is_some_and(|coding| coding == "gzip");
        let mut sink = match is_zipped {
            true => Sink::Zipped(Box::new(MultiGzDecoder::new(Spool::new(limit)))),
            false => Sink::Plain(Spool::new(limit)),
        };
        let mut body = request.into_body();
        let mut window = Instant::now();
        let (mut moved, mut total) = (0, 0u64);
        loop {
            let left = self.slow_body_window.saturating_sub(window.elapsed());
            if left.is_zero() {
                if moved < self.slow_body_bytes {
                    let word = if operation == "git-receive-pack" { "receive_pack" } else { "upload_pack" };
                    self.service.repositories.metrics.slow_bodies.with_label_values(&[word]).inc();
                    return Err(Refusal::too_slow());
                }
                (window, moved) = (Instant::now(), 0);
                continue;
            }
            let Ok(next) = tokio::time::timeout(left, body.frame()).await else { continue };
            let Some(frame) = next else { break };
            let frame =
                frame.map_err(|_| Refusal::new(400, "GIT_REQUEST_INCOMPLETE", "The request body ended early."))?;
            let Ok(data) = frame.into_data() else { continue };
            moved += data.len() as u64;
            total += data.len() as u64;
            match &mut sink {
                Sink::Plain(spool) => spool.write_all(&data)?,
                Sink::Zipped(spool) if spool.get_ref().is_over() => {}
                Sink::Zipped(spool) => spool
                    .write_all(&data)
                    .map_err(|_| Refusal::new(400, "GIT_REQUEST_INCOMPLETE", "The request body is not gzip."))?,
            }
            if total > limits::REPOSITORY_BYTES * 2 {
                return Err(Refusal::new(413, "GIT_READ_REFUSED", "The request body is too large."));
            }
        }
        let spool = match sink {
            Sink::Plain(spool) => spool,
            Sink::Zipped(spool) if spool.get_ref().is_over() => return Ok((Bytes::new(), true)),
            Sink::Zipped(spool) => spool
                .finish()
                .map_err(|_| Refusal::new(400, "GIT_REQUEST_INCOMPLETE", "The request body ended early."))?,
        };
        let is_over = spool.is_over();
        Ok((spool.finish()?, is_over))
    }
}
