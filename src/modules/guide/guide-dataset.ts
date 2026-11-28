import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep, win32 } from 'node:path';
import { guideVisibleText } from './guide-markdown.js';
import { GuideDatasetError } from './guide-import.types.js';
import type {
  GuideRevisionInput,
  GuideSectionInput,
  LoadedGuideDataset,
} from './guide-import.types.js';

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const integerMaximum = 2_147_483_647;

function fail(at: string, message: string): never {
  throw new GuideDatasetError(at, message);
}

function object(value: unknown, at: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    fail(at, 'expected an object');
  return value as Record<string, unknown>;
}

function fields(value: Record<string, unknown>, allowed: string[], at: string) {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    fail(at, 'contains an unsupported field; check manifest schemaVersion 1');
}

function text(value: unknown, at: string): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    /\0|[\uD800-\uDFFF]/u.test(value)
  )
    fail(
      at,
      'expected nonempty Unicode text without NUL or unpaired surrogates',
    );
  return value;
}

function identifier(value: unknown, at: string): string {
  if (typeof value !== 'string' || !uuidPattern.test(value))
    fail(at, 'expected a hyphenated UUID');
  return value.toLowerCase();
}

function slug(value: unknown, at: string): string {
  const result = text(value, at);
  if (!slugPattern.test(result))
    fail(at, 'expected a lowercase hyphenated slug');
  return result;
}

function integer(value: unknown, at: string, minimum: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < minimum ||
    value > integerMaximum
  )
    fail(at, `expected an integer between ${minimum} and ${integerMaximum}`);
  return value;
}

function list(value: unknown, at: string): unknown[] {
  if (!Array.isArray(value)) fail(at, 'expected an array');
  return value as unknown[];
}

function unique(values: string[], at: string) {
  if (new Set(values).size !== values.length)
    fail(at, 'duplicate identity after normalization');
}

function date(value: unknown, at: string): string {
  const result = text(value, at);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(result);
  if (!match) fail(at, 'expected a real YYYY-MM-DD calendar date');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
    month - 1
  ];
  if (year === 0 || !days || day < 1 || day > days)
    fail(at, 'expected a real YYYY-MM-DD calendar date');
  return result;
}

function instant(value: unknown, at: string): string | null {
  if (value === undefined || value === null) return null;
  const raw = text(value, at);
  const match =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-](\d{2}):(\d{2}))$/.exec(
      raw,
    );
  if (!match)
    fail(
      at,
      'expected an ISO timestamp with explicit offset and at most three fractional digits',
    );
  date(match[1], at);
  if (
    Number(match[2]) > 23 ||
    Number(match[3]) > 59 ||
    Number(match[4]) > 59 ||
    Number(match[7] ?? 0) > 23 ||
    Number(match[8] ?? 0) > 59
  )
    fail(at, 'invalid time or UTC offset');
  const parsed = new Date(raw);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.getUTCFullYear() < 1 ||
    parsed.getUTCFullYear() > 9999
  )
    fail(at, 'timestamp is outside the supported calendar range');
  return parsed.toISOString();
}

function optional(value: unknown, at: string): string | null {
  return value === undefined || value === null ? null : text(value, at);
}

// JSON.parse accepts duplicate member names. Reject that ambiguity before validation.
function parseJson(input: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input) as unknown;
  } catch {
    fail('manifest', 'invalid JSON');
  }
  const stack: { kind: string; names: Set<string>; key: boolean }[] = [];
  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (character === '"') {
      const start = index++;
      while (index < input.length) {
        if (input[index] === '\\') index += 2;
        else if (input[index] === '"') break;
        else index++;
      }
      const current = stack.at(-1);
      if (current?.kind === '{' && current.key) {
        const name = JSON.parse(input.slice(start, index + 1)) as string;
        if (current.names.has(name))
          fail('manifest', 'duplicate JSON member name');
        current.names.add(name);
        current.key = false;
      }
    } else if (character === '{' || character === '[') {
      stack.push({ kind: character, names: new Set(), key: character === '{' });
    } else if (character === '}' || character === ']') stack.pop();
    else if (character === ',' && stack.at(-1)?.kind === '{')
      stack.at(-1)!.key = true;
  }
  return parsed;
}

async function utf8File(path: string, at: string): Promise<string> {
  try {
    if (!(await stat(path)).isFile()) fail(at, 'expected a regular file');
    // Preserve a Markdown BOM, like readFile(..., 'utf8'); do not silently change hash bytes.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      await readFile(path),
    );
  } catch (error) {
    if (error instanceof GuideDatasetError) throw error;
    fail(at, 'could not read a regular UTF-8 file');
  }
}

