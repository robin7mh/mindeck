import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './fixtures'

// Claude Code's own folder, a throwaway one: never the user's chats.
const claudeHome = mkdtempSync(join(tmpdir(), 'mindeck-claude-'))
test.use({ env: { CLAUDE_CONFIG_DIR: claudeHome } })

test('agents: goes on with a chat from the terminal (claude --resume), its last messages in view', async ({ page, home }) => {
  const root = join(realpathSync(home), 'resume-demo')
  mkdirSync(root)
  const id = '3f2b8a10-5a51-4c0e-9d55-0d6c1a2b3c4d'
  const chats = join(claudeHome, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(chats, { recursive: true })
  const at = (minute: number) => ({ sessionId: id, cwd: root, timestamp: `2026-12-30T10:0${minute}:00.000Z`, version: '9.9.9', isSidechain: false })
  const lines = [
    { type: 'user', uuid: 'u1', parentUuid: null, ...at(0), message: { role: 'user', content: 'Why does the login fail on Safari?' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', ...at(1), message: { role: 'assistant', content: [{ type: 'text', text: 'Safari drops the cookie: it is missing SameSite.' }] } }
  ]
  writeFileSync(join(chats, `${id}.jsonl`), lines.map((l) => JSON.stringify(l) + '\n').join(''))
  await page.evaluate((path) => window.mindeck!.invoke('projects:add', { path }), root)

  await page.getByTitle('Agents', { exact: true }).click()
  await page.getByRole('button', { name: 'New chat' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New chat' })
  await expect(dialog.getByText('Pro plan · v9.9.9')).toBeVisible()
  await dialog.getByRole('radio', { name: 'Continue a chat' }).click()
  const row = dialog.getByRole('button', { name: /Why does the login fail/ })
  await row.click()
  await expect(row).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText('Safari drops the cookie: it is missing SameSite.')).toBeVisible()
})
