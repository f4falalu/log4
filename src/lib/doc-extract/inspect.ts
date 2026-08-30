/**
 * Cheap document enumeration: discover a file's sections without fully parsing
 * it, so the user can choose what to import before paying the extraction cost.
 */

import type { DocFormat, ImportDoc, ImportSection } from './types';
import { EXTRACT_LIMITS } from './types';
import { classifyFile, rejectionReason } from './classify';
import { listXlsxSheets, previewCsv } from './sheet';
import { countPdfPages } from './pdf';
import { countDocxTables } from './docx';

/**
 * Sheets that are documentation rather than data. Pre-deselected but still
 * selectable — the heuristic should never remove a user's option.
 */
const NON_DATA_SHEET_RE = /^(instructions?|notes?|legend|readme|cover|summary|index|about)$/i;

function emptySection(
  docId: string,
  ordinal: number,
  kind: ImportSection['kind'],
  label: string,
  selected: boolean,
): ImportSection {
  return {
    id: `${docId}:s${ordinal}`,
    docId,
    kind,
    label,
    ordinal,
    selected,
    status: 'pending',
    progress: 0,
    headers: [],
    dataRows: [],
    mapping: {},
  };
}

function assertSize(file: File): void {
  const sizeMB = file.size / (1024 * 1024);
  if (sizeMB > EXTRACT_LIMITS.maxFileSizeMB) {
    throw new Error(
      `"${file.name}" is ${sizeMB.toFixed(1)} MB — the maximum is ${EXTRACT_LIMITS.maxFileSizeMB} MB. ` +
        `Split the file or remove unneeded sheets/pages.`,
    );
  }
}

/**
 * Enumerate a file's sections.
 *
 * Never throws for an unreadable document: returns a doc with
 * `status: 'error'` so one bad file among ten doesn't fail the whole batch.
 */
export async function inspectDocument(file: File, docId: string): Promise<ImportDoc> {
  const format: DocFormat | null = classifyFile(file);

  if (!format) {
    return {
      id: docId,
      file,
      format: 'csv',
      status: 'error',
      error: rejectionReason(file),
      sections: [],
    };
  }

  const base: ImportDoc = { id: docId, file, format, status: 'ready', sections: [] };

  try {
    assertSize(file);

    switch (format) {
      case 'csv': {
        const { rowCount, headers } = await previewCsv(file);
        const section = emptySection(docId, 0, 'sheet', file.name, true);
        section.previewRowCount = rowCount;
        section.previewHeaders = headers;
        return { ...base, sections: [section] };
      }

      case 'xlsx': {
        const sheets = await listXlsxSheets(file);
        const sections = sheets.slice(0, EXTRACT_LIMITS.maxSections).map((sheet) => {
          const isDocSheet = NON_DATA_SHEET_RE.test(sheet.name.trim());
          const looksLikeData = sheet.rowCount >= 1 && sheet.headers.filter(Boolean).length >= 2;
          const section = emptySection(
            docId,
            sheet.index,
            'sheet',
            sheet.name,
            !isDocSheet && looksLikeData,
          );
          section.previewRowCount = sheet.rowCount;
          section.previewHeaders = sheet.headers;
          return section;
        });
        return { ...base, sections };
      }

      case 'pdf': {
        const pageCount = await countPdfPages(file);
        const sections = Array.from(
          { length: Math.min(pageCount, EXTRACT_LIMITS.maxSections) },
          (_, i) => emptySection(docId, i, 'pdf', `Page ${i + 1}`, true),
        );
        return { ...base, sections };
      }

      case 'docx': {
        const tableCount = await countDocxTables(file);
        if (tableCount === 0) {
          // No tables: one section covering the document's raw text.
          return { ...base, sections: [emptySection(docId, 0, 'docx', file.name, true)] };
        }
        const sections = Array.from(
          { length: Math.min(tableCount, EXTRACT_LIMITS.maxSections) },
          (_, i) => emptySection(docId, i, 'docx', `Table ${i + 1}`, true),
        );
        return { ...base, sections };
      }

      case 'image': {
        const section = emptySection(docId, 0, 'image', file.name, true);
        section.previewUrl = URL.createObjectURL(file);
        return { ...base, sections: [section] };
      }
    }
  } catch (err) {
    return {
      ...base,
      status: 'error',
      error: err instanceof Error ? err.message : `Could not read "${file.name}".`,
      sections: [],
    };
  }
}
