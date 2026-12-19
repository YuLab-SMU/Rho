import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inlineMarkdown, markdownBlocks } from '../dist/agent-markdown.js';
import { answerFile, answerBlocks, answerSections } from '../dist/studio-answer.js';
import { studioMessages } from '../dist/studio-chapters.js';

test('the answer is only the last spoken step of a completed turn', () => {
  const text = { kind: 'text', text: 'One', at: '2026-05-01T01:00:00Z' };
  const messages = (state, steps) => studioMessages([{ turn: { state, text: '', id: 'test', steps }, agent: 'Agent', conversationId: 'id' }]);
  assert.equal(messages('completed', [text, { ...text, text: 'Two' }]).filter(m => m.answer).at(0)?.text, 'Two');
  for (const state of ['running', 'failed', 'cancelled']) assert.equal(messages(state, [text]).some(m => m.answer), false);
  assert.equal(messages('completed', [text, { kind: 'tool' }]).some(m => m.answer), false);
});

test('illustrations, prose, list and grouped output references preserve source order', () => {
  const blocks = answerBlocks(markdownBlocks('**Checked**\n\n## Figure\n\n![Plot](plot.png)\n\n[PNG](plot.png)\n\n## Readout\n\nText\n\n## Limits\n\n- one\n- two\n\n## Files\n\n:codex-file-citation{path="/project/report.pdf" purpose="output"}\n\n[Results](items.tsv) · [Code](run.py)'));
  const { lead, figure, body, rest } = answerSections(blocks);
  assert.deepEqual([lead.length, figure.length, body.length, rest.length], [1, 3, 4, 2]);
  assert.equal(figure[1].children[0].image, true);
  assert.deepEqual(rest[1].children.map(n => n.path), ['/project/report.pdf', 'items.tsv', 'run.py']);
  assert.equal(inlineMarkdown('![remote](https://example.org/t.png)')[0].type, 'link');
  assert.equal(answerSections(markdownBlocks('Ordinary paragraph.')), undefined);
});

test('answer attachments use only retained project versions at or before the message', () => {
  const project = { root: '/project' };
  const file = { path: 'folder/read me.md', versions: [{ at: 3 }, { at: 7 }] };
  const resolve = (target, at = 6) => answerFile(target, project, [file], at);
  assert.equal(resolve('/project/folder/read%20me.md').version.at, 3);
  assert.equal(resolve('folder/read me.md', 7).version.at, 7);
  assert.equal(resolve('folder/read me.md', 2).version, undefined);
  for (const target of ['.rho/data', '/project/.git/config', '//host/report', '../outside', '%2e%2e/foo', '/project2/item', 'file:///tmp/item', 'javascript:bad', 'a%ZZ'])
    assert.equal(resolve(target), undefined, target);
});
