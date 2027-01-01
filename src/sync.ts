import { existsSync, renameSync, rmSync } from "node:fs";
import * as OpenCC from "opencc-js";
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
  setFormatContext,
  stripTags,
} from "./format.js";
import type { DndEntry, Edition, Lang } from "./types.js";

const HAS_CJK_RE = /[\u4e00-\u9fff]/;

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
  alignTo2014 = false,
): { name: string; nameEn: string; nameZh: string | null; altZh?: string } {
  const rawName = stripTags(String(obj["name"] ?? "")).trim();
  const engName =
    typeof obj["ENG_name"] === "string" && obj["ENG_name"].trim()
      ? obj["ENG_name"].trim()
      : null;

  if (lang === "zh") {
    const nameEn = engName ?? rawName;
    const key = nameEn.toLowerCase();

    if (alignTo2014) {
      // Always follow 2014 pingstudio translation when available
      const canonical2014 = zhMap.get(key);
      if (canonical2014 && HAS_CJK_RE.test(canonical2014)) {
        const altZh = rawName !== canonical2014 && HAS_CJK_RE.test(rawName) ? rawName : undefined;
        return { name: canonical2014, nameEn, nameZh: canonical2014, altZh };
      }
      // 2024-only (or untranslated in 2014): use converted kiwee name and register it for EN linking
      if (engName && HAS_CJK_RE.test(rawName)) {
        zhMap.set(key, rawName);
      }
      return {
        name: rawName,
        nameEn,
        nameZh: HAS_CJK_RE.test(rawName) ? rawName : null,
      };
    }

    if (engName && rawName !== engName && HAS_CJK_RE.test(rawName)) {
      zhMap.set(key, rawName);
    }
    return {
      name: rawName,
      nameEn,
      nameZh: HAS_CJK_RE.test(rawName) ? rawName : zhMap.get(key) ?? null,
    };
  }
  const nameEn = rawName;
  const nameZh = zhMap.get(nameEn.toLowerCase()) ?? null;
  return { name: nameEn, nameEn, nameZh };
}

interface LoadDatasetOptions {
  baseUrl: string;
  lang: Lang;
  zhMap: Map<string, string>;
  log: (msg: string) => void;
  editionFilter?: Edition;
  alignTo2014?: boolean;
  label?: string;
}

async function loadSourceDataset(opts: LoadDatasetOptions): Promise<DndEntry[]> {
  const { baseUrl, lang, zhMap, log, editionFilter, alignTo2014 = false } = opts;
  const tag = opts.label ?? lang;
  const out: DndEntry[] = [];
  const keepEdition = (ed: Edition) => !editionFilter || ed === editionFilter;
  const withAlt = (summary: string, altZh?: string) =>
    altZh ? `${summary} (2024譯名: ${altZh})` : summary;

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
    const files = Object.entries(spellIdx).filter(
      ([src]) => !src.startsWith("UA") && (editionFilter !== "2024" || SOURCES_2024.has(src)),
    );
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
        if (!keepEdition(edition)) continue;
        const { name, nameEn, nameZh, altZh } = makeNamePair(s, lang, zhMap, alignTo2014);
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
          summary: withAlt(summary, altZh),
          body: fullBody,
        });
      }
    }
    log(`[sync:${tag}] spells: ${out.filter((e) => e.category === "spell").length}`);
  }

  // 2. Bestiary (Monsters)
  const bestiaryIdx = await fetchJson<Record<string, string>>(`${baseUrl}/bestiary/index.json`);
  if (bestiaryIdx) {
    const files = Object.entries(bestiaryIdx).filter(
      ([src]) => !src.startsWith("UA") && (editionFilter !== "2024" || SOURCES_2024.has(src)),
    );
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
        if (!keepEdition(edition)) continue;
        const { name, nameEn, nameZh, altZh } = makeNamePair(m, lang, zhMap, alignTo2014);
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
          summary: withAlt(summary, altZh),
          body,
        });
      }
    }
    log(`[sync:${tag}] monsters: ${out.filter((e) => e.category === "monster").length}`);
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
        if (!keepEdition(edition)) continue;
        const { name, nameEn, nameZh, altZh } = makeNamePair(c, lang, zhMap, alignTo2014);
        const hd = (c["hd"] as { faces?: number } | undefined)?.faces;
        const summary = withAlt(`Class | Hit Die: d${hd ?? "?"} | Source: ${source}`, altZh);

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
        if (!keepEdition(edition)) continue;
        const { name, nameEn, nameZh, altZh } = makeNamePair(sc, lang, zhMap, alignTo2014);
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

        const summary = withAlt(`${className} Subclass | Source: ${source}`, altZh);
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
      `[sync:${tag}] classes/subclasses: ${out.filter((e) => e.category === "class" || e.category === "subclass").length}`,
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
      if (!keepEdition(edition)) continue;
      const { name, nameEn, nameZh, altZh } = makeNamePair(o, lang, zhMap, alignTo2014);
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
        summary: withAlt(rendered.summary, altZh),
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

  log(`[sync:${tag}] total entries: ${out.length}`);
  return out;
}

