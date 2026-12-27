// macOS gives what is playing only to its own programs; /usr/bin/perl is one of them and loads
// MediaRemoteAdapter.framework (vendor/mediaremote-adapter, BSD-3) for us. A macOS update may end
// this: `test` says whether it still works.
import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'

export interface Adapter {
  /** Whether macOS still answers. */
  test(): Promise<boolean>
  /** Every line of the stream, until the returned stop is called; `onExit` when it ends by itself. */
  stream(onLine: (line: string) => void, onExit: () => void): () => void
  send(command: number): Promise<void>
  seek(seconds: number): Promise<void>
}

const PERL = '/usr/bin/perl'

export function mediaRemoteAdapter(dir: string): Adapter {
  const base = [join(dir, 'mediaremote-adapter.pl'), join(dir, 'MediaRemoteAdapter.framework')]
  const run = (args: string[]) =>
    new Promise<void>((resolve, reject) => execFile(PERL, args, { timeout: 10_000 }, (err) => (err ? reject(err) : resolve())))
  return {
    test: () =>
      run([...base, join(dir, 'MediaRemoteAdapterTestClient'), 'test']).then(
        () => true,
        () => false
      ),
    stream(onLine, onExit) {
      const child = spawn(PERL, [...base, 'stream', '--debounce=150'], { stdio: ['ignore', 'pipe', 'ignore'] })
      let rest = ''
      let stopped = false
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        const lines = (rest + chunk).split('\n')
        rest = lines.pop()!
        for (const line of lines) if (line) onLine(line)
      })
      const ended = () => {
        if (stopped) return
        stopped = true
        onExit()
      }
      child.on('error', ended)
      child.on('exit', ended)
      return () => {
        stopped = true
        child.kill()
      }
    },
    send: (command) => run([...base, 'send', String(command)]),
    seek: (seconds) => run([...base, 'seek', String(Math.round(seconds * 1_000_000))])
  }
}
