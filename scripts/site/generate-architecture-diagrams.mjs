import fs from 'node:fs/promises';
import path from 'node:path';

const OUT = path.resolve('docs/assets/rho-architecture');

const esc = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

const n = (value) => Number(value).toFixed(1).replace(/\.0$/, '');

function text(x, y, value, cls = 'body', anchor = 'start') {
  return `<text x="${n(x)}" y="${n(y)}" class="${cls}" text-anchor="${anchor}">${esc(value)}</text>`;
}

function multiline(x, y, lines, cls = 'body', lineHeight = 24, anchor = 'start') {
  return `<text x="${n(x)}" y="${n(y)}" class="${cls}" text-anchor="${anchor}">${lines.map((line, i) => `<tspan x="${n(x)}" dy="${i ? lineHeight : 0}">${esc(line)}</tspan>`).join('')}</text>`;
}

function rect(x, y, w, h, cls = 'box', rx = 12) {
  return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(rx)}" class="${cls}"/>`;
}

function line(x1, y1, x2, y2, cls = 'connector') {
  return `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" class="${cls}"/>`;
}

function pathEl(d, cls = 'connector') {
  return `<path d="${d}" class="${cls}"/>`;
}

function circle(cx, cy, r, cls = 'dot') {
  return `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}" class="${cls}"/>`;
}

function arrow(x1, y1, x2, y2, cls = 'connector arrow') {
  return line(x1, y1, x2, y2, cls);
}

function arrowPath(d, cls = 'connector arrow') {
  return pathEl(d, cls);
}

function badge(x, y, label, width = 120) {
  return `${rect(x, y, width, 26, 'badge', 13)}${text(x + width / 2, y + 18, label, 'badgeText', 'middle')}`;
}

function box(x, y, w, h, title, lines = [], cls = 'box', opts = {}) {
  const titleCls = opts.titleCls || 'boxTitle';
  const bodyCls = opts.bodyCls || 'body';
  const titleY = y + (opts.titleOffset ?? 32);
  const bodyY = y + (opts.bodyOffset ?? 64);
  const bodyLineHeight = opts.lineHeight ?? 22;
  const parts = [rect(x, y, w, h, cls, opts.rx ?? 12)];
  if (opts.tag) parts.push(badge(x + 16, y + 14, opts.tag, opts.tagWidth ?? 120));
  parts.push(text(x + 18, titleY, title, titleCls));
  if (lines.length) parts.push(multiline(x + 18, bodyY, lines, bodyCls, bodyLineHeight));
  if (opts.note) parts.push(text(x + 18, y + h - 16, opts.note, 'note'));
  return parts.join('');
}

function lane(x, y, w, h, title, subtitle, cls = 'lane') {
  return `${rect(x, y, w, h, cls, 16)}${text(x + 22, y + 32, title, 'laneTitle')}${text(x + 22, y + 57, subtitle, 'laneSubtitle')}`;
}

function legend(x, y) {
  return [
    line(x, y, x + 40, y, 'legendSolid'), text(x + 52, y + 5, 'owned path', 'legendText'),
    line(x + 150, y, x + 190, y, 'legendOptional'), text(x + 202, y + 5, 'optional / selected', 'legendText'),
    line(x + 350, y, x + 390, y, 'legendObserve'), text(x + 402, y + 5, 'observation', 'legendText'),
  ].join('');
}

