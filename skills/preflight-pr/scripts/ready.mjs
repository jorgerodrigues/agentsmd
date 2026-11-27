import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, matchesGlob, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

const localProfile = '.agents/preflight.json'
const profiles = fileURLToPath(new URL('../profiles/', import.meta.url))
const maxBuffer = 16 * 1024 * 1024
const paths = (output) => output.split('\0').filter(Boolean)
const matches = (file, globs) => globs.some((glob) => matchesGlob(file, glob))

function git(cwd, args, optional = false) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer })
  if (result.status === 0) return result.stdout
  if (optional && !result.error) return ''
  throw new Error(result.error?.message || result.stderr.trim() || `git ${args[0]} failed.`)
}

function remoteProfile(origin) {
  // Handle both URLs and Git's [user@]host:path SSH syntax without keeping credentials.
  const ssh = origin.match(/^(?:[^/@]+@)?([\w.-]+):([^/].*)$/)
  const url = URL.parse(ssh ? `ssh://${ssh[1]}/${ssh[2]}` : origin)
  if (!url?.hostname) return null
  const parts = [url.hostname, ...url.pathname.replace(/\/$/, '').replace(/\.git$/, '').slice(1).split('/')]
  if (parts.length < 3 || !parts.every((part) => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..')) return null
  return resolve(profiles, `${parts.join('/').toLowerCase()}.json`)
}

function changedFiles(root, base) {
  const diff = ['diff', '--name-only', '--no-renames', '-z']
  return [...new Set([
    ...paths(git(root, [...diff, base, 'HEAD', '--'])),
    ...paths(git(root, [...diff, '--cached', 'HEAD', '--'])),
    ...paths(git(root, [...diff, '--'])),
    ...paths(git(root, ['ls-files', '--others', '--exclude-standard', '-z'])),
  ])].sort()
}

function readProfile(file) {
  const profile = JSON.parse(readFileSync(file, 'utf8'))
  const string = (value) => typeof value === 'string' && value.length > 0
  const list = (value) => Array.isArray(value) && value.every(string)
  const triggers = (value) => list(value) && value.length > 0
  const command = (step) => step && string(step.name) && string(step.command) &&
    (step.cwd === undefined || string(step.cwd))
  for (const [section, valid] of [
    ['generators', (step) => command(step) && triggers(step.when) && triggers(step.writes)],
    ['checks', (step) => command(step) && (step.when === undefined || triggers(step.when))],
    ['rules', (step) => step && string(step.name) && triggers(step.when) && string(step.require) &&
      string(step.message)],
  ]) {
    if (!Array.isArray(profile?.[section]) || !profile[section].every(valid)) {
      throw new Error(`Invalid ${section} in ${file}. See profiles/template.json.`)
    }
  }
  const specs = profile.specs
  if (specs !== undefined) {
    if (!command(specs) || !list(specs.always) || !Array.isArray(specs.map) ||
      !specs.map.every((mapping) => mapping && string(mapping.source) && string(mapping.test))) {
      throw new Error(`Invalid specs in ${file}. See profiles/template.json.`)
    }
    for (const mapping of specs.map) mapping.source = new RegExp(mapping.source)
  }
  return profile
}

function diagnostic(file, line, rule, message) {
  return { file, line: Number(line) || null, rule, message: message.replace(/\s+/g, ' ').trim() }
}

function commandFailures(root, cwd, name, result) {
  const lines = stripVTControlCharacters(`${result.stdout ?? ''}\n${result.stderr ?? ''}`).split(/\r?\n/)
  const failures = []
  const report = (file, line, rule, message) => {
    const relativeFile = file && relative(root, resolve(cwd, file))
    failures.push(diagnostic(relativeFile || null, line, rule || name, message))
  }
  let lintFile
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    const tsc = line.match(/^(.+)\((\d+),\d+\): error (TS\d+): (.+)$/)
    const eslint = line.match(/^(\d+):\d+\s+error\s+(.+?)(?:\s{2,}(\S+))?$/)
    const location = line.match(/^(?:\w*Error: )?([^:]*[/.][^:]*?):(?:(\d+)(?::\d+)?:?\s+|\s+)(.+)$/)
    const compactLocation = line.match(/^(unused-(?:export|type|re-export(?:-type)?|[a-z-]+-member)|unlisted-binary|stale-suppression):([^:]+):(\d+):(.+)$/)
    const compactFile = line.match(/^unused-file:(.+?)(,caveat=.+)?$/)
    const compactDependency = line.match(/^(unused-(?:dep|devdep|optionaldep)|unlisted-dep):(.+)$/)
    const mocha = line.match(/^\d+\) (.+):$/)
    if (isAbsolute(line) && !line.includes(':')) lintFile = line
    if (tsc) report(tsc[1], tsc[2], tsc[3], tsc[4])
    else if (eslint && lintFile) report(lintFile, eslint[1], eslint[3], eslint[2])
    else if (compactLocation) report(compactLocation[2], compactLocation[3], compactLocation[1], compactLocation[4])
    else if (compactFile) report(compactFile[1], null, 'unused-file',
      `No entry point reaches this file.${compactFile[2] ? ` ${compactFile[2].slice(1)}` : ''}`)
    else if (compactDependency) report(null, null, compactDependency[1], compactDependency[2])
    else if (location && !line.startsWith('at ')) report(location[1], location[2], name, location[3])
    else if (mocha) {
      const detail = []
      for (const next of lines.slice(index + 1)) {
        if (!next.trim() && detail.length) break
        if (/^\s*\d+\) /.test(next)) break
        detail.push(next)
      }
      const error = detail.find((item) => /^\s*[\w.]*Error[:\s]/.test(item))?.trim()
      const frame = detail.map((item) => item.match(/^\s+at .*?\(((?:file:\/\/)?[^()]+):(\d+):\d+\)/))
        .find((match) => match && !match[1].includes('node_modules/') && !match[1].startsWith('node:'))
      const file = frame?.[1].startsWith('file://') ? fileURLToPath(frame[1]) : frame?.[1]
      report(file, frame?.[2], name, [mocha[1], error].filter(Boolean).join(': '))
    }
  }
  if (result.error) report(null, null, name, result.error.message)
  if (!failures.length) {
    const useful = lines.map((line) => line.trim()).filter((line) =>
      line && !/^(?:>|\$\s|type-aware(?:\[[^\]]+\])?:|at |[\w.]*ELIFECYCLE\b|[.·]+$|Node\.js v)/.test(line) &&
      !line.includes('node_modules/'))
    report(null, null, name, useful.slice(0, 4).join(' | ') ||
      (result.signal ? `Command stopped by ${result.signal}.` : `Command exited ${result.status}.`))
  }
  return failures
}

