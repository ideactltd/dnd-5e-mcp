// Clean 5etools tag stripping and Markdown rendering for spells, monsters,
// classes, items, feats, species, backgrounds, conditions, and actions.

const SPELL_SCHOOLS: Record<string, string> = {
  A: "Abjuration (防護)",
  C: "Conjuration (咒法)",
  D: "Divination (預言)",
  E: "Enchantment (惑控)",
  V: "Evocation (塑能)",
  I: "Illusion (幻術)",
  N: "Necromancy (死靈)",
  T: "Transmutation (變化)",
};

const SIZES: Record<string, string> = {
  T: "Tiny",
  S: "Small",
  M: "Medium",
  L: "Large",
  H: "Huge",
  G: "Gargantuan",
};

const ALIGNABLE_TAGS = new Set([
  "condition",
  "action",
  "spell",
  "item",
  "feat",
  "creature",
  "race",
  "background",
  "status",
  "disease",
]);

let activeZhTermMap: Map<string, string> | null = null;
let activeTextConverter: ((s: string) => string) | null = null;

/** Configure optional 2014-term alignment and Simplified→Traditional conversion during sync. */
export function setFormatContext(ctx: {
  zhTermMap?: Map<string, string> | null;
  convertText?: ((s: string) => string) | null;
}): void {
  activeZhTermMap = ctx.zhTermMap ?? null;
  activeTextConverter = ctx.convertText ?? null;
}

/** Strip 5etools inline tags like {@dice 8d6}, {@spell fireball|phb}, {@hit 5}, {@dc 15}. */
export function stripTags(text: string): string {
  if (!text) return "";
  let out = text;
  // Iteratively resolve nested tags (up to 4 passes)
  for (let pass = 0; pass < 4; pass++) {
    const next = out.replace(/\{@([a-zA-Z0-9]+)(?:\s+([^{}]+))?\}/g, (_m, tag: string, payload?: string) => {
      const p = (payload ?? "").trim();
      const parts = p.split("|");
      const first = parts[0] ?? "";
      const display = parts[2] || first;
      if (activeZhTermMap && ALIGNABLE_TAGS.has(tag)) {
        const aligned = activeZhTermMap.get(first.toLowerCase());
        if (aligned) return aligned;
      }
      switch (tag) {
        case "hit":
          return `${first.startsWith("-") ? "" : "+"}${first}`;
        case "dc":
          return `DC ${first}`;
        case "h":
          return "*Hit:* ";
        case "m":
          return "*Miss:* ";
        case "atk": {
          const map: Record<string, string> = {
            mw: "Melee Weapon Attack",
            rw: "Ranged Weapon Attack",
            ms: "Melee Spell Attack",
            rs: "Ranged Spell Attack",
            m: "Melee Attack",
            r: "Ranged Attack",
          };
          return `*${first
            .split(",")
            .map((k) => map[k.trim()] ?? k.trim())
            .join(" or ")}:*`;
        }
        case "atkr": {
          const map: Record<string, string> = {
            m: "Melee Attack Roll",
            r: "Ranged Attack Roll",
            "m,r": "Melee or Ranged Attack Roll",
          };
          return `*${map[first] ?? "Attack Roll"}:*`;
        }
        case "actSave":
          return `*${first.toUpperCase()} Saving Throw:*`;
        case "actSaveFail":
          return "*Failure:*";
        case "actSaveSuccess":
          return "*Success:*";
        case "actSaveFailBy":
          return `*Failure by ${first} or more:*`;
        case "actTrigger":
          return "*Trigger:*";
        case "actResponse":
          return "*Response:*";
        case "recharge":
          return first ? `(Recharge ${first}–6)` : "(Recharge 6)";
        case "dice":
        case "damage":
        case "scaledice":
        case "scaledamage":
          return parts[2] || first;
        case "b":
          return `**${first}**`;
        case "i":
          return `*${first}*`;
        case "filter":
          return first;
        default:
          return display;
      }
    });
    if (next === out) break;
    out = next;
  }
  const cleaned = out.replace(/\s+\n/g, "\n").trim();
  return activeTextConverter ? activeTextConverter(cleaned) : cleaned;
}

