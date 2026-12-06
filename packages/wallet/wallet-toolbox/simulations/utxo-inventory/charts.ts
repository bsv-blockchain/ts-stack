import { type ScenarioRun } from './engine'
import { type ScenarioSummary } from './metrics'

const WIDTH = 760
const HEIGHT = 360

function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(2)}k`
  return String(value)
}

function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function svgDocument(title: string, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img">
<title>${escapeXml(title)}</title>
<rect width="100%" height="100%" fill="#f7f4ef"/>
<text x="24" y="32" font-family="Georgia, serif" font-size="18" fill="#1c1915">${escapeXml(title)}</text>
${body}
</svg>
`
}

export function utxoCountChart(runs: ScenarioRun[]): string {
  const series = runs.map(run => run.utxoSeries.map(point => point.utxoCount))
  const maxY = Math.max(1, ...series.flat())
  const maxX = Math.max(1, ...runs.map(run => run.utxoSeries.length - 1))
  const left = 56
  const top = 56
  const plotWidth = 680
  const plotHeight = 250
  const colors = ['#9a3412', '#1d4e89']
  const lines = runs.map((run, index) => {
    const points = run.utxoSeries.map((point, eventIndex) => {
      const x = left + (eventIndex / maxX) * plotWidth
      const y = top + plotHeight - (point.utxoCount / maxY) * plotHeight
      return `${x.toFixed(2)},${y.toFixed(2)}`
    })
    const labelY = 348
    return `<polyline fill="none" stroke="${colors[index] ?? '#333'}" stroke-width="2" points="${points.join(' ')}"/>
<text x="${24 + index * 280}" y="${labelY}" font-family="ui-sans-serif, sans-serif" font-size="13" fill="${colors[index] ?? '#333'}">${escapeXml(run.config)}</text>`
  })
  return svgDocument(
    'UTXO count over the everyday mix at 100 sat/kB',
    `
<line x1="${left}" y1="${top}" x2="${left}" y2="${top + plotHeight}" stroke="#222"/>
<line x1="${left}" y1="${top + plotHeight}" x2="${left + plotWidth}" y2="${top + plotHeight}" stroke="#222"/>
<text x="16" y="${top + 8}" font-size="12" font-family="ui-sans-serif, sans-serif" fill="#444">${maxY}</text>
<text x="${left}" y="${top + plotHeight + 28}" font-size="12" font-family="ui-sans-serif, sans-serif" fill="#444">event</text>
${lines.join('\n')}
`
  )
}

export function ratioChart(summaries: ScenarioSummary[]): string {
  return barChart(
    'Input consumed / paid, log10 scale (everyday, 100 sat/kB)',
    summaries.map(summary => ({
      label: summary.config,
      values: [
        { name: 'median', value: summary.ratio.median, color: '#1d4e89' },
        { name: 'p90', value: summary.ratio.p90, color: '#b45309' },
        { name: 'max', value: summary.ratio.max, color: '#9a3412' }
      ]
    })),
    true
  )
}

export function feeChart(summaries: ScenarioSummary[]): string {
  return barChart(
    'Fees, satoshis (everyday, 100 sat/kB)',
    summaries.map(summary => ({
      label: summary.config,
      values: [
        { name: 'create inventory', value: summary.inventoryCreationFees, color: '#9a3412' },
        { name: 'spend', value: summary.inventorySpendFees, color: '#1d4e89' }
      ]
    }))
  )
}

export function multiInputChart(summaries: ScenarioSummary[]): string {
  return barChart(
    'Payments needing more than one input, percent (everyday, 100 sat/kB)',
    summaries.map(summary => ({
      label: summary.config,
      values: [{ name: 'multi-input', value: summary.multiInputPercent, color: '#1d4e89' }]
    }))
  )
}

interface BarGroup {
  label: string
  values: Array<{ name: string; value: number; color: string }>
}

function barChart(title: string, groups: BarGroup[], logarithmic = false): string {
  const max = Math.max(1, ...groups.flatMap(group => group.values.map(value => value.value)))
  const scale = (value: number): number => (logarithmic ? Math.log10(value + 1) / Math.log10(max + 1) : value / max)
  const groupWidth = 300
  const bars = groups.map((group, groupIndex) => {
    const origin = 80 + groupIndex * groupWidth
    const barWidth = 36
    const drawn = group.values.map((value, valueIndex) => {
      const height = scale(value.value) * 220
      const x = origin + valueIndex * (barWidth + 16)
      const y = 300 - height
      return `<rect x="${x}" y="${y.toFixed(2)}" width="${barWidth}" height="${height.toFixed(2)}" fill="${value.color}"/>
<text x="${x}" y="${Math.max(68, y - 6).toFixed(2)}" font-size="11" font-family="ui-sans-serif, sans-serif" fill="#222">${compact(value.value)}</text>
<text x="${x}" y="322" font-size="11" font-family="ui-sans-serif, sans-serif" fill="${value.color}">${escapeXml(value.name)}</text>`
    })
    return `<text x="${origin}" y="346" font-size="13" font-family="ui-sans-serif, sans-serif" fill="#1c1915">${escapeXml(group.label)}</text>
${drawn.join('\n')}`
  })
  return svgDocument(title, bars.join('\n'))
}
