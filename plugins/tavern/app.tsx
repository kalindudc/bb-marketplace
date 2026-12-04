import {
  definePluginApp, experimental_useRpcMutation, experimental_useRpcQuery, type ExperimentalThreadHeaderRowProps,
} from "@get-bb/plugin-sdk/app";
import { authorityRpc } from "./src/server/authority-rpc.ts";
import { JournalCard, JournalDetails, JournalSummary, useJournalSegment } from "./src/ui/journal.tsx";

function HeldCard({ threadId }: ExperimentalThreadHeaderRowProps) {
  const { data: card } = experimental_useRpcQuery({ contract: authorityRpc, method: "heldCard", input: { threadId } });
  const answer = experimental_useRpcMutation({ contract: authorityRpc, method: "answerHeldCard" });
  if (!card) return null;
  const submit = (decision: "approve" | "decline") => {
    void answer.mutate({ threadId, id: card.id, decision }).catch(() => {});
  };
  return (
    <section aria-label="Tavern exact-act approval">
      <strong>{card.kind === "production" ? "Approve a production or shared-state write?" : "Approve this exact act?"}</strong>
      <p>Target: {card.target}. Requested by {card.actor}.</p>
      <pre>{card.command}</pre>
      <p>Working directory: <code>{card.cwd}</code></p>
      {card.check && <p>Keeper’s check: {card.check}</p>}
      <button type="button" disabled={answer.isPending} onClick={() => submit("approve")}>{card.runLabel}</button>
      <button type="button" disabled={answer.isPending} onClick={() => submit("decline")}>Decline</button>
      {card.canReply && <p>Or reply “yes” or “no” in this thread.</p>}
      {answer.error && <p role="alert">{answer.error.message}</p>}
    </section>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadHeaderRow({ id: "held-act", component: HeldCard });
  app.slots.experimental_threadContextSegment({
    id: "journal", title: "Journal", group: "4_journal",
    summary: JournalSummary, details: JournalDetails, useVisible: useJournalSegment,
  });
  app.slots.experimental_threadContextCardSection({
    id: "journal", title: "Journal", group: "1_related", component: JournalCard,
  });
});
