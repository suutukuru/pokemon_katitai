// Parties live only in this browser (export/import as JSON). No server storage.

export interface Party {
  id: string;
  name: string;
  /** the team as paste text (Japanese ポケペースト after the first edit) */
  text: string;
  regulationId: string;
  createdAt: string;
  updatedAt: string;
  /** member names for the list ("ガオガエン・…"), refreshed when the party is opened */
  label?: string;
}

/** Same key as the earlier "保存したチーム" list, so saved teams carry over as parties. */
const KEY = "ca.teams.v1";
const SEEDED = "ca.seeded.v1";

type Stored = Partial<Party> & { savedAt?: string };

export function loadParties(): Party[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as Stored[];
    return raw
      .filter((t) => t.id && typeof t.text === "string")
      .map((t) => ({
        id: t.id!,
        name: t.name ?? "パーティ",
        text: t.text!,
        regulationId: t.regulationId ?? "M-C",
        createdAt: t.createdAt ?? t.savedAt ?? new Date().toISOString(),
        updatedAt: t.updatedAt ?? t.savedAt ?? new Date().toISOString(),
        ...(t.label ? { label: t.label } : {}),
      }));
  } catch {
    return [];
  }
}

export function saveParties(parties: Party[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(parties));
  } catch {
    /* storage unavailable (private mode): parties last for this visit only */
  }
}

/** True once: the first visit seeds the list with the repository's teams. */
export function takeFirstVisit(): boolean {
  try {
    if (localStorage.getItem(SEEDED)) return false;
    localStorage.setItem(SEEDED, "1");
    return true;
  } catch {
    return false;
  }
}

export function newParty(name: string, text: string, regulationId = "M-C"): Party {
  const now = new Date().toISOString();
  return {
    id: `p${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
    name,
    text,
    regulationId,
    createdAt: now,
    updatedAt: now,
  };
}

/** Backup as JSON text (copied to the clipboard; downloads are not available everywhere). */
export function exportText(parties: Party[]): string {
  return JSON.stringify(
    { format: "champions-analyzer.teams", version: 2, teams: parties },
    null,
    2,
  );
}

/** Parties from a backup (this app's JSON); throws with a readable message otherwise. */
export function importText(json: string): Party[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error("JSON として読めません（書き出したテキストをそのまま貼り付けてください）");
  }
  const teams = (data as { format?: string; teams?: Stored[] }).teams;
  if ((data as { format?: string }).format !== "champions-analyzer.teams" || !Array.isArray(teams))
    throw new Error("このアプリで書き出したバックアップではありません");
  return teams
    .filter((t) => typeof t.text === "string")
    .map((t) => ({ ...newParty(t.name ?? "パーティ", t.text!, t.regulationId ?? "M-C") }));
}
