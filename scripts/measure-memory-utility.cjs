const { resolve } = require('node:path')
const { writeFileSync } = require('node:fs')
const { cpus, totalmem } = require('node:os')
if (process.parentPort) {
  const { measureMemoryBaseline } = require(resolve(__dirname, '../.eris/cache/performance/memory-process-baseline.cjs'))
  measureMemoryBaseline({ stepsMiB: [128, 512, 2048] })
    .then((report) => process.parentPort.postMessage(report))
    .catch((error) => process.parentPort.postMessage({ error: error.message }))
} else {
  const { app, utilityProcess } = require('electron')
  app.on('window-all-closed', () => {})
  app.whenReady().then(() => {
    const start = process.memoryUsage()
    const child = utilityProcess.fork(__filename, [], { serviceName: 'Context memory benchmark' })
    let received = false
    const timeout = setTimeout(() => { child.kill(); app.exit(2) }, 180000)
    child.on('exit', () => { if (!received) app.exit(1) })
    child.once('message', (report) => {
      received = true
      clearTimeout(timeout)
      const current = process.memoryUsage()
      child.kill()
      if (report.error) { console.error(report.error); app.exit(1); return }
      const evidence = {
        ...report,
        host: { platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model, totalMemoryBytes: totalmem() },
        mainProcess: { before: start, after: current },
        stage: 'Electron utility process, synthetic hydration and selection. No renderer or live inference.'
      }
      writeFileSync(process.argv[2], JSON.stringify(evidence, null, 2) + '\n')
      console.log(report.stopped, report.steps.at(-1), 'main heap change', current.heapUsed - start.heapUsed)
      app.exit(report.stopped || report.steps.some((step) => step.selectsWithNoFacts) ? 1 : 0)
    })
  })
}
