// Host-side registry for sandboxed iframe visual probes (`rho.html` & `rho.extension.html`).
// Keeps full sandbox="allow-scripts" isolation: each iframe verifies its own per-instance token
// and returns only a bounded <=2 KiB read-only structural summary.

export interface VisualFrameProbeResult {
  title?: string;
  state: 'ok' | 'timeout' | 'unbridged';
  headings?: string[];
  alerts?: string[];
  controls?: string[];
  textExcerpt?: string;
  svgCanvasCount?: number;
  shadowRootCount?: number;
}

export type FrameProbeFn = (timeoutMs: number) => Promise<VisualFrameProbeResult>;

const frameProbes = new WeakMap<HTMLIFrameElement, FrameProbeFn>();

export function registerVisualFrameProbe(iframe: HTMLIFrameElement | null, probe: FrameProbeFn): () => void {
  if (!iframe) return () => {};
  frameProbes.set(iframe, probe);
  return () => {
    if (frameProbes.get(iframe) === probe) {
      frameProbes.delete(iframe);
    }
  };
}

export async function probeVisualFrame(
  iframe: HTMLIFrameElement,
  timeoutMs = 150,
): Promise<VisualFrameProbeResult> {
  const fn = frameProbes.get(iframe);
  if (!fn) return { state: 'unbridged' };
  try {
    return await fn(timeoutMs);
  } catch {
    return { state: 'timeout' };
  }
}

// Self-contained JS snippet injected inside tokenized sandboxed iframes.
// Responds to `{ type: 'rho-visual-probe', token, probeId }` with a bounded structural summary
// traversing both light DOM and open ShadowRoots inside the iframe.
export function buildIframeVisualProbeSnippet(tokenLiteral: string): string {
  return `addEventListener('message',function(e){if(e.source!==parent||!e.data||e.data.type!=='rho-visual-probe'||e.data.token!==${tokenLiteral})return;try{var c=function(s,n){var t=String(s||'').replace(/\\s+/g,' ').trim();return t.length>n?t.slice(0,n-1)+'…':t};var vis=function(el){var st=getComputedStyle(el);if(st.display==='none'||st.visibility==='hidden'||st.opacity==='0')return false;var r=el.getBoundingClientRect();return r.width>0&&r.height>0};var headings=[],alerts=[],controls=[],svgs=0,shadows=0,texts=[];var walk=function(root,d){if(d>12)return;var ch=root.children;for(var i=0;i<ch.length;i++){var el=ch[i];var tag=(el.tagName||'').toLowerCase();if((tag==='svg'||tag==='canvas')&&vis(el))svgs++;if((tag==='h1'||tag==='h2'||tag==='h3')&&headings.length<6&&vis(el)){var ht=c(el.textContent,80);if(ht)headings.push(ht)}if((el.getAttribute('role')==='alert'||(el.className&&String(el.className).indexOf('error')>=0))&&alerts.length<4&&vis(el)){var at=c(el.textContent,120);if(at)alerts.push(at)}if((tag==='button'||tag==='a'||el.getAttribute('role')==='button')&&controls.length<8&&vis(el)){var bt=c(el.textContent||el.getAttribute('aria-label'),48);if(bt)controls.push(bt)}if(el.shadowRoot){shadows++;if(texts.length<3){var stx=c(el.shadowRoot.textContent,140);if(stx)texts.push(stx)}walk(el.shadowRoot,d+1)}if(el.children&&el.children.length)walk(el,d+1)}};if(document.body)walk(document.body,0);var bodyText=document.body?c(document.body.innerText,200):'';var shadowText=texts.length?c(texts.join(' | '),140):'';var combined=[bodyText,shadowText].filter(Boolean).join(' | ').slice(0,300);parent.postMessage({type:'rho-visual-report',token:${tokenLiteral},probeId:e.data.probeId,report:{title:c(document.title,100)||undefined,state:'ok',headings:headings.length?headings:undefined,alerts:alerts.length?alerts:undefined,controls:controls.length?controls:undefined,textExcerpt:combined||undefined,svgCanvasCount:svgs||undefined,shadowRootCount:shadows||undefined}},'*')}catch(err){parent.postMessage({type:'rho-visual-report',token:${tokenLiteral},probeId:e.data.probeId,report:{state:'timeout'}},'*')}});`;
}

// Install global hooks on `window` so both Playwright `page.evaluate(extractVisualTreeInBrowser)`
// and decoupled plugin UI entries (`@rho-workspace/plugin-html`) can register/invoke iframe probes
// without coupling plugin packages to Rho's internal modules.
export function installVisualBridgeGlobals(): void {
  if (typeof window === 'undefined') return;
  const win = window as unknown as {
    __rhoProbeVisualFrame?: typeof probeVisualFrame;
    __rhoRegisterVisualFrameProbe?: typeof registerVisualFrameProbe;
  };
  win.__rhoProbeVisualFrame = probeVisualFrame;
  win.__rhoRegisterVisualFrameProbe = registerVisualFrameProbe;
}

installVisualBridgeGlobals();
