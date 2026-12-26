import { loadConfig } from './config.mjs'
import { createServer } from './server.mjs'

const config = loadConfig()
const server = createServer({ config })

server.listen(config.port, config.bindHost, () => {
  console.log(`Dock Parser Server listening on ${config.bindHost}:${config.port}`)
})

server.on('error', error => {
  console.error(`Dock Parser Server startup failed: ${error.code || error.name}`)
  process.exitCode = 1
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(1), 5000).unref()
  })
}
