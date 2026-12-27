import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vite';
import { projectFeedbackFinder } from './feedbackFinderProjection';
import { finderProjectionAsset } from './src/features/reports/public/finderProjection';
import web from './vite.config';

export default defineConfig(async ({ command }) => {
  const projection = command === 'build' ? await projectFeedbackFinder() : undefined;
  return mergeConfig(web, {
    root: fileURLToPath(new URL('./feedback', import.meta.url)),
    envDir: fileURLToPath(new URL('.', import.meta.url)),
    publicDir: fileURLToPath(new URL('./public', import.meta.url)),
    build: { outDir: '../dist-feedback', emptyOutDir: true },
    plugins: [
      {
        name: 'feedback-finder-projection',
        apply: 'build',
        buildStart() {
          if (projection)
            this.emitFile({
              type: 'asset',
              fileName: finderProjectionAsset,
              source: JSON.stringify(projection),
            });
        },
        // 225 KB that no feedback page uses; one import from an editor file can bring them back.
        generateBundle(_, bundle) {
          if (Object.values(bundle).some(({ name }) => name === 'manifest-facts'))
            this.error('The feedback site must not load the item facts (manifestFacts.ts).');
        },
      },
    ],
  });
});
