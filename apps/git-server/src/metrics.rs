//! Numbers about the service, under the names that `libs/telemetry/src/registry.ts` gives them. The same alerts watch
//! both servers.

use prometheus::{
    HistogramOpts, HistogramVec, IntCounter, IntCounterVec, IntGauge, Opts, Registry, TextEncoder, core::Collector,
};

pub struct Metrics {
    registry: Registry,
    pub grants_rejected: IntCounterVec,
    pub slow_bodies: IntCounterVec,
    pub cache_lookups: IntCounterVec,
    pub cache_bytes: IntGauge,
    pub commit_attempts: IntCounterVec,
    pub commit_seconds: HistogramVec,
    pub repository_bytes: HistogramVec,
    pub pack_bytes: HistogramVec,
    pub conflicts: IntCounter,
    pub sweeps: IntCounterVec,
    /// Not one of the older server's: from the first byte of a request to the last of its answer.
    pub request_seconds: HistogramVec,
}

const SECONDS: [f64; 17] =
    [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 7.5, 10.0, 30.0];
const FAST_SECONDS: [f64; 14] = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 60.0];

fn byte_buckets(first: f64, factor: f64, count: usize) -> Vec<f64> {
    std::iter::successors(Some(first), |last| Some(last * factor)).take(count).collect()
}

impl Metrics {
    pub fn new() -> Result<Self, prometheus::Error> {
        let registry = Registry::new();
        fn add<T: Collector + Clone + 'static>(registry: &Registry, metric: T) -> Result<T, prometheus::Error> {
            registry.register(Box::new(metric.clone()))?;
            Ok(metric)
        }
        let counter = |name: &str, help: &str, labels: &[&str]| {
            add(&registry, IntCounterVec::new(Opts::new(name, help), labels)?)
        };
        let histogram = |name: &str, help: &str, labels: &[&str], buckets: Vec<f64>| {
            add(&registry, HistogramVec::new(HistogramOpts::new(name, help).buckets(buckets), labels)?)
        };
        Ok(Self {
            grants_rejected: counter("tau_git_grants_rejected_total", "Grants refused, by reason", &["reason"])?,
            slow_bodies: counter(
                "tau_git_slow_body_aborts_total",
                "Requests given up because their body came too slowly",
                &["tau_git_operation"],
            )?,
            cache_lookups: counter("tau_git_cache_lookups_total", "Packs looked for on this machine", &["result"])?,
            cache_bytes: add(&registry, IntGauge::new("tau_git_cache_bytes", "Packs held on this machine, in bytes")?)?,
            commit_attempts: counter(
                "tau_git_commit_attempts_total",
                "Attempts to write a manifest",
                &["outcome", "tau_git_commit_kind"],
            )?,
            commit_seconds: histogram(
                "tau_git_commit_duration_seconds",
                "From deciding on a change to its manifest",
                &["tau_git_commit_phase", "tau_git_commit_kind"],
                SECONDS.to_vec(),
            )?,
            repository_bytes: histogram(
                "tau_git_repository_size_bytes",
                "All listed packs of a repository after a change",
                &[],
                byte_buckets(65_536.0, 2.0, 15),
            )?,
            pack_bytes: histogram(
                "tau_sync_pack_bytes",
                "Size of a push",
                &["tau_sync_operation"],
                byte_buckets(1024.0, 4.0, 11),
            )?,
            conflicts: add(
                &registry,
                IntCounter::new("tau_sync_manifest_conflicts_total", "Changes that found another one in their place")?,
            )?,
            sweeps: counter("tau_sync_sweeps_total", "Sweeps of files that nothing lists", &["outcome"])?,
            request_seconds: histogram(
                "tau_git_request_duration_seconds",
                "From a request's first byte to its answer's last",
                &["operation", "outcome"],
                FAST_SECONDS.to_vec(),
            )?,
            registry,
        })
    }

    pub fn text(&self) -> String {
        TextEncoder::new().encode_to_string(&self.registry.gather()).unwrap_or_default()
    }
}
