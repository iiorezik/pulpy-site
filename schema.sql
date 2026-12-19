-- Таблицы создаются автоматически при первом запросе.
-- Если хочешь создать их сам: Cloudflare → D1 → твоя база → Console → вставь и выполни.
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE NOT NULL,email TEXT NOT NULL,pass TEXT NOT NULL,until INTEGER DEFAULT 0,lifetime INTEGER DEFAULT 0,created INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid INTEGER NOT NULL,exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,uid INTEGER NOT NULL,plan TEXT NOT NULL,price INTEGER NOT NULL,status TEXT DEFAULT 'new',op TEXT,created INTEGER);
