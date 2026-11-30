// Local leaderboard for the crane challenge. Kept in this browser only
// (localStorage); nothing is sent anywhere.

export interface LeaderboardEntry {
  id: string;
  name: string;
  /** Seconds from hooking on to setting down in the landing zone */
  time: number;
  hits: number;
  /** time + penalty for every hit — what the list is sorted by */
  total: number;
  mode: "manual" | "semi";
  /** Distance from the centre of the landing zone (m) */
  offset: number;
  /** The PLC's time for the same lift, if it was raced */
  par?: number | null;
  date: number;
}

export const PENALTY_S = 5;
export const BOARD_SIZE = 10;
const BOARD_KEY = "crane-leaderboard-v1";
const NAME_KEY = "crane-player-name";
const GHOST_KEY = "crane-show-ghost";

export const loadBoard = (): LeaderboardEntry[] => {
  try {
    const raw = localStorage.getItem(BOARD_KEY);
    const list = raw ? (JSON.parse(raw) as LeaderboardEntry[]) : [];
    return Array.isArray(list) ? list.filter((e) => typeof e.total === "number").slice(0, BOARD_SIZE) : [];
  } catch {
    return [];
  }
};

const saveBoard = (board: LeaderboardEntry[]) => {
  try { localStorage.setItem(BOARD_KEY, JSON.stringify(board)); } catch { /* storage full or blocked */ }
};

/** Adds a run and returns the new list and its place (1-based), or 0 if it did not make the list. */
export const addToBoard = (entry: LeaderboardEntry): { board: LeaderboardEntry[]; rank: number } => {
  const board = [...loadBoard(), entry].sort((a, b) => a.total - b.total || a.date - b.date).slice(0, BOARD_SIZE);
  saveBoard(board);
  return { board, rank: board.findIndex((e) => e.id === entry.id) + 1 };
};

export const clearBoard = () => saveBoard([]);

export const loadName = (): string => {
  try { return localStorage.getItem(NAME_KEY) ?? ""; } catch { return ""; }
};
export const saveName = (name: string) => {
  try { localStorage.setItem(NAME_KEY, name); } catch { /* ignore */ }
};

export const beatThePlc = (e: Pick<LeaderboardEntry, "total" | "par">) => e.par != null && e.total < e.par;

export const loadGhostPref = (): boolean => {
  try { return localStorage.getItem(GHOST_KEY) !== "0"; } catch { return true; }
};
export const saveGhostPref = (on: boolean) => {
  try { localStorage.setItem(GHOST_KEY, on ? "1" : "0"); } catch { /* ignore */ }
};
