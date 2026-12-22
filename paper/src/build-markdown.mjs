// Writes docs/FLOORGUARD-V1.md, the paper as it is read on GitHub, from content.mjs, and its pictures
// into docs/img. With --check it writes nothing and fails if the file is not what content.mjs says.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BLOCKS, META, PARTS, L } from './content.mjs';
import { FIGURES } from './figures.mjs';
import { snap } from './render.mjs';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const DOC = resolve(ROOT, '../docs/FLOORGUARD-V1.md');
const IMG = resolve(ROOT, '../docs/img');
const check = process.argv.includes('--check');

// Links into the repository become relative ones, and a dollar sign must not start a formula on GitHub.
const md = (s) =>
  s
    .replaceAll('https://github.com/Goldcote/FloorGuard/blob/main/docs/', '')
    .replaceAll('https://github.com/Goldcote/FloorGuard/blob/main/', '../')
    .split(/(`[^`]*`)/)
    .map((part) => (part.startsWith('`') ? part : part.replaceAll('$', '\\$')))
    .join('');
const cell = (s) => md(s).replaceAll('|', '\\|');
const sentence = (s) => (/[.?!]$/.test(s) ? s : `${s}.`);
const slug = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
const picture = (name, alt) => `![${md(alt)}](img/${name}.webp)`;
const ALERT = { note: 'NOTE', warn: 'WARNING', status: 'IMPORTANT' };

function body() {
  const out = [];
  let fig = 0;
  for (const b of BLOCKS) {
    if (b.t === 'part') out.push('---', `**Part ${PARTS[b.part].n}: ${PARTS[b.part].title}.** *${PARTS[b.part].line}*`);
    else if (b.t === 'h1') out.push(`## ${b.n}. ${b.title}`, ...(b.sub ? [`*${md(b.sub)}*`] : []));
    else if (b.t === 'h2') out.push(`### ${b.title}`);
    else if (b.t === 'lead' || b.t === 'p') out.push(md(b.md));
    else if (b.t === 'ul') out.push(b.items.map((i) => `- ${md(i)}`).join('\n'));
    else if (b.t === 'ol') out.push(b.items.map((i, k) => `${k + 1}. ${md(i)}`).join('\n'));
    else if (b.t === 'quote') out.push(`> **${md(b.md)}**`);
    else if (b.t === 'stats') out.push(table(['In numbers', ''], b.items.map(([n, s]) => [`**${cell(n)}**`, cell(s)])));
    else if (b.t === 'formula') out.push('```text\n' + b.lines.join('\n') + '\n```');
    else if (b.t === 'cards') out.push(b.items.map(([t, s], k) => `${b.numbered ? `${k + 1}.` : '-'} **${md(sentence(t))}** ${md(s)}`).join('\n'));
    else if (b.t === 'table') out.push(table(b.head.map(cell), b.rows.map((r) => r.map(cell))));
    else if (b.t === 'fig') out.push(picture(`fig-${b.id}`, b.alt), `*Figure ${++fig}. ${md(b.caption)}*`);
    else if (b.t === 'shot') out.push(picture(b.img, 'Screenshot of the web app'), `*${md(b.caption)} Demo mode: simulated data, play money.*`);
    else if (b.t === 'callout') out.push(`> [!${ALERT[b.kind]}]\n> **${md(sentence(b.title))}** ${md(b.md)}`);
    else if (b.t === 'sources') out.push('**Sources**', b.items.map(([t, u], k) => `${k + 1}. [${md(t)}](${u})`).join('\n'));
    else if (b.t === 'glossary') out.push(b.items.map(([t, d]) => `- **${t}**: ${md(d)}`).join('\n'));
    else throw new Error(`unknown block ${b.t}`);
  }
  return out;
}

const text =
  [
    '<!-- Built from paper/src/content.mjs with `npm run markdown` in paper/. Change it there, not here. -->',
    `# ${META.title}: ${META.headline.join(' ')}`,
    `**${META.subtitle}.**`,
    `*${META.kicker}. ${md(META.intro)}*`,
    `> [!IMPORTANT]\n> **Status, stated first.**\n>\n${META.status.map((s) => `> - ${md(s)}`).join('\n')}`,
    `The same text, designed, as [PDF and Word](${L.repo}/releases/latest).`,
    '## Contents',
    BLOCKS.filter((b) => b.t === 'h1')
      .map((b) => `${b.n}. [${b.title}](#${slug(`${b.n}. ${b.title}`)})`)
      .join('\n'),
    ...body(),
  ].join('\n\n') + '\n';

if (/—/.test(text)) throw new Error('an em dash in the text');

if (check) {
  if (!existsSync(DOC) || readFileSync(DOC, 'utf8') !== text) {
    console.error('docs/FLOORGUARD-V1.md is not what paper/src/content.mjs says: run `npm run markdown` in paper/');
    process.exit(1);
  }
  console.log('docs/FLOORGUARD-V1.md is up to date');
} else {
  const build = join(ROOT, 'build', 'markdown');
  mkdirSync(build, { recursive: true });
  mkdirSync(IMG, { recursive: true });
  const webp = (png, name, quality) => execFileSync('cwebp', ['-quiet', '-q', String(quality), '-m', '6', '-resize', '1600', '0', png, '-o', join(IMG, `${name}.webp`)]);
  for (const b of BLOCKS) {
    if (b.t === 'fig') {
      const svg = FIGURES[b.id]();
      const [, w, h] = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
      const png = join(build, `fig-${b.id}.png`);
      snap(svg, +w, +h, png, { scale: 2, bg: 'transparent' });
      webp(png, `fig-${b.id}`, 88);
    } else if (b.t === 'shot') webp(join(ROOT, 'src/img', `${b.img}.png`), b.img, 84);
  }
  writeFileSync(DOC, text);
  console.log(`${DOC}: ${text.length} characters`);
}
