//! Tau's Git server. Keeps each project's history in a bucket and speaks Git's protocol to tau-api, which has decided
//! who may do what. Holds nothing of its own that it could not lose.

mod artifact;
mod clock;
mod commit;
mod config;
mod contract;
mod derive;
mod fetch;
mod filing;
mod graph;
mod limits;
mod log;
mod manifest;
mod members;
mod metrics;
mod push;
mod read;
mod receipts;
mod refusal;
mod repack;
mod repository;
mod server;
mod service;
mod spool;
mod storage;
mod tidy;
mod version;
mod wire;

use crate::config::Config;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::server::graceful::GracefulShutdown;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, atomic::Ordering::Relaxed};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};
use tokio_util::task::TaskTracker;

#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// How long requests in work may take once the server is told to stop. The platform waits a little longer.
const DRAIN: Duration = Duration::from_secs(100);
/// Longer than tau-api keeps an idle connection, so that it is never the server that closes one under a new request.
const KEEP_ALIVE: Duration = Duration::from_secs(65);

fn main() -> std::process::ExitCode {
    let run = || {
        let config = Config::read()?;
        let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build();
        runtime.map_err(|error| error.to_string())?.block_on(run(config))
    };
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(cause) => {
            log::error("The server cannot run", &[("cause", cause.into())]);
            std::process::ExitCode::FAILURE
        }
    }
}

/// Bytes of the disk under the temporary folder, where large packs are held.
fn disk_bytes() -> u64 {
    rustix::fs::statvfs(std::env::temp_dir()).map_or(4 << 30, |disk| disk.f_blocks * disk.f_frsize)
}

/// A quarter of this machine's memory. The rest is for requests in work and for the pages of large packs.
fn memory_bytes() -> u64 {
    let system = rustix::system::sysinfo();
    system.totalram as u64 * u64::from(system.mem_unit) / 4
}

async fn run(config: Config) -> Result<(), String> {
    let metrics = Arc::new(metrics::Metrics::new().map_err(|error| error.to_string())?);
    let disk_bytes = (disk_bytes() as f64 * config.cache_fraction) as u64;
    let storage = storage::Storage::new(&config.storage)?;
    let repositories =
        repository::Repositories::new(storage, metrics.clone(), TaskTracker::new(), memory_bytes(), disk_bytes);
    let keys = Arc::new(config.keys);
    let receipts = receipts::Receipts::new(keys.clone(), config.receipt_url)?;
    let service = Arc::new(service::Service::new(repositories, receipts, config.fetches_from_memory));
    let server = Arc::new(server::Server {
        service: service.clone(),
        keys,
        replays: contract::Replays::default(),
        members: members::Members::new(config.members_dns),
        member: config.member.and_then(|member| member.parse().ok()),
        slow_body_bytes: config.slow_body_bytes,
        slow_body_window: Duration::from_secs(config.slow_body_seconds),
    });

    let listen = |port| async move {
        // Fly reaches a machine over IPv6. The other one is for a machine that has none.
        let addresses = [SocketAddr::from((Ipv6Addr::UNSPECIFIED, port)), (Ipv4Addr::UNSPECIFIED, port).into()];
        TcpListener::bind(&addresses[..]).await.map_err(|error| format!("port {port}: {error}"))
    };
    let listener = listen(config.port).await?;
    tokio::spawn(serve_metrics(listen(config.metrics_port).await?, metrics));

    let stop = |kind| signal(kind).map_err(|error| error.to_string());
    let (mut term, mut interrupt) = (stop(SignalKind::terminate())?, stop(SignalKind::interrupt())?);
    let graceful = GracefulShutdown::new();
    log::info(
        "The server is ready",
        &[("port", config.port.into()), ("memoryBytes", memory_bytes().into()), ("diskBytes", disk_bytes.into())],
    );
    loop {
        let stream = tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => stream,
                Err(error) => {
                    // Out of file handles, most likely. Others finish and give theirs back.
                    log::warn("A connection was not accepted", &[("cause", error.to_string().into())]);
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                }
            },
            _ = term.recv() => break,
            _ = interrupt.recv() => break,
        };
        let _ = stream.set_nodelay(true);
        let server = server.clone();
        let connection = hyper::server::conn::http1::Builder::new()
            .timer(TokioTimer::new())
            .header_read_timeout(KEEP_ALIVE)
            .serve_connection(TokioIo::new(stream), service_fn(move |request| server.clone().handle(request)));
        let connection = graceful.watch(connection);
        tokio::spawn(async move {
            // A client that goes away is no event.
            let _ = connection.await;
        });
    }
    service.is_stopping.store(true, Relaxed);
    log::info("The server is stopping", &[]);
    drop(listener);
    let drained = tokio::time::timeout(DRAIN, async {
        graceful.shutdown().await;
        service.tasks.close();
        service.tasks.wait().await;
    });
    if drained.await.is_err() {
        // Nothing that was confirmed is lost: a change is confirmed only once the bucket has it.
        log::warn("Some requests were cut off", &[]);
    }
    Ok(())
}

async fn serve_metrics(listener: TcpListener, metrics: Arc<metrics::Metrics>) {
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        let metrics = metrics.clone();
        let answer = service_fn(move |_| {
            let text = metrics.text();
            async move {
                Ok::<_, std::convert::Infallible>(hyper::Response::new(http_body_util::Full::new(bytes::Bytes::from(
                    text,
                ))))
            }
        });
        tokio::spawn(hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), answer));
    }
}
