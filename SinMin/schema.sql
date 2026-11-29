PRAGMA foreign_keys = ON;

CREATE TABLE lexemes (
  id INTEGER PRIMARY KEY,
  language TEXT NOT NULL DEFAULT 'ja',
  editorial_note TEXT
);

CREATE TABLE spellings (
  id INTEGER PRIMARY KEY,
  lexeme_id INTEGER NOT NULL REFERENCES lexemes(id) ON DELETE CASCADE,
  spelling TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'standard',
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  UNIQUE (lexeme_id, spelling)
);
CREATE INDEX spellings_lookup ON spellings(spelling);
CREATE UNIQUE INDEX one_primary_spelling ON spellings(lexeme_id) WHERE is_primary = 1;

CREATE TABLE pos_groups (
  id INTEGER PRIMARY KEY,
  lexeme_id INTEGER NOT NULL REFERENCES lexemes(id) ON DELETE CASCADE,
  part_of_speech TEXT NOT NULL,
  grammar_note TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE pronunciations (
  id INTEGER PRIMARY KEY,
  pos_group_id INTEGER NOT NULL REFERENCES pos_groups(id) ON DELETE CASCADE,
  reading TEXT NOT NULL,
  accent_note TEXT,
  audio_url TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (pos_group_id, reading)
);
CREATE INDEX pronunciations_lookup ON pronunciations(reading);

CREATE TABLE senses (
  id INTEGER PRIMARY KEY,
  pos_group_id INTEGER NOT NULL REFERENCES pos_groups(id) ON DELETE CASCADE,
  parent_sense_id INTEGER REFERENCES senses(id),
  usage_note TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sense_pronunciations (
  sense_id INTEGER NOT NULL REFERENCES senses(id) ON DELETE CASCADE,
  pronunciation_id INTEGER NOT NULL REFERENCES pronunciations(id) ON DELETE CASCADE,
  PRIMARY KEY (sense_id, pronunciation_id)
);

CREATE TABLE sense_definitions (
  id INTEGER PRIMARY KEY,
  sense_id INTEGER NOT NULL REFERENCES senses(id) ON DELETE CASCADE,
  language TEXT NOT NULL,
  definition TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE examples (
  id INTEGER PRIMARY KEY,
  sense_id INTEGER NOT NULL REFERENCES senses(id) ON DELETE CASCADE,
  sentence TEXT NOT NULL,
  translation_zh TEXT,
  source_note TEXT
);

CREATE TABLE forms (
  id INTEGER PRIMARY KEY,
  pos_group_id INTEGER NOT NULL REFERENCES pos_groups(id) ON DELETE CASCADE,
  form TEXT NOT NULL,
  form_type TEXT NOT NULL,
  linked_lexeme_id INTEGER REFERENCES lexemes(id)
);

CREATE TABLE lexeme_relations (
  from_lexeme_id INTEGER NOT NULL REFERENCES lexemes(id) ON DELETE CASCADE,
  to_lexeme_id INTEGER NOT NULL REFERENCES lexemes(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  note TEXT,
  PRIMARY KEY (from_lexeme_id, to_lexeme_id, relation_type)
);

CREATE TABLE sense_relations (
  from_sense_id INTEGER NOT NULL REFERENCES senses(id) ON DELETE CASCADE,
  to_sense_id INTEGER NOT NULL REFERENCES senses(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  note TEXT,
  PRIMARY KEY (from_sense_id, to_sense_id, relation_type)
);

CREATE TABLE lexeme_extensions (
  id INTEGER PRIMARY KEY,
  lexeme_id INTEGER NOT NULL REFERENCES lexemes(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL CHECK (content_type IN ('etymology', 'story', 'memory_tip')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  source_url TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE source_entries (
  lexeme_id INTEGER PRIMARY KEY REFERENCES lexemes(id) ON DELETE CASCADE,
  source_file TEXT NOT NULL,
  source_page INTEGER NOT NULL,
  extraction_method TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'needs_review'
);