function runCommand(root, step, files = []) {
  const cwd = resolve(root, step.cwd ?? '.')
  const args = files.map((file) => {
    const fromCwd = relative(cwd, resolve(root, file))
    return fromCwd.startsWith('-') ? `./${fromCwd}` : fromCwd
  })
  const suffix = args.length ? ' "$@"' : ''
  const result = spawnSync('sh', ['-c', `${step.command}${suffix}`, 'preflight', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer,
    env: { ...process.env, FORCE_COLOR: '0' },
  })
  return result.status === 0 ? [] : commandFailures(root, cwd, step.name, result)
}

function runGate(baseRef) {
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trimEnd()
  const origin = git(root, ['remote', 'get-url', 'origin'], true).trim()
  let file = resolve(root, localProfile)
  if (!existsSync(file)) file = remoteProfile(origin)
  if (!file || !existsSync(file)) return { profile: null, steps: [], ok: true }
  const profile = readProfile(file)
  const base = baseRef ?? git(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], true).trim()
  if (!base) throw new Error('No local origin/HEAD. Run git fetch origin and git remote set-head origin --auto, or pass --base <ref>.')
  const mergeBase = git(root, ['merge-base', '--', 'HEAD', base], true).trim()
  if (!mergeBase) throw new Error(`No merge base with ${base}. Fetch that branch and deepen the checkout if it is shallow.`)

  const changed = changedFiles(root, mergeBase)
  const applies = (step) => !step.when || changed.some((path) => matches(path, step.when))
  const steps = []
  function run(name, command, execute) {
    const start = performance.now()
    let failures
    try {
      failures = execute()
    } catch (error) {
      failures = [diagnostic(null, null, name, error.message)]
    }
    steps.push({ name, command, durationMs: Math.round(performance.now() - start), failures })
  }
  for (const step of profile.generators.filter(applies)) {
    run(step.name, step.command, () => {
      const failures = runCommand(root, step)
      const dirty = paths(git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']))
        .map((entry) => entry.slice(3)).filter((path) => matches(path, step.writes))
      for (const path of dirty) {
        failures.push(diagnostic(path, null, step.name, `Run ${step.command} and commit the result.`))
      }
      return failures
    })
  }
  for (const step of profile.checks.filter(applies)) {
    run(step.name, step.command, () => runCommand(root, step))
  }
  for (const step of profile.rules.filter(applies)) {
    run(step.name, null, () => changed.includes(step.require) && existsSync(resolve(root, step.require))
      ? [] : [diagnostic(step.require, null, step.name, step.message)])
  }
  const specs = profile.specs
  if (specs) {
    const selected = new Set(specs.always)
    for (const file of changed) {
      for (const { source, test } of specs.map) {
        if (!source.test(file)) continue
        const candidate = file.replace(source, test)
        if (existsSync(resolve(root, candidate))) selected.add(candidate)
      }
    }
    if (selected.size) {
      run(specs.name, specs.command, () => {
        const files = [...selected].sort()
        const existing = files.filter((file) => existsSync(resolve(root, file)))
        return [
          ...files.filter((file) => !existing.includes(file)).map((file) =>
            diagnostic(file, null, specs.name, 'Required spec is missing. Restore the file or update the profile.')),
          ...(existing.length ? runCommand(root, specs, existing) : []),
        ]
      })
    }
  }
  return { profile: file, steps, ok: steps.every((step) => !step.failures.length) }
}

const usage = 'Usage: node ready.mjs [--json] [--base <ref>]'
const args = process.argv.slice(2)
const json = args.includes('--json')
if (args.includes('--help')) {
  console.log(usage)
} else {
  let result
  try {
    const options = args.filter((arg) => arg !== '--json')
    if (options.length && !(options.length === 2 && options[0] === '--base' && !options[1].startsWith('-'))) {
      throw new Error(usage)
    }
    result = runGate(options[1])
  } catch (error) {
    result = { profile: null, steps: [], ok: false, error: error.message }
  }
  if (json) console.log(JSON.stringify(result, null, 2))
  else if (result.error) console.error(`preflight: ${result.error}`)
  else if (!result.profile) console.log('No preflight profile for this repository.')
  else if (!result.steps.length) console.log('No preflight steps apply.')
  else {
    for (const step of result.steps) {
      for (const { file, line, rule, message } of step.failures) {
        const location = file ? `${file}${line ? `:${line}` : ':'} ` : ''
        console.log(`${location}${rule} ${message}`)
      }
      const status = step.failures.length ? `FAIL (${step.failures.length})` : 'PASS'
      console.log(`${status} ${step.name} (${step.durationMs} ms)`)
    }
  }
  process.exitCode = result.ok ? 0 : 1
}