/** Download 5etools JSON from configured ZH (2014 + 2024 aligned) + EN sources and build SQLite FTS5 DB atomically. */
export async function syncDatabase(
  config: AppConfig,
  log: (msg: string) => void = (m) => console.error(m),
): Promise<{ total: number; zhCount: number; enCount: number }> {
  const tmpPath = `${config.dbPath}.tmp`;
  if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });

  const zhMap = new Map<string, string>();
  const cnToTw = OpenCC.Converter({ from: "cn", to: "twp" });

  // 1. 2014 Traditional Chinese (canonical terminology baseline)
  setFormatContext({});
  log(`Syncing 2014 Traditional Chinese from ${config.zhSourceUrl} ...`);
  const zh2014Entries = await loadSourceDataset({
    baseUrl: config.zhSourceUrl,
    lang: "zh",
    zhMap,
    log,
    label: "zh-2014",
  });

  // Snapshot canonical 2014 Traditional Chinese terms for inline tag alignment
  const canonical2014Terms = new Map(zhMap);

  // 2. 2024 Chinese from kiwee, converted cn→twp and aligned to 2014 Traditional Chinese terms
  let zh2024Entries: DndEntry[] = [];
  if (config.zh2024SourceUrl) {
    setFormatContext({
      zhTermMap: canonical2014Terms,
      convertText: cnToTw,
    });
    log(`Syncing 2024 Chinese (cn→twp + 2014-aligned) from ${config.zh2024SourceUrl} ...`);
    zh2024Entries = await loadSourceDataset({
      baseUrl: config.zh2024SourceUrl,
      lang: "zh",
      zhMap,
      log,
      editionFilter: "2024",
      alignTo2014: true,
      label: "zh-2024",
    });
  }

  // 3. 2014 + 2024 English
  setFormatContext({});
  log(`Syncing English (2014 + 2024) from ${config.enSourceUrl} ...`);
  const enEntries = await loadSourceDataset({
    baseUrl: config.enSourceUrl,
    lang: "en",
    zhMap,
    log,
    label: "en",
  });

  const zhCount = zh2014Entries.length + zh2024Entries.length;
  const db = new DndDb(tmpPath, false);
  try {
    db.insertBatch(zh2014Entries);
    db.insertBatch(zh2024Entries);
    db.insertBatch(enEntries);
    db.rebuildFts();
    db.setMeta("synced_at", new Date().toISOString());
    db.setMeta("zh_source_url", config.zhSourceUrl);
    db.setMeta("zh_2024_source_url", config.zh2024SourceUrl);
    db.setMeta("en_source_url", config.enSourceUrl);
    db.setMeta("zh_count", String(zhCount));
    db.setMeta("en_count", String(enEntries.length));
  } finally {
    db.close();
  }

  renameSync(tmpPath, config.dbPath);
  const total = zhCount + enEntries.length;
  log(`Sync complete: ${total} entries written to ${config.dbPath}`);
  return { total, zhCount, enCount: enEntries.length };
}
