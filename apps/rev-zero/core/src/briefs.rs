//! What an agent is told about who does what beside it.
//!
//! It is written from the topology itself, which also decides which tools each of them has. So the words and the tools
//! cannot say different things, also not in a team that is added later.
//!
//! Nothing here decides: whom an agent is told of, and as what, is in `protocol/briefs.rs`, and what each may do is in
//! `protocol/agents.rs`. This only puts it into words.

use crate::protocol::*;

const MEMORY: &str = "You can always read the project memory and write to it. Read what bears on your work before you begin, and save what others will need to know later.";
/// For one that starts threads. It has no tool that stops one (`offers`), and a title is not a name.
const THREADS: &str = "You cannot stop a thread. Write to it, change its model when the person asks for that, or resolve it when its work is no longer wanted. Two threads may have the same title: name a thread by its number.";
/// For a thread: the person's words in it always lead to work going on there (`words_meet`).
const GOES_ON: &str = "When the person writes to you, go on with the work here, whatever they write and whatever happened before. Never send them to another thread instead of answering.";
const READING: &str = "You can always read the project memory. Put what is worth keeping for later into your report, and the one that started you saves it.";

/// The roles every topology names, by their place in it, as a model is told of them.
const CALLED: [&str; 4] = ["the assistant the person talks with", "a thread", "a worker", "a helper"];

struct Team<'a>(&'a Topology);

impl Team<'_> {
    fn can(&self, role: u8, permission: Permission) -> bool {
        permits(role_uses(self.0, role), permission_bit(permission))
    }

    fn leads(&self, role: u8) -> bool {
        role_leads(self.0, role)
    }

    /// Whether it only finds things out.
    fn is_helper(&self, role: u8) -> bool {
        duty(self.leads(role), self.can(role, Permission::Change)) == Duty::Helps
    }

    fn starts(&self, role: u8) -> Vec<u8> {
        let starts = self.0.roles.get(usize::from(role)).map_or(0, |rule| rule.starts);
        (0..CALLED.len() as u8).filter(|other| starts >> other & 1 == 1).collect()
    }

    /// The coordinator, this one and everyone they can start, in the order of their layers.
    fn everyone(&self, role: u8) -> Vec<u8> {
        let starts = [0, 1, 2, 3].map(|role| self.0.roles.get(role).map_or(0, |rule| rule.starts));
        let told = told_of(&starts, role);
        (0..CALLED.len() as u8).filter(|role| told >> role & 1 == 1).collect()
    }

    fn is_thread(&self, role: u8) -> bool {
        role != 0 && self.0.roles.get(usize::from(role)).is_some_and(|rule| rule.durable)
    }

    /// What it is told about threads: one that starts them, and one that is one.
    fn threads(&self, role: u8) -> String {
        let starts = self.starts(role).iter().any(|other| self.is_thread(*other));
        let told = [(starts, THREADS), (self.is_thread(role), GOES_ON)];
        told.into_iter().filter(|(is_told, _)| *is_told).map(|(_, words)| format!(" {words}")).collect()
    }

    /// Which work is whose, for the one that reads this.
    fn end(&self, role: u8) -> String {
        let starts = self.starts(role);
        if self.leads(role) {
            let does = list(starts.iter().filter(|role| !self.is_helper(**role)).map(called), "or");
            return format!(
                "Every change to the model, however small, is work for {does}. Read, measure and look yourself when that answers \
                 the person or tells you whose work something is. Do not do it to check each report again."
            );
        }
        if self.is_helper(role) {
            return "You were asked to find something out. Answer that, and leave what follows from it to the one that started you.".into();
        }
        let help = if starts.iter().any(|role| self.is_helper(*role)) {
            " A helper is only for finding something out, when that would take long or can be done beside your own work. Never give it \
             a part of the work, and never wait for one to do what you can do now."
        } else {
            ""
        };
        format!("You are the one who does the work: use your tools, and leave nothing for the one that started you to do.{help}")
    }

    /// What it does, to follow its name. `is_reader` when it is the one that reads this.
    fn part(&self, role: u8, is_reader: bool) -> String {
        let deeds = [
            (Permission::Change, "change the model"),
            (Permission::Read, "read the model's text"),
            (Permission::Read, "measure it"),
            (Permission::Look, "look at it"),
        ];
        let does = list(deeds.into_iter().filter(|(needs, _)| self.can(role, *needs)).map(|(_, deed)| deed), "and");
        let starts = list(self.starts(role).iter().map(called), "or");
        // “hand”, “hands”: for the one that reads this, and for the others.
        let verb = |word: &str| if is_reader { word.to_owned() } else { format!("{word}s") };
        let start = if starts.is_empty() { format!("{} nobody", verb("start")) } else { format!("can start {starts}") };
        let (it, own, has, works) = if is_reader { ("You", "yourself", "have", "do") } else { ("It", "itself", "has", "does") };
        if self.leads(role) {
            return format!("{} the work out and {start}. {it} can {does}, and {has} no tool to change the model.", verb("hand"));
        }
        if self.is_helper(role) {
            let (find, report, change) = (verb("find"), verb("report"), verb("change"));
            return format!("{find} things out and {report}, {change} nothing and {start}. {it} can {does}.");
        }
        format!("{works} the work {own} and {start}. {it} can {does}.")
    }
}

fn called(role: &u8) -> &'static str {
    CALLED[usize::from(*role)]
}

fn list<'a>(words: impl Iterator<Item = &'a str>, last: &str) -> String {
    let words: Vec<&str> = words.collect();
    match words.split_last() {
        Some((end, before)) if !before.is_empty() => format!("{} {last} {end}", before.join(", ")),
        _ => words.concat(),
    }
}

/// For an agent of this role. A role that no topology names is told nothing.
#[uniffi::export]
pub fn role_brief(topology: &Topology, role: u8) -> String {
    if usize::from(role) >= CALLED.len() {
        return String::new();
    }
    let team = Team(topology);
    let everyone = team.everyone(role);
    if everyone.len() < 2 {
        return format!("You do all the work on the model here: you make, change, look at and check it yourself, with your own tools. {MEMORY}");
    }
    let lines = everyone.iter().map(|other| {
        let name = called(other);
        let name = if *other == role { format!("You, {name},") } else { format!("{}{}", name[..1].to_uppercase(), &name[1..]) };
        format!("- {name} {}", team.part(*other, *other == role))
    });
    let lines: Vec<String> = lines.collect();
    let memory = if team.is_helper(role) { READING } else { MEMORY };
    format!("Who does what in this project. The app holds everyone to it:\n{}\n{}{} {memory}", lines.join("\n"), team.end(role), team.threads(role))
}
