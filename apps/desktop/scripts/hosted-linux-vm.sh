#!/usr/bin/env bash
# Run disposable full Linux guests for infrastructure proof or protected staging/production qualification.
# See desktop-release-signing-pipeline/linux-remote-qualification-2026-10-22.md.
# Required env: TAU_VM_DISTRO (ubuntu, ubuntu2604 or debian), RUNNER_TEMP (disposable CI directory).
# Optional env: TAU_VM_MODE (proof default, tooling, qualification with protected staging or production inputs, clean-host for
#   consumer acceptance from desktop-route-vm-acceptance.yml on a gcp host, or gpu-smoke for e2e-gpu-smoke.yml's
#   real-GPU viewer rows on a gcp host, or page-paste to run the download page's APT paste for TAU_PAGE_PASTE_CHANNEL
#   (staging or production) on a stock qemu guest);
#   TAU_VM_HOST (qemu default: a nested guest on this runner; gcp: a disposable spot T4 host in Google Cloud
#   project TAU_GCP_PROJECT, tried in TAU_GCP_ZONES order, reached over an IAP tunnel; tau-cloud stacks/gcp). Usage: TAU_VM_DISTRO=ubuntu pnpm nx run desktop:hosted-linux-vm-proof
# Exit codes: 0 proof passed; 1 failed assertion/external operation; 3 missing host prerequisite.
set -euo pipefail
umask 077
: "${TAU_VM_DISTRO:?set TAU_VM_DISTRO}"
: "${RUNNER_TEMP:?disposable hosted runner required}"
[[ "${GITHUB_ACTIONS:-}" == true && "$(uname -m)" == x86_64 ]] || exit 3
REPO_ROOT="$(git rev-parse --show-toplevel)"
mode="${TAU_VM_MODE:-proof}"
case "$mode" in
  proof|tooling) ;;
  page-paste)
    # The download page's APT paste on a stock guest against the channel's public origin: no token, no secrets.
    [[ "${TAU_PAGE_PASTE_CHANNEL:-}" == staging || "${TAU_PAGE_PASTE_CHANNEL:-}" == production ]] ||
      { printf 'Page paste requires TAU_PAGE_PASTE_CHANNEL staging or production\n' >&2; exit 1; }
    ;;
  qualification)
    [[ "${GITHUB_REF:-}" == refs/heads/main && "${GITHUB_EVENT_NAME:-}" == workflow_dispatch &&
       "${GITHUB_REPOSITORY:-}" == taucad/tau && "${TAU_DESKTOP_QUALIFICATION_SCOPE:-}" == linux &&
       ( "${TAU_QUALIFICATION_CHANNEL:-}" == staging || "${TAU_QUALIFICATION_CHANNEL:-}" == production ) ]] ||
      { printf 'Hosted qualification requires protected Linux main dispatch\n' >&2; exit 1; }
    [[ "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ ]]
    [[ "${TAU_QUALIFICATION_ROUTE:-}" == linux-apt || "${TAU_QUALIFICATION_ROUTE:-}" == linux-appimage ]]
    : "${GH_TOKEN:?read-only job token required for existing candidate provenance checks}"
    ;;
  clean-host)
    # Consumer ("vm") acceptance: only the protected Linux-scoped staging or production (D-H5) dispatch of the clean-host workflow, on a
    # Google Cloud GPU host with stock graphics. The guest adds a standard consumer account that runs the app.
    [[ "${GITHUB_REF:-}" == refs/heads/main && "${GITHUB_EVENT_NAME:-}" == workflow_dispatch &&
       "${GITHUB_REPOSITORY:-}" == taucad/tau &&
       "${GITHUB_WORKFLOW_REF:-}" == taucad/tau/.github/workflows/desktop-route-vm-acceptance.yml@refs/heads/main &&
       "${TAU_DESKTOP_QUALIFICATION_SCOPE:-}" == linux && "${TAU_DESKTOP_ACCEPTANCE_KIND:-}" == vm &&
       ( "${TAU_QUALIFICATION_CHANNEL:-}" == staging || "${TAU_QUALIFICATION_CHANNEL:-}" == production ) &&
       "${TAU_VM_HOST:-}" == gcp &&
       "${TAU_QUALIFICATION_GRAPHICS:-stock}" == stock ]] ||
      { printf 'Clean-host acceptance requires the protected Linux main dispatch on a GPU host\n' >&2; exit 1; }
    [[ "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ ]]
    [[ "${TAU_QUALIFICATION_ROUTE:-}" == linux-apt || "${TAU_QUALIFICATION_ROUTE:-}" == linux-appimage ]]
    : "${GH_TOKEN:?read-only job token required for existing candidate provenance checks}"
    ;;
  gpu-smoke)
    # The weekly real-GPU viewer smoke (e2e-gpu-smoke.yml, tau-cloud gpu-smoke environment): main only, scheduled or
    # dispatched, on a Google Cloud GPU host. It receives no token and no qualification input, only the commit.
    [[ "${GITHUB_REF:-}" == refs/heads/main &&
       ( "${GITHUB_EVENT_NAME:-}" == schedule || "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ) &&
       "${GITHUB_REPOSITORY:-}" == taucad/tau &&
       "${GITHUB_WORKFLOW_REF:-}" == taucad/tau/.github/workflows/e2e-gpu-smoke.yml@refs/heads/main &&
       "${TAU_VM_HOST:-}" == gcp && "$TAU_VM_DISTRO" == ubuntu ]] ||
      { printf 'The GPU smoke requires the main e2e-gpu-smoke.yml run on an Ubuntu GPU host\n' >&2; exit 1; }
    [[ "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ ]]
    ;;
  *) printf 'Invalid VM mode\n' >&2; exit 1 ;;
esac
case "$TAU_VM_DISTRO" in
  ubuntu)
    url=https://cloud-images.ubuntu.com/releases/noble/release-20261017/ubuntu-24.04-server-cloudimg-amd64.img
    digest=04e8f2461a16a44e78a370284471f29616cdd9baf1893df25807b71f985b6c94
    algorithm=sha256sum ;;
  ubuntu2604)
    url=https://cloud-images.ubuntu.com/releases/resolute/release-20261016/ubuntu-26.04-server-cloudimg-amd64.img
    digest=5645d0318ad21f643ebb1ac4567514620e9893380b07b0201fda163baa5b7eb5
    algorithm=sha256sum ;;
  debian)
    url=https://cloud.debian.org/images/cloud/trixie/20261021-2638/debian-13-generic-amd64-20261021-2638.qcow2
    digest=70ef6adc1c16155f8d575731b37d0f976d1c60b6144ac3f57914a3f4b30b202b69584d5d143aa39da0f0fe81df9e5b698909c0d94c7d91c6f6c4bb6581ead5f0
    algorithm=sha512sum ;;
  *) printf 'Unknown distro\n' >&2; exit 1 ;;
