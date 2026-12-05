import type { ExperimentalTabRegistration, ExperimentalThreadTabProps, JsonValue } from "@get-bb/plugin-sdk/app";
import { askId } from "../../core/ask.ts";
import { AskById } from "../ask-card.tsx";
import { Decision, useThreadDecisions } from "./provenance.tsx";
import { ASK_TAB } from "./tabs.ts";

function SettingsTab({ id, threadId }: { id: string; threadId: string }) {
  const { data, isLoading, error } = useThreadDecisions(threadId);
  const decision = data?.find(row => row.kind === "settings" && row.item.id === id);
  if (decision) return <Decision decision={decision} panel unavailable={!!error} focusOnOpen />;
  return <p role={error ? "alert" : "status"}>{error ? "Could not load the settings confirmation." : isLoading
    ? "Finding the confirmation…" : "This confirmation is no longer pending."}</p>;
}

function AskTab({ threadId, params }: ExperimentalThreadTabProps & { params: JsonValue | null }) {
  const row = params && typeof params === "object" && !Array.isArray(params) ? params : null;
  const id = askId.safeParse(row?.id);
  return <section className="tavern tv-thread-open" aria-label="Ask">
    {!id.success ? <p>Open this tab from an ask pointer.</p>
      : row?.kind === "settings" ? <SettingsTab key={id.data} id={id.data} threadId={threadId} />
        : <AskById key={id.data} id={id.data} panel focusOnOpen />}
  </section>;
}

export const askTab = { ...ASK_TAB, title: "Ask", icon: "tavern/ask", component: AskTab } satisfies ExperimentalTabRegistration;
