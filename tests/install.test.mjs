// Set DSH_INSTALL_TGZ to an absolute path and optionally DSH_NEXT_ASAR.
// Uses the shipped manager and pnpm, never the user's Desktop profile.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

const tarball = process.env.DSH_INSTALL_TGZ
const archive = process.env.DSH_NEXT_ASAR || [process.env.LOCALAPPDATA, join(homedir(), 'AppData', 'Local')]
  .filter(Boolean).map(dir => join(dir, 'Programs', 'DSH NEXT', 'resources', 'app.asar')).find(existsSync)
const name = 'dsh-chat'

// Node cannot import Electron's packed modules directly. Copy just the
// relevant packages from the local application to an isolated install root.
function unpackRuntime(root) {
  const fd = openSync(archive, 'r')
  function read(offset, size) {
    const bytes = Buffer.alloc(size)
    assert.equal(readSync(fd, bytes, 0, size, offset), size)
    return bytes
  }
  try {
    const header = read(0, 16)
    const start = 8 + header.readUInt32LE(4)
    const files = JSON.parse(read(16, header.readUInt32LE(12))).files
    function copy(file, path) {
      if (file.files) {
        mkdirSync(join(root, path), { recursive:true })
        for (const [key, entry] of Object.entries(file.files)) {
          assert.ok(!/[\\/:]/.test(key) && key !== '..' && key !== '.')
          if (['src', 'docs', 'tests', 'dist-web'].includes(key) && path.startsWith('node_modules/@deepseek-ai/')) continue
          if (!/\.(?:map|md|d\.ts)$/.test(key)) copy(entry, path + '/' + key)
        }
      } else if (!file.link) {
        writeFileSync(join(root, path), file.unpacked
          ? readFileSync(join(archive + '.unpacked', path)) : read(start + Number(file.offset), file.size))
      }
    }
    copy(files['package.json'], 'package.json')
    const packages = new Set(['dsh-plugin-manager', 'dsh-api-session-controller',
      'dsh-agent-preset-registry', 'dsh-agent-preset'].map(id => '@deepseek-ai/' + id))
    for (const id of packages) {
      assert.match(id, /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/)
      const file = id.split('/').reduce((item, key) => item?.files?.[key], files.node_modules)
      if (!file) continue // nested dependencies are already present in their owner
      copy(file, 'node_modules/' + id)
      const manifest = JSON.parse(readFileSync(join(root, 'node_modules', id, 'package.json')))
      for (const dep of Object.keys(manifest.dependencies || {})) packages.add(dep)
      if (id.startsWith('@deepseek-ai/')) {
        for (const dep of Object.keys(manifest.peerDependencies || {})) packages.add(dep)
      }
    }
  } finally { closeSync(fd) }
}