function svgDoc({id, title, subtitle, width = 1600, height = 1000, content}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title-${id} desc-${id}">
  <title id="title-${id}">${esc(title)}</title>
  <desc id="desc-${id}">${esc(subtitle)}</desc>
  <defs>
    <marker id="arrow-${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#111"/></marker>
    <pattern id="hatch-${id}" patternUnits="userSpaceOnUse" width="10" height="10" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="10" stroke="#d0d0d0" stroke-width="2"/></pattern>
    <style>
      text { font-family: -apple-system, BlinkMacSystemFont, "Noto Sans CJK SC", "PingFang SC", "Helvetica Neue", Arial, sans-serif; fill:#111; }
      .canvas { fill:#fff; }
      .rule { stroke:#111; stroke-width:2; }
      .kicker { font-size:14px; font-weight:700; letter-spacing:2px; }
      .title { font-size:36px; font-weight:800; }
      .subtitle { font-size:17px; fill:#4b4b4b; }
      .section { font-size:22px; font-weight:800; }
      .box { fill:#fff; stroke:#111; stroke-width:2; }
      .boxSoft { fill:#f5f5f5; stroke:#111; stroke-width:2; }
      .boxHatch { fill:url(#hatch-${id}); stroke:#111; stroke-width:2; }
      .boxDark { fill:#111; stroke:#111; stroke-width:2; }
      .boxDarkText { fill:#fff; }
      .boxTitle { font-size:19px; font-weight:800; }
      .body { font-size:15px; }
      .small { font-size:13px; }
      .note { font-size:12px; fill:#595959; }
      .lane { fill:#fafafa; stroke:#111; stroke-width:2; }
      .laneTitle { font-size:20px; font-weight:800; }
      .laneSubtitle { font-size:14px; fill:#4b4b4b; }
      .connector { stroke:#111; stroke-width:2; fill:none; }
      .arrow { marker-end:url(#arrow-${id}); }
      .optional { stroke-dasharray:9 7; }
      .observe { stroke-dasharray:2 8; stroke-linecap:round; }
      .thin { stroke-width:1.3; }
      .dot { fill:#111; }
      .badge { fill:#111; }
      .badgeText { fill:#fff; font-size:12px; font-weight:700; letter-spacing:1px; }
      .legendSolid { stroke:#111; stroke-width:2; }
      .legendOptional { stroke:#111; stroke-width:2; stroke-dasharray:9 7; }
      .legendObserve { stroke:#111; stroke-width:2; stroke-dasharray:2 8; stroke-linecap:round; }
      .legendText { font-size:12px; fill:#4b4b4b; }
      .center { text-anchor:middle; }
      .right { text-anchor:end; }
    </style>
  </defs>
  <g id="background"><rect class="canvas" x="0" y="0" width="${width}" height="${height}"/></g>
  <g id="content">
    ${text(64, 48, 'RHO / ARCHITECTURE', 'kicker')}
    ${text(64, 92, title, 'title')}
    ${text(64, 126, subtitle, 'subtitle')}
    ${content}
  </g>
</svg>
`;
}

function overview() {
  let c = '';
  c += line(64, 156, 1536, 156, 'rule');
  c += lane(64, 190, 1472, 142, 'Participants and native tools', 'A person and external Agents can work through their own tools and through Rho.');
  c += box(104, 246, 260, 64, 'Person', ['browser / files / terminal'], 'boxSoft');
  c += box(430, 246, 300, 64, 'External Agent', ['native client / MCP / ACP'], 'boxSoft');
  c += box(798, 246, 300, 64, 'Native tools', ['R · Python · shell · files'], 'boxSoft');
  c += box(1166, 246, 300, 64, 'Project resources', ['buffers · tables · plots · artifacts'], 'boxSoft');
  c += lane(64, 368, 1472, 202, 'Rho application container', 'Selection, assembly, layout and shared interaction stay in the application boundary.');
  c += box(104, 430, 330, 104, 'Browser WebUI', ['Studio · Projects · Graph', 'views · focus · rendering'], 'box');
  c += box(500, 430, 330, 104, 'Local service', ['HTTP / SSE · project scope', 'auth · dispatch · bounded reads'], 'box');
  c += box(896, 430, 540, 104, 'Composition and work-state bridge', ['plugin catalog · shared resources · layout', 'documents · work graph · activity observations'], 'boxHatch');
  c += arrow(364, 278, 500, 466);
  c += arrow(730, 278, 500, 482, 'connector arrow observe');
  c += arrow(1098, 278, 896, 482, 'connector arrow observe');
  c += arrow(1316, 310, 1316, 430, 'connector arrow observe');
  c += lane(64, 606, 700, 250, 'Rho-plugins', 'Functional owners. Native behavior, state, resources, results and checks.');
  c += box(96, 682, 194, 120, 'Agent + sessions', ['context · binding', 'feedback · MCP'], 'boxSoft');
  c += box(314, 682, 194, 120, 'Documents + files', ['buffers · resources', 'artifacts · provenance'], 'boxSoft');
  c += box(532, 682, 194, 120, 'Kernel + views', ['R / Python · tables', 'charts · figures'], 'boxSoft');
  c += arrow(830, 482, 764, 684, 'connector arrow');
  c += lane(836, 606, 700, 250, 'Rho-core', 'Optional managed execution and retained activity observations.');
  c += box(868, 682, 194, 120, 'Public CLI', ['capability · run · read', 'lookup · stop'], 'boxSoft');
  c += box(1086, 682, 194, 120, 'Resident Host', ['request identity', 'native dispatch'], 'boxHatch');
  c += box(1304, 682, 194, 120, 'Retained facts', ['partial · unknown', 'bounded output'], 'boxSoft');
  c += arrow(1166, 534, 1062, 682, 'connector arrow optional');
  c += arrow(1260, 742, 1304, 742, 'connector arrow');
  c += lane(64, 892, 1472, 72, 'Shared work state', 'goal · progress · resources · actions · results · open questions');
  c += arrow(446, 802, 446, 892, 'connector arrow observe');
  c += arrow(1182, 802, 1182, 892, 'connector arrow observe');
  c += legend(930, 932);
  return svgDoc({id:'overview', title:'Rho architecture overview', subtitle:'A black and white line drawing of the shared work-state layer and its three owners.', height:1000, content:c});
}

function rhoContainer() {
  let c = '';
  c += line(64, 156, 1536, 156, 'rule');
  c += lane(64, 188, 1472, 164, 'Rho application container', 'The local service is the boundary. The browser is a consumer of scoped application operations.');
  c += box(100, 244, 300, 82, 'Browser WebUI', ['React / TypeScript / Vite', 'single-window Studio'], 'boxSoft');
  c += box(454, 244, 300, 82, 'Local service', ['project scope · auth', 'HTTP / SSE / CLI bridge'], 'box');
  c += box(808, 244, 300, 82, 'Contract assembly', ['selected owner snapshots', 'typed request boundary'], 'box');
  c += box(1162, 244, 320, 82, 'Composition and layout', ['views · panes · tabs', 'shared interaction routing'], 'boxHatch');
  c += arrow(400, 285, 454, 285);
  c += arrow(754, 285, 808, 285);
  c += arrow(1108, 285, 1162, 285);
  c += lane(64, 394, 688, 254, 'Application-owned state', 'Rho connects the work without claiming component semantics.');
  c += box(98, 458, 190, 136, 'Project scope', ['folder identity', 'caller visibility', 'selected plugins'], 'boxSoft');
  c += box(318, 458, 190, 136, 'Work graph', ['talk · claim · file', 'observed / named links'], 'boxSoft');
  c += box(538, 458, 180, 136, 'Documents', ['shared buffer', 'undo · disk conflict'], 'boxSoft');
  c += lane(784, 394, 752, 254, 'Consumer surfaces', 'The same action can be reached from a view, Agent, CLI or MCP entry.');
  c += box(818, 458, 194, 136, 'Browser view', ['focus · rendering', 'release lifecycle'], 'boxSoft');
  c += box(1034, 458, 194, 136, 'Agent context', ['exact resource version', 'selection references'], 'boxSoft');
  c += box(1250, 458, 252, 136, 'Headless caller', ['CLI · MCP · Skills', 'same owner contract'], 'boxSoft');
  c += line(752, 522, 784, 522, 'connector arrow');
  c += lane(64, 696, 1472, 188, 'Outbound boundaries', 'Rho chooses and routes. Owners keep functional behavior and native conditions.');
  c += box(100, 760, 330, 82, 'Rho-plugins', ['selected capability owners', 'resources · actions · views'], 'box');
  c += box(574, 760, 330, 82, 'Rho-core (optional)', ['public CLI only', 'managed run / retained activity'], 'boxHatch');
  c += box(1048, 760, 430, 82, 'Native world', ['R / Python · shells · files · Agent clients', 'ordinary outputs and owner checks'], 'boxSoft');
  c += arrow(400, 648, 265, 760);
  c += arrow(1120, 648, 739, 760, 'connector arrow optional');
  c += arrow(904, 801, 1048, 801, 'connector arrow observe');
  c += text(64, 930, 'Rho does not become the owner of component semantics, native permissions or scientific interpretation.', 'note');
  c += legend(930, 930);
  return svgDoc({id:'rho-container', title:'Rho application container', subtitle:'Module-level view of selection, assembly, layout and shared interaction.', height:1000, content:c});
}

function plugins() {
  let c = '';
  c += line(64, 156, 1536, 156, 'rule');
  c += lane(64, 188, 1472, 144, 'Rho-plugins', 'Functional components own behavior, native conditions, resources, results and checks.');
  c += box(104, 242, 300, 62, 'Owner package', ['descriptor · version · dependencies'], 'box');
  c += box(454, 242, 300, 62, 'Public entries', ['operation · CLI · Skill · MCP · UI'], 'boxSoft');
  c += box(804, 242, 300, 62, 'Shared concepts', ['action · resource · selection · view'], 'boxSoft');
  c += box(1154, 242, 328, 62, 'Native state and facts', ['files · sessions · artifacts · checks'], 'boxHatch');
  c += arrow(404, 273, 454, 273);
  c += arrow(754, 273, 804, 273);
  c += arrow(1104, 273, 1154, 273);
  c += lane(64, 372, 904, 364, 'Capability families', 'Several views can share one state owner. The catalog remains reusable across workflows.');
  c += box(98, 432, 244, 112, 'Agent + sessions', ['context · binding · feedback', 'Claude / Codex / ACP surfaces'], 'boxSoft');
  c += box(364, 432, 244, 112, 'Documents + files', ['buffers · resources · artifacts', 'provenance and version'], 'boxSoft');
  c += box(630, 432, 244, 112, 'Kernel + requirements', ['R / Python sessions', 'native prerequisites'], 'boxSoft');
  c += box(98, 574, 244, 112, 'Tables + charts + figures', ['pages · plots · selections', 'exact resource bindings'], 'boxSoft');
  c += box(364, 574, 244, 112, 'Console + annotations', ['terminal · notes · receipts', 'read / reply / decide'], 'boxSoft');
  c += box(630, 574, 244, 112, 'Skills + extensions', ['instructions · UI entries', 'declared delegation'], 'boxSoft');
  c += lane(1004, 372, 532, 364, 'Rho assembly boundary', 'Rho places views and routes actions through the selected owner.');
  c += box(1038, 432, 218, 112, 'Props + bindings', ['component id / version', 'schema-checked references'], 'box');
  c += box(1280, 432, 218, 112, 'Action routing', ['scope · availability', 'native preconditions'], 'box');
  c += box(1038, 574, 460, 112, 'One resource version', ['views, Agent context and headless callers', 'see the same owner-provided identity'], 'boxHatch');
  c += arrow(968, 554, 1004, 554);
  c += arrow(1256, 488, 1280, 488);
  c += arrow(1256, 630, 1280, 630, 'connector arrow observe');
  c += text(64, 820, 'Dependency examples', 'section');
  c += box(98, 846, 360, 62, 'Files → Tables → Charts', ['tables read file versions; charts bind table selections'], 'boxSoft');
  c += box(482, 846, 360, 62, 'Documents → Annotations', ['notes attach to the shared document state'], 'boxSoft');
  c += box(866, 846, 300, 62, 'Kernel → Figures', ['plots read live session outputs'], 'boxSoft');
  c += box(1190, 846, 312, 62, 'Owners → Agent context', ['exact refs and bounded summaries'], 'boxSoft');
  c += text(64, 960, 'Native work stays native. Observation does not turn an external action into a managed run.', 'note');
  return svgDoc({id:'plugins', title:'Rho-plugins module', subtitle:'A coarse view of reusable capability owners and their entries.', height:1000, content:c});
}

function core() {
  let c = '';
  c += line(64, 156, 1536, 156, 'rule');
  c += lane(64, 188, 1472, 140, 'Rho-core', 'Optional managed execution and retained activity observations through the public CLI.');
  c += box(104, 240, 306, 60, 'Caller', ['Rho service · headless consumer'], 'boxSoft');
  c += box(466, 240, 306, 60, 'Public CLI', ['capability · run · read · lookup'], 'box');
  c += box(828, 240, 306, 60, 'Resident Host', ['one project · one state boundary'], 'boxHatch');
  c += box(1190, 240, 292, 60, 'Native process', ['R / Python · shell · tool'], 'boxSoft');
  c += arrow(410, 270, 466, 270);
  c += arrow(772, 270, 828, 270);
  c += arrow(1134, 270, 1190, 270);
  c += lane(64, 372, 650, 330, 'Managed execution', 'Core guarantees cover accepted requests and the facts it retains.');
  c += box(100, 430, 260, 110, 'Request identity', ['caller + request id', 'mint once · deduplicate'], 'boxSoft');
  c += box(392, 430, 260, 110, 'Dispatch facts', ['accepted · sent · native effect', 'completion / error'], 'boxSoft');
  c += box(100, 570, 260, 96, 'Cancellation and stop', ['separate facts', 'confirmed release'], 'boxSoft');
  c += box(392, 570, 260, 96, 'Unknown stays unknown', ['lost reply → lookup same id', 'never replay under a new id'], 'boxHatch');
  c += lane(754, 372, 782, 330, 'Activity observation', 'Observation is bounded and does not start or recover a runtime.');
  c += box(790, 430, 220, 110, 'Read', ['offset · next_offset', 'lossy / retained prefix'], 'boxSoft');
  c += box(1040, 430, 220, 110, 'Retained output', ['stdout / stderr', 'observation, not artifact'], 'boxSoft');
  c += box(1290, 430, 210, 110, 'Agent activity', ['native evidence', 'normalized events'], 'boxSoft');
  c += box(790, 570, 710, 96, 'Separate meanings', ['execution completion · artifact integrity · domain check · model explanation', 'remain visible as different facts'], 'boxHatch');
  c += arrow(714, 518, 754, 518, 'connector arrow optional');
  c += arrow(1134, 300, 1134, 430, 'connector arrow observe');
  c += text(64, 792, 'Outside Core', 'section');
  c += box(100, 820, 430, 74, 'Native Agent work', ['keeps its own client, permissions and process lifetime'], 'boxSoft');
  c += box(582, 820, 430, 74, 'Rho observation', ['can retain selected evidence through a plugin or public boundary'], 'boxSoft');
  c += box(1064, 820, 438, 74, 'No implicit upgrade', ['being observed does not make native work managed'], 'boxSoft');
  c += text(64, 952, 'Core is selected for a concrete continuity or retained-record need. The application can run native tools without it.', 'note');
  return svgDoc({id:'core', title:'Rho-core module', subtitle:'A coarse view of optional managed execution and activity observation.', height:1000, content:c});
}

function rhoExpanded() {
  let c = '';
  c += line(64, 156, 1536, 156, 'rule');
  c += lane(64, 188, 1472, 102, 'Rho request boundary', 'The browser and headless callers use the same scoped service operations.');
  c += box(100, 226, 260, 44, 'Browser / Agent / CLI', [], 'boxSoft', {titleOffset:28});
  c += box(420, 226, 300, 44, 'HTTP / SSE service', [], 'box', {titleOffset:28});
  c += box(780, 226, 300, 44, 'dispatch + contract checks', [], 'box', {titleOffset:28});
  c += box(1140, 226, 330, 44, 'owner port or public Core CLI', [], 'boxHatch', {titleOffset:28});
  c += arrow(360, 248, 420, 248);
  c += arrow(720, 248, 780, 248);
  c += arrow(1080, 248, 1140, 248);
  c += text(64, 350, 'Application-owned state', 'section');
  c += box(100, 386, 306, 116, 'Project and caller scope', ['project id · folder containment', 'caller visibility · selected providers'], 'boxSoft');
  c += box(446, 386, 306, 116, 'Composition record', ['component id + version', 'props · bindings · availability'], 'boxSoft');
  c += box(792, 386, 306, 116, 'Shared resources', ['document buffer · file version', 'table · plot · task · selection'], 'boxSoft');
  c += box(1138, 386, 338, 116, 'Work graph', ['conversation / talk / claim / file', 'runtime observedFiles + static named links'], 'boxSoft');
  c += arrow(406, 444, 446, 444);
  c += arrow(752, 444, 792, 444);
  c += arrow(1098, 444, 1138, 444);
  c += text(64, 574, 'View and lifecycle boundary', 'section');
  c += box(100, 610, 260, 116, 'View', ['render · focus · cursor', 'subscription release'], 'boxSoft');
  c += box(408, 610, 260, 116, 'Logical owner', ['one unsaved buffer', 'undo · conflict check'], 'boxHatch');
  c += box(716, 610, 260, 116, 'Action', ['existing authorization', 'native condition at owner'], 'boxSoft');
  c += box(1024, 610, 220, 116, 'Observation', ['bounded read', 'no runtime start'], 'boxSoft');
  c += box(1292, 610, 184, 116, 'Release', ['close view', 'release renderer'], 'boxSoft');
  c += arrow(360, 668, 408, 668);
  c += arrow(668, 668, 716, 668);
  c += arrow(976, 668, 1024, 668);
  c += arrow(1244, 668, 1292, 668);
  c += text(64, 802, 'Outbound selection', 'section');
  c += box(100, 838, 400, 64, 'Rho-plugins', ['typed owner ports, component views and native entries'], 'box');
  c += box(600, 838, 400, 64, 'Rho-core (optional)', ['public CLI for selected managed work'], 'boxHatch');
  c += box(1100, 838, 376, 64, 'Ordinary files and native tools', ['owner-provided artifacts and results'], 'boxSoft');
  c += arrow(500, 870, 600, 870, 'connector arrow');
  c += arrow(1000, 870, 1100, 870, 'connector arrow observe');
  c += legend(930, 952);
  return svgDoc({id:'rho-expanded', title:'Rho application detail', subtitle:'Expanded line drawing of the local service, shared resources and view lifetimes.', height:1000, content:c});
}

function pluginsExpanded() {
  let c = '';
  c += line(64, 156, 1536, 156, 'rule');
  c += text(64, 194, 'Descriptor to application boundary', 'section');
  c += box(100, 232, 260, 106, '1. Descriptor', ['id · package · version', 'requires · operations · components', 'skills · optional entries'], 'boxSoft');
  c += box(420, 232, 260, 106, '2. Load and validate', ['selected allowlist', 'dependency checks', 'no implicit install'], 'box');
  c += box(740, 232, 260, 106, '3. Catalog and protocol', ['operation declarations', 'typed request / response', 'Rho adds project scope'], 'box');
  c += box(1060, 232, 416, 106, '4. View composition', ['component id + version', 'propsSchema + bindings + UI entry', 'layout and routing supplied by Rho'], 'boxHatch');
  c += arrow(360, 285, 420, 285);
  c += arrow(680, 285, 740, 285);
  c += arrow(1000, 285, 1060, 285);
  c += text(64, 400, 'Owner graph', 'section');
  c += box(100, 438, 228, 76, 'Files', ['source paths · bytes · versions'], 'boxSoft');
  c += box(404, 438, 228, 76, 'Tables', ['pages · compare · selection'], 'boxSoft');
  c += box(708, 438, 228, 76, 'Charts', ['plot over table selection'], 'boxSoft');
  c += arrow(328, 476, 404, 476);
  c += arrow(632, 476, 708, 476);
  c += box(100, 552, 228, 76, 'R', ['execute · object read · action'], 'boxSoft');
  c += box(404, 552, 228, 76, 'Media', ['describe media resources'], 'boxSoft');
  c += box(708, 552, 228, 76, 'Documents', ['open · edit · save · undo'], 'boxSoft');
  c += arrow(328, 476, 214, 552, 'connector arrow');
  c += arrow(328, 476, 518, 552, 'connector arrow');
  c += box(100, 666, 228, 76, 'Annotations', ['notes and receipts'], 'boxSoft');
  c += box(404, 666, 228, 76, 'Kernel', ['R / Python sessions'], 'boxSoft');
  c += box(708, 666, 228, 76, 'Figures', ['read and select plots'], 'boxSoft');
  c += arrow(708, 590, 214, 666, 'connector arrow');
  c += arrow(820, 628, 820, 666, 'connector arrow');
  c += arrow(328, 590, 404, 704, 'connector arrow observe');
  c += lane(1004, 410, 472, 332, 'Shared contracts', 'The same owner facts travel through each entry.');
  c += box(1038, 466, 404, 86, 'Action', ['inputs · preconditions · effects', 'results · cancellation semantics'], 'box');
  c += box(1038, 574, 404, 86, 'Resource and selection', ['identity · provenance · version', 'stable entity keys and exact bindings'], 'box');
  c += box(1038, 682, 404, 36, 'View', [], 'boxHatch', {titleOffset:24});
  c += arrow(936, 588, 1004, 588, 'connector arrow');
  c += text(64, 824, 'Application result', 'section');
  c += box(100, 858, 400, 64, 'Selected owner action', ['Rho routes; owner performs and checks'], 'box');
  c += box(600, 858, 400, 64, 'Native result', ['ordinary files, tables, plots, receipts'], 'boxSoft');
  c += box(1100, 858, 376, 64, 'Views and Agent context', ['exact references, bounded facts'], 'boxHatch');
  c += arrow(500, 890, 600, 890);
  c += arrow(1000, 890, 1100, 890, 'connector arrow observe');
  c += legend(930, 962);
  return svgDoc({id:'plugins-expanded', title:'Rho-plugins detail', subtitle:'Expanded line drawing of descriptors, owner dependencies and shared contracts.', height:1000, content:c});
}

function coreExpanded() {
  let c = '';
  c += line(64, 156, 1536, 156, 'rule');
  c += text(64, 194, 'One logical request', 'section');
  const xs = [100, 310, 520, 730, 940, 1150];
  const labels = [
    ['Mint', ['caller + request id']],
    ['Submit', ['same identity']],
    ['Accept', ['Core records request']],
    ['Dispatch', ['native call']],
    ['Retain', ['output / status']],
    ['Lookup', ['reconnect by id']],
  ];
  for (let i = 0; i < xs.length; i++) {
    c += box(xs[i], 232, 170, 80, labels[i][0], labels[i][1], i === 4 ? 'boxHatch' : 'boxSoft');
    if (i < xs.length - 1) c += arrow(xs[i] + 170, 272, xs[i + 1], 272);
  }
  c += pathEl('M 730 312 L 730 360 L 290 360 L 290 404', 'connector arrow optional');
  c += multiline(316, 352, ['not delivered / busy / protocol mismatch', 'retry later with the same identity'], 'note', 18);
  c += pathEl('M 940 312 L 940 360 L 862 360 L 862 404', 'connector arrow observe');
  c += multiline(882, 352, ['sent but no reply', 'unknown until lookup provides facts'], 'note', 18);
  c += text(64, 470, 'Separate lifetimes', 'section');
  c += lane(64, 504, 440, 298, 'Task', 'request and outcome');
  c += box(100, 568, 368, 74, 'Execution state', ['accepted · running · completed', 'error · partial · unknown'], 'boxSoft');
  c += box(100, 668, 368, 74, 'Cancellation', ['request cancel ≠ confirmed stop', 'release is separately observed'], 'boxHatch');
  c += lane(580, 504, 440, 298, 'Host', 'resident process and native work');
  c += box(616, 568, 368, 74, 'Host lifecycle', ['observe existing · start owned', 'shutdown only with authority'], 'boxSoft');
  c += box(616, 668, 368, 74, 'Runtime boundary', ['read never starts or recovers', 'native process keeps OS authority'], 'boxHatch');
  c += lane(1096, 504, 440, 298, 'View / observation', 'rendering and bounded reads');
  c += box(1132, 568, 368, 74, 'View close', ['release subscription and renderer', 'does not stop the task'], 'boxSoft');
  c += box(1132, 668, 368, 74, 'Retained stream', ['offset · next offset · lossy', 'prefix stays visible when bounded'], 'boxHatch');
  c += arrow(504, 650, 580, 650, 'connector arrow observe');
  c += arrow(1020, 650, 1096, 650, 'connector arrow observe');
  c += text(64, 870, 'Facts Core keeps separate', 'section');
  c += box(100, 906, 238, 54, 'Request identity', [], 'boxSoft', {titleOffset:33});
  c += box(366, 906, 238, 54, 'Native effect', [], 'boxSoft', {titleOffset:33});
  c += box(632, 906, 238, 54, 'Retained output', [], 'boxSoft', {titleOffset:33});
  c += box(898, 906, 238, 54, 'Artifact integrity', [], 'boxSoft', {titleOffset:33});
  c += box(1164, 906, 312, 54, 'Domain check / model explanation', [], 'boxSoft', {titleOffset:33});
  c += legend(930, 982);
  return svgDoc({id:'core-expanded', title:'Rho-core detail', subtitle:'Expanded line drawing of request identity, execution facts and independent lifetimes.', height:1030, content:c});
}

function continuity() {
  let c = '';
  c += line(64, 156, 1536, 156, 'rule');
  c += lane(64, 188, 1472, 120, 'Shared work-state continuity', 'The person and an external Agent enter the same work through different surfaces.');
  c += box(100, 232, 280, 52, 'Person', ['edit · inspect · decide'], 'boxSoft', {titleOffset:31});
  c += box(450, 232, 280, 52, 'External Agent', ['read context · propose · act'], 'boxSoft', {titleOffset:31});
  c += box(800, 232, 280, 52, 'Rho surfaces', ['views · graph · notes · console'], 'box', {titleOffset:31});
  c += box(1150, 232, 330, 52, 'Native tools', ['R / Python · files · own client'], 'boxSoft', {titleOffset:31});
  c += arrow(380, 258, 800, 258, 'connector arrow observe');
  c += arrow(730, 258, 800, 258, 'connector arrow observe');
  c += arrow(1150, 258, 1080, 258, 'connector arrow observe');
  c += text(64, 374, 'One work-state chain', 'section');
  const items = [
    ['Goal', 'what matters'],
    ['Progress', 'what changed'],
    ['Resources', 'files · buffers · tables'],
    ['Actions', 'who did what'],
    ['Results', 'outputs · checks'],
    ['Open questions', 'what remains uncertain'],
  ];
  const start = 100;
  const bw = 220;
  for (let i = 0; i < items.length; i++) {
    const x = start + i * 244;
    c += box(x, 422, bw, 106, items[i][0], [items[i][1]], i % 2 ? 'boxHatch' : 'boxSoft');
    if (i < items.length - 1) c += arrow(x + bw, 475, x + 244, 475);
  }
  c += text(64, 610, 'Continue without rewriting reality', 'section');
  c += box(100, 650, 300, 110, 'Exact resource identity', ['each resource owns its version', 'selection points to stable entities'], 'boxSoft');
  c += box(470, 650, 300, 110, 'Original request identity', ['reconnect queries the same request', 'lost acknowledgement stays visible'], 'boxSoft');
  c += box(840, 650, 300, 110, 'Partial and unknown', ['obtained output is preserved', 'uncertainty remains explicit'], 'boxHatch');
  c += box(1210, 650, 266, 110, 'Independent lifetimes', ['view · task · Host · session', 'close one without stopping all'], 'boxSoft');
  c += arrow(400, 705, 470, 705);
  c += arrow(770, 705, 840, 705);
  c += arrow(1140, 705, 1210, 705);
  c += lane(64, 830, 1472, 86, 'What does not change by observation', 'Native permissions stay native. Reading a state does not start or recover a runtime.');
  c += text(100, 884, 'Rho connects the work state while ownership and evidence stay with the component or execution owner.', 'body');
  c += legend(930, 954);
  return svgDoc({id:'continuity', title:'Shared work-state continuity', subtitle:'Cross-module line drawing for how people and Agents continue the same work.', height:1000, content:c});
}

const files = {
  '00-overview.svg': overview(),
  '10-rho-container.svg': rhoContainer(),
  '11-rho-container-expanded.svg': rhoExpanded(),
  '20-rho-plugins.svg': plugins(),
  '21-rho-plugins-expanded.svg': pluginsExpanded(),
  '30-rho-core.svg': core(),
  '31-rho-core-expanded.svg': coreExpanded(),
  '40-shared-work-state.svg': continuity(),
};

await fs.mkdir(OUT, {recursive:true});
for (const [file, content] of Object.entries(files)) {
  await fs.writeFile(path.join(OUT, file), content, 'utf8');
}

const readme = `# Rho architecture line drawings\n\nThese diagrams use black lines, white space and gray fills to show Rho's architecture from broad to detailed views. They are generated from [scripts/site/generate-architecture-diagrams.mjs](../../scripts/site/generate-architecture-diagrams.mjs), so labels and geometry stay editable as SVG.\n\n## Reading order\n\n1. [00-overview.svg](00-overview.svg) gives the broad architecture.\n2. [10-rho-container.svg](10-rho-container.svg), [20-rho-plugins.svg](20-rho-plugins.svg) and [30-rho-core.svg](30-rho-core.svg) give one coarse view per owner.\n3. [11-rho-container-expanded.svg](11-rho-container-expanded.svg), [21-rho-plugins-expanded.svg](21-rho-plugins-expanded.svg) and [31-rho-core-expanded.svg](31-rho-core-expanded.svg) expand each module.\n4. [40-shared-work-state.svg](40-shared-work-state.svg) follows continuity across modules.\n\n## Boundary used in the drawings\n\n- **Rho** selects and assembles components, owns application layout, shared interaction and the local service boundary.\n- **Rho-plugins** owns functional behavior, native conditions, resources, results, checks and optional entries such as CLI, Skills, MCP and UI.\n- **Rho-core** is optional. It owns managed execution and retained activity observations through its public CLI. Native Agent work keeps its own identity, permissions and process lifetime.\n- **Shared work state** connects goals, progress, resources, actions, results and open questions without introducing a global scientific revision.\n\nThe diagrams are intentionally conceptual. They reflect the current architecture boundary and do not claim that every owner, view or native runtime is present in every composition.\n`;
await fs.writeFile(path.join(OUT, 'README.md'), readme, 'utf8');
console.log(`wrote ${Object.keys(files).length} SVG files to ${OUT}`);
