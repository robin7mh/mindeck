import { contextBridge } from 'electron'
import { chromeBrands, patchUserAgentData, signsInAsItself } from './main/platform/browser/clientHints'

// The preload of every page in the browser's tabs — no Mindeck bridge, nothing exposed. It only
// makes navigator.userAgentData name the same brands as the client-hint headers (Google Chrome);
// on Google's sign-in, where Mindeck is itself, the page keeps Chromium's own answers.
const full = process.versions.chrome
const page = (globalThis as unknown as { location: { href: string } }).location.href
if (!signsInAsItself(page))
  contextBridge.executeInMainWorld({ func: patchUserAgentData, args: [chromeBrands(full, false), chromeBrands(full, true), full] })
