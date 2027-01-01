import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DndDb } from "./db.js";
import { calculateEncounter } from "./tools/encounter.js";
import { rollDice } from "./tools/dice.js";
import { CATEGORIES, type DndEntry } from "./types.js";

function formatEntryHeader(e: DndEntry): string {
  const bilingual =
    e.name_zh && e.name_zh !== e.name_en
      ? `${e.name_zh} / ${e.name_en}`
      : e.name;
  return `## ${bilingual} [${e.category} | ${e.edition} | ${e.source} | ${e.lang}]`;
}

export function createMcpServer(db: DndDb): McpServer {
  const server = new McpServer({
    name: "dnd-5e-mcp",
    version: "0.1.0",
  });

  // 1. search_dnd
  server.tool(
    "search_dnd",
    "Search D&D 5e (2014 & 2024) rules, spells, monsters, classes, subclasses, species, feats, backgrounds, items, conditions, and actions in Traditional Chinese (繁體中文) or English.",
    {
      query: z.string().optional().describe("Search text in Traditional Chinese or English (e.g. '火球術', 'Fireball', 'Goblin')"),
      category: z.enum(CATEGORIES).optional().describe("Filter by content category"),
      edition: z.enum(["2014", "2024", "both"]).default("both").describe("Filter by 5e edition"),
      lang: z.enum(["zh", "en", "both"]).default("both").describe("Filter by language ('zh' = 繁體中文, 'en' = English)"),
      source: z.string().optional().describe("Sourcebook code (e.g. 'PHB', 'XPHB', 'MM', 'XMM', 'XGE', 'TCE')"),
      level: z.number().int().min(0).max(9).optional().describe("Spell level (0 for cantrip, 1–9)"),
      school: z.string().optional().describe("Spell school (e.g. 'Evocation', '塑能')"),
      class_name: z.string().optional().describe("Class name filter for spells or subclasses (e.g. 'Wizard')"),
      cr_min: z.number().min(0).max(30).optional().describe("Minimum monster CR"),
      cr_max: z.number().min(0).max(30).optional().describe("Maximum monster CR"),
      monster_type: z.string().optional().describe("Monster creature type (e.g. 'dragon', 'undead')"),
      rarity: z.string().optional().describe("Magic item rarity (e.g. 'rare', 'legendary')"),
      include_details: z
        .boolean()
        .default(false)
        .describe("If true, return full formatted details/stat blocks for every matching entry instead of 1-line summaries (capped at 15 results per page)"),
      limit: z.number().int().min(1).max(50).default(15).describe("Max results per page"),
      offset: z.number().int().min(0).default(0).describe("Number of results to skip for pagination"),
    },
    async (args) => {
      const effectiveLimit = args.include_details ? Math.min(args.limit, 15) : args.limit;
      const { items: results, total, hasMore } = db.search({
        query: args.query,
        category: args.category,
        edition: args.edition,
        lang: args.lang,
        source: args.source,
        level: args.level,
        school: args.school,
        className: args.class_name,
        crMin: args.cr_min,
        crMax: args.cr_max,
        monsterType: args.monster_type,
        rarity: args.rarity,
        limit: effectiveLimit,
        offset: args.offset,
      });

      if (results.length === 0) {
        return {
          content: [
            {
              type: "text",
              text:
                args.offset > 0 && total > 0
                  ? `No more results at offset=${args.offset} (total matching entries: ${total}).`
                  : "No matching D&D 5e entries found.",
            },
          ],
        };
      }

      const start = args.offset + 1;
      const end = args.offset + results.length;
      const nextHint = hasMore
        ? ` — pass \`offset=${end}\` to fetch the next page`
        : "";
      const header = `Showing ${start}–${end} of ${total} result(s)${nextHint}:`;

      if (args.include_details) {
        const blocks = results.map((e) => `${formatEntryHeader(e)}\n\n${e.body}`);
        return {
          content: [
            {
              type: "text",
              text: `${header}\n\n${blocks.join("\n\n---\n\n")}`,
            },
          ],
        };
      }

      const lines = results.map((e) => {
        const label =
          e.name_zh && e.name_zh !== e.name_en ? `${e.name_zh} (${e.name_en})` : e.name;
        return `- **${label}** \`[${e.category} | ${e.edition} | ${e.source} | ${e.lang}]\` — ${e.summary}`;
      });
      return {
        content: [
          {
            type: "text",
            text: `${header}\n\n${lines.join("\n")}`,
          },
        ],
      };
    },
  );

  // 2. get_entry
  server.tool(
    "get_entry",
    "Get the full formatted rules/stat block for a specific D&D 5e spell, monster, class, subclass, species, feat, background, item, condition, or action by Traditional Chinese or English name.",
    {
      name: z.string().describe("Entry name in Traditional Chinese or English (e.g. '火球術' or 'Fireball')"),
      category: z.enum(CATEGORIES).optional().describe("Optional category to disambiguate"),
      edition: z.enum(["2014", "2024", "both"]).default("both").describe("Edition to retrieve"),
      lang: z.enum(["zh", "en", "both"]).default("both").describe("Language preference"),
      source: z.string().optional().describe("Optional sourcebook code (e.g. 'PHB', 'XPHB')"),
    },
    async (args) => {
      const entries = db.getEntry({
        name: args.name,
        category: args.category,
        edition: args.edition,
        lang: args.lang,
        source: args.source,
      });
      if (entries.length === 0) {
        return {
          content: [{ type: "text", text: `No entry found for "${args.name}".` }],
        };
      }
      const text = entries
        .map((e) => `${formatEntryHeader(e)}\n\n${e.body}`)
        .join("\n\n---\n\n");
      return { content: [{ type: "text", text }] };
    },
  );

  // 3. compare_editions
  server.tool(
    "compare_editions",
    "Compare the 2014 (Traditional Chinese + English) and 2024 (XPHB/XMM/XDMG) versions of a spell, monster, feat, class, species, item, or rule side by side.",
    {
      name: z.string().describe("Name in Traditional Chinese or English (e.g. '火球術', 'Counterspell', 'Grappled')"),
      category: z.enum(CATEGORIES).optional().describe("Optional category to disambiguate"),
    },
    async (args) => {
      const { ed2014, ed2024 } = db.compareEditions(args.name, args.category);
      if (ed2014.length === 0 && ed2024.length === 0) {
        return {
          content: [{ type: "text", text: `No 2014 or 2024 entries found for "${args.name}".` }],
        };
      }

      const blocks: string[] = [];
      blocks.push("# 2014 Edition");
      if (ed2014.length === 0) {
        blocks.push("*No 2014 entry found.*");
      } else {
        // Prefer zh + en pair (max 2)
        const zh = ed2014.find((e) => e.lang === "zh");
        const en = ed2014.find((e) => e.lang === "en");
        for (const e of [zh, en].filter((x): x is DndEntry => Boolean(x))) {
          blocks.push(`${formatEntryHeader(e)}\n\n${e.body}`);
        }
      }

      blocks.push("\n---\n\n# 2024 Edition");
      if (ed2024.length === 0) {
        blocks.push("*No 2024 entry found.*");
      } else {
        for (const e of ed2024.slice(0, 2)) {
          blocks.push(`${formatEntryHeader(e)}\n\n${e.body}`);
        }
      }

      return { content: [{ type: "text", text: blocks.join("\n\n") }] };
    },
  );

  // 4. list_sources
  server.tool(
    "list_sources",
    "Show indexed D&D 5e sourcebooks, entry counts by category/edition/language, and last sync timestamp.",
    {},
    async () => {
      const { meta, byCategory, sources } = db.getStats();
      const catLines = byCategory.map(
        (r) => `| ${r.category} | ${r.edition} | ${r.lang} | ${r.count} |`,
      );
      const srcLines = sources
        .slice(0, 30)
        .map((r) => `- \`${r.source}\` (${r.edition}, ${r.lang}): ${r.count}`);
      const text = [
        `### Index Metadata`,
        `- **Synced at:** ${meta["synced_at"] ?? "unknown"}`,
        `- **ZH 2014 source:** ${meta["zh_source_url"] ?? "unknown"}`,
        `- **ZH 2024 source:** ${meta["zh_2024_source_url"] ?? "none"} (total ZH: ${meta["zh_count"] ?? "?"} entries)`,
        `- **EN source:** ${meta["en_source_url"] ?? "unknown"} (${meta["en_count"] ?? "?"} entries)`,
        "",
        `### Counts by Category`,
        `| Category | Edition | Lang | Count |`,
        `| --- | --- | --- | --- |`,
        ...catLines,
        "",
        `### Top Sourcebooks`,
        ...srcLines,
      ].join("\n");
      return { content: [{ type: "text", text }] };
    },
  );

  // 5. roll_dice
  server.tool(
    "roll_dice",
    "Roll dice using cryptographic RNG. Supports standard notation like '1d20+5', '4d6kh3', '2d20kl1', '8d6+2d4+3'.",
    {
      expression: z.string().describe("Dice expression (e.g. '4d6kh3', '2d20kh1+7', '8d6')"),
      label: z.string().optional().describe("Optional roll label (e.g. 'Fireball damage', 'Stealth check')"),
    },
    async (args) => {
      const res = rollDice(args.expression);
      const prefix = args.label ? `**${args.label}:** ` : "";
      return {
        content: [{ type: "text", text: `${prefix}${res.breakdown}` }],
      };
    },
  );

  // 6. calc_encounter
  server.tool(
    "calc_encounter",
    "Calculate D&D 5e encounter difficulty and XP budgets using either 2014 DMG rules (with monster-count multipliers) or 2024 DMG rules (flat XP budgets).",
    {
      edition: z.enum(["2014", "2024"]).default("2024").describe("Ruleset to use ('2014' or '2024')"),
      party_levels: z
        .array(z.number().int().min(1).max(20))
        .min(1)
        .describe("Level of each player character (e.g. [5, 5, 5, 5])"),
      monster_crs: z
        .array(z.string())
        .describe("Challenge Rating of each monster (e.g. ['3', '1/2', '1/2'])"),
    },
    async (args) => {
      const text = calculateEncounter({
        edition: args.edition,
        partyLevels: args.party_levels,
        monsterCrs: args.monster_crs,
      });
      return { content: [{ type: "text", text }] };
    },
  );

  return server;
}
