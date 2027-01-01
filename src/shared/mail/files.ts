import type { MimeInput } from './compose'
import type { ParsedMessage } from './html'

/**
 * Where the mail is kept: a folder's files, by their path below it (`/` between the parts). The desktop's disk,
 * the phone's documents. Only this user can read them.
 */
export interface MailFiles {
  /** Null: not there. Throws when it can't be read. */
  read(path: string): Promise<Uint8Array | null>
  /** Undefined: not there, or damaged (then set aside). Throws when it can't be read right now: never write over it then. */
  readJson<T>(path: string): Promise<T | undefined>
  /** The whole file or none of it, also after a crash; one file's writes land in order. Its folders are made. */
  write(path: string, data: string | Uint8Array): Promise<void>
  /** A file, or a folder with all in it; fine when it isn't there. */
  remove(path: string): Promise<void>
  /** The names in a folder; none when it isn't there. */
  list(path: string): Promise<string[]>
  has(path: string): Promise<boolean>
  /** A folder of it, as its own. */
  within(path: string): MailFiles
}

/** What the mail needs of the machine it runs on. */
export interface MailPlatform {
  files: MailFiles
  uuid(): string
  /** A raw message taken apart, its HTML safe (html.ts). */
  parse(source: Uint8Array): Promise<ParsedMessage>
  /** A finished mail: text and HTML (multipart/alternative), its attachments, the reply's headers. */
  build(input: MimeInput): Promise<Uint8Array>
  /** A file's type by its name. */
  typeOf(filename: string): string
}

