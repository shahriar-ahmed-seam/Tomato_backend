-- TomatoReader Database Schema
-- Run against Neon Postgres

-- Users
CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           TEXT UNIQUE NOT NULL,
    password_hash   TEXT,
    display_name    TEXT,
    google_id       TEXT UNIQUE,
    avatar_url      TEXT,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_google ON users(google_id) WHERE google_id IS NOT NULL;

-- Refresh tokens
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash      TEXT NOT NULL,
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);

-- Novels metadata
CREATE TABLE IF NOT EXISTS novels (
    id              TEXT PRIMARY KEY,
    title           TEXT NOT NULL,
    description     TEXT,
    cover_url       TEXT,
    source_url      TEXT,
    genre           TEXT,
    status          TEXT DEFAULT 'unknown',
    chapter_count   INTEGER DEFAULT 0,
    scraped_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_novels_search ON novels
    USING GIN (to_tsvector('english', title || ' ' || COALESCE(description, '')));

-- Chapter metadata
CREATE TABLE IF NOT EXISTS chapter_meta (
    id              TEXT PRIMARY KEY,
    novel_id        TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
    chapter_number  INTEGER NOT NULL,
    title           TEXT NOT NULL,
    source_url      TEXT,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(novel_id, chapter_number)
);
CREATE INDEX IF NOT EXISTS idx_chaptermeta_novel ON chapter_meta(novel_id, chapter_number);

-- Chapter content (translated EN, gzip compressed)
CREATE TABLE IF NOT EXISTS chapter_content (
    chapter_id      TEXT PRIMARY KEY REFERENCES chapter_meta(id) ON DELETE CASCADE,
    content_en      BYTEA NOT NULL,
    content_size    INTEGER NOT NULL,
    pipeline_status TEXT DEFAULT 'done',
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- Pipeline jobs
CREATE TABLE IF NOT EXISTS pipeline_jobs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    novel_id        TEXT NOT NULL REFERENCES novels(id),
    chapter_id      TEXT REFERENCES chapter_meta(id),
    job_type        TEXT NOT NULL,
    status          TEXT DEFAULT 'queued',
    progress_done   INTEGER DEFAULT 0,
    progress_total  INTEGER DEFAULT 0,
    error           TEXT,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_jobs_novel ON pipeline_jobs(novel_id, status);

-- User library
CREATE TABLE IF NOT EXISTS user_library (
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    novel_id        TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
    status          TEXT DEFAULT 'reading',
    last_chapter    INTEGER DEFAULT 0,
    last_position   INTEGER DEFAULT 0,
    bookmarked      BOOLEAN DEFAULT FALSE,
    updated_at      TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (user_id, novel_id)
);
CREATE INDEX IF NOT EXISTS idx_library_user ON user_library(user_id, status);

-- User bookmarks
CREATE TABLE IF NOT EXISTS user_bookmarks (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    novel_id        TEXT NOT NULL REFERENCES novels(id),
    chapter_number  INTEGER NOT NULL,
    position        INTEGER DEFAULT 0,
    note            TEXT,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON user_bookmarks(user_id, novel_id);

-- User TTS settings (synced across devices)
CREATE TABLE IF NOT EXISTS user_tts_settings (
    user_id             UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    speech_rate         REAL DEFAULT 1.0,
    pitch               REAL DEFAULT 1.0,
    voice_name          TEXT,
    pronunciation_map   JSONB DEFAULT '{}',
    skip_words          JSONB DEFAULT '[]',
    updated_at          TIMESTAMPTZ DEFAULT NOW()
);

-- Schema version tracking
CREATE TABLE IF NOT EXISTS schema_version (
    version     INTEGER PRIMARY KEY,
    applied_at  TIMESTAMPTZ DEFAULT NOW()
);
INSERT INTO schema_version (version) VALUES (1) ON CONFLICT DO NOTHING;