export function guideSectionDepths(
  sections: GuideSectionInput[],
): Map<string, number> {
  const byId = new Map(sections.map((section) => [section.id, section]));
  const depths = new Map<string, number>();
  for (const section of sections) {
    const path: string[] = [];
    const visiting = new Set<string>();
    let current: string | null = section.id;
    while (current !== null && !depths.has(current)) {
      if (visiting.has(current)) fail('sections', 'hierarchy cycle');
      visiting.add(current);
      const node = byId.get(current);
      if (!node)
        fail('sections', 'missing parent; include the complete parent chain');
      path.push(current);
      current = node.parentId;
    }
    let depth = current === null ? -1 : depths.get(current)!;
    for (const id of path.reverse()) depths.set(id, ++depth);
  }
  return depths;
}

export function guideRevisionHash(article: GuideRevisionInput): string {
  const record = {
    id: article.id.toLowerCase(),
    slug: article.slug,
    sectionId: article.sectionId.toLowerCase(),
    locale: article.locale,
    translationKey: article.translationKey ?? null,
    version: article.version,
    title: article.title,
    summary: article.summary,
    markdown: article.markdown.replace(/\r\n?/g, '\n'),
    tags: [...new Set(article.tags.map((tag) => tag.trim()))].sort(),
    sources: article.sources
      .toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((source) => ({
        key: source.key,
        url: source.url,
        label: source.label,
        locator: source.locator ?? null,
      })),
    verifiedOn: article.verifiedOn ?? null,
    publication: article.publication,
    academicYear: article.academicYear ?? null,
    validFrom: article.validFrom
      ? new Date(article.validFrom).toISOString()
      : null,
    validUntil: article.validUntil
      ? new Date(article.validUntil).toISOString()
      : null,
  };
  return createHash('sha256')
    .update(JSON.stringify(record), 'utf8')
    .digest('hex');
}

