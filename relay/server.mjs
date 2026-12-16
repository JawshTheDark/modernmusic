// Runs the relay on its own:  PORT=8790 node server.mjs
import { createRelay } from './relay.mjs'

const port = Number(process.env.PORT) || 8790
createRelay().listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Modern Music relay on port ${port}`))
process.on('SIGTERM', () => process.exit(0))
