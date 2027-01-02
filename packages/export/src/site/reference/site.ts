import type { FormatV2File } from '../../v2/compile.js';
import {
  configurableFormatVersion,
  exportLanguages,
  iconSymbols,
  styles,
  symbolIds,
} from '../../v2/vocabulary.js';
import { styleFormats } from '../../v2/styles.js';
import { arrowGlueLimit } from '../../../../core/src/markup/renderWrapping.js';
import { decodeV2, referenceDecoderSource } from '../../../decoder/decode-v2.mjs';
import assets from './assets.json';
import { rendererSource } from './renderer.js';
import { pageCss, themeTokens, tooltipCss } from './styles.js';
import {
  displayPerks,
  displayTooltips,
  docExample,
  linkExample,
  listCount,
  plainLine,
  type Published,
} from './examples.js';
import { features, featureTable, formatSchema, weftCutterHash } from './features.js';
import { behaviorSource, pageSource } from './behaviors.js';
import type { Line } from '../../v2/transform.js';
import { sha256 } from '../util.js';
import type { ReferenceInventory } from './manifest.js';
import {
  compactJson,
  elementNote,
  fileKeys,
  fileSample,
  languageNames,
  partDocs,
  partNames,
  partSample,
  referenceLabels,
  rendererApi,
  showcaseName,
  textStyles,
} from './docs.js';

const bytes = (value: string) => Buffer.from(value, 'utf8');
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const html = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const embedded = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
const code = (value: string, id?: string) =>
  `<pre${id ? ` id="${id}"` : ''}><code>${html(value)}</code></pre>`;
const example = (id: string, value: unknown) =>
  `<script type="application/json" data-example="${id}">${embedded(value)}</script>`;
const bungiePolicy = 'https://www.bungie.net/7/en/Legal/IntellectualPropertyTrademarks';
const bungieCredit =
  "Destiny symbols (the symbol SVGs and DestinySymbols font) are (c) Bungie, Inc. and used under Bungie's fan content policy";
