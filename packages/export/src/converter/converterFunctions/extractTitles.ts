import { extractBlocks } from '@clarity/core'

export const extractTitles = (description: string | undefined) =>
  Object.assign({}, extractBlocks(description ?? '', 'title'))
