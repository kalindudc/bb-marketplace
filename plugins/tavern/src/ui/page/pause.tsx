import { experimental_useRpcQuery, useRpc } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import type { QuestId } from "../../core/ids.ts";
import { pauseRpc } from "../../server/rpc.ts";
import { Glyph } from "../kit/glyphs.tsx";

const usePause = (questId?: QuestId) => experimental_useRpcQuery({
  contract: pauseRpc, method: "pause.status", input: questId ? { questId } : {},
});

export function GlobalPauseDetail() {
  const { data, error } = usePause();
  if (error) return <p className="tv-pause-detail" role="alert">{error.message}</p>;
  return data?.global ? <header className="tv-pause-detail" role="status">
    <strong className="tv-pause-mobile-label">{data.label}</strong>
    <p>{data.detail}</p>
  </header> : null;
}

export function PauseControls({ questId, unavailable, compact = false }: { questId?: QuestId; unavailable?: boolean; compact?: boolean }) {
  const { data, error, refetch } = usePause(questId);
  const rpc = useRpc<typeof pauseRpc>();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const [receipt, setReceipt] = useState("");
  const hold = data && (questId ? data.quest : data.global);
  const operation = hold ? "Resume" : "Pause";
  const actionLabel = `${operation} ${questId ? "quest" : "all"}`;
  const label = questId
    ? hold && `Paused by you${hold.since === null ? "" : ` ${new Date(hold.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}`}`
    : hold && data?.label;

  async function change() {
    if (!data || unavailable || error || pending) return;
    setPending(true);
    setProblem("");
    setReceipt("");
    try {
      const result = await rpc.call(hold ? "pause.resume" : "pause.pause", questId ? { questId } : {});
      if (hold) setReceipt(result.detail);
      await refetch();
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : "Tavern could not change the pause.");
    } finally {
      setPending(false);
    }
  }

  return <div className="tv-pause-controls" aria-busy={pending || undefined}>
    {!error && label && <span className={questId ? undefined : "tv-pause-header-label"} role="status">{label}</span>}
    {!error && questId && data?.stopping.length ? <span role="status" title={data.detail}>{data.label}</span> : null}
    {data && <button className="btn" type="button" aria-label={compact ? actionLabel : undefined} disabled={pending || unavailable || !!error} onClick={change}>
      <Glyph name={hold ? "play" : "pause"} size={12} /><span className="tv-btn-label">{compact ? operation : actionLabel}</span>
    </button>}
    {error && <><span className={questId ? undefined : "sr"} role="alert">{error.message}</span>
      <button type="button" className="btn" aria-label="Retry pause status" onClick={() => void refetch()}>Retry</button></>}
    {problem && <span role="alert">{problem}</span>}
    {!hold && receipt && receipt !== data?.detail && !error && <span role="status">{receipt}</span>}
  </div>;
}
