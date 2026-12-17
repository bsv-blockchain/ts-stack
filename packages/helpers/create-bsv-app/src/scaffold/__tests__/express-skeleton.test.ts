// src/scaffold/__tests__/express-skeleton.test.ts
import { describe, expect, test, beforeEach, afterEach } from '@jest/globals'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrivateKey } from '@bsv/sdk'
import { expressSkeletonScaffolder, scaffolderFor, viteScaffolder } from '../base-scaffolder'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cba-exp-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('expressSkeletonScaffolder', () => {
  test('writes a runnable express-ts skeleton', () => {
    expressSkeletonScaffolder.scaffold({ kind: 'backend', target: { framework: 'express' } }, dir, {
      packageManager: 'npm',
      runCommand: () => {
        throw new Error('should not run a command')
      }
    })
    expect(existsSync(join(dir, 'src/index.ts'))).toBe(true)
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    expect(pkg.dependencies).toHaveProperty('express')
    expect(readFileSync(join(dir, 'src/index.ts'), 'utf8')).toContain("from 'express'")
    expect(existsSync(join(dir, 'tsconfig.json'))).toBe(true)
    const ignored = readFileSync(join(dir, '.gitignore'), 'utf8').split('\n')
    expect(ignored).toEqual(
      expect.arrayContaining(['node_modules', 'dist', '.env', 'wallet-*.sqlite*', 'payments.jsonl'])
    )
  })
})

describe('scaffolderFor', () => {
  test('selects vite for react and the skeleton for express', () => {
    expect(scaffolderFor('react')).toBe(viteScaffolder)
    expect(scaffolderFor('express')).toBe(expressSkeletonScaffolder)
  })
})

describe('expressSkeletonScaffolder server env', () => {
  const noCommand = () => {
    throw new Error('should not run a command')
  }
  const scaffold = (target: string, name?: string): void =>
    expressSkeletonScaffolder.scaffold(
      { kind: 'backend', target: { framework: 'express' } },
      target,
      {
        packageManager: 'npm',
        runCommand: noCommand,
        ...(name === undefined ? {} : { name })
      }
    )
  const keyIn = (target: string): string =>
    /^SERVER_PRIVATE_KEY=([0-9a-f]{64})$/m.exec(readFileSync(join(target, '.env'), 'utf8'))?.[1] ??
    ''

  test('writes .env with a random, canonical SERVER_PRIVATE_KEY, different on each scaffold', () => {
    scaffold(dir)
    const other = mkdtempSync(join(tmpdir(), 'cba-exp-'))
    try {
      scaffold(other)
      const key = keyIn(dir)
      expect(key).toMatch(/^[0-9a-f]{64}$/)
      expect(PrivateKey.fromString(key).toString()).toBe(key)
      expect(keyIn(other)).not.toBe(key)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })
  test('writes .env.example without a key, and keeps .env (not the example) gitignored', () => {
    scaffold(dir)
    const example = readFileSync(join(dir, '.env.example'), 'utf8')
    expect(example).toContain('SERVER_PRIVATE_KEY')
    expect(example).not.toMatch(/^SERVER_PRIVATE_KEY=\S/m)
    const ignored = readFileSync(join(dir, '.gitignore'), 'utf8').split('\n')
    expect(ignored).toContain('.env')
    expect(ignored).not.toContain('.env.example')
  })
  test('npm run dev loads .env when it exists', () => {
    scaffold(dir)
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    expect(pkg.scripts.dev).toBe('tsx watch --env-file-if-exists=.env src/index.ts')
  })
  test('requires Node 22.9+, which --env-file-if-exists needs', () => {
    scaffold(dir)
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).engines).toEqual({
      node: '>=22.9'
    })
  })
  test('names the package from opts.name, else the folder', () => {
    scaffold(dir, 'my-api')
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name).toBe('my-api')
  })
})
