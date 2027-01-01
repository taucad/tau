import { GithubRepositorySettings } from '#components/settings/github-repository-settings.js';
import { BrowserSettingsPanel } from '#components/browser/browser-settings.js';
import { AccountSettings } from '#components/auth/settings/account/account-settings.js';
import { SecuritySettings } from '#components/auth/settings/security/security-settings.js';
import { CloudBillingSettings } from '#cloud/settings-billing.js';
import { FileSystemSettings } from '#components/settings/filesystem-settings.js';
import { GeneralSettings } from '#components/settings/general-settings.js';
import { DataControlsSettings } from '#components/settings/data-controls-settings.js';
import { ExperimentalSettings } from '#components/settings/experimental-settings.js';
import { ModelSettings } from '#components/settings/model-settings.js';
import { AgentSettings } from '#components/settings/agent-settings.js';
import { SettingsAuthGate } from '#components/settings/settings-auth-gate.js';
import { useSectionsOpenedOnline } from '#components/settings/settings-offline-notice.js';
import { RemoteComputeSettings } from '#components/settings/remote-compute-settings.js';
import { ComputeReuseSettings } from '#components/settings/compute-reuse-settings.js';
import { MachinesSettings } from '#components/settings/machines-settings.js';
import { ViewerSettings } from '@taucad/settings-ui/components/settings/viewer/viewer-settings';
import { RenderingSettings } from '#components/settings/viewer/rendering-settings.js';
import { WorkbenchSettings } from '@taucad/settings-ui/components/settings/workbench/workbench-settings';
import { PersonSettingsHost } from '#components/settings/person-settings-host.js';
import type { SettingsSection } from '@taucad/settings-ui/components/settings/settings-section';
import { SettingsItem } from '@taucad/settings-ui/components/settings/settings-item';
import { DeploymentSettingsProvider } from '#components/settings/deployment-settings-provider.js';

/**
 * Keep authenticated sections behind their existing gate and mount only the active section. Its settings render
 * only when this deployment offers them, so the section receives the gated catalogue.
 *
 * Offline, what reads the server shows Tau's offline notice in place (the auth gate, which wraps
 * `SettingsNeedConnection`): Account, Security, Repositories and Compute's Tau host row. Billing shows the notice only
 * when not yet shown online in this dialog session; shown online once, it opens and stays mounted offline and disables
 * what would send a request, saying so once.
 * Data controls' Improve Tau and Close account rows are disabled and say so in their own descriptions. Every other section keeps its
 * settings on this device and works offline: General, Browser, the rest of Data controls, Viewer, Workbench, Compute reuse,
 * Machines, Agents, Filesystem, Experimental and Models, which reads the model catalog the shell carries and says it
 * is offline only when that catalog has no rows (`ModelSettings`).
 */
export function SettingsContent({ section }: { readonly section: SettingsSection }): React.JSX.Element {
  // Per Settings dialog session: Billing shown online once stays open offline, even after another section.
  const openedOnline = useSectionsOpenedOnline(section);
  return (
    <DeploymentSettingsProvider>
      <SectionContent section={section} isBillingOpenedOnline={openedOnline.has('billing')} />
    </DeploymentSettingsProvider>
  );
}

function SectionContent({
  section,
  isBillingOpenedOnline,
}: {
  readonly section: SettingsSection;
  readonly isBillingOpenedOnline: boolean;
}): React.JSX.Element {
  switch (section) {
    case 'browser': {
      return (
        <SettingsItem settingId='web-browser'>
          <BrowserSettingsPanel />
        </SettingsItem>
      );
    }
    case 'general': {
      return <GeneralSettings />;
    }
    case 'account': {
      return (
        <SettingsAuthGate>
          <SettingsItem settingId='profile'>
            <AccountSettings />
          </SettingsItem>
        </SettingsAuthGate>
      );
    }
    case 'security': {
      return (
        <SettingsAuthGate>
          <SecuritySettings />
        </SettingsAuthGate>
      );
    }
    case 'repositories': {
      return (
        <SettingsAuthGate>
          <GithubRepositorySettings />
        </SettingsAuthGate>
      );
    }
    case 'billing': {
      return (
        // Shown online once in this dialog session, Billing opens and stays mounted offline, so a payment the Add
        // credits dialog follows keeps its result.
        <SettingsAuthGate hasOpenedOnline={isBillingOpenedOnline}>
          <CloudBillingSettings />
        </SettingsAuthGate>
      );
    }
    case 'data-controls': {
      return <DataControlsSettings />;
    }
    case 'viewer': {
      return (
        <PersonSettingsHost>
          <ViewerSettings />
          <RenderingSettings />
        </PersonSettingsHost>
      );
    }
    case 'workbench': {
      return (
        <PersonSettingsHost>
          <WorkbenchSettings />
        </PersonSettingsHost>
      );
    }
    case 'compute': {
      return (
        <>
          <SettingsItem settingId='compute-reuse'>
            <ComputeReuseSettings />
          </SettingsItem>
          <SettingsAuthGate>
            <SettingsItem settingId='tau-host'>
              <RemoteComputeSettings />
            </SettingsItem>
          </SettingsAuthGate>
        </>
      );
    }
    case 'machines': {
      return (
        <SettingsItem settingId='machines'>
          <MachinesSettings />
        </SettingsItem>
      );
    }
    case 'models': {
      // Works offline from the catalog the shell carries; it says it is offline only when it has no rows.
      return (
        <SettingsItem settingId='model-picker'>
          <ModelSettings />
        </SettingsItem>
      );
    }
    case 'agents': {
      return <AgentSettings />;
    }
    case 'filesystem': {
      return <FileSystemSettings />;
    }
    case 'experimental': {
      return <ExperimentalSettings />;
    }
  }
}
