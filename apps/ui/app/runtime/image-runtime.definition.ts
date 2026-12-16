import { defineRuntime } from '@taucad/runtime/worker';
import { fieldTranscoder, renderTranscoder } from '@taucad/image';

/** Image-only runtime for direct GLB and field transcoding. */
export const imageRuntime = defineRuntime({ transcoders: [renderTranscoder(), fieldTranscoder()] });
