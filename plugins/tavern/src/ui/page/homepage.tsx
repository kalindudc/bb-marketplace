import { experimental_useRpcQuery, useComposer } from "@get-bb/plugin-sdk/app";
import { homepageQuests } from "../../core/homepage-quests.ts";
import { age } from "../../core/marks.ts";
import { projectStanding } from "../../core/standing.ts";
import { surfacesRpc } from "../../core/surfaces-rpc.ts";
import { ClassIcon } from "../kit/class-icon.tsx";
import { QuestCrest } from "../kit/crest.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { useMinute } from "../surface-clock.ts";
import { armQuest, questDraft } from "../thread/new-quest.ts";
import { PageLink, QuestName, StateMark, StateWord, questPath } from "./sidebar.tsx";
import { Trail, trailParts } from "./trail.tsx";

export function TavernHomepage() {
  const composer = useComposer();
  const needs = experimental_useRpcQuery({ contract: surfacesRpc, method: "needs.list", input: {} });
  const now = useMinute();
  const { total, rows } = needs.data ? homepageQuests({ ...needs.data,
    standings: needs.data.standings.map(row => ({ ...row, ...projectStanding({ ...row, now }) })) }) : { total: 0, rows: [] };
  const progress = experimental_useRpcQuery({ contract: surfacesRpc, method: "room.view",
    input: { questIds: rows.map(row => row.quest.questId) }, enabled: rows.length > 0 && !needs.error });
  if (needs.error) return <p className="tavern m" role="status">Could not load the quest board.</p>;
  if (!needs.data) return <p className="tavern m" role="status">Loading quests…</p>;
  if (!total) return <div className="tavern tv-home-quests-empty">
    <span className="m">No active quests.</span>
    <button type="button" className="btn" disabled={!!questDraft(composer.draft).choice}
      onClick={() => armQuest(composer)}>Start a quest</button>
  </div>;
  const stepsByQuest = new Map(progress.data?.map(row => [row.questId, row.steps]));
  return <div className="tavern tv-home-quests">
    <ul aria-label="Active quests">{rows.map(row => {
      const { quest, keeper, state, ask } = row;
      const path = questPath(quest.questId);
      const steps = stepsByQuest.get(quest.questId) ?? [];
      const { verified, claimed } = trailParts(steps, !!ask).counts;
      const elapsed = ask && age(ask.createdAt, now);
      return <li key={quest.questId} className="tv-home-quest">
        <PageLink path={path} className="tv-home-quest-link">
          <span className="tv-home-quest-name"><QuestCrest {...quest} size={16} /><QuestName row={row} /></span>
          <span className="tv-home-quest-state"><StateMark state={state} /><StateWord state={state} /></span>
          <span className="tv-home-quest-progress">
            <Trail compact steps={steps} hasAsk={!!ask} />
            {progress.error ? "Steps unavailable" : progress.data ? steps.length ?
              <span className="num">{verified + claimed} of {steps.length}</span>
              : "No steps yet" : null}
          </span>
          <span className="tv-home-quest-keeper"><ClassIcon job="keeper" size={16} /><span>{keeper.name}</span></span>
        </PageLink>
        {ask && <div className="tv-home-quest-ask">
          <span className="tv-home-quest-question" title={ask.question}>{ask.question}</span>
          <span className="m"><span aria-hidden="true">{age(ask.createdAt, now, true)}</span><span className="sr">{elapsed === "just now" ? elapsed : `${elapsed} ago`}</span></span>
          <PageLink path={questPath(quest.questId, ask.id)} className="btn" label={`Answer ${keeper.name}: ${ask.question}`}>Answer</PageLink>
        </div>}
      </li>;
    })}</ul>
    <PageLink path="room" className="btn ghost tv-home-quest-all">All {total} {total === 1 ? "quest" : "quests"} <Glyph name="chevron" size={14} /></PageLink>
  </div>;
}
