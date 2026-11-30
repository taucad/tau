#!/usr/bin/env bash
# Run the download page's APT paste, exactly as the page prints it, on a stock guest as its ordinary sudo user.
# Run by hosted-linux-vm.sh (TAU_VM_MODE=page-paste) over SSH; the host copies the paste to ~/page-paste.sh.
# Args: <package> <sources file name> <origin>, all from apps/www/src/downloads.ts `channels`.
# Exit codes: 0 paste installed the package from the published source; 1 failed assertion or paste failure.
set -euo pipefail
package="$1"
sources="$2"
origin="$3"
grep -E '^PRETTY_NAME=' /etc/os-release
# A clean host: no Tau source file and no Tau package before the paste.
[[ ! -e "/etc/apt/sources.list.d/$sources" ]] || { printf 'Guest already has %s\n' "$sources" >&2; exit 1; }
if dpkg-query -W "$package" >/dev/null 2>&1; then printf 'Guest already has %s\n' "$package" >&2; exit 1; fi
printf 'Page paste:\n'
cat ~/page-paste.sh
# The three lines run unmodified in a login shell. apt's one "Do you want to continue? [Y/n]" prompt is answered yes, as
# the visitor does; nothing else reads standard input.
status=0
printf 'y\n' | bash -l ~/page-paste.sh > ~/page-paste.log 2>&1 || status=$?
cat ~/page-paste.log
[[ "$status" == 0 ]] || { printf 'Page paste exited %s\n' "$status" >&2; exit 1; }
# apt reports an unauthenticated, unsigned or misconfigured source as W:/E: lines without failing the update.
if grep -E '^(W|E|Err):' ~/page-paste.log; then printf 'apt reported warnings or errors\n' >&2; exit 1; fi
dpkg-query -W -f='${Package} ${Version} ${Status}\n' "$package" | tee ~/installed.txt
grep -q ' install ok installed$' ~/installed.txt
apt-cache policy "$package" | tee ~/policy.txt
grep -qF "$origin/apt " ~/policy.txt || { printf 'Installed package is not offered by %s/apt\n' "$origin" >&2; exit 1; }
cmp "/tmp/$sources" "/etc/apt/sources.list.d/$sources"
[[ "$(stat -c '%a %U' "/etc/apt/sources.list.d/$sources")" == '644 root' ]]
[[ -x "/usr/bin/$package" ]] || { printf 'Launcher /usr/bin/%s missing\n' "$package" >&2; exit 1; }
printf 'Page paste installed %s from %s/apt\n' "$package" "$origin"
