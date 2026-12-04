import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  installPackedConsumer,
  prohibitedModuleIds,
  prohibitedRuntimeSpecifiers
} from '../../../../scripts/check-browser-package.mjs'

const directory = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
const mobile = createRequire(import.meta.url)
const metroRuntime = createRequire(mobile.resolve('metro/package.json'))
const { runBuild } = mobile('metro')
const { getDefaultConfig, mergeConfig } = mobile('metro-config')
const packs = await mkdtemp(join(tmpdir(), 'epic-mobile-pack-'))
let consumer
try {
  consumer = await installPackedConsumer(directory, manifest, packs)
  await writeFile(
    join(consumer, 'babel.config.cjs'),
    'module.exports = {presets:[[' +
      JSON.stringify(mobile.resolve('@react-native/babel-preset')) +
      ',{enableBabelRuntime:false}]]}\n'
  )
  await copyFile(
    new URL('../test/mobile-consumer.mjs', import.meta.url),
    join(consumer, 'entry.js')
  )
  const base = await getDefaultConfig(consumer)
  const conf = mergeConfig(base, {
    projectRoot: consumer,
    maxWorkers: 2,
    watchFolders: [
      consumer,
      dirname(dirname(dirname(metroRuntime.resolve('metro-runtime/src/polyfills/require.js'))))
    ],
    transformer: {
      asyncRequireModulePath: metroRuntime.resolve('metro-runtime/src/modules/asyncRequire')
    },
    resolver: {
      nodeModulesPaths: [
        join(consumer, 'node_modules'),
        dirname(dirname(mobile.resolve('metro/package.json')))
      ],
      resolverMainFields: ['react-native', 'browser', 'main'],
      sourceExts: [...new Set([...base.resolver.sourceExts, 'cjs', 'mjs'])],
      unstable_conditionNames: ['react-native', 'import', 'require', 'default'],
      unstable_enablePackageExports: true
    }
  })
  const platformDir = { darwin: 'osx-bin', linux: 'linux64-bin', win32: 'win64-bin' }[
    process.platform
  ]
  assert(platformDir, 'Unsupported Hermes build host')
  const hermes = join(
    dirname(mobile.resolve('hermes-compiler')),
    'hermesc',
    platformDir,
    process.platform === 'win32' ? 'hermesc.exe' : 'hermesc'
  )
  await writeFile(
    join(consumer, 'verify-runtime.mjs'),
    "if (globalThis.epicMobileVerified !== true) throw new Error('Metro entry did not execute')"
  )
  async function verifyPlatform(platform) {
    const bundle = platform + '.js',
      bytecode = platform + '.hbc'
    const built = await runBuild(conf, {
      entry: 'entry.js',
      bundleOut: join(consumer, bundle),
      minify: true,
      dev: false,
      platform,
      sourceMap: true,
      sourceMapOut: join(consumer, platform + '.map'),
      sourceMapUrl: platform + '.map'
    })
    const map = JSON.parse(await readFile(join(consumer, platform + '.map'), 'utf8'))
    const sources = map.sections
      ? map.sections.flatMap(section => section.map.sources ?? [])
      : map.sources
    assert(sources.length > 0)
    assert.deepEqual(prohibitedModuleIds(sources), [])
    assert.deepEqual(prohibitedRuntimeSpecifiers(built.code), [])
    for (const source of sources) {
      assert(
        !/(?:^|\/)@bsv\/epic\/.*(?:server\/|sqlite\.js)/.test(source),
        'Node adapter reached Metro: ' + source
      )
    }
    execFileSync(process.execPath, ['--import', './' + bundle, 'verify-runtime.mjs'], {
      cwd: consumer,
      stdio: 'inherit',
      timeout: 30000
    })
    execFileSync(hermes, ['-w', '-O', '-emit-binary', '-out', bytecode, bundle], {
      cwd: consumer,
      stdio: 'inherit'
    })
    const image = await readFile(join(consumer, bytecode))
    assert(image.length > 0)
    process.stdout.write(
      platform +
        ' packed Metro bundle ' +
        Buffer.byteLength(built.code) +
        ' bytes, Hermes bytecode ' +
        image.length +
        ' bytes\n'
    )
  }
  await verifyPlatform('ios')
  await verifyPlatform('android')
} finally {
  await rm(packs, { force: true, recursive: true })
  if (consumer) await rm(consumer, { force: true, recursive: true })
}
