# Decisions: work in OpenCascade that may never end

On 31 December 2026 one measurement never ended and held up every thread of a project, also after the app was opened again. D1000 and D1011 are in [agents](agents.md), and what broke the part is D1013 in [replicad](replicad.md).

## D1001: What is not finished says so, with how long it took and what helps

Whoever asked is told that a step took longer than so many seconds and to make the part simpler, or that the kernel still works and to ask again in a while. The first is about the model and is kept as its answer. The second is not (`EngineError::Unfinished`), so nothing is remembered of it.

## D1002: One call at a time is in OpenCascade, on a thread of its own, for at most three minutes

`core/src/protocol/lane.rs` decides and `core/src/laned.rs` carries it out. A call is one run of a script, one mesh or one measurement, and not a whole build. So most calls are short, and what a build has done stays when one of its calls is ended. The dearest call of a real model took 46 seconds. Whoever asks waits ten minutes at most, its turn included. The lane has no thread to watch it: whoever waits moves its clock.

## D1003: What the person sees goes first, and a job makes way for it up to sixty times

The scene's builds are the person's. When one waits, another call is told to stop and begins again afterwards. A build is many calls one after another, and the other call begins again in between, so once is not enough: the person then waited for all of it. Without an end to it, a person who keeps moving a slider would keep a thread's work from ever ending.

## D1004: Questions about a model do not wait for builds, nor builds for them

`SceneKeeper` had one queue for both. Now two questions run beside the builds, and the lane says whose call is next. A question ends after ten minutes in all. One that nobody waits for any more is not begun.

## D1005: A call that does not listen is left behind with its engine

iOS gives an app no child process, and a thread cannot be ended from outside. Ten seconds after it was told to stop, a call's thread, its engine and all shapes of it are never touched again, and the next call has a new engine and a new lock. If the call ends after all, its thread sleeps for good. Plans from before are made again. Threads that OpenCascade started for the call go on until the piece they are at is done, which costs the battery. Its pool of threads is never taken apart, because that waits for all of them and would keep an app open that somebody closes.

The lock around OpenCascade is asked for and never waited for without an end. What is let go of while a call runs is freed after it. Before, the scene's actor could wait for somebody else's measurement only to free a shape.

A signal that jumps out of the call was not taken: whatever locks it held would stay locked. Nor was asking on every edge of the compiled code, which costs a sixth to a half of all time in OpenCascade.

## D1006: What took too long is written down before it is stopped, and not begun again

By a name for all that went into it, in `took-too-long` beside the finished shapes. It is written when the time is over and not when the call stops, because the app can be closed in between. Another version of the app tries again.

## D1007: Equal calls are one

Four threads that measure the same version wait for the same calls.

## D1008: A call that nobody waits for is ended

## D1009: After the third call that was left behind, OpenCascade is given up until the next launch

Each keeps its memory. Everybody is told so at once, and the rest of the app works.

## D1010: OpenCascade is not taught to listen in more places

It would shorten what D1005 handles and makes no promise, since nobody can show that a patch has every loop. It is worth doing for a place where calls are really left behind.

## D1012: The times are the app's and not the content pack's

An older app would read them and has no lane.
