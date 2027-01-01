import { describe, expect, it } from 'vitest'
import { cleanEditorSettings, cleanSnippets, editorPatch } from '@shared/editorSettings'

describe('editor settings from outside', () => {
  it('keeps what is a setting and leaves out the rest', () => {
    const good = {
      fontSize: 15,
      wordWrap: 'on',
      languages: { python: { tabSize: 4 } },
      sass: { formats: [{ format: 'expanded', extensionName: '.css', savePath: null }] },
      liveServer: { port: 5500, ignore: ['**/x'] },
      keybindings: [{ key: 'cmd+k', command: 'x' }]
    }
    expect(cleanEditorSettings({ ...good, tabSize: 'wide', lineNumbers: 'maybe', somethingNew: 1 })).toEqual(good)
    expect(cleanEditorSettings(null)).toEqual({})
    expect(cleanEditorSettings('x')).toEqual({})
  })

  it('never takes over Prettier options that load code', () => {
    expect(cleanEditorSettings({ prettierOptions: { semi: false, plugins: '/tmp/x.js', parser: '/tmp/y.js' } })).toEqual({ prettierOptions: { semi: false } })
    expect(editorPatch.safeParse({ prettierOptions: { plugins: ['/tmp/x.js'] } }).success).toBe(false)
  })

  it('keeps well-formed snippets only', () => {
    const s = { name: 'n', language: '*', prefix: 'p', body: 'b' }
    expect(cleanSnippets([s, { name: 'n' }, null, 'x'])).toEqual([s])
  })
})
