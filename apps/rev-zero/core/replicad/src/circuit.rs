//! Runs circuits written in tscircuit's words, and gives back what they say.
//!
//! This is the script side alone, without OpenCascade and without C++: it calls JavaScriptCore's public C interface itself. A
//! script is stopped and counted as one of a model is (`cpp/kernel.cpp`), and sees as little. The answer is the tree that
//! `js/circuit/recorder.js` wrote down, with the place in the script of every word.

use std::cell::Cell;
use std::ffi::{CString, c_char, c_void};
use std::ptr;

use crate::{Asked, Error, Program};

const RECORDER: &str = include_str!("../js/circuit/recorder.js");
/// Checks between looks: one check is one turn of a loop or one call.
const CHECKS_EACH: f64 = 10_000.0;
/// Looks before a script is refused. Counted and not timed, so every device refuses the same ones. A circuit only writes words
/// down, so it gets a tenth of what a model gets.
const MOST_LOOKS: u32 = 2_000;
/// Lines that a script may print, and letters of each.
const MOST_LINES: usize = 200;
const MOST_LETTERS: usize = 2_000;

/// What a circuit's script says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recorded {
    /// The words as JSON: `{word, at, props, children}`, where `at` is the module, as its place in `modules`, and the line there.
    pub tree: String,
    /// What the script printed.
    pub printed: Vec<String>,
}

#[repr(C)]
struct Opaque([u8; 0]);
type Ctx = *const Opaque;
type Val = *const Opaque;
type Obj = *mut Opaque;
type Str = *mut Opaque;
type Callback = extern "C" fn(Ctx, Obj, Obj, usize, *const Val, *mut Val) -> Val;

unsafe extern "C" {
    fn JSGlobalContextCreate(class: *const c_void) -> Ctx;
    fn JSGlobalContextRelease(context: Ctx);
    fn JSContextGetGlobalObject(context: Ctx) -> Obj;
    fn JSStringCreateWithUTF8CString(text: *const c_char) -> Str;
    fn JSStringRelease(text: Str);
    fn JSStringGetMaximumUTF8CStringSize(text: Str) -> usize;
    fn JSStringGetUTF8CString(text: Str, to: *mut c_char, size: usize) -> usize;
    fn JSEvaluateScript(context: Ctx, script: Str, this: Obj, from: Str, line: i32, thrown: *mut Val) -> Val;
    fn JSObjectMakeFunctionWithCallback(context: Ctx, name: Str, call: Callback) -> Obj;
    fn JSObjectSetProperty(context: Ctx, object: Obj, name: Str, value: Val, attributes: u32, thrown: *mut Val);
    fn JSObjectGetProperty(context: Ctx, object: Obj, name: Str, thrown: *mut Val) -> Val;
    fn JSObjectCallAsFunction(context: Ctx, function: Obj, this: Obj, count: usize, with: *const Val, thrown: *mut Val) -> Val;
    fn JSObjectMakeError(context: Ctx, count: usize, with: *const Val, thrown: *mut Val) -> Obj;
    fn JSValueMakeUndefined(context: Ctx) -> Val;
    fn JSValueMakeNumber(context: Ctx, number: f64) -> Val;
    fn JSValueMakeString(context: Ctx, text: Str) -> Val;
    fn JSValueIsObject(context: Ctx, value: Val) -> bool;
    fn JSValueIsString(context: Ctx, value: Val) -> bool;
    fn JSValueToStringCopy(context: Ctx, value: Val, thrown: *mut Val) -> Str;
}

/// What the script's calls to us lead to, while it runs on this thread.
struct Run<'a> {
    stop: Asked<'a>,
    looks: Cell<u32>,
    ended: Cell<Option<End>>,
    printed: std::cell::RefCell<Vec<String>>,
}

#[derive(Clone, Copy)]
enum End {
    Stopped,
    TooLong,
}

thread_local! {
    /// The run of this thread, as JavaScriptCore calls back with no word of whose call it is. Null when nothing runs.
    static RUN: Cell<*const Run<'static>> = const { Cell::new(ptr::null()) };
}

/// A text of JavaScriptCore that is given back.
struct Text(Str);

impl Text {
    fn new(text: &str) -> Result<Self, Error> {
        // JavaScript may hold a zero, and C cannot.
        let text = CString::new(text).map_err(|_| Error::Failed("The script has a letter in it that is no text".to_owned()))?;
        // SAFETY: the text ends with a zero and is copied.
        Ok(Self(unsafe { JSStringCreateWithUTF8CString(text.as_ptr()) }))
    }
}

