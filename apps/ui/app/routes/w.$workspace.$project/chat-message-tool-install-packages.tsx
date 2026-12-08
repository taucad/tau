import { CircleAlert, Package, XCircle } from 'lucide-react';
import type { ToolInvocation } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardListItem,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { CappedRowList, countOf } from '#routes/w.$workspace.$project/chat-tool-rows.js';

type InstallPackagesInvocation = ToolInvocation<typeof toolName.installPackages>;
type InstallPackagesOutput = Extract<InstallPackagesInvocation, { state: 'output-available' }>['output'];
/** What a call asked, whole or still streaming. */
type InstallPackagesInput =
  | Readonly<{
      add?: Readonly<Record<string, unknown>>;
      remove?: ReadonlyArray<string | undefined>;
      upgrade?: ReadonlyArray<string | undefined>;
    }>
  | undefined;
type PackageIssue = InstallPackagesOutput['issues'][number];

/** What a call asked to change: the names it adds, removes and upgrades. */
type Request = Readonly<{ add: readonly string[]; remove: readonly string[]; upgrade: readonly string[] }>;

const requestOf = (input: InstallPackagesInput): Request => ({
  add: Object.keys(input?.add ?? {}),
  remove: (input?.remove ?? []).filter((name) => name !== undefined),
  upgrade: (input?.upgrade ?? []).filter((name) => name !== undefined),
});

/** Issue codes as a closed line says why: "Couldn't add left-pad · no matching version". */
const issueWords: Readonly<Record<PackageIssue['code'], string>> = {
  'package-not-locked': 'not in the lock file',
  'package-not-installed': 'not installed',
  'lock-stale': 'lock file out of date',
  'lock-invalid': 'lock file unreadable',
  'integrity-mismatch': 'download didn’t match its checksum',
  'registry-unavailable': 'registry unavailable',
  'no-matching-version': 'no matching version',
  'peer-conflict': 'conflicting peer versions',
  'unsupported-dependency-protocol': 'unsupported dependency source',
  'package-unavailable-in-host': 'not available here',
  'install-script-skipped': 'install script skipped',
  'package-version-mismatch': 'version mismatch',
  'manifest-conflict': 'package.json conflict',
};

/** Issues the resolver reports beside a lock it still wrote (`@taucad/bundler-core` `resolveDependencyTree`). */
const warningIssueCodes: ReadonlySet<PackageIssue['code']> = new Set(['install-script-skipped']);

/** `simplex-noise 4.0.3` when its locked version is known, else its name. */
const named = (name: string, output: InstallPackagesOutput | undefined): string => {
  const locked = output?.packages.find((item) => item.name === name);
  return locked === undefined ? name : `${name} ${locked.version}`;
};

/** One name, or a count when there are more. */
const namesText = (names: readonly string[], output?: InstallPackagesOutput): string =>
  names.length === 1 ? named(names[0]!, output) : countOf(names.length, 'package');

/** The action a call took, without its outcome: "add simplex-noise", "remove left-pad", "install packages". */
export const packageAction = (input: InstallPackagesInput): string => {
  const { add, remove, upgrade } = requestOf(input);
  if (add.length > 0) {
    return `add ${namesText(add)}`;
  }
  if (remove.length > 0) {
    return `remove ${namesText(remove)}`;
  }
  if (upgrade.length > 0) {
    return `upgrade ${namesText(upgrade)}`;
  }
  return 'install packages';
};

type Reading = Readonly<{ verb: string; detail: string; isRefused: boolean }>;

/**
 * What one call did, as its header says it, from what it asked and whether `package.json` changed: "Added
 * simplex-noise 4.0.3", "Removed simplex-noise", "Couldn't add left-pad · no matching version".
 *
 * @param input - What the call asked.
 * @param output - What the install reports.
 * @returns The header's verb and what follows it.
 */
