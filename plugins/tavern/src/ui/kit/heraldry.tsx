import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { settingsRpc } from "../../core/settings-rpc.ts";
import { ENAMEL } from "../../core/marks.ts";
import { IconEvent, iconSheen, type IconChange } from "./icon-motion.ts";
import "./heraldry.css";

export const CREST_OUTLINE = "M4 3.5h16V12a8 8 0 0 1-16 0Z";

export function HeraldryDefinitions() {
  return <svg className="tv-heraldry-defs" width="0" height="0" aria-hidden="true">
    <defs>
      <linearGradient id="tv-enamel-glaze" x1="0" y1="0" x2="0.9" y2="1">
        <stop className="tv-glaze-top" offset="0" stopColor="white" />
        <stop offset=".42" stopColor="white" stopOpacity="0" />
        <stop offset=".75" stopColor="black" stopOpacity="0" />
        <stop className="tv-glaze-base" offset="1" stopColor="black" />
      </linearGradient>
      <linearGradient id="tv-enamel-band">
        <stop offset="0" stopColor="white" stopOpacity="0" />
        <stop offset=".5" stopColor="white" stopOpacity=".7" />
        <stop offset="1" stopColor="white" stopOpacity="0" />
      </linearGradient>
      {Object.entries(ENAMEL).map(([name, { shape, cutout }]) =>
        <clipPath key={name} id={`tv-enamel-clip-${name}`}><path d={shape + (cutout ?? "")} clipRule="evenodd" /></clipPath>)}
      <clipPath id="tv-enamel-clip-crest"><path d={CREST_OUTLINE} /></clipPath>
    </defs>
  </svg>;
}

export function TavernHeraldry() {
  const { data } = experimental_useRpcQuery({ contract: settingsRpc, method: "settings.list", input: {} });
  const seconds = data?.find(row => row.key === "iconSheenSeconds")?.value;
  useEffect(() => {
    if (typeof seconds === "number") iconSheen.setSeconds(seconds);
    return () => iconSheen.setSeconds(0);
  }, [seconds]);
  return <HeraldryDefinitions />;
}

export function SheenBand({ clip }: { clip: string }) {
  return <g clipPath={`url(#tv-enamel-clip-${clip})`}>
    <rect ref={iconSheen.track} className="tv-enamel-band" x="-2" y="-4" width="9" height="32" fill="url(#tv-enamel-band)" />
  </g>;
}

export function IconFlare({ shape, change }: { shape: string; change: IconChange }) {
  const target = useRef<SVGPathElement>(null);
  const event = useRef<IconEvent | null>(null);
  const instance = useId();
  const { surface = "page", identity, state, ready = true } = change;
  useLayoutEffect(() => {
    event.current ??= new IconEvent();
    event.current.update(target.current, surface, instance, identity, state, ready);
  }, [surface, instance, identity, state, ready]);
  return <path ref={target} className="tv-icon-flare" d={shape} fill="none" />;
}
