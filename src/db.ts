import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Category, DndEntry, Edition, Lang, SearchFilters } from "./types.js";

export class DndDb {
  readonly db: DatabaseSync;

  constructor(dbPath: string, readonlyMode = false) {
    if (!readonlyMode) {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath, { readOnly: readonlyMode });
    if (!readonlyMode) {
      this.initSchema();
    }
  }

  close(): void {
    this.db.close();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL,
        edition TEXT NOT NULL,
        lang TEXT NOT NULL,
        source TEXT NOT NULL,
        name TEXT NOT NULL,
        name_en TEXT NOT NULL,
        name_zh TEXT,
        level INTEGER,
        school TEXT,
        cr TEXT,
        cr_num REAL,
        monster_type TEXT,
        rarity TEXT,
        classes TEXT,
        summary TEXT NOT NULL,
        body TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_entries_cat_ed ON entries(category, edition, lang);
      CREATE INDEX IF NOT EXISTS idx_entries_name_en ON entries(lower(name_en));
      CREATE INDEX IF NOT EXISTS idx_entries_name ON entries(lower(name));
      CREATE INDEX IF NOT EXISTS idx_entries_name_zh ON entries(name_zh);
      CREATE INDEX IF NOT EXISTS idx_entries_source ON entries(source);

      CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
        name,
        name_en,
        name_zh,
        summary,
        body,
        classes,
        source,
        content='entries',
        content_rowid='id',
        tokenize='unicode61'
      );
    `);
  }

  rebuildFts(): void {
    this.db.exec(`INSERT INTO entries_fts(entries_fts) VALUES('rebuild');`);
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(`INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
      .run(key, value);
  }

  getMeta(): Record<string, string> {
    const rows = this.db.prepare(`SELECT key, value FROM meta`).all() as Array<{
      key: string;
      value: string;
    }>;
    const out: Record<string, string> = {};
    for (const r of rows) out[r.key] = r.value;
    return out;
  }

  insertBatch(entries: DndEntry[]): void {
    const stmt = this.db.prepare(`
      INSERT INTO entries (
        category, edition, lang, source, name, name_en, name_zh,
        level, school, cr, cr_num, monster_type, rarity, classes, summary, body
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.db.exec("BEGIN");
    try {
      for (const e of entries) {
        stmt.run(
          e.category,
          e.edition,
          e.lang,
          e.source,
          e.name,
          e.name_en,
          e.name_zh,
          e.level,
          e.school,
          e.cr,
          e.cr_num,
          e.monster_type,
          e.rarity,
          e.classes,
          e.summary,
          e.body,
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  search(filters: SearchFilters): { items: DndEntry[]; total: number; hasMore: boolean } {
    const limit = Math.min(Math.max(filters.limit ?? 20, 1), 50);
    const offset = Math.max(filters.offset ?? 0, 0);
    const where: string[] = [];
    const params: (string | number)[] = [];

    if (filters.category) {
      where.push("e.category = ?");
      params.push(filters.category);
    }
    if (filters.edition && filters.edition !== "both") {
      where.push("e.edition = ?");
      params.push(filters.edition);
    }
    if (filters.lang && filters.lang !== "both") {
      where.push("e.lang = ?");
      params.push(filters.lang);
    }
    if (filters.source) {
      where.push("upper(e.source) = upper(?)");
      params.push(filters.source);
    }
    if (filters.level !== undefined) {
      where.push("e.level = ?");
      params.push(filters.level);
    }
    if (filters.school) {
      where.push("lower(e.school) LIKE ?");
      params.push(`%${filters.school.toLowerCase()}%`);
    }
    if (filters.className) {
      const zhClassMap: Record<string, string> = {
        法師: "wizard",
        法师: "wizard",
        牧師: "cleric",
        牧师: "cleric",
        德魯伊: "druid",
        德鲁伊: "druid",
        吟遊詩人: "bard",
        吟游诗人: "bard",
        術士: "sorcerer",
        术士: "sorcerer",
        邪術師: "warlock",
        邪术师: "warlock",
        魔契師: "warlock",
        聖武士: "paladin",
        圣武士: "paladin",
        遊俠: "ranger",
        游侠: "ranger",
        奇械師: "artificer",
        奇械师: "artificer",
        戰士: "fighter",
        战士: "fighter",
        野蠻人: "barbarian",
        野蛮人: "barbarian",
        武僧: "monk",
        遊蕩者: "rogue",
        游荡者: "rogue",
      };
      const mapped = zhClassMap[filters.className.trim()] ?? filters.className.toLowerCase();
      where.push("lower(e.classes) LIKE ?");
      params.push(`%${mapped}%`);
    }
    if (filters.crMin !== undefined) {
      where.push("e.cr_num >= ?");
      params.push(filters.crMin);
    }
    if (filters.crMax !== undefined) {
      where.push("e.cr_num <= ?");
      params.push(filters.crMax);
    }
    if (filters.monsterType) {
      where.push("lower(e.monster_type) LIKE ?");
      params.push(`%${filters.monsterType.toLowerCase()}%`);
    }
    if (filters.rarity) {
      where.push("lower(e.rarity) LIKE ?");
      params.push(`%${filters.rarity.toLowerCase()}%`);
    }

    const q = filters.query?.trim();
    const baseWhere = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

    if (!q) {
      const countRow = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM entries e ${baseWhere}`)
        .get(...params) as { cnt: number };
      const total = Number(countRow?.cnt ?? 0);
      const sql = `
        SELECT e.* FROM entries e
        ${baseWhere}
        ORDER BY e.edition DESC, e.lang DESC, e.name ASC
        LIMIT ? OFFSET ?
      `;
      const items = this.db
        .prepare(sql)
        .all(...params, limit, offset) as unknown as DndEntry[];
      return { items, total, hasMore: offset + items.length < total };
    }

    const qLower = q.toLowerCase();
    const like = `%${qLower}%`;
    const needed = offset + limit + 1;

    // Pass 1: exact or substring match on name / name_en / name_zh (fast & CJK-safe)
    const nameWhere = where.length > 0 ? `${where.join(" AND ")} AND ` : "";
    const nameSql = `
      SELECT e.*,
        CASE
          WHEN lower(e.name) = ? OR lower(e.name_en) = ? OR e.name_zh = ? THEN 0
          WHEN lower(e.name) LIKE ? OR lower(e.name_en) LIKE ? OR e.name_zh LIKE ? THEN 1
          ELSE 2
        END AS rank_score
      FROM entries e
      WHERE ${nameWhere}(lower(e.name) LIKE ? OR lower(e.name_en) LIKE ? OR e.name_zh LIKE ?)
      ORDER BY rank_score ASC, e.edition DESC, e.lang DESC, length(e.name) ASC
      LIMIT 500
    `;
    const prefix = `${qLower}%`;
    const combined = this.db
      .prepare(nameSql)
      .all(
        ...params,
        qLower,
        qLower,
        q,
        prefix,
        prefix,
        `${q}%`,
        like,
        like,
        `%${q}%`,
      ) as unknown as DndEntry[];

    // Pass 2: FTS5 body/summary search (plus CJK LIKE on body if needed)
    const seen = new Set(combined.map((r) => r.id));
    if (combined.length < Math.max(needed, 100)) {
      const ftsQuery = q
        .replace(/["'()*^:]/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((tok) => `"${tok}"`)
        .join(" ");

      let bodyHits: DndEntry[] = [];
      if (ftsQuery) {
        try {
          const ftsSql = `
            SELECT e.* FROM entries_fts f
            JOIN entries e ON e.id = f.rowid
            WHERE entries_fts MATCH ?${where.length > 0 ? ` AND ${where.join(" AND ")}` : ""}
            ORDER BY bm25(entries_fts)
            LIMIT 200
          `;
          bodyHits = this.db
            .prepare(ftsSql)
            .all(ftsQuery, ...params) as unknown as DndEntry[];
        } catch {
          // Fallback to LIKE on body below
        }
      }

      if (bodyHits.length === 0) {
        const bodySql = `
          SELECT e.* FROM entries e
          WHERE ${nameWhere}(lower(e.summary) LIKE ? OR lower(e.body) LIKE ?)
          ORDER BY e.edition DESC, e.lang DESC
          LIMIT 200
        `;
        bodyHits = this.db
          .prepare(bodySql)
          .all(...params, like, like) as unknown as DndEntry[];
      }

      for (const h of bodyHits) {
        if (!seen.has(h.id)) {
          combined.push(h);
          seen.add(h.id);
        }
      }
    }

    const total = combined.length;
    const items = combined.slice(offset, offset + limit);
    return { items, total, hasMore: offset + items.length < total };
  }

  getEntry(opts: {
    name: string;
    category?: Category;
    edition?: Edition | "both";
    lang?: Lang | "both";
    source?: string;
  }): DndEntry[] {
    const q = opts.name.trim();
    const qLower = q.toLowerCase();
    const where: string[] = [
      "(lower(name) = ? OR lower(name_en) = ? OR name_zh = ?)",
    ];
    const params: string[] = [qLower, qLower, q];
    if (opts.category) {
      where.push("category = ?");
      params.push(opts.category);
    }
    if (opts.edition && opts.edition !== "both") {
      where.push("edition = ?");
      params.push(opts.edition);
    }
    if (opts.lang && opts.lang !== "both") {
      where.push("lang = ?");
      params.push(opts.lang);
    }
    if (opts.source) {
      where.push("upper(source) = upper(?)");
      params.push(opts.source);
    }
    const exact = this.db
      .prepare(
        `SELECT * FROM entries WHERE ${where.join(" AND ")} ORDER BY edition DESC, lang DESC, source ASC LIMIT 6`,
      )
      .all(...params) as unknown as DndEntry[];
    if (exact.length > 0) return exact;

    // Fallback to top search hit
    return this.search({
      query: q,
      category: opts.category,
      edition: opts.edition,
      lang: opts.lang,
      source: opts.source,
      limit: 4,
    }).items;
  }

  compareEditions(name: string, category?: Category): {
    ed2014: DndEntry[];
    ed2024: DndEntry[];
  } {
    // First resolve canonical English name from any zh or en match
    const anyMatch = this.getEntry({ name, category, edition: "both", lang: "both" });
    const canonicalEn = anyMatch[0]?.name_en ?? name;
    const ed2014 = this.getEntry({
      name: canonicalEn,
      category: category ?? anyMatch[0]?.category,
      edition: "2014",
      lang: "both",
    });
    const ed2024 = this.getEntry({
      name: canonicalEn,
      category: category ?? anyMatch[0]?.category,
      edition: "2024",
      lang: "both",
    });
    return { ed2014, ed2024 };
  }

  getStats(): {
    meta: Record<string, string>;
    byCategory: Array<{ category: string; edition: string; lang: string; count: number }>;
    sources: Array<{ source: string; edition: string; lang: string; count: number }>;
  } {
    const meta = this.getMeta();
    const byCategory = this.db
      .prepare(
        `SELECT category, edition, lang, COUNT(*) as count
         FROM entries GROUP BY category, edition, lang ORDER BY category, edition, lang`,
      )
      .all() as Array<{ category: string; edition: string; lang: string; count: number }>;
    const sources = this.db
      .prepare(
        `SELECT source, edition, lang, COUNT(*) as count
         FROM entries GROUP BY source, edition, lang ORDER BY count DESC LIMIT 60`,
      )
      .all() as Array<{ source: string; edition: string; lang: string; count: number }>;
    return { meta, byCategory, sources };
  }
}
