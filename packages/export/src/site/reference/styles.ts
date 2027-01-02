// Element tokens follow the editor palette and match the fills in the bundled symbol SVGs.
export const themeTokens = {
  dark: {
    page: '#16181c',
    chrome: '#1d2024',
    raised: '#22262c',
    text: '#e6edf3',
    text2: '#a3adb8',
    link: '#7fdcf0',
    line: '#333941',
    ctl: '#2b2f35',
    'ctl-edge': '#7d8591',
    accent: '#24ec54',
    cyan: '#1cdcfc',
    'accent-ink': '#24ec54',
    scrim: 'rgb(0 0 0 / .45)',
    'tp-surface': '#120e16',
    'tp-text': '#ffffff',
    'tp-pve': '#80aaff',
    'tp-pvp': '#ff9999',
    'tp-exotic': '#e6c300',
    'el-kinetic': '#c9d1da',
    'el-arc': '#7aecf3',
    'el-solar': '#f0631e',
    'el-void': '#b185df',
    'el-stasis': '#4d88ff',
    'el-strand': '#35e366',
    'el-prismatic': '#f091be',
  },
  light: {
    page: '#d7e1ea',
    chrome: '#c3d3df',
    raised: '#f6f9fc',
    text: '#0f151b',
    text2: '#3e4c5a',
    link: '#09647a',
    line: '#8fa6b8',
    ctl: '#f6f9fc',
    'ctl-edge': '#5c7488',
    accent: '#24ec54',
    cyan: '#1cdcfc',
    'accent-ink': '#0a6b2a',
    scrim: 'rgb(15 21 27 / .45)',
    'tp-surface': '#fdfeff',
    'tp-text': '#1a2027',
    'tp-pve': '#1f4fd1',
    'tp-pvp': '#b0211c',
    'tp-exotic': '#7d5d00',
    'el-kinetic': '#5a6775',
    'el-arc': '#017b99',
    'el-solar': '#bf4e00',
    'el-void': '#9455b3',
    'el-stasis': '#164cb8',
    'el-strand': '#038332',
    'el-prismatic': '#a32766',
  },
};
const declarations = (theme: keyof typeof themeTokens) =>
  Object.entries(themeTokens[theme])
    .map(([key, value]) => `--${key}:${value}`)
    .join(';');
