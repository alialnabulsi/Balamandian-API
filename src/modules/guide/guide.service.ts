import { HttpError } from '../../shared/http-error.js';
import { GuideCursors } from './guide.cursors.js';
import type { GuideCursorContext } from './guide.cursors.js';
import { GUIDE_PAGE_SIZE } from './guide.types.js';
import type {
  GuideLocale,
  GuidePage,
  GuidePageRow,
  GuidePersistence,
  GuidePositions,
} from './guide.types.js';

export class GuideService {
  constructor(
    private readonly repository: GuidePersistence,
    private readonly cursors: GuideCursors,
  ) {}

  roots(locale: GuideLocale) {
    return this.repository.roots(locale);
  }

  async section(
    owner: string,
    id: string,
    locale: GuideLocale,
    cursor?: string,
  ) {
    const context: GuideCursorContext<'section'> = {
      scope: 'section',
      owner,
      filters: [id, locale],
    };
    const data = await this.repository.section(
      id,
      locale,
      this.cursors.decode(cursor, context),
    );
    if (!data)
      throw new HttpError(
        404,
        'SECTION_NOT_FOUND',
        'This Guide section is unavailable.',
      );
    return { ...data, articles: this.page(data.articles, context) };
  }

  async article(id: string) {
    const article = await this.repository.article(id);
    if (!article) this.unavailable();
    return article;
  }

  async search(owner: string, q: string, locale: GuideLocale, cursor?: string) {
    const context: GuideCursorContext<'search'> = {
      scope: 'search',
      owner,
      filters: [q, locale],
    };
    return this.page(
      await this.repository.search(
        q,
        locale,
        this.cursors.decode(cursor, context),
      ),
      context,
    );
  }

  async bookmarks(owner: string, cursor?: string) {
    const context: GuideCursorContext<'bookmarks'> = {
      scope: 'bookmarks',
      owner,
      filters: [],
    };
    return this.page(
      await this.repository.bookmarks(
        owner,
        this.cursors.decode(cursor, context),
      ),
      context,
    );
  }

  async saveBookmark(owner: string, id: string) {
    if (!(await this.repository.saveBookmark(owner, id))) this.unavailable();
  }
  removeBookmark(owner: string, id: string) {
    return this.repository.removeBookmark(owner, id);
  }

  private page<T, S extends keyof GuidePositions>(
    rows: GuidePageRow<T, GuidePositions[S]>[],
    context: GuideCursorContext<S>,
  ): GuidePage<T> {
    const page = rows.slice(0, GUIDE_PAGE_SIZE);
    return {
      items: page.map((row) => row.item),
      nextCursor:
        rows.length > GUIDE_PAGE_SIZE
          ? this.cursors.encode(context, page.at(-1)!.position)
          : null,
    };
  }
  private unavailable(): never {
    throw new HttpError(
      404,
      'ARTICLE_NOT_FOUND',
      'This Guide article is unavailable.',
    );
  }
}
