// src/agents-md.ts
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ProjectConfig } from './config/model.js'
import { layoutOf, targetFolder } from './config/model.js'
import type { Capability, CapabilityContext, BaseBuilder, Role } from './types.js'
import { planPlacement, roleTargetsFor, targetPath, type TargetKey } from './engine.js'
import { BASE_FILES, newBuilder, routeImports, routeJsx } from './scaffold/base-app.js'

function installBlock(label: string, deps: Record<string, string>): string {
  const names = Object.keys(deps)
  if (names.length === 0) return ''
  const ranges = Object.entries(deps)
    .map(([n, r]) => `  ${n}@${r}`)
    .join('\n')
  const head = label.length > 0 ? `### ${label}\n\n` : ''
  const cmd = label.length > 0 ? `cd ${label.replace(/\/$/, '')} && npm i` : 'npm i'
  return `${head}Dependencies are already in \`package.json\` — just install:\n\n\`\`\`\n${cmd}\n\`\`\`\n\nIncluded:\n${ranges}\n\n`
}

// One install block per target the layout has deps for, labelled by its folder ('' at the root).
function installBlocks(
  config: ProjectConfig,
  deps: Record<TargetKey, Record<string, string>>
): string {
  const roleTargets = roleTargetsFor(layoutOf(config.stack))
  const targets = new Set([...roleTargets.shared, ...roleTargets.client, ...roleTargets.server])
  return [...targets]
    .map(t => {
      const root = targetPath(config, t, '')
      return installBlock(root === '' ? '' : `${root}/`, deps[t])
    })
    .join('')
}

// Project-relative paths of the base files this layout has; null where it has no such target.
interface BasePaths {
  main: string | null
  app: string | null
  server: string | null
}

function basePaths(config: ProjectConfig): BasePaths {
  const roleTargets = roleTargetsFor(layoutOf(config.stack))
  const at = (role: Role, file: string): string | null => {
    const target = roleTargets[role][0]
    return target == null ? null : targetPath(config, target, file)
  }
  return {
    main: at('client', BASE_FILES.main),
    app: at('client', BASE_FILES.app),
    server: at('server', BASE_FILES.server)
  }
}

// main.tsx: imports + wrap
function mainBlock(builder: BaseBuilder, path: string | null): string | null {
  if (path == null) return null
  if (builder.main.imports.length === 0 && builder.main.wraps.length === 0) return null
  const lines: string[] = []
  if (builder.main.imports.length > 0) lines.push(builder.main.imports.join('\n'))
  if (builder.main.wraps.length > 0) {
    const opens = builder.main.wraps.map(w => w.open).join('\n')
    const closes = builder.main.wraps
      .map(w => w.close)
      .reverse()
      .join('\n')
    lines.push(`// Wrap <App /> in ${path}:\n${opens}\n<App />\n${closes}`)
  }
  return `### \`${path}\`\n\n\`\`\`tsx\n${lines.join('\n')}\n\`\`\``
}

const ROUTER_USE =
  /\b(?:BrowserRouter|HashRouter|MemoryRouter|RouterProvider|createBrowserRouter|createHashRouter)\b/

/**
 * Whether the app in `dir` already renders a React Router: a router component or data router in its own
 * source (not `bsvDir`, whose demo pages import react-router-dom, nor node_modules).
 */
export function detectReactRouter(dir: string, bsvDir: string): boolean {
  const skip = new Set([join(dir, bsvDir), join(dir, 'node_modules')])
  const scan = (folder: string, depth: number): boolean => {
    if (depth > 6 || skip.has(folder) || !existsSync(folder)) return false
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) {
        if (scan(path, depth + 1)) return true
      } else if (/\.[jt]sx?$/.test(entry.name) && ROUTER_USE.test(readFileSync(path, 'utf8')))
        return true
    }
    return false
  }
  return scan(join(dir, 'src'), 0)
}

