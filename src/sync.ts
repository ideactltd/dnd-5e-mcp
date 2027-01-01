import { existsSync, renameSync, rmSync } from "node:fs";
import type { AppConfig } from "./config.js";
import { DndDb } from "./db.js";
import {
  extractMonsterType,
  parseCr,
  renderEntries,
  renderGeneric,
  renderItem,
  renderMonster,
  renderSpell,
  schoolName,
  stripTags,
} from "./format.js";
import type { DndEntry, Edition, Lang } from "./types.js";

const SOURCES_2024 = new Set([
  "XPHB",
  "XDMG",
  "XMM",
  "EFA",
  "FRHoF",
  "FRAiF",
  "NF",
  "ABH",
  "LTiBA",
]);

function detectEdition(obj: Record<string, unknown>, source: string): Edition {
  if (obj["edition"] === "one") return "2024";
  if (obj["edition"] === "classic") return "2014";
  if (SOURCES_2024.has(source)) return "2024";
  return "2014";
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(25_000) });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return results;
}

function makeNamePair(
  obj: Record<string, unknown>,
  lang: Lang,
  zhMap: Map<string, string>,
): { name: string; nameEn: string; nameZh: string | null } {
  const rawName = stripTags(String(obj["name"] ?? "")).trim();
  const engName =
    typeof obj["ENG_name"] === "string" && obj["ENG_name"].trim()
      ? obj["ENG_name"].trim()
      : null;

  if (lang === "zh") {
    const nameEn = engName ?? rawName;
    if (engName && rawName !== engName) {
      zhMap.set(engName.toLowerCase(), rawName);
    }
    return {
      name: rawName,
      nameEn,
      nameZh: rawName !== nameEn ? rawName : zhMap.get(nameEn.toLowerCase()) ?? null,
    };
  }
  const nameEn = rawName;
  const nameZh = zhMap.get(nameEn.toLowerCase()) ?? null;
  return { name: nameEn, nameEn, nameZh };
}

