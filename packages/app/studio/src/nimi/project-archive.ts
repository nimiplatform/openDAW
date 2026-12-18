import type {NimiAppScope} from "@nimiplatform/app-shell"
import type {NimiLocalAppAssetRecord, NimiLocalAppAssetsClient} from "@nimiplatform/sdk/app"

export const ARCHIVE_INDEX_PATH = "opendaw-archive-index.json"
export const ARCHIVE_ASSET_PREFIX = "opendaw/v1/projects/"
export const ARCHIVE_FORMAT = "opendaw.nimi-project-archive/v1"

const ASSET_CHUNK_BYTES = 512 * 1024

export type ArchivedProjectEntry = {
    readonly id: string
    readonly name: string
    readonly relativePath: string
    readonly sha256: string
    readonly sizeBytes: number
    readonly savedAt: string
    readonly bpm?: number | null
    readonly trackCount?: number
}

export type ArchivedProjectIndex = {
    readonly format: typeof ARCHIVE_FORMAT
    readonly updatedAt: string
    readonly projects: ReadonlyArray<ArchivedProjectEntry>
}

type RuntimeStorage = NimiAppScope["client"]["storage"]

export type ProjectArchiveStorageSurface = {
    readonly readJson: RuntimeStorage["readJson"]
    readonly writeJson: RuntimeStorage["writeJson"]
    readonly assets: Pick<NimiLocalAppAssetsClient, "write" | "read" | "remove" | "stat" | "list">
}

/**
 * Real Nimi Runtime `storage.readJson` / `assets.stat` / `assets.read` throws
 * `BridgeError` with hyphenated `code: 'not-found'` and `message: 'not-found'`
 * (and no `.status` property). Always match hyphenated `'not-found'` explicitly.
 */
export const isNotFoundError = (error: unknown): boolean => {
    if (!error || typeof error !== "object") {return false}
    const record = error as {
        readonly name?: unknown
        readonly code?: unknown
        readonly reasonCode?: unknown
        readonly status?: unknown
        readonly statusCode?: unknown
        readonly message?: unknown
    }
    if (record.status === 404 || record.statusCode === 404) {return true}
    const combined = [
        record.name,
        record.code,
        record.reasonCode,
        record.message
    ]
        .filter(value => value !== undefined && value !== null)
        .map(value => String(value).toLowerCase())
        .join(" ")
    return (
        combined.includes("not-found") ||
        combined.includes("not_found") ||
        combined.includes("not found") ||
        combined.includes("enoent") ||
        combined.includes("missing")
    )
}

export const computePrefixedSha256 = async (bytes: Uint8Array): Promise<string> => {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const digest = await crypto.subtle.digest("SHA-256", copy.buffer)
    const hex = [...new Uint8Array(digest)]
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("")
    return `sha256:${hex}`
}

const asChunkedStream = (bytes: Uint8Array): AsyncIterable<Uint8Array> => ({
    async *[Symbol.asyncIterator]() {
        if (bytes.byteLength === 0) {return}
        for (let offset = 0; offset < bytes.byteLength; offset += ASSET_CHUNK_BYTES) {
            yield bytes.subarray(offset, Math.min(bytes.byteLength, offset + ASSET_CHUNK_BYTES))
        }
    }
})

const sanitizeSlug = (raw: string): string => {
    const cleaned = raw
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, "-")
        .replace(/^-+|-+$/gu, "")
        .slice(0, 40)
    return cleaned || "project"
}

const parseArchiveIndex = (raw: unknown): ArchivedProjectIndex => {
    if (!raw || typeof raw !== "object") {
        return {format: ARCHIVE_FORMAT, updatedAt: new Date(0).toISOString(), projects: []}
    }
    const record = raw as { readonly format?: unknown, readonly updatedAt?: unknown, readonly projects?: unknown }
    if (!Array.isArray(record.projects)) {
        return {format: ARCHIVE_FORMAT, updatedAt: new Date(0).toISOString(), projects: []}
    }
    const projects: Array<ArchivedProjectEntry> = []
    for (const item of record.projects) {
        if (!item || typeof item !== "object") {continue}
        const entry = item as Partial<ArchivedProjectEntry>
        if (
            typeof entry.id === "string" &&
            typeof entry.name === "string" &&
            typeof entry.relativePath === "string" &&
            typeof entry.sha256 === "string" &&
            typeof entry.sizeBytes === "number" &&
            typeof entry.savedAt === "string"
        ) {
            projects.push({
                id: entry.id,
                name: entry.name,
                relativePath: entry.relativePath,
                sha256: entry.sha256,
                sizeBytes: entry.sizeBytes,
                savedAt: entry.savedAt,
                ...(entry.bpm !== undefined ? {bpm: entry.bpm} : {}),
                ...(entry.trackCount !== undefined ? {trackCount: entry.trackCount} : {})
            })
        }
    }
    return {
        format: ARCHIVE_FORMAT,
        updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : new Date(0).toISOString(),
        projects
    }
}