test('DSH NEXT offline bundle lifecycle', { skip:!tarball && 'Set DSH_INSTALL_TGZ' }, async t => {
  const spec = resolve(tarball)
  assert.ok(existsSync(spec))
  assert.ok(archive, 'Set DSH_NEXT_ASAR to the installed app.asar')
  const pnpm = join(archive + '.unpacked', 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
  assert.ok(existsSync(pnpm), 'Set DSH_NEXT_ASAR to the installed app.asar')
  const temp = resolve(import.meta.dirname, '../temp')
  mkdirSync(temp, { recursive:true })
  const home = mkdtempSync(join(temp, 'install-'))
  const runtime = join(home, 'runtime')
  mkdirSync(runtime)
  const dir = join(home, 'profiles', 'offline')
  const installAnchor = join(runtime, 'package.json')
  let ctx
  t.after(async () => {
    await ctx?.fiber.dispose()
    rmSync(home, { recursive:true, force:true, maxRetries:3 })
  })
  unpackRuntime(runtime)
  const req = createRequire(installAnchor)
  const mod = id => import(pathToFileURL(req.resolve('@deepseek-ai/' + id)))
  const { Context } = await mod('cordis')
  const boot = await mod('dsh-app-boot')
  const { PluginManager } = await mod('dsh-plugin-manager')
  const { default:Loader } = await mod('cordis-plugin-loader')
  const profile = {
    name:'offline', dir, home, cwd:dir, installAnchor, startedBundles:[], overlays:[],
    patchPath:join(dir, boot.PROFILE_PATCH_FILENAME),
    packageManager:{
      command:process.execPath,
      args:['--expose-internals', pnpm, '--config.minimumReleaseAge=0', '--config.offline=true',
        '--config.ignoreScripts=true', '--config.updateNotifier=false', '--config.storeDir=' + join(home, 'store')],
      env:{
        DSH_HOME:home, HOME:home, USERPROFILE:home, LOCALAPPDATA:home, APPDATA:home,
        TEMP:home, TMP:home, PNPM_HOME:home, CI:'true', npm_config_userconfig:join(home, '.npmrc'),
        XDG_CONFIG_HOME:home, XDG_DATA_HOME:home, XDG_CACHE_HOME:home,
      },
    },
  }
  boot.initProfile(dir, [])
  ctx = new Context()
  ctx.baseUrl = pathToFileURL(runtime + '/').href
  ctx.provide('profileContext', profile)
  await ctx.plugin(Loader)
  await ctx.plugin(PluginManager, { fallbackRegistries:[], idleTimeoutMs:30000 })
  const manager = ctx.pluginManager
  const entries = () => boot.composeEntries([boot.readProfilePatches('dsh', profile)])
  const manifest = () => boot.readProfileManifest('dsh', dir)
  const bundle = async () => (await manager.listBundles()).find(item => item.name === name)
  const success = result => {
    assert.equal(result.application, 'restart-required', JSON.stringify(result))
    assert.equal(result.restartReason, 'no-hmr')
    assert.equal(result.changed, true)
  }
  assert.deepEqual(entries(), [])
  const inspect = await manager.inspect(spec)
  assert.equal(inspect.status, 'accepted')
  assert.equal(inspect.kind, 'tarball')
  const source = await manager.inspect(resolve(import.meta.dirname, '..'))
  assert.equal(source.status, 'accepted')
  assert.equal(source.kind, 'path')
  assert.equal(source.name, name)

  // A successful pnpm add followed by a version mismatch must roll back
  // both the saved profile and its installed dependency tree.
  const snapshot = () => ['package.json', 'pnpm-lock.yaml', boot.PROFILE_PATCH_FILENAME]
    .map(file => join(dir, file)).map(file => existsSync(file) ? readFileSync(file) : null)
  const original = snapshot()
  const mismatch = await manager.installBundle(spec, { expected:{ name, version:'0.0.0-wrong-version' } })
  assert.equal(mismatch.application, 'failed')
  assert.equal(mismatch.error.code, 'unexpected-package', JSON.stringify(mismatch))
  assert.deepEqual(snapshot(), original)
  assert.equal(existsSync(join(dir, 'node_modules', name)), false)
  assert.equal(await bundle(), undefined)

  const install = await manager.installBundle(spec, { enabled:false })
  success(install)
  assert.equal(install.bundle, name)
  assert.equal(install.packageResult.exitCode, 0)
  assert.equal((await bundle()).enabled, false)
  assert.ok(manifest().dependencies[name])
  assert.deepEqual(entries(), [])
  success(await manager.setBundleEnabled(name, true))
  assert.deepEqual(manifest().dsh.profile.bundles, [name])
  const active = await bundle()
  assert.equal(active.error, undefined)
  assert.equal(active.enabled, true)
  const rows = entries()
  assert.ok(rows.some(row => row.name === name))
  const preset = rows.find(row => row.name === '@deepseek-ai/dsh-agent-preset')
  assert.equal(preset.config.id, name)
  assert.ok(preset.config.plugins.some(plugin => plugin.name === name + '/preset'))
  const fromProfile = createRequire(join(dir, 'package.json'))
  for (const suffix of ['', '/preset', '/client']) assert.ok(existsSync(fromProfile.resolve(name + suffix)))
  success(await manager.setBundleEnabled(name, false))
  assert.deepEqual(entries(), [])
  assert.equal((await bundle()).enabled, false)
  assert.ok(manifest().dependencies[name])
  const removal = await manager.removeBundle(name)
  success(removal)
  assert.equal(removal.packageResult.exitCode, 0)
  assert.equal(await bundle(), undefined)
  assert.equal(manifest().dependencies?.[name], undefined)
  assert.deepEqual(manifest().dsh.profile.bundles, [])
  assert.equal(existsSync(join(dir, 'node_modules', name)), false)
  assert.deepEqual(entries(), [])
  t.diagnostic('Installed and removed ' + name + '@' + install.version)

  // Recreate a cold observation with the deployed preset projection. Only
  // the session identity and empty live-agent table are synthetic.
  const { AgentPresetRegistry, agentPresetProjectionDefinition:projection } = await mod('dsh-agent-preset-registry')
  const { ApiSessionAgentController } = await import(pathToFileURL(join(
    dirname(req.resolve('@deepseek-ai/dsh-api-session-controller')), 'types', 'agent.js')))
  await ctx.plugin((await mod('dsh-session')).default)
  await ctx.plugin((await mod('dsh-session-projection')).default)
  let resumed = false
  ctx.provide('agents', {
    get:() => undefined,
    resume() { resumed = true; throw Error('Unexpected fallback to standard') },
  })
  await ctx.plugin(AgentPresetRegistry, { default:'standard' })
  await ctx.plugin((await mod('dsh-agent-preset')).default, { id:'standard', plugins:[] })
  assert.equal((await ctx.agentPresets.resolve()).id, 'standard')
  const agents = new ApiSessionAgentController(ctx)
  const header = { id:'offline-chat', cwd:dir, agentPreset:'standard' }
  const selected = projection.apply(projection.init(header), {
    type:'agent-preset/selected', data:{ agentPreset:name },
  })
  assert.equal(selected, name)
  await assert.rejects(agents.composeAgent(selected), { code:'agent-preset/not-found' })
  const result = await agents.resolveObservedAgent({ header, projections:{ values:{ agentPreset:selected } } })
  assert.match(result.error.message, /Unknown agent preset: dsh-chat/)
  assert.equal(resumed, false)
})
