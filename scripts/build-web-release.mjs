import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { packHostedWeb } from "@nimiplatform/app-tools/web/release"

const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    ".."
)
const studioDir = path.join(repoRoot, "packages", "app", "studio")
const outDir = path.join(studioDir, "dist-web")

const archiveEnv = process.env.NIMI_WEB_ARCHIVE?.trim() || ""
const archivePath = archiveEnv ? path.resolve(repoRoot, archiveEnv) : ""

const requireFromRoot = createRequire(path.join(repoRoot, "package.json"))
const requireFromStudio = createRequire(path.join(studioDir, "package.json"))

function resolvePackageBin(req, pkgName, binName) {
    const pkgJsonPath = req.resolve(`${pkgName}/package.json`)
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"))
    const rel =
        typeof pkgJson.bin === "string" ? pkgJson.bin : pkgJson.bin?.[binName]
    if (!rel) {
        throw new Error(
            `Unable to resolve "${binName}" CLI entry from ${pkgName}/package.json.`
        )
    }
    return path.resolve(path.dirname(pkgJsonPath), rel)
}

function runChecked(command, args, options) {
    const result = spawnSync(command, args, {
        stdio: "inherit",
        ...options
    })
    if (result.error) {
        throw result.error
    }
    if (result.status !== 0) {
        process.exit(result.status ?? 1)
    }
}

// 1. Build workspace packages consumed by @opendaw/app-studio.
const npmExecPath = process.env.npm_execpath?.trim() || ""
if (npmExecPath && /\.(?:[cm]?js)$/iu.test(npmExecPath) && existsSync(npmExecPath)) {
    runChecked(process.execPath, [npmExecPath, "run", "build:packages"], {
        cwd: repoRoot,
        env: process.env
    })
} else {
    runChecked(
        process.platform === "win32" ? "pnpm.cmd" : "pnpm",
        ["run", "build:packages"],
        {
            cwd: repoRoot,
            env: process.env,
            shell: process.platform === "win32"
        }
    )
}

// 2. Typecheck studio before bundling.
const tscEntry = resolvePackageBin(requireFromRoot, "typescript", "tsc")
runChecked(
    process.execPath,
    [tscEntry, "-p", path.join(studioDir, "tsconfig.json"), "--noEmit"],
    {
        cwd: repoRoot,
        env: process.env
    }
)

// 3. Build Hosted Web release; defer archive packing until after SPA hygiene cleanup.
const viteEntry = resolvePackageBin(requireFromStudio, "vite", "vite")
const buildEnv = {
    ...process.env,
    NODE_ENV: "production",
    NIMI_APP_CARRIER: "web"
}
delete buildEnv.NIMI_WEB_ARCHIVE

runChecked(
    process.execPath,
    [viteEntry, "build", studioDir, "--mode", "web-release"],
    {
        cwd: repoRoot,
        env: buildEnv
    }
)

// 4. Remove static files incompatible with Hosted Web SPA hosting (`routing_mode: spa`).
for (const excludedPath of [
    "404.html",
    "auth-callback.html",
    "midi-test.html",
    "popout.html",
    "tone3000-callback.html",
    "wclap-frame.html",
    "service-worker.js",
    "sw.js",
    "wclap-sw.js",
    ".htaccess",
    "robots.txt",
    "sitemap.xml",
    "__nimi"
]) {
    const fullPath = path.join(outDir, excludedPath)
    if (existsSync(fullPath)) {
        rmSync(fullPath, { recursive: true, force: true })
    }
}

