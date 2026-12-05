import { crestFor, type Crest } from "../../core/crest.ts";
import type { QuestKind } from "../../core/quest.ts";
import { CREST_OUTLINE, IconFlare, SheenBand } from "./heraldry.tsx";
import type { IconChange } from "./icon-motion.ts";

const fields: Record<Crest["division"], string> = {
  pale: "M12 -1H25V25H12Z",
  fess: "M-1 11.75H25V25H-1Z",
  bend: "M-1 -1.25 25 24.75H-1Z",
  sinister: "M25 -1.25-1 24.75H25Z",
  quarterly: "M12 -1H25V11.75H12ZM-1 11.75H12V25H-1Z",
  saltire: "M-1 -1.25 12 11.75-1 24.75ZM25 -1.25 12 11.75 25 24.75Z",
  chevron: "M-1 20.5 12 7.5 25 20.5V25H-1Z",
  embattled: "M-1 12.5H6V9.25H9.25V12.5H14.75V9.25H18V12.5H25V25H-1Z",
};
const roundel = (x: number, y: number) => `M${x - 1.5} ${y}a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0Z`;
const charges: Record<Crest["charge"], string> = {
  mullet: "M12 7.3l1.12 3.06 3.25.12-2.56 2.02.89 3.16L12 13.8l-2.7 1.86.89-3.16-2.56-2.02 3.25-.12Z",
  cross: "M10.6 7.3h2.8v3.1h3.1v2.8h-3.1v3.1h-2.8v-3.1H7.5v-2.8h3.1Z",
  crescent: "M7.4 8.9a4.6 4.6 0 0 0 9.2 0a5.6 5.6 0 0 1-9.2 0Z",
  heart: "M12 15.8c-3.9-2.6-5-4.4-5-6.1 0-1.5 1.1-2.6 2.5-2.6 1.1 0 1.9.6 2.5 1.5.6-.9 1.4-1.5 2.5-1.5 1.4 0 2.5 1.1 2.5 2.6 0 1.7-1.1 3.5-5 6.1Z",
  roundels: roundel(9.5, 9.3) + roundel(14.5, 9.3) + roundel(12, 13.9),
  plain: "",
  flame: "M12 6.4c2 2.1 3.4 3.8 3.4 5.7a3.4 3.4 0 0 1-6.8 0c0-1.3.6-2.2 1.4-3 .1 1.1.6 1.7 1.3 2-.5-1.7-.1-3.2.7-4.7Z",
};

export function QuestCrest({ questId, kind, size = 20, change }: {
  questId: string; kind: QuestKind; size?: number; change?: Omit<IconChange, "identity">;
}) {
  const { division, colour, metal, charge } = crestFor(questId, kind);
  return <svg className="tv-quest-crest" data-crest={division} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path d={CREST_OUTLINE} fill={`var(--tv-tincture-${metal})`} />
    <path d={fields[division] + charges[charge]} fill={`var(--tv-tincture-${colour})`} fillRule="evenodd" clipPath="url(#tv-enamel-clip-crest)" />
    {size >= 20 && <><path d={CREST_OUTLINE} fill="url(#tv-enamel-glaze)" /><SheenBand clip="crest" /></>}
    <path className="tv-crest-rim" d={CREST_OUTLINE} fill="none" />
    {change && <IconFlare shape={CREST_OUTLINE} change={{ ...change, identity: questId }} />}
  </svg>;
}
