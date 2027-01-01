export const CATEGORIES = [
  "spell",
  "monster",
  "class",
  "subclass",
  "species",
  "feat",
  "background",
  "item",
  "condition",
  "action",
] as const;

export type Category = (typeof CATEGORIES)[number];
export type Edition = "2014" | "2024";
export type Lang = "zh" | "en";

export interface DndEntry {
  id?: number;
  category: Category;
  edition: Edition;
  lang: Lang;
  source: string;
  name: string;
  name_en: string;
  name_zh: string | null;
  level: number | null;
  school: string | null;
  cr: string | null;
  cr_num: number | null;
  monster_type: string | null;
  rarity: string | null;
  classes: string | null;
  summary: string;
  body: string;
}

export interface SearchFilters {
  query?: string;
  category?: Category;
  edition?: Edition | "both";
  lang?: Lang | "both";
  source?: string;
  level?: number;
  school?: string;
  className?: string;
  crMin?: number;
  crMax?: number;
  monsterType?: string;
  rarity?: string;
  limit?: number;
  offset?: number;
}
