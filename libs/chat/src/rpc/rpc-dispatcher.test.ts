import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { rpcName } from '#constants/rpc.constants.js';
import type { RpcDependencies, RpcParameterClient, RpcRuntimeClient } from '#rpc/rpc-dependencies.js';
import { createRpcDispatcher } from '#rpc/rpc-dispatcher.js';
import { parameterRequestIdSchema } from '@taucad/project-core/parameter-request-id';

describe('createRpcDispatcher invocation context', () => {
  it('refuses a pre-aborted call before invoking any dependency', async () => {
    const dependencies = mock<RpcDependencies>();
    const evaluateModel = vi.fn<RpcRuntimeClient['evaluateModel']>();
    dependencies.kernelClient.evaluateModel = evaluateModel;
    const controller = new AbortController();
    const reason = new Error('stopped before handler');
    controller.abort(reason);

    await expect(
      createRpcDispatcher(dependencies).dispatch(
        { rpcName: rpcName.evaluateModel, args: { targetFile: 'main.ts' } },
        { signal: controller.signal },
      ),
    ).rejects.toBe(reason);
    expect(evaluateModel).not.toHaveBeenCalled();
  });

  it('passes the same context object separately from the RPC call', async () => {
    const dependencies = mock<RpcDependencies>();
    const controller = new AbortController();
    const context = { signal: controller.signal };
    const evaluateModel = vi.fn<RpcRuntimeClient['evaluateModel']>(async () => ({
      success: true,
      status: 'ready',
      kernelIssues: [],
    }));
    dependencies.kernelClient.evaluateModel = evaluateModel;
    const call = { rpcName: rpcName.evaluateModel, args: { targetFile: 'main.ts' } } as const;

    await createRpcDispatcher(dependencies).dispatch(call, context);

    expect(evaluateModel.mock.calls[0]?.[1]).toBe(context);
    expect(call.args).not.toHaveProperty('signal');
  });

  it('returns a mutating business outcome when cancellation arrives after admission', async () => {
    const dependencies = mock<RpcDependencies>();
    const controller = new AbortController();
    const expected = {
      sourceRevision: 'source',
      manifestRevision: 'manifest',
      valueRevision: 'value',
      dependencyRevision: 'dependency',
    };
    dependencies.parameters = {
      getParameters: vi.fn<RpcParameterClient['getParameters']>(),
      applyParameterOperation: vi.fn<RpcParameterClient['applyParameterOperation']>(async () => {
        controller.abort(new Error('reply lost after admission'));
        return {
          success: true,
          outcome: {
            status: 'committed',
            requestId: parameterRequestIdSchema.parse('agent:1'),
            revision: expected,
            write: 'applied',
          },
        };
      }),
    };

    await expect(
      createRpcDispatcher(dependencies).dispatch(
        {
          rpcName: rpcName.applyParameterOperation,
          args: {
            action: 'propose',
            targetFile: 'main.ts',
            requestId: parameterRequestIdSchema.parse('agent:1'),
            expected,
            pressure: 'final',
            operation: {
              kind: 'native-value',
              group: 'default',
              pointer: '/width',
              value: 25,
            },
          },
        },
        { signal: controller.signal },
      ),
    ).resolves.toMatchObject({ success: true, outcome: { status: 'committed' } });
  });
});