async function loadSourceDataset(
  baseUrl: string,
  lang: Lang,
  zhMap: Map<string, string>,
  log: (msg: string) => void,
): Promise<DndEntry[]> {
  const out: DndEntry[] = [];

  // 1. Spells
  const [spellIdx, spellSources] = await Promise.all([
    fetchJson<Record<string, string>>(`${baseUrl}/spells/index.json`),
    fetchJson<
      Record<
        string,
        Record<
          string,
          {
            class?: Array<{ name?: string; source?: string }>;
            classVariant?: Array<{ name?: string; source?: string }>;
          }
        >
      >
    >(`${baseUrl}/spells/sources.json`),
  ]);
  if (spellIdx) {
    const files = Object.entries(spellIdx).filter(([src]) => !src.startsWith("UA"));
    const batches = await mapConcurrent(files, 8, async ([, file]) => {
      const data = await fetchJson<{ spell?: Array<Record<string, unknown>> }>(
        `${baseUrl}/spells/${file}`,
      );
      return data?.spell ?? [];
    });
    for (const list of batches) {
      for (const s of list) {
        const source = String(s["source"] ?? "");
        const edition = detectEdition(s, source);
        const { name, nameEn, nameZh } = makeNamePair(s, lang, zhMap);
        const { summary, body } = renderSpell(s);
        let classList =
          (s["classes"] as { fromClassList?: Array<{ name?: string }> } | undefined)
            ?.fromClassList?.map((c) => c.name)
            .filter((x): x is string => Boolean(x)) ?? [];
        if (classList.length === 0 && spellSources) {
          const srcEntry = spellSources[source]?.[nameEn] ?? spellSources[source]?.[name];
          const rawClasses = [
            ...(srcEntry?.class ?? []),
            ...(srcEntry?.classVariant ?? []),
          ];
          const preferred = rawClasses.filter((c) =>
            edition === "2024" ? c.source === "XPHB" : c.source !== "XPHB",
          );
          const chosen = preferred.length > 0 ? preferred : rawClasses;
          classList = Array.from(
            new Set(chosen.map((c) => c.name).filter((x): x is string => Boolean(x))),
          );
        }
        const fromClasses = classList.length > 0 ? classList.join(", ") : null;
        const fullBody = fromClasses ? `**Classes:** ${fromClasses}\n${body}` : body;
        out.push({
          category: "spell",
          edition,
          lang,
          source,
          name,
          name_en: nameEn,
          name_zh: nameZh,
          level: typeof s["level"] === "number" ? s["level"] : null,
          school: schoolName(typeof s["school"] === "string" ? s["school"] : undefined),
          cr: null,
          cr_num: null,
          monster_type: null,
          rarity: null,
          classes: fromClasses,
          summary,
          body: fullBody,
        });
      }
    }
    log(`[sync:${lang}] spells: ${out.filter((e) => e.category === "spell").length}`);
  }

  // 2. Bestiary (Monsters)
  const bestiaryIdx = await fetchJson<Record<string, string>>(`${baseUrl}/bestiary/index.json`);
  if (bestiaryIdx) {
    const files = Object.entries(bestiaryIdx).filter(([src]) => !src.startsWith("UA"));
    const batches = await mapConcurrent(files, 8, async ([, file]) => {
      const data = await fetchJson<{ monster?: Array<Record<string, unknown>> }>(
        `${baseUrl}/bestiary/${file}`,
      );
      return data?.monster ?? [];
    });
    for (const list of batches) {
      for (const m of list) {
        if (m["_copy"]) continue; // skip unexpanded template copies
        const source = String(m["source"] ?? "");
        const edition = detectEdition(m, source);
        const { name, nameEn, nameZh } = makeNamePair(m, lang, zhMap);
        const { cr, crNum } = parseCr(m["cr"]);
        const { summary, body } = renderMonster(m);
        out.push({
          category: "monster",
          edition,
          lang,
          source,
          name,
          name_en: nameEn,
          name_zh: nameZh,
          level: null,
          school: null,
          cr,
          cr_num: crNum,
          monster_type: extractMonsterType(m["type"]),
          rarity: null,
          classes: null,
          summary,
          body,
        });
      }
    }
    log(`[sync:${lang}] monsters: ${out.filter((e) => e.category === "monster").length}`);
  }

  // 3. Classes & Subclasses (supports both modern top-level `subclass[]` and legacy `class[].subclasses[]`)
  const classIdx = await fetchJson<Record<string, string>>(`${baseUrl}/class/index.json`);
  if (classIdx) {
    const files = Object.values(classIdx).filter((f) => !f.includes("sidekick"));
    const batches = await mapConcurrent(files, 8, async (file) => {
      return await fetchJson<{
        class?: Array<Record<string, unknown>>;
        subclass?: Array<Record<string, unknown>>;
        classFeature?: Array<Record<string, unknown>>;
        subclassFeature?: Array<Record<string, unknown>>;
      }>(`${baseUrl}/class/${file}`);
    });
    for (const data of batches) {
      if (!data) continue;
      const classFeatures = data.classFeature ?? [];
      const subclassFeatures = data.subclassFeature ?? [];
      const nestedSubclasses: Array<Record<string, unknown>> = [];

      for (const c of data.class ?? []) {
        if (c["_copy"] || !c["hd"]) continue;
        const source = String(c["source"] ?? "");
        if (source.startsWith("UA")) continue;
        const edition = detectEdition(c, source);
        const { name, nameEn, nameZh } = makeNamePair(c, lang, zhMap);
        const hd = (c["hd"] as { faces?: number } | undefined)?.faces;
        const summary = `Class | Hit Die: d${hd ?? "?"} | Source: ${source}`;

        // Collect legacy nested subclasses (used by fvtt-cn / pingstudio)
        if (Array.isArray(c["subclasses"])) {
          for (const sub of c["subclasses"] as Array<Record<string, unknown>>) {
            nestedSubclasses.push({
              ...sub,
              className: sub["className"] ?? nameEn,
              classSource: sub["classSource"] ?? source,
            });
          }
        }

        // Attach matching class features by level
        const matchedCf = classFeatures
          .filter((f) => String(f["classSource"] ?? "") === source)
          .sort((a, b) => Number(a["level"] ?? 0) - Number(b["level"] ?? 0));
        const featureBlocks = matchedCf.map((f) => {
          const fn = stripTags(String(f["name"] ?? ""));
          const lvl = f["level"] != null ? ` (Level ${f["level"]})` : "";
          const text = renderEntries(f["entries"]);
          return `### ${fn}${lvl}\n\n${text}`.trim();
        });
        const body = [summary, ...featureBlocks].filter(Boolean).join("\n\n");
        out.push({
          category: "class",
          edition,
          lang,
          source,
          name,
          name_en: nameEn,
          name_zh: nameZh,
          level: null,
          school: null,
          cr: null,
          cr_num: null,
          monster_type: null,
          rarity: null,
          classes: nameEn,
          summary,
          body,
        });
      }

      const allSubclasses = [...(data.subclass ?? []), ...nestedSubclasses];
      const seenSub = new Set<string>();
      for (const sc of allSubclasses) {
        if (sc["_copy"]) continue;
        const source = String(sc["source"] ?? "");
        if (source.startsWith("UA")) continue;
        const edition = detectEdition(sc, source);
        const { name, nameEn, nameZh } = makeNamePair(sc, lang, zhMap);
        const className = String(sc["className"] ?? "");
        const dedupeKey = `${className.toLowerCase()}|${nameEn.toLowerCase()}|${source}`;
        if (seenSub.has(dedupeKey)) continue;
        seenSub.add(dedupeKey);

        // Determine candidate shortNames (handles localized shortName + subclassFeatures pipe keys)
        const shortCandidates = new Set<string>();
        if (typeof sc["shortName"] === "string") shortCandidates.add(sc["shortName"].toLowerCase());
        if (typeof sc["ENG_shortName"] === "string") {
          shortCandidates.add(sc["ENG_shortName"].toLowerCase());
        }
        if (Array.isArray(sc["subclassFeatures"])) {
          for (const ref of sc["subclassFeatures"]) {
            const refStr = typeof ref === "string" ? ref : String((ref as Record<string, unknown>)?.["subclassFeature"] ?? "");
            const parts = refStr.split("|");
            if (parts[3]) shortCandidates.add(parts[3].toLowerCase());
          }
        }

        const matchedSf = subclassFeatures
          .filter((f) => {
            const fSrc = String(f["subclassSource"] ?? f["source"] ?? "");
            const fShort = String(f["subclassShortName"] ?? "").toLowerCase();
            return fSrc === source && shortCandidates.has(fShort);
          })
          .sort((a, b) => Number(a["level"] ?? 0) - Number(b["level"] ?? 0));

        const summary = `${className} Subclass | Source: ${source}`;
        const intro = renderEntries(sc["entries"]);
        const featureBlocks = matchedSf.map((f) => {
          const fn = stripTags(String(f["name"] ?? ""));
          const lvl = f["level"] != null ? ` (Level ${f["level"]})` : "";
          const text = renderEntries(f["entries"]);
          return `### ${fn}${lvl}\n\n${text}`.trim();
        });
        const body = [summary, intro, ...featureBlocks].filter(Boolean).join("\n\n");

        out.push({
          category: "subclass",
          edition,
          lang,
          source,
          name,
          name_en: nameEn,
          name_zh: nameZh,
          level: null,
          school: null,
          cr: null,
          cr_num: null,
          monster_type: null,
          rarity: null,
          classes: className || null,
          summary,
          body: body || summary,
        });
      }
    }
    log(
      `[sync:${lang}] classes/subclasses: ${out.filter((e) => e.category === "class" || e.category === "subclass").length}`,
    );
  }

  // 4. Single-file categories (species, feats, backgrounds, items, conditions, actions)
  const [races, feats, backgrounds, items, baseItems, conds, actions] = await Promise.all([
    fetchJson<{
      race?: Array<Record<string, unknown>>;
      subrace?: Array<Record<string, unknown>>;
    }>(`${baseUrl}/races.json`),
    fetchJson<{ feat?: Array<Record<string, unknown>> }>(`${baseUrl}/feats.json`),
    fetchJson<{ background?: Array<Record<string, unknown>> }>(`${baseUrl}/backgrounds.json`),
    fetchJson<{ item?: Array<Record<string, unknown>> }>(`${baseUrl}/items.json`),
    fetchJson<{ baseitem?: Array<Record<string, unknown>> }>(`${baseUrl}/items-base.json`),
    fetchJson<{
      condition?: Array<Record<string, unknown>>;
      disease?: Array<Record<string, unknown>>;
      status?: Array<Record<string, unknown>>;
    }>(`${baseUrl}/conditionsdiseases.json`),
    fetchJson<{ action?: Array<Record<string, unknown>> }>(`${baseUrl}/actions.json`),
  ]);

  const pushSimple = (
    list: Array<Record<string, unknown>> | undefined,
    category: DndEntry["category"],
    extra?: (o: Record<string, unknown>) => Partial<DndEntry>,
  ) => {
    for (const o of list ?? []) {
      if (o["_copy"]) continue;
      const source = String(o["source"] ?? "");
      if (source.startsWith("UA")) continue;
      const edition = detectEdition(o, source);
      const { name, nameEn, nameZh } = makeNamePair(o, lang, zhMap);
      const ex = extra?.(o) ?? {};
      const rendered =
        category === "item" ? renderItem(o) : renderGeneric(o, ex.summary);
      out.push({
        category,
        edition,
        lang,
        source,
        name: ex.name ?? name,
        name_en: ex.name_en ?? nameEn,
        name_zh: ex.name_zh !== undefined ? ex.name_zh : nameZh,
        level: null,
        school: null,
        cr: null,
        cr_num: null,
        monster_type: null,
        rarity: ex.rarity ?? null,
        classes: null,
        summary: rendered.summary,
        body: rendered.body || rendered.summary,
      });
    }
  };

  pushSimple(races?.race, "species");
  pushSimple(
    (races?.subrace ?? []).filter((sr) => typeof sr["name"] === "string" && sr["name"]),
    "species",
    (o) => {
      const raceName = String(o["raceName"] ?? "");
      const subName = stripTags(String(o["name"] ?? ""));
      const full = raceName && !subName.toLowerCase().includes(raceName.toLowerCase())
        ? `${subName} (${raceName})`
        : subName;
      return { name: full, name_en: full };
    },
  );
  pushSimple(feats?.feat, "feat");
  pushSimple(backgrounds?.background, "background");
  pushSimple([...(items?.item ?? []), ...(baseItems?.baseitem ?? [])], "item", (o) => ({
    rarity: typeof o["rarity"] === "string" ? o["rarity"] : null,
  }));
  pushSimple(
    [...(conds?.condition ?? []), ...(conds?.disease ?? []), ...(conds?.status ?? [])],
    "condition",
  );
  pushSimple(actions?.action, "action");

  log(`[sync:${lang}] total entries: ${out.length}`);
  return out;
}

