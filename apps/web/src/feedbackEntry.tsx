import React from 'react';
import ReactDOM from 'react-dom/client';
import { lazy } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import ReportPublicPage, {
  warmFeedbackItemRoute,
} from './features/reports/public/ReportPublicPage';
import { feedbackPath, ReportBase } from './features/reports/public/feedbackRoutes';
import { reportAppearance } from './features/reports/public/appearance';
import { SkeletonSuspense } from './ui/Skeleton';
import { LoadBoundary } from './ui/LoadBoundary';
import { trackKeyboardInset } from './ui/useKeyboardInset';
import { measureScrollBar } from './ui/scrollBar';
import './ui/global.scss';

const Callback = lazy(() =>
  import('./features/auth/AuthCallback').then(({ AuthCallback }) => ({ default: AuthCallback })),
);

reportAppearance();
measureScrollBar();
trackKeyboardInset();
warmFeedbackItemRoute(location.hash);
const root = document.getElementById('root');
if (!root) throw new Error('The application root element is missing.');
ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <HashRouter>
      <Routes>
        <Route
          path="/auth/callback"
          element={
            <LoadBoundary>
              <SkeletonSuspense label="Completing GitHub sign-in…">
                <Callback returnLabel="Return to Feedback" returnTo={feedbackPath} />
              </SkeletonSuspense>
            </LoadBoundary>
          }
        />
        <Route
          path={`${feedbackPath}/*`}
          element={
            <ReportBase.Provider value={feedbackPath}>
              <ReportPublicPage />
            </ReportBase.Provider>
          }
        />
        <Route path="*" element={<Navigate to={feedbackPath} replace />} />
      </Routes>
    </HashRouter>
  </React.StrictMode>,
);
window.clarityStart?.worked();
