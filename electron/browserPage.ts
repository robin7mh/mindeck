import { contextBridge, ipcRenderer } from 'electron'
import { chromeBrands, patchUserAgentData, signsInAsItself } from './main/platform/browser/clientHints'
import { FILL_CHANNEL, LOGIN_CHANNEL, fillLogin, watchLogins } from './main/platform/browser/loginForms'

// The preload of every page in the browser's tabs and their frames — no Mindeck bridge, nothing
// exposed. It makes a page's navigator.userAgentData name the same brands as the client-hint headers
// (Google Chrome); on Google's sign-in, where Mindeck is itself, the page keeps Chromium's own
// answers. Frames keep theirs as they were (the headers follow the page, which a frame can't see).
const full = process.versions.chrome
if (window.top === window && !signsInAsItself(location.href))
  contextBridge.executeInMainWorld({ func: patchUserAgentData, args: [chromeBrands(full, false), chromeBrands(full, true), full] })

// The password manager: the login forms of the page or frame (seen from this isolated world), and
// saved logins typed in — the host decides whose they are.
watchLogins(document, (msg) => ipcRenderer.send(LOGIN_CHANNEL, msg))
ipcRenderer.on(FILL_CHANNEL, (_e, login: { username: string; password: string }) => fillLogin(document, login))
