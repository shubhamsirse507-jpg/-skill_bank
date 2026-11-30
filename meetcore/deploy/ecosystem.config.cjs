module.exports = {
  apps: [
    {
      name: 'meetcore',
      script: 'dist/index.js',
      cwd: '/var/www/meetcore/server',
      interpreter: 'node',
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      env_production: {
        NODE_ENV: 'production',
      },
      restart_delay: 1000,
      max_restarts: 10,
      out_file: '/var/log/meetcore/out.log',
      error_file: '/var/log/meetcore/error.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      kill_timeout: 5000,
    },
  ],
};
