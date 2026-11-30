import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Bot, Download, Flag, Linkedin, Share2, Target, Timer, Trophy, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { beatThePlc, type LeaderboardEntry } from "./craneLeaderboard";
import type { Rival } from "./craneShare";

interface CraneChallengeProps {
  mode: "manual" | "semi" | "auto";
  run: { active: boolean; elapsed: number; hits: number };
  lastResult: (LeaderboardEntry & { rank: number }) | null;
  board: LeaderboardEntry[];
  playerName: string;
  onNameChange: (name: string) => void;
  onNewRound: () => void;
  onClearBoard: () => void;
  penaltyS: number;
  /** Race the PLC's ghost crane */
  ghostOn: boolean;
  onGhostChange: (on: boolean) => void;
  /** Time someone dared this visitor to beat, from a shared link */
  rival: Rival | null;
  /** How the last run compared with the PLC */
  plcNote: string | null;
  share: { onShare: () => void; onLinkedIn: () => void; onDownload: () => void; message: string | null };
  t: (key: string) => string;
}

const fill = (text: string, params: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ""));
const secs = (s: number) => `${s.toFixed(1)} s`;

/** Timed pickup-to-landing challenge with a leaderboard kept in this browser. */
const CraneChallenge = ({
  mode, run, lastResult, board, playerName, onNameChange, onNewRound, onClearBoard, penaltyS,
  ghostOn, onGhostChange, rival, plcNote, share, t,
}: CraneChallengeProps) => {
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => {
    if (!confirmClear) return;
    const id = setTimeout(() => setConfirmClear(false), 3000);
    return () => clearTimeout(id);
  }, [confirmClear]);

  let status: JSX.Element;
  if (run.active) {
    status = (
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-amber-300">
          <Timer className="h-4 w-4" />
          <span className="text-2xl font-semibold tabular-nums">{secs(run.elapsed)}</span>
        </div>
        <div className={run.hits > 0 ? "text-red-400" : "text-muted-foreground"}>
          {t("liveDemo.game.hits")}: <span className="tabular-nums">{run.hits}</span>
          {run.hits > 0 && <> ({fill(t("liveDemo.game.penalty"), { s: run.hits * penaltyS })})</>}
        </div>
      </div>
    );
  } else if (lastResult) {
    status = (
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-emerald-300">
          <Flag className="h-4 w-4" />
          <span className="text-2xl font-semibold tabular-nums">{secs(lastResult.total)}</span>
        </div>
        <div className="text-muted-foreground">
          {fill(t("liveDemo.game.breakdown"), {
            time: secs(lastResult.time),
            hits: lastResult.hits,
            penalty: secs(lastResult.hits * penaltyS),
            offset: lastResult.offset.toFixed(1),
          })}
        </div>
        {plcNote && (
          <div className={beatThePlc(lastResult) ? "text-emerald-300" : "text-sky-300"}>
            <Bot className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />{plcNote}
          </div>
        )}
        {rival && (
          <div className="text-fuchsia-300">
            {fill(t(lastResult.total < rival.time ? "liveDemo.game.rivalBeaten" : "liveDemo.game.rivalMissed"), { name: rival.name })}
          </div>
        )}
        <div className="text-amber-300">
          {lastResult.rank > 0 ? fill(t("liveDemo.game.place"), { n: lastResult.rank }) : t("liveDemo.game.notPlaced")}
        </div>
        {/* Share and get in touch */}
        <div className="flex flex-wrap gap-1.5 pt-2">
          <Button type="button" size="sm" variant="ghost" onClick={share.onShare}
            className="h-8 border border-sky-400/40 bg-sky-400/10 font-mono text-[10px] uppercase tracking-wider text-sky-200 hover:bg-sky-400/20">
            <Share2 className="mr-1.5 h-3.5 w-3.5" />{t("liveDemo.game.share")}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={share.onLinkedIn}
            className="h-8 border border-sky-400/40 bg-sky-400/10 font-mono text-[10px] uppercase tracking-wider text-sky-200 hover:bg-sky-400/20">
            <Linkedin className="mr-1.5 h-3.5 w-3.5" />LinkedIn
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={share.onDownload}
            className="h-8 border border-sky-400/40 bg-sky-400/10 font-mono text-[10px] uppercase tracking-wider text-sky-200 hover:bg-sky-400/20">
            <Download className="mr-1.5 h-3.5 w-3.5" />{t("liveDemo.game.card")}
          </Button>
        </div>
        {share.message && <div className="text-emerald-300" role="status">{share.message}</div>}
        <Link to="/" state={{ scrollTo: "contact" }}
          className="mt-2 block rounded border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-amber-200 hover:bg-amber-400/20">
          {t("liveDemo.game.cta")} →
        </Link>
      </div>
    );
  } else {
    status = (
      <p className="text-muted-foreground">
        {mode === "auto" ? t("liveDemo.game.autoNote") : t("liveDemo.game.ready")}
      </p>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-5 font-mono text-xs lg:grid-cols-5">
      {/* Rules, clock, name */}
      <div className="space-y-4 lg:col-span-2">
        {rival && (
          <div className="flex items-start gap-2 rounded border border-fuchsia-400/40 bg-fuchsia-400/10 p-3 text-fuchsia-200">
            <Target className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{fill(t("liveDemo.game.rivalDare"), { name: rival.name, time: rival.time.toFixed(1) })}</span>
          </div>
        )}
        <p className="leading-relaxed text-muted-foreground">
          {fill(t("liveDemo.game.rules"), { s: penaltyS })}
        </p>
        <div className="min-h-[72px] rounded border border-border/50 bg-background/40 p-3">{status}</div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-[10rem] flex-1 flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{t("liveDemo.game.name")}</span>
            <input
              value={playerName}
              onChange={(e) => onNameChange(e.target.value.slice(0, 16))}
              placeholder={t("liveDemo.game.namePlaceholder")}
              maxLength={16}
              className="h-9 rounded border border-border/60 bg-background/60 px-2 text-foreground outline-none focus:border-primary/60"
            />
          </label>
          <Button
            type="button"
            onClick={onNewRound}
            size="sm"
            variant="ghost"
            className="h-9 border border-amber-400/50 bg-amber-400/10 font-mono text-[10px] uppercase tracking-wider text-amber-300 hover:bg-amber-400/20"
          >
            <Flag className="mr-1.5 h-3.5 w-3.5" />
            {t("liveDemo.game.newRound")}
          </Button>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
          <input type="checkbox" checked={ghostOn} onChange={(e) => onGhostChange(e.target.checked)} className="accent-sky-400" />
          <Bot className="h-3.5 w-3.5 text-sky-300" />
          {t("liveDemo.game.ghostToggle")}
        </label>
      </div>

      {/* Leaderboard */}
      <div className="lg:col-span-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted-foreground">
            <Trophy className="h-3.5 w-3.5 text-amber-300" />
            {t("liveDemo.game.board")}
          </div>
          {board.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (confirmClear) { onClearBoard(); setConfirmClear(false); } else setConfirmClear(true);
              }}
              className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-red-400"
            >
              <Trash2 className="h-3 w-3" />
              {confirmClear ? t("liveDemo.game.clearConfirm") : t("liveDemo.game.clear")}
            </button>
          )}
        </div>
        {board.length === 0 ? (
          <p className="rounded border border-dashed border-border/50 p-4 text-center text-muted-foreground">
            {t("liveDemo.game.empty")}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
                <tr className="border-b border-border/50">
                  <th className="py-1.5 pr-2">#</th>
                  <th className="py-1.5 pr-2">{t("liveDemo.game.colName")}</th>
                  <th className="py-1.5 pr-2 text-right">{t("liveDemo.game.colTotal")}</th>
                  <th className="py-1.5 pr-2 text-right">{t("liveDemo.game.colHits")}</th>
                  <th className="py-1.5 pr-2">{t("liveDemo.game.colMode")}</th>
                  <th className="py-1.5 text-right">{t("liveDemo.game.colDate")}</th>
                </tr>
              </thead>
              <tbody>
                {board.map((e, i) => (
                  <tr
                    key={e.id}
                    className={`border-b border-border/20 ${e.id === lastResult?.id ? "bg-amber-400/10 text-amber-200" : ""}`}
                  >
                    <td className="py-1.5 pr-2 tabular-nums text-muted-foreground">{i + 1}</td>
                    <td className="max-w-[9rem] truncate py-1.5 pr-2">
                      {e.name}
                      {beatThePlc(e) && (
                        <Bot className="ml-1 inline h-3.5 w-3.5 align-[-2px] text-emerald-300" aria-label={t("liveDemo.game.beatPlcShort")} />
                      )}
                    </td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">{secs(e.total)}</td>
                    <td className={`py-1.5 pr-2 text-right tabular-nums ${e.hits > 0 ? "text-red-400" : "text-muted-foreground"}`}>{e.hits}</td>
                    <td className="py-1.5 pr-2 text-muted-foreground">
                      {e.mode === "semi" ? t("liveDemo.mode.semi") : t("liveDemo.mode.manual")}
                    </td>
                    <td className="py-1.5 text-right tabular-nums text-muted-foreground">
                      {new Date(e.date).toLocaleDateString(undefined, { day: "2-digit", month: "2-digit" })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default CraneChallenge;
