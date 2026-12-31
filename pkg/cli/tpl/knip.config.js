export default {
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
    'mod/*/pg/upgrade/*.js',
    'test/*.test.js'
  ],
  ignore: ['gen/**', 'dist/**', 'conf.example/**']
}
