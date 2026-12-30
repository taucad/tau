//! Holds the way an agent changes a model, and asks it something, against what has to come of it.
//!
//! `cargo run --release --features replicad --example tried`

use rev_zero_core::{
    ProjectFile, SceneAgent, SceneAnswer, SceneChange, SceneHost, SceneRight, SceneTest, SceneValue,
};

type Error = Box<dyn std::error::Error>;

const MODEL: &str = "import { makeBaseBox } from 'replicad';
export const defaultParams = { width: 40, wall: 2 };
export default function main(p = defaultParams) {
  return makeBaseBox(p.width, 20, 10).shell(p.wall, (f) => f.inPlane('XY', 10));
}
";
const PLAIN: &str = "width = 40; // [10:80]\nmodule plate() cube([width, 20, 3]);\nplate();\n";

struct Desk {
    host: SceneHost,
    view: String,
    agent: SceneAgent,
    cameras: std::cell::Cell<u32>,
    folder: std::path::PathBuf,
}

impl Drop for Desk {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}

fn change(files: &[(&str, &str)]) -> SceneChange {
    let file = |(path, text): &(&str, &str)| ProjectFile { path: (*path).to_owned(), bytes: Some(text.as_bytes().to_vec()) };
    SceneChange { files: files.iter().map(file).collect(), start: None, values: Vec::new(), items: Vec::new() }
}

fn value(name: &str, literal: &str) -> SceneChange {
    SceneChange { values: vec![SceneValue { name: name.to_owned(), literal: Some(literal.to_owned()) }], ..change(&[]) }
}

impl Desk {
    fn new(start: &str, text: &str) -> Result<Self, Error> {
        static COUNT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let number = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let folder = std::env::temp_dir().join(format!("rev-zero-tried-{}-{number}", std::process::id()));
        let plain = SceneChange { start: Some(start.to_owned()), ..change(&[(start, text)]) };
        let host = SceneHost::open(folder.to_string_lossy().into_owned(), None, 256 << 20, "tried".to_owned(), vec![number as u8; 32], plain)?;
        let agent = host.admit("Assistant".to_owned())?;
        host.grant(agent.clone(), SceneRight::Write, None)?;
        let agent = SceneAgent { agent, request: host.new_request() };
        let view = host.page().view;
        Ok(Self { host, view, agent, cameras: 0.into(), folder })
    }

    fn version(&self) -> String {
        self.host.page_in(self.view.clone()).map(|page| page.version).unwrap_or_default()
    }

    fn camera(&self, laid: &SceneChange) -> Option<u32> {
        self.cameras.set(self.cameras.get() + 1);
        let name = self.cameras.get();
        if !self.host.open_camera(name, self.version(), laid.clone()) {
            return None;
        }
        while let Some(job) = self.host.next_job() {
            job.run();
            self.host.finish(job);
        }
        Some(name)
    }

    fn propose(&self, version: &str, change: &SceneChange, tested: SceneTest) -> Result<SceneAnswer, Error> {
        Ok(self.host.propose(Some(self.agent.clone()), self.view.clone(), version.to_owned(), Vec::new(), change.clone(), tested)?)
    }

    /// As the app does it.
    fn try_out(&self, change: &SceneChange) -> Result<SceneAnswer, Error> {
        let tested = SceneTest { after: self.camera(change), before: self.camera(&SceneChange { ..self::change(&[]) }) };
        self.propose(&self.version(), change, tested)
    }

    fn ask(&self, text: &str) -> Result<String, Error> {
        Ok(self.host.ask_at(self.version(), None, text.to_owned())?.ok_or("there is no such version")?)
    }
}

