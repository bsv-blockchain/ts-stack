import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'

const intro = jest.fn()
const outro = jest.fn()
const cancel = jest.fn()
const log = { info: jest.fn() }
const isCancel = jest.fn(() => false)
const text = jest.fn(async () => 'interactive-demo')
const confirm = jest.fn(async () => true)
const multiselect = jest.fn(async (_opts: { initialValues?: string[] }) => ['wallet-login'])
const select = jest.fn(async ({ message }: { message: string }) => {
  const answers: Record<string, string> = {
    'Create a new project or add to an existing one?': 'new',
    'Starting point': 'custom',
    Frontend: 'react',
    'React variant': 'react-ts',
    Backend: 'express',
    'Package manager': 'pnpm',
    Network: 'test'
  }
  return answers[message]
})

jest.mock('@clack/prompts', () => ({
  cancel,
  confirm,
  intro,
  isCancel,
  log,
  multiselect,
  outro,
  select,
  text
}))

import { interactiveConfigPrompt } from '../prompts'

describe('interactiveConfigPrompt', () => {
  const tty = process.stdin.isTTY
  beforeEach(() => {
    jest.clearAllMocks()
    process.stdin.isTTY = true
  })
  afterEach(() => {
    process.stdin.isTTY = tty
  })

  test('with no terminal it fails without prompting', async () => {
    process.stdin.isTTY = false
    await expect(interactiveConfigPrompt({ existing: null, flags: {} })).rejects.toThrow(
      'no terminal: use --yes or --file'
    )
    expect(intro).not.toHaveBeenCalled()
  })

  test('offers the starter catalogue and spells the network label as the docs do', async () => {
    await interactiveConfigPrompt({ existing: null, flags: {} })
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ message: 'Starting point' }))
    const network = select.mock.calls
      .map(([opts]) => opts as { message: string; options?: Array<{ label: string }> })
      .find(opts => opts.message === 'Default network')
    expect(network?.options?.map(o => o.label)).toContain('Teratestnet')
  })

  test('maps every prompt type into a complete configuration', async () => {
    const config = await interactiveConfigPrompt({ existing: null, flags: {} })

    expect(config).toMatchObject({
      mode: 'new',
      name: 'interactive-demo',
      packageManager: 'pnpm',
      network: 'test',
      stack: {
        frontend: { framework: 'react', variant: 'react-ts' },
        backend: { framework: 'express' }
      }
    })
    expect(config.capabilities).toEqual(expect.arrayContaining(['wallet-connect', 'wallet-login']))
    expect(intro).toHaveBeenCalledWith('create-bsv-app')
    expect(outro).toHaveBeenCalledWith('Done')
    expect(text).toHaveBeenCalled()
    expect(confirm).toHaveBeenCalled()
    expect(multiselect).toHaveBeenCalled()
    expect(select).toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })

  test('passes the full-project defaults as clack initial values', async () => {
    await interactiveConfigPrompt({ existing: null, flags: {} })

    expect(select).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Frontend', initialValue: 'react' })
    )
    expect(select).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Backend', initialValue: 'express' })
    )
    expect(multiselect).toHaveBeenCalledWith(
      expect.objectContaining({ initialValues: expect.arrayContaining(['wallet-login']) })
    )
  })

  test('says so instead of an empty multiselect when the project has every capability', async () => {
    const existing = {
      version: 1 as const,
      name: 'full',
      network: 'test' as const,
      stack: { frontend: { framework: 'react' as const, variant: 'react-ts' } },
      bsvDir: 'src/bsv',
      capabilities: ['wallet-connect', 'wallet-login', 'signed-requests', 'tx-core']
    }
    const config = await interactiveConfigPrompt({ existing, flags: {} })

    expect(multiselect).not.toHaveBeenCalled()
    expect(log.info).toHaveBeenCalledWith('Project already includes all available capabilities')
    expect(config.capabilities).toEqual(existing.capabilities)
  })

  test('logs the pulled notice after the capabilities multiselect', async () => {
    const existing = {
      version: 1 as const,
      name: 'demo',
      network: 'test' as const,
      stack: { frontend: { framework: 'react' as const, variant: 'react-ts' } },
      bsvDir: 'src/bsv',
      capabilities: []
    }
    multiselect.mockResolvedValueOnce(['tx-core'])
    await interactiveConfigPrompt({ existing, flags: {} })
    expect(log.info).toHaveBeenCalledWith('Also adding wallet-connect (required by tx-core).')
  })

  test('reports cancellation and exits without resolving a partial configuration', async () => {
    isCancel.mockReturnValueOnce(true)
    const exit = jest.spyOn(process, 'exit').mockImplementation(code => {
      throw new Error(`exit:${String(code)}`)
    })

    await expect(interactiveConfigPrompt({ existing: null, flags: {} })).rejects.toThrow('exit:1')
    expect(cancel).toHaveBeenCalledWith('Cancelled')
    expect(outro).not.toHaveBeenCalledWith('Done')

    exit.mockRestore()
  })
})
