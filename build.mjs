// Client build for the standalone CounselEd site.
//
// JS: Bun.build of client/src/main.tsx -> public/assets/app.js. CSS
// imports are stubbed in the JS bundle; the stylesheet is compiled
// separately by the Tailwind v4 CLI from client/src/theme.css ->
// public/assets/app.css. client/index.html is copied to public/.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";

const cssStub = {
  name: "css-stub",
  setup(build) {
    build.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" }));
  },
};

const result = await Bun.build({
  entrypoints: ["./client/src/main.tsx"],
  outdir: "./public/assets",
  naming: "app.[ext]",
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [cssStub],
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

mkdirSync("./public/assets", { recursive: true });
const css = spawnSync(
  "./node_modules/.bin/tailwindcss",
  [
    "-i",
    "./client/src/theme.css",
    "-o",
    "./public/assets/app.css",
    "--minify",
  ],
  { stdio: "inherit" },
);
if (css.status !== 0) process.exit(css.status ?? 1);

copyFileSync("./client/index.html", "./public/index.html");
console.log("client built -> public/");
