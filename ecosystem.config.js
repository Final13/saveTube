module.exports = {
  apps: [
    {
      name: "savetube",
      script: "node_modules/next/dist/bin/next",
      args: "start",
      cwd: "/var/www/save-tube/data/savetube",
      // Системная Node на сервере — 20.x, а undici@8 требует >= 22.19 → юзерспейсная Node 22
      interpreter: "/var/www/save-tube/data/opt/node22/bin/node",
      env: {
        NODE_ENV: "production",
        PORT: 3000,
      },
      instances: 1,
      exec_mode: "fork",
    },
    {
      name: "savetube-max-bot",
      script: "node_modules/tsx/dist/cli.mjs",
      args: "scripts/max-bot-worker.ts",
      interpreter_args: "--env-file=.env",
      cwd: "/var/www/save-tube/data/savetube",
      interpreter: "/var/www/save-tube/data/opt/node22/bin/node",
      env: {
        NODE_ENV: "production",
        NODE_EXTRA_CA_CERTS: "/var/www/save-tube/data/savetube/certs/russian-trusted-root-ca.pem",
      },
      instances: 1,
      exec_mode: "fork",
      restart_delay: 5000,
      kill_timeout: 30000,
    },
  ],
};
