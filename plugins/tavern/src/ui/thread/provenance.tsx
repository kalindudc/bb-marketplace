import { experimental_useRpcQuery, experimental_useSidebarThreads, type ExperimentalMessageMetadataProps } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { threadRpc, type ThreadDecision, type TranscriptReceipt } from "../../core/thread-rpc.ts";
import { AskWithReceipt, SettingsAsk, SettingsReceipt, decisionTime } from "../ask-card.tsx";

export const useThreadDecisions = (threadId: string, enabled = true) => experimental_useRpcQuery({
  contract: threadRpc, method: "thread.decisions", input: { threadId }, enabled,
});
export const openDecisions = (items: readonly ThreadDecision[] = []) => items.filter(row => row.kind === "settings" || row.item.status === "open");
export const decisionsAt = <T extends { messageId: string | null }>(items: readonly T[], messageId: string | null) => items.filter(row => row.messageId === messageId);

export function Decision({ decision, unavailable, threadId, panel, step, expanded = true, focusOnOpen, removed = false }: {
  decision: ThreadDecision; unavailable: boolean; threadId?: string; panel?: boolean; step?: number; expanded?: boolean; focusOnOpen?: boolean; removed?: boolean;
}) {
  if (decision.kind === "settings") return <SettingsDecisionCard decision={decision} unavailable={unavailable} threadId={threadId} panel={panel} expanded={expanded} focusOnOpen={focusOnOpen} removed={removed} />;
  return <AskWithReceipt ask={decision.item} removed={removed} unavailable={unavailable} defaultExpanded={expanded} anchorThread={threadId} panel={panel}
    heldStep={step} via={decision.via} focusOnOpen={focusOnOpen} />;
}

function SettingsDecisionCard({ decision, unavailable, threadId, panel, expanded, focusOnOpen, removed }: {
  decision: Extract<ThreadDecision, { kind: "settings" }>; unavailable: boolean; threadId?: string; panel?: boolean; expanded: boolean; focusOnOpen?: boolean; removed: boolean;
}) {
  const { threads } = experimental_useSidebarThreads();
  const [result, setResult] = useState<{ message: string; error: boolean; details?: string }>();
  return <div className="tv-thread-setting">
    {!removed && (!result || result.error) && <SettingsAsk ask={decision.item} unavailable={unavailable} defaultExpanded={expanded}
      thread={threads.find(entry => entry.id === decision.item.threadId)} anchorThread={threadId} panel={panel} focusOnOpen={focusOnOpen}
      settled={(message, error = false, details) => setResult({ message, error, details })} />}
    {result && <SettingsReceipt id={panel || result.error ? `${decision.item.id}-notice` : decision.item.id}
      message={result.message} error={result.error} details={result.details} focus />}
  </div>;
}

export function ReceiptLines({ lines }: { lines: readonly TranscriptReceipt[] }) {
  return <>{lines.map(({ label, at }, index) => <p className="tv-provenance" key={`${label}:${at}:${index}`}>
    {label} · <time dateTime={new Date(at).toISOString()}>{decisionTime(at)}</time>
  </p>)}</>;
}

export function ThreadProvenance({ message }: ExperimentalMessageMetadataProps) {
  const { id, threadId } = message;
  const receipts = experimental_useRpcQuery({ contract: threadRpc, method: "thread.receipts", input: { threadId } });
  const decisions = useThreadDecisions(threadId);
  const rows = decisionsAt(decisions.data ?? [], id).filter(row => {
    const key = row.kind === "ask" && row.item.exact?.refusal?.receiptKey;
    return !key || !receipts.data?.some(receipt => receipt.key === key);
  });
  const lines = receipts.data?.filter(row => row.messageId === id) ?? [];
  if (!rows.length && !lines.length) return null;
  return <div className="tavern tv-thread-metadata">
    <ReceiptLines lines={lines} />
    {rows.map(decision => <Decision key={decision.item.id} decision={decision} unavailable={!!decisions.error} threadId={threadId} />)}
  </div>;
}
