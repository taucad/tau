/**
 * The NSIS include the per-user Windows installer is built with (`scripts/package-windows.mts`): the `tau:` protocol
 * handler, provisioning of Tau's Windows sandbox at install, and the uninstaller's removal of it.
 *
 * Install (Windows sandbox target state, D2, W3). The installer itself runs as the person (`allowElevation: false`).
 * Before anything elevates it reads the person's SID from its own token, then runs the bundled component's `plan --for-
 * user <SID>` unelevated. On a fresh install whose plan is `provision` it starts one elevated child, `setup --for-user
 * <SID>`, through `ExecShellWait "runas"`: one prompt, naming Tau Sandbox Setup and its publisher. Whatever the prompt
 * comes to (approved, declined, cancelled, or no administrator to approve it) the install completes; without setup the
 * app starts with the sandbox `not-provisioned` and says so where it is needed. An update (`--updated`) never elevates
 * (Q1): a component upgrade is the app's "Set up Tau's sandbox" action, on a click.
 *
 * Uninstall. A real uninstall, never the old uninstaller an update runs (`--updated`), reads the person's SID as install
 * does and runs the bundled launcher's `revoke --for-user <SID>` elevated (one administrator prompt) when the install
 * record exists. That removes the person's own sandbox account, its profile and credential; the last person listed
 * also takes the group, the firewall rules and WFP filters, the volume-root grants and the record (D13;
 * `libs/sandbox/windows-sandbox/README.md`, Subcommands). Without a SID nothing is revoked. It runs before the app's files are removed, so the launcher
 * is still in place. A declined prompt leaves the sandbox in place and the uninstall continues.
 *
 * @module
 */

/**
 * Where the component's `setup` writes its install record, under the 64-bit `%ProgramFiles%` (`%ProgramW6432%` from the
 * installer, whatever its own bitness; Windows sandbox target state, D5).
 */
const installRecord = String.raw`Tau\Sandbox\state\install.json`;

/** The bundled sandbox payload, relative to the installation directory (`windowsShellSandboxEnvironment`). */
const payload = String.raw`resources\windows-sandbox\win32-x64`;

/** The launcher, which hands `revoke` to the component beside it. */
const launcher = String.raw`${payload}\tau-sandbox-launcher.exe`;

/** The component: `plan` and `setup` run from here, the same payload the app's Set up action runs. */
const component = String.raw`${payload}\tau-sandbox-component.exe`;

/** An NSIS compile-time symbol reference, kept out of JavaScript's template syntax. */
const symbol = (name: string): string => ['$', '{', name, '}'].join('');

/**
 * The person's SID from the installer's own token (`TOKEN_USER`), as `S-1-…` in `$R1`, or empty when it cannot be read.
 * The installer runs unelevated as the person, so this is whose sandbox account setup creates, fixed before the prompt
 * an administrator may answer.
 */
const readInstallingSid = [
  '    StrCpy $R1 ""',
  "    System::Call 'kernel32::GetCurrentProcess() p .R2'",
  "    System::Call 'advapi32::OpenProcessToken(p R2, i 8, *p .R3) i .R0'",
  `    ${symbol('if')} $R0 != 0`,
  "      System::Call 'advapi32::GetTokenInformation(p R3, i 1, p 0, i 0, *i .R4)'",
  `      ${symbol('if')} $R4 > 0`,
  '        System::Alloc $R4',
  '        Pop $R5',
  "        System::Call 'advapi32::GetTokenInformation(p R3, i 1, p R5, i R4, *i .R4) i .R0'",
  `        ${symbol('if')} $R0 != 0`,
  "          System::Call '*$R5(p .R6)'",
  "          System::Call 'advapi32::ConvertSidToStringSidW(p R6, *p .R7) i .R0'",
  `          ${symbol('if')} $R0 != 0`,
  `            System::Call 'kernel32::lstrcpynW(w .R1, p R7, i ${symbol('NSIS_MAX_STRLEN')})'`,
  "            System::Call 'kernel32::LocalFree(p R7)'",
  `          ${symbol('endIf')}`,
  `        ${symbol('endIf')}`,
  '        System::Free $R5',
  `      ${symbol('endIf')}`,
  "      System::Call 'kernel32::CloseHandle(p R3)'",
  `    ${symbol('endIf')}`,
];

