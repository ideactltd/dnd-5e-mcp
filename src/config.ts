import { resolve } from "node:path";

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  syncOnStart: boolean;
  zhSourceUrl: string;
  zh2024SourceUrl: string;
  enSourceUrl: string;
}

export function loadConfig(): AppConfig {
  const dataDir = resolve(process.env["DATA_DIR"] ?? "./data");
  return {
    port: Number(process.env["PORT"] ?? 8787),
    host: process.env["HOST"] ?? "0.0.0.0",
    dataDir,
    dbPath: resolve(dataDir, "dnd.db"),
    syncOnStart: (process.env["SYNC_ON_START"] ?? "true").toLowerCase() !== "false",
    zhSourceUrl: (
      process.env["ZH_SOURCE_URL"] ?? "https://5eclone.pingstudio.tw/data"
    ).replace(/\/+$/, ""),
    zh2024SourceUrl: (
      process.env["ZH_2024_SOURCE_URL"] ?? "https://5e.kiwee.top/data"
    ).replace(/\/+$/, ""),
    enSourceUrl: (
      process.env["EN_SOURCE_URL"] ??
      "https://raw.githubusercontent.com/5etools-mirror-3/5etools-src/main/data"
    ).replace(/\/+$/, ""),
  };
}