esac
# Pins came from the official dated checksum manifests over authenticated HTTPS.
# No claim of a detached Debian image signature or consumer-desktop equivalence.
work="$(mktemp -d "$RUNNER_TEMP/tau-vm.XXXXXX")"
output="$REPO_ROOT/out/test-results/hosted-linux-vm/$TAU_VM_DISTRO"
mkdir -p "$output"
qemu_pid=''
host="${TAU_VM_HOST:-qemu}"
case "$host" in qemu|gcp) ;; *) printf 'Invalid VM host\n' >&2; exit 1 ;; esac
guest_graphics=dummy
if [[ "$host" == gcp ]]; then
  # Stock graphics needs a real GPU, which hosted runners lack: the guest is a disposable Google Cloud T4 host
  # created from the tau-cloud template for its distro, reached only through an IAP tunnel, and deleted on exit.
  # Each template also deletes its host after four hours, so a lost job cannot keep one running.
  : "${TAU_GCP_PROJECT:?set TAU_GCP_PROJECT}" "${TAU_GCP_ZONES:?set TAU_GCP_ZONES}"
  [[ "${TAU_QUALIFICATION_GRAPHICS:-stock}" == stock ]] || { printf 'GCP hosts are for stock graphics only\n' >&2; exit 1; }
  guest_graphics=nvidia
  case "$TAU_VM_DISTRO" in ubuntu) template_distro=ubuntu2404 ;; ubuntu2604) template_distro=ubuntu2604 ;; debian) template_distro=debian13 ;; esac
  # Instance templates are global; each one's subnetwork fixes the region it can start in (tau-cloud stacks/gcp: the
  # primary region and any fallback regions). Each zone uses the newest template whose subnetwork is in its region,
  # and a zone whose region has none is skipped. Run 43756787468 showed the self link never names a region.
  region_template() {
    gcloud compute instance-templates list --project "$TAU_GCP_PROJECT" \
      --filter="name~^ci-gpu-${template_distro}-" --sort-by=~creationTimestamp \
      --format='value(selfLink,properties.networkInterfaces[0].subnetwork)' |
      awk -F '\t' -v region="regions/${1}/subnetworks/" 'index($2, region) { print $1; exit }' || true
  }
  route_slug="${TAU_QUALIFICATION_ROUTE:-proof}"; route_slug="${route_slug#linux-}"
  if [[ "$mode" == gpu-smoke ]]; then route_slug=gpu-smoke; fi
  instance="tau-q-${GITHUB_RUN_ID:-0}-${GITHUB_RUN_ATTEMPT:-1}-${template_distro}-${route_slug}"
  instance="${instance:0:63}"
