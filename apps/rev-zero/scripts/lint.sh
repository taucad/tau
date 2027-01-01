#!/usr/bin/env bash
# The rules in AGENTS.md that a search can check. A justified exception ends its line with
# `// lint: allow <reason>`.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
failed=0

forbid() {
  local pattern="$1" reason="$2"
  shift 2
  local found
  found="$(grep -rnE "$pattern" "$@" | grep -v 'lint: allow' || true)"
  if [[ -n "$found" ]]; then
    printf '%s\n%s\n\n' "$reason" "$found"
    failed=1
  fi
}

swift=(--include=*.swift App)
rust=(--include=*.rs core/src)

# SwiftUI resolves such a colour on its drawing thread, and Swift stops the app when the closure belongs to the main actor.
if grep -rnE 'UIColor( |\()\{|dynamicProvider:' "${swift[@]}" | grep -vE '@Sendable|extension UIColor'; then
  printf 'A colour that depends on light and dark needs a closure that is @Sendable.\n\n'
  failed=1
fi
forbid 'fatalError|preconditionFailure|try!|as!|[A-Za-z_)\]]!([ .,)]|$)' 'Never crash on purpose: throw, or return.' "${swift[@]}"
forbid '@unchecked Sendable|nonisolated\(unsafe\)' 'Shared state belongs to an actor or the main actor.' "${swift[@]}"
forbid '(^|[^A-Za-z])print\(|NSLog' 'Use Logger.' "${swift[@]}"
forbid 'import (XCTest|Testing)' 'No unit tests: prove the rule in core/proofs (AGENTS.md).' "${swift[@]}"
forbid '#\[(cfg\(test\)|test)\]' 'No unit tests: prove the rule in core/proofs (AGENTS.md).' "${rust[@]}" core/proofs/src
forbid '\.unwrap\(\)|\.expect\(|panic!|todo!' 'The core returns errors; it does not panic.' "${rust[@]}"
forbid 'v1/llm|sealRequest\(' 'Every conversation goes out through Gateway.reply, where the core puts it right first (core/src/sealing.rs).' "${swift[@]}" --exclude=Gateway.swift
forbid 'content": \.array\((answer|reply)\.content' 'An answer goes into the conversation as Reply.message, which says what it was made under.' "${swift[@]}"
forbid 'import (WebKit|JavaScriptCore)' 'Native only: no web view and no JavaScript.' "${swift[@]}"
forbid '[^A-Za-z]Button\(.*systemImage: "xmark"|RoundButton\(.*symbol: "xmark"|placement: \.(confirmationAction|cancellationAction)' 'The way out of a sheet or panel is at its top left: use .closes or PanelHeader (App/DesignSystem/Closing.swift).' "${swift[@]}"
forbid 'waitUntilCompleted' 'The main thread never waits for the graphics processor: take onFinish (App/Viewer/Renderer.swift).' "${swift[@]}"
forbid '(document|document\?)\.project\.' 'Every step of a slider changes the project, and lays out again what read it: take document.about.' --include=*.swift App/Screens App/Viewer App/AR
forbid 'in: [a-z.]*document\?\.project\)' 'Views ask this too, and would follow every step of a slider: take document.about.' "${swift[@]}"
forbid 'quietLine\(\)|ActivityRow\(|LiveWork\(' 'A line of the app between messages is a TalkPart with a TalkLine, and line_form in the core says whether it may have words (DESIGN.md, Marks and lines of sessions).' "${swift[@]}" --exclude=Talk.swift --exclude=TrafficViews.swift --exclude=WorkViews.swift --exclude=ConversationPanel.swift --exclude=Sessions.swift
forbid 'Rev[ ]Zero' 'The name is written Rev0.' App content project.yml docs README.md AGENTS.md

# What the system lifts to open a menu is cut to a picture, and glass in that loses its edge (D579).
forbid 'glassEffect\(|GlassEffectContainer|buttonStyle\(\.glass|GlassButtonStyle' 'Glass is drawn with .glass(in:), which keeps it out of what a menu lifts (App/DesignSystem/Lifted.swift).' "${swift[@]}" --exclude=Lifted.swift
forbid '(^|[^A-Za-z.])Menu *(\{|\(content|$)|\.contextMenu *(\{|\()|configuration\.label.*\.glass\(' 'A menu opens from a MenuButton or .holdMenu, whose face is lifted without glass (App/DesignSystem/Lifted.swift).' "${swift[@]}" --exclude=Lifted.swift

