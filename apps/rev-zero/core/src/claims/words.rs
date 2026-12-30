//! What came of claims, in words: for the person who reads what the assistant did, and for the assistant.
//!
//! The name of a claim is the assistant's, so it proves nothing. Beside it always stands what was looked at, by its place and
//! its size.
//!
//! Nothing here decides: what several answers come to together is proved in `outcome.rs`, and this puts it into words.

use super::outcome::{ClaimsOutcome, Verdict, outcome};
use super::{CheckedClaim, ClaimAnswer, ClaimKind, ClaimRegion, ExactClaim};
use crate::adjust::plain_name;
use crate::names::written_number;

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ClaimsTold {
    pub outcome: ClaimsOutcome,
    /// What was done, as one step of the work.
    pub title: String,
    pub person: String,
    pub agent: String,
}

/// The longest name of a claim that is shown.
const LONGEST_NAME: usize = 120;

#[uniffi::export]
pub fn claims_told(checked: Vec<CheckedClaim>) -> ClaimsTold {
    let verdicts: Vec<Verdict> = checked.iter().map(|one| verdict(&one.answer)).collect();
    let outcome = outcome(&verdicts);
    let title = match (outcome, checked.len()) {
        (_, 0) => "Had nothing to prove".to_owned(),
        (ClaimsOutcome::AllProved, 1) => "Proved a claim about the model".to_owned(),
        (ClaimsOutcome::AllProved, count) => format!("Proved {count} claims about the model"),
        (ClaimsOutcome::SomeRefused, _) => "Found a claim that is not true".to_owned(),
        (ClaimsOutcome::SomeUndecided, _) => "Could not decide every claim".to_owned(),
    };
    let everywhere = checked.iter().any(|one| !one.sliders.is_empty());
    let reach = if everywhere { "For every position of the sliders. Sizes are given as they are now." } else { "With the sliders as they are now." };
    let person: Vec<String> = checked.iter().map(|one| told(one, false)).collect();
    let agent: Vec<String> = checked.iter().map(|one| told(one, true)).collect();
    ClaimsTold {
        outcome,
        title,
        person: format!("{}\n\n{reach}", person.join("\n\n")),
        agent: format!("{reach}\n{}\nOnly what is PROVED may be told as certain.", agent.join("\n")),
    }
}

fn verdict(answer: &ClaimAnswer) -> Verdict {
    match answer {
        ClaimAnswer::Kept => Verdict::Proved,
        ClaimAnswer::Broken { .. } => Verdict::Refused,
        ClaimAnswer::Open { .. } => Verdict::Undecided,
    }
}

fn told(one: &CheckedClaim, to_agent: bool) -> String {
    let name: String = one.claim.name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(LONGEST_NAME).collect();
    let word = match (verdict(&one.answer), to_agent) {
        (Verdict::Proved, false) => "Proved",
        (Verdict::Refused, false) => "Not true",
        (Verdict::Undecided, false) => "Not decided",
        (Verdict::Proved, true) => "PROVED",
        (Verdict::Refused, true) => "NOT TRUE",
        (Verdict::Undecided, true) => "NOT DECIDED",
    };
    let place = place(one);
    let claimed = match one.claim.kind {
        ClaimKind::Free => format!("there is no material in {place}"),
        ClaimKind::Solid => format!("there is nothing but material in {place}"),
        ClaimKind::Within => format!("the whole model is within {place}"),
        ClaimKind::Apart | ClaimKind::Weighs => place.clone(),
    };
    let rest = match &one.answer {
        ClaimAnswer::Kept => format!("{}{}.", claimed[..1].to_uppercase(), &claimed[1..]),
        ClaimAnswer::Broken { at, by, values } => {
            let at = point(at);
            let fault = match one.claim.kind {
                ClaimKind::Free => format!("there is material at {at}"),
                ClaimKind::Solid => format!("there is none at {at}"),
                ClaimKind::Within => format!("the model reaches {at}"),
                ClaimKind::Apart => match one.numbers.first().map(|gap| gap - by) {
                    Some(left) if left > 1e-4 => format!("there is only {} mm between them at {at}", written_number(left)),
                    _ => format!("they touch or run into each other at {at}"),
                },
                ClaimKind::Weighs => {
                    let end = usize::from(*by > 0.0);
                    one.numbers.get(end).map_or_else(|| "it has another".to_owned(), |limit| format!("it has {} mm³", written_number(limit + by)))
                }
            };
            let when = values.iter().map(|value| {
                let name = if to_agent { value.name.clone() } else { plain_name(&value.name) };
                format!("{name} is {}", value.literal)
            });
            let when: Vec<String> = when.collect();
            let when = if when.is_empty() { String::new() } else { format!(" when {}", listed(&when)) };
            let by = if to_agent && *by > 0.0 && !matches!(one.claim.kind, ClaimKind::Apart | ClaimKind::Weighs) { format!(" It is off by about {} mm there.", written_number(*by)) } else { String::new() };
            format!("It says that {claimed}. But {fault}{when}.{by}")
        }
        ClaimAnswer::Open { reason } => format!("It says that {claimed}. {}.", reason.trim_end_matches('.')),
    };
    let exact = one.exact.as_ref().map(|exact| format!(" {}", exactly(one, exact))).unwrap_or_default();
    format!("{word}: {name}{} {rest}{exact}", if name.ends_with(['.', '!', '?']) { "" } else { "." })
}

