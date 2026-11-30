import { createContext, useContext } from 'react';

export const feedbackOrigin = 'https://feedback.d2clarity.com';
export const feedbackPath = '/feedback';

// The old editor-hosted public pages still resolve their own routes.
export const ReportBase = createContext('/report');
export const useReportBase = () => useContext(ReportBase);

export function feedbackUrl(suffix = ''): string {
  return `${feedbackOrigin}/#${feedbackPath}${suffix}`;
}
