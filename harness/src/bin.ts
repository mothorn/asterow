// What bin/asterow, bin/hyperal and the compiled client (scripts/pack-client.ts) run: the CLI, then a clean exit once the output is written.
import { main } from './cli.ts'

const code = await main(process.argv.slice(2))
await Promise.all([process.stdout, process.stderr].map((stream) => new Promise<void>((done) => stream.write('', () => done()))))
process.exit(code)
