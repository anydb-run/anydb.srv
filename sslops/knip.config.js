export default {
  entry: [
    'dev.js',
    'sh/*.js',
    'sh/deploy/*.js',
    'worker.js',
    'mod.js',
    'docker/init.js',
    'mod/*/dep.js',
    'mod/*/route/**/*.js',
    'test/*.test.js'
  ],
  ignore: ['conf.example/**']
}
