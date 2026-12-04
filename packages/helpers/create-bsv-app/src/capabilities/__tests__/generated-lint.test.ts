import { describe, expect, test } from '@jest/globals'
import ts from 'typescript'
import { registry } from '../../registry'
import type { CapabilityContext } from '../../types'

// Static checks for lint rules the generated Vite client runs (create-vite's ESLint config).

const ctx: CapabilityContext = {
  name: 'demo',
  network: 'test',
  bsvDir: 'src/bsv',
  stack: {
    frontend: { framework: 'react', variant: 'react-ts' },
    backend: { framework: 'express' }
  },
  layout: 'monorepo'
}

const tsxFiles = registry.flatMap(cap =>
  (cap.files(ctx).client ?? []).filter(f => f.path.endsWith('.tsx'))
)

// Names a module exports as values (types and interfaces are ignored, as react-refresh does).
function valueExports(source: string): Array<{ name: string; isFunction: boolean }> {
  const file = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX)
  const out: Array<{ name: string; isFunction: boolean }> = []
  for (const node of file.statements) {
    const exported = ts
      .getModifiers(node as ts.HasModifiers)
      ?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
    if (ts.isFunctionDeclaration(node) && exported && node.name)
      out.push({ name: node.name.text, isFunction: true })
    else if (ts.isVariableStatement(node) && exported)
      for (const d of node.declarationList.declarations)
        out.push({ name: d.name.getText(file), isFunction: false })
    else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.exportClause)
      for (const el of (node.exportClause as ts.NamedExports).elements)
        if (!el.isTypeOnly) out.push({ name: el.name.text, isFunction: false })
  }
  return out
}

describe('generated client .tsx files', () => {
  test('there are some to check', () => {
    expect(tsxFiles.length).toBeGreaterThan(3)
  })
  test.each(tsxFiles.map(f => [f.path, f.content]))(
    '%s exports only components, or none (react-refresh/only-export-components)',
    (_path, content) => {
      const exports = valueExports(content)
      expect(exports.length).toBeGreaterThan(0)
      // The rule only reports files that export a component alongside something else.
      if (!exports.some(e => e.isFunction && /^[A-Z]/.test(e.name))) return
      for (const e of exports) {
        expect(e).toEqual({ name: e.name, isFunction: true })
        expect(e.name).toMatch(/^[A-Z]/)
      }
    }
  )
})

describe('generated client files', () => {
  // Unresolved identifiers (TS2304), e.g. a type left behind when code moves between files. Module
  // resolution is not set up here, so only that diagnostic is checked; the scaffold's own tsc covers the rest.
  const clientFiles = registry.flatMap(cap =>
    (cap.files(ctx).client ?? []).filter(f => /\.tsx?$/.test(f.path))
  )
  test.each(clientFiles.map(f => [f.path, f.content]))(
    '%s names nothing it does not declare or import',
    (path, content) => {
      const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.Preserve,
        noEmit: true,
        noResolve: true,
        types: []
      }
      const host = ts.createCompilerHost(options)
      const getSourceFile = host.getSourceFile.bind(host)
      host.getSourceFile = (fileName, version) =>
        fileName === path
          ? ts.createSourceFile(fileName, content, version)
          : getSourceFile(fileName, version)
      const program = ts.createProgram([path], options, host)
      const unresolved = ts
        .getPreEmitDiagnostics(program)
        .filter(d => d.code === 2304 && d.file?.fileName === path)
        .map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
      expect(unresolved).toEqual([])
    }
  )
})
