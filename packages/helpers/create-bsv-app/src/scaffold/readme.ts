// src/scaffold/readme.ts
import type { ProjectConfig } from '../config/model.js'
import { layoutOf, targetFolder } from '../config/model.js'
import { layoutHasRole } from '../engine.js'
import type { Capability, CapabilityContext } from '../types.js'
import { newBuilder } from './base-app.js'
import { WALLET_NAME, WALLET_URL } from '../capabilities/wallet-connect.js'

const DOCS_URL = 'https://www.createbsvapp.com'
const FAUCET_URL = 'https://bsvfaucet.com/'
const TTN_FAUCET_URL = 'https://faucet-ttn.bsvblockchain.tech/'
const NETWORK_NAMES = { main: 'mainnet', test: 'testnet', ttn: 'Teratestnet' } as const

// '<folder>/<file>', or just the file when the target is the project root.
function at(config: ProjectConfig, t: 'client' | 'server', file: string): string {
  const folder = targetFolder(config, t)
  return folder === '' ? file : `${folder}/${file}`
}

function walletSection(config: ProjectConfig): string {
  const network = NETWORK_NAMES[config.network]
  if (config.network === 'ttn')
    return `## A ${network} wallet\n\nNo public wallet is currently known to support Teratestnet. Teratestnet coins come from the [Teratestnet faucet](${TTN_FAUCET_URL}). Unless you run your own Teratestnet wallet, build on testnet: set \`VITE_BSV_NETWORK=test\` (client) and \`BSV_NETWORK=test\` (server).\n`
  const steps = [
    `1. Install [${WALLET_NAME}](${WALLET_URL}) (desktop and phone) and switch it to ${network}.`,
    config.network === 'main'
      ? '2. This app is set to mainnet, so real coins move. Build on testnet first: set `VITE_BSV_NETWORK=test` (client) and `BSV_NETWORK=test` (server).'
      : `2. Get free testnet coins from the [BSV Faucet](${FAUCET_URL}). They can take a few minutes to show up.`,
    '3. Open the app and click **Connect wallet**. To pair a phone, see the wallet-connect section of `AGENTS.md`.'
  ]
  return `## A ${network} wallet\n\n${steps.join('\n')}\n`
}

function envSection(config: ProjectConfig, client: boolean, server: boolean): string {
  // One paragraph per side: a heading line followed by a list.
  const groups: string[] = []
  if (server)
    groups.push(
      [
        `Server (\`${at(config, 'server', '.env')}\`, loaded by \`${config.packageManager} run dev\`, gitignored; \`.env.example\` lists them all):`,
        "- `SERVER_PRIVATE_KEY`: the server's identity key. A random one was generated for development; production requires your own.",
        '- `PORT` (default 3000), `CLIENT_ORIGIN` (the browser origin allowed by CORS), `SERVER_ORIGIN` (the address a phone uses to pair; HTTPS in production), `BSV_NETWORK`.'
      ].join('\n')
    )
  if (client)
    groups.push(
      [
        `Client (\`${at(config, 'client', '.env')}\`, or the build environment):`,
        "- `VITE_API_URL`: the server's public HTTPS URL. A production build fails without it.",
        '- `VITE_BSV_NETWORK`: the network the app expects the wallet to be on.'
      ].join('\n')
    )
  return `## Environment\n\n${groups.join('\n\n')}\n`
}

/** The human README at the root of a new generated project. AGENTS.md stays the detailed guide. */
export function renderReadme(config: ProjectConfig, caps: Capability[]): string {
  const layout = layoutOf(config.stack)
  const client = layoutHasRole(layout, 'client')
  const server = layoutHasRole(layout, 'server')
  const pm = config.packageManager
  const install =
    layout === 'monorepo'
      ? `${pm} run install:apps   # only if you scaffolded with --skip-install`
      : `${pm} install   # only if you scaffolded with --skip-install`
  const urls = [
    client && '- Client (Vite + React): http://localhost:5173',
    server && '- Server (Express): http://localhost:3000'
  ].filter((l): l is string => l !== false)

  const sections = [
    `# ${config.name}\n\nA BSV app scaffolded by [create-bsv-app](${DOCS_URL}), set to **${NETWORK_NAMES[config.network]}**. \`AGENTS.md\` is the detailed guide for you and your coding agent.\n`,
    `## Run it\n\n\`\`\`\n${install}\n${pm} run dev\n\`\`\`\n\n${urls.join('\n')}\n`
  ]
  // Demo pages and the env files below exist only where the base app was wired (new glued projects).
  if (config.glue && client) {
    const ctx: CapabilityContext = {
      name: config.name,
      network: config.network,
      bsvDir: config.bsvDir,
      stack: config.stack,
      layout
    }
    const builder = newBuilder()
    for (const cap of caps) cap.baseEdits?.({ builder, ctx })
    const pages = [
      '- `/`: connect a wallet and find the demos',
      ...builder.app.routes.map(r => `- \`${r.path}\`: ${r.label ?? r.component}`)
    ]
    sections.push(`## Demo pages\n\n${pages.join('\n')}\n`)
  }
  if (client) sections.push(walletSection(config))
  if (config.glue) sections.push(envSection(config, client, server))
  sections.push(
    `## Learn more\n\n- Docs: ${DOCS_URL}\n- \`AGENTS.md\`: how each capability works and the rules for building on it.\n`
  )
  return sections.join('\n')
}
