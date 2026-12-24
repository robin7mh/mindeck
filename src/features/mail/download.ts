import { ipc } from '@shared/ipc/client'

/**
 * An attachment onto this browser (the web UI on a paired device): piece by piece
 * (`mail:attachmentRead`), then the browser's own download — never shown in a tab
 * (a blob of this origin could run an HTML attachment's scripts here).
 */
export async function downloadAttachment(id: string, part: string): Promise<string> {
  const pieces: BlobPart[] = []
  let offset = 0
  for (;;) {
    const chunk = await ipc('mail:attachmentRead', { id, part, offset })
    const bytes = Uint8Array.from(atob(chunk.data), (c) => c.charCodeAt(0))
    pieces.push(bytes)
    offset += bytes.length
    if (!chunk.eof) continue
    const url = URL.createObjectURL(new Blob(pieces, { type: 'application/octet-stream' }))
    const link = document.createElement('a')
    link.href = url
    link.download = chunk.filename
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    return chunk.filename
  }
}