export const tooltipCss = `/* SPDX-License-Identifier: MIT */
:root{${declarations('dark')};color-scheme:dark}
:root[data-theme=light]{${declarations('light')};color-scheme:light}
@media(prefers-color-scheme:light){:root:not([data-theme]){${declarations('light')};color-scheme:light}}
.clarity-tooltip,.clarity-details{color:var(--tp-text);font:inherit;overflow-wrap:break-word}
.clarity-tooltip{white-space:pre-wrap}.clarity-line{min-height:1.3em}.clarity-spacer{height:.65em;min-height:0}
.clarity-bold{font-weight:bold}.clarity-exotic{color:var(--tp-exotic)}.clarity-pve{color:var(--tp-pve)}.clarity-pvp{color:var(--tp-pvp)}
${Object.keys(themeTokens.dark)
  .filter((key) => key.startsWith('el-'))
  .map((key) => `.clarity-element-${key.slice(3)}{color:var(--${key})}`)
  .join('')}
/* Symbols sit centred on the text: the box middle on the middle of the font's cap height. A block
   image puts the box bottom on the baseline, inline or in a joined run, and the offset moves it down. */
.clarity-icon{display:inline-block;width:.95em;height:.95em;margin:0 .125em;vertical-align:baseline;position:relative;top:.12em;top:calc(.475em - .5cap)}
.clarity-icon>picture>img{display:block}
.clarity-bundled-arrow{display:inline;width:auto;height:auto;margin:0;vertical-align:baseline;position:static}
.clarity-arrow-art{display:inline-block;width:.857143em;height:.857143em;margin-inline:.142857em;vertical-align:-.071429em;vertical-align:calc(.5cap - .428571em);overflow:hidden;line-height:0}
.clarity-icon img{width:100%;height:100%;object-fit:contain}.clarity-art-light,.clarity-icon .clarity-art-light{display:none}
:root[data-theme=light] .clarity-art-light{display:block}:root[data-theme=light] .clarity-art-dark{display:none}
@media(prefers-color-scheme:light){:root:not([data-theme]) .clarity-art-light{display:block}:root:not([data-theme]) .clarity-art-dark{display:none}}
.clarity-glue{display:inline-block;max-inline-size:100%;word-break:break-all}.clarity-note,.clarity-link{color:var(--link);text-decoration:underline;text-underline-offset:.15em}
.clarity-join{display:inline-flex;align-items:baseline;max-inline-size:100%}
.clarity-join>.clarity-icon{flex-shrink:0}
.clarity-note{overflow-wrap:anywhere;white-space:normal}
/* A note or link stays one element: its symbol holds on to the first word, and the rest wraps like the sentence.
   Only that join is unbreakable: Japanese and Chinese have no spaces, so the group can hold the whole sentence. */
.clarity-glue-wraps{display:inline;word-break:normal}.clarity-glue-wraps>.clarity-join{display:inline;white-space:nowrap}.clarity-glue-wraps [data-clarity-detail]{white-space:normal}.clarity-held{-webkit-user-select:none;user-select:none}.clarity-held>:first-child{-webkit-user-select:text;user-select:text}.clarity-held>:last-child{display:contents}@supports(hanging-punctuation:first){.clarity-held>:first-child{display:inline-block}}
.clarity-note{text-decoration-style:dotted}.clarity-tooltip sup{line-height:0;font-size:.75em}
.clarity-note{cursor:pointer}
.clarity-note.clarity-note-open,.clarity-note[aria-expanded=true]{text-decoration-style:solid;background:color-mix(in srgb,var(--link) 16%,transparent)}
.clarity-note-body>.clarity-tooltip{display:inline}.clarity-note-body{white-space:normal}
.clarity-expansion{display:block;margin:.35em 0;padding:.35em .6em;border-inline-start:2px solid var(--ctl-edge);background:var(--raised);color:var(--text)}
.clarity-popover{position:fixed;z-index:51;background:var(--raised);color:var(--text);padding:.6rem;border:1px solid var(--ctl-edge);border-radius:4px;box-sizing:border-box}
.clarity-popover{display:flex;flex-direction:column}.clarity-popover>.clarity-tooltip{display:block;min-height:0;max-height:calc(100dvh - 40px);overflow:auto}
/* Footnote markers stand apart from the text; a marker and its footnote mark each other. */
.clarity-marker{color:var(--link);font-weight:bold;padding-inline:1px}.clarity-details li::marker{color:var(--link);font-weight:bold}
.clarity-marked{background:color-mix(in srgb,var(--link) 22%,transparent);border-radius:2px;box-shadow:0 0 0 1px color-mix(in srgb,var(--link) 60%,transparent)}
.clarity-details{padding-inline-start:1.6em;white-space:normal}.clarity-details .clarity-tooltip{display:inline}
.clarity-references{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;margin-top:.55em;padding-top:.45em;border-top:1px solid var(--line)}
.clarity-references ul{display:contents;list-style:none;margin:0;padding:0}.clarity-references li{display:contents}
.clarity-references-label{color:var(--text2);font-weight:normal}
/* Reference tags: icon and name in a small box, filled while its panel is open. */
.clarity-reference-name{display:inline-flex;align-items:center;gap:5px;box-sizing:border-box;min-height:22px;max-width:100%;margin:0;padding:1px 7px;border:1px solid var(--line);border-radius:3px;background:transparent;color:var(--tp-text);font:inherit;font-size:13px;line-height:1.25;text-align:start;white-space:normal;overflow-wrap:break-word}
.clarity-reference-name:has(>.clarity-perk-icon){padding-inline-start:2px}.clarity-reference-name>.clarity-perk-icon{width:18px;height:18px;border-radius:2px}
button.clarity-reference-name{border-color:var(--ctl-edge);background:var(--ctl);cursor:pointer}
button.clarity-reference-name:hover,.clarity-reference-name.reference-current{border-color:var(--tp-text)}
button.clarity-reference-name:hover>.clarity-reference-label,.reference-current>.clarity-reference-label{text-decoration:underline;text-underline-offset:.15em}
.clarity-reference-name[aria-expanded=true],.clarity-reference-name.reference-open{background:var(--tp-text);border-color:var(--tp-text);color:var(--tp-surface)}
.reference-footer{flex:none;display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:4px 6px;padding:6px 10px 8px;border-top:1px solid var(--line)}
.tip-content>.reference-footer{margin-top:.55em;padding:6px 0 0}
.reference-footer>.clarity-references{display:contents}.reference-footer .clarity-references-label{grid-column:1;white-space:nowrap;align-self:start;display:flex;align-items:center;min-height:22px}
.reference-footer ul{display:flex;flex-wrap:wrap;gap:4px;grid-column:2;min-width:0}.reference-footer li{display:flex;min-width:0;max-width:100%}
/* Show all ends the first group's tags, on their last line or its own; whole tags wrap before any name does. */
.reference-footer li.reference-all-item{margin-inline-start:auto}
.reference-footer .reference-panel{grid-column:1/-1}
.reference-all{display:inline-flex;align-items:center;gap:6px;min-height:22px;margin:0;padding:0 3px 0 7px;font:inherit;font-size:13px;color:var(--tp-text);background:var(--ctl);border:1px solid var(--ctl-edge);border-radius:3px;cursor:pointer;white-space:nowrap}
.reference-all:not(:has(kbd)){padding-inline-end:7px}.reference-all:hover{border-color:var(--tp-text)}
.reference-all kbd,.reference-hint kbd{font:inherit;font-size:11px;line-height:1.35;border:1px solid var(--ctl-edge);padding:0 4px;border-radius:3px}
.reference-hint{grid-column:1/-1;justify-self:end;color:var(--text2);font-size:12px}
@media (hover:none){.reference-all kbd{display:none}.reference-all{padding-inline-end:7px}}
@media (pointer:coarse){.clarity-reference-name,.reference-all,.reference-footer .clarity-references-label{min-height:28px}.clarity-reference-name>.clarity-perk-icon{width:22px;height:22px}}
/* The source of the text, as the last line of a tooltip, with the button for the game's own text. */
.clarity-credit{flex:none;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px;padding:5px 10px;border-top:1px solid var(--line);color:var(--text2);font-size:12px;text-align:start}
.clarity-credit>:is(a,span){display:inline-flex;align-items:center;gap:6px;color:inherit;text-decoration:none}.clarity-credit>a:hover{color:var(--tp-text);text-decoration:underline}
.clarity-credit img{width:16px;height:16px}
.clarity-credit button{display:inline-flex;align-items:center;gap:6px;min-height:22px;margin:0;padding:0 7px;font:inherit;color:var(--tp-text);background:var(--ctl);border:1px solid var(--ctl-edge);border-radius:3px;cursor:pointer}.clarity-credit button:hover{border-color:var(--tp-text)}
.clarity-credit button::after{content:'';width:5px;height:5px;border:solid;border-width:0 1.5px 1.5px 0;transform:translateY(-1px) rotate(45deg)}.clarity-credit button[aria-expanded=true]::after{transform:translateY(1px) rotate(225deg)}
.clarity-original{margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid var(--line);color:var(--text2)}
@media (pointer:coarse){.clarity-credit :is(a,button){min-height:28px}}
.clarity-header{display:flex;align-items:center;gap:4px;flex:none;padding:7px 10px;border-bottom:1px solid var(--line);background:color-mix(in srgb,currentColor 10%,transparent)}
.clarity-header-copy{flex:1;min-width:0;overflow-wrap:anywhere}.clarity-header-copy strong{display:block;font-size:14px}
.clarity-header-type{display:block;font-size:12px;color:var(--text2)}
.clarity-perk-icon{width:24px;height:24px;flex:none;object-fit:contain;background:#252831;border-radius:3px}
.clarity-header-main>.clarity-perk-icon{width:32px;height:32px}
.clarity-header-main .clarity-header-copy strong{font-size:16px}.clarity-header-main .clarity-header-type{font-size:13px}
.clarity-reference{background:var(--tp-surface);border:1px solid var(--line);border-radius:3px;overflow:hidden;overflow-wrap:anywhere}
.clarity-reference+.clarity-reference{margin-top:4px}.clarity-reference>.clarity-tooltip{padding:8px 10px}
.clarity-references-label+.clarity-reference{margin-top:.35em}
.reference-written>.clarity-references{display:block}
.reference-overlay,.reference-full{box-sizing:border-box;background:var(--tp-surface);color:var(--tp-text);border:1px solid var(--ctl-edge);border-radius:4px;overflow:hidden}
.reference-overlay{position:fixed;z-index:50;display:flex;flex-direction:column}
button.reference-icon-button{display:grid;place-items:center;flex:none;width:28px;height:28px;min-height:28px;margin:0;padding:0;color:var(--text);font:20px/1 Arial,sans-serif;background:var(--ctl);border:1px solid var(--ctl-edge);border-radius:3px;cursor:pointer}
.reference-touch .reference-overlay-header button,.reference-full .reference-overlay-header button{width:36px;height:36px;min-height:36px}
@media (pointer:coarse){.reference-panel button.reference-icon-button{width:36px;height:36px;min-height:36px}}
.reference-overlay-content,.reference-full-content{min-height:0;overflow:auto;overscroll-behavior:contain;padding:8px 9px;overflow-wrap:anywhere}
.reference-touch{background:var(--raised)}
/* Summoned panels: a 3 px bar on the edge facing the tooltip ties each one to its open tag. */
.reference-panels{gap:4px;background:transparent;border:0;border-radius:0;overflow:auto;overscroll-behavior:contain}
.reference-panels.reference-more{-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 32px),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 32px),transparent)}
.reference-panel{flex:none;background:var(--tp-surface);color:var(--tp-text);border:1px solid var(--line);border-radius:3px;overflow:hidden;font-size:14px;line-height:1.3;text-align:start}
.reference-panel>.clarity-reference{border:0;border-radius:0}.reference-panel .clarity-header{padding-block:5px;padding-inline-end:5px}
.reference-panels[data-side=right] .reference-panel{border-left:3px solid var(--tp-text)}.reference-panels[data-side=left] .reference-panel{border-right:3px solid var(--tp-text)}
.reference-panels[data-side=below] .reference-panel{border-top:3px solid var(--tp-text)}.reference-panels[data-side=above] .reference-panel{border-bottom:3px solid var(--tp-text)}
.reference-footer .reference-panel{margin-block:2px;border-inline-start:3px solid var(--tp-text)}
.reference-panel.reference-current{outline:1px solid var(--tp-text);outline-offset:-1px}
.reference-static-flyout{pointer-events:none}
.reference-full{position:fixed;inset:8px;margin:auto;width:min(calc(100% - 16px),600px);max-width:none;height:calc(100dvh - 16px);max-height:none;padding:0}
.reference-full[open]{display:flex;flex-direction:column}.reference-full::backdrop{background:var(--scrim)}
.reference-full-content{flex:auto}
[hidden]{display:none!important}
`;
export const pageCss = `
*{box-sizing:border-box}html{scroll-padding-top:1rem;-webkit-text-size-adjust:100%}
:root:not(.js) [data-js]{display:none!important}
body{margin:0;background:var(--page);color:var(--text);font:14px/1.45 Arial,Helvetica,sans-serif;font-variant-ligatures:none}
a{color:var(--link)}:focus-visible{outline:2px solid var(--accent-ink);outline-offset:2px}
header{display:flex;align-items:center;gap:12px;padding:8px 16px;background:var(--chrome);border-bottom:1px solid var(--line)}
header img{display:block;width:112px;height:30px;object-fit:contain}header img.clarity-art-light{display:none}
:root[data-theme=light] header img.clarity-art-light{display:block}:root[data-theme=light] header img.clarity-art-dark{display:none}
@media(prefers-color-scheme:light){:root:not([data-theme]) header img.clarity-art-light{display:block}:root:not([data-theme]) header img.clarity-art-dark{display:none}}
header h1{font-size:16px;margin:0;flex:1}header label{display:flex;align-items:center;gap:6px}
.layout{display:grid;grid-template-columns:152px minmax(0,1fr);max-width:1152px;margin:auto}
nav{padding:12px 8px;align-self:start;position:sticky;top:0;max-height:100dvh;overflow:auto;z-index:10;background:var(--page)}
nav a{display:flex;align-items:center;min-height:32px;padding:4px 8px;border-inline-start:2px solid transparent;color:var(--text2);white-space:nowrap;text-decoration:none}
nav a:is(:hover,:focus-visible){text-decoration:underline}nav a[aria-current]{border-color:var(--accent-ink);background:var(--chrome);color:var(--text)}
main{min-width:0;padding:0 20px 36px}section{padding:20px 0;border-bottom:1px solid var(--line)}
h2{font-size:20px;margin:0 0 10px}h3{font-size:15px;margin:12px 0 6px}h4{font-size:14px;margin:0}
p{margin:8px 0}small,.muted{color:var(--text2)}
#start :is(a,code){overflow-wrap:anywhere}
button,input,select{font:inherit;color:var(--text);background:var(--ctl);border:1px solid var(--ctl-edge);border-radius:3px;min-height:36px;padding:5px 8px;max-width:100%}
button{cursor:pointer;white-space:nowrap}label{min-width:0}.controls{display:flex;align-items:end;flex-wrap:wrap;gap:8px}.controls label{display:grid;gap:4px}
.controls input,.controls select{width:100%}.controls label:last-child{max-width:100%}
.combo{position:relative;display:grid;gap:4px;flex:2 1 260px;min-width:0}
#perk-list{position:absolute;z-index:30;top:100%;left:0;right:0;margin:2px 0 0;padding:4px 0;list-style:none;max-height:min(22rem,60dvh);overflow:auto;overscroll-behavior:contain;background:var(--raised);border:1px solid var(--ctl-edge);border-radius:3px;box-shadow:0 6px 16px rgb(0 0 0 / .3)}
#perk-list [role=option]{padding:6px 10px;cursor:pointer;overflow-wrap:anywhere}#perk-list [role=option]:hover{background:var(--chrome)}
#perk-list .combo-active{background:var(--chrome);box-shadow:inset 2px 0 var(--accent-ink)}#perk-list [aria-selected=true]{font-weight:bold}
.combo-group{padding:6px 10px 2px;color:var(--text2);font-size:12px}.combo-note{padding:6px 10px;color:var(--text2)}
.part-source{display:block;margin-top:4px}.symbol-strip{margin-top:6px;padding-top:6px;border-top:1px solid var(--line)}
.load-status{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-height:36px}.load-status p{margin:4px 0}
.live-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;align-items:start;margin-bottom:6px}
.live-grid>*{min-width:0}.live-grid h3{margin-top:0}.live-json{align-self:stretch;display:flex;flex-direction:column;min-height:0}
.live-json h3{margin-bottom:0}.live-json pre{margin:6px 0 0;min-height:96px;max-height:28rem;flex:1 1 0}
.symbol-switch{display:flex;flex-wrap:wrap;align-items:center;gap:0 12px;margin:4px 0 10px}
:is(.symbol-switch,.app-bar) label{display:inline-flex;align-items:center;gap:6px;min-height:28px;cursor:pointer}
input[type=checkbox]{width:16px;height:16px;min-height:0;margin:0;padding:0;accent-color:var(--link)}
.display-group{margin:16px 0}.concepts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 12px}
.concepts article{display:grid;grid-template-rows:subgrid;grid-row:span 3;gap:4px;min-width:0;border-top:1px solid var(--line);padding-top:8px}
.concept-hint{margin:0 0 3px}
/* Each example is a small app of its own: its bar, its perks, and the open tooltip under them. */
.app-frame{min-width:0;border:1px solid var(--line);border-radius:3px;background:var(--chrome)}
.app-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0 12px;min-height:33px;padding:2px 10px;border-bottom:1px solid var(--line);color:var(--text2);font-size:13px}
.snapshot{max-width:388px;padding:0 8px 8px}.snapshot>small{display:block;margin-bottom:4px}.snapshot>.reference-panels{margin-top:4px}
.app-frame:has(.perk-tooltip:not([hidden]))>.snapshot{visibility:hidden}
.tip{background:var(--tp-surface);color:var(--tp-text);padding:10px;font-size:14px;line-height:1.3;border:1px solid var(--line);border-radius:3px;min-width:0;overflow-wrap:anywhere}
.wrap-example{max-inline-size:15ch}
[data-link-row]>.clarity-references{margin:0;padding:0;border:0}
.tip:has(>.tip-content){padding:0}.tip-content{padding:8px 10px}
.perk-tooltip{position:fixed;z-index:45;display:flex;flex-direction:column;text-align:start}
.perk-tooltip>.tip-content{min-height:0;overflow:auto;overscroll-behavior:contain}
.reference-notch{position:fixed;color:var(--ctl-edge);width:0;height:0;border:6px solid transparent;pointer-events:none}
.reference-notch[data-where=right]{border-right-color:currentColor;transform:translate(-100%,-50%)}
.reference-notch[data-where=left]{border-left-color:currentColor;transform:translateY(-50%)}
.reference-notch[data-where=below]{border-bottom-color:currentColor;transform:translate(-50%,-100%)}
.reference-notch[data-where=above]{border-top-color:currentColor;transform:translateX(-50%)}

.clarity-details{margin:6px 0}.clarity-details:empty{display:none}
.perk-row{display:flex;gap:10px;padding:8px}
.perk-control{display:grid;flex:0 1 110px;min-width:0;justify-items:center;align-content:start;gap:6px;text-align:center;font-size:13px;overflow-wrap:anywhere}
.perk-trigger{width:40px;height:40px;min-height:40px;padding:0;border-radius:50%;font-size:21px;line-height:1}
/* A long-press belongs to the perk: no selection, callout, or image drag on the button or its name. */
.perk-trigger,.perk-label{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}.perk-trigger>*{pointer-events:none;-webkit-user-drag:none}
.perk-trigger:has(.clarity-perk-icon)>span{display:none}.perk-trigger .clarity-perk-icon{width:30px;height:30px;vertical-align:middle;border-radius:50%}
.perk-trigger[aria-expanded=true]:not(:focus-visible){outline:2px solid var(--text);outline-offset:2px}
/* Long-press progress: a ring fills around the perk over 500 ms, in steps with reduced motion. */
@property --press{syntax:'<number>';inherits:false;initial-value:0}
.perk-trigger{position:relative}
.perk-trigger.perk-pressing::after{content:'';position:absolute;inset:-7px;border-radius:50%;background:conic-gradient(var(--text) calc(var(--press) * 1turn),var(--line) 0);-webkit-mask:radial-gradient(farthest-side,transparent calc(100% - 3px),#000 calc(100% - 3px));mask:radial-gradient(farthest-side,transparent calc(100% - 3px),#000 calc(100% - 3px));animation:perk-press .5s linear forwards;pointer-events:none}
@keyframes perk-press{to{--press:1}}
@media (prefers-reduced-motion:reduce){.perk-trigger.perk-pressing::after{animation-timing-function:steps(4,jump-end)}}
/* Sizes follow the device, not the example: wherever any pointer is coarse, in all of them. */
@media (any-pointer:coarse){
  .concepts :is(.clarity-reference-name,.reference-all,.reference-footer .clarity-references-label){min-height:28px}
  .concepts .clarity-reference-name>.clarity-perk-icon{width:22px;height:22px}
  .concepts .reference-panel button.reference-icon-button{width:36px;height:36px;min-height:36px}
  .concepts .tip :is(.clarity-note,.clarity-link){padding-block:6px;background-clip:content-box}
}
pre{font:12px/1.5 Consolas,monospace;background:var(--raised);padding:10px;border:1px solid var(--line);border-radius:3px;white-space:pre;overflow:auto;max-width:100%;margin:8px 0}
code{font-family:Consolas,monospace;font-size:.9em;overflow-wrap:anywhere}pre code{font:inherit;overflow-wrap:normal}
#text-example{white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer;min-height:28px;align-content:center}
.copy-code{position:relative;display:flow-root}.copy-code button{position:absolute;inset:10px 2px auto auto;min-height:28px;z-index:1}
.copy-code pre{padding-top:36px;max-height:30rem}.copy-code button:focus-visible{outline-offset:-2px}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;vertical-align:top;border-bottom:1px solid var(--line);padding:7px}
thead th{background:var(--chrome)}tbody th{font-weight:normal}.symbol-rules :is(th,td){white-space:nowrap}
.table-wrap{overflow:auto}.parts-table{table-layout:fixed}.parts-table th:first-child{width:25%}
.file-keys tbody th code{white-space:nowrap}.renderer-api tbody th code{overflow-wrap:normal}
.parts-table tbody th{font-weight:bold}.parts-table th p{font-weight:normal;margin-bottom:0}.parts-table small{display:block}
.parts-table pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.symbol-ids{margin-top:4px}.symbol-ids code{display:inline-block;margin-right:.25em}
.language-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:4px 12px;list-style:none;padding:0}
.language-list code{display:inline-block;min-width:7ch}
.asset-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:4px 12px;list-style:none;padding:0}
.asset-list a{display:flex;align-items:center;gap:6px;min-height:28px;overflow-wrap:anywhere}.asset-grid{grid-template-columns:repeat(auto-fill,minmax(126px,1fr))}
.asset-grid a{display:grid;align-content:start;gap:3px;height:100%;padding:4px 0}.asset-thumb,.asset-specimen{display:grid;place-items:center;height:40px;padding:5px;border:1px solid var(--line)}
.asset-dual{display:grid;grid-template-columns:1fr 1fr}.asset-thumb img{max-width:100%;max-height:28px}.asset-dark{background:#16181c}.asset-light{background:#f6f9fc}
.asset-specimen{font-size:15px}.font-specimen{font-size:26px;line-height:1.2;overflow-wrap:anywhere}.asset-list a span:last-child{font-size:13px}
@media(max-width:700px){
  html{scroll-padding-top:44px}
  .layout{display:block}nav{display:flex;gap:2px;overflow-x:auto;overscroll-behavior-inline:contain;padding:0 8px;border-bottom:1px solid var(--line);scrollbar-width:thin}
  nav a{min-height:36px;border-inline-start:0;border-bottom:2px solid transparent}
  main{padding:0 12px 24px}header{padding:5px 10px;gap:8px;min-height:48px}header img{width:clamp(72px,23vw,90px);height:27px}.theme-label{display:none}
  header h1{font-size:clamp(12px,3.8vw,16px);white-space:nowrap}header select{padding-inline:4px}
  .controls label:last-child{flex:1 1 120px}
  .live-grid,.concepts{grid-template-columns:minmax(0,1fr)}.concepts article{grid-template-rows:auto;grid-row:auto;gap:4px}
  .live-json pre{flex:auto;max-height:16rem}.live-grid h3{margin-top:4px}
  .parts-table,.parts-table tbody,.parts-table tr,.parts-table :is(td,th){display:block}
  .parts-table thead{position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden}
  .parts-table th:first-child{width:auto}.parts-table tr{padding:8px 0;border-bottom:1px solid var(--line)}.parts-table :is(td,th){padding:4px 0;border:0}
  .starting-styles,.starting-styles tbody,.starting-styles tr,.starting-styles :is(td,th){display:block}
  .starting-styles thead{position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden}
  .starting-styles tr{border-bottom:1px solid var(--line);padding:6px 0}.starting-styles :is(td,th){border:0;padding:2px 0}
  .starting-styles tbody th{font-weight:bold}.starting-styles td::before{content:attr(data-label) " · ";color:var(--text2)}
}
@media (pointer:coarse),(max-width:700px){
  input,select{font-size:16px}
  summary,.asset-list a,.copy-code button{min-height:36px}
  .copy-code pre{padding-top:44px}
}
`;