export const packagesReading = (input: InstallPackagesInput, output: InstallPackagesOutput): Reading => {
  const { add, remove, upgrade } = requestOf(input);
  /* A skipped install script is a warning beside a written lock, never why a change was refused. */
  const blockingIssue = output.issues.find((issue) => !warningIssueCodes.has(issue.code));
  const issueCount = output.issues.length;
  const changesManifest = add.length + remove.length > 0;
  /*
   * A refusal writes nothing: an asked-for change left package.json as it was, or no package is locked. A dependency
   * added again at its current range also leaves package.json as it was, so only a blocking issue refuses.
   */
  const isRefused =
    blockingIssue !== undefined && (changesManifest ? !output.manifestChanged : output.packages.length === 0);
  if (isRefused) {
    return { verb: 'Couldn’t', detail: `${packageAction(input)} · ${issueWords[blockingIssue.code]}`, isRefused };
  }
  const clauses = [
    ...(add.length === 0 ? [] : [`added ${namesText(add, output)}`]),
    ...(remove.length === 0 ? [] : [`removed ${namesText(remove)}`]),
    ...(upgrade.length === 0 ? [] : [`upgraded ${namesText(upgrade, output)}`]),
  ];
  const issues = issueCount === 0 ? [] : [countOf(issueCount, 'issue')];
  if (clauses.length === 0 && output.packages.length + issueCount === 0) {
    return { verb: 'No packages to install', detail: '', isRefused };
  }
  if (clauses.length === 0) {
    return {
      verb: output.lockChanged ? 'Installed' : 'Checked',
      detail: [countOf(output.packages.length, 'package'), ...issues].join(' · '),
      isRefused,
    };
  }
  const [first, ...rest] = clauses;
  const space = first!.indexOf(' ');
  return {
    verb: `${first!.charAt(0).toUpperCase()}${first!.slice(1, space)}`,
    detail: [first!.slice(space + 1), ...rest, ...issues].join(' · '),
    isRefused,
  };
};

/** The pending line: what the call is doing to which package. */
const pendingPhrase = (input: InstallPackagesInput): Readonly<{ verb: string; detail: string }> => {
  const { add, remove, upgrade } = requestOf(input);
  if (add.length > 0) {
    return { verb: 'Adding', detail: `${namesText(add)}…` };
  }
  if (remove.length > 0) {
    return { verb: 'Removing', detail: `${namesText(remove)}…` };
  }
  if (upgrade.length > 0) {
    return { verb: 'Upgrading', detail: `${namesText(upgrade)}…` };
  }
  return { verb: 'Installing', detail: 'packages…' };
};

/**
 * The transcript's record of one `install_packages` call: what it added, removed or upgraded, the issues it met, and
 * the direct dependencies as they are locked now.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `install_packages` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolInstallPackages({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.installPackages>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      const { verb, detail } = pendingPhrase(part.input);
      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Package} />
            <ChatToolCardTitle>
              <ChatToolLabel verb={verb}>
                <ChatToolDescription>{detail}</ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      const { packages, issues } = part.output;
      const reading = packagesReading(part.input, part.output);
      const hasBody = packages.length + issues.length > 0;
      return (
        <ChatToolCard
          variant='minimal'
          status={issues.length > 0 ? 'warning' : 'ready'}
          isCollapsible={hasBody}
          /* Outside a transcript (the Packages panel) the report answers the Install press, so a refusal shows. */
          isDefaultOpen={issues.length > 0}
        >
          <ChatToolCardHeader>
            <ChatToolCardIcon
              icon={reading.isRefused ? CircleAlert : Package}
              tone={reading.isRefused ? 'warning' : undefined}
            />
            <ChatToolCardTitle>
              <ChatToolLabel verb={reading.verb}>
                {reading.detail === '' ? undefined : <ChatToolDescription>{reading.detail}</ChatToolDescription>}
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          {hasBody ? (
            <ChatToolCardContent>
              <CappedRowList
                rows={[
                  ...issues.map((issue) => (
                    <ChatToolCardListItem
                      key={`${issue.code}:${issue.name ?? issue.message}`}
                      icon={CircleAlert}
                      iconClassName='text-warning'
                    >
                      {issue.message}
                    </ChatToolCardListItem>
                  )),
                  ...packages.map((item) => (
                    <ChatToolCardListItem key={item.path} icon={Package}>
                      <span className='font-mono'>
                        <span className='text-foreground'>{item.name}</span> {item.version}
                      </span>
                    </ChatToolCardListItem>
                  )),
                ]}
              />
            </ChatToolCardContent>
          ) : undefined}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      return (
        <ChatToolError
          errorText={part.errorText}
          icon={XCircle}
          noun='package install'
          action={packageAction(part.input)}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.installPackages} state: ${part.state}`);
    }
  }
}
