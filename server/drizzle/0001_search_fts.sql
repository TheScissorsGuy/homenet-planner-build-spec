-- Full-text search index, maintained by mutate() on every write.
CREATE VIRTUAL TABLE `search_index` USING fts5(
  `entity_type` UNINDEXED,
  `entity_id` UNINDEXED,
  `site_id` UNINDEXED,
  `url` UNINDEXED,
  `title`,
  `body`,
  tokenize = 'unicode61 remove_diacritics 2'
);
