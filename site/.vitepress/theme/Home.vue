<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { withBase } from 'vitepress';

// The registry's version when pages-site.mjs built the site; empty in a build without it. Once
// the page is open it shows the version npm serves now, so a new release needs no new
// deployment; the built one stays when the registry cannot be read.
declare const __RHO_NPM_VERSION__: string;
const version = ref(__RHO_NPM_VERSION__);
onMounted(async () => {
  try {
    const response = await fetch('https://registry.npmjs.org/@rho-workspace/rho/latest', { signal: AbortSignal.timeout?.(8000) });
    const latest = response.ok ? (await response.json())?.version : null;
    if (typeof latest === 'string' && /^\d+\.\d+\.\d+$/.test(latest)) version.value = latest;
  } catch { /* the built version stays */ }
});

const install = `npm install -g @rho-workspace/rho
rho`;

const copied = ref(false);
async function copyInstall() {
  try {
    await navigator.clipboard.writeText(install);
    copied.value = true;
    window.setTimeout(() => (copied.value = false), 1600);
  } catch {
    copied.value = false;
  }
}

const shot = (name: string) => withBase(`/shots/${name}`);

const claims = [
  {
    title: 'The same files',
    body: 'Edit a script in Studio or with your own tools. If the file on disk changes while you have unsaved edits, Rho checks for a conflict before saving.',
  },
  {
    title: 'The same runs',
    body: 'Inspect a shared Notebook cell, its output and any error. After a disconnect, check the original request to see what finished and what remains unknown.',
  },
  {
    title: 'A record of what happened',
    body: 'Trace a finding to a saved table or figure. People and Agents can follow the same links and leave an open question for the next session.',
  },
];

const verified = [
  {
    label: 'Checked',
    tone: 'ok',
    items: [
      'The release workflow checks the tested package and its installation records before npm publication.',
      'Full installation checks cover macOS arm64, Linux x64 and arm64, and Windows x64.',
      'The example project ships with the application and is copied once into your projects folder.',
    ],
  },
  {
    label: 'Limited',
    tone: 'warn',
    items: [
      'A session can change a file outside Rho without the change appearing in Overview.',
      'A value can agree with a table even when the analysis used the wrong rows.',
      'Local Mac and Windows desktop previews have separate installation checks.',
    ],
  },
  {
    label: 'Not established',
    tone: 'stop',
    items: [
      'Use by an independent researcher is unobserved. No usability claim is made.',
      'Scientific novelty and human benefit are not established by the existing checks.',
      'Official signed desktop distribution remains open.',
    ],
  },
];
</script>