/** Recursively render 5etools `entries` arrays/objects into clean Markdown. */
export function renderEntries(entries: unknown, depth = 0): string {
  if (entries == null) return "";
  if (typeof entries === "string") return stripTags(entries);
  if (Array.isArray(entries)) {
    return entries
      .map((item) => renderEntries(item, depth))
      .filter(Boolean)
      .join("\n\n");
  }
  if (typeof entries === "object") {
    const obj = entries as Record<string, unknown>;
    const type = obj["type"];
    if (type === "list" && Array.isArray(obj["items"])) {
      return obj["items"]
        .map((it) => {
          if (typeof it === "string") return `- ${stripTags(it)}`;
          if (it && typeof it === "object") {
            const io = it as Record<string, unknown>;
            const name = io["name"] ? `**${stripTags(String(io["name"]))}** ` : "";
            const body = io["entry"]
              ? renderEntries(io["entry"], depth + 1)
              : renderEntries(io["entries"], depth + 1);
            return `- ${name}${body}`;
          }
          return "";
        })
        .filter(Boolean)
        .join("\n");
    }
    if (type === "table" && Array.isArray(obj["rows"])) {
      const caption = obj["caption"] ? `**${stripTags(String(obj["caption"]))}**\n\n` : "";
      const labels = Array.isArray(obj["colLabels"])
        ? (obj["colLabels"] as unknown[]).map((c) => stripTags(String(c)))
        : [];
      const rows = (obj["rows"] as unknown[]).map((r) => {
        const cells = Array.isArray(r)
          ? r
          : r && typeof r === "object" && Array.isArray((r as Record<string, unknown>)["row"])
            ? ((r as Record<string, unknown>)["row"] as unknown[])
            : [];
        return `| ${cells.map((c) => renderEntries(c, depth + 1).replace(/\n+/g, " ")).join(" | ")} |`;
      });
      if (labels.length > 0) {
        const header = `| ${labels.join(" | ")} |`;
        const sep = `| ${labels.map(() => "---").join(" | ")} |`;
        return `${caption}${header}\n${sep}\n${rows.join("\n")}`;
      }
      return `${caption}${rows.join("\n")}`;
    }
    const heading = obj["name"]
      ? `${"#".repeat(Math.min(4, depth + 3))} ${stripTags(String(obj["name"]))}\n\n`
      : "";
    const inner = obj["entries"]
      ? renderEntries(obj["entries"], depth + 1)
      : obj["entry"]
        ? renderEntries(obj["entry"], depth + 1)
        : "";
    return `${heading}${inner}`.trim();
  }
  return String(entries);
}

export function schoolName(code: string | undefined): string | null {
  if (!code) return null;
  return SPELL_SCHOOLS[code] ?? code;
}

export function parseCr(raw: unknown): { cr: string | null; crNum: number | null } {
  if (raw == null) return { cr: null, crNum: null };
  const s =
    typeof raw === "string"
      ? raw
      : typeof raw === "object" && typeof (raw as Record<string, unknown>)["cr"] === "string"
        ? String((raw as Record<string, unknown>)["cr"])
        : null;
  if (!s) return { cr: null, crNum: null };
  if (s.includes("/")) {
    const [a, b] = s.split("/").map(Number);
    return { cr: s, crNum: b ? a / b : null };
  }
  const n = Number(s);
  return { cr: s, crNum: Number.isFinite(n) ? n : null };
}

export function extractMonsterType(raw: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === "string") return raw.toLowerCase();
  if (typeof raw === "object") {
    const t = (raw as Record<string, unknown>)["type"];
    if (typeof t === "string") return t.toLowerCase();
    if (t && typeof t === "object" && Array.isArray((t as Record<string, unknown>)["choose"])) {
      return ((t as Record<string, unknown>)["choose"] as string[]).join("/").toLowerCase();
    }
  }
  return null;
}

function formatTime(time: unknown): string {
  if (!Array.isArray(time)) return "";
  return time
    .map((t: Record<string, unknown>) => {
      const cond = t["condition"] ? ` (${stripTags(String(t["condition"]))})` : "";
      return `${t["number"] ?? ""} ${t["unit"] ?? ""}${cond}`.trim();
    })
    .join(", ");
}

function formatRange(range: unknown): string {
  if (!range || typeof range !== "object") return "";
  const r = range as Record<string, unknown>;
  const dist = r["distance"] as Record<string, unknown> | undefined;
  if (!dist) return String(r["type"] ?? "");
  const amount = dist["amount"] != null ? `${dist["amount"]} ` : "";
  return `${amount}${dist["type"] ?? ""}`.trim();
}

function formatComponents(comp: unknown): string {
  if (!comp || typeof comp !== "object") return "";
  const c = comp as Record<string, unknown>;
  const parts: string[] = [];
  if (c["v"]) parts.push("V");
  if (c["s"]) parts.push("S");
  if (c["m"]) {
    const mText =
      typeof c["m"] === "string"
        ? c["m"]
        : typeof c["m"] === "object" && (c["m"] as Record<string, unknown>)["text"]
          ? String((c["m"] as Record<string, unknown>)["text"])
          : "";
    parts.push(mText ? `M (${stripTags(mText)})` : "M");
  }
  return parts.join(", ");
}