const bungieCreditNote = `${bungieCredit}: ${bungiePolicy}.`;
const table = (headings: string[], rows: string[][], classes = '') =>
  `<div class="table-wrap"><table class="${classes}"><thead><tr>${headings.map((heading) => `<th scope="col">${heading}</th>`).join('')}</tr></thead><tbody>${rows.map(([name, ...cells]) => `<tr><th scope="row">${name}</th>${cells.map((cell, index) => `<td data-label="${headings[index + 1]}">${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const inline = (value: string) => `<code>${html(value)}</code>`;
const copyCode = (value: string, id: string, label: string, source?: string) =>
  `<div class="copy-code"><button data-js data-copy="${id}"${source ? ` data-source="${source}"` : ''} aria-label="${label}">Copy</button>${code(value, id)}</div>`;
const versioned = (path: string, source: string) => `${path}?v=${sha256(source)}`;
const partDescription = (id: string, description: string) =>
  id.startsWith('style-') ? partNames[id] + ' on a part or a whole line.' : description;
const compactPart = (value: unknown) =>
  value && typeof value === 'object' && 'parts' in value
    ? compactJson(value)
    : JSON.stringify(value);
const rendererView = rendererSource.replace(
  /^const artwork = .*;$/m,
  '// artwork bundles 36 SVGs in the downloaded module.',
);
const languageOptions = exportLanguages
  .map((lang) => `<option value="${lang}">${html(languageNames[lang])}</option>`)
  .join('');
const languageList = exportLanguages
  .map((lang) => `<li>${inline(lang)} ${html(languageNames[lang])}</li>`)
  .join('');
function symbolRulesTable() {
  return `<div class="table-wrap"><table class="symbol-rules"><thead><tr><th>Symbol</th>${styles.map((style) => `<th>${style}</th>`).join('')}</tr></thead><tbody>${symbolIds
    .map(
      (symbol) =>
        `<tr><th>${symbol}</th>${styles
          .map((style) => {
            const rule = styleFormats[style].symbols[symbol];
            return `<td>${rule?.mode === 'replace' ? `<code>${html(rule.text ?? `${rule.before ?? ''}…${rule.after ?? ''}`)}</code>` : rule?.mode === 'keep' ? 'Kept' : 'Dropped'}</td>`;
          })
          .join('')}</tr>`,
    )
    .join('')}</tbody></table></div>`;
}
/** A polite request, never a condition: the OFL allows every use. */
const clarityCutRequest =
  'Please use Clarity Cut only for text about Clarity. This is a request, not a condition: its licence, the OFL, lets you use it for anything.';
function assetDownloads(kit: ReadonlyMap<string, Uint8Array>) {
  const groups = [
    [
      'Symbols',
      'symbols/',
      'Each symbol has a light and dark SVG. The font includes a complete glyph map. The SVGs use the MIT licence.',
    ],
    [
      'Clarity Cut fonts',
      'brand/ClarityCut/',
      'The TTF and WOFF2 files include a variable font with a wght axis and static weights. Keep OFL.txt and FONTLOG.md beside the fonts.',
    ],
    [
      'Brand assets',
      'brand/',
      'Clarity icon, light and dark text logos, brand colours, and theme tokens. The logos have no open licence: they are there to credit Clarity, as agreed with each partner.',
    ],
    [
      'Reference code and metadata',
      '',
      'The kit includes the renderer, decoder, display examples, schema, feature table, licences, and asset notes. The code uses the MIT licence. Artwork and fonts have separate terms.',
    ],
  ];
  const remaining = new Set(kit.keys());
  return groups
    .map(([title, prefix, note]) => {
      const paths = [...remaining].filter((path) => path.startsWith(prefix)).sort();
      paths.forEach((path) => remaining.delete(path));
      const previews: string[] = [];
      const downloads: string[] = [];
      for (const [index, path] of paths.entries()) {
        const url = 'kit/' + encodeURI(path);
        const name = html(path.slice(prefix.length));
        const visual =
          path === 'brand/clarity-icon.svg'
            ? `<span class="asset-dual"><span class="asset-thumb asset-light"><img src="${url}" alt="" loading="lazy"></span><span class="asset-thumb asset-dark"><img src="${url}" alt="" loading="lazy"></span></span>`
            : path.endsWith('.svg')
              ? `<span class="asset-thumb ${path.includes('/dark/') || path.endsWith('-dark.svg') ? 'asset-dark' : 'asset-light'}"><img src="${url}" alt="" loading="lazy"></span>`
              : /\.(woff2|ttf)$/.test(path) && path.includes('ClarityCut/')
                ? `<span class="asset-specimen" style="font-family:kit-${index}">Clarity 0123</span>`
                : '';
        const list = visual ? previews : downloads;
        list.push(`<li><a href="${url}" download>${visual}<span>${name}</span></a></li>`);
      }
      return `<h3>${title}</h3><p>${note}</p>${previews.length ? `<ul class="asset-list asset-grid">${previews.join('')}</ul>` : ''}${downloads.length ? `<ul class="asset-list">${downloads.join('')}</ul>` : ''}`;
    })
    .join('');
}
const mit = `MIT License

Copyright (c) 2022 Icemourne

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

// A deterministic store-only ZIP: no platform-dependent compression, timestamps, or tooling.
export function kitZip(files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [path, value] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const name = bytes(path),
      data = Buffer.from(value);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x800, 6);
    head.writeUInt16LE(33, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x800, 8);
    entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(head, name, data);
    central.push(entry, name);
    offset += head.length + name.length + data.length;
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

/** linkHint: the hint while a shown tooltip has Builds on or References links. */
export const proposals: {
  id: string;
  interactive: boolean;
  title: string;
  hint: string;
  linkHint?: string;
  mode: string;
}[] = [
  {
    id: 'popover-hover',
    interactive: true,
    title: 'Popover on hover',
    hint: 'Hover, focus, or tap a perk, then a note.',
    linkHint:
      'Hover, focus, or tap a perk, then a note. Open a reference from its tag, or all of them with Show all (E).',
    mode: 'popover',
  },
  {
    id: 'popover-tap',
    interactive: true,
    title: 'Popover at the tap',
    hint: 'Open a perk, then tap or click an underlined word for its note.',
    linkHint:
      'Open a perk, then tap or click an underlined word for its note, or a reference to open it next to the tooltip.',
    mode: 'anchored',
  },
  {
    id: 'expand',
    interactive: true,
    title: 'Expand in place',
    hint: 'Open a note inside the tooltip, under its line.',
    linkHint: 'Open a note or a reference inside the tooltip, under its line.',
    mode: 'expand',
  },
  {
    id: 'hold-key',
    interactive: false,
    title: 'Hold a key',
    hint: 'Open a perk, then hold E, or press and hold the perk, for footnotes.',
    linkHint: 'Open a perk, then hold E, or press and hold the perk, for footnotes and references.',
    mode: 'hold',
  },
  {
    id: 'tap-again',
    interactive: false,
    title: 'Tap the perk again',
    hint: 'Open a perk, then tap or click it again for notes.',
    linkHint: 'Open a perk, then tap or click it again for notes and references.',
    mode: 'tap',
  },
  {
    id: 'long-press',
    interactive: false,
    title: 'Long-press',
    hint: 'Press and hold the perk for half a second, or press Enter, for notes.',
    linkHint:
      'Press and hold the perk for half a second, or press Enter, for notes and references.',
    mode: 'long',
  },
  {
    id: 'footnotes',
    interactive: false,
    title: 'Footnotes',
    hint: 'Footnotes show notes and full link addresses below the text.',
    mode: 'footnotes',
  },
];

const navLabel: Record<string, string> = {
  text: 'Text shape',
  versions: 'Versions',
  display: 'Display',
  renderer: 'Renderer',
  agents: 'For agents',
};

const displayIntro: [boolean, string, string][] = [
  [true, 'Interactive tooltips', 'People can move into the tooltip and use what is in it.'],
  [
    false,
    'Non-interactive tooltips',
    'The tooltip only shows text, so the perk or a key opens its details. A setting of the app shows Bungie’s text.',
  ],
];
function displayGroups(linked: boolean) {
  return displayIntro
    .map(
      ([interactive, title, note]) =>
        `<div class="display-group"><h3>${title}</h3><p class="muted">${note}</p><div class="concepts">${proposals
          .filter((p) => p.interactive === interactive)
          .map(
            (p) =>
              `<article id="${p.id}" aria-labelledby="${p.id}-title"><h4 id="${p.id}-title">${p.title}</h4><p class="muted concept-hint" id="${p.id}-hint">${(linked && p.linkHint) || p.hint}</p><div class="app-frame" data-js><div class="app-bar"><span>Your app</span>${p.interactive ? '' : '<label><input type="checkbox" data-original autocomplete="off">Show Bungie’s text</label>'}</div><div class="perk-row" data-render></div><div class="snapshot" data-snapshot inert aria-hidden="true"></div></div></article>`,
          )
          .join('')}</div></div>`,
    )
    .join('');
}
/** One choice for the whole page, offered where the examples are. */
const symbolSwitch = `<div class="symbol-switch" data-js><label><input type="checkbox" data-element-symbols autocomplete="off" checked>Show element symbols</label><small>The file only names a word’s element. Showing its symbol is your app’s own choice.</small></div>`;

/** Built by the installed build-site bundle, using the actual bytes built by its pinned engine. */
export function referenceSite(
  read: (path: string) => Uint8Array | undefined,
  catalogItems: Readonly<
    Record<
      string,
      {
        icon?: string;
        itemTypeDisplayName?: string | Partial<Record<(typeof exportLanguages)[number], string>>;
      }
    >
  > = {},
  inventory: ReferenceInventory = {},
): Map<string, Uint8Array> {
  const output = new Map<string, Uint8Array>();
  const put = (path: string, value: unknown) =>
    output.set(path, bytes(typeof value === 'string' ? value : json(value)));
  const kit = new Map<string, Uint8Array>();
  for (const [name, base64] of Object.entries(assets.files))
    // Public manifest paths use plain path segments; preserve the variable font under a safe name.
    kit.set(name.replace('ClarityCut[wght]', 'ClarityCut-Variable'), Buffer.from(base64, 'base64'));
  kit.set('clarity-tooltip.js', bytes(rendererSource));
  kit.set('clarity-tooltip.css', bytes(tooltipCss));
  kit.set('decode-v2.mjs', bytes(referenceDecoderSource()));
  kit.set('display-examples.js', bytes(behaviorSource));
  kit.set('LICENSE', bytes(mit));
  kit.set('features.json', bytes(json(featureTable())));
  kit.set('format-v2.schema.json', bytes(json(formatSchema())));
  kit.set(
    'brand/colours.json',
    bytes(json({ green: '#24EC54', cyan: '#1CDCFC', themes: themeTokens })),
  );
  kit.set('symbols/LICENSE', bytes(mit));
  kit.set('CREDITS.txt', bytes(bungieCreditNote + '\n'));
  const usage = Object.fromEntries(
    [...kit.keys()].map((path) => [
      path,
      path.startsWith('symbols/')
        ? path.endsWith('.svg')
          ? assets.provenance[
              path.split('/').pop()!.replace('.svg', '') as keyof typeof assets.provenance
            ] + ' MIT licence. Choose the variant for your tooltip background.'
          : path.endsWith('.woff2')
            ? 'DestinySymbols is the symbol font used by the editor. Find code points in glyph-map.json.'
            : path === 'symbols/LICENSE'
              ? 'MIT licence for the symbol SVGs.'
              : 'Look up DestinySymbols glyph names by Unicode code point. The map includes control glyphs as well as tooltip symbols.'
        : path.includes('ClarityCut/')
          ? path.endsWith('OFL.txt') || path.endsWith('FONTLOG.md')
            ? 'Keep this file beside every Clarity Cut font you redistribute.'
            : 'Clarity Cut derives from Orbitron and has been renamed under SIL OFL 1.1. The variable font has a wght axis. Static files have named weights. Keep OFL.txt and FONTLOG.md. ' +
              clarityCutRequest
          : path.endsWith('.svg')
            ? 'Clarity brand artwork. It has no open licence: it is there to credit Clarity, as agreed with each partner.'
            : path === 'brand/colours.json'
              ? 'Use Clarity green and cyan with the theme tokens. Use the link and focus colours for your theme.'
              : path === 'CREDITS.txt'
                ? 'Bungie attribution for Destiny symbols.'
                : 'The reference code and documentation use the MIT licence. Keep LICENSE with any code you copy.',
    ]),
  );
  usage['usage.json'] = 'Asset sources and licence notes.';
  usage['contents.json'] = 'Lists every file in partner-kit.zip.';
  kit.set('usage.json', bytes(json(usage)));
  kit.set('contents.json', bytes(json([...kit.keys(), 'contents.json'].sort())));
  for (const [name, value] of kit) output.set('reference/kit/' + name, value);
  output.set('reference/partner-kit.zip', kitZip(kit));
  put('reference/kit/contents.json', [...kit.keys()].sort());
  put('reference/clarity-tooltip.js', rendererSource);
  put('reference/clarity-tooltip.css', tooltipCss);
  put('reference/decode-v2.mjs', referenceDecoderSource());
  put('reference/display-examples.js', behaviorSource);
  const fonts = [...kit.keys()].filter((path) => path.startsWith('brand/ClarityCut/')).sort();
  const fontCss = fonts
    .map((path, index) =>
      /\.(woff2|ttf)$/.test(path)
        ? `@font-face{font-family:kit-${index};src:url("kit/${encodeURI(path)}");font-display:swap}`
        : '',
    )
    .join('\n');
  put('reference/page.css', pageCss + '\n' + fontCss);
  const rendererUrl = versioned('clarity-tooltip.js', rendererSource);
  const behaviorUrl = versioned('display-examples.js', behaviorSource);
  const pageModule = pageSource
    .replace('./clarity-tooltip.js', `./${rendererUrl}`)
    .replace('./display-examples.js', `./${behaviorUrl}`)
    .replace(
      '/* page helpers */',
      `const compactJson = ${compactJson.toString()};
const fileSample = ${fileSample.toString()};
const showcaseName = ${JSON.stringify(showcaseName)};`,
    );
  put('reference/page.js', pageModule);
  const pageUrl = versioned('page.js', pageModule);
  put('reference/LICENSE', mit);
  put('reference/features.json', featureTable());
  put('reference/format-v2.schema.json', formatSchema());
  const getFile = (shape: string) => {
    const value = read(`reference/v2/${shape}/en.json`);
    return value ? (JSON.parse(Buffer.from(value).toString('utf8')) as FormatV2File) : undefined;
  };
  const linesFile = getFile('lines'),
    textFile = getFile('text');
  // The showcase as a small file of its own, with the perks it links to: a reader refuses a link
  // to a perk that is not in the file. Those perks leave out their own links.
  const showcase = (file: FormatV2File | undefined, decoded?: ReturnType<typeof decodeV2>) => {
    const perk = file?.perks['-1'];
    if (!file || !perk) return undefined;
    const hashes = ['-1', ...[...(perk.buildsOn ?? []), ...(perk.references ?? [])].map(String)];
    return {
      ...file,
      descriptions: hashes.map(
        (hash) =>
          (decoded?.[hash]?.descriptions as FormatV2File['descriptions'][number] | undefined) ??
          file.descriptions[file.perks[hash]!.description]!,
      ),
      perks: Object.fromEntries(
        hashes.map((hash, description) => {
          const own = { ...file.perks[hash]!, description };
          if (hash !== '-1') {
            delete own.buildsOn;
            delete own.references;
          }
          return [hash, own];
        }),
      ),
    };
  };
  const published = (
    linesFile ? decodeV2(linesFile, { source: 'published-reference' }) : {}
  ) as Published;
  const bungieText = (hash: string) => {
    const text = inventory[hash]?.displayProperties?.description;
    return typeof text === 'string' ? text.trim() : '';
  };
  const tooltips = displayTooltips(published, bungieText);
  const samplePerks = displayPerks(published, tooltips);
  const linked = tooltips.some((hash) => listCount(published, hash));
  const docExamples = Object.fromEntries(
    features.map(({ id }) => [id, docExample(published, id)] as const),
  );
  const linesExample = ['line-style', 'spacer'].flatMap(
    (id) =>
      docExamples[id]?.lines ?? [features.find((feature) => feature.id === id)!.example as Line],
  );
  // Without a published list, a row shows only the form of the key, with Weft Cutter's hash.
  const linkRows = (
    [
      ['buildsOn', 'Builds on', 'Perks that add context to this tooltip.'],
      ['references', 'References', 'Perks for further reading.'],
    ] as const
  ).map(([key, label, description]) => {
    const real = linkExample(published, key, tooltips);
    return {
      key,
      label,
      description: `${description} The list follows authored order. Look up each hash in the same file, one level deep.`,
      hashes: real?.hashes ?? [weftCutterHash],
      from: real?.from,
    };
  });
  const linkTags = Object.fromEntries(
    linkRows.map(({ key, hashes }) => [
      key,
      hashes.flatMap((hash) =>
        published[hash]?.name ? [{ hash, name: published[hash].name }] : [],
      ),
    ]),
  );
  const formOnly = 'Form only, not a published link';
  const wrapDocs = `When a game symbol touches the next word, keep them on the same line. This includes a symbol you draw before element words. The regular arrow (→) always stays with the text on its left, even across a space. Keep the next word with it too if the whole group is ${arrowGlueLimit} characters or fewer, counting spaces and symbols. Longer groups can wrap after the arrow.`;
  const wrapExample = docExamples['symbol-arrow'];
  const wrapSection = `<h3 id="line-wrap">Line wrapping</h3><p>${wrapDocs}</p>${wrapExample ? `<div data-js><div class="tip wrap-example" data-feature="part-symbol-arrow"></div><small class="part-source">From ${html(wrapExample.from.join(' and '))} in a narrow tooltip</small></div>` : ''}`;
  const arrowTipCss = 'position: relative; top: -0.08em;';
  const arrowTipDocs =
    'If your app shows the plain → as text on a web page, it sits a little below the middle of the text in most fonts. Wrap it in a span to raise it to the middle of the line with one line of CSS (the right amount depends on your font). In plain-text places such as Discord, the character cannot be moved.';
  const arrowTipSection = `<h3 id="arrow-alignment">Plain arrow alignment</h3><p>${arrowTipDocs}</p>${code(arrowTipCss)}`;
  const sampleHashes = new Set([
    ...Object.keys(samplePerks),
    ...Object.values(linkTags).flatMap((tags) => tags.map(({ hash }) => String(hash))),
  ]);
  const publishedHashes = Object.keys(linesFile?.perks ?? {});
  const manifestHeaders = Object.fromEntries(
    publishedHashes.flatMap((hash) => {
      const item = catalogItems[hash];
      const ownIcon = sampleHashes.has(hash) ? inventory[hash]?.displayProperties?.icon : undefined;
      const icon = typeof ownIcon === 'string' && ownIcon ? ownIcon : item?.icon;
      const itemTypeDisplayName = item?.itemTypeDisplayName;
      // Bungie's own text, for the tooltips of the display examples only.
      const original = tooltips.includes(hash) ? bungieText(hash) || undefined : undefined;
      return icon || itemTypeDisplayName || original
        ? [[hash, { icon, itemTypeDisplayName, bungieText: original }]]
        : [];
    }),
  );
  const manifestTypeNames = Object.fromEntries(
    publishedHashes.flatMap((hash) => {
      const name = inventory[hash]?.itemTypeDisplayName;
      return typeof name === 'string' && name.trim() ? [[hash, name]] : [];
    }),
  );
  const linesShowcase = showcase(linesFile, published as ReturnType<typeof decodeV2>),
    textShowcase = showcase(textFile);
  // The start tooltip in the text shape.
  const textPerk = tooltips[0] === undefined ? undefined : textFile?.perks[tooltips[0]];
  const textExample =
    textFile && textPerk
      ? (textFile.descriptions[textPerk.description]?.en as string | undefined)
      : undefined;
  if (linesShowcase) put('reference/showcase/lines.json', linesShowcase);
  if (textShowcase) put('reference/showcase/text.json', textShowcase);
  // A failed first build still publishes the static docs and an explicit unavailable state.
  const liveShowcase = linesShowcase ?? {
    format: configurableFormatVersion,
    shape: 'lines',
    languages: ['en'],
    descriptions: [
      {
        en: [
          {
            parts: [
              {
                text: 'The pinned reference file is unavailable. Retry after the next successful data build.',
              },
            ],
          },
        ],
      },
    ],
    perks: { '-1': { name: 'Reference unavailable', description: 0 } },
  };
  const startCode = `// Chill Clip from the Reference file. Use your project's file and your perk's hash instead.
const url = 'https://data.d2clarity.com/reference/v2/lines/en.json';
const response = await fetch(url);
if (!response.ok) throw new Error('Data unavailable');
const file = await response.json();
const perk = file.perks['2978966579'];
const lines = file.descriptions[perk.description].en;`;
  const exportsPage = 'https://control.d2clarity.com/#/exports';
  const clarityFile = 'https://data.d2clarity.com/clarity/v2/descriptions.json';
  const partsIntro =
    'Each row shows a line of the Feature showcase, or a published line that has the part. The renderer ignores unknown keys, styles, and element values. An unknown symbol falls back to its <code>text</code>, if present. The renderer writes nested notes inline. It numbers notes and links in reading order. Repeated notes or addresses keep the same number.';
  const textIntro =
    'A text description has one string per language. It contains no parts or note bodies. Your app cannot recover interactive behavior from it. A new file starts from one of these styles, and you can change every rule on the Exports page. Element words keep their text, but text files contain no element metadata.';
  const sectionBodies: [string, string, string][] = [
    [
      'start',
      'Get started',
      `<p>Clarity publishes Destiny 2 perk research as format v2 JSON. This page documents the format and shows one way to display it. The renderer and the display examples are reference code to read and adapt, not a kit to install.</p><p>The example below reads Chill Clip from the Reference file, which holds every published perk. Each partner project has its own file at <code>https://data.d2clarity.com/&lt;project&gt;/v2/&lt;file&gt;.json</code>, set up on the <a href="${exportsPage}">Exports page</a>. Your app can fetch public files across origins.</p>${copyCode(startCode, 'start-code', 'Copy setup example')}<p>Each entry is a line with parts (text, game symbols, notes, or links) or a spacer with <code>spacer: true</code>. See <a href="#parts">Parts</a>. Draw them with your own components; the <a href="#renderer">reference renderer</a> shows one way with <code>renderDom(lines)</code>. Your app creates and positions the tooltip window and supplies the item's type name and icon from its own manifest. Check <a href="#updates">index.json</a> to learn when your file changes.</p><p>Clarity’s own ready-made file at <a href="${clarityFile}">${clarityFile}</a> holds every published perk with every available data part.</p>`,
    ],
    [
      'live',
      'Live renderer',
      `<div class="controls" data-js><div class="combo"><label for="query">Tooltip</label><input id="query" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="perk-list" autocomplete="off" spellcheck="false" placeholder="Search by perk name or hash"><ul id="perk-list" role="listbox" aria-label="Tooltips" hidden></ul></div><label>Language<select id="language">${languageOptions}</select></label></div><div class="load-status" data-js><p id="load-state" role="status" aria-live="polite"></p><button id="retry" hidden>Retry</button></div>${symbolSwitch}<div class="live-grid" data-js><div><h3>Selected tooltip</h3><div id="live-summary"></div></div><div class="live-json"><h3>Selected tooltip JSON</h3><pre id="live-json" class="json"></pre></div></div><p data-js>The <a href="#display">display examples</a> use the selected tooltip.</p>`,
    ],
    [
      'file',
      'The file',
      `${table(
        ['Key', 'Type', 'Presence', 'Meaning'],
        fileKeys.map(([key, ...rest]) => [inline(key), ...rest.map(html)]),
        'file-keys',
      )}<p>Download the <a href="v2/lines/en.json">complete file</a> for all perks and descriptions.</p>${code(linesFile ? compactJson(fileSample(linesFile, published)) : 'The first reference build is not available yet.', 'file-json')}`,
    ],
    [
      'lines',
      'Lines shape',
      `<p>A description contains an array of lines. Each line is either <code>{"spacer":true}</code> or <code>{"parts":[...]}</code>, with optional <code>style</code>. A spacer creates a gap. Text keeps its own whitespace and bullets.</p>${code(compactJson(linesExample))}`,
    ],
    [
      'parts',
      'Parts',
      `<p>${partsIntro}</p><table class="parts-table"><thead><tr><th scope="col">Part</th><th scope="col">JSON</th><th scope="col">Rendered</th></tr></thead><tbody>${features
        .map((f) => {
          const real = docExamples[f.id];
          const sample = real?.lines ?? f.example;
          return `<tr id="part-${f.id}"><th scope="row">${partNames[f.id]} <small>${inline(f.id)}</small><p>${html(partDocs[f.id]?.description ?? partDescription(f.id, f.description))}</p></th><td>${code(real ? compactJson(real.lines) : compactPart(partSample(f.id, f.example)))}${f.id === 'symbol' ? `<small class="symbol-ids">${iconSymbols.map(inline).join(' ')}</small>` : ''}${example('part-' + f.id, sample)}</td><td><div class="tip" data-feature="part-${f.id}">${real ? real.lines.map((line) => html(plainLine(line))).join('<br>') : html(f.fallback)}</div>${real ? `<small class="part-source">From ${html(real.from.join(' and '))}</small>` : ''}</td></tr>`;
        })
        .join('')}${linkRows
        .map(
          ({ key, label, description, hashes, from }) =>
            `<tr id="perk-${key}"><th scope="row">${label} <small>${inline(key)}</small><p>${html(description)}</p></th><td>${code(JSON.stringify({ [key]: hashes }))}</td><td><div class="tip" data-link-row="${key}">${html(linkTags[key]!.map(({ name }) => name).join(', '))}</div><small class="part-source">${from ? `From ${html(from)}` : formOnly}</small></td></tr>`,
        )
        .join('')}</tbody></table>${wrapSection}${arrowTipSection}`,
    ],
    [
      'text',
      'Text shape and starting styles',
      `<p>${textIntro}</p>${table(
        ['Style', 'Shape', 'Symbols and bold', 'Notes and links'],
        textStyles.map((row) => row.map(html)),
        'starting-styles',
      )}<details><summary>View every symbol rule for the starting styles</summary>${symbolRulesTable()}</details><p>The reference text file uses the Markdown starting style. <a href="v2/text/en.json">Download the complete text file</a>.</p>${code(textExample ?? 'The first reference build is not available yet.', 'text-example')}`,
    ],
    [
      'languages',
      'Languages',
      `<ul class="language-list">${languageList}</ul><p>A project can use one combined file (<code>&lt;project&gt;/v2/&lt;file&gt;.json</code>) or one complete file per language (<code>&lt;project&gt;/v2/&lt;file&gt;/&lt;lang&gt;.json</code>).</p><p>Per-language files use English when a translation is missing or more than 90 days have passed since the first English change after that translation. When the file selects <code>edited</code> or <code>editedBy</code>, an English stand-in carries <code>edited.en</code>. Its <code>.at</code> and <code>.by</code> fields are omitted when unknown, so the marker can be <code>{"edited":{"en":{}}}</code>. With neither selected, the file exports no <code>edited</code> and no stand-in marker.</p>`,
    ],
    [
      'updates',
      'Updates',
      `<p>Fetch <code>/&lt;project&gt;/index.json</code> and find the entry for your file id and language. Download its <code>path</code> when <code>sha256</code> changes. <code>current</code> means the file uses the current pinned data. <code>stale</code> means a build failed, so the previous file is still available. <code>frozen</code> means the URL has stopped updating.</p><p>Kept old URLs continue updating for three months, then are deleted. Their index entry includes <code>updatesUntil</code>. Check <code>status</code> and <code>updatesUntil</code> before using a kept URL.</p><p><a href="index.json">Reference project index</a></p>`,
    ],
    [
      'versions',
      'Versions and compatibility',
      `<p>The header's <code>format</code> and the URL's <code>v2</code> identify the file format. The format can gain new keys, styles, and symbols, but they appear in a file only if its owner turns them on. Ignore anything your reader does not know. Only removing, renaming, or changing the meaning of something needs a new format version. A kept URL stops updating if something it uses is removed, renamed, or changed.</p>`,
    ],
    [
      'display',
      'Display options',
      `<p>Each example shows finished tooltips: ${tooltips[0] === '-1' ? 'the Feature showcase and a short published one' : 'two published ones'}, or the one you select above. Clarity is named as the source, and Bungie’s own text stays hidden until someone asks for it. All of them work with mouse, keyboard, and touch.<span id="display-links"${linked ? '' : ' hidden'}> Builds on and References entries open only when asked for: one tag at a time, or all of them with Show all or E.</span></p>${symbolSwitch}${displayGroups(linked)}<h3>Use these behaviors in your app</h3><p>These are ideas to adapt, not a drop-in kit. Call a function after placing the rendered tooltip and pass its host element and details panel. The helpers place reference panels beside the tooltip or on its far edge, keep notes next to their words, and open the large readout when the text needs more space. Call the returned cleanup function before replacing the tooltip.</p><details><summary>Display example source</summary>${copyCode(behaviorSource, 'behavior-code', 'Copy behavior examples')}</details><p>Expand in place uses <code>renderDom(lines, { notes: 'expand' })</code>. Footnotes use <code>renderDom(lines, { notes: 'numbered', interactive: false })</code> followed by <code>renderDetails(lines, { interactive: false })</code>.</p>`,
    ],
    [
      'renderer',
      'Reference renderer and decoder',
      `<p>Reference code to read and adapt. The renderer is an ES module with no dependencies. It bundles light and dark SVG symbols. Set the root's <code>data-theme</code> to light or dark, or omit it to follow the system.</p>${table(
        ['Function', 'Options', 'Returns'],
        rendererApi.map(([fn, ...rest]) => [
          `<code>${html(fn).replace('(', '(<wbr>')}</code>`,
          ...rest.map(html),
        ]),
        'renderer-api',
      )}<p><a href="${rendererUrl}" download>Download renderer</a>, <a href="clarity-tooltip.css" download>optional stylesheet</a>, <a href="decode-v2.mjs" download>standalone decoder</a>, and <a href="LICENSE">MIT licence for the code</a>. Read the <a href="kit/usage.json">asset sources and licence notes</a>.</p><details><summary>Renderer source</summary>${copyCode(rendererView, 'renderer-code', 'Copy full renderer', rendererUrl)}</details>`,
    ],
    [
      'agents',
      'Machine-readable reference',
      `<p><a href="/llms.txt">llms.txt</a> lists the files and formats. <a href="format-v2.schema.json">JSON Schema 2020-12</a> covers both shapes and the project index. <a href="features.json">features.json</a> lists the vocabulary, examples, anchors, and plain-text fallbacks.</p><p>Download the Feature showcase at these fixed URLs: <a href="showcase/lines.json">lines</a> and <a href="showcase/text.json">text</a>. <a href="reference.md">Markdown version of this page</a>. JSON examples also appear in <code>script[type="application/json"][data-example]</code> elements.</p>`,
    ],
    [
      'kit',
      'Partner kit',
      `<p><a href="partner-kit.zip" download>Download the partner kit</a>. <a href="kit/contents.json">Contents list</a> and <a href="kit/usage.json">asset sources, usage, and licence notes</a>.</p><p>The kit includes light and dark symbol SVGs under the MIT licence, the DestinySymbols font and glyph map, Clarity logos, brand colours, theme tokens, and reference code. The logos have no open licence: they are there to credit Clarity, as agreed with each partner.</p><p>The variable and static Clarity Cut fonts derive from Orbitron and use the SIL Open Font License 1.1. The kit includes OFL.txt and FONTLOG.md. ${clarityCutRequest}</p><p class="font-specimen" style="font-family:kit-${fonts.findIndex((path) => path.endsWith('ClarityCut-Variable.woff2'))}" aria-hidden="true">Clarity Cut 0123456789</p><p>${bungieCredit}: <a href="${bungiePolicy}">Bungie's fan content policy</a>.</p><details><summary>Individual downloads (${kit.size} files)</summary>${assetDownloads(kit)}</details>`,
    ],
  ];
  const title = 'Clarity data reference';
  put(
    'reference/index.html',
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Clarity format v2, live tooltip display examples, and partner assets."><title>${title}</title><link rel="icon" type="image/svg+xml" href="kit/brand/clarity-icon.svg"><link rel="alternate" type="text/markdown" href="reference.md"><link rel="stylesheet" href="clarity-tooltip.css"><link rel="stylesheet" href="page.css"></head><body><header><a href="https://d2clarity.com" aria-label="Clarity home"><picture><img class="clarity-art-dark" src="kit/brand/clarity-text-dark.svg" alt="Clarity"><img class="clarity-art-light" src="kit/brand/clarity-text-light.svg" alt="Clarity"></picture></a><h1>${title}</h1><label data-js><span class="theme-label">Theme</span><select id="theme" aria-label="Theme"><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label></header><div class="layout"><nav aria-label="Reference sections">${sectionBodies.map(([id, label]) => `<a href="#${id}">${navLabel[id] ?? label}</a>`).join('')}</nav><main><noscript><p>Enable JavaScript to try the renderer and display examples, or download the <a href="showcase/lines.json">Feature showcase JSON</a>.</p></noscript>${sectionBodies.map(([id, label, body]) => `<section id="${id}" aria-labelledby="heading-${id}"><h2 id="heading-${id}">${label}</h2>${body}</section>`).join('')}</main></div><script type="application/json" id="showcase-data">${embedded(liveShowcase)}</script><script type="application/json" id="display-examples">${embedded({ tooltips, perks: samplePerks, linkTags })}</script><script type="application/json" id="reference-labels">${embedded(referenceLabels)}</script><script type="application/json" id="reference-manifest">${embedded(manifestHeaders)}</script><script type="application/json" id="reference-manifest-types">${embedded(manifestTypeNames)}</script><script type="application/json" id="proposal-list">${embedded(proposals)}</script><script type="module" src="${pageUrl}"></script></body></html>`,
  );
  const markdownTable = (columns: string[], rows: string[][]) =>
    [columns, columns.map(() => '---'), ...rows]
      .map((row) => '| ' + row.join(' | ') + ' |')
      .join('\n');
  const markdownOverrides: Record<string, string> = {
    live: 'Search for a perk by name or hash in the [live renderer](./#live), or download the [Feature showcase](showcase/lines.json).',
    file:
      markdownTable(
        ['Key', 'Type', 'Presence', 'Meaning'],
        fileKeys.map(([key, ...rest]) => ['`' + key + '`', ...rest]),
      ) + '\n\n[Complete English lines file](v2/lines/en.json)',
    parts:
      partsIntro.replace(/<\/?code>/g, '`') +
      '\n\n' +
      markdownTable(
        ['Part', 'JSON', 'Meaning'],
        [
          ...features.map((f) => [
            partNames[f.id],
            '`' + JSON.stringify(docExamples[f.id]?.lines ?? partSample(f.id, f.example)) + '`',
            partDocs[f.id]?.description ?? partDescription(f.id, f.description),
          ]),
          ...linkRows.map(({ key, label, description, hashes, from }) => [
            label,
            '`' + JSON.stringify({ [key]: hashes }) + '`',
            from ? description : `${description} ${formOnly}.`,
          ]),
        ],
      ) +
      '\n\nGame symbols: ' +
      iconSymbols.map((id) => '`' + id + '`').join(', ') +
      `.\n\n### Line wrapping\n\n${wrapDocs}${wrapExample ? '\n\n[See the narrow example](./#line-wrap).' : ''}\n\n### Plain arrow alignment\n\n${arrowTipDocs}\n\n\`\`\`\n${arrowTipCss}\n\`\`\``,
    text:
      textIntro +
      '\n\n' +
      markdownTable(['Style', 'Shape', 'Symbols and bold', 'Notes and links'], textStyles) +
      '\n\n[Complete English text file](v2/text/en.json) · [Symbol rules](./#text)',
    display:
      'The [live display examples](./#display) show finished tooltips with several ways to reveal notes and references. Each one names Clarity as the source and keeps Bungie’s own text behind a toggle. They are ideas to adapt, not a drop-in kit. Source: [display-examples.js](display-examples.js).',
    renderer:
      'Reference code to read and adapt. The renderer is an ES module with no dependencies.\n\n' +
      markdownTable(
        ['Function', 'Options', 'Returns'],
        rendererApi.map(([fn, ...rest]) => ['`' + fn + '`', ...rest]),
      ) +
      `\n\n[Renderer source](${rendererUrl}) · [Stylesheet](clarity-tooltip.css) · [Decoder](decode-v2.mjs) · [MIT licence](LICENSE)`,
    kit:
      '[Partner kit ZIP](partner-kit.zip) · [Contents](kit/contents.json) · [Asset sources and licence notes](kit/usage.json)\n\n' +
      clarityCutRequest,
  };
  const markdown =
    '# ' +
    title +
    '\n\n' +
    sectionBodies
      .map(
        ([id, label, body]) =>
          `## ${label}

` +
          (markdownOverrides[id] ??
            body
              .replace(/<button\b[^>]*>[\s\S]*?<\/button>/g, '')
              .replace(/<pre[^>]*><code>([\s\S]*?)<\/code><\/pre>/g, '\n\n```\n$1\n```\n')
              .replace(/<code>(.*?)<\/code>/g, '`$1`')
              .replace(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g, '[$2]($1)')
              .replace(/<li>/g, '\n- ')
              .replace(/<\/(?:p|ul)>/g, '\n\n')
              .replace(/<[^>]+>/g, '')
              .replaceAll('&lt;', '<')
              .replaceAll('&gt;', '>')
              .replaceAll('&quot;', '"')
              .replaceAll('&amp;', '&')),
      )
      .join('\n\n');
  put('reference/reference.md', markdown);
  put(
    'llms.txt',
    [
      '# Clarity data',
      '',
      'Clarity publishes Destiny 2 perk research as format v2 JSON.',
      'Documentation: https://data.d2clarity.com/reference/',
      'Markdown: https://data.d2clarity.com/reference/reference.md',
      'Schema: https://data.d2clarity.com/reference/format-v2.schema.json',
      'Features: https://data.d2clarity.com/reference/features.json',
      'Showcase lines: https://data.d2clarity.com/reference/showcase/lines.json',
      'Showcase text: https://data.d2clarity.com/reference/showcase/text.json',
      'Project index: https://data.d2clarity.com/reference/index.json',
      'Complete lines file: https://data.d2clarity.com/reference/v2/lines/en.json',
      'Complete text file: https://data.d2clarity.com/reference/v2/text/en.json',
      'Renderer: https://data.d2clarity.com/reference/clarity-tooltip.js',
      'Styles: https://data.d2clarity.com/reference/clarity-tooltip.css',
      'Decoder: https://data.d2clarity.com/reference/decode-v2.mjs',
      'Host behaviors: https://data.d2clarity.com/reference/display-examples.js',
      'Partner kit: https://data.d2clarity.com/reference/partner-kit.zip',
      'Kit contents: https://data.d2clarity.com/reference/kit/contents.json',
      'Asset sources and licence notes: https://data.d2clarity.com/reference/kit/usage.json',
      '',
      'Project files: https://data.d2clarity.com/<project>/v2/<file>.json, or <file>/<lang>.json with one file per language. Projects set up their files on the Exports page: ' +
        exportsPage,
      `Clarity’s own ready-made file, with every published perk: ${clarityFile}`,
      'The Reference file holds every published perk. A project file holds what its project chose on the Exports page.',
      'The renderer and host behaviors are reference code to adapt, not a drop-in kit. Apps supply the item type name and icon from their own manifest.',
      wrapDocs,
      `${arrowTipDocs} CSS: ${arrowTipCss}`,
      '',
      'The header contains format, shape, and languages. Each perk points to an entry in the shared descriptions table.',
      'The lines shape contains parts and spacers. The text shape contains one string per language.',
      'Game symbols use the symbol key in a part. That key also carries arrow and enhancedArrow.',
      `Words with an element have the element key. ${elementNote} The reference renderer does this.`,
      'Ignore unknown keys and styles. For unknown symbols, keep their text.',
      'Use buildsOn for context and references for further reading. Resolve both one level deep in the same file, in authored order.',
      'The edited key is optional. Unknown .at and .by fields are left out. In per-language files, English stand-ins carry edited.en when edited or editedBy is selected. The marker can be {} if both fields are unknown. With neither selected, there is no edited key or stand-in marker.',
      'Poll index.json for your file id and language. Fetch the file when sha256 changes.',
      'File status is current, stale, or frozen. Kept URLs include updatesUntil.',
      'The code and symbol SVGs use the MIT licence. The Clarity logos have no open licence. Read kit/usage.json for asset sources and licence notes.',
      '',
      'Contact: https://d2clarity.com/discord',
    ].join('\n') + '\n',
  );
  return output;
}