export async function loadGuideDataset(
  manifestPath: string,
): Promise<LoadedGuideDataset> {
  let manifestFile: string;
  try {
    manifestFile = await realpath(resolve(manifestPath));
  } catch {
    fail('manifest', 'explicit manifest path is not a readable file');
  }
  const directory = dirname(manifestFile);
  const raw = object(
    parseJson(
      (await utf8File(manifestFile, 'manifest')).replace(/^\uFEFF/, ''),
    ),
    'manifest',
  );
  fields(raw, ['schemaVersion', 'sections', 'articles'], 'manifest');
  if (raw.schemaVersion !== 1)
    fail('schemaVersion', 'only version 1 is supported');
  const sections = list(raw.sections, 'sections').map(
    (item, index): GuideSectionInput => {
      const at = `sections[${index}]`;
      const s = object(item, at);
      fields(s, ['id', 'slug', 'parentId', 'labels', 'sortOrder'], at);
      const labels = object(s.labels, `${at}.labels`);
      fields(labels, ['en', 'ar'], `${at}.labels`);
      return {
        id: identifier(s.id, `${at}.id`),
        slug: slug(s.slug, `${at}.slug`),
        parentId:
          s.parentId === null ? null : identifier(s.parentId, `${at}.parentId`),
        labels: {
          en: text(labels.en, `${at}.labels.en`),
          ...(labels.ar === undefined
            ? {}
            : { ar: text(labels.ar, `${at}.labels.ar`) }),
        },
        sortOrder: integer(s.sortOrder, `${at}.sortOrder`, 0),
      };
    },
  );
  unique(
    sections.map((s) => s.id),
    'sections.id',
  );
  unique(
    sections.map((s) => s.slug),
    'sections.slug',
  );
  guideSectionDepths(sections);
  const sectionIds = new Set(sections.map((s) => s.id));
  const articles: LoadedGuideDataset['articles'] = [];
  for (const [index, item] of list(raw.articles, 'articles').entries()) {
    const at = `articles[${index}]`;
    const a = object(item, at);
    fields(
      a,
      [
        'id',
        'slug',
        'sectionId',
        'locale',
        'translationKey',
        'version',
        'title',
        'summary',
        'markdownPath',
        'tags',
        'sources',
        'verifiedOn',
        'publication',
        'academicYear',
        'validFrom',
        'validUntil',
      ],
      at,
    );
    const sectionId = identifier(a.sectionId, `${at}.sectionId`);
    if (!sectionIds.has(sectionId))
      fail(`${at}.sectionId`, 'section must be declared in this manifest');
    const locale = a.locale;
    if (locale !== 'en' && locale !== 'ar')
      fail(`${at}.locale`, 'expected en or ar');
    const publication = a.publication;
    if (
      publication !== 'draft' &&
      publication !== 'published' &&
      publication !== 'unpublished'
    )
      fail(`${at}.publication`, 'expected draft, published or unpublished');
    const translationKey = optional(a.translationKey, `${at}.translationKey`);
    if (translationKey !== null) slug(translationKey, `${at}.translationKey`);
    const tags = [
      ...new Set(
        list(a.tags, `${at}.tags`).map((tag, i) =>
          text(tag, `${at}.tags[${i}]`).trim(),
        ),
      ),
    ].sort();
    const sources = list(a.sources, `${at}.sources`)
      .map((value, i) => {
        const loc = `${at}.sources[${i}]`;
        const s = object(value, loc);
        fields(s, ['key', 'url', 'label', 'locator'], loc);
        const url = text(s.url, `${loc}.url`);
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          fail(`${loc}.url`, 'expected an absolute reviewed HTTPS URL');
        }
        if (
          !/^https:\/\/[^/?#@\s]+(?:[/?#][^\s]*)?$/.test(url) ||
          parsed.protocol !== 'https:' ||
          parsed.username ||
          parsed.password ||
          /\\|\p{Cc}/u.test(url) ||
          /%(?![0-9a-f]{2})/i.test(url)
        )
          fail(
            `${loc}.url`,
            'expected an absolute reviewed HTTPS URL without credentials or whitespace',
          );
        return {
          key: slug(s.key, `${loc}.key`),
          url,
          label: text(s.label, `${loc}.label`),
          locator: optional(s.locator, `${loc}.locator`),
        };
      })
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    unique(
      sources.map((s) => s.key),
      `${at}.sources.key`,
    );
    const verified = optional(a.verifiedOn, `${at}.verifiedOn`);
    const verifiedOn =
      verified === null ? null : date(verified, `${at}.verifiedOn`);
    if (
      publication === 'published' &&
      (verifiedOn === null || sources.length === 0)
    )
      fail(
        at,
        'published revisions require verifiedOn and at least one reviewed source',
      );
    const academicYear = optional(a.academicYear, `${at}.academicYear`);
    if (academicYear !== null && !/^\d{4}-\d{4}$/.test(academicYear))
      fail(`${at}.academicYear`, 'expected YYYY-YYYY');
    const validFrom = instant(a.validFrom, `${at}.validFrom`);
    const validUntil = instant(a.validUntil, `${at}.validUntil`);
    if (validFrom && validUntil && validFrom >= validUntil)
      fail(
        at,
        'validUntil must be strictly later than validFrom (end exclusive)',
      );
    const markdownPath = text(a.markdownPath, `${at}.markdownPath`);
    const parts = markdownPath.split(/[\\/]/);
    if (
      isAbsolute(markdownPath) ||
      win32.isAbsolute(markdownPath) ||
      parts.includes('..') ||
      parts.includes('.') ||
      parts.includes('') ||
      /[:\0]/.test(markdownPath)
    )
      fail(
        `${at}.markdownPath`,
        'expected a relative dataset path without traversal or alternate streams',
      );
    let markdownFile: string;
    try {
      markdownFile = await realpath(resolve(directory, markdownPath));
    } catch {
      fail(`${at}.markdownPath`, 'referenced Markdown file is not readable');
    }
    const within = relative(directory, markdownFile);
    if (isAbsolute(within) || within === '..' || within.startsWith(`..${sep}`))
      fail(`${at}.markdownPath`, 'resolved file escapes the dataset directory');
    const markdown = (
      await utf8File(markdownFile, `${at}.markdownPath`)
    ).replace(/\r\n?/g, '\n');
    text(markdown, `${at}.markdown`);
    const searchText = guideVisibleText(markdown);
    if (!searchText) fail(`${at}.markdown`, 'no visible text to index');
    const record: GuideRevisionInput = {
      id: identifier(a.id, `${at}.id`),
      slug: slug(a.slug, `${at}.slug`),
      sectionId,
      locale,
      translationKey,
      version: integer(a.version, `${at}.version`, 1),
      title: text(a.title, `${at}.title`),
      summary: text(a.summary, `${at}.summary`),
      markdown,
      tags,
      sources,
      verifiedOn,
      publication,
      academicYear,
      validFrom,
      validUntil,
    };
    articles.push({
      ...record,
      markdownPath,
      searchText,
      hash: guideRevisionHash(record),
    });
  }
  unique(
    articles.map((a) => a.id),
    'articles.id',
  );
  unique(
    articles.map((a) => a.slug),
    'articles.slug',
  );
  unique(
    articles
      .filter((a) => a.translationKey !== null)
      .map((a) => `${a.translationKey}:${a.locale}`),
    'articles.translationKey/locale',
  );
  return { sections, articles };
}
