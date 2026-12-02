import { extractBlocks, namedExportBlocks } from '@clarity/core'
import type { DescriptionData, Editor } from '../types.js'

type ImportDatabase = Readonly<Record<string, { editor: Editor }>>

const getExports = (description: string) => new Map(Object.entries(extractBlocks(description, 'export')))

export const readNamedExport = (
  database: ImportDatabase,
  name: string,
  from: string,
  language: DescriptionData['language'],
  part: 'main' | 'secondary'
) => {
  if (from === 'global') {
    const cell = database[1]?.editor[language]
    return new Map([...getExports(cell?.main || ''), ...getExports(cell?.secondary || '')]).get(name)
  }
  return getExports(database[from]?.editor[language]?.[part] || '').get(name)
}

export class MissingNamedExport extends Error {
  constructor(
    message: string,
    readonly exportName: string,
    readonly from: string,
    readonly language: DescriptionData['language'],
    readonly part: 'main' | 'secondary'
  ) {
    super(message)
  }
}

export const loadExports = (descriptionData: Omit<DescriptionData, 'database'> & {
  database: ImportDatabase
}): string => {
  const { descriptionString, editorType, language, hash, database } = descriptionData
  const importLanguage = database[hash]?.editor[language]?.englishFallback ? 'en' : language
  let description = descriptionString

  const getImports = (descriptionString: string) => {
    if (!descriptionString.includes('import')) return null

    const imports = [
      ...(descriptionString.match(/^import [A-z0-9 ]+? from (\d+|global) *?$/gm) || []),
      ...(descriptionString.match(/^import self *?$/gm) || [])
    ]

    return imports.flatMap((importLine) => {
      const importSelf = importLine.includes('import self')
      if (importSelf) {
        return {
          line: importLine,
          name: 'self',
          from: ''
        }
      }

      const name = importLine.match(/(?<=import) .+ (?=from)/)?.[0].trim()
      const from = importLine.match(/(?<=from) (\d+|global)/)?.[0].trim()

      if (name === undefined || from === undefined) return []
      return {
        line: importLine,
        name: importLine.match(/(?<=import) .+ (?=from)/)?.[0].trim() || '',
        from: importLine.match(/(?<=from) (\d+|global)/)?.[0].trim() || ''
      }
    })
  }

  const replaceImports = (importsInDescription: { line: string; name: string; from: string }[]) => {
    importsInDescription.forEach(({ line, name, from }) => {
      const editorToImportFrom = editorType === 'main' ? 'secondary' : 'main'

      if (name === 'self') {
        const imported = database[hash]?.editor[language]?.[editorToImportFrom]
        if (imported === undefined) throw new Error(`Missing self import for ${hash}/${language}/${editorToImportFrom}`)
        description = description.replace(line, () => imported.trim())
        return
      }

      if (name === 'main' || name === 'secondary') {
        const imported = database[from]?.editor[importLanguage]?.[name]
        if (imported === undefined) throw new Error(`Missing import ${name} from ${from} for ${hash}/${language}`)
        description = description.replace(line, () => imported)
        return
      }

      const sourceLanguage = from === 'global' ? language : importLanguage
      const imported = readNamedExport(database, name, from, sourceLanguage, editorToImportFrom)
      if (imported === undefined) {
        const message = from === 'global'
          ? `Missing global export ${name} for ${hash}/${language}`
          : `Missing export ${name} from ${from} for ${hash}/${language}`
        throw new MissingNamedExport(message, name, from, sourceLanguage, editorToImportFrom)
      }
      description = description.replace(line, () => imported)
    })
  }

  // just to be safe limiting to 5 times
  for (let i = 0; i < 5; i++) {
    const importsFound = getImports(description)
    if (importsFound === null) break
    replaceImports(importsFound)
  }

  if (getImports(description)?.length) throw new Error(`Unresolved or cyclic imports for ${hash}/${language} after 5 passes`)

  return description
}

/** Snapshot both parts of the published declaration with their previous numeric imports filled. */
export function freezePublishedExport(
  hash: number,
  name: string,
  language: DescriptionData['language'],
  cell: Editor[DescriptionData['language']],
  database: () => ImportDatabase
) {
  if (!cell || cell.englishFallback) return
  const blocks: Partial<Record<'main' | 'secondary', string>> = {}
  for (const part of ['main', 'secondary'] as const) {
    let block: string | undefined
    for (const candidate of namedExportBlocks(cell[part]))
      if (candidate.name === name) block = candidate.block
    if (!block) continue
    const body = extractBlocks(block, 'export')[name]
    if (!body?.trim()) continue
    if (!body.includes('import ')) {
      blocks[part] = block
      continue
    }
    const expanded = loadExports({
      database: database(),
      editorType: part === 'main' ? 'secondary' : 'main',
      hash,
      language,
      descriptionString: body
    })
    blocks[part] = `${block.slice(0, block.indexOf('\n'))}\n${expanded}\n)`
  }
  if (Object.keys(blocks).length) return blocks
}