fi
instance_zone=''
host_template=''
host_instance=''
host_zone=''
tunnel_pid=''
cleanup() {
  if [[ -n "$tunnel_pid" ]]; then
    kill "$tunnel_pid" 2>/dev/null || true
    wait "$tunnel_pid" 2>/dev/null || true
  fi
  if [[ -n "$instance_zone" ]]; then
    gcloud compute instances delete "$instance" --project "$TAU_GCP_PROJECT" --zone "$instance_zone" --quiet || true
  fi
  if [[ -n "$qemu_pid" ]]; then
    kill "$qemu_pid" 2>/dev/null || true
    wait "$qemu_pid" 2>/dev/null || true
  fi
  if [[ "$host" == qemu ]]; then sudo setfacl -x "u:$(id -un)" /dev/kvm || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
# The IAP tunnel can exit when its host goes away (the post-driver reboot does that), so it is restarted on demand.
start_tunnel() {
  gcloud compute start-iap-tunnel "$instance" 22 --project "$TAU_GCP_PROJECT" --zone "$instance_zone" \
    --local-host-port=127.0.0.1:2222 >> "$output/iap-tunnel.log" 2>&1 &
  tunnel_pid=$!
}
ssh-keygen -q -t ed25519 -N '' -f "$work/client"
if [[ "$host" == qemu ]]; then
  # Do not hide or wait indefinitely on hosted-runner repository refresh problems.
  printf 'Refreshing hosted runner package indexes (five-minute deadline)\n'
  sudo timeout --kill-after=30s 300s apt-get \
    -o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 \
    -o APT::Update::Error-Mode=any update
  sudo apt-get install -y --no-install-recommends qemu-system-x86 qemu-utils cloud-image-utils acl
  # Only this disposable host user receives access. QEMU and the guest tests stay unprivileged.
  sudo setfacl -m "u:$(id -un):rw" /dev/kvm
  curl --fail --location --proto '=https' --proto-redir '=https' --retry 3 "$url" -o "$work/base.qcow2"
  printf '%s  %s\n' "$digest" "$work/base.qcow2" | "$algorithm" --check
  printf '%s\n%s %s\n' "$url" "$algorithm" "$digest" > "$output/image.txt"
  # Qualification retains three signed archives, unpacked candidates, dependencies and runtime generations.
  # The sparse overlay grows only as used; the original 24 GiB guest exhausted native payload headroom.
  guest_size=24G
  if [[ "$mode" == qualification ]]; then guest_size=48G; fi
  df -h "$work"
  qemu-img create -f qcow2 -F qcow2 -b "$work/base.qcow2" "$work/guest.qcow2" "$guest_size"
  ssh-keygen -q -t ed25519 -N '' -f "$work/host"
  printf '[127.0.0.1]:2222 %s\n' "$(cat "$work/host.pub")" > "$work/known_hosts"
  cat > "$work/user-data" <<CONFIG
#cloud-config
users:
  - name: tau
    groups: [sudo]
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    lock_passwd: true
    ssh_authorized_keys:
      - $(cat "$work/client.pub")
ssh_pwauth: false
disable_root: true
ssh_keys:
  ed25519_private: |
$(sed 's/^/    /' "$work/host")
  ed25519_public: $(cat "$work/host.pub")
CONFIG
  printf 'instance-id: tau-proof-%s\nlocal-hostname: tau-proof\n' "$TAU_VM_DISTRO" > "$work/meta-data"
  cloud-localds "$work/seed.img" "$work/user-data" "$work/meta-data"
  # 8 GiB of the hosted runner's 16 GiB: at 4 GiB, stock Ubuntu's packagekitd pushed the guest into the OOM killer, which
  # killed a Tau process (2 GiB anon RSS) mid-render in staging run 41662259184 (ubuntu-apt-x11).
  qemu-system-x86_64 -enable-kvm -cpu host -smp 2 -m 8192 -display none -no-reboot \
    -drive "file=$work/guest.qcow2,format=qcow2,if=virtio" \
    -drive "file=$work/seed.img,format=raw,if=virtio,readonly=on" \
    -netdev user,id=net0,hostfwd=tcp:127.0.0.1:2222-:22 -device virtio-net-pci,netdev=net0 \
    -serial "file:$work/serial.log" > "$output/qemu.log" 2>&1 &
  qemu_pid=$!
fi
if [[ "$host" == gcp ]]; then
  # GPU capacity varies by zone and by minute; try every configured zone in order (primary region first, then
  # fallbacks), and repeat the pass until TAU_GCP_CAPACITY_WAIT_SECONDS (default 40 minutes) have passed: on
  # 2026-11-16 one pass found an L4 at 00:07Z and the next two found none across twelve zones. The client key is the
  # only login path, and the host keys are read back through the guest agent before the first SSH, so
  # StrictHostKeyChecking stays on.
  printf 'tau:%s\n' "$(cat "$work/client.pub")" > "$work/ssh-keys"
  template=''
  capacity_deadline=$((SECONDS + ${TAU_GCP_CAPACITY_WAIT_SECONDS:-2400}))
  pass=1
  while :; do
    for zone in $TAU_GCP_ZONES; do
      zone_template="$(region_template "${zone%-*}")"
      [[ -n "$zone_template" ]] || { printf 'No GPU host template for %s in %s\n' "$template_distro" "${zone%-*}" >&2; continue; }
      if gcloud compute instances create "$instance" --project "$TAU_GCP_PROJECT" --zone "$zone" \
        --source-instance-template "$zone_template" --metadata-from-file "ssh-keys=$work/ssh-keys" \
        --metadata enable-guest-attributes=TRUE; then
        template="$zone_template"
        instance_zone="$zone"
        break
      fi
    done
    [[ -z "$instance_zone" && SECONDS -lt capacity_deadline ]] || break
    printf 'No zone had GPU capacity on pass %d; trying again in 120 s\n' "$pass" >&2
    pass=$((pass + 1))
    sleep 120
  done
  [[ -n "$instance_zone" ]] || { printf 'No zone had GPU capacity after %d passes\n' "$pass" >&2; exit 1; }
  # The trusted host identity is what the Compute API reports for the instance this job created, never a value the
  # guest or its creator could set (the instance-template metadata attribute exists only for managed-group members).
  # Only clean-host receipts carry host facts, so only that mode depends on the description; CI qualification keeps
  # its proven path (run 42535930158) and records the template it asked for.
  host_template="$template" host_instance="$instance" host_zone="$instance_zone"
  if [[ "$mode" == clean-host ]]; then
    # JSON, not tab-separated values: an empty first field would collapse under read and shift the others (run
    # 42560363376 refused its host that way). The source template is the API's own field when it reports one, and
    # otherwise the template this job's accepted create call named; neither is settable from inside the guest.
    gcloud compute instances describe "$instance" --project "$TAU_GCP_PROJECT" --zone "$instance_zone" \
      --format=json > "$work/described.json"
    described="$(python3 - "$work/described.json" "$template" <<'PYHOST'
import json, sys
host = json.load(open(sys.argv[1]))
source = host.get('sourceInstanceTemplate') or ''
print('\t'.join([source or sys.argv[2], host.get('name', ''), host.get('zone', '').rsplit('/', 1)[-1],
                 'api' if source else 'create-request']))
PYHOST
)"
    IFS=$'\t' read -r host_template host_instance host_zone template_source <<< "$described"
    printf 'Compute Engine host: %s %s, template %s (from %s)\n' "$host_instance" "$host_zone" "${host_template##*/}" \
      "$template_source"
    if [[ "${host_template##*/}" != "${template##*/}" || "$host_instance" != "$instance" \
      || "$host_zone" != "$instance_zone" ]]; then
      printf 'Compute Engine reports another host than this job created\n' >&2
      exit 1
    fi
  fi
  printf 'gcp %s %s %s\n' "$host_template" "$instance_zone" "$host_instance" > "$output/image.txt"
  : > "$work/known_hosts"
  for _attempt in $(seq 1 60); do
    if gcloud compute instances get-guest-attributes "$instance" --project "$TAU_GCP_PROJECT" --zone "$instance_zone" \
      --query-path=hostkeys/ --format='value(key,value)' > "$work/hostkeys" 2>/dev/null && [[ -s "$work/hostkeys" ]]; then
      while read -r key_type key_value _; do
        # The guest agent publishes each key as type -> base64 body; accept a value that repeats the type too.
        if [[ "$key_value" == "$key_type" ]]; then read -r key_value _ <<< "${key_value#"$key_type"}"; fi
        printf '[127.0.0.1]:2222 %s %s\n' "$key_type" "$key_value" >> "$work/known_hosts"
      done < "$work/hostkeys"
      break
    fi
    sleep 5
  done
  [[ -s "$work/known_hosts" ]] || { printf 'Guest never published its host keys\n' >&2; exit 1; }
  start_tunnel
