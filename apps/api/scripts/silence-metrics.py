"""How long a person waits for words: time to the first visible text and the longest stretch without any, per turn.

Usage: python3 -I silence-metrics.py <log-root> [--json out.json] [--turns turns.tsv] [--since YYYY-MM-DD] [--until YYYY-MM-DD]
       python3 -I silence-metrics.py <langfuse observations.jsonl>   (one record per trace; a generation is a request)

<log-root> holds chat logs named events.jsonl or events.jsonl.zst at any depth (the experiment transcripts, a
TAU_LIVE_LOG_DIR, or desktop chats). A turn starts at a message the person typed and ends at the last record before the
next one; injected reminders do not start a turn. Both Tau's own agent and external ACP agents are measured.

What the log can and cannot say. It records each assistant message once its stream ends (`recordedAt`) and, for Tau's
own agent, when its request started (`metadata.timestamp`). Text streams to the screen somewhere between the two, so:

  first_text_by     seconds from the person's message to the END of the first assistant message that holds text: the
                    latest the first words can have appeared (an upper bound);
  first_text_from   seconds to the START of that request: the earliest (a lower bound; Tau's own agent only);
  longest_silence   the longest stretch between two moments at which new text had fully appeared, the turn's start and
                    end included. Text that is still streaming shortens the real stretch, so this too is an upper bound.
  longest_quiet     the same, with every task-list update (`update_todos`) also counted as a moment.

A long stretch that spans three or more tool calls is one the agent could have broken with a line of its own. One that
sits inside a single long tool call or a single long piece of writing is not: only the interface can fill it.

An external agent's text is recorded when its first piece arrives, so for those agents first_text_by is close to the
moment itself; they record no request start, so first_text_from is empty.

"Silence" here means no words from the agent. The interface still shows a spinner, a running clock and an activity line
for the whole of a live turn, and a row for every tool call; this script does not measure those.

A turn ends at its `turn.finalized` or `turn.failed` record, or at the last record before the next typed message. A
turn that recorded an approval or a question (`interrupt.recorded`), or has more than ten minutes between two records
(a closed app), waited on the person: it is counted as suspended and left out of every timing figure. Timing figures
cover working turns: at least one tool call and not suspended.
"""
import collections, datetime, json, os, re, statistics, sys

try:
    import zstandard
except ImportError:  # only needed for .zst logs
    zstandard = None

SUSPENDED_GAP = 600.0


def read_events(path):
    if path.endswith(".zst"):
        return zstandard.ZstdDecompressor().stream_reader(open(path, "rb")).read().decode()
    return open(path, encoding="utf-8", errors="replace").read()


def seconds(stamp):
    return datetime.datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp()


def text_of(content):
    if isinstance(content, str):
        return content
    return " ".join(b.get("text", "") for b in content or [] if isinstance(b, dict) and b.get("type") == "text")


