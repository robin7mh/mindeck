import { randomUUID } from 'node:crypto'
import { TEMPLATES_FOLDER } from '@shared/types/memory'

/** Frontmatter `type` for notes created inside these top folders (German and English names). */
export const FOLDER_TYPES: Record<string, string> = {
  Ich: 'personal',
  Projekte: 'project',
  Entscheidungen: 'decision',
  Wissen: 'knowledge',
  Me: 'personal',
  Projects: 'project',
  Decisions: 'decision',
  Knowledge: 'knowledge'
}

export function frontmatter(fields: { type?: string; tags?: string[] }, created = new Date()): string {
  const lines = ['---', `id: ${randomUUID()}`]
  if (fields.type) lines.push(`type: ${fields.type}`)
  lines.push(`created: ${created.toISOString()}`)
  lines.push(`tags: [${(fields.tags ?? []).join(', ')}]`)
  lines.push('---', '')
  return lines.join('\n')
}

/** A template's own frontmatter: what a note made from it starts with (template.ts adds id and created). */
const templateHead = (type: string, tag: string) => `---\ntype: ${type}\ntags: [${tag}]\n---\n`

/**
 * Seed notes for a brand-new vault, in the app's language: a welcome that explains the memory (links,
 * graph, folders, how agents use it), an "About me" for the user to fill in, and three templates.
 * Nothing in it pretends to know the user — agents read these notes as the user's memory. Plain
 * Obsidian markdown: the user can edit or delete all of it.
 */
export function starterNotes(locale: 'de' | 'en' = 'en'): { path: string; content: string }[] {
  const tpl = `${TEMPLATES_FOLDER}/`
  if (locale === 'de') {
    return [
      {
        path: 'Willkommen.md',
        content:
          frontmatter({ type: 'knowledge', tags: ['mindeck'] }) +
          `Das ist dein **Mindeck-Gedächtnis** — ein ganz normaler Obsidian-Vault. Jede Notiz ist eine Markdown-Datei in diesem Ordner, und sie gehört dir: Öffne denselben Ordner jederzeit auch in Obsidian, Mindeck folgt jeder Änderung.

## So funktioniert's
- Verbinde Notizen mit \`[[Wikilinks]]\`, zum Beispiel [[Über mich]]. Jeder Link wird im **Graph** zu einer Linie.
- Tags wie \`#idee\` oder \`#todo\` machen Notizen auffindbar. **Heute** öffnet die Tagesnotiz.
- Ordner geben dem Gedächtnis seine Form, zum Beispiel \`Projekte\`, \`Entscheidungen\` und \`Wissen\`. Neue Notizen darin bekommen den passenden Typ.

## Mit deinen Agenten
- Agenten, die du in Mindeck startest, können hier suchen, lesen und Notizen anlegen. Bitte sie, sich eine Entscheidung zu merken oder etwas nachzuschlagen — Schreiben fragt vorher bei dir nach.
- **Agent fragen** in einer Notiz gibt sie an einen neuen Chat.
- Je mehr in [[Über mich]] steht, desto besser wissen sie, wie du arbeitest.

## Vorlagen
**Neue Notiz aus Vorlage** bietet [[Projekt]], [[Entscheidung]] und [[Meeting]] an. Sie liegen in \`${TEMPLATES_FOLDER}/\` — ändere sie oder lege eigene dazu.
`
      },
      {
        path: 'Ich/Über mich.md',
        content:
          frontmatter({ type: 'personal' }) +
          `- **Name:**
- **Was ich mache:**
- **Woran ich gerade arbeite:**
- **Was mir wichtig ist:**

## Wie ich arbeite
-

Deine Agenten lesen diese Notiz — halte sie kurz und aktuell.
`
      },
      {
        path: `${tpl}Projekt.md`,
        content:
          templateHead('project', 'projekt') +
          `**Ziel:**
**Status:** aktiv
**Start:** {{date:DD.MM.YYYY}}

## Nächste Schritte
- [ ]

## Entscheidungen
-

## Links
-
`
      },
      {
        path: `${tpl}Entscheidung.md`,
        content:
          templateHead('decision', 'entscheidung') +
          `**Entscheidung:**
**Datum:** {{date:DD.MM.YYYY}}

## Warum
-

## Alternativen
-

## Folgen
-
`
      },
      {
        path: `${tpl}Meeting.md`,
        content:
          templateHead('meeting', 'meeting') +
          `**Datum:** {{date:DD.MM.YYYY}}, {{time}}
**Mit:**

## Notizen
-

## Aufgaben
- [ ]
`
      }
    ]
  }
  return [
    {
      path: 'Welcome.md',
      content:
        frontmatter({ type: 'knowledge', tags: ['mindeck'] }) +
        `This is your **Mindeck memory** — a plain Obsidian vault. Every note is a Markdown file in this folder, and it stays yours: open the same folder in Obsidian whenever you like, Mindeck follows every change.

## How it works
- Link notes with \`[[wikilinks]]\`, like [[About me]]. Every link becomes a line in the **graph**.
- Tags like \`#idea\` or \`#todo\` make notes easy to find. **Today** opens your daily note.
- Folders give the memory its shape, for example \`Projects\`, \`Decisions\` and \`Knowledge\`. New notes in them get the matching type.

## With your agents
- Agents you start in Mindeck can search, read and add notes here. Ask them to remember a decision or to look something up — writing asks you first.
- **Ask an agent** in a note hands it to a new chat.
- The more [[About me]] says, the better they know how you work.

## Templates
**New note from template** offers [[Project]], [[Decision]] and [[Meeting]]. They live in \`${TEMPLATES_FOLDER}/\` — change them or add your own.
`
    },
    {
      path: 'Me/About me.md',
      content:
        frontmatter({ type: 'personal' }) +
        `- **Name:**
- **What I do:**
- **What I'm working on:**
- **What matters to me:**

## How I work
-

Your agents read this note — keep it short and current.
`
    },
    {
      path: `${tpl}Project.md`,
      content:
        templateHead('project', 'project') +
        `**Goal:**
**Status:** active
**Started:** {{date}}

## Next steps
- [ ]

## Decisions
-

## Links
-
`
    },
    {
      path: `${tpl}Decision.md`,
      content:
        templateHead('decision', 'decision') +
        `**Decision:**
**Date:** {{date}}

## Why
-

## Alternatives
-

## Consequences
-
`
    },
    {
      path: `${tpl}Meeting.md`,
      content:
        templateHead('meeting', 'meeting') +
        `**Date:** {{date}}, {{time}}
**With:**

## Notes
-

## To do
- [ ]
`
    }
  ]
}
