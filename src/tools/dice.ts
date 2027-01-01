import { randomInt } from "node:crypto";

export interface DiceRollResult {
  expression: string;
  total: number;
  breakdown: string;
}

/** Roll standard RPG dice expressions like `1d20+5`, `4d6kh3`, `2d20kl1-1`, `8d6+2d4+3`. */
export function rollDice(expression: string): DiceRollResult {
  const cleaned = expression.replace(/\s+/g, "").toLowerCase();
  if (!cleaned) throw new Error("Empty dice expression");

  const tokenRe = /([+-]?)(\d*d\d+(?:k[hl]\d+)?|\d+)/g;
  let pos = 0;
  let total = 0;
  const parts: string[] = [];

  for (const match of cleaned.matchAll(tokenRe)) {
    if (match.index !== pos) {
      throw new Error(`Invalid dice syntax near "${cleaned.slice(pos)}"`);
    }
    pos += match[0].length;
    const sign = match[1] === "-" ? -1 : 1;
    const signStr = parts.length === 0 ? (sign < 0 ? "-" : "") : sign < 0 ? " - " : " + ";
    const term = match[2]!;

    const diceMatch = /^(\d*)d(\d+)(?:k([hl])(\d+))?$/.exec(term);
    if (!diceMatch) {
      const val = Number(term);
      total += sign * val;
      parts.push(`${signStr}${val}`);
      continue;
    }

    const count = diceMatch[1] ? Number(diceMatch[1]) : 1;
    const sides = Number(diceMatch[2]);
    const keepMode = diceMatch[3] as "h" | "l" | undefined;
    const keepCount = diceMatch[4] ? Number(diceMatch[4]) : count;

    if (count < 1 || count > 200) throw new Error("Dice count must be between 1 and 200");
    if (sides < 2 || sides > 1000) throw new Error("Dice sides must be between 2 and 1000");

    const rolls = Array.from({ length: count }, () => randomInt(1, sides + 1));
    let kept = rolls;
    if (keepMode) {
      const sorted = [...rolls].sort((a, b) => (keepMode === "h" ? b - a : a - b));
      kept = sorted.slice(0, Math.min(keepCount, count));
    }
    const subtotal = kept.reduce((acc, n) => acc + n, 0);
    total += sign * subtotal;

    const detail = keepMode
      ? `${term}[${rolls.join(",")} → kept ${kept.join(",")}=${subtotal}]`
      : `${term}[${rolls.join(",")}=${subtotal}]`;
    parts.push(`${signStr}${detail}`);
  }

  if (pos !== cleaned.length) {
    throw new Error(`Invalid dice syntax near "${cleaned.slice(pos)}"`);
  }

  return {
    expression: cleaned,
    total,
    breakdown: `${parts.join("")} = **${total}**`,
  };
}
