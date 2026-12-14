import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activitySummary, briefOf, commandEnd, conversationBlocks, currentPlanEntry, displayCommand, durationText, inProject, several, shortPath, stepDuration, toolActivity } from '../dist/conversation-presentation.js';

const step = (value) => ({ kind: 'tool', at: '2026-10-27T10:00:00.000Z', outcome: 'returned', ...value });
const turn = (steps, extra = {}) => ({ id: 't1', by: 'person', text: 'Analyse the table', sentAt: '2026-10-27T10:00:00.000Z', state: 'completed', steps, omitted: 0, problem: null, ...extra });

test('a tool step keeps its meaning: verb, identifying input and observed location', () => {
  const bash = toolActivity(step({ tool: 'Bash', title: 'Run the analysis', toolKind: 'execute', detail: 'Rscript analysis.R --input data.csv' }), null, '/tmp/project');
  assert.equal(bash.action, 'execute'); assert.equal(bash.verb, 'Ran');
  assert.equal(bash.target, 'Rscript analysis.R --input data.csv'); assert.equal(bash.targetKind, 'command');
  assert.equal(bash.title, 'Run the analysis');
  assert.equal(toolActivity(step({ tool: 'Bash', title: 'ls -la', detail: 'ls -la' }), null).title, null);
  const read = toolActivity(step({ tool: 'Read', toolKind: 'read', title: 'Read the shared notes' }), '/tmp/project/project-notes.md', '/tmp/project');
  assert.equal(read.verb, 'Read'); assert.equal(read.target, 'project-notes.md'); assert.equal(read.targetKind, 'path');
  assert.equal(read.location, '/tmp/project/project-notes.md');
  const project = toolActivity(step({ tool: 'mcp__rho__rho_call', operation: 'data.page' }), null);
  assert.equal(project.verb, 'Called'); assert.equal(project.target, 'data.page'); assert.equal(project.targetKind, 'operation');
  const tools = toolActivity(step({ tool: 'ToolSearch', detail: 'send email' }), null);
  assert.equal(tools.verb, 'Found'); assert.equal(tools.target, 'send email'); assert.equal(tools.targetKind, 'query');
});

test('a run of actions reads as what happened, and the final words stay in the open', () => {
  const steps = [
    { kind: 'text', at: 'a', text: 'Reading the table. ' },
    step({ id: 'r1', tool: 'Read', toolKind: 'read', detail: '/tmp/p/data.csv' }),
    step({ id: 'b1', tool: 'Bash', toolKind: 'execute', detail: 'Rscript analysis.R' }),
    step({ id: 'b2', tool: 'Bash', toolKind: 'execute', detail: 'Rscript plot.R' }),
    { kind: 'text', at: 'b', text: 'The model is fitted.' }
  ];
  const blocks = conversationBlocks(turn(steps), null, '/tmp/p');
  assert.deepEqual(blocks.map(block => block.kind), ['text', 'activity', 'text']);
  assert.equal(blocks[1].summary, 'Read 1 file · Ran 2 commands');
  assert.equal(blocks[1].activities[0].target, 'data.csv');
  const streaming = conversationBlocks(turn([{ kind: 'text', at: 'a', text: 'Working' }], { state: 'running' }), null, '/tmp/p');
  assert.equal(streaming[0].streaming, true);
  const finished = conversationBlocks(turn([{ kind: 'text', at: 'a', text: 'Done' }]), null, '/tmp/p');
  assert.equal(finished[0].streaming, false);
  // The same ACP message identity can surround a tool call; keys stay unique.
  const repeated = conversationBlocks(turn([{ kind: 'text', id: 'answer', at: 'a', text: 'before' }, step({ id: 'b1', tool: 'Bash' }), { kind: 'text', id: 'answer', at: 'b', text: 'after' }]));
  assert.equal(new Set(repeated.map(block => block.key)).size, repeated.length);
});

