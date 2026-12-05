import { useEffect, useRef, useState } from "react";

export function useRetainedAsks<T extends { item: { id: string } }>(items: readonly T[]) {
  const prior = useRef<readonly T[]>([]);
  const [removed, setRemoved] = useState<T[]>([]);
  const current = new Set(items.map(row => row.item.id));
  const remembered = new Map([...removed, ...prior.current].map(row => [row.item.id, row]));
  useEffect(() => {
    const gone = prior.current.filter(row => !current.has(row.item.id));
    if (gone.length) {
      const goneIds = new Set(gone.map(row => row.item.id));
      setRemoved(old => [...old.filter(row => !current.has(row.item.id) && !goneIds.has(row.item.id)), ...gone]);
    }
    prior.current = items;
  }, [items]);
  return { current, shown: [...items, ...[...remembered.values()].filter(row => !current.has(row.item.id))] };
}
