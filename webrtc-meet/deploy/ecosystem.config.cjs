module.exports = {
  apps: [
    {
      name: 'webrtc-meet',
      script: 'dist/index.js',
      cwd: '/var/www/webrtc-meet/server',
      interpreter: 'node',
      node_args: '--experimental-vm-modules',
      instances: 1,          // mediasoup workers are managed internally; keep 1 PM2 instance
      exec_mode: 'fork',
      watch: false,
      env_production: {
        NODE_ENV: 'production',
      },
      // Auto-restart on crash with exponential back-off
      restart_delay: 1000,
      max_restarts: 10,
      // Logs
      out_file: '/var/log/webrtc-meet/out.log',
      error_file: '/var/log/webrtc-meet/error.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      // Graceful shutdown
      kill_timeout: 5000,
      wait_ready: false,
    },
  ],
};