// App.tsx: route imports + <Route> JSX. hasRouter: whether App.tsx already has a router (undefined: unknown,
// so both snippets are shown). The demo pages use <Link>, which needs a router around them.
function appBlock(
  builder: BaseBuilder,
  path: string | null,
  hasRouter: boolean | undefined
): string | null {
  if (path == null) return null
  if (builder.app.routes.length === 0 && builder.app.imports.length === 0) return null
  const lines: string[] = []
  const allImports = [...builder.app.imports]
  const generatedImports = routeImports(builder.app.routes)
  if (generatedImports.length > 0) allImports.push(generatedImports)
  if (hasRouter === false && builder.app.routes.length > 0)
    allImports.unshift("import { BrowserRouter, Routes, Route } from 'react-router-dom'")
  if (allImports.length > 0) lines.push(allImports.join('\n'))
  const jsx = routeJsx(builder.app.routes)
  if (jsx.length > 0) {
    const indented = jsx
      .split('\n')
      .map(l => '    ' + l)
      .join('\n')
    const wrapper = `<BrowserRouter>\n  <Routes>\n    <Route path="/" element={<YourHome />} />\n${indented}\n  </Routes>\n</BrowserRouter>`
    if (hasRouter !== false) lines.push(`// Add inside <Routes> in ${path}:\n${jsx}`)
    if (hasRouter === false)
      lines.push(
        `// ${path} has no router yet: render this, with your current page as YourHome:\n${wrapper}`
      )
    if (hasRouter === undefined)
      lines.push(
        `// No router in ${path} yet? Import BrowserRouter, Routes and Route from 'react-router-dom' and render\n// this instead, with your current page as YourHome:\n${wrapper}`
      )
  }
  return `### \`${path}\`\n\n\`\`\`tsx\n${lines.join('\n')}\n\`\`\``
}

// Server entry: imports + routes + setup (raw-server hooks like the relay's WS upgrade)
function serverBlock(builder: BaseBuilder, path: string | null): string | null {
  if (path == null) return null
  if (
    builder.server.imports.length === 0 &&
    builder.server.config.length === 0 &&
    builder.server.routes.length === 0 &&
    builder.server.setup.length === 0
  )
    return null
  const lines: string[] = []
  if (builder.server.imports.length > 0) lines.push(builder.server.imports.join('\n'))
  // The generated bsv/config.ts exists only in new glued projects, so inline its definitions.
  if (builder.server.config.length > 0)
    lines.push(
      `// Add after the imports in ${path} (new glued projects keep this in bsv/config.ts):\n${builder.server.config.map(c => c.inline.trimEnd()).join('\n')}`
    )
  if (builder.server.routes.length > 0)
    lines.push(`// Add after app setup in ${path}:\n${builder.server.routes.join('\n')}`)
  if (builder.server.setup.length > 0)
    lines.push(
      `// Add after \`const server = http.createServer(app)\`, before server.listen():\n${builder.server.setup.join('\n')}`
    )
  return `### \`${path}\`\n\n\`\`\`ts\n${lines.join('\n')}\n\`\`\``
}

function wiringSection(
  config: ProjectConfig,
  capabilities: Capability[],
  ctx: CapabilityContext,
  hasRouter: boolean | undefined
): string {
  const builder = newBuilder()
  for (const cap of capabilities) cap.baseEdits?.({ builder, ctx })

  const paths = basePaths(config)
  const isManual = config.mode !== 'new' || !config.glue
  if (!isManual) {
    const names = [paths.main, paths.app, paths.server]
      .filter((p): p is string => p !== null)
      .map(p => `\`${p}\``)
      .join(', ')
    return `## Wiring\n\nBase files (${names}) were wired automatically.\n`
  }

  const blocks = [
    mainBlock(builder, paths.main),
    appBlock(builder, paths.app, hasRouter),
    serverBlock(builder, paths.server)
  ].filter((b): b is string => b !== null)
  if (blocks.length === 0) return ''

  let out = `## Wiring (manual)\n\nAdd-mode or \`--no-glue\`: paste these snippets into the relevant base files.\n\n${blocks.join('\n\n')}\n`

  const serverWiring = builder.server.routes.length > 0 || builder.server.setup.length > 0
  if (paths.server != null && serverWiring) {
    out +=
      '\n> **`SERVER_PRIVATE_KEY`** — add to `.env`: the server template initialises `serverWallet` from this variable (e.g. `SERVER_PRIVATE_KEY=<your-private-key>`).' +
      (builder.server.config.length > 0
        ? ' **`SERVER_ORIGIN`** — the address a phone uses to reach the server for wallet pairing, and the origin the wallet shows the user; required and HTTPS in production (to pair a phone in development, use an HTTPS tunnel URL; `http://<your LAN IP>:<your server port>` pairs only with wallets that enable local-network HTTP).'
        : '') +
      '\n'
  }

  return out
}

