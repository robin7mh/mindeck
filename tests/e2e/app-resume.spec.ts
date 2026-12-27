import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IpcResult } from '@shared/ipc/contract'
import type { BrowserState } from '@shared/types/browser'
import { expect, test } from './fixtures'
import { localSite } from './helpers'

test('continue: after a restart a project comes back from Core as it was left — panes, file, shell in its folder, page', async ({ page, home, restart }) => {
  const site = await localSite()
  const url = `http://localhost:${site.port}/`
  try {
    const root = join(home, 'shop')
    mkdirSync(join(root, 'api'), { recursive: true })
    writeFileSync(join(root, 'notes.txt'), 'pick me up here\n')
    await page.evaluate((path) => window.mindeck!.invoke('projects:add', { path }), root)

    // work on it: its file, a shell in a sub-folder beside it, a page
    const nav = (p: typeof page, title: string) => p.getByTitle(title, { exact: true })
    await nav(page, 'Editor').click()
    await page.getByText('notes.txt').first().click()
    await expect(page.getByText('pick me up here')).toBeVisible()
    await page.evaluate((address) => window.mindeck!.invoke('browser:open', { url: address }), url)
    await nav(page, 'Terminal').click({ button: 'right' })
    await page.getByRole('menuitem', { name: /new pane/i }).click()
    await page.getByRole('button', { name: 'Open terminal', exact: true }).click()
    await page.getByRole('button', { name: 'shop', exact: true }).click()
    await page.locator('.xterm-helper-textarea').first().focus()
    await page.keyboard.type('cd api && echo "in $PWD"\n')
    await expect(page.locator('.xterm-rows').first()).toContainText('shop/api')
    await expect.poll(() => page.evaluate(() => localStorage.getItem('mindeck.projects.state'))).toMatch(/shop\/api.*localhost/)

    // the next start opens on Core, with nothing running — until the project is continued
    const again = (await restart()).page
    await expect(again.getByText('Command Center', { exact: true })).toBeVisible()
    await expect(again.locator('.xterm-rows')).toHaveCount(0)
    await again.getByRole('region', { name: 'Continue' }).getByRole('listitem').getByRole('button', { name: /^shop/ }).click()
    await expect(again.getByTestId('pane-head-editor')).toBeVisible()
    await expect(again.getByTestId('pane-head-terminal')).toBeVisible()
    await expect(again.getByText('pick me up here')).toBeVisible()
    await expect(again.locator('.xterm-rows')).toHaveCount(1)
    await again.locator('.xterm-helper-textarea').first().focus()
    await again.keyboard.type('echo "back in $PWD"\n')
    await expect(again.locator('.xterm-rows').first()).toContainText(/back in .*shop\/api/)
    await expect
      .poll(async () => {
        const res = (await again.evaluate(() => window.mindeck!.invoke('browser:state'))) as IpcResult<BrowserState>
        return res.ok ? res.data.tabs.map((t) => [t.url, t.id === res.data.activeId]) : []
      })
      .toEqual([[url, true]])
  } finally {
    await site.close()
  }
})
