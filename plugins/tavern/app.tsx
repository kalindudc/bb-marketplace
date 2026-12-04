import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { ASK_DIRECTIVE } from "./src/core/ask.ts";
import { AskDirectiveCard, HeldAskCard } from "./src/ui/ask-card.tsx";
import { JournalCard, JournalDetails, JournalSummary, useJournalSegment } from "./src/ui/journal.tsx";

export default definePluginApp((app) => {
  app.slots.messageDirective({ id: ASK_DIRECTIVE, component: AskDirectiveCard });
  app.slots.experimental_threadHeaderRow({ id: "held-act", component: HeldAskCard });
  app.slots.experimental_threadContextSegment({
    id: "journal", title: "Journal", group: "4_journal",
    summary: JournalSummary, details: JournalDetails, useVisible: useJournalSegment,
  });
  app.slots.experimental_threadContextCardSection({
    id: "journal", title: "Journal", group: "1_related", component: JournalCard,
  });
});