function collectFiles(rootDir, relative = "") {
    const fullDir = relative ? path.join(rootDir, relative) : rootDir
    const files = []
    for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
        const rel = relative ? `${relative}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
            files.push(...collectFiles(rootDir, rel))
        } else if (entry.isFile()) {
            files.push(rel)
        }
    }
    return files
}

const builtFiles = collectFiles(outDir)
for (const rel of builtFiles) {
    if (rel !== "index.html" && rel.toLowerCase().endsWith(".html")) {
        throw new Error(
            `Hosted Web SPA release contains unexpected extra HTML file "${rel}" in ${outDir}`
        )
    }
    if (/^__nimi(?:\/|$)/iu.test(rel) || /(?:^|\/)(?:service-worker|sw|wclap-sw)\.js$/iu.test(rel)) {
        throw new Error(
            `Hosted Web release contains forbidden file "${rel}" in ${outDir}`
        )
    }
}

// 5. Verify release manifest, cross-origin isolation declaration, and DAW runtime assets.
const indexHtmlPath = path.join(outDir, "index.html")
const manifestPath = path.join(outDir, "nimi-web-bundle.json")
if (!existsSync(indexHtmlPath)) {
    throw new Error(`Hosted Web release build missing index.html in ${outDir}`)
}
if (!existsSync(manifestPath)) {
    throw new Error(`Hosted Web release build missing nimi-web-bundle.json in ${outDir}`)
}

const bundleManifest = JSON.parse(readFileSync(manifestPath, "utf8"))
const bundleVersion = bundleManifest.version
if (typeof bundleVersion !== "string" || !bundleVersion.trim()) {
    throw new Error("nimi-web-bundle.json is missing a valid version.")
}
if (bundleManifest.cross_origin_isolation !== true) {
    throw new Error(
        "nimi-web-bundle.json must declare cross_origin_isolation: true for openDAW SharedArrayBuffer/AudioWorklet runtime."
    )
}
if (bundleManifest.routing_mode !== "spa") {
    throw new Error(
        `nimi-web-bundle.json expected routing_mode "spa", got ${String(bundleManifest.routing_mode)}.`
    )
}

const releaseAssetsPrefix = `_releases/${bundleVersion}/assets`
const wasmPrefix = `${releaseAssetsPrefix}/wasm-engine/wasm`
const requiredPaths = [
    releaseAssetsPrefix,
    `_releases/${bundleVersion}/app-icon.png`,
    "build-info.json",
    "fonts/rubik-300.woff2",
    "fonts/rubik-400.woff2",
    "fonts/OpenSans-Regular.ttf",
    "tubular/index.json",
    "tubular/cartridges",
    `${wasmPrefix}/engine.wasm`,
    `${wasmPrefix}/stretch_wasm.wasm`,
    `${wasmPrefix}/opendrum_wasm.wasm`
]
for (const rel of requiredPaths) {
    if (!existsSync(path.join(outDir, rel))) {
        throw new Error(
            `Hosted Web release build missing required runtime asset "${rel}" in ${outDir}`
        )
    }
}

const releaseAssetFiles = builtFiles.filter((rel) => rel.startsWith(`${releaseAssetsPrefix}/`))
const requiredAssetPatterns = [
    ["main bundle", /^_releases\/[^/]+\/assets\/main[.-][^/]+\.js$/u],
    ["studio worker", /^_releases\/[^/]+\/assets\/workers-main[.-][^/]+\.js$/u],
    ["audio worklet processor", /^_releases\/[^/]+\/assets\/processors[.-][^/]+\.js$/u],
    ["WASM audio worklet processor", /^_releases\/[^/]+\/assets\/wasm-processor[.-][^/]+\.js$/u],
    ["WASM offline render worker", /^_releases\/[^/]+\/assets\/wasm-offline-worker[.-][^/]+\.js$/u]
]
for (const [label, pattern] of requiredAssetPatterns) {
    if (!releaseAssetFiles.some((rel) => pattern.test(rel))) {
        throw new Error(
            `Hosted Web release build missing required ${label} under ${releaseAssetsPrefix}/ in ${outDir}`
        )
    }
}

for (const file of builtFiles) {
    if (file.endsWith(".wasm") && !file.startsWith(`_releases/${bundleVersion}/`)) {
        throw new Error(`Hosted Web release contains an unversioned WASM asset: ${file}`)
    }
}

if (archivePath) {
    mkdirSync(path.dirname(archivePath), { recursive: true })
    await packHostedWeb(outDir, archivePath, { root: repoRoot })
}
