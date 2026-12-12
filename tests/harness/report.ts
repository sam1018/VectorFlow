/**
 * Runs every tracer over the corpus and writes a Markdown report.
 *
 *   npm run corpus              report only, always exits 0
 *   npm run corpus -- --strict  exit 1 if VectorFlow misses a target on an enforced set
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { CORPUS, ENFORCED_SETS, RENDER_SIZES, TARGET_SIZE, TARGETS } from '../corpus/manifest'
import { evaluate, type Evaluation } from './evaluate'
import { realWorldReport } from './realWorld'
import { ALL_TRACERS } from './tracers'

const strict = process.argv.includes('--strict')

const rows: Evaluation[] = []
const failures: string[] = []
for (const corpusCase of CORPUS) {
  for (const tracer of ALL_TRACERS) {
    if (!tracer.supports(corpusCase)) continue
    for (const size of RENDER_SIZES) {
      try {
        rows.push(await evaluate(tracer, corpusCase, size))
      } catch (error) {
        failures.push(`${tracer.name} on ${corpusCase.id} at ${size}px: ${(error as Error).message}`)
      }
    }
  }
}

const mark = (pass: boolean) => (pass ? 'pass' : 'FAIL')
const check = (row: Evaluation, name: string) => {
  const c = row.checks.find((x) => x.name === name)
  return c ? mark(c.pass) : 'n/a'
}

let md = `# Corpus report\n\n`
md += `VectorFlow is required to pass the ${ENFORCED_SETS.join(', ')} set at every size; other sets are reported only.\n\n`
md += `Targets are judged at ${TARGET_SIZE}px: SSIM at least ${TARGETS.minSsim}, at most ${TARGETS.maxFractionOver * 100}% of pixels visibly different, anchors at most ${TARGETS.anchorFactor}x ground truth, shape and gradient counts equal to ground truth.\n\n`
md += `Similarity is measured against the ground-truth render using resvg for both images.\n\n`

md += `## Summary at ${TARGET_SIZE}px\n\n| Tracer | Role | Cases run | All targets met | Similarity met | Anchors met | Shapes met | Gradients met |\n|---|---|---|---|---|---|---|---|\n`
for (const tracer of ALL_TRACERS) {
  const mine = rows.filter((r) => r.tracer === tracer.name && r.size === TARGET_SIZE)
  const met = (name: string) => mine.filter((r) => r.checks.find((c) => c.name === name)?.pass).length
  md += `| ${tracer.name} | ${tracer.role} | ${mine.length} | ${mine.filter((r) => r.pass).length} | ${met('similarity')} | ${met('anchors')} | ${met('shapes')} | ${met('gradients')} |\n`
}

for (const size of RENDER_SIZES) {
  md += `\n## Results at ${size}px\n\n| Case | Tracer | SSIM | Mean ΔE | Visibly different | Anchors (truth) | Shapes (truth) | Gradients | Bytes | ms | Similarity | Anchors | Shapes | Gradients | Transparency |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n`
  for (const corpusCase of CORPUS) {
    for (const row of rows.filter((r) => r.caseId === corpusCase.id && r.size === size)) {
      const s = row.similarity
      const st = row.stats
      md += `| ${row.caseId} | ${row.tracer} | ${s.ssim.toFixed(4)} | ${s.meanDeltaE.toFixed(2)} | ${(s.fractionOver * 100).toFixed(2)}% | ${st.anchors} (${corpusCase.expected.anchors}) | ${st.shapes} (${corpusCase.expected.shapes}) | ${st.linearGradients + st.radialGradients} (${corpusCase.expected.gradients.length}) | ${st.bytes} | ${row.milliseconds.toFixed(0)} | ${check(row, 'similarity')} | ${check(row, 'anchors')} | ${check(row, 'shapes')} | ${check(row, 'gradients')} | ${check(row, 'transparency')} |\n`
    }
  }
}

md += await realWorldReport()

if (failures.length > 0) {
  md += `\n## Tracers that errored\n\n${failures.map((f) => `- ${f}`).join('\n')}\n`
}

mkdirSync('reports', { recursive: true })
writeFileSync('reports/corpus-report.md', md)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md)

const summaryEnd = md.indexOf(`\n## Results at`)
console.log(md.slice(0, summaryEnd))
const realStart = md.indexOf(`\n## Real-world images`)
if (realStart >= 0) console.log(md.slice(realStart, md.indexOf(`\n## Tracers that errored`) >>> 0 || undefined))
console.log(`Full report: reports/corpus-report.md`)
if (failures.length > 0) console.log(`\n${failures.length} tracer run(s) errored:\n${failures.join('\n')}`)

const ownMisses = rows.filter(
  (r) =>
    !r.pass &&
    ALL_TRACERS.find((t) => t.name === r.tracer)?.role === 'vectorflow' &&
    ENFORCED_SETS.includes(CORPUS.find((c) => c.id === r.caseId)!.set),
)
if (strict && (ownMisses.length > 0 || failures.length > 0)) {
  console.error(`\n--strict: ${ownMisses.length} VectorFlow result(s) missed targets, ${failures.length} run(s) errored.`)
  process.exit(1)
}