/** Download 5etools JSON from configured ZH + EN sources and build SQLite FTS5 DB atomically. */
export async function syncDatabase(
  config: AppConfig,
  log: (msg: string) => void = (m) => console.error(m),
): Promise<{ total: number; zhCount: number; enCount: number }> {
  const tmpPath = `${config.dbPath}.tmp`;
  if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });

  const zhMap = new Map<string, string>();
  log(`Syncing Traditional Chinese (2014) from ${config.zhSourceUrl} ...`);
  const zhEntries = await loadSourceDataset(config.zhSourceUrl, "zh", zhMap, log);

  log(`Syncing English (2014 + 2024) from ${config.enSourceUrl} ...`);
  const enEntries = await loadSourceDataset(config.enSourceUrl, "en", zhMap, log);

  const db = new DndDb(tmpPath, false);
  try {
    db.insertBatch(zhEntries);
    db.insertBatch(enEntries);
    db.rebuildFts();
    db.setMeta("synced_at", new Date().toISOString());
    db.setMeta("zh_source_url", config.zhSourceUrl);
    db.setMeta("en_source_url", config.enSourceUrl);
    db.setMeta("zh_count", String(zhEntries.length));
    db.setMeta("en_count", String(enEntries.length));
  } finally {
    db.close();
  }

  renameSync(tmpPath, config.dbPath);
  const total = zhEntries.length + enEntries.length;
  log(`Sync complete: ${total} entries written to ${config.dbPath}`);
  return { total, zhCount: zhEntries.length, enCount: enEntries.length };
}
