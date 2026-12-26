import { build } from "esbuild";
import path from "path";

await build({
  entryPoints: [path.resolve("server.ts")],
  outfile: path.resolve("dist/server.cjs"),
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  sourcemap: true,
  external: [
    "next",
    "@prisma/client",
    ".prisma/client",
    "ws",
    "nodemailer",
    "bufferutil",
    "utf-8-validate",
  ],
  alias: {
    "@": path.resolve("src"),
  },
  logLevel: "info",
});

console.log("Built dist/server.cjs successfully.");