def load_turns(path):
    turns, turn, last = [], None, None
    for line in read_events(path).splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        stamp, kind = event.get("recordedAt"), event.get("type")
        if not stamp:
            continue
        at = seconds(stamp)
        live = turn is not None and not turn["closed"]
        if kind in ("turn.finalized", "turn.failed"):
            if live:  # the run is over: later records are bookkeeping, not waiting
                turn["max_gap"] = max(turn["max_gap"], at - last)
                turn["end"], turn["closed"], turn["failed"] = at, True, kind == "turn.failed"
            continue
        if kind == "interrupt.recorded":
            if live:  # an approval or a question: the clock is the person's
                turn["waited"] = True
            continue
        message = event.get("message") or event.get("replacement")
        if not isinstance(message, dict):
            continue
        role, mid = message.get("role"), message.get("id") or event.get("messageId")
        metadata = message.get("metadata") or {}
        internal = metadata.get("tauInternal") or {}
        if role == "user":
            said = text_of(message.get("content"))
            if kind == "message.envelope-replaced":
                continue  # a later envelope of a message already counted
            if internal.get("kind") in ("safeguard", "interrupt-recovery") or said.lstrip().startswith("<system-reminder>"):
                last = at
                continue
            if turn is not None:
                turns.append(turn)
            external = internal.get("kind") == "external-agent"
            turn = {
                "path": path, "date": stamp[:10], "start": at, "end": at, "closed": False, "failed": False, "waited": False,
                "agent": (internal.get("id") or internal.get("agentId") or "external") if external else "tau",
                "model": (internal.get("model") or "default") if external else None,
                "texts": {}, "first_from": None, "tools": {}, "thinking_at": None, "todos": [], "max_gap": 0.0,
                "request": said[:80],
            }
            last = at
            continue
        if not live:
            continue
        turn["max_gap"] = max(turn["max_gap"], at - last)
        turn["end"], last = at, at
        if role == "assistant" and isinstance(message.get("content"), list):
            blocks = [b for b in message["content"] if isinstance(b, dict)]
            if turn["model"] is None and metadata.get("model"):
                turn["model"] = metadata["model"]
            if turn["thinking_at"] is None and any(b.get("type") == "thinking" and str(b.get("thinking", "")).strip() for b in blocks):
                turn["thinking_at"] = at
            if mid not in turn["texts"] and any(b.get("type") == "text" and b.get("text", "").strip() for b in blocks):
                turn["texts"][mid] = at
                started = metadata.get("timestamp")
                if len(turn["texts"]) == 1 and isinstance(started, (int, float)):
                    turn["first_from"] = max(0.0, started / 1000 - turn["start"])
        elif role == "tool-input" and mid not in turn["tools"]:
            name = message.get("toolName") or ""
            turn["tools"][mid] = at
            if name == "update_todos":
                turn["todos"].append(at)
    if turn is not None:
        turns.append(turn)
    return turns


def measure(turn):
    start, end = turn["start"], turn["end"]
    texts = sorted(turn["texts"].values())
    tools = sorted(turn["tools"].values())
    marks = [start, *texts, end]
    signs = sorted([start, *texts, *turn["todos"], end])
    first_text = texts[0] if texts else None
    todo_at = turn["todos"][0] if turn["todos"] else None
    gap_start, gap_end = max(zip(marks, marks[1:]), key=lambda pair: pair[1] - pair[0])
    quiet_start, quiet_end = max(zip(signs, signs[1:]), key=lambda pair: pair[1] - pair[0])
    return {
        "agent": turn["agent"], "model": turn["model"] or "unknown", "date": turn["date"],
        "duration": end - start, "tool_calls": len(tools),
        "suspended": turn["max_gap"] > SUSPENDED_GAP or turn["waited"],
        "failed": turn["failed"],
        "no_text": not texts,
        "opens_with_tool": bool(tools) and (first_text is None or tools[0] < first_text),
        "first_text_by": first_text - start if texts else None,
        "first_text_from": turn["first_from"],
        "longest_silence": max(b - a for a, b in zip(marks, marks[1:])),
        "longest_quiet": max(b - a for a, b in zip(signs, signs[1:])),
        "tools_in_longest_silence": sum(1 for at in tools if gap_start < at < gap_end),
        "tools_in_longest_quiet": sum(1 for at in tools if quiet_start < at < quiet_end),
        "mid_turn_texts": sum(1 for at in texts if tools and at < tools[-1]),
        "thinking_before_text": turn["thinking_at"] is not None and (first_text is None or turn["thinking_at"] <= first_text),
        "todo_before_text": todo_at is not None and (first_text is None or todo_at < first_text),
        "has_todo": todo_at is not None,
        "request": turn["request"], "path": turn["path"],
    }