test('a running action run stays open and a failed message is not repeated as a step', () => {
  const steps = [step({ id: 'b1', tool: 'Bash' }), step({ id: 'b2', tool: 'Bash', outcome: 'requested' }), { kind: 'error', at: 'c', text: 'Not answered.' }];
  const blocks = conversationBlocks(turn(steps, { state: 'failed', result: { message: 'Not answered.' }, problem: null }), null);
  assert.deepEqual(blocks.map(block => block.kind), ['activity']);
  assert.equal(blocks[0].running, false);
  assert.match(blocks[0].summary, /with unknown outcome/);
  const running = conversationBlocks(turn([step({ id: 'b1', tool: 'Bash', outcome: 'requested' })], { state: 'running' }), null);
  assert.equal(running[0].kind, 'activity'); assert.equal(running[0].running, true);
});

test('the plan line follows the entry in progress, then the next pending one', () => {
  const observation = { plan: { entries: [
    { content: 'Inspect', status: 'completed', priority: 'high' },
    { content: 'Fit the model', status: 'in_progress', priority: 'medium' },
    { content: 'Check the figure', status: 'pending', priority: 'medium' }] } };
  assert.equal(currentPlanEntry(observation).content, 'Fit the model');
  assert.equal(currentPlanEntry({ plan: { entries: [observation.plan.entries[0], observation.plan.entries[2]] } }).content, 'Check the figure');
  assert.equal(currentPlanEntry(null), null);
});

test('paths inside the project are named relative to it; other files keep their last two segments', () => {
  assert.equal(shortPath('/tmp/work/project/data/air.csv', '/tmp/work/project'), 'data/air.csv');
  assert.equal(shortPath('/tmp/work/project', '/tmp/work/project'), 'project');
  assert.equal(shortPath('/opt/shared/reference/genome.fa', '/tmp/work/project'), '…/reference/genome.fa');
  assert.equal(activitySummary([toolActivity(step({ tool: 'Task' }), null)]), 'Used 1 Agent tool');
});

test('a file the Agent touched several times is counted once; commands count each time', () => {
  const edits = [1, 2, 3].map(i => toolActivity(step({ id: 'e' + i, tool: 'Edit', detail: '/tmp/p/analysis.R' }), null, '/tmp/p'));
  const runs = [1, 2].map(i => toolActivity(step({ id: 'r' + i, tool: 'Bash', detail: 'Rscript analysis.R' }), null, '/tmp/p'));
  const read = toolActivity(step({ id: 'x', tool: 'Read', detail: '/tmp/p/out/a.png' }), null, '/tmp/p');
  assert.equal(activitySummary([...edits, ...runs, read, toolActivity(step({ id: 'y', tool: 'Read', detail: '/tmp/p/out/b.png' }), null, '/tmp/p')]), 'Edited 1 file · Ran 2 commands · Read 2 files');
});

test('a command is named without the output wrapper a setup adds, and says how it ended and how long it ran', () => {
  assert.equal(displayCommand('rtk python3 analysis.py'), 'python3 analysis.py');
  assert.equal(displayCommand('cd ozone-report && rtk ls . && rtk proxy git status; rtk  Rscript model.R'), 'cd ozone-report && ls . && git status; Rscript model.R');
  assert.equal(displayCommand('python3 rtk.py'), 'python3 rtk.py');
  assert.equal(displayCommand('rtk'), 'rtk');
  const step = { kind: 'tool', id: 's', tool: 'Bash', toolKind: 'execute', detail: 'rtk Rscript model.R', startedAt: '2026-10-29T08:00:00.000Z', at: '2026-10-29T08:00:02.400Z', outcome: 'rejected', exitCode: 1, output: { text: 'Execution halted', lines: 1, bytes: 16, cut: false } };
  const activity = toolActivity(step, null, '/p');
  assert.equal(activity.target, 'Rscript model.R'); assert.equal(activity.step.detail, 'rtk Rscript model.R', 'the details keep what actually ran');
  assert.equal(activity.outcome, 'failed', 'a command that ran and exited 1 failed; it was not refused');
  const refused = toolActivity({ ...step, exitCode: undefined, output: undefined }, null, '/p');
  assert.equal(refused.outcome, 'rejected');
  assert.equal(toolActivity({ ...step, outcome: 'returned', exitCode: 2 }, null, '/p').outcome, 'failed');
  assert.equal(activitySummary([activity, refused]), 'Ran 2 commands · 1 failed · 1 refused');
  assert.equal(stepDuration(step), 2400); assert.equal(durationText(2400), '2.4 s'); assert.equal(durationText(95_000), '1 min 35 s'); assert.equal(durationText(40), '0.1 s');
  assert.equal(commandEnd(step), 'Exit 1');
  assert.equal(commandEnd({ ...step, outcome: 'returned', exitCode: 0 }), 'Exit 0');
  assert.equal(commandEnd({ ...step, exitCode: undefined, output: undefined }), 'Refused');
  assert.equal(commandEnd({ ...step, exitCode: undefined }), 'Failed');
  // A call Claude Code would not start (its input could not be parsed) did not run: refused, not failed.
  const unparsed = { ...step, detail: undefined, title: 'Terminal', exitCode: undefined, output: { text: '<tool_use_error>InputValidationError: Bash was called with input that could not be parsed as JSON.</tool_use_error>', lines: 1, bytes: 99, cut: false } };
  assert.equal(toolActivity(unparsed, null, '/p').outcome, 'rejected');
  assert.equal(commandEnd(unparsed), 'Refused');
  assert.equal(stepDuration({ ...step, outcome: 'requested' }), null, 'a running step has no duration yet');
  assert.equal(stepDuration({ ...step, startedAt: undefined }), null);
});

