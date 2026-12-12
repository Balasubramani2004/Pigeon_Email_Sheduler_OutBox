import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const appHost = new URL(env.APP_URL || "http://localhost:5173").hostname;
  return {
    server: {
      port: 5173,
      strictPort: true,
      allowedHosts: [appHost],
      proxy: Object.fromEntries(
        ["/api", "/auth", "/queues"].map((path) => [
          path,
          "http://127.0.0.1:" + (env.PORT || "3001"),
        ]),
      ),
    },
  };
});
