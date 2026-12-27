import type { NotePath } from '@shared/types/memory'
import { rewriteLinks } from './linkEdit'
import type { MemoryIndex } from './MemoryIndex'

/**
 * The notes whose links must follow when notes move (old path → new path), with their new text, under the
 * path they have afterwards. Planned while the old names still resolve. Name-style links only change when
 * the name does; path-style links follow the new path.
 */
export function linkRewrites(index: MemoryIndex, moves: Map<NotePath, NotePath>): Map<NotePath, string> {
  const rewrites = new Map<NotePath, string>()
  for (const { path } of index.list()) {
    const raw = index.rawOf(path)!
    const next = rewriteLinks(raw, (target) => {
      const hit = index.resolve(target)
      const moved = hit ? moves.get(hit) : undefined
      if (!hit || !moved) return null
      const movedNoExt = moved.replace(/\.md$/i, '')
      if (target.includes('/') || /\.md$/i.test(target)) return movedNoExt
      const oldName = hit.slice(hit.lastIndexOf('/') + 1).replace(/\.md$/i, '')
      const newName = movedNoExt.slice(movedNoExt.lastIndexOf('/') + 1)
      return oldName === newName ? null : newName
    })
    if (next !== raw) rewrites.set(moves.get(path) ?? path, next)
  }
  return rewrites
}
