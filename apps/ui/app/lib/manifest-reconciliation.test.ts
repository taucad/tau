import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { sha256Bytes } from '@taucad/utils/hash';
import { noteManifestReconciled, reconciledManifest, useReconciledManifest } from '#lib/manifest-reconciliation.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const projectA = routeKeyFixture('project-a');
const projectB = routeKeyFixture('project-b');
const projectE = routeKeyFixture('project-e');
const projectC = routeKeyFixture('project-c');
const projectD = routeKeyFixture('project-d');

const encoder = new TextEncoder();

describe('manifest reconciliation (STO-25)', () => {
  it('names the digest of the bytes the loaded manifest was found equal to', async () => {
    const bytes = encoder.encode('{"name":"Gear"}');
    noteManifestReconciled(projectA, bytes);
    /* Unknown until hashed, never an older finding's. */
    expect(reconciledManifest(projectA)).toBeUndefined();
    const digest = await sha256Bytes(bytes);
    await expect.poll(() => reconciledManifest(projectA)).toBe(digest);
    noteManifestReconciled(projectA, undefined);
    expect(reconciledManifest(projectA)).toBeUndefined();
  });

  it('lets only the latest finding speak when an older digest settles after it', async () => {
    const older = encoder.encode('{"name":"Placeholder"}');
    noteManifestReconciled(projectB, older);
    /* A reload begins before the older digest is known. */
    noteManifestReconciled(projectB, undefined);
    await sha256Bytes(older);
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    expect(reconciledManifest(projectB)).toBeUndefined();
  });

  it('keeps a finding through a re-check of the same bytes, never closing for the time a digest takes', async () => {
    const bytes = encoder.encode('{"name":"Shaft"}');
    noteManifestReconciled(projectE, bytes);
    const digest = await sha256Bytes(bytes);
    await expect.poll(() => reconciledManifest(projectE)).toBe(digest);
    noteManifestReconciled(projectE, bytes);
    expect(reconciledManifest(projectE)).toBe(digest);
  });

  it('keeps each project to its own finding, and tells a component when it changes', async () => {
    const bytes = encoder.encode('{"name":"Bracket"}');
    const { result } = renderHook(() => useReconciledManifest(projectC));
    expect(result.current).toBeUndefined();
    act(() => {
      noteManifestReconciled(projectC, bytes);
    });
    const digest = await sha256Bytes(bytes);
    await expect.poll(() => result.current).toBe(digest);
    expect(reconciledManifest(projectD)).toBeUndefined();
    act(() => {
      noteManifestReconciled(projectC, undefined);
    });
    expect(result.current).toBeUndefined();
  });
});
