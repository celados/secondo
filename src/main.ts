#!/usr/bin/env bun

import { secondo } from './index.ts'
import { detect } from './providers.ts'

const code = await secondo(detect()).run()
await new Promise<void>((resolve) => process.stdout.write('', () => resolve()))
process.exit(code)