function formatDuration(dur: unknown): string {
  if (!Array.isArray(dur)) return "";
  return dur
    .map((d: Record<string, unknown>) => {
      const conc = d["concentration"] ? "Concentration, up to " : "";
      if (d["type"] === "instant") return "Instantaneous";
      if (d["type"] === "permanent") return "Until dispelled / Permanent";
      if (d["type"] === "special") return "Special";
      const inner = d["duration"] as Record<string, unknown> | undefined;
      if (inner) {
        return `${conc}${inner["amount"] ?? ""} ${inner["type"] ?? ""}`.trim();
      }
      return `${conc}${d["type"] ?? ""}`.trim();
    })
    .join("; ");
}

export function renderSpell(s: Record<string, unknown>): { summary: string; body: string } {
  const level = typeof s["level"] === "number" ? s["level"] : 0;
  const school = schoolName(typeof s["school"] === "string" ? s["school"] : undefined) ?? "";
  const lvlText = level === 0 ? "Cantrip" : `Level ${level}`;
  const time = formatTime(s["time"]);
  const range = formatRange(s["range"]);
  const comp = formatComponents(s["components"]);
  const dur = formatDuration(s["duration"]);
  const summary = `${lvlText} ${school} | ${time} | ${range} | ${dur}`.trim();

  const lines: string[] = [
    `**Level:** ${lvlText}  |  **School:** ${school}`,
    `**Casting Time:** ${time || "-"}  |  **Range:** ${range || "-"}`,
    `**Components:** ${comp || "-"}  |  **Duration:** ${dur || "-"}`,
    "",
    renderEntries(s["entries"]),
  ];
  if (s["entriesHigherLevel"]) {
    lines.push("", renderEntries(s["entriesHigherLevel"]));
  }
  return { summary, body: lines.join("\n").trim() };
}

function formatAc(ac: unknown): string {
  if (!Array.isArray(ac)) return String(ac ?? "-");
  return ac
    .map((x) => {
      if (typeof x === "number") return String(x);
      if (x && typeof x === "object") {
        const o = x as Record<string, unknown>;
        const from = Array.isArray(o["from"]) ? ` (${(o["from"] as string[]).map(stripTags).join(", ")})` : "";
        return `${o["ac"] ?? ""}${from}`;
      }
      return "";
    })
    .filter(Boolean)
    .join(", ");
}

function formatHp(hp: unknown): string {
  if (!hp || typeof hp !== "object") return String(hp ?? "-");
  const h = hp as Record<string, unknown>;
  if (h["special"]) return stripTags(String(h["special"]));
  return `${h["average"] ?? "-"}${h["formula"] ? ` (${h["formula"]})` : ""}`;
}

function formatSpeed(speed: unknown): string {
  if (!speed || typeof speed !== "object") return "";
  return Object.entries(speed as Record<string, unknown>)
    .map(([k, v]) => {
      if (typeof v === "number") return k === "walk" ? `${v} ft.` : `${k} ${v} ft.`;
      if (v && typeof v === "object" && "number" in v) {
        return `${k} ${(v as Record<string, unknown>)["number"]} ft.`;
      }
      return "";
    })
    .filter(Boolean)
    .join(", ");
}

function abilityMod(score: unknown): string {
  if (typeof score !== "number") return "-";
  const mod = Math.floor((score - 10) / 2);
  return `${score} (${mod >= 0 ? "+" : ""}${mod})`;
}

export function renderMonster(m: Record<string, unknown>): { summary: string; body: string } {
  const { cr } = parseCr(m["cr"]);
  const mType = extractMonsterType(m["type"]) ?? "";
  const sizes = Array.isArray(m["size"])
    ? (m["size"] as string[]).map((c) => SIZES[c] ?? c).join("/")
    : "";
  const ac = formatAc(m["ac"]);
  const hp = formatHp(m["hp"]);
  const speed = formatSpeed(m["speed"]);
  const summary = `${sizes} ${mType} | CR ${cr ?? "?"} | AC ${ac} | HP ${hp}`.trim();

  const lines: string[] = [
    `*${sizes} ${mType}*  |  **CR:** ${cr ?? "?"}`,
    `**AC:** ${ac}  |  **HP:** ${hp}  |  **Speed:** ${speed || "-"}`,
    "",
    "| STR | DEX | CON | INT | WIS | CHA |",
    "| --- | --- | --- | --- | --- | --- |",
    `| ${abilityMod(m["str"])} | ${abilityMod(m["dex"])} | ${abilityMod(m["con"])} | ${abilityMod(m["int"])} | ${abilityMod(m["wis"])} | ${abilityMod(m["cha"])} |`,
  ];

  const section = (title: string, arr: unknown) => {
    if (!Array.isArray(arr) || arr.length === 0) return;
    lines.push("", `### ${title}`);
    for (const item of arr as Array<Record<string, unknown>>) {
      const name = item["name"] ? `**${stripTags(String(item["name"]))}.** ` : "";
      lines.push("", `${name}${renderEntries(item["entries"])}`);
    }
  };

  section("Traits", m["trait"]);
  section("Actions", m["action"]);
  section("Bonus Actions", m["bonus"]);
  section("Reactions", m["reaction"]);
  section("Legendary Actions", m["legendary"]);

  return { summary, body: lines.join("\n").trim() };
}