export const listArchivedProjects = async (
    storage: ProjectArchiveStorageSurface
): Promise<ReadonlyArray<ArchivedProjectEntry>> => {
    try {
        const doc = await storage.readJson(ARCHIVE_INDEX_PATH)
        return parseArchiveIndex(doc.value).projects
    } catch (error) {
        if (isNotFoundError(error)) {
            return []
        }
        throw error
    }
}

export const saveProjectBundleToArchive = async (
    storage: ProjectArchiveStorageSurface,
    input: {
        readonly id?: string
        readonly name: string
        readonly bundleBytes: Uint8Array
        readonly bpm?: number | null
        readonly trackCount?: number
        readonly now?: string
    }
): Promise<{
    readonly entry: ArchivedProjectEntry
    readonly asset: NimiLocalAppAssetRecord
    readonly projects: ReadonlyArray<ArchivedProjectEntry>
}> => {
    if (input.bundleBytes.byteLength === 0) {
        throw new Error("Cannot archive an empty project bundle.")
    }
    const now = input.now ?? new Date().toISOString()
    const cleanName = input.name.trim() || "Untitled"
    const sha256 = await computePrefixedSha256(input.bundleBytes)
    const id = input.id?.trim() || `${sanitizeSlug(cleanName)}-${Date.now().toString(36)}`
    const relativePath = `${ARCHIVE_ASSET_PREFIX}${id}.odb`

    const asset = await storage.assets.write({
        relativePath,
        body: input.bundleBytes.byteLength > ASSET_CHUNK_BYTES
            ? asChunkedStream(input.bundleBytes)
            : input.bundleBytes,
        mediaType: "application/octet-stream",
        overwrite: true
    })

    if (asset.sizeBytes !== input.bundleBytes.byteLength) {
        throw new Error(
            `Archive asset write size mismatch: expected ${input.bundleBytes.byteLength}, got ${asset.sizeBytes}.`
        )
    }
    if (asset.sha256 && asset.sha256 !== sha256) {
        throw new Error(
            `Archive asset integrity mismatch: expected ${sha256}, got ${asset.sha256}.`
        )
    }

    const existing = await listArchivedProjects(storage)
    const entry: ArchivedProjectEntry = {
        id,
        name: cleanName,
        relativePath,
        sha256,
        sizeBytes: input.bundleBytes.byteLength,
        savedAt: now,
        ...(input.bpm !== undefined ? {bpm: input.bpm} : {}),
        ...(input.trackCount !== undefined ? {trackCount: input.trackCount} : {})
    }
    const nextProjects = [entry, ...existing.filter(item => item.id !== id)]
    const nextIndex: ArchivedProjectIndex = {
        format: ARCHIVE_FORMAT,
        updatedAt: now,
        projects: nextProjects
    }
    // Always normalize via JSON round-trip before writeJson so no undefined/non-JSON values leak.
    await storage.writeJson(ARCHIVE_INDEX_PATH, JSON.parse(JSON.stringify(nextIndex)))

    return {entry, asset, projects: nextProjects}
}

export const loadProjectBundleFromArchive = async (
    storage: ProjectArchiveStorageSurface,
    entry: Pick<ArchivedProjectEntry, "relativePath" | "sha256">
): Promise<Uint8Array> => {
    const result = await storage.assets.read({relativePath: entry.relativePath})
    const chunks: Array<Uint8Array> = []
    let total = 0
    for await (const chunk of result.body) {
        chunks.push(chunk)
        total += chunk.byteLength
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
        merged.set(chunk, offset)
        offset += chunk.byteLength
    }
    if (entry.sha256) {
        const actualSha = await computePrefixedSha256(merged)
        if (actualSha !== entry.sha256) {
            throw new Error(
                `Archived project integrity check failed for ${entry.relativePath}: expected ${entry.sha256}, got ${actualSha}.`
            )
        }
    }
    return merged
}

export const deleteArchivedProject = async (
    storage: ProjectArchiveStorageSurface,
    id: string,
    now: string = new Date().toISOString()
): Promise<ReadonlyArray<ArchivedProjectEntry>> => {
    const existing = await listArchivedProjects(storage)
    const target = existing.find(item => item.id === id)
    if (target) {
        try {
            await storage.assets.remove(target.relativePath)
        } catch (error) {
            if (!isNotFoundError(error)) {
                throw error
            }
        }
    }
    const nextProjects = existing.filter(item => item.id !== id)
    const nextIndex: ArchivedProjectIndex = {
        format: ARCHIVE_FORMAT,
        updatedAt: now,
        projects: nextProjects
    }
    await storage.writeJson(ARCHIVE_INDEX_PATH, JSON.parse(JSON.stringify(nextIndex)))
    return nextProjects
}
