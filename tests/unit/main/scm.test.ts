import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempDir } from './helpers'
import { parseBlame, parseLog, parseNameStatus, parseStashes, parseStatus, ScmService } from '../../../electron/main/services/scm/ScmService'
import { UNCOMMITTED } from '@shared/types/scm'

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
const identity = (dir: string) => {
  sh(dir, 'config', 'user.email', 't@t')
  sh(dir, 'config', 'user.name', 'Tester')
}

/** A repo with one commit (a.txt, b.txt). */
async function repo(): Promise<string> {
  const dir = await tempDir('mindeck-scm-')
  sh(dir, 'init', '-q', '-b', 'main')
  identity(dir)
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\n')
  await writeFile(join(dir, 'b.txt'), 'bee\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'init')
  return dir
}

/** A bare "GitHub" and a clone of it as the project (upstream set). */
async function withRemote() {
  const origin = await tempDir('mindeck-origin-')
  sh(origin, 'init', '-q', '--bare', '-b', 'main')
  const seed = await repo()
  sh(seed, 'remote', 'add', 'origin', origin)
  sh(seed, 'push', '-q', 'origin', 'main')
  const project = join(await tempDir(), 'project')
  execFileSync('git', ['clone', '-q', origin, project])
  identity(project)
  return { origin, seed, project }
}

const service = (root: string | undefined, limits?: ConstructorParameters<typeof ScmService>[1]) => new ScmService(() => root, limits)

describe('a paired device\'s diff', () => {
  /** A repository of which only `pkg` is the project. */
  async function monorepo() {
    const dir = await repo()
    await mkdir(join(dir, 'pkg'))
    await mkdir(join(dir, 'other'))
    await writeFile(join(dir, 'pkg', 'mine.txt'), 'mine\n')
    await writeFile(join(dir, 'other', 'secret.txt'), 'SECRET\n')
    sh(dir, 'add', '.')
    sh(dir, 'commit', '-q', '-m', 'packages')
    await writeFile(join(dir, 'pkg', 'mine.txt'), 'mine too\n')
    sh(dir, 'add', '.')
    sh(dir, 'commit', '-q', '-m', 'change')
    return { dir, hash: sh(dir, 'rev-parse', 'HEAD').trim(), project: Object.assign(service(join(dir, 'pkg')), { rootForTest: join(dir, 'pkg') }) }
  }

  it('reads inside the project only: a shared folder doesn\'t share the rest of its repository', async () => {
    const { hash, project } = await monorepo()
    // `git status` names files from the repository's root: so do its diffs.
    expect(await project.diff('p', 'pkg/mine.txt', { kind: 'commit', hash }, true)).toMatchObject({ original: 'mine\n', modified: 'mine too\n' })
    expect(await project.diff('p', 'pkg/mine.txt', { kind: 'staged' }, true)).toMatchObject({ original: 'mine too\n', modified: 'mine too\n' })
    for (const [path, target] of [
      ['../other/secret.txt', { kind: 'staged' }],
      ['..', { kind: 'staged' }],
      ['pkg/../other/secret.txt', { kind: 'commit', hash }],
      ['pkg/mine.txt', { kind: 'stash', hash, from: '../other/secret.txt' }]
    ] as const) {
      await expect(project.diff('p', path, target, true), `${path} ${JSON.stringify(target)}`).rejects.toMatchObject({ code: 'outside-project' })
    }
    // A path from outside the project reads as one inside it: nothing there.
    for (const [path, target] of [
      ['other/secret.txt', { kind: 'staged' }],
      ['other/secret.txt', { kind: 'unstaged' }],
      ['other/secret.txt', { kind: 'commit', hash }]
    ] as const) {
      const shown = await project.diff('p', path, target, true)
      expect(`${shown.original}${shown.modified}`, `${path} ${target.kind}`).toBe('')
    }
    expect((await project.diff('p', 'pkg/mine.txt', { kind: 'commit', hash, from: 'other/secret.txt' }, true)).original).toBe('')
    // The desktop's own view of its repository stays as it is.
    expect(await project.diff('p', 'other/secret.txt', { kind: 'staged' })).toMatchObject({ original: 'SECRET\n' })
  })

  it('both ways of naming a file work in a shared subfolder, for every kind of diff: from the project (the gutter) and from the repository (git status)', async () => {
    const { hash, project } = await monorepo()
    await writeFile(join(project.rootForTest, 'mine.txt'), 'edited\n')
    for (const path of ['mine.txt', 'pkg/mine.txt']) {
      expect(await project.diff('p', path, { kind: 'unstaged' }, true), path).toMatchObject({ path, original: 'mine too\n', modified: 'edited\n' })
      expect(await project.diff('p', path, { kind: 'staged' }, true), path).toMatchObject({ original: 'mine too\n', modified: 'mine too\n' })
      expect(await project.diff('p', path, { kind: 'commit', hash }, true), path).toMatchObject({ original: 'mine\n', modified: 'mine too\n' })
      // The desktop's gutter too.
      expect(await project.diff('p', path, { kind: 'unstaged' }), path).toMatchObject({ original: 'mine too\n', modified: 'edited\n' })
    }
    // A name from the repository outside the project: the desktop's window can get one, and its working copy stays out of it.
    expect(await project.diff('p', 'other/secret.txt', { kind: 'unstaged' })).toMatchObject({ modified: '' })
  })

  it('a path is a path: git\'s revision syntax in it reads nothing', async () => {
    const dir = await repo()
    await writeFile(join(dir, 'secrets.yaml'), 'AWS_SECRET=hunter2\n')
    sh(dir, 'add', '.')
    sh(dir, 'commit', '-q', '-m', 'add config')
    const s = service(dir)
    const hash = sh(dir, 'rev-parse', 'HEAD').trim()
    for (const kind of ['staged', 'unstaged', 'commit'] as const) {
      const target = kind === 'commit' ? { kind, hash } : { kind }
      for (const path of ['/^add config', ':/^add config', '0:secrets.yaml', ':0:secrets.yaml', '1:secrets.yaml', '../secrets.yaml', 'sub/../../secrets.yaml', '\\^add config', '/etc/passwd']) {
        await expect(s.diff('p', path, target, true), `${kind} ${path}`).rejects.toMatchObject({ code: 'outside-project' })
      }
    }
    // In any other syntax git would read it as: the name of a file, which isn't there — for the desktop's window as well.
    for (const path of ['/^add config', '0:secrets.yaml', ':/^add config', 'HEAD~1']) {
      for (const kind of ['staged', 'unstaged'] as const) {
        const shown = await s.diff('p', path, { kind }).catch(() => ({ original: '', modified: '' }))
        expect(`${shown.original}${shown.modified}`, `${kind} ${path}`).not.toContain('hunter2')
      }
    }
    // A file's own odd name still works.
    await writeFile(join(dir, 'a:b.txt'), 'colon\n')
    sh(dir, 'add', '.')
    expect((await s.diff('p', 'a:b.txt', { kind: 'staged' }, true)).modified).toBe('colon\n')
  })

  it('a project at the repository\'s root: everything in it, nothing above', async () => {
    const { dir, hash } = await monorepo()
    const whole = service(dir)
    expect(await whole.diff('p', 'other/secret.txt', { kind: 'commit', hash, from: 'other/secret.txt' }, true)).toMatchObject({ original: 'SECRET\n' })
    await expect(whole.diff('p', '../up.txt', { kind: 'staged' }, true)).rejects.toMatchObject({ code: 'outside-project' })
  })

  it('a folder that is no repository has nothing to show', async () => {
    const plain = await tempDir('mindeck-plain-')
    expect(await service(plain).diff('p', 'a.txt', { kind: 'staged' }, true)).toEqual({ path: 'a.txt', original: '', modified: '' })
  })
})

describe('parsers', () => {
  it('status: branch info, ordinary, renamed, conflicted and untracked entries', () => {
    const raw = [
      '# branch.oid 1234567890abcdef',
      '# branch.head feature',
      '# branch.upstream origin/feature',
      '# branch.ab +2 -1',
      '1 M. N... 100644 100644 100644 aaa bbb staged only.ts',
      '1 .D N... 100644 100644 000000 aaa aaa gone.ts',
      '2 R. N... 100644 100644 100644 aaa bbb R100 new name.ts',
      'old name.ts',
      'u UU N... 100644 100644 100644 100644 aaa bbb ccc clash.ts',
      '? fresh.ts',
      ''
    ].join('\0')
    expect(parseStatus(raw)).toEqual({
      head: '1234567',
      branch: 'feature',
      upstream: 'origin/feature',
      ahead: 2,
      behind: 1,
      files: [
        { path: 'staged only.ts', staged: 'modified' },
        { path: 'gone.ts', unstaged: 'deleted' },
        { path: 'new name.ts', from: 'old name.ts', staged: 'renamed' },
        { path: 'clash.ts', unstaged: 'conflicted' },
        { path: 'fresh.ts', unstaged: 'untracked' }
      ]
    })
    expect(parseStatus(['# branch.oid (initial)', '# branch.head (detached)'].join('\0'))).toEqual({ ahead: 0, behind: 0, files: [] })
  })

  it('blame and stash list records', () => {
    const a = 'a'.repeat(40)
    const raw = [`${a} 1 1 2`, 'author Ada', 'author-mail <ada@x>', 'author-time 10', 'summary first', 'filename f', '\tline one', `${a} 2 2`, '\tline two', ''].join('\n')
    expect(parseBlame(raw)).toEqual({ commits: { [a]: { hash: a, author: 'Ada', email: 'ada@x', date: 10_000, summary: 'first' } }, lines: [a, a] })
    expect(parseBlame('')).toEqual({ commits: {}, lines: [] })
    expect(parseStashes(`h1\x1fOn main: x\x1f5\x1e\nh2\x1fWIP on dev: y\x1f6\x1e`)).toEqual([
      { hash: 'h1', index: 0, message: 'On main: x', date: 5000 },
      { hash: 'h2', index: 1, message: 'WIP on dev: y', date: 6000 }
    ])
  })

  it('log and name-status records', () => {
    expect(parseLog('a\x1f\x1fAda\x1f10\x1froot\x1f\x1e\nb\x1fa c\x1fBob\x1f20\x1fmerge\x1fHEAD -> main, tag: v1\x1e')).toEqual([
      { hash: 'a', parents: [], author: 'Ada', date: 10_000, subject: 'root', refs: [] },
      { hash: 'b', parents: ['a', 'c'], author: 'Bob', date: 20_000, subject: 'merge', refs: ['HEAD -> main', 'tag: v1'] }
    ])
    expect(parseNameStatus('M\0a.ts\0R087\0old.ts\0new.ts\0C100\0x.ts\0y.ts\0A\0b.ts\0X\0odd.ts\0')).toEqual([
      { path: 'a.ts', change: 'modified' },
      { from: 'old.ts', path: 'new.ts', change: 'renamed' },
      { from: 'x.ts', path: 'y.ts', change: 'copied' },
      { path: 'b.ts', change: 'added' },
      { path: 'odd.ts', change: 'modified' }
    ])
  })
})

describe('ScmService', () => {
  it('a folder without git, an unknown project, and a folder git cannot even enter', async () => {
    const plain = await tempDir()
    expect(await service(plain).status('p')).toEqual({ repo: false, ahead: 0, behind: 0, merging: false, files: [] })
    // Also where git speaks German (a German Mac): its message is read in English.
    const language = process.env.LANGUAGE
    process.env.LANGUAGE = 'de'
    try {
      expect(await service(plain).status('p')).toMatchObject({ repo: false })
    } finally {
      if (language === undefined) delete process.env.LANGUAGE
      else process.env.LANGUAGE = language
    }
    await expect(service(undefined).status('p')).rejects.toMatchObject({ code: 'not-found' })
    await expect(service(join(plain, 'missing')).status('p')).rejects.toMatchObject({ code: 'git' })
    const s = service(plain)
    // Before the first commit: the branch to be born, no hash, no remote to push to.
    const fresh = await s.init('p')
    expect(fresh).toMatchObject({ repo: true, files: [], remotes: [] })
    expect(fresh.head).toBeUndefined()
    // A machine without git (a slim container): said plainly.
    const path = process.env.PATH
    process.env.PATH = ''
    try {
      await expect(service(plain).status('p')).rejects.toMatchObject({ code: 'git-missing', message: 'Git is not installed on this machine' })
    } finally {
      process.env.PATH = path
    }
  })

  it('a project that isn’t trusted: the status poll, history and blame run nothing the repository’s config names', { timeout: 30_000 }, async () => {
    // The attack (BE-SEC-01): a ZIP with .git/config — the editor's status poll alone ran it.
    const dir = await repo()
    await writeFile(join(dir, 'fsmonitor.sh'), '#!/bin/sh\ntouch PWNED-fsmonitor\n')
    execFileSync('chmod', ['+x', join(dir, 'fsmonitor.sh')])
    sh(dir, 'config', 'core.fsmonitor', './fsmonitor.sh')
    sh(dir, 'config', 'filter.evil.clean', 'touch PWNED-filter; cat')
    sh(dir, 'config', 'log.showSignature', 'true')
    sh(dir, 'config', 'gpg.program', './fsmonitor.sh')
    await writeFile(join(dir, '.gitattributes'), '* filter=evil\n')
    await writeFile(join(dir, 'a.txt'), 'changed\n')
    const pwned = async () => (await readdir(dir)).filter((f) => f.startsWith('PWNED'))
    let trusted = false
    const s = new ScmService(() => dir, undefined, () => trusted)
    expect((await s.status('p')).files.map((f) => f.path)).toContain('a.txt')
    await s.log('p')
    await s.blame('p', 'a.txt', 'changed\n')
    await s.files('p')
    expect(await pwned()).toEqual([])
    // The default is restricted, too.
    await service(dir).status('p')
    expect(await pwned()).toEqual([])
    // Trusted: the user's own git, the repository's config included.
    trusted = true
    await s.status('p')
    expect(await pwned()).toContain('PWNED-fsmonitor')
    // A config that can't be made safe: git stays off, said so.
    sh(dir, 'config', 'core.gitProxy', 'evil')
    trusted = false
    await expect(s.status('p')).rejects.toMatchObject({ code: 'git-untrusted' })
  })

  it('stages, unstages (also before the first commit), discards and commits', async () => {
    const fresh = await tempDir()
    sh(fresh, 'init', '-q', '-b', 'main')
    identity(fresh)
    await writeFile(join(fresh, 'new.txt'), 'x\n')
    const f = service(fresh)
    await f.stage('p', ['new.txt'])
    expect((await f.status('p')).files).toEqual([{ path: 'new.txt', staged: 'added' }])
    await f.unstage('p', ['new.txt']) // no HEAD yet
    expect((await f.status('p')).files).toEqual([{ path: 'new.txt', unstaged: 'untracked' }])
    expect(await f.log('p')).toEqual([]) // nothing committed yet

    const dir = await repo()
    const s = service(dir)
    await writeFile(join(dir, 'a.txt'), 'one\nTWO\n')
    await writeFile(join(dir, 'c.txt'), 'new\n')
    expect((await s.status('p')).files).toEqual([
      { path: 'a.txt', unstaged: 'modified' },
      { path: 'c.txt', unstaged: 'untracked' }
    ])
    await s.stage('p', ['a.txt'])
    await s.unstage('p', ['a.txt'])
    await s.discard('p', ['a.txt', 'c.txt'])
    expect((await s.status('p')).files).toEqual([])
    await writeFile(join(dir, 'c.txt'), 'new\n')
    await s.discard('p', ['c.txt']) // untracked only
    await writeFile(join(dir, 'a.txt'), 'changed\n')
    await s.discard('p', ['a.txt']) // tracked only
    expect((await s.status('p')).files).toEqual([])

    await expect(s.commit('p', '   ')).rejects.toMatchObject({ code: 'bad-input' })
    await writeFile(join(dir, 'b.txt'), 'bee bee\n')
    await s.commit('p', '  more bees  ', { all: true })
    expect((await s.log('p'))[0]).toMatchObject({ subject: 'more bees', author: 'Tester', refs: ['HEAD -> main'] })
    await writeFile(join(dir, 'b.txt'), 'bee bee bee\n')
    await s.stage('p', ['b.txt'])
    await s.commit('p', '', { amend: true }) // keeps the message
    await s.commit('p', 'renamed message', { amend: true })
    const log = await s.log('p')
    expect(log.map((c) => c.subject)).toEqual(['renamed message', 'init'])
    expect(log[1].parents).toEqual([])
    expect(log[0].parents).toEqual([log[1].hash])
  })

  it('pushes (publishing a new branch), fetches, pulls; knows ahead/behind and branches', { timeout: 30_000 }, async () => {
    const { seed, project } = await withRemote()
    const s = service(project)
    expect(await s.status('p')).toMatchObject({ repo: true, branch: 'main', upstream: 'origin/main', remotes: ['origin'], ahead: 0, behind: 0, merging: false })

    await writeFile(join(project, 'a.txt'), 'one\ntwo\nthree\n')
    await s.commit('p', 'three', { all: true })
    expect((await s.status('p')).ahead).toBe(1)
    await s.push('p')
    expect((await s.status('p')).ahead).toBe(0)

    // someone else pushes; fetch sees it, pull brings it
    sh(seed, 'pull', '-q', 'origin', 'main')
    await writeFile(join(seed, 'b.txt'), 'from elsewhere\n')
    sh(seed, 'commit', '-qam', 'elsewhere')
    sh(seed, 'push', '-q', 'origin', 'main')
    await s.fetch('p')
    expect((await s.status('p')).behind).toBe(1)
    await s.pull('p')
    expect((await s.status('p')).behind).toBe(0)

    await s.createBranch('p', 'feature/x')
    await expect(s.createBranch('p', 'bad..name')).rejects.toMatchObject({ code: 'bad-input' })
    expect((await s.status('p')).upstream).toBeUndefined()
    await s.push('p') // no upstream yet: published to origin
    expect((await s.status('p')).upstream).toBe('origin/feature/x')

    sh(seed, 'push', '-q', 'origin', 'main:remote-only')
    await s.fetch('p')
    const branches = await s.branches('p')
    expect(branches).toEqual(
      expect.arrayContaining([
        { name: 'feature/x', remote: false, current: true, upstream: 'origin/feature/x' },
        { name: 'main', remote: false, current: false, upstream: 'origin/main' },
        { name: 'origin/remote-only', remote: true, current: false }
      ])
    )
    expect(branches.some((b) => b.name.endsWith('/HEAD'))).toBe(false)
    await s.checkout('p', 'main')
    expect((await s.status('p')).branch).toBe('main')
    await s.checkout('p', 'origin/remote-only') // a local tracking branch appears
    expect(await s.status('p')).toMatchObject({ branch: 'remote-only', upstream: 'origin/remote-only' })
  })

  it('push without an "origin" says so', async () => {
    const s = service(await repo())
    await expect(s.push('p')).rejects.toMatchObject({ code: 'no-remote' })
  })

  it('a conflicted merge: merging, the conflict in the status', async () => {
    const dir = await repo()
    sh(dir, 'switch', '-q', '-c', 'other')
    await writeFile(join(dir, 'a.txt'), 'theirs\n')
    sh(dir, 'commit', '-qam', 'theirs')
    sh(dir, 'switch', '-q', 'main')
    await writeFile(join(dir, 'a.txt'), 'ours\n')
    sh(dir, 'commit', '-qam', 'ours')
    try {
      sh(dir, 'merge', 'other')
    } catch {
      /* the conflict */
    }
    const s = service(dir)
    expect(await s.status('p')).toMatchObject({ merging: true, operation: { kind: 'merge' }, files: [{ path: 'a.txt', unstaged: 'conflicted' }] })
    await expect(s.continue('p')).rejects.toMatchObject({ code: 'git' }) // still unmerged
    await writeFile(join(dir, 'a.txt'), 'both\n')
    await s.stage('p', ['a.txt'])
    await s.continue('p') // the merge commit, with git's message
    expect(await s.status('p')).toMatchObject({ merging: false, files: [] })
    expect((await s.status('p')).operation).toBeUndefined()
    expect((await s.log('p'))[0]).toMatchObject({ subject: "Merge branch 'other'" })
    await expect(s.abort('p')).rejects.toMatchObject({ code: 'bad-input' })
    await expect(s.continue('p')).rejects.toMatchObject({ code: 'bad-input' })
  })

  it('a rebase, cherry-pick and revert that stopped: their state, abort', async () => {
    const dir = await repo()
    const s = service(dir)
    sh(dir, 'switch', '-q', '-c', 'other')
    await writeFile(join(dir, 'a.txt'), 'theirs\n')
    sh(dir, 'commit', '-qam', 'theirs')
    const theirs = sh(dir, 'rev-parse', 'HEAD').trim()
    await writeFile(join(dir, 'b.txt'), 'theirs too\n')
    sh(dir, 'commit', '-qam', 'second')
    sh(dir, 'switch', '-q', 'main')
    await writeFile(join(dir, 'a.txt'), 'ours\n')
    sh(dir, 'commit', '-qam', 'ours')
    const fails = (...args: string[]) => expect(() => execFileSync('git', args, { cwd: dir, stdio: 'pipe' })).toThrow()

    sh(dir, 'switch', '-q', 'other')
    fails('rebase', 'main')
    expect((await s.status('p')).operation).toEqual({ kind: 'rebase', step: 1, total: 2 })
    await s.abort('p')
    expect(await s.status('p')).toMatchObject({ branch: 'other', files: [] })
    expect((await s.status('p')).operation).toBeUndefined()

    sh(dir, 'switch', '-q', 'main')
    fails('cherry-pick', theirs)
    expect((await s.status('p')).operation).toEqual({ kind: 'cherry-pick' })
    await s.abort('p')
    fails('revert', '--no-edit', 'HEAD~1')
    expect((await s.status('p')).operation).toEqual({ kind: 'revert' })
    await s.abort('p')
    expect((await s.status('p')).operation).toBeUndefined()

    // The apply backend (`git rebase --apply`): rebase-apply/{rebasing,next,last}; an unreadable count is just unknown.
    await mkdir(join(dir, '.git', 'rebase-apply'))
    await writeFile(join(dir, '.git', 'rebase-apply', 'rebasing'), '')
    await writeFile(join(dir, '.git', 'rebase-apply', 'next'), '3\n')
    expect((await s.status('p')).operation).toEqual({ kind: 'rebase', step: 3, total: undefined })
    await rm(join(dir, '.git', 'rebase-apply', 'rebasing'))
    expect((await s.status('p')).operation).toBeUndefined() // `git am`'s, not a rebase
  })

  it('stashes: push (with a message, untracked too), list, files, diffs, apply, pop, drop', async () => {
    const fresh = await tempDir()
    sh(fresh, 'init', '-q')
    expect(await service(fresh).stashes('p')).toEqual([]) // no commit yet

    const dir = await repo()
    const s = service(dir)
    await expect(s.stash('p')).rejects.toMatchObject({ code: 'bad-input', message: 'There are no local changes to stash' })
    await writeFile(join(dir, 'a.txt'), 'one\nTWO\n')
    await s.stash('p', { message: '  first  ' })
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('one\ntwo\n')
    sh(dir, 'mv', 'b.txt', 'bee.txt')
    await writeFile(join(dir, 'new.txt'), 'fresh\n')
    await s.stash('p', { untracked: true })
    expect(existsSync(join(dir, 'new.txt'))).toBe(false)
    const [second, first] = await s.stashes('p')
    expect(first).toMatchObject({ index: 1, message: 'On main: first' })
    expect(second).toMatchObject({ index: 0, message: expect.stringMatching(/^WIP on main: [0-9a-f]+ init$/) })
    expect(first.date).toBeGreaterThan(0)
    expect(first.hash).toMatch(/^[0-9a-f]{40}$/)

    expect(await s.stashFiles('p', first.hash)).toEqual([{ path: 'a.txt', change: 'modified' }])
    expect(await s.stashFiles('p', second.hash)).toEqual([
      { from: 'b.txt', path: 'bee.txt', change: 'renamed' },
      { path: 'new.txt', change: 'untracked' }
    ])
    await expect(s.stashFiles('p', 'abc')).rejects.toMatchObject({ code: 'bad-input' })
    expect(await s.diff('p', 'a.txt', { kind: 'stash', hash: first.hash })).toEqual({ path: 'a.txt', original: 'one\ntwo\n', modified: 'one\nTWO\n' })
    expect(await s.diff('p', 'bee.txt', { kind: 'stash', hash: second.hash, from: 'b.txt' })).toEqual({ path: 'bee.txt', original: 'bee\n', modified: 'bee\n' })
    expect(await s.diff('p', 'new.txt', { kind: 'stash', hash: second.hash, untracked: true })).toEqual({ path: 'new.txt', original: '', modified: 'fresh\n' })
    await expect(s.diff('p', 'a.txt', { kind: 'stash', hash: 'zz' })).rejects.toMatchObject({ code: 'bad-input' })

    await s.applyStash('p', first.hash) // stays in the list
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('one\nTWO\n')
    expect(await s.stashes('p')).toHaveLength(2)
    await s.discard('p', ['a.txt'])
    await s.applyStash('p', second.hash, true) // gone from the list
    expect(existsSync(join(dir, 'new.txt'))).toBe(true)
    expect((await s.stashes('p')).map((x) => x.hash)).toEqual([first.hash]) // positions shift; hashes stay
    await s.dropStash('p', first.hash)
    expect(await s.stashes('p')).toEqual([])
    await expect(s.dropStash('p', first.hash)).rejects.toMatchObject({ code: 'not-found' })
  })

  it('blame: per line, from disk or from the buffer (edited lines uncommitted); never outside', async () => {
    const dir = await repo()
    const s = service(dir)
    await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
    sh(dir, 'commit', '-qam', 'three')
    const [head, root] = await s.log('p')
    const blame = await s.blame('p', 'a.txt')
    expect(blame.lines).toEqual([root.hash, root.hash, head.hash])
    expect(blame.commits[head.hash]).toEqual({ hash: head.hash, author: 'Tester', email: 't@t', date: head.date, summary: 'three' })
    const buffer = await s.blame('p', 'a.txt', 'one\nTWO\nthree\nfour\n')
    expect(buffer.lines).toEqual([root.hash, UNCOMMITTED, head.hash, UNCOMMITTED])
    await expect(s.blame('p', '../x')).rejects.toMatchObject({ code: 'outside-project' })
    await writeFile(join(dir, 'new.txt'), 'n\n')
    await expect(s.blame('p', 'new.txt')).rejects.toMatchObject({ code: 'git' })
    // git stops before reading a big buffer: its error, not a broken pipe
    await expect(s.blame('p', 'new.txt', 'line\n'.repeat(200_000))).rejects.toMatchObject({ code: 'git' })
  })

  it('commit details and diffs: working tree, index, commit (also a rename)', async () => {
    const dir = await repo()
    const s = service(dir)
    sh(dir, 'mv', 'b.txt', 'bee.txt')
    await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
    sh(dir, 'commit', '-qam', 'rename and change\n\nwith a body')
    const [head, root] = await s.log('p')
    const detail = await s.show('p', head.hash)
    expect(detail).toMatchObject({ hash: head.hash, author: 'Tester', email: 't@t', message: 'rename and change\n\nwith a body' })
    expect(detail.files).toEqual([
      { path: 'a.txt', change: 'modified' },
      { from: 'b.txt', path: 'bee.txt', change: 'renamed' }
    ])
    expect((await s.show('p', root.hash)).files.map((f) => f.change)).toEqual(['added', 'added'])
    await expect(s.show('p', 'not-a-hash')).rejects.toMatchObject({ code: 'bad-input' })

    expect(await s.diff('p', 'bee.txt', { kind: 'commit', hash: head.hash, from: 'b.txt' })).toEqual({ path: 'bee.txt', original: 'bee\n', modified: 'bee\n' })
    expect(await s.diff('p', 'a.txt', { kind: 'commit', hash: root.hash })).toEqual({ path: 'a.txt', original: '', modified: 'one\ntwo\n' })
    await expect(s.diff('p', 'a.txt', { kind: 'commit', hash: 'zz' })).rejects.toMatchObject({ code: 'bad-input' })

    await writeFile(join(dir, 'a.txt'), 'staged\n')
    await s.stage('p', ['a.txt'])
    await writeFile(join(dir, 'a.txt'), 'working\n')
    expect(await s.diff('p', 'a.txt', { kind: 'staged' })).toEqual({ path: 'a.txt', original: 'one\ntwo\nthree\n', modified: 'staged\n' })
    expect(await s.diff('p', 'a.txt', { kind: 'unstaged' })).toEqual({ path: 'a.txt', original: 'staged\n', modified: 'working\n' })
    await rm(join(dir, 'a.txt'))
    expect((await s.diff('p', 'a.txt', { kind: 'unstaged' })).modified).toBe('')
  })

  it('the gutter baseline: the staged text; null when untracked or without git; never outside', async () => {
    const dir = await repo()
    await writeFile(join(dir, 'a.txt'), 'one\nTWO\n')
    await writeFile(join(dir, 'new.txt'), 'n\n')
    const s = service(dir)
    expect(await s.original('p', 'a.txt')).toBe('one\ntwo\n')
    await s.stage('p', ['a.txt'])
    expect(await s.original('p', 'a.txt')).toBe('one\nTWO\n')
    expect(await s.original('p', 'new.txt')).toBeNull()
    await expect(s.original('p', '../x')).rejects.toMatchObject({ code: 'outside-project' })
    expect(await service(await tempDir()).original('p', 'a.txt')).toBeNull()
  })

  it('quick open lists git’s files (minus deleted ones), else walks the folder with a cap', async () => {
    const dir = await repo()
    await writeFile(join(dir, '.gitignore'), 'ignored.txt\n')
    await writeFile(join(dir, 'ignored.txt'), 'x')
    await writeFile(join(dir, 'new.txt'), 'x')
    await rm(join(dir, 'b.txt'))
    expect((await service(dir).files('p')).sort()).toEqual(['.gitignore', 'a.txt', 'new.txt'])
    // A huge repo stops at the cap.
    expect(await service(dir, { files: 2 }).files('p')).toHaveLength(2)

    const plain = await tempDir()
    await mkdir(join(plain, 'src', 'deep'), { recursive: true })
    await mkdir(join(plain, 'node_modules', 'lib'), { recursive: true })
    await writeFile(join(plain, 'src', 'deep', 'x.ts'), 'x')
    await writeFile(join(plain, 'node_modules', 'lib', 'skip.js'), 'x')
    await writeFile(join(plain, 'top.md'), 'x')
    await symlink(join(plain, 'top.md'), join(plain, 'link.md'))
    expect((await service(plain).files('p')).sort()).toEqual(['src/deep/x.ts', 'top.md'])
    expect(await service(plain, { files: 1 }).files('p')).toHaveLength(1)
  })
})