def load_langfuse(path):
    """One record per Langfuse trace whose every generation carries readable output: a generation is one model request."""
    traces = collections.defaultdict(list)
    for line in open(path, encoding="utf-8"):
        row = json.loads(line)
        if row.get("startTime") and row.get("endTime"):
            traces[row["traceId"]].append(row)
    rows = []
    for trace, observations in traces.items():
        generations = sorted((o for o in observations if o.get("type") == "GENERATION"), key=lambda o: o["startTime"])
        outputs = []
        for generation in generations:
            try:
                output = json.loads(generation.get("output") or "null")
            except ValueError:
                output = None
            outputs.append(output if isinstance(output, dict) else None)
        if not generations or any(output is None for output in outputs):
            continue  # content capture was off for this trace
        start = seconds(generations[0]["startTime"])
        end = max(seconds(o["endTime"]) for o in observations)
        texts, tools, first_from, thinking_at = [], [], None, None
        for generation, output in zip(generations, outputs):
            began, done = seconds(generation["startTime"]), seconds(generation["endTime"])
            content = output.get("content")
            if isinstance(content, str):  # one provider's thought text arrives inline (the chat shows it as reasoning)
                thought = "<think>" in content
                said = re.sub(r"<think>.*?(</think>|$)", "", content, flags=re.S).strip()
            else:
                blocks = [b for b in content or [] if isinstance(b, dict)]
                thought = any(b.get("type") == "thinking" for b in blocks)
                said = "".join(str(b.get("text", "")) for b in blocks if b.get("type") == "text").strip()
            if thought and thinking_at is None:
                thinking_at = done
            if said:
                texts.append(done)
                first_from = began - start if first_from is None else first_from
            if output.get("tool_calls"):
                tools.append(done + 0.001)  # a request's text streams before its tool calls
        marks = [start, *texts, end]
        rows.append({
            "agent": "tau", "model": generations[0].get("model") or "unknown", "date": generations[0]["startTime"][:10],
            "duration": end - start, "tool_calls": len(tools), "suspended": False, "failed": False, "no_text": not texts,
            "opens_with_tool": bool(tools) and (not texts or tools[0] < texts[0]),
            "first_text_by": texts[0] - start if texts else None, "first_text_from": first_from,
            "longest_silence": max(b - a for a, b in zip(marks, marks[1:])),
            "longest_quiet": max(b - a for a, b in zip(marks, marks[1:])),
            "tools_in_longest_silence": max(
                sum(1 for at in tools if a < at < b) for a, b in zip(marks, marks[1:]) if b - a == max(d - c for c, d in zip(marks, marks[1:]))
            ),
            "mid_turn_texts": sum(1 for at in texts if tools and at < tools[-1]),
            "tools_in_longest_quiet": max(
                sum(1 for at in tools if a < at < b) for a, b in zip(marks, marks[1:]) if b - a == max(d - c for c, d in zip(marks, marks[1:]))
            ),
            "thinking_before_text": thinking_at is not None and (not texts or thinking_at <= texts[0]),
            "todo_before_text": False, "has_todo": False, "request": trace[:8], "path": path,
        })
    return rows


def pct(values, q):
    values = sorted(values)
    return values[min(len(values) - 1, int(len(values) * q))] if values else None


