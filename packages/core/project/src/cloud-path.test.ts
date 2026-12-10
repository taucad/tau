import { describe, expect, it } from 'vitest';
import { cloudGitRemoteUrl, cloudGitUrl, cloudProjectUrl, isCloudGitRemoteOf } from '@taucad/project-core/cloud-path';
import { projectIdSchema } from '@taucad/project-core/project-id';

const projectId = projectIdSchema.parse('proj_A1b2C3d4E5f6G7h8I9j0K');
const otherProjectId = projectIdSchema.parse('proj_Z9y8X7w6V5u4T3s2R1q0P');

describe('cloudProjectUrl', () => {
  it('should name the project under /v1/projects, trimming the origin once', () => {
    expect(cloudProjectUrl('https://api.tau.new', projectId)).toBe(`https://api.tau.new/v1/projects/${projectId}`);
    expect(cloudProjectUrl('https://api.tau.new///', projectId)).toBe(`https://api.tau.new/v1/projects/${projectId}`);
  });

  it('should append each segment encoded once', () => {
    expect(cloudProjectUrl('https://api.tau.new/', projectId, 'git', 'pushes')).toBe(
      `https://api.tau.new/v1/projects/${projectId}/git/pushes`,
    );
    expect(cloudProjectUrl('https://tau.test/api', projectId, 'collaborators', 'a b@example.com')).toBe(
      `https://tau.test/api/v1/projects/${projectId}/collaborators/a%20b%40example.com`,
    );
  });
});

describe('cloudGitUrl and cloudGitRemoteUrl', () => {
  it('should name the repository under /v1/git', () => {
    expect(cloudGitUrl('https://api.tau.new/', projectId, 'refs')).toBe(`https://api.tau.new/v1/git/${projectId}/refs`);
    expect(cloudGitRemoteUrl('https://api.tau.new/', projectId)).toBe(`https://api.tau.new/v1/git/${projectId}.git`);
  });
});

describe('isCloudGitRemoteOf', () => {
  it('should match the project repository on any origin, with or without .git and trailing slashes', () => {
    expect(isCloudGitRemoteOf(cloudGitRemoteUrl('https://api.tau.new', projectId), projectId)).toBe(true);
    expect(isCloudGitRemoteOf(`https://elsewhere.test/v1/git/${projectId}/`, projectId)).toBe(true);
    expect(isCloudGitRemoteOf(`https://elsewhere.test/v1/git/${projectId}.git/`, projectId)).toBe(true);
  });

  it('should not match another project or another path', () => {
    expect(isCloudGitRemoteOf(cloudGitRemoteUrl('https://api.tau.new', otherProjectId), projectId)).toBe(false);
    expect(isCloudGitRemoteOf('https://github.com/acme/parts.git', projectId)).toBe(false);
  });
});
