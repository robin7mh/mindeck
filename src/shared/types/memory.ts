// Memory = an Obsidian-compatible markdown vault (architecture §5, §11.2).
// Files are the source of truth; everything here is a read model computed from
// them. Pure module (no DOM/Node/Electron) so it compiles under both tsconfigs.

/** Graph coloring: one color per top-level folder, or a single one (the desktop: the app's accent). */
export type GraphColorMode = 'colorful' | 'single'

/** Palette keys — mapped to CSS tokens in the renderer (`--graph-<key>`). */
export const GRAPH_COLORS = ['cyan', 'blue', 'purple', 'pink', 'amber', 'green', 'orange', 'lime'] as const
export type GraphColor = (typeof GRAPH_COLORS)[number]

export interface GraphStyle {
  mode: GraphColorMode
  /**
   * Kept for older phone apps, which drew `single` in a color of their own.
   * The desktop and the phone draw `single` in the accent chosen under
   * Settings → Appearance and keep this as it is.
   */
  color: GraphColor
}

/** In the accent at first, as the rest of the app; one hue per folder is the extra you switch on. */
export const DEFAULT_GRAPH_STYLE: GraphStyle = { mode: 'single', color: 'cyan' }

export interface VaultStatus {
  /** Absolute vault root (configured, or the default location). */
  root: string
  /** Where "Create Mindeck vault" puts a new vault. */
  defaultRoot: string
  /** Folder name shown in the UI. */
  name: string
  isDefault: boolean
  /** False until the vault folder exists (it is created lazily, never at boot). */
  exists: boolean
  noteCount: number
  graphStyle: GraphStyle
  dailyNotes: DailyNotesSettings
  /** The synced memory in Mindeck Cloud this vault is kept in step with, if it is. */
  cloudVault?: string
}

/** The memory synced through Mindeck Cloud (end-to-end encrypted), as this core does it. */
export interface MemoryCloudStatus {
  signedIn: boolean
  /** This core takes part. */
  on: boolean
  /** The account has a synced memory (null: not asked yet, or unreachable). */
  exists: boolean | null
  syncing: boolean
  syncedAt: string | null
  /** How much of it is used, in bytes. */
  used: number
  quota: number
  /** Why the last sync did not go through (a code), until one does. `many-gone`, `other-folder`: waits for the user. */
  error: string | null
  /** With `many-gone`: how many notes. */
  gone?: number
  /** Notes kept beside the cloud's, because both had changed (newest last). */
  copies: NotePath[]
  /** Files that stay on this computer: too large. */
  tooLarge: NotePath[]
}

/** `delete`/`restore`: what to do with the notes gone here; `this-folder`: sync the folder chosen now. */
export type MemoryCloudDecision = 'delete' | 'restore' | 'this-folder'

/** Vault-relative POSIX path, e.g. `Projekte/Mindeck.md`. Identity in the UI. */
export type NotePath = string

export interface NoteMeta {
  path: NotePath
  /** Filename without `.md` — what `[[wikilinks]]` resolve against. */
  title: string
  /** Top-level folder ('' for the vault root) — drives colorful graph groups. */
  folder: string
  tags: string[]
  /** Frontmatter `type` (personal, project, decision, …) if present. */
  type?: string
  modifiedAt: string
  /** Outgoing + incoming resolved links. */
  linkCount: number
}

/** Which version of a note there is, for a phone that keeps a copy of the vault (`textVersion`). */
export interface NoteVersion {
  path: NotePath
  version: string
  modifiedAt: string
}

/** A note's file as it is, for that copy. */
export interface NoteText extends NoteVersion {
  raw: string
}

export interface Note extends NoteMeta {
  /** Full file text, frontmatter included — what the editor edits. */
  raw: string
  /** Body without the frontmatter block — what the preview renders. */
  body: string
  /** Parsed YAML frontmatter (empty when absent or invalid). */
  frontmatter: Record<string, unknown>
  /** Notes linking here. */
  backlinks: NoteMeta[]
  /** Each outgoing link target as written → resolved note path (null = unresolved). */
  links: Record<string, NotePath | null>
}

export interface GraphNode {
  /** NotePath for files; `ghost:<target>` for unresolved links. */
  id: string
  title: string
  folder: string
  /** Unresolved `[[link]]` with no file behind it (Obsidian shows these too). */
  ghost: boolean
  degree: number
}

export interface GraphEdge {
  source: string
  target: string
}

export interface MemoryGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export interface SearchHit {
  path: NotePath
  title: string
  /** The best stretch of the note (whitespace collapsed, `…` where cut). */
  snippet: string
  /** [from, to) of each match within `snippet`. */
  matches?: [number, number][]
  /** [from, to) of each match within `title`. */
  titleMatches?: [number, number][]
}

/** Daily notes: one note per day, `YYYY-MM-DD.md` in `folder`, started from `template`. */
export interface DailyNotesSettings {
  /** Vault-relative folder ('' = the vault root). */
  folder: string
  /** Vault-relative path of the template note ('' = start empty). */
  template: string
}

export const DEFAULT_DAILY_NOTES: DailyNotesSettings = { folder: 'Daily', template: '' }

/** Where templates live (Obsidian's core plugin default). */
export const TEMPLATES_FOLDER = 'Templates'
/** Where pasted and dropped files go. */
export const ATTACHMENTS_FOLDER = 'attachments'

/** Pictures a note can show inline (`![[x.png]]`, `![](x.png)`). */
export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg'] as const

/** Recordings a note plays (`![[x.m4a]]`): what Mindeck's voice notes are, and what every player knows. */
export const AUDIO_EXTS = ['m4a', 'mp3', 'wav', 'ogg'] as const

const MEDIA_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg'
}

/** Files that sit next to notes and are linked, not notes themselves. */
const ATTACHMENT_EXTS = new Set<string>([...IMAGE_EXTS, ...AUDIO_EXTS, 'heic', 'tif', 'tiff', 'pdf', 'flac', 'mp4', 'mov', 'webm', 'mkv', 'zip', 'csv', 'canvas'])

/** `[[bild.png]]` points at an attachment, `[[Notiz]]` / `[[v1.2 Plan]]` at a note. */
export function isAttachmentTarget(target: string): boolean {
  const m = /\.([a-z0-9]+)$/i.exec(target.trim())
  return !!m && ATTACHMENT_EXTS.has(m[1].toLowerCase())
}

/** `bild.PNG` → a picture Mindeck shows inline. */
export function isImageTarget(target: string): boolean {
  const m = /\.([a-z0-9]+)$/i.exec(target.trim())
  return !!m && (IMAGE_EXTS as readonly string[]).includes(m[1].toLowerCase())
}

/** The MIME type of a picture or recording a note shows; null for every other file. */
export function mediaType(target: string): string | null {
  const m = /\.([a-z0-9]+)$/i.exec(target.trim())
  return (m && MEDIA_TYPES[m[1].toLowerCase()]) ?? null
}

/** `memo.m4a` → a recording Mindeck plays inline. */
export const isAudioTarget = (target: string): boolean => mediaType(target)?.startsWith('audio/') ?? false

/** A vault file for the renderer: a picture or recording as a data: URL. */
export interface VaultAttachment {
  /** Vault-relative path. */
  path: string
  mime: string
  dataUrl: string
}

/** Pushed after any vault change (Mindeck's own writes or external edits). */
export interface MemoryChanged {
  /** Changed paths, or undefined after a full rescan. */
  paths?: NotePath[]
}
