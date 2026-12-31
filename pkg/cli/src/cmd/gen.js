// Wrapper invoking @anydb.run/gen code generation for an app directory.
import { join } from 'node:path'
import appGenerate from '@anydb.run/gen/emit.js'

export default (dir, out_dir = join(dir, 'gen')) => appGenerate(dir, out_dir)
