import { describe, expect, it } from 'vitest'
import { en } from './en.ts'
import { sw } from './sw.ts'

type Tree = { readonly [k: string]: string | Tree }
const flatten = (t: Tree, prefix = ''): Record<string, string> =>
  Object.fromEntries(
    Object.entries(t).flatMap(([k, v]) => (typeof v === 'string' ? [[prefix + k, v]] : Object.entries(flatten(v, `${prefix}${k}.`)))),
  )
const placeholders = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()

describe('every user-facing string exists in English and Kiswahili (definition of done)', () => {
  const english = flatten(en)
  const swahili = flatten(sw)

  it('Kiswahili has exactly the English keys', () => {
    expect(Object.keys(swahili).sort()).toEqual(Object.keys(english).sort())
  })
  it('no string is empty, and both languages use the same placeholders', () => {
    for (const [key, text] of Object.entries(english)) {
      expect(text.trim(), key).not.toBe('')
      expect(swahili[key]!.trim(), key).not.toBe('')
      expect(placeholders(swahili[key]!), key).toEqual(placeholders(text))
    }
  })
})
