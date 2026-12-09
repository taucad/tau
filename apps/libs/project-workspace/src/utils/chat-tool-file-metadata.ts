/** A listed file: a text count is present only where the listing could measure it (D4, EQ15). */
type FileMetadataDisplayInput =
  | {
      size: number;
      contentKind: 'text';
      lineCount?: number;
    }
  | {
      size: number;
      contentKind: 'binary';
    }
  | {
      size: number;
      contentKind?: undefined;
    };

export function formatToolFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes}B`;
  }

  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)}KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/**
 * A line count in the chat's one number format, grouped by thousands: `1 line`, `2,400 lines`.
 *
 * @param lineCount - How many lines.
 * @returns The count with its noun.
 */
export const formatLineCount = (lineCount: number): string =>
  `${lineCount.toLocaleString('en-US')} ${lineCount === 1 ? 'line' : 'lines'}`;

export function formatToolFileMetadata(input: FileMetadataDisplayInput): string {
  if (input.contentKind === 'binary') {
    return `binary, ${formatToolFileSize(input.size)}`;
  }
  if (input.contentKind === 'text' && input.lineCount !== undefined) {
    return `${formatLineCount(input.lineCount)}, ${formatToolFileSize(input.size)}`;
  }
  return formatToolFileSize(input.size);
}