fi
ssh_options=(-i "$work/client" -p 2222 -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$work/known_hosts")
# An IAP tunnel can drop a session that stays silent through a long harness step; keep it alive.
if [[ "$host" == gcp ]]; then ssh_options+=(-o ServerAliveInterval=30 -o ServerAliveCountMax=6); fi
wait_for_guest() {
  local _attempt
  for _attempt in $(seq 1 90); do
    if [[ -n "$qemu_pid" ]]; then
      kill -0 "$qemu_pid"
    elif ! kill -0 "$tunnel_pid" 2>/dev/null; then
      wait "$tunnel_pid" 2>/dev/null || true
      printf 'IAP tunnel exited; restarting it\n'
      tail -n 5 "$output/iap-tunnel.log" || true
      start_tunnel
    fi
    if ssh "${ssh_options[@]}" tau@127.0.0.1 true 2>/dev/null; then return 0; fi
    sleep 5
  done
  return 1
}
wait_for_guest
# Debian's Google Cloud image has no cloud-init; its guest agent made the tau user from the ssh-keys metadata.
ssh "${ssh_options[@]}" tau@127.0.0.1 'if command -v cloud-init >/dev/null; then sudo cloud-init status --wait; else echo no cloud-init; fi' \
  > "$output/cloud-init-status.txt"
if [[ "$mode" == page-paste ]]; then
  [[ "$host" == qemu ]] || { printf 'Page paste runs on the stock qemu guest\n' >&2; exit 1; }
  # The paste and its names come from the page's own source (apps/www/src/downloads.ts), never a copy.
  (cd "$REPO_ROOT/apps/www" && node --import @oxc-node/core/register --input-type=module -e \
    "const m = await import('./src/downloads.ts'); const c = process.argv[1];
     process.stdout.write(JSON.stringify({ ...m.channels[c], paste: m.aptCommands(c) }));" \
    "$TAU_PAGE_PASTE_CHANNEL") > "$work/page-paste.json"
  read -r paste_package paste_sources paste_origin < <(python3 - "$work/page-paste.json" "$work/page-paste.sh" <<'PYPASTE'
import json, re, sys
page = json.load(open(sys.argv[1]))
assert re.fullmatch(r'[a-z-]+', page['package']) and re.fullmatch(r'[a-z-]+\.sources', page['sources'])
assert re.fullmatch(r'https://[a-z.]+', page['origin'])
with open(sys.argv[2], 'x') as output:
    output.write(page['paste'] + '\n')
print(page['package'], page['sources'], page['origin'])
PYPASTE
)
  [[ -n "${paste_origin:-}" ]] || { printf 'Could not read the page paste\n' >&2; exit 1; }
  cp "$work/page-paste.sh" "$output/page-paste.sh"
  ssh "${ssh_options[@]}" tau@127.0.0.1 'cat > ~/page-paste.sh' < "$work/page-paste.sh"
  status=0
  # Names are the page's literals (package, file name, https origin), intentionally expanded on the host.
  # shellcheck disable=SC2029
  ssh "${ssh_options[@]}" tau@127.0.0.1 "bash -s -- $paste_package $paste_sources $paste_origin" \
    < "$REPO_ROOT/apps/desktop/scripts/hosted-linux-page-paste-guest.sh" | tee "$output/page-paste.txt" || status=$?
  printf '%s\n' "$status" > "$output/harness-exit-code.txt"
  exit "$status"
fi
if [[ "$host" == gcp ]]; then
  ssh "${ssh_options[@]}" tau@127.0.0.1 'bash -s' \
    < "$REPO_ROOT/apps/desktop/scripts/hosted-linux-gpu-driver-guest.sh" | tee "$output/gpu-driver.txt"
  # Boot into the installed driver, as a user does after installing it. wait_for_guest restarts the IAP tunnel if the
  # reboot ended it.
  first_boot="$(ssh "${ssh_options[@]}" tau@127.0.0.1 'cat /proc/sys/kernel/random/boot_id')"
  printf 'Rebooting into the NVIDIA driver\n'
  reboot_status=0
  timeout 30 ssh "${ssh_options[@]}" tau@127.0.0.1 'sudo systemctl reboot' || reboot_status=$?
  printf 'Reboot request returned %s\n' "$reboot_status"
  # sshd keeps answering while the old boot shuts down, so a reachable guest is not yet a rebooted one: wait for a new
  # boot id (run 42464539303 reconnected to the old boot within seconds and failed the comparison).
  new_boot=''
  for _attempt in $(seq 1 90); do
    sleep 5
    wait_for_guest || { printf 'Guest unreachable after the driver reboot\n' >&2; exit 1; }
    new_boot="$(ssh "${ssh_options[@]}" tau@127.0.0.1 'cat /proc/sys/kernel/random/boot_id' 2>/dev/null || true)"
    if [[ -n "$new_boot" && "$new_boot" != "$first_boot" ]]; then break; fi
  done
  [[ -n "$new_boot" && "$new_boot" != "$first_boot" ]] || { printf 'Guest did not come back on a new boot\n' >&2; exit 1; }
  printf 'Guest is back on a new boot\n'
fi
if [[ "$mode" == gpu-smoke ]]; then
  # The smoke runs browser rows, not the desktop proof: the same verified Node, the commit, and nothing else.
  node_root="$(dirname "$(dirname "$(command -v node)")")"
  ssh "${ssh_options[@]}" tau@127.0.0.1 'mkdir -m 700 ~/node'
  tar -C "$node_root" -cf - . | ssh "${ssh_options[@]}" tau@127.0.0.1 'tar -xf - -C ~/node'
  printf '{"GITHUB_SHA":"%s","TAU_VM_MODE":"gpu-smoke"}\n' "$GITHUB_SHA" |
    ssh "${ssh_options[@]}" tau@127.0.0.1 'umask 077; cat > ~/qualification-env.json'
  status=0
  ssh "${ssh_options[@]}" tau@127.0.0.1 'bash -s' \
    < "$REPO_ROOT/apps/desktop/scripts/hosted-linux-gpu-smoke-guest.sh" | tee "$output/gpu-smoke.txt" || status=$?
  # Vitest Browser diagnostics only (screenshots, benchmark JSON, failure captures).
  mkdir -p "$REPO_ROOT/out/test-results/vitest-browser"
  ssh "${ssh_options[@]}" tau@127.0.0.1 'tar -C ~/tau/out/test-results/vitest-browser -cf - . 2>/dev/null || true' |
    tar -xf - -C "$REPO_ROOT/out/test-results/vitest-browser" || true
  printf '%s\n' "$status" > "$output/harness-exit-code.txt"
  exit "$status"
fi
# Distro is constrained to three literals above, intentionally passed to the guest.
# shellcheck disable=SC2029
ssh "${ssh_options[@]}" tau@127.0.0.1 "bash -s -- $TAU_VM_DISTRO $guest_graphics" \
  < "$REPO_ROOT/apps/desktop/scripts/hosted-linux-vm-guest.sh" | tee "$output/guest-proof.txt"
ssh "${ssh_options[@]}" tau@127.0.0.1 'cat /tmp/tau-desktop.xwd' > "$output/desktop.xwd"
ssh "${ssh_options[@]}" tau@127.0.0.1 'cat /proc/sys/kernel/random/boot_id' > "$output/guest-boot-id.txt"
[[ "$(cat "$output/guest-boot-id.txt")" != "$(cat /proc/sys/kernel/random/boot_id)" ]]
printf 'Full guest infrastructure proof passed; any selected harness outcome is recorded separately.\n' | tee "$output/result.txt"

if [[ "$mode" == proof || "$mode" == tooling ]]; then
  # Installed sandbox bwrap on the stock image: Tau-scoped profile only, shipped sysctl untouched.
  # Qualification and clean-host guests install real candidates under the same package names, so they skip this
  # fixture (a clean host must have no prior Tau package at all).
  # dpkg-deb refuses control directories the 077 umask above would create.
  (umask 022 && cd "$REPO_ROOT" && node --import @oxc-node/core/register apps/desktop/scripts/hosted-linux-bwrap-fixture.mts "$work/bwrap-fixture")
  ssh "${ssh_options[@]}" tau@127.0.0.1 'mkdir -m 700 ~/bwrap-fixture'
  for deb in "$work"/bwrap-fixture/*.deb; do
    # shellcheck disable=SC2029 # Producer-controlled artifact name, expanded on the host by design.
    ssh "${ssh_options[@]}" tau@127.0.0.1 "cat > ~/bwrap-fixture/$(basename "$deb")" < "$deb"
  done
  ssh "${ssh_options[@]}" tau@127.0.0.1 'bash -s' \
    < "$REPO_ROOT/apps/desktop/scripts/hosted-linux-bwrap-guest.sh" | tee "$output/bwrap-proof.txt"
fi

if [[ "$mode" != proof ]]; then
  # Reuse the verified Node installation from setup-nx. No host home/cache or signing material is copied.
  node_root="$(dirname "$(dirname "$(command -v node)")")"
  ssh "${ssh_options[@]}" tau@127.0.0.1 'mkdir -m 700 ~/node'
  tar -C "$node_root" -cf - . | ssh "${ssh_options[@]}" tau@127.0.0.1 'tar -xf - -C ~/node'
  # A clean-host guest checks its own metadata-server instance name and zone against the Compute API's description of
  # the host this job created; the source template comes only from that description.
  TAU_VM_MODE="$mode" TAU_GCP_HOST_TEMPLATE="${host_template:-}" TAU_GCP_HOST_INSTANCE="${host_instance:-}" \
    TAU_GCP_HOST_ZONE="${host_zone##*/}" python3 - "$work/qualification-env.json" <<'PYENV'
import json, os, sys
names = ['GH_TOKEN', 'GITHUB_SHA', 'GITHUB_REF', 'GITHUB_EVENT_NAME', 'GITHUB_REPOSITORY', 'GITHUB_RUN_ID',
         'TAU_DESKTOP_QUALIFICATION_SCOPE', 'TAU_QUALIFICATION_ROUTE', 'TAU_QUALIFICATION_CHANNEL',
         'TAU_QUALIFICATION_RUN_A', 'TAU_QUALIFICATION_RUN_B', 'TAU_QUALIFICATION_RUN_C', 'TAU_QUALIFICATION_GRAPHICS',
         'TAU_APPIMAGE_PUBLIC_KEYS', 'TAU_APPIMAGE_KEY_ID', 'TAU_APT_PRIMARY_FINGERPRINT', 'TAU_APT_SIGNING_FINGERPRINT']
if os.environ['TAU_VM_MODE'] == 'tooling':
    names = ['GITHUB_SHA']
if os.environ['TAU_VM_MODE'] == 'clean-host':
    names += ['TAU_DESKTOP_ACCEPTANCE_KIND', 'TAU_GCP_HOST_TEMPLATE', 'TAU_GCP_HOST_INSTANCE', 'TAU_GCP_HOST_ZONE']
values = {name: os.environ[name] for name in names}
# Optional: route qualification's T-B22.4 recovery rows set it; every other caller runs the A-B-C chain.
if os.environ['TAU_VM_MODE'] == 'qualification' and os.environ.get('TAU_QUALIFICATION_SCENARIO'):
    values['TAU_QUALIFICATION_SCENARIO'] = os.environ['TAU_QUALIFICATION_SCENARIO']
values['TAU_VM_MODE'] = os.environ['TAU_VM_MODE']
with open(sys.argv[1], 'x') as output:
    json.dump(values, output)
PYENV
  # The only credential is this job's short-lived contents/actions-read token, never signing secrets.
  ssh "${ssh_options[@]}" tau@127.0.0.1 'umask 077; cat > ~/qualification-env.json' < "$work/qualification-env.json"
  status=0
  ssh "${ssh_options[@]}" tau@127.0.0.1 'bash -s' \
    < "$REPO_ROOT/apps/desktop/scripts/hosted-linux-qualification-guest.sh" | tee "$output/guest-harness.txt" || status=$?
  # Collect only the existing diagnostic allowlist. Never copy TLS keys, app profiles or environment JSON.
  mkdir -p "$REPO_ROOT/out/route-qualification"
  ssh "${ssh_options[@]}" tau@127.0.0.1 'python3 -' <<'PYRESULT' | tar -xf - -C "$REPO_ROOT/out/route-qualification"
import glob, os, sys, tarfile
root = os.path.expanduser('~/tau/out/route-qualification')
with tarfile.open(fileobj=sys.stdout.buffer, mode='w|') as output:
    for pattern in ['qualification-*.json', 'renderer-*.json', 'renderer-*.png', 'mirror-trust.json', 'route-receipts.json', 'recovery-receipt.json', 'software-ci-evidence.json']:
        for path in glob.glob(os.path.join(root, pattern)):
            if os.path.isfile(path) and not os.path.islink(path):
                output.add(path, arcname=os.path.basename(path), recursive=False)
PYRESULT
  if [[ "$status" != 0 ]]; then
    # A page that closes without a renderer error leaves no app-side record, so print the guest kernel's own
    # account of process deaths (OOM killer, segfaults) and its memory. Kernel lines name commands only, never the
    # app profile, its logs or the qualification environment.
    ssh "${ssh_options[@]}" tau@127.0.0.1 \
      'free -m; sudo journalctl -k --no-pager | grep -iE "out of memory|oom-kill|oom_reaper|killed process|segfault|traps:" | tail -n 40' \
      | tee "$output/guest-kernel-deaths.txt" || true
  fi
  printf '%s\n' "$status" > "$output/harness-exit-code.txt"
  exit "$status"
fi
