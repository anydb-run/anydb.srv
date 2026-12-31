export default {
  ignore: [
    '**/gen/**',
    '**/conf.example/**',
    'pkg/cli/tpl/**',
    'sslops/knip.config.js',
    'demo/conf/**'
  ],
  ignoreBinaries: ['openssl'],
  rules: {
    duplicates: 'off'
  },
  workspaces: {
    '.': {
      entry: ['sh/*.js']
    },
    sslops: {
      entry: [
        'dev.js',
        'sh/*.js',
        'sh/deploy/*.js',
        'worker.js',
        'mod.js',
        'conf/*.js',
        'docker/init.js',
        'mod/*/dep.js',
        'mod/*/route/**/*.js',
        'test/*.test.js'
      ]
    },
    'pkg/connect': {
      entry: ['cf/*.js', 'node/*.js', 'test/*.test.js']
    },
    'pkg/cookie': {
      entry: ['test/*.test.js']
    },
    'pkg/cert': {
      entry: ['platform/*.js', 'test/*.test.js']
    },
    'pkg/cloud/sign': {
      entry: ['test/*.test.js']
    },
    'pkg/x509': {
      entry: ['test/*.test.js']
    },
    'pkg/acme': {
      entry: ['test/*.test.js']
    },
    'pkg/dns/core': {
      entry: ['test/*.test.js']
    },
    'pkg/dns/cloudflare': {
      entry: ['test/*.test.js']
    },
    'pkg/dns/huawei': {
      entry: ['test/*.test.js']
    },
    'pkg/dns/aliyun': {
      entry: ['test/*.test.js']
    },
    'pkg/dns/tencent': {
      entry: ['test/*.test.js']
    },
    'pkg/cdn/aliyun': {
      entry: ['test/*.test.js']
    },
    'pkg/cdn/tencent': {
      entry: ['test/*.test.js']
    },
    'pkg/cdn/cloudflare': {
      entry: ['test/*.test.js']
    },
    'pkg/cert-flow': {
      entry: ['test/*.test.js']
    },
    'pkg/trigger': {
      entry: ['test/*.test.js']
    },
    'pkg/pg': {
      entry: ['*.js', 'test/*.test.js', 'examples/*.js']
    },
    'pkg/smtp': {
      entry: ['*.js', 'test/*.test.js']
    },
    'pkg/gen': {
      entry: ['*.js', 'test/*.test.js']
    },
    'pkg/build': {
      entry: ['test/*.test.js']
    },
    'pkg/watch': {
      entry: ['test/*.test.js']
    },
    'pkg/serve': {
      entry: ['test/*.test.js']
    },
    'pkg/kill': {
      entry: ['test/*.test.js']
    },
    'pkg/hook': {
      entry: ['test/*.test.js'],
      ignoreDependencies: ['oxfmt', 'oxlint']
    },
    'pkg/deploy/cloudflare': {
      entry: ['test/*.test.js']
    },
    'pkg/deploy/anydb': {
      entry: ['test/*.test.js']
    },
    'pkg/cli': {
      entry: ['src/*.js', 'src/cmd/*.js', 'src/lib/*.js', 'test/*.test.js']
    },
    'pkg/mod': {
      entry: [
        '*/dep.js',
        '*/scope.js',
        '*/route/**/*.js',
        '*/pg/upgrade/*.js',
        '*/src/*.js',
        '*/src/ip/*.js',
        'webc/*.js',
        'test/*.test.js'
      ]
    }
  }
}
