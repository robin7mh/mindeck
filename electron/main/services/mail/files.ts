import { access, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { MailFiles } from '@shared/mail/files'
import { readJsonOrThrow } from '../../lib/jsonFile'
import { writeAtomic } from '../../lib/writeAtomic'

/** A folder of this machine for the mail: files 0600 in folders 0700. */
export function diskFiles(root: string): MailFiles {
  const at = (path: string): string => join(root, path)
  return {
    read: (path) =>
      readFile(at(path)).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null
        throw err
      }),
    readJson: (path) => readJsonOrThrow(at(path)),
    write: async (path, data) => {
      await mkdir(dirname(at(path)), { recursive: true, mode: 0o700 })
      await writeAtomic(at(path), data, 0o600)
    },
    remove: (path) => rm(at(path), { recursive: true, force: true }),
    list: (path) => readdir(at(path)).catch(() => []),
    has: (path) =>
      access(at(path)).then(
        () => true,
        () => false
      ),
    within: (path) => diskFiles(at(path))
  }
}
