import {existsSync, readdirSync, readFileSync, statSync, writeFileSync} from "node:fs"
import {createRequire} from "node:module"
import {dirname, extname, resolve} from "node:path"
import {fileURLToPath} from "node:url"
import {defineConfig} from "vite"
import {nimiAppVitePlugin} from "@nimiplatform/app-tools/vite"
import {BuildInfo} from "./src/BuildInfo"

const studioDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(studioDir, "../../..")
const require = createRequire(import.meta.url)

const resolveWasmEngineDistDir = (): string | null => {
    const localDist = resolve(studioDir, "../../studio/core-wasm/dist")
    if (existsSync(resolve(localDist, "wasm"))) {
        return localDist
    }
    const candidates = [
        resolve(studioDir, "node_modules/@opendaw/studio-core-wasm/dist"),
        resolve(repoRoot, "node_modules/@opendaw/studio-core-wasm/dist")
    ]
    try {
        const entryPath = require.resolve("@opendaw/studio-core-wasm")
        candidates.unshift(dirname(entryPath))
    } catch {
        // Fall back to direct node_modules candidates.
    }
    for (const candidate of candidates) {
        if (existsSync(resolve(candidate, "wasm"))) {
            return candidate
        }
    }
    return null
}

const readRootPackageVersion = (): string => {
    try {
        const pkg = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as { version?: unknown }
        return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : "0.0.0"
    } catch {
        return "0.0.0"
    }
}

const isMasteringWasmAvailable = (): boolean =>
    existsSync(resolve(studioDir, "../../studio/matchering/dist/device_mastering.wasm"))