/** Options for `renderAgentsMd`. */
export interface AgentsMdOptions {
  /** The project folder, so add mode can tell whether the client already has a React Router. */
  targetDir?: string
  /** Overrides the detection; undefined with no targetDir means unknown. */
  hasRouter?: boolean
  /** Add mode kept provider files that still own the wallet hooks, so the hook files re-export them. */
  legacyHooks?: boolean
}

const LEGACY_HOOKS_NOTE =
  '## Legacy wallet wiring\n\n`WalletContext.tsx` and `WalletConnectionContext.tsx` come from create-bsv-app 1.3.0 or earlier and still create the contexts and export the hooks, so `useWallet.ts` and `useWalletConnection.ts` re-export them and every page shares one context. To migrate to the current split (providers export only components, which React Fast Refresh and its lint rule need), back up your edits, re-run create-bsv-app with `--force` (it regenerates every capability file under the bsv folder), then point any remaining `useWallet` / `useWalletConnection` imports, such as the generated `Home.tsx`, at `./useWallet.js` / `./useWalletConnection.js`.\n\n'

// The server's generated .env, described only for new projects (the express skeleton writes it).
function envNote(config: ProjectConfig): string {
  if (config.mode !== 'new' || config.stack.backend == null) return ''
  const folder = targetFolder(config, 'server')
  const file = folder === '' ? '.env' : `${folder}/.env`
  return `The server reads \`${file}\` in development (\`dev\` loads it; gitignored): it holds a generated \`SERVER_PRIVATE_KEY\`, the server's identity, so logins and signed requests survive restarts. \`.env.example\` lists every variable. Production requires its own \`SERVER_PRIVATE_KEY\` in the environment.\n\n`
}

export function renderAgentsMd(
  config: ProjectConfig,
  capabilities: Capability[],
  opts: AgentsMdOptions = {}
): string {
  const layout = layoutOf(config.stack)
  const ctx: CapabilityContext = {
    name: config.name,
    network: config.network,
    bsvDir: config.bsvDir,
    stack: config.stack,
    layout
  }
  const { deps } = planPlacement(config, capabilities)

  const header = `# ${config.name} — agent guide\n\nScaffolded by \`create-bsv-app\` (layout: **${layout}**, network: **${config.network}**). BSV capabilities live under \`${config.bsvDir}\`. Re-run \`npx create-bsv-app\` inside this folder to add more capabilities.\n\n${envNote(config)}`
  const depsSection = '## Install dependencies\n\n' + installBlocks(config, deps)
  const clientDir =
    opts.targetDir == null || config.stack.frontend == null
      ? undefined
      : join(opts.targetDir, targetFolder(config, 'client'))
  const hasRouter =
    opts.hasRouter ?? (clientDir == null ? undefined : detectReactRouter(clientDir, config.bsvDir))
  const wiring = wiringSection(config, capabilities, ctx, hasRouter)
  const sections = capabilities.map(c => c.agentsSection(ctx).trimEnd())
  const legacy = opts.legacyHooks === true ? LEGACY_HOOKS_NOTE : ''
  return (
    header +
    depsSection +
    (wiring.length > 0 ? wiring + '\n' : '') +
    legacy +
    sections.join('\n\n') +
    '\n'
  )
}
