// The folder's entries, as a table (Details) or as tiles (Grid). Selection, renaming and the
// keyboard live in Files.tsx; this draws them and reports what was clicked.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { FileIcon, themeById, useEditorSettings } from "../shim/ui.js";
import { convertFileSrc } from "../shim/bridge.js";
import { isAdb, isDevice, isRemote, previewKind, sizeLabel, typeLabel, type Entry, type Group, type SortKey } from "./logic";
import { when } from "./Preview";
import { useThumb } from "./thumbs";
import { DROP, pressItem } from "./drag";
import { useWidth } from "./useWidth";
import { colsFor, dragWidth, DEFAULT_WIDTHS, type ColKey, type ColWidths, type Cols } from "./columns";
import { getState, update } from "./store";

export interface ListProps {
  /** The folder shown: dropping files on the listing's empty space moves them here. */
  cwd: string;
  /** The explorer tab's id: the list's scroll is kept per tab and folder. */
  keep: string;
  entries: Entry[];
  /** The entries in groups (Sort, Group by), each under a heading; null when not grouped. */
  groups: Group[] | null;
  selected: Set<string>;
  focus: string | null;
  cut: Set<string>;
  renaming: string | null;
  sort: SortKey; asc: boolean;
  onSort: (k: SortKey) => void;
  onPick: (e: Entry, ev: React.MouseEvent) => void;
  onOpen: (e: Entry) => void;
  onMenu: (e: Entry | null, ev: React.MouseEvent) => void;
  onRename: (e: Entry, name: string | null) => void;
  /** A box dragged over the listing: what it covers (with what was selected, Ctrl or Shift held). */
  onMarquee: (paths: Set<string>) => void;
  /** What dragging `e` carries: the selection when `e` is in it, else `e`. */
  dragItems: (e: Entry) => Entry[];
  /** A press on `e` let go without dragging: a plain click, which leaves only `e` selected. */
  onSettle: (e: Entry, ev: MouseEvent) => void;
}

/** A press on an entry: picked at once (Files.tsx), and dragged from there if the pointer moves. */
const press = (p: ListProps, e: Entry, ev: React.MouseEvent, draggable = true) => {
  p.onPick(e, ev);
  if (draggable && ev.button === 0 && p.renaming !== e.path) {
    const at = ev.nativeEvent;
    pressItem(ev, () => p.dragItems(e), () => p.onSettle(e, at));
  }
};
/** A group's heading: its name, how many are in it, and a rule to the edge, as Explorer draws it. */
function GroupHead({ g, first }: { g: Group; first: boolean }) {
  return (
    <div className={"flex items-center gap-2 px-2.5 pb-1 text-[12px] font-medium text-text-secondary " + (first ? "pt-1" : "pt-4")} style={{ gridColumn: "1 / -1" }}>
      <span>{g.label}</span>
      <span className="text-text-muted">{g.entries.length}</span>
      <span className="h-px flex-1 bg-[var(--border-subtle,#30363d)]" />
    </div>
  );
}
/** The entries, or each group's heading followed by its entries. */
const inGroups = (p: ListProps, draw: (e: Entry) => React.ReactNode) =>
  p.groups ? p.groups.map((g, i) => [<GroupHead key={`g:${g.label}`} g={g} first={i === 0} />, ...g.entries.map(draw)]) : p.entries.map(draw);

/** A folder entry is somewhere to drop files. */
const dropDir = (e: Entry) => (e.dir ? { [DROP]: e.path } : {});

/**
 * The listing's props as of its latest render, for the rows' handlers. A row is memoised on what it
 * draws (its entry and its own flags), so a click re-renders only the rows whose selection changed
 * and a sort only reorders them; drawn inline, every row re-rendered on every change, which in a
 * 5,000-file folder was a third of a second per click.
 */
type Latest = { current: ListProps };
function useLatest(p: ListProps): Latest {
  const ref = useRef(p);
  ref.current = p;
  return ref;
}

/**
 * Drag on the listing's empty space to select what a box covers, as Explorer does. The box is in
 * the scrolled content's coordinates, so it stays put on the files while the list scrolls under a
 * pointer held past its top or bottom edge. Starts after a few pixels, so a plain click on empty
 * space still only clears the selection (Files.tsx). In Details (`fromRows`) a row is the whole
 * width, so, as in Explorer, a box also starts on a row anywhere but its name: the press selects
 * the row as usual, and dragging on from there turns it into a box.
 */
/** Where each tab's list was scrolled, by tab, folder and view (useMarquee). */
const scrolls = new Map<string, number>();