export default defineConfig(({command, mode}) => {
    const uuid = generateUUID()
    console.debug(uuid)

    const env = (command === "build" ? "production" : "development") as BuildInfo["env"]
    const date = Date.now()
    const isWebRelease = mode === "web-release"
    const isWebCarrier =
        mode === "web" ||
        isWebRelease ||
        process.env.NIMI_APP_CARRIER === "web"
    const outDir = resolve(
        repoRoot,
        isWebCarrier ? "packages/app/studio/dist-web" : "packages/app/studio/dist"
    )
    const releaseVersion = process.env.NIMI_WEB_VERSION?.trim() || readRootPackageVersion()
    const assetPrefix = isWebRelease ? `_releases/${releaseVersion}/assets` : ""
    const prefixName = (pattern: string): string => assetPrefix ? `${assetPrefix}/${pattern}` : pattern
    const masteringWasmAvailable = isMasteringWasmAvailable()

    return {
        base: isWebRelease ? "/" : (command === "build" ? "./" : "/"),
        define: {
            "import.meta.env.BUILD_UUID": JSON.stringify(uuid),
            "import.meta.env.VITE_NIMI_MODE": JSON.stringify("1"),
            "__OPENDAW_MASTERING_WASM_AVAILABLE__": JSON.stringify(masteringWasmAvailable)
        },
        resolve: {
            dedupe: [
                "@opendaw/lib-box",
                "@opendaw/lib-dsp",
                "@opendaw/lib-fusion",
                "@opendaw/lib-midi",
                "@opendaw/lib-runtime",
                "@opendaw/lib-std",
                "@opendaw/studio-adapters",
                "@opendaw/studio-boxes",
                "@opendaw/studio-core"
            ],
            alias: [
                {find: "@", replacement: resolve(studioDir, "./src")},
                {find: /^@opendaw\/lib-box$/, replacement: resolve(repoRoot, "packages/lib/box/dist/index.js")},
                {find: /^@opendaw\/lib-dsp$/, replacement: resolve(repoRoot, "packages/lib/dsp/dist/index.js")},
                {find: /^@opendaw\/lib-fusion$/, replacement: resolve(repoRoot, "packages/lib/fusion/dist/index.js")},
                {find: /^@opendaw\/lib-midi$/, replacement: resolve(repoRoot, "packages/lib/midi/dist/index.js")},
                {find: /^@opendaw\/lib-runtime$/, replacement: resolve(repoRoot, "packages/lib/runtime/dist/index.js")},
                {find: /^@opendaw\/lib-std$/, replacement: resolve(repoRoot, "packages/lib/std/dist/index.js")},
                {find: /^@opendaw\/studio-adapters$/, replacement: resolve(repoRoot, "packages/studio/adapters/dist/index.js")},
                {find: /^@opendaw\/studio-boxes$/, replacement: resolve(repoRoot, "packages/studio/boxes/dist/index.js")},
                {find: /^@opendaw\/studio-core$/, replacement: resolve(repoRoot, "packages/studio/core/dist/index.js")}
            ]
        },
        optimizeDeps: {
            exclude: [
                "@ffmpeg/ffmpeg",
                "@ffmpeg/util",
                "monaco-editor",
                "@opendaw/studio-core-wasm",
                "@opendaw/studio-icons",
                "@opendaw/studio-markdown",
                "@opendaw/studio-scrollbars"
            ]
        },
        worker: {
            format: "es",
            ...(isWebRelease ? {
                rollupOptions: {
                    output: {
                        entryFileNames: prefixName(`[name].${uuid}.js`),
                        chunkFileNames: prefixName(`[name].${uuid}.js`),
                        assetFileNames: prefixName(`[name].${uuid}.[ext]`)
                    }
                }
            } : {})
        },
        build: {
            outDir,
            emptyOutDir: true,
            ...(isWebRelease ? {assetsDir: assetPrefix} : {}),
            target: "esnext",
            minify: true,
            sourcemap: false,
            modulePreload: false,
            rollupOptions: {
                input: {
                    main: resolve(studioDir, "index.html")
                },
                output: {
                    format: "es",
                    entryFileNames: prefixName(`[name].${uuid}.js`),
                    chunkFileNames: prefixName(`[name].${uuid}.js`),
                    assetFileNames: prefixName(`[name].${uuid}.[ext]`)
                }
            }
        },
        esbuild: {
            target: "esnext"
        },
        clearScreen: false,
        server: {
            port: 4415,
            host: "127.0.0.1",
            strictPort: true,
            headers: {
                "Cross-Origin-Opener-Policy": "same-origin",
                "Cross-Origin-Embedder-Policy": "require-corp",
                "Cross-Origin-Resource-Policy": "same-origin"
            },
            fs: {
                allow: [repoRoot]
            },
            hmr: {
                overlay: false
            }
        },
        preview: {
            port: 4415,
            host: "127.0.0.1",
            headers: {
                "Cross-Origin-Opener-Policy": "same-origin",
                "Cross-Origin-Embedder-Policy": "require-corp",
                "Cross-Origin-Resource-Policy": "same-origin"
            }
        },
        plugins: [
            nimiAppVitePlugin({
                root: repoRoot,
                ...(isWebRelease ? {release: true} : {}),
                ...(isWebCarrier ? {env: {NIMI_APP_CARRIER: "web"}} : {})
            }),
            {
                name: "generate-date-json",
                buildStart() {
                    const outputPath = resolve(studioDir, "public", "build-info.json")
                    writeFileSync(outputPath, JSON.stringify({date, uuid, env} satisfies BuildInfo, null, 2))
                    console.debug(`Build info written to: ${outputPath}`)
                }
            },
            {
                name: "wasm-engine-assets",
                configureServer(server) {
                    const sourceDir = resolveWasmEngineDistDir()
                    server.middlewares.use("/wasm-engine", (req, res, next) => {
                        if (sourceDir === null) {return next()}
                        const name = (req.url ?? "").split("?")[0].replace(/^\//, "")
                        const file = resolve(sourceDir, name)
                        if (!isWasmEngineAsset(name) || !existsSync(file)) {return next()}
                        res.setHeader("Content-Type", "application/wasm")
                        res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
                        res.setHeader("Cache-Control", "no-store")
                        res.end(readFileSync(file))
                    })
                },
                generateBundle() {
                    const sourceDir = resolveWasmEngineDistDir()
                    if (sourceDir === null || !existsSync(resolve(sourceDir, "wasm"))) {
                        console.warn("wasm-engine-assets: no artifacts found, skipping")
                        return
                    }
                    const walk = (relative: string): ReadonlyArray<string> =>
                        readdirSync(resolve(sourceDir, relative), {withFileTypes: true}).flatMap(entry =>
                            entry.isDirectory() ? walk(`${relative}/${entry.name}`) : [`${relative}/${entry.name}`])
                    walk("wasm").filter(isWasmEngineAsset).forEach(name => this.emitFile({
                        type: "asset",
                        fileName: prefixName(`wasm-engine/${name}`),
                        source: readFileSync(resolve(sourceDir, name))
                    }))
                }
            },
            {
                name: "scripting-docs",
                configureServer(server) {
                    const docsDir = resolve(studioDir, "../../studio/docs")
                    const types: Record<string, string> = {
                        ".html": "text/html; charset=utf-8",
                        ".js": "text/javascript",
                        ".css": "text/css",
                        ".json": "application/json",
                        ".svg": "image/svg+xml",
                        ".png": "image/png",
                        ".woff2": "font/woff2"
                    }
                    server.middlewares.use((request, response, next) => {
                        const url = (request.url ?? "").split("?")[0]
                        if (!url.startsWith("/docs/")) {return next()}
                        const filePath = resolve(docsDir, decodeURIComponent(url.slice("/docs/".length)))
                        if (!filePath.startsWith(docsDir) || !existsSync(filePath)) {return next()}
                        const file = statSync(filePath).isDirectory() ? resolve(filePath, "index.html") : filePath
                        if (!existsSync(file)) {return next()}
                        response.setHeader("Content-Type", types[extname(file)] ?? "application/octet-stream")
                        response.end(readFileSync(file))
                    })
                }
            }
        ]
    }
})

const isWasmEngineAsset = (name: string): boolean =>
    name.startsWith("wasm/") && name.endsWith(".wasm") && !name.includes("..")

const generateUUID = () => {
    const format = crypto.getRandomValues(new Uint8Array(16))
    format[6] = (format[6] & 0x0f) | 0x40
    format[8] = (format[8] & 0x3f) | 0x80
    const hex: string[] = []
    for (let i = 0; i < 256; i++) {hex[i] = (i + 0x100).toString(16).substring(1)}
    return hex[format[0]] + hex[format[1]] +
        hex[format[2]] + hex[format[3]] + "-" +
        hex[format[4]] + hex[format[5]] + "-" +
        hex[format[6]] + hex[format[7]] + "-" +
        hex[format[8]] + hex[format[9]] + "-" +
        hex[format[10]] + hex[format[11]] +
        hex[format[12]] + hex[format[13]] +
        hex[format[14]] + hex[format[15]]
}
