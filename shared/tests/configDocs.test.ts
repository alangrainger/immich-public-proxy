import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { renderConfigurationMarkdown, renderEnvExample } from '../src/config/docs'
import { OPTIONS } from '../src/config/schema'

const root = join(__dirname, '..', '..')

describe('generated config docs', () => {
  it('CONFIGURATION.md matches the schema (run `npm run docs:config` if this fails)', () => {
    expect(readFileSync(join(root, 'CONFIGURATION.md'), 'utf8')).toBe(renderConfigurationMarkdown())
  })

  it('.env.example matches the schema (run `npm run docs:config` if this fails)', () => {
    expect(readFileSync(join(root, '.env.example'), 'utf8')).toBe(renderEnvExample())
  })

  it('documents every option', () => {
    const md = renderConfigurationMarkdown()
    for (const o of OPTIONS) expect(md, o.env).toContain('`' + o.env + '`')
  })
})