def summarize(rows):
    working = [r for r in rows if r["tool_calls"] > 0 and not r["suspended"]]
    n = len(working)
    if n == 0:
        return {"turns": len(rows), "working_turns": 0}
    by = [r["first_text_by"] for r in working if r["first_text_by"] is not None]
    frm = [r["first_text_from"] for r in working if r["first_text_from"] is not None]
    quiet = [r["longest_silence"] for r in working]
    either = [r["longest_quiet"] for r in working]
    long_turns = [r for r in working if r["duration"] > 60]
    return {
        "turns": len(rows),
        "suspended_or_waiting_on_the_person": sum(1 for r in rows if r["suspended"]),
        "working_turns": n,
        "duration_median": round(statistics.median(r["duration"] for r in working)),
        "duration_p90": round(pct([r["duration"] for r in working], 0.9)),
        "opens_with_tool_call": sum(1 for r in working if r["opens_with_tool"]),
        "no_text_before_final": sum(1 for r in working if r["mid_turn_texts"] == 0),
        "no_text_at_all": sum(1 for r in working if r["no_text"]),
        "thinking_shown_before_first_text": sum(1 for r in working if r["thinking_before_text"]),
        "task_list_before_first_text": sum(1 for r in working if r["todo_before_text"]),
        "turns_with_task_list": sum(1 for r in working if r["has_todo"]),
        "first_text_from_median": round(statistics.median(frm), 1) if frm else None,
        "first_text_by_median": round(statistics.median(by), 1) if by else None,
        "first_text_by_p90": round(pct(by, 0.9), 1) if by else None,
        "first_text_by_over_10s": sum(1 for v in by if v > 10) + sum(1 for r in working if r["no_text"]),
        "first_text_by_over_30s": sum(1 for v in by if v > 30) + sum(1 for r in working if r["no_text"]),
        "longest_silence_median": round(statistics.median(quiet)),
        "longest_silence_p90": round(pct(quiet, 0.9)),
        "longest_silence_max": round(max(quiet)),
        "silence_over_30s": sum(1 for v in quiet if v > 30),
        "silence_over_60s": sum(1 for v in quiet if v > 60),
        "silence_over_120s": sum(1 for v in quiet if v > 120),
        "no_text_or_task_update_over_60s": sum(1 for v in either if v > 60),
        "no_text_or_task_update_over_120s": sum(1 for v in either if v > 120),
        "silence_over_60s_spanning_3_or_more_tool_calls": sum(1 for r in working if r["longest_silence"] > 60 and r["tools_in_longest_silence"] >= 3),
        "silence_over_60s_inside_1_or_2_tool_calls": sum(1 for r in working if r["longest_silence"] > 60 and r["tools_in_longest_silence"] < 3),
        "quiet_over_60s_spanning_3_or_more_tool_calls": sum(1 for r in working if r["longest_quiet"] > 60 and r["tools_in_longest_quiet"] >= 3),
        "quiet_over_120s_spanning_3_or_more_tool_calls": sum(1 for r in working if r["longest_quiet"] > 120 and r["tools_in_longest_quiet"] >= 3),
        "turns_over_60s": len(long_turns),
        "turns_over_60s_with_no_text_before_final": sum(1 for r in long_turns if r["mid_turn_texts"] == 0),
    }


def main():
    root = sys.argv[1]
    since = sys.argv[sys.argv.index("--since") + 1] if "--since" in sys.argv else "0000"
    until = sys.argv[sys.argv.index("--until") + 1] if "--until" in sys.argv else "9999"
    paths = sorted(  # os.walk, because chats live under a hidden `.tau` directory that a glob skips
        os.path.join(folder, name) for folder, _, names in os.walk(root) for name in names if name.startswith("events.jsonl")
    )
    rows, seen = (load_langfuse(root), set()) if os.path.isfile(root) else ([], set())
    for path in paths:
        for turn in load_turns(path):
            key = (os.path.basename(os.path.dirname(path)), round(turn["start"], 3))  # chat folder and start time
            if key in seen or not since <= turn["date"] <= until:
                continue  # the same chat exported twice
            seen.add(key)
            rows.append(measure(turn))
    groups = collections.defaultdict(list)
    for row in rows:
        groups["all"].append(row)
        groups["tau" if row["agent"] == "tau" else "external"].append(row)
        groups[f"{row['agent']} / {row['model']}"].append(row)
    report = {name: summarize(group) for name, group in sorted(groups.items())}
    if "--json" in sys.argv:
        json.dump(report, open(sys.argv[sys.argv.index("--json") + 1], "w"), indent=1)
    if "--turns" in sys.argv:
        keys = ["agent", "model", "date", "duration", "tool_calls", "suspended", "failed", "opens_with_tool", "first_text_from", "first_text_by", "longest_silence", "longest_quiet", "tools_in_longest_silence", "mid_turn_texts", "has_todo", "request", "path"]
        with open(sys.argv[sys.argv.index("--turns") + 1], "w") as out:
            out.write("\t".join(keys) + "\n")
            for row in rows:
                out.write("\t".join(str(round(row[k], 1) if isinstance(row[k], float) else row[k]).replace("\t", " ").replace("\n", " ") for k in keys) + "\n")
    names = [name for name, row in report.items() if row.get("working_turns", 0) > 0]
    keys = list(report["all"])
    print("metric\t" + "\t".join(names))
    for key in keys:
        print(key + "\t" + "\t".join(str(report[name].get(key)) for name in names))


if __name__ == "__main__":
    main()
