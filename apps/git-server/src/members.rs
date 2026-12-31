//! Which machines serve this app now. Fly answers that in a DNS record.

use hickory_resolver::TokioResolver;
use hickory_resolver::proto::rr::RData;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const FRESH: Duration = Duration::from_secs(10);

pub struct Members {
    name: Option<String>,
    resolver: Option<TokioResolver>,
    held: Mutex<(Option<Instant>, Vec<String>)>,
}

impl Members {
    pub fn new(name: Option<String>) -> Self {
        let resolver = name.as_ref().and_then(|_| TokioResolver::builder_tokio().ok()?.build().ok());
        Self { name, resolver, held: Mutex::default() }
    }

    /// The last good answer while the record cannot be read.
    pub async fn get(&self) -> Vec<String> {
        let held = crate::repository::lock(&self.held).clone();
        let (Some(name), Some(resolver)) = (&self.name, &self.resolver) else { return Vec::new() };
        if held.0.is_some_and(|at| at.elapsed() < FRESH) {
            return held.1;
        }
        let Ok(found) = resolver.txt_lookup(format!("{name}.")).await else { return held.1 };
        let text: Vec<String> = found
            .answers()
            .iter()
            .filter_map(|record| match &record.data {
                RData::TXT(text) => Some(text.txt_data.iter().map(|part| String::from_utf8_lossy(part)).collect()),
                _ => None,
            })
            .collect();
        let members = parse(&text.join(","));
        *crate::repository::lock(&self.held) = (Some(Instant::now()), members.clone());
        members
    }
}

/// `<machine> <region>,<machine> <region>`
fn parse(text: &str) -> Vec<String> {
    let is_machine =
        |id: &&str| (8..=32).contains(&id.len()) && id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    let mut ids: Vec<String> = text
        .split(',')
        .filter_map(|entry| entry.split_whitespace().next())
        .filter(is_machine)
        .map(Into::into)
        .collect();
    ids.sort_unstable();
    ids.dedup();
    ids
}
