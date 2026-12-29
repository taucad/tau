//! What one project has used since it began, added up from Tau's record of each request, and who used it.
//!
//! Nothing here decides: what a line adds, and whose it is, is in `protocol/usage.rs`, and this reads the lines.

use std::collections::BTreeMap;
use std::sync::{Mutex, PoisonError};

use serde_json::Value;

use crate::books::atoms;
use crate::protocol::*;

/// How much of what the models read came from the cache. `None` when they read nothing.
#[uniffi::export]
pub fn cache_hit(tokens: TokenUse) -> Option<f64> {
    let all = tokens_total(TokenUse { output: 0, ..tokens });
    (all > 0).then(|| tokens.read as f64 / all as f64)
}

#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct ProjectUse {
    /// In atoms. `None` when Tau could not say, which is not the same as nothing.
    pub credits: Option<i64>,
    pub tokens: TokenUse,
    /// By the number an agent had when it asked.
    pub agents: Vec<AgentUse>,
    /// Of requests that do not say who asked: those from before Rev0 told Tau.
    pub untold: TokenUse,
    /// Requests that were charged and whose tokens Tau does not know.
    pub uncounted: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Record)]
pub struct AgentUse {
    pub agent: u32,
    pub tokens: TokenUse,
}

/// Adds up the pages of a project's record. The credits come with the first page, and the tokens are whole only after the
/// last one.
#[derive(uniffi::Object)]
pub struct UseReader {
    /// The project's name in Tau's books.
    label: String,
    read: Mutex<Read>,
}

#[derive(Default)]
struct Read {
    pages: u32,
    sum: ProjectUse,
    agents: BTreeMap<u32, TokenUse>,
}

#[uniffi::export]
impl UseReader {
    #[uniffi::constructor]
    pub fn new(label: String) -> Self {
        Self { label, read: Mutex::default() }
    }

    /// Gives what asks for the next page, or `None` after the last one.
    pub fn take(&self, page: &str) -> Option<String> {
        let page: Value = serde_json::from_str(page).unwrap_or(Value::Null);
        let mut read = self.read.lock().unwrap_or_else(PoisonError::into_inner);
        if read.pages == 0 {
            read.sum.credits = atoms(&page["totals"]["netUsedCreditAtoms"]);
        }
        read.pages += 1;
        for row in page["rows"]["items"].as_array().into_iter().flatten() {
            read.add(row, &self.label);
        }
        page["rows"]["nextCursor"].as_str().map(str::to_owned)
    }

    /// What is added up so far.
    pub fn sum(&self) -> ProjectUse {
        let read = self.read.lock().unwrap_or_else(PoisonError::into_inner);
        let agents = read.agents.iter().map(|(agent, tokens)| AgentUse { agent: *agent, tokens: *tokens });
        ProjectUse { agents: agents.collect(), ..read.sum.clone() }
    }
}

impl Read {
    fn add(&mut self, row: &Value, label: &str) {
        let Some(tokens) = row.get("tokens") else { return };
        let count = |kind: &str| tokens[kind].as_str().and_then(|count| count.parse::<u64>().ok());
        let counts = [count("uncachedInput"), count("output"), count("cacheWrite"), count("cacheRead")];
        let is_correction = row["kind"] != "base";
        let (used, is_unknown) = line_adds(is_correction, row["customerState"] == "settled", counts);
        self.sum.uncounted = self.sum.uncounted.saturating_add(is_unknown.into());
        self.sum.tokens = tokens_added(self.sum.tokens, used);
        let hint = row["activity"]["chatHint"].as_str().unwrap_or_default();
        let sum = match hint.strip_prefix(label).and_then(|rest| rest.strip_prefix('_')?.parse().ok()) {
            _ if is_correction => return,
            Some(agent) => self.agents.entry(agent).or_default(),
            None => &mut self.sum.untold,
        };
        *sum = tokens_added(*sum, used);
    }
}

/// An agent of the project, as far as its use needs it.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct UseMember {
    pub id: u32,
    pub title: String,
    pub starter: u32,
    /// The numbers it had before.
    pub former: Vec<u32>,
    pub is_helper: bool,
    pub is_thread: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, uniffi::Enum)]
pub enum UseWho {
    Main,
    Session { id: u32, title: String },
    /// Sessions that are gone, and those below the longest list.
    Others,
    /// From before Rev0 told Tau who asked.
    Untold,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct UseRow {
    pub who: UseWho,
    pub tokens: u64,
}

/// Who used the tokens of a project: a row for each session, for its main conversation and for what no session has.
#[derive(Clone, Debug, Default, PartialEq, Eq, uniffi::Record)]
pub struct UseBySession {
    /// The most used first, and what no session has last.
    pub rows: Vec<UseRow>,
    /// How many sessions there are, without helpers.
    pub count: u32,
    /// Whether some of them are threads, which decides what all are called.
    pub has_threads: bool,
}

/// `members` are those beside the assistant itself.
#[uniffi::export]
pub fn use_by_session(used: &ProjectUse, members: Vec<UseMember>) -> UseBySession {
    let known = |number: u32| {
        let place = members.iter().position(|member| member.id == number).or_else(|| members.iter().position(|member| member.former.contains(&number)))?;
        Some(Worker { place, starter: members[place].starter, is_helper: members[place].is_helper })
    };
    let mut sums: BTreeMap<u32, UseRow> = BTreeMap::new();
    let mut gone = 0_u64;
    for agent in &used.agents {
        let tokens = tokens_total(agent.tokens);
        let (id, who) = match whose(agent.agent, members.len(), known) {
            Whose::Main => (0, UseWho::Main),
            Whose::Session(place) => (members[place].id, UseWho::Session { id: members[place].id, title: members[place].title.clone() }),
            Whose::Gone => {
                gone = gone.saturating_add(tokens);
                continue;
            }
        };
        let row = sums.entry(id).or_insert(UseRow { who, tokens: 0 });
        row.tokens = row.tokens.saturating_add(tokens);
    }
    let mut rows: Vec<UseRow> = sums.into_values().collect();
    let name = |row: &UseRow| if let UseWho::Session { title, .. } = &row.who { title.clone() } else { String::new() };
    rows.sort_by(|one, other| other.tokens.cmp(&one.tokens).then_with(|| name(one).cmp(&name(other))));
    let (shown, others) = rows_and_rest(rows.len(), MOST_ROWS, gone, |rest: u64, place| rest.saturating_add(rows[place].tokens));
    rows.truncate(shown);
    let rest = [(UseWho::Others, others), (UseWho::Untold, tokens_total(used.untold))];
    rows.extend(rest.into_iter().filter(|(_, tokens)| *tokens > 0).map(|(who, tokens)| UseRow { who, tokens }));
    UseBySession {
        rows,
        count: members.iter().filter(|member| !member.is_helper).count() as u32,
        has_threads: members.iter().any(|member| member.is_thread),
    }
}
