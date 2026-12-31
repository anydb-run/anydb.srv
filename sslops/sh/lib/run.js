import cliMain from '@anydb.run/cli'
import ROOT from './dir/ROOT.js'

const cliRun = (cmd, extra_li = [], with_dir = true) => {
  const user_li = process.argv.slice(2),
    arg_li = [cmd, ...extra_li, ...user_li]
  if (with_dir && !user_li.some((arg) => arg === '--dir' || arg.startsWith('--dir=')))
    arg_li.push('--dir', ROOT)
  return cliMain(arg_li)
}

export default cliRun
