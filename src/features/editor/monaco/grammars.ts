import type * as Monaco from 'monaco-editor'

// Vue, Svelte, Astro and Prisma: Monaco has no colours for them. The three
// component formats share one grammar — markup with <script> and <style> in
// their own language, and code between braces; their language servers
// (Settings → Languages) bring everything that needs to understand the file.

type Rules = Monaco.languages.IMonarchLanguageRule[]
type Component = 'vue' | 'svelte' | 'astro'

const CODE_KEYWORDS =
  'as async await break case catch class const continue default delete do each else export extends false finally for from function html if import in instanceof key let new null of return snippet switch then this throw true try typeof undefined var void while'.split(' ')

/** Code between braces: strings, numbers, keywords — and braces inside braces. */
const code = (end: RegExp): Rules => [
  [end, { token: 'delimiter.bracket', next: '@pop' }],
  [/\{/, 'delimiter.bracket', '@nested'],
  [/\/\*/, 'comment', '@blockComment'],
  [/"[^"]*"|'[^']*'/, 'string'],
  [/`/, 'string', '@template'],
  [/\d[\w.]*/, 'number'],
  [/[A-Za-z_$][\w$]*/, { cases: { '@codeKeywords': 'keyword', '@default': 'identifier' } }],
  [/[^\s]/, 'delimiter']
]

/** `<script>` / `<style>`: attributes, then the body in the language its `lang` names (else `fallback`). */
function block(tag: 'script' | 'style', fallback: string): Record<string, Rules> {
  const languages = tag === 'script' ? 'ts|tsx|typescript' : 'scss|sass|less|postcss'
  return {
    [tag]: [
      [new RegExp(`(lang)(\\s*=\\s*)(["']?(?:${languages})["']?)`), { cases: { '$3~.*less.*': { token: 'attribute.value', switchTo: `@${tag}.less` }, '$3~.*(scss|sass).*': { token: 'attribute.value', switchTo: `@${tag}.scss` }, '$3~.*ts.*|.*typescript.*': { token: 'attribute.value', switchTo: `@${tag}.typescript` }, '@default': 'attribute.value' } }],
      [/\/>/, 'delimiter', '@pop'],
      [/>/, { token: 'delimiter', switchTo: `@${tag}Body`, nextEmbedded: `$S2` }],
      { include: '@attributes' }
    ],
    [`${tag}Body`]: [
      [new RegExp(`</${tag}\\s*>`), { token: '@rematch', switchTo: '@closing', nextEmbedded: '@pop' }],
      [/[^<]+|</, '']
    ],
    [`${tag}Start`]: [[/(?:)/, { token: '', switchTo: `@${tag}.${fallback}` }]]
  }
}

export function componentGrammar(kind: Component): Monaco.languages.IMonarchLanguage {
  const braces: Rules = kind === 'vue' ? [[/\{\{/, 'delimiter.bracket', '@mustache']] : [[/\{[#:/@]?/, 'delimiter.bracket', '@nested']]
  return {
    defaultToken: '',
    codeKeywords: CODE_KEYWORDS,
    tokenizer: {
      root: [
        // Astro: the component's script comes first, between two lines of ---.
        ...(kind === 'astro' ? ([[/^---\s*$/, { token: 'delimiter', next: '@frontmatter', nextEmbedded: 'typescript' }]] as Rules) : []),
        [/<!--/, 'comment', '@comment'],
        [/<!\w[^>]*>/, 'metatag'],
        [/(<)(script)(?=[\s/>])/, ['delimiter', { token: 'tag', next: '@scriptStart' }]],
        [/(<)(style)(?=[\s/>])/, ['delimiter', { token: 'tag', next: '@styleStart' }]],
        [/(<\/?)([A-Za-z][\w:.-]*)/, ['delimiter', { token: 'tag', next: '@tag' }]],
        [/<\/?>/, 'delimiter'],
        ...braces,
        [/[^<{]+/, ''],
        [/[<{]/, '']
      ],
      frontmatter: [
        [/^---\s*$/, { token: 'delimiter', next: '@pop', nextEmbedded: '@pop' }],
        [/.+/, '']
      ],
      comment: [
        [/-->/, 'comment', '@pop'],
        [/[^-]+|-/, 'comment']
      ],
      blockComment: [
        [/\*\//, 'comment', '@pop'],
        [/[^*]+|\*/, 'comment']
      ],
      template: [
        [/\$\{/, 'delimiter.bracket', '@nested'],
        [/`/, 'string', '@pop'],
        [/\\.|[^`$\\]+|\$/, 'string']
      ],
      closing: [[/(<\/)(\w+)(\s*>)/, ['delimiter', 'tag', { token: 'delimiter', next: '@pop' }]]],
      tag: [[/\/?>/, 'delimiter', '@pop'], { include: '@attributes' }],
      attributes: [
        [/"[^"]*"|'[^']*'/, 'attribute.value'],
        ...(kind === 'vue' ? [] : ([[/\{/, 'delimiter.bracket', '@nested']] as Rules)),
        [/[^\s=<>"'{}/]+/, 'attribute.name'],
        [/=/, 'delimiter'],
        [/\s+|[/{}]/, '']
      ],
      mustache: code(/\}\}/),
      nested: code(/\}/),
      ...block('script', 'javascript'),
      ...block('style', 'css')
    } as Monaco.languages.IMonarchLanguage['tokenizer']
  }
}

export const prismaGrammar: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/\/\/.*$/, 'comment'],
      [/(model|enum|type|view|datasource|generator)(\s+)(\w+)/, ['keyword', '', 'type']],
      [/@@?[\w.]+/, 'annotation'],
      [/\b(?:String|Boolean|Int|BigInt|Float|Decimal|DateTime|Json|Bytes|Unsupported)\b/, 'type'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/"(?:\\.|[^"\\])*"/, 'string'],
      [/-?\d[\d.]*/, 'number'],
      [/[{}()[\]]/, '@brackets'],
      [/\w+/, 'identifier']
    ]
  }
}

const PAIRS = [
  { open: '{', close: '}' },
  { open: '[', close: ']' },
  { open: '(', close: ')' },
  { open: '"', close: '"' },
  { open: "'", close: "'" },
  { open: '`', close: '`' }
]
const BRACKETS: Monaco.languages.CharacterPair[] = [
  ['{', '}'],
  ['[', ']'],
  ['(', ')']
]

/** Teach Monaco these files: which endings, colours, comments and pairs. */
export function registerGrammars(monaco: typeof Monaco): void {
  for (const [id, name] of [
    ['vue', 'Vue'],
    ['svelte', 'Svelte'],
    ['astro', 'Astro']
  ] as [Component, string][]) {
    monaco.languages.register({ id, extensions: [`.${id}`], aliases: [name, id] })
    monaco.languages.setMonarchTokensProvider(id, componentGrammar(id))
    monaco.languages.setLanguageConfiguration(id, { comments: { blockComment: ['<!--', '-->'] }, brackets: [['<!--', '-->'], ...BRACKETS], autoClosingPairs: PAIRS, surroundingPairs: [...PAIRS, { open: '<', close: '>' }] })
  }
  monaco.languages.register({ id: 'prisma', extensions: ['.prisma'], aliases: ['Prisma', 'prisma'] })
  monaco.languages.setMonarchTokensProvider('prisma', prismaGrammar)
  monaco.languages.setLanguageConfiguration('prisma', { comments: { lineComment: '//' }, brackets: BRACKETS, autoClosingPairs: PAIRS.slice(0, 4) })
}
