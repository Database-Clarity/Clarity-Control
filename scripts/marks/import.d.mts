export interface MarkTables {
  types: Record<string, unknown>[];
  marks: Record<string, unknown>[];
  decisions: Record<string, unknown>[];
}
export const readbackSql: string;
export function blobSha(text: string): string;
export function fileRows(text: string): Promise<MarkTables>;
export function importSql(text: string, source: string, force?: boolean): Promise<string[]>;
export function databaseRows(text: string): MarkTables;
export function differences(file: MarkTables, database: MarkTables): string[];
export function exportFile(rows: MarkTables): string;
