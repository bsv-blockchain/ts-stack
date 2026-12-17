// src/scaffold/base-scaffolder.ts
import type { FrontendTarget, BackendTarget, PackageManager } from '../config/model.js'
import { viteScaffolder } from './vite.js'
import { expressSkeletonScaffolder } from './express-skeleton.js'

export type TargetSpec =
  { kind: 'frontend'; target: FrontendTarget } | { kind: 'backend'; target: BackendTarget }

/** Runs a command; `quiet` captures its stdout and shows it only if the command fails. */
export type RunCommand = (
  command: string,
  args: string[],
  opts: { cwd: string; quiet?: boolean }
) => void

export interface BaseScaffolder {
  scaffold: (
    spec: TargetSpec,
    absDir: string,
    /** name: the package.json name, for scaffolders that write one (default: the folder name). */
    opts: {
      packageManager: PackageManager
      runCommand: RunCommand
      /** A command's `--version` output; tests replace it. */
      readVersion?: (command: string) => string | undefined
      name?: string
    }
  ) => void
}

export function scaffolderFor(framework: 'react' | 'express'): BaseScaffolder {
  return framework === 'react' ? viteScaffolder : expressSkeletonScaffolder
}

export { viteScaffolder, expressSkeletonScaffolder }
