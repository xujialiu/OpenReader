// npx tsx test/manual-test/fixtures/paragraph-spacing-fixture.ts OUTPUT_DIRECTORY
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeReadingCopy } from '../../../src/core/document/reading-copy';

const directory = process.argv[2];
if (!directory) throw new Error('Supply the output directory for the EPUB.');
const title = 'The Last Ferry';
const head = `<style>
  body { font-size: 16px; line-height: 1.5; }
  p, div, blockquote { margin: 0; padding: 0; }
  p { text-indent: 1.5em; }
  #half { text-indent: 0; margin-top: 15px; }
  #full { margin-top: 30px; }
  #double { margin-top: 60px; }
  #quote { margin-bottom: 12px; }
  #reply { margin-top: 8px; }
</style>`;
const body = `<h2>The Last Ferry</h2>
<p id="first">We reached the pier just as the last ferry pulled away.</p>
<p id="zero">“Can you swim?” she asked.</p>
<p id="half">“Only if I can see the bottom.”</p>
<div id="full">She looked down into the dark water and shook her head.</div>
<p id="double">At dawn a little blue boat came for us.</p>
<blockquote><p id="quote">“Where to?”</p><p id="reply">“The far shore.”</p></blockquote>
<h3>A note on the door</h3>
<p id="break">Back tomorrow.<br/>明天见。</p>
<div class="verse"><p id="verse1">一叶小舟</p><p id="verse2">一江春水</p></div>
<ul><li><p id="item1">Two oars</p><p id="item2">A lantern</p></li></ul>
<figure><figcaption><p id="caption1">The pier</p><p id="caption2">At dusk</p></figcaption></figure>`;
mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, title + '.epub'), writeReadingCopy({
  title, id: 'urn:openreader:paragraph-spacing', language: 'en',
  contents: '<ol><li><a href="pier.xhtml">The Last Ferry</a></li></ol>',
  sections: [{ title, head, body, href: 'pier.xhtml' }],
}));
