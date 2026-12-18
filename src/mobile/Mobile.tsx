// Files on Deck's phone app (the `Mobile` export), drawn with Deck's phone kit: the PC's folders to browse (this
// project's, the pinned ones, home and the drives), a folder's contents with a filter, and a file's screen with what
// it is, its text or picture, and rename and delete (to the Recycle Bin, behind a confirm). Folders are read on the
// PC, every 3 s while shown, as the PC tab reads them (folders.ts).
import { useEffect, useMemo, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { File, FileText, Folder, FolderPlus, HardDrive, Home as HomeIcon, Image, Pencil, Search, Star, Trash2 } from "lucide-react";
import { fsDrives, fsHomeDir, fsRead, fsReadBytes, type Drive } from "../../shim/bridge.js";
import { Button, Group, Row, Sheet, Stack, toast, useNav } from "../../shim/mobile.js";
import { useListing } from "../folders";
import { baseName, freeLabel, joinPath, previewKind, samePath, sizeLabel, sortEntries, typeLabel, type Entry } from "../logic";
import { create, remove, rename } from "../ops";
import { getState, loadState } from "../store";

const errOf = (e: unknown) => String((e as Error)?.message ?? e);
const field = "h-11 w-full rounded-[10px] border border-subtle bg-app px-3 text-[16px] text-text-primary outline-none focus:border-[var(--accent)]";
const when = (ms: number) => (ms ? new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");
const MAX_TEXT = 200_000, MAX_IMAGE = 8 * 1024 * 1024;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", ico: "image/x-icon", svg: "image/svg+xml" };

/** A name asked for in a sheet: a new folder's, or a rename. */
function NameSheet({ title, first, action, onDone, onClose }: { title: string; first: string; action: string; onDone: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(first);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try { await onDone(name.trim()); onClose(); } catch (e) { toast(errOf(e), "error"); setBusy(false); }
  };
  return (
    <Sheet title={title} onClose={onClose}>
      <form className="flex flex-col gap-2 px-4 pb-[max(16px,env(safe-area-inset-bottom))]" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Name" autoCapitalize="off" autoCorrect="off" spellCheck={false} className={field} />
        <Button kind="primary" type="submit" disabled={busy || !name.trim()} className="w-full">{action}</Button>
      </form>
    </Sheet>
  );
}

/** What a file holds, when the phone can draw it: its text, or its picture. */
function Preview({ e }: { e: Entry }) {
  const kind = previewKind(e.name);
  const [text, setText] = useState<string | null>(null);
  const [img, setImg] = useState("");
  useEffect(() => {
    let url = "";
    if (kind === "text" && e.size <= MAX_TEXT) fsRead(e.path).then(setText, (x) => setText(`Could not read it: ${errOf(x)}`));
    if (kind === "image" && e.size <= MAX_IMAGE) {
      fsReadBytes(e.path).then((b) => {
        // Relayed from the PC as JSON, so the bytes may arrive as a plain array or an index-keyed object.
        const bytes = b instanceof Uint8Array ? b : new Uint8Array(Object.values(b as unknown as Record<string, number>));
        url = URL.createObjectURL(new Blob([bytes], { type: MIME[e.name.split(".").pop()!.toLowerCase()] ?? "image/png" }));
        setImg(url);
      }, (x) => console.warn("[files] reading the picture failed", x));
    }
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [e.path]);
  if (img) return <div className="mx-4 mt-3 overflow-hidden bg-panel" style={{ borderRadius: 14 }}><img src={img} alt={e.name} className="block max-h-[50vh] w-full object-contain" /></div>;
  if (text !== null) return (
    <Group title="Text"><pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words p-3 text-[12.5px] leading-relaxed text-text-secondary"
      style={{ fontFamily: '"Cascadia Mono", ui-monospace, Consolas, monospace' }}>{text || "(empty)"}</pre></Group>
  );
  return null;
}

function FileScreen({ e }: { e: Entry }) {
  const nav = useNav();
  const [cur, setCur] = useState(e);
  const [sheet, setSheet] = useState<"rename" | "delete" | null>(null);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-8">
      <Preview e={cur} />
      <Group>
        <Row label="Type" value={typeLabel(cur)} />
        <Row label="Size" value={sizeLabel(cur.size)} />
        <Row label="Modified" value={when(cur.mtimeMs)} />
      </Group>
      <Group title="Where"><p className="break-all p-4 text-[14px] leading-relaxed text-text-secondary" style={{ userSelect: "text" }}>{cur.path}</p></Group>
      <div className="mx-4 mt-6 flex flex-col gap-2">
        <Button icon={<Pencil size={17} />} onClick={() => setSheet("rename")} className="w-full">Rename</Button>
        <Button kind="danger" icon={<Trash2 size={17} />} onClick={() => setSheet("delete")} className="w-full">Delete</Button>
      </div>
      <AnimatePresence>
        {sheet === "rename" && <NameSheet title="Rename" first={cur.name} action="Rename" onClose={() => setSheet(null)}
          onDone={async (name) => { const to = await rename(cur.path, name); setCur({ ...cur, name, path: to }); toast(`Renamed to ${name}`); }} />}
        {sheet === "delete" && (
          <Sheet title={`Delete ${cur.name}?`} onClose={() => setSheet(null)}>
            <p className="px-4 pb-3 text-[14px] leading-[1.5] text-text-secondary">It goes to the PC's Recycle Bin, where it can be restored.</p>
            <div className="flex flex-col gap-2 px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
              <Button kind="danger" onClick={() => void remove([cur.path], false).then(() => { toast(`Deleted ${cur.name}`); setSheet(null); nav.back(); }, (x) => toast(errOf(x), "error"))} className="w-full">Delete</Button>
              <Button onClick={() => setSheet(null)} className="w-full">Cancel</Button>
            </div>
          </Sheet>
        )}
      </AnimatePresence>
    </div>
  );
}

function FolderScreen({ path }: { path: string }) {
  const nav = useNav();
  const l = useListing(path);
  const [q, setQ] = useState("");
  const [sheet, setSheet] = useState(false);
  const want = q.trim().toLowerCase();
  const list = useMemo(() => {
    const all = sortEntries(l.entries.filter((e) => !e.hidden && (!want || e.name.toLowerCase().includes(want))), "name", true);
    return [...all.filter((e) => e.dir), ...all.filter((e) => !e.dir)];
  }, [l.entries, want]);
  const open = (e: Entry) => nav.push(e.dir ? <FolderScreen path={e.path} /> : <FileScreen e={e} />, e.name);
  const icon = (e: Entry) => e.dir ? <Folder size={19} /> : previewKind(e.name) === "image" ? <Image size={19} /> : previewKind(e.name) === "text" ? <FileText size={19} /> : <File size={19} />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-8">
      <div className="mx-4 mt-3 flex gap-2">
        <div className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-[10px] bg-panel px-3">
          <Search size={16} className="shrink-0 text-text-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Filter ${baseName(path) || path}`} aria-label="Filter" inputMode="search"
            autoCapitalize="off" autoCorrect="off" spellCheck={false} className="min-w-0 flex-1 bg-transparent text-[15px] text-text-primary outline-none placeholder:text-text-muted" />
        </div>
        <button aria-label="New folder" onClick={() => setSheet(true)} className="grid shrink-0 place-items-center rounded-[10px] bg-panel text-text-secondary active:bg-white/10" style={{ width: 44, height: 44 }}><FolderPlus size={19} /></button>
      </div>
      {l.loading ? <p className="mx-5 mt-4 text-[14px] text-text-muted">Reading the folder…</p>
        : l.error ? <p className="mx-5 mt-4 text-[14px] text-[rgb(var(--tone-red-400))]">{l.error}</p>
        : (
          <Group title={`${list.length} item${list.length === 1 ? "" : "s"}`}>
            {!list.length && <p className="px-4 py-3 text-[14px] text-text-muted">{want ? "Nothing matches." : "Empty."}</p>}
            {list.map((e) => <Row key={e.path} icon={icon(e)} label={<span className="block truncate">{e.name}</span>}
              note={e.dir ? when(e.mtimeMs) : `${sizeLabel(e.size)} · ${when(e.mtimeMs)}`} onClick={() => open(e)} />)}
          </Group>
        )}
      <AnimatePresence>
        {sheet && <NameSheet title="New folder" first="New folder" action="Make it" onClose={() => setSheet(false)}
          onDone={async (name) => { await create(path, name, true); toast(`Made ${name}`); }} />}
      </AnimatePresence>
    </div>
  );
}

function Home({ cwd }: { cwd: string }) {
  const nav = useNav();
  const [home, setHome] = useState("");
  const [drives, setDrives] = useState<Drive[]>([]);
  const [pins, setPins] = useState(getState().pins ?? []);
  useEffect(() => {
    fsHomeDir().then(setHome, (e) => console.warn("[files] home folder failed", e));
    fsDrives().then(setDrives, (e) => console.warn("[files] reading the drives failed", e));
    loadState().then(() => setPins(getState().pins ?? []), (e) => console.warn("[files] reading the pins failed", e));
  }, []);
  const go = (path: string, title?: string) => nav.push(<FolderScreen path={path} />, title || baseName(path) || path);
  const folders = cwd.split("|").filter(Boolean);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-8">
      {folders.length > 0 && <Group title="This project">{folders.map((f) => <Row key={f} icon={<Folder size={19} />} label={baseName(f)} note={f} onClick={() => go(f)} />)}</Group>}
      {home && (
        <Group title="Places">
          <Row icon={<HomeIcon size={19} />} label="Home" onClick={() => go(home, "Home")} />
          {["Desktop", "Documents", "Downloads", "Pictures"].filter((n) => !pins.some((p) => samePath(p.path, joinPath(home, n)))).map((n) => <Row key={n} icon={<Folder size={19} />} label={n} onClick={() => go(joinPath(home, n), n)} />)}
        </Group>
      )}
      {pins.length > 0 && <Group title="Pinned">{pins.map((p) => <Row key={p.path} icon={<Star size={19} />} label={p.name || baseName(p.path)} onClick={() => go(p.path, p.name)} />)}</Group>}
      {drives.length > 0 && (
        <Group title="Drives">
          {drives.map((d) => <Row key={d.path} icon={<HardDrive size={19} />} label={d.label ? `${d.label} (${d.path.replace(/[\\/]$/, "")})` : d.path} note={d.total ? freeLabel(d.free) : undefined} onClick={() => go(d.path, d.label || d.path)} />)}
        </Group>
      )}
    </div>
  );
}

export function Mobile({ cwd = "" }: { cwd?: string }) {
  return <div className="flex h-full min-h-0 flex-col bg-app text-text-primary"><Stack root={<Home cwd={cwd} />} /></div>;
}
