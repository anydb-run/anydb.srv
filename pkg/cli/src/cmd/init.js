// Recursive template-copying project initializer refusing non-empty target directories.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'

const TPL_DIR = resolve(import.meta.dirname, '../../tpl'),
  nameMap = (name) => (name === '_gitignore' ? '.gitignore' : name),
  existsNoFollow = (file_path) => {
    try {
      lstatSync(file_path)
      return true
    } catch {
      return false
    }
  },
  bunInstall = (cwd) => {
    const res = spawnSync('bun', ['i'], { cwd, stdio: 'inherit' })
    if (res.status !== 0) throw Error('bun i failed with exit code ' + String(res.status ?? 1))
  },
  secretWrite = (file_path, content, created_li) => {
    if (existsSync(file_path)) return
    writeFileSync(file_path, content, { mode: 0o600 })
    chmodSync(file_path, 0o600)
    created_li.push(file_path)
  },
  devConfInit = (abs_dir) => {
    const docker_dir = join(abs_dir, 'docker')
    if (!existsSync(docker_dir)) return []
    const created_li = [],
      conf_dir = join(abs_dir, 'conf'),
      docker_conf_dir = join(conf_dir, 'docker'),
      env_file = join(docker_conf_dir, 'env'),
      env_link = join(docker_dir, '.env'),
      dev_file = join(conf_dir, 'dev.js'),
      pg_pass = randomBytes(16).toString('hex'),
      s3_ak = 'anydb_' + randomBytes(8).toString('hex'),
      s3_sk = randomBytes(24).toString('hex')
    mkdirSync(docker_conf_dir, { recursive: true })
    secretWrite(
      env_file,
      'POSTGRES_PASSWORD=' +
        pg_pass +
        '\n' +
        'PG_PORT=45432\n' +
        'S3_PORT=49000\n' +
        'S3_CONSOLE_PORT=49001\n' +
        'S3_BUCKET=srv\n' +
        'S3_REGION=us-east-1\n' +
        'RUSTFS_ACCESS_KEY=' +
        s3_ak +
        '\n' +
        'RUSTFS_SECRET_KEY=' +
        s3_sk +
        '\n' +
        'IMG_PORT=49002\n',
      created_li
    )
    if (!existsNoFollow(env_link)) {
      symlinkSync('../conf/docker/env', env_link)
      created_li.push(env_link)
    }
    secretWrite(
      dev_file,
      "export const POSTGRES_PASSWORD = '" +
        pg_pass +
        "',\n" +
        "  PG_URL = 'postgresql://postgres:' + POSTGRES_PASSWORD + '@127.0.0.1:45432/anydb',\n" +
        "  S3_ENDPOINT = 'http://127.0.0.1:49000',\n" +
        "  S3_BUCKET = 'srv',\n" +
        "  S3_REGION = 'us-east-1',\n" +
        "  RUSTFS_ACCESS_KEY = '" +
        s3_ak +
        "',\n" +
        "  RUSTFS_SECRET_KEY = '" +
        s3_sk +
        "',\n" +
        '  S3_ACCESS_KEY = RUSTFS_ACCESS_KEY,\n' +
        '  S3_SECRET_KEY = RUSTFS_SECRET_KEY,\n' +
        "  LOGO_ORIGIN = 'http://127.0.0.1:49002'\n",
      created_li
    )
    secretWrite(
      join(conf_dir, 'smtp.js'),
      '// Initial SMTP accounts seeded into the base schema on first migration.\n' +
        '// Format: [host, port, tls(0=plain,1=tls465,2=starttls587), account, pass, sender, sender_name]\n' +
        'export default []\n',
      created_li
    )
    return created_li
  }

export const tplCopy = (src_dir, dst_dir) => {
  const created_li = [],
    entry_li = readdirSync(src_dir).sort()
  mkdirSync(dst_dir, { recursive: true })
  for (let i = 0; i < entry_li.length; ++i) {
    const name = entry_li[i],
      src_path = join(src_dir, name),
      dst_path = join(dst_dir, nameMap(name)),
      st = statSync(src_path)
    if (st.isDirectory()) {
      created_li.push(...tplCopy(src_path, dst_path))
      continue
    }
    if (existsSync(dst_path)) continue
    copyFileSync(src_path, dst_path)
    if (st.mode & 0o111) chmodSync(dst_path, st.mode & 0o777)
    created_li.push(dst_path)
  }
  return created_li
}

export default async (dir, install = true, tpl_dir = TPL_DIR, installRun = bunInstall) => {
  const abs_dir = resolve(dir)
  if (existsSync(abs_dir)) {
    const item_li = readdirSync(abs_dir)
    if (item_li.length > 0)
      throw Error(
        'Target directory is not empty: ' + abs_dir + ' (init requires an empty directory)'
      )
  }
  const created_li = tplCopy(tpl_dir, abs_dir)
  created_li.push(...devConfInit(abs_dir))
  if (install) await installRun(abs_dir)
  return created_li
}
