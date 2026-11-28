import {
  knowledgeHash,
  type KnowledgeChunk,
  type PublishedKnowledgeArticle,
} from './knowledge.types.js';

export const chunkerVersion = 'markdown-sections-v1';

export function estimateKnowledgeTokens(text: string) {
  // UTF-8 gives Arabic and other multibyte scripts more room than a character count.
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 4);
}

interface Section {
  readonly headings: string[];
  readonly blocks: string[];
}

const meaningful = /[\p{L}\p{N}\p{S}]/u;
const fenceStart = /^ {0,3}(`{3,}|~{3,})/u;
const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/u;
const setext = /^ {0,3}(=+|-+)[ \t]*$/u;

function markdownSections(markdown: string) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const headings: { depth: number; title: string }[] = [];
  const sections: Section[] = [];
  let blocks: string[] = [];
  let pending: string[] = [];
  let fence: string | undefined;
  const flushBlock = () => {
    const body = pending.join('\n').trim();
    if (
      meaningful.test(
        body.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*[-*_]{3,}\s*$/gm, ''),
      )
    )
      blocks.push(body);
    pending = [];
  };
  const flushSection = () => {
    flushBlock();
    if (blocks.length)
      sections.push({ headings: headings.map(({ title }) => title), blocks });
    blocks = [];
  };
  for (const [index, line] of lines.entries()) {
    const marker = fenceStart.exec(line)?.[1];
    if (fence) {
      pending.push(line);
      if (marker?.startsWith(fence) && line.trim() === marker) {
        fence = undefined;
        flushBlock();
      }
      continue;
    }
    if (marker) {
      flushBlock();
      fence = marker;
      pending.push(line);
      continue;
    }
    const match = heading.exec(line);
    const underline = setext.exec(line)?.[1];
    const isSetext =
      !match &&
      !!underline &&
      pending.length === 1 &&
      !/^\s*(?:[-*+]>?\s|\d+[.)]\s|[|>])/u.test(lines[index - 1] ?? '');
    if (match?.[1] || isSetext) {
      const title = (
        match?.[2]?.replace(/[ \t]+#+[ \t]*$/u, '') ??
        pending.pop() ??
        ''
      ).trim();
      const depth = match?.[1]?.length ?? (underline?.startsWith('=') ? 1 : 2);
      flushSection();
      while ((headings.at(-1)?.depth ?? 0) >= depth) headings.pop();
      if (title) headings.push({ depth, title });
      continue;
    }
    if (line.trim()) pending.push(line);
    else flushBlock();
  }
  flushSection();
  return sections;
}

function prefixByBytes(text: string, byteLimit: number) {
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    bytes += Buffer.byteLength(character);
    if (bytes > byteLimit) break;
    end += character.length;
  }
  return text.slice(0, end);
}

function splitText(text: string, byteLimit: number) {
  const pieces: string[] = [];
  let rest = text;
  while (Buffer.byteLength(rest) > byteLimit) {
    const prefix = prefixByBytes(rest, byteLimit);
    const floor = prefix.length * 0.5;
    const line = prefix.lastIndexOf('\n');
    const sentence =
      [...prefix.matchAll(/[.!?؟؛](?=\s)/gu)].at(-1)?.index ?? -1;
    const space = [...prefix.matchAll(/\s/gu)].at(-1)?.index ?? -1;
    let split = prefix.length;
    if (line >= floor) split = line + 1;
    else if (sentence >= floor) split = sentence + 1;
    else if (space >= floor) split = space + 1;
    pieces.push(rest.slice(0, split).trim());
    rest = rest.slice(split).trimStart();
  }
  if (rest.trim()) pieces.push(rest.trim());
  return pieces;
}

function splitBlock(block: string, byteLimit: number) {
  if (Buffer.byteLength(block) <= byteLimit) return [block];
  const [first, divider, ...rows] = block.split('\n');
  const header = `${first}\n${divider}`;
  const table =
    first?.includes('|') &&
    divider?.includes('|') &&
    /^\s*\|?\s*:?-{3,}/u.test(divider);
  const headerBytes = Buffer.byteLength(header) + 1;
  if (
    !table ||
    headerBytes > byteLimit / 2 ||
    rows.some((row) => Buffer.byteLength(row) > byteLimit - headerBytes)
  )
    return splitText(block, byteLimit);

  const pieces: string[] = [];
  let current = header;
  for (const row of rows) {
    if (Buffer.byteLength(`${current}\n${row}`) > byteLimit) {
      pieces.push(current);
      current = header;
    }
    current += `\n${row}`;
  }
  pieces.push(current);
  return pieces;
}

export function chunkPublishedArticle(article: PublishedKnowledgeArticle) {
  const chunks: KnowledgeChunk[] = [];
  for (const section of markdownSections(article.markdown)) {
    const context = prefixByBytes(
      [article.title.trim(), section.headings.join(' > ')]
        .filter(Boolean)
        .join('\n'),
      480,
    );
    const bodyBudget = 4 * (420 - estimateKnowledgeTokens(context) - 1);
    let body = '';
    let lastPiece = '';
    const emit = () => {
      if (!meaningful.test(body)) return;
      const embeddingInput = `${context}\n\n${body}`;
      chunks.push({
        ordinal: chunks.length,
        headingPath: section.headings,
        body,
        contentHash: knowledgeHash(body),
        embeddingInput,
        inputHash: knowledgeHash(embeddingInput),
      });
    };
    for (const block of section.blocks) {
      for (const piece of splitBlock(block, bodyBudget)) {
        if (body && Buffer.byteLength(`${body}\n\n${piece}`) > bodyBudget) {
          emit();
          const overlap =
            !lastPiece.includes('\n') &&
            !/^\s*(?:[-*+]\s|\d+[.)]\s|[|>`~])/u.test(lastPiece) &&
            estimateKnowledgeTokens(lastPiece) <= 55 &&
            Buffer.byteLength(`${lastPiece}\n\n${piece}`) <= bodyBudget;
          body = overlap ? lastPiece : '';
        }
        body = body ? `${body}\n\n${piece}` : piece;
        lastPiece = piece;
      }
    }
    emit();
  }
  return chunks;
}
