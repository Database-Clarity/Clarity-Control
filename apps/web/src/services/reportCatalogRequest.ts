export const reportCatalogUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data-bundle/report-items.json';

let early: Promise<Response> | undefined;

async function ask(): Promise<Response> {
  const response = await fetch(reportCatalogUrl, { cache: 'no-cache' });
  // Read to the end: the browser pauses the download of a large body nobody reads.
  return new Response(await response.arrayBuffer(), response);
}

/** Asks for the catalog before the code that reads it is here. No schemas in this file. */
export function requestReportCatalog(): void {
  early = ask();
  // The load that takes the answer reports its failure.
  early.catch(() => undefined);
}

/** The early answer, once: every later load asks again. */
export function reportCatalogResponse(): Promise<Response> {
  const answer = early ?? ask();
  early = undefined;
  return answer;
}
