// unit tests (pnpm test:unit). separate from vite.config.ts, which needs
// the build's environment variables
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
    resolve: {
        alias: {
            $lib: fileURLToPath(new URL("./src/lib", import.meta.url)),
        },
    },
    test: {
        include: ["src/**/*.test.ts"],
        environment: "jsdom",
    },
});
