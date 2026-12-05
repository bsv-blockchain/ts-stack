// src/scaffold/vite.ts
import { basename, dirname } from 'node:path'
import type { PackageManager } from '../config/model.js'
import type { BaseScaffolder } from './base-scaffolder.js'
import { commandOutput } from './run-command.js'

export const CREATE_VITE_VERSION = '9.1.1'

/** True for Yarn 1, whose `yarn create` cannot take a version. */
export function isYarnClassic(version: string | undefined): boolean {
  return version?.split('.')[0] === '1'
}

/** The create-vite command for `pm`; `yarnVersion` picks npx under Yarn 1. */
export function viteCommand(
  pm: PackageManager,
  dir: string,
  variant: string,
  yarnVersion?: string
): { command: string; args: string[]; cwd: string } {
  // create-vite scaffolds into a folder named <name> relative to cwd; run from the parent.
  const name = basename(dir)
  const cwd = dirname(dir)
  // Yarn 1 reads `yarn create vite@<ver>` as a package named create-vite@<ver>; Yarn stays the installer
  if (pm === 'yarn' && isYarnClassic(yarnVersion))
    return {
      command: 'npx',
      args: [
        '--yes',
        `create-vite@${CREATE_VITE_VERSION}`,
        name,
        '--template',
        variant,
        '--eslint'
      ],
      cwd
    }
  // --eslint: use ESLint instead of create-vite's default Oxlint for React templates.
  if (pm === 'npm')
    return {
      command: 'npm',
      args: [
        'create',
        `vite@${CREATE_VITE_VERSION}`,
        name,
        '--',
        '--template',
        variant,
        '--eslint'
      ],
      cwd
    }
  if (pm === 'yarn')
    return {
      command: 'yarn',
      args: ['create', `vite@${CREATE_VITE_VERSION}`, name, '--template', variant, '--eslint'],
      cwd
    }
  // pnpm and bun
  return {
    command: pm,
    args: ['create', `vite@${CREATE_VITE_VERSION}`, name, '--template', variant, '--eslint'],
    cwd
  }
}

export const viteScaffolder: BaseScaffolder = {
  scaffold(spec, absDir, opts) {
    if (spec.kind !== 'frontend') throw new Error('viteScaffolder handles only frontend targets')
    const readVersion = opts.readVersion ?? (command => commandOutput(command, ['--version']))
    const yarnVersion = opts.packageManager === 'yarn' ? readVersion('yarn') : undefined
    const { command, args, cwd } = viteCommand(
      opts.packageManager,
      absDir,
      spec.target.variant,
      yarnVersion
    )
    // quiet: create-vite's own "cd client / npm install" steps would contradict our summary
    opts.runCommand(command, args, { cwd, quiet: true })
  }
}
