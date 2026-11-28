import type { GuideArticleRef } from '../../shared/guide-article-ref.js';

export type GuideLocale = 'en' | 'ar';
export interface GuideSectionSummary {
  sectionId: string;
  slug: string;
  label: string;
  hasChildren: boolean;
}
export interface GuideArticleSummary extends GuideArticleRef {
  slug: string;
  sectionId: string;
  summary: string;
  locale: GuideLocale;
  tags: string[];
  verifiedOn: string;
}
export interface GuideArticleDetail extends GuideArticleSummary {
  markdown: string;
  sources: {
    key: string;
    url: string;
    label: string;
    locator: string | null;
  }[];
  academicYear: string | null;
  validFrom: string | null;
  validUntil: string | null;
}
export interface GuideSearchItem extends GuideArticleSummary {
  excerpt: string;
}
export interface GuidePage<T> {
  items: T[];
  nextCursor: string | null;
}
export interface GuidePositions {
  section: { articleId: string; version: number };
  search: { articleId: string; rank: number };
  bookmarks: { articleId: string; savedAt: string };
}
export interface GuidePageRow<T, P> {
  item: T;
  position: P;
}
export interface GuideSectionRows {
  section: GuideSectionSummary;
  breadcrumb: GuideSectionSummary[];
  subsections: GuideSectionSummary[];
  articles: GuidePageRow<GuideArticleSummary, GuidePositions['section']>[];
}
export interface GuidePersistence {
  roots(locale: GuideLocale): Promise<GuideSectionSummary[]>;
  section(
    id: string,
    locale: GuideLocale,
    after: GuidePositions['section'] | null,
  ): Promise<GuideSectionRows | undefined>;
  article(id: string): Promise<GuideArticleDetail | undefined>;
  search(
    q: string,
    locale: GuideLocale,
    after: GuidePositions['search'] | null,
  ): Promise<GuidePageRow<GuideSearchItem, GuidePositions['search']>[]>;
  bookmarks(
    owner: string,
    after: GuidePositions['bookmarks'] | null,
  ): Promise<GuidePageRow<GuideArticleSummary, GuidePositions['bookmarks']>[]>;
  saveBookmark(owner: string, articleId: string): Promise<boolean>;
  removeBookmark(owner: string, articleId: string): Promise<void>;
}

// The wire contract names no page-size query parameter. Fixed default stays below its cap of 50.
export const GUIDE_PAGE_SIZE = 20;
