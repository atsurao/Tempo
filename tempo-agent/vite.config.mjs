/**
 * The agent is one Node bundle: the CLI plus the sync modules it shares with
 * the app, with no npm dependencies to install. Vite is borrowed from the app
 * because it is already there; nothing new is added to either package.
 */
export default {
  build: {
    ssr: "src/cli.ts",
    outDir: "dist",
    emptyOutDir: true,
    target: "node22",
    minify: false,
    ssrEmitAssets: false,
    rollupOptions: {
      // The mail libraries stay installed beside the bundle: they pull native
      // timers and streams that Vite should not rewrite.
      external: ["imapflow", "mailparser"],
      output: { entryFileNames: "cli.js", format: "es" },
    },
  },
};
