# dnd-5e-mcp

A lightweight, bilingual (**Traditional Chinese 繁體中文 + English**) Model Context Protocol (MCP) server for **D&D 5e (2014 & 2024)**.

- **Dual transport:** Native **Streamable HTTP** (`POST /mcp`, no auth needed) for web/cloud agents like Clio, plus **`--stdio`** for local desktop clients (Claude Desktop, Cursor, etc.).
- **Zero copyrighted game data in git:** Data is fetched on demand via `npm run sync` (or automatically on first startup when `SYNC_ON_START=true`) into a local SQLite FTS5 index (`data/dnd.db`).
- **Lean 6-tool surface:** Designed to keep prompt token overhead low while covering full lookup, 2014 vs. 2024 comparison, dice rolling, and encounter math.

---

## Tools

| Tool | Purpose |
| --- | --- |
| `search_dnd` | Bilingual (繁體中文 / English) search across spells, monsters, classes, subclasses, species, feats, backgrounds, items, conditions, and actions, filterable by `edition` (`2014` \| `2024` \| `both`), `lang`, `source`, `level`, `school`, `class_name` (supports English or Chinese class names like `Wizard` / `法師`), `cr_min`/`cr_max`, `monster_type`, `rarity`. Supports `include_details: true` for full formatted entries/stat blocks and `limit`/`offset` pagination with total count and next-page hints. |
| `get_entry` | Full formatted Markdown details / stat block for any entry by Traditional Chinese or English name. |
| `compare_editions` | Side-by-side **2014 (繁中 + EN)** vs **2024 (繁中 + EN, `XPHB`/`XMM`/`XDMG`)** comparison for any spell, monster, feat, class, species, item, or rule. |
| `list_sources` | Lists indexed sourcebooks, entry counts by category/edition/language, and last sync timestamp. |
| `roll_dice` | Cryptographic RNG dice roller (`1d20+5`, `4d6kh3`, `2d20kl1`, `8d6+2d4+3`). |
| `calc_encounter` | Encounter difficulty & XP budget calculator for both **2014 DMG** (with multipliers) and **2024 DMG** (flat XP budgets). |

---

## Quick Start

### Requirements
- **Node.js >= 22.5** (uses built-in `node:sqlite` + FTS5; no native build tools required)

### Local development / Streamable HTTP
```bash
npm install
npm run sync      # Downloads & indexes 5etools JSON into ./data/dnd.db
npm run build
npm start         # Serves Streamable HTTP at http://0.0.0.0:8787/mcp
```

### Local stdio (Claude Desktop / Cursor)
```json
{
  "mcpServers": {
    "dnd-5e": {
      "command": "node",
      "args": ["/absolute/path/to/dnd-5e-mcp/dist/index.js", "--stdio"],
      "env": {
        "DATA_DIR": "/absolute/path/to/dnd-5e-mcp/data"
      }
    }
  }
}
```

### Docker + Caddy (for Clio / remote clients)
```bash
docker compose up -d --build
```
On first boot, if `/data/dnd.db` does not exist, the container syncs automatically and persists it on the `dnd-data` volume.

Example Caddy site (`/etc/caddy/sites/dnd-mcp.caddy`):
```caddy
dnd-mcp.example.com {
    reverse_proxy 127.0.0.1:8787
}
```
Then in **Clio → Settings → Apps → MCP servers → Add server**, paste `https://dnd-mcp.example.com/mcp` and click **Connect** (no auth required).

---

## How Bilingual 2014 + 2024 Alignment Works

During `npm run sync`, the server builds a unified SQLite FTS5 index across three sources:

1. **2014 繁體中文 (`ZH_SOURCE_URL`):** Indexed first as the canonical Traditional Chinese terminology baseline (`ENG_name` → 2014 繁中 name).
2. **2024 繁體中文 (`ZH_2024_SOURCE_URL`):** Only 2024 entries (`XPHB`, `XMM`, `XDMG`, etc.) are pulled, converted from Simplified to Traditional Chinese (`opencc-js` `cn→twp`), and aligned to 2014 terminology:
   - If an entry's `ENG_name` exists in 2014, its primary title follows the 2014 繁中 name (e.g. `Acid Splash` → `酸液濺爆`, `Frightened` → `恐懼`), with any differing 2024 alias preserved in the summary for search.
   - Inline 5etools reference tags (`{@condition}`, `{@action}`, `{@spell}`, `{@item}`, etc.) automatically resolve to the 2014 繁中 term when available.
   - 2024-only content (e.g. `Abjurer` → `防護師`, `Study` → `研究`) uses the converted 2024 Traditional Chinese text.
3. **2014 + 2024 English (`EN_SOURCE_URL`):** Indexed with `name_zh` linked from the Chinese map so searching in Traditional Chinese or English matches both editions.

---

## Configuration

See [`.env.example`](.env.example):

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8787` | HTTP listen port |
| `HOST` | `0.0.0.0` | HTTP bind address |
| `DATA_DIR` | `./data` | Directory holding `dnd.db` |
| `SYNC_ON_START` | `true` | Auto-run sync on startup if `dnd.db` is missing |
| `ZH_SOURCE_URL` | `https://5eclone.pingstudio.tw/data` | 5etools-compatible 2014 Traditional Chinese JSON base URL |
| `ZH_2024_SOURCE_URL` | `https://5e.kiwee.top/data` | 5etools-compatible 2024 Chinese JSON base URL (converted to Traditional Chinese via `opencc-js` and aligned to 2014 terms) |
| `EN_SOURCE_URL` | `https://raw.githubusercontent.com/5etools-mirror-3/5etools-src/main/data` | 5etools-compatible English (2014 + 2024) JSON base URL |

---

## Data Sources & Credits

This project **does not bundle or redistribute** D&D game data. All game reference data is fetched locally by the user at sync time from community-maintained open-source 5etools datasets:

- **[5e.tools](https://5e.tools/)** & **[5etools-mirror-3/5etools-src](https://github.com/5etools-mirror-3/5etools-src)** — English 5e (2014 & 2024) structured JSON schema and dataset.
- **[FVTT-CN / 5etools](https://github.com/fvtt-cn/5etools)** — Chinese 5etools localization project.
- **[5eclone.pingstudio.tw](https://5eclone.pingstudio.tw/5etools.html)** — Traditional Chinese (繁體中文) 2014 5etools mirror based on FVTT-CN.
- **[5e.kiwee.top](https://5e.kiwee.top/)** (`tjliqy`) — Chinese 5etools mirror with 2024 (`XPHB`/`XMM`/`XDMG`) translations (converted to Traditional Chinese and aligned to 2014 terminology during sync).

Dungeons & Dragons and related trademarks belong to Wizards of the Coast LLC. This project is an independent, unofficial tool licensed under the [MIT License](LICENSE).