const DMG_TYPES: Record<string, string> = {
  A: "acid",
  B: "bludgeoning",
  C: "cold",
  F: "fire",
  O: "force",
  L: "lightning",
  N: "necrotic",
  P: "piercing",
  I: "poison",
  Y: "psychic",
  R: "radiant",
  S: "slashing",
  T: "thunder",
};

const ITEM_PROPS: Record<string, string> = {
  A: "Ammunition",
  AF: "Ammunition (Futuristic)",
  BF: "Burst Fire",
  F: "Finesse",
  H: "Heavy",
  L: "Light",
  LD: "Loading",
  R: "Reach",
  RLD: "Reload",
  S: "Special",
  T: "Thrown",
  "2H": "Two-Handed",
  V: "Versatile",
};

function formatCostCp(cp: unknown): string | null {
  if (typeof cp !== "number" || cp <= 0) return null;
  if (cp >= 100 && cp % 100 === 0) return `${cp / 100} gp`;
  if (cp >= 10 && cp % 10 === 0) return `${cp / 10} sp`;
  return `${cp} cp`;
}

export function renderItem(o: Record<string, unknown>): { summary: string; body: string } {
  const meta: string[] = [];
  if (typeof o["rarity"] === "string" && o["rarity"] !== "none") {
    meta.push(`Rarity: ${o["rarity"]}`);
  }
  if (o["reqAttune"]) {
    meta.push(
      typeof o["reqAttune"] === "string"
        ? `Attunement (${o["reqAttune"]})`
        : "Requires Attunement",
    );
  }
  if (typeof o["weaponCategory"] === "string") {
    meta.push(`${o["weaponCategory"]} weapon`);
  }
  if (typeof o["dmg1"] === "string") {
    const dt = typeof o["dmgType"] === "string" ? DMG_TYPES[o["dmgType"]] ?? o["dmgType"] : "";
    const dmg2 = typeof o["dmg2"] === "string" ? ` (versatile ${o["dmg2"]})` : "";
    meta.push(`Damage: ${o["dmg1"]} ${dt}${dmg2}`.trim());
  }
  if (typeof o["ac"] === "number") {
    meta.push(`AC: ${o["ac"]}`);
  }
  if (typeof o["range"] === "string") {
    meta.push(`Range: ${o["range"]} ft.`);
  }
  if (Array.isArray(o["property"]) && o["property"].length > 0) {
    const props = (o["property"] as unknown[])
      .map((p) => {
        const code = typeof p === "string" ? p.split("|")[0]! : "";
        return ITEM_PROPS[code] ?? code;
      })
      .filter(Boolean);
    if (props.length > 0) meta.push(`Properties: ${props.join(", ")}`);
  }
  if (o["stealth"]) meta.push("Stealth Disadvantage");
  if (typeof o["strength"] === "string") meta.push(`Min STR: ${o["strength"]}`);
  const cost = formatCostCp(o["value"]);
  if (cost) meta.push(`Cost: ${cost}`);
  if (typeof o["weight"] === "number") meta.push(`Weight: ${o["weight"]} lb.`);

  const metaLine = meta.length > 0 ? meta.join(" | ") : `Source: ${String(o["source"] ?? "")}`;
  const desc = renderEntries(o["entries"] ?? o["entry"] ?? "");
  const body = [metaLine, desc].filter(Boolean).join("\n\n");
  const summary = metaLine.slice(0, 180);
  return { summary, body };
}

export function renderGeneric(
  obj: Record<string, unknown>,
  extraSummary?: string,
): { summary: string; body: string } {
  const body = renderEntries(obj["entries"] ?? obj["entry"] ?? "");
  const firstLine = body.split("\n").find((l) => l.trim().length > 0) ?? "";
  const summary = (extraSummary || firstLine).slice(0, 180);
  return { summary, body };
}
