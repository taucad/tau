/**
 * The external-agent CLIs on this computer, on a desktop build whose shell reads them (ACP agent policy rule 16).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { desktopBridge } from '@taucad/files-ui/filesystem/desktop-bridge';
import type { AgentInstalls } from '@taucad/types/desktop-agent-installs';
import { isDesktopTarget } from '#lib/build-target.js';

/** The CLIs on this computer, and the two things a person can ask about them. @public */
export type AgentInstallsView = {
  /** One entry per installed agent; `undefined` until the first answer, and always where there is no desktop shell. */
  readonly agents: readonly AgentInstalls[] | undefined;
  /** Whether a check the person asked for is running. */
  readonly isChecking: boolean;
  /** Read the CLIs, and ask for their newest versions, again now. */
  readonly check: () => Promise<void>;
  /** Run an agent's turns with another of its copies. */
  readonly choose: (agentId: string, path: string) => Promise<void>;
};

/**
 * Follow this computer's external-agent CLIs while mounted.
 *
 * @returns The CLIs, and `check` and `choose`.
 * @public
 */
export const useAgentInstalls = (): AgentInstallsView => {
  const [agents, setAgents] = useState<readonly AgentInstalls[]>();
  const [isChecking, setIsChecking] = useState(false);
  const isMounted = useRef(true);

  /* A failed answer leaves the last one: the CLIs are still what they were. */
  const read = useCallback(async (ask: () => Promise<readonly AgentInstalls[]>): Promise<void> => {
    try {
      const next = await ask();
      if (isMounted.current) {
        setAgents(next);
      }
    } catch (error) {
      console.error('[useAgentInstalls] the agent CLIs could not be read', error);
    }
  }, []);

  useEffect(() => {
    isMounted.current = true;
    const installs = isDesktopTarget() ? desktopBridge()?.agentInstalls : undefined;
    if (installs === undefined) {
      return undefined;
    }
    const list = async (): Promise<void> => {
      const next = await installs.list().catch(() => undefined);
      if (isMounted.current && next !== undefined) {
        setAgents(next);
      }
    };
    void list();
    const stop = installs.onChanged(() => {
      void list();
    });
    return () => {
      isMounted.current = false;
      stop();
    };
  }, []);

  const check = useCallback(async (): Promise<void> => {
    const installs = desktopBridge()?.agentInstalls;
    if (installs === undefined) {
      return;
    }
    setIsChecking(true);
    await read(async () => installs.check());
    if (isMounted.current) {
      setIsChecking(false);
    }
  }, [read]);

  const choose = useCallback(
    async (agentId: string, path: string): Promise<void> => {
      const installs = desktopBridge()?.agentInstalls;
      if (installs !== undefined) {
        await read(async () => installs.choose(agentId, path));
      }
    },
    [read],
  );

  return { agents, isChecking, check, choose };
};
