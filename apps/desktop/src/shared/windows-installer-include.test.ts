import { describe, expect, it } from 'vitest';

import { windowsInstallerInclude } from '#shared/windows-installer-include.js';

/** An NSIS symbol reference, spelled without JavaScript's template syntax. */
const symbol = (name: string): string => ['$', '{', name, '}'].join('');

describe('windowsInstallerInclude', () => {
  const include = windowsInstallerInclude({
    protocolKey: String.raw`Software\Classes\tau-staging`,
    name: 'Tau Staging',
  });
  const macro = (name: string): string => {
    const start = include.indexOf(`!macro ${name}\n`);
    expect(start).toBeGreaterThanOrEqual(0);
    return include.slice(start, include.indexOf('!macroend', start) + '!macroend'.length);
  };

  it('should register and remove only its own protocol handler, unchanged from the shipped include', () => {
    expect(macro('customInstall').split('\n').slice(0, 4).join('\n')).toBe(
      String.raw`!macro customInstall
  WriteRegStr HKCU "Software\Classes\tau-staging" "" "URL:Tau Staging"
  WriteRegStr HKCU "Software\Classes\tau-staging" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\tau-staging\shell\open\command" "" '"$INSTDIR\Tau.exe" "%1"'`,
    );
    expect(macro('customUnInstall')).toContain(
      String.raw`  Push $0
  ReadRegStr $0 HKCU "Software\Classes\tau-staging\shell\open\command" ""
  StrCmp $0 '"$INSTDIR\Tau.exe" "%1"' 0 +2
  DeleteRegKey HKCU "Software\Classes\tau-staging"
  Pop $0`,
    );
  });

  it('should revoke the Windows sandbox, elevated, on a real uninstall where setup ran, and never on an update', () => {
    const text = macro('customUnInstall');
    const registers = ['$R0', '$R1', '$R2', '$R3', '$R4', '$R5', '$R6', '$R7'];
    expect(text).toContain(
      [
        `  ${symbol('ifNot')} ${symbol('isUpdated')}`,
        '    Push $1',
        ...registers.map((register) => `    Push ${register}`),
        '    ReadEnvStr $1 ProgramW6432',
        '    StrCmp $1 "" tau_sandbox_revoked',
        String.raw`    IfFileExists "$1\Tau\Sandbox\state\install.json" 0 tau_sandbox_revoked`,
        String.raw`    IfFileExists "$INSTDIR\resources\windows-sandbox\win32-x64\tau-sandbox-launcher.exe" 0 tau_sandbox_revoked`,
      ].join('\n'),
    );
    expect(text).toContain(
      [
        '    StrCmp $R1 "" tau_sandbox_revoked',
        String.raw`    ExecShellWait "runas" "$INSTDIR\resources\windows-sandbox\win32-x64\tau-sandbox-launcher.exe" "revoke --for-user $R1" SW_HIDE`,
        '    ClearErrors',
        '    tau_sandbox_revoked:',
        ...registers.toReversed().map((register) => `    Pop ${register}`),
        '    Pop $1',
        `  ${symbol('endIf')}`,
      ].join('\n'),
    );
  });

  /* Windows sandbox target state, W5 and D13: only the person uninstalling leaves. */
  it('should revoke only the uninstalling person, read from their own token, and nobody without a SID', () => {
    const text = macro('customUnInstall');
    const sid = text.indexOf('advapi32::ConvertSidToStringSidW(p R6, *p .R7)');
    const guard = text.indexOf('    StrCmp $R1 "" tau_sandbox_revoked');
    const revoke = text.indexOf('"revoke --for-user $R1"');
    expect(sid).toBeGreaterThan(text.indexOf('IfFileExists "$INSTDIR'));
    expect(guard).toBeGreaterThan(sid);
    expect(revoke).toBeGreaterThan(guard);
    expect(text).not.toContain('"revoke"');
  });

  /* Windows sandbox target state, D2 and W3: provisioning moves into install. */
  describe('provisioning at install', () => {
    const install = (): string => macro('customInstall');
    const component = String.raw`$INSTDIR\resources\windows-sandbox\win32-x64\tau-sandbox-component.exe`;

    it('should read the installing person from its own token, before anything elevates', () => {
      const text = install();
      const sid = text.indexOf('advapi32::ConvertSidToStringSidW(p R6, *p .R7)');
      expect(sid).toBeGreaterThan(0);
      expect(text).toContain('advapi32::OpenProcessToken(p R2, i 8, *p .R3)');
      expect(text).toContain('advapi32::GetTokenInformation(p R3, i 1, p R5, i R4, *i .R4)');
      expect(sid).toBeLessThan(text.indexOf('plan --for-user'));
      expect(sid).toBeLessThan(text.indexOf('runas'));
    });

    it('should ask the component for its plan unelevated, and run setup elevated only on provision', () => {
      expect(install()).toContain(
        [
          `    ${symbol('if')} $R1 != ""`,
          `      nsExec::ExecToStack '"${component}" plan --for-user $R1'`,
          '      Pop $R0',
          '      Pop $R2',
          '      StrCpy $R2 $R2 9',
          `      ${symbol('if')} $R0 == 0`,
          `      ${symbol('andIf')} $R2 == "provision"`,
          `        ExecShellWait "runas" "${component}" "setup --for-user $R1" SW_HIDE`,
          `      ${symbol('endIf')}`,
          `    ${symbol('endIf')}`,
          '    ClearErrors',
        ].join('\n'),
      );
      /* One elevated child, and nothing else in the installer runs elevated. */
      expect(install().match(/runas/gu)).toHaveLength(1);
      expect(install()).not.toMatch(/upgrade|migrate/u);
    });

    it('should provision only on a fresh install with the component bundled, never on an update', () => {
      expect(install()).toContain(
        [
          `  ${symbol('ifNot')} ${symbol('isUpdated')}`,
          `  ${symbol('andIf')} ${symbol('FileExists')} "${component}"`,
        ].join('\n'),
      );
      const guarded = install().slice(install().indexOf(`${symbol('ifNot')} ${symbol('isUpdated')}`));
      expect(guarded).toContain('runas');
      expect(install().slice(0, install().indexOf(`${symbol('ifNot')} ${symbol('isUpdated')}`))).not.toContain('runas');
    });

    /* UX02, installer half: a declined, cancelled or failed prompt still completes the install. */
    it('should complete the install whatever the prompt comes to: no abort, no error left set, registers restored', () => {
      expect(install()).not.toMatch(/\b(Abort|Quit|SetErrorLevel|MessageBox)\b/u);
      const text = install();
      expect(text.indexOf('ClearErrors')).toBeGreaterThan(text.indexOf('ExecShellWait'));
      const pushes = [...text.matchAll(/Push (\$R\d)/gu)].map((match) => match[1]);
      const pops = [...text.matchAll(/Pop (\$R\d)/gu)].map((match) => match[1]);
      /* Three pops read System::Alloc's and nsExec's answers; the rest restore the registers in reverse. */
      expect(pops.slice(3)).toStrictEqual([...pushes].reverse());
    });
  });
});
