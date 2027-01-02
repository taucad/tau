#!/usr/bin/env bash
# Runs a debug build in the simulator and photographs each screen in light, dark and large text.
#
# Usage: scripts/screens.sh <RevZero.app> <output directory> [part]
#
# A part is one of phone, dark, text (large text), room, use, speed, hard (hard use), long (those three), work and ipad. CI
# takes them side by side (scripts/parts.sh), each on its own Mac, where BRING_APP names a command that brings the app. A
# part that is mostly a list of views can be shared out: phone-2-of-3 is every third view of phone, from the second. A new
# view needs only a place in a list. Two parts are not in `all`: `store` takes the App Store's pictures, in the two sizes
# that Apple asks for, and `named` the views in VIEWS.
set -euo pipefail

app="$1"
out="$2"
part="${3:-all}"
share=1 shares=1
if [[ "$part" =~ ^(phone|dark|text|ipad)-([1-9])-of-([1-9])$ ]] && ((BASH_REMATCH[2] <= BASH_REMATCH[3])); then
  part="${BASH_REMATCH[1]}" share="${BASH_REMATCH[2]}" shares="${BASH_REMATCH[3]}"
fi
[[ "$part" =~ ^(all|phone|dark|text|room|use|speed|hard|long|work|ipad|store|named)$ ]] || { echo "There is no part called $part" >&2; exit 2; }
wants() { [[ "$part" == all || "$part" == "$1" || "$part" == long && "$1" =~ ^(use|speed|hard)$ ]]; }
bundle=com.taucad.revzero
mkdir -p "$out"

# The newest phone or tablet of a kind, started and with the app on it.
start() {
  device="$(xcrun simctl list devices available --json | python3 -c '
import json, sys
kind, name = sys.argv[1:]
runtimes = json.load(sys.stdin)["devices"]
found = [(r, d) for r, ds in runtimes.items() if "iOS" in r for d in ds if d["name"].startswith(kind) and name in d["name"]]
print(sorted(found, key=lambda p: (p[0], "Max" not in p[1]["name"], p[1]["name"]))[-1][1]["udid"])' "$1" "$2")"
  # Both at once: a Mac whose simulator has just started is slow to fetch anything.
  if [[ -n "${BRING_APP:-}" ]]; then
    $BRING_APP &
    bringing=$!
  fi
  boot
  echo "The simulator is up after $SECONDS s"
  if [[ -n "${BRING_APP:-}" ]]; then
    wait "$bringing"
    echo "The app is here after $SECONDS s"
  fi
  xcrun simctl install "$device" "$app"
}

boot() {
  xcrun simctl bootstatus "$device" -b > /dev/null
  xcrun simctl status_bar "$device" override --time 9:41 --batteryState charged --batteryLevel 100
}

# The picture that each example had taken of itself, for its thumbnail.png.
keep_samples() {
  mkdir -p "$out/samples"
  cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/sample-*.{jpg,png} "$out/samples/" || failed=1
}

# Whether a part of the catalogue has no picture. Code that only other parts read has nothing to show.
undrawn() {
  local sheet id
  for sheet in content/parts/*/part.usda; do
    id="$(basename "$(dirname "$sheet")")"
    [[ -e "content/parts-pictures/$id.png" ]] || grep -q 'tau:part:made = "code"' "$sheet" || return 0
  done
  return 1
}

# The pictures of the parts that are drawn here, for content/parts-pictures.
keep_part_pictures() {
  mkdir -p "$out/parts-pictures"
  for picture in "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/part-*.png; do
    mv "$picture" "$out/parts-pictures/$(basename "$picture" | sed 's/^part-//')" || failed=1
  done
}

device=
shown=
trap 'xcrun simctl shutdown "$device"' EXIT
# Models on this device in every state of a download.
downloads=(device-models device-models-arriving device-models-waiting device-models-offline device-models-ready device-models-chooser)
# Goes before the names of the files.
prefix=
# The shape to stand in, when it is not the device's own: `sideways`, or on an iPad, which does not turn, a window such as 507x900.
shape=
[[ "$part" == ipad ]] || start iPhone Pro

# Fails with 2 when the simulator gave up, and with 1 when the app did.
take() {
  local view="$1" look="$2" log="$out/$prefix$1-$2.log" patience="${3:-240}" token="" started began=$SECONDS ready
  # It times every example and an analysis first, also when a draft names it.
  # On a stalled Mac that took nine minutes.
  [[ "$view" != speed ]] || patience=2000
  # Only a change is worth the second it takes.
  [[ "$look" == "$shown" ]] || xcrun simctl ui "$device" appearance "$look" || return 2
  shown="$look"
  # Only the views that ask GitHub get the job's token, which can only read and ends with the job.
  case "$view" in link* | repository | settings-github-models) token="${GH_TOKEN:-}" ;; esac
  # What an earlier start said is not about this one.
  rm -f "$log"
  started="$(SIMCTL_CHILD_GITHUB_TOKEN="$token" xcrun simctl launch --terminate-running-process --stdout="$PWD/$log" --stderr="$PWD/$log" "$device" "$bundle" --demo "$view" ${shape:+--shape "$shape"})" || return 2
  # The app says when the view is ready, which takes a stalled machine over half a minute. The wait after it is for
  # the transition.
  for _ in $(seq "$patience"); do
    grep -q '^demo ' "$log" 2> /dev/null && break
    # A page that should be at rest, or the way to one: the calls of each of its threads say what goes on.
    # A view that is still not ready after a minute and a half may never let the app draw again. The calls say where it is.
    if { ((SECONDS - began > 90)) || grep -qE '^(page: busy|leaving: once more)' "$log" 2> /dev/null; } && [[ ! -e "$log.calls.txt" ]]; then
      sample "${started##* }" 6 -file "$log.calls.txt" > /dev/null 2>&1 || touch "$log.calls.txt"
    fi
    sleep 0.5
  done
  ready=$((SECONDS - began))
  grep '^long: ' "$log" || true
  sleep 2
  xcrun simctl io "$device" screenshot "$out/$prefix$view-$look.png" > /dev/null || return 2
  echo "$prefix$view ($look): ready after $ready s, photographed after $((SECONDS - began)) s"
  # A view takes about ten seconds. When it took far longer, this says what the Mac was busy with.
  ((SECONDS - began < 25)) || ps -Aro %cpu,comm | head -8 | sed 's|/.*/||'
  { grep -q '^demo ready' "$log" && ! grep -q '^demo failed' "$log"; } || { echo "$view ($look) never became ready"; cat "$log"; return 1; }
  # Every conversation is measured against the core's rules, whatever view it is in.
  ! grep '^layout off' "$log" || { echo "$view ($look) breaks a rule of the layout"; return 1; }
  # `launch` answers with the process, which is one of the Mac's own.
  kill -0 "${started##* }" 2> /dev/null && return
  echo "$view ($look) is no longer running"
  # When the simulator goes down it takes the app with it, and then nothing in it answers.
  xcrun simctl spawn "$device" launchctl list > /dev/null || return 2
  return 1
}

# A busy machine can lose its simulator service, and every later view with it. Then the phone is started again,
# once for a view. A fault of the app is never tried again.
shoot() {
  local result=0
  take "$@" || result=$?
  if [[ "$result" == 2 ]]; then
    echo "$1 ($2): starting the simulator again"
    xcrun simctl shutdown "$device" || true
    boot
    shown=
    result=0
    take "$@" || result=$?
  fi
  return "$result"
}

failed=0
place=0
# This Mac's share of some views, in one look. What a view's own log has to say is checked with it.
views() {
  local look="$1" view file
  shift
  for view in "$@"; do
    ((place++ % shares == share - 1)) || continue
    shoot "$view" "$look" || failed=1
    # What was seen on the way from the list to the viewer.
    if [[ "$view" == list-tapped ]]; then
      for file in "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/opening-*.jpg; do
        mv "$file" "$out/$prefix$look-${file##*/}" || failed=1
      done
    fi
    # The pages of the PDF, as they would be printed.
    if [[ "$view" == report || "$view" == analysis-report ]]; then
      for file in "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/report-page-*.png; do
        mv "$file" "$out/$prefix$look-$view-page-${file##*-}" || failed=1
      done
    fi
    # The room for a title changes with the size of its letters and the shape of the screen.
    if [[ "$look" == light && (-z "$prefix" || "$view" == *-long*) ]]; then said "$view" || { echo "$view did not say what it has to"; failed=1; }; fi
  done
}

# Whoever has the keyboard has the tools (D582).
opened() { grep -Fxq 'composer: the field has the keyboard: true' "$1" && grep '^composer: focus' "$1" | tail -1 | grep -q 'open true'; }
# And a press outside the card takes them both away (D583).
left() {
  grep -Fxq 'composer: pressed inside, the field has the keyboard: true' "$1" && grep -Fxq 'composer: pressed outside, the field has the keyboard: false' "$1" \
    && grep '^composer: focus' "$1" | tail -1 | grep -q 'open false'
}

