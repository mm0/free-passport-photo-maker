import { defineConfig } from "vite";

// Deployed to GitHub Pages at the custom domain https://passport.reliable.consulting/,
// so assets are served from the root.
export default defineConfig({
  base: "/",
  build: {
    outDir: "dist",
    assetsInlineLimit: 0, // keep model/wasm-adjacent assets as real files, not inlined
  },
});