fn main() -> Result<(), Error> {
    let mut wrong = 0;
    let mut says = |what: &str, is_right: bool, got: String| {
        println!("{} {what}: {got}", if is_right { "ok   " } else { "WRONG" });
        wrong += u32::from(!is_right);
    };
    let landed = |answer: &SceneAnswer| matches!(answer, SceneAnswer::Landed { .. });
    let worse = |answer: &SceneAnswer| matches!(answer, SceneAnswer::Worse { .. });

    for (start, text, broken, fine, name) in [
        ("main.scad", PLAIN, "cube([width, 20, 3);", "cube([width, 30, 3]);", "OpenSCAD"),
        ("main.ts", MODEL, "import { makeBaseBox } from 'replicad';\nexport default () => { throw new Error(`v=${1 + 1}`); };", &MODEL.replace("20, 10", "30, 10"), "Replicad"),
    ] {
        let desk = Desk::new(start, text)?;
        let before = desk.version();
        let answer = desk.propose(&before, &change(&[(start, fine)]), SceneTest::default())?;
        says(&format!("{name}: a change that was not tried does not land"), answer == SceneAnswer::Untested && desk.version() == before, format!("{answer:?}"));
        let answer = desk.try_out(&change(&[(start, broken)]))?;
        says(&format!("{name}: one that does not build does not land"), worse(&answer) && desk.version() == before, format!("{answer:?}"));
        let empty = if start == "main.ts" { "export default () => [];" } else { "width = 40;" };
        let answer = desk.try_out(&change(&[(start, empty)]))?;
        says(&format!("{name}: nor one that leaves nothing solid"), worse(&answer) && desk.version() == before, format!("{answer:?}"));
        let good = change(&[(start, fine)]);
        let only = SceneTest { after: desk.camera(&good), before: None };
        let other = desk.propose(&before, &change(&[(start, broken)]), only)?;
        says(&format!("{name}: a test of one change says nothing of another"), other == SceneAnswer::Untested, format!("{other:?}"));
        // The person changes something while it was tried.
        let moved = desk.host.change(desk.view.clone(), value("width", "50"))?;
        let late = desk.propose(&before, &good, only)?;
        says(&format!("{name}: a test of an older version says nothing of the newest"), landed(&moved) && late == SceneAnswer::Untested, format!("{late:?}"));
        let answer = desk.try_out(&good)?;
        says(&format!("{name}: one that builds lands"), landed(&answer), format!("{answer:?}"));
        // The person may break it. Then an agent can work on it, also when it does not mend it at once.
        desk.host.change(desk.view.clone(), change(&[(start, broken)]))?;
        let again = desk.try_out(&change(&[(start, &format!("{broken} "))]))?;
        let mended = desk.try_out(&good)?;
        says(&format!("{name}: a model that was broken can be worked on"), landed(&again) && landed(&mended), format!("{again:?}, {mended:?}"));
    }

    let desk = Desk::new("main.ts", MODEL)?;
    desk.host.change(desk.view.clone(), value("width", "60"))?;
    let before = desk.version();
    for (question, answer) in [
        ("export default (values) => values.width / 3;", "20"),
        ("export default (values, model) => model();", r#"{"size":[60,20,10],"low":[-30,-10,0],"volume":"#),
        ("export default (values, model) => [2, 3].map((wall) => model({ wall }).faces.length);", "[11,11]"),
        ("import { defaultParams } from './main';\nconsole.log('wall', defaultParams.wall);\nexport default 'Ä';", "wall 2\n\"Ä\""),
        ("console.log('only this');", "only this"),
    ] {
        let got = desk.ask(question)?;
        says(&format!("asked {question:?}"), got.starts_with(answer), got);
    }
    for (question, reason) in [
        ("export default () => {\n  throw new Error('no such thing');\n};", "no such thing"),
        ("export default (values, model) => model({ wall: -500 }).nothing.here;", ""),
        ("export default () => { for (;;) {} };", ""),
    ] {
        let got = desk.ask(question).map_err(|error| error.to_string());
        says(&format!("asked {question:?}"), got.as_ref().is_err_and(|error| error.contains(reason)), format!("{got:?}"));
    }
    let long = desk.ask("export default Array.from({ length: 20000 }, (_, i) => i);")?;
    says("a long answer is cut", long.len() < 6_100 && long.ends_with("Ask for less.)"), format!("{} bytes", long.len()));
    let desk_two = Desk::new("main.scad", PLAIN)?;
    desk_two.host.change(desk_two.view.clone(), value("width", "60"))?;
    let got = desk_two.ask("echo(third = width / 3);\necho(width > 50);")?;
    says("OpenSCAD answers with the values set by hand", got.contains("third = 20") && got.contains("true"), got);
    let got = desk_two.ask("echo(1);\necho(").map_err(|error| error.to_string());
    says("OpenSCAD says where a question is wrong", got.as_ref().is_err_and(|error| error.contains('2')), format!("{got:?}"));
    says("no question changes the model", desk.version() == before, before);

    if wrong > 0 { Err(format!("{wrong} are not as they should be").into()) } else { Ok(()) }
}