# Words for an empty page were drawn over rows, and a wheel stood on a line of words and not in its middle (D790).
forbid 'ContentUnavailableView' 'What an empty page says is a Vacancy, which Filled draws in place of the rows and never over them (App/DesignSystem/Filled.swift).' "${swift[@]}" Mac --exclude=Filled.swift
forbid 'overlay *(\([^)]*\))? *\{ *if [^{]*(isEmpty|== nil)|ProgressView\(\)' 'A page is empty, or has rows, or is still looking: use Filled. A wheel is a Wheel, which stands level with words (App/DesignSystem/Filled.swift).' "${swift[@]}" Mac
forbid '\.listStyle\(\.plain\)' 'A list on the page itself takes .plainRows, which keeps its first row clear of the bar (App/DesignSystem/Filled.swift).' "${swift[@]}" Mac

# The system lets a title that is too wide go on beneath the buttons beside it (D579).
forbid 'placement: *\.principal' 'A title of our own goes into the bar with .barTitle, which keeps it between the buttons (App/DesignSystem/Rows.swift).' "${swift[@]}" Mac

# A second row of buttons stood beneath the system's, which went on over the panel beside the model (D1110).
forbid 'PanelHeader\(|\.topRow\(\)|\.inspector\(' 'A column beside the model has one row, which top_rows in the core describes: see PanelColumn and .headed (DESIGN.md, Columns).' "${swift[@]}" --exclude=Closing.swift --exclude=Rows.swift --exclude=PanelColumn.swift --exclude=Sessions.swift --exclude=ProjectList.swift --exclude=Slideshow.swift

# A text says what it is for, and the core picks its size, weight and colour.
styled=()
while IFS= read -r file; do styled+=("$file"); done < <(
  find App -name '*.swift' ! -path App/DesignSystem/Styled.swift | sort
)
forbid '\.font\(|\.fontWeight\(|foregroundStyle\(.*\.(secondary|tertiary)|placeholderText' \
  'Say what the text is for with .styled or .mark (App/AGENTS.md).' /dev/null "${styled[@]}"
forbid 'cornerRadius: *[1-9]|primary\.opacity|Color\.(orange|gray|secondary)' \
  'Corners, lines and fills are in Theme, and the core picks them (Corner and Shade in style.rs).' /dev/null "${styled[@]}"