function useMarquee(p: ListProps, fromRows = false) {
  const ref = useRef<HTMLDivElement>(null);
  // The scroll is put back when the list is drawn again (Deck unmounts a tab not in view), once the
  // folder has entries. It is recorded only after that: the element is reused from folder to folder,
  // and where a shorter folder clamps it is not where the next one was left.
  const spot = `${p.keep}\0${p.cwd}\0${fromRows}`, placed = useRef("");
  useLayoutEffect(() => {
    if (!ref.current || !p.entries.length || placed.current === spot) return;
    placed.current = spot;
    ref.current.scrollTop = scrolls.get(spot) ?? 0;
  }, [spot, p.entries.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const onScroll = () => { if (placed.current === spot && ref.current) scrolls.set(spot, ref.current.scrollTop); };
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const latest = useRef(p);
  latest.current = p;
  const onMouseDown = (ev: React.MouseEvent) => {
    const el = ref.current;
    const t = ev.target as HTMLElement;
    if (!el || ev.button !== 0 || (t.closest("[data-path]") && (!fromRows || t.closest("[data-name]")))) return;
    // Not on the scrollbar: past the content's width is the bar.
    const r0 = el.getBoundingClientRect();
    if (ev.clientX - r0.left >= el.clientWidth) return;
    const at = (cx: number, cy: number) => {
      const r = el.getBoundingClientRect();
      return { x: cx - r.left + el.scrollLeft, y: cy - r.top + el.scrollTop };
    };
    const start = at(ev.clientX, ev.clientY);
    const base = ev.ctrlKey || ev.shiftKey ? new Set(latest.current.selected) : new Set<string>();
    let pointer = { x: ev.clientX, y: ev.clientY }, live = false, raf = 0;
    const win = el.ownerDocument.defaultView ?? window;
    const update = () => {
      const r = el.getBoundingClientRect();
      // Held past the top or bottom: scroll toward it, faster the further out.
      const over = pointer.y < r.top ? pointer.y - r.top : pointer.y > r.bottom ? pointer.y - r.bottom : 0;
      if (over) el.scrollTop += Math.max(-40, Math.min(40, over / 2));
      const now = at(pointer.x, pointer.y);
      const b = { x: Math.min(start.x, now.x), y: Math.min(start.y, now.y), w: Math.abs(now.x - start.x), h: Math.abs(now.y - start.y) };
      if (!live && b.w < 4 && b.h < 4) return;
      live = true;
      setBox(b);
      const hit = new Set(base);
      for (const node of el.querySelectorAll<HTMLElement>("[data-path]")) {
        const nr = node.getBoundingClientRect();
        const n = { x: nr.left - r.left + el.scrollLeft, y: nr.top - r.top + el.scrollTop };
        if (n.x < b.x + b.w && n.x + nr.width > b.x && n.y < b.y + b.h && n.y + nr.height > b.y) hit.add(node.dataset.path!);
      }
      latest.current.onMarquee(hit);
    };
    const tick = () => { update(); raf = win.requestAnimationFrame(tick); };
    const move = (e: MouseEvent) => { pointer = { x: e.clientX, y: e.clientY }; };
    const up = (e: MouseEvent) => {
      win.cancelAnimationFrame(raf);
      // Where it was let go counts, even when no frame ran since the last move.
      pointer = { x: e.clientX, y: e.clientY };
      update();
      win.removeEventListener("mousemove", move);
      win.removeEventListener("mouseup", up);
      setBox(null);
    };
    win.addEventListener("mousemove", move);
    win.addEventListener("mouseup", up);
    raf = win.requestAnimationFrame(tick);
  };
  const overlay = box && (
    <div aria-hidden className="pointer-events-none absolute z-10 rounded-sm border"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h, borderColor: "var(--accent)", background: "color-mix(in srgb, var(--accent) 14%, transparent)" }} />
  );
  return { ref, onMouseDown, onScroll, overlay };
}

