export class GuideDatasetError extends Error {
  constructor(location: string, problem: string) {
    super(`${location}: ${problem}`);
    this.name = 'GuideDatasetError';
  }
}

export interface GuideSectionInput {
  id: string;
  slug: string;
  parentId: string | null;
  labels: { en: string; ar?: string };
  sortOrder: number;
}

export interface GuideSourceInput {
  key: string;
  url: string;
  label: string;
  locator: string | null;
}

export interface GuideRevisionInput {
  id: string;
  slug: string;
  sectionId: string;
  locale: 'en' | 'ar';
  translationKey: string | null;
  version: number;
  title: string;
  summary: string;
  markdown: string;
  tags: string[];
  sources: GuideSourceInput[];
  verifiedOn: string | null;
  publication: 'draft' | 'published' | 'unpublished';
  academicYear: string | null;
  validFrom: string | null;
  validUntil: string | null;
}

export interface LoadedGuideArticle extends GuideRevisionInput {
  markdownPath: string;
  searchText: string;
  hash: string;
}

export interface LoadedGuideDataset {
  sections: GuideSectionInput[];
  articles: LoadedGuideArticle[];
}

export interface GuideImportCounts {
  createdSections: number;
  updatedSections: number;
  unchangedSections: number;
  createdArticles: number;
  insertedRevisions: number;
  unchangedRevisions: number;
  publicationActions: { draft: number; published: number; unpublished: number };
}
