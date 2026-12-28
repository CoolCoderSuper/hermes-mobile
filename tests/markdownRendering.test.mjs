import assert from 'node:assert/strict';
import test from 'node:test';
import { isMermaid, parseBlocks, tableColumns } from '../src/markdownText.ts';
import { diagramLabel, diagramScaleLimit, renderDiagram } from '../src/mermaid.ts';

test('tables share extra space across prose columns and keep numeric evidence compact', () => {
  const [table] = parseBlocks('| Activity | Evidence |\n| --- | ---: |\n| Child tickets created | 70 |\n| Appointments created | 7 |');
  const [activity, count] = tableColumns(table);
  assert.equal(activity.flexGrow, 1);
  assert.equal(count.flexGrow, 0);
  assert.ok(activity.width > count.width);
  assert.equal(table.rows[0][1].align, 'right');
  const [numbers] = parseBlocks('A | B\n---|---\n1|2');
  assert.ok(tableColumns(numbers).every(col => col.flexGrow === 1));
  const [wide] = parseBlocks('A | B | C | D\n---|---|---|---\none|two|three|four');
  assert.ok(tableColumns(wide).every(col => col.flexShrink === 0));
});

test('Mermaid waits for a complete, matching Markdown fence during streaming', () => {
  const diagram = '````Mermaid title\ngraph TD\n A-->B\n````';
  for (let i = 12; i < diagram.length; i++) {
    assert.equal(isMermaid(parseBlocks(diagram.slice(0, i))[0]), false);
  }
  assert.equal(isMermaid(parseBlocks(diagram + '\n\nMore text')[0]), true);
  assert.equal(isMermaid(parseBlocks('~~~mermaid\ngraph TD\nA-->B\n~~~~')[0]), true);
  assert.equal(isMermaid(parseBlocks('```mermaid-js\nA\n```')[0]), false);
  assert.equal(isMermaid(parseBlocks('```ts\nconst mermaid = true;\n```')[0]), false);
});

test('flowcharts and sequence diagrams produce native SVG in both themes', async () => {
  for (const dark of [true, false]) {
    for (const text of ['flowchart LR\nA[Start] --> B[Done]', 'sequenceDiagram\nUser->>App: Done']) {
      const result = await renderDiagram(text, dark, 320, 'test');
      assert.ok(result.width > 0 && result.height > 0);
      assert.match(result.svg, /<text[^>]*>Done<\/text>/);
      assert.doesNotMatch(result.svg, /var\(--|<foreignObject|<script|<image/i);
    }
  }
  assert.equal(diagramLabel('A &amp; B &lt;foo&gt; &amp;lt;'), 'A & B <foo> &lt;');
});

test('invalid or excessive Mermaid can fall back to source and external links stay inactive', async () => {
  await assert.rejects(renderDiagram('graph TD\nA[', false, 320, 'test'));
  await assert.rejects(renderDiagram('graph TD\n' + 'A'.repeat(16001), false, 320, 'test'));
  const result = await renderDiagram('graph TD\nA-->B\nclick B "https://example.com"', true, 320, 'test');
  assert.doesNotMatch(result.svg, /example\.com|href=/);
});

test('large diagrams and zoom stay within the Android bitmap budget on dense screens', () => {
  assert.equal(diagramScaleLimit(300, 200, 3, false), 1);
  for (const [width, height] of [[8000, 150], [300, 7000], [2800, 2400]]) {
    for (const expanded of [false, true]) {
      const scale = diagramScaleLimit(width, height, 4, expanded);
      assert.ok(scale > 0 && Math.max(width, height) * scale * 4 <= 8000);
      assert.ok(Math.round(width * height * (4 * scale) ** 2) <= (expanded ? 6_000_000 : 2_000_000));
    }
  }
});