/** The registers `readInstallingSid` uses, saved around it. */
const savedRegisters = ['$R0', '$R1', '$R2', '$R3', '$R4', '$R5', '$R6', '$R7'] as const;

/**
 * The include's text.
 *
 * @param input - The protocol key under `HKCU` (`Software\Classes\tau` or `…\tau-staging`) and the product name.
 * @returns NSIS source defining `customInstall` and `customUnInstall`.
 */
export const windowsInstallerInclude = (input: Readonly<{ protocolKey: string; name: string }>): string =>
  [
    '!macro customInstall',
    `  WriteRegStr HKCU "${input.protocolKey}" "" "URL:${input.name}"`,
    `  WriteRegStr HKCU "${input.protocolKey}" "URL Protocol" ""`,
    String.raw`  WriteRegStr HKCU "${input.protocolKey}\shell\open\command" "" '"$INSTDIR\Tau.exe" "%1"'`,
    // A fresh install provisions the sandbox; an update never elevates (Q1).
    `  ${symbol('ifNot')} ${symbol('isUpdated')}`,
    `  ${symbol('andIf')} ${symbol('FileExists')} "$INSTDIR\\${component}"`,
    '    Push $R0',
    '    Push $R1',
    '    Push $R2',
    '    Push $R3',
    '    Push $R4',
    '    Push $R5',
    '    Push $R6',
    '    Push $R7',
    ...readInstallingSid,
    `    ${symbol('if')} $R1 != ""`,
    `      nsExec::ExecToStack '"$INSTDIR\\${component}" plan --for-user $R1'`,
    '      Pop $R0',
    '      Pop $R2',
    '      StrCpy $R2 $R2 9',
    `      ${symbol('if')} $R0 == 0`,
    `      ${symbol('andIf')} $R2 == "provision"`,
    // One prompt. Declined, cancelled or failed, the install still completes and the app starts not-provisioned.
    `        ExecShellWait "runas" "$INSTDIR\\${component}" "setup --for-user $R1" SW_HIDE`,
    `      ${symbol('endIf')}`,
    `    ${symbol('endIf')}`,
    '    ClearErrors',
    '    Pop $R7',
    '    Pop $R6',
    '    Pop $R5',
    '    Pop $R4',
    '    Pop $R3',
    '    Pop $R2',
    '    Pop $R1',
    '    Pop $R0',
    `  ${symbol('endIf')}`,
    '!macroend',
    '!macro customUnInstall',
    '  Push $0',
    String.raw`  ReadRegStr $0 HKCU "${input.protocolKey}\shell\open\command" ""`,
    String.raw`  StrCmp $0 '"$INSTDIR\Tau.exe" "%1"' 0 +2`,
    `  DeleteRegKey HKCU "${input.protocolKey}"`,
    '  Pop $0',
    // An update runs the old uninstaller with `--updated`; the sandbox stays for the new version.
    `  ${symbol('ifNot')} ${symbol('isUpdated')}`,
    '    Push $1',
    ...savedRegisters.map((register) => `    Push ${register}`),
    '    ReadEnvStr $1 ProgramW6432',
    '    StrCmp $1 "" tau_sandbox_revoked',
    `    IfFileExists "$1\\${installRecord}" 0 tau_sandbox_revoked`,
    `    IfFileExists "$INSTDIR\\${launcher}" 0 tau_sandbox_revoked`,
    // Only the person uninstalling leaves: other people's sandbox accounts stay, and the last person takes the
    // component with them (D13). Without their SID nobody is revoked, rather than everyone.
    ...readInstallingSid,
    '    StrCmp $R1 "" tau_sandbox_revoked',
    `    ExecShellWait "runas" "$INSTDIR\\${launcher}" "revoke --for-user $R1" SW_HIDE`,
    '    ClearErrors',
    '    tau_sandbox_revoked:',
    ...savedRegisters.toReversed().map((register) => `    Pop ${register}`),
    '    Pop $1',
    `  ${symbol('endIf')}`,
    '!macroend',
    '',
  ].join('\n');
