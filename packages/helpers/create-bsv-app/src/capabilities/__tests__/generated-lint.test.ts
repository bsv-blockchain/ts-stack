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
    const exported = ts.getModifiers(node as ts.HasModifiers)?.some(
      m => m.kind === ts.SyntaxKind.ExportKeyword
    )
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
