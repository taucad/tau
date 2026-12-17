// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatContextInsertionProvider, useChatContextInsertion } from '#components/chat-context-insertion.js';
import type { ChatContextReference } from '#components/chat-context-insertion.js';

const reference: ChatContextReference = { id: 'main.ts#gear', label: 'Gear', chipType: 'geometry' };

describe('ChatContextInsertionProvider', () => {
  it('should give references to the latest composer, and back to the one before it when that one leaves', () => {
    const { result } = renderHook(() => useChatContextInsertion(), { wrapper: ChatContextInsertionProvider });
    const lane = vi.fn();
    const gallery = vi.fn();
    result.current.registerContextReferenceInserter(lane);
    const leaveGallery = result.current.registerContextReferenceInserter(gallery);

    result.current.addContextReferences([reference]);
    expect(gallery).toHaveBeenCalledWith([reference]);
    expect(lane).not.toHaveBeenCalled();

    leaveGallery();
    result.current.addContextReferences([reference]);
    expect(lane).toHaveBeenCalledWith([reference]);
    expect(gallery).toHaveBeenCalledTimes(1);
  });
});
