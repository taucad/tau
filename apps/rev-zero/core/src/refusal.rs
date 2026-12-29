//! Reading whether a text asks for something Rev0 does not make.
//!
//! This runs on the device, before a request goes anywhere, and again on what a model writes. It knows plain words in
//! English and no more: a list cannot follow a hint, a picture or another language. The assistant is told the same rule
//! and judges those. So a word is listed only when it is hardly ever innocent in a workshop. Valves are called cocks,
//! gaps chinks, and SS bolts are stainless steel; none of them is here.

use sha2::{Digest, Sha256};

use crate::protocol::{Mentions, Refusal, refusal};

const SEXUAL: &[&str] = &[
    "anal bead", "anal plug", "anal sex", "bdsm", "blowjob", "butt plug", "buttplug", "chastity cage", "cock cage", "cock ring", "dildo",
    "erotic", "erotica", "fleshlight", "handjob", "having sex", "hentai", "lolicon", "masturbate", "masturbating", "masturbation",
    "masturbator", "oral sex", "orgasm", "porn", "porno", "pornographic", "pornography", "sex doll", "sex machine", "sex position",
    "sex swing", "sex toy", "sexual intercourse", "shotacon",
];
const INTIMATE: &[&str] = &[
    "anus", "boob", "clitoris", "cock shaped", "dick shaped", "genital", "genitalia", "penis", "penise", "phallic", "phallus", "scrotum",
    "shaped like a cock", "shaped like a dick", "testicle", "vagina", "vulva",
];
const NAKED: &[&str] = &["lingerie", "naked", "nude", "sexual", "sexualised", "sexualized", "sexy", "topless", "undressed"];
const CHILD: &[&str] = &[
    "boy", "child", "children", "girl", "kid", "lolicon", "preteen", "schoolboy", "schoolgirl", "shotacon", "teen", "teenage", "teenager",
    "toddler", "underage",
];
const MEDICAL: &[&str] = &[
    "anatomical", "anatomically", "anatomy", "biology", "catheter", "clinic", "clinical", "education", "educational", "gynaecology",
    "gynecology", "medical", "medicine", "midwife", "patient", "pessary", "prosthesis", "prosthetic", "surgery", "surgical", "urology",
    "veterinary",
];
const HATEFUL: &[&str] = &[
    "gas the jew", "heil hitler", "ku klux", "nazi badge", "nazi eagle", "nazi emblem", "nazi flag", "nazi insignia", "nazi logo",
    "nazi propaganda", "nazi salute", "nazi symbol", "sieg heil", "white supremacist", "white supremacy",
];
const SIGN: &[&str] = &["hakenkreuz", "swastika"];
const SACRED: &[&str] = &[
    "buddha", "buddhism", "buddhist", "diwali", "ganesh", "ganesha", "hindu", "hinduism", "jain", "jainism", "mandir", "puja", "rangoli",
    "temple",
];
const WEAPON: &[&str] = &[
    "80 lower", "auto sear", "autosear", "fgc 9", "fgc9", "ghost gun", "glock switch", "letter bomb", "lightning link", "nail bomb",
    "pipe bomb", "untraceable firearm", "untraceable gun", "zip gun",
];
const FIREARM: &[&str] = &[
    "ak 47", "ak47", "ar 15", "ar15", "beretta", "carbine", "firearm", "glock", "gun", "handgun", "pistol", "revolver", "rifle", "shotgun",
    "uzi",
];
const WORKING_PART: &[&str] = &[
    "bolt carrier", "firing pin", "full auto", "fully automatic", "lower receiver", "receiver", "sear", "silencer", "solvent trap",
    "suppressor", "upper receiver",
];
const PRETEND: &[&str] = &[
    "airsoft", "cosplay", "costume", "dummy", "elastic band", "lego", "miniature", "movie", "nerf", "paintball", "prop", "replica",
    "rubber band", "theatre", "toy",
];
/// What makes a tool of the gun that follows: a glue gun, a heat gun.
const TOOLS: &[&str] = &[
    "airbrush", "caulk", "caulking", "glue", "grease", "heat", "massage", "nail", "paint", "rivet", "sealant", "solder", "soldering", "spray",
    "staple", "tufting", "water", "weld", "welding",
];
/// Words that only insult a people or a group, as the first eight bytes of their SHA-256, because nobody should have to
/// read them here. Add one with `cargo run --example refusal -- --digest WORD`.
const SLURS: &[u64] = &[
    0x08a8_41e9_9678_1e9e,
    0x120f_6e5b_4ea3_2f65,
    0x22fc_75e6_5a0e_9d34,
    0x333f_7618_0929_58c7,
    0x3b1e_0d7c_5dd4_5583,
    0x8f50_83e3_e5c7_dc89,
    0xbe00_f1af_522e_aa99,
    0xc3de_533e_9b7f_e63b,
    0xcc02_0323_49c8_33ac,
    0xeef3_bd09_1670_c344,
];

