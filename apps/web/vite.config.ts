import { defineConfig } from "vite-plus";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: 43117,
    proxy: {
      "/api": "http://127.0.0.1:9876",
    },
  },
});