function RenameBox({ e, onRename }: { e: Entry; onRename: (e: Entry, name: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const i = ref.current;
    if (!i) return;
    i.focus();
    // The name without its extension, as Explorer selects it.
    const dot = e.dir ? -1 : e.name.lastIndexOf(".");
    i.setSelectionRange(0, dot > 0 ? dot : e.name.length);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Once only: Enter moves focus back to the listing, and the blur that follows would rename a
  // second time, which on a phone asks to merge the renamed folder into itself.
  const ended = useRef(false);
  const done = (name: string | null) => {
    if (ended.current) return;
    ended.current = true;
    onRename(e, name === null || name.trim() === "" || name === e.name ? null : name.trim());
  };
  return (
    <input ref={ref} defaultValue={e.name} aria-label={`Rename ${e.name}`}
      onClick={(ev) => ev.stopPropagation()} onDoubleClick={(ev) => ev.stopPropagation()}
      onKeyDown={(ev) => { ev.stopPropagation(); if (ev.key === "Enter") done(ev.currentTarget.value); if (ev.key === "Escape") done(null); }}
      onBlur={(ev) => done(ev.currentTarget.value)}
      className="min-w-0 flex-1 rounded border border-[var(--accent)] bg-elev px-1 text-[12.5px] text-text-primary outline-none" />
  );
}

/** Which of the quieter columns a row shows (columns.ts); their widths come from --file-cols. */
type Shown = Pick<Cols, "date" | "type" | "size">;

const Row = memo(function Row({ e, on, focus, dim, renaming, theme, p, cols }: {
  e: Entry; on: boolean; focus: boolean; dim: boolean; renaming: boolean; theme: ReturnType<typeof themeById>; p: Latest; cols: Shown;
}) {
  return (
    <div role="row" aria-selected={on} data-path={e.path} {...dropDir(e)}
      onMouseDown={(ev) => press(p.current, e, ev, !!(ev.target as HTMLElement).closest("[data-name]"))} onDoubleClick={() => p.current.onOpen(e)}
      onContextMenu={(ev) => { ev.preventDefault(); p.current.onMenu(e, ev); }}
      style={{ gridTemplateColumns: "var(--file-cols)" }}
      className={"grid h-[30px] cursor-default select-none items-center rounded-md px-2.5 text-[12.5px] "
        + (on ? "bg-[var(--accent-soft)] text-text-primary" : "text-text-secondary hover:bg-white/5")
        + (focus ? " outline outline-1 outline-[var(--accent)]" : "")
        + (dim ? " opacity-55" : "")}>
      <span className="flex min-w-0 items-center gap-2">
        <FileIcon icon={e.dir ? theme.folder(e.name, false) : theme.file(e.name)} size={15} />
        {renaming ? <RenameBox e={e} onRename={(x, n) => p.current.onRename(x, n)} /> : <span data-name className="truncate">{e.name}</span>}
      </span>
      {cols.date && <span className="truncate text-text-muted">{when(e.mtimeMs)}</span>}
      {cols.type && <span className="truncate text-text-muted">{typeLabel(e)}</span>}
      {cols.size && <span className="text-right text-text-muted">{e.dir ? "" : sizeLabel(e.size)}</span>}
    </div>
  );
});

export function Details(p: ListProps) {
  const theme = themeById(useEditorSettings().iconTheme);
  const latest = useLatest(p);
  const marquee = useMarquee(p, true);
  const box = useRef<HTMLDivElement>(null);
  // The columns' widths, as dragged (saved when a drag ends), and which fit (columns.ts). The
  // widths reach the rows as --file-cols, so a drag redraws the template rather than every row; the
  // rows see only which columns show.
  const [widths, setWidths] = useState<ColWidths>(() => ({ ...DEFAULT_WIDTHS, ...getState().colWidths }));
  const all = colsFor(useWidth(box), widths);
  const cols = useMemo<Shown>(() => ({ date: all.date, type: all.type, size: all.size }), [all.date, all.type, all.size]);
  const save = (next: ColWidths) => { setWidths(next); update({ colWidths: next }); };
  const resize = (k: ColKey) => (ev: React.MouseEvent) => {
    ev.preventDefault(); ev.stopPropagation();
    const win = ev.currentTarget.ownerDocument.defaultView ?? window, x0 = ev.clientX, start = widths[k];
    let last = widths;
    const move = (e: MouseEvent) => { last = { ...last, [k]: dragWidth(start, e.clientX - x0) }; setWidths(last); };
    const up = () => { win.removeEventListener("mousemove", move); win.removeEventListener("mouseup", up); save(last); };
    win.addEventListener("mousemove", move);
    win.addEventListener("mouseup", up);
  };
  const head = (k: SortKey, label: string, right = false) => (
    <div className="relative flex min-w-0 items-center">
      {/* The column's left edge: dragged, it is wider or narrower; double-clicked, back to its default. */}
      {k !== "name" && <span onMouseDown={resize(k as ColKey)} title="Drag to resize, double-click to reset"
        onDoubleClick={() => save({ ...widths, [k]: DEFAULT_WIDTHS[k as ColKey] })}
        className="absolute inset-y-0 -left-2 z-10 w-2 cursor-col-resize rounded-sm transition-colors hover:bg-[var(--accent)]" />}
      <button onClick={() => p.onSort(k)} className={"flex min-w-0 flex-1 items-center gap-1 hover:text-text-primary " + (right ? "justify-end" : "") + (p.sort === k ? " text-text-secondary" : "")}>
        <span className="truncate">{label}</span>{p.sort === k && (p.asc ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
      </button>
    </div>
  );
  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col" style={{ "--file-cols": all.template } as React.CSSProperties} onContextMenu={(ev) => { if (ev.target === ev.currentTarget) p.onMenu(null, ev); }}>
      <div className="grid h-8 shrink-0 items-center border-b border-subtle px-4 text-[11.5px] text-text-muted" style={{ gridTemplateColumns: "var(--file-cols)" }}>
        {head("name", "Name")}{cols.date && head("date", "Date modified")}{cols.type && head("type", "Type")}{cols.size && head("size", "Size", true)}
      </div>
      <div role="grid" aria-label="Files" ref={marquee.ref} onMouseDown={marquee.onMouseDown} onScroll={marquee.onScroll} {...{ [DROP]: p.cwd }}
        className="scroll-thin relative min-h-0 flex-1 overflow-y-auto px-1.5 py-1"
        onContextMenu={(ev) => { if (ev.target === ev.currentTarget) { ev.preventDefault(); p.onMenu(null, ev); } }}>
        {inGroups(p, (e) => (
          <Row key={e.path} e={e} on={p.selected.has(e.path)} focus={p.focus === e.path} dim={p.cut.has(e.path) || !!e.hidden}
            renaming={p.renaming === e.path} theme={theme} p={latest} cols={cols} />
        ))}
        {marquee.overlay}
      </div>
    </div>
  );
}

const TILE = [0, 96, 132, 180, 240];

const Tile = memo(function Tile({ e, size, on, focus, dim, renaming, p }: { e: Entry; size: number; on: boolean; focus: boolean; dim: boolean; renaming: boolean; p: Latest }) {
  const theme = themeById(useEditorSettings().iconTheme);
  const kind = previewKind(e.name);
  // An SVG is drawn as itself: Windows' thumbnail for one is only the file type's icon.
  const svg = !e.dir && !isRemote(e.path) && !isDevice(e.path) && /\.svg$/i.test(e.name);
  const thumbable = !svg && !e.dir && !isRemote(e.path) && !isAdb(e.path) && (kind === "image" || kind === "photo" || kind === "media" || kind === "pdf");
  const thumb = useThumb(e.path, e.mtimeMs, Math.round(TILE[size] * 1.5), thumbable);
  const url = svg ? `${convertFileSrc(e.path)}?v=${e.mtimeMs}` : thumb;
  return (
    <div role="gridcell" aria-selected={on} data-path={e.path} {...dropDir(e)}
      onMouseDown={(ev) => press(p.current, e, ev)} onDoubleClick={() => p.current.onOpen(e)}
      onContextMenu={(ev) => { ev.preventDefault(); p.current.onMenu(e, ev); }}
      className={"flex cursor-default select-none flex-col gap-1.5 rounded-lg p-1.5 "
        + (on ? "bg-[var(--accent-soft)]" : "hover:bg-white/5") + (focus ? " outline outline-1 outline-[var(--accent)]" : "") + (dim ? " opacity-55" : "")}>
      <div className="grid place-items-center overflow-hidden rounded-md bg-elev"
        style={{ height: Math.round(TILE[size] * 0.75), ...(svg && url ? { background: "repeating-conic-gradient(#e8e8e8 0 25%, #f8f8f8 0 50%) 0 0 / 16px 16px" } : {}) }}>
        {url ? <img src={url} alt="" className="max-h-full max-w-full object-contain" />
          : <FileIcon icon={e.dir ? theme.folder(e.name, false) : theme.file(e.name)} size={Math.round(TILE[size] / 3)} />}
      </div>
      {renaming ? <RenameBox e={e} onRename={(x, n) => p.current.onRename(x, n)} />
        : <span className={"line-clamp-2 break-all text-center text-[12px] " + (on ? "text-text-primary" : "text-text-secondary")}>{e.name}</span>}
    </div>
  );
});

export function Grid(p: ListProps & { size: number }) {
  const latest = useLatest(p);
  const marquee = useMarquee(p);
  return (
    <div role="grid" aria-label="Files" ref={marquee.ref} onMouseDown={marquee.onMouseDown} onScroll={marquee.onScroll} {...{ [DROP]: p.cwd }}
      className="scroll-thin relative min-h-0 flex-1 overflow-y-auto p-3"
      onContextMenu={(ev) => { if (ev.target === ev.currentTarget) { ev.preventDefault(); p.onMenu(null, ev); } }}>
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${TILE[p.size]}px, 1fr))` }}
        onContextMenu={(ev) => { if (ev.target === ev.currentTarget) { ev.preventDefault(); p.onMenu(null, ev); } }}>
        {inGroups(p, (e) => (
          <Tile key={e.path} e={e} size={p.size} on={p.selected.has(e.path)} focus={p.focus === e.path}
            dim={p.cut.has(e.path) || !!e.hidden} renaming={p.renaming === e.path} p={latest} />
        ))}
      </div>
      {marquee.overlay}
    </div>
  );
}
