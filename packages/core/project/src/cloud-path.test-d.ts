import { describe, it } from 'vitest';
import { cloudGitRemoteUrl, cloudGitUrl, cloudProjectUrl, isCloudGitRemoteOf } from '@taucad/project-core/cloud-path';
import { generateProjectId, generateWorkingCopyId } from '@taucad/project-core/project-id';

const projectId = generateProjectId();
const workingCopyId = generateWorkingCopyId();
const routeKey: string = workingCopyId;

describe('cloud-path builders (charter I2)', () => {
  it('should accept a ProjectId', () => {
    cloudProjectUrl('https://api.tau.new', projectId, 'share');
    cloudGitUrl('https://api.tau.new', projectId, 'refs');
    cloudGitRemoteUrl('https://api.tau.new', projectId);
    isCloudGitRemoteOf('https://api.tau.new/v1/git/x.git', projectId);
  });

  it('should refuse a route key typed as a string', () => {
    // @ts-expect-error A route key is not a cloud project id.
    cloudProjectUrl('https://api.tau.new', routeKey);
    // @ts-expect-error A route key is not a cloud project id.
    cloudGitUrl('https://api.tau.new', routeKey);
    // @ts-expect-error A route key is not a cloud project id.
    cloudGitRemoteUrl('https://api.tau.new', routeKey);
    // @ts-expect-error A route key is not a cloud project id.
    isCloudGitRemoteOf('https://api.tau.new/v1/git/x.git', routeKey);
  });

  it('should refuse a WorkingCopyId', () => {
    // @ts-expect-error A working-copy key never names a cloud project.
    cloudProjectUrl('https://api.tau.new', workingCopyId);
    // @ts-expect-error A working-copy key never names a cloud project.
    cloudGitUrl('https://api.tau.new', workingCopyId);
    // @ts-expect-error A working-copy key never names a cloud project.
    cloudGitRemoteUrl('https://api.tau.new', workingCopyId);
    // @ts-expect-error A working-copy key never names a cloud project.
    isCloudGitRemoteOf('https://api.tau.new/v1/git/x.git', workingCopyId);
  });
});