test('a command without the Agent\'s words is named by what each part runs, and read inside its project', () => {
  // Commands as Claude Code ran them in real runs.
  assert.equal(briefOf('grep -n "p_full\\|p = <" analysis.py && python3 analysis.py > /tmp/run4.log 2>&1 && grep -n "p < 0.001" analysis.py | head'), 'grep → python3 analysis.py → grep → head');
  assert.equal(briefOf("which R Rscript && Rscript -e 'cat(R.version.string, \"\\n\"); cat(\"pkgs:\\n\")' 2>&1 | head -30"), 'which → Rscript -e → head');
  assert.equal(briefOf('python3 -c "import sys; print(sys.version)"'), 'python3 -c');
  assert.equal(briefOf("cd data && python3 - <<'PY'\nprint(1)\nPY"), 'python3 inline script');
  assert.equal(briefOf('cat a.csv && echo "---" && cat b.csv'), 'cat');
  assert.equal(several('python3 analysis.py'), false);
  assert.equal(several('ls -la data; head -5 data/a.csv'), true);
  // The project folder reads as ".", under either name macOS gives a temporary folder.
  assert.equal(inProject('ls -la /private/tmp/p/swarm/data && cat /tmp/p/swarm/notes.md', '/private/tmp/p/swarm'), 'ls -la data && cat notes.md');
  assert.equal(inProject('cd /tmp/p/swarm && python3 analysis.py', '/private/tmp/p/swarm'), 'python3 analysis.py');
  assert.equal(inProject('ls -la /tmp/p/swarm', '/tmp/p/swarm'), 'ls -la .');
});

test('skill invocations via Skill tool, SKILL.md reads, and rho skills get surface explicitly in activitySummary', () => {
  const claudeSkill = toolActivity(step({ id: 'sk1', tool: 'Skill', detail: 'xinye-plot' }), null, '/tmp/p');
  assert.equal(claudeSkill.action, 'skill');
  assert.equal(claudeSkill.verb, 'Used skill');
  assert.equal(claudeSkill.target, 'xinye-plot');

  const codexRead = toolActivity(step({ id: 'sk2', tool: 'Read', toolKind: 'read', detail: '/Users/alice/.codex/skills/get-paper/SKILL.md' }), null, '/tmp/p');
  assert.equal(codexRead.action, 'skill');
  assert.equal(codexRead.skillName, 'get-paper');

  const cliGet = toolActivity(step({ id: 'sk3', tool: 'Bash', toolKind: 'execute', detail: 'rho skills get rho.work-graph' }), null, '/tmp/p');
  assert.equal(cliGet.action, 'skill');
  assert.equal(cliGet.skillName, 'rho.work-graph');

  assert.equal(activitySummary([claudeSkill, codexRead]), 'Used skills xinye-plot, get-paper');
  assert.equal(activitySummary([codexRead, toolActivity(step({ id: 'b1', tool: 'Bash', detail: 'python3 run.py' }), null, '/tmp/p')]), 'Used skill get-paper · Ran 1 command');
});
