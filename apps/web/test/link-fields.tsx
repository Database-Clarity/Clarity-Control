import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import type { MarkupGlobals, Tooltip } from '@clarity/core';
import { ClarityEditor } from '../src/features/editor/ClarityEditor';
import { tooltipTextSources } from '../src/features/editor/references';
import '../src/ui/global.scss';

// Synthetic data only. `?readonly` opens the text read-only, `?translate` a translation of it.
const tooltip = (hash: number, en: string) =>
  ({ hash, text: { en: { text: en, updatedAt: 'x' } } }) as unknown as Tooltip;
const variables = [
  'var damage = 25',
  'var Guide = https://guide.fixture.invalid/how-it-works?part=two',
  'var ScalingSheet = https://sheet.fixture.invalid/scaling',
].join('\n');
const titles = [
  'title Refill (\n<yellow Refills the magazine /> from reserves.\n)',
  'title Growth (\nStacks up to 5 times.\n<pve Lasts 10 seconds. />\n)',
].join('\n\n');
const store = { '2': tooltip(2, variables), '3': tooltip(3, titles) };
const globals: MarkupGlobals = { variables, titles, imports: { '2': variables, '3': titles } };
const sources = tooltipTextSources(store, {}, {});
const english = [
  'Kills <title refill [Refill] /> the magazine and <bold heal you />.',
  'Read the <link wiki [https://wiki.fixture.invalid/page] /> or the <link guide [#Guide] /> first.',
  'Broken: <link lost [wiki page] />, <title gone [Missing] />, <link unset [#Nowhere] />.',
  'As code: <link a[1] [https://wiki.fixture.invalid] />',
  'title Own (',
  'Only in this tooltip.',
  ')',
].join('\n');

const query = new URLSearchParams(location.search);
const translate = query.has('translate');
document.documentElement.dataset.theme = query.get('theme') ?? 'dark';

function Fixture() {
  const [value, setValue] = useState(english);
  const [log, setLog] = useState('');
  return (
    <main style={{ maxWidth: 760, margin: '0 auto', padding: '3.5rem 0.5rem' }}>
      <ClarityEditor
        value={value}
        lang={translate ? 'fr' : 'en'}
        sourceText={translate ? english : undefined}
        globals={globals}
        tooltipHash={99}
        markupRow
        readOnly={query.has('readonly')}
        referenceSources={sources}
        onOpenTooltip={(target) => setLog(JSON.stringify(target))}
        onChange={setValue}
      />
      <pre id="navigated">{log}</pre>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
