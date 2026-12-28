import { useId } from 'react';
import { SettingsGroup, SettingsItem, SettingsRow } from '@taucad/settings-ui/components/settings/settings-item';
import type { SettingKey } from '@taucad/settings-ui/components/settings/settings-catalogue';
import { Switch } from '@taucad/ui/components/switch';
import { formatKeyCombination } from '@taucad/ui/utils/keys';
import { usePlatform } from '@taucad/ui/hooks/use-platform';
import { sendNowKeyCombination } from '#components/chat/chat-textarea-submit-button.js';
import { useCookie } from '#hooks/use-cookie.js';
import { chatTestingEnabledDefault, cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { useDeploymentMode } from '#cloud/use-deployment-mode.js';
import { DefaultPermissionsSetting } from '#components/settings/default-permissions-setting.js';
import { ExternalAgentSettings } from '#components/settings/external-agent-settings.js';
import { desktopBridge } from '@taucad/files-ui/filesystem/desktop-bridge';
import { desktopPermissions } from '@taucad/files-ui/filesystem/desktop-permissions';
import { SetupAnswersRow } from '@taucad/settings-ui/components/settings/setup-answers-row';
import type { SetupAnswerNames } from '@taucad/settings-ui/components/settings/setup-answers-row';
import { PersonSettingsHost } from '#components/settings/person-settings-host.js';
import { goalCopy, languageCopy, toolCopy } from '#components/onboarding/setup-copy.js';
import { setupAnswersCopy } from '@taucad/settings-ui/components/settings/setup-answers-copy';
import { isDesktopTarget } from '#lib/build-target.js';
import { useFeatureState } from '#flags/use-feature.js';
import { useOnboardingTelemetry } from '#telemetry/onboarding-telemetry.js';

/** Setup's names for each answer, so the Setup answers row reads as setup does. */
const setupAnswerNames: SetupAnswerNames = { goals: goalCopy, tools: toolCopy, languages: languageCopy };

function SwitchSetting({
  settingId,
  title,
  description,
  info,
  isChecked,
  onIsCheckedChange,
}: {
  readonly settingId: SettingKey;
  readonly title: string;
  readonly description: string;
  readonly info?: React.ReactNode;
  readonly isChecked: boolean;
  readonly onIsCheckedChange: (isChecked: boolean) => void;
}): React.JSX.Element | undefined {
  const id = useId();
  // The row's text labels the switch, so the whole row is its target: the bare switch alone is too small to tap.
  return (
    <SettingsRow
      settingId={settingId}
      htmlFor={id}
      title={title}
      description={description}
      {...(info === undefined ? {} : { info })}
      control={<Switch id={id} aria-label={title} checked={isChecked} onCheckedChange={onIsCheckedChange} />}
    />
  );
}

/** The switch and the answers row, present only while the onboarding surface is on. */
function SetupAnswersGroup(): React.JSX.Element {
  const [isPersonShared, setIsPersonShared] = useCookie(cookieName.chatCtxPerson, true);
  const telemetry = useOnboardingTelemetry();

  return (
    <SettingsGroup title={setupAnswersCopy.group}>
      <SwitchSetting
        settingId='use-setup-answers'
        title={setupAnswersCopy.switchTitle}
        description={setupAnswersCopy.switchDescription}
        isChecked={isPersonShared}
        onIsCheckedChange={(isChecked) => {
          setIsPersonShared(isChecked);
          telemetry.setupAnswersSwitchChanged({ enabled: isChecked });
        }}
      />
      <PersonSettingsHost>
        <SetupAnswersRow names={setupAnswerNames} />
      </PersonSettingsHost>
    </SettingsGroup>
  );
}

export function AgentSettings(): React.JSX.Element {
  const isOnboardingEnabled = useFeatureState('onboarding') === 'on';
  const isFunded = useDeploymentMode().state === 'funded';
  const [showCredits, setShowCredits] = useCookie(cookieName.chatModelCost, true);
  const [includeFileSystem, setIncludeFileSystem] = useCookie(cookieName.chatCtxFs, true);
  const [includeActiveFile, setIncludeActiveFile] = useCookie(cookieName.chatCtxActive, true);
  const [includeOpenFiles, setIncludeOpenFiles] = useCookie(cookieName.chatCtxOpen, true);
  const [testingEnabled, setTestingEnabled] = useCookie(cookieName.chatTestingEnabled, chatTestingEnabledDefault);
  const [isQueueingFollowUps, setIsQueueingFollowUps] = useCookie(cookieName.chatQueueFollowUps, false);
  const sendNowKeys = formatKeyCombination(sendNowKeyCombination, usePlatform());

  return (
    <div className='flex flex-col gap-6 pb-6'>
      <SettingsGroup title='Chat'>
        {isFunded ? (
          <SwitchSetting
            settingId='show-credits'
            title='Show credits'
            description='Show the credits each message used'
            isChecked={showCredits}
            onIsCheckedChange={setShowCredits}
          />
        ) : null}
        <SwitchSetting
          settingId='queue-follow-ups'
          title='Queue follow-ups'
          description='Hold messages sent while the agent works until it finishes'
          info={
            <>
              <p>Off: a message you send while the agent works stops its turn and is sent now. Work so far is kept.</p>
              <p>On: it waits until the turn finishes. Press {sendNowKeys} or Send now to send it right away.</p>
            </>
          }
          isChecked={isQueueingFollowUps}
          onIsCheckedChange={setIsQueueingFollowUps}
        />
        <SwitchSetting
          settingId='testing-tools'
          title='Testing tools'
          description='Let the agent run and edit tests'
          isChecked={testingEnabled}
          onIsCheckedChange={setTestingEnabled}
        />
      </SettingsGroup>

      <SettingsGroup title='Context'>
        <SwitchSetting
          settingId='filesystem-context'
          title='Project files'
          description='Include the project file tree'
          isChecked={includeFileSystem}
          onIsCheckedChange={setIncludeFileSystem}
        />
        <SwitchSetting
          settingId='active-file'
          title='Active file'
          description='Include the file you are editing'
          isChecked={includeActiveFile}
          onIsCheckedChange={setIncludeActiveFile}
        />
        <SwitchSetting
          settingId='open-tabs'
          title='Open files'
          description='Include every file open in the editor'
          isChecked={includeOpenFiles}
          onIsCheckedChange={setIncludeOpenFiles}
        />
      </SettingsGroup>

      {isOnboardingEnabled ? <SetupAnswersGroup /> : null}

      {isDesktopTarget() && desktopBridge()?.agentInstalls !== undefined ? <ExternalAgentSettings /> : null}

      {desktopPermissions() === undefined ? null : (
        <SettingsItem settingId='default-permissions'>
          <SettingsGroup title='Permissions'>
            <DefaultPermissionsSetting />
          </SettingsGroup>
        </SettingsItem>
      )}
    </div>
  );
}
