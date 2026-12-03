import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  aiGateway: true,
  preview: { realtime: true },
  buckets: {
    "durable-streams": { access: "private" },
    "durable-chat-web": { access: "private" },
  },
  functions: {
    chat: {
      name: "Durable Chat",
      source: ".neon-build/index.mjs",
      bundler: "none",
      env: {
        NEON_REALTIME_URL: process.env.NEON_REALTIME_URL!,
        NEON_REALTIME_SECRET: process.env.NEON_REALTIME_SECRET!,
        CHAT_MODEL: process.env.CHAT_MODEL ?? "claude-haiku-5-5",
        CHAT_DAILY_TURN_LIMIT: process.env.CHAT_DAILY_TURN_LIMIT ?? "200",
        CHAT_CONCURRENT_RUN_LIMIT: process.env.CHAT_CONCURRENT_RUN_LIMIT ?? "3",
      },
    },
  },
  triggers: {
    "durable-chat-maintenance": {
      type: "schedule",
      function: "chat",
      cron: "* * * * *",
      functionPath: "/_maintenance",
    },
  },
});
