import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { offlineManifest } from "./tools/offline-manifest.mjs";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;
// Tauri needs a FIXED port — `tauri.conf.json` devUrl is http://localhost:1420 —
// so 1420 stays the default. An explicit PORT overrides it, which is what lets a
// second, throwaway dev server (verification, a parallel session) run alongside
// the one Tauri owns instead of colliding with it.
// @ts-expect-error process is a nodejs global
const port = Number(process.env.PORT) || 1420;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), offlineManifest()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },

  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            (id.includes("/src/engine/i18n/") || id.includes("\\src\\engine\\i18n\\")) &&
            /[/\\]i18n[/\\](enMessages|extraEnMessages|waveEnMessages|runtime)\.ts$/.test(id)
          ) {
            return "engine-i18n-en";
          }
          const localeMatch = /[/\\]i18n[/\\]bundles[/\\]([A-Za-z-]+)\.ts$/.exec(id);
          if (localeMatch) return `engine-i18n-${localeMatch[1]}`;
          if (id.includes("/src/engine/i18n/") || id.includes("\\src\\engine\\i18n\\")) return "engine-i18n-locales";
          if (id.includes("/src/engine/redaction/") || id.includes("\\src\\engine\\redaction\\")) return "engine-redaction";
          if (
            (id.includes("/src/engine/sign/") || id.includes("\\src\\engine\\sign\\")) &&
            /[/\\]sign[/\\](webPdfSign|webRevocation|webDss|webPkcs12|webIdStore|signAppearance)\.ts$/.test(id)
          ) {
            return "engine-web-sign";
          }
          if (
            (id.includes("/src/engine/export/") || id.includes("\\src\\engine\\export\\")) &&
            /[/\\]export[/\\](exportOffice|exportOfficeXml)\.ts$/.test(id)
          ) {
            return "engine-office";
          }
          if (
            (id.includes("/src/engine/export/") || id.includes("\\src\\engine\\export\\")) &&
            (/[/\\]export[/\\]xfdf[/\\]/.test(id) ||
              /[/\\]export[/\\](xfdf|markupsExport|exportXlsx|quantityLink)\.ts$/.test(id))
          ) {
            return "engine-export-data";
          }
          if (
            ((id.includes("/src/engine/model3d/") || id.includes("\\src\\engine\\model3d\\")) &&
              !/[/\\]model3d[/\\](window|section|embedded|camera)\.ts$/.test(id)) ||
            /[/\\]src[/\\]engine[/\\]interop[/\\]draftBimInterop\.ts$/.test(id)
          ) {
            return "engine-model3d";
          }
          if (
            (id.includes("/src/engine/forms/") || id.includes("\\src\\engine\\forms\\") ||
              id.includes("/src/engine/sign/") || id.includes("\\src\\engine\\sign\\")) &&
            !/[/\\](forms[/\\](fieldPlacement|formScan)|sign[/\\](signatures|signPlacement))\.ts$/.test(id)
          ) {
            return "engine-forms-sign";
          }
          if (
            (id.includes("/src/engine/export/") || id.includes("\\src\\engine\\export\\") ||
              id.includes("/src/engine/model3d/") || id.includes("\\src\\engine\\model3d\\") ||
              id.includes("/src/engine/pages/") || id.includes("\\src\\engine\\pages\\") ||
              id.includes("/src/engine/measure/") || id.includes("\\src\\engine\\measure\\") ||
              /[/\\]src[/\\]engine[/\\](pdfText|pdfDate)\.ts$/.test(id) ||
              /[/\\]src[/\\]engine[/\\]documents[/\\](objectGraph|nameTree)\.ts$/.test(id)) &&
            !/[/\\]measure[/\\]dynamicFillNative\.ts$/.test(id)
          ) {
            return "engine-pdf";
          }
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("node_modules/@pdf-lib/fontkit/")) return "vendor-fontkit";
          if (id.includes("node_modules/three/")) return "vendor-three";
          if (id.includes("node_modules/pdfjs-dist/")) return "vendor-pdfjs";
          if (id.includes("node_modules/pdf-lib/")) return "vendor-pdflib";
          if (id.includes("node_modules/dockview")) return "vendor-dockview";
          if (id.includes("node_modules/zod-to-json-schema/")) return "vendor-zod-schema";
          if (id.includes("node_modules/zod/")) return "vendor-zod";
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/")) return "vendor-react";
          if (id.includes("node_modules/@tauri-apps/api/")) return "vendor-tauri";
          return undefined;
        },
      },
    },
  },
}));
