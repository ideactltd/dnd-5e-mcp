import type { Edition } from "../types.js";

// XP by Challenge Rating (shared across 2014 & 2024)
const CR_XP: Record<string, number> = {
  "0": 10,
  "1/8": 25,
  "1/4": 50,
  "1/2": 100,
  "1": 200,
  "2": 450,
  "3": 700,
  "4": 1100,
  "5": 1800,
  "6": 2300,
  "7": 2900,
  "8": 3900,
  "9": 5000,
  "10": 5900,
  "11": 7200,
  "12": 8400,
  "13": 10000,
  "14": 11500,
  "15": 13000,
  "16": 15000,
  "17": 18000,
  "18": 20000,
  "19": 22000,
  "20": 25000,
  "21": 33000,
  "22": 41000,
  "23": 50000,
  "24": 62000,
  "25": 75000,
  "26": 90000,
  "27": 105000,
  "28": 120000,
  "29": 135000,
  "30": 155000,
};

// 2014 DMG per-character XP thresholds: [Easy, Medium, Hard, Deadly]
const THRESHOLDS_2014: Record<number, [number, number, number, number]> = {
  1: [25, 50, 75, 100],
  2: [50, 100, 150, 200],
  3: [75, 150, 225, 400],
  4: [125, 250, 375, 500],
  5: [250, 500, 750, 1100],
  6: [300, 600, 900, 1400],
  7: [350, 750, 1100, 1700],
  8: [450, 900, 1400, 2100],
  9: [550, 1100, 1600, 2400],
  10: [600, 1200, 1900, 2800],
  11: [800, 1600, 2400, 3600],
  12: [1000, 2000, 3000, 4500],
  13: [1100, 2200, 3400, 5100],
  14: [1250, 2500, 3800, 5700],
  15: [1400, 2800, 4300, 6400],
  16: [1600, 3200, 4800, 7200],
  17: [2000, 3900, 5900, 8800],
  18: [2100, 4200, 6300, 9500],
  19: [2400, 4900, 7300, 10900],
  20: [2800, 5700, 8500, 12700],
};

// 2024 DMG per-character XP budget (no monster-count multiplier): [Low, Moderate, High]
const BUDGETS_2024: Record<number, [number, number, number]> = {
  1: [50, 75, 100],
  2: [100, 150, 200],
  3: [150, 225, 400],
  4: [250, 375, 500],
  5: [500, 750, 1100],
  6: [600, 1000, 1400],
  7: [750, 1300, 1700],
  8: [1000, 1700, 2100],
  9: [1300, 2000, 2600],
  10: [1600, 2300, 3100],
  11: [1900, 2900, 4100],
  12: [2200, 3700, 4700],
  13: [2600, 4200, 5400],
  14: [2900, 4900, 6200],
  15: [3300, 5400, 7800],
  16: [3800, 6100, 9800],
  17: [4500, 7200, 11700],
  18: [5000, 8700, 14200],
  19: [5500, 10700, 17200],
  20: [6400, 13200, 22000],
};

function multiplier2014(monsterCount: number, partySize: number): number {
  const steps = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5];
  let idx = 1;
  if (monsterCount === 1) idx = 1;
  else if (monsterCount === 2) idx = 2;
  else if (monsterCount <= 6) idx = 3;
  else if (monsterCount <= 10) idx = 4;
  else if (monsterCount <= 14) idx = 5;
  else idx = 6;
  if (partySize < 3) idx = Math.min(steps.length - 1, idx + 1);
  else if (partySize >= 6) idx = Math.max(0, idx - 1);
  return steps[idx]!;
}

export function calculateEncounter(opts: {
  edition: Edition;
  partyLevels: number[];
  monsterCrs: string[];
}): string {
  const { edition, partyLevels, monsterCrs } = opts;
  if (partyLevels.length === 0) throw new Error("party_levels cannot be empty");
  for (const lvl of partyLevels) {
    if (lvl < 1 || lvl > 20 || !Number.isInteger(lvl)) {
      throw new Error(`Invalid character level: ${lvl} (must be 1–20)`);
    }
  }

  let rawXp = 0;
  for (const cr of monsterCrs) {
    const xp = CR_XP[cr.trim()];
    if (xp === undefined) throw new Error(`Unknown CR: "${cr}"`);
    rawXp += xp;
  }

  if (edition === "2024") {
    let low = 0;
    let mod = 0;
    let high = 0;
    for (const lvl of partyLevels) {
      const [l, m, h] = BUDGETS_2024[lvl]!;
      low += l;
      mod += m;
      high += h;
    }
    const rating =
      rawXp === 0
        ? "None"
        : rawXp <= low
          ? "Low (低難度)"
          : rawXp <= mod
            ? "Moderate (中等難度)"
            : rawXp <= high
              ? "High (高難度)"
              : "Above High / Deadly (超過高難度)";
    return [
      `### Encounter Difficulty (2024 DMG Rules)`,
      `- **Party:** ${partyLevels.length} PCs (levels: ${partyLevels.join(", ")})`,
      `- **Monsters (${monsterCrs.length}):** CR ${monsterCrs.join(", ") || "none"}`,
      `- **Total XP:** ${rawXp} XP *(2024 uses flat XP budgets, no count multiplier)*`,
      `- **Budgets:** Low ≤ ${low} | Moderate ≤ ${mod} | High ≤ ${high}`,
      `- **Difficulty:** **${rating}**`,
    ].join("\n");
  }

  let easy = 0;
  let med = 0;
  let hard = 0;
  let deadly = 0;
  for (const lvl of partyLevels) {
    const [e, m, h, d] = THRESHOLDS_2014[lvl]!;
    easy += e;
    med += m;
    hard += h;
    deadly += d;
  }
  const mult = monsterCrs.length > 0 ? multiplier2014(monsterCrs.length, partyLevels.length) : 1;
  const adjustedXp = Math.round(rawXp * mult);
  const rating =
    adjustedXp === 0
      ? "None"
      : adjustedXp < easy
        ? "Trivial (極易)"
        : adjustedXp < med
          ? "Easy (簡單)"
          : adjustedXp < hard
            ? "Medium (中等)"
            : adjustedXp < deadly
              ? "Hard (困難)"
              : "Deadly (致命)";
  return [
    `### Encounter Difficulty (2014 DMG Rules)`,
    `- **Party:** ${partyLevels.length} PCs (levels: ${partyLevels.join(", ")})`,
    `- **Monsters (${monsterCrs.length}):** CR ${monsterCrs.join(", ") || "none"}`,
    `- **Base XP:** ${rawXp} XP  |  **Multiplier:** ×${mult}  |  **Adjusted XP:** ${adjustedXp} XP`,
    `- **Thresholds:** Easy ${easy} | Medium ${med} | Hard ${hard} | Deadly ${deadly}`,
    `- **Difficulty:** **${rating}**`,
  ].join("\n");
}
