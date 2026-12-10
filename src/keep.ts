// What a view holds that is not worth saving (a selection, a search, a sub-tab, a sort): kept in
// memory by name, outside React, because Deck unmounts a tab you are not looking at and coming back
// would otherwise start it over. Gone when the plugin reloads.
import { useReducer } from "react";

const kept = new Map<string, unknown>();

/** `useState`, but the value lives under `key` and is there again when the component mounts again. */
export function useKept<T>(key: string, initial: T): [T, (v: T | ((prev: T) => T)) => void] {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  // The first value is kept too, so an object (a Set) keeps its identity from one render to the next.
  const read = () => { if (!kept.has(key)) kept.set(key, initial); return kept.get(key) as T; };
  const set = (v: T | ((prev: T) => T)) => { kept.set(key, typeof v === "function" ? (v as (p: T) => T)(read()) : v); redraw(); };
  return [read(), set];
}
