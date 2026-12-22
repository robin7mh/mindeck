import { contextBridge, ipcRenderer } from 'electron'
import { chromeBrands, patchUserAgentData, signsInAsItself } from './main/platform/browser/clientHints'
import { FILL_CHANNEL, LOGIN_CHANNEL, fillLogin, watchLogins } from './main/platform/browser/loginForms'

// The preload of every page in the browser's tabs — no Mindeck bridge, nothing exposed. It
// makes navigator.userAgentData name the same brands as the client-hint headers (Google Chrome);
// on Google's sign-in, where Mindeck is itself, the page keeps Chromium's own answers.
const full = process.versions.chrome
if (!signsInAsItself(location.href))
  contextBridge.executeInMainWorld({ func: patchUserAgentData, args: [chromeBrands(full, false), chromeBrands(full, true), full] })

// The password manager: the page's login forms (seen from this isolated world), and saved logins typed in.
watchLogins(document, (msg) => ipcRenderer.send(LOGIN_CHANNEL, msg))
ipcRenderer.on(FILL_CHANNEL, (_e, login: { username: string; password: string }) => fillLogin(document, login))
