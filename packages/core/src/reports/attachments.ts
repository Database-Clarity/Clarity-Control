export const maxReportFiles = 3;
export const maxReportFileBytes = 512 * 1024;
export const maxReportFilesBytes = maxReportFiles * maxReportFileBytes;
export const maxReportFileName = 120;
export const maxReportFileNote = 500;
export const reportFileMetadataHeader = 'X-Report-File-Metadata';

export interface ReportFileMetadata {
  name: string;
  note: string;
}