/// What is known of the exact shape. The answer before it is about the triangles, which are what is shown and printed.
fn exactly(one: &CheckedClaim, exact: &ExactClaim) -> String {
    match exact {
        ExactClaim::Within { by } => {
            // Never less than it is.
            let by = written_number((by * 1e4).ceil() / 1e4);
            if one.claim.kind == ClaimKind::Within {
                format!("Its exact shape reaches no more than {by} mm beyond that.")
            } else if matches!(one.answer, ClaimAnswer::Broken { .. }) {
                format!("That is only its triangles: for its exact shape the claim is proved, but for the outer {by} mm of that place.")
            } else {
                format!("The same is proved of its exact shape, but for the outer {by} mm of that place.")
            }
        }
        ExactClaim::Volume { least, most } => {
            let [least, most] = [((least * 1e3).floor() / 1e3), (most * 1e3).ceil() / 1e3].map(written_number);
            format!("Its exact shape has between {least} and {most} mm³.")
        }
        ExactClaim::Unknown { reason } => format!("Of its exact shape it is not known: {reason}."),
    }
}

fn listed(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [most @ .., last] => format!("{} and {last}", most.join(", ")),
    }
}

fn point(at: &[f64]) -> String {
    format!("({})", at.iter().map(|value| written_number(*value)).collect::<Vec<_>>().join(", "))
}

/// The region with its size. The numbers are those of now, and where one is not known, what was written.
fn place(one: &CheckedClaim) -> String {
    let region = &one.claim.region;
    let is_known = one.numbers.len() == region.count();
    let number = |place: usize| one.numbers.get(place).filter(|_| is_known).copied();
    let spot = |start: usize, written: &[String]| {
        let known: Option<Vec<f64>> = (start..start + 3).map(number).collect();
        known.map_or_else(|| format!("({})", written.join(", ")), |known| point(&known))
    };
    // Half of it is what is kept.
    let across = |place: usize, written: &String| {
        number(place).map_or_else(|| format!("“{written}”"), |half| format!("{} mm", written_number(half * 2.0)))
    };
    match region {
        ClaimRegion::Box { from, to } => format!("the box from {} to {}", spot(0, from), spot(3, to)),
        ClaimRegion::Rod { from, to, diameter } => {
            format!("the round bar {} across from {} to {}", across(6, diameter), spot(0, from), spot(3, to))
        }
        ClaimRegion::Tube { from, to, diameter, hole } => format!(
            "the ring from {} to {} across that goes from {} to {}",
            across(7, hole),
            across(6, diameter),
            spot(0, from),
            spot(3, to)
        ),
        ClaimRegion::Parts { one, other, gap } => {
            let gap = number(0).map_or_else(|| format!("“{gap}”"), written_number);
            format!("everywhere between {one} and {other} there is at least {gap} mm")
        }
        ClaimRegion::Volume { least, most } => {
            let [least, most] = [(0, least), (1, most)].map(|(place, written)| number(place).map_or_else(|| format!("“{written}”"), written_number));
            format!("the whole model has a volume between {least} and {most} mm³")
        }
        ClaimRegion::Ball { center, diameter } => format!("the ball {} across around {}", across(3, diameter), spot(0, center)),
    }
}