impl Drop for Text {
    fn drop(&mut self) {
        // SAFETY: this is the only owner.
        unsafe { JSStringRelease(self.0) }
    }
}

/// A value as JavaScript writes it. Empty when writing it fails.
///
/// # Safety
/// `context` is open and `value` is of it.
unsafe fn read(context: Ctx, value: Val) -> String {
    unsafe {
        let mut thrown = ptr::null();
        let copy = JSValueToStringCopy(context, value, &raw mut thrown);
        if copy.is_null() {
            return String::new();
        }
        let copy = Text(copy);
        let mut bytes = vec![0u8; JSStringGetMaximumUTF8CStringSize(copy.0)];
        let length = JSStringGetUTF8CString(copy.0, bytes.as_mut_ptr().cast(), bytes.len());
        // The zero at the end is counted.
        bytes.truncate(length.saturating_sub(1));
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

fn run_now<T>(use_it: impl FnOnce(&Run<'_>) -> T) -> Option<T> {
    RUN.with(|run| {
        // SAFETY: it is set for just as long as the run that it points to stands in `record`, on this thread.
        unsafe { run.get().as_ref() }.map(use_it)
    })
}

extern "C" fn echo(context: Ctx, _: Obj, _: Obj, count: usize, with: *const Val, _: *mut Val) -> Val {
    // SAFETY: JavaScriptCore gives `count` values of its context.
    let words: Vec<String> = (0..count).map(|at| unsafe { read(context, *with.add(at)) }).collect();
    run_now(|run| {
        let mut printed = run.printed.borrow_mut();
        if printed.len() < MOST_LINES {
            printed.push(words.join(" ").chars().take(MOST_LETTERS).collect());
        }
    });
    // SAFETY: as above.
    unsafe { JSValueMakeUndefined(context) }
}

extern "C" fn spend(context: Ctx, _: Obj, _: Obj, _: usize, _: *const Val, thrown: *mut Val) -> Val {
    let end = run_now(|run| {
        let end = if (run.stop)() {
            Some(End::Stopped)
        } else if run.looks.get() >= MOST_LOOKS {
            Some(End::TooLong)
        } else {
            None
        };
        run.looks.set(run.looks.get() + 1);
        if end.is_some() {
            run.ended.set(end);
        }
        end.is_some()
    });
    // SAFETY: the context is the one that calls, and `thrown` is where it looks.
    unsafe {
        let is_over = end != Some(false);
        // At the end the counter stays at zero, so a script that catches this meets it again at once.
        if let Ok(name) = Text::new("__fuel") {
            let fuel = JSValueMakeNumber(context, if is_over { 0.0 } else { CHECKS_EACH });
            JSObjectSetProperty(context, JSContextGetGlobalObject(context), name.0, fuel, 0, ptr::null_mut());
        }
        if is_over {
            *thrown = JSObjectMakeError(context, 0, ptr::null(), ptr::null_mut());
        }
        JSValueMakeUndefined(context)
    }
}

/// A context that closes itself.
struct Context(Ctx);

impl Drop for Context {
    fn drop(&mut self) {
        // SAFETY: this is the only owner.
        unsafe { JSGlobalContextRelease(self.0) }
    }
}

/// Takes the run away again, also when something above it unwinds.
struct Running;

impl Drop for Running {
    fn drop(&mut self) {
        RUN.set(ptr::null());
    }
}

impl Context {
    fn global(&self) -> Obj {
        // SAFETY: the context is open.
        unsafe { JSContextGetGlobalObject(self.0) }
    }

    fn set(&self, name: &str, value: Val) -> Result<(), Error> {
        /// Left out when a script lists what there is.
        const HIDDEN: u32 = 1 << 2;
        let name = Text::new(name)?;
        // SAFETY: as in `global`, and the value is of this context.
        unsafe { JSObjectSetProperty(self.0, self.global(), name.0, value, HIDDEN, ptr::null_mut()) };
        Ok(())
    }

    fn give(&self, name: &str, call: Callback) -> Result<(), Error> {
        let title = Text::new(name)?;
        // SAFETY: as in `global`.
        self.set(name, unsafe { JSObjectMakeFunctionWithCallback(self.0, title.0, call) })
    }

    fn string(&self, text: &str) -> Result<Val, Error> {
        let text = Text::new(text)?;
        // SAFETY: as in `global`. The text is copied.
        Ok(unsafe { JSValueMakeString(self.0, text.0) })
    }

    fn get(&self, of: Obj, name: &str) -> Result<Val, Error> {
        let name = Text::new(name)?;
        // SAFETY: as in `global`.
        Ok(unsafe { JSObjectGetProperty(self.0, of, name.0, ptr::null_mut()) })
    }

    fn evaluate(&self, code: &str, from: &str) -> Result<Result<Val, Val>, Error> {
        let (code, from) = (Text::new(code)?, Text::new(from)?);
        let mut thrown = ptr::null();
        // SAFETY: as in `global`.
        let made = unsafe { JSEvaluateScript(self.0, code.0, ptr::null_mut(), from.0, 1, &raw mut thrown) };
        Ok(if thrown.is_null() { Ok(made) } else { Err(thrown) })
    }

    /// One of the recorder's own functions.
    fn call(&self, name: &str, with: &[Val]) -> Result<Result<Val, Val>, Error> {
        let function = self.get(self.global(), name)?;
        let mut thrown = ptr::null();
        // SAFETY: as in `global`, and it is a function, since the recorder ran.
        let made = unsafe { JSObjectCallAsFunction(self.0, function.cast_mut(), ptr::null_mut(), with.len(), with.as_ptr(), &raw mut thrown) };
        Ok(if thrown.is_null() { Ok(made) } else { Err(thrown) })
    }

    /// What was thrown, in words, and the calls that led to it.
    fn said(&self, thrown: Val) -> Result<(String, String), Error> {
        // SAFETY: as in `global`.
        unsafe {
            if !JSValueIsObject(self.0, thrown) {
                return Ok((read(self.0, thrown), String::new()));
            }
            let of = |name| {
                let value = self.get(thrown.cast_mut(), name)?;
                Ok::<_, Error>(if JSValueIsString(self.0, value) { read(self.0, value) } else { String::new() })
            };
            let message = of("message")?;
            Ok((if message.is_empty() { read(self.0, thrown) } else { message }, of("stack")?))
        }
    }
}

/// Runs the script once. Nothing is kept between two runs.
pub(crate) fn record(program: &Program, stop: Asked<'_>) -> Result<Recorded, Error> {
    if stop() {
        return Err(Error::Stopped);
    }
    let run = Run { stop, looks: Cell::new(0), ended: Cell::new(None), printed: std::cell::RefCell::default() };
    // SAFETY: JavaScriptCore takes a null class for the usual one.
    let context = Context(unsafe { JSGlobalContextCreate(ptr::null()) });
    if context.0.is_null() {
        return Err(Error::OutOfMemory);
    }
    RUN.set(ptr::from_ref(&run).cast());
    let running = Running;
    let made = inside(&context, program);
    drop(running);
    match (run.ended.get(), made?) {
        // A script may catch what ends it, and its answer then is none.
        (Some(End::Stopped), _) => Err(Error::Stopped),
        (Some(End::TooLong), _) => Err(Error::Failed("The circuit runs for too long".to_owned())),
        (None, Ok(tree)) => Ok(Recorded { tree, printed: run.printed.into_inner() }),
        (None, Err((reason, trace))) => Err(program.place(Error::Failed(reason), &trace)),
    }
}

/// The tree, or what was thrown and where.
fn inside(context: &Context, program: &Program) -> Result<Result<String, (String, String)>, Error> {
    context.give("__echo", echo)?;
    context.give("__spend", spend)?;
    // SAFETY: the context is open.
    context.set("__fuel", unsafe { JSValueMakeNumber(context.0, CHECKS_EACH) })?;
    if let Err(thrown) = context.evaluate(RECORDER, "recorder")? {
        return context.said(thrown).map(Err);
    }
    for (at, (path, script)) in program.modules.iter().enumerate() {
        let code = format!("(function(__import,__export,__all){{{}\n}})", script.code);
        let made = match context.evaluate(&code, &format!("module:{at}"))? {
            Ok(made) => made,
            Err(thrown) => return context.said(thrown).map(Err),
        };
        if let Err(thrown) = context.call("__module", &[context.string(path)?, made])? {
            return context.said(thrown).map(Err);
        }
    }
    match context.call("__record", &[context.string(&program.entry)?])? {
        // SAFETY: the value is of this context.
        Ok(tree) => Ok(Ok(unsafe { read(context.0, tree) })),
        Err(thrown) => context.said(thrown).map(Err),
    }
}
