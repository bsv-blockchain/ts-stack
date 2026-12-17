import { loadGenerated } from './generated-module'

export interface El {
  type: unknown
  props: Record<string, unknown>
}

/** Every element in a rendered tree, depth first. */
export const walk = (node: unknown, out: El[] = []): El[] => {
  if (Array.isArray(node)) node.forEach(n => walk(n, out))
  else if (node !== null && typeof node === 'object') {
    out.push(node as El)
    walk((node as El).props.children, out)
  }
  return out
}

/**
 * Renders a generated page component once with a stub React (useState only) and a stub
 * react-router-dom whose useInRouterContext answers `inRouter`. Sibling `./x.js` imports
 * come from `modules`.
 */
export function renderPage(
  source: string,
  name: string,
  modules: Record<string, unknown>,
  inRouter: boolean
): El {
  const jsx = (type: unknown, props: Record<string, unknown>): El => ({ type, props })
  const page = loadGenerated(
    source,
    {
      react: { useState: (init: unknown) => [init, () => {}] },
      'react/jsx-runtime': { jsx, jsxs: jsx },
      'react-router-dom': { Link: 'Link', useInRouterContext: () => inRouter },
      ...modules
    },
    { jsx: true }
  )[name] as () => El
  return page()
}
