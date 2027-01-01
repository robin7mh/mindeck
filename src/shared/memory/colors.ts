/** Folder → palette slot: the same color in the graph, the lists and on every device. The vault's root is a folder too. */
export function folderColors(notes: readonly { folder: string }[]): Map<string, number> {
  const folders = [...new Set(notes.map((n) => n.folder))].sort((a, b) => a.localeCompare(b))
  return new Map(folders.map((f, i) => [f, i]))
}
