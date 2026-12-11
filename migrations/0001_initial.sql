PRAGMA foreign_keys = ON;
CREATE TABLE records (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('note','notebook','tag')),
 data TEXT NOT NULL CHECK(json_valid(data)), version INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL, deleted_at TEXT, mutation_id TEXT NOT NULL UNIQUE
);
CREATE TABLE changes (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, kind TEXT NOT NULL,
 data TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE TABLE revisions (
 id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL,
 deleted_at TEXT, PRIMARY KEY(id,version)
);
CREATE TABLE mutations (id TEXT PRIMARY KEY, result TEXT NOT NULL);
CREATE TABLE sessions (token TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, auth_version TEXT NOT NULL);
CREATE TABLE login_attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE assets (id TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX changes_id ON changes(id,seq);
CREATE INDEX records_kind ON records(kind,deleted_at);
CREATE TRIGGER record_insert AFTER INSERT ON records BEGIN
 INSERT INTO changes(id,kind,data,version,updated_at,deleted_at) VALUES(NEW.id,NEW.kind,NEW.data,NEW.version,NEW.updated_at,NEW.deleted_at);
 INSERT INTO revisions SELECT NEW.id,NEW.version,NEW.data,NEW.updated_at,NEW.deleted_at WHERE NEW.kind='note';
 INSERT INTO mutations VALUES(NEW.mutation_id,json_object('id',NEW.id,'kind',NEW.kind,'data',json(NEW.data),'version',NEW.version,'updated_at',NEW.updated_at,'deleted_at',NEW.deleted_at));
END;
CREATE TRIGGER record_update AFTER UPDATE ON records BEGIN
 INSERT INTO changes(id,kind,data,version,updated_at,deleted_at) VALUES(NEW.id,NEW.kind,NEW.data,NEW.version,NEW.updated_at,NEW.deleted_at);
 INSERT INTO revisions SELECT NEW.id,NEW.version,NEW.data,NEW.updated_at,NEW.deleted_at WHERE NEW.kind='note';
 INSERT INTO mutations VALUES(NEW.mutation_id,json_object('id',NEW.id,'kind',NEW.kind,'data',json(NEW.data),'version',NEW.version,'updated_at',NEW.updated_at,'deleted_at',NEW.deleted_at));
END;