said() {
  local log="$out/$prefix$1-light.log"
  case "$1" in
    composer-tapped) opened "$log" ;;
    composer-left) left "$log" ;;
    # The two rows of a project's settings, each for its own.
    project-setup-threads) grep -Fxq 'setup: coordinator claude-opus-5-6, new ones claude-sonnet-5-6' "$log" ;;
    project-setup-workers) grep -Fxq 'setup: coordinator claude-opus-5-6, new ones the same' "$log" ;;
    # What a project's settings add to every request. A model on the device gets the same without the pictures, and
    # the instructions even when there is no room for the rest.
    project-setup)
      grep -Eq '^context: 3 blocks, .*90 mm deep and 240 mm wide' "$log" \
        && grep -Eq '^instructions: .*0\.4 mm nozzle.*keep it shallow' "$log" \
        && grep -Eq '^device whole: .*keep it shallow.*240 mm wide.*You cannot see it' "$log" \
        && grep -Eq '^device noHistory: .*keep it shallow' "$log"
      ;;
    # Every token is in one row: a helper's with its thread, and those that nobody has in rows of their own.
    project-usage) grep -Fxq 'use: 0 sessions, 1637000 tokens, rows 1637000: main 1637000' "$log" ;;
    threads-usage) grep -Fxq 'use: 4 sessions, 40066400 tokens, rows 40066400: Clasp 29266000, Lid 6550000, Base 2422000, Feet 851000, main 247400, others 120000, untold 610000' "$log" ;;
    things)
      local line
      for line in 'things: “Candlestick” has the new finish.' 'things: “Dollhouse” is taken away. Its file main.scad is still in the project. The project starts with candlestick.scad now.' \
        'things: without the first: Blue candlestick, Second candlestick, starts with candlestick.scad' \
        'things: “Second candlestick” is taken away. Its file candlestick.scad is still in the project.' 'things: Dollhouse, Blue candlestick' \
        'things: Dollhouse, Blue candlestick, Second candlestick' 'things: in USD: 3'; do
        grep -Fxq "$line" "$log" || { echo "things: not said: $line"; return 1; }
      done
      ;;
    things-turning) grep -Fxq 'things: turns: true, more than files: true' "$log" ;;
    things-open) grep -Fxq 'things: values: Dollhouse , Box , Vase , Vase 2 40, older: Box, problem: none' "$log" || { grep '^things: values' "$log"; return 1; } ;;
    known-answers) grep -Eq '^demo ready: known-answers, [1-9][0-9]* ready, [0-9]+ not yet, without a model: $' "$log" ;;
    real-things)
      local line
      for line in 'real: phone, there' 'real: “Bank card” stands in front of “Phone stand”, 20 mm away.' \
        'real: failed, There is no real thing “teapot”. Nothing was changed.' \
        'real: Phone stand, Another phone, Bank card, Phone, 6.1 inch, 6 files' 'real: 15 things, broken: ' \
        'real: again 0, beside things-2/phone/phone-6-1.usda'; do
        grep -Fq "$line" "$log" || { echo "real things: not said: $line"; return 1; }
      done
      ;;
    # The words have their size with them, and no word of a file or of a value is in what the person reads.
    catalogue) grep -Eq '^parts: [1-9][0-9]+ in [1-9][0-9]* kinds, without a picture: ' "$log" ;;
    parts-refused)
      grep '^parts: ' "$log" || true
      grep -Eq '^parts: M3 screw 12: .*M3.*12.*, there$' "$log" && grep -Eq '^parts: drawn: ([2-9]|[1-9][0-9])$' "$log" \
        && grep -Eq '^parts: .*13.*\[.*set.*takeAway.*\]$' "$log" && ! grep -Eq '^parts: .*(\.usda|\.json|params|tau:)' "$log"
      ;;
    parts-newer) grep -Fxq 'parts: offered: ["Plain washer"], not built: [], updated: nothing' "$log" || { grep '^parts: ' "$log"; return 1; } ;;
    parts-updated)
      grep '^parts: ' "$log" || true
      grep -Fxq 'parts: update: taken' "$log" && grep -Fxq 'parts: offered: [], not built: [], updated: Plain washer' "$log"
      ;;
    parts-update-undone)
      grep '^parts: ' "$log" || true
      [[ "$(grep -Fxc 'parts: offered: ["Plain washer"], not built: [], updated: nothing' "$log")" == 2 ]]
      ;;
    parts-projects | parts-theirs | parts-clash)
      # A view that came before on the same device left its project there.
      grep '^parts: ' "$log" || true
      grep -Fxq 'parts: Foot: there' "$log" && grep -Fxq 'parts: theirs: Cable clip new, Foot held' "$log" && grep -Eq '^parts: projects: Cable holder 2 parts(, Cable holder 2 parts)*$' "$log" || return 1
      [[ "$1" != parts-clash ]] || grep -Eq '^parts: clash: “Cable clip” needs .*\[Open “Cable holder”, opens\] \[Keep both, adds\]$' "$log" || return 1
      ! grep -Eq '^parts: .*(\.usda|\.json|own/|sha256|tau:)' "$log"
      ;;
    parts-needed)
      grep '^parts: ' "$log" || true
      grep -Eq '^parts: needed: .*1 ISO 4762.*M3' "$log" && [[ "$(grep -Ec '^parts: .*, there$' "$log")" == 3 ]]
      ;;
    # Each piece of the coop is of a size that is sold, and its fittings are in the list too.
    wood-needed)
      grep '^wood: ' "$log" || true
      grep -Eq '^wood: [1-9][0-9]* kinds of piece, buy [1-9].*, not sold: \[\]$' "$log" && grep -Eq '^wood: fittings [1-9]' "$log"
      ;;
    # Shared out between a saw, a friend and a shop. What is about no part is told, and all of it is in one step that Undo takes back.
    wood-shared-out|wood-part|wood-makers|wood-maker)
      grep '^wood: ' "$log" || true
      ! grep -q '^wood: not said: ' "$log" && grep -Eq '^wood: makers Shed saw [1-9][0-9]*, Hardware shop [1-9][0-9]*, Ana [1-9][0-9]*, about nothing: \["Old ramp"\]$' "$log" && grep -Fxq 'wood: undo true' "$log"
      ;;
    history) grep -Fxq 'history: 1 views, in main, look: false, steps: you taken back, Assistant, you, you' "$log" ;;
    history-look) grep -Fxq 'history: 1 views, in main, look: true, steps: you taken back, Assistant, you, you' "$log" ;;
    compare) grep -Fxq 'compare: opened: true' "$log" ;;
    compare-kept)
      local line
      grep '^compare: ' "$log" || true
      for line in 'compare: asked about Cup height, so far: Main open, Low and wide open, Tall open, As it is open' \
        'compare: kept: true, in main: true, height 140, then: Main open, Low and wide put away, Tall used, As it is open' \
        'compare: after one undo: height 95'; do
        grep -Fxq "$line" "$log" || { echo "compare: not said: $line"; return 1; }
      done
      ;;
    variants-*)
      local line
      grep '^variants: ' "$log" || true
      for line in 'variants: at once: Main 6, Thick foot 10, Thin foot 3, at work: Thick foot, Thin foot, problem: none' \
        'variants: chosen: Main 10, Thick foot used, Thin foot 3, answer: The thick one is your model now. The thin one is still there.' \
        'variants: went on: Main 10, Thick foot 2 8, Thick foot used, Thin foot 3' \
        'variants: offered in an older project, on, off: yes yes yes yes no no' \
        'variants: off: threads 2, an idea was refused: true' \
        'variants: while off: Main 10, Thick foot 2 8, Thick foot used, Thin foot 3'; do
        grep -Fxq "$line" "$log" || { echo "variants: not said: $line"; return 1; }
        [[ "$1" == variants-chosen ]] || break
      done
      ;;
    history-picture)
      grep '^history: ' "$log" || true
      grep -Fxq 'history: a look like the picture: true, true, 110' "$log" && grep -Fxq 'history: along the cut: true' "$log" \
        && grep -Eq '^history: a picture from a picture: Picture 2\. The model from the back right, 30° above: \+X runs left and towards you, \+Y right and towards you, \+Z up\. It is cut open at Y = .*, kept: true$' "$log"
      ;;
    ideas-at-work)
      grep '^ideas: ' "$log" || true
      grep -Fxq 'ideas: thick: 10, thin: 3, on the screen: Main with 6, at work: Heavy foot, Light foot, problem: none' "$log" \
        && grep -Fxq 'ideas: at that message: Thick with 6, a look: true' "$log"
      ;;
    history-ideas)
      local line
      for line in 'history tool: The idea “Tall” is open now, and what you do next lands in it.' \
        'history tool: failed, Say which idea. Main itself can be neither used nor put away.' \
        'history tool: “Tall” is put away. The person can still look at it and use it. Open now: Main.' \
        'history tool: “Low and wide” was used. Undo takes this back. Open now: Main.' 'history tool: failed, There is no step 99.' \
        'history: 4 views, in Between the two, look: false, steps: Assistant, Assistant, you taken back, Assistant, you, you'; do
        grep -Fxq "$line" "$log" || { echo "history: not said: $line"; return 1; }
      done
      ;;
    # While something may move, "Stop" is there whatever is open.
    bench-moving | bench-over) grep -Fxq 'bench: It may move, stop in sight: true' "$log" ;;
    # What the core says of the example itself, and of the example with one wire in the wrong hole.
    bench) grep -Fxq 'wiring: passed, 6 plugged, 1 to move, ' "$log" ;;
    bench-refused) grep -Fq 'wiring: failed, 6 plugged, 1 to move, Pico GP15 and Servo orange should be joined and are not.' "$log" ;;
    # Two values changed by words, taken back in one step, and a request that is more than values handed on.
    quick)
      grep -q '^quick: 100 and 2.8, one undo is as written and as written$' "$log" \
        && grep -q '^quick: the assistant was asked, cup as written$' "$log"
      ;;
    # The menu of the title closes, and the glass of its button is not in the picture that the system cuts for that (D579).
    title-menu)
      grep '^title menu: ' "$log" || true
      cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/title-menu-*.jpg "$out/" || return 1
      grep -Eq '^title menu: [0-9]+ points are kept, enough: true, glass under it is 44 high, in it: false$' "$log" \
        && grep -Fxq 'title menu: open: true' "$log" && grep -Fxq 'title menu: closed: true' "$log"
      ;;
    # A name longer than its room ends in dots, clear of the buttons at both sides (D579).
    title-long | title-long-conversation | threads-long)
      grep '^title: ' "$log" || true
      grep -Eq '^title: from .*, clear of them: true$' "$log" && ! grep -Eq '^title: from .*, clear of them: false$' "$log" || return 1
      # Over a conversation without sessions the right side is free. In the wider iPad windows the list stands beside the
      # model, and the left side is.
      local left=true
      case "$1$prefix" in title-longipad-678- | title-longipad-sideways-) left=false ;; esac
      [[ "$1" == title-long-conversation ]] || grep -Eq "^title: from .*, buttons at the left: $left, at the right: true," "$log"
      ;;
    # What the app answers and does by itself.
    command)
      local line
      for line in 'It is 80 mm tall.' 'The tray is 120 mm wide, 70 mm deep and 22 mm tall.' 'Wall: 2.4 mm' 'It is called Pencil pot now.' \
        'Took back the last change.' 'cup as written' 'grid off' 'Here is the tray.'; do
        grep -Fxq "command: $line" "$log" || { echo "command: not said: $line"; return 1; }
      done
      ;;
    # A request that is under way when the app is left goes on afterwards, and asks first when that happened too often.
    away)
      grep -E '^(away|notices): ' "$log" || true
      grep -Fxq 'away: left once: It has a lid now.' "$log" \
        && grep -Fxq 'away: left too often: Rev0 was stopped while this was at work. What was done so far is kept.' "$log" \
        && grep -Fxq 'away: went on: It has a handle now.' "$log" \
        && grep -Fxq 'notices: done: It has a lid now., back: true' "$log"
      ;;
    # A project that is paused keeps what was asked, takes nothing new, and goes on when it is resumed after it was closed.
    paused)
      grep '^paused: ' "$log" || true
      grep -Fxq 'paused: Put a handle on the cup, takes more: false' "$log" \
        && grep -Fxq 'paused: closed, still paused: true' "$log" \
        && grep -Fxq 'paused: resumed: The cup has a handle now.' "$log"
      ;;
    # The app was closed while threads were at work. The bar and the end of the conversation offer to go on.
    # The conversation opens at that end.
    threads-left-chat)
      grep '^scroll: ' "$log" || true
      grep -Fxq 'left: waits to go on: true' "$log" && grep -q '^scroll: opened: .*, steady: true$' "$log"
      ;;
    threads-left | threads-left-open) grep -Fxq 'left: waits to go on: true' "$log" ;;
    # Every session stands still while the project is paused, and goes on from there.
    no-credit-chat | no-credit-typing) grep -Fxq 'credit: opened again, waits to go on: true, needs credit: true' "$log" ;;
    # Credit that comes in is seen, also from the web, and only then is resuming the main button.
    no-credit-coming | no-credit-short | no-credit-added | no-credit-enough)
      grep '^top-up: ' "$log" || true
      grep -Fxq 'top-up: missing, addCredit first' "$log" && case "$view" in
        no-credit-coming) grep -Fxq 'top-up: coming, checkCredit first' "$log" ;;
        no-credit-short) grep -Fxq 'top-up: short, addCredit first' "$log" ;;
        *) grep -Fxq 'top-up: enough, resume first' "$log" ;;
      esac
      ;;
    # A request without credit waits while another is out. Alone it stops all, is put away, and resumed: the threads go on,
    # and going on asks for no words (D458, D459).
    threads-no-credit*)
      grep '^credit: ' "$log" || true
      [[ "$(grep -Fxc 'credit: 1 waits, at work: true, no problem' "$log")" == 2 ]] && grep -Fxq 'credit: put away, waits to go on: true' "$log" \
        && grep -Fxq 'credit: resumed, at work: true, no problem' "$log" && grep -Fxq 'credit: paused and resumed, new words: 0' "$log"
      ;;
    threads-on-hold) grep -Fxq 'paused: Project on hold, then Waiting for “Spring”, then Project on hold' "$log" ;;
    # Git and GnuPG accept a version that the device's key signed. The Macs of CI have no GnuPG, and then only the app checks.
    settings-signatures)
      grep '^signing: ' "$log" || true
      local files home
      files="$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents"
      cp "$files/signing-key.asc" "$files/signed-version" "$out/" || return 1
      grep -q '^signing: version and seal hold' "$log"
      ;;
    # The page of projects is there at once, however much there is to save.
    leaving)
      grep '^leaving: ' "$log" || true
      # In the middle, and only the app's own part: how soon the page is there also depends on how busy the Mac is.
      sed -nE 's/^leaving: .*let go after ([0-9]+) ms.*/\1/p' "$log" | sort -n | awk '{ times[NR] = $1 } END { exit !(NR == 5 && times[3] < 50) }'
      ;;
    # A page of pictures that stand still costs next to nothing.
    projects)
      grep '^page: ' "$log" || true
      grep -q '^page: at rest' "$log"
      ;;
    # Projects of another device, before they are downloaded: each has the picture that was sent, and is asked for once.
    projects-elsewhere*)
      grep '^previews: ' "$log" || true
      grep -Fxq 'previews: sent 6 of 6' "$log" && grep -Fxq 'previews: not here 6, with a picture 6, asked 6' "$log"
      ;;
    # The model that was touched last turns, and nothing is drawn once the page is covered. A picture
    # may take the main thread no longer than a screen shows it, at 120 a second.
    turning)
      grep '^spin: ' "$log" || true
      awk '/^spin: seen after/ { ok = $4 < 5000 && $6 > 10 && $13 <= 8000 } END { exit !ok }' "$log" \
        && grep -Eq '^spin: the next one after [0-9]+ ms, first gone: true$' "$log" \
        && grep -Fxq 'spin: goes on: true' "$log" \
        && grep -Fxq 'spin: covered, at rest: true, 0 pictures drawn' "$log"
      ;;
    # A project from the list. The screen is never empty and never comes back with the old model, and the last tap wins.
    list-tapped)
      grep '^opening: ' "$log" || true
      local line
      for line in 'new: never empty, without the old one' 'next: never empty, without the old one' 'back: never empty, without the old one' \
        'two taps, at once: Fluted vase is open, the list too: false' 'two taps, while it opens: Fluted vase is open, the list too: false'; do
        grep -Fxq "opening: $line" "$log" || { echo "opening: not said: $line"; return 1; }
      done
      ;;
    # They come in one go.
    examples)
      grep '^stills: ' "$log" || true
      awk '/^stills: / { ok = $2 > 0 && $2 >= $5 } END { exit !ok }' "$log"
      ;;
    # What Rev0 does not make is refused when it is asked for, and when a model writes it.
    refused)
      grep -Fxq 'refused: Rev0 does not make weapons that work, or parts for them.' "$log" \
        && grep -Fxq 'refused: written true, model as before' "$log"
      ;;
    # An example that already is what was asked for, opened in place of the assistant's work.
    offer) grep -q '^offer: opened Twisted vase, nothing else goes on$' "$log" ;;
    # A candlestick next to the dollhouse, in the room: a mistake changes nothing, it lands as one step, and nothing is in
    # the way of anything.
    room-beside)
      grep '^beside: ' "$log" || true
      grep -Eq '^beside: a mistake: failed, “Candlestick” does not build\. Line [0-9]+' "$log" \
        && grep -Eq '^beside: next to it: “Candlestick” stands right of “Dollhouse”, 40 mm away\. It is 52 × 51\.[0-9]+ × 112 mm\.$' "$log" \
        && grep -Fxq 'beside: after one undo: 1 and 1 files' "$log" \
        && grep -Eq '^beside: another: “Second candlestick” stands left of “Dollhouse”, 20 mm away\.' "$log" \
        && grep -Eq '^beside: moved: “Second candlestick” stands in front of “Candlestick”, 10 mm away\.' "$log" \
        && grep -Fxq 'beside: at the end: 3 and 2 files' "$log"
      ;;
    room-tried-tendons)
      grep '^room-tried: ' "$log" || true
      grep -Eq '^room-tried: [1-9][0-9]* parts are bent$' "$log" && grep -Fxq 'room-tried: after Stop none is' "$log"
      ;;
    # A finger works a joint in the room as it does in the viewer.
    room-worked)
      grep '^room-worked: ' "$log" || true
      grep -Fxq 'room-worked: the elbow moved: true, it is held: true, and the arm stands where it stood: true' "$log"
      ;;
    # A tap names the part, and another one lets go of it.
    room-tapped)
      grep '^room-tapped: ' "$log" || true
      grep -Fxq 'room-tapped: selected Link, named Link · Forearm; selected nothing, named nothing; selected Link, named Link · Forearm' "$log"
      ;;
    # A phone falls onto its stand on the table, and a finger lifts it off.
    room-tried*)
      grep '^room-tried: ' "$log" || true
      grep -Eq '^room-tried: the phone came down by [0-9]+ mm and rests on its stand: true$' "$log" || return 1
      [[ "$1" == room-tried ]] || grep -Fxq 'room-tried: a finger lifts it: true, and the model stands where it stood: true' "$log"
      ;;
    # Messages find their thread by its title, and one for nobody is told as lost.
    # The model said nothing at first, and in the second one never.
    threads-started) grep '^threads: ' "$log" || true; grep -Eq '^threads: answers: [2-9], by the app: 0, blank: 0$' "$log" ;;
    threads-silent) grep '^threads: ' "$log" || true; grep -Eq '^threads: answers: ([2-9]), by the app: \1, blank: 0$' "$log" ;;
    threads-gathered) grep '^threads: ' "$log" || true; grep -Fxq 'threads: messages that went by title: 3' "$log" && grep -Fxq 'threads: their line: 2 threads' "$log" ;;
    threads-marks | threads-search | threads-failed | threads-interrupted | threads-tasks-left | threads-news) grep '^threads: ' "$log" || true; grep -Fxq 'threads: messages that went by title: 3' "$log" && grep -Fxq 'threads: their line: 2 threads' "$log" && grep -Fxq 'threads: stands: failed, idle' "$log" ;;
    threads-lost | threads-steps) grep '^threads: ' "$log" || true; grep -Fxq 'threads: lost: 1, step: A message did not arrive' "$log" ;;
    # What does not build is refused with the reason, and the model stays.
    steps-refused)
      grep '^steps: ' "$log" || true
      [[ "$(grep -c '^steps: .*: true$' "$log")" == 7 ]] || return 1
      ;;
    # What was seen stands in rows, opens as large as the screen, and what was drawn on goes into the next message.
    # What the assistant claims about a model, as the app proved or refused it.
    claims)
      grep '^claims: ' "$log" || true
      local line
      for line in '^claims: PROVED: The 20 mm shaft goes through' '^claims: NOT TRUE: A 20.5 mm shaft goes through' '^claims: PROVED: There is a wall' \
        '^claims: PROVED: It fits a printer' '^claims: PROVED: The pin turns freely' '^claims: NOT DECIDED: The axle goes through'; do
        grep -q "$line" "$log" || { echo "claims: not said: $line"; return 1; }
      done
      ;;
    # How far the triangles of a formula are off it.
    claims-shape)
      grep '^claims: ' "$log" || true
      local line
      for line in '^claims: PROVED: What is printed is the shape' '^claims: NOT TRUE: It is exact to a two-hundredth' '^claims: PROVED: It takes'; do
        grep -q "$line" "$log" || { echo "claims: not said: $line"; return 1; }
      done
      ;;
    # How a door opens, comes off and prints.
    claims-motion)
      grep '^claims: ' "$log" || true
      local line
      for line in '^claims: PROVED: The door opens by' '^claims: NOT TRUE: It opens all the way round' '^claims: NOT TRUE: The door lifts off' \
        '^claims: PROVED: No wall of the door' '^claims: PROVED: The door prints'; do
        grep -q "$line" "$log" || { echo "claims: not said: $line"; return 1; }
      done
      ;;
    pictures*)
      grep '^pictures: ' "$log" || true
      grep -Fxq 'pictures: rows of [3, 1], kept 4' "$log" || return 1
      [[ "$1" == pictures ]] || grep -Fxq 'pictures: shown 2 of 4' "$log" || return 1
      if [[ "$1" == pictures-pulled ]]; then
        # The way back and out again, slowed down.
        cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/picture-*.jpg "$out/" || return 1
        grep -Fxq 'pictures: brought back it stays: true, as large as before: true' "$log" \
          && grep -Fxq 'pictures: pulled away it closes: true, its place is filled: true' "$log" \
          && grep -Fxq 'pictures: open again: true' "$log" || return 1
      fi
      [[ "$1" != pictures-marked ]] || grep -Fxq 'pictures: in the message 1, over it: nothing' "$log"
      ;;
    # From the conversation, from the page of all threads, and after a longer walk: one slide each time, and the way back leads
    # through every place where the person was and through no other.
    threads-hop)
      grep '^hop: ' "$log" || true
      grep -Fxq 'hop: screens 1, 2, slides 1, back to the project' "$log" && grep -Fxq 'hop: screens 2, 3, slides 1, back to all, the project' "$log" \
        && grep -Fxq 'hop: screens 5, 6, slides 1, back to Clasp, all, Spring, Clasp, the project' "$log"
      ;;
    # A long hold on a row of the page shows the system's menu, with the conversation above it.
    threads-held | threads-held-main) grep '^hold: ' "$log" || true; grep -Eq '^hold: (Clasp|Box), menu shown: true$' "$log" ;;
    # Words that are being written come in with every picture, the list goes along with them, and nothing stands below.
    streaming | threads-streaming)
      grep '^stream: ' "$log" || true
      grep -q '^stream: .*, steady: true$' "$log" && grep -Fxq 'stream: it is a message: true' "$log"
      ;;
    streaming-half | threads-streaming-half) grep -Fxq 'stream: half of it: true' "$log" ;;
    # How a thread stands, who may resolve it and whose model it asks, as the app does it (D800 to D817).
    # The coordinator may still be reading its copy of the person's words when the app is closed. Then two were at work.
    threads-states)
      grep '^states: ' "$log" || true
      grep -Fxq 'states: resolving: unseen: idle, asked for: resolved, after new words: idle' "$log" \
        && grep -Fxq 'states: names: 2 threads, told apart: true' "$log" \
        && grep -Fxq 'states: replaced: leads on: true, says so: true, opened again leads nowhere: true, idle' "$log" \
        && grep -Fxq 'states: interrupted: working, then idle, Interrupted, late words: false, marked: true' "$log" \
        && grep -Fxq 'states: stopped here: the thread: working, updates waiting: 1, then 0, They are blue now.' "$log" \
        && grep -Fxq 'states: models: one: auto sonnet auto, only: opus opus opus, one again: opus opus haiku, lifted: opus sonnet haiku, project: haiku sonnet haiku, new: haiku sonnet haiku' "$log" \
        && grep -Fxq 'states: default: changed nobody: true, a new one starts with Opus 5.6, a new project with Sonnet 5.6' "$log" \
        && grep -Fxq 'states: model out: asked 1 time, offers otherModel and resume, not in the conversation: true, then idle, by haiku' "$log" \
        && grep -Exq 'states: closed: Rev0 closed while (this was|2 were) at work\., Interrupted when the app closed, then They tick\.' "$log"
      ;;
    # A thread is in every place where it can stand.
    threads-*) grep -Fxq 'threads: needs_person: Lid; failed: ; working: Clasp; idle: Base; resolved: Feet; Memory: Wall and floor' "$log" ;;
    # On one way through a long conversation, and at its end, each button comes and goes once at most. New words never
    # pull anyone down, and at its end it stays there, also when the phone goes dark or light.
    scrolling) grep '^scroll: ' "$log" || true; [[ "$(grep -c '^scroll: .*, steady: true$' "$log")" == 7 ]] ;;
    # Of a long conversation the last parts are drawn. The earlier ones come above what is in sight and do not move it.
    talk-long) grep '^scroll: ' "$log" || true; [[ "$(grep -c '^scroll: earlier words: .*, steady: true$' "$log")" == 3 ]] ;;
    # What was read in an answer: its bubbles, and in each the blocks with their depth and mark.
    formatting | formatting-lists | formatting-wide | formatting-formulas | formatting-formulas-more)
      grep '^said' "$log" || true
      local line lines
      case "$1" in
        formatting) lines=('said 0: [0 141] [0 table3x6]' 'said 1: # Changed from before [1• 31]' 'said first: The steering wheel has no slider of its own. It follows Steering at exactly 20 to 1, so ±18° at the road wheels gives one full turn each way.') ;;
        formatting-lists) lines=('said 0: # Print it [11. 43] [2• 19] [3◦ 22] [2• 19] [12. 14]' 'said 1: # Still to do [1done 13] [1open 12]' 'said 2: # Good to know [0 quote([0 30] [1• 14])] [0 rule] [0 46]') ;;
        # No formula is seen as it was written, prices stay prices, and a voice says it in words.
        formatting-formulas) lines=('said 1: # Will a strand buckle? [0 27] [0 formula(F crit equals the fraction pi squared E I, over (K L) squared, end of fraction, I equals the fraction pi d to the power 4, over 64, end of fraction)] [0 56] [0 table3x2]') ;;
        formatting-formulas-more) lines=('said 0: [1• 52] [1• 22] [1 formula(the integral from 0 to L of w (x) d x equals the sum from i equals 1 to n of F i)] [0 quote([0 18])] [0 formula(sigma v equals the square root of 1 over 2 [(sigma 1 minus sigma 2) squared plus (sigma 2 minus sigma 3) squared plus (sigma 3 minus sigma 1) squared] is at most the fraction R p 0.2, over S, end of fraction)] [0 formula((x prime; y prime) equals (cos theta minus sin theta; sin theta cos theta) (x; y))]') ;;
        formatting-wide) lines=('said 0: [0 table7x2] [0 code3]') ;;
      esac
      for line in "${lines[@]}"; do grep -Fxq "$line" "$log" || { echo "$1: not read: $line"; return 1; }; done
      grep -Eq '^said: 0 of [0-9]+ beginnings' "$log"
      ;;
    # The core's table of sizes, which the proofs rest on, is the system's.
    styles)
      grep '^styles: ' "$log" || true
      grep -Fxq 'styles: 84 sizes, 0 off' "$log"
      ;;
    # The conversation opens and closes while the assistant works.
    working) grep -q '^working: true, over the model: nothing$' "$log" && grep -q '^activity: Thinking, said in the conversation: false$' "$log" ;;
    working-conversation) grep -q '^working: true, over the model: conversation$' "$log" && grep -q '^activity: Thinking, said in the conversation: true$' "$log" ;;
    # What was asked without a project is in the conversation of the new one from its start.
    started) grep -Fxq 'started: working: true, said: Make a desk tidy with a pen cup and a tray' "$log" ;;
    # More can be written while the assistant works, and waits in sight once it is sent.
    working-typing) grep -Fxq 'working: true, written: And make the cup a little taller' "$log" ;;
    working-waiting) grep -Fxq 'waiting: And make the cup a little taller' "$log" ;;
    # It goes in when the tools have finished, or is the next request, and none is lost.
    follow)
      grep '^follow: ' "$log" || true
      grep -Fxq 'check: The person writes while you work: (Message 2) In blue, please' "$log" \
        && grep -Fxq 'follow: person: Put a lid on the cup / person: In blue, please / assistant: The lid is on, in blue. / person: Say what it weighs / assistant: It weighs 80 g.' "$log" \
        && grep -Fxq 'follow: waiting 0, written again: Never mind this' "$log" \
        && grep -Fxq 'follow: after a stop: The cup is taller.' "$log" \
        && grep -Fxq 'follow: sent now: person: Cut a slot in the tray / assistant: First I measure the tray. / person: Make it round / assistant: The slot is round.' "$log"
      ;;
    # The parameters open while the assistant works.
    working-parameters) grep -q '^working: true, over the model: parameters$' "$log" ;;
    # Stop puts every part back, a change starts it again, and sixteen trials leave nothing behind.
    trial-stopped)
      grep '^trial: ' "$log" || true
      grep -Fxq 'trial: it came to rest, and after Stop every part is back' "$log" \
        && grep -Fxq 'trial: after a change it starts again' "$log" \
        && grep -Fxq 'trial: kept as one step: true, one undo: true' "$log" \
        && grep -Eq '^trial: 16 trials, memory flat: true' "$log"
      ;;
    trial-touched)
      grep '^trial: ' "$log" || true
      grep -Fxq 'trial: it answers as the finger lands: true, and nothing is held yet: true' "$log" && grep -Fxq 'trial: after a rest it is held: true' "$log"
      ;;
    # Whoever looks at a model changes nothing.
    arm-passed)
      grep '^hand: ' "$log" || true
      grep -Fxq 'hand: a finger that passes turns the view: true, changes nothing: true, and is told to hold: true' "$log"
      ;;
    # A tap names the part beside the place, and another one lets go of it. The open parts list has the name already.
    arm-tapped*)
      grep '^tap: ' "$log" || true
      grep -Fxq 'tap: selected Link, named Link · Forearm' "$log" && grep -Fxq 'tap: the name is at the place: true' "$log" \
        && grep -Fxq 'tap: another tap lets go: true, and the name is gone: true' "$log" \
        && grep -Fxq 'tap: two quick taps leave what was: true' "$log" || return 1
      [[ "$1" == arm-tapped ]] || grep -Fxq 'tap: with the list open it is selected: true, and named: false' "$log"
      ;;
    trial-still) grep -Fxq 'trial: it says that nothing falls: true' "$log" ;;
    trial-tendon-pulled) grep -Fxq 'trial: a finger pulls a tendon' "$log" ;;
    trial-tendons) grep -Eq '^trial: [1-9][0-9]* parts are bent' "$log" ;;
    trial-soft) grep -Eq '^trial: [1-9][0-9]* soft parts are bent' "$log" ;;
    # The assistant's own trials: a short stand falls over with the phone, a longer one holds it, and the model stays as it is.
    trial-asked)
      grep '^asked: ' "$log" || true
      cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/asked-*.jpg "$out/" || return 1
      grep -q '^asked: short: IT DOES NOT STAY when it is let go: ' "$log" \
        && grep -Fxq 'asked: nothing changed: true' "$log" \
        && grep -q '^asked: longer: IT STAYS: ' "$log" \
        && grep -Eq '^asked: leaning: IT GOES when the ground leans (19|2[0-3])(\.[0-9]+)?° to the front\.' "$log" \
        && grep -Eq '^asked: pulled: IT GOES at [0-9.]+ N on “Phone, 6\.1 inch”, up\.' "$log" \
        && grep -q '^asked: a wrong name: failed, .*Nothing that moves by itself is called' "$log" \
        && grep -q '^asked: tendons: IT DOES NOT STAY when it is let go: ' "$log" \
        && grep -q '^asked: shown: “Brachialis” was pulled for 2 s and let go, and the person saw it\. It was pulled with ' "$log" \
        && grep -Fxq 'asked: after the pull nothing is held: true, and physics is on: true' "$log" \
        && grep -Eq '^asked: +SOFT PARTS bend' "$log"
      ;;
    # The assistant is sent back until what it changed passes, three times at most, and a turn that ends open says what is open.
    passing)
      grep '^passing: ' "$log" || true
      for line in 'corrected: ends well, left 0, ran made 2, made 5, holds 5, made 8, holds 8' \
        'stubborn: This does not pass: “Thick enough to make”. This has not been checked since the last change: “Holds a full row of books”., left 0, ran ' \
        'hopeless: This has not been checked since the last change: “Holds a full row of books”., left 1, ran made 1, made 4, made 6' \
        'only asked: ends well, left 0, ran ' \
        'eased: This was removed from the checks: “Holds a full row of books”., left 0, ran made 10' \
        'silent: This has not been checked since the last change: “Thick enough to make”, “Holds a full row of books”., left 0, ran ' \
        'with a worker: ends well, ran made 9, holds 9'; do
        grep -Fxq "passing: $line" "$log" || { echo "passing: not said: $line"; return 1; }
      done
      ;;
    # The value under a finger is the one of the result, another model has none of its colours, and nothing is left behind.
    analysis)
      grep '^analysis: ' "$log" || true
      grep -Eq '^analysis: values are read, .*: true$' "$log" \
        && grep -Fxq 'analysis: beside the model the worst spot is marked: true' "$log"
      ;;
    # Each result on the model, then in cuts.
    analysis-results)
      grep -E '^(analysis|check): ' "$log" || true
      cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/analysis-results-*.jpg "$out/" || return 1
      (("$(grep -c '^analysis: picture: ' "$log")" == 3)) \
        && grep -Fxq 'analysis: picture: Stress with 300 N on the front of the shelf. The most is 11.5 MPa. Bending is drawn 200 times larger.' "$log"
      ;;
    # The page of checks. The core counts them, runs only what is due, and gives an undo its results back.
    checks)
      grep '^checks: ' "$log" || true
      grep -Eq '^checks: 5 of 10 checks pass\. 1 fails, ' "$log"
      ;;
    checks-parts)
      grep '^checks: ' "$log" || true
      for line in 'Housing: Passes' 'Bolt: Fails' 'Core: Not complete' 'Cap: Passes so far'; do
        grep -Fxq "checks: $line" "$log" || { echo "checks: not said: $line"; return 1; }
      done
      ;;
    # Nothing made up: the app's own tests of each part, run by themselves.
    checks-real)
      grep '^checks: ' "$log" || true
      grep -Eq '^checks: 18 of 20 checks pass' "$log" && grep -Fxq 'checks: with the model: Heat exchanger with checks.zip' "$log" || return 1
      # The file that goes to somebody else: the model, and over it the layer with its checks.
      cp "$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents/checked.zip" "$out/" || return 1
      unzip -l "$out/checked.zip" | tee "$out/checked.txt"
      grep -q 'model.usdz' "$out/checked.txt" && grep -q 'checks.usda' "$out/checked.txt"
      ;;
    checks-held) grep -Fxq 'hold: Weighs at most 1 kg, menu shown: true' "$log" ;;
    checks-ran)
      grep '^checks: ' "$log" || true
      grep -Eq '^checks: ran 2, ' "$log" && grep -Eq '^checks: after a change of the bolts: bolts-hold, bolts-reach, drop, weight, ' "$log" \
        && grep -Eq '^checks: after an undo: .*, ran 2$' "$log"
      ;;
    checks-shown)
      grep '^checks: ' "$log" || true
      grep -Fxq 'checks: on the model: 300 N on the front of the shelf, the page is closed' "$log"
      ;;
    # Shared twice, and there is one report of it.
    checks-shared)
      grep '^checks: ' "$log" || true
      # The study's own record lies beside it, with its version (D680).
      grep -Fxq 'checks: beside it: ["study.json"], failed, version true, assumed 3, loads true' "$log" \
        && grep -Fxq 'checks: reports: 300 N on the front of the shelf, 3 pictures, open: true' "$log"
      ;;
    # The result as a report: every picture is in it, one limit is kept and one broken, and a second tap writes no second one.
    analysis-report)
      grep -E '^(analysis|report): ' "$log" || true
      # The study's own record lies beside it, with its version (D680).
      grep -Fxq 'analysis: beside it: ["study.json"], failed, version true, assumed 3, loads true' "$log" \
        && grep -Fxq 'analysis: the report “300 N on the front of the shelf” has 3 pictures, and there is one of it: true' "$log" \
        && grep -Fxq 'report: the PDF has its words true, and none of their signs true' "$log"
      ;;
    # The core's own engine, on the question that the example brings. The answer is about 49.5 °C, and has to stay under 105.
    analysis-real)
      grep '^study: ' "$log" || true
      grep -Eq '^study: offered: \[".*"\], Check heat$' "$log" && grep -Eq '^study: 2: Hottest (49|50)(\.[0-9]+)? °C, yes$' "$log"
      ;;
    # The assistant's own checks: a bare plate gets too hot, fins mend it, and only then the question stays in the project,
    # with its answer. An arm that bends little and gives way does not hold.
    analysis-asked)
      grep '^checked: ' "$log" || true
      cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/checked-*.jpg "$out/" || return 1
      grep -Eq '^checked: plate: IT DOES NOT KEEP A LIMIT: Hottest is 26[0-9] °C, and has to be below 105 °C\.$' "$log" \
        && grep -Fxq 'checked: nothing changed: true' "$log" \
        && grep -Eq '^checked: fins: IT KEEPS EVERY LIMIT: Hottest is 5[0-9](\.[0-9])? °C, and has to be below 105 °C\.$' "$log" \
        && grep -Fxq 'checked: kept: ["The chip at 8 W"]' "$log" \
        && grep -Fxq "checked: the project's checks: The chip at 8 W: passed, runs again: false" "$log" \
        && grep -Eq '^checked: arm: IT DOES NOT KEEP A LIMIT: Safety is 0\.[0-9]+ ×, and has to be above 1 ×\.$' "$log" \
        && grep -Eq '^checked: thicker: IT KEEPS EVERY LIMIT: Bending is 0\.[0-9]+ mm, and has to be below 5 mm\.$' "$log" \
        && grep -Fxq "checked: the project's checks: Holds 300 N: passed, runs again: false" "$log" \
        && grep -Eq '^checked: beside it: .*"study\.json".*, passed, version true, assumed [1-9][0-9]*, loads true$' "$log" \
        && grep -Fq 'checked: wrong: failed, It could not be checked. The model has no part called “Lid”' "$log"
      ;;
    analysis-slideshow) grep -Fxq 'analysis: shown 3 of 3' "$log" ;;
    # Each picture is in the step as soon as it was taken, and is not kept a second time.
    analysis-live | analysis-steps)
      grep -E '^(analysis|check): ' "$log" || true
      grep -Fxq 'analysis: while it works: [1, 2, 3], the assistant got the first: true, kept apart: true' "$log" \
        && grep -Fxq 'analysis: seen: Stress, at most 11.5 MPa / Stress with 300 N on the front of the shelf. The most is 11.5 MPa. Bending is drawn 200 times larger.' "$log" || return 1
      [[ "$1" != analysis-steps ]] || grep -Eq '^analysis: in the steps: \["Stress, at most 11.5 MPa", .*, .*\]$' "$log"
      ;;
    analysis-again)
      grep '^analysis: ' "$log" || true
      grep -Eq '^analysis: 12 checks, memory flat: true' "$log" \
        && grep -Fxq 'analysis: after a change the colours are gone: true, and it is offered again: true' "$log"
      ;;
    trial-menu) grep '^hold: ' "$log" || true; grep -Fxq 'hold: title, menu shown: true' "$log" ;;
    trial) grep -Fxq 'trial: turned on from a menu' "$log" ;;
    trial-pulled)
      grep '^trial: how far' "$log" || true
      grep -Fxq 'trial: a finger holds a part' "$log" && grep -Fxq 'trial: how far its joint goes is known: true, and drawn: true' "$log"
      ;;
    # Half a file takes neither the parameters nor their values away.
    arm-broken)
      grep '^broken: ' "$log" || true
      grep -Fxq 'broken: does not build, parameters kept: true' "$log" && grep -Fxq 'broken: whole again, Elbow.position is -70' "$log"
      ;;
    # The zip for debugging holds the project's own files and no others, with its values, and names no other project.
    project-zip)
      grep '^zip: ' "$log" || true
      local zip="$out/debug-zip" inside
      rm -rf "$zip"
      unzip -q "$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents/debug.zip" -d "$zip" || return 1
      inside="$(cd "$zip"/* && find . -type f ! -name thumbnail.png | sed -E 's/[0-9A-F-]{36}/ID/; s/[0-9a-f]{64}/HASH/' | LC_ALL=C sort | tr '\n' ' ')"
      echo "zip holds: $inside"
      [[ "$inside" == './about.json ./project/.agents/pictures/ID.jpg ./project/.agents/team.json ./project/.context/ID.txt ./project/.rev0/conversation.json ./project/.rev0/project.json ./project/.scene/contents/HASH ./project/.scene/copy ./project/.scene/log ./project/.tau/parameters/main.scad.json ./project/main.scad ./project/tau.json ' ]] \
        && grep -Fxq 'zip: Model files: 1; Parameters you changed: 1; Earlier and present versions of its files: 1; Messages in the conversation: 4; Sessions, with their work: 1; Pictures the assistant saw: 1; Context you added: 1; Instructions: For this project' "$log" \
        && grep -q '"77"' "$zip"/*/about.json && grep -Eq ': 77$' "$zip"/*/project/.tau/parameters/main.scad.json \
        && grep -q '(pinned)\\n(another project)\\nMake it wider' "$zip"/*/project/.agents/team.json \
        && ! grep -rq 'Ada' "$zip"
      ;;
    # A project as it was saved before opens with everything in it, though a save that did not end left files beside it. It is
    # taken apart when it is saved, and is the same afterwards. One of a newer version is left as it is.
    project-before)
      grep '^before: ' "$log" || true
      grep -Fxq 'before: opened: Old cup, 77, 2 said, pinned true, It stands on a shelf.' "$log" \
        && grep -Fxq 'before: files: .rev0/conversation.json .rev0/project.json .tau/parameters/main.scad.json main.scad tau.json' "$log" \
        && grep -Fxq 'before: read again: true, the record names nothing: true' "$log" \
        && grep -Fxq 'before: newer: left as it is' "$log"
      ;;
    # Versions are recorded by themselves: not while a finger is on a slider, once for a whole drag, and on closing. Git reads
    # them, and what was said is in none.
    project-versions)
      grep '^versions: ' "$log" || true
      local copy; copy="$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents/versions"
      git -C "$copy" log --reverse --format='%s | %an' HEAD || { ls -a "$copy" "$copy/.git"; return 1; }
      git -C "$copy" ls-tree -r --name-only HEAD
      grep -Fxq 'versions: recorded true, while held false, after it true' "$log" \
        && grep -Fxq 'versions: on closing true' "$log" \
        && git -C "$copy" fsck --strict --full \
        && [ "$(git -C "$copy" log --reverse --format=%s HEAD | head -4 | tr '\n' ';')" = "Start;First version;Change the values;Change the project's description;" ] \
        && [ "$(git -C "$copy" ls-tree -r --name-only HEAD | tr '\n' ' ')" = '.tau/parameters/main.scad.json main.scad tau.json ' ] \
        && ! git -C "$copy" grep -q 'Nobody else' $(git -C "$copy" rev-list HEAD)
      ;;
    # Two devices changed one line: the other device's is shown, and a card has a picture of each.
    project-question) grep -Fxq "versions: asked true, shows the other device's true" "$log" ;;
    # What others changed on GitHub comes into the project, and only what both changed is asked about.
    project-brought)
      grep '^versions: ' "$log" || true
      grep -Fxq 'versions: brought in true, asked false' "$log" && grep -Fxq 'versions: brought in again true, saved true, asked true' "$log"
      ;;
    # A link opens the version it names, straight from GitHub, and one that names nothing says so.
    # Where not everybody may read, the person's own account opens it.
    link | link-private) grep '^link: ' "$log" || true; grep -Fxq 'link: opened Fluted Vase, built' "$log" ;;
    # A project that Tau Cloud has all of can be shared by a link to exactly that version.
    project-linked) grep -Fxq 'link: names the project' "$log" ;;
    # The assistant wrote a report with its own tool, and its PDF has the words and not their signs.
    report | reports) grep '^report: ' "$log" || true; grep -Fxq 'report: the PDF has its words true, and none of their signs true' "$log" ;;
    # A link taken back is gone, the next one is another, and it shows the newest version.
    report-shared) grep '^report: ' "$log" || true; grep -Fxq 'report: shared true, taken back true, again by another link true, at the newest version true' "$log" ;;
    # Every report is in the list once, with who can see it, also one of a project that only another device has.
    artifacts*)
      grep '^report: ' "$log" || true
      grep -Fxq 'report: artifacts: What fits in the tray, private; Making the desk tidy, linkedOlder; What the hinge holds, linked' "$log"
      ;;
    link-refused) grep '^link: ' "$log" || true; grep -Fxq 'link: This version is not on GitHub, or its repository is private.' "$log" ;;
    # A repository's models are found and one opens as a project, straight from GitHub. The link to it opens the same.
    repository) grep -E '^(repository|shared): ' "$log" || true; grep -Fxq 'repository: opened Fluted Vase from main, built' "$log" && grep -Fxq 'shared: opened Fluted Vase, built' "$log" ;;
    settings-github-models) grep '^models: ' "$log" || true; grep -Fxq 'models: found the vase' "$log" ;;
    # The project's row in the list says it too.
    working-list) grep -q '^activity: Thinking, said in the conversation: false$' "$log" ;;
    # Three projects are asked at once. Each goes on without the screen, changes only its own model and gives its memory back.
    together)
      grep '^together: ' "$log" || true
      local line
      for line in 'at work: 2, done: The answer is ready' 'pictures: 3' 'kept on the device: true, back to Auto: true, the same under other defaults: true' 'the same copy: true, still working: true' 'Pencil stand: 100, The answer is ready' \
        'Shelf tidy: 120, The answer is ready' 'Plant pot: 90, The answer is ready' 'the memory is back: true' \
        'opened again: The cup is 100 mm tall now.'; do
        grep -Fxq "together: $line" "$log" || { echo "together: not said: $line"; return 1; }
      done
      ;;
    # The project is there before the assistant has answered, keeps the name it got, and is the only one.
    named*)
      grep '^named: ' "$log" || true
      grep -Fxq 'named: Pencil stand, said 1, still thinking: true' "$log" && grep -Fxq 'named: on the page: true, Thinking' "$log" || return 1
      [[ "$1" == named-working ]] || { grep -Fxq 'named: Pencil stand, The answer is ready' "$log" && grep -Fxq 'named: has a model: true, said 2' "$log"; }
      ;;
    projects-working*) grep -Fxq 'together: at work: 2, done: The answer is ready' "$log" && grep -Fxq 'together: pictures: 3' "$log" ;;
    # What was said reaches the assistant once, corrected, and the voice hears how it ended.
    talk)
      grep '^talk: ' "$log" || true
      grep -qF 'talk: kept person: Make the cup taller. / assistant: How tall? / person: Ten centimetres. / assistant: Ten centimetres, one moment. / person: No, eleven. / assistant: The cup is 110 mm tall now.' "$log" \
        && grep -qF 'talk: {"task":"second","text":"The cup is 110 mm tall now.","type":"say"}' "$log" \
        && grep -qF 'talk: {"task":"third","text":"That was said to somebody else' "$log"
      ;;
  esac
}

if wants phone; then
  views light welcome welcome-more projects preview sidebar examples examples-held examples-tapped model plain composer photos models effort kernels teams selection quick command away paused offer reply reply-parameters reply-conversation talk talk-working working working-parameters working-conversation working-typing working-waiting follow parameters parts conversation settings settings-usage settings-assistant settings-models settings-account settings-privacy settings-about settings-signatures project-general project-setup project-setup-threads project-setup-workers project-usage threads-usage threads-usage-list permission credit no-credit refused licences threads-conversation threads-list threads-open threads-nested threads-tasks threads-work threads-base threads-several threads-resolved threads-working threads-on-hold "${downloads[@]}"
  views light settings-notifications
  views light composer-pictures threads-asked threads-status threads-behind threads-messages threads-message threads-draft threads-pictures threads-forwarded threads-previous
  views light threads-writing threads-model threads-model-new
  views light steps-refused threads-hop threads-states threads-started threads-silent threads-gathered threads-lost threads-steps threads-marks threads-search threads-failed threads-interrupted threads-tasks-left threads-news
  views light threads-left threads-left-chat threads-left-open
  views light no-credit-chat no-credit-typing threads-no-credit threads-no-credit-open
  views light no-credit-coming no-credit-short no-credit-added no-credit-enough
  views light questions-open questions-answered questions-opened questions-agent questions-forwarded questions-passed questions-own
  views light working-list
  views light title-menu title-long title-long-conversation threads-long
fi
if wants work; then
  views light assembly assembly-parameters assembly-parts assembly-copies assembly-shared alone alone-parts alone-copy alone-script engine-parts chess-parts chess-copies chess-steps quadcopter-parts arm arm-moved arm-parameters arm-broken arm-hand trial trial-pulled trial-stopped trial-asked passing analysis analysis-offered analysis-bending analysis-cut analysis-heat analysis-flow analysis-results analysis-slideshow analysis-report analysis-live analysis-steps analysis-again box box-shared vase-shared link link-refused link-private repository analysis-real analysis-asked
  views light assembly-made assembly-way quadcopter-made
  # Copies of a part are one row with their number, from an assembly and from a script.
  grep -Fq 'Parts: Cap × 2, Bolt × 8, Housing, Core.' "$out/assembly-parts-light.log" || failed=1
  # Every part of it says what it is made of, so its weight has no reservation (D338).
  grep -Eq '^weight: Weight: [0-9]+ g\. Every part is counted' "$out/assembly-parts-light.log" || failed=1
  # Cut from blocks it takes more material than it weighs (D358).
  grep -Eq '^weight: Weight: [0-9]+ g\. Making it takes about [0-9.]+ kg of material\.' "$out/assembly-made-light.log" || failed=1
  # A part that the person has made in another way says so, and no other does (D613).
  [[ "$(grep -Ec '^- .*, sheet metal, ' "$out/assembly-way-light.log")" == 1 ]] || failed=1
  # A part that names no material is of the usual one for prints, and its line says that nobody said so (D357).
  grep -Eq '^- .*: PLA, assumed, about [0-9.]+ g$' "$out/quadcopter-made-light.log" || failed=1
  grep -Fq 'demo ready: engine-parts Piston × 8 selected' "$out/engine-parts-light.log" || failed=1
  # A tap on a row shows its parts alone, and the button brings the rest back.
  for line in 'a row: 2, Cap × 2 alone' 'one copy: 1, Cap alone' 'the same again: everything, nothing alone' 'the button: everything, nothing alone'; do
    grep -Fxq "alone: $line" "$out/alone-light.log" || { echo "alone: not said: $line"; grep '^alone' "$out/alone-light.log" || true; failed=1; }
  done
  views light trial-menu
  views light alone-parameters alone-moving
  # A slider that a rule of the model stops, and a target that is out of reach.
  views light handle-parameters
  # That button goes from the panel to the bar when the panel closes, and back when it opens.
  cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/way-back-*.jpg "$out/" || failed=1
  grep '^way back' "$out/alone-moving-light.log" || true
  for line in closed opened pulled; do grep -Fxq "way back: $line: moved, landed" "$out/alone-moving-light.log" || { echo "way back: $line"; failed=1; }; done
  # And from the modules of a single file, whose steps stay below them.
  grep -Fq 'Parts: Board, Rook × 2, Pawn × 8, Knight × 2, Bishop × 2, Queen 1, King 1, Rook × 2, Pawn × 8,' "$out/chess-parts-light.log" || failed=1
  grep -Fq 'demo ready: chess-copies Pawn 3 selected' "$out/chess-copies-light.log" || failed=1
  grep -Fq 'M3 shcs × 16' "$out/quadcopter-parts-light.log" || failed=1
  views light passing
  # RealityKit has to find the body, its weight and the box it rests on.
  grep -Eq '^shared: 1 bodies of 0\.[1-9][0-9]* kg, 1 colliders' "$out/assembly-shared-light.log" || failed=1
  # A hand moves the forearm in one step that undo takes back.
  grep -Eq '^hand: pulled to (-?[0-9.]+), one undo is as written, redo is \1$' "$out/arm-hand-light.log" || failed=1
  grep -Fxq 'hand: how far it goes is drawn, with its stops: true' "$out/arm-hand-light.log" || failed=1
  # The shared file, checked by the tool that comes with macOS. For the eye: a runner without it is no failure.
  cp "$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents/shared.usdz" "$out/" || failed=1
  usdchecker --arkit "$out/shared.usdz" 2>&1 | tee "$out/shared-check.txt" || true
  views light trial-still trial-tendons trial-tendon-pulled trial-soft trial-touched arm-passed arm-tapped arm-tapped-list
fi
if wants dark; then
  views dark welcome welcome-more projects preview sidebar examples examples-held model composer photos models effort kernels quick command away paused offer reply talk parameters parts assembly-parts alone conversation settings settings-usage project-setup project-setup-threads threads-usage permission credit no-credit teams threads-conversation threads-list threads-open threads-nested threads-tasks threads-work threads-base threads-several threads-resolved "${downloads[@]}"
  views dark settings-notifications
  views dark composer-pictures threads-asked threads-status threads-behind threads-messages threads-message threads-draft threads-pictures threads-forwarded threads-previous
  views dark threads-writing threads-model threads-model-new
  views dark steps-refused threads-started threads-silent threads-gathered threads-lost threads-steps threads-marks threads-search threads-failed threads-interrupted threads-tasks-left threads-news
  views dark threads-left-chat
  views dark no-credit-chat threads-no-credit
  views dark no-credit-coming no-credit-added no-credit-enough
  views dark questions-open questions-answered questions-own
  views dark working-conversation working-list working-typing working-waiting
fi
# What the assistant saw: in the list of its work, as large as the screen, drawn on, and while it works.
if wants phone; then views light pictures pictures-shown pictures-alone pictures-pulled pictures-drawing pictures-marked threads-looks; fi
if wants phone; then
  shape=sideways prefix=sideways-
  views light pictures-shown
  shape= prefix=
fi
if wants dark; then views dark pictures pictures-shown pictures-alone pictures-drawing threads-looks; fi
# What the assistant says about a model, proved or refused.
if wants phone; then views light claims claims-shape claims-motion; fi
if wants dark; then views dark claims claims-shape claims-motion; fi
# A project picked up from the list, and its picture where the viewer takes over.
if wants phone; then views light preview-list preview-landed tapped list-tapped turning leaving; fi
if wants dark; then views dark analysis analysis-cut analysis-heat analysis-results analysis-live; fi
if wants dark; then views dark preview-list preview-landed list-tapped turning; fi
# Every check of a model, and the signs in its list of parts.
if wants phone; then views light checks checks-real checks-part checks-test checks-held checks-parts checks-ran checks-shown checks-shared checks-none one-piece-parts one-piece-conversation; fi
if wants dark; then views dark checks checks-test checks-held checks-parts; fi
# The steps of a model and its ideas.
if wants phone; then views light history history-look history-picture history-ideas ideas-at-work compare compare-two compare-kept variants-at-work variants-made variants-chosen things things-open things-turning real-things real-things-page; fi
if wants dark; then views dark history-look compare variants-at-work things things-open real-things-page; fi
# The catalogue of parts: found by words, set, one that is refused beside others that are drawn, an update taken and undone, and
# the list of what to buy. Then the parts of another project, and one that does not go with what is here.
if wants phone; then views light catalogue catalogue-search part-sheet parts-refused parts-newer parts-updated parts-update-undone parts-needed parts-projects parts-theirs parts-clash wood wood-needed wood-shared-out wood-part wood-makers wood-maker; fi
if wants dark; then views dark catalogue part-sheet parts-refused parts-newer parts-needed parts-theirs parts-clash wood-needed wood-shared-out wood-maker; fi
# Every kind of analysis against its known answer.
if wants phone; then views light known-answers; fi
if wants dark; then views dark known-answers; fi
# The search, the filter and the picking of several on the page of projects.
if wants phone; then views light projects-search projects-nothing projects-filter projects-pick; fi
if wants dark; then views dark projects-search projects-pick; fi
# A project the assistant has just made, while it goes on.
if wants phone; then views light started; fi
if wants dark; then views dark started; fi
# Projects of another device that are not downloaded yet.
if wants phone; then views light projects-elsewhere projects-elsewhere-list; fi
if wants dark; then views dark projects-elsewhere projects-elsewhere-list; fi
# Several projects at work at the same time.
if wants phone; then views light together projects-working projects-working-list named named-working; fi
if wants dark; then views dark projects-working projects-working-list; fi
if wants phone; then
  # A phone on its side, where there is hardly any height.
  shape=sideways prefix=sideways-
  views light welcome welcome-more composer photos parameters sidebar-conversation threads-open threads-nested
  views light composer-pictures threads-status threads-draft threads-pictures compare
  views light threads-writing threads-model threads-model-new
  shape= prefix=
fi
# A long hold on a row of the page of threads.
if wants phone; then views light threads-held threads-held-main; fi
if wants dark; then views dark threads-held threads-held-main; fi
# Tables, lists and all else that an answer can have in it, also in a session and before all of it is there.
if wants phone; then
  views light formatting formatting-lists formatting-wide formatting-half formatting-formulas formatting-formulas-more reply-formula threads-table scrolling talk-long
  views light streaming streaming-half threads-streaming threads-streaming-half
  shape=sideways prefix=sideways-
  views light formatting-wide
  shape= prefix=
fi
if wants dark; then views dark streaming-half threads-streaming-half; fi
if wants dark; then views dark formatting formatting-lists formatting-wide formatting-formulas formatting-formulas-more reply-formula; fi
# The choice of what models are designed for.
if wants phone; then views light designs composer-projects composer-tapped composer-left; fi
if wants dark; then views dark designs composer-projects; fi
# Every style of text on every surface.
if wants phone; then views light styles styles-more; fi
if wants dark; then views dark styles styles-more; fi
if wants text; then
  # One of the sizes for people who need large text.
  xcrun simctl ui "$device" content_size accessibility-extra-large
  prefix=large-text-
  views light styles
  views light pictures pictures-shown pictures-drawing threads-looks
  views light claims
  views light threads-held threads-held-main
  views light title-long title-long-conversation threads-long
  views light formatting formatting-lists formatting-wide formatting-formulas
  views light welcome welcome-more projects examples model composer models quick command away offer reply-parameters talk-working working-conversation working-typing working-waiting follow parameters parts alone-parts conversation settings settings-usage project-setup project-setup-threads threads-usage permission credit no-credit teams threads-conversation threads-list threads-open threads-nested threads-tasks threads-work threads-base threads-several threads-resolved "${downloads[@]}"
  views light settings-notifications
  views light things history-look history-ideas compare
  views light real-things-page catalogue catalogue-search part-sheet parts-refused parts-newer parts-needed parts-clash wood-needed wood-shared-out wood-part wood-maker
  views light known-answers
  views light composer-pictures threads-asked threads-status threads-behind threads-messages threads-message threads-draft threads-pictures threads-forwarded threads-previous
  views light threads-writing threads-model threads-model-new
  views light threads-started threads-silent threads-gathered threads-lost threads-steps threads-marks threads-search threads-failed threads-interrupted threads-tasks-left threads-news
  views light threads-left-chat
  views light no-credit-chat no-credit-typing threads-no-credit threads-no-credit-open
  views light no-credit-coming no-credit-short no-credit-added no-credit-enough
  views light questions-open questions-answered questions-own
  views light working-list projects-working
  views light settings-flags project-zip settings-github project-github
  prefix=
  prefix=large-text- views light projects-search projects-pick artifacts
  prefix=large-text- views light alone alone-parameters
  prefix=large-text- views light composer-projects
  prefix=large-text- views light trial trial-menu
  prefix=large-text- views light analysis analysis-cut analysis-results analysis-live
  prefix=large-text- views light checks checks-test checks-parts checks-ran one-piece-parts
  prefix=large-text- views light bench bench-refused bench-moving bench-over bench-install bench-choose
  xcrun simctl ui "$device" content_size large
  # Button Shapes, where the system draws a shape of its own behind a button that has no style.
  xcrun simctl spawn "$device" defaults write com.apple.Accessibility ButtonShapesEnabled -bool true
  prefix=button-shapes-
  views light designs
  views light projects-search projects-pick
  views light projects model composer photos kernels reply parameters parts settings
  views light composer-pictures threads-status conversation threads-list threads-open
  grep -h '^button shapes:' "$out/button-shapes-model-light.log" 2> /dev/null || true
  prefix=
  xcrun simctl spawn "$device" defaults delete com.apple.Accessibility ButtonShapesEnabled || true
fi
if wants use; then
  # A model made with a library from inside the app, and what the assistant reads about one of its modules.
  shoot library light || failed=1
  grep '^library: In BOSL2/screws.scad' "$out/library-light.log" || failed=1
  # The assistant's loop on a model with a planted fault: what it was told, and the pictures it was shown.
  shoot check light || failed=1
  cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/check-*.jpg "$out/" || failed=1
  cat "$out/check-light.log"
  grep -q '^check: 0 replies left, problem: none' "$out/check-light.log" || failed=1
  grep -q '^kernel: solids$' "$out/check-light.log" || failed=1
  # The same loop with a list of features, as a model on the device gives it, and what such a model is sent.
  shoot device light || failed=1
  grep '^device: ' "$out/device-light.log" || failed=1
  grep -q '^check: 0 replies left, problem: none' "$out/device-light.log" || failed=1
  grep -q '^device: what was said here goes to Tau: false, to a model here: true$' "$out/device-light.log" || failed=1
  grep -q '^device: without Tau: Sign in' "$out/device-light.log" || failed=1
  # Every example opens, builds without a complaint and has its picture taken; an exact one is written as STEP too.
  shoot samples light 1200 || failed=1
  keep_samples
  cat "$out/samples-light.log"
  # Every part of the catalogue is added to a project, built, and drawn for its place in the list. That takes a while, so it is
  # done when one of them has no picture yet. After a change of a part it is asked for by its name.
  if undrawn; then
    shoot part-pictures light 3600 || failed=1
    keep_part_pictures
    cat "$out/part-pictures-light.log"
  fi
fi
if wants speed; then
  # The Speed page: a slider is moved, every example is timed, and the report is the one a person would share.
  shoot speed light || failed=1
  cat "$out/speed-light.log"
  grep -Eq '^speed: ([0-9]+) of \1 timed, 0 failed' "$out/speed-light.log" || failed=1
  # Two examples with both kernels, step by step.
  grep -q '^kernels: Done$' "$out/speed-light.log" || failed=1
  # An analysis on the graphics processor, against the same on the processor.
  grep -q '^Heat: .* at the end$' "$out/speed-light.log" || failed=1
fi
# A link to a project that Tau Cloud keeps, in its settings.
if wants phone; then views light project-linked; fi
if wants dark; then views dark project-linked; fi
# The flag, the row it adds to a project's settings, and what the zip says about itself.
if wants phone; then views light settings-flags project-debug project-zip project-before project-versions project-question project-brought reports report report-shared artifacts artifacts-other settings-github settings-github-new settings-github-models project-github; fi
if wants dark; then views dark project-zip project-question report-shared artifacts settings-github; fi
# A board on the desk, and the sheet that puts Rev0 on one.
if wants phone; then views light bench bench-none bench-refused bench-moving bench-over bench-stopped bench-install bench-choose bench-installed bench-late bench-not-in-build; fi
if wants dark; then views dark bench bench-refused bench-moving bench-over bench-choose; fi
# The second page of the model list, and the list for one project.
if wants phone; then views light more-models models-project; fi
if wants hard; then
  # Hard use, for memory that only grows (App/App/Stress.swift). Then the system's own search for lost memory, for the eye.
  running() { xcrun simctl spawn "$device" launchctl list | awk -v app="$bundle" 'index($3, app) { print $1; exit }'; }
  # Where the time goes while a slider is dragged.
  (
    for _ in $(seq 240); do grep -q '^stress: start' "$out/stress-light.log" 2> /dev/null && break; sleep 0.5; done
    sleep 3
    sample "$(running)" 5 -file "$out/sample.txt" > /dev/null 2>&1
  ) &
  sampling=$!
  shoot stress light 480 || failed=1
  wait "$sampling" || true
  cat "$out/stress-light.log"
  pid="$(running)" || true
  leaks "$pid" > "$out/leaks.txt" 2>&1 || true
  vmmap --summary "$pid" > "$out/memory.txt" 2>&1 || true
  heap "$pid" > "$out/objects.txt" 2>&1 || true
  grep -E "leaks for|^Physical" "$out/leaks.txt" || true
fi
if wants work; then
  # One build turns into the next: pictures on the way, and how far each is from the one before it.
  shoot glide light || failed=1
  mkdir -p "$out/glides"
  cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/glide-*.jpg "$out/glides/" || failed=1
  grep '^glide' "$out/glide-light.log" || failed=1
  # The assistant puts an assembly together from files. The app's own words say whether undo and saving kept up.
  shoot build light || failed=1
  cp "$(xcrun simctl get_app_container "$device" "$bundle" data)"/Documents/build-*.jpg "$out/" || failed=1
  cat "$out/build-light.log"
  grep -q '^check: 0 replies left, problem: none' "$out/build-light.log" || failed=1
  grep -q '^build: undo works, files kept' "$out/build-light.log" || failed=1
  # Two workers change different files of one assembly at the same time, and a thread asks the person.
  shoot team light || failed=1
  grep '^team: ' "$out/team-light.log" || failed=1
  # The assistant of a team measures the model and leaves its change to the others. The core proves the rule, and this is the app.
  grep -Fxq 'team: the assistant of a team can change the model: false, was refused it: true, measures it: true, effort: low' "$out/team-light.log" || failed=1
  grep -Fxq 'team: every agent reads the memory and all but helpers write it: true, every session has a task list: true' "$out/team-light.log" || failed=1
  grep -Fxq 'team: the assistant alone remembers: Green like moss, as the person chose.' "$out/team-light.log" || failed=1
  # Solo reaches the threads there are, nobody takes back what another agent changed after them, and a thread that is asked
  # to take something back later still can.
  grep -Fxq 'team: alone beside a thread: took back its own: true, left what came after: true, the thread: The rim fits., took back its own later: true' "$out/team-light.log" || failed=1
  # A thread knows what it did in its last turn, one that nobody uses is resolved, and a full memory says what it drops.
  grep -Fxq 'team: a thread recalls its file: true, its measurement: true' "$out/team-light.log" || failed=1
  grep -Fxq 'team: after a week: unseen stays: true, seen is resolved: true, reopened stays: true' "$out/team-light.log" || failed=1
  grep -Fxq 'team: memory: long text kept: true, read: true, old one read: true, pinned named: true, not named: true, cut short takes nothing away: true, entries: 42' "$out/team-light.log" || failed=1
  grep -Fxq 'team: full disk: held: true, written later: true' "$out/team-light.log" || failed=1
  grep -Fxq 'team: both parts changed: true, workers left: 0, answer: The stand has thicker feet and taller posts.' "$out/team-light.log" || failed=1
  grep -Fxq 'team: after the answer: The lid is round, as you asked.' "$out/team-light.log" || failed=1
  # A closed thread and a finished worker go on when they are written to, and no second session appears.
  grep -Fxq 'team: went on: Lid, Plate, Posts, lid: It is 4 mm thick., plate: The plate is 10 mm thick., answer: The lid is thicker too.' "$out/team-light.log" || failed=1
  # A question goes to whoever can answer it, and what the person wants is never decided for them.
  grep '^question: ' "$out/team-light.log" || failed=1
  grep -Fxq 'question: a fact: 3 mm, shown to the person: false' "$out/team-light.log" || failed=1
  grep -Fxq 'question: nobody knows: with the person: true, shown to the person: true' "$out/team-light.log" || failed=1
  grep -Fxq 'question: what the person wants: left to them: true, from their words: Sharp' "$out/team-light.log" || failed=1
  grep -Fxq 'question: decided otherwise: Round, then: The corners are round now.' "$out/team-light.log" || failed=1
  grep -Fxq "question: the assistant's own: One stand, or two?, then: Two stands it is., left open: false" "$out/team-light.log" || failed=1
  grep -Fxq 'question: alone: Which color?, answered: Something like moss, then: It is green now.' "$out/team-light.log" || failed=1
  # What the person stopped stays stopped until they speak again.
  grep -Fxq 'team: stopped by the person: left alone: true, then: It is 5 mm thick., lids: 1' "$out/team-light.log" || failed=1
  # The main conversation reads what is written in a session, and speaks only when it moved something.
  grep -Fxq 'team: copies: quiet: true, moved: The color has a session of its own. / The posts are red.' "$out/team-light.log" || failed=1
  grep -Fxq 'team: sent now: person: Make the lid flat / assistant: I make the lid flat. / person: Blue, please / assistant: The lid is flat and blue.' "$out/team-light.log" || failed=1
fi
if wants room; then
  # The camera's colours come through as they are.
  shoot room-camera light || failed=1
  grep -A9 '^room-camera: \|^Work on a picture\|^Refreshes of the room' "$out/room-camera-light.log" || true
  awk '/^room-camera: camera colour/ { ok = ($4-188)^2 < 10 && ($5-107)^2 < 10 && ($6-79)^2 < 10 } END { exit !ok }' "$out/room-camera-light.log" ||
    { echo "The room changes the camera's colours"; failed=1; }
  awk '/^room-camera: arm colour/ { ok = $4 > 90 && $4 > $6 + 40 } END { exit !ok }' "$out/room-camera-light.log" ||
    { echo 'The model has no light in the room'; failed=1; }
  # A room whose picture is almost black lights the model nearly as well, and one lamp does not take all of the light.
  shoot room-dim light || failed=1
  grep '^room-camera: arm colour' "$out/room-dim-light.log" || failed=1
  awk '/^room-camera: arm colour/ { ok = $4 > 160 } END { exit !ok }' "$out/room-dim-light.log" ||
    { echo 'A dim room leaves the model dark'; failed=1; }
  grep -q '^Last picture turned: ' "$out/room-camera-light.log" || { echo 'The room shows nothing between two camera pictures'; failed=1; }
  # Parts that look alike are drawn together, and nobody can tell: the pictures are the same as of parts drawn one by one.
  for view in room-many room-alike; do
    shoot "$view" light || failed=1
    grep "^$view: " "$out/$view-light.log" || failed=1
    awk -v name="^$view: (together and apart|apart and together): " '$0 ~ name { count++; if ($(NF-5) > 0.5 || $(NF-3) > 0.5) bad = 1 } END { exit count != 2 || bad }' "$out/$view-light.log" ||
      { echo "$view: parts look different when they are drawn together"; failed=1; }
  done
  awk '/^room-many: (together|together again|one selected|none selected): / { count++; if ($(NF-1) * 4 > $(NF-4)) bad = 1 } END { exit count != 4 || bad }' "$out/room-many-light.log" ||
    { echo 'The room draws an engine part by part'; failed=1; }
  awk '/^room-alike: together: / { ok = $(NF-1) <= $(NF-4) - 2 } END { exit !ok }' "$out/room-alike-light.log" ||
    { echo 'Two parts with one picture are not drawn together'; failed=1; }
  # The arm on a floor, worked by hands. Nothing but a finger or the floor may move its foot.
  shoot room-check light || failed=1
  grep '^room: ' "$out/room-check-light.log" || failed=1
  stands() { grep -Eq "^room: $1: stands at $2, $3 %$" "$out/room-check-light.log" || { echo "In the room: $1"; failed=1; }; }
  place="$(sed -nE 's/^room: floor: stands at (.*), 100 %$/\1/p' "$out/room-check-light.log")"
  read -r east up south <<< "${place:-0 0 0}"
  grep -q '^room: no floor: hangs' "$out/room-check-light.log" || failed=1
  stands 'restless floor' "$place" 100
  stands 'arm swung out' "$place" 100
  stands 'candlestick beside' "$place" 100
  grep -Fxq 'room: 2 things, and the arm moved 0 mm' "$out/room-check-light.log" || { echo 'In the room: the arm moved for the candlestick'; failed=1; }
  stands 'floor found 20 mm lower' "$east $((up - 20)) $south" 100
  stands 'anchor corrected by 10 mm' "$((east + 10)) $((up - 20)) $south" 100
  stands 'pinched with the size locked' "$((east + 10)) $((up - 20)) $south" 100
  stands 'hardly pinched' "$((east + 10)) $((up - 20)) $south" 100
  stands pinched "$((east + 10)) $((up - 20)) $south" 200
  views light room room-bright room-entering room-left room-parameters room-parts room-house room-beside room-tried room-tried-pulled room-tried-tendons room-worked room-tapped room-gliding room-glided
  # Stopped first: a simulator that shuts down takes the graphics away while RealityKit draws, then kills the app for
  # not answering and writes that down as a crash.
  xcrun simctl terminate "$device" "$bundle" || true
  xcrun simctl shutdown "$device"
fi
if wants ipad; then
  start iPad Pro
  shown=
  prefix=ipad-
  views light designs composer-projects composer-tapped composer-left
  views light projects-search projects-pick settings-github
  views light welcome welcome-more projects examples model composer photos models
  views light kernels reply-parameters parameters parts conversation settings settings-usage settings-assistant settings-models project-setup threads-usage permission credit "${downloads[@]}" assembly-parts alone-parts room room-parameters sidebar sidebar-conversation teams threads-conversation threads-list threads-open threads-nested threads-tasks threads-work threads-base threads-several threads-resolved threads-working threads-on-hold
  views light composer-pictures threads-asked threads-status threads-behind threads-messages threads-message threads-draft threads-pictures threads-forwarded threads-previous
  views light threads-writing threads-model threads-model-new
  views light threads-started threads-silent threads-gathered threads-lost threads-steps threads-marks threads-search threads-failed threads-interrupted threads-tasks-left threads-news
  views light threads-left threads-left-chat threads-left-open
  views light no-credit-chat no-credit-typing threads-no-credit threads-no-credit-open
  views light no-credit-coming no-credit-short no-credit-added no-credit-enough
  views light questions-open questions-answered questions-own
  views light projects-working list-tapped formatting formatting-wide
  views light things things-open real-things real-things-page catalogue catalogue-search part-sheet parts-refused parts-updated parts-needed parts-projects parts-theirs parts-clash history-ideas compare
  views light analysis analysis-cut analysis-results analysis-live
  views light checks checks-part checks-test checks-parts
  views light bench bench-moving bench-over bench-choose
  views dark projects sidebar
  views light threads-held threads-held-main

  # The slideshow, where the row at its top has room to spare.
  views light pictures-shown pictures-drawing

  # Beside another app: with room for one column, and as narrow as a phone.
  shape=678x900 prefix=ipad-678-
  views light parameters parts sidebar threads-open threads-nested title-long
  # On its side there is room for the sessions, the model and the open session.
  shape=1194x834 prefix=ipad-sideways-
  views light threads-conversation threads-open threads-nested projects model kernels composer-tapped parameters threads-list title-long
  # The largest iPad on its side, where each column has the most room.
  shape=1366x1024 prefix=ipad-wide-
  views light parameters assembly-parts conversation sidebar-conversation threads-beside threads-beside-open threads-open threads-nested room-parameters history-ideas
  views dark threads-beside-open
  shape=507x900 prefix=ipad-507-
  views light composer parameters composer-tapped composer-left
  # In a window of every width. A share of the list has only some of them.
  for log in "$out"/ipad-*composer-tapped-light.log; do
    [[ ! -e "$log" ]] || opened "$log" || { echo "$log: the card did not open"; failed=1; }
  done
  # The list and the panel stand beside the model, and both their rows were measured against its bar (D1110).
  for log in "$out"/ipad-wide-parameters-light.log "$out"/ipad-sideways-parameters-light.log; do
    [[ ! -e "$log" ]] || grep -Fxq 'columns: 2 rows beside the bar' "$log" || { echo "$log: the rows were not measured"; failed=1; }
  done
  for log in "$out"/ipad-*composer-left-light.log; do
    [[ ! -e "$log" ]] || left "$log" || { echo "$log: the card did not go back to rest"; failed=1; }
  done
  xcrun simctl terminate "$device" "$bundle" || true
fi
# What a draft pull request asks for. A name that is in no list would be photographed as the model, so it is a mistake.
if [[ "$part" == named ]]; then
  read -ra named <<< "${VIEWS:-}"
  known=" $(grep -E '^ *(if wants [a-z]+; then )?(prefix=[a-z-]+ )?(views|shoot) |^downloads=' "$0" | tr -c 'a-z0-9-' ' ') "
  for view in "${named[@]}"; do
    [[ "$known" == *" $view "* ]] || { echo "There is no view called $view"; exit 1; }
  done
  views light "${named[@]}"
  if [[ " ${named[*]} " == *" samples "* ]]; then keep_samples; fi
  if [[ " ${named[*]} " == *" part-pictures "* ]]; then keep_part_pictures; fi
  views dark "${named[@]}"
  xcrun simctl ui "$device" content_size accessibility-extra-large
  prefix=large-text-
  views light "${named[@]}"
  prefix=
fi
if [[ "$part" == store ]]; then
  # A few more than the App Store page needs. A new iPad starts slowly, so the list stays short.
  store=(welcome projects conversation parameters arm-hand assembly-parts settings-models)
  prefix=store-iphone-
  views light "${store[@]}"
  xcrun simctl shutdown "$device"
  # No Mac comes with every size, and the smaller iPad Pro is not taken.
  type="$(xcrun simctl list devicetypes | grep -E '^iPad (Pro|Air).*13-inch' | tail -1 | sed -E 's/.*\((com[^)]*)\).*/\1/')"
  device="$(xcrun simctl create 'Store iPad' "$type")"
  boot
  xcrun simctl install "$device" "$app"
  shown=
  prefix=store-ipad-
  views light "${store[@]}"
  xcrun simctl terminate "$device" "$bundle" || true
fi
cat "$out"/*.log | grep -E "^(demo|shared|turntable|turning)" | sort -u || true
if ls ~/Library/Logs/DiagnosticReports/RevZero*.ips > /dev/null 2>&1; then
  cp ~/Library/Logs/DiagnosticReports/RevZero*.ips "$out/"
  failed=1
fi
exit "$failed"
