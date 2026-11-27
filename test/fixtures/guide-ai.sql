-- Deliberately fictional and confined to disposable test databases.
INSERT INTO public.guide_section (id, slug, depth, labels)
VALUES ('809482c3-4947-43b3-8c16-db7ec913da6f', 'synthetic-guide', 0, '{"en":"Synthetic test section"}');

INSERT INTO public.guide_article (id, slug, locale, latest_version, published_version)
VALUES ('30da0077-8a8f-4acd-a6a2-2217e7b58ee8', 'synthetic-guide-page', 'en', 1, 1);

INSERT INTO public.guide_article_revision (article_id, version, locale, section_id, title, summary,
    markdown, search_text, verified_on, publication, source_count, record_hash)
VALUES ('30da0077-8a8f-4acd-a6a2-2217e7b58ee8', 1, 'en', '809482c3-4947-43b3-8c16-db7ec913da6f',
    'Synthetic test article', 'Synthetic test summary', 'Synthetic test body', 'Synthetic test body',
    '2026-10-01', 'published', 1, repeat('a', 64));

INSERT INTO public.guide_article_source (article_id, version, source_key, url, label)
VALUES ('30da0077-8a8f-4acd-a6a2-2217e7b58ee8', 1, 'synthetic-source', 'https://example.invalid/guide', 'Synthetic test source');
