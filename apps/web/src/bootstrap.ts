import { requestData } from './services/dataRequests';

if (import.meta.env.VITE_MOVED_MODE !== '1' && /^#\/report(?:[/?]|$)/.test(location.hash)) {
  await import('./reportEntry?report-public');
} else {
  // Every page inside the Layout loads the data as soon as it shows; the pages outside it load none.
  if (
    window.startupCode &&
    import.meta.env.VITE_MOVED_MODE !== '1' &&
    !/^#\/(?:auth|migrate|management\/ui\/frame)(?:[/?]|$)/.test(location.hash)
  )
    requestData(window.startupCode);
  await import('./main');
}
