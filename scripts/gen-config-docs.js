#!/usr/bin/env node
// Regenerates CONFIGURATION.md and .env.example from the option schema.
// Run via `npm run docs:config` (which builds @ipp/core first).
const { writeFileSync } = require('fs')
const { join } = require('path')
const { renderConfigurationMarkdown, renderEnvExample } = require('../shared/dist/config/docs')

const root = join(__dirname, '..')
writeFileSync(join(root, 'CONFIGURATION.md'), renderConfigurationMarkdown())
writeFileSync(join(root, '.env.example'), renderEnvExample())
console.log('Wrote CONFIGURATION.md and .env.example')