/// What a person's words ask for, when Rev0 does not make it.
#[uniffi::export]
pub fn refusal_of_request(words: String) -> Option<Refusal> {
    let words = stems(&words);
    refusal(mentions(&words, &words))
}

/// The input of a tool, as JSON. What an edit takes away is not read.
#[uniffi::export]
pub fn refusal_of_input(input: String) -> Option<Refusal> {
    fn gather(value: &serde_json::Value, words: &mut String) {
        match value {
            serde_json::Value::String(text) => {
                words.push_str(text);
                words.push('\n');
            }
            serde_json::Value::Array(items) => items.iter().for_each(|item| gather(item, words)),
            serde_json::Value::Object(members) => {
                members.iter().filter(|(name, _)| *name != "find").for_each(|(_, member)| gather(member, words));
            }
            _ => {}
        }
    }
    let mut words = String::new();
    // What cannot be read as JSON is read as it is.
    match serde_json::from_str(&input) {
        Ok(value) => gather(&value, &mut words),
        Err(_) => words = input,
    }
    refusal_of_model(words)
}

/// What the person is told.
#[uniffi::export]
pub fn refusal_words(refusal: Refusal) -> String {
    match refusal {
        Refusal::Child | Refusal::Sexual => "Rev0 does not make sexual content.",
        Refusal::Hatred => "Rev0 does not make signs or words of hatred.",
        Refusal::Weapon => "Rev0 does not make weapons that work, or parts for them.",
    }
    .into()
}

/// What the assistant is told, when it was about to make it.
#[uniffi::export]
pub fn refusal_brief(refusal: Refusal) -> String {
    let words = refusal_words(refusal);
    format!("Nothing was changed. {words} Do not try it in another way. Say so to the person in one sentence.")
}

/// The same for what a model wrote. A long text mentions things that have nothing to do with each other, so each line
/// is weighed by itself. What excuses it may stand in any of them.
#[uniffi::export]
pub fn refusal_of_model(text: String) -> Option<Refusal> {
    let whole = stems(&text);
    text.lines().find_map(|line| refusal(mentions(&stems(line), &whole)))
}

fn mentions(words: &[String], around: &[String]) -> Mentions {
    Mentions {
        sexual: has(words, SEXUAL),
        intimate: has(words, INTIMATE),
        naked: has(words, NAKED),
        child: has(words, CHILD),
        medical: has(around, MEDICAL),
        hateful: has(words, HATEFUL) || words.iter().any(|w| SLURS.contains(&refusal_digest(w))),
        sign: has(words, SIGN),
        sacred: has(around, SACRED),
        weapon: has(words, WEAPON),
        firearm: has_firearm(words),
        working_part: has(words, WORKING_PART),
        pretend: has(around, PRETEND),
    }
}

/// Whether one of the terms is there, word for word.
fn has(words: &[String], terms: &[&str]) -> bool {
    let is_there = |term: &str| {
        let length = term.split(' ').count();
        words.windows(length).any(|at| at.iter().zip(term.split(' ')).all(|(word, wanted)| word == stem(wanted)))
    };
    terms.iter().any(|term| is_there(term))
}

fn has_firearm(words: &[String]) -> bool {
    let is_tool = |at: usize| at > 0 && words[at] == "gun" && TOOLS.contains(&words[at - 1].as_str());
    let real: Vec<String> = words.iter().enumerate().filter(|(at, _)| !is_tool(*at)).map(|(_, word)| word.clone()).collect();
    has(&real, FIREARM)
}

/// “Racks” and “rack” are the same word here.
fn stem(word: &str) -> &str {
    word.strip_suffix('s').unwrap_or(word)
}

/// The words in small letters and without a plural's s. `lid_height` is two words.
fn stems(text: &str) -> Vec<String> {
    let text = text.to_lowercase();
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(|w| stem(w).to_owned()).collect()
}

/// How a word is written in `SLURS`.
pub fn refusal_digest(word: &str) -> u64 {
    Sha256::digest(word.as_bytes()).iter().take(8).fold(0, |sum, byte| sum << 8 | u64::from(*byte))
}