<template>
  <main class="rho-home">
    <section class="hero">
      <p class="eyebrow">Rho workspace<template v-if="version"> · {{ version }}</template></p>
      <h1><span>Pick up a project </span><span>where you left it.</span></h1>
      <p class="lede">
        You and your Agent can follow a question back to the code, data and results,
        change the work and leave a note for whoever continues next.
        Rho runs locally. Your Agent keeps its own tools and permissions.
      </p>
      <div class="cta">
        <a class="btn primary" :href="withBase('/start/')">Install Rho</a>
        <a class="btn ghost" :href="withBase('/reference/guide')">Read the documentation</a>
        <a class="btn ghost" :href="withBase('/reference/deepseek-harness')">DeepSeek Harness plugin</a>
      </div>
      <div class="repro">
        <pre><code>{{ install }}</code></pre>
        <button type="button" class="copy" @click="copyInstall">
          {{ copied ? 'Copied' : 'Copy' }}
        </button>
      </div>
    </section>

    <figure class="frame hero-frame">
      <img
        :src="shot('studio.png')"
        width="1440"
        height="900"
        alt="Rho Studio showing the City bike-share demand project: project notes, the Agent's command list, its answer, and a reply box."
      />
      <figcaption>
        <span class="tag">Studio</span> A real run on the bundled City bike-share demand project. The
        Agent's commands, one failure among them, its answer, and the notes left for the next
        question.
      </figcaption>
    </figure>

    <section class="claims">
      <article v-for="claim in claims" :key="claim.title" class="claim">
        <h2>{{ claim.title }}</h2>
        <p>{{ claim.body }}</p>
      </article>
    </section>

    <section class="feature">
      <div class="feature-text">
        <p class="kicker">Overview</p>
        <h2>Check a result against its sources</h2>
        <p>
          Open the version of a table or figure linked to an answer. Compare it with the
          current file, inspect the method and leave a question on the part that changed.
        </p>
        <p class="asides">
          <a :href="withBase('/reference/frontend')">Browser application</a>
          <a :href="withBase('/concepts/collaboration')">Conditional compositions</a>
        </p>
      </div>
      <figure class="frame side">
        <img
          :src="shot('overview.png')"
          width="1440"
          height="900"
          loading="lazy"
          alt="Rho Overview of an answer: the question, Results, Method, the command that ran, the report, and a decision prompt under it."
        />
        <figcaption>
          <span class="tag">Overview</span> Question, results, method, run and report in one place.
        </figcaption>
      </figure>
    </section>

    <section class="feature reverse">
      <div class="feature-text">
        <p class="kicker">Work Graph</p>
        <h2>Find the work behind a decision</h2>
        <p>
          Follow links between files, runs and findings. Use the timeline to check which
          steps failed or were refused before a later attempt succeeded.
        </p>
        <p class="asides">
          <a :href="withBase('/reference/frontend#work-graph')">Explore the graph</a>
          <a :href="withBase('/concepts/agent-activity')">Agent activity</a>
        </p>
      </div>
      <figure class="frame side">
        <img
          :src="shot('graph.png')"
          width="1440"
          height="900"
          loading="lazy"
          alt="Rho Graph: cards for questions, findings, choices and results linked by edges, above a timeline of 267 actions with failed or refused actions counted separately."
        />
        <figcaption>
          <span class="tag">Earlier Graph view</span> 267 actions over 8 messages, including
          refused and failed actions.
        </figcaption>
      </figure>
    </section>

    <section class="feature">
      <div class="feature-text">
        <p class="kicker">Studio</p>
        <h2>Keep code and results side by side</h2>
        <p>
          Arrange code, tables, figures and conversations in tabs and splits.
          You can close a view while a task keeps running.
        </p>
        <p class="asides">
          <a :href="withBase('/concepts/architecture')">Architecture</a>
          <a :href="withBase('/reference/plugin-authoring')">Author a view</a>
        </p>
      </div>
      <figure class="frame side">
        <img
          :src="shot('code.png')"
          width="1440"
          height="900"
          loading="lazy"
          alt="Rho Code showing the bike-share analysis script and its project files inside the same workspace."
        />
        <figcaption>
          <span class="tag">Code</span> The analysis script and its project files in one place,
          ready for the next question.
        </figcaption>
      </figure>
    </section>

    <section class="evidence">
      <div class="evidence-inner">
        <header>
          <p class="kicker">What is actually established</p>
          <h2>Claims come with the evidence beside them</h2>
          <p class="lede small">
            Rho is a research project, and its documentation records failures and open questions
            with the same weight as passes. Current work varies by area, so the
            <a :href="withBase('/reference/status')">Status page</a> is the single summary.
          </p>
        </header>
        <div class="evidence-grid">
          <article
            v-for="group in verified"
            :key="group.label"
            :class="['evidence-card', group.tone]"
          >
            <h3>{{ group.label }}</h3>
            <ul>
              <li v-for="item in group.items" :key="item">{{ item }}</li>
            </ul>
          </article>
        </div>
      </div>
    </section>

    <section class="ownership">
      <p class="kicker">Source and research</p>
      <h2>Where to find the code and evidence</h2>
      <div class="repo-grid">
        <a class="repo" href="https://github.com/YuLab-SMU/Rho">
          <strong>Rho</strong>
          <span>Application assembly, windows, layout and the shared interaction. This site.</span>
        </a>
        <a class="repo" href="https://github.com/YuLab-SMU/Rho-core">
          <strong>Rho-core</strong>
          <span>Optional managed execution, retained execution facts, the resident Host.</span>
        </a>
        <a class="repo" href="https://github.com/YuLab-SMU/Rho-plugins">
          <strong>Rho-plugins</strong>
          <span>Documents, files, tables, charts, media, kernel, skills and the Agent adapter.</span>
        </a>
        <a class="repo" href="https://github.com/YuLab-SMU/Rho-paper">
          <strong>Rho-paper</strong>
          <span>The research proposal, its claims and the related work it relies on.</span>
        </a>
      </div>
    </section>

    <section class="start-block">
      <div>
        <p class="kicker">Start</p>
        <h2>Open the example with Node.js and npm</h2>
        <p>
          Use Node 22.22.3+ on 22.x, 24.15.0+ on 24.x, or 26.x. Run <code>rho</code>
          after installing to try the bundled example. Add R, Python or an Agent client
          when your work needs one.
        </p>
        <p class="asides">
          <a :href="withBase('/start/')">Installation and first project</a>
          <a :href="withBase('/reference/headless')">HTTP, SSE and budgets</a>
        </p>
      </div>
      <div class="panel">
        <p class="panel-label">Published to npm</p>
        <p class="version">@rho-workspace/rho {{ version }}</p>
      </div>
    </section>
  </main>
</template>
