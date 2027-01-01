import { type GearCell, GEAR_KINDS, type GearItem, type GearKind, type GearRow } from '@t-cap/shared';
import { filePrint, fromItemFile, print, slugOf } from './formats.js';
import { wordsPrint } from './rules.js';
import type { Found, Scan } from './toolbox.js';

/** Something T-Cap keeps itself, in the shape it has in a tool. */
export interface LibraryGear {
  id: string;
  item: GearItem;
}

export const printOfItem = (i: GearItem) => print({ ...i, filePrints: i.files?.map((f) => filePrint(f.path, fromItemFile(f))) });

/**
 * One row for each thing by kind and name, whichever tools it is in. When copies differ, the row
 * speaks for T-Cap's own copy, else for the one most tools have, else for the newest.
 */
export function rowsOf(found: Found[], library: LibraryGear[], own: Scan['own'] = []): GearRow[] {
  const rows = new Map<string, { found: Found[]; lib?: LibraryGear }>();
  const at = (key: string) => rows.get(key) ?? rows.set(key, { found: [] }).get(key)!;
  for (const f of found) at(`${f.kind}:${f.slug}`).found.push(f);
  for (const l of library) {
    const row = at(`${l.item.kind}:${slugOf(l.item.slug)}`);
    row.lib ??= l;
  }
  return [...rows.entries()]
    .map(([key, { found: here, lib }]): GearRow => {
      const count = new Map<string, number>();
      for (const f of here) count.set(f.print, (count.get(f.print) ?? 0) + 1);
      const best = [...here].sort((a, b) => count.get(b.print)! - count.get(a.print)! || b.modified.localeCompare(a.modified))[0];
      const main = lib ? printOfItem(lib.item) : best.print;
      const cells: Record<string, GearCell> = {};
      for (const f of here) cells[f.tool] = { state: f.print === main ? 'same' : 'differs', path: f.path, through: f.through, from: f.from, stays: f.stays, byTcap: f.byTcap };
      const kind = key.slice(0, key.indexOf(':')) as GearKind;
      if (kind === 'rule') {
        // A tool whose person wrote the same words in its own file follows them already.
        const words = lib ? wordsPrint(lib.item) : best.words;
        for (const o of own) if (words && o.words.includes(words)) for (const t of o.tools) cells[t] ??= { state: 'same', path: o.path, from: `your own ${o.path}` };
      }
      return {
        key,
        kind,
        slug: key.slice(kind.length + 1),
        name: lib?.item.name ?? best.name,
        description: lib?.item.description || best?.description || '',
        cells,
        files: (lib?.item.files?.length ?? best?.files) || undefined,
        library: lib && { id: lib.id },
      };
    })
    .sort((a, b) => GEAR_KINDS.indexOf(a.kind) - GEAR_KINDS.indexOf(b.kind) || a.name.localeCompare(b.name));
}
