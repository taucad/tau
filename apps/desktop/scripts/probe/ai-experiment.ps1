# PROBE BRANCH ONLY: what Windows' propagation does to a child whose DACL is not auto-inherited (no AI flag), as the
# sandbox helper's restore leaves an object it journaled without AI. Names and SDDL only.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.ComponentModel;
public static class Sd {
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string s, uint rev, out IntPtr sd, IntPtr size);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern bool SetKernelObjectSecurity(IntPtr h, uint info, IntPtr sd);
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern IntPtr CreateFileW(string p, uint a, uint s, IntPtr sa, uint c, uint f, IntPtr t);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern uint SetNamedSecurityInfoW(string p, int type, uint info, IntPtr o, IntPtr g, IntPtr dacl, IntPtr sacl);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern bool GetSecurityDescriptorDacl(IntPtr sd, out bool present, out IntPtr dacl, out bool def);
  // What the helper's settle does: the given DACL (with its control flags) through the handle, no propagation.
  public static void Kernel(string path, string sddl) {
    IntPtr sd; if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out sd, IntPtr.Zero)) throw new Win32Exception();
    IntPtr h = CreateFileW(path, 0x00060000 /*READ_CONTROL|WRITE_DAC*/, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
    if (h == new IntPtr(-1)) throw new Win32Exception();
    try { if (!SetKernelObjectSecurity(h, 4 /*DACL*/, sd)) throw new Win32Exception(); } finally { CloseHandle(h); }
  }
  // What the helper's grant and remove do: SetNamedSecurityInfoW with UNPROTECTED_DACL, which propagates.
  public static void Named(string path, string sddl) {
    IntPtr sd; if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out sd, IntPtr.Zero)) throw new Win32Exception();
    bool present, def; IntPtr dacl; GetSecurityDescriptorDacl(sd, out present, out dacl, out def);
    uint r = SetNamedSecurityInfoW(path, 1, 4 | 0x20000000 /*DACL|UNPROTECTED_DACL*/, IntPtr.Zero, IntPtr.Zero, dacl, IntPtr.Zero);
    if (r != 0) throw new Win32Exception((int)r);
  }
}
'@
$base = Join-Path $env:APPDATA "ai-experiment-$PID"
$show = { param($label) foreach ($p in $paths) { "$label | $($p.Substring($base.Length)) | $((Get-Acl -LiteralPath $p).Sddl -replace 'S-1-5-21-[\d-]+-(\d+)', 'U$1')" } }
$guests = 'S-1-5-32-546'
foreach ($variant in @('control', 'flags-dropped')) {
  $a = Join-Path $base "$variant\A"; $b = Join-Path $a 'B'; $f = Join-Path $b 'file.txt'
  New-Item -ItemType Directory -Force -Path $b | Out-Null; Set-Content -LiteralPath $f -Value x
  $paths = @($a, $b, $f)
  & $show "$variant created"
  if ($variant -eq 'flags-dropped') {
    # The helper's settle: B's current ACEs, written back under journaled flags that lack AI.
    $now = (Get-Acl -LiteralPath $b).Sddl; $dacl = ($now -replace '^.*?D:[A-Z]*', '') -replace 'S:.*$', ''
    [Sd]::Kernel($b, "D:$dacl")
    $now = (Get-Acl -LiteralPath $f).Sddl; $dacl = ($now -replace '^.*?D:[A-Z]*', '') -replace 'S:.*$', ''
    [Sd]::Kernel($f, "D:$dacl")
    & $show "$variant settled-without-AI"
  }
  # The next launch: a deny for a group on A, propagated.
  $cur = (Get-Acl -LiteralPath $a).Sddl; $daclA = ($cur -replace '^.*?D:[A-Z]*', '') -replace 'S:.*$', ''
  [Sd]::Named($a, "D:(D;OICI;FA;;;$guests)$daclA")
  & $show "$variant after-deny"
  # Its restore: the deny removed, propagated.
  [Sd]::Named($a, "D:$daclA")
  & $show "$variant after-restore"
  # A grant for another launch on A, propagated: does B (and its file) receive it?
  [Sd]::Named($a, "D:(A;OICI;0x1200a9;;;S-1-5-32-545)$daclA")
  & $show "$variant after-grant"
}
# V3: B not auto-inherited and still carrying an inherited ACE its parent no longer has (a stale deny), then a grant.
# V4: the same with B auto-inherited. V5: does a child created under an auto-inherited parent get AI?
foreach ($variant in @('stale-noAI', 'stale-AI')) {
  $a = Join-Path $base "$variant\A"; $b = Join-Path $a 'B'; $f = Join-Path $b 'file.txt'
  New-Item -ItemType Directory -Force -Path $b | Out-Null; Set-Content -LiteralPath $f -Value x
  $paths = @($a, $b, $f)
  $flags = if ($variant -eq 'stale-AI') { 'AI' } else { '' }
  $base3 = ((Get-Acl -LiteralPath $b).Sddl -replace '^.*?D:[A-Z]*', '') -replace 'S:.*$', ''
  [Sd]::Kernel($b, "D:$flags(D;OICIID;FA;;;$guests)$base3")
  $basef = ((Get-Acl -LiteralPath $f).Sddl -replace '^.*?D:[A-Z]*', '') -replace 'S:.*$', ''
  [Sd]::Kernel($f, "D:$flags(D;ID;FA;;;$guests)$basef")
  & $show "$variant stale"
  $daclA = ((Get-Acl -LiteralPath $a).Sddl -replace '^.*?D:[A-Z]*', '') -replace 'S:.*$', ''
  [Sd]::Named($a, "D:(A;OICI;0x1200a9;;;S-1-5-32-545)$daclA")
  & $show "$variant after-grant"
}
$a = Join-Path $base 'new-child\A'; New-Item -ItemType Directory -Force -Path $a | Out-Null
$daclA = ((Get-Acl -LiteralPath $a).Sddl -replace '^.*?D:[A-Z]*', '') -replace 'S:.*$', ''
[Sd]::Named($a, "D:$daclA")
$c = Join-Path $a 'C'; New-Item -ItemType Directory -Force -Path $c | Out-Null; Set-Content -LiteralPath (Join-Path $c 'f.txt') -Value x
$paths = @($a, $c, (Join-Path $c 'f.txt'))
& $show 'new-child under AI parent'
# V6: the app's order. A deny on A propagates (every object auto-inherited), is removed, and restore gives B (which
# the launch journaled before it was auto-inherited) its original flags back without AI, while B's child C keeps AI.
# Then the next launch's deny on A propagates.
$a = Join-Path $base 'mixed\A'; $b = Join-Path $a 'B'; $c = Join-Path $b 'C'; $f = Join-Path $c 'file.txt'
New-Item -ItemType Directory -Force -Path $c | Out-Null; Set-Content -LiteralPath $f -Value x
$paths = @($a, $b, $c, $f)
$daclA = ((Get-Acl -LiteralPath $a).Sddl -replace '^.*?D:[A-Z]*', '') -replace 'S:.*$', ''
[Sd]::Named($a, "D:(D;OICI;FA;;;$guests)$daclA")
[Sd]::Named($a, "D:$daclA")
& $show 'mixed restored'
$daclB = ((Get-Acl -LiteralPath $b).Sddl -replace '^.*?D:[A-Z]*', '') -replace 'S:.*$', ''
[Sd]::Kernel($b, "D:$daclB")
& $show 'mixed B settled without AI'
[Sd]::Named($a, "D:(D;OICI;FA;;;$guests)$daclA")
& $show 'mixed next deny'
[Sd]::Named($a, "D:(A;OICI;0x1200a9;;;S-1-5-32-545)(D;OICI;FA;;;$guests)$daclA")
& $show 'mixed then grant'
Remove-Item -LiteralPath $base -Recurse -Force