# What words stand on is in the assets, and the core checks that they can be read there. Both have to say the same.
for pair in Canvas:Canvas Card:Card Person:PersonBubble Assistant:AssistantBubble; do
  core="$(grep -E "Ground::${pair%%:*} => " core/src/protocol/style.rs | grep -oE '0x[0-9A-F]{2}' | tr '\n' ' ')"
  asset="$(jq -r '[.colors[].color.components | .red, .green, .blue] | join(" ") + " "' "App/Resources/Assets.xcassets/${pair##*:}.colorset/Contents.json")"
  if [[ -z "$core" || "$core" != "$asset" ]]; then
    printf '%s: the colour in the assets and in core/src/protocol/style.rs differ.\n%s\n%s\n\n' "${pair##*:}" "$asset" "$core"
    failed=1
  fi
done

# Every decision is made in the core (D300). A file that draws nothing and speaks to no service of the system can only
# decide something, so there is no new one. scripts/logic.txt names those from before; it only gets shorter.
shell='^import (struct |class |enum |func )?(SwiftUI|UIKit|AppKit|QuartzCore|Metal|MetalKit|RealityKit|ARKit|AVFoundation|Speech|PhotosUI|QuickLook|PDFKit|ImageIO|CoreGraphics|CoreVideo|CoreBluetooth|CryptoKit|Security|AuthenticationServices|StoreKit|BackgroundTasks|UserNotifications|Network|FoundationModels|MLX[A-Za-z]*|Decider|DeviceModels|Darwin|UniformTypeIdentifiers|Combine|WidgetKit|ActivityKit|AppIntents)'
now="$(grep -rLE "$shell" --include=*.swift App | sort)"
known="$(grep -v '^#' scripts/logic.txt | sort)"
new="$(comm -23 <(echo "$now") <(echo "$known"))"
gone="$(comm -13 <(echo "$now") <(echo "$known"))"
if [[ -n "$new" ]]; then
  printf 'A decision belongs in core/src/protocol, with its proof (AGENTS.md). These files hold nothing but decisions:\n%s\n\n' "$new"
  failed=1
fi
if [[ -n "$gone" ]]; then
  printf 'These hold no decisions any more, so take them out of scripts/logic.txt:\n%s\n\n' "$gone"
  failed=1
fi
# CI has the commit before, and with it the list as it was.
if before="$(git show HEAD^1:./scripts/logic.txt 2> /dev/null)"; then
  added="$(comm -13 <(grep -v '^#' <<< "$before" | sort) <(echo "$known"))"
  # One that was there before, and has given up its last service of the system, was never seen to decide until now.
  added="$(while IFS= read -r file; do [[ -z "$file" ]] || git cat-file -e "HEAD^1:./$file" 2> /dev/null || echo "$file"; done <<< "$added")"
  if [[ -n "$added" ]]; then
    printf 'scripts/logic.txt only gets shorter. These are new in it:\n%s\n\n' "$added"
    failed=1
  fi
fi

# Two types or two functions that cross to Swift under one name do not link, and `cargo check` does not see it. Only the
# build of the library does, which takes minutes.
twice="$(find core/src -name '*.rs' -exec awk '
  /^[[:space:]]*(#\[|\/\/\/)/ { marks = marks $0; next }
  /^[[:space:]]*pub (enum|struct) / && marks ~ /uniffi::(Enum|Record|Object|Error)/ { sub(/^ */, ""); split($3, name, /[^A-Za-z0-9_]/); print "type " toupper(name[1]) }
  /^[[:space:]]*pub fn / && marks ~ /uniffi::export/ { sub(/^ */, ""); split($3, name, /[^A-Za-z0-9_]/); print "function " toupper(name[1]) }
  { marks = "" }
' {} + | sort | uniq -d)"
if [[ -n "$twice" ]]; then
  printf 'The core gives Swift two things of one name:\n%s\n\n' "$twice"
  failed=1
fi

# A rule without a proof is an opinion. Its proofs are in a file of the same name, or its own first lines say where.
while IFS= read -r file; do
  grep -qs 'kani::proof' "core/proofs/src/$file" && continue
  place="$(sed -n '/^\/\/!/!q;p' "core/src/protocol/$file" | grep -oE 'Proved in `[^`]+`' | cut -d'`' -f2 || true)"
  [[ -n "$place" && -e "core/$place" ]] && continue
  printf 'core/src/protocol/%s has no proofs in core/proofs/src/%s.\n\n' "$file" "$file"
  failed=1
done < <(cd core/src/protocol && find . -name '*.rs' ! -name mod.rs | sed 's|^\./||' | sort)

# Elsewhere in the core a rule can hide in what reads, writes or asks. A new file there is read by the proofs too, or its first
# lines say why there is nothing to prove, or name the Lean file that proves it and the example in CI that compares the two.
# core/proofs/unproved.txt names those from before; it only gets shorter.
proved="$(grep -oE 'path = "\.\./\.\./src/[^"]+' core/proofs/src/lib.rs | sed 's|.*src/||')"
loose="$(cd core/src && find . -name '*.rs' ! -path './protocol/*' ! -name lib.rs | sed 's|^\./||' | sort | while IFS= read -r file; do
  grep -qxF "$file" <<< "$proved" && continue
  grep -qxF "${file%%/*}/mod.rs" <<< "$proved" && continue
  first="$(sed -n '/^\/\/!/!q;p' "$file")"
  grep -q 'Nothing here decides' <<< "$first" && continue
  read -r lean example <<< "$(sed -nE 's/.*Proved in `(specs\/[^`]+\.lean)`, and compared by the example `([a-z_]+)`.*/\1 \2/p' <<< "$first")"
  [[ -n "$lean" && -e "../../$lean" && -e "../examples/$example.rs" ]] && grep -q "example $example" ../../../../.github/workflows/rev-zero.yml && continue
  echo "$file"
done)"
listed="$(sed '/^#/d' core/proofs/unproved.txt | sort)"
new="$(comm -23 <(sort <<< "$loose") <(echo "$listed"))"
gone="$(comm -13 <(sort <<< "$loose") <(echo "$listed"))"
if [[ -n "$new" ]]; then
  printf 'New logic arrives with its proof (AGENTS.md). Put the rule in core/src/protocol, let core/proofs read the file, name the Lean file that proves it and the example that compares them, or say “Nothing here decides” and why in its first lines:\n%s\n\n' "$new"
  failed=1
fi
if [[ -n "$gone" ]]; then
  printf 'These are proved, gone or decide nothing, so take them out of core/proofs/unproved.txt:\n%s\n\n' "$gone"
  failed=1
fi
if before="$(git show HEAD^1:./core/proofs/unproved.txt 2> /dev/null)"; then
  added="$(comm -13 <(grep -v '^#' <<< "$before" | sort) <(echo "$listed"))"
  if [[ -n "$added" ]]; then
    printf 'core/proofs/unproved.txt only gets shorter. These are new in it:\n%s\n\n' "$added"
    failed=1
  fi
fi

# The proofs of the tree of agents run again only when it or the rules of a turn changed
# (.github/workflows/rev-zero-agents.yml), so it reads nothing else.
if grep -nE '(super|crate)::' core/src/protocol/agents.rs | grep -v 'super::turns::'; then
  printf 'The tree of agents reads only the rules of a turn.\n\n'
  failed=1
fi

# Tau refuses a model it does not list under this exact name, and every request with it.
for model in $(jq -r '.model, .stagingModel // empty' content/pack.json); do
  if ! grep -qF "'$model'" ../libs/api-billing/src/billable-model-qualification.ts; then
    printf 'content/pack.json asks for %s, which is not a model of the gateway.\n\n' "$model"
    failed=1
  fi
done

# The proofs of physics are about the words of the program. A word that is new here needs a place there (docs/decisions/physics-words.md).
node specs/physics/tie.ts || failed=1

# A block of instructions that is put in between moves the numbers of those after it.
if ! jq -e '(.instructions | length) as $n | .roles | .coordinator.blocks == [range($n)] and .lead.blocks == [2, 8] and .thread.blocks == [2, 8]' content/pack.json > /dev/null; then
  printf 'content/pack.json: the coordinator reads every block of the instructions, and those that lead read how to speak to the person and what Rev0 does not make. Check the numbers of the other roles too.\n\n'
  failed=1
fi

# A refusal that Tau marks "never" must not be sent again, so the core's table of those names is Tau's own
# (core/src/refusals.rs, protocol/failing.rs).
refusals=../../packages/agent-host/src/wire/refusals.ts
theirs="$(grep -oE "^  [A-Z_0-9]+: \{ owner: '[a-z]+', retry: 'never' \}" "$refusals" | sed -E 's/^  ([A-Z_0-9]+):.*/\1/' | sort)"
ours="$(sed -n '/^pub const LASTING/,/^];/p' core/src/refusals.rs | grep -oE '"[A-Z_0-9]+"' | tr -d '"' | sort)"
if [[ -z "$theirs" || "$theirs" != "$ours" ]]; then
  printf 'core/src/refusals.rs: LASTING is not the names that %s marks retry never.\n%s\n\n' "$refusals" "$(diff <(echo "$theirs") <(echo "$ours") || true)"
  failed=1
fi
for name in $(sed -n '/^pub const MODEL_OUT/,/^];/p' core/src/refusals.rs | grep -oE '"[A-Z_0-9]+"' | tr -d '"'); do
  if ! grep -qx "$name" <<< "$ours"; then
    printf 'core/src/refusals.rs: MODEL_OUT has %s, which LASTING does not have.\n\n' "$name"
    failed=1
  fi
done

exit "$failed"
