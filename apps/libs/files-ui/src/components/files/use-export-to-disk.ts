import { useCallback, useState } from 'react';
import type { AnyActorRef } from 'xstate';
import type { ExportOffer, ExportResult, RuntimeClient, RuntimeDocument } from '@taucad/runtime';
import type { FileExtension } from '@taucad/types';
import { isRecord } from '@taucad/utils/schema';
import { toast } from '@taucad/ui/components/sonner';
import {
  bestRouteForActiveKernel,
  exportDocumentByIdWithValidatedInput,
  exportDocumentWithValidatedInput,
  routeForEvaluation,
} from '#utils/export-formats.utils.js';
import { downloadExportArtifactSet } from '@taucad/ui-core/utils/export-artifact-set.utils';

/**
 * The CAD actor as export reads it: a geometry unit's runtime client, active kernel, open document and capabilities.
 * The app's CAD machine actor satisfies it; nothing here sends it an event.
 *
 * @public
 */
export type CadExportActor = Pick<AnyActorRef, 'subscribe'> & {
  getSnapshot: () => {
    readonly context: Readonly<{
      kernelClient?: RuntimeClient;
      activeKernelId?: string;
      document?: RuntimeDocument;
      capabilities?: RuntimeClient['capabilities'];
      /** The current evaluation; its `exports` split an extension several exports share into one entry each. */
      evaluation?: Readonly<{ success: true; exports: readonly ExportOffer[] } | { success: false }>;
    }>;
  };
};

export type UseExportToDiskResult = {
  /**
   * Trigger an export of the given format on the supplied actor and download
   * the resulting blob to disk. Resolves once the toast/download have fired.
   * Failures are surfaced via toast; the promise still resolves. `exportId`
   * selects one of several exports that write `format`.
   */
  readonly exportToDisk: (cadActor: CadExportActor, format: FileExtension, exportId?: string) => Promise<void>;
  readonly isExporting: boolean;
};

/**
 * Encapsulates the single-click "export and download" pipeline shared by every
 * preview/exporter surface. Resolves the best route for the active kernel,
 * runs `kernelClient.export` with the route defaults, downloads the blob as
 * `${filenameBase}.${format}`, and surfaces success/failure via toast.
 *
 * The hook is project-context-free: callers pass the `cadActor` per call, so
 * a single hook instance can drive multiple geometry units without re-binding.
 */
export function useExportToDisk(filenameBase: string): UseExportToDiskResult {
  const [isExporting, setIsExporting] = useState(false);

  const exportToDisk = useCallback(
    async (cadActor: CadExportActor, format: FileExtension, exportId?: string): Promise<void> => {
      const { kernelClient, activeKernelId, document, evaluation } = cadActor.getSnapshot().context;

      const formatName = format.toUpperCase();
      const failed = `Couldn’t export as ${formatName}. Try again.`;
      if (!kernelClient || !activeKernelId || !document) {
        toast.error(failed);
        return;
      }

      setIsExporting(true);
      try {
        // The route this evaluation can serve, so a transcoded format gets its own route's defaults.
        const route = routeForEvaluation(
          kernelClient,
          bestRouteForActiveKernel(kernelClient, format, activeKernelId),
          evaluation?.success ? evaluation.exports : undefined,
        );
        if (!route || route.kernelId !== activeKernelId) {
          toast.error(`Couldn’t export as ${formatName}: this model can’t be saved in that format.`);
          return;
        }
        const exportFormat = route.targetFormat;
        let result: ExportResult;
        if (exportId === undefined) {
          // The runtime types route defaults as `any`; narrow them at the app boundary.
          const options: Record<string, unknown> = isRecord(route.exportOptions.defaults)
            ? route.exportOptions.defaults
            : {};
          result = await exportDocumentWithValidatedInput(document, route, { options });
        } else {
          // The extension's route defaults are not this export's; the runtime applies the export's own.
          result = await exportDocumentByIdWithValidatedInput(document, exportId);
        }

        if (!result.success) {
          const message = result.issues[0]?.message ?? failed;
          toast.error(message);
          return;
        }

        await downloadExportArtifactSet(result.files, {
          singleFileName: `${filenameBase}.${exportFormat}`,
          archiveName: `${filenameBase}-${exportId ?? exportFormat}.zip`,
        });
        toast.success(`Exported ${exportId ?? exportFormat.toUpperCase()}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : failed;
        toast.error(message);
      } finally {
        setIsExporting(false);
      }
    },
    [filenameBase],
  );

  return { exportToDisk, isExporting };
}
